import { Tarefa } from '../types';
import { TarefasRepository } from '../db';
import { isTaskExpired } from './taskExpirationUtils';
import {
  isFirestoreQuotaError,
  isFirestoreQuotaPaused,
  markFirestoreQuotaExhausted,
  clearFirestoreQuotaPause
} from './firestoreQuotaGuard';

const STATUS_RANK: Record<string, number> = {
  pending: 1,
  in_progress: 2,
  done: 3
};

let lastNumericId = 0;
const memoryTombstones = new Map<string, Record<string, number>>();
const memoryLocalTasks = new Map<string, Tarefa[]>();

export function normalizeRrEmpresaId(empresaId?: string): string {
  const clean = String(empresaId || '').trim();
  if (!clean || clean === 'emp_dono' || clean === 'all') return 'demo';
  return clean;
}

export function generateUniqueRrTaskId(): { id: number; docId: string } {
  const now = Date.now();
  const nextId = now > lastNumericId ? now : lastNumericId + 1;
  lastNumericId = nextId;
  const rand = Math.random().toString(36).slice(2, 7);
  return {
    id: nextId,
    docId: `rr_${nextId}_${rand}`
  };
}

function getTombstoneStorageKey(empresaId?: string): string {
  return `rr_deleted_ids_${normalizeRrEmpresaId(empresaId)}`;
}

function getPendingSyncKey(empresaId?: string): string {
  return `rr_pending_sync_${normalizeRrEmpresaId(empresaId)}`;
}

export function getRrTombstones(empresaId?: string): Record<string, number> {
  const norm = normalizeRrEmpresaId(empresaId);
  const key = getTombstoneStorageKey(norm);
  const now = Date.now();
  const ttl = 24 * 60 * 60 * 1000;
  let map: Record<string, number> = { ...(memoryTombstones.get(norm) || {}) };

  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        map = { ...map, ...parsed };
      }
    }
  } catch (_) {}

  const pruned: Record<string, number> = {};
  for (const [idKey, ts] of Object.entries(map)) {
    if (typeof ts === 'number' && now - ts <= ttl) {
      pruned[idKey] = ts;
    }
  }
  memoryTombstones.set(norm, pruned);
  return pruned;
}

export function recordRrTombstone(
  empresaId: string | undefined,
  ids: Array<string | number | undefined | null>
): void {
  const norm = normalizeRrEmpresaId(empresaId);
  const key = getTombstoneStorageKey(norm);
  const current = getRrTombstones(norm);
  const now = Date.now();

  for (const rawId of ids) {
    if (rawId === undefined || rawId === null) continue;
    const str = String(rawId).trim();
    if (str) current[str] = now;
  }

  memoryTombstones.set(norm, current);
  try {
    localStorage.setItem(key, JSON.stringify(current));
  } catch (_) {}
}

function isTaskTombstoned(task: Tarefa, tombstones: Record<string, number>): boolean {
  const docId = task._docId !== undefined && task._docId !== null ? String(task._docId).trim() : '';
  const numId = task.id !== undefined && task.id !== null ? String(task.id).trim() : '';
  const tombTs = Math.max(
    docId ? tombstones[docId] || 0 : 0,
    numId ? tombstones[numId] || 0 : 0
  );
  if (!tombTs) return false;
  const createdMs = task.criadoEm ? new Date(task.criadoEm).getTime() : 0;
  return !createdMs || createdMs <= tombTs;
}

function getTaskUpdateTimeMs(task: Tarefa): number {
  const raw =
    task.finalizadoEm ||
    task.iniciadoEm ||
    (task as any).atualizadoEm ||
    task.criadoEm;
  if (!raw) return 0;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function pickNewerTask(a: Tarefa, b: Tarefa): Tarefa {
  const rankA = STATUS_RANK[a.status || 'pending'] || 0;
  const rankB = STATUS_RANK[b.status || 'pending'] || 0;
  if (rankB > rankA) return { ...a, ...b };
  if (rankA > rankB) return { ...b, ...a };
  const tsA = getTaskUpdateTimeMs(a);
  const tsB = getTaskUpdateTimeMs(b);
  return tsB >= tsA ? { ...a, ...b } : { ...b, ...a };
}

/**
 * Combina tarefas vindas de múltiplas fontes (Firestore/Contexto, Canal Servidor R&R, localStorage)
 * sem nunca descartar tarefas delegadas quando o total remoto for <= 50,
 * preservando o estado mais avançado (done > in_progress > pending) e respeitando tombstones.
 */
export function mergeRrTasks(
  sources: Array<Tarefa[] | undefined | null>,
  empresaId?: string,
  maxOpenHours = 5,
  extraDeletedIds: string[] = []
): Tarefa[] {
  const tombstones = { ...getRrTombstones(empresaId) };
  for (const id of extraDeletedIds) {
    if (id && !tombstones[id]) {
      tombstones[id] = Date.now();
    }
  }

  const byKey = new Map<string, Tarefa>();
  const aliasToKey = new Map<string, string>();

  const getAliases = (t: Tarefa): string[] => {
    const aliases: string[] = [];
    if (t._docId !== undefined && t._docId !== null && String(t._docId).trim() !== '') {
      aliases.push(`doc:${String(t._docId).trim()}`);
    }
    if (t.id !== undefined && t.id !== null && String(t.id).trim() !== '') {
      aliases.push(`id:${String(t.id).trim()}`);
    }
    return aliases;
  };

  for (const src of sources) {
    if (!Array.isArray(src)) continue;
    for (const rawTask of src) {
      if (!rawTask) continue;
      if (isTaskTombstoned(rawTask, tombstones)) continue;
      if (isTaskExpired(rawTask, maxOpenHours)) continue;

      const aliases = getAliases(rawTask);
      if (aliases.length === 0) continue;

      let targetKey: string | undefined;
      for (const alias of aliases) {
        const hit = aliasToKey.get(alias);
        if (hit && byKey.has(hit)) {
          targetKey = hit;
          break;
        }
      }

      if (!targetKey) {
        targetKey = aliases[0];
        byKey.set(targetKey, { ...rawTask });
      } else {
        const existing = byKey.get(targetKey)!;
        const merged = pickNewerTask(existing, rawTask);
        // Preserve canonical _docId when one exists
        if (existing._docId && !merged._docId) merged._docId = existing._docId;
        if (rawTask._docId && String(rawTask._docId).startsWith('rr_')) {
          merged._docId = rawTask._docId;
        }
        byKey.set(targetKey, merged);
      }

      for (const alias of aliases) {
        aliasToKey.set(alias, targetKey);
      }
    }
  }

  // Final fingerprint dedup only for identical operational payload (same codigo + qtd + criadoEm + conferente + operador)
  const seenFp = new Set<string>();
  const result: Tarefa[] = [];
  for (const t of byKey.values()) {
    const fp = `${t.codigo || ''}_${t.quantidade || ''}_${t.criadoEm || ''}_${t.conferente || ''}_${t.operador || ''}`;
    if (fp.length > 15 && seenFp.has(fp)) continue;
    if (fp.length > 15) seenFp.add(fp);
    result.push(t);
  }

  return result.sort((a, b) => String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')));
}

export function readLocalRrTasks(empresaId?: string): Tarefa[] {
  const norm = normalizeRrEmpresaId(empresaId);
  const candidates: Tarefa[] = [];
  const keys = Array.from(
    new Set([
      `tasks_${empresaId || norm}`,
      `tarefas_rows_${empresaId || norm}`,
      `tasks_${norm}`,
      `tarefas_rows_${norm}`
    ])
  );

  for (const k of keys) {
    try {
      const raw = localStorage.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          candidates.push(...parsed);
        }
      }
    } catch (_) {}
  }

  const mem = memoryLocalTasks.get(norm);
  if (mem && mem.length > 0) {
    candidates.push(...mem);
  }

  return candidates;
}

export function writeLocalRrTasks(empresaId: string | undefined, tasks: Tarefa[]): void {
  const norm = normalizeRrEmpresaId(empresaId);
  memoryLocalTasks.set(norm, tasks);

  // Protect localStorage from oversized YTD payloads: always keep all non-done tasks + newest done tasks
  const openTasks = tasks.filter(t => t.status !== 'done');
  const doneTasks = tasks.filter(t => t.status === 'done');
  const safePayload =
    doneTasks.length > 400
      ? [...openTasks, ...doneTasks.slice(0, 400)]
      : tasks;

  const serialized = JSON.stringify(safePayload);
  const keys = Array.from(
    new Set([
      `tasks_${empresaId || norm}`,
      `tarefas_rows_${empresaId || norm}`,
      `tasks_${norm}`,
      `tarefas_rows_${norm}`
    ])
  );
  for (const k of keys) {
    try {
      localStorage.setItem(k, serialized);
    } catch (_) {
      // Fallback compact save keeping at least active tasks + recent 50 done tasks
      try {
        localStorage.setItem(k, JSON.stringify([...openTasks, ...doneTasks.slice(0, 50)]));
      } catch (_) {}
    }
  }
}

export function notifyRrTasksChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('app_data_updated'));
  window.dispatchEvent(new CustomEvent('local_data_changed'));
  window.dispatchEvent(new CustomEvent('tasks_updated'));
  window.dispatchEvent(new CustomEvent('tarefas_updated'));
}

interface PendingRrOp {
  op: 'create' | 'update' | 'delete';
  docId: string;
  empresaId: string;
  task?: any;
  partial?: any;
  queuedAt: number;
}

function enqueuePendingRrOp(opItem: PendingRrOp): void {
  const key = getPendingSyncKey(opItem.empresaId);
  try {
    const raw = localStorage.getItem(key);
    const list: PendingRrOp[] = raw ? JSON.parse(raw) : [];
    const filtered = Array.isArray(list)
      ? list.filter(x => !(x.op === opItem.op && x.docId === opItem.docId))
      : [];
    filtered.push(opItem);
    localStorage.setItem(key, JSON.stringify(filtered.slice(-100)));
  } catch (_) {}
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 4500): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...init,
      signal: controller ? controller.signal : undefined
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function dispatchRrTaskReliable(
  newTaskInput: Omit<Tarefa, '_docId' | 'id'> & { empresaId: string; id?: number | string; _docId?: string },
  empresaId: string
): Promise<{
  task: Tarefa;
  deliveredViaServer: boolean;
  deliveredViaFirestore: boolean;
  quotaLimited: boolean;
}> {
  const norm = normalizeRrEmpresaId(empresaId);
  const generated = generateUniqueRrTaskId();
  const docId = newTaskInput._docId ? String(newTaskInput._docId) : generated.docId;
  const numericId = newTaskInput.id !== undefined && newTaskInput.id !== null ? newTaskInput.id : generated.id;

  const fullTask: Tarefa & { empresaId: string; atualizadoEm: string } = {
    ...(newTaskInput as any),
    id: numericId,
    _docId: docId,
    empresaId: norm,
    atualizadoEm: new Date().toISOString()
  };

  // 1. Persiste imediatamente no estado local & localStorage
  const currentLocal = readLocalRrTasks(empresaId);
  const mergedLocal = mergeRrTasks([[fullTask], currentLocal], empresaId);
  writeLocalRrTasks(empresaId, mergedLocal);
  notifyRrTasksChanged();

  // 2. Publica no canal compartilhado do servidor (/api/rr/tasks + SSE broadcast)
  let deliveredViaServer = false;
  if (typeof fetch === 'function') {
    try {
      const resp = await fetchWithTimeout('/api/rr/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task: fullTask, empresaId: norm }),
        keepalive: true
      });
      deliveredViaServer = resp.ok;
    } catch (_) {
      deliveredViaServer = false;
    }
  }

  // 3. Tenta persistir no Firestore com guarda de cota
  let deliveredViaFirestore = false;
  let quotaLimited = isFirestoreQuotaPaused();

  if (!quotaLimited) {
    try {
      await TarefasRepository.create(fullTask as any, norm);
      deliveredViaFirestore = true;
      clearFirestoreQuotaPause();
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreQuotaExhausted();
        quotaLimited = true;
      }
    }
  }

  if (!deliveredViaServer || !deliveredViaFirestore) {
    enqueuePendingRrOp({
      op: 'create',
      docId,
      empresaId: norm,
      task: fullTask,
      queuedAt: Date.now()
    });
  }

  return {
    task: fullTask,
    deliveredViaServer,
    deliveredViaFirestore,
    quotaLimited
  };
}

export async function updateRrTaskReliable(
  task: Tarefa,
  partial: Partial<Tarefa>,
  empresaId: string
): Promise<{
  updatedTask: Tarefa;
  deliveredViaServer: boolean;
  deliveredViaFirestore: boolean;
}> {
  const norm = normalizeRrEmpresaId(empresaId);
  const docId = String(task._docId || task.id);
  const updatedTask: Tarefa = {
    ...task,
    ...partial,
    _docId: task._docId || docId,
    id: task.id,
    atualizadoEm: new Date().toISOString()
  } as any;

  // 1. Atualiza localStorage imediatamente
  const currentLocal = readLocalRrTasks(empresaId);
  const mergedLocal = mergeRrTasks([[updatedTask], currentLocal], empresaId);
  writeLocalRrTasks(empresaId, mergedLocal);
  notifyRrTasksChanged();

  // 2. Atualiza no canal compartilhado do servidor + SSE
  let deliveredViaServer = false;
  if (typeof fetch === 'function') {
    try {
      const resp = await fetchWithTimeout(`/api/rr/tasks/${encodeURIComponent(docId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ partial, task: updatedTask, empresaId: norm }),
        keepalive: true
      });
      deliveredViaServer = resp.ok;
    } catch (_) {}
  }

  // 3. Atualiza no Firestore respeitando pausa de cota
  let deliveredViaFirestore = false;
  if (!isFirestoreQuotaPaused() && docId) {
    try {
      await TarefasRepository.update(docId, partial, norm);
      deliveredViaFirestore = true;
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreQuotaExhausted();
      }
    }
  }

  if (!deliveredViaServer || !deliveredViaFirestore) {
    enqueuePendingRrOp({
      op: 'update',
      docId,
      empresaId: norm,
      partial,
      task: updatedTask,
      queuedAt: Date.now()
    });
  }

  return { updatedTask, deliveredViaServer, deliveredViaFirestore };
}

export async function deleteRrTaskReliable(
  task: Tarefa,
  empresaId: string
): Promise<void> {
  const norm = normalizeRrEmpresaId(empresaId);
  const docId = String(task._docId || task.id);
  recordRrTombstone(empresaId, [task._docId, task.id]);

  const remaining = readLocalRrTasks(empresaId).filter(
    x => String(x.id) !== String(task.id) && (!task._docId || String(x._docId) !== String(task._docId))
  );
  writeLocalRrTasks(empresaId, remaining);
  notifyRrTasksChanged();

  if (typeof fetch === 'function') {
    try {
      await fetchWithTimeout(
        `/api/rr/tasks/${encodeURIComponent(docId)}?empresaId=${encodeURIComponent(norm)}&numericId=${encodeURIComponent(String(task.id ?? ''))}`,
        { method: 'DELETE', keepalive: true }
      );
    } catch (_) {}
  }

  if (!isFirestoreQuotaPaused() && task._docId) {
    try {
      await TarefasRepository.delete(task._docId, norm);
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreQuotaExhausted();
      }
    }
  }
}

export async function flushPendingRrSync(empresaId: string): Promise<void> {
  const norm = normalizeRrEmpresaId(empresaId);
  const key = getPendingSyncKey(norm);
  let queue: PendingRrOp[] = [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return;
    queue = parsed;
  } catch (_) {
    return;
  }

  const remaining: PendingRrOp[] = [];
  for (const item of queue) {
    let serverOk = true;
    let fsOk = !isFirestoreQuotaPaused();

    if (typeof fetch === 'function') {
      try {
        if (item.op === 'create' && item.task) {
          const r = await fetchWithTimeout('/api/rr/tasks', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ task: item.task, empresaId: norm })
          });
          serverOk = r.ok;
        } else if (item.op === 'update' && item.docId) {
          const r = await fetchWithTimeout(`/api/rr/tasks/${encodeURIComponent(item.docId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ partial: item.partial || {}, task: item.task, empresaId: norm })
          });
          serverOk = r.ok;
        }
      } catch (_) {
        serverOk = false;
      }
    }

    if (fsOk) {
      try {
        if (item.op === 'create' && item.task) {
          await TarefasRepository.create(item.task, norm);
        } else if (item.op === 'update' && item.docId) {
          await TarefasRepository.update(item.docId, item.partial || {}, norm);
        }
      } catch (err) {
        if (isFirestoreQuotaError(err)) {
          markFirestoreQuotaExhausted();
        }
        fsOk = false;
      }
    }

    // Drop operations older than 12 hours
    if ((!serverOk || !fsOk) && Date.now() - item.queuedAt < 12 * 60 * 60 * 1000) {
      remaining.push(item);
    }
  }

  try {
    if (remaining.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(remaining));
    }
  } catch (_) {}
}

/**
 * Conecta no stream em tempo real (SSE + HTTP fallback) do canal compartilhado /api/rr/tasks.
 * Custo zero de leituras no Firestore — mantém Conferente e Empilhador sincronizados mesmo com cota esgotada.
 */
export function subscribeRrTasksChannel(
  empresaId: string,
  onServerSnapshot: (tasks: Tarefa[], deletedIds: string[]) => void
): () => void {
  const norm = normalizeRrEmpresaId(empresaId);
  let closed = false;
  let eventSource: EventSource | null = null;
  let reconnectTimer: any = null;
  let pollTimer: any = null;
  let sseConnected = false;

  const fetchSnapshot = async () => {
    if (closed || typeof fetch !== 'function') return;
    try {
      const resp = await fetchWithTimeout(
        `/api/rr/tasks?empresaId=${encodeURIComponent(norm)}`,
        { method: 'GET', cache: 'no-store' },
        4000
      );
      if (!resp.ok || closed) return;
      const payload = await resp.json();
      if (payload?.success && Array.isArray(payload.tasks)) {
        if (Array.isArray(payload.deletedIds) && payload.deletedIds.length > 0) {
          recordRrTombstone(norm, payload.deletedIds);
        }
        onServerSnapshot(payload.tasks, payload.deletedIds || []);
      }
    } catch (_) {}
  };

  const connectSse = () => {
    if (closed || typeof EventSource === 'undefined') return;
    if (eventSource) {
      try {
        eventSource.close();
      } catch (_) {}
      eventSource = null;
    }

    try {
      const es = new EventSource(`/api/rr/tasks/stream?empresaId=${encodeURIComponent(norm)}`);
      eventSource = es;

      es.onopen = () => {
        sseConnected = true;
      };

      const handlePayload = (rawData: string) => {
        if (closed) return;
        try {
          const parsed = JSON.parse(rawData);
          if (Array.isArray(parsed?.deletedIds) && parsed.deletedIds.length > 0) {
            recordRrTombstone(norm, parsed.deletedIds);
          }
          if (Array.isArray(parsed?.tasks)) {
            onServerSnapshot(parsed.tasks, parsed.deletedIds || []);
          }
        } catch (_) {}
      };

      es.addEventListener('rr_update', (ev: any) => handlePayload(ev.data));
      es.onmessage = (ev) => handlePayload(ev.data);

      es.onerror = () => {
        sseConnected = false;
        try {
          es.close();
        } catch (_) {}
        eventSource = null;
        if (!closed && !reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            fetchSnapshot();
            connectSse();
          }, 5000);
        }
      };
    } catch (_) {
      sseConnected = false;
    }
  };

  fetchSnapshot();
  connectSse();
  flushPendingRrSync(norm).catch(() => {});

  // Light fallback poll ONLY while SSE is disconnected (0 Firestore reads)
  pollTimer = setInterval(() => {
    if (!closed && !sseConnected) {
      fetchSnapshot();
      flushPendingRrSync(norm).catch(() => {});
    }
  }, 15000);

  return () => {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (eventSource) {
      try {
        eventSource.close();
      } catch (_) {}
      eventSource = null;
    }
  };
}

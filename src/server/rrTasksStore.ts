import fs from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import type { Response } from 'express';

export interface ServerRrTask {
  id: number | string;
  _docId?: string;
  empresaId: string;
  codigo: number;
  descricao: string;
  quantidade: number;
  conferente: string;
  operador: string;
  status: 'pending' | 'in_progress' | 'done';
  criadoEm: string;
  iniciadoEm?: string | null;
  finalizadoEm?: string | null;
  duracaoMin?: number | null;
  atualizadoEm?: string;
  tipoOperacao?: string;
  [key: string]: any;
}

interface EmpresaRrBucket {
  tasksById: Record<string, ServerRrTask>;
  tombstones: Record<string, number>; // docId -> deleted timestamp ms
}

interface PersistedRrStore {
  version: number;
  updatedAt: string;
  empresas: Record<string, EmpresaRrBucket>;
}

const DATA_DIR = path.join(process.cwd(), 'public', 'banco-dados', 'hoje');
const STORE_PATH = path.join(DATA_DIR, 'rr_tasks.json');
const MAX_OPEN_HOURS = 5;
const TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_DONE_HISTORY = 500;

const STATUS_RANK: Record<string, number> = {
  pending: 1,
  in_progress: 2,
  done: 3
};

let storeData: PersistedRrStore = {
  version: 1,
  updatedAt: new Date().toISOString(),
  empresas: {}
};

let initialized = false;
let writeQueue: Promise<void> = Promise.resolve();

interface SseClient {
  id: string;
  empresaId: string;
  res: Response;
}

const sseClients = new Set<SseClient>();

export function normalizeRrEmpresaId(empresaId?: string): string {
  const clean = String(empresaId || '').trim();
  if (!clean || clean === 'emp_dono' || clean === 'all') return 'demo';
  return clean;
}

function getTaskPrimaryKey(task: Partial<ServerRrTask>): string {
  if (task._docId !== undefined && task._docId !== null && String(task._docId).trim() !== '') {
    return String(task._docId).trim();
  }
  if (task.id !== undefined && task.id !== null && String(task.id).trim() !== '') {
    return String(task.id).trim();
  }
  return `rr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function isServerTaskExpired(task: Partial<ServerRrTask>, maxHours = MAX_OPEN_HOURS): boolean {
  if (task.status === 'done') return false;
  const refStr = task.iniciadoEm || task.criadoEm;
  let refMs = 0;
  if (refStr) {
    const parsed = new Date(refStr).getTime();
    if (Number.isFinite(parsed) && parsed > 0) refMs = parsed;
  }
  if (!refMs && typeof task.id === 'number' && task.id > 1000000000) {
    refMs = task.id;
  }
  if (!refMs) return false;
  return Date.now() - refMs > maxHours * 60 * 60 * 1000;
}

function chooseFresherTask(existing: ServerRrTask | undefined, incoming: ServerRrTask): ServerRrTask {
  if (!existing) return incoming;
  const exRank = STATUS_RANK[existing.status || 'pending'] || 0;
  const inRank = STATUS_RANK[incoming.status || 'pending'] || 0;

  if (inRank > exRank) return { ...existing, ...incoming };
  if (exRank > inRank) return { ...incoming, ...existing };

  const exTs = new Date(existing.finalizadoEm || existing.iniciadoEm || existing.atualizadoEm || existing.criadoEm || 0).getTime() || 0;
  const inTs = new Date(incoming.finalizadoEm || incoming.iniciadoEm || incoming.atualizadoEm || incoming.criadoEm || 0).getTime() || 0;

  if (inTs >= exTs) {
    return { ...existing, ...incoming };
  }
  return { ...incoming, ...existing };
}

function getOrCreateBucket(normEmpresaId: string): EmpresaRrBucket {
  if (!storeData.empresas[normEmpresaId]) {
    storeData.empresas[normEmpresaId] = { tasksById: {}, tombstones: {} };
  }
  return storeData.empresas[normEmpresaId];
}

function pruneBucket(bucket: EmpresaRrBucket): boolean {
  let changed = false;
  const now = Date.now();

  for (const [docId, ts] of Object.entries(bucket.tombstones)) {
    if (!ts || now - ts > TOMBSTONE_TTL_MS) {
      delete bucket.tombstones[docId];
      changed = true;
    }
  }

  const doneEntries: Array<[string, ServerRrTask]> = [];
  for (const [key, task] of Object.entries(bucket.tasksById)) {
    if (!task || isServerTaskExpired(task)) {
      delete bucket.tasksById[key];
      changed = true;
      continue;
    }
    if (task.status === 'done') {
      doneEntries.push([key, task]);
    }
  }

  if (doneEntries.length > MAX_DONE_HISTORY) {
    doneEntries.sort((a, b) => {
      const ta = new Date(b[1].finalizadoEm || b[1].criadoEm || 0).getTime() || 0;
      const tb = new Date(a[1].finalizadoEm || a[1].criadoEm || 0).getTime() || 0;
      return ta - tb;
    });
    for (let i = MAX_DONE_HISTORY; i < doneEntries.length; i++) {
      delete bucket.tasksById[doneEntries[i][0]];
      changed = true;
    }
  }

  return changed;
}

async function persistStore(): Promise<void> {
  storeData.updatedAt = new Date().toISOString();
  const payload = JSON.stringify(storeData, null, 2);

  writeQueue = writeQueue.then(async () => {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
      await fs.writeFile(tmpPath, payload, 'utf-8');
      await fs.rename(tmpPath, STORE_PATH);
    } catch (err) {
      console.error('[RrTasksStore] Erro ao persistir rr_tasks.json:', err);
    }
  });

  await writeQueue;
}

export async function initRrTasksStore(): Promise<void> {
  if (initialized) return;
  initialized = true;
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    if (existsSync(STORE_PATH)) {
      const raw = await fs.readFile(STORE_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.empresas) {
        storeData = {
          version: Number(parsed.version || 1),
          updatedAt: parsed.updatedAt || new Date().toISOString(),
          empresas: parsed.empresas
        };
        let prunedAny = false;
        for (const bucket of Object.values(storeData.empresas)) {
          if (pruneBucket(bucket)) prunedAny = true;
        }
        if (prunedAny) {
          await persistStore();
        }
      }
    }
  } catch (err) {
    console.warn('[RrTasksStore] Falha ao carregar rr_tasks.json inicial, iniciando vazio:', err);
  }
}

export async function getRrTasks(empresaId?: string): Promise<{ tasks: ServerRrTask[]; deletedIds: string[] }> {
  await initRrTasksStore();
  const norm = normalizeRrEmpresaId(empresaId);
  const bucket = getOrCreateBucket(norm);
  if (pruneBucket(bucket)) {
    persistStore().catch(() => {});
  }
  const tasks = Object.values(bucket.tasksById).sort((a, b) =>
    String(b.criadoEm || '').localeCompare(String(a.criadoEm || ''))
  );
  return {
    tasks,
    deletedIds: Object.keys(bucket.tombstones)
  };
}

export async function upsertRrTasks(
  tasksInput: Partial<ServerRrTask>[],
  empresaId?: string
): Promise<{ tasks: ServerRrTask[]; deletedIds: string[] }> {
  await initRrTasksStore();
  const norm = normalizeRrEmpresaId(empresaId || tasksInput[0]?.empresaId);
  const bucket = getOrCreateBucket(norm);
  const nowIso = new Date().toISOString();

  for (const rawTask of tasksInput) {
    if (!rawTask) continue;
    const key = getTaskPrimaryKey(rawTask);
    const idKey = rawTask.id !== undefined && rawTask.id !== null ? String(rawTask.id).trim() : '';

    // Respect active deletion tombstones unless this is a brand-new task created after the tombstone
    const tombTs = bucket.tombstones[key] || (idKey ? bucket.tombstones[idKey] : 0);
    if (tombTs) {
      const createdMs = rawTask.criadoEm ? new Date(rawTask.criadoEm).getTime() : 0;
      if (!createdMs || createdMs <= tombTs) {
        continue;
      }
      delete bucket.tombstones[key];
      if (idKey) delete bucket.tombstones[idKey];
    }

    const normalizedTask: ServerRrTask = {
      ...(rawTask as ServerRrTask),
      _docId: key,
      id: rawTask.id ?? key,
      empresaId: norm,
      status: (rawTask.status as any) || 'pending',
      criadoEm: rawTask.criadoEm || nowIso,
      atualizadoEm: nowIso
    };

    if (isServerTaskExpired(normalizedTask)) continue;

    // Also resolve collision if another key held same numeric business id
    let existing = bucket.tasksById[key];
    if (!existing && idKey && idKey !== key) {
      for (const [k, t] of Object.entries(bucket.tasksById)) {
        if (String(t.id) === idKey) {
          existing = t;
          if (k !== key) {
            delete bucket.tasksById[k];
          }
          break;
        }
      }
    }

    bucket.tasksById[key] = chooseFresherTask(existing, normalizedTask);
  }

  pruneBucket(bucket);
  await persistStore();

  const snapshot = await getRrTasks(norm);
  broadcastRrEvent(norm, {
    type: 'sync',
    tasks: snapshot.tasks,
    deletedIds: snapshot.deletedIds,
    timestamp: nowIso
  });
  return snapshot;
}

export async function updateRrTaskById(
  docId: string,
  partial: Partial<ServerRrTask>,
  empresaId?: string,
  fullSnapshot?: Partial<ServerRrTask>
): Promise<{ task: ServerRrTask | null; tasks: ServerRrTask[]; deletedIds: string[] }> {
  await initRrTasksStore();
  const cleanKey = String(docId || '').trim();
  const norm = normalizeRrEmpresaId(empresaId || partial?.empresaId || fullSnapshot?.empresaId);
  const bucket = getOrCreateBucket(norm);
  const nowIso = new Date().toISOString();

  let targetKey = cleanKey;
  let existing = bucket.tasksById[cleanKey];

  if (!existing) {
    for (const [k, t] of Object.entries(bucket.tasksById)) {
      if (String(t._docId) === cleanKey || String(t.id) === cleanKey) {
        targetKey = k;
        existing = t;
        break;
      }
    }
  }

  let updatedTask: ServerRrTask | null = null;
  if (existing) {
    updatedTask = chooseFresherTask(existing, {
      ...existing,
      ...partial,
      _docId: existing._docId || targetKey,
      id: existing.id ?? targetKey,
      empresaId: norm,
      atualizadoEm: nowIso
    });
    bucket.tasksById[targetKey] = updatedTask;
  } else if (fullSnapshot) {
    const key = getTaskPrimaryKey({ ...fullSnapshot, _docId: cleanKey });
    updatedTask = {
      ...(fullSnapshot as ServerRrTask),
      ...partial,
      _docId: key,
      id: fullSnapshot.id ?? cleanKey,
      empresaId: norm,
      status: (partial.status || fullSnapshot.status || 'pending') as any,
      criadoEm: fullSnapshot.criadoEm || nowIso,
      atualizadoEm: nowIso
    };
    bucket.tasksById[key] = updatedTask;
  }

  if (updatedTask) {
    pruneBucket(bucket);
    await persistStore();
  }

  const snapshot = await getRrTasks(norm);
  broadcastRrEvent(norm, {
    type: 'sync',
    tasks: snapshot.tasks,
    deletedIds: snapshot.deletedIds,
    timestamp: nowIso
  });

  return {
    task: updatedTask,
    tasks: snapshot.tasks,
    deletedIds: snapshot.deletedIds
  };
}

export async function deleteRrTaskById(
  docId: string,
  empresaId?: string,
  numericId?: string | number
): Promise<{ tasks: ServerRrTask[]; deletedIds: string[] }> {
  await initRrTasksStore();
  const cleanKey = String(docId || '').trim();
  const norm = normalizeRrEmpresaId(empresaId);
  const bucket = getOrCreateBucket(norm);
  const nowMs = Date.now();

  if (cleanKey) {
    bucket.tombstones[cleanKey] = nowMs;
    delete bucket.tasksById[cleanKey];
  }
  if (numericId !== undefined && numericId !== null && String(numericId).trim() !== '') {
    const strId = String(numericId).trim();
    bucket.tombstones[strId] = nowMs;
  }

  for (const [k, t] of Object.entries(bucket.tasksById)) {
    if (
      String(k) === cleanKey ||
      String(t._docId) === cleanKey ||
      String(t.id) === cleanKey ||
      (numericId !== undefined && String(t.id) === String(numericId))
    ) {
      if (t._docId) bucket.tombstones[String(t._docId)] = nowMs;
      if (t.id !== undefined && t.id !== null) bucket.tombstones[String(t.id)] = nowMs;
      delete bucket.tasksById[k];
    }
  }

  pruneBucket(bucket);
  await persistStore();

  const snapshot = await getRrTasks(norm);
  broadcastRrEvent(norm, {
    type: 'sync',
    tasks: snapshot.tasks,
    deletedIds: snapshot.deletedIds,
    timestamp: new Date().toISOString()
  });
  return snapshot;
}

export function addRrSseClient(empresaId: string | undefined, res: Response): () => void {
  const norm = normalizeRrEmpresaId(empresaId);
  const client: SseClient = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    empresaId: norm,
    res
  };
  sseClients.add(client);

  return () => {
    sseClients.delete(client);
  };
}

export function broadcastRrEvent(empresaId: string, payload: any): void {
  const norm = normalizeRrEmpresaId(empresaId);
  const message = `event: rr_update\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of Array.from(sseClients)) {
    if (client.empresaId === norm) {
      try {
        client.res.write(message);
      } catch (_) {
        sseClients.delete(client);
      }
    }
  }
}

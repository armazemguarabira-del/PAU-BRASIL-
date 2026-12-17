import { normalizeRrEmpresaId } from './rrSyncService';

export type WifiChannelName =
  | 'tmr_demands'
  | 'tmr_production'
  | 'tmr_active_timers'
  | 'repack'
  | 'repack_production'
  | 'repack_active_timers'
  | 'repack_validades'
  | 'fefo_demands'
  | 'shelf_items'
  | 'quebras'
  | 'efc_vehicles'
  | 'validades'
  | 'validades_config';

interface PendingWifiOp {
  op: 'upsert' | 'delete';
  channel: WifiChannelName;
  empresaId: string;
  items?: any[];
  itemId?: string;
  queuedAt: number;
}

const CHANNEL_STORAGE_KEY: Record<WifiChannelName, (empresaId: string) => string> = {
  tmr_demands: (cid) => `tmr_demands_${cid}`,
  tmr_production: (cid) => `tmr_prod_sessions_${cid}`,
  tmr_active_timers: (cid) => `tmr_active_timers_map_${cid}`,
  repack: (cid) => `repack_manual_entries_${cid}`,
  repack_production: (cid) => `repack_prod_sessions_${cid}`,
  repack_active_timers: (cid) => `repack_active_timers_map_${cid}`,
  repack_validades: (cid) => `repack_validades_${cid}`,
  fefo_demands: (cid) => `fefo_demands_${cid}`,
  shelf_items: (cid) => `armazem_shelf_items_v2_${cid}`,
  quebras: (cid) => `quebras_manual_entries_${cid}`,
  efc_vehicles: (cid) => `efc_efd_vehicles_${cid}`,
  validades: (cid) => `validades_${cid}`,
  validades_config: (cid) => `hybrid_col:${cid}:validades_config`
};

const CHANNEL_EVENTS: Record<WifiChannelName, string[]> = {
  tmr_demands: ['tmr_demands_updated'],
  tmr_production: ['tmr-production-updated', 'tmr_demands_updated'],
  tmr_active_timers: ['tmr-production-updated', 'tmr_demands_updated'],
  repack: ['repack-updated', 'repack-db-updated', 'repack-production-updated'],
  repack_production: ['repack-production-updated', 'repack-updated'],
  repack_active_timers: ['repack-production-updated', 'repack-updated'],
  repack_validades: ['repack_validades_updated', 'repack-updated'],
  fefo_demands: ['fefo_demands_updated'],
  shelf_items: ['shelf_items_updated', 'despejo_updated', 'local_data_changed'],
  quebras: ['quebras_updated', 'app_data_updated', 'local_data_changed'],
  efc_vehicles: ['efc_vehicles_updated'],
  validades: ['validades_updated', 'app_data_updated'],
  validades_config: ['validades_config_updated']
};

const applyingRemoteChannels = new Set<string>();
const activeChannelConnections = new Map<string, () => void>();
const initialBidirectionalSeedDone = new Set<string>();
const inMemoryChannelCache = new Map<string, any[]>();

export function getWifiChannelMemoryCache(channel: WifiChannelName, empresaId = 'demo'): any[] {
  const norm = normalizeRrEmpresaId(empresaId);
  return inMemoryChannelCache.get(`${norm}:${channel}`) || [];
}

function normalizeOpKey(operador: string): string {
  const clean = String(operador || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  return clean || 'OPERADOR';
}

export function getTmrActiveTimerRecordId(empresaId: string, operador: string): string {
  return `tmr_timer_${normalizeRrEmpresaId(empresaId)}_${normalizeOpKey(operador).replace(/\s+/g, '_')}`;
}

export function getRepackActiveTimerRecordId(empresaId: string, operador: string): string {
  return `repack_timer_${normalizeRrEmpresaId(empresaId)}_${normalizeOpKey(operador).replace(/\s+/g, '_')}`;
}

function getRecordId(item: any): string {
  if (!item || typeof item !== 'object') return '';
  if (item._docId !== undefined && item._docId !== null && String(item._docId).trim() !== '') {
    return String(item._docId).trim();
  }
  if (item.id !== undefined && item.id !== null && String(item.id).trim() !== '') {
    return String(item.id).trim();
  }
  return '';
}

function getStatusRank(item: any): number {
  const s = String(item?.status || item?.statusDespejo || '').toLowerCase();
  if (s === 'done' || s === 'concluído' || s === 'concluido') return 3;
  if (s === 'in_progress' || s === 'em andamento') return 2;
  if (s === 'pending' || s === 'pendente') return 1;
  return 0;
}

function getItemTs(item: any): number {
  const raw =
    item?.updatedAtMs ||
    item?._atualizadoEm ||
    item?.atualizadoEm ||
    item?.updatedAt ||
    item?.recontadoEm ||
    item?.finalizadoEm ||
    item?.iniciadoEm ||
    item?._criadoEm ||
    item?.criadoEm ||
    item?.cadastradoEm ||
    item?.endMs ||
    item?.pauseStartMs ||
    item?.sessionStartMs ||
    0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (!raw) return 0;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function pickFresher(existing: any, incoming: any): any {
  if (!existing) return incoming;
  const exRank = getStatusRank(existing);
  const inRank = getStatusRank(incoming);
  if (inRank > exRank) return { ...existing, ...incoming };
  if (exRank > inRank) return { ...incoming, ...existing };
  if (getItemTs(incoming) >= getItemTs(existing)) {
    return {
      ...existing,
      ...incoming,
      dataColeta: incoming.dataColeta || existing.dataColeta,
      bloco: incoming.bloco !== undefined && incoming.bloco !== '' ? incoming.bloco : existing.bloco,
      cadastradoEm: incoming.cadastradoEm || existing.cadastradoEm
    };
  }
  return {
    ...incoming,
    ...existing,
    dataColeta: existing.dataColeta || incoming.dataColeta,
    bloco: existing.bloco !== undefined && existing.bloco !== '' ? existing.bloco : incoming.bloco,
    cadastradoEm: existing.cadastradoEm || incoming.cadastradoEm
  };
}

export function isApplyingWifiRemote(channel: WifiChannelName): boolean {
  return applyingRemoteChannels.has(channel);
}

function getPendingKey(empresaId: string): string {
  return `wifi_pending_ops_${normalizeRrEmpresaId(empresaId)}`;
}

function getDeletedKey(channel: WifiChannelName, empresaId: string): string {
  return `wifi_deleted_${channel}_${normalizeRrEmpresaId(empresaId)}`;
}

function readDeletedSet(channel: WifiChannelName, empresaId: string): Set<string> {
  const set = new Set<string>();
  try {
    const raw = localStorage.getItem(getDeletedKey(channel, empresaId));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) parsed.forEach(id => set.add(String(id)));
    }
    if (channel === 'shelf_items') {
      const shelfDel = localStorage.getItem(`armazem_shelf_deleted_ids_${empresaId}`);
      if (shelfDel) JSON.parse(shelfDel).forEach((id: any) => set.add(String(id)));
    } else if (channel === 'quebras') {
      const qDel = localStorage.getItem(`quebras_deleted_ids_${empresaId}`);
      if (qDel) JSON.parse(qDel).forEach((id: any) => set.add(String(id)));
    }
  } catch (_) {}
  return set;
}

function recordDeletedIds(channel: WifiChannelName, ids: string[], empresaId: string): void {
  if (!ids || ids.length === 0) return;
  try {
    const cur = readDeletedSet(channel, empresaId);
    ids.forEach(id => cur.add(String(id)));
    localStorage.setItem(getDeletedKey(channel, empresaId), JSON.stringify(Array.from(cur).slice(-400)));
  } catch (_) {}
}

export function mergeChannelArrays(
  channel: WifiChannelName,
  localItems: any[],
  incomingItems: any[],
  deletedIds: string[] = [],
  empresaId = 'demo'
): any[] {
  const delSet = readDeletedSet(channel, empresaId);
  deletedIds.forEach(id => delSet.add(String(id)));

  // Special shape for efc_vehicles: single wrapper object { id: empresaId, vehicles: [...] }
  if (channel === 'efc_vehicles') {
    const wrapper = incomingItems.find(x => Array.isArray(x?.vehicles));
    if (!wrapper) return localItems;
    const map = new Map<string, any>();
    (localItems || []).forEach(v => {
      if (v?.id) map.set(String(v.id), v);
    });
    wrapper.vehicles.forEach((v: any) => {
      if (v?.id) map.set(String(v.id), pickFresher(map.get(String(v.id)), v));
    });
    return Array.from(map.values());
  }

  const map = new Map<string, any>();
  for (const item of localItems || []) {
    const id = getRecordId(item);
    if (!id || delSet.has(id)) continue;
    map.set(id, item);
  }
  for (const item of incomingItems || []) {
    const id = getRecordId(item);
    if (!id || delSet.has(id)) continue;
    map.set(id, pickFresher(map.get(id), item));
  }
  return Array.from(map.values()).sort((a, b) => getItemTs(b) - getItemTs(a));
}

function applyIncomingActiveTimersMap(
  incomingItems: any[],
  deletedIds: string[],
  empresaId: string,
  mode: 'snapshot' | 'upsert' | 'delete',
  deletedId?: string,
  timerChannel: 'tmr_active_timers' | 'repack_active_timers' = 'tmr_active_timers'
): void {
  if (typeof window === 'undefined') return;
  const norm = normalizeRrEmpresaId(empresaId);
  const storageKeys = Array.from(
    new Set([CHANNEL_STORAGE_KEY[timerChannel](empresaId), CHANNEL_STORAGE_KEY[timerChannel](norm)])
  );
  const getIdFn =
    timerChannel === 'repack_active_timers' ? getRepackActiveTimerRecordId : getTmrActiveTimerRecordId;
  const delSet = new Set(deletedIds.map(String));
  if (deletedId) delSet.add(String(deletedId));

  applyingRemoteChannels.add(timerChannel);
  try {
    for (const key of storageKeys) {
      let currentMap: Record<string, any> = {};
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            currentMap = parsed;
          }
        }
      } catch (_) {}

      const nextMap: Record<string, any> = {};
      for (const [opKey, existing] of Object.entries(currentMap)) {
        if (!existing || existing.status === 'idle') continue;
        const recId = getRecordId(existing) || getIdFn(norm, existing.operador || opKey);
        if (delSet.has(recId) || delSet.has(opKey)) continue;
        nextMap[opKey] = existing;
      }

      if (mode !== 'delete') {
        for (const item of incomingItems || []) {
          if (!item || typeof item !== 'object') continue;
          const recId = getRecordId(item);
          if (recId && delSet.has(recId)) continue;
          const opKey = normalizeOpKey(item.operador || '');
          if (item.status === 'idle') {
            delete nextMap[opKey];
            continue;
          }
          nextMap[opKey] = pickFresher(nextMap[opKey], item);
        }
      }

      const nextJson = JSON.stringify(nextMap);
      if (nextJson !== JSON.stringify(currentMap)) {
        try {
          localStorage.setItem(key, nextJson);
        } catch (_) {}
      }
    }

    for (const evName of CHANNEL_EVENTS[timerChannel]) {
      window.dispatchEvent(new Event(evName));
    }
  } finally {
    setTimeout(() => applyingRemoteChannels.delete(timerChannel), 0);
  }
}

export function applyIncomingChannelData(
  channel: WifiChannelName,
  incomingItems: any[],
  deletedIds: string[],
  empresaId: string,
  mode: 'snapshot' | 'upsert' | 'delete',
  deletedId?: string
): void {
  if (typeof window === 'undefined') return;

  if (channel === 'tmr_active_timers' || channel === 'repack_active_timers') {
    applyIncomingActiveTimersMap(incomingItems, deletedIds, empresaId, mode, deletedId, channel);
    return;
  }

  const norm = normalizeRrEmpresaId(empresaId);
  const keyCandidates =
    channel === 'validades'
      ? [CHANNEL_STORAGE_KEY.validades(norm)]
      : [CHANNEL_STORAGE_KEY[channel](empresaId), CHANNEL_STORAGE_KEY[channel](norm)];
  const storageKeys = Array.from(new Set(keyCandidates));

  if (deletedIds.length > 0) {
    recordDeletedIds(channel, deletedIds, empresaId);
  }
  if (deletedId) {
    recordDeletedIds(channel, [deletedId], empresaId);
  }

  applyingRemoteChannels.add(channel);
  try {
    let memoryUpdated: any[] | null = null;
    for (const key of storageKeys) {
      let current: any[] = [];
      const memPrev = inMemoryChannelCache.get(`${norm}:${channel}`);
      if (Array.isArray(memPrev) && memPrev.length > 0) {
        current = memPrev;
      } else {
        try {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) current = parsed;
          }
        } catch (_) {}
      }

      let next: any[] = current;
      if (mode === 'delete' && deletedId) {
        next = current.filter(x => getRecordId(x) !== deletedId && String(x?.id) !== deletedId);
      } else {
        if (incomingItems.length === 0 && deletedIds.length === 0) continue;
        next = mergeChannelArrays(channel, current, incomingItems, deletedIds, empresaId);
      }

      memoryUpdated = next;
      inMemoryChannelCache.set(`${norm}:${channel}`, next);

      if (JSON.stringify(next) !== JSON.stringify(current)) {
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch (_) {
          // Evita falhas por limite de 5MB do localStorage mantendo dados no espelho em memória
          if (channel === 'validades') {
            try {
              localStorage.removeItem(`armazem_validades_${norm}`);
              localStorage.removeItem(`armazem_validades_${empresaId}`);
              localStorage.setItem(key, JSON.stringify(next));
            } catch (_) {}
          }
        }
      }
    }

    if (channel === 'validades') {
      // Migra e limpa cópias redundantes para proteger a cota de 5MB do localStorage
      const redundantKeys = Array.from(
        new Set([
          `hybrid_col:${empresaId}:validades`,
          `hybrid_col:${norm}:validades`,
          `armazem_validades_${empresaId}`,
          `armazem_validades_${norm}`,
          ...(empresaId !== norm ? [`validades_${empresaId}`] : [])
        ])
      );
      for (const lk of redundantKeys) {
        try {
          const rawLegacy = localStorage.getItem(lk);
          if (rawLegacy) {
            const parsedLegacy = JSON.parse(rawLegacy);
            if (Array.isArray(parsedLegacy) && parsedLegacy.length > 0) {
              const primaryKey = CHANNEL_STORAGE_KEY.validades(norm);
              const curArr = memoryUpdated || inMemoryChannelCache.get(`${norm}:validades`) || [];
              const mergedLegacy = mergeChannelArrays('validades', curArr, parsedLegacy, deletedIds, empresaId);
              inMemoryChannelCache.set(`${norm}:validades`, mergedLegacy);
              try {
                localStorage.setItem(primaryKey, JSON.stringify(mergedLegacy));
              } catch (_) {}
            }
            localStorage.removeItem(lk);
          }
        } catch (_) {}
      }
    }

    for (const evName of CHANNEL_EVENTS[channel]) {
      window.dispatchEvent(new Event(evName));
    }
  } finally {
    setTimeout(() => applyingRemoteChannels.delete(channel), 0);
  }
}

function enqueuePendingOp(op: PendingWifiOp): void {
  if (typeof window === 'undefined') return;
  try {
    const key = getPendingKey(op.empresaId);
    const raw = localStorage.getItem(key);
    const list: PendingWifiOp[] = raw ? JSON.parse(raw) : [];
    const next = [...(Array.isArray(list) ? list : []), op].slice(-200);
    localStorage.setItem(key, JSON.stringify(next));
  } catch (_) {}
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 4500): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, { ...init, signal: controller ? controller.signal : undefined });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function pushWifiChannelUpsert(
  channel: WifiChannelName,
  items: any[],
  empresaId = 'demo'
): Promise<boolean> {
  if (applyingRemoteChannels.has(channel) || !items || items.length === 0) return false;
  const norm = normalizeRrEmpresaId(empresaId);

  // Instant same-browser-tab broadcast via BroadcastChannel
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const bc = new BroadcastChannel(`af_wifi_sync_${norm}`);
      bc.postMessage({ type: 'upsert', channel, items, deletedIds: [] });
      bc.close();
    } catch (_) {}
  }

  if (typeof fetch !== 'function') return false;

  try {
    const resp = await fetchWithTimeout(`/api/wifi/channels/${encodeURIComponent(channel)}/upsert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, empresaId: norm }),
      keepalive: true
    });
    if (resp.ok) return true;
  } catch (_) {}

  enqueuePendingOp({
    op: 'upsert',
    channel,
    empresaId: norm,
    items,
    queuedAt: Date.now()
  });
  return false;
}

export async function pushWifiChannelDelete(
  channel: WifiChannelName,
  itemId: string,
  empresaId = 'demo'
): Promise<boolean> {
  if (applyingRemoteChannels.has(channel) || !itemId) return false;
  const norm = normalizeRrEmpresaId(empresaId);
  recordDeletedIds(channel, [itemId], empresaId);

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const bc = new BroadcastChannel(`af_wifi_sync_${norm}`);
      bc.postMessage({ type: 'delete', channel, deletedId: itemId, deletedIds: [itemId] });
      bc.close();
    } catch (_) {}
  }

  if (typeof fetch !== 'function') return false;

  try {
    const resp = await fetchWithTimeout(`/api/wifi/channels/${encodeURIComponent(channel)}/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: itemId, empresaId: norm }),
      keepalive: true
    });
    if (resp.ok) return true;
  } catch (_) {}

  enqueuePendingOp({
    op: 'delete',
    channel,
    empresaId: norm,
    itemId,
    queuedAt: Date.now()
  });
  return false;
}

export async function flushPendingWifiOps(empresaId: string): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  const norm = normalizeRrEmpresaId(empresaId);
  const key = getPendingKey(norm);
  let list: PendingWifiOp[] = [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    list = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0) return;
  } catch (_) {
    return;
  }

  const remaining: PendingWifiOp[] = [];
  for (const op of list) {
    let ok = false;
    try {
      if (op.op === 'upsert' && op.items) {
        const r = await fetchWithTimeout(`/api/wifi/channels/${encodeURIComponent(op.channel)}/upsert`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: op.items, empresaId: norm })
        });
        ok = r.ok;
      } else if (op.op === 'delete' && op.itemId) {
        const r = await fetchWithTimeout(`/api/wifi/channels/${encodeURIComponent(op.channel)}/delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: op.itemId, empresaId: norm })
        });
        ok = r.ok;
      }
    } catch (_) {
      ok = false;
    }

    if (!ok && Date.now() - op.queuedAt < 24 * 60 * 60 * 1000) {
      remaining.push(op);
    }
  }

  try {
    if (remaining.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(remaining));
  } catch (_) {}
}

/**
 * Sincronização bidirecional (Server Wi-Fi <-> LocalStorage) sem depender do Firestore.
 * Puxa registros remotos, envia registros locais ainda ausentes/mais novos no servidor e unifica ambos.
 */
export async function syncWifiChannelBidirectional(
  channel: WifiChannelName,
  empresaId = 'demo',
  localItemsOverride?: any[]
): Promise<{ items: any[]; deletedIds: string[] }> {
  const norm = normalizeRrEmpresaId(empresaId);
  if (typeof fetch !== 'function') {
    return { items: localItemsOverride || [], deletedIds: [] };
  }

  const readLocal = (): any[] => {
    if (Array.isArray(localItemsOverride)) return localItemsOverride;
    if (typeof window === 'undefined') return [];
    const keyCandidates = [CHANNEL_STORAGE_KEY[channel](empresaId), CHANNEL_STORAGE_KEY[channel](norm)];
    if (channel === 'validades') {
      keyCandidates.push(
        `armazem_validades_${empresaId}`,
        `armazem_validades_${norm}`,
        `hybrid_col:${empresaId}:validades`,
        `hybrid_col:${norm}:validades`
      );
    }
    const keys = Array.from(new Set(keyCandidates));
    const all: any[] = [];
    for (const k of keys) {
      try {
        const raw = localStorage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) all.push(...parsed);
        }
      } catch (_) {}
    }
    return all;
  };

  try {
    const resp = await fetchWithTimeout(
      `/api/wifi/channels/${encodeURIComponent(channel)}?empresaId=${encodeURIComponent(norm)}`,
      { method: 'GET', cache: 'no-store' }
    );
    if (!resp.ok) {
      return { items: readLocal(), deletedIds: [] };
    }
    const data = await resp.json();
    const serverItems: any[] = Array.isArray(data?.items) ? data.items : [];
    const deletedIds: string[] = Array.isArray(data?.deletedIds) ? data.deletedIds : [];
    const delSet = new Set(deletedIds.map(String));
    const localItems = readLocal();

    if (channel === 'efc_vehicles') {
      const serverWrapper = serverItems.find(x => Array.isArray(x?.vehicles));
      const serverCount = serverWrapper?.vehicles?.length || 0;
      if (localItems.length > 0 && serverCount === 0) {
        await pushWifiChannelUpsert(
          'efc_vehicles',
          [{ id: norm, vehicles: localItems, updatedAt: new Date().toISOString() }],
          norm
        );
      }
      const mergedVehicles = mergeChannelArrays('efc_vehicles', localItems, serverItems, deletedIds, empresaId);
      if (serverItems.length > 0) {
        applyIncomingChannelData('efc_vehicles', serverItems, deletedIds, empresaId, 'snapshot');
      }
      return { items: mergedVehicles, deletedIds };
    }

    const serverMap = new Map<string, any>();
    for (const s of serverItems) {
      const id = getRecordId(s);
      if (id) serverMap.set(id, s);
    }

    const toPush: any[] = [];
    for (const loc of localItems) {
      const id = getRecordId(loc);
      if (!id || delSet.has(id)) continue;
      const srv = serverMap.get(id);
      if (!srv) {
        toPush.push(loc);
      } else {
        const locRank = getStatusRank(loc);
        const srvRank = getStatusRank(srv);
        if (locRank > srvRank || (locRank === srvRank && getItemTs(loc) > getItemTs(srv))) {
          toPush.push(loc);
        }
      }
    }

    if (toPush.length > 0) {
      await pushWifiChannelUpsert(channel, toPush, norm);
    }

    const merged = mergeChannelArrays(channel, localItems, serverItems, deletedIds, empresaId);
    if (merged.length > 0 || serverItems.length > 0 || deletedIds.length > 0) {
      applyIncomingChannelData(channel, merged, deletedIds, empresaId, 'snapshot');
    }

    return { items: merged, deletedIds };
  } catch (_) {
    return { items: readLocal(), deletedIds: [] };
  }
}

export async function seedInitialLocalChannelsToServer(empresaId = 'demo'): Promise<void> {
  if (typeof window === 'undefined') return;
  const norm = normalizeRrEmpresaId(empresaId);
  if (initialBidirectionalSeedDone.has(norm)) return;
  initialBidirectionalSeedDone.add(norm);

  try {
    await Promise.allSettled([
      syncWifiChannelBidirectional('tmr_demands', empresaId),
      syncWifiChannelBidirectional('tmr_production', empresaId),
      syncWifiChannelBidirectional('repack', empresaId),
      syncWifiChannelBidirectional('repack_production', empresaId),
      syncWifiChannelBidirectional('repack_validades', empresaId),
      syncWifiChannelBidirectional('efc_vehicles', empresaId)
    ]);

    // Push active TMR & Repack timers to server so Conferente/Dashboards see them immediately
    const pushTimerChannel = async (
      timerChannel: 'tmr_active_timers' | 'repack_active_timers',
      getIdFn: (e: string, op: string) => string
    ) => {
      const timerKeys = Array.from(
        new Set([CHANNEL_STORAGE_KEY[timerChannel](empresaId), CHANNEL_STORAGE_KEY[timerChannel](norm)])
      );
      const activeToPush: any[] = [];
      for (const k of timerKeys) {
        try {
          const raw = localStorage.getItem(k);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            Object.values(parsed).forEach((st: any) => {
              if (st && st.status && st.status !== 'idle' && st.operador) {
                activeToPush.push({
                  ...st,
                  id: st.id || getIdFn(norm, st.operador),
                  _atualizadoEm: st._atualizadoEm || new Date().toISOString()
                });
              }
            });
          }
        } catch (_) {}
      }
      if (activeToPush.length > 0) {
        await pushWifiChannelUpsert(timerChannel, activeToPush, norm);
      }
    };

    await Promise.allSettled([
      pushTimerChannel('tmr_active_timers', getTmrActiveTimerRecordId),
      pushTimerChannel('repack_active_timers', getRepackActiveTimerRecordId)
    ]);
  } catch (_) {}
}

export async function syncActiveTmrTimersFromServer(empresaId = 'demo'): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  const norm = normalizeRrEmpresaId(empresaId);
  try {
    const resp = await fetchWithTimeout(
      `/api/wifi/channels/tmr_active_timers?empresaId=${encodeURIComponent(norm)}`,
      { method: 'GET', cache: 'no-store' }
    );
    if (!resp.ok) return;
    const data = await resp.json();
    const items = Array.isArray(data?.items) ? data.items : [];
    const deletedIds = Array.isArray(data?.deletedIds) ? data.deletedIds : [];
    if (items.length > 0 || deletedIds.length > 0) {
      applyIncomingActiveTimersMap(items, deletedIds, empresaId, 'snapshot');
    }
  } catch (_) {}
}

/**
 * Inicia a ponte em tempo real (SSE + BroadcastChannel + fila offline) para todos os módulos operacionais
 * via servidor Wi-Fi / Nuvem, com custo zero no Firestore.
 */
export function startWifiRealtimeBridge(empresaId: string): () => void {
  if (typeof window === 'undefined') return () => {};
  const norm = normalizeRrEmpresaId(empresaId);

  const existing = activeChannelConnections.get(norm);
  if (existing) return existing;

  let closed = false;
  let es: EventSource | null = null;
  let reconnectTimer: any = null;
  let bc: BroadcastChannel | null = null;

  const handleMessage = (payload: any) => {
    if (closed || !payload) return;
    if (payload.type === 'snapshot' && payload.channels) {
      for (const [ch, data] of Object.entries(payload.channels) as Array<[WifiChannelName, any]>) {
        if (CHANNEL_STORAGE_KEY[ch]) {
          applyIncomingChannelData(
            ch,
            Array.isArray(data?.items) ? data.items : [],
            Array.isArray(data?.deletedIds) ? data.deletedIds : [],
            empresaId,
            'snapshot'
          );
        }
      }
      return;
    }
    if (payload.channel && CHANNEL_STORAGE_KEY[payload.channel as WifiChannelName]) {
      applyIncomingChannelData(
        payload.channel as WifiChannelName,
        Array.isArray(payload.items) ? payload.items : [],
        Array.isArray(payload.deletedIds) ? payload.deletedIds : [],
        empresaId,
        payload.type === 'delete' ? 'delete' : 'upsert',
        payload.deletedId
      );
    }
  };

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(`af_wifi_sync_${norm}`);
      bc.onmessage = (ev) => handleMessage(ev.data);
    } catch (_) {}
  }

  const connect = () => {
    if (closed || typeof EventSource === 'undefined') return;
    if (es) {
      try { es.close(); } catch (_) {}
      es = null;
    }
    try {
      const source = new EventSource(`/api/wifi/channels/stream?empresaId=${encodeURIComponent(norm)}`);
      es = source;
      source.onopen = () => {
        flushPendingWifiOps(norm).catch(() => {});
        seedInitialLocalChannelsToServer(empresaId).catch(() => {});
      };
      source.addEventListener('wifi_sync', (ev: any) => {
        try {
          handleMessage(JSON.parse(ev.data));
        } catch (_) {}
      });
      source.onerror = () => {
        try { source.close(); } catch (_) {}
        es = null;
        if (!closed && !reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect();
          }, 5000);
        }
      };
    } catch (_) {}
  };

  const handleOnline = () => {
    flushPendingWifiOps(norm).catch(() => {});
    if (!es) connect();
  };

  window.addEventListener('online', handleOnline);
  connect();
  flushPendingWifiOps(norm).catch(() => {});
  seedInitialLocalChannelsToServer(empresaId).catch(() => {});

  const cleanup = () => {
    closed = true;
    activeChannelConnections.delete(norm);
    window.removeEventListener('online', handleOnline);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (es) {
      try { es.close(); } catch (_) {}
      es = null;
    }
    if (bc) {
      try { bc.close(); } catch (_) {}
      bc = null;
    }
  };

  activeChannelConnections.set(norm, cleanup);
  return cleanup;
}

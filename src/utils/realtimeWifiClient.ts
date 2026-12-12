import { normalizeRrEmpresaId } from './rrSyncService';

export type WifiChannelName =
  | 'tmr_demands'
  | 'tmr_production'
  | 'fefo_demands'
  | 'shelf_items'
  | 'quebras'
  | 'efc_vehicles'
  | 'validades';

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
  tmr_production: (cid) => `tmr_production_sessions_${cid}`,
  fefo_demands: (cid) => `fefo_demands_${cid}`,
  shelf_items: (cid) => `armazem_shelf_items_v2_${cid}`,
  quebras: (cid) => `quebras_manual_entries_${cid}`,
  efc_vehicles: (cid) => `efc_efd_vehicles_${cid}`,
  validades: (cid) => `hybrid_col:${cid}:validades`
};

const CHANNEL_EVENTS: Record<WifiChannelName, string[]> = {
  tmr_demands: ['tmr_demands_updated'],
  tmr_production: ['tmr_production_updated', 'tmr_demands_updated'],
  fefo_demands: ['fefo_demands_updated'],
  shelf_items: ['shelf_items_updated', 'despejo_updated', 'local_data_changed'],
  quebras: ['quebras_updated', 'app_data_updated', 'local_data_changed'],
  efc_vehicles: ['efc_vehicles_updated'],
  validades: ['validades_updated', 'app_data_updated']
};

const applyingRemoteChannels = new Set<string>();
const activeChannelConnections = new Map<string, () => void>();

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
    item?._atualizadoEm ||
    item?.atualizadoEm ||
    item?.updatedAt ||
    item?.finalizadoEm ||
    item?.iniciadoEm ||
    item?._criadoEm ||
    item?.criadoEm ||
    item?.endMs ||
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
  return getItemTs(incoming) >= getItemTs(existing)
    ? { ...existing, ...incoming }
    : { ...incoming, ...existing };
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

function applyIncomingChannelData(
  channel: WifiChannelName,
  incomingItems: any[],
  deletedIds: string[],
  empresaId: string,
  mode: 'snapshot' | 'upsert' | 'delete',
  deletedId?: string
): void {
  if (typeof window === 'undefined') return;
  const norm = normalizeRrEmpresaId(empresaId);
  const storageKeys = Array.from(
    new Set([CHANNEL_STORAGE_KEY[channel](empresaId), CHANNEL_STORAGE_KEY[channel](norm)])
  );

  if (deletedIds.length > 0) {
    recordDeletedIds(channel, deletedIds, empresaId);
  }
  if (deletedId) {
    recordDeletedIds(channel, [deletedId], empresaId);
  }

  applyingRemoteChannels.add(channel);
  try {
    for (const key of storageKeys) {
      let current: any[] = [];
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) current = parsed;
        }
      } catch (_) {}

      let next: any[] = current;
      if (mode === 'delete' && deletedId) {
        next = current.filter(x => getRecordId(x) !== deletedId && String(x?.id) !== deletedId);
      } else {
        if (incomingItems.length === 0 && deletedIds.length === 0) continue;
        next = mergeChannelArrays(channel, current, incomingItems, deletedIds, empresaId);
      }

      if (JSON.stringify(next) !== JSON.stringify(current)) {
        try {
          localStorage.setItem(key, JSON.stringify(next));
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
    const next = [...(Array.isArray(list) ? list : []), op].slice(-120);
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

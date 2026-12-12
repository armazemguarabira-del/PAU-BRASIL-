import { EfcEfdVehicle, getStoredEfcVehicles } from './efcEfdManager';
import { getStoredTmrDemands, fetchTmrDemandsSynced } from './tmrManager';
import {
  ActiveTmrTimerState,
  TmrProductionSession,
  fetchTmrProductionSessionsSynced,
  formatSecondsToClock,
  loadAllActiveTmrTimersForCompany,
  loadTmrProductionSessionsLocal,
  normalizeCarretaPlate
} from './tmrProductionTimer';
import {
  WifiChannelName,
  applyIncomingChannelData,
  syncActiveTmrTimersFromServer,
  syncWifiChannelBidirectional
} from './realtimeWifiClient';
import { mergeRrTasks, normalizeRrEmpresaId, readLocalRrTasks } from './rrSyncService';
import { Tarefa, TmrDemand } from '../types';

export interface UnifiedOperationalSnapshot {
  empresaId: string;
  fetchedAt: string;
  source: 'server' | 'local';
  tmrSessions: TmrProductionSession[];
  tmrDemands: TmrDemand[];
  activeTmrTimers: ActiveTmrTimerState[];
  efcVehicles: EfcEfdVehicle[];
  rrTasks: Tarefa[];
  fefoDemands: any[];
  shelfItems: any[];
  quebras: any[];
  validades: any[];
}

function readJsonArraySafe(key: string): any[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function dedupeByKey<T>(items: T[], getKey: (item: T, index: number) => string): T[] {
  const map = new Map<string, T>();
  items.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const k = getKey(item, idx);
    if (!k) return;
    const prev = map.get(k);
    map.set(k, prev ? { ...prev, ...item } : item);
  });
  return Array.from(map.values());
}

export function buildLocalUnifiedSnapshot(empresaId = 'demo'): UnifiedOperationalSnapshot {
  const cid = normalizeRrEmpresaId(empresaId);
  const tmrSessions = loadTmrProductionSessionsLocal(empresaId).map(s => ({
    ...s,
    carreta: normalizeCarretaPlate(s.carreta)
  }));
  const tmrDemands = getStoredTmrDemands(empresaId).map(d => ({
    ...d,
    carreta: normalizeCarretaPlate(d.carreta)
  }));
  const activeTmrTimers = loadAllActiveTmrTimersForCompany(empresaId).map(t => ({
    ...t,
    carreta: normalizeCarretaPlate(t.carreta)
  }));
  const efcVehicles = getStoredEfcVehicles(empresaId);
  const rrTasks = mergeRrTasks([readLocalRrTasks(empresaId)], cid, 24);
  const fefoDemands = readJsonArraySafe(`fefo_demands_${empresaId}`);
  const shelfItems = readJsonArraySafe(`armazem_shelf_items_v2_${empresaId}`);
  const quebras = readJsonArraySafe(`quebras_manual_entries_${empresaId}`);
  const validades = readJsonArraySafe(`hybrid_col:${empresaId}:validades`);

  return {
    empresaId: cid,
    fetchedAt: new Date().toISOString(),
    source: 'local',
    tmrSessions,
    tmrDemands,
    activeTmrTimers,
    efcVehicles,
    rrTasks,
    fefoDemands,
    shelfItems,
    quebras,
    validades
  };
}

export function mergeUnifiedSnapshotPayload(
  empresaId: string,
  serverData: {
    tmrUnified?: {
      demands?: any[];
      sessions?: any[];
      activeTimers?: any[];
      updatedAt?: string;
    } | null;
    wifiSnapshot?: {
      channels?: Partial<Record<WifiChannelName, { items?: any[]; deletedIds?: string[] }>>;
      exportedAt?: string;
    } | null;
    rrTasksPayload?: {
      tasks?: Tarefa[];
      deletedIds?: string[];
    } | null;
  },
  localSnapshot: UnifiedOperationalSnapshot = buildLocalUnifiedSnapshot(empresaId)
): UnifiedOperationalSnapshot {
  const cid = normalizeRrEmpresaId(empresaId);
  const channels = serverData.wifiSnapshot?.channels || {};

  const serverSessions = [
    ...(Array.isArray(serverData.tmrUnified?.sessions) ? serverData.tmrUnified!.sessions : []),
    ...(Array.isArray(channels.tmr_production?.items) ? channels.tmr_production!.items : [])
  ].map((s: any) => ({ ...s, carreta: normalizeCarretaPlate(s?.carreta || '') }));

  const tmrSessions = dedupeByKey(
    [...localSnapshot.tmrSessions, ...serverSessions],
    (s, idx) => String(s.id || s._docId || `sess_${idx}`)
  ).sort((a, b) => Number(b.endMs || b.startMs || 0) - Number(a.endMs || a.startMs || 0));

  const serverDemands = [
    ...(Array.isArray(serverData.tmrUnified?.demands) ? serverData.tmrUnified!.demands : []),
    ...(Array.isArray(channels.tmr_demands?.items) ? channels.tmr_demands!.items : [])
  ].map((d: any) => ({ ...d, carreta: normalizeCarretaPlate(d?.carreta || '') }));

  const tmrDemands = dedupeByKey(
    [...localSnapshot.tmrDemands, ...serverDemands],
    (d, idx) => String(d.id || d._docId || `dem_${idx}`)
  ).sort((a, b) =>
    String(b.finalizadoEm || b.iniciadoEm || b.criadoEm || '').localeCompare(
      String(a.finalizadoEm || a.iniciadoEm || a.criadoEm || '')
    )
  );

  const serverTimers = [
    ...(Array.isArray(serverData.tmrUnified?.activeTimers) ? serverData.tmrUnified!.activeTimers : []),
    ...(Array.isArray(channels.tmr_active_timers?.items) ? channels.tmr_active_timers!.items : [])
  ]
    .filter((t: any) => t && t.status && t.status !== 'idle')
    .map((t: any) => ({ ...t, carreta: normalizeCarretaPlate(t?.carreta || '') }));

  const activeTmrTimers = dedupeByKey(
    [...localSnapshot.activeTmrTimers, ...serverTimers],
    (t, idx) => `${String(t.operador || '').trim().toUpperCase()}_${idx === -1 ? '' : 'active'}`
  ).filter(t => t && t.status && t.status !== 'idle');

  const efcRawItems = Array.isArray(channels.efc_vehicles?.items) ? channels.efc_vehicles!.items : [];
  const serverEfcList: EfcEfdVehicle[] = [];
  for (const entry of efcRawItems) {
    if (entry && Array.isArray((entry as any).vehicles)) {
      serverEfcList.push(...(entry as any).vehicles);
    } else if (entry && (entry as any).placa) {
      serverEfcList.push(entry as EfcEfdVehicle);
    }
  }
  const efcVehicles = dedupeByKey(
    [...localSnapshot.efcVehicles, ...serverEfcList],
    (v, idx) => String(v.id || `${v.placa}_${v.dataEntregaISO}_${idx}`)
  ).sort((a, b) => String(b.dataEntregaISO || '').localeCompare(String(a.dataEntregaISO || '')));

  const serverRrList = Array.isArray(serverData.rrTasksPayload?.tasks) ? serverData.rrTasksPayload!.tasks : [];
  const rrDeleted = Array.isArray(serverData.rrTasksPayload?.deletedIds) ? serverData.rrTasksPayload!.deletedIds : [];
  const rrTasks = mergeRrTasks([localSnapshot.rrTasks, serverRrList], cid, 24 * 7, rrDeleted);

  const fefoDemands = dedupeByKey(
    [...localSnapshot.fefoDemands, ...(Array.isArray(channels.fefo_demands?.items) ? channels.fefo_demands!.items : [])],
    (item, idx) => String(item.id || item._docId || `fefo_${idx}`)
  );

  const shelfItems = dedupeByKey(
    [...localSnapshot.shelfItems, ...(Array.isArray(channels.shelf_items?.items) ? channels.shelf_items!.items : [])],
    (item, idx) => String(item.id || item._docId || `shelf_${idx}`)
  );

  const quebras = dedupeByKey(
    [...localSnapshot.quebras, ...(Array.isArray(channels.quebras?.items) ? channels.quebras!.items : [])],
    (item, idx) => String(item.id || item._docId || `quebra_${idx}`)
  );

  const validades = dedupeByKey(
    [...localSnapshot.validades, ...(Array.isArray(channels.validades?.items) ? channels.validades!.items : [])],
    (item, idx) => String(item.id || item._docId || `${item.codigo || ''}_${item.lote || ''}_${idx}`)
  );

  const hasAnyServerData = Boolean(serverData.tmrUnified || serverData.wifiSnapshot || serverData.rrTasksPayload);

  return {
    empresaId: cid,
    fetchedAt:
      serverData.tmrUnified?.updatedAt ||
      serverData.wifiSnapshot?.exportedAt ||
      new Date().toISOString(),
    source: hasAnyServerData ? 'server' : 'local',
    tmrSessions,
    tmrDemands,
    activeTmrTimers,
    efcVehicles,
    rrTasks,
    fefoDemands,
    shelfItems,
    quebras,
    validades
  };
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 6000): Promise<T | null> {
  if (typeof fetch !== 'function') return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {})
    });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Busca e unifica todos os registros operacionais direto do servidor (Wi-Fi / Nuvem),
 * hidratando o estado local para dashboards em qualquer dispositivo remoto sem gastar cota do Firestore.
 */
export async function fetchUnifiedRemoteSnapshot(empresaId = 'demo'): Promise<UnifiedOperationalSnapshot> {
  const cid = normalizeRrEmpresaId(empresaId);
  const localBefore = buildLocalUnifiedSnapshot(empresaId);

  const [tmrUnified, wifiSnapshot, rrTasksPayload] = await Promise.all([
    fetchJsonSafe<any>(`/api/tmr/unified?empresaId=${encodeURIComponent(cid)}`),
    fetchJsonSafe<any>(`/api/wifi/snapshot/export?empresaId=${encodeURIComponent(cid)}`),
    fetchJsonSafe<any>(`/api/rr/tasks?empresaId=${encodeURIComponent(cid)}`)
  ]);

  if (typeof window !== 'undefined') {
    try {
      const channels = wifiSnapshot?.channels || {};
      if (Array.isArray(tmrUnified?.sessions) && tmrUnified.sessions.length > 0) {
        applyIncomingChannelData('tmr_production', tmrUnified.sessions, [], empresaId, 'snapshot');
      }
      if (Array.isArray(tmrUnified?.demands) && tmrUnified.demands.length > 0) {
        applyIncomingChannelData('tmr_demands', tmrUnified.demands, [], empresaId, 'snapshot');
      }
      if (Array.isArray(tmrUnified?.activeTimers) && tmrUnified.activeTimers.length > 0) {
        applyIncomingChannelData('tmr_active_timers', tmrUnified.activeTimers, [], empresaId, 'snapshot');
      }
      const syncableChannels: WifiChannelName[] = ['efc_vehicles', 'fefo_demands', 'shelf_items', 'quebras', 'validades'];
      for (const ch of syncableChannels) {
        const chBucket = channels[ch];
        if (chBucket && (Array.isArray(chBucket.items) && chBucket.items.length > 0)) {
          applyIncomingChannelData(ch, chBucket.items, chBucket.deletedIds || [], empresaId, 'snapshot');
        }
      }
    } catch {}
  }

  return mergeUnifiedSnapshotPayload(
    empresaId,
    { tmrUnified, wifiSnapshot, rrTasksPayload },
    localBefore
  );
}

/**
 * Hidrata rapidamente os principais canais TMR/EFC/Timers no servidor sem bloquear a UI.
 */
export async function hydrateDashboardOperationalChannels(empresaId = 'demo'): Promise<void> {
  try {
    await Promise.allSettled([
      fetchTmrProductionSessionsSynced(empresaId),
      fetchTmrDemandsSynced(empresaId),
      syncActiveTmrTimersFromServer(empresaId),
      syncWifiChannelBidirectional('efc_vehicles', empresaId)
    ]);
  } catch {}
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildCsvContent(headers: string[], rows: Array<Array<unknown>>): string {
  const headerLine = headers.map(escapeCsvCell).join(';');
  const bodyLines = rows.map(row => row.map(escapeCsvCell).join(';'));
  return '\uFEFF' + [headerLine, ...bodyLines].join('\r\n');
}

export function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<unknown>>): void {
  if (typeof document === 'undefined') return;
  const csv = buildCsvContent(headers, rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatDurationCompact(seconds?: number, minutes?: number): string {
  const sec = Number(seconds) || 0;
  if (sec > 0) return formatSecondsToClock(sec);
  const min = Number(minutes) || 0;
  if (min > 0) return `${min} min`;
  return '—';
}

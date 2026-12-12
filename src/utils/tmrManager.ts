import { TmrDemand } from '../types';
import {
  FIXED_TMR_CARRETA_PLATES,
  isFixedTmrCarretaPlate,
  normalizeCarretaPlate
} from './tmrProductionTimer';
import {
  pushWifiChannelUpsert,
  pushWifiChannelDelete,
  syncWifiChannelBidirectional
} from './realtimeWifiClient';

const TMR_STORAGE_PREFIX = 'tmr_demands_';
const TMR_BACKUP_PREFIX = 'tmr_demands_backup_';
const TMR_PENDING_SYNC_KEY = 'tmr_demands_pending_sync';

export function isValidAllowedTmrDemand(d: TmrDemand | null | undefined): boolean {
  if (!d || typeof d !== 'object') return false;
  const idStr = String(d.id ?? d._docId ?? '').trim();
  // Expurgar registros mockados/seed numéricos (ex: 5001+) ou prefixos sintéticos
  if (!idStr || /^\d+$/.test(idStr) || idStr.startsWith('seed_') || idStr.startsWith('mock_')) {
    return false;
  }
  const normPlate = normalizeCarretaPlate(d.carreta || '');
  if (!normPlate) return false;
  if (!d.criadoEm && !d.iniciadoEm && !d.finalizadoEm) return false;

  const tipoCargaStr = String(d.tipoCarga || '').toLowerCase();
  const isRecarga = d.tipoDemanda === 'Recarga' || tipoCargaStr.includes('recarga');
  const isTerceiros = d.tipoDemanda === 'Terceiros' || d.isTerceiros === true || tipoCargaStr.includes('terceir');

  // Todas as demandas de Carreta (e histórico JSON) devem pertencer estritamente às carretas oficiais
  if ((!isRecarga && !isTerceiros) || idStr.startsWith('tmr_json_')) {
    return isFixedTmrCarretaPlate(normPlate);
  }

  return true;
}

function readDemandArraySafe(key: string): TmrDemand[] {
  if (typeof window === 'undefined') return [];
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function getDemandDedupeKey(item: TmrDemand): string {
  if (item.id) return String(item.id);
  if (item._docId) return String(item._docId);
  return `${(item.carreta || '').toUpperCase().trim()}_${item.iniciadoEm || item.criadoEm || ''}`;
}

export function mergeTmrDemandsDedup(
  primary: TmrDemand[],
  secondary: TmrDemand[]
): TmrDemand[] {
  const map = new Map<string, TmrDemand>();

  const statusRank = (s?: string) => (s === 'done' ? 3 : s === 'in_progress' ? 2 : 1);

  const upsert = (rawItem: TmrDemand) => {
    if (!isValidAllowedTmrDemand(rawItem)) return;
    const normCarreta = normalizeCarretaPlate(rawItem.carreta || '');
    const item: TmrDemand =
      isFixedTmrCarretaPlate(normCarreta) && rawItem.carreta !== normCarreta
        ? { ...rawItem, carreta: normCarreta }
        : rawItem;
    const key = getDemandDedupeKey(item);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, item);
      return;
    }
    // Never revert a completed ('done') demand back to 'in_progress' or 'pending'
    const existingRank = statusRank(existing.status);
    const incomingRank = statusRank(item.status);
    if (incomingRank > existingRank) {
      map.set(key, { ...existing, ...item });
    } else if (existingRank > incomingRank) {
      map.set(key, { ...item, ...existing, status: existing.status });
    } else {
      map.set(key, { ...existing, ...item });
    }
  };

  (secondary || []).forEach(upsert);
  (primary || []).forEach(upsert);

  const list = Array.from(map.values());
  list.sort((a, b) => {
    const tA = new Date(a.finalizadoEm || a.iniciadoEm || a.criadoEm || 0).getTime() || 0;
    const tB = new Date(b.finalizadoEm || b.iniciadoEm || b.criadoEm || 0).getTime() || 0;
    return tB - tA;
  });
  return list;
}

const demandsL1Cache = new Map<string, { rawSig: string; demands: TmrDemand[] }>();
const inFlightDemandsFetch = new Map<string, Promise<TmrDemand[]>>();
const lastDemandsFetchAt = new Map<string, number>();
const TMR_DEMANDS_COOLDOWN_MS = 20_000;

function getDemandsFingerprint(list: TmrDemand[]): string {
  if (!list || list.length === 0) return '0';
  let doneCount = 0;
  let progCount = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i]?.status === 'done') doneCount++;
    else if (list[i]?.status === 'in_progress') progCount++;
  }
  const first = list[0];
  return `${list.length}:${doneCount}:${progCount}:${first?.id || first?._docId || ''}:${first?.finalizadoEm || first?.iniciadoEm || ''}`;
}

const purgedRemoteDemandIds = new Set<string>();

export function getStoredTmrDemands(companyId: string = 'demo'): TmrDemand[] {
  const cid = companyId || 'demo';
  if (typeof window === 'undefined') return [];
  try {
    const primaryKey = `${TMR_STORAGE_PREFIX}${cid}`;
    const primaryRaw = localStorage.getItem(primaryKey) || '';
    const cached = demandsL1Cache.get(cid);
    if (cached && cached.rawSig === primaryRaw && primaryRaw.length > 0) {
      return cached.demands;
    }

    const primary = readDemandArraySafe(primaryKey);
    const backup = readDemandArraySafe(`${TMR_BACKUP_PREFIX}${cid}`);
    const aliasId = cid === 'demo' ? 'emp_dono' : (cid === 'emp_dono' ? 'demo' : null);
    const aliasPrimary = aliasId ? readDemandArraySafe(`${TMR_STORAGE_PREFIX}${aliasId}`) : [];
    const pendingAll = readDemandArraySafe(TMR_PENDING_SYNC_KEY);
    const validPendingAll = pendingAll.filter(isValidAllowedTmrDemand);
    if (validPendingAll.length !== pendingAll.length) {
      try {
        localStorage.setItem(TMR_PENDING_SYNC_KEY, JSON.stringify(validPendingAll));
      } catch (_) {}
    }

    const pending = validPendingAll.filter(
      d => !d.empresaId || d.empresaId === cid || (aliasId && d.empresaId === aliasId)
    );

    const merged = mergeTmrDemandsDedup(
      mergeTmrDemandsDedup(primary, pending),
      mergeTmrDemandsDedup(backup, aliasPrimary)
    );

    const hadInvalid =
      primary.some(d => !isValidAllowedTmrDemand(d)) ||
      backup.some(d => !isValidAllowedTmrDemand(d));

    if (hadInvalid || merged.length !== primary.length) {
      persistDemandsLocallyIfChanged(cid, merged);
      if (aliasId && aliasPrimary.some(d => !isValidAllowedTmrDemand(d))) {
        try {
          localStorage.setItem(
            `${TMR_STORAGE_PREFIX}${aliasId}`,
            JSON.stringify(aliasPrimary.filter(isValidAllowedTmrDemand))
          );
        } catch (_) {}
      }
      return merged;
    } else if (primaryRaw.length > 0) {
      demandsL1Cache.set(cid, { rawSig: primaryRaw, demands: merged });
    }
    return merged;
  } catch (e) {
    console.error('Error loading TMR demands:', e);
  }
  return [];
}

function enqueuePendingDemandsSync(items: TmrDemand[]): void {
  if (typeof window === 'undefined' || items.length === 0) return;
  try {
    const pending = readDemandArraySafe(TMR_PENDING_SYNC_KEY);
    const merged = mergeTmrDemandsDedup(items, pending);
    localStorage.setItem(TMR_PENDING_SYNC_KEY, JSON.stringify(merged));
  } catch (e) {}
}

function removePendingDemandsSync(ids: string[]): void {
  if (typeof window === 'undefined' || ids.length === 0) return;
  try {
    const idSet = new Set(ids);
    const pending = readDemandArraySafe(TMR_PENDING_SYNC_KEY);
    const filtered = pending.filter(d => !idSet.has(String(d.id || d._docId || '')));
    localStorage.setItem(TMR_PENDING_SYNC_KEY, JSON.stringify(filtered));
  } catch (e) {}
}

async function syncDemandsToRemote(companyId: string, items: TmrDemand[]): Promise<void> {
  if (items.length === 0) return;
  try {
    const { TmrDemandsRepository } = await import('../db');
    if (items.length === 1) {
      const item = items[0];
      await TmrDemandsRepository.create(item, companyId, item.id);
    } else if (typeof (TmrDemandsRepository as any).batchUpsert === 'function') {
      await (TmrDemandsRepository as any).batchUpsert(items, companyId);
    } else {
      for (const item of items) {
        await TmrDemandsRepository.create(item, companyId, item.id);
      }
    }
    removePendingDemandsSync(items.map(i => String(i.id || i._docId || '')));
  } catch (e) {
    console.warn('[TmrManager] Falha ao sincronizar TMR com Firestore (mantido em fila local):', e);
  }
}

function persistDemandsLocallyIfChanged(cid: string, demands: TmrDemand[]): boolean {
  if (typeof window === 'undefined') return false;
  const primaryKey = `${TMR_STORAGE_PREFIX}${cid}`;
  const backupKey = `${TMR_BACKUP_PREFIX}${cid}`;
  let changed = false;
  try {
    const nextJson = JSON.stringify(demands);
    const prevRaw = localStorage.getItem(primaryKey);
    if (prevRaw !== nextJson) {
      localStorage.setItem(primaryKey, nextJson);
      localStorage.setItem(backupKey, nextJson);
      changed = true;
    }
    demandsL1Cache.set(cid, { rawSig: nextJson, demands });
  } catch (e) {}
  return changed;
}

async function purgeDisallowedRemoteDemands(
  companyId: string,
  remoteDemands: TmrDemand[]
): Promise<void> {
  if (!remoteDemands || remoteDemands.length === 0) return;
  const disallowed = remoteDemands.filter(d => !isValidAllowedTmrDemand(d));
  if (disallowed.length === 0) return;

  const toDelete = disallowed.filter(d => {
    const docId = String(d?._docId || d?.id || '').trim();
    if (!docId || purgedRemoteDemandIds.has(`${companyId}:${docId}`)) return false;
    purgedRemoteDemandIds.add(`${companyId}:${docId}`);
    return true;
  });

  if (toDelete.length === 0) return;

  try {
    const { saveJsonTable } = await import('./hybridJsonDatabase');
    await saveJsonTable(companyId, 'tmr_demands', remoteDemands.filter(isValidAllowedTmrDemand));
  } catch (_) {}

  try {
    const { TmrDemandsRepository } = await import('../db');
    for (const d of toDelete) {
      const docId = String(d._docId || d.id);
      await TmrDemandsRepository.delete(docId, companyId).catch(() => {});
    }
  } catch (_) {}
}

export async function fetchTmrDemandsSynced(
  companyId: string = 'demo',
  options?: { force?: boolean }
): Promise<TmrDemand[]> {
  const cid = companyId || 'demo';
  const local = getStoredTmrDemands(cid);

  const now = Date.now();
  const lastAt = lastDemandsFetchAt.get(cid) || 0;
  if (!options?.force && now - lastAt < TMR_DEMANDS_COOLDOWN_MS && local.length > 0) {
    return local;
  }

  const existingInFlight = inFlightDemandsFetch.get(cid);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runFetch = (async () => {
    try {
      const currentLocalBefore = getStoredTmrDemands(cid);
      const wifiResult = await syncWifiChannelBidirectional('tmr_demands', cid, currentLocalBefore).catch(
        () => ({ items: currentLocalBefore, deletedIds: [] as string[] })
      );
      let merged = mergeTmrDemandsDedup(wifiResult.items || [], currentLocalBefore);

      try {
        const { TmrDemandsRepository } = await import('../db');
        const pending = readDemandArraySafe(TMR_PENDING_SYNC_KEY)
          .filter(isValidAllowedTmrDemand)
          .filter(d => !d.empresaId || d.empresaId === cid);
        if (pending.length > 0) {
          await syncDemandsToRemote(cid, pending);
        }

        const remote = await TmrDemandsRepository.getAll(cid, {
          forceServer: options?.force
        });
        void purgeDisallowedRemoteDemands(cid, remote || []);
        merged = mergeTmrDemandsDedup(remote || [], merged);

        const wifiIds = new Set((wifiResult.items || []).map((x: any) => String(x?.id || x?._docId || '')));
        const missingOnWifi = merged.filter(d => !wifiIds.has(String(d.id || d._docId || '')));
        if (missingOnWifi.length > 0) {
          pushWifiChannelUpsert('tmr_demands', missingOnWifi, cid).catch(() => {});
        }
      } catch (_) {}

      lastDemandsFetchAt.set(cid, Date.now());
      if (typeof window !== 'undefined') {
        const changed = persistDemandsLocallyIfChanged(cid, merged);
        if (changed) {
          window.dispatchEvent(new Event('tmr_demands_updated'));
        }
      }
      return merged;
    } catch (e) {
      return local;
    } finally {
      inFlightDemandsFetch.delete(cid);
    }
  })();

  inFlightDemandsFetch.set(cid, runFetch);
  return runFetch;
}

/**
 * Inscreve em tempo real nas demandas TMR via ponte Wi-Fi/SSE + listener pooling (funciona mesmo sem cota Firebase).
 */
export function subscribeTmrDemands(
  companyId: string = 'demo',
  onUpdate: (demands: TmrDemand[]) => void
): () => void {
  const cid = companyId || 'demo';
  let disposed = false;
  let unsubRemote: (() => void) | null = null;
  let lastEmittedSig = '';

  const emitIfChanged = (list: TmrDemand[]) => {
    if (disposed) return;
    const sig = getDemandsFingerprint(list);
    if (sig !== lastEmittedSig) {
      lastEmittedSig = sig;
      onUpdate(list);
    }
  };

  emitIfChanged(getStoredTmrDemands(cid));

  const handleLocalOrWifiUpdate = () => {
    if (disposed) return;
    emitIfChanged(getStoredTmrDemands(cid));
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('tmr_demands_updated', handleLocalOrWifiUpdate);
    window.addEventListener('tmr_history_imported', handleLocalOrWifiUpdate);
    window.addEventListener('storage', handleLocalOrWifiUpdate);
  }

  // Sincronização imediata via servidor Wi-Fi (independente do Firestore)
  fetchTmrDemandsSynced(cid, { force: true })
    .then(synced => emitIfChanged(synced))
    .catch(() => {});

  import('../db')
    .then(async ({ TmrDemandsRepository }) => {
      if (disposed) return;
      const pending = readDemandArraySafe(TMR_PENDING_SYNC_KEY)
        .filter(isValidAllowedTmrDemand)
        .filter(d => !d.empresaId || d.empresaId === cid);
      if (pending.length > 0) {
        await syncDemandsToRemote(cid, pending);
      }

      if (typeof TmrDemandsRepository.subscribe === 'function') {
        unsubRemote = TmrDemandsRepository.subscribe(cid, (remote) => {
          if (disposed) return;
          void purgeDisallowedRemoteDemands(cid, remote || []);
          const currentLocal = getStoredTmrDemands(cid);
          const merged = mergeTmrDemandsDedup(remote || [], currentLocal);
          lastDemandsFetchAt.set(cid, Date.now());
          persistDemandsLocallyIfChanged(cid, merged);
          emitIfChanged(merged);
        });
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('tmr_demands_updated', handleLocalOrWifiUpdate);
      window.removeEventListener('tmr_history_imported', handleLocalOrWifiUpdate);
      window.removeEventListener('storage', handleLocalOrWifiUpdate);
    }
    if (unsubRemote) {
      try {
        unsubRemote();
      } catch (_) {}
      unsubRemote = null;
    }
  };
}

export function saveTmrDemands(companyId: string = 'demo', demands: TmrDemand[], changedItems?: TmrDemand[]) {
  const cid = companyId || 'demo';
  try {
    demandsL1Cache.delete(cid);
    lastDemandsFetchAt.delete(cid);
    if (typeof window !== 'undefined') {
      persistDemandsLocallyIfChanged(cid, demands);
      window.dispatchEvent(new Event('tmr_demands_updated'));
    }
    if (changedItems && changedItems.length > 0) {
      pushWifiChannelUpsert('tmr_demands', changedItems, cid).catch(() => {});
      enqueuePendingDemandsSync(changedItems);
      void syncDemandsToRemote(cid, changedItems);
    }
  } catch (e) {
    console.error('Error saving TMR demands:', e);
  }
}

export function addTmrDemand(
  companyId: string = 'demo', 
  payload: Omit<TmrDemand, 'id' | 'empresaId' | 'status' | 'criadoEm'>
): TmrDemand {
  const current = getStoredTmrDemands(companyId);
  const totalPallets = (payload.palletsLitrinho || 0) + 
                       (payload.palletsLitrao || 0) + 
                       (payload.pallets600Verde || 0) + 
                       (payload.pallets600Ambar || 0) + 
                       (payload.palletsPbr1 || 0) + 
                       (payload.palletsPbr2 || 0) + 
                       (payload.palletsPbr || 0);

  const normalizedCarreta =
    payload.tipoPlaca === 'casa' || isFixedTmrCarretaPlate(payload.carreta || '')
      ? normalizeCarretaPlate(payload.carreta || '')
      : payload.carreta;

  const newDemand: TmrDemand = {
    ...payload,
    carreta: normalizedCarreta,
    id: `tmr_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    empresaId: companyId,
    totalPallets,
    status: 'pending',
    criadoEm: new Date().toISOString()
  };

  const updated = [newDemand, ...current];
  saveTmrDemands(companyId, updated, [newDemand]);
  return newDemand;
}

export function updateTmrDemandStatus(
  companyId: string = 'demo',
  id: string,
  status: 'in_progress' | 'done',
  userExecutor: string
) {
  const current = getStoredTmrDemands(companyId);
  const nowISO = new Date().toISOString();
  let changedItem: TmrDemand | null = null;

  const updated = current.map(item => {
    if (item.id === id) {
      if (status === 'in_progress') {
        changedItem = {
          ...item,
          status: 'in_progress' as const,
          iniciadoEm: item.iniciadoEm || nowISO,
          operadorExecutor: userExecutor
        };
        return changedItem;
      } else if (status === 'done') {
        const startTs = item.iniciadoEm ? new Date(item.iniciadoEm).getTime() : new Date().getTime();
        const durationMin = Math.max(1, Math.round((new Date(nowISO).getTime() - startTs) / 60000));
        changedItem = {
          ...item,
          status: 'done' as const,
          finalizadoEm: nowISO,
          duracaoMin: durationMin,
          operadorExecutor: userExecutor
        };
        return changedItem;
      }
    }
    return item;
  });

  saveTmrDemands(companyId, updated, changedItem ? [changedItem] : undefined);
}

export function deleteTmrDemand(companyId: string = 'demo', id: string) {
  const current = getStoredTmrDemands(companyId);
  const updated = current.filter(t => t.id !== id);
  saveTmrDemands(companyId, updated);
  pushWifiChannelDelete('tmr_demands', id, companyId).catch(() => {});
  if (typeof window !== 'undefined') {
    import('../db').then(({ TmrDemandsRepository }) => {
      TmrDemandsRepository.delete(id, companyId).catch(() => {});
    }).catch(() => {});
  }
}

export function updateTmrDemandOperators(
  companyId: string = 'demo',
  id: string,
  opName: string,
  opArray?: string[]
) {
  const current = getStoredTmrDemands(companyId);
  let changedItem: TmrDemand | null = null;
  const updated = current.map(item => {
    if (item.id === id) {
      changedItem = {
        ...item,
        operadorDesignado: opName || 'TODOS',
        operadoresAtribuidos: opArray && opArray.length > 0 ? opArray : undefined
      };
      return changedItem;
    }
    return item;
  });
  saveTmrDemands(companyId, updated, changedItem ? [changedItem] : undefined);
}

export function updateTmrDemand(
  companyId: string = 'demo',
  id: string,
  updates: Partial<TmrDemand>
) {
  const current = getStoredTmrDemands(companyId);
  let changedItem: TmrDemand | null = null;
  const updated = current.map(item => {
    if (item.id === id) {
      const merged = { ...item, ...updates };
      const totalPallets = (merged.palletsLitrinho || 0) + 
                           (merged.palletsLitrao || 0) + 
                           (merged.pallets600Verde || 0) + 
                           (merged.pallets600Ambar || 0) + 
                           (merged.palletsPbr1 || 0) + 
                           (merged.palletsPbr2 || 0) + 
                           (merged.palletsPbr || 0);
      changedItem = { ...merged, totalPallets };
      return changedItem;
    }
    return item;
  });
  saveTmrDemands(companyId, updated, changedItem ? [changedItem] : undefined);
}

// -------------------------------------------------------------
// JSON IMPORT FOR HISTÓRICO TMR CONCLUÍDOS
// Model supported:
// {
//   "CARRETA": "RLT5J54",
//   "EMPILHADOR": "MARIVALDO",
//   "TURNO": "TURNO A",
//   "INICIO": "2026-01-04T14:40:00",
//   "FIM": "2026-01-04T16:30:00"
// }
// -------------------------------------------------------------

export interface RawTmrJsonItem {
  CARRETA?: string;
  carreta?: string;
  Carreta?: string;
  PLACA?: string;
  placa?: string;
  VEICULO?: string;
  veiculo?: string;

  EMPILHADOR?: string;
  empilhador?: string;
  Empilhador?: string;
  OPERADOR?: string;
  operador?: string;
  MOTORISTA?: string;

  TURNO?: string;
  turno?: string;
  Turno?: string;

  INICIO?: string;
  inicio?: string;
  Inicio?: string;
  DATA_INICIO?: string;
  dataInicio?: string;
  START?: string;
  start?: string;
  INICIO_OPERACAO?: string;

  FIM?: string;
  fim?: string;
  Fim?: string;
  DATA_FIM?: string;
  dataFim?: string;
  END?: string;
  end?: string;
  FIM_OPERACAO?: string;

  REVENDA?: string;
  revenda?: string;
  DESTINO?: string;
  destino?: string;
  CLIENTE?: string;

  TIPO_CARGA?: string;
  tipoCarga?: string;
  TIPO?: string;
  tipo?: string;

  PALLETS?: number | string;
  pallets?: number | string;
  QTD_PALLETS?: number | string;
  QUANTIDADE?: number | string;
  caixas?: number | string;
  [key: string]: any;
}

export interface ParsedTmrResult {
  valid: boolean;
  error?: string;
  items: TmrDemand[];
  rawCount: number;
  totalDurationMin: number;
  avgDurationMin: number;
  dentroSlaCount: number;
  foraSlaCount: number;
}

export const SAMPLE_TMR_JSON = `[
  {
    "CARRETA": "RLT5J54",
    "EMPILHADOR": "MARIVALDO",
    "TURNO": "TURNO A",
    "INICIO": "2026-01-04T14:40:00",
    "FIM": "2026-01-04T16:30:00"
  },
  {
    "CARRETA": "RLT5J44",
    "EMPILHADOR": "PAULO PEREIRA",
    "TURNO": "TURNO B",
    "INICIO": "2026-01-04T17:00:00",
    "FIM": "2026-01-04T18:45:00"
  }
]`;

export function parseTmrJson(jsonContent: string | any, companyId: string = 'demo'): ParsedTmrResult {
  try {
    let parsed: any = jsonContent;
    if (typeof jsonContent === 'string') {
      const trimmed = jsonContent.trim();
      if (!trimmed) {
        return {
          valid: false,
          error: 'O conteúdo JSON fornecido está vazio.',
          items: [],
          rawCount: 0,
          totalDurationMin: 0,
          avgDurationMin: 0,
          dentroSlaCount: 0,
          foraSlaCount: 0
        };
      }
      parsed = JSON.parse(trimmed);
    }

    // Extract list if wrapped in an object property (e.g. { dados: [...] } or { tmr: [...] })
    let rawList: any[] = [];
    if (Array.isArray(parsed)) {
      rawList = parsed;
    } else if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.tmr)) rawList = parsed.tmr;
      else if (Array.isArray(parsed.dados)) rawList = parsed.dados;
      else if (Array.isArray(parsed.historico)) rawList = parsed.historico;
      else if (Array.isArray(parsed.itens)) rawList = parsed.itens;
      else if (Array.isArray(parsed.carretas)) rawList = parsed.carretas;
      else {
        // Single object provided
        rawList = [parsed];
      }
    }

    if (rawList.length === 0) {
      return {
        valid: false,
        error: 'Nenhum registro encontrado no arquivo JSON.',
        items: [],
        rawCount: 0,
        totalDurationMin: 0,
        avgDurationMin: 0,
        dentroSlaCount: 0,
        foraSlaCount: 0
      };
    }

    const items: TmrDemand[] = [];
    const ignoredPlates: string[] = [];
    let totalDuration = 0;
    let dentroSla = 0;
    let foraSla = 0;

    rawList.forEach((row, index) => {
      if (!row || typeof row !== 'object') return;

      const carreta = normalizeCarretaPlate(
        (
          row.CARRETA || 
          row.carreta || 
          row.Carreta || 
          row.PLACA || 
          row.placa || 
          row.VEICULO || 
          row.veiculo || 
          ''
        ).toString()
      );

      if (!carreta || !isFixedTmrCarretaPlate(carreta)) {
        ignoredPlates.push(carreta || `LINHA_${index + 1}`);
        return;
      }

      const empilhador = (
        row.EMPILHADOR || 
        row.empilhador || 
        row.Empilhador || 
        row.OPERADOR || 
        row.operador || 
        row.MOTORISTA || 
        ''
      ).toString().trim().toUpperCase() || 'OPERADOR';

      const turno = (
        row.TURNO || 
        row.turno || 
        row.Turno || 
        'TURNO A'
      ).toString().trim();

      const inicioStr = (
        row.INICIO || 
        row.inicio || 
        row.Inicio || 
        row.DATA_INICIO || 
        row.dataInicio || 
        row.START || 
        row.start || 
        row.INICIO_OPERACAO || 
        new Date().toISOString()
      ).toString().trim();

      const fimStr = (
        row.FIM || 
        row.fim || 
        row.Fim || 
        row.DATA_FIM || 
        row.dataFim || 
        row.END || 
        row.end || 
        row.FIM_OPERACAO || 
        inicioStr
      ).toString().trim();

      const revendaNome = (
        row.REVENDA || 
        row.revenda || 
        row.DESTINO || 
        row.destino || 
        row.CLIENTE || 
        `Carreta ${carreta}`
      ).toString().trim();

      const tipoCarga = (
        row.TIPO_CARGA || 
        row.tipoCarga || 
        row.TIPO || 
        row.tipo || 
        'TMR Carreta'
      ).toString().trim();

      const rawPallets = Number(row.PALLETS ?? row.pallets ?? row.QTD_PALLETS ?? row.QUANTIDADE ?? 26);
      const palletsCount = !isNaN(rawPallets) && rawPallets > 0 ? rawPallets : 26;

      // Calculate duration in minutes from INICIO -> FIM
      let durationMin = 0;
      const startTs = new Date(inicioStr).getTime();
      const endTs = new Date(fimStr).getTime();
      if (isNaN(startTs) || isNaN(endTs) || endTs < startTs) {
        return;
      }
      durationMin = Math.max(1, Math.round((endTs - startTs) / 60000));

      totalDuration += durationMin;

      // SLA check: 105 min (01:45) por carreta
      const slaTarget = 105;
      if (durationMin <= slaTarget) {
        dentroSla++;
      } else {
        foraSla++;
      }

      const safeId = `tmr_json_${carreta.replace(/[^A-Z0-9]/gi, '')}_${inicioStr.replace(/[^0-9]/g, '')}_${index}`;

      const rawProc = (
        row.TIPO_PROCESSO ||
        row.tipoProcesso ||
        row.PROCESSO ||
        row.processo ||
        ''
      ).toString().trim();

      const demand: TmrDemand = {
        id: safeId,
        empresaId: companyId,
        carreta,
        revendaNome,
        tipoCarga: tipoCarga as any,
        ...(rawProc.toLowerCase().includes('descar')
          ? { tipoProcesso: 'Descarregamento' as const }
          : { tipoProcesso: 'Carregamento' as const }),
        tipoPlaca: 'casa',
        isTerceiros: false,
        instrucoes: `Turno: ${turno} · Importado via JSON`,
        palletsLitrinho: 0,
        palletsLitrao: 0,
        pallets600Verde: 0,
        pallets600Ambar: 0,
        palletsPbr: palletsCount,
        totalPallets: palletsCount,
        conferente: 'SISTEMA / IMPORTAÇÃO JSON',
        operadorDesignado: empilhador,
        operadorExecutor: empilhador,
        operadoresAtribuidos: [empilhador],
        status: 'done',
        criadoEm: inicioStr,
        dataHoraCriacao: inicioStr,
        iniciadoEm: inicioStr,
        dataHoraInicio: inicioStr,
        finalizadoEm: fimStr,
        dataHoraFim: fimStr,
        duracaoMin: durationMin,
        tempoTotalMinutos: durationMin
      };

      items.push(demand);
    });

    const avgDuration = items.length > 0 ? Math.round(totalDuration / items.length) : 0;

    return {
      valid: items.length > 0,
      ...(items.length === 0
        ? {
            error:
              ignoredPlates.length > 0
                ? `Nenhuma placa permitida encontrada (${ignoredPlates.join(', ')} ignoradas). Permitidas apenas as ${FIXED_TMR_CARRETA_PLATES.length} carretas: ${FIXED_TMR_CARRETA_PLATES.join(', ')}.`
                : 'Nenhum registro válido com datas INICIO/FIM encontrado no JSON.'
          }
        : {}),
      items,
      rawCount: rawList.length,
      totalDurationMin: totalDuration,
      avgDurationMin: avgDuration,
      dentroSlaCount: dentroSla,
      foraSlaCount: foraSla
    };
  } catch (err: any) {
    return {
      valid: false,
      error: `Falha ao processar arquivo JSON: ${err.message || String(err)}`,
      items: [],
      rawCount: 0,
      totalDurationMin: 0,
      avgDurationMin: 0,
      dentroSlaCount: 0,
      foraSlaCount: 0
    };
  }
}

export function importCompletedTmrJsonBatch(
  companyId: string = 'demo',
  importedItems: TmrDemand[],
  mode: 'merge' | 'replace' = 'merge'
): { success: boolean; count: number; totalStored: number } {
  try {
    const existing = getStoredTmrDemands(companyId);
    let finalDemands: TmrDemand[] = [];

    if (mode === 'replace') {
      // Keep pending/in_progress, replace done ones with new ones
      const pendingAndActive = existing.filter(d => d.status !== 'done');
      finalDemands = [...importedItems, ...pendingAndActive];
    } else {
      // Merge with deduplication (by carreta + iniciadoEm or id)
      finalDemands = mergeTmrDemandsDedup(importedItems, existing);
    }

    saveTmrDemands(companyId, finalDemands, importedItems);

    // Also trigger custom event for reactive dashboard update
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tmr_history_imported', { 
        detail: { count: importedItems.length, total: finalDemands.length } 
      }));
    }

    return {
      success: true,
      count: importedItems.length,
      totalStored: finalDemands.length
    };
  } catch (err) {
    console.error('Error saving imported TMR JSON:', err);
    return {
      success: false,
      count: 0,
      totalStored: 0
    };
  }
}


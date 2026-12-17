import { RepackProductionSession, RepackRow } from '../types';
import { isFirestoreQuotaPaused } from '../utils/firestoreQuotaGuard';
import {
  applyIncomingChannelData,
  flushPendingWifiOps,
  pushWifiChannelDelete,
  pushWifiChannelUpsert,
  startWifiRealtimeBridge,
  syncWifiChannelBidirectional,
  WifiChannelName
} from '../utils/realtimeWifiClient';
import {
  ActiveRepackTimerState,
  computeDailyRepackMetrics,
  consolidateProductionByDay,
  getLocalDateISO,
  loadAllActiveTimersForCompany,
  loadProductionSessionsLocal,
  matchesOperadorFilter,
  normalizeOperatorName,
  REPACK_DEFAULT_META_SKU_HORA
} from '../utils/repackProductionTimer';
import { normalizeRrEmpresaId } from '../utils/rrSyncService';

export type PlatformAgentId =
  | 'write_guardian'
  | 'realtime_sync'
  | 'productivity_auditor'
  | 'integrity_recovery'
  | 'storage_quota_guardian';

export type PlatformAgentHealth = 'ativo' | 'alerta' | 'pausado';

export interface WalOperation {
  id: string;
  op: 'upsert' | 'delete';
  channel: WifiChannelName;
  empresaId: string;
  item?: any;
  itemId?: string;
  createdAtMs: number;
  attempts: number;
  lastError?: string;
  lastAttemptMs?: number;
}

export interface CollaboratorRepackAudit {
  operador: string;
  caixasHoje: number;
  lotesHoje: number;
  minutosAtivos: number;
  skuPorHora: number;
  atingiuMeta: boolean;
  temCronometroAtivo: boolean;
  statusAuditoria: 'conforme' | 'sem_caixas_no_cronometro' | 'duracao_zerada' | 'abaixo_da_meta';
  mensagem: string;
}

export interface RepackAuditFinding {
  id: string;
  severity: 'info' | 'warning' | 'fixed';
  operador?: string;
  description: string;
}

export interface PlatformAgentReport {
  id: PlatformAgentId;
  ordem: number;
  nome: string;
  papel: string;
  health: PlatformAgentHealth;
  resumo: string;
  lastRunAt: string | null;
  metrics: Record<string, number | string | boolean>;
  details: string[];
}

export interface PlatformAgentsSnapshot {
  empresaId: string;
  updatedAt: string;
  overallHealth: PlatformAgentHealth;
  agents: PlatformAgentReport[];
  collaboratorAudits: CollaboratorRepackAudit[];
  findings: RepackAuditFinding[];
}

export const PLATFORM_AGENTS_UPDATED_EVENT = 'platform-agents-updated';
export const PLATFORM_WAL_QUEUE_PREFIX = 'af_wal_queue_';

const lastSnapshotByCompany = new Map<string, PlatformAgentsSnapshot>();
const autoCycleStarted = new Set<string>();

function emitAgentsUpdated(snapshot: PlatformAgentsSnapshot): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PLATFORM_AGENTS_UPDATED_EVENT, { detail: snapshot }));
  }
}

function getWalStorageKey(empresaId: string): string {
  return `${PLATFORM_WAL_QUEUE_PREFIX}${normalizeRrEmpresaId(empresaId)}`;
}

function getRecordIdSafe(item: any): string {
  if (!item || typeof item !== 'object') return '';
  if (item._docId !== undefined && item._docId !== null && String(item._docId).trim() !== '') {
    return String(item._docId).trim();
  }
  if (item.id !== undefined && item.id !== null && String(item.id).trim() !== '') {
    return String(item.id).trim();
  }
  return '';
}

function timeToSecSafe(hms?: string): number {
  if (!hms) return 0;
  const parts = String(hms).trim().split(':').map(Number);
  if (parts.length < 2 || parts.some(isNaN)) return 0;
  return parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0);
}

function formatSecToHmsSafe(tot: number): string {
  const safe = Math.max(0, Math.round(tot));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map(v => String(v).padStart(2, '0')).join(':');
}

function brDateToIsoSafe(br?: string): string {
  if (!br) return '';
  const clean = String(br).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  const parts = clean.split('/');
  if (parts.length !== 3) return '';
  const y = parts[2].length === 2 ? `20${parts[2]}` : parts[2];
  return `${y}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
}

function isoToBrDateSafe(iso?: string): string {
  if (!iso) return '';
  const parts = String(iso).slice(0, 10).split('-');
  if (parts.length !== 3 || parts[0].length !== 4) return '';
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

// ============================================================================
// AGENTE 1 — GUARDIÃO DE GRAVAÇÃO (Write-Ahead Log + Retry Seguro)
// ============================================================================

export function readWalQueue(empresaId = 'demo'): WalOperation[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
  const norm = normalizeRrEmpresaId(empresaId);
  try {
    const raw = localStorage.getItem(getWalStorageKey(norm));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeWalQueue(empresaId: string, queue: WalOperation[]): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  const norm = normalizeRrEmpresaId(empresaId);
  const key = getWalStorageKey(norm);
  try {
    if (queue.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(queue.slice(-300)));
    }
  } catch (_) {
    // Em pressão extrema de cota, remove apenas caches reconstruíveis e retenta
    try {
      localStorage.removeItem(`repack_rows_${norm}`);
      localStorage.removeItem('repack_rows_emp_dono');
      if (queue.length === 0) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(queue.slice(-150)));
    } catch (_) {}
  }
}

export function enqueueWriteAheadOperation(
  opInput: Omit<WalOperation, 'id' | 'createdAtMs' | 'attempts'> & { empresaId: string }
): WalOperation {
  const norm = normalizeRrEmpresaId(opInput.empresaId);
  const targetId = opInput.itemId || getRecordIdSafe(opInput.item) || `${opInput.channel}_${Date.now()}`;
  const walOp: WalOperation = {
    ...opInput,
    empresaId: norm,
    id: `wal_${opInput.channel}_${opInput.op}_${targetId}`,
    createdAtMs: Date.now(),
    attempts: 0
  };
  const current = readWalQueue(norm);
  const filtered = current.filter(q => q.id !== walOp.id);
  filtered.push(walOp);
  writeWalQueue(norm, filtered);
  return walOp;
}

export async function recordRepackMutationWithGuardian(
  params:
    | { op: 'upsert'; empresaId: string; row: RepackRow }
    | { op: 'delete'; empresaId: string; itemId: string }
): Promise<{ savedLocally: boolean; deliveredServer: boolean; queuedForRetry: boolean }> {
  const norm = normalizeRrEmpresaId(params.empresaId);

  if (params.op === 'upsert') {
    const normalizedRow: RepackRow = {
      ...params.row,
      empresaId: norm,
      _docId: params.row._docId || params.row.id || `repack_manual_${Date.now()}`,
      id: params.row.id || params.row._docId || `repack_manual_${Date.now()}`,
      quantidade: Math.max(1, Number(params.row.quantidade) || 1),
      dataISO: params.row.dataISO || brDateToIsoSafe(params.row.data) || getLocalDateISO(),
      _atualizadoEm: new Date().toISOString()
    };
    const wal = enqueueWriteAheadOperation({
      op: 'upsert',
      channel: 'repack',
      empresaId: norm,
      item: normalizedRow,
      itemId: String(normalizedRow.id || normalizedRow._docId)
    });

    // Persiste localmente de imediato em repack_manual_entries_<norm>
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      try {
        const key = `repack_manual_entries_${norm}`;
        const raw = localStorage.getItem(key);
        const list: RepackRow[] = raw ? JSON.parse(raw) : [];
        const docId = String(normalizedRow._docId || normalizedRow.id);
        const next = [normalizedRow, ...(Array.isArray(list) ? list : []).filter(r => getRecordIdSafe(r) !== docId)];
        localStorage.setItem(key, JSON.stringify(next));
      } catch (_) {}
    }

    let okServer = false;
    try {
      const apiResp =
        typeof fetch === 'function'
          ? await fetch('/api/repack', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ row: normalizedRow, empresaId: norm })
            }).catch(() => null)
          : null;
      const wifiOk = await pushWifiChannelUpsert('repack', [normalizedRow], norm).catch(() => false);
      okServer = Boolean(apiResp?.ok || wifiOk);
    } catch (_) {
      okServer = false;
    }

    if (okServer) {
      const remaining = readWalQueue(norm).filter(q => q.id !== wal.id);
      writeWalQueue(norm, remaining);
    }
    return { savedLocally: true, deliveredServer: okServer, queuedForRetry: !okServer };
  }

  // Delete path
  const walDel = enqueueWriteAheadOperation({
    op: 'delete',
    channel: 'repack',
    empresaId: norm,
    itemId: params.itemId
  });
  let okDel = false;
  try {
    const apiDel =
      typeof fetch === 'function'
        ? await fetch(`/api/repack/${encodeURIComponent(params.itemId)}?empresaId=${encodeURIComponent(norm)}`, {
            method: 'DELETE'
          }).catch(() => null)
        : null;
    const wifiDel = await pushWifiChannelDelete('repack', params.itemId, norm).catch(() => false);
    okDel = Boolean(apiDel?.ok || wifiDel);
  } catch (_) {
    okDel = false;
  }
  if (okDel) {
    writeWalQueue(norm, readWalQueue(norm).filter(q => q.id !== walDel.id));
  }
  return { savedLocally: true, deliveredServer: okDel, queuedForRetry: !okDel };
}

export async function runWriteGuardianAgent(empresaId = 'demo'): Promise<{
  report: PlatformAgentReport;
  flushedCount: number;
  pendingCount: number;
}> {
  const norm = normalizeRrEmpresaId(empresaId);
  const queue = readWalQueue(norm);
  let flushedCount = 0;
  const remaining: WalOperation[] = [];

  for (const op of queue) {
    let ok = false;
    try {
      if (op.op === 'upsert' && op.item) {
        if (op.channel === 'repack' && typeof fetch === 'function') {
          const resp = await fetch('/api/repack', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ row: op.item, empresaId: norm })
          }).catch(() => null);
          ok = Boolean(resp?.ok);
        }
        if (!ok) {
          ok = await pushWifiChannelUpsert(op.channel, [op.item], norm);
        }
      } else if (op.op === 'delete' && op.itemId) {
        if (op.channel === 'repack' && typeof fetch === 'function') {
          const resp = await fetch(
            `/api/repack/${encodeURIComponent(op.itemId)}?empresaId=${encodeURIComponent(norm)}`,
            { method: 'DELETE' }
          ).catch(() => null);
          ok = Boolean(resp?.ok);
        }
        if (!ok) {
          ok = await pushWifiChannelDelete(op.channel, op.itemId, norm);
        }
      }
    } catch (err: any) {
      ok = false;
      op.lastError = err?.message || 'Erro de rede';
    }

    if (ok) {
      flushedCount++;
    } else if (Date.now() - op.createdAtMs < 48 * 60 * 60 * 1000) {
      remaining.push({
        ...op,
        attempts: (op.attempts || 0) + 1,
        lastAttemptMs: Date.now()
      });
    }
  }

  writeWalQueue(norm, remaining);

  return {
    flushedCount,
    pendingCount: remaining.length,
    report: {
      id: 'write_guardian',
      ordem: 1,
      nome: 'Guardião de Gravação',
      papel: 'Write-Ahead Log (WAL) e reenvio automático para gravações sem perda',
      health: remaining.length > 0 ? 'alerta' : 'ativo',
      resumo:
        remaining.length === 0
          ? flushedCount > 0
            ? `${flushedCount} gravação(ões) pendente(s) confirmada(s) no servidor.`
            : 'Fila segura vazia · 100% das gravações confirmadas.'
          : `${remaining.length} operação(ões) protegida(s) na fila aguardando reconexão.`,
      lastRunAt: new Date().toISOString(),
      metrics: {
        filaPendente: remaining.length,
        reenviadasAgora: flushedCount
      },
      details: remaining.slice(0, 3).map(r => `${r.channel}/${r.op} (${r.attempts} tentativas)`)
    }
  };
}

// ============================================================================
// AGENTE 2 — SINCRONIZADOR MULTI-DISPOSITIVO (SSE + Bidirecional Wi-Fi/Nuvem)
// ============================================================================

export async function runRealtimeSyncAgent(empresaId = 'demo'): Promise<{
  report: PlatformAgentReport;
  syncedRows: number;
  syncedSessions: number;
}> {
  const norm = normalizeRrEmpresaId(empresaId);
  let syncedRows = 0;
  let syncedSessions = 0;
  let bridgeActive = false;

  if (typeof window !== 'undefined') {
    startWifiRealtimeBridge(norm);
    bridgeActive = true;
    await flushPendingWifiOps(norm).catch(() => {});
  }

  if (typeof fetch === 'function') {
    try {
      const [rowsRes, sessRes, timersRes, valRes] = await Promise.all([
        syncWifiChannelBidirectional('repack', norm).catch(() => ({ items: [], deletedIds: [] })),
        syncWifiChannelBidirectional('repack_production', norm).catch(() => ({ items: [], deletedIds: [] })),
        syncWifiChannelBidirectional('repack_active_timers', norm).catch(() => ({ items: [], deletedIds: [] })),
        syncWifiChannelBidirectional('repack_validades', norm).catch(() => ({ items: [], deletedIds: [] }))
      ]);
      syncedRows = Array.isArray(rowsRes.items) ? rowsRes.items.length : 0;
      syncedSessions = Array.isArray(sessRes.items) ? sessRes.items.length : 0;
      void timersRes;
      void valRes;
    } catch (_) {}
  }

  return {
    syncedRows,
    syncedSessions,
    report: {
      id: 'realtime_sync',
      ordem: 2,
      nome: 'Sincronizador Multi-Dispositivo',
      papel: 'Ponte SSE em tempo real e reconciliação bidirecional entre aparelhos',
      health: bridgeActive ? 'ativo' : 'pausado',
      resumo: `Canal ao vivo ${bridgeActive ? 'conectado' : 'em standby'} · ${syncedRows} lotes e ${syncedSessions} sessões sincronizados.`,
      lastRunAt: new Date().toISOString(),
      metrics: {
        lotesCanal: syncedRows,
        sessoesCanal: syncedSessions,
        canaisMonitorados: 4
      },
      details: [
        'Canais ativos: repack, repack_production, repack_active_timers, repack_validades',
        'BroadcastChannel entre abas ativo com deduplicação por tombstone'
      ]
    }
  };
}

// ============================================================================
// AGENTE 4 — INTEGRIDADE & RECUPERAÇÃO DE DADOS (Normalização + Recuperação)
// ============================================================================

export async function runIntegrityRecoveryAgent(empresaId = 'demo'): Promise<{
  report: PlatformAgentReport;
  fixedCount: number;
  recoveredFromServer: number;
  migratedKeys: number;
}> {
  const norm = normalizeRrEmpresaId(empresaId);
  let fixedCount = 0;
  let recoveredFromServer = 0;
  let migratedKeys = 0;

  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return {
      fixedCount: 0,
      recoveredFromServer: 0,
      migratedKeys: 0,
      report: {
        id: 'integrity_recovery',
        ordem: 4,
        nome: 'Integridade & Recuperação',
        papel: 'Normalização de tenant, datas BR, virada de turno e restauração de histórico',
        health: 'ativo',
        resumo: 'Execução fora do navegador ignorada com segurança.',
        lastRunAt: new Date().toISOString(),
        metrics: { registrosCorrigidos: 0, recuperadosServidor: 0, chavesConsolidadas: 0 },
        details: []
      }
    };
  }

  // 1. Consolida chaves antigas fragmentadas (ex: emp_dono / all) no bucket normalizado
  const primaryKey = `repack_manual_entries_${norm}`;
  const legacyManualKeys = [
    ...(empresaId && empresaId !== norm ? [`repack_manual_entries_${empresaId}`] : []),
    ...(norm !== 'emp_dono' ? ['repack_manual_entries_emp_dono'] : []),
    ...(norm !== 'all' ? ['repack_manual_entries_all'] : [])
  ];

  const seenMap = new Map<string, RepackRow>();
  const ingestRow = (rawRow: any, sourceWasLegacy = false) => {
    if (!rawRow || typeof rawRow !== 'object') return;
    let mutated = false;

    const idStr = getRecordIdSafe(rawRow) || `repack_rec_${rawRow.dataISO || getLocalDateISO()}_${rawRow.inicio || ''}_${rawRow.embalagem || ''}`;
    let dataISO = String(rawRow.dataISO || '').trim();
    const dataBR = String(rawRow.data || '').trim();
    if (!dataISO && dataBR) {
      dataISO = brDateToIsoSafe(dataBR);
      mutated = true;
    }
    if (!dataISO) {
      dataISO = getLocalDateISO();
      mutated = true;
    }
    const normalizedDataBR = dataBR || isoToBrDateSafe(dataISO);

    let duracao = String(rawRow.duracao || '').trim();
    if ((!duracao || duracao === '00:00:00') && rawRow.inicio && rawRow.fim) {
      let diff = timeToSecSafe(rawRow.fim) - timeToSecSafe(rawRow.inicio);
      if (diff < 0) diff += 86400;
      if (diff > 0) {
        duracao = formatSecToHmsSafe(diff);
        mutated = true;
      }
    }

    const qtyNum = Number(rawRow.quantidade);
    const safeQty = Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : 1;
    if (safeQty !== rawRow.quantidade) mutated = true;

    const safeEmpresaId = normalizeRrEmpresaId(rawRow.empresaId || norm);
    if (safeEmpresaId !== rawRow.empresaId) mutated = true;

    if (mutated || sourceWasLegacy) fixedCount++;

    const normalized: RepackRow = {
      ...rawRow,
      id: rawRow.id || idStr,
      _docId: rawRow._docId || idStr,
      empresaId: safeEmpresaId,
      data: normalizedDataBR,
      dataISO,
      duracao: duracao || '00:00:00',
      quantidade: safeQty,
      operador: typeof rawRow.operador === 'string' ? rawRow.operador.trim() : 'Colaborador'
    };

    const existing = seenMap.get(idStr);
    if (!existing) {
      seenMap.set(idStr, normalized);
    } else {
      const exTs = new Date(existing._atualizadoEm || existing._criadoEm || 0).getTime() || 0;
      const inTs = new Date(normalized._atualizadoEm || normalized._criadoEm || 0).getTime() || 0;
      if (inTs >= exTs) seenMap.set(idStr, normalized);
    }
  };

  try {
    const primaryRaw = localStorage.getItem(primaryKey);
    if (primaryRaw) {
      const parsed = JSON.parse(primaryRaw);
      if (Array.isArray(parsed)) parsed.forEach(r => ingestRow(r, false));
    }
  } catch (_) {}

  for (const lk of legacyManualKeys) {
    try {
      const raw = localStorage.getItem(lk);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        parsed.forEach(r => ingestRow(r, true));
        migratedKeys++;
      }
      localStorage.removeItem(lk);
    } catch (_) {}
  }

  // 2. Recupera registros ausentes do endpoint unificado /api/repack/unified
  if (typeof fetch === 'function') {
    try {
      const resp = await fetch(`/api/repack/unified?empresaId=${encodeURIComponent(norm)}`, {
        cache: 'no-store'
      }).catch(() => null);
      if (resp && resp.ok) {
        const snap = await resp.json();
        if (Array.isArray(snap?.rows)) {
          for (const srvRow of snap.rows) {
            const idStr = getRecordIdSafe(srvRow);
            if (idStr && !seenMap.has(idStr)) recoveredFromServer++;
            ingestRow(srvRow, false);
          }
        }
        if (Array.isArray(snap?.sessions) && snap.sessions.length > 0) {
          applyIncomingChannelData('repack_production', snap.sessions, [], norm, 'snapshot');
        }
        if (Array.isArray(snap?.activeTimers) && snap.activeTimers.length > 0) {
          applyIncomingChannelData('repack_active_timers', snap.activeTimers, [], norm, 'snapshot');
        }
        if (Array.isArray(snap?.validades) && snap.validades.length > 0) {
          applyIncomingChannelData('repack_validades', snap.validades, [], norm, 'snapshot');
        }
      }
    } catch (_) {}
  }

  const consolidated = Array.from(seenMap.values()).sort(
    (a, b) => (b.dataISO || '').localeCompare(a.dataISO || '') || (b.inicio || '').localeCompare(a.inicio || '')
  );

  try {
    localStorage.setItem(primaryKey, JSON.stringify(consolidated));
  } catch (_) {}

  return {
    fixedCount,
    recoveredFromServer,
    migratedKeys,
    report: {
      id: 'integrity_recovery',
      ordem: 4,
      nome: 'Integridade & Recuperação',
      papel: 'Normalização de tenant, datas locais BR, virada de turno e restauração de histórico',
      health: 'ativo',
      resumo: `${consolidated.length} registros íntegros · ${fixedCount} normalizados · ${recoveredFromServer} recuperados do servidor.`,
      lastRunAt: new Date().toISOString(),
      metrics: {
        registrosNormalizados: fixedCount,
        recuperadosServidor: recoveredFromServer,
        chavesMigradas: migratedKeys,
        totalManualSeguro: consolidated.length
      },
      details: [
        `Tenant canônico ativo: ${norm}`,
        'Cálculo automático de duração após meia-noite (+24h) validado'
      ]
    }
  };
}

// ============================================================================
// AGENTE 3 — AUDITOR DE PRODUTIVIDADE REPACK (Reconciliação SKU/h)
// ============================================================================

export function runProductivityAuditorAgent(
  empresaId = 'demo',
  referenceDateISO?: string
): {
  report: PlatformAgentReport;
  collaboratorAudits: CollaboratorRepackAudit[];
  findings: RepackAuditFinding[];
} {
  const norm = normalizeRrEmpresaId(empresaId);
  const targetDateISO = referenceDateISO || getLocalDateISO();
  const findings: RepackAuditFinding[] = [];

  let manualRows: RepackRow[] = [];
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(`repack_manual_entries_${norm}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) manualRows = parsed;
      }
    } catch (_) {}
  }

  const todayRows = manualRows.filter(
    r => (r.dataISO || brDateToIsoSafe(r.data)) === targetDateISO
  );
  const sessions: RepackProductionSession[] = loadProductionSessionsLocal(norm).filter(
    s => s.dataISO === targetDateISO
  );
  const activeTimers: ActiveRepackTimerState[] = loadAllActiveTimersForCompany(norm);

  const operatorDisplayNames = new Map<string, string>();
  const registerOp = (raw?: string) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const key = normalizeOperatorName(clean);
    if (key && !operatorDisplayNames.has(key)) {
      operatorDisplayNames.set(key, clean);
    }
  };

  todayRows.forEach(r => registerOp(r.operador));
  sessions.forEach(s => registerOp(s.operador));
  activeTimers.forEach(t => {
    if (t.status !== 'idle') registerOp(t.operador);
  });

  const collaboratorAudits: CollaboratorRepackAudit[] = [];

  operatorDisplayNames.forEach((displayName) => {
    const opRows = todayRows.filter(r => matchesOperadorFilter(r.operador, displayName));
    const opSessions = sessions.filter(s => matchesOperadorFilter(s.operador, displayName));
    const opTimers = activeTimers.filter(t => matchesOperadorFilter(t.operador, displayName));

    const consolidated = consolidateProductionByDay(opSessions, {
      activeStates: opTimers,
      nowMs: Date.now(),
      filterOperador: displayName
    });
    const summaries = computeDailyRepackMetrics(opRows, consolidated, REPACK_DEFAULT_META_SKU_HORA);
    const todaySummary = summaries.find(s => s.dataISO === targetDateISO) || summaries[0];

    const caixasHoje = opRows.reduce((sum, r) => sum + (Number(r.quantidade) || 0), 0);
    const lotesHoje = opRows.length;
    const timerSec = consolidated[targetDateISO]?.totalNetSeconds || 0;
    const minutosAtivos = todaySummary
      ? Math.round((timerSec > 0 ? timerSec / 60 : todaySummary.horasRealizadasNet * 60) * 10) / 10
      : 0;
    const skuPorHora =
      minutosAtivos > 0 ? Math.round((caixasHoje / (minutosAtivos / 60)) * 10) / 10 : 0;
    const atingiuMeta = caixasHoje > 0 && minutosAtivos > 0 && skuPorHora >= REPACK_DEFAULT_META_SKU_HORA;
    const temCronometroAtivo = opTimers.some(t => t.status === 'running' || t.status === 'paused');

    let statusAuditoria: CollaboratorRepackAudit['statusAuditoria'] = 'conforme';
    let mensagem = `${caixasHoje} cx em ${minutosAtivos} min (${skuPorHora.toFixed(1)} sku/h).`;

    if ((timerSec > 120 || opSessions.length > 0) && caixasHoje === 0) {
      statusAuditoria = 'sem_caixas_no_cronometro';
      mensagem = `Cronômetro possui ${Math.round(minutosAtivos)} min registrados hoje, porém nenhuma caixa foi lançada na tabela de lotes.`;
      findings.push({
        id: `audit_nocx_${normalizeOperatorName(displayName)}`,
        severity: 'warning',
        operador: displayName,
        description: `${displayName}: cronômetro ativo/concluído (${Math.round(minutosAtivos)} min) sem lotes de caixas vinculados.`
      });
    } else if (lotesHoje > 0 && minutosAtivos <= 0) {
      statusAuditoria = 'duracao_zerada';
      mensagem = `${lotesHoje} lote(s) registrados sem duração válida ou sem cronômetro.`;
      findings.push({
        id: `audit_zerodur_${normalizeOperatorName(displayName)}`,
        severity: 'warning',
        operador: displayName,
        description: `${displayName}: ${lotesHoje} lote(s) registrado(s) com tempo total zerado.`
      });
    } else if (!atingiuMeta && caixasHoje > 0) {
      statusAuditoria = 'abaixo_da_meta';
      mensagem = `Ritmo atual de ${skuPorHora.toFixed(1)} sku/h (abaixo da meta de ${REPACK_DEFAULT_META_SKU_HORA} sku/h).`;
    }

    collaboratorAudits.push({
      operador: displayName,
      caixasHoje,
      lotesHoje,
      minutosAtivos,
      skuPorHora,
      atingiuMeta,
      temCronometroAtivo,
      statusAuditoria,
      mensagem
    });
  });

  const warningsCount = findings.filter(f => f.severity === 'warning').length;

  return {
    collaboratorAudits,
    findings,
    report: {
      id: 'productivity_auditor',
      ordem: 3,
      nome: 'Auditor de Produtividade Repack',
      papel: 'Reconciliação de lotes + cronômetro líquido para apuração real de SKU/h',
      health: warningsCount > 0 ? 'alerta' : 'ativo',
      resumo:
        collaboratorAudits.length === 0
          ? `Nenhum lançamento de Repack hoje (${targetDateISO}).`
          : `${collaboratorAudits.length} colaborador(es) auditado(s) hoje · ${warningsCount} alerta(s) de vínculo.`,
      lastRunAt: new Date().toISOString(),
      metrics: {
        colaboradoresHoje: collaboratorAudits.length,
        lotesHoje: todayRows.length,
        sessoesTimerHoje: sessions.length,
        alertasVinculo: warningsCount
      },
      details: collaboratorAudits.slice(0, 4).map(a => `${a.operador}: ${a.skuPorHora.toFixed(1)} sku/h (${a.caixasHoje} cx)`)
    }
  };
}

// ============================================================================
// AGENTE 5 — SAÚDE DE ARMAZENAMENTO & COTA (Prevenção de QuotaExceeded)
// ============================================================================

export function runStorageQuotaGuardianAgent(empresaId = 'demo'): {
  report: PlatformAgentReport;
  reclaimedBytes: number;
  usedBytes: number;
} {
  const norm = normalizeRrEmpresaId(empresaId);
  let reclaimedBytes = 0;
  let usedBytes = 0;
  let keysCount = 0;
  const quotaPaused = isFirestoreQuotaPaused();

  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    const keysToPrune: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      keysCount++;
      const val = localStorage.getItem(k) || '';
      usedBytes += (k.length + val.length) * 2;
      // repack_rows_* duplica 1.094+ linhas estáticas já em código (buildOfficialRepackRows)
      if (k.startsWith('repack_rows_')) {
        keysToPrune.push(k);
        reclaimedBytes += val.length * 2;
      }
    }

    for (const k of keysToPrune) {
      try {
        localStorage.removeItem(k);
      } catch (_) {}
    }

    usedBytes = Math.max(0, usedBytes - reclaimedBytes);
  }

  const usedKB = Math.round(usedBytes / 1024);
  const reclaimedKB = Math.round(reclaimedBytes / 1024);
  const budgetKB = 5120;
  const usagePct = Math.min(100, Math.round((usedKB / budgetKB) * 100));

  return {
    reclaimedBytes,
    usedBytes,
    report: {
      id: 'storage_quota_guardian',
      ordem: 5,
      nome: 'Saúde de Armazenamento & Cota',
      papel: 'Compactação de caches duplicados e proteção contra cota de navegador/nuvem',
      health: usagePct > 85 ? 'alerta' : 'ativo',
      resumo: `Armazenamento local em ${usedKB} KB (${usagePct}% de 5 MB)${reclaimedKB > 0 ? ` · ${reclaimedKB} KB liberados` : ''}${quotaPaused ? ' · Cota nuvem em modo econômico' : ''}.`,
      lastRunAt: new Date().toISOString(),
      metrics: {
        usoLocalKB: usedKB,
        usoPercentual: `${usagePct}%`,
        liberadoKB: reclaimedKB,
        chavesAtivas: keysCount,
        modoEconomiaNuvem: quotaPaused,
        tenant: norm
      },
      details: [
        reclaimedKB > 0
          ? `Cache redundante repack_rows_* removido (${reclaimedKB} KB liberados sem perda de dados)`
          : 'Nenhum cache redundante duplicado encontrado',
        quotaPaused
          ? 'Firestore em pausa automática: gravações priorizam canal Wi-Fi + disco + fila WAL'
          : 'Firestore e canal servidor operando normalmente'
      ]
    }
  };
}

// ============================================================================
// ORQUESTRADOR DOS 5 AGENTES ESTRUTURAIS
// ============================================================================

export function getLastPlatformAgentsSnapshot(empresaId = 'demo'): PlatformAgentsSnapshot | null {
  return lastSnapshotByCompany.get(normalizeRrEmpresaId(empresaId)) || null;
}

export async function runAllPlatformAgentsCycle(
  empresaId = 'demo',
  options?: { referenceDateISO?: string }
): Promise<PlatformAgentsSnapshot> {
  const norm = normalizeRrEmpresaId(empresaId);

  // 1. Limpa caches redundantes primeiro para garantir espaço livre às gravações
  const storageRes = runStorageQuotaGuardianAgent(norm);
  // 2. Despacha fila WAL pendente para servidor
  const walRes = await runWriteGuardianAgent(norm);
  // 3. Sincroniza canais SSE bidirecionais
  const syncRes = await runRealtimeSyncAgent(norm);
  // 4. Consolida, normaliza e recupera registros ausentes do servidor
  const integrityRes = await runIntegrityRecoveryAgent(norm);
  // 5. Audita produtividade de Repack dos colaboradores no dia
  const auditRes = runProductivityAuditorAgent(norm, options?.referenceDateISO);

  const agents: PlatformAgentReport[] = [
    walRes.report,
    syncRes.report,
    auditRes.report,
    integrityRes.report,
    storageRes.report
  ];

  const hasAlert = agents.some(a => a.health === 'alerta');
  const snapshot: PlatformAgentsSnapshot = {
    empresaId: norm,
    updatedAt: new Date().toISOString(),
    overallHealth: hasAlert ? 'alerta' : 'ativo',
    agents,
    collaboratorAudits: auditRes.collaboratorAudits,
    findings: auditRes.findings
  };

  lastSnapshotByCompany.set(norm, snapshot);
  emitAgentsUpdated(snapshot);
  return snapshot;
}

export function ensurePlatformAgentsRunning(empresaId = 'demo'): () => void {
  const norm = normalizeRrEmpresaId(empresaId);
  if (typeof window === 'undefined') return () => {};

  if (!autoCycleStarted.has(norm)) {
    autoCycleStarted.add(norm);
    runAllPlatformAgentsCycle(norm).catch(() => {});
  }

  const handleReconnect = () => {
    runAllPlatformAgentsCycle(norm).catch(() => {});
  };
  const handleVisibility = () => {
    if (document.visibilityState === 'visible') {
      runWriteGuardianAgent(norm).catch(() => {});
    }
  };

  window.addEventListener('online', handleReconnect);
  document.addEventListener('visibilitychange', handleVisibility);

  const intervalId = window.setInterval(() => {
    runAllPlatformAgentsCycle(norm).catch(() => {});
  }, 45000);

  return () => {
    window.clearInterval(intervalId);
    window.removeEventListener('online', handleReconnect);
    document.removeEventListener('visibilitychange', handleVisibility);
    autoCycleStarted.delete(norm);
  };
}

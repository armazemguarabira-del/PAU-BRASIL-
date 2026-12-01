import {
  ActiveTmrTimerState,
  TmrPauseInterval,
  TmrProcessType,
  TmrProductionSession,
  TmrTimerStatus
} from '../types';
import {
  formatClockTime,
  formatSecondsToClock,
  getLocalDateBR,
  getLocalDateISO,
  matchesOperadorFilter,
  normalizeOperatorName
} from './repackProductionTimer';

export type {
  ActiveTmrTimerState,
  TmrPauseInterval,
  TmrProcessType,
  TmrProductionSession,
  TmrTimerStatus
};

export {
  formatClockTime,
  formatSecondsToClock,
  getLocalDateBR,
  getLocalDateISO,
  matchesOperadorFilter,
  normalizeOperatorName
};

// Meta oficial de média por carreta: 1h 45min = 105 minutos = 6300 segundos
export const TMR_CARRETA_META_MINUTES = 105;
export const TMR_CARRETA_META_SECONDS = TMR_CARRETA_META_MINUTES * 60;
export const TMR_CARRETA_META_LABEL = '01:45';

export interface DailyTmrConsolidatedStats {
  dataISO: string;
  totalNetSeconds: number;
  totalPausedSeconds: number;
  sessionsCount: number;
  avgSecondsPerCarreta: number;
  avgMinutesPerCarreta: number;
  carregamentoCount: number;
  carregamentoNetSeconds: number;
  carregamentoAvgSeconds: number;
  descarregamentoCount: number;
  descarregamentoNetSeconds: number;
  descarregamentoAvgSeconds: number;
  hasActiveSession: boolean;
  activeStatus?: 'running' | 'paused';
  activeTipoProcesso?: TmrProcessType;
  sessions: TmrProductionSession[];
}

export interface DailyTmrCarretaGoalEvaluation {
  metaMinutes: number;
  metaSeconds: number;
  metaLabel: string;
  carretasCount: number;
  totalNetSeconds: number;
  totalPausedSeconds: number;
  avgSeconds: number;
  avgMinutes: number;
  avgFormattedHHMM: string;
  atingiuMeta: boolean;
  diferencaMinutos: number;
  carregamentoCount: number;
  carregamentoAvgMinutes: number;
  carregamentoAvgFormattedHHMM: string;
  descarregamentoCount: number;
  descarregamentoAvgMinutes: number;
  descarregamentoAvgFormattedHHMM: string;
}

export function formatMinutesToHourMin(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatSecondsToHourMin(totalSeconds: number): string {
  const sec = Math.max(0, Number(totalSeconds) || 0);
  return formatMinutesToHourMin(Math.round(sec / 60));
}

// ---------------------------------------------------------------------------
// Deterministic TMR Carreta Timer State Machine (Carregamento / Descarregamento)
// ---------------------------------------------------------------------------

export function createIdleTmrTimerState(
  empresaId: string,
  operador: string,
  tipoProcesso: TmrProcessType = 'Carregamento',
  carreta: string = '',
  nowMs: number = Date.now()
): ActiveTmrTimerState {
  return {
    empresaId: empresaId || 'demo',
    operador: operador || 'Operador',
    dataISO: getLocalDateISO(new Date(nowMs)),
    tipoProcesso: tipoProcesso || 'Carregamento',
    carreta: carreta || '',
    status: 'idle',
    sessionStartMs: null,
    sessionStartTimeStr: '',
    accumulatedPausedMs: 0,
    pauseStartMs: null,
    pauseStartTimeStr: '',
    pauses: []
  };
}

export function startTmrProcess(
  state: ActiveTmrTimerState,
  options?: {
    tipoProcesso?: TmrProcessType;
    carreta?: string;
    demandId?: string;
  },
  nowMs: number = Date.now()
): ActiveTmrTimerState {
  if (state.status !== 'idle') {
    return state;
  }
  const dt = new Date(nowMs);
  const tipoProcesso: TmrProcessType = options?.tipoProcesso || state.tipoProcesso || 'Carregamento';
  const carreta = (options?.carreta ?? state.carreta ?? '').trim().toUpperCase();
  return {
    empresaId: state.empresaId || 'demo',
    operador: state.operador || 'Operador',
    dataISO: getLocalDateISO(dt),
    tipoProcesso,
    carreta,
    demandId: options?.demandId || state.demandId,
    status: 'running',
    sessionStartMs: nowMs,
    sessionStartTimeStr: formatClockTime(dt),
    accumulatedPausedMs: 0,
    pauseStartMs: null,
    pauseStartTimeStr: '',
    pauses: []
  };
}

export function pauseTmrProcess(
  state: ActiveTmrTimerState,
  nowMs: number = Date.now()
): ActiveTmrTimerState {
  if (state.status !== 'running' || state.sessionStartMs === null) {
    return state;
  }
  const effectiveNow = Math.max(nowMs, state.sessionStartMs);
  const startTimeStr = formatClockTime(new Date(effectiveNow));
  const nextPauses: TmrPauseInterval[] = [
    ...(state.pauses || []),
    { startMs: effectiveNow, startTimeStr }
  ];
  return {
    ...state,
    status: 'paused',
    pauseStartMs: effectiveNow,
    pauseStartTimeStr: startTimeStr,
    pauses: nextPauses
  };
}

export function resumeTmrProcess(
  state: ActiveTmrTimerState,
  nowMs: number = Date.now()
): ActiveTmrTimerState {
  if (state.status !== 'paused' || state.pauseStartMs === null) {
    return state;
  }
  const effectiveNow = Math.max(nowMs, state.pauseStartMs);
  const pauseDeltaMs = Math.max(0, effectiveNow - state.pauseStartMs);
  const endTimeStr = formatClockTime(new Date(effectiveNow));
  const nextPauses = [...(state.pauses || [])];
  if (nextPauses.length > 0 && nextPauses[nextPauses.length - 1].endMs === undefined) {
    nextPauses[nextPauses.length - 1] = {
      ...nextPauses[nextPauses.length - 1],
      endMs: effectiveNow,
      endTimeStr
    };
  }
  return {
    ...state,
    status: 'running',
    accumulatedPausedMs: (state.accumulatedPausedMs || 0) + pauseDeltaMs,
    pauseStartMs: null,
    pauseStartTimeStr: '',
    pauses: nextPauses
  };
}

export function getCurrentTmrPausedSeconds(
  state: ActiveTmrTimerState,
  nowMs: number = Date.now()
): number {
  if (state.status === 'idle' || state.sessionStartMs === null) return 0;
  const ongoingPauseMs =
    state.status === 'paused' && state.pauseStartMs !== null
      ? Math.max(0, nowMs - state.pauseStartMs)
      : 0;
  return Math.floor(Math.max(0, (state.accumulatedPausedMs || 0) + ongoingPauseMs) / 1000);
}

export function getCurrentTmrElapsedSeconds(
  state: ActiveTmrTimerState,
  nowMs: number = Date.now()
): number {
  if (state.status === 'idle' || state.sessionStartMs === null) return 0;
  const effectiveEndMs =
    state.status === 'paused' && state.pauseStartMs !== null
      ? Math.max(state.sessionStartMs, state.pauseStartMs)
      : Math.max(state.sessionStartMs, nowMs);
  const activeMs = Math.max(0, effectiveEndMs - state.sessionStartMs - (state.accumulatedPausedMs || 0));
  return Math.floor(activeMs / 1000);
}

export function finishTmrProcess(
  state: ActiveTmrTimerState,
  nowMs: number = Date.now()
): { session: TmrProductionSession | null; nextState: ActiveTmrTimerState } {
  if (state.status === 'idle' || state.sessionStartMs === null) {
    return {
      session: null,
      nextState: createIdleTmrTimerState(
        state.empresaId,
        state.operador,
        state.tipoProcesso || 'Carregamento',
        '',
        nowMs
      )
    };
  }

  const effectiveEndMs = Math.max(nowMs, state.sessionStartMs);
  const endDate = new Date(effectiveEndMs);
  const endTimeStr = formatClockTime(endDate);

  let finalPausedMs = state.accumulatedPausedMs || 0;
  const finalPauses = [...(state.pauses || [])];

  if (state.status === 'paused' && state.pauseStartMs !== null) {
    const tailPauseMs = Math.max(0, effectiveEndMs - state.pauseStartMs);
    finalPausedMs += tailPauseMs;
    if (finalPauses.length > 0 && finalPauses[finalPauses.length - 1].endMs === undefined) {
      finalPauses[finalPauses.length - 1] = {
        ...finalPauses[finalPauses.length - 1],
        endMs: effectiveEndMs,
        endTimeStr
      };
    }
  }

  const grossMs = Math.max(0, effectiveEndMs - state.sessionStartMs);
  const clampedPausedMs = Math.min(grossMs, finalPausedMs);
  const netMs = Math.max(0, grossMs - clampedPausedMs);
  const netSeconds = Math.floor(netMs / 1000);
  const duracaoMin = Math.max(1, Math.round(netSeconds / 60));

  const sessionDate = new Date(state.sessionStartMs);
  const dataISO = state.dataISO || getLocalDateISO(sessionDate);
  const dataBR = getLocalDateBR(sessionDate);
  const sessionId = `tmr_prod_${effectiveEndMs}_${Math.random().toString(36).substring(2, 7)}`;
  const tipoProcesso: TmrProcessType = state.tipoProcesso || 'Carregamento';
  const carretaLabel = (state.carreta || '').trim() || `CARRETA-${sessionDate.getHours()}${String(sessionDate.getMinutes()).padStart(2, '0')}`;

  const session: TmrProductionSession = {
    id: sessionId,
    _docId: sessionId,
    empresaId: state.empresaId || 'demo',
    operador: state.operador || 'Operador',
    tipoProcesso,
    carreta: carretaLabel.toUpperCase(),
    ...(state.demandId ? { demandId: state.demandId } : {}),
    dataISO,
    dataBR,
    startMs: state.sessionStartMs,
    startTimeStr: state.sessionStartTimeStr || formatClockTime(sessionDate),
    endMs: effectiveEndMs,
    endTimeStr,
    pausedTotalMs: clampedPausedMs,
    netSeconds,
    duracaoMin,
    pauses: finalPauses,
    status: 'finalizada',
    criadoEm: new Date(effectiveEndMs).toISOString()
  };

  return {
    session,
    nextState: createIdleTmrTimerState(
      state.empresaId,
      state.operador,
      tipoProcesso,
      '',
      effectiveEndMs
    )
  };
}

// ---------------------------------------------------------------------------
// Daily Consolidation & 01:45 Carreta Goal Evaluation
// ---------------------------------------------------------------------------

export function consolidateTmrByDay(
  sessions: TmrProductionSession[],
  options?: {
    activeStates?: ActiveTmrTimerState[];
    nowMs?: number;
    filterOperador?: string;
    includeActiveInAverages?: boolean;
  }
): Record<string, DailyTmrConsolidatedStats> {
  const nowMs = options?.nowMs ?? Date.now();
  const filterOperador = options?.filterOperador;
  const includeActive = options?.includeActiveInAverages ?? false;
  const result: Record<string, DailyTmrConsolidatedStats> = {};

  const ensureDay = (dataISO: string): DailyTmrConsolidatedStats => {
    if (!result[dataISO]) {
      result[dataISO] = {
        dataISO,
        totalNetSeconds: 0,
        totalPausedSeconds: 0,
        sessionsCount: 0,
        avgSecondsPerCarreta: 0,
        avgMinutesPerCarreta: 0,
        carregamentoCount: 0,
        carregamentoNetSeconds: 0,
        carregamentoAvgSeconds: 0,
        descarregamentoCount: 0,
        descarregamentoNetSeconds: 0,
        descarregamentoAvgSeconds: 0,
        hasActiveSession: false,
        sessions: []
      };
    }
    return result[dataISO];
  };

  const seenSessionIds = new Set<string>();

  for (const s of sessions || []) {
    if (!s || !s.dataISO) continue;
    if (!matchesOperadorFilter(s.operador, filterOperador)) continue;
    const dedupKey = String(s.id || s._docId || `${s.dataISO}_${s.operador}_${s.startMs}_${s.endMs}`);
    if (seenSessionIds.has(dedupKey)) continue;
    seenSessionIds.add(dedupKey);

    const entry = ensureDay(s.dataISO);
    const netSec = Math.max(0, Number(s.netSeconds) || 0);
    const pausedSec = Math.max(0, Math.floor((Number(s.pausedTotalMs) || 0) / 1000));

    entry.totalNetSeconds += netSec;
    entry.totalPausedSeconds += pausedSec;
    entry.sessionsCount += 1;
    entry.sessions.push(s);

    if (s.tipoProcesso === 'Descarregamento') {
      entry.descarregamentoCount += 1;
      entry.descarregamentoNetSeconds += netSec;
    } else {
      entry.carregamentoCount += 1;
      entry.carregamentoNetSeconds += netSec;
    }
  }

  for (const active of options?.activeStates || []) {
    if (!active || active.status === 'idle' || active.sessionStartMs === null) continue;
    if (!matchesOperadorFilter(active.operador, filterOperador)) continue;

    const dataISO = active.dataISO || getLocalDateISO(new Date(active.sessionStartMs));
    const entry = ensureDay(dataISO);
    entry.hasActiveSession = true;
    entry.activeStatus = active.status === 'paused' ? 'paused' : 'running';
    entry.activeTipoProcesso = active.tipoProcesso || 'Carregamento';

    if (includeActive) {
      const liveNetSec = getCurrentTmrElapsedSeconds(active, nowMs);
      const livePausedSec = getCurrentTmrPausedSeconds(active, nowMs);
      entry.totalNetSeconds += liveNetSec;
      entry.totalPausedSeconds += livePausedSec;
      entry.sessionsCount += 1;

      if (active.tipoProcesso === 'Descarregamento') {
        entry.descarregamentoCount += 1;
        entry.descarregamentoNetSeconds += liveNetSec;
      } else {
        entry.carregamentoCount += 1;
        entry.carregamentoNetSeconds += liveNetSec;
      }
    }
  }

  Object.values(result).forEach(entry => {
    entry.avgSecondsPerCarreta =
      entry.sessionsCount > 0 ? Math.round(entry.totalNetSeconds / entry.sessionsCount) : 0;
    entry.avgMinutesPerCarreta =
      entry.sessionsCount > 0 ? Math.round(entry.avgSecondsPerCarreta / 60) : 0;
    entry.carregamentoAvgSeconds =
      entry.carregamentoCount > 0
        ? Math.round(entry.carregamentoNetSeconds / entry.carregamentoCount)
        : 0;
    entry.descarregamentoAvgSeconds =
      entry.descarregamentoCount > 0
        ? Math.round(entry.descarregamentoNetSeconds / entry.descarregamentoCount)
        : 0;
  });

  return result;
}

export function evaluateDailyTmrCarretaGoal(
  dayStats: Pick<
    DailyTmrConsolidatedStats,
    | 'sessionsCount'
    | 'totalNetSeconds'
    | 'totalPausedSeconds'
    | 'carregamentoCount'
    | 'carregamentoNetSeconds'
    | 'descarregamentoCount'
    | 'descarregamentoNetSeconds'
  > | null,
  metaMinutes: number = TMR_CARRETA_META_MINUTES
): DailyTmrCarretaGoalEvaluation {
  const safeMetaMin = Math.max(1, Number(metaMinutes) || TMR_CARRETA_META_MINUTES);
  const safeMetaSec = safeMetaMin * 60;
  const metaLabel = formatMinutesToHourMin(safeMetaMin);

  const count = Math.max(0, dayStats?.sessionsCount || 0);
  const totalNetSec = Math.max(0, dayStats?.totalNetSeconds || 0);
  const totalPausedSec = Math.max(0, dayStats?.totalPausedSeconds || 0);

  const avgSeconds = count > 0 ? Math.round(totalNetSec / count) : 0;
  const avgMinutes = count > 0 ? Math.round(avgSeconds / 60) : 0;
  const avgFormattedHHMM = count > 0 ? formatSecondsToHourMin(avgSeconds) : '00:00';

  // Compare exact average seconds against exact 01:45 threshold (105 * 60 = 6300s)
  const atingiuMeta = count > 0 && avgSeconds <= safeMetaSec;
  const diferencaMinutos = count > 0 ? Math.round((avgSeconds - safeMetaSec) / 60) : 0;

  const carregCount = Math.max(0, dayStats?.carregamentoCount || 0);
  const carregAvgSec = carregCount > 0 ? Math.round((dayStats?.carregamentoNetSeconds || 0) / carregCount) : 0;
  const carregAvgMin = carregCount > 0 ? Math.round(carregAvgSec / 60) : 0;

  const descarregCount = Math.max(0, dayStats?.descarregamentoCount || 0);
  const descarregAvgSec = descarregCount > 0 ? Math.round((dayStats?.descarregamentoNetSeconds || 0) / descarregCount) : 0;
  const descarregAvgMin = descarregCount > 0 ? Math.round(descarregAvgSec / 60) : 0;

  return {
    metaMinutes: safeMetaMin,
    metaSeconds: safeMetaSec,
    metaLabel,
    carretasCount: count,
    totalNetSeconds: totalNetSec,
    totalPausedSeconds: totalPausedSec,
    avgSeconds,
    avgMinutes,
    avgFormattedHHMM,
    atingiuMeta,
    diferencaMinutos,
    carregamentoCount: carregCount,
    carregamentoAvgMinutes: carregAvgMin,
    carregamentoAvgFormattedHHMM: carregCount > 0 ? formatSecondsToHourMin(carregAvgSec) : '00:00',
    descarregamentoCount: descarregCount,
    descarregamentoAvgMinutes: descarregAvgMin,
    descarregamentoAvgFormattedHHMM: descarregCount > 0 ? formatSecondsToHourMin(descarregAvgSec) : '00:00'
  };
}

// ---------------------------------------------------------------------------
// Browser Persistence & Real-Time Event Sync (LocalStorage + Firestore)
// ---------------------------------------------------------------------------

export const TMR_PRODUCTION_UPDATED_EVENT = 'tmr-production-updated';

function getActiveTmrTimerKey(empresaId: string, operador: string): string {
  return `tmr_active_timer_${empresaId || 'demo'}_${normalizeOperatorName(operador) || 'OPERADOR'}`;
}

function getActiveTmrTimersMapKey(empresaId: string): string {
  return `tmr_active_timers_map_${empresaId || 'demo'}`;
}

function getTmrSessionsStorageKey(empresaId: string): string {
  return `tmr_prod_sessions_${empresaId || 'demo'}`;
}

function dispatchTmrProductionUpdated(detail?: any): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(TMR_PRODUCTION_UPDATED_EVENT, { detail }));
  }
}

export function loadActiveTmrTimerState(empresaId: string, operador: string): ActiveTmrTimerState {
  if (typeof window === 'undefined') {
    return createIdleTmrTimerState(empresaId, operador);
  }
  const key = getActiveTmrTimerKey(empresaId, operador);
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as ActiveTmrTimerState;
      if (parsed && typeof parsed.status === 'string') {
        return {
          ...createIdleTmrTimerState(empresaId, operador),
          ...parsed,
          empresaId: empresaId || parsed.empresaId || 'demo',
          operador: operador || parsed.operador || 'Operador',
          tipoProcesso: parsed.tipoProcesso === 'Descarregamento' ? 'Descarregamento' : 'Carregamento'
        };
      }
    }
  } catch (e) {}
  return createIdleTmrTimerState(empresaId, operador);
}

export function saveActiveTmrTimerState(state: ActiveTmrTimerState): void {
  if (typeof window === 'undefined') return;
  const companyId = state.empresaId || 'demo';
  const key = getActiveTmrTimerKey(companyId, state.operador);
  const mapKey = getActiveTmrTimersMapKey(companyId);

  try {
    localStorage.setItem(key, JSON.stringify(state));

    const rawMap = localStorage.getItem(mapKey);
    const map: Record<string, ActiveTmrTimerState> = rawMap ? JSON.parse(rawMap) : {};
    const opKey = normalizeOperatorName(state.operador) || 'OPERADOR';
    if (state.status === 'idle') {
      delete map[opKey];
    } else {
      map[opKey] = state;
    }
    localStorage.setItem(mapKey, JSON.stringify(map));
  } catch (e) {}

  dispatchTmrProductionUpdated({ empresaId: companyId, activeState: state });
}

export function loadAllActiveTmrTimersForCompany(empresaId: string): ActiveTmrTimerState[] {
  if (typeof window === 'undefined') return [];
  const companyId = empresaId || 'demo';
  const mapKey = getActiveTmrTimersMapKey(companyId);
  const list: ActiveTmrTimerState[] = [];
  const seenOps = new Set<string>();

  try {
    const rawMap = localStorage.getItem(mapKey);
    if (rawMap) {
      const parsed = JSON.parse(rawMap) as Record<string, ActiveTmrTimerState>;
      Object.values(parsed || {}).forEach(st => {
        if (st && st.status !== 'idle') {
          const opNorm = normalizeOperatorName(st.operador);
          seenOps.add(opNorm);
          list.push(st);
        }
      });
    }
  } catch (e) {}

  try {
    const prefix = `tmr_active_timer_${companyId}_`;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        const raw = localStorage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw) as ActiveTmrTimerState;
          if (parsed && parsed.status !== 'idle') {
            const opNorm = normalizeOperatorName(parsed.operador);
            if (!seenOps.has(opNorm)) {
              seenOps.add(opNorm);
              list.push(parsed);
            }
          }
        }
      }
    }
  } catch (e) {}

  return list;
}

const TMR_SESSIONS_GLOBAL_BACKUP_KEY = 'tmr_prod_sessions_global_backup';
const TMR_SESSIONS_PENDING_SYNC_KEY = 'tmr_prod_sessions_pending_sync';

function isEquivalentCompanyId(a?: string, b?: string): boolean {
  const ca = (a || 'demo').trim();
  const cb = (b || 'demo').trim();
  if (ca === cb) return true;
  return (ca === 'demo' || ca === 'emp_dono') && (cb === 'demo' || cb === 'emp_dono');
}

function readJsonArraySafe<T>(key: string): T[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

export function mergeTmrSessionsDedup(
  primary: TmrProductionSession[],
  secondary: TmrProductionSession[]
): TmrProductionSession[] {
  const seen = new Set<string>();
  const merged: TmrProductionSession[] = [];
  const pushIfNew = (s: TmrProductionSession) => {
    if (!s || !s.dataISO) return;
    const key = String(s.id || s._docId || `${s.dataISO}_${normalizeOperatorName(s.operador)}_${s.startMs}_${s.endMs}`);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(s);
  };
  (primary || []).forEach(pushIfNew);
  (secondary || []).forEach(pushIfNew);
  merged.sort((a, b) => (b.dataISO || '').localeCompare(a.dataISO || '') || (b.startMs || 0) - (a.startMs || 0));
  return merged;
}

export function loadTmrProductionSessionsLocal(empresaId: string): TmrProductionSession[] {
  if (typeof window === 'undefined') return [];
  const companyId = empresaId || 'demo';
  const primary = readJsonArraySafe<TmrProductionSession>(getTmrSessionsStorageKey(companyId));
  const aliasKey = companyId === 'demo' ? 'emp_dono' : (companyId === 'emp_dono' ? 'demo' : null);
  const aliasList = aliasKey ? readJsonArraySafe<TmrProductionSession>(getTmrSessionsStorageKey(aliasKey)) : [];
  const backupAll = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_GLOBAL_BACKUP_KEY)
    .filter(s => isEquivalentCompanyId(s.empresaId, companyId));
  const pendingAll = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_PENDING_SYNC_KEY)
    .filter(s => isEquivalentCompanyId(s.empresaId, companyId));

  const merged = mergeTmrSessionsDedup(
    mergeTmrSessionsDedup(primary, pendingAll),
    mergeTmrSessionsDedup(aliasList, backupAll)
  );

  if (merged.length > primary.length) {
    try {
      localStorage.setItem(getTmrSessionsStorageKey(companyId), JSON.stringify(merged));
    } catch (e) {}
  }

  return merged;
}

function persistSessionsLocally(companyId: string, sessions: TmrProductionSession[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(getTmrSessionsStorageKey(companyId), JSON.stringify(sessions));
  } catch (e) {}
  try {
    const existingGlobal = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_GLOBAL_BACKUP_KEY);
    const mergedGlobal = mergeTmrSessionsDedup(sessions, existingGlobal);
    localStorage.setItem(TMR_SESSIONS_GLOBAL_BACKUP_KEY, JSON.stringify(mergedGlobal));
  } catch (e) {}
}

function enqueuePendingSessionSync(session: TmrProductionSession): void {
  if (typeof window === 'undefined') return;
  try {
    const pending = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_PENDING_SYNC_KEY);
    const updated = mergeTmrSessionsDedup([session], pending);
    localStorage.setItem(TMR_SESSIONS_PENDING_SYNC_KEY, JSON.stringify(updated));
  } catch (e) {}
}

function removePendingSessionSync(sessionId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const pending = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_PENDING_SYNC_KEY);
    const filtered = pending.filter(s => String(s.id || s._docId) !== String(sessionId));
    localStorage.setItem(TMR_SESSIONS_PENDING_SYNC_KEY, JSON.stringify(filtered));
  } catch (e) {}
}

export async function saveTmrProductionSession(
  session: TmrProductionSession
): Promise<TmrProductionSession[]> {
  const companyId = session.empresaId || 'demo';
  const existing = loadTmrProductionSessionsLocal(companyId);
  const updated = mergeTmrSessionsDedup([session], existing);

  persistSessionsLocally(companyId, updated);
  enqueuePendingSessionSync(session);
  dispatchTmrProductionUpdated({ empresaId: companyId, session });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('tmr_demands_updated'));
  }

  try {
    const { TmrProductionSessionsRepository } = await import('../db');
    await TmrProductionSessionsRepository.create(session, companyId, session.id);
    removePendingSessionSync(session.id);
  } catch (e) {
    console.warn('[TmrProduction] Erro ao salvar sessão no repositório (mantida em fila de sincronização):', e);
  }

  return updated;
}

export async function fetchTmrProductionSessionsSynced(
  empresaId: string
): Promise<TmrProductionSession[]> {
  const companyId = empresaId || 'demo';
  const local = loadTmrProductionSessionsLocal(companyId);

  try {
    const { TmrProductionSessionsRepository } = await import('../db');

    // Flush any pending sessions created offline or during transient failures
    const pending = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_PENDING_SYNC_KEY)
      .filter(s => isEquivalentCompanyId(s.empresaId, companyId));
    for (const p of pending) {
      try {
        await TmrProductionSessionsRepository.create(p, companyId, p.id);
        removePendingSessionSync(p.id);
      } catch (e) {}
    }

    const remote = await TmrProductionSessionsRepository.getAll(companyId);
    const merged = mergeTmrSessionsDedup(remote || [], local);
    if (merged.length > 0) {
      persistSessionsLocally(companyId, merged);
    }
    return merged;
  } catch (e) {
    return local;
  }
}

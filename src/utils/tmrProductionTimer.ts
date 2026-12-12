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
import {
  getTmrActiveTimerRecordId,
  pushWifiChannelDelete,
  pushWifiChannelUpsert,
  syncActiveTmrTimersFromServer,
  syncWifiChannelBidirectional
} from './realtimeWifiClient';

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

// Tempo mínimo operacional obrigatório por etapa (Carregamento ou Descarregamento): 10 minutos
export const TMR_MIN_PROCESS_MINUTES = 10;
export const TMR_MIN_PROCESS_SECONDS = TMR_MIN_PROCESS_MINUTES * 60;

// Placas fixas padrão para movimentação de carretas no TMR Produtividade
export const FIXED_TMR_CARRETA_PLATES = ['RLT5J54', 'RLT5J44', 'RLU3F59', 'QFT5743'] as const;

const LEGACY_CARRETA_PLATE_ALIASES: Record<string, string> = {
  RLU5F39: 'RLU3F59',
};

export function normalizeCarretaPlate(plate: string): string {
  const norm = (plate || '').trim().toUpperCase().replace(/\s+/g, '');
  return LEGACY_CARRETA_PLATE_ALIASES[norm] || norm;
}

export function isFixedTmrCarretaPlate(plate: string): boolean {
  const norm = normalizeCarretaPlate(plate);
  return (FIXED_TMR_CARRETA_PLATES as readonly string[]).includes(norm);
}

export function isValidAllowedTmrSession(session: TmrProductionSession | null | undefined): boolean {
  if (!session || typeof session !== 'object') return false;
  const idStr = String(session.id ?? session._docId ?? '').trim();
  if (!idStr || /^\d+$/.test(idStr) || idStr.startsWith('seed_') || idStr.startsWith('mock_')) {
    return false;
  }
  if (!session.dataISO || !isFixedTmrCarretaPlate(session.carreta)) {
    return false;
  }
  return true;
}

export interface TmrMinimumTimeAlert {
  id: string;
  carreta: string;
  tipoProcesso: TmrProcessType;
  operador: string;
  dataISO: string;
  dataBR: string;
  startTimeStr: string;
  endTimeStr: string;
  endMs: number;
  netSeconds: number;
  duracaoMin: number;
  duracaoClock: string;
  minRequiredMinutes: number;
  deficitSeconds: number;
  deficitMinutes: number;
  isTimerSession: boolean;
}

export function isBelowMinimumTmrDuration(
  netSeconds: number,
  duracaoMin: number,
  minMinutes: number = TMR_MIN_PROCESS_MINUTES
): boolean {
  const safeMinMinutes = Math.max(1, Number(minMinutes) || TMR_MIN_PROCESS_MINUTES);
  const safeMinSeconds = safeMinMinutes * 60;
  const sec = Number(netSeconds) || 0;
  const min = Number(duracaoMin) || 0;
  if (sec > 0) return sec < safeMinSeconds;
  if (min > 0) return min < safeMinMinutes;
  return true;
}

export function findBelowMinimumTmrAlerts(
  sessions: TmrProductionSession[],
  minMinutes: number = TMR_MIN_PROCESS_MINUTES
): TmrMinimumTimeAlert[] {
  const safeMinMinutes = Math.max(1, Number(minMinutes) || TMR_MIN_PROCESS_MINUTES);
  const safeMinSeconds = safeMinMinutes * 60;
  const seen = new Set<string>();
  const alerts: TmrMinimumTimeAlert[] = [];

  for (const s of sessions || []) {
    if (!isValidAllowedTmrSession(s)) continue;
    const dedupKey = String(s.id || s._docId || `${s.dataISO}_${s.operador}_${s.startMs}_${s.endMs}`);
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const netSec = Math.max(0, Number(s.netSeconds) || (Number(s.duracaoMin) || 0) * 60);
    const durMin = Math.max(0, Number(s.duracaoMin) || Math.round(netSec / 60));

    if (!isBelowMinimumTmrDuration(netSec, durMin, safeMinMinutes)) continue;

    const effectiveSec = netSec > 0 ? netSec : durMin * 60;
    const deficitSeconds = Math.max(1, safeMinSeconds - effectiveSec);
    const dataBR = s.dataBR || (s.dataISO ? s.dataISO.split('-').reverse().join('/') : '');

    alerts.push({
      id: dedupKey,
      carreta: normalizeCarretaPlate(s.carreta),
      tipoProcesso: s.tipoProcesso === 'Descarregamento' ? 'Descarregamento' : 'Carregamento',
      operador: s.operador || 'Operador',
      dataISO: s.dataISO,
      dataBR,
      startTimeStr: s.startTimeStr || '',
      endTimeStr: s.endTimeStr || '',
      endMs: Number(s.endMs || s.startMs || 0),
      netSeconds: effectiveSec,
      duracaoMin: durMin > 0 ? durMin : Math.max(1, Math.round(effectiveSec / 60)),
      duracaoClock: formatSecondsToClock(effectiveSec),
      minRequiredMinutes: safeMinMinutes,
      deficitSeconds,
      deficitMinutes: Math.max(1, Math.ceil(deficitSeconds / 60)),
      isTimerSession: !String(dedupKey).startsWith('demand_sess_')
    });
  }

  return alerts.sort((a, b) => b.endMs - a.endMs);
}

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
  const carreta = normalizeCarretaPlate(options?.carreta ?? state.carreta ?? '');
  if (!carreta || !isFixedTmrCarretaPlate(carreta)) {
    return state;
  }
  const dt = new Date(nowMs);
  const tipoProcesso: TmrProcessType = options?.tipoProcesso || state.tipoProcesso || 'Carregamento';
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
  const preservedCarreta = normalizeCarretaPlate(state.carreta || '');

  if (state.status === 'idle' || state.sessionStartMs === null) {
    return {
      session: null,
      nextState: createIdleTmrTimerState(
        state.empresaId,
        state.operador,
        state.tipoProcesso || 'Carregamento',
        preservedCarreta,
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
      preservedCarreta,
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
    if (!isValidAllowedTmrSession(s)) continue;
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

export interface CarretaProcessRecordSummary {
  dataISO: string;
  dataBR: string;
  startTimeStr: string;
  endTimeStr: string;
  endMs: number;
  operador: string;
  netSeconds: number;
  duracaoMin: number;
  duracaoFormattedHHMM: string;
}

export interface CarretaTmrSummary {
  carreta: string;
  isFixedPlate: boolean;
  descarregamentoCount: number;
  descarregamentoTotalNetSeconds: number;
  descarregamentoAvgSeconds: number;
  descarregamentoAvgMinutes: number;
  descarregamentoAvgFormattedHHMM: string;
  descarregamentoWithinMeta: boolean;
  carregamentoCount: number;
  carregamentoTotalNetSeconds: number;
  carregamentoAvgSeconds: number;
  carregamentoAvgMinutes: number;
  carregamentoAvgFormattedHHMM: string;
  carregamentoWithinMeta: boolean;
  totalProcessosCount: number;
  tmrTotalNetSeconds: number;
  tmrTotalFormattedHHMM: string;
  tmrCicloSeconds: number;
  tmrCicloMinutes: number;
  tmrCicloFormattedHHMM: string;
  tmrWithinMeta: boolean;
  hasBothProcesses: boolean;
  lastDescarregamento: CarretaProcessRecordSummary | null;
  lastCarregamento: CarretaProcessRecordSummary | null;
  activeProcess: ActiveTmrTimerState | null;
  unloadingStatus: 'em_descarregamento' | 'descarregada' | 'aguardando';
}

export function summarizeTmrByCarreta(
  sessions: TmrProductionSession[],
  activeTimers: ActiveTmrTimerState[] = [],
  knownPlates: readonly string[] = FIXED_TMR_CARRETA_PLATES,
  metaMinutes: number = TMR_CARRETA_META_MINUTES
): CarretaTmrSummary[] {
  const safeMetaSec = Math.max(1, Number(metaMinutes) || TMR_CARRETA_META_MINUTES) * 60;
  const orderedPlates: string[] = [];
  const plateSet = new Set<string>();

  const registerPlate = (rawPlate: string) => {
    const norm = normalizeCarretaPlate(rawPlate);
    if (!norm || !isFixedTmrCarretaPlate(norm) || plateSet.has(norm)) return;
    plateSet.add(norm);
    orderedPlates.push(norm);
  };

  (knownPlates || []).forEach(registerPlate);
  if (orderedPlates.length === 0) {
    FIXED_TMR_CARRETA_PLATES.forEach(registerPlate);
  }

  const dedupSessions: TmrProductionSession[] = [];
  const seenSessionIds = new Set<string>();
  for (const s of sessions || []) {
    if (!isValidAllowedTmrSession(s)) continue;
    const dedupKey = String(s.id || s._docId || `${s.dataISO}_${s.operador}_${s.startMs}_${s.endMs}`);
    if (seenSessionIds.has(dedupKey)) continue;
    seenSessionIds.add(dedupKey);
    dedupSessions.push(s);
  }

  const allPlates = [...orderedPlates];

  const byPlate = new Map<
    string,
    {
      descarregamentoCount: number;
      descarregamentoTotalNetSeconds: number;
      carregamentoCount: number;
      carregamentoTotalNetSeconds: number;
      lastDescarregamento: CarretaProcessRecordSummary | null;
      lastCarregamento: CarretaProcessRecordSummary | null;
      activeProcess: ActiveTmrTimerState | null;
    }
  >();

  allPlates.forEach(plate => {
    byPlate.set(plate, {
      descarregamentoCount: 0,
      descarregamentoTotalNetSeconds: 0,
      carregamentoCount: 0,
      carregamentoTotalNetSeconds: 0,
      lastDescarregamento: null,
      lastCarregamento: null,
      activeProcess: null
    });
  });

  for (const s of dedupSessions) {
    const plate = normalizeCarretaPlate(s.carreta);
    const entry = byPlate.get(plate);
    if (!entry) continue;

    const netSec = Math.max(0, Number(s.netSeconds) || (Number(s.duracaoMin) || 0) * 60);
    const duracaoMin = Math.max(1, Number(s.duracaoMin) || Math.round(netSec / 60));
    const endMs = Number(s.endMs || s.startMs || 0);
    const dataBR = s.dataBR || (s.dataISO ? s.dataISO.split('-').reverse().join('/') : '');
    const record: CarretaProcessRecordSummary = {
      dataISO: s.dataISO || '',
      dataBR,
      startTimeStr: s.startTimeStr || '',
      endTimeStr: s.endTimeStr || '',
      endMs,
      operador: s.operador || 'Operador',
      netSeconds: netSec,
      duracaoMin,
      duracaoFormattedHHMM: formatSecondsToHourMin(netSec)
    };

    if (s.tipoProcesso === 'Descarregamento') {
      entry.descarregamentoCount += 1;
      entry.descarregamentoTotalNetSeconds += netSec;
      if (!entry.lastDescarregamento || endMs >= entry.lastDescarregamento.endMs) {
        entry.lastDescarregamento = record;
      }
    } else {
      entry.carregamentoCount += 1;
      entry.carregamentoTotalNetSeconds += netSec;
      if (!entry.lastCarregamento || endMs >= entry.lastCarregamento.endMs) {
        entry.lastCarregamento = record;
      }
    }
  }

  for (const st of activeTimers || []) {
    if (!st || st.status === 'idle' || !st.carreta) continue;
    const plate = normalizeCarretaPlate(st.carreta);
    const entry = byPlate.get(plate);
    if (entry && !entry.activeProcess) {
      entry.activeProcess = st;
    }
  }

  return allPlates.map(plate => {
    const entry = byPlate.get(plate)!;
    const descAvgSec =
      entry.descarregamentoCount > 0
        ? Math.round(entry.descarregamentoTotalNetSeconds / entry.descarregamentoCount)
        : 0;
    const carregAvgSec =
      entry.carregamentoCount > 0
        ? Math.round(entry.carregamentoTotalNetSeconds / entry.carregamentoCount)
        : 0;

    const unloadingStatus: CarretaTmrSummary['unloadingStatus'] =
      entry.activeProcess?.tipoProcesso === 'Descarregamento'
        ? 'em_descarregamento'
        : entry.descarregamentoCount > 0
        ? 'descarregada'
        : 'aguardando';

    const totalProcessosCount = entry.descarregamentoCount + entry.carregamentoCount;
    const tmrTotalNetSeconds = entry.descarregamentoTotalNetSeconds + entry.carregamentoTotalNetSeconds;
    const hasBothProcesses = entry.descarregamentoCount > 0 && entry.carregamentoCount > 0;
    const tmrCicloSeconds = descAvgSec + carregAvgSec;
    const tmrCicloMinutes = totalProcessosCount > 0 ? Math.round(tmrCicloSeconds / 60) : 0;

    return {
      carreta: plate,
      isFixedPlate: isFixedTmrCarretaPlate(plate),
      descarregamentoCount: entry.descarregamentoCount,
      descarregamentoTotalNetSeconds: entry.descarregamentoTotalNetSeconds,
      descarregamentoAvgSeconds: descAvgSec,
      descarregamentoAvgMinutes: entry.descarregamentoCount > 0 ? Math.round(descAvgSec / 60) : 0,
      descarregamentoAvgFormattedHHMM: entry.descarregamentoCount > 0 ? formatSecondsToHourMin(descAvgSec) : '00:00',
      descarregamentoWithinMeta: entry.descarregamentoCount > 0 && descAvgSec <= safeMetaSec,
      carregamentoCount: entry.carregamentoCount,
      carregamentoTotalNetSeconds: entry.carregamentoTotalNetSeconds,
      carregamentoAvgSeconds: carregAvgSec,
      carregamentoAvgMinutes: entry.carregamentoCount > 0 ? Math.round(carregAvgSec / 60) : 0,
      carregamentoAvgFormattedHHMM: entry.carregamentoCount > 0 ? formatSecondsToHourMin(carregAvgSec) : '00:00',
      carregamentoWithinMeta: entry.carregamentoCount > 0 && carregAvgSec <= safeMetaSec,
      totalProcessosCount,
      tmrTotalNetSeconds,
      tmrTotalFormattedHHMM: totalProcessosCount > 0 ? formatSecondsToHourMin(tmrTotalNetSeconds) : '00:00',
      tmrCicloSeconds,
      tmrCicloMinutes,
      tmrCicloFormattedHHMM: totalProcessosCount > 0 ? formatSecondsToHourMin(tmrCicloSeconds) : '00:00',
      tmrWithinMeta: totalProcessosCount > 0 && tmrCicloSeconds <= safeMetaSec,
      hasBothProcesses,
      lastDescarregamento: entry.lastDescarregamento,
      lastCarregamento: entry.lastCarregamento,
      activeProcess: entry.activeProcess,
      unloadingStatus
    };
  });
}

export interface OperatorExtraTmrRecord {
  operador: string;
  tipo: 'Recarga' | 'Terceiros';
  durationMinutes: number;
  targetMinutes: number;
}

export interface OperatorTmrBreakdown {
  operador: string;
  shortName: string;
  carregamentoCount: number;
  carregamentoTotalNetSeconds: number;
  carregamentoTotalMinutes: number;
  carregamentoTotalFormattedHHMM: string;
  carregamentoAvgSeconds: number;
  carregamentoAvgMinutes: number;
  carregamentoAvgFormattedHHMM: string;
  descarregamentoCount: number;
  descarregamentoTotalNetSeconds: number;
  descarregamentoTotalMinutes: number;
  descarregamentoTotalFormattedHHMM: string;
  descarregamentoAvgSeconds: number;
  descarregamentoAvgMinutes: number;
  descarregamentoAvgFormattedHHMM: string;
  carretaOpsCount: number;
  hasCarretaOps: boolean;
  tmrTotalNetSeconds: number;
  tmrTotalMinutes: number;
  tmrTotalFormattedHHMM: string;
  tmrRealAvgSeconds: number;
  tmrRealAvgMinutes: number;
  tmrRealAvgFormattedHHMM: string;
  tmrCicloSeconds: number;
  tmrCicloMinutes: number;
  tmrCicloFormattedHHMM: string;
  metaMinutes: number;
  desvioMin: number;
  atingiuMeta: boolean;
  recargasCount: number;
  recargasTotalMinutes: number;
  terceirosCount: number;
  terceirosTotalMinutes: number;
  totalOps: number;
  compliantOps: number;
  adherencePct: number;
}

const PT_CONNECTORS = new Set(['DA', 'DE', 'DO', 'DAS', 'DOS', 'E']);

export function formatShortOperatorName(fullName: string): string {
  const clean = (fullName || '').trim().replace(/\s+/g, ' ');
  if (!clean) return 'A DEFINIR';
  const meaningful = clean.split(' ').filter(w => w.length > 0 && !PT_CONNECTORS.has(w.toUpperCase()));
  if (meaningful.length === 0) return clean.slice(0, 16);
  if (meaningful.length === 1) return meaningful[0].slice(0, 16);
  const twoWords = `${meaningful[0]} ${meaningful[1]}`;
  if (twoWords.length <= 16) return twoWords;
  return `${meaningful[0]} ${meaningful[1].charAt(0)}.`.slice(0, 16);
}

export function summarizeTmrByOperator(
  sessions: TmrProductionSession[],
  options?: {
    metaCarretaMin?: number;
    extraOps?: OperatorExtraTmrRecord[];
    normalizeName?: (raw: string) => string;
  }
): OperatorTmrBreakdown[] {
  const safeMetaMin = Math.max(1, Number(options?.metaCarretaMin) || TMR_CARRETA_META_MINUTES);
  const safeMetaSec = safeMetaMin * 60;
  const normalizeFn = options?.normalizeName || ((raw: string) => normalizeOperatorName(raw) || 'A DEFINIR');

  const map = new Map<
    string,
    {
      operador: string;
      carregamentoCount: number;
      carregamentoTotalNetSeconds: number;
      descarregamentoCount: number;
      descarregamentoTotalNetSeconds: number;
      recargasCount: number;
      recargasTotalMinutes: number;
      terceirosCount: number;
      terceirosTotalMinutes: number;
      totalOps: number;
      compliantOps: number;
    }
  >();

  const ensureOp = (rawName: string) => {
    const resolved = (normalizeFn(rawName) || 'A DEFINIR').trim().toUpperCase();
    const key = resolved || 'A DEFINIR';
    if (!map.has(key)) {
      map.set(key, {
        operador: key,
        carregamentoCount: 0,
        carregamentoTotalNetSeconds: 0,
        descarregamentoCount: 0,
        descarregamentoTotalNetSeconds: 0,
        recargasCount: 0,
        recargasTotalMinutes: 0,
        terceirosCount: 0,
        terceirosTotalMinutes: 0,
        totalOps: 0,
        compliantOps: 0
      });
    }
    return map.get(key)!;
  };

  const seenSessionIds = new Set<string>();
  for (const s of sessions || []) {
    if (!isValidAllowedTmrSession(s)) continue;
    const dedupKey = String(s.id || s._docId || `${s.dataISO}_${s.operador}_${s.startMs}_${s.endMs}`);
    if (seenSessionIds.has(dedupKey)) continue;
    seenSessionIds.add(dedupKey);

    const entry = ensureOp(s.operador || '');
    const netSec = Math.max(0, Number(s.netSeconds) || (Number(s.duracaoMin) || 0) * 60);
    const durMin = Math.max(0, Number(s.duracaoMin) || Math.round(netSec / 60));

    if (s.tipoProcesso === 'Descarregamento') {
      entry.descarregamentoCount += 1;
      entry.descarregamentoTotalNetSeconds += netSec;
    } else {
      entry.carregamentoCount += 1;
      entry.carregamentoTotalNetSeconds += netSec;
    }

    entry.totalOps += 1;
    if (netSec > 0 ? netSec <= safeMetaSec : durMin <= safeMetaMin) {
      entry.compliantOps += 1;
    }
  }

  for (const extra of options?.extraOps || []) {
    if (!extra) continue;
    const entry = ensureOp(extra.operador || '');
    const durMin = Math.max(0, Number(extra.durationMinutes) || 0);
    const targetMin = Math.max(1, Number(extra.targetMinutes) || 50);

    if (extra.tipo === 'Recarga') {
      entry.recargasCount += 1;
      entry.recargasTotalMinutes += durMin;
    } else {
      entry.terceirosCount += 1;
      entry.terceirosTotalMinutes += durMin;
    }
    entry.totalOps += 1;
    if (durMin <= targetMin) {
      entry.compliantOps += 1;
    }
  }

  const results: OperatorTmrBreakdown[] = Array.from(map.values()).map(entry => {
    const carregAvgSec =
      entry.carregamentoCount > 0
        ? Math.round(entry.carregamentoTotalNetSeconds / entry.carregamentoCount)
        : 0;
    const descAvgSec =
      entry.descarregamentoCount > 0
        ? Math.round(entry.descarregamentoTotalNetSeconds / entry.descarregamentoCount)
        : 0;
    const carretaOpsCount = entry.carregamentoCount + entry.descarregamentoCount;
    const tmrTotalNetSeconds = entry.carregamentoTotalNetSeconds + entry.descarregamentoTotalNetSeconds;
    const tmrTotalMinutes = Math.round(tmrTotalNetSeconds / 60);
    const tmrRealAvgSeconds = carretaOpsCount > 0 ? Math.round(tmrTotalNetSeconds / carretaOpsCount) : 0;
    const tmrRealAvgMinutes = carretaOpsCount > 0 ? Math.round(tmrRealAvgSeconds / 60) : 0;
    const tmrCicloSeconds = carregAvgSec + descAvgSec;
    const tmrCicloMinutes = carretaOpsCount > 0 ? Math.round(tmrCicloSeconds / 60) : 0;
    const adherencePct = entry.totalOps > 0 ? Math.round((entry.compliantOps / entry.totalOps) * 100) : 100;

    return {
      operador: entry.operador,
      shortName: formatShortOperatorName(entry.operador),
      carregamentoCount: entry.carregamentoCount,
      carregamentoTotalNetSeconds: entry.carregamentoTotalNetSeconds,
      carregamentoTotalMinutes: Math.round(entry.carregamentoTotalNetSeconds / 60),
      carregamentoTotalFormattedHHMM: formatSecondsToHourMin(entry.carregamentoTotalNetSeconds),
      carregamentoAvgSeconds: carregAvgSec,
      carregamentoAvgMinutes: entry.carregamentoCount > 0 ? Math.round(carregAvgSec / 60) : 0,
      carregamentoAvgFormattedHHMM: entry.carregamentoCount > 0 ? formatSecondsToHourMin(carregAvgSec) : '00:00',
      descarregamentoCount: entry.descarregamentoCount,
      descarregamentoTotalNetSeconds: entry.descarregamentoTotalNetSeconds,
      descarregamentoTotalMinutes: Math.round(entry.descarregamentoTotalNetSeconds / 60),
      descarregamentoTotalFormattedHHMM: formatSecondsToHourMin(entry.descarregamentoTotalNetSeconds),
      descarregamentoAvgSeconds: descAvgSec,
      descarregamentoAvgMinutes: entry.descarregamentoCount > 0 ? Math.round(descAvgSec / 60) : 0,
      descarregamentoAvgFormattedHHMM: entry.descarregamentoCount > 0 ? formatSecondsToHourMin(descAvgSec) : '00:00',
      carretaOpsCount,
      hasCarretaOps: carretaOpsCount > 0,
      tmrTotalNetSeconds,
      tmrTotalMinutes,
      tmrTotalFormattedHHMM: formatSecondsToHourMin(tmrTotalNetSeconds),
      tmrRealAvgSeconds,
      tmrRealAvgMinutes,
      tmrRealAvgFormattedHHMM: carretaOpsCount > 0 ? formatSecondsToHourMin(tmrRealAvgSeconds) : '00:00',
      tmrCicloSeconds,
      tmrCicloMinutes,
      tmrCicloFormattedHHMM: carretaOpsCount > 0 ? formatSecondsToHourMin(tmrCicloSeconds) : '00:00',
      metaMinutes: safeMetaMin,
      desvioMin: carretaOpsCount > 0 ? tmrRealAvgMinutes - safeMetaMin : 0,
      atingiuMeta: carretaOpsCount > 0 ? tmrRealAvgSeconds <= safeMetaSec : adherencePct >= 85,
      recargasCount: entry.recargasCount,
      recargasTotalMinutes: entry.recargasTotalMinutes,
      terceirosCount: entry.terceirosCount,
      terceirosTotalMinutes: entry.terceirosTotalMinutes,
      totalOps: entry.totalOps,
      compliantOps: entry.compliantOps,
      adherencePct
    };
  });

  return results.sort((a, b) => {
    if (b.tmrTotalNetSeconds !== a.tmrTotalNetSeconds) {
      return b.tmrTotalNetSeconds - a.tmrTotalNetSeconds;
    }
    return b.totalOps - a.totalOps;
  });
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

function getCustomCarretaPlatesKey(empresaId: string): string {
  return `tmr_custom_carreta_plates_${empresaId || 'demo'}`;
}

function getStickyCarretaPlateKey(empresaId: string, operador: string): string {
  return `tmr_sticky_carreta_${empresaId || 'demo'}_${normalizeOperatorName(operador) || 'OPERADOR'}`;
}

export function loadCustomTmrCarretaPlates(empresaId: string): string[] {
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(getCustomCarretaPlatesKey(empresaId));
    } catch (e) {}
  }
  return [];
}

export function loadTmrCarretaPlates(empresaId: string): string[] {
  loadCustomTmrCarretaPlates(empresaId);
  return [...FIXED_TMR_CARRETA_PLATES];
}

export function addCustomTmrCarretaPlate(empresaId: string, _plate: string): string[] {
  loadCustomTmrCarretaPlates(empresaId);
  return [...FIXED_TMR_CARRETA_PLATES];
}

export function removeCustomTmrCarretaPlate(empresaId: string, _plate: string): string[] {
  loadCustomTmrCarretaPlates(empresaId);
  return [...FIXED_TMR_CARRETA_PLATES];
}

export function loadStickyTmrCarretaPlate(empresaId: string, operador: string): string {
  if (typeof window === 'undefined') return '';
  try {
    const key = getStickyCarretaPlateKey(empresaId, operador);
    const norm = normalizeCarretaPlate(localStorage.getItem(key) || '');
    if (norm && !isFixedTmrCarretaPlate(norm)) {
      localStorage.removeItem(key);
      return '';
    }
    return norm;
  } catch (e) {
    return '';
  }
}

export function saveStickyTmrCarretaPlate(empresaId: string, operador: string, plate: string): string {
  const normRaw = normalizeCarretaPlate(plate);
  const norm = isFixedTmrCarretaPlate(normRaw) ? normRaw : '';
  if (typeof window !== 'undefined') {
    try {
      const key = getStickyCarretaPlateKey(empresaId, operador);
      if (norm) {
        localStorage.setItem(key, norm);
      } else {
        localStorage.removeItem(key);
      }
    } catch (e) {}
    dispatchTmrProductionUpdated({ empresaId: empresaId || 'demo', stickyPlate: norm });
  }
  return norm;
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
        const normPlate = normalizeCarretaPlate(parsed.carreta || '');
        const validPlate = isFixedTmrCarretaPlate(normPlate) ? normPlate : '';
        if (parsed.status !== 'idle' && !validPlate) {
          const reset = createIdleTmrTimerState(empresaId, operador);
          localStorage.setItem(key, JSON.stringify(reset));
          return reset;
        }
        return {
          ...createIdleTmrTimerState(empresaId, operador),
          ...parsed,
          carreta: validPlate,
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
  const normalizedState: ActiveTmrTimerState = {
    ...state,
    carreta: normalizeCarretaPlate(state.carreta || '')
  };
  const key = getActiveTmrTimerKey(companyId, normalizedState.operador);
  const mapKey = getActiveTmrTimersMapKey(companyId);

  try {
    localStorage.setItem(key, JSON.stringify(normalizedState));

    const rawMap = localStorage.getItem(mapKey);
    const map: Record<string, ActiveTmrTimerState> = rawMap ? JSON.parse(rawMap) : {};
    const opKey = normalizeOperatorName(normalizedState.operador) || 'OPERADOR';
    if (normalizedState.status === 'idle') {
      delete map[opKey];
    } else {
      map[opKey] = normalizedState;
    }
    localStorage.setItem(mapKey, JSON.stringify(map));
  } catch (e) {}

  const timerId = getTmrActiveTimerRecordId(companyId, normalizedState.operador);
  if (normalizedState.status === 'idle') {
    pushWifiChannelDelete('tmr_active_timers', timerId, companyId).catch(() => {});
  } else if (isFixedTmrCarretaPlate(normalizedState.carreta)) {
    pushWifiChannelUpsert(
      'tmr_active_timers',
      [{ ...normalizedState, id: timerId, _atualizadoEm: new Date().toISOString() }],
      companyId
    ).catch(() => {});
  }

  dispatchTmrProductionUpdated({ empresaId: companyId, activeState: normalizedState });
}

export function loadAllActiveTmrTimersForCompany(empresaId: string): ActiveTmrTimerState[] {
  if (typeof window === 'undefined') return [];
  const companyId = empresaId || 'demo';
  const aliasId = companyId === 'demo' ? 'emp_dono' : (companyId === 'emp_dono' ? 'demo' : null);
  const companyKeys = aliasId ? [companyId, aliasId] : [companyId];
  const list: ActiveTmrTimerState[] = [];
  const seenOps = new Set<string>();

  for (const cid of companyKeys) {
    try {
      const rawMap = localStorage.getItem(getActiveTmrTimersMapKey(cid));
      if (rawMap) {
        const parsed = JSON.parse(rawMap) as Record<string, ActiveTmrTimerState>;
        Object.values(parsed || {}).forEach(st => {
          if (st && st.status !== 'idle' && isFixedTmrCarretaPlate(st.carreta)) {
            const opNorm = normalizeOperatorName(st.operador);
            if (!seenOps.has(opNorm)) {
              seenOps.add(opNorm);
              list.push({ ...st, carreta: normalizeCarretaPlate(st.carreta) });
            }
          }
        });
      }
    } catch (e) {}

    try {
      const prefix = `tmr_active_timer_${cid}_`;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) {
          const raw = localStorage.getItem(k);
          if (raw) {
            const parsed = JSON.parse(raw) as ActiveTmrTimerState;
            if (parsed && parsed.status !== 'idle' && isFixedTmrCarretaPlate(parsed.carreta)) {
              const opNorm = normalizeOperatorName(parsed.operador);
              if (!seenOps.has(opNorm)) {
                seenOps.add(opNorm);
                list.push({ ...parsed, carreta: normalizeCarretaPlate(parsed.carreta) });
              }
            }
          }
        }
      }
    } catch (e) {}
  }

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
    if (!isValidAllowedTmrSession(s)) return;
    const key = String(s.id || s._docId || `${s.dataISO}_${normalizeOperatorName(s.operador)}_${s.startMs}_${s.endMs}`);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push({
      ...s,
      carreta: normalizeCarretaPlate(s.carreta)
    });
  };
  (primary || []).forEach(pushIfNew);
  (secondary || []).forEach(pushIfNew);
  merged.sort((a, b) => (b.dataISO || '').localeCompare(a.dataISO || '') || (b.startMs || 0) - (a.startMs || 0));
  return merged;
}

const localSessionsL1Cache = new Map<string, { rawSig: string; sessions: TmrProductionSession[] }>();
const inFlightSessionsFetch = new Map<string, Promise<TmrProductionSession[]>>();
const lastSessionsFetchAt = new Map<string, number>();
const purgedRemoteSessionIds = new Set<string>();
const TMR_FETCH_COOLDOWN_MS = 20_000;

function invalidateLocalSessionsCache(companyId?: string) {
  if (!companyId) {
    localSessionsL1Cache.clear();
    return;
  }
  const cid = companyId || 'demo';
  localSessionsL1Cache.delete(cid);
  if (cid === 'demo') localSessionsL1Cache.delete('emp_dono');
  if (cid === 'emp_dono') localSessionsL1Cache.delete('demo');
}

function getSessionsFingerprint(list: TmrProductionSession[]): string {
  if (!list || list.length === 0) return '0';
  const first = list[0];
  const last = list[list.length - 1];
  return `${list.length}:${first?.id || first?._docId || ''}:${first?.endMs || 0}:${last?.id || last?._docId || ''}`;
}

function cleanAuxSessionStores(companyId: string, aliasKey: string | null) {
  if (typeof window === 'undefined') return;
  try {
    if (aliasKey) {
      const aliasStorageKey = getTmrSessionsStorageKey(aliasKey);
      const aliasRaw = readJsonArraySafe<TmrProductionSession>(aliasStorageKey);
      const aliasClean = aliasRaw.filter(isValidAllowedTmrSession);
      if (aliasClean.length !== aliasRaw.length) {
        localStorage.setItem(aliasStorageKey, JSON.stringify(aliasClean));
      }
    }
    const backupRaw = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_GLOBAL_BACKUP_KEY);
    const backupClean = backupRaw.filter(isValidAllowedTmrSession);
    if (backupClean.length !== backupRaw.length) {
      localStorage.setItem(TMR_SESSIONS_GLOBAL_BACKUP_KEY, JSON.stringify(backupClean));
    }
    const pendingRaw = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_PENDING_SYNC_KEY);
    const pendingClean = pendingRaw.filter(isValidAllowedTmrSession);
    if (pendingClean.length !== pendingRaw.length) {
      localStorage.setItem(TMR_SESSIONS_PENDING_SYNC_KEY, JSON.stringify(pendingClean));
    }
  } catch (e) {}
  void companyId;
}

export function loadTmrProductionSessionsLocal(empresaId: string): TmrProductionSession[] {
  if (typeof window === 'undefined') return [];
  const companyId = empresaId || 'demo';
  const primaryKey = getTmrSessionsStorageKey(companyId);
  const primaryRaw = (() => {
    try {
      return localStorage.getItem(primaryKey) || '';
    } catch {
      return '';
    }
  })();

  const cached = localSessionsL1Cache.get(companyId);
  if (cached && cached.rawSig === primaryRaw && primaryRaw.length > 0) {
    return cached.sessions;
  }

  const primary = readJsonArraySafe<TmrProductionSession>(primaryKey);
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

  const hadInvalidPrimary = primary.some(s => !isValidAllowedTmrSession(s));
  if (hadInvalidPrimary || merged.length !== primary.length) {
    cleanAuxSessionStores(companyId, aliasKey);
    persistSessionsLocally(companyId, merged);
  } else if (primaryRaw.length > 0) {
    localSessionsL1Cache.set(companyId, { rawSig: primaryRaw, sessions: merged });
  }

  return merged;
}

function persistSessionsLocally(companyId: string, sessions: TmrProductionSession[]): boolean {
  if (typeof window === 'undefined') return false;
  const primaryKey = getTmrSessionsStorageKey(companyId);
  let changed = false;

  try {
    const prevRaw = localStorage.getItem(primaryKey);
    const nextJson = JSON.stringify(sessions);
    if (prevRaw !== nextJson) {
      localStorage.setItem(primaryKey, nextJson);
      changed = true;
    }
    localSessionsL1Cache.set(companyId, { rawSig: nextJson, sessions });
  } catch (e) {}

  if (changed) {
    try {
      const existingGlobal = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_GLOBAL_BACKUP_KEY)
        .filter(s => !isEquivalentCompanyId(s.empresaId, companyId) && isValidAllowedTmrSession(s));
      const mergedGlobal = mergeTmrSessionsDedup(sessions, existingGlobal);
      const nextGlobalJson = JSON.stringify(mergedGlobal);
      if (localStorage.getItem(TMR_SESSIONS_GLOBAL_BACKUP_KEY) !== nextGlobalJson) {
        localStorage.setItem(TMR_SESSIONS_GLOBAL_BACKUP_KEY, nextGlobalJson);
      }
    } catch (e) {}
  }

  return changed;
}

function enqueuePendingSessionSync(session: TmrProductionSession): void {
  if (typeof window === 'undefined') return;
  try {
    const pending = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_PENDING_SYNC_KEY);
    const updated = mergeTmrSessionsDedup([session], pending);
    localStorage.setItem(TMR_SESSIONS_PENDING_SYNC_KEY, JSON.stringify(updated));
  } catch (e) {}
}

function removePendingSessionsSync(sessionIds: string[]): void {
  if (typeof window === 'undefined' || sessionIds.length === 0) return;
  try {
    const idSet = new Set(sessionIds.map(String));
    const pending = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_PENDING_SYNC_KEY);
    const filtered = pending.filter(s => !idSet.has(String(s.id || s._docId)));
    localStorage.setItem(TMR_SESSIONS_PENDING_SYNC_KEY, JSON.stringify(filtered));
  } catch (e) {}
}

async function flushPendingTmrSessions(companyId: string): Promise<void> {
  if (typeof window === 'undefined') return;
  const allPending = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_PENDING_SYNC_KEY);
  const validPendingAll = allPending.filter(isValidAllowedTmrSession);
  if (validPendingAll.length !== allPending.length) {
    try {
      localStorage.setItem(TMR_SESSIONS_PENDING_SYNC_KEY, JSON.stringify(validPendingAll));
    } catch (_) {}
  }
  const pending = validPendingAll.filter(s => isEquivalentCompanyId(s.empresaId, companyId));
  if (pending.length === 0) return;

  try {
    const { TmrProductionSessionsRepository } = await import('../db');
    if (pending.length === 1) {
      await TmrProductionSessionsRepository.create(pending[0], companyId, pending[0].id);
      removePendingSessionsSync([String(pending[0].id || pending[0]._docId || '')]);
    } else if (typeof (TmrProductionSessionsRepository as any).batchUpsert === 'function') {
      await (TmrProductionSessionsRepository as any).batchUpsert(pending, companyId);
      removePendingSessionsSync(pending.map(p => String(p.id || p._docId || '')));
    } else {
      for (const p of pending) {
        await TmrProductionSessionsRepository.create(p, companyId, p.id);
        removePendingSessionsSync([String(p.id || p._docId || '')]);
      }
    }
  } catch (_) {}
}

async function purgeDisallowedRemoteSessions(
  companyId: string,
  remoteSessions: TmrProductionSession[]
): Promise<void> {
  if (!remoteSessions || remoteSessions.length === 0) return;
  const disallowed = remoteSessions.filter(s => !isValidAllowedTmrSession(s));
  if (disallowed.length === 0) return;

  const toDelete = disallowed.filter(s => {
    const docId = String(s?._docId || s?.id || '').trim();
    if (!docId || purgedRemoteSessionIds.has(`${companyId}:${docId}`)) return false;
    purgedRemoteSessionIds.add(`${companyId}:${docId}`);
    return true;
  });

  if (toDelete.length === 0) return;

  try {
    const { saveJsonTable } = await import('./hybridJsonDatabase');
    await saveJsonTable(
      companyId,
      'tmr_production_sessions',
      remoteSessions.filter(isValidAllowedTmrSession)
    );
  } catch (_) {}

  try {
    const { TmrProductionSessionsRepository } = await import('../db');
    for (const s of toDelete) {
      const docId = String(s._docId || s.id);
      await TmrProductionSessionsRepository.delete(docId, companyId).catch(() => {});
    }
  } catch (_) {}
}

export async function saveTmrProductionSession(
  session: TmrProductionSession
): Promise<TmrProductionSession[]> {
  const companyId = session.empresaId || 'demo';
  const normalizedSession: TmrProductionSession = {
    ...session,
    carreta: normalizeCarretaPlate(session.carreta)
  };
  if (!isValidAllowedTmrSession(normalizedSession)) {
    console.warn(`[TmrProduction] Sessão rejeitada: apenas as ${FIXED_TMR_CARRETA_PLATES.length} carretas oficiais são permitidas.`, session.carreta);
    return loadTmrProductionSessionsLocal(companyId);
  }

  invalidateLocalSessionsCache(companyId);
  lastSessionsFetchAt.delete(companyId);

  const existing = loadTmrProductionSessionsLocal(companyId);
  const updated = mergeTmrSessionsDedup([normalizedSession], existing);

  persistSessionsLocally(companyId, updated);
  enqueuePendingSessionSync(normalizedSession);
  pushWifiChannelUpsert('tmr_production', [normalizedSession], companyId).catch(() => {});
  dispatchTmrProductionUpdated({ empresaId: companyId, session: normalizedSession });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('tmr_demands_updated'));
  }

  try {
    const { TmrProductionSessionsRepository } = await import('../db');
    await TmrProductionSessionsRepository.create(normalizedSession, companyId, normalizedSession.id);
    removePendingSessionsSync([String(normalizedSession.id)]);
  } catch (e) {
    console.warn('[TmrProduction] Erro ao salvar sessão no repositório (mantida em fila de sincronização):', e);
  }

  return updated;
}

export async function fetchTmrProductionSessionsSynced(
  empresaId: string,
  options?: { force?: boolean }
): Promise<TmrProductionSession[]> {
  const companyId = empresaId || 'demo';
  const local = loadTmrProductionSessionsLocal(companyId);

  const now = Date.now();
  const lastAt = lastSessionsFetchAt.get(companyId) || 0;
  if (!options?.force && now - lastAt < TMR_FETCH_COOLDOWN_MS && local.length > 0) {
    return local;
  }

  const existingInFlight = inFlightSessionsFetch.get(companyId);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runFetch = (async () => {
    try {
      const currentLocalBefore = loadTmrProductionSessionsLocal(companyId);
      const [wifiResult] = await Promise.all([
        syncWifiChannelBidirectional('tmr_production', companyId, currentLocalBefore).catch(
          () => ({ items: currentLocalBefore, deletedIds: [] as string[] })
        ),
        syncActiveTmrTimersFromServer(companyId).catch(() => {})
      ]);
      let merged = mergeTmrSessionsDedup(wifiResult.items || [], currentLocalBefore);

      try {
        const { TmrProductionSessionsRepository } = await import('../db');
        await flushPendingTmrSessions(companyId);

        const remote = await TmrProductionSessionsRepository.getAll(companyId, {
          forceServer: options?.force
        });
        void purgeDisallowedRemoteSessions(companyId, remote || []);
        merged = mergeTmrSessionsDedup(remote || [], merged);

        // Se o repositório trouxe registros ausentes no servidor Wi-Fi, unificar lá também
        const wifiIds = new Set((wifiResult.items || []).map((x: any) => String(x?.id || x?._docId || '')));
        const missingOnWifi = merged.filter(s => !wifiIds.has(String(s.id || s._docId || '')));
        if (missingOnWifi.length > 0) {
          pushWifiChannelUpsert('tmr_production', missingOnWifi, companyId).catch(() => {});
        }
      } catch (_) {}

      lastSessionsFetchAt.set(companyId, Date.now());
      const changed = persistSessionsLocally(companyId, merged);
      if (changed) {
        dispatchTmrProductionUpdated({ empresaId: companyId });
      }
      return merged;
    } catch (e) {
      return local;
    } finally {
      inFlightSessionsFetch.delete(companyId);
    }
  })();

  inFlightSessionsFetch.set(companyId, runFetch);
  return runFetch;
}

/**
 * Inscreve em tempo real via ponte Wi-Fi/SSE + listener pool do DatabaseRouter (0 leituras quando sem cota)
 * preservando fila offline e sessões locais pendentes.
 */
export function subscribeTmrProductionSessions(
  empresaId: string,
  onUpdate: (sessions: TmrProductionSession[]) => void
): () => void {
  const companyId = empresaId || 'demo';
  let disposed = false;
  let unsubRemote: (() => void) | null = null;
  let lastEmittedSig = '';

  const emitIfChanged = (list: TmrProductionSession[]) => {
    if (disposed) return;
    const sig = getSessionsFingerprint(list);
    if (sig !== lastEmittedSig) {
      lastEmittedSig = sig;
      onUpdate(list);
    }
  };

  const initialLocal = loadTmrProductionSessionsLocal(companyId);
  emitIfChanged(initialLocal);

  const handleLocalOrWifiUpdate = () => {
    if (disposed) return;
    emitIfChanged(loadTmrProductionSessionsLocal(companyId));
  };

  if (typeof window !== 'undefined') {
    window.addEventListener(TMR_PRODUCTION_UPDATED_EVENT, handleLocalOrWifiUpdate);
    window.addEventListener('storage', handleLocalOrWifiUpdate);
  }

  // Sincronização imediata via servidor Wi-Fi (independente do Firestore)
  fetchTmrProductionSessionsSynced(companyId, { force: true })
    .then(synced => emitIfChanged(synced))
    .catch(() => {});

  import('../db')
    .then(async ({ TmrProductionSessionsRepository }) => {
      if (disposed) return;
      await flushPendingTmrSessions(companyId);

      if (typeof TmrProductionSessionsRepository.subscribe === 'function') {
        unsubRemote = TmrProductionSessionsRepository.subscribe(companyId, (remote) => {
          if (disposed) return;
          void purgeDisallowedRemoteSessions(companyId, remote || []);
          const currentLocal = loadTmrProductionSessionsLocal(companyId);
          const merged = mergeTmrSessionsDedup(remote || [], currentLocal);
          lastSessionsFetchAt.set(companyId, Date.now());
          persistSessionsLocally(companyId, merged);
          emitIfChanged(merged);
        });
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener(TMR_PRODUCTION_UPDATED_EVENT, handleLocalOrWifiUpdate);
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

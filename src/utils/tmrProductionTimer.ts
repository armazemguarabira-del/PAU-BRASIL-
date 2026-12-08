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

// Placas fixas padrão para movimentação de carretas no TMR Produtividade
export const FIXED_TMR_CARRETA_PLATES = ['RLT5J54', 'RLT5J44', 'RLU5F39'] as const;

export function normalizeCarretaPlate(plate: string): string {
  return (plate || '').trim().toUpperCase().replace(/\s+/g, '');
}

export function isFixedTmrCarretaPlate(plate: string): boolean {
  const norm = normalizeCarretaPlate(plate);
  return (FIXED_TMR_CARRETA_PLATES as readonly string[]).includes(norm);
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
  if (!carreta) {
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
    if (!norm || plateSet.has(norm)) return;
    plateSet.add(norm);
    orderedPlates.push(norm);
  };

  (knownPlates || []).forEach(registerPlate);

  const extraPlates: string[] = [];
  const seenExtra = new Set<string>();
  const registerExtra = (rawPlate: string) => {
    const norm = normalizeCarretaPlate(rawPlate);
    if (!norm || plateSet.has(norm) || seenExtra.has(norm)) return;
    seenExtra.add(norm);
    extraPlates.push(norm);
  };

  const dedupSessions: TmrProductionSession[] = [];
  const seenSessionIds = new Set<string>();
  for (const s of sessions || []) {
    if (!s || !s.carreta) continue;
    const dedupKey = String(s.id || s._docId || `${s.dataISO}_${s.operador}_${s.startMs}_${s.endMs}`);
    if (seenSessionIds.has(dedupKey)) continue;
    seenSessionIds.add(dedupKey);
    dedupSessions.push(s);
    registerExtra(s.carreta);
  }

  for (const st of activeTimers || []) {
    if (!st || st.status === 'idle' || !st.carreta) continue;
    registerExtra(st.carreta);
  }

  extraPlates.sort((a, b) => a.localeCompare(b));
  const allPlates = [...orderedPlates, ...extraPlates];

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
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(getCustomCarretaPlatesKey(empresaId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>(FIXED_TMR_CARRETA_PLATES);
    const custom: string[] = [];
    for (const item of parsed) {
      const norm = normalizeCarretaPlate(String(item || ''));
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        custom.push(norm);
      }
    }
    return custom;
  } catch (e) {
    return [];
  }
}

export function loadTmrCarretaPlates(empresaId: string): string[] {
  return [...FIXED_TMR_CARRETA_PLATES, ...loadCustomTmrCarretaPlates(empresaId)];
}

export function addCustomTmrCarretaPlate(empresaId: string, plate: string): string[] {
  const norm = normalizeCarretaPlate(plate);
  const currentCustom = loadCustomTmrCarretaPlates(empresaId);
  if (!norm || isFixedTmrCarretaPlate(norm) || currentCustom.includes(norm)) {
    return [...FIXED_TMR_CARRETA_PLATES, ...currentCustom];
  }
  const nextCustom = [...currentCustom, norm];
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(getCustomCarretaPlatesKey(empresaId), JSON.stringify(nextCustom));
    } catch (e) {}
    dispatchTmrProductionUpdated({ empresaId: empresaId || 'demo', plateAdded: norm });
  }
  return [...FIXED_TMR_CARRETA_PLATES, ...nextCustom];
}

export function removeCustomTmrCarretaPlate(empresaId: string, plate: string): string[] {
  const norm = normalizeCarretaPlate(plate);
  const nextCustom = loadCustomTmrCarretaPlates(empresaId).filter(p => p !== norm);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(getCustomCarretaPlatesKey(empresaId), JSON.stringify(nextCustom));
    } catch (e) {}
    dispatchTmrProductionUpdated({ empresaId: empresaId || 'demo', plateRemoved: norm });
  }
  return [...FIXED_TMR_CARRETA_PLATES, ...nextCustom];
}

export function loadStickyTmrCarretaPlate(empresaId: string, operador: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return normalizeCarretaPlate(localStorage.getItem(getStickyCarretaPlateKey(empresaId, operador)) || '');
  } catch (e) {
    return '';
  }
}

export function saveStickyTmrCarretaPlate(empresaId: string, operador: string, plate: string): string {
  const norm = normalizeCarretaPlate(plate);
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

const localSessionsL1Cache = new Map<string, { rawSig: string; sessions: TmrProductionSession[] }>();
const inFlightSessionsFetch = new Map<string, Promise<TmrProductionSession[]>>();
const lastSessionsFetchAt = new Map<string, number>();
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

  if (merged.length > primary.length) {
    try {
      const json = JSON.stringify(merged);
      localStorage.setItem(primaryKey, json);
      localSessionsL1Cache.set(companyId, { rawSig: json, sessions: merged });
      return merged;
    } catch (e) {}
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
      const existingGlobal = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_GLOBAL_BACKUP_KEY);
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
  const pending = readJsonArraySafe<TmrProductionSession>(TMR_SESSIONS_PENDING_SYNC_KEY)
    .filter(s => isEquivalentCompanyId(s.empresaId, companyId));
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

export async function saveTmrProductionSession(
  session: TmrProductionSession
): Promise<TmrProductionSession[]> {
  const companyId = session.empresaId || 'demo';
  invalidateLocalSessionsCache(companyId);
  lastSessionsFetchAt.delete(companyId);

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
    removePendingSessionsSync([String(session.id)]);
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
      const { TmrProductionSessionsRepository } = await import('../db');
      await flushPendingTmrSessions(companyId);

      const remote = await TmrProductionSessionsRepository.getAll(companyId, {
        forceServer: options?.force
      });
      const currentLocal = loadTmrProductionSessionsLocal(companyId);
      const merged = mergeTmrSessionsDedup(remote || [], currentLocal);
      lastSessionsFetchAt.set(companyId, Date.now());
      if (merged.length > 0) {
        persistSessionsLocally(companyId, merged);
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
 * Inscreve em tempo real via listener pool do DatabaseRouter (0 leituras redundantes)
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

  import('../db')
    .then(async ({ TmrProductionSessionsRepository }) => {
      if (disposed) return;
      await flushPendingTmrSessions(companyId);

      if (typeof TmrProductionSessionsRepository.subscribe === 'function') {
        unsubRemote = TmrProductionSessionsRepository.subscribe(companyId, (remote) => {
          if (disposed) return;
          const currentLocal = loadTmrProductionSessionsLocal(companyId);
          const merged = mergeTmrSessionsDedup(remote || [], currentLocal);
          lastSessionsFetchAt.set(companyId, Date.now());
          if (merged.length > 0) {
            persistSessionsLocally(companyId, merged);
          }
          emitIfChanged(merged);
        });
      } else {
        const synced = await fetchTmrProductionSessionsSynced(companyId);
        emitIfChanged(synced);
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    if (unsubRemote) {
      try {
        unsubRemote();
      } catch (_) {}
      unsubRemote = null;
    }
  };
}

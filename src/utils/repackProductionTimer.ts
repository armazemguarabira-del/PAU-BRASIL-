import {
  ActiveRepackTimerState,
  RepackPauseInterval,
  RepackProductionSession,
  RepackRow,
  RepackTimerStatus
} from '../types';

export type { ActiveRepackTimerState, RepackPauseInterval, RepackProductionSession, RepackTimerStatus };

export interface DailyConsolidatedProduction {
  dataISO: string;
  totalNetSeconds: number;
  totalPausedSeconds: number;
  sessionsCount: number;
  earliestStartTimeStr: string;
  latestEndTimeStr: string;
  hasActiveSession: boolean;
  activeStatus?: 'running' | 'paused';
  sessions: RepackProductionSession[];
}

export const REPACK_DEFAULT_META_SKU_HORA = 20;

export interface DailyRepackGoalEvaluation {
  metaSkuHora: number;
  totalCaixas: number;
  netSeconds: number;
  ritmoRealSkuHora: number;
  atingiuMeta: boolean;
  faltamSkusHora: number;
}

export function evaluateDailyRepackGoal(
  totalCaixas: number,
  netSeconds: number,
  metaSkuHora: number = REPACK_DEFAULT_META_SKU_HORA
): DailyRepackGoalEvaluation {
  const safeCaixas = Math.max(0, Number(totalCaixas) || 0);
  const safeSec = Math.max(0, Number(netSeconds) || 0);
  const safeMeta = Math.max(1, Number(metaSkuHora) || REPACK_DEFAULT_META_SKU_HORA);
  const netHours = safeSec / 3600;
  const ritmoRealSkuHora = netHours > 0 ? Math.round((safeCaixas / netHours) * 10) / 10 : 0;
  const atingiuMeta = safeCaixas > 0 && netHours > 0 && ritmoRealSkuHora >= safeMeta;
  const faltamSkusHora = atingiuMeta
    ? 0
    : Math.round(Math.max(0, safeMeta - ritmoRealSkuHora) * 10) / 10;

  return {
    metaSkuHora: safeMeta,
    totalCaixas: safeCaixas,
    netSeconds: safeSec,
    ritmoRealSkuHora,
    atingiuMeta,
    faltamSkusHora
  };
}

export interface DailyRepackSummary {
  dataISO: string;
  dataBR: string;
  diaSemana: string;
  horarioInicio: string;
  horarioTermino: string;
  horasGrossSpan: number;
  horasDescontoIntervalo: number;
  horasRealizadasNet: number;
  totalNetSeconds: number;
  totalPausedSeconds: number;
  sessionsCount: number;
  usingProductionTimer: boolean;
  hasActiveSession: boolean;
  activeStatus?: 'running' | 'paused';
  qtdSkuRepecados: number;
  qtdLotes: number;
  totalCaixas: number;
  mediaPorHora: number;
  bateuMeta: boolean;
  motivosNaoBater: string[];
}

// ---------------------------------------------------------------------------
// Formatting & Local Date Helpers
// ---------------------------------------------------------------------------

export function getLocalDateISO(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalDateBR(date: Date = new Date()): string {
  const d = String(date.getDate()).padStart(2, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const y = date.getFullYear();
  return `${d}/${m}/${y}`;
}

export function formatClockTime(date: Date = new Date()): string {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export function formatSecondsToClock(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map(v => String(v).padStart(2, '0')).join(':');
}

export function normalizeOperatorName(name?: string): string {
  return String(name || '')
    .split('(')[0]
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function matchesOperadorFilter(sessionOperador?: string, filterOperador?: string): boolean {
  if (!filterOperador || filterOperador === 'todos') return true;
  const sNorm = normalizeOperatorName(sessionOperador);
  const fNorm = normalizeOperatorName(filterOperador);
  if (!fNorm) return true;
  if (!sNorm) return false;
  if (sNorm === fNorm || sNorm.includes(fNorm) || fNorm.includes(sNorm)) return true;
  const sAlias = sNorm.replace(/\bROMILDO\b/g, 'RONILDO');
  const fAlias = fNorm.replace(/\bROMILDO\b/g, 'RONILDO');
  return sAlias === fAlias || sAlias.includes(fAlias) || fAlias.includes(sAlias);
}

// ---------------------------------------------------------------------------
// Deterministic Production Timer State Machine
// ---------------------------------------------------------------------------

export function createIdleTimerState(
  empresaId: string,
  operador: string,
  nowMs: number = Date.now()
): ActiveRepackTimerState {
  return {
    empresaId: empresaId || 'demo',
    operador: operador || 'Operador',
    dataISO: getLocalDateISO(new Date(nowMs)),
    status: 'idle',
    sessionStartMs: null,
    sessionStartTimeStr: '',
    accumulatedPausedMs: 0,
    pauseStartMs: null,
    pauseStartTimeStr: '',
    pauses: [],
    updatedAtMs: nowMs
  };
}

export function sanitizeActiveTimerState(
  raw: Partial<ActiveRepackTimerState> | null | undefined,
  empresaId: string,
  operador: string
): ActiveRepackTimerState {
  const cleanCompany = (empresaId || raw?.empresaId || 'demo').trim() || 'demo';
  const cleanOp = (operador || raw?.operador || 'Operador').trim() || 'Operador';
  const base = createIdleTimerState(cleanCompany, cleanOp);

  if (!raw || typeof raw !== 'object') return base;
  const status = raw.status;
  if (status !== 'running' && status !== 'paused') {
    return base;
  }

  const startMs = Number(raw.sessionStartMs);
  if (!Number.isFinite(startMs) || startMs <= 0) {
    return base;
  }

  const pauses = Array.isArray(raw.pauses)
    ? raw.pauses.filter(p => p && Number.isFinite(Number(p.startMs)))
    : [];
  const accumulatedPausedMs = Math.max(0, Number(raw.accumulatedPausedMs) || 0);
  const startDt = new Date(startMs);
  const dataISO = raw.dataISO || getLocalDateISO(startDt);
  const sessionStartTimeStr = raw.sessionStartTimeStr || formatClockTime(startDt);
  const updatedAtMs = Number(raw.updatedAtMs) || Date.now();

  if (status === 'paused') {
    const pauseMs = Number(raw.pauseStartMs);
    if (!Number.isFinite(pauseMs) || pauseMs <= 0) {
      const lastOpenPause = pauses.length > 0 && pauses[pauses.length - 1].endMs === undefined
        ? Number(pauses[pauses.length - 1].startMs)
        : NaN;
      if (Number.isFinite(lastOpenPause) && lastOpenPause > 0) {
        return {
          ...base,
          dataISO,
          status: 'paused',
          sessionStartMs: startMs,
          sessionStartTimeStr,
          accumulatedPausedMs,
          pauseStartMs: lastOpenPause,
          pauseStartTimeStr: raw.pauseStartTimeStr || formatClockTime(new Date(lastOpenPause)),
          pauses,
          updatedAtMs
        };
      }
      return {
        ...base,
        dataISO,
        status: 'running',
        sessionStartMs: startMs,
        sessionStartTimeStr,
        accumulatedPausedMs,
        pauseStartMs: null,
        pauseStartTimeStr: '',
        pauses,
        updatedAtMs
      };
    }
    return {
      ...base,
      dataISO,
      status: 'paused',
      sessionStartMs: startMs,
      sessionStartTimeStr,
      accumulatedPausedMs,
      pauseStartMs: Math.max(startMs, pauseMs),
      pauseStartTimeStr: raw.pauseStartTimeStr || formatClockTime(new Date(Math.max(startMs, pauseMs))),
      pauses,
      updatedAtMs
    };
  }

  return {
    ...base,
    dataISO,
    status: 'running',
    sessionStartMs: startMs,
    sessionStartTimeStr,
    accumulatedPausedMs,
    pauseStartMs: null,
    pauseStartTimeStr: '',
    pauses,
    updatedAtMs
  };
}

export function startRepackProduction(
  state: ActiveRepackTimerState,
  nowMs: number = Date.now()
): ActiveRepackTimerState {
  const sanitized = sanitizeActiveTimerState(state, state.empresaId, state.operador);
  if (sanitized.status !== 'idle' && sanitized.sessionStartMs !== null) {
    return { ...sanitized, updatedAtMs: nowMs };
  }
  const dt = new Date(nowMs);
  return {
    empresaId: sanitized.empresaId || 'demo',
    operador: sanitized.operador || 'Operador',
    dataISO: getLocalDateISO(dt),
    status: 'running',
    sessionStartMs: nowMs,
    sessionStartTimeStr: formatClockTime(dt),
    accumulatedPausedMs: 0,
    pauseStartMs: null,
    pauseStartTimeStr: '',
    pauses: [],
    updatedAtMs: nowMs
  };
}

export function pauseRepackProduction(
  state: ActiveRepackTimerState,
  nowMs: number = Date.now()
): ActiveRepackTimerState {
  const sanitized = sanitizeActiveTimerState(state, state.empresaId, state.operador);
  if (sanitized.status !== 'running' || sanitized.sessionStartMs === null) {
    return { ...sanitized, updatedAtMs: nowMs };
  }
  const effectiveNow = Math.max(nowMs, sanitized.sessionStartMs);
  const startTimeStr = formatClockTime(new Date(effectiveNow));
  const nextPauses: RepackPauseInterval[] = [
    ...(sanitized.pauses || []),
    { startMs: effectiveNow, startTimeStr }
  ];
  return {
    ...sanitized,
    status: 'paused',
    pauseStartMs: effectiveNow,
    pauseStartTimeStr: startTimeStr,
    pauses: nextPauses,
    updatedAtMs: nowMs
  };
}

export function resumeRepackProduction(
  state: ActiveRepackTimerState,
  nowMs: number = Date.now()
): ActiveRepackTimerState {
  const sanitized = sanitizeActiveTimerState(state, state.empresaId, state.operador);
  if (sanitized.status !== 'paused' || sanitized.pauseStartMs === null) {
    return { ...sanitized, updatedAtMs: nowMs };
  }
  const effectiveNow = Math.max(nowMs, sanitized.pauseStartMs);
  const pauseDeltaMs = Math.max(0, effectiveNow - sanitized.pauseStartMs);
  const endTimeStr = formatClockTime(new Date(effectiveNow));
  const nextPauses = [...(sanitized.pauses || [])];
  if (nextPauses.length > 0 && nextPauses[nextPauses.length - 1].endMs === undefined) {
    nextPauses[nextPauses.length - 1] = {
      ...nextPauses[nextPauses.length - 1],
      endMs: effectiveNow,
      endTimeStr
    };
  }
  return {
    ...sanitized,
    status: 'running',
    accumulatedPausedMs: (sanitized.accumulatedPausedMs || 0) + pauseDeltaMs,
    pauseStartMs: null,
    pauseStartTimeStr: '',
    pauses: nextPauses,
    updatedAtMs: nowMs
  };
}

export function getCurrentSessionPausedSeconds(
  state: ActiveRepackTimerState,
  nowMs: number = Date.now()
): number {
  if (state.status === 'idle' || state.sessionStartMs === null) return 0;
  const ongoingPauseMs =
    state.status === 'paused' && state.pauseStartMs !== null
      ? Math.max(0, nowMs - state.pauseStartMs)
      : 0;
  return Math.floor(Math.max(0, (state.accumulatedPausedMs || 0) + ongoingPauseMs) / 1000);
}

export function getCurrentSessionElapsedSeconds(
  state: ActiveRepackTimerState,
  nowMs: number = Date.now()
): number {
  if (state.status === 'idle' || state.sessionStartMs === null) return 0;
  // When paused, the active endpoint freezes at pauseStartMs so elapsed stops cleanly
  const effectiveEndMs =
    state.status === 'paused' && state.pauseStartMs !== null
      ? Math.max(state.sessionStartMs, state.pauseStartMs)
      : Math.max(state.sessionStartMs, nowMs);
  const activeMs = Math.max(0, effectiveEndMs - state.sessionStartMs - (state.accumulatedPausedMs || 0));
  return Math.floor(activeMs / 1000);
}

export function finishRepackProduction(
  state: ActiveRepackTimerState,
  nowMs: number = Date.now()
): { session: RepackProductionSession | null; nextState: ActiveRepackTimerState } {
  if (state.status === 'idle' || state.sessionStartMs === null) {
    return {
      session: null,
      nextState: createIdleTimerState(state.empresaId, state.operador, nowMs)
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

  const sessionDate = new Date(state.sessionStartMs);
  const dataISO = state.dataISO || getLocalDateISO(sessionDate);
  const dataBR = getLocalDateBR(sessionDate);
  const sessionId = `rpk_prod_${effectiveEndMs}_${Math.random().toString(36).substring(2, 7)}`;

  const session: RepackProductionSession = {
    id: sessionId,
    _docId: sessionId,
    empresaId: state.empresaId || 'demo',
    operador: state.operador || 'Operador',
    dataISO,
    dataBR,
    startMs: state.sessionStartMs,
    startTimeStr: state.sessionStartTimeStr || formatClockTime(sessionDate),
    endMs: effectiveEndMs,
    endTimeStr,
    pausedTotalMs: clampedPausedMs,
    netSeconds,
    pauses: finalPauses,
    status: 'finalizada',
    criadoEm: new Date(effectiveEndMs).toISOString()
  };

  return {
    session,
    nextState: createIdleTimerState(state.empresaId, state.operador, effectiveEndMs)
  };
}

// ---------------------------------------------------------------------------
// Daily Consolidation & Dashboard Accuracy Calculation
// ---------------------------------------------------------------------------

export function consolidateProductionByDay(
  sessions: RepackProductionSession[],
  options?: {
    activeStates?: ActiveRepackTimerState[];
    nowMs?: number;
    filterOperador?: string;
  }
): Record<string, DailyConsolidatedProduction> {
  const nowMs = options?.nowMs ?? Date.now();
  const filterOperador = options?.filterOperador;
  const result: Record<string, DailyConsolidatedProduction> = {};

  const ensureDay = (dataISO: string): DailyConsolidatedProduction => {
    if (!result[dataISO]) {
      result[dataISO] = {
        dataISO,
        totalNetSeconds: 0,
        totalPausedSeconds: 0,
        sessionsCount: 0,
        earliestStartTimeStr: '',
        latestEndTimeStr: '',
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

    if (s.startTimeStr && (!entry.earliestStartTimeStr || s.startTimeStr < entry.earliestStartTimeStr)) {
      entry.earliestStartTimeStr = s.startTimeStr;
    }
    if (s.endTimeStr && (!entry.latestEndTimeStr || s.endTimeStr > entry.latestEndTimeStr)) {
      entry.latestEndTimeStr = s.endTimeStr;
    }
  }

  for (const active of options?.activeStates || []) {
    if (!active || active.status === 'idle' || active.sessionStartMs === null) continue;
    if (!matchesOperadorFilter(active.operador, filterOperador)) continue;

    const dataISO = active.dataISO || getLocalDateISO(new Date(active.sessionStartMs));
    const entry = ensureDay(dataISO);
    const liveNetSec = getCurrentSessionElapsedSeconds(active, nowMs);
    const livePausedSec = getCurrentSessionPausedSeconds(active, nowMs);

    entry.totalNetSeconds += liveNetSec;
    entry.totalPausedSeconds += livePausedSec;
    entry.sessionsCount += 1;
    entry.hasActiveSession = true;
    entry.activeStatus = active.status === 'paused' ? 'paused' : 'running';

    if (
      active.sessionStartTimeStr &&
      (!entry.earliestStartTimeStr || active.sessionStartTimeStr < entry.earliestStartTimeStr)
    ) {
      entry.earliestStartTimeStr = active.sessionStartTimeStr;
    }

    const activeLabel = active.status === 'paused' ? 'Pausado' : 'Em andamento';
    if (!entry.latestEndTimeStr) {
      entry.latestEndTimeStr = activeLabel;
    } else {
      entry.latestEndTimeStr = activeLabel;
    }
  }

  return result;
}

/**
 * Legacy fallback when no production timer sessions were recorded on a date:
 * discounts 12:00-14:00 break window between earliest and latest timestamps.
 */
export function calculateNetWorkedHours(startTimeStr: string, endTimeStr: string): number {
  if (!startTimeStr || !endTimeStr) return 0;

  const parseMinutes = (timeStr: string): number => {
    const parts = timeStr.trim().split(':').map(Number);
    if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1])) return 0;
    return parts[0] * 60 + parts[1];
  };

  const startMin = parseMinutes(startTimeStr);
  const endMin = parseMinutes(endTimeStr);
  if (endMin <= startMin) return 0;

  const breakStartMin = 12 * 60;
  const breakEndMin = 14 * 60;
  const overlapStart = Math.max(startMin, breakStartMin);
  const overlapEnd = Math.min(endMin, breakEndMin);
  const breakOverlapMinutes = Math.max(0, overlapEnd - overlapStart);

  const grossMinutes = endMin - startMin;
  const netMinutes = grossMinutes - breakOverlapMinutes;
  return Math.max(0, netMinutes / 60);
}

/**
 * Computes daily Repack summaries prioritizing consolidated production timer hours
 * (which strictly count active production across multiple sessions and exclude pauses),
 * falling back gracefully to legacy start-to-end calculation for older dates without timer records.
 */
export function computeDailyRepackMetrics(
  repackRows: RepackRow[],
  consolidatedByDay: Record<string, DailyConsolidatedProduction>,
  metaCxHora: number = 20
): DailyRepackSummary[] {
  const map: Record<string, RepackRow[]> = {};

  (repackRows || []).forEach(row => {
    let key = row.dataISO;
    if (!key && row.data) {
      const parts = row.data.split('/');
      if (parts.length === 3) {
        key = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
      }
    }
    if (!key) key = getLocalDateISO();
    if (!map[key]) map[key] = [];
    map[key].push(row);
  });

  // Include any days that have production timer sessions even before the first batch is saved
  Object.keys(consolidatedByDay || {}).forEach(dateISO => {
    const c = consolidatedByDay[dateISO];
    if (c && (c.totalNetSeconds > 0 || c.hasActiveSession || c.sessionsCount > 0)) {
      if (!map[dateISO]) map[dateISO] = [];
    }
  });

  const dateKeys = Object.keys(map).sort((a, b) => b.localeCompare(a));
  const daysWeekPt = [
    'Domingo',
    'Segunda-feira',
    'Terça-feira',
    'Quarta-feira',
    'Quinta-feira',
    'Sexta-feira',
    'Sábado'
  ];

  const parseMin = (tStr: string): number => {
    if (!tStr) return -1;
    const p = tStr.trim().split(':').map(Number);
    if (p.length < 2 || isNaN(p[0]) || isNaN(p[1])) return -1;
    return p[0] * 60 + p[1];
  };

  return dateKeys.map(dataISO => {
    const rowsOfDay = map[dataISO] || [];
    const dateObj = new Date(dataISO + 'T00:00:00');
    const dataBR = !isNaN(dateObj.getTime())
      ? dateObj.toLocaleDateString('pt-BR')
      : dataISO.split('-').reverse().join('/');
    const diaSemana = !isNaN(dateObj.getTime()) ? daysWeekPt[dateObj.getDay()] : '';

    let earliestMin = 24 * 60;
    let latestMin = 0;
    let earliestStr = '08:00';
    let latestStr = '17:00';

    const skusSet = new Set<string>();
    let totalCaixas = 0;
    const motivosSet = new Set<string>();

    rowsOfDay.forEach(r => {
      if (r.embalagem) skusSet.add(r.embalagem);
      totalCaixas += Number(r.quantidade) || 0;
      if (r.motivoNaoBaterMeta) motivosSet.add(r.motivoNaoBaterMeta);

      const startM = parseMin(r.inicio);
      if (startM >= 0 && startM < earliestMin) {
        earliestMin = startM;
        earliestStr = r.inicio;
      }
      const endM = parseMin(r.fim || r.inicio);
      if (endM >= 0 && endM > latestMin) {
        latestMin = endM;
        latestStr = r.fim || r.inicio;
      }
    });

    const timerDay = consolidatedByDay?.[dataISO];
    const hasTimerData = !!(timerDay && (timerDay.totalNetSeconds > 0 || timerDay.hasActiveSession || timerDay.sessionsCount > 0));

    if (hasTimerData && timerDay) {
      const displayStart = timerDay.earliestStartTimeStr || (earliestMin < 24 * 60 ? earliestStr : '—');
      const displayEnd = timerDay.latestEndTimeStr || (latestMin > 0 ? latestStr : '—');
      const netHoursExact = timerDay.totalNetSeconds / 3600;
      const pausedHoursExact = timerDay.totalPausedSeconds / 3600;
      const grossHoursExact = netHoursExact + pausedHoursExact;
      const mediaPorHora = netHoursExact > 0 ? Math.round((totalCaixas / netHoursExact) * 10) / 10 : 0;
      const bateuMeta = totalCaixas > 0 && netHoursExact > 0 && mediaPorHora >= metaCxHora;

      return {
        dataISO,
        dataBR,
        diaSemana,
        horarioInicio: displayStart,
        horarioTermino: displayEnd,
        horasGrossSpan: Math.round(grossHoursExact * 100) / 100,
        horasDescontoIntervalo: Math.round(pausedHoursExact * 100) / 100,
        horasRealizadasNet: Math.round(netHoursExact * 10) / 10,
        totalNetSeconds: timerDay.totalNetSeconds,
        totalPausedSeconds: timerDay.totalPausedSeconds,
        sessionsCount: timerDay.sessionsCount,
        usingProductionTimer: true,
        hasActiveSession: timerDay.hasActiveSession,
        activeStatus: timerDay.activeStatus,
        qtdSkuRepecados: skusSet.size,
        qtdLotes: rowsOfDay.length,
        totalCaixas,
        mediaPorHora,
        bateuMeta,
        motivosNaoBater: Array.from(motivosSet)
      };
    }

    // Legacy fallback (historical rows before production clock existed)
    if (earliestMin === 24 * 60) earliestStr = '08:00';
    if (latestMin === 0) latestStr = '17:00';

    const grossHours = Math.max(0, (latestMin - earliestMin) / 60) || 9.0;
    const netHours = calculateNetWorkedHours(earliestStr, latestStr) || Math.max(0.1, grossHours - 2.0);
    const breakHours = Math.max(0, grossHours - netHours);
    const netSeconds = Math.round(netHours * 3600);
    const mediaPorHora = netHours > 0 ? Math.round((totalCaixas / netHours) * 10) / 10 : 0;
    const bateuMeta = mediaPorHora >= metaCxHora;

    return {
      dataISO,
      dataBR,
      diaSemana,
      horarioInicio: earliestStr,
      horarioTermino: latestStr,
      horasGrossSpan: Math.round(grossHours * 10) / 10,
      horasDescontoIntervalo: Math.round(breakHours * 10) / 10,
      horasRealizadasNet: Math.round(netHours * 10) / 10,
      totalNetSeconds: netSeconds,
      totalPausedSeconds: 0,
      sessionsCount: 0,
      usingProductionTimer: false,
      hasActiveSession: false,
      qtdSkuRepecados: skusSet.size,
      qtdLotes: rowsOfDay.length,
      totalCaixas,
      mediaPorHora,
      bateuMeta,
      motivosNaoBater: Array.from(motivosSet)
    };
  });
}

// ---------------------------------------------------------------------------
// Browser Persistence & Real-Time Event Sync (LocalStorage + Firestore)
// ---------------------------------------------------------------------------

export const REPACK_PRODUCTION_UPDATED_EVENT = 'repack-production-updated';

// In-memory mirrors protect active timer & sessions even when localStorage throws QuotaExceededError or is restricted
const inMemoryActiveTimers = new Map<string, ActiveRepackTimerState>();
const inMemorySessions = new Map<string, RepackProductionSession[]>();

function normalizeRepackEmpresaId(empresaId?: string): string {
  const clean = String(empresaId || '').trim();
  if (!clean || clean === 'emp_dono' || clean === 'all') return 'demo';
  return clean;
}

function getActiveTimerKey(empresaId: string, operador: string): string {
  return `repack_active_timer_${normalizeRepackEmpresaId(empresaId)}_${normalizeOperatorName(operador) || 'OPERADOR'}`;
}

function getActiveTimersMapKey(empresaId: string): string {
  return `repack_active_timers_map_${normalizeRepackEmpresaId(empresaId)}`;
}

function getSessionsStorageKey(empresaId: string): string {
  return `repack_prod_sessions_${normalizeRepackEmpresaId(empresaId)}`;
}

function freeHeavyRedundantCacheIfQuotaExceeded(companyId: string): void {
  if (typeof window === 'undefined') return;
  const norm = normalizeRepackEmpresaId(companyId);
  try {
    // RepackPanel & Validades can rebuild official/remote rows from defaults/Firestore
    localStorage.removeItem(`repack_rows_${norm}`);
    localStorage.removeItem(`repack_rows_${companyId}`);
    localStorage.removeItem('repack_rows_emp_dono');
  } catch (_) {}
}

function dispatchProductionUpdated(detail?: any): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(REPACK_PRODUCTION_UPDATED_EVENT, { detail }));
  }
}

export function loadActiveTimerState(empresaId: string, operador: string): ActiveRepackTimerState {
  const companyId = normalizeRepackEmpresaId(empresaId);
  const opName = (operador || 'Operador').trim() || 'Operador';
  const key = getActiveTimerKey(companyId, opName);
  const memState = inMemoryActiveTimers.get(key);

  if (typeof window === 'undefined') {
    return memState ? sanitizeActiveTimerState(memState, companyId, opName) : createIdleTimerState(companyId, opName);
  }

  let lsState: ActiveRepackTimerState | null = null;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as ActiveRepackTimerState;
      lsState = sanitizeActiveTimerState(parsed, companyId, opName);
    } else {
      // Check company map fallback in case individual key was evicted on quota pressure
      const rawMap = localStorage.getItem(getActiveTimersMapKey(companyId));
      if (rawMap) {
        const parsedMap = JSON.parse(rawMap) as Record<string, ActiveRepackTimerState>;
        const opKey = normalizeOperatorName(opName) || 'OPERADOR';
        if (parsedMap && parsedMap[opKey]) {
          lsState = sanitizeActiveTimerState(parsedMap[opKey], companyId, opName);
        }
      }
    }
  } catch (e) {}

  const memTime = memState?.updatedAtMs || 0;
  const lsTime = lsState?.updatedAtMs || 0;

  if (memState && (!lsState || lsState.status === 'idle' || memTime >= lsTime || (memState.status === 'paused' && lsState.status === 'running' && memTime >= lsTime - 10000))) {
    return sanitizeActiveTimerState(memState, companyId, opName);
  }
  if (lsState) {
    inMemoryActiveTimers.set(key, lsState);
    return lsState;
  }
  if (memState) {
    return sanitizeActiveTimerState(memState, companyId, opName);
  }
  return createIdleTimerState(companyId, opName);
}

export function saveActiveTimerState(state: ActiveRepackTimerState): void {
  const companyId = normalizeRepackEmpresaId(state.empresaId);
  const opName = (state.operador || 'Operador').trim() || 'Operador';
  const sanitized = sanitizeActiveTimerState(state, companyId, opName);
  const key = getActiveTimerKey(companyId, opName);
  const mapKey = getActiveTimersMapKey(companyId);

  inMemoryActiveTimers.set(key, sanitized);

  if (typeof window === 'undefined') return;

  const persistToLocalStorage = () => {
    localStorage.setItem(key, JSON.stringify(sanitized));
    const rawMap = localStorage.getItem(mapKey);
    const map: Record<string, ActiveRepackTimerState> = rawMap ? JSON.parse(rawMap) : {};
    const opKey = normalizeOperatorName(opName) || 'OPERADOR';
    if (sanitized.status === 'idle') {
      delete map[opKey];
    } else {
      map[opKey] = sanitized;
    }
    localStorage.setItem(mapKey, JSON.stringify(map));
  };

  try {
    persistToLocalStorage();
  } catch (e) {
    // Retry once after freeing heavy non-essential cache if browser hit localStorage quota
    freeHeavyRedundantCacheIfQuotaExceeded(companyId);
    try {
      persistToLocalStorage();
    } catch (_) {}
  }

  // Real-time Wi-Fi channel broadcast (active clock visible across tabs and manager dashboards)
  import('./realtimeWifiClient')
    .then(({ pushWifiChannelUpsert, pushWifiChannelDelete, getRepackActiveTimerRecordId, isApplyingWifiRemote }) => {
      if (isApplyingWifiRemote('repack_active_timers')) return;
      const timerId = getRepackActiveTimerRecordId(companyId, opName);
      if (sanitized.status === 'idle') {
        pushWifiChannelDelete('repack_active_timers', timerId, companyId).catch(() => {});
      } else {
        pushWifiChannelUpsert(
          'repack_active_timers',
          [{ ...sanitized, id: timerId, _atualizadoEm: new Date().toISOString() }],
          companyId
        ).catch(() => {});
      }
    })
    .catch(() => {});

  dispatchProductionUpdated({ empresaId: companyId, activeState: sanitized });
}

export function loadAllActiveTimersForCompany(empresaId: string): ActiveRepackTimerState[] {
  const companyId = normalizeRepackEmpresaId(empresaId);
  const mapKey = getActiveTimersMapKey(companyId);
  const list: ActiveRepackTimerState[] = [];
  const seenOps = new Set<string>();

  const pushIfActive = (rawState: ActiveRepackTimerState) => {
    if (!rawState) return;
    const sanitized = sanitizeActiveTimerState(rawState, companyId, rawState.operador);
    if (sanitized.status === 'idle') return;
    const opNorm = normalizeOperatorName(sanitized.operador);
    if (seenOps.has(opNorm)) return;
    seenOps.add(opNorm);
    list.push(sanitized);
  };

  // Prioritize fresh in-memory active timers for this session
  const memPrefix = `repack_active_timer_${companyId}_`;
  inMemoryActiveTimers.forEach((st, k) => {
    if (k.startsWith(memPrefix)) {
      pushIfActive(st);
    }
  });

  if (typeof window === 'undefined') return list;

  try {
    const rawMap = localStorage.getItem(mapKey);
    if (rawMap) {
      const parsed = JSON.parse(rawMap) as Record<string, ActiveRepackTimerState>;
      Object.values(parsed || {}).forEach(pushIfActive);
    }
  } catch (e) {}

  // Scan fallback keys in case an active timer was saved directly before map index existed
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(memPrefix)) {
        const raw = localStorage.getItem(k);
        if (raw) {
          pushIfActive(JSON.parse(raw) as ActiveRepackTimerState);
        }
      }
    }
  } catch (e) {}

  return list;
}

export function loadProductionSessionsLocal(empresaId: string): RepackProductionSession[] {
  const companyId = normalizeRepackEmpresaId(empresaId);
  const memList = inMemorySessions.get(companyId) || [];
  if (typeof window === 'undefined') return memList;

  try {
    const candidateKeys = Array.from(
      new Set([
        getSessionsStorageKey(companyId),
        ...(empresaId && empresaId !== companyId ? [`repack_prod_sessions_${empresaId}`] : []),
        'repack_prod_sessions_emp_dono'
      ])
    );
    let combined = memList;
    for (const k of candidateKeys) {
      const raw = localStorage.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          combined = mergeSessionsDedup(combined, parsed);
        }
      }
    }
    inMemorySessions.set(companyId, combined);
    return combined;
  } catch (e) {}
  return memList;
}

function mergeSessionsDedup(
  primary: RepackProductionSession[],
  secondary: RepackProductionSession[]
): RepackProductionSession[] {
  const seen = new Set<string>();
  const merged: RepackProductionSession[] = [];
  const pushIfNew = (s: RepackProductionSession) => {
    if (!s || !s.dataISO) return;
    const key = String(s.id || s._docId || `${s.dataISO}_${s.operador}_${s.startMs}_${s.endMs}`);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(s);
  };
  (primary || []).forEach(pushIfNew);
  (secondary || []).forEach(pushIfNew);
  merged.sort((a, b) => (b.dataISO || '').localeCompare(a.dataISO || '') || (b.startMs || 0) - (a.startMs || 0));
  return merged;
}

export function saveProductionSessionsLocal(
  empresaId: string,
  sessions: RepackProductionSession[]
): RepackProductionSession[] {
  const companyId = normalizeRepackEmpresaId(empresaId);
  const normalized = (sessions || []).map(s => ({ ...s, empresaId: companyId }));
  inMemorySessions.set(companyId, normalized);
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(getSessionsStorageKey(companyId), JSON.stringify(normalized));
    } catch (_) {
      freeHeavyRedundantCacheIfQuotaExceeded(companyId);
      try {
        localStorage.setItem(getSessionsStorageKey(companyId), JSON.stringify(normalized));
      } catch (_) {}
    }
  }
  return normalized;
}

export async function saveProductionSession(
  session: RepackProductionSession
): Promise<RepackProductionSession[]> {
  const companyId = normalizeRepackEmpresaId(session.empresaId);
  const normalizedSession: RepackProductionSession = { ...session, empresaId: companyId };
  const existing = loadProductionSessionsLocal(companyId);
  const updated = mergeSessionsDedup([normalizedSession], existing);
  inMemorySessions.set(companyId, updated);

  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(getSessionsStorageKey(companyId), JSON.stringify(updated));
    } catch (e) {
      freeHeavyRedundantCacheIfQuotaExceeded(companyId);
      try {
        localStorage.setItem(getSessionsStorageKey(companyId), JSON.stringify(updated));
      } catch (_) {}
    }

    import('./realtimeWifiClient')
      .then(({ pushWifiChannelUpsert, isApplyingWifiRemote }) => {
        if (!isApplyingWifiRemote('repack_production')) {
          pushWifiChannelUpsert(
            'repack_production',
            [{ ...normalizedSession, _atualizadoEm: new Date().toISOString() }],
            companyId
          ).catch(() => {});
        }
      })
      .catch(() => {});
  }

  // Persist to Firestore via Repository (lazy import keeps pure utils test-friendly in Node)
  try {
    const { RepackProductionSessionsRepository } = await import('../db');
    await RepackProductionSessionsRepository.create(normalizedSession, companyId, normalizedSession.id);
  } catch (e) {
    console.warn('[RepackProduction] Erro ao salvar sessão no repositório:', e);
  }

  dispatchProductionUpdated({ empresaId: companyId, session: normalizedSession });
  return updated;
}

export async function fetchProductionSessionsSynced(
  empresaId: string
): Promise<RepackProductionSession[]> {
  const companyId = normalizeRepackEmpresaId(empresaId);
  const local = loadProductionSessionsLocal(companyId);

  try {
    const [{ syncWifiChannelBidirectional }, { RepackProductionSessionsRepository }] = await Promise.all([
      import('./realtimeWifiClient'),
      import('../db')
    ]);

    const [wifiRes, remote] = await Promise.all([
      syncWifiChannelBidirectional('repack_production', companyId, local).catch(() => ({ items: local, deletedIds: [] })),
      RepackProductionSessionsRepository.getAll(companyId).catch(() => [])
    ]);

    const wifiItems = Array.isArray(wifiRes?.items) ? (wifiRes.items as RepackProductionSession[]) : [];
    const merged = mergeSessionsDedup(mergeSessionsDedup(remote || [], wifiItems), local);
    inMemorySessions.set(companyId, merged);
    if (typeof window !== 'undefined' && merged.length > 0) {
      try {
        localStorage.setItem(getSessionsStorageKey(companyId), JSON.stringify(merged));
      } catch (e) {}
    }
    return merged;
  } catch (e) {
    return local;
  }
}

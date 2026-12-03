import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createIdleTimerState,
  startRepackProduction,
  pauseRepackProduction,
  resumeRepackProduction,
  finishRepackProduction,
  getCurrentSessionElapsedSeconds,
  getCurrentSessionPausedSeconds,
  consolidateProductionByDay,
  computeDailyRepackMetrics,
  formatSecondsToClock,
  REPACK_DEFAULT_META_SKU_HORA,
  evaluateDailyRepackGoal
} from './repackProductionTimer';
import { RepackRow } from '../types';

const BASE_TIME = new Date('2026-12-01T08:00:00').getTime();
const SEC = 1000;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

test('start -> running -> pause -> resume -> finish excludes exact pause duration', () => {
  let state = createIdleTimerState('emp1', 'Ozenildo Silva', BASE_TIME);
  assert.equal(state.status, 'idle');
  assert.equal(getCurrentSessionElapsedSeconds(state, BASE_TIME + 5 * MIN), 0);

  // Start production at 08:00:00
  state = startRepackProduction(state, BASE_TIME);
  assert.equal(state.status, 'running');
  assert.equal(state.dataISO, '2026-12-01');

  // After 45 minutes working (08:45:00)
  const tPause = BASE_TIME + 45 * MIN;
  assert.equal(getCurrentSessionElapsedSeconds(state, tPause), 45 * 60);

  // Pause at 08:45:00 to fulfill other demand
  state = pauseRepackProduction(state, tPause);
  assert.equal(state.status, 'paused');

  // While paused for 2 hours (until 10:45:00), elapsed time MUST stay frozen at 45m
  const tDuringPause = tPause + 90 * MIN;
  assert.equal(getCurrentSessionElapsedSeconds(state, tDuringPause), 45 * 60);
  assert.equal(getCurrentSessionPausedSeconds(state, tDuringPause), 90 * 60);

  // Resume at 10:45:00
  const tResume = tPause + 2 * HOUR;
  state = resumeRepackProduction(state, tResume);
  assert.equal(state.status, 'running');
  assert.equal(getCurrentSessionElapsedSeconds(state, tResume), 45 * 60);

  // Work 15 more minutes until 11:00:00 -> Total active = 60 min (3600s)
  const tFinish = tResume + 15 * MIN;
  assert.equal(getCurrentSessionElapsedSeconds(state, tFinish), 60 * 60);

  const { session, nextState } = finishRepackProduction(state, tFinish);
  assert.ok(session);
  assert.equal(session.netSeconds, 3600);
  assert.equal(session.pausedTotalMs, 2 * HOUR);
  assert.equal(session.pauses.length, 1);
  assert.equal(nextState.status, 'idle');
});

test('finish while paused excludes trailing pause interval and never leaks pause time', () => {
  let state = createIdleTimerState('emp1', 'Matheus Barbosa', BASE_TIME);
  state = startRepackProduction(state, BASE_TIME);

  // Work 30m -> Pause at 08:30
  const tPause = BASE_TIME + 30 * MIN;
  state = pauseRepackProduction(state, tPause);

  // Finish while STILL paused at 10:00 (1h30m pause tail)
  const tFinishWhilePaused = tPause + 90 * MIN;
  assert.equal(getCurrentSessionElapsedSeconds(state, tFinishWhilePaused), 30 * 60);

  const { session } = finishRepackProduction(state, tFinishWhilePaused);
  assert.ok(session);
  assert.equal(session.netSeconds, 30 * 60);
  assert.equal(session.pausedTotalMs, 90 * MIN);
  assert.equal(session.pauses[0].endMs, tFinishWhilePaused);
});

test('multiple sessions on the same day consolidate cleanly onto the same date total', () => {
  // Session 1: 08:00 -> 09:30 (90m active)
  let s1State = startRepackProduction(createIdleTimerState('emp1', 'Ozenildo', BASE_TIME), BASE_TIME);
  const s1Res = finishRepackProduction(s1State, BASE_TIME + 90 * MIN);
  assert.ok(s1Res.session);

  // Operator does other tasks until 15:00, then restarts Repack: 15:00 -> 15:30 (30m active)
  const tS2Start = BASE_TIME + 7 * HOUR; // 15:00
  let s2State = startRepackProduction(s1Res.nextState, tS2Start);
  const s2Res = finishRepackProduction(s2State, tS2Start + 30 * MIN);
  assert.ok(s2Res.session);

  const consolidated = consolidateProductionByDay([s1Res.session, s2Res.session]);
  const day = consolidated['2026-12-01'];
  assert.ok(day);
  assert.equal(day.sessionsCount, 2);
  assert.equal(day.totalNetSeconds, 2 * 3600); // 90m + 30m = 2.0h exact!
  assert.equal(formatSecondsToClock(day.totalNetSeconds), '02:00:00');
});

test('cx/h dashboard accuracy: 40 boxes over 2h active across 08:00-15:30 computes 20.0 cx/h (not diluted by breaks/other tasks)', () => {
  // 2 sessions totaling 2h active across a 7.5h span
  let s1 = startRepackProduction(createIdleTimerState('emp1', 'Ozenildo', BASE_TIME), BASE_TIME);
  const r1 = finishRepackProduction(s1, BASE_TIME + 1 * HOUR);

  const tS2 = BASE_TIME + 6.5 * HOUR; // 14:30 -> 15:30
  let s2 = startRepackProduction(r1.nextState, tS2);
  const r2 = finishRepackProduction(s2, tS2 + 1 * HOUR);

  const rows: RepackRow[] = [
    {
      data: '01/12/2026',
      dataISO: '2026-12-01',
      embalagem: 'LATA 350',
      quantidade: 22,
      inicio: '08:00:00',
      fim: '09:00:00',
      duracao: '01:00:00',
      meta: '00:05:30',
      resultado: '🟢 META BATIDA',
      operador: 'Ozenildo'
    },
    {
      data: '01/12/2026',
      dataISO: '2026-12-01',
      embalagem: 'PET 2L',
      quantidade: 18,
      inicio: '14:30:00',
      fim: '15:30:00',
      duracao: '01:00:00',
      meta: '00:05:00',
      resultado: '🟢 META BATIDA',
      operador: 'Ozenildo'
    }
  ];

  const consolidated = consolidateProductionByDay([r1.session!, r2.session!]);
  const summaries = computeDailyRepackMetrics(rows, consolidated, 20);
  assert.equal(summaries.length, 1);

  const summary = summaries[0];
  assert.equal(summary.usingProductionTimer, true);
  assert.equal(summary.totalCaixas, 40);
  assert.equal(summary.horasRealizadasNet, 2.0);
  assert.equal(summary.mediaPorHora, 20.0);
  assert.equal(summary.bateuMeta, true);
  assert.equal(summary.sessionsCount, 2);
});

test('live running + paused sessions aggregate accurately with completed sessions of the same day', () => {
  // Completed session 1: 30m (1800s)
  let state = startRepackProduction(createIdleTimerState('emp1', 'Paulo', BASE_TIME), BASE_TIME);
  const finished = finishRepackProduction(state, BASE_TIME + 30 * MIN);

  // Active session 2: started at 10:00, paused at 10:15 for 10m, resumed at 10:25, now at 10:40 => 30m active
  const tStart2 = BASE_TIME + 2 * HOUR;
  let active = startRepackProduction(finished.nextState, tStart2);
  active = pauseRepackProduction(active, tStart2 + 15 * MIN);
  active = resumeRepackProduction(active, tStart2 + 25 * MIN);
  const nowMs = tStart2 + 40 * MIN; // 10:40 => 15m + 15m = 30m (1800s), paused 10m (600s)

  const consolidated = consolidateProductionByDay([finished.session!], {
    activeStates: [active],
    nowMs
  });

  const day = consolidated['2026-12-01'];
  assert.equal(day.totalNetSeconds, 3600); // 1h total (30m completed + 30m active)
  assert.equal(day.totalPausedSeconds, 600);
  assert.equal(day.hasActiveSession, true);
  assert.equal(day.activeStatus, 'running');
});

test('historical day without production timer falls back to legacy 12h-14h discount calculation', () => {
  const historicalRows: RepackRow[] = [
    {
      data: '29/10/2026',
      dataISO: '2026-10-29',
      embalagem: 'LATA 350',
      quantidade: 66,
      inicio: '08:45:11',
      fim: '11:54:57',
      duracao: '00:15:00',
      meta: '00:05:30',
      resultado: 'Dentro da Meta',
      operador: 'Ozenildo'
    }
  ];

  const summaries = computeDailyRepackMetrics(historicalRows, {}, 20);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].usingProductionTimer, false);
  assert.ok(summaries[0].horasRealizadasNet > 3.0);
});

test('formatSecondsToClock handles large durations and edge cases cleanly', () => {
  assert.equal(formatSecondsToClock(-15), '00:00:00');
  assert.equal(formatSecondsToClock(0), '00:00:00');
  assert.equal(formatSecondsToClock(3661), '01:01:01');
  assert.equal(formatSecondsToClock(10 * 3600 + 5 * 60 + 9), '10:05:09');
});

test('evaluateDailyRepackGoal accurately determines 20 SKU/hora attainment on finish', () => {
  assert.equal(REPACK_DEFAULT_META_SKU_HORA, 20);

  // Exactly 20 SKU/h over 2 hours (40 boxes / 7200s) -> goal reached
  const exact = evaluateDailyRepackGoal(40, 7200);
  assert.equal(exact.atingiuMeta, true);
  assert.equal(exact.ritmoRealSkuHora, 20);
  assert.equal(exact.faltamSkusHora, 0);

  // Above 20 SKU/h (25 boxes in 1 hour = 25.0 sku/h) -> goal reached
  const above = evaluateDailyRepackGoal(25, 3600);
  assert.equal(above.atingiuMeta, true);
  assert.equal(above.ritmoRealSkuHora, 25);

  // Below 20 SKU/h (15 boxes in 1 hour = 15.0 sku/h) -> goal missed by 5.0
  const below = evaluateDailyRepackGoal(15, 3600);
  assert.equal(below.atingiuMeta, false);
  assert.equal(below.ritmoRealSkuHora, 15);
  assert.equal(below.faltamSkusHora, 5);

  // Zero boxes or zero time -> never falsely marks goal reached
  const zeroBoxes = evaluateDailyRepackGoal(0, 9);
  assert.equal(zeroBoxes.atingiuMeta, false);
  assert.equal(zeroBoxes.ritmoRealSkuHora, 0);

  const zeroTime = evaluateDailyRepackGoal(10, 0);
  assert.equal(zeroTime.atingiuMeta, false);
  assert.equal(zeroTime.ritmoRealSkuHora, 0);
});

test('sanitizeActiveTimerState prevents deadlocks from corrupted running/paused state', async () => {
  const { sanitizeActiveTimerState } = await import('./repackProductionTimer');

  // Corrupted running state without sessionStartMs -> resets to idle so Start button works
  const brokenRunning = sanitizeActiveTimerState(
    { empresaId: 'emp1', operador: 'Ozenildo', status: 'running', sessionStartMs: null } as any,
    'emp1',
    'Ozenildo'
  );
  assert.equal(brokenRunning.status, 'idle');
  const restarted = startRepackProduction(brokenRunning, BASE_TIME);
  assert.equal(restarted.status, 'running');
  assert.equal(restarted.sessionStartMs, BASE_TIME);

  // Corrupted paused state without pauseStartMs -> recovers to running so Pause/Finish work
  const brokenPaused = sanitizeActiveTimerState(
    {
      empresaId: 'emp1',
      operador: 'Ozenildo',
      status: 'paused',
      sessionStartMs: BASE_TIME,
      pauseStartMs: null,
      pauses: []
    } as any,
    'emp1',
    'Ozenildo'
  );
  assert.equal(brokenPaused.status, 'running');
  const repaused = pauseRepackProduction(brokenPaused, BASE_TIME + 5 * MIN);
  assert.equal(repaused.status, 'paused');
});

test('saveActiveTimerState & loadActiveTimerState survive QuotaExceededError via in-memory mirror', async () => {
  const {
    saveActiveTimerState,
    loadActiveTimerState,
    loadAllActiveTimersForCompany
  } = await import('./repackProductionTimer');

  const store: Record<string, string> = {};
  const dispatched: any[] = [];
  let failSetItem = true;

  (globalThis as any).window = {
    dispatchEvent: (ev: any) => dispatched.push(ev),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  (globalThis as any).CustomEvent = class {
    type: string;
    detail: any;
    constructor(type: string, init?: any) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  (globalThis as any).localStorage = {
    get length() {
      return Object.keys(store).length;
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      if (failSetItem) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      store[k] = v;
    },
    removeItem: (k: string) => {
      delete store[k];
    }
  };

  let st = startRepackProduction(createIdleTimerState('emp_quota', 'Gladson Lisboa', BASE_TIME), BASE_TIME);
  saveActiveTimerState(st);

  // Even when localStorage threw QuotaExceededError on every write, loadActiveTimerState MUST NOT revert to idle!
  const loadedRunning = loadActiveTimerState('emp_quota', 'Gladson Lisboa');
  assert.equal(loadedRunning.status, 'running');
  assert.equal(loadedRunning.sessionStartMs, BASE_TIME);
  assert.equal(loadAllActiveTimersForCompany('emp_quota').length, 1);

  // Pause also survives and live pause counter advances
  const tPause = BASE_TIME + 120 * SEC;
  st = pauseRepackProduction(loadedRunning, tPause);
  saveActiveTimerState(st);
  const loadedPaused = loadActiveTimerState('emp_quota', 'Gladson Lisboa');
  assert.equal(loadedPaused.status, 'paused');
  assert.equal(getCurrentSessionElapsedSeconds(loadedPaused, tPause + 45 * SEC), 120);
  assert.equal(getCurrentSessionPausedSeconds(loadedPaused, tPause + 45 * SEC), 45);
  assert.equal(dispatched.length >= 2, true);
});

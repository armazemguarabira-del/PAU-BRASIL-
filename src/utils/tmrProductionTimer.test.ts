import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIXED_TMR_CARRETA_PLATES,
  TMR_CARRETA_META_LABEL,
  TMR_CARRETA_META_MINUTES,
  TMR_CARRETA_META_SECONDS,
  consolidateTmrByDay,
  createIdleTmrTimerState,
  evaluateDailyTmrCarretaGoal,
  finishTmrProcess,
  formatMinutesToHourMin,
  getCurrentTmrElapsedSeconds,
  getCurrentTmrPausedSeconds,
  matchesOperadorFilter,
  mergeTmrSessionsDedup,
  pauseTmrProcess,
  resumeTmrProcess,
  startTmrProcess,
  summarizeTmrByCarreta
} from './tmrProductionTimer';
import { mergeTmrDemandsDedup } from './tmrManager';
import type { TmrDemand, TmrProductionSession } from '../types';

const BASE_TIME = new Date('2026-12-01T08:00:00').getTime();
const MIN = 60 * 1000;

test('Carregamento start -> pause -> resume -> finish excludes pause duration cleanly', () => {
  let state = createIdleTmrTimerState('emp1', 'Marivaldo', 'Carregamento', 'RLT5J54', BASE_TIME);
  assert.equal(state.status, 'idle');

  state = startTmrProcess(state, { tipoProcesso: 'Carregamento', carreta: 'rlt5j54' }, BASE_TIME);
  assert.equal(state.status, 'running');
  assert.equal(state.carreta, 'RLT5J54');
  assert.equal(state.tipoProcesso, 'Carregamento');

  // 40 min active
  const tPause = BASE_TIME + 40 * MIN;
  assert.equal(getCurrentTmrElapsedSeconds(state, tPause), 40 * 60);

  // Pause for 30 min (other priority demand)
  state = pauseTmrProcess(state, tPause);
  assert.equal(state.status, 'paused');
  assert.equal(getCurrentTmrElapsedSeconds(state, tPause + 20 * MIN), 40 * 60);
  assert.equal(getCurrentTmrPausedSeconds(state, tPause + 20 * MIN), 20 * 60);

  // Resume at +70m
  const tResume = tPause + 30 * MIN;
  state = resumeTmrProcess(state, tResume);
  assert.equal(state.status, 'running');

  // Work 50 more minutes -> Total net active = 90 min (01:30), excluded pause = 30 min
  const tFinish = tResume + 50 * MIN;
  const { session, nextState } = finishTmrProcess(state, tFinish);
  assert.ok(session);
  assert.equal(session.tipoProcesso, 'Carregamento');
  assert.equal(session.carreta, 'RLT5J54');
  assert.equal(session.netSeconds, 90 * 60);
  assert.equal(session.duracaoMin, 90);
  assert.equal(session.pausedTotalMs, 30 * MIN);
  assert.equal(nextState.status, 'idle');
});

test('finish while paused excludes trailing pause duration cleanly', () => {
  let state = createIdleTmrTimerState('emp1', 'Ronildo', 'Descarregamento', 'QFS8B22', BASE_TIME);
  state = startTmrProcess(state, { tipoProcesso: 'Descarregamento', carreta: 'QFS8B22' }, BASE_TIME);
  state = pauseTmrProcess(state, BASE_TIME + 55 * MIN);

  const { session } = finishTmrProcess(state, BASE_TIME + 120 * MIN);
  assert.ok(session);
  assert.equal(session.tipoProcesso, 'Descarregamento');
  assert.equal(session.netSeconds, 55 * 60);
  assert.equal(session.duracaoMin, 55);
  assert.equal(session.pausedTotalMs, 65 * MIN);
});

test('daily consolidation separates Carregamento vs Descarregamento and evaluates 1:45 average goal', () => {
  assert.equal(TMR_CARRETA_META_MINUTES, 105);
  assert.equal(TMR_CARRETA_META_SECONDS, 6300);
  assert.equal(TMR_CARRETA_META_LABEL, '01:45');

  // Carregamento: 80 min (01:20)
  const s1Start = startTmrProcess(
    createIdleTmrTimerState('emp1', 'Paulo', 'Carregamento', 'PLACA01', BASE_TIME),
    { tipoProcesso: 'Carregamento', carreta: 'PLACA01' },
    BASE_TIME
  );
  const r1 = finishTmrProcess(s1Start, BASE_TIME + 80 * MIN);

  // Descarregamento: 110 min (01:50)
  const t2 = BASE_TIME + 180 * MIN;
  const s2Start = startTmrProcess(r1.nextState, { tipoProcesso: 'Descarregamento', carreta: 'PLACA02' }, t2);
  const r2 = finishTmrProcess(s2Start, t2 + 110 * MIN);

  const byDay = consolidateTmrByDay([r1.session!, r2.session!], { filterOperador: 'Paulo' });
  const day = byDay['2026-12-01'];
  assert.ok(day);
  assert.equal(day.sessionsCount, 2);
  assert.equal(day.carregamentoCount, 1);
  assert.equal(day.descarregamentoCount, 1);
  // Avg: (80 + 110) / 2 = 95 min (01:35 <= 01:45)
  assert.equal(day.avgMinutesPerCarreta, 95);

  const evalUnderGoal = evaluateDailyTmrCarretaGoal(day);
  assert.equal(evalUnderGoal.atingiuMeta, true);
  assert.equal(evalUnderGoal.avgFormattedHHMM, '01:35');
  assert.equal(evalUnderGoal.carregamentoAvgFormattedHHMM, '01:20');
  assert.equal(evalUnderGoal.descarregamentoAvgFormattedHHMM, '01:50');

  // Exact 105 min (01:45) -> goal attained
  const exactEval = evaluateDailyTmrCarretaGoal({
    sessionsCount: 1,
    totalNetSeconds: 105 * 60,
    totalPausedSeconds: 0,
    carregamentoCount: 1,
    carregamentoNetSeconds: 105 * 60,
    descarregamentoCount: 0,
    descarregamentoNetSeconds: 0
  });
  assert.equal(exactEval.atingiuMeta, true);
  assert.equal(exactEval.avgFormattedHHMM, '01:45');

  // Above 105 min (115 min -> 01:55) -> goal missed by 10 min
  const overGoal = evaluateDailyTmrCarretaGoal({
    sessionsCount: 2,
    totalNetSeconds: 2 * 115 * 60,
    totalPausedSeconds: 0,
    carregamentoCount: 1,
    carregamentoNetSeconds: 120 * 60,
    descarregamentoCount: 1,
    descarregamentoNetSeconds: 110 * 60
  });
  assert.equal(overGoal.atingiuMeta, false);
  assert.equal(overGoal.avgFormattedHHMM, '01:55');
  assert.equal(overGoal.diferencaMinutos, 10);

  // Zero sessions -> false
  const emptyEval = evaluateDailyTmrCarretaGoal(null);
  assert.equal(emptyEval.atingiuMeta, false);
  assert.equal(formatMinutesToHourMin(105), '01:45');
});

test('mergeTmrSessionsDedup preserves all unique sessions without overwriting newer or remote items', () => {
  const s1: TmrProductionSession = {
    id: 'sess_1',
    empresaId: 'demo',
    operador: 'MARIVALDO',
    dataISO: '2026-12-01',
    dataBR: '01/12/2026',
    tipoProcesso: 'Carregamento',
    carreta: 'RLT5J54',
    startMs: BASE_TIME,
    endMs: BASE_TIME + 75 * MIN,
    startTimeStr: '08:00:00',
    endTimeStr: '09:15:00',
    netSeconds: 75 * 60,
    duracaoMin: 75,
    pausedTotalMs: 0,
    pauses: [],
    status: 'finalizada',
    criadoEm: '2026-12-01T09:15:00.000Z'
  };
  const s2: TmrProductionSession = {
    ...s1,
    id: 'sess_2',
    operador: 'PAULO PEREIRA',
    tipoProcesso: 'Descarregamento',
    carreta: 'QFS8B22',
    startMs: BASE_TIME + 120 * MIN,
    endMs: BASE_TIME + 210 * MIN
  };

  const merged = mergeTmrSessionsDedup([s1], [s1, s2]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'sess_2');
  assert.equal(merged[1].id, 'sess_1');
});

test('mergeTmrDemandsDedup never reverts completed done demand back to pending or in_progress', () => {
  const baseFields = {
    tipoCarga: 'TMR Revenda',
    palletsLitrinho: 0,
    palletsLitrao: 0,
    pallets600Verde: 0,
    pallets600Ambar: 0,
    palletsPbr: 26,
    totalPallets: 26,
    conferente: 'CONFERENTE',
    criadoEm: '2026-12-01T08:00:00.000Z'
  };
  const localDone: TmrDemand = {
    ...baseFields,
    id: 'tmr_100',
    empresaId: 'demo',
    carreta: 'RLT5J54',
    revendaNome: 'Revenda A',
    status: 'done',
    operadorDesignado: 'MARIVALDO',
    operadorExecutor: 'MARIVALDO',
    duracaoMin: 85,
    finalizadoEm: '2026-12-01T10:30:00.000Z'
  };
  const staleRemotePending: TmrDemand = {
    ...baseFields,
    id: 'tmr_100',
    empresaId: 'demo',
    carreta: 'RLT5J54',
    revendaNome: 'Revenda A',
    status: 'pending',
    operadorDesignado: 'MARIVALDO'
  };

  const merged = mergeTmrDemandsDedup([staleRemotePending], [localDone]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, 'done');
  assert.equal(merged[0].duracaoMin, 85);
});

test('matchesOperadorFilter handles Ronildo and Romildo alias cleanly', () => {
  assert.equal(matchesOperadorFilter('ROMILDO', 'JOSE RONILDO DA SILVA'), true);
  assert.equal(matchesOperadorFilter('RONILDO', 'ROMILDO'), true);
  assert.equal(matchesOperadorFilter('MARIVALDO', 'PAULO PEREIRA'), false);
});

test('carreta plate persists after finishTmrProcess and when switching to Carregamento', () => {
  let state = createIdleTmrTimerState('emp1', 'Marivaldo', 'Descarregamento', 'RLT5J54', BASE_TIME);
  state = startTmrProcess(state, { tipoProcesso: 'Descarregamento', carreta: 'RLT5J54' }, BASE_TIME);
  const { session, nextState } = finishTmrProcess(state, BASE_TIME + 70 * MIN);

  assert.ok(session);
  assert.equal(session.carreta, 'RLT5J54');
  assert.equal(nextState.status, 'idle');
  // Plate stays preserved after finishing so next Carregamento keeps the same plate until cleared
  assert.equal(nextState.carreta, 'RLT5J54');

  const carregStart = startTmrProcess(nextState, { tipoProcesso: 'Carregamento' }, BASE_TIME + 80 * MIN);
  assert.equal(carregStart.carreta, 'RLT5J54');
  assert.equal(carregStart.tipoProcesso, 'Carregamento');
});

test('summarizeTmrByCarreta tracks fixed plates (RLT5J54, RLT5J44, RLU5F39), custom plates, and unloading timestamps', () => {
  assert.deepEqual([...FIXED_TMR_CARRETA_PLATES], ['RLT5J54', 'RLT5J44', 'RLU5F39']);

  const descState = startTmrProcess(
    createIdleTmrTimerState('emp1', 'Paulo', 'Descarregamento', 'RLT5J44', BASE_TIME),
    { tipoProcesso: 'Descarregamento', carreta: 'rlt5j44' },
    BASE_TIME
  );
  const descDone = finishTmrProcess(descState, BASE_TIME + 95 * MIN);

  const customState = startTmrProcess(
    createIdleTmrTimerState('emp1', 'Marivaldo', 'Descarregamento', 'ABC1D23', BASE_TIME),
    { tipoProcesso: 'Descarregamento', carreta: 'abc1d23' },
    BASE_TIME
  );
  const customDone = finishTmrProcess(customState, BASE_TIME + 120 * MIN);

  const activeUnloading = startTmrProcess(
    createIdleTmrTimerState('emp1', 'Ronildo', 'Descarregamento', 'RLU5F39', BASE_TIME + 130 * MIN),
    { tipoProcesso: 'Descarregamento', carreta: 'RLU5F39' },
    BASE_TIME + 130 * MIN
  );

  const summary = summarizeTmrByCarreta(
    [descDone.session!, customDone.session!],
    [activeUnloading],
    [...FIXED_TMR_CARRETA_PLATES]
  );

  assert.equal(summary.length, 4);
  assert.deepEqual(
    summary.map(s => s.carreta),
    ['RLT5J54', 'RLT5J44', 'RLU5F39', 'ABC1D23']
  );

  const rlt5j54 = summary[0];
  assert.equal(rlt5j54.isFixedPlate, true);
  assert.equal(rlt5j54.unloadingStatus, 'aguardando');
  assert.equal(rlt5j54.descarregamentoCount, 0);

  const rlt5j44 = summary[1];
  assert.equal(rlt5j44.unloadingStatus, 'descarregada');
  assert.equal(rlt5j44.descarregamentoCount, 1);
  assert.equal(rlt5j44.descarregamentoWithinMeta, true);
  assert.equal(rlt5j44.lastDescarregamento?.operador, 'Paulo');
  assert.equal(rlt5j44.lastDescarregamento?.duracaoMin, 95);

  const rlu5f39 = summary[2];
  assert.equal(rlu5f39.unloadingStatus, 'em_descarregamento');
  assert.equal(rlu5f39.activeProcess?.operador, 'Ronildo');

  const abc1d23 = summary[3];
  assert.equal(abc1d23.isFixedPlate, false);
  assert.equal(abc1d23.unloadingStatus, 'descarregada');
  assert.equal(abc1d23.descarregamentoWithinMeta, false);
});

test('startTmrProcess refuses to start without a selected carreta plate', () => {
  const idleNoCarreta = createIdleTmrTimerState('emp1', 'Marivaldo', 'Descarregamento', '', BASE_TIME);
  const blocked = startTmrProcess(idleNoCarreta, { tipoProcesso: 'Descarregamento', carreta: '   ' }, BASE_TIME);
  assert.equal(blocked.status, 'idle');
  assert.equal(blocked.sessionStartMs, null);

  const started = startTmrProcess(idleNoCarreta, { tipoProcesso: 'Descarregamento', carreta: 'RLT5J54' }, BASE_TIME);
  assert.equal(started.status, 'running');
  assert.equal(started.carreta, 'RLT5J54');
});

test('summarizeTmrByCarreta computes combined TMR (Descarregamento + Carregamento) for each carreta', () => {
  // Carreta RLT5J54: 40m Descarregamento + 55m Carregamento = 01:35 (95m <= 01:45 -> na meta)
  const d1 = finishTmrProcess(
    startTmrProcess(createIdleTmrTimerState('emp1', 'Paulo', 'Descarregamento', 'RLT5J54', BASE_TIME), undefined, BASE_TIME),
    BASE_TIME + 40 * MIN
  );
  const c1 = finishTmrProcess(
    startTmrProcess(d1.nextState, { tipoProcesso: 'Carregamento' }, BASE_TIME + 50 * MIN),
    BASE_TIME + 105 * MIN
  );

  // Carreta RLT5J44: 60m Descarregamento + 60m Carregamento = 02:00 (120m > 01:45 -> acima da meta)
  const d2 = finishTmrProcess(
    startTmrProcess(createIdleTmrTimerState('emp1', 'Ronildo', 'Descarregamento', 'RLT5J44', BASE_TIME), undefined, BASE_TIME),
    BASE_TIME + 60 * MIN
  );
  const c2 = finishTmrProcess(
    startTmrProcess(d2.nextState, { tipoProcesso: 'Carregamento' }, BASE_TIME + 70 * MIN),
    BASE_TIME + 130 * MIN
  );

  const summary = summarizeTmrByCarreta(
    [d1.session!, c1.session!, d2.session!, c2.session!],
    [],
    [...FIXED_TMR_CARRETA_PLATES],
    TMR_CARRETA_META_MINUTES
  );

  const r1 = summary.find(s => s.carreta === 'RLT5J54')!;
  assert.equal(r1.hasBothProcesses, true);
  assert.equal(r1.descarregamentoAvgFormattedHHMM, '00:40');
  assert.equal(r1.carregamentoAvgFormattedHHMM, '00:55');
  assert.equal(r1.tmrCicloFormattedHHMM, '01:35');
  assert.equal(r1.tmrCicloMinutes, 95);
  assert.equal(r1.tmrWithinMeta, true);

  const r2 = summary.find(s => s.carreta === 'RLT5J44')!;
  assert.equal(r2.hasBothProcesses, true);
  assert.equal(r2.descarregamentoAvgFormattedHHMM, '01:00');
  assert.equal(r2.carregamentoAvgFormattedHHMM, '01:00');
  assert.equal(r2.tmrCicloFormattedHHMM, '02:00');
  assert.equal(r2.tmrCicloMinutes, 120);
  assert.equal(r2.tmrWithinMeta, false);

  const r3 = summary.find(s => s.carreta === 'RLU5F39')!;
  assert.equal(r3.hasBothProcesses, false);
  assert.equal(r3.totalProcessosCount, 0);
  assert.equal(r3.tmrCicloFormattedHHMM, '00:00');
});




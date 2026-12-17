import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Shim minimal browser globals BEFORE importing client modules
const memStore = new Map<string, string>();
const dispatchedEvents: string[] = [];

(globalThis as any).localStorage = {
  getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
  setItem: (k: string, v: string) => { memStore.set(k, String(v)); },
  removeItem: (k: string) => { memStore.delete(k); },
  clear: () => { memStore.clear(); },
  key: (idx: number) => Array.from(memStore.keys())[idx] ?? null,
  get length() { return memStore.size; }
};

(globalThis as any).window = {
  dispatchEvent: (ev: any) => {
    dispatchedEvents.push(ev?.type || 'unknown');
    return true;
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  location: { origin: 'http://localhost:3000', protocol: 'http:', hostname: 'localhost' }
};

(globalThis as any).CustomEvent = class CustomEvent {
  type: string;
  detail: any;
  constructor(type: string, init?: { detail?: any }) {
    this.type = type;
    this.detail = init?.detail;
  }
};

(globalThis as any).Event = class Event {
  type: string;
  constructor(type: string) {
    this.type = type;
  }
};

test('recoverValidadesFromDisk recovers all historic and latest collected validades without losing dates', async () => {
  const { initRealtimeWifiStore, recoverValidadesFromDisk, getWifiChannelItems, reconstructValidadeMetadata } = await import('../server/realtimeWifiStore');
  await initRealtimeWifiStore();

  // Verify timestamp-to-BR-date reconstruction directly
  const sampleRec = {
    id: 'val_1797015600000_0', // 2026-12-11T19:00:00Z -> 11/12/2026 in UTC-3
    codigo: '18267',
    quantidade: 120,
    validade: '2027-01-15'
  };
  const meta = reconstructValidadeMetadata(sampleRec);
  assert.equal(meta.dataColeta, '11/12/2026');

  // Copy real public/banco-dados into an isolated temp dir so production files remain untouched
  const srcRoot = path.resolve(process.cwd(), 'public', 'banco-dados');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'banco-dados-test-'));
  try {
    await fs.cp(srcRoot, tmpRoot, { recursive: true });

    const res = await recoverValidadesFromDisk(tmpRoot, 'test_recovery_empresa');
    assert.ok(res.totalCount >= 1980, `Expected >= 1980 recovered validades, got ${res.totalCount}`);

    const { items } = await getWifiChannelItems('validades', 'test_recovery_empresa');
    assert.equal(items.length, res.totalCount);

    // Ensure no seed-val- or zero-qty placeholders slipped in
    assert.equal(items.some(i => String(i.id || '').startsWith('seed-val-')), false);
    assert.equal(items.some(i => Number(i.quantidade || 0) <= 0), false);

    // Count items by reconstructed dataColeta
    const countsByDate = new Map<string, number>();
    for (const item of items) {
      const dc = String(item.dataColeta || '');
      assert.match(dc, /^\d{2}\/\d{2}\/\d{4}$/, `Missing valid dataColeta for item ${item.id}`);
      countsByDate.set(dc, (countsByDate.get(dc) || 0) + 1);
    }

    assert.equal(countsByDate.get('11/12/2026'), 127);
    assert.equal(countsByDate.get('04/12/2026'), 136);
    assert.equal(countsByDate.get('27/11/2026'), 132);
    assert.equal(countsByDate.get('20/11/2026'), 148);
    assert.equal(countsByDate.get('18/09/2026'), 216);
    assert.equal(countsByDate.get('11/09/2026'), 77);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('mergeValidadeListsPreservingAll never wipes local/recovered records when Firestore emits a partial list', async () => {
  memStore.clear();
  await import('../planosData');
  const { mergeValidadeListsPreservingAll } = await import('./fefoDefaultData');

  const recoveredLocal = [
    {
      id: 'val_1797015600000_0',
      codigo: '18267',
      descricao: 'SODA LIMONADA',
      quantidade: 100,
      validade: '2026-12-30',
      dataColeta: '11/12/2026',
      bloco: 'B1',
      _atualizadoEm: '2026-12-11T19:00:00.000Z'
    },
    {
      id: 'val_1795201200000_1',
      codigo: '36024',
      descricao: 'SKOL ZERO',
      quantidade: 17,
      validade: '2026-12-31',
      dataColeta: '20/11/2026',
      bloco: 'B2',
      _atualizadoEm: '2026-11-20T19:00:00.000Z'
    }
  ];

  // Stale/partial Firestore snapshot missing 11/12/2026 and missing dataColeta/bloco on the 20/11/2026 item
  const staleFirestore = [
    {
      id: 'val_1795201200000_1',
      codigo: '36024',
      descricao: 'SKOL ZERO',
      quantidade: 17,
      validade: '31/12/2026',
      _atualizadoEm: '2026-11-20T18:00:00.000Z'
    }
  ];

  const merged = mergeValidadeListsPreservingAll([recoveredLocal as any, staleFirestore as any], 'demo');
  assert.equal(merged.length, 2);

  const item11 = merged.find(m => m.id === 'val_1797015600000_0');
  assert.ok(item11, 'Item from 11/12/2026 must be preserved');
  assert.equal(item11!.dataColeta, '11/12/2026');
  assert.equal(item11!.bloco, 'B1');

  const item20 = merged.find(m => m.id === 'val_1795201200000_1');
  assert.ok(item20);
  assert.equal(item20!.dataColeta, '20/11/2026');
  assert.equal(item20!.bloco, 'B2');
});

test('selection manager & applyRemoteSelectionIfNewer enforce monotonic timestamps and never leak adjusted items across dates', async () => {
  memStore.clear();
  const {
    saveSelectedValidadesKeys,
    getSelectedValidadesKeys,
    getSelectedValidadesUpdatedAt,
    batchToggleSelectionKeys,
    filterValidadesByActiveSelection
  } = await import('./fefoSelectionManager');
  const { applyRemoteSelectionIfNewer } = await import('./fefoCloudSync');

  // 1. Monotonic timestamp on rapid successive saves
  const t1 = saveSelectedValidadesKeys(new Set(['key_a']), 'demo');
  const t2 = saveSelectedValidadesKeys(new Set(['key_a', 'key_b']), 'demo');
  assert.ok(t2 > t1, `Expected t2 (${t2}) > t1 (${t1})`);
  assert.equal(getSelectedValidadesUpdatedAt('demo'), t2);

  // 2. Batch toggle updates in one atomic set
  const toggledOn = batchToggleSelectionKeys(new Set(['key_a']), ['key_b', 'key_c'], true);
  assert.deepEqual(Array.from(toggledOn).sort(), ['key_a', 'key_b', 'key_c']);
  const toggledOff = batchToggleSelectionKeys(toggledOn, ['key_a', 'key_c'], false);
  assert.deepEqual(Array.from(toggledOff), ['key_b']);

  // 3. Stale Firestore cache snapshot (older or missing timestamp or empty non-explicit) must NOT revert selection
  let callbackCalled = false;
  const rejectedStale = applyRemoteSelectionIfNewer(
    'demo',
    { selectedKeys: ['old_20_11_key'], updatedAtMs: t1 },
    () => { callbackCalled = true; }
  );
  assert.equal(rejectedStale, false);
  assert.equal(callbackCalled, false);

  const rejectedNoTs = applyRemoteSelectionIfNewer(
    'demo',
    { selectedKeys: ['old_20_11_key'] },
    () => { callbackCalled = true; }
  );
  assert.equal(rejectedNoTs, false);
  assert.equal(callbackCalled, false);

  const rejectedImplicitEmpty = applyRemoteSelectionIfNewer(
    'demo',
    { selectedKeys: [], updatedAtMs: t2 + 1000 },
    () => { callbackCalled = true; }
  );
  assert.equal(rejectedImplicitEmpty, false);

  // Newer remote timestamp DOES apply
  let appliedKeys: string[] = [];
  const acceptedNewer = applyRemoteSelectionIfNewer(
    'demo',
    { selectedKeys: ['new_11_12_key'], updatedAtMs: t2 + 500, updatedBy: 'Conferente' },
    (keys) => { appliedKeys = Array.from(keys); }
  );
  assert.equal(acceptedNewer, true);
  assert.deepEqual(appliedKeys, ['new_11_12_key']);
  assert.deepEqual(Array.from(getSelectedValidadesKeys('demo')), ['new_11_12_key']);

  // 4. Adjusted ("RECONTADO") items from 20/11/2026 must NOT leak when only 11/12/2026 is selected
  const allValidades: any[] = [
    {
      id: 'new_11_12_key',
      codigo: '18267',
      descricao: 'SODA',
      quantidade: 50,
      validade: '2027-01-10',
      dataColeta: '11/12/2026'
    },
    {
      id: 'old_20_11_recontado',
      codigo: '36024',
      descricao: 'SKOL ZERO',
      quantidade: 17,
      validade: '2026-12-31',
      dataColeta: '20/11/2026',
      _hasDashboardAdjustment: true
    }
  ];
  const filtered = filterValidadesByActiveSelection(allValidades as any, 'demo', new Set(['new_11_12_key']));
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'new_11_12_key');
});

test('QuotaExceededError on localStorage still preserves 127-key 11/12 selection, evicts redundant caches, and rejects stale 20/11 Firestore revert', async () => {
  memStore.clear();
  await import('../planosData');
  const {
    saveSelectedValidadesKeys,
    getSelectedValidadesKeys,
    getSelectedValidadesUpdatedAt
  } = await import('./fefoSelectionManager');
  const { applyRemoteSelectionIfNewer } = await import('./fefoCloudSync');

  // Seed redundant duplicate caches + stale 6-key selection under demo
  memStore.set('armazem_validades_demo', '[{"id":"dup1"}]');
  memStore.set('hybrid_col:demo:validades', '[{"id":"dup2"}]');
  const oldKeys = ['recontado_36024', 'recontado_22177', 'recontado_25837', 'recontado_8793', 'recontado_4293', 'recontado_18268'];
  const staleTs = saveSelectedValidadesKeys(new Set(oldKeys), 'demo');

  // Simulate Chrome 5MB QuotaExceededError while redundant caches exist
  const origSetItem = (globalThis as any).localStorage.setItem;
  (globalThis as any).localStorage.setItem = (k: string, v: string) => {
    if (memStore.has('armazem_validades_demo') || memStore.has('hybrid_col:demo:validades')) {
      const err: any = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
    memStore.set(k, String(v));
  };

  try {
    const keys1112 = Array.from({ length: 127 }, (_, idx) => `val_1112_${idx}_2026-12-11`);
    const nextTs = saveSelectedValidadesKeys(new Set(keys1112), 'emp_dono');

    assert.ok(nextTs > staleTs);
    // Redundant caches must have been evicted automatically
    assert.equal(memStore.has('armazem_validades_demo'), false);
    assert.equal(memStore.has('hybrid_col:demo:validades'), false);

    // Both emp_dono and demo must return the 127 selected keys
    assert.equal(getSelectedValidadesKeys('emp_dono').size, 127);
    assert.equal(getSelectedValidadesKeys('demo').size, 127);
    assert.equal(getSelectedValidadesUpdatedAt('demo'), nextTs);

    // Even if localStorage.setItem permanently throws QuotaExceededError afterward, in-memory mirror must prevail
    (globalThis as any).localStorage.setItem = () => {
      const err: any = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    };

    const moreKeys = [...keys1112, 'val_1112_extra_2026-12-11'];
    const memOnlyTs = saveSelectedValidadesKeys(new Set(moreKeys), 'emp_dono');
    assert.ok(memOnlyTs > nextTs);
    assert.equal(getSelectedValidadesKeys('demo').size, 128);

    // Stale 6-key Firestore snapshot (no timestamp or older timestamp) must be rejected
    let reverted = false;
    assert.equal(
      applyRemoteSelectionIfNewer('emp_dono', { selectedKeys: oldKeys, updatedAtMs: staleTs }, () => { reverted = true; }),
      false
    );
    assert.equal(
      applyRemoteSelectionIfNewer('demo', { selectedKeys: oldKeys }, () => { reverted = true; }),
      false
    );
    assert.equal(reverted, false);
    assert.equal(getSelectedValidadesKeys('emp_dono').size, 128);
  } finally {
    (globalThis as any).localStorage.setItem = origSetItem;
  }
});

test('annual FEFO break consolidation groups by dataColeta across all 12 months, isolates Picking from Estoque x Estoque, and highlights current month', async () => {
  memStore.clear();
  await import('../planosData');
  const {
    MESES_ANO,
    syncFefoBreakHistoryFromValidades,
    updateFefoBreakStatus,
    getMonthlyFefoBreakSummary,
    getCurrentMonthKey
  } = await import('./fefoHistoricoQuebrasManager');
  const { initRealtimeWifiStore, recoverValidadesFromDisk, getWifiChannelItems } = await import('../server/realtimeWifiStore');

  assert.equal(MESES_ANO.length, 12);
  assert.equal(getCurrentMonthKey(new Date('2026-12-15T12:00:00Z')), '12');

  // Controlled multi-month dataset testing Estoque x Estoque vs Estoque x Picking + cross-date isolation
  const syntheticValidades: any[] = [
    // Janeiro: Picking break ONLY (should NOT leak into Estoque x Estoque)
    { id: 'v1', codigo: '019321', descricao: 'GUARANA', rua: 'A', bloco: 'B1', quantidade: 100, validade: '2027-01-10', dataColeta: '15/01/2026' },
    { id: 'v2', codigo: '19321', descricao: 'GUARANA', rua: 'PICKING', bloco: 'ÁREA PICKING', quantidade: 20, validade: '2027-03-10', dataColeta: '15/01/2026' },
    // Dezembro (Mês Atual): Estoque x Estoque break AND Estoque x Picking break
    { id: 'v3', codigo: '29845', descricao: 'SPATEN', rua: 'B', bloco: 'B4', quantidade: 40, validade: '2027-01-05', dataColeta: '11/12/2026' },
    { id: 'v4', codigo: '29845', descricao: 'SPATEN', rua: 'B', bloco: 'B1', quantidade: 50, validade: '2027-03-05', dataColeta: '11/12/2026' },
    { id: 'v5', codigo: '29845', descricao: 'SPATEN', rua: 'PICKING', bloco: 'ÁREA PICKING', quantidade: 10, validade: '2027-04-01', dataColeta: '11/12/2026' }
  ];

  const synced = syncFefoBreakHistoryFromValidades(syntheticValidades, 'annual_test_co', true);
  const estEst = synced.filter(i => i.tipo === 'ESTOQUE_X_ESTOQUE');
  const estPick = synced.filter(i => i.tipo === 'ESTOQUE_X_PICKING');

  // Picking from Jan must NOT contaminate Estoque x Estoque
  assert.equal(estEst.some(i => i.dataIdentificacao === '15/01/2026'), false);
  // Estoque x Estoque in Dezembro must have valid diasInversao > 0 and prices
  const decEst = estEst.find(i => i.dataIdentificacao === '11/12/2026');
  assert.ok(decEst, 'Expected Estoque x Estoque break in 11/12/2026');
  assert.ok(decEst!.diasInversao > 30);
  assert.ok(decEst!.valorRiscoRS > 0);
  assert.equal(decEst!.validadeMaisVelho, '05/01/2027');

  // Save a manual tratativa and ensure re-syncing preserves it
  updateFefoBreakStatus(decEst!.id, 'concluido', 'Giro concluído no turno manhã', 'MARIVALDO ARTUR ALVES', '12/12/2026 09:00', 'annual_test_co');
  const resynced = syncFefoBreakHistoryFromValidades(syntheticValidades, 'annual_test_co', true);
  const decEstAfter = resynced.find(i => i.id === decEst!.id);
  assert.equal(decEstAfter?.status, 'concluido');
  assert.equal(decEstAfter?.observacao, 'Giro concluído no turno manhã');

  const summaryEst = getMonthlyFefoBreakSummary(resynced.filter(i => i.tipo === 'ESTOQUE_X_ESTOQUE'), new Date('2026-12-15T12:00:00Z'));
  assert.equal(summaryEst.length, 12);
  assert.equal(summaryEst[11].key, '12');
  assert.equal(summaryEst[11].isCurrentMonth, true);
  assert.equal(summaryEst[11].total, 1);
  assert.equal(summaryEst[11].concluidos, 1);

  const summaryPick = getMonthlyFefoBreakSummary(estPick, new Date('2026-12-15T12:00:00Z'));
  assert.equal(summaryPick.length, 12);
  assert.equal(summaryPick[0].total, 1);
  assert.equal(summaryPick[11].total, 2);

  // Validate against real recovered public/banco-dados snapshot
  await initRealtimeWifiStore();
  const srcRoot = path.resolve(process.cwd(), 'public', 'banco-dados');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'banco-dados-fefo-annual-'));
  try {
    await fs.cp(srcRoot, tmpRoot, { recursive: true });
    await recoverValidadesFromDisk(tmpRoot, 'real_annual_co');
    const { items: realValidades } = await getWifiChannelItems('validades', 'real_annual_co');
    const realBreaks = syncFefoBreakHistoryFromValidades(realValidades as any, 'real_annual_co', true);

    const realEstMonthly = getMonthlyFefoBreakSummary(
      realBreaks.filter(i => i.tipo === 'ESTOQUE_X_ESTOQUE'),
      new Date('2026-12-15T12:00:00Z')
    );
    const realPickMonthly = getMonthlyFefoBreakSummary(
      realBreaks.filter(i => i.tipo === 'ESTOQUE_X_PICKING'),
      new Date('2026-12-15T12:00:00Z')
    );

    assert.equal(realEstMonthly.length, 12);
    assert.equal(realPickMonthly.length, 12);
    // December (Mês Atual) must have real breaks in both modalities and zero PICKING leakage in Est x Est
    assert.ok(realEstMonthly[11].total > 0, 'Expected real Estoque x Estoque breaks in Dezembro');
    assert.ok(realPickMonthly[11].total > 0, 'Expected real Estoque x Picking breaks in Dezembro');
    const decEstItems = realBreaks.filter(i => i.tipo === 'ESTOQUE_X_ESTOQUE' && i.dataIdentificacao.endsWith('/12/2026'));
    assert.equal(
      decEstItems.some(i => i.posicaoOrigem.toUpperCase().includes('PICKING') || i.posicaoDestino.toUpperCase().includes('PICKING')),
      false,
      'PICKING rows must never leak into Estoque x Estoque'
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});



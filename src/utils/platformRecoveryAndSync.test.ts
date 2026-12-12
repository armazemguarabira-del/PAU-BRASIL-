import test from 'node:test';
import assert from 'node:assert/strict';

// Minimal browser globals polyfill for Node unit tests
const memStorage = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
  setItem: (k: string, v: string) => {
    memStorage.set(k, String(v));
  },
  removeItem: (k: string) => {
    memStorage.delete(k);
  },
  clear: () => {
    memStorage.clear();
  }
};

(globalThis as any).localStorage = mockLocalStorage;
if (!(globalThis as any).window) {
  (globalThis as any).window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  };
}
if (!(globalThis as any).Event) {
  (globalThis as any).Event = class Event {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  };
}
if (!(globalThis as any).CustomEvent) {
  (globalThis as any).CustomEvent = class CustomEvent extends (globalThis as any).Event {
    detail: any;
    constructor(type: string, opts?: { detail?: any }) {
      super(type);
      this.detail = opts?.detail;
    }
  };
}

import {
  saveManualQuebraRecord,
  getUnifiedQuebrasSync,
  updateQuebraRecordInStore,
  deleteQuebraRecordFromStore
} from './quebrasUnifiedStore';
import { filterHistoryForUser } from './historyFilter';
import { getStoredAderenciaHistorico, getStoredAuditoriaGiro } from './fefoAderenciaHistorico';
import { getFefoBreakHistory } from './fefoHistoricoQuebrasManager';
import { getProductConversionData, saveShelfItem, saveShelfItemWithSync, updateShelfDespejoStatus, removerShelfItem, getStoredShelfItems } from './pncManager';
import { getPlatformDespejoForPrejuizo } from './pacotePrejuizoManager';
import { getValidadeUniqueId } from '../components/ValidadesRecolhidasModal';
import { filterValidadesByActiveSelection, saveSelectedValidadesKeys } from './fefoSelectionManager';
import { sanitizeData, auditJsonSecurity } from '../security/JsonSecuritySanitizer';
import { autoAssignRoleFromCargo } from './permissions';

test('quebrasUnifiedStore saves locally, edits, and deletes with persistent tombstones', () => {
  mockLocalStorage.clear();
  const cid = 'test-company-q1';

  saveManualQuebraRecord(
    {
      id: 'q-local-1',
      _docId: 'q-local-1',
      empresaId: cid,
      data: '03/12/2026',
      dataISO: '2026-12-03',
      codProduto: '4293',
      descricao: 'PEPSI BLACK PET 200ML SH C/12',
      lote: 'L999',
      tipoQuebra: 'Garrafa Quebrada',
      quantidade: 15,
      hlPerdido: 0.03,
      operador: 'JOSÉ CARLOS DA SILVA',
      local: 'Baia 01',
      motivo: 'Avaria movimentação'
    } as any,
    cid
  );

  const listAfterAdd = getUnifiedQuebrasSync({ empresaId: cid, includeOfficial: false });
  const found = listAfterAdd.find(r => r.id === 'q-local-1' || r._docId === 'q-local-1');
  assert.ok(found, 'Newly saved breakage record must be listed immediately');
  assert.equal(found!.quantidade, 15);

  updateQuebraRecordInStore('q-local-1', { quantidade: 22 }, cid);
  const listAfterEdit = getUnifiedQuebrasSync({ empresaId: cid, includeOfficial: false });
  const edited = listAfterEdit.find(r => r.id === 'q-local-1' || r._docId === 'q-local-1');
  assert.equal(edited?.quantidade, 22);

  deleteQuebraRecordFromStore('q-local-1', cid);
  const listAfterDelete = getUnifiedQuebrasSync({ empresaId: cid, includeOfficial: false });
  const deleted = listAfterDelete.find(r => r.id === 'q-local-1' || r._docId === 'q-local-1');
  assert.equal(deleted, undefined, 'Deleted breakage record must remain excluded');
});

test('historyFilter matches accents and parenthetical job role labels', () => {
  const rows = [
    { id: '1', operador: 'JOSÉ CARLOS DA SILVA (Ajudante)', dataISO: '2026-10-01', qtd: 5 },
    { id: '2', operador: 'OUTRO COLABORADOR', dataISO: '2026-10-01', qtd: 2 },
    { id: '3', operador: 'OUTRO COLABORADOR', dataISO: '2026-12-02', qtd: 1 },
    { id: '4', operador: 'TERCEIRO', dataISO: '2026-12-03', qtd: 1 }
  ];
  const filtered = filterHistoryForUser(rows as any, { nome: 'Jose Carlos da Silva', papel: 'ajudante' } as any);
  assert.equal(filtered.some(r => r.id === '1'), true, 'Older accented/role-suffixed row belonging to current operator must be kept');
  assert.equal(filtered.some(r => r.id === '2'), false, 'Older row belonging to another operator should be excluded outside 2-day window');
});

test('FEFO adherence and breakage stores return empty arrays on clean workspace without synthetic seeds', () => {
  mockLocalStorage.clear();
  const cid = 'clean-company';
  assert.deepEqual(getStoredAderenciaHistorico(cid), []);
  assert.deepEqual(getStoredAuditoriaGiro(cid), []);
  assert.deepEqual(getFefoBreakHistory(cid), []);
});

test('getProductConversionData ignores sticky Produto 1 placeholder and resolves catalog SKU description', () => {
  mockLocalStorage.clear();
  const res = getProductConversionData('19321', 'Produto 1', 'demo');
  assert.equal(res.encontradoNoCadastro, true);
  assert.notEqual(res.descricao, 'Produto 1');
  assert.match(res.descricao.toUpperCase(), /GUARANA|GUARANÁ/);
});

test('Shelf saveShelfItem preserves distinct entries and removerShelfItem persists deletions', () => {
  mockLocalStorage.clear();
  const cid = 'shelf-test-co';
  localStorage.setItem(`armazem_shelf_items_v2_${cid}`, JSON.stringify([]));

  const itemA = saveShelfItem({ data: '2026-12-03', codigo: '4293', quantidadeUnidades: 24, lote: 'L1' }, cid);
  const itemB = saveShelfItem({ data: '2026-12-03', codigo: '4293', quantidadeUnidades: 24, lote: 'L2' }, cid);

  let items = getStoredShelfItems(cid);
  assert.equal(items.length, 2, 'Two distinct Shelf entries on same day/SKU/qty must both persist');

  removerShelfItem(itemA.id, cid);
  items = getStoredShelfItems(cid);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, itemB.id);
});

test('getValidadeUniqueId is deterministic regardless of array index and filterValidadesByActiveSelection preserves selection', () => {
  mockLocalStorage.clear();
  const cid = 'val-sel-test';
  const rowA = { codigo: '4293', validade: '2026-12-20', bloco: 'Bloco B', localizacao: 'central', lote: 'LA', dataColeta: '01/12/2026', quantidade: 10 };
  const rowB = { codigo: '19321', validade: '2026-12-25', bloco: 'Bloco A', localizacao: 'picking', lote: 'LB', dataColeta: '01/12/2026', quantidade: 15 };

  const keyA0 = getValidadeUniqueId(rowA, 0);
  const keyA5 = getValidadeUniqueId(rowA, 5);
  assert.equal(keyA0, keyA5, 'Key must stay identical even if row position shifts');

  // Legacy saved key with _0 index suffix must still match rowA
  saveSelectedValidadesKeys(new Set([`${keyA0}_0`]), cid);
  const filtered = filterValidadesByActiveSelection([rowB as any, rowA as any], cid);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].codigo, '4293');
});

test('sanitizeData preserves cargo/carga/margem while stripping rg/cpf/senha and autoAssignRoleFromCargo resolves access roles', () => {
  const input = {
    matricula: 'G1149',
    nome: 'LUIZ EDUARDO SOUZA DE ARAUJO',
    cargo: 'Administrativo',
    cargaTotal: 120,
    margemLucro: 12,
    rg: '1234567',
    numeroRg: '98765',
    cpf: '11122233344',
    senha: 'Ambev10',
    accessToken: 'tok123'
  };
  const sanitized = sanitizeData(input);
  assert.equal(sanitized.cargo, 'Administrativo');
  assert.equal(sanitized.cargaTotal, 120);
  assert.equal(sanitized.margemLucro, 12);
  assert.equal((sanitized as any).rg, undefined);
  assert.equal((sanitized as any).numeroRg, undefined);
  assert.equal((sanitized as any).cpf, undefined);
  assert.equal((sanitized as any).senha, undefined);
  assert.equal((sanitized as any).accessToken, undefined);
  assert.equal(auditJsonSecurity(sanitized).passed, true);

  assert.equal(autoAssignRoleFromCargo('Administrativo'), 'admin');
  assert.equal(autoAssignRoleFromCargo('Conferente / Operacional'), 'conferente');
  assert.equal(autoAssignRoleFromCargo('Operador de Empilhadeira'), 'empilhador');
  assert.equal(autoAssignRoleFromCargo('Ajudante de Armazém'), 'ajudante');
});

test('Shelf saveShelfItem & saveShelfItemWithSync survive localStorage QuotaExceededError, sanitize NaN, update status and propagate to Pacote Prejuizo', async () => {
  mockLocalStorage.clear();
  const cid = 'shelf-quota-resilience';
  localStorage.setItem(`armazem_shelf_items_v2_${cid}`, JSON.stringify([]));

  const originalSetItem = mockLocalStorage.setItem;
  try {
    // Simulate silent QuotaExceededError wrapper (does not save to localStorage and does not throw)
    mockLocalStorage.setItem = (k: string, v: string) => {
      if (k === `armazem_shelf_items_v2_${cid}`) {
        return; // silently dropped write
      }
      originalSetItem(k, v);
    };

    const { item } = await saveShelfItemWithSync(
      {
        data: '2026-12-10',
        codigo: '4293',
        quantidadeUnidades: 36,
        precoUnitario: Number.NaN,
        fatorHectoPorUnidade: Number.NaN,
        lote: 'L_QUOTA_01',
        statusDespejo: 'Pendente'
      },
      cid,
      20
    );

    assert.ok(Number.isFinite(item.precoUnitario) && item.precoUnitario > 0, 'precoUnitario must fall back cleanly instead of NaN');
    assert.ok(Number.isFinite(item.hectolitros) && item.hectolitros > 0, 'hectolitros must compute cleanly instead of NaN');
    assert.ok(Number.isFinite(item.valorTotal) && item.valorTotal > 0, 'valorTotal must compute cleanly instead of NaN');

    const storedAfterQuota = getStoredShelfItems(cid);
    assert.equal(storedAfterQuota.some(s => s.id === item.id), true, 'New Shelf item must remain registered via memory mirror even when localStorage drops writes');

    const updated = updateShelfDespejoStatus(item.id, 'Concluído', 'Gestor FEFO', cid);
    assert.equal(updated?.statusDespejo, 'Concluído');
    assert.equal(updated?.executadoPor, 'Gestor FEFO');

    const prejuizoItems = getPlatformDespejoForPrejuizo(cid);
    assert.equal(prejuizoItems.some(p => p.id === item.id && p.quantidade === 36), true, 'New Shelf item must immediately appear in Pacote Prejuizo platform data');
  } finally {
    mockLocalStorage.setItem = originalSetItem;
  }
});

test('WQI strictly counts only ARMAZEM sector breakages and excludes DQI, Entrega (557/547/548) and Puxada (589) in March 2026', async () => {
  const {
    isWqiExclusion,
    isArmazemWqiSector,
    isQuebraMovimentacaoArmazem,
    isQuebraMovimentacao,
    getItemValorReal
  } = await import('../components/WqiTab');
  const { buildOfficialQuebrasRows } = await import('./retroactiveQuebrasParser');

  const dqiEntregaRow: any = {
    data: '12/03/2026',
    dataISO: '2026-03-12',
    area: 'ENTREGA',
    codQuebra: '557',
    motivo: 'DQI',
    quantidade: 246,
    valorTotal: 357.561
  };
  assert.equal(isWqiExclusion(dqiEntregaRow), true);
  assert.equal(isArmazemWqiSector(dqiEntregaRow), false);
  assert.equal(isQuebraMovimentacaoArmazem(dqiEntregaRow), false);
  assert.equal(isQuebraMovimentacao(dqiEntregaRow), false);

  const puxadaRow: any = {
    data: '12/04/2026',
    dataISO: '2026-04-12',
    area: 'PUXADA',
    codQuebra: '589',
    motivo: 'QUEBRA COM MOVIMENTAÇÃO',
    quantidade: 10,
    valorTotal: 100
  };
  assert.equal(isArmazemWqiSector(puxadaRow), false);
  assert.equal(isQuebraMovimentacaoArmazem(puxadaRow), false);

  const armazemRow: any = {
    data: '11/03/2026',
    dataISO: '2026-03-11',
    area: 'ARMAZEM',
    codQuebra: '539',
    motivo: 'QUEBRA COM MOVIMENTAÇÃO',
    quantidade: 72,
    valorTotal: 244.8
  };
  assert.equal(isWqiExclusion(armazemRow), false);
  assert.equal(isArmazemWqiSector(armazemRow), true);
  assert.equal(isQuebraMovimentacaoArmazem(armazemRow), true);
  assert.equal(isQuebraMovimentacao(armazemRow), true);

  // Verify exact March 2026 official dataset WQI totals: 4 ARMAZEM rows totaling R$ 283.61 (excluding 3 ENTREGA DQI rows totaling R$ 725.11)
  const officialRows = buildOfficialQuebrasRows('demo');
  const marchWqiRows = officialRows.filter(
    r => (r.dataISO || '').startsWith('2026-03') && isArmazemWqiSector(r) && !isWqiExclusion(r) && isQuebraMovimentacaoArmazem(r)
  );
  assert.equal(marchWqiRows.length, 4, 'March 2026 WQI must have strictly 4 Armazem rows (never 7 with Entrega DQI)');
  assert.equal(marchWqiRows.every(r => r.area === 'ARMAZEM'), true);
  const marchTotalRS = Math.round(marchWqiRows.reduce((sum, r) => sum + getItemValorReal(r), 0) * 100) / 100;
  assert.equal(marchTotalRS, 283.61, 'March 2026 WQI financial loss must be R$ 283.61 (excluding R$ 725.11 from DQI/Entrega)');
});

test('RGB catalog strictly matches all 21 RGB SKUs, computes packaging costs (1.66 / 2.68 / 0.66), filters by 1L/300/600, and builds monthly Valor + HL bars', async () => {
  const {
    RGB_CATALOG_ITEMS,
    getRgbItemSpec,
    matchesRgbFilter,
    calculateRgbSummary,
    buildMonthlyValorHlSeries
  } = await import('./rgbQuebrasUtils');

  assert.equal(RGB_CATALOG_ITEMS.length, 21, 'Official RGB spreadsheet contains exactly 21 SKUs');
  assert.equal(getRgbItemSpec({ codProduto: '2538', descricao: 'ANTARCTICA PILSEN 600ML' })?.custoEmbalagem, 1.66);
  assert.equal(getRgbItemSpec({ codProduto: '1743', descricao: 'ANTARCTICA PILSEN GFA VD 1L COM TTC' })?.grupoRgb, '1L');
  assert.equal(getRgbItemSpec({ codProduto: '1743', descricao: 'ANTARCTICA PILSEN GFA VD 1L COM TTC' })?.custoEmbalagem, 2.68);
  assert.equal(getRgbItemSpec({ codProduto: '13205', descricao: 'SKOL GFA VD 300ML CX C/23' })?.grupoRgb, '300');
  assert.equal(getRgbItemSpec({ codProduto: '13205', descricao: 'SKOL GFA VD 300ML CX C/23' })?.custoEmbalagem, 0.66);
  assert.equal(getRgbItemSpec({ codProduto: '9068', descricao: 'SKOL 350ML' }), null, 'Non-RGB items like SKOL 350ML must be excluded');

  const sampleRows: any[] = [
    { codProduto: '982', descricao: 'SKOL 600ML', quantidade: 10, valorTotal: 34.0, hlPerdido: 0.06, dataISO: '2026-02-10' },
    { codProduto: '29253', descricao: 'ORIGINAL GFA VD 1L', quantidade: 5, valorTotal: 25.0, hlPerdido: 0.05, dataISO: '2026-03-14' },
    { codProduto: '13201', descricao: 'BRAHMA LITRINHO', quantidade: 20, valorTotal: 30.0, hlPerdido: 0.06, dataISO: '2026-03-20' },
    { codProduto: '9068', descricao: 'SKOL 350ML', quantidade: 50, valorTotal: 120.0, hlPerdido: 0.175, dataISO: '2026-03-22' }
  ];

  const rgbOnlyRows = sampleRows.filter(r => matchesRgbFilter(r, true, 'TODOS'));
  assert.equal(rgbOnlyRows.length, 3);
  assert.equal(sampleRows.filter(r => matchesRgbFilter(r, true, '1L')).length, 1);
  assert.equal(sampleRows.filter(r => matchesRgbFilter(r, true, '300')).length, 1);
  assert.equal(sampleRows.filter(r => matchesRgbFilter(r, true, '600')).length, 1);

  const summaryAll = calculateRgbSummary(rgbOnlyRows, 'TODOS');
  // 10 * 1.66 + 5 * 2.68 + 20 * 0.66 = 16.6 + 13.4 + 13.2 = 43.20
  assert.equal(summaryAll.totalCustoEmbalagem, 43.2);
  assert.equal(summaryAll.byGroup['600'].custoEmbalagemTotal, 16.6);
  assert.equal(summaryAll.byGroup['1L'].custoEmbalagemTotal, 13.4);
  assert.equal(summaryAll.byGroup['300'].custoEmbalagemTotal, 13.2);

  const monthly = buildMonthlyValorHlSeries(rgbOnlyRows);
  assert.equal(monthly.length, 2);
  assert.equal(monthly[0].monthKey, '2026-02');
  assert.equal(monthly[0].monthLabel, 'Fev/26');
  assert.equal(monthly[0].valorRS, 34);
  assert.equal(monthly[0].volumeHL, 0.06);
  assert.equal(monthly[1].monthKey, '2026-03');
  assert.equal(monthly[1].monthLabel, 'Mar/26');
  assert.equal(monthly[1].valorRS, 55);
  assert.equal(monthly[1].volumeHL, 0.11);
  assert.equal(monthly[1].custoEmbalagemRgb, 26.6);
});

test('R&R mergeRrTasks keeps delegated tasks even when remote tarefas <= 50 and localStorage has existing history, and resolves status updates cleanly', async () => {
  mockLocalStorage.clear();
  const cid = 'emp_dono';
  const {
    generateUniqueRrTaskId,
    mergeRrTasks,
    dispatchRrTaskReliable,
    updateRrTaskReliable,
    deleteRrTaskReliable,
    readLocalRrTasks
  } = await import('./rrSyncService');
  const { markFirestoreQuotaExhausted, isFirestoreQuotaPaused, clearFirestoreQuotaPause } = await import('./firestoreQuotaGuard');
  const { isSameCollaborator } = await import('./colaboradorUtils');

  // Verify collision-proof IDs under rapid consecutive dispatches
  const ids = new Set<string>();
  const numIds = new Set<number>();
  for (let i = 0; i < 20; i++) {
    const gen = generateUniqueRrTaskId();
    assert.equal(ids.has(gen.docId), false);
    assert.equal(numIds.has(gen.id), false);
    assert.ok(gen.id > 1_000_000_000_000, 'Numeric ID must stay timestamp-scale instead of % 100000');
    ids.add(gen.docId);
    numIds.add(gen.id);
  }

  // Simulate pre-existing local tasks + only 1 remote/server delegated task (the exact <= 50 scenario that previously broke EmpilhadorPanel)
  const localHistory: any[] = [
    {
      id: 1700000001000,
      _docId: 'old_done_1',
      codigo: 982,
      descricao: 'SKOL 600ML',
      quantidade: 2,
      conferente: 'MATHEUS',
      operador: 'MARIVALDO',
      status: 'done',
      criadoEm: new Date(Date.now() - 3600_000).toISOString(),
      finalizadoEm: new Date(Date.now() - 3500_000).toISOString(),
      duracaoMin: 2
    }
  ];
  const singleDelegatedTask: any = {
    id: 1733999000123,
    _docId: 'rr_1733999000123_abc12',
    codigo: 4293,
    descricao: 'PEPSI BLACK PET 200ML SH C/12',
    quantidade: 4,
    conferente: 'GILSON ROSA DA SILVA',
    operador: 'RONILDO',
    status: 'pending',
    criadoEm: new Date().toISOString(),
    iniciadoEm: null,
    finalizadoEm: null,
    duracaoMin: null
  };

  const merged = mergeRrTasks([[singleDelegatedTask], [], localHistory], cid, 5);
  assert.equal(merged.length, 2, 'Delegated task must NEVER be discarded when total tasks <= 50');
  assert.ok(merged.some(t => t._docId === 'rr_1733999000123_abc12' && t.status === 'pending'));

  // Collaborator alias matching between Conferente selector and logged-in Empilhador profile
  assert.equal(isSameCollaborator('RONILDO', 'JOSE RONILDO DA SILVA'), true);
  assert.equal(isSameCollaborator('MARIVALDO', 'MARIVALDO ARTUR ALVES'), true);
  assert.equal(isSameCollaborator('PAULO PEREIRA', 'PAULO PEREIRA DA SILVA'), true);
  assert.equal(isSameCollaborator('TODOS', 'QUALQUER EMPILHADOR'), true);

  // Quota-exhausted dispatch & status transitions must still persist locally and queue cleanly
  markFirestoreQuotaExhausted(60_000);
  assert.equal(isFirestoreQuotaPaused(), true);

  const origFetch = (globalThis as any).fetch;
  (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({ success: true }) });
  try {
    const dispatched = await dispatchRrTaskReliable(
      {
        empresaId: cid,
        codigo: 19321,
        descricao: 'GUARANA ANTARCTICA 1L',
        quantidade: 3,
        conferente: 'MATHEUS',
        operador: 'MARIVALDO',
        status: 'pending',
        criadoEm: new Date().toISOString(),
        iniciadoEm: null,
        finalizadoEm: null,
        duracaoMin: null
      },
      cid
    );
    assert.equal(dispatched.quotaLimited, true);
    assert.equal(dispatched.deliveredViaServer, true);

    const localAfterDispatch = readLocalRrTasks(cid);
    assert.equal(localAfterDispatch.some(t => t._docId === dispatched.task._docId), true);

    // Empilhador starts & finishes -> Conferente merge keeps highest progression ('done' > 'in_progress' > 'pending')
    const { updatedTask } = await updateRrTaskReliable(
      dispatched.task,
      { status: 'in_progress', iniciadoEm: new Date().toISOString() },
      cid
    );
    const mergedWithStalePending = mergeRrTasks([[dispatched.task], [updatedTask]], cid, 5);
    assert.equal(mergedWithStalePending[0].status, 'in_progress');

    // Deletion writes persistent tombstone so stale snapshots cannot resurrect deleted item
    await deleteRrTaskReliable(updatedTask, cid);
    const mergedAfterDelete = mergeRrTasks([[updatedTask]], cid, 5);
    assert.equal(mergedAfterDelete.some(t => t._docId === updatedTask._docId), false);
  } finally {
    (globalThis as any).fetch = origFetch;
    clearFirestoreQuotaPause();
  }
});

test('Server rrTasksStore shares tasks across emp_dono and demo and updates/deletes atomically', async () => {
  const { upsertRrTasks, updateRrTaskById, deleteRrTaskById, getRrTasks } = await import('../server/rrTasksStore');
  const testDocId = `rr_test_${Date.now()}_unit`;
  await upsertRrTasks(
    [
      {
        id: Date.now(),
        _docId: testDocId,
        empresaId: 'emp_dono',
        codigo: 2538,
        descricao: 'ANTARCTICA PILSEN 600ML',
        quantidade: 2,
        conferente: 'MATHEUS',
        operador: 'PAULO PEREIRA',
        status: 'pending',
        criadoEm: new Date().toISOString()
      }
    ],
    'emp_dono'
  );

  const listDemo = await getRrTasks('demo');
  assert.equal(listDemo.tasks.some(t => t._docId === testDocId), true, 'emp_dono and demo must share normalized bucket');

  await updateRrTaskById(testDocId, { status: 'in_progress', iniciadoEm: new Date().toISOString() }, 'demo');
  const afterUpdate = await getRrTasks('emp_dono');
  assert.equal(afterUpdate.tasks.find(t => t._docId === testDocId)?.status, 'in_progress');

  await deleteRrTaskById(testDocId, 'demo');
  const afterDelete = await getRrTasks('demo');
  assert.equal(afterDelete.tasks.some(t => t._docId === testDocId), false);
});

test('Hybrid Wi-Fi realtimeWifiStore and realtimeWifiClient sync all channels, preserve progress, honor tombstones, and discover LAN info', async () => {
  const {
    upsertWifiChannelItems,
    deleteWifiChannelItem,
    getWifiChannelItems,
    getAllWifiChannelsSnapshot,
    getLocalWifiNetworkInfo
  } = await import('../server/realtimeWifiStore');
  const {
    mergeChannelArrays,
    pushWifiChannelUpsert,
    flushPendingWifiOps
  } = await import('./realtimeWifiClient');

  const itemId = `tmr_wifi_test_${Date.now()}`;
  await upsertWifiChannelItems(
    'tmr_demands',
    [
      {
        id: itemId,
        carreta: 'RLT5J54',
        operadorDesignado: 'MARIVALDO',
        status: 'pending',
        criadoEm: new Date().toISOString()
      }
    ],
    'emp_dono'
  );

  // Stale pending snapshot must NEVER overwrite completed ('done') status
  const mergedProgress = mergeChannelArrays(
    'tmr_demands',
    [{ id: itemId, status: 'done', finalizadoEm: new Date().toISOString() }],
    [{ id: itemId, status: 'pending', criadoEm: new Date().toISOString() }],
    [],
    'demo'
  );
  assert.equal(mergedProgress[0].status, 'done');

  const srvSnap = await getAllWifiChannelsSnapshot('demo');
  assert.equal(srvSnap.channels.tmr_demands.items.some((x: any) => x.id === itemId), true);

  await deleteWifiChannelItem('tmr_demands', itemId, 'demo');
  const afterDel = await getWifiChannelItems('tmr_demands', 'demo');
  assert.equal(afterDel.items.some((x: any) => x.id === itemId), false);
  assert.equal(afterDel.deletedIds.includes(itemId), true);

  // Offline queueing -> online flush
  mockLocalStorage.clear();
  const origFetch = (globalThis as any).fetch;
  (globalThis as any).fetch = async () => {
    throw new Error('Offline Wi-Fi drop');
  };
  const pushedOffline = await pushWifiChannelUpsert('quebras', [{ id: 'q_wifi_1', quantidade: 3 }], 'demo');
  assert.equal(pushedOffline, false);

  let flushedRequests = 0;
  (globalThis as any).fetch = async () => {
    flushedRequests++;
    return { ok: true, json: async () => ({ success: true }) };
  };
  await flushPendingWifiOps('demo');
  assert.equal(flushedRequests, 1);
  (globalThis as any).fetch = origFetch;

  const netInfo = getLocalWifiNetworkInfo(3000);
  assert.equal(netInfo.port, 3000);
  assert.ok(Array.isArray(netInfo.channels) && netInfo.channels.includes('tmr_production'));
});


import test from 'node:test';
import assert from 'node:assert/strict';
import {
  enqueueWriteAheadOperation,
  PLATFORM_WAL_QUEUE_PREFIX,
  readWalQueue,
  recordRepackMutationWithGuardian,
  runAllPlatformAgentsCycle,
  runIntegrityRecoveryAgent,
  runProductivityAuditorAgent,
  runStorageQuotaGuardianAgent,
  runWriteGuardianAgent
} from './platformAgents';
import {
  createIdleTimerState,
  finishRepackProduction,
  saveActiveTimerState,
  saveProductionSessionsLocal,
  startRepackProduction
} from '../utils/repackProductionTimer';
import {
  deleteWifiChannelItem,
  getUnifiedRepackSnapshot,
  getWifiChannelItems,
  normalizeWifiEmpresaId,
  upsertWifiChannelItems
} from '../server/realtimeWifiStore';
import { startWifiRealtimeBridge } from '../utils/realtimeWifiClient';
import { RepackRow } from '../types';

function createMemoryStorageEnv() {
  const store: Record<string, string> = {};
  const dispatched: any[] = [];
  const listeners = new Map<string, Set<any>>();

  const localStorageMock = {
    get length() {
      return Object.keys(store).length;
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      store[k] = String(v);
    },
    removeItem: (k: string) => {
      delete store[k];
    },
    clear: () => {
      for (const k of Object.keys(store)) delete store[k];
    }
  };

  (globalThis as any).localStorage = localStorageMock;
  (globalThis as any).window = {
    localStorage: localStorageMock,
    dispatchEvent: (ev: any) => {
      dispatched.push(ev);
      return true;
    },
    addEventListener: (name: string, cb: any) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(cb);
    },
    removeEventListener: (name: string, cb: any) => {
      listeners.get(name)?.delete(cb);
    },
    setInterval: () => 1,
    clearInterval: () => {}
  };
  (globalThis as any).CustomEvent = class {
    type: string;
    detail: any;
    constructor(type: string, init?: any) {
      this.type = type;
      this.detail = init?.detail;
    }
  };

  return { store, dispatched };
}

test('Agente 1 (Guardião de Gravação): enfileira na WAL quando offline e confirma/descarrega ao reconectar', async () => {
  const { store } = createMemoryStorageEnv();
  const prevFetch = globalThis.fetch;

  try {
    // Simula queda de rede durante lançamento do colaborador
    (globalThis as any).fetch = async () => {
      throw new Error('Network unreachable');
    };

    const row: RepackRow = {
      id: 'wal_test_row_1',
      _docId: 'wal_test_row_1',
      empresaId: 'emp_dono',
      data: '17/12/2026',
      dataISO: '2026-12-17',
      embalagem: 'LATA 350',
      quantidade: 24,
      inicio: '08:00:00',
      fim: '09:00:00',
      duracao: '01:00:00',
      meta: '00:05:30',
      resultado: '🟢 META BATIDA',
      operador: 'Carlos Mendes'
    };

    const resOffline = await recordRepackMutationWithGuardian({
      op: 'upsert',
      empresaId: 'emp_dono',
      row
    });

    assert.equal(resOffline.savedLocally, true);
    assert.equal(resOffline.deliveredServer, false);
    assert.equal(resOffline.queuedForRetry, true);

    // Deve ter normalizado para 'demo' e salvo na fila WAL e no bucket manual
    const wal = readWalQueue('demo');
    assert.equal(wal.length, 1);
    assert.equal(wal[0].op, 'upsert');
    assert.ok(store[`${PLATFORM_WAL_QUEUE_PREFIX}demo`]);
    const savedManual = JSON.parse(store['repack_manual_entries_demo']);
    assert.equal(savedManual.length, 1);
    assert.equal(savedManual[0].operador, 'Carlos Mendes');

    // Agora simula reconexão do servidor respondendo 200 OK
    let postCount = 0;
    (globalThis as any).fetch = async (url: string) => {
      if (String(url).includes('/api/repack')) {
        postCount++;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ items: [], deletedIds: [] }), { status: 200 });
    };

    const guardian = await runWriteGuardianAgent('emp_dono');
    assert.equal(guardian.flushedCount, 1);
    assert.equal(guardian.pendingCount, 0);
    assert.equal(postCount, 1);
    assert.equal(guardian.report.health, 'ativo');
    assert.equal(readWalQueue('demo').length, 0);

    // Enfileiramento direto de exclusão também funciona e limpa após sucesso
    enqueueWriteAheadOperation({
      op: 'delete',
      channel: 'repack',
      empresaId: 'all',
      itemId: 'wal_test_row_1'
    });
    assert.equal(readWalQueue('demo').length, 1);
    const guardianDel = await runWriteGuardianAgent('all');
    assert.equal(guardianDel.flushedCount, 1);
    assert.equal(guardianDel.pendingCount, 0);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Agente 2 & Store Servidor: normaliza tenant emp_dono/all -> demo, persiste canais Repack e gera snapshot unificado', async () => {
  assert.equal(normalizeWifiEmpresaId('emp_dono'), 'demo');
  assert.equal(normalizeWifiEmpresaId('all'), 'demo');
  assert.equal(normalizeWifiEmpresaId(''), 'demo');
  assert.equal(normalizeWifiEmpresaId('filial_sul'), 'filial_sul');

  const testTenant = 'test_repack_agents_suite';
  const testRowId = `unit_repack_row_${Date.now()}`;
  const testSessionId = `unit_repack_sess_${Date.now()}`;

  await upsertWifiChannelItems(
    'repack',
    [
      {
        id: testRowId,
        _docId: testRowId,
        data: '17/12/2026',
        dataISO: '2026-12-17',
        embalagem: 'PET 2L',
        quantidade: 30,
        inicio: '10:00:00',
        fim: '11:00:00',
        duracao: '01:00:00',
        operador: '  João Pedro  '
      }
    ],
    testTenant
  );

  await upsertWifiChannelItems(
    'repack_production',
    [
      {
        id: testSessionId,
        empresaId: testTenant,
        operador: 'João Pedro',
        dataISO: '2026-12-17',
        startMs: 1797501600000,
        endMs: 1797505200000,
        pausedTotalMs: 0,
        netSeconds: 3600,
        pauses: [],
        createdAt: new Date().toISOString()
      }
    ],
    testTenant
  );

  const snap = await getUnifiedRepackSnapshot(testTenant);
  assert.equal(snap.empresaId, testTenant);
  const foundRow = snap.rows.find((r: any) => r.id === testRowId);
  assert.ok(foundRow);
  assert.equal(foundRow.operador, 'João Pedro');
  assert.equal(foundRow.quantidade, 30);
  assert.ok(snap.sessions.find((s: any) => s.id === testSessionId));

  // Remoção cria tombstone e exclui dos itens ativos
  await deleteWifiChannelItem('repack', testRowId, testTenant);
  await deleteWifiChannelItem('repack_production', testSessionId, testTenant);
  const afterDel = await getWifiChannelItems('repack', testTenant);
  assert.equal(afterDel.items.some((r: any) => r.id === testRowId), false);
  assert.equal(afterDel.deletedIds.includes(testRowId), true);
});

test('Agente 3 (Auditor de Produtividade Repack): reconcilia operador com acento/caixa diferente e detecta cronômetro sem caixas', () => {
  const { store } = createMemoryStorageEnv();
  const targetDate = '2026-12-17';

  // Operador 1: "José Silva" registrou 40 caixas, porém nome no cronômetro está sem acento "JOSE SILVA"
  const manualRows: RepackRow[] = [
    {
      id: 'audit_row_1',
      _docId: 'audit_row_1',
      empresaId: 'demo',
      data: '17/12/2026',
      dataISO: targetDate,
      embalagem: 'LATA 350',
      quantidade: 40,
      inicio: '08:00:00',
      fim: '10:00:00',
      duracao: '02:00:00',
      meta: '00:05:30',
      resultado: '🟢 META BATIDA',
      operador: 'José Silva'
    }
  ];
  store['repack_manual_entries_demo'] = JSON.stringify(manualRows);

  const baseMs = new Date(`${targetDate}T08:00:00`).getTime();
  const s1 = startRepackProduction(createIdleTimerState('demo', 'JOSE SILVA', baseMs), baseMs);
  const f1 = finishRepackProduction(s1, baseMs + 2 * 3600 * 1000);

  // Operador 2: "Marcos Lima" finalizou 1h de cronômetro mas esqueceu de lançar as caixas na tabela
  const s2 = startRepackProduction(createIdleTimerState('demo', 'Marcos Lima', baseMs), baseMs);
  const f2 = finishRepackProduction(s2, baseMs + 3600 * 1000);

  saveProductionSessionsLocal('demo', [f1.session!, f2.session!]);

  const audit = runProductivityAuditorAgent('emp_dono', targetDate);
  assert.equal(audit.collaboratorAudits.length, 2);

  const joseAudit = audit.collaboratorAudits.find(a => a.operador.toUpperCase().includes('JOS'));
  assert.ok(joseAudit);
  assert.equal(joseAudit.caixasHoje, 40);
  assert.equal(joseAudit.minutosAtivos, 120);
  assert.equal(joseAudit.skuPorHora, 20.0);
  assert.equal(joseAudit.atingiuMeta, true);
  assert.equal(joseAudit.statusAuditoria, 'conforme');

  const marcosAudit = audit.collaboratorAudits.find(a => a.operador === 'Marcos Lima');
  assert.ok(marcosAudit);
  assert.equal(marcosAudit.caixasHoje, 0);
  assert.equal(marcosAudit.statusAuditoria, 'sem_caixas_no_cronometro');
  assert.equal(audit.findings.length >= 1, true);
  assert.equal(audit.report.health, 'alerta');
});

test('Agente 4 (Integridade & Recuperação): consolida chaves emp_dono/all, corrige turno pós-meia-noite e recupera do servidor', async () => {
  const { store } = createMemoryStorageEnv();
  const prevFetch = globalThis.fetch;

  try {
    // Registro legado em emp_dono sem dataISO e com virada após meia-noite (23:30 -> 00:30 = 01:00:00)
    store['repack_manual_entries_emp_dono'] = JSON.stringify([
      {
        id: 'legacy_midnight_row',
        data: '16/12/2026',
        embalagem: 'GARRAFA 600',
        quantidade: 25,
        inicio: '23:30:00',
        fim: '00:30:00',
        duracao: '00:00:00',
        operador: 'Ana Paula'
      }
    ]);

    // Servidor possui 1 registro adicional que foi perdido localmente
    (globalThis as any).fetch = async (url: string) => {
      if (String(url).includes('/api/repack/unified')) {
        return new Response(
          JSON.stringify({
            empresaId: 'demo',
            rows: [
              {
                id: 'server_recovered_row',
                _docId: 'server_recovered_row',
                empresaId: 'demo',
                data: '17/12/2026',
                dataISO: '2026-12-17',
                embalagem: 'LATA 350',
                quantidade: 18,
                inicio: '09:00:00',
                fim: '09:30:00',
                duracao: '00:30:00',
                operador: 'Lucas Alves'
              }
            ],
            sessions: [],
            activeTimers: [],
            validades: []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ items: [], deletedIds: [] }), { status: 200 });
    };

    const recovery = await runIntegrityRecoveryAgent('emp_dono');
    assert.equal(recovery.migratedKeys, 1);
    assert.equal(recovery.recoveredFromServer, 1);
    assert.equal(store['repack_manual_entries_emp_dono'], undefined);

    const consolidated: RepackRow[] = JSON.parse(store['repack_manual_entries_demo']);
    assert.equal(consolidated.length, 2);

    const midnightRow = consolidated.find(r => r.id === 'legacy_midnight_row');
    assert.ok(midnightRow);
    assert.equal(midnightRow.dataISO, '2026-12-16');
    assert.equal(midnightRow.duracao, '01:00:00');
    assert.equal(midnightRow.empresaId, 'demo');

    const srvRow = consolidated.find(r => r.id === 'server_recovered_row');
    assert.ok(srvRow);
    assert.equal(srvRow.operador, 'Lucas Alves');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Agente 5 (Saúde de Armazenamento & Cota) + Ciclo Completo dos 5 Agentes preservam registros críticos e removem cache inchado', async () => {
  const { store, dispatched } = createMemoryStorageEnv();
  const prevFetch = globalThis.fetch;

  try {
    (globalThis as any).fetch = async () =>
      new Response(JSON.stringify({ items: [], deletedIds: [], rows: [], sessions: [], activeTimers: [], validades: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    // Simula cache redundante repack_rows_* inchado (~200KB) junto com dados críticos de produtividade
    store['repack_rows_demo'] = 'x'.repeat(100_000);
    store['repack_rows_emp_dono'] = 'y'.repeat(100_000);
    store['repack_manual_entries_demo'] = JSON.stringify([
      {
        id: 'keep_safe_1',
        data: '17/12/2026',
        dataISO: '2026-12-17',
        embalagem: 'LATA 269',
        quantidade: 22,
        inicio: '08:00:00',
        fim: '09:00:00',
        duracao: '01:00:00',
        operador: 'Rafael Costa'
      }
    ]);
    saveActiveTimerState(
      startRepackProduction(createIdleTimerState('demo', 'Rafael Costa', Date.now()), Date.now())
    );

    const storageRes = runStorageQuotaGuardianAgent('demo');
    assert.ok(storageRes.reclaimedBytes >= 400_000);
    assert.equal(store['repack_rows_demo'], undefined);
    assert.equal(store['repack_rows_emp_dono'], undefined);
    // Dados manuais críticos NUNCA podem ser removidos
    assert.ok(store['repack_manual_entries_demo']);

    const fullCycle = await runAllPlatformAgentsCycle('demo', { referenceDateISO: '2026-12-17' });
    assert.equal(fullCycle.agents.length, 5);
    assert.deepEqual(
      fullCycle.agents.map(a => a.id),
      ['write_guardian', 'realtime_sync', 'productivity_auditor', 'integrity_recovery', 'storage_quota_guardian']
    );
    assert.equal(fullCycle.collaboratorAudits.length >= 1, true);
    assert.ok(dispatched.some(ev => ev?.type === 'platform-agents-updated'));
  } finally {
    try {
      startWifiRealtimeBridge('demo')();
    } catch (_) {}
    globalThis.fetch = prevFetch;
  }
});

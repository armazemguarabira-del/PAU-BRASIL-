import test from 'node:test';
import assert from 'node:assert/strict';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, val: string) => {
      store.set(key, String(val));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (idx: number) => Array.from(store.keys())[idx] ?? null,
    get length() {
      return store.size;
    }
  };
}

const g = globalThis as any;
if (!g.localStorage) {
  g.localStorage = createMemoryStorage();
}
if (!g.window) {
  g.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  };
}
if (!g.CustomEvent) {
  g.CustomEvent = class CustomEvent {
    type: string;
    detail: any;
    constructor(type: string, init?: { detail?: any }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
}
if (!g.Event) {
  g.Event = class Event {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  };
}

test('pnpCollaboratorUtils accumulates TMR Carregamento/Descarregamento and Demandas strictly per operator without synthetic fallback inflation', async () => {
  const ls = g.localStorage as ReturnType<typeof createMemoryStorage>;
  ls.clear();

  const {
    getAllCollaboratorsPnpSummary,
    getCollaboratorPnpSummary,
    invalidatePnpSummaryCache
  } = await import('./pnpCollaboratorUtils');

  const empresaId = 'test_emp_pnp';

  // Seed Timer TMR sessions for Marivaldo (Carregamento 80m + Descarregamento 100m -> avg 90m <= 105m)
  // and Paulo Pereira (Carregamento 120m -> > 105m)
  const tmrSessions = [
    {
      id: 'sess_m1',
      empresaId,
      operador: 'MARIVALDO',
      dataISO: '2026-12-01',
      tipoProcesso: 'Carregamento',
      carreta: 'RLT5J54',
      startMs: new Date('2026-12-01T08:00:00').getTime(),
      endMs: new Date('2026-12-01T09:20:00').getTime(),
      startTimeStr: '08:00:00',
      endTimeStr: '09:20:00',
      netSeconds: 80 * 60,
      duracaoMin: 80,
      pausedTotalMs: 600000,
      pauses: []
    },
    {
      id: 'sess_m2',
      empresaId,
      operador: 'MARIVALDO',
      dataISO: '2026-12-01',
      tipoProcesso: 'Descarregamento',
      carreta: 'QFS8B22',
      startMs: new Date('2026-12-01T10:00:00').getTime(),
      endMs: new Date('2026-12-01T11:40:00').getTime(),
      startTimeStr: '10:00:00',
      endTimeStr: '11:40:00',
      netSeconds: 100 * 60,
      duracaoMin: 100,
      pausedTotalMs: 0,
      pauses: []
    },
    {
      id: 'sess_p1',
      empresaId,
      operador: 'PAULO PEREIRA',
      dataISO: '2026-12-01',
      tipoProcesso: 'Carregamento',
      carreta: 'TER9999',
      startMs: new Date('2026-12-01T12:00:00').getTime(),
      endMs: new Date('2026-12-01T14:00:00').getTime(),
      startTimeStr: '12:00:00',
      endTimeStr: '14:00:00',
      netSeconds: 120 * 60,
      duracaoMin: 120,
      pausedTotalMs: 0,
      pauses: []
    }
  ];
  ls.setItem(`tmr_prod_sessions_${empresaId}`, JSON.stringify(tmrSessions));

  // Seed delegated TMR demand for Ronildo via alias ROMILDO
  const tmrDemands = [
    {
      id: 'tmr_r1',
      empresaId,
      carreta: 'REC-01',
      revendaNome: 'Recarga Rota 1',
      tipoDemanda: 'Recarga',
      tipoCarga: 'Recarga',
      status: 'done',
      operadorDesignado: 'ROMILDO',
      operadorExecutor: 'ROMILDO',
      duracaoMin: 40,
      iniciadoEm: '2026-12-01T13:00:00.000Z',
      finalizadoEm: '2026-12-01T13:40:00.000Z'
    }
  ];
  ls.setItem(`tmr_demands_${empresaId}`, JSON.stringify(tmrDemands));

  invalidatePnpSummaryCache();

  const all = getAllCollaboratorsPnpSummary(empresaId);

  const marivaldo = getCollaboratorPnpSummary('MARIVALDO', empresaId);
  assert.ok(marivaldo);
  assert.equal(marivaldo.tmr.totalAtendimentos, 2);
  assert.equal(marivaldo.tmr.carregamentosCount, 1);
  assert.equal(marivaldo.tmr.descarregamentosCount, 1);
  assert.equal(marivaldo.tmr.realMin, 90);
  assert.equal(marivaldo.tmr.metaMin, 105);
  assert.equal(marivaldo.tmr.status, 'Dentro da Meta');
  assert.equal(marivaldo.tmr.atividades.length, 2);
  // Zero synthetic inflation when no EFC/EFD/Picking registered
  assert.equal(marivaldo.efc.totalVeiculos, 0);
  assert.equal(marivaldo.efd.totalVeiculos, 0);
  assert.equal(marivaldo.ressuprimento.totalPallets, 0);

  const paulo = all.find(s => s.nome.includes('PAULO'));
  assert.ok(paulo);
  assert.equal(paulo!.tmr.totalAtendimentos, 1);
  assert.equal(paulo!.tmr.realMin, 120);
  assert.equal(paulo!.tmr.status, 'Abaixo da Meta');

  const ronildo = getCollaboratorPnpSummary('RONILDO', empresaId);
  assert.ok(ronildo);
  assert.equal(ronildo.tmr.totalAtendimentos, 1);
  assert.equal(ronildo.tmr.recargasCount, 1);
  assert.equal(ronildo.tmr.realMin, 40);
  assert.equal(ronildo.tmr.metaMin, 50);
  assert.equal(ronildo.tmr.status, 'Dentro da Meta');
});

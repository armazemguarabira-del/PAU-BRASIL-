import test from 'node:test';
import assert from 'node:assert/strict';

// Polyfill minimal browser globals before dynamically importing modules
const memoryStorage = new Map<string, string>();
const dispatchedEvents: string[] = [];

(globalThis as any).localStorage = {
  getItem: (key: string) => (memoryStorage.has(key) ? memoryStorage.get(key)! : null),
  setItem: (key: string, val: string) => {
    memoryStorage.set(key, String(val));
  },
  removeItem: (key: string) => {
    memoryStorage.delete(key);
  },
  clear: () => {
    memoryStorage.clear();
  },
  key: (i: number) => Array.from(memoryStorage.keys())[i] ?? null,
  get length() {
    return memoryStorage.size;
  }
};

(globalThis as any).window = {
  dispatchEvent: (ev: any) => {
    if (ev?.type) dispatchedEvents.push(ev.type);
    return true;
  },
  addEventListener: () => {},
  removeEventListener: () => {}
};

if (typeof (globalThis as any).CustomEvent === 'undefined') {
  (globalThis as any).CustomEvent = class CustomEvent {
    type: string;
    detail: any;
    constructor(type: string, init?: { detail?: any }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
}

if (typeof (globalThis as any).Event === 'undefined') {
  (globalThis as any).Event = class Event {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  };
}

await import('../planosData');
const catalogMod = await import('./productCatalogData');
const workstationMod = await import('./workstationCriticosHelper');
const selectionMod = await import('./fefoSelectionManager');
const pncMod = await import('./pncManager');
const prejuizoMod = await import('./pacotePrejuizoManager');

test('1. Preenchimento automático de descrição por código SKU e troca sem descrição obsoleta', () => {
  memoryStorage.clear();

  const pepsi = catalogMod.lookupProductByCode('4293', 'test-emp');
  assert.ok(pepsi, 'SKU 4293 deve ser encontrado no catálogo');
  assert.match(pepsi!.descricao.toUpperCase(), /PEPSI/);

  // Com zeros à esquerda
  const subzero = catalogMod.lookupProductByCode('0002008', 'test-emp');
  assert.ok(subzero, 'SKU com zeros à esquerda deve ser localizado');
  assert.match(subzero!.descricao.toUpperCase(), /SUBZERO|ANTARCTICA/);

  // Conversão no módulo Shelf não deve manter descrição antiga ao trocar de SKU
  const conv1 = pncMod.getProductConversionData('4293', undefined, 'test-emp');
  assert.equal(conv1.foundInCatalog, true);
  assert.match(conv1.descricao.toUpperCase(), /PEPSI/);

  const conv2 = pncMod.getProductConversionData('19321', conv1.descricao, 'test-emp');
  assert.equal(conv2.foundInCatalog, true);
  assert.match(conv2.descricao.toUpperCase(), /GUARANA/);
  assert.doesNotMatch(conv2.descricao.toUpperCase(), /PEPSI/);

  // Catálogo unificado deve incluir SKUs disponíveis
  const unified = catalogMod.getUnifiedCatalogList('test-emp');
  assert.ok(unified.length > 20, 'Catálogo unificado deve listar produtos');
});

test('2. Workstation exibe itens críticos (<= 45d) da última contagem mesmo com cadastradoEm diferente ou seleção desatualizada', () => {
  memoryStorage.clear();
  const cid = 'test-ws';

  // Simular uma contagem antiga e uma contagem mais recente
  const today = new Date();
  const in10Days = new Date(today.getTime() + 10 * 86400000);
  const val10dISO = in10Days.toISOString().split('T')[0];

  const olderItems = [
    {
      codigo: '4293',
      descricao: 'PEPSI BLACK PET 200ML',
      lote: 'L_ANTIGO',
      validade: val10dISO,
      quantidade: 12,
      dataColeta: '2026-08-10',
      cadastradoEm: '2026-08-29T10:00:00.000Z',
      localizacao: 'Bloco A'
    }
  ];

  const latestItems = [
    {
      codigo: '2008',
      descricao: 'ANTARCTICA SUBZERO LATA 350ML',
      lote: 'L_RECENTE',
      validade: val10dISO,
      quantidade: 24,
      dataColeta: '2026-08-25',
      cadastradoEm: '2026-08-25T09:00:00.000Z',
      localizacao: 'Bloco C'
    }
  ];

  // Mesmo que cadastradoEm de item antigo seja mais novo, dataColeta deve prevalecer na chave da contagem
  assert.equal(workstationMod.getColetaDateKey(olderItems[0]), '2026-08-10');
  assert.equal(workstationMod.getColetaDateKey(latestItems[0]), '2026-08-25');

  const merged = workstationMod.mergeValidadesSources(latestItems as any, olderItems as any, cid);
  const dates = workstationMod.extractAvailableColetaDates(merged);
  assert.equal(dates[0].key, '2026-08-25');

  // Cenário A: Seleção não inicializada -> deve retornar apenas o item crítico da última contagem
  const criticosA = workstationMod.filterValidadesForWorkstation(
    merged,
    cid,
    'latest',
    dates
  );
  assert.equal(criticosA.length, 1);
  assert.equal(criticosA[0].codigo, '2008');

  // Cenário B: Seleção inicializada apenas com chave de contagem antiga (stale selection) ->
  // filtro 'latest' ainda deve retornar os itens críticos da última contagem sem zerar o Workstation
  selectionMod.saveSelectedValidadesKeys(new Set(['4293_ANTIGO_STALE_KEY']), cid);
  const criticosB = workstationMod.filterValidadesForWorkstation(
    merged,
    cid,
    'latest',
    dates
  );
  assert.equal(criticosB.length, 1);
  assert.equal(criticosB[0].codigo, '2008');

  // Cenário C: Seleção inicializada vazia -> filtro 'latest' não deve zerar o Workstation
  selectionMod.saveSelectedValidadesKeys(new Set<string>(), cid);
  const criticosC = workstationMod.filterValidadesForWorkstation(
    merged,
    cid,
    'latest',
    dates
  );
  assert.equal(criticosC.length, 1);
  assert.equal(criticosC[0].codigo, '2008');
});

test('3. Importação em massa no Shelf Life atualiza Shelf, Pacote Prejuízo e payload JSON sem duplicar', () => {
  memoryStorage.clear();
  dispatchedEvents.length = 0;
  const cid = 'test-shelf';

  const result1 = pncMod.importShelfItemsBulk(
    [
      {
        data: '2026-09-01',
        codigo: '4293',
        quantidadeUnidades: 24,
        lote: 'L_TESTE_01'
      },
      {
        data: '2026-09-01',
        codigo: '2008',
        quantidadeUnidades: 12,
        lote: 'L_TESTE_02'
      }
    ],
    cid
  );

  assert.equal(result1.importedCount, 2);
  const stored = pncMod.getStoredShelfItems(cid);
  const found4293 = stored.find(s => s.codigo === '4293' && s.data === '2026-09-01');
  assert.ok(found4293, 'Item 4293 importado deve existir no Shelf');
  assert.match(found4293!.descricao.toUpperCase(), /PEPSI/);

  // Re-importar o mesmo item não deve duplicar
  const result2 = pncMod.importShelfItemsBulk(
    [
      {
        data: '2026-09-01',
        codigo: '4293',
        quantidadeUnidades: 24,
        lote: 'L_TESTE_01'
      }
    ],
    cid
  );
  assert.equal(result2.importedCount, 0);
  assert.equal(result2.updatedCount, 1);

  // Deve propagar para o Pacote Prejuízo (data formatada PT-BR + codProduto)
  const despejoPrejuizo = prejuizoMod.getPlatformDespejoForPrejuizo(cid);
  assert.ok(despejoPrejuizo.some(p => p.codProduto === '4293' && p.data === '01/09/2026'));

  // Eventos de sincronização devem ter sido disparados
  assert.ok(dispatchedEvents.includes('shelf_updated'));
  assert.ok(dispatchedEvents.includes('despejo-db-updated'));
  assert.ok(dispatchedEvents.includes('pacote-prejuizo-updated'));

  // Payload JSON para exportação / GitHub deve conter totais e lista de itens
  const exportPayload = pncMod.buildShelfExportPayload(stored, cid);
  assert.equal(exportPayload.indicador, 'despejo');
  assert.equal(exportPayload.totalItens, stored.length);
  assert.ok(exportPayload.itens.some(i => i.codigo === '4293'));
});

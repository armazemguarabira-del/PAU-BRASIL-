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
import { getProductConversionData, saveShelfItem, removerShelfItem, getStoredShelfItems } from './pncManager';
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

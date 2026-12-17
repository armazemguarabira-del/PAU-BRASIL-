import { ValidadeRow } from '../types';
import validadesRecolhidasSemana3Data from '../data/validadesRecolhidasSemana3.json';
import validadesRecolhidasSemana4Data from '../data/validadesRecolhidasSemana4.json';
import { calcularTotalCaixas } from '../data/coletaPackagingData';

export const DEFAULT_OFFICIAL_VALIDADES_WEEK4: ValidadeRow[] = (validadesRecolhidasSemana4Data as ValidadeRow[]).map((item, idx) => ({
  ...item,
  id: item.id || `val_${item.codigo}_sem4_${idx + 1}`,
  dataColeta: '28/08/2026',
  semanaNumero: 4,
  mesReferencia: '08'
}));

export const DEFAULT_OFFICIAL_VALIDADES_WEEK3: ValidadeRow[] = (validadesRecolhidasSemana3Data as ValidadeRow[]).map((item, idx) => ({
  ...item,
  id: item.id || `val_${item.codigo}_sem3_${idx + 1}`,
  dataColeta: '21/08/2026',
  semanaNumero: 3,
  mesReferencia: '08'
}));

export function normalizeDateString(dateStr: string): string {
  if (!dateStr) return '';
  const s = String(dateStr).trim();
  if (s.includes('T')) return s.split('T')[0];
  if (s.includes('-')) {
    const parts = s.split('-');
    if (parts.length === 3) {
      if (parts[0].length === 4) return s.slice(0, 10);
      const [d, m, y] = parts;
      const fullY = y.length === 2 ? `20${y}` : y;
      return `${fullY}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
  }
  if (s.includes('/')) {
    const parts = s.split('/');
    if (parts.length === 3) {
      const [d, m, y] = parts;
      const fullY = y.length === 2 ? `20${y}` : y;
      return `${fullY}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
  }
  return s;
}

/**
 * Converte qualquer formato de data (ISO, YYYY-MM-DD, Timestamp, etc.)
 * rigorosamente para o padrão brasileiro DD/MM/AAAA.
 */
export function formatDateToBR(dateStr: string | undefined | null): string {
  if (!dateStr) return '';
  const s = String(dateStr).trim();
  if (!s) return '';

  // ISO com T (ex: 2026-10-01T00:00:00)
  if (s.includes('T')) {
    const isoPart = s.split('T')[0];
    const parts = isoPart.split('-');
    if (parts.length === 3 && parts[0].length === 4) {
      return `${parts[2].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[0]}`;
    }
  }

  // Já no formato DD/MM/AAAA ou D/M/AA
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s)) {
    const parts = s.split('/');
    const d = parts[0].padStart(2, '0');
    const m = parts[1].padStart(2, '0');
    const y = parts[2].length === 2 ? `20${parts[2]}` : parts[2];
    return `${d}/${m}/${y}`;
  }

  // No formato YYYY-MM-DD
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s)) {
    const parts = s.substring(0, 10).split('-');
    return `${parts[2].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[0]}`;
  }

  // No formato DD-MM-YYYY
  if (/^\d{1,2}-\d{1,2}-\d{2,4}$/.test(s)) {
    const parts = s.split('-');
    const d = parts[0].padStart(2, '0');
    const m = parts[1].padStart(2, '0');
    const y = parts[2].length === 2 ? `20${parts[2]}` : parts[2];
    return `${d}/${m}/${y}`;
  }

  const d = new Date(s);
  if (!isNaN(d.getTime())) {
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  }

  return s;
}

export function matchValidade(item: any, target: { codigo?: string | number; validade?: string; id?: string | number; _docId?: string; lote?: string }): boolean {
  if (!item || !target) return false;
  if (target._docId && item._docId && String(target._docId) === String(item._docId)) return true;
  if (target.id !== undefined && target.id !== null && item.id !== undefined && item.id !== null && String(target.id) === String(item.id)) return true;

  const targetCod = target.codigo ? String(target.codigo).replace(/^0+/, '').trim() : '';
  const itemCod = item.codigo ? String(item.codigo).replace(/^0+/, '').trim() : '';
  if (targetCod && itemCod && targetCod === itemCod) {
    const targetVal = target.validade ? formatDateToBR(target.validade) : '';
    const itemVal = item.validade ? formatDateToBR(item.validade) : '';
    if (!targetVal || !itemVal || targetVal === itemVal) {
      if (target.lote && item.lote && String(target.lote).trim() !== String(item.lote).trim()) {
        return false;
      }
      return true;
    }
  }
  return false;
}

export function isValidadeDeleted(item: any, companyId: string = 'demo'): boolean {
  try {
    const raw = localStorage.getItem(`fefo_deleted_validades_${companyId}`) || localStorage.getItem('fefo_deleted_validades_global');
    if (!raw) return false;
    const deletedList: any[] = JSON.parse(raw);
    if (!Array.isArray(deletedList) || deletedList.length === 0) return false;
    return deletedList.some(target => matchValidade(item, target));
  } catch (e) {
    return false;
  }
}

export function markValidadeAsDeleted(
  target: { codigo?: string | number; validade?: string; id?: string | number; _docId?: string; lote?: string },
  companyId: string = 'demo'
) {
  try {
    const key = `fefo_deleted_validades_${companyId}`;
    const globalKey = 'fefo_deleted_validades_global';
    
    let list: any[] = [];
    try {
      const stored = localStorage.getItem(key) || localStorage.getItem(globalKey);
      if (stored) list = JSON.parse(stored);
      if (!Array.isArray(list)) list = [];
    } catch (e) {
      list = [];
    }

    list.push(target);
    localStorage.setItem(key, JSON.stringify(list));
    localStorage.setItem(globalKey, JSON.stringify(list));

    // Limpa de TODAS as chaves de validades do localStorage
    for (let i = 0; i < localStorage.length; i++) {
      const storageKey = localStorage.key(i);
      if (storageKey && (storageKey.startsWith('validades_') || storageKey.startsWith('armazem_validades_'))) {
        try {
          const val = localStorage.getItem(storageKey);
          if (val) {
            const parsed = JSON.parse(val);
            if (Array.isArray(parsed)) {
              const cleaned = parsed.filter(item => !matchValidade(item, target));
              localStorage.setItem(storageKey, JSON.stringify(cleaned));
            }
          }
        } catch (_) {}
      }
    }
  } catch (e) {
    console.error('Erro ao marcar validade como excluída:', e);
  }
}

export function getDeletedValidades(companyId: string = 'demo'): any[] {
  try {
    const key = `fefo_deleted_validades_${companyId}`;
    const globalKey = 'fefo_deleted_validades_global';
    const stored = localStorage.getItem(key) || localStorage.getItem(globalKey);
    if (!stored) return [];
    const list = JSON.parse(stored);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function restoreDeletedValidade(
  target: { codigo?: string; validade?: string; id?: string; _docId?: string; lote?: string },
  companyId: string = 'demo'
): boolean {
  try {
    const key = `fefo_deleted_validades_${companyId}`;
    const globalKey = 'fefo_deleted_validades_global';

    // 1. Remove da lista de excluídos local e global
    [key, globalKey].forEach(k => {
      try {
        const stored = localStorage.getItem(k);
        if (stored) {
          const list = JSON.parse(stored);
          if (Array.isArray(list)) {
            const filtered = list.filter(item => !matchValidade(item, target));
            localStorage.setItem(k, JSON.stringify(filtered));
          }
        }
      } catch (e) {}
    });

    // 2. Procura o item original para restaurar no armazenamento
    let restoredRow: ValidadeRow | null = null;
    const targetCod = String(target.codigo || '').replace(/^0+/, '').trim();
    const allSeeds = [...DEFAULT_OFFICIAL_VALIDADES_WEEK4, ...DEFAULT_OFFICIAL_VALIDADES_WEEK3];
    const foundSeed = allSeeds.find(item => matchValidade(item, target));

    if (foundSeed) {
      restoredRow = {
        ...foundSeed,
        empresaId: companyId
      };
    } else if (targetCod) {
      restoredRow = {
        id: target.id || `val_restored_${targetCod}_${Date.now()}`,
        codigo: targetCod,
        descricao: (target as any).descricao || `Produto ${targetCod}`,
        validade: target.validade ? formatDateToBR(target.validade) : '31/12/2026',
        quantidade: (target as any).quantidade || (target as any).caixa || 10,
        caixa: (target as any).quantidade || (target as any).caixa || 10,
        palhete: 0,
        lastro: 0,
        localizacao: 'central',
        bloco: 'C1',
        empresaId: companyId
      };
    }

    // 3. Adiciona de volta ao localStorage de validades se recuperou
    if (restoredRow) {
      const storageKey = `validades_${companyId}`;
      let currentRows: ValidadeRow[] = [];
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) currentRows = JSON.parse(raw);
        if (!Array.isArray(currentRows)) currentRows = [];
      } catch {
        currentRows = [];
      }

      // Evita duplicar se já existia
      const exists = currentRows.some(r => matchValidade(r, target));
      if (!exists) {
        currentRows.push(restoredRow);
        localStorage.setItem(storageKey, JSON.stringify(currentRows));
      }
    }

    window.dispatchEvent(new CustomEvent('fefo_validades_restored', { detail: { target, companyId } }));
    window.dispatchEvent(new Event('app_data_updated'));
    window.dispatchEvent(new Event('local_data_changed'));
    window.dispatchEvent(new Event('validades_updated'));
    return true;
  } catch (e) {
    console.error('Erro ao restaurar validade excluída:', e);
    return false;
  }
}

export function restoreAllDeletedValidades(companyId: string = 'demo'): number {
  try {
    const list = getDeletedValidades(companyId);
    const count = list.length;
    localStorage.removeItem(`fefo_deleted_validades_${companyId}`);
    localStorage.removeItem('fefo_deleted_validades_global');

    // Restaura cada item
    list.forEach(target => {
      restoreDeletedValidade(target, companyId);
    });

    window.dispatchEvent(new Event('fefo_validades_restored'));
    window.dispatchEvent(new Event('app_data_updated'));
    window.dispatchEvent(new Event('local_data_changed'));
    window.dispatchEvent(new Event('validades_updated'));
    return count;
  } catch (e) {
    console.error('Erro ao restaurar todos os excluídos:', e);
    return 0;
  }
}

/**
 * Salva a alteração de quantidade ou validade de um item DEFINITIVAMENTE em todos os armazenamentos
 * locais e caches, garantindo que o item NUNCA suma da lista e reflita o novo valor imediatamente.
 */
export function saveUpdatedValidadeDefinitive(
  companyId: string = 'demo',
  updatedItem: {
    codigo: string | number;
    validadeOriginal: string;
    novaValidade?: string;
    quantidade: number;
    localizacao?: string;
    bloco?: string;
    descricao?: string;
    dataColeta?: string;
    novaDataColeta?: string;
    rawDoc?: any;
  }
): void {
  try {
    const cod = String(updatedItem.codigo).replace(/^0+/, '').trim();
    const valOrig = formatDateToBR(updatedItem.validadeOriginal);
    const finalVal = updatedItem.novaValidade ? formatDateToBR(updatedItem.novaValidade) : valOrig;
    const finalQty = Number(updatedItem.quantidade) >= 0 ? Number(updatedItem.quantidade) : 0;
    const explicitNewColeta = updatedItem.novaDataColeta ? formatDateToBR(updatedItem.novaDataColeta) : '';

    // Remove de deleted se por acaso estava na lista de excluídos (tanto validade original quanto nova)
    const deletedKey = `fefo_deleted_validades_${companyId}`;
    const globalDelKey = 'fefo_deleted_validades_global';
    [deletedKey, globalDelKey].forEach(k => {
      try {
        const stored = localStorage.getItem(k);
        if (stored) {
          const list = JSON.parse(stored);
          if (Array.isArray(list)) {
            const filtered = list.filter(
              item =>
                !matchValidade(item, { codigo: cod, validade: valOrig }) &&
                !matchValidade(item, { codigo: cod, validade: finalVal })
            );
            localStorage.setItem(k, JSON.stringify(filtered));
          }
        }
      } catch (_) {}
    });

    const targetKeysSet = new Set<string>([
      `validades_${companyId}`,
      `armazem_validades_${companyId}`,
      `validades_demo`,
      `armazem_validades_demo`
    ]);

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const lk = localStorage.key(i);
        if (lk && (lk.startsWith('validades_') || lk.startsWith('armazem_validades_'))) {
          targetKeysSet.add(lk);
        }
      }
    } catch (_) {}

    let foundAndUpdated = false;
    const computeSemAndMonth = (brDate: string) => {
      const parts = String(brDate || '').split('/');
      if (parts.length !== 3) return {};
      const day = parseInt(parts[0], 10) || 1;
      const month = String(parseInt(parts[1], 10) || 1).padStart(2, '0');
      const sem = day <= 7 ? 1 : day <= 14 ? 2 : day <= 21 ? 3 : 4;
      return { semanaNumero: sem, mesReferencia: month };
    };

    targetKeysSet.forEach(k => {
      try {
        const raw = localStorage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            let modified = false;
            const updatedList = parsed.map(item => {
              if (
                matchValidade(item, {
                  codigo: cod,
                  validade: valOrig,
                  id: updatedItem.rawDoc?.id,
                  _docId: updatedItem.rawDoc?._docId
                }) ||
                matchValidade(item, { codigo: cod, validade: finalVal })
              ) {
                modified = true;
                foundAndUpdated = true;
                const nextColeta = explicitNewColeta || (updatedItem.dataColeta && !item.dataColeta ? formatDateToBR(updatedItem.dataColeta) : '');
                const semMonthMeta = nextColeta ? computeSemAndMonth(nextColeta) : {};
                return {
                  ...item,
                  quantidade: finalQty,
                  caixa: finalQty,
                  palhete: 0,
                  lastro: 0,
                  totalUnities: finalQty,
                  totalUnitiesRaw: finalQty,
                  validade: finalVal,
                  descricao: item.descricao || updatedItem.descricao || `Produto ${cod}`,
                  localizacao: updatedItem.localizacao || item.localizacao || 'central',
                  bloco: updatedItem.bloco !== undefined ? updatedItem.bloco : (item.bloco || ''),
                  ...(nextColeta ? { dataColeta: nextColeta, ...semMonthMeta } : {}),
                  atualizadoDefinitivoEm: new Date().toISOString()
                };
              }
              return item;
            });
            if (modified) {
              localStorage.setItem(k, JSON.stringify(updatedList));
            }
          }
        }
      } catch (_) {}
    });

    // Se o item não existia no localStorage, adiciona-o preservando todos os metadados da coleta original
    if (!foundAndUpdated) {
      const storageKey = `validades_${companyId}`;
      let currentRows: ValidadeRow[] = [];
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) currentRows = JSON.parse(raw);
        if (!Array.isArray(currentRows)) currentRows = [];
      } catch {
        currentRows = [];
      }

      const allSeeds = [...DEFAULT_OFFICIAL_VALIDADES_WEEK4, ...DEFAULT_OFFICIAL_VALIDADES_WEEK3];
      const seedItem = allSeeds.find(item => matchValidade(item, { codigo: cod, validade: valOrig }));
      const baseMeta = updatedItem.rawDoc || seedItem || {};
      const preservedColeta =
        updatedItem.dataColeta ||
        baseMeta.dataColeta ||
        baseMeta.dataRegistro ||
        baseMeta.dataContagem ||
        baseMeta.cadastradoEm ||
        '';

      const newRow: any = {
        ...baseMeta,
        id: baseMeta.id || baseMeta._docId || `val_def_${cod}_${Date.now()}`,
        codigo: cod,
        descricao: updatedItem.descricao || baseMeta.descricao || `Produto ${cod}`,
        quantidade: finalQty,
        caixa: finalQty,
        palhete: 0,
        lastro: 0,
        totalUnities: finalQty,
        totalUnitiesRaw: finalQty,
        validade: finalVal,
        localizacao: updatedItem.localizacao || baseMeta.localizacao || 'central',
        bloco: updatedItem.bloco !== undefined ? updatedItem.bloco : (baseMeta.bloco || ''),
        ...(preservedColeta ? { dataColeta: preservedColeta } : {}),
        empresaId: companyId,
        atualizadoDefinitivoEm: new Date().toISOString()
      };

      currentRows.push(newRow);
      localStorage.setItem(storageKey, JSON.stringify(currentRows));
    }

    // Dispara eventos em tempo real para sincronizar abas e componentes
    window.dispatchEvent(new CustomEvent('fefo_definitive_updated', {
      detail: { codigo: cod, validade: finalVal, quantidade: finalQty }
    }));
    window.dispatchEvent(new Event('fefo_adjustments_updated'));
    window.dispatchEvent(new Event('app_data_updated'));
    window.dispatchEvent(new Event('local_data_changed'));
    window.dispatchEvent(new Event('validades_updated'));
  } catch (e) {
    console.error('Erro em saveUpdatedValidadeDefinitive:', e);
  }
}

export function getValidadeQty(item: any): number {
  if (!item) return 0;

  // 1. Quantidade explícita anotada/recolhida (prioridade absoluta)
  const q = item.quantidade;
  if (q !== undefined && q !== null && !isNaN(Number(q)) && Number(q) > 0) {
    return Number(q);
  }
  const tu = item.totalUnities;
  if (tu !== undefined && tu !== null && !isNaN(Number(tu)) && Number(tu) > 0) {
    return Number(tu);
  }
  const tur = item.totalUnitiesRaw;
  if (tur !== undefined && tur !== null && !isNaN(Number(tur)) && Number(tur) > 0) {
    return Number(tur);
  }

  // 2. Se tiver paletes, lastros ou caixas avulsas anotadas pelo conferente,
  // calcula com fidelidade total usando a função oficial de paletização
  const p = Number(item.palhete) || 0;
  const l = Number(item.lastro) || 0;
  const c = Number(item.caixa) || 0;
  if (p > 0 || l > 0 || c > 0) {
    const calc = calcularTotalCaixas(item.codigo, p, l, c);
    if (calc > 0) return calc;
    if (c > 0) return c;
  }

  if (item.caixa !== undefined && item.caixa !== null && !isNaN(Number(item.caixa)) && Number(item.caixa) > 0) {
    return Number(item.caixa);
  }

  return 0;
}

export function getInitialDefaultValidades(companyId: string = 'demo'): ValidadeRow[] {
  const combined = [...DEFAULT_OFFICIAL_VALIDADES_WEEK4, ...DEFAULT_OFFICIAL_VALIDADES_WEEK3];
  return combined
    .filter(item => !isValidadeDeleted(item, companyId) && getValidadeQty(item) > 0)
    .map(item => ({
      ...item,
      empresaId: companyId
    }));
}

/**
 * Remove itens legados de seed/mock ou versões antigas com poucos itens, garantindo os 314 recolhidos
 */
export function removeLegacySeedValidades(rows: ValidadeRow[], companyId: string = 'demo'): ValidadeRow[] {
  if (!Array.isArray(rows) || rows.length === 0) {
    return getInitialDefaultValidades(companyId);
  }
  const filtered = rows.filter(r => {
    if (isValidadeDeleted(r, companyId)) return false;
    if (getValidadeQty(r) <= 0) return false;
    const docId = String(r._docId || '');
    const id = String(r.id || '');
    if (docId.startsWith('seed-val-') || id.startsWith('seed-val-')) return false;
    return true;
  });

  return filtered;
}

function getValidadeTimestampMs(item: any): number {
  const raw =
    item?._atualizadoEm ||
    item?.atualizadoEm ||
    item?.atualizadoDefinitivoEm ||
    item?.recontadoEm ||
    item?.restauradoEm ||
    item?.cadastradoEm ||
    0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (!raw) return 0;
  const parsed = new Date(raw).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Mescla múltiplas listas de validades (localStorage, servidor Wi-Fi/API, estado em memória, Firestore)
 * preservando TODOS os registros não-deletados e nunca deixando uma origem incompleta apagar coletas locais/recuperadas.
 */
export function mergeValidadeListsPreservingAll(
  sources: ValidadeRow[][],
  companyId: string = 'demo',
  options?: { excludeRepack?: boolean }
): ValidadeRow[] {
  const map = new Map<string, ValidadeRow>();
  const excludeRepack = Boolean(options?.excludeRepack);

  for (const list of sources) {
    if (!Array.isArray(list)) continue;
    for (const rawItem of list) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      if (isValidadeDeleted(rawItem, companyId)) continue;
      if (getValidadeQty(rawItem) <= 0) continue;

      const docId = String((rawItem as any)._docId || '').trim();
      const rawId = rawItem.id !== undefined && rawItem.id !== null ? String(rawItem.id).trim() : '';
      if (docId.startsWith('seed-val-') || rawId.startsWith('seed-val-')) continue;

      if (excludeRepack) {
        const loc = String(rawItem.localizacao || '').toLowerCase();
        const orig = String((rawItem as any).origem || '').toLowerCase();
        const setor = String((rawItem as any).setor || '').toLowerCase();
        const tipo = String((rawItem as any).tipo || '').toLowerCase();
        if (loc.includes('repack') || orig.includes('repack') || setor.includes('repack') || tipo.includes('repack') || (rawItem as any).isRepack) {
          continue;
        }
      }

      const valBR = formatDateToBR(rawItem.validade || '');
      const cod = String(rawItem.codigo || '').trim();
      const dtColeta = String(rawItem.dataColeta || (rawItem as any).cadastradoEm || '').trim();
      const key = docId || rawId || `${cod}_${valBR}_${rawItem.bloco || ''}_${rawItem.localizacao || ''}_${dtColeta}`;

      const normalized: ValidadeRow = {
        ...rawItem,
        ...(valBR ? { validade: valBR } : {})
      };

      const existing = map.get(key);
      if (!existing) {
        map.set(key, normalized);
      } else {
        const exTs = getValidadeTimestampMs(existing);
        const inTs = getValidadeTimestampMs(normalized);
        const winner = inTs > exTs ? { ...existing, ...normalized } : { ...normalized, ...existing };
        // Garante preservação de metadados essenciais se um dos registros tiver sido resumido
        winner.dataColeta = (inTs > exTs ? normalized.dataColeta : existing.dataColeta) || existing.dataColeta || normalized.dataColeta;
        winner.bloco = (inTs > exTs ? normalized.bloco : existing.bloco) || existing.bloco || normalized.bloco;
        winner.lote = (inTs > exTs ? (normalized as any).lote : (existing as any).lote) || (existing as any).lote || (normalized as any).lote;
        (winner as any).cadastradoEm = (normalized as any).cadastradoEm || (existing as any).cadastradoEm;
        (winner as any).responsavel = (normalized as any).responsavel || (existing as any).responsavel;
        map.set(key, winner);
      }
    }
  }

  return Array.from(map.values());
}




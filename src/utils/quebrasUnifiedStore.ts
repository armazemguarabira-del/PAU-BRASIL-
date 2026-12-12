import { QuebraRow } from '../types';
import { buildOfficialQuebrasRows } from './retroactiveQuebrasParser';
import { getJsonTable, saveJsonTable } from './hybridJsonDatabase';
import { pushWifiChannelUpsert, pushWifiChannelDelete } from './realtimeWifiClient';

export function normalizeActorName(name?: string | null): string {
  if (!name) return '';
  return String(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split('(')[0]
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function extractQuebraDateISO(row: Partial<QuebraRow>): string {
  if (row.dataISO) {
    const raw = String(row.dataISO).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.substring(0, 10);
  }
  if (row.data) {
    const raw = String(row.data).trim();
    if (/^\d{2}\/\d{2}\/\d{4}/.test(raw)) {
      const [d, m, y] = raw.substring(0, 10).split('/');
      return `${y}-${m}-${d}`;
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.substring(0, 10);
  }
  const ts = (row as any)._criadoEm || (row as any).criadoEm;
  if (ts) {
    try {
      return new Date(ts).toISOString().split('T')[0];
    } catch (_) {}
  }
  return '';
}

function getStorageSafe(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch (_) {
    return null;
  }
}

function setStorageSafe(key: string, value: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch (_) {}
}

export function getDeletedQuebraIds(companyId = 'demo'): Set<string> {
  const deleted = new Set<string>();
  const keys = [`deleted_quebras_${companyId}`, 'deleted_quebras_demo'];
  keys.forEach(k => {
    const raw = getStorageSafe(k);
    if (raw) {
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          arr.forEach(id => {
            if (id) deleted.add(String(id));
          });
        }
      } catch (_) {}
    }
  });
  return deleted;
}

export function addDeletedQuebraId(docId: string, companyId = 'demo'): void {
  if (!docId) return;
  const keys = companyId === 'demo' ? ['deleted_quebras_demo'] : [`deleted_quebras_${companyId}`, 'deleted_quebras_demo'];
  keys.forEach(k => {
    const current = new Set<string>();
    const raw = getStorageSafe(k);
    if (raw) {
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) arr.forEach(id => current.add(String(id)));
      } catch (_) {}
    }
    current.add(String(docId));
    setStorageSafe(k, JSON.stringify(Array.from(current)));
  });
}

function getQuebraEditsMap(companyId = 'demo'): Record<string, Partial<QuebraRow>> {
  const merged: Record<string, Partial<QuebraRow>> = {};
  const keys = companyId === 'demo' ? ['quebras_edits_demo'] : ['quebras_edits_demo', `quebras_edits_${companyId}`];
  keys.forEach(k => {
    const raw = getStorageSafe(k);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          Object.assign(merged, parsed);
        }
      } catch (_) {}
    }
  });
  return merged;
}

let cachedCsvRows: QuebraRow[] | null = null;
let csvFetchPromise: Promise<QuebraRow[]> | null = null;

export function parseSeptOctCsvText(csvText: string, empresaId = 'demo'): QuebraRow[] {
  const lines = csvText.split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length <= 1) return [];
  const dataLines = lines.slice(1);
  const rows: QuebraRow[] = [];

  dataLines.forEach((line, idx) => {
    const cols = line.split(';');
    if (cols.length < 10) return;

    const rawData = (cols[0] || '').trim();
    const codSku = (cols[1] || '').trim();
    const descricao = (cols[2] || '').trim();
    const qtdStr = (cols[3] || '').trim().replace(',', '.');
    const hlStr = (cols[4] || '').trim().replace(',', '.');
    const valStr = (cols[5] || '').trim().replace('R$', '').replace(/\s+/g, '').replace(/\./g, '').replace(',', '.');
    const area = (cols[6] || '').trim().toUpperCase();
    const turno = (cols[7] || '').trim().toUpperCase();
    const codQuebra = (cols[8] || '').trim();
    const motivo = (cols[9] || '').trim().toUpperCase();
    const colaborador = (cols[10] || '').trim();

    let dataISO = '';
    let mesStr = '';
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(rawData)) {
      const [d, m, y] = rawData.split('/');
      dataISO = `${y}-${m}-${d}`;
      mesStr = `${m}/${y}`;
    } else {
      dataISO = '2026-09-01';
      mesStr = '09/2026';
    }

    const quantidade = parseFloat(qtdStr) || 1;
    const hlPerdido = parseFloat(hlStr) || 0.01;
    const valor = parseFloat(valStr) || 0;
    const cleanColab = (colaborador === '-' || colaborador === '0' || !colaborador) ? '' : colaborador;
    const rowId = `quebra_sept_oct_${dataISO}_${codSku}_${idx}`;

    rows.push({
      _docId: rowId,
      id: rowId,
      empresaId,
      data: rawData,
      dataISO,
      mes: mesStr,
      codProduto: codSku,
      descricao,
      quantidade,
      caixas: quantidade,
      hlPerdido,
      valor,
      valorTotal: valor,
      area: area || 'ARMAZEM',
      turno: turno || 'MANHÃ',
      codQuebra: codQuebra || '539',
      motivo: motivo || 'VAZAMENTO',
      colaborador: cleanColab,
      colaboradorQuebrou: cleanColab,
      responsavel: cleanColab,
      origem: 'OFICIAL',
      _criadoEm: `${dataISO}T12:00:00.000Z`
    });
  });

  return rows;
}

export function getCachedSeptOctCsvRows(empresaId = 'demo'): QuebraRow[] {
  if (cachedCsvRows && cachedCsvRows.length > 0) {
    return cachedCsvRows;
  }
  const raw = getStorageSafe('quebras_csv_sept_oct_cache_v1');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        cachedCsvRows = parsed.map(r => ({ ...r, empresaId }));
        return cachedCsvRows;
      }
    } catch (_) {}
  }
  return [];
}

export async function loadSeptOctCsvRows(empresaId = 'demo'): Promise<QuebraRow[]> {
  if (cachedCsvRows && cachedCsvRows.length > 0) {
    return cachedCsvRows;
  }

  if (csvFetchPromise) {
    return csvFetchPromise;
  }

  if (typeof fetch === 'undefined') {
    return getCachedSeptOctCsvRows(empresaId);
  }

  csvFetchPromise = (async () => {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000);
      const response = await fetch('/assets/aistudio/QUEBRAS_SETEMBRO_E_OUTUBRO_faa5d9c4.csv', {
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      if (!response.ok) {
        return getCachedSeptOctCsvRows(empresaId);
      }
      const csvText = await response.text();
      const parsed = parseSeptOctCsvText(csvText, empresaId);
      if (parsed.length > 0) {
        cachedCsvRows = parsed;
        setStorageSafe('quebras_csv_sept_oct_cache_v1', JSON.stringify(parsed));
        return parsed;
      }
    } catch (_) {
      // Fallback to localStorage cache
    }
    return getCachedSeptOctCsvRows(empresaId);
  })();

  return csvFetchPromise;
}

function getManualStorageKeys(companyId = 'demo'): string[] {
  const keys = [
    `quebras_manual_entries_${companyId}`,
    `quebras_manual_entries_demo`,
    `custom_quebras_${companyId}`,
    `custom_quebras_demo`,
    `quebras_${companyId}`,
    `quebras_demo`,
    `quebras_records_${companyId}`,
    `quebras_records_demo`,
    `local_quebras_${companyId}`,
    `local_quebras_demo`
  ];
  try {
    if (typeof localStorage !== 'undefined') {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (
          k &&
          !keys.includes(k) &&
          !k.startsWith('deleted_quebras_') &&
          !k.startsWith('quebras_edits_') &&
          !k.startsWith('quebras_csv_') &&
          (k.startsWith('custom_quebras_') ||
            k.startsWith('local_quebras_') ||
            k.startsWith('quebras_manual_entries_') ||
            k.startsWith('quebras_records_') ||
            k.startsWith('quebras_'))
        ) {
          keys.push(k);
        }
      }
    }
  } catch (_) {}
  return Array.from(new Set(keys));
}

function getDtoQuebraRows(): QuebraRow[] {
  const rawDto = getStorageSafe('armazem_dto_historico_registros_v1');
  if (!rawDto) return [];
  try {
    const parsedDto = JSON.parse(rawDto);
    if (!Array.isArray(parsedDto)) return [];
    return parsedDto
      .filter((d: any) => d.operacaoId === 'quebras' || d.modulo === 'quebras' || (d.tipo && String(d.tipo).toLowerCase().includes('quebra')))
      .map((dto: any) => {
        const colabName = dto.operadorNome || dto.colaborador || dto.usuarioNome || dto.auditorNome || 'NÃO IDENTIFICADO';
        const qtd = Number(dto.itensContados || dto.quantidade || 1);
        const desc = dto.produtoDescricao || dto.descricao || 'PRODUTO NÃO ESPECIFICADO';
        const cod = dto.codProduto || dto.codigo || '539';
        const dataRaw = dto.dataHoraISO || dto.dataISO || new Date().toISOString();
        const isoDate = dataRaw.includes('T') ? dataRaw.split('T')[0] : dataRaw;
        const dFormatted = /^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? isoDate.split('-').reverse().join('/') : dataRaw;

        return {
          id: `dto-qb-${dto.id || `${isoDate}-${cod}`}`,
          _docId: `dto-qb-${dto.id || `${isoDate}-${cod}`}`,
          data: dFormatted,
          dataISO: isoDate,
          codProduto: String(cod),
          descricao: desc,
          quantidade: qtd,
          motivo: dto.motivo || 'QUEBRA COM MOVIMENTAÇÃO',
          codQuebra: dto.codQuebra || '539',
          area: (dto.area && ['ARMAZEM', 'ENTREGA', 'MERCADO', 'PUXADA'].includes(dto.area)) ? dto.area : 'ARMAZEM',
          turno: dto.turno || 'MANHÃ',
          colaborador: colabName,
          colaboradorQuebrou: colabName,
          responsavel: colabName,
          fiscal: colabName,
          operador: colabName,
          origem: 'AJUDANTE_OPERACAO',
          recolhidoAjudante: true
        } as QuebraRow;
      });
  } catch (_) {
    return [];
  }
}

function isManualOperationalId(idStr: string, item: any): boolean {
  if (!idStr) return Boolean(item?.origem === 'AJUDANTE_OPERACAO' || item?.recolhidoAjudante);
  return (
    idStr.startsWith('qb-') ||
    idStr.startsWith('custom-') ||
    idStr.startsWith('dto-qb-') ||
    item?.origem === 'AJUDANTE_OPERACAO' ||
    item?.origem === 'ajudante' ||
    Boolean(item?.recolhidoAjudante)
  );
}

export function mergeQuebraSources(options: {
  companyId?: string;
  manualRows?: QuebraRow[];
  firestoreRows?: QuebraRow[];
  idbRows?: QuebraRow[];
  dtoRows?: QuebraRow[];
  csvRows?: QuebraRow[];
  officialRows?: QuebraRow[];
}): QuebraRow[] {
  const companyId = options.companyId || 'demo';
  const deletedIds = getDeletedQuebraIds(companyId);
  const editsMap = getQuebraEditsMap(companyId);

  const result: QuebraRow[] = [];
  const seenIds = new Set<string>();
  const seenContentKeys = new Set<string>();

  const buildContentKey = (item: QuebraRow) => {
    const dateStr = extractQuebraDateISO(item);
    const colab = normalizeActorName(item.colaborador || item.colaboradorQuebrou || item.responsavel || item.operador || item.fiscal);
    const area = String(item.area || '').trim().toUpperCase();
    const mot = String(item.motivo || '').trim().toUpperCase();
    return `${dateStr}_${String(item.codProduto || '').trim()}_${colab}_${area}_${Number(item.quantidade || 0)}_${String(item.codQuebra || '').trim()}_${mot}`;
  };

  const pushUnique = (rawItem: QuebraRow, optionsEntry: { isManualSource?: boolean; isOperational?: boolean }) => {
    if (!rawItem) return;
    const idStr = String(rawItem.id || rawItem._docId || '').trim();
    if (idStr && deletedIds.has(idStr)) return;

    const patch = idStr && editsMap[idStr] ? editsMap[idStr] : null;
    const item: QuebraRow = patch ? { ...rawItem, ...patch } : rawItem;

    if (idStr && seenIds.has(idStr)) return;

    const cKey = buildContentKey(item);
    const allowDuplicateContentForDistinctManualIds =
      Boolean(optionsEntry.isManualSource && idStr && (idStr.startsWith('qb-') || idStr.startsWith('custom-'))) &&
      !idStr.startsWith('qb-retro-');

    if (!allowDuplicateContentForDistinctManualIds && seenContentKeys.has(cKey)) {
      return;
    }

    if (idStr) seenIds.add(idStr);
    seenContentKeys.add(cKey);

    const operational = Boolean(optionsEntry.isOperational || isManualOperationalId(idStr, item));
    result.push({
      ...item,
      id: idStr || `qb-auto-${result.length}`,
      _docId: idStr || `qb-auto-${result.length}`,
      dataISO: extractQuebraDateISO(item) || item.dataISO || '',
      origem: operational ? 'AJUDANTE_OPERACAO' : (item.origem || 'OFICIAL'),
      recolhidoAjudante: operational || Boolean((item as any).recolhidoAjudante)
    } as QuebraRow);
  };

  // 1. Registra primeiro lançamentos manuais/operacionais (sempre preservados!)
  (options.manualRows || []).forEach(r => pushUnique(r, { isManualSource: true, isOperational: isManualOperationalId(String(r.id || r._docId || ''), r) }));

  // 2. Live Firestore / EmpresaDataContext
  (options.firestoreRows || []).forEach(r => pushUnique(r, { isManualSource: isManualOperationalId(String(r.id || r._docId || ''), r) }));

  // 3. IndexedDB (Hybrid JSON)
  (options.idbRows || []).forEach(r => pushUnique(r, { isManualSource: isManualOperationalId(String(r.id || r._docId || ''), r) }));

  // 4. DTO Diagnóstico Histórico
  (options.dtoRows || []).forEach(r => pushUnique(r, { isManualSource: true, isOperational: true }));

  // 5. Sept/Oct CSV Oficial
  const csvList = options.csvRows || [];
  csvList.forEach(r => pushUnique(r, { isManualSource: false, isOperational: false }));

  // 6. Base JSON Oficial (dataset completo + Mai-Ago 2026)
  (options.officialRows || []).forEach(r => pushUnique(r, { isManualSource: false, isOperational: false }));

  result.sort((a, b) => {
    const da = extractQuebraDateISO(a);
    const db = extractQuebraDateISO(b);
    if (db !== da) return db.localeCompare(da);
    const ca = String((a as any)._criadoEm || '');
    const cb = String((b as any)._criadoEm || '');
    return cb.localeCompare(ca);
  });

  return result;
}

export function getManualQuebraEntries(companyId = 'demo'): QuebraRow[] {
  const keys = getManualStorageKeys(companyId);
  const collected: QuebraRow[] = [];
  keys.forEach(k => {
    const raw = getStorageSafe(k);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        parsed.forEach(item => {
          if (item && typeof item === 'object') collected.push(item);
        });
      }
    } catch (_) {}
  });
  return collected;
}

export function getUnifiedQuebrasSync(options: {
  empresaId?: string;
  firestoreRows?: QuebraRow[];
  includeOfficial?: boolean;
} = {}): QuebraRow[] {
  const companyId = options.empresaId || 'demo';
  const includeOfficial = options.includeOfficial !== false;

  return mergeQuebraSources({
    companyId,
    manualRows: getManualQuebraEntries(companyId),
    firestoreRows: options.firestoreRows || [],
    dtoRows: getDtoQuebraRows(),
    csvRows: getCachedSeptOctCsvRows(companyId),
    officialRows: includeOfficial ? buildOfficialQuebrasRows(companyId) : []
  });
}

export async function loadUnifiedQuebras(options: {
  empresaId?: string;
  firestoreRows?: QuebraRow[];
  includeOfficial?: boolean;
} = {}): Promise<QuebraRow[]> {
  const companyId = options.empresaId || 'demo';
  const includeOfficial = options.includeOfficial !== false;

  const idbRows: QuebraRow[] = [];
  try {
    const primaryIdb = await getJsonTable<QuebraRow>(companyId, 'quebras');
    if (Array.isArray(primaryIdb)) idbRows.push(...primaryIdb);
    if (companyId !== 'demo') {
      const demoIdb = await getJsonTable<QuebraRow>('demo', 'quebras');
      if (Array.isArray(demoIdb)) idbRows.push(...demoIdb);
    }
  } catch (_) {}

  const csvRows = await loadSeptOctCsvRows(companyId);

  return mergeQuebraSources({
    companyId,
    manualRows: getManualQuebraEntries(companyId),
    firestoreRows: options.firestoreRows || [],
    idbRows,
    dtoRows: getDtoQuebraRows(),
    csvRows,
    officialRows: includeOfficial ? buildOfficialQuebrasRows(companyId) : []
  });
}

export function saveManualQuebraRecord(newRow: QuebraRow, companyId = 'demo'): QuebraRow[] {
  const targetKeys = [`quebras_manual_entries_${companyId}`, `custom_quebras_${companyId}`];
  const rowId = String(newRow.id || newRow._docId || '');
  const enrichedRow: QuebraRow = {
    ...newRow,
    id: rowId,
    _docId: rowId,
    origem: newRow.origem || 'AJUDANTE_OPERACAO',
    recolhidoAjudante: true
  };

  let latestList: QuebraRow[] = [];
  targetKeys.forEach(k => {
    let existing: QuebraRow[] = [];
    const raw = getStorageSafe(k);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) existing = parsed;
      } catch (_) {}
    }
    const filtered = existing.filter(r => String(r.id || r._docId || '') !== rowId);
    const next = [enrichedRow, ...filtered];
    setStorageSafe(k, JSON.stringify(next));
    if (k === targetKeys[0]) latestList = next;
  });

  pushWifiChannelUpsert('quebras', [enrichedRow], companyId).catch(() => {});
  return latestList;
}

export function updateQuebraRecordInStore(docId: string, updatedFields: Partial<QuebraRow>, companyId = 'demo'): void {
  if (!docId) return;
  const editsKey = `quebras_edits_${companyId}`;
  const edits = getQuebraEditsMap(companyId);
  edits[docId] = { ...(edits[docId] || {}), ...updatedFields };
  setStorageSafe(editsKey, JSON.stringify(edits));

  let matchedFull: any = null;
  getManualStorageKeys(companyId).forEach(k => {
    const raw = getStorageSafe(k);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const next = parsed.map((r: any) => {
          if (String(r.id || r._docId || '') === docId) {
            matchedFull = { ...r, ...updatedFields };
            return matchedFull;
          }
          return r;
        });
        setStorageSafe(k, JSON.stringify(next));
      }
    } catch (_) {}
  });

  pushWifiChannelUpsert('quebras', [matchedFull || { id: docId, _docId: docId, ...updatedFields }], companyId).catch(() => {});
}

export function deleteQuebraRecordFromStore(docId: string, companyId = 'demo'): void {
  if (!docId) return;
  addDeletedQuebraId(docId, companyId);
  pushWifiChannelDelete('quebras', docId, companyId).catch(() => {});

  getManualStorageKeys(companyId).forEach(k => {
    const raw = getStorageSafe(k);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const next = parsed.filter((r: any) => String(r.id || r._docId || '') !== docId);
        setStorageSafe(k, JSON.stringify(next));
      }
    } catch (_) {}
  });

  saveJsonTable(
    companyId,
    'quebras',
    getUnifiedQuebrasSync({ empresaId: companyId, includeOfficial: false })
  ).catch(() => {});
}

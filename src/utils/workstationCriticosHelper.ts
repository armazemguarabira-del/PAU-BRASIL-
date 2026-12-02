import { ValidadeRow } from '../types';
import { removeLegacySeedValidades, formatDateToBR, isValidadeDeleted, getValidadeQty } from './fefoDefaultData';
import { applyDashboardAdjustments, getDashboardAdjustments } from './fefoDashboardAdjustments';
import { getSelectedValidadesKeys, hasSelectionInitialized, filterValidadesByActiveSelection } from './fefoSelectionManager';
import { getValidadeUniqueId } from '../components/ValidadesRecolhidasModal';

export interface ColetaDateGroup {
  key: string;
  label: string;
  count: number;
}

/**
 * Normaliza e extrai a data da coleta no formato YYYY-MM-DD,
 * priorizando sempre dataColeta (data informada pelo conferente) antes de cadastradoEm.
 */
export function getColetaDateKey(item: ValidadeRow | any): string {
  const candidates = [
    item?.dataColeta,
    item?.dataRegistro,
    item?.dataContagem,
    item?.dataISO,
    item?.cadastradoEm,
    item?.criadoEm,
    item?.createdAt,
    item?.data
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const s = String(raw).trim();
    if (!s) continue;

    if (s.includes('T')) {
      const isoPart = s.split('T')[0];
      if (/^\d{4}-\d{2}-\d{2}$/.test(isoPart)) return isoPart;
    }

    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
      return s.slice(0, 10);
    }

    if (s.includes('/')) {
      const parts = s.split('/');
      if (parts.length === 3) {
        const d = parts[0].trim().padStart(2, '0');
        const m = parts[1].trim().padStart(2, '0');
        let y = parts[2].trim();
        if (y.length === 2) y = `20${y}`;
        if (/^\d{4}$/.test(y) && Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
          return `${y}-${m}-${d}`;
        }
      }
    }

    if (s.includes('-')) {
      const parts = s.split('-');
      if (parts.length === 3 && parts[0].length <= 2) {
        const d = parts[0].trim().padStart(2, '0');
        const m = parts[1].trim().padStart(2, '0');
        let y = parts[2].trim();
        if (y.length === 2) y = `20${y}`;
        if (/^\d{4}$/.test(y)) {
          return `${y}-${m}-${d}`;
        }
      }
    }
  }

  if (item?.semanaNumero === 3) return '2026-08-21';
  if (item?.semanaNumero === 4) return '2026-08-28';
  return '2026-08-28';
}

function readLocalValidadesKey(key: string): ValidadeRow[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Unifica todas as fontes de validades (Firestore/props + localStorage) removendo duplicatas e tombstones,
 * e aplica os ajustes definitivos do Dashboard.
 */
export function mergeValidadesSources(
  validadesList: ValidadeRow[] = [],
  allValidadesList?: ValidadeRow[],
  companyId: string = 'demo'
): ValidadeRow[] {
  const cid = companyId || 'demo';
  const localVal = readLocalValidadesKey(`validades_${cid}`);
  const localArmazem = readLocalValidadesKey(`armazem_validades_${cid}`);
  const demoVal = cid !== 'demo' ? readLocalValidadesKey('validades_demo') : [];
  const demoArmazem = cid !== 'demo' ? readLocalValidadesKey('armazem_validades_demo') : [];

  const allCandidates: ValidadeRow[] = [
    ...(Array.isArray(allValidadesList) ? allValidadesList : []),
    ...(Array.isArray(validadesList) ? validadesList : []),
    ...localVal,
    ...localArmazem,
    ...demoVal,
    ...demoArmazem
  ];

  const dedupedMap = new Map<string, ValidadeRow>();

  allCandidates.forEach((item) => {
    if (!item) return;
    const docKey = item._docId ? String(item._docId) : ((item as any)._uniqueKey ? String((item as any)._uniqueKey) : '');
    const codClean = String(item.codigo || '').replace(/^0+/, '').trim();
    const valBR = formatDateToBR(item.validade || '');
    const loc = String(item.localizacao || 'central').trim().toLowerCase();
    const bloco = String(item.bloco || '').trim().toLowerCase();
    const coleta = getColetaDateKey(item);
    const semanticKey = `${codClean}_${valBR}_${loc}_${bloco}_${coleta}`;

    const mapKey = docKey ? `id:${docKey}` : `sem:${semanticKey}`;
    if (!dedupedMap.has(mapKey)) {
      dedupedMap.set(mapKey, item);
    } else {
      const existing = dedupedMap.get(mapKey)!;
      const existingQty = getValidadeQty(existing);
      const nextQty = getValidadeQty(item);
      if ((item as any)._hasDashboardAdjustment || (nextQty > 0 && existingQty <= 0)) {
        dedupedMap.set(mapKey, item);
      }
    }
  });

  // Also deduplicate when the same item appears once with _docId and once without _docId
  const finalSemanticMap = new Map<string, ValidadeRow>();
  Array.from(dedupedMap.values()).forEach((item) => {
    const codClean = String(item.codigo || '').replace(/^0+/, '').trim();
    const valBR = formatDateToBR(item.validade || '');
    const loc = String(item.localizacao || 'central').trim().toLowerCase();
    const bloco = String(item.bloco || '').trim().toLowerCase();
    const coleta = getColetaDateKey(item);
    const semanticKey = `${codClean}_${valBR}_${loc}_${bloco}_${coleta}`;

    if (!finalSemanticMap.has(semanticKey)) {
      finalSemanticMap.set(semanticKey, item);
    } else {
      const existing = finalSemanticMap.get(semanticKey)!;
      if (!existing._docId && item._docId) {
        finalSemanticMap.set(semanticKey, item);
      } else if ((item as any)._hasDashboardAdjustment && !(existing as any)._hasDashboardAdjustment) {
        finalSemanticMap.set(semanticKey, item);
      }
    }
  });

  const nonLegacy = removeLegacySeedValidades(Array.from(finalSemanticMap.values()), cid);
  return applyDashboardAdjustments(nonLegacy, cid);
}

/**
 * Extrai datas de coleta disponíveis ordenadas da mais recente para a mais antiga.
 */
export function extractAvailableColetaDates(list: ValidadeRow[]): ColetaDateGroup[] {
  const datesMap = new Map<string, ColetaDateGroup>();

  (list || []).forEach(item => {
    const key = getColetaDateKey(item);
    let label = key;
    const parts = key.split('-');
    if (parts.length === 3) {
      label = `${parts[2]}/${parts[1]}/${parts[0]}`;
    }

    if (!datesMap.has(key)) {
      datesMap.set(key, { key, label, count: 0 });
    }
    datesMap.get(key)!.count += 1;
  });

  return Array.from(datesMap.values()).sort((a, b) => b.key.localeCompare(a.key));
}

/**
 * Filtra os itens de validade para exibição no Workstation, garantindo que:
 * 1. Em modo 'latest', itens da última contagem do conferente sempre apareçam mesmo se
 *    chaves salvas em localStorage pertencerem a uma contagem anterior.
 * 2. Exclusões e tombstones sejam respeitados.
 */
export function filterValidadesForWorkstation(
  adjustedList: ValidadeRow[],
  companyId: string = 'demo',
  selectedColetaFilter: string = 'latest',
  availableColetaDates: ColetaDateGroup[] = []
): ValidadeRow[] {
  const cid = companyId || 'demo';
  const adjustments = getDashboardAdjustments(cid);

  let dateFiltered = adjustedList;
  if (selectedColetaFilter === 'latest' && availableColetaDates.length > 0) {
    const latestKey = availableColetaDates[0].key;
    dateFiltered = adjustedList.filter(item => getColetaDateKey(item) === latestKey);
  } else if (selectedColetaFilter !== 'todas' && selectedColetaFilter !== 'latest') {
    dateFiltered = adjustedList.filter(item => getColetaDateKey(item) === selectedColetaFilter);
  }

  const baseValid = dateFiltered.filter(item => {
    if (isValidadeDeleted(item, cid)) return false;
    const cod = String(item.codigo || '').replace(/^0+/, '').trim();
    const valBR = formatDateToBR(item.validade || '');
    const adj = adjustments[`${cod}_${valBR}`];
    if (adj && adj.isExcluded) return false;
    const qty = getValidadeQty(item);
    const hasAdj = (item as any)._hasDashboardAdjustment || (adj && !adj.isExcluded);
    return qty > 0 || hasAdj;
  });

  const selectedKeys = getSelectedValidadesKeys(cid);
  const initialized = hasSelectionInitialized(cid);

  // Check if explicit selection matches any items in the current date slice
  if (selectedKeys.size > 0) {
    const selectionMatched = filterValidadesByActiveSelection(baseValid, cid, selectedKeys);
    if (selectionMatched.length > 0) {
      return selectionMatched;
    }
    // If stored selection keys only belong to older counts and match 0 items in 'latest',
    // automatically show the full latest count instead of showing an empty Workstation.
    if (selectedColetaFilter === 'latest') {
      return baseValid;
    }
    return selectionMatched;
  }

  if (initialized && selectedKeys.size === 0) {
    // In 'latest' mode, never leave Workstation blank due to an empty/stale selection flag
    if (selectedColetaFilter === 'latest') {
      return baseValid;
    }
    return [];
  }

  return baseValid;
}

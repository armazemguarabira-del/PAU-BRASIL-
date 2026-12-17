import { ValidadeRow } from '../types';
import { isValidadeDeleted, getValidadeQty, formatDateToBR } from './fefoDefaultData';
import { getValidadeUniqueId, getValidadeDateInfo } from '../components/ValidadesRecolhidasModal';
import { getDashboardAdjustments } from './fefoDashboardAdjustments';

const inMemorySelectedKeys = new Map<string, Set<string>>();
const inMemoryUpdatedAt = new Map<string, number>();
const inMemoryInitialized = new Map<string, boolean>();

function resolveSelKeys(companyId?: string): string[] {
  const raw = String(companyId || 'demo').trim() || 'demo';
  const norm = raw === 'emp_dono' || raw === 'all' ? 'demo' : raw;
  return norm === raw ? [raw] : [norm, raw];
}

function evictRedundantValidadeCaches(): void {
  try {
    const candidates: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (
        k &&
        (k.startsWith('armazem_validades_') ||
          (k.startsWith('hybrid_col:') && k.endsWith(':validades')))
      ) {
        candidates.push(k);
      }
    }
    candidates.forEach(k => {
      try { localStorage.removeItem(k); } catch (_) {}
    });
  } catch (_) {}
}

function safeSetLocalStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (_) {
    evictRedundantValidadeCaches();
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

export function getSelectedValidadesKeys(companyId: string): Set<string> {
  const keysList = resolveSelKeys(companyId);
  let bestTs = -1;
  let bestSet: Set<string> | null = null;

  for (const cid of keysList) {
    const memTs = inMemoryUpdatedAt.get(cid) || 0;
    const memSet = inMemorySelectedKeys.get(cid);
    if (memSet && memTs >= bestTs) {
      bestTs = memTs;
      bestSet = new Set(memSet);
    }
    try {
      const tsRaw = localStorage.getItem(`fefo_selected_validades_updatedAt_${cid}`);
      const lsTs = tsRaw ? Number(tsRaw) || 0 : 0;
      const saved = localStorage.getItem(`fefo_selected_validades_${cid}`);
      if (saved) {
        const arr = JSON.parse(saved);
        if (Array.isArray(arr) && (bestSet === null || lsTs > bestTs)) {
          bestTs = lsTs;
          bestSet = new Set(arr);
        }
      }
    } catch (e) {
      console.warn('Erro ao carregar selectedValidadesKeys:', e);
    }
  }

  return bestSet || new Set<string>();
}

export function getSelectedValidadesUpdatedAt(companyId: string): number {
  let maxTs = 0;
  for (const cid of resolveSelKeys(companyId)) {
    const memTs = inMemoryUpdatedAt.get(cid) || 0;
    if (memTs > maxTs) maxTs = memTs;
    try {
      const raw = localStorage.getItem(`fefo_selected_validades_updatedAt_${cid}`);
      const parsed = raw ? Number(raw) : 0;
      if (Number.isFinite(parsed) && parsed > maxTs) maxTs = parsed;
    } catch (_) {}
  }
  return maxTs;
}

export function saveSelectedValidadesKeys(keys: Set<string>, companyId: string, explicitUpdatedAtMs?: number): number {
  const keysList = resolveSelKeys(companyId);
  const cid = keysList[0];
  const prevTs = getSelectedValidadesUpdatedAt(cid);
  const nextTs = explicitUpdatedAtMs && explicitUpdatedAtMs > 0
    ? Math.max(explicitUpdatedAtMs, prevTs)
    : Math.max(Date.now(), prevTs + 1);

  const arr = Array.from(keys);
  for (const kId of keysList) {
    inMemorySelectedKeys.set(kId, new Set(arr));
    inMemoryUpdatedAt.set(kId, nextTs);
    inMemoryInitialized.set(kId, true);
  }

  try {
    const jsonArr = JSON.stringify(arr);
    safeSetLocalStorage(`fefo_selected_validades_${cid}`, jsonArr);
    safeSetLocalStorage(`fefo_selected_validades_initialized_${cid}`, 'true');
    safeSetLocalStorage(`fefo_selected_validades_updatedAt_${cid}`, String(nextTs));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('fefo_selection_updated', { detail: { companyId: cid, count: keys.size, updatedAtMs: nextTs } }));
      window.dispatchEvent(new Event('storage'));
    }
  } catch (e) {
    console.error('Erro ao salvar selectedValidadesKeys:', e);
  }
  return nextTs;
}

export function batchToggleSelectionKeys(
  currentKeys: Set<string>,
  targetKeys: string[],
  select: boolean
): Set<string> {
  const next = new Set(currentKeys);
  for (const k of targetKeys) {
    if (!k) continue;
    if (select) next.add(k);
    else next.delete(k);
  }
  return next;
}

export function hasSelectionInitialized(companyId: string): boolean {
  for (const cid of resolveSelKeys(companyId)) {
    if (inMemoryInitialized.get(cid)) return true;
    try {
      if (localStorage.getItem(`fefo_selected_validades_initialized_${cid}`) === 'true') return true;
    } catch (_) {}
  }
  return false;
}

/**
 * Filtra a lista de validades aplicando a seleção persistida do usuário.
 * Se nenhuma validade estiver selecionada e ainda não foi inicializada, retorna todas não-deletadas.
 * Se houver seleção ativa (ou se já foi inicializado), retorna estritamente os itens selecionados.
 */
const stripIdxSuffix = (k: string): string => String(k || '').replace(/_\d+$/, '');

export function filterValidadesByActiveSelection(
  allValidades: ValidadeRow[],
  companyId: string,
  explicitKeys?: Set<string>
): ValidadeRow[] {
  const selectedKeys = explicitKeys || getSelectedValidadesKeys(companyId);
  const initialized = hasSelectionInitialized(companyId);
  const adjustments = getDashboardAdjustments(companyId);

  // Se o usuário selecionou chaves, aplica filtro com verificação robusta
  if (selectedKeys.size > 0) {
    const normalizedSelected = new Set<string>();
    selectedKeys.forEach(k => normalizedSelected.add(stripIdxSuffix(k)));

    return allValidades.filter((item) => {
      if (isValidadeDeleted(item, companyId)) return false;
      const cod = String(item.codigo || '').replace(/^0+/, '').trim();
      const valBR = formatDateToBR(item.validade || '');
      const adj = adjustments[`${cod}_${valBR}`];
      if (adj && adj.isExcluded) return false;

      const qty = getValidadeQty(item);
      const hasAdj = (item as any)._hasDashboardAdjustment || (adj && !adj.isExcluded);
      if (qty <= 0 && !hasAdj) return false;

      const key = getValidadeUniqueId(item);
      if (selectedKeys.has(key) || normalizedSelected.has(stripIdxSuffix(key))) return true;
      if ((item as any)._uniqueKey && (selectedKeys.has((item as any)._uniqueKey) || normalizedSelected.has(stripIdxSuffix((item as any)._uniqueKey)))) return true;
      if (item._docId && selectedKeys.has(item._docId)) return true;
      if (item.id !== undefined && item.id !== null && selectedKeys.has(String(item.id))) return true;
      if (selectedKeys.has(`adj_${cod}_${valBR}`)) return true;
      if (adj?.validadeOriginal && selectedKeys.has(`adj_${cod}_${adj.validadeOriginal}`)) return true;

      // Verificação por código e validade na mesma coleta (quando aplicável)
      const itemColetaIso = getValidadeDateInfo(item).isoDate;
      for (const k of selectedKeys) {
        const sk = String(k);
        if ((sk.includes(`_${cod}_`) || sk.startsWith(`${cod}_`)) && (sk.includes(valBR) || (item.validade && sk.includes(item.validade)))) {
          const isoMatch = sk.match(/20\d{2}-\d{2}-\d{2}/);
          if (isoMatch && itemColetaIso && isoMatch[0] === itemColetaIso) {
            return true;
          }
        }
      }

      return false;
    });
  }

  // Se já foi inicializado e tem 0 selecionados, significa que o usuário desselecionou tudo
  if (initialized && selectedKeys.size === 0) {
    return [];
  }

  // Caso inicial sem filtro configurado: retorna todos não deletados com quantidade positiva
  return allValidades.filter(item => {
    if (isValidadeDeleted(item, companyId)) return false;
    return getValidadeQty(item) > 0 || (item as any)._hasDashboardAdjustment;
  });
}

/**
 * Agrupa as validades por data de coleta para exibição amigável
 */
export function getValidadesColetasSummary(validades: ValidadeRow[]): {
  date: string;
  displayDate: string;
  totalLotes: number;
  totalCaixas: number;
}[] {
  const groups: Record<string, { displayDate: string; totalLotes: number; totalCaixas: number }> = {};

  validades.forEach(item => {
    const { isoDate, displayDate } = getValidadeDateInfo(item);
    const qty = getValidadeQty(item);
    if (!groups[isoDate]) {
      groups[isoDate] = { displayDate, totalLotes: 0, totalCaixas: 0 };
    }
    groups[isoDate].totalLotes += 1;
    groups[isoDate].totalCaixas += qty;
  });

  return Object.entries(groups)
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, data]) => ({
      date,
      displayDate: data.displayDate,
      totalLotes: data.totalLotes,
      totalCaixas: data.totalCaixas
    }));
}

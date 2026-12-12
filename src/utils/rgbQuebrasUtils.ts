import { QuebraRow } from '../types';
import { getItemHlInfo, getItemValorReal } from '../components/WqiTab';

export type RgbGroup = '600' | '1L' | '300';
export type RgbGroupFilter = 'TODOS' | RgbGroup;

export interface RgbCatalogItem {
  codProduto: string;
  descricao: string;
  grupoRgb: RgbGroup;
  custoEmbalagem: number;
  tipo3: 'RGB';
}

export const RGB_GROUP_COSTS: Record<RgbGroup, number> = {
  '600': 1.66,
  '1L': 2.68,
  '300': 0.66
};

export const RGB_CATALOG_ITEMS: RgbCatalogItem[] = [
  // Grupo 600 (TIPO 2 = R$ 1,66)
  { codProduto: '2538', descricao: 'ANTARCTICA PILSEN 600ML', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '2548', descricao: 'BUDWEISER 600ML', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '982', descricao: 'SKOL 600ML', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '2546', descricao: 'ORIGINAL 600ML', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '988', descricao: 'BRAHMA CHOPP 600ML', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '33857', descricao: 'STELLA ARTOIS PURE GOLD 600ML', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '23186', descricao: 'SPATEN N 600ML', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '20530', descricao: 'STELLA ARTOIS 600 ML', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '32785', descricao: 'CORONA EXTRA N ONE WAY 600ML GARRAFEIRA C/24', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '21668', descricao: 'SPATEN N ONE WAY 600ML CX C/12 NP ARTE', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '20535', descricao: 'STELLA ARTOIS ONE WAY 600ML CX C/12 NPAL', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },
  { codProduto: '38172', descricao: 'STELLA ARTOIS PURE GOLD ONE WAY 600ML CX C12 NP', grupoRgb: '600', custoEmbalagem: 1.66, tipo3: 'RGB' },

  // Grupo 1L (TIPO 2 = R$ 2,68)
  { codProduto: '1743', descricao: 'ANTARCTICA PILSEN GFA VD 1L COM TTC', grupoRgb: '1L', custoEmbalagem: 2.68, tipo3: 'RGB' },
  { codProduto: '35331', descricao: 'BUDWEISER GFA VD 1L', grupoRgb: '1L', custoEmbalagem: 2.68, tipo3: 'RGB' },
  { codProduto: '1388', descricao: 'SKOL GFA VD 1L 2,99', grupoRgb: '1L', custoEmbalagem: 2.68, tipo3: 'RGB' },
  { codProduto: '1695', descricao: 'BRAHMA CHOPP GFA VD 1L COM TTC', grupoRgb: '1L', custoEmbalagem: 2.68, tipo3: 'RGB' },
  { codProduto: '29253', descricao: 'ORIGINAL GFA VD 1L', grupoRgb: '1L', custoEmbalagem: 2.68, tipo3: 'RGB' },

  // Grupo 300 (TIPO 2 = R$ 0,66)
  { codProduto: '13205', descricao: 'SKOL GFA VD 300ML CX C/23', grupoRgb: '300', custoEmbalagem: 0.66, tipo3: 'RGB' },
  { codProduto: '13201', descricao: 'BRAHMA CHOPP GFA VD 300ML CX C/23', grupoRgb: '300', custoEmbalagem: 0.66, tipo3: 'RGB' },
  { codProduto: '20217', descricao: 'ORIGINAL GFA VD 300ML CX C/23', grupoRgb: '300', custoEmbalagem: 0.66, tipo3: 'RGB' },
  { codProduto: '13203', descricao: 'ANTARCTICA PILSEN GFA VD 300ML CX C/23', grupoRgb: '300', custoEmbalagem: 0.66, tipo3: 'RGB' }
];

const normalizeCode = (raw?: string | number | null): string => {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/^0+/, '').toUpperCase();
};

const normalizeText = (raw?: string | null): string => {
  return String(raw || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
};

export const RGB_CATALOG_BY_CODE = new Map<string, RgbCatalogItem>(
  RGB_CATALOG_ITEMS.map(item => [normalizeCode(item.codProduto), item])
);

const RGB_ALIAS_BY_DESC = new Map<string, RgbCatalogItem>(
  RGB_CATALOG_ITEMS.map(item => [normalizeText(item.descricao), item])
);

export function getRgbItemSpec(row: Pick<QuebraRow, 'codProduto' | 'descricao'> | { codProduto?: string | number; descricao?: string }): RgbCatalogItem | null {
  const cleanCode = normalizeCode(row.codProduto);
  if (cleanCode && cleanCode !== 'S/C' && cleanCode !== '-') {
    return RGB_CATALOG_BY_CODE.get(cleanCode) || null;
  }
  const cleanDesc = normalizeText(row.descricao);
  if (!cleanDesc) return null;
  return RGB_ALIAS_BY_DESC.get(cleanDesc) || null;
}

export function isRgbItem(row: Pick<QuebraRow, 'codProduto' | 'descricao'>): boolean {
  return getRgbItemSpec(row) !== null;
}

export function matchesRgbFilter(
  row: Pick<QuebraRow, 'codProduto' | 'descricao'>,
  rgbOnly: boolean,
  groupFilter: RgbGroupFilter = 'TODOS'
): boolean {
  if (!rgbOnly && groupFilter === 'TODOS') return true;
  const spec = getRgbItemSpec(row);
  if (!spec) return false;
  if (groupFilter !== 'TODOS' && spec.grupoRgb !== groupFilter) return false;
  return true;
}

export function getRgbPackagingCostForRow(row: Pick<QuebraRow, 'codProduto' | 'descricao' | 'quantidade'>): number {
  const spec = getRgbItemSpec(row);
  if (!spec) return 0;
  const qty = Number(row.quantidade) || 0;
  if (qty <= 0) return 0;
  return qty * spec.custoEmbalagem;
}

export interface RgbGroupSummary {
  grupo: RgbGroup;
  custoUnitario: number;
  ocorrencias: number;
  unidades: number;
  custoEmbalagemTotal: number;
  valorProdutoTotal: number;
  volumeHlTotal: number;
}

export interface RgbSummary {
  totalOcorrencias: number;
  totalUnidades: number;
  totalCustoEmbalagem: number;
  totalValorProduto: number;
  totalVolumeHl: number;
  distinctSkusCount: number;
  byGroup: Record<RgbGroup, RgbGroupSummary>;
}

const createEmptyGroupSummary = (grupo: RgbGroup): RgbGroupSummary => ({
  grupo,
  custoUnitario: RGB_GROUP_COSTS[grupo],
  ocorrencias: 0,
  unidades: 0,
  custoEmbalagemTotal: 0,
  valorProdutoTotal: 0,
  volumeHlTotal: 0
});

export function calculateRgbSummary(rows: QuebraRow[], groupFilter: RgbGroupFilter = 'TODOS'): RgbSummary {
  const byGroup: Record<RgbGroup, RgbGroupSummary> = {
    '600': createEmptyGroupSummary('600'),
    '1L': createEmptyGroupSummary('1L'),
    '300': createEmptyGroupSummary('300')
  };

  let totalOcorrencias = 0;
  let totalUnidades = 0;
  let totalCustoEmbalagem = 0;
  let totalValorProduto = 0;
  let totalVolumeHl = 0;
  const distinctCodes = new Set<string>();

  rows.forEach(row => {
    const spec = getRgbItemSpec(row);
    if (!spec) return;
    if (groupFilter !== 'TODOS' && spec.grupoRgb !== groupFilter) return;

    const qty = Number(row.quantidade) || 0;
    const pkgCost = qty > 0 ? qty * spec.custoEmbalagem : 0;
    const prodValor = getItemValorReal(row);
    const hl = getItemHlInfo(row).totalHl;

    totalOcorrencias += 1;
    totalUnidades += qty;
    totalCustoEmbalagem += pkgCost;
    totalValorProduto += prodValor;
    totalVolumeHl += hl;
    distinctCodes.add(spec.codProduto);

    const g = byGroup[spec.grupoRgb];
    g.ocorrencias += 1;
    g.unidades += qty;
    g.custoEmbalagemTotal += pkgCost;
    g.valorProdutoTotal += prodValor;
    g.volumeHlTotal += hl;
  });

  (['600', '1L', '300'] as RgbGroup[]).forEach(key => {
    byGroup[key].custoEmbalagemTotal = Math.round(byGroup[key].custoEmbalagemTotal * 100) / 100;
    byGroup[key].valorProdutoTotal = Math.round(byGroup[key].valorProdutoTotal * 100) / 100;
    byGroup[key].volumeHlTotal = Math.round(byGroup[key].volumeHlTotal * 100) / 100;
  });

  return {
    totalOcorrencias,
    totalUnidades,
    totalCustoEmbalagem: Math.round(totalCustoEmbalagem * 100) / 100,
    totalValorProduto: Math.round(totalValorProduto * 100) / 100,
    totalVolumeHl: Math.round(totalVolumeHl * 100) / 100,
    distinctSkusCount: distinctCodes.size,
    byGroup
  };
}

export interface MonthlyValorHlPoint {
  monthKey: string;
  monthLabel: string;
  valorRS: number;
  volumeHL: number;
  unidades: number;
  custoEmbalagemRgb: number;
  ocorrencias: number;
}

const MONTH_ABBR_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

export function extractRowISODate(row: Partial<QuebraRow> & { Data?: string }): string {
  const isoRaw = String(row.dataISO || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(isoRaw)) {
    return isoRaw.slice(0, 10);
  }
  const dataRaw = String(row.data || row.Data || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(dataRaw)) {
    return dataRaw.slice(0, 10);
  }
  if (dataRaw.includes('/')) {
    const parts = dataRaw.split(' ')[0].split('/');
    if (parts.length === 3) {
      const dd = parts[0].padStart(2, '0');
      const mm = parts[1].padStart(2, '0');
      const yyyy = parts[2].length === 2 ? `20${parts[2]}` : parts[2].slice(0, 4);
      if (/^\d{4}$/.test(yyyy) && /^\d{2}$/.test(mm) && /^\d{2}$/.test(dd)) {
        return `${yyyy}-${mm}-${dd}`;
      }
    }
  }
  return '';
}

export function formatMonthKeyLabel(monthKey: string): string {
  const [year, month] = monthKey.split('-');
  const mIdx = parseInt(month, 10) - 1;
  if (isNaN(mIdx) || mIdx < 0 || mIdx > 11) return monthKey;
  return `${MONTH_ABBR_PT[mIdx]}/${year.slice(-2)}`;
}

export function buildMonthlyValorHlSeries(rows: QuebraRow[]): MonthlyValorHlPoint[] {
  const map = new Map<string, {
    valorRS: number;
    volumeHL: number;
    unidades: number;
    custoEmbalagemRgb: number;
    ocorrencias: number;
  }>();

  rows.forEach(row => {
    const iso = extractRowISODate(row as QuebraRow & { Data?: string });
    if (!iso || iso.length < 7) return;
    const monthKey = iso.slice(0, 7);

    let bucket = map.get(monthKey);
    if (!bucket) {
      bucket = { valorRS: 0, volumeHL: 0, unidades: 0, custoEmbalagemRgb: 0, ocorrencias: 0 };
      map.set(monthKey, bucket);
    }

    bucket.valorRS += getItemValorReal(row);
    bucket.volumeHL += getItemHlInfo(row).totalHl;
    bucket.unidades += Number(row.quantidade) || 0;
    bucket.custoEmbalagemRgb += getRgbPackagingCostForRow(row);
    bucket.ocorrencias += 1;
  });

  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([monthKey, b]) => ({
      monthKey,
      monthLabel: formatMonthKeyLabel(monthKey),
      valorRS: Math.round(b.valorRS * 100) / 100,
      volumeHL: Math.round(b.volumeHL * 100) / 100,
      unidades: b.unidades,
      custoEmbalagemRgb: Math.round(b.custoEmbalagemRgb * 100) / 100,
      ocorrencias: b.ocorrencias
    }));
}

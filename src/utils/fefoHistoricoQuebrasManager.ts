import { ValidadeRow } from '../types';
import { calcularQuebrasFefoEstoqueXEstoque, calcularQuebrasFefoEstoqueXPicking } from './matrizBlocos';
import { PRODUCT_MASTER_DATA } from '../data/productMasterData';
import { gerarFefoBreakHistoryConsolidado } from './fefoDataGenerator';

function getProductPrice(codigo: string | number): number {
  const numCod = Number(codigo);
  const found = PRODUCT_MASTER_DATA.find(p => p.cod === numCod);
  return found?.valor || 35.0;
}

export type FefoBreakType = 'ESTOQUE_X_ESTOQUE' | 'ESTOQUE_X_PICKING';
export type FefoBreakStatus = 'pendente' | 'em_andamento' | 'concluido';

export interface FefoBreakItem {
  id: string;
  tipo: FefoBreakType;
  dataIdentificacao: string; // 'DD/MM/YYYY' (mesmo dia da coleta: Sexta-feira)
  semanaNumero: number;
  codigo: string;
  descricao: string;
  posicaoOrigem: string;  // Posição do lote com validade mais antiga (que deveria sair antes)
  posicaoDestino: string; // Posição do lote com validade mais nova (que está na frente)
  loteMaisVelho: string;  // Lote mais crítico / menor vencimento
  loteMaisNovo: string;   // Lote mais novo que está obstruindo ou no picking
  validadeMaisVelho: string;
  validadeMaisNovo: string;
  diasInversao: number;
  quantidadeCaixas: number;
  caixasMaisVelho: number;
  caixasMaisNovo: number;
  valorRiscoRS: number;
  status: FefoBreakStatus;
  responsavel: string; // Executor oficial (Ronildo / Marivaldo)
  delegadoPor?: string; // Gilson Rosa (Conferente / Auditor)
  dataDelegacao?: string; // Data e hora da delegação (mesmo dia da coleta)
  dataConclusao?: string; // Data e hora em que foi concluído pelo empilhador
  acaoOperacional: string;
  observacao?: string;
  tratativaDetalhada?: string;
  atualizadoEm?: string;
}

const STORAGE_KEY_FEFO_HISTORY = 'af_fefo_historico_quebras_v3';
const inMemoryBreakHistory = new Map<string, FefoBreakItem[]>();

function normalizeBreakCid(companyId: string = 'demo'): string {
  const clean = String(companyId || 'demo').trim();
  return !clean || clean === 'emp_dono' || clean === 'all' ? 'demo' : clean;
}

export function getFefoBreakHistory(companyId: string = 'demo'): FefoBreakItem[] {
  const cid = normalizeBreakCid(companyId);
  const mem = inMemoryBreakHistory.get(cid);
  if (mem && mem.length > 0) return mem;
  if (typeof window === 'undefined') return [];
  try {
    const raw =
      localStorage.getItem(`${STORAGE_KEY_FEFO_HISTORY}_${cid}`) ||
      localStorage.getItem(`${STORAGE_KEY_FEFO_HISTORY}_${companyId}`) ||
      localStorage.getItem(STORAGE_KEY_FEFO_HISTORY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const cleaned = parsed.filter((item: any) => !String(item?.id || '').startsWith('fefo-break-'));
        inMemoryBreakHistory.set(cid, cleaned);
        return cleaned;
      }
    }
  } catch (e) {
    console.error('Erro ao ler histórico de quebras FEFO:', e);
  }
  return [];
}

export function saveFefoBreakHistory(items: FefoBreakItem[], companyId: string = 'demo', silent: boolean = false): void {
  const cid = normalizeBreakCid(companyId);
  inMemoryBreakHistory.set(cid, items);
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY_FEFO_HISTORY);
    localStorage.setItem(`${STORAGE_KEY_FEFO_HISTORY}_${cid}`, JSON.stringify(items));
    if (!silent) {
      window.dispatchEvent(new CustomEvent('fefo_break_history_updated', { detail: { companyId: cid, count: items.length } }));
    }
  } catch (e) {
    console.warn('Erro ao salvar histórico de quebras FEFO (mantido em memória):', e);
  }
}

/**
 * Atualiza o status de uma quebra de FEFO no histórico (pendente -> em_andamento -> concluido)
 */
export function updateFefoBreakStatus(
  id: string,
  newStatus: FefoBreakStatus,
  observacao?: string,
  responsavel?: string,
  dataConclusao?: string,
  companyId: string = 'demo'
): FefoBreakItem[] {
  const current = getFefoBreakHistory(companyId);
  const nowStr = new Date().toLocaleDateString('pt-BR');
  const nowIso = new Date().toISOString();

  const updated = current.map(item => {
    if (item.id === id) {
      return {
        ...item,
        status: newStatus,
        observacao: observacao !== undefined ? observacao : item.observacao,
        tratativaDetalhada: observacao !== undefined ? observacao : item.tratativaDetalhada,
        responsavel: responsavel || item.responsavel,
        dataConclusao: newStatus === 'concluido' ? (dataConclusao || item.dataConclusao || `${nowStr} 08:30`) : undefined,
        atualizadoEm: nowIso
      };
    }
    return item;
  });

  saveFefoBreakHistory(updated, companyId);
  return updated;
}

/**
 * Converte data ISO ou BR para DD/MM/YYYY
 */
export function formatToBrDate(dateStr: string): string {
  if (!dateStr) return '';
  const clean = String(dateStr).trim();
  if (clean.includes('/')) return clean;
  if (clean.includes('-')) {
    const parts = clean.split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
  }
  return clean;
}

/**
 * Converte data BR ou ISO para YYYY-MM-DD para comparações
 */
export function formatToIsoDate(dateStr: string): string {
  if (!dateStr) return '';
  const clean = String(dateStr).trim();
  if (clean.includes('-') && clean.length === 10) return clean;
  if (clean.includes('/')) {
    const parts = clean.split('/');
    if (parts.length === 3) {
      const day = parts[0].padStart(2, '0');
      const month = parts[1].padStart(2, '0');
      const year = parts[2].length === 2 ? `20${parts[2]}` : parts[2];
      return `${year}-${month}-${day}`;
    }
  }
  return clean;
}

export const MESES_ANO = [
  { key: '01', label: 'Janeiro', shortLabel: 'Jan' },
  { key: '02', label: 'Fevereiro', shortLabel: 'Fev' },
  { key: '03', label: 'Março', shortLabel: 'Mar' },
  { key: '04', label: 'Abril', shortLabel: 'Abr' },
  { key: '05', label: 'Maio', shortLabel: 'Mai' },
  { key: '06', label: 'Junho', shortLabel: 'Jun' },
  { key: '07', label: 'Julho', shortLabel: 'Jul' },
  { key: '08', label: 'Agosto', shortLabel: 'Ago' },
  { key: '09', label: 'Setembro', shortLabel: 'Set' },
  { key: '10', label: 'Outubro', shortLabel: 'Out' },
  { key: '11', label: 'Novembro', shortLabel: 'Nov' },
  { key: '12', label: 'Dezembro', shortLabel: 'Dez' }
] as const;

export interface MonthlyFefoBreakSummary {
  key: string;
  label: string;
  shortLabel: string;
  isCurrentMonth: boolean;
  total: number;
  criticos: number;
  pendentes: number;
  emAndamento: number;
  concluidos: number;
  totalCaixas: number;
  totalValorRS: number;
  resolucaoPct: number;
}

export function getCurrentMonthKey(referenceDate: Date = new Date()): string {
  return String(referenceDate.getMonth() + 1).padStart(2, '0');
}

export function getItemMonthKey(dataIdentificacao?: string): string {
  const iso = formatToIsoDate(dataIdentificacao || '');
  if (iso && iso.length >= 7) {
    return iso.slice(5, 7);
  }
  return '';
}

export function getMonthlyFefoBreakSummary(
  items: FefoBreakItem[],
  referenceDate: Date = new Date()
): MonthlyFefoBreakSummary[] {
  const currentMonth = getCurrentMonthKey(referenceDate);

  return MESES_ANO.map((m) => {
    const monthItems = items.filter((item) => getItemMonthKey(item.dataIdentificacao) === m.key);
    const total = monthItems.length;
    const criticos = monthItems.filter((i) => i.diasInversao > 30).length;
    const pendentes = monthItems.filter((i) => i.status === 'pendente').length;
    const emAndamento = monthItems.filter((i) => i.status === 'em_andamento').length;
    const concluidos = monthItems.filter((i) => i.status === 'concluido').length;
    const totalCaixas = monthItems.reduce((acc, i) => acc + (i.quantidadeCaixas || 0), 0);
    const totalValorRS = monthItems.reduce((acc, i) => acc + (i.valorRiscoRS || 0), 0);
    const resolucaoPct = total > 0 ? Math.round((concluidos / total) * 100) : 100;

    return {
      key: m.key,
      label: m.label,
      shortLabel: m.shortLabel,
      isCurrentMonth: m.key === currentMonth,
      total,
      criticos,
      pendentes,
      emAndamento,
      concluidos,
      totalCaixas,
      totalValorRS,
      resolucaoPct
    };
  });
}

/**
 * Sincroniza a lista completa de validades reais com o histórico de quebras de FEFO em todos os 12 meses,
 * preservando tratativas salvas pelo usuário e descartando entradas antigas quebradas (sem dias/validades válidos).
 */
export function syncFefoBreakHistoryFromValidades(
  validades: ValidadeRow[],
  companyId: string = 'demo',
  silent: boolean = true
): FefoBreakItem[] {
  const currentHistory = getFefoBreakHistory(companyId);
  if (!Array.isArray(validades) || validades.length === 0) {
    return currentHistory;
  }

  const realItems = gerarFefoBreakHistoryConsolidado(validades);
  const existingById = new Map(currentHistory.map(item => [item.id, item]));
  const merged = realItems.map(item => {
    const prev = existingById.get(item.id);
    return prev
      ? {
          ...item,
          status: prev.status,
          observacao: prev.observacao,
          tratativaDetalhada: prev.tratativaDetalhada,
          responsavel: prev.responsavel || item.responsavel,
          dataConclusao: prev.dataConclusao
        }
      : item;
  });

  // Mantém apenas itens legados/manuais válidos (descarta entradas corrompidas antigas com validade vazia ou dias <= 0)
  currentHistory.forEach(item => {
    const isCorruptedLegacy =
      String(item.id || '').startsWith('fefo-real-') &&
      (!item.validadeMaisVelho || Number(item.diasInversao || 0) <= 0);
    if (!isCorruptedLegacy && !merged.some(m => m.id === item.id)) {
      merged.push(item);
    }
  });

  saveFefoBreakHistory(merged, companyId, silent);
  return merged;
}

export function calculateFefoBreakMetrics(items: FefoBreakItem[]) {
  const total = items.length;
  const pendentes = items.filter(i => i.status === 'pendente').length;
  const emAndamento = items.filter(i => i.status === 'em_andamento').length;
  const concluidos = items.filter(i => i.status === 'concluido').length;
  const criticos = items.filter(i => i.diasInversao > 30).length;
  const moderados = items.filter(i => i.diasInversao > 14 && i.diasInversao <= 30).length;
  const leves = items.filter(i => i.diasInversao <= 14).length;
  const alertas = items.filter(i => i.diasInversao <= 30).length;

  const totalCaixas = items.reduce((acc, i) => acc + (i.quantidadeCaixas || 0), 0);
  const totalValorRS = items.reduce((acc, i) => acc + (i.valorRiscoRS || 0), 0);
  const resolucaoPct = total > 0 ? Math.round((concluidos / total) * 100) : 100;
  const aderenciaFefo = total > 0 ? Math.max(0, Math.round(((total - pendentes) / total) * 1000) / 10) : 100;

  return {
    total,
    pendentes,
    emAndamento,
    concluidos,
    criticos,
    moderados,
    leves,
    alertas,
    totalCaixas,
    totalValorRS,
    resolucaoPct,
    aderenciaFefo
  };
}

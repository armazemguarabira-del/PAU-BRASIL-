import React, { useState, useEffect, useMemo } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell
} from 'recharts';
import {
  Calendar,
  CheckCircle,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Layers,
  Search,
  ShieldAlert,
  Truck,
  X,
  ArrowRightLeft,
  Boxes,
  RefreshCw,
  Edit3,
  AlertTriangle
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { Usuario, Empresa, ValidadeRow } from '../types';
import {
  FefoBreakItem,
  FefoBreakStatus,
  FefoBreakType,
  MESES_ANO,
  getFefoBreakHistory,
  saveFefoBreakHistory,
  updateFefoBreakStatus,
  syncFefoBreakHistoryFromValidades,
  calculateFefoBreakMetrics,
  getCurrentMonthKey,
  getItemMonthKey,
  getMonthlyFefoBreakSummary,
  formatToIsoDate,
  formatToBrDate
} from '../utils/fefoHistoricoQuebrasManager';

interface FefoQuebrasAnualWorkspaceProps {
  mode: FefoBreakType;
  validadesList: ValidadeRow[];
  user: Usuario;
  empresa: Empresa | null;
  onRefresh?: () => void;
}

export const FefoQuebrasAnualWorkspace: React.FC<FefoQuebrasAnualWorkspaceProps> = ({
  mode,
  validadesList,
  user,
  empresa,
  onRefresh
}) => {
  const isPicking = mode === 'ESTOQUE_X_PICKING';
  const companyId = empresa?.id || user?.empresaId || 'demo';

  const currentMonthKey = useMemo(() => getCurrentMonthKey(), []);
  const currentYear = useMemo(() => new Date().getFullYear(), []);
  const currentMonthMeta = useMemo(
    () => MESES_ANO.find(m => m.key === currentMonthKey) || MESES_ANO[MESES_ANO.length - 1],
    [currentMonthKey]
  );

  // Histórico consolidado em todos os 12 meses
  const [historyItems, setHistoryItems] = useState<FefoBreakItem[]>(() => getFefoBreakHistory(companyId));

  useEffect(() => {
    if (Array.isArray(validadesList) && validadesList.length > 0) {
      const synced = syncFefoBreakHistoryFromValidades(validadesList, companyId, true);
      setHistoryItems(synced);
    } else {
      setHistoryItems(getFefoBreakHistory(companyId));
    }
  }, [validadesList, companyId]);

  useEffect(() => {
    const handleUpdate = () => {
      setHistoryItems(getFefoBreakHistory(companyId));
    };
    window.addEventListener('fefo_break_history_updated', handleUpdate);
    window.addEventListener('fefo_auditoria_updated', handleUpdate);
    return () => {
      window.removeEventListener('fefo_break_history_updated', handleUpdate);
      window.removeEventListener('fefo_auditoria_updated', handleUpdate);
    };
  }, [companyId]);

  // Inicia focado no mês atual para identificação imediata
  const [selectedMes, setSelectedMes] = useState<string>(currentMonthKey);

  // Filtros de refinamento
  const [statusFilter, setStatusFilter] = useState<'todos' | FefoBreakStatus>('todos');
  const [gravidadeFilter, setGravidadeFilter] = useState<'todos' | 'critica' | 'moderada' | 'leve'>('todos');
  const [ruaFilter, setRuaFilter] = useState<string>('todos');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // Intervalo de datas opcional
  const [useCustomDateRange, setUseCustomDateRange] = useState<boolean>(false);
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [dateField, setDateField] = useState<'identificacao' | 'validade'>('identificacao');

  // Confirmação inline de conclusão em lote (sem window.confirm)
  const [confirmBatchComplete, setConfirmBatchComplete] = useState<boolean>(false);

  // Modal de tratativa
  const [selectedItemForEdit, setSelectedItemForEdit] = useState<FefoBreakItem | null>(null);
  const [editStatus, setEditStatus] = useState<FefoBreakStatus>('concluido');
  const [editResponsavel, setEditResponsavel] = useState<string>('JOSE RONILDO DA SILVA (Ronildo - Matrícula G1093)');
  const [editObs, setEditObs] = useState<string>('');
  const [editDataConclusao, setEditDataConclusao] = useState<string>('');
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  // Todos os registros da modalidade (Jan a Dez)
  const modeItems = useMemo(() => {
    return historyItems.filter(item => item.tipo === mode);
  }, [historyItems, mode]);

  // Meses que possuem coleta de validade registrada na base
  const collectedMonthsSet = useMemo(() => {
    const months = new Set<string>();
    (validadesList || []).forEach(v => {
      const anyV = v as any;
      const rawDate = String(v.dataColeta || anyV.data_coleta || anyV.data || anyV.dataRegistro || v.cadastradoEm || '').trim();
      const iso = formatToIsoDate(rawDate);
      if (iso && iso.length >= 7) {
        months.add(iso.slice(5, 7));
      }
    });
    modeItems.forEach(item => {
      const mk = getItemMonthKey(item.dataIdentificacao);
      if (mk) months.add(mk);
    });
    return months;
  }, [validadesList, modeItems]);

  // Última data de coleta presente na base ou nas quebras
  const latestColetaLabel = useMemo(() => {
    let latestIso = '';
    (validadesList || []).forEach(v => {
      const anyV = v as any;
      const iso = formatToIsoDate(String(v.dataColeta || anyV.data_coleta || anyV.data || anyV.dataRegistro || v.cadastradoEm || ''));
      if (iso > latestIso) latestIso = iso;
    });
    modeItems.forEach(item => {
      const iso = formatToIsoDate(item.dataIdentificacao || '');
      if (iso > latestIso) latestIso = iso;
    });
    return latestIso ? formatToBrDate(latestIso) : '—';
  }, [validadesList, modeItems]);

  // Resumo consolidado dos 12 meses (Jan a Dez)
  const monthlySummaries = useMemo(() => {
    return getMonthlyFefoBreakSummary(modeItems);
  }, [modeItems]);

  // Métricas anuais e do mês atual (sempre coerentes)
  const annualMetrics = useMemo(() => calculateFefoBreakMetrics(modeItems), [modeItems]);
  const currentMonthItems = useMemo(
    () => modeItems.filter(i => getItemMonthKey(i.dataIdentificacao) === currentMonthKey),
    [modeItems, currentMonthKey]
  );
  const currentMonthMetrics = useMemo(
    () => calculateFefoBreakMetrics(currentMonthItems),
    [currentMonthItems]
  );

  // Base escopada pelo mês selecionado (para coerência nos contadores de status)
  const periodScopedItems = useMemo(() => {
    if (selectedMes === 'todos') return modeItems;
    return modeItems.filter(item => getItemMonthKey(item.dataIdentificacao) === selectedMes);
  }, [modeItems, selectedMes]);

  const periodStatusCounts = useMemo(() => {
    return {
      todos: periodScopedItems.length,
      pendente: periodScopedItems.filter(i => i.status === 'pendente').length,
      em_andamento: periodScopedItems.filter(i => i.status === 'em_andamento').length,
      concluido: periodScopedItems.filter(i => i.status === 'concluido').length
    };
  }, [periodScopedItems]);

  // Aplicação dos filtros adicionais
  const filteredItems = useMemo(() => {
    return periodScopedItems.filter(item => {
      if (statusFilter !== 'todos' && item.status !== statusFilter) return false;

      if (gravidadeFilter === 'critica' && item.diasInversao <= 30) return false;
      if (gravidadeFilter === 'moderada' && (item.diasInversao <= 14 || item.diasInversao > 30)) return false;
      if (gravidadeFilter === 'leve' && item.diasInversao > 14) return false;

      if (ruaFilter !== 'todos') {
        const matchOrig = item.posicaoOrigem.toLowerCase().includes(ruaFilter.toLowerCase());
        const matchDest = !isPicking && item.posicaoDestino.toLowerCase().includes(ruaFilter.toLowerCase());
        if (!matchOrig && !matchDest) return false;
      }

      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const hit =
          item.codigo.toLowerCase().includes(q) ||
          item.descricao.toLowerCase().includes(q) ||
          item.loteMaisVelho.toLowerCase().includes(q) ||
          item.loteMaisNovo.toLowerCase().includes(q) ||
          item.posicaoOrigem.toLowerCase().includes(q) ||
          item.posicaoDestino.toLowerCase().includes(q) ||
          item.responsavel.toLowerCase().includes(q);
        if (!hit) return false;
      }

      if (useCustomDateRange && (startDate || endDate)) {
        const targetDate =
          dateField === 'identificacao'
            ? formatToIsoDate(item.dataIdentificacao)
            : formatToIsoDate(item.validadeMaisVelho);
        if (startDate && targetDate < startDate) return false;
        if (endDate && targetDate > endDate) return false;
      }

      return true;
    });
  }, [periodScopedItems, statusFilter, gravidadeFilter, ruaFilter, searchTerm, useCustomDateRange, startDate, endDate, dateField, isPicking]);

  const metrics = useMemo(() => calculateFefoBreakMetrics(filteredItems), [filteredItems]);

  const selectedMonthLabel = useMemo(() => {
    if (selectedMes === 'todos') return `Acumulado Anual (Jan – Dez ${currentYear})`;
    const found = MESES_ANO.find(m => m.key === selectedMes);
    if (!found) return selectedMes;
    return found.key === currentMonthKey
      ? `${found.label} / ${currentYear} (Mês Atual)`
      : `${found.label} / ${currentYear}`;
  }, [selectedMes, currentMonthKey, currentYear]);

  // Ruas disponíveis no período para o seletor
  const availableRuas = useMemo(() => {
    const set = new Set<string>();
    periodScopedItems.forEach(i => {
      const m1 = i.posicaoOrigem.match(/Rua\s*([A-Z0-9]+)/i);
      if (m1) set.add(m1[1].toUpperCase());
      if (!isPicking) {
        const m2 = i.posicaoDestino.match(/Rua\s*([A-Z0-9]+)/i);
        if (m2) set.add(m2[1].toUpperCase());
      }
    });
    return Array.from(set).sort();
  }, [periodScopedItems, isPicking]);

  // Resetar filtro de rua se mudar de mês e a rua não existir nele
  useEffect(() => {
    if (ruaFilter !== 'todos' && !availableRuas.includes(ruaFilter)) {
      setRuaFilter('todos');
    }
    setConfirmBatchComplete(false);
  }, [selectedMes, availableRuas, ruaFilter]);

  const showFeedback = (msg: string) => {
    setFeedbackMsg(msg);
    setTimeout(() => setFeedbackMsg(null), 4000);
  };

  const handleOpenEdit = (item: FefoBreakItem) => {
    setSelectedItemForEdit(item);
    setEditStatus(item.status);
    setEditResponsavel(item.responsavel);
    setEditObs(item.tratativaDetalhada || item.observacao || item.acaoOperacional || '');
    setEditDataConclusao(item.dataConclusao || `${item.dataIdentificacao} 08:30`);
  };

  const handleSaveEdit = () => {
    if (!selectedItemForEdit) return;
    const isDone = editStatus === 'concluido';
    const updated = updateFefoBreakStatus(
      selectedItemForEdit.id,
      editStatus,
      editObs,
      editResponsavel || user.nome || 'JOSE RONILDO DA SILVA',
      isDone ? editDataConclusao || `${selectedItemForEdit.dataIdentificacao} 08:30` : undefined,
      companyId
    );
    setHistoryItems(updated);
    setSelectedItemForEdit(null);
    showFeedback('Tratativa salva com sucesso.');
  };

  const handleConfirmBatchComplete = () => {
    if (filteredItems.length === 0) return;
    const nowStr = new Date().toLocaleDateString('pt-BR');
    const nowIso = new Date().toISOString();
    const visibleIds = new Set(filteredItems.map(f => f.id));

    const next = historyItems.map(item =>
      visibleIds.has(item.id)
        ? {
            ...item,
            status: 'concluido' as FefoBreakStatus,
            dataConclusao: item.dataConclusao || `${nowStr} 08:30`,
            observacao: item.observacao || 'Concluído em lote pelo Gestor.',
            atualizadoEm: nowIso
          }
        : item
    );

    saveFefoBreakHistory(next, companyId);
    setHistoryItems(next);
    setConfirmBatchComplete(false);
    showFeedback(`${filteredItems.length} quebra(s) marcada(s) como concluída(s).`);
  };

  const handleExportExcel = () => {
    const rows = filteredItems.map((item, idx) => ({
      '#': idx + 1,
      'Mês': MESES_ANO.find(m => m.key === getItemMonthKey(item.dataIdentificacao))?.label || '—',
      'Data Coleta': item.dataIdentificacao,
      'SKU': item.codigo,
      'Descrição': item.descricao,
      'Modalidade': isPicking ? 'Estoque x Picking' : 'Estoque x Estoque',
      [isPicking ? 'Pulmão Origem (Mais Antigo)' : 'Origem (Mais Antigo)']: item.posicaoOrigem,
      'Lote Mais Antigo': item.loteMaisVelho,
      'Validade Antiga': item.validadeMaisVelho,
      [isPicking ? 'Picking Destino (Mais Novo)' : 'Destino Frente (Mais Novo)']: item.posicaoDestino,
      'Lote Mais Novo': item.loteMaisNovo,
      'Validade Nova': item.validadeMaisNovo,
      'Dias Inversão': item.diasInversao,
      'Volume (cx)': item.quantidadeCaixas,
      'Valor Risco (R$)': item.valorRiscoRS,
      'Status': item.status.toUpperCase(),
      'Delegado Por': item.delegadoPor || 'Gilson Rosa (Conferente)',
      'Data Delegação': item.dataDelegacao || item.dataIdentificacao,
      'Data Conclusão': item.dataConclusao || 'Pendente',
      'Responsável': item.responsavel,
      'Tratativa': item.tratativaDetalhada || item.observacao || item.acaoOperacional
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    const sheetName = isPicking ? 'Quebras_Estoque_Picking' : 'Quebras_Estoque_Estoque';
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
    XLSX.writeFile(wb, `${sheetName}_${selectedMes}_${currentYear}.xlsx`);
    showFeedback('Planilha Excel exportada com sucesso.');
  };

  // Dados dos 3 gráficos
  const monthlyChartData = useMemo(() => {
    return monthlySummaries.map(m => ({
      key: m.key,
      mes: m.shortLabel,
      mesCompleto: m.label,
      quebras: m.total,
      criticos: m.criticos,
      caixas: m.totalCaixas,
      isCurrentMonth: m.isCurrentMonth,
      isSelected: selectedMes === m.key
    }));
  }, [monthlySummaries, selectedMes]);

  const gravityChartData = useMemo(
    () => [
      { name: 'Crítica (>30d)', count: metrics.criticos, fill: '#dc2626' },
      { name: 'Moderada (15–30d)', count: metrics.moderados, fill: '#d97706' },
      { name: 'Leve (≤14d)', count: metrics.leves, fill: '#2563eb' }
    ],
    [metrics]
  );

  const ruasChartData = useMemo(() => {
    const counts: Record<string, { count: number; caixas: number }> = {};
    filteredItems.forEach(i => {
      const match = i.posicaoOrigem.match(/Rua\s*([A-Z0-9]+)/i);
      const rua = match ? `Rua ${match[1].toUpperCase()}` : 'Outras';
      if (!counts[rua]) counts[rua] = { count: 0, caixas: 0 };
      counts[rua].count += 1;
      counts[rua].caixas += i.quantidadeCaixas || 0;
    });

    return Object.entries(counts)
      .map(([rua, data]) => ({ rua, count: data.count, caixas: data.caixas }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);
  }, [filteredItems]);

  const clearAllFilters = () => {
    setStatusFilter('todos');
    setGravidadeFilter('todos');
    setRuaFilter('todos');
    setSearchTerm('');
    setUseCustomDateRange(false);
    setStartDate('');
    setEndDate('');
  };

  const hasActiveRefinements =
    statusFilter !== 'todos' ||
    gravidadeFilter !== 'todos' ||
    ruaFilter !== 'todos' ||
    Boolean(searchTerm.trim()) ||
    useCustomDateRange;

  return (
    <div className="w-full flex flex-col gap-5 font-sans text-slate-900">
      {/* Toast de feedback */}
      {feedbackMsg && (
        <div className="fixed bottom-6 right-6 z-50 bg-slate-900 text-white px-4 py-3 rounded-xl shadow-lg flex items-center gap-2 border border-slate-700">
          <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="text-xs font-semibold">{feedbackMsg}</span>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          CABEÇALHO EXECUTIVO & COMPARATIVO MÊS ATUAL vs. ANUAL
          ───────────────────────────────────────────────────────────── */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#032b5e]">
              {isPicking ? <Boxes className="w-4 h-4 text-amber-600" /> : <ArrowRightLeft className="w-4 h-4 text-amber-600" />}
              <span>
                {isPicking ? 'Pulmão de Estoque × Área de Picking' : 'Estoque Central × Estoque Central'}
              </span>
              <span className="text-slate-300">•</span>
              <span className="text-slate-500 font-medium">Exercício {currentYear} (12 meses)</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
              {isPicking
                ? 'Quebras FEFO — Estoque × Picking'
                : 'Quebras FEFO — Estoque × Estoque'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 max-w-3xl">
              {isPicking
                ? 'Lotes mais antigos retidos no pulmão enquanto posições de picking estão abastecidas com validades posteriores.'
                : 'Lotes mais recentes posicionados à frente ou priorizados em relação a lotes mais antigos dentro das ruas de armazenagem.'}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setSelectedMes(currentMonthKey)}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer border ${
                selectedMes === currentMonthKey
                  ? 'bg-[#032b5e] text-white border-[#032b5e]'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              Mês Atual ({currentMonthMeta.shortLabel})
            </button>
            <button
              type="button"
              onClick={() => setSelectedMes('todos')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer border ${
                selectedMes === 'todos'
                  ? 'bg-[#032b5e] text-white border-[#032b5e]'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              Visão Anual (12 Meses)
            </button>
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                className="px-3 py-2 rounded-lg text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer flex items-center gap-1.5"
                title="Sincronizar coletas de validade"
              >
                <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                <span>Atualizar</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleExportExcel}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold text-xs transition-colors whitespace-nowrap cursor-pointer border-none flex items-center gap-1.5"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Exportar Excel</span>
            </button>
          </div>
        </div>

        {/* Faixa de Resumo Coerente: Mês Atual x Acumulado Anual */}
        <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="flex items-center justify-between bg-slate-50 rounded-lg px-3.5 py-2.5 border border-slate-200/80">
            <div>
              <span className="text-[11px] font-semibold text-[#032b5e] block">
                Mês Atual — {currentMonthMeta.label}/{currentYear}
              </span>
              <span className="text-[11px] text-slate-500">
                {currentMonthMetrics.pendentes + currentMonthMetrics.emAndamento} em aberto • {currentMonthMetrics.concluidos} concluída(s)
              </span>
            </div>
            <div className="text-right tabular-nums">
              <span className="text-base font-bold text-slate-900 block">
                {currentMonthMetrics.total} {currentMonthMetrics.total === 1 ? 'quebra' : 'quebras'}
              </span>
              <span className="text-[11px] text-slate-500">
                {currentMonthMetrics.totalCaixas.toLocaleString('pt-BR')} cx
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between bg-slate-50 rounded-lg px-3.5 py-2.5 border border-slate-200/80">
            <div>
              <span className="text-[11px] font-semibold text-slate-700 block">
                Acumulado {currentYear} (Jan – Dez)
              </span>
              <span className="text-[11px] text-slate-500">
                {collectedMonthsSet.size} de 12 meses com coleta registrada
              </span>
            </div>
            <div className="text-right tabular-nums">
              <span className="text-base font-bold text-slate-900 block">
                {annualMetrics.total} quebras
              </span>
              <span className="text-[11px] text-slate-500">
                {annualMetrics.resolucaoPct}% resolvidas
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between bg-slate-50 rounded-lg px-3.5 py-2.5 border border-slate-200/80">
            <div>
              <span className="text-[11px] font-semibold text-slate-700 block">
                Ciclo Semanal de Auditoria
              </span>
              <span className="text-[11px] text-slate-500">
                Coleta Sexta-feira • Giro até Quinta-feira
              </span>
            </div>
            <div className="text-right tabular-nums">
              <span className="text-xs font-semibold text-slate-700 block">Última Coleta</span>
              <span className="text-sm font-bold text-[#032b5e]">{latestColetaLabel}</span>
            </div>
          </div>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          CALENDÁRIO ANUAL (12 MESES — JANEIRO A DEZEMBRO)
          ───────────────────────────────────────────────────────────── */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3.5">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Mapa Mensal de Quebras — Janeiro a Dezembro ({currentYear})
            </h3>
            <p className="text-xs text-slate-500">
              Selecione qualquer mês para inspecionar os desvios ou acompanhe o destaque do mês corrente.
            </p>
          </div>
          <span className="text-xs font-semibold text-[#032b5e] tabular-nums whitespace-nowrap">
            Exibindo: {selectedMonthLabel}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
          {monthlySummaries.map(m => {
            const isSelected = selectedMes === m.key;
            const hasCollection = collectedMonthsSet.has(m.key);
            const hasBreaks = m.total > 0;

            return (
              <button
                key={m.key}
                type="button"
                onClick={() => setSelectedMes(m.key)}
                className={`text-left rounded-xl p-3 border transition-all cursor-pointer flex flex-col justify-between min-h-[86px] ${
                  isSelected
                    ? 'bg-[#032b5e] text-white border-[#032b5e] shadow-sm'
                    : m.isCurrentMonth
                    ? 'bg-blue-50/60 text-slate-900 border-[#032b5e]/50 hover:border-[#032b5e]'
                    : 'bg-white text-slate-800 border-slate-200 hover:border-slate-300 hover:bg-slate-50/70'
                }`}
              >
                <div className="flex items-center justify-between gap-1 w-full">
                  <span
                    className={`text-xs font-bold ${
                      isSelected ? 'text-white' : m.isCurrentMonth ? 'text-[#032b5e]' : 'text-slate-700'
                    }`}
                  >
                    {m.label}
                  </span>
                  {m.isCurrentMonth && (
                    <span
                      className={`text-[9px] font-bold uppercase tracking-wide ${
                        isSelected ? 'text-amber-300' : 'text-[#032b5e]'
                      }`}
                    >
                      Mês Atual
                    </span>
                  )}
                </div>

                <div className="mt-2 flex items-baseline justify-between gap-2 w-full tabular-nums">
                  <span
                    className={`text-lg font-bold leading-none ${
                      isSelected
                        ? 'text-white'
                        : hasBreaks
                        ? 'text-slate-900'
                        : 'text-slate-400'
                    }`}
                  >
                    {hasCollection || hasBreaks ? m.total : '—'}
                  </span>
                  {hasBreaks && (
                    <span
                      className={`text-[11px] font-medium ${
                        isSelected ? 'text-blue-100' : 'text-slate-500'
                      }`}
                    >
                      {m.totalCaixas.toLocaleString('pt-BR')} cx
                    </span>
                  )}
                </div>

                <div
                  className={`mt-1.5 text-[10px] font-medium truncate w-full tabular-nums ${
                    isSelected
                      ? 'text-blue-100'
                      : hasBreaks
                      ? m.criticos > 0
                        ? 'text-rose-700'
                        : 'text-slate-500'
                      : hasCollection
                      ? 'text-emerald-700'
                      : 'text-slate-400'
                  }`}
                >
                  {hasBreaks
                    ? `${m.criticos} crítica(s) • ${m.resolucaoPct}% concl.`
                    : hasCollection
                    ? 'Sem quebras no mês'
                    : 'Sem coleta registrada'}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          5 INDICADORES DO PERÍODO SELECIONADO
          ───────────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
        <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Quebras no Período</span>
            <Layers className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 tabular-nums">
            <span className="text-2xl font-bold text-slate-900">{metrics.total}</span>
            <span className="text-[11px] text-slate-500 block mt-0.5 truncate">
              {selectedMes === 'todos'
                ? 'Total nos 12 meses'
                : MESES_ANO.find(m => m.key === selectedMes)?.label}
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Críticas (&gt; 30 dias)</span>
            <ShieldAlert className="w-4 h-4 text-rose-600" />
          </div>
          <div className="mt-2 tabular-nums">
            <span className={`text-2xl font-bold ${metrics.criticos > 0 ? 'text-rose-600' : 'text-slate-900'}`}>
              {metrics.criticos}
            </span>
            <span className="text-[11px] text-slate-500 block mt-0.5">
              {metrics.total > 0 ? Math.round((metrics.criticos / metrics.total) * 100) : 0}% do período
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Em Aberto</span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <div className="mt-2 tabular-nums">
            <span className={`text-2xl font-bold ${metrics.pendentes + metrics.emAndamento > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
              {metrics.pendentes + metrics.emAndamento}
            </span>
            <span className="text-[11px] text-slate-500 block mt-0.5">
              {metrics.pendentes} pendente(s) • {metrics.emAndamento} em giro
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Concluídas</span>
            <CheckCircle className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="mt-2 tabular-nums">
            <span className="text-2xl font-bold text-emerald-700">{metrics.concluidos}</span>
            <span className="text-[11px] text-slate-500 block mt-0.5">
              {metrics.resolucaoPct}% de resolução
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col justify-between col-span-2 sm:col-span-1">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Volume &amp; Risco</span>
            <Truck className="w-4 h-4 text-[#032b5e]" />
          </div>
          <div className="mt-2 tabular-nums">
            <div className="flex items-baseline gap-1">
              <span className="text-2xl font-bold text-slate-900">
                {metrics.totalCaixas.toLocaleString('pt-BR')}
              </span>
              <span className="text-xs font-semibold text-slate-500">cx</span>
            </div>
            <span className="text-[11px] text-slate-600 block mt-0.5 font-medium">
              R$ {metrics.totalValorRS.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          GRÁFICOS ANALÍTICOS (12 MESES + GRAVIDADE + RUAS)
          ───────────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Gráfico 1: Evolução Jan-Dez */}
        <div className="bg-white p-5 rounded-xl border border-slate-200 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                Evolução Mensal (Jan – Dez)
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Clique em uma barra para filtrar o mês correspondente.
              </p>
            </div>
            <span className="text-[10px] font-semibold text-[#032b5e] whitespace-nowrap">
              Atual: {currentMonthMeta.shortLabel}
            </span>
          </div>

          <div className="h-52 w-full mt-3">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthlyChartData} margin={{ top: 10, right: 6, left: -24, bottom: 2 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                <XAxis dataKey="mes" stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} />
                <YAxis stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip
                  formatter={(value: any) => [`${value} quebra(s)`, 'Total']}
                  labelFormatter={(_, payload) => {
                    const row = payload?.[0]?.payload;
                    return row
                      ? `${row.mesCompleto}${row.isCurrentMonth ? ' (Mês Atual)' : ''}`
                      : '';
                  }}
                />
                <Bar
                  dataKey="quebras"
                  radius={[4, 4, 0, 0]}
                  className="cursor-pointer"
                  onClick={(entry: any) => {
                    if (entry?.key) setSelectedMes(entry.key);
                  }}
                >
                  {monthlyChartData.map((entry, idx) => (
                    <Cell
                      key={`m-cell-${idx}`}
                      fill={
                        entry.isSelected
                          ? '#d97706'
                          : entry.isCurrentMonth
                          ? '#032b5e'
                          : '#94a3b8'
                      }
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Gráfico 2: Gravidade das Inversões */}
        <div className="bg-white p-5 rounded-xl border border-slate-200 flex flex-col justify-between">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
              Gravidade por Faixa de Inversão
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Diferença em dias entre lote retido e lote à frente/picking.
            </p>
          </div>

          <div className="h-52 w-full mt-3">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={gravityChartData} margin={{ top: 10, right: 10, left: -24, bottom: 2 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                <XAxis dataKey="name" stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} />
                <YAxis stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip formatter={(value: any) => [`${value} quebra(s)`, 'Quantidade']} />
                <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                  {gravityChartData.map((entry, index) => (
                    <Cell key={`g-cell-${index}`} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Gráfico 3: Ruas Críticas */}
        <div className="bg-white p-5 rounded-xl border border-slate-200 flex flex-col justify-between">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
              {isPicking ? 'Ruas de Pulmão com Mais Desvios' : 'Ruas com Maior Incidência'}
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Concentração por endereço de origem no período selecionado.
            </p>
          </div>

          <div className="h-52 w-full mt-3">
            {ruasChartData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                Sem ocorrências para o filtro ativo
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={ruasChartData} layout="vertical" margin={{ top: 6, right: 14, left: 10, bottom: 2 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" horizontal={false} />
                  <XAxis type="number" stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} allowDecimals={false} />
                  <YAxis type="category" dataKey="rua" stroke="#475569" fontSize={10} tickLine={false} axisLine={false} width={58} />
                  <Tooltip formatter={(value: any) => [`${value} quebra(s)`, 'Ocorrências']} />
                  <Bar dataKey="count" fill={isPicking ? '#0284c7' : '#d97706'} radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          BARRA DE FILTROS & BUSCA COERENTE COM O PERÍODO
          ───────────────────────────────────────────────────────────── */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Status segmentado escopado ao mês selecionado */}
          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg flex-wrap">
            {(
              [
                { key: 'todos', label: 'Todos', count: periodStatusCounts.todos },
                { key: 'pendente', label: 'Pendentes', count: periodStatusCounts.pendente },
                { key: 'em_andamento', label: 'Em Andamento', count: periodStatusCounts.em_andamento },
                { key: 'concluido', label: 'Concluídos', count: periodStatusCounts.concluido }
              ] as const
            ).map(tab => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStatusFilter(tab.key)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer border-none tabular-nums ${
                  statusFilter === tab.key
                    ? 'bg-[#032b5e] text-white'
                    : 'bg-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[240px] max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder={
                isPicking
                  ? 'Buscar SKU, descrição, lote ou pulmão...'
                  : 'Buscar SKU, descrição, lote ou rua...'
              }
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:bg-white focus:border-[#032b5e] focus:outline-none"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer border-none bg-transparent"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={gravidadeFilter}
              onChange={e => setGravidadeFilter(e.target.value as any)}
              className="bg-slate-50 border border-slate-200 text-slate-800 text-xs font-medium rounded-lg px-2.5 py-1.5 focus:outline-none"
            >
              <option value="todos">Todas as gravidades</option>
              <option value="critica">Crítica (&gt; 30 dias)</option>
              <option value="moderada">Moderada (15–30 dias)</option>
              <option value="leve">Leve (≤ 14 dias)</option>
            </select>

            <select
              value={ruaFilter}
              onChange={e => setRuaFilter(e.target.value)}
              className="bg-slate-50 border border-slate-200 text-slate-800 text-xs font-medium rounded-lg px-2.5 py-1.5 focus:outline-none"
            >
              <option value="todos">{isPicking ? 'Todos os pulmões' : 'Todas as ruas'}</option>
              {availableRuas.map(r => (
                <option key={r} value={r}>
                  {isPicking ? `Rua Pulmão ${r}` : `Rua ${r}`}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setUseCustomDateRange(prev => !prev)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer flex items-center gap-1.5 ${
                useCustomDateRange
                  ? 'bg-blue-50 text-[#032b5e] border-[#032b5e]/40'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>Intervalo de datas</span>
            </button>

            {hasActiveRefinements && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 bg-transparent border-none cursor-pointer underline"
              >
                Limpar filtros
              </button>
            )}
          </div>

          <span className="text-xs text-slate-500 tabular-nums">
            Exibindo <strong className="text-slate-900">{filteredItems.length}</strong> de{' '}
            <strong className="text-slate-900">{periodScopedItems.length}</strong> registro(s) no período
          </span>
        </div>

        {useCustomDateRange && (
          <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
            <select
              value={dateField}
              onChange={e => setDateField(e.target.value as 'identificacao' | 'validade')}
              className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-800"
            >
              <option value="identificacao">Data da Coleta</option>
              <option value="validade">Data de Validade (Mais Antiga)</option>
            </select>
            <input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800"
            />
            <span className="text-slate-400">até</span>
            <input
              type="date"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800"
            />
          </div>
        )}
      </div>

      {/* ─────────────────────────────────────────────────────────────
          LISTA OPERACIONAL DETALHADA
          ───────────────────────────────────────────────────────────── */}
      <div className="bg-white p-5 rounded-xl border border-slate-200 flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Registros — {selectedMonthLabel}
            </h3>
            <p className="text-xs text-slate-500">
              {isPicking
                ? 'Detalhamento dos lotes em pulmão com vencimento anterior ao picking abastecido.'
                : 'Detalhamento das inversões físicas de validade entre posições de armazenagem.'}
            </p>
          </div>

          {filteredItems.length > 0 && (
            <div className="flex items-center gap-2">
              {!confirmBatchComplete ? (
                <button
                  type="button"
                  onClick={() => setConfirmBatchComplete(true)}
                  className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold rounded-lg text-xs transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
                >
                  <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Concluir Visíveis ({filteredItems.length})</span>
                </button>
              ) : (
                <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5 text-xs">
                  <span className="font-semibold text-emerald-900">
                    Confirmar conclusão de {filteredItems.length} item(ns)?
                  </span>
                  <button
                    type="button"
                    onClick={handleConfirmBatchComplete}
                    className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded border-none cursor-pointer"
                  >
                    Confirmar
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmBatchComplete(false)}
                    className="px-2 py-1 bg-white hover:bg-slate-50 text-slate-700 font-medium rounded border border-slate-200 cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {filteredItems.length === 0 ? (
          <div className="p-10 bg-slate-50 border border-dashed border-slate-200 rounded-xl text-center flex flex-col items-center justify-center gap-2">
            <CheckCircle2 className="w-9 h-9 text-emerald-600" />
            <h4 className="text-sm font-bold text-slate-900">
              Nenhuma quebra encontrada para {selectedMonthLabel}
            </h4>
            <p className="text-xs text-slate-500 max-w-md">
              {selectedMes !== 'todos' && !collectedMonthsSet.has(selectedMes)
                ? 'Não há coletas de validade registradas neste mês no histórico consolidado.'
                : 'Não há inversões FEFO pendentes ou correspondentes aos filtros aplicados.'}
            </p>
            <div className="mt-2 flex items-center gap-2 flex-wrap justify-center">
              {hasActiveRefinements && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="px-3 py-1.5 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold hover:bg-slate-100 cursor-pointer"
                >
                  Limpar Filtros
                </button>
              )}
              {selectedMes !== currentMonthKey && (
                <button
                  type="button"
                  onClick={() => setSelectedMes(currentMonthKey)}
                  className="px-3 py-1.5 bg-[#032b5e] text-white rounded-lg text-xs font-semibold border-none cursor-pointer hover:bg-[#021f44]"
                >
                  Ir para Mês Atual ({currentMonthMeta.label})
                </button>
              )}
              {selectedMes !== 'todos' && (
                <button
                  type="button"
                  onClick={() => setSelectedMes('todos')}
                  className="px-3 py-1.5 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold hover:bg-slate-100 cursor-pointer"
                >
                  Ver Visão Anual (12 Meses)
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider">
                  <th className="py-3 px-4">Coleta</th>
                  <th className="py-3 px-4">SKU &amp; Produto</th>
                  <th className="py-3 px-4">
                    {isPicking ? 'Pulmão (Mais Antigo)' : 'Origem (Mais Antigo)'}
                  </th>
                  <th className="py-3 px-4">
                    {isPicking ? 'Picking (Mais Novo)' : 'Destino (Mais Novo)'}
                  </th>
                  <th className="py-3 px-4 text-right">Volume &amp; Gap</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Responsável</th>
                  <th className="py-3 px-4 text-right">Tratativa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.map((item, idx) => {
                  const isCritica = item.diasInversao > 30;
                  const isDone = item.status === 'concluido';
                  const isInProgress = item.status === 'em_andamento';

                  return (
                    <tr key={`${mode}-${item.id}-${idx}`} className="hover:bg-slate-50/80 transition-colors">
                      {/* Coleta */}
                      <td className="py-3.5 px-4 align-top tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-slate-900">{item.dataIdentificacao}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {item.delegadoPor || 'Gilson Rosa'}
                        </div>
                        {isDone && item.dataConclusao && (
                          <div className="text-[10px] text-emerald-700 font-medium mt-0.5">
                            Concl.: {item.dataConclusao}
                          </div>
                        )}
                      </td>

                      {/* SKU & Produto */}
                      <td className="py-3.5 px-4 align-top">
                        <span className="font-mono font-semibold text-slate-700 text-[11px]">
                          #{item.codigo}
                        </span>
                        <div className="font-semibold text-slate-900 mt-0.5 max-w-[230px]" title={item.descricao}>
                          {item.descricao}
                        </div>
                      </td>

                      {/* Origem (Mais Antigo) */}
                      <td className="py-3.5 px-4 align-top tabular-nums">
                        <div className="font-mono font-bold text-amber-700">{item.validadeMaisVelho}</div>
                        <div className="text-[11px] font-semibold text-slate-800 mt-0.5">
                          {item.posicaoOrigem}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          Lote: {item.loteMaisVelho || '—'} • {item.caixasMaisVelho} cx
                        </div>
                      </td>

                      {/* Destino / Picking (Mais Novo) */}
                      <td className="py-3.5 px-4 align-top tabular-nums">
                        <div className="font-mono font-semibold text-slate-800">{item.validadeMaisNovo}</div>
                        <div className="text-[11px] font-semibold text-slate-700 mt-0.5">
                          {item.posicaoDestino}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          Lote: {item.loteMaisNovo || '—'} • {item.caixasMaisNovo} cx
                        </div>
                      </td>

                      {/* Volume & Gap */}
                      <td className="py-3.5 px-4 align-top text-right tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          {item.quantidadeCaixas.toLocaleString('pt-BR')} cx
                        </div>
                        <div className={`text-[11px] font-bold mt-0.5 ${isCritica ? 'text-rose-600' : 'text-amber-700'}`}>
                          +{item.diasInversao} dias
                        </div>
                        <div className="text-[10px] text-slate-500">
                          R$ {item.valorRiscoRS.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </div>
                      </td>

                      {/* Status */}
                      <td className="py-3.5 px-4 align-top whitespace-nowrap">
                        {isDone ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold text-[11px]">
                            <CheckCircle className="w-3.5 h-3.5" /> Concluído
                          </span>
                        ) : isInProgress ? (
                          <span className="inline-flex items-center gap-1 text-blue-700 font-semibold text-[11px]">
                            <Truck className="w-3.5 h-3.5" /> Em Andamento
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-amber-700 font-semibold text-[11px]">
                            <AlertTriangle className="w-3.5 h-3.5" /> Pendente
                          </span>
                        )}
                      </td>

                      {/* Responsável */}
                      <td className="py-3.5 px-4 align-top">
                        <div className="font-semibold text-slate-900 leading-snug">
                          {item.responsavel.split('(')[0].trim()}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {item.responsavel.includes('(')
                            ? item.responsavel.slice(item.responsavel.indexOf('('))
                            : 'Empilhador'}
                        </div>
                      </td>

                      {/* Tratativa */}
                      <td className="py-3.5 px-4 align-top text-right max-w-[230px]">
                        <button
                          type="button"
                          onClick={() => handleOpenEdit(item)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#032b5e] hover:bg-[#021f44] text-white text-[11px] font-semibold cursor-pointer border-none"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Tratativa</span>
                        </button>
                        <p className="mt-1.5 text-left text-[11px] text-slate-500 line-clamp-2">
                          {item.tratativaDetalhada || item.observacao || item.acaoOperacional}
                        </p>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ─────────────────────────────────────────────────────────────
          MODAL DE TRATATIVA
          ───────────────────────────────────────────────────────────── */}
      {selectedItemForEdit && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-xl rounded-xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="bg-[#032b5e] text-white p-4 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold">
                  {isPicking ? 'Tratativa — Estoque × Picking' : 'Tratativa — Estoque × Estoque'}
                </h3>
                <p className="text-xs text-blue-100 mt-0.5">
                  #{selectedItemForEdit.codigo} • {selectedItemForEdit.descricao}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedItemForEdit(null)}
                className="text-slate-300 hover:text-white cursor-pointer border-none bg-transparent"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 flex flex-col gap-4 text-xs">
              <div className="bg-slate-50 p-3.5 rounded-lg border border-slate-200 grid grid-cols-2 gap-3 tabular-nums">
                <div>
                  <span className="text-[11px] font-semibold text-slate-500 block">Coleta &amp; Gap</span>
                  <span className="font-bold text-slate-900">
                    {selectedItemForEdit.dataIdentificacao} (+{selectedItemForEdit.diasInversao} dias)
                  </span>
                </div>
                <div>
                  <span className="text-[11px] font-semibold text-slate-500 block">Volume Envolvido</span>
                  <span className="font-bold text-slate-900">
                    {selectedItemForEdit.quantidadeCaixas.toLocaleString('pt-BR')} cx
                  </span>
                </div>
                <div>
                  <span className="text-[11px] font-semibold text-slate-500 block">
                    {isPicking ? 'Pulmão (Mais Antigo)' : 'Origem (Mais Antigo)'}
                  </span>
                  <span className="font-semibold text-amber-700">
                    {selectedItemForEdit.posicaoOrigem} ({selectedItemForEdit.validadeMaisVelho})
                  </span>
                </div>
                <div>
                  <span className="text-[11px] font-semibold text-slate-500 block">
                    {isPicking ? 'Picking (Mais Novo)' : 'Destino (Mais Novo)'}
                  </span>
                  <span className="font-semibold text-slate-800">
                    {selectedItemForEdit.posicaoDestino} ({selectedItemForEdit.validadeMaisNovo})
                  </span>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Status da Tratativa</label>
                <select
                  value={editStatus}
                  onChange={e => setEditStatus(e.target.value as FefoBreakStatus)}
                  className="w-full p-2.5 border border-slate-300 rounded-lg font-medium bg-white text-slate-800"
                >
                  <option value="concluido">Concluído (Giro/Abastecimento Realizado)</option>
                  <option value="pendente">Pendente (Aguardando Ação Física)</option>
                  <option value="em_andamento">Em Andamento (Em Remanejamento)</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Empilhador Executor</label>
                  <select
                    value={editResponsavel}
                    onChange={e => setEditResponsavel(e.target.value)}
                    className="w-full p-2 border border-slate-300 rounded-lg font-medium bg-white text-slate-800"
                  >
                    <option value="JOSE RONILDO DA SILVA (Ronildo - Matrícula G1093)">
                      JOSE RONILDO DA SILVA (Ronildo - G1093)
                    </option>
                    <option value="MARIVALDO ARTUR ALVES (Marivaldo - Matrícula G1071)">
                      MARIVALDO ARTUR ALVES (Marivaldo - G1071)
                    </option>
                    <option value="PAULO PEREIRA DA SILVA (Paulo - Matrícula G1013)">
                      PAULO PEREIRA DA SILVA (Paulo - G1013)
                    </option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Data / Hora Conclusão</label>
                  <input
                    type="text"
                    value={editDataConclusao}
                    onChange={e => setEditDataConclusao(e.target.value)}
                    placeholder="DD/MM/AAAA HH:MM"
                    className="w-full p-2 border border-slate-300 rounded-lg font-mono text-slate-800"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Observação / Detalhe da Ação</label>
                <textarea
                  value={editObs}
                  onChange={e => setEditObs(e.target.value)}
                  rows={3}
                  placeholder="Descreva a ação corretiva executada para regularizar o FEFO..."
                  className="w-full p-2.5 border border-slate-300 rounded-lg text-slate-800 leading-relaxed"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setSelectedItemForEdit(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-700 hover:bg-slate-50 bg-white cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleSaveEdit}
                  className="px-4 py-2 bg-[#032b5e] hover:bg-[#021f44] text-white font-semibold rounded-lg cursor-pointer border-none"
                >
                  Salvar Tratativa
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default FefoQuebrasAnualWorkspace;

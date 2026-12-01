import React, { useState, useMemo, useEffect } from 'react';
import { RepackRow, RepackProductionSession, ActiveRepackTimerState } from '../types';
import { 
  Calendar, 
  Clock, 
  CheckCircle2, 
  XCircle, 
  Box, 
  Zap, 
  TrendingUp, 
  Download, 
  Coffee, 
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  Info,
  Layers
} from 'lucide-react';
import * as XLSX from 'xlsx';
import {
  DailyRepackSummary,
  REPACK_PRODUCTION_UPDATED_EVENT,
  calculateNetWorkedHours,
  computeDailyRepackMetrics,
  consolidateProductionByDay,
  fetchProductionSessionsSynced,
  formatSecondsToClock,
  loadAllActiveTimersForCompany,
  loadProductionSessionsLocal
} from '../utils/repackProductionTimer';

export { calculateNetWorkedHours };
export type { DailyRepackSummary };

interface RepackVisaoDiariaProps {
  repackRows: RepackRow[];
  metaCxHora?: number;
  initialStartDate?: string;
  initialEndDate?: string;
  empresaId?: string;
  productionSessions?: RepackProductionSession[];
  activeTimers?: ActiveRepackTimerState[];
  filterColaborador?: string;
  nowMs?: number;
}

export const RepackVisaoDiaria: React.FC<RepackVisaoDiariaProps> = ({
  repackRows,
  metaCxHora = 20,
  initialStartDate = '',
  initialEndDate = '',
  empresaId = 'demo',
  productionSessions: propSessions,
  activeTimers: propActiveTimers,
  filterColaborador = 'todos',
  nowMs: propNowMs
}) => {
  const [filterStartDate, setFilterStartDate] = useState(initialStartDate);
  const [filterEndDate, setFilterEndDate] = useState(initialEndDate);
  const [filterMetaStatus, setFilterMetaStatus] = useState<'todos' | 'bateu' | 'nao_bateu'>('todos');
  const [tableSearch, setTableSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  // Fallback internal sync if parent didn't pass productionSessions/activeTimers
  const [internalSessions, setInternalSessions] = useState<RepackProductionSession[]>(() =>
    propSessions !== undefined ? propSessions : loadProductionSessionsLocal(empresaId)
  );
  const [internalActiveTimers, setInternalActiveTimers] = useState<ActiveRepackTimerState[]>(() =>
    propActiveTimers !== undefined ? propActiveTimers : loadAllActiveTimersForCompany(empresaId)
  );
  const [internalNowMs, setInternalNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (propSessions !== undefined && propActiveTimers !== undefined) return;
    setInternalSessions(loadProductionSessionsLocal(empresaId));
    setInternalActiveTimers(loadAllActiveTimersForCompany(empresaId));
    fetchProductionSessionsSynced(empresaId)
      .then(s => setInternalSessions(s))
      .catch(() => {});

    const onSync = () => {
      setInternalSessions(loadProductionSessionsLocal(empresaId));
      setInternalActiveTimers(loadAllActiveTimersForCompany(empresaId));
      setInternalNowMs(Date.now());
    };
    window.addEventListener(REPACK_PRODUCTION_UPDATED_EVENT, onSync);
    window.addEventListener('storage', onSync);
    return () => {
      window.removeEventListener(REPACK_PRODUCTION_UPDATED_EVENT, onSync);
      window.removeEventListener('storage', onSync);
    };
  }, [empresaId, propSessions, propActiveTimers]);

  const effectiveSessions = propSessions !== undefined ? propSessions : internalSessions;
  const effectiveActiveTimers = propActiveTimers !== undefined ? propActiveTimers : internalActiveTimers;
  const effectiveNowMs = propNowMs !== undefined ? propNowMs : internalNowMs;

  const hasAnyRunningTimer = useMemo(
    () => effectiveActiveTimers.some(t => t.status === 'running'),
    [effectiveActiveTimers]
  );

  useEffect(() => {
    if (propNowMs !== undefined || !hasAnyRunningTimer) return;
    const timer = setInterval(() => setInternalNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [propNowMs, hasAnyRunningTimer]);

  const consolidatedByDay = useMemo(
    () =>
      consolidateProductionByDay(effectiveSessions, {
        activeStates: effectiveActiveTimers,
        nowMs: effectiveNowMs,
        filterOperador: filterColaborador
      }),
    [effectiveSessions, effectiveActiveTimers, effectiveNowMs, filterColaborador]
  );

  // Group rows by day and compute daily metrics (prioritizing production timer when available)
  const dailySummaries = useMemo<DailyRepackSummary[]>(() => {
    return computeDailyRepackMetrics(repackRows, consolidatedByDay, metaCxHora);
  }, [repackRows, consolidatedByDay, metaCxHora]);

  // Apply filters
  const filteredSummaries = useMemo(() => {
    return dailySummaries.filter(item => {
      if (filterStartDate && item.dataISO < filterStartDate) return false;
      if (filterEndDate && item.dataISO > filterEndDate) return false;

      if (filterMetaStatus === 'bateu' && !item.bateuMeta) return false;
      if (filterMetaStatus === 'nao_bateu' && item.bateuMeta) return false;

      if (tableSearch.trim()) {
        const query = tableSearch.toLowerCase();
        const matchData = item.dataBR.toLowerCase().includes(query) || item.diaSemana.toLowerCase().includes(query);
        const matchMedia = String(item.mediaPorHora).includes(query);
        if (!matchData && !matchMedia) return false;
      }

      return true;
    });
  }, [dailySummaries, filterStartDate, filterEndDate, filterMetaStatus, tableSearch]);

  // Aggregated KPIs across filtered period (using exact seconds when available)
  const kpiStats = useMemo(() => {
    const totalDays = filteredSummaries.length;
    const totalCaixas = filteredSummaries.reduce((sum, d) => sum + d.totalCaixas, 0);
    const totalNetSeconds = filteredSummaries.reduce((sum, d) => sum + d.totalNetSeconds, 0);
    const totalNetHoursExact = totalNetSeconds / 3600;
    const daysMetaMet = filteredSummaries.filter(d => d.bateuMeta).length;
    const timerDaysCount = filteredSummaries.filter(d => d.usingProductionTimer).length;
    const avgHourlyRate = totalNetHoursExact > 0 ? Math.round((totalCaixas / totalNetHoursExact) * 10) / 10 : 0;
    const metaAttainmentPct = totalDays > 0 ? Math.round((daysMetaMet / totalDays) * 100) : 0;

    return {
      totalDays,
      totalCaixas,
      totalNetSeconds,
      totalNetHours: Math.round(totalNetHoursExact * 10) / 10,
      daysMetaMet,
      timerDaysCount,
      avgHourlyRate,
      metaAttainmentPct
    };
  }, [filteredSummaries]);

  // Pagination
  const totalPages = Math.ceil(filteredSummaries.length / itemsPerPage) || 1;
  const paginatedData = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return filteredSummaries.slice(start, start + itemsPerPage);
  }, [filteredSummaries, currentPage, itemsPerPage]);

  const handleExportExcel = () => {
    const data = filteredSummaries.map(d => ({
      'Data': d.dataBR,
      'Dia da Semana': d.diaSemana,
      'Fonte do Tempo': d.usingProductionTimer ? 'Cronômetro Produção' : 'Estimado (12h-14h)',
      'Sessões no Dia': d.usingProductionTimer ? d.sessionsCount : 1,
      'Horário de Início': d.horarioInicio,
      'Horário de Término': d.horarioTermino,
      'Tempo Pausado / Descontado': d.usingProductionTimer
        ? formatSecondsToClock(d.totalPausedSeconds)
        : `${d.horasDescontoIntervalo}h`,
      'Horas Realizadas Efetivas': d.usingProductionTimer
        ? `${formatSecondsToClock(d.totalNetSeconds)} (${d.horasRealizadasNet}h)`
        : `${d.horasRealizadasNet}h`,
      'Qtd. SKUs Distintos': d.qtdSkuRepecados,
      'Lançamentos no Dia': d.qtdLotes,
      'Total Caixas (CX)': d.totalCaixas,
      'Média por Hora (cx/h)': d.mediaPorHora,
      'Meta Oficial (cx/h)': metaCxHora,
      'Status de Meta': d.bateuMeta ? 'BATEU A META' : 'NÃO BATEU A META'
    }));

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(wb, ws, 'Produtividade Diaria');
    XLSX.writeFile(wb, `Produtividade_Diaria_Repack_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  return (
    <div className="space-y-4 animate-fade-in">
      {/* ── HEADER DA VISÃO ESPECIALIZADA ── */}
      <div className="bg-gradient-to-r from-[#032b5e] via-[#0b3c7d] to-[#041c3a] text-white p-4 rounded-2xl shadow-md border border-blue-900/40 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-blue-500/20 border border-blue-400/30 rounded-xl text-amber-400 shadow-inner">
            <Calendar className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 bg-amber-400 text-slate-950 font-black text-[9px] uppercase tracking-wider rounded-md">
                Visão Especializada por Dia
              </span>
              <span className="text-[10px] text-blue-200 font-mono">
                {kpiStats.timerDaysCount > 0
                  ? 'Priorizando cronômetro consolidado de produção (pausas descontadas)'
                  : 'Desconto automático do intervalo 12:00 às 14:00'}
              </span>
            </div>
            <h2 className="text-lg font-black tracking-tight text-white uppercase mt-0.5">
              PRODUTIVIDADE DIÁRIA DO REPACK
            </h2>
            <p className="text-xs text-blue-100 font-medium">
              Horário de produção, horas líquidas consolidadas, caixa por hora (cx/h) e atingimento de meta.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportExcel}
            className="px-3.5 py-2 bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 shadow-sm transition-all cursor-pointer border-none"
          >
            <Download className="w-4 h-4" /> Exportar Relatório Diário
          </button>
        </div>
      </div>

      {/* ── CARDS DE RESUMO KPI ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {/* Card 1: Dias Analisados */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider block">
              Dias Analisados
            </span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-black font-mono text-[#032b5e]">
                {kpiStats.totalDays}
              </span>
              <span className="text-xs text-slate-500 font-bold">dias operados</span>
            </div>
          </div>
          <div className="p-3 bg-blue-50 text-blue-600 rounded-xl border border-blue-100">
            <Calendar className="w-5 h-5" />
          </div>
        </div>

        {/* Card 2: Horas Efetivas Realizadas */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <div className="flex items-center gap-1 flex-wrap">
              <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
                Horas Efetivas (Líq.)
              </span>
              {kpiStats.timerDaysCount > 0 ? (
                <span className="text-[9px] text-emerald-700 font-bold bg-emerald-50 px-1.5 rounded border border-emerald-200" title="Consolidado pelo cronômetro de produção Repack">
                  Cronômetro ({kpiStats.timerDaysCount}d)
                </span>
              ) : (
                <span className="text-[9px] text-amber-600 font-bold bg-amber-50 px-1 rounded border border-amber-200" title="Descontado 12:00 às 14:00">
                  -12h/14h
                </span>
              )}
            </div>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-black font-mono text-slate-900">
                {kpiStats.totalNetHours.toLocaleString('pt-BR', { minimumFractionDigits: 1 })}h
              </span>
              <span className="text-xs text-slate-500 font-bold">trabalhadas</span>
            </div>
          </div>
          <div className="p-3 bg-amber-50 text-amber-600 rounded-xl border border-amber-100">
            <Clock className="w-5 h-5" />
          </div>
        </div>

        {/* Card 3: Média do Período cx/h */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider block">
              Média do Período (cx/h)
            </span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className={`text-2xl font-black font-mono ${kpiStats.avgHourlyRate >= metaCxHora ? 'text-emerald-600' : 'text-rose-600'}`}>
                {kpiStats.avgHourlyRate.toLocaleString('pt-BR', { minimumFractionDigits: 1 })}
              </span>
              <span className="text-xs text-slate-500 font-bold">CX/h</span>
            </div>
          </div>
          <div className={`p-3 rounded-xl border ${kpiStats.avgHourlyRate >= metaCxHora ? 'bg-emerald-50 text-emerald-600 border-emerald-100' : 'bg-rose-50 text-rose-600 border-rose-100'}`}>
            <Zap className="w-5 h-5" />
          </div>
        </div>

        {/* Card 4: Taxa de Atingimento */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider block">
              Dias Meta Atingida
            </span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-black font-mono text-emerald-600">
                {kpiStats.daysMetaMet} / {kpiStats.totalDays}
              </span>
              <span className="text-xs text-slate-500 font-bold">({kpiStats.metaAttainmentPct}%)</span>
            </div>
          </div>
          <div className="p-3 bg-emerald-50 text-emerald-600 rounded-xl border border-emerald-100">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* ── BARRA DE FILTROS E BUSCA ── */}
      <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {/* Data Inicial */}
          <div className="flex flex-col gap-1">
            <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Data Inicial</label>
            <input
              type="date"
              value={filterStartDate}
              onChange={(e) => { setFilterStartDate(e.target.value); setCurrentPage(1); }}
              className="bg-slate-50 border border-slate-200 text-slate-800 text-xs font-bold rounded-lg px-2.5 py-1 h-8 outline-none focus:border-[#032b5e]"
            />
          </div>

          {/* Data Final */}
          <div className="flex flex-col gap-1">
            <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Data Final</label>
            <input
              type="date"
              value={filterEndDate}
              onChange={(e) => { setFilterEndDate(e.target.value); setCurrentPage(1); }}
              className="bg-slate-50 border border-slate-200 text-slate-800 text-xs font-bold rounded-lg px-2.5 py-1 h-8 outline-none focus:border-[#032b5e]"
            />
          </div>

          {/* Status Meta */}
          <div className="flex flex-col gap-1 min-w-[150px]">
            <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Status da Meta</label>
            <select
              value={filterMetaStatus}
              onChange={(e) => { setFilterMetaStatus(e.target.value as any); setCurrentPage(1); }}
              className="bg-slate-50 border border-slate-200 text-slate-800 text-xs font-bold rounded-lg px-2.5 py-1 h-8 outline-none focus:border-[#032b5e] cursor-pointer"
            >
              <option value="todos">Todos os Dias</option>
              <option value="bateu">✅ Bateu a Meta</option>
              <option value="nao_bateu">❌ Não Bateu a Meta</option>
            </select>
          </div>

          {(filterStartDate || filterEndDate || filterMetaStatus !== 'todos') && (
            <button
              type="button"
              onClick={() => { setFilterStartDate(''); setFilterEndDate(''); setFilterMetaStatus('todos'); setCurrentPage(1); }}
              className="mt-4 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold rounded-lg border-none cursor-pointer transition-colors"
            >
              Limpar Filtros
            </button>
          )}
        </div>

        {/* Busca por texto */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            placeholder="Buscar por data ou dia..."
            value={tableSearch}
            onChange={(e) => { setTableSearch(e.target.value); setCurrentPage(1); }}
            className="bg-slate-50 border border-slate-200 text-slate-800 text-xs rounded-lg px-3 py-1.5 h-8 w-56 outline-none focus:border-[#032b5e]"
          />
        </div>
      </div>

      {/* ── TABELA ORGANIZADA, SIMÉTRICA E VISUAL ── */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#032b5e] text-white text-[10px] font-black uppercase tracking-wider">
                <th className="py-3 px-4">Dia / Data</th>
                <th className="py-3 px-4 text-center">Horário de Início</th>
                <th className="py-3 px-4 text-center">Horário de Término</th>
                <th className="py-3 px-4 text-center">Horas Realizadas (Líq.)</th>
                <th className="py-3 px-4 text-center">SKUs Repecados</th>
                <th className="py-3 px-4 text-center">Total Caixas (CX)</th>
                <th className="py-3 px-4 text-center">Média por Hora (cx/h)</th>
                <th className="py-3 px-4 text-center">Status da Meta ({metaCxHora} cx/h)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {paginatedData.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400 font-semibold">
                    Nenhum registro de produtividade encontrado para os filtros selecionados.
                  </td>
                </tr>
              ) : (
                paginatedData.map((d, index) => (
                  <tr 
                    key={d.dataISO}
                    className={`hover:bg-slate-50/80 transition-colors ${
                      index % 2 === 0 ? 'bg-white' : 'bg-slate-50/40'
                    }`}
                  >
                    {/* Dia / Data */}
                    <td className="py-3 px-4 font-bold text-slate-900">
                      <div className="flex flex-col">
                        <span className="text-sm font-black text-[#032b5e] font-mono">{d.dataBR}</span>
                        <span className="text-[10px] text-slate-400 font-semibold uppercase">{d.diaSemana}</span>
                      </div>
                    </td>

                    {/* Horário de Início */}
                    <td className="py-3 px-4 text-center font-mono font-bold text-slate-700">
                      <span className="px-2 py-1 bg-slate-100 text-slate-800 rounded-md border border-slate-200/60 inline-flex items-center gap-1">
                        <Clock className="w-3 h-3 text-blue-600" />
                        {d.horarioInicio}
                      </span>
                    </td>

                    {/* Horário de Término */}
                    <td className="py-3 px-4 text-center font-mono font-bold text-slate-700">
                      <span className="px-2 py-1 bg-slate-100 text-slate-800 rounded-md border border-slate-200/60 inline-flex items-center gap-1">
                        <Clock className="w-3 h-3 text-amber-600" />
                        {d.horarioTermino}
                      </span>
                    </td>

                    {/* Horas Realizadas Líquidas */}
                    <td className="py-3 px-4 text-center">
                      {d.usingProductionTimer ? (
                        <div className="inline-flex flex-col items-center">
                          <span
                            className={`px-2.5 py-1 font-black font-mono text-xs rounded-lg border shadow-xs inline-flex items-center gap-1.5 ${
                              d.activeStatus === 'running'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                                : d.activeStatus === 'paused'
                                ? 'bg-amber-50 text-amber-800 border-amber-300'
                                : 'bg-emerald-50 text-emerald-900 border-emerald-200'
                            }`}
                            title={`Consolidado real: ${formatSecondsToClock(d.totalNetSeconds)} em ${d.sessionsCount} sessão(ões) | Pausado: ${formatSecondsToClock(d.totalPausedSeconds)}`}
                          >
                            <span>{formatSecondsToClock(d.totalNetSeconds)}</span>
                            <span className="text-[10px] opacity-75">({d.horasRealizadasNet.toFixed(1)}h)</span>
                          </span>
                          <span className="text-[9px] text-emerald-700 font-bold mt-0.5 flex items-center gap-1">
                            {d.activeStatus === 'running'
                              ? '● Cronômetro ao vivo'
                              : d.activeStatus === 'paused'
                              ? '⏸ Cronômetro pausado'
                              : `✓ Cronômetro (${d.sessionsCount}x)`}
                            {d.totalPausedSeconds > 0 && ` • Pausa ${formatSecondsToClock(d.totalPausedSeconds)}`}
                          </span>
                        </div>
                      ) : (
                        <div className="inline-flex flex-col items-center">
                          <span className="px-2.5 py-1 bg-amber-50 text-amber-900 font-black font-mono text-xs rounded-lg border border-amber-200 shadow-xs">
                            {d.horasRealizadasNet.toFixed(1)}h
                          </span>
                          <span className="text-[9px] text-slate-400 font-medium mt-0.5" title={`Bruto: ${d.horasGrossSpan}h | Desconto almoço: ${d.horasDescontoIntervalo}h`}>
                            Desc. 12h-14h (-{d.horasDescontoIntervalo}h)
                          </span>
                        </div>
                      )}
                    </td>

                    {/* SKUs Repecados */}
                    <td className="py-3 px-4 text-center font-bold text-slate-800">
                      <span className="px-2 py-0.5 bg-slate-100 rounded text-slate-700 font-mono">
                        {d.qtdSkuRepecados} SKUs
                      </span>
                    </td>

                    {/* Total Caixas */}
                    <td className="py-3 px-4 text-center font-black font-mono text-sm text-[#032b5e]">
                      {d.totalCaixas.toLocaleString('pt-BR')} cx
                    </td>

                    {/* Média por Hora */}
                    <td className="py-3 px-4 text-center">
                      <span className={`text-sm font-black font-mono ${
                        d.bateuMeta ? 'text-emerald-600' : 'text-rose-600'
                      }`}>
                        {d.mediaPorHora.toFixed(1)} cx/h
                      </span>
                    </td>

                    {/* Status Meta */}
                    <td className="py-3 px-4 text-center">
                      {d.bateuMeta ? (
                        <span className="inline-flex items-center gap-1 px-3 py-1 bg-emerald-100 border border-emerald-300 text-emerald-800 rounded-full text-[10px] font-black uppercase tracking-wider shadow-xs">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          BATEU A META
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-3 py-1 bg-rose-100 border border-rose-300 text-rose-800 rounded-full text-[10px] font-black uppercase tracking-wider shadow-xs">
                          <XCircle className="w-3.5 h-3.5 text-rose-600" />
                          NÃO BATEU
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Rodapé da Tabela com Paginação */}
        {filteredSummaries.length > 0 && (
          <div className="bg-slate-50 border-t border-slate-200 px-4 py-3 flex items-center justify-between">
            <span className="text-xs text-slate-500 font-medium">
              Exibindo <strong>{paginatedData.length}</strong> de <strong>{filteredSummaries.length}</strong> dias registrados
            </span>

            {totalPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="p-1 rounded bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-xs font-bold text-slate-700 px-2 font-mono">
                  {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="p-1 rounded bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

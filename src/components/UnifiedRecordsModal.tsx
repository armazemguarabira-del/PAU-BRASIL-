import React, { useEffect, useMemo, useState } from 'react';
import {
  Database,
  Download,
  FileJson,
  RefreshCw,
  Search,
  Truck,
  X
} from 'lucide-react';
import {
  FIXED_TMR_CARRETA_PLATES,
  formatSecondsToClock,
  getCurrentTmrElapsedSeconds,
  getLocalDateISO,
  normalizeCarretaPlate
} from '../utils/tmrProductionTimer';
import {
  UnifiedOperationalSnapshot,
  buildLocalUnifiedSnapshot,
  downloadCsvFile,
  fetchUnifiedRemoteSnapshot
} from '../utils/unifiedRecordsService';

export type UnifiedRecordTab = 'tmr' | 'demands' | 'rr' | 'efc' | 'outros';

interface UnifiedRecordsModalProps {
  isOpen: boolean;
  onClose: () => void;
  empresaId?: string;
  initialTab?: UnifiedRecordTab;
}

export const UnifiedRecordsModal: React.FC<UnifiedRecordsModalProps> = ({
  isOpen,
  onClose,
  empresaId = 'demo',
  initialTab = 'tmr'
}) => {
  const [activeTab, setActiveTab] = useState<UnifiedRecordTab>(initialTab);
  const [snapshot, setSnapshot] = useState<UnifiedOperationalSnapshot>(() =>
    buildLocalUnifiedSnapshot(empresaId)
  );
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [periodFilter, setPeriodFilter] = useState<'todos' | 'hoje' | '7dias'>('todos');
  const [plateFilter, setPlateFilter] = useState<string>('TODAS');
  const [processFilter, setProcessFilter] = useState<string>('TODOS');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  const handleSyncFromServer = async () => {
    setLoading(true);
    try {
      const fresh = await fetchUnifiedRemoteSnapshot(empresaId);
      setSnapshot(fresh);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    handleSyncFromServer();
  }, [isOpen, empresaId]);

  useEffect(() => {
    if (!isOpen || snapshot.activeTmrTimers.length === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isOpen, snapshot.activeTmrTimers.length]);

  const todayISO = getLocalDateISO();
  const sevenDaysAgoISO = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return getLocalDateISO(d);
  }, []);

  const matchesDatePeriod = (dateLike?: string | number | null): boolean => {
    if (periodFilter === 'todos') return true;
    if (!dateLike) return false;
    let iso = '';
    if (typeof dateLike === 'number') {
      iso = getLocalDateISO(new Date(dateLike));
    } else {
      const s = String(dateLike).trim();
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) iso = s.slice(0, 10);
      else if (/^\d{2}\/\d{2}\/\d{4}/.test(s)) {
        const [dd, mm, yyyy] = s.slice(0, 10).split('/');
        iso = `${yyyy}-${mm}-${dd}`;
      } else {
        const parsed = new Date(s);
        if (!isNaN(parsed.getTime())) iso = getLocalDateISO(parsed);
      }
    }
    if (!iso) return false;
    if (periodFilter === 'hoje') return iso === todayISO;
    return iso >= sevenDaysAgoISO && iso <= todayISO;
  };

  const q = searchQuery.trim().toLowerCase();

  const filteredSessions = useMemo(() => {
    return snapshot.tmrSessions.filter(s => {
      const plate = normalizeCarretaPlate(s.carreta || '');
      if (plateFilter !== 'TODAS' && plate !== plateFilter) return false;
      if (processFilter !== 'TODOS' && s.tipoProcesso !== processFilter) return false;
      if (!matchesDatePeriod(s.dataISO || s.endMs || s.startMs)) return false;
      if (!q) return true;
      const hay = `${plate} ${s.tipoProcesso} ${s.operador} ${s.dataBR} ${s.startTimeStr} ${s.endTimeStr}`.toLowerCase();
      return hay.includes(q);
    });
  }, [snapshot.tmrSessions, plateFilter, processFilter, periodFilter, q]);

  const filteredDemands = useMemo(() => {
    return snapshot.tmrDemands.filter(d => {
      const plate = normalizeCarretaPlate(d.carreta || '');
      if (plateFilter !== 'TODAS' && plate !== plateFilter) return false;
      if (!matchesDatePeriod(d.finalizadoEm || d.iniciadoEm || d.criadoEm)) return false;
      if (!q) return true;
      const hay = `${plate} ${d.tipoDemanda || ''} ${d.tipoCarga || ''} ${d.conferente || ''} ${d.operadorExecutor || d.operadorDesignado || ''} ${d.status || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [snapshot.tmrDemands, plateFilter, periodFilter, q]);

  const filteredRrTasks = useMemo(() => {
    return snapshot.rrTasks.filter(t => {
      if (!matchesDatePeriod(t.finalizadoEm || t.iniciadoEm || t.criadoEm)) return false;
      if (!q) return true;
      const hay = `${t.codigo || ''} ${t.descricao || ''} ${t.conferente || ''} ${t.operador || ''} ${t.status || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [snapshot.rrTasks, periodFilter, q]);

  const filteredEfc = useMemo(() => {
    return snapshot.efcVehicles.filter(v => {
      const plate = normalizeCarretaPlate(v.placa || '');
      if (plateFilter !== 'TODAS' && plate !== plateFilter) return false;
      if (!matchesDatePeriod(v.dataEntregaISO || v.dataEntrega)) return false;
      if (!q) return true;
      const hay = `${plate} ${v.motorista || ''} ${v.tipoCarga || ''} ${v.statusCarregamento || ''} ${v.statusDescarregamento || ''} ${v.operadorExecutorCarregamento || ''} ${v.operadorExecutorDescarregamento || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [snapshot.efcVehicles, plateFilter, periodFilter, q]);

  const otherItems = useMemo(() => {
    const combined: Array<{
      id: string;
      modulo: string;
      detalhe: string;
      responsavel: string;
      status: string;
      data: string;
    }> = [];

    snapshot.fefoDemands.forEach((f, i) => {
      combined.push({
        id: String(f.id || `fefo_${i}`),
        modulo: 'FEFO',
        detalhe: `${f.codigo || ''} ${f.descricao || f.produto || 'Movimentação FEFO'}`.trim(),
        responsavel: String(f.operador || f.conferente || 'Operação'),
        status: String(f.status || 'registrado'),
        data: String(f.finalizadoEm || f.criadoEm || f.data || '—')
      });
    });

    snapshot.shelfItems.forEach((s, i) => {
      combined.push({
        id: String(s.id || `shelf_${i}`),
        modulo: 'Shelf / Despejo',
        detalhe: `${s.codigo || ''} ${s.descricao || s.motivo || 'Registro Shelf'}`.trim(),
        responsavel: String(s.responsavel || s.conferente || s.operador || 'Operação'),
        status: String(s.statusDespejo || s.status || 'registrado'),
        data: String(s.atualizadoEm || s.criadoEm || s.dataRegistro || '—')
      });
    });

    snapshot.quebras.forEach((qb, i) => {
      combined.push({
        id: String(qb.id || `quebra_${i}`),
        modulo: 'Quebras',
        detalhe: `${qb.codigo || ''} ${qb.descricao || qb.produto || 'Quebra de embalagem'} (${qb.quantidade || qb.caixas || 0})`.trim(),
        responsavel: String(qb.responsavel || qb.conferente || qb.operador || 'Operação'),
        status: String(qb.causa || qb.status || 'registrado'),
        data: String(qb.dataISO || qb.criadoEm || qb.data || '—')
      });
    });

    return combined.filter(item => {
      if (!matchesDatePeriod(item.data)) return false;
      if (!q) return true;
      return `${item.modulo} ${item.detalhe} ${item.responsavel} ${item.status} ${item.data}`.toLowerCase().includes(q);
    });
  }, [snapshot.fefoDemands, snapshot.shelfItems, snapshot.quebras, periodFilter, q]);

  const handleExportCsv = () => {
    const stamp = todayISO;
    if (activeTab === 'tmr') {
      downloadCsvFile(
        `registros_tmr_carretas_${stamp}.csv`,
        ['Data', 'Carreta', 'Processo', 'Operador', 'Inicio', 'Fim', 'Duracao (min)', 'Liquido (clock)', 'Origem'],
        filteredSessions.map(s => [
          s.dataBR || s.dataISO,
          normalizeCarretaPlate(s.carreta),
          s.tipoProcesso,
          s.operador,
          s.startTimeStr,
          s.endTimeStr,
          s.duracaoMin,
          formatSecondsToClock(s.netSeconds || 0),
          s.demandId ? 'Demanda Conferente' : 'Cronometro Direto'
        ])
      );
      return;
    }

    if (activeTab === 'demands') {
      downloadCsvFile(
        `registros_demandas_tmr_${stamp}.csv`,
        ['Carreta', 'Tipo', 'Carga', 'Conferente', 'Empilhador', 'Status', 'Inicio', 'Fim', 'Duracao (min)'],
        filteredDemands.map(d => [
          normalizeCarretaPlate(d.carreta),
          d.tipoDemanda || 'Carreta',
          d.tipoCarga || '',
          d.conferente || '',
          d.operadorExecutor || d.operadorDesignado || '',
          d.status,
          d.iniciadoEm || '',
          d.finalizadoEm || '',
          d.duracaoMin ?? ''
        ])
      );
      return;
    }

    if (activeTab === 'rr') {
      downloadCsvFile(
        `registros_rr_ressuprimento_${stamp}.csv`,
        ['Codigo', 'Descricao', 'Paletes', 'Conferente', 'Empilhador', 'Status', 'Criado Em', 'Finalizado Em', 'Duracao (min)'],
        filteredRrTasks.map(t => [
          t.codigo,
          t.descricao,
          t.quantidadePaletes || 1,
          t.conferente || '',
          t.operador || '',
          t.status,
          t.criadoEm || '',
          t.finalizadoEm || '',
          t.duracaoMin ?? ''
        ])
      );
      return;
    }

    if (activeTab === 'efc') {
      downloadCsvFile(
        `registros_efc_efd_${stamp}.csv`,
        ['Data', 'Placa', 'Motorista', 'Tipo Carga', 'Status Carreg.', 'Inicio Carreg.', 'Fim Carreg.', 'Status Desc.', 'Inicio Desc.', 'Fim Desc.'],
        filteredEfc.map(v => [
          v.dataEntrega || v.dataEntregaISO,
          normalizeCarretaPlate(v.placa),
          v.motorista,
          v.tipoCarga || v.tipoVeiculo,
          v.statusCarregamento,
          v.horaInicioCarregamento || '',
          v.horaFimCarregamento || '',
          v.statusDescarregamento,
          v.horaInicioDescarregamento || '',
          v.horaFimDescarregamento || ''
        ])
      );
      return;
    }

    downloadCsvFile(
      `registros_fefo_shelf_quebras_${stamp}.csv`,
      ['Modulo', 'Detalhe', 'Responsavel', 'Status', 'Data'],
      otherItems.map(i => [i.modulo, i.detalhe, i.responsavel, i.status, i.data])
    );
  };

  const handleDownloadJsonBackup = () => {
    if (typeof document === 'undefined') return;
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `banco_unificado_${snapshot.empresaId}_${todayISO}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5">
      <div className="bg-[#0d1218] text-slate-100 border border-[#1f2937] rounded-2xl w-full max-w-6xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* TOP BAR */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4 border-b border-[#1f2937] bg-[#11151c]">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
              <Database className="w-5 h-5 text-amber-400 shrink-0" />
              <span>Consulta Unificada de Registros</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Unidade {snapshot.empresaId} · Origem: {snapshot.source === 'server' ? 'Servidor sincronizado (remoto / Wi-Fi)' : 'Cache local do aparelho'} · Atualizado às{' '}
              <span className="font-mono tabular-nums text-slate-300">
                {new Date(snapshot.fetchedAt).toLocaleTimeString('pt-BR')}
              </span>
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              onClick={handleSyncFromServer}
              disabled={loading}
              className="px-3.5 py-2 rounded-lg bg-[#161e29] hover:bg-[#1e293b] border border-[#2a3647] text-xs font-semibold text-sky-300 flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{loading ? 'Sincronizando...' : 'Atualizar do Servidor'}</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar CSV</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadJsonBackup}
              className="px-3.5 py-2 rounded-lg bg-[#161e29] hover:bg-[#1e293b] border border-[#2a3647] text-xs font-semibold text-amber-300 flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <FileJson className="w-3.5 h-3.5" />
              <span>Backup JSON</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg bg-[#161e29] hover:bg-[#1e293b] border border-[#2a3647] text-slate-400 hover:text-white cursor-pointer shrink-0 transition-colors"
              aria-label="Fechar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* NAVIGATION TABS & FILTERS */}
        <div className="px-5 py-3 border-b border-[#1f2937] bg-[#0b0f14] flex flex-col gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#11151c] border border-[#1f2937] rounded-xl overflow-x-auto">
            {(
              [
                { id: 'tmr', label: `TMR Carretas (${snapshot.tmrSessions.length})` },
                { id: 'demands', label: `Demandas TMR (${snapshot.tmrDemands.length})` },
                { id: 'rr', label: `R&R Ressuprimento (${snapshot.rrTasks.length})` },
                { id: 'efc', label: `EFC / EFD (${snapshot.efcVehicles.length})` },
                { id: 'outros', label: `FEFO · Shelf · Quebras (${snapshot.fefoDemands.length + snapshot.shelfItems.length + snapshot.quebras.length})` }
              ] as const
            ).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  activeTab === tab.id
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[210px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Buscar por placa, operador, conferente, código ou status..."
                className="w-full pl-9 pr-3 py-2 bg-[#11151c] border border-[#1f2937] rounded-lg text-xs text-white placeholder-slate-500 outline-none focus:border-amber-500"
              />
            </div>

            {(activeTab === 'tmr' || activeTab === 'demands' || activeTab === 'efc') && (
              <select
                value={plateFilter}
                onChange={e => setPlateFilter(e.target.value)}
                className="bg-[#11151c] border border-[#1f2937] rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-amber-500"
              >
                <option value="TODAS">Todas as placas</option>
                {FIXED_TMR_CARRETA_PLATES.map(p => (
                  <option key={p} value={p}>
                    Carreta {p}
                  </option>
                ))}
              </select>
            )}

            {activeTab === 'tmr' && (
              <select
                value={processFilter}
                onChange={e => setProcessFilter(e.target.value)}
                className="bg-[#11151c] border border-[#1f2937] rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-amber-500"
              >
                <option value="TODOS">Todos os processos</option>
                <option value="Descarregamento">Descarregamento</option>
                <option value="Carregamento">Carregamento</option>
              </select>
            )}

            <div className="flex items-center gap-1 bg-[#11151c] p-1 rounded-lg border border-[#1f2937] shrink-0">
              {(
                [
                  ['hoje', 'Hoje'],
                  ['7dias', '7 dias'],
                  ['todos', 'Todo período']
                ] as const
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPeriodFilter(id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                    periodFilter === id ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* BODY CONTENT */}
        <div className="flex-1 overflow-auto p-5 space-y-4">
          {activeTab === 'tmr' && snapshot.activeTmrTimers.length > 0 && (
            <div className="p-3.5 rounded-xl bg-sky-950/20 border border-sky-500/30 space-y-2">
              <div className="flex items-center justify-between text-xs text-sky-300 font-semibold">
                <span className="flex items-center gap-2">
                  <Truck className="w-4 h-4 text-sky-400" />
                  Operações em andamento agora ({snapshot.activeTmrTimers.length})
                </span>
                <span className="text-[11px] text-slate-400 font-normal">
                  Cronômetros sincronizados ao vivo
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                {snapshot.activeTmrTimers.map((t, idx) => (
                  <div
                    key={`${t.operador}_${idx}`}
                    className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#0d1218] border border-[#1f2937] text-xs"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-mono font-bold text-amber-300">{normalizeCarretaPlate(t.carreta)}</span>
                      <span className="text-slate-500 mx-1.5">·</span>
                      <span className={t.tipoProcesso === 'Descarregamento' ? 'text-sky-300' : 'text-amber-200'}>
                        {t.tipoProcesso}
                      </span>
                      <span className="text-slate-500 mx-1.5">·</span>
                      <span className="text-white">{t.operador}</span>
                    </div>
                    <span className="font-mono tabular-nums font-bold text-emerald-400 ml-2 shrink-0">
                      {t.status === 'paused' ? 'Pausa · ' : ''}
                      {formatSecondsToClock(getCurrentTmrElapsedSeconds(t, nowMs))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {loading && snapshot.tmrSessions.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              Carregando registros unificados do servidor...
            </div>
          ) : activeTab === 'tmr' ? (
            <div className="overflow-x-auto border border-[#1f2937] rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#11151c] border-b border-[#1f2937] text-slate-400 text-[11px] font-semibold">
                    <th className="py-2.5 px-3">Data</th>
                    <th className="py-2.5 px-3">Carreta</th>
                    <th className="py-2.5 px-3">Processo</th>
                    <th className="py-2.5 px-3">Operador</th>
                    <th className="py-2.5 px-3">Início</th>
                    <th className="py-2.5 px-3">Término</th>
                    <th className="py-2.5 px-3 text-right">Duração Líquida</th>
                    <th className="py-2.5 px-3 text-right">Meta 01:45</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2230]">
                  {filteredSessions.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-xs text-slate-400">
                        Nenhum registro de Carreta TMR encontrado para o filtro selecionado.
                      </td>
                    </tr>
                  ) : (
                    filteredSessions.map(s => {
                      const withinMeta = (Number(s.duracaoMin) || 0) <= 105;
                      return (
                        <tr key={s.id} className="hover:bg-[#151b23]/70">
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-300">{s.dataBR || s.dataISO}</td>
                          <td className="py-2.5 px-3 font-mono font-bold text-amber-300">
                            {normalizeCarretaPlate(s.carreta)}
                          </td>
                          <td className="py-2.5 px-3">
                            <span className={s.tipoProcesso === 'Descarregamento' ? 'text-sky-300 font-semibold' : 'text-amber-300 font-semibold'}>
                              {s.tipoProcesso}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-white">{s.operador}</td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400">{s.startTimeStr || '—'}</td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400">{s.endTimeStr || '—'}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-white">
                            {formatSecondsToClock(s.netSeconds || 0)} ({s.duracaoMin}m)
                          </td>
                          <td className={`py-2.5 px-3 text-right font-semibold ${withinMeta ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {withinMeta ? 'Dentro da meta' : 'Acima da meta'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          ) : activeTab === 'demands' ? (
            <div className="overflow-x-auto border border-[#1f2937] rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#11151c] border-b border-[#1f2937] text-slate-400 text-[11px] font-semibold">
                    <th className="py-2.5 px-3">Carreta</th>
                    <th className="py-2.5 px-3">Tipo / Carga</th>
                    <th className="py-2.5 px-3">Conferente</th>
                    <th className="py-2.5 px-3">Empilhador</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Criado</th>
                    <th className="py-2.5 px-3 text-right">Duração</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2230]">
                  {filteredDemands.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-xs text-slate-400">
                        Nenhuma demanda TMR encontrada para o filtro selecionado.
                      </td>
                    </tr>
                  ) : (
                    filteredDemands.map(d => (
                      <tr key={d.id} className="hover:bg-[#151b23]/70">
                        <td className="py-2.5 px-3 font-mono font-bold text-amber-300">
                          {normalizeCarretaPlate(d.carreta)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-200">
                          {d.tipoDemanda || 'Carreta'} · {d.tipoCarga || 'Padrão'}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300">{d.conferente || '—'}</td>
                        <td className="py-2.5 px-3 text-white">{d.operadorExecutor || d.operadorDesignado || 'TODOS'}</td>
                        <td className="py-2.5 px-3">
                          <span
                            className={
                              d.status === 'done'
                                ? 'text-emerald-400 font-semibold'
                                : d.status === 'in_progress'
                                ? 'text-sky-400 font-semibold'
                                : 'text-amber-300 font-semibold'
                            }
                          >
                            {d.status === 'done' ? 'Concluído' : d.status === 'in_progress' ? 'Em andamento' : 'Pendente'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400">
                          {d.criadoEm ? new Date(d.criadoEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-white">
                          {d.duracaoMin !== undefined ? `${d.duracaoMin} min` : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : activeTab === 'rr' ? (
            <div className="overflow-x-auto border border-[#1f2937] rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#11151c] border-b border-[#1f2937] text-slate-400 text-[11px] font-semibold">
                    <th className="py-2.5 px-3">SKU</th>
                    <th className="py-2.5 px-3">Produto</th>
                    <th className="py-2.5 px-3 text-right">Paletes</th>
                    <th className="py-2.5 px-3">Conferente</th>
                    <th className="py-2.5 px-3">Empilhador</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right">Duração</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2230]">
                  {filteredRrTasks.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-xs text-slate-400">
                        Nenhuma tarefa R&R encontrada para o filtro selecionado.
                      </td>
                    </tr>
                  ) : (
                    filteredRrTasks.map((t, idx) => (
                      <tr key={String(t._docId || t.id || idx)} className="hover:bg-[#151b23]/70">
                        <td className="py-2.5 px-3 font-mono text-amber-300">{t.codigo}</td>
                        <td className="py-2.5 px-3 text-slate-200">{t.descricao}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-white">{t.quantidadePaletes || 1}</td>
                        <td className="py-2.5 px-3 text-slate-300">{t.conferente || '—'}</td>
                        <td className="py-2.5 px-3 text-white">{t.operador || 'TODOS'}</td>
                        <td className="py-2.5 px-3">
                          <span
                            className={
                              t.status === 'done'
                                ? 'text-emerald-400 font-semibold'
                                : t.status === 'in_progress'
                                ? 'text-sky-400 font-semibold'
                                : 'text-amber-300 font-semibold'
                            }
                          >
                            {t.status === 'done' ? 'Concluído' : t.status === 'in_progress' ? 'Em andamento' : 'Pendente'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-white">
                          {t.duracaoMin !== undefined ? `${t.duracaoMin} min` : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : activeTab === 'efc' ? (
            <div className="overflow-x-auto border border-[#1f2937] rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#11151c] border-b border-[#1f2937] text-slate-400 text-[11px] font-semibold">
                    <th className="py-2.5 px-3">Data</th>
                    <th className="py-2.5 px-3">Placa</th>
                    <th className="py-2.5 px-3">Motorista</th>
                    <th className="py-2.5 px-3">Carregamento (EFC)</th>
                    <th className="py-2.5 px-3">Descarregamento (EFD)</th>
                    <th className="py-2.5 px-3 text-right">Caixas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2230]">
                  {filteredEfc.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-xs text-slate-400">
                        Nenhum registro EFC/EFD encontrado para o filtro selecionado.
                      </td>
                    </tr>
                  ) : (
                    filteredEfc.map(v => (
                      <tr key={v.id} className="hover:bg-[#151b23]/70">
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-300">{v.dataEntrega || v.dataEntregaISO}</td>
                        <td className="py-2.5 px-3 font-mono font-bold text-amber-300">{normalizeCarretaPlate(v.placa)}</td>
                        <td className="py-2.5 px-3 text-slate-200">{v.motorista}</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-300">
                          {v.statusCarregamento} {v.horaFimCarregamento ? `(${v.horaInicioCarregamento || '--:--'} - ${v.horaFimCarregamento})` : ''}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-300">
                          {v.statusDescarregamento} {v.horaFimDescarregamento ? `(${v.horaInicioDescarregamento || '--:--'} - ${v.horaFimDescarregamento})` : ''}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-white">{v.caixas || 0}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto border border-[#1f2937] rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#11151c] border-b border-[#1f2937] text-slate-400 text-[11px] font-semibold">
                    <th className="py-2.5 px-3">Módulo</th>
                    <th className="py-2.5 px-3">Detalhe / Produto</th>
                    <th className="py-2.5 px-3">Responsável</th>
                    <th className="py-2.5 px-3">Status / Causa</th>
                    <th className="py-2.5 px-3 text-right">Data / Registro</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2230]">
                  {otherItems.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-xs text-slate-400">
                        Nenhum registro de FEFO, Shelf ou Quebras encontrado para o filtro selecionado.
                      </td>
                    </tr>
                  ) : (
                    otherItems.map(item => (
                      <tr key={item.id} className="hover:bg-[#151b23]/70">
                        <td className="py-2.5 px-3 font-semibold text-amber-300">{item.modulo}</td>
                        <td className="py-2.5 px-3 text-slate-200">{item.detalhe}</td>
                        <td className="py-2.5 px-3 text-white">{item.responsavel}</td>
                        <td className="py-2.5 px-3 text-slate-300">{item.status}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">{item.data}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

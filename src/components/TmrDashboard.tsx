import React, { useState, useEffect, useMemo } from 'react';
import { Usuario, Empresa, TmrDemand } from '../types';
import { fetchTmrDemandsSynced, getStoredTmrDemands } from '../utils/tmrManager';
import { getStoredEfcVehicles, EfcEfdVehicle } from '../utils/efcEfdManager';
import { normalizeCollaboratorName } from '../utils/colaboradorUtils';
import { useSystemTargets } from '../utils/useSystemTargets';
import { firestoreDb } from '../database/firestoreDatabase';
import { ManualInstrucaoCard, MetricDefinition } from './ManualInstrucaoCard';
import { IndicatorMetaHeader } from './IndicatorMetaHeader';
import { SopBannerViewer } from './SopBannerViewer';
import { IndicatorActionModal } from './IndicatorActionModal';
import { ImportTmrJsonModal } from './ImportTmrJsonModal';
import {
  ActiveTmrTimerState,
  FIXED_TMR_CARRETA_PLATES,
  OperatorExtraTmrRecord,
  OperatorTmrBreakdown,
  TMR_CARRETA_META_LABEL,
  TMR_CARRETA_META_MINUTES,
  TMR_MIN_PROCESS_MINUTES,
  TMR_PRODUCTION_UPDATED_EVENT,
  TmrProductionSession,
  fetchTmrProductionSessionsSynced,
  findBelowMinimumTmrAlerts,
  formatMinutesToHourMin,
  formatSecondsToClock,
  formatSecondsToHourMin,
  getCurrentTmrElapsedSeconds,
  getLocalDateISO,
  isBelowMinimumTmrDuration,
  isFixedTmrCarretaPlate,
  loadAllActiveTmrTimersForCompany,
  loadTmrCarretaPlates,
  loadTmrProductionSessionsLocal,
  normalizeCarretaPlate,
  subscribeTmrProductionSessions,
  summarizeTmrByCarreta,
  summarizeTmrByOperator
} from '../utils/tmrProductionTimer';
import { syncActiveTmrTimersFromServer, syncWifiChannelBidirectional } from '../utils/realtimeWifiClient';
import { downloadCsvFile, fetchUnifiedRemoteSnapshot } from '../utils/unifiedRecordsService';
import { UnifiedRecordsModal } from './UnifiedRecordsModal';
import {
  Clock,
  Truck,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  TrendingUp,
  UserCheck,
  ArrowLeft,
  Award,
  BarChart3,
  FileText,
  FileCode,
  Filter,
  Users,
  Database,
  Download,
  Search
} from 'lucide-react';
import { ChartTooltipExplainer } from './ChartTooltipExplainer';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ReferenceLine,
  Legend
} from 'recharts';

interface TmrDashboardProps {
  user: Usuario;
  empresa: Empresa | null;
  theme?: 'light' | 'dark';
  onBack?: () => void;
}

const CarretaTooltip: React.FC<{ active?: boolean; payload?: any[]; metaMin: number }> = ({
  active,
  payload,
  metaMin
}) => {
  if (!active || !payload || !payload.length) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div className="bg-[#0b111a] text-white border border-[#2a3647] p-3 rounded-xl shadow-2xl min-w-[235px] text-xs z-50">
      <div className="flex items-center justify-between gap-3 border-b border-[#1f2937] pb-2 mb-2">
        <span className="font-mono font-black text-amber-300 tracking-wider">{row.carreta}</span>
        <span
          className={`text-[10px] font-bold font-mono ${
            row.totalProcessosCount === 0
              ? 'text-slate-400'
              : row.tmrWithinMeta
              ? 'text-emerald-400'
              : 'text-rose-400'
          }`}
        >
          {row.totalProcessosCount === 0
            ? 'Sem registros'
            : row.tmrWithinMeta
            ? `✓ Na meta (≤ ${formatMinutesToHourMin(metaMin)})`
            : `⚠ Acima de ${formatMinutesToHourMin(metaMin)}`}
        </span>
      </div>

      <div className="flex flex-col gap-1.5 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-sky-300 font-sans">Descarregamento ({row.descarregamentoCount}x):</span>
          <span className="font-bold text-white">
            {row.descTotalHHMM} <span className="text-slate-400 text-[10px]">(méd. {row.descAvgHHMM})</span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-amber-300 font-sans">Carregamento ({row.carregamentoCount}x):</span>
          <span className="font-bold text-white">
            {row.carregTotalHHMM} <span className="text-slate-400 text-[10px]">(méd. {row.carregAvgHHMM})</span>
          </span>
        </div>
        <div className="pt-1.5 mt-1 border-t border-[#1f2937] flex items-center justify-between gap-4">
          <span className="text-slate-300 font-sans font-semibold">Ciclo Médio (Desc.+Car.):</span>
          <span className={row.tmrWithinMeta ? 'font-black text-emerald-400' : 'font-black text-rose-400'}>
            {row.tmrCicloHHMM} ({row.cicloTotalMin}m)
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-300 font-sans font-semibold">TMR Total Somado:</span>
          <span className="font-black text-white">
            {row.tmrTotalHHMM} ({row.tmrTotalMin}m)
          </span>
        </div>
      </div>
    </div>
  );
};

const OperatorMetaTooltip: React.FC<{ active?: boolean; payload?: any[] }> = ({ active, payload }) => {
  if (!active || !payload || !payload.length) return null;
  const row = payload[0]?.payload as (OperatorTmrBreakdown & { realDisplayMin?: number }) | undefined;
  if (!row) return null;

  return (
    <div className="bg-[#0b111a] text-white border border-[#2a3647] p-3 rounded-xl shadow-2xl min-w-[255px] text-xs z-50">
      <div className="flex items-center justify-between gap-3 border-b border-[#1f2937] pb-2 mb-2">
        <span className="font-bold text-white truncate max-w-[175px]">{row.operador}</span>
        <span
          className={`font-mono font-bold text-[10px] ${
            row.adherencePct >= 85 ? 'text-emerald-400' : 'text-rose-400'
          }`}
        >
          {row.adherencePct}% aderência
        </span>
      </div>

      <div className="flex flex-col gap-1.5 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-amber-300 font-sans">Carregamento ({row.carregamentoCount}x):</span>
          <span className="font-bold text-white">
            {row.carregamentoTotalFormattedHHMM}{' '}
            <span className="text-slate-400 text-[10px]">(méd. {row.carregamentoAvgFormattedHHMM})</span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-sky-300 font-sans">Descarregamento ({row.descarregamentoCount}x):</span>
          <span className="font-bold text-white">
            {row.descarregamentoTotalFormattedHHMM}{' '}
            <span className="text-slate-400 text-[10px]">(méd. {row.descarregamentoAvgFormattedHHMM})</span>
          </span>
        </div>
        <div className="pt-1.5 mt-1 border-t border-[#1f2937] flex items-center justify-between gap-4">
          <span className="text-slate-300 font-sans font-semibold">TMR Total (Carreg.+Desc.):</span>
          <span className="font-black text-white">
            {row.tmrTotalFormattedHHMM} ({row.tmrTotalMinutes}m)
          </span>
        </div>
        {row.hasCarretaOps && (
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-300 font-sans font-semibold">Real Médio vs Meta:</span>
            <span className={row.atingiuMeta ? 'font-black text-emerald-400' : 'font-black text-rose-400'}>
              {row.tmrRealAvgFormattedHHMM} vs {formatMinutesToHourMin(row.metaMinutes)} (
              {row.desvioMin > 0 ? `+${row.desvioMin}m` : `${row.desvioMin}m`})
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

export default function TmrDashboard({ user, empresa, theme = 'dark', onBack }: TmrDashboardProps) {
  const empresaId = empresa?.id || 'demo';
  const { targets } = useSystemTargets();

  const [tmrDemands, setTmrDemands] = useState<TmrDemand[]>(() => getStoredTmrDemands(empresaId));
  const [efcVehicles, setEfcVehicles] = useState<EfcEfdVehicle[]>(() => getStoredEfcVehicles(empresaId));
  const [tmrSessions, setTmrSessions] = useState<TmrProductionSession[]>(() => loadTmrProductionSessionsLocal(empresaId));
  const [activeTmrTimers, setActiveTmrTimers] = useState<ActiveTmrTimerState[]>(() =>
    loadAllActiveTmrTimersForCompany(empresaId)
  );
  const [knownCarretaPlates, setKnownCarretaPlates] = useState<string[]>(() => loadTmrCarretaPlates(empresaId));
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [showPopModal, setShowPopModal] = useState(false);
  const [isActionModalOpen, setIsActionModalOpen] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showUnifiedModal, setShowUnifiedModal] = useState(false);
  const [isSyncingServer, setIsSyncingServer] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [historyPlateFilter, setHistoryPlateFilter] = useState('TODAS');
  const [historyProcessFilter, setHistoryProcessFilter] = useState('TODOS');
  const [dateFilter, setDateFilter] = useState<'hoje' | '7dias' | 'mes' | 'todos'>('todos');
  const [carretaChartMode, setCarretaChartMode] = useState<'ciclo' | 'total'>('ciclo');
  const [operatorChartMode, setOperatorChartMode] = useState<'meta_real' | 'total'>('meta_real');
  const [operatorViewMode, setOperatorViewMode] = useState<'cards' | 'tabela'>('cards');

  const handleManualSync = async () => {
    setIsSyncingServer(true);
    try {
      const snap = await fetchUnifiedRemoteSnapshot(empresaId);
      setTmrDemands(snap.tmrDemands);
      setTmrSessions(snap.tmrSessions);
      setEfcVehicles(snap.efcVehicles);
      setActiveTmrTimers(
        snap.activeTmrTimers.length > 0
          ? snap.activeTmrTimers
          : loadAllActiveTmrTimersForCompany(empresaId)
      );
      setKnownCarretaPlates(loadTmrCarretaPlates(empresaId));
    } finally {
      setIsSyncingServer(false);
    }
  };

  useEffect(() => {
    const handleTmrUpdate = () => setTmrDemands(getStoredTmrDemands(empresaId));
    const handleEfcUpdate = () => setEfcVehicles(getStoredEfcVehicles(empresaId));
    const handleTmrProdUpdate = () => {
      setTmrSessions(loadTmrProductionSessionsLocal(empresaId));
      setActiveTmrTimers(loadAllActiveTmrTimersForCompany(empresaId));
      setKnownCarretaPlates(loadTmrCarretaPlates(empresaId));
    };

    setKnownCarretaPlates(loadTmrCarretaPlates(empresaId));
    const unsubscribeTmrSessions = subscribeTmrProductionSessions(empresaId, synced => {
      setTmrSessions(synced);
    });
    fetchTmrDemandsSynced(empresaId).then(synced => {
      setTmrDemands(synced);
    });
    fetchTmrProductionSessionsSynced(empresaId).then(synced => {
      setTmrSessions(synced);
    });
    syncActiveTmrTimersFromServer(empresaId).then(() => {
      setActiveTmrTimers(loadAllActiveTmrTimersForCompany(empresaId));
    });
    syncWifiChannelBidirectional('efc_vehicles', empresaId).then(() => {
      setEfcVehicles(getStoredEfcVehicles(empresaId));
    });

    window.addEventListener('tmr_demands_updated', handleTmrUpdate);
    window.addEventListener('tmr_history_imported', handleTmrUpdate);
    window.addEventListener('efc_vehicles_updated', handleEfcUpdate);
    window.addEventListener(TMR_PRODUCTION_UPDATED_EVENT, handleTmrProdUpdate);
    window.addEventListener('storage', handleTmrProdUpdate);
    window.addEventListener('storage', handleTmrUpdate);

    return () => {
      unsubscribeTmrSessions();
      window.removeEventListener('tmr_demands_updated', handleTmrUpdate);
      window.removeEventListener('tmr_history_imported', handleTmrUpdate);
      window.removeEventListener('efc_vehicles_updated', handleEfcUpdate);
      window.removeEventListener(TMR_PRODUCTION_UPDATED_EVENT, handleTmrProdUpdate);
      window.removeEventListener('storage', handleTmrProdUpdate);
      window.removeEventListener('storage', handleTmrUpdate);
    };
  }, [empresaId]);

  useEffect(() => {
    if (activeTmrTimers.length === 0) return;
    setNowMs(Date.now());
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [activeTmrTimers.length]);

  const [metaCarretaMin, setMetaCarretaMin] = useState<number>(() => {
    const migrated = localStorage.getItem(`meta_tmr_carreta_v2_${empresaId}`) === 'true';
    const saved = localStorage.getItem(`meta_tmr_carreta_${empresaId}`);
    if (!migrated && (!saved || Number(saved) === 150)) {
      localStorage.setItem(`meta_tmr_carreta_${empresaId}`, String(TMR_CARRETA_META_MINUTES));
      localStorage.setItem(`meta_tmr_carreta_v2_${empresaId}`, 'true');
      return TMR_CARRETA_META_MINUTES;
    }
    return saved ? Number(saved) : targets.tmr_carreta ?? TMR_CARRETA_META_MINUTES;
  });
  const [metaRecargaMin, setMetaRecargaMin] = useState<number>(() => {
    const saved = localStorage.getItem(`meta_tmr_recarga_${empresaId}`);
    return saved ? Number(saved) : targets.tmr_recarga ?? 50;
  });
  const [metaTerceirosMin, setMetaTerceirosMin] = useState<number>(() => {
    const saved = localStorage.getItem(`meta_tmr_terceiros_${empresaId}`);
    return saved ? Number(saved) : targets.tmr_terceiros ?? 50;
  });

  useEffect(() => {
    firestoreDb
      .getById<{ metaCarreta?: number; metaRecarga?: number; metaTerceiros?: number }>(
        'tmr_metas_config',
        `tmr_metas_${empresaId}`,
        empresaId
      )
      .then(doc => {
        if (doc) {
          if (doc.metaCarreta !== undefined && doc.metaCarreta !== 150) {
            setMetaCarretaMin(doc.metaCarreta);
            localStorage.setItem(`meta_tmr_carreta_${empresaId}`, String(doc.metaCarreta));
            localStorage.setItem(`meta_tmr_carreta_v2_${empresaId}`, 'true');
          }
          if (doc.metaRecarga !== undefined) {
            setMetaRecargaMin(doc.metaRecarga);
            localStorage.setItem(`meta_tmr_recarga_${empresaId}`, String(doc.metaRecarga));
          }
          if (doc.metaTerceiros !== undefined) {
            setMetaTerceirosMin(doc.metaTerceiros);
            localStorage.setItem(`meta_tmr_terceiros_${empresaId}`, String(doc.metaTerceiros));
          }
        }
      })
      .catch(() => {});
  }, [empresaId]);

  const updateMetaCarreta = (val: number) => {
    setMetaCarretaMin(val);
    localStorage.setItem(`meta_tmr_carreta_${empresaId}`, String(val));
    localStorage.setItem(`meta_tmr_carreta_v2_${empresaId}`, 'true');
    firestoreDb
      .create(
        'tmr_metas_config',
        { id: `tmr_metas_${empresaId}`, metaCarreta: val, metaRecarga: metaRecargaMin, metaTerceiros: metaTerceirosMin },
        empresaId,
        `tmr_metas_${empresaId}`
      )
      .catch(() => {});
  };
  const updateMetaRecarga = (val: number) => {
    setMetaRecargaMin(val);
    localStorage.setItem(`meta_tmr_recarga_${empresaId}`, String(val));
    firestoreDb
      .create(
        'tmr_metas_config',
        { id: `tmr_metas_${empresaId}`, metaCarreta: metaCarretaMin, metaRecarga: val, metaTerceiros: metaTerceirosMin },
        empresaId,
        `tmr_metas_${empresaId}`
      )
      .catch(() => {});
  };
  const updateMetaTerceiros = (val: number) => {
    setMetaTerceirosMin(val);
    localStorage.setItem(`meta_tmr_terceiros_${empresaId}`, String(val));
    firestoreDb
      .create(
        'tmr_metas_config',
        { id: `tmr_metas_${empresaId}`, metaCarreta: metaCarretaMin, metaRecarga: metaRecargaMin, metaTerceiros: val },
        empresaId,
        `tmr_metas_${empresaId}`
      )
      .catch(() => {});
  };

  const META_CARRETA_MIN = metaCarretaMin;
  const META_RECARGA_MIN = metaRecargaMin;
  const META_TERCEIROS_MIN = metaTerceirosMin;

  const filteredDemands = useMemo(() => {
    const now = new Date();
    return tmrDemands.filter(t => {
      if (dateFilter === 'todos') return true;
      if (!t.criadoEm && !t.iniciadoEm) return true;
      const refDate = new Date(t.finalizadoEm || t.iniciadoEm || t.criadoEm || '');
      if (isNaN(refDate.getTime())) return true;

      if (dateFilter === 'hoje') {
        return refDate.toDateString() === now.toDateString();
      }
      if (dateFilter === '7dias') {
        const diffDays = (now.getTime() - refDate.getTime()) / (1000 * 3600 * 24);
        return diffDays <= 7;
      }
      if (dateFilter === 'mes') {
        return refDate.getMonth() === now.getMonth() && refDate.getFullYear() === now.getFullYear();
      }
      return true;
    });
  }, [tmrDemands, dateFilter]);

  const filteredTmrSessions = useMemo(() => {
    const now = new Date();
    const todayISO = getLocalDateISO(now);
    const currentMonthPrefix = todayISO.slice(0, 7);

    return tmrSessions.filter(s => {
      if (dateFilter === 'todos') return true;
      if (dateFilter === 'hoje') {
        return s.dataISO === todayISO;
      }
      if (dateFilter === '7dias') {
        const refMs = s.endMs || s.startMs;
        if (!refMs) return true;
        return (now.getTime() - refMs) / (1000 * 3600 * 24) <= 7;
      }
      if (dateFilter === 'mes') {
        return (s.dataISO || '').startsWith(currentMonthPrefix);
      }
      return true;
    });
  }, [tmrSessions, dateFilter]);

  const coveredDemandIds = useMemo(
    () => new Set(tmrSessions.map(s => s.demandId).filter((id): id is string => Boolean(id))),
    [tmrSessions]
  );

  // Carretas legadas que não possuem sessão de timer vinculada (estritamente das carretas oficiais)
  const finishedCarretas = useMemo(() => {
    return filteredDemands.filter(
      t =>
        t.status === 'done' &&
        !coveredDemandIds.has(t.id) &&
        t.duracaoMin &&
        t.tipoDemanda !== 'Recarga' &&
        t.tipoDemanda !== 'Terceiros' &&
        !t.carreta?.toLowerCase().includes('terceiro') &&
        !t.tipoCarga?.toLowerCase().includes('recarga') &&
        isFixedTmrCarretaPlate(t.carreta || '')
    );
  }, [filteredDemands, coveredDemandIds]);

  const fallbackCarretaDemandSessions = useMemo<TmrProductionSession[]>(() => {
    return finishedCarretas.map(t => {
      const tAny = t as any;
      const proc = tAny.tipoProcesso === 'Descarregamento' ? 'Descarregamento' : 'Carregamento';
      const refEnd = t.finalizadoEm ? new Date(t.finalizadoEm) : new Date(t.criadoEm || Date.now());
      const refStart = t.iniciadoEm ? new Date(t.iniciadoEm) : refEnd;
      const durMin = Math.max(1, t.duracaoMin || 0);
      return {
        id: `demand_sess_${t.id}`,
        empresaId,
        operador: t.operadorExecutor || t.operadorDesignado || 'Empilhador',
        dataISO: getLocalDateISO(refEnd),
        dataBR: refEnd.toLocaleDateString('pt-BR'),
        tipoProcesso: proc,
        carreta: normalizeCarretaPlate(t.carreta || ''),
        demandId: t.id,
        startMs: refStart.getTime(),
        endMs: refEnd.getTime(),
        startTimeStr: refStart.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        endTimeStr: refEnd.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        netSeconds: durMin * 60,
        duracaoMin: durMin,
        pausedTotalMs: 0,
        pauses: [],
        status: 'finalizada',
        criadoEm: t.finalizadoEm || t.criadoEm || refEnd.toISOString()
      };
    });
  }, [finishedCarretas, empresaId]);

  const allCarretaSessions = useMemo(
    () =>
      [...filteredTmrSessions, ...fallbackCarretaDemandSessions].filter(s =>
        isFixedTmrCarretaPlate(s.carreta || '')
      ),
    [filteredTmrSessions, fallbackCarretaDemandSessions]
  );

  // Alertas de tempo mínimo operacional (< 10 minutos para Carregamento ou Descarregamento)
  const belowMinAlerts = useMemo(
    () => findBelowMinimumTmrAlerts(allCarretaSessions, TMR_MIN_PROCESS_MINUTES),
    [allCarretaSessions]
  );
  const belowMinCarregAlertsCount = useMemo(
    () => belowMinAlerts.filter(a => a.tipoProcesso === 'Carregamento').length,
    [belowMinAlerts]
  );
  const belowMinDescAlertsCount = useMemo(
    () => belowMinAlerts.filter(a => a.tipoProcesso === 'Descarregamento').length,
    [belowMinAlerts]
  );

  // Totais Globais de Carregamento + Descarregamento = TMR Total Somado
  const globalTmrTotals = useMemo(() => {
    let carregCount = 0;
    let carregNetSec = 0;
    let carregCompliant = 0;
    let descCount = 0;
    let descNetSec = 0;
    let descCompliant = 0;

    allCarretaSessions.forEach(s => {
      const netSec = Math.max(0, Number(s.netSeconds) || (Number(s.duracaoMin) || 0) * 60);
      const durMin = Math.max(0, Number(s.duracaoMin) || Math.round(netSec / 60));
      const isOk = netSec > 0 ? netSec <= META_CARRETA_MIN * 60 : durMin <= META_CARRETA_MIN;

      if (s.tipoProcesso === 'Descarregamento') {
        descCount += 1;
        descNetSec += netSec;
        if (isOk) descCompliant += 1;
      } else {
        carregCount += 1;
        carregNetSec += netSec;
        if (isOk) carregCompliant += 1;
      }
    });

    const totalCount = carregCount + descCount;
    const totalNetSec = carregNetSec + descNetSec;
    const avgCarretaSec = totalCount > 0 ? Math.round(totalNetSec / totalCount) : 0;
    const carregAvgSec = carregCount > 0 ? Math.round(carregNetSec / carregCount) : 0;
    const descAvgSec = descCount > 0 ? Math.round(descNetSec / descCount) : 0;
    const cicloSec = carregAvgSec + descAvgSec;
    const compliantCount = carregCompliant + descCompliant;

    return {
      carregCount,
      carregNetSec,
      carregTotalMin: Math.round(carregNetSec / 60),
      carregTotalHHMM: formatSecondsToHourMin(carregNetSec),
      carregAvgSec,
      carregAvgMin: carregCount > 0 ? Math.round(carregAvgSec / 60) : 0,
      carregAvgHHMM: carregCount > 0 ? formatSecondsToHourMin(carregAvgSec) : '00:00',
      carregCompliant,
      descCount,
      descNetSec,
      descTotalMin: Math.round(descNetSec / 60),
      descTotalHHMM: formatSecondsToHourMin(descNetSec),
      descAvgSec,
      descAvgMin: descCount > 0 ? Math.round(descAvgSec / 60) : 0,
      descAvgHHMM: descCount > 0 ? formatSecondsToHourMin(descAvgSec) : '00:00',
      descCompliant,
      totalCount,
      totalNetSec,
      tmrTotalMin: Math.round(totalNetSec / 60),
      tmrTotalHHMM: formatSecondsToHourMin(totalNetSec),
      avgCarretaMin: totalCount > 0 ? Math.round(avgCarretaSec / 60) : 0,
      avgCarretaHHMM: totalCount > 0 ? formatSecondsToHourMin(avgCarretaSec) : '00:00',
      cicloCombinadoMin: totalCount > 0 ? Math.round(cicloSec / 60) : 0,
      cicloCombinadoHHMM: totalCount > 0 ? formatSecondsToHourMin(cicloSec) : '00:00',
      compliantCount,
      adherencePct: totalCount > 0 ? Math.round((compliantCount / totalCount) * 100) : 100
    };
  }, [allCarretaSessions, META_CARRETA_MIN]);

  const carretaDescarregamentoSummaries = useMemo(() => {
    return summarizeTmrByCarreta(
      allCarretaSessions.filter(s => Boolean(s.carreta)),
      activeTmrTimers,
      knownCarretaPlates,
      META_CARRETA_MIN
    );
  }, [allCarretaSessions, activeTmrTimers, knownCarretaPlates, META_CARRETA_MIN]);

  const unloadedCarretasCount = useMemo(
    () => carretaDescarregamentoSummaries.filter(c => c.descarregamentoCount > 0).length,
    [carretaDescarregamentoSummaries]
  );

  // RECARGAS TMR
  const finishedRecargasFromDemands = useMemo(() => {
    return filteredDemands.filter(
      t =>
        t.status === 'done' &&
        !coveredDemandIds.has(t.id) &&
        (t.tipoDemanda === 'Recarga' || t.tipoCarga?.toLowerCase().includes('recarga'))
    );
  }, [filteredDemands, coveredDemandIds]);

  const recargaVehicles = useMemo(() => {
    const now = new Date();
    return efcVehicles.filter(v => {
      if (!((v.isRecarga || v.tipoCarga === 'Recarga') && v.statusCarregamento === 'Finalizado' && v.duracaoCarregamentoMin)) {
        return false;
      }
      if (dateFilter === 'todos') return true;
      const vAny = v as any;
      const rawRef = vAny.timestampFimCarregamento || vAny.timestampInicioCarregamento || vAny.dataHoraFim || vAny.criadoEm;
      if (!rawRef) return true;
      const refDate = new Date(rawRef);
      if (isNaN(refDate.getTime())) return true;
      if (dateFilter === 'hoje') return refDate.toDateString() === now.toDateString();
      if (dateFilter === '7dias') return (now.getTime() - refDate.getTime()) / (1000 * 3600 * 24) <= 7;
      if (dateFilter === 'mes') return refDate.getMonth() === now.getMonth() && refDate.getFullYear() === now.getFullYear();
      return true;
    });
  }, [efcVehicles, dateFilter]);

  const totalRecargasCount = finishedRecargasFromDemands.length + recargaVehicles.length;
  const totalRecargasTime =
    finishedRecargasFromDemands.reduce((a, t) => a + (t.duracaoMin || 0), 0) +
    recargaVehicles.reduce((a, v) => a + (v.duracaoCarregamentoMin || 0), 0);
  const avgRecargaTimeMin = totalRecargasCount > 0 ? Math.round(totalRecargasTime / totalRecargasCount) : 0;
  const compliantRecargasCount =
    finishedRecargasFromDemands.filter(t => (t.duracaoMin || 0) <= META_RECARGA_MIN).length +
    recargaVehicles.filter(v => (v.duracaoCarregamentoMin || 0) <= META_RECARGA_MIN).length;
  const pctRecargasAdherence =
    totalRecargasCount > 0 ? Math.round((compliantRecargasCount / totalRecargasCount) * 100) : 100;

  // TERCEIROS TMR
  const finishedTerceiros = useMemo(() => {
    return filteredDemands.filter(
      t =>
        t.status === 'done' &&
        !coveredDemandIds.has(t.id) &&
        t.duracaoMin &&
        (t.tipoDemanda === 'Terceiros' || t.carreta?.toLowerCase().includes('terceiro'))
    );
  }, [filteredDemands, coveredDemandIds]);

  const totalTerceirosTime = finishedTerceiros.reduce((acc, t) => acc + (t.duracaoMin || 0), 0);
  const avgTerceirosTimeMin =
    finishedTerceiros.length > 0 ? Math.round(totalTerceirosTime / finishedTerceiros.length) : 0;
  const compliantTerceirosCount = finishedTerceiros.filter(t => (t.duracaoMin || 0) <= META_TERCEIROS_MIN).length;
  const pctTerceirosAdherence =
    finishedTerceiros.length > 0 ? Math.round((compliantTerceirosCount / finishedTerceiros.length) * 100) : 100;

  const totalCompletedOps = globalTmrTotals.totalCount + totalRecargasCount + finishedTerceiros.length;
  const totalCompliantOps = globalTmrTotals.compliantCount + compliantRecargasCount + compliantTerceirosCount;
  const overallTmrAdherence =
    totalCompletedOps > 0 ? Math.round((totalCompliantOps / totalCompletedOps) * 100) : 100;

  // CONSOLIDAÇÃO POR EMPILHADOR (CARREGAMENTO + DESCARREGAMENTO + META X REAL)
  const operatorBreakdowns = useMemo(() => {
    const extraOps: OperatorExtraTmrRecord[] = [
      ...finishedRecargasFromDemands.map(t => ({
        operador: t.operadorExecutor || t.operadorDesignado || '',
        tipo: 'Recarga' as const,
        durationMinutes: t.duracaoMin || 0,
        targetMinutes: META_RECARGA_MIN
      })),
      ...recargaVehicles.map(v => ({
        operador: v.operadorExecutorCarregamento || '',
        tipo: 'Recarga' as const,
        durationMinutes: v.duracaoCarregamentoMin || 0,
        targetMinutes: META_RECARGA_MIN
      })),
      ...finishedTerceiros.map(t => ({
        operador: t.operadorExecutor || t.operadorDesignado || '',
        tipo: 'Terceiros' as const,
        durationMinutes: t.duracaoMin || 0,
        targetMinutes: META_TERCEIROS_MIN
      }))
    ];

    return summarizeTmrByOperator(allCarretaSessions, {
      metaCarretaMin: META_CARRETA_MIN,
      extraOps,
      normalizeName: raw => normalizeCollaboratorName(raw) || 'A DEFINIR'
    });
  }, [
    allCarretaSessions,
    finishedRecargasFromDemands,
    recargaVehicles,
    finishedTerceiros,
    META_CARRETA_MIN,
    META_RECARGA_MIN,
    META_TERCEIROS_MIN
  ]);

  const operatorCarretaBreakdowns = useMemo(
    () => operatorBreakdowns.filter(op => op.hasCarretaOps),
    [operatorBreakdowns]
  );

  // DADOS DO GRÁFICO POR CARRETA
  const carretaChartData = useMemo(() => {
    return carretaDescarregamentoSummaries.map(c => ({
      ...c,
      descarregAvgMin: c.descarregamentoAvgMinutes,
      carregAvgMin: c.carregamentoAvgMinutes,
      cicloTotalMin: c.tmrCicloMinutes,
      descTotalMin: Math.round(c.descarregamentoTotalNetSeconds / 60),
      carregTotalMin: Math.round(c.carregamentoTotalNetSeconds / 60),
      tmrTotalMin: Math.round(c.tmrTotalNetSeconds / 60),
      descAvgHHMM: c.descarregamentoAvgFormattedHHMM,
      carregAvgHHMM: c.carregamentoAvgFormattedHHMM,
      descTotalHHMM: formatSecondsToHourMin(c.descarregamentoTotalNetSeconds),
      carregTotalHHMM: formatSecondsToHourMin(c.carregamentoTotalNetSeconds),
      tmrCicloHHMM: c.tmrCicloFormattedHHMM,
      tmrTotalHHMM: c.tmrTotalFormattedHHMM,
      metaMin: META_CARRETA_MIN
    }));
  }, [carretaDescarregamentoSummaries, META_CARRETA_MIN]);

  // DADOS DO GRÁFICO META X REAL POR COLABORADOR
  const operatorChartData = useMemo(() => {
    return operatorCarretaBreakdowns.map(op => ({
      ...op,
      Real: op.tmrRealAvgMinutes,
      Meta: op.metaMinutes
    }));
  }, [operatorCarretaBreakdowns]);

  // COMPARATIVO GERAL POR PROCESSO
  const comparativoData = useMemo(
    () => [
      {
        tipo: 'Carreta (Geral)',
        Real: globalTmrTotals.avgCarretaMin,
        Meta: META_CARRETA_MIN,
        adherence: globalTmrTotals.adherencePct,
        status: globalTmrTotals.avgCarretaMin <= META_CARRETA_MIN ? 'Conforme' : 'Fora da Meta',
        fill: globalTmrTotals.avgCarretaMin <= META_CARRETA_MIN ? '#10b981' : '#f43f5e'
      },
      ...(globalTmrTotals.carregCount > 0
        ? [
            {
              tipo: 'Carregamento',
              Real: globalTmrTotals.carregAvgMin,
              Meta: META_CARRETA_MIN,
              adherence: Math.round((globalTmrTotals.carregCompliant / globalTmrTotals.carregCount) * 100),
              status: globalTmrTotals.carregAvgMin <= META_CARRETA_MIN ? 'Conforme' : 'Fora da Meta',
              fill: globalTmrTotals.carregAvgMin <= META_CARRETA_MIN ? '#10b981' : '#f43f5e'
            }
          ]
        : []),
      ...(globalTmrTotals.descCount > 0
        ? [
            {
              tipo: 'Descarregamento',
              Real: globalTmrTotals.descAvgMin,
              Meta: META_CARRETA_MIN,
              adherence: Math.round((globalTmrTotals.descCompliant / globalTmrTotals.descCount) * 100),
              status: globalTmrTotals.descAvgMin <= META_CARRETA_MIN ? 'Conforme' : 'Fora da Meta',
              fill: globalTmrTotals.descAvgMin <= META_CARRETA_MIN ? '#10b981' : '#f43f5e'
            }
          ]
        : []),
      {
        tipo: 'Recarga',
        Real: avgRecargaTimeMin,
        Meta: META_RECARGA_MIN,
        adherence: pctRecargasAdherence,
        status: avgRecargaTimeMin <= META_RECARGA_MIN ? 'Conforme' : 'Fora da Meta',
        fill: avgRecargaTimeMin <= META_RECARGA_MIN ? '#10b981' : '#f43f5e'
      },
      {
        tipo: 'Terceiros',
        Real: avgTerceirosTimeMin,
        Meta: META_TERCEIROS_MIN,
        adherence: pctTerceirosAdherence,
        status: avgTerceirosTimeMin <= META_TERCEIROS_MIN ? 'Conforme' : 'Fora da Meta',
        fill: avgTerceirosTimeMin <= META_TERCEIROS_MIN ? '#10b981' : '#f43f5e'
      }
    ],
    [
      globalTmrTotals,
      META_CARRETA_MIN,
      avgRecargaTimeMin,
      META_RECARGA_MIN,
      pctRecargasAdherence,
      avgTerceirosTimeMin,
      META_TERCEIROS_MIN,
      pctTerceirosAdherence
    ]
  );

  const recentTmrRows = useMemo(() => {
    type Row = {
      key: string;
      tipoLabel: string;
      badgeClass: string;
      placa: string;
      detalhe: string;
      operador: string;
      inicioStr: string;
      fimStr: string;
      duracaoLabel: string;
      metaLabel: string;
      compliant: boolean;
      belowMin: boolean;
      sortMs: number;
    };

    const rows: Row[] = [];

    filteredTmrSessions
      .filter(s => isFixedTmrCarretaPlate(s.carreta || ''))
      .forEach(s => {
        const belowMin = isBelowMinimumTmrDuration(
          Number(s.netSeconds) || 0,
          Number(s.duracaoMin) || 0,
          TMR_MIN_PROCESS_MINUTES
        );
        const compliant = (s.duracaoMin || 0) <= META_CARRETA_MIN;
        const pausedSec = Math.floor((s.pausedTotalMs || 0) / 1000);
        const dataBr = s.dataISO ? s.dataISO.split('-').reverse().slice(0, 2).join('/') : '';
        rows.push({
          key: `tmr_prod_${s.id}`,
          tipoLabel: s.tipoProcesso,
          badgeClass:
            s.tipoProcesso === 'Descarregamento'
              ? 'bg-sky-500/10 text-sky-400 border-sky-500/20'
              : 'bg-amber-500/10 text-amber-400 border-amber-500/20',
          placa: normalizeCarretaPlate(s.carreta),
          detalhe:
            pausedSec > 0 ? `Pausa descontada: ${formatSecondsToClock(pausedSec)}` : 'Cronômetro Operador',
          operador: normalizeCollaboratorName(s.operador) || s.operador,
          inicioStr: dataBr ? `${dataBr} ${s.startTimeStr}` : s.startTimeStr,
          fimStr: dataBr ? `${dataBr} ${s.endTimeStr}` : s.endTimeStr,
          duracaoLabel: belowMin
            ? `${formatSecondsToClock(s.netSeconds)} (< ${TMR_MIN_PROCESS_MINUTES}m)`
            : `${formatSecondsToHourMin(s.netSeconds)} (${s.duracaoMin}m)`,
          metaLabel: `${formatMinutesToHourMin(META_CARRETA_MIN)} (${META_CARRETA_MIN}m)`,
          compliant,
          belowMin,
          sortMs: s.endMs || s.startMs || 0
        });
      });

    filteredDemands
      .filter(t => t.status === 'done' && !coveredDemandIds.has(t.id))
      .forEach(t => {
        const isRecarga = t.tipoDemanda === 'Recarga' || t.tipoCarga?.toLowerCase().includes('recarga');
        const isTerceiro = t.tipoDemanda === 'Terceiros' || t.carreta?.toLowerCase().includes('terceiro');
        if (!isRecarga && !isTerceiro && !isFixedTmrCarretaPlate(t.carreta || '')) {
          return;
        }
        const targetMin = isRecarga ? META_RECARGA_MIN : isTerceiro ? META_TERCEIROS_MIN : META_CARRETA_MIN;
        const duration = t.duracaoMin || 0;
        const belowMin =
          !isRecarga &&
          !isTerceiro &&
          isBelowMinimumTmrDuration(duration * 60, duration, TMR_MIN_PROCESS_MINUTES);
        const compliant = duration <= targetMin;
        const tAny = t as any;
        const proc = tAny.tipoProcesso as string | undefined;
        const sortMs = new Date(t.finalizadoEm || t.iniciadoEm || t.criadoEm || 0).getTime() || 0;

        rows.push({
          key: `tmr_demand_${t.id}`,
          tipoLabel: proc ? proc : isRecarga ? 'Recarga' : isTerceiro ? 'Terceiros' : 'Carreta TMR',
          badgeClass: isRecarga
            ? 'bg-purple-500/10 text-purple-400 border-purple-500/20'
            : isTerceiro
            ? 'bg-blue-500/10 text-blue-400 border-blue-500/20'
            : proc === 'Descarregamento'
            ? 'bg-sky-500/10 text-sky-400 border-sky-500/20'
            : 'bg-amber-500/10 text-amber-400 border-amber-500/20',
          placa: t.carreta,
          detalhe: t.revendaNome || 'Atendimento TMR',
          operador:
            normalizeCollaboratorName(t.operadorExecutor || t.operadorDesignado) ||
            t.operadorExecutor ||
            'Empilhador',
          inicioStr: t.iniciadoEm
            ? new Date(t.iniciadoEm).toLocaleString('pt-BR', {
                day: '2-digit',
                month: '2-digit',
                hour: '2-digit',
                minute: '2-digit'
              })
            : '—',
          fimStr: t.finalizadoEm
            ? new Date(t.finalizadoEm).toLocaleString('pt-BR', {
                day: '2-digit',
                month: '2-digit',
                hour: '2-digit',
                minute: '2-digit'
              })
            : '—',
          duracaoLabel: `${formatMinutesToHourMin(duration)} (${duration}m)`,
          metaLabel: isRecarga || isTerceiro ? `${targetMin}m` : `${formatMinutesToHourMin(targetMin)} (${targetMin}m)`,
          compliant,
          belowMin,
          sortMs
        });
      });

    recargaVehicles.forEach(v => {
      const duration = v.duracaoCarregamentoMin || 0;
      const compliant = duration <= META_RECARGA_MIN;
      const vAny = v as any;
      const sortMs =
        new Date(vAny.timestampFimCarregamento || vAny.timestampInicioCarregamento || vAny.criadoEm || 0).getTime() || 0;

      rows.push({
        key: `recarga_veh_${v.id}`,
        tipoLabel: 'Recarga',
        badgeClass: 'bg-purple-500/10 text-purple-400 border-purple-500/20',
        placa: v.placa,
        detalhe: 'Rota / Recarga',
        operador: normalizeCollaboratorName(v.operadorExecutorCarregamento) || v.operadorExecutorCarregamento || 'Empilhador',
        inicioStr: v.horaInicioCarregamento || '—',
        fimStr: v.horaFimCarregamento || '—',
        duracaoLabel: `${duration} min`,
        metaLabel: `${META_RECARGA_MIN}m`,
        compliant,
        belowMin: false,
        sortMs
      });
    });

    return rows.sort((a, b) => b.sortMs - a.sortMs);
  }, [
    filteredTmrSessions,
    filteredDemands,
    coveredDemandIds,
    recargaVehicles,
    META_CARRETA_MIN,
    META_RECARGA_MIN,
    META_TERCEIROS_MIN
  ]);

  const filteredHistoryRows = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return recentTmrRows.filter(row => {
      const plateNorm = normalizeCarretaPlate(row.placa || '');
      if (historyPlateFilter !== 'TODAS' && plateNorm !== historyPlateFilter) return false;
      if (historyProcessFilter !== 'TODOS' && row.tipoLabel !== historyProcessFilter) return false;
      if (!q) return true;
      return `${row.tipoLabel} ${plateNorm} ${row.detalhe} ${row.operador} ${row.inicioStr} ${row.fimStr}`.toLowerCase().includes(q);
    });
  }, [recentTmrRows, historySearch, historyPlateFilter, historyProcessFilter]);

  const handleExportTmrCsv = () => {
    downloadCsvFile(
      `historico_tmr_${getLocalDateISO()}.csv`,
      ['Tipo', 'Placa / Identificacao', 'Detalhe / Origem', 'Operador', 'Inicio', 'Termino', 'Duracao', 'Meta', 'Status'],
      filteredHistoryRows.map(r => [
        r.tipoLabel,
        normalizeCarretaPlate(r.placa),
        r.detalhe,
        r.operador,
        r.inicioStr,
        r.fimStr,
        r.duracaoLabel,
        r.metaLabel,
        r.belowMin ? `Alerta < ${TMR_MIN_PROCESS_MINUTES}m` : r.compliant ? 'No Prazo' : 'Acima da Meta'
      ])
    );
  };

  const tmrMetricsDef: MetricDefinition[] = [
    {
      key: 'tmr_carreta',
      label: 'TMR Carreta (Carregamento & Descarregamento)',
      unit: 'min (01:45)',
      comoCalcular: `Soma do tempo líquido (sem pausas) de Carregamento e Descarregamento registrado pelos empilhadores. Meta média oficial por carreta: ≤ ${formatMinutesToHourMin(META_CARRETA_MIN)} (${META_CARRETA_MIN} min).`,
      observacao: 'Consolida o TMR total por colaborador, por placa da carreta e compara Meta x Real individualmente.'
    },
    {
      key: 'tmr_recarga',
      label: 'TMR Recarga (Carregamento + Descarregamento Recarga)',
      unit: 'min',
      comoCalcular: 'Tempo de atendimento de veículos e cargas em recarga (Iniciar -> Concluir) pelo empilhador. Target oficial DPO: ≤ 50 min.',
      observacao: 'Desvinculado do EFC assim que o empilhador inicia a recarga.'
    },
    {
      key: 'tmr_terceiros',
      label: 'TMR Terceiros (Fornecedores Externos)',
      unit: 'min',
      comoCalcular: 'Tempo de entrada, conferência e saída de veículos de terceiros (Iniciar -> Concluir). Target oficial DPO: ≤ 50 min.',
      observacao: 'Atribuído via painel do Conferente e executado na Operação Empilhador.'
    }
  ];

  const periodLabel =
    dateFilter === 'hoje' ? 'Hoje' : dateFilter === '7dias' ? 'Últimos 7 dias' : dateFilter === 'mes' ? 'Mês atual' : 'Todo o histórico';

  return (
    <div className="flex flex-col gap-5 p-4 md:p-6 bg-[#07090d] text-white min-h-screen">
      {/* HEADER */}
      <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 border-b border-[#1f2937] pb-4">
        <div className="flex items-center gap-3 min-w-0">
          {onBack && (
            <button
              onClick={onBack}
              className="p-2 rounded-xl bg-[#11151c] border border-[#1f2937] hover:border-amber-400 text-slate-300 transition-colors cursor-pointer shrink-0"
              title="Voltar"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-widest text-amber-400/90">
              Pátio &amp; Movimentação · {FIXED_TMR_CARRETA_PLATES.join(' · ')} · {periodLabel}
            </p>
            <h1 className="text-xl md:text-2xl font-black text-white tracking-tight mt-0.5 truncate">
              Dashboard TMR — Tempo Médio de Revenda &amp; Recargas
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={handleManualSync}
            disabled={isSyncingServer}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[#11151c] text-sky-300 border border-sky-500/30 hover:bg-sky-500/10 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60"
            title="Sincronizar todos os registros TMR do servidor em tempo real"
          >
            <RefreshCw className={`w-4 h-4 text-sky-400 ${isSyncingServer ? 'animate-spin' : ''}`} />
            {isSyncingServer ? 'Sincronizando...' : 'Sincronizar'}
          </button>

          <button
            type="button"
            onClick={() => setShowUnifiedModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-black transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="Consultar, filtrar e exportar todos os registros do armazém de qualquer lugar"
          >
            <Database className="w-4 h-4" /> Consultar Registros
          </button>

          <button
            onClick={() => setShowPopModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[#11151c] text-blue-300 border border-blue-500/30 hover:bg-blue-500/10 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileText className="w-4 h-4 text-blue-400" /> POP TMR
          </button>

          <button
            onClick={() => setShowImportModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-600/20 hover:bg-purple-600/30 text-purple-200 border border-purple-500/30 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="Importar arquivo JSON para alimentar o histórico de TMRs Concluídos"
          >
            <FileCode className="w-4 h-4 text-purple-400" /> Importar JSON
          </button>

          <button
            onClick={() => setIsActionModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-300" /> Plano de Ações
          </button>

          {/* DATE FILTER */}
          <div className="flex items-center gap-1 bg-[#11151c] p-1 rounded-xl border border-[#1f2937] shrink-0">
            <Filter className="w-3.5 h-3.5 text-amber-400 ml-1.5 mr-0.5" />
            {(
              [
                ['todos', 'Todos'],
                ['hoje', 'Hoje'],
                ['7dias', '7d'],
                ['mes', 'Mês']
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                onClick={() => setDateFilter(val)}
                className={`px-2.5 py-1 text-[11px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  dateFilter === val ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* METAS EDITÁVEIS */}
      <IndicatorMetaHeader
        indicatorName="TMR (Tempo Médio de Atendimento Pátio)"
        theme={theme}
        metas={[
          {
            id: 'meta_tmr_carreta',
            label: 'Meta Carreta',
            value: META_CARRETA_MIN,
            unit: `min (${formatMinutesToHourMin(META_CARRETA_MIN)})`,
            step: 5,
            min: 1,
            onChange: updateMetaCarreta,
            calculationText:
              'Soma dos tempos líquidos (sem pausas) de carregamento e descarregamento ÷ Quantidade de operações finalizadas'
          },
          {
            id: 'meta_tmr_recarga',
            label: 'Meta Recarga',
            value: META_RECARGA_MIN,
            unit: 'min',
            step: 5,
            min: 1,
            onChange: updateMetaRecarga,
            calculationText: 'Tempo decorrido entre a solicitação e finalização da recarga no pátio'
          },
          {
            id: 'meta_tmr_terceiros',
            label: 'Meta Terceiros',
            value: META_TERCEIROS_MIN,
            unit: 'min',
            step: 5,
            min: 1,
            onChange: updateMetaTerceiros,
            calculationText: 'Tempo decorrido do processo de entrada, conferência e saída de veículos de terceiros'
          }
        ]}
      />

      {/* ALERTA DE TEMPO MÍNIMO (< 10 MINUTOS) PARA CARREGAMENTO E DESCARREGAMENTO */}
      {belowMinAlerts.length > 0 && (
        <div
          role="alert"
          className="p-4 bg-rose-950/20 border border-rose-500/45 rounded-2xl flex flex-col gap-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-rose-500/25 pb-2.5">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
              <div>
                <h2 className="font-sans font-bold text-xs uppercase tracking-wider text-rose-300">
                  Alerta Operacional — Tempo Abaixo do Mínimo ({TMR_MIN_PROCESS_MINUTES} min)
                </h2>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  Detectado encerramento de etapa abaixo de {TMR_MIN_PROCESS_MINUTES} minutos (
                  <span className="font-mono text-amber-300">{belowMinCarregAlertsCount} Carregamento</span> ·{' '}
                  <span className="font-mono text-sky-300">{belowMinDescAlertsCount} Descarregamento</span>). Verifique a consistência do apontamento.
                </p>
              </div>
            </div>
            <span className="text-[11px] font-mono font-bold text-rose-300 shrink-0">
              {belowMinAlerts.length} alerta(s) no período
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {belowMinAlerts.slice(0, 6).map(al => (
              <div
                key={`min_alert_${al.id}`}
                className="p-3 rounded-xl bg-[#0d1218] border border-rose-500/35 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex flex-col gap-0.5">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-black text-amber-300">{al.carreta}</span>
                    <span
                      className={`text-[10px] font-bold uppercase ${
                        al.tipoProcesso === 'Descarregamento' ? 'text-sky-400' : 'text-amber-400'
                      }`}
                    >
                      {al.tipoProcesso}
                    </span>
                  </div>
                  <span className="text-[11px] text-white font-semibold truncate">
                    {normalizeCollaboratorName(al.operador) || al.operador}
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {al.dataBR} {al.startTimeStr} → {al.endTimeStr}
                  </span>
                </div>
                <div className="text-right shrink-0 font-mono tabular-nums">
                  <span className="text-sm font-black text-rose-400 block">{al.duracaoClock}</span>
                  <span className="text-[10px] text-rose-300/90">
                    -{formatSecondsToClock(al.deficitSeconds)} do mín.
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 1. FAIXA EXECUTIVA DE KPIS — TMR TOTAL SOMADO, MÉDIA VS META, CARREGAMENTO VS DESCARREGAMENTO E ADERÊNCIA */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* KPI 1: TMR TOTAL SOMADO (CARREGAMENTO + DESCARREGAMENTO) */}
        <div className="p-4 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
              TMR Total Somado
            </span>
            <Clock className="w-4 h-4 text-amber-400 shrink-0" />
          </div>
          <div>
            <div className="flex items-baseline gap-2 flex-wrap">
              <span className="text-3xl font-black text-white font-mono tabular-nums">
                {globalTmrTotals.tmrTotalHHMM}
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                ({globalTmrTotals.tmrTotalMin.toLocaleString('pt-BR')} min)
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Soma total de Carregamento + Descarregamento ({globalTmrTotals.totalCount} ops)
            </p>
          </div>
          <div className="pt-2.5 border-t border-[#1f2937] flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-300">
            <span>
              Carreg.: <strong className="text-amber-300">{globalTmrTotals.carregTotalHHMM}</strong> ({globalTmrTotals.carregCount}x)
            </span>
            <span>
              Desc.: <strong className="text-sky-300">{globalTmrTotals.descTotalHHMM}</strong> ({globalTmrTotals.descCount}x)
            </span>
          </div>
        </div>

        {/* KPI 2: TMR MÉDIO CARRETA VS META */}
        <div className="p-4 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] font-bold uppercase tracking-wider text-sky-400">
              TMR Médio Carreta vs Meta
            </span>
            <Truck className="w-4 h-4 text-sky-400 shrink-0" />
          </div>
          <div>
            <div className="flex items-baseline justify-between gap-2 flex-wrap">
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-black text-white font-mono tabular-nums">
                  {globalTmrTotals.avgCarretaHHMM}
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  ({globalTmrTotals.avgCarretaMin}m)
                </span>
              </div>
              <span
                className={`text-[11px] font-mono font-bold ${
                  globalTmrTotals.totalCount === 0
                    ? 'text-slate-400'
                    : globalTmrTotals.avgCarretaMin <= META_CARRETA_MIN
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}
              >
                Meta ≤ {formatMinutesToHourMin(META_CARRETA_MIN)}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Ciclo combinado (Desc.+Car.):{' '}
              <strong className="font-mono text-white">{globalTmrTotals.cicloCombinadoHHMM}</strong> (
              {globalTmrTotals.cicloCombinadoMin}m)
            </p>
          </div>
          <div className="pt-2.5 border-t border-[#1f2937] flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums">
            <span>
              Na meta: <strong className="text-white">{globalTmrTotals.compliantCount}/{globalTmrTotals.totalCount}</strong>
            </span>
            <span>
              Aderência:{' '}
              <strong className={globalTmrTotals.adherencePct >= 85 ? 'text-emerald-400' : 'text-rose-400'}>
                {globalTmrTotals.adherencePct}%
              </strong>
            </span>
          </div>
        </div>

        {/* KPI 3: CARREGAMENTO VS DESCARREGAMENTO (MÉDIAS LÍQUIDAS) */}
        <div className="p-4 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] font-bold uppercase tracking-wider text-purple-300">
              Média por Etapa (Carreta)
            </span>
            <TrendingUp className="w-4 h-4 text-purple-400 shrink-0" />
          </div>
          <div className="grid grid-cols-2 divide-x divide-[#1f2937]">
            <div className="pr-3">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400 block">
                Carregamento
              </span>
              <span className="text-2xl font-black font-mono tabular-nums text-white block mt-0.5">
                {globalTmrTotals.carregAvgHHMM}
              </span>
              <span className="text-[10px] font-mono tabular-nums text-slate-400">
                {globalTmrTotals.carregAvgMin}m méd · {globalTmrTotals.carregCompliant}/{globalTmrTotals.carregCount} ok
              </span>
            </div>
            <div className="pl-3">
              <span className="text-[10px] font-bold uppercase tracking-wider text-sky-400 block">
                Descarregam.
              </span>
              <span className="text-2xl font-black font-mono tabular-nums text-white block mt-0.5">
                {globalTmrTotals.descAvgHHMM}
              </span>
              <span className="text-[10px] font-mono tabular-nums text-slate-400">
                {globalTmrTotals.descAvgMin}m méd · {globalTmrTotals.descCompliant}/{globalTmrTotals.descCount} ok
              </span>
            </div>
          </div>
          <div className="pt-2.5 border-t border-[#1f2937] flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums">
            <span>{operatorCarretaBreakdowns.length} empilhador(es)</span>
            <span className={belowMinAlerts.length > 0 ? 'text-rose-400 font-bold' : 'text-emerald-400'}>
              {belowMinAlerts.length > 0
                ? `⚠ ${belowMinAlerts.length} < ${TMR_MIN_PROCESS_MINUTES}m`
                : activeTmrTimers.length > 0
                ? `${activeTmrTimers.length} em andamento`
                : `✓ Mín. ≥ ${TMR_MIN_PROCESS_MINUTES}m`}
            </span>
          </div>
        </div>

        {/* KPI 4: ADERÊNCIA GLOBAL, RECARGA & TERCEIROS */}
        <div className="p-4 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
              Aderência Global &amp; Pátio
            </span>
            <Award className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span
                className={`text-3xl font-black font-mono tabular-nums ${
                  overallTmrAdherence >= 85 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {overallTmrAdherence}%
              </span>
              <span className="text-[11px] font-mono text-slate-400">
                {totalCompliantOps}/{totalCompletedOps} no prazo
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Meta global de atendimento: 100% dentro do prazo
            </p>
          </div>
          <div className="pt-2.5 border-t border-[#1f2937] flex items-center justify-between text-[11px] text-slate-300 font-mono tabular-nums">
            <span>
              Recarga: <strong className="text-purple-300">{avgRecargaTimeMin}m</strong> ({totalRecargasCount}x)
            </span>
            <span>
              Terceiros: <strong className="text-blue-300">{avgTerceirosTimeMin}m</strong> ({finishedTerceiros.length}x)
            </span>
          </div>
        </div>
      </div>

      {/* 2. PAINEL DE GRÁFICOS PRINCIPAIS: POR CARRETA E META X REAL POR COLABORADOR */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* GRÁFICO A: TMR POR CARRETA (DESCARREGAMENTO + CARREGAMENTO VS META) */}
        <div className="p-5 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1f2937] pb-3">
            <div>
              <h2 className="font-sans font-bold text-xs uppercase tracking-wider text-sky-400 flex items-center gap-2">
                <Truck className="w-4 h-4 text-sky-400 shrink-0" />
                TMR por Carreta — Descarregamento + Carregamento
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {carretaChartMode === 'ciclo'
                  ? `Ciclo médio combinado (Desc. + Carreg.) por placa vs Meta ${formatMinutesToHourMin(META_CARRETA_MIN)} (${META_CARRETA_MIN}m)`
                  : 'Tempo líquido total somado de Descarregamento e Carregamento acumulado por placa'}
              </p>
            </div>
            <div className="flex items-center bg-[#0b1017] p-1 rounded-xl border border-[#1f2937] self-start sm:self-auto shrink-0">
              <button
                onClick={() => setCarretaChartMode('ciclo')}
                className={`px-2.5 py-1 text-[10px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  carretaChartMode === 'ciclo' ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                Ciclo vs Meta
              </button>
              <button
                onClick={() => setCarretaChartMode('total')}
                className={`px-2.5 py-1 text-[10px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  carretaChartMode === 'total' ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                Total Somado
              </button>
            </div>
          </div>

          {carretaChartData.every(c => c.totalProcessosCount === 0) ? (
            <div className="h-72 flex flex-col items-center justify-center text-center px-4">
              <Truck className="w-8 h-8 text-slate-600 mb-2" />
              <p className="text-xs font-semibold text-slate-300">
                Nenhuma movimentação de carreta finalizada no período ({periodLabel}).
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Assim que os operadores finalizarem processos nas placas cadastradas, o comparativo aparecerá aqui.
              </p>
            </div>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={carretaChartData} margin={{ top: 18, right: 20, left: 4, bottom: 8 }}>
                  <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="carreta" stroke="#94a3b8" fontSize={11} fontWeight="bold" tickLine={false} />
                  <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} axisLine={false} unit="m" />
                  <Tooltip content={<CarretaTooltip metaMin={META_CARRETA_MIN} />} cursor={{ fill: 'rgba(255,255,255,0.03)' }} />
                  <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
                  {carretaChartMode === 'ciclo' && (
                    <ReferenceLine
                      y={META_CARRETA_MIN}
                      stroke="#10b981"
                      strokeDasharray="4 4"
                      strokeWidth={1.5}
                      label={{
                        value: `Meta ${formatMinutesToHourMin(META_CARRETA_MIN)} (${META_CARRETA_MIN}m)`,
                        position: 'insideTopRight',
                        fill: '#34d399',
                        fontSize: 10,
                        fontWeight: 700
                      }}
                    />
                  )}
                  <Bar
                    dataKey={carretaChartMode === 'ciclo' ? 'descarregAvgMin' : 'descTotalMin'}
                    name={carretaChartMode === 'ciclo' ? 'Descarregamento (média)' : 'Descarregamento (total)'}
                    stackId="carreta"
                    fill="#38bdf8"
                    radius={[0, 0, 0, 0]}
                    maxBarSize={48}
                  />
                  <Bar
                    dataKey={carretaChartMode === 'ciclo' ? 'carregAvgMin' : 'carregTotalMin'}
                    name={carretaChartMode === 'ciclo' ? 'Carregamento (média)' : 'Carregamento (total)'}
                    stackId="carreta"
                    fill="#f59e0b"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={48}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* GRÁFICO B: META X REAL DE CADA COLABORADOR (EMPILHADOR) */}
        <div className="p-5 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1f2937] pb-3">
            <div>
              <h2 className="font-sans font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-amber-400 shrink-0" />
                Meta x Real por Colaborador (Empilhador)
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {operatorChartMode === 'meta_real'
                  ? `Tempo médio real em carreta por colaborador vs Meta ≤ ${formatMinutesToHourMin(META_CARRETA_MIN)} (${META_CARRETA_MIN}m)`
                  : 'Soma total de horas/minutos em Carregamento + Descarregamento por colaborador'}
              </p>
            </div>
            <div className="flex items-center bg-[#0b1017] p-1 rounded-xl border border-[#1f2937] self-start sm:self-auto shrink-0">
              <button
                onClick={() => setOperatorChartMode('meta_real')}
                className={`px-2.5 py-1 text-[10px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  operatorChartMode === 'meta_real' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                Meta x Real
              </button>
              <button
                onClick={() => setOperatorChartMode('total')}
                className={`px-2.5 py-1 text-[10px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  operatorChartMode === 'total' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                TMR Total Somado
              </button>
            </div>
          </div>

          {operatorChartData.length === 0 ? (
            <div className="h-72 flex flex-col items-center justify-center text-center px-4">
              <Users className="w-8 h-8 text-slate-600 mb-2" />
              <p className="text-xs font-semibold text-slate-300">
                Nenhum colaborador com operações de carreta finalizadas neste período.
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Altere o filtro de data para &quot;Todos&quot; ou aguarde a conclusão de carregamentos/descarregamentos.
              </p>
            </div>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                {operatorChartMode === 'meta_real' ? (
                  <BarChart data={operatorChartData} margin={{ top: 18, right: 20, left: 4, bottom: 8 }}>
                    <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="shortName" stroke="#94a3b8" fontSize={10} fontWeight="bold" tickLine={false} />
                    <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} axisLine={false} unit="m" />
                    <Tooltip content={<OperatorMetaTooltip />} cursor={{ fill: 'rgba(255,255,255,0.03)' }} />
                    <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
                    <ReferenceLine
                      y={META_CARRETA_MIN}
                      stroke="#10b981"
                      strokeDasharray="4 4"
                      strokeWidth={1.5}
                      label={{
                        value: `Meta ${formatMinutesToHourMin(META_CARRETA_MIN)}`,
                        position: 'insideTopRight',
                        fill: '#34d399',
                        fontSize: 10,
                        fontWeight: 700
                      }}
                    />
                    <Bar dataKey="Real" name="Tempo Real (média)" radius={[4, 4, 0, 0]} maxBarSize={32}>
                      {operatorChartData.map((entry, idx) => (
                        <Cell key={`op_real_${idx}`} fill={entry.atingiuMeta ? '#10b981' : '#f43f5e'} />
                      ))}
                    </Bar>
                    <Bar dataKey="Meta" name="Meta Limite (min)" fill="#475569" radius={[4, 4, 0, 0]} maxBarSize={32} />
                  </BarChart>
                ) : (
                  <BarChart data={operatorChartData} margin={{ top: 18, right: 20, left: 4, bottom: 8 }}>
                    <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="shortName" stroke="#94a3b8" fontSize={10} fontWeight="bold" tickLine={false} />
                    <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} axisLine={false} unit="m" />
                    <Tooltip content={<OperatorMetaTooltip />} cursor={{ fill: 'rgba(255,255,255,0.03)' }} />
                    <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
                    <Bar
                      dataKey="descarregamentoTotalMinutes"
                      name="Descarregamento (total)"
                      stackId="opTotal"
                      fill="#38bdf8"
                      maxBarSize={42}
                    />
                    <Bar
                      dataKey="carregamentoTotalMinutes"
                      name="Carregamento (total)"
                      stackId="opTotal"
                      fill="#f59e0b"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={42}
                    />
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* 3. BREAKDOWN POR EMPILHADOR — TMR TOTAL (CARREGAMENTO + DESCARREGAMENTO) & META X REAL */}
      <div className="p-5 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1f2937] pb-3">
          <div>
            <h2 className="font-sans font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-2">
              <Users className="w-4 h-4 text-amber-400 shrink-0" />
              TMR por Empilhador — Carregamento, Descarregamento &amp; Meta x Real
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Soma completa de tempo líquido em Carregamento + Descarregamento por colaborador · Destaque em vermelho quando aderência &lt; 85% ou média acima da meta
            </p>
          </div>
          <div className="flex items-center bg-[#0b1017] p-1 rounded-xl border border-[#1f2937] self-start sm:self-auto shrink-0">
            <button
              onClick={() => setOperatorViewMode('cards')}
              className={`px-2.5 py-1 text-[10px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                operatorViewMode === 'cards' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              Cards por Operador
            </button>
            <button
              onClick={() => setOperatorViewMode('tabela')}
              className={`px-2.5 py-1 text-[10px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                operatorViewMode === 'tabela' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              Tabela Consolidada
            </button>
          </div>
        </div>

        {operatorBreakdowns.length === 0 ? (
          <p className="text-xs text-slate-400 py-6 text-center">
            Nenhuma operação finalizada por empilhadores registrada neste período.
          </p>
        ) : operatorViewMode === 'cards' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {operatorBreakdowns.map(op => {
              const isAlert = op.adherencePct < 85 || (op.hasCarretaOps && !op.atingiuMeta);
              const ratioPct = op.hasCarretaOps
                ? Math.min(100, Math.round((op.tmrRealAvgMinutes / Math.max(1, op.metaMinutes)) * 100))
                : 0;

              return (
                <div
                  key={op.operador}
                  className={`p-4 rounded-xl border flex flex-col justify-between gap-3 ${
                    isAlert ? 'bg-rose-950/15 border-rose-500/45' : 'bg-[#0d1218] border-[#1f2937]'
                  }`}
                >
                  {/* Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-bold text-xs text-white uppercase flex items-center gap-1.5 truncate">
                        {isAlert && <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />}
                        <span className="truncate">{op.operador}</span>
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono tabular-nums">
                        {op.totalOps} ops ({op.compliantOps} na meta)
                      </span>
                    </div>
                    <span
                      className={`text-[11px] font-mono font-bold shrink-0 ${
                        op.adherencePct >= 85 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {op.adherencePct}% aderência
                    </span>
                  </div>

                  {/* TMR Total Somado + Meta x Real */}
                  <div className="grid grid-cols-2 gap-3 py-2.5 border-y border-[#1f2937]">
                    <div>
                      <span className="text-[10px] text-slate-400 uppercase font-semibold block">
                        TMR Total (Carreg.+Desc.)
                      </span>
                      <span className="font-mono tabular-nums font-black text-lg text-white">
                        {op.tmrTotalFormattedHHMM}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 ml-1.5">({op.tmrTotalMinutes}m)</span>
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] text-slate-400 uppercase font-semibold block">
                        Média Real vs Meta
                      </span>
                      {op.hasCarretaOps ? (
                        <>
                          <span
                            className={`font-mono tabular-nums font-black text-lg ${
                              op.atingiuMeta ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {op.tmrRealAvgFormattedHHMM}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400 ml-1">
                            / {formatMinutesToHourMin(op.metaMinutes)}
                          </span>
                        </>
                      ) : (
                        <span className="text-xs font-mono text-slate-400">Sem carretas</span>
                      )}
                    </div>
                  </div>

                  {/* Barra Meta x Real */}
                  {op.hasCarretaOps && (
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[10px] font-mono tabular-nums">
                        <span className="text-slate-400">Desempenho vs Meta ({op.metaMinutes}m)</span>
                        <span className={op.desvioMin <= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                          {op.desvioMin > 0 ? `+${op.desvioMin}m acima` : `${Math.abs(op.desvioMin)}m abaixo`}
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-[#1a2230] rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            op.atingiuMeta ? 'bg-emerald-500' : 'bg-rose-500'
                          }`}
                          style={{ width: `${ratioPct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Carregamento vs Descarregamento Breakdown */}
                  <div className="grid grid-cols-2 divide-x divide-[#1f2937] pt-1 text-[11px] font-mono tabular-nums">
                    <div className="pr-2.5">
                      <span className="text-[10px] font-sans font-bold uppercase text-amber-400 block">
                        Carregamento ({op.carregamentoCount}x)
                      </span>
                      <span className="font-bold text-white">{op.carregamentoTotalFormattedHHMM}</span>{' '}
                      <span className="text-slate-400 text-[10px]">(méd. {op.carregamentoAvgFormattedHHMM})</span>
                    </div>
                    <div className="pl-2.5">
                      <span className="text-[10px] font-sans font-bold uppercase text-sky-400 block">
                        Descarregam. ({op.descarregamentoCount}x)
                      </span>
                      <span className="font-bold text-white">{op.descarregamentoTotalFormattedHHMM}</span>{' '}
                      <span className="text-slate-400 text-[10px]">(méd. {op.descarregamentoAvgFormattedHHMM})</span>
                    </div>
                  </div>

                  {(op.recargasCount > 0 || op.terceirosCount > 0) && (
                    <div className="pt-2 border-t border-[#1f2937] flex items-center justify-between text-[10px] font-mono text-slate-400">
                      <span>Recarga: <strong className="text-purple-300">{op.recargasCount}x</strong> ({op.recargasTotalMinutes}m)</span>
                      <span>Terceiros: <strong className="text-blue-300">{op.terceirosCount}x</strong> ({op.terceirosTotalMinutes}m)</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse font-mono tabular-nums">
              <thead>
                <tr className="border-b border-[#1f2937] text-slate-400 text-[10px] font-sans uppercase font-bold tracking-wider">
                  <th className="py-2.5 px-3">Colaborador</th>
                  <th className="py-2.5 px-3 text-right">Carreg. (Qtd · Total · Méd)</th>
                  <th className="py-2.5 px-3 text-right">Desc. (Qtd · Total · Méd)</th>
                  <th className="py-2.5 px-3 text-right">TMR Total Somado</th>
                  <th className="py-2.5 px-3 text-right">Média Real</th>
                  <th className="py-2.5 px-3 text-right">Meta</th>
                  <th className="py-2.5 px-3 text-right">Desvio</th>
                  <th className="py-2.5 px-3 text-right">Aderência</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1f2937]">
                {operatorBreakdowns.map(op => {
                  const isAlert = op.adherencePct < 85 || (op.hasCarretaOps && !op.atingiuMeta);
                  return (
                    <tr key={op.operador} className="hover:bg-[#151b23]/60">
                      <td className="py-2.5 px-3 font-sans font-bold text-white">
                        <span className="flex items-center gap-1.5">
                          {isAlert && <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />}
                          {op.operador}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-amber-300">
                        {op.carregamentoCount}x · {op.carregamentoTotalFormattedHHMM} ·{' '}
                        <span className="text-slate-400">{op.carregamentoAvgFormattedHHMM}</span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-sky-300">
                        {op.descarregamentoCount}x · {op.descarregamentoTotalFormattedHHMM} ·{' '}
                        <span className="text-slate-400">{op.descarregamentoAvgFormattedHHMM}</span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-black text-white">
                        {op.tmrTotalFormattedHHMM} ({op.tmrTotalMinutes}m)
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-bold ${
                          !op.hasCarretaOps
                            ? 'text-slate-500'
                            : op.atingiuMeta
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {op.hasCarretaOps ? `${op.tmrRealAvgFormattedHHMM} (${op.tmrRealAvgMinutes}m)` : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-400">
                        {formatMinutesToHourMin(op.metaMinutes)} ({op.metaMinutes}m)
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-bold ${
                          !op.hasCarretaOps
                            ? 'text-slate-500'
                            : op.desvioMin <= 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {op.hasCarretaOps ? (op.desvioMin > 0 ? `+${op.desvioMin}m` : `${op.desvioMin}m`) : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-black ${
                          op.adherencePct >= 85 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {op.adherencePct}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 4. TMR POR CARRETA (DETALHE POR PLACA + PROCESSOS EM ANDAMENTO) */}
      <div className="p-5 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#1f2937] pb-3">
          <div>
            <h2 className="font-sans font-bold text-xs uppercase tracking-wider text-sky-400 flex items-center gap-2">
              <Truck className="w-4 h-4 text-sky-400 shrink-0" />
              Detalhamento por Carreta — Descarregamento, Carregamento &amp; Ciclo TMR
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Controle por placa ({carretaDescarregamentoSummaries.length} placas): último registro, soma acumulada, ciclo médio e meta ≤ {formatMinutesToHourMin(META_CARRETA_MIN)}
            </p>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-sky-300 shrink-0">
            {carretaDescarregamentoSummaries.filter(c => c.hasBothProcesses).length} ciclo(s) completo(s) ·{' '}
            {unloadedCarretasCount} descarregada(s)
          </span>
        </div>

        {/* PROCESSOS ATIVOS EM TEMPO REAL (APENAS SE HOUVER CRONÔMETROS ATIVOS) */}
        {activeTmrTimers.length > 0 && (
          <div className="p-3 rounded-xl bg-sky-950/20 border border-sky-500/30 flex flex-col gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              Processos em andamento agora ({activeTmrTimers.length})
            </span>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
              {activeTmrTimers.map((st, idx) => (
                <div
                  key={`${st.operador}_${idx}`}
                  className="flex items-center justify-between text-xs bg-[#0b1017] px-3 py-2 rounded-lg border border-[#1f2937]"
                >
                  <div className="flex items-center gap-2 truncate">
                    <span
                      className={`text-[10px] font-bold uppercase ${
                        st.tipoProcesso === 'Descarregamento' ? 'text-sky-400' : 'text-amber-400'
                      }`}
                    >
                      {st.tipoProcesso}
                    </span>
                    <span className="text-slate-500">·</span>
                    <span className="font-bold text-white truncate">{st.operador}</span>
                    {st.carreta && <span className="font-mono text-amber-300">({st.carreta})</span>}
                  </div>
                  <span
                    className={`font-mono tabular-nums font-black shrink-0 ml-2 ${
                      st.status === 'paused' ? 'text-amber-400' : 'text-emerald-400'
                    }`}
                  >
                    {st.status === 'paused' ? '⏸ ' : ''}
                    {formatSecondsToClock(getCurrentTmrElapsedSeconds(st, nowMs))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {carretaDescarregamentoSummaries.map(item => (
            <div
              key={`carreta_desc_${item.carreta}`}
              className={`p-4 rounded-xl border flex flex-col justify-between gap-3 ${
                item.activeProcess
                  ? 'bg-sky-950/20 border-sky-500/45'
                  : item.hasBothProcesses
                  ? item.tmrWithinMeta
                    ? 'bg-[#0d1218] border-emerald-500/35'
                    : 'bg-[#0d1218] border-rose-500/40'
                  : 'bg-[#0d1218] border-[#1f2937]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Truck className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="font-mono font-black text-sm text-white tracking-wider truncate">
                    {item.carreta}
                  </span>
                </div>

                {item.activeProcess ? (
                  <span className="inline-flex items-center gap-1.5 text-sky-300 text-[10px] font-bold uppercase shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-ping" />
                    {item.activeProcess.tipoProcesso === 'Descarregamento' ? 'Descarregando' : 'Carregando'}
                  </span>
                ) : item.hasBothProcesses ? (
                  <span
                    className={`text-[10px] font-bold uppercase shrink-0 ${
                      item.tmrWithinMeta ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {item.tmrWithinMeta ? '✓ Ciclo na Meta' : '⚠ Ciclo Acima'}
                  </span>
                ) : item.descarregamentoCount > 0 ? (
                  <span className="text-amber-300 text-[10px] font-bold uppercase shrink-0">
                    Descarregada
                  </span>
                ) : item.carregamentoCount > 0 ? (
                  <span className="text-amber-300 text-[10px] font-bold uppercase shrink-0">
                    Carregada
                  </span>
                ) : (
                  <span className="text-slate-500 text-[10px] font-semibold uppercase shrink-0">
                    Aguardando
                  </span>
                )}
              </div>

              <div className="text-[11px] flex flex-col gap-1 border-y border-[#1f2937] py-2">
                {item.activeProcess && (
                  <div className="pb-1.5 mb-1 border-b border-[#1f2937]">
                    <div className="flex items-center justify-between gap-2 text-sky-300 font-bold">
                      <span>
                        Em {item.activeProcess.tipoProcesso === 'Descarregamento' ? 'descarregamento' : 'carregamento'} agora
                      </span>
                      <span className="font-mono tabular-nums font-black">
                        {formatSecondsToClock(getCurrentTmrElapsedSeconds(item.activeProcess, nowMs))}
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-400 truncate block">
                      Início às {item.activeProcess.sessionStartTimeStr} · {item.activeProcess.operador}
                    </span>
                  </div>
                )}

                {item.lastDescarregamento ? (
                  <span className="text-[11px] text-sky-300 truncate">
                    <strong>Desc.:</strong> {item.lastDescarregamento.dataBR} {item.lastDescarregamento.endTimeStr} ·{' '}
                    <strong className="font-mono text-white">{item.lastDescarregamento.duracaoFormattedHHMM}</strong> (
                    {item.lastDescarregamento.duracaoMin}m) ·{' '}
                    {normalizeCollaboratorName(item.lastDescarregamento.operador) || item.lastDescarregamento.operador}
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-500">Desc.: Sem registro no período.</span>
                )}

                {item.lastCarregamento ? (
                  <span className="text-[11px] text-amber-300 truncate">
                    <strong>Carreg.:</strong> {item.lastCarregamento.dataBR} {item.lastCarregamento.endTimeStr} ·{' '}
                    <strong className="font-mono text-white">{item.lastCarregamento.duracaoFormattedHHMM}</strong> (
                    {item.lastCarregamento.duracaoMin}m) ·{' '}
                    {normalizeCollaboratorName(item.lastCarregamento.operador) || item.lastCarregamento.operador}
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-500">Carreg.: Sem registro no período.</span>
                )}
              </div>

              <div className="grid grid-cols-3 divide-x divide-[#1f2937] text-center font-mono tabular-nums">
                <div className="pr-1">
                  <span className="text-[9px] font-sans text-slate-400 font-semibold uppercase block">
                    Desc. ({item.descarregamentoCount}x)
                  </span>
                  <span className="font-black text-sky-400 text-xs block mt-0.5">
                    {item.descarregamentoCount > 0 ? item.descarregamentoAvgFormattedHHMM : '--:--'}
                  </span>
                  <span className="text-[9px] text-slate-500">
                    tot {formatSecondsToHourMin(item.descarregamentoTotalNetSeconds)}
                  </span>
                </div>
                <div className="px-1">
                  <span className="text-[9px] font-sans text-slate-400 font-semibold uppercase block">
                    Carreg. ({item.carregamentoCount}x)
                  </span>
                  <span className="font-black text-amber-400 text-xs block mt-0.5">
                    {item.carregamentoCount > 0 ? item.carregamentoAvgFormattedHHMM : '--:--'}
                  </span>
                  <span className="text-[9px] text-slate-500">
                    tot {formatSecondsToHourMin(item.carregamentoTotalNetSeconds)}
                  </span>
                </div>
                <div className="pl-1">
                  <span className="text-[9px] font-sans text-slate-200 font-bold uppercase block">TMR (Desc+Car)</span>
                  <span
                    className={`font-black text-xs block mt-0.5 ${
                      item.totalProcessosCount === 0
                        ? 'text-slate-500'
                        : item.tmrWithinMeta
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                    }`}
                  >
                    {item.totalProcessosCount > 0 ? item.tmrCicloFormattedHHMM : '--:--'}
                  </span>
                  <span className="text-[9px] text-slate-500">tot {item.tmrTotalFormattedHHMM}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 5. COMPARATIVO GERAL POR PROCESSO + MANUAL DE INSTRUÇÃO */}
      <div className="p-5 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col gap-4">
        <div className="flex items-center justify-between border-b border-[#1f2937] pb-3">
          <div>
            <h2 className="font-sans font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-amber-400 shrink-0" />
              Comparativo Geral por Fluxo de Atendimento (Meta x Real)
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Carreta (Geral), Carregamento, Descarregamento, Recarga e Terceiros
            </p>
          </div>
        </div>

        <div className="h-60 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={comparativoData} margin={{ top: 18, right: 24, left: 8, bottom: 5 }}>
              <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="tipo" stroke="#94a3b8" fontSize={11} fontWeight="bold" tickLine={false} />
              <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} axisLine={false} unit="m" />
              <Tooltip
                content={
                  <ChartTooltipExplainer
                    title="Tempo Médio x Meta TMR"
                    concept="Tempo transcorrido estritamente entre o Iniciar e o Concluir (descontando pausas)."
                    formula="Média TMR = Soma das Durações Líquidas ÷ Operações Concluídas"
                    unit=" min"
                  />
                }
                cursor={{ fill: 'rgba(255,255,255,0.03)' }}
              />
              <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
              <Bar dataKey="Real" name="Tempo Real (min)" radius={[4, 4, 0, 0]} maxBarSize={42}>
                {comparativoData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={entry.fill} />
                ))}
              </Bar>
              <Bar dataKey="Meta" name="Meta Limite (min)" fill="#475569" radius={[4, 4, 0, 0]} maxBarSize={42} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 6. HISTÓRICO DE OPERAÇÕES TMR */}
      <div className="p-5 bg-[#11151c] border border-[#1f2937] rounded-2xl flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-[#1f2937] pb-3">
          <div>
            <h2 className="font-sans font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-amber-400 shrink-0" />
              Histórico de Operações TMR (Registros em Tempo Real)
            </h2>
            <p className="text-[11px] font-mono tabular-nums text-slate-400 mt-0.5">
              Exibindo {filteredHistoryRows.length} de {recentTmrRows.length} registros · {totalCompletedOps} finalizados no período
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={historySearch}
                onChange={e => setHistorySearch(e.target.value)}
                placeholder="Buscar placa, operador..."
                className="pl-8 pr-3 py-1.5 bg-[#0d1218] border border-[#1f2937] rounded-lg text-xs text-white placeholder-slate-500 outline-none focus:border-amber-500 w-44"
              />
            </div>

            <select
              value={historyPlateFilter}
              onChange={e => setHistoryPlateFilter(e.target.value)}
              className="bg-[#0d1218] border border-[#1f2937] rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-amber-500"
            >
              <option value="TODAS">Todas as placas</option>
              {knownCarretaPlates.map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>

            <select
              value={historyProcessFilter}
              onChange={e => setHistoryProcessFilter(e.target.value)}
              className="bg-[#0d1218] border border-[#1f2937] rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-amber-500"
            >
              <option value="TODOS">Todos os processos</option>
              <option value="Descarregamento">Descarregamento</option>
              <option value="Carregamento">Carregamento</option>
              <option value="Recarga">Recarga</option>
              <option value="Terceiros">Terceiros</option>
            </select>

            <button
              type="button"
              onClick={handleExportTmrCsv}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" /> Exportar CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#1f2937] text-slate-400 text-[10px] uppercase font-bold tracking-wider sticky top-0 bg-[#11151c]">
                <th className="py-2.5 px-3">Tipo</th>
                <th className="py-2.5 px-3">Identificação / Placa</th>
                <th className="py-2.5 px-3">Origem / Detalhe</th>
                <th className="py-2.5 px-3">Operador Executor</th>
                <th className="py-2.5 px-3">Início</th>
                <th className="py-2.5 px-3">Término</th>
                <th className="py-2.5 px-3 text-right">Duração</th>
                <th className="py-2.5 px-3 text-right">Meta Limite</th>
                <th className="py-2.5 px-3 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1a2230]">
              {filteredHistoryRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-xs text-slate-400">
                    Nenhuma operação TMR finalizada registrada para este filtro.
                  </td>
                </tr>
              ) : (
                filteredHistoryRows.map(row => (
                  <tr key={row.key} className="hover:bg-[#151b23]/60">
                    <td className="py-2.5 px-3">
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase border ${row.badgeClass}`}>
                        {row.tipoLabel}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono font-black text-amber-300">{row.placa}</td>
                    <td className="py-2.5 px-3 font-medium text-slate-300">{row.detalhe}</td>
                    <td className="py-2.5 px-3 text-white font-semibold">{row.operador}</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400 text-[11px]">{row.inicioStr}</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400 text-[11px]">{row.fimStr}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold">
                      <span className={row.belowMin ? 'text-rose-400' : 'text-white'}>{row.duracaoLabel}</span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400 text-[11px]">
                      {row.metaLabel}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {row.belowMin ? (
                        <span className="text-[10px] font-bold uppercase text-rose-400">
                          ⚠ Alerta &lt; {TMR_MIN_PROCESS_MINUTES}m
                        </span>
                      ) : (
                        <span
                          className={`text-[10px] font-bold uppercase ${
                            row.compliant ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {row.compliant ? '✓ No Prazo' : '✕ Acima da Meta'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MANUAL DE INSTRUÇÃO CARD */}
      <ManualInstrucaoCard
        title="Manual de Instrução & Parâmetros de Meta — TMR (Tempo Médio de Revenda)"
        metrics={tmrMetricsDef}
        userRole={user.papel || user.cargo}
        isManager={
          user.papel === 'admin' ||
          user.papel === 'supervisor' ||
          user.cargo?.toLowerCase().includes('gerente') ||
          user.cargo?.toLowerCase().includes('supervisor') ||
          true
        }
      />

      {/* SOP BANNER VIEWER */}
      {showPopModal && <SopBannerViewer operation="empilhador" operationName="TMR (Tempo Médio de Revenda)" />}

      {/* DEDICATED ACTION MODAL */}
      <IndicatorActionModal
        isOpen={isActionModalOpen}
        onClose={() => setIsActionModalOpen(false)}
        indicatorTitle="Operadores, Ressuprimento & TMR"
        indicatorSubtitle="Visualizando e gerenciando apenas os planos de ação e contramedidas 5W2H direcionados a Ressuprimento, Reabastecimento, EFC/EFD e TMR."
        indicatorBadge="TMR & OPERADORES"
        allowedProcessos={[
          'Ressuprimento',
          'Reabastecimento',
          'EFC',
          'EFD',
          'TMR',
          'Produtividade Operador',
          'Empilhador',
          'Conferente',
          'Ajudante'
        ]}
        defaultProcesso="TMR"
        defaultIndicador="Tempo Médio de Revenda e Produtividade de Ressuprimento"
        defaultMeta={`≤ 50 min (Recargas) / ≤ ${TMR_CARRETA_META_LABEL} (${TMR_CARRETA_META_MINUTES} min Carretas)`}
        user={user}
      />

      {/* MODAL DE IMPORTAÇÃO JSON DE HISTÓRICO TMR CONCLUÍDOS */}
      <ImportTmrJsonModal
        isOpen={showImportModal}
        onClose={() => setShowImportModal(false)}
        empresaId={empresaId}
        onSuccess={() => {
          setTmrDemands(getStoredTmrDemands(empresaId));
        }}
        theme={theme}
      />

      <UnifiedRecordsModal
        isOpen={showUnifiedModal}
        onClose={() => setShowUnifiedModal(false)}
        empresaId={empresaId}
        initialTab="tmr"
      />
    </div>
  );
}

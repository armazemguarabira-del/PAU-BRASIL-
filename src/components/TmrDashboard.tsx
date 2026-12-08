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
  TMR_CARRETA_META_LABEL,
  TMR_CARRETA_META_MINUTES,
  TMR_PRODUCTION_UPDATED_EVENT,
  TmrProductionSession,
  fetchTmrProductionSessionsSynced,
  formatMinutesToHourMin,
  formatSecondsToClock,
  formatSecondsToHourMin,
  getCurrentTmrElapsedSeconds,
  getLocalDateISO,
  loadAllActiveTmrTimersForCompany,
  loadTmrCarretaPlates,
  loadTmrProductionSessionsLocal,
  summarizeTmrByCarreta
} from '../utils/tmrProductionTimer';
import { 
  Clock, 
  Truck, 
  RefreshCw, 
  CheckCircle2, 
  AlertTriangle, 
  Layers, 
  TrendingUp, 
  UserCheck,
  ArrowLeft,
  Calendar,
  Award,
  BarChart3,
  FileText,
  FileCode,
  Filter,
  Users,
  Trophy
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
  ReferenceLine 
} from 'recharts';

interface TmrDashboardProps {
  user: Usuario;
  empresa: Empresa | null;
  theme?: 'light' | 'dark';
  onBack?: () => void;
}

export default function TmrDashboard({ user, empresa, theme = 'dark', onBack }: TmrDashboardProps) {
  const empresaId = empresa?.id || 'demo';
  const { targets } = useSystemTargets();

  const [tmrDemands, setTmrDemands] = useState<TmrDemand[]>(() => getStoredTmrDemands(empresaId));
  const [efcVehicles, setEfcVehicles] = useState<EfcEfdVehicle[]>(() => getStoredEfcVehicles(empresaId));
  const [tmrSessions, setTmrSessions] = useState<TmrProductionSession[]>(() => loadTmrProductionSessionsLocal(empresaId));
  const [activeTmrTimers, setActiveTmrTimers] = useState<ActiveTmrTimerState[]>(() => loadAllActiveTmrTimersForCompany(empresaId));
  const [knownCarretaPlates, setKnownCarretaPlates] = useState<string[]>(() => loadTmrCarretaPlates(empresaId));
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [showPopModal, setShowPopModal] = useState(false);
  const [isActionModalOpen, setIsActionModalOpen] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [dateFilter, setDateFilter] = useState<'hoje' | '7dias' | 'mes' | 'todos'>('todos');

  useEffect(() => {
    const handleTmrUpdate = () => setTmrDemands(getStoredTmrDemands(empresaId));
    const handleEfcUpdate = () => setEfcVehicles(getStoredEfcVehicles(empresaId));
    const handleTmrProdUpdate = () => {
      setTmrSessions(loadTmrProductionSessionsLocal(empresaId));
      setActiveTmrTimers(loadAllActiveTmrTimersForCompany(empresaId));
      setKnownCarretaPlates(loadTmrCarretaPlates(empresaId));
    };

    setKnownCarretaPlates(loadTmrCarretaPlates(empresaId));
    fetchTmrProductionSessionsSynced(empresaId).then(synced => {
      setTmrSessions(synced);
    });
    fetchTmrDemandsSynced(empresaId).then(synced => {
      setTmrDemands(synced);
    });

    window.addEventListener('tmr_demands_updated', handleTmrUpdate);
    window.addEventListener('tmr_history_imported', handleTmrUpdate);
    window.addEventListener('efc_vehicles_updated', handleEfcUpdate);
    window.addEventListener(TMR_PRODUCTION_UPDATED_EVENT, handleTmrProdUpdate);
    window.addEventListener('storage', handleTmrProdUpdate);
    window.addEventListener('storage', handleTmrUpdate);

    return () => {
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

  // Target Metas in Minutes with Editable States (Carreta official meta updated to 105 min = 01:45)
  const [metaCarretaMin, setMetaCarretaMin] = useState<number>(() => {
    const migrated = localStorage.getItem(`meta_tmr_carreta_v2_${empresaId}`) === 'true';
    const saved = localStorage.getItem(`meta_tmr_carreta_${empresaId}`);
    if (!migrated && (!saved || Number(saved) === 150)) {
      localStorage.setItem(`meta_tmr_carreta_${empresaId}`, String(TMR_CARRETA_META_MINUTES));
      localStorage.setItem(`meta_tmr_carreta_v2_${empresaId}`, 'true');
      return TMR_CARRETA_META_MINUTES;
    }
    return saved ? Number(saved) : (targets.tmr_carreta ?? TMR_CARRETA_META_MINUTES);
  });
  const [metaRecargaMin, setMetaRecargaMin] = useState<number>(() => {
    const saved = localStorage.getItem(`meta_tmr_recarga_${empresaId}`);
    return saved ? Number(saved) : (targets.tmr_recarga ?? 50);
  });
  const [metaTerceirosMin, setMetaTerceirosMin] = useState<number>(() => {
    const saved = localStorage.getItem(`meta_tmr_terceiros_${empresaId}`);
    return saved ? Number(saved) : (targets.tmr_terceiros ?? 50);
  });

  useEffect(() => {
    firestoreDb.getById<{ metaCarreta?: number; metaRecarga?: number; metaTerceiros?: number }>('tmr_metas_config', `tmr_metas_${empresaId}`, empresaId).then(doc => {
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
    }).catch(() => {});
  }, [empresaId]);

  const updateMetaCarreta = (val: number) => {
    setMetaCarretaMin(val);
    localStorage.setItem(`meta_tmr_carreta_${empresaId}`, String(val));
    localStorage.setItem(`meta_tmr_carreta_v2_${empresaId}`, 'true');
    firestoreDb.create('tmr_metas_config', { id: `tmr_metas_${empresaId}`, metaCarreta: val, metaRecarga: metaRecargaMin, metaTerceiros: metaTerceirosMin }, empresaId, `tmr_metas_${empresaId}`).catch(() => {});
  };
  const updateMetaRecarga = (val: number) => {
    setMetaRecargaMin(val);
    localStorage.setItem(`meta_tmr_recarga_${empresaId}`, String(val));
    firestoreDb.create('tmr_metas_config', { id: `tmr_metas_${empresaId}`, metaCarreta: metaCarretaMin, metaRecarga: val, metaTerceiros: metaTerceirosMin }, empresaId, `tmr_metas_${empresaId}`).catch(() => {});
  };
  const updateMetaTerceiros = (val: number) => {
    setMetaTerceirosMin(val);
    localStorage.setItem(`meta_tmr_terceiros_${empresaId}`, String(val));
    firestoreDb.create('tmr_metas_config', { id: `tmr_metas_${empresaId}`, metaCarreta: metaCarretaMin, metaRecarga: metaRecargaMin, metaTerceiros: val }, empresaId, `tmr_metas_${empresaId}`).catch(() => {});
  };

  const META_CARRETA_MIN = metaCarretaMin;
  const META_RECARGA_MIN = metaRecargaMin;
  const META_TERCEIROS_MIN = metaTerceirosMin;

  // Filter demands by date if applicable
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

  // Filter TMR Produtividade Operadores sessions (Carregamento / Descarregamento)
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

  const carregamentoSessions = useMemo(
    () => filteredTmrSessions.filter(s => s.tipoProcesso !== 'Descarregamento'),
    [filteredTmrSessions]
  );

  const descarregamentoSessions = useMemo(
    () => filteredTmrSessions.filter(s => s.tipoProcesso === 'Descarregamento'),
    [filteredTmrSessions]
  );

  const carregamentoAvgSec = useMemo(() => {
    if (carregamentoSessions.length === 0) return 0;
    const totalSec = carregamentoSessions.reduce((acc, s) => acc + (s.netSeconds || (s.duracaoMin || 0) * 60), 0);
    return Math.round(totalSec / carregamentoSessions.length);
  }, [carregamentoSessions]);

  const descarregamentoAvgSec = useMemo(() => {
    if (descarregamentoSessions.length === 0) return 0;
    const totalSec = descarregamentoSessions.reduce((acc, s) => acc + (s.netSeconds || (s.duracaoMin || 0) * 60), 0);
    return Math.round(totalSec / descarregamentoSessions.length);
  }, [descarregamentoSessions]);

  const carregamentoCompliantCount = useMemo(
    () => carregamentoSessions.filter(s => (s.duracaoMin || 0) <= META_CARRETA_MIN).length,
    [carregamentoSessions, META_CARRETA_MIN]
  );

  const descarregamentoCompliantCount = useMemo(
    () => descarregamentoSessions.filter(s => (s.duracaoMin || 0) <= META_CARRETA_MIN).length,
    [descarregamentoSessions, META_CARRETA_MIN]
  );

  const coveredDemandIds = useMemo(
    () => new Set(tmrSessions.map(s => s.demandId).filter((id): id is string => Boolean(id))),
    [tmrSessions]
  );

  // 1. CARRETAS TMR (demandas delegadas não duplicadas + sessões de Carregamento/Descarregamento do timer)
  const finishedCarretas = useMemo(() => {
    return filteredDemands.filter(t => 
      t.status === 'done' && 
      !coveredDemandIds.has(t.id) &&
      t.duracaoMin && 
      t.tipoDemanda !== 'Recarga' &&
      t.tipoDemanda !== 'Terceiros' && 
      !t.carreta?.toLowerCase().includes('terceiro') &&
      !t.tipoCarga?.toLowerCase().includes('recarga')
    );
  }, [filteredDemands, coveredDemandIds]);

  const totalCarretasCount = finishedCarretas.length + filteredTmrSessions.length;
  const totalCarretasTime =
    finishedCarretas.reduce((acc, t) => acc + (t.duracaoMin || 0), 0) +
    filteredTmrSessions.reduce((acc, s) => acc + (s.duracaoMin || 0), 0);
  const avgCarretaTimeMin = totalCarretasCount > 0 ? Math.round(totalCarretasTime / totalCarretasCount) : 0;
  const compliantCarretasCount =
    finishedCarretas.filter(t => (t.duracaoMin || 0) <= META_CARRETA_MIN).length +
    filteredTmrSessions.filter(s => (s.duracaoMin || 0) <= META_CARRETA_MIN).length;
  const pctCarretasAdherence = totalCarretasCount > 0 ? Math.round((compliantCarretasCount / totalCarretasCount) * 100) : 100;

  const carretaDescarregamentoSummaries = useMemo(() => {
    const fallbackDemandSessions: TmrProductionSession[] = finishedCarretas
      .filter(t => Boolean(t.carreta))
      .map(t => {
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
          carreta: t.carreta,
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

    return summarizeTmrByCarreta(
      [...filteredTmrSessions, ...fallbackDemandSessions],
      activeTmrTimers,
      knownCarretaPlates,
      META_CARRETA_MIN
    );
  }, [filteredTmrSessions, finishedCarretas, activeTmrTimers, knownCarretaPlates, META_CARRETA_MIN, empresaId]);

  const unloadedCarretasCount = useMemo(
    () => carretaDescarregamentoSummaries.filter(c => c.descarregamentoCount > 0).length,
    [carretaDescarregamentoSummaries]
  );

  // 2. RECARGAS TMR (from vehicles or tmrDemands)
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
  const totalRecargasTime = finishedRecargasFromDemands.reduce((a, t) => a + (t.duracaoMin || 0), 0) + recargaVehicles.reduce((a, v) => a + (v.duracaoCarregamentoMin || 0), 0);
  const avgRecargaTimeMin = totalRecargasCount > 0 ? Math.round(totalRecargasTime / totalRecargasCount) : 0;
  const compliantRecargasCount = finishedRecargasFromDemands.filter(t => (t.duracaoMin || 0) <= META_RECARGA_MIN).length + recargaVehicles.filter(v => (v.duracaoCarregamentoMin || 0) <= META_RECARGA_MIN).length;
  const pctRecargasAdherence = totalRecargasCount > 0 ? Math.round((compliantRecargasCount / totalRecargasCount) * 100) : 100;

  // 3. TERCEIROS TMR
  const finishedTerceiros = useMemo(() => {
    return filteredDemands.filter(t => 
      t.status === 'done' && 
      !coveredDemandIds.has(t.id) &&
      t.duracaoMin && 
      (t.tipoDemanda === 'Terceiros' || t.carreta?.toLowerCase().includes('terceiro'))
    );
  }, [filteredDemands, coveredDemandIds]);

  const totalTerceirosTime = finishedTerceiros.reduce((acc, t) => acc + (t.duracaoMin || 0), 0);
  const avgTerceirosTimeMin = finishedTerceiros.length > 0 ? Math.round(totalTerceirosTime / finishedTerceiros.length) : 0;
  const compliantTerceirosCount = finishedTerceiros.filter(t => (t.duracaoMin || 0) <= META_TERCEIROS_MIN).length;
  const pctTerceirosAdherence = finishedTerceiros.length > 0 ? Math.round((compliantTerceirosCount / finishedTerceiros.length) * 100) : 100;

  // OVERALL TMR ADHERENCE
  const totalCompletedOps = totalCarretasCount + totalRecargasCount + finishedTerceiros.length;
  const totalCompliantOps = compliantCarretasCount + compliantRecargasCount + compliantTerceirosCount;
  const overallTmrAdherence = totalCompletedOps > 0 ? Math.round((totalCompliantOps / totalCompletedOps) * 100) : 100;

  // COMPARATIVO META X REAL DATA
  const carregAvgMin = carregamentoSessions.length > 0 ? Math.round(carregamentoAvgSec / 60) : 0;
  const descarregAvgMin = descarregamentoSessions.length > 0 ? Math.round(descarregamentoAvgSec / 60) : 0;

  const comparativoData = [
    {
      tipo: 'Carreta (Geral)',
      Real: avgCarretaTimeMin,
      Meta: META_CARRETA_MIN,
      adherence: pctCarretasAdherence,
      status: avgCarretaTimeMin <= META_CARRETA_MIN ? 'Conforme' : 'Fora da Meta',
      fill: avgCarretaTimeMin <= META_CARRETA_MIN ? '#10b981' : '#f43f5e'
    },
    ...(carregamentoSessions.length > 0
      ? [{
          tipo: 'Carregamento',
          Real: carregAvgMin,
          Meta: META_CARRETA_MIN,
          adherence: Math.round((carregamentoCompliantCount / carregamentoSessions.length) * 100),
          status: carregAvgMin <= META_CARRETA_MIN ? 'Conforme' : 'Fora da Meta',
          fill: carregAvgMin <= META_CARRETA_MIN ? '#10b981' : '#f43f5e'
        }]
      : []),
    ...(descarregamentoSessions.length > 0
      ? [{
          tipo: 'Descarregamento',
          Real: descarregAvgMin,
          Meta: META_CARRETA_MIN,
          adherence: Math.round((descarregamentoCompliantCount / descarregamentoSessions.length) * 100),
          status: descarregAvgMin <= META_CARRETA_MIN ? 'Conforme' : 'Fora da Meta',
          fill: descarregAvgMin <= META_CARRETA_MIN ? '#10b981' : '#f43f5e'
        }]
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
  ];

  // PERFORMANCE BY EMPILHADOR (NORMALIZED COLLABORATOR KEY)
  const operatorStats: Record<
    string,
    {
      carretas: number;
      carregamentos: number;
      descarregamentos: number;
      recargas: number;
      terceiros: number;
      totalTime: number;
      totalOps: number;
      compliantOps: number;
    }
  > = {};

  const registerOp = (
    opName: string,
    timeMin: number,
    targetMin: number,
    isCarreta: boolean,
    isRecarga: boolean,
    isTerceiro: boolean,
    processo?: string
  ) => {
    const cleanOp = normalizeCollaboratorName(opName) || 'A DEFINIR';
    if (!operatorStats[cleanOp]) {
      operatorStats[cleanOp] = {
        carretas: 0,
        carregamentos: 0,
        descarregamentos: 0,
        recargas: 0,
        terceiros: 0,
        totalTime: 0,
        totalOps: 0,
        compliantOps: 0
      };
    }
    if (isCarreta) {
      operatorStats[cleanOp].carretas += 1;
      if ((processo || '').toLowerCase().includes('descar')) {
        operatorStats[cleanOp].descarregamentos += 1;
      } else {
        operatorStats[cleanOp].carregamentos += 1;
      }
    }
    if (isRecarga) operatorStats[cleanOp].recargas += 1;
    if (isTerceiro) operatorStats[cleanOp].terceiros += 1;
    operatorStats[cleanOp].totalOps += 1;
    operatorStats[cleanOp].totalTime += timeMin;
    if (timeMin <= targetMin) {
      operatorStats[cleanOp].compliantOps += 1;
    }
  };

  finishedCarretas.forEach(t => {
    registerOp(
      t.operadorExecutor || t.operadorDesignado || '',
      t.duracaoMin || 0,
      META_CARRETA_MIN,
      true,
      false,
      false,
      (t as any).tipoProcesso
    );
  });

  filteredTmrSessions.forEach(s => {
    registerOp(s.operador || '', s.duracaoMin || 0, META_CARRETA_MIN, true, false, false, s.tipoProcesso);
  });

  finishedRecargasFromDemands.forEach(t => {
    registerOp(t.operadorExecutor || t.operadorDesignado || '', t.duracaoMin || 0, META_RECARGA_MIN, false, true, false);
  });

  recargaVehicles.forEach(v => {
    registerOp(v.operadorExecutorCarregamento || '', v.duracaoCarregamentoMin || 0, META_RECARGA_MIN, false, true, false);
  });

  finishedTerceiros.forEach(t => {
    registerOp(t.operadorExecutor || t.operadorDesignado || '', t.duracaoMin || 0, META_TERCEIROS_MIN, false, false, true);
  });

  const sortedOperators = Object.entries(operatorStats).sort((a, b) => b[1].totalOps - a[1].totalOps);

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
      sortMs: number;
    };

    const rows: Row[] = [];

    filteredTmrSessions.forEach(s => {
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
        placa: s.carreta,
        detalhe: pausedSec > 0 ? `Timer Operador · Pausa desc.: ${formatSecondsToClock(pausedSec)}` : 'Timer Produtividade Operador',
        operador: normalizeCollaboratorName(s.operador) || s.operador,
        inicioStr: dataBr ? `${dataBr} ${s.startTimeStr}` : s.startTimeStr,
        fimStr: dataBr ? `${dataBr} ${s.endTimeStr}` : s.endTimeStr,
        duracaoLabel: `${formatSecondsToHourMin(s.netSeconds)} (${s.duracaoMin}m)`,
        metaLabel: `${formatMinutesToHourMin(META_CARRETA_MIN)} (${META_CARRETA_MIN}m)`,
        compliant,
        sortMs: s.endMs || s.startMs || 0
      });
    });

    filteredDemands
      .filter(t => t.status === 'done' && !coveredDemandIds.has(t.id))
      .forEach(t => {
        const isRecarga = t.tipoDemanda === 'Recarga' || t.tipoCarga?.toLowerCase().includes('recarga');
        const isTerceiro = t.tipoDemanda === 'Terceiros' || t.carreta?.toLowerCase().includes('terceiro');
        const targetMin = isRecarga ? META_RECARGA_MIN : isTerceiro ? META_TERCEIROS_MIN : META_CARRETA_MIN;
        const duration = t.duracaoMin || 0;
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
          operador: normalizeCollaboratorName(t.operadorExecutor || t.operadorDesignado) || t.operadorExecutor || 'Empilhador',
          inicioStr: t.iniciadoEm ? new Date(t.iniciadoEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—',
          fimStr: t.finalizadoEm ? new Date(t.finalizadoEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—',
          duracaoLabel: `${formatMinutesToHourMin(duration)} (${duration}m)`,
          metaLabel: isRecarga || isTerceiro ? `${targetMin}m` : `${formatMinutesToHourMin(targetMin)} (${targetMin}m)`,
          compliant,
          sortMs
        });
      });

    recargaVehicles.forEach(v => {
      const duration = v.duracaoCarregamentoMin || 0;
      const compliant = duration <= META_RECARGA_MIN;
      const vAny = v as any;
      const sortMs = new Date(vAny.timestampFimCarregamento || vAny.timestampInicioCarregamento || vAny.criadoEm || 0).getTime() || 0;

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
        sortMs
      });
    });

    return rows.sort((a, b) => b.sortMs - a.sortMs);
  }, [filteredTmrSessions, filteredDemands, coveredDemandIds, recargaVehicles, META_CARRETA_MIN, META_RECARGA_MIN, META_TERCEIROS_MIN]);

  const tmrMetricsDef: MetricDefinition[] = [
    {
      key: 'tmr_carreta',
      label: 'TMR Carreta (Carregamento & Descarregamento)',
      unit: 'min (01:45)',
      comoCalcular: `Tempo líquido transcorrido entre Iniciar Processo e Finalizar Processo registrado pelo operador (descontando pausas). Meta média oficial por carreta: ≤ ${formatMinutesToHourMin(META_CARRETA_MIN)} (${META_CARRETA_MIN} min).`,
      observacao: 'Identifica separadamente o tempo de Carregamento e Descarregamento das carretas e exclui períodos de pausa.'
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

  return (
    <div className="flex flex-col gap-6 p-4 md:p-6 bg-[#07090d] text-white min-h-screen">
      {/* HEADER */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 border-b border-[#222d3a] pb-4">
        <div className="flex items-center gap-3">
          {onBack && (
            <button 
              onClick={onBack}
              className="p-2 rounded-xl bg-[#151b23] border border-[#222d3a] hover:border-amber-400 text-slate-300 transition-all cursor-pointer"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-black uppercase tracking-widest text-amber-400 bg-amber-500/10 px-2.5 py-0.5 rounded border border-amber-500/20">
                MÉTRICAS DE TEMPO MÉDIO DE REVENDA
              </span>
              <span className="text-[9px] bg-blue-500/10 text-blue-400 border border-blue-500/20 px-2 py-0.5 rounded font-mono">
                DPO Ambev Padronizado
              </span>
            </div>
            <h1 className="text-xl md:text-2xl font-black text-white mt-1 flex items-center gap-2">
              📊 DASHBOARD TMR — TEMPO MÉDIO DE REVENDA & RECARGAS
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          {/* POP BUTTON */}
          <button
            onClick={() => setShowPopModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600/20 text-blue-300 border border-blue-500/30 hover:bg-blue-600/30 rounded-xl text-xs font-bold transition-all cursor-pointer"
          >
            <FileText className="w-4 h-4 text-blue-400" /> POP TMR
          </button>

          {/* BOTAO IMPORTAR JSON TMR */}
          <button
            onClick={() => setShowImportModal(true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white rounded-xl text-xs font-black transition-all cursor-pointer shadow-md uppercase tracking-wider"
            title="Importar arquivo JSON para alimentar o histórico de TMRs Concluídos"
          >
            <FileCode className="w-4 h-4" /> Importar JSON
          </button>

          <button
            onClick={() => setIsActionModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-xl text-xs font-black transition-all cursor-pointer border border-blue-400/30 shadow-xs uppercase tracking-wider"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-300" /> Plano de Ações (Operadores)
          </button>

          {/* DATE FILTER */}
          <div className="flex items-center gap-1 bg-[#151b23] p-1 rounded-xl border border-[#222d3a]">
            <Filter className="w-3.5 h-3.5 text-amber-400 ml-1.5" />
            <button
              onClick={() => setDateFilter('todos')}
              className={`px-2.5 py-1 text-[10px] font-extrabold rounded-lg transition-all cursor-pointer ${
                dateFilter === 'todos' ? 'bg-amber-500 text-slate-950 shadow-xs' : 'text-slate-400 hover:text-white'
              }`}
            >
              Todos
            </button>
            <button
              onClick={() => setDateFilter('hoje')}
              className={`px-2.5 py-1 text-[10px] font-extrabold rounded-lg transition-all cursor-pointer ${
                dateFilter === 'hoje' ? 'bg-amber-500 text-slate-950 shadow-xs' : 'text-slate-400 hover:text-white'
              }`}
            >
              Hoje
            </button>
            <button
              onClick={() => setDateFilter('7dias')}
              className={`px-2.5 py-1 text-[10px] font-extrabold rounded-lg transition-all cursor-pointer ${
                dateFilter === '7dias' ? 'bg-amber-500 text-slate-950 shadow-xs' : 'text-slate-400 hover:text-white'
              }`}
            >
              7d
            </button>
            <button
              onClick={() => setDateFilter('mes')}
              className={`px-2.5 py-1 text-[10px] font-extrabold rounded-lg transition-all cursor-pointer ${
                dateFilter === 'mes' ? 'bg-amber-500 text-slate-950 shadow-xs' : 'text-slate-400 hover:text-white'
              }`}
            >
              Mês
            </button>
          </div>
        </div>
      </div>

      {/* FIXED TOP BLOCK FOR TMR METAS */}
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
            calculationText: 'Soma dos tempos líquidos (sem pausas) de carregamento/descarregamento ÷ Quantidade de carretas finalizadas'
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

      {/* MANUAL DE INSTRUÇÃO CARD */}
      <ManualInstrucaoCard
        title="Manual de Instrução & Parâmetros de Meta — TMR (Tempo Médio de Revenda)"
        metrics={tmrMetricsDef}
        userRole={user.papel || user.cargo}
        isManager={user.papel === 'admin' || user.papel === 'supervisor' || user.cargo?.toLowerCase().includes('gerente') || user.cargo?.toLowerCase().includes('supervisor') || true}
      />

      {/* METRIC CARDS GRID (CARRETA, RECARGA, TERCEIROS, GLOBAL) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* CARRETA TMR */}
        <div className="p-4 bg-[#11151c] border border-amber-500/30 rounded-2xl flex flex-col justify-between">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400">TMR CARRETA (MÉDIA)</span>
            <Truck className="w-4 h-4 text-amber-400" />
          </div>
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-3xl font-black text-white font-mono">
              {totalCarretasCount > 0 ? formatMinutesToHourMin(avgCarretaTimeMin) : '00:00'}
            </span>
            <span className="text-xs font-mono text-slate-400">({avgCarretaTimeMin} min)</span>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${
              totalCarretasCount === 0
                ? 'bg-slate-800 text-slate-300'
                : avgCarretaTimeMin <= META_CARRETA_MIN
                ? 'bg-emerald-500/10 text-emerald-400'
                : 'bg-red-500/10 text-red-400'
            }`}>
              Meta: ≤ {formatMinutesToHourMin(META_CARRETA_MIN)}
            </span>
          </div>
          <div className="mt-3 pt-2 border-t border-[#1c2530] flex justify-between text-[10px] text-slate-400">
            <span>Concluídas: <strong className="text-white">{totalCarretasCount}</strong></span>
            <span>Aderência: <strong className={pctCarretasAdherence >= 85 ? 'text-emerald-400' : 'text-rose-400'}>{pctCarretasAdherence}%</strong></span>
          </div>
        </div>

        {/* RECARGAS TMR */}
        <div className="p-4 bg-[#11151c] border border-purple-500/30 rounded-2xl flex flex-col justify-between">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-purple-400">TMR RECARGA</span>
            <RefreshCw className="w-4 h-4 text-purple-400" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-black text-white font-mono">{avgRecargaTimeMin} <span className="text-sm font-normal text-slate-400">min</span></span>
            <span className={`text-xs font-bold px-2 py-0.5 rounded ${avgRecargaTimeMin <= META_RECARGA_MIN ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400'}`}>
              Meta: ≤ {META_RECARGA_MIN} min
            </span>
          </div>
          <div className="mt-3 pt-2 border-t border-[#1c2530] flex justify-between text-[10px] text-slate-400">
            <span>Concluídas: <strong className="text-white">{totalRecargasCount}</strong></span>
            <span>Aderência: <strong className={pctRecargasAdherence >= 85 ? 'text-purple-400' : 'text-rose-400'}>{pctRecargasAdherence}%</strong></span>
          </div>
        </div>

        {/* TERCEIROS TMR */}
        <div className="p-4 bg-[#11151c] border border-blue-500/30 rounded-2xl flex flex-col justify-between">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-blue-400">TMR TERCEIROS</span>
            <Users className="w-4 h-4 text-blue-400" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-black text-white font-mono">{avgTerceirosTimeMin} <span className="text-sm font-normal text-slate-400">min</span></span>
            <span className={`text-xs font-bold px-2 py-0.5 rounded ${avgTerceirosTimeMin <= META_TERCEIROS_MIN ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400'}`}>
              Meta: ≤ {META_TERCEIROS_MIN} min
            </span>
          </div>
          <div className="mt-3 pt-2 border-t border-[#1c2530] flex justify-between text-[10px] text-slate-400">
            <span>Concluídas: <strong className="text-white">{finishedTerceiros.length}</strong></span>
            <span>Aderência: <strong className={pctTerceirosAdherence >= 85 ? 'text-blue-400' : 'text-rose-400'}>{pctTerceirosAdherence}%</strong></span>
          </div>
        </div>

        {/* OVERALL TMR ADHERENCE */}
        <div className="p-4 bg-[#11151c] border border-emerald-500/30 rounded-2xl flex flex-col justify-between">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">ADERÊNCIA GLOBAL TMR</span>
            <Award className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-black text-emerald-400 font-mono">{overallTmrAdherence}%</span>
            <span className="text-xs text-slate-400 font-bold">Meta: 100%</span>
          </div>
          <div className="mt-3 pt-2 border-t border-[#1c2530] flex justify-between text-[10px] text-slate-400">
            <span>No Prazo: <strong className="text-emerald-400">{totalCompliantOps}</strong></span>
            <span>Total Ops: <strong className="text-white">{totalCompletedOps}</strong></span>
          </div>
        </div>
      </div>

      {/* PRODUTIVIDADE OPERADORES — CARREGAMENTO VS DESCARREGAMENTO DE CARRETAS (META 01:45) */}
      <div className="p-5 bg-[#11151c] border border-purple-500/30 rounded-2xl flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#222d3a] pb-3">
          <div>
            <h3 className="font-sans font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-2">
              <Clock className="w-4 h-4 text-purple-400" />
              TMR PRODUTIVIDADE OPERADORES — CARREGAMENTO VS DESCARREGAMENTO DE CARRETAS
            </h3>
            <p className="text-[10px] text-slate-400">
              Tempos líquidos medidos pelo cronômetro dos operadores (pausas descontadas) · Meta por carreta: ≤ {formatMinutesToHourMin(META_CARRETA_MIN)} ({META_CARRETA_MIN} min)
            </p>
          </div>
          <span className="text-[10px] font-mono font-bold px-2.5 py-1 rounded-lg bg-purple-950/60 border border-purple-700/40 text-purple-300 self-start sm:self-auto">
            {filteredTmrSessions.length} processos finalizados · {activeTmrTimers.length} ativo(s) agora
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* CARREGAMENTO */}
          <div className="p-4 rounded-xl bg-[#151b23] border border-amber-500/30 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black uppercase tracking-wider text-amber-400">
                CARREGAMENTO DE CARRETAS
              </span>
              <span
                className={`text-[9px] font-black px-2 py-0.5 rounded uppercase ${
                  carregamentoSessions.length === 0
                    ? 'bg-slate-800 text-slate-400'
                    : carregAvgMin <= META_CARRETA_MIN
                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                    : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                }`}
              >
                {carregamentoSessions.length === 0
                  ? 'Sem registros'
                  : carregAvgMin <= META_CARRETA_MIN
                  ? `✓ Meta ≤ ${formatMinutesToHourMin(META_CARRETA_MIN)}`
                  : `⚠ Acima de ${formatMinutesToHourMin(META_CARRETA_MIN)}`}
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black font-mono text-white">
                {carregamentoSessions.length > 0 ? formatSecondsToHourMin(carregamentoAvgSec) : '00:00'}
              </span>
              <span className="text-xs font-mono text-slate-400">({carregAvgMin} min média)</span>
            </div>
            <div className="flex justify-between text-[10px] text-slate-400 pt-2 border-t border-[#222d3a]">
              <span>Carretas: <strong className="text-white">{carregamentoSessions.length}</strong></span>
              <span>
                Na meta:{' '}
                <strong className="text-emerald-400">
                  {carregamentoCompliantCount}/{carregamentoSessions.length}
                </strong>
              </span>
            </div>
          </div>

          {/* DESCARREGAMENTO */}
          <div className="p-4 rounded-xl bg-[#151b23] border border-sky-500/30 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black uppercase tracking-wider text-sky-400">
                DESCARREGAMENTO DE CARRETAS
              </span>
              <span
                className={`text-[9px] font-black px-2 py-0.5 rounded uppercase ${
                  descarregamentoSessions.length === 0
                    ? 'bg-slate-800 text-slate-400'
                    : descarregAvgMin <= META_CARRETA_MIN
                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                    : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                }`}
              >
                {descarregamentoSessions.length === 0
                  ? 'Sem registros'
                  : descarregAvgMin <= META_CARRETA_MIN
                  ? `✓ Meta ≤ ${formatMinutesToHourMin(META_CARRETA_MIN)}`
                  : `⚠ Acima de ${formatMinutesToHourMin(META_CARRETA_MIN)}`}
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black font-mono text-white">
                {descarregamentoSessions.length > 0 ? formatSecondsToHourMin(descarregamentoAvgSec) : '00:00'}
              </span>
              <span className="text-xs font-mono text-slate-400">({descarregAvgMin} min média)</span>
            </div>
            <div className="flex justify-between text-[10px] text-slate-400 pt-2 border-t border-[#222d3a]">
              <span>Carretas: <strong className="text-white">{descarregamentoSessions.length}</strong></span>
              <span>
                Na meta:{' '}
                <strong className="text-emerald-400">
                  {descarregamentoCompliantCount}/{descarregamentoSessions.length}
                </strong>
              </span>
            </div>
          </div>

          {/* EM ANDAMENTO AGORA */}
          <div className="p-4 rounded-xl bg-[#151b23] border border-emerald-500/25 flex flex-col justify-between gap-2">
            <span className="text-[10px] font-black uppercase tracking-wider text-emerald-400">
              PROCESSOS EM ANDAMENTO AGORA
            </span>
            {activeTmrTimers.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                Nenhum operador cronometrando carreta no momento.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5 max-h-24 overflow-y-auto">
                {activeTmrTimers.map((st, idx) => (
                  <div
                    key={`${st.operador}_${idx}`}
                    className="flex items-center justify-between text-[11px] bg-[#0d1218] px-2.5 py-1.5 rounded-lg border border-[#222d3a]"
                  >
                    <div className="flex items-center gap-1.5 truncate">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                          st.tipoProcesso === 'Descarregamento'
                            ? 'bg-sky-500/20 text-sky-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {st.tipoProcesso}
                      </span>
                      <span className="font-bold text-white truncate">{st.operador}</span>
                      {st.carreta && <span className="font-mono text-amber-300">({st.carreta})</span>}
                    </div>
                    <span
                      className={`font-mono font-black shrink-0 ${
                        st.status === 'paused' ? 'text-amber-400' : 'text-emerald-400'
                      }`}
                    >
                      {st.status === 'paused' ? '⏸ ' : ''}
                      {formatSecondsToClock(getCurrentTmrElapsedSeconds(st, nowMs))}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* TMR POR CARRETA — DESCARREGAMENTO + CARREGAMENTO (JUNÇÃO POR PLACA) */}
        <div className="pt-4 border-t border-[#222d3a] flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h4 className="font-sans font-black text-[11px] sm:text-xs uppercase tracking-wider text-sky-400 flex items-center gap-2">
                <Truck className="w-4 h-4 text-sky-400 shrink-0" />
                TMR POR CARRETA — DESCARREGAMENTO, CARREGAMENTO &amp; CICLO TOTAL
              </h4>
              <p className="text-[10px] text-slate-400">
                Controle individual por placa: tempo de descarregamento, carregamento e TMR combinado (junção dos dois processos) · Meta ≤ {formatMinutesToHourMin(META_CARRETA_MIN)}.
              </p>
            </div>
            <span className="text-[10px] font-mono font-bold px-2.5 py-1 rounded-lg bg-sky-950/60 border border-sky-700/40 text-sky-300 self-start sm:self-auto shrink-0">
              {carretaDescarregamentoSummaries.filter(c => c.hasBothProcesses).length} ciclo(s) completo(s) · {unloadedCarretasCount} descarregada(s)
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {carretaDescarregamentoSummaries.map(item => (
              <div
                key={`carreta_desc_${item.carreta}`}
                className={`p-3.5 rounded-xl border flex flex-col justify-between gap-2.5 transition-all ${
                  item.activeProcess
                    ? 'bg-sky-950/25 border-sky-500/50'
                    : item.hasBothProcesses
                    ? item.tmrWithinMeta
                      ? 'bg-[#151b23] border-emerald-500/40'
                      : 'bg-[#151b23] border-rose-500/40'
                    : item.descarregamentoCount > 0 || item.carregamentoCount > 0
                    ? 'bg-[#151b23] border-amber-500/35'
                    : 'bg-[#151b23] border-[#222d3a]'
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
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-400/40 text-sky-300 text-[9px] font-black uppercase shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-ping" />
                      {item.activeProcess.tipoProcesso === 'Descarregamento' ? 'Descarregando' : 'Carregando'}
                    </span>
                  ) : item.hasBothProcesses ? (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black uppercase shrink-0 border ${
                        item.tmrWithinMeta
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
                          : 'bg-rose-500/15 border-rose-500/35 text-rose-400'
                      }`}
                    >
                      {item.tmrWithinMeta ? '✓ Ciclo na Meta' : '⚠ Ciclo Acima'}
                    </span>
                  ) : item.descarregamentoCount > 0 ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[9px] font-black uppercase shrink-0">
                      ✓ Descarregada (Aguard. Carreg.)
                    </span>
                  ) : item.carregamentoCount > 0 ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[9px] font-black uppercase shrink-0">
                      ✓ Carregada (Sem Desc.)
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-800/80 border border-slate-700 text-slate-400 text-[9px] font-bold uppercase shrink-0">
                      Aguardando Operação
                    </span>
                  )}
                </div>

                <div className="px-2.5 py-2 rounded-lg bg-[#0d1218] border border-[#1e293b] text-[11px] flex flex-col gap-1">
                  {item.activeProcess && (
                    <div className="pb-1 mb-0.5 border-b border-[#1e293b]">
                      <div className="flex items-center justify-between gap-2 text-sky-300 font-bold">
                        <span>
                          Em {item.activeProcess.tipoProcesso === 'Descarregamento' ? 'descarregamento' : 'carregamento'} agora
                        </span>
                        <span className="font-mono font-black">
                          {formatSecondsToClock(getCurrentTmrElapsedSeconds(item.activeProcess, nowMs))}
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-400 truncate block">
                        Início às {item.activeProcess.sessionStartTimeStr} · Op.: {item.activeProcess.operador}
                      </span>
                    </div>
                  )}

                  {item.lastDescarregamento ? (
                    <span className="text-[10px] text-sky-300 truncate">
                      <strong>Desc.:</strong> {item.lastDescarregamento.dataBR} {item.lastDescarregamento.endTimeStr} ·{' '}
                      <strong className="font-mono text-white">{item.lastDescarregamento.duracaoFormattedHHMM}</strong> ({item.lastDescarregamento.duracaoMin}m) ·{' '}
                      {normalizeCollaboratorName(item.lastDescarregamento.operador) || item.lastDescarregamento.operador}
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-500">Desc.: Sem registro no período.</span>
                  )}

                  {item.lastCarregamento ? (
                    <span className="text-[10px] text-amber-300 truncate">
                      <strong>Carreg.:</strong> {item.lastCarregamento.dataBR} {item.lastCarregamento.endTimeStr} ·{' '}
                      <strong className="font-mono text-white">{item.lastCarregamento.duracaoFormattedHHMM}</strong> ({item.lastCarregamento.duracaoMin}m) ·{' '}
                      {normalizeCollaboratorName(item.lastCarregamento.operador) || item.lastCarregamento.operador}
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-500">Carreg.: Sem registro no período.</span>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2 text-center pt-1">
                  <div className="p-1.5 rounded-lg bg-[#0d1218]">
                    <span className="text-[8px] text-slate-400 font-bold uppercase block">
                      Descarreg. ({item.descarregamentoCount})
                    </span>
                    <span className="font-mono font-black text-sky-400 text-xs">
                      {item.descarregamentoCount > 0 ? item.descarregamentoAvgFormattedHHMM : '--:--'}
                    </span>
                  </div>
                  <div className="p-1.5 rounded-lg bg-[#0d1218]">
                    <span className="text-[8px] text-slate-400 font-bold uppercase block">
                      Carregam. ({item.carregamentoCount})
                    </span>
                    <span className="font-mono font-black text-amber-400 text-xs">
                      {item.carregamentoCount > 0 ? item.carregamentoAvgFormattedHHMM : '--:--'}
                    </span>
                  </div>
                  <div className="p-1.5 rounded-lg bg-[#0d1218] border border-[#222d3a]">
                    <span className="text-[8px] text-slate-300 font-black uppercase block">TMR (Desc+Car)</span>
                    <span
                      className={`font-mono font-black text-xs ${
                        item.totalProcessosCount === 0
                          ? 'text-slate-500'
                          : item.tmrWithinMeta
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {item.totalProcessosCount > 0 ? item.tmrCicloFormattedHHMM : '--:--'}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* COMPARATIVO META X REAL (RECHARTS CHART) */}
      <div className="p-5 bg-[#11151c] border border-[#222d3a] rounded-2xl flex flex-col gap-4">
        <div className="flex items-center justify-between border-b border-[#222d3a] pb-3">
          <div>
            <h3 className="font-sans font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-amber-400" /> COMPARATIVO META X REALIZADO (MINUTOS DE ATENDIMENTO)
            </h3>
            <p className="text-[10px] text-slate-400">Medição estrita entre Iniciar e Concluir registrado na Operação Empilhador</p>
          </div>
        </div>

        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={comparativoData} margin={{ top: 20, right: 30, left: 10, bottom: 5 }}>
              <CartesianGrid stroke="#1e293b" vertical={false} />
              <XAxis dataKey="tipo" stroke="#94a3b8" fontSize={11} fontWeight="bold" tickLine={false} />
              <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} axisLine={false} unit=" min" />
              <Tooltip 
                content={
                  <ChartTooltipExplainer 
                    title="Tempo Médio x Meta TMR"
                    concept="Tempo transcorrido estritamente entre o Iniciar e o Concluir registrado na Operação Empilhador."
                    formula="Média TMR = (Soma das Durações em Minutos) / (Total de Operações Concluídas)"
                    unit=" min"
                  />
                } 
              />
              
              <Bar dataKey="Real" name="Tempo Real (min)" radius={[4, 4, 0, 0]} barSize={40}>
                {comparativoData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={entry.fill} />
                ))}
              </Bar>
              <Bar dataKey="Meta" name="Meta Limite (min)" fill="#475569" radius={[4, 4, 0, 0]} barSize={40} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* OPERATOR RANKING & PERFORMANCE (WITH RED HIGHLIGHT FOR BELOW TARGET) */}
      <div className="p-5 bg-[#11151c] border border-[#222d3a] rounded-2xl flex flex-col gap-4">
        <div className="flex items-center justify-between border-b border-[#222d3a] pb-3">
          <h3 className="font-sans font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-amber-400" /> RANKING DE PRODUTIVIDADE & TEMPO POR OPERADOR
          </h3>
          <span className="text-[10px] text-slate-400">Destaque em vermelho para operadores com aderência &lt; 85%</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {sortedOperators.length === 0 ? (
            <p className="text-xs text-slate-500 p-4 col-span-3 text-center">Nenhuma operação finalizada por empilhadores ainda.</p>
          ) : (
            sortedOperators.map(([opName, stats]) => {
              const opAvg = stats.totalOps > 0 ? Math.round(stats.totalTime / stats.totalOps) : 0;
              const opAdherence = stats.totalOps > 0 ? Math.round((stats.compliantOps / stats.totalOps) * 100) : 100;
              const isLowAdherence = opAdherence < 85;

              return (
                <div 
                  key={opName} 
                  className={`p-4 rounded-xl border flex flex-col gap-2 transition-all ${
                    isLowAdherence 
                      ? 'bg-rose-950/20 border-rose-500/50 shadow-rose-950/30' 
                      : 'bg-[#151b23] border-[#222d3a]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-xs text-white uppercase flex items-center gap-1.5">
                      {isLowAdherence && <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />}
                      {opName}
                    </span>
                    <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded ${
                      isLowAdherence
                        ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 font-black'
                        : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                    }`}>
                      {opAdherence}% Aderência
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 mt-1 text-center">
                    <div className="p-2 bg-[#0d1218] rounded-lg">
                      <span className="text-[8px] text-slate-400 font-bold uppercase block">Ops</span>
                      <span className="font-mono font-black text-amber-400 text-xs">{stats.totalOps}</span>
                    </div>
                    <div className="p-2 bg-[#0d1218] rounded-lg">
                      <span className="text-[8px] text-slate-400 font-bold uppercase block">Média</span>
                      <span className="font-mono font-black text-blue-400 text-xs">
                        {formatMinutesToHourMin(opAvg)} <span className="text-[9px] text-slate-400">({opAvg}m)</span>
                      </span>
                    </div>
                    <div className="p-2 bg-[#0d1218] rounded-lg">
                      <span className="text-[8px] text-slate-400 font-bold uppercase block">Conformes</span>
                      <span className="font-mono font-black text-emerald-400 text-xs">{stats.compliantOps}</span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 pt-1 border-t border-[#222d3a]/60">
                    <span>Carreg.: <strong className="text-amber-300">{stats.carregamentos}</strong></span>
                    <span>Descarreg.: <strong className="text-sky-300">{stats.descarregamentos}</strong></span>
                    <span>Recarga: <strong className="text-purple-300">{stats.recargas}</strong></span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* RECENT EXECUTED OPERATIONS TABLE */}
      <div className="p-5 bg-[#11151c] border border-[#222d3a] rounded-2xl flex flex-col gap-4">
        <div className="flex items-center justify-between border-b border-[#222d3a] pb-3">
          <h3 className="font-sans font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-amber-400" /> HISTÓRICO DE OPERAÇÕES TMR (REGISTROS EM TEMPO REAL)
          </h3>
          <span className="text-[10px] text-slate-400">Total: {totalCompletedOps} registros finalizados</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#222d3a] text-slate-400 text-[10px] uppercase font-bold tracking-wider">
                <th className="py-2.5 px-3">Tipo</th>
                <th className="py-2.5 px-3">Identificação / Placa</th>
                <th className="py-2.5 px-3">Prazo de Carregamento</th>
                <th className="py-2.5 px-3">Operador Executor</th>
                <th className="py-2.5 px-3">Início</th>
                <th className="py-2.5 px-3">Término</th>
                <th className="py-2.5 px-3 text-center">Duração</th>
                <th className="py-2.5 px-3 text-center">Meta Limite</th>
                <th className="py-2.5 px-3 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1c2530]">
              {recentTmrRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-6 text-center text-xs text-slate-500">
                    Nenhuma operação TMR finalizada registrada neste período.
                  </td>
                </tr>
              ) : (
                recentTmrRows.map(row => (
                  <tr key={row.key} className="hover:bg-[#151b23]/50">
                    <td className="py-3 px-3">
                      <span className={`text-[9px] font-black px-2 py-0.5 rounded uppercase border ${row.badgeClass}`}>
                        {row.tipoLabel}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono font-black text-amber-300">{row.placa}</td>
                    <td className="py-3 px-3 font-semibold text-slate-200">{row.detalhe}</td>
                    <td className="py-3 px-3 text-slate-300 font-bold">{row.operador}</td>
                    <td className="py-3 px-3 font-mono text-slate-400 text-[11px]">{row.inicioStr}</td>
                    <td className="py-3 px-3 font-mono text-slate-400 text-[11px]">{row.fimStr}</td>
                    <td className="py-3 px-3 text-center font-mono font-extrabold text-white">{row.duracaoLabel}</td>
                    <td className="py-3 px-3 text-center font-mono text-slate-400 text-[11px]">{row.metaLabel}</td>
                    <td className="py-3 px-3 text-right">
                      <span
                        className={`text-[9px] font-bold px-2.5 py-1 rounded-full uppercase ${
                          row.compliant
                            ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                            : 'bg-red-500/10 text-red-400 border border-red-500/20'
                        }`}
                      >
                        {row.compliant ? '✓ No Prazo' : '✕ Acima da Meta'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* SOP BANNER VIEWER */}
      {showPopModal && (
        <SopBannerViewer
          operation="empilhador"
          operationName="TMR (Tempo Médio de Revenda)"
        />
      )}

      {/* DEDICATED ACTION MODAL (FILTERED FOR OPERADORES / RESSUPRIMENTO / TMR / EFC / EFD) */}
      <IndicatorActionModal
        isOpen={isActionModalOpen}
        onClose={() => setIsActionModalOpen(false)}
        indicatorTitle="Operadores, Ressuprimento & TMR"
        indicatorSubtitle="Visualizando e gerenciando apenas os planos de ação e contramedidas 5W2H direcionados a Ressuprimento, Reabastecimento, EFC/EFD e TMR."
        indicatorBadge="TMR & OPERADORES"
        allowedProcessos={['Ressuprimento', 'Reabastecimento', 'EFC', 'EFD', 'TMR', 'Produtividade Operador', 'Empilhador', 'Conferente', 'Ajudante']}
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
    </div>
  );
}

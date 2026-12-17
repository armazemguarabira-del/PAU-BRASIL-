import React, { useState, useEffect, useMemo } from 'react';
import { isCustomFirebaseConnected } from '../firebase';
import { RepackRepository, RepackValidadesRepository } from '../db';
import { Usuario, Empresa, RepackRow, RepackValidadeRow } from '../types';
import { useEmpresaData } from '../context/EmpresaDataContext';

const repackValidadesRepo = RepackValidadesRepository;
import { PRODUCTS } from '../planosData';
import { TrendingUp, CheckCircle, Clock, Award, BarChart2, BookOpen, Users, FileText, ChevronDown, ChevronUp, AlertCircle, ShieldAlert, Download, FileSpreadsheet, Play, Pause, Square, X } from 'lucide-react';
import { SopBannerViewer } from './SopBannerViewer';
import { filterHistoryForUser, HistoryRestrictionNotice } from '../utils/historyFilter';
import { triggerAutoAcaoCorretiva } from '../utils/simulacaoAcoesUtils';
import { buildOfficialRepackRows } from '../utils/repackDefaultData';
import { CustomDateExportModal, isDateWithinInterval } from './common/CustomDateExportModal';
import { CustomDateFilterBar } from './common/CustomDateFilterBar';
import {
  ActiveRepackTimerState,
  DailyRepackGoalEvaluation,
  REPACK_DEFAULT_META_SKU_HORA,
  REPACK_PRODUCTION_UPDATED_EVENT,
  RepackProductionSession,
  consolidateProductionByDay,
  evaluateDailyRepackGoal,
  fetchProductionSessionsSynced,
  finishRepackProduction,
  formatSecondsToClock,
  getCurrentSessionElapsedSeconds,
  getCurrentSessionPausedSeconds,
  getLocalDateISO,
  loadActiveTimerState,
  loadProductionSessionsLocal,
  matchesOperadorFilter,
  pauseRepackProduction,
  resumeRepackProduction,
  saveActiveTimerState,
  saveProductionSession,
  startRepackProduction
} from '../utils/repackProductionTimer';
import { normalizeRrEmpresaId } from '../utils/rrSyncService';
import { pushWifiChannelDelete, pushWifiChannelUpsert, syncWifiChannelBidirectional } from '../utils/realtimeWifiClient';
import { ensurePlatformAgentsRunning, recordRepackMutationWithGuardian } from '../services/platformAgents';

interface RepackPanelProps {
  user: Usuario;
  empresa: Empresa | null;
  theme?: 'light' | 'dark';
  shiftStarted?: boolean;
  onRequireShiftStart?: () => void;
}

const REPACK_EMBALAGENS = [
  { nome: 'LATA 250', meta: '00:04:30' },
  { nome: 'LATA 269', meta: '00:04:30' },
  { nome: 'LATA 350', meta: '00:05:30' },
  { nome: 'LATA 473', meta: '00:05:30' },
  { nome: 'LONG NECK', meta: '00:06:00' },
  { nome: 'PET 1L', meta: '00:05:30' },
  { nome: 'PET 2L', meta: '00:05:00' },
  { nome: 'PET 500ml', meta: '00:05:00' },
  { nome: 'PET 200ml', meta: '00:04:30' },
  { nome: 'PET 2,5L', meta: '00:04:30' },
  { nome: 'PET 3,3L', meta: '00:04:00' },
  { nome: '600 OW', meta: '00:05:00' },
  { nome: '300 OW', meta: '00:04:00' },
];

export default function RepackPanel({ user, empresa, shiftStarted, onRequireShiftStart }: RepackPanelProps) {
  const empresaId = normalizeRrEmpresaId(empresa?.id);
  const draftKey = `repack_draft_${empresaId}_${user.nome || 'guest'}`;
  const [formNotice, setFormNotice] = useState<{ type: 'error' | 'info' | 'success'; text: string } | null>(null);

  // Helper to load safe initial state
  const getDraftValue = (key: string, defaultValue: any) => {
    try {
      const saved = localStorage.getItem(draftKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed[key] !== undefined) return parsed[key];
      }
    } catch (e) {
      console.error(e);
    }
    return defaultValue;
  };

  const [embalagem, setEmbalagem] = useState<string>(() => getDraftValue('embalagem', REPACK_EMBALAGENS[0].nome));
  const [quantidade, setQuantidade] = useState<number | ''>(() => getDraftValue('quantidade', ''));
  const [inicio, setInicio] = useState<string>(() => getDraftValue('inicio', ''));
  const [fim, setFim] = useState<string>(() => getDraftValue('fim', ''));
  const [duracao, setDuracao] = useState('00:00:00');
  const [statusMeta, setStatusMeta] = useState('—');
  const [motivoNaoBaterMeta, setMotivoNaoBaterMeta] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'form' | 'stats' | 'hist' | 'validade' | 'raci' | 'pop' | 'lup'>('form');
  const [repackRows, setRepackRows] = useState<RepackRow[]>([]);
  const [isDataLoading, setIsDataLoading] = useState(false);
  const [registering, setRegistering] = useState(false);

  // Cronômetro de Produção Real do Repack (Iniciar/Finalizar + Pausa/Retomar)
  const [activeTimerState, setActiveTimerState] = useState<ActiveRepackTimerState>(() =>
    loadActiveTimerState(empresaId, user.nome || 'Operador')
  );
  const [productionSessions, setProductionSessions] = useState<RepackProductionSession[]>(() =>
    loadProductionSessionsLocal(empresaId)
  );
  const [timerNowMs, setTimerNowMs] = useState<number>(() => Date.now());
  const [pendingTimerConfirm, setPendingTimerConfirm] = useState<'start' | 'finish' | 'pause' | 'resume' | null>(null);
  const [timerFeedback, setTimerFeedback] = useState<string | null>(null);
  const [finishGoalResult, setFinishGoalResult] = useState<
    (DailyRepackGoalEvaluation & {
      sessionNetSeconds: number;
      totalPausedSecondsToday: number;
      sessionsCountToday: number;
    }) | null
  >(null);

  // State variables for Repack Validade tab
  const [vProdutoBusca, setVProdutoBusca] = useState<string>('');
  const [vSelectedProd, setVSelectedProd] = useState<{ codigo: number, descricao: string } | null>(null);
  const [vShowDropdown, setVShowDropdown] = useState(false);

  const [vQuantidade, setVQuantidade] = useState<number | ''>('');
  const [vValidade, setVValidade] = useState<string>('');
  const [vLocalizacao, setVLocalizacao] = useState<string>('repack'); // 'repack' or 'outro'
  const [vNomeManual, setVNomeManual] = useState<string>('');

  const [repackValidades, setRepackValidades] = useState<RepackValidadeRow[]>([]);
  const [vRegistering, setVRegistering] = useState(false);

  const [draftRestored, setDraftRestored] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(draftKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        return !!(parsed.inicio || parsed.fim || (parsed.quantidade !== undefined && parsed.quantidade !== '') || parsed.embalagem !== REPACK_EMBALAGENS[0].nome);
      }
    } catch (e) {}
    return false;
  });
  const [expandedDates, setExpandedDates] = useState<Record<string, boolean>>({});
  const [expandedVRegDates, setExpandedVRegDates] = useState<Record<string, boolean>>({});
  const [historyPage, setHistoryPage] = useState<number>(1);
  const historyPageSize = 10;

  // Sync state with local draft saving
  useEffect(() => {
    const draftData = {
      embalagem,
      quantidade,
      inicio,
      fim
    };
    localStorage.setItem(draftKey, JSON.stringify(draftData));
  }, [embalagem, quantidade, inicio, fim, draftKey]);

  // Sync with prop updates / user changing
  useEffect(() => {
    try {
      const saved = localStorage.getItem(draftKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        setEmbalagem(parsed.embalagem || REPACK_EMBALAGENS[0].nome);
        setQuantidade(parsed.quantidade !== undefined ? parsed.quantidade : '');
        setInicio(parsed.inicio || '');
        setFim(parsed.fim || '');
        setDraftRestored(!!(parsed.inicio || parsed.fim || (parsed.quantidade !== undefined && parsed.quantidade !== '') || parsed.embalagem !== REPACK_EMBALAGENS[0].nome));
      } else {
        setEmbalagem(REPACK_EMBALAGENS[0].nome);
        setQuantidade('');
        setInicio('');
        setFim('');
        setDraftRestored(false);
      }
    } catch (e) {
      console.error(e);
    }
  }, [draftKey]);

  // Listen for navigation links from the sidebar to open RACI, POP, or LUP reference sections
  useEffect(() => {
    const handleSidebarAction = (e: Event) => {
      const customEvent = e as CustomEvent<string>;
      const action = customEvent.detail;
      if (action === 'raci') {
        setActiveTab('raci');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (action === 'pop') {
        setActiveTab('pop');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (action === 'lup') {
        setActiveTab('lup');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    };

    window.addEventListener('repack-sidebar-action', handleSidebarAction);
    return () => {
      window.removeEventListener('repack-sidebar-action', handleSidebarAction);
    };
  }, []);

  const toggleDateGroup = (dateKey: string) => {
    setExpandedDates(prev => ({ ...prev, [dateKey]: !prev[dateKey] }));
  };

  const toggleVRegDateGroup = (dateKey: string) => {
    setExpandedVRegDates(prev => ({
      ...prev,
      [dateKey]: !prev[dateKey]
    }));
  };

  const activeMeta = REPACK_EMBALAGENS.find((e) => e.nome === embalagem)?.meta || '00:00:00';

  // Helper formatting operations
  const pad2 = (num: number) => String(num).padStart(2, '0');
  const toSec = (hms: string) => {
    const [h = 0, m = 0, s = 0] = String(hms).split(':').map(Number);
    return h * 3600 + m * 60 + s;
  };
  const toHMS = (sec: number) => {
    sec = Math.max(0, Math.floor(sec));
    return [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60]
      .map(pad2)
      .join(':');
  };
  const nowHHMMSS = () => {
    const n = new Date();
    return [n.getHours(), n.getMinutes(), n.getSeconds()].map(pad2).join(':');
  };

  const [confirmDeleteValidadeId, setConfirmDeleteValidadeId] = useState<string | null>(null);

  const empresaData = useEmpresaData(['repack', 'repack_validades']);

  // Sync with empresaData (scoped to canonical companyId + Wi-Fi SSE + WAL)
  useEffect(() => {
    const companyId = normalizeRrEmpresaId(empresa?.id);
    const stopAgents = ensurePlatformAgentsRunning(companyId);
    let updateDebounceTimer: any = null;
    let cancelLoad = false;

    const refreshFromStorageOrBase = (isImmediate = false) => {
      const doLoad = () => {
        if (cancelLoad) return;
        const officialRows = buildOfficialRepackRows(companyId);
        const officialIds = new Set(officialRows.map(r => String(r.id || r._docId)));

        const customRows: RepackRow[] = [];
        const seenCustomKeys = new Set<string>();

        const addCustomIfNew = (item: RepackRow) => {
          if (!item) return;
          const idStr = String(item.id || item._docId || '');
          if (idStr && officialIds.has(idStr)) return;
          const bizKey = idStr ? `id:${idStr}` : `biz:${item.dataISO || item.data || ''}_${item.inicio || ''}_${item.operador || ''}_${item.embalagem || ''}_${item.quantidade || 0}`;
          if (seenCustomKeys.has(bizKey)) return;
          seenCustomKeys.add(bizKey);
          if (idStr) seenCustomKeys.add(`id:${idStr}`);
          customRows.push(item);
        };

        // 1. Carrega de empresaData.repack
        if (empresaData.repack && empresaData.repack.length > 0) {
          empresaData.repack.forEach(addCustomIfNew);
        }

        // 2. Carrega de repack_manual_entries_ (canonical e fallback legado)
        const manualKeys = Array.from(
          new Set([
            `repack_manual_entries_${companyId}`,
            ...(empresa?.id && empresa.id !== companyId ? [`repack_manual_entries_${empresa.id}`] : [])
          ])
        );
        for (const mk of manualKeys) {
          const savedManual = localStorage.getItem(mk);
          if (savedManual) {
            try {
              const parsed = JSON.parse(savedManual);
              if (Array.isArray(parsed)) parsed.forEach(addCustomIfNew);
            } catch (_) {}
          }
        }

        const initialCombined = customRows.length > 0 ? [...customRows, ...officialRows] : [...officialRows];
        initialCombined.sort((a, b) => (b.dataISO || '').localeCompare(a.dataISO || '') || (b.inicio || '').localeCompare(a.inicio || ''));
        if (!cancelLoad) {
          setRepackRows(initialCombined);
        }

        // 3. Consulta direta do banco de dados (Firestore + API central / Wi-Fi SSE)
        Promise.all([
          RepackRepository.getAll(companyId).catch(() => []),
          fetch(`/api/repack?empresaId=${encodeURIComponent(companyId)}`).then(r => (r.ok ? r.json() : null)).catch(() => null),
          syncWifiChannelBidirectional('repack', companyId).catch(() => ({ items: [] }))
        ]).then(([dbRows, apiData, wifiData]) => {
          if (cancelLoad) return;
          if (Array.isArray(dbRows) && dbRows.length > 0) dbRows.forEach(addCustomIfNew);
          if (apiData && Array.isArray(apiData.repack) && apiData.repack.length > 0) apiData.repack.forEach(addCustomIfNew);
          if (wifiData && Array.isArray(wifiData.items) && wifiData.items.length > 0) wifiData.items.forEach(addCustomIfNew);
          const freshRows = customRows.length > 0 ? [...customRows, ...officialRows] : [...officialRows];
          freshRows.sort((a, b) => (b.dataISO || '').localeCompare(a.dataISO || '') || (b.inicio || '').localeCompare(a.inicio || ''));
          setRepackRows(freshRows);
          setIsDataLoading(false);
        }).catch(() => {
          if (!cancelLoad) setIsDataLoading(false);
        });
      };

      if (isImmediate) {
        doLoad();
      } else {
        setIsDataLoading(true);
        if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
          (window as any).requestIdleCallback(() => doLoad(), { timeout: 150 });
        } else {
          setTimeout(doLoad, 16);
        }
      }
    };

    refreshFromStorageOrBase(false);

    const handleRepackUpdated = () => {
      if (updateDebounceTimer) clearTimeout(updateDebounceTimer);
      updateDebounceTimer = setTimeout(() => {
        refreshFromStorageOrBase(true);
      }, 100);
    };

    window.addEventListener('repack-updated', handleRepackUpdated);
    window.addEventListener('repack-db-updated', handleRepackUpdated);
    window.addEventListener('empresa-data-reload', handleRepackUpdated);
    window.addEventListener('storage', handleRepackUpdated);

    return () => {
      cancelLoad = true;
      stopAgents();
      if (updateDebounceTimer) clearTimeout(updateDebounceTimer);
      window.removeEventListener('repack-updated', handleRepackUpdated);
      window.removeEventListener('repack-db-updated', handleRepackUpdated);
      window.removeEventListener('empresa-data-reload', handleRepackUpdated);
      window.removeEventListener('storage', handleRepackUpdated);
    };
  }, [empresaData.repack, empresa?.id]);

  // Listen for repack_validades (local + Firestore + Wi-Fi SSE)
  useEffect(() => {
    const companyId = normalizeRrEmpresaId(empresa?.id);
    if (empresaData.repackValidades && empresaData.repackValidades.length > 0) {
      const rows = [...empresaData.repackValidades];
      rows.sort((a, b) => (a.validade || '').localeCompare(b.validade || '') || (a.descricao || '').localeCompare(b.descricao || ''));
      setRepackValidades(rows);
      try {
        localStorage.setItem(`repack_validades_${companyId}`, JSON.stringify(rows));
      } catch (_) {}
    } else {
      const saved = localStorage.getItem(`repack_validades_${companyId}`);
      if (saved) {
        try { setRepackValidades(JSON.parse(saved)); } catch (_) {}
      }
    }

    const syncValidades = () => {
      syncWifiChannelBidirectional('repack_validades', companyId)
        .then(res => {
          if (Array.isArray(res?.items) && res.items.length > 0) {
            const rows = [...res.items];
            rows.sort((a, b) => (a.validade || '').localeCompare(b.validade || '') || (a.descricao || '').localeCompare(b.descricao || ''));
            setRepackValidades(rows);
          }
        })
        .catch(() => {});
    };
    syncValidades();
    window.addEventListener('repack_validades_updated', syncValidades);
    return () => window.removeEventListener('repack_validades_updated', syncValidades);
  }, [empresaData.repackValidades, empresa?.id]);

  useEffect(() => {
    calcDuration();
  }, [inicio, fim, embalagem, quantidade]);

  const calcDuration = () => {
    if (!inicio || !fim) {
      setDuracao('00:00:00');
      setStatusMeta('—');
      return;
    }
    let tot = toSec(fim) - toSec(inicio);
    if (tot < 0) tot += 86400;
    setDuracao(toHMS(tot));

    const qty = quantidade === '' ? 1 : quantidade;
    const metaSec = toSec(activeMeta) * qty;
    if (tot <= metaSec) {
      setStatusMeta('🟢 META BATIDA');
    } else {
      setStatusMeta('🔴 ACIMA DA META');
    }
  };

  const handleRegister = async () => {
    if (!inicio || !fim) {
      setFormNotice({ type: 'error', text: 'Informe o horário inicial e final antes de registrar.' });
      return;
    }

    const isAboveMeta = statusMeta.includes('ACIMA');
    if (isAboveMeta && !motivoNaoBaterMeta.trim()) {
      setFormNotice({ type: 'error', text: 'Por favor, informe o motivo de não bater a meta.' });
      return;
    }

    setFormNotice(null);
    setRegistering(true);

    const today = new Date();
    const dataStr = today.toLocaleDateString('pt-BR');
    const dataISO = getLocalDateISO(today);
    const qtyNum = quantidade === '' ? 1 : quantidade;
    const companyId = normalizeRrEmpresaId(empresa?.id);

    const newRow: Omit<RepackRow, '_docId'> & { empresaId: string } = {
      empresaId: companyId,
      data: dataStr,
      dataISO,
      embalagem,
      quantidade: qtyNum,
      inicio,
      fim,
      duracao,
      meta: activeMeta,
      resultado: statusMeta,
      operador: user.nome,
      motivoNaoBaterMeta: isAboveMeta ? motivoNaoBaterMeta.trim() : ''
    };

    const newDocId = `repack_manual_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const fullCreatedRow: RepackRow = {
      ...newRow,
      _docId: newDocId,
      id: newDocId,
      _criadoEm: new Date().toISOString()
    };

    try {
      // 1. Atualiza estado imediato em tela
      const nextRows = [fullCreatedRow, ...repackRows.filter(r => (r.id || r._docId) !== newDocId)];
      setRepackRows(nextRows);

      // 2. Guardião de Gravação (WAL + repack_manual_entries + /api/repack + Wi-Fi SSE)
      await recordRepackMutationWithGuardian({
        op: 'upsert',
        empresaId: companyId,
        row: fullCreatedRow
      });

      // 3. Dispara eventos globais para atualizar Painel do Ajudante e Dashboards
      window.dispatchEvent(new CustomEvent('repack-updated', { detail: { record: fullCreatedRow, companyId } }));
      window.dispatchEvent(new CustomEvent('repack-db-updated', { detail: { record: fullCreatedRow, companyId } }));
      window.dispatchEvent(new CustomEvent('empresa-data-reload'));

      // Reset fields
      setQuantidade('');
      setInicio('');
      setFim('');
      setDuracao('00:00:00');
      setStatusMeta('—');
      setMotivoNaoBaterMeta('');
      setActiveTab('hist');
      setDraftRestored(false);
      localStorage.removeItem(draftKey);
      setFormNotice({ type: 'success', text: 'Produtividade registrada e protegida em tempo real.' });

      // 4. Sincronização não-bloqueante no Firestore
      RepackRepository.create(fullCreatedRow, companyId, newDocId).catch(err => {
        console.warn('[RepackPanel] Sincronização em background:', err);
      });
    } finally {
      setRegistering(false);
    }
  };

  const handleDelete = async (docId?: string) => {
    if (!docId) return;
    const companyId = normalizeRrEmpresaId(empresa?.id);
    try {
      await RepackRepository.delete(docId, companyId).catch(() => {});
      await recordRepackMutationWithGuardian({
        op: 'delete',
        empresaId: companyId,
        itemId: docId
      });
    } catch (e) {
      console.error(e);
    } finally {
      const remaining = repackRows.filter(r => r._docId !== docId && (r as any).id !== docId);
      setRepackRows(remaining);

      try {
        const savedManual = localStorage.getItem(`repack_manual_entries_${companyId}`);
        if (savedManual) {
          const manualList = JSON.parse(savedManual);
          const filteredManual = manualList.filter((r: any) => r._docId !== docId && r.id !== docId);
          localStorage.setItem(`repack_manual_entries_${companyId}`, JSON.stringify(filteredManual));
        }
      } catch (_) {}

      window.dispatchEvent(new CustomEvent('repack-updated', { detail: { deletedId: docId, companyId } }));
      window.dispatchEvent(new CustomEvent('repack-db-updated', { detail: { deletedId: docId, companyId } }));
      window.dispatchEvent(new CustomEvent('empresa-data-reload'));
    }
  };

  const [editingRepack, setEditingRepack] = useState<RepackRow | null>(null);
  const [editRepackEmbalagem, setEditRepackEmbalagem] = useState<string>('');
  const [editRepackQtd, setEditRepackQtd] = useState<string>('');
  const [editRepackMotivo, setEditRepackMotivo] = useState<string>('');
  const [savingRepackEdit, setSavingRepackEdit] = useState<boolean>(false);

  const handleStartEditRepack = (r: RepackRow) => {
    setEditingRepack(r);
    setEditRepackEmbalagem(r.embalagem || REPACK_EMBALAGENS[0].nome);
    setEditRepackQtd(String(r.quantidade || ''));
    setEditRepackMotivo(r.motivoNaoBaterMeta || '');
  };

  const handleSaveEditRepack = async () => {
    if (!editingRepack) return;
    if (!editRepackEmbalagem || !editRepackQtd || Number(editRepackQtd) <= 0) {
      setFormNotice({ type: 'error', text: 'Preencha a embalagem e uma quantidade válida.' });
      return;
    }

    setSavingRepackEdit(true);
    const companyId = normalizeRrEmpresaId(empresa?.id);
    const updatedFields: Partial<RepackRow> = {
      embalagem: editRepackEmbalagem,
      quantidade: Number(editRepackQtd),
      motivoNaoBaterMeta: editRepackMotivo.trim()
    };

    try {
      const idToUpdate = String(editingRepack._docId || editingRepack.id || '');
      const updatedFullRow: RepackRow = { ...editingRepack, ...updatedFields };
      if (idToUpdate) {
        await RepackRepository.update(idToUpdate, updatedFields, companyId).catch(() => {});
        await recordRepackMutationWithGuardian({
          op: 'upsert',
          empresaId: companyId,
          row: updatedFullRow
        });
      }
      const nextRows = repackRows.map(r => ((r._docId === idToUpdate || r.id === idToUpdate) ? updatedFullRow : r));
      setRepackRows(nextRows);

      window.dispatchEvent(new CustomEvent('repack-updated', { detail: { updatedId: idToUpdate, companyId } }));
      window.dispatchEvent(new CustomEvent('repack-db-updated', { detail: { updatedId: idToUpdate, companyId } }));
      window.dispatchEvent(new CustomEvent('empresa-data-reload'));

      setEditingRepack(null);
      setFormNotice({ type: 'success', text: 'Registro atualizado e sincronizado com sucesso.' });
    } catch (e: any) {
      setFormNotice({ type: 'error', text: 'Erro ao atualizar repack: ' + (e?.message || e) });
    } finally {
      setSavingRepackEdit(false);
    }
  };

  const handleVRegister = async () => {
    if (!vValidade || !vSelectedProd) {
      setFormNotice({ type: 'error', text: 'Por favor, selecione um produto e insira a data de validade.' });
      return;
    }
    if (vLocalizacao === 'outro' && !vNomeManual.trim()) {
      setFormNotice({ type: 'error', text: 'Por favor, digite o nome manual do local de repack.' });
      return;
    }
    setVRegistering(true);

    const companyId = normalizeRrEmpresaId(empresa?.id);
    const localizacaoValor = vLocalizacao === 'outro' ? vNomeManual.trim() : 'Repack';
    const qtyVal = vQuantidade === '' ? 1 : vQuantidade;

    const localDocId = `repval_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const newRow = {
      empresaId: companyId,
      id: localDocId,
      _docId: localDocId,
      codigo: String(vSelectedProd.codigo),
      descricao: vSelectedProd.descricao,
      quantidade: qtyVal,
      validade: vValidade,
      localizacao: localizacaoValor,
      cadastradoEm: new Date().toISOString(),
      operador: user.nome || 'Sistema',
    };

    try {
      const nextValidades = [newRow as any, ...repackValidades];
      setRepackValidades(nextValidades);
      try {
        localStorage.setItem(`repack_validades_${companyId}`, JSON.stringify(nextValidades));
      } catch (_) {}

      pushWifiChannelUpsert('repack_validades', [newRow], companyId).catch(() => {});

      // Reset
      setVProdutoBusca('');
      setVSelectedProd(null);
      setVQuantidade('');
      setVValidade('');
      setVLocalizacao('repack');
      setVNomeManual('');

      repackValidadesRepo.create(newRow as any, companyId, localDocId).catch(err => {
        console.warn('[RepackValidades] Sincronização em background:', err);
      });
    } finally {
      setVRegistering(false);
    }
  };

  const handleVDelete = (docId?: string) => {
    if (!docId) return;
    setConfirmDeleteValidadeId(docId);
  };

  const executeVDelete = (docId: string) => {
    const companyId = normalizeRrEmpresaId(empresa?.id);
    const remaining = repackValidades.filter(r => r._docId !== docId && (r as any).id !== docId);
    setRepackValidades(remaining);
    try {
      localStorage.setItem(`repack_validades_${companyId}`, JSON.stringify(remaining));
    } catch (_) {}
    setConfirmDeleteValidadeId(null);
    pushWifiChannelDelete('repack_validades', docId, companyId).catch(() => {});
    repackValidadesRepo.delete(docId, companyId).catch(e => {
      console.warn('[RepackValidades] Delete em background:', e);
    });
  };

  const getDaysRemaining = (expDate: string) => {
    if (!expDate) return 0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const exp = new Date(expDate + 'T00:00:00');
    return Math.round((exp.getTime() - today.getTime()) / 86400000);
  };

  const getStatusLabelAndStyles = (days: number) => {
    if (days < 0) return { label: '⛔ VENCIDO', text: 'text-[#ef4444]', bg: 'bg-[#ef4444]/10 border-[#ef4444]/20' };
    if (days <= 30) return { label: '🔴 CRÍTICO', text: 'text-[#ef4444]', bg: 'bg-[#ef4444]/10 border-[#ef4444]/20' };
    if (days <= 45) return { label: '🟠 ATENÇÃO', text: 'text-[#f5a623]', bg: 'bg-[#f5a623]/10 border-[#f5a623]/20' };
    if (days <= 60) return { label: '🟡 ALERTA', text: 'text-[#eab308]', bg: 'bg-[#eab308]/10 border-[#eab308]/20' };
    return { label: '🟢 OK', text: 'text-[#22c55e]', bg: 'bg-[#22c55e]/10 border-[#22c55e]/20' };
  };

  const filteredRepackRows = useMemo(() => {
    return filterHistoryForUser<RepackRow>(repackRows, user);
  }, [repackRows, user]);

  const todayRepackRows = useMemo(() => {
    const today = new Date().toLocaleDateString('pt-BR');
    const todayISOLocal = getLocalDateISO();
    return repackRows.filter(r => {
      if (!r) return false;
      const dateMatch = r.dataISO === todayISOLocal || r.data === today || (r.data && r.data.includes(today));
      if (!dateMatch) return false;
      return !r.operador || matchesOperadorFilter(r.operador, user.nome);
    });
  }, [repackRows, user.nome]);

  const todayStats = useMemo(() => {
    const lancamentos = todayRepackRows.length;
    const caixas = todayRepackRows.reduce((sum, r) => sum + (r.quantidade || 0), 0);
    const metasBatidas = todayRepackRows.filter(r => r.resultado?.includes('BATIDA')).length;
    return { lancamentos, caixas, metasBatidas };
  }, [todayRepackRows]);

  // Sincronização do Cronômetro de Produção Real do Repack
  useEffect(() => {
    setActiveTimerState(loadActiveTimerState(empresaId, user.nome || 'Operador'));
    setProductionSessions(loadProductionSessionsLocal(empresaId));
    fetchProductionSessionsSynced(empresaId)
      .then(synced => setProductionSessions(synced))
      .catch(() => {});

    const handleProdSync = () => {
      setActiveTimerState(loadActiveTimerState(empresaId, user.nome || 'Operador'));
      setProductionSessions(loadProductionSessionsLocal(empresaId));
      setTimerNowMs(Date.now());
    };

    window.addEventListener(REPACK_PRODUCTION_UPDATED_EVENT, handleProdSync);
    window.addEventListener('storage', handleProdSync);
    return () => {
      window.removeEventListener(REPACK_PRODUCTION_UPDATED_EVENT, handleProdSync);
      window.removeEventListener('storage', handleProdSync);
    };
  }, [empresaId, user.nome]);

  // Tick de 1 segundo somente quando a produção estiver em andamento
  useEffect(() => {
    if (activeTimerState.status !== 'running') return;
    setTimerNowMs(Date.now());
    const interval = setInterval(() => {
      setTimerNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [activeTimerState.status]);

  const showTimerFeedback = (msg: string) => {
    setTimerFeedback(msg);
    setTimeout(() => setTimerFeedback(prev => (prev === msg ? null : prev)), 4000);
  };

  const currentSessionSec = useMemo(
    () => getCurrentSessionElapsedSeconds(activeTimerState, timerNowMs),
    [activeTimerState, timerNowMs]
  );

  const currentSessionPausedSec = useMemo(
    () => getCurrentSessionPausedSeconds(activeTimerState, timerNowMs),
    [activeTimerState, timerNowMs]
  );

  const todayISO = useMemo(() => getLocalDateISO(new Date(timerNowMs)), [timerNowMs]);

  const todayConsolidatedProd = useMemo(() => {
    const map = consolidateProductionByDay(productionSessions, {
      activeStates: [activeTimerState],
      nowMs: timerNowMs,
      filterOperador: user.nome
    });
    return map[todayISO] || null;
  }, [productionSessions, activeTimerState, timerNowMs, user.nome, todayISO]);

  const consolidatedTodayNetSec = todayConsolidatedProd?.totalNetSeconds || 0;
  const consolidatedTodayPausedSec = todayConsolidatedProd?.totalPausedSeconds || 0;
  const todayCompletedSessions = useMemo(
    () =>
      productionSessions.filter(
        s => s.dataISO === todayISO && matchesOperadorFilter(s.operador, user.nome)
      ),
    [productionSessions, todayISO, user.nome]
  );

  const liveGoalEval = useMemo(
    () => evaluateDailyRepackGoal(todayStats.caixas, consolidatedTodayNetSec, REPACK_DEFAULT_META_SKU_HORA),
    [todayStats.caixas, consolidatedTodayNetSec]
  );

  const todayRealCxHora = liveGoalEval.ritmoRealSkuHora;

  const handleConfirmTimerAction = async () => {
    const action = pendingTimerConfirm;
    if (!action) return;
    const clickNow = Date.now();
    setPendingTimerConfirm(null);

    if (action === 'start') {
      const next = startRepackProduction(activeTimerState, clickNow);
      setActiveTimerState(next);
      setTimerNowMs(clickNow);
      saveActiveTimerState(next);
      showTimerFeedback('Produção de Repack iniciada! Relógio contando.');
    } else if (action === 'pause') {
      const next = pauseRepackProduction(activeTimerState, clickNow);
      setActiveTimerState(next);
      setTimerNowMs(clickNow);
      saveActiveTimerState(next);
      showTimerFeedback('Produção pausada. Tempo em outras demandas não afetará seu SKU/h.');
    } else if (action === 'resume') {
      const next = resumeRepackProduction(activeTimerState, clickNow);
      setActiveTimerState(next);
      setTimerNowMs(clickNow);
      saveActiveTimerState(next);
      showTimerFeedback('Produção retomada! Relógio voltou a contar.');
    } else if (action === 'finish') {
      const { session, nextState } = finishRepackProduction(activeTimerState, clickNow);
      setActiveTimerState(nextState);
      setTimerNowMs(clickNow);
      saveActiveTimerState(nextState);
      if (session) {
        const updated = await saveProductionSession(session);
        setProductionSessions(updated);

        const dayKey = getLocalDateISO(new Date(clickNow));
        const consolidatedAfter = consolidateProductionByDay(updated, {
          nowMs: clickNow,
          filterOperador: user.nome
        });
        const dayAfter = consolidatedAfter[dayKey];
        const totalNetSecAfter = dayAfter?.totalNetSeconds ?? session.netSeconds;
        const evalResult = evaluateDailyRepackGoal(
          todayStats.caixas,
          totalNetSecAfter,
          REPACK_DEFAULT_META_SKU_HORA
        );

        setFinishGoalResult({
          ...evalResult,
          sessionNetSeconds: session.netSeconds,
          totalPausedSecondsToday: dayAfter?.totalPausedSeconds ?? Math.floor(session.pausedTotalMs / 1000),
          sessionsCountToday: dayAfter?.sessionsCount ?? 1
        });

        if (evalResult.atingiuMeta) {
          showTimerFeedback(
            `Produção finalizada! Meta diária atingida: ${evalResult.ritmoRealSkuHora.toFixed(1)} SKU/hora (Meta: ${REPACK_DEFAULT_META_SKU_HORA} SKU/hora).`
          );
        } else {
          showTimerFeedback(
            `Produção finalizada (+${formatSecondsToClock(session.netSeconds)}). Ritmo de hoje: ${evalResult.ritmoRealSkuHora.toFixed(1)} / ${REPACK_DEFAULT_META_SKU_HORA} SKU/hora.`
          );
        }
      }
    }
  };

  // Custom Date Range & Export Modal State
  const [filterStartDate, setFilterStartDate] = useState<string>('');
  const [filterEndDate, setFilterEndDate] = useState<string>('');
  const [showExportModal, setShowExportModal] = useState<boolean>(false);

  const dateFilteredRepackRows = useMemo(() => {
    if (!filterStartDate && !filterEndDate) return filteredRepackRows;
    return filteredRepackRows.filter(r => {
      const rawDate = r.dataISO || r.data;
      return isDateWithinInterval(rawDate, filterStartDate, filterEndDate);
    });
  }, [filteredRepackRows, filterStartDate, filterEndDate]);

  const groupedHistoryEntries = useMemo(() => {
    const grouped = dateFilteredRepackRows.reduce((acc, r) => {
      const key = r.dataISO || (r.data ? r.data.split('/').reverse().join('-') : 'sem-data');
      if (!acc[key]) acc[key] = [];
      acc[key].push(r);
      return acc;
    }, {} as Record<string, RepackRow[]>);
    return Object.entries(grouped) as [string, RepackRow[]][];
  }, [dateFilteredRepackRows]);

  const formatRepackForExcel = (rows: RepackRow[]) => {
    return rows.map(r => ({
      'Data': r.data || (r.dataISO ? r.dataISO.split('-').reverse().join('/') : '-'),
      'Embalagem': r.embalagem || '-',
      'Caixas Reembaladas': Number(r.quantidade || r.caixas || r.caixasReembaladas || 0),
      'Início': r.inicio || '-',
      'Fim': r.fim || '-',
      'Duração': r.duracao || '-',
      'Meta Unitária': r.meta || '-',
      'Resultado': r.resultado || '-',
      'Operador': r.operador || '-',
      'Motivo Desvio': r.motivoNaoBaterMeta || '-',
      'Tratativa Gestor': r.tratativaGestor || '-'
    }));
  };

  const getRepackExtraSummary = (rows: RepackRow[]) => {
    const totalCaixas = rows.reduce((s, r) => s + Number(r.quantidade || r.caixas || 0), 0);
    const batidas = rows.filter(r => (r.resultado || '').includes('BATIDA')).length;
    const perc = rows.length > 0 ? Math.round((batidas / rows.length) * 100) : 0;
    return [
      { label: 'Total Caixas', value: totalCaixas },
      { label: 'Aderência Meta', value: `${perc}% (${batidas}/${rows.length})` }
    ];
  };

  const vFilteredProducts = useMemo(() => {
    const q = vProdutoBusca.toLowerCase().trim();
    if (!q) return PRODUCTS.slice(0, 10);
    return PRODUCTS.filter(p => {
      return String(p.codigo).includes(q) || p.descricao.toLowerCase().includes(q);
    }).slice(0, 10);
  }, [vProdutoBusca]);

  const handleVSelectProd = (p: { codigo: number, descricao: string }) => {
    setVSelectedProd(p);
    setVProdutoBusca(p.descricao);
    setVShowDropdown(false);
  };

  return (
    <div className="flex flex-col gap-6">
      
      {/* Top Header bar with Metadata */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3.5 sm:p-4 bg-white dark:bg-[#11151c] border border-slate-200 dark:border-[#222d3a] rounded-xl w-full shadow-xs">
        <div className="flex items-center gap-2">
          <span className="font-sans font-black text-xs sm:text-sm tracking-widest text-blue-600 dark:text-[#f5a623] uppercase flex items-center gap-2">
            ♻️ REPACK TIMER — PRODUTIVIDADE
          </span>
        </div>
        <div className="text-xs text-slate-500 dark:text-[#6a7d92] tracking-wider font-semibold">
          META: <strong className="text-blue-600 dark:text-[#f5a623] font-mono">{REPACK_DEFAULT_META_SKU_HORA} SKU/HORA</strong>
        </div>
      </div>

      {/* CONTROLE OFICIAL DE PRODUÇÃO REAL (INICIAR/FINALIZAR + PAUSA/RETOMAR) */}
      <div className={`rounded-2xl border p-4 sm:p-5 transition-all shadow-sm ${
        activeTimerState.status === 'running'
          ? 'bg-emerald-950/20 border-emerald-500/50'
          : activeTimerState.status === 'paused'
          ? 'bg-amber-950/20 border-amber-500/50'
          : 'bg-white dark:bg-[#11151c] border-slate-200 dark:border-[#222d3a]'
      }`}>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Status + Relógios */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 min-w-0">
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <div className={`w-11 h-11 rounded-xl border shrink-0 flex items-center justify-center ${
                activeTimerState.status === 'running'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                  : activeTimerState.status === 'paused'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                  : 'bg-slate-100 dark:bg-[#151b23] border-slate-200 dark:border-[#222d3a] text-slate-500 dark:text-[#6a7d92]'
              }`}>
                <Clock className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-[#6a7d92]">
                    Cronômetro de Produção Repack
                  </span>
                  {activeTimerState.status === 'running' && (
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[10px] font-black uppercase">
                      <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                      </span>
                      Em Produção
                    </span>
                  )}
                  {activeTimerState.status === 'paused' && (
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-400 text-[10px] font-black uppercase">
                      ⏸ Pausado (Outras Demandas)
                    </span>
                  )}
                  {activeTimerState.status === 'idle' && (
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#151b23] border border-slate-200 dark:border-[#222d3a] text-slate-500 dark:text-[#6a7d92] text-[10px] font-bold uppercase">
                      Aguardando Início
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-baseline gap-2.5 sm:gap-4 mt-2">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-[10px] font-bold uppercase text-slate-400 dark:text-[#6a7d92]">Sessão:</span>
                    <span
                      data-testid="repack-session-clock"
                      className={`font-mono text-xl sm:text-3xl font-black tracking-wider ${
                        activeTimerState.status === 'running'
                          ? 'text-emerald-500 dark:text-emerald-400'
                          : activeTimerState.status === 'paused'
                          ? 'text-amber-500 dark:text-amber-400'
                          : 'text-slate-700 dark:text-snow'
                      }`}
                    >
                      {formatSecondsToClock(currentSessionSec)}
                    </span>
                  </div>

                  <div className="flex items-baseline gap-1.5 sm:pl-3 sm:border-l sm:border-slate-200 dark:sm:border-[#222d3a] flex-wrap">
                    <span className="text-[10px] font-bold uppercase text-slate-400 dark:text-[#6a7d92]">Consolidado:</span>
                    <span className="font-mono text-sm sm:text-base font-black text-blue-600 dark:text-[#f5a623]">
                      {formatSecondsToClock(consolidatedTodayNetSec)}
                    </span>
                  </div>

                  {(consolidatedTodayPausedSec > 0 || currentSessionPausedSec > 0) && (
                    <div className="flex items-baseline gap-1.5 sm:pl-3 sm:border-l sm:border-slate-200 dark:sm:border-[#222d3a]">
                      <span className="text-[10px] font-bold uppercase text-slate-400 dark:text-[#6a7d92]">Pausa Hoje:</span>
                      <span className="font-mono text-xs font-bold text-amber-500">
                        {formatSecondsToClock(consolidatedTodayPausedSec)}
                      </span>
                    </div>
                  )}

                  <div className="col-span-2 sm:col-span-1 flex items-baseline gap-1.5 sm:pl-3 sm:border-l sm:border-slate-200 dark:sm:border-[#222d3a] flex-wrap">
                    <span className="text-[10px] font-bold uppercase text-slate-400 dark:text-[#6a7d92]">Ritmo Hoje:</span>
                    <span
                      className={`font-mono text-sm font-black ${
                        liveGoalEval.atingiuMeta
                          ? 'text-emerald-500 dark:text-emerald-400'
                          : consolidatedTodayNetSec > 0
                          ? 'text-amber-500 dark:text-amber-400'
                          : 'text-slate-500 dark:text-[#6a7d92]'
                      }`}
                    >
                      {liveGoalEval.ritmoRealSkuHora.toFixed(1)}/{REPACK_DEFAULT_META_SKU_HORA} sku/h
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 dark:text-[#6a7d92]">
                      ({todayStats.caixas} cx)
                    </span>
                  </div>
                </div>

                {activeTimerState.status !== 'idle' && (
                  <p className="text-[11px] text-slate-500 dark:text-[#6a7d92] mt-1.5">
                    Início da sessão atual: <strong className="font-mono text-slate-700 dark:text-slate-300">{activeTimerState.sessionStartTimeStr}</strong>
                    {activeTimerState.dataISO !== todayISO && (
                      <span className="ml-2 text-amber-400 font-bold">
                        (Sessão aberta em {activeTimerState.dataISO.split('-').reverse().join('/')})
                      </span>
                    )}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* OS 2 BOTÕES EXIGIDOS: INICIAR/FINALIZAR PRODUÇÃO e PAUSA/RETOMAR PRODUÇÃO */}
          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 sm:gap-3 w-full lg:w-auto shrink-0">
            {/* BOTÃO 1: Iniciar Produção <-> Finalizar Produção */}
            <button
              type="button"
              onClick={() =>
                setPendingTimerConfirm(activeTimerState.status === 'idle' ? 'start' : 'finish')
              }
              className={`px-3 sm:px-5 py-3 min-h-[44px] rounded-xl font-black text-[11px] sm:text-xs uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition-all shadow-md ${
                activeTimerState.status === 'idle'
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400/50'
                  : 'bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/50'
              }`}
            >
              {activeTimerState.status === 'idle' ? (
                <>
                  <Play className="w-4 h-4 fill-current shrink-0" />
                  <span>Iniciar Produção</span>
                </>
              ) : (
                <>
                  <Square className="w-4 h-4 fill-current shrink-0" />
                  <span>Finalizar Produção</span>
                </>
              )}
            </button>

            {/* BOTÃO 2: Pausa <-> Retomar Produção */}
            <button
              type="button"
              disabled={activeTimerState.status === 'idle'}
              onClick={() =>
                setPendingTimerConfirm(activeTimerState.status === 'paused' ? 'resume' : 'pause')
              }
              title={
                activeTimerState.status === 'idle'
                  ? 'Inicie a produção primeiro para utilizar a pausa'
                  : activeTimerState.status === 'paused'
                  ? 'Retomar contagem de produção de Repack'
                  : 'Pausar cronômetro para cumprir outras demandas sem afetar cx/h'
              }
              className={`px-3 sm:px-5 py-3 min-h-[44px] rounded-xl font-black text-[11px] sm:text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-md ${
                activeTimerState.status === 'idle'
                  ? 'bg-slate-200 dark:bg-[#151b23] text-slate-400 dark:text-[#6a7d92] border border-slate-300 dark:border-[#222d3a] opacity-60 cursor-not-allowed shadow-none'
                  : activeTimerState.status === 'paused'
                  ? 'bg-blue-600 hover:bg-blue-500 text-white border border-blue-400/50 cursor-pointer animate-pulse'
                  : 'bg-amber-500 hover:bg-amber-400 text-slate-950 border border-amber-300/60 cursor-pointer'
              }`}
            >
              {activeTimerState.status === 'paused' ? (
                <>
                  <Play className="w-4 h-4 fill-current shrink-0" />
                  <span>Retomar Produção</span>
                </>
              ) : (
                <>
                  <Pause className="w-4 h-4 fill-current shrink-0" />
                  <span>Pausa</span>
                </>
              )}
            </button>
          </div>
        </div>

        {timerFeedback && (
          <div className="mt-3 px-3.5 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-500 dark:text-emerald-300 text-xs font-bold flex items-center gap-2">
            <CheckCircle className="w-4 h-4 shrink-0" />
            <span>{timerFeedback}</span>
          </div>
        )}
      </div>

      {/* Standard Operating Procedure (POP / SOP) Banner for Operator */}
      <SopBannerViewer operation="repack" operationName="Repack" />

      <div className="ptabs border-b border-[#222d3a] flex flex-col lg:flex-row lg:items-center justify-between gap-2 pb-2">
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-1.5 sm:gap-2 w-full lg:w-auto">
          <button 
            onClick={() => setActiveTab('form')}
            className={`ptab py-2 px-3 sm:px-5 min-h-[40px] rounded-lg sm:rounded-none font-sans font-bold text-[11px] sm:text-xs uppercase cursor-pointer relative flex items-center justify-center ${activeTab === 'form' ? 'text-[#f5a623] bg-[#f5a623]/10 sm:bg-transparent border-b-2 border-b-[#f5a623]' : 'text-[#6a7d92] hover:text-[#e8eef5] bg-[#151b23]/40 sm:bg-transparent'}`}
          >
            ⚙ Registrar
          </button>
          <button 
            onClick={() => setActiveTab('stats')}
            className={`ptab py-2 px-3 sm:px-5 min-h-[40px] rounded-lg sm:rounded-none font-sans font-bold text-[11px] sm:text-xs uppercase cursor-pointer relative flex items-center justify-center ${activeTab === 'stats' ? 'text-[#f5a623] bg-[#f5a623]/10 sm:bg-transparent border-b-2 border-b-[#f5a623]' : 'text-[#6a7d92] hover:text-[#e8eef5] bg-[#151b23]/40 sm:bg-transparent'}`}
          >
            📊 Produtividade
          </button>
          <button 
            onClick={() => setActiveTab('hist')}
            className={`ptab py-2 px-3 sm:px-5 min-h-[40px] rounded-lg sm:rounded-none font-sans font-bold text-[11px] sm:text-xs uppercase cursor-pointer relative flex items-center justify-center gap-1.5 ${activeTab === 'hist' ? 'text-[#f5a623] bg-[#f5a623]/10 sm:bg-transparent border-b-2 border-b-[#f5a623]' : 'text-[#6a7d92] hover:text-[#e8eef5] bg-[#151b23]/40 sm:bg-transparent'}`}
          >
            <span>📋 Histórico</span>
            <span className="px-2 py-0.5 rounded-full bg-[#151b23] border border-[#222d3a] text-[10px] text-snow shrink-0">
              {isDataLoading && dateFilteredRepackRows.length === 0 ? '...' : dateFilteredRepackRows.length}
            </span>
          </button>
          <button 
            onClick={() => setActiveTab('validade')}
            className={`ptab py-2 px-3 sm:px-5 min-h-[40px] rounded-lg sm:rounded-none font-sans font-bold text-[11px] sm:text-xs uppercase cursor-pointer relative flex items-center justify-center gap-1.5 ${activeTab === 'validade' ? 'text-[#f5a623] bg-[#f5a623]/10 sm:bg-transparent border-b-2 border-b-[#f5a623]' : 'text-[#6a7d92] hover:text-[#e8eef5] bg-[#151b23]/40 sm:bg-transparent'}`}
          >
            <span className="truncate">📅 Validade</span>
            <span className="px-2 py-0.5 rounded-full bg-[#151b23] border border-[#222d3a] text-[10px] text-snow shrink-0">{repackValidades.length}</span>
          </button>

          {activeTab === 'raci' && (
            <button 
              type="button"
              className="ptab py-2 px-3 sm:px-5 min-h-[40px] font-sans font-bold text-xs uppercase cursor-pointer relative text-[#f5a623] border-b-2 border-b-[#f5a623]"
            >
              👥 Matriz RACI
            </button>
          )}
          {activeTab === 'pop' && (
            <button 
              type="button"
              className="ptab py-2 px-3 sm:px-5 min-h-[40px] font-sans font-bold text-xs uppercase cursor-pointer relative text-[#f5a623] border-b-2 border-b-[#f5a623]"
            >
              📄 Procedimento POP
            </button>
          )}
          {activeTab === 'lup' && (
            <button 
              type="button"
              className="ptab py-2 px-3 sm:px-5 min-h-[40px] font-sans font-bold text-xs uppercase cursor-pointer relative text-[#f5a623] border-b-2 border-b-[#f5a623]"
            >
              ⚠️ Lição LUP
            </button>
          )}
        </div>

        {/* BOTÃO EXPORTAR POR PERÍODO PERSONALIZADO */}
        <button
          type="button"
          onClick={() => setShowExportModal(true)}
          className="w-full sm:w-auto px-3.5 py-2 min-h-[40px] rounded-lg bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-slate-950 font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer border border-amber-400 shrink-0 lg:ml-auto"
          title="Exportar dados de Repack escolhendo datas personalizadas"
        >
          <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
          <span>Exportar por Período</span>
        </button>
      </div>

      {activeTab === 'stats' && (
        <div className="g-card p-6 flex flex-col gap-6 bg-gradient-to-br from-[#11151c] to-[#151b23] border border-[#222d3a]">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
            <div>
              <h3 className="font-sans font-black text-lg text-[#f5a623] uppercase tracking-wide flex items-center gap-2">
                <BarChart2 className="w-5 h-5" /> Minha Produtividade de Hoje
              </h3>
              <p className="text-xs text-[#6a7d92] mt-1">
                Visão em tempo real das suas atividades registradas no turno de {new Date().toLocaleDateString('pt-BR')}.
              </p>
            </div>
            <div className="text-[10px] text-[#6a7d92] font-mono font-bold bg-[#151b23] border border-[#222d3a] px-3 py-1.5 rounded-lg">
              OPERADOR: {user.nome}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-[#151b23] border border-[#222d3a] rounded-xl p-4 flex items-center gap-4">
              <div className="p-3 rounded-lg bg-[#f5a623]/10 text-[#f5a623]">
                <TrendingUp className="w-5 h-5" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-[#6a7d92] block tracking-wider">Lançamentos</span>
                <span className="text-xl font-bold text-snow font-mono">
                  {todayStats.lancamentos}
                </span>
              </div>
            </div>

            <div className="bg-[#151b23] border border-[#222d3a] rounded-xl p-4 flex items-center gap-4">
              <div className="p-3 rounded-lg bg-indigo-500/10 text-indigo-400">
                <Award className="w-5 h-5" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-[#6a7d92] block tracking-wider">Caixas Reembaladas</span>
                <span className="text-xl font-bold text-snow font-mono">
                  {todayStats.caixas} cx
                </span>
              </div>
            </div>

            <div className="bg-[#151b23] border border-[#222d3a] rounded-xl p-4 flex items-center gap-4">
              <div className="p-3 rounded-lg bg-emerald-500/10 text-emerald-400">
                <CheckCircle className="w-5 h-5" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-[#6a7d92] block tracking-wider">Metas Batidas</span>
                <span className="text-xl font-bold text-snow font-mono">
                  {todayStats.metasBatidas}
                </span>
              </div>
            </div>

            <div className="bg-[#151b23] border border-[#222d3a] rounded-xl p-4 flex items-center gap-4">
              <div className="p-3 rounded-lg bg-cyan-500/10 text-cyan-400">
                <Clock className="w-5 h-5" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-[#6a7d92] block tracking-wider">Produção Consolidada</span>
                <span className="text-xl font-bold text-snow font-mono">
                  {formatSecondsToClock(consolidatedTodayNetSec)}
                </span>
                <span className="text-[10px] text-cyan-400 font-mono font-bold block">
                  {consolidatedTodayNetSec > 0 ? `${todayRealCxHora.toFixed(1)} cx/h reais` : 'Sem cronômetro hoje'}
                </span>
              </div>
            </div>
          </div>

          {/* Sessões de Cronômetro Consolidadas Hoje */}
          {(todayCompletedSessions.length > 0 || activeTimerState.status !== 'idle') && (
            <div className="bg-[#151b23]/70 border border-[#222d3a] rounded-xl p-4 flex flex-col gap-2.5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h4 className="text-xs font-bold text-[#f5a623] uppercase tracking-wider flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5" /> Sessões de Produção Consolidadas Hoje ({todayCompletedSessions.length + (activeTimerState.status !== 'idle' ? 1 : 0)})
                </h4>
                <span className="text-[11px] font-mono text-[#6a7d92]">
                  Pausa total descontada: <strong className="text-amber-400">{formatSecondsToClock(consolidatedTodayPausedSec)}</strong>
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {activeTimerState.status !== 'idle' && (
                  <div className="px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs font-mono text-emerald-300 flex items-center gap-2">
                    <span className="font-bold">Atual:</span>
                    <span>{activeTimerState.sessionStartTimeStr} → {activeTimerState.status === 'paused' ? 'Pausado' : 'Em andamento'}</span>
                    <span className="font-black">({formatSecondsToClock(currentSessionSec)})</span>
                  </div>
                )}
                {todayCompletedSessions.map((sess, i) => (
                  <div key={sess.id || i} className="px-3 py-1.5 rounded-lg bg-[#11151c] border border-[#222d3a] text-xs font-mono text-snow flex items-center gap-2">
                    <span className="text-[#6a7d92] font-bold">#{todayCompletedSessions.length - i}:</span>
                    <span>{sess.startTimeStr} → {sess.endTimeStr}</span>
                    <span className="text-emerald-400 font-black">({formatSecondsToClock(sess.netSeconds)})</span>
                    {sess.pausedTotalMs > 0 && (
                      <span className="text-[10px] text-amber-400">
                        [-{formatSecondsToClock(Math.floor(sess.pausedTotalMs / 1000))} pausa]
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-col gap-3">
            <h4 className="text-xs font-bold text-[#6a7d92] uppercase tracking-wider">Histórico Detalhado de Hoje</h4>
            {todayRepackRows.length === 0 ? (
              <div className="text-center py-6 border border-dashed border-[#222d3a] rounded-xl text-xs text-[#6a7d92]">
                Nenhuma atividade registrada por você hoje ainda. Use a aba "Registrar" para começar!
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-[#a0aec0]">
                  <thead>
                    <tr className="border-b border-[#222d3a] text-[#6a7d92] uppercase text-[10px] font-bold tracking-wider">
                      <th className="py-2.5 px-3">Embalagem</th>
                      <th className="py-2.5 px-3">Quantidade</th>
                      <th className="py-2.5 px-3">Início / Fim</th>
                      <th className="py-2.5 px-3">Duração</th>
                      <th className="py-2.5 px-3">Resultado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#222d3a]">
                    {todayRepackRows.map((r, idx) => (
                        <tr key={r._docId || idx} className="hover:bg-[#151b23]/30 transition-colors">
                          <td className="py-3 px-3 font-bold text-snow">{r.embalagem}</td>
                          <td className="py-3 px-3 font-mono">{r.quantidade} cx</td>
                          <td className="py-3 px-3 font-mono text-[#6a7d92]">{r.inicio} - {r.fim}</td>
                          <td className="py-3 px-3 font-mono">{r.duracao}</td>
                          <td className="py-3 px-3">
                            <div className="flex flex-col gap-1">
                              <span className={`w-fit px-2 py-0.5 rounded-md font-bold text-[10px] ${
                                r.resultado?.includes('BATIDA') 
                                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' 
                                  : 'bg-red-500/10 text-red-400 border border-red-500/20'
                              }`}>
                                {r.resultado}
                              </span>
                              {r.motivoNaoBaterMeta && (
                                <span className="text-[10px] text-amber-500/90 font-medium">
                                  Motivo: {r.motivoNaoBaterMeta}
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'form' && (
        <div className="g-card p-4 sm:p-6 flex flex-col gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#222d3a] pb-3">
            <h3 className="font-sans font-bold text-sm tracking-wider uppercase text-[#f5a623]">Configurar Lançamento</h3>
            <div className="flex items-center gap-1.5 text-[9px] text-[#22c55e] font-black uppercase tracking-wider bg-[#22c55e]/5 px-2.5 py-1 rounded-lg border border-[#22c55e]/15 w-fit">
              <span className="relative flex h-1.5 w-1.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-500"></span>
              </span>
              Salvo automaticamente
            </div>
          </div>

          {draftRestored && (
            <div className="flex items-center justify-between gap-3 bg-amber-500/10 border border-amber-500/25 px-4 py-3 rounded-xl text-xs text-amber-300">
              <div className="flex items-center gap-2 font-medium">
                <span>⚡ Dados anteriores restaurados do rascunho salvo!</span>
              </div>
              <button 
                type="button"
                onClick={() => {
                  setQuantidade(1);
                  setInicio('');
                  setFim('');
                  setEmbalagem(REPACK_EMBALAGENS[0].nome);
                  setDraftRestored(false);
                  localStorage.removeItem(draftKey);
                }}
                className="text-[9px] uppercase font-black tracking-wider text-amber-400 hover:text-amber-300 transition-colors cursor-pointer shrink-0"
              >
                Limpar formulário
              </button>
            </div>
          )}
          
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] font-bold tracking-widest text-[#6a7d92] uppercase">Embalagem</label>
              <select 
                value={embalagem}
                onChange={e => setEmbalagem(e.target.value)}
                className="g-input bg-[#151b23] border-[#1c2530]"
              >
                {REPACK_EMBALAGENS.map((e) => (
                  <option key={e.nome} value={e.nome}>{e.nome} (meta: {e.meta})</option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] font-bold tracking-widest text-[#6a7d92] uppercase">Quantidade Reembalada (Caixas)</label>
              <input 
                type="number"
                min={1}
                placeholder="Ex: 5"
                value={quantidade}
                onChange={e => {
                  const val = e.target.value;
                  setQuantidade(val === '' ? '' : Math.max(1, parseInt(val) || 1));
                }}
                className="g-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] font-bold tracking-widest text-[#6a7d92] uppercase">Hora Inicial</label>
              <div className="flex gap-2">
                <input 
                  type="time"
                  step={1}
                  value={inicio}
                  onChange={e => setInicio(e.target.value)}
                  className="g-input flex-1 font-mono"
                />
                <button 
                  type="button" 
                  onClick={() => setInicio(nowHHMMSS())}
                  className="px-3.5 min-h-[42px] border border-[#222d3a] hover:border-[#6a7d92] bg-[#151b23] rounded-lg text-xs font-bold text-[#f5a623] cursor-pointer shrink-0 flex items-center justify-center"
                >
                  ⏱ Agora
                </button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] font-bold tracking-widest text-[#6a7d92] uppercase">Hora Final</label>
              <div className="flex gap-2">
                <input 
                  type="time"
                  step={1}
                  value={fim}
                  onChange={e => setFim(e.target.value)}
                  className="g-input flex-1 font-mono"
                />
                <button 
                  type="button" 
                  onClick={() => setFim(nowHHMMSS())}
                  className="px-3.5 min-h-[42px] border border-[#222d3a] hover:border-[#6a7d92] bg-[#151b23] rounded-lg text-xs font-bold text-[#f5a623] cursor-pointer shrink-0 flex items-center justify-center"
                >
                  ⏱ Agora
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:gap-4 p-3.5 sm:p-4 bg-[#151b23]/50 border border-[#222d3a] rounded-xl">
            <div className="flex flex-col justify-center">
              <span className="text-[9px] uppercase font-bold text-[#6a7d92] tracking-wider">Tempo Total Gasto</span>
              <span className="font-mono text-2xl sm:text-3xl font-black text-snow mt-1">{duracao}</span>
            </div>
            <div className="flex flex-col justify-center text-right">
              <span className="text-[9px] uppercase font-bold text-[#6a7d92] tracking-wider block text-right">Status de Produtividade</span>
              <span className={`font-sans font-black text-sm sm:text-lg tracking-wider mt-1 block ${statusMeta.includes('BATIDA') ? 'text-[#22c55e]' : 'text-[#ef4444]'}`}>
                {statusMeta}
              </span>
            </div>
          </div>

          {statusMeta.includes('ACIMA') && (
            <div className="flex flex-col gap-1.5 p-4 bg-[#ef4444]/5 border border-[#ef4444]/20 rounded-xl animate-fadeIn">
              <label className="text-[10px] font-bold tracking-widest text-red-400 uppercase flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5" /> Motivo de Não Bater a Meta *
              </label>
              <input 
                type="text"
                placeholder="Ex: Embalagem danificada, queda de energia, ajuste de máquina..."
                value={motivoNaoBaterMeta}
                onChange={e => setMotivoNaoBaterMeta(e.target.value)}
                className="g-input border-red-500/30 focus:border-red-500"
              />
            </div>
          )}

          {(activeTimerState.status !== 'idle' || todayCompletedSessions.length > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-blue-500/10 border border-blue-500/25 text-xs">
              <span className="text-blue-300 font-medium">
                {activeTimerState.status !== 'idle'
                  ? `Cronômetro ativo iniciado às ${activeTimerState.sessionStartTimeStr}`
                  : `Última sessão concluída hoje: ${todayCompletedSessions[0].startTimeStr} → ${todayCompletedSessions[0].endTimeStr}`}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (activeTimerState.status !== 'idle' && activeTimerState.sessionStartTimeStr) {
                    setInicio(activeTimerState.sessionStartTimeStr);
                    setFim(nowHHMMSS());
                  } else if (todayCompletedSessions[0]) {
                    setInicio(todayCompletedSessions[0].startTimeStr);
                    setFim(todayCompletedSessions[0].endTimeStr);
                  }
                }}
                className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold text-[11px] cursor-pointer"
              >
                ⏱ Puxar Horário do Cronômetro
              </button>
            </div>
          )}

          {formNotice && (
            <div
              className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
                formNotice.type === 'error'
                  ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                  : formNotice.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-blue-500/10 border-blue-500/30 text-blue-300'
              }`}
            >
              <span>{formNotice.text}</span>
              <button
                type="button"
                onClick={() => setFormNotice(null)}
                className="text-xs underline cursor-pointer shrink-0"
              >
                Fechar
              </button>
            </div>
          )}

          <button 
            type="button"
            disabled={registering || !inicio || !fim || quantidade === '' || quantidade < 1 || (statusMeta.includes('ACIMA') && !motivoNaoBaterMeta.trim())}
            onClick={handleRegister}
            className="w-full py-4 text-sm font-sans font-bold uppercase tracking-widest text-[#07090d] bg-gradient-to-br from-[#f5a623] to-[#d4780a] hover:shadow-[0_4px_16px_rgba(245,166,35,0.25)] rounded-xl disabled:opacity-50 cursor-pointer"
          >
            {registering ? 'Registrando dados...' : '✅ REGISTRAR PRODUTIVIDADE'}
          </button>
        </div>
      )}

      {activeTab === 'hist' && (
        <div className="flex flex-col gap-3">
          <HistoryRestrictionNotice user={user} />

          {/* BARRA DE FILTRO DE DATA E EXPORTAÇÃO */}
          <CustomDateFilterBar
            startDate={filterStartDate}
            endDate={filterEndDate}
            onStartDateChange={setFilterStartDate}
            onEndDateChange={setFilterEndDate}
            onReset={() => { setFilterStartDate(''); setFilterEndDate(''); }}
            onOpenExportModal={() => setShowExportModal(true)}
            totalFiltered={dateFilteredRepackRows.length}
            totalAll={filteredRepackRows.length}
            accentColor="amber"
            label="Filtrar Repack por Período:"
            unitLabel="operações"
            extraStats={`Total: ${dateFilteredRepackRows.reduce((s, r) => s + (r.quantidade || 0), 0)} caixas`}
          />
          {(() => {
            if (isDataLoading && groupedHistoryEntries.length === 0) {
              return (
                <div className="g-card p-12 text-center text-[#6a7d92] flex flex-col items-center justify-center gap-2">
                  <div className="w-6 h-6 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" />
                  <span className="text-xs font-semibold">Carregando histórico do repack...</span>
                </div>
              );
            }

            if (groupedHistoryEntries.length === 0) {
              return <div className="g-card p-12 text-center text-[#6a7d92]">Nenhum repack computado ainda.</div>;
            }

            const totalPages = Math.ceil(groupedHistoryEntries.length / historyPageSize);
            const currentPage = Math.min(historyPage, totalPages);
            const paginatedEntries = groupedHistoryEntries.slice((currentPage - 1) * historyPageSize, currentPage * historyPageSize);

            return (
              <div className="flex flex-col gap-3">
                {paginatedEntries.map(([dateKey, rows]) => {
                  const isOpen = !!expandedDates[dateKey];
                  const batidaCount = rows.filter(r => r.resultado.includes('BATIDA')).length;
                  const totalBoxes = rows.reduce((s, r) => s + (r.quantidade || 0), 0);

                  let formattedDate = dateKey;
                  try {
                    const [y, m, d] = dateKey.split('-');
                    const dt = new Date(Number(y), Number(m) - 1, Number(d));
                    const daysOfWeek = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
                    formattedDate = `${d}/${m}/${y} — ${daysOfWeek[dt.getDay()]}`;
                  } catch (e) {}

                  return (
                    <div key={dateKey} className="g-card overflow-hidden">
                      <div 
                        onClick={() => toggleDateGroup(dateKey)}
                        className="p-4 bg-[#151b23] flex items-center justify-between cursor-pointer select-none gap-4 flex-wrap"
                      >
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="font-sans font-black text-sm text-[#f5a623] tracking-wide">📅 {formattedDate}</span>
                          <span className="text-[10px] bg-[#11151c] border border-[#222d3a] px-2 py-0.5 rounded-full font-bold text-snow">
                            {rows.length} operações
                          </span>
                          {batidaCount === rows.length ? (
                            <span className="text-[9px] bg-[#22c55e]/15 border border-[#22c55e]/25 text-[#22c55e] px-2 py-0.5 rounded-full font-bold">
                              ✓ Tudo Ok ({batidaCount}/{rows.length})
                            </span>
                          ) : (
                            <span className="text-[9px] bg-[#ef4444]/15 border border-[#ef4444]/25 text-[#fca5a5] px-2 py-0.5 rounded-full font-bold">
                              ⚠ {rows.length - batidaCount} acima da meta
                            </span>
                          )}
                          <span className="text-[10px] text-[#6a7d92] font-semibold">
                            📦 {totalBoxes} caixas reembaladas
                          </span>
                        </div>
                        <span className="text-[#6a7d92] text-xs transition-transform" style={{ transform: isOpen ? 'rotate(180deg)' : 'rotate(0)' }}>▼</span>
                      </div>

                      {isOpen && (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-xs min-w-[640px]">
                            <thead>
                              <tr className="bg-[#07090d] border-b border-[#222d3a]">
                                <th className="p-3 text-[#6a7d92] uppercase font-bold tracking-wider">Embalagem</th>
                                <th className="p-3 text-[#6a7d92] uppercase font-bold tracking-wider text-center">Caixas</th>
                                <th className="p-3 text-[#6a7d92] uppercase font-bold tracking-wider">Início</th>
                                <th className="p-3 text-[#6a7d92] uppercase font-bold tracking-wider">Fim</th>
                                <th className="p-3 text-[#6a7d92] uppercase font-bold tracking-wider">Duração</th>
                                <th className="p-3 text-[#6a7d92] uppercase font-bold tracking-wider">Resultado</th>
                                <th className="p-3 text-[#6a7d92] uppercase font-bold tracking-wider text-right">Ação</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#222d3a]">
                              {rows.map((r, i) => (
                                <tr key={r._docId || i} className="hover:bg-[#151b23]/30">
                                  <td className="p-3 font-semibold text-[#f5a623]">{r.embalagem}</td>
                                  <td className="p-3 text-center font-bold">{r.quantidade}</td>
                                  <td className="p-3 font-mono">{r.inicio}</td>
                                  <td className="p-3 font-mono">{r.fim}</td>
                                  <td className="p-3 font-mono text-snow font-bold">{r.duracao}</td>
                                  <td className="p-3 font-sans">
                                    <div className="flex flex-col gap-1">
                                      <span className={`font-black ${r.resultado.includes('BATIDA') ? 'text-[#22c55e]' : 'text-[#ef4444]'}`}>
                                        {r.resultado}
                                      </span>
                                      {r.motivoNaoBaterMeta && (
                                        <span className="text-[10px] text-amber-500/90 font-medium max-w-[180px] break-words">
                                          Motivo: {r.motivoNaoBaterMeta}
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="p-3 text-right">
                                    <div className="flex items-center justify-end gap-1.5">
                                      <button 
                                        onClick={() => handleStartEditRepack(r)}
                                        className="py-1 px-2 bg-blue-500/10 border border-blue-500/30 hover:bg-blue-600 text-blue-400 hover:text-white rounded-md text-[10px] font-bold cursor-pointer transition-all flex items-center gap-1"
                                        title="Editar registro"
                                      >
                                        ✏️ Editar
                                      </button>
                                      <button 
                                        onClick={() => handleDelete(r._docId)}
                                        className="py-1 px-2.5 bg-[#ef4444]/10 border border-[#ef4444]/20 hover:bg-[#ef4444] text-[#fca5a5] hover:text-white rounded-md text-[10px] font-bold cursor-pointer transition-all"
                                        title="Excluir registro"
                                      >
                                        ✕
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}

                {totalPages > 1 && (
                  <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-3 bg-[#11151c] border border-[#222d3a] rounded-xl text-xs mt-2">
                    <span className="text-[#6a7d92] font-medium">
                      Página {currentPage} de {totalPages} ({groupedHistoryEntries.length} datas registradas)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={currentPage <= 1}
                        onClick={() => setHistoryPage(p => Math.max(1, p - 1))}
                        className="px-3 py-1.5 rounded-lg border border-[#222d3a] bg-[#151b23] text-snow font-bold hover:bg-[#1c2530] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-all"
                      >
                        ← Anterior
                      </button>
                      <button
                        type="button"
                        disabled={currentPage >= totalPages}
                        onClick={() => setHistoryPage(p => Math.min(totalPages, p + 1))}
                        className="px-3 py-1.5 rounded-lg border border-[#222d3a] bg-[#151b23] text-snow font-bold hover:bg-[#1c2530] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-all"
                      >
                        Próxima →
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {activeTab === 'validade' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: Form and Critical Items Box */}
          <div className="lg:col-span-5 flex flex-col gap-6">
            {/* Form Side */}
            <div className="g-card p-6 flex flex-col gap-5 rounded-xl">
              <div>
                <h3 className="font-sans font-bold text-sm tracking-widest text-[#f5a623] uppercase flex items-center gap-2">
                  ⚙️ Registrar Validade de Lote
                </h3>
                <p className="text-[10px] text-[#6a7d92] font-semibold mt-1">
                  Garantia de FEFO: cadastre a validade do lote físico das garrafas repactadas.
                </p>
              </div>

              <div className="flex flex-col gap-4">
                {/* Product autocomplete search */}
                <div className="flex flex-col gap-1.5 relative">
                  <label className="text-[10px] font-bold tracking-widest text-[#6a7d92] uppercase">Produto (Código ou Descrição) *</label>
                  <input 
                    type="text"
                    placeholder="Busque pelo produto..."
                    value={vProdutoBusca}
                    onChange={e => {
                      setVProdutoBusca(e.target.value);
                      setVShowDropdown(true);
                      if (vSelectedProd && e.target.value !== vSelectedProd.descricao) {
                        setVSelectedProd(null);
                      }
                    }}
                    onFocus={() => setVShowDropdown(true)}
                    className="g-input"
                  />
                  {vShowDropdown && vProdutoBusca && vFilteredProducts.length > 0 && (
                    <div className="absolute top-[103%] left-0 right-0 bg-white dark:bg-[#182343] border border-slate-200 dark:border-slate-700 shadow-2xl rounded-xl z-50 max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                      {vFilteredProducts.map((p, pIdx) => (
                        <div 
                          key={`repack-prod-${p.codigo}-${pIdx}`}
                          onClick={() => handleVSelectProd(p)}
                          className="p-3 hover:bg-emerald-500/10 dark:hover:bg-emerald-500/20 cursor-pointer text-xs flex items-start gap-2.5 transition-colors"
                        >
                          <span className="font-mono font-black text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded text-[11px] shrink-0 self-start">
                            {p.codigo}
                          </span>
                          <span className="text-slate-800 dark:text-slate-100 font-semibold text-left break-words whitespace-normal leading-snug flex-1">
                            {p.descricao}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Card de confirmação do produto selecionado com descrição completa visível no celular */}
                  {vSelectedProd && (
                    <div className="mt-1 p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-start justify-between gap-2 transition-all">
                      <div className="flex flex-col flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-mono font-bold text-[11px]">
                            SKU: {vSelectedProd.codigo}
                          </span>
                          <span className="text-[10px] uppercase font-bold text-emerald-400">
                            ✓ Produto Selecionado
                          </span>
                        </div>
                        <p className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-1 break-words whitespace-normal leading-snug">
                          {vSelectedProd.descricao}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setVSelectedProd(null);
                          setVProdutoBusca('');
                        }}
                        className="text-slate-400 hover:text-slate-700 dark:hover:text-white p-1 text-xs shrink-0 cursor-pointer"
                        title="Limpar seleção"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </div>

                {/* SKU code show */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] font-bold tracking-widest text-[#6a7d92] uppercase">Código SKU</label>
                  <input 
                    type="text" 
                    readOnly
                    placeholder="Selecione um produto acima"
                    value={vSelectedProd ? vSelectedProd.codigo : ''}
                    className="g-input text-center text-[#f5a623] font-bold font-mono opacity-80"
                  />
                </div>

                {/* Quantidade em unidades input */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] font-bold tracking-widest text-[#6a7d92] uppercase">Quantidade (un) *</label>
                  <input 
                    type="number"
                    min={1}
                    placeholder="Ex: 50"
                    value={vQuantidade}
                    onChange={e => {
                      const val = e.target.value;
                      setVQuantidade(val === '' ? '' : Math.max(1, parseInt(val) || 1));
                    }}
                    className="g-input font-mono font-bold"
                  />
                </div>

                {/* Data de Vencimento / Validade */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] font-bold tracking-widest text-[#6a7d92] uppercase">Data de Validade *</label>
                  <input 
                    type="date"
                    value={vValidade}
                    onChange={e => setVValidade(e.target.value)}
                    className="g-input font-mono h-[42px]"
                  />
                </div>

                {/* Location selection: Repack or Outro */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] font-bold tracking-widest text-[#6a7d92] uppercase">Destino / Localização</label>
                  <select 
                    value={vLocalizacao}
                    onChange={e => setVLocalizacao(e.target.value)}
                    className="g-input"
                  >
                    <option value="repack">Repack</option>
                    <option value="outro">Outro (especificar manual)</option>
                  </select>
                </div>

                {/* Manual name field: if 'outro' is chosen */}
                {vLocalizacao === 'outro' && (
                  <div className="flex flex-col gap-1.5 animate-fadeIn">
                    <label className="text-[10px] font-bold tracking-widest text-[#f5a623] uppercase">Especificar Localização Manual *</label>
                    <input 
                      type="text"
                      value={vNomeManual}
                      onChange={e => setVNomeManual(e.target.value)}
                      placeholder="Digite o nome do local ou detalhe..."
                      className="g-input border-[#f5a623]/40 focus:border-[#f5a623]"
                    />
                  </div>
                )}

                <button 
                  type="button"
                  disabled={vRegistering || !vValidade || !vSelectedProd || vQuantidade === '' || vQuantidade < 1 || (vLocalizacao === 'outro' && !vNomeManual.trim())}
                  onClick={handleVRegister}
                  className="w-full mt-2 py-3 text-xs font-sans font-bold uppercase tracking-widest text-[#07090d] bg-gradient-to-br from-[#f5a623] to-[#d4780a] hover:shadow-[0_4px_16px_rgba(245,166,35,0.25)] rounded-xl disabled:opacity-50 cursor-pointer transition-all font-sans font-black"
                >
                  {vRegistering ? 'GRAVANDO...' : '💾 GRAVAR VALIDADE DE REPACK'}
                </button>
              </div>
            </div>

            {/* Critical Validades Box (Matches same size) */}
            <div className="g-card p-6 flex flex-col gap-4 rounded-xl border border-dashed border-red-500/30">
              <div>
                <h3 className="font-sans font-bold text-sm tracking-widest text-red-500 uppercase flex items-center gap-2">
                  ⚠️ Lotes Críticos (&le; 60 dias)
                </h3>
                <p className="text-[10px] text-[#6a7d92] font-semibold mt-1">
                  Validades críticas de repack com 30, 45 ou 60 dias restantes para o vencimento.
                </p>
              </div>

              {(() => {
                const criticalRepacks = repackValidades
                  .filter(item => {
                    const days = getDaysRemaining(item.validade);
                    return days >= 0 && days <= 60;
                  })
                  .sort((a, b) => getDaysRemaining(a.validade) - getDaysRemaining(b.validade));

                if (criticalRepacks.length === 0) {
                  return (
                    <div className="p-6 text-center rounded-xl border border-dashed border-[#222d3a] flex flex-col items-center justify-center gap-2 bg-[#151b23]/10">
                      <CheckCircle className="w-6 h-6 text-[#22c55e]/60" />
                      <p className="text-xs text-[#6a7d92] font-semibold">Tudo sob controle!</p>
                      <p className="text-[10px] text-[#6a7d92]/70">Não há lotes com validade crítica (&le; 60 dias).</p>
                    </div>
                  );
                }

                return (
                  <div className="flex flex-col gap-3 max-h-[340px] overflow-y-auto pr-1">
                    {criticalRepacks.map((item, idx) => {
                      const days = getDaysRemaining(item.validade);
                      const statusInfo = getStatusLabelAndStyles(days);
                      return (
                        <div 
                          key={item._docId || idx}
                          className="p-3 bg-red-500/5 hover:bg-red-500/10 border border-red-500/20 hover:border-red-500/40 rounded-xl flex flex-col gap-1.5 transition-all"
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-sans font-bold text-xs text-slate-800 uppercase truncate max-w-[190px]">
                              {item.descricao}
                            </span>
                            <span className={`px-2 py-0.5 border rounded-md font-sans font-black text-[9px] uppercase tracking-wider ${statusInfo.text} ${statusInfo.bg}`}>
                              {statusInfo.label}
                            </span>
                          </div>
                          
                          <div className="flex items-center justify-between text-[10px] text-[#6a7d92] font-semibold">
                            <span>SKU: <strong className="text-slate-800 font-mono">{item.codigo}</strong></span>
                            <span>Qtd: <strong className="text-slate-800 font-mono">{item.quantidade || 0} un</strong></span>
                          </div>

                          <div className="flex items-center justify-between text-[10px] text-[#6a7d92] font-semibold mt-0.5">
                            <span>📍 {item.localizacao}</span>
                            <span>⏳ <strong className="text-slate-800 font-mono">{days} dias restantes</strong></span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          </div>

          {/* List Side */}
          <div className="lg:col-span-7 flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-sans font-black text-[#6a7d92] uppercase tracking-wider">
                Lotes de Repack Ativos ({repackValidades.length})
              </span>
            </div>

            {repackValidades.length === 0 ? (
              <div className="g-card p-8 text-center rounded-xl flex flex-col items-center justify-center gap-2">
                <AlertCircle className="w-8 h-8 text-[#6a7d92]/60" />
                <p className="text-xs text-[#6a7d92] font-semibold">Nenhum lote de repack cadastrado ainda.</p>
                <p className="text-[10px] text-[#6a7d92]/70">Use o formulário ao lado para registrar o primeiro.</p>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {(() => {
                  const groupedByRegDate = repackValidades.reduce((acc, item) => {
                    let dateKey = '0000-00-00';
                    if (item.cadastradoEm) {
                      try {
                        const dObj = new Date(item.cadastradoEm);
                        if (!isNaN(dObj.getTime())) {
                          const y = dObj.getFullYear();
                          const m = String(dObj.getMonth() + 1).padStart(2, '0');
                          const d = String(dObj.getDate()).padStart(2, '0');
                          dateKey = `${y}-${m}-${d}`;
                        }
                      } catch (e) {}
                    }
                    if (!acc[dateKey]) acc[dateKey] = [];
                    acc[dateKey].push(item);
                    return acc;
                  }, {} as Record<string, RepackValidadeRow[]>);

                  const sortedRegDates = Object.keys(groupedByRegDate).sort((a, b) => b.localeCompare(a));

                  return sortedRegDates.map(regDateKey => {
                    const items = groupedByRegDate[regDateKey];
                    const isOpen = !!expandedVRegDates[regDateKey];

                    let displayDate = 'Sem Data de Registro';
                    if (regDateKey !== '0000-00-00') {
                      const [y, m, d] = regDateKey.split('-');
                      const daysOfWeek = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
                      let dayOfWeekLabel = '';
                      try {
                        const dt = new Date(Number(y), Number(m) - 1, Number(d));
                        dayOfWeekLabel = ` — ${daysOfWeek[dt.getDay()]}`;
                      } catch (e) {}
                      displayDate = `${d}/${m}/${y}${dayOfWeekLabel}`;
                    }

                    return (
                      <div key={regDateKey} className="bg-white overflow-hidden rounded-xl border border-slate-200 shadow-sm">
                        <div 
                          onClick={() => toggleVRegDateGroup(regDateKey)}
                          className="p-4 bg-white flex items-center justify-between cursor-pointer select-none gap-4 flex-wrap hover:bg-slate-50 transition-colors border-b border-slate-100"
                        >
                          <div className="flex items-center gap-3 flex-wrap">
                            <span className="font-sans font-bold text-xs text-[#1e56f0] tracking-wide flex items-center gap-1.5">
                              📅 Registros de: {displayDate}
                            </span>
                            <span className="text-[10px] bg-slate-100 border border-slate-200 px-2.5 py-0.5 rounded-full font-bold text-slate-700">
                              {items.length} {items.length === 1 ? 'lote' : 'lotes'}
                            </span>
                          </div>
                          <span className="text-[#6a7d92] text-xs transition-transform" style={{ transform: isOpen ? 'rotate(180deg)' : 'rotate(0)' }}>▼</span>
                        </div>

                        {isOpen && (
                          <div className="p-4 flex flex-col gap-3 bg-slate-50/50">
                            {items.map((item, idx) => {
                              const days = getDaysRemaining(item.validade);
                              const statusInfo = getStatusLabelAndStyles(days);
                              return (
                                <div 
                                  key={item._docId || idx}
                                  className="border border-slate-200/80 rounded-xl p-4 bg-white hover:border-slate-300 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 transition-all shadow-sm"
                                >
                                  <div className="flex-1 flex flex-col gap-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="font-sans font-black text-xs text-slate-800 uppercase tracking-wide">
                                        {item.descricao}
                                      </span>
                                      <span className="px-2 py-0.5 bg-blue-50 border border-blue-100 rounded-md font-mono text-[10px] text-blue-600 font-bold uppercase">
                                        SKU: {item.codigo}
                                      </span>
                                      <span className="px-2 py-0.5 bg-amber-50 border border-amber-100 rounded-md font-sans text-[10px] text-amber-800 font-bold uppercase">
                                        📍 {item.localizacao}
                                      </span>
                                      <span className={`px-2 py-0.5 border rounded-md font-sans font-black text-[9px] uppercase tracking-wider ${statusInfo.text} ${statusInfo.bg}`}>
                                        {statusInfo.label}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-4 text-[10px] text-[#6a7d92] font-semibold mt-1 flex-wrap">
                                      <span>📅 Validade: <strong className="text-slate-800 font-mono">{item.validade ? new Date(item.validade + 'T00:00:00').toLocaleDateString('pt-BR') : '—'}</strong></span>
                                      <span>📦 Quantidade: <strong className="text-slate-800 font-mono">{item.quantidade || 0} un</strong></span>
                                      {days >= 0 ? (
                                        <span>⏳ <strong className="text-slate-800 font-mono">{days}</strong> d restantes</span>
                                      ) : (
                                        <span className="text-[#ef4444]">⏳ Vencido há <strong className="font-mono">{Math.abs(days)}</strong> d</span>
                                      )}
                                    </div>
                                    <div className="text-[9px] text-[#6a7d92]/60 mt-0.5">
                                      Registrado às {item.cadastradoEm ? new Date(item.cadastradoEm).toLocaleTimeString('pt-BR') : '—'} por {item.operador || 'Sistema'}
                                    </div>
                                  </div>

                                  <button 
                                    onClick={() => handleVDelete(item._docId)}
                                    className="p-2 bg-[#ef4444]/10 border border-[#ef4444]/20 hover:bg-[#ef4444] text-[#fca5a5] hover:text-white rounded-lg text-xs font-bold cursor-pointer transition-all shrink-0 self-end sm:self-auto"
                                    title="Excluir"
                                  >
                                    ✕
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  });
                })()}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'raci' && (
        <div className="g-card p-6 flex flex-col gap-6 bg-[var(--surf)] border border-[var(--edge)]">
          <div className="flex items-center justify-between border-b border-[var(--edge)] pb-4 flex-wrap gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-500/10 text-blue-600 flex items-center justify-center shrink-0">
                <Users className="w-5 h-5 text-blue-500" />
              </div>
              <div>
                <h3 className="font-sans font-black text-sm tracking-widest text-[var(--snow)] uppercase">MATRIZ RACI — FLUXO DE REPACK</h3>
                <p className="text-[10px] text-[var(--dim)] font-semibold mt-0.5">Quem executa, quem aprova, quem é consultado e informado no processo de Repack.</p>
              </div>
            </div>
            <button 
              type="button"
              onClick={() => setActiveTab('form')}
              className="px-4 py-2 bg-blue-500/10 hover:bg-blue-500/25 border border-blue-500/20 text-blue-600 dark:text-blue-400 rounded-lg font-black text-[10px] transition-all flex items-center gap-1 cursor-pointer uppercase tracking-wider"
            >
              ← Voltar ao Formulário
            </button>
          </div>

          <div className="p-5 bg-[var(--surf2)] border border-[var(--edge)] rounded-xl flex flex-col gap-5 shadow-sm">
            <div className="flex items-center justify-between border-b border-[var(--edge)] pb-3 flex-wrap gap-3">
              <span className="text-[10px] font-black uppercase tracking-widest text-[var(--snow)]">Legenda de Atribuição</span>
              <div className="flex gap-2 text-[9px] font-black flex-wrap">
                <span className="px-2 py-0.5 bg-blue-500/10 text-blue-650 dark:text-blue-400 rounded-md border border-blue-500/20">R: RESPONSIBLE (Executor)</span>
                <span className="px-2 py-0.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-md border border-emerald-500/20">A: ACCOUNTABLE (Aprovador)</span>
                <span className="px-2 py-0.5 bg-amber-500/10 text-amber-600 dark:text-amber-400 rounded-md border border-amber-500/20">C: CONSULTED (Consultado)</span>
                <span className="px-2 py-0.5 bg-purple-500/10 text-purple-600 dark:text-purple-400 rounded-md border border-purple-500/20">I: INFORMED (Informado)</span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse min-w-[550px]">
                <thead>
                  <tr className="border-b border-[var(--edge)] text-[var(--dim)] text-[10px] uppercase font-black tracking-wider">
                    <th className="py-3 px-2">Atividade Operacional</th>
                    <th className="py-3 px-2 text-center w-28">Op. Repack</th>
                    <th className="py-3 px-2 text-center w-28">Supervisor</th>
                    <th className="py-3 px-2 text-center w-28">Conferente</th>
                    <th className="py-3 px-2 text-center w-28">Controle (Mesa)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--edge)] text-[var(--snow)]">
                  <tr className="hover:bg-slate-500/5 transition-colors">
                    <td className="py-4 px-2 font-bold text-[var(--snow)]">1. Segregação de produtos e avarias físicas</td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-blue-500/10 text-blue-650 dark:text-blue-400 border border-blue-500/20 shadow-xs">R</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shadow-xs">A</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 shadow-xs">C</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-600 border border-slate-200 dark:border-slate-700/60">—</span>
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-500/5 transition-colors">
                    <td className="py-4 px-2 font-bold text-[var(--snow)]">2. Execução da reembalagem física (Repack)</td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-blue-500/10 text-blue-650 dark:text-blue-400 border border-blue-500/20 shadow-xs">R</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shadow-xs">A</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-600 border border-slate-200 dark:border-slate-700/60">—</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20 shadow-xs">I</span>
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-500/5 transition-colors">
                    <td className="py-4 px-2 font-bold text-[var(--snow)]">3. Registro de tempos e volumes no aplicativo</td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-blue-500/10 text-blue-650 dark:text-blue-400 border border-blue-500/20 shadow-xs">R</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20 shadow-xs">I</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-600 border border-slate-200 dark:border-slate-700/60">—</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shadow-xs">A</span>
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-500/5 transition-colors">
                    <td className="py-4 px-2 font-bold text-[var(--snow)]">4. Aprovação de descarte definitivo (DPO)</td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-600 border border-slate-200 dark:border-slate-700/60">—</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shadow-xs">A</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 shadow-xs">C</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-blue-500/10 text-blue-650 dark:text-blue-400 border border-blue-500/20 shadow-xs">R</span>
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-500/5 transition-colors">
                    <td className="py-4 px-2 font-bold text-[var(--snow)]">5. Devolução de caixas íntegras ao estoque de picking</td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-blue-500/10 text-blue-650 dark:text-blue-400 border border-blue-500/20 shadow-xs">R</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shadow-xs">A</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-blue-500/10 text-blue-650 dark:text-blue-400 border border-blue-500/20 shadow-xs">R</span>
                    </td>
                    <td className="py-4 px-2 text-center">
                      <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg font-black text-xs bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-600 border border-slate-200 dark:border-slate-700/60">—</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'pop' && (
        <div className="g-card p-6 bg-[var(--surf)] border border-[var(--edge)] flex flex-col gap-6">
          <div className="flex items-center justify-between border-b border-[var(--edge)] pb-4 flex-wrap gap-4">
            <div className="flex items-center gap-2.5">
              <FileText className="w-5 h-5 text-blue-550" />
              <div>
                <h3 className="font-sans font-black text-sm tracking-widest text-[var(--snow)] uppercase">PROCEDIMENTO OPERACIONAL PADRÃO (POP)</h3>
                <p className="text-[10px] text-[var(--dim)] font-semibold mt-0.5">Instrução de trabalho padrão para triagem, higienização, montagem e registro.</p>
              </div>
            </div>
            <button 
              type="button"
              onClick={() => setActiveTab('form')}
              className="px-3 py-1.5 bg-[#1e56f0]/10 hover:bg-[#1e56f0]/20 border border-[#1e56f0]/20 text-[#1e56f0] rounded-lg font-bold text-[10px] transition-colors flex items-center gap-1 cursor-pointer uppercase tracking-wider"
            >
              ← Voltar ao Formulário
            </button>
          </div>

          <div className="p-5 bg-[var(--surf2)] border border-[var(--edge)] rounded-xl flex flex-col gap-5 text-[var(--snow)] shadow-sm">
            <div className="flex flex-col gap-4 font-sans text-xs">
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-blue-500/10 border border-blue-500/30 flex items-center justify-center font-bold text-blue-650 dark:text-blue-400 text-xs flex-shrink-0 mt-0.5 shadow-xs">1</span>
                <div>
                  <h5 className="font-black text-[var(--snow)] uppercase text-[11.5px] tracking-wide">Segregação e Inspeção das Avarias</h5>
                  <p className="text-[var(--dim)] mt-1 font-medium leading-relaxed">Retirar do fluxo de pátio todas as caixas molhadas, amassadas ou com suspeita de quebra física. Mover para a baia demarcada de repack.</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-blue-500/10 border border-blue-500/30 flex items-center justify-center font-bold text-blue-650 dark:text-blue-400 text-xs flex-shrink-0 mt-0.5 shadow-xs">2</span>
                <div>
                  <h5 className="font-black text-[var(--snow)] uppercase text-[11.5px] tracking-wide">Abertura do Timer no Aplicativo</h5>
                  <p className="text-[var(--dim)] mt-1 font-medium leading-relaxed">Antes de iniciar a montagem física, acesse o painel, selecione o tipo de embalagem do lote (ex: LATA 350) e registre o horário de início (botão ⏱ Agora).</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-blue-500/10 border border-blue-500/30 flex items-center justify-center font-bold text-blue-650 dark:text-blue-400 text-xs flex-shrink-0 mt-0.5 shadow-xs">3</span>
                <div>
                  <h5 className="font-black text-[var(--snow)] uppercase text-[11.5px] tracking-wide">Montagem Física de Caixas Recuperadas</h5>
                  <p className="text-[var(--dim)] mt-1 font-medium leading-relaxed">Higienizar garrafas/latas íntegras com panos limpos. Montar caixas novas respeitando as divisórias Ambev. Descarte cacos e líquidos no dreno ecológico de refugo.</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-blue-500/10 border border-blue-500/30 flex items-center justify-center font-bold text-blue-650 dark:text-blue-400 text-xs flex-shrink-0 mt-0.5 shadow-xs">4</span>
                <div>
                  <h5 className="font-black text-[var(--snow)] uppercase text-[11.5px] tracking-wide">Fechamento e Registro de Resultados</h5>
                  <p className="text-[var(--dim)] mt-1 font-medium leading-relaxed">Feche as caixas com fita adesiva padrão. Finalize o timer (botão ⏱ Agora), insira a quantidade exata montada e envie. O sistema calcula a eficácia na hora! (Meta Ambev).</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-blue-500/10 border border-blue-500/30 flex items-center justify-center font-bold text-blue-650 dark:text-blue-400 text-xs flex-shrink-0 mt-0.5 shadow-xs">5</span>
                <div>
                  <h5 className="font-black text-[var(--snow)] uppercase text-[11.5px] tracking-wide">Destinação do Estoque e Limpeza</h5>
                  <p className="text-[var(--dim)] mt-1 font-medium leading-relaxed">Leve o pallet de repack finalizado de volta ao endereço de estocagem de origem. Varra os detritos da baia de trabalho para evitar acidentes com resíduos.</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'lup' && (
        <div className="g-card p-6 bg-[var(--surf)] border border-[var(--edge)] flex flex-col gap-6">
          <div className="flex items-center justify-between border-b border-[var(--edge)] pb-4 flex-wrap gap-4">
            <div className="flex items-center gap-2.5">
              <AlertCircle className="w-5 h-5 text-blue-550" />
              <div>
                <h3 className="font-sans font-black text-sm tracking-widest text-[var(--snow)] uppercase">LUP — LIÇÃO DE UM PONTO</h3>
                <p className="text-[10px] text-[var(--dim)] font-semibold mt-0.5">Garantia visual Ambev de qualidade para paletização, montagem e amarração.</p>
              </div>
            </div>
            <button 
              type="button"
              onClick={() => setActiveTab('form')}
              className="px-3 py-1.5 bg-[#1e56f0]/10 hover:bg-[#1e56f0]/20 border border-[#1e56f0]/20 text-[#1e56f0] rounded-lg font-bold text-[10px] transition-colors flex items-center gap-1 cursor-pointer uppercase tracking-wider"
            >
              ← Voltar ao Formulário
            </button>
          </div>

          <div className="p-5 bg-[var(--surf2)] border border-[var(--edge)] rounded-xl flex flex-col gap-4 text-[var(--snow)] shadow-sm">
            <div className="p-4 rounded-xl bg-[var(--surf)] border border-[var(--edge)] mb-2 shadow-xs flex flex-col gap-1">
              <span className="font-bold text-blue-650 dark:text-blue-400 block text-[10px] uppercase tracking-wider">TEMA DA LIÇÃO:</span>
              <span className="font-black text-[var(--snow)] text-[13px] tracking-wide uppercase">Padrão de Paletização, Amarração de Repack e Filme Stretch</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* DO */}
              <div className="bg-emerald-500/5 border border-emerald-500/20 dark:border-emerald-500/30 rounded-xl p-5 flex flex-col gap-3 shadow-xs">
                <span className="text-[10px] font-black text-emerald-600 dark:text-emerald-400 tracking-wider flex items-center gap-1">
                  🟢 CERTO (Padrão de Qualidade)
                </span>
                <ul className="text-xs space-y-2 text-[var(--snow)] list-disc list-inside">
                  <li><strong className="text-[var(--snow)]">Amarração cruzada (tijolinho):</strong> caixas travadas por camadas intercaladas.</li>
                  <li><strong className="text-[var(--snow)]">Filme stretch tensionado:</strong> mínimo de 3 voltas na base de madeira e no topo do pallet.</li>
                  <li><strong className="text-[var(--snow)]">Monolote por pallet:</strong> apenas produtos do mesmo lote de validade e SKU no mesmo pallet.</li>
                  <li><strong className="text-[var(--snow)]">Altura de segurança:</strong> empilhamento máximo de até 5 camadas por pallet.</li>
                </ul>
              </div>

              {/* DON'T */}
              <div className="bg-red-500/5 border border-red-500/20 dark:border-red-500/30 rounded-xl p-5 flex flex-col gap-3 shadow-xs">
                <span className="text-[10px] font-black text-red-600 dark:text-red-400 tracking-wider flex items-center gap-1">
                  🔴 ERRADO (Risco de Tombamento / Quebra)
                </span>
                <ul className="text-xs space-y-2 text-[var(--snow)] list-disc list-inside">
                  <li><strong className="text-[var(--snow)]">Empilhamento em coluna direta:</strong> sem cruzamento de camadas (pallet tomba fácil).</li>
                  <li><strong className="text-[var(--snow)]">Falta de amarração na base:</strong> stretch aplicado sem prender na madeira do pallet.</li>
                  <li><strong className="text-[var(--snow)]">SKUs ou validades misturadas:</strong> gera quebra de FEFO e descontrole de inventário.</li>
                  <li><strong className="text-[var(--snow)]">Caixas rasgadas/úmidas:</strong> utilizar caixas danificadas na base causa desmoronamento.</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Edição de Repack */}
      {editingRepack && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#11151c] border border-[#222d3a] rounded-xl max-w-md w-full p-6 shadow-2xl flex flex-col gap-4 text-snow">
            <div className="flex items-center justify-between border-b border-[#222d3a] pb-3">
              <h3 className="font-sans font-black text-sm uppercase tracking-wider text-[#3b82f6] flex items-center gap-2">
                ✏️ EDITAR REGISTRO DE REPACK
              </h3>
              <button 
                onClick={() => setEditingRepack(null)}
                className="text-[#6a7d92] hover:text-white font-bold text-base p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="flex flex-col gap-3.5 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-[#6a7d92] uppercase mb-1">Tipo de Embalagem</label>
                <select 
                  value={editRepackEmbalagem}
                  onChange={(e) => setEditRepackEmbalagem(e.target.value)}
                  className="w-full bg-[#151b23] border border-[#222d3a] rounded p-2.5 text-snow font-bold focus:border-[#3b82f6] outline-none"
                >
                  {REPACK_EMBALAGENS.map(item => (
                    <option key={item.nome} value={item.nome}>{item.nome} (Meta: {item.meta})</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#6a7d92] uppercase mb-1">Quantidade de Caixas</label>
                <input 
                  type="number"
                  value={editRepackQtd}
                  onChange={(e) => setEditRepackQtd(e.target.value)}
                  min="1"
                  className="w-full bg-[#151b23] border border-[#222d3a] rounded p-2.5 text-snow font-bold text-sm focus:border-[#3b82f6] outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#6a7d92] uppercase mb-1">Motivo / Observação</label>
                <textarea 
                  value={editRepackMotivo}
                  onChange={(e) => setEditRepackMotivo(e.target.value)}
                  rows={3}
                  placeholder="Justificativa ou detalhes do processo..."
                  className="w-full bg-[#151b23] border border-[#222d3a] rounded p-2.5 text-snow focus:border-[#3b82f6] outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 border-t border-[#222d3a] pt-4 mt-2">
              <button 
                onClick={() => setEditingRepack(null)}
                className="px-4 py-2 border border-[#222d3a] hover:bg-[#151b23] text-[#6a7d92] hover:text-white rounded-lg text-xs font-bold cursor-pointer"
              >
                Cancelar
              </button>
              <button 
                onClick={handleSaveEditRepack}
                disabled={savingRepackEdit}
                className="px-5 py-2 bg-[#3b82f6] hover:bg-blue-600 text-white rounded-lg text-xs font-black cursor-pointer shadow-lg disabled:opacity-50 flex items-center gap-2"
              >
                {savingRepackEdit ? 'Salvando...' : '💾 Salvar Alterações'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* MODAL DE EXPORTAÇÃO PERSONALIZADA POR PERÍODO */}
      <CustomDateExportModal<RepackRow>
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        title="Exportar Produtividade Repack"
        subtitle="Escolha o intervalo de datas para exportar os registros de Repack em Excel ou CSV."
        records={filteredRepackRows}
        dateExtractor={r => r.dataISO || r.data}
        formatDataForExcel={formatRepackForExcel}
        defaultFileName="Produtividade_Repack_Ajudante"
        sheetName="Repack"
        accentColor="amber"
        extraSummary={getRepackExtraSummary}
        onApplyScreenFilter={(start, end) => {
          setFilterStartDate(start);
          setFilterEndDate(end);
        }}
        onClearScreenFilter={() => {
          setFilterStartDate('');
          setFilterEndDate('');
        }}
        currentScreenFilter={{ startISO: filterStartDate, endISO: filterEndDate }}
      />

      {/* MODAL DE CONFIRMAÇÃO DO CRONÔMETRO DE PRODUÇÃO REPACK */}
      {pendingTimerConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[#11151c] border border-[#222d3a] rounded-2xl max-w-md w-full p-6 shadow-2xl flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-[#222d3a] pb-3">
              <h3 className="text-sm font-black uppercase tracking-wider text-snow flex items-center gap-2">
                {pendingTimerConfirm === 'start' && (
                  <>
                    <Play className="w-4 h-4 text-emerald-400 fill-current" />
                    <span>Iniciar Produção de Repack</span>
                  </>
                )}
                {pendingTimerConfirm === 'finish' && (
                  <>
                    <Square className="w-4 h-4 text-rose-400 fill-current" />
                    <span>Finalizar Produção de Repack</span>
                  </>
                )}
                {pendingTimerConfirm === 'pause' && (
                  <>
                    <Pause className="w-4 h-4 text-amber-400 fill-current" />
                    <span>Pausar Produção de Repack</span>
                  </>
                )}
                {pendingTimerConfirm === 'resume' && (
                  <>
                    <Play className="w-4 h-4 text-blue-400 fill-current" />
                    <span>Retomar Produção de Repack</span>
                  </>
                )}
              </h3>
              <button
                type="button"
                onClick={() => setPendingTimerConfirm(null)}
                className="text-[#6a7d92] hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-slate-300 leading-relaxed space-y-2">
              {pendingTimerConfirm === 'start' && (
                <p>
                  Tem certeza que deseja <strong className="text-emerald-400">iniciar a produção</strong> de Repack agora? O relógio começará a contabilizar seu tempo produtivo para o cálculo de caixas por hora (cx/h).
                </p>
              )}
              {pendingTimerConfirm === 'finish' && (
                <>
                  <p>
                    Tem certeza que deseja <strong className="text-rose-400">encerrar a produção</strong> atual? O tempo produtivo desta sessão será consolidado ao total de hoje.
                  </p>
                  <div className="p-3 rounded-xl bg-[#151b23] border border-[#222d3a] font-mono text-xs flex flex-col gap-1">
                    <div className="flex justify-between">
                      <span className="text-[#6a7d92]">Tempo nesta sessão:</span>
                      <strong className="text-emerald-400">{formatSecondsToClock(currentSessionSec)}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6a7d92]">Pausa descontada:</span>
                      <strong className="text-amber-400">{formatSecondsToClock(currentSessionPausedSec)}</strong>
                    </div>
                    <div className="flex justify-between border-t border-[#222d3a] pt-1 mt-1">
                      <span className="text-[#6a7d92]">Total consolidado hoje:</span>
                      <strong className="text-[#f5a623]">{formatSecondsToClock(consolidatedTodayNetSec)}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6a7d92]">Volume lançado hoje:</span>
                      <strong className="text-snow">{todayStats.caixas} cx/SKU</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6a7d92]">Ritmo vs Meta ({REPACK_DEFAULT_META_SKU_HORA} SKU/h):</span>
                      <strong className={liveGoalEval.atingiuMeta ? 'text-emerald-400' : 'text-amber-400'}>
                        {liveGoalEval.ritmoRealSkuHora.toFixed(1)} SKU/h ({liveGoalEval.atingiuMeta ? 'Meta Atingida' : 'Abaixo da Meta'})
                      </strong>
                    </div>
                  </div>
                </>
              )}
              {pendingTimerConfirm === 'pause' && (
                <p>
                  Tem certeza que deseja <strong className="text-amber-400">pausar a produção</strong>? Enquanto estiver em pausa para cumprir outras demandas, o cronômetro não contará tempo e seu indicador de SKU por hora ({REPACK_DEFAULT_META_SKU_HORA} SKU/h) não será impactado.
                </p>
              )}
              {pendingTimerConfirm === 'resume' && (
                <p>
                  Tem certeza que deseja <strong className="text-blue-400">retomar a produção</strong>? O relógio de produção voltará a contar a partir de{' '}
                  <strong className="font-mono text-white">{formatSecondsToClock(currentSessionSec)}</strong>.
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 sm:flex items-center justify-end gap-2.5 sm:gap-3 border-t border-[#222d3a] pt-3">
              <button
                type="button"
                onClick={() => setPendingTimerConfirm(null)}
                className="px-4 py-2.5 min-h-[42px] rounded-xl border border-[#222d3a] hover:bg-[#151b23] text-[#6a7d92] hover:text-white text-xs font-bold uppercase cursor-pointer text-center"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmTimerAction}
                className={`px-5 py-2.5 min-h-[42px] rounded-xl font-black text-xs uppercase cursor-pointer shadow-lg text-white text-center ${
                  pendingTimerConfirm === 'start'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : pendingTimerConfirm === 'finish'
                    ? 'bg-rose-600 hover:bg-rose-500'
                    : pendingTimerConfirm === 'pause'
                    ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                    : 'bg-blue-600 hover:bg-blue-500'
                }`}
              >
                Sim, Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE RESULTADO AO FINALIZAR PRODUÇÃO (META 20 SKU/HORA) */}
      {finishGoalResult && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
          <div
            className={`bg-[#11151c] border rounded-2xl max-w-md w-full p-6 shadow-2xl flex flex-col gap-4 ${
              finishGoalResult.atingiuMeta ? 'border-emerald-500/60' : 'border-amber-500/50'
            }`}
          >
            <div className="flex flex-col items-center text-center gap-3">
              <div
                className={`p-4 rounded-full border ${
                  finishGoalResult.atingiuMeta
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
                    : 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                }`}
              >
                {finishGoalResult.atingiuMeta ? (
                  <Award className="w-10 h-10" />
                ) : (
                  <Clock className="w-10 h-10" />
                )}
              </div>

              <span
                className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest border ${
                  finishGoalResult.atingiuMeta
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                }`}
              >
                {finishGoalResult.atingiuMeta
                  ? `Meta de ${finishGoalResult.metaSkuHora} SKU/hora atingida`
                  : `Meta do dia: ${finishGoalResult.metaSkuHora} SKU/hora`}
              </span>

              <h3 className="text-lg font-black text-white uppercase tracking-wider leading-tight">
                {finishGoalResult.atingiuMeta
                  ? 'PARABÉNS! VOCÊ ATINGIU A META DO DIA!'
                  : 'PRODUÇÃO FINALIZADA — RESULTADO DO DIA'}
              </h3>

              <p className="text-xs text-slate-300 leading-relaxed">
                {finishGoalResult.atingiuMeta ? (
                  <>
                    Excelente desempenho! Você consolidou{' '}
                    <strong className="text-emerald-400 font-mono">
                      {finishGoalResult.ritmoRealSkuHora.toFixed(1)} SKU/hora
                    </strong>{' '}
                    no dia de hoje e superou a meta de{' '}
                    <strong className="text-white">{finishGoalResult.metaSkuHora} SKU/hora</strong>.
                  </>
                ) : finishGoalResult.totalCaixas === 0 ? (
                  <>
                    Seu tempo produtivo foi salvo, mas ainda não há lançamentos de caixas/SKUs registrados hoje na aba{' '}
                    <strong className="text-white">Registrar</strong> para contabilizar os{' '}
                    <strong className="text-amber-300">{finishGoalResult.metaSkuHora} SKU/hora</strong>.
                  </>
                ) : (
                  <>
                    Seu ritmo consolidado hoje ficou em{' '}
                    <strong className="text-amber-400 font-mono">
                      {finishGoalResult.ritmoRealSkuHora.toFixed(1)} SKU/hora
                    </strong>{' '}
                    (faltaram{' '}
                    <strong className="text-white font-mono">
                      {finishGoalResult.faltamSkusHora.toFixed(1)} SKU/hora
                    </strong>{' '}
                    para a meta de {finishGoalResult.metaSkuHora} SKU/hora). Você pode iniciar uma nova produção hoje a qualquer momento — o tempo será somado ao dia.
                  </>
                )}
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-[#151b23] border border-[#222d3a] font-mono text-xs flex flex-col gap-1.5">
              <div className="flex justify-between">
                <span className="text-[#6a7d92]">Ritmo Consolidado Hoje:</span>
                <strong className={finishGoalResult.atingiuMeta ? 'text-emerald-400' : 'text-amber-400'}>
                  {finishGoalResult.ritmoRealSkuHora.toFixed(1)} / {finishGoalResult.metaSkuHora} SKU/h
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-[#6a7d92]">Volume Produzido Hoje:</span>
                <strong className="text-snow">{finishGoalResult.totalCaixas} cx/SKU</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-[#6a7d92]">Sessão Encerrada Agora:</span>
                <strong className="text-emerald-400">+{formatSecondsToClock(finishGoalResult.sessionNetSeconds)}</strong>
              </div>
              <div className="flex justify-between border-t border-[#222d3a] pt-1.5 mt-0.5">
                <span className="text-[#6a7d92]">Tempo Produtivo Hoje ({finishGoalResult.sessionsCountToday} sessões):</span>
                <strong className="text-[#f5a623]">{formatSecondsToClock(finishGoalResult.netSeconds)}</strong>
              </div>
              {finishGoalResult.totalPausedSecondsToday > 0 && (
                <div className="flex justify-between">
                  <span className="text-[#6a7d92]">Pausas Descontadas Hoje:</span>
                  <strong className="text-amber-400">{formatSecondsToClock(finishGoalResult.totalPausedSecondsToday)}</strong>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setFinishGoalResult(null)}
              className={`w-full py-3 rounded-xl font-black text-xs uppercase tracking-wider cursor-pointer shadow-lg text-white ${
                finishGoalResult.atingiuMeta
                  ? 'bg-emerald-600 hover:bg-emerald-500'
                  : 'bg-blue-600 hover:bg-blue-500'
              }`}
            >
              Entendido
            </button>
          </div>
        </div>
      )}

      {confirmDeleteValidadeId && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#151b23] border border-[#222d3a] rounded-2xl max-w-md w-full p-6 shadow-2xl flex flex-col gap-4">
            <div>
              <h4 className="text-sm font-black uppercase text-white tracking-wider">Excluir Validade de Repack</h4>
              <p className="text-xs text-[#9cb2c9] mt-1.5 leading-relaxed">
                Deseja excluir este registro de validade de repack? Esta ação removerá o item da lista imediatamente.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#222d3a]">
              <button
                type="button"
                onClick={() => setConfirmDeleteValidadeId(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-[#9cb2c9] hover:bg-[#1f2937] cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => executeVDelete(confirmDeleteValidadeId)}
                className="px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
              >
                Excluir Registro
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
export {};

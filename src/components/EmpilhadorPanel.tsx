import React, { useState, useEffect, useMemo } from 'react';
import { TarefasRepository, getRepository } from '../db';
const registrosRepo = getRepository<any>('registros');
import { Usuario, Empresa, Tarefa, TmrDemand, FefoRelocationDemand } from '../types';
import { useEmpresaData } from '../context/EmpresaDataContext';
import { 
  getStoredEfcVehicles, 
  saveEfcVehicles, 
  subscribeToEfcVehicles,
  EfcEfdVehicle
} from '../utils/efcEfdManager';
import { 
  subscribeTmrDemands,
  getStoredTmrDemands, 
  updateTmrDemandStatus 
} from '../utils/tmrManager';
import {
  getStoredFefoDemands,
  syncFefoDemandsFromValidades,
  updateFefoDemandStatus,
  concluirTodosGirosFefoQuebras
} from '../utils/fefoDemandManager';
import { isSameCollaborator } from '../utils/colaboradorUtils';
import { isTaskExpired, filterExpiredOpenTasks, purgeExpiredOpenTasks, deduplicateTasks } from '../utils/taskExpirationUtils';
import { OperationalCollaboratorPnpBanner } from './OperationalCollaboratorPnpBanner';
import { ImportTmrJsonModal } from './ImportTmrJsonModal';
import { ImportRrJsonModal } from './ImportRrJsonModal';
import { getStoredTasks } from '../utils/rrManager';
import {
  ActiveTmrTimerState,
  DailyTmrCarretaGoalEvaluation,
  FIXED_TMR_CARRETA_PLATES,
  TMR_CARRETA_META_LABEL,
  TMR_CARRETA_META_MINUTES,
  TMR_PRODUCTION_UPDATED_EVENT,
  TmrProcessType,
  TmrProductionSession,
  addCustomTmrCarretaPlate,
  consolidateTmrByDay,
  evaluateDailyTmrCarretaGoal,
  subscribeTmrProductionSessions,
  summarizeTmrByCarreta,
  finishTmrProcess,
  formatMinutesToHourMin,
  formatSecondsToClock,
  formatSecondsToHourMin,
  getCurrentTmrElapsedSeconds,
  getCurrentTmrPausedSeconds,
  getLocalDateISO,
  isFixedTmrCarretaPlate,
  loadActiveTmrTimerState,
  loadStickyTmrCarretaPlate,
  loadTmrCarretaPlates,
  loadTmrProductionSessionsLocal,
  matchesOperadorFilter,
  normalizeCarretaPlate,
  pauseTmrProcess,
  removeCustomTmrCarretaPlate,
  resumeTmrProcess,
  saveActiveTmrTimerState,
  saveStickyTmrCarretaPlate,
  saveTmrProductionSession,
  startTmrProcess
} from '../utils/tmrProductionTimer';
import { 
  Truck, 
  Clock, 
  CheckCircle2, 
  Check,
  Play, 
  Pause,
  Square,
  AlertTriangle, 
  Package, 
  Layers, 
  Activity,
  History,
  FileText,
  FileCode,
  X,
  Plus,
  ChevronDown,
  Trash2,
  Award,
  Download,
  SquareCheck
} from 'lucide-react';

interface EmpilhadorPanelProps {
  user: Usuario;
  empresa: Empresa | null;
  theme?: 'light' | 'dark';
}

// Helper Component: Real-time Live Timer Widget for Picking/R&R Task against official SLA (5 min / pallet)
function TaskTimerWidget({ task }: { task: Tarefa }) {
  const [now, setNow] = useState<number>(Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const startTime = task.iniciadoEm ? new Date(task.iniciadoEm).getTime() : now;
  const elapsedSeconds = Math.max(0, Math.floor((now - startTime) / 1000));

  const pallets = task.quantidade > 15 ? Math.ceil(task.quantidade / 30) : (task.quantidade || 1);
  const targetMinutes = pallets * 5; // Official Target: 5 min per pallet
  const targetSeconds = targetMinutes * 60;

  const isWithinMeta = elapsedSeconds <= targetSeconds;

  const formatTime = (totalSec: number) => {
    const m = Math.floor(totalSec / 60);
    const s = Math.floor(totalSec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className={`p-3 rounded-xl border transition-colors flex flex-col gap-1.5 mt-2 ${
      isWithinMeta 
        ? 'bg-emerald-950/30 border-emerald-500/50 text-emerald-300' 
        : 'bg-red-950/40 border-red-500/80 text-red-300'
    }`}>
      <div className="flex items-center justify-between text-xs font-bold">
        <span className="uppercase tracking-wider flex items-center gap-1.5 text-[11px]">
          {isWithinMeta ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              ⚡ CRONÔMETRO NO PRAZO (Meta: 5m/palete)
            </>
          ) : (
            <>
              <AlertTriangle className="w-4 h-4 text-red-400" />
              ⚠️ ALERTA: SLA EXCEDIDO (&gt; 5m/palete)
            </>
          )}
        </span>

        <span className="font-mono font-black text-sm text-white">
          {formatTime(elapsedSeconds)} <span className="text-slate-400 text-xs">/ {formatTime(targetSeconds)}</span>
        </span>
      </div>

      <div className="w-full bg-slate-800/80 h-2 rounded-full overflow-hidden">
        <div 
          className={`h-full ${isWithinMeta ? 'bg-emerald-400' : 'bg-red-500'}`}
          style={{ width: `${Math.min(100, (elapsedSeconds / (targetSeconds || 1)) * 100)}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
        <span>Volume: {pallets} PL ({task.quantidade} cx)</span>
        <span>Meta estipulada: {targetMinutes} min limite</span>
      </div>
    </div>
  );
}

// Isolated 1-second live clock component so ticking NEVER re-renders the parent EmpilhadorPanel tree or triggers mobile GPU tile tearing
interface TmrTimerClockAndActionsProps {
  activeTmrTimer: ActiveTmrTimerState;
  selectedCarreta: string;
  todayTmrDayStats: { totalPausedSeconds?: number } | null;
  todayTmrGoalEval: DailyTmrCarretaGoalEvaluation;
  tmrFeedback: string;
  onRequestAction: (action: 'start' | 'finish' | 'pause' | 'resume') => void;
  onMissingCarreta: () => void;
}

const TmrTimerClockAndActions = React.memo(function TmrTimerClockAndActions({
  activeTmrTimer,
  selectedCarreta,
  todayTmrDayStats,
  todayTmrGoalEval,
  tmrFeedback,
  onRequestAction,
  onMissingCarreta
}: TmrTimerClockAndActionsProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (activeTmrTimer.status === 'idle') return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [activeTmrTimer.status]);

  const currentTmrSessionSec = getCurrentTmrElapsedSeconds(activeTmrTimer, nowMs);
  const currentTmrPausedSec = getCurrentTmrPausedSeconds(activeTmrTimer, nowMs);
  const hasSelectedCarreta = Boolean(normalizeCarretaPlate(selectedCarreta || activeTmrTimer.carreta));

  return (
    <>
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pt-3 border-t border-[#222d3a]">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div
            className={`w-11 h-11 rounded-xl border shrink-0 flex items-center justify-center ${
              activeTmrTimer.status === 'running'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                : activeTmrTimer.status === 'paused'
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                : 'bg-[#151b23] border-[#222d3a] text-slate-400'
            }`}
          >
            <Clock className="w-5 h-5" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                Cronômetro TMR Carretas
              </span>
              {activeTmrTimer.status === 'running' && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[10px] font-black uppercase">
                  <span className="inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                  Em {activeTmrTimer.tipoProcesso}
                </span>
              )}
              {activeTmrTimer.status === 'paused' && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-400 text-[10px] font-black uppercase">
                  ⏸ Pausado ({activeTmrTimer.tipoProcesso})
                </span>
              )}
              {activeTmrTimer.status === 'idle' && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#151b23] border border-[#222d3a] text-slate-400 text-[10px] font-bold uppercase">
                  Aguardando Início
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-baseline gap-2.5 sm:gap-4 mt-2">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[10px] font-bold uppercase text-slate-400">Sessão:</span>
                <span
                  data-testid="tmr-session-clock"
                  className={`font-mono text-xl sm:text-3xl font-black tracking-wider tabular-nums ${
                    activeTmrTimer.status === 'running'
                      ? 'text-emerald-400'
                      : activeTmrTimer.status === 'paused'
                      ? 'text-amber-400'
                      : 'text-slate-200'
                  }`}
                >
                  {formatSecondsToClock(currentTmrSessionSec)}
                </span>
              </div>

              <div className="flex items-baseline gap-1.5 sm:pl-3 sm:border-l sm:border-[#222d3a] flex-wrap">
                <span className="text-[10px] font-bold uppercase text-slate-400">Média:</span>
                <span
                  className={`font-mono text-sm sm:text-base font-black tabular-nums ${
                    todayTmrGoalEval.carretasCount === 0
                      ? 'text-slate-400'
                      : todayTmrGoalEval.atingiuMeta
                      ? 'text-emerald-400'
                      : 'text-rose-400'
                  }`}
                >
                  {todayTmrGoalEval.carretasCount > 0 ? todayTmrGoalEval.avgFormattedHHMM : '--:--'} / {TMR_CARRETA_META_LABEL}
                </span>
                <span className="text-[10px] font-mono text-slate-400">
                  ({todayTmrGoalEval.carretasCount})
                </span>
              </div>

              <div className="col-span-2 sm:col-span-1 flex items-baseline gap-2 sm:pl-3 sm:border-l sm:border-[#222d3a] text-[10px] font-mono text-slate-300 flex-wrap">
                <span>
                  Carreg.: <strong className="text-amber-400">{todayTmrGoalEval.carregamentoCount}</strong>
                  {todayTmrGoalEval.carregamentoCount > 0 && ` (${todayTmrGoalEval.carregamentoAvgFormattedHHMM})`}
                </span>
                <span>·</span>
                <span>
                  Descarreg.: <strong className="text-sky-400">{todayTmrGoalEval.descarregamentoCount}</strong>
                  {todayTmrGoalEval.descarregamentoCount > 0 && ` (${todayTmrGoalEval.descarregamentoAvgFormattedHHMM})`}
                </span>
              </div>

              {((todayTmrDayStats?.totalPausedSeconds || 0) > 0 || currentTmrPausedSec > 0) && (
                <div className="flex items-baseline gap-1.5 sm:pl-3 sm:border-l sm:border-[#222d3a]">
                  <span className="text-[10px] font-bold uppercase text-slate-400">Pausa:</span>
                  <span className="font-mono text-xs font-bold text-amber-400 tabular-nums">
                    {formatSecondsToClock(
                      activeTmrTimer.status !== 'idle'
                        ? currentTmrPausedSec
                        : todayTmrDayStats?.totalPausedSeconds || 0
                    )}
                  </span>
                </div>
              )}
            </div>

            {activeTmrTimer.status !== 'idle' && (
              <p className="text-[11px] text-slate-400 mt-1.5">
                Início: <strong className="font-mono text-slate-200">{activeTmrTimer.sessionStartTimeStr}</strong>
                {activeTmrTimer.carreta && (
                  <>
                    {' '}· Carreta: <strong className="font-mono text-amber-300">{activeTmrTimer.carreta}</strong>
                  </>
                )}
              </p>
            )}
          </div>
        </div>

        {/* Botões: Iniciar/Finalizar Processo e Pausa/Retomar Processo */}
        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 sm:gap-3 w-full lg:w-auto shrink-0">
          <button
            type="button"
            aria-disabled={activeTmrTimer.status === 'idle' && !hasSelectedCarreta}
            onClick={() => {
              if (activeTmrTimer.status === 'idle') {
                if (!hasSelectedCarreta) {
                  onMissingCarreta();
                  return;
                }
                onRequestAction('start');
              } else {
                onRequestAction('finish');
              }
            }}
            title={
              activeTmrTimer.status === 'idle' && !hasSelectedCarreta
                ? 'Selecione uma das 3 carretas (RLT5J54, RLT5J44 ou RLU5F39) antes de iniciar'
                : undefined
            }
            className={`px-3 sm:px-5 py-3 min-h-[44px] rounded-xl font-black text-[11px] sm:text-xs uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-sm ${
              activeTmrTimer.status === 'idle'
                ? hasSelectedCarreta
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400/50'
                  : 'bg-[#151b23] text-slate-400 border border-rose-500/45 hover:border-rose-400 shadow-none'
                : 'bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/50'
            }`}
          >
            {activeTmrTimer.status === 'idle' ? (
              <>
                <Play className="w-4 h-4 fill-current shrink-0" />
                <span>{hasSelectedCarreta ? 'Iniciar Processo' : 'Selecione Carreta'}</span>
              </>
            ) : (
              <>
                <Square className="w-4 h-4 fill-current shrink-0" />
                <span>Finalizar Processo</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={activeTmrTimer.status === 'idle'}
            onClick={() => onRequestAction(activeTmrTimer.status === 'paused' ? 'resume' : 'pause')}
            title={
              activeTmrTimer.status === 'idle'
                ? 'Inicie o processo primeiro para utilizar a pausa'
                : activeTmrTimer.status === 'paused'
                ? 'Retomar cronômetro TMR do processo atual'
                : 'Pausar cronômetro TMR para cumprir outras demandas sem afetar a média'
            }
            className={`px-3 sm:px-5 py-3 min-h-[44px] rounded-xl font-black text-[11px] sm:text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-colors shadow-sm ${
              activeTmrTimer.status === 'idle'
                ? 'bg-[#151b23] text-slate-500 border border-[#222d3a] opacity-60 cursor-not-allowed shadow-none'
                : activeTmrTimer.status === 'paused'
                ? 'bg-blue-600 hover:bg-blue-500 text-white border border-blue-400/50 cursor-pointer'
                : 'bg-amber-500 hover:bg-amber-400 text-slate-950 border border-amber-300/60 cursor-pointer'
            }`}
          >
            {activeTmrTimer.status === 'paused' ? (
              <>
                <Play className="w-4 h-4 fill-current shrink-0" />
                <span>Retomar Processo</span>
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

      {activeTmrTimer.status === 'idle' && !hasSelectedCarreta && (
        <div className="mt-3 px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-300 text-[11px] font-bold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
          <span>
            Seleção obrigatória: escolha uma das 3 carretas ({FIXED_TMR_CARRETA_PLATES.join(', ')}) para liberar o cronômetro e registrar Descarregamento, Carregamento e TMR.
          </span>
        </div>
      )}

      {tmrFeedback && (
        <div className="mt-3 px-3.5 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{tmrFeedback}</span>
        </div>
      )}
    </>
  );
});

const TmrModalLiveClockValue = React.memo(function TmrModalLiveClockValue({
  activeTimer,
  kind
}: {
  activeTimer: ActiveTmrTimerState;
  kind: 'elapsed' | 'paused';
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (activeTimer.status === 'idle') return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [activeTimer.status]);

  const sec =
    kind === 'paused'
      ? getCurrentTmrPausedSeconds(activeTimer, nowMs)
      : getCurrentTmrElapsedSeconds(activeTimer, nowMs);
  return <>{formatSecondsToClock(sec)}</>;
});

const DEFAULT_SAFETY_CHECKLIST = [
  { id: 1, label: 'Corredor de operação isolado', desc: 'Isolamento com cones ou fitas refletivas nas duas cabeceiras do corredor.', checked: false },
  { id: 2, label: 'Zonas de pedestre livres', desc: 'Confirmado que nenhum pedestre transita dentro da área operacional de manobra.', checked: false },
  { id: 3, label: 'Sinalização visual ativa', desc: 'Luz giratória (giroflex) ou strobo e buzina atestadas como operacionais.', checked: false },
  { id: 4, label: 'Piso livre de resíduos', desc: 'Obstáculos, paletes avariados, plásticos ou fitas de arquear removidos do piso.', checked: false },
  { id: 5, label: 'Iluminação de pátio adequada', desc: 'Visibilidade regular para empilhadeira atestada na zona operativa.', checked: false },
];

interface EmpilhadorPreOperationChecklistProps {
  operatorName: string;
  checklistStorageKey: string;
  onConfirm: () => void;
  triggerToast: (msg: string, err?: boolean) => void;
}

const EmpilhadorPreOperationChecklist = React.memo(function EmpilhadorPreOperationChecklist({
  operatorName,
  checklistStorageKey,
  onConfirm,
  triggerToast
}: EmpilhadorPreOperationChecklistProps) {
  const [items, setItems] = useState(DEFAULT_SAFETY_CHECKLIST);

  const handleToggle = (id: number) => {
    setItems(prev => prev.map(item => item.id === id ? { ...item, checked: !item.checked } : item));
  };

  const handleSelectAll = () => {
    setItems(prev => prev.map(item => ({ ...item, checked: true })));
  };

  const checkedCount = items.filter(c => c.checked).length;
  const isCompleted = checkedCount === items.length;

  const handleConfirm = () => {
    if (!isCompleted) return;
    try {
      localStorage.setItem(checklistStorageKey, 'true');
    } catch (e) {}
    onConfirm();
    triggerToast('Checklist concluído! Quadro de demandas liberado para operação.');
  };

  return (
    <div className="g-card p-4 sm:p-6 md:p-8 flex flex-col gap-4 sm:gap-5 border border-slate-200 dark:border-[#f5a623]/20 bg-white dark:bg-[#11151c]/90 shadow-lg max-w-2xl mx-auto w-full rounded-2xl">
      <div className="w-12 h-12 mx-auto rounded-xl bg-emerald-600 flex items-center justify-center text-white shadow-sm mb-1 shrink-0">
        <Check className="w-6 h-6 stroke-[3]" />
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-200 dark:border-[#222d3a] pb-3">
        <h3 className="font-sans font-black text-xs sm:text-sm tracking-wide text-blue-600 dark:text-[#f5a623] uppercase flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-blue-600 dark:text-amber-400" /> CHECKLIST PRÉ-OPERAÇÃO EMPILHADEIRA
        </h3>
        <div className="flex items-center gap-1.5 text-[10px] text-emerald-700 dark:text-[#22c55e] font-bold uppercase tracking-wider bg-emerald-50 dark:bg-[#22c55e]/5 px-3 py-1 rounded-full border border-emerald-200 dark:border-[#22c55e]/15 self-start sm:self-auto">
          <span className="inline-flex rounded-full h-2 w-2 shrink-0 bg-emerald-500" />
          <span className="truncate">OPERADOR: {operatorName}</span>
        </div>
      </div>

      <p className="text-xs text-slate-500 dark:text-[#6a7d92] text-center leading-relaxed max-w-md mx-auto">
        Por normas de segurança DPO Ambev, confirme cada item do checklist antes de liberar o quadro de tarefas de EFC, EFD e TMR.
      </p>

      <div className="flex flex-col gap-2.5 sm:gap-3 w-full mt-1 sm:mt-2">
        {items.map(item => (
          <div 
            key={item.id}
            onClick={() => handleToggle(item.id)}
            className={`p-3 sm:p-3.5 rounded-xl border flex items-start gap-3 sm:gap-4 min-h-[52px] cursor-pointer transition-all ${
              item.checked 
                ? 'bg-emerald-50/70 border-emerald-300 dark:bg-[#22c55e]/5 dark:border-[#22c55e]/30' 
                : 'bg-slate-50/70 border-slate-200 hover:bg-slate-100/80 dark:bg-[#151b23] dark:border-[#222d3a] dark:hover:bg-[#1a2030]'
            }`}
          >
            <div className={`w-6 h-6 shrink-0 rounded-full border-2 flex items-center justify-center font-bold text-xs mt-0.5 transition-colors ${
              item.checked 
                ? 'bg-emerald-500 border-emerald-500 text-white' 
                : 'border-slate-300 text-transparent dark:border-[#243040]'
            }`}>
              {item.checked ? '✓' : ''}
            </div>
            <div className="min-w-0 flex-1">
              <h4 className="text-xs font-bold text-slate-900 dark:text-white leading-tight">{item.label}</h4>
              <p className="text-[11px] text-slate-500 dark:text-[#6a7d92] mt-1 leading-relaxed">{item.desc}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between w-full mt-2">
        <button
          type="button"
          onClick={handleSelectAll}
          className="text-xs font-bold text-blue-600 hover:text-blue-700 dark:text-amber-400 dark:hover:text-amber-300 underline cursor-pointer"
        >
          ✓ Marcar todos como verificados
        </button>
        <div className="text-xs font-sans font-bold tracking-wider text-slate-600 dark:text-[#6a7d92] text-right">
          {checkedCount} / {items.length} itens confirmados
        </div>
      </div>

      <div className="w-full">
        <div className="h-2 w-full bg-slate-100 dark:bg-[#151b23] border border-slate-200 dark:border-[#222d3a] rounded-full overflow-hidden">
          <div className="h-full bg-emerald-500 dark:bg-[#22c55e] transition-all duration-300" style={{ width: `${(checkedCount / items.length) * 100}%` }}></div>
        </div>
      </div>

      <div className="flex justify-center gap-3 w-full mt-4">
        <button 
          type="button"
          disabled={!isCompleted}
          onClick={handleConfirm}
          className={`w-full py-4 text-xs font-black tracking-wider uppercase rounded-xl text-center transition-all shadow-md flex items-center justify-center gap-2 ${
            isCompleted 
              ? 'bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 cursor-pointer active:scale-[0.99]' 
              : 'bg-amber-200 dark:bg-amber-950/40 text-amber-800/60 dark:text-amber-500/40 cursor-not-allowed opacity-80'
          }`}
        >
          <Check className="w-4 h-4" /> REVISÃO FEITA — LIBERAR TAREFAS DO EMPILHADOR
        </button>
      </div>
    </div>
  );
});

export default function EmpilhadorPanel({ user, empresa, theme = 'dark' }: EmpilhadorPanelProps) {
  const empresaId = empresa?.id || 'demo';

  // Active Logged-in Operator Name
  const [operatorName, setOperatorName] = useState<string>(() => user.nome || 'PAULO PEREIRA');
  
  useEffect(() => {
    if (user?.nome) {
      setOperatorName(user.nome.toUpperCase());
    }
  }, [user]);

  const effectiveOperatorName = (user.nome || operatorName || 'OPERADOR').trim();

  const isSupervisorUser = useMemo(() => {
    const userRole = (user.papel || '').toLowerCase();
    const userCargo = (user.cargo || '').toLowerCase();
    return Boolean(
      user.isControle ||
      userRole === 'admin' ||
      userRole === 'controle' ||
      userRole.includes('supervisor') ||
      userRole.includes('coordenador') ||
      userRole.includes('conferente') ||
      userCargo.includes('admin') ||
      userCargo.includes('supervisor') ||
      userCargo.includes('gerente') ||
      userCargo.includes('coordenador') ||
      userCargo.includes('conferente')
    );
  }, [user]);

  // TMR Produtividade Operadores — Cronômetro Real (Carregamento / Descarregamento)
  const [activeTmrTimer, setActiveTmrTimer] = useState<ActiveTmrTimerState>(() =>
    loadActiveTmrTimerState(empresaId, user.nome || 'PAULO PEREIRA')
  );
  const [tmrSessions, setTmrSessions] = useState<TmrProductionSession[]>(() =>
    loadTmrProductionSessionsLocal(empresaId)
  );
  const [selectedTipoProcesso, setSelectedTipoProcesso] = useState<TmrProcessType>(() =>
    loadActiveTmrTimerState(empresaId, user.nome || 'PAULO PEREIRA').tipoProcesso || 'Carregamento'
  );
  const [carretaPlatesList, setCarretaPlatesList] = useState<string[]>(() =>
    loadTmrCarretaPlates(empresaId)
  );
  const [carretaPlacaInput, setCarretaPlacaInput] = useState<string>(() => {
    const opName = user.nome || 'PAULO PEREIRA';
    return loadActiveTmrTimerState(empresaId, opName).carreta || loadStickyTmrCarretaPlate(empresaId, opName) || '';
  });
  const [showAddCarretaInput, setShowAddCarretaInput] = useState<boolean>(false);
  const [newCarretaPlateDraft, setNewCarretaPlateDraft] = useState<string>('');
  const [carretaSelectionError, setCarretaSelectionError] = useState<boolean>(false);
  const [pendingTmrConfirm, setPendingTmrConfirm] = useState<'start' | 'finish' | 'pause' | 'resume' | null>(null);
  const [tmrFeedback, setTmrFeedback] = useState<string>('');
  const [finishTmrGoalResult, setFinishTmrGoalResult] = useState<
    (DailyTmrCarretaGoalEvaluation & { lastSession: TmrProductionSession }) | null
  >(null);
  
  // POP Modal State
  const [showPopModal, setShowPopModal] = useState<boolean>(false);

  // Safety Checklist State
  const checklistStorageKey = `empilhador_checklist_${user.uid || user.nome || 'demo'}_${new Date().toISOString().slice(0, 10)}`;
  const [checklistDone, setChecklistDone] = useState<boolean>(() => {
    try {
      return localStorage.getItem(`empilhador_checklist_${user.uid || user.nome || 'demo'}_${new Date().toISOString().slice(0, 10)}`) === 'true';
    } catch (e) {
      return false;
    }
  });

  // Subtab for Demand Board: 4 main operational tabs ('tmr' | 'rr' | 'realocacao_dedo' | 'historico')
  const [demandTab, setDemandTab] = useState<'tmr' | 'rr' | 'realocacao_dedo' | 'historico'>('tmr');
  
  // Per-tab history toggle & filter states
  const [tmrHistoryView, setTmrHistoryView] = useState<boolean>(false);
  const [rrHistoryView, setRrHistoryView] = useState<boolean>(false);
  const [fefoHistoryView, setFefoHistoryView] = useState<boolean>(false);
  const [historyScope, setHistoryScope] = useState<'mine' | 'all'>(() =>
    isSupervisorUser ? 'all' : 'mine'
  );
  const [historyCatFilter, setHistoryCatFilter] = useState<'all' | 'tmr' | 'rr' | 'efc' | 'efd' | 'fefo'>('all');
  const [tmrHistoryProcessFilter, setTmrHistoryProcessFilter] = useState<'all' | 'Carregamento' | 'Descarregamento' | 'Recarga'>('all');
  
  // TMR & RR JSON Import Modal State
  const [showImportTmrModal, setShowImportTmrModal] = useState<boolean>(false);
  const [showImportRrModal, setShowImportRrModal] = useState<boolean>(false);

  // EFC / EFD Vehicles state
  const [efcVehicles, setEfcVehicles] = useState<EfcEfdVehicle[]>(() => getStoredEfcVehicles(empresaId));
  
  // TMR Demands state
  const [tmrDemands, setTmrDemands] = useState<TmrDemand[]>(() => getStoredTmrDemands(empresaId));

  // FEFO Relocation Demands state
  const [fefoDemands, setFefoDemands] = useState<FefoRelocationDemand[]>(() => {
    try {
      const savedValidadesStr = localStorage.getItem(`validades_${empresaId}`);
      const savedValidades = savedValidadesStr ? JSON.parse(savedValidadesStr) : [];
      return syncFefoDemandsFromValidades(empresaId, savedValidades);
    } catch (e) {
      return getStoredFefoDemands(empresaId);
    }
  });

  // Picking Tasks state
  const [tasks, setTasks] = useState<Tarefa[]>([]);

  // Only subscribe to tarefas & colaboradores (validades was unused and bloated Firestore reads), and only after checklist is unlocked
  const empilhadorCollections = useMemo(
    () => (checklistDone ? ['tarefas', 'colaboradores'] : []) as ('tarefas' | 'colaboradores')[],
    [checklistDone]
  );
  const empresaData = useEmpresaData(empilhadorCollections);

  // Load and subscribe to real-time events without redundant FEFO sync loops
  useEffect(() => {
    if (!checklistDone) return;

    const unsubEfc = subscribeToEfcVehicles(empresaId, (list) => {
      setEfcVehicles(list);
    });

    const reloadTmr = () => {
      setTmrDemands(getStoredTmrDemands(empresaId));
    };

    const reloadFefoStoredOnly = () => {
      setFefoDemands(getStoredFefoDemands(empresaId));
    };

    window.addEventListener('tmr_demands_updated', reloadTmr);
    window.addEventListener('tmr_history_imported', reloadTmr);
    window.addEventListener('fefo_demands_updated', reloadFefoStoredOnly);

    return () => {
      unsubEfc();
      window.removeEventListener('tmr_demands_updated', reloadTmr);
      window.removeEventListener('tmr_history_imported', reloadTmr);
      window.removeEventListener('fefo_demands_updated', reloadFefoStoredOnly);
    };
  }, [empresaId, checklistDone]);

  // Sync tasks + Auto-Purge expired tasks (> 5h) + Deduplicate
  useEffect(() => {
    if (!checklistDone) return;

    let rows: Tarefa[] = [];
    if (empresaData.tarefas && empresaData.tarefas.length > 50) {
      rows = [...empresaData.tarefas];
    } else {
      try {
        const saved = localStorage.getItem(`tasks_${empresaId}`) || localStorage.getItem(`tarefas_rows_${empresaId}`);
        if (saved) rows = JSON.parse(saved);
      } catch (e) {}
    }

    if (rows.length === 0 && empresaData.tarefas && empresaData.tarefas.length > 0) {
      rows = [...empresaData.tarefas];
    }

    if (rows.length > 0) {
      purgeExpiredOpenTasks(empresaId, rows, 5).then((cleaned) => {
        setTasks(deduplicateTasks(cleaned));
      });
    } else {
      setTasks([]);
    }
  }, [empresaData.tarefas, empresaId, checklistDone]);

  // Periodic check to auto-purge tasks that reach 5 hours
  useEffect(() => {
    if (!checklistDone) return;

    const timer = setInterval(() => {
      setTasks((prev) => {
        const deduped = deduplicateTasks(prev);
        const { activeTasks, expiredTasks } = filterExpiredOpenTasks(deduped, 5);
        if (expiredTasks.length > 0 || deduped.length !== prev.length) {
          purgeExpiredOpenTasks(empresaId, prev, 5);
          return activeTasks;
        }
        return prev;
      });
    }, 60000);

    return () => clearInterval(timer);
  }, [empresaId, checklistDone]);

  // Real-time synchronization listeners for local and cross-tab events
  useEffect(() => {
    if (!checklistDone) return;

    let debounceTimer: any = null;
    const reloadLocalTasks = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        try {
          const saved = localStorage.getItem(`tasks_${empresaId}`) || localStorage.getItem(`tarefas_rows_${empresaId}`);
          if (saved) {
            const parsed = JSON.parse(saved);
            if (Array.isArray(parsed)) {
              const { activeTasks } = filterExpiredOpenTasks(deduplicateTasks(parsed), 5);
              setTasks(activeTasks);
            }
          }
        } catch (e) {}
      }, 50);
    };

    window.addEventListener('app_data_updated', reloadLocalTasks);
    window.addEventListener('local_data_changed', reloadLocalTasks);
    window.addEventListener('tasks_updated', reloadLocalTasks);
    window.addEventListener('tarefas_updated', reloadLocalTasks);
    window.addEventListener('storage', reloadLocalTasks);

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      window.removeEventListener('app_data_updated', reloadLocalTasks);
      window.removeEventListener('local_data_changed', reloadLocalTasks);
      window.removeEventListener('tasks_updated', reloadLocalTasks);
      window.removeEventListener('tarefas_updated', reloadLocalTasks);
      window.removeEventListener('storage', reloadLocalTasks);
    };
  }, [empresaId, checklistDone]);

  // Helpers
  const triggerToast = (msg: string, err?: boolean) => {
    const el = document.getElementById('toast');
    if (el) {
      el.style.background = err ? '#ef4444' : '#22c55e';
      el.style.color = err ? '#ffffff' : '#07090d';
      el.textContent = msg;
      el.className = 'toast show';
      setTimeout(() => {
        el.className = 'toast';
        el.style.background = '';
        el.style.color = '';
      }, 3500);
    }
  };

  // Sync TMR Produtividade Operadores state, sessions & delegated TMR demands
  useEffect(() => {
    const restored = loadActiveTmrTimerState(empresaId, effectiveOperatorName);
    const stickyPlate = loadStickyTmrCarretaPlate(empresaId, effectiveOperatorName);
    setActiveTmrTimer(restored);
    setCarretaPlatesList(loadTmrCarretaPlates(empresaId));
    if (restored.status !== 'idle') {
      setSelectedTipoProcesso(restored.tipoProcesso || 'Carregamento');
      setCarretaPlacaInput(restored.carreta || stickyPlate || '');
    } else {
      setCarretaPlacaInput(restored.carreta || stickyPlate || '');
    }
    setTmrSessions(loadTmrProductionSessionsLocal(empresaId));
    setTmrDemands(getStoredTmrDemands(empresaId));

    const unsubSessions = subscribeTmrProductionSessions(empresaId, (synced) => {
      setTmrSessions(synced);
    });
    const unsubDemands = subscribeTmrDemands(empresaId, (synced) => {
      setTmrDemands(synced);
    });

    const handleTmrSync = (evt?: Event) => {
      if (evt && typeof StorageEvent !== 'undefined' && evt instanceof StorageEvent) {
        const k = evt.key || '';
        if (k && !k.startsWith('tmr_')) return;
      }
      const nextActive = loadActiveTmrTimerState(empresaId, effectiveOperatorName);
      const nextSticky = loadStickyTmrCarretaPlate(empresaId, effectiveOperatorName);
      setActiveTmrTimer(prev =>
        prev.status === nextActive.status &&
        prev.carreta === nextActive.carreta &&
        prev.tipoProcesso === nextActive.tipoProcesso &&
        prev.sessionStartMs === nextActive.sessionStartMs &&
        prev.accumulatedPausedMs === nextActive.accumulatedPausedMs &&
        prev.pauseStartMs === nextActive.pauseStartMs &&
        (prev.pauses?.length || 0) === (nextActive.pauses?.length || 0)
          ? prev
          : nextActive
      );
      setCarretaPlatesList(loadTmrCarretaPlates(empresaId));
      setCarretaPlacaInput(nextActive.carreta || nextSticky || '');
      setTmrSessions(loadTmrProductionSessionsLocal(empresaId));
      setTmrDemands(getStoredTmrDemands(empresaId));
    };

    window.addEventListener(TMR_PRODUCTION_UPDATED_EVENT, handleTmrSync);
    window.addEventListener('tmr_demands_updated', handleTmrSync);
    window.addEventListener('tmr_history_imported', handleTmrSync);
    window.addEventListener('storage', handleTmrSync);
    return () => {
      unsubSessions();
      unsubDemands();
      window.removeEventListener(TMR_PRODUCTION_UPDATED_EVENT, handleTmrSync);
      window.removeEventListener('tmr_demands_updated', handleTmrSync);
      window.removeEventListener('tmr_history_imported', handleTmrSync);
      window.removeEventListener('storage', handleTmrSync);
    };
  }, [empresaId, effectiveOperatorName]);

  const showTmrTimerFeedback = (msg: string) => {
    setTmrFeedback(msg);
    setTimeout(() => {
      setTmrFeedback(prev => (prev === msg ? '' : prev));
    }, 6000);
  };

  const todayTmrISO = getLocalDateISO(new Date());

  const consolidatedTmrByDay = useMemo(() => {
    return consolidateTmrByDay(tmrSessions, {
      filterOperador: effectiveOperatorName,
      includeActiveInAverages: false
    });
  }, [tmrSessions, effectiveOperatorName]);

  const todayTmrDayStats = consolidatedTmrByDay[todayTmrISO] || null;
  const todayTmrGoalEval = useMemo(
    () => evaluateDailyTmrCarretaGoal(todayTmrDayStats, TMR_CARRETA_META_MINUTES),
    [todayTmrDayStats]
  );

  const todayCarretasSummary = useMemo(() => {
    const todaySessions = tmrSessions.filter(s => s.dataISO === todayTmrISO);
    const activeList = activeTmrTimer.status !== 'idle' ? [activeTmrTimer] : [];
    return summarizeTmrByCarreta(todaySessions, activeList, FIXED_TMR_CARRETA_PLATES, TMR_CARRETA_META_MINUTES);
  }, [tmrSessions, todayTmrISO, activeTmrTimer]);

  const handleSelectCarretaPlate = (plate: string) => {
    if (activeTmrTimer.status !== 'idle') return;
    const norm = normalizeCarretaPlate(plate);
    setCarretaPlacaInput(norm);
    setCarretaSelectionError(false);
    saveStickyTmrCarretaPlate(empresaId, effectiveOperatorName, norm);
    const updatedTimer = { ...activeTmrTimer, empresaId, operador: effectiveOperatorName, carreta: norm };
    setActiveTmrTimer(updatedTimer);
    saveActiveTmrTimerState(updatedTimer);
  };

  const handleClearSelectedCarretaPlate = () => {
    if (activeTmrTimer.status !== 'idle') return;
    setCarretaPlacaInput('');
    saveStickyTmrCarretaPlate(empresaId, effectiveOperatorName, '');
    const updatedTimer = { ...activeTmrTimer, empresaId, operador: effectiveOperatorName, carreta: '' };
    setActiveTmrTimer(updatedTimer);
    saveActiveTmrTimerState(updatedTimer);
    triggerToast('Placa removida. Selecione uma das 3 carretas para iniciar.');
  };

  const handleMissingCarreta = () => {
    setCarretaSelectionError(true);
    const msg = `Obrigatório selecionar uma das 3 carretas (${FIXED_TMR_CARRETA_PLATES.join(', ')}) para iniciar o cronômetro!`;
    showTmrTimerFeedback(msg);
    triggerToast(msg, true);
  };

  const handleRequestTmrAction = (action: 'start' | 'finish' | 'pause' | 'resume') => {
    if (action === 'start' && !normalizeCarretaPlate(carretaPlacaInput || activeTmrTimer.carreta)) {
      handleMissingCarreta();
      return;
    }
    setPendingTmrConfirm(action);
  };

  const handleAddCustomCarretaPlate = () => {
    if (activeTmrTimer.status !== 'idle') return;
    const norm = normalizeCarretaPlate(newCarretaPlateDraft);
    if (!norm || norm.length < 3) {
      triggerToast('Informe uma placa válida (mínimo 3 caracteres) para adicionar.', true);
      return;
    }
    const updatedList = addCustomTmrCarretaPlate(empresaId, norm);
    setCarretaPlatesList(updatedList);
    setNewCarretaPlateDraft('');
    setShowAddCarretaInput(false);
    handleSelectCarretaPlate(norm);
    triggerToast(`Placa ${norm} adicionada à lista e selecionada!`);
  };

  const handleDeleteCustomCarretaPlate = (plate: string) => {
    if (activeTmrTimer.status !== 'idle' || isFixedTmrCarretaPlate(plate)) return;
    const updatedList = removeCustomTmrCarretaPlate(empresaId, plate);
    setCarretaPlatesList(updatedList);
    if (normalizeCarretaPlate(carretaPlacaInput) === normalizeCarretaPlate(plate)) {
      handleClearSelectedCarretaPlate();
    } else {
      triggerToast(`Placa ${plate} removida da lista.`);
    }
  };

  const handleConfirmTmrAction = async () => {
    const action = pendingTmrConfirm;
    setPendingTmrConfirm(null);
    if (!action) return;

    const nowMs = Date.now();

    if (action === 'start') {
      const selectedPlate = normalizeCarretaPlate(carretaPlacaInput || activeTmrTimer.carreta);
      if (!selectedPlate) {
        handleMissingCarreta();
        return;
      }
      const next = startTmrProcess(
        {
          ...activeTmrTimer,
          empresaId,
          operador: effectiveOperatorName
        },
        {
          tipoProcesso: selectedTipoProcesso,
          carreta: selectedPlate
        },
        nowMs
      );
      if (next.status === 'idle') {
        handleMissingCarreta();
        return;
      }
      setCarretaSelectionError(false);
      setActiveTmrTimer(next);
      saveActiveTmrTimerState(next);
      saveStickyTmrCarretaPlate(empresaId, effectiveOperatorName, next.carreta);
      const placaMsg = ` (${next.carreta})`;
      showTmrTimerFeedback(
        `${next.tipoProcesso} iniciado às ${next.sessionStartTimeStr}${placaMsg}. Meta média por carreta: ≤ ${TMR_CARRETA_META_LABEL} (${TMR_CARRETA_META_MINUTES} min).`
      );
      triggerToast(`TMR ${next.tipoProcesso}${placaMsg} iniciado!`);
    } else if (action === 'pause') {
      const next = pauseTmrProcess(activeTmrTimer, nowMs);
      setActiveTmrTimer(next);
      saveActiveTmrTimerState(next);
      showTmrTimerFeedback(
        `Processo pausado às ${next.pauseStartTimeStr}. O tempo em pausa não impacta sua média de ${TMR_CARRETA_META_LABEL}/carreta.`
      );
      triggerToast('Cronômetro TMR pausado.');
    } else if (action === 'resume') {
      const next = resumeTmrProcess(activeTmrTimer, nowMs);
      setActiveTmrTimer(next);
      saveActiveTmrTimerState(next);
      showTmrTimerFeedback(
        `${next.tipoProcesso} retomado às ${new Date(nowMs).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.`
      );
      triggerToast(`TMR ${next.tipoProcesso} retomado!`);
    } else if (action === 'finish') {
      const { session, nextState } = finishTmrProcess(activeTmrTimer, nowMs);
      const preservedPlate = nextState.carreta || carretaPlacaInput || '';
      setActiveTmrTimer(nextState);
      saveActiveTmrTimerState(nextState);
      setCarretaPlacaInput(preservedPlate);
      saveStickyTmrCarretaPlate(empresaId, effectiveOperatorName, preservedPlate);

      if (session) {
        const updatedSessions = await saveTmrProductionSession(session);
        setTmrSessions(updatedSessions);

        const dayMapAfter = consolidateTmrByDay(updatedSessions, {
          filterOperador: effectiveOperatorName,
          nowMs
        });
        const dayAfter = dayMapAfter[session.dataISO] || null;
        const evalResult = evaluateDailyTmrCarretaGoal(dayAfter, TMR_CARRETA_META_MINUTES);

        setFinishTmrGoalResult({
          ...evalResult,
          lastSession: session
        });

        const sessionHHMM = formatSecondsToHourMin(session.netSeconds);
        if (evalResult.atingiuMeta) {
          showTmrTimerFeedback(
            `${session.tipoProcesso} finalizado (${sessionHHMM}). Meta diária ATINGIDA: média de ${evalResult.avgFormattedHHMM}/carreta (≤ ${TMR_CARRETA_META_LABEL})!`
          );
          triggerToast(`Meta TMR ≤ ${TMR_CARRETA_META_LABEL} atingida! Média hoje: ${evalResult.avgFormattedHHMM}`);
        } else {
          showTmrTimerFeedback(
            `${session.tipoProcesso} finalizado (${sessionHHMM}). Média de hoje: ${evalResult.avgFormattedHHMM}/carreta (Meta: ≤ ${TMR_CARRETA_META_LABEL}).`
          );
          triggerToast(`Processo TMR finalizado. Média hoje: ${evalResult.avgFormattedHHMM}`, true);
        }
      }
    }
  };

  const handleRedoChecklist = () => {
    try {
      localStorage.removeItem(checklistStorageKey);
    } catch (e) {}
    setChecklistDone(false);
    triggerToast('Checklist reiniciado para nova checagem de segurança.');
  };

  // --- EFC (Carregamento) Actions ---
  const handleUpdateEfcType = (vId: string, tipoCarga: string) => {
    const updated = efcVehicles.map(v => v.id === vId ? { ...v, tipoCarga, isRecarga: tipoCarga === 'Recarga' } : v);
    setEfcVehicles(updated as EfcEfdVehicle[]);
    saveEfcVehicles(empresaId, updated as EfcEfdVehicle[]);
  };

  const handleStartEfc = (vId: string) => {
    const nowStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const currentOp = user.nome || operatorName;
    const updated = efcVehicles.map(v => {
      if (v.id === vId) {
        const existingOps = v.operadoresExecutoresCarregamento || (v.operadorExecutorCarregamento ? [v.operadorExecutorCarregamento] : []);
        const newOps = existingOps.includes(currentOp) ? existingOps : [...existingOps, currentOp];
        const isRecarga = v.isRecarga || v.tipoCarga === 'Recarga';
        return {
          ...v,
          statusCarregamento: 'Em Carregamento' as const,
          horaInicioCarregamento: v.horaInicioCarregamento || nowStr,
          timestampInicioCarregamento: v.timestampInicioCarregamento || new Date().toISOString(),
          operadorExecutorCarregamento: newOps.join(', '),
          operadoresExecutoresCarregamento: newOps,
          isRecarga
        };
      }
      return v;
    });
    setEfcVehicles(updated as EfcEfdVehicle[]);
    saveEfcVehicles(empresaId, updated as EfcEfdVehicle[]);
    const target = updated.find(v => v.id === vId);
    if (target?.isRecarga || target?.tipoCarga === 'Recarga') {
      triggerToast(`⚡ Recarga iniciada para ${vId}. O tempo será computado no indicador TMR (não no EFC).`);
    } else {
      triggerToast(`Carregamento iniciado para ${vId} por ${currentOp}`);
    }
  };

  const handleFinishEfc = (vId: string) => {
    const nowStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const currentOp = user.nome || operatorName;
    const updated = efcVehicles.map(v => {
      if (v.id === vId) {
        const start = v.horaInicioCarregamento || nowStr;
        let durMin = 15;
        try {
          const [sh, sm] = start.split(':').map(Number);
          const [fh, fm] = nowStr.split(':').map(Number);
          durMin = Math.max(1, (fh * 60 + fm) - (sh * 60 + sm));
        } catch(e) {}

        const efcCompliant = nowStr <= '06:30';
        const existingOps = v.operadoresExecutoresCarregamento || (v.operadorExecutorCarregamento ? [v.operadorExecutorCarregamento] : []);
        const newOps = existingOps.includes(currentOp) ? existingOps : [...existingOps, currentOp];
        const isRecarga = v.isRecarga || v.tipoCarga === 'Recarga';
        return {
          ...v,
          statusCarregamento: 'Finalizado' as const,
          // Placa carregada passa a ficar disponível em EFD
          statusDescarregamento: v.statusDescarregamento === 'Finalizado' ? 'Finalizado' : 'Pendente',
          horaFimCarregamento: nowStr,
          timestampFimCarregamento: new Date().toISOString(),
          efcCompliant,
          duracaoCarregamentoMin: durMin,
          operadorExecutorCarregamento: newOps.join(', '),
          operadoresExecutoresCarregamento: newOps,
          isRecarga
        };
      }
      return v;
    });
    setEfcVehicles(updated as EfcEfdVehicle[]);
    saveEfcVehicles(empresaId, updated as EfcEfdVehicle[]);
    
    const finishedVeh = updated.find(v => v.id === vId);
    if (finishedVeh && (finishedVeh.isRecarga || finishedVeh.tipoCarga === 'Recarga')) {
      triggerToast(`⚡ Recarga finalizada! Tempo direcionado ao indicador TMR.`);
    } else {
      triggerToast(`Carregamento EFC finalizado! Placa ${vId} encaminhada para EFD.`);
    }
  };

  // --- EFD (Descarregamento & Pernoite) Actions ---
  const handleStartEfd = (vId: string) => {
    const nowStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const currentOp = user.nome || operatorName;
    const updated = efcVehicles.map(v => {
      if (v.id === vId) {
        const existingOps = v.operadoresExecutoresDescarregamento || (v.operadorExecutorDescarregamento ? [v.operadorExecutorDescarregamento] : []);
        const newOps = existingOps.includes(currentOp) ? existingOps : [...existingOps, currentOp];
        return {
          ...v,
          statusDescarregamento: 'Em Descarregamento' as const,
          horaInicioDescarregamento: v.horaInicioDescarregamento || nowStr,
          timestampInicioDescarregamento: v.timestampInicioDescarregamento || new Date().toISOString(),
          operadorExecutorDescarregamento: newOps.join(', '),
          operadoresExecutoresDescarregamento: newOps
        };
      }
      return v;
    });
    setEfcVehicles(updated);
    saveEfcVehicles(empresaId, updated);
    triggerToast(`Descarregamento iniciado por ${currentOp}`);
  };

  const handleFinishEfd = (vId: string) => {
    const nowStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const currentOp = user.nome || operatorName;
    const updated = efcVehicles.map(v => {
      if (v.id === vId) {
        const start = v.horaInicioDescarregamento || nowStr;
        let durMin = 20;
        try {
          const [sh, sm] = start.split(':').map(Number);
          const [fh, fm] = nowStr.split(':').map(Number);
          durMin = Math.max(1, (fh * 60 + fm) - (sh * 60 + sm));
        } catch(e) {}

        const isPernoite = v.pernoiteMarked || v.statusDescarregamento === 'Pernoite';
        const efdCompliant = isPernoite ? true : (nowStr <= '22:00');
        const existingOps = v.operadoresExecutoresDescarregamento || (v.operadorExecutorDescarregamento ? [v.operadorExecutorDescarregamento] : []);
        const newOps = existingOps.includes(currentOp) ? existingOps : [...existingOps, currentOp];
        return {
          ...v,
          statusDescarregamento: 'Finalizado' as const,
          horaFimDescarregamento: nowStr,
          timestampFimDescarregamento: new Date().toISOString(),
          efdCompliant,
          duracaoDescarregamentoMin: durMin,
          operadorExecutorDescarregamento: newOps.join(', '),
          operadoresExecutoresDescarregamento: newOps
        };
      }
      return v;
    });
    setEfcVehicles(updated);
    saveEfcVehicles(empresaId, updated);
    triggerToast(`Descarregamento concluído! Registrado sob ${currentOp}`);
  };

  const handleMarkRecarga = (vId: string) => {
    let newIsRecarga = false;
    const updated = efcVehicles.map(v => {
      if (v.id === vId) {
        newIsRecarga = !(v.isRecarga || v.tipoCarga === 'Recarga');
        return {
          ...v,
          isRecarga: newIsRecarga,
          tipoCarga: newIsRecarga ? 'Recarga' : 'Rota Comercial'
        };
      }
      return v;
    });
    setEfcVehicles(updated);
    saveEfcVehicles(empresaId, updated);
    if (newIsRecarga) {
      triggerToast(`⚡ Veículo marcado como Recarga! Tempo direcionado ao indicador TMR (não afeta EFC).`, true);
    } else {
      triggerToast(`Status de Recarga removido do veículo.`, false);
    }
  };

  const handleMarkPernoite = (vId: string) => {
    let assignedNextStatus: 'D1' | 'D2' | 'D3' | 'D4' = 'D1';
    const updated = efcVehicles.map(v => {
      if (v.id === vId) {
        let nextStatus: 'D1' | 'D2' | 'D3' | 'D4' = 'D1';
        if (!v.pernoiteMarked) {
          nextStatus = v.pernoiteStatus || 'D1';
        } else if (v.pernoiteStatus === 'D1') nextStatus = 'D2';
        else if (v.pernoiteStatus === 'D2') nextStatus = 'D3';
        else if (v.pernoiteStatus === 'D3') nextStatus = 'D4';
        else nextStatus = 'D1';

        assignedNextStatus = nextStatus;
        const diasMap = { D1: 1, D2: 2, D3: 3, D4: 4 };

        return {
          ...v,
          statusDescarregamento: v.statusDescarregamento === 'Finalizado' ? 'Finalizado' : (v.statusDescarregamento === 'Em Descarregamento' ? 'Em Descarregamento' : 'Pernoite'),
          pernoiteMarked: true,
          pernoiteStatus: nextStatus,
          diasAtraso: diasMap[nextStatus],
          observacaoPernoite: `Pernoite ${nextStatus} registrado pelo empilhador ${user.nome || operatorName}`
        };
      }
      return v;
    });
    setEfcVehicles(updated as EfcEfdVehicle[]);
    saveEfcVehicles(empresaId, updated as EfcEfdVehicle[]);
    triggerToast(`Veículo marcado como Pernoite (${assignedNextStatus})! Isento da meta de hoje.`, true);
  };

  // --- FEFO Relocation Demands Actions ---
  const handleStartFefo = (fId: string) => {
    updateFefoDemandStatus(empresaId, fId, 'in_progress', user.nome || operatorName);
    const reloadList = getStoredFefoDemands(empresaId);
    setFefoDemands(reloadList);
    triggerToast(`Demanda FEFO iniciada por ${user.nome || operatorName}`);
  };

  const handleFinishFefo = (fId: string) => {
    updateFefoDemandStatus(empresaId, fId, 'done', user.nome || operatorName);
    const reloadList = getStoredFefoDemands(empresaId);
    setFefoDemands(reloadList);
    triggerToast(`✅ Realocação FEFO concluída por ${user.nome || operatorName}!`);
  };

  const handleConcluirTodosFefoRonildoMarivaldo = () => {
    try {
      const savedValidadesStr = localStorage.getItem(`validades_${empresaId}`);
      const savedValidades = savedValidadesStr ? JSON.parse(savedValidadesStr) : [];
      const result = concluirTodosGirosFefoQuebras(empresaId, {
        validadesList: savedValidades,
        operadores: [
          'Ronildo (Operador de Empilhadeira 2 - Bloco A)',
          'Marivaldo (Operador de Empilhadeira 1 - Bloco B)'
        ]
      });
      setFefoDemands(result.demands);
      triggerToast(`🚜 Todos os giros de FEFO (${result.totalConcluidos} movimentações) foram concluídos por Ronildo e Marivaldo com histórico de auditoria registrado!`);
    } catch (e) {
      triggerToast('Erro ao concluir giros de FEFO', true);
    }
  };

  // --- TMR Demands Actions ---
  const handleStartTmr = (tId: string) => {
    updateTmrDemandStatus(empresaId, tId, 'in_progress', user.nome || operatorName);
    setTmrDemands(getStoredTmrDemands(empresaId));
    triggerToast(`Demanda TMR iniciada por ${user.nome || operatorName}`);
  };

  const handleFinishTmr = (tId: string) => {
    const targetDemand = tmrDemands.find(d => d.id === tId);
    updateTmrDemandStatus(empresaId, tId, 'done', user.nome || operatorName);
    const updatedList = getStoredTmrDemands(empresaId);
    setTmrDemands(updatedList);

    const finished = updatedList.find(d => d.id === tId);
    const durMin = finished?.duracaoMin || 1;
    const isRecargaOrTerceiros = targetDemand?.tipoCarga === 'Recarga' || targetDemand?.tipoCarga === 'Terceiros';
    const targetMin = isRecargaOrTerceiros ? 50 : TMR_CARRETA_META_MINUTES; // 50 min for Recarga/Terceiros, 01:45 (105 min) for Carreta
    const hitTarget = durMin <= targetMin;
    const targetLabel = isRecargaOrTerceiros ? '50 min' : `${TMR_CARRETA_META_LABEL} (${TMR_CARRETA_META_MINUTES} min)`;

    if (hitTarget) {
      triggerToast(`⚡ Demanda TMR concluída em ${formatMinutesToHourMin(durMin)} (${durMin} min) — ATINGIU A META (≤ ${targetLabel})!`, false);
    } else {
      triggerToast(`⚠️ Demanda TMR concluída em ${formatMinutesToHourMin(durMin)} (${durMin} min) — ACIMA DA META (≤ ${targetLabel}).`, true);
    }
  };

  // --- Picking Tasks Actions ---
  const handleStartPickingTask = async (t: Tarefa) => {
    const nowISO = new Date().toISOString();
    const updatedOperador = user.nome || operatorName;
    if (t._docId) {
      await TarefasRepository.update(t._docId, {
        status: 'in_progress',
        iniciadoEm: nowISO,
        operador: updatedOperador
      }, empresaId);
    }
    const updated = tasks.map(x => x.id === t.id ? { ...x, status: 'in_progress' as const, iniciadoEm: nowISO, operador: updatedOperador } : x);
    setTasks(updated);
    localStorage.setItem(`tasks_${empresaId}`, JSON.stringify(updated));
    localStorage.setItem(`tarefas_rows_${empresaId}`, JSON.stringify(updated));

    window.dispatchEvent(new CustomEvent('app_data_updated'));
    window.dispatchEvent(new CustomEvent('local_data_changed'));
    window.dispatchEvent(new CustomEvent('tasks_updated'));
    window.dispatchEvent(new CustomEvent('tarefas_updated'));

    triggerToast(`Tarefa de picking #${t.id} INICIADA por ${user.nome || operatorName}`);
  };

  const handleFinishPickingTask = async (t: Tarefa) => {
    const nowISO = new Date().toISOString();
    const duration = Math.max(1, Math.round((new Date(nowISO).getTime() - new Date(t.iniciadoEm || nowISO).getTime()) / 60000));
    const updatedOperador = user.nome || operatorName;

    if (t._docId) {
      await TarefasRepository.update(t._docId, {
        status: 'done',
        finalizadoEm: nowISO,
        duracaoMin: duration,
        operador: updatedOperador
      }, empresaId);

      await registrosRepo.create({
        empresaId,
        id: t.id,
        codigo: t.codigo,
        descricao: t.descricao,
        quantidade: t.quantidade,
        conferente: t.conferente,
        operador: updatedOperador,
        criadoEm: t.criadoEm,
        iniciadoEm: t.iniciadoEm || nowISO,
        finalizadoEm: nowISO,
        duracaoMin: duration,
        enviadoEm: nowISO,
        tipoOperacao: 'Ressuprimento de Picking'
      }, empresaId);
    }

    const updated = tasks.map(x => x.id === t.id ? { ...x, status: 'done' as const, finalizadoEm: nowISO, duracaoMin: duration, operador: updatedOperador } : x);
    setTasks(updated);
    localStorage.setItem(`tasks_${empresaId}`, JSON.stringify(updated));
    localStorage.setItem(`tarefas_rows_${empresaId}`, JSON.stringify(updated));

    window.dispatchEvent(new CustomEvent('app_data_updated'));
    window.dispatchEvent(new CustomEvent('local_data_changed'));
    window.dispatchEvent(new CustomEvent('tasks_updated'));
    window.dispatchEvent(new CustomEvent('tarefas_updated'));

    triggerToast(`Picking #${t.id} CONCLUÍDO por ${user.nome || operatorName}! Duration: ${duration} min`);
  };

  // --- Productivity Metrics for the Logged-in Operator ---
  const activeOperatorClean = (user.nome || operatorName).toUpperCase().trim();

  // Filtered lists for the logged-in operator
  const myAssignedVehicles = efcVehicles;

  const myAssignedTasks = useMemo(() => {
    if (!checklistDone) return [];
    return tasks.filter(t => {
      if (isTaskExpired(t, 5)) return false;
      if (!t.operador || t.operador === 'TODOS' || t.operador.toUpperCase().includes('TODOS')) return true;
      return isSameCollaborator(t.operador, activeOperatorClean, empresaData.colaboradores);
    });
  }, [checklistDone, tasks, activeOperatorClean, empresaData.colaboradores]);

  const myAssignedTmr = useMemo(() => {
    if (!checklistDone) return [];
    return tmrDemands.filter(t => {
      const userRole = (user.papel || '').toLowerCase();
      const userCargo = (user.cargo || '').toLowerCase();
      const isAdminOrSupervisor = 
        user.isControle || 
        userRole === 'admin' || 
        userRole === 'controle' || 
        userRole.includes('supervisor') || 
        userRole.includes('coordenador') || 
        userCargo.includes('admin') || 
        userCargo.includes('supervisor') || 
        userCargo.includes('gerente') ||
        userCargo.includes('coordenador') ||
        userCargo.includes('conferente') ||
        userRole.includes('conferente');

      if (isAdminOrSupervisor) return true;
      if (!t.operadorDesignado || t.operadorDesignado === 'TODOS' || t.operadorDesignado.toUpperCase().includes('TODOS')) return true;

      if (isSameCollaborator(t.operadorDesignado, activeOperatorClean, empresaData.colaboradores)) return true;

      if (t.operadoresAtribuidos && Array.isArray(t.operadoresAtribuidos) && t.operadoresAtribuidos.length > 0) {
        return t.operadoresAtribuidos.some(o => isSameCollaborator(o, activeOperatorClean, empresaData.colaboradores));
      }

      return false;
    });
  }, [checklistDone, tmrDemands, user, activeOperatorClean, empresaData.colaboradores]);

  const myAssignedFefo = useMemo(() => {
    if (!checklistDone) return [];
    return fefoDemands.filter(t => {
      if (!t.solicitadoPorConferente) return false;
      if (t.status === 'done') return false;
      return true;
    });
  }, [checklistDone, fefoDemands]);

  const matchesActiveUser = (candidateName?: string): boolean => {
    if (!candidateName) return false;
    return (
      isSameCollaborator(candidateName, activeOperatorClean, empresaData.colaboradores) ||
      matchesOperadorFilter(candidateName, effectiveOperatorName)
    );
  };

  const toTimestampMs = (isoOrMs?: string | number): number => {
    if (typeof isoOrMs === 'number' && Number.isFinite(isoOrMs)) return isoOrMs;
    if (!isoOrMs) return 0;
    const ms = new Date(isoOrMs).getTime();
    return Number.isFinite(ms) ? ms : 0;
  };

  // Completed items scoped by logged-in user (or whole team when historyScope === 'all')
  const myCompletedEfc = useMemo(() => {
    if (!checklistDone) return [];
    return efcVehicles
      .filter(v => {
        if (v.isRecarga || v.tipoCarga === 'Recarga' || v.statusCarregamento !== 'Finalizado') return false;
        if (historyScope === 'all') return true;
        return (
          matchesActiveUser(v.operadorExecutorCarregamento) ||
          (Array.isArray(v.operadoresExecutoresCarregamento) &&
            v.operadoresExecutoresCarregamento.some(op => matchesActiveUser(op)))
        );
      })
      .sort((a, b) => {
        const bAny = b as any;
        const aAny = a as any;
        return (
          toTimestampMs(bAny.timestampFimCarregamento || bAny.dataHoraFim) -
          toTimestampMs(aAny.timestampFimCarregamento || aAny.dataHoraFim)
        );
      });
  }, [checklistDone, efcVehicles, historyScope, activeOperatorClean, effectiveOperatorName, empresaData.colaboradores]);
  
  const myCompletedEfd = useMemo(() => {
    if (!checklistDone) return [];
    return efcVehicles
      .filter(v => {
        if (v.statusDescarregamento !== 'Finalizado') return false;
        if (historyScope === 'all') return true;
        return (
          matchesActiveUser(v.operadorExecutorDescarregamento) ||
          (Array.isArray(v.operadoresExecutoresDescarregamento) &&
            v.operadoresExecutoresDescarregamento.some(op => matchesActiveUser(op)))
        );
      })
      .sort((a, b) => {
        const bAny = b as any;
        const aAny = a as any;
        return (
          toTimestampMs(bAny.timestampFimDescarregamento || bAny.dataHoraFim) -
          toTimestampMs(aAny.timestampFimDescarregamento || aAny.dataHoraFim)
        );
      });
  }, [checklistDone, efcVehicles, historyScope, activeOperatorClean, effectiveOperatorName, empresaData.colaboradores]);

  const myCompletedTmrSessions = useMemo(() => {
    if (!checklistDone) return [];
    return tmrSessions.filter(s =>
      historyScope === 'all' ? true : matchesOperadorFilter(s.operador, effectiveOperatorName)
    );
  }, [checklistDone, tmrSessions, historyScope, effectiveOperatorName]);

  const myCompletedTmr = useMemo(() => {
    if (!checklistDone) return [];

    // Avoid duplicate counting if a timer session is linked to a TmrDemand
    const coveredDemandIds = new Set(
      tmrSessions.map(s => s.demandId).filter((id): id is string => Boolean(id))
    );

    const doneTmr = tmrDemands
      .filter(t => {
        if (t.status !== 'done') return false;
        if (coveredDemandIds.has(t.id)) return false;
        if (historyScope === 'all') return true;
        const execName = (t.operadorExecutor || '').trim();
        if (execName) return matchesActiveUser(execName);
        if (matchesActiveUser(t.operadorDesignado)) return true;
        if (Array.isArray(t.operadoresAtribuidos) && t.operadoresAtribuidos.some(o => matchesActiveUser(o))) {
          return true;
        }
        return false;
      })
      .map(t => ({
        ...t,
        _sortMs: toTimestampMs(t.finalizadoEm || t.iniciadoEm || t.criadoEm)
      }));

    const doneRecargas = efcVehicles
      .filter(v => {
        if (!((v.isRecarga || v.tipoCarga === 'Recarga') && v.statusCarregamento === 'Finalizado')) {
          return false;
        }
        if (historyScope === 'all') return true;
        return (
          matchesActiveUser(v.operadorExecutorCarregamento) ||
          (Array.isArray(v.operadoresExecutoresCarregamento) &&
            v.operadoresExecutoresCarregamento.some(op => matchesActiveUser(op)))
        );
      })
      .map(v => {
        const vAny = v as any;
        const endRef = vAny.timestampFimCarregamento || vAny.dataHoraFim || vAny.horarioFimReal || undefined;
        const startRef = vAny.timestampInicioCarregamento || vAny.dataHoraInicio || vAny.criadoEm || vAny.horarioInicioReal || undefined;
        return {
          id: v.id,
          carreta: v.placa || 'Recarga EFC',
          revendaNome: v.tipoCarga || 'Recarga',
          tipoDemanda: 'Recarga' as const,
          status: 'done' as const,
          duracaoMin: v.duracaoCarregamentoMin || 15,
          operadorExecutor: v.operadorExecutorCarregamento || activeOperatorClean,
          operadorDesignado: v.operadorExecutorCarregamento || activeOperatorClean,
          iniciadoEm: startRef,
          finalizadoEm: endRef,
          instrucoes: 'Recarga EFC',
          _sortMs: toTimestampMs(endRef || startRef)
        };
      });

    const doneSessionsAsTmr = myCompletedTmrSessions.map(s => ({
      id: s.id,
      carreta: s.carreta,
      revendaNome: `${s.tipoProcesso} de Carreta (Timer TMR)`,
      tipoDemanda: 'Carreta' as const,
      tipoProcesso: s.tipoProcesso,
      pausedTotalMs: s.pausedTotalMs,
      netSeconds: s.netSeconds,
      status: 'done' as const,
      duracaoMin: s.duracaoMin,
      operadorExecutor: s.operador,
      operadorDesignado: s.operador,
      iniciadoEm: new Date(s.startMs).toISOString(),
      finalizadoEm: new Date(s.endMs).toISOString(),
      instrucoes: `${s.tipoProcesso} · Pausa descontada: ${formatSecondsToClock(Math.floor((s.pausedTotalMs || 0) / 1000))}`,
      _sortMs: s.endMs || s.startMs
    }));

    return [...doneSessionsAsTmr, ...doneTmr, ...doneRecargas].sort((a: any, b: any) => (b._sortMs || 0) - (a._sortMs || 0));
  }, [checklistDone, tmrSessions, tmrDemands, efcVehicles, myCompletedTmrSessions, historyScope, activeOperatorClean, effectiveOperatorName, empresaData.colaboradores]);

  const myCompletedPicking = useMemo(() => {
    if (!checklistDone) return [];
    return tasks
      .filter(t => {
        if (t.status !== 'done') return false;
        if (historyScope === 'all') return true;
        return matchesActiveUser(t.operador);
      })
      .sort((a, b) => toTimestampMs(b.finalizadoEm || b.iniciadoEm || b.criadoEm) - toTimestampMs(a.finalizadoEm || a.iniciadoEm || a.criadoEm));
  }, [checklistDone, tasks, historyScope, activeOperatorClean, effectiveOperatorName, empresaData.colaboradores]);

  const myCompletedFefo = useMemo(() => {
    if (!checklistDone) return [];
    return fefoDemands
      .filter(t => {
        if (t.status !== 'done') return false;
        if (historyScope === 'all') return true;
        if (!t.operadorExecutor) return false;
        return matchesActiveUser(t.operadorExecutor);
      })
      .sort((a, b) => toTimestampMs((b as any).finalizadoEm || b.solicitadoEm) - toTimestampMs((a as any).finalizadoEm || a.solicitadoEm));
  }, [checklistDone, fefoDemands, historyScope, activeOperatorClean, effectiveOperatorName, empresaData.colaboradores]);

  const filteredCompletedTmrForSubtab = useMemo(() => {
    if (tmrHistoryProcessFilter === 'all') return myCompletedTmr;
    return myCompletedTmr.filter((t: any) => {
      const proc = (t.tipoProcesso || '').toString().toLowerCase();
      const tipoDem = (t.tipoDemanda || '').toString().toLowerCase();
      const tipoCarga = (t.tipoCarga || '').toString().toLowerCase();
      if (tmrHistoryProcessFilter === 'Recarga') {
        return tipoDem === 'recarga' || tipoCarga.includes('recarga');
      }
      if (tmrHistoryProcessFilter === 'Descarregamento') {
        return proc.includes('descar');
      }
      return proc.includes('carreg') || (!proc && tipoDem !== 'recarga' && !tipoCarga.includes('recarga'));
    });
  }, [myCompletedTmr, tmrHistoryProcessFilter]);

  const consolidatedHistoryItems = useMemo(() => {
    if (!checklistDone) return [];
    type HistEntry = {
      key: string;
      cat: 'tmr' | 'rr' | 'efc' | 'efd' | 'fefo';
      badge: string;
      title: string;
      subtitle: string;
      operator: string;
      startLabel?: string;
      endLabel?: string;
      durationLabel: string;
      statusLabel: string;
      isCompliant: boolean;
      sortMs: number;
    };

    const entries: HistEntry[] = [];

    myCompletedTmr.forEach((t: any) => {
      const isRecarga = t.tipoDemanda === 'Recarga' || (t.tipoCarga || '').toLowerCase().includes('recarga');
      const isTerceiro = t.tipoDemanda === 'Terceiros' || (t.carreta || '').toLowerCase().includes('terceiro');
      const slaLimit = isRecarga || isTerceiro ? 50 : TMR_CARRETA_META_MINUTES;
      const duration = t.duracaoMin || 0;
      const hitMeta = duration <= slaLimit;
      const procLabel = t.tipoProcesso
        ? `TMR ${t.tipoProcesso.toUpperCase()}`
        : isRecarga
        ? 'TMR RECARGA'
        : isTerceiro
        ? 'TMR TERCEIROS'
        : 'DEMANDA TMR';
      const sortMs = toTimestampMs(t.finalizadoEm || t.iniciadoEm || t.criadoEm);
      entries.push({
        key: `hist_tmr_${t.id}`,
        cat: 'tmr',
        badge: procLabel,
        title: `Carreta: ${t.carreta || t.id} · ${t.revendaNome || 'TMR'}`,
        subtitle: t.instrucoes || 'Movimentação TMR',
        operator: t.operadorExecutor || t.operadorDesignado || effectiveOperatorName,
        startLabel: t.iniciadoEm ? new Date(t.iniciadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : undefined,
        endLabel: t.finalizadoEm ? new Date(t.finalizadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : undefined,
        durationLabel: `${formatMinutesToHourMin(duration)} (${duration} min)`,
        statusLabel: hitMeta
          ? `✓ Na Meta ≤ ${isRecarga || isTerceiro ? '50m' : TMR_CARRETA_META_LABEL}`
          : `⚠ Acima de ${isRecarga || isTerceiro ? '50m' : TMR_CARRETA_META_LABEL}`,
        isCompliant: hitMeta,
        sortMs
      });
    });

    myCompletedPicking.forEach(t => {
      const tAny = t as any;
      const duration = t.duracaoMin || 1;
      const hitMeta = duration <= 5;
      const sortMs = toTimestampMs(t.finalizadoEm || t.iniciadoEm || t.criadoEm);
      entries.push({
        key: `hist_rr_${t.id}`,
        cat: 'rr',
        badge: 'RESSUPRIMENTO R&R',
        title: `SKU ${t.codigo} · ${t.descricao}`,
        subtitle: `${tAny.tipoOperacao || tAny.operacao || 'Ressuprimento'} · Qtd: ${t.quantidade || tAny.caixas || 1} cx/pal · Conferente: ${t.conferente || '—'}`,
        operator: t.operador || effectiveOperatorName,
        startLabel: t.iniciadoEm ? new Date(t.iniciadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : undefined,
        endLabel: t.finalizadoEm ? new Date(t.finalizadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : undefined,
        durationLabel: `${duration} min`,
        statusLabel: hitMeta ? '✓ No Prazo (≤5m)' : '⚠ Excedeu SLA (>5m)',
        isCompliant: hitMeta,
        sortMs
      });
    });

    myCompletedEfc.forEach(v => {
      const vAny = v as any;
      const sortMs = toTimestampMs(vAny.timestampFimCarregamento || vAny.dataHoraFim || vAny.criadoEm);
      entries.push({
        key: `hist_efc_${v.id}`,
        cat: 'efc',
        badge: 'CARREGAMENTO EFC',
        title: `Placa: ${v.placa} · Mapa ${v.mapa}`,
        subtitle: `Início: ${v.horaInicioCarregamento || '--:--'} · Fim: ${v.horaFimCarregamento || '--:--'}`,
        operator: v.operadorExecutorCarregamento || effectiveOperatorName,
        durationLabel: `${v.duracaoCarregamentoMin || 15} min`,
        statusLabel: v.efcCompliant ? '✓ No Prazo' : '⚠ Atrasado',
        isCompliant: Boolean(v.efcCompliant),
        sortMs
      });
    });

    myCompletedEfd.forEach(v => {
      const vAny = v as any;
      const sortMs = toTimestampMs(vAny.timestampFimDescarregamento || vAny.dataHoraFim || vAny.criadoEm);
      entries.push({
        key: `hist_efd_${v.id}`,
        cat: 'efd',
        badge: 'DESCARREGAMENTO EFD',
        title: `Placa: ${v.placa} · Mapa ${v.mapa}`,
        subtitle: `Início: ${v.horaInicioDescarregamento || '--:--'} · Fim: ${v.horaFimDescarregamento || '--:--'}`,
        operator: v.operadorExecutorDescarregamento || effectiveOperatorName,
        durationLabel: `${v.duracaoDescarregamentoMin || 20} min`,
        statusLabel: v.efdCompliant ? '✓ No Prazo' : '⚠ Atrasado',
        isCompliant: Boolean(v.efdCompliant),
        sortMs
      });
    });

    myCompletedFefo.forEach(v => {
      const vAny = v as any;
      const duration = v.duracaoMin || 6;
      const sortMs = toTimestampMs(vAny.finalizadoEm || v.solicitadoEm);
      entries.push({
        key: `hist_fefo_${v.id}`,
        cat: 'fefo',
        badge: 'REALOCAÇÃO FEFO',
        title: `SKU: ${v.codigo} · ${v.descricao}`,
        subtitle: `Mover de ${v.ruaOndeEsta} ➔ ${v.ruaOndePrecisaEstar}${v.quantidadeCaixas ? ` (${v.quantidadeCaixas} cx)` : ''}`,
        operator: v.operadorExecutor || effectiveOperatorName,
        endLabel: v.solicitadoEm ? new Date(v.solicitadoEm).toLocaleDateString('pt-BR') : undefined,
        durationLabel: `${duration} min`,
        statusLabel: duration <= 15 ? '✓ Concluída (≤15m)' : '✓ Concluída',
        isCompliant: duration <= 15,
        sortMs
      });
    });

    return entries.sort((a, b) => b.sortMs - a.sortMs);
  }, [checklistDone, myCompletedTmr, myCompletedPicking, myCompletedEfc, myCompletedEfd, myCompletedFefo, effectiveOperatorName]);

  // Total operations count
  const totalOpsCompleted = myCompletedEfc.length + myCompletedEfd.length + myCompletedTmr.length + myCompletedPicking.length + myCompletedFefo.length;

  // Total duration & Average duration calculation
  const avgOperationDuration = useMemo(() => {
    if (!checklistDone) return 0;
    const totalDurations = [
      ...myCompletedEfc.map(v => v.duracaoCarregamentoMin || 15),
      ...myCompletedEfd.map(v => v.duracaoDescarregamentoMin || 20),
      ...myCompletedTmr.map(t => t.duracaoMin || 15),
      ...myCompletedPicking.map(t => t.duracaoMin || 10),
      ...myCompletedFefo.map(t => t.duracaoMin || 10)
    ];
    return totalDurations.length > 0 
      ? Math.round(totalDurations.reduce((a, b) => a + b, 0) / totalDurations.length) 
      : 0;
  }, [checklistDone, myCompletedEfc, myCompletedEfd, myCompletedTmr, myCompletedPicking, myCompletedFefo]);

  // Hectoliters & Pallets replenished in Picking
  const totalPalletsPicking = useMemo(() => {
    if (!checklistDone) return 0;
    return myCompletedPicking.reduce((acc, t) => acc + (t.quantidade || 0), 0);
  }, [checklistDone, myCompletedPicking]);

  const totalHectolitersPicking = useMemo(() => {
    if (!checklistDone) return 0;
    return Math.round(totalPalletsPicking * 48.5 * 10) / 10;
  }, [checklistDone, totalPalletsPicking]);

  // Vehicle Counts for assigned (Pernoite & 03.111.49.02 sorted to top)
  const efcPendingVehicles = useMemo(() => {
    if (!checklistDone) return [];
    return myAssignedVehicles.filter(v => v.statusCarregamento !== 'Finalizado');
  }, [checklistDone, myAssignedVehicles]);

  const efdPendingVehicles = useMemo(() => {
    if (!checklistDone) return [];
    return myAssignedVehicles
      .filter(v => {
        const isLoadedOrPernoite = v.statusCarregamento === 'Finalizado' || v.pernoiteMarked === true || v.statusDescarregamento === 'Pernoite';
        const isNotDischarged = v.statusDescarregamento !== 'Finalizado';
        return isLoadedOrPernoite && isNotDischarged;
      })
      .sort((a, b) => {
        const aPernoite = (a.pernoiteMarked || a.statusDescarregamento === 'Pernoite' || a.placa?.includes('03.111.49.02')) ? 1 : 0;
        const bPernoite = (b.pernoiteMarked || b.statusDescarregamento === 'Pernoite' || b.placa?.includes('03.111.49.02')) ? 1 : 0;
        return bPernoite - aPernoite;
      });
  }, [checklistDone, myAssignedVehicles]);

  const tercerosVehicles = useMemo(() => {
    if (!checklistDone) return [];
    return myAssignedVehicles.filter(v => (v.tipoCarga || '').toLowerCase().includes('terceiro'));
  }, [checklistDone, myAssignedVehicles]);

  const pernoiteVehicles = useMemo(() => {
    if (!checklistDone) return [];
    return myAssignedVehicles.filter(v => v.statusDescarregamento === 'Pernoite' || v.pernoiteMarked === true);
  }, [checklistDone, myAssignedVehicles]);

  return (
    <div className="flex flex-col gap-6">
      {/* CHECKLIST ESCREVER BLOCK COVERS FULL PAGE IF LOCKED */}
      {!checklistDone ? (
        <EmpilhadorPreOperationChecklist
          operatorName={user.nome || operatorName}
          checklistStorageKey={checklistStorageKey}
          onConfirm={() => setChecklistDone(true)}
          triggerToast={triggerToast}
        />
      ) : (
        <div className="flex flex-col gap-6">

          {/* PAINEL EXCLUSIVO DO OPERADOR EMPILHADOR - PNP E METAS VS REAL */}
          <OperationalCollaboratorPnpBanner user={user} theme={theme} />

          {/* ACTIVE OPERATOR USER BADGE & PRODUCTIVITY KPI HEADER */}
          <div className="g-card p-4 sm:p-5 border-l-4 border-l-amber-500 bg-[#11151c]">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3.5 border-b border-[#222d3a] pb-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 font-bold text-lg shrink-0">
                  🚜
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] font-bold text-amber-400 uppercase tracking-widest block">OPERADOR LOGADO NA PLATAFORMA</span>
                  <h3 className="text-sm sm:text-base font-black text-white flex items-center gap-2 flex-wrap">
                    <span className="truncate">{user.nome || operatorName}</span>
                    <span className="text-[9px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded-full font-mono shrink-0">
                      ● Ativo
                    </span>
                  </h3>
                </div>
              </div>

              <div className="flex flex-col items-start md:items-end gap-1.5 w-full md:w-auto">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Atribuição Automática</span>
                  <button
                    type="button"
                    onClick={handleRedoChecklist}
                    className="text-[10px] text-slate-300 hover:text-amber-300 font-bold bg-[#151b23] border border-[#222d3a] hover:border-amber-500/40 px-2.5 py-1 rounded-lg cursor-pointer transition-all"
                    title="Refazer checagem do checklist pré-operação"
                  >
                    ✓ Checklist Ativo (Refazer)
                  </button>
                </div>
                <span className="text-[11px] sm:text-xs font-semibold text-slate-300">
                  Todas as inicializações e conclusões serão registradas em seu nome.
                </span>
              </div>
            </div>

            {/* PRODUCTIVITY CARDS */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-3 mt-4">
              <div className="p-3 bg-[#151b23] border border-[#222d3a] rounded-xl flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2 text-slate-400 mb-1.5">
                  <span className="text-[9px] font-bold uppercase tracking-wider leading-tight">Tempo Médio / Op</span>
                  <span className="w-7 h-7 rounded-lg bg-amber-500/10 flex items-center justify-center shrink-0">
                    <Clock className="w-3.5 h-3.5 text-amber-400" />
                  </span>
                </div>
                <div>
                  <span className="text-lg sm:text-xl font-black text-amber-400 block">{avgOperationDuration} min</span>
                  <span className="text-[9px] text-slate-400">Duração média por demanda</span>
                </div>
              </div>

              <div className="p-3 bg-[#151b23] border border-[#222d3a] rounded-xl flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2 text-slate-400 mb-1.5">
                  <span className="text-[9px] font-bold uppercase tracking-wider leading-tight">Ressuprimento Picking</span>
                  <span className="w-7 h-7 rounded-lg bg-emerald-500/10 flex items-center justify-center shrink-0">
                    <Package className="w-3.5 h-3.5 text-emerald-400" />
                  </span>
                </div>
                <div>
                  <span className="text-lg sm:text-xl font-black text-emerald-400 block">{totalHectolitersPicking} HL</span>
                  <span className="text-[9px] text-slate-400">{totalPalletsPicking} paletes no picking</span>
                </div>
              </div>

              <div className="p-3 bg-[#151b23] border border-[#222d3a] rounded-xl flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2 text-slate-400 mb-1.5">
                  <span className="text-[9px] font-bold uppercase tracking-wider leading-tight">Realocações FEFO</span>
                  <span className="w-7 h-7 rounded-lg bg-red-500/10 flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
                  </span>
                </div>
                <div>
                  <span className="text-lg sm:text-xl font-black text-red-400 block">{myCompletedFefo.length} concluídas</span>
                  <span className="text-[9px] text-slate-400">{myAssignedFefo.filter(t => t.status !== 'done').length} pendentes</span>
                </div>
              </div>

              <div className="p-3 bg-[#151b23] border border-[#222d3a] rounded-xl flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2 text-slate-400 mb-1.5">
                  <span className="text-[9px] font-bold uppercase tracking-wider leading-tight">Demanda TMR</span>
                  <span className="w-7 h-7 rounded-lg bg-purple-500/10 flex items-center justify-center shrink-0">
                    <Layers className="w-3.5 h-3.5 text-purple-400" />
                  </span>
                </div>
                <div>
                  <span className="text-lg sm:text-xl font-black text-purple-400 block">{myCompletedTmr.length} concluídas</span>
                  <span className="text-[9px] text-slate-400">
                    {myAssignedTmr.filter(t => t.status !== 'done').length} pendentes · Carretas & Recargas
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* QUADRO DE DEMANDAS TABS */}
          <div className="g-card p-3.5 sm:p-6 flex flex-col gap-4 sm:gap-5">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 border-b border-[#222d3a] pb-4">
              <div>
                <h4 className="font-sans font-bold text-xs uppercase tracking-wider text-[#f5a623] flex items-center gap-2">
                  <Activity className="w-4 h-4 text-amber-400 shrink-0" /> QUADRO DE DEMANDAS DO DIA DOS EMPILHADORES
                </h4>
                <p className="text-[10px] text-slate-400 font-medium mt-1">
                  Ciclo Operacional Ativo: TMR (Carretas & Recargas) ➔ Ressuprimento (R&R) ➔ Realocação FEFO ➔ Histórico Consolidado
                </p>
              </div>

              {/* TMR PRODUTIVIDADE OPERADORES HEADER BADGE (SUBSTITUI INICIAR/ENCERRAR JORNADA) */}
              <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
                <div className="px-3 py-2 rounded-xl bg-[#151b23] border border-purple-500/30 text-[11px] font-bold text-slate-300 flex items-center gap-2 w-full md:w-auto justify-center md:justify-start">
                  <Clock className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                  <span>
                    TMR Produtividade Operadores · Meta Média:{' '}
                    <strong className="text-amber-400 font-mono">≤ {TMR_CARRETA_META_LABEL} / carreta</strong>
                  </span>
                </div>
              </div>
            </div>

            {/* TAB SELECTORS - 4 OPERATIONAL TABS */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 bg-[#151b23] border border-[#222d3a] p-2 rounded-xl w-full">
              <button
                onClick={() => setDemandTab('tmr')}
                className={`px-2 sm:px-3 py-2.5 min-h-[44px] rounded-lg font-sans font-bold text-[10.5px] sm:text-xs uppercase tracking-normal sm:tracking-wider transition-colors cursor-pointer flex items-center justify-center gap-1 sm:gap-1.5 ${
                  demandTab === 'tmr'
                    ? 'bg-purple-600 text-white font-black'
                    : 'text-slate-400 hover:text-white bg-transparent'
                }`}
              >
                <Layers className="w-4 h-4 shrink-0" />
                <span className="truncate">1. TMR</span>
                <span className="bg-purple-950 text-purple-200 text-[9px] px-1.5 py-0.5 rounded-full font-mono font-bold shrink-0">
                  {myAssignedTmr.filter(t => t.status !== 'done').length}
                </span>
              </button>

              <button
                onClick={() => setDemandTab('rr')}
                className={`px-2 sm:px-3 py-2.5 min-h-[44px] rounded-lg font-sans font-bold text-[10.5px] sm:text-xs uppercase tracking-normal sm:tracking-wider transition-colors cursor-pointer flex items-center justify-center gap-1 sm:gap-1.5 ${
                  demandTab === 'rr'
                    ? 'bg-emerald-600 text-white font-black'
                    : 'text-slate-400 hover:text-white bg-transparent'
                }`}
              >
                <Package className="w-4 h-4 shrink-0" />
                <span className="truncate">2. Ressupr.</span>
                <span className="bg-emerald-950 text-emerald-200 text-[9px] px-1.5 py-0.5 rounded-full font-mono font-bold shrink-0">
                  {myAssignedTasks.filter(t => t.status !== 'done').length}
                </span>
              </button>

              <button
                onClick={() => setDemandTab('realocacao_dedo')}
                className={`px-2 sm:px-3 py-2.5 min-h-[44px] rounded-lg font-sans font-bold text-[10.5px] sm:text-xs uppercase tracking-normal sm:tracking-wider transition-colors cursor-pointer flex items-center justify-center gap-1 sm:gap-1.5 ${
                  demandTab === 'realocacao_dedo'
                    ? 'bg-red-600 text-white font-black'
                    : 'text-slate-400 hover:text-white bg-transparent'
                }`}
              >
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300" />
                <span className="truncate">3. Realoc.</span>
                <span className="bg-red-950 text-red-200 text-[9px] px-1.5 py-0.5 rounded-full font-mono font-bold shrink-0">
                  {myAssignedFefo.filter(t => t.status !== 'done').length}
                </span>
              </button>

              <button
                onClick={() => setDemandTab('historico')}
                className={`px-2 sm:px-3 py-2.5 min-h-[44px] rounded-lg font-sans font-bold text-[10.5px] sm:text-xs uppercase tracking-normal sm:tracking-wider transition-colors cursor-pointer flex items-center justify-center gap-1 sm:gap-1.5 ${
                  demandTab === 'historico'
                    ? 'bg-cyan-600 text-white font-black'
                    : 'text-slate-400 hover:text-white bg-transparent'
                }`}
              >
                <History className="w-4 h-4 shrink-0" />
                <span className="truncate">4. Histórico</span>
                <span className="bg-cyan-950 text-cyan-200 text-[9px] px-1.5 py-0.5 rounded-full font-mono shrink-0">
                  {totalOpsCompleted}
                </span>
              </button>
            </div>

            {/* ABA 2: TMR REVENDAS / DELEGADAS PELO CONFERENTE */}
            {demandTab === 'tmr' && (
              <div className="flex flex-col gap-4">
                {/* TMR TIMER — PRODUTIVIDADE OPERADORES (CARREGAMENTO / DESCARREGAMENTO DE CARRETAS) */}
                <div
                  className={`rounded-2xl border p-4 sm:p-5 ${
                    activeTmrTimer.status === 'running'
                      ? 'bg-emerald-950/20 border-emerald-500/50'
                      : activeTmrTimer.status === 'paused'
                      ? 'bg-amber-950/20 border-amber-500/50'
                      : 'bg-[#11151c] border-purple-500/35'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 mb-4 border-b border-[#222d3a]">
                    <div className="flex items-center gap-2">
                      <span className="font-sans font-black text-xs sm:text-sm tracking-wide sm:tracking-widest text-amber-400 uppercase flex items-center gap-2">
                        🚛 TMR TIMER — PRODUTIVIDADE OPERADORES
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 tracking-wider font-semibold">
                      META MÉDIA CARRETA:{' '}
                      <strong className="text-amber-400 font-mono">
                        ≤ {TMR_CARRETA_META_LABEL} ({TMR_CARRETA_META_MINUTES} min)
                      </strong>
                    </div>
                  </div>

                  {/* Seleção de Processo (Carregamento vs Descarregamento) & Lista Suspensa de Placas */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 mb-4 items-start">
                    <div className="lg:col-span-6 flex flex-col gap-1.5">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 text-center lg:text-left">
                        Tipo de Processo na Carreta
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={activeTmrTimer.status !== 'idle'}
                          onClick={() => setSelectedTipoProcesso('Carregamento')}
                          className={`px-2 sm:px-3 py-2.5 min-h-[44px] rounded-xl text-[10.5px] sm:text-xs font-black uppercase tracking-normal sm:tracking-wider flex items-center justify-center gap-1 sm:gap-2 border transition-colors ${
                            (activeTmrTimer.status === 'idle' ? selectedTipoProcesso : activeTmrTimer.tipoProcesso) === 'Carregamento'
                              ? 'bg-amber-500 text-slate-950 border-amber-300'
                              : 'bg-[#151b23] text-slate-300 border-[#222d3a] hover:border-amber-500/40'
                          } ${activeTmrTimer.status !== 'idle' ? 'opacity-80 cursor-not-allowed' : 'cursor-pointer'}`}
                        >
                          <Truck className="w-4 h-4 shrink-0" />
                          <span className="whitespace-nowrap">Carregamento</span>
                        </button>

                        <button
                          type="button"
                          disabled={activeTmrTimer.status !== 'idle'}
                          onClick={() => setSelectedTipoProcesso('Descarregamento')}
                          className={`px-2 sm:px-3 py-2.5 min-h-[44px] rounded-xl text-[10.5px] sm:text-xs font-black uppercase tracking-normal sm:tracking-wider flex items-center justify-center gap-1 sm:gap-2 border transition-colors ${
                            (activeTmrTimer.status === 'idle' ? selectedTipoProcesso : activeTmrTimer.tipoProcesso) === 'Descarregamento'
                              ? 'bg-sky-500 text-slate-950 border-sky-300'
                              : 'bg-[#151b23] text-slate-300 border-[#222d3a] hover:border-sky-500/40'
                          } ${activeTmrTimer.status !== 'idle' ? 'opacity-80 cursor-not-allowed' : 'cursor-pointer'}`}
                        >
                          <Truck className="w-4 h-4 shrink-0" />
                          <span className="sm:hidden whitespace-nowrap">Descarga</span>
                          <span className="hidden sm:inline whitespace-nowrap">Descarregamento</span>
                        </button>
                      </div>
                    </div>

                    <div
                      className={`lg:col-span-6 flex flex-col gap-2 rounded-xl transition-colors ${
                        activeTmrTimer.status === 'idle' && carretaSelectionError && !carretaPlacaInput
                          ? 'p-2.5 bg-rose-950/20 border border-rose-500/70'
                          : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                          Carreta / Placa (Selecione 1 das 3)
                        </span>
                        {normalizeCarretaPlate(
                          activeTmrTimer.status === 'idle' ? carretaPlacaInput : activeTmrTimer.carreta
                        ) ? (
                          <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                            ✓ {normalizeCarretaPlate(activeTmrTimer.status === 'idle' ? carretaPlacaInput : activeTmrTimer.carreta)}
                          </span>
                        ) : (
                          <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-300">
                            Obrigatório
                          </span>
                        )}
                      </div>

                      {/* Seleção rápida com 1 toque para as 3 carretas fixas */}
                      <div className="grid grid-cols-3 gap-2">
                        {FIXED_TMR_CARRETA_PLATES.map(plate => {
                          const currentPlate = normalizeCarretaPlate(
                            activeTmrTimer.status === 'idle' ? carretaPlacaInput : activeTmrTimer.carreta
                          );
                          const isSelected = currentPlate === plate;
                          const plateSummary = todayCarretasSummary.find(c => c.carreta === plate);

                          return (
                            <button
                              key={`quick_plate_${plate}`}
                              type="button"
                              disabled={activeTmrTimer.status !== 'idle'}
                              onClick={() => handleSelectCarretaPlate(plate)}
                              className={`px-2 py-2.5 min-h-[44px] rounded-xl border font-mono font-black text-xs tracking-wider transition-colors flex flex-col items-center justify-center gap-0.5 ${
                                isSelected
                                  ? 'bg-amber-500 text-slate-950 border-amber-300 shadow-sm'
                                  : 'bg-[#151b23] text-slate-200 border-[#222d3a] hover:border-amber-500/45'
                              } ${activeTmrTimer.status !== 'idle' ? 'opacity-80 cursor-not-allowed' : 'cursor-pointer'}`}
                            >
                              <span>{plate}</span>
                              <span
                                className={`text-[9px] font-sans font-bold uppercase ${
                                  isSelected
                                    ? 'text-slate-900'
                                    : plateSummary?.hasBothProcesses
                                    ? 'text-emerald-400'
                                    : (plateSummary?.totalProcessosCount || 0) > 0
                                    ? 'text-sky-400'
                                    : 'text-slate-500'
                                }`}
                              >
                                {plateSummary?.hasBothProcesses
                                  ? `TMR ${plateSummary.tmrCicloFormattedHHMM}`
                                  : plateSummary && plateSummary.descarregamentoCount > 0
                                  ? `Desc ${plateSummary.descarregamentoAvgFormattedHHMM}`
                                  : plateSummary && plateSummary.carregamentoCount > 0
                                  ? `Carreg ${plateSummary.carregamentoAvgFormattedHHMM}`
                                  : 'Sem reg.'}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="relative flex-1 min-w-0">
                          <select
                            aria-label="Selecionar placa da carreta"
                            disabled={activeTmrTimer.status !== 'idle'}
                            value={normalizeCarretaPlate(
                              activeTmrTimer.status === 'idle' ? carretaPlacaInput : activeTmrTimer.carreta
                            )}
                            onChange={e => {
                              const val = normalizeCarretaPlate(e.target.value);
                              if (val) {
                                handleSelectCarretaPlate(val);
                              } else {
                                handleClearSelectedCarretaPlate();
                              }
                            }}
                            className={`w-full min-h-[42px] appearance-none pl-4 pr-10 rounded-xl bg-[#151b23] border text-xs sm:text-sm font-mono font-black text-center tracking-wider uppercase outline-none transition-colors ${
                              (activeTmrTimer.status === 'idle' ? carretaPlacaInput : activeTmrTimer.carreta)
                                ? 'border-amber-400/60 text-amber-300'
                                : 'border-rose-500/40 text-slate-300 hover:border-amber-500/50'
                            } ${activeTmrTimer.status !== 'idle' ? 'opacity-80 cursor-not-allowed' : 'cursor-pointer'}`}
                          >
                            <option value="" className="bg-[#11151c] text-slate-400 font-sans font-bold">
                              Selecionar carreta obrigatória...
                            </option>
                            {carretaPlatesList.map(plate => (
                              <option key={plate} value={plate} className="bg-[#11151c] text-white font-mono font-bold">
                                {plate}
                              </option>
                            ))}
                          </select>
                          <ChevronDown className="w-4 h-4 text-amber-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                        </div>

                        <button
                          type="button"
                          disabled={activeTmrTimer.status !== 'idle'}
                          onClick={() => setShowAddCarretaInput(prev => !prev)}
                          title="Adicionar outra placa na lista"
                          aria-label="Adicionar outra placa na lista"
                          className={`w-[42px] h-[42px] shrink-0 rounded-xl border flex items-center justify-center transition-colors ${
                            activeTmrTimer.status !== 'idle'
                              ? 'bg-[#151b23] border-[#222d3a] text-slate-500 opacity-60 cursor-not-allowed'
                              : showAddCarretaInput
                              ? 'bg-slate-700 border-slate-500 text-white cursor-pointer'
                              : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-300 cursor-pointer'
                          }`}
                        >
                          <Plus className="w-4 h-4 shrink-0" />
                        </button>

                        {(activeTmrTimer.status === 'idle' && carretaPlacaInput) && (
                          <button
                            type="button"
                            onClick={handleClearSelectedCarretaPlate}
                            title="Limpar carreta selecionada"
                            aria-label="Limpar carreta selecionada"
                            className="px-3 h-[42px] shrink-0 rounded-xl bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/35 text-rose-300 text-[10px] font-black uppercase flex items-center justify-center gap-1 cursor-pointer transition-colors"
                          >
                            <X className="w-3.5 h-3.5 shrink-0" />
                            <span className="hidden sm:inline">Limpar</span>
                          </button>
                        )}

                        {activeTmrTimer.status === 'idle' &&
                          carretaPlacaInput &&
                          !isFixedTmrCarretaPlate(carretaPlacaInput) && (
                            <button
                              type="button"
                              onClick={() => handleDeleteCustomCarretaPlate(carretaPlacaInput)}
                              title="Remover placa cadastrada da lista"
                              aria-label="Remover placa cadastrada da lista"
                              className="w-[42px] h-[42px] shrink-0 rounded-xl bg-[#151b23] hover:bg-rose-500/20 border border-[#222d3a] hover:border-rose-500/40 text-slate-400 hover:text-rose-300 flex items-center justify-center cursor-pointer transition-colors"
                            >
                              <Trash2 className="w-4 h-4 shrink-0" />
                            </button>
                          )}
                      </div>

                      {showAddCarretaInput && activeTmrTimer.status === 'idle' && (
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 p-2.5 rounded-xl bg-[#0d1218] border border-amber-500/40 mt-1">
                          <input
                            type="text"
                            value={newCarretaPlateDraft}
                            onChange={e => setNewCarretaPlateDraft(e.target.value.toUpperCase())}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddCustomCarretaPlate();
                              }
                            }}
                            placeholder="Digite a placa (Ex: ABC1D23)"
                            className="flex-1 px-3 py-2 min-h-[40px] rounded-lg bg-[#151b23] border border-[#222d3a] focus:border-amber-400 text-xs font-mono font-bold text-center sm:text-left text-white uppercase outline-none"
                          />
                          <div className="grid grid-cols-2 sm:flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={handleAddCustomCarretaPlate}
                              className="px-3 py-2 min-h-[40px] rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-black uppercase flex items-center justify-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5 shrink-0" />
                              <span>Adicionar</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setShowAddCarretaInput(false);
                                setNewCarretaPlateDraft('');
                              }}
                              className="px-3 py-2 min-h-[40px] rounded-lg bg-[#151b23] hover:bg-slate-800 border border-[#222d3a] text-slate-300 text-[11px] font-bold uppercase flex items-center justify-center gap-1 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5 shrink-0" />
                              <span>Fechar</span>
                            </button>
                          </div>
                        </div>
                      )}

                      <p className="text-[10px] text-slate-400 text-center lg:text-left leading-snug">
                        {carretaPlacaInput
                          ? `Placa ${carretaPlacaInput} selecionada — alterne entre Descarregamento e Carregamento para compor o TMR.`
                          : 'Toque em uma das 3 carretas acima para liberar o cronômetro.'}
                      </p>
                    </div>
                  </div>

                  {/* Relógios e Botões (isolado em React.memo para não re-renderizar a página a cada segundo) */}
                  <TmrTimerClockAndActions
                    activeTmrTimer={activeTmrTimer}
                    selectedCarreta={carretaPlacaInput}
                    todayTmrDayStats={todayTmrDayStats}
                    todayTmrGoalEval={todayTmrGoalEval}
                    tmrFeedback={tmrFeedback}
                    onRequestAction={handleRequestTmrAction}
                    onMissingCarreta={handleMissingCarreta}
                  />

                  {/* Resumo Hoje por Carreta: Descarregamento + Carregamento = TMR */}
                  <div className="mt-4 pt-3 border-t border-[#222d3a] flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[10px] font-black uppercase tracking-wider text-sky-400 flex items-center gap-1.5">
                        <Truck className="w-3.5 h-3.5 shrink-0" />
                        TMR Hoje por Carreta (Descarregamento + Carregamento)
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        Meta ciclo: ≤ {TMR_CARRETA_META_LABEL} ({TMR_CARRETA_META_MINUTES}m)
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      {todayCarretasSummary.map(item => {
                        const isSelected =
                          normalizeCarretaPlate(
                            activeTmrTimer.status === 'idle' ? carretaPlacaInput : activeTmrTimer.carreta
                          ) === item.carreta;
                        const canSelect = activeTmrTimer.status === 'idle';

                        return (
                          <div
                            key={`emp_carreta_sum_${item.carreta}`}
                            onClick={() => {
                              if (canSelect) handleSelectCarretaPlate(item.carreta);
                            }}
                            className={`p-3 rounded-xl border transition-colors flex flex-col gap-2 ${
                              isSelected
                                ? 'bg-amber-500/10 border-amber-400/60'
                                : 'bg-[#0d1218] border-[#1e293b]'
                            } ${canSelect ? 'cursor-pointer hover:border-amber-500/40' : ''}`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="font-mono font-black text-xs text-white tracking-wider">
                                {item.carreta}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                                  item.activeProcess
                                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/35'
                                    : item.hasBothProcesses
                                    ? item.tmrWithinMeta
                                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                      : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                                    : item.totalProcessosCount > 0
                                    ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                    : 'bg-slate-800 text-slate-400'
                                }`}
                              >
                                {item.activeProcess
                                  ? `Em ${item.activeProcess.tipoProcesso === 'Descarregamento' ? 'Desc.' : 'Carreg.'}`
                                  : item.hasBothProcesses
                                  ? item.tmrWithinMeta
                                    ? '✓ Na Meta'
                                    : '⚠ Acima'
                                  : item.totalProcessosCount > 0
                                  ? 'Parcial'
                                  : 'Aguardando'}
                              </span>
                            </div>

                            <div className="grid grid-cols-3 gap-1.5 text-center">
                              <div className="p-1.5 rounded-lg bg-[#151b23]">
                                <span className="text-[8px] text-slate-400 font-bold uppercase block">Desc.</span>
                                <span className="font-mono font-black text-[11px] text-sky-400 tabular-nums">
                                  {item.descarregamentoCount > 0 ? item.descarregamentoAvgFormattedHHMM : '--:--'}
                                </span>
                              </div>
                              <div className="p-1.5 rounded-lg bg-[#151b23]">
                                <span className="text-[8px] text-slate-400 font-bold uppercase block">Carreg.</span>
                                <span className="font-mono font-black text-[11px] text-amber-400 tabular-nums">
                                  {item.carregamentoCount > 0 ? item.carregamentoAvgFormattedHHMM : '--:--'}
                                </span>
                              </div>
                              <div className="p-1.5 rounded-lg bg-[#151b23] border border-[#222d3a]">
                                <span className="text-[8px] text-slate-300 font-black uppercase block">TMR</span>
                                <span
                                  className={`font-mono font-black text-[11px] tabular-nums ${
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
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5 bg-[#0d1218] p-2.5 sm:p-3 rounded-xl border border-purple-500/30">
                  <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full md:w-auto">
                    <button
                      onClick={() => setTmrHistoryView(false)}
                      className={`px-2.5 sm:px-3 py-2 min-h-[40px] rounded-lg text-[11px] sm:text-xs font-bold uppercase transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                        !tmrHistoryView ? 'bg-purple-600 text-white font-black' : 'text-slate-400 hover:text-white bg-slate-900/60'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Ativas ({myAssignedTmr.filter(t => t.status !== 'done').length})</span>
                    </button>

                    <button
                      onClick={() => setTmrHistoryView(true)}
                      className={`px-2.5 sm:px-3 py-2 min-h-[40px] rounded-lg text-[11px] sm:text-xs font-bold uppercase transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                        tmrHistoryView ? 'bg-cyan-600 text-white font-black' : 'text-slate-400 hover:text-white bg-slate-900/60'
                      }`}
                    >
                      <History className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Histórico ({myCompletedTmr.length})</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2 w-full md:w-auto justify-between md:justify-end">
                    <span className="text-[10px] text-purple-300 font-mono font-bold bg-purple-950/60 px-2.5 py-1.5 rounded-lg border border-purple-800/40 hidden sm:inline-block">
                      SLA Meta: ≤ {TMR_CARRETA_META_LABEL} ({TMR_CARRETA_META_MINUTES}m) Carretas · ≤ 50m Recarga
                    </span>

                    {/* BOTAO IMPORTAR JSON TMR */}
                    <button
                      type="button"
                      onClick={() => setShowImportTmrModal(true)}
                      className="w-full sm:w-auto px-3.5 py-2 min-h-[40px] rounded-lg text-xs font-black uppercase transition-colors cursor-pointer flex items-center justify-center gap-1.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white shadow-sm"
                      title="Importar arquivo JSON de Histórico TMR Concluídos"
                    >
                      <FileCode className="w-3.5 h-3.5 shrink-0" />
                      <span>Importar JSON</span>
                    </button>
                  </div>
                </div>

                {!tmrHistoryView ? (
                  <div className="grid grid-cols-1 gap-3 max-h-[550px] overflow-y-auto">
                    {myAssignedTmr.filter(t => t.status !== 'done').length === 0 ? (
                      <div className="text-center p-8 bg-[#11151c] rounded-xl border border-[#1c2530] flex flex-col items-center justify-center gap-2">
                        <Layers className="w-8 h-8 text-purple-400/40" />
                        <p className="text-xs text-slate-400 font-bold">Nenhuma demanda de TMR / Revenda pendente para você no momento.</p>
                        <span className="text-[10px] text-slate-500">Todas as movimentações delegadas pelo Conferente foram concluídas ou você não tem atribuições pendentes.</span>
                      </div>
                    ) : (
                      myAssignedTmr.filter(t => t.status !== 'done').map(t => (
                        <div 
                          key={`tmr_item_${t.id}`}
                          className={`p-4 bg-[#11151c] border rounded-xl flex flex-col gap-3 transition-colors ${
                            t.status === 'in_progress'
                              ? 'border-blue-500/60 bg-blue-950/20'
                              : 'border-purple-500/40 bg-purple-950/10 hover:border-purple-500/60'
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-mono font-black text-amber-300 bg-amber-500/10 px-2.5 py-0.5 rounded border border-amber-500/20">
                                  Carreta: {t.carreta}
                                </span>
                                <span className="text-xs font-bold text-white">
                                  {t.revendaNome || 'Revenda / Unidade'}
                                </span>
                                <span className={`px-2 py-0.5 rounded text-[9px] font-black uppercase ${
                                  t.isTerceiros || t.tipoPlaca === 'terceiros'
                                    ? 'bg-purple-500/20 text-purple-300 border border-purple-500/30'
                                    : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                }`}>
                                  {t.isTerceiros || t.tipoPlaca === 'terceiros' ? 'Terceiros' : 'Casa'}
                                </span>
                                <span className={`text-[9px] font-extrabold uppercase px-2 py-0.5 rounded-full ${
                                  t.status === 'in_progress'
                                    ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                                    : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                }`}>
                                  {t.status === 'in_progress' ? '⚡ Em Execução' : '⏳ Aguardando Início'}
                                </span>
                              </div>

                              <span className="text-[10px] text-slate-400 block mt-0.5">
                                Operação: <strong className="text-slate-200">{t.tipoCarga || 'Carregamento TMR'}</strong> · Delegado por Conferente: <strong className="text-amber-300">{t.conferente || 'ADM'}</strong>
                              </span>
                              {t.instrucoes && (
                                <p className="text-[11px] text-slate-300 bg-[#0d1218] p-2 rounded border border-[#222d3a] mt-1 font-mono">
                                  📌 Instrução: {t.instrucoes}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center gap-2 w-full sm:w-auto justify-end border-t sm:border-t-0 border-[#222d3a] pt-2 sm:pt-0">
                              {t.status === 'pending' && (
                                <button
                                  type="button"
                                  onClick={() => handleStartTmr(t.id)}
                                  className="py-2 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase tracking-wider rounded-lg cursor-pointer shadow flex items-center gap-1.5"
                                >
                                  <Play className="w-3.5 h-3.5 fill-slate-950" /> Iniciar TMR
                                </button>
                              )}

                              {t.status === 'in_progress' && (
                                <button
                                  type="button"
                                  onClick={() => handleFinishTmr(t.id)}
                                  className="py-2 px-4 bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs uppercase tracking-wider rounded-lg cursor-pointer shadow flex items-center gap-1.5"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" /> Concluir TMR
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Grid de Ativos / Vasilhames */}
                          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 p-2 bg-[#0d1218] rounded-lg text-center text-[10px] border border-[#1c2530]">
                            <div><span className="text-[8px] text-slate-500 block uppercase font-bold">Litrinho</span><span className="font-mono font-bold text-amber-300">{t.palletsLitrinho || 0}</span></div>
                            <div><span className="text-[8px] text-slate-500 block uppercase font-bold">Litrão</span><span className="font-mono font-bold text-amber-300">{t.palletsLitrao || 0}</span></div>
                            <div><span className="text-[8px] text-slate-500 block uppercase font-bold">600 Verde</span><span className="font-mono font-bold text-emerald-400">{t.pallets600Verde || 0}</span></div>
                            <div><span className="text-[8px] text-slate-500 block uppercase font-bold">600 Âmbar</span><span className="font-mono font-bold text-amber-500">{t.pallets600Ambar || 0}</span></div>
                            <div><span className="text-[8px] text-slate-500 block uppercase font-bold">PBR1</span><span className="font-mono font-bold text-blue-400">{t.palletsPbr1 || t.palletsPbr || 0}</span></div>
                            <div><span className="text-[8px] text-slate-500 block uppercase font-bold">PBR2</span><span className="font-mono font-bold text-indigo-400">{t.palletsPbr2 || 0}</span></div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#0d1218] p-2.5 rounded-xl border border-[#1c2530]">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {(['all', 'Carregamento', 'Descarregamento', 'Recarga'] as const).map(proc => (
                          <button
                            key={proc}
                            type="button"
                            onClick={() => setTmrHistoryProcessFilter(proc)}
                            className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase cursor-pointer transition-all ${
                              tmrHistoryProcessFilter === proc
                                ? 'bg-purple-600 text-white shadow'
                                : 'bg-[#151b23] text-slate-400 hover:text-white'
                            }`}
                          >
                            {proc === 'all' ? `Todos (${myCompletedTmr.length})` : proc}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center gap-1 bg-[#151b23] p-1 rounded-lg border border-[#222d3a] self-start sm:self-auto">
                        <button
                          type="button"
                          onClick={() => setHistoryScope('mine')}
                          className={`px-2.5 py-1 rounded text-[10px] font-black uppercase cursor-pointer transition-all ${
                            historyScope === 'mine' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Meus
                        </button>
                        <button
                          type="button"
                          onClick={() => setHistoryScope('all')}
                          className={`px-2.5 py-1 rounded text-[10px] font-black uppercase cursor-pointer transition-all ${
                            historyScope === 'all' ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Equipe
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 max-h-[520px] overflow-y-auto">
                      {filteredCompletedTmrForSubtab.length === 0 ? (
                        <div className="text-center p-8 bg-[#11151c] rounded-xl border border-[#1c2530] flex flex-col items-center justify-center gap-3">
                          <div className="p-3 rounded-full bg-purple-500/10 text-purple-400">
                            <History className="w-8 h-8" />
                          </div>
                          <div className="flex flex-col gap-1 text-center">
                            <p className="text-xs text-slate-300 font-bold">Nenhuma demanda TMR concluída registrada neste filtro.</p>
                            <span className="text-[11px] text-slate-500 max-w-md">
                              Finalize processos pelo cronômetro acima, conclua demandas atribuídas ou importe arquivos JSON.
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowImportTmrModal(true)}
                            className="mt-2 px-4 py-2 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-black uppercase tracking-wider rounded-xl shadow-lg flex items-center gap-2 cursor-pointer transition-all"
                          >
                            <FileCode className="w-4 h-4" />
                            <span>Importar Arquivo JSON de TMR</span>
                          </button>
                        </div>
                      ) : (
                        filteredCompletedTmrForSubtab.map(t => {
                          const tAny = t as any;
                          const isRecargaOrTerceiros =
                            tAny.tipoDemanda === 'Recarga' ||
                            tAny.tipoDemanda === 'Terceiros' ||
                            (tAny.tipoCarga || '').toLowerCase().includes('recarga') ||
                            (tAny.carreta || '').toLowerCase().includes('recarga') ||
                            (tAny.carreta || '').toLowerCase().includes('terceiro');
                          const isCarreta = !isRecargaOrTerceiros;
                          const slaLimit = isCarreta ? TMR_CARRETA_META_MINUTES : 50;
                          const duration = t.duracaoMin || 0;
                          const isWithinSla = duration <= slaLimit;
                          const instrucoes = tAny.instrucoes || '';
                          const tipoProcLabel = tAny.tipoProcesso as TmrProcessType | undefined;

                          return (
                            <div 
                              key={`tmr_hist_${t.id}`} 
                              className="p-3.5 bg-[#11151c] border border-purple-500/30 hover:border-purple-500/60 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs transition-all shadow-sm"
                            >
                              <div className="flex flex-col gap-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-mono text-amber-300 font-black text-xs px-2 py-0.5 bg-amber-500/10 rounded border border-amber-500/20">
                                    Carreta: {tAny.carreta || tAny.id}
                                  </span>
                                  {tipoProcLabel && (
                                    <span
                                      className={`px-2 py-0.5 rounded text-[9px] font-black uppercase border ${
                                        tipoProcLabel === 'Descarregamento'
                                          ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                          : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                      }`}
                                    >
                                      {tipoProcLabel}
                                    </span>
                                  )}
                                  <span className="text-xs font-bold text-white">
                                    {tAny.revendaNome || 'TMR Carregamento'}
                                  </span>
                                  <span className="px-2 py-0.5 rounded text-[9px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/30">
                                    {instrucoes.includes('Turno') ? instrucoes.replace(' · Importado via JSON', '') : instrucoes || 'Turno Operacional'}
                                  </span>
                                </div>

                                <div className="flex items-center gap-3 text-[10px] text-slate-400 mt-1 flex-wrap">
                                  <span>
                                    Empilhador: <strong className="text-slate-200 font-bold">{t.operadorExecutor || t.operadorDesignado || activeOperatorClean}</strong>
                                  </span>
                                  {t.iniciadoEm && (
                                    <span>
                                      Início: <strong className="text-slate-300 font-mono">{new Date(t.iniciadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</strong>
                                    </span>
                                  )}
                                  {t.finalizadoEm && (
                                    <span>
                                      Fim: <strong className="text-slate-300 font-mono">{new Date(t.finalizadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</strong>
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center sm:flex-col items-end gap-1.5 shrink-0 border-t sm:border-t-0 border-slate-800 pt-2 sm:pt-0 w-full sm:w-auto justify-between sm:justify-end">
                                <span className={`px-2 py-0.5 rounded text-[9px] font-black uppercase ${
                                  isWithinSla 
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' 
                                    : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                                }`}>
                                  {isWithinSla ? `✓ Na Meta ≤ ${isCarreta ? TMR_CARRETA_META_LABEL : '50m'}` : `⚠ Acima de ${isCarreta ? TMR_CARRETA_META_LABEL : '50m'}`}
                                </span>
                                <span className="text-xs font-mono font-black text-white">
                                  {formatMinutesToHourMin(duration)} ({duration} min){' '}
                                  <span className="text-[10px] text-slate-400 font-normal">/ meta {isCarreta ? TMR_CARRETA_META_LABEL : '50m'}</span>
                                </span>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
            {demandTab === 'rr' && (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 bg-[#0d1218] p-2.5 sm:p-3 rounded-xl border border-emerald-500/30">
                  <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
                    <button
                      onClick={() => setRrHistoryView(false)}
                      className={`px-2.5 sm:px-3 py-2 min-h-[40px] rounded-lg text-[11px] sm:text-xs font-bold uppercase transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                        !rrHistoryView ? 'bg-emerald-600 text-white font-black' : 'text-slate-400 hover:text-white bg-slate-900/60'
                      }`}
                    >
                      <Package className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Ativas ({myAssignedTasks.filter(t => t.status !== 'done').length})</span>
                    </button>

                    <button
                      onClick={() => setRrHistoryView(true)}
                      className={`px-2.5 sm:px-3 py-2 min-h-[40px] rounded-lg text-[11px] sm:text-xs font-bold uppercase transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                        rrHistoryView ? 'bg-cyan-600 text-white font-black' : 'text-slate-400 hover:text-white bg-slate-900/60'
                      }`}
                    >
                      <History className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Histórico ({myCompletedPicking.length})</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2 w-full md:w-auto justify-between md:justify-end">
                    {/* BOTAO IMPORTAR JSON R/R */}
                    <button
                      onClick={() => setShowImportRrModal(true)}
                      className="flex items-center justify-center gap-1.5 px-3 py-2 min-h-[40px] bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-xl text-xs font-black transition-all cursor-pointer shadow-md uppercase tracking-wider"
                      title="Importar arquivo JSON para alimentar o histórico de Ressuprimento R&R Concluído"
                    >
                      <FileCode className="w-3.5 h-3.5 shrink-0" />
                      <span>Importar JSON R/R</span>
                    </button>

                    <span className="text-[10px] text-emerald-400 font-mono font-bold shrink-0">
                      Meta SLA: ≤ 5 min/pl
                    </span>
                  </div>
                </div>

                {!rrHistoryView ? (
                  <div className="grid grid-cols-1 gap-3 max-h-[500px] overflow-y-auto">
                    {myAssignedTasks.filter(t => t.status !== 'done').length === 0 ? (
                      <p className="text-xs text-slate-500 text-center p-8 bg-[#11151c] rounded-xl border border-[#1c2530]">
                        Nenhuma tarefa de ressuprimento R&R pendente para você no momento.
                      </p>
                    ) : (
                      myAssignedTasks.filter(t => t.status !== 'done').map(t => (
                        <div 
                          key={`rr_${t.id}`} 
                          className={`p-3.5 sm:p-4 bg-[#11151c] border rounded-xl flex flex-col gap-3 transition-all ${
                            t.status === 'in_progress'
                              ? 'border-blue-500/50 bg-blue-950/20 shadow-md'
                              : 'border-[#1c2530]'
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="min-w-0">
                              <span className="text-[10px] font-mono text-amber-400 font-bold block mb-1">SKU: {t.codigo}</span>
                              <h5 className="text-xs font-bold text-white leading-tight">{t.descricao}</h5>
                              <span className="text-[10px] text-slate-400 block mt-1">Despachado por: {t.conferente}</span>
                            </div>

                            <div className="flex items-center justify-between sm:justify-end gap-4 pt-2 sm:pt-0 border-t sm:border-t-0 border-[#1c2530] shrink-0">
                              <div className="text-left sm:text-right">
                                <span className="text-xl font-black text-amber-400">{t.quantidade}</span>
                                <span className="block text-[8px] uppercase font-bold text-slate-400">Palete</span>
                              </div>

                              {t.status === 'pending' && (
                                <button
                                  onClick={() => handleStartPickingTask(t)}
                                  className="py-2 px-4 min-h-[40px] bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs uppercase tracking-wider rounded-lg cursor-pointer shadow flex items-center justify-center gap-1.5"
                                >
                                  <Play className="w-3.5 h-3.5 shrink-0" /> Iniciar
                                </button>
                              )}

                              {t.status === 'in_progress' && (
                                <button
                                  onClick={() => handleFinishPickingTask(t)}
                                  className="py-2 px-4 min-h-[40px] bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs uppercase tracking-wider rounded-lg cursor-pointer shadow flex items-center justify-center gap-1.5"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> Concluir
                                </button>
                              )}
                            </div>
                          </div>

                          {t.status === 'in_progress' && (
                            <TaskTimerWidget task={t} />
                          )}
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 max-h-[500px] overflow-y-auto">
                    {myCompletedPicking.length === 0 ? (
                      <div className="text-center p-8 bg-[#11151c] rounded-xl border border-[#1c2530] flex flex-col items-center gap-3">
                        <Package className="w-8 h-8 text-emerald-500/50" />
                        <p className="text-xs text-slate-400">
                          Nenhum ressuprimento concluído registrado nesta sessão.
                        </p>
                        <button
                          onClick={() => setShowImportRrModal(true)}
                          className="px-4 py-2 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2"
                        >
                          <FileCode className="w-4 h-4" />
                          <span>Importar Histórico JSON R&R</span>
                        </button>
                      </div>
                    ) : (
                      myCompletedPicking.map(t => {
                        const duration = t.duracaoMin || 1;
                        const isWithinSla = duration <= 5;
                        const tAny = t as any;
                        const operacao = tAny.tipoOperacao || tAny.operacao || 'Ressuprimento';

                        return (
                          <div 
                            key={`rr_hist_${t.id}`} 
                            className="p-3 bg-[#11151c] border border-emerald-500/30 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs"
                          >
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-mono text-amber-300 font-black text-xs px-2 py-0.5 bg-amber-500/10 rounded border border-amber-500/20">
                                  SKU {t.codigo}
                                </span>
                                <span className="text-xs font-bold text-white max-w-[320px] truncate" title={t.descricao}>
                                  {t.descricao}
                                </span>
                                <span className="px-2 py-0.5 rounded text-[9px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                                  {operacao}
                                </span>
                              </div>

                              <div className="flex items-center gap-3 text-[10px] text-slate-400 flex-wrap mt-0.5">
                                <span>Operador: <strong className="text-slate-200">{t.operador}</strong></span>
                                <span>•</span>
                                <span>Conferente: <strong className="text-slate-200">{t.conferente}</strong></span>
                                <span>•</span>
                                <span>Qtd: <strong className="text-amber-400 font-mono">{t.quantidade || t.caixas || 1} cx/pal</strong></span>
                                {t.iniciadoEm && (
                                  <>
                                    <span>•</span>
                                    <span>Início: <strong className="text-slate-300 font-mono">{new Date(t.iniciadoEm).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong></span>
                                  </>
                                )}
                                {t.finalizadoEm && (
                                  <>
                                    <span>•</span>
                                    <span>Fim: <strong className="text-slate-300 font-mono">{new Date(t.finalizadoEm).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong></span>
                                  </>
                                )}
                              </div>
                            </div>

                            <div className="flex sm:flex-col items-center sm:items-end justify-between w-full sm:w-auto gap-1 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-800">
                              <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider ${
                                isWithinSla 
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' 
                                  : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                              }`}>
                                {isWithinSla ? '✓ No Prazo (≤5m)' : '⚠ Excedeu SLA (>5m)'}
                              </span>
                              <span className="text-xs font-mono font-black text-white">
                                {duration} min <span className="text-[10px] text-slate-400 font-normal">/ meta 5m</span>
                              </span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ABA 4: REALOCAÇÃO DE DEDO (FEFO) */}
            {demandTab === 'realocacao_dedo' && (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5 bg-[#0d1218] p-2.5 sm:p-3 rounded-xl border border-red-500/30">
                  <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full md:w-auto">
                    <button
                      onClick={() => setFefoHistoryView(false)}
                      className={`px-2.5 sm:px-3 py-2 min-h-[40px] rounded-lg text-[11px] sm:text-xs font-bold uppercase transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                        !fefoHistoryView ? 'bg-red-600 text-white font-black' : 'text-slate-400 hover:text-white bg-slate-900/60'
                      }`}
                    >
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                      <span className="truncate">Ativas ({myAssignedFefo.filter(t => t.status !== 'done').length})</span>
                    </button>

                    <button
                      onClick={() => setFefoHistoryView(true)}
                      className={`px-2.5 sm:px-3 py-2 min-h-[40px] rounded-lg text-[11px] sm:text-xs font-bold uppercase transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                        fefoHistoryView ? 'bg-cyan-600 text-white font-black' : 'text-slate-400 hover:text-white bg-slate-900/60'
                      }`}
                    >
                      <History className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Histórico ({myCompletedFefo.length})</span>
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full md:w-auto">
                    <button
                      onClick={handleConcluirTodosFefoRonildoMarivaldo}
                      className="w-full sm:w-auto px-3 py-2 min-h-[40px] bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] sm:text-xs font-black uppercase rounded-lg shadow cursor-pointer transition-all flex items-center justify-center gap-1.5 border border-emerald-400/40"
                      title="Concluir todos os giros de FEFO pendentes gerados por quebras e registrar histórico para Ronildo e Marivaldo"
                    >
                      <span>🚜 Concluir Todos os Giros (Ronildo &amp; Marivaldo)</span>
                    </button>
                    <span className="text-red-400 font-bold text-[10px] bg-red-500/10 px-2.5 py-1 rounded border border-red-500/20 text-center shrink-0">
                      SLA: ≤ 15 min
                    </span>
                  </div>
                </div>

                {!fefoHistoryView ? (
                  <div className="grid grid-cols-1 gap-3 max-h-[500px] overflow-y-auto">
                    {myAssignedFefo.filter(t => t.status !== 'done').length === 0 ? (
                      <p className="text-xs text-slate-500 text-center p-8 bg-[#11151c] rounded-xl border border-[#1c2530]">
                        Nenhuma quebra de FEFO detectada no momento. Nenhuma realocação de dedo pendente!
                      </p>
                    ) : (
                      myAssignedFefo.filter(t => t.status !== 'done').map(t => (
                        <div 
                          key={`fefo_${t.id}`}
                          className={`p-4 bg-[#11151c] border rounded-xl flex flex-col gap-3 transition-all ${
                            t.status === 'in_progress'
                              ? 'border-amber-500/50 bg-amber-950/20'
                              : 'border-red-500/40 bg-red-950/10 hover:border-red-500/70'
                          }`}
                        >
                          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3">
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-black font-mono text-amber-400 bg-amber-500/10 px-2.5 py-0.5 rounded border border-amber-500/20">
                                  PRODUTO / SKU: {t.codigo}
                                </span>
                                <span className="text-xs font-bold text-white">
                                  {t.descricao}
                                </span>
                                <span className={`text-[9px] font-extrabold uppercase px-2 py-0.5 rounded-full ${
                                  t.status === 'in_progress'
                                    ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                                    : 'bg-red-500/10 text-red-400 border border-red-500/20'
                                }`}>
                                  {t.status === 'in_progress' ? 'Em Andamento' : 'Pendente'}
                                </span>
                              </div>

                              <span className="text-[10px] text-slate-400 block mt-0.5">
                                Tipo: <strong>{t.tipoQuebra === 'estoque_x_picking' ? '🚨 Estoque x Picking (Tolerância ZERO)' : '🔍 Estoque x Estoque (Inversão > 7 dias)'}</strong>
                                {t.operadorExecutor && <strong className="text-emerald-400 ml-2">Executado por: {t.operadorExecutor}</strong>}
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              {t.status === 'pending' && (
                                <button
                                  onClick={() => handleStartFefo(t.id)}
                                  className="py-2 px-3.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs uppercase tracking-wider rounded-lg flex items-center gap-1.5 cursor-pointer shadow"
                                >
                                  <Play className="w-3.5 h-3.5" /> Iniciar Realocação
                                </button>
                              )}

                              {t.status === 'in_progress' && (
                                (() => {
                                  const isMine = !t.operadorExecutor || (t.operadorExecutor || '').toUpperCase().includes(activeOperatorClean);
                                  if (isMine) {
                                    return (
                                      <button
                                        onClick={() => handleFinishFefo(t.id)}
                                        className="py-2 px-3.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs uppercase tracking-wider rounded-lg flex items-center gap-1.5 cursor-pointer shadow"
                                      >
                                        <CheckCircle2 className="w-3.5 h-3.5" /> Concluir Realocação
                                      </button>
                                    );
                                  }
                                  return (
                                    <span className="py-2 px-3 bg-amber-500/10 border border-amber-500/30 text-amber-400 font-bold text-xs uppercase tracking-wider rounded-lg flex items-center gap-1.5 cursor-not-allowed opacity-90">
                                      🔒 Em Andamento por {t.operadorExecutor}
                                    </span>
                                  );
                                })()
                              )}
                            </div>
                          </div>

                          {/* RUA ONDE ESTÁ -> RUA ONDE PRECISA ESTAR */}
                          <div className="p-3 bg-[#0a0d12] border border-[#1c2530] rounded-xl flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 text-xs">
                            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3 w-full md:w-auto">
                              <div className="p-2.5 bg-red-950/30 border border-red-500/30 rounded-lg text-center w-full sm:w-auto sm:min-w-[140px]">
                                <span className="text-[9px] font-extrabold text-red-400 uppercase tracking-wider block">📍 Rua onde está</span>
                                <span className="font-mono font-black text-white text-sm block mt-0.5">{t.ruaOndeEsta}</span>
                                <span className="text-[9px] text-slate-400 font-mono">Validade: {t.validadeLoteInconforme}</span>
                              </div>

                              <div className="text-amber-400 font-black text-base sm:text-lg text-center py-0.5 sm:px-2">
                                ➔
                              </div>

                              <div className="p-2.5 bg-emerald-950/30 border border-emerald-500/30 rounded-lg text-center w-full sm:w-auto sm:min-w-[140px]">
                                <span className="text-[9px] font-extrabold text-emerald-400 uppercase tracking-wider block">🎯 Rua onde precisa estar</span>
                                <span className="font-mono font-black text-white text-sm block mt-0.5">{t.ruaOndePrecisaEstar}</span>
                                {t.validadeLoteComparado && (
                                  <span className="text-[9px] text-slate-400 font-mono">Ref. Validade: {t.validadeLoteComparado}</span>
                                )}
                              </div>
                            </div>

                            <div className="flex-1 text-left bg-[#151b23] p-2.5 rounded-lg border border-[#222d3a]">
                              <span className="text-[9px] font-bold text-amber-400 uppercase block mb-0.5">Ação Recomendada:</span>
                              <p className="text-[11px] text-slate-300 leading-snug">{t.sugestaoAcao || t.mensagem}</p>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 max-h-[500px] overflow-y-auto">
                    {myCompletedFefo.length === 0 ? (
                      <p className="text-xs text-slate-500 text-center p-8 bg-[#11151c] rounded-xl border border-[#1c2530]">
                        Nenhuma realocação de dedo concluída registrada ainda.
                      </p>
                    ) : (
                      myCompletedFefo.map(t => (
                        <div key={`fefo_hist_${t.id}`} className="p-3.5 bg-[#11151c] border border-emerald-500/30 hover:border-emerald-500/60 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs transition-all shadow-xs">
                          <div className="flex-1 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono text-amber-300 font-bold text-xs px-2 py-0.5 bg-amber-500/10 rounded border border-amber-500/20">
                                SKU: {t.codigo}
                              </span>
                              <span className="text-xs font-bold text-white">
                                {t.descricao}
                              </span>
                              <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                                {t.tipoQuebra === 'estoque_x_picking' ? 'Estoque x Picking' : 'Estoque x Estoque'}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 text-[11px] text-slate-300">
                              <span>Trajeto:</span>
                              <strong className="text-amber-400 font-mono">Rua {t.ruaOndeEsta}</strong>
                              <span>➔</span>
                              <strong className="text-emerald-400 font-mono">{t.ruaOndePrecisaEstar}</strong>
                              {t.quantidadeCaixas && (
                                <span className="text-slate-400 font-bold ml-2">({t.quantidadeCaixas} cx)</span>
                              )}
                            </div>

                            <div className="flex items-center gap-3 text-[10px] text-slate-400 flex-wrap">
                              <span>
                                Operador: <strong className="text-slate-200">{t.operadorExecutor || 'Ronildo & Marivaldo'}</strong>
                              </span>
                              {t.solicitadoEm && (
                                <span>
                                  Data: <strong className="text-slate-300 font-mono">{new Date(t.solicitadoEm).toLocaleDateString('pt-BR')}</strong>
                                </span>
                              )}
                              <span>
                                Delegado por: <strong className="text-amber-300">{t.solicitadoPor || 'Conferente'}</strong>
                              </span>
                            </div>

                            {t.observacaoGiro && (
                              <p className="text-[10px] text-emerald-300/90 bg-[#0d1218] p-1.5 rounded border border-emerald-900/40 font-mono mt-1">
                                📝 {t.observacaoGiro}
                              </p>
                            )}
                          </div>

                          <div className="text-left sm:text-right shrink-0">
                            <span className="text-emerald-400 font-bold text-xs flex items-center gap-1">
                              ✓ Giro Concluído
                            </span>
                            <span className="text-[10px] font-mono text-slate-400 block mt-0.5">
                              Duração: <strong className="text-slate-200">{t.duracaoMin || 6} min</strong> (No SLA ≤ 15 min)
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ABA 4: HISTÓRICO CONSOLIDADO DE DEMANDAS */}
            {demandTab === 'historico' && (
              <div className="flex flex-col gap-4">
                <div className="p-3 bg-[#0d1218] border border-cyan-500/30 rounded-xl flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
                  <div>
                    <span className="text-slate-200 font-bold block">
                      Histórico Acumulado — {historyScope === 'mine' ? effectiveOperatorName : 'Toda a Equipe de Empilhadores'}
                    </span>
                    <span className="text-slate-400 text-[10px]">
                      Inclui Timer TMR (Carregamento/Descarregamento), Demandas TMR/Recarga, Ressuprimento R&R, EFC, EFD e FEFO salvos de forma persistente.
                    </span>
                  </div>

                  <div className="grid grid-cols-2 md:flex items-center gap-1.5 bg-[#151b23] p-1 rounded-xl border border-[#222d3a] w-full md:w-auto shrink-0">
                    <button
                      type="button"
                      onClick={() => setHistoryScope('mine')}
                      className={`px-3 py-2 min-h-[38px] rounded-lg text-[10px] font-black uppercase cursor-pointer transition-all text-center ${
                        historyScope === 'mine' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Meus Registros
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistoryScope('all')}
                      className={`px-3 py-2 min-h-[38px] rounded-lg text-[10px] font-black uppercase cursor-pointer transition-all text-center ${
                        historyScope === 'all' ? 'bg-cyan-600 text-white shadow' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Equipe Completa
                    </button>
                  </div>
                </div>

                {/* CATEGORY FILTER CHIPS */}
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
                  {[
                    { id: 'all' as const, label: 'Todos', count: totalOpsCompleted, activeClass: 'bg-cyan-600 text-white border-cyan-400/50' },
                    { id: 'tmr' as const, label: 'TMR / Carretas', count: myCompletedTmr.length, activeClass: 'bg-purple-600 text-white border-purple-400/50' },
                    { id: 'rr' as const, label: 'Ressupr. R&R', count: myCompletedPicking.length, activeClass: 'bg-emerald-600 text-white border-emerald-400/50' },
                    { id: 'efc' as const, label: 'EFC', count: myCompletedEfc.length, activeClass: 'bg-amber-500 text-slate-950 border-amber-300/60' },
                    { id: 'efd' as const, label: 'EFD', count: myCompletedEfd.length, activeClass: 'bg-sky-600 text-white border-sky-400/50' },
                    { id: 'fefo' as const, label: 'FEFO', count: myCompletedFefo.length, activeClass: 'bg-rose-600 text-white border-rose-400/50' }
                  ].map(chip => (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setHistoryCatFilter(chip.id)}
                      className={`px-3 py-2 min-h-[38px] rounded-lg text-[11px] font-black uppercase tracking-wider border cursor-pointer transition-all flex items-center justify-center gap-1.5 ${
                        historyCatFilter === chip.id
                          ? `${chip.activeClass} shadow`
                          : 'bg-[#151b23] text-slate-400 hover:text-white border-[#222d3a]'
                      }`}
                    >
                      <span className="truncate">{chip.label}</span>
                      <span className="font-mono text-[10px] opacity-90 shrink-0">({chip.count})</span>
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-3 max-h-[540px] overflow-y-auto">
                  {(() => {
                    const visibleItems =
                      historyCatFilter === 'all'
                        ? consolidatedHistoryItems
                        : consolidatedHistoryItems.filter(item => item.cat === historyCatFilter);

                    if (visibleItems.length === 0) {
                      return (
                        <div className="text-center p-8 bg-[#11151c] rounded-xl border border-[#1c2530]">
                          <p className="text-xs text-slate-400 font-bold">
                            Nenhuma operação finalizada registrada neste filtro ainda.
                          </p>
                          <span className="text-[10px] text-slate-500 block mt-1">
                            Conclua processos TMR, Ressuprimento R&R, EFC, EFD ou Realocação FEFO para acumular aqui.
                          </span>
                        </div>
                      );
                    }

                    return visibleItems.map(item => {
                      const borderClass =
                        item.cat === 'tmr'
                          ? 'border-purple-500/35'
                          : item.cat === 'rr'
                          ? 'border-emerald-500/35'
                          : item.cat === 'efc'
                          ? 'border-amber-500/35'
                          : item.cat === 'efd'
                          ? 'border-sky-500/35'
                          : 'border-rose-500/35';

                      const badgeClass =
                        item.cat === 'tmr'
                          ? 'text-purple-400'
                          : item.cat === 'rr'
                          ? 'text-emerald-400'
                          : item.cat === 'efc'
                          ? 'text-amber-400'
                          : item.cat === 'efd'
                          ? 'text-sky-400'
                          : 'text-rose-400';

                      return (
                        <div
                          key={item.key}
                          className={`p-3.5 bg-[#11151c] border ${borderClass} rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap mb-1">
                              <span className={`text-[10px] font-black uppercase tracking-widest ${badgeClass}`}>
                                {item.badge}
                              </span>
                              <span className="px-2 py-0.5 rounded bg-[#151b23] border border-[#222d3a] text-[10px] font-bold text-slate-200 uppercase">
                                {item.operator}
                              </span>
                            </div>
                            <h5 className="text-xs font-bold text-white truncate">{item.title}</h5>
                            <p className="text-[10px] text-slate-400 mt-0.5">{item.subtitle}</p>
                            {(item.startLabel || item.endLabel) && (
                              <div className="flex items-center gap-3 text-[10px] text-slate-500 font-mono mt-1 flex-wrap">
                                {item.startLabel && <span>Início: {item.startLabel}</span>}
                                {item.endLabel && <span>Fim: {item.endLabel}</span>}
                              </div>
                            )}
                          </div>

                          <div className="text-left sm:text-right shrink-0 border-t sm:border-t-0 border-[#1c2530] pt-2 sm:pt-0">
                            <span className={`text-xs font-mono font-black block ${item.isCompliant ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {item.durationLabel}
                            </span>
                            <span className="text-[10px] text-slate-400 block mt-0.5">{item.statusLabel}</span>
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            )}
          </div>

          {/* POP OPERACIONAL MODAL WITH REQUIRED CIENTE AGREEMENT */}
          {showPopModal && (
            <div className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4">
              <div className="bg-[#11151c] border border-sky-500/40 rounded-2xl p-6 max-w-2xl w-full flex flex-col gap-4 shadow-2xl">
                <div className="flex items-center justify-between border-b border-slate-700 pb-3">
                  <div className="flex items-center gap-2">
                    <FileText className="w-5 h-5 text-sky-400" />
                    <h3 className="text-sm font-black text-white uppercase tracking-wider">
                      PADRÃO OPERACIONAL (POP) — CARREGAMENTO & DESCARREGAMENTO
                    </h3>
                  </div>
                  <button onClick={() => setShowPopModal(false)} className="text-slate-400 hover:text-white">
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="max-h-[350px] overflow-y-auto space-y-3 text-xs text-slate-300 pr-2">
                  <p className="font-bold text-amber-400">1. OBJETIVO E DIRETRIZES DPO AMBEV</p>
                  <p>Garantir o fluxo contínuo de movimentação de paletes nas operações de EFC (Especialista de Frente de Carregamento) e EFD (Especialista de Frente de Descarregamento), respeitando a meta de tempo e movimentação da Pau Brasil Distribuidora.</p>
                  
                  <p className="font-bold text-amber-400">2. CICLO DAS PLACAS E PERNOITE</p>
                  <p>● Toda placa importada pelo relatório 03.11.49.02 deve seguir a sequência: Carregamento Noturno ➔ Saída Rota ➔ Retorno Pátio ➔ Descarregamento.</p>
                  <p>● Placas não descarregadas no dia devem ser marcadas como <strong>Pernoite D1</strong> até D4. Não contam como desvio do dia e permanecem na fila para o turno seguinte.</p>

                  <p className="font-bold text-amber-400">3. SEGURANÇA NA ZONA OPERACIONAL</p>
                  <p>● Uso obrigatório de EPI (Colete refletivo, bota de aço, protetor auricular).</p>
                  <p>● Proibido circular com pedestres a menos de 5 metros da manobra de empilhadeira.</p>

                  <p className="font-bold text-amber-400">4. METAS DE TEMPO (IVs CRÍTICOS)</p>
                  <p>● Carregamento EFC: Conclusão total até 06:30 AM.</p>
                  <p>● Descarregamento EFD: Conclusão total até 22:00 PM.</p>
                  <p>● Ressuprimento R&R: Tempo máximo de 5 minutos por palete despachado.</p>
                </div>

                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-800 pt-4">
                  <button
                    onClick={() => {
                      const element = document.createElement("a");
                      const file = new Blob(["POP OPERACIONAL - AMBEV PAU BRASIL\n\n1. EFC ≤ 06:30\n2. EFD ≤ 22:00\n3. R&R ≤ 5 min/palete\n4. Pernoites marcados como D1."], {type: 'text/plain'});
                      element.href = URL.createObjectURL(file);
                      element.download = "POP_Empilhador_PauBrasil.txt";
                      document.body.appendChild(element);
                      element.click();
                    }}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center gap-2"
                  >
                    <Download className="w-4 h-4 text-sky-400" /> Baixar Documento POP
                  </button>

                  <button
                    onClick={() => {
                      setShowPopModal(false);
                      triggerToast('Termo de ciência do POP registrado com sucesso!');
                    }}
                    className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs uppercase tracking-wider flex items-center gap-2 cursor-pointer shadow-lg"
                  >
                    <SquareCheck className="w-4 h-4" /> Ciente / Estou de Acordo
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* MODAL DE CONFIRMAÇÃO DO CRONÔMETRO TMR PRODUTIVIDADE OPERADORES */}
          {pendingTmrConfirm && (
            <div className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4">
              <div className="bg-[#11151c] border border-purple-500/50 rounded-2xl max-w-md w-full p-6 shadow-xl flex flex-col gap-4">
                <div className="flex items-center justify-between border-b border-[#222d3a] pb-3">
                  <h3 className="text-sm font-black uppercase tracking-wider text-white flex items-center gap-2">
                    <Clock className="w-4 h-4 text-amber-400" />
                    {pendingTmrConfirm === 'start' && `Confirmar Início — ${selectedTipoProcesso}`}
                    {pendingTmrConfirm === 'finish' && `Confirmar Finalização — ${activeTmrTimer.tipoProcesso}`}
                    {pendingTmrConfirm === 'pause' && 'Confirmar Pausa no Processo TMR'}
                    {pendingTmrConfirm === 'resume' && 'Confirmar Retomada do Processo TMR'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setPendingTmrConfirm(null)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="text-xs text-slate-300 leading-relaxed space-y-2">
                  {pendingTmrConfirm === 'start' && (
                    <p>
                      Tem certeza que deseja iniciar o cronômetro de{' '}
                      <strong className="text-amber-400">{selectedTipoProcesso}</strong>
                      {carretaPlacaInput ? (
                        <>
                          {' '}para a carreta <strong className="font-mono text-white">{carretaPlacaInput}</strong>
                        </>
                      ) : null}
                      ? A meta média por carreta é de <strong className="text-emerald-400">≤ {TMR_CARRETA_META_LABEL} ({TMR_CARRETA_META_MINUTES} min)</strong>.
                    </p>
                  )}

                  {pendingTmrConfirm === 'finish' && (
                    <>
                      <p>
                        Tem certeza que deseja encerrar o processo de{' '}
                        <strong className="text-rose-400">{activeTmrTimer.tipoProcesso}</strong>? O tempo será consolidado na média do dia.
                      </p>
                      <div className="p-3 rounded-xl bg-[#151b23] border border-[#222d3a] font-mono text-xs flex flex-col gap-1">
                        <div className="flex justify-between">
                          <span className="text-slate-400">Processo / Carreta:</span>
                          <strong className="text-white">
                            {activeTmrTimer.tipoProcesso}{activeTmrTimer.carreta ? ` (${activeTmrTimer.carreta})` : ''}
                          </strong>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">Tempo líquido nesta carreta:</span>
                          <strong className="text-emerald-400">
                            <TmrModalLiveClockValue activeTimer={activeTmrTimer} kind="elapsed" />
                          </strong>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">Pausas descontadas:</span>
                          <strong className="text-amber-400">
                            <TmrModalLiveClockValue activeTimer={activeTmrTimer} kind="paused" />
                          </strong>
                        </div>
                        <div className="flex justify-between border-t border-[#222d3a] pt-1 mt-1">
                          <span className="text-slate-400">Meta média por carreta:</span>
                          <strong className="text-amber-400">≤ {TMR_CARRETA_META_LABEL} ({TMR_CARRETA_META_MINUTES} min)</strong>
                        </div>
                      </div>
                    </>
                  )}

                  {pendingTmrConfirm === 'pause' && (
                    <p>
                      Tem certeza que deseja <strong className="text-amber-400">pausar o processo</strong>? Enquanto estiver em pausa para cumprir outras demandas, o cronômetro não contará tempo e sua média por carreta não será prejudicada.
                    </p>
                  )}

                  {pendingTmrConfirm === 'resume' && (
                    <p>
                      Tem certeza que deseja <strong className="text-blue-400">retomar o processo ({activeTmrTimer.tipoProcesso})</strong>? O cronômetro voltará a contar a partir de{' '}
                      <strong className="font-mono text-white">
                        <TmrModalLiveClockValue activeTimer={activeTmrTimer} kind="elapsed" />
                      </strong>.
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:flex items-center justify-end gap-2.5 sm:gap-3 border-t border-[#222d3a] pt-3">
                  <button
                    type="button"
                    onClick={() => setPendingTmrConfirm(null)}
                    className="px-4 py-2.5 min-h-[42px] rounded-xl border border-[#222d3a] hover:bg-[#151b23] text-slate-400 hover:text-white text-xs font-bold uppercase cursor-pointer text-center"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmTmrAction}
                    className={`px-5 py-2.5 min-h-[42px] rounded-xl font-black text-xs uppercase cursor-pointer shadow-sm text-white text-center ${
                      pendingTmrConfirm === 'start'
                        ? 'bg-emerald-600 hover:bg-emerald-500'
                        : pendingTmrConfirm === 'finish'
                        ? 'bg-rose-600 hover:bg-rose-500'
                        : pendingTmrConfirm === 'pause'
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

          {/* MODAL DE RESULTADO AO FINALIZAR PROCESSO TMR (META 01:45 / CARRETA) */}
          {finishTmrGoalResult && (
            <div className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4">
              <div
                className={`bg-[#11151c] border rounded-2xl max-w-md w-full p-6 shadow-2xl flex flex-col gap-4 ${
                  finishTmrGoalResult.atingiuMeta ? 'border-emerald-500/60' : 'border-rose-500/50'
                }`}
              >
                <div className="flex flex-col items-center text-center gap-3">
                  <div
                    className={`p-4 rounded-full border ${
                      finishTmrGoalResult.atingiuMeta
                        ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
                        : 'bg-rose-500/15 border-rose-500/40 text-rose-400'
                    }`}
                  >
                    {finishTmrGoalResult.atingiuMeta ? (
                      <Award className="w-10 h-10" />
                    ) : (
                      <Clock className="w-10 h-10" />
                    )}
                  </div>

                  <span
                    className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest border ${
                      finishTmrGoalResult.atingiuMeta
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                    }`}
                  >
                    {finishTmrGoalResult.atingiuMeta
                      ? `Meta de ≤ ${finishTmrGoalResult.metaLabel} por carreta atingida`
                      : `Meta diária: ≤ ${finishTmrGoalResult.metaLabel} por carreta`}
                  </span>

                  <h3 className="text-lg font-black text-white uppercase tracking-wider leading-tight">
                    {finishTmrGoalResult.atingiuMeta
                      ? 'PARABÉNS! META DE 01:45 ATINGIDA!'
                      : 'PROCESSO FINALIZADO — MÉDIA ACIMA DE 01:45'}
                  </h3>

                  <p className="text-xs text-slate-300 leading-relaxed">
                    {finishTmrGoalResult.atingiuMeta ? (
                      <>
                        Excelente trabalho! Sua média consolidada de hoje ficou em{' '}
                        <strong className="text-emerald-400 font-mono">
                          {finishTmrGoalResult.avgFormattedHHMM} ({finishTmrGoalResult.avgMinutes} min)
                        </strong>{' '}
                        por carreta — dentro da meta de{' '}
                        <strong className="text-white">≤ {finishTmrGoalResult.metaLabel}</strong>.
                      </>
                    ) : (
                      <>
                        Sua média consolidada de hoje ficou em{' '}
                        <strong className="text-rose-400 font-mono">
                          {finishTmrGoalResult.avgFormattedHHMM} ({finishTmrGoalResult.avgMinutes} min)
                        </strong>{' '}
                        por carreta, ultrapassando a meta de{' '}
                        <strong className="text-white">{finishTmrGoalResult.metaLabel}</strong> em{' '}
                        <strong className="text-amber-300 font-mono">
                          +{Math.max(1, finishTmrGoalResult.diferencaMinutos)} min
                        </strong>.
                      </>
                    )}
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-[#151b23] border border-[#222d3a] font-mono text-xs flex flex-col gap-1.5">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Processo Encerrado:</span>
                    <strong className="text-white">
                      {finishTmrGoalResult.lastSession.tipoProcesso} · {finishTmrGoalResult.lastSession.carreta}
                    </strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Duração Líquida Desta Carreta:</span>
                    <strong
                      className={
                        finishTmrGoalResult.lastSession.duracaoMin <= finishTmrGoalResult.metaMinutes
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }
                    >
                      {formatSecondsToClock(finishTmrGoalResult.lastSession.netSeconds)} ({finishTmrGoalResult.lastSession.duracaoMin} min)
                    </strong>
                  </div>
                  <div className="flex justify-between border-t border-[#222d3a] pt-1.5 mt-0.5">
                    <span className="text-slate-400">Média Consolidada Hoje ({finishTmrGoalResult.carretasCount} carretas):</span>
                    <strong className={finishTmrGoalResult.atingiuMeta ? 'text-emerald-400' : 'text-rose-400'}>
                      {finishTmrGoalResult.avgFormattedHHMM} / {finishTmrGoalResult.metaLabel}
                    </strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Carregamento ({finishTmrGoalResult.carregamentoCount}):</span>
                    <strong className="text-amber-400">
                      {finishTmrGoalResult.carregamentoCount > 0 ? finishTmrGoalResult.carregamentoAvgFormattedHHMM : '--:--'}
                    </strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Descarregamento ({finishTmrGoalResult.descarregamentoCount}):</span>
                    <strong className="text-sky-400">
                      {finishTmrGoalResult.descarregamentoCount > 0 ? finishTmrGoalResult.descarregamentoAvgFormattedHHMM : '--:--'}
                    </strong>
                  </div>
                  {finishTmrGoalResult.totalPausedSeconds > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-400">Pausas Descontadas Hoje:</span>
                      <strong className="text-amber-400">{formatSecondsToClock(finishTmrGoalResult.totalPausedSeconds)}</strong>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setFinishTmrGoalResult(null)}
                  className={`w-full py-3 rounded-xl font-black text-xs uppercase tracking-wider cursor-pointer shadow-lg text-white ${
                    finishTmrGoalResult.atingiuMeta
                      ? 'bg-emerald-600 hover:bg-emerald-500'
                      : 'bg-blue-600 hover:bg-blue-500'
                  }`}
                >
                  Entendido
                </button>
              </div>
            </div>
          )}

          {/* MODAL DE IMPORTAÇÃO JSON DE TMR HISTÓRICO CONCLUÍDO */}
          <ImportTmrJsonModal
            isOpen={showImportTmrModal}
            onClose={() => setShowImportTmrModal(false)}
            empresaId={empresaId}
            onSuccess={() => {
              setTmrDemands(getStoredTmrDemands(empresaId));
              setTmrHistoryView(true);
            }}
            theme={theme}
          />

          {/* MODAL DE IMPORTAÇÃO JSON DE HISTÓRICO RESSUPRIMENTO (R&R) CONCLUÍDO */}
          <ImportRrJsonModal
            isOpen={showImportRrModal}
            onClose={() => setShowImportRrModal(false)}
            empresaId={empresaId}
            onSuccess={() => {
              setTasks(getStoredTasks(empresaId));
              setRrHistoryView(true);
            }}
            theme={theme}
          />

        </div>
      )}
    </div>
  );
}

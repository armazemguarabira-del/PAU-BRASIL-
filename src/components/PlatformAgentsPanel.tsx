import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Wifi
} from 'lucide-react';
import {
  ensurePlatformAgentsRunning,
  getLastPlatformAgentsSnapshot,
  PLATFORM_AGENTS_UPDATED_EVENT,
  PlatformAgentId,
  PlatformAgentsSnapshot,
  runAllPlatformAgentsCycle
} from '../services/platformAgents';
import { normalizeRrEmpresaId } from '../utils/rrSyncService';

interface PlatformAgentsPanelProps {
  empresaId?: string;
  compact?: boolean;
}

function getAgentIcon(id: PlatformAgentId) {
  switch (id) {
    case 'write_guardian':
      return ShieldCheck;
    case 'realtime_sync':
      return Wifi;
    case 'productivity_auditor':
      return Activity;
    case 'integrity_recovery':
      return Database;
    case 'storage_quota_guardian':
      return HardDrive;
  }
}

export const PlatformAgentsPanel: React.FC<PlatformAgentsPanelProps> = ({
  empresaId = 'demo',
  compact = false
}) => {
  const normId = normalizeRrEmpresaId(empresaId);
  const [snapshot, setSnapshot] = useState<PlatformAgentsSnapshot | null>(() =>
    getLastPlatformAgentsSnapshot(normId)
  );
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const stop = ensurePlatformAgentsRunning(normId);
    const onUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<PlatformAgentsSnapshot>)?.detail;
      if (!detail || normalizeRrEmpresaId(detail.empresaId) === normId) {
        setSnapshot(detail || getLastPlatformAgentsSnapshot(normId));
      }
    };
    window.addEventListener(PLATFORM_AGENTS_UPDATED_EVENT, onUpdated);

    if (!getLastPlatformAgentsSnapshot(normId)) {
      setRunning(true);
      runAllPlatformAgentsCycle(normId)
        .then(res => setSnapshot(res))
        .finally(() => setRunning(false));
    }

    return () => {
      window.removeEventListener(PLATFORM_AGENTS_UPDATED_EVENT, onUpdated);
      stop();
    };
  }, [normId]);

  const handleRunCycle = async () => {
    setRunning(true);
    try {
      const res = await runAllPlatformAgentsCycle(normId);
      setSnapshot(res);
    } finally {
      setRunning(false);
    }
  };

  const agents = snapshot?.agents || [];
  const audits = snapshot?.collaboratorAudits || [];
  const findings = snapshot?.findings || [];

  return (
    <section className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1015] text-slate-900 dark:text-slate-100 p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h3 className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
            Estrutura Sustentável · 5 Agentes Operacionais
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Tenant {normId} · Atualizações contínuas, gravação protegida e auditoria de produtividade Repack
            {snapshot?.updatedAt
              ? ` · Último ciclo ${new Date(snapshot.updatedAt).toLocaleTimeString('pt-BR')}`
              : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={handleRunCycle}
          disabled={running}
          className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold hover:opacity-90 transition-opacity flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />
          {running ? 'Sincronizando...' : 'Executar Auditoria Agora'}
        </button>
      </div>

      {/* 5 Agentes Estruturais */}
      <div className={`grid grid-cols-1 ${compact ? 'md:grid-cols-2 lg:grid-cols-5' : 'md:grid-cols-2 xl:grid-cols-5'} gap-3`}>
        {agents.map((agent) => {
          const Icon = getAgentIcon(agent.id);
          const isAlert = agent.health === 'alerta';
          const isPaused = agent.health === 'pausado';

          return (
            <div
              key={agent.id}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111720] p-4 flex flex-col justify-between gap-3"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    0{agent.ordem}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                      isAlert
                        ? 'text-amber-600 dark:text-amber-400'
                        : isPaused
                        ? 'text-slate-500 dark:text-slate-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {isAlert ? (
                      <AlertTriangle className="w-3.5 h-3.5" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    {isAlert ? 'Atenção' : isPaused ? 'Standby' : 'Operacional'}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Icon className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                    {agent.nome}
                  </h4>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {agent.papel}
                </p>
              </div>

              <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-800 space-y-1.5">
                <p className="text-xs font-medium text-slate-800 dark:text-slate-200 leading-snug">
                  {agent.resumo}
                </p>
                {!compact && agent.details.length > 0 && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                    {agent.details[0]}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Auditoria de Produtividade Repack do Dia */}
      <div className="space-y-3 pt-1">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Auditoria de Produtividade Repack Hoje
          </h4>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {audits.length} colaborador(es) · Meta 20,0 sku/h
          </span>
        </div>

        {audits.length === 0 ? (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-[#090d12] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span>Nenhum apontamento ou cronômetro de Repack registrado hoje ainda.</span>
            <span className="font-mono text-[11px]">Aguardando primeira produção do turno</span>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 dark:bg-[#151b23] text-slate-600 dark:text-slate-400 font-semibold border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">Colaborador</th>
                  <th className="py-2.5 px-3 text-right">Caixas</th>
                  <th className="py-2.5 px-3 text-right">Lotes</th>
                  <th className="py-2.5 px-3 text-right">Tempo Líquido</th>
                  <th className="py-2.5 px-3 text-right">Ritmo (SKU/h)</th>
                  <th className="py-2.5 px-3">Diagnóstico</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-[#07090d]">
                {audits.map((row) => (
                  <tr key={row.operador} className="hover:bg-slate-50 dark:hover:bg-[#111720]">
                    <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-white">
                      {row.operador}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold">
                      {row.caixasHoje}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {row.lotesHoje}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {row.minutosAtivos.toFixed(1)} min
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-bold ${
                        row.atingiuMeta
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {row.skuPorHora.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                      {row.mensagem}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {findings.length > 0 && (
          <div className="rounded-lg border border-amber-300 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-950/20 p-3 space-y-1">
            {findings.map((f) => (
              <div key={f.id} className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{f.description}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};

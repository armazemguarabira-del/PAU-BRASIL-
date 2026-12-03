import React, { useState, useMemo } from 'react';
import { 
  ShieldCheck, 
  Award, 
  Search, 
  Filter, 
  Download, 
  TrendingUp, 
  AlertTriangle, 
  CheckCircle2, 
  Users, 
  Check, 
  BarChart3, 
  Sparkles, 
  FileSpreadsheet,
  Flame
} from 'lucide-react';
import { LISTA_COLABORADORES_OFICIAIS } from './RankingModule';
import { openModalAcaoDesvio, openModalAcaoMelhoria } from '../utils/actionsEvents';
import { useEmpresaData } from '../context/EmpresaDataContext';
import { getUnifiedQuebrasSync, normalizeActorName } from '../utils/quebrasUnifiedStore';

export interface ColaboradorWqiItem {
  matricula: string;
  nome: string;
  cargo: string;
  funcaoGroup: 'Operador' | 'Ajudante' | 'Empilhador';
  pontuacaoWqi: number; // ex: 98.4%
  metaWqi: number; // 95.0%
  avariasConformidade: number; // %
  popConformidade: number; // %
  fefoAderencia: number; // %
  puxadaConformidade: number; // %
  auditoriasRealizadas: number;
  totalAvariasMes: number;
  statusMeta: 'META ATINGIDA' | 'EM ATENÇÃO';
  posicao: number;
}

interface WqiCollaboratorRankingProps {
  theme?: 'light' | 'dark';
  onNavigateToActions?: () => void;
}

export const WqiCollaboratorRanking: React.FC<WqiCollaboratorRankingProps> = ({
  theme = 'dark',
  onNavigateToActions
}) => {
  const empresaData = useEmpresaData(['quebras', 'repack', 'despejo', 'validades', 'colaboradores']);
  const [searchTerm, setSearchTerm] = useState('');
  const [funcaoFilter, setFuncaoFilter] = useState<'Todos' | 'Ajudante' | 'Empilhador' | 'Operador'>('Todos');
  const [selectedColab, setSelectedColab] = useState<ColaboradorWqiItem | null>(null);

  const realQuebrasList = useMemo(() => {
    const companyId = (typeof localStorage !== 'undefined' ? localStorage.getItem('active_empresa_id') : null) || 'demo';
    return getUnifiedQuebrasSync({ empresaId: companyId, firestoreRows: empresaData.quebras });
  }, [empresaData.quebras]);

  const realFefoAderenciaGeral = useMemo(() => {
    const validades = empresaData.validades || [];
    if (validades.length === 0) return 0;
    const criticos = validades.filter(v => Number((v as any).diasParaVencer ?? 99) <= 15).length;
    return Math.round(((validades.length - criticos) / validades.length) * 1000) / 10;
  }, [empresaData.validades]);

  // Compute WQI list strictly from real operational records
  const wqiList: ColaboradorWqiItem[] = useMemo(() => {
    const repackRows = empresaData.repack || [];
    const despejoRows = empresaData.despejo || [];
    const hasOperationalData = realQuebrasList.length > 0 || repackRows.length > 0 || despejoRows.length > 0 || (empresaData.validades || []).length > 0;

    const list: ColaboradorWqiItem[] = LISTA_COLABORADORES_OFICIAIS.map((c) => {
      const colabNorm = normalizeActorName(c.nome);

      const matchesActor = (rawName?: string) => {
        const norm = normalizeActorName(rawName);
        return Boolean(norm && colabNorm && (norm === colabNorm || norm.includes(colabNorm) || colabNorm.includes(norm)));
      };

      const colabQuebras = realQuebrasList.filter(q =>
        matchesActor(q.colaboradorQuebrou) ||
        matchesActor(q.colaborador) ||
        matchesActor(q.responsavel) ||
        matchesActor(q.fiscal) ||
        matchesActor(q.operador)
      );

      const colabRepack = repackRows.filter(r => matchesActor(r.operador));
      const colabDespejo = despejoRows.filter(d => matchesActor(d.operador));
      const colabOps = [...colabRepack, ...colabDespejo];

      const avariasTotal = colabQuebras.length;
      const audits = colabOps.length + colabQuebras.length;

      if (!hasOperationalData) {
        return {
          matricula: c.matricula,
          nome: c.nome,
          cargo: c.cargo,
          funcaoGroup: c.funcaoGroup,
          pontuacaoWqi: 0,
          metaWqi: 95.0,
          avariasConformidade: 0,
          popConformidade: 0,
          fefoAderencia: 0,
          puxadaConformidade: 0,
          auditoriasRealizadas: 0,
          totalAvariasMes: 0,
          statusMeta: 'EM ATENÇÃO',
          posicao: 0
        };
      }

      const avariasConf = Math.max(0, Math.round((100 - Math.min(100, avariasTotal * 1.5)) * 10) / 10);
      const opsWithinMeta = colabOps.filter(o => {
        const res = String((o as any).resultado || (o as any).status || '').toUpperCase();
        return res.includes('META BATIDA') || res.includes('DENTRO');
      }).length;
      const popConf = colabOps.length > 0 ? Math.round((opsWithinMeta / colabOps.length) * 1000) / 10 : avariasConf;
      const fefoAdh = realFefoAderenciaGeral;
      const puxadaConf = avariasConf;

      const pontuacaoWqi = Math.round(((avariasConf * 0.5) + (popConf * 0.25) + ((fefoAdh > 0 ? fefoAdh : avariasConf) * 0.25)) * 10) / 10;

      return {
        matricula: c.matricula,
        nome: c.nome,
        cargo: c.cargo,
        funcaoGroup: c.funcaoGroup,
        pontuacaoWqi: Math.min(100, Math.max(0, pontuacaoWqi)),
        metaWqi: 95.0,
        avariasConformidade: avariasConf,
        popConformidade: Math.min(100, popConf),
        fefoAderencia: Math.min(100, fefoAdh),
        puxadaConformidade: Math.min(100, puxadaConf),
        auditoriasRealizadas: audits,
        totalAvariasMes: avariasTotal,
        statusMeta: pontuacaoWqi >= 95.0 ? 'META ATINGIDA' : 'EM ATENÇÃO',
        posicao: 0
      };
    });

    list.sort((a, b) => b.pontuacaoWqi - a.pontuacaoWqi || a.totalAvariasMes - b.totalAvariasMes);
    list.forEach((item, idx) => {
      item.posicao = idx + 1;
    });

    return list;
  }, [realQuebrasList, empresaData.repack, empresaData.despejo, empresaData.validades, realFefoAderenciaGeral]);

  const filteredList = useMemo(() => {
    return wqiList.filter(item => {
      const matchFuncao = funcaoFilter === 'Todos' || item.funcaoGroup === funcaoFilter;
      const matchSearch = item.nome.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          item.matricula.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          item.cargo.toLowerCase().includes(searchTerm.toLowerCase());
      return matchFuncao && matchSearch;
    });
  }, [wqiList, funcaoFilter, searchTerm]);

  // Overall Statistics
  const mediaWqiGeral = useMemo(() => {
    if (wqiList.length === 0) return 0;
    const sum = wqiList.reduce((acc, curr) => acc + curr.pontuacaoWqi, 0);
    return Math.round((sum / wqiList.length) * 10) / 10;
  }, [wqiList]);

  const mediaPopGeral = useMemo(() => {
    if (wqiList.length === 0) return 0;
    const sum = wqiList.reduce((acc, curr) => acc + curr.popConformidade, 0);
    return Math.round((sum / wqiList.length) * 10) / 10;
  }, [wqiList]);

  const totalAtingiramMeta = useMemo(() => {
    return wqiList.filter(item => item.pontuacaoWqi >= item.metaWqi).length;
  }, [wqiList]);

  const pctAtingimento = useMemo(() => {
    return wqiList.length > 0 ? Math.round((totalAtingiramMeta / wqiList.length) * 100) : 0;
  }, [totalAtingiramMeta, wqiList]);

  // Export CSV
  const handleExportCsv = () => {
    const headers = ['Posicao,Matricula,Nome,Cargo,Funcao,WQI_Acumulado(%),Meta_WQI(%),Conformidade_Avarias(%),Conformidade_POP(%),Aderencia_FEFO(%),Conformidade_Puxada(%),Status_Meta'];
    const rows = filteredList.map(item => 
      `"${item.posicao}","${item.matricula}","${item.nome}","${item.cargo}","${item.funcaoGroup}","${item.pontuacaoWqi}%","${item.metaWqi}%","${item.avariasConformidade}%","${item.popConformidade}%","${item.fefoAderencia}%","${item.puxadaConformidade}%","${item.statusMeta}"`
    );
    const blob = new Blob([[...headers, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `Ranking_WQI_Nivel_Colaborador_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="w-full space-y-6">
      {/* HEADER PRINCIPAL WQI */}
      <div className="bg-white dark:bg-[#111a30] border border-slate-200 dark:border-cyan-500/30 rounded-2xl p-6 shadow-xs dark:shadow-xl space-y-6 text-slate-800 dark:text-slate-100 transition-colors">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-5">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-black uppercase tracking-widest text-cyan-700 dark:text-cyan-400 bg-cyan-50 dark:bg-cyan-500/10 px-3 py-1 rounded-full border border-cyan-200 dark:border-cyan-500/20 flex items-center gap-1.5">
                <Award className="w-3.5 h-3.5" /> QUALIDADE DPO • WQI INDIVIDUAL
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">Pilar Qualidade & Segurança Operacional</span>
            </div>
            <h2 className="text-xl font-black uppercase text-slate-900 dark:text-white mt-1 tracking-wide flex items-center gap-2">
              Ranking WQI Nível Colaborador (Warehouse Quality Index)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 max-w-3xl mt-1">
              Avaliação individual do Índice de Qualidade do Armazém com base no rigor de manuseio (0 avarias), 
              aderência aos Procedimentos Operacionais Padrão (POP), controle FEFO/Validades e auditorias de puxada.
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              onClick={handleExportCsv}
              className="px-4 py-2.5 bg-slate-50 hover:bg-slate-100 dark:bg-[#0b1222] dark:hover:bg-slate-800 text-cyan-700 dark:text-cyan-300 border border-slate-200 dark:border-cyan-500/30 rounded-xl font-black text-xs uppercase tracking-wider flex items-center gap-2 transition-all cursor-pointer shadow-xs"
            >
              <Download className="w-4 h-4" /> Exportar CSV
            </button>
          </div>
        </div>

        {/* 4 KPI CARDS DE DESEMPENHO WQI */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 bg-slate-50/80 dark:bg-[#081226] border border-slate-200 dark:border-cyan-500/30 rounded-xl space-y-1">
            <span className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400 block">WQI Médio da Unidade</span>
            <div className="flex items-baseline gap-2">
              <strong className="text-2xl font-mono font-black text-cyan-600 dark:text-cyan-400 block">{mediaWqiGeral.toFixed(1)}%</strong>
              <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 font-bold">Meta: ≥ 95.0%</span>
            </div>
            <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">Índice Geral de Qualidade</span>
          </div>

          <div className="p-4 bg-slate-50/80 dark:bg-[#081226] border border-slate-200 dark:border-emerald-500/30 rounded-xl space-y-1">
            <span className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400 block">Atingimento da Meta WQI</span>
            <div className="flex items-baseline gap-2">
              <strong className="text-2xl font-mono font-black text-emerald-600 dark:text-emerald-400 block">{pctAtingimento}%</strong>
              <span className="text-[10px] font-mono text-emerald-700 dark:text-emerald-300 font-bold">({totalAtingiramMeta}/{wqiList.length})</span>
            </div>
            <span className="text-[10px] text-emerald-700 dark:text-emerald-300 font-mono">Colaboradores com WQI ≥ 95%</span>
          </div>

          <div className="p-4 bg-slate-50/80 dark:bg-[#081226] border border-slate-200 dark:border-blue-500/30 rounded-xl space-y-1">
            <span className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400 block">Conformidade POP & Checklists</span>
            <div className="flex items-baseline gap-2">
              <strong className="text-2xl font-mono font-black text-blue-600 dark:text-blue-400 block">{mediaPopGeral.toFixed(1)}%</strong>
              <span className="text-[10px] font-mono text-blue-700 dark:text-blue-300 font-bold">Meta: ≥ 95.0%</span>
            </div>
            <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">Execução de Procedimentos</span>
          </div>

          <div className="p-4 bg-slate-50/80 dark:bg-[#081226] border border-slate-200 dark:border-purple-500/30 rounded-xl space-y-1">
            <span className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400 block">Aderência FEFO & Validade</span>
            <div className="flex items-baseline gap-2">
              <strong className="text-2xl font-mono font-black text-purple-600 dark:text-purple-400 block">{realFefoAderenciaGeral.toFixed(1)}%</strong>
              <span className="text-[10px] font-mono text-purple-700 dark:text-purple-300 font-bold">Meta: ≥ 98.0%</span>
            </div>
            <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">Zero Vencimentos no Estoque</span>
          </div>
        </div>

        {/* PÓDIO TOP 3 COLABORADORES WQI */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
          {wqiList.slice(0, 3).map((item, idx) => {
            const medals = ['🥇 1º LUGAR WQI (OURO)', '🥈 2º LUGAR WQI (PRATA)', '🥉 3º LUGAR WQI (BRONZE)'];
            const borders = ['border-cyan-500/40 bg-cyan-50/60 dark:bg-cyan-500/10', 'border-slate-300 dark:border-slate-400/30 bg-slate-50/60 dark:bg-slate-400/10', 'border-amber-400/40 bg-amber-50/60 dark:bg-amber-800/10'];
            const textColors = ['text-cyan-700 dark:text-cyan-400', 'text-slate-700 dark:text-slate-200', 'text-amber-700 dark:text-amber-500'];

            return (
              <div key={item.matricula} className={`p-4 rounded-xl border-2 space-y-3 relative overflow-hidden ${borders[idx]}`}>
                <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                  <span className={`text-xs font-black uppercase tracking-wider ${textColors[idx]}`}>
                    {medals[idx]}
                  </span>
                  <span className="text-[10px] font-mono font-bold bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-500/30">
                    🎯 META ATINGIDA
                  </span>
                </div>

                <div>
                  <h4 className="text-sm font-black text-slate-900 dark:text-white uppercase truncate">{item.nome}</h4>
                  <span className="text-[10px] font-mono text-cyan-700 dark:text-cyan-300 font-bold block">{item.cargo} • {item.matricula}</span>
                </div>

                <div className="grid grid-cols-2 gap-2 p-2 bg-white dark:bg-[#080d1a] border border-slate-200 dark:border-slate-800 rounded-lg text-xs font-mono">
                  <div>
                    <span className="text-[9px] text-slate-500 dark:text-slate-400 font-bold uppercase block">POP & Padrão:</span>
                    <strong className="text-blue-600 dark:text-blue-400 font-black">{item.popConformidade}%</strong>
                  </div>
                  <div>
                    <span className="text-[9px] text-slate-500 dark:text-slate-400 font-bold uppercase block">Avarias no Mês:</span>
                    <strong className="text-emerald-600 dark:text-emerald-400 font-black">{item.totalAvariasMes} avarias</strong>
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-200 dark:border-slate-800/60 font-mono">
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-bold">Índice WQI Acumulado:</span>
                  <strong className="text-base font-black text-cyan-600 dark:text-cyan-300">{item.pontuacaoWqi}%</strong>
                </div>
              </div>
            );
          })}
        </div>

        {/* FILTROS & BARRA DE BUSCA */}
        <div className="flex flex-col md:flex-row items-center justify-between gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 w-full md:w-auto">
            <div className="relative flex-1 md:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Buscar por colaborador, matrícula ou função..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-4 py-2 bg-slate-50 dark:bg-[#081226] border border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-[#081226] p-1 rounded-xl border border-slate-200 dark:border-slate-800 w-full md:w-auto justify-end">
            {(['Todos', 'Ajudante', 'Empilhador', 'Operador'] as const).map(func => (
              <button
                key={func}
                onClick={() => setFuncaoFilter(func)}
                className={`px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider transition-all cursor-pointer border-none ${
                  funcaoFilter === func
                    ? 'bg-cyan-500 text-slate-950 font-black shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-transparent'
                }`}
              >
                {func}
              </button>
            ))}
          </div>
        </div>

        {/* TABELA DE CLASSIFICAÇÃO WQI NÍVEL COLABORADOR */}
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-xs dark:shadow-xl">
          <div className="p-3.5 bg-[#032b5e] text-white flex items-center justify-between">
            <span className="text-xs font-black uppercase tracking-wider flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-cyan-300" /> Tabela de Desempenho WQI Individual ({filteredList.length} Colaboradores)
            </span>
            <span className="text-[10px] text-cyan-200 font-mono">
              Meta Oficial DPO: ≥ 95.0% WQI
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 dark:bg-[#081226] text-slate-600 dark:text-slate-300 font-black uppercase tracking-wider text-[10px] border-b border-slate-200 dark:border-slate-800">
                  <th className="p-3.5 w-14 text-center whitespace-nowrap">Pos.</th>
                  <th className="p-3.5 whitespace-nowrap">Colaborador</th>
                  <th className="p-3.5 whitespace-nowrap">Matrícula</th>
                  <th className="p-3.5 whitespace-nowrap">Cargo / Função</th>
                  <th className="p-3.5 text-center whitespace-nowrap">Conformidade POP</th>
                  <th className="p-3.5 text-center whitespace-nowrap">Aderência FEFO</th>
                  <th className="p-3.5 text-center whitespace-nowrap">Avarias Mês</th>
                  <th className="p-3.5 text-center whitespace-nowrap">WQI Acumulado</th>
                  <th className="p-3.5 text-center whitespace-nowrap">Barra % WQI</th>
                  <th className="p-3.5 text-center whitespace-nowrap">Status Meta</th>
                  <th className="p-3.5 text-center whitespace-nowrap">Ações DPO</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-[#0b1222] text-slate-800 dark:text-slate-200 font-mono">
                {filteredList.map((item) => (
                  <tr key={item.matricula} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                    <td className="p-3.5 text-center font-black text-cyan-600 dark:text-cyan-400 whitespace-nowrap text-xs">
                      {item.posicao === 1 ? '🥇 1º' : item.posicao === 2 ? '🥈 2º' : item.posicao === 3 ? '🥉 3º' : `#${item.posicao}`}
                    </td>
                    <td className="p-3.5 font-bold text-slate-900 dark:text-white uppercase whitespace-nowrap">
                      {item.nome}
                    </td>
                    <td className="p-3.5 text-slate-500 dark:text-slate-400 text-[11px] whitespace-nowrap">
                      {item.matricula}
                    </td>
                    <td className="p-3.5 text-slate-700 dark:text-slate-300 text-[11px] whitespace-nowrap">
                      <span className="bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-0.5 rounded font-bold text-sky-700 dark:text-sky-300">
                        {item.cargo}
                      </span>
                    </td>
                    <td className="p-3.5 text-center text-blue-600 dark:text-blue-300 font-bold whitespace-nowrap">
                      {item.popConformidade}%
                    </td>
                    <td className="p-3.5 text-center text-purple-600 dark:text-purple-300 font-bold whitespace-nowrap">
                      {item.fefoAderencia}%
                    </td>
                    <td className="p-3.5 text-center whitespace-nowrap">
                      <span className={item.totalAvariasMes === 0 ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-black'}>
                        {item.totalAvariasMes} avaria(s)
                      </span>
                    </td>
                    <td className="p-3.5 text-center font-black text-cyan-600 dark:text-cyan-300 text-sm whitespace-nowrap">
                      {item.pontuacaoWqi}%
                    </td>
                    <td className="p-3.5 text-center whitespace-nowrap">
                      <div className="w-24 mx-auto bg-slate-200 dark:bg-slate-800 h-2 rounded-full overflow-hidden border border-slate-300 dark:border-slate-700 mb-1">
                        <div
                          className={`h-full ${item.pontuacaoWqi >= 95 ? 'bg-cyan-500' : 'bg-amber-500'}`}
                          style={{ width: `${Math.min(100, item.pontuacaoWqi)}%` }}
                        />
                      </div>
                      <span className="text-[9.5px] text-slate-500 dark:text-slate-400">Meta: ≥ 95.0%</span>
                    </td>
                    <td className="p-3.5 text-center whitespace-nowrap">
                      <span className={`text-[10px] font-black uppercase px-2.5 py-1 rounded-full ${
                        item.statusMeta === 'META ATINGIDA'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'bg-amber-500 text-slate-950 font-black'
                      }`}>
                        {item.statusMeta === 'META ATINGIDA' ? '🟢 META ATINGIDA' : '⚠️ ATENÇÃO'}
                      </span>
                    </td>
                    <td className="p-3.5 text-center whitespace-nowrap">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openModalAcaoDesvio({
                            processo: 'Qualidade / WQI',
                            indicador: 'Índice de Qualidade WQI',
                            meta: '≥ 95.0%',
                            resultadoObtido: `${item.pontuacaoWqi}%`,
                            desvioEncontrado: `Desvio de WQI no colaborador ${item.nome} (${item.matricula}). Atingimento: ${item.pontuacaoWqi}%.`,
                            colaborador: item.nome,
                            setor: 'Qualidade'
                          })}
                          className="px-2 py-1 bg-red-50 hover:bg-red-100 dark:bg-red-600/20 dark:hover:bg-red-600/30 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-500/40 rounded-lg text-[10px] font-bold uppercase transition-all cursor-pointer"
                          title="Gerar Ação de Desvio para este colaborador"
                        >
                          <Flame className="w-3 h-3 inline mr-1" /> Desvio
                        </button>
                        <button
                          type="button"
                          onClick={() => openModalAcaoMelhoria({
                            reuniaoTOR: 'Reunião Diária de Operação (RDP)',
                            pilarDPO: 'Qualidade',
                            processo: 'Qualidade / WQI',
                            indicadorBeneficiado: 'WQI Colaborador',
                            metaMelhoria: '100% de Conformidade WQI',
                            responsavel: item.nome
                          })}
                          className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-600/20 dark:hover:bg-emerald-600/30 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/40 rounded-lg text-[10px] font-bold uppercase transition-all cursor-pointer"
                          title="Gerar Ação de Melhoria TOR para este colaborador"
                        >
                          <Sparkles className="w-3 h-3 inline mr-1" /> Melhoria TOR
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};

export default WqiCollaboratorRanking;

import React, { useState, useMemo, useEffect } from 'react';
import { ValidadeRow, Usuario, Empresa } from '../types';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import { 
  AlertTriangle, 
  CheckCircle2, 
  Clock, 
  Download, 
  Search, 
  Filter, 
  RefreshCw, 
  FileSpreadsheet, 
  FileText,
  Calendar,
  AlertCircle,
  ShieldAlert,
  ShieldCheck,
  Zap,
  Tag,
  TrendingUp,
  TrendingDown,
  History,
  PackagePlus
} from 'lucide-react';
import { calculateStockAgeIndex } from '../utils/calculateStockAgeIndex';
import { isValidadeDeleted, getValidadeQty, formatDateToBR } from '../utils/fefoDefaultData';
import { useVendaMedia030519, get030519DataForSku } from '../utils/vendaMedia030519';
import { getValidadeDateInfo } from './ValidadesRecolhidasModal';
import { exportValidadesToStyledExcel, ValidadeExcelRow } from '../utils/excelExport';
import { getDashboardAdjustments, getAdjustmentKey } from '../utils/fefoDashboardAdjustments';

export interface FuturoShelfTabProps {
  validadesList: ValidadeRow[];
  user: Usuario;
  empresa: Empresa | null;
  onRefresh?: () => void;
  onRequestRecontagem?: (item: any) => void;
  onRequestDelete?: (codigo: string, validade: string, descricao: string, quantidade?: number, rawDoc?: any) => void;
  onRequestRestoreOriginal?: (codigo: string, validade: string) => void;
  onOpenImport030519?: () => void;
}

export interface FuturoShelfItemRow {
  rank: number;
  codigo: string;
  descricao: string;
  quantidade: number;
  validade: string; // DD/MM/YYYY
  stockAgeIndex: number;
  diasParaVencer: number;
  faixa: 'critico' | 'atencao' | 'ok';
  vendaMedia: number;
  diasEstoque: number;
  previsaoEscoamento: string;
  valorTotal: number;
  hlTotal: number;
  localizacao: string;
  bloco?: string;
  curvaAbc: 'A' | 'B' | 'C';
  is030519: boolean;
  sobraEstimadaCx: number;
  hasDashboardAdjustment?: boolean;
  originalQty?: number;
  motivoRisco: string;
  _rawDoc?: any;
}

export default function FuturoShelfTab({ 
  validadesList, 
  user, 
  empresa, 
  onRefresh,
  onRequestRecontagem,
  onRequestDelete,
  onRequestRestoreOriginal,
  onOpenImport030519
}: FuturoShelfTabProps) {
  const companyId = empresa?.id || 'demo';
  const { getItem: get030519Item, activeQuarterInfo } = useVendaMedia030519();
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedColetaFilter, setSelectedColetaFilter] = useState<string>('latest');
  const [currentDateStr, setCurrentDateStr] = useState<string>(() => new Date().toISOString().substring(0, 10));

  // Sincroniza data com relógio
  useEffect(() => {
    const timer = setInterval(() => {
      const nowISO = new Date().toISOString().substring(0, 10);
      if (nowISO !== currentDateStr) {
        setCurrentDateStr(nowISO);
      }
    }, 60000);
    return () => clearInterval(timer);
  }, [currentDateStr]);

  // Data de última atualização do 03.05.19 formatada
  const dataAtualizacao030519 = useMemo(() => {
    if (activeQuarterInfo.importadoEm) {
      try {
        const d = new Date(activeQuarterInfo.importadoEm);
        if (!isNaN(d.getTime())) {
          return `${d.toLocaleDateString('pt-BR')} às ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
        }
        return activeQuarterInfo.importadoEm;
      } catch (_) {}
    }
    return '15/10/2026 (Base Oficial Q4)';
  }, [activeQuarterInfo.importadoEm]);

  // Lista de datas de coletas disponíveis
  const availableColetaDates = useMemo(() => {
    const datesMap = new Map<string, { key: string; label: string; count: number }>();
    (validadesList || []).forEach(item => {
      const { isoDate, displayDate } = getValidadeDateInfo(item);
      if (isoDate) {
        if (!datesMap.has(isoDate)) {
          datesMap.set(isoDate, { key: isoDate, label: displayDate, count: 0 });
        }
        datesMap.get(isoDate)!.count += 1;
      }
    });
    return Array.from(datesMap.values()).sort((a, b) => b.key.localeCompare(a.key));
  }, [validadesList]);

  // Validades filtradas pela coleta selecionada
  const validadesForAnalysis = useMemo(() => {
    if (!validadesList || validadesList.length === 0) return [];
    if (selectedColetaFilter === 'todas') return validadesList;
    if (availableColetaDates.length === 0) return validadesList;
    
    const targetDateKey = selectedColetaFilter === 'latest' 
      ? availableColetaDates[0]?.key 
      : selectedColetaFilter;

    if (!targetDateKey) return validadesList;

    return validadesList.filter(item => {
      const { isoDate } = getValidadeDateInfo(item);
      return isoDate === targetDateKey;
    });
  }, [validadesList, selectedColetaFilter, availableColetaDates]);

  // Processamento deduplicado com os MESMOS campos e cálculos da guia de Validades
  // REGRA ESTRITA: Exclui itens com diasParaVencer <= 60 (janela de 01 a 60 dias fica na guia de Validades!)
  const futuroShelfRows = useMemo(() => {
    const adjustments = getDashboardAdjustments(companyId);

    const map = new Map<string, {
      codigo: string;
      descricao: string;
      quantidade: number;
      validade: string;
      localizacao: string;
      bloco: string;
      _rawDoc?: any;
      hasDashboardAdjustment?: boolean;
      originalQty?: number;
    }>();

    validadesForAnalysis.forEach(item => {
      if (isValidadeDeleted(item, companyId)) return;
      const cod = String(item.codigo || '000').trim();
      const valBR = formatDateToBR(item.validade);
      const key = `${cod}_${valBR}`;
      const adjKey = getAdjustmentKey(cod, valBR);
      const adj = adjustments[adjKey];

      if (adj && adj.isExcluded) return;

      const qty = getValidadeQty(item);
      const hasAdj = !!adj || (item as any)._hasDashboardAdjustment;
      if (qty <= 0 && !hasAdj) return;

      if (map.has(key)) {
        const existing = map.get(key)!;
        if (!existing.hasDashboardAdjustment) {
          if (adj) {
            existing.originalQty = (existing.originalQty || existing.quantidade) + qty;
            existing.quantidade = adj.quantidade;
            existing.hasDashboardAdjustment = true;
            if (adj.novaValidade) existing.validade = adj.novaValidade;
          } else {
            existing.quantidade += qty;
          }
        } else {
          existing.originalQty = (existing.originalQty || 0) + qty;
        }
        existing.localizacao = (adj?.localizacao) || item.localizacao || existing.localizacao;
        existing.bloco = (adj?.bloco) || item.bloco || existing.bloco;
        existing._rawDoc = item;
      } else {
        const finalQty = adj ? adj.quantidade : qty;
        const finalVal = (adj && adj.novaValidade) ? adj.novaValidade : valBR;
        map.set(key, {
          codigo: cod,
          descricao: item.descricao || `Produto ${cod}`,
          quantidade: finalQty,
          validade: finalVal,
          localizacao: (adj && adj.localizacao) ? adj.localizacao : (item.localizacao || 'central'),
          bloco: (adj && adj.bloco) ? adj.bloco : (item.bloco || ''),
          _rawDoc: item,
          hasDashboardAdjustment: hasAdj,
          originalQty: adj ? (adj.originalQty !== undefined ? adj.originalQty : qty) : qty
        });
      }
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const rows: FuturoShelfItemRow[] = [];

    Array.from(map.values())
      .filter(item => item.quantidade > 0 || item.hasDashboardAdjustment)
      .forEach(item => {
        const calcResult = calculateStockAgeIndex({
          codigo: item.codigo,
          descricao: item.descricao,
          validade: item.validade
        }, (empresa as any)?.produtos || []);

        const diasParaVencer = calcResult.diasRestantes;

        // FILTRO SOLICITADO PELO USUÁRIO:
        // Não mostrar os itens dentro da janela de 01 a 60 dias de validade (eles já são tratados na guia de Validades)
        if (diasParaVencer <= 60) {
          return;
        }

        // Buscar dados do 03.05.19
        const item030519 = get030519Item(item.codigo) || get030519DataForSku(item.codigo);
        const vendaMedia = Number(item030519?.vendaMediaDiaria) || 0;
        const precoUnitario = Number(item030519?.precoUnitario) || 68.50;
        const hlPerUnit = Number(item030519?.fatorHecto) || 0.12;
        const curvaAbc = (item030519?.curvaAbc as 'A'|'B'|'C') || 'B';
        const is030519 = !!(item030519 && item030519.vendaMediaDiaria > 0);

        let diasEstoque = 0;
        if (item.quantidade <= 0) {
          diasEstoque = 0;
        } else if (vendaMedia > 0) {
          diasEstoque = Math.max(1, Math.round(item.quantidade / vendaMedia));
        } else {
          diasEstoque = 999;
        }

        let previsaoEscoamento = 'Sem Previsão';
        let previsaoTimestamp = Infinity;
        if (vendaMedia > 0 && diasEstoque < 999) {
          const previsaoDate = new Date(today.getTime() + diasEstoque * 24 * 60 * 60 * 1000);
          previsaoEscoamento = previsaoDate.toLocaleDateString('pt-BR');
          previsaoTimestamp = previsaoDate.getTime();
        }

        // Regra de Futuro Shelf para itens > 60 dias:
        // Não escoa a tempo antes de entrar na janela crítica de 30 dias O/E Venda Média < 1 SKU/dia
        const naoEscoaAntesJanela30d = diasEstoque > (diasParaVencer - 30);
        const vendaMenor1Sku = vendaMedia < 1.0;

        if (!naoEscoaAntesJanela30d && !vendaMenor1Sku && diasEstoque < (diasParaVencer - 30)) {
          // Item seguro, não apresenta risco de Futuro Shelf
          return;
        }

        let motivoRisco = '';
        if (naoEscoaAntesJanela30d && vendaMenor1Sku) {
          motivoRisco = 'Não escoa a tempo (Janela 30d) + Venda < 1 SKU/dia';
        } else if (naoEscoaAntesJanela30d) {
          motivoRisco = 'Não escoa antes da Janela Crítica (-30d)';
        } else {
          motivoRisco = 'Giro Lento (Venda Média < 1 SKU/dia)';
        }

        const sobraEstimadaCx = Math.max(0, Math.round(item.quantidade - (vendaMedia * Math.max(0, diasParaVencer - 30))));
        const valorTotal = item.quantidade * precoUnitario;
        const hlTotal = item.quantidade * hlPerUnit;

        rows.push({
          rank: 0,
          codigo: item.codigo,
          descricao: item.descricao,
          quantidade: item.quantidade,
          validade: item.validade,
          localizacao: item.localizacao,
          bloco: item.bloco,
          stockAgeIndex: calcResult.stockAgeIndex,
          diasParaVencer,
          faixa: 'ok', // > 60 dias
          vendaMedia,
          diasEstoque,
          previsaoEscoamento,
          valorTotal,
          hlTotal,
          curvaAbc,
          is030519,
          sobraEstimadaCx,
          hasDashboardAdjustment: item.hasDashboardAdjustment,
          originalQty: item.originalQty,
          motivoRisco,
          _rawDoc: item._rawDoc
        });
      });

    // Ordenação do menor prazo para o maior
    rows.sort((a, b) => a.diasParaVencer - b.diasParaVencer);
    return rows.map((r, i) => ({ ...r, rank: i + 1 }));
  }, [validadesForAnalysis, companyId, (empresa as any)?.produtos, get030519Item]);

  // Filtro de busca textual
  const filteredRows = useMemo(() => {
    if (!searchTerm) return futuroShelfRows;
    const q = searchTerm.toLowerCase();
    return futuroShelfRows.filter(r => 
      r.codigo.toLowerCase().includes(q) ||
      r.descricao.toLowerCase().includes(q) ||
      (r.bloco && r.bloco.toLowerCase().includes(q))
    );
  }, [futuroShelfRows, searchTerm]);

  // Exportar Excel com DUAS GUIAS: 'Validades FEFO' e 'Futuro Shelf'
  const handleExportExcel = async () => {
    if (futuroShelfRows.length === 0) {
      alert('Nenhum lote em Futuro Shelf disponível para exportar.');
      return;
    }
    try {
      const excelRows: ValidadeExcelRow[] = futuroShelfRows.map(r => ({
        rank: r.rank,
        codigo: r.codigo,
        descricao: r.descricao,
        quantidade: r.quantidade,
        validade: r.validade,
        stockAgeIndex: r.stockAgeIndex,
        diasParaVencer: r.diasParaVencer,
        vendaMedia: r.vendaMedia,
        diasEstoque: r.diasEstoque,
        previsaoEscoamento: r.previsaoEscoamento,
        valorTotal: r.valorTotal,
        faixa: 'ok'
      }));
      await exportValidadesToStyledExcel(excelRows, 'Futuro_Shelf_FEFO', excelRows);
    } catch (err) {
      console.error('Erro ao exportar Excel:', err);
    }
  };

  return (
    <div className="flex flex-col gap-5 w-full">
      
      {/* BANNER INTEGRAÇÃO 03.05.19 E SELEÇÃO DE RECOLHIMENTO */}
      <div className="bg-gradient-to-r from-blue-900 via-indigo-950 to-slate-900 text-white p-4 rounded-2xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-sm border border-blue-800">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-amber-500/20 text-amber-300 rounded-xl border border-amber-400/30 shadow-xs">
            <Zap className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-black uppercase text-amber-300 bg-amber-500/20 px-2.5 py-0.5 rounded-full border border-amber-400/30">
                Rotina Futuro Shelf (&gt; 60 dias)
              </span>
              <span className="text-xs font-bold text-blue-100">
                Venda Média 03.05.19 Quarter <strong className="text-amber-300">{activeQuarterInfo.quarter}</strong>
              </span>
              <span className="text-[10px] font-black uppercase text-amber-200 bg-white/10 px-2.5 py-0.5 rounded-full border border-white/20 flex items-center gap-1 shadow-2xs">
                <Calendar className="w-3 h-3 text-amber-300" />
                <span>Última Atualização 03.05.19: <strong>{dataAtualizacao030519}</strong></span>
              </span>
            </div>
            <p className="text-[11px] text-blue-200 mt-1">
              Exibindo apenas itens com <strong>vencimento acima de 60 dias</strong> os quais de acordo com a venda média <strong>não vão conseguir ser escoados a tempo</strong> de entrar na janela crítica de 30 dias ou com <strong>venda média &lt; 1 SKU/dia</strong>.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {availableColetaDates.length > 0 && (
            <div className="flex items-center gap-2 bg-white/10 border border-white/20 rounded-xl px-3 py-2 shadow-2xs">
              <span className="text-[11px] font-black text-amber-300 uppercase tracking-wider flex items-center gap-1 shrink-0">
                <Calendar className="w-4 h-4 text-amber-300" /> Recolhimento:
              </span>
              <select
                value={selectedColetaFilter}
                onChange={(e) => setSelectedColetaFilter(e.target.value)}
                className="bg-transparent text-xs text-white font-black outline-none cursor-pointer"
                title="Selecione a coleta / recolhimento de validade para análise no Futuro Shelf"
              >
                <option value="latest" className="bg-slate-900 text-white">⭐ Último Recolhimento ({availableColetaDates[0]?.label}) — {availableColetaDates[0]?.count || 0} lotes</option>
                <option value="todas" className="bg-slate-900 text-white">📋 Todos os Recolhimentos ({validadesList.length} lotes)</option>
                {availableColetaDates.map(c => (
                  <option key={c.key} value={c.key} className="bg-slate-900 text-white">📅 Recolhimento de {c.label} ({c.count} {c.count === 1 ? 'lote' : 'lotes'})</option>
                ))}
              </select>
            </div>
          )}

          <button
            type="button"
            onClick={handleExportExcel}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-[11px] uppercase tracking-wider px-3.5 py-2 rounded-xl flex items-center gap-1.5 transition-all shadow-xs cursor-pointer border-none"
            title="Exportar planilha Excel com guia estendida Futuro Shelf"
          >
            <Download className="w-4 h-4 text-emerald-200" />
            <span>Exportar Excel</span>
          </button>
        </div>
      </div>

      {/* SEARCH AND CONTROL HEADER */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="font-extrabold text-sm uppercase text-[#032b5e] tracking-wider flex items-center gap-2">
            ⚡ FUTURO SHELF — ITENS FORA DA JANELA 01-60 DIAS
          </span>
          <span className="text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300 px-2.5 py-1 rounded-md">
            {futuroShelfRows.length} Lotes em Futuro Shelf
          </span>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input 
            type="text" 
            placeholder="Buscar SKU, produto ou bloco..."
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="w-full bg-slate-50 border border-slate-300 rounded-xl pl-9 pr-3 py-1.5 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:bg-white focus:border-blue-600 transition-colors"
          />
        </div>
      </div>

      {/* TABLE CONTAINER MODELO IDÊNTICO À GUIA DE VALIDADES */}
      <div id="futuro-shelf-table-container" className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[1100px]">
            <thead>
              <tr className="bg-[#f59e0b] text-slate-950 font-black uppercase text-[10.5px] tracking-wider border-b-2 border-amber-600">
                <th className="p-3 text-center border-r border-amber-500/50">Rank</th>
                <th className="p-3 border-r border-amber-500/50">Cod</th>
                <th className="p-3 border-r border-amber-500/50">Descrição</th>
                <th className="p-3 text-right border-r border-amber-500/50">Qnd. SKU (cx)</th>
                <th className="p-3 text-center border-r border-amber-500/50">Vencimento</th>
                <th className="p-3 text-center border-r border-amber-500/50">Stock Age Index (%)</th>
                <th className="p-3 text-center border-r border-amber-500/50">Dias p/ Venc.</th>
                <th className="p-3 text-right border-r border-amber-500/50">Venda Média</th>
                <th className="p-3 text-center border-r border-amber-500/50">Dias Estoque</th>
                <th className="p-3 text-center border-r border-amber-500/50">Previsão Escoamento</th>
                <th className="p-3 text-right border-r border-amber-500/50">Valor (R$)</th>
                <th className="p-3 text-center border-r border-amber-500/50">Futuro Shelf</th>
                <th className="p-3 text-center">Ações Recontagem</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 text-xs font-mono">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={13} className="p-8 text-center text-gray-500 font-sans font-bold">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <p className="text-sm">Nenhum lote com risco de Futuro Shelf acima de 60 dias identificado.</p>
                      <p className="text-xs text-slate-400 font-normal">Todos os lotes &gt; 60 dias possuem venda média adequada para escoamento completo antes da janela crítica.</p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  // Linhas da guia Futuro Shelf (> 60 dias) com destaque visual vermelho
                  const bgClass = 'bg-[#fecdd3] text-[#9f1239] hover:bg-[#fda4af]';

                  return (
                    <tr key={`${row.codigo}_${row.validade}_${row.rank}`} className={`${bgClass} transition-colors font-bold`}>
                      <td className="p-2.5 text-center font-black border-r border-black/10">
                        {row.rank}
                      </td>
                      <td className="p-2.5 font-black border-r border-black/10">{row.codigo}</td>
                      <td className="p-2.5 border-r border-black/10 font-sans">
                        <span>{row.descricao}</span>
                      </td>
                      <td className="p-2.5 text-right font-black border-r border-black/10">
                        <span>{row.quantidade.toLocaleString('pt-BR')}</span>
                      </td>
                      <td className="p-2.5 text-center border-r border-black/10">{formatDateToBR(row.validade)}</td>
                      <td className="p-2.5 text-center font-black border-r border-black/10">{row.stockAgeIndex}%</td>
                      <td className="p-2.5 text-center font-black border-r border-black/10">
                        {row.diasParaVencer}
                      </td>
                      <td className="p-2.5 text-right font-black border-r border-black/10">
                        {row.vendaMedia <= 0 ? (
                          '0'
                        ) : row.vendaMedia >= 100 
                            ? Math.round(row.vendaMedia).toLocaleString('pt-BR') 
                            : row.vendaMedia.toLocaleString('pt-BR', { minimumFractionDigits: row.vendaMedia % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}
                      </td>
                      <td className="p-2.5 text-center font-black border-r border-black/10">
                        {row.quantidade <= 0 ? (
                          0
                        ) : row.diasEstoque >= 999 || row.vendaMedia <= 0 ? (
                          999
                        ) : (
                          row.diasEstoque
                        )}
                      </td>
                      <td className="p-2.5 text-center border-r border-black/10 text-[11px]">
                        <div>{row.previsaoEscoamento}</div>
                      </td>
                      <td className="p-2.5 text-right font-black border-r border-black/10">
                        {row.valorTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                      </td>
                      <td className="p-2.5 text-center font-sans border-r border-black/10">
                        <div className="flex items-center justify-center">
                          <span className="inline-flex items-center justify-center gap-1 px-2.5 py-1 bg-rose-600 text-white font-black text-[10px] uppercase tracking-wider rounded-md shadow-2xs border border-rose-700">
                            <AlertTriangle className="w-3 h-3 text-white shrink-0" />
                            <span>FUTURO SHELF</span>
                          </span>
                        </div>
                      </td>
                      <td className="p-2 text-center font-sans">
                        {row.hasDashboardAdjustment ? (
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onRequestRecontagem && onRequestRecontagem({
                                codigo: row.codigo,
                                descricao: row.descricao,
                                validadeOriginal: formatDateToBR(row.validade),
                                novaValidade: formatDateToBR(row.validade),
                                quantidade: row.quantidade,
                                originalQty: row.originalQty,
                                hasAdjustment: true,
                                localizacao: row.localizacao || 'central',
                                bloco: row.bloco || '',
                                _rawDoc: row._rawDoc
                              })}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-[10px] rounded-lg cursor-pointer transition-all uppercase tracking-wider shadow-2xs border border-emerald-500"
                              title={`Item recontado e confirmado (${row.quantidade} cx). Clique para reajustar.`}
                            >
                              <CheckCircle2 className="w-3 h-3 text-emerald-100" />
                              <span>RECONTADO</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onRequestDelete && onRequestDelete(row.codigo, row.validade, row.descricao, row.quantidade, row._rawDoc)}
                              className="px-2 py-1 bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-[10px] rounded-lg cursor-pointer transition-all uppercase tracking-wider shadow-xs flex items-center justify-center gap-0.5"
                              title="Dar Baixa / Excluir lote"
                            >
                              🗑️ Excluir
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onRequestRecontagem && onRequestRecontagem({
                                codigo: row.codigo,
                                descricao: row.descricao,
                                validadeOriginal: formatDateToBR(row.validade),
                                novaValidade: formatDateToBR(row.validade),
                                quantidade: row.quantidade,
                                originalQty: row.originalQty,
                                hasAdjustment: false,
                                localizacao: row.localizacao || 'central',
                                bloco: row.bloco || '',
                                _rawDoc: row._rawDoc
                              })}
                              className="px-2 py-1 bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-[10px] rounded-lg cursor-pointer transition-all uppercase tracking-wider shadow-xs flex items-center justify-center gap-1"
                              title="Ajustar quantidade ou validade exibida no Dashboard FEFO"
                            >
                              🔄 Recontar
                            </button>
                            <button
                              type="button"
                              onClick={() => onRequestDelete && onRequestDelete(row.codigo, row.validade, row.descricao, row.quantidade, row._rawDoc)}
                              className="px-2 py-1 bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-[10px] rounded-lg cursor-pointer transition-all uppercase tracking-wider shadow-xs flex items-center justify-center gap-0.5"
                              title="Dar Baixa / Excluir lote"
                            >
                              🗑️ Excluir
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
}

import React, { useMemo, useState } from 'react';
import { ShelfItem } from '../utils/pncManager';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
  LabelList
} from 'recharts';
import {
  BarChart3,
  Layers,
  CheckCircle2,
  TrendingDown,
  AlertTriangle,
  Calendar
} from 'lucide-react';

interface ShelfLifeChartsProps {
  items: ShelfItem[];
}

type MonthlyMetricView = 'combinado' | 'reais' | 'hectolitros';
type ProductMetricView = 'valor' | 'hectolitros';

const MONTH_SHORT_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const MONTH_FULL_PT = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro'
];

function extractYearMonthKey(item: ShelfItem): string {
  const candidates = [item.data, item.validade, item._criadoEm];
  for (const raw of candidates) {
    if (!raw) continue;
    const str = String(raw).trim();
    const isoMatch = str.match(/^(\d{4})-(\d{2})/);
    if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}`;

    const brMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (brMatch) return `${brMatch[3]}-${brMatch[2]}`;
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(monthKey: string): { short: string; full: string } {
  const [yStr, mStr] = monthKey.split('-');
  const mIdx = Number(mStr) - 1;
  if (mIdx >= 0 && mIdx < 12 && yStr) {
    return {
      short: `${MONTH_SHORT_PT[mIdx]}/${yStr.slice(-2)}`,
      full: `${MONTH_FULL_PT[mIdx]} ${yStr}`
    };
  }
  return { short: monthKey, full: monthKey };
}

function formatCurrencyBR(val: number): string {
  return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatHl(val: number): string {
  return `${val.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })} hL`;
}

export const ShelfLifeCharts: React.FC<ShelfLifeChartsProps> = ({ items }) => {
  const [monthlyView, setMonthlyView] = useState<MonthlyMetricView>('combinado');
  const [productView, setProductView] = useState<ProductMetricView>('valor');

  const analytics = useMemo(() => {
    if (!items || items.length === 0) {
      return null;
    }

    const totalUnidades = items.reduce((acc, i) => acc + (Number(i.quantidadeUnidades) || 0), 0);
    const totalHectolitros = Number(items.reduce((acc, i) => acc + (Number(i.hectolitros) || 0), 0).toFixed(4));
    const totalValor = Number(items.reduce((acc, i) => acc + (Number(i.valorTotal) || 0), 0).toFixed(2));

    const itensDespejados = items.filter(i => i.statusDespejo === 'Concluído');
    const itensPendentes = items.filter(i => i.statusDespejo !== 'Concluído');

    const unDespejadas = itensDespejados.reduce((acc, i) => acc + (Number(i.quantidadeUnidades) || 0), 0);
    const unPendentes = itensPendentes.reduce((acc, i) => acc + (Number(i.quantidadeUnidades) || 0), 0);
    const hlDespejados = Number(itensDespejados.reduce((acc, i) => acc + (Number(i.hectolitros) || 0), 0).toFixed(4));
    const hlPendentes = Number(itensPendentes.reduce((acc, i) => acc + (Number(i.hectolitros) || 0), 0).toFixed(4));
    const valorDespejado = Number(itensDespejados.reduce((acc, i) => acc + (Number(i.valorTotal) || 0), 0).toFixed(2));
    const valorPendente = Number(itensPendentes.reduce((acc, i) => acc + (Number(i.valorTotal) || 0), 0).toFixed(2));

    // Agrupamento Mês a Mês (ordem cronológica estrita YYYY-MM)
    const monthMap: Record<
      string,
      {
        monthKey: string;
        mes: string;
        mesCompleto: string;
        valor: number;
        hectolitros: number;
        unidades: number;
        itensCount: number;
        despejadosCount: number;
        pendentesCount: number;
      }
    > = {};

    items.forEach(item => {
      const monthKey = extractYearMonthKey(item);
      if (!monthMap[monthKey]) {
        const labels = formatMonthLabel(monthKey);
        monthMap[monthKey] = {
          monthKey,
          mes: labels.short,
          mesCompleto: labels.full,
          valor: 0,
          hectolitros: 0,
          unidades: 0,
          itensCount: 0,
          despejadosCount: 0,
          pendentesCount: 0
        };
      }
      monthMap[monthKey].valor += Number(item.valorTotal) || 0;
      monthMap[monthKey].hectolitros += Number(item.hectolitros) || 0;
      monthMap[monthKey].unidades += Number(item.quantidadeUnidades) || 0;
      monthMap[monthKey].itensCount += 1;
      if (item.statusDespejo === 'Concluído') {
        monthMap[monthKey].despejadosCount += 1;
      } else {
        monthMap[monthKey].pendentesCount += 1;
      }
    });

    const chartDataByMonth = Object.values(monthMap)
      .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
      .map(m => ({
        ...m,
        valor: Number(m.valor.toFixed(2)),
        hectolitros: Number(m.hectolitros.toFixed(4)),
        shareValorPct: totalValor > 0 ? Number(((m.valor / totalValor) * 100).toFixed(1)) : 0,
        shareHlPct: totalHectolitros > 0 ? Number(((m.hectolitros / totalHectolitros) * 100).toFixed(1)) : 0
      }));

    // Agrupamento por SKU / Produto
    const productMap: Record<
      string,
      {
        codigo: string;
        descricao: string;
        valorTotal: number;
        hectolitros: number;
        unidades: number;
        itensCount: number;
      }
    > = {};

    items.forEach(item => {
      const key = `${item.codigo} - ${item.descricao}`;
      if (!productMap[key]) {
        productMap[key] = {
          codigo: item.codigo,
          descricao: item.descricao,
          valorTotal: 0,
          hectolitros: 0,
          unidades: 0,
          itensCount: 0
        };
      }
      productMap[key].valorTotal += Number(item.valorTotal) || 0;
      productMap[key].hectolitros += Number(item.hectolitros) || 0;
      productMap[key].unidades += Number(item.quantidadeUnidades) || 0;
      productMap[key].itensCount += 1;
    });

    const chartDataByProduct = Object.values(productMap)
      .map(p => {
        const cleanDesc = p.descricao.trim();
        const shortDesc = cleanDesc.length > 34 ? `${cleanDesc.substring(0, 32)}...` : cleanDesc;
        return {
          name: shortDesc,
          labelWithSku: `${p.codigo} · ${shortDesc}`,
          fullName: cleanDesc,
          codigo: p.codigo,
          valor: Number(p.valorTotal.toFixed(2)),
          hectolitros: Number(p.hectolitros.toFixed(4)),
          unidades: p.unidades,
          itensCount: p.itensCount
        };
      })
      .sort((a, b) => (productView === 'hectolitros' ? b.hectolitros - a.hectolitros : b.valor - a.valor));

    // Agrupamento por Status de Despejo
    const statusPieData = [
      {
        name: 'Despejado',
        value: unDespejadas,
        valor: valorDespejado,
        hl: hlDespejados,
        count: itensDespejados.length,
        color: '#16a34a'
      },
      {
        name: 'Pendente na Baia',
        value: unPendentes,
        valor: valorPendente,
        hl: hlPendentes,
        count: itensPendentes.length,
        color: '#dc2626'
      }
    ].filter(d => d.value > 0 || d.count > 0);

    const taxaDespejoPct = totalUnidades > 0 ? Math.round((unDespejadas / totalUnidades) * 100) : 0;

    return {
      totalUnidades,
      totalHectolitros,
      totalValor,
      unDespejadas,
      unPendentes,
      hlDespejados,
      hlPendentes,
      valorDespejado,
      valorPendente,
      taxaDespejoPct,
      itensDespejadosCount: itensDespejados.length,
      itensPendentesCount: itensPendentes.length,
      chartDataByMonth,
      chartDataByProduct,
      statusPieData
    };
  }, [items, productView]);

  if (!analytics) {
    return (
      <div className="p-10 text-center bg-white dark:bg-[#11151c] rounded-xl border border-slate-200 dark:border-slate-800">
        <AlertTriangle className="w-7 h-7 text-amber-500 mx-auto mb-2" />
        <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
          Nenhum dado de Shelf Life disponível para os filtros selecionados.
        </p>
        <p className="text-xs text-slate-500 mt-1">
          Ajuste o período ou registre novos lançamentos para visualizar a evolução mensal em R$ e hL.
        </p>
      </div>
    );
  }

  const productChartHeight = Math.max(290, Math.min(540, analytics.chartDataByProduct.length * 52));

  return (
    <div className="w-full flex flex-col gap-5">
      {/* ========================================================================= */}
      {/* HERO ANALÍTICO: EVOLUÇÃO MÊS A MÊS EM REAIS (R$) E HECTOLITROS (hL)      */}
      {/* ========================================================================= */}
      <section className="w-full bg-white dark:bg-[#11151c] rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-rose-500/10 text-rose-500 border border-rose-500/20 shrink-0 mt-0.5">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-slate-900 dark:text-white">
                Evolução Mensal de Perdas em Shelf (R$ × hL)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Comparativo mês a mês de perda financeira em Reais e volume físico desperdiçado em Hectolitros ({analytics.chartDataByMonth.length}{' '}
                {analytics.chartDataByMonth.length === 1 ? 'mês registrado' : 'meses registrados'})
              </p>
            </div>
          </div>

          {/* SELETOR DE VISÃO: COMBINADO / REAIS / HECTOLITROS */}
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#0d1218] p-1 rounded-lg border border-slate-200 dark:border-slate-800 self-start lg:self-auto shrink-0">
            <button
              type="button"
              onClick={() => setMonthlyView('combinado')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                monthlyView === 'combinado'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Combinado (R$ + hL)
            </button>
            <button
              type="button"
              onClick={() => setMonthlyView('reais')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                monthlyView === 'reais'
                  ? 'bg-rose-600 text-white shadow-2xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Visão em Reais (R$)
            </button>
            <button
              type="button"
              onClick={() => setMonthlyView('hectolitros')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                monthlyView === 'hectolitros'
                  ? 'bg-sky-600 text-white shadow-2xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Visão em Hectolitros (hL)
            </button>
          </div>
        </div>

        {/* LEGENDA EXECUTIVA + TOTAIS DO PERÍODO */}
        <div className="px-6 py-3 bg-slate-50/70 dark:bg-[#0d1218]/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-5">
            {(monthlyView === 'combinado' || monthlyView === 'reais') && (
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-xs bg-[#e11d48] inline-block shrink-0" />
                <span className="text-slate-600 dark:text-slate-300 font-semibold">
                  Perda Financeira (R$):
                </span>
                <span className="font-mono tabular-nums font-extrabold text-rose-600 dark:text-rose-400">
                  {formatCurrencyBR(analytics.totalValor)}
                </span>
              </div>
            )}
            {(monthlyView === 'combinado' || monthlyView === 'hectolitros') && (
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-xs bg-[#0ea5e9] inline-block shrink-0" />
                <span className="text-slate-600 dark:text-slate-300 font-semibold">
                  Volume Perdido (hL):
                </span>
                <span className="font-mono tabular-nums font-extrabold text-sky-600 dark:text-sky-400">
                  {formatHl(analytics.totalHectolitros)}
                </span>
              </div>
            )}
          </div>

          <div className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Acumulado: <strong className="text-slate-800 dark:text-slate-200">{analytics.totalUnidades.toLocaleString('pt-BR')} un</strong> em{' '}
            <strong className="text-slate-800 dark:text-slate-200">{items.length}</strong> registros
          </div>
        </div>

        {/* ÁREA DO GRÁFICO MÊS A MÊS AMPLA */}
        <div className="px-4 sm:px-6 pt-5 pb-4 w-full">
          <div className="h-[340px] sm:h-[370px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={analytics.chartDataByMonth}
                margin={{ top: 26, right: monthlyView === 'combinado' ? 28 : 24, left: 12, bottom: 8 }}
                barGap={10}
                barCategoryGap="24%"
              >
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#334155" strokeOpacity={0.28} />
                <XAxis
                  dataKey="mes"
                  axisLine={{ stroke: '#475569', strokeOpacity: 0.4 }}
                  tickLine={false}
                  tick={{ fontSize: 12, fontWeight: 700, fill: '#94a3b8' }}
                  dy={6}
                />

                {(monthlyView === 'combinado' || monthlyView === 'reais') && (
                  <YAxis
                    yAxisId="reais"
                    orientation="left"
                    axisLine={false}
                    tickLine={false}
                    width={78}
                    tickFormatter={(v: number) =>
                      `R$ ${v.toLocaleString('pt-BR', { maximumFractionDigits: 0 })}`
                    }
                    tick={{ fontSize: 11, fontWeight: 600, fill: '#fb7185' }}
                  />
                )}

                {(monthlyView === 'combinado' || monthlyView === 'hectolitros') && (
                  <YAxis
                    yAxisId="hl"
                    orientation={monthlyView === 'combinado' ? 'right' : 'left'}
                    axisLine={false}
                    tickLine={false}
                    width={78}
                    tickFormatter={(v: number) => `${Number(v).toFixed(2)} hL`}
                    tick={{ fontSize: 11, fontWeight: 600, fill: '#38bdf8' }}
                  />
                )}

                <Tooltip
                  cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const row = payload[0]?.payload;
                    if (!row) return null;
                    return (
                      <div className="bg-[#0f172a] border border-slate-700 rounded-lg px-4 py-3 shadow-xl text-xs text-slate-100 min-w-[230px]">
                        <div className="font-extrabold text-sm text-white border-b border-slate-800 pb-1.5 mb-2 flex items-center justify-between gap-3">
                          <span>{row.mesCompleto}</span>
                          <span className="font-mono tabular-nums text-[11px] text-slate-400">
                            {row.itensCount} {row.itensCount === 1 ? 'item' : 'itens'}
                          </span>
                        </div>
                        <div className="space-y-1.5 font-mono tabular-nums">
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-rose-400 font-sans font-semibold">Perda (R$):</span>
                            <span className="font-bold text-white">
                              {formatCurrencyBR(row.valor)}{' '}
                              <span className="text-slate-400">({row.shareValorPct}%)</span>
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-sky-400 font-sans font-semibold">Volume (hL):</span>
                            <span className="font-bold text-white">
                              {formatHl(row.hectolitros)}{' '}
                              <span className="text-slate-400">({row.shareHlPct}%)</span>
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4 pt-1 border-t border-slate-800/80">
                            <span className="text-slate-400 font-sans">Unidades:</span>
                            <span className="font-bold text-slate-200">
                              {row.unidades.toLocaleString('pt-BR')} un
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-slate-400 font-sans">Despejo:</span>
                            <span className="text-emerald-400 font-semibold">
                              {row.despejadosCount} ok ·{' '}
                              <span className="text-amber-400">{row.pendentesCount} pend.</span>
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  }}
                />

                {(monthlyView === 'combinado' || monthlyView === 'reais') && (
                  <Bar
                    yAxisId="reais"
                    dataKey="valor"
                    name="Perda Financeira (R$)"
                    fill="#e11d48"
                    radius={[5, 5, 0, 0]}
                    maxBarSize={monthlyView === 'combinado' ? 48 : 64}
                  >
                    <LabelList
                      dataKey="valor"
                      position="top"
                      formatter={(val: any) =>
                        `R$ ${Number(val || 0).toLocaleString('pt-BR', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2
                        })}`
                      }
                      style={{ fill: '#fb7185', fontSize: 11, fontWeight: 700, fontFamily: 'monospace' }}
                    />
                  </Bar>
                )}

                {(monthlyView === 'combinado' || monthlyView === 'hectolitros') && (
                  <Bar
                    yAxisId="hl"
                    dataKey="hectolitros"
                    name="Volume Perdido (hL)"
                    fill="#0ea5e9"
                    radius={[5, 5, 0, 0]}
                    maxBarSize={monthlyView === 'combinado' ? 48 : 64}
                  >
                    <LabelList
                      dataKey="hectolitros"
                      position="top"
                      formatter={(val: any) => `${Number(val || 0).toFixed(4)} hL`}
                      style={{ fill: '#38bdf8', fontSize: 11, fontWeight: 700, fontFamily: 'monospace' }}
                    />
                  </Bar>
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* FAIXA DE RESUMO MÊS A MÊS (ESCANEO RÁPIDO R$ x hL) */}
        <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#0d1218]/70 overflow-x-auto">
          <div
            className="grid divide-x divide-slate-200 dark:divide-slate-800 min-w-full"
            style={{
              gridTemplateColumns: `repeat(${Math.max(1, analytics.chartDataByMonth.length)}, minmax(175px, 1fr))`
            }}
          >
            {analytics.chartDataByMonth.map(m => (
              <div key={m.monthKey} className="px-5 py-3 flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                    {m.mes}
                  </span>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {m.unidades.toLocaleString('pt-BR')} un
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2 font-mono tabular-nums">
                  <span className="text-sm font-extrabold text-rose-600 dark:text-rose-400">
                    {formatCurrencyBR(m.valor)}
                  </span>
                  <span className="text-xs font-bold text-sky-600 dark:text-sky-400">
                    {m.hectolitros.toFixed(4)} hL
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* LINHA SECUNDÁRIA AMPLA: RANKING POR PRODUTO (8 COL) + DESPEJO (4 COL)     */}
      {/* ========================================================================= */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* RANKING POR SKU / PRODUTO */}
        <section className="xl:col-span-8 bg-white dark:bg-[#11151c] rounded-xl border border-slate-200 dark:border-slate-800 flex flex-col justify-between overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="p-1.5 rounded-lg bg-rose-500/10 text-rose-500 border border-rose-500/20 shrink-0 mt-0.5">
                {productView === 'valor' ? (
                  <TrendingDown className="w-4 h-4" />
                ) : (
                  <Layers className="w-4 h-4 text-sky-500" />
                )}
              </div>
              <div>
                <h4 className="text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-white">
                  {productView === 'valor'
                    ? 'Perda Financeira por Produto (R$)'
                    : 'Volume Físico Perdido por Produto (hL)'}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Ranking completo dos {analytics.chartDataByProduct.length} SKUs ordenados do maior impacto para o menor
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#0d1218] p-1 rounded-lg border border-slate-200 dark:border-slate-800 self-start sm:self-auto shrink-0">
              <button
                type="button"
                onClick={() => setProductView('valor')}
                className={`px-3 py-1 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  productView === 'valor'
                    ? 'bg-rose-600 text-white'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Por Reais (R$)
              </button>
              <button
                type="button"
                onClick={() => setProductView('hectolitros')}
                className={`px-3 py-1 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  productView === 'hectolitros'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Por Hectolitros (hL)
              </button>
            </div>
          </div>

          <div className="px-4 sm:px-6 py-4 w-full" style={{ height: `${productChartHeight}px` }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={analytics.chartDataByProduct}
                layout="vertical"
                margin={{ top: 8, right: 92, left: 10, bottom: 8 }}
              >
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#334155" strokeOpacity={0.25} />
                <XAxis
                  type="number"
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: number) =>
                    productView === 'valor' ? `R$ ${v}` : `${Number(v).toFixed(2)} hL`
                  }
                  tick={{ fontSize: 11, fill: '#94a3b8', fontWeight: 600 }}
                />
                <YAxis
                  dataKey="name"
                  type="category"
                  width={235}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: '#cbd5e1', fontWeight: 600 }}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const item = payload[0]?.payload;
                    if (!item) return null;
                    return (
                      <div className="bg-[#0f172a] border border-slate-700 rounded-lg px-4 py-3 shadow-xl text-xs text-slate-100 max-w-xs">
                        <div className="font-mono text-[11px] text-rose-400 font-bold">
                          SKU {item.codigo}
                        </div>
                        <div className="font-bold text-white mt-0.5 mb-2 leading-snug">
                          {item.fullName}
                        </div>
                        <div className="space-y-1 font-mono tabular-nums border-t border-slate-800 pt-2">
                          <div className="flex justify-between gap-4">
                            <span className="text-slate-400 font-sans">Perda (R$):</span>
                            <span className="font-bold text-rose-400">{formatCurrencyBR(item.valor)}</span>
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-slate-400 font-sans">Volume (hL):</span>
                            <span className="font-bold text-sky-400">{formatHl(item.hectolitros)}</span>
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-slate-400 font-sans">Unidades:</span>
                            <span className="font-bold text-slate-200">{item.unidades.toLocaleString('pt-BR')} un</span>
                          </div>
                        </div>
                      </div>
                    );
                  }}
                />
                <Bar
                  dataKey={productView === 'valor' ? 'valor' : 'hectolitros'}
                  fill={productView === 'valor' ? '#e11d48' : '#0ea5e9'}
                  radius={[0, 5, 5, 0]}
                  barSize={20}
                >
                  <LabelList
                    dataKey={productView === 'valor' ? 'valor' : 'hectolitros'}
                    position="right"
                    formatter={(val: any) =>
                      productView === 'valor'
                        ? `R$ ${Number(val || 0).toLocaleString('pt-BR', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2
                          })}`
                        : `${Number(val || 0).toFixed(4)} hL`
                    }
                    style={{
                      fill: productView === 'valor' ? '#fb7185' : '#38bdf8',
                      fontSize: 11,
                      fontWeight: 700,
                      fontFamily: 'monospace'
                    }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* EXECUÇÃO DE DESPEJO */}
        <section className="xl:col-span-4 bg-white dark:bg-[#11151c] rounded-xl border border-slate-200 dark:border-slate-800 flex flex-col justify-between overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 shrink-0 mt-0.5">
                <CheckCircle2 className="w-4 h-4" />
              </div>
              <div>
                <h4 className="text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-white">
                  Aderência ao Despejo
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Descartado vs Pendente na baia
                </p>
              </div>
            </div>
            <span className="font-mono tabular-nums text-sm font-extrabold text-emerald-600 dark:text-emerald-400">
              {analytics.taxaDespejoPct}%
            </span>
          </div>

          <div className="px-4 pt-3 pb-1 h-[240px] w-full flex items-center justify-center relative">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={analytics.statusPieData}
                  cx="50%"
                  cy="50%"
                  innerRadius={58}
                  outerRadius={84}
                  paddingAngle={analytics.statusPieData.length > 1 ? 4 : 0}
                  dataKey="value"
                  stroke="none"
                >
                  {analytics.statusPieData.map((entry, index) => (
                    <Cell key={`status-cell-${index}`} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(value: any, name: any, item: any) => [
                    `${Number(value).toLocaleString('pt-BR')} un (${Number(item?.payload?.hl || 0).toFixed(4)} hL · ${formatCurrencyBR(Number(item?.payload?.valor || 0))})`,
                    name
                  ]}
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: '8px',
                    color: '#fff',
                    fontSize: '12px'
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span className="font-mono tabular-nums text-xl font-extrabold text-slate-900 dark:text-white">
                {analytics.totalUnidades.toLocaleString('pt-BR')}
              </span>
              <span className="text-[11px] uppercase tracking-wider font-bold text-slate-500 dark:text-slate-400">
                unidades
              </span>
            </div>
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800 text-xs">
            <div className="px-6 py-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-[#16a34a]" />
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Despejado ({analytics.itensDespejadosCount})
                </span>
              </div>
              <div className="text-right font-mono tabular-nums">
                <span className="font-bold text-emerald-600 dark:text-emerald-400 block">
                  {formatCurrencyBR(analytics.valorDespejado)}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {analytics.unDespejadas.toLocaleString('pt-BR')} un · {analytics.hlDespejados.toFixed(4)} hL
                </span>
              </div>
            </div>

            <div className="px-6 py-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-[#dc2626]" />
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Pendente ({analytics.itensPendentesCount})
                </span>
              </div>
              <div className="text-right font-mono tabular-nums">
                <span className="font-bold text-rose-600 dark:text-rose-400 block">
                  {formatCurrencyBR(analytics.valorPendente)}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {analytics.unPendentes.toLocaleString('pt-BR')} un · {analytics.hlPendentes.toFixed(4)} hL
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};

import { ValidadeRow } from '../types';
import { AuditoriaGiroItem, associarColaboradorOficial } from './fefoAderenciaHistorico';
import { FefoBreakItem } from './fefoHistoricoQuebrasManager';
import { calcularQuebrasFefoEstoqueXEstoque, calcularQuebrasFefoEstoqueXPicking } from './matrizBlocos';
import { PRODUCT_MASTER_DATA } from '../data/productMasterData';

function getUnitValueForSku(codigo: string | number): number {
  const numCod = Number(String(codigo || '').replace(/\D/g, ''));
  if (!numCod) return 35;
  const found = PRODUCT_MASTER_DATA.find(p => p.cod === numCod);
  return found?.valor || 35;
}

function formatDateBrSafe(dateStr?: string): string {
  if (!dateStr) return '';
  const clean = String(dateStr).trim();
  const brMatch = clean.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (brMatch) {
    const d = brMatch[1].padStart(2, '0');
    const m = brMatch[2].padStart(2, '0');
    const y = brMatch[3].length === 2 ? `20${brMatch[3]}` : brMatch[3];
    return `${d}/${m}/${y}`;
  }
  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    if (clean.includes('T') || clean.includes(':')) {
      const dt = new Date(clean);
      if (!isNaN(dt.getTime())) {
        try {
          const spStr = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Sao_Paulo',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
          }).format(dt);
          const p = spStr.split('-');
          return `${p[2]}/${p[1]}/${p[0]}`;
        } catch (_) {}
      }
    }
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }
  return clean;
}

function extractColetaDateInfo(row: any): { isoDate: string; displayDate: string; semanaNumero: number } {
  const raw = String(
    row?.dataColeta ||
    row?.dataRegistro ||
    row?.dataContagem ||
    row?.cadastradoEm ||
    row?.criadoEm ||
    row?._atualizadoEm ||
    ''
  ).trim();
  const displayDate = formatDateBrSafe(raw);
  const brMatch = displayDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (brMatch) {
    const day = Number(brMatch[1]) || 1;
    return {
      isoDate: `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`,
      displayDate,
      semanaNumero: Math.min(4, Math.max(1, Math.ceil(day / 7)))
    };
  }
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = String(now.getFullYear());
  return {
    isoDate: `${yyyy}-${mm}-${dd}`,
    displayDate: `${dd}/${mm}/${yyyy}`,
    semanaNumero: Math.min(4, Math.max(1, Math.ceil(now.getDate() / 7)))
  };
}

function formatPositionLabel(rawPos?: string, fallback: string = 'Estoque Central'): string {
  const clean = String(rawPos || '').trim();
  if (!clean) return fallback;
  const upper = clean.toUpperCase();
  if (upper.includes('ESTOQUE CENTRAL') || upper.includes('PICKING') || upper.startsWith('RUA ') || upper.startsWith('BLOCO ')) {
    return clean;
  }
  return `Rua ${upper}`;
}

/**
 * Gera auditorias reais de giro FEFO agrupadas por data de coleta em todos os meses do ano.
 * Retorna lista vazia caso não haja validades coletadas (sem dados inventados).
 */
export function gerarQuebrasFefoConsolidadas(validades: ValidadeRow[] = []): AuditoriaGiroItem[] {
  if (!Array.isArray(validades) || validades.length === 0) return [];

  const groupsByIso = new Map<string, { displayDate: string; rows: ValidadeRow[] }>();
  validades.forEach(v => {
    const info = extractColetaDateInfo(v);
    if (!groupsByIso.has(info.isoDate)) {
      groupsByIso.set(info.isoDate, { displayDate: info.displayDate, rows: [] });
    }
    groupsByIso.get(info.isoDate)!.rows.push(v);
  });

  const result: AuditoriaGiroItem[] = [];
  const sortedDates = Array.from(groupsByIso.entries()).sort((a, b) => b[0].localeCompare(a[0]));

  sortedDates.forEach(([isoDate, group]) => {
    const estXEst = calcularQuebrasFefoEstoqueXEstoque(group.rows);
    const estXPik = calcularQuebrasFefoEstoqueXPicking(group.rows);
    const monthKey = isoDate.slice(5, 7);
    const yearNum = Number(isoDate.slice(0, 4)) || 2026;

    estXEst.forEach((q, idx) => {
      const valAntigaBR = formatDateBrSafe(q.validadeRuaDistante);
      const valNovaBR = formatDateBrSafe(q.validadeRuaProxima);
      const colab = associarColaboradorOficial(q.responsavel || 'Operação de Empilhadeiras');
      result.push({
        id: `aud-est-${isoDate}-${q.codigo}-${q.ruaDistante}-${q.ruaProxima}-${idx}`,
        data: group.displayDate,
        dataColeta: group.displayDate,
        mesKey: monthKey,
        ano: yearNum,
        turno: 'Turno 1',
        codigoSku: String(q.codigo || ''),
        descricaoSku: q.descricao || '',
        tipoQuebra: 'Estoque x Estoque',
        localizacaoOrigem: formatPositionLabel(q.ruaDistante),
        localizacaoDestino: formatPositionLabel(q.ruaProxima),
        loteExpedido: q.loteDistante || '-',
        validadeExpedida: valAntigaBR,
        validadeMaisDistante: valNovaBR,
        diferencaDias: q.diasInversao,
        quantidadeCaixas: q.caixasRuaDistante,
        houveDesvio: true,
        statusConclusao: 'Pendente',
        concluido: false,
        motivoDesvio: q.mensagem,
        responsavel: q.responsavel || 'Operação de Empilhadeiras',
        colaboradorOficial: colab
      });
    });

    estXPik.forEach((q, idx) => {
      const valEstoqueBR = formatDateBrSafe(q.validadeEstoque);
      const valPickingBR = formatDateBrSafe(q.validadePicking);
      const colab = associarColaboradorOficial(q.responsavel || 'Operação de Empilhadeiras');
      result.push({
        id: `aud-pik-${isoDate}-${q.codigo}-${q.ruaEstoque}-${idx}`,
        data: group.displayDate,
        dataColeta: group.displayDate,
        mesKey: monthKey,
        ano: yearNum,
        turno: 'Turno 1',
        codigoSku: String(q.codigo || ''),
        descricaoSku: q.descricao || '',
        tipoQuebra: 'Estoque x Picking',
        localizacaoOrigem: formatPositionLabel(q.ruaEstoque, 'Estoque Central'),
        localizacaoDestino: 'Área de Picking',
        loteExpedido: q.loteEstoque || '-',
        validadeExpedida: valEstoqueBR,
        validadeMaisDistante: valPickingBR,
        diferencaDias: q.diasInversao,
        quantidadeCaixas: q.caixasEstoque,
        houveDesvio: true,
        statusConclusao: 'Pendente',
        concluido: false,
        motivoDesvio: q.mensagem,
        responsavel: q.responsavel || 'Operação de Empilhadeiras',
        colaboradorOficial: colab
      });
    });
  });

  return result;
}

/**
 * Gera histórico real de quebras de FEFO por data de coleta em todos os meses do ano.
 * Evita comparações cruzadas entre meses distintos e preserva IDs determinísticos para manter tratativas.
 */
export function gerarFefoBreakHistoryConsolidado(validades: ValidadeRow[] = []): FefoBreakItem[] {
  if (!Array.isArray(validades) || validades.length === 0) return [];

  const groupsByIso = new Map<string, { displayDate: string; semanaNumero: number; rows: ValidadeRow[] }>();
  validades.forEach(v => {
    const info = extractColetaDateInfo(v);
    if (!groupsByIso.has(info.isoDate)) {
      groupsByIso.set(info.isoDate, {
        displayDate: info.displayDate,
        semanaNumero: info.semanaNumero,
        rows: []
      });
    }
    groupsByIso.get(info.isoDate)!.rows.push(v);
  });

  const items: FefoBreakItem[] = [];
  const seenIds = new Set<string>();
  const sortedDates = Array.from(groupsByIso.entries()).sort((a, b) => b[0].localeCompare(a[0]));

  sortedDates.forEach(([isoDate, group]) => {
    const estXEst = calcularQuebrasFefoEstoqueXEstoque(group.rows);
    const estXPik = calcularQuebrasFefoEstoqueXPicking(group.rows);

    estXEst.forEach((q) => {
      const valAntigaBR = formatDateBrSafe(q.validadeRuaDistante);
      const valNovaBR = formatDateBrSafe(q.validadeRuaProxima);
      const caixasVelho = Number(q.caixasRuaDistante || 0);
      const caixasNovo = Number(q.caixasRuaProxima || 0);
      const unitVal = getUnitValueForSku(q.codigo);
      const baseId = `fefo-real-est-${isoDate}-${q.codigo}-${q.ruaDistante}-${q.ruaProxima}-${valAntigaBR.replace(/\//g, '')}`;
      let uniqueId = baseId;
      let suffix = 1;
      while (seenIds.has(uniqueId)) {
        uniqueId = `${baseId}_${suffix++}`;
      }
      seenIds.add(uniqueId);

      items.push({
        id: uniqueId,
        tipo: 'ESTOQUE_X_ESTOQUE',
        dataIdentificacao: group.displayDate,
        semanaNumero: group.semanaNumero,
        codigo: String(q.codigo || ''),
        descricao: q.descricao || `Produto ${q.codigo}`,
        posicaoOrigem: formatPositionLabel(q.ruaDistante),
        posicaoDestino: formatPositionLabel(q.ruaProxima),
        loteMaisVelho: q.loteDistante || '—',
        loteMaisNovo: q.loteProximo || '—',
        validadeMaisVelho: valAntigaBR,
        validadeMaisNovo: valNovaBR,
        diasInversao: q.diasInversao,
        quantidadeCaixas: caixasVelho,
        caixasMaisVelho: caixasVelho,
        caixasMaisNovo: caixasNovo,
        valorRiscoRS: Number((caixasVelho * unitVal).toFixed(2)),
        status: 'pendente',
        responsavel: q.responsavel || 'Operação de Empilhadeiras',
        delegadoPor: 'Auditoria FEFO',
        dataDelegacao: group.displayDate,
        acaoOperacional: q.sugestaoAcao,
        atualizadoEm: `${isoDate}T12:00:00.000Z`
      });
    });

    estXPik.forEach((q) => {
      const valEstoqueBR = formatDateBrSafe(q.validadeEstoque);
      const valPickingBR = formatDateBrSafe(q.validadePicking);
      const caixasVelho = Number(q.caixasEstoque || 0);
      const caixasNovo = Number(q.caixasPicking || 0);
      const unitVal = getUnitValueForSku(q.codigo);
      const baseId = `fefo-real-pik-${isoDate}-${q.codigo}-${q.ruaEstoque.replace(/\s+/g, '_')}-${valEstoqueBR.replace(/\//g, '')}`;
      let uniqueId = baseId;
      let suffix = 1;
      while (seenIds.has(uniqueId)) {
        uniqueId = `${baseId}_${suffix++}`;
      }
      seenIds.add(uniqueId);

      items.push({
        id: uniqueId,
        tipo: 'ESTOQUE_X_PICKING',
        dataIdentificacao: group.displayDate,
        semanaNumero: group.semanaNumero,
        codigo: String(q.codigo || ''),
        descricao: q.descricao || `Produto ${q.codigo}`,
        posicaoOrigem: formatPositionLabel(q.ruaEstoque, 'Estoque Central'),
        posicaoDestino: 'Área de Picking',
        loteMaisVelho: q.loteEstoque || '—',
        loteMaisNovo: q.lotePicking || '—',
        validadeMaisVelho: valEstoqueBR,
        validadeMaisNovo: valPickingBR,
        diasInversao: q.diasInversao,
        quantidadeCaixas: caixasVelho,
        caixasMaisVelho: caixasVelho,
        caixasMaisNovo: caixasNovo,
        valorRiscoRS: Number((caixasVelho * unitVal).toFixed(2)),
        status: 'pendente',
        responsavel: q.responsavel || 'Operação de Empilhadeiras',
        delegadoPor: 'Auditoria FEFO',
        dataDelegacao: group.displayDate,
        acaoOperacional: q.sugestaoAcao,
        atualizadoEm: `${isoDate}T12:00:00.000Z`
      });
    });
  });

  return items;
}


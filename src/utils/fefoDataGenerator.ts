import { ValidadeRow } from '../types';
import { AuditoriaGiroItem } from './fefoAderenciaHistorico';
import { FefoBreakItem } from './fefoHistoricoQuebrasManager';
import { calcularQuebrasFefoEstoqueXEstoque, calcularQuebrasFefoEstoqueXPicking } from './matrizBlocos';

/**
 * Gera auditorias reais de giro FEFO exclusivamente a partir de registros reais de validades.
 * Retorna lista vazia caso não haja validades coletadas (sem dados inventados).
 */
export function gerarQuebrasFefoConsolidadas(validades: ValidadeRow[] = []): AuditoriaGiroItem[] {
  if (!Array.isArray(validades) || validades.length === 0) return [];

  const estXEst = calcularQuebrasFefoEstoqueXEstoque(validades);
  const estXPik = calcularQuebrasFefoEstoqueXPicking(validades);
  const result: AuditoriaGiroItem[] = [];

  estXEst.forEach((q: any, idx: number) => {
    result.push({
      id: `aud-est-${q.codigo || idx}-${q.validade || idx}`,
      data: q.dataColeta || new Date().toLocaleDateString('pt-BR'),
      turno: 'Turno 1',
      codigoSku: String(q.codigo || ''),
      descricaoSku: q.descricao || '',
      tipoQuebra: 'Estoque x Estoque',
      localizacaoOrigem: q.localizacao || q.bloco || 'Estoque',
      localizacaoDestino: q.blocoDestino || 'Frente de Saída',
      loteExpedido: q.lote || '-',
      validadeExpedida: q.validade || '',
      validadeMaisDistante: q.validadeComparada || q.validade || '',
      diferencaDias: Number(q.diferencaDias || q.gap || 0),
      quantidadeCaixas: Number(q.quantidadeCaixas || q.quantidade || 0),
      houveDesvio: true,
      statusConclusao: 'Pendente',
      concluido: false,
      motivoDesvio: q.motivo || 'Quebra FEFO detectada na coleta de validade.',
      responsavel: q.responsavel || 'Operação de Empilhadeiras',
      colaboradorOficial: {
        nomeOficial: q.responsavel || 'OPERAÇÃO ARMAZÉM',
        matricula: '-',
        cargo: 'OPERADOR DE EMPILHADEIRA',
        apelido: q.responsavel || 'Operação'
      }
    });
  });

  estXPik.forEach((q: any, idx: number) => {
    result.push({
      id: `aud-pik-${q.codigo || idx}-${q.validade || idx}`,
      data: q.dataColeta || new Date().toLocaleDateString('pt-BR'),
      turno: 'Turno 1',
      codigoSku: String(q.codigo || ''),
      descricaoSku: q.descricao || '',
      tipoQuebra: 'Estoque x Picking',
      localizacaoOrigem: q.blocoEstoque || q.localizacao || 'Estoque',
      localizacaoDestino: q.localizacaoPicking || 'Área Picking',
      loteExpedido: q.lote || '-',
      validadeExpedida: q.validadeEstoque || q.validade || '',
      validadeMaisDistante: q.validadePicking || q.validade || '',
      diferencaDias: Number(q.diferencaDias || q.gap || 0),
      quantidadeCaixas: Number(q.quantidadeCaixas || q.quantidade || 0),
      houveDesvio: true,
      statusConclusao: 'Pendente',
      concluido: false,
      motivoDesvio: q.motivo || 'Quebra FEFO Estoque x Picking detectada.',
      responsavel: q.responsavel || 'Operação de Empilhadeiras',
      colaboradorOficial: {
        nomeOficial: q.responsavel || 'OPERAÇÃO ARMAZÉM',
        matricula: '-',
        cargo: 'OPERADOR DE EMPILHADEIRA',
        apelido: q.responsavel || 'Operação'
      }
    });
  });

  return result;
}

/**
 * Gera histórico real de quebras de FEFO exclusivamente a partir de validades coletadas.
 * Retorna [] quando não há validades reais.
 */
export function gerarFefoBreakHistoryConsolidado(validades: ValidadeRow[] = []): FefoBreakItem[] {
  if (!Array.isArray(validades) || validades.length === 0) return [];
  const estXEst = calcularQuebrasFefoEstoqueXEstoque(validades);
  const estXPik = calcularQuebrasFefoEstoqueXPicking(validades);
  const items: FefoBreakItem[] = [];
  const todayBR = new Date().toLocaleDateString('pt-BR');

  estXEst.forEach((q: any, idx: number) => {
    const caixas = Number(q.quantidadeCaixas || q.quantidade || 0);
    items.push({
      id: `fefo-real-est-${q.codigo || idx}-${q.validade || idx}`,
      tipo: 'ESTOQUE_X_ESTOQUE',
      dataIdentificacao: q.dataColeta || todayBR,
      semanaNumero: 1,
      codigo: String(q.codigo || ''),
      descricao: q.descricao || '',
      posicaoOrigem: q.localizacao || q.bloco || 'Estoque',
      posicaoDestino: q.blocoDestino || 'Frente de Saída',
      loteMaisVelho: q.lote || '-',
      loteMaisNovo: q.loteComparado || '-',
      validadeMaisVelho: q.validade || '',
      validadeMaisNovo: q.validadeComparada || q.validade || '',
      diasInversao: Number(q.diferencaDias || q.gap || 0),
      quantidadeCaixas: caixas,
      caixasMaisVelho: caixas,
      caixasMaisNovo: 0,
      valorRiscoRS: Number((caixas * 38.5).toFixed(2)),
      status: 'pendente',
      responsavel: q.responsavel || 'Operação de Empilhadeiras',
      acaoOperacional: `Realocar lote com validade ${q.validade || '-'} para frente de giro.`,
      atualizadoEm: new Date().toISOString()
    });
  });

  estXPik.forEach((q: any, idx: number) => {
    const caixas = Number(q.quantidadeCaixas || q.quantidade || 0);
    items.push({
      id: `fefo-real-pik-${q.codigo || idx}-${q.validade || idx}`,
      tipo: 'ESTOQUE_X_PICKING',
      dataIdentificacao: q.dataColeta || todayBR,
      semanaNumero: 1,
      codigo: String(q.codigo || ''),
      descricao: q.descricao || '',
      posicaoOrigem: q.blocoEstoque || q.localizacao || 'Estoque',
      posicaoDestino: q.localizacaoPicking || 'Picking',
      loteMaisVelho: q.lote || '-',
      loteMaisNovo: q.lotePicking || '-',
      validadeMaisVelho: q.validadeEstoque || q.validade || '',
      validadeMaisNovo: q.validadePicking || q.validade || '',
      diasInversao: Number(q.diferencaDias || q.gap || 0),
      quantidadeCaixas: caixas,
      caixasMaisVelho: caixas,
      caixasMaisNovo: 0,
      valorRiscoRS: Number((caixas * 38.5).toFixed(2)),
      status: 'pendente',
      responsavel: q.responsavel || 'Operação de Empilhadeiras',
      acaoOperacional: `Abastecer picking com lote mais próximo (${q.validadeEstoque || q.validade || '-'}).`,
      atualizadoEm: new Date().toISOString()
    });
  });

  return items;
}

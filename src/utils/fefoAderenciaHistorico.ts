// Gerenciador e histórico de Aderência e Realocação ao Giro de FEFO (Somente dados reais gravados)

export interface RegistroAderenciaFefo {
  id: string;
  mesKey: string; // '01'..'12'
  mesNome: string; // 'Janeiro', 'Fevereiro', ...
  ano: number;
  aderenciaPct: number; // Ex: 89
  totalExpedidoCx: number;
  conformeFefoCx: number;
  desviosCx: number;
  totalHectolitros: number;
  motivoPrincipalDesvio?: string;
  responsavelAuditoria?: string;
  dataFechamento?: string;
  status: 'Conforme' | 'Atenção' | 'Crítico';
}

export interface ColaboradorInfoGiro {
  nomeOficial: string;
  matricula: string;
  cargo: string;
  apelido: string;
  turno?: string;
}

export interface AuditoriaGiroItem {
  id: string;
  data: string; // Data da quebra / registro
  dataColeta?: string; // Data da Coleta de Validade (Sempre Sexta-feira)
  dataLimiteRealocacao?: string; // Prazo limite da realocação (Até a Quinta-feira da próxima semana)
  dataHoraSolicitacao?: string; // ex: 26/08/2026 07:30
  dataConclusao?: string; // ex: 26/08/2026 07:38
  mesKey?: string; // '01'..'12'
  mesNome?: string; // 'Janeiro', 'Fevereiro', ...
  ano?: number; // 2026
  turno: 'Turno 1' | 'Turno 2' | 'Turno 3';
  codigoSku: string;
  descricaoSku: string;
  
  // Detalhamento do Giro de Realocação FEFO
  tipoQuebra: 'Estoque x Estoque' | 'Estoque x Picking';
  localizacaoOrigem: string; // onde o lote com quebra estava (ex: Rua A3, Bloco B2)
  localizacaoDestino: string; // para onde precisou girar (ex: Área Picking, Rua A1)
  
  // Validades Comparadas (Mais Próxima vs Mais Distante)
  loteExpedido: string; // lote girado / mais proximo
  validadeExpedida: string; // validade mais proxima (ex: 2026-09-15)
  loteMaisVelhoIgnorado?: string; // alias para compatibilidade
  validadeMaisVelhaIgnorada?: string;
  loteMaisDistante?: string; // lote comparado mais novo
  validadeMaisDistante?: string; // validade mais distante (ex: 2026-10-20)
  diferencaDias?: number; // dias de inversão
  
  quantidadeCaixas: number;
  houveDesvio: boolean; // se false, a quebra foi sanada / regularizada
  statusConclusao: 'Concluído' | 'Em Andamento' | 'Pendente';
  concluido: boolean;
  motivoDesvio?: string;
  
  // Colaborador / Empilhador Executor Oficial
  responsavel: string; // Label amigável (ex: Ronildo (Operador de Empilhadeira 2 - Bloco A))
  colaboradorOficial: ColaboradorInfoGiro;

  // Delegação e Tratativa
  delegadoPor?: string; // ex: Gilson Rosa (Conferente / Auditor)
  dataDelegacao?: string; // ex: 21/08/2026 14:30
  realizadoPor?: string; // ex: José Ronildo da Silva (Ronildo)
  tratativaDetalhada?: string; // Descrição detalhada da tratativa logística
}

/**
 * Mapeamento e associação inteligente de nomes informados para o cadastro oficial de colaboradores
 */
export function associarColaboradorOficial(nomeRaw: string): ColaboradorInfoGiro {
  const norm = (nomeRaw || '').toUpperCase().trim();
  
  if (norm.includes('RONILDO') || norm.includes('ROMILDO') || norm.includes('JOSE RONILDO') || norm.includes('JOSÉ RONILDO')) {
    return {
      nomeOficial: 'JOSE RONILDO DA SILVA',
      matricula: 'G1093',
      cargo: 'OPERADOR DE EMPILHADEIRA',
      apelido: 'Ronildo',
      turno: 'TARDE'
    };
  }
  
  if (norm.includes('MARIVALDO') || norm.includes('ARTUR ALVES') || norm.includes('MARIVALDO ARTUR')) {
    return {
      nomeOficial: 'MARIVALDO ARTUR ALVES',
      matricula: 'G1071',
      cargo: 'OPERADOR DE EMPILHADEIRA',
      apelido: 'Marivaldo',
      turno: 'MANHÃ'
    };
  }

  if (norm.includes('PAULO') || norm.includes('PEREIRA') || norm.includes('PAULO PEREIRA')) {
    return {
      nomeOficial: 'PAULO PEREIRA DA SILVA',
      matricula: 'G1013',
      cargo: 'OPERADOR DE EMPILHADEIRA',
      apelido: 'Paulo Pereira',
      turno: 'NOITE'
    };
  }

  return {
    nomeOficial: nomeRaw || 'COLABORADOR REGISTRADO',
    matricula: 'G0000',
    cargo: 'OPERADOR DE EMPILHADEIRA',
    apelido: nomeRaw || 'Operador',
    turno: 'GERAL'
  };
}

export const DEFAULT_HISTORICO_ADERENCIA: RegistroAderenciaFefo[] = [];

export const DEFAULT_AUDITORIA_GIRO_ITEMS: AuditoriaGiroItem[] = [];

export function getStoredAderenciaHistorico(companyId: string): RegistroAderenciaFefo[] {
  const key = `fefo_aderencia_historico_${companyId}`;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (e) {
    console.error('Erro ao ler histórico de aderência:', e);
  }
  return [];
}

export function saveAderenciaHistorico(companyId: string, list: RegistroAderenciaFefo[]): void {
  const key = `fefo_aderencia_historico_${companyId}`;
  try {
    localStorage.setItem(key, JSON.stringify(list));
    window.dispatchEvent(new Event('fefo_aderencia_updated'));
  } catch (e) {
    console.error('Erro ao salvar histórico de aderência:', e);
  }
}

export function getStoredAuditoriaGiro(companyId: string): AuditoriaGiroItem[] {
  const key = `fefo_auditoria_giro_${companyId}_v3`;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((a: any) => !String(a?.id || '').startsWith('aud-0'));
      }
    }
  } catch (e) {
    console.error('Erro ao ler auditorias de giro:', e);
  }
  return [];
}

export function saveAuditoriaGiro(companyId: string, list: AuditoriaGiroItem[]): void {
  const key = `fefo_auditoria_giro_${companyId}_v3`;
  try {
    localStorage.setItem(key, JSON.stringify(list));
    window.dispatchEvent(new Event('fefo_auditoria_updated'));
  } catch (e) {
    console.error('Erro ao salvar auditorias de giro:', e);
  }
}

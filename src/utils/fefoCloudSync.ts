import { 
  ValidadesRepository, 
  ValidadesConfigRepository, 
  ValidadesHistoricoRepository, 
  FefoCloudAdjustmentsRepository 
} from '../db/repositories';
import { ValidadeRow } from '../types';
import { formatDateToBR, getValidadeQty, matchValidade } from './fefoDefaultData';
import { 
  DashboardValidadeAdjustment, 
  getAdjustmentKey, 
  getDashboardAdjustments, 
  saveDashboardAdjustment,
  removeDashboardAdjustment 
} from './fefoDashboardAdjustments';
import {
  saveSelectedValidadesKeys,
  getSelectedValidadesKeys,
  getSelectedValidadesUpdatedAt,
  hasSelectionInitialized
} from './fefoSelectionManager';
import { pushWifiChannelUpsert } from './realtimeWifiClient';
import { normalizeRrEmpresaId } from './rrSyncService';
import { getValidadeDateInfo, getValidadeUniqueId } from '../components/ValidadesRecolhidasModal';
import { syncValidadesListToMonthlyColetas, getSemanaDoMesFromDate, getMesKeyFromDate } from './stockAgeMonthlyManager';

export interface ValidadeHistoricoExclusao {
  id: string;
  codigo: string;
  descricao: string;
  validade: string;
  quantidade: number;
  lote?: string;
  localizacao?: string;
  bloco?: string;
  excluidoPor: string;
  excluidoEm: string;
  rawDoc?: any;
  destino?: 'PNC' | 'VENDIDO' | 'DESCARTE';
  motivo?: string;
}

export function applyRemoteSelectionIfNewer(
  companyId: string,
  data: any,
  onUpdate: (keys: Set<string>, updatedBy?: string) => void
): boolean {
  if (!data || !Array.isArray(data.selectedKeys)) return false;
  const cid = normalizeRrEmpresaId(companyId || 'demo');
  const remoteTs =
    Number(data.updatedAtMs) ||
    (data.updatedAt ? new Date(data.updatedAt).getTime() : 0) ||
    0;
  const localTs = Math.max(
    getSelectedValidadesUpdatedAt(companyId),
    getSelectedValidadesUpdatedAt(cid)
  );
  const alreadyInitialized = hasSelectionInitialized(companyId) || hasSelectionInitialized(cid);

  // Nunca deixa snapshot antigo ou sem timestamp mais novo reverter a seleção ativa
  if (localTs > 0 && (!remoteTs || remoteTs <= localTs)) {
    return false;
  }
  if (alreadyInitialized && !remoteTs) {
    return false;
  }
  if (data.selectedKeys.length === 0 && !data.explicitEmpty) {
    return false;
  }

  const next = new Set<string>(data.selectedKeys);
  saveSelectedValidadesKeys(next, cid, remoteTs > 0 ? remoteTs : undefined);
  onUpdate(next, data.updatedBy);
  return true;
}

/**
 * Salva a seleção de validades localmente, no servidor Wi-Fi/API e no Firestore
 * com timestamp monotônico para que nenhuma réplica antiga reverta a seleção.
 */
export async function saveSharedValidadesSelection(
  companyId: string = 'demo',
  keys: Set<string>,
  updatedBy: string = 'Colaborador'
): Promise<void> {
  const cid = normalizeRrEmpresaId(companyId || 'demo');
  const keysArray = Array.from(keys);
  // 1. Salva localmente primeiro com timestamp estritamente crescente (e espelho em memória)
  const nowMs = saveSelectedValidadesKeys(keys, cid);
  const nowIso = new Date(nowMs).toISOString();
  const docId = `shared_selection_${cid}`;
  const payload = {
    id: docId,
    _docId: docId,
    empresaId: cid,
    selectedKeys: keysArray,
    count: keysArray.length,
    explicitEmpty: keysArray.length === 0,
    updatedBy,
    updatedAt: nowIso,
    updatedAtMs: nowMs,
    _atualizadoEm: nowIso
  };

  // 2. Persiste no servidor Wi-Fi/HTTP (funciona mesmo sem cota do Firestore)
  pushWifiChannelUpsert('validades_config', [payload], cid).catch(() => {});
  if (typeof fetch === 'function') {
    fetch('/api/validades/selection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ empresaId: cid, ...payload }),
      keepalive: true
    }).catch(() => {});
  }

  // 3. Persiste no Firestore para colaboradores remotos
  try {
    await ValidadesConfigRepository.upsert(docId, payload, cid);
  } catch (err) {
    console.warn('[saveSharedValidadesSelection] Erro ao sincronizar seleção no Firestore:', err);
  }
}

/**
 * Subscreve às alterações da seleção de validades no servidor Wi-Fi e Firestore em tempo real.
 * Ignora snapshots antigos/em cache caso a seleção local seja mais recente ou igual.
 */
export function subscribeSharedValidadesSelection(
  companyId: string = 'demo',
  onUpdate: (keys: Set<string>, updatedBy?: string) => void
): () => void {
  const cid = normalizeRrEmpresaId(companyId || 'demo');
  const docId = `shared_selection_${cid}`;

  // Hidrata seleção mais recente do servidor local/Wi-Fi ao abrir
  if (typeof fetch === 'function') {
    fetch(`/api/validades/selection?empresaId=${encodeURIComponent(cid)}`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(res => {
        if (res?.selection) {
          applyRemoteSelectionIfNewer(cid, res.selection, onUpdate);
        }
      })
      .catch(() => {});
  }

  const handleWifiConfigEvent = () => {
    try {
      const raw =
        localStorage.getItem(`hybrid_col:${cid}:validades_config`) ||
        localStorage.getItem(`hybrid_col:demo:validades_config`);
      if (!raw) return;
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        const match = list.find((x: any) => String(x?.id || x?._docId) === docId) || list[0];
        if (match) applyRemoteSelectionIfNewer(cid, match, onUpdate);
      }
    } catch (_) {}
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('validades_config_updated', handleWifiConfigEvent);
  }

  const unsubFirestore = ValidadesConfigRepository.subscribeDoc(
    docId,
    (data: any) => {
      applyRemoteSelectionIfNewer(cid, data, onUpdate);
    },
    (err: any) => {
      console.warn('[subscribeSharedValidadesSelection] Erro no listener Firestore:', err);
    }
  );

  return () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('validades_config_updated', handleWifiConfigEvent);
    }
    if (typeof unsubFirestore === 'function') unsubFirestore();
  };
}

/**
 * Salva alteração de quantidade, validade e data de coleta DEFINITIVAMENTE no Firestore, Wi-Fi e localmente,
 * propagando imediatamente para todos os colaboradores conectados via link.
 */
export async function saveDefinitiveCloudValidade(
  companyId: string = 'demo',
  adjustment: {
    codigo: string | number;
    validadeOriginal: string;
    novaValidade?: string;
    quantidade: number;
    localizacao?: string;
    bloco?: string;
    descricao?: string;
    dataColeta?: string;
    novaDataColeta?: string;
    originalQty?: number;
    userNome?: string;
    rawDoc?: any;
  }
): Promise<void> {
  const cod = String(adjustment.codigo).replace(/^0+/, '').trim();
  const valOrig = formatDateToBR(adjustment.validadeOriginal);
  const finalVal = adjustment.novaValidade ? formatDateToBR(adjustment.novaValidade) : valOrig;
  const finalQty = Number(adjustment.quantidade) >= 0 ? Number(adjustment.quantidade) : 0;
  const key = getAdjustmentKey(cod, valOrig);

  const raw = adjustment.rawDoc || {};
  const explicitNewColeta = adjustment.novaDataColeta ? formatDateToBR(adjustment.novaDataColeta) : '';
  const preservedDataColeta =
    explicitNewColeta ||
    adjustment.dataColeta ||
    raw.dataColeta ||
    raw.dataRegistro ||
    raw.dataContagem ||
    raw.cadastradoEm ||
    '';
  const preservedDescricao = adjustment.descricao || raw.descricao || `Produto ${cod}`;

  const adjPayload: DashboardValidadeAdjustment = {
    codigo: cod,
    validadeOriginal: valOrig,
    novaValidade: finalVal,
    quantidade: finalQty,
    localizacao: adjustment.localizacao || raw.localizacao || 'central',
    bloco: adjustment.bloco !== undefined ? adjustment.bloco : (raw.bloco || ''),
    descricao: preservedDescricao,
    ...(preservedDataColeta ? { dataColeta: preservedDataColeta } : {}),
    ...(explicitNewColeta ? { novaDataColeta: explicitNewColeta } : {}),
    isExcluded: false,
    ajustadoEm: new Date().toISOString(),
    ajustadoPor: adjustment.userNome || 'Colaborador',
    originalQty: adjustment.originalQty
  };

  // 1. Salva localmente imediatamente para reatividade
  saveDashboardAdjustment(companyId, adjPayload);

  // 2. Grava no repositório de ajustes na nuvem (Firestore)
  try {
    await FefoCloudAdjustmentsRepository.upsert(
      key,
      {
        id: key,
        ...adjPayload,
        companyId
      },
      companyId
    );
  } catch (err) {
    console.warn('[saveDefinitiveCloudValidade] Erro ao salvar em FefoCloudAdjustmentsRepository:', err);
  }

  // 3. Atualiza ou cria o documento no ValidadesRepository oficial e canal Wi-Fi/Servidor preservando/atualizando dataColeta
  const docId = raw._docId || raw.id || `val_${cod}_${finalVal.replace(/\//g, '')}`;
  const repoPayload: Record<string, any> = {
    id: String(docId),
    codigo: cod,
    descricao: preservedDescricao,
    quantidade: finalQty,
    caixa: finalQty,
    palhete: 0,
    lastro: 0,
    totalUnities: finalQty,
    totalUnitiesRaw: finalQty,
    validade: finalVal,
    localizacao: adjustment.localizacao || raw.localizacao || 'central',
    bloco: adjustment.bloco !== undefined ? adjustment.bloco : (raw.bloco || ''),
    empresaId: companyId,
    atualizadoEm: new Date().toISOString(),
    _atualizadoEm: new Date().toISOString(),
    atualizadoPor: adjustment.userNome || 'Colaborador'
  };

  if (preservedDataColeta) {
    repoPayload.dataColeta = preservedDataColeta;
    const p = preservedDataColeta.split('/');
    if (p.length === 3) {
      const day = parseInt(p[0], 10) || 1;
      repoPayload.semanaNumero = day <= 7 ? 1 : day <= 14 ? 2 : day <= 21 ? 3 : 4;
      repoPayload.mesReferencia = String(parseInt(p[1], 10) || 1).padStart(2, '0');
    }
  }
  if (!explicitNewColeta) {
    if (raw.dataRegistro) repoPayload.dataRegistro = raw.dataRegistro;
    if (raw.dataContagem) repoPayload.dataContagem = raw.dataContagem;
    if (raw.cadastradoEm) repoPayload.cadastradoEm = raw.cadastradoEm;
  }
  if (repoPayload.semanaNumero === undefined && raw.semanaNumero !== undefined) repoPayload.semanaNumero = raw.semanaNumero;
  if (!repoPayload.mesReferencia && raw.mesReferencia) repoPayload.mesReferencia = raw.mesReferencia;
  if (raw.lote) repoPayload.lote = raw.lote;
  if (raw.criadoEm) repoPayload.criadoEm = raw.criadoEm;

  // Canal Wi-Fi / Servidor sem depender de cota do Firestore
  pushWifiChannelUpsert('validades', [repoPayload], companyId).catch(() => {});

  try {
    await ValidadesRepository.upsert(String(docId), repoPayload, companyId);
  } catch (err) {
    console.warn('[saveDefinitiveCloudValidade] Erro ao atualizar ValidadesRepository:', err);
  }

  // Dispara eventos locais e de janela para reatividade instantânea em todos os componentes
  window.dispatchEvent(new CustomEvent('fefo_definitive_updated', {
    detail: { codigo: cod, validade: finalVal, quantidade: finalQty, dataColeta: preservedDataColeta }
  }));
  window.dispatchEvent(new Event('fefo_adjustments_updated'));
  window.dispatchEvent(new Event('validades_updated'));
  window.dispatchEvent(new Event('app_data_updated'));
  window.dispatchEvent(new Event('local_data_changed'));
}

/**
 * Escuta ajustes de quantidade e validade na nuvem em tempo real (Firestore).
 * Permite que múltiplos colaboradores vejam as alterações feitas por outros instantaneamente.
 */
export function subscribeFefoCloudAdjustments(
  companyId: string = 'demo',
  onUpdate: (adjustments: Record<string, DashboardValidadeAdjustment>) => void
): () => void {
  return FefoCloudAdjustmentsRepository.subscribe(
    companyId,
    (items: any[]) => {
      const map: Record<string, DashboardValidadeAdjustment> = {};
      if (Array.isArray(items)) {
        items.forEach(item => {
          if (item && item.codigo && item.validadeOriginal) {
            const k = getAdjustmentKey(item.codigo, item.validadeOriginal);
            map[k] = {
              codigo: String(item.codigo).replace(/^0+/, '').trim(),
              validadeOriginal: formatDateToBR(item.validadeOriginal),
              novaValidade: item.novaValidade ? formatDateToBR(item.novaValidade) : formatDateToBR(item.validadeOriginal),
              quantidade: Number(item.quantidade) >= 0 ? Number(item.quantidade) : 0,
              localizacao: item.localizacao || 'central',
              bloco: item.bloco || '',
              ...(item.descricao ? { descricao: item.descricao } : {}),
              ...(item.dataColeta ? { dataColeta: item.dataColeta } : {}),
              isExcluded: item.isExcluded === true,
              ajustadoEm: item.ajustadoEm || new Date().toISOString(),
              ajustadoPor: item.ajustadoPor || 'Colaborador',
              originalQty: item.originalQty
            };
          }
        });
      }

      // Sincroniza com localStorage mantendo sempre o registro com timestamp mais recente
      try {
        const local = getDashboardAdjustments(companyId);
        const merged: Record<string, DashboardValidadeAdjustment> = { ...local };
        Object.entries(map).forEach(([k, remoteAdj]) => {
          const localAdj = merged[k];
          if (!localAdj || !localAdj.ajustadoEm || (remoteAdj.ajustadoEm && remoteAdj.ajustadoEm >= localAdj.ajustadoEm)) {
            merged[k] = remoteAdj;
          }
        });
        localStorage.setItem(`fefo_dashboard_adjustments_${companyId}`, JSON.stringify(merged));
      } catch (_) {}

      window.dispatchEvent(new Event('fefo_adjustments_updated'));
      window.dispatchEvent(new Event('validades_updated'));
      window.dispatchEvent(new Event('local_data_changed'));
      onUpdate(map);
    },
    (err: any) => {
      console.warn('[subscribeFefoCloudAdjustments] Erro no listener Firestore:', err);
    }
  );
}

/**
 * Move um item para o Histórico de Exclusões na nuvem (Firestore).
 * O item não é apagado definitivamente e fica disponível no ícone de Histórico para restauração por qualquer colaborador.
 */
export async function sendValidadeToCloudHistory(
  companyId: string = 'demo',
  item: {
    codigo: string | number;
    validade: string;
    descricao?: string;
    quantidade?: number;
    lote?: string;
    localizacao?: string;
    bloco?: string;
    rawDoc?: any;
    userNome?: string;
    destino?: 'PNC' | 'VENDIDO' | 'DESCARTE';
    motivo?: string;
  }
): Promise<void> {
  const cod = String(item.codigo).replace(/^0+/, '').trim();
  const valBR = formatDateToBR(item.validade);
  const docId = `hist_${cod}_${valBR.replace(/\//g, '')}_${Date.now()}`;
  const key = getAdjustmentKey(cod, valBR);

  const historicoEntry: ValidadeHistoricoExclusao = {
    id: docId,
    codigo: cod,
    descricao: item.descricao || `Produto ${cod}`,
    validade: valBR,
    quantidade: item.quantidade !== undefined ? Number(item.quantidade) : 0,
    lote: item.lote || (item.rawDoc as any)?.lote || '',
    localizacao: item.localizacao || item.rawDoc?.localizacao || 'central',
    bloco: item.bloco || item.rawDoc?.bloco || '',
    excluidoPor: item.userNome || 'Colaborador',
    excluidoEm: new Date().toISOString(),
    rawDoc: item.rawDoc || null,
    destino: item.destino || 'DESCARTE',
    motivo: item.motivo || ''
  };

  // 1. Salva no Firestore no histórico compartilhado
  try {
    await ValidadesHistoricoRepository.upsert(docId, historicoEntry, companyId);
  } catch (err) {
    console.warn('[sendValidadeToCloudHistory] Erro ao salvar histórico no Firestore:', err);
  }

  // 2. Marca como excluído nos ajustes na nuvem
  try {
    await FefoCloudAdjustmentsRepository.upsert(
      key,
      {
        id: key,
        codigo: cod,
        validadeOriginal: valBR,
        isExcluded: true,
        quantidade: 0,
        ajustadoEm: new Date().toISOString(),
        ajustadoPor: item.userNome || 'Colaborador'
      },
      companyId
    );
  } catch (err) {
    console.warn('[sendValidadeToCloudHistory] Erro ao marcar ajuste como excluído:', err);
  }

  // 3. Salva ajuste localmente
  saveDashboardAdjustment(companyId, {
    codigo: cod,
    validadeOriginal: valBR,
    isExcluded: true,
    quantidade: 0,
    ajustadoEm: new Date().toISOString(),
    ajustadoPor: item.userNome || 'Colaborador'
  });
}

/**
 * Escuta em tempo real o histórico de exclusões compartilhado no Firestore.
 */
export function subscribeValidadesCloudHistory(
  companyId: string = 'demo',
  onUpdate: (items: ValidadeHistoricoExclusao[]) => void
): () => void {
  return ValidadesHistoricoRepository.subscribe(
    companyId,
    (items: any[]) => {
      const formatted: ValidadeHistoricoExclusao[] = (items || []).map(i => ({
        id: String(i.id || i._docId || Math.random()),
        codigo: String(i.codigo || '').replace(/^0+/, '').trim(),
        descricao: i.descricao || `Produto ${i.codigo}`,
        validade: formatDateToBR(i.validade),
        quantidade: Number(i.quantidade) || 0,
        lote: i.lote || '',
        localizacao: i.localizacao || 'central',
        bloco: i.bloco || '',
        excluidoPor: i.excluidoPor || 'Colaborador',
        excluidoEm: i.excluidoEm || new Date().toISOString(),
        rawDoc: i.rawDoc,
        destino: i.destino || 'DESCARTE',
        motivo: i.motivo || ''
      }));
      formatted.sort((a, b) => b.excluidoEm.localeCompare(a.excluidoEm));
      onUpdate(formatted);
    },
    (err: any) => {
      console.warn('[subscribeValidadesCloudHistory] Erro no listener de histórico:', err);
    }
  );
}

/**
 * Restaura um item do Histórico de Exclusões de volta para a operação ativa no Firestore.
 */
export async function restoreValidadeFromCloudHistory(
  companyId: string = 'demo',
  historyItem: ValidadeHistoricoExclusao
): Promise<void> {
  const cod = String(historyItem.codigo).replace(/^0+/, '').trim();
  const valBR = formatDateToBR(historyItem.validade);
  const key = getAdjustmentKey(cod, valBR);

  // 1. Remove do repositório de histórico no Firestore
  try {
    await ValidadesHistoricoRepository.delete(historyItem.id, companyId);
  } catch (err) {
    console.warn('[restoreValidadeFromCloudHistory] Erro ao deletar do histórico:', err);
  }

  // 2. Remove flag isExcluded nos ajustes na nuvem
  try {
    await FefoCloudAdjustmentsRepository.upsert(
      key,
      {
        id: key,
        codigo: cod,
        validadeOriginal: valBR,
        isExcluded: false,
        quantidade: historyItem.quantidade || 10,
        ajustadoEm: new Date().toISOString(),
        ajustadoPor: 'Restauração'
      },
      companyId
    );
  } catch (err) {
    console.warn('[restoreValidadeFromCloudHistory] Erro ao atualizar FefoCloudAdjustmentsRepository:', err);
  }

  // 3. Atualiza localmente e limpa tombstone
  removeDashboardAdjustment(companyId, cod, valBR);
  const deletedKey = `fefo_deleted_validades_${companyId}`;
  const globalDelKey = 'fefo_deleted_validades_global';
  [deletedKey, globalDelKey].forEach(k => {
    try {
      const stored = localStorage.getItem(k);
      if (stored) {
        const list = JSON.parse(stored);
        if (Array.isArray(list)) {
          const filtered = list.filter(item => !matchValidade(item, { codigo: cod, validade: valBR }));
          localStorage.setItem(k, JSON.stringify(filtered));
        }
      }
    } catch (_) {}
  });

  // 4. Restaura documento ativo no ValidadesRepository
  try {
    const docId = `val_${cod}_${valBR.replace(/\//g, '')}`;
    await ValidadesRepository.upsert(
      docId,
      {
        id: docId,
        codigo: cod,
        descricao: historyItem.descricao,
        quantidade: historyItem.quantidade || 10,
        caixa: historyItem.quantidade || 10,
        totalUnities: historyItem.quantidade || 10,
        totalUnitiesRaw: historyItem.quantidade || 10,
        validade: valBR,
        localizacao: historyItem.localizacao || 'central',
        bloco: historyItem.bloco || '',
        lote: historyItem.lote || '',
        empresaId: companyId,
        restauradoEm: new Date().toISOString()
      },
      companyId
    );
  } catch (err) {
    console.warn('[restoreValidadeFromCloudHistory] Erro ao recriar no ValidadesRepository:', err);
  }

  // Dispara eventos para reatividade instantânea
  window.dispatchEvent(new CustomEvent('fefo_validades_restored', {
    detail: { codigo: cod, validade: valBR }
  }));
  window.dispatchEvent(new Event('fefo_validades_restored'));
  window.dispatchEvent(new Event('fefo_adjustments_updated'));
  window.dispatchEvent(new Event('validades_updated'));
  window.dispatchEvent(new Event('local_data_changed'));
  window.dispatchEvent(new Event('app_data_updated'));
}

/**
 * Restaura todos os itens do Histórico de Exclusões de uma só vez.
 */
export async function restoreAllFromCloudHistory(
  companyId: string = 'demo',
  items: ValidadeHistoricoExclusao[]
): Promise<number> {
  let count = 0;
  for (const item of items) {
    try {
      await restoreValidadeFromCloudHistory(companyId, item);
      count++;
    } catch (_) {}
  }
  return count;
}

/**
 * Altera a data de coleta (`dataColeta`) de uma coleta específica (ou de lotes específicos selecionados)
 * em todos os armazenamentos locais, ajustes do dashboard, seleções ativas, consolidação mensal,
 * servidor Wi-Fi e Firestore — sem depender da cota diária do Firebase.
 */
export async function renameValidadeColetaDateAndSync(
  companyId: string = 'demo',
  oldDateInput: string,
  newDateInput: string,
  userNome: string = 'Colaborador',
  currentRowsOverride?: ValidadeRow[]
): Promise<{ updatedCount: number; oldDateBR: string; newDateBR: string; oldIso: string; newIso: string }> {
  const cid = companyId || 'demo';
  const oldInfo = getValidadeDateInfo({ dataColeta: oldDateInput });
  const newInfo = getValidadeDateInfo({ dataColeta: newDateInput });
  const oldBR = oldInfo.displayDate;
  const oldIso = oldInfo.isoDate;
  const newBR = newInfo.displayDate;
  const newIso = newInfo.isoDate;
  const nowIso = new Date().toISOString();
  const semanaNumero = getSemanaDoMesFromDate(newBR);
  const mesReferencia = getMesKeyFromDate(newBR);

  const matchesOldColeta = (item: any) => {
    const info = getValidadeDateInfo(item);
    return info.isoDate === oldIso || info.displayDate === oldBR;
  };

  const changedDocsByKey = new Map<string, any>();
  const renamedPairs: Array<{ cod: string; valBR: string }> = [];
  const allUpdatedForMonthly: ValidadeRow[] = [];

  const targetKeysSet = new Set<string>([
    `validades_${cid}`,
    `armazem_validades_${cid}`,
    `validades_demo`,
    `armazem_validades_demo`
  ]);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const lk = localStorage.key(i);
      if (lk && (lk.startsWith('validades_') || lk.startsWith('armazem_validades_'))) {
        targetKeysSet.add(lk);
      }
    }
  } catch (_) {}

  const applyRenameToItem = (item: any) => {
    const cod = String(item?.codigo || '').replace(/^0+/, '').trim();
    const valBR = formatDateToBR(item?.validade || '');
    const docId = String(
      item._docId ||
      item.id ||
      `val_${cod}_${valBR.replace(/\//g, '')}_${String(item.bloco || '').trim()}_${newIso}`
    );
    const updated = {
      ...item,
      id: item.id || docId,
      ...(item._docId ? { _docId: item._docId } : {}),
      dataColeta: newBR,
      semanaNumero,
      mesReferencia,
      empresaId: cid,
      atualizadoEm: nowIso,
      _atualizadoEm: nowIso,
      atualizadoPor: userNome,
      atualizadoDefinitivoEm: nowIso
    };
    const dedupKey = docId || `${cod}_${valBR}_${item.bloco || ''}_${item.localizacao || ''}`;
    changedDocsByKey.set(dedupKey, updated);
    renamedPairs.push({ cod, valBR });
    return updated;
  };

  let primaryStoredList: ValidadeRow[] = [];
  targetKeysSet.forEach(k => {
    try {
      const raw = localStorage.getItem(k);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      let modified = false;
      const nextList = parsed.map(item => {
        if (matchesOldColeta(item)) {
          modified = true;
          return applyRenameToItem(item);
        }
        return item;
      });
      if (modified) {
        localStorage.setItem(k, JSON.stringify(nextList));
      }
      if (k === `validades_${cid}`) {
        primaryStoredList = nextList;
      }
    } catch (_) {}
  });

  // Se os itens vieram da memória/contexto (ex.: Firestore ou fallback) e ainda não estavam no storage local
  if (Array.isArray(currentRowsOverride) && currentRowsOverride.length > 0) {
    const existingKeys = new Set(
      primaryStoredList.map(r => String(r._docId || r.id || `${String(r.codigo || '').replace(/^0+/, '')}_${formatDateToBR(r.validade || '')}`))
    );
    let addedFromOverride = false;
    const overrideNext = currentRowsOverride.map(item => {
      if (matchesOldColeta(item)) {
        const up = applyRenameToItem(item);
        const ek = String(up._docId || up.id || `${String(up.codigo || '').replace(/^0+/, '')}_${formatDateToBR(up.validade || '')}`);
        if (!existingKeys.has(ek)) {
          primaryStoredList.push(up);
          existingKeys.add(ek);
          addedFromOverride = true;
        }
        return up;
      }
      return item;
    });
    allUpdatedForMonthly.push(...overrideNext);
    if (addedFromOverride) {
      try {
        localStorage.setItem(`validades_${cid}`, JSON.stringify(primaryStoredList));
      } catch (_) {}
    }
  } else {
    allUpdatedForMonthly.push(...primaryStoredList);
  }

  // Atualiza fefo_dashboard_adjustments para manter consistência com novaDataColeta
  try {
    const adjustments = getDashboardAdjustments(cid);
    let adjModified = false;
    const pairSet = new Set(renamedPairs.map(p => `${p.cod}_${p.valBR}`));
    Object.keys(adjustments).forEach(k => {
      const adj = adjustments[k];
      if (!adj) return;
      const aCod = String(adj.codigo || '').replace(/^0+/, '').trim();
      const aVal = formatDateToBR(adj.novaValidade || adj.validadeOriginal || '');
      const adjInfo = getValidadeDateInfo(adj);
      if (adjInfo.isoDate === oldIso || adjInfo.displayDate === oldBR || pairSet.has(`${aCod}_${aVal}`) || pairSet.has(`${aCod}_${formatDateToBR(adj.validadeOriginal || '')}`)) {
        adjustments[k] = {
          ...adj,
          dataColeta: newBR,
          novaDataColeta: newBR,
          ajustadoEm: nowIso,
          ajustadoPor: userNome
        };
        adjModified = true;
      }
    });
    if (adjModified) {
      localStorage.setItem(`fefo_dashboard_adjustments_${cid}`, JSON.stringify(adjustments));
    }
  } catch (_) {}

  // Atualiza selectedValidadesKeys substituindo referências da data antiga pela nova
  const currentSel = getSelectedValidadesKeys(cid);
  const nextSel = new Set<string>();
  currentSel.forEach(k => {
    if (!String(k).includes(oldIso) && !String(k).includes(oldBR)) {
      nextSel.add(k);
    }
  });
  changedDocsByKey.forEach(doc => {
    const cod = String(doc.codigo || '').replace(/^0+/, '').trim();
    const valBR = formatDateToBR(doc.validade || '');
    if (doc._docId) nextSel.add(String(doc._docId));
    if (doc.id !== undefined && doc.id !== null) nextSel.add(String(doc.id));
    if (doc._uniqueKey) {
      nextSel.add(String(doc._uniqueKey).replace(oldIso, newIso).replace(oldBR, newBR));
    }
    nextSel.add(getValidadeUniqueId({ ...doc, dataColeta: newBR }));
    nextSel.add(`val_${cod}_${valBR}_${doc.bloco || ''}_${doc.localizacao || ''}_${doc.lote || ''}_${newIso}`);
  });
  await saveSharedValidadesSelection(cid, nextSel, userNome);

  if (allUpdatedForMonthly.length > 0) {
    try {
      syncValidadesListToMonthlyColetas(allUpdatedForMonthly, cid);
    } catch (_) {}
  }

  const changedDocs = Array.from(changedDocsByKey.values());
  if (changedDocs.length > 0) {
    pushWifiChannelUpsert('validades', changedDocs, cid).catch(() => {});
    if (typeof fetch === 'function') {
      fetch('/api/validades', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ empresaId: cid, validades: changedDocs })
      }).catch(() => {});
    }
    for (const doc of changedDocs) {
      const targetId = doc._docId || doc.id;
      if (targetId) {
        ValidadesRepository.upsert(String(targetId), doc, cid).catch(() => {});
      }
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('fefo_definitive_updated', {
      detail: { oldDateBR: oldBR, newDateBR: newBR, updatedCount: changedDocs.length }
    }));
    window.dispatchEvent(new Event('fefo_adjustments_updated'));
    window.dispatchEvent(new Event('validades_updated'));
    window.dispatchEvent(new Event('app_data_updated'));
    window.dispatchEvent(new Event('local_data_changed'));
  }

  return {
    updatedCount: changedDocs.length,
    oldDateBR: oldBR,
    newDateBR: newBR,
    oldIso,
    newIso
  };
}


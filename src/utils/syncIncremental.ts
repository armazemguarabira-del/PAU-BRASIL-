import {
  collection,
  query,
  where,
  getDocs,
  onSnapshot,
  Timestamp,
  QueryDocumentSnapshot,
  limit
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  HYBRID_CACHE_ACTIVE,
  getHybridCacheCollection, 
  setHybridCacheCollection, 
  recordActualFirestoreReads 
} from './hybridCacheService';
import { saveJsonTable, getJsonTable } from './hybridJsonDatabase';
import { isRealtimePermitido, getRealtimeInfo } from './realtimeClassification';
import {
  isFirestoreQuotaError,
  isFirestoreQuotaPaused,
  markFirestoreQuotaExhausted,
  clearFirestoreQuotaPause,
  getFirestoreQuotaPausedUntil
} from './firestoreQuotaGuard';

export interface SyncIncrementalOptions {
  collectionName: string;
  empresaId: string;
  onData: (data: any[]) => void;
  onError?: (err: any) => void;
  forceRealtime?: boolean;
}

/**
 * Utilitário de Sincronização Incremental Híbrida:
 * 1. Carrega imediatamente do Cache L1 (Memória) / L2 (IndexedDB) e JSON Database (0 leituras no servidor, 0ms).
 * 2. Se houver delta pendente, busca no Firestore apenas os documentos alterados após 'lastSync'.
 * 3. Alimenta a camada de JSON Database e Cache L1/L2 para consultas históricas offline e relatórios.
 * 4. Mantém listener em tempo real escopado com debounce para não gerar leituras redundantes.
 */
export function syncIncremental({
  collectionName,
  empresaId,
  onData,
  onError,
  forceRealtime = false
}: SyncIncrementalOptions): () => void {
  if (!db || !empresaId) {
    onData([]);
    return () => {};
  }

  let isUnsubscribed = false;
  let activeUnsub: (() => void) | null = null;
  const docsMap = new Map<string, any>();
  const businessIdToDocKey = new Map<string, string>();

  const cacheKey = `hybrid_col:${empresaId}:${collectionName}`;
  const syncKey = `sync:${empresaId}:${collectionName}`;
  const lastSyncStr = localStorage.getItem(syncKey);

  const getItemKey = (item: any): string => {
    if (!item) return '';
    if (item._docId) return `doc:${item._docId}`;
    if (item.id !== undefined && item.id !== null && item.id !== '') return `id:${item.id}`;
    // Chaves de negócio para itens sem _docId e sem id explícito
    if (item.codigo && item.validade && item.localizacao) {
      return `val:${item.codigo}_${item.validade}_${item.localizacao}_${item.bloco || ''}`;
    }
    if (item.dataISO && item.inicio && item.codigo) {
      return `desp:${item.dataISO}_${item.inicio}_${item.codigo}`;
    }
    if (item.dataISO && item.placa && item.inicio) {
      return `arm:${item.dataISO}_${item.placa}_${item.inicio}`;
    }
    if (item.matricula) {
      return `colab:${item.matricula}`;
    }
    return JSON.stringify(item);
  };

  let debounceTimer: any = null;
  let persistTimer: any = null;

  const notify = () => {
    if (isUnsubscribed) return;
    const rawRecords = Array.from(docsMap.values());
    const seen = new Set<string>();
    const records: any[] = [];

    // Processar garantindo unicidade estrita O(N)
    for (const item of rawRecords) {
      if (!item) continue;
      const key = getItemKey(item);
      if (!key || seen.has(key)) continue;

      // Validação cruzada para evitar duplicidade id vs _docId
      const idKey = (item.id !== undefined && item.id !== null) ? `id:${item.id}` : null;
      const docKey = item._docId ? `doc:${item._docId}` : null;
      if ((idKey && seen.has(idKey)) || (docKey && seen.has(docKey))) {
        continue;
      }

      seen.add(key);
      if (idKey) seen.add(idKey);
      if (docKey) seen.add(docKey);
      records.push(item);
    }

    onData(records);

    // Salva em L1 JSON Database de forma assíncrona desacoplada da thread principal
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (!isUnsubscribed) {
        if (HYBRID_CACHE_ACTIVE) {
          setHybridCacheCollection(cacheKey, records, 1000 * 60 * 60 * 24).catch(() => {});
        }
        saveJsonTable(empresaId, collectionName, records).catch(() => {});
      }
    }, 600);
  };

  const storeDoc = (docId: string, data: any) => {
    const rawData = typeof data === 'object' && data !== null ? data : {};
    const businessId = rawData.id !== undefined && rawData.id !== null ? rawData.id : docId;
    const docItem = { _docId: docId, id: businessId, ...rawData };
    const primaryKey = `doc:${docId}`;
    const businessKey = String(businessId);

    // O(1): se já existia outro documento com o mesmo businessId, remove para evitar duplicatas
    const prevKey = businessIdToDocKey.get(businessKey);
    if (prevKey && prevKey !== primaryKey) {
      docsMap.delete(prevKey);
    }

    businessIdToDocKey.set(businessKey, primaryKey);
    docsMap.set(primaryKey, docItem);
  };

  let retryAfterCooldownTimer: any = null;

  const loadFromLocalJson = async (): Promise<boolean> => {
    try {
      const localRecords = await getJsonTable<any>(empresaId, collectionName);
      if (localRecords && localRecords.length > 0 && !isUnsubscribed) {
        docsMap.clear();
        businessIdToDocKey.clear();
        localRecords.forEach((item: any) => {
          const id = String(item._docId || item.id || getItemKey(item));
          storeDoc(id, item);
        });
        notify();
        return true;
      }
    } catch (_) {}
    return false;
  };

  const cleanupActiveListener = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (retryAfterCooldownTimer) {
      clearTimeout(retryAfterCooldownTimer);
      retryAfterCooldownTimer = null;
    }
    if (activeUnsub) {
      try {
        activeUnsub();
      } catch (_) {}
      activeUnsub = null;
    }
  };

  const scheduleReconnectAfterQuota = () => {
    if (isUnsubscribed || retryAfterCooldownTimer) return;
    const waitMs = Math.max(15000, getFirestoreQuotaPausedUntil() - Date.now() + 500);
    retryAfterCooldownTimer = setTimeout(() => {
      retryAfterCooldownTimer = null;
      if (!isUnsubscribed && !isFirestoreQuotaPaused()) {
        runSync();
      }
    }, Math.min(waitMs, 5 * 60 * 1000));
  };

  const runSync = async () => {
    if (isUnsubscribed) return;

    // Garante que não existam múltiplos listeners empilhados antes de iniciar outro
    cleanupActiveListener();

    // Hidrata imediatamente do JSON local (0 leituras no Firestore) enquanto conecta ou se cota pausada
    const hadLocalData = await loadFromLocalJson();

    if (isFirestoreQuotaPaused()) {
      console.warn(`[syncIncremental] Cota do Firestore em pausa; mantendo cache local para '${collectionName}'.`);
      if (!hadLocalData) {
        onData([]);
      }
      scheduleReconnectAfterQuota();
      return;
    }

    const colRef = collection(db, collectionName);
    const targetEmpresaId = (!empresaId || empresaId === 'emp_dono') ? 'demo' : empresaId;
    const targetIds = (targetEmpresaId && targetEmpresaId !== 'all')
      ? (targetEmpresaId === 'demo' ? ['demo', 'emp_dono'] : [targetEmpresaId, 'demo'])
      : null;
    const baseQuery = targetIds
      ? query(colRef, where('empresaId', 'in', targetIds))
      : query(colRef);

    // O listener onSnapshot único realiza a hidratação inicial + deltas em tempo real,
    // eliminando a leitura duplicada (getDocsFromServer + onSnapshot) na montagem.
    let isFirstSnapshot = true;

    try {
      activeUnsub = onSnapshot(
        baseQuery,
        (snap) => {
          if (isUnsubscribed) return;
          clearFirestoreQuotaPause();

          if (isFirstSnapshot) {
            isFirstSnapshot = false;
            docsMap.clear();
            businessIdToDocKey.clear();
            snap.docs.forEach((doc: QueryDocumentSnapshot) => {
              storeDoc(doc.id, doc.data());
            });
            recordActualFirestoreReads(snap.docs.length);
            try {
              localStorage.setItem(syncKey, new Date().toISOString());
            } catch (_) {}
            notify();
            return;
          }

          let changed = false;
          snap.docChanges().forEach((change) => {
            if (change.type === 'removed') {
              docsMap.delete(`doc:${change.doc.id}`);
              const bId = change.doc.data()?.id;
              if (bId !== undefined && bId !== null) {
                businessIdToDocKey.delete(String(bId));
              }
              changed = true;
            } else {
              storeDoc(change.doc.id, change.doc.data());
              changed = true;
            }
          });

          if (changed || snap.docs.length !== docsMap.size) {
            recordActualFirestoreReads(snap.docChanges().length);
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
              debounceTimer = null;
              try {
                localStorage.setItem(syncKey, new Date().toISOString());
              } catch (_) {}
              notify();
            }, 100);
          }
        },
        async (err) => {
          console.warn(`[syncIncremental] Aviso no listener '${collectionName}':`, err);
          if (isUnsubscribed) return;

          if (isFirestoreQuotaError(err)) {
            markFirestoreQuotaExhausted();
            cleanupActiveListener();
            await loadFromLocalJson();
            scheduleReconnectAfterQuota();
            return;
          }

          try {
            const fallbackSnap = await getDocs(baseQuery);
            docsMap.clear();
            businessIdToDocKey.clear();
            fallbackSnap.docs.forEach((doc: QueryDocumentSnapshot) => {
              storeDoc(doc.id, doc.data());
            });
            recordActualFirestoreReads(fallbackSnap.docs.length);
            notify();
          } catch (fErr) {
            if (isFirestoreQuotaError(fErr)) {
              markFirestoreQuotaExhausted();
              scheduleReconnectAfterQuota();
            }
            const loadedLocal = await loadFromLocalJson();
            if (!loadedLocal && onError) onError(fErr);
          }
        }
      );
    } catch (err) {
      console.warn(`[syncIncremental] Erro ao iniciar listener em tempo real para '${collectionName}':`, err);
      if (isFirestoreQuotaError(err)) {
        markFirestoreQuotaExhausted();
        scheduleReconnectAfterQuota();
      }
      if (onError) onError(err);
    }
  };

  runSync();

  const handleGlobalReload = () => {
    // Se já houver listener em tempo real conectado, o Firestore já entrega mudanças automaticamente;
    // só reconecta se o listener tiver caído ou ainda não estiver ativo.
    if (!activeUnsub && !isUnsubscribed) {
      runSync();
    }
  };
  window.addEventListener('empresa-data-reload', handleGlobalReload);
  if (collectionName === 'repack') {
    window.addEventListener('repack-updated', handleGlobalReload);
    window.addEventListener('repack-db-updated', handleGlobalReload);
  }

  return () => {
    isUnsubscribed = true;
    window.removeEventListener('empresa-data-reload', handleGlobalReload);
    if (collectionName === 'repack') {
      window.removeEventListener('repack-updated', handleGlobalReload);
      window.removeEventListener('repack-db-updated', handleGlobalReload);
    }
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    cleanupActiveListener();
  };
}

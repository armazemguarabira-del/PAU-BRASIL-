import fs from 'fs/promises';
import { existsSync } from 'fs';
import os from 'os';
import path from 'path';
import type { Response } from 'express';

export const ALLOWED_WIFI_CHANNELS = [
  'tmr_demands',
  'tmr_production',
  'tmr_active_timers',
  'repack',
  'repack_production',
  'repack_active_timers',
  'repack_validades',
  'fefo_demands',
  'shelf_items',
  'quebras',
  'efc_vehicles',
  'validades',
  'validades_config'
] as const;

export type WifiChannelName = (typeof ALLOWED_WIFI_CHANNELS)[number];

interface ChannelBucket {
  itemsById: Record<string, any>;
  tombstones: Record<string, number>;
}

interface PersistedWifiStore {
  version: number;
  updatedAt: string;
  empresas: Record<string, Record<string, ChannelBucket>>;
}

interface WifiSseClient {
  id: string;
  empresaId: string;
  res: Response;
  connectedAt: string;
}

const BANCO_DADOS_ROOT = path.join(process.cwd(), 'public', 'banco-dados');
const DATA_DIR = path.join(BANCO_DADOS_ROOT, 'hoje');
const STORE_PATH = path.join(DATA_DIR, 'wifi_realtime_channels.json');
const UNIFIED_TMR_PATH = path.join(DATA_DIR, 'tmr_unificado.json');
const UNIFIED_REPACK_PATH = path.join(DATA_DIR, 'repack_unificado.json');
const HOJE_REPACK_PATH = path.join(DATA_DIR, 'repack.json');
const TOMBSTONE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CHANNEL_ITEMS = 5000;
const MAX_CHANNEL_ITEMS_BY_CHANNEL: Partial<Record<WifiChannelName, number>> = {
  validades: 25000,
  repack: 10000
};
const TMR_CHANNELS = new Set<WifiChannelName>(['tmr_demands', 'tmr_production', 'tmr_active_timers']);
const REPACK_CHANNELS = new Set<WifiChannelName>(['repack', 'repack_production', 'repack_active_timers', 'repack_validades']);

function normalizeTmrItemPlate(channel: WifiChannelName, item: any): any {
  if (!item || typeof item !== 'object') return item;
  if (REPACK_CHANNELS.has(channel) && channel === 'repack') {
    const qty = Number(item.quantidade ?? 0);
    return {
      ...item,
      quantidade: Number.isFinite(qty) && qty > 0 ? qty : 1,
      operador: typeof item.operador === 'string' ? item.operador.trim() : item.operador
    };
  }
  if (!TMR_CHANNELS.has(channel)) return item;
  if (typeof item.carreta !== 'string') return item;
  const clean = item.carreta.trim().toUpperCase().replace(/\s+/g, '');
  const mapped = clean === 'RLU5F39' ? 'RLU3F59' : clean;
  return mapped !== item.carreta ? { ...item, carreta: mapped } : item;
}

let storeData: PersistedWifiStore = {
  version: 1,
  updatedAt: new Date().toISOString(),
  empresas: {}
};

let initialized = false;
let writeQueue: Promise<void> = Promise.resolve();
const sseClients = new Set<WifiSseClient>();

export function normalizeWifiEmpresaId(empresaId?: string): string {
  const clean = String(empresaId || '').trim();
  if (!clean || clean === 'emp_dono' || clean === 'all') return 'demo';
  return clean;
}

export function isValidWifiChannel(channel: string): channel is WifiChannelName {
  return (ALLOWED_WIFI_CHANNELS as readonly string[]).includes(channel);
}

function getRecordId(item: any): string {
  if (!item || typeof item !== 'object') return '';
  if (item._docId !== undefined && item._docId !== null && String(item._docId).trim() !== '') {
    return String(item._docId).trim();
  }
  if (item.id !== undefined && item.id !== null && String(item.id).trim() !== '') {
    return String(item.id).trim();
  }
  return '';
}

function getStatusRank(item: any): number {
  const s = String(item?.status || item?.statusDespejo || '').toLowerCase();
  if (s === 'done' || s === 'concluído' || s === 'concluido') return 3;
  if (s === 'in_progress' || s === 'em andamento') return 2;
  if (s === 'pending' || s === 'pendente') return 1;
  return 0;
}

function getItemTimestampMs(item: any): number {
  const raw =
    item?.updatedAtMs ||
    item?._atualizadoEm ||
    item?.atualizadoEm ||
    item?.updatedAt ||
    item?.recontadoEm ||
    item?.finalizadoEm ||
    item?.iniciadoEm ||
    item?._criadoEm ||
    item?.criadoEm ||
    item?.cadastradoEm ||
    item?.sessionStartMs ||
    item?.segmentStartMs ||
    item?.endMs ||
    0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (!raw) return 0;
  const parsed = new Date(raw).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function chooseFresherRecord(existing: any, incoming: any): any {
  if (!existing) return incoming;
  const exRank = getStatusRank(existing);
  const inRank = getStatusRank(incoming);

  if (inRank > exRank) return { ...existing, ...incoming };
  if (exRank > inRank) return { ...incoming, ...existing };

  const exTs = getItemTimestampMs(existing);
  const inTs = getItemTimestampMs(incoming);
  if (inTs >= exTs) {
    return {
      ...existing,
      ...incoming,
      dataColeta: incoming.dataColeta || existing.dataColeta,
      bloco: incoming.bloco !== undefined && incoming.bloco !== '' ? incoming.bloco : existing.bloco,
      cadastradoEm: incoming.cadastradoEm || existing.cadastradoEm
    };
  }
  return {
    ...incoming,
    ...existing,
    dataColeta: existing.dataColeta || incoming.dataColeta,
    bloco: existing.bloco !== undefined && existing.bloco !== '' ? existing.bloco : incoming.bloco,
    cadastradoEm: existing.cadastradoEm || incoming.cadastradoEm
  };
}

function getOrCreateChannelBucket(normEmpresaId: string, channel: WifiChannelName): ChannelBucket {
  if (!storeData.empresas[normEmpresaId]) {
    storeData.empresas[normEmpresaId] = {};
  }
  if (!storeData.empresas[normEmpresaId][channel]) {
    storeData.empresas[normEmpresaId][channel] = { itemsById: {}, tombstones: {} };
  }
  return storeData.empresas[normEmpresaId][channel];
}

function pruneChannelBucket(bucket: ChannelBucket, channel?: WifiChannelName): boolean {
  let changed = false;
  const now = Date.now();

  for (const [id, ts] of Object.entries(bucket.tombstones)) {
    if (!ts || now - ts > TOMBSTONE_TTL_MS) {
      delete bucket.tombstones[id];
      changed = true;
    }
  }

  const maxLimit = (channel && MAX_CHANNEL_ITEMS_BY_CHANNEL[channel]) || MAX_CHANNEL_ITEMS;
  const entries = Object.entries(bucket.itemsById);
  if (entries.length > maxLimit) {
    entries.sort((a, b) => getItemTimestampMs(b[1]) - getItemTimestampMs(a[1]));
    for (let i = maxLimit; i < entries.length; i++) {
      delete bucket.itemsById[entries[i][0]];
      changed = true;
    }
  }

  return changed;
}

function formatIsoToBrDate(iso: string): string {
  const parts = String(iso || '').slice(0, 10).split('-');
  if (parts.length !== 3 || parts[0].length !== 4) return '';
  return `${parts[2].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[0]}`;
}

function normalizeAnyDateToBr(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.includes('T')) return formatIsoToBrDate(s.split('T')[0]);
  if (s.includes('/')) {
    const p = s.split('/');
    if (p.length === 3) {
      const y = p[2].length === 2 ? `20${p[2]}` : p[2];
      return `${p[0].padStart(2, '0')}/${p[1].padStart(2, '0')}/${y}`;
    }
  }
  if (s.includes('-')) {
    const p = s.split('-');
    if (p.length === 3) {
      if (p[0].length === 4) return formatIsoToBrDate(s);
      const y = p[2].length === 2 ? `20${p[2]}` : p[2];
      return `${p[0].padStart(2, '0')}/${p[1].padStart(2, '0')}/${y}`;
    }
  }
  return '';
}

function extractEpochMsFromId(rawId: string): number | null {
  const s = String(rawId || '').trim();
  const valMatch = s.match(/^val_(\d{13})(?:_|$)/);
  if (valMatch) {
    const ms = Number(valMatch[1]);
    return Number.isFinite(ms) ? ms : null;
  }
  if (/^\d{13}$/.test(s)) {
    const ms = Number(s);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export function reconstructValidadeMetadata(
  item: any,
  fallbackIsoDate?: string,
  fileUpdatedAt?: string
): {
  dataColeta: string;
  cadastradoEm?: string;
  semanaNumero: number;
  mesReferencia: string;
  _atualizadoEm: string;
} {
  const explicitRaw = item?.dataColeta || item?.dataRegistro || item?.dataContagem || item?.cadastradoEm || '';
  let dataColeta = normalizeAnyDateToBr(explicitRaw);
  let cadastradoEm: string | undefined = item?.cadastradoEm;
  const idStr = getRecordId(item);
  const epochMs = extractEpochMsFromId(idStr);

  if (!dataColeta) {
    if (epochMs !== null) {
      // Converte timestamp em horário operacional do Brasil (UTC-3) para manter o dia exato da coleta
      const brIso = new Date(epochMs - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
      dataColeta = formatIsoToBrDate(brIso);
      if (!cadastradoEm) cadastradoEm = new Date(epochMs).toISOString();
    } else if (idStr.includes('_sem3_')) {
      dataColeta = '21/08/2026';
    } else if (idStr.includes('_sem4_')) {
      dataColeta = '28/08/2026';
    } else if (fallbackIsoDate) {
      dataColeta = formatIsoToBrDate(fallbackIsoDate);
    }
  } else if (!cadastradoEm && epochMs !== null) {
    cadastradoEm = new Date(epochMs).toISOString();
  }

  if (!dataColeta) {
    dataColeta = '28/08/2026';
  }

  const parts = dataColeta.split('/');
  const day = parseInt(parts[0] || '1', 10) || 1;
  const month = String(parseInt(parts[1] || '1', 10) || 1).padStart(2, '0');
  const semanaNumero = Number(item?.semanaNumero) || (day <= 7 ? 1 : day <= 14 ? 2 : day <= 21 ? 3 : 4);
  const mesReferencia = String(item?.mesReferencia || month).padStart(2, '0');
  const atualizadoEm =
    item?._atualizadoEm ||
    item?.atualizadoEm ||
    cadastradoEm ||
    fileUpdatedAt ||
    new Date().toISOString();

  return {
    dataColeta,
    ...(cadastradoEm ? { cadastradoEm } : {}),
    semanaNumero,
    mesReferencia,
    _atualizadoEm: atualizadoEm
  };
}

async function listHistoricoValidadeFiles(historicoDir: string): Promise<Array<{ filePath: string; folderIsoDate: string }>> {
  const results: Array<{ filePath: string; folderIsoDate: string }> = [];
  if (!existsSync(historicoDir)) return results;
  try {
    const years = (await fs.readdir(historicoDir, { withFileTypes: true })).filter(d => d.isDirectory() && /^\d{4}$/.test(d.name));
    for (const y of years) {
      const yDir = path.join(historicoDir, y.name);
      const months = (await fs.readdir(yDir, { withFileTypes: true })).filter(d => d.isDirectory() && /^\d{2}$/.test(d.name));
      for (const m of months) {
        const mDir = path.join(yDir, m.name);
        const days = (await fs.readdir(mDir, { withFileTypes: true })).filter(d => d.isDirectory() && /^\d{2}$/.test(d.name));
        for (const d of days) {
          const candidate = path.join(mDir, d.name, 'validade.json');
          if (existsSync(candidate)) {
            results.push({ filePath: candidate, folderIsoDate: `${y.name}-${m.name}-${d.name}` });
          }
        }
      }
    }
  } catch (_) {}
  results.sort((a, b) => a.folderIsoDate.localeCompare(b.folderIsoDate));
  return results;
}

export async function recoverValidadesFromDisk(
  bancoDadosRoot = BANCO_DADOS_ROOT,
  empresaId = 'demo'
): Promise<{ recoveredCount: number; updatedHojeFile: boolean; totalCount: number }> {
  const norm = normalizeWifiEmpresaId(empresaId);
  const bucket = getOrCreateChannelBucket(norm, 'validades');
  const hojeDir = path.join(bancoDadosRoot, 'hoje');
  const historicoDir = path.join(bancoDadosRoot, 'historico');
  const hojeValidadePath = path.join(hojeDir, 'validade.json');

  const historicoFiles = await listHistoricoValidadeFiles(historicoDir);
  const candidateFiles: Array<{ filePath: string; folderIsoDate?: string }> = [...historicoFiles];
  if (existsSync(hojeValidadePath)) {
    candidateFiles.push({ filePath: hojeValidadePath });
  }

  let recoveredCount = 0;
  let latestDataRef = '';

  for (const entry of candidateFiles) {
    try {
      const raw = await fs.readFile(entry.filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.itens)
            ? parsed.itens
            : (Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed?.validades) ? parsed.validades : [])));
      const fileRef = String(parsed?.dataReferencia || entry.folderIsoDate || '');
      if (fileRef && fileRef > latestDataRef) latestDataRef = fileRef;
      const fileUpdatedAt = typeof parsed?.ultimaAtualizacao === 'string' ? parsed.ultimaAtualizacao : undefined;

      for (const rawItem of list) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const id = getRecordId(rawItem);
        if (!id || id.startsWith('seed-val-') || bucket.tombstones[id]) continue;
        const qty = Number(rawItem.quantidade ?? rawItem.totalUnities ?? rawItem.caixa ?? 0);
        if (!Number.isFinite(qty) || qty <= 0) continue;

        const meta = reconstructValidadeMetadata(rawItem, fileRef, fileUpdatedAt);
        const enriched = {
          ...rawItem,
          id: rawItem.id ?? id,
          codigo: String(rawItem.codigo ?? '').trim(),
          quantidade: qty,
          caixa: rawItem.caixa !== undefined ? rawItem.caixa : qty,
          totalUnities: rawItem.totalUnities !== undefined ? rawItem.totalUnities : qty,
          totalUnitiesRaw: rawItem.totalUnitiesRaw !== undefined ? rawItem.totalUnitiesRaw : qty,
          empresaId: norm,
          ...meta
        };

        const existing = bucket.itemsById[id];
        if (!existing) {
          bucket.itemsById[id] = enriched;
          recoveredCount++;
        } else {
          const merged = chooseFresherRecord(existing, enriched);
          // Preserva metadados recuperados se o existente ainda não tinha dataColeta
          if (!merged.dataColeta) merged.dataColeta = meta.dataColeta;
          if (!merged.cadastradoEm && meta.cadastradoEm) merged.cadastradoEm = meta.cadastradoEm;
          if (JSON.stringify(merged) !== JSON.stringify(existing)) {
            bucket.itemsById[id] = merged;
          }
        }
      }
    } catch (_) {}
  }

  const allItems = Object.values(bucket.itemsById);
  let updatedHojeFile = false;
  if (allItems.length > 0 && latestDataRef) {
    try {
      let existingHojeCount = 0;
      let existingHojeRef = '';
      if (existsSync(hojeValidadePath)) {
        const curHoje = JSON.parse(await fs.readFile(hojeValidadePath, 'utf-8'));
        existingHojeCount = Array.isArray(curHoje?.itens) ? curHoje.itens.length : 0;
        existingHojeRef = String(curHoje?.dataReferencia || '');
      }
      if (allItems.length > existingHojeCount || latestDataRef > existingHojeRef) {
        await fs.mkdir(hojeDir, { recursive: true });
        const payloadHoje = {
          dataReferencia: latestDataRef,
          totalItensMonitorados: allItems.length,
          itensCriticos: allItems.filter(i => String(i.status) === 'critico' || Number(i.diasRestantes) <= 30).length,
          itensAlerta: allItems.filter(i => String(i.status) === 'alerta' || (Number(i.diasRestantes) > 30 && Number(i.diasRestantes) <= 60)).length,
          itensNormais: allItems.filter(i => String(i.status) === 'normal' || Number(i.diasRestantes) > 60).length,
          itens: allItems,
          ultimaAtualizacao: new Date().toISOString()
        };
        const tmpHoje = `${hojeValidadePath}.${process.pid}.tmp`;
        await fs.writeFile(tmpHoje, JSON.stringify(payloadHoje, null, 2), 'utf-8');
        await fs.rename(tmpHoje, hojeValidadePath);
        updatedHojeFile = true;
      }
    } catch (_) {}
  }

  return { recoveredCount, updatedHojeFile, totalCount: allItems.length };
}

function buildUnifiedTmrPayload() {
  const empresas: Record<string, { demands: any[]; sessions: any[]; activeTimers: any[] }> = {};
  for (const [eid, channelsMap] of Object.entries(storeData.empresas)) {
    empresas[eid] = {
      demands: Object.values(channelsMap?.tmr_demands?.itemsById || {}).sort(
        (a, b) => getItemTimestampMs(b) - getItemTimestampMs(a)
      ),
      sessions: Object.values(channelsMap?.tmr_production?.itemsById || {}).sort(
        (a, b) => getItemTimestampMs(b) - getItemTimestampMs(a)
      ),
      activeTimers: Object.values(channelsMap?.tmr_active_timers?.itemsById || {}).filter(
        (st: any) => st && st.status && st.status !== 'idle'
      )
    };
  }
  return {
    version: 1,
    updatedAt: storeData.updatedAt,
    empresas
  };
}

function buildUnifiedRepackPayload() {
  const empresas: Record<string, { rows: any[]; sessions: any[]; activeTimers: any[]; validades: any[] }> = {};
  for (const [eid, channelsMap] of Object.entries(storeData.empresas)) {
    empresas[eid] = {
      rows: Object.values(channelsMap?.repack?.itemsById || {}).sort(
        (a, b) => getItemTimestampMs(b) - getItemTimestampMs(a)
      ),
      sessions: Object.values(channelsMap?.repack_production?.itemsById || {}).sort(
        (a, b) => getItemTimestampMs(b) - getItemTimestampMs(a)
      ),
      activeTimers: Object.values(channelsMap?.repack_active_timers?.itemsById || {}).filter(
        (st: any) => st && st.status && st.status !== 'idle'
      ),
      validades: Object.values(channelsMap?.repack_validades?.itemsById || {}).sort(
        (a, b) => getItemTimestampMs(b) - getItemTimestampMs(a)
      )
    };
  }
  return {
    version: 1,
    updatedAt: storeData.updatedAt,
    empresas
  };
}

function buildHojeRepackSummaryPayload() {
  const demoRows = Object.values(storeData.empresas?.demo?.repack?.itemsById || {}).sort(
    (a, b) => getItemTimestampMs(b) - getItemTimestampMs(a)
  );
  const now = new Date();
  const brIso = new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const latestDataIso = String(demoRows[0]?.dataISO || brIso);
  return {
    dataReferencia: latestDataIso,
    totalItens: demoRows.length,
    ultimaAtualizacao: storeData.updatedAt,
    itens: demoRows
  };
}

async function persistStore(includeUnifiedTmr = false, includeUnifiedRepack = false): Promise<void> {
  storeData.updatedAt = new Date().toISOString();
  const payload = JSON.stringify(storeData, null, 2);
  const unifiedTmrPayload = includeUnifiedTmr ? JSON.stringify(buildUnifiedTmrPayload(), null, 2) : null;
  const unifiedRepackPayload = includeUnifiedRepack ? JSON.stringify(buildUnifiedRepackPayload(), null, 2) : null;
  const hojeRepackPayload = includeUnifiedRepack ? JSON.stringify(buildHojeRepackSummaryPayload(), null, 2) : null;

  writeQueue = writeQueue.then(async () => {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
      await fs.writeFile(tmpPath, payload, 'utf-8');
      await fs.rename(tmpPath, STORE_PATH);

      if (unifiedTmrPayload !== null) {
        const tmpUnified = `${UNIFIED_TMR_PATH}.${process.pid}.tmp`;
        await fs.writeFile(tmpUnified, unifiedTmrPayload, 'utf-8');
        await fs.rename(tmpUnified, UNIFIED_TMR_PATH);
      }

      if (unifiedRepackPayload !== null) {
        const tmpUniRepack = `${UNIFIED_REPACK_PATH}.${process.pid}.tmp`;
        await fs.writeFile(tmpUniRepack, unifiedRepackPayload, 'utf-8');
        await fs.rename(tmpUniRepack, UNIFIED_REPACK_PATH);
      }

      if (hojeRepackPayload !== null) {
        const tmpHojeRepack = `${HOJE_REPACK_PATH}.${process.pid}.tmp`;
        await fs.writeFile(tmpHojeRepack, hojeRepackPayload, 'utf-8');
        await fs.rename(tmpHojeRepack, HOJE_REPACK_PATH);
      }
    } catch (err) {
      console.error('[RealtimeWifiStore] Erro ao persistir wifi_realtime_channels.json:', err);
    }
  });

  await writeQueue;
}

export async function recoverRepackFromDisk(
  bancoDadosRoot = BANCO_DADOS_ROOT,
  empresaId = 'demo'
): Promise<{ recoveredRows: number; recoveredSessions: number; recoveredValidades: number }> {
  const norm = normalizeWifiEmpresaId(empresaId);
  const repackBucket = getOrCreateChannelBucket(norm, 'repack');
  const sessionBucket = getOrCreateChannelBucket(norm, 'repack_production');
  const timerBucket = getOrCreateChannelBucket(norm, 'repack_active_timers');
  const valBucket = getOrCreateChannelBucket(norm, 'repack_validades');

  let recoveredRows = 0;
  let recoveredSessions = 0;
  let recoveredValidades = 0;

  const hojeDir = path.join(bancoDadosRoot, 'hoje');
  const uniPath = path.join(hojeDir, 'repack_unificado.json');
  const hojePath = path.join(hojeDir, 'repack.json');
  const livePath = path.join(hojeDir, 'repack_live.json');

  if (existsSync(uniPath)) {
    try {
      const parsedUni = JSON.parse(await fs.readFile(uniPath, 'utf-8'));
      if (parsedUni && parsedUni.empresas && typeof parsedUni.empresas === 'object') {
        for (const [eid, entry] of Object.entries(parsedUni.empresas as Record<string, any>)) {
          const targetNorm = normalizeWifiEmpresaId(eid);
          const rb = getOrCreateChannelBucket(targetNorm, 'repack');
          const sb = getOrCreateChannelBucket(targetNorm, 'repack_production');
          const tb = getOrCreateChannelBucket(targetNorm, 'repack_active_timers');
          const vb = getOrCreateChannelBucket(targetNorm, 'repack_validades');

          for (const row of Array.isArray(entry?.rows) ? entry.rows : []) {
            const id = getRecordId(row);
            if (id && !rb.itemsById[id] && !rb.tombstones[id]) {
              rb.itemsById[id] = normalizeTmrItemPlate('repack', row);
              recoveredRows++;
            }
          }
          for (const sess of Array.isArray(entry?.sessions) ? entry.sessions : []) {
            const id = getRecordId(sess);
            if (id && !sb.itemsById[id] && !sb.tombstones[id]) {
              sb.itemsById[id] = sess;
              recoveredSessions++;
            }
          }
          for (const t of Array.isArray(entry?.activeTimers) ? entry.activeTimers : []) {
            const id = getRecordId(t);
            if (id && t?.status && t.status !== 'idle' && !tb.itemsById[id] && !tb.tombstones[id]) {
              tb.itemsById[id] = t;
            }
          }
          for (const v of Array.isArray(entry?.validades) ? entry.validades : []) {
            const id = getRecordId(v);
            if (id && !vb.itemsById[id] && !vb.tombstones[id]) {
              vb.itemsById[id] = v;
              recoveredValidades++;
            }
          }
        }
      }
    } catch (_) {}
  }

  for (const candPath of [hojePath, livePath]) {
    if (!existsSync(candPath)) continue;
    try {
      const parsed = JSON.parse(await fs.readFile(candPath, 'utf-8'));
      const list = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.itens) ? parsed.itens : (Array.isArray(parsed?.repack) ? parsed.repack : []));
      for (const row of list) {
        if (!row || typeof row !== 'object') continue;
        const id = getRecordId(row);
        if (!id || repackBucket.tombstones[id] || repackBucket.itemsById[id]) continue;
        repackBucket.itemsById[id] = normalizeTmrItemPlate('repack', { ...row, empresaId: norm });
        recoveredRows++;
      }
    } catch (_) {}
  }

  // Ensure buckets stay referenced (silences unused-var warnings if empty)
  void sessionBucket;
  void timerBucket;
  void valBucket;

  return { recoveredRows, recoveredSessions, recoveredValidades };
}

export async function initRealtimeWifiStore(): Promise<void> {
  if (initialized) return;
  initialized = true;
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    if (existsSync(STORE_PATH)) {
      const raw = await fs.readFile(STORE_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.empresas) {
        storeData = {
          version: Number(parsed.version || 1),
          updatedAt: parsed.updatedAt || new Date().toISOString(),
          empresas: parsed.empresas
        };
      }
    }
    let needsPersist = false;
    if (existsSync(UNIFIED_TMR_PATH)) {
      try {
        const rawUni = await fs.readFile(UNIFIED_TMR_PATH, 'utf-8');
        const parsedUni = JSON.parse(rawUni);
        if (parsedUni && parsedUni.empresas && typeof parsedUni.empresas === 'object') {
          for (const [eid, entry] of Object.entries(parsedUni.empresas as Record<string, any>)) {
            const norm = normalizeWifiEmpresaId(eid);
            const demBucket = getOrCreateChannelBucket(norm, 'tmr_demands');
            const sessBucket = getOrCreateChannelBucket(norm, 'tmr_production');
            const timerBucket = getOrCreateChannelBucket(norm, 'tmr_active_timers');
            if (Array.isArray(entry?.demands)) {
              for (const d of entry.demands) {
                const id = getRecordId(d);
                if (id && !demBucket.itemsById[id] && !demBucket.tombstones[id]) {
                  demBucket.itemsById[id] = normalizeTmrItemPlate('tmr_demands', d);
                  needsPersist = true;
                }
              }
            }
            if (Array.isArray(entry?.sessions)) {
              for (const s of entry.sessions) {
                const id = getRecordId(s);
                if (id && !sessBucket.itemsById[id] && !sessBucket.tombstones[id]) {
                  sessBucket.itemsById[id] = normalizeTmrItemPlate('tmr_production', s);
                  needsPersist = true;
                }
              }
            }
            if (Array.isArray(entry?.activeTimers)) {
              for (const t of entry.activeTimers) {
                const id = getRecordId(t);
                if (id && t?.status && t.status !== 'idle' && !timerBucket.itemsById[id] && !timerBucket.tombstones[id]) {
                  timerBucket.itemsById[id] = normalizeTmrItemPlate('tmr_active_timers', t);
                  needsPersist = true;
                }
              }
            }
          }
        }
      } catch (_) {}
    }

    // Recupera todas as validades gravadas em /public/banco-dados/historico e /hoje para o canal unificado
    const valRecovery = await recoverValidadesFromDisk(BANCO_DADOS_ROOT, 'demo');
    if (valRecovery.recoveredCount > 0) {
      needsPersist = true;
      console.log(
        `[RealtimeWifiStore] Recuperadas ${valRecovery.recoveredCount} validades de /public/banco-dados/ (total ativo: ${valRecovery.totalCount})`
      );
    }

    // Recupera registros/sessões de Repack gravados em disco
    const repackRecovery = await recoverRepackFromDisk(BANCO_DADOS_ROOT, 'demo');
    if (
      repackRecovery.recoveredRows > 0 ||
      repackRecovery.recoveredSessions > 0 ||
      repackRecovery.recoveredValidades > 0
    ) {
      needsPersist = true;
    }

    if (needsPersist) {
      await persistStore(false, repackRecovery.recoveredRows > 0 || repackRecovery.recoveredSessions > 0);
    }
  } catch (err) {
    console.warn('[RealtimeWifiStore] Falha ao ler estado inicial, iniciando vazio:', err);
  }
}

export async function getUnifiedRepackSnapshot(empresaId?: string): Promise<{
  empresaId: string;
  updatedAt: string;
  rows: any[];
  sessions: any[];
  activeTimers: any[];
  validades: any[];
}> {
  await initRealtimeWifiStore();
  const norm = normalizeWifiEmpresaId(empresaId);
  const [rowsRes, sessionsRes, timersRes, valRes] = await Promise.all([
    getWifiChannelItems('repack', norm),
    getWifiChannelItems('repack_production', norm),
    getWifiChannelItems('repack_active_timers', norm),
    getWifiChannelItems('repack_validades', norm)
  ]);
  return {
    empresaId: norm,
    updatedAt: storeData.updatedAt,
    rows: rowsRes.items,
    sessions: sessionsRes.items,
    activeTimers: timersRes.items.filter((t: any) => t && t.status && t.status !== 'idle'),
    validades: valRes.items
  };
}

export async function getUnifiedTmrSnapshot(empresaId?: string): Promise<{
  empresaId: string;
  updatedAt: string;
  demands: any[];
  sessions: any[];
  activeTimers: any[];
}> {
  await initRealtimeWifiStore();
  const norm = normalizeWifiEmpresaId(empresaId);
  const [demandsRes, sessionsRes, timersRes] = await Promise.all([
    getWifiChannelItems('tmr_demands', norm),
    getWifiChannelItems('tmr_production', norm),
    getWifiChannelItems('tmr_active_timers', norm)
  ]);
  return {
    empresaId: norm,
    updatedAt: storeData.updatedAt,
    demands: demandsRes.items,
    sessions: sessionsRes.items,
    activeTimers: timersRes.items.filter((t: any) => t && t.status && t.status !== 'idle')
  };
}

export async function getAllWifiChannelsSnapshot(empresaId?: string): Promise<{
  empresaId: string;
  channels: Record<WifiChannelName, { items: any[]; deletedIds: string[] }>;
}> {
  await initRealtimeWifiStore();
  const norm = normalizeWifiEmpresaId(empresaId);
  const channels = {} as Record<WifiChannelName, { items: any[]; deletedIds: string[] }>;

  for (const ch of ALLOWED_WIFI_CHANNELS) {
    const bucket = getOrCreateChannelBucket(norm, ch);
    pruneChannelBucket(bucket, ch);
    channels[ch] = {
      items: Object.values(bucket.itemsById).sort((a, b) => getItemTimestampMs(b) - getItemTimestampMs(a)),
      deletedIds: Object.keys(bucket.tombstones)
    };
  }

  return { empresaId: norm, channels };
}

export async function getWifiChannelItems(
  channel: WifiChannelName,
  empresaId?: string
): Promise<{ items: any[]; deletedIds: string[] }> {
  await initRealtimeWifiStore();
  const norm = normalizeWifiEmpresaId(empresaId);
  const bucket = getOrCreateChannelBucket(norm, channel);
  if (pruneChannelBucket(bucket, channel)) {
    persistStore().catch(() => {});
  }
  return {
    items: Object.values(bucket.itemsById).sort((a, b) => getItemTimestampMs(b) - getItemTimestampMs(a)),
    deletedIds: Object.keys(bucket.tombstones)
  };
}

export async function upsertWifiChannelItems(
  channel: WifiChannelName,
  itemsInput: any[],
  empresaId?: string
): Promise<{ items: any[]; deletedIds: string[] }> {
  await initRealtimeWifiStore();
  const norm = normalizeWifiEmpresaId(empresaId || itemsInput?.[0]?.empresaId);
  const bucket = getOrCreateChannelBucket(norm, channel);
  const nowIso = new Date().toISOString();
  const changedItems: any[] = [];

  for (const rawItem of itemsInput || []) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const id = getRecordId(rawItem);
    if (!id) continue;

    if (channel === 'validades_config') {
      const existingCfg = bucket.itemsById[id];
      const exTs = getItemTimestampMs(existingCfg);
      const inTs = getItemTimestampMs(rawItem);
      if (existingCfg && exTs > 0 && inTs < exTs) {
        continue;
      }
    }

    const tombTs = bucket.tombstones[id] || 0;
    if (tombTs) {
      const createdRaw =
        rawItem._criadoEm ||
        rawItem.criadoEm ||
        (channel === 'tmr_active_timers' ? rawItem.sessionStartMs : undefined);
      const createdMs = createdRaw
        ? (typeof createdRaw === 'number' && Number.isFinite(createdRaw)
            ? createdRaw
            : new Date(createdRaw).getTime() || 0)
        : 0;
      if (!createdMs || createdMs <= tombTs) {
        continue;
      }
      delete bucket.tombstones[id];
    }

    const enriched = normalizeTmrItemPlate(channel, {
      ...rawItem,
      empresaId: norm,
      _atualizadoEm: rawItem._atualizadoEm || nowIso
    });
    const merged = chooseFresherRecord(bucket.itemsById[id], enriched);
    bucket.itemsById[id] = merged;
    changedItems.push(merged);
  }

  if (changedItems.length > 0) {
    pruneChannelBucket(bucket, channel);
    await persistStore(TMR_CHANNELS.has(channel), REPACK_CHANNELS.has(channel));
    broadcastWifiEvent(norm, {
      type: 'upsert',
      channel,
      items: changedItems,
      deletedIds: Object.keys(bucket.tombstones),
      timestamp: nowIso
    });
  }

  return getWifiChannelItems(channel, norm);
}

export async function deleteWifiChannelItem(
  channel: WifiChannelName,
  itemId: string,
  empresaId?: string
): Promise<{ items: any[]; deletedIds: string[] }> {
  await initRealtimeWifiStore();
  const norm = normalizeWifiEmpresaId(empresaId);
  const cleanId = String(itemId || '').trim();
  const bucket = getOrCreateChannelBucket(norm, channel);
  const nowMs = Date.now();

  if (cleanId) {
    bucket.tombstones[cleanId] = nowMs;
    delete bucket.itemsById[cleanId];
    for (const [k, item] of Object.entries(bucket.itemsById)) {
      if (String(item?.id) === cleanId || String(item?._docId) === cleanId) {
        delete bucket.itemsById[k];
      }
    }
    pruneChannelBucket(bucket, channel);
    await persistStore(TMR_CHANNELS.has(channel), REPACK_CHANNELS.has(channel));
    broadcastWifiEvent(norm, {
      type: 'delete',
      channel,
      deletedId: cleanId,
      deletedIds: Object.keys(bucket.tombstones),
      timestamp: new Date().toISOString()
    });
  }

  return getWifiChannelItems(channel, norm);
}

export async function getSharedValidadesSelectionFromStore(empresaId?: string): Promise<any | null> {
  const norm = normalizeWifiEmpresaId(empresaId);
  const docId = `shared_selection_${norm}`;
  const res = await getWifiChannelItems('validades_config', norm);
  return res.items.find((x: any) => getRecordId(x) === docId) || res.items[0] || null;
}

export async function saveSharedValidadesSelectionToStore(
  empresaId: string | undefined,
  payload: {
    selectedKeys: string[];
    updatedBy?: string;
    updatedAtMs?: number;
    updatedAt?: string;
    explicitEmpty?: boolean;
  }
): Promise<any> {
  const norm = normalizeWifiEmpresaId(empresaId);
  const docId = `shared_selection_${norm}`;
  const existing = await getSharedValidadesSelectionFromStore(norm);
  const exTs = getItemTimestampMs(existing);
  const incomingTs = Number(payload.updatedAtMs || (payload.updatedAt ? new Date(payload.updatedAt).getTime() : 0) || Date.now());
  if (existing && exTs > incomingTs) {
    return existing;
  }
  const nowIso = new Date(incomingTs).toISOString();
  const doc = {
    id: docId,
    _docId: docId,
    selectedKeys: Array.isArray(payload.selectedKeys) ? payload.selectedKeys : [],
    count: Array.isArray(payload.selectedKeys) ? payload.selectedKeys.length : 0,
    explicitEmpty: Boolean(payload.explicitEmpty),
    updatedBy: payload.updatedBy || 'Colaborador',
    updatedAt: payload.updatedAt || nowIso,
    updatedAtMs: incomingTs,
    _atualizadoEm: nowIso
  };
  await upsertWifiChannelItems('validades_config', [doc], norm);
  return doc;
}

export async function importWifiSnapshot(
  empresaId: string | undefined,
  channelsPayload: Record<string, any[]>
): Promise<{ importedCounts: Record<string, number> }> {
  await initRealtimeWifiStore();
  const norm = normalizeWifiEmpresaId(empresaId);
  const importedCounts: Record<string, number> = {};

  for (const ch of ALLOWED_WIFI_CHANNELS) {
    const arr = channelsPayload?.[ch];
    if (Array.isArray(arr) && arr.length > 0) {
      await upsertWifiChannelItems(ch, arr, norm);
      importedCounts[ch] = arr.length;
    }
  }

  return { importedCounts };
}

export function addWifiSseClient(empresaId: string | undefined, res: Response): () => void {
  const norm = normalizeWifiEmpresaId(empresaId);
  const client: WifiSseClient = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    empresaId: norm,
    res,
    connectedAt: new Date().toISOString()
  };
  sseClients.add(client);

  return () => {
    sseClients.delete(client);
  };
}

export function broadcastWifiEvent(empresaId: string, payload: any): void {
  const norm = normalizeWifiEmpresaId(empresaId);
  const msg = `event: wifi_sync\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of Array.from(sseClients)) {
    if (client.empresaId === norm) {
      try {
        client.res.write(msg);
      } catch (_) {
        sseClients.delete(client);
      }
    }
  }
}

export function getLocalWifiNetworkInfo(port = 3000) {
  const nets = os.networkInterfaces();
  const lanAddresses: Array<{ interfaceName: string; ip: string; url: string }> = [];

  for (const [name, entries] of Object.entries(nets)) {
    if (!entries) continue;
    for (const net of entries) {
      if (net.family === 'IPv4' && !net.internal && net.address) {
        lanAddresses.push({
          interfaceName: name,
          ip: net.address,
          url: `http://${net.address}:${port}`
        });
      }
    }
  }

  return {
    port,
    hostname: os.hostname(),
    connectedDevices: sseClients.size,
    lanAddresses,
    channels: ALLOWED_WIFI_CHANNELS,
    storagePath: '/public/banco-dados/hoje/wifi_realtime_channels.json',
    timestamp: new Date().toISOString()
  };
}

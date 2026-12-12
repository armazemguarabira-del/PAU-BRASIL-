import fs from 'fs/promises';
import { existsSync } from 'fs';
import os from 'os';
import path from 'path';
import type { Response } from 'express';

export const ALLOWED_WIFI_CHANNELS = [
  'tmr_demands',
  'tmr_production',
  'fefo_demands',
  'shelf_items',
  'quebras',
  'efc_vehicles',
  'validades'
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

const DATA_DIR = path.join(process.cwd(), 'public', 'banco-dados', 'hoje');
const STORE_PATH = path.join(DATA_DIR, 'wifi_realtime_channels.json');
const TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CHANNEL_ITEMS = 1200;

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
    item?._atualizadoEm ||
    item?.atualizadoEm ||
    item?.updatedAt ||
    item?.finalizadoEm ||
    item?.iniciadoEm ||
    item?._criadoEm ||
    item?.criadoEm ||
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
  return inTs >= exTs ? { ...existing, ...incoming } : { ...incoming, ...existing };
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

function pruneChannelBucket(bucket: ChannelBucket): boolean {
  let changed = false;
  const now = Date.now();

  for (const [id, ts] of Object.entries(bucket.tombstones)) {
    if (!ts || now - ts > TOMBSTONE_TTL_MS) {
      delete bucket.tombstones[id];
      changed = true;
    }
  }

  const entries = Object.entries(bucket.itemsById);
  if (entries.length > MAX_CHANNEL_ITEMS) {
    entries.sort((a, b) => getItemTimestampMs(b[1]) - getItemTimestampMs(a[1]));
    for (let i = MAX_CHANNEL_ITEMS; i < entries.length; i++) {
      delete bucket.itemsById[entries[i][0]];
      changed = true;
    }
  }

  return changed;
}

async function persistStore(): Promise<void> {
  storeData.updatedAt = new Date().toISOString();
  const payload = JSON.stringify(storeData, null, 2);

  writeQueue = writeQueue.then(async () => {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
      await fs.writeFile(tmpPath, payload, 'utf-8');
      await fs.rename(tmpPath, STORE_PATH);
    } catch (err) {
      console.error('[RealtimeWifiStore] Erro ao persistir wifi_realtime_channels.json:', err);
    }
  });

  await writeQueue;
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
  } catch (err) {
    console.warn('[RealtimeWifiStore] Falha ao ler estado inicial, iniciando vazio:', err);
  }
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
    pruneChannelBucket(bucket);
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
  if (pruneChannelBucket(bucket)) {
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

    const tombTs = bucket.tombstones[id] || 0;
    if (tombTs) {
      const createdMs = getItemTimestampMs({ ...rawItem, _atualizadoEm: rawItem._criadoEm || rawItem.criadoEm });
      if (!createdMs || createdMs <= tombTs) {
        continue;
      }
      delete bucket.tombstones[id];
    }

    const enriched = {
      ...rawItem,
      empresaId: norm,
      _atualizadoEm: rawItem._atualizadoEm || nowIso
    };
    const merged = chooseFresherRecord(bucket.itemsById[id], enriched);
    bucket.itemsById[id] = merged;
    changedItems.push(merged);
  }

  if (changedItems.length > 0) {
    pruneChannelBucket(bucket);
    await persistStore();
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
    pruneChannelBucket(bucket);
    await persistStore();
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

import { supabase } from '../lib/supabase';
import { sha256Hex } from './userManagementService';
import type { LocalMp3TrackMeta, PracticeSongItem } from './musicianLocalAudioVault';
import {
  CUE_NAMES,
  type CueBuffersMap,
  type CueOffsetsMap,
  type LoadCueBuffersResult,
  loadCueBuffers,
  parsePcmWavToAudioBuffer,
} from '../utils/cueEngine';

const DB_NAME = 'tandu_live_stage_bunker_v1';
const DB_VERSION = 1;
const STORE_CATALOG = 'setlist_catalog';
const STORE_WAV_META = 'live_wav_meta';
const STORE_WAV_CHUNKS = 'live_wav_chunks';
const STORE_VOICE_CUES = 'voice_cues';
const STORE_STEMS_CACHE = 'stems_cache';

const CATALOG_KEY = 'live_stage_catalog_v1';
const LEGACY_PC_WAV_CACHE_NAME = 'tandu-pc-live-wav-v1';

// Chunks de 8 MB para evitar límites de clonación estructurada en WebView2 / Chromium
export const LIVE_WAV_CHUNK_BYTES = 8 * 1024 * 1024;

export interface LiveStageSetlistEntry {
  songId: string;
  position: number;
}

export interface LiveStageCatalogSnapshot {
  setlists: any[];
  setlistSongsBySetlistId: Record<string, LiveStageSetlistEntry[]>;
  songsById: Record<string, any>;
  updatedAtIso: string;
}

export interface LiveWavTrackMeta {
  songId: string;
  title: string;
  hasFohWav: boolean;
  hasCueWav: boolean;
  fohUrlSig: string;
  cueUrlSig: string;
  fohBytes: number;
  cueBytes: number;
  fohChunkCount: number;
  cueChunkCount: number;
  totalBytes: number;
  savedAt: string;
}

export interface LiveConcertSongShield {
  hasMix: boolean;
  hasLocalWav: boolean;
  hasLocalMp3: boolean;
  isProtectedOffline: boolean;
  shieldTier: 'wav_master' | 'mp3_backup' | 'cloud_only' | 'no_mix';
}

interface StoredWavChunkRecord {
  key: string;
  buffer: ArrayBuffer;
}

interface StoredVoiceCueRecord {
  name: string;
  ext: 'wav' | 'mp3';
  buffer: ArrayBuffer;
  savedAt: string;
}

// ============================================================================
// IN-MEMORY FALLBACK (Para Vitest / entornos sin IndexedDB / Modo Privado)
// ============================================================================
let memoryCatalog: LiveStageCatalogSnapshot | null = null;
const memoryWavMetaMap = new Map<string, LiveWavTrackMeta>();
const memoryWavChunkMap = new Map<string, StoredWavChunkRecord>();
const memoryVoiceCueMap = new Map<string, StoredVoiceCueRecord>();
const memoryStemsCacheMap = new Map<string, any>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

export function resetLiveStageBunkerForTests(): void {
  memoryCatalog = null;
  memoryWavMetaMap.clear();
  memoryWavChunkMap.clear();
  memoryVoiceCueMap.clear();
  memoryStemsCacheMap.clear();
  dbPromise = null;
}

function openBunkerDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined' || !indexedDB) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      if (!db) dbPromise = null;
      resolve(db);
    };

    const timer = globalThis.setTimeout(() => finish(null), 2500);

    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CATALOG)) {
          db.createObjectStore(STORE_CATALOG, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_WAV_META)) {
          db.createObjectStore(STORE_WAV_META, { keyPath: 'songId' });
        }
        if (!db.objectStoreNames.contains(STORE_WAV_CHUNKS)) {
          db.createObjectStore(STORE_WAV_CHUNKS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_VOICE_CUES)) {
          db.createObjectStore(STORE_VOICE_CUES, { keyPath: 'name' });
        }
        if (!db.objectStoreNames.contains(STORE_STEMS_CACHE)) {
          db.createObjectStore(STORE_STEMS_CACHE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {}
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });

  return dbPromise;
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: T | undefined) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      resolve(val);
    };
    const timer = globalThis.setTimeout(() => finish(undefined), 4000);
    try {
      const tx = db.transaction(storeName, 'readonly');
      tx.onabort = () => finish(undefined);
      tx.onerror = () => finish(undefined);
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => finish(req.result as T | undefined);
      req.onerror = () => finish(undefined);
    } catch {
      dbPromise = null;
      finish(undefined);
    }
  });
}

function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: T[]) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      resolve(val);
    };
    const timer = globalThis.setTimeout(() => finish([]), 4500);
    try {
      const tx = db.transaction(storeName, 'readonly');
      tx.onabort = () => finish([]);
      tx.onerror = () => finish([]);
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => finish(Array.isArray(req.result) ? (req.result as T[]) : []);
      req.onerror = () => finish([]);
    } catch {
      dbPromise = null;
      finish([]);
    }
  });
}

function idbPut(db: IDBDatabase, storeName: string, value: unknown): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      resolve(ok);
    };
    const timer = globalThis.setTimeout(() => finish(false), 12000);
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
      const req = tx.objectStore(storeName).put(value);
      req.onerror = () => finish(false);
    } catch {
      dbPromise = null;
      finish(false);
    }
  });
}

function idbDelete(db: IDBDatabase, storeName: string, key: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      resolve(ok);
    };
    const timer = globalThis.setTimeout(() => finish(false), 4000);
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
      const req = tx.objectStore(storeName).delete(key);
      req.onerror = () => finish(false);
    } catch {
      dbPromise = null;
      finish(false);
    }
  });
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return await Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      globalThis.setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
    }),
  ]);
}

function createEmptyCatalog(): LiveStageCatalogSnapshot {
  return {
    setlists: [],
    setlistSongsBySetlistId: {},
    songsById: {},
    updatedAtIso: new Date().toISOString(),
  };
}

// ============================================================================
// CATALOGO LOCAL OFFLINE-FIRST (SETLISTS + CANCIONES + PROMPTER_DATA)
// ============================================================================
export async function readCachedLiveStageCatalog(): Promise<LiveStageCatalogSnapshot | null> {
  const db = await openBunkerDb();
  if (db) {
    const row = await idbGet<{ key: string; snapshot: LiveStageCatalogSnapshot }>(
      db,
      STORE_CATALOG,
      CATALOG_KEY
    );
    if (row?.snapshot) {
      memoryCatalog = row.snapshot;
      return row.snapshot;
    }
  }
  return memoryCatalog;
}

async function writeCachedLiveStageCatalog(snapshot: LiveStageCatalogSnapshot): Promise<void> {
  const next: LiveStageCatalogSnapshot = {
    ...snapshot,
    updatedAtIso: new Date().toISOString(),
  };
  memoryCatalog = next;
  const db = await openBunkerDb();
  if (db) {
    await idbPut(db, STORE_CATALOG, { key: CATALOG_KEY, snapshot: next });
  }
}

export async function upsertLiveSetlistsInBunker(setlists: any[]): Promise<void> {
  const current = (await readCachedLiveStageCatalog()) || createEmptyCatalog();
  await writeCachedLiveStageCatalog({
    ...current,
    setlists: Array.isArray(setlists) ? setlists : [],
  });
}

export async function upsertLiveSetlistSongsInBunker(
  setlistId: string,
  songs: any[]
): Promise<void> {
  if (!setlistId) return;
  const current = (await readCachedLiveStageCatalog()) || createEmptyCatalog();
  const nextSongsById = { ...current.songsById };
  const entries: LiveStageSetlistEntry[] = [];

  (songs || []).forEach((s, idx) => {
    if (!s?.id) return;
    const prev = nextSongsById[s.id];
    nextSongsById[s.id] = {
      ...(prev || {}),
      ...s,
      prompter_data: s.prompter_data ?? prev?.prompter_data,
    };
    entries.push({
      songId: s.id,
      position: typeof s.position === 'number' ? s.position : idx,
    });
  });

  await writeCachedLiveStageCatalog({
    ...current,
    songsById: nextSongsById,
    setlistSongsBySetlistId: {
      ...current.setlistSongsBySetlistId,
      [setlistId]: entries,
    },
  });
}

export async function upsertSingleLiveSongInBunker(song: any): Promise<void> {
  if (!song?.id) return;
  const current = (await readCachedLiveStageCatalog()) || createEmptyCatalog();
  const prev = current.songsById[song.id];
  await writeCachedLiveStageCatalog({
    ...current,
    songsById: {
      ...current.songsById,
      [song.id]: {
        ...(prev || {}),
        ...song,
        prompter_data: song.prompter_data ?? prev?.prompter_data,
      },
    },
  });
}

export function buildOrderedSongsForSetlistFromCatalog(
  catalog: LiveStageCatalogSnapshot | null,
  setlistId: string
): any[] {
  if (!catalog || !setlistId) return [];
  const entries = catalog.setlistSongsBySetlistId[setlistId] || [];
  return [...entries]
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((entry) => {
      const song = catalog.songsById[entry.songId];
      if (!song) return null;
      return {
        ...song,
        position: entry.position,
      };
    })
    .filter(Boolean);
}

export async function syncLiveSetlistsWithBunker(
  bandId: string,
  _options?: { force?: boolean }
): Promise<{ setlists: any[]; fromCacheOnly: boolean }> {
  const cached = await readCachedLiveStageCatalog();
  const cachedSetlists = cached?.setlists || [];

  if (isBrowserOffline()) {
    return { setlists: cachedSetlists, fromCacheOnly: true };
  }

  try {
    const res = await withTimeout(
      Promise.resolve(
        supabase
          .from('setlists')
          .select('*')
          .eq('band_id', bandId)
          .order('created_at', { ascending: false })
      ),
      5000
    );

    if (!res?.error && Array.isArray(res?.data)) {
      await upsertLiveSetlistsInBunker(res.data);
      return { setlists: res.data, fromCacheOnly: false };
    }
  } catch (err) {
    console.warn('[StageBunker] Fallback offline leyendo setlists cacheados:', err);
  }

  return { setlists: cachedSetlists, fromCacheOnly: true };
}

export async function syncLiveSetlistSongsDeltaWithBunker(
  setlistId: string,
  options?: { forceFullPrompter?: boolean }
): Promise<{ songs: any[]; fromCacheOnly: boolean; updatedCount: number }> {
  const cached = await readCachedLiveStageCatalog();
  const cachedOrdered = buildOrderedSongsForSetlistFromCatalog(cached, setlistId);
  const forceFullPrompter = Boolean(options?.forceFullPrompter);

  if (!setlistId) {
    return { songs: [], fromCacheOnly: true, updatedCount: 0 };
  }

  if (isBrowserOffline()) {
    return { songs: cachedOrdered, fromCacheOnly: true, updatedCount: 0 };
  }

  try {
    // Paso 1: Consulta ultraligera de estructura del setlist + URLs (SIN prompter_data pesado)
    let rawLinks: any[] | null = null;
    const primaryRes: any = await withTimeout(
      Promise.resolve(
        supabase
          .from('setlist_songs')
          .select(
            `
          position,
          song:songs (id, title, foh_mix_url, cue_mix_url, foh_mobile_url, cue_mobile_url)
        `
          )
          .eq('setlist_id', setlistId)
          .order('position', { ascending: true })
      ),
      6000
    );

    if (!primaryRes?.error && Array.isArray(primaryRes?.data)) {
      rawLinks = primaryRes.data;
    } else {
      const fallbackRes: any = await withTimeout(
        Promise.resolve(
          supabase
            .from('setlist_songs')
            .select(
              `
            position,
            song:songs (id, title, foh_mix_url, cue_mix_url)
          `
            )
            .eq('setlist_id', setlistId)
            .order('position', { ascending: true })
        ),
        6000
      );
      if (fallbackRes?.error || !Array.isArray(fallbackRes?.data)) {
        return { songs: cachedOrdered, fromCacheOnly: true, updatedCount: 0 };
      }
      rawLinks = fallbackRes.data;
    }

    const lightList = (rawLinks || [])
      .filter((item) => Boolean(item?.song?.id))
      .map((item) => ({
        position: item.position,
        ...(item.song as any),
      }));

    // Paso 2: Delta Detection — descargar prompter_data únicamente de canciones nuevas, sin prompter_data, o cuyas URLs cambiaron
    const prevSongsById = cached?.songsById || {};
    const idsNeedingPrompter: string[] = [];

    for (const song of lightList) {
      const prev = prevSongsById[song.id];
      const changed =
        forceFullPrompter ||
        !prev ||
        prev.prompter_data === undefined ||
        prev.prompter_data === null ||
        prev.foh_mix_url !== song.foh_mix_url ||
        prev.cue_mix_url !== song.cue_mix_url ||
        prev.foh_mobile_url !== song.foh_mobile_url ||
        prev.cue_mobile_url !== song.cue_mobile_url;

      if (changed) {
        idsNeedingPrompter.push(song.id);
      }
    }

    const freshPrompterById = new Map<string, any>();
    if (idsNeedingPrompter.length > 0) {
      const songsTable: any = supabase.from('songs');
      const selectQuery: any = songsTable.select('id, prompter_data');
      const prompterPromise =
        typeof selectQuery.in === 'function'
          ? selectQuery.in('id', idsNeedingPrompter)
          : typeof selectQuery.eq === 'function'
          ? selectQuery.eq('id', idsNeedingPrompter[0])
          : selectQuery;

      const prompterRes: any = await withTimeout(Promise.resolve(prompterPromise), 8000);
      if (!prompterRes?.error && Array.isArray(prompterRes?.data)) {
        for (const row of prompterRes.data) {
          if (row?.id) {
            freshPrompterById.set(row.id, row.prompter_data);
          }
        }
      }
    }

    const mergedSongs = lightList.map((song) => {
      const prev = prevSongsById[song.id];
      const prompterData = freshPrompterById.has(song.id)
        ? freshPrompterById.get(song.id)
        : prev?.prompter_data;

      return {
        ...(prev || {}),
        ...song,
        prompter_data: prompterData,
      };
    });

    await upsertLiveSetlistSongsInBunker(setlistId, mergedSongs);
    return {
      songs: mergedSongs,
      fromCacheOnly: false,
      updatedCount: idsNeedingPrompter.length,
    };
  } catch (err) {
    console.warn('[StageBunker] Fallback offline leyendo canciones cacheadas:', err);
    return { songs: cachedOrdered, fromCacheOnly: true, updatedCount: 0 };
  }
}

// ============================================================================
// BÓVEDA WAV MASTER POR CHUNKS (CONSOLA EN VIVO OFFLINE 100%)
// ============================================================================
export function computeLiveWavChannelSig(song: any, channel: 'foh' | 'cue'): string {
  if (!song) return '';
  const url =
    channel === 'foh'
      ? (song.foh_mix_url || song.foh_mobile_url || '').trim()
      : (song.cue_mix_url || song.cue_mobile_url || '').trim();
  if (!url) return '';
  const exportedAt = song?.prompter_data?.liveMixMeta?.exportedAt || '';
  const version = song?.prompter_data?.liveMixMeta?.version ?? 0;
  return sha256Hex(`tandu_wav_sig_v1::${channel}::${url}::v:${version}::exp:${exportedAt}`);
}

export async function readLiveWavTrackMeta(
  songId: string
): Promise<LiveWavTrackMeta | undefined> {
  if (!songId) return undefined;
  const db = await openBunkerDb();
  if (db) {
    const row = await idbGet<LiveWavTrackMeta>(db, STORE_WAV_META, songId);
    if (row) {
      memoryWavMetaMap.set(songId, row);
      return row;
    }
  }
  return memoryWavMetaMap.get(songId);
}

export async function readLiveWavBunkerSummary(): Promise<Record<string, LiveWavTrackMeta>> {
  const db = await openBunkerDb();
  const out: Record<string, LiveWavTrackMeta> = {};

  if (db) {
    const all = await idbGetAll<LiveWavTrackMeta>(db, STORE_WAV_META);
    for (const meta of all) {
      if (meta?.songId) {
        memoryWavMetaMap.set(meta.songId, meta);
        out[meta.songId] = meta;
      }
    }
  }

  for (const [songId, meta] of memoryWavMetaMap.entries()) {
    if (!out[songId] || (meta.savedAt && meta.savedAt >= out[songId].savedAt)) {
      out[songId] = meta;
    }
  }

  return out;
}

export async function saveLiveWavChannelToBunker(params: {
  songId: string;
  title: string;
  channel: 'foh' | 'cue';
  buffer: ArrayBuffer;
  urlSig: string;
}): Promise<LiveWavTrackMeta> {
  const { songId, title, channel, buffer, urlSig } = params;
  const db = await openBunkerDb();
  const existing = await readLiveWavTrackMeta(songId);

  const prevChunkCount =
    channel === 'foh' ? existing?.fohChunkCount || 0 : existing?.cueChunkCount || 0;
  const totalBytes = buffer.byteLength;
  const chunkCount = Math.max(1, Math.ceil(totalBytes / LIVE_WAV_CHUNK_BYTES));

  for (let i = 0; i < chunkCount; i++) {
    const start = i * LIVE_WAV_CHUNK_BYTES;
    const end = Math.min(totalBytes, start + LIVE_WAV_CHUNK_BYTES);
    const slice = buffer.slice(start, end);
    const key = `${songId}:${channel}:${i}`;
    const record: StoredWavChunkRecord = { key, buffer: slice };
    memoryWavChunkMap.set(key, record);
    if (db) {
      const ok = await idbPut(db, STORE_WAV_CHUNKS, record);
      if (!ok) {
        throw new Error(`No se pudo escribir el bloque WAV ${i + 1}/${chunkCount} en IndexedDB.`);
      }
    }
  }

  // Limpiar chunks sobrantes si la nueva versión es más corta
  for (let i = chunkCount; i < prevChunkCount; i++) {
    const staleKey = `${songId}:${channel}:${i}`;
    memoryWavChunkMap.delete(staleKey);
    if (db) {
      await idbDelete(db, STORE_WAV_CHUNKS, staleKey);
    }
  }

  const fohBytes = channel === 'foh' ? totalBytes : existing?.fohBytes || 0;
  const cueBytes = channel === 'cue' ? totalBytes : existing?.cueBytes || 0;

  const nextMeta: LiveWavTrackMeta = {
    songId,
    title: title || existing?.title || 'Canción',
    hasFohWav: channel === 'foh' ? true : Boolean(existing?.hasFohWav),
    hasCueWav: channel === 'cue' ? true : Boolean(existing?.hasCueWav),
    fohUrlSig: channel === 'foh' ? urlSig : existing?.fohUrlSig || '',
    cueUrlSig: channel === 'cue' ? urlSig : existing?.cueUrlSig || '',
    fohBytes,
    cueBytes,
    fohChunkCount: channel === 'foh' ? chunkCount : existing?.fohChunkCount || 0,
    cueChunkCount: channel === 'cue' ? chunkCount : existing?.cueChunkCount || 0,
    totalBytes: fohBytes + cueBytes,
    savedAt: new Date().toISOString(),
  };

  memoryWavMetaMap.set(songId, nextMeta);
  if (db) {
    await idbPut(db, STORE_WAV_META, nextMeta);
  }
  return nextMeta;
}

export async function readLiveWavChannelFromBunker(params: {
  songId: string;
  channel: 'foh' | 'cue';
  expectedSig?: string;
  allowStaleWhenOffline?: boolean;
}): Promise<ArrayBuffer | null> {
  const { songId, channel, expectedSig, allowStaleWhenOffline = true } = params;
  if (!songId) return null;

  const meta = await readLiveWavTrackMeta(songId);
  if (!meta) return null;

  const hasChannel = channel === 'foh' ? meta.hasFohWav : meta.hasCueWav;
  const chunkCount = channel === 'foh' ? meta.fohChunkCount : meta.cueChunkCount;
  const totalBytes = channel === 'foh' ? meta.fohBytes : meta.cueBytes;
  const storedSig = channel === 'foh' ? meta.fohUrlSig : meta.cueUrlSig;

  if (!hasChannel || chunkCount <= 0 || totalBytes <= 0) return null;

  if (expectedSig && storedSig && storedSig !== expectedSig) {
    const canServeStale = allowStaleWhenOffline && isBrowserOffline();
    if (!canServeStale) {
      return null;
    }
  }

  const db = await openBunkerDb();
  const out = new Uint8Array(totalBytes);
  let writeOffset = 0;

  for (let i = 0; i < chunkCount; i++) {
    const key = `${songId}:${channel}:${i}`;
    let rec: StoredWavChunkRecord | undefined;
    if (db) {
      rec = await idbGet<StoredWavChunkRecord>(db, STORE_WAV_CHUNKS, key);
    }
    if (!rec) {
      rec = memoryWavChunkMap.get(key);
    }
    if (!rec?.buffer || rec.buffer.byteLength === 0) {
      return null;
    }
    const view = new Uint8Array(rec.buffer);
    if (writeOffset + view.byteLength > out.byteLength) {
      return null;
    }
    out.set(view, writeOffset);
    writeOffset += view.byteLength;
  }

  if (writeOffset !== totalBytes) {
    return null;
  }

  return out.buffer;
}

function looksLikeInvalidHtmlOrJsonResponse(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 16) return true;
  const head = new Uint8Array(buf, 0, Math.min(24, buf.byteLength));
  let idx = 0;
  while (
    idx < head.length &&
    (head[idx] === 0x20 || head[idx] === 0x09 || head[idx] === 0x0a || head[idx] === 0x0d)
  ) {
    idx++;
  }
  if (idx >= head.length) return true;
  const ascii = String.fromCharCode(...Array.from(head.slice(idx, idx + 12))).toLowerCase();
  return (
    ascii.startsWith('<!doc') ||
    ascii.startsWith('<html') ||
    ascii.startsWith('<?xml') ||
    ascii.startsWith('{"error') ||
    ascii.startsWith('{"status')
  );
}

export async function fetchAndCacheLiveWavChannel(params: {
  song: any;
  channel: 'foh' | 'cue';
  url: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  forceRefresh?: boolean;
}): Promise<ArrayBuffer> {
  const { song, channel, url, signal, timeoutMs = 45000, forceRefresh = false } = params;
  const sig = computeLiveWavChannelSig(song, channel);

  // 1. Lectura directa desde IndexedDB Stage Bunker
  if (!forceRefresh && song?.id) {
    const localHit = await readLiveWavChannelFromBunker({
      songId: song.id,
      channel,
      expectedSig: sig,
      allowStaleWhenOffline: true,
    });
    if (localHit && localHit.byteLength > 0) {
      return localHit;
    }
  }

  // 2. Migración transparente desde CacheStorage previo (`tandu-pc-live-wav-v1`) si existía
  if (!forceRefresh && typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(LEGACY_PC_WAV_CACHE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) {
        const legacyArr = await hit.arrayBuffer();
        if (legacyArr.byteLength > 16 && !looksLikeInvalidHtmlOrJsonResponse(legacyArr)) {
          if (song?.id) {
            await saveLiveWavChannelToBunker({
              songId: song.id,
              title: song.title || 'Canción',
              channel,
              buffer: legacyArr,
              urlSig: sig,
            }).catch(() => {});
          }
          return legacyArr;
        }
      }
    } catch {}
  }

  if (isBrowserOffline()) {
    throw new Error('Sin conexión a internet y sin archivo WAV local guardado.');
  }

  // 3. Descarga de red con AbortController y timeout controlado
  const attemptCtrl = new AbortController();
  const onCallerAbort = () => attemptCtrl.abort();
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  const timerId = globalThis.setTimeout(() => attemptCtrl.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      signal: attemptCtrl.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const arr = await res.arrayBuffer();
    if (looksLikeInvalidHtmlOrJsonResponse(arr)) {
      throw new Error('El servidor devolvió una respuesta inválida en lugar de audio.');
    }

    if (song?.id) {
      await saveLiveWavChannelToBunker({
        songId: song.id,
        title: song.title || 'Canción',
        channel,
        buffer: arr,
        urlSig: sig,
      }).catch((saveErr) => {
        console.warn('[StageBunker] No se pudo persistir WAV en IndexedDB:', saveErr);
      });
    }

    return arr;
  } catch (err: any) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timerId);
    signal?.removeEventListener('abort', onCallerAbort);
  }
}

export function evaluateLiveConcertSongShield(
  song: PracticeSongItem | any,
  wavMeta?: LiveWavTrackMeta,
  mp3Meta?: LocalMp3TrackMeta
): LiveConcertSongShield {
  const canSynthRamCue = Number(song?.prompter_data?.bpm) > 0;
  const hasCloudMix = Boolean(
    (song?.foh_mix_url || song?.foh_mobile_url) &&
      (song?.cue_mix_url || song?.cue_mobile_url || canSynthRamCue)
  );

  const expectedWavFohSig = computeLiveWavChannelSig(song, 'foh');
  const expectedWavCueSig = computeLiveWavChannelSig(song, 'cue');
  const hasWavFoh =
    Boolean(wavMeta?.hasFohWav) &&
    (!expectedWavFohSig || !wavMeta?.fohUrlSig || wavMeta.fohUrlSig === expectedWavFohSig);
  const hasWavCue =
    Boolean(wavMeta?.hasCueWav) &&
    (!expectedWavCueSig || !wavMeta?.cueUrlSig || wavMeta.cueUrlSig === expectedWavCueSig);
  const hasLocalWav = hasWavFoh && (hasWavCue || canSynthRamCue);

  const hasLocalMp3 =
    Boolean(mp3Meta?.hasFoh) &&
    (Boolean(mp3Meta?.hasCue) || Boolean(mp3Meta?.cueSynthesizedFallback) || canSynthRamCue);

  if (!hasCloudMix && !hasLocalWav && !hasLocalMp3) {
    return {
      hasMix: false,
      hasLocalWav: false,
      hasLocalMp3: false,
      isProtectedOffline: false,
      shieldTier: 'no_mix',
    };
  }

  if (hasLocalWav) {
    return {
      hasMix: true,
      hasLocalWav: true,
      hasLocalMp3,
      isProtectedOffline: true,
      shieldTier: 'wav_master',
    };
  }

  if (hasLocalMp3) {
    return {
      hasMix: true,
      hasLocalWav: false,
      hasLocalMp3: true,
      isProtectedOffline: true,
      shieldTier: 'mp3_backup',
    };
  }

  return {
    hasMix: true,
    hasLocalWav: false,
    hasLocalMp3: false,
    isProtectedOffline: false,
    shieldTier: 'cloud_only',
  };
}

// ============================================================================
// RESPALDO PERSISTENTE DE VOCES GUÍA (/cues/*.wav) Y STEMS MULTITRACK
// ============================================================================
export async function loadCueBuffersWithLocalBunker(
  audioCtx: BaseAudioContext
): Promise<LoadCueBuffersResult> {
  const networkResult = await loadCueBuffers(audioCtx);
  const db = await openBunkerDb();

  // Guardar en segundo plano los archivos crudos de /cues/*.wav cuando estamos online
  if (networkResult.loadedNames.length > 0 && !isBrowserOffline()) {
    void (async () => {
      let baseUrl = '/';
      try {
        const b = (import.meta as any)?.env?.BASE_URL;
        if (typeof b === 'string' && b.length > 0) baseUrl = b.endsWith('/') ? b : `${b}/`;
      } catch {}

      for (const name of networkResult.loadedNames) {
        const memHit = memoryVoiceCueMap.get(name);
        if (memHit) continue;
        if (db) {
          const idbHit = await idbGet<StoredVoiceCueRecord>(db, STORE_VOICE_CUES, name);
          if (idbHit?.buffer?.byteLength) {
            memoryVoiceCueMap.set(name, idbHit);
            continue;
          }
        }
        try {
          const res = await fetch(`${baseUrl}cues/${name}.wav`);
          if (res.ok) {
            const cType = (res.headers?.get?.('content-type') || '').toLowerCase();
            if (!cType.includes('text/html')) {
              const ab = await res.arrayBuffer();
              if (ab.byteLength >= 44) {
                const rec: StoredVoiceCueRecord = {
                  name,
                  ext: 'wav',
                  buffer: ab,
                  savedAt: new Date().toISOString(),
                };
                memoryVoiceCueMap.set(name, rec);
                if (db) await idbPut(db, STORE_VOICE_CUES, rec);
              }
            }
          }
        } catch {}
      }
    })();
  }

  if (networkResult.loadedNames.length >= CUE_NAMES.length) {
    return networkResult;
  }

  // Rescatar cualquier voz guía faltante desde IndexedDB
  const cueBuffers: CueBuffersMap = { ...networkResult.cueBuffers };
  const cueOffsets: CueOffsetsMap = { ...networkResult.cueOffsets };
  const loadedNames = [...networkResult.loadedNames];
  const remainingFailed: string[] = [];

  for (const name of networkResult.failedNames) {
    let rec = memoryVoiceCueMap.get(name);
    if (!rec && db) {
      rec = await idbGet<StoredVoiceCueRecord>(db, STORE_VOICE_CUES, name);
      if (rec) memoryVoiceCueMap.set(name, rec);
    }

    if (rec?.buffer && rec.buffer.byteLength >= 44) {
      let decoded: AudioBuffer | null = null;
      try {
        decoded = await audioCtx.decodeAudioData(rec.buffer.slice(0));
      } catch {
        decoded = null;
      }
      if (!decoded && rec.ext === 'wav') {
        decoded = parsePcmWavToAudioBuffer(audioCtx, rec.buffer);
      }
      if (decoded && decoded.duration > 0.02) {
        cueBuffers[name] = decoded;
        cueOffsets[name] = 0;
        loadedNames.push(name);
        continue;
      }
    }
    remainingFailed.push(name);
  }

  return {
    cueBuffers,
    cueOffsets,
    loadedNames,
    failedNames: remainingFailed,
  };
}

export async function readCachedSongStemsMeta(songId: string): Promise<any[] | null> {
  if (!songId) return null;
  const key = `meta:${songId}`;
  const db = await openBunkerDb();
  if (db) {
    const rec = await idbGet<{ key: string; rows: any[] }>(db, STORE_STEMS_CACHE, key);
    if (rec && Array.isArray(rec.rows)) {
      memoryStemsCacheMap.set(key, rec.rows);
      return rec.rows;
    }
  }
  return memoryStemsCacheMap.get(key) || null;
}

export async function saveCachedSongStemsMeta(songId: string, rows: any[]): Promise<void> {
  if (!songId || !Array.isArray(rows)) return;
  const key = `meta:${songId}`;
  memoryStemsCacheMap.set(key, rows);
  const db = await openBunkerDb();
  if (db) {
    await idbPut(db, STORE_STEMS_CACHE, { key, rows, savedAt: new Date().toISOString() });
  }
}

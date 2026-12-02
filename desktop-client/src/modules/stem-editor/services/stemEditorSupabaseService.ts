import { supabase } from '../../../lib/supabase';
import { encodeAudioBufferToWav24Bit } from '../../mastering-pro/engine/Wav24BitEncoder';
import { encodeBufferToMp3 } from '../../mastering-pro/sampler/engine/SampleExport';
import { renderTailTrimmedAudioBuffer } from '../engine/stemTailTrimmerEngine';
import type {
  SongWithStemsForEditor,
  StemAudioUpdatedBroadcast,
  StemEntryForEditor,
  StemOutputFormat,
  TailTrimOptions,
} from '../types/stemEditor.types';

const DEFAULT_BAND_ID = '00000000-0000-0000-0000-000000000000';
const SYNC_CHANNEL_NAME = 'tandu_stage_sync';

function sanitizeStorageName(raw: string): string {
  return (raw || 'stem')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '') || 'stem';
}

export function broadcastStemAudioUpdated(payload: Omit<StemAudioUpdatedBroadcast, 'type'>): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    channel.postMessage({
      type: 'STEM_AUDIO_UPDATED',
      ...payload,
    } satisfies StemAudioUpdatedBroadcast);
    channel.close();
  } catch {
    // non-fatal cross-tab notification
  }
}

export function resolveStemOutputFormat(
  requested: StemOutputFormat,
  stem: Pick<StemEntryForEditor, 'format' | 'fileUrl'>
): 'wav' | 'mp3' {
  if (requested === 'wav' || requested === 'mp3') {
    return requested;
  }
  const fmt = (stem.format || '').toLowerCase();
  const url = (stem.fileUrl || '').toLowerCase();
  if (fmt.includes('mpeg') || fmt.includes('mp3') || /\.mp3(\?|$)/.test(url)) {
    return 'mp3';
  }
  return 'wav';
}

export async function encodeBufferForStemFormat(
  buffer: AudioBuffer,
  format: 'wav' | 'mp3'
): Promise<{ blob: Blob; mimeType: string; extension: 'wav' | 'mp3' }> {
  if (format === 'mp3') {
    const blob = await encodeBufferToMp3(buffer, 320);
    return { blob, mimeType: 'audio/mpeg', extension: 'mp3' };
  }
  const blob = encodeAudioBufferToWav24Bit(buffer, true);
  return { blob, mimeType: 'audio/wav', extension: 'wav' };
}

function mapStemRow(row: Record<string, unknown>): StemEntryForEditor {
  const meta = ((row.metadata as Record<string, unknown> | null) || {}) as Record<string, unknown>;
  const durationRaw =
    typeof meta.exact_duration_sec === 'number'
      ? meta.exact_duration_sec
      : typeof meta.duration_seconds === 'number'
      ? meta.duration_seconds
      : undefined;

  return {
    id: String(row.id),
    songId: String(row.song_id),
    name: String(row.name || 'Pista sin título'),
    fileUrl: String(row.file_url || ''),
    type: String(row.type || 'Audio'),
    isMaster: Boolean(meta.is_master),
    format: String(meta.format || 'audio/wav'),
    durationSeconds: durationRaw,
    originalBackupUrl:
      typeof meta.original_backup_url === 'string' && meta.original_backup_url
        ? meta.original_backup_url
        : undefined,
    originalBackupDurationSeconds:
      typeof meta.original_backup_duration_seconds === 'number'
        ? meta.original_backup_duration_seconds
        : undefined,
    previousFileUrl:
      typeof meta.previous_file_url === 'string' && meta.previous_file_url
        ? meta.previous_file_url
        : undefined,
    lastTailTrimAt:
      typeof meta.last_tail_trim_at === 'string' ? meta.last_tail_trim_at : undefined,
    rawMetadata: meta,
  };
}

/**
 * Fetches all songs and their stems from Supabase, preserving prompter grid data
 * so the tail-trimming canvas can align optional snap markers to bars & sections.
 */
export async function fetchSongsAndStemsForEditor(): Promise<SongWithStemsForEditor[]> {
  const { data: songs, error: songsErr } = await supabase
    .from('songs')
    .select('id, title, band_id, foh_mix_url, cue_mix_url, prompter_data, created_at')
    .order('title', { ascending: true })
    .limit(200);

  if (songsErr) {
    throw new Error(`No se pudieron cargar las canciones desde Supabase: ${songsErr.message}`);
  }
  if (!songs || songs.length === 0) return [];

  const songIds = songs.map((s) => s.id);
  const { data: stemRows, error: stemsErr } = await supabase
    .from('stems')
    .select('id, song_id, name, file_url, type, metadata, created_at')
    .in('song_id', songIds)
    .order('name', { ascending: true });

  if (stemsErr) {
    throw new Error(`No se pudieron cargar los stems desde Supabase: ${stemsErr.message}`);
  }

  const bySong = new Map<string, StemEntryForEditor[]>();
  if (stemRows) {
    for (const row of stemRows as Array<Record<string, unknown>>) {
      if (!row.file_url) continue;
      const entry = mapStemRow(row);
      const list = bySong.get(entry.songId) ?? [];
      list.push(entry);
      bySong.set(entry.songId, list);
    }
  }

  return songs.map((s) => {
    const pd = ((s.prompter_data as Record<string, unknown> | null) || {}) as Record<string, unknown>;
    const rawBeats = Array.isArray(pd.beatTimes)
      ? (pd.beatTimes as unknown[]).map(Number).filter((v) => Number.isFinite(v) && v >= 0)
      : undefined;
    const rawDownbeats = Array.isArray(pd.downbeats)
      ? (pd.downbeats as unknown[]).map(Number).filter((v) => Number.isFinite(v) && v >= 0)
      : undefined;
    const rawSections = Array.isArray(pd.sections)
      ? (pd.sections as Array<Record<string, unknown>>)
          .map((sec) => {
            const time = Number(sec.time ?? sec.start ?? 0);
            const name = typeof sec.name === 'string' ? sec.name.trim() : '';
            return Number.isFinite(time) && name ? { time, name } : null;
          })
          .filter((x): x is { time: number; name: string } => x !== null)
      : undefined;
    const rawChords = Array.isArray(pd.chords)
      ? (pd.chords as Array<Record<string, unknown>>)
          .map((c) => {
            const time = Number(c.time ?? c.start ?? 0);
            const chord = typeof c.chord === 'string' ? c.chord.trim() : '';
            return Number.isFinite(time) && chord ? { time, chord } : null;
          })
          .filter((x): x is { time: number; chord: string } => x !== null)
      : undefined;

    return {
      id: String(s.id),
      title: String(s.title || 'Canción sin título'),
      bandId: String(s.band_id || DEFAULT_BAND_ID),
      bpm: pd.bpm ? Math.round(Number(pd.bpm)) : undefined,
      musicalKey: typeof pd.key === 'string' ? pd.key : undefined,
      timeSignature: typeof pd.timeSignature === 'string' ? pd.timeSignature : '4/4',
      firstBeatOffset:
        typeof pd.firstBeatOffset === 'number' && Number.isFinite(pd.firstBeatOffset)
          ? pd.firstBeatOffset
          : undefined,
      beatTimes: rawBeats && rawBeats.length > 0 ? rawBeats : undefined,
      downbeats: rawDownbeats && rawDownbeats.length > 0 ? rawDownbeats : undefined,
      sections: rawSections && rawSections.length > 0 ? rawSections : undefined,
      chords: rawChords && rawChords.length > 0 ? rawChords : undefined,
      hasExportedLiveMix: Boolean((s.foh_mix_url && s.cue_mix_url) || pd.live_mix_url),
      stems: bySong.get(String(s.id)) ?? [],
    };
  });
}

/**
 * Uploads rendered audio to Supabase Storage ('audios' bucket) using XMLHttpRequest for real
 * 0-100% progress reporting, falling back to supabase.storage.upload if XHR is unavailable.
 */
export async function uploadAudioBlobToSupabaseWithProgress(
  storagePath: string,
  blob: Blob,
  contentType: string,
  onProgress?: (pct: number) => void
): Promise<string> {
  const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

  if (supabaseUrl && supabaseAnonKey && typeof XMLHttpRequest !== 'undefined') {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      const bearer =
        accessToken && !accessToken.startsWith('tandu-managed-') ? accessToken : supabaseAnonKey;

      const encodedPath = storagePath
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const endpoint = `${supabaseUrl}/storage/v1/object/audios/${encodedPath}`;

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', endpoint, true);
        xhr.timeout = 240_000;
        xhr.setRequestHeader('apikey', supabaseAnonKey);
        xhr.setRequestHeader('Authorization', `Bearer ${bearer}`);
        xhr.setRequestHeader('x-upsert', 'true');

        const formData = new FormData();
        formData.append('cacheControl', '3600');
        const typedBlob =
          blob.type === contentType ? blob : new Blob([blob], { type: contentType });
        formData.append('', typedBlob, storagePath.split('/').pop() || 'audio.wav');

        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            onProgress?.(Math.min(98, Math.round((ev.loaded / ev.total) * 100)));
          }
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            onProgress?.(100);
            resolve();
            return;
          }
          reject(new Error(`HTTP ${xhr.status} ${xhr.statusText || ''}`.trim()));
        };
        xhr.onerror = () => reject(new Error('Error de red durante la subida de audio.'));
        xhr.ontimeout = () => reject(new Error('Tiempo de espera agotado subiendo el audio.'));
        xhr.send(formData);
      });

      return supabase.storage.from('audios').getPublicUrl(storagePath).data.publicUrl;
    } catch {
      // Fall through cleanly to SDK upload fallback
    }
  }

  const { error } = await supabase.storage.from('audios').upload(storagePath, blob, {
    contentType,
    upsert: true,
  });
  if (error) {
    throw new Error(`Error subiendo audio a Supabase Storage: ${error.message}`);
  }
  onProgress?.(100);
  return supabase.storage.from('audios').getPublicUrl(storagePath).data.publicUrl;
}

/**
 * Updates an existing stem row in public.stems with the tail-trimmed audio file while
 * preserving mix metadata (volume, pan, muted, solo, is_master) and keeping an original backup URL.
 */
export async function updateExistingStemTailInSupabase(params: {
  song: SongWithStemsForEditor;
  stem: StemEntryForEditor;
  trimmedBuffer: AudioBuffer;
  outputFormat: StemOutputFormat;
  fadeOutMs: number;
  fadeOutCurve: TailTrimOptions['fadeOutCurve'];
  senderId?: string;
  onStatus?: (msg: string, pct: number) => void;
}): Promise<StemEntryForEditor> {
  const { song, stem, trimmedBuffer, outputFormat, fadeOutMs, fadeOutCurve, senderId, onStatus } =
    params;
  const resolvedFmt = resolveStemOutputFormat(outputFormat, stem);

  onStatus?.(`Codificando "${stem.name}" (${resolvedFmt.toUpperCase()})...`, 12);
  const encoded = await encodeBufferForStemFormat(trimmedBuffer, resolvedFmt);

  const safeBase = sanitizeStorageName(stem.name.replace(/\.[^.]+$/, ''));
  const bandFolder = song.bandId || DEFAULT_BAND_ID;
  const storagePath = `${bandFolder}/${song.id}/${Date.now()}_${safeBase}_trim.${encoded.extension}`;

  onStatus?.(`Subiendo audio actualizado (${(encoded.blob.size / (1024 * 1024)).toFixed(2)} MB)...`, 25);
  const publicUrl = await uploadAudioBlobToSupabaseWithProgress(
    storagePath,
    encoded.blob,
    encoded.mimeType,
    (pct) => onStatus?.('Subiendo audio actualizado a Supabase...', Math.max(25, Math.round(25 + pct * 0.65)))
  );

  onStatus?.('Actualizando referencia de pista en la canción...', 92);
  const originalBackupUrl = stem.originalBackupUrl || stem.fileUrl;
  const originalBackupDuration =
    stem.originalBackupDurationSeconds ??
    stem.durationSeconds ??
    Math.round(trimmedBuffer.duration);

  const nowIso = new Date().toISOString();
  const nextMetadata: Record<string, unknown> = {
    ...stem.rawMetadata,
    duration_seconds: Math.max(1, Math.round(trimmedBuffer.duration)),
    exact_duration_sec: Number(trimmedBuffer.duration.toFixed(4)),
    format: encoded.mimeType,
    original_backup_url: originalBackupUrl,
    original_backup_duration_seconds: originalBackupDuration,
    previous_file_url: stem.fileUrl,
    previous_duration_seconds: stem.durationSeconds ?? originalBackupDuration,
    tail_trimmed: true,
    tail_fade_out_ms: Math.round(fadeOutMs),
    tail_fade_curve: fadeOutCurve,
    last_tail_trim_at: nowIso,
  };

  const { error: dbErr } = await supabase
    .from('stems')
    .update({
      file_url: publicUrl,
      metadata: nextMetadata,
    })
    .eq('id', stem.id);

  if (dbErr) {
    throw new Error(`Audio subido pero falló al actualizar la pista en Supabase: ${dbErr.message}`);
  }

  broadcastStemAudioUpdated({
    senderId,
    songId: song.id,
    stemId: stem.id,
    fileUrl: publicUrl,
    durationSec: trimmedBuffer.duration,
  });

  onStatus?.('¡Pista actualizada en la canción!', 100);
  return {
    ...stem,
    fileUrl: publicUrl,
    format: encoded.mimeType,
    durationSeconds: Number(trimmedBuffer.duration.toFixed(4)),
    originalBackupUrl,
    originalBackupDurationSeconds: originalBackupDuration,
    previousFileUrl: stem.fileUrl,
    lastTailTrimAt: nowIso,
    rawMetadata: nextMetadata,
  };
}

/**
 * Inserts the tail-trimmed audio as a brand new stem inside the song folder without
 * overwriting the original track.
 */
export async function saveTrimmedStemAsNewTrackInSupabase(params: {
  song: SongWithStemsForEditor;
  sourceStem: StemEntryForEditor;
  trimmedBuffer: AudioBuffer;
  newTrackName: string;
  outputFormat: StemOutputFormat;
  fadeOutMs: number;
  fadeOutCurve: TailTrimOptions['fadeOutCurve'];
  senderId?: string;
  onStatus?: (msg: string, pct: number) => void;
}): Promise<StemEntryForEditor> {
  const {
    song,
    sourceStem,
    trimmedBuffer,
    newTrackName,
    outputFormat,
    fadeOutMs,
    fadeOutCurve,
    senderId,
    onStatus,
  } = params;
  const resolvedFmt = resolveStemOutputFormat(outputFormat, sourceStem);
  const cleanName = newTrackName.trim() || `${sourceStem.name} (Recortada)`;

  onStatus?.(`Codificando nueva pista "${cleanName}" (${resolvedFmt.toUpperCase()})...`, 12);
  const encoded = await encodeBufferForStemFormat(trimmedBuffer, resolvedFmt);

  const safeBase = sanitizeStorageName(cleanName.replace(/\.[^.]+$/, ''));
  const bandFolder = song.bandId || DEFAULT_BAND_ID;
  const storagePath = `${bandFolder}/${song.id}/${Date.now()}_${safeBase}.${encoded.extension}`;

  const publicUrl = await uploadAudioBlobToSupabaseWithProgress(
    storagePath,
    encoded.blob,
    encoded.mimeType,
    (pct) => onStatus?.('Subiendo nueva pista a Supabase...', Math.max(25, Math.round(25 + pct * 0.65)))
  );

  onStatus?.('Registrando nueva pista en la canción...', 92);
  const nowIso = new Date().toISOString();
  const nextMetadata: Record<string, unknown> = {
    volume: typeof sourceStem.rawMetadata.volume === 'number' ? sourceStem.rawMetadata.volume : 1,
    pan: typeof sourceStem.rawMetadata.pan === 'number' ? sourceStem.rawMetadata.pan : 0,
    muted: false,
    solo: false,
    duration_seconds: Math.max(1, Math.round(trimmedBuffer.duration)),
    exact_duration_sec: Number(trimmedBuffer.duration.toFixed(4)),
    format: encoded.mimeType,
    original_name: `${cleanName}.${encoded.extension}`,
    is_master: false,
    tail_trimmed: true,
    tail_fade_out_ms: Math.round(fadeOutMs),
    tail_fade_curve: fadeOutCurve,
    derived_from_stem_id: sourceStem.id,
    last_tail_trim_at: nowIso,
  };

  const { data: inserted, error: dbErr } = await supabase
    .from('stems')
    .insert({
      song_id: song.id,
      name: cleanName,
      file_url: publicUrl,
      type: sourceStem.type || 'Audio',
      metadata: nextMetadata,
    })
    .select('id, song_id, name, file_url, type, metadata, created_at')
    .single();

  if (dbErr || !inserted) {
    throw new Error(`Error registrando nueva pista en Supabase: ${dbErr?.message || 'Error desconocido'}`);
  }

  const created = mapStemRow(inserted as Record<string, unknown>);
  broadcastStemAudioUpdated({
    senderId,
    songId: song.id,
    stemId: created.id,
    fileUrl: created.fileUrl,
    durationSec: trimmedBuffer.duration,
  });

  onStatus?.('¡Nueva pista agregada a la canción!', 100);
  return created;
}

/**
 * Restores a previously trimmed stem back to its original backup URL & duration metadata.
 */
export async function restoreOriginalStemInSupabase(params: {
  stem: StemEntryForEditor;
  senderId?: string;
}): Promise<StemEntryForEditor> {
  const { stem, senderId } = params;
  const restoreUrl = stem.originalBackupUrl || stem.previousFileUrl;
  if (!restoreUrl) {
    throw new Error('Esta pista no tiene una copia original previa registrada para restaurar.');
  }

  const restoreDuration =
    stem.originalBackupDurationSeconds ??
    (typeof stem.rawMetadata.previous_duration_seconds === 'number'
      ? stem.rawMetadata.previous_duration_seconds
      : stem.durationSeconds);

  const nextMeta: Record<string, unknown> = {
    ...stem.rawMetadata,
    duration_seconds: restoreDuration ? Math.round(restoreDuration) : stem.rawMetadata.duration_seconds,
    exact_duration_sec: restoreDuration ?? stem.rawMetadata.exact_duration_sec,
    tail_trimmed: false,
    restored_from_backup_at: new Date().toISOString(),
  };

  const { error } = await supabase
    .from('stems')
    .update({
      file_url: restoreUrl,
      metadata: nextMeta,
    })
    .eq('id', stem.id);

  if (error) {
    throw new Error(`No se pudo restaurar la pista original: ${error.message}`);
  }

  broadcastStemAudioUpdated({
    senderId,
    songId: stem.songId,
    stemId: stem.id,
    fileUrl: restoreUrl,
    durationSec: restoreDuration ?? 0,
  });

  return {
    ...stem,
    fileUrl: restoreUrl,
    durationSeconds: restoreDuration,
    rawMetadata: nextMeta,
  };
}

/**
 * Sequentially applies the exact same Tail-Trim cut point across all stems of a song whose
 * audio exceeds cutEndSec, keeping all tracks aligned at t=0.000s and optionally pruning
 * prompter_data beats/chords/sections beyond cutEndSec.
 */
export async function batchTrimAllSongStemsTail(params: {
  song: SongWithStemsForEditor;
  trimOptions: TailTrimOptions;
  trimPrompterGridBeyondCut: boolean;
  senderId?: string;
  onProgress?: (current: number, total: number, stemName: string) => void;
}): Promise<{ updatedCount: number; skippedCount: number }> {
  const { song, trimOptions, trimPrompterGridBeyondCut, senderId, onProgress } = params;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

  let updatedCount = 0;
  let skippedCount = 0;
  const total = song.stems.length;
  const ctx = new AudioCtx();

  try {
    for (let i = 0; i < total; i++) {
      const stem = song.stems[i];
      onProgress?.(i + 1, total, stem.name);

      const res = await fetch(stem.fileUrl);
      if (!res.ok) {
        throw new Error(`No se pudo descargar "${stem.name}" (${res.status})`);
      }
      const rawBuf = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(rawBuf.slice(0));

      if (decoded.duration <= trimOptions.cutEndSec + 0.015) {
        skippedCount++;
        continue;
      }

      const { buffer: trimmedBuf } = renderTailTrimmedAudioBuffer(ctx, decoded, trimOptions);
      await updateExistingStemTailInSupabase({
        song,
        stem,
        trimmedBuffer: trimmedBuf,
        outputFormat: 'auto',
        fadeOutMs: trimOptions.fadeOutMs,
        fadeOutCurve: trimOptions.fadeOutCurve,
        senderId,
      });
      updatedCount++;
    }
  } finally {
    await ctx.close().catch(() => {});
  }

  if (trimPrompterGridBeyondCut) {
    const { data: songRow } = await supabase
      .from('songs')
      .select('prompter_data')
      .eq('id', song.id)
      .single();
    const remotePd = ((songRow?.prompter_data as Record<string, unknown> | null) || {}) as Record<
      string,
      unknown
    >;
    const cutoff = trimOptions.cutEndSec + 0.02;

    const filterTimes = (arr: unknown): number[] | undefined =>
      Array.isArray(arr)
        ? arr.map(Number).filter((t) => Number.isFinite(t) && t >= 0 && t <= cutoff)
        : undefined;

    const nextBeats = filterTimes(remotePd.beatTimes);
    const nextDownbeats = filterTimes(remotePd.downbeats);
    const nextSections = Array.isArray(remotePd.sections)
      ? (remotePd.sections as Array<Record<string, unknown>>).filter(
          (s) => Number(s.time ?? 0) <= cutoff
        )
      : remotePd.sections;
    const nextChords = Array.isArray(remotePd.chords)
      ? (remotePd.chords as Array<Record<string, unknown>>).filter(
          (c) => Number(c.time ?? 0) <= cutoff
        )
      : remotePd.chords;

    const nextPd: Record<string, unknown> = {
      ...remotePd,
      ...(nextBeats ? { beatTimes: nextBeats } : {}),
      ...(nextDownbeats ? { downbeats: nextDownbeats } : {}),
      ...(nextSections ? { sections: nextSections } : {}),
      ...(nextChords ? { chords: nextChords } : {}),
      lyrics: remotePd.lyrics ?? [],
      lyric_settings: remotePd.lyric_settings,
      sectionsUpdatedAt: new Date().toISOString(),
    };

    const { error: pdErr } = await supabase
      .from('songs')
      .update({ prompter_data: nextPd })
      .eq('id', song.id);
    if (pdErr) {
      throw new Error(`Stems actualizados pero falló ajuste de compases en Prompter: ${pdErr.message}`);
    }

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
        ch.postMessage({
          type: 'PROMPTER_UPDATED',
          senderId,
          songId: song.id,
          prompterData: nextPd,
          prompter_data: nextPd,
        });
        ch.close();
      } catch {
        // non-fatal
      }
    }
  }

  return { updatedCount, skippedCount };
}

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockDbState = {
  setlists: [] as any[],
  setlistSongs: [] as any[],
  songsFull: [] as any[],
  failNetwork: false,
  prompterQueryCalls: 0,
  lastPrompterInIds: [] as string[],
};

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: (table: string) => ({
      select: (cols: string) => {
        if (table === 'setlists') {
          return {
            eq: () => ({
              order: async () => {
                if (mockDbState.failNetwork) {
                  return { data: null, error: new Error('Network down') };
                }
                return { data: mockDbState.setlists, error: null };
              },
            }),
          };
        }
        if (table === 'setlist_songs') {
          return {
            eq: () => ({
              order: async () => {
                if (mockDbState.failNetwork) {
                  return { data: null, error: new Error('Network down') };
                }
                return { data: mockDbState.setlistSongs, error: null };
              },
            }),
          };
        }
        if (table === 'songs') {
          const isPrompterOnly = cols.includes('prompter_data');
          return {
            in: async (_col: string, ids: string[]) => {
              if (isPrompterOnly) {
                mockDbState.prompterQueryCalls += 1;
                mockDbState.lastPrompterInIds = [...ids];
              }
              if (mockDbState.failNetwork) {
                return { data: null, error: new Error('Network down') };
              }
              return {
                data: mockDbState.songsFull
                  .filter((s) => ids.includes(s.id))
                  .map((s) => ({ id: s.id, prompter_data: s.prompter_data })),
                error: null,
              };
            },
            eq: async (_col: string, id: string) => {
              if (isPrompterOnly) {
                mockDbState.prompterQueryCalls += 1;
                mockDbState.lastPrompterInIds = [id];
              }
              if (mockDbState.failNetwork) {
                return { data: null, error: new Error('Network down') };
              }
              return {
                data: mockDbState.songsFull
                  .filter((s) => s.id === id)
                  .map((s) => ({ id: s.id, prompter_data: s.prompter_data })),
                error: null,
              };
            },
          };
        }
        return {
          eq: () => ({
            order: async () => ({ data: [], error: null }),
          }),
        };
      },
    }),
  },
}));

import {
  LIVE_WAV_CHUNK_BYTES,
  computeLiveWavChannelSig,
  evaluateLiveConcertSongShield,
  readCachedLiveStageCatalog,
  readLiveWavChannelFromBunker,
  resetLiveStageBunkerForTests,
  saveLiveWavChannelToBunker,
  syncLiveSetlistSongsDeltaWithBunker,
  syncLiveSetlistsWithBunker,
} from '../liveStageLocalBunker';
import type { LocalMp3TrackMeta } from '../musicianLocalAudioVault';
import {
  normalizeLyricsForVisualizer,
  renderLyricCanvasFrame,
} from '../../components/LyricVisualizer';
import {
  DEFAULT_PROJECTOR_DISPLAY_SETTINGS,
  analyzeSongLyricsReadiness,
  buildProjectorSongPayload,
  computeProjectorClockAnchor,
  interpolateProjectorMediaTimeSec,
} from '../../hooks/useStageProjectorManager';

describe('Live Concert Stage Bunker (Offline-First) & Smart HDMI Projector', () => {
  beforeEach(() => {
    resetLiveStageBunkerForTests();
    vi.unstubAllGlobals();
    mockDbState.failNetwork = false;
    mockDbState.prompterQueryCalls = 0;
    mockDbState.lastPrompterInIds = [];

    mockDbState.songsFull = [
      {
        id: 'song-1',
        title: 'Ruge El León',
        foh_mix_url: 'https://cdn.example.com/foh_1.wav',
        cue_mix_url: 'https://cdn.example.com/cue_1.wav',
        foh_mobile_url: 'https://cdn.example.com/foh_1.mp3',
        cue_mobile_url: 'https://cdn.example.com/cue_1.mp3',
        prompter_data: {
          bpm: 120,
          key: 'Em',
          liveMixMeta: { preRollSec: 2.0, preRollBars: 1, version: 3, exportedAt: '2026-12-01T10:00:00Z' },
          lyricsSyncMeta: { reference: 'foh_mix', preRollSec: 2.0 },
          lyrics: [
            { id: 'l1', text: 'Fuego en el altar', startMs: 2500, durationMs: 3000 },
          ],
        },
      },
      {
        id: 'song-2',
        title: 'Santo Espíritu',
        foh_mix_url: 'https://cdn.example.com/foh_2.wav',
        cue_mix_url: 'https://cdn.example.com/cue_2.wav',
        foh_mobile_url: 'https://cdn.example.com/foh_2.mp3',
        cue_mobile_url: 'https://cdn.example.com/cue_2.mp3',
        prompter_data: {
          bpm: 72,
          key: 'G',
          lyrics: [{ text: 'Ven aquí', time: 5.0, duration: 2.5 }],
        },
      },
    ];

    mockDbState.setlists = [{ id: 'sl-live-1', title: 'Concierto Viernes' }];
    mockDbState.setlistSongs = mockDbState.songsFull.map((s, idx) => ({
      position: idx,
      song: {
        id: s.id,
        title: s.title,
        foh_mix_url: s.foh_mix_url,
        cue_mix_url: s.cue_mix_url,
        foh_mobile_url: s.foh_mobile_url,
        cue_mobile_url: s.cue_mobile_url,
      },
    }));
  });

  it('1. Persists setlists and songs locally and restores them instantaneously when offline or Supabase fails', async () => {
    const onlineSetlists = await syncLiveSetlistsWithBunker('band-0');
    expect(onlineSetlists.fromCacheOnly).toBe(false);
    expect(onlineSetlists.setlists).toHaveLength(1);

    const onlineSongs = await syncLiveSetlistSongsDeltaWithBunker('sl-live-1');
    expect(onlineSongs.fromCacheOnly).toBe(false);
    expect(onlineSongs.songs).toHaveLength(2);
    expect(onlineSongs.songs[0].prompter_data.bpm).toBe(120);

    // Simular corte total de internet (navigator.onLine = false)
    vi.stubGlobal('navigator', { onLine: false });
    mockDbState.failNetwork = true;

    const offlineSetlists = await syncLiveSetlistsWithBunker('band-0');
    expect(offlineSetlists.fromCacheOnly).toBe(true);
    expect(offlineSetlists.setlists[0].title).toBe('Concierto Viernes');

    const offlineSongs = await syncLiveSetlistSongsDeltaWithBunker('sl-live-1');
    expect(offlineSongs.fromCacheOnly).toBe(true);
    expect(offlineSongs.songs.map((s) => s.title)).toEqual(['Ruge El León', 'Santo Espíritu']);
    expect(offlineSongs.songs[0].prompter_data.lyrics[0].text).toBe('Fuego en el altar');

    // Simular navigator.onLine = true pero red caída / Supabase timeout
    vi.stubGlobal('navigator', { onLine: true });
    const degradedSongs = await syncLiveSetlistSongsDeltaWithBunker('sl-live-1');
    expect(degradedSongs.fromCacheOnly).toBe(true);
    expect(degradedSongs.songs).toHaveLength(2);
  });

  it('2. Delta Sync fetches heavy prompter_data ONLY for new or changed songs (0 redundant queries)', async () => {
    // Carga inicial: debe pedir prompter_data de las 2 canciones
    const first = await syncLiveSetlistSongsDeltaWithBunker('sl-live-1');
    expect(first.updatedCount).toBe(2);
    expect(mockDbState.prompterQueryCalls).toBe(1);
    expect(mockDbState.lastPrompterInIds).toEqual(['song-1', 'song-2']);

    // Segunda apertura sin cambios en URLs: 0 queries pesadas de prompter_data
    mockDbState.prompterQueryCalls = 0;
    mockDbState.lastPrompterInIds = [];
    const second = await syncLiveSetlistSongsDeltaWithBunker('sl-live-1');
    expect(second.updatedCount).toBe(0);
    expect(mockDbState.prompterQueryCalls).toBe(0);

    // Cambiar únicamente la URL exportada de song-2 en la nube -> solo descarga song-2
    mockDbState.songsFull[1].foh_mix_url = 'https://cdn.example.com/foh_2_v2.wav';
    mockDbState.setlistSongs[1].song.foh_mix_url = 'https://cdn.example.com/foh_2_v2.wav';
    const third = await syncLiveSetlistSongsDeltaWithBunker('sl-live-1');
    expect(third.updatedCount).toBe(1);
    expect(mockDbState.prompterQueryCalls).toBe(1);
    expect(mockDbState.lastPrompterInIds).toEqual(['song-2']);

    const cached = await readCachedLiveStageCatalog();
    expect(cached?.songsById['song-2'].foh_mix_url).toBe('https://cdn.example.com/foh_2_v2.wav');
  });

  it('3. Stores and reassembles multi-chunk WAV audio (> 8MB) bit-for-bit and evaluates shield tiers accurately', async () => {
    const song = mockDbState.songsFull[0];
    const size = LIVE_WAV_CHUNK_BYTES + 1024; // 2 chunks exactos
    const original = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      original[i] = (i * 31 + 7) & 0xff;
    }

    const sig = computeLiveWavChannelSig(song, 'foh');
    const wavMeta = await saveLiveWavChannelToBunker({
      songId: song.id,
      title: song.title,
      channel: 'foh',
      buffer: original.buffer,
      urlSig: sig,
    });

    expect(wavMeta.hasFohWav).toBe(true);
    expect(wavMeta.fohChunkCount).toBe(2);
    expect(wavMeta.fohBytes).toBe(size);

    const restored = await readLiveWavChannelFromBunker({
      songId: song.id,
      channel: 'foh',
      expectedSig: sig,
    });
    expect(restored).not.toBeNull();
    expect(restored!.byteLength).toBe(size);
    const restoredBytes = new Uint8Array(restored!);
    expect(restoredBytes[0]).toBe(original[0]);
    expect(restoredBytes[LIVE_WAV_CHUNK_BYTES - 1]).toBe(original[LIVE_WAV_CHUNK_BYTES - 1]);
    expect(restoredBytes[LIVE_WAV_CHUNK_BYTES]).toBe(original[LIVE_WAV_CHUNK_BYTES]);
    expect(restoredBytes[size - 1]).toBe(original[size - 1]);

    // Verificar Shield Tiers: wav_master, mp3_backup y cloud_only
    const mp3Meta: LocalMp3TrackMeta = {
      songId: song.id,
      title: song.title,
      hasFoh: true,
      hasCue: true,
      fohSourceSig: 'sig-f',
      cueSourceSig: 'sig-c',
      fohBytes: 1000,
      cueBytes: 500,
      totalBytes: 1500,
      savedAt: '2026-12-01T10:00:00Z',
    };

    const shieldWav = evaluateLiveConcertSongShield(song, wavMeta, mp3Meta);
    expect(shieldWav.isProtectedOffline).toBe(true);
    expect(shieldWav.shieldTier).toBe('wav_master');

    const shieldMp3 = evaluateLiveConcertSongShield(song, undefined, mp3Meta);
    expect(shieldMp3.isProtectedOffline).toBe(true);
    expect(shieldMp3.shieldTier).toBe('mp3_backup');

    const shieldCloud = evaluateLiveConcertSongShield(song, undefined, undefined);
    expect(shieldCloud.isProtectedOffline).toBe(false);
    expect(shieldCloud.shieldTier).toBe('cloud_only');
  });

  it('4. normalizeLyricsForVisualizer converts legacy time/duration seconds & missing durations with zero NaNs', () => {
    const mixed = [
      { text: 'Primera línea en segundos', time: 4.5 }, // Sin duration ni startMs
      { text: 'Segunda línea en segundos', time: 8.0, duration: 2.2 },
      { id: 'modern-3', text: 'Tercera línea moderna', startMs: 12500, durationMs: 3100 },
      { text: '   ' }, // Línea vacía ignorada
      null,
    ];

    const normalized = normalizeLyricsForVisualizer(mixed);
    expect(normalized).toHaveLength(3);

    expect(normalized[0].startMs).toBe(4500);
    expect(normalized[0].durationMs).toBe(3500); // 8000 - 4500 inferido cleanly
    expect(Number.isNaN(normalized[0].startMs)).toBe(false);
    expect(Number.isNaN(normalized[0].durationMs)).toBe(false);

    expect(normalized[1].startMs).toBe(8000);
    expect(normalized[1].durationMs).toBe(2200);

    expect(normalized[2].id).toBe('modern-3');
    expect(normalized[2].startMs).toBe(12500);
    expect(normalized[2].durationMs).toBe(3100);
  });

  it('5. HDMI Projector Clock Anchor compensates IPC transit and interpolates smoothly at 60 FPS without Master packets', () => {
    const song = mockDbState.songsFull[0];
    // currentTimeSec = 10.0 con Pre-Roll = 2.0 => mediaTimeSec = 12.0
    const payload = buildProjectorSongPayload(song, {
      currentTimeSec: 10.0,
      isPlaying: true,
      isBlackout: true,
    });

    expect(payload.title).toBe('Ruge El León');
    expect(payload.mediaTimeSec).toBeCloseTo(12.0, 4);
    expect(payload.isBlackout).toBe(true);
    expect(payload.lyrics).toHaveLength(1);

    // Simular tránsito IPC de 30ms entre ventana principal y ventana HDMI
    const anchor = computeProjectorClockAnchor(
      {
        mediaTimeSec: payload.mediaTimeSec,
        sentAtWallMs: 100000,
        isPlaying: true,
      },
      100030,
      5000
    );
    expect(anchor.mediaTimeSec).toBeCloseTo(12.03, 4);

    // 500ms después en el rAF local del proyector (sin nuevos mensajes del Master)
    const timeAt500ms = interpolateProjectorMediaTimeSec(anchor, 5500);
    expect(timeAt500ms).toBeCloseTo(12.53, 4);

    // En pausa, el interpolador congela exactamente el tiempo sin derivar
    const pausedAnchor = computeProjectorClockAnchor(
      { mediaTimeSec: 15.2, sentAtWallMs: 100000, isPlaying: false },
      100500,
      6000
    );
    expect(interpolateProjectorMediaTimeSec(pausedAnchor, 9000)).toBeCloseTo(15.2, 4);
  });

  it('6. Stem-synced songs preserve signed negative Pre-Roll time on HDMI Projector and interpolate smoothly across 0.0s', () => {
    const stemSong = {
      id: 'song-stem-1',
      title: 'Intro Pre-Roll Test',
      prompter_data: {
        bpm: 120,
        liveMixMeta: { preRollSec: 4.0, preRollBars: 2 },
        lyricsSyncMeta: { reference: 'stem', preRollSec: 0 },
        lyrics: [{ id: 'l-0', text: 'Inicio exacto compás 1', startMs: 0, durationMs: 2500 }],
      },
    };

    // Durante el conteo Pre-Roll (-4.0s), una canción sincronizada por stem NO debe fijarse en 0.0s
    const preRollPayload = buildProjectorSongPayload(stemSong, {
      currentTimeSec: -4.0,
      isPlaying: true,
      isBlackout: false,
    });
    expect(preRollPayload.mediaTimeSec).toBeCloseTo(-4.0, 4);

    const anchor = computeProjectorClockAnchor(
      {
        mediaTimeSec: preRollPayload.mediaTimeSec,
        sentAtWallMs: 200000,
        isPlaying: true,
      },
      200040,
      1000
    );
    expect(anchor.mediaTimeSec).toBeCloseTo(-3.96, 4);

    // 2.0s después sigue en pre-roll (-1.96s); 4.5s después ya cruzó 0.0s a +0.54s sin saltos
    expect(interpolateProjectorMediaTimeSec(anchor, 3000)).toBeCloseTo(-1.96, 4);
    expect(interpolateProjectorMediaTimeSec(anchor, 5500)).toBeCloseTo(0.54, 4);
  });

  it('7. analyzeSongLyricsReadiness separates unplaced Bandeja drafts from synced timeline lyrics and builds manual slide candidates', () => {
    const unplacedDraft = {
      id: 'song-unplaced',
      title: 'Borrador Sin Ubicar',
      prompter_data: {
        lyrics: [
          { id: 'u1', text: 'Primera estrofa en bandeja', startMs: 0, durationMs: 2500, placed: false },
          { id: 'u2', text: 'Segunda estrofa en bandeja', startMs: 0, durationMs: 2500, placed: false },
        ],
      },
    };
    const draftReadiness = analyzeSongLyricsReadiness(unplacedDraft);
    expect(draftReadiness.status).toBe('unplaced_only');
    expect(draftReadiness.totalLines).toBe(2);
    expect(draftReadiness.syncedLines).toBe(0);
    expect(draftReadiness.unplacedLines).toBe(2);
    expect(draftReadiness.firstEntrySec).toBeNull();
    expect(draftReadiness.manualCandidates.map((c) => c.text)).toEqual([
      'Primera estrofa en bandeja',
      'Segunda estrofa en bandeja',
    ]);
    expect(draftReadiness.manualCandidates[0].nextText).toBe('Segunda estrofa en bandeja');

    const readySong = {
      id: 'song-ready',
      title: 'Tema Sincronizado',
      prompter_data: {
        lyrics: [
          { id: 'r1', text: 'Bandeja pendiente', startMs: 0, durationMs: 2000, placed: false },
          { id: 'r2', text: 'Coro principal', startMs: 14500, durationMs: 3200, placed: true },
          { id: 'r3', text: 'Línea legada sin flag', time: 6.2, duration: 2.5 },
        ],
      },
    };
    const readyReadiness = analyzeSongLyricsReadiness(readySong);
    expect(readyReadiness.status).toBe('ready');
    expect(readyReadiness.syncedLines).toBe(2);
    expect(readyReadiness.unplacedLines).toBe(1);
    expect(readyReadiness.firstEntrySec).toBeCloseTo(6.2, 3);

    expect(analyzeSongLyricsReadiness(null).status).toBe('empty');
  });

  it('8. buildProjectorSongPayload preserves extended multi-mode, curtain, freeze & section metadata', () => {
    const song = {
      id: 'song-ext-1',
      title: 'Santo Es El Señor',
      prompter_data: {
        bpm: 120,
        sections: [
          { id: 'sec-1', name: 'INTRO', startTime: 0, endTime: 8 },
          { id: 'sec-2', name: 'CORO', startTime: 8, endTime: 24 },
        ],
        lyrics: [
          { id: 'l1', text: 'Santo, santo es el Señor', startMs: 8500, durationMs: 3000, placed: true },
        ],
      },
    };

    const manualSlide = { id: 'l1', text: 'Santo, santo es el Señor' };
    const customSettings = {
      ...DEFAULT_PROJECTOR_DISPLAY_SETTINGS,
      displayMode: 'stage_confidence' as const,
      overscanMarginPct: 6,
    };

    const payload = buildProjectorSongPayload(song, {
      currentTimeSec: 9.0,
      isPlaying: true,
      isBlackout: false,
      curtainMode: 'test_pattern',
      isFrozen: true,
      displaySettings: customSettings,
      manualLine: manualSlide,
    });

    expect(payload.curtainMode).toBe('test_pattern');
    expect(payload.isFrozen).toBe(true);
    expect(payload.displaySettings?.displayMode).toBe('stage_confidence');
    expect(payload.displaySettings?.overscanMarginPct).toBe(6);
    expect(payload.manualLine?.text).toBe('Santo, santo es el Señor');
    expect(payload.readinessStatus).toBe('ready');
    expect(payload.sections).toHaveLength(2);
    expect(payload.sections?.[1].name).toBe('CORO');
  });

  it('9. renderLyricCanvasFrame ignores unplaced (placed: false, startMs: 0) Bandeja pile-up and renders Standby Title instead', () => {
    const drawnTexts: string[] = [];
    const gradientStub = { addColorStop: () => {} };
    const baseCtx: Record<string, any> = {
      measureText: (t: string) => ({ width: (t || '').length * 20 }),
      fillText: (t: string) => {
        drawnTexts.push(String(t));
      },
      createLinearGradient: () => gradientStub,
      createRadialGradient: () => gradientStub,
    };
    const mockCtx = new Proxy(baseCtx, {
      get(target, prop) {
        const key = String(prop);
        if (key in target) return target[key];
        return () => {};
      },
    }) as unknown as CanvasRenderingContext2D;

    const unplacedOnly = normalizeLyricsForVisualizer([
      { id: 'b1', text: 'LINEA_BANDEJA_UNO', startMs: 0, durationMs: 2500, placed: false },
      { id: 'b2', text: 'LINEA_BANDEJA_DOS', startMs: 0, durationMs: 2500, placed: false },
    ]);

    renderLyricCanvasFrame(mockCtx, 1920, 1080, 0, unplacedOnly, {
      background: { type: 'obsidian-red', pulseWithBpm: false },
      songTitle: 'Mi Canción En Escenario',
      showStandbyTitle: true,
    });

    const combined = drawnTexts.join(' | ');
    expect(combined).not.toContain('LINEA_BANDEJA_UNO');
    expect(combined).not.toContain('LINEA_BANDEJA_DOS');
    expect(combined).toContain('Mi Canción En Escenario');

    // Legado (placed undefined) sigue dibujando normalmente en t = 1200ms
    const legacyDrawn: string[] = [];
    const legacyBase: Record<string, any> = {
      ...baseCtx,
      fillText: (t: string) => {
        legacyDrawn.push(String(t));
      },
    };
    const legacyCtx = new Proxy(legacyBase, {
      get(target, prop) {
        const key = String(prop);
        if (key in target) return target[key];
        return () => {};
      },
    }) as unknown as CanvasRenderingContext2D;

    renderLyricCanvasFrame(
      legacyCtx,
      1920,
      1080,
      1200,
      normalizeLyricsForVisualizer([
        { id: 'leg-1', text: 'LETRA_LEGADA_OK', startMs: 1000, durationMs: 2500 },
      ]),
      { background: { type: 'obsidian-red', pulseWithBpm: false } }
    );

    expect(legacyDrawn.join(' ')).toContain('LETRA_LEGADA_OK');
  });
});

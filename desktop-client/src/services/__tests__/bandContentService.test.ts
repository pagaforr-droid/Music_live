import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BAND_HUB_CACHE_KEY,
  BAND_HUB_SYNC_CHANNEL,
  broadcastBandHubSnapshot,
  cleanTrackTitleFromFilename,
  createBandHubSignature,
  DEFAULT_BAND_PROFILE,
  detectVideoSourceType,
  extractVimeoId,
  extractYouTubeId,
  formatSecondsToMMSS,
  getAutoVideoThumbnail,
  getEmbedVideoUrl,
  readCachedBandHubSnapshot,
  sanitizeFileName,
  subscribeBandHubRealtime,
  writeCachedBandHubSnapshot,
} from '../bandContentService';
import type { BandHubPayload } from '../../types/bandContent';
import { formatBytes, isLosslessOrHeavyAudio } from '../../utils/webAudioOptimizer';

describe('bandContentService media helpers', () => {
  it('cleans track titles from audio filenames cleanly', () => {
    expect(cleanTrackTitleFromFilename('01 - Rugido_de_Acero.mp3')).toBe('Rugido de Acero');
    expect(cleanTrackTitleFromFilename('04.Noches-De-Obsidiana.wav')).toBe('Noches De Obsidiana');
    expect(cleanTrackTitleFromFilename('Fuego.flac')).toBe('Fuego');
  });

  it('sanitizes filenames removing accents and unsafe characters', () => {
    expect(sanitizeFileName('La Nación del León (En Vivo!).mp3')).toBe('La_Nacion_del_Leon_En_Vivo_.mp3');
  });

  it('formats durations into MM:SS accurately', () => {
    expect(formatSecondsToMMSS(0)).toBe('0:00');
    expect(formatSecondsToMMSS(-5)).toBe('0:00');
    expect(formatSecondsToMMSS(65)).toBe('1:05');
    expect(formatSecondsToMMSS(228.9)).toBe('3:48');
  });

  it('extracts YouTube and Vimeo IDs, source types, embed URLs and thumbnails', () => {
    expect(extractYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeId('https://youtu.be/dQw4w9WgXcQ?t=12')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeId('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractVimeoId('https://vimeo.com/123456789')).toBe('123456789');

    expect(detectVideoSourceType('https://youtu.be/dQw4w9WgXcQ')).toBe('youtube');
    expect(detectVideoSourceType('https://vimeo.com/987654321')).toBe('vimeo');
    expect(detectVideoSourceType('https://storage.supabase.co/video.mp4')).toBe('upload');

    expect(
      getEmbedVideoUrl({
        source_type: 'youtube',
        video_url: 'https://youtu.be/dQw4w9WgXcQ',
      })
    ).toBe('https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0&modestbranding=1');

    expect(
      getEmbedVideoUrl({
        source_type: 'upload',
        video_url: 'https://cdn.example.com/live.mp4',
      })
    ).toBeNull();

    expect(getAutoVideoThumbnail('https://youtu.be/dQw4w9WgXcQ')).toBe(
      'https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg'
    );
  });

  it('detects lossless WAV/FLAC studio files and formats byte sizes cleanly', () => {
    const wav = new File([new Uint8Array(10)], 'TU_ERES_STADIUM-POP-ROCK_24BIT_48KHZ.WAV', {
      type: 'audio/wav',
    });
    const mp3 = new File([new Uint8Array(10)], 'rugido.mp3', { type: 'audio/mpeg' });
    const flac = new File([new Uint8Array(10)], 'master.flac', { type: '' });

    expect(isLosslessOrHeavyAudio(wav)).toBe(true);
    expect(isLosslessOrHeavyAudio(flac)).toBe(true);
    expect(isLosslessOrHeavyAudio(mp3)).toBe(false);

    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512 * 1024)).toBe('512 KB');
    expect(formatBytes(72.4 * 1024 * 1024)).toBe('72.4 MB');
  });
});

describe('bandContentService snapshot cache & realtime sync', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const makePayload = (heroImageUrl = 'https://cdn.example.com/hero-live.jpg'): BandHubPayload => ({
    profile: {
      ...DEFAULT_BAND_PROFILE,
      hero_image_url: heroImageUrl,
    },
    albums: [],
    videos: [],
    photos: [],
    events: [],
    missingTables: [],
  });

  it('round-trips BandHubPayload through localStorage and ignores malformed data cleanly', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
      },
    });

    const sample = makePayload('https://cdn.example.com/stage-custom.jpg');
    writeCachedBandHubSnapshot(sample);
    const cached = readCachedBandHubSnapshot();

    expect(cached).not.toBeNull();
    expect(cached?.profile.hero_image_url).toBe('https://cdn.example.com/stage-custom.jpg');

    store.set(BAND_HUB_CACHE_KEY, '{broken json');
    expect(readCachedBandHubSnapshot()).toBeNull();

    store.set(BAND_HUB_CACHE_KEY, JSON.stringify({ profile: { band_slug: 'x' } }));
    expect(readCachedBandHubSnapshot()).toBeNull();
  });

  it('detects changes reliably with createBandHubSignature while ignoring missingTables', () => {
    const base = makePayload('https://cdn.example.com/a.jpg');
    const sameDifferentMissing: BandHubPayload = { ...base, missingTables: ['band_events'] };
    const updatedHero = makePayload('https://cdn.example.com/b.jpg');

    expect(createBandHubSignature(base)).toBe(createBandHubSignature(sameDifferentMissing));
    expect(createBandHubSignature(base)).not.toBe(createBandHubSignature(updatedHero));
  });

  it('broadcasts updates and receives them synchronously via BroadcastChannel & storage events', () => {
    const store = new Map<string, string>();
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const channels = new Set<{ name: string; onmessage: ((ev: MessageEvent) => void) | null }>();

    class MockBroadcastChannel {
      name: string;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(name: string) {
        this.name = name;
        channels.add(this);
      }
      postMessage(data: unknown) {
        for (const ch of channels) {
          if (ch !== this && ch.name === this.name && ch.onmessage) {
            ch.onmessage({ data } as MessageEvent);
          }
        }
      }
      close() {
        channels.delete(this);
      }
    }

    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
      },
      addEventListener: (type: string, cb: (event: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(cb);
      },
      removeEventListener: (type: string, cb: (event: unknown) => void) => {
        listeners.get(type)?.delete(cb);
      },
    });

    const received: BandHubPayload[] = [];
    const unsubscribe = subscribeBandHubRealtime({
      onSnapshot: (payload) => received.push(payload),
      onRemoteChange: () => {},
    });

    const nextPayload = makePayload('https://cdn.example.com/instant-update.jpg');
    broadcastBandHubSnapshot(nextPayload);

    expect(received).toHaveLength(1);
    expect(received[0].profile.hero_image_url).toBe('https://cdn.example.com/instant-update.jpg');
    expect(store.has(BAND_HUB_CACHE_KEY)).toBe(true);
    expect(channels.size).toBe(1);
    expect(BAND_HUB_SYNC_CHANNEL).toBe('tandao_lanacion_band_hub_sync');

    const storageEventPayload = makePayload('https://cdn.example.com/storage-sync.jpg');
    for (const cb of listeners.get('storage') ?? []) {
      cb({ key: BAND_HUB_CACHE_KEY, newValue: JSON.stringify(storageEventPayload) });
    }
    expect(received).toHaveLength(2);
    expect(received[1].profile.hero_image_url).toBe('https://cdn.example.com/storage-sync.jpg');

    unsubscribe();
    expect(channels.size).toBe(0);
    expect(listeners.get('storage')?.size ?? 0).toBe(0);
  });
});

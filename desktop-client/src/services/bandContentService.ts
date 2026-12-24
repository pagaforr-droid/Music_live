import { supabase } from '../lib/supabase';
import type {
  BandAlbum,
  BandEvent,
  BandHubPayload,
  BandMember,
  BandPhoto,
  BandProfile,
  BandTrack,
  BandVideo,
  BandVideoSourceType,
} from '../types/bandContent';

export const BAND_SLUG = 'la-nacion-del-leon';

export const DEFAULT_HERO_IMAGE = '/images/nacion-del-leon/hero-stage.jpg';
export const DEFAULT_ALBUM_COVER = '/images/nacion-del-leon/default-cover.jpg';

export const DEFAULT_BAND_MEMBERS: BandMember[] = [
  {
    id: 'm-1',
    name: 'VOZ & GUITARRA',
    role: 'FRENTE DE ESCENARIO',
    bio: 'Guitarras crudas, letras de fuego y energía directa para estadios y recintos en vivo.',
  },
  {
    id: 'm-2',
    name: 'GUITARRA LÍDER',
    role: 'RIFFS & SOLOS',
    bio: 'Amplificadores valvulares al límite, texturas analógicas y líneas melódicas cortantes.',
  },
  {
    id: 'm-3',
    name: 'BAJO ELÉCTRICO',
    role: 'PULSO & GRAVES',
    bio: 'Cimiento sub-grave y pegada contundente que sostiene cada descarga en vivo.',
  },
  {
    id: 'm-4',
    name: 'BATERÍA & LIVE SYNC',
    role: 'RITMO & SECUENCIAS',
    bio: 'Precisión en vivo sincronizada con nuestro motor de escenario TANDU Stage.',
  },
];

export const DEFAULT_BAND_PROFILE: BandProfile = {
  band_slug: BAND_SLUG,
  band_name: 'La Nación del León',
  hero_eyebrow: 'ROCK EN VIVO · CATÁLOGO OFICIAL',
  hero_title: 'LA NACIÓN DEL LEÓN',
  hero_subtitle:
    'Guitarras de alto voltaje, bajos profundos y una descarga de rock directo desde el corazón del escenario.',
  hero_image_url: DEFAULT_HERO_IMAGE,
  hero_video_url: '',
  featured_album_id: null,
  manifesto_title: 'EL RUGIDO NO SE NEGOCIA',
  manifesto_body:
    'Nacidos entre amplificadores valvulares, horas de estudio y noches interminables de ruta. Cada canción está diseñada para retumbar en vivo y conectar sin filtros con la manada.',
  spotify_url: '',
  spotify_playlist_url: '',
  apple_music_url: '',
  youtube_url: '',
  instagram_url: '',
  tiktok_url: '',
  booking_email: 'booking@lanaciondelleon.com',
  members: DEFAULT_BAND_MEMBERS,
};

export const BAND_CMS_SQL_MIGRATION = `-- Ejecutar en Supabase Dashboard -> SQL Editor -> Run
CREATE TABLE IF NOT EXISTS public.albums (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT 'La Nación del León',
  cover_url TEXT DEFAULT '',
  description TEXT DEFAULT '',
  credits TEXT DEFAULT '',
  release_date TEXT DEFAULT '',
  buy_link TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tracks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  album_id UUID NOT NULL REFERENCES public.albums(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  duration TEXT DEFAULT '0:00',
  audio_url TEXT DEFAULT '',
  spotify_url TEXT DEFAULT '',
  track_number INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.band_site_profiles (
  band_slug TEXT PRIMARY KEY,
  band_name TEXT NOT NULL DEFAULT 'La Nación del León',
  hero_eyebrow TEXT NOT NULL DEFAULT 'ROCK EN VIVO · CATÁLOGO OFICIAL',
  hero_title TEXT NOT NULL DEFAULT 'LA NACIÓN DEL LEÓN',
  hero_subtitle TEXT NOT NULL DEFAULT 'Guitarras de alto voltaje, bajos profundos y una descarga de rock directo desde el corazón del escenario.',
  hero_image_url TEXT DEFAULT '',
  hero_video_url TEXT DEFAULT '',
  featured_album_id UUID REFERENCES public.albums(id) ON DELETE SET NULL,
  manifesto_title TEXT NOT NULL DEFAULT 'EL RUGIDO NO SE NEGOCIA',
  manifesto_body TEXT NOT NULL DEFAULT 'Nacidos entre amplificadores valvulares, horas de estudio y noches interminables de ruta.',
  spotify_url TEXT DEFAULT '',
  spotify_playlist_url TEXT DEFAULT '',
  apple_music_url TEXT DEFAULT '',
  youtube_url TEXT DEFAULT '',
  instagram_url TEXT DEFAULT '',
  tiktok_url TEXT DEFAULT '',
  booking_email TEXT DEFAULT 'booking@lanaciondelleon.com',
  members JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.band_videos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  band_slug TEXT NOT NULL DEFAULT 'la-nacion-del-leon',
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'En Vivo',
  source_type TEXT NOT NULL DEFAULT 'youtube' CHECK (source_type IN ('upload', 'youtube', 'vimeo')),
  video_url TEXT NOT NULL,
  thumbnail_url TEXT DEFAULT '',
  duration TEXT DEFAULT '',
  description TEXT DEFAULT '',
  is_featured BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.band_photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  band_slug TEXT NOT NULL DEFAULT 'la-nacion-del-leon',
  title TEXT NOT NULL DEFAULT '',
  caption TEXT DEFAULT '',
  category TEXT NOT NULL DEFAULT 'En Vivo',
  image_url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.band_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  band_slug TEXT NOT NULL DEFAULT 'la-nacion-del-leon',
  event_date TIMESTAMPTZ NOT NULL,
  venue TEXT NOT NULL,
  city TEXT NOT NULL,
  event_type TEXT NOT NULL DEFAULT 'ARENA',
  status TEXT NOT NULL DEFAULT 'DISPONIBLE',
  ticket_url TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tracks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.band_site_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.band_videos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.band_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.band_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read albums" ON public.albums;
CREATE POLICY "Public read albums" ON public.albums FOR SELECT USING (true);
DROP POLICY IF EXISTS "Auth write albums" ON public.albums;
CREATE POLICY "Auth write albums" ON public.albums FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public read tracks" ON public.tracks;
CREATE POLICY "Public read tracks" ON public.tracks FOR SELECT USING (true);
DROP POLICY IF EXISTS "Auth write tracks" ON public.tracks;
CREATE POLICY "Auth write tracks" ON public.tracks FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public read band_site_profiles" ON public.band_site_profiles;
CREATE POLICY "Public read band_site_profiles" ON public.band_site_profiles FOR SELECT USING (true);
DROP POLICY IF EXISTS "Auth write band_site_profiles" ON public.band_site_profiles;
CREATE POLICY "Auth write band_site_profiles" ON public.band_site_profiles FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public read band_videos" ON public.band_videos;
CREATE POLICY "Public read band_videos" ON public.band_videos FOR SELECT USING (true);
DROP POLICY IF EXISTS "Auth write band_videos" ON public.band_videos;
CREATE POLICY "Auth write band_videos" ON public.band_videos FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public read band_photos" ON public.band_photos;
CREATE POLICY "Public read band_photos" ON public.band_photos FOR SELECT USING (true);
DROP POLICY IF EXISTS "Auth write band_photos" ON public.band_photos;
CREATE POLICY "Auth write band_photos" ON public.band_photos FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public read band_events" ON public.band_events;
CREATE POLICY "Public read band_events" ON public.band_events FOR SELECT USING (true);
DROP POLICY IF EXISTS "Auth write band_events" ON public.band_events;
CREATE POLICY "Auth write band_events" ON public.band_events FOR ALL TO authenticated USING (true) WITH CHECK (true);

INSERT INTO storage.buckets (id, name, public)
VALUES ('band-media', 'band-media', true)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Public read band-media" ON storage.objects;
CREATE POLICY "Public read band-media" ON storage.objects FOR SELECT USING (bucket_id = 'band-media');
DROP POLICY IF EXISTS "Auth upload band-media" ON storage.objects;
CREATE POLICY "Auth upload band-media" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'band-media');
DROP POLICY IF EXISTS "Auth update band-media" ON storage.objects;
CREATE POLICY "Auth update band-media" ON storage.objects FOR UPDATE TO authenticated USING (bucket_id = 'band-media');
DROP POLICY IF EXISTS "Auth delete band-media" ON storage.objects;
CREATE POLICY "Auth delete band-media" ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'band-media');

-- Columnas incrementales para enlaces Spotify por pista y playlist oficial (idempotente)
ALTER TABLE public.tracks ADD COLUMN IF NOT EXISTS spotify_url TEXT DEFAULT '';
ALTER TABLE public.band_site_profiles ADD COLUMN IF NOT EXISTS spotify_playlist_url TEXT DEFAULT '';

-- Habilitar Supabase Realtime instantáneo en todas las tablas del CMS
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['band_site_profiles', 'albums', 'tracks', 'band_videos', 'band_photos', 'band_events']
  LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    EXCEPTION WHEN duplicate_object OR undefined_object THEN
      NULL;
    END;
  END LOOP;
END $$;`;

function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = (error.message || '').toLowerCase();
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist') ||
    (msg.includes('relation') && msg.includes('not exist'))
  );
}

function isMissingColumnError(
  error: { code?: string; message?: string } | null,
  columnName?: string
): boolean {
  if (!error) return false;
  const msg = (error.message || '').toLowerCase();
  const colMatch = !columnName || msg.includes(columnName.toLowerCase());
  return (
    colMatch &&
    (error.code === '42703' ||
      error.code === 'PGRST204' ||
      msg.includes('could not find the') ||
      (msg.includes('column') && (msg.includes('does not exist') || msg.includes('schema cache'))))
  );
}

export function sanitizeFileName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
}

export function cleanTrackTitleFromFilename(fileName: string): string {
  const withoutExt = fileName.replace(/\.[^/.]+$/, '');
  return withoutExt
    .replace(/^\d+[\s._-]+/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Nueva Pista';
}

export function formatSecondsToMMSS(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function detectMediaDuration(file: File, kind: 'audio' | 'video' = 'audio'): Promise<string> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const el = document.createElement(kind);
    let settled = false;

    const finish = (val: string) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(objectUrl);
      resolve(val);
    };

    const timer = window.setTimeout(() => finish('0:00'), 3500);

    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      window.clearTimeout(timer);
      finish(formatSecondsToMMSS(el.duration));
    };
    el.onerror = () => {
      window.clearTimeout(timer);
      finish('0:00');
    };
    el.src = objectUrl;
  });
}

export function extractYouTubeId(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
  ];
  for (const regex of patterns) {
    const match = trimmed.match(regex);
    if (match?.[1]) return match[1];
  }
  return null;
}

export function extractVimeoId(rawUrl: string): string | null {
  const match = rawUrl.trim().match(/vimeo\.com\/(?:video\/)?(\d+)/);
  return match?.[1] ?? null;
}

export function detectVideoSourceType(url: string): BandVideoSourceType {
  if (extractYouTubeId(url)) return 'youtube';
  if (extractVimeoId(url)) return 'vimeo';
  return 'upload';
}

export function getEmbedVideoUrl(video: Pick<BandVideo, 'video_url' | 'source_type'>): string | null {
  if (video.source_type === 'youtube') {
    const yt = extractYouTubeId(video.video_url);
    return yt ? `https://www.youtube.com/embed/${yt}?autoplay=1&rel=0&modestbranding=1` : null;
  }
  if (video.source_type === 'vimeo') {
    const vm = extractVimeoId(video.video_url);
    return vm ? `https://player.vimeo.com/video/${vm}?autoplay=1` : null;
  }
  return null;
}

export function getAutoVideoThumbnail(url: string, fallback = DEFAULT_HERO_IMAGE): string {
  const yt = extractYouTubeId(url);
  if (yt) return `https://img.youtube.com/vi/${yt}/hqdefault.jpg`;
  return fallback;
}

export const SUPABASE_MAX_OBJECT_BYTES = 49.5 * 1024 * 1024; // 50 MB Supabase Standard / Free limit

interface BucketUploadError {
  status?: number;
  message: string;
}

function isBucketMissingError(err: BucketUploadError): boolean {
  const msg = (err.message || '').toLowerCase();
  return (
    err.status === 404 ||
    msg.includes('bucket not found') ||
    (msg.includes('bucket') && msg.includes('not exist'))
  );
}

function formatUploadErrorMessage(fileName: string, err: BucketUploadError): string {
  const msg = err.message || 'Error desconocido';
  const lower = msg.toLowerCase();
  if (err.status === 413 || lower.includes('maximum allowed size') || lower.includes('payload too large')) {
    return `"${fileName}" excede el límite de tamaño de Supabase Storage (50 MB). Activa "Optimizar WAV a MP3 320 kbps" para reducirlo a ~9 MB con calidad de estudio.`;
  }
  if (err.status === 401 || err.status === 403 || lower.includes('row-level security') || lower.includes('unauthorized')) {
    return `Sin permisos para subir "${fileName}" (${msg}). Verifica que iniciaste sesión y que ejecutaste el script SQL de políticas Storage/RLS.`;
  }
  return `No se pudo subir "${fileName}": ${msg}`;
}

async function uploadToBucketWithProgress(
  bucket: string,
  objectPath: string,
  file: File,
  contentType: string,
  onProgress?: (pct: number, loaded: number, total: number) => void
): Promise<{ error: BucketUploadError | null }> {
  const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

  // Use XMLHttpRequest against Supabase Storage REST API so we get real byte-level upload progress (0-100%)
  if (supabaseUrl && supabaseAnonKey && typeof XMLHttpRequest !== 'undefined') {
    const { data: sessionData } = await supabase.auth.getSession();
    const bearer = sessionData.session?.access_token || supabaseAnonKey;
    const encodedPath = objectPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const endpoint = `${supabaseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`;

    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', endpoint, true);
      xhr.timeout = 180_000; // 3 minutes max so it never hangs silently forever
      xhr.setRequestHeader('apikey', supabaseAnonKey);
      xhr.setRequestHeader('Authorization', `Bearer ${bearer}`);
      xhr.setRequestHeader('x-upsert', 'false');

      // Mirror @supabase/storage-js multipart FormData contract for Blob/File uploads
      const formData = new FormData();
      formData.append('cacheControl', '3600');
      const typedBlob =
        file.type === contentType
          ? file
          : new Blob([file], { type: contentType || 'application/octet-stream' });
      formData.append('', typedBlob, file.name);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
          onProgress?.(pct, ev.loaded, ev.total);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.(100, file.size, file.size);
          resolve({ error: null });
          return;
        }
        let message = xhr.statusText || `HTTP ${xhr.status}`;
        try {
          const parsed = JSON.parse(xhr.responseText || '{}') as { message?: string; error?: string };
          message = parsed.message || parsed.error || message;
        } catch {
          if (xhr.responseText) message = xhr.responseText.slice(0, 200);
        }
        resolve({ error: { status: xhr.status, message } });
      };

      xhr.onerror = () => {
        resolve({
          error: {
            status: 0,
            message: 'Error de red o CORS durante la subida. Verifica tu conexión a internet.',
          },
        });
      };

      xhr.ontimeout = () => {
        resolve({
          error: {
            status: 408,
            message: 'Tiempo de espera agotado subiendo el archivo (más de 3 minutos).',
          },
        });
      };

      xhr.send(formData);
    });
  }

  // Fallback for non-browser/test environments
  const { error } = await supabase.storage
    .from(bucket)
    .upload(objectPath, file, { contentType: contentType || undefined, upsert: false });

  if (error) {
    const status = (error as { statusCode?: string | number }).statusCode;
    return {
      error: {
        status: status ? Number(status) : undefined,
        message: error.message,
      },
    };
  }
  onProgress?.(100, file.size, file.size);
  return { error: null };
}

/**
 * Uploads any band media file (audio, cover, photo, video) to Supabase Storage with real progress.
 * Tries dedicated 'band-media' bucket first, falling back to 'audios' ONLY if 'band-media' does not exist.
 */
export async function uploadBandMedia(
  file: File,
  folder: 'covers' | 'tracks' | 'videos' | 'photos' | 'hero',
  onProgress?: (pct: number, loaded: number, total: number) => void
): Promise<{ publicUrl: string; bucket: string; path: string }> {
  if (file.size > SUPABASE_MAX_OBJECT_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    throw new Error(
      `"${file.name}" pesa ${sizeMb} MB y supera el límite de 50 MB por archivo de Supabase Storage. ` +
        (folder === 'tracks'
          ? 'Activa "Optimizar WAV a MP3 320 kbps" para comprimirlo automáticamente a ~9 MB en calidad de estudio.'
          : 'Reduce el tamaño del archivo por debajo de 50 MB o enlázalo desde YouTube/Vimeo.')
    );
  }

  const cleanName = sanitizeFileName(file.name) || `media_${Date.now()}`;
  const uniqueName = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${cleanName}`;
  const primaryPath = `${BAND_SLUG}/${folder}/${uniqueName}`;
  const fallbackPath = `band-media/${BAND_SLUG}/${folder}/${uniqueName}`;

  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const inferredMime =
    file.type ||
    (ext === 'mp3'
      ? 'audio/mpeg'
      : ext === 'wav'
        ? 'audio/wav'
        : ext === 'flac'
          ? 'audio/flac'
          : ext === 'ogg'
            ? 'audio/ogg'
            : ext === 'm4a'
              ? 'audio/mp4'
              : ext === 'mp4'
                ? 'video/mp4'
                : ext === 'webm'
                  ? 'video/webm'
                  : 'application/octet-stream');

  const firstAttempt = await uploadToBucketWithProgress(
    'band-media',
    primaryPath,
    file,
    inferredMime,
    onProgress
  );

  if (!firstAttempt.error) {
    const { data } = supabase.storage.from('band-media').getPublicUrl(primaryPath);
    return { publicUrl: data.publicUrl, bucket: 'band-media', path: primaryPath };
  }

  // Only fall back to existing 'audios' bucket if 'band-media' bucket itself doesn't exist
  if (!isBucketMissingError(firstAttempt.error)) {
    throw new Error(formatUploadErrorMessage(file.name, firstAttempt.error));
  }

  const fallbackAttempt = await uploadToBucketWithProgress(
    'audios',
    fallbackPath,
    file,
    inferredMime,
    onProgress
  );

  if (fallbackAttempt.error) {
    throw new Error(formatUploadErrorMessage(file.name, fallbackAttempt.error));
  }

  const { data } = supabase.storage.from('audios').getPublicUrl(fallbackPath);
  return { publicUrl: data.publicUrl, bucket: 'audios', path: fallbackPath };
}

export async function deleteStorageByPublicUrl(publicUrl?: string | null): Promise<void> {
  if (!publicUrl || !publicUrl.includes('/storage/v1/object/public/')) return;
  try {
    const afterMarker = publicUrl.split('/storage/v1/object/public/')[1];
    if (!afterMarker) return;
    const slashIdx = afterMarker.indexOf('/');
    if (slashIdx <= 0) return;
    const bucket = afterMarker.slice(0, slashIdx);
    const objectPath = decodeURIComponent(afterMarker.slice(slashIdx + 1));
    if (!bucket || !objectPath) return;
    await supabase.storage.from(bucket).remove([objectPath]);
  } catch {
    // Non-blocking storage cleanup
  }
}

export async function loadBandHubData(): Promise<BandHubPayload> {
  const missingTables: string[] = [];

  // 1. Load Profile (band_site_profiles -> fallback to site_config -> default)
  let profile: BandProfile = { ...DEFAULT_BAND_PROFILE };
  const { data: profileData, error: profileErr } = await supabase
    .from('band_site_profiles')
    .select('*')
    .eq('band_slug', BAND_SLUG)
    .maybeSingle();

  if (profileErr && isMissingTableError(profileErr)) {
    missingTables.push('band_site_profiles');
    // Graceful fallback to existing site_config table
    const { data: legacyConfig } = await supabase.from('site_config').select('*').limit(1).maybeSingle();
    if (legacyConfig) {
      profile = {
        ...profile,
        hero_title: legacyConfig.hero_title || profile.hero_title,
        hero_eyebrow: legacyConfig.hero_subtitle || profile.hero_eyebrow,
        hero_subtitle: legacyConfig.hero_description || profile.hero_subtitle,
      };
    }
  } else if (profileData) {
    const rawMembers = Array.isArray(profileData.members) && profileData.members.length > 0
      ? (profileData.members as BandMember[])
      : DEFAULT_BAND_MEMBERS;
    profile = {
      ...DEFAULT_BAND_PROFILE,
      ...profileData,
      hero_image_url: profileData.hero_image_url || DEFAULT_HERO_IMAGE,
      members: rawMembers,
    };
  }

  // 2. Load Albums + Tracks (tables already exist in project)
  let albums: BandAlbum[] = [];
  const { data: albumsData, error: albumsErr } = await supabase
    .from('albums')
    .select('*, tracks(*)')
    .order('created_at', { ascending: false });

  if (albumsErr && isMissingTableError(albumsErr)) {
    missingTables.push('albums');
  } else if (albumsData) {
    albums = (albumsData as BandAlbum[]).map((album) => ({
      ...album,
      cover_url: album.cover_url || DEFAULT_ALBUM_COVER,
      tracks: Array.isArray(album.tracks)
        ? [...album.tracks].sort((a, b) => (a.track_number || 0) - (b.track_number || 0))
        : [],
    }));
  }

  // 3. Load Videos
  let videos: BandVideo[] = [];
  const { data: videosData, error: videosErr } = await supabase
    .from('band_videos')
    .select('*')
    .eq('band_slug', BAND_SLUG)
    .order('is_featured', { ascending: false })
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: false });

  if (videosErr && isMissingTableError(videosErr)) {
    missingTables.push('band_videos');
  } else if (videosData) {
    videos = videosData as BandVideo[];
  }

  // 4. Load Photos
  let photos: BandPhoto[] = [];
  const { data: photosData, error: photosErr } = await supabase
    .from('band_photos')
    .select('*')
    .eq('band_slug', BAND_SLUG)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: false });

  if (photosErr && isMissingTableError(photosErr)) {
    missingTables.push('band_photos');
  } else if (photosData) {
    photos = photosData as BandPhoto[];
  }

  // 5. Load Tour Events
  let events: BandEvent[] = [];
  const { data: eventsData, error: eventsErr } = await supabase
    .from('band_events')
    .select('*')
    .eq('band_slug', BAND_SLUG)
    .order('event_date', { ascending: true });

  if (eventsErr && isMissingTableError(eventsErr)) {
    missingTables.push('band_events');
  } else if (eventsData) {
    events = eventsData as BandEvent[];
  }

  const payload: BandHubPayload = { profile, albums, videos, photos, events, missingTables };
  const hasTransientQueryError = Boolean(
    (profileErr && !isMissingTableError(profileErr)) ||
      (albumsErr && !isMissingTableError(albumsErr)) ||
      (videosErr && !isMissingTableError(videosErr)) ||
      (photosErr && !isMissingTableError(photosErr)) ||
      (eventsErr && !isMissingTableError(eventsErr))
  );

  if (!hasTransientQueryError) {
    writeCachedBandHubSnapshot(payload);
  }

  return payload;
}

// ============================================================================
// CRUD: PROFILE
// ============================================================================
export async function saveBandProfile(profile: BandProfile): Promise<void> {
  const basePayload = {
    band_slug: BAND_SLUG,
    band_name: profile.band_name,
    hero_eyebrow: profile.hero_eyebrow,
    hero_title: profile.hero_title,
    hero_subtitle: profile.hero_subtitle,
    hero_image_url: profile.hero_image_url,
    hero_video_url: profile.hero_video_url,
    featured_album_id: profile.featured_album_id || null,
    manifesto_title: profile.manifesto_title,
    manifesto_body: profile.manifesto_body,
    spotify_url: profile.spotify_url,
    apple_music_url: profile.apple_music_url,
    youtube_url: profile.youtube_url,
    instagram_url: profile.instagram_url,
    tiktok_url: profile.tiktok_url,
    booking_email: profile.booking_email,
    members: profile.members,
    updated_at: new Date().toISOString(),
  };

  let { error } = await supabase
    .from('band_site_profiles')
    .upsert(
      { ...basePayload, spotify_playlist_url: profile.spotify_playlist_url || '' },
      { onConflict: 'band_slug' }
    );

  // Backward-compatible fallback when spotify_playlist_url column has not been migrated yet
  if (error && isMissingColumnError(error, 'spotify_playlist_url')) {
    const retry = await supabase
      .from('band_site_profiles')
      .upsert(basePayload, { onConflict: 'band_slug' });
    error = retry.error;
  }

  if (error) {
    throw new Error(
      isMissingTableError(error)
        ? 'Falta crear la tabla band_site_profiles. Ejecuta el script SQL desde el botón "SQL Supabase".'
        : error.message
    );
  }
}

// ============================================================================
// CRUD: ALBUMS & TRACKS
// ============================================================================
export async function createBandAlbum(input: {
  title: string;
  artist: string;
  cover_url: string;
  description: string;
  credits: string;
  release_date: string;
  buy_link: string;
}): Promise<BandAlbum> {
  const { data, error } = await supabase
    .from('albums')
    .insert([
      {
        title: input.title.trim(),
        artist: input.artist.trim() || 'La Nación del León',
        cover_url: input.cover_url.trim() || DEFAULT_ALBUM_COVER,
        description: input.description.trim(),
        credits: input.credits.trim(),
        release_date: input.release_date.trim(),
        buy_link: input.buy_link.trim(),
      },
    ])
    .select()
    .single();

  if (error || !data) throw new Error(error?.message || 'Error al crear álbum');
  return { ...(data as BandAlbum), tracks: [] };
}

export async function updateBandAlbum(
  id: string,
  input: Partial<{
    title: string;
    artist: string;
    cover_url: string;
    description: string;
    credits: string;
    release_date: string;
    buy_link: string;
  }>
): Promise<BandAlbum> {
  const { data, error } = await supabase
    .from('albums')
    .update(input)
    .eq('id', id)
    .select('*, tracks(*)')
    .single();

  if (error || !data) throw new Error(error?.message || 'Error al actualizar álbum');
  const album = data as BandAlbum;
  return {
    ...album,
    tracks: Array.isArray(album.tracks)
      ? [...album.tracks].sort((a, b) => a.track_number - b.track_number)
      : [],
  };
}

export async function deleteBandAlbum(album: BandAlbum): Promise<void> {
  for (const track of album.tracks || []) {
    await deleteStorageByPublicUrl(track.audio_url);
  }
  await deleteStorageByPublicUrl(album.cover_url);
  const { error } = await supabase.from('albums').delete().eq('id', album.id);
  if (error) throw new Error(error.message);
}

export async function createBandTrack(input: {
  album_id: string;
  title: string;
  duration: string;
  audio_url: string;
  spotify_url?: string;
  track_number: number;
}): Promise<BandTrack> {
  const row: Record<string, unknown> = {
    album_id: input.album_id,
    title: input.title.trim(),
    duration: input.duration.trim() || '0:00',
    audio_url: input.audio_url.trim(),
    track_number: input.track_number,
  };
  if (input.spotify_url?.trim()) {
    row.spotify_url = input.spotify_url.trim();
  }

  let { data, error } = await supabase.from('tracks').insert([row]).select().single();

  if (error && isMissingColumnError(error, 'spotify_url')) {
    if (input.spotify_url?.trim()) {
      throw new Error(
        'Falta la columna "spotify_url" en la tabla tracks. Ejecuta el script del botón "SQL SUPABASE" para guardar enlaces Spotify por canción.'
      );
    }
    delete row.spotify_url;
    const retry = await supabase.from('tracks').insert([row]).select().single();
    data = retry.data;
    error = retry.error;
  }

  if (error || !data) {
    const msg = error?.message || 'Error al agregar pista';
    if (error?.code === '42501' || msg.toLowerCase().includes('row-level security')) {
      throw new Error(
        `Permiso denegado (RLS) al insertar en tabla "tracks": ${msg}. Ejecuta el botón "SQL Supabase" para habilitar escritura autenticada en tracks.`
      );
    }
    throw new Error(`Error guardando pista en la base de datos: ${msg}`);
  }
  return data as BandTrack;
}

export async function updateBandTrack(
  id: string,
  input: Partial<Pick<BandTrack, 'title' | 'duration' | 'audio_url' | 'spotify_url' | 'track_number'>>
): Promise<BandTrack> {
  const { data, error } = await supabase
    .from('tracks')
    .update(input)
    .eq('id', id)
    .select()
    .single();

  if (error && isMissingColumnError(error, 'spotify_url')) {
    throw new Error(
      'Falta la columna "spotify_url" en la tabla tracks. Ejecuta el script del botón "SQL SUPABASE" para guardar enlaces Spotify por canción.'
    );
  }
  if (error || !data) throw new Error(error?.message || 'Error al actualizar pista');
  return data as BandTrack;
}

export async function deleteBandTrack(track: BandTrack): Promise<void> {
  await deleteStorageByPublicUrl(track.audio_url);
  const { error } = await supabase.from('tracks').delete().eq('id', track.id);
  if (error) throw new Error(error.message);
}

export async function swapTrackNumbers(a: BandTrack, b: BandTrack): Promise<void> {
  const res1 = await supabase.from('tracks').update({ track_number: b.track_number }).eq('id', a.id);
  if (res1.error) throw new Error(res1.error.message);
  const res2 = await supabase.from('tracks').update({ track_number: a.track_number }).eq('id', b.id);
  if (res2.error) throw new Error(res2.error.message);
}

// ============================================================================
// CRUD: VIDEOS
// ============================================================================
export async function createBandVideo(input: {
  title: string;
  category: string;
  source_type: BandVideoSourceType;
  video_url: string;
  thumbnail_url: string;
  duration: string;
  description: string;
  is_featured: boolean;
  sort_order: number;
}): Promise<BandVideo> {
  if (input.is_featured) {
    await supabase
      .from('band_videos')
      .update({ is_featured: false })
      .eq('band_slug', BAND_SLUG);
  }

  const { data, error } = await supabase
    .from('band_videos')
    .insert([{ ...input, band_slug: BAND_SLUG }])
    .select()
    .single();

  if (error || !data) {
    throw new Error(
      isMissingTableError(error)
        ? 'Falta crear la tabla band_videos en Supabase. Copia y ejecuta el SQL desde el botón superior.'
        : error?.message || 'Error al guardar video'
    );
  }
  return data as BandVideo;
}

export async function setFeaturedBandVideo(videoId: string): Promise<void> {
  await supabase.from('band_videos').update({ is_featured: false }).eq('band_slug', BAND_SLUG);
  const { error } = await supabase.from('band_videos').update({ is_featured: true }).eq('id', videoId);
  if (error) throw new Error(error.message);
}

export async function deleteBandVideo(video: BandVideo): Promise<void> {
  if (video.source_type === 'upload') {
    await deleteStorageByPublicUrl(video.video_url);
  }
  await deleteStorageByPublicUrl(video.thumbnail_url);
  const { error } = await supabase.from('band_videos').delete().eq('id', video.id);
  if (error) throw new Error(error.message);
}

// ============================================================================
// CRUD: PHOTOS
// ============================================================================
export async function createBandPhoto(input: {
  title: string;
  caption: string;
  category: string;
  image_url: string;
  sort_order: number;
}): Promise<BandPhoto> {
  const { data, error } = await supabase
    .from('band_photos')
    .insert([{ ...input, band_slug: BAND_SLUG }])
    .select()
    .single();

  if (error || !data) {
    throw new Error(
      isMissingTableError(error)
        ? 'Falta crear la tabla band_photos en Supabase. Copia y ejecuta el SQL desde el botón superior.'
        : error?.message || 'Error al guardar foto'
    );
  }
  return data as BandPhoto;
}

export async function updateBandPhoto(
  id: string,
  input: Partial<Pick<BandPhoto, 'title' | 'caption' | 'category' | 'sort_order'>>
): Promise<BandPhoto> {
  const { data, error } = await supabase
    .from('band_photos')
    .update(input)
    .eq('id', id)
    .select()
    .single();

  if (error || !data) throw new Error(error?.message || 'Error al actualizar foto');
  return data as BandPhoto;
}

export async function deleteBandPhoto(photo: BandPhoto): Promise<void> {
  await deleteStorageByPublicUrl(photo.image_url);
  const { error } = await supabase.from('band_photos').delete().eq('id', photo.id);
  if (error) throw new Error(error.message);
}

// ============================================================================
// CRUD: TOUR EVENTS
// ============================================================================
export async function createBandEvent(input: {
  event_date: string;
  venue: string;
  city: string;
  event_type: string;
  status: string;
  ticket_url: string;
  notes: string;
}): Promise<BandEvent> {
  const { data, error } = await supabase
    .from('band_events')
    .insert([{ ...input, band_slug: BAND_SLUG }])
    .select()
    .single();

  if (error || !data) {
    throw new Error(
      isMissingTableError(error)
        ? 'Falta crear la tabla band_events en Supabase. Copia y ejecuta el SQL desde el botón superior.'
        : error?.message || 'Error al guardar evento'
    );
  }
  return data as BandEvent;
}

export async function deleteBandEvent(id: string): Promise<void> {
  const { error } = await supabase.from('band_events').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

// ============================================================================
// INSTANT SNAPSHOT CACHE & REALTIME SYNC (LOCAL + CROSS-DEVICE)
// ============================================================================
export const BAND_HUB_CACHE_KEY = `tandao_band_hub_snapshot_v1:${BAND_SLUG}`;
export const BAND_HUB_SYNC_CHANNEL = 'tandao_lanacion_band_hub_sync';

const REALTIME_TABLES = [
  'band_site_profiles',
  'albums',
  'tracks',
  'band_videos',
  'band_photos',
  'band_events',
] as const;

function normalizeBandHubPayload(raw: unknown): BandHubPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  const profile = candidate.profile as Record<string, unknown> | undefined;
  if (!profile || typeof profile !== 'object' || typeof profile.band_slug !== 'string') {
    return null;
  }
  if (
    !Array.isArray(candidate.albums) ||
    !Array.isArray(candidate.videos) ||
    !Array.isArray(candidate.photos) ||
    !Array.isArray(candidate.events)
  ) {
    return null;
  }
  return {
    profile: candidate.profile as BandProfile,
    albums: candidate.albums as BandAlbum[],
    videos: candidate.videos as BandVideo[],
    photos: candidate.photos as BandPhoto[],
    events: candidate.events as BandEvent[],
    missingTables: Array.isArray(candidate.missingTables)
      ? (candidate.missingTables as string[])
      : [],
  };
}

function parseBandHubSnapshot(raw: string | null): BandHubPayload | null {
  if (!raw) return null;
  try {
    return normalizeBandHubPayload(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function readCachedBandHubSnapshot(): BandHubPayload | null {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return null;
  }
  try {
    return parseBandHubSnapshot(window.localStorage.getItem(BAND_HUB_CACHE_KEY));
  } catch {
    return null;
  }
}

export function writeCachedBandHubSnapshot(payload: BandHubPayload): void {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(BAND_HUB_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode failures cleanly
  }
}

export function broadcastBandHubSnapshot(payload: BandHubPayload): void {
  writeCachedBandHubSnapshot(payload);
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(BAND_HUB_SYNC_CHANNEL);
    channel.postMessage({
      type: 'BAND_HUB_UPDATED',
      payload,
      sentAt: Date.now(),
    });
    channel.close();
  } catch {
    // Non-blocking in restricted WebViews
  }
}

export function createBandHubSignature(
  payload: Pick<BandHubPayload, 'profile' | 'albums' | 'videos' | 'photos' | 'events'>
): string {
  return JSON.stringify({
    profile: payload.profile,
    albums: payload.albums,
    videos: payload.videos,
    photos: payload.photos,
    events: payload.events,
  });
}

export function subscribeBandHubRealtime(handlers: {
  onSnapshot: (payload: BandHubPayload) => void;
  onRemoteChange: () => void;
}): () => void {
  let bc: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(BAND_HUB_SYNC_CHANNEL);
      bc.onmessage = (event: MessageEvent) => {
        const msg = event.data as { type?: string; payload?: unknown } | null;
        if (msg?.type === 'BAND_HUB_UPDATED') {
          const parsed = normalizeBandHubPayload(msg.payload);
          if (parsed) handlers.onSnapshot(parsed);
        }
      };
    } catch {
      bc = null;
    }
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== BAND_HUB_CACHE_KEY) return;
    const parsed = parseBandHubSnapshot(event.newValue);
    if (parsed) handlers.onSnapshot(parsed);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorage);
  }

  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleRemoteRefresh = () => {
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      handlers.onRemoteChange();
    }, 140);
  };

  let realtimeChannel: ReturnType<typeof supabase.channel> | null = null;
  if (typeof supabase?.channel === 'function') {
    try {
      let channelBuilder = supabase.channel(`lanacion-public-realtime:${BAND_SLUG}`);
      for (const table of REALTIME_TABLES) {
        channelBuilder = channelBuilder.on(
          'postgres_changes',
          { event: '*', schema: 'public', table },
          scheduleRemoteRefresh
        );
      }
      realtimeChannel = channelBuilder.subscribe();
    } catch {
      realtimeChannel = null;
    }
  }

  return () => {
    if (bc) {
      try {
        bc.close();
      } catch {
        // Ignore close error
      }
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorage);
    }
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer);
    }
    if (realtimeChannel && typeof supabase?.removeChannel === 'function') {
      void supabase.removeChannel(realtimeChannel);
    }
  };
}

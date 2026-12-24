import type { BandAlbum, BandProfile, BandTrack } from '../../types/bandContent';
import { formatSecondsToMMSS } from '../../services/bandContentService';

export type SpotifyResourceType = 'artist' | 'album' | 'track' | 'playlist' | 'episode' | 'show';

export interface SpotifyParsedResource {
  type: SpotifyResourceType;
  id: string;
  uri: string;
  webUrl: string;
  embedUrl: string;
}

export type SpotifyCatalogSourceKind =
  | 'active-track'
  | 'track'
  | 'active-album'
  | 'album'
  | 'playlist'
  | 'artist';

export interface SpotifyCatalogOption {
  key: string;
  kind: SpotifyCatalogSourceKind;
  label: string;
  subtitle: string;
  resource: SpotifyParsedResource;
  albumId?: string;
  trackId?: string;
}

const VALID_SPOTIFY_TYPES = new Set<SpotifyResourceType>([
  'artist',
  'album',
  'track',
  'playlist',
  'episode',
  'show',
]);

/**
 * Parses open.spotify.com URLs (including /embed/, /intl-xx/, query params)
 * and spotify:<type>:<id> URIs into canonical web + embed URLs.
 */
export function parseSpotifyUriOrUrl(
  rawUrl?: string | null,
  theme: 'dark' | 'light' = 'dark'
): SpotifyParsedResource | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Handle spotify:album:12345 URI format
  const uriMatch = trimmed.match(
    /^spotify:(artist|album|track|playlist|episode|show):([a-zA-Z0-9]+)$/i
  );
  if (uriMatch) {
    const type = uriMatch[1].toLowerCase() as SpotifyResourceType;
    const id = uriMatch[2];
    const themeParam = theme === 'dark' ? '&theme=0' : '';
    return {
      type,
      id,
      uri: `spotify:${type}:${id}`,
      webUrl: `https://open.spotify.com/${type}/${id}`,
      embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator${themeParam}`,
    };
  }

  // Handle https://open.spotify.com/... URLs
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (host !== 'open.spotify.com' && !host.endsWith('.spotify.com')) {
    return null;
  }

  const segments = parsedUrl.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  // Strip optional /embed and /intl-es prefixes
  const cleaned = segments.filter(
    (seg) => seg.toLowerCase() !== 'embed' && !/^intl-[a-z-]+$/i.test(seg)
  );

  if (cleaned.length < 2) return null;

  const rawType = cleaned[0].toLowerCase() as SpotifyResourceType;
  const id = cleaned[1];
  if (!VALID_SPOTIFY_TYPES.has(rawType) || !/^[a-zA-Z0-9]+$/.test(id)) {
    return null;
  }

  const themeParam = theme === 'dark' ? '&theme=0' : '';
  return {
    type: rawType,
    id,
    uri: `spotify:${rawType}:${id}`,
    webUrl: `https://open.spotify.com/${rawType}/${id}`,
    embedUrl: `https://open.spotify.com/embed/${rawType}/${id}?utm_source=generator${themeParam}`,
  };
}

export function isSpotifyUrl(rawUrl?: string | null): boolean {
  return parseSpotifyUriOrUrl(rawUrl) !== null;
}

/**
 * Builds the ordered, deduplicated list of Spotify sources available in the
 * player dropdowns (active track -> active album -> albums -> tracks -> playlist -> artist).
 */
export function buildSpotifyCatalogOptions(args: {
  profile: BandProfile;
  albums: BandAlbum[];
  activeAlbum?: BandAlbum | null;
  activeTrack?: BandTrack | null;
}): SpotifyCatalogOption[] {
  const { profile, albums, activeAlbum, activeTrack } = args;
  const options: SpotifyCatalogOption[] = [];
  const seenUris = new Set<string>();

  const pushUnique = (opt: SpotifyCatalogOption) => {
    if (seenUris.has(opt.resource.uri)) return;
    seenUris.add(opt.resource.uri);
    options.push(opt);
  };

  if (activeTrack?.spotify_url) {
    const res = parseSpotifyUriOrUrl(activeTrack.spotify_url);
    if (res) {
      pushUnique({
        key: `track:${activeTrack.id}`,
        kind: 'active-track',
        label: activeTrack.title,
        subtitle: `Pista en Spotify · ${activeAlbum?.title || profile.band_name}`,
        resource: res,
        albumId: activeAlbum?.id,
        trackId: activeTrack.id,
      });
    }
  }

  if (activeAlbum?.buy_link) {
    const res = parseSpotifyUriOrUrl(activeAlbum.buy_link);
    if (res) {
      pushUnique({
        key: `album:${activeAlbum.id}`,
        kind: 'active-album',
        label: activeAlbum.title,
        subtitle: `Álbum activo en Spotify · ${activeAlbum.release_date || profile.band_name}`,
        resource: res,
        albumId: activeAlbum.id,
      });
    }
  }

  for (const album of albums) {
    const albumRes = parseSpotifyUriOrUrl(album.buy_link);
    if (albumRes) {
      pushUnique({
        key: `album:${album.id}`,
        kind: 'album',
        label: album.title,
        subtitle: `Álbum en Spotify · ${album.release_date || album.artist}`,
        resource: albumRes,
        albumId: album.id,
      });
    }
  }

  for (const album of albums) {
    for (const track of album.tracks) {
      if (!track.spotify_url) continue;
      const trackRes = parseSpotifyUriOrUrl(track.spotify_url);
      if (trackRes) {
        pushUnique({
          key: `track:${track.id}`,
          kind: 'track',
          label: track.title,
          subtitle: `Pista en Spotify · ${album.title}`,
          resource: trackRes,
          albumId: album.id,
          trackId: track.id,
        });
      }
    }
  }

  if (profile.spotify_playlist_url) {
    const playlistRes = parseSpotifyUriOrUrl(profile.spotify_playlist_url);
    if (playlistRes) {
      pushUnique({
        key: 'band:playlist',
        kind: 'playlist',
        label: `Playlist Oficial · ${profile.band_name}`,
        subtitle: 'Selección curada en Spotify',
        resource: playlistRes,
      });
    }
  }

  if (profile.spotify_url) {
    const artistRes = parseSpotifyUriOrUrl(profile.spotify_url);
    if (artistRes) {
      pushUnique({
        key: 'band:artist',
        kind: 'artist',
        label: `${profile.band_name} (Artista)`,
        subtitle: 'Top tracks y catálogo completo en Spotify',
        resource: artistRes,
      });
    }
  }

  return options;
}

export function resolveSpotifyOptionForAlbum(
  options: SpotifyCatalogOption[],
  album: BandAlbum
): SpotifyCatalogOption | null {
  return (
    options.find((opt) => opt.albumId === album.id && (opt.kind === 'active-album' || opt.kind === 'album')) ??
    options.find((opt) => opt.albumId === album.id) ??
    options.find((opt) => opt.kind === 'playlist') ??
    options.find((opt) => opt.kind === 'artist') ??
    options[0] ??
    null
  );
}

export function resolveSpotifyOptionForTrack(
  options: SpotifyCatalogOption[],
  track: BandTrack,
  album?: BandAlbum | null
): SpotifyCatalogOption | null {
  return (
    options.find((opt) => opt.trackId === track.id) ??
    (album ? resolveSpotifyOptionForAlbum(options, album) : null) ??
    options[0] ??
    null
  );
}

/**
 * Formats negative remaining duration like "-2:25" matching reference deck style.
 */
export function formatRemainingTimeMMSS(currentTime: number, duration: number): string {
  if (!Number.isFinite(duration) || duration <= 0) return '-0:00';
  const remaining = Math.max(0, duration - (Number.isFinite(currentTime) ? currentTime : 0));
  return `-${formatSecondsToMMSS(remaining)}`;
}

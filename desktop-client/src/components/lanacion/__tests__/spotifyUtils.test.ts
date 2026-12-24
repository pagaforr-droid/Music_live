import { describe, expect, it } from 'vitest';
import { DEFAULT_BAND_PROFILE } from '../../../services/bandContentService';
import type { BandAlbum, BandProfile, BandTrack } from '../../../types/bandContent';
import {
  buildSpotifyCatalogOptions,
  formatRemainingTimeMMSS,
  isSpotifyUrl,
  parseSpotifyUriOrUrl,
  resolveSpotifyOptionForAlbum,
  resolveSpotifyOptionForTrack,
} from '../spotifyUtils';

describe('spotifyUtils — URL Parsing & Catalog Dropdown Builder', () => {
  it('parses standard, intl-prefixed, embed URLs and spotify URIs accurately', () => {
    const albumRes = parseSpotifyUriOrUrl(
      'https://open.spotify.com/intl-es/album/4aawyAB9vmqN3uQ7FjRGTy?si=abc123'
    );
    expect(albumRes).toEqual({
      type: 'album',
      id: '4aawyAB9vmqN3uQ7FjRGTy',
      uri: 'spotify:album:4aawyAB9vmqN3uQ7FjRGTy',
      webUrl: 'https://open.spotify.com/album/4aawyAB9vmqN3uQ7FjRGTy',
      embedUrl:
        'https://open.spotify.com/embed/album/4aawyAB9vmqN3uQ7FjRGTy?utm_source=generator&theme=0',
    });

    const trackRes = parseSpotifyUriOrUrl('spotify:track:3n3Ppam7vgaVa1iaRUc9Lp', 'light');
    expect(trackRes).toEqual({
      type: 'track',
      id: '3n3Ppam7vgaVa1iaRUc9Lp',
      uri: 'spotify:track:3n3Ppam7vgaVa1iaRUc9Lp',
      webUrl: 'https://open.spotify.com/track/3n3Ppam7vgaVa1iaRUc9Lp',
      embedUrl: 'https://open.spotify.com/embed/track/3n3Ppam7vgaVa1iaRUc9Lp?utm_source=generator',
    });

    const embedRes = parseSpotifyUriOrUrl(
      'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M'
    );
    expect(embedRes?.type).toBe('playlist');
    expect(embedRes?.id).toBe('37i9dQZF1DXcBWIGoYBM5M');

    expect(parseSpotifyUriOrUrl('https://youtube.com/watch?v=123')).toBeNull();
    expect(parseSpotifyUriOrUrl('')).toBeNull();
    expect(isSpotifyUrl('https://open.spotify.com/artist/12345ABC')).toBe(true);
    expect(isSpotifyUrl('https://bandcamp.com/album/x')).toBe(false);
  });

  it('builds deduplicated ordered options across tracks, albums, playlist and artist', () => {
    const track1: BandTrack = {
      id: 'trk-1',
      album_id: 'alb-1',
      title: 'Rugido Nocturno',
      duration: '3:42',
      audio_url: 'https://cdn.example.com/1.mp3',
      spotify_url: 'https://open.spotify.com/track/111aaaBBB222cccDDD333e',
      track_number: 1,
    };
    const track2: BandTrack = {
      id: 'trk-2',
      album_id: 'alb-1',
      title: 'Fuego En El Estadio',
      duration: '4:05',
      audio_url: 'https://cdn.example.com/2.mp3',
      track_number: 2,
    };
    const album1: BandAlbum = {
      id: 'alb-1',
      title: 'Rugido Eterno',
      artist: 'La Nación del León',
      cover_url: '',
      release_date: '2026',
      buy_link: 'https://open.spotify.com/album/4aawyAB9vmqN3uQ7FjRGTy',
      tracks: [track1, track2],
    };
    const album2: BandAlbum = {
      id: 'alb-2',
      title: 'Acústico',
      artist: 'La Nación del León',
      cover_url: '',
      release_date: '2025',
      buy_link: 'https://tienda.example.com/acustico',
      tracks: [],
    };
    const profile: BandProfile = {
      ...DEFAULT_BAND_PROFILE,
      spotify_url: 'https://open.spotify.com/artist/7Ln80lUS6He07XvHI8qqHH',
      spotify_playlist_url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
    };

    const options = buildSpotifyCatalogOptions({
      profile,
      albums: [album1, album2],
      activeAlbum: album1,
      activeTrack: track1,
    });

    expect(options.map((o) => o.kind)).toEqual([
      'active-track',
      'active-album',
      'playlist',
      'artist',
    ]);
    expect(resolveSpotifyOptionForAlbum(options, album1)?.key).toBe('album:alb-1');
    expect(resolveSpotifyOptionForAlbum(options, album2)?.key).toBe('band:playlist');
    expect(resolveSpotifyOptionForTrack(options, track1, album1)?.key).toBe('track:trk-1');
    expect(resolveSpotifyOptionForTrack(options, track2, album1)?.key).toBe('album:alb-1');
  });

  it('formats negative remaining time safely', () => {
    expect(formatRemainingTimeMMSS(85, 230)).toBe('-2:25');
    expect(formatRemainingTimeMMSS(300, 230)).toBe('-0:00');
    expect(formatRemainingTimeMMSS(10, 0)).toBe('-0:00');
  });
});

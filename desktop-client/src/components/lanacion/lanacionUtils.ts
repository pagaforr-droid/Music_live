import type { BandAlbum } from '../../types/bandContent';

export interface ParsedConcertDate {
  day: string;
  month: string;
  year: string;
  time: string;
  timestamp: number;
  isUpcoming: boolean;
}

const MONTHS_ES = [
  'ENE',
  'FEB',
  'MAR',
  'ABR',
  'MAY',
  'JUN',
  'JUL',
  'AGO',
  'SEP',
  'OCT',
  'NOV',
  'DIC',
];

export function parseConcertDateParts(
  iso: string,
  nowMs = Date.now()
): ParsedConcertDate {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return {
      day: '--',
      month: '---',
      year: '2026',
      time: '',
      timestamp: 0,
      isUpcoming: false,
    };
  }
  return {
    day: String(d.getDate()).padStart(2, '0'),
    month: MONTHS_ES[d.getMonth()] || '---',
    year: String(d.getFullYear()),
    time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}h`,
    timestamp: d.getTime(),
    isUpcoming: d.getTime() > nowMs,
  };
}

export function splitArenaHeadline(title: string): [string, string] {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['La Nación', 'del León'];
  if (words.length === 1) return [words[0], ''];
  if (words.length === 2) return [words[0], words[1]];
  const splitAt = Math.ceil(words.length / 2);
  return [words.slice(0, splitAt).join(' '), words.slice(splitAt).join(' ')];
}

export function extractAlbumEraYear(releaseDate?: string | null): string {
  if (!releaseDate) return 'ARCHIVO';
  const match = releaseDate.trim().match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : releaseDate.trim().toUpperCase() || 'ARCHIVO';
}

export function buildAlbumEraFilters(albums: BandAlbum[]): string[] {
  if (albums.length === 0) return ['TODOS'];
  const years = Array.from(
    new Set(
      albums
        .map((a) => extractAlbumEraYear(a.release_date))
        .filter((y) => Boolean(y))
    )
  ).sort((a, b) => b.localeCompare(a));
  return ['TODOS', ...years];
}

export function filterAlbumsByEra(
  albums: BandAlbum[],
  era: string
): BandAlbum[] {
  if (!era || era === 'TODOS') return albums;
  return albums.filter((a) => extractAlbumEraYear(a.release_date) === era);
}

export function formatCatalogNumber(index: number, prefix = 'CAT. LNL'): string {
  const safeIndex = Math.max(0, Math.floor(index)) + 1;
  return `${prefix}—${String(safeIndex).padStart(2, '0')}`;
}

export function clampUnitProgress(
  currentTime: number,
  duration: number
): number {
  if (
    !Number.isFinite(currentTime) ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return 0;
  }
  return Math.max(0, Math.min(1, currentTime / duration));
}

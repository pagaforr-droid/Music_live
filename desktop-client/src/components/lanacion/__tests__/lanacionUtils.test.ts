import { describe, expect, it } from 'vitest';
import type { BandAlbum } from '../../../types/bandContent';
import {
  buildAlbumEraFilters,
  clampUnitProgress,
  extractAlbumEraYear,
  filterAlbumsByEra,
  formatCatalogNumber,
  parseConcertDateParts,
  splitArenaHeadline,
} from '../lanacionUtils';

const MOCK_ALBUMS: BandAlbum[] = [
  {
    id: 'alb-1',
    title: 'Rugido de Acero',
    artist: 'La Nación del León',
    cover_url: '',
    release_date: '2026',
    tracks: [],
  },
  {
    id: 'alb-2',
    title: 'Fuego Nocturno',
    artist: 'La Nación del León',
    cover_url: '',
    release_date: '14 Oct 2024',
    tracks: [],
  },
  {
    id: 'alb-3',
    title: 'Sesiones Crudas',
    artist: 'La Nación del León',
    cover_url: '',
    release_date: 'Edición Especial',
    tracks: [],
  },
];

describe('lanacionUtils — Editorial Archive & Tour Formatters', () => {
  it('parses valid concert ISO dates and marks upcoming vs past accurately', () => {
    const fixedNow = new Date('2026-06-01T12:00:00Z').getTime();
    const upcoming = parseConcertDateParts('2026-11-18T21:30:00', fixedNow);
    expect(upcoming.day).toBe('18');
    expect(upcoming.month).toBe('NOV');
    expect(upcoming.year).toBe('2026');
    expect(upcoming.time).toBe('21:30h');
    expect(upcoming.isUpcoming).toBe(true);

    const past = parseConcertDateParts('2025-02-05T20:00:00', fixedNow);
    expect(past.day).toBe('05');
    expect(past.month).toBe('FEB');
    expect(past.year).toBe('2025');
    expect(past.isUpcoming).toBe(false);

    const invalid = parseConcertDateParts('invalid-date', fixedNow);
    expect(invalid.day).toBe('--');
    expect(invalid.month).toBe('---');
    expect(invalid.isUpcoming).toBe(false);
  });

  it('splits arena headlines into two balanced typographic lines', () => {
    expect(splitArenaHeadline('LA NACIÓN DEL LEÓN')).toEqual([
      'LA NACIÓN',
      'DEL LEÓN',
    ]);
    expect(splitArenaHeadline('RUGIDO ETERNO')).toEqual(['RUGIDO', 'ETERNO']);
    expect(splitArenaHeadline('ÚNICO')).toEqual(['ÚNICO', '']);
    expect(splitArenaHeadline('   ')).toEqual(['La Nación', 'del León']);
  });

  it('extracts album era years and builds deduplicated descending filters', () => {
    expect(extractAlbumEraYear('2026')).toBe('2026');
    expect(extractAlbumEraYear('14 Oct 2024')).toBe('2024');
    expect(extractAlbumEraYear('Edición Especial')).toBe('EDICIÓN ESPECIAL');
    expect(extractAlbumEraYear(null)).toBe('ARCHIVO');

    expect(buildAlbumEraFilters([])).toEqual(['TODOS']);
    expect(buildAlbumEraFilters(MOCK_ALBUMS)).toEqual([
      'TODOS',
      'EDICIÓN ESPECIAL',
      '2026',
      '2024',
    ]);
  });

  it('filters albums by era without mutating order', () => {
    expect(filterAlbumsByEra(MOCK_ALBUMS, 'TODOS')).toHaveLength(3);
    expect(filterAlbumsByEra(MOCK_ALBUMS, '2026').map((a) => a.id)).toEqual([
      'alb-1',
    ]);
    expect(filterAlbumsByEra(MOCK_ALBUMS, '2024').map((a) => a.id)).toEqual([
      'alb-2',
    ]);
  });

  it('formats catalog numbers and clamps playback unit progress safely', () => {
    expect(formatCatalogNumber(0)).toBe('CAT. LNL—01');
    expect(formatCatalogNumber(9, 'REEL')).toBe('REEL—10');

    expect(clampUnitProgress(50, 200)).toBeCloseTo(0.25, 4);
    expect(clampUnitProgress(250, 200)).toBe(1);
    expect(clampUnitProgress(-10, 200)).toBe(0);
    expect(clampUnitProgress(10, 0)).toBe(0);
    expect(clampUnitProgress(Number.NaN, 120)).toBe(0);
  });
});

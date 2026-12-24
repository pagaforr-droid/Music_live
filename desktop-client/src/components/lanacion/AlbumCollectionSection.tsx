import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  ArrowUpRight,
  ChevronDown,
  Disc3,
  Loader2,
  Maximize2,
  Pause,
  Play,
  Radio,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { BandAlbum } from '../../types/bandContent';
import type { BandAudioPlayerState } from '../../hooks/useBandAudioPlayer';
import { formatSecondsToMMSS } from '../../services/bandContentService';
import {
  AcousticDeckCanvas,
  AlbumVinylPlate,
  DiscographySkeleton,
  EASE_OUT_FLUID,
  EditorialChapterHeader,
  EqBars,
  ICON_STROKE,
  LionPillButton,
  LionPillLink,
  RevealOnScroll,
  SPRING_UI,
} from './LionPrimitives';
import {
  buildAlbumEraFilters,
  clampUnitProgress,
  extractAlbumEraYear,
  filterAlbumsByEra,
  formatCatalogNumber,
} from './lanacionUtils';
import { SpotifyGlyph } from './SpotifyEmbedStage';
import type { ExpandedPlayerLaunchTarget } from './BandExpandedPlayerModal';
import {
  resolveSpotifyOptionForAlbum,
  resolveSpotifyOptionForTrack,
  type SpotifyCatalogOption,
} from './spotifyUtils';

interface AlbumCollectionSectionProps {
  albums: BandAlbum[];
  loading: boolean;
  player: BandAudioPlayerState;
  bandName: string;
  bookingEmail: string;
  socialLinks: Array<{ label: string; url: string }>;
  isAuthenticated: boolean;
  defaultCover: string;
  spotifyOptions?: SpotifyCatalogOption[];
  onOpenSpotify?: (option: SpotifyCatalogOption | null) => void;
  onOpenExpandedPlayer?: (target?: ExpandedPlayerLaunchTarget) => void;
}

export const AlbumCollectionSection: React.FC<AlbumCollectionSectionProps> = ({
  albums,
  loading,
  player,
  bandName,
  bookingEmail,
  socialLinks,
  isAuthenticated,
  defaultCover,
  spotifyOptions = [],
  onOpenSpotify,
  onOpenExpandedPlayer,
}) => {
  const reduceMotion = useReducedMotion();
  const [selectedEra, setSelectedEra] = useState<string>('TODOS');
  const [showArchiveGrid, setShowArchiveGrid] = useState<boolean>(true);
  const [openDropdownId, setOpenDropdownId] = useState<string | null>(null);
  const dropdownContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openDropdownId) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        dropdownContainerRef.current &&
        !dropdownContainerRef.current.contains(e.target as Node)
      ) {
        setOpenDropdownId(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenDropdownId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openDropdownId]);

  const eraFilters = useMemo(() => buildAlbumEraFilters(albums), [albums]);
  const filteredAlbums = useMemo(
    () => filterAlbumsByEra(albums, selectedEra),
    [albums, selectedEra]
  );

  const activeAlbum = player.activeAlbum;
  const activeAlbumIdx = useMemo(() => {
    if (!activeAlbum) return 0;
    const idx = albums.findIndex((a) => a.id === activeAlbum.id);
    return idx >= 0 ? idx : 0;
  }, [albums, activeAlbum]);

  const progressScale = clampUnitProgress(player.currentTime, player.duration);
  const streamPlatforms = socialLinks.filter(
    (s) =>
      s.label.toLowerCase().includes('spotify') ||
      s.label.toLowerCase().includes('apple') ||
      s.label.toLowerCase().includes('youtube')
  );

  const handleChooseAlbum = (album: BandAlbum, autoPlay: boolean) => {
    player.selectAlbum(album, autoPlay);
    document
      .getElementById('listening-room')
      ?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <section
      id="musica"
      className="lion-chapter-paper py-24 lg:py-36 px-4 sm:px-8 border-y border-[rgba(14,13,12,0.12)]"
    >
      <div ref={dropdownContainerRef} className="max-w-[1280px] mx-auto space-y-14">
        {/* Archival Header + U2-style Era Filters */}
        <EditorialChapterHeader
          tone="paper"
          indexLabel="01 // COLECCIÓN DE ÁLBUMES & ESCUCHA DIRECTA"
          title="DISCOGRAFÍA &"
          accentWord="EDICIONES"
          serifSubtitle="Cada producción registrada como documento sonoro — carátula interactiva, notas de estudio y reproducción maestra sin compresión artificial."
          rightSlot={
            eraFilters.length > 2 || albums.length > 1 ? (
              <div className="flex flex-wrap items-center gap-2">
                {eraFilters.length > 2 &&
                  eraFilters.map((era) => {
                    const active = selectedEra === era;
                    return (
                      <button
                        key={era}
                        type="button"
                        onClick={() => setSelectedEra(era)}
                        className={`relative px-4 py-2 rounded-full lion-mono text-[10.5px] tracking-[0.14em] uppercase transition-colors cursor-pointer ${
                          active
                            ? 'text-[#faf6ef]'
                            : 'border border-[rgba(14,13,12,0.18)] text-[#0e0d0c] hover:border-[#0e0d0c]'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="lion-era-filter-pill"
                            transition={SPRING_UI}
                            className="absolute inset-0 rounded-full bg-[#0e0d0c]"
                          />
                        )}
                        <span className="relative z-10">{era}</span>
                      </button>
                    );
                  })}
                {albums.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setShowArchiveGrid((v) => !v)}
                    className="px-3.5 py-2 rounded-full border border-[rgba(14,13,12,0.22)] hover:border-[#b8290e] text-[#554f48] hover:text-[#b8290e] lion-mono text-[10px] tracking-[0.14em] uppercase transition-colors cursor-pointer"
                  >
                    {showArchiveGrid ? 'Ocultar índice' : `Ver índice (${albums.length})`}
                  </button>
                )}
              </div>
            ) : undefined
          }
        />

        {loading || (albums.length > 0 && !activeAlbum) ? (
          <DiscographySkeleton />
        ) : !activeAlbum ? (
          /* Editorial Collector Preview when CMS has 0 albums yet */
          <RevealOnScroll className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-center pt-4">
            <div className="lg:col-span-5 flex justify-center lg:justify-start">
              <AlbumVinylPlate
                coverUrl={defaultCover}
                title={bandName}
                catalogId="CAT. LNL—01"
                isPlaying={false}
                tone="paper"
                size="lg"
              />
            </div>
            <div className="lg:col-span-7 space-y-6 lg:border-l lg:border-[rgba(14,13,12,0.14)] lg:pl-12">
              <div className="flex flex-wrap items-center gap-3">
                <span className="lion-tag-paper">EDICIÓN DE ESTUDIO</span>
                <span className="lion-mono text-[11px] tracking-[0.14em] text-[#b8290e]">
                  EN PREPARACIÓN · 2026
                </span>
              </div>
              <h3 className="lion-arena-section text-4xl sm:text-5xl text-[#0e0d0c]">
                PRÓXIMO LANZAMIENTO OFICIAL
              </h3>
              <p className="lion-serif-editorial text-2xl text-[#554f48] max-w-xl">
                Las cintas maestras de {bandName} están siendo preparadas para estreno oficial en catálogo.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-2">
                {streamPlatforms.map((s) => (
                  <LionPillLink
                    key={s.label}
                    variant="paper-secondary"
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                  >
                    {s.label}
                  </LionPillLink>
                ))}
                {isAuthenticated ? (
                  <LionPillLink
                    variant="paper-primary"
                    to="/nacion-cms"
                    icon={<Disc3 size={14} strokeWidth={ICON_STROKE} />}
                  >
                    Publicar álbum en CMS
                  </LionPillLink>
                ) : (
                  <LionPillLink
                    variant="paper-primary"
                    href={`mailto:${bookingEmail}?subject=${encodeURIComponent(
                      `Prensa & Lanzamientos · ${bandName}`
                    )}`}
                    icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                  >
                    Contacto de prensa
                  </LionPillLink>
                )}
              </div>
            </div>
          </RevealOnScroll>
        ) : (
          <div className="space-y-16">
            {/* U2 /collections/album Editorial Archive Strip (when >1 album exists) */}
            {albums.length > 1 && showArchiveGrid && (
              <motion.div
                layout
                className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-10 pb-14 border-b border-[rgba(14,13,12,0.16)]"
              >
                <AnimatePresence mode="popLayout">
                  {filteredAlbums.map((album, idx) => {
                    const isCurrent = activeAlbum.id === album.id;
                    const catalogLabel = formatCatalogNumber(
                      albums.findIndex((a) => a.id === album.id) >= 0
                        ? albums.findIndex((a) => a.id === album.id)
                        : idx
                    );
                    const yearLabel = extractAlbumEraYear(album.release_date);

                    return (
                      <motion.article
                        layout
                        key={album.id}
                        initial={reduceMotion ? false : { opacity: 0, y: 14 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96 }}
                        transition={{ duration: 0.32, ease: EASE_OUT_FLUID }}
                        className="group flex flex-col justify-between gap-5 pt-4 border-t border-[rgba(14,13,12,0.14)]"
                      >
                        <div className="space-y-5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="lion-mono text-[10.5px] tracking-[0.14em] text-[#b8290e]">
                              {catalogLabel} // {yearLabel}
                            </span>
                            <span className="lion-mono text-[10.5px] text-[#554f48]">
                              {album.tracks.length}{' '}
                              {album.tracks.length === 1 ? 'PISTA' : 'PISTAS'}
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleChooseAlbum(album, false)}
                            className="block text-left cursor-pointer w-full focus-visible:outline-offset-4"
                            aria-label={`Seleccionar álbum ${album.title}`}
                          >
                            <AlbumVinylPlate
                              coverUrl={album.cover_url || defaultCover}
                              title={album.title}
                              active={isCurrent}
                              isPlaying={isCurrent && player.isPlaying}
                              size="md"
                              tone="paper"
                            />
                          </button>

                          <div className="space-y-1.5">
                            <h3 className="lion-arena-section text-3xl text-[#0e0d0c] group-hover:text-[#b8290e] transition-colors">
                              {album.title}
                            </h3>
                            {album.description && (
                              <p className="lion-paper-body text-sm line-clamp-2">
                                {album.description}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5 pt-1 relative">
                          <button
                            type="button"
                            onClick={() => {
                              if (album.tracks.length > 0) {
                                player.playTrack(album, 0);
                              } else {
                                handleChooseAlbum(album, false);
                              }
                            }}
                            className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                              isCurrent && player.isPlaying
                                ? 'bg-[#b8290e] text-[#faf6ef]'
                                : 'bg-[#0e0d0c] hover:bg-[#b8290e] text-[#faf6ef]'
                            }`}
                          >
                            {isCurrent && player.isPlaying ? (
                              <Pause size={12} fill="currentColor" />
                            ) : (
                              <Play size={12} fill="currentColor" />
                            )}
                            <span>
                              {isCurrent && player.isPlaying
                                ? 'Sonando'
                                : 'Escuchar LP'}
                            </span>
                          </button>

                          {/* Desplegable: Audio Web HD / Spotify / Reproductor Completo */}
                          {(onOpenSpotify || onOpenExpandedPlayer) && (() => {
                            const menuKey = `card:${album.id}`;
                            const isMenuOpen = openDropdownId === menuKey;
                            const albumSpotify = resolveSpotifyOptionForAlbum(spotifyOptions, album);
                            return (
                              <div className="relative">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenDropdownId((prev) => (prev === menuKey ? null : menuKey))
                                  }
                                  aria-expanded={isMenuOpen}
                                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border text-xs font-medium transition-colors cursor-pointer ${
                                    isMenuOpen
                                      ? 'border-[#1DB954] bg-[#1DB954]/12 text-[#0e0d0c]'
                                      : 'border-[rgba(14,13,12,0.2)] hover:border-[#1DB954] text-[#0e0d0c]'
                                  }`}
                                >
                                  <SpotifyGlyph className="w-3.5 h-3.5 text-[#1DB954]" />
                                  <span>Escuchar en</span>
                                  <ChevronDown
                                    size={12}
                                    className={`transition-transform duration-200 ${
                                      isMenuOpen ? 'rotate-180' : ''
                                    }`}
                                  />
                                </button>

                                <AnimatePresence>
                                  {isMenuOpen && (
                                    <motion.div
                                      initial={{ opacity: 1, y: -4 }}
                                      animate={{ opacity: 1, y: 0 }}
                                      exit={{ opacity: 0, y: -4 }}
                                      transition={{ duration: 0.14, ease: EASE_OUT_FLUID }}
                                      className="absolute left-0 mt-2 w-60 rounded-2xl bg-[#faf6ee] border border-[rgba(14,13,12,0.16)] shadow-2xl overflow-hidden z-40"
                                    >
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenDropdownId(null);
                                          if (album.tracks.length > 0) {
                                            player.playTrack(album, 0);
                                          } else {
                                            handleChooseAlbum(album, false);
                                          }
                                        }}
                                        className="w-full px-3.5 py-2.5 flex items-center gap-2.5 text-left text-xs text-[#0e0d0c] hover:bg-[rgba(14,13,12,0.05)] transition-colors cursor-pointer"
                                      >
                                        <Radio size={14} className="text-[#b8290e] shrink-0" />
                                        <div>
                                          <div className="font-semibold">Audio Directo HD</div>
                                          <div className="text-[10px] text-[#554f48]">
                                            Reproducir en el sitio web
                                          </div>
                                        </div>
                                      </button>

                                      {onOpenSpotify && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenDropdownId(null);
                                            onOpenSpotify(albumSpotify);
                                          }}
                                          className="w-full px-3.5 py-2.5 flex items-center gap-2.5 text-left text-xs text-[#0e0d0c] hover:bg-[#1DB954]/12 border-t border-[rgba(14,13,12,0.08)] transition-colors cursor-pointer"
                                        >
                                          <SpotifyGlyph className="w-4 h-4 text-[#1DB954] shrink-0" />
                                          <div>
                                            <div className="font-semibold">Spotify (Aquí mismo)</div>
                                            <div className="text-[10px] text-[#554f48] truncate max-w-[175px]">
                                              {albumSpotify ? albumSpotify.label : 'Abrir reproductor Spotify'}
                                            </div>
                                          </div>
                                        </button>
                                      )}

                                      {onOpenExpandedPlayer && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenDropdownId(null);
                                            player.selectAlbum(album, false);
                                            onOpenExpandedPlayer('now');
                                          }}
                                          className="w-full px-3.5 py-2.5 flex items-center gap-2.5 text-left text-xs text-[#0e0d0c] hover:bg-[rgba(14,13,12,0.05)] border-t border-[rgba(14,13,12,0.08)] transition-colors cursor-pointer"
                                        >
                                          <Maximize2 size={13} className="text-[#554f48] shrink-0" />
                                          <div>
                                            <div className="font-semibold">Reproductor Completo</div>
                                            <div className="text-[10px] text-[#554f48]">
                                              Vista vinilo y playlist
                                            </div>
                                          </div>
                                        </button>
                                      )}

                                      {albumSpotify && (
                                        <a
                                          href={albumSpotify.resource.webUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          onClick={() => setOpenDropdownId(null)}
                                          className="w-full px-3.5 py-2 flex items-center justify-between text-[11px] font-medium text-[#14833b] bg-[#1DB954]/8 hover:bg-[#1DB954]/16 border-t border-[rgba(14,13,12,0.08)] transition-colors"
                                        >
                                          <span>Abrir app de Spotify</span>
                                          <ArrowUpRight size={12} />
                                        </a>
                                      )}
                                    </motion.div>
                                  )}
                                </AnimatePresence>
                              </div>
                            );
                          })()}

                          <button
                            type="button"
                            onClick={() => handleChooseAlbum(album, false)}
                            className="inline-flex items-center gap-1 px-3.5 py-2 rounded-full border border-[rgba(14,13,12,0.2)] hover:border-[#0e0d0c] text-xs font-medium text-[#0e0d0c] transition-colors cursor-pointer"
                          >
                            <span>Pistas y notas</span>
                            <ArrowUpRight size={13} strokeWidth={ICON_STROKE} />
                          </button>
                        </div>
                      </motion.article>
                    );
                  })}
                </AnimatePresence>
              </motion.div>
            )}

            {/* Active Album Listening Room & Liner Notes Spread */}
            <div id="listening-room" className="scroll-mt-24">
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeAlbum.id}
                  initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.3, ease: EASE_OUT_FLUID }}
                  className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-start"
                >
                  {/* Sticky Vinyl Sleeve Showcase & Liner Credits */}
                  <div className="lg:col-span-5 lg:sticky lg:top-24 space-y-7">
                    <AlbumVinylPlate
                      coverUrl={activeAlbum.cover_url || defaultCover}
                      title={activeAlbum.title}
                      catalogId={formatCatalogNumber(activeAlbumIdx)}
                      active
                      isPlaying={player.isPlaying}
                      size="lg"
                      tone="paper"
                    />

                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="lion-tag-paper">
                          {activeAlbum.release_date || 'EDICIÓN DE ESTUDIO'}
                        </span>
                        <span className="lion-mono text-[11px] tracking-[0.14em] text-[#b8290e]">
                          {activeAlbum.tracks.length}{' '}
                          {activeAlbum.tracks.length === 1
                            ? 'PISTA MAESTRA'
                            : 'PISTAS MAESTRAS'}
                        </span>
                      </div>

                      <h3 className="lion-arena-section text-4xl sm:text-5xl text-[#0e0d0c]">
                        {activeAlbum.title}
                      </h3>

                      {activeAlbum.description && (
                        <p className="lion-serif-editorial text-xl sm:text-2xl text-[#554f48]">
                          {activeAlbum.description}
                        </p>
                      )}

                      {activeAlbum.credits && (
                        <div className="border-l-2 border-[#b8290e] pl-4 py-0.5 text-xs text-[#554f48] leading-relaxed">
                          <span className="lion-mono text-[10px] uppercase tracking-[0.14em] text-[#0e0d0c] block mb-1">
                            Notas & Créditos
                          </span>
                          {activeAlbum.credits}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-3 pt-2">
                        <LionPillButton
                          variant="paper-primary"
                          disabled={activeAlbum.tracks.length === 0}
                          onClick={() => {
                            if (activeAlbum.tracks.length > 0) {
                              player.playTrack(
                                activeAlbum,
                                player.activeTrackIndex
                              );
                            }
                          }}
                          icon={
                            player.isBuffering ? (
                              <Loader2
                                size={14}
                                strokeWidth={ICON_STROKE}
                                className="animate-spin"
                              />
                            ) : player.isPlaying ? (
                              <Pause
                                size={14}
                                strokeWidth={ICON_STROKE}
                                fill="currentColor"
                              />
                            ) : (
                              <Play
                                size={14}
                                strokeWidth={ICON_STROKE}
                                fill="currentColor"
                                className="ml-0.5"
                              />
                            )
                          }
                        >
                          {player.isPlaying
                            ? 'Pausar álbum'
                            : 'Reproducir álbum'}
                        </LionPillButton>

                        {(onOpenSpotify || onOpenExpandedPlayer) && (() => {
                          const menuKey = `active:${activeAlbum.id}`;
                          const isMenuOpen = openDropdownId === menuKey;
                          const activeSpotifyOpt = resolveSpotifyOptionForAlbum(
                            spotifyOptions,
                            activeAlbum
                          );
                          return (
                            <div className="relative">
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenDropdownId((prev) => (prev === menuKey ? null : menuKey))
                                }
                                aria-expanded={isMenuOpen}
                                className="inline-flex items-center gap-2 min-h-[46px] px-5 rounded-full border border-[rgba(14,13,12,0.28)] hover:border-[#1DB954] bg-[#faf6ee] text-xs font-semibold text-[#0e0d0c] transition-colors cursor-pointer"
                              >
                                <SpotifyGlyph className="w-4 h-4 text-[#1DB954]" />
                                <span>Escuchar en Spotify</span>
                                <ChevronDown
                                  size={14}
                                  className={`transition-transform duration-200 ${
                                    isMenuOpen ? 'rotate-180' : ''
                                  }`}
                                />
                              </button>

                              <AnimatePresence>
                                {isMenuOpen && (
                                  <motion.div
                                    initial={{ opacity: 1, y: -4 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: -4 }}
                                    transition={{ duration: 0.14, ease: EASE_OUT_FLUID }}
                                    className="absolute left-0 mt-2 w-64 rounded-2xl bg-[#faf6ee] border border-[rgba(14,13,12,0.16)] shadow-2xl overflow-hidden z-40"
                                  >
                                    {onOpenSpotify && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenDropdownId(null);
                                          onOpenSpotify(activeSpotifyOpt);
                                        }}
                                        className="w-full px-4 py-3 flex items-center gap-2.5 text-left text-xs text-[#0e0d0c] hover:bg-[#1DB954]/12 transition-colors cursor-pointer"
                                      >
                                        <SpotifyGlyph className="w-4 h-4 text-[#1DB954] shrink-0" />
                                        <div>
                                          <div className="font-semibold">Reproducir Spotify aquí</div>
                                          <div className="text-[10px] text-[#554f48] truncate max-w-[185px]">
                                            {activeSpotifyOpt
                                              ? activeSpotifyOpt.label
                                              : 'Abrir reproductor Spotify integrado'}
                                          </div>
                                        </div>
                                      </button>
                                    )}

                                    {onOpenExpandedPlayer && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenDropdownId(null);
                                          onOpenExpandedPlayer('now');
                                        }}
                                        className="w-full px-4 py-3 flex items-center gap-2.5 text-left text-xs text-[#0e0d0c] hover:bg-[rgba(14,13,12,0.05)] border-t border-[rgba(14,13,12,0.08)] transition-colors cursor-pointer"
                                      >
                                        <Maximize2 size={14} className="text-[#b8290e] shrink-0" />
                                        <div>
                                          <div className="font-semibold">Abrir Reproductor Moderno</div>
                                          <div className="text-[10px] text-[#554f48]">
                                            Vista vinilo, favoritas y playlist
                                          </div>
                                        </div>
                                      </button>
                                    )}

                                    {activeSpotifyOpt && (
                                      <a
                                        href={activeSpotifyOpt.resource.webUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        onClick={() => setOpenDropdownId(null)}
                                        className="w-full px-4 py-2.5 flex items-center justify-between text-[11px] font-medium text-[#14833b] bg-[#1DB954]/8 hover:bg-[#1DB954]/16 border-t border-[rgba(14,13,12,0.08)] transition-colors"
                                      >
                                        <span>Ir a app Spotify</span>
                                        <ArrowUpRight size={12} />
                                      </a>
                                    )}
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </div>
                          );
                        })()}

                        {activeAlbum.buy_link && (
                          <LionPillLink
                            variant="paper-secondary"
                            href={activeAlbum.buy_link}
                            target="_blank"
                            rel="noreferrer"
                            icon={
                              <ArrowUpRight
                                size={14}
                                strokeWidth={ICON_STROKE}
                              />
                            }
                          >
                            Edición / Stream
                          </LionPillLink>
                        )}
                      </div>

                      {streamPlatforms.length > 0 && (
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-3 border-t border-[rgba(14,13,12,0.12)]">
                          <span className="lion-mono text-[10px] tracking-[0.14em] text-[#554f48] uppercase">
                            Disponible en:
                          </span>
                          {streamPlatforms.map((s) => (
                            <a
                              key={s.label}
                              href={s.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#0e0d0c] hover:text-[#b8290e] transition-colors"
                            >
                              <span>{s.label}</span>
                              <ArrowUpRight size={12} strokeWidth={ICON_STROKE} />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Open Archival Tracklist & Paper Spectrum Deck */}
                  <div className="lg:col-span-7 lg:border-l lg:border-[rgba(14,13,12,0.16)] lg:pl-12 space-y-6">
                    {/* Deck Header & Waveform */}
                    <div className="rounded-2xl bg-[#faf6ee] border border-[rgba(14,13,12,0.14)] p-5 sm:p-7 space-y-5 shadow-[0_18px_40px_-28px_rgba(14,13,12,0.22)]">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="min-w-0">
                          <div className="lion-mono text-[10px] tracking-[0.16em] text-[#b8290e] uppercase">
                            {activeAlbum.artist} · PISTA ACTIVA
                          </div>
                          <div className="lion-arena-section text-2xl sm:text-3xl text-[#0e0d0c] truncate mt-1">
                            {player.activeTrack
                              ? `${String(player.activeTrackIndex + 1).padStart(
                                  2,
                                  '0'
                                )} · ${player.activeTrack.title}`
                              : 'Sin pistas cargadas'}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={player.prevTrack}
                            disabled={!player.activeTrack}
                            aria-label="Anterior"
                            className="w-9 h-9 rounded-full border border-[rgba(14,13,12,0.2)] hover:border-[#0e0d0c] text-[#0e0d0c] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                          >
                            <SkipBack size={14} strokeWidth={ICON_STROKE} />
                          </button>
                          <button
                            type="button"
                            onClick={player.togglePlay}
                            disabled={!player.activeTrack}
                            aria-label={
                              player.isPlaying ? 'Pausar' : 'Reproducir'
                            }
                            className="w-11 h-11 rounded-full bg-[#b8290e] hover:bg-[#9f220b] text-[#faf6ef] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                          >
                            {player.isBuffering ? (
                              <Loader2
                                size={16}
                                strokeWidth={ICON_STROKE}
                                className="animate-spin"
                              />
                            ) : player.isPlaying ? (
                              <Pause
                                size={16}
                                strokeWidth={ICON_STROKE}
                                fill="currentColor"
                              />
                            ) : (
                              <Play
                                size={16}
                                strokeWidth={ICON_STROKE}
                                fill="currentColor"
                                className="ml-0.5"
                              />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={player.nextTrack}
                            disabled={!player.activeTrack}
                            aria-label="Siguiente"
                            className="w-9 h-9 rounded-full border border-[rgba(14,13,12,0.2)] hover:border-[#0e0d0c] text-[#0e0d0c] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                          >
                            <SkipForward size={14} strokeWidth={ICON_STROKE} />
                          </button>
                        </div>
                      </div>

                      <AcousticDeckCanvas
                        sampleFrequencyBins={player.sampleFrequencyBins}
                        isPlaying={player.isPlaying}
                        tone="paper"
                      />

                      <div className="flex items-center gap-3">
                        <span className="lion-mono text-[11px] text-[#554f48] w-10">
                          {formatSecondsToMMSS(player.currentTime)}
                        </span>
                        <div className="relative flex-1 flex items-center">
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 h-1 rounded-full bg-[rgba(14,13,12,0.12)] overflow-hidden"
                          >
                            <div
                              className="h-full bg-[#b8290e]"
                              style={{
                                transform: `scaleX(${progressScale})`,
                                transformOrigin: 'left',
                              }}
                            />
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={Math.max(player.duration, 1)}
                            step={0.5}
                            value={Math.min(
                              player.currentTime,
                              Math.max(player.duration, 1)
                            )}
                            onChange={(e) =>
                              player.seek(Number(e.target.value))
                            }
                            disabled={!player.activeTrack}
                            className="lion-scrubber lion-scrubber-paper relative z-10 w-full !bg-transparent"
                            aria-label="Progreso de reproducción"
                          />
                        </div>
                        <span className="lion-mono text-[11px] text-[#554f48] w-10 text-right">
                          {player.duration > 0
                            ? formatSecondsToMMSS(player.duration)
                            : player.activeTrack?.duration || '0:00'}
                        </span>

                        <div className="hidden sm:flex items-center gap-2 pl-3 border-l border-[rgba(14,13,12,0.14)]">
                          <button
                            type="button"
                            onClick={player.toggleMute}
                            aria-label={
                              player.isMuted ? 'Activar sonido' : 'Silenciar'
                            }
                            className="text-[#554f48] hover:text-[#0e0d0c] transition-colors cursor-pointer"
                          >
                            {player.isMuted || player.volume === 0 ? (
                              <VolumeX size={15} strokeWidth={ICON_STROKE} />
                            ) : (
                              <Volume2 size={15} strokeWidth={ICON_STROKE} />
                            )}
                          </button>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={player.isMuted ? 0 : player.volume}
                            onChange={(e) =>
                              player.setVolume(Number(e.target.value))
                            }
                            className="lion-scrubber lion-scrubber-paper w-16"
                            aria-label="Volumen"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Tracklist Ledger */}
                    {activeAlbum.tracks.length === 0 ? (
                      <p className="py-8 text-sm text-[#554f48]">
                        Este álbum aún no tiene pistas cargadas. Agrégalas desde el panel CMS.
                      </p>
                    ) : (
                      <div className="divide-y divide-[rgba(14,13,12,0.13)] border-y border-[rgba(14,13,12,0.16)]">
                        {activeAlbum.tracks.map((track, idx) => {
                          const isCurrent = player.activeTrack?.id === track.id;
                          const splitSideB =
                            activeAlbum.tracks.length >= 6 &&
                            idx === Math.ceil(activeAlbum.tracks.length / 2);

                          return (
                            <React.Fragment key={track.id}>
                              {(idx === 0 || splitSideB) &&
                                activeAlbum.tracks.length >= 6 && (
                                  <div className="py-2 px-3 flex items-center justify-between bg-[rgba(14,13,12,0.04)] lion-mono text-[10px] tracking-[0.18em] text-[#554f48] uppercase">
                                    <span>
                                      {idx === 0 ? 'LADO A // CARA I' : 'LADO B // CARA II'}
                                    </span>
                                    <span>33⅓ RPM</span>
                                  </div>
                                )}

                              <button
                                type="button"
                                onClick={() =>
                                  player.playTrack(activeAlbum, idx)
                                }
                                className="relative w-full text-left py-4 px-3.5 flex items-center justify-between gap-4 cursor-pointer group transition-colors hover:bg-[rgba(14,13,12,0.035)]"
                              >
                                {isCurrent && (
                                  <motion.span
                                    layoutId="lion-paper-active-track"
                                    transition={SPRING_UI}
                                    className="absolute inset-y-1 left-0 w-1 rounded-full bg-[#b8290e]"
                                  />
                                )}
                                <div className="relative z-10 flex items-center gap-4 min-w-0">
                                  <span
                                    className={`lion-mono text-xs w-7 shrink-0 ${
                                      isCurrent
                                        ? 'text-[#b8290e] font-semibold'
                                        : 'text-[#554f48] group-hover:text-[#0e0d0c]'
                                    }`}
                                  >
                                    {String(idx + 1).padStart(2, '0')}
                                  </span>
                                  <div className="min-w-0">
                                    <div
                                      className={`text-[15.5px] font-medium truncate transition-transform duration-200 group-hover:translate-x-1 ${
                                        isCurrent
                                          ? 'text-[#0e0d0c] font-semibold'
                                          : 'text-[#0e0d0c]/85 group-hover:text-[#0e0d0c]'
                                      }`}
                                    >
                                      {track.title}
                                    </div>
                                    {!track.audio_url && (
                                      <div className="text-[11px] text-[#554f48]">
                                        Audio pendiente de carga en CMS
                                      </div>
                                    )}
                                  </div>
                                </div>

                                <div className="relative z-10 flex items-center gap-3 sm:gap-4 shrink-0">
                                  {track.spotify_url && onOpenSpotify && (
                                    <span
                                      role="button"
                                      tabIndex={0}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenSpotify(
                                          resolveSpotifyOptionForTrack(
                                            spotifyOptions,
                                            track,
                                            activeAlbum
                                          )
                                        );
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          onOpenSpotify(
                                            resolveSpotifyOptionForTrack(
                                              spotifyOptions,
                                              track,
                                              activeAlbum
                                            )
                                          );
                                        }
                                      }}
                                      title={`Escuchar "${track.title}" en Spotify`}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#1DB954]/14 hover:bg-[#1DB954] text-[#14833b] hover:text-[#070606] text-[10px] font-semibold transition-colors cursor-pointer"
                                    >
                                      <SpotifyGlyph className="w-3 h-3" />
                                      <span className="hidden sm:inline">Spotify</span>
                                    </span>
                                  )}
                                  {isCurrent && player.isPlaying ? (
                                    <EqBars
                                      active
                                      className="text-[#b8290e]"
                                    />
                                  ) : (
                                    <Play
                                      size={13}
                                      strokeWidth={ICON_STROKE}
                                      className="opacity-0 group-hover:opacity-100 text-[#b8290e] transition-opacity"
                                    />
                                  )}
                                  <span
                                    className={`lion-mono text-xs ${
                                      isCurrent
                                        ? 'text-[#0e0d0c] font-semibold'
                                        : 'text-[#554f48]'
                                    }`}
                                  >
                                    {track.duration || '0:00'}
                                  </span>
                                </div>
                              </button>
                            </React.Fragment>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </motion.div>
              </AnimatePresence>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

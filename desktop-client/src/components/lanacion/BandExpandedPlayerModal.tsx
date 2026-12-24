import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  ChevronDown,
  Heart,
  ListMusic,
  Loader2,
  Pause,
  Play,
  Radio,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { BandAlbum, BandProfile, BandTrack } from '../../types/bandContent';
import type { BandAudioPlayerState } from '../../hooks/useBandAudioPlayer';
import { formatSecondsToMMSS } from '../../services/bandContentService';
import { EASE_OUT_FLUID, EqBars, ICON_STROKE, SPRING_UI } from './LionPrimitives';
import { clampUnitProgress } from './lanacionUtils';
import { SpotifyEmbedStage, SpotifyGlyph } from './SpotifyEmbedStage';
import {
  formatRemainingTimeMMSS,
  resolveSpotifyOptionForAlbum,
  resolveSpotifyOptionForTrack,
  type SpotifyCatalogOption,
} from './spotifyUtils';

export type ExpandedPlayerTab = 'tracks' | 'explore' | 'albums' | 'favorites' | 'spotify';
export type ExpandedPlayerLaunchTarget = ExpandedPlayerTab | 'now';
type MobileStageView = 'now' | 'catalog';

interface FlattenedTrackItem {
  album: BandAlbum;
  track: BandTrack;
  trackIndex: number;
}

interface BandExpandedPlayerModalProps {
  open: boolean;
  onClose: () => void;
  player: BandAudioPlayerState;
  profile: BandProfile;
  albums: BandAlbum[];
  spotifyOptions: SpotifyCatalogOption[];
  selectedSpotifyKey: string;
  onSelectSpotifyKey: (key: string) => void;
  activeSource: 'native' | 'spotify';
  onChangeSource: (source: 'native' | 'spotify') => void;
  activeTab: ExpandedPlayerTab;
  onChangeTab: (tab: ExpandedPlayerTab) => void;
  initialMobileView?: MobileStageView;
  defaultCover: string;
  isAuthenticated: boolean;
}

export const BandExpandedPlayerModal: React.FC<BandExpandedPlayerModalProps> = ({
  open,
  onClose,
  player,
  profile,
  albums,
  spotifyOptions,
  selectedSpotifyKey,
  onSelectSpotifyKey,
  activeSource,
  onChangeSource,
  activeTab,
  onChangeTab,
  initialMobileView = 'now',
  defaultCover,
  isAuthenticated,
}) => {
  const reduceMotion = useReducedMotion();
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileView, setMobileView] = useState<MobileStageView>('now');
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [showVolumePopover, setShowVolumePopover] = useState(false);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);

  const allTracks = useMemo<FlattenedTrackItem[]>(() => {
    const items: FlattenedTrackItem[] = [];
    for (const album of albums) {
      album.tracks.forEach((track, trackIndex) => {
        items.push({ album, track, trackIndex });
      });
    }
    return items;
  }, [albums]);

  const filteredTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return allTracks;
    return allTracks.filter(
      ({ album, track }) =>
        track.title.toLowerCase().includes(q) ||
        album.title.toLowerCase().includes(q) ||
        album.artist.toLowerCase().includes(q)
    );
  }, [allTracks, searchQuery]);

  const filteredAlbums = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return albums;
    return albums.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.artist.toLowerCase().includes(q) ||
        a.tracks.some((t) => t.title.toLowerCase().includes(q))
    );
  }, [albums, searchQuery]);

  const favoriteItems = useMemo(() => {
    const base = allTracks.filter(({ track }) => player.isFavoriteTrack(track.id));
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      ({ album, track }) =>
        track.title.toLowerCase().includes(q) || album.title.toLowerCase().includes(q)
    );
  }, [allTracks, player, searchQuery]);

  const recentItems = useMemo<FlattenedTrackItem[]>(() => {
    const lookup = new Map<string, FlattenedTrackItem>();
    for (const item of allTracks) {
      lookup.set(item.track.id, item);
    }
    const resolved: FlattenedTrackItem[] = [];
    for (const entry of player.recentTracks) {
      const found = lookup.get(entry.trackId);
      if (found) resolved.push(found);
    }
    return resolved.length > 0 ? resolved : allTracks.slice(0, 6);
  }, [allTracks, player.recentTracks]);

  const activeAlbum = player.activeAlbum || albums[0] || null;
  const activeTrack = player.activeTrack || activeAlbum?.tracks[0] || null;
  const coverUrl = activeAlbum?.cover_url || defaultCover;
  const backdropImage = coverUrl || profile.hero_image_url || defaultCover;

  const currentSpotifyOption =
    spotifyOptions.find((opt) => opt.key === selectedSpotifyKey) ?? spotifyOptions[0] ?? null;

  const progressScale = clampUnitProgress(player.currentTime, player.duration);
  const isCurrentFav = player.isFavoriteTrack(activeTrack?.id);

  // Sync mobile view only when modal opens from closed state
  const prevOpenRef = useRef(false);
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setMobileView(activeTab === 'spotify' ? 'catalog' : initialMobileView);
    }
    prevOpenRef.current = open;
  }, [open, activeTab, initialMobileView]);

  // Close menus on outside click
  useEffect(() => {
    if (!sourceMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (sourceMenuRef.current && !sourceMenuRef.current.contains(e.target as Node)) {
        setSourceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [sourceMenuOpen]);

  // Escape key closes dropdown first, then modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (sourceMenuOpen) {
          setSourceMenuOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, sourceMenuOpen, onClose]);

  const openSpotifyTarget = (option: SpotifyCatalogOption | null) => {
    player.pause();
    if (option) {
      onSelectSpotifyKey(option.key);
    }
    onChangeSource('spotify');
    onChangeTab('spotify');
    setMobileView('catalog');
    setSourceMenuOpen(false);
  };

  const switchToNative = () => {
    onChangeSource('native');
    setSourceMenuOpen(false);
  };

  const tabs: Array<{ id: ExpandedPlayerTab; label: string; count?: number; isSpotify?: boolean }> = [
    { id: 'tracks', label: 'Canciones', count: allTracks.length },
    { id: 'explore', label: 'Explorar' },
    { id: 'albums', label: 'Álbumes', count: albums.length },
    { id: 'favorites', label: 'Favoritas', count: favoriteItems.length },
    { id: 'spotify', label: 'Spotify', isSpotify: true },
  ];

  const renderTrackRow = (item: FlattenedTrackItem) => {
    const { album, track, trackIndex } = item;
    const isCurrent = player.activeTrack?.id === track.id;
    const isPlayingRow = isCurrent && player.isPlaying;
    const isFav = player.isFavoriteTrack(track.id);
    const spotifyOpt = resolveSpotifyOptionForTrack(spotifyOptions, track, album);
    const hasDedicatedTrackSpotify = Boolean(track.spotify_url);

    return (
      <div
        key={track.id}
        className={`group flex items-center justify-between gap-3 px-3 py-2.5 rounded-2xl transition-colors ${
          isCurrent
            ? 'bg-[#e9dfd1]/85 shadow-[inset_0_0_0_1px_rgba(184,41,14,0.22)]'
            : 'hover:bg-[#ede4d6]/70'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            onChangeSource('native');
            player.playTrack(album, trackIndex);
          }}
          className="flex items-center gap-3.5 min-w-0 flex-1 text-left cursor-pointer"
        >
          <div
            className="lion-player-vinyl-peek w-12"
            data-active={isCurrent ? 'true' : 'false'}
          >
            <img
              src={album.cover_url || defaultCover}
              alt={album.title}
              className="relative z-10 w-11 h-11 rounded-lg object-cover border border-[rgba(14,13,12,0.16)] shadow-sm"
            />
          </div>

          <div className="min-w-0 flex-1">
            <div
              className={`text-sm font-semibold truncate transition-colors ${
                isCurrent ? 'text-[#b8290e]' : 'text-[#0e0d0c] group-hover:text-[#b8290e]'
              }`}
            >
              {track.title}
            </div>
            <div className="text-[11.5px] text-[#554f48] truncate">
              {album.title} · {album.artist}
            </div>
          </div>
        </button>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {isPlayingRow ? (
            <EqBars active className="text-[#d92638] mr-1" />
          ) : (
            <span className="lion-mono text-[11px] text-[#554f48] hidden sm:inline mr-1">
              {track.duration || '0:00'}
            </span>
          )}

          {spotifyOpt && (
            <button
              type="button"
              onClick={() => openSpotifyTarget(spotifyOpt)}
              title={
                hasDedicatedTrackSpotify
                  ? `Escuchar "${track.title}" en Spotify`
                  : `Escuchar "${album.title}" en Spotify`
              }
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-semibold transition-colors cursor-pointer ${
                hasDedicatedTrackSpotify
                  ? 'bg-[#1DB954]/15 text-[#14833b] hover:bg-[#1DB954] hover:text-[#070606]'
                  : 'text-[#554f48] hover:bg-[#1DB954]/15 hover:text-[#14833b]'
              }`}
            >
              <SpotifyGlyph className="w-3 h-3" />
              <span className="hidden md:inline">Spotify</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => player.toggleFavoriteTrack(track.id)}
            aria-label={isFav ? 'Quitar de favoritas' : 'Agregar a favoritas'}
            className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              isFav
                ? 'text-[#d92638] bg-[#d92638]/10'
                : 'text-[#7c7369] hover:text-[#d92638] hover:bg-black/[0.04]'
            }`}
          >
            <Heart
              size={14}
              strokeWidth={ICON_STROKE}
              fill={isFav ? 'currentColor' : 'none'}
            />
          </button>
        </div>
      </div>
    );
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: EASE_OUT_FLUID }}
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Reproductor musical de La Nación del León"
          className="lion-glass-overlay fixed inset-0 z-[85] flex items-center justify-center p-2.5 sm:p-6"
        >
          <motion.div
            initial={reduceMotion ? false : { y: 22 }}
            animate={{ y: 0 }}
            exit={{ y: 18, opacity: 0 }}
            transition={SPRING_UI}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[1080px] h-[90dvh] lg:h-[670px] max-h-[92dvh] rounded-[28px] sm:rounded-[34px] overflow-hidden bg-[#faf6ee] text-[#0e0d0c] border border-[rgba(250,246,239,0.22)] shadow-[0_38px_100px_-16px_rgba(0,0,0,0.92)] flex flex-col lg:grid lg:grid-cols-12"
          >
            {/* MOBILE TOP SWITCHER BAR (< lg) */}
            <div className="lg:hidden flex items-center justify-between gap-2 px-4 py-2.5 bg-[#120b0d] text-[#faf6ef] border-b border-white/[0.1] shrink-0">
              <div className="flex items-center gap-1 bg-white/[0.08] p-1 rounded-full">
                <button
                  type="button"
                  onClick={() => setMobileView('now')}
                  className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                    mobileView === 'now'
                      ? 'bg-[#d92638] text-white'
                      : 'text-[#d4cbc0]'
                  }`}
                >
                  Ahora Suena
                </button>
                <button
                  type="button"
                  onClick={() => setMobileView('catalog')}
                  className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                    mobileView === 'catalog'
                      ? 'bg-[#d92638] text-white'
                      : 'text-[#d4cbc0]'
                  }`}
                >
                  Playlist & Spotify
                </button>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Minimizar reproductor"
                className="w-8 h-8 rounded-full bg-white/[0.08] hover:bg-white/[0.16] flex items-center justify-center cursor-pointer"
              >
                <ChevronDown size={17} strokeWidth={ICON_STROKE} />
              </button>
            </div>

            {/* ===============================================================
                LEFT 5 COLS: REFERENCE "NOW PLAYING" STAGE (Wave + Spinning Vinyl)
               =============================================================== */}
            <div
              className={`lg:col-span-5 flex-col justify-between bg-[#faf6ee] border-r border-[rgba(14,13,12,0.1)] relative overflow-hidden ${
                mobileView === 'now' ? 'flex flex-1 min-h-0' : 'hidden lg:flex'
              }`}
            >
              {/* Atmospheric Dark Upper Half (overflow-hidden stays only on backdrop layer so source dropdown never clips) */}
              <div className="relative h-[44%] min-h-[210px] bg-[#1a080b] text-[#faf6ef] flex flex-col justify-between shrink-0">
                <div className="absolute inset-0 overflow-hidden pointer-events-none">
                  <img
                    src={backdropImage}
                    alt=""
                    aria-hidden="true"
                    className="w-full h-full object-cover scale-110 blur-md opacity-45"
                  />
                  <div
                    className="absolute inset-0"
                    style={{
                      background:
                        'linear-gradient(180deg, rgba(18,7,9,0.72) 0%, rgba(44,10,16,0.58) 55%, rgba(16,6,8,0.88) 100%)',
                    }}
                  />
                </div>

                {/* Stage Header Bar + Source Dropdown (z-40 sits cleanly above centered vinyl z-20) */}
                <div className="relative z-40 px-5 pt-4 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-[#f05a38] animate-pulse" />
                    <span className="lion-mono text-[10px] tracking-[0.2em] uppercase text-[#faf6ef]/90">
                      NOW PLAYING
                    </span>
                  </div>

                  {/* Dropdown Fuente: Audio Directo HD vs Spotify */}
                  <div ref={sourceMenuRef} className="relative">
                    <button
                      type="button"
                      onClick={() => setSourceMenuOpen((v) => !v)}
                      aria-expanded={sourceMenuOpen}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium border backdrop-blur-md transition-colors cursor-pointer ${
                        activeSource === 'spotify'
                          ? 'bg-[#1DB954]/20 border-[#1DB954]/50 text-[#9df2ba]'
                          : 'bg-white/[0.1] border-white/[0.2] text-[#faf6ef] hover:bg-white/[0.18]'
                      }`}
                    >
                      {activeSource === 'spotify' ? (
                        <SpotifyGlyph className="w-3.5 h-3.5 text-[#1DB954]" />
                      ) : (
                        <Radio size={12} className="text-[#f05a38]" />
                      )}
                      <span>{activeSource === 'spotify' ? 'Spotify' : 'Audio HD'}</span>
                      <ChevronDown
                        size={12}
                        className={`transition-transform duration-200 ${
                          sourceMenuOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    <AnimatePresence>
                      {sourceMenuOpen && (
                        <motion.div
                          initial={{ opacity: 1, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                          transition={{ duration: 0.14, ease: EASE_OUT_FLUID }}
                          className="absolute right-0 mt-2 w-64 rounded-2xl bg-[#161318] text-[#faf6ef] border border-white/[0.22] shadow-[0_24px_60px_rgba(0,0,0,0.92)] overflow-hidden z-50"
                        >
                          <div className="px-3 py-2 text-[9.5px] lion-mono tracking-[0.15em] uppercase text-[#969087] border-b border-white/[0.08]">
                            Elegir fuente de audio
                          </div>
                          <button
                            type="button"
                            onClick={switchToNative}
                            className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                              activeSource === 'native'
                                ? 'bg-[#c43214]/25 text-white'
                                : 'hover:bg-white/[0.06] text-[#d4cbc0]'
                            }`}
                          >
                            <div className="flex items-center gap-2.5">
                              <Radio size={14} className="text-[#f05a38]" />
                              <div>
                                <div className="font-semibold">Audio Directo HD</div>
                                <div className="text-[10px] text-[#969087]">
                                  Catálogo oficial sin cortes
                                </div>
                              </div>
                            </div>
                            {activeSource === 'native' && (
                              <span className="w-2 h-2 rounded-full bg-[#f05a38]" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => openSpotifyTarget(currentSpotifyOption)}
                            className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs border-t border-white/[0.06] transition-colors cursor-pointer ${
                              activeSource === 'spotify'
                                ? 'bg-[#1DB954]/20 text-white'
                                : 'hover:bg-white/[0.06] text-[#d4cbc0]'
                            }`}
                          >
                            <div className="flex items-center gap-2.5">
                              <SpotifyGlyph className="w-4 h-4 text-[#1DB954]" />
                              <div>
                                <div className="font-semibold">Reproducir Spotify</div>
                                <div className="text-[10px] text-[#969087]">
                                  Abrir reproductor Spotify aquí
                                </div>
                              </div>
                            </div>
                            {activeSource === 'spotify' && (
                              <span className="w-2 h-2 rounded-full bg-[#1DB954]" />
                            )}
                          </button>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>

                {/* S-Curve Wave Divider Transition into Luminous Ivory */}
                <svg
                  viewBox="0 0 400 84"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  className="relative z-10 w-full h-16 sm:h-20 block -mb-[1px]"
                >
                  <path
                    d="M0,18 C92,82 292,-10 400,52 L400,84 L0,84 Z"
                    fill="#faf6ee"
                  />
                </svg>
              </div>

              {/* Center Floating Spinning Vinyl Disc Over the S-Curve */}
              <div className="relative z-20 -mt-28 sm:-mt-32 flex justify-center pointer-events-none">
                <div
                  data-playing={player.isPlaying ? 'true' : 'false'}
                  className="lion-vinyl-wrap relative w-40 h-40 sm:w-44 sm:h-44 rounded-full p-1.5 bg-[#faf6ee] shadow-[0_24px_48px_-14px_rgba(14,13,12,0.48)]"
                >
                  <div className="relative w-full h-full rounded-full overflow-hidden border-[3px] border-[#d92638]/75 bg-[#0e0d0c]">
                    <img
                      src={coverUrl}
                      alt={activeAlbum?.title || profile.band_name}
                      className="lion-vinyl-rotor w-full h-full object-cover"
                    />
                    {/* Vinyl grooves ring */}
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 rounded-full pointer-events-none"
                      style={{
                        background:
                          'radial-gradient(circle, transparent 42%, rgba(0,0,0,0.22) 44%, transparent 46%, transparent 68%, rgba(255,255,255,0.08) 70%, transparent 72%)',
                      }}
                    />
                    {/* Center vinyl spindle hole */}
                    <div className="absolute inset-0 flex items-center justify-center">
                      <div className="w-8 h-8 rounded-full bg-[#faf6ee] border-2 border-[#0e0d0c]/20 flex items-center justify-center shadow-inner">
                        <div className="w-3 h-3 rounded-full bg-[#1a080b]" />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Lower Luminous Ivory Player Deck */}
              <div className="flex-1 flex flex-col justify-between px-6 sm:px-8 pt-4 pb-6 bg-[#faf6ee] min-h-0">
                {/* Title & Subtitle */}
                <div className="text-center space-y-1">
                  <h3 className="lion-title text-2xl sm:text-[26px] text-[#0e0d0c] truncate">
                    {activeTrack ? activeTrack.title : activeAlbum?.title || profile.band_name}
                  </h3>
                  <p className="text-xs sm:text-sm text-[#554f48] truncate">
                    {activeAlbum
                      ? `${activeAlbum.artist} · ${activeAlbum.title}`
                      : profile.band_name}
                  </p>
                  {activeSource === 'spotify' && currentSpotifyOption && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangeTab('spotify');
                        setMobileView('catalog');
                      }}
                      className="inline-flex items-center gap-1.5 mt-1 px-2.5 py-0.5 rounded-full bg-[#1DB954]/15 text-[#14833b] text-[10.5px] font-semibold cursor-pointer"
                    >
                      <SpotifyGlyph className="w-3 h-3" />
                      <span>Modo Spotify activo · Ver panel →</span>
                    </button>
                  )}
                </div>

                {/* Crimson Scrubber + Elapsed & Negative Remaining Time */}
                <div className="space-y-1.5 pt-2">
                  <div className="relative flex items-center">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 h-[3.5px] rounded-full bg-[rgba(14,13,12,0.12)] overflow-hidden"
                    >
                      <div
                        className="h-full bg-[#d92638]"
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
                      value={Math.min(player.currentTime, Math.max(player.duration, 1))}
                      onChange={(e) => player.seek(Number(e.target.value))}
                      disabled={!activeTrack || !activeTrack.audio_url}
                      className="lion-scrubber-crimson relative z-10 w-full"
                      aria-label="Posición de la canción"
                    />
                  </div>
                  <div className="flex items-center justify-between lion-mono text-[11px] text-[#554f48]">
                    <span>{formatSecondsToMMSS(player.currentTime)}</span>
                    <span>
                      {player.duration > 0
                        ? formatRemainingTimeMMSS(player.currentTime, player.duration)
                        : activeTrack?.duration
                          ? `-${activeTrack.duration}`
                          : '-0:00'}
                    </span>
                  </div>
                </div>

                {/* Hero Circular Crimson Transport Controls */}
                <div className="flex items-center justify-center gap-6 py-2">
                  <button
                    type="button"
                    onClick={() => {
                      onChangeSource('native');
                      player.prevTrack();
                    }}
                    disabled={!activeTrack}
                    aria-label="Pista anterior"
                    className="w-11 h-11 rounded-full text-[#d92638] hover:bg-[#d92638]/10 flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer active:scale-95"
                  >
                    <SkipBack size={22} fill="currentColor" strokeWidth={ICON_STROKE} />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onChangeSource('native');
                      player.togglePlay();
                    }}
                    disabled={!activeTrack}
                    aria-label={player.isPlaying ? 'Pausar' : 'Reproducir'}
                    className="w-16 h-16 rounded-full bg-[#d92638] hover:bg-[#b81d2d] text-white flex items-center justify-center shadow-[0_14px_30px_-6px_rgba(217,38,56,0.55)] transition-all disabled:opacity-35 cursor-pointer active:scale-95"
                  >
                    {player.isBuffering ? (
                      <Loader2 size={24} className="animate-spin" />
                    ) : player.isPlaying ? (
                      <Pause size={24} fill="currentColor" />
                    ) : (
                      <Play size={24} fill="currentColor" className="ml-0.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onChangeSource('native');
                      player.nextTrack();
                    }}
                    disabled={!activeTrack}
                    aria-label="Siguiente pista"
                    className="w-11 h-11 rounded-full text-[#d92638] hover:bg-[#d92638]/10 flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer active:scale-95"
                  >
                    <SkipForward size={22} fill="currentColor" strokeWidth={ICON_STROKE} />
                  </button>
                </div>

                {/* Error or Spotify-Only Quick Fallback */}
                {(player.error || (activeTrack && !activeTrack.audio_url && activeTrack.spotify_url)) && (
                  <div className="text-center text-[11px] text-[#b8290e] flex flex-wrap items-center justify-center gap-2">
                    <span>{player.error || 'Pista disponible en Spotify.'}</span>
                    {activeTrack &&
                      resolveSpotifyOptionForTrack(spotifyOptions, activeTrack, activeAlbum) && (
                        <button
                          type="button"
                          onClick={() =>
                            openSpotifyTarget(
                              resolveSpotifyOptionForTrack(spotifyOptions, activeTrack, activeAlbum)
                            )
                          }
                          className="underline font-semibold text-[#14833b] cursor-pointer"
                        >
                          Escuchar en Spotify
                        </button>
                      )}
                  </div>
                )}

                {/* Bottom Utility Bar: Favorite, Repeat, Shuffle, Volume, Queue */}
                <div className="relative flex items-center justify-between pt-2 border-t border-[rgba(14,13,12,0.08)]">
                  <button
                    type="button"
                    onClick={() => activeTrack && player.toggleFavoriteTrack(activeTrack.id)}
                    disabled={!activeTrack}
                    aria-label={isCurrentFav ? 'Quitar favorito' : 'Guardar en favoritas'}
                    title="Favorita"
                    className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer disabled:opacity-30 ${
                      isCurrentFav
                        ? 'text-[#d92638] bg-[#d92638]/10'
                        : 'text-[#6c6258] hover:text-[#d92638]'
                    }`}
                  >
                    <Heart
                      size={17}
                      strokeWidth={ICON_STROKE}
                      fill={isCurrentFav ? 'currentColor' : 'none'}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={player.cycleRepeatMode}
                    aria-label={`Modo repetición: ${player.repeatMode}`}
                    title={
                      player.repeatMode === 'one'
                        ? 'Repetir esta canción'
                        : player.repeatMode === 'all'
                          ? 'Repetir álbum'
                          : 'Repetición desactivada'
                    }
                    className={`relative w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                      player.repeatMode !== 'off'
                        ? 'text-[#d92638] bg-[#d92638]/10'
                        : 'text-[#6c6258] hover:text-[#0e0d0c]'
                    }`}
                  >
                    {player.repeatMode === 'one' ? (
                      <Repeat1 size={17} strokeWidth={ICON_STROKE} />
                    ) : (
                      <Repeat size={17} strokeWidth={ICON_STROKE} />
                    )}
                    {player.repeatMode === 'all' && (
                      <span className="absolute -bottom-0.5 w-1 h-1 rounded-full bg-[#d92638]" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={player.toggleShuffle}
                    aria-label="Reproducción aleatoria"
                    title={player.isShuffle ? 'Aleatorio activado' : 'Activar aleatorio'}
                    className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                      player.isShuffle
                        ? 'text-[#d92638] bg-[#d92638]/10'
                        : 'text-[#6c6258] hover:text-[#0e0d0c]'
                    }`}
                  >
                    <Shuffle size={17} strokeWidth={ICON_STROKE} />
                  </button>

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowVolumePopover((v) => !v)}
                      aria-label="Control de volumen"
                      title="Volumen"
                      className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                        showVolumePopover || player.isMuted
                          ? 'text-[#d92638] bg-[#d92638]/10'
                          : 'text-[#6c6258] hover:text-[#0e0d0c]'
                      }`}
                    >
                      {player.isMuted || player.volume === 0 ? (
                        <VolumeX size={17} strokeWidth={ICON_STROKE} />
                      ) : (
                        <Volume2 size={17} strokeWidth={ICON_STROKE} />
                      )}
                    </button>

                    <AnimatePresence>
                      {showVolumePopover && (
                        <motion.div
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: 4 }}
                          transition={SPRING_UI}
                          className="absolute bottom-11 right-0 bg-[#141214] text-[#faf6ef] px-3 py-2.5 rounded-xl shadow-xl border border-white/[0.14] flex items-center gap-2 z-30"
                        >
                          <button
                            type="button"
                            onClick={player.toggleMute}
                            className="text-[#faf6ef] hover:text-[#f05a38] cursor-pointer"
                            aria-label="Silenciar"
                          >
                            {player.isMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                          </button>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={player.isMuted ? 0 : player.volume}
                            onChange={(e) => player.setVolume(Number(e.target.value))}
                            className="lion-scrubber w-24"
                            aria-label="Volumen"
                          />
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onChangeTab('tracks');
                      setMobileView('catalog');
                    }}
                    aria-label="Abrir lista de reproducción"
                    title="Ver cola / playlist"
                    className="w-9 h-9 rounded-full text-[#6c6258] hover:text-[#0e0d0c] hover:bg-black/[0.04] flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <ListMusic size={17} strokeWidth={ICON_STROKE} />
                  </button>
                </div>
              </div>
            </div>

            {/* ===============================================================
                RIGHT 7 COLS: DISCOVERY, MY PLAYLIST & INTEGRATED SPOTIFY
               =============================================================== */}
            <div
              className={`lg:col-span-7 flex-col bg-[#faf6ee] min-h-0 overflow-hidden ${
                mobileView === 'catalog' ? 'flex flex-1' : 'hidden lg:flex'
              }`}
            >
              {/* Top Bar: Search + Close */}
              <div className="px-5 sm:px-7 pt-5 pb-3 border-b border-[rgba(14,13,12,0.08)] space-y-4 shrink-0">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="lion-mono text-[10px] tracking-[0.16em] uppercase text-[#b8290e]">
                      {profile.band_name} · ESTUDIO & STREAMING
                    </div>
                    <h2
                      className="text-2xl sm:text-3xl font-extrabold uppercase tracking-tight leading-none text-[#0e0d0c] mt-0.5"
                      style={{ fontFamily: 'var(--lion-f-arena)' }}
                    >
                      MI PLAYLIST & CATÁLOGO
                    </h2>
                  </div>

                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Cerrar reproductor"
                    className="hidden lg:flex w-10 h-10 rounded-full border border-[rgba(14,13,12,0.14)] hover:border-[#0e0d0c] text-[#0e0d0c] items-center justify-center transition-colors cursor-pointer shrink-0"
                  >
                    <X size={18} strokeWidth={ICON_STROKE} />
                  </button>
                </div>

                {/* Search Box + Quick Spotify Trigger */}
                <div className="flex items-center gap-2.5">
                  <div className="relative flex-1">
                    <Search
                      size={15}
                      strokeWidth={ICON_STROKE}
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#7c7369]"
                    />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Buscar canción, álbum o artista..."
                      className="w-full h-10 pl-10 pr-8 rounded-full bg-[#ffffff] border border-[rgba(14,13,12,0.12)] focus:border-[#b8290e] text-xs sm:text-sm text-[#0e0d0c] placeholder:text-[#8c8277] outline-none transition-colors"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Limpiar búsqueda"
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-[#7c7369] hover:text-[#0e0d0c] cursor-pointer"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      if (activeTab === 'spotify') {
                        onChangeTab('tracks');
                      } else {
                        openSpotifyTarget(currentSpotifyOption);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 h-10 px-3.5 rounded-full text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                      activeTab === 'spotify'
                        ? 'bg-[#1DB954] text-[#070606]'
                        : 'bg-[#0e0d0c] hover:bg-[#1DB954] text-[#faf6ef] hover:text-[#070606]'
                    }`}
                  >
                    <SpotifyGlyph className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Spotify</span>
                  </button>
                </div>

                {/* Animated Tabs */}
                <div className="flex items-center gap-1 overflow-x-auto pb-1 -mx-1 px-1">
                  {tabs.map((tab) => {
                    const isSelected = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          onChangeTab(tab.id);
                          if (tab.id === 'spotify') {
                            onChangeSource('spotify');
                          }
                        }}
                        className={`relative px-3.5 py-2 text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                          isSelected
                            ? tab.isSpotify
                              ? 'text-[#14833b]'
                              : 'text-[#d92638]'
                            : 'text-[#6c6258] hover:text-[#0e0d0c]'
                        }`}
                      >
                        {tab.isSpotify && <SpotifyGlyph className="w-3.5 h-3.5" />}
                        <span>{tab.label}</span>
                        {typeof tab.count === 'number' && (
                          <span className="lion-mono text-[10px] opacity-70">{tab.count}</span>
                        )}
                        {isSelected && (
                          <motion.span
                            layoutId="lion-expanded-player-tab"
                            transition={SPRING_UI}
                            className={`absolute inset-x-2 bottom-0 h-[2.5px] rounded-full ${
                              tab.isSpotify ? 'bg-[#1DB954]' : 'bg-[#d92638]'
                            }`}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Scrollable Content Region */}
              <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-5 space-y-6">
                {/* TAB: TRACKS / MY PLAYLIST */}
                {activeTab === 'tracks' && (
                  <div className="space-y-1.5">
                    {filteredTracks.length === 0 ? (
                      <div className="py-16 text-center text-sm text-[#554f48]">
                        No se encontraron canciones para "{searchQuery}".
                      </div>
                    ) : (
                      filteredTracks.map(renderTrackRow)
                    )}
                  </div>
                )}

                {/* TAB: EXPLORE / RECENTLY PLAYED + NEW RELEASES (Left screen of reference) */}
                {activeTab === 'explore' && (
                  <div className="space-y-7">
                    {/* Recently Played Vinyl-Peek Strip */}
                    <section className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-bold text-[#0e0d0c]">
                          {player.recentTracks.length > 0
                            ? 'Escuchadas recientemente'
                            : 'Selección destacada'}
                        </h3>
                        <button
                          type="button"
                          onClick={() => onChangeTab('tracks')}
                          className="text-xs font-medium text-[#b8290e] hover:underline cursor-pointer"
                        >
                          Ver todas ({allTracks.length})
                        </button>
                      </div>

                      {recentItems.length === 0 ? (
                        <p className="text-xs text-[#554f48]">
                          Aún no hay canciones publicadas.
                        </p>
                      ) : (
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
                          {recentItems.slice(0, 8).map((item) => {
                            const isCurrent = player.activeTrack?.id === item.track.id;
                            return (
                              <button
                                key={item.track.id}
                                type="button"
                                onClick={() => {
                                  onChangeSource('native');
                                  player.playTrack(item.album, item.trackIndex);
                                }}
                                className="group text-left space-y-2 cursor-pointer"
                              >
                                <div
                                  className="lion-player-vinyl-peek w-full"
                                  data-active={isCurrent ? 'true' : 'false'}
                                >
                                  <div className="relative z-10 w-full aspect-square rounded-xl overflow-hidden border border-[rgba(14,13,12,0.14)] shadow-sm">
                                    <img
                                      src={item.album.cover_url || defaultCover}
                                      alt={item.track.title}
                                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                                    />
                                    <div
                                      className={`absolute inset-0 bg-black/35 flex items-center justify-center transition-opacity ${
                                        isCurrent
                                          ? 'opacity-100'
                                          : 'opacity-0 group-hover:opacity-100'
                                      }`}
                                    >
                                      <span className="w-9 h-9 rounded-full bg-[#d92638] text-white flex items-center justify-center shadow-lg">
                                        {isCurrent && player.isPlaying ? (
                                          <Pause size={14} fill="currentColor" />
                                        ) : (
                                          <Play size={14} fill="currentColor" className="ml-0.5" />
                                        )}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                                <div className="min-w-0">
                                  <div
                                    className={`text-xs font-semibold truncate ${
                                      isCurrent ? 'text-[#b8290e]' : 'text-[#0e0d0c]'
                                    }`}
                                  >
                                    {item.track.title}
                                  </div>
                                  <div className="text-[11px] text-[#554f48] truncate">
                                    {item.album.title}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    {/* New Releases 2-Up Grid */}
                    <section className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-bold text-[#0e0d0c]">Nuevos lanzamientos</h3>
                        <button
                          type="button"
                          onClick={() => onChangeTab('albums')}
                          className="text-xs font-medium text-[#b8290e] hover:underline cursor-pointer"
                        >
                          Discografía ({albums.length})
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {albums.slice(0, 4).map((album) => {
                          const isCurrent = player.activeAlbum?.id === album.id;
                          const albumSpotify = resolveSpotifyOptionForAlbum(spotifyOptions, album);
                          return (
                            <div
                              key={album.id}
                              className="group rounded-2xl overflow-hidden bg-[#ffffff] border border-[rgba(14,13,12,0.1)] p-3 flex items-center gap-3.5 shadow-sm"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  onChangeSource('native');
                                  if (album.tracks.length > 0) {
                                    player.playTrack(album, 0);
                                  } else {
                                    player.selectAlbum(album, false);
                                  }
                                }}
                                className="relative w-20 h-20 rounded-xl overflow-hidden shrink-0 cursor-pointer"
                              >
                                <img
                                  src={album.cover_url || defaultCover}
                                  alt={album.title}
                                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                                />
                                <span className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                                  <Play size={18} fill="currentColor" />
                                </span>
                              </button>
                              <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="lion-mono text-[10px] text-[#b8290e] uppercase">
                                  {album.release_date || 'EDICIÓN'} · {album.tracks.length}{' '}
                                  {album.tracks.length === 1 ? 'PISTA' : 'PISTAS'}
                                </div>
                                <div className="text-sm font-bold text-[#0e0d0c] truncate">
                                  {album.title}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onChangeSource('native');
                                      player.playTrack(album, 0);
                                    }}
                                    disabled={album.tracks.length === 0}
                                    className={`px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-35 ${
                                      isCurrent && player.isPlaying
                                        ? 'bg-[#d92638] text-white'
                                        : 'bg-[#0e0d0c] text-[#faf6ef] hover:bg-[#d92638]'
                                    }`}
                                  >
                                    {isCurrent && player.isPlaying ? 'Sonando' : 'Escuchar'}
                                  </button>
                                  {albumSpotify && (
                                    <button
                                      type="button"
                                      onClick={() => openSpotifyTarget(albumSpotify)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1DB954]/15 hover:bg-[#1DB954] text-[#14833b] hover:text-[#070606] text-[10.5px] font-semibold transition-colors cursor-pointer"
                                    >
                                      <SpotifyGlyph className="w-3 h-3" />
                                      <span>Spotify</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  </div>
                )}

                {/* TAB: ALBUMS */}
                {activeTab === 'albums' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {filteredAlbums.length === 0 ? (
                      <div className="col-span-full py-16 text-center text-sm text-[#554f48]">
                        No se encontraron álbumes.
                      </div>
                    ) : (
                      filteredAlbums.map((album) => {
                        const isCurrent = player.activeAlbum?.id === album.id;
                        const albumSpotify = resolveSpotifyOptionForAlbum(spotifyOptions, album);
                        return (
                          <div
                            key={album.id}
                            className={`rounded-2xl p-4 border transition-colors flex flex-col justify-between gap-4 ${
                              isCurrent
                                ? 'bg-[#ffffff] border-[#d92638]/40 shadow-md'
                                : 'bg-[#ffffff]/75 border-[rgba(14,13,12,0.1)] hover:border-[rgba(14,13,12,0.24)]'
                            }`}
                          >
                            <div className="flex items-start gap-3.5">
                              <div
                                className="lion-player-vinyl-peek w-[72px] shrink-0"
                                data-active={isCurrent ? 'true' : 'false'}
                              >
                                <img
                                  src={album.cover_url || defaultCover}
                                  alt={album.title}
                                  className="relative z-10 w-[72px] h-[72px] rounded-xl object-cover border border-[rgba(14,13,12,0.14)]"
                                />
                              </div>
                              <div className="min-w-0 flex-1 space-y-1">
                                <span className="lion-mono text-[10px] tracking-[0.14em] text-[#b8290e] uppercase">
                                  {album.release_date || 'OFICIAL'}
                                </span>
                                <h4
                                  className="text-xl sm:text-2xl font-extrabold uppercase tracking-tight leading-tight text-[#0e0d0c] line-clamp-2"
                                  style={{ fontFamily: 'var(--lion-f-arena)' }}
                                >
                                  {album.title}
                                </h4>
                                <p className="text-xs text-[#554f48]">
                                  {album.tracks.length}{' '}
                                  {album.tracks.length === 1 ? 'pista' : 'pistas'}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  onChangeSource('native');
                                  if (album.tracks.length > 0) {
                                    player.playTrack(album, 0);
                                  } else {
                                    player.selectAlbum(album, false);
                                  }
                                }}
                                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                                  isCurrent && player.isPlaying
                                    ? 'bg-[#d92638] text-white'
                                    : 'bg-[#0e0d0c] hover:bg-[#d92638] text-[#faf6ef]'
                                }`}
                              >
                                {isCurrent && player.isPlaying ? (
                                  <Pause size={12} fill="currentColor" />
                                ) : (
                                  <Play size={12} fill="currentColor" />
                                )}
                                <span>
                                  {isCurrent && player.isPlaying ? 'Sonando' : 'Reproducir LP'}
                                </span>
                              </button>

                              {albumSpotify && (
                                <button
                                  type="button"
                                  onClick={() => openSpotifyTarget(albumSpotify)}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#1DB954]/15 hover:bg-[#1DB954] text-[#14833b] hover:text-[#070606] text-xs font-semibold transition-colors cursor-pointer"
                                >
                                  <SpotifyGlyph className="w-3.5 h-3.5" />
                                  <span>Spotify</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {/* TAB: FAVORITES */}
                {activeTab === 'favorites' && (
                  <div className="space-y-3">
                    {favoriteItems.length === 0 ? (
                      <div className="py-16 text-center space-y-2.5">
                        <Heart
                          size={30}
                          strokeWidth={ICON_STROKE}
                          className="mx-auto text-[#b8290e]/50"
                        />
                        <div className="lion-arena-section text-2xl text-[#0e0d0c]">
                          SIN FAVORITAS AÚN
                        </div>
                        <p className="text-xs text-[#554f48] max-w-sm mx-auto">
                          Pulsa el corazón junto a cualquier canción para guardar tu lista personal en este dispositivo.
                        </p>
                      </div>
                    ) : (
                      favoriteItems.map(renderTrackRow)
                    )}
                  </div>
                )}

                {/* TAB: SPOTIFY EMBED STAGE */}
                {activeTab === 'spotify' && (
                  <SpotifyEmbedStage
                    options={spotifyOptions}
                    selectedKey={selectedSpotifyKey}
                    onSelectKey={onSelectSpotifyKey}
                    bandName={profile.band_name}
                    isAuthenticated={isAuthenticated}
                    onSpotifyInteract={player.pause}
                    tone="paper"
                  />
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

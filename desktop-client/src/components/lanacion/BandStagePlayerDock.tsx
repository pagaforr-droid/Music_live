import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Heart,
  ListMusic,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Radio,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react';
import type { BandAlbum, BandProfile } from '../../types/bandContent';
import type { BandAudioPlayerState } from '../../hooks/useBandAudioPlayer';
import { formatSecondsToMMSS } from '../../services/bandContentService';
import { EqBars, ICON_STROKE, SPRING_UI } from './LionPrimitives';
import { clampUnitProgress } from './lanacionUtils';
import { SpotifyEmbedStage, SpotifyGlyph } from './SpotifyEmbedStage';
import type { ExpandedPlayerLaunchTarget } from './BandExpandedPlayerModal';
import type { SpotifyCatalogOption } from './spotifyUtils';

interface BandStagePlayerDockProps {
  visible: boolean;
  player: BandAudioPlayerState;
  profile: BandProfile;
  albums: BandAlbum[];
  spotifyOptions: SpotifyCatalogOption[];
  selectedSpotifyKey: string;
  onSelectSpotifyKey: (key: string) => void;
  activeSource: 'native' | 'spotify';
  onChangeSource: (source: 'native' | 'spotify') => void;
  isSpotifyDrawerOpen: boolean;
  onToggleSpotifyDrawer: (next?: boolean) => void;
  onOpenExpanded: (target?: ExpandedPlayerLaunchTarget) => void;
  defaultCover: string;
  isAuthenticated: boolean;
}

export const BandStagePlayerDock: React.FC<BandStagePlayerDockProps> = ({
  visible,
  player,
  profile,
  albums,
  spotifyOptions,
  selectedSpotifyKey,
  onSelectSpotifyKey,
  activeSource,
  onChangeSource,
  isSpotifyDrawerOpen,
  onToggleSpotifyDrawer,
  onOpenExpanded,
  defaultCover,
  isAuthenticated,
}) => {
  const reduceMotion = useReducedMotion();
  const [isMinimized, setIsMinimized] = useState(false);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const sourceDropdownRef = useRef<HTMLDivElement | null>(null);

  const activeAlbum = player.activeAlbum || albums[0] || null;
  const activeTrack = player.activeTrack || activeAlbum?.tracks[0] || null;
  const coverUrl = activeAlbum?.cover_url || defaultCover;
  const progressScale = clampUnitProgress(player.currentTime, player.duration);
  const isFav = player.isFavoriteTrack(activeTrack?.id);

  const currentSpotifyOption =
    spotifyOptions.find((opt) => opt.key === selectedSpotifyKey) ?? spotifyOptions[0] ?? null;

  useEffect(() => {
    if (!sourceMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (sourceDropdownRef.current && !sourceDropdownRef.current.contains(e.target as Node)) {
        setSourceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [sourceMenuOpen]);

  const handleDockPlay = () => {
    onChangeSource('native');
    if (player.activeTrack) {
      player.togglePlay();
    } else if (activeAlbum && activeAlbum.tracks.length > 0) {
      player.playTrack(activeAlbum, 0);
    } else {
      onOpenExpanded(spotifyOptions.length > 0 ? 'spotify' : 'albums');
    }
  };

  const handlePickSpotifyOption = (opt: SpotifyCatalogOption) => {
    player.pause();
    onSelectSpotifyKey(opt.key);
    onChangeSource('spotify');
    onToggleSpotifyDrawer(true);
    setSourceMenuOpen(false);
  };

  if (!visible) return null;

  if (isMinimized) {
    return (
      <motion.div
        initial={reduceMotion ? false : { y: 40, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={SPRING_UI}
        className="fixed bottom-4 right-4 z-40"
      >
        <button
          type="button"
          onClick={() => setIsMinimized(false)}
          className="lion-island-nav inline-flex items-center gap-2.5 px-4 py-2.5 rounded-full text-xs font-medium text-[#faf6ef] hover:border-[#f05a38]/60 transition-colors cursor-pointer shadow-2xl"
        >
          <EqBars active={player.isPlaying} className="text-[#f05a38]" />
          <span className="max-w-[160px] truncate">
            {activeTrack?.title || profile.band_name}
          </span>
          <ChevronUp size={14} strokeWidth={ICON_STROKE} className="text-[#f05a38]" />
        </button>
      </motion.div>
    );
  }

  return (
    <div className="fixed bottom-3 sm:bottom-4 inset-x-3 sm:inset-x-6 z-40 max-w-[1040px] mx-auto pointer-events-none">
      {/* EXPANDABLE SPOTIFY MINI-DRAWER ABOVE DOCK */}
      <AnimatePresence>
        {isSpotifyDrawerOpen && (
          <motion.div
            initial={reduceMotion ? false : { y: 14, opacity: 1 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 12, opacity: 0 }}
            transition={SPRING_UI}
            className="pointer-events-auto mb-3 ml-auto w-full max-w-[440px] rounded-3xl bg-[#110f12]/96 backdrop-blur-xl border border-[rgba(29,185,84,0.34)] p-4 shadow-[0_28px_70px_-12px_rgba(0,0,0,0.9)] space-y-3"
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.1]">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-full bg-[#1DB954]/20 text-[#1DB954] flex items-center justify-center">
                  <SpotifyGlyph className="w-3.5 h-3.5" />
                </span>
                <span className="lion-mono text-[10px] tracking-[0.16em] uppercase text-[#faf6ef]">
                  REPRODUCTOR SPOTIFY
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onToggleSpotifyDrawer(false);
                    onOpenExpanded('spotify');
                  }}
                  title="Expandir en vista completa"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-[10.5px] text-[#faf6ef] transition-colors cursor-pointer"
                >
                  <Maximize2 size={11} />
                  <span>Expandir</span>
                </button>
                <button
                  type="button"
                  onClick={() => onToggleSpotifyDrawer(false)}
                  aria-label="Cerrar panel de Spotify"
                  className="w-7 h-7 rounded-full text-[#b7b0a6] hover:text-white hover:bg-white/[0.08] flex items-center justify-center cursor-pointer"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            <SpotifyEmbedStage
              options={spotifyOptions}
              selectedKey={selectedSpotifyKey}
              onSelectKey={onSelectSpotifyKey}
              bandName={profile.band_name}
              isAuthenticated={isAuthenticated}
              compact
              onSpotifyInteract={player.pause}
              tone="dark"
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* PERSISTENT FLOATING MINI-PLAYER DOCK */}
      <motion.div
        initial={reduceMotion ? false : { y: 80, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={SPRING_UI}
        className="pointer-events-auto lion-island-nav relative rounded-2xl sm:rounded-full px-3 sm:px-5 py-2.5 shadow-[0_24px_60px_-14px_rgba(0,0,0,0.88)]"
      >
        {/* Top ultra-thin progress hairline */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-6 right-6 h-[2px] rounded-full bg-white/[0.08] overflow-hidden"
        >
          <div
            className="h-full bg-[#f05a38]"
            style={{
              transform: `scaleX(${progressScale})`,
              transformOrigin: 'left',
            }}
          />
        </div>

        <div className="flex items-center justify-between gap-3 sm:gap-4">
          {/* Left: Spinning Vinyl Art + Track Info (Click opens Full Player) */}
          <button
            type="button"
            onClick={() => onOpenExpanded('now')}
            className="flex items-center gap-3 min-w-0 flex-1 sm:flex-initial sm:max-w-[260px] text-left group cursor-pointer"
            title="Abrir reproductor completo"
          >
            <div className="relative w-11 h-11 rounded-full p-0.5 bg-[rgba(250,246,239,0.16)] shrink-0">
              <img
                src={coverUrl}
                alt={activeAlbum?.title || profile.band_name}
                className={`w-full h-full rounded-full object-cover ${
                  player.isPlaying ? 'lion-vinyl-rotor' : ''
                }`}
              />
              <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <span className="w-2.5 h-2.5 rounded-full bg-[#070606] border border-[#faf6ef]/70" />
              </span>
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs sm:text-sm font-semibold text-[#faf6ef] truncate group-hover:text-[#f05a38] transition-colors">
                  {activeTrack
                    ? activeTrack.title
                    : currentSpotifyOption?.label || profile.band_name}
                </span>
              </div>
              <div className="lion-mono text-[10px] text-[#b7b0a6] truncate">
                {activeSource === 'spotify'
                  ? 'SPOTIFY · EN ESCUCHA'
                  : activeAlbum?.title || profile.band_name}
              </div>
            </div>
          </button>

          {/* Center: Transport + Desktop Progress */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                onChangeSource('native');
                player.prevTrack();
              }}
              disabled={!activeTrack}
              aria-label="Anterior"
              className="hidden xs:inline-flex sm:inline-flex text-[#b7b0a6] hover:text-[#faf6ef] p-1.5 rounded-full transition-colors disabled:opacity-30 cursor-pointer"
            >
              <SkipBack size={14} strokeWidth={ICON_STROKE} />
            </button>

            <button
              type="button"
              onClick={handleDockPlay}
              aria-label={player.isPlaying ? 'Pausar' : 'Reproducir'}
              className="w-10 h-10 rounded-full bg-[#c43214] hover:bg-[#d93b1a] text-[#faf6ef] flex items-center justify-center shadow-[0_6px_18px_rgba(196,50,20,0.45)] transition-all active:scale-95 cursor-pointer"
            >
              {player.isBuffering ? (
                <Loader2 size={15} className="animate-spin" />
              ) : player.isPlaying ? (
                <Pause size={15} fill="currentColor" />
              ) : (
                <Play size={15} fill="currentColor" className="ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                onChangeSource('native');
                player.nextTrack();
              }}
              disabled={!activeTrack}
              aria-label="Siguiente"
              className="hidden xs:inline-flex sm:inline-flex text-[#b7b0a6] hover:text-[#faf6ef] p-1.5 rounded-full transition-colors disabled:opacity-30 cursor-pointer"
            >
              <SkipForward size={14} strokeWidth={ICON_STROKE} />
            </button>
          </div>

          {/* Desktop Mini Scrubber */}
          <div className="hidden lg:flex items-center gap-2.5 flex-1 max-w-[230px]">
            <span className="lion-mono text-[10px] text-[#969087] w-8 text-right">
              {formatSecondsToMMSS(player.currentTime)}
            </span>
            <div className="relative flex-1 flex items-center">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 h-1 rounded-full bg-[rgba(250,246,239,0.14)] overflow-hidden"
              >
                <div
                  className="h-full bg-[#f05a38]"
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
                className="lion-scrubber relative z-10 w-full !bg-transparent"
                aria-label="Progreso en mini reproductor"
              />
            </div>
            <span className="lion-mono text-[10px] text-[#969087] w-8">
              {player.duration > 0
                ? formatSecondsToMMSS(player.duration)
                : activeTrack?.duration || '0:00'}
            </span>
          </div>

          {/* Right: Source / Spotify Dropdown + Playlist + Expand + Minimize */}
          <div className="flex items-center gap-1.5 shrink-0">
            {/* Desplegable Fuente: Audio HD vs Spotify */}
            <div ref={sourceDropdownRef} className="relative">
              <button
                type="button"
                onClick={() => setSourceMenuOpen((v) => !v)}
                aria-expanded={sourceMenuOpen}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 sm:px-3 rounded-full border text-[11px] font-medium transition-colors cursor-pointer ${
                  isSpotifyDrawerOpen || activeSource === 'spotify'
                    ? 'bg-[#1DB954]/20 border-[#1DB954]/55 text-[#86efac]'
                    : 'bg-white/[0.06] border-white/[0.16] hover:border-[#1DB954]/60 text-[#faf6ef]'
                }`}
                title="Opciones desplegables de Audio / Spotify"
              >
                <SpotifyGlyph className="w-3.5 h-3.5 text-[#1DB954]" />
                <span className="hidden sm:inline">
                  {activeSource === 'spotify' ? 'Spotify' : 'Escuchar en'}
                </span>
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
                    initial={{ opacity: 1, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    transition={{ duration: 0.14 }}
                    className="absolute right-0 bottom-11 w-72 rounded-2xl bg-[#121014] text-[#faf6ef] border border-white/[0.18] shadow-[0_24px_60px_rgba(0,0,0,0.9)] overflow-hidden z-50"
                  >
                    <div className="px-3.5 py-2 lion-mono text-[9.5px] tracking-[0.15em] uppercase text-[#969087] border-b border-white/[0.08]">
                      Opciones de reproducción
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        onChangeSource('native');
                        onToggleSpotifyDrawer(false);
                        setSourceMenuOpen(false);
                      }}
                      className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-left text-xs transition-colors cursor-pointer ${
                        activeSource === 'native' && !isSpotifyDrawerOpen
                          ? 'bg-[#c43214]/25 text-white'
                          : 'hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Radio size={14} className="text-[#f05a38] shrink-0" />
                        <div className="min-w-0">
                          <div className="font-semibold">Audio Directo (Web HD)</div>
                          <div className="text-[10px] text-[#969087] truncate">
                            Sin cortes · Disco y ecualizador
                          </div>
                        </div>
                      </div>
                      {activeSource === 'native' && !isSpotifyDrawerOpen && (
                        <Check size={13} className="text-[#f05a38] shrink-0" />
                      )}
                    </button>

                    <div className="px-3.5 py-1.5 lion-mono text-[9px] tracking-[0.15em] uppercase text-[#1DB954] bg-[#1DB954]/8 border-y border-white/[0.06]">
                      Reproducir desde Spotify
                    </div>

                    {spotifyOptions.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSourceMenuOpen(false);
                          onOpenExpanded('spotify');
                        }}
                        className="w-full px-3.5 py-2.5 flex items-center gap-2.5 text-left text-xs hover:bg-white/[0.06] cursor-pointer"
                      >
                        <SpotifyGlyph className="w-4 h-4 text-[#1DB954] shrink-0" />
                        <div>
                          <div className="font-semibold">Abrir panel Spotify</div>
                          <div className="text-[10px] text-[#969087]">
                            Buscar o vincular en CMS
                          </div>
                        </div>
                      </button>
                    ) : (
                      <div className="max-h-52 overflow-y-auto divide-y divide-white/[0.05]">
                        {spotifyOptions.map((opt) => {
                          const activeItem =
                            isSpotifyDrawerOpen && currentSpotifyOption?.key === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => handlePickSpotifyOption(opt)}
                              className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-left text-xs transition-colors cursor-pointer ${
                                activeItem ? 'bg-[#1DB954]/18 text-white' : 'hover:bg-white/[0.06]'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <SpotifyGlyph className="w-3.5 h-3.5 text-[#1DB954] shrink-0" />
                                <div className="min-w-0">
                                  <div className="font-semibold truncate">{opt.label}</div>
                                  <div className="text-[10px] text-[#969087] truncate">
                                    {opt.subtitle}
                                  </div>
                                </div>
                              </div>
                              {activeItem && <Check size={13} className="text-[#1DB954] shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <button
              type="button"
              onClick={() => activeTrack && player.toggleFavoriteTrack(activeTrack.id)}
              disabled={!activeTrack}
              aria-label="Favorita"
              className={`hidden md:flex w-8 h-8 rounded-full items-center justify-center transition-colors cursor-pointer disabled:opacity-30 ${
                isFav
                  ? 'text-[#f05a38] bg-[#f05a38]/15'
                  : 'text-[#b7b0a6] hover:text-[#f05a38] hover:bg-white/[0.06]'
              }`}
            >
              <Heart size={14} strokeWidth={ICON_STROKE} fill={isFav ? 'currentColor' : 'none'} />
            </button>

            <button
              type="button"
              onClick={() => onOpenExpanded('tracks')}
              aria-label="Abrir playlist"
              title="Mi Playlist"
              className="hidden sm:flex w-8 h-8 rounded-full text-[#b7b0a6] hover:text-[#faf6ef] hover:bg-white/[0.08] items-center justify-center transition-colors cursor-pointer"
            >
              <ListMusic size={14} strokeWidth={ICON_STROKE} />
            </button>

            <button
              type="button"
              onClick={() => onOpenExpanded('now')}
              aria-label="Expandir reproductor"
              title="Expandir reproductor completo"
              className="w-8 h-8 rounded-full bg-white/[0.08] hover:bg-[#c43214] text-[#faf6ef] flex items-center justify-center transition-colors cursor-pointer"
            >
              <ChevronUp size={15} strokeWidth={ICON_STROKE} />
            </button>

            <button
              type="button"
              onClick={() => {
                onToggleSpotifyDrawer(false);
                setIsMinimized(true);
              }}
              aria-label="Minimizar barra"
              title="Minimizar barra"
              className="w-7 h-7 rounded-full text-[#969087] hover:text-[#faf6ef] flex items-center justify-center transition-colors cursor-pointer"
            >
              <Minimize2 size={13} strokeWidth={ICON_STROKE} />
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};

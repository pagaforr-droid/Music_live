import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, Disc3, ExternalLink, ListMusic, Music2, Sparkles } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { ICON_STROKE } from './LionPrimitives';
import type { SpotifyCatalogOption } from './spotifyUtils';

export const SpotifyGlyph: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm4.586 14.424a.622.622 0 01-.857.207c-2.348-1.435-5.304-1.76-8.785-.964a.623.623 0 01-.277-1.215c3.809-.87 7.077-.496 9.712 1.115a.623.623 0 01.207.857zm1.224-2.722a.78.78 0 01-1.072.257c-2.687-1.652-6.785-2.131-9.965-1.166a.78.78 0 01-.973-.519.781.781 0 01.52-.972c3.632-1.102 8.147-.568 11.233 1.328a.78.78 0 01.257 1.072zm.105-2.835c-3.223-1.914-8.54-2.09-11.618-1.156a.935.935 0 11-.543-1.79c3.533-1.072 9.404-.865 13.115 1.338a.935.935 0 01-.954 1.608z" />
  </svg>
);

interface SpotifyEmbedStageProps {
  options: SpotifyCatalogOption[];
  selectedKey: string;
  onSelectKey: (key: string) => void;
  bandName: string;
  isAuthenticated?: boolean;
  compact?: boolean;
  onSpotifyInteract?: () => void;
  tone?: 'dark' | 'paper';
}

export const SpotifyEmbedStage: React.FC<SpotifyEmbedStageProps> = ({
  options,
  selectedKey,
  onSelectKey,
  bandName,
  isAuthenticated = false,
  compact = false,
  onSpotifyInteract,
  tone = 'paper',
}) => {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const pointerOverFrameRef = useRef(false);

  const selected =
    options.find((opt) => opt.key === selectedKey) ?? options[0] ?? null;

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [dropdownOpen]);

  // Auto-pause native HTML5 audio when user clicks inside the Spotify embed iframe
  useEffect(() => {
    if (!onSpotifyInteract) return;
    const handleWindowBlur = () => {
      if (pointerOverFrameRef.current) {
        onSpotifyInteract();
      }
    };
    window.addEventListener('blur', handleWindowBlur);
    return () => window.removeEventListener('blur', handleWindowBlur);
  }, [onSpotifyInteract]);

  const isPaper = tone === 'paper';

  if (!selected) {
    const searchUrl = `https://open.spotify.com/search/${encodeURIComponent(bandName)}`;
    return (
      <div
        className={`rounded-2xl p-6 text-center space-y-4 border ${
          isPaper
            ? 'bg-[#f4eee3] border-[rgba(14,13,12,0.12)] text-[#0e0d0c]'
            : 'bg-[#121113] border-[rgba(250,246,239,0.12)] text-[#faf6ef]'
        }`}
      >
        <div className="w-12 h-12 rounded-full mx-auto flex items-center justify-center bg-[#1DB954]/15 text-[#1DB954]">
          <SpotifyGlyph className="w-6 h-6" />
        </div>
        <div className="space-y-1.5 max-w-md mx-auto">
          <h4 className="lion-arena-section text-2xl">
            SPOTIFY AÚN NO VINCULADO
          </h4>
          <p className={`text-xs leading-relaxed ${isPaper ? 'text-[#554f48]' : 'text-[#b7b0a6]'}`}>
            Pega el enlace de Spotify del artista, álbum o canción desde el CMS para reproducirlo directamente aquí.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <a
            href={searchUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#1DB954] hover:bg-[#1ed760] text-[#070606] text-xs font-semibold transition-colors"
          >
            <SpotifyGlyph className="w-3.5 h-3.5" />
            <span>Buscar en Spotify</span>
            <ArrowUpRight size={13} strokeWidth={ICON_STROKE} />
          </a>
          {isAuthenticated && (
            <Link
              to="/nacion-cms"
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full border text-xs font-medium transition-colors ${
                isPaper
                  ? 'border-[rgba(14,13,12,0.2)] hover:border-[#0e0d0c] text-[#0e0d0c]'
                  : 'border-[rgba(250,246,239,0.2)] hover:border-[#faf6ef] text-[#faf6ef]'
              }`}
            >
              <span>Configurar en CMS</span>
            </Link>
          )}
        </div>
      </div>
    );
  }

  const embedHeight = compact
    ? selected.resource.type === 'track'
      ? 152
      : 232
    : selected.resource.type === 'track'
      ? 152
      : 360;

  return (
    <div className="space-y-3.5">
      {/* Selector desplegable de fuente Spotify */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div ref={dropdownRef} className="relative flex-1 min-w-[210px]">
          <button
            type="button"
            onClick={() => setDropdownOpen((v) => !v)}
            aria-expanded={dropdownOpen}
            className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
              isPaper
                ? 'bg-[#ffffff] border-[rgba(14,13,12,0.16)] hover:border-[#1DB954] text-[#0e0d0c]'
                : 'bg-[#141316] border-[rgba(250,246,239,0.16)] hover:border-[#1DB954] text-[#faf6ef]'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-[#1DB954]/15 text-[#1DB954] flex items-center justify-center shrink-0">
                <SpotifyGlyph className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="text-xs font-semibold truncate">{selected.label}</div>
                <div
                  className={`text-[10.5px] truncate ${
                    isPaper ? 'text-[#554f48]' : 'text-[#969087]'
                  }`}
                >
                  {selected.subtitle}
                </div>
              </div>
            </div>
            <ChevronDown
              size={15}
              strokeWidth={ICON_STROKE}
              className={`shrink-0 transition-transform duration-200 ${
                dropdownOpen ? 'rotate-180 text-[#1DB954]' : ''
              }`}
            />
          </button>

          <AnimatePresence>
            {dropdownOpen && (
              <motion.div
                initial={{ opacity: 1, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14 }}
                className={`absolute left-0 right-0 mt-1.5 z-30 rounded-xl border shadow-2xl overflow-hidden max-h-64 overflow-y-auto ${
                  isPaper
                    ? 'bg-[#ffffff] border-[rgba(14,13,12,0.14)] text-[#0e0d0c]'
                    : 'bg-[#141316] border-[rgba(250,246,239,0.18)] text-[#faf6ef]'
                }`}
              >
                <div
                  className={`px-3 py-1.5 lion-mono text-[9.5px] tracking-[0.14em] uppercase border-b ${
                    isPaper
                      ? 'bg-[#f4eee3] text-[#554f48] border-[rgba(14,13,12,0.08)]'
                      : 'bg-[#0c0b0d] text-[#969087] border-[rgba(250,246,239,0.08)]'
                  }`}
                >
                  Catálogo en Spotify ({options.length})
                </div>
                {options.map((opt) => {
                  const isActive = opt.key === selected.key;
                  const icon =
                    opt.resource.type === 'track' ? (
                      <Music2 size={13} />
                    ) : opt.resource.type === 'album' ? (
                      <Disc3 size={13} />
                    ) : opt.resource.type === 'playlist' ? (
                      <ListMusic size={13} />
                    ) : (
                      <Sparkles size={13} />
                    );
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        onSelectKey(opt.key);
                        setDropdownOpen(false);
                      }}
                      className={`w-full px-3 py-2.5 flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
                        isActive
                          ? isPaper
                            ? 'bg-[#1DB954]/12 text-[#0e0d0c]'
                            : 'bg-[#1DB954]/18 text-[#faf6ef]'
                          : isPaper
                            ? 'hover:bg-[#f6f1e7]'
                            : 'hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-[#1DB954] shrink-0">{icon}</span>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">{opt.label}</div>
                          <div
                            className={`text-[10px] truncate ${
                              isPaper ? 'text-[#554f48]' : 'text-[#969087]'
                            }`}
                          >
                            {opt.subtitle}
                          </div>
                        </div>
                      </div>
                      {isActive && <Check size={14} className="text-[#1DB954] shrink-0" />}
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <a
          href={selected.resource.webUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#1DB954] hover:bg-[#1ed760] text-[#070606] text-xs font-semibold transition-colors shrink-0"
        >
          <ExternalLink size={13} strokeWidth={ICON_STROKE} />
          <span>App Spotify</span>
        </a>
      </div>

      {/* Marco del reproductor oficial embebido de Spotify */}
      <div
        onMouseEnter={() => {
          pointerOverFrameRef.current = true;
        }}
        onMouseLeave={() => {
          pointerOverFrameRef.current = false;
        }}
        onClick={() => onSpotifyInteract?.()}
        className="relative rounded-2xl overflow-hidden bg-[#121212] border border-[rgba(29,185,84,0.28)] shadow-[0_18px_40px_-20px_rgba(0,0,0,0.65)]"
      >
        <iframe
          key={selected.resource.embedUrl}
          title={`Reproductor Spotify: ${selected.label}`}
          src={selected.resource.embedUrl}
          width="100%"
          height={embedHeight}
          allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
          className="block w-full border-0"
        />
      </div>

      <p
        className={`text-[11px] leading-relaxed ${
          isPaper ? 'text-[#554f48]' : 'text-[#969087]'
        }`}
      >
        Inicia sesión en Spotify en tu navegador para escuchar canciones completas aquí mismo, o alterna arriba a{' '}
        <strong className={isPaper ? 'text-[#0e0d0c]' : 'text-[#faf6ef]'}>Audio Directo HD</strong> para reproducción continua sin límites.
      </p>
    </div>
  );
};

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AnimatePresence,
  motion,
  useReducedMotion,
  useScroll,
  useTransform,
} from 'framer-motion';
import {
  ArrowUp,
  ArrowUpRight,
  Calendar,
  Camera,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Film,
  Loader2,
  Mail,
  Pause,
  Play,
  Settings2,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  DEFAULT_ALBUM_COVER,
  DEFAULT_BAND_PROFILE,
  DEFAULT_HERO_IMAGE,
  formatSecondsToMMSS,
  getAutoVideoThumbnail,
  getEmbedVideoUrl,
  loadBandHubData,
} from '../services/bandContentService';
import { useBandAudioPlayer } from '../hooks/useBandAudioPlayer';
import type { BandAlbum, BandEvent, BandPhoto, BandProfile, BandVideo } from '../types/bandContent';
import {
  AcousticDeckCanvas,
  DiscographySkeleton,
  DoubleBezel,
  EASE_OUT_FLUID,
  EqBars,
  ICON_STROKE,
  LionCrestMark,
  LionPillButton,
  LionPillLink,
  RevealOnScroll,
  ShowCountdownTelemetry,
  SPRING_UI,
} from '../components/lanacion/LionPrimitives';
import '../styles/laNacionDelLeon.css';

const NAV_ITEMS = [
  { id: 'musica', href: '#musica', label: 'Música' },
  { id: 'videos', href: '#videos', label: 'Videos' },
  { id: 'fotos', href: '#fotos', label: 'Fotos' },
  { id: 'gira', href: '#gira', label: 'Gira' },
  { id: 'banda', href: '#banda', label: 'La Banda' },
  { id: 'contacto', href: '#contacto', label: 'Contacto' },
] as const;

function parseDateParts(iso: string): { day: string; month: string; year: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { day: '--', month: '---', year: '2026', time: '' };
  }
  const months = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
  return {
    day: String(d.getDate()).padStart(2, '0'),
    month: months[d.getMonth()] || '---',
    year: String(d.getFullYear()),
    time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}h`,
  };
}

function splitHeroTitle(title: string): [string, string] {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['La Nación', 'del León'];
  if (words.length === 1) return [words[0], ''];
  if (words.length === 2) return [words[0], words[1]];
  const splitAt = Math.ceil(words.length / 2);
  return [words.slice(0, splitAt).join(' '), words.slice(splitAt).join(' ')];
}

function getPhotoMosaicClass(idx: number, total: number): string {
  if (total === 1) return 'md:col-span-12 aspect-[16/9]';
  if (total % 2 === 1 && idx === total - 1) {
    return 'md:col-span-12 aspect-[16/10] md:aspect-[21/9]';
  }
  const pairIndex = Math.floor(idx / 2);
  const isFirstInPair = idx % 2 === 0;
  if (pairIndex % 2 === 0) {
    return isFirstInPair
      ? 'md:col-span-7 aspect-[4/3] md:aspect-[16/11]'
      : 'md:col-span-5 aspect-[4/3] md:aspect-[16/15]';
  }
  return isFirstInPair
    ? 'md:col-span-5 aspect-[4/3] md:aspect-[16/15]'
    : 'md:col-span-7 aspect-[4/3] md:aspect-[16/11]';
}

export default function LaNacionDelLeon() {
  const { session } = useAuth();
  const reduceMotion = useReducedMotion();

  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<BandProfile>(DEFAULT_BAND_PROFILE);
  const [albums, setAlbums] = useState<BandAlbum[]>([]);
  const [videos, setVideos] = useState<BandVideo[]>([]);
  const [photos, setPhotos] = useState<BandPhoto[]>([]);
  const [events, setEvents] = useState<BandEvent[]>([]);

  // Interactive UI states
  const [isScrolled, setIsScrolled] = useState(false);
  const [activeSection, setActiveSection] = useState<string>('');
  const [showFloatingPlayer, setShowFloatingPlayer] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedVideoModal, setSelectedVideoModal] = useState<BandVideo | null>(null);
  const [photoFilter, setPhotoFilter] = useState<string>('TODAS');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterError, setNewsletterError] = useState('');
  const [newsletterDone, setNewsletterDone] = useState(false);

  const heroRef = useRef<HTMLElement | null>(null);
  const topSentinelRef = useRef<HTMLDivElement | null>(null);

  // GPU-only Hero background parallax via Framer Motion useScroll
  const { scrollYProgress: heroScrollProgress } = useScroll({
    target: heroRef,
    offset: ['start start', 'end start'],
  });
  const heroBgY = useTransform(heroScrollProgress, [0, 1], reduceMotion ? ['0%', '0%'] : ['0%', '14%']);
  const heroBgScale = useTransform(heroScrollProgress, [0, 1], reduceMotion ? [1, 1] : [1.01, 1.07]);

  // Document title for public visitors
  useEffect(() => {
    const prevTitle = document.title;
    document.title = `${profile.band_name || 'La Nación del León'} · Sitio Oficial`;
    return () => {
      document.title = prevTitle;
    };
  }, [profile.band_name]);

  // Load real band content from Supabase
  useEffect(() => {
    let active = true;
    loadBandHubData()
      .then((data) => {
        if (!active) return;
        setProfile(data.profile);
        setAlbums(data.albums);
        setVideos(data.videos);
        setPhotos(data.photos);
        setEvents(data.events);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Lock body scroll while fullscreen overlay, modal, or lightbox is open
  useEffect(() => {
    if (!mobileMenuOpen && !selectedVideoModal && lightboxIndex === null) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [mobileMenuOpen, selectedVideoModal, lightboxIndex]);

  // Observe top sentinel for Fluid Island nav elevation (zero scroll listeners)
  useEffect(() => {
    const sentinel = topSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        setIsScrolled(!entry.isIntersecting);
      },
      { threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  // Observe Hero exit for floating mini-player dock (zero scroll listeners)
  useEffect(() => {
    const hero = heroRef.current;
    if (!hero || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        setShowFloatingPlayer(!entry.isIntersecting);
      },
      { threshold: 0.08 }
    );
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

  // Active section spy for Fluid Island nav indicator
  useEffect(() => {
    const elements = NAV_ITEMS.map((item) => document.getElementById(item.id)).filter(
      (el): el is HTMLElement => Boolean(el)
    );
    if (elements.length === 0 || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target?.id) {
          setActiveSection(visible[0].target.id);
        }
      },
      { rootMargin: '-28% 0px -52% 0px', threshold: [0.05, 0.25, 0.5] }
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [loading]);

  // Resolve featured album
  const featuredAlbum = useMemo<BandAlbum | null>(() => {
    if (albums.length === 0) return null;
    if (profile.featured_album_id) {
      const found = albums.find((a) => a.id === profile.featured_album_id);
      if (found) return found;
    }
    return albums[0];
  }, [albums, profile.featured_album_id]);

  const player = useBandAudioPlayer(featuredAlbum);

  // Next upcoming show
  const nextShow = useMemo<BandEvent | null>(() => {
    if (events.length === 0) return null;
    const now = Date.now();
    const upcoming = events.find((ev) => new Date(ev.event_date).getTime() > now);
    return upcoming || events[0];
  }, [events]);

  // Filtered photo gallery
  const photoCategories = useMemo(() => {
    const cats = Array.from(new Set(photos.map((p) => (p.category || 'En Vivo').toUpperCase())));
    return ['TODAS', ...cats];
  }, [photos]);

  const filteredPhotos = useMemo(() => {
    if (photoFilter === 'TODAS') return photos;
    return photos.filter((p) => (p.category || 'En Vivo').toUpperCase() === photoFilter);
  }, [photos, photoFilter]);

  // Keyboard navigation for modals & lightbox
  useEffect(() => {
    if (lightboxIndex === null && !selectedVideoModal && !mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIndex(null);
        setSelectedVideoModal(null);
        setMobileMenuOpen(false);
      } else if (lightboxIndex !== null && filteredPhotos.length > 0) {
        if (e.key === 'ArrowRight') {
          setLightboxIndex((prev) => (prev === null ? 0 : (prev + 1) % filteredPhotos.length));
        } else if (e.key === 'ArrowLeft') {
          setLightboxIndex((prev) =>
            prev === null ? 0 : (prev - 1 + filteredPhotos.length) % filteredPhotos.length
          );
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIndex, selectedVideoModal, mobileMenuOpen, filteredPhotos.length]);

  const openVideoModal = (video: BandVideo) => {
    player.pause();
    setSelectedVideoModal(video);
  };

  const featuredVideo = useMemo<BandVideo | null>(() => {
    if (videos.length === 0) return null;
    return videos.find((v) => v.is_featured) || videos[0];
  }, [videos]);

  const secondaryVideos = useMemo(() => {
    if (!featuredVideo) return [];
    return videos.filter((v) => v.id !== featuredVideo.id);
  }, [videos, featuredVideo]);

  const topSecondaryVideos = secondaryVideos.slice(0, 2);
  const overflowVideos = secondaryVideos.slice(2);

  const socialLinks = useMemo(
    () =>
      [
        { label: 'Spotify', url: profile.spotify_url },
        { label: 'Apple Music', url: profile.apple_music_url },
        { label: 'YouTube', url: profile.youtube_url },
        { label: 'Instagram', url: profile.instagram_url },
        { label: 'TikTok', url: profile.tiktok_url },
      ].filter((item) => Boolean(item.url)),
    [
      profile.spotify_url,
      profile.apple_music_url,
      profile.youtube_url,
      profile.instagram_url,
      profile.tiktok_url,
    ]
  );

  const tickerItems = useMemo(() => {
    if (events.length > 0) {
      return events.map((ev) => {
        const dp = parseDateParts(ev.event_date);
        return `${dp.day} ${dp.month} · ${ev.city.toUpperCase()} — ${ev.venue.toUpperCase()}`;
      });
    }
    return [
      `${profile.band_name.toUpperCase()} · EN VIVO`,
      'CATÁLOGO DE ESTUDIO EN DIRECTO',
      'SESIONES & ARCHIVO AUDIOVISUAL',
      `BOOKING · ${profile.booking_email.toUpperCase()}`,
    ];
  }, [events, profile.band_name, profile.booking_email]);

  const heroImage = profile.hero_image_url || DEFAULT_HERO_IMAGE;
  const activeCover = player.activeAlbum?.cover_url || featuredAlbum?.cover_url || DEFAULT_ALBUM_COVER;
  const progressPct = player.duration > 0 ? Math.min(100, (player.currentTime / player.duration) * 100) : 0;
  const [heroLine1, heroLine2] = splitHeroTitle(profile.hero_title);
  const bookingMailHref = `mailto:${profile.booking_email}?subject=${encodeURIComponent(
    `Contratación · ${profile.band_name}`
  )}`;

  const handleHeroPlayAction = () => {
    if (player.activeTrack) {
      player.togglePlay();
    } else if (featuredAlbum && featuredAlbum.tracks.length > 0) {
      player.playTrack(featuredAlbum, 0);
    } else {
      document.getElementById('musica')?.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleNewsletterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newsletterEmail.trim();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setNewsletterError('Ingresa un correo electrónico válido.');
      setNewsletterDone(false);
      return;
    }
    setNewsletterError('');
    setNewsletterDone(true);
    setNewsletterEmail('');
  };

  return (
    <div id="top" className="lion-root relative w-full overflow-x-clip">
      {/* Top scroll sentinel observed by IntersectionObserver */}
      <div
        ref={topSentinelRef}
        aria-hidden="true"
        className="absolute top-0 left-0 w-px h-8 pointer-events-none"
      />

      {/* Fixed 35mm analog film grain overlay */}
      <div className="lion-grain-fixed" aria-hidden="true" />

      {/* Accessible skip link */}
      <a
        href="#musica"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[90] focus:px-4 focus:py-2 focus:rounded-full focus:bg-[#c42b16] focus:text-[#faf6ef] focus:text-xs focus:font-medium"
      >
        Ir al contenido principal
      </a>

      {/* =====================================================================
          FLUID ISLAND NAVIGATION (Detached Floating Glass Pill)
         ===================================================================== */}
      <header className="fixed top-3.5 inset-x-4 z-[75] pointer-events-none">
        <div
          data-scrolled={isScrolled ? 'true' : 'false'}
          className="lion-island-nav pointer-events-auto max-w-[1280px] mx-auto rounded-full h-[60px] px-3.5 sm:px-5 flex items-center justify-between gap-4"
        >
          {/* Brand Crest & Lockup */}
          <a
            href="#top"
            onClick={() => setMobileMenuOpen(false)}
            className="flex items-center gap-2.5 shrink-0 group pl-1"
          >
            <LionCrestMark className="w-8 h-8 transition-transform duration-300 group-hover:scale-105" />
            <span className="lion-title text-[1.05rem] sm:text-[1.15rem] font-semibold tracking-[-0.025em] whitespace-nowrap">
              {profile.band_name}
            </span>
          </a>

          {/* Center Nav with Shared Spring Capsule */}
          <nav
            className="hidden lg:flex items-center gap-0.5 rounded-full bg-[rgba(250,246,239,0.03)] border border-[rgba(250,246,239,0.07)] p-1"
            aria-label="Navegación principal"
          >
            {NAV_ITEMS.map((item) => {
              const isActive = activeSection === item.id;
              return (
                <a
                  key={item.href}
                  href={item.href}
                  className={`relative px-3.5 py-1.5 rounded-full text-[12.5px] font-medium whitespace-nowrap transition-colors duration-200 ${
                    isActive ? 'text-[#faf6ef]' : 'text-[#b3ada3] hover:text-[#faf6ef]'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="lion-nav-pill"
                      transition={SPRING_UI}
                      className="absolute inset-0 rounded-full bg-[rgba(250,246,239,0.11)] border border-[rgba(250,246,239,0.14)]"
                    />
                  )}
                  <span className="relative z-10">{item.label}</span>
                </a>
              );
            })}
          </nav>

          {/* Right Controls: Live Audio Pill + CMS + Morphing Mobile Trigger */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleHeroPlayAction}
              className={`hidden sm:inline-flex items-center gap-2 h-9 px-3.5 rounded-full border text-[12px] font-medium whitespace-nowrap transition-all duration-200 cursor-pointer active:scale-[0.98] ${
                player.isPlaying
                  ? 'bg-[#c42b16] border-[rgba(250,246,239,0.2)] text-[#faf6ef]'
                  : 'bg-[rgba(250,246,239,0.06)] border-[rgba(250,246,239,0.12)] text-[#faf6ef] hover:bg-[rgba(250,246,239,0.12)]'
              }`}
              title={player.activeTrack ? `Reproducir ${player.activeTrack.title}` : 'Ir a discografía'}
            >
              <EqBars active={player.isPlaying} />
              <span>{player.isPlaying ? 'Sonando' : 'Escuchar'}</span>
              {player.activeTrack && (
                <span className="lion-mono text-[10px] opacity-80">
                  {String(player.activeTrackIndex + 1).padStart(2, '0')}
                </span>
              )}
            </button>

            <Link
              to={session ? '/nacion-cms' : '/login'}
              className="hidden md:inline-flex items-center gap-1.5 h-9 px-3 rounded-full border border-[rgba(250,246,239,0.11)] hover:border-[rgba(250,246,239,0.28)] text-[#b3ada3] hover:text-[#faf6ef] text-[12px] font-medium whitespace-nowrap transition-colors"
              title="Administrar música, videos y fotos"
            >
              <Settings2 size={13} strokeWidth={ICON_STROKE} />
              <span>CMS</span>
            </Link>

            {/* Morphing 2-Line Hamburger -> X */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-label={mobileMenuOpen ? 'Cerrar menú' : 'Abrir menú'}
              className="lg:hidden relative w-10 h-10 rounded-full border border-[rgba(250,246,239,0.16)] bg-[rgba(250,246,239,0.05)] hover:border-[rgba(250,246,239,0.34)] transition-colors cursor-pointer shrink-0"
            >
              <span
                className="lion-burger-line"
                style={{
                  transform: mobileMenuOpen
                    ? 'translate(-50%, -50%) rotate(45deg)'
                    : 'translate(-50%, calc(-50% - 4px))',
                }}
              />
              <span
                className="lion-burger-line"
                style={{
                  transform: mobileMenuOpen
                    ? 'translate(-50%, -50%) rotate(-45deg)'
                    : 'translate(-50%, calc(-50% + 4px))',
                }}
              />
            </button>
          </div>
        </div>
      </header>

      {/* Fullscreen Frosted Menu Overlay (Staggered Mask Reveal) */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.28, ease: EASE_OUT_FLUID }}
            className="lion-glass-overlay fixed inset-0 z-[65] flex flex-col justify-between px-6 pt-28 pb-10"
          >
            <nav className="flex flex-col gap-1 my-auto" aria-label="Menú móvil">
              {NAV_ITEMS.map((item, idx) => (
                <div key={item.href} className="overflow-hidden border-b border-[rgba(250,246,239,0.08)]">
                  <motion.a
                    href={item.href}
                    initial={reduceMotion ? false : { y: '100%', opacity: 0 }}
                    animate={{ y: '0%', opacity: 1 }}
                    exit={{ y: '60%', opacity: 0 }}
                    transition={{
                      duration: 0.45,
                      delay: idx * 0.05,
                      ease: EASE_OUT_FLUID,
                    }}
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-baseline justify-between py-3.5 group"
                  >
                    <span className="lion-display-section text-[clamp(2rem,9vw,3.4rem)] group-hover:text-[#f05a38] transition-colors">
                      {item.label}
                    </span>
                    <span className="lion-mono text-xs text-[#969087]">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                  </motion.a>
                </div>
              ))}
            </nav>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-6 border-t border-[rgba(250,246,239,0.1)]">
              <Link
                to={session ? '/nacion-cms' : '/login'}
                onClick={() => setMobileMenuOpen(false)}
                className="inline-flex items-center gap-2 text-sm font-medium text-[#f05a38]"
              >
                <Settings2 size={15} strokeWidth={ICON_STROKE} />
                <span>Abrir CMS</span>
              </Link>
              <span className="lion-mono text-xs text-[#969087]">
                © {new Date().getFullYear()} · {profile.band_name}
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <main>
        {/* =====================================================================
            SECTION 1 · HERO (Monumental Type + Bottom Studio Console Dock)
           ===================================================================== */}
        <section
          ref={heroRef}
          className="relative min-h-[100dvh] flex flex-col justify-between pt-24 overflow-hidden bg-[#070709]"
        >
          {/* Parallax Stage Background */}
          <div className="absolute inset-0 z-0 overflow-hidden">
            <motion.div
              style={{ y: heroBgY, scale: heroBgScale }}
              className="w-full h-full will-change-transform"
            >
              {profile.hero_video_url ? (
                <video
                  src={profile.hero_video_url}
                  poster={heroImage}
                  autoPlay
                  loop
                  muted
                  playsInline
                  className="w-full h-full object-cover object-center opacity-75"
                />
              ) : (
                <img
                  src={heroImage}
                  alt={`Escenario en vivo de ${profile.band_name}`}
                  className="w-full h-full object-cover object-[74%_24%] sm:object-[68%_24%]"
                />
              )}
            </motion.div>

            {/* Calibrated dark studio vignette + single vermilion ambient key */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'linear-gradient(180deg, rgba(7,7,9,0.72) 0%, rgba(7,7,9,0.22) 34%, rgba(7,7,9,0.8) 76%, #070709 100%), linear-gradient(90deg, rgba(7,7,9,0.95) 0%, rgba(7,7,9,0.72) 44%, rgba(7,7,9,0.16) 78%), radial-gradient(48% 58% at 92% 38%, rgba(196,43,22,0.2) 0%, transparent 72%)',
              }}
            />
          </div>

          {/* Hero Core Content (Strictly 4 Editorial Elements) */}
          <div className="relative z-10 max-w-[1280px] mx-auto w-full px-4 sm:px-8 pt-6 pb-8 lg:pt-10 lg:pb-10 my-auto">
            <div className="max-w-3xl space-y-6">
              {/* 1. Eyebrow #1 of 2 */}
              <motion.div
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: EASE_OUT_FLUID }}
              >
                <span className="lion-eyebrow-pill">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#f05a38] animate-pulse" />
                  <span>{profile.hero_eyebrow}</span>
                </span>
              </motion.div>

              {/* 2. Monumental Display Title (max 2 lines) */}
              <h1 className="lion-display-hero">
                <span className="block overflow-hidden pb-1">
                  <motion.span
                    className="block"
                    initial={reduceMotion ? false : { y: '100%' }}
                    animate={{ y: '0%' }}
                    transition={{ duration: 0.72, delay: 0.06, ease: EASE_OUT_FLUID }}
                  >
                    {heroLine1}
                  </motion.span>
                </span>
                {heroLine2 && (
                  <span className="block overflow-hidden pb-1">
                    <motion.span
                      className="block lion-stroke-word"
                      initial={reduceMotion ? false : { y: '100%' }}
                      animate={{ y: '0%' }}
                      transition={{ duration: 0.76, delay: 0.14, ease: EASE_OUT_FLUID }}
                    >
                      {heroLine2}
                    </motion.span>
                  </span>
                )}
              </h1>

              {/* 3. Concise Subtext */}
              <motion.p
                initial={reduceMotion ? false : { opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.24, ease: EASE_OUT_FLUID }}
                className="lion-lead max-w-[46ch]"
              >
                {profile.hero_subtitle}
              </motion.p>

              {/* 4. Button-in-Button CTA Pair */}
              <motion.div
                initial={reduceMotion ? false : { opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.32, ease: EASE_OUT_FLUID }}
                className="flex flex-wrap items-center gap-3.5 pt-2"
              >
                <LionPillButton
                  variant="primary"
                  onClick={handleHeroPlayAction}
                  icon={
                    player.isBuffering ? (
                      <Loader2 size={14} strokeWidth={ICON_STROKE} className="animate-spin" />
                    ) : player.isPlaying ? (
                      <Pause size={14} strokeWidth={ICON_STROKE} fill="currentColor" />
                    ) : (
                      <Play size={14} strokeWidth={ICON_STROKE} fill="currentColor" className="ml-0.5" />
                    )
                  }
                >
                  {player.isPlaying ? 'Pausar audio' : 'Escuchar ahora'}
                </LionPillButton>

                <LionPillLink
                  variant="secondary"
                  href="#musica"
                  icon={<Disc3 size={14} strokeWidth={ICON_STROKE} />}
                >
                  Explorar álbumes
                </LionPillLink>
              </motion.div>
            </div>
          </div>

          {/* Architectural Double-Bezel Studio Console Dock */}
          <div className="relative z-10 max-w-[1280px] mx-auto w-full px-4 sm:px-8 pb-7">
            <motion.div
              initial={reduceMotion ? false : { opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.72, delay: 0.38, ease: EASE_OUT_FLUID }}
              className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch"
            >
              {/* Master Transport & Real-Time FFT Spectrum Scope */}
              <DoubleBezel
                spotlight
                className="lg:col-span-8"
                coreClassName="h-full p-4 sm:p-5 flex flex-col justify-between gap-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  {/* Cover + Track Telemetry */}
                  <div className="flex items-center gap-3.5 min-w-0">
                    <button
                      type="button"
                      onClick={handleHeroPlayAction}
                      aria-label="Reproducir lanzamiento destacado"
                      className="relative w-14 h-14 sm:w-16 sm:h-16 rounded-xl overflow-hidden border border-[rgba(250,246,239,0.12)] bg-[#0b0b0f] shrink-0 group cursor-pointer"
                    >
                      <img
                        src={activeCover}
                        alt={player.activeAlbum?.title || featuredAlbum?.title || profile.band_name}
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                      <span className="absolute inset-0 bg-[#070709]/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <Play size={16} strokeWidth={ICON_STROKE} fill="currentColor" className="text-[#faf6ef]" />
                      </span>
                    </button>

                    <div className="min-w-0">
                      <div className="lion-mono text-[10px] tracking-[0.18em] text-[#f05a38] uppercase">
                        {player.isPlaying ? 'MASTER OUT · LIVE' : 'MASTER OUT · READY'}
                        {player.activeTrack
                          ? ` // ${String(player.activeTrackIndex + 1).padStart(2, '0')}`
                          : ''}
                      </div>
                      <div className="lion-title text-lg sm:text-xl truncate mt-0.5">
                        {player.activeTrack
                          ? player.activeTrack.title
                          : loading
                            ? 'Cargando catálogo...'
                            : 'Catálogo listo en CMS'}
                      </div>
                      <div className="text-xs text-[#969087] truncate">
                        {player.activeAlbum?.title || featuredAlbum?.title || profile.band_name}
                      </div>
                    </div>
                  </div>

                  {/* Transport Controls */}
                  <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                    <button
                      type="button"
                      onClick={player.prevTrack}
                      disabled={!player.activeTrack}
                      aria-label="Pista anterior"
                      className="w-9 h-9 rounded-full border border-[rgba(250,246,239,0.12)] hover:border-[rgba(250,246,239,0.3)] text-[#e6e0d6] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                    >
                      <SkipBack size={14} strokeWidth={ICON_STROKE} />
                    </button>
                    <button
                      type="button"
                      onClick={handleHeroPlayAction}
                      disabled={!player.activeTrack && !featuredAlbum}
                      aria-label={player.isPlaying ? 'Pausar' : 'Reproducir'}
                      className="w-11 h-11 rounded-full bg-[#c42b16] hover:bg-[#d93822] active:scale-95 text-[#faf6ef] flex items-center justify-center transition-all disabled:opacity-35 cursor-pointer"
                    >
                      {player.isBuffering ? (
                        <Loader2 size={16} strokeWidth={ICON_STROKE} className="animate-spin" />
                      ) : player.isPlaying ? (
                        <Pause size={16} strokeWidth={ICON_STROKE} fill="currentColor" />
                      ) : (
                        <Play size={16} strokeWidth={ICON_STROKE} fill="currentColor" className="ml-0.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={player.nextTrack}
                      disabled={!player.activeTrack}
                      aria-label="Siguiente pista"
                      className="w-9 h-9 rounded-full border border-[rgba(250,246,239,0.12)] hover:border-[rgba(250,246,239,0.3)] text-[#e6e0d6] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                    >
                      <SkipForward size={14} strokeWidth={ICON_STROKE} />
                    </button>
                  </div>
                </div>

                {/* Live FFT Spectrum + Scrubber + Volume */}
                <div className="space-y-2.5 pt-3 border-t border-[rgba(250,246,239,0.07)]">
                  <AcousticDeckCanvas
                    sampleFrequencyBins={player.sampleFrequencyBins}
                    isPlaying={player.isPlaying}
                  />

                  <div className="flex items-center gap-3">
                    <span className="lion-mono text-[11px] text-[#969087] w-10">
                      {formatSecondsToMMSS(player.currentTime)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(player.duration, 1)}
                      step={0.5}
                      value={Math.min(player.currentTime, Math.max(player.duration, 1))}
                      onChange={(e) => player.seek(Number(e.target.value))}
                      disabled={!player.activeTrack}
                      className="lion-scrubber flex-1"
                      aria-label="Línea de tiempo"
                    />
                    <span className="lion-mono text-[11px] text-[#969087] w-10 text-right">
                      {player.duration > 0
                        ? formatSecondsToMMSS(player.duration)
                        : player.activeTrack?.duration || '0:00'}
                    </span>

                    <div className="hidden md:flex items-center gap-2 pl-3 border-l border-[rgba(250,246,239,0.08)]">
                      <button
                        type="button"
                        onClick={player.toggleMute}
                        aria-label={player.isMuted ? 'Activar sonido' : 'Silenciar'}
                        className="text-[#b3ada3] hover:text-[#faf6ef] transition-colors cursor-pointer"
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
                        onChange={(e) => player.setVolume(Number(e.target.value))}
                        className="lion-scrubber w-20"
                        aria-label="Volumen"
                      />
                    </div>
                  </div>
                </div>

                {player.error && (
                  <p className="text-xs text-[#f05a38] pt-1">{player.error}</p>
                )}
              </DoubleBezel>

              {/* Right Telemetry Pod: Next Show Countdown OR Booking Trigger */}
              <DoubleBezel
                spotlight
                className="lg:col-span-4"
                coreClassName="h-full p-5 flex flex-col justify-between gap-4"
              >
                {nextShow ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="lion-tag">Próximo show</span>
                      <span className="lion-mono text-[10px] text-[#969087] truncate">
                        {nextShow.event_type || 'LIVE'}
                      </span>
                    </div>
                    <div>
                      <a
                        href={nextShow.ticket_url || '#gira'}
                        target={nextShow.ticket_url ? '_blank' : undefined}
                        rel={nextShow.ticket_url ? 'noreferrer' : undefined}
                        className="group block"
                      >
                        <div className="lion-mono text-xs text-[#f05a38]">
                          {parseDateParts(nextShow.event_date).day}{' '}
                          {parseDateParts(nextShow.event_date).month}{' '}
                          {parseDateParts(nextShow.event_date).year}
                        </div>
                        <div className="lion-title text-2xl mt-1 group-hover:text-[#f05a38] transition-colors">
                          {nextShow.city}
                        </div>
                        <div className="text-xs text-[#969087] truncate mt-0.5">
                          {nextShow.venue}
                        </div>
                      </a>
                    </div>
                    <ShowCountdownTelemetry eventDate={nextShow.event_date} />
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="lion-tag lion-tag-muted">Gira 2026</span>
                      <span className="lion-mono text-[10px] text-[#969087]">BOOKING</span>
                    </div>
                    <div className="space-y-1.5">
                      <div className="lion-title text-2xl">Fechas abiertas</div>
                      <p className="text-sm text-[#b3ada3] leading-relaxed">
                        Agenda conciertos, festivales y sesiones privadas directamente con la banda.
                      </p>
                    </div>
                    <div>
                      <LionPillLink
                        variant="secondary"
                        href={bookingMailHref}
                        icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                      >
                        Contratar show
                      </LionPillLink>
                    </div>
                  </>
                )}
              </DoubleBezel>
            </motion.div>
          </div>

          {/* Single Page Tour Marquee Ribbon */}
          <div className="relative z-10 h-11 bg-[#0c0c10] flex items-center overflow-hidden border-y border-[rgba(250,246,239,0.09)]">
            <div className="bg-[#c42b16] text-[#faf6ef] lion-mono text-[10px] font-medium tracking-[0.2em] px-5 sm:px-7 h-full flex items-center shrink-0 z-10 whitespace-nowrap">
              EN GIRA
            </div>
            <div className="lion-ticker-wrap flex-1 min-w-0 overflow-hidden flex items-center h-full">
              <div className="lion-ticker-track text-[14px] sm:text-[15px]">
                {[...tickerItems, ...tickerItems].map((text, idx) => (
                  <span key={idx} className="lion-ticker-item">
                    <span className="px-6 text-[#e6e0d6]/90">{text}</span>
                    <span className="lion-mono text-[#f05a38] text-[10px]">//</span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* =====================================================================
            SECTION 2 · #musica — Editorial Split Listening Room
           ===================================================================== */}
        <section id="musica" className="py-28 lg:py-36 px-4 sm:px-8 bg-[#070709]">
          <div className="max-w-[1280px] mx-auto">
            <RevealOnScroll className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-12">
              <h2 className="lion-display-section">
                Escucha a la <span className="lion-stroke-word">manada</span>
              </h2>

              {albums.length > 1 && (
                <div className="flex flex-wrap gap-2">
                  {albums.map((album) => {
                    const isSelected = player.activeAlbum?.id === album.id;
                    return (
                      <button
                        key={album.id}
                        type="button"
                        onClick={() => player.selectAlbum(album, false)}
                        className={`relative px-4 py-2 rounded-full text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                          isSelected
                            ? 'text-[#faf6ef]'
                            : 'border border-[rgba(250,246,239,0.12)] bg-[#111116] text-[#b3ada3] hover:text-[#faf6ef]'
                        }`}
                      >
                        {isSelected && (
                          <motion.span
                            layoutId="active-album-pill"
                            transition={SPRING_UI}
                            className="absolute inset-0 rounded-full bg-[#c42b16]"
                          />
                        )}
                        <span className="relative z-10">
                          {album.release_date ? `${album.release_date} · ` : ''}
                          {album.title}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </RevealOnScroll>

            {loading ? (
              <DiscographySkeleton />
            ) : !player.activeAlbum ? (
              <RevealOnScroll>
                <DoubleBezel spotlight coreClassName="py-20 px-6 text-center space-y-5">
                  <Disc3 size={36} strokeWidth={ICON_STROKE} className="mx-auto text-[#f05a38]" />
                  <h3 className="lion-title text-2xl sm:text-3xl">Aún no hay álbumes publicados</h3>
                  <p className="lion-body mx-auto">
                    Sube tus álbumes, portadas y archivos de audio desde el gestor de contenido para activar el reproductor oficial.
                  </p>
                  <div className="pt-2">
                    <LionPillLink
                      variant="primary"
                      to={session ? '/nacion-cms' : '/login'}
                      icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                    >
                      Abrir CMS
                    </LionPillLink>
                  </div>
                </DoubleBezel>
              </RevealOnScroll>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
                {/* Left Sticky Turntable & Sleeve Showcase */}
                <RevealOnScroll className="lg:col-span-5 lg:sticky lg:top-24">
                  <DoubleBezel spotlight coreClassName="p-7 sm:p-9 space-y-8 overflow-hidden">
                    <div
                      className="lion-vinyl-wrap w-48 h-48 sm:w-60 sm:h-60"
                      data-playing={player.isPlaying ? 'true' : 'false'}
                    >
                      <div className="lion-vinyl-disc flex items-center justify-center">
                        <div className="lion-vinyl-rotor w-full h-full rounded-full flex items-center justify-center relative">
                          <div
                            className="w-[34%] h-[34%] rounded-full border-4 border-[#070709] bg-cover bg-center"
                            style={{
                              backgroundImage: `url(${player.activeAlbum.cover_url || DEFAULT_ALBUM_COVER})`,
                            }}
                          />
                          <div className="w-3 h-3 rounded-full bg-[#070709] border border-[#f05a38]/70 absolute" />
                        </div>
                      </div>
                      <div className="relative z-10 w-full h-full rounded-2xl bg-[#0b0b0f] border border-[rgba(250,246,239,0.12)] shadow-[0_24px_48px_rgba(0,0,0,0.85)] overflow-hidden">
                        <img
                          src={player.activeAlbum.cover_url || DEFAULT_ALBUM_COVER}
                          alt={player.activeAlbum.title}
                          className="w-full h-full object-cover"
                        />
                      </div>
                    </div>

                    <div className="space-y-4">
                      <div className="lion-mono text-[11px] tracking-[0.16em] text-[#f05a38] uppercase">
                        LP // {player.activeAlbum.release_date || 'EDICIÓN OFICIAL'} ·{' '}
                        {player.activeAlbum.tracks.length} PISTAS
                      </div>
                      <h3 className="lion-title text-2xl sm:text-3xl">
                        {player.activeAlbum.title}
                      </h3>
                      {player.activeAlbum.description && (
                        <p className="lion-body text-sm">{player.activeAlbum.description}</p>
                      )}
                      {player.activeAlbum.credits && (
                        <p className="text-xs text-[#969087] border-l border-[#f05a38] pl-3.5 leading-relaxed">
                          {player.activeAlbum.credits}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-3 pt-2">
                        <LionPillButton
                          variant="primary"
                          disabled={player.activeAlbum.tracks.length === 0}
                          onClick={() => {
                            if (player.activeAlbum && player.activeAlbum.tracks.length > 0) {
                              player.playTrack(player.activeAlbum, player.activeTrackIndex);
                            }
                          }}
                          icon={
                            player.isPlaying ? (
                              <Pause size={14} strokeWidth={ICON_STROKE} fill="currentColor" />
                            ) : (
                              <Play size={14} strokeWidth={ICON_STROKE} fill="currentColor" className="ml-0.5" />
                            )
                          }
                        >
                          {player.isPlaying ? 'Pausar álbum' : 'Reproducir álbum'}
                        </LionPillButton>

                        {player.activeAlbum.buy_link && (
                          <LionPillLink
                            variant="secondary"
                            href={player.activeAlbum.buy_link}
                            target="_blank"
                            rel="noreferrer"
                            icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                          >
                            Stream externo
                          </LionPillLink>
                        )}
                      </div>
                    </div>
                  </DoubleBezel>
                </RevealOnScroll>

                {/* Right Master Tracklist Console */}
                <RevealOnScroll delay={0.08} className="lg:col-span-7">
                  <DoubleBezel coreClassName="p-6 sm:p-9 space-y-6">
                    <div className="pb-6 border-b border-[rgba(250,246,239,0.08)] space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="min-w-0">
                          <div className="lion-mono text-[10px] tracking-[0.18em] text-[#969087] uppercase">
                            {player.activeAlbum.artist}
                          </div>
                          <div className="lion-title text-xl sm:text-2xl truncate mt-1">
                            {player.activeTrack
                              ? `${String(player.activeTrackIndex + 1).padStart(2, '0')} · ${player.activeTrack.title}`
                              : 'Sin pistas cargadas'}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={player.prevTrack}
                            disabled={!player.activeTrack}
                            aria-label="Anterior"
                            className="w-9 h-9 rounded-full border border-[rgba(250,246,239,0.14)] hover:border-[rgba(250,246,239,0.34)] text-[#faf6ef] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                          >
                            <SkipBack size={14} strokeWidth={ICON_STROKE} />
                          </button>
                          <button
                            type="button"
                            onClick={player.togglePlay}
                            disabled={!player.activeTrack}
                            aria-label={player.isPlaying ? 'Pausar' : 'Reproducir'}
                            className="w-11 h-11 rounded-full bg-[#c42b16] hover:bg-[#d93822] text-[#faf6ef] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                          >
                            {player.isBuffering ? (
                              <Loader2 size={16} strokeWidth={ICON_STROKE} className="animate-spin" />
                            ) : player.isPlaying ? (
                              <Pause size={16} strokeWidth={ICON_STROKE} fill="currentColor" />
                            ) : (
                              <Play size={16} strokeWidth={ICON_STROKE} fill="currentColor" className="ml-0.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={player.nextTrack}
                            disabled={!player.activeTrack}
                            aria-label="Siguiente"
                            className="w-9 h-9 rounded-full border border-[rgba(250,246,239,0.14)] hover:border-[rgba(250,246,239,0.34)] text-[#faf6ef] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                          >
                            <SkipForward size={14} strokeWidth={ICON_STROKE} />
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="lion-mono text-[11px] text-[#969087] w-10">
                          {formatSecondsToMMSS(player.currentTime)}
                        </span>
                        <div
                          role="slider"
                          tabIndex={0}
                          aria-label="Progreso de reproducción"
                          aria-valuemin={0}
                          aria-valuemax={Math.round(player.duration || 100)}
                          aria-valuenow={Math.round(player.currentTime)}
                          onClick={(e) => {
                            if (player.duration <= 0) return;
                            const rect = e.currentTarget.getBoundingClientRect();
                            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                            player.seek(ratio * player.duration);
                          }}
                          className="flex-1 h-1.5 rounded-full bg-[rgba(250,246,239,0.12)] cursor-pointer overflow-hidden"
                        >
                          <div
                            className="h-full rounded-full bg-[#f05a38]"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        <span className="lion-mono text-[11px] text-[#969087] w-10 text-right">
                          {player.duration > 0
                            ? formatSecondsToMMSS(player.duration)
                            : player.activeTrack?.duration || '0:00'}
                        </span>
                      </div>
                    </div>

                    {player.activeAlbum.tracks.length === 0 ? (
                      <p className="py-8 text-sm text-[#969087]">
                        Este álbum aún no tiene pistas cargadas. Agrégalas desde el panel CMS.
                      </p>
                    ) : (
                      <div className="divide-y divide-[rgba(250,246,239,0.07)]">
                        {player.activeAlbum.tracks.map((track, idx) => {
                          const isCurrent = player.activeTrack?.id === track.id;
                          return (
                            <button
                              key={track.id}
                              type="button"
                              onClick={() => player.playTrack(player.activeAlbum!, idx)}
                              className="relative w-full text-left py-4 px-3 flex items-center justify-between gap-4 cursor-pointer group transition-colors"
                            >
                              {isCurrent && (
                                <motion.span
                                  layoutId="active-track-row"
                                  transition={SPRING_UI}
                                  className="absolute inset-0 -mx-1 rounded-xl bg-[rgba(196,43,22,0.14)] border border-[rgba(240,90,56,0.28)]"
                                />
                              )}
                              <div className="relative z-10 flex items-center gap-4 min-w-0">
                                <span
                                  className={`lion-mono text-xs w-7 shrink-0 ${
                                    isCurrent ? 'text-[#f05a38]' : 'text-[#969087] group-hover:text-[#faf6ef]'
                                  }`}
                                >
                                  {String(idx + 1).padStart(2, '0')}
                                </span>
                                <div className="min-w-0">
                                  <div
                                    className={`text-[15.5px] font-medium truncate transition-colors ${
                                      isCurrent ? 'text-[#faf6ef]' : 'text-[#e6e0d6] group-hover:text-[#faf6ef]'
                                    }`}
                                  >
                                    {track.title}
                                  </div>
                                  {!track.audio_url && (
                                    <div className="text-[11px] text-[#969087]">
                                      Sin archivo de audio vinculado
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="relative z-10 flex items-center gap-4 shrink-0">
                                {isCurrent && player.isPlaying ? (
                                  <EqBars active={true} className="text-[#f05a38]" />
                                ) : (
                                  <Play
                                    size={13}
                                    strokeWidth={ICON_STROKE}
                                    className="opacity-0 group-hover:opacity-100 text-[#f05a38] transition-opacity"
                                  />
                                )}
                                <span
                                  className={`lion-mono text-xs ${
                                    isCurrent ? 'text-[#faf6ef]' : 'text-[#969087]'
                                  }`}
                                >
                                  {track.duration || '0:00'}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </DoubleBezel>
                </RevealOnScroll>
              </div>
            )}
          </div>
        </section>

        {/* =====================================================================
            SECTION 3 · #videos — Asymmetric Cinema Premiere Bento
           ===================================================================== */}
        <section id="videos" className="py-28 lg:py-36 px-4 sm:px-8 bg-[#070709]">
          <div className="max-w-[1280px] mx-auto">
            <RevealOnScroll className="space-y-4 mb-12">
              <h2 className="lion-display-section">
                Sesiones y <span className="lion-accent-word">directos</span>
              </h2>
              <p className="lion-body">
                Videoclips oficiales, registros en escenario y tomas de estudio.
              </p>
            </RevealOnScroll>

            {!featuredVideo ? (
              <RevealOnScroll>
                <DoubleBezel coreClassName="py-16 px-6 text-center space-y-4">
                  <Film size={32} strokeWidth={ICON_STROKE} className="mx-auto text-[#f05a38]" />
                  <h3 className="lion-title text-2xl">Archivo audiovisual por estrenar</h3>
                  <p className="lion-body text-sm mx-auto">
                    Sube archivos MP4/WebM o vincula videoclips de YouTube o Vimeo desde el panel CMS.
                  </p>
                </DoubleBezel>
              </RevealOnScroll>
            ) : (
              <div className="space-y-6">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                  {/* Featured Premiere Frame */}
                  <RevealOnScroll
                    className={
                      secondaryVideos.length === 0
                        ? 'lg:col-span-12'
                        : secondaryVideos.length === 1
                          ? 'lg:col-span-7'
                          : 'lg:col-span-8'
                    }
                  >
                    <DoubleBezel spotlight className="h-full" coreClassName="h-full overflow-hidden">
                      <button
                        type="button"
                        onClick={() => openVideoModal(featuredVideo)}
                        className="relative w-full h-full min-h-[280px] aspect-video lg:aspect-auto lg:min-h-[440px] block text-left group cursor-pointer bg-[#0b0b0f]"
                      >
                        <img
                          src={
                            featuredVideo.thumbnail_url ||
                            getAutoVideoThumbnail(featuredVideo.video_url, heroImage)
                          }
                          alt={featuredVideo.title}
                          className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.03]"
                        />
                        <div
                          className="absolute inset-0 pointer-events-none"
                          style={{
                            background:
                              'linear-gradient(180deg, rgba(7,7,9,0.18) 0%, rgba(7,7,9,0.34) 55%, rgba(7,7,9,0.92) 100%)',
                          }}
                        />

                        {/* Viewfinder corner reticles */}
                        <span className="absolute top-5 left-5 w-4 h-4 border-t border-l border-[rgba(250,246,239,0.45)] pointer-events-none" />
                        <span className="absolute top-5 right-5 w-4 h-4 border-t border-r border-[rgba(250,246,239,0.45)] pointer-events-none" />

                        <div className="absolute top-5 left-11 flex items-center gap-2">
                          <span className="lion-tag">{featuredVideo.category || 'DESTACADO'}</span>
                          {featuredVideo.duration && (
                            <span className="lion-tag lion-tag-muted">{featuredVideo.duration}</span>
                          )}
                        </div>

                        <div className="absolute inset-0 flex items-center justify-center">
                          <span className="w-18 h-18 rounded-full border border-[rgba(250,246,239,0.42)] bg-[#070709]/65 group-hover:bg-[#c42b16] group-hover:border-[#c42b16] text-[#faf6ef] flex items-center justify-center transition-all duration-300 group-hover:scale-105">
                            <Play size={24} strokeWidth={ICON_STROKE} fill="currentColor" className="ml-0.5" />
                          </span>
                        </div>

                        <div className="absolute bottom-6 inset-x-6 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                          <div className="space-y-1.5">
                            <h3 className="lion-title text-2xl sm:text-3xl">{featuredVideo.title}</h3>
                            {featuredVideo.description && (
                              <p className="text-sm text-[#e6e0d6]/85 max-w-xl line-clamp-2">
                                {featuredVideo.description}
                              </p>
                            )}
                          </div>
                          <span className="lion-mono text-[11px] uppercase tracking-[0.14em] text-[#e6e0d6] group-hover:text-[#f05a38] transition-colors shrink-0">
                            Ver reel ↗
                          </span>
                        </div>
                      </button>
                    </DoubleBezel>
                  </RevealOnScroll>

                  {/* Companion Column (exact count, zero empty cells) */}
                  {topSecondaryVideos.length > 0 && (
                    <div
                      className={`flex flex-col gap-6 ${
                        secondaryVideos.length === 1 ? 'lg:col-span-5' : 'lg:col-span-4'
                      }`}
                    >
                      {topSecondaryVideos.map((vid, idx) => (
                        <RevealOnScroll key={vid.id} delay={0.08 * (idx + 1)} className="flex-1">
                          <DoubleBezel slim spotlight className="h-full" coreClassName="h-full flex flex-col">
                            <button
                              type="button"
                              onClick={() => openVideoModal(vid)}
                              className="text-left flex flex-col h-full group cursor-pointer"
                            >
                              <div
                                className={`relative w-full overflow-hidden bg-[#0b0b0f] ${
                                  secondaryVideos.length === 1 ? 'flex-1 min-h-[240px]' : 'aspect-video'
                                }`}
                              >
                                <img
                                  src={
                                    vid.thumbnail_url || getAutoVideoThumbnail(vid.video_url, heroImage)
                                  }
                                  alt={vid.title}
                                  className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                                />
                                <div className="absolute inset-0 bg-[#070709]/35 group-hover:bg-[#070709]/15 transition-colors flex items-center justify-center">
                                  <span className="w-11 h-11 rounded-full border border-[rgba(250,246,239,0.55)] bg-[#070709]/70 group-hover:bg-[#c42b16] group-hover:border-[#c42b16] text-[#faf6ef] flex items-center justify-center transition-colors">
                                    <Play size={15} strokeWidth={ICON_STROKE} fill="currentColor" className="ml-0.5" />
                                  </span>
                                </div>
                                {vid.duration && (
                                  <span className="absolute bottom-2.5 right-2.5 lion-mono text-[10px] px-2 py-0.5 rounded-full bg-[#070709]/85 text-[#faf6ef]">
                                    {vid.duration}
                                  </span>
                                )}
                              </div>
                              <div className="p-4 flex items-center justify-between gap-3">
                                <div className="min-w-0 space-y-1">
                                  <span className="lion-mono text-[10px] uppercase tracking-[0.14em] text-[#f05a38]">
                                    {vid.category || 'VIDEO'}
                                  </span>
                                  <h4 className="lion-title text-base sm:text-lg truncate group-hover:text-[#f05a38] transition-colors">
                                    {vid.title}
                                  </h4>
                                </div>
                                <ArrowUpRight
                                  size={16}
                                  strokeWidth={ICON_STROKE}
                                  className="shrink-0 text-[#969087] group-hover:text-[#faf6ef] transition-colors"
                                />
                              </div>
                            </button>
                          </DoubleBezel>
                        </RevealOnScroll>
                      ))}
                    </div>
                  )}
                </div>

                {/* Overflow videos in a 2-column architectural grid (no 3-col boilerplate) */}
                {overflowVideos.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {overflowVideos.map((vid, idx) => (
                      <RevealOnScroll key={vid.id} delay={idx * 0.06}>
                        <DoubleBezel slim spotlight coreClassName="overflow-hidden">
                          <button
                            type="button"
                            onClick={() => openVideoModal(vid)}
                            className="w-full text-left group cursor-pointer"
                          >
                            <div className="relative aspect-video bg-[#0b0b0f] overflow-hidden">
                              <img
                                src={vid.thumbnail_url || getAutoVideoThumbnail(vid.video_url, heroImage)}
                                alt={vid.title}
                                className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                              />
                              <div className="absolute inset-0 bg-[#070709]/30 group-hover:bg-[#070709]/10 transition-colors flex items-center justify-center">
                                <span className="w-12 h-12 rounded-full border border-[rgba(250,246,239,0.55)] bg-[#070709]/70 group-hover:bg-[#c42b16] text-[#faf6ef] flex items-center justify-center transition-colors">
                                  <Play size={16} strokeWidth={ICON_STROKE} fill="currentColor" className="ml-0.5" />
                                </span>
                              </div>
                            </div>
                            <div className="p-5 flex items-center justify-between gap-4">
                              <div className="min-w-0 space-y-1">
                                <span className="lion-mono text-[10px] uppercase tracking-[0.14em] text-[#f05a38]">
                                  {vid.category || 'VIDEO'}
                                </span>
                                <h4 className="lion-title text-lg truncate group-hover:text-[#f05a38] transition-colors">
                                  {vid.title}
                                </h4>
                              </div>
                              {vid.duration && (
                                <span className="lion-mono text-xs text-[#969087] shrink-0">
                                  {vid.duration}
                                </span>
                              )}
                            </div>
                          </button>
                        </DoubleBezel>
                      </RevealOnScroll>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* =====================================================================
            SECTION 4 · #fotos — 35mm Contact-Sheet Mosaic (Zero Gap Holes)
           ===================================================================== */}
        <section id="fotos" className="py-28 lg:py-36 px-4 sm:px-8 bg-[#070709]">
          <div className="max-w-[1280px] mx-auto">
            <RevealOnScroll className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-12">
              <h2 className="lion-display-section">
                Archivo <span className="lion-stroke-word">visual</span>
              </h2>

              {photos.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {photoCategories.map((cat) => {
                    const active = photoFilter === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setPhotoFilter(cat)}
                        className={`relative px-4 py-2 rounded-full lion-mono text-[10px] tracking-[0.16em] uppercase transition-colors cursor-pointer ${
                          active
                            ? 'text-[#faf6ef]'
                            : 'border border-[rgba(250,246,239,0.12)] bg-[#111116] text-[#b3ada3] hover:text-[#faf6ef]'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="active-photo-filter"
                            transition={SPRING_UI}
                            className="absolute inset-0 rounded-full bg-[#c42b16]"
                          />
                        )}
                        <span className="relative z-10">{cat}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </RevealOnScroll>

            {filteredPhotos.length === 0 ? (
              <RevealOnScroll>
                <DoubleBezel coreClassName="py-16 px-6 text-center space-y-4">
                  <Camera size={32} strokeWidth={ICON_STROKE} className="mx-auto text-[#f05a38]" />
                  <h3 className="lion-title text-2xl">Galería lista para nuevas capturas</h3>
                  <p className="lion-body text-sm mx-auto">
                    Carga fotografías de conciertos, estudio y backstage desde el módulo CMS.
                  </p>
                </DoubleBezel>
              </RevealOnScroll>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
                {filteredPhotos.map((photo, idx) => (
                  <RevealOnScroll
                    key={photo.id}
                    delay={Math.min(idx * 0.05, 0.25)}
                    className={`col-span-1 ${getPhotoMosaicClass(idx, filteredPhotos.length)}`}
                  >
                    <DoubleBezel slim className="h-full" coreClassName="h-full">
                      <button
                        type="button"
                        onClick={() => setLightboxIndex(idx)}
                        className="relative w-full h-full block group text-left cursor-pointer bg-[#0b0b0f]"
                      >
                        <img
                          src={photo.image_url}
                          alt={photo.title || `Fotografía ${idx + 1} de ${profile.band_name}`}
                          loading="lazy"
                          className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
                        />

                        <span className="absolute top-3.5 left-3.5 lion-mono text-[10px] tracking-[0.14em] px-2.5 py-1 rounded-full bg-[#070709]/75 border border-[rgba(250,246,239,0.14)] text-[#e6e0d6]">
                          FRM // {String(idx + 1).padStart(2, '0')}
                        </span>

                        <div className="absolute inset-0 bg-gradient-to-t from-[#070709]/92 via-[#070709]/25 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex flex-col justify-end p-5 gap-1.5">
                          <span className="lion-tag w-fit">{photo.category || 'En Vivo'}</span>
                          {photo.title && (
                            <span className="lion-title text-xl">{photo.title}</span>
                          )}
                          {photo.caption && (
                            <span className="text-xs text-[#e6e0d6]/85 line-clamp-2">
                              {photo.caption}
                            </span>
                          )}
                        </div>
                      </button>
                    </DoubleBezel>
                  </RevealOnScroll>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* =====================================================================
            SECTION 5 · #gira — Open Architectural Concert Itinerary Ledger
           ===================================================================== */}
        <section id="gira" className="py-28 lg:py-36 px-4 sm:px-8 bg-[#070709]">
          <div className="max-w-[1280px] mx-auto">
            <RevealOnScroll className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-12">
              <h2 className="lion-display-section">
                Fechas en <span className="lion-accent-word">ruta</span>
              </h2>
              <LionPillLink
                variant="secondary"
                href={bookingMailHref}
                icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
              >
                Contratar show
              </LionPillLink>
            </RevealOnScroll>

            {events.length === 0 ? (
              <RevealOnScroll>
                <div className="border-y border-[rgba(250,246,239,0.12)] py-16 text-center space-y-4">
                  <Calendar size={30} strokeWidth={ICON_STROKE} className="mx-auto text-[#f05a38]" />
                  <h3 className="lion-title text-2xl">Próximas fechas por anunciar</h3>
                  <p className="lion-body text-sm mx-auto">
                    Agrega conciertos desde el CMS para activar automáticamente el itinerario, la cinta superior y la cuenta regresiva.
                  </p>
                </div>
              </RevealOnScroll>
            ) : (
              <div className="border-y border-[rgba(250,246,239,0.12)] divide-y divide-[rgba(250,246,239,0.1)]">
                {events.map((ev, idx) => {
                  const dp = parseDateParts(ev.event_date);
                  const isSoldOut = ev.status.toUpperCase().includes('AGOTADO');
                  return (
                    <RevealOnScroll key={ev.id} delay={Math.min(idx * 0.04, 0.2)}>
                      <div className="group py-7 px-2 sm:px-5 flex flex-col md:flex-row md:items-center justify-between gap-6 transition-colors duration-200 hover:bg-[rgba(250,246,239,0.025)]">
                        <div className="flex items-start sm:items-center gap-6 sm:gap-10">
                          <div className="w-24 shrink-0">
                            <div className="lion-display-section text-4xl sm:text-5xl text-[#f05a38] leading-none">
                              {dp.day}
                            </div>
                            <div className="lion-mono text-[11px] text-[#969087] mt-1.5">
                              {dp.month} {dp.year}
                              {dp.time ? ` · ${dp.time}` : ''}
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="lion-title text-xl sm:text-2xl group-hover:translate-x-1 transition-transform duration-300">
                              {ev.venue}
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5 text-sm text-[#b3ada3]">
                              <span>{ev.city}</span>
                              <span className="lion-mono text-[10px] text-[#969087]">//</span>
                              <span className={`lion-tag ${isSoldOut ? 'lion-tag-muted opacity-65' : ''}`}>
                                {ev.status}
                              </span>
                              {ev.notes && <span className="text-xs text-[#969087]">({ev.notes})</span>}
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0">
                          {isSoldOut ? (
                            <span className="lion-mono text-[11px] uppercase tracking-[0.16em] text-[#969087] px-5 py-2.5 rounded-full border border-[rgba(250,246,239,0.1)] inline-block">
                              Agotado
                            </span>
                          ) : ev.ticket_url ? (
                            <LionPillLink
                              variant="secondary"
                              href={ev.ticket_url}
                              target="_blank"
                              rel="noreferrer"
                              icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                            >
                              Entradas
                            </LionPillLink>
                          ) : (
                            <LionPillLink
                              variant="secondary"
                              href={`mailto:${profile.booking_email}?subject=${encodeURIComponent(
                                `Entradas ${ev.city} - ${ev.venue}`
                              )}`}
                              icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                            >
                              Consultar show
                            </LionPillLink>
                          )}
                        </div>
                      </div>
                    </RevealOnScroll>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* =====================================================================
            SECTION 6 · #banda — Sticky Editorial Manifesto + Staggered Dossiers
           ===================================================================== */}
        <section id="banda" className="py-28 lg:py-36 px-4 sm:px-8 bg-[#070709]">
          <div className="max-w-[1280px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-start">
            {/* Sticky Left Manifesto (Eyebrow #2 of 2) */}
            <RevealOnScroll className="lg:col-span-5 lg:sticky lg:top-28 space-y-6">
              <span className="lion-eyebrow-pill">
                <span className="w-1.5 h-1.5 rounded-full bg-[#f05a38]" />
                <span>Identidad y sonido</span>
              </span>

              <h2 className="lion-display-section">{profile.manifesto_title}</h2>

              <div className="h-[2px] w-14 bg-[#c42b16]" aria-hidden="true" />

              <p className="lion-lead">{profile.manifesto_body}</p>

              {socialLinks.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-3">
                  {socialLinks.map((social) => (
                    <a
                      key={social.label}
                      href={social.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-[rgba(250,246,239,0.14)] hover:border-[rgba(250,246,239,0.34)] text-xs font-medium text-[#e6e0d6] hover:text-[#faf6ef] transition-colors"
                    >
                      <span>{social.label}</span>
                      <ArrowUpRight size={13} strokeWidth={ICON_STROKE} />
                    </a>
                  ))}
                </div>
              )}
            </RevealOnScroll>

            {/* Right Staggered 2×2 Hardware Dossiers */}
            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-6 items-start">
              {profile.members.map((member, idx) => (
                <RevealOnScroll
                  key={member.id || idx}
                  delay={Math.min(idx * 0.07, 0.25)}
                  className={idx % 2 === 1 ? 'sm:mt-10' : ''}
                >
                  <DoubleBezel spotlight coreClassName="p-7 sm:p-8 flex flex-col justify-between gap-8 min-h-[240px]">
                    <div className="flex items-center justify-between gap-3">
                      <span className="lion-mono text-[11px] tracking-[0.16em] text-[#f05a38]">
                        CH // {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span
                        className={`w-2 h-2 rounded-full ${
                          idx === 0 ? 'bg-[#f05a38]' : 'bg-[rgba(250,246,239,0.22)]'
                        }`}
                        aria-hidden="true"
                      />
                    </div>

                    <div className="space-y-2.5">
                      <div className="lion-mono text-[10px] tracking-[0.16em] uppercase text-[#969087]">
                        {member.role}
                      </div>
                      <h3 className="lion-title text-2xl">{member.name}</h3>
                      <p className="text-sm text-[#b3ada3] leading-relaxed pt-1">{member.bio}</p>
                    </div>
                  </DoubleBezel>
                </RevealOnScroll>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* =====================================================================
          SECTION 7 · #contacto — Backstage Dispatch Console + Colophon Footer
         ===================================================================== */}
      <footer id="contacto" className="pt-8 pb-16 px-4 sm:px-8 bg-[#070709]">
        <div className="max-w-[1280px] mx-auto space-y-20">
          {/* Newsletter Dispatch Console */}
          <RevealOnScroll>
            <DoubleBezel
              spotlight
              coreClassName="p-7 sm:p-12 lg:p-14 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center"
            >
              <div className="lg:col-span-7 space-y-3">
                <h2 className="lion-display-section">
                  Únete a la <span className="lion-accent-word">manada</span>
                </h2>
                <p className="lion-body">
                  Recibe estrenos antes del lanzamiento, fechas confirmadas y sesiones exclusivas.
                </p>
              </div>

              <div className="lg:col-span-5">
                <form onSubmit={handleNewsletterSubmit} noValidate className="space-y-2.5">
                  <label
                    htmlFor="lion-newsletter-email"
                    className="block lion-mono text-[11px] uppercase tracking-[0.16em] text-[#e6e0d6]"
                  >
                    Correo electrónico
                  </label>
                  <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
                    <input
                      id="lion-newsletter-email"
                      type="email"
                      required
                      value={newsletterEmail}
                      onChange={(e) => {
                        setNewsletterEmail(e.target.value);
                        if (newsletterError) setNewsletterError('');
                        if (newsletterDone) setNewsletterDone(false);
                      }}
                      placeholder="nombre@dominio.com"
                      className="flex-1 min-w-0 h-12 rounded-full bg-[#0b0b0f] border border-[rgba(250,246,239,0.18)] focus:border-[#f05a38] px-5 text-sm text-[#faf6ef] placeholder:text-[#969087] outline-none transition-colors"
                    />
                    <LionPillButton
                      type="submit"
                      variant="primary"
                      icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                    >
                      Suscribirse
                    </LionPillButton>
                  </div>
                  {newsletterError && (
                    <p role="alert" className="text-xs text-[#f05a38] pl-2 pt-1">
                      {newsletterError}
                    </p>
                  )}
                  {newsletterDone && (
                    <p className="text-xs text-[#faf6ef] pl-2 pt-1">
                      Registro confirmado. Gracias por sumarte a {profile.band_name}.
                    </p>
                  )}
                </form>
              </div>
            </DoubleBezel>
          </RevealOnScroll>

          {/* 2-Tier Architectural Colophon */}
          <div className="space-y-10">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-8 pb-10 border-b border-[rgba(250,246,239,0.1)]">
              <div className="flex items-center gap-4">
                <LionCrestMark className="w-12 h-12 shrink-0 hidden sm:block" />
                <span className="lion-display-colophon leading-none">{profile.band_name}</span>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <a
                  href={bookingMailHref}
                  className="inline-flex items-center gap-2 text-sm text-[#e6e0d6] hover:text-[#f05a38] transition-colors break-all"
                >
                  <Mail size={15} strokeWidth={ICON_STROKE} className="text-[#f05a38] shrink-0" />
                  <span>{profile.booking_email}</span>
                </a>
              </div>
            </div>

            <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 text-xs text-[#969087]">
              <nav className="flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Navegación pie de página">
                {NAV_ITEMS.map((item) => (
                  <a
                    key={item.href}
                    href={item.href}
                    className="hover:text-[#faf6ef] transition-colors whitespace-nowrap"
                  >
                    {item.label}
                  </a>
                ))}
                <Link
                  to={session ? '/nacion-cms' : '/login'}
                  className="inline-flex items-center gap-1.5 hover:text-[#faf6ef] transition-colors whitespace-nowrap"
                >
                  <Settings2 size={13} strokeWidth={ICON_STROKE} />
                  <span>CMS</span>
                </Link>
              </nav>

              <div className="flex flex-wrap items-center gap-4">
                <span className="lion-mono text-[11px]">
                  © {new Date().getFullYear()} {profile.band_name}
                </span>
                <a
                  href="#top"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-[rgba(250,246,239,0.14)] hover:border-[rgba(250,246,239,0.34)] text-[#faf6ef] transition-colors whitespace-nowrap"
                >
                  <span>Volver arriba</span>
                  <ArrowUp size={13} strokeWidth={ICON_STROKE} />
                </a>
              </div>
            </div>
          </div>
        </div>
      </footer>

      {/* =====================================================================
          PERSISTENT FLOATING MINI-PLAYER (Fixed Glass Bar)
         ===================================================================== */}
      <AnimatePresence>
        {showFloatingPlayer && player.activeTrack && (player.isPlaying || player.currentTime > 0) && (
          <motion.div
            initial={{ y: 96, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 96, opacity: 0 }}
            transition={SPRING_UI}
            className="lion-island-nav fixed bottom-4 inset-x-4 z-40 max-w-[920px] mx-auto rounded-full px-3 sm:px-5 py-2.5"
          >
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src={player.activeAlbum?.cover_url || DEFAULT_ALBUM_COVER}
                  alt={player.activeAlbum?.title || ''}
                  className="w-10 h-10 rounded-full object-cover border border-[rgba(250,246,239,0.14)] shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#faf6ef] truncate">
                    {player.activeTrack.title}
                  </div>
                  <div className="lion-mono text-[10px] text-[#f05a38] truncate">
                    {player.activeAlbum?.title}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={player.prevTrack}
                  aria-label="Anterior"
                  className="text-[#b3ada3] hover:text-[#faf6ef] p-1.5 rounded-full transition-colors cursor-pointer"
                >
                  <SkipBack size={14} strokeWidth={ICON_STROKE} />
                </button>
                <button
                  type="button"
                  onClick={player.togglePlay}
                  aria-label={player.isPlaying ? 'Pausar' : 'Reproducir'}
                  className="w-9 h-9 rounded-full bg-[#c42b16] hover:bg-[#d93822] text-[#faf6ef] flex items-center justify-center transition-colors cursor-pointer"
                >
                  {player.isPlaying ? (
                    <Pause size={14} strokeWidth={ICON_STROKE} fill="currentColor" />
                  ) : (
                    <Play size={14} strokeWidth={ICON_STROKE} fill="currentColor" className="ml-0.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={player.nextTrack}
                  aria-label="Siguiente"
                  className="text-[#b3ada3] hover:text-[#faf6ef] p-1.5 rounded-full transition-colors cursor-pointer"
                >
                  <SkipForward size={14} strokeWidth={ICON_STROKE} />
                </button>
              </div>

              <div className="hidden md:flex items-center gap-3 flex-1 max-w-xs">
                <span className="lion-mono text-[10px] text-[#969087] w-9 text-right">
                  {formatSecondsToMMSS(player.currentTime)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(player.duration, 1)}
                  step={0.5}
                  value={Math.min(player.currentTime, Math.max(player.duration, 1))}
                  onChange={(e) => player.seek(Number(e.target.value))}
                  className="lion-scrubber flex-1"
                  aria-label="Barra de progreso"
                />
                <span className="lion-mono text-[10px] text-[#969087] w-9">
                  {player.duration > 0 ? formatSecondsToMMSS(player.duration) : player.activeTrack.duration}
                </span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* =====================================================================
          CINEMA VIDEO MODAL
         ===================================================================== */}
      <AnimatePresence>
        {selectedVideoModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: EASE_OUT_FLUID }}
            onClick={() => setSelectedVideoModal(null)}
            className="lion-glass-overlay fixed inset-0 z-[80] flex items-center justify-center p-4 sm:p-8"
          >
            <motion.div
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              transition={SPRING_UI}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-5xl"
            >
              <DoubleBezel coreClassName="p-5 sm:p-7 space-y-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1.5">
                    <span className="lion-tag">{selectedVideoModal.category}</span>
                    <h3 className="lion-title text-xl sm:text-3xl">{selectedVideoModal.title}</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedVideoModal(null)}
                    aria-label="Cerrar video"
                    className="w-10 h-10 rounded-full border border-[rgba(250,246,239,0.18)] hover:border-[#f05a38] text-[#faf6ef] flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                  >
                    <X size={18} strokeWidth={ICON_STROKE} />
                  </button>
                </div>

                <div className="aspect-video w-full rounded-2xl bg-[#070709] border border-[rgba(250,246,239,0.1)] overflow-hidden">
                  {getEmbedVideoUrl(selectedVideoModal) ? (
                    <iframe
                      src={getEmbedVideoUrl(selectedVideoModal)!}
                      title={selectedVideoModal.title}
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                      allowFullScreen
                      className="w-full h-full border-0"
                    />
                  ) : (
                    <video
                      src={selectedVideoModal.video_url}
                      poster={selectedVideoModal.thumbnail_url || undefined}
                      controls
                      autoPlay
                      playsInline
                      className="w-full h-full object-contain"
                    />
                  )}
                </div>

                {selectedVideoModal.description && (
                  <p className="lion-body text-sm">{selectedVideoModal.description}</p>
                )}
              </DoubleBezel>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* =====================================================================
          FULLSCREEN PHOTO LIGHTBOX
         ===================================================================== */}
      <AnimatePresence>
        {lightboxIndex !== null && filteredPhotos[lightboxIndex] && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: EASE_OUT_FLUID }}
            onClick={() => setLightboxIndex(null)}
            className="lion-glass-overlay fixed inset-0 z-[80] flex flex-col justify-between p-4 sm:p-8"
          >
            <div className="flex items-center justify-between gap-4 max-w-6xl w-full mx-auto">
              <div className="flex items-center gap-3">
                <span className="lion-tag">
                  FRM // {String(lightboxIndex + 1).padStart(2, '0')} /{' '}
                  {String(filteredPhotos.length).padStart(2, '0')}
                </span>
                <span className="lion-mono text-[11px] uppercase tracking-[0.14em] text-[#b3ada3]">
                  {filteredPhotos[lightboxIndex].category}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLightboxIndex(null)}
                aria-label="Cerrar visor"
                className="w-10 h-10 rounded-full border border-[rgba(250,246,239,0.18)] hover:border-[#f05a38] text-[#faf6ef] flex items-center justify-center cursor-pointer transition-colors"
              >
                <X size={18} strokeWidth={ICON_STROKE} />
              </button>
            </div>

            <div
              className="relative flex-1 flex items-center justify-center my-4 max-w-6xl w-full mx-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {filteredPhotos.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIndex((prev) =>
                      prev === null ? 0 : (prev - 1 + filteredPhotos.length) % filteredPhotos.length
                    )
                  }
                  aria-label="Foto anterior"
                  className="absolute left-0 sm:left-2 z-10 w-11 h-11 rounded-full bg-[#131318]/90 border border-[rgba(250,246,239,0.18)] hover:border-[#f05a38] text-[#faf6ef] flex items-center justify-center cursor-pointer transition-colors"
                >
                  <ChevronLeft size={20} strokeWidth={ICON_STROKE} />
                </button>
              )}

              <motion.img
                key={filteredPhotos[lightboxIndex].id}
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.24, ease: EASE_OUT_FLUID }}
                src={filteredPhotos[lightboxIndex].image_url}
                alt={filteredPhotos[lightboxIndex].title || ''}
                className="max-h-[74vh] max-w-full rounded-2xl object-contain border border-[rgba(250,246,239,0.12)]"
              />

              {filteredPhotos.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIndex((prev) => (prev === null ? 0 : (prev + 1) % filteredPhotos.length))
                  }
                  aria-label="Siguiente foto"
                  className="absolute right-0 sm:right-2 z-10 w-11 h-11 rounded-full bg-[#131318]/90 border border-[rgba(250,246,239,0.18)] hover:border-[#f05a38] text-[#faf6ef] flex items-center justify-center cursor-pointer transition-colors"
                >
                  <ChevronRight size={20} strokeWidth={ICON_STROKE} />
                </button>
              )}
            </div>

            <div className="max-w-6xl w-full mx-auto text-center space-y-1">
              {filteredPhotos[lightboxIndex].title && (
                <div className="lion-title text-xl">{filteredPhotos[lightboxIndex].title}</div>
              )}
              {filteredPhotos[lightboxIndex].caption && (
                <p className="text-sm text-[#b3ada3]">{filteredPhotos[lightboxIndex].caption}</p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from 'framer-motion';
import {
  ArrowUp,
  ArrowUpRight,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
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
  createBandHubSignature,
  DEFAULT_ALBUM_COVER,
  DEFAULT_BAND_PROFILE,
  DEFAULT_HERO_IMAGE,
  formatSecondsToMMSS,
  getAutoVideoThumbnail,
  getEmbedVideoUrl,
  loadBandHubData,
  readCachedBandHubSnapshot,
  subscribeBandHubRealtime,
} from '../services/bandContentService';
import { useBandAudioPlayer } from '../hooks/useBandAudioPlayer';
import type {
  BandAlbum,
  BandEvent,
  BandHubPayload,
  BandPhoto,
  BandProfile,
  BandVideo,
} from '../types/bandContent';
import {
  AcousticDeckCanvas,
  EASE_OUT_FLUID,
  EditorialChapterHeader,
  EqBars,
  ICON_STROKE,
  LionCrestMark,
  LionPillButton,
  LionPillLink,
  MagneticAction,
  RevealOnScroll,
  ScrollProgressSpine,
  ShowCountdownTelemetry,
  SPRING_UI,
  VelocityMarqueeRibbon,
} from '../components/lanacion/LionPrimitives';
import { AlbumCollectionSection } from '../components/lanacion/AlbumCollectionSection';
import {
  clampUnitProgress,
  formatCatalogNumber,
  parseConcertDateParts,
  splitArenaHeadline,
} from '../components/lanacion/lanacionUtils';
import '../styles/laNacionDelLeon.css';

const NAV_ITEMS = [
  { id: 'musica', href: '#musica', label: 'Música' },
  { id: 'videos', href: '#videos', label: 'Videos' },
  { id: 'gira', href: '#gira', label: 'Gira' },
  { id: 'fotos', href: '#fotos', label: 'Fotos' },
  { id: 'banda', href: '#banda', label: 'La Banda' },
  { id: 'contacto', href: '#contacto', label: 'Contacto' },
] as const;

const PENDING_BAND_PROFILE: BandProfile = {
  ...DEFAULT_BAND_PROFILE,
  hero_image_url: '',
  hero_video_url: '',
  featured_album_id: '',
};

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

  const [initialSnapshot] = useState<BandHubPayload | null>(() => readCachedBandHubSnapshot());
  const [hasResolvedData, setHasResolvedData] = useState<boolean>(() => initialSnapshot !== null);
  const [loading, setLoading] = useState<boolean>(() => initialSnapshot === null);
  const [profile, setProfile] = useState<BandProfile>(
    () => initialSnapshot?.profile ?? PENDING_BAND_PROFILE
  );
  const [albums, setAlbums] = useState<BandAlbum[]>(() => initialSnapshot?.albums ?? []);
  const [videos, setVideos] = useState<BandVideo[]>(() => initialSnapshot?.videos ?? []);
  const [photos, setPhotos] = useState<BandPhoto[]>(() => initialSnapshot?.photos ?? []);
  const [events, setEvents] = useState<BandEvent[]>(() => initialSnapshot?.events ?? []);
  const [decodedHeroUrl, setDecodedHeroUrl] = useState<string>(
    () => initialSnapshot?.profile.hero_image_url || ''
  );

  const lastSignatureRef = useRef<string>(
    initialSnapshot ? createBandHubSignature(initialSnapshot) : ''
  );
  const isFetchingRemoteRef = useRef(false);

  // Navigation, Video Vault, Gallery, Lineup & Contact UI state
  const [isScrolled, setIsScrolled] = useState(false);
  const [activeSection, setActiveSection] = useState<string>('');
  const [showFloatingPlayer, setShowFloatingPlayer] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [videoCategoryFilter, setVideoCategoryFilter] = useState<string>('TODOS');
  const [previewVideoId, setPreviewVideoId] = useState<string | null>(null);
  const [selectedVideoModal, setSelectedVideoModal] = useState<BandVideo | null>(null);

  const [photoFilter, setPhotoFilter] = useState<string>('TODAS');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [lightboxDir, setLightboxDir] = useState<number>(1);

  const [hoveredTourEvent, setHoveredTourEvent] = useState<BandEvent | null>(null);
  const [activeMemberIdx, setActiveMemberIdx] = useState<number>(0);

  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterError, setNewsletterError] = useState('');
  const [newsletterDone, setNewsletterDone] = useState(false);
  const [copiedBooking, setCopiedBooking] = useState(false);

  const heroRef = useRef<HTMLElement | null>(null);
  const topSentinelRef = useRef<HTMLDivElement | null>(null);

  // Smooth spring-damped tour stage pass cursor preview
  const tourCursorX = useMotionValue(-300);
  const tourCursorY = useMotionValue(-300);
  const smoothTourX = useSpring(tourCursorX, { stiffness: 320, damping: 28, mass: 0.45 });
  const smoothTourY = useSpring(tourCursorY, { stiffness: 320, damping: 28, mass: 0.45 });

  // Multi-layer Hero Scroll Parallax
  const { scrollYProgress: heroScrollProgress } = useScroll({
    target: heroRef,
    offset: ['start start', 'end start'],
  });
  const smoothHeroScroll = useSpring(heroScrollProgress, {
    stiffness: 180,
    damping: 30,
    restDelta: 0.001,
  });
  const heroBgY = useTransform(
    smoothHeroScroll,
    [0, 1],
    reduceMotion ? ['0%', '0%'] : ['0%', '16%']
  );
  const heroBgScale = useTransform(
    smoothHeroScroll,
    [0, 1],
    reduceMotion ? [1, 1] : [1.0, 1.09]
  );
  const heroHeadlineY = useTransform(
    smoothHeroScroll,
    [0, 1],
    reduceMotion ? ['0px', '0px'] : ['0px', '42px']
  );
  const heroHeadlineOpacity = useTransform(
    smoothHeroScroll,
    [0, 0.72, 1],
    reduceMotion ? [1, 1, 1] : [1, 0.5, 0.15]
  );

  // Document title for public visitors
  useEffect(() => {
    const prevTitle = document.title;
    document.title = `${profile.band_name || 'La Nación del León'} · Sitio Oficial`;
    return () => {
      document.title = prevTitle;
    };
  }, [profile.band_name]);

  // Apply resolved data (from local snapshot, BroadcastChannel, or Supabase) without visual jitter
  const applyBandPayload = useCallback((data: BandHubPayload) => {
    setHasResolvedData(true);
    setLoading(false);
    const nextSignature = createBandHubSignature(data);
    if (nextSignature === lastSignatureRef.current) return;
    lastSignatureRef.current = nextSignature;
    setProfile(data.profile);
    setAlbums(data.albums);
    setVideos(data.videos);
    setPhotos(data.photos);
    setEvents(data.events);
    setPreviewVideoId((prev) =>
      prev && data.videos.some((video) => video.id === prev) ? prev : null
    );
    setLightboxIndex((prev) =>
      prev !== null && prev >= data.photos.length ? null : prev
    );
  }, []);

  // Fetch initial data & subscribe to instant same-browser + Supabase Realtime updates
  useEffect(() => {
    let active = true;

    const refreshFromRemote = async () => {
      if (isFetchingRemoteRef.current) return;
      isFetchingRemoteRef.current = true;
      try {
        const data = await loadBandHubData();
        if (active) applyBandPayload(data);
      } catch {
        if (active) {
          setHasResolvedData(true);
          setLoading(false);
        }
      } finally {
        isFetchingRemoteRef.current = false;
      }
    };

    void refreshFromRemote();

    const unsubscribeRealtime = subscribeBandHubRealtime({
      onSnapshot: (snapshot) => {
        if (active) applyBandPayload(snapshot);
      },
      onRemoteChange: () => {
        if (active) void refreshFromRemote();
      },
    });

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshFromRemote();
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    const pollInterval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshFromRemote();
      }
    }, 12000);

    return () => {
      active = false;
      unsubscribeRealtime();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.clearInterval(pollInterval);
    };
  }, [applyBandPayload]);

  // Lock body scroll while fullscreen menu, modal, or lightbox is open
  useEffect(() => {
    if (!mobileMenuOpen && !selectedVideoModal && lightboxIndex === null) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [mobileMenuOpen, selectedVideoModal, lightboxIndex]);

  // Observe top sentinel for header elevation
  useEffect(() => {
    const sentinel = topSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => setIsScrolled(!entries[0].isIntersecting),
      { threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  // Observe Hero exit for floating mini-player dock
  useEffect(() => {
    const hero = heroRef.current;
    if (!hero || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => setShowFloatingPlayer(!entries[0].isIntersecting),
      { threshold: 0.08 }
    );
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

  // Active section spy for navigation capsule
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

  // Resolve featured album for hero player
  const featuredAlbum = useMemo<BandAlbum | null>(() => {
    if (albums.length === 0) return null;
    if (profile.featured_album_id) {
      const found = albums.find((a) => a.id === profile.featured_album_id);
      if (found) return found;
    }
    return albums[0];
  }, [albums, profile.featured_album_id]);

  const player = useBandAudioPlayer(featuredAlbum, albums);

  const heroImage = !hasResolvedData ? '' : profile.hero_image_url || DEFAULT_HERO_IMAGE;
  const activeCover = !hasResolvedData
    ? ''
    : player.activeAlbum?.cover_url || featuredAlbum?.cover_url || DEFAULT_ALBUM_COVER;

  // Preload hero image cleanly before painting so cold loads never flash temporary stock photos
  // and live CMS hero replacements keep showing the previous frame until decoded
  useEffect(() => {
    if (!heroImage || decodedHeroUrl === heroImage) return;
    let active = true;
    const preload = new Image();
    preload.decoding = 'async';
    const commit = () => {
      if (active) setDecodedHeroUrl(heroImage);
    };
    preload.onload = commit;
    preload.onerror = commit;
    preload.src = heroImage;
    if (preload.complete) {
      commit();
    }
    return () => {
      active = false;
    };
  }, [heroImage, decodedHeroUrl]);
  const progressScale = clampUnitProgress(player.currentTime, player.duration);
  const [heroLine1, heroLine2] = splitArenaHeadline(profile.hero_title);
  const bookingMailHref = `mailto:${profile.booking_email}?subject=${encodeURIComponent(
    `Contratación Internacional · ${profile.band_name}`
  )}`;

  // Next upcoming show
  const nextShow = useMemo<BandEvent | null>(() => {
    if (events.length === 0) return null;
    const now = Date.now();
    const upcoming = events.find((ev) => new Date(ev.event_date).getTime() > now);
    return upcoming || events[0];
  }, [events]);

  // Video vault filtering
  const videoCategories = useMemo(() => {
    const cats = Array.from(
      new Set(videos.map((v) => (v.category || 'En Vivo').toUpperCase()))
    );
    return ['TODOS', ...cats];
  }, [videos]);

  const filteredVideos = useMemo(() => {
    if (videoCategoryFilter === 'TODOS') return videos;
    return videos.filter(
      (v) => (v.category || 'En Vivo').toUpperCase() === videoCategoryFilter
    );
  }, [videos, videoCategoryFilter]);

  const stageVideo = useMemo<BandVideo | null>(() => {
    if (filteredVideos.length === 0) return null;
    if (previewVideoId) {
      const found = filteredVideos.find((v) => v.id === previewVideoId);
      if (found) return found;
    }
    return filteredVideos.find((v) => v.is_featured) || filteredVideos[0];
  }, [filteredVideos, previewVideoId]);

  // Photo gallery filtering (never paints temporary placeholders while remote data is loading)
  const displayPhotos = useMemo<BandPhoto[]>(() => {
    if (!hasResolvedData) return [];
    if (photos.length > 0) return photos;
    return [
      {
        id: 'archival-stage-01',
        band_slug: profile.band_slug,
        title: `${profile.band_name} · Escenario Principal`,
        caption: 'Luz cálida de tungsteno y descarga en directo desde tarima.',
        category: 'En Vivo',
        image_url: heroImage || DEFAULT_HERO_IMAGE,
        sort_order: 1,
      },
      {
        id: 'archival-studio-02',
        band_slug: profile.band_slug,
        title: 'Emblema · El León en Sombra',
        caption: 'Identidad visual oficial de archivo y prensa.',
        category: 'Prensa',
        image_url: DEFAULT_ALBUM_COVER,
        sort_order: 2,
      },
    ];
  }, [hasResolvedData, photos, profile.band_slug, profile.band_name, heroImage]);

  const photoCategories = useMemo(() => {
    const cats = Array.from(
      new Set(displayPhotos.map((p) => (p.category || 'En Vivo').toUpperCase()))
    );
    return ['TODAS', ...cats];
  }, [displayPhotos]);

  const filteredPhotos = useMemo(() => {
    if (photoFilter === 'TODAS') return displayPhotos;
    return displayPhotos.filter(
      (p) => (p.category || 'En Vivo').toUpperCase() === photoFilter
    );
  }, [displayPhotos, photoFilter]);

  // Keyboard navigation for modal & lightbox
  useEffect(() => {
    if (lightboxIndex === null && !selectedVideoModal && !mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIndex(null);
        setSelectedVideoModal(null);
        setMobileMenuOpen(false);
      } else if (lightboxIndex !== null && filteredPhotos.length > 0) {
        if (e.key === 'ArrowRight') {
          setLightboxDir(1);
          setLightboxIndex((prev) =>
            prev === null ? 0 : (prev + 1) % filteredPhotos.length
          );
        } else if (e.key === 'ArrowLeft') {
          setLightboxDir(-1);
          setLightboxIndex((prev) =>
            prev === null
              ? 0
              : (prev - 1 + filteredPhotos.length) % filteredPhotos.length
          );
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIndex, selectedVideoModal, mobileMenuOpen, filteredPhotos.length]);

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
        const dp = parseConcertDateParts(ev.event_date);
        return `${dp.day} ${dp.month} · ${ev.city.toUpperCase()} — ${ev.venue.toUpperCase()}`;
      });
    }
    return [
      `${profile.band_name.toUpperCase()} · ON THE ROAD`,
      'DISCOGRAFÍA & EDICIONES DE ESTUDIO',
      'THE VIDEO VAULT · SESIONES EN VIVO',
      `BOOKING · ${profile.booking_email.toUpperCase()}`,
    ];
  }, [events, profile.band_name, profile.booking_email]);

  const handleHeroPlayAction = () => {
    if (player.activeTrack) {
      player.togglePlay();
    } else if (featuredAlbum && featuredAlbum.tracks.length > 0) {
      player.playTrack(featuredAlbum, 0);
    } else {
      document
        .getElementById('musica')
        ?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' });
    }
  };

  const openVideoModal = (video: BandVideo) => {
    player.pause();
    setSelectedVideoModal(video);
  };

  const handleTourPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (reduceMotion || e.pointerType === 'touch') return;
    tourCursorX.set(e.clientX + 24);
    tourCursorY.set(e.clientY - 72);
  };

  const handleCopyBookingEmail = async () => {
    try {
      await navigator.clipboard.writeText(profile.booking_email);
      setCopiedBooking(true);
      window.setTimeout(() => setCopiedBooking(false), 2500);
    } catch {
      window.location.href = bookingMailHref;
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
      <div
        ref={topSentinelRef}
        aria-hidden="true"
        className="absolute top-0 left-0 w-px h-8 pointer-events-none"
      />

      {/* Ambient 35mm film grain & desktop vertical progress spine */}
      <div className="lion-grain-fixed" aria-hidden="true" />
      <ScrollProgressSpine />

      <a
        href="#musica"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[90] focus:px-4 focus:py-2 focus:rounded-full focus:bg-[#c43214] focus:text-[#faf6ef] focus:text-xs focus:font-medium"
      >
        Ir al contenido principal
      </a>

      {/* =====================================================================
          HEADER · Floating Island Pill Bar
         ===================================================================== */}
      <header className="fixed top-3 inset-x-4 z-[75] pointer-events-none">
        <div
          data-scrolled={isScrolled ? 'true' : 'false'}
          className="lion-island-nav pointer-events-auto max-w-[1280px] mx-auto rounded-full h-[58px] px-3.5 sm:px-5 flex items-center justify-between gap-4"
        >
          <a
            href="#top"
            onClick={() => setMobileMenuOpen(false)}
            className="flex items-center gap-2.5 shrink-0 group pl-1"
          >
            <LionCrestMark className="w-8 h-8 transition-transform duration-300 group-hover:scale-105" />
            <span className="lion-display text-xl sm:text-2xl uppercase tracking-tight text-[#faf6ef] whitespace-nowrap">
              {profile.band_name}
            </span>
          </a>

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
                    isActive
                      ? 'text-[#faf6ef]'
                      : 'text-[#b7b0a6] hover:text-[#faf6ef]'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="lion-nav-pill"
                      transition={SPRING_UI}
                      className="absolute inset-0 rounded-full bg-[rgba(250,246,239,0.12)] border border-[rgba(250,246,239,0.16)]"
                    />
                  )}
                  <span className="relative z-10">{item.label}</span>
                </a>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleHeroPlayAction}
              className={`hidden sm:inline-flex items-center gap-2 h-9 px-3.5 rounded-full border text-[12px] font-medium whitespace-nowrap transition-colors duration-200 cursor-pointer active:scale-[0.98] ${
                player.isPlaying
                  ? 'bg-[#c43214] border-[rgba(250,246,239,0.22)] text-[#faf6ef]'
                  : 'bg-[rgba(250,246,239,0.06)] border-[rgba(250,246,239,0.14)] text-[#faf6ef] hover:bg-[rgba(250,246,239,0.12)]'
              }`}
              title={
                player.activeTrack
                  ? `Reproducir ${player.activeTrack.title}`
                  : 'Ir a discografía'
              }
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
              className="hidden md:inline-flex items-center gap-1.5 h-9 px-3 rounded-full border border-[rgba(250,246,239,0.12)] hover:border-[rgba(250,246,239,0.3)] text-[#b7b0a6] hover:text-[#faf6ef] text-[12px] font-medium whitespace-nowrap transition-colors"
              title="Administrar contenido en CMS"
            >
              <Settings2 size={13} strokeWidth={ICON_STROKE} />
              <span>CMS</span>
            </Link>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-label={mobileMenuOpen ? 'Cerrar menú' : 'Abrir menú'}
              className="lg:hidden relative w-10 h-10 rounded-full border border-[rgba(250,246,239,0.18)] bg-[rgba(250,246,239,0.05)] hover:border-[rgba(250,246,239,0.36)] transition-colors cursor-pointer shrink-0"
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

      {/* Fullscreen Frosted Menu Curtain */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.24, ease: EASE_OUT_FLUID }}
            className="lion-glass-overlay fixed inset-0 z-[65] flex flex-col justify-between px-6 pt-28 pb-10"
          >
            <nav className="flex flex-col gap-1 my-auto" aria-label="Menú móvil">
              {NAV_ITEMS.map((item, idx) => (
                <div
                  key={item.href}
                  className="overflow-hidden border-b border-[rgba(250,246,239,0.09)]"
                >
                  <motion.a
                    href={item.href}
                    initial={reduceMotion ? false : { y: '100%', opacity: 0 }}
                    animate={{ y: '0%', opacity: 1 }}
                    exit={{ y: '60%', opacity: 0 }}
                    transition={{
                      duration: 0.4,
                      delay: idx * 0.045,
                      ease: EASE_OUT_FLUID,
                    }}
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-baseline justify-between py-3.5 group"
                  >
                    <span className="lion-arena-section text-[clamp(2.2rem,9vw,3.6rem)] group-hover:text-[#f05a38] transition-colors">
                      {item.label}
                    </span>
                    <span className="lion-mono text-xs text-[#969087]">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                  </motion.a>
                </div>
              ))}
            </nav>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-6 border-t border-[rgba(250,246,239,0.12)]">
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
            ACT I · ARENA STAGE HERO + CAMPAIGN CONSOLE STRIP
           ===================================================================== */}
        <section
          ref={heroRef}
          className="lion-chapter-dark relative min-h-[100dvh] flex flex-col justify-between pt-24 overflow-hidden"
        >
          {/* Stage Backdrop with Shutter Entrance + Parallax */}
          <div className="absolute inset-0 z-0 overflow-hidden">
            <motion.div
              initial={reduceMotion ? false : { scale: 1.07, opacity: 0.72 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ duration: 0.9, ease: EASE_OUT_FLUID }}
              style={{ y: heroBgY, scale: heroBgScale }}
              className="w-full h-full will-change-transform bg-[#070606]"
            >
              {hasResolvedData && profile.hero_video_url ? (
                <video
                  key={profile.hero_video_url}
                  src={profile.hero_video_url}
                  poster={decodedHeroUrl || undefined}
                  autoPlay
                  loop
                  muted
                  playsInline
                  className="w-full h-full object-cover object-center opacity-80"
                />
              ) : decodedHeroUrl ? (
                <motion.img
                  key="hero-stage-photo"
                  initial={reduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.55, ease: EASE_OUT_FLUID }}
                  src={decodedHeroUrl}
                  alt={`Escenario en vivo de ${profile.band_name}`}
                  className="w-full h-full object-cover object-[74%_24%] sm:object-[68%_24%]"
                />
              ) : (
                <div className="w-full h-full bg-[#070606]" />
              )}
            </motion.div>

            {/* Atmospheric Tungsten & Dark Void Vignette */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'linear-gradient(180deg, rgba(7,6,6,0.72) 0%, rgba(7,6,6,0.18) 36%, rgba(7,6,6,0.76) 76%, #070606 100%), linear-gradient(90deg, rgba(7,6,6,0.94) 0%, rgba(7,6,6,0.68) 46%, rgba(7,6,6,0.14) 80%), radial-gradient(46% 58% at 88% 36%, rgba(229,138,53,0.14) 0%, rgba(196,50,20,0.12) 40%, transparent 74%)',
              }}
            />
          </div>

          {/* Arena Headline & Primary Actions */}
          <motion.div
            style={{ y: heroHeadlineY, opacity: heroHeadlineOpacity }}
            className="relative z-10 max-w-[1280px] mx-auto w-full px-4 sm:px-8 pt-6 pb-8 lg:pt-10 lg:pb-10 my-auto"
          >
            <div className="max-w-3xl space-y-6">
              <motion.div
                initial={reduceMotion ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, ease: EASE_OUT_FLUID }}
              >
                <span className="lion-eyebrow-pill">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#f05a38] animate-pulse" />
                  <span>{profile.hero_eyebrow}</span>
                </span>
              </motion.div>

              <h1 className="lion-arena-hero">
                <span className="block overflow-hidden pb-1">
                  <motion.span
                    className="block"
                    initial={reduceMotion ? false : { y: '105%' }}
                    animate={{ y: '0%' }}
                    transition={{
                      duration: 0.65,
                      delay: 0.05,
                      ease: EASE_OUT_FLUID,
                    }}
                  >
                    {heroLine1}
                  </motion.span>
                </span>
                {heroLine2 && (
                  <span className="block overflow-hidden pb-1">
                    <motion.span
                      className="block lion-stroke-word"
                      initial={reduceMotion ? false : { y: '105%' }}
                      animate={{ y: '0%' }}
                      transition={{
                        duration: 0.7,
                        delay: 0.12,
                        ease: EASE_OUT_FLUID,
                      }}
                    >
                      {heroLine2}
                    </motion.span>
                  </span>
                )}
              </h1>

              <motion.p
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.55,
                  delay: 0.2,
                  ease: EASE_OUT_FLUID,
                }}
                className="lion-serif-editorial text-xl sm:text-2xl text-[#e6e0d6] max-w-[46ch]"
              >
                {profile.hero_subtitle}
              </motion.p>

              <motion.div
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.55,
                  delay: 0.26,
                  ease: EASE_OUT_FLUID,
                }}
                className="flex flex-wrap items-center gap-3.5 pt-2"
              >
                <MagneticAction strength={8}>
                  <LionPillButton
                    variant="primary"
                    onClick={handleHeroPlayAction}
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
                    {player.isPlaying ? 'Pausar audio' : 'Escuchar ahora'}
                  </LionPillButton>
                </MagneticAction>

                <LionPillLink
                  variant="secondary"
                  href="#musica"
                  icon={<Disc3 size={14} strokeWidth={ICON_STROKE} />}
                >
                  Colección de álbumes
                </LionPillLink>

                <LionPillLink
                  variant="secondary"
                  href="#gira"
                  icon={<Calendar size={14} strokeWidth={ICON_STROKE} />}
                >
                  Gira en vivo
                </LionPillLink>
              </motion.div>
            </div>
          </motion.div>

          {/* Bottom Architectural Hairline Console Dock (Zero Heavy Nested Boxes) */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.65, delay: 0.3, ease: EASE_OUT_FLUID }}
            className="relative z-10 border-t border-[rgba(250,246,239,0.12)] bg-[#070606]/85 backdrop-blur-md"
          >
            <div className="max-w-[1280px] mx-auto px-4 sm:px-8 grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[rgba(250,246,239,0.12)]">
              {/* Left 8 cols: Master Out Deck */}
              <div className="lg:col-span-8 py-5 lg:pr-8 flex flex-col justify-between gap-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <button
                      type="button"
                      onClick={handleHeroPlayAction}
                      aria-label="Reproducir lanzamiento destacado"
                      className="relative w-14 h-14 rounded-lg overflow-hidden border border-[rgba(250,246,239,0.18)] bg-[#100e0e] shrink-0 group cursor-pointer"
                    >
                      {activeCover ? (
                        <img
                          src={activeCover}
                          alt={
                            player.activeAlbum?.title ||
                            featuredAlbum?.title ||
                            profile.band_name
                          }
                          className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                        />
                      ) : (
                        <div className="w-full h-full bg-[#181515] animate-pulse" />
                      )}
                      <span className="absolute inset-0 bg-[#070606]/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <Play
                          size={15}
                          strokeWidth={ICON_STROKE}
                          fill="currentColor"
                          className="text-[#faf6ef]"
                        />
                      </span>
                    </button>

                    <div className="min-w-0">
                      <div className="lion-mono text-[10px] tracking-[0.16em] text-[#f05a38] uppercase">
                        {player.isPlaying
                          ? 'MASTER OUT · SONANDO'
                          : 'MASTER OUT · LISTO'}
                        {player.activeTrack
                          ? ` // ${String(player.activeTrackIndex + 1).padStart(
                              2,
                              '0'
                            )}`
                          : ''}
                      </div>
                      <div className="lion-title text-lg sm:text-xl text-[#faf6ef] truncate mt-0.5">
                        {player.activeTrack
                          ? player.activeTrack.title
                          : loading
                            ? 'Cargando lanzamiento...'
                            : 'Catálogo listo en /#musica'}
                      </div>
                      <div className="text-xs text-[#969087] truncate">
                        {player.activeAlbum?.title ||
                          featuredAlbum?.title ||
                          profile.band_name}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                    <button
                      type="button"
                      onClick={player.prevTrack}
                      disabled={!player.activeTrack}
                      aria-label="Pista anterior"
                      className="w-9 h-9 rounded-full border border-[rgba(250,246,239,0.16)] hover:border-[rgba(250,246,239,0.38)] text-[#e6e0d6] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                    >
                      <SkipBack size={14} strokeWidth={ICON_STROKE} />
                    </button>
                    <button
                      type="button"
                      onClick={handleHeroPlayAction}
                      disabled={!player.activeTrack && !featuredAlbum}
                      aria-label={player.isPlaying ? 'Pausar' : 'Reproducir'}
                      className="w-11 h-11 rounded-full bg-[#c43214] hover:bg-[#d93b1a] active:scale-95 text-[#faf6ef] flex items-center justify-center transition-all disabled:opacity-35 cursor-pointer"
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
                      aria-label="Siguiente pista"
                      className="w-9 h-9 rounded-full border border-[rgba(250,246,239,0.16)] hover:border-[rgba(250,246,239,0.38)] text-[#e6e0d6] flex items-center justify-center transition-colors disabled:opacity-30 cursor-pointer"
                    >
                      <SkipForward size={14} strokeWidth={ICON_STROKE} />
                    </button>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <AcousticDeckCanvas
                    sampleFrequencyBins={player.sampleFrequencyBins}
                    isPlaying={player.isPlaying}
                  />

                  <div className="flex items-center gap-3">
                    <span className="lion-mono text-[11px] text-[#969087] w-10">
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
                        value={Math.min(
                          player.currentTime,
                          Math.max(player.duration, 1)
                        )}
                        onChange={(e) => player.seek(Number(e.target.value))}
                        disabled={!player.activeTrack}
                        className="lion-scrubber relative z-10 w-full !bg-transparent"
                        aria-label="Línea de tiempo"
                      />
                    </div>
                    <span className="lion-mono text-[11px] text-[#969087] w-10 text-right">
                      {player.duration > 0
                        ? formatSecondsToMMSS(player.duration)
                        : player.activeTrack?.duration || '0:00'}
                    </span>

                    <div className="hidden md:flex items-center gap-2 pl-3 border-l border-[rgba(250,246,239,0.1)]">
                      <button
                        type="button"
                        onClick={player.toggleMute}
                        aria-label={
                          player.isMuted ? 'Activar sonido' : 'Silenciar'
                        }
                        className="text-[#b7b0a6] hover:text-[#faf6ef] transition-colors cursor-pointer"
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
                        className="lion-scrubber w-20"
                        aria-label="Volumen"
                      />
                    </div>
                  </div>
                </div>

                {player.error && (
                  <p className="text-xs text-[#f05a38]">{player.error}</p>
                )}
              </div>

              {/* Right 4 cols: Next Concert Spotlight */}
              <div className="lg:col-span-4 py-5 lg:pl-8 flex flex-col justify-between gap-4">
                {nextShow ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="lion-tag">Próximo show</span>
                      <span className="lion-mono text-[10px] text-[#969087] truncate">
                        {nextShow.event_type || 'LIVE'}
                      </span>
                    </div>
                    <a
                      href={nextShow.ticket_url || '#gira'}
                      target={nextShow.ticket_url ? '_blank' : undefined}
                      rel={nextShow.ticket_url ? 'noreferrer' : undefined}
                      className="group block"
                    >
                      <div className="lion-mono text-xs text-[#f05a38]">
                        {parseConcertDateParts(nextShow.event_date).day}{' '}
                        {parseConcertDateParts(nextShow.event_date).month}{' '}
                        {parseConcertDateParts(nextShow.event_date).year}
                      </div>
                      <div className="lion-arena-section text-3xl text-[#faf6ef] mt-1 group-hover:text-[#f05a38] transition-colors">
                        {nextShow.city}
                      </div>
                      <div className="text-xs text-[#969087] truncate mt-0.5">
                        {nextShow.venue}
                      </div>
                    </a>
                    <ShowCountdownTelemetry eventDate={nextShow.event_date} />
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="lion-tag lion-tag-muted">Tour 2026</span>
                      <span className="lion-mono text-[10px] text-[#969087]">
                        BOOKING
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      <div className="lion-arena-section text-3xl text-[#faf6ef]">
                        Fechas abiertas
                      </div>
                      <p className="text-xs text-[#b7b0a6] leading-relaxed">
                        Agenda conciertos, festivales y eventos privados directamente con la banda.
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
              </div>
            </div>
          </motion.div>

          {/* Velocity-Reactive Tour Marquee Ribbon */}
          <VelocityMarqueeRibbon items={tickerItems} badgeLabel="EN GIRA" />
        </section>

        {/* =====================================================================
            ACT II · #musica — U2-Inspired Warm Paper Discography Collection
           ===================================================================== */}
        <AlbumCollectionSection
          albums={albums}
          loading={loading}
          player={player}
          bandName={profile.band_name}
          bookingEmail={profile.booking_email}
          socialLinks={socialLinks}
          isAuthenticated={Boolean(session)}
          defaultCover={DEFAULT_ALBUM_COVER}
        />

        {/* =====================================================================
            ACT III · #videos — "The Video Vault" Widescreen Cinema Stage
           ===================================================================== */}
        <section
          id="videos"
          className="lion-chapter-dark py-24 lg:py-36 px-4 sm:px-8"
        >
          <div className="max-w-[1280px] mx-auto space-y-12">
            <EditorialChapterHeader
              tone="dark"
              indexLabel="02 // THE VIDEO VAULT · REGISTRO AUDIOVISUAL"
              title="SESIONES &"
              accentWord="DIRECTOS"
              serifSubtitle="Videoclips oficiales, sesiones en vivo a múltiples cámaras y ensayos sin editar."
              rightSlot={
                videos.length > 1 ? (
                  <div className="flex flex-wrap gap-2">
                    {videoCategories.map((cat) => {
                      const active = videoCategoryFilter === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => {
                            setVideoCategoryFilter(cat);
                            setPreviewVideoId(null);
                          }}
                          className={`relative px-4 py-2 rounded-full lion-mono text-[10px] tracking-[0.14em] uppercase transition-colors cursor-pointer ${
                            active
                              ? 'text-[#faf6ef]'
                              : 'border border-[rgba(250,246,239,0.14)] text-[#b7b0a6] hover:text-[#faf6ef]'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="lion-video-filter"
                              transition={SPRING_UI}
                              className="absolute inset-0 rounded-full bg-[#c43214]"
                            />
                          )}
                          <span className="relative z-10">{cat}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : undefined
              }
            />

            {!hasResolvedData ? (
              <div className="rounded-2xl overflow-hidden border border-[rgba(250,246,239,0.1)] aspect-video lg:aspect-[21/9] min-h-[300px] bg-[#100e0e] animate-pulse" />
            ) : !stageVideo ? (
              <RevealOnScroll>
                <div className="relative rounded-2xl overflow-hidden border border-[rgba(250,246,239,0.14)] aspect-video lg:aspect-[21/9] min-h-[300px] bg-[#100e0e] flex items-end">
                  {(decodedHeroUrl || heroImage) && (
                    <img
                      src={decodedHeroUrl || heroImage}
                      alt={`Escenario audiovisual de ${profile.band_name}`}
                      className="absolute inset-0 w-full h-full object-cover opacity-45"
                    />
                  )}
                  <div
                    className="absolute inset-0"
                    style={{
                      background:
                        'linear-gradient(180deg, rgba(7,6,6,0.25) 0%, rgba(7,6,6,0.92) 100%)',
                    }}
                  />
                  <div className="relative z-10 p-7 sm:p-10 w-full flex flex-col md:flex-row md:items-end justify-between gap-6">
                    <div className="space-y-2 max-w-xl">
                      <span className="lion-tag">ESTRENO PRÓXIMAMENTE</span>
                      <h3 className="lion-arena-section text-3xl sm:text-4xl text-[#faf6ef]">
                        ARCHIVO AUDIOVISUAL EN PRODUCCIÓN
                      </h3>
                      <p className="lion-body text-sm">
                        Sube archivos MP4/WebM o enlaza videoclips de YouTube o Vimeo desde el panel CMS para estrenar en pantalla widescreen.
                      </p>
                    </div>
                    {profile.youtube_url ? (
                      <LionPillLink
                        variant="primary"
                        href={profile.youtube_url}
                        target="_blank"
                        rel="noreferrer"
                        icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                      >
                        Canal de YouTube
                      </LionPillLink>
                    ) : session ? (
                      <LionPillLink
                        variant="primary"
                        to="/nacion-cms"
                        icon={<Film size={14} strokeWidth={ICON_STROKE} />}
                      >
                        Subir primer video
                      </LionPillLink>
                    ) : null}
                  </div>
                </div>
              </RevealOnScroll>
            ) : (
              <div className="space-y-8">
                {/* Main Cinema Stage Frame */}
                <RevealOnScroll>
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={stageVideo.id}
                      initial={reduceMotion ? false : { opacity: 0.72, scale: 0.99 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0.6 }}
                      transition={{ duration: 0.32, ease: EASE_OUT_FLUID }}
                      className="relative rounded-2xl overflow-hidden border border-[rgba(250,246,239,0.16)] bg-[#0b0a0c]"
                    >
                      <button
                        type="button"
                        onClick={() => openVideoModal(stageVideo)}
                        className="relative w-full aspect-video lg:aspect-[21/9] min-h-[290px] block text-left group cursor-pointer"
                      >
                        <img
                          src={
                            stageVideo.thumbnail_url ||
                            getAutoVideoThumbnail(stageVideo.video_url, heroImage)
                          }
                          alt={stageVideo.title}
                          className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.035]"
                        />
                        <div
                          className="absolute inset-0 pointer-events-none"
                          style={{
                            background:
                              'linear-gradient(180deg, rgba(7,6,6,0.22) 0%, rgba(7,6,6,0.38) 50%, rgba(7,6,6,0.94) 100%)',
                          }}
                        />

                        {/* Anamorphic Viewfinder Corners */}
                        <span className="absolute top-5 left-5 w-5 h-5 border-t border-l border-[rgba(250,246,239,0.45)] pointer-events-none" />
                        <span className="absolute top-5 right-5 w-5 h-5 border-t border-r border-[rgba(250,246,239,0.45)] pointer-events-none" />

                        <div className="absolute top-5 left-12 flex items-center gap-2">
                          <span className="lion-tag">
                            {stageVideo.category || 'DESTACADO'}
                          </span>
                          {stageVideo.duration && (
                            <span className="lion-tag lion-tag-muted">
                              {stageVideo.duration}
                            </span>
                          )}
                        </div>

                        {/* Magnetic Play Orb */}
                        <div className="absolute inset-0 flex items-center justify-center">
                          <MagneticAction strength={10}>
                            <span className="w-20 h-20 rounded-full border border-[rgba(250,246,239,0.5)] bg-[#070606]/70 group-hover:bg-[#c43214] group-hover:border-[#c43214] text-[#faf6ef] flex items-center justify-center transition-all duration-300 group-hover:scale-105 shadow-[0_20px_50px_rgba(0,0,0,0.8)]">
                              <Play
                                size={26}
                                strokeWidth={ICON_STROKE}
                                fill="currentColor"
                                className="ml-1"
                              />
                            </span>
                          </MagneticAction>
                        </div>

                        <div className="absolute bottom-6 inset-x-6 sm:inset-x-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                          <div className="space-y-2">
                            <h3 className="lion-arena-section text-3xl sm:text-5xl text-[#faf6ef]">
                              {stageVideo.title}
                            </h3>
                            {stageVideo.description && (
                              <p className="text-sm text-[#e6e0d6]/85 max-w-2xl line-clamp-2">
                                {stageVideo.description}
                              </p>
                            )}
                          </div>
                          <span className="lion-mono text-[11px] uppercase tracking-[0.16em] text-[#faf6ef] group-hover:text-[#f05a38] transition-colors shrink-0">
                            Ver en pantalla completa ↗
                          </span>
                        </div>
                      </button>
                    </motion.div>
                  </AnimatePresence>
                </RevealOnScroll>

                {/* Numbered Film-Reel Strip */}
                {filteredVideos.length > 1 && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2">
                    {filteredVideos.map((vid, idx) => {
                      const isOnStage = vid.id === stageVideo.id;
                      return (
                        <div
                          key={vid.id}
                          className="group border-t border-[rgba(250,246,239,0.14)] pt-4 space-y-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="lion-mono text-[10px] tracking-[0.14em] text-[#f05a38]">
                              {formatCatalogNumber(idx, 'REEL')} ·{' '}
                              {(vid.category || 'LIVE').toUpperCase()}
                            </span>
                            {vid.duration && (
                              <span className="lion-mono text-[10px] text-[#969087]">
                                {vid.duration}
                              </span>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => setPreviewVideoId(vid.id)}
                            className="relative aspect-video w-full rounded-xl overflow-hidden bg-[#100e10] border border-[rgba(250,246,239,0.12)] block cursor-pointer"
                          >
                            <img
                              src={
                                vid.thumbnail_url ||
                                getAutoVideoThumbnail(vid.video_url, heroImage)
                              }
                              alt={vid.title}
                              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                            />
                            <div className="absolute inset-0 bg-[#070606]/35 group-hover:bg-[#070606]/10 transition-colors flex items-center justify-center">
                              <span className="w-10 h-10 rounded-full border border-[rgba(250,246,239,0.5)] bg-[#070606]/70 group-hover:bg-[#c43214] text-[#faf6ef] flex items-center justify-center transition-colors">
                                <Play
                                  size={14}
                                  strokeWidth={ICON_STROKE}
                                  fill="currentColor"
                                  className="ml-0.5"
                                />
                              </span>
                            </div>
                          </button>

                          <div className="flex items-center justify-between gap-3">
                            <button
                              type="button"
                              onClick={() => openVideoModal(vid)}
                              className="lion-title text-lg text-left truncate hover:text-[#f05a38] transition-colors cursor-pointer"
                            >
                              {vid.title}
                            </button>
                            <button
                              type="button"
                              onClick={() => openVideoModal(vid)}
                              aria-label={`Abrir ${vid.title}`}
                              className="text-[#969087] hover:text-[#faf6ef] transition-colors shrink-0 cursor-pointer"
                            >
                              <ArrowUpRight size={15} strokeWidth={ICON_STROKE} />
                            </button>
                          </div>

                          <div className="h-[2px] w-full bg-[rgba(250,246,239,0.08)] relative overflow-hidden">
                            {isOnStage && (
                              <motion.div
                                layoutId="lion-active-reel-line"
                                transition={SPRING_UI}
                                className="absolute inset-0 bg-[#f05a38]"
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* =====================================================================
            ACT IV · #gira — "On The Road" Arena Itinerary + Floating Stage Pass
           ===================================================================== */}
        <section
          id="gira"
          className="lion-chapter-dark py-24 lg:py-36 px-4 sm:px-8 border-t border-[rgba(250,246,239,0.08)] relative"
          onPointerMove={handleTourPointerMove}
          onMouseLeave={() => setHoveredTourEvent(null)}
        >
          {/* Floating Spring-Damped Tour Stage Preview (Desktop non-touch only) */}
          <AnimatePresence>
            {hoveredTourEvent && !reduceMotion && (
              <motion.div
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.92 }}
                transition={{ duration: 0.18, ease: EASE_OUT_FLUID }}
                style={{
                  x: smoothTourX,
                  y: smoothTourY,
                }}
                className="hidden lg:block fixed top-0 left-0 z-50 w-64 pointer-events-none rounded-xl overflow-hidden border border-[rgba(250,246,239,0.22)] bg-[#100e10] shadow-[0_24px_54px_rgba(0,0,0,0.88)]"
                aria-hidden="true"
              >
                <div className="relative aspect-[16/10] bg-[#070606]">
                  {(decodedHeroUrl || heroImage) && (
                    <img
                      src={decodedHeroUrl || heroImage}
                      alt=""
                      className="w-full h-full object-cover opacity-80"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#070606] via-transparent to-transparent" />
                  <span className="absolute top-2.5 left-2.5 lion-tag">
                    {hoveredTourEvent.event_type || 'ARENA'}
                  </span>
                </div>
                <div className="p-3 space-y-0.5">
                  <div className="lion-mono text-[10px] text-[#f05a38]">
                    {parseConcertDateParts(hoveredTourEvent.event_date).day}{' '}
                    {parseConcertDateParts(hoveredTourEvent.event_date).month} ·{' '}
                    {hoveredTourEvent.status}
                  </div>
                  <div className="lion-title text-base text-[#faf6ef] truncate">
                    {hoveredTourEvent.city}
                  </div>
                  <div className="text-[11px] text-[#969087] truncate">
                    {hoveredTourEvent.venue}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="max-w-[1280px] mx-auto space-y-12">
            <EditorialChapterHeader
              tone="dark"
              indexLabel="03 // ON THE ROAD · FECHAS EN VIVO"
              title="RUTA DE"
              accentWord="CONCIERTOS"
              serifSubtitle="Recintos, festivales y descargas en directo. Selecciona tu ciudad para entradas."
              rightSlot={
                <LionPillLink
                  variant="secondary"
                  href={bookingMailHref}
                  icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                >
                  Contratar show
                </LionPillLink>
              }
            />

            {events.length === 0 ? (
              <RevealOnScroll>
                <div className="border-y border-[rgba(250,246,239,0.14)] py-16 px-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-8">
                  <div className="space-y-2.5 max-w-xl">
                    <span className="lion-mono text-xs tracking-[0.16em] text-[#f05a38] uppercase">
                      GIRA INTERNACIONAL · PRÓXIMAMENTE
                    </span>
                    <h3 className="lion-arena-section text-3xl sm:text-4xl text-[#faf6ef]">
                      NUEVAS FECHAS EN ANUNCIO
                    </h3>
                    <p className="lion-body text-sm">
                      Estamos cerrando recintos para la temporada en curso. Promotores y festivales pueden solicitar fechas directamente o publicar shows en el CMS.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-3 shrink-0">
                    <LionPillLink
                      variant="primary"
                      href={bookingMailHref}
                      icon={<Mail size={14} strokeWidth={ICON_STROKE} />}
                    >
                      Solicitar fecha
                    </LionPillLink>
                    {session && (
                      <LionPillLink
                        variant="secondary"
                        to="/nacion-cms"
                        icon={<Calendar size={14} strokeWidth={ICON_STROKE} />}
                      >
                        Agregar en CMS
                      </LionPillLink>
                    )}
                  </div>
                </div>
              </RevealOnScroll>
            ) : (
              <div className="border-y border-[rgba(250,246,239,0.14)] divide-y divide-[rgba(250,246,239,0.1)]">
                {events.map((ev, idx) => {
                  const dp = parseConcertDateParts(ev.event_date);
                  const isSoldOut = ev.status.toUpperCase().includes('AGOTADO');
                  return (
                    <RevealOnScroll key={ev.id} delay={Math.min(idx * 0.04, 0.2)}>
                      <div
                        onMouseEnter={() => setHoveredTourEvent(ev)}
                        onMouseLeave={() =>
                          setHoveredTourEvent((prev) =>
                            prev?.id === ev.id ? null : prev
                          )
                        }
                        className="group py-7 px-2 sm:px-5 flex flex-col md:flex-row md:items-center justify-between gap-6 transition-colors duration-200 hover:bg-[rgba(250,246,239,0.03)]"
                      >
                        <div className="flex items-start sm:items-center gap-6 sm:gap-10">
                          <div className="w-24 shrink-0">
                            <div className="lion-arena-section text-4xl sm:text-5xl text-[#f05a38] leading-none">
                              {dp.day}
                            </div>
                            <div className="lion-mono text-[11px] text-[#969087] mt-1.5">
                              {dp.month} {dp.year}
                              {dp.time ? ` · ${dp.time}` : ''}
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-baseline gap-3">
                              <span className="lion-mono text-xs text-[#f05a38] opacity-0 -translate-x-2 group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-300">
                                //
                              </span>
                              <div className="lion-arena-section text-2xl sm:text-4xl text-[#faf6ef] group-hover:translate-x-1 transition-transform duration-300">
                                {ev.city}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5 text-sm text-[#b7b0a6]">
                              <span className="font-medium text-[#e6e0d6]">
                                {ev.venue}
                              </span>
                              <span className="lion-mono text-[10px] text-[#969087]">
                                //
                              </span>
                              <span
                                className={`lion-tag ${
                                  isSoldOut ? 'lion-tag-muted opacity-65' : ''
                                }`}
                              >
                                {ev.status}
                              </span>
                              {ev.notes && (
                                <span className="text-xs text-[#969087]">
                                  ({ev.notes})
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0">
                          {isSoldOut ? (
                            <span className="lion-mono text-[11px] uppercase tracking-[0.16em] text-[#969087] px-5 py-2.5 rounded-full border border-[rgba(250,246,239,0.12)] inline-block">
                              Agotado
                            </span>
                          ) : ev.ticket_url ? (
                            <LionPillLink
                              variant="secondary"
                              href={ev.ticket_url}
                              target="_blank"
                              rel="noreferrer"
                              icon={
                                <ArrowUpRight
                                  size={14}
                                  strokeWidth={ICON_STROKE}
                                />
                              }
                            >
                              Entradas
                            </LionPillLink>
                          ) : (
                            <LionPillLink
                              variant="secondary"
                              href={`mailto:${profile.booking_email}?subject=${encodeURIComponent(
                                `Entradas ${ev.city} - ${ev.venue}`
                              )}`}
                              icon={
                                <ArrowUpRight
                                  size={14}
                                  strokeWidth={ICON_STROKE}
                                />
                              }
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
            ACT V · #fotos — 35mm Documentary Contact-Sheet Archive
           ===================================================================== */}
        <section
          id="fotos"
          className="lion-chapter-dark py-24 lg:py-36 px-4 sm:px-8 border-t border-[rgba(250,246,239,0.08)]"
        >
          <div className="max-w-[1280px] mx-auto space-y-12">
            <EditorialChapterHeader
              tone="dark"
              indexLabel="04 // ARCHIVO 35MM · GALERÍA DE ESCENARIO"
              title="ARCHIVO"
              accentWord="VISUAL"
              serifSubtitle="Fotografía documental en vivo, ensayos nocturnos y retratos analógicos."
              rightSlot={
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
                            : 'border border-[rgba(250,246,239,0.14)] bg-[#100e10] text-[#b7b0a6] hover:text-[#faf6ef]'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="active-photo-filter"
                            transition={SPRING_UI}
                            className="absolute inset-0 rounded-full bg-[#c43214]"
                          />
                        )}
                        <span className="relative z-10">{cat}</span>
                      </button>
                    );
                  })}
                </div>
              }
            />

            <motion.div layout className="grid grid-cols-1 md:grid-cols-12 gap-5">
              {!hasResolvedData ? (
                <>
                  <div className="col-span-1 md:col-span-7 aspect-[4/3] md:aspect-[16/11] rounded-2xl bg-[#100e10] border border-[rgba(250,246,239,0.08)] animate-pulse" />
                  <div className="col-span-1 md:col-span-5 aspect-[4/3] md:aspect-[16/15] rounded-2xl bg-[#100e10] border border-[rgba(250,246,239,0.08)] animate-pulse" />
                </>
              ) : (
                <AnimatePresence mode="popLayout">
                  {filteredPhotos.map((photo, idx) => (
                    <motion.div
                      layout
                      key={photo.id}
                      initial={reduceMotion ? false : { opacity: 0, scale: 0.96 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.95 }}
                      transition={{ duration: 0.34, ease: EASE_OUT_FLUID }}
                      className={`col-span-1 ${getPhotoMosaicClass(
                        idx,
                        filteredPhotos.length
                      )}`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setLightboxDir(1);
                          setLightboxIndex(idx);
                        }}
                        className="relative w-full h-full rounded-2xl overflow-hidden border border-[rgba(250,246,239,0.12)] hover:border-[rgba(240,90,56,0.5)] block group text-left cursor-pointer bg-[#100e10] transition-colors"
                      >
                        <img
                          src={photo.image_url}
                          alt={
                            photo.title ||
                            `Fotografía ${idx + 1} de ${profile.band_name}`
                          }
                          loading="lazy"
                          className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
                        />

                        <span className="absolute top-3.5 left-3.5 lion-mono text-[10px] tracking-[0.14em] px-2.5 py-1 rounded-full bg-[#070606]/80 border border-[rgba(250,246,239,0.16)] text-[#e6e0d6]">
                          35MM // FRM {String(idx + 1).padStart(2, '0')}
                        </span>

                        <div className="absolute inset-0 bg-gradient-to-t from-[#070606]/95 via-[#070606]/25 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex flex-col justify-end p-6 gap-1.5">
                          <span className="lion-tag w-fit">
                            {photo.category || 'En Vivo'}
                          </span>
                          {photo.title && (
                            <span className="lion-arena-section text-2xl sm:text-3xl text-[#faf6ef]">
                              {photo.title}
                            </span>
                          )}
                          {photo.caption && (
                            <span className="text-xs text-[#e6e0d6]/85 line-clamp-2 max-w-lg">
                              {photo.caption}
                            </span>
                          )}
                        </div>
                      </button>
                    </motion.div>
                  ))}
                </AnimatePresence>
              )}
            </motion.div>
          </div>
        </section>

        {/* =====================================================================
            ACT VI · #banda — Warm Paper Story & Interactive Lineup Dossier
           ===================================================================== */}
        <section
          id="banda"
          className="lion-chapter-paper py-24 lg:py-36 px-4 sm:px-8 border-y border-[rgba(14,13,12,0.12)]"
        >
          <div className="max-w-[1280px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-start">
            {/* Sticky Left Manifesto */}
            <RevealOnScroll className="lg:col-span-5 lg:sticky lg:top-24 space-y-6">
              <div className="flex items-center gap-3">
                <span className="lion-catalog-stamp text-[#b8290e]">
                  05 // IDENTIDAD & FORMACIÓN
                </span>
              </div>

              <h2 className="lion-arena-section text-4xl sm:text-6xl text-[#0e0d0c]">
                {profile.manifesto_title}
              </h2>

              <div className="h-[2px] w-16 bg-[#b8290e]" aria-hidden="true" />

              <p className="lion-serif-editorial text-2xl sm:text-[1.7rem] text-[#0e0d0c]/85">
                {profile.manifesto_body}
              </p>

              {socialLinks.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-3">
                  {socialLinks.map((social) => (
                    <a
                      key={social.label}
                      href={social.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-[rgba(14,13,12,0.2)] hover:border-[#b8290e] text-xs font-medium text-[#0e0d0c] hover:text-[#b8290e] transition-colors"
                    >
                      <span>{social.label}</span>
                      <ArrowUpRight size={13} strokeWidth={ICON_STROKE} />
                    </a>
                  ))}
                </div>
              )}
            </RevealOnScroll>

            {/* Right Interactive Channel Lineup Ledger */}
            <RevealOnScroll
              delay={0.08}
              className="lg:col-span-7 border-y border-[rgba(14,13,12,0.16)] divide-y divide-[rgba(14,13,12,0.14)]"
            >
              {profile.members.map((member, idx) => {
                const isSelected = activeMemberIdx === idx;
                return (
                  <button
                    key={member.id || idx}
                    type="button"
                    onClick={() => setActiveMemberIdx(idx)}
                    className={`relative w-full text-left py-7 px-3 sm:px-5 transition-colors cursor-pointer group ${
                      isSelected
                        ? 'bg-[rgba(14,13,12,0.035)]'
                        : 'hover:bg-[rgba(14,13,12,0.02)]'
                    }`}
                  >
                    {isSelected && (
                      <motion.span
                        layoutId="lion-member-active"
                        transition={SPRING_UI}
                        className="absolute inset-y-2 left-0 w-1 rounded-full bg-[#b8290e]"
                      />
                    )}

                    <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 sm:gap-6">
                      <div className="flex items-baseline gap-5">
                        <span
                          className={`lion-mono text-xs shrink-0 ${
                            isSelected
                              ? 'text-[#b8290e] font-semibold'
                              : 'text-[#554f48]'
                          }`}
                        >
                          CH // {String(idx + 1).padStart(2, '0')}
                        </span>
                        <h3 className="lion-arena-section text-3xl sm:text-4xl text-[#0e0d0c] group-hover:text-[#b8290e] transition-colors">
                          {member.name}
                        </h3>
                      </div>

                      <span className="lion-mono text-[10.5px] tracking-[0.14em] uppercase text-[#554f48] shrink-0">
                        {member.role}
                      </span>
                    </div>

                    <p className="lion-paper-body text-sm sm:text-base mt-3 pl-0 sm:pl-14 max-w-2xl">
                      {member.bio}
                    </p>
                  </button>
                );
              })}
            </RevealOnScroll>
          </div>
        </section>
      </main>

      {/* =====================================================================
          ACT VII · #contacto — Backstage Dispatch & Monumental Arena Colophon
         ===================================================================== */}
      <footer
        id="contacto"
        className="lion-chapter-dark pt-24 lg:pt-32 pb-16 px-4 sm:px-8"
      >
        <div className="max-w-[1280px] mx-auto space-y-20">
          <RevealOnScroll className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 pb-16 border-b border-[rgba(250,246,239,0.12)]">
            {/* Newsletter Dispatch */}
            <div className="lg:col-span-7 space-y-5">
              <span className="lion-catalog-stamp text-[#f05a38]">
                06 // BACKSTAGE DISPATCH
              </span>
              <h2 className="lion-arena-section text-4xl sm:text-5xl text-[#faf6ef]">
                ÚNETE A LA <span className="text-[#f05a38]">MANADA</span>
              </h2>
              <p className="lion-body text-sm sm:text-base">
                Estrenos anticipados, nuevas ediciones de estudio y preventas de gira directo a tu bandeja.
              </p>

              <form
                onSubmit={handleNewsletterSubmit}
                noValidate
                className="space-y-2.5 pt-2 max-w-xl"
              >
                <label
                  htmlFor="lion-newsletter-email"
                  className="block lion-mono text-[10.5px] uppercase tracking-[0.16em] text-[#e6e0d6]"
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
                    className="flex-1 min-w-0 h-12 rounded-full bg-[#100e10] border border-[rgba(250,246,239,0.2)] focus:border-[#f05a38] px-5 text-sm text-[#faf6ef] placeholder:text-[#969087] outline-none transition-colors"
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

            {/* International Booking Desk */}
            <div className="lg:col-span-5 lg:border-l lg:border-[rgba(250,246,239,0.12)] lg:pl-12 flex flex-col justify-between gap-6">
              <div className="space-y-3">
                <span className="lion-catalog-stamp text-[#969087]">
                  MANAGEMENT & CONTRATACIONES
                </span>
                <h3 className="lion-arena-section text-3xl text-[#faf6ef]">
                  BOOKING DIRECTO
                </h3>
                <p className="text-sm text-[#b7b0a6] leading-relaxed">
                  Consultas de festivales, arenas, prensa y licencias sincronizadas para cine o TV.
                </p>
              </div>

              <div className="space-y-3">
                <a
                  href={bookingMailHref}
                  className="inline-flex items-center gap-2.5 text-base sm:text-lg font-medium text-[#faf6ef] hover:text-[#f05a38] transition-colors break-all"
                >
                  <Mail
                    size={16}
                    strokeWidth={ICON_STROKE}
                    className="text-[#f05a38] shrink-0"
                  />
                  <span>{profile.booking_email}</span>
                </a>

                <div className="flex flex-wrap gap-3 pt-1">
                  <LionPillLink
                    variant="secondary"
                    href={bookingMailHref}
                    icon={<ArrowUpRight size={14} strokeWidth={ICON_STROKE} />}
                  >
                    Escribir ahora
                  </LionPillLink>
                  <button
                    type="button"
                    onClick={() => void handleCopyBookingEmail()}
                    className="inline-flex items-center gap-2 min-h-[46px] px-5 rounded-full border border-[rgba(250,246,239,0.18)] hover:border-[rgba(250,246,239,0.38)] text-xs font-medium text-[#e6e0d6] hover:text-[#faf6ef] transition-colors cursor-pointer"
                  >
                    {copiedBooking ? (
                      <>
                        <Check size={14} className="text-[#f05a38]" />
                        <span>Copiado</span>
                      </>
                    ) : (
                      <>
                        <Copy size={13} strokeWidth={ICON_STROKE} />
                        <span>Copiar correo</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </RevealOnScroll>

          {/* Monumental Arena Colophon */}
          <div className="space-y-10">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-8 pb-10 border-b border-[rgba(250,246,239,0.1)]">
              <div className="flex items-center gap-4 min-w-0">
                <LionCrestMark className="w-12 h-12 shrink-0 hidden sm:block" />
                <span className="lion-display-colophon">{profile.band_name}</span>
              </div>

              <a
                href="#top"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full border border-[rgba(250,246,239,0.18)] hover:border-[#f05a38] text-xs font-medium text-[#faf6ef] transition-colors whitespace-nowrap self-start lg:self-end"
              >
                <span>Volver arriba</span>
                <ArrowUp size={13} strokeWidth={ICON_STROKE} />
              </a>
            </div>

            <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 text-xs text-[#969087]">
              <nav
                className="flex flex-wrap items-center gap-x-5 gap-y-2"
                aria-label="Navegación pie de página"
              >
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

              <span className="lion-mono text-[11px]">
                © {new Date().getFullYear()} {profile.band_name} · Todos los derechos reservados
              </span>
            </div>
          </div>
        </div>
      </footer>

      {/* =====================================================================
          PERSISTENT FLOATING MINI-PLAYER
         ===================================================================== */}
      <AnimatePresence>
        {showFloatingPlayer &&
          player.activeTrack &&
          (player.isPlaying || player.currentTime > 0) && (
            <motion.div
              initial={{ y: 96, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 96, opacity: 0 }}
              transition={SPRING_UI}
              className="lion-island-nav fixed bottom-4 inset-x-4 z-40 max-w-[920px] mx-auto rounded-full px-3 sm:px-5 py-2.5"
            >
              <div className="flex items-center justify-between gap-4">
                <a
                  href="#musica"
                  className="flex items-center gap-3 min-w-0 group"
                >
                  <img
                    src={
                      player.activeAlbum?.cover_url || DEFAULT_ALBUM_COVER
                    }
                    alt={player.activeAlbum?.title || ''}
                    className={`w-10 h-10 rounded-full object-cover border border-[rgba(250,246,239,0.2)] shrink-0 ${
                      player.isPlaying ? 'lion-vinyl-rotor' : ''
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#faf6ef] truncate group-hover:text-[#f05a38] transition-colors">
                      {player.activeTrack.title}
                    </div>
                    <div className="lion-mono text-[10px] text-[#f05a38] truncate">
                      {player.activeAlbum?.title}
                    </div>
                  </div>
                </a>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={player.prevTrack}
                    aria-label="Anterior"
                    className="text-[#b7b0a6] hover:text-[#faf6ef] p-1.5 rounded-full transition-colors cursor-pointer"
                  >
                    <SkipBack size={14} strokeWidth={ICON_STROKE} />
                  </button>
                  <button
                    type="button"
                    onClick={player.togglePlay}
                    aria-label={player.isPlaying ? 'Pausar' : 'Reproducir'}
                    className="w-9 h-9 rounded-full bg-[#c43214] hover:bg-[#d93b1a] text-[#faf6ef] flex items-center justify-center transition-colors cursor-pointer"
                  >
                    {player.isPlaying ? (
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
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={player.nextTrack}
                    aria-label="Siguiente"
                    className="text-[#b7b0a6] hover:text-[#faf6ef] p-1.5 rounded-full transition-colors cursor-pointer"
                  >
                    <SkipForward size={14} strokeWidth={ICON_STROKE} />
                  </button>
                </div>

                <div className="hidden md:flex items-center gap-3 flex-1 max-w-xs">
                  <span className="lion-mono text-[10px] text-[#969087] w-9 text-right">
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
                      value={Math.min(
                        player.currentTime,
                        Math.max(player.duration, 1)
                      )}
                      onChange={(e) => player.seek(Number(e.target.value))}
                      className="lion-scrubber relative z-10 w-full !bg-transparent"
                      aria-label="Barra de progreso"
                    />
                  </div>
                  <span className="lion-mono text-[10px] text-[#969087] w-9">
                    {player.duration > 0
                      ? formatSecondsToMMSS(player.duration)
                      : player.activeTrack.duration}
                  </span>
                </div>
              </div>
            </motion.div>
          )}
      </AnimatePresence>

      {/* =====================================================================
          CINEMA THEATER VIDEO MODAL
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
              className="w-full max-w-5xl rounded-2xl bg-[#100e10] border border-[rgba(250,246,239,0.16)] p-5 sm:p-8 space-y-5 shadow-[0_32px_90px_rgba(0,0,0,0.95)]"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <span className="lion-tag">{selectedVideoModal.category}</span>
                  <h3 className="lion-arena-section text-2xl sm:text-4xl text-[#faf6ef]">
                    {selectedVideoModal.title}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedVideoModal(null)}
                  aria-label="Cerrar video"
                  className="w-10 h-10 rounded-full border border-[rgba(250,246,239,0.2)] hover:border-[#f05a38] text-[#faf6ef] flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                >
                  <X size={18} strokeWidth={ICON_STROKE} />
                </button>
              </div>

              <div className="aspect-video w-full rounded-xl bg-[#070606] border border-[rgba(250,246,239,0.12)] overflow-hidden">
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
                <p className="lion-body text-sm">
                  {selectedVideoModal.description}
                </p>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* =====================================================================
          FULLSCREEN DIRECTIONAL PHOTO LIGHTBOX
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
                <span className="lion-mono text-[11px] uppercase tracking-[0.14em] text-[#b7b0a6]">
                  {filteredPhotos[lightboxIndex].category}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLightboxIndex(null)}
                aria-label="Cerrar visor"
                className="w-10 h-10 rounded-full border border-[rgba(250,246,239,0.2)] hover:border-[#f05a38] text-[#faf6ef] flex items-center justify-center cursor-pointer transition-colors"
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
                  onClick={() => {
                    setLightboxDir(-1);
                    setLightboxIndex((prev) =>
                      prev === null
                        ? 0
                        : (prev - 1 + filteredPhotos.length) %
                          filteredPhotos.length
                    );
                  }}
                  aria-label="Foto anterior"
                  className="absolute left-0 sm:left-2 z-10 w-11 h-11 rounded-full bg-[#100e10]/90 border border-[rgba(250,246,239,0.2)] hover:border-[#f05a38] text-[#faf6ef] flex items-center justify-center cursor-pointer transition-colors"
                >
                  <ChevronLeft size={20} strokeWidth={ICON_STROKE} />
                </button>
              )}

              <AnimatePresence mode="wait" initial={false}>
                <motion.img
                  key={filteredPhotos[lightboxIndex].id}
                  initial={
                    reduceMotion
                      ? false
                      : { opacity: 0, x: lightboxDir * 28, scale: 0.985 }
                  }
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, x: -lightboxDir * 24, scale: 0.985 }}
                  transition={{ duration: 0.24, ease: EASE_OUT_FLUID }}
                  src={filteredPhotos[lightboxIndex].image_url}
                  alt={filteredPhotos[lightboxIndex].title || ''}
                  className="max-h-[74vh] max-w-full rounded-xl object-contain border border-[rgba(250,246,239,0.14)]"
                />
              </AnimatePresence>

              {filteredPhotos.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    setLightboxDir(1);
                    setLightboxIndex((prev) =>
                      prev === null ? 0 : (prev + 1) % filteredPhotos.length
                    );
                  }}
                  aria-label="Siguiente foto"
                  className="absolute right-0 sm:right-2 z-10 w-11 h-11 rounded-full bg-[#100e10]/90 border border-[rgba(250,246,239,0.2)] hover:border-[#f05a38] text-[#faf6ef] flex items-center justify-center cursor-pointer transition-colors"
                >
                  <ChevronRight size={20} strokeWidth={ICON_STROKE} />
                </button>
              )}
            </div>

            <div className="max-w-6xl w-full mx-auto text-center space-y-1">
              {filteredPhotos[lightboxIndex].title && (
                <div className="lion-arena-section text-2xl text-[#faf6ef]">
                  {filteredPhotos[lightboxIndex].title}
                </div>
              )}
              {filteredPhotos[lightboxIndex].caption && (
                <p className="text-sm text-[#b7b0a6]">
                  {filteredPhotos[lightboxIndex].caption}
                </p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

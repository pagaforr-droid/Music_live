import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  motion,
  useAnimationFrame,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  useVelocity,
} from 'framer-motion';

export const ICON_STROKE = 1.35;

export const SPRING_UI = {
  type: 'spring' as const,
  stiffness: 360,
  damping: 30,
  mass: 0.8,
};

export const SPRING_MAGNETIC = {
  stiffness: 260,
  damping: 20,
  mass: 0.55,
};

export const EASE_OUT_FLUID = [0.16, 1, 0.3, 1] as const;

export const LionCrestMark: React.FC<{ className?: string }> = ({
  className = 'w-8 h-8',
}) => (
  <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
    <polygon
      points="24,2.5 41.5,12.5 44.5,30 33.5,43.5 14.5,43.5 3.5,30 6.5,12.5"
      fill="#100e11"
      stroke="#f05a38"
      strokeWidth="1.6"
    />
    <polygon
      points="24,7 37,14.5 39.5,28.5 31,39 17,39 8.5,28.5 11,14.5"
      fill="none"
      stroke="rgba(250,246,239,0.18)"
      strokeWidth="0.9"
    />
    <path
      d="M15 20.5 L19.5 13.5 L24 18.5 L28.5 13.5 L33 20.5 L30.2 31.5 L24 36 L17.8 31.5 Z"
      fill="none"
      stroke="#faf6ef"
      strokeWidth="1.5"
    />
    <polygon points="24,21.5 27.6,27.8 24,32.5 20.4,27.8" fill="#f05a38" />
  </svg>
);

export const EqBars: React.FC<{ active: boolean; className?: string }> = ({
  active,
  className = '',
}) => (
  <span
    className={`inline-flex items-end gap-[2.5px] h-3.5 w-3.5 justify-center ${className}`}
    aria-hidden="true"
  >
    <span
      className={`lion-eq-bar ${active ? 'lion-eq-1' : ''}`}
      style={active ? undefined : { transform: 'scaleY(0.35)' }}
    />
    <span
      className={`lion-eq-bar ${active ? 'lion-eq-2' : ''}`}
      style={active ? undefined : { transform: 'scaleY(0.75)' }}
    />
    <span
      className={`lion-eq-bar ${active ? 'lion-eq-3' : ''}`}
      style={active ? undefined : { transform: 'scaleY(0.5)' }}
    />
  </span>
);

interface DoubleBezelProps {
  children: React.ReactNode;
  className?: string;
  coreClassName?: string;
  spotlight?: boolean;
  slim?: boolean;
}

export const DoubleBezel: React.FC<DoubleBezelProps> = ({
  children,
  className = '',
  coreClassName = '',
  spotlight = false,
  slim = false,
}) => {
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!spotlight || e.pointerType === 'touch') return;
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--spot-x', `${e.clientX - rect.left}px`);
    e.currentTarget.style.setProperty('--spot-y', `${e.clientY - rect.top}px`);
  };

  return (
    <div
      onPointerMove={spotlight ? handlePointerMove : undefined}
      className={`${slim ? 'lion-bezel-slim' : 'lion-bezel-shell'} ${
        spotlight ? 'lion-spotlight' : ''
      } ${className}`}
    >
      <div
        className={`${slim ? 'lion-bezel-slim-core' : 'lion-bezel-core'} ${coreClassName}`}
      >
        {children}
      </div>
    </div>
  );
};

export type PillVariant =
  | 'primary'
  | 'secondary'
  | 'paper-primary'
  | 'paper-secondary';

function getPillVariantClass(variant: PillVariant): string {
  if (variant === 'paper-primary') return 'lion-cta-paper-primary';
  if (variant === 'paper-secondary') return 'lion-cta-paper-secondary';
  if (variant === 'secondary') return 'lion-cta-secondary';
  return 'lion-cta-primary';
}

interface LionPillButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: PillVariant;
  icon: React.ReactNode;
  children: React.ReactNode;
}

export const LionPillButton: React.FC<LionPillButtonProps> = ({
  variant = 'primary',
  icon,
  children,
  className = '',
  type = 'button',
  ...rest
}) => (
  <button
    type={type}
    className={`group ${getPillVariantClass(variant)} ${className}`}
    {...rest}
  >
    <span>{children}</span>
    <span className="lion-cta-pod" aria-hidden="true">
      {icon}
    </span>
  </button>
);

interface LionPillLinkProps {
  variant?: PillVariant;
  icon: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  href?: string;
  to?: string;
  target?: string;
  rel?: string;
  onClick?: () => void;
}

export const LionPillLink: React.FC<LionPillLinkProps> = ({
  variant = 'secondary',
  icon,
  children,
  className = '',
  href,
  to,
  target,
  rel,
  onClick,
}) => {
  const classes = `group ${getPillVariantClass(variant)} ${className}`;
  const inner = (
    <>
      <span>{children}</span>
      <span className="lion-cta-pod" aria-hidden="true">
        {icon}
      </span>
    </>
  );

  if (to) {
    return (
      <Link to={to} className={classes} onClick={onClick}>
        {inner}
      </Link>
    );
  }

  return (
    <a
      href={href}
      target={target}
      rel={rel}
      className={classes}
      onClick={onClick}
    >
      {inner}
    </a>
  );
};

interface RevealOnScrollProps {
  children: React.ReactNode;
  delay?: number;
  className?: string;
  y?: number;
}

export const RevealOnScroll: React.FC<RevealOnScrollProps> = ({
  children,
  delay = 0,
  className = '',
  y = 22,
}) => {
  const reduce = useReducedMotion();

  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.14 }}
      transition={{ duration: 0.58, delay, ease: EASE_OUT_FLUID }}
      className={className}
    >
      {children}
    </motion.div>
  );
};

interface MagneticActionProps {
  children: React.ReactNode;
  strength?: number;
  className?: string;
}

export const MagneticAction: React.FC<MagneticActionProps> = ({
  children,
  strength = 10,
  className = '',
}) => {
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const springX = useSpring(x, SPRING_MAGNETIC);
  const springY = useSpring(y, SPRING_MAGNETIC);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (reduce || e.pointerType === 'touch') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
    x.set(relX * strength * 2);
    y.set(relY * strength * 2);
  };

  const reset = () => {
    x.set(0);
    y.set(0);
  };

  return (
    <motion.div
      onPointerMove={handlePointerMove}
      onPointerLeave={reset}
      onBlur={reset}
      style={reduce ? undefined : { x: springX, y: springY }}
      className={`inline-block ${className}`}
    >
      {children}
    </motion.div>
  );
};

interface ScrollProgressSpineProps {
  className?: string;
}

export const ScrollProgressSpine: React.FC<ScrollProgressSpineProps> = ({
  className = '',
}) => {
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll();
  const smoothScale = useSpring(scrollYProgress, {
    stiffness: 220,
    damping: 32,
    restDelta: 0.001,
  });

  if (reduce) return null;

  return (
    <div className={`lion-progress-spine ${className}`} aria-hidden="true">
      <motion.div
        style={{ scaleY: smoothScale, transformOrigin: 'top' }}
        className="w-full h-full bg-[#f05a38]"
      />
    </div>
  );
};

interface VelocityMarqueeRibbonProps {
  items: string[];
  badgeLabel?: string;
  baseSpeedPctPerSec?: number;
}

export const VelocityMarqueeRibbon: React.FC<VelocityMarqueeRibbonProps> = ({
  items,
  badgeLabel = 'EN GIRA',
  baseSpeedPctPerSec = 2.6,
}) => {
  const reduce = useReducedMotion();
  const isHoveredRef = useRef(false);
  const progressRef = useRef(0);
  const xPercent = useMotionValue(0);
  const transformX = useTransform(xPercent, (val) => `${val}%`);

  const { scrollY } = useScroll();
  const scrollVelocity = useVelocity(scrollY);
  const smoothVelocity = useSpring(scrollVelocity, {
    stiffness: 280,
    damping: 42,
    mass: 0.4,
  });

  useAnimationFrame((_, deltaMs) => {
    if (reduce || isHoveredRef.current) return;
    const dt = Math.min(deltaMs, 64) / 1000;
    const velFactor = Math.max(-12, Math.min(12, smoothVelocity.get() / 220));
    const speed = baseSpeedPctPerSec + velFactor * 0.55;
    let next = progressRef.current - speed * dt;
    while (next <= -50) next += 50;
    while (next > 0) next -= 50;
    progressRef.current = next;
    xPercent.set(next);
  });

  return (
    <div
      className="relative z-10 h-12 bg-[#0b0a0b] flex items-center overflow-hidden border-y border-[rgba(250,246,239,0.1)]"
      onMouseEnter={() => {
        isHoveredRef.current = true;
      }}
      onMouseLeave={() => {
        isHoveredRef.current = false;
      }}
    >
      <div className="bg-[#c43214] text-[#faf6ef] lion-mono text-[10px] font-semibold tracking-[0.2em] px-5 sm:px-7 h-full flex items-center shrink-0 z-10 whitespace-nowrap">
        {badgeLabel}
      </div>
      <div className="lion-ticker-wrap flex-1 min-w-0 overflow-hidden flex items-center h-full">
        <motion.div
          style={reduce ? undefined : { x: transformX }}
          className="lion-ticker-track text-[16px] sm:text-[18px]"
        >
          {[...items, ...items].map((text, idx) => (
            <span key={idx} className="lion-ticker-item">
              <span className="px-6 text-[#faf6ef]/90">{text}</span>
              <span className="lion-mono text-[#f05a38] text-[11px]">//</span>
            </span>
          ))}
        </motion.div>
      </div>
    </div>
  );
};

interface AlbumVinylPlateProps {
  coverUrl: string;
  title: string;
  catalogId?: string;
  isPlaying?: boolean;
  active?: boolean;
  size?: 'md' | 'lg';
  tone?: 'dark' | 'paper';
  className?: string;
}

export const AlbumVinylPlate: React.FC<AlbumVinylPlateProps> = ({
  coverUrl,
  title,
  catalogId,
  isPlaying = false,
  active = false,
  size = 'lg',
  tone = 'paper',
  className = '',
}) => {
  const reduce = useReducedMotion();
  const rotateX = useMotionValue(0);
  const rotateY = useMotionValue(0);
  const sleeveRef = useRef<HTMLDivElement | null>(null);

  const springRx = useSpring(rotateX, { stiffness: 220, damping: 24 });
  const springRy = useSpring(rotateY, { stiffness: 220, damping: 24 });

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (reduce || e.pointerType === 'touch') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
    rotateX.set(-ny * 10);
    rotateY.set(nx * 10);
    sleeveRef.current?.style.setProperty('--sheen-x', `${(nx + 0.5) * 100}%`);
    sleeveRef.current?.style.setProperty('--sheen-y', `${(ny + 0.5) * 100}%`);
  };

  const resetTilt = () => {
    rotateX.set(0);
    rotateY.set(0);
  };

  const dimensions =
    size === 'md'
      ? 'w-44 h-44 sm:w-48 sm:h-48'
      : 'w-52 h-52 sm:w-64 sm:h-64 xl:w-72 xl:h-72';

  const borderClass =
    tone === 'paper'
      ? 'border-[rgba(14,13,12,0.18)] shadow-[0_26px_54px_-16px_rgba(14,13,12,0.34)]'
      : 'border-[rgba(250,246,239,0.16)] shadow-[0_26px_54px_-16px_rgba(0,0,0,0.88)]';

  return (
    <div
      className={`lion-vinyl-wrap ${dimensions} ${className}`}
      data-playing={isPlaying ? 'true' : 'false'}
      onPointerMove={handlePointerMove}
      onPointerLeave={resetTilt}
    >
      {/* Spinning Protruding 12" Vinyl Disc */}
      <div className="lion-vinyl-disc flex items-center justify-center">
        <div className="lion-vinyl-rotor w-full h-full rounded-full flex items-center justify-center relative">
          <div
            className="w-[34%] h-[34%] rounded-full border-4 border-[#0a0a0d] bg-cover bg-center shadow-inner"
            style={{ backgroundImage: `url(${coverUrl})` }}
          />
          <div className="w-3 h-3 rounded-full bg-[#f2ece1] border border-[#b8290e] absolute" />
        </div>
      </div>

      {/* 3D Interactive Sleeve */}
      <motion.div
        ref={sleeveRef}
        style={
          reduce
            ? undefined
            : {
                rotateX: springRx,
                rotateY: springRy,
                transformStyle: 'preserve-3d',
              }
        }
        className={`relative z-10 w-full h-full rounded-xl bg-[#0e0d0c] border overflow-hidden ${borderClass}`}
      >
        <img
          src={coverUrl}
          alt={title}
          className="w-full h-full object-cover"
        />
        <div
          className="pointer-events-none absolute inset-0 opacity-30 mix-blend-overlay transition-opacity duration-200"
          style={{
            background:
              'radial-gradient(240px circle at var(--sheen-x, 30%) var(--sheen-y, 25%), rgba(255,255,255,0.55), transparent 65%)',
          }}
        />
        {catalogId && (
          <span className="absolute top-3 left-3 lion-mono text-[9.5px] tracking-[0.14em] px-2.5 py-1 rounded-full bg-[#070606]/80 text-[#faf6ef] border border-[rgba(250,246,239,0.16)]">
            {catalogId}
          </span>
        )}
        {active && (
          <span className="absolute bottom-3 left-3 inline-flex items-center gap-1.5 lion-mono text-[9.5px] tracking-[0.14em] px-2.5 py-1 rounded-full bg-[#b8290e] text-[#faf6ef]">
            <EqBars active={isPlaying} />
            <span>{isPlaying ? 'SONANDO' : 'ACTIVO'}</span>
          </span>
        )}
      </motion.div>
    </div>
  );
};

interface EditorialChapterHeaderProps {
  indexLabel: string;
  title: string;
  accentWord?: string;
  serifSubtitle?: string;
  tone?: 'dark' | 'paper';
  rightSlot?: React.ReactNode;
  className?: string;
}

export const EditorialChapterHeader: React.FC<EditorialChapterHeaderProps> = ({
  indexLabel,
  title,
  accentWord,
  serifSubtitle,
  tone = 'dark',
  rightSlot,
  className = '',
}) => {
  const isPaper = tone === 'paper';

  return (
    <RevealOnScroll className={`space-y-6 ${className}`}>
      <div
        className={`flex flex-wrap items-center justify-between gap-3 pb-3 border-b ${
          isPaper
            ? 'border-[rgba(14,13,12,0.16)]'
            : 'border-[rgba(250,246,239,0.12)]'
        }`}
      >
        <span
          className={`lion-catalog-stamp ${
            isPaper ? 'text-[#b8290e]' : 'text-[#f05a38]'
          }`}
        >
          {indexLabel}
        </span>
        <span
          className={`lion-mono text-[10px] tracking-[0.16em] uppercase ${
            isPaper ? 'text-[#554f48]' : 'text-[#969087]'
          }`}
        >
          LA NACIÓN DEL LEÓN · ARCHIVO OFICIAL
        </span>
      </div>

      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
        <div className="space-y-3 min-w-0">
          <h2
            className={`lion-arena-section ${
              isPaper ? 'text-[#0e0d0c]' : 'text-[#faf6ef]'
            }`}
          >
            {title}{' '}
            {accentWord && (
              <span
                className={isPaper ? 'lion-stroke-ink' : 'text-[#f05a38]'}
              >
                {accentWord}
              </span>
            )}
          </h2>
          {serifSubtitle && (
            <p
              className={`lion-serif-editorial text-xl sm:text-2xl max-w-2xl ${
                isPaper ? 'text-[#554f48]' : 'text-[#e6e0d6]'
              }`}
            >
              {serifSubtitle}
            </p>
          )}
        </div>
        {rightSlot && <div className="shrink-0">{rightSlot}</div>}
      </div>
    </RevealOnScroll>
  );
};

interface AcousticDeckCanvasProps {
  sampleFrequencyBins: (binCount: number, phase: number) => Float32Array;
  isPlaying: boolean;
  tone?: 'dark' | 'paper';
  className?: string;
}

export const AcousticDeckCanvas: React.FC<AcousticDeckCanvasProps> = ({
  sampleFrequencyBins,
  isPlaying,
  tone = 'dark',
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bars = 48;
    const peaks = new Float32Array(bars);
    let phase = 0;
    let rafId = 0;
    let width = 320;
    let height = 48;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = parent.clientWidth || 320;
      height = parent.clientHeight || 48;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const drawFrame = () => {
      ctx.clearRect(0, 0, width, height);

      ctx.fillStyle =
        tone === 'paper'
          ? 'rgba(14, 13, 12, 0.08)'
          : 'rgba(250, 246, 239, 0.05)';
      ctx.fillRect(0, Math.round(height * 0.35), width, 1);
      ctx.fillRect(0, Math.round(height * 0.68), width, 1);

      phase += isPlaying ? 0.055 : 0.015;
      const bins = sampleFrequencyBins(bars, phase);
      const effectiveBars = width < 380 ? 32 : bars;
      const gap = width < 380 ? 3 : 3.5;
      const barW = Math.max(
        2,
        (width - gap * (effectiveBars - 1)) / effectiveBars
      );

      for (let i = 0; i < effectiveBars; i++) {
        const binIdx = Math.min(
          bars - 1,
          Math.floor((i / effectiveBars) * bars)
        );
        const raw = bins[binIdx] || 0;
        const centerShape =
          1 - Math.abs((i / (effectiveBars - 1)) * 2 - 1) * 0.58;
        const idleFloor =
          (0.14 + Math.abs(Math.sin(i * 0.36 + phase)) * 0.34) * centerShape;
        const val = Math.max(
          0.08,
          Math.min(1, isPlaying ? raw : Math.max(raw * 1.4, idleFloor))
        );

        if (val > peaks[binIdx]) {
          peaks[binIdx] = val;
        } else {
          peaks[binIdx] = Math.max(
            val,
            peaks[binIdx] - (isPlaying ? 0.014 : 0.008)
          );
        }

        const x = i * (barW + gap);
        const barH = Math.max(4, val * (height - 8));
        const y = height - barH;

        if (tone === 'paper') {
          ctx.fillStyle =
            val > 0.6
              ? 'rgba(184, 41, 14, 0.92)'
              : i % 4 === 0
                ? `rgba(14, 13, 12, ${isPlaying ? 0.78 : 0.38})`
                : `rgba(184, 41, 14, ${isPlaying ? 0.56 : 0.28})`;
        } else {
          ctx.fillStyle =
            val > 0.62
              ? 'rgba(240, 90, 56, 0.94)'
              : i % 4 === 0
                ? `rgba(250, 246, 239, ${isPlaying ? 0.78 : 0.36})`
                : `rgba(240, 90, 56, ${isPlaying ? 0.62 : 0.34})`;
        }

        if (typeof ctx.roundRect === 'function') {
          ctx.beginPath();
          ctx.roundRect(x, y, barW, barH, 2);
          ctx.fill();
        } else {
          ctx.fillRect(x, y, barW, barH);
        }

        const peakY = Math.max(1, height - peaks[binIdx] * (height - 8) - 3);
        ctx.fillStyle =
          tone === 'paper'
            ? isPlaying
              ? 'rgba(14, 13, 12, 0.85)'
              : 'rgba(14, 13, 12, 0.36)'
            : isPlaying
              ? 'rgba(250, 246, 239, 0.9)'
              : 'rgba(250, 246, 239, 0.42)';
        ctx.fillRect(x, peakY, barW, 1.5);
      }
    };

    resize();
    drawFrame();

    const ro =
      typeof ResizeObserver !== 'undefined' && canvas.parentElement
        ? new ResizeObserver(() => {
            resize();
            drawFrame();
          })
        : null;
    if (ro && canvas.parentElement) {
      ro.observe(canvas.parentElement);
    }

    if (reduce) {
      window.addEventListener('resize', resize);
      return () => {
        ro?.disconnect();
        window.removeEventListener('resize', resize);
      };
    }

    const loop = () => {
      drawFrame();
      rafId = window.requestAnimationFrame(loop);
    };

    rafId = window.requestAnimationFrame(loop);
    window.addEventListener('resize', resize);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, [isPlaying, sampleFrequencyBins, reduce, tone]);

  return (
    <div
      className={`relative w-full h-12 overflow-hidden ${className}`}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="block w-full h-full" />
    </div>
  );
};

interface ShowCountdownTelemetryProps {
  eventDate: string;
}

export const ShowCountdownTelemetry: React.FC<ShowCountdownTelemetryProps> = ({
  eventDate,
}) => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const slots = useMemo(() => {
    const target = new Date(eventDate).getTime();
    const diff = Number.isNaN(target) ? 0 : Math.max(0, target - now);
    const totalSec = Math.floor(diff / 1000);
    return [
      {
        value: String(Math.floor(totalSec / 86400)).padStart(2, '0'),
        unit: 'DÍAS',
        active: false,
      },
      {
        value: String(Math.floor((totalSec % 86400) / 3600)).padStart(2, '0'),
        unit: 'HRS',
        active: false,
      },
      {
        value: String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0'),
        unit: 'MIN',
        active: false,
      },
      { value: String(totalSec % 60).padStart(2, '0'), unit: 'SEG', active: true },
    ];
  }, [eventDate, now]);

  return (
    <div
      className="grid grid-cols-4 divide-x divide-[rgba(250,246,239,0.12)] border border-[rgba(250,246,239,0.12)] rounded-xl overflow-hidden bg-[#0a090a]"
      aria-label="Cuenta regresiva al próximo concierto"
    >
      {slots.map((slot) => (
        <div key={slot.unit} className="py-2 px-1 text-center">
          <div
            className={`lion-mono text-base sm:text-lg font-medium leading-none ${
              slot.active ? 'text-[#f05a38]' : 'text-[#faf6ef]'
            }`}
          >
            {slot.value}
          </div>
          <div className="lion-mono text-[9px] tracking-[0.14em] text-[#969087] mt-1">
            {slot.unit}
          </div>
        </div>
      ))}
    </div>
  );
};

export const DiscographySkeleton: React.FC = () => (
  <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start pt-4">
    <div className="lg:col-span-5 space-y-6">
      <div className="lion-skeleton aspect-square w-64 rounded-xl" />
      <div className="space-y-3">
        <div className="lion-skeleton h-3 w-36" />
        <div className="lion-skeleton h-9 w-3/4" />
        <div className="lion-skeleton h-4 w-full" />
        <div className="lion-skeleton h-4 w-2/3" />
      </div>
      <div className="lion-skeleton h-12 w-48 rounded-full" />
    </div>
    <div className="lg:col-span-7 space-y-6 border-t lg:border-t-0 lg:border-l border-[rgba(14,13,12,0.14)] pt-6 lg:pt-0 lg:pl-10">
      <div className="flex items-center justify-between gap-4 pb-5 border-b border-[rgba(14,13,12,0.12)]">
        <div className="space-y-2 flex-1">
          <div className="lion-skeleton h-3 w-28" />
          <div className="lion-skeleton h-7 w-2/3" />
        </div>
        <div className="lion-skeleton h-12 w-12 rounded-full" />
      </div>
      <div className="space-y-4">
        {[1, 2, 3, 4, 5].map((n) => (
          <div key={n} className="flex items-center justify-between gap-4 py-2">
            <div className="flex items-center gap-4 flex-1">
              <div className="lion-skeleton h-5 w-7" />
              <div className="lion-skeleton h-5 w-1/2" />
            </div>
            <div className="lion-skeleton h-4 w-10" />
          </div>
        ))}
      </div>
    </div>
  </div>
);

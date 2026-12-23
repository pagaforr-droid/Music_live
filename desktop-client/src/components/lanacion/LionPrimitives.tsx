import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';

export const ICON_STROKE = 1.35;

export const SPRING_UI = {
  type: 'spring' as const,
  stiffness: 340,
  damping: 30,
  mass: 0.85,
};

export const EASE_OUT_FLUID = [0.16, 1, 0.3, 1] as const;

export const LionCrestMark: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => (
  <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
    <polygon
      points="24,2.5 41.5,12.5 44.5,30 33.5,43.5 14.5,43.5 3.5,30 6.5,12.5"
      fill="#111116"
      stroke="#f05a38"
      strokeWidth="1.6"
    />
    <polygon
      points="24,7 37,14.5 39.5,28.5 31,39 17,39 8.5,28.5 11,14.5"
      fill="none"
      stroke="rgba(250,246,239,0.16)"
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
    if (!spotlight) return;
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
      <div className={`${slim ? 'lion-bezel-slim-core' : 'lion-bezel-core'} ${coreClassName}`}>
        {children}
      </div>
    </div>
  );
};

interface LionPillButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary';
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
    className={`group ${variant === 'primary' ? 'lion-cta-primary' : 'lion-cta-secondary'} ${className}`}
    {...rest}
  >
    <span>{children}</span>
    <span className="lion-cta-pod" aria-hidden="true">
      {icon}
    </span>
  </button>
);

interface LionPillLinkProps {
  variant?: 'primary' | 'secondary';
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
  const classes = `group ${variant === 'primary' ? 'lion-cta-primary' : 'lion-cta-secondary'} ${className}`;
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
    <a href={href} target={target} rel={rel} className={classes} onClick={onClick}>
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
  y = 26,
}) => {
  const reduce = useReducedMotion();

  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.16 }}
      transition={{ duration: 0.65, delay, ease: EASE_OUT_FLUID }}
      className={className}
    >
      {children}
    </motion.div>
  );
};

interface AcousticDeckCanvasProps {
  sampleFrequencyBins: (binCount: number, phase: number) => Float32Array;
  isPlaying: boolean;
  className?: string;
}

export const AcousticDeckCanvas: React.FC<AcousticDeckCanvasProps> = ({
  sampleFrequencyBins,
  isPlaying,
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

      // Subtle reference hairlines (-12 dB / -24 dB)
      ctx.fillStyle = 'rgba(250, 246, 239, 0.05)';
      ctx.fillRect(0, Math.round(height * 0.35), width, 1);
      ctx.fillRect(0, Math.round(height * 0.68), width, 1);

      phase += isPlaying ? 0.055 : 0.015;
      const bins = sampleFrequencyBins(bars, phase);
      const effectiveBars = width < 380 ? 32 : bars;
      const gap = width < 380 ? 3 : 3.5;
      const barW = Math.max(2, (width - gap * (effectiveBars - 1)) / effectiveBars);

      for (let i = 0; i < effectiveBars; i++) {
        const binIdx = Math.min(bars - 1, Math.floor((i / effectiveBars) * bars));
        const raw = bins[binIdx] || 0;
        // Sculpted idle studio envelope so the scope always reads as live hardware
        const centerShape = 1 - Math.abs((i / (effectiveBars - 1)) * 2 - 1) * 0.58;
        const idleFloor = (0.14 + Math.abs(Math.sin(i * 0.36 + phase)) * 0.34) * centerShape;
        const val = Math.max(0.08, Math.min(1, isPlaying ? raw : Math.max(raw * 1.4, idleFloor)));

        if (val > peaks[binIdx]) {
          peaks[binIdx] = val;
        } else {
          peaks[binIdx] = Math.max(val, peaks[binIdx] - (isPlaying ? 0.014 : 0.008));
        }

        const x = i * (barW + gap);
        const barH = Math.max(4, val * (height - 8));
        const y = height - barH;

        ctx.fillStyle =
          val > 0.62
            ? 'rgba(240, 90, 56, 0.94)'
            : i % 4 === 0
              ? `rgba(250, 246, 239, ${isPlaying ? 0.78 : 0.36})`
              : `rgba(240, 90, 56, ${isPlaying ? 0.62 : 0.34})`;

        if (typeof ctx.roundRect === 'function') {
          ctx.beginPath();
          ctx.roundRect(x, y, barW, barH, 2);
          ctx.fill();
        } else {
          ctx.fillRect(x, y, barW, barH);
        }

        const peakY = Math.max(1, height - peaks[binIdx] * (height - 8) - 3);
        ctx.fillStyle = isPlaying ? 'rgba(250, 246, 239, 0.9)' : 'rgba(250, 246, 239, 0.42)';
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
  }, [isPlaying, sampleFrequencyBins, reduce]);

  return (
    <div className={`relative w-full h-12 overflow-hidden ${className}`} aria-hidden="true">
      <canvas ref={canvasRef} className="block w-full h-full" />
    </div>
  );
};

interface ShowCountdownTelemetryProps {
  eventDate: string;
}

export const ShowCountdownTelemetry: React.FC<ShowCountdownTelemetryProps> = ({ eventDate }) => {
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
      { value: String(Math.floor(totalSec / 86400)).padStart(2, '0'), unit: 'DÍAS', active: false },
      { value: String(Math.floor((totalSec % 86400) / 3600)).padStart(2, '0'), unit: 'HRS', active: false },
      { value: String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0'), unit: 'MIN', active: false },
      { value: String(totalSec % 60).padStart(2, '0'), unit: 'SEG', active: true },
    ];
  }, [eventDate, now]);

  return (
    <div className="grid grid-cols-4 gap-2 pt-1" aria-label="Cuenta regresiva al próximo concierto">
      {slots.map((slot) => (
        <div
          key={slot.unit}
          className="rounded-xl bg-[#0b0b0f] border border-[rgba(250,246,239,0.08)] py-2 px-1 text-center"
        >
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
  <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
    <DoubleBezel className="lg:col-span-5" coreClassName="p-7 sm:p-9 space-y-6">
      <div className="lion-skeleton aspect-square w-4/5 rounded-2xl" />
      <div className="space-y-3">
        <div className="lion-skeleton h-3 w-32" />
        <div className="lion-skeleton h-8 w-3/4" />
        <div className="lion-skeleton h-4 w-full" />
        <div className="lion-skeleton h-4 w-2/3" />
      </div>
      <div className="lion-skeleton h-12 w-48 rounded-full" />
    </DoubleBezel>
    <DoubleBezel className="lg:col-span-7" coreClassName="p-6 sm:p-9 space-y-6">
      <div className="flex items-center justify-between gap-4 pb-5 border-b border-[rgba(250,246,239,0.07)]">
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
    </DoubleBezel>
  </div>
);

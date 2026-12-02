import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Focus, Lock, Scissors, ZoomIn, ZoomOut } from 'lucide-react';
import { buildAdaptiveMidiGrid } from '../../mastering-pro/sampler/engine/adaptiveMidiGrid';
import type { WaveformPyramid } from '../../mastering-pro/sampler/workers/waveformPeaks.worker';
import {
  TimelineHorizontalScrollbar,
  clampHorizontalScrollNorm,
  computeAnchoredHorizontalZoom,
} from '../../mastering-pro/sampler/components/TimelineHorizontalScrollbar';
import {
  MIN_REMAINING_DURATION_SEC,
  computeFadeOutGain,
} from '../engine/stemTailTrimmerEngine';
import type { FadeOutCurveType } from '../types/stemEditor.types';

export interface StemTailWaveformCanvasProps {
  buffer: AudioBuffer | null;
  pyramid: WaveformPyramid | null;
  cutEndSec: number;
  fadeOutMs: number;
  fadeOutCurve: FadeOutCurveType;
  playheadSec: number;
  isPlaying: boolean;
  bpm?: number;
  firstBeatOffset?: number;
  beatTimes?: number[];
  downbeats?: number[];
  sections?: Array<{ time: number; name: string }>;
  chords?: Array<{ time: number; chord: string }>;
  onPreviewCutEndSec: (rawSec: number) => void;
  onCommitCutEndSec: (rawSec: number) => void;
  onSeekSec: (sec: number) => void;
}

function formatTimeShort(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const ms = Math.round((rem - whole) * 1000);
  return `${mins}:${String(whole).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export const StemTailWaveformCanvas: React.FC<StemTailWaveformCanvasProps> = ({
  buffer,
  pyramid,
  cutEndSec,
  fadeOutMs,
  fadeOutCurve,
  playheadSec,
  isPlaying,
  bpm,
  firstBeatOffset = 0,
  beatTimes,
  downbeats,
  sections,
  chords,
  onPreviewCutEndSec,
  onCommitCutEndSec,
  onSeekSec,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [scrollNorm, setScrollNorm] = useState<number>(0);
  const [isDraggingHandle, setIsDraggingHandle] = useState<boolean>(false);
  const [hoveringHandle, setHoveringHandle] = useState<boolean>(false);
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [canvasTick, setCanvasTick] = useState<number>(0);

  const duration = buffer?.duration ?? 0;
  const viewSpanSec = duration > 0 ? duration / zoom : 1;
  const maxViewStart = Math.max(0, duration - viewSpanSec);
  const viewStartSec = Math.max(0, Math.min(maxViewStart, scrollNorm * duration));
  const viewEndSec = viewStartSec + viewSpanSec;

  // Reset zoom cleanly when switching stems
  useEffect(() => {
    setZoom(1);
    setScrollNorm(0);
  }, [buffer]);

  // Keep canvas crisp on resize
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setCanvasTick((t) => t + 1));
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  // Follow playhead smoothly while playing when zoomed in
  useEffect(() => {
    if (!isPlaying || zoom <= 1.05 || duration <= 0 || isDraggingHandle) return;
    if (playheadSec < viewStartSec || playheadSec > viewEndSec - viewSpanSec * 0.08) {
      const targetStart = Math.max(0, playheadSec - viewSpanSec * 0.15);
      setScrollNorm(clampHorizontalScrollNorm(targetStart / duration, zoom));
    }
  }, [isPlaying, playheadSec, zoom, duration, viewStartSec, viewEndSec, viewSpanSec, isDraggingHandle]);

  const xToSec = (clientX: number, rect: DOMRect): number => {
    const norm = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return viewStartSec + norm * viewSpanSec;
  };

  const getCutHandleClientDistance = (clientX: number, rect: DOMRect): number => {
    if (duration <= 0) return Infinity;
    const handleX = rect.left + ((cutEndSec - viewStartSec) / viewSpanSec) * rect.width;
    return Math.abs(clientX - handleX);
  };

  // High-DPI Waveform Render
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, rect.width);
    const h = Math.max(220, rect.height);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 1. Studio Obsidian Backdrop
    ctx.fillStyle = '#090A0F';
    ctx.fillRect(0, 0, w, h);

    const midY = h * 0.52;
    const ampHalfH = h * 0.36;

    // Subtle horizontal zero-axis & +/-50% reference guides
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
    ctx.beginPath();
    ctx.moveTo(0, midY - ampHalfH * 0.5);
    ctx.lineTo(w, midY - ampHalfH * 0.5);
    ctx.moveTo(0, midY + ampHalfH * 0.5);
    ctx.lineTo(w, midY + ampHalfH * 0.5);
    ctx.stroke();

    if (!buffer || duration <= 0) {
      ctx.fillStyle = 'rgba(161, 161, 170, 0.65)';
      ctx.font = '13px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        'Selecciona una canción y una pista arriba para visualizar su forma de onda y recortar el final',
        w / 2,
        midY + 4
      );
      ctx.textAlign = 'left';
      return;
    }

    const secToX = (sec: number) => ((sec - viewStartSec) / viewSpanSec) * w;

    // 2. Adaptive Musical Bar/Subdivision Grid (when BPM > 0)
    if (bpm && bpm > 0) {
      const grid = buildAdaptiveMidiGrid({
        duration,
        viewStartSec,
        viewEndSec,
        viewportWidthPx: w,
        bpm,
        beatOffsetSec: firstBeatOffset,
        beatTimes,
        downbeats,
        resolutionMode: 'auto',
      });
      let lastBarX = -999;
      for (const gl of grid.lines) {
        const x = Math.round(secToX(gl.sec)) + 0.5;
        if (x < -1 || x > w + 1) continue;
        if (gl.level === 'bar') {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
          ctx.lineWidth = 1.25;
        } else if (gl.level === 'beat') {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
          ctx.lineWidth = 1;
        } else {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.055)';
          ctx.lineWidth = 1;
        }
        ctx.beginPath();
        ctx.moveTo(x, 20);
        ctx.lineTo(x, h - 18);
        ctx.stroke();

        if (gl.isDownbeat && gl.barNum !== undefined && x - lastBarX >= 34 && x < w - 24) {
          ctx.fillStyle = 'rgba(228, 228, 231, 0.72)';
          ctx.font = 'bold 9.5px monospace';
          ctx.fillText(`C${gl.barNum}`, x + 4, h - 6);
          lastBarX = x;
        }
      }
      ctx.lineWidth = 1;
    }

    // 3. Song Sections Top Strip
    if (sections && sections.length > 0) {
      for (const secItem of sections) {
        const sx = secToX(secItem.time);
        if (sx < -40 || sx > w + 10) continue;
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, h);
        ctx.stroke();
        ctx.setLineDash([]);

        if (sx >= -4 && sx < w - 30) {
          const label = secItem.name.slice(0, 14);
          const pillW = Math.min(92, Math.max(32, label.length * 6.5 + 12));
          ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
          ctx.fillRect(Math.max(2, sx + 3), 3, pillW, 15);
          ctx.fillStyle = '#FCD34D';
          ctx.font = 'bold 9px monospace';
          ctx.fillText(label, Math.max(6, sx + 8), 13.5);
        }
      }
    }

    // Chords overlay (subtle, only if spaced well)
    if (chords && chords.length > 0) {
      let lastChordX = -999;
      for (const ch of chords) {
        const cx = secToX(ch.time);
        if (cx < 0 || cx > w - 24 || cx - lastChordX < 38) continue;
        ctx.fillStyle = 'rgba(56, 189, 248, 0.55)';
        ctx.font = 'bold 9px monospace';
        ctx.fillText(ch.chord, cx + 3, 28);
        lastChordX = cx;
      }
    }

    // 4. Waveform Rendering (Kept Left vs Discarded Tail Right)
    const sr = buffer.sampleRate;
    const startSample = Math.max(0, Math.floor(viewStartSec * sr));
    const endSample = Math.min(buffer.length, Math.ceil(viewEndSec * sr));
    const visibleSamples = Math.max(1, endSample - startSample);
    const samplesPerPx = visibleSamples / w;
    const cutX = secToX(cutEndSec);

    const level =
      pyramid?.levels
        .slice()
        .reverse()
        .find((lvl) => lvl.bucketSize <= Math.max(1, samplesPerPx)) ?? pyramid?.levels[0];

    const leftData = buffer.getChannelData(0);
    const rightData = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : leftData;

    for (let x = 0; x < w; x++) {
      const s0 = startSample + x * samplesPerPx;
      const s1 = Math.min(buffer.length, s0 + Math.max(1, samplesPerPx));
      let mn = 0;
      let mx = 0;

      if (level) {
        const b0 = Math.max(0, Math.floor(s0 / level.bucketSize));
        const b1 = Math.min(level.mins.length - 1, Math.floor(s1 / level.bucketSize));
        mn = 1;
        mx = -1;
        for (let b = b0; b <= b1; b++) {
          if (level.mins[b] < mn) mn = level.mins[b];
          if (level.maxs[b] > mx) mx = level.maxs[b];
        }
        if (mn > mx) {
          mn = 0;
          mx = 0;
        }
      } else {
        const step = Math.max(1, Math.floor((s1 - s0) / 8));
        mn = 1;
        mx = -1;
        for (let i = Math.floor(s0); i < Math.ceil(s1); i += step) {
          const val = 0.5 * ((leftData[i] ?? 0) + (rightData[i] ?? 0));
          if (val < mn) mn = val;
          if (val > mx) mx = val;
        }
        if (mn > mx) {
          mn = 0;
          mx = 0;
        }
      }

      const topY = midY - mx * ampHalfH;
      const botY = midY - mn * ampHalfH;
      const barH = Math.max(1.2, botY - topY);

      const isDiscarded = x > cutX;
      ctx.fillStyle = isDiscarded
        ? 'rgba(244, 63, 94, 0.25)'
        : 'rgba(226, 232, 240, 0.84)';
      ctx.fillRect(x, topY, 1, barH);
    }

    // 5. Discarded Tail Shaded Overlay [cutEndSec .. viewEndSec]
    const clampedCutX = Math.max(0, Math.min(w, cutX));
    if (cutEndSec < duration - 0.002 && cutX < w) {
      const overlayStartX = Math.max(0, cutX);
      ctx.fillStyle = 'rgba(244, 63, 94, 0.14)';
      ctx.fillRect(overlayStartX, 0, w - overlayStartX, h);

      // Subtle diagonal warning hatch on the discarded tail
      ctx.save();
      ctx.beginPath();
      ctx.rect(overlayStartX, 0, w - overlayStartX, h);
      ctx.clip();
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.14)';
      ctx.lineWidth = 1;
      for (let hx = overlayStartX - h; hx < w + h; hx += 18) {
        ctx.beginPath();
        ctx.moveTo(hx, h);
        ctx.lineTo(hx + h, 0);
        ctx.stroke();
      }
      ctx.restore();

      const removedSec = Math.max(0, duration - cutEndSec);
      const tailText = `COLA DESCARTADA: -${removedSec.toFixed(2)}s`;
      const availTailW = w - overlayStartX;
      if (availTailW > 118) {
        ctx.fillStyle = 'rgba(15, 10, 14, 0.85)';
        ctx.fillRect(overlayStartX + 10, h - 26, Math.min(182, availTailW - 20), 18);
        ctx.fillStyle = '#FDA4AF';
        ctx.font = 'bold 9.5px monospace';
        ctx.fillText(tailText, overlayStartX + 16, h - 13.5);
      }
    }

    // 6. Visual Fade-Out Curve Envelope
    const fadeOutSec = Math.max(0, fadeOutMs / 1000);
    if (fadeOutSec > 0.002) {
      const fadeStartSec = Math.max(0, cutEndSec - fadeOutSec);
      const fx0 = secToX(fadeStartSec);
      const fx1 = secToX(cutEndSec);
      if (fx1 > 0 && fx0 < w && fx1 > fx0 + 2) {
        const visFx0 = Math.max(0, fx0);
        const visFx1 = Math.min(w, fx1);

        // Filled subtle cyan envelope region
        ctx.fillStyle = 'rgba(34, 211, 238, 0.12)';
        ctx.beginPath();
        ctx.moveTo(visFx0, midY);
        const steps = Math.max(16, Math.round(visFx1 - visFx0));
        for (let s = 0; s <= steps; s++) {
          const px = visFx0 + (s / steps) * (visFx1 - visFx0);
          const p01 = (px - fx0) / Math.max(1, fx1 - fx0);
          const g = computeFadeOutGain(p01, fadeOutCurve);
          ctx.lineTo(px, midY - g * ampHalfH);
        }
        ctx.lineTo(visFx1, midY);
        ctx.closePath();
        ctx.fill();

        // Envelope stroke
        ctx.strokeStyle = '#22D3EE';
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let s = 0; s <= steps; s++) {
          const px = visFx0 + (s / steps) * (visFx1 - visFx0);
          const p01 = (px - fx0) / Math.max(1, fx1 - fx0);
          const g = computeFadeOutGain(p01, fadeOutCurve);
          const py = midY - g * ampHalfH;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.lineWidth = 1;
      }
    }

    // 7. Fixed 0:00 Start Lock Indicator
    if (viewStartSec < 0.05) {
      const zeroX = Math.max(0, secToX(0));
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.75)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(zeroX + 1, 0);
      ctx.lineTo(zeroX + 1, h);
      ctx.stroke();

      ctx.fillStyle = 'rgba(6, 78, 59, 0.9)';
      ctx.fillRect(zeroX + 5, h - 25, 86, 17);
      ctx.fillStyle = '#6EE7B7';
      ctx.font = 'bold 9px monospace';
      ctx.fillText('🔒 0:00 FIJO', zeroX + 10, h - 13);
      ctx.lineWidth = 1;
    }

    // 8. Draggable Cut End Handle ("✂ FIN")
    if (cutX >= -8 && cutX <= w + 8) {
      const drawCutX = Math.max(1, Math.min(w - 1, clampedCutX));
      ctx.strokeStyle = isDraggingHandle || hoveringHandle ? '#FB7185' : '#F43F5E';
      ctx.lineWidth = isDraggingHandle || hoveringHandle ? 3 : 2;
      ctx.beginPath();
      ctx.moveTo(drawCutX, 0);
      ctx.lineTo(drawCutX, h);
      ctx.stroke();

      // Top draggable Scissors Pill
      const badgeW = 90;
      const badgeX = Math.max(4, Math.min(w - badgeW - 4, drawCutX - badgeW / 2));
      ctx.fillStyle = isDraggingHandle || hoveringHandle ? '#E11D48' : '#BE123C';
      ctx.fillRect(badgeX, 4, badgeW, 20);
      ctx.strokeStyle = '#FDA4AF';
      ctx.lineWidth = 1;
      ctx.strokeRect(badgeX, 4, badgeW, 20);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 10px monospace';
      ctx.fillText(`✂ ${formatTimeShort(cutEndSec)}`, badgeX + 7, 17.5);
    }

    // 9. Playhead Cursor
    if (playheadSec >= viewStartSec && playheadSec <= viewEndSec) {
      const px = secToX(playheadSec);
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();

      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.moveTo(px - 5, 0);
      ctx.lineTo(px + 5, 0);
      ctx.lineTo(px, 7);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 1;
    }

    // 10. Hover Crosshair Guide
    if (hoverSec !== null && !isDraggingHandle && hoverSec >= viewStartSec && hoverSec <= viewEndSec) {
      const hx = secToX(hoverSec);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, 0);
      ctx.lineTo(hx, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [
    buffer,
    pyramid,
    duration,
    viewStartSec,
    viewEndSec,
    viewSpanSec,
    cutEndSec,
    fadeOutMs,
    fadeOutCurve,
    playheadSec,
    bpm,
    firstBeatOffset,
    beatTimes,
    downbeats,
    sections,
    chords,
    isDraggingHandle,
    hoveringHandle,
    hoverSec,
    canvasTick,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!buffer || duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const sec = Math.max(MIN_REMAINING_DURATION_SEC, Math.min(duration, xToSec(e.clientX, rect)));
    const dist = getCutHandleClientDistance(e.clientX, rect);

    if (e.shiftKey || dist <= 14) {
      e.preventDefault();
      setIsDraggingHandle(true);
      onPreviewCutEndSec(sec);
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    onSeekSec(Math.max(0, Math.min(cutEndSec, xToSec(e.clientX, rect))));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!buffer || duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const sec = xToSec(e.clientX, rect);
    setHoverSec(sec);

    if (isDraggingHandle) {
      const clamped = Math.max(MIN_REMAINING_DURATION_SEC, Math.min(duration, sec));
      onPreviewCutEndSec(clamped);
      return;
    }

    setHoveringHandle(getCutHandleClientDistance(e.clientX, rect) <= 14);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDraggingHandle) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const sec = Math.max(MIN_REMAINING_DURATION_SEC, Math.min(duration, xToSec(e.clientX, rect)));
    setIsDraggingHandle(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if pointer was already released
    }
    onCommitCutEndSec(sec);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!buffer || duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const anchorNorm01 = Math.max(
      0,
      Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))
    );

    if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.35 : 1 / 1.35;
      const next = computeAnchoredHorizontalZoom({
        duration,
        currentZoom: zoom,
        currentScrollNorm: scrollNorm,
        nextZoomRaw: zoom * factor,
        anchorNorm01,
      });
      setZoom(next.zoom);
      setScrollNorm(next.scrollNorm);
    } else if (zoom > 1.01) {
      e.preventDefault();
      const deltaNorm = (e.deltaX / Math.max(200, rect.width)) / zoom;
      setScrollNorm((prev) => clampHorizontalScrollNorm(prev + deltaNorm, zoom));
    }
  };

  const focusTailZoom = () => {
    if (duration <= 0) return;
    const targetZoom = duration > 60 ? 16 : duration > 20 ? 8 : 4;
    const targetStart = Math.max(0, cutEndSec - (duration / targetZoom) * 0.72);
    setZoom(targetZoom);
    setScrollNorm(clampHorizontalScrollNorm(targetStart / duration, targetZoom));
  };

  const applyZoomFactor = (nextZoomRaw: number) => {
    if (duration <= 0) return;
    const anchorNorm01 = Math.max(
      0.05,
      Math.min(0.95, (cutEndSec - viewStartSec) / Math.max(0.01, viewSpanSec))
    );
    const next = computeAnchoredHorizontalZoom({
      duration,
      currentZoom: zoom,
      currentScrollNorm: scrollNorm,
      nextZoomRaw,
      anchorNorm01,
    });
    setZoom(next.zoom);
    setScrollNorm(next.scrollNorm);
  };

  // Lightweight overview minimap behind scrollbar
  const overviewBars = useMemo(() => {
    if (!buffer || duration <= 0) return null;
    const ch0 = buffer.getChannelData(0);
    const bars = 96;
    const step = Math.max(1, Math.floor(ch0.length / bars));
    const vals: number[] = [];
    for (let i = 0; i < bars; i++) {
      const idx = i * step;
      let pk = 0;
      const subStep = Math.max(1, Math.floor(step / 12));
      for (let j = 0; j < step && idx + j < ch0.length; j += subStep) {
        const v = Math.abs(ch0[idx + j]);
        if (v > pk) pk = v;
      }
      vals.push(Math.max(10, Math.min(95, Math.round(pk * 100))));
    }
    const cutPct = (cutEndSec / duration) * 100;
    return (
      <div className="w-full h-full flex items-center gap-[1px] px-1 relative overflow-hidden">
        {vals.map((hPct, i) => {
          const pct = ((i + 0.5) / bars) * 100;
          return (
            <div
              key={i}
              className={`flex-1 rounded-xs ${pct > cutPct ? 'bg-rose-500/35' : 'bg-zinc-400/50'}`}
              style={{ height: `${hPct}%` }}
            />
          );
        })}
      </div>
    );
  }, [buffer, duration, cutEndSec]);

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-[#0D0F16] p-3.5 flex flex-col gap-2.5 shadow-xl">
      {/* Canvas Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2 text-zinc-400">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 font-semibold">
            <Lock size={12} />
            Inicio 0:00 Bloqueado · Tempo Intacto
          </span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-300 font-semibold">
            <Scissors size={12} />
            Arrastra el marcador rojo o haz Shift+Clic para fijar el final
          </span>
          {hoverSec !== null && duration > 0 && (
            <span className="font-mono text-xs text-zinc-400 tabular-nums">
              Cursor: {formatTimeShort(hoverSec)}
            </span>
          )}
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={focusTailZoom}
            disabled={!buffer}
            className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
            title="Enfocar con zoom exacto en el punto de recorte final"
          >
            <Focus size={12} />
            <span>Enfocar Final</span>
          </button>
          <button
            type="button"
            onClick={() => applyZoomFactor(zoom / 1.5)}
            disabled={!buffer || zoom <= 1.05}
            className="p-1.5 rounded-lg bg-[#161924] hover:bg-[#1F2433] border border-white/[0.08] text-zinc-300 cursor-pointer disabled:opacity-40"
            title="Alejar zoom"
          >
            <ZoomOut size={13} />
          </button>
          {[1, 4, 16, 64].map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={!buffer}
              onClick={() => applyZoomFactor(preset)}
              className={`px-2 py-1 rounded-lg font-mono text-[10.5px] border cursor-pointer transition-colors disabled:opacity-40 ${
                Math.abs(zoom - preset) < 0.35
                  ? 'bg-sky-500/20 border-sky-400/50 text-sky-200 font-bold'
                  : 'bg-[#161924] border-white/[0.08] text-zinc-400 hover:text-white'
              }`}
            >
              {preset}x
            </button>
          ))}
          <button
            type="button"
            onClick={() => applyZoomFactor(zoom * 1.5)}
            disabled={!buffer || zoom >= 63.5}
            className="p-1.5 rounded-lg bg-[#161924] hover:bg-[#1F2433] border border-white/[0.08] text-zinc-300 cursor-pointer disabled:opacity-40"
            title="Acercar zoom"
          >
            <ZoomIn size={13} />
          </button>
        </div>
      </div>

      {/* Interactive High-DPI Waveform Canvas */}
      <div className="relative w-full h-[250px] md:h-[290px] rounded-xl overflow-hidden border border-white/[0.08] bg-[#090A0F]">
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={() => {
            setHoverSec(null);
            setHoveringHandle(false);
          }}
          onWheel={handleWheel}
          className={`w-full h-full block touch-none select-none ${
            isDraggingHandle || hoveringHandle ? 'cursor-ew-resize' : 'cursor-crosshair'
          }`}
        />
      </div>

      {/* Synchronized Minimap Horizontal Scrollbar */}
      <TimelineHorizontalScrollbar
        duration={duration}
        zoom={zoom}
        viewStartSec={viewStartSec}
        viewEndSec={viewEndSec}
        currentTimeSec={playheadSec}
        onChangeScrollNorm={(nextNorm) => setScrollNorm(clampHorizontalScrollNorm(nextNorm, zoom))}
        onChangeZoomAndScroll={(nextZoom, nextScroll) => {
          setZoom(nextZoom);
          setScrollNorm(clampHorizontalScrollNorm(nextScroll, nextZoom));
        }}
        onSeekToSec={(sec) => onSeekSec(Math.max(0, Math.min(cutEndSec, sec)))}
        overviewContent={overviewBars}
        accent="cyan"
        trackHeightClass="h-8"
      />
    </div>
  );
};

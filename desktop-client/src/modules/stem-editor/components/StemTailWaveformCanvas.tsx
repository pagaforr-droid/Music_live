import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Focus,
  Scissors,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { buildAdaptiveMidiGrid } from '../../mastering-pro/sampler/engine/adaptiveMidiGrid';
import type { WaveformPyramid } from '../../mastering-pro/sampler/workers/waveformPeaks.worker';
import {
  MAX_HORIZONTAL_ZOOM,
  MIN_HORIZONTAL_ZOOM,
  clampHorizontalScrollNorm,
  computeAnchoredHorizontalZoom,
  computeHorizontalThumbMetrics,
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

const ZOOM_PRESETS = [1, 4, 16, 64] as const;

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
  const prefersReducedMotion = useReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overviewTrackRef = useRef<HTMLDivElement | null>(null);
  const overviewDragRef = useRef<{
    mode: 'move' | 'left' | 'right' | 'scrub-seek';
    startClientX: number;
    startNormStart: number;
    startNormEnd: number;
    startProgress: number;
    maxScrollNorm: number;
    usableTrackFraction: number;
    trackWidth: number;
    trackLeft: number;
  } | null>(null);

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
  }, [
    isPlaying,
    playheadSec,
    zoom,
    duration,
    viewStartSec,
    viewEndSec,
    viewSpanSec,
    isDraggingHandle,
  ]);

  const xToSec = (clientX: number, rect: DOMRect): number => {
    const norm = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return viewStartSec + norm * viewSpanSec;
  };

  const getCutHandleClientDistance = (clientX: number, rect: DOMRect): number => {
    if (duration <= 0) return Infinity;
    const handleX = rect.left + ((cutEndSec - viewStartSec) / viewSpanSec) * rect.width;
    return Math.abs(clientX - handleX);
  };

  // High-DPI Oscilloscope Canvas Render (#000000 + #FFFFFF + #64D2FF + #FF453A)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, rect.width);
    const h = Math.max(240, rect.height);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 1. Pure Black Studio Stage + Dedicated 26px Ruler Band
    const rulerH = 26;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#06080C';
    ctx.fillRect(0, 0, w, rulerH);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, rulerH + 0.5);
    ctx.lineTo(w, rulerH + 0.5);
    ctx.stroke();

    const waveTop = rulerH + 1;
    const waveH = h - waveTop;
    const midY = waveTop + waveH * 0.5;
    const ampHalfH = waveH * 0.4;

    // Horizontal Zero-Axis & +/-50% Guides
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.beginPath();
    ctx.moveTo(0, Math.round(midY) + 0.5);
    ctx.lineTo(w, Math.round(midY) + 0.5);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
    ctx.beginPath();
    ctx.moveTo(0, Math.round(midY - ampHalfH * 0.5) + 0.5);
    ctx.lineTo(w, Math.round(midY - ampHalfH * 0.5) + 0.5);
    ctx.moveTo(0, Math.round(midY + ampHalfH * 0.5) + 0.5);
    ctx.lineTo(w, Math.round(midY + ampHalfH * 0.5) + 0.5);
    ctx.stroke();

    if (!buffer || duration <= 0) {
      ctx.fillStyle = '#98989F';
      ctx.font = '500 13px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        'Selecciona una canción y una pista en la barra superior para editar el final',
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
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
          ctx.lineWidth = 1;
        } else if (gl.level === 'beat') {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
          ctx.lineWidth = 1;
        } else {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
          ctx.lineWidth = 1;
        }
        ctx.beginPath();
        ctx.moveTo(x, gl.isDownbeat ? 16 : waveTop);
        ctx.lineTo(x, h);
        ctx.stroke();

        if (gl.isDownbeat && gl.barNum !== undefined && x - lastBarX >= 36 && x < w - 24) {
          ctx.fillStyle = '#98989F';
          ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillText(`C${gl.barNum}`, x + 4, 16);
          lastBarX = x;
        }
      }
      ctx.lineWidth = 1;
    }

    // 3. Song Sections in Light Blue (#64D2FF) inside Top Ruler
    if (sections && sections.length > 0) {
      for (const secItem of sections) {
        const sx = secToX(secItem.time);
        if (sx < -40 || sx > w + 10) continue;
        ctx.strokeStyle = 'rgba(100, 210, 255, 0.35)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, h);
        ctx.stroke();
        ctx.setLineDash([]);

        if (sx >= -2 && sx < w - 36) {
          const label = secItem.name.slice(0, 14);
          const pillW = Math.min(96, Math.max(32, label.length * 6.5 + 12));
          ctx.fillStyle = 'rgba(100, 210, 255, 0.14)';
          ctx.fillRect(Math.max(2, sx + 3), 4, pillW, 17);
          ctx.fillStyle = '#64D2FF';
          ctx.font = '600 10px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
          ctx.fillText(label, Math.max(6, sx + 8), 16);
        }
      }
    }

    // Chords overlay (crisp neutral white at low alpha)
    if (chords && chords.length > 0) {
      let lastChordX = -999;
      for (const ch of chords) {
        const cx = secToX(ch.time);
        if (cx < 0 || cx > w - 24 || cx - lastChordX < 42) continue;
        ctx.fillStyle = 'rgba(245, 245, 247, 0.55)';
        ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(ch.chord, cx + 4, waveTop + 14);
        lastChordX = cx;
      }
    }

    // 4. Dual-Layer Studio Oscilloscope Waveform (Light Blue halo + White core vs Attenuated Red tail)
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

      if (x > cutX) {
        ctx.fillStyle = 'rgba(255, 69, 58, 0.28)';
        ctx.fillRect(x, topY, 1, barH);
      } else {
        // Light-blue outer peak halo + pure white body
        ctx.fillStyle = 'rgba(100, 210, 255, 0.28)';
        ctx.fillRect(x, topY, 1, barH);
        const coreTop = midY - mx * ampHalfH * 0.78;
        const coreBot = midY - mn * ampHalfH * 0.78;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
        ctx.fillRect(x, coreTop, 1, Math.max(1, coreBot - coreTop));
      }
    }

    // 5. Discarded Tail Wash & Clean Architectural Red Boundary
    const clampedCutX = Math.max(0, Math.min(w, cutX));
    if (cutEndSec < duration - 0.002 && cutX < w) {
      const overlayStartX = Math.max(0, cutX);
      ctx.fillStyle = 'rgba(255, 69, 58, 0.08)';
      ctx.fillRect(overlayStartX, waveTop, w - overlayStartX, waveH);

      ctx.save();
      ctx.beginPath();
      ctx.rect(overlayStartX, waveTop, w - overlayStartX, waveH);
      ctx.clip();
      ctx.strokeStyle = 'rgba(255, 69, 58, 0.12)';
      ctx.lineWidth = 1;
      for (let hx = overlayStartX - waveH; hx < w + waveH; hx += 20) {
        ctx.beginPath();
        ctx.moveTo(hx, h);
        ctx.lineTo(hx + waveH, waveTop);
        ctx.stroke();
      }
      ctx.restore();

      const removedSec = Math.max(0, duration - cutEndSec);
      const tailText = `Descartado -${removedSec.toFixed(2)} s`;
      const availTailW = w - overlayStartX;
      if (availTailW > 132) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.88)';
        ctx.fillRect(overlayStartX + 12, h - 28, Math.min(148, availTailW - 24), 20);
        ctx.strokeStyle = 'rgba(255, 69, 58, 0.36)';
        ctx.strokeRect(overlayStartX + 12, h - 28, Math.min(148, availTailW - 24), 20);
        ctx.fillStyle = '#FF453A';
        ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(tailText, overlayStartX + 19, h - 14.5);
      }
    }

    // 6. Live Fade-Out Curve Envelope in Light Blue (#64D2FF)
    const fadeOutSec = Math.max(0, fadeOutMs / 1000);
    if (fadeOutSec > 0.002) {
      const fadeStartSec = Math.max(0, cutEndSec - fadeOutSec);
      const fx0 = secToX(fadeStartSec);
      const fx1 = secToX(cutEndSec);
      if (fx1 > 0 && fx0 < w && fx1 > fx0 + 2) {
        const visFx0 = Math.max(0, fx0);
        const visFx1 = Math.min(w, fx1);

        ctx.fillStyle = 'rgba(100, 210, 255, 0.13)';
        ctx.beginPath();
        ctx.moveTo(visFx0, midY);
        const steps = Math.max(20, Math.round(visFx1 - visFx0));
        for (let s = 0; s <= steps; s++) {
          const px = visFx0 + (s / steps) * (visFx1 - visFx0);
          const p01 = (px - fx0) / Math.max(1, fx1 - fx0);
          const g = computeFadeOutGain(p01, fadeOutCurve);
          ctx.lineTo(px, midY - g * ampHalfH);
        }
        ctx.lineTo(visFx1, midY);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = '#64D2FF';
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

        // Fade-Out start node dot
        if (fx0 >= 0 && fx0 <= w) {
          ctx.fillStyle = '#64D2FF';
          ctx.beginPath();
          ctx.arc(fx0, midY - ampHalfH, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.lineWidth = 1;
      }
    }

    // 7. Fixed 0:00 Anchor Line (Light Blue)
    if (viewStartSec < 0.05) {
      const zeroX = Math.max(0, secToX(0));
      ctx.strokeStyle = 'rgba(100, 210, 255, 0.72)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(zeroX + 1, waveTop);
      ctx.lineTo(zeroX + 1, h);
      ctx.stroke();

      ctx.fillStyle = 'rgba(6, 8, 12, 0.92)';
      ctx.fillRect(zeroX + 6, h - 26, 62, 18);
      ctx.strokeStyle = 'rgba(100, 210, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(zeroX + 6, h - 26, 62, 18);
      ctx.fillStyle = '#64D2FF';
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText('0:00 fijo', zeroX + 12, h - 13.5);
    }

    // 8. Draggable Surgical Red Blade (cutEndSec)
    if (cutX >= -8 && cutX <= w + 8) {
      const drawCutX = Math.max(1, Math.min(w - 1, clampedCutX));
      ctx.strokeStyle = isDraggingHandle || hoveringHandle ? '#FF6961' : '#FF453A';
      ctx.lineWidth = isDraggingHandle || hoveringHandle ? 3 : 2;
      ctx.beginPath();
      ctx.moveTo(drawCutX, 0);
      ctx.lineTo(drawCutX, h);
      ctx.stroke();

      // Machined Blade Grip Badge in Top Ruler
      const badgeW = 92;
      const badgeX = Math.max(4, Math.min(w - badgeW - 4, drawCutX - badgeW / 2));
      ctx.fillStyle = isDraggingHandle || hoveringHandle ? '#FF3B30' : '#E02424';
      ctx.fillRect(badgeX, 3, badgeW, 20);
      ctx.strokeStyle = 'rgba(255, 138, 128, 0.6)';
      ctx.lineWidth = 1;
      ctx.strokeRect(badgeX, 3, badgeW, 20);

      // Twin vertical grip ticks
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.fillRect(badgeX + 6, 8, 1.5, 10);
      ctx.fillRect(badgeX + 9.5, 8, 1.5, 10);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(formatTimeShort(cutEndSec), badgeX + 16, 16.5);
    }

    // 9. Playhead Needle in Crisp Light Blue (#64D2FF)
    if (playheadSec >= viewStartSec && playheadSec <= viewEndSec) {
      const px = secToX(playheadSec);
      ctx.strokeStyle = '#64D2FF';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();

      ctx.fillStyle = '#64D2FF';
      ctx.beginPath();
      ctx.moveTo(px - 5, 0);
      ctx.lineTo(px + 5, 0);
      ctx.lineTo(px, 7);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 1;
    }

    // 10. Hover Crosshair Guide
    if (
      hoverSec !== null &&
      !isDraggingHandle &&
      hoverSec >= viewStartSec &&
      hoverSec <= viewEndSec
    ) {
      const hx = secToX(hoverSec);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, waveTop);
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

  // Overview Navigator Rail Logic
  const metrics = computeHorizontalThumbMetrics(duration, viewStartSec, zoom);
  const canScroll = duration > 0 && zoom > 1.01;
  const playheadPct =
    duration > 0 ? Math.max(0, Math.min(100, (playheadSec / duration) * 100)) : 0;
  const stepAmount = 0.18 / Math.max(1, zoom);
  const currentStartNorm =
    duration > 0 ? clampHorizontalScrollNorm(viewStartSec / duration, zoom) : 0;

  const beginOverviewDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    mode: 'track' | 'move' | 'left' | 'right'
  ) => {
    if (duration <= 0 || !overviewTrackRef.current) return;
    e.preventDefault();
    e.stopPropagation();

    const rect = overviewTrackRef.current.getBoundingClientRect();
    const trackW = Math.max(80, rect.width);

    if (mode === 'track') {
      const clickNorm = Math.max(0, Math.min(1, (e.clientX - rect.left) / trackW));
      if (!canScroll) {
        onSeekSec(Math.max(0, Math.min(cutEndSec, clickNorm * duration)));
        overviewDragRef.current = {
          mode: 'scrub-seek',
          startClientX: e.clientX,
          startNormStart: 0,
          startNormEnd: 1,
          startProgress: 0,
          maxScrollNorm: 0,
          usableTrackFraction: 0,
          trackWidth: trackW,
          trackLeft: rect.left,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
      const halfSpanNorm = 0.5 / Math.max(1, zoom);
      setScrollNorm(clampHorizontalScrollNorm(clickNorm - halfSpanNorm, zoom));
      return;
    }

    const startNormStart = clampHorizontalScrollNorm(viewStartSec / duration, zoom);
    const startNormEnd = Math.min(1, startNormStart + (viewEndSec - viewStartSec) / duration);
    overviewDragRef.current = {
      mode,
      startClientX: e.clientX,
      startNormStart,
      startNormEnd,
      startProgress: metrics.scrollProgress,
      maxScrollNorm: metrics.maxScrollNorm,
      usableTrackFraction: metrics.usableTrackFraction,
      trackWidth: trackW,
      trackLeft: rect.left,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const moveOverviewDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = overviewDragRef.current;
    if (!drag || duration <= 0) return;
    e.preventDefault();

    if (drag.mode === 'scrub-seek') {
      const norm = Math.max(0, Math.min(1, (e.clientX - drag.trackLeft) / drag.trackWidth));
      onSeekSec(Math.max(0, Math.min(cutEndSec, norm * duration)));
      return;
    }

    const deltaPx = e.clientX - drag.startClientX;
    if (drag.mode === 'move') {
      if (drag.maxScrollNorm <= 1e-6 || drag.usableTrackFraction <= 1e-6) return;
      const usablePx = Math.max(12, drag.usableTrackFraction * drag.trackWidth);
      const nextProg = Math.max(0, Math.min(1, drag.startProgress + deltaPx / usablePx));
      setScrollNorm(clampHorizontalScrollNorm(nextProg * drag.maxScrollNorm, zoom));
      return;
    }

    const minSpan = 1 / MAX_HORIZONTAL_ZOOM;
    const deltaNorm = deltaPx / drag.trackWidth;
    if (drag.mode === 'left') {
      const nextStart = Math.max(0, Math.min(drag.startNormEnd - minSpan, drag.startNormStart + deltaNorm));
      const nextSpan = Math.max(minSpan, drag.startNormEnd - nextStart);
      const nextZoom = Math.max(MIN_HORIZONTAL_ZOOM, Math.min(MAX_HORIZONTAL_ZOOM, 1 / nextSpan));
      setZoom(nextZoom);
      setScrollNorm(clampHorizontalScrollNorm(nextStart, nextZoom));
      return;
    }

    const nextEnd = Math.min(1, Math.max(drag.startNormStart + minSpan, drag.startNormEnd + deltaNorm));
    const nextSpan = Math.max(minSpan, nextEnd - drag.startNormStart);
    const nextZoom = Math.max(MIN_HORIZONTAL_ZOOM, Math.min(MAX_HORIZONTAL_ZOOM, 1 / nextSpan));
    setZoom(nextZoom);
    setScrollNorm(clampHorizontalScrollNorm(drag.startNormStart, nextZoom));
  };

  const endOverviewDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!overviewDragRef.current) return;
    overviewDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  // Overview Minimap Bars (White kept vs Red tail)
  const overviewBars = useMemo(() => {
    if (!buffer || duration <= 0) return null;
    const ch0 = buffer.getChannelData(0);
    const bars = 120;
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
      vals.push(Math.max(12, Math.min(92, Math.round(pk * 100))));
    }
    const cutPct = (cutEndSec / duration) * 100;
    return (
      <div className="w-full h-full flex items-center gap-[1px] px-1.5 relative overflow-hidden">
        {vals.map((hPct, i) => {
          const pct = ((i + 0.5) / bars) * 100;
          return (
            <div
              key={i}
              className="flex-1 rounded-[1px]"
              style={{
                height: `${hPct}%`,
                backgroundColor:
                  pct > cutPct ? 'rgba(255, 69, 58, 0.45)' : 'rgba(255, 255, 255, 0.52)',
              }}
            />
          );
        })}
      </div>
    );
  }, [buffer, duration, cutEndSec]);

  const activeZoomPreset = useMemo(() => {
    let best: number | null = null;
    for (const preset of ZOOM_PRESETS) {
      if (Math.abs(zoom - preset) < 0.35) best = preset;
    }
    return best;
  }, [zoom]);

  return (
    <div className="flex flex-col gap-3">
      {/* Stage Header: Clean Guidance + Zoom Segmented Rail */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-[13px] text-[var(--se-ink-secondary)]">
          <span className="inline-flex items-center gap-1.5 text-[var(--se-ink)] font-medium">
            <Scissors size={14} className="text-[var(--se-red)]" />
            <span>Arrastra la cuchilla roja para definir el final o usa Shift + clic</span>
          </span>
          {hoverSec !== null && duration > 0 && (
            <span className="se-tnum text-xs text-[var(--se-ice)]">
              Cursor {formatTimeShort(hoverSec)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={focusTailZoom}
            disabled={!buffer}
            className="se-btn se-btn-danger-outline px-3 h-8 text-xs"
            title="Enfocar con zoom el punto de corte final"
          >
            <Focus size={13} />
            <span>Enfocar final</span>
          </button>

          <button
            type="button"
            onClick={() => applyZoomFactor(zoom / 1.5)}
            disabled={!buffer || zoom <= 1.05}
            className="se-btn se-btn-ghost w-8 h-8 p-0"
            title="Alejar zoom"
            aria-label="Alejar zoom"
          >
            <ZoomOut size={13} />
          </button>

          <div className="se-segmented" role="group" aria-label="Niveles de zoom">
            {ZOOM_PRESETS.map((preset) => {
              const isActive = activeZoomPreset === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={!buffer}
                  data-active={isActive}
                  onClick={() => applyZoomFactor(preset)}
                  className="se-segmented-btn se-tnum px-2.5 py-1 text-[11.5px]"
                >
                  {isActive && (
                    <motion.span
                      layoutId="se-canvas-zoom"
                      className="se-segmented-pill"
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : { type: 'spring', stiffness: 460, damping: 34, mass: 0.75 }
                      }
                    />
                  )}
                  <span className="relative z-10">{preset}x</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => applyZoomFactor(zoom * 1.5)}
            disabled={!buffer || zoom >= 63.5}
            className="se-btn se-btn-ghost w-8 h-8 p-0"
            title="Acercar zoom"
            aria-label="Acercar zoom"
          >
            <ZoomIn size={13} />
          </button>
        </div>
      </div>

      {/* Pure Black High-DPI Waveform Oscilloscope */}
      <div className="relative w-full h-[268px] md:h-[312px] rounded-xl overflow-hidden border border-[var(--se-hairline-strong)] bg-[#000000]">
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

      {/* Custom Apple Black + Light Blue Overview Navigator Rail */}
      <div
        className="flex items-center gap-1.5 select-none"
        role="group"
        aria-label="Navegador horizontal de la pista"
      >
        <button
          type="button"
          disabled={!canScroll}
          onClick={() => setScrollNorm(0)}
          className="se-btn se-btn-ghost w-7 h-7 p-0 rounded-lg"
          title="Ir al inicio de la pista"
        >
          <ChevronsLeft size={13} />
        </button>
        <button
          type="button"
          disabled={!canScroll}
          onClick={() => setScrollNorm(clampHorizontalScrollNorm(currentStartNorm - stepAmount, zoom))}
          className="se-btn se-btn-ghost w-7 h-7 p-0 rounded-lg"
          title="Desplazar a la izquierda"
        >
          <ChevronLeft size={13} />
        </button>

        <div
          ref={overviewTrackRef}
          onPointerDown={(e) => beginOverviewDrag(e, 'track')}
          onPointerMove={moveOverviewDrag}
          onPointerUp={endOverviewDrag}
          onPointerCancel={endOverviewDrag}
          onDoubleClick={(e) => {
            if (duration <= 0 || !overviewTrackRef.current) return;
            if (zoom > 1.1) {
              setZoom(1);
              setScrollNorm(0);
            } else {
              const rect = overviewTrackRef.current.getBoundingClientRect();
              const clickNorm = Math.max(
                0,
                Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))
              );
              const next = computeAnchoredHorizontalZoom({
                duration,
                currentZoom: zoom,
                currentScrollNorm: currentStartNorm,
                nextZoomRaw: 4,
                anchorNorm01: clickNorm,
              });
              setZoom(next.zoom);
              setScrollNorm(next.scrollNorm);
            }
          }}
          className="relative flex-1 h-8 rounded-lg overflow-hidden border border-[var(--se-hairline)] bg-[#050608] cursor-pointer"
          title="Arrastra el visor azul claro para navegar o sus bordes para ajustar el zoom (doble clic 1x/4x)"
        >
          {overviewBars}

          {duration > 0 && (
            <div
              style={{ left: `${playheadPct}%` }}
              className="absolute top-0 bottom-0 w-[1.5px] bg-[var(--se-ice)] pointer-events-none z-10"
            />
          )}

          <div
            onPointerDown={(e) => beginOverviewDrag(e, 'move')}
            onPointerMove={moveOverviewDrag}
            onPointerUp={endOverviewDrag}
            onPointerCancel={endOverviewDrag}
            style={{
              left: `${metrics.visualLeftPct}%`,
              width: `${metrics.visualWidthPct}%`,
              backgroundColor: 'rgba(100, 210, 255, 0.12)',
              borderColor: 'rgba(100, 210, 255, 0.65)',
            }}
            className={`absolute top-0 bottom-0 border rounded-md flex items-center justify-between z-20 ${
              canScroll ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
            }`}
          >
            <div
              onPointerDown={(e) => beginOverviewDrag(e, 'left')}
              onPointerMove={moveOverviewDrag}
              onPointerUp={endOverviewDrag}
              onPointerCancel={endOverviewDrag}
              className="w-2 h-full cursor-ew-resize flex items-center justify-center shrink-0"
              title="Ajustar zoom desde borde izquierdo"
            >
              <span className="w-[2px] h-3.5 rounded-full bg-[var(--se-ice)]" />
            </div>

            <div className="flex items-center gap-[2px] pointer-events-none opacity-80">
              <span className="w-[1.5px] h-2.5 rounded-full bg-[var(--se-white)]" />
              <span className="w-[1.5px] h-3.5 rounded-full bg-[var(--se-white)]" />
              <span className="w-[1.5px] h-2.5 rounded-full bg-[var(--se-white)]" />
            </div>

            <div
              onPointerDown={(e) => beginOverviewDrag(e, 'right')}
              onPointerMove={moveOverviewDrag}
              onPointerUp={endOverviewDrag}
              onPointerCancel={endOverviewDrag}
              className="w-2 h-full cursor-ew-resize flex items-center justify-center shrink-0"
              title="Ajustar zoom desde borde derecho"
            >
              <span className="w-[2px] h-3.5 rounded-full bg-[var(--se-ice)]" />
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={!canScroll}
          onClick={() => setScrollNorm(clampHorizontalScrollNorm(currentStartNorm + stepAmount, zoom))}
          className="se-btn se-btn-ghost w-7 h-7 p-0 rounded-lg"
          title="Desplazar a la derecha"
        >
          <ChevronRight size={13} />
        </button>
        <button
          type="button"
          disabled={!canScroll}
          onClick={() => setScrollNorm(metrics.maxScrollNorm)}
          className="se-btn se-btn-ghost w-7 h-7 p-0 rounded-lg"
          title="Ir al final de la pista"
        >
          <ChevronsRight size={13} />
        </button>
      </div>
    </div>
  );
};

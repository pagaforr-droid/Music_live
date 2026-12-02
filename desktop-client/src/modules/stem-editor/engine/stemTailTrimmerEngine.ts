import { buildAdaptiveMidiGrid } from '../../mastering-pro/sampler/engine/adaptiveMidiGrid';
import type {
  FadeOutCurveType,
  TailSnapResolution,
  TailTrimOptions,
  TailTrimResult,
} from '../types/stemEditor.types';

export const MIN_REMAINING_DURATION_SEC = 0.1;

/**
 * Searches within +/- maxWindowMs around targetSample for a zero-crossing (sign flip)
 * or minimum combined amplitude |L| + |R| to eliminate boundary clicks when cutting audio.
 */
export function findNearestZeroCrossingSample(
  left: Float32Array,
  right: Float32Array | null,
  targetSample: number,
  sampleRate: number,
  maxWindowMs = 4
): number {
  const totalLen = left.length;
  if (totalLen <= 1) return totalLen;

  const minRemainingSamples = Math.min(
    totalLen,
    Math.max(1, Math.round(MIN_REMAINING_DURATION_SEC * sampleRate))
  );
  const clampedTarget = Math.max(minRemainingSamples, Math.min(totalLen, Math.round(targetSample)));
  const halfWindow = Math.max(1, Math.round((Math.max(0, maxWindowMs) / 1000) * sampleRate));

  const searchStart = Math.max(minRemainingSamples, clampedTarget - halfWindow);
  const searchEnd = Math.min(totalLen, clampedTarget + halfWindow);

  let bestZeroSample = -1;
  let bestZeroDist = Infinity;

  let minAmpSample = clampedTarget;
  let minAmpVal = Infinity;

  for (let s = searchStart; s <= searchEnd; s++) {
    const idx = Math.min(totalLen - 1, s);
    const prevIdx = Math.max(0, idx - 1);

    const lCur = left[idx] ?? 0;
    const lPrev = left[prevIdx] ?? 0;
    const rCur = right ? (right[idx] ?? 0) : lCur;
    const rPrev = right ? (right[prevIdx] ?? 0) : lPrev;

    // Detect clean zero-crossing on mono mix or dominant channel
    const monoCur = 0.5 * (lCur + rCur);
    const monoPrev = 0.5 * (lPrev + rPrev);
    const crossedZero =
      (monoPrev <= 0 && monoCur >= 0) ||
      (monoPrev >= 0 && monoCur <= 0) ||
      (lPrev <= 0 && lCur >= 0 && Math.abs(lCur - lPrev) > 1e-6) ||
      (lPrev >= 0 && lCur <= 0 && Math.abs(lCur - lPrev) > 1e-6);

    const dist = Math.abs(s - clampedTarget);
    if (crossedZero && dist < bestZeroDist) {
      bestZeroDist = dist;
      bestZeroSample = s;
    }

    const amp = Math.abs(lCur) + Math.abs(rCur);
    if (amp < minAmpVal || (amp === minAmpVal && dist < Math.abs(minAmpSample - clampedTarget))) {
      minAmpVal = amp;
      minAmpSample = s;
    }
  }

  return bestZeroSample !== -1 ? bestZeroSample : minAmpSample;
}

/**
 * Computes normalized fade-out gain in [0, 1] at progress01 in [0, 1].
 * Guarantees exact 1.0 at progress=0 and exact 0.0 at progress=1.
 */
export function computeFadeOutGain(progress01: number, curve: FadeOutCurveType): number {
  const p = Number.isFinite(progress01) ? Math.max(0, Math.min(1, progress01)) : 1;
  if (p <= 0) return 1;
  if (p >= 1) return 0;

  switch (curve) {
    case 'linear':
      return 1 - p;
    case 'logarithmic':
      return Math.pow(1 - p, 2.2);
    case 'sine':
    default:
      return Math.cos(p * Math.PI * 0.5);
  }
}

/**
 * Performs a sample-exact Tail-Trim [0 .. cutEndSec] directly on PCM channel arrays.
 * Sample 0 is locked and never shifted, stretched, or resampled: Tempo (BPM) & phase remain 100% intact.
 */
export function trimAudioChannelsTail(params: {
  left: Float32Array;
  right?: Float32Array | null;
  sampleRate: number;
  options: TailTrimOptions;
}): TailTrimResult {
  const { left, right = null, sampleRate, options } = params;
  const safeSr = Math.max(8000, Math.round(sampleRate || 48000));
  const originalFrames = left.length;
  const originalDurationSec = originalFrames / safeSr;
  const numChannels: 1 | 2 = right ? 2 : 1;

  if (originalFrames === 0) {
    return {
      left: new Float32Array(0),
      right: new Float32Array(0),
      numChannels,
      sampleRate: safeSr,
      originalFrames: 0,
      trimmedFrames: 0,
      originalDurationSec: 0,
      trimmedDurationSec: 0,
      removedTailSec: 0,
      appliedCutSample: 0,
      fadeOutSamples: 0,
    };
  }

  const minSamples = Math.min(
    originalFrames,
    Math.max(1, Math.round(MIN_REMAINING_DURATION_SEC * safeSr))
  );
  const clampedCutSec = Number.isFinite(options.cutEndSec)
    ? Math.max(MIN_REMAINING_DURATION_SEC, Math.min(originalDurationSec, options.cutEndSec))
    : originalDurationSec;
  const rawCutSample = Math.max(minSamples, Math.min(originalFrames, Math.round(clampedCutSec * safeSr)));

  const appliedCutSample =
    rawCutSample < originalFrames && options.zeroCrossingSnap
      ? findNearestZeroCrossingSample(left, right, rawCutSample, safeSr, 4)
      : rawCutSample;

  const trimmedFrames = Math.max(minSamples, Math.min(originalFrames, appliedCutSample));
  const outLeft = new Float32Array(left.subarray(0, trimmedFrames));
  const outRight = right ? new Float32Array(right.subarray(0, trimmedFrames)) : new Float32Array(outLeft);

  const fadeOutSamples =
    options.fadeOutMs > 0
      ? Math.min(trimmedFrames, Math.round((Math.max(0, options.fadeOutMs) / 1000) * safeSr))
      : 0;

  if (fadeOutSamples > 0) {
    const fadeStart = trimmedFrames - fadeOutSamples;
    for (let i = 0; i < fadeOutSamples; i++) {
      const idx = fadeStart + i;
      const progress = (i + 1) / fadeOutSamples;
      const gain = computeFadeOutGain(progress, options.fadeOutCurve);
      outLeft[idx] *= gain;
      if (right) {
        outRight[idx] *= gain;
      } else {
        outRight[idx] = outLeft[idx];
      }
    }
  }

  const trimmedDurationSec = trimmedFrames / safeSr;
  const removedTailSec = Math.max(0, originalDurationSec - trimmedDurationSec);

  return {
    left: outLeft,
    right: outRight,
    numChannels,
    sampleRate: safeSr,
    originalFrames,
    trimmedFrames,
    originalDurationSec,
    trimmedDurationSec,
    removedTailSec,
    appliedCutSample: trimmedFrames,
    fadeOutSamples,
  };
}

/**
 * Renders a tail-trimmed AudioBuffer with identical sampleRate and channel layout.
 */
export function renderTailTrimmedAudioBuffer(
  ctx: BaseAudioContext,
  sourceBuffer: AudioBuffer,
  options: TailTrimOptions
): { buffer: AudioBuffer; telemetry: Omit<TailTrimResult, 'left' | 'right'> } {
  const numChannels = Math.min(2, Math.max(1, sourceBuffer.numberOfChannels)) as 1 | 2;
  const left = sourceBuffer.getChannelData(0);
  const right = numChannels > 1 ? sourceBuffer.getChannelData(1) : null;

  const result = trimAudioChannelsTail({
    left,
    right,
    sampleRate: sourceBuffer.sampleRate,
    options,
  });

  const outBuf = ctx.createBuffer(
    numChannels,
    Math.max(1, result.trimmedFrames),
    result.sampleRate
  );
  outBuf.copyToChannel(new Float32Array(result.left), 0);
  if (numChannels > 1) {
    outBuf.copyToChannel(new Float32Array(result.right), 1);
  }

  const { left: _l, right: _r, ...telemetry } = result;
  return { buffer: outBuf, telemetry };
}

/**
 * Scans backward from the end of the track using 10ms hop blocks to find the last signal
 * exceeding thresholdDb (e.g., -58 dBFS), returning a suggested cut time with releasePaddingMs.
 */
export function detectTrailingSilenceCutSec(params: {
  left: Float32Array;
  right?: Float32Array | null;
  sampleRate: number;
  thresholdDb?: number;
  releasePaddingMs?: number;
}): { suggestedCutSec: number; detectedSilenceTailSec: number } {
  const { left, right = null, sampleRate, thresholdDb = -58, releasePaddingMs = 250 } = params;
  const safeSr = Math.max(8000, Math.round(sampleRate || 48000));
  const totalFrames = left.length;
  const durationSec = totalFrames / safeSr;

  if (totalFrames === 0 || durationSec <= MIN_REMAINING_DURATION_SEC) {
    return { suggestedCutSec: durationSec, detectedSilenceTailSec: 0 };
  }

  const thresholdLinear = Math.pow(10, thresholdDb / 20);
  const hopSamples = Math.max(1, Math.round(0.01 * safeSr)); // 10ms blocks
  let lastActiveSample = -1;

  for (let blockEnd = totalFrames; blockEnd > 0; blockEnd -= hopSamples) {
    const blockStart = Math.max(0, blockEnd - hopSamples);
    let blockPeak = 0;
    for (let i = blockStart; i < blockEnd; i++) {
      const aL = Math.abs(left[i] ?? 0);
      const aR = right ? Math.abs(right[i] ?? 0) : 0;
      const peak = aL > aR ? aL : aR;
      if (peak > blockPeak) blockPeak = peak;
    }
    if (blockPeak > thresholdLinear) {
      lastActiveSample = blockEnd;
      break;
    }
  }

  if (lastActiveSample < 0) {
    return {
      suggestedCutSec: Math.min(durationSec, Math.max(MIN_REMAINING_DURATION_SEC, releasePaddingMs / 1000)),
      detectedSilenceTailSec: Math.max(0, durationSec - MIN_REMAINING_DURATION_SEC),
    };
  }

  const paddingSamples = Math.round((Math.max(0, releasePaddingMs) / 1000) * safeSr);
  const paddedSample = Math.min(totalFrames, lastActiveSample + paddingSamples);
  const suggestedCutSec = Math.max(
    MIN_REMAINING_DURATION_SEC,
    Math.min(durationSec, paddedSample / safeSr)
  );
  const detectedSilenceTailSec = Math.max(0, durationSec - suggestedCutSec);

  return { suggestedCutSec, detectedSilenceTailSec };
}

/**
 * Snaps a raw tail cut timestamp to the nearest musical subdivision (Bar, 1/4, 1/8, 1/16, 1/32)
 * when BPM > 0 and resolution !== 'off'. Never alters tempo or offset.
 */
export function snapCutSecToMusicalGrid(params: {
  rawSec: number;
  durationSec: number;
  resolution: TailSnapResolution;
  bpm?: number;
  firstBeatOffset?: number;
  beatTimes?: number[];
  downbeats?: number[];
}): number {
  const { rawSec, durationSec, resolution, bpm, firstBeatOffset = 0, beatTimes, downbeats } = params;
  const clamped = Math.max(
    MIN_REMAINING_DURATION_SEC,
    Math.min(durationSec, Number.isFinite(rawSec) ? rawSec : durationSec)
  );

  if (resolution === 'off' || !bpm || bpm <= 0 || durationSec <= 0) {
    return clamped;
  }

  const viewStartSec = Math.max(0, clamped - 10);
  const viewEndSec = Math.min(durationSec, clamped + 10);
  if (viewEndSec <= viewStartSec) return clamped;

  const grid = buildAdaptiveMidiGrid({
    duration: durationSec,
    viewStartSec,
    viewEndSec,
    viewportWidthPx: 6000,
    bpm,
    beatOffsetSec: firstBeatOffset,
    beatTimes,
    downbeats,
    resolutionMode: resolution === 'bar' ? '1/4' : resolution,
  });

  const candidates =
    resolution === 'bar' ? grid.lines.filter((gl) => gl.isDownbeat) : grid.lines;
  if (candidates.length === 0) return clamped;

  let bestSec = clamped;
  let bestDist = Infinity;
  for (const gl of candidates) {
    const candidateSec = Math.max(MIN_REMAINING_DURATION_SEC, Math.min(durationSec, gl.sec));
    const dist = Math.abs(candidateSec - clamped);
    if (dist < bestDist) {
      bestDist = dist;
      bestSec = candidateSec;
    }
  }

  return bestSec;
}

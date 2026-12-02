import { describe, expect, it } from 'vitest';
import {
  computeFadeOutGain,
  detectTrailingSilenceCutSec,
  findNearestZeroCrossingSample,
  snapCutSecToMusicalGrid,
  trimAudioChannelsTail,
} from '../engine/stemTailTrimmerEngine';

describe('Stem Tail-Trimmer DSP Engine (Tempo-Lock End-Only Cut)', () => {
  it('preserves sample 0 through cutSample - fadeSamples bit-for-bit, keeping 120 BPM pulse phase and sampleRate 100% intact', () => {
    const sampleRate = 48000;
    const durationSec = 10;
    const totalSamples = sampleRate * durationSec;
    const left = new Float32Array(totalSamples);
    const right = new Float32Array(totalSamples);

    // Synthesize 120 BPM quarter-note clicks (every 0.500s = 24000 samples)
    const beatSamples = sampleRate * 0.5;
    for (let s = 0; s < totalSamples; s++) {
      const withinBeat = s % beatSamples;
      const pulse = withinBeat < 200 ? Math.sin((withinBeat / 200) * Math.PI) * 0.85 : 0;
      left[s] = pulse;
      right[s] = -pulse * 0.7;
    }

    const res = trimAudioChannelsTail({
      left,
      right,
      sampleRate,
      options: {
        cutEndSec: 6.0,
        fadeOutMs: 10,
        fadeOutCurve: 'sine',
        zeroCrossingSnap: false,
      },
    });

    expect(res.sampleRate).toBe(48000);
    expect(res.numChannels).toBe(2);
    expect(res.originalFrames).toBe(480000);
    expect(res.trimmedFrames).toBe(288000);
    expect(res.trimmedDurationSec).toBeCloseTo(6.0, 5);
    expect(res.removedTailSec).toBeCloseTo(4.0, 5);

    const fadeStart = res.trimmedFrames - res.fadeOutSamples;
    // Bit-exact verification before fade-out tail (guarantees 0% tempo or phase drift)
    for (let i = 0; i < fadeStart; i++) {
      expect(res.left[i]).toBe(left[i]);
      expect(res.right[i]).toBe(right[i]);
    }
    // Channel independence preserved
    expect(res.left[100]).toBeGreaterThan(0);
    expect(res.right[100]).toBeLessThan(0);
  });

  it('snaps cut boundary to nearest zero-crossing within +/-4ms on a 440Hz sine wave', () => {
    const sr = 48000;
    const len = sr * 2;
    const left = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      left[i] = Math.sin(2 * Math.PI * 440 * (i / sr));
    }

    // Pick an arbitrary sample mid-cycle away from 0
    const rawTarget = Math.round(1.23456 * sr);
    const snapped = findNearestZeroCrossingSample(left, null, rawTarget, sr, 4);

    const maxWindowSamples = Math.round(0.004 * sr);
    expect(Math.abs(snapped - rawTarget)).toBeLessThanOrEqual(maxWindowSamples);
    const idx = Math.min(len - 1, snapped);
    const prevIdx = Math.max(0, idx - 1);
    const crossedOrMinimal =
      left[prevIdx] * left[idx] <= 0 || Math.abs(left[idx]) < 0.08;
    expect(crossedOrMinimal).toBe(true);
  });

  it('applies sine, linear, and logarithmic fade-out curves reaching exact 0.0 at final sample', () => {
    const sr = 48000;
    const len = sr * 2;
    const constant = new Float32Array(len).fill(0.8);

    for (const curve of ['sine', 'linear', 'logarithmic'] as const) {
      expect(computeFadeOutGain(0, curve)).toBe(1);
      expect(computeFadeOutGain(1, curve)).toBe(0);

      const res = trimAudioChannelsTail({
        left: constant,
        sampleRate: sr,
        options: {
          cutEndSec: 1.5,
          fadeOutMs: 100,
          fadeOutCurve: curve,
          zeroCrossingSnap: false,
        },
      });

      const fadeStart = res.trimmedFrames - res.fadeOutSamples;
      expect(res.left[fadeStart - 1]).toBeCloseTo(0.8, 5);
      expect(res.left[Math.floor((fadeStart + res.trimmedFrames) / 2)]).toBeGreaterThan(0);
      expect(res.left[Math.floor((fadeStart + res.trimmedFrames) / 2)]).toBeLessThan(0.8);
      expect(res.left[res.trimmedFrames - 1]).toBe(0);
    }
  });

  it('auto-detects trailing silence and proposes a padded tail cut point', () => {
    const sr = 44100;
    const totalSec = 8;
    const left = new Float32Array(sr * totalSec);
    // Audio stops cleanly at 5.0s; 5.0s..8.0s is pure digital silence
    const signalEnd = Math.round(5.0 * sr);
    for (let i = 0; i < signalEnd; i++) {
      left[i] = 0.4 * Math.sin(2 * Math.PI * 220 * (i / sr));
    }

    const { suggestedCutSec, detectedSilenceTailSec } = detectTrailingSilenceCutSec({
      left,
      sampleRate: sr,
      thresholdDb: -58,
      releasePaddingMs: 250,
    });

    expect(suggestedCutSec).toBeCloseTo(5.25, 1);
    expect(detectedSilenceTailSec).toBeCloseTo(2.75, 1);
  });

  it('snaps tail cut point accurately to musical bars and 1/16 subdivisions at 120 BPM', () => {
    // At 120 BPM, 1 beat = 0.5s, 1 bar (4/4) = 2.0s, 1/16 = 0.125s
    const barSnap = snapCutSecToMusicalGrid({
      rawSec: 6.18,
      durationSec: 12,
      resolution: 'bar',
      bpm: 120,
      firstBeatOffset: 0,
    });
    expect(barSnap).toBeCloseTo(6.0, 2);

    const sixteenthSnap = snapCutSecToMusicalGrid({
      rawSec: 6.14,
      durationSec: 12,
      resolution: '1/16',
      bpm: 120,
      firstBeatOffset: 0,
    });
    expect(sixteenthSnap).toBeCloseTo(6.125, 2);
  });
});

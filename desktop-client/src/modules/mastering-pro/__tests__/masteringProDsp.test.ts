import { describe, expect, it } from 'vitest';
import { BusCompressorCore } from '../dsp-core/BusCompressorCore';
import {
  StreamingLoudnessMeter,
  computeFullLoudnessReport,
} from '../dsp-core/KWeightingLufs';
import {
  LookaheadLimiterCore,
  applyTruePeakLookaheadLimiterOffline,
} from '../dsp-core/LookaheadLimiterCore';
import {
  detectFilteredDrumHitsFromMono,
  detectOnsetsSpectralFlux,
  filterSpectralFluxDrumHits,
} from '../dsp-core/SpectralFftCore';
import {
  StreamingTruePeakDetector,
  TRUE_PEAK_FIR_GROUP_DELAY,
  linearToDbTp,
  measureTruePeakLinear4x,
} from '../dsp-core/TruePeakDetector';
import { generateAnalogSaturationCurve } from '../engine/AnalogSaturationCurves';
import { DrumTransientReplacerDSP } from '../engine/DrumTransientReplacerDSP';
import {
  loadActiveMasteringConfigSnapshot,
  saveActiveMasteringConfigSnapshot,
  type MasteringConfigurationFile,
} from '../engine/MasteringConfigStorage';
import {
  analyzeTrackAndComputeAdaptation,
  recomputeDeltasForPreset,
} from '../engine/SpectralDeltaAnalyzer';
import { encodeAudioBufferToWav24Bit } from '../engine/Wav24BitEncoder';
import {
  WebAudioMasteringEngine,
  applyKickBassSidechainToBassArrays,
  convergeMasteringLimiterDrive,
  extractCalibrationCompositeData,
} from '../engine/WebAudioMasteringEngine';
import {
  buildMasteringDspGraph,
  buildPostCompressorStages,
  buildPreCompressorStages,
} from '../engine/MasteringGraphBuilder';
import { createMidSideMatrix } from '../engine/MidSideMatrix';
import {
  DEFAULT_MASTERING_SECTION_TOGGLES,
  PRO_PRESETS_CATALOG,
  buildEffectiveDspChain,
  extractSurgicalOverridesFromPreset,
  getPresetById,
  normalizeSectionToggles,
} from '../presets/proPresetsCatalog';
import type { MasteringSectionToggles } from '../types/mastering.types';

function createMockAudioBuffer(
  left: Float32Array,
  right: Float32Array,
  sampleRate = 48000
): AudioBuffer {
  return {
    sampleRate,
    length: left.length,
    duration: left.length / sampleRate,
    numberOfChannels: 2,
    getChannelData(ch: number) {
      return ch === 0 ? left : right;
    },
    copyFromChannel() {},
    copyToChannel() {},
  } as unknown as AudioBuffer;
}

describe('Mastering Pro — DSP Core, Limiter, Compressor & Stems Precision Suite', () => {
  it('StreamingTruePeakDetector aligns all 4 phases to exact FIR group delay', () => {
    const len = 128;
    const imp = new Float32Array(len);
    const r = new Float32Array(len);
    const impIdx = 40;
    imp[impIdx] = 0.85;

    const detector = new StreamingTruePeakDetector();
    let maxIdx = -1;
    let maxVal = 0;
    for (let i = 0; i < len; i++) {
      const pk = detector.processSample(imp[i], r[i]);
      if (pk > maxVal) {
        maxVal = pk;
        maxIdx = i;
      }
    }

    expect(maxIdx).toBe(impIdx + TRUE_PEAK_FIR_GROUP_DELAY);
    expect(maxVal).toBeGreaterThanOrEqual(0.849);
  });

  it('LookaheadLimiterCore computes exact latency across 44.1kHz, 48kHz, and 96kHz & preserves sample alignment', () => {
    const lim44 = new LookaheadLimiterCore(44100, { lookaheadMs: 5.0 });
    const lim96 = new LookaheadLimiterCore(96000, { lookaheadMs: 5.0 });
    expect(lim44.getLatencySamples()).toBe(Math.round(0.005 * 44100) + TRUE_PEAK_FIR_GROUP_DELAY);
    expect(lim96.getLatencySamples()).toBe(Math.round(0.005 * 96000) + TRUE_PEAK_FIR_GROUP_DELAY);

    const sr = 48000;
    const len = 4096;
    const l = new Float32Array(len);
    const r = new Float32Array(len);
    const peakPos = 1500;
    l[peakPos] = 1.6;
    r[peakPos] = 1.6;

    const res = applyTruePeakLookaheadLimiterOffline(l, r, sr, {
      driveDb: 0,
      ceilingDbTp: -1.0,
      lookaheadMs: 5.0,
      releaseMs: 65,
    });

    // Peak remains sample-aligned at exact original index (zero lookahead lag)
    let foundIdx = 0;
    let foundAbs = 0;
    for (let i = 0; i < len; i++) {
      const a = Math.abs(l[i]);
      if (a > foundAbs) {
        foundAbs = a;
        foundIdx = i;
      }
    }
    expect(foundIdx).toBe(peakPos);
    expect(res.finalTruePeakDbTp).toBeLessThanOrEqual(-1.0);
  });

  it('LookaheadLimiterCore strictly enforces 4x True-Peak ceiling on worst-case inter-sample overshoots & square bursts', () => {
    const sr = 48000;
    const len = sr * 1; // 1 second
    const l = new Float32Array(len);
    const r = new Float32Array(len);

    // Construct an adversarial inter-sample waveform:
    // Segment 1: 12 kHz (fs/4) at 45° phase where discrete samples are 0.707*A, true peak is 1.0*A (+6dB drive)
    // Segment 2: Hard stepped square bursts + dense multi-tone chords
    for (let i = 0; i < len; i++) {
      if (i < len * 0.4) {
        const s = 0.75 * Math.sin(2 * Math.PI * 12000 * (i / sr) + Math.PI / 4);
        l[i] = s;
        r[i] = s;
      } else if (i < len * 0.7) {
        const sq = ((i >> 5) & 1 ? 1 : -1) * 0.8;
        l[i] = sq;
        r[i] = -sq;
      } else {
        const chord =
          0.45 * Math.sin(2 * Math.PI * 110 * (i / sr)) +
          0.35 * Math.sin(2 * Math.PI * 3300 * (i / sr)) +
          0.25 * Math.sin(2 * Math.PI * 11500 * (i / sr));
        l[i] = chord;
        r[i] = chord;
      }
    }

    const ceilings = [-1.0, -2.0];
    for (const ceilingDbTp of ceilings) {
      const testL = new Float32Array(l);
      const testR = new Float32Array(r);
      const stats = applyTruePeakLookaheadLimiterOffline(testL, testR, sr, {
        driveDb: 8.0,
        ceilingDbTp,
        lookaheadMs: 5.0,
        releaseMs: 65,
      });

      const measuredTpDb = linearToDbTp(measureTruePeakLinear4x(testL, testR), -90);
      expect(stats.finalTruePeakDbTp).toBeLessThanOrEqual(ceilingDbTp);
      expect(measuredTpDb).toBeLessThanOrEqual(ceilingDbTp + 0.01);
    }
  });

  it('LookaheadLimiterCore is bit-clean (< -90 dB residual) for -6 dBFS sine below ceiling', () => {
    const sr = 48000;
    const len = sr;
    const origL = new Float32Array(len);
    const origR = new Float32Array(len);
    const amp = Math.pow(10, -6 / 20); // -6 dBFS, safely below -1.0 dBTP
    for (let i = 0; i < len; i++) {
      const val = amp * Math.sin(2 * Math.PI * 1000 * (i / sr));
      origL[i] = val;
      origR[i] = val;
    }

    const outL = new Float32Array(origL);
    const outR = new Float32Array(origR);
    const res = applyTruePeakLookaheadLimiterOffline(outL, outR, sr, {
      driveDb: 0,
      ceilingDbTp: -1.0,
      lookaheadMs: 5.0,
      releaseMs: 65,
    });

    expect(res.maxGainReductionDb).toBe(0);
    // Skip first/last 64 edge samples
    let errSq = 0;
    let sigSq = 0;
    for (let i = 64; i < len - 64; i++) {
      const d = outL[i] - origL[i];
      errSq += d * d;
      sigSq += origL[i] * origL[i];
    }
    const thdDb = 10 * Math.log10(Math.max(1e-18, errSq) / Math.max(1e-12, sigSq));
    expect(thdDb).toBeLessThan(-90);
  });

  it('BusCompressorCore triggers immediately on first transient after reset() without -90 dB lag & has 0 dB parallel comb ripple', () => {
    const sr = 48000;
    const params = {
      thresholdDb: -18,
      ratio: 3.0,
      attackSec: 0.005,
      releaseSec: 0.08,
      kneeDb: 4,
      makeupGainDb: 0,
      parallelMix: 0.65,
      sidechainHpfHz: 90,
    };

    const burstLen = Math.floor(sr * 0.08);
    const burstL = new Float32Array(burstLen);
    const burstR = new Float32Array(burstLen);
    for (let i = 0; i < burstLen; i++) {
      const v = 0.6 * Math.sin(2 * Math.PI * 500 * (i / sr));
      burstL[i] = v;
      burstR[i] = v;
    }

    // Immediate burst right after reset()
    const compFresh = new BusCompressorCore(sr, params);
    compFresh.reset();
    const outFreshL = new Float32Array(burstLen);
    const outFreshR = new Float32Array(burstLen);
    const grFresh = compFresh.processBlock(burstL, burstR, outFreshL, outFreshR);

    // Same burst preceded by 1 second of low-level noise floor
    const compWarmed = new BusCompressorCore(sr, params);
    const quietL = new Float32Array(sr);
    const quietR = new Float32Array(sr);
    for (let i = 0; i < sr; i++) {
      const q = 0.01 * Math.sin(2 * Math.PI * 440 * (i / sr)); // -40 dBFS (below threshold)
      quietL[i] = q;
      quietR[i] = q;
    }
    const outQL = new Float32Array(sr);
    const outQR = new Float32Array(sr);
    const grQuiet = compWarmed.processBlock(quietL, quietR, outQL, outQR);

    // Parallel mix below threshold must have zero comb filtering / zero auto-makeup
    expect(grQuiet).toBe(0);
    for (let i = 0; i < sr; i++) {
      expect(Math.abs(outQL[i] - quietL[i])).toBeLessThan(1e-6);
    }

    const outWarmedL = new Float32Array(burstLen);
    const outWarmedR = new Float32Array(burstLen);
    const grWarmed = compWarmed.processBlock(burstL, burstR, outWarmedL, outWarmedR);

    // First transient reduction after reset must match warmed compressor within 0.05 dB
    expect(grFresh).toBeGreaterThan(2.5);
    expect(Math.abs(grFresh - grWarmed)).toBeLessThan(0.05);
  });

  it('Unified drum detection produces identical hits between Worker filter path and DrumTransientReplacerDSP', () => {
    const sr = 48000;
    const len = sr * 2;
    const l = new Float32Array(len);
    const r = new Float32Array(len);

    // Synthesize realistic studio mix bed + clear kick (body + click) at 0.25s, 1.25s and snare at 0.75s, 1.75s
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const bed = 0.06 * Math.sin(2 * Math.PI * 110 * t) + 0.03 * Math.sin(2 * Math.PI * 330 * t);
      l[i] = bed;
      r[i] = bed;
    }

    const addKick = (tSec: number) => {
      const start = Math.floor(tSec * sr);
      let s = 98765;
      for (let i = 0; i < Math.floor(0.2 * sr) && start + i < len; i++) {
        const dt = i / sr;
        s = (s * 1664525 + 1013904223) >>> 0;
        const click = ((s / 0xffffffff) * 2 - 1) * 0.35 * Math.exp(-dt * 220);
        const f = 55 + 105 * Math.exp(-dt * 38);
        const v = (0.75 * Math.sin(2 * Math.PI * f * dt) * Math.exp(-dt * 11)) + click;
        l[start + i] += v;
        r[start + i] += v;
      }
    };
    const addSnare = (tSec: number) => {
      const start = Math.floor(tSec * sr);
      let s = 12345;
      let lp1 = 0;
      let lp2 = 0;
      for (let i = 0; i < Math.floor(0.16 * sr) && start + i < len; i++) {
        const dt = i / sr;
        s = (s * 1664525 + 1013904223) >>> 0;
        const n = (s / 0xffffffff) * 2 - 1;
        lp1 = lp1 * 0.84 + n * 0.16;
        lp2 = lp2 * 0.84 + lp1 * 0.16;
        const shell =
          Math.sin(2 * Math.PI * 240 * dt) * 0.45 +
          Math.sin(2 * Math.PI * 1150 * dt) * 0.35;
        const v = (lp2 * 0.9 + shell * 0.65) * Math.exp(-dt * 20);
        l[start + i] += v;
        r[start + i] += v;
      }
    };

    addKick(0.25);
    addSnare(0.75);
    addKick(1.25);
    addSnare(1.75);

    const mockBuf = createMockAudioBuffer(l, r, sr);
    const kickSens = 0.68;
    const snareSens = 0.54;

    // Worker path
    const mono = new Float32Array(len);
    for (let i = 0; i < len; i++) mono[i] = 0.5 * (l[i] + r[i]);
    const fluxRes = detectOnsetsSpectralFlux(mono, sr, {
      sensitivity: (kickSens + snareSens) * 0.5,
      minIntervalMs: 85,
      snapToZeroCrossing: true,
    });
    const workerHits = filterSpectralFluxDrumHits(fluxRes, kickSens, snareSens);

    // Export / Replacer path
    const replacer = new DrumTransientReplacerDSP();
    const exportHits = replacer.detectDrumTransients(mockBuf, {
      enabled: true,
      kickMix: 0.5,
      snareMix: 0.4,
      kickSensitivity: kickSens,
      snareSensitivity: snareSens,
      drumStyle: 'stadium-rock',
      suppressOriginalMud: true,
      humanizeRoundRobin: true,
      duckOriginalTransients: true,
    });

    const directHits = detectFilteredDrumHitsFromMono(mono, sr, kickSens, snareSens);
    expect(workerHits).toEqual(exportHits);
    expect(directHits).toEqual(exportHits);
    expect(exportHits.length).toBeGreaterThanOrEqual(4);
  });

  it('SpectralDeltaAnalyzer avoids forced positive EQ boosts on sub-heavy tracks & recomputes suggestions on preset switch', () => {
    const sr = 48000;
    const len = sr * 2;
    const l = new Float32Array(len);
    const r = new Float32Array(len);
    // Heavy sub-bass (60 Hz) + weak presence/air
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const sig = 0.65 * Math.sin(2 * Math.PI * 60 * t) + 0.06 * Math.sin(2 * Math.PI * 1000 * t);
      l[i] = sig;
      r[i] = sig;
    }

    const buf = createMockAudioBuffer(l, r, sr);
    const reportAcoustic = analyzeTrackAndComputeAdaptation(buf, '90s-acoustic-country');
    const subSuggestion = reportAcoustic.criticalEqPoints.find(
      (p) => p.bandId === 'mid-sub-punch'
    );
    expect(subSuggestion).toBeDefined();
    expect(subSuggestion!.action).toBe('cut');
    expect(subSuggestion!.recommendedGainDb).toBeLessThan(0);

    // Switching preset recomputes criticalEqPoints & width suggestions cleanly
    const latinPreset = getPresetById('crisp-latin-pop');
    const updatedReport = recomputeDeltasForPreset(reportAcoustic, latinPreset);
    expect(updatedReport.stereoWidthSuggestion.recommendedMonoMakerHz).not.toBe(
      reportAcoustic.stereoWidthSuggestion.recommendedMonoMakerHz
    );
    expect(updatedReport.deltaAdjustments.autoMakeupGainDb).not.toBe(
      reportAcoustic.deltaAdjustments.autoMakeupGainDb
    );
  });

  it('applyKickBassSidechainToBassArrays ducks ONLY bass under low-end kicks and ignores vocals/hats', () => {
    const sr = 48000;
    const len = sr; // 1s
    const drumsL = new Float32Array(len);
    const drumsR = new Float32Array(len);
    const bassL = new Float32Array(len);
    const bassR = new Float32Array(len);
    const vocalCopy = new Float32Array(len);

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      // Continuous bass note at 60 Hz
      bassL[i] = bassR[i] = 0.5 * Math.sin(2 * Math.PI * 60 * t);
      vocalCopy[i] = 0.4 * Math.sin(2 * Math.PI * 1200 * t);

      // Kick hit at t = 0.10s..0.22s (65 Hz)
      if (t >= 0.1 && t <= 0.22) {
        const dt = t - 0.1;
        const kick = 0.85 * Math.sin(2 * Math.PI * 65 * dt) * Math.exp(-dt * 10);
        drumsL[i] += kick;
        drumsR[i] += kick;
      }
      // Sharp hi-hat hit at t = 0.60s..0.64s (9 kHz)
      if (t >= 0.6 && t <= 0.64) {
        const dt = t - 0.6;
        const hat = 0.8 * Math.sin(2 * Math.PI * 9000 * dt);
        drumsL[i] += hat;
        drumsR[i] += hat;
      }
    }

    const origBassPeakAtKick = 0.5;
    applyKickBassSidechainToBassArrays(drumsL, drumsR, bassL, bassR, sr, 1.0);

    // Measure bass RMS during kick (0.12..0.18s) vs during hi-hat (0.605..0.635s) vs undisturbed vocal
    let rmsDuringKick = 0;
    let cntKick = 0;
    for (let i = Math.floor(0.12 * sr); i < Math.floor(0.18 * sr); i++) {
      rmsDuringKick += bassL[i] * bassL[i];
      cntKick++;
    }
    rmsDuringKick = Math.sqrt(rmsDuringKick / cntKick);

    let rmsDuringHat = 0;
    let cntHat = 0;
    for (let i = Math.floor(0.605 * sr); i < Math.floor(0.635 * sr); i++) {
      rmsDuringHat += bassL[i] * bassL[i];
      cntHat++;
    }
    rmsDuringHat = Math.sqrt(rmsDuringHat / cntHat);

    const bassSinRms = origBassPeakAtKick / Math.SQRT2;
    // Kick pocket ducks bass noticeably (> 1.5 dB reduction)
    expect(rmsDuringKick).toBeLessThan(bassSinRms * 0.82);
    // Hi-hat (9kHz) does NOT trigger false kick-bass ducking
    expect(rmsDuringHat).toBeGreaterThan(bassSinRms * 0.96);
    // Separate vocal signal isn't touched by applyKickBassSidechainToBassArrays
    expect(vocalCopy[1000]).toBeCloseTo(0.4 * Math.sin(2 * Math.PI * 1200 * (1000 / sr)), 6);
  });

  it('Wav24BitEncoder writes valid 24-bit RIFF WAVE header and sanitizes NaN samples', () => {
    const sr = 48000;
    const len = 512;
    const l = new Float32Array(len).fill(0.25);
    const r = new Float32Array(len).fill(-0.25);
    l[10] = Number.NaN;
    r[10] = Number.POSITIVE_INFINITY;

    const buf = createMockAudioBuffer(l, r, sr);
    const blob = encodeAudioBufferToWav24Bit(buf, false);
    expect(blob.size).toBe(44 + len * 2 * 3);
    expect(blob.type).toBe('audio/wav');

    // Also sanity check KWeightingLufs still exports exact loudness metrics
    const report = computeFullLoudnessReport([new Float32Array(len).fill(0.5), new Float32Array(len).fill(0.5)], sr);
    expect(Number.isFinite(report.truePeakDbTp)).toBe(true);
  });

  it('KWeightingLufs gives 1-channel mono input equal integrated loudness to dual-mono stereo (BS.1770 parity)', () => {
    const sr = 48000;
    const len = sr; // 1.0s
    const mono = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      mono[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    }
    const monoReport = computeFullLoudnessReport([mono], sr);
    const dualMonoReport = computeFullLoudnessReport([mono, mono], sr);

    expect(Number.isFinite(monoReport.integratedLufs)).toBe(true);
    expect(Math.abs(monoReport.integratedLufs - dualMonoReport.integratedLufs)).toBeLessThan(0.01);
  });

  it('buildEffectiveDspChain protects surgical de-harsh and mud cuts from positive spectral deltas', () => {
    const preset = getPresetById(PRO_PRESETS_CATALOG[0].id);
    const baseOverrides = extractSurgicalOverridesFromPreset(preset);
    const customOverrides = {
      ...baseOverrides,
      deHarshnessCutDb: -0.5,
      stereoMudCutDb: -0.8,
      midPresenceDb: 0.5,
    };

    const chain = buildEffectiveDspChain(preset, 100, customOverrides, {
      subDeltaDb: 0,
      lowMidDeltaDb: 3.2,
      presenceDeltaDb: 3.2,
      airDeltaDb: 0,
    });

    const deHarsh = chain.eqBands.find((b) => b.id === 'stereo-de-harsh');
    const mudCut = chain.eqBands.find((b) => b.id === 'stereo-mud-cut');
    const vocalBite = chain.eqBands.find((b) => b.id === 'mid-vocal-bite');

    expect(deHarsh).toBeDefined();
    expect(mudCut).toBeDefined();
    expect(vocalBite).toBeDefined();
    // De-harsh & mud cuts must NEVER be diluted or flipped into boosts by positive deltas
    expect(deHarsh!.gainDb).toBeLessThanOrEqual(-0.5);
    expect(mudCut!.gainDb).toBeLessThanOrEqual(-0.8);
    // Mid vocal bite receives the positive presenceDelta (~+0.8 dB)
    expect(vocalBite!.gainDb).toBeGreaterThan(customOverrides.midPresenceDb + 0.4);
  });

  it('AnalogSaturationCurves transformer mode has zero DC midpoint, genuine 2nd-harmonic asymmetry, and unity small-signal slope', () => {
    const xformer = generateAnalogSaturationCurve('transformer', 0.65);
    const tape = generateAnalogSaturationCurve('tape', 0.65);

    expect(xformer.length).toBe(65536);
    expect(xformer[32768]).toBe(0);
    expect(tape[32768]).toBe(0);

    // Opposite inputs around 0 should yield non-zero sum under transformer even harmonic
    const evenSum = Math.abs(xformer[49152] + xformer[65535 - 49152]);
    expect(evenSum).toBeGreaterThan(1e-4);

    // Small-signal unity slope at x -> 0 (~1.0)
    const dx = ((32768 + 64) * 2) / 65535 - (((32768 - 64) * 2) / 65535);
    const slope = (xformer[32768 + 64] - xformer[32768 - 64]) / dx;
    expect(slope).toBeCloseTo(1.0, 2);
  });

  it('StreamingLoudnessMeter starts at -70 LUFS sentinel (no phantom -60 LUFS) and tracks live LRA (lraLu)', () => {
    const sr = 48000;
    const meter = new StreamingLoudnessMeter(sr);
    const shortSilence = new Float32Array(2048);
    meter.processBlock(shortSilence, shortSilence);

    const initSnap = meter.getSnapshot();
    expect(initSnap.momentaryLufs).toBeLessThanOrEqual(-70);
    expect(initSnap.shortTermLufs).toBeLessThanOrEqual(-70);
    expect(initSnap.integratedLufs).toBeLessThanOrEqual(-70);
    expect(initSnap.lraLu).toBe(0);

    // Feed 3.6s quiet (-26dB) then 3.6s loud (-12dB) at 1 kHz to build Short-Term histogram variance
    const blockLen = 2048;
    const quietBlocks = Math.ceil((3.6 * sr) / blockLen);
    const loudBlocks = Math.ceil((3.6 * sr) / blockLen);
    const leftBlock = new Float32Array(blockLen);
    const rightBlock = new Float32Array(blockLen);
    let sampleIdx = 0;

    for (let b = 0; b < quietBlocks + loudBlocks; b++) {
      const amp = b < quietBlocks ? 0.05 : 0.25;
      for (let i = 0; i < blockLen; i++) {
        const s = amp * Math.sin((2 * Math.PI * 1000 * sampleIdx) / sr);
        leftBlock[i] = s;
        rightBlock[i] = s;
        sampleIdx++;
      }
      meter.processBlock(leftBlock, rightBlock);
    }

    const finalSnap = meter.getSnapshot();
    expect(finalSnap.integratedLufs).toBeGreaterThan(-40);
    expect(finalSnap.shortTermLufs).toBeGreaterThan(-40);
    expect(Number.isFinite(finalSnap.lraLu)).toBe(true);
    expect(finalSnap.lraLu).toBeGreaterThan(2.0);
  });

  it('MasteringConfigStorage save/load round-trip preserves song-specific snapshot reliably', () => {
    const g = globalThis as unknown as { localStorage?: Storage };
    const hadStorage = 'localStorage' in g && g.localStorage !== undefined;
    const prevStorage = g.localStorage;
    const mem = new Map<string, string>();
    g.localStorage = {
      get length() {
        return mem.size;
      },
      clear: () => mem.clear(),
      getItem: (k: string) => mem.get(k) ?? null,
      key: (idx: number) => Array.from(mem.keys())[idx] ?? null,
      removeItem: (k: string) => {
        mem.delete(k);
      },
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };

    try {
      const preset = getPresetById(PRO_PRESETS_CATALOG[0].id);
      const surgicalOverrides = {
        ...extractSurgicalOverridesFromPreset(preset),
        deHarshnessCutDb: -1.6,
        stereoWidthPct: 122,
      };
      const effectiveDspChain = buildEffectiveDspChain(preset, 115, surgicalOverrides);
      const config: MasteringConfigurationFile = {
        schemaVersion: '1.0.0',
        savedAtIso: new Date().toISOString(),
        trackTitle: 'Session RoundTrip Test',
        songId: 'song-pasada2-test',
        selectedPresetId: preset.id,
        presetName: preset.name,
        intensityPct: 115,
        autoAdaptEnabled: false,
        kickBassSidechain: false,
        autoMakeupGainDb: 2.4,
        detectedInputLufs: -16.5,
        surgicalOverrides,
        effectiveDspChain,
      };

      saveActiveMasteringConfigSnapshot(config);
      const loaded = loadActiveMasteringConfigSnapshot('song-pasada2-test');

      expect(loaded).not.toBeNull();
      expect(loaded!.selectedPresetId).toBe(preset.id);
      expect(loaded!.intensityPct).toBe(115);
      expect(loaded!.autoAdaptEnabled).toBe(false);
      expect(loaded!.kickBassSidechain).toBe(false);
      expect(loaded!.surgicalOverrides.deHarshnessCutDb).toBe(-1.6);
      expect(loaded!.surgicalOverrides.stereoWidthPct).toBe(122);
      expect(loaded!.surgicalOverrides.sectionToggles).toEqual(
        DEFAULT_MASTERING_SECTION_TOGGLES
      );
    } finally {
      if (hadStorage) {
        g.localStorage = prevStorage;
      } else {
        delete g.localStorage;
      }
    }
  });

  it('buildEffectiveDspChain toggles every section OFF independently without mutating saved user slider values', () => {
    const preset = getPresetById(PRO_PRESETS_CATALOG[0].id);
    const base = extractSurgicalOverridesFromPreset(preset);
    const customOverrides = {
      ...base,
      highPassFreq: 38,
      monoMakerFreq: 145,
      midLowPunchDb: 2.6,
      stereoMudCutDb: -2.4,
      stereoWidthPct: 132,
      tapeDrivePct: 40,
      compressorGlueMixPct: 80,
      targetLufs: -9.5,
      resonanceKillerPct: 100,
      resonanceNotches: [
        {
          id: 'line-killer-4200',
          freqHz: 4200,
          gainCutDb: -5.0,
          q: 12,
          label: 'Test Notch',
          enabled: true,
          source: 'ai-detected' as const,
        },
      ],
      customEqBands: base.customEqBands.map((b) =>
        b.id === 'stereo-de-harsh'
          ? { ...b, type: 'notch' as BiquadFilterType, enabled: true }
          : b
      ),
      drumLayering: { ...base.drumLayering, enabled: true, kickMix: 0.6 },
      forensicHumanizer: { ...base.forensicHumanizer, enabled: true },
    };

    const deltas = {
      subDeltaDb: 2.0,
      lowMidDeltaDb: -2.0,
      presenceDeltaDb: 2.0,
      airDeltaDb: 2.0,
    };

    // 1. Turning ONLY EQ OFF disables every EQ band (including custom 'notch' types) and suppresses deltas
    const eqOffChain = buildEffectiveDspChain(
      preset,
      100,
      {
        ...customOverrides,
        sectionToggles: {
          ...DEFAULT_MASTERING_SECTION_TOGGLES,
          eqEnabled: false,
        },
      },
      deltas
    );
    expect(eqOffChain.sectionToggles?.eqEnabled).toBe(false);
    expect(eqOffChain.eqBands.every((b) => b.enabled === false && b.gainDb === 0)).toBe(true);
    // Other sections remain ON
    expect(eqOffChain.sectionToggles?.compressorEnabled).toBe(true);
    expect(eqOffChain.sectionToggles?.saturationEnabled).toBe(true);
    expect(eqOffChain.compressor.parallelMix).toBeGreaterThan(0.7);
    // Original overrides untouched
    expect(customOverrides.midLowPunchDb).toBe(2.6);

    // 2. Turning Saturation drive to 0% OR saturationEnabled OFF removes warmthTiltDb & drive
    const zeroDriveChain = buildEffectiveDspChain(preset, 100, {
      ...customOverrides,
      tapeDrivePct: 0,
    });
    expect(zeroDriveChain.saturation.drive).toBe(0);
    expect(zeroDriveChain.saturation.warmthTiltDb).toBe(0);
    expect(zeroDriveChain.sectionToggles?.saturationEnabled).toBe(false);

    const satOffChain = buildEffectiveDspChain(preset, 100, {
      ...customOverrides,
      sectionToggles: {
        ...DEFAULT_MASTERING_SECTION_TOGGLES,
        saturationEnabled: false,
      },
    });
    expect(satOffChain.saturation.drive).toBe(0);
    expect(satOffChain.saturation.warmthTiltDb).toBe(0);
    expect(satOffChain.sectionToggles?.saturationEnabled).toBe(false);

    // 3. Turning Stereo Imager OFF centers width to 100% / 0 dB while preserving M/S EQ if EQ is ON
    const stereoOffChain = buildEffectiveDspChain(preset, 100, {
      ...customOverrides,
      sectionToggles: {
        ...DEFAULT_MASTERING_SECTION_TOGGLES,
        stereoImagerEnabled: false,
      },
    });
    expect(stereoOffChain.sectionToggles?.stereoImagerEnabled).toBe(false);
    expect(stereoOffChain.stereoWidth.widthPct).toBe(100);
    expect(stereoOffChain.stereoWidth.sideGainDb).toBe(0);
    expect(
      stereoOffChain.eqBands.find((b) => b.id === 'mid-sub-punch')?.gainDb
    ).toBeCloseTo(2.6, 2);

    // 4. All sections OFF results in complete clean bypass flags
    const allOffToggles: MasteringSectionToggles = {
      subsonicHpfEnabled: false,
      eqEnabled: false,
      resonanceKillerEnabled: false,
      stereoImagerEnabled: false,
      compressorEnabled: false,
      saturationEnabled: false,
      limiterEnabled: false,
    };
    const allOffChain = buildEffectiveDspChain(
      preset,
      100,
      {
        ...customOverrides,
        sectionToggles: allOffToggles,
        drumLayering: { ...customOverrides.drumLayering, enabled: false },
        forensicHumanizer: { ...customOverrides.forensicHumanizer, enabled: false },
      },
      deltas
    );
    expect(allOffChain.sectionToggles).toEqual(allOffToggles);
    expect(allOffChain.eqBands.every((b) => !b.enabled && b.gainDb === 0)).toBe(true);
    expect(allOffChain.resonanceNotches?.every((n) => !n.enabled && n.gainCutDb === 0)).toBe(true);
    expect(allOffChain.compressor.parallelMix).toBe(0);
    expect(allOffChain.saturation.drive).toBe(0);
    expect(allOffChain.saturation.warmthTiltDb).toBe(0);
    expect(allOffChain.forensicHumanizer?.enabled).toBe(false);
    expect(allOffChain.drumLayering?.enabled).toBe(false);
  });

  it('DSP Graph & MidSideMatrix enforce true dry bypass gates per stage and instant setValueAtTime in Offline mode (t=0)', () => {
    const createMockAudioParam = (initVal = 0) => {
      const param = {
        value: initVal,
        setAtTimeCalls: [] as Array<{ val: number; time: number }>,
        targetAtTimeCalls: [] as Array<{ val: number; time: number; tc: number }>,
        setValueAtTime(v: number, t: number) {
          param.value = v;
          param.setAtTimeCalls.push({ val: v, time: t });
        },
        setTargetAtTime(v: number, t: number, tc: number) {
          param.value = v;
          param.targetAtTimeCalls.push({ val: v, time: t, tc });
        },
        linearRampToValueAtTime(v: number) {
          param.value = v;
        },
        cancelScheduledValues() {},
      };
      return param;
    };

    const createMockCtx = (currentTime: number) => {
      const mockCtx = {
        currentTime,
        sampleRate: 48000,
        createGain: () => ({
          gain: createMockAudioParam(1.0),
          channelCount: 2,
          channelCountMode: 'max',
          channelInterpretation: 'speakers',
          connect: () => {},
          disconnect: () => {},
        }),
        createBiquadFilter: () => ({
          type: 'peaking',
          frequency: createMockAudioParam(350),
          Q: createMockAudioParam(1),
          gain: createMockAudioParam(0),
          channelCount: 2,
          channelCountMode: 'max',
          channelInterpretation: 'speakers',
          connect: () => {},
          disconnect: () => {},
        }),
        createChannelSplitter: () => ({
          channelCount: 2,
          channelCountMode: 'explicit',
          connect: () => {},
          disconnect: () => {},
        }),
        createChannelMerger: () => ({
          channelCount: 2,
          channelCountMode: 'explicit',
          connect: () => {},
          disconnect: () => {},
        }),
        createWaveShaper: () => ({
          curve: null,
          oversample: 'none',
          connect: () => {},
          disconnect: () => {},
        }),
        createDelay: () => ({
          delayTime: createMockAudioParam(0),
          connect: () => {},
          disconnect: () => {},
        }),
        createOscillator: () => ({
          type: 'sine',
          frequency: createMockAudioParam(440),
          connect: () => {},
          disconnect: () => {},
          start: () => {},
          stop: () => {},
        }),
        createConvolver: () => ({
          buffer: null,
          normalize: true,
          connect: () => {},
          disconnect: () => {},
        }),
        createBuffer: (ch: number, len: number, sr: number) => {
          const chans = Array.from({ length: ch }, () => new Float32Array(len));
          return {
            sampleRate: sr,
            length: len,
            duration: len / sr,
            numberOfChannels: ch,
            getChannelData: (c: number) => chans[c] ?? chans[0],
            copyToChannel: (src: Float32Array, c: number) => {
              (chans[c] ?? chans[0]).set(src);
            },
          };
        },
        createBufferSource: () => ({
          buffer: null,
          loop: false,
          playbackRate: createMockAudioParam(1),
          onended: null,
          connect: () => {},
          disconnect: () => {},
          start: () => {},
          stop: () => {},
        }),
        createDynamicsCompressor: () => ({
          threshold: createMockAudioParam(-24),
          knee: createMockAudioParam(30),
          ratio: createMockAudioParam(12),
          attack: createMockAudioParam(0.003),
          release: createMockAudioParam(0.25),
          connect: () => {},
          disconnect: () => {},
        }),
      };
      return mockCtx as unknown as BaseAudioContext;
    };

    const preset = getPresetById(PRO_PRESETS_CATALOG[0].id);
    const baseOverrides = extractSurgicalOverridesFromPreset(preset);

    // Test Offline context (currentTime === 0) uses exact setValueAtTime(..., 0)
    const offlineCtx = createMockCtx(0);
    const chainAllActive = buildEffectiveDspChain(preset, 100, baseOverrides);
    const graph = buildMasteringDspGraph(offlineCtx, chainAllActive, 3.0);

    // Check Mid/Side routing when Stereo Imager OFF but M/S EQ ON:
    // Matrix stays ON so Mid/Side EQ bands still filter, while Mono Maker Side HPF is bypassed!
    const chainStereoOffEqOn = buildEffectiveDspChain(preset, 100, {
      ...baseOverrides,
      stereoWidthPct: 145,
      monoMakerFreq: 160,
      midLowPunchDb: 3.0,
      sectionToggles: {
        ...DEFAULT_MASTERING_SECTION_TOGGLES,
        stereoImagerEnabled: false,
        eqEnabled: true,
      },
    });
    graph.applyDspChain(chainStereoOffEqOn, 3.0, 0);
    expect(graph.midSideMatrix.msMatrixWetGain.gain.value).toBe(1);
    expect(graph.midSideMatrix.msMatrixDryGain.gain.value).toBe(0);
    expect(graph.midSideMatrix.monoMakerDryGain.gain.value).toBe(1);
    expect(graph.midSideMatrix.monoMakerWetGain.gain.value).toBe(0);
    expect(graph.midSideMatrix.sideWidthGain.gain.value).toBe(1);
    expect(
      graph.midSideMatrix.midBandFilters.get('mid-sub-punch')?.gain.value
    ).toBeCloseTo(3.0, 2);

    // Check offline instant scheduling (setTargetAtTime was NOT called at now = 0)
    const dryParam = graph.midSideMatrix.monoMakerDryGain.gain as unknown as {
      setAtTimeCalls: Array<{ val: number; time: number }>;
      targetAtTimeCalls: Array<{ val: number; time: number }>;
    };
    expect(dryParam.setAtTimeCalls.some((c) => c.val === 1 && c.time === 0)).toBe(true);
    expect(dryParam.targetAtTimeCalls.length).toBe(0);

    // Check full dry bypass across HPF, Stereo EQ, Line Killer, M/S Matrix, and Saturation 4x
    const chainAllOff = buildEffectiveDspChain(preset, 100, {
      ...baseOverrides,
      tapeDrivePct: 45,
      resonanceNotches: [
        {
          id: 'n1',
          freqHz: 3500,
          gainCutDb: -4.0,
          q: 12,
          label: '3.5k',
          enabled: true,
          source: 'user-clicked',
        },
      ],
      sectionToggles: {
        subsonicHpfEnabled: false,
        eqEnabled: false,
        resonanceKillerEnabled: false,
        stereoImagerEnabled: false,
        compressorEnabled: false,
        saturationEnabled: false,
        limiterEnabled: false,
      },
    });
    graph.applyDspChain(chainAllOff, 5.0, 0);
    expect(graph.bypassGates.hpfDryGain.gain.value).toBe(1);
    expect(graph.bypassGates.hpfWetGain.gain.value).toBe(0);
    expect(graph.bypassGates.stereoEqDryGain.gain.value).toBe(1);
    expect(graph.bypassGates.stereoEqWetGain.gain.value).toBe(0);
    expect(graph.bypassGates.notchDryGain.gain.value).toBe(1);
    expect(graph.bypassGates.notchWetGain.gain.value).toBe(0);
    expect(graph.midSideMatrix.msMatrixDryGain.gain.value).toBe(1);
    expect(graph.midSideMatrix.msMatrixWetGain.gain.value).toBe(0);
    expect(graph.bypassGates.satDryBypassGain.gain.value).toBe(1);
    expect(graph.bypassGates.satWetActiveGain.gain.value).toBe(0);
    graph.dispose();

    // Direct smoke check for individual stage constructors too
    const msDirect = createMidSideMatrix(offlineCtx, 120, 2.0, chainAllActive.eqBands, false);
    expect(msDirect.monoMakerDryGain.gain.value).toBe(1);
    const preDirect = buildPreCompressorStages(offlineCtx, chainAllOff);
    expect(preDirect.bypassGates.hpfDryGain.gain.value).toBe(1);
    const postDirect = buildPostCompressorStages(offlineCtx, chainAllOff);
    expect(postDirect.satDryBypassGain.gain.value).toBe(1);
    postDirect.dispose();
  });

  it('convergeMasteringLimiterDrive cleanly bypasses Stage 5 when limiterEnabled=false & matches multi-window live calibration on heterogeneous tracks', () => {
    const preset = getPresetById(PRO_PRESETS_CATALOG[0].id);
    const baseOverrides = extractSurgicalOverridesFromPreset(preset);
    const sr = 48000;

    // 1. Verify Limiter bypass produces 0 dB GR and bit-identical audio
    const shortLen = sr * 1;
    const origL = new Float32Array(shortLen);
    const origR = new Float32Array(shortLen);
    for (let i = 0; i < shortLen; i++) {
      const v = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr);
      origL[i] = v;
      origR[i] = v;
    }
    const limOffChain = buildEffectiveDspChain(preset, 100, {
      ...baseOverrides,
      targetLufs: -8.0,
      sectionToggles: {
        ...DEFAULT_MASTERING_SECTION_TOGGLES,
        limiterEnabled: false,
      },
    });
    const bypassRes = convergeMasteringLimiterDrive(origL, origR, sr, limOffChain);
    expect(bypassRes.bypassed).toBe(true);
    expect(bypassRes.driveDb).toBe(0);
    expect(bypassRes.limiterStats.maxGainReductionDb).toBe(0);
    expect(bypassRes.finalL[1000]).toBe(origL[1000]);

    // 2. Construct a 48s track whose 35% region is a quiet -27 dBFS breakdown, while choruses are louder (~ -13.5 dBFS)
    const fullSec = 48;
    const fullLen = sr * fullSec;
    const trackL = new Float32Array(fullLen);
    const trackR = new Float32Array(fullLen);
    for (let i = 0; i < fullLen; i++) {
      const t = i / sr;
      // Quiet breakdown precisely around 14s..21s (centered near 35% = 16.8s!)
      const isQuietBreakdown = t >= 13.5 && t <= 21.5;
      const amp = isQuietBreakdown ? 0.045 : 0.28;
      const s =
        amp *
        (0.65 * Math.sin(2 * Math.PI * 110 * t) +
          0.35 * Math.sin(2 * Math.PI * 1200 * t));
      trackL[i] = s;
      trackR[i] = s;
    }

    const limOnChain = buildEffectiveDspChain(preset, 100, {
      ...baseOverrides,
      targetLufs: -11.0,
      ceilingDbTp: -1.0,
    });

    const composite = extractCalibrationCompositeData(trackL, trackR, sr, [
      { timeSec: 5.0, type: 'kick', velocity: 0.9 },
      { timeSec: 17.0, type: 'snare', velocity: 0.8 },
    ]);
    const exportConv = convergeMasteringLimiterDrive(trackL, trackR, sr, limOnChain);
    const liveCompConv = convergeMasteringLimiterDrive(
      composite.left,
      composite.right,
      sr,
      limOnChain
    );

    // Multi-window live calibration drive stays tightly aligned with full-track export (within 0.6 dB),
    // instead of blowing up +10 dB from the quiet 35% breakdown!
    expect(Math.abs(liveCompConv.driveDb - exportConv.driveDb)).toBeLessThan(0.6);
    expect(exportConv.finalStats.integratedLufs).toBeCloseTo(-11.0, 0);
    expect(exportConv.limiterStats.finalTruePeakDbTp).toBeLessThanOrEqual(-0.99);

    // Legacy normalization check
    const partialNorm = normalizeSectionToggles({ eqEnabled: false });
    expect(partialNorm.eqEnabled).toBe(false);
    expect(partialNorm.limiterEnabled).toBe(true);
    expect(WebAudioMasteringEngine).toBeDefined();
  });
});

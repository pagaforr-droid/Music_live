import type { EQBandConfig, MasteringDspChain } from '../types/mastering.types';
import type { BusCompressorParams } from '../dsp-core/BusCompressorCore';
import type { LookaheadLimiterParams } from '../dsp-core/LookaheadLimiterCore';
import {
  computeSaturationGainStaging,
  generateAnalogSaturationCurve,
} from './AnalogSaturationCurves';
import type { TransientDuckHandles } from './DrumTransientReplacerDSP';
import {
  DEFAULT_FORENSIC_HUMANIZER_CONFIG,
  ForensicHumanizerDSP,
} from './ForensicHumanizerDSP';
import {
  createMidSideMatrix,
  type MidSideMatrixHandles,
} from './MidSideMatrix';
import { createBrickwallMaximizerCurve } from './TruePeakLimiter';
import dynamicsWorkletUrl from './worklets/mastering-dynamics.worklet.ts?worker&url';
import meteringWorkletUrl from './worklets/metering.worklet.ts?worker&url';

const registeredDynamicsCtx = new WeakSet<BaseAudioContext>();
const registeredMeteringCtx = new WeakSet<BaseAudioContext>();

export async function ensureMasteringWorkletsRegistered(
  ctx: BaseAudioContext
): Promise<{ dynamicsReady: boolean; meteringReady: boolean }> {
  let dynamicsReady = registeredDynamicsCtx.has(ctx);
  let meteringReady = registeredMeteringCtx.has(ctx);

  if (!ctx.audioWorklet) {
    return { dynamicsReady: false, meteringReady: false };
  }

  if (!dynamicsReady) {
    try {
      await ctx.audioWorklet.addModule(dynamicsWorkletUrl);
      registeredDynamicsCtx.add(ctx);
      dynamicsReady = true;
    } catch {
      dynamicsReady = false;
    }
  }

  if (!meteringReady) {
    try {
      await ctx.audioWorklet.addModule(meteringWorkletUrl);
      registeredMeteringCtx.add(ctx);
      meteringReady = true;
    } catch {
      meteringReady = false;
    }
  }

  return { dynamicsReady, meteringReady };
}

export interface MasteringGraphHandles {
  inputNode: GainNode;
  drumLayerBusInput: GainNode;
  transientDuckHandles: TransientDuckHandles;
  outputNode: GainNode;
  midSideMatrix: MidSideMatrixHandles;
  compWorkletNode: AudioWorkletNode | null;
  limiterWorkletNode: AudioWorkletNode | null;
  bypassGates: {
    hpfDryGain: GainNode;
    hpfWetGain: GainNode;
    stereoEqDryGain: GainNode;
    stereoEqWetGain: GainNode;
    notchDryGain: GainNode;
    notchWetGain: GainNode;
    satDryBypassGain: GainNode;
    satWetActiveGain: GainNode;
  };
  getLiveGainReduction: () => { compGrDb: number; limGrDb: number };
  resetDynamics: () => void;
  applyDspChain: (
    chain: MasteringDspChain,
    autoMakeupGainDb: number,
    now?: number
  ) => void;
  dispose: () => void;
}

function applyAudioParam(
  param: AudioParam,
  value: number,
  now?: number,
  timeConstant = 0.012
): void {
  param.value = value;
  if (now === undefined) return;
  if (now <= 0.0001) {
    param.setValueAtTime(value, 0);
  } else {
    param.setTargetAtTime(value, now, timeConstant);
  }
}

function configureStereoFilterNode(
  node: BiquadFilterNode,
  band: EQBandConfig,
  eqEnabled: boolean,
  now?: number
): void {
  const isActiveStereo =
    eqEnabled && band.channel === 'stereo' && band.enabled !== false;
  const effectiveType: BiquadFilterType = isActiveStereo ? band.type : 'peaking';
  const clampedFreq = Math.max(20, Math.min(20000, band.freq));
  const clampedQ = Math.max(0.2, Math.min(24, band.q));
  const effectiveGain = isActiveStereo ? band.gainDb : 0;

  if (node.type !== effectiveType) {
    node.type = effectiveType;
  }
  applyAudioParam(node.frequency, clampedFreq, now);
  applyAudioParam(node.Q, clampedQ, now);
  applyAudioParam(node.gain, effectiveGain, now);
}

export function buildBusCompressorParams(chain: MasteringDspChain): BusCompressorParams {
  return {
    thresholdDb: chain.compressor.thresholdDb,
    ratio: chain.compressor.ratio,
    attackSec: chain.compressor.attackSec,
    releaseSec: chain.compressor.releaseSec,
    kneeDb: chain.compressor.kneeDb,
    makeupGainDb: 0, // Zero hidden auto-makeup!
    parallelMix: Math.max(0, Math.min(1, chain.compressor.parallelMix)),
    sidechainHpfHz: 90,
  };
}

export function buildLookaheadLimiterParams(
  chain: MasteringDspChain,
  driveDb: number
): LookaheadLimiterParams {
  return {
    driveDb,
    ceilingDbTp: chain.limiter.ceilingDbTp,
    lookaheadMs: Math.max(3.5, chain.limiter.lookaheadMs || 5.0),
    releaseMs: chain.limiter.releaseMs || 65,
  };
}

function computePreStageFlags(chain: MasteringDspChain) {
  const isTrueBypass = (chain.intensityScale ?? 1) <= 0.005;
  const toggles = chain.sectionToggles;
  const hpfActive = !isTrueBypass && toggles?.subsonicHpfEnabled !== false;
  const eqSectionActive = !isTrueBypass && toggles?.eqEnabled !== false;
  const stereoEqActive =
    eqSectionActive &&
    chain.eqBands.some(
      (b) =>
        b.channel === 'stereo' &&
        b.enabled !== false &&
        (b.type === 'notch' || Math.abs(b.gainDb) > 1e-3)
    );
  const hasActiveMidSideEq =
    eqSectionActive &&
    chain.eqBands.some(
      (b) =>
        (b.channel === 'mid' || b.channel === 'side') &&
        b.enabled !== false &&
        (b.type === 'notch' || Math.abs(b.gainDb) > 1e-3)
    );
  const stereoImagerActive = !isTrueBypass && toggles?.stereoImagerEnabled !== false;
  const notchesActive =
    !isTrueBypass &&
    toggles?.resonanceKillerEnabled !== false &&
    (chain.resonanceNotches || []).some(
      (n) => n.enabled && Math.abs(n.gainCutDb) > 0.05
    );
  return {
    isTrueBypass,
    hpfActive,
    eqSectionActive,
    stereoEqActive,
    hasActiveMidSideEq,
    stereoImagerActive,
    notchesActive,
  };
}

/**
 * Builds Stage 2 -> Stage 3 -> Drum Layering Sum (Pre-Compressor).
 * Shared identically by full live graph and Offline Pass 1A!
 * Every sub-stage includes a true dry/wet bypass path so disabled sections are bit-transparent.
 */
export function buildPreCompressorStages(
  ctx: BaseAudioContext,
  initialChain: MasteringDspChain
) {
  const initFlags = computePreStageFlags(initialChain);

  const inputNode = ctx.createGain();
  inputNode.channelCount = 2;
  inputNode.channelCountMode = 'explicit';

  // Stage 2A: Subsonic High-Pass + true dry bypass
  const hpfDryGain = ctx.createGain();
  hpfDryGain.gain.value = initFlags.hpfActive ? 0.0 : 1.0;
  const hpfWetGain = ctx.createGain();
  hpfWetGain.gain.value = initFlags.hpfActive ? 1.0 : 0.0;
  const postHpfNode = ctx.createGain();

  const subsonicHpf = ctx.createBiquadFilter();
  subsonicHpf.type = 'highpass';
  subsonicHpf.frequency.value = Math.max(
    18,
    Math.min(60, initialChain.highPassFreq)
  );
  subsonicHpf.Q.value = Math.SQRT1_2;

  inputNode.connect(hpfDryGain);
  hpfDryGain.connect(postHpfNode);
  inputNode.connect(subsonicHpf);
  subsonicHpf.connect(hpfWetGain);
  hpfWetGain.connect(postHpfNode);

  // Stage 2B: Parametric Stereo EQ + true dry bypass
  const stereoEqDryGain = ctx.createGain();
  stereoEqDryGain.gain.value = initFlags.stereoEqActive ? 0.0 : 1.0;
  const stereoEqWetGain = ctx.createGain();
  stereoEqWetGain.gain.value = initFlags.stereoEqActive ? 1.0 : 0.0;
  const postStereoEqNode = ctx.createGain();

  postHpfNode.connect(stereoEqDryGain);
  stereoEqDryGain.connect(postStereoEqNode);

  let lastStereoEqNode: AudioNode = postHpfNode;
  const stereoBandFilters = new Map<string, BiquadFilterNode>();
  for (const band of initialChain.eqBands) {
    const filter = ctx.createBiquadFilter();
    configureStereoFilterNode(filter, band, initFlags.eqSectionActive);
    lastStereoEqNode.connect(filter);
    lastStereoEqNode = filter;
    stereoBandFilters.set(band.id, filter);
  }
  lastStereoEqNode.connect(stereoEqWetGain);
  stereoEqWetGain.connect(postStereoEqNode);

  // Stage 2C: Spectral Line Killer Q=12 Notches + true dry bypass
  const notchDryGain = ctx.createGain();
  notchDryGain.gain.value = initFlags.notchesActive ? 0.0 : 1.0;
  const notchWetGain = ctx.createGain();
  notchWetGain.gain.value = initFlags.notchesActive ? 1.0 : 0.0;
  const postNotchNode = ctx.createGain();

  postStereoEqNode.connect(notchDryGain);
  notchDryGain.connect(postNotchNode);

  const MAX_RESONANCE_NOTCHES = 6;
  const resonanceNotchFilters: BiquadFilterNode[] = [];
  const initialNotches = initialChain.resonanceNotches || [];
  let lastNotchNode: AudioNode = postStereoEqNode;
  for (let i = 0; i < MAX_RESONANCE_NOTCHES; i++) {
    const notchNode = ctx.createBiquadFilter();
    notchNode.type = 'peaking';
    const spec = initialNotches[i];
    notchNode.frequency.value = spec
      ? Math.max(120, Math.min(18000, spec.freqHz))
      : 3800 + i * 900;
    notchNode.Q.value = spec ? Math.max(4, Math.min(24, spec.q)) : 12.0;
    notchNode.gain.value =
      initFlags.notchesActive &&
      spec &&
      spec.enabled &&
      Math.abs(spec.gainCutDb) > 0.05
        ? Math.max(-14, Math.min(0, spec.gainCutDb))
        : 0;
    lastNotchNode.connect(notchNode);
    lastNotchNode = notchNode;
    resonanceNotchFilters.push(notchNode);
  }
  lastNotchNode.connect(notchWetGain);
  notchWetGain.connect(postNotchNode);

  const drumMudSuppressFilter = ctx.createBiquadFilter();
  drumMudSuppressFilter.type = 'peaking';
  drumMudSuppressFilter.frequency.value = 78;
  drumMudSuppressFilter.Q.value = 1.65;
  drumMudSuppressFilter.gain.value =
    !initFlags.isTrueBypass &&
    initialChain.drumLayering?.enabled &&
    initialChain.drumLayering?.suppressOriginalMud
      ? -1.6 * Math.max(0.25, initialChain.drumLayering.kickMix)
      : 0;
  postNotchNode.connect(drumMudSuppressFilter);

  const midSideMatrix = createMidSideMatrix(
    ctx,
    initialChain.monoMakerFreq,
    initialChain.stereoWidth.sideGainDb,
    initialChain.eqBands,
    initFlags.stereoImagerActive
  );
  midSideMatrix.updateRouting({
    stereoImagerEnabled: initFlags.stereoImagerActive,
    hasActiveMidSideEq: initFlags.hasActiveMidSideEq,
    monoMakerFreq: initialChain.monoMakerFreq,
    sideGainDb: initialChain.stereoWidth.sideGainDb,
  });
  drumMudSuppressFilter.connect(midSideMatrix.inputNode);

  const kickDuckFilter = ctx.createBiquadFilter();
  kickDuckFilter.type = 'peaking';
  kickDuckFilter.frequency.value = 72;
  kickDuckFilter.Q.value = 1.35;
  kickDuckFilter.gain.value = 0;

  const snareDuckFilter = ctx.createBiquadFilter();
  snareDuckFilter.type = 'peaking';
  snareDuckFilter.frequency.value = 245;
  snareDuckFilter.Q.value = 1.15;
  snareDuckFilter.gain.value = 0;

  const drumLayerBusInput = ctx.createGain();
  drumLayerBusInput.gain.value = 1.0;
  const preGlueSumBus = ctx.createGain();
  preGlueSumBus.gain.value = 1.0;

  midSideMatrix.outputNode.connect(kickDuckFilter);
  kickDuckFilter.connect(snareDuckFilter);
  snareDuckFilter.connect(preGlueSumBus);
  drumLayerBusInput.connect(preGlueSumBus);

  const updatePreCompressor = (chain: MasteringDspChain, now: number) => {
    const flags = computePreStageFlags(chain);

    applyAudioParam(hpfDryGain.gain, flags.hpfActive ? 0.0 : 1.0, now);
    applyAudioParam(hpfWetGain.gain, flags.hpfActive ? 1.0 : 0.0, now);
    const clampedHpf = Math.max(18, Math.min(60, chain.highPassFreq));
    applyAudioParam(subsonicHpf.frequency, clampedHpf, now);

    applyAudioParam(stereoEqDryGain.gain, flags.stereoEqActive ? 0.0 : 1.0, now);
    applyAudioParam(stereoEqWetGain.gain, flags.stereoEqActive ? 1.0 : 0.0, now);

    for (const band of chain.eqBands) {
      const effectiveBand = flags.eqSectionActive
        ? band
        : { ...band, enabled: false, gainDb: 0 };
      const stereoNode = stereoBandFilters.get(band.id);
      if (stereoNode) {
        configureStereoFilterNode(
          stereoNode,
          effectiveBand,
          flags.eqSectionActive,
          now
        );
      }
      midSideMatrix.updateBand(effectiveBand, now);
    }

    applyAudioParam(notchDryGain.gain, flags.notchesActive ? 0.0 : 1.0, now);
    applyAudioParam(notchWetGain.gain, flags.notchesActive ? 1.0 : 0.0, now);
    const activeNotches = chain.resonanceNotches || [];
    for (let i = 0; i < MAX_RESONANCE_NOTCHES; i++) {
      const node = resonanceNotchFilters[i];
      const spec = activeNotches[i];
      if (
        flags.notchesActive &&
        spec &&
        spec.enabled &&
        Math.abs(spec.gainCutDb) > 0.05
      ) {
        const f = Math.max(120, Math.min(18000, spec.freqHz));
        const q = Math.max(4, Math.min(24, spec.q));
        const g = Math.max(-14, Math.min(0, spec.gainCutDb));
        applyAudioParam(node.frequency, f, now);
        applyAudioParam(node.Q, q, now);
        applyAudioParam(node.gain, g, now);
      } else {
        applyAudioParam(node.gain, 0, now);
      }
    }

    const mudSuppressDb =
      !flags.isTrueBypass &&
      chain.drumLayering?.enabled &&
      chain.drumLayering?.suppressOriginalMud
        ? -1.6 * Math.max(0.25, chain.drumLayering.kickMix)
        : 0;
    applyAudioParam(drumMudSuppressFilter.gain, mudSuppressDb, now);

    midSideMatrix.updateRouting(
      {
        stereoImagerEnabled: flags.stereoImagerActive,
        hasActiveMidSideEq: flags.hasActiveMidSideEq,
        monoMakerFreq: chain.monoMakerFreq,
        sideGainDb: chain.stereoWidth.sideGainDb,
      },
      now
    );
  };

  return {
    inputNode,
    outputNode: preGlueSumBus,
    drumLayerBusInput,
    transientDuckHandles: { kickDuckFilter, snareDuckFilter },
    midSideMatrix,
    bypassGates: {
      hpfDryGain,
      hpfWetGain,
      stereoEqDryGain,
      stereoEqWetGain,
      notchDryGain,
      notchWetGain,
    },
    updatePreCompressor,
  };
}

function isSaturationStageActive(chain: MasteringDspChain): boolean {
  const isTrueBypass = (chain.intensityScale ?? 1) <= 0.005;
  if (isTrueBypass) return false;
  if (chain.sectionToggles?.saturationEnabled === false) return false;
  return (
    chain.saturation.drive > 0.002 ||
    Math.abs(chain.saturation.warmthTiltDb) > 0.02
  );
}

/**
 * Builds Stage 4B (Click-Free Dual-WaveShaper 4x Saturator +8dB Headroom + True Dry Bypass)
 * -> Stage 4C (Analog Restorer).
 * Shared identically by live graph and Offline Pass 1B!
 */
export function buildPostCompressorStages(
  ctx: BaseAudioContext,
  initialChain: MasteringDspChain
) {
  const initSatActive = isSaturationStageActive(initialChain);

  const inputNode = ctx.createGain();
  const satDryBypassGain = ctx.createGain();
  satDryBypassGain.gain.value = initSatActive ? 0.0 : 1.0;
  const satWetActiveGain = ctx.createGain();
  satWetActiveGain.gain.value = initSatActive ? 1.0 : 0.0;
  const postSatNode = ctx.createGain();

  const satInputGain = ctx.createGain();

  const waveShaperA = ctx.createWaveShaper();
  waveShaperA.oversample = '4x';
  const waveShaperB = ctx.createWaveShaper();
  waveShaperB.oversample = '4x';

  const shaperGainA = ctx.createGain();
  const shaperGainB = ctx.createGain();
  shaperGainA.gain.value = 1.0;
  shaperGainB.gain.value = 0.0;
  let activeSlot: 'A' | 'B' = 'A';

  const dcBlocker = ctx.createBiquadFilter();
  dcBlocker.type = 'highpass';
  dcBlocker.frequency.value = 18;
  dcBlocker.Q.value = Math.SQRT1_2;

  const warmthTilt = ctx.createBiquadFilter();
  warmthTilt.type = 'lowshelf';
  warmthTilt.frequency.value = 175;
  warmthTilt.gain.value = initSatActive ? initialChain.saturation.warmthTiltDb : 0;

  const satOutputTrim = ctx.createGain();

  let currentSatSignature = '';
  const updateSaturationState = (
    chain: MasteringDspChain,
    now: number,
    isInit = false
  ) => {
    const satActive = isSaturationStageActive(chain);
    const bypassNow = isInit ? undefined : now;
    applyAudioParam(satDryBypassGain.gain, satActive ? 0.0 : 1.0, bypassNow);
    applyAudioParam(satWetActiveGain.gain, satActive ? 1.0 : 0.0, bypassNow);

    const type = chain.saturation.type;
    const drive = satActive ? chain.saturation.drive : 0;
    const tiltDb = satActive ? chain.saturation.warmthTiltDb : 0;

    const sig = `${type}:${drive.toFixed(3)}`;
    if (sig !== currentSatSignature) {
      const nextCurve = generateAnalogSaturationCurve(type, drive);
      if (isInit || now <= 0.0001) {
        waveShaperA.curve = nextCurve;
        shaperGainA.gain.value = 1.0;
        shaperGainB.gain.value = 0.0;
        activeSlot = 'A';
      } else {
        // Crossfade smoothly over ~12ms on inactive WaveShaper so slider moves never click!
        if (activeSlot === 'A') {
          waveShaperB.curve = nextCurve;
          shaperGainA.gain.setTargetAtTime(0.0, now, 0.004);
          shaperGainB.gain.setTargetAtTime(1.0, now, 0.004);
          activeSlot = 'B';
        } else {
          waveShaperA.curve = nextCurve;
          shaperGainB.gain.setTargetAtTime(0.0, now, 0.004);
          shaperGainA.gain.setTargetAtTime(1.0, now, 0.004);
          activeSlot = 'A';
        }
      }
      currentSatSignature = sig;
    }

    const { inputGainLinear, outputTrimLinear } = computeSaturationGainStaging(
      type,
      drive
    );
    applyAudioParam(satInputGain.gain, inputGainLinear, bypassNow);
    applyAudioParam(satOutputTrim.gain, outputTrimLinear, bypassNow);
    applyAudioParam(warmthTilt.gain, tiltDb, bypassNow);
  };

  updateSaturationState(initialChain, ctx.currentTime, true);

  inputNode.connect(satDryBypassGain);
  satDryBypassGain.connect(postSatNode);

  inputNode.connect(satInputGain);
  satInputGain.connect(waveShaperA);
  satInputGain.connect(waveShaperB);
  waveShaperA.connect(shaperGainA);
  waveShaperB.connect(shaperGainB);
  shaperGainA.connect(dcBlocker);
  shaperGainB.connect(dcBlocker);
  dcBlocker.connect(warmthTilt);
  warmthTilt.connect(satOutputTrim);
  satOutputTrim.connect(satWetActiveGain);
  satWetActiveGain.connect(postSatNode);

  const isTrueBypassInit = (initialChain.intensityScale ?? 1) <= 0.005;
  const initHumanizerCfg = initialChain.forensicHumanizer
    ? {
        ...initialChain.forensicHumanizer,
        enabled: !isTrueBypassInit && initialChain.forensicHumanizer.enabled,
      }
    : { ...DEFAULT_FORENSIC_HUMANIZER_CONFIG, enabled: false };

  const humanizerStage = ForensicHumanizerDSP.createControllableHumanizerStage(
    ctx,
    initHumanizerCfg
  );
  postSatNode.connect(humanizerStage.inputNode);

  const updatePostCompressor = (chain: MasteringDspChain, now: number) => {
    updateSaturationState(chain, now, false);
    const isTrueBypass = (chain.intensityScale ?? 1) <= 0.005;
    if (chain.forensicHumanizer) {
      humanizerStage.updateConfig(
        {
          ...chain.forensicHumanizer,
          enabled: !isTrueBypass && chain.forensicHumanizer.enabled,
        },
        now
      );
    }
  };

  return {
    inputNode,
    outputNode: humanizerStage.outputNode,
    satDryBypassGain,
    satWetActiveGain,
    updatePostCompressor,
    dispose: () => humanizerStage.dispose(),
  };
}

/**
 * Builds the full live 6-stage Studio Mastering DSP graph using our pure-TS AudioWorklets
 * for Bus Compression (Stage 4A) and Lookahead True Peak Limiting (Stage 5).
 */
export function buildMasteringDspGraph(
  ctx: BaseAudioContext,
  initialChain: MasteringDspChain,
  initialMakeupDriveDb = 0
): MasteringGraphHandles {
  const preStages = buildPreCompressorStages(ctx, initialChain);
  const postStages = buildPostCompressorStages(ctx, initialChain);
  const outputNode = ctx.createGain();

  let compWorkletNode: AudioWorkletNode | null = null;
  let limiterWorkletNode: AudioWorkletNode | null = null;
  let compGrDb = 0;
  let limGrDb = 0;

  const isTrueBypassInit = (initialChain.intensityScale ?? 1) <= 0.005;
  const isCompBypassInit =
    isTrueBypassInit ||
    initialChain.sectionToggles?.compressorEnabled === false ||
    initialChain.compressor.parallelMix <= 0.005;
  const isLimBypassInit =
    isTrueBypassInit || initialChain.sectionToggles?.limiterEnabled === false;

  const canCreateWorklet =
    typeof AudioWorkletNode !== 'undefined' && registeredDynamicsCtx.has(ctx);

  if (canCreateWorklet) {
    try {
      compWorkletNode = new AudioWorkletNode(ctx, 'mastering-bus-compressor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialParams: buildBusCompressorParams(initialChain),
          initialBypass: isCompBypassInit,
        },
      });
      compWorkletNode.port.onmessage = (
        ev: MessageEvent<{ type: string; grDb?: number }>
      ) => {
        if (ev.data?.type === 'gr' && typeof ev.data.grDb === 'number') {
          compGrDb = ev.data.grDb;
        }
      };

      limiterWorkletNode = new AudioWorkletNode(
        ctx,
        'mastering-lookahead-limiter',
        {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          processorOptions: {
            initialParams: buildLookaheadLimiterParams(
              initialChain,
              isLimBypassInit ? 0 : initialMakeupDriveDb
            ),
            initialBypass: isLimBypassInit,
          },
        }
      );
      limiterWorkletNode.port.onmessage = (
        ev: MessageEvent<{ type: string; grDb?: number }>
      ) => {
        if (ev.data?.type === 'gr' && typeof ev.data.grDb === 'number') {
          limGrDb = ev.data.grDb;
        }
      };
    } catch {
      compWorkletNode = null;
      limiterWorkletNode = null;
    }
  }

  // Fallback safety dynamics + brickwall clipper if worklet module isn't available yet
  const fallbackLimiterDryGain = ctx.createGain();
  fallbackLimiterDryGain.gain.value = isLimBypassInit ? 1.0 : 0.0;
  const fallbackLimiterWetGain = ctx.createGain();
  fallbackLimiterWetGain.gain.value = isLimBypassInit ? 0.0 : 1.0;

  const fallbackDriveGain = ctx.createGain();
  fallbackDriveGain.gain.value = isLimBypassInit
    ? 1.0
    : Math.pow(10, Math.min(12, initialMakeupDriveDb) / 20);
  const fallbackSafetyComp = ctx.createDynamicsCompressor();
  fallbackSafetyComp.threshold.value = -2.0;
  fallbackSafetyComp.knee.value = 2.0;
  fallbackSafetyComp.ratio.value = 16;
  fallbackSafetyComp.attack.value = 0.001;
  fallbackSafetyComp.release.value = 0.06;
  const fallbackBrickwallShaper = ctx.createWaveShaper();
  fallbackBrickwallShaper.oversample = '4x';
  fallbackBrickwallShaper.curve = createBrickwallMaximizerCurve(
    initialChain.limiter.ceilingDbTp,
    initialChain.limiter.softClipPrePct ?? 0.25
  );
  let lastFallbackCeiling = initialChain.limiter.ceilingDbTp;

  if (compWorkletNode && limiterWorkletNode) {
    preStages.outputNode.connect(compWorkletNode);
    compWorkletNode.connect(postStages.inputNode);
    postStages.outputNode.connect(limiterWorkletNode);
    limiterWorkletNode.connect(outputNode);
  } else {
    preStages.outputNode.connect(postStages.inputNode);
    postStages.outputNode.connect(fallbackLimiterDryGain);
    fallbackLimiterDryGain.connect(outputNode);

    postStages.outputNode.connect(fallbackDriveGain);
    fallbackDriveGain.connect(fallbackSafetyComp);
    fallbackSafetyComp.connect(fallbackBrickwallShaper);
    fallbackBrickwallShaper.connect(fallbackLimiterWetGain);
    fallbackLimiterWetGain.connect(outputNode);
  }

  const syncWorklets = (chain: MasteringDspChain, driveDb: number, now?: number) => {
    const isTrueBypass = (chain.intensityScale ?? 1) <= 0.005;
    const compBypass =
      isTrueBypass ||
      chain.sectionToggles?.compressorEnabled === false ||
      chain.compressor.parallelMix <= 0.005;
    const limBypass = isTrueBypass || chain.sectionToggles?.limiterEnabled === false;

    if (compBypass) compGrDb = 0;
    if (limBypass) limGrDb = 0;

    if (compWorkletNode) {
      compWorkletNode.port.postMessage({
        type: 'config',
        params: buildBusCompressorParams(chain),
        bypass: compBypass,
      });
    }
    if (limiterWorkletNode) {
      limiterWorkletNode.port.postMessage({
        type: 'config',
        params: buildLookaheadLimiterParams(chain, limBypass ? 0 : driveDb),
        bypass: limBypass,
      });
    }

    applyAudioParam(fallbackLimiterDryGain.gain, limBypass ? 1.0 : 0.0, now);
    applyAudioParam(fallbackLimiterWetGain.gain, limBypass ? 0.0 : 1.0, now);
    applyAudioParam(
      fallbackDriveGain.gain,
      limBypass ? 1.0 : Math.pow(10, Math.max(-18, Math.min(16, driveDb)) / 20),
      now
    );

    if (
      !limiterWorkletNode &&
      Math.abs(chain.limiter.ceilingDbTp - lastFallbackCeiling) > 0.05
    ) {
      lastFallbackCeiling = chain.limiter.ceilingDbTp;
      fallbackBrickwallShaper.curve = createBrickwallMaximizerCurve(
        chain.limiter.ceilingDbTp,
        chain.limiter.softClipPrePct ?? 0.25
      );
    }
  };

  syncWorklets(initialChain, initialMakeupDriveDb);

  const applyDspChain = (
    chain: MasteringDspChain,
    driveDb: number,
    now = ctx.currentTime
  ) => {
    preStages.updatePreCompressor(chain, now);
    postStages.updatePostCompressor(chain, now);
    syncWorklets(chain, driveDb, now);
  };

  return {
    inputNode: preStages.inputNode,
    drumLayerBusInput: preStages.drumLayerBusInput,
    transientDuckHandles: preStages.transientDuckHandles,
    outputNode,
    midSideMatrix: preStages.midSideMatrix,
    compWorkletNode,
    limiterWorkletNode,
    bypassGates: {
      ...preStages.bypassGates,
      satDryBypassGain: postStages.satDryBypassGain,
      satWetActiveGain: postStages.satWetActiveGain,
    },
    getLiveGainReduction: () => ({ compGrDb, limGrDb }),
    resetDynamics: () => {
      compGrDb = 0;
      limGrDb = 0;
      compWorkletNode?.port.postMessage({ type: 'reset' });
      limiterWorkletNode?.port.postMessage({ type: 'reset' });
    },
    applyDspChain,
    dispose: () => {
      postStages.dispose();
      try {
        if (compWorkletNode) {
          compWorkletNode.port.onmessage = null;
          compWorkletNode.disconnect();
        }
        if (limiterWorkletNode) {
          limiterWorkletNode.port.onmessage = null;
          limiterWorkletNode.disconnect();
        }
        outputNode.disconnect();
      } catch {
        // ignore
      }
    },
  };
}

import { describe, it, expect } from 'vitest';
import {
  assembleArrangedAudioBuffer,
  compileLiveArrangement,
  computeArrangementSignature,
  mergeArrangementIntoPrompterData,
  reconcileIncomingPrompterWithLocalArrangement,
  resolveSourceSectionRegions,
} from '../arrangementEngine';
import {
  buildShiftedBeatGrid,
  computePhaseLockedPreRollSeconds,
  computeSongCueSignature,
  resolveEffectivePlaybackBounds,
  scheduleSectionVoiceCues,
} from '../cueEngine';

function createMockAudioContext(sampleRate: number = 44100): BaseAudioContext {
  return {
    sampleRate,
    createBuffer(numChannels: number, length: number, sr: number) {
      const channels = Array.from({ length: numChannels }, () => new Float32Array(length));
      return {
        sampleRate: sr,
        numberOfChannels: numChannels,
        length,
        duration: length / sr,
        getChannelData(ch: number) {
          return channels[ch];
        },
      } as unknown as AudioBuffer;
    },
  } as unknown as BaseAudioContext;
}

describe('arrangementEngine — Non-Destructive Live Stage Section Sequencer', () => {
  const baseSections = [
    { id: 'sec_intro', name: 'INTRO', time: 0, cueEnabled: true, duration: 8 },
    { id: 'sec_v1', name: 'VERSO 1', time: 8, cueEnabled: true, duration: 8 },
    { id: 'sec_puente', name: 'PUENTE', time: 24, cueEnabled: true, duration: 8 },
    { id: 'sec_c1', name: 'CORO 1', time: 40, cueEnabled: true, duration: 8 },
    { id: 'sec_v2', name: 'VERSO 2', time: 56, cueEnabled: true, duration: 8 },
    { id: 'sec_c2', name: 'CORO 2', time: 72, cueEnabled: true, duration: 8 },
    { id: 'sec_final', name: 'FINAL', time: 88, cueEnabled: true, duration: 8 },
  ];

  const buildScenarioPrompterData = (enabled: boolean) => ({
    bpm: 120,
    timeSignature: '4/4',
    firstBeatOffset: 0,
    liveMixMeta: {
      preRollBars: 2,
      preRollSec: 4,
      musicDurationSec: 104,
      exportedAt: '2026-12-07T00:00:00Z',
    },
    sections: baseSections,
    chords: [
      { id: 'ch_1', chord: 'C', time: 0 },
      { id: 'ch_2', chord: 'Am', time: 24 },
      { id: 'ch_3', chord: 'F', time: 32 },
      { id: 'ch_4', chord: 'G', time: 88 },
    ],
    lyrics: [
      { id: 'lyr_puente', text: 'Levantamos tu nombre', startMs: (25 + 4) * 1000, durationMs: 4000, placed: true },
      { id: 'lyr_final', text: 'Amen por siempre', startMs: (90 + 4) * 1000, durationMs: 4000, placed: true },
    ],
    arrangement: {
      enabled,
      crossfadeMs: 14,
      sourceMusicDurationSec: 104,
      steps: [
        { stepId: 'st_0', sectionId: 'sec_intro', sectionNameSnapshot: 'INTRO', cueEnabled: true },
        { stepId: 'st_1', sectionId: 'sec_v1', sectionNameSnapshot: 'VERSO 1', cueEnabled: true },
        { stepId: 'st_2', sectionId: 'sec_puente', sectionNameSnapshot: 'PUENTE', cueEnabled: true },
        { stepId: 'st_3', sectionId: 'sec_c1', sectionNameSnapshot: 'CORO 1', cueEnabled: true },
        { stepId: 'st_4', sectionId: 'sec_v2', sectionNameSnapshot: 'VERSO 2', cueEnabled: true },
        { stepId: 'st_5', sectionId: 'sec_c2', sectionNameSnapshot: 'CORO 2', cueEnabled: true },
        { stepId: 'st_6', sectionId: 'sec_puente', sectionNameSnapshot: 'PUENTE', cueEnabled: true },
        { stepId: 'st_7', sectionId: 'sec_final', sectionNameSnapshot: 'FINAL', cueEnabled: true },
      ],
    },
  });

  it('1. Compiles INTRO -> VERSO 1 -> PUENTE -> CORO 1 -> VERSO 2 -> CORO 2 -> PUENTE (rep) -> FINAL, toggles 1:1 and updates bounds/signatures', () => {
    const activePd = buildScenarioPrompterData(true);
    const compiled = compileLiveArrangement(activePd, 104, 4);

    expect(compiled.isActive).toBe(true);
    expect(compiled.sourceMusicDurationSec).toBeCloseTo(104, 4);
    expect(compiled.virtualMusicDurationSec).toBeCloseTo(120, 4);
    expect(compiled.segments).toHaveLength(8);

    const repeatedPuente = compiled.segments[6];
    expect(repeatedPuente.sectionId).toBe('sec_puente');
    expect(repeatedPuente.isRepeatedOccurrence).toBe(true);
    expect(repeatedPuente.occurrenceNumber).toBe(2);
    expect(repeatedPuente.name).toBe('PUENTE (2)');
    expect(repeatedPuente.bars).toBe(8);
    expect(repeatedPuente.virtualStartSec).toBeCloseTo(88, 4);
    expect(repeatedPuente.virtualEndSec).toBeCloseTo(104, 4);
    expect(repeatedPuente.sourceStartSec).toBeCloseTo(24, 4);
    expect(repeatedPuente.sourceEndSec).toBeCloseTo(40, 4);

    const shiftedFinal = compiled.segments[7];
    expect(shiftedFinal.sectionId).toBe('sec_final');
    expect(shiftedFinal.virtualStartSec).toBeCloseTo(104, 4);
    expect(shiftedFinal.virtualEndSec).toBeCloseTo(120, 4);
    expect(shiftedFinal.offsetDeltaSec).toBeCloseTo(16, 4);

    // Toggling enabled: false restores Original 1:1
    const originalPd = buildScenarioPrompterData(false);
    const originalCompiled = compileLiveArrangement(originalPd, 104, 4);
    expect(originalCompiled.isActive).toBe(false);
    expect(originalCompiled.virtualMusicDurationSec).toBeCloseTo(104, 4);
    expect(originalCompiled.signature).toBe('linear-1x1');

    // resolveEffectivePlaybackBounds reflects virtual vs linear bounds
    const activeBounds = resolveEffectivePlaybackBounds(activePd, 4 + 120 + 0.35);
    expect(activeBounds.preRollSec).toBe(4);
    expect(activeBounds.musicDurationSec).toBeCloseTo(120, 4);
    expect(activeBounds.autoAdvanceAtGlobalSec).toBeCloseTo(124.35, 3);

    const originalBounds = resolveEffectivePlaybackBounds(originalPd, 4 + 104 + 0.35);
    expect(originalBounds.musicDurationSec).toBeCloseTo(104, 4);

    // Signatures invalidate downstream RAM/IndexedDB caches when toggled or mutated
    const sigOff = computeSongCueSignature({ id: 'song-1', prompter_data: originalPd });
    const sigOn = computeSongCueSignature({ id: 'song-1', prompter_data: activePd });
    expect(sigOff).not.toBe(sigOn);
    expect(computeArrangementSignature(originalPd.arrangement, baseSections)).toBe('linear-1x1');
    expect(computeArrangementSignature(activePd.arrangement, baseSections)).toBe(compiled.signature);
  });

  it('2. Full-span region resolution prevents Studio Prompter 4-bar default truncation trap and extends last section to song end', () => {
    // Sections saved with Studio Prompter default `duration: 8` (4 bars) even though Verse is 16 bars (32s) apart
    const pd = {
      bpm: 120,
      timeSignature: '4/4',
      firstBeatOffset: 0,
      liveMixMeta: { preRollSec: 4, musicDurationSec: 96 },
      sections: [
        { id: 's_intro', name: 'INTRO', time: 0, duration: 8 },
        { id: 's_verso', name: 'VERSO', time: 8, duration: 8 },
        { id: 's_coro', name: 'CORO', time: 40, duration: 8 },
        { id: 's_final', name: 'FINAL', time: 72, duration: 8 },
      ],
    };

    const regions = resolveSourceSectionRegions(pd, 96);
    expect(regions).toHaveLength(4);

    // VERSO spans full 32s (16 bars), NOT truncated to 8s
    expect(regions[1].sourceStartSec).toBe(8);
    expect(regions[1].sourceEndSec).toBe(40);
    expect(regions[1].durationSec).toBe(32);
    expect(regions[1].bars).toBe(16);

    // Last section FINAL extends all the way to sourceMusicDurationSec (96s = 12 bars)
    expect(regions[3].sourceStartSec).toBe(72);
    expect(regions[3].sourceEndSec).toBe(96);
    expect(regions[3].durationSec).toBe(24);
    expect(regions[3].bars).toBe(12);
  });

  it('3. Coalesces contiguous spans and assembles PCM AudioBuffer in RAM preserving preRoll bit-for-bit with clickless seams', () => {
    const activePd = buildScenarioPrompterData(true);
    const compiled = compileLiveArrangement(activePd, 104, 4);

    // First 6 contiguous sections coalesce into 1 span + repeated PUENTE + shifted FINAL = 3 spans
    expect(compiled.coalescedSpans).toHaveLength(3);
    expect(compiled.coalescedSpans[0]).toMatchObject({
      spanIndex: 0,
      sourceStartSec: 0,
      sourceEndSec: 88,
      virtualStartSec: 0,
      virtualEndSec: 88,
      isDiscontinuousFromPrev: false,
    });
    expect(compiled.coalescedSpans[1]).toMatchObject({
      spanIndex: 1,
      sourceStartSec: 24,
      sourceEndSec: 40,
      virtualStartSec: 88,
      virtualEndSec: 104,
      isDiscontinuousFromPrev: true,
    });
    expect(compiled.coalescedSpans[2]).toMatchObject({
      spanIndex: 2,
      sourceStartSec: 88,
      sourceEndSec: 104,
      virtualStartSec: 104,
      virtualEndSec: 120,
      isDiscontinuousFromPrev: true,
    });

    const sr = 44100;
    const preRollSec = 4;
    const preRollSamples = preRollSec * sr;
    const totalSrcSamples = Math.round((preRollSec + 104 + 0.5) * sr);
    const ctx = createMockAudioContext(sr);
    const srcBuf = ctx.createBuffer(2, totalSrcSamples, sr);

    // Populate distinct smooth waveforms per channel and deterministic marker in Pre-Roll
    for (let ch = 0; ch < 2; ch++) {
      const data = srcBuf.getChannelData(ch);
      for (let i = 0; i < preRollSamples; i++) {
        data[i] = Math.sin((2 * Math.PI * 880 * i) / sr) * 0.42;
      }
      for (let i = preRollSamples; i < totalSrcSamples; i++) {
        const musSec = (i - preRollSamples) / sr;
        // Opposite polarity around jumps so seam blending is exercised
        const freq = musSec >= 24 && musSec < 40 ? 220 : musSec >= 88 ? 330 : 110;
        const phaseShift = musSec >= 24 && musSec < 40 ? Math.PI : 0;
        data[i] = Math.sin((2 * Math.PI * freq * musSec) + phaseShift + ch * 0.2) * 0.5;
      }
    }

    const outBuf = assembleArrangedAudioBuffer(ctx, srcBuf, compiled, {
      preRollSec,
      crossfadeMs: 14,
      tailPadSec: 0.35,
    });

    const expectedLen = preRollSamples + Math.round(120 * sr) + Math.round(0.35 * sr);
    expect(outBuf.length).toBe(expectedLen);
    expect(outBuf.numberOfChannels).toBe(2);

    const outCh0 = outBuf.getChannelData(0);
    const srcCh0 = srcBuf.getChannelData(0);

    // 1. Pre-Roll is bit-for-bit identical
    let preRollMismatches = 0;
    for (let i = 0; i < preRollSamples; i++) {
      if (outCh0[i] !== srcCh0[i]) preRollMismatches++;
    }
    expect(preRollMismatches).toBe(0);

    // 2. No NaNs, Infinities or clipping anywhere in the assembled buffer
    let nonFiniteCount = 0;
    let clippedCount = 0;
    for (let i = 0; i < outCh0.length; i++) {
      const v = outCh0[i];
      if (!Number.isFinite(v)) nonFiniteCount++;
      else if (v < -1 || v > 1) clippedCount++;
    }
    expect(nonFiniteCount).toBe(0);
    expect(clippedCount).toBe(0);

    // 3. Repeated PUENTE core sample at virtual 92s (music 88+4s -> 24+4s in source) matches PUENTE source
    const coreVirtIdx = preRollSamples + Math.round(92 * sr);
    const coreSrcIdx = preRollSamples + Math.round(28 * sr);
    expect(outCh0[coreVirtIdx]).toBeCloseTo(srcCh0[coreSrcIdx], 5);

    // 4. Seam at virtual 88s (entering repeated PUENTE) is continuous (no hard cliff jump)
    const seam1Idx = preRollSamples + Math.round(88 * sr);
    const maxStepAtSeam1 = Math.max(
      Math.abs(outCh0[seam1Idx] - outCh0[seam1Idx - 1]),
      Math.abs(outCh0[seam1Idx + 1] - outCh0[seam1Idx])
    );
    expect(maxStepAtSeam1).toBeLessThan(0.15);
  });

  it('4. Projects Chords and Lyrics preserving lyricReferencePreRollSec and generating unique lyric IDs', () => {
    const activePd = buildScenarioPrompterData(true);
    const compiled = compileLiveArrangement(activePd, 104, 4);
    const proj = compiled.projectedPrompterData;

    // Repeated PUENTE duplicates 'Am' at 88s and 'F' at 96s; FINAL moves 'G' from 88s to 104s
    const amChords = proj.chords.filter((c: any) => c.chord === 'Am');
    expect(amChords).toHaveLength(2);
    expect(amChords[0].time).toBeCloseTo(24, 3);
    expect(amChords[1].time).toBeCloseTo(88, 3);

    const fChords = proj.chords.filter((c: any) => c.chord === 'F');
    expect(fChords).toHaveLength(2);
    expect(fChords[0].time).toBeCloseTo(32, 3);
    expect(fChords[1].time).toBeCloseTo(96, 3);

    const gChords = proj.chords.filter((c: any) => c.chord === 'G');
    expect(gChords).toHaveLength(1);
    expect(gChords[0].time).toBeCloseTo(104, 3);

    // Lyrics maintain +4s Pre-Roll alignment & unique __arr_<stepIndex> IDs
    const puenteLyrics = proj.lyrics.filter((l: any) => String(l.id).startsWith('lyr_puente'));
    expect(puenteLyrics).toHaveLength(2);
    expect(puenteLyrics[0].id).toBe('lyr_puente__arr_2');
    expect(puenteLyrics[0].startMs).toBe((25 + 4) * 1000);
    expect(puenteLyrics[1].id).toBe('lyr_puente__arr_6');
    expect(puenteLyrics[1].startMs).toBe((89 + 4) * 1000);

    const finalLyric = proj.lyrics.find((l: any) => String(l.id).startsWith('lyr_final'));
    expect(finalLyric).toBeDefined();
    expect(finalLyric.id).toBe('lyr_final__arr_7');
    expect(finalLyric.startMs).toBe((106 + 4) * 1000);
  });

  it('5. Predictive Voice Guide announces repeated PUENTE and shifted FINAL 1 bar ahead and respects cueEnabled: false', () => {
    const activePd = buildScenarioPrompterData(true);
    const compiled = compileLiveArrangement(activePd, 104, 4);

    const mockCueBuffers: Record<string, any> = {
      intro: {},
      verso: {},
      coro: {},
      puente: {},
      final: {},
      '2': {},
      '3': {},
      '4': {},
    };

    const grid = buildShiftedBeatGrid(compiled.projectedPrompterData, 4, 120, 0);
    const scheduled: { bufName: string; timeSec: number }[] = [];

    scheduleSectionVoiceCues(
      compiled.projectedPrompterData.sections,
      grid.shiftedBeatTimes,
      4,
      4,
      mockCueBuffers,
      (bufName, beatIndex) => {
        scheduled.push({ bufName, timeSec: grid.shiftedBeatTimes[beatIndex] });
      },
      grid.downbeatIndex
    );

    // Repeated PUENTE is at virtual 88s (global 92s) -> 1 bar prior = 90s: ["puente", "2", "3", "4"]
    const repPuenteCues = scheduled.filter((c) => c.timeSec >= 89.9 && c.timeSec <= 91.6);
    expect(repPuenteCues.map((c) => c.bufName)).toEqual(['puente', '2', '3', '4']);
    expect(repPuenteCues[0].timeSec).toBeCloseTo(90, 2);

    // Shifted FINAL is at virtual 104s (global 108s) -> 1 bar prior = 106s: ["final", "2", "3", "4"]
    const finalCues = scheduled.filter((c) => c.timeSec >= 105.9 && c.timeSec <= 107.6);
    expect(finalCues.map((c) => c.bufName)).toEqual(['final', '2', '3', '4']);
    expect(finalCues[0].timeSec).toBeCloseTo(106, 2);

    // Turning cueEnabled: false on step 6 silences repeated PUENTE's announcement
    const mutedStepPd = buildScenarioPrompterData(true);
    mutedStepPd.arrangement.steps[6].cueEnabled = false;
    const mutedCompiled = compileLiveArrangement(mutedStepPd, 104, 4);
    const mutedScheduled: { bufName: string; timeSec: number }[] = [];
    scheduleSectionVoiceCues(
      mutedCompiled.projectedPrompterData.sections,
      grid.shiftedBeatTimes,
      4,
      4,
      mockCueBuffers,
      (bufName, beatIndex) => {
        mutedScheduled.push({ bufName, timeSec: grid.shiftedBeatTimes[beatIndex] });
      },
      grid.downbeatIndex
    );

    expect(mutedScheduled.filter((c) => c.timeSec >= 89.9 && c.timeSec <= 91.6)).toHaveLength(0);
    expect(mutedScheduled.filter((c) => c.timeSec >= 105.9 && c.timeSec <= 107.6).map((c) => c.bufName)).toEqual([
      'final',
      '2',
      '3',
      '4',
    ]);
  });

  it('6. Phase-Lock Invariant: preserves Bar 1 alignment when starting mid-song on CORO with firstBeatOffset > 0 and omits pickup dead air when INTRO repeats mid-song', () => {
    const pdWithOffset = {
      bpm: 120,
      timeSignature: '4/4',
      firstBeatOffset: 0.6,
      liveMixMeta: { musicDurationSec: 56.6 },
      sections: [
        { id: 's_intro', name: 'INTRO', time: 0.6 },
        { id: 's_verso', name: 'VERSO', time: 8.6 },
        { id: 's_coro', name: 'CORO', time: 24.6 },
        { id: 's_final', name: 'FINAL', time: 40.6 },
      ],
      arrangement: {
        enabled: true,
        sourceMusicDurationSec: 56.6,
        steps: [
          // Subcase A: Jump directly to CORO as Step 0
          { stepId: 'st_coro0', sectionId: 's_coro', sectionNameSnapshot: 'CORO', cueEnabled: true },
          { stepId: 'st_final', sectionId: 's_final', sectionNameSnapshot: 'FINAL', cueEnabled: true },
          // Subcase B: Repeat INTRO mid-song
          { stepId: 'st_intro_rep', sectionId: 's_intro', sectionNameSnapshot: 'INTRO', cueEnabled: true },
        ],
      },
    };

    const compiled = compileLiveArrangement(pdWithOffset, 56.6, 0);
    expect(compiled.isActive).toBe(true);

    // Step 0 (CORO) starts virtual timeline at baseFirstBeat = 0.6s so Bar 1 Beat 1 phase locks with Pre-Roll
    const step0 = compiled.segments[0];
    expect(step0.virtualStartSec).toBeCloseTo(0.6, 4);
    expect(step0.sourceStartSec).toBeCloseTo(24.6, 4);

    // Phase-locked 2-bar Pre-Roll at 120 BPM (bar=2s) with firstBeatOffset=0.6s is 3.4s => downbeat at 3.4+0.6 = 4.0s
    const preRoll = computePhaseLockedPreRollSeconds(compiled.projectedPrompterData, 2, 0);
    expect(preRoll).toBeCloseTo(3.4, 4);
    const grid = buildShiftedBeatGrid(compiled.projectedPrompterData, preRoll, compiled.virtualMusicDurationSec, 0);
    expect(grid.firstActiveBeatIndex).toBe(0);
    expect(grid.downbeatIndex).toBe(8);
    expect(grid.shiftedBeatTimes[grid.downbeatIndex]).toBeCloseTo(4.0, 3);

    // Step 2 (repeated INTRO mid-song) slices cleanly from musicalDownbeatStartSec (0.6s), omitting initial dead air 0..0.6s
    const step2IntroRep = compiled.segments[2];
    expect(step2IntroRep.baseName).toBe('INTRO');
    expect(step2IntroRep.sourceStartSec).toBeCloseTo(0.6, 4);
    expect(step2IntroRep.sourceEndSec).toBeCloseTo(8.6, 4);
    expect(step2IntroRep.durationSec).toBeCloseTo(8.0, 4);
  });

  it('7. mergeArrangementIntoPrompterData preserves chords, lyrics, bpm, beatTimes & liveMixMeta even when remotePrompterData is null or empty', () => {
    const localPd = buildScenarioPrompterData(false);
    const partialLocalPd = {
      ...localPd,
      beatTimes: [0, 0.5, 1.0, 1.5],
      background: { type: 'obsidian-red', pulseWithBpm: true },
      sections: [
        { name: 'INTRO', time: 0, cueEnabled: true, duration: 8 },
        { name: 'CORO', time: 8, cueEnabled: true, duration: 8 },
      ],
    };

    const nextArrangement = {
      enabled: true,
      crossfadeMs: 14,
      steps: [],
    };

    // Null remote row (e.g. network hiccup or partial SELECT result) must NEVER wipe local data
    const { mergedPrompterData, normalizedArrangement } = mergeArrangementIntoPrompterData({
      localPrompterData: partialLocalPd,
      remotePrompterData: null,
      nextArrangement,
      nowIso: '2026-12-09T16:15:00.000Z',
    });

    expect(mergedPrompterData.bpm).toBe(120);
    expect(mergedPrompterData.chords).toHaveLength(4);
    expect(mergedPrompterData.lyrics).toHaveLength(2);
    expect(mergedPrompterData.beatTimes).toEqual([0, 0.5, 1.0, 1.5]);
    expect(mergedPrompterData.liveMixMeta.musicDurationSec).toBe(104);
    expect(mergedPrompterData.background.type).toBe('obsidian-red');
    expect(mergedPrompterData.sections[0].id).toBeTruthy();
    expect(normalizedArrangement.steps).toHaveLength(2);
    expect(normalizedArrangement.updatedAt).toBe('2026-12-09T16:15:00.000Z');
  });

  it('8. reconcileIncomingPrompterWithLocalArrangement shields unsaved or newer local arrangements while adopting remote lyrics/background', () => {
    const localWithUnsavedEdit: any = buildScenarioPrompterData(true);
    localWithUnsavedEdit.arrangement.updatedAt = '2026-12-09T16:20:00.000Z';

    const staleIncomingFromFocus: any = buildScenarioPrompterData(false);
    staleIncomingFromFocus.arrangement.updatedAt = '2026-12-09T16:10:00.000Z';
    staleIncomingFromFocus.lyrics = [
      { id: 'lyr_new', text: 'Letra actualizada en Lyric Studio', startMs: 5000, durationMs: 3000, placed: true },
    ];
    staleIncomingFromFocus.background = { type: 'amber-stage', pulseWithBpm: true };

    const protectedResult = reconcileIncomingPrompterWithLocalArrangement({
      localPrompterData: localWithUnsavedEdit,
      incomingPrompterData: staleIncomingFromFocus,
      preserveUnsavedLocalArrangement: true,
    });

    expect(protectedResult.arrangement.enabled).toBe(true);
    expect(protectedResult.arrangement.steps).toHaveLength(8);
    expect(protectedResult.lyrics[0].id).toBe('lyr_new');
    expect(protectedResult.background.type).toBe('amber-stage');

    // Also protects when local updatedAt is strictly newer even if preserve flag is false
    const newerTimestampResult = reconcileIncomingPrompterWithLocalArrangement({
      localPrompterData: localWithUnsavedEdit,
      incomingPrompterData: staleIncomingFromFocus,
      preserveUnsavedLocalArrangement: false,
    });
    expect(newerTimestampResult.arrangement.enabled).toBe(true);
    expect(newerTimestampResult.arrangement.steps).toHaveLength(8);

    // Accepts genuinely newer remote save when preserveUnsavedLocalArrangement is false
    const newerRemote: any = buildScenarioPrompterData(false);
    newerRemote.arrangement.updatedAt = '2026-12-09T16:25:00.000Z';
    const acceptedRemote = reconcileIncomingPrompterWithLocalArrangement({
      localPrompterData: localWithUnsavedEdit,
      incomingPrompterData: newerRemote,
      preserveUnsavedLocalArrangement: false,
    });
    expect(acceptedRemote.arrangement.enabled).toBe(false);
  });
});

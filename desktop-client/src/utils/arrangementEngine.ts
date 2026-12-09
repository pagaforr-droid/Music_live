export interface ArrangementStep {
  stepId: string;
  sectionId: string;
  sectionNameSnapshot?: string;
  sectionTimeSnapshot?: number;
  labelOverride?: string;
  cueEnabled?: boolean;
  startBarsDelta?: number;
  lengthBarsDelta?: number;
}

export interface ArrangementPreset {
  id: string;
  name: string;
  steps: ArrangementStep[];
  crossfadeMs?: number;
  updatedAt?: string;
}

export interface SongArrangementConfig {
  enabled: boolean;
  name?: string;
  crossfadeMs?: number;
  sourceMusicDurationSec?: number;
  steps: ArrangementStep[];
  presets?: ArrangementPreset[];
  activePresetId?: string | null;
  updatedAt?: string;
}

export interface ResolvedSourceSectionRegion {
  id: string;
  index: number;
  name: string;
  sourceStartSec: number;
  musicalDownbeatStartSec: number;
  sourceEndSec: number;
  durationSec: number;
  bars: number;
  cueEnabled: boolean;
}

export interface CompiledArrangementSegment {
  stepIndex: number;
  stepId: string;
  sectionId: string;
  name: string;
  baseName: string;
  isRepeatedOccurrence: boolean;
  occurrenceNumber: number;
  isDiscontinuousFromPrev: boolean;
  cueEnabled: boolean;
  sourceStartSec: number;
  sourceEndSec: number;
  durationSec: number;
  bars: number;
  virtualStartSec: number;
  virtualEndSec: number;
  offsetDeltaSec: number;
}

export interface CoalescedAudioSpan {
  spanIndex: number;
  sourceStartSec: number;
  sourceEndSec: number;
  virtualStartSec: number;
  virtualEndSec: number;
  durationSec: number;
  isDiscontinuousFromPrev: boolean;
}

export interface CompiledArrangementResult {
  isActive: boolean;
  signature: string;
  sourceMusicDurationSec: number;
  virtualMusicDurationSec: number;
  crossfadeMs: number;
  sourceRegions: ResolvedSourceSectionRegion[];
  segments: CompiledArrangementSegment[];
  coalescedSpans: CoalescedAudioSpan[];
  projectedPrompterData: any;
}

const DEFAULT_CROSSFADE_MS = 14;

function extractPd(songOrPrompterData: any): any {
  if (!songOrPrompterData) return null;
  if (songOrPrompterData.prompter_data !== undefined) {
    return songOrPrompterData.prompter_data;
  }
  return songOrPrompterData;
}

function getBeatsPerBarLocal(timeSignature?: string): number {
  const parsed = parseInt(String(timeSignature || '4/4').split('/')[0], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 4;
}

function getFirstBeatLocal(pd: any): number {
  if (!pd) return 0;
  if (pd.firstBeatOffset !== undefined && Number.isFinite(Number(pd.firstBeatOffset))) {
    return Math.max(0, Number(pd.firstBeatOffset));
  }
  if (Array.isArray(pd.chords) && pd.chords.length > 0) {
    const firstChord = Number(pd.chords[0]?.time);
    if (Number.isFinite(firstChord)) return Math.max(0, firstChord);
  }
  return 0;
}

function resolvePreRollFallbackLocal(pd: any): number {
  if (!pd) return 0;
  const metaPreRoll = pd?.liveMixMeta?.preRollSec;
  if (typeof metaPreRoll === 'number' && Number.isFinite(metaPreRoll) && metaPreRoll >= 0) {
    return metaPreRoll;
  }
  const bpm = Number(pd?.bpm);
  if (!Number.isFinite(bpm) || bpm <= 0) return 0;
  const beats = getBeatsPerBarLocal(pd?.timeSignature);
  return Number(Math.min((60 / bpm) * beats * 2, 16).toFixed(6));
}

function normalizeSectionLabelKey(raw: string | undefined): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\(\d+\)\s*$/g, '')
    .toUpperCase()
    .trim();
}

export function ensureStableSectionId(sec: any, idx: number): string {
  if (typeof sec?.id === 'string' && sec.id.trim().length > 0) {
    return sec.id.trim();
  }
  return `sec_base_${idx}_${Math.round((Number(sec?.time) || 0) * 100)}`;
}

export function ensureSectionsHaveStableIds<T extends { id?: string; time?: any }>(
  sections: T[] | undefined | null
): (T & { id: string })[] {
  if (!Array.isArray(sections)) return [];
  const used = new Set<string>();
  return sections.map((sec, idx) => {
    let candidate = ensureStableSectionId(sec, idx);
    while (used.has(candidate)) {
      candidate = `${candidate}_${idx}`;
    }
    used.add(candidate);
    return {
      ...sec,
      id: candidate,
    };
  });
}

export function resolveSourceMusicDurationSec(
  songOrPrompterData: any,
  rawDecodedBufferDuration?: number,
  preRollSecOverride?: number
): number {
  const pd = extractPd(songOrPrompterData);
  const preRoll =
    typeof preRollSecOverride === 'number' && Number.isFinite(preRollSecOverride)
      ? Math.max(0, preRollSecOverride)
      : resolvePreRollFallbackLocal(pd);

  const metaMusicDurRaw = Number(pd?.liveMixMeta?.musicDurationSec);
  const arrSrcDurRaw = Number(pd?.arrangement?.sourceMusicDurationSec);
  const metaMusicDur =
    Number.isFinite(metaMusicDurRaw) && metaMusicDurRaw > 0
      ? metaMusicDurRaw
      : Number.isFinite(arrSrcDurRaw) && arrSrcDurRaw > 0
      ? arrSrcDurRaw
      : NaN;
  const hasMetaDur = Number.isFinite(metaMusicDur) && metaMusicDur > 0;

  if (
    typeof rawDecodedBufferDuration === 'number' &&
    Number.isFinite(rawDecodedBufferDuration) &&
    rawDecodedBufferDuration > 0.5
  ) {
    const netFromBuf = Math.max(1, rawDecodedBufferDuration - preRoll);
    if (hasMetaDur && netFromBuf >= metaMusicDur - 0.5) {
      // If buffer contains at least the original music duration (plus optional tail), prefer exact musical duration
      if (Math.abs(netFromBuf - metaMusicDur) <= 3.0 || netFromBuf > metaMusicDur) {
        return metaMusicDur;
      }
    }
    return netFromBuf;
  }

  if (hasMetaDur) {
    return metaMusicDur;
  }

  const bpm = Number(pd?.bpm) || 120;
  const barDur = (60 / Math.max(20, Math.min(300, bpm))) * getBeatsPerBarLocal(pd?.timeSignature);

  let inferredMax = 0;
  if (Array.isArray(pd?.sections)) {
    for (const s of pd.sections) {
      const t = Number(s?.time);
      const d = Number(s?.duration);
      if (Number.isFinite(t)) {
        inferredMax = Math.max(inferredMax, t + (Number.isFinite(d) && d > 0 ? d : barDur * 4));
      }
    }
  }
  if (Array.isArray(pd?.chords)) {
    for (const c of pd.chords) {
      const t = Number(c?.time);
      if (Number.isFinite(t)) inferredMax = Math.max(inferredMax, t + barDur);
    }
  }
  if (Array.isArray(pd?.beatTimes) && pd.beatTimes.length > 0) {
    const lastBeat = Number(pd.beatTimes[pd.beatTimes.length - 1]);
    if (Number.isFinite(lastBeat)) inferredMax = Math.max(inferredMax, lastBeat + barDur);
  }
  if (Array.isArray(pd?.lyrics)) {
    for (const l of pd.lyrics) {
      const s =
        typeof l?.startMs === 'number'
          ? l.startMs / 1000
          : Number.isFinite(Number(l?.time))
          ? Number(l.time)
          : 0;
      const d =
        typeof l?.durationMs === 'number'
          ? l.durationMs / 1000
          : Number.isFinite(Number(l?.duration))
          ? Number(l.duration)
          : 3;
      inferredMax = Math.max(inferredMax, Math.max(0, s + d - preRoll));
    }
  }

  return Math.max(barDur, inferredMax > 0 ? inferredMax : 180);
}

function buildSourceBeatArray(pd: any, maxTimeSec: number): number[] {
  const bpm = Math.max(20, Math.min(300, Number(pd?.bpm) || 120));
  const beatDur = 60 / bpm;
  const baseFirstBeat = getFirstBeatLocal(pd);

  if (Array.isArray(pd?.beatTimes) && pd.beatTimes.length > 1) {
    const clean = pd.beatTimes
      .map((t: any) => Number(t))
      .filter((t: number) => Number.isFinite(t) && t >= 0)
      .sort((a: number, b: number) => a - b);

    if (clean.length > 1) {
      while (clean[0] - beatDur >= Math.max(0, baseFirstBeat - 0.02)) {
        clean.unshift(Number((clean[0] - beatDur).toFixed(4)));
      }
      while (clean[clean.length - 1] < maxTimeSec + beatDur * 8) {
        clean.push(Number((clean[clean.length - 1] + beatDur).toFixed(4)));
      }
      return clean;
    }
  }

  const beats: number[] = [];
  let t = baseFirstBeat;
  while (t <= maxTimeSec + beatDur * 8) {
    beats.push(Number(t.toFixed(6)));
    t += beatDur;
  }
  if (beats.length === 0) beats.push(0);
  return beats;
}

function snapSecToBeats(
  candidateSec: number,
  beats: number[],
  toleranceSec: number
): number {
  const safe = Math.max(0, candidateSec);
  if (!beats.length) return Number(safe.toFixed(4));

  // Binary search closest beat
  let lo = 0;
  let hi = beats.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] < safe) lo = mid + 1;
    else hi = mid;
  }

  let best = beats[lo];
  let bestDiff = Math.abs(best - safe);
  if (lo > 0) {
    const prevDiff = Math.abs(beats[lo - 1] - safe);
    if (prevDiff < bestDiff) {
      bestDiff = prevDiff;
      best = beats[lo - 1];
    }
  }
  return Number((bestDiff <= toleranceSec ? best : safe).toFixed(4));
}

export function resolveSourceSectionRegions(
  songOrPrompterData: any,
  sourceMusicDurationSec?: number
): ResolvedSourceSectionRegion[] {
  const pd = extractPd(songOrPrompterData);
  const rawSections = Array.isArray(pd?.sections) ? pd.sections : [];
  if (rawSections.length === 0) return [];

  const effDur = resolveSourceMusicDurationSec(pd, sourceMusicDurationSec, 0);
  const bpm = Math.max(20, Math.min(300, Number(pd?.bpm) || 120));
  const beatsPerBar = getBeatsPerBarLocal(pd?.timeSignature);
  const beatDur = 60 / bpm;
  const barDur = beatDur * beatsPerBar;
  const baseFirstBeat = getFirstBeatLocal(pd);
  const sourceBeats = buildSourceBeatArray(pd, effDur);
  const snapTol = Math.min(0.28, beatDur * 0.45);

  const normalized = ensureSectionsHaveStableIds<any>(rawSections)
    .map((sec: any, idx: number) => ({
      ...sec,
      origIdx: idx,
      time: Number(sec.time),
      name: String(sec.name || sec.section || `SECCIÓN ${idx + 1}`).trim() || `SECCIÓN ${idx + 1}`,
      cueEnabled: sec.cueEnabled !== false,
    }))
    .filter((s) => Number.isFinite(s.time) && s.time >= 0)
    .sort((a, b) => a.time - b.time);

  if (normalized.length === 0) return [];

  const snappedStarts = normalized.map((s) => snapSecToBeats(s.time, sourceBeats, snapTol));

  return normalized.map((sec, idx) => {
    const snappedStart = snappedStarts[idx];
    const isOpening = idx === 0 && snappedStart <= baseFirstBeat + Math.max(0.18, beatDur * 0.5);
    const musicalDownbeatStartSec = isOpening ? Number(Math.max(baseFirstBeat, snappedStart).toFixed(4)) : snappedStart;
    const sourceStartSec = isOpening ? 0 : snappedStart;

    let rawEndSec: number;
    if (idx < normalized.length - 1) {
      rawEndSec = Math.max(sourceStartSec + beatDur, snappedStarts[idx + 1]);
    } else {
      rawEndSec = Math.max(sourceStartSec + beatDur * 2, effDur);
    }
    const sourceEndSec = Number(rawEndSec.toFixed(4));
    const musicalSpan = Math.max(beatDur, sourceEndSec - musicalDownbeatStartSec);
    const bars = Math.max(0.5, Number((musicalSpan / barDur).toFixed(2)));

    return {
      id: sec.id,
      index: idx,
      name: sec.name.toUpperCase(),
      sourceStartSec,
      musicalDownbeatStartSec,
      sourceEndSec,
      durationSec: Number(Math.max(beatDur, sourceEndSec - sourceStartSec).toFixed(4)),
      bars,
      cueEnabled: sec.cueEnabled,
    };
  });
}

export function createDefaultArrangementSteps(
  sourceRegions: ResolvedSourceSectionRegion[]
): ArrangementStep[] {
  return sourceRegions.map((r) => ({
    stepId: `step_init_${r.index}_${r.id}`,
    sectionId: r.id,
    sectionNameSnapshot: r.name,
    sectionTimeSnapshot: r.musicalDownbeatStartSec,
    cueEnabled: r.cueEnabled,
  }));
}

export function hasActiveLiveArrangement(songOrPrompterData: any): boolean {
  const pd = extractPd(songOrPrompterData);
  return Boolean(
    pd?.arrangement?.enabled === true &&
      Array.isArray(pd?.arrangement?.steps) &&
      pd.arrangement.steps.length > 0 &&
      Array.isArray(pd?.sections) &&
      pd.sections.length > 0
  );
}

export function computeArrangementSignature(
  arrangement: SongArrangementConfig | undefined | null,
  sections?: any[]
): string {
  if (!arrangement?.enabled || !Array.isArray(arrangement.steps) || arrangement.steps.length === 0) {
    return 'linear-1x1';
  }
  const normalizedSecSig = Array.isArray(sections)
    ? ensureSectionsHaveStableIds(sections).map((s: any) => ({
        id: s.id,
        n: String(s.name || s.section || '').trim().toUpperCase(),
        t: Math.round((Number(s.time) || 0) * 1000),
        c: s.cueEnabled !== false ? 1 : 0,
      }))
    : [];
  const raw = JSON.stringify({
    xf: arrangement.crossfadeMs ?? DEFAULT_CROSSFADE_MS,
    steps: arrangement.steps.map((st) => ({
      s: st.sectionId,
      n: st.sectionNameSnapshot || '',
      t: st.sectionTimeSnapshot !== undefined ? Math.round(st.sectionTimeSnapshot * 1000) : null,
      o: st.labelOverride || '',
      c: st.cueEnabled !== false ? 1 : 0,
      sd: st.startBarsDelta || 0,
      ld: st.lengthBarsDelta || 0,
    })),
    secs: normalizedSecSig,
  });

  let fnv = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    fnv ^= raw.charCodeAt(i);
    fnv = Math.imul(fnv, 16777619);
  }
  return `arr-${(fnv >>> 0).toString(16)}-${arrangement.steps.length}`;
}

function matchStepToRegion(
  step: ArrangementStep,
  regions: ResolvedSourceSectionRegion[]
): ResolvedSourceSectionRegion | null {
  if (!step) return null;
  const byId = regions.find((r) => r.id === step.sectionId);
  if (byId) return byId;

  const targetName = normalizeSectionLabelKey(step.sectionNameSnapshot || step.labelOverride);
  if (targetName) {
    const sameName = regions.filter((r) => normalizeSectionLabelKey(r.name) === targetName);
    if (sameName.length > 0) {
      if (typeof step.sectionTimeSnapshot === 'number' && Number.isFinite(step.sectionTimeSnapshot)) {
        let closest = sameName[0];
        let minDiff = Math.abs(closest.musicalDownbeatStartSec - step.sectionTimeSnapshot);
        for (let i = 1; i < sameName.length; i++) {
          const diff = Math.abs(sameName[i].musicalDownbeatStartSec - step.sectionTimeSnapshot);
          if (diff < minDiff) {
            minDiff = diff;
            closest = sameName[i];
          }
        }
        if (minDiff <= 2.5) return closest;
      }
      return sameName[0];
    }
  }
  return null;
}

export function compileLiveArrangement(
  songOrPrompterData: any,
  sourceMusicDurationHint?: number,
  lyricReferencePreRollSec: number = 0
): CompiledArrangementResult {
  const pd = extractPd(songOrPrompterData) || {};
  const sourceMusicDurationSec = resolveSourceMusicDurationSec(
    pd,
    sourceMusicDurationHint,
    0
  );
  const sourceRegions = resolveSourceSectionRegions(pd, sourceMusicDurationSec);
  const arrangement = pd?.arrangement as SongArrangementConfig | undefined;
  const crossfadeMs = Math.max(
    4,
    Math.min(40, Number(arrangement?.crossfadeMs) || DEFAULT_CROSSFADE_MS)
  );

  if (!hasActiveLiveArrangement(pd) || sourceRegions.length === 0 || !arrangement) {
    return {
      isActive: false,
      signature: 'linear-1x1',
      sourceMusicDurationSec,
      virtualMusicDurationSec: sourceMusicDurationSec,
      crossfadeMs,
      sourceRegions,
      segments: [],
      coalescedSpans: [],
      projectedPrompterData: pd,
    };
  }

  const bpm = Math.max(20, Math.min(300, Number(pd?.bpm) || 120));
  const beatsPerBar = getBeatsPerBarLocal(pd?.timeSignature);
  const beatDur = 60 / bpm;
  const barDur = beatDur * beatsPerBar;
  const baseFirstBeat = getFirstBeatLocal(pd);
  const sourceBeats = buildSourceBeatArray(pd, sourceMusicDurationSec);
  const snapTol = Math.min(0.28, beatDur * 0.45);

  const matchedPairs: { step: ArrangementStep; region: ResolvedSourceSectionRegion }[] = [];
  for (const step of arrangement.steps) {
    const matched = matchStepToRegion(step, sourceRegions);
    if (matched) matchedPairs.push({ step, region: matched });
  }

  if (matchedPairs.length === 0) {
    return {
      isActive: false,
      signature: 'linear-1x1',
      sourceMusicDurationSec,
      virtualMusicDurationSec: sourceMusicDurationSec,
      crossfadeMs,
      sourceRegions,
      segments: [],
      coalescedSpans: [],
      projectedPrompterData: pd,
    };
  }

  const occurrenceCounts = new Map<string, number>();
  const segments: CompiledArrangementSegment[] = [];

  // Phase-Lock Invariant: si el paso 0 arranca en una sección que no es la de apertura (`region.index > 0`),
  // dejamos `[0 .. baseFirstBeat)` de aire silencioso inicial para que el Golpe 1 musical de `step 0`
  // caiga exactamente en `virtualTime = baseFirstBeat`, en fase 1:1 con el Pre-Roll y el Metrónomo.
  const firstStepUsesOpeningPickup =
    matchedPairs[0].region.index === 0 && !(matchedPairs[0].step.startBarsDelta);
  let virtualCursor = firstStepUsesOpeningPickup ? 0 : baseFirstBeat;

  for (let idx = 0; idx < matchedPairs.length; idx++) {
    const { step, region } = matchedPairs[idx];
    const startDeltaBars = Number(step.startBarsDelta) || 0;
    const lengthDeltaBars = Number(step.lengthBarsDelta) || 0;

    let srcStart =
      idx === 0 && region.index === 0 && startDeltaBars === 0
        ? region.sourceStartSec
        : region.musicalDownbeatStartSec;

    if (startDeltaBars !== 0) {
      srcStart = snapSecToBeats(
        Math.max(0, srcStart + startDeltaBars * barDur),
        sourceBeats,
        snapTol
      );
    }

    let srcEnd = region.sourceEndSec;
    if (lengthDeltaBars !== 0) {
      srcEnd = snapSecToBeats(
        Math.max(srcStart + barDur, srcEnd + lengthDeltaBars * barDur),
        sourceBeats,
        snapTol
      );
    }

    srcStart = Math.max(0, Math.min(sourceMusicDurationSec - beatDur, srcStart));
    srcEnd = Math.max(srcStart + beatDur, Math.min(sourceMusicDurationSec, srcEnd));

    const durSec = Number((srcEnd - srcStart).toFixed(4));
    const musicalSpanForBars =
      idx === 0 && region.index === 0 && startDeltaBars === 0
        ? Math.max(beatDur, srcEnd - Math.max(srcStart, baseFirstBeat))
        : durSec;
    const bars = Math.max(0.5, Number((musicalSpanForBars / barDur).toFixed(2)));

    const prevSeg = segments[segments.length - 1];
    const isDiscontinuousFromPrev = prevSeg
      ? Math.abs(prevSeg.sourceEndSec - srcStart) > 0.015
      : false;

    const prevOcc = occurrenceCounts.get(region.id) || 0;
    const occurrenceNumber = prevOcc + 1;
    occurrenceCounts.set(region.id, occurrenceNumber);
    const isRepeatedOccurrence = occurrenceNumber > 1;

    const displayName =
      step.labelOverride && step.labelOverride.trim().length > 0
        ? step.labelOverride.trim().toUpperCase()
        : isRepeatedOccurrence
        ? `${region.name} (${occurrenceNumber})`
        : region.name;

    const virtualStartSec = Number(virtualCursor.toFixed(4));
    const virtualEndSec = Number((virtualStartSec + durSec).toFixed(4));

    segments.push({
      stepIndex: idx,
      stepId: step.stepId || `step_${idx}_${region.id}`,
      sectionId: region.id,
      name: displayName,
      baseName: region.name,
      isRepeatedOccurrence,
      occurrenceNumber,
      isDiscontinuousFromPrev,
      cueEnabled: step.cueEnabled !== undefined ? Boolean(step.cueEnabled) : region.cueEnabled,
      sourceStartSec: Number(srcStart.toFixed(4)),
      sourceEndSec: Number(srcEnd.toFixed(4)),
      durationSec: durSec,
      bars,
      virtualStartSec,
      virtualEndSec,
      offsetDeltaSec: Number((virtualStartSec - srcStart).toFixed(4)),
    });

    virtualCursor = virtualEndSec;
  }

  // Fusionar bloques contiguos (Segment Coalescing) para cero cortes en tramos lineales naturales
  const coalescedSpans: CoalescedAudioSpan[] = [];
  for (const seg of segments) {
    const prevSpan = coalescedSpans[coalescedSpans.length - 1];
    if (
      prevSpan &&
      !seg.isDiscontinuousFromPrev &&
      Math.abs(prevSpan.sourceEndSec - seg.sourceStartSec) <= 0.015 &&
      Math.abs(prevSpan.virtualEndSec - seg.virtualStartSec) <= 0.015
    ) {
      prevSpan.sourceEndSec = seg.sourceEndSec;
      prevSpan.virtualEndSec = seg.virtualEndSec;
      prevSpan.durationSec = Number((prevSpan.virtualEndSec - prevSpan.virtualStartSec).toFixed(4));
    } else {
      coalescedSpans.push({
        spanIndex: coalescedSpans.length,
        sourceStartSec: seg.sourceStartSec,
        sourceEndSec: seg.sourceEndSec,
        virtualStartSec: seg.virtualStartSec,
        virtualEndSec: seg.virtualEndSec,
        durationSec: seg.durationSec,
        isDiscontinuousFromPrev: seg.isDiscontinuousFromPrev,
      });
    }
  }

  // Proyectar Secciones, Acordes, Letras y Grilla `beatTimes` al Tiempo Virtual
  const projectedSections = segments.map((seg) => ({
    id: seg.stepId,
    sourceSectionId: seg.sectionId,
    name: seg.name,
    section: seg.name,
    baseName: seg.baseName,
    time: seg.virtualStartSec,
    duration: seg.durationSec,
    cueEnabled: seg.cueEnabled,
    isRepeatedOccurrence: seg.isRepeatedOccurrence,
    occurrenceNumber: seg.occurrenceNumber,
    isDiscontinuousFromPrev: seg.isDiscontinuousFromPrev,
    bars: seg.bars,
    sourceStartSec: seg.sourceStartSec,
    sourceEndSec: seg.sourceEndSec,
  }));

  const rawChords = Array.isArray(pd?.chords)
    ? [...pd.chords].sort((a: any, b: any) => (Number(a?.time) || 0) - (Number(b?.time) || 0))
    : [];
  const projectedChords: any[] = [];
  for (const seg of segments) {
    const inSeg = rawChords.filter((c: any) => {
      const t = Number(c?.time);
      return Number.isFinite(t) && t >= seg.sourceStartSec - 0.05 && t < seg.sourceEndSec - 0.05;
    });

    const hasChordRightAtStart = inSeg.some(
      (c: any) => Math.abs((Number(c.time) || 0) - seg.sourceStartSec) <= 0.25
    );
    if (!hasChordRightAtStart && seg.isDiscontinuousFromPrev) {
      // Heredar el acorde armónico que estaba sonando al inicio de este bloque en la pista original
      let carryChord: any = null;
      for (let i = rawChords.length - 1; i >= 0; i--) {
        if ((Number(rawChords[i]?.time) || 0) < seg.sourceStartSec - 0.05) {
          carryChord = rawChords[i];
          break;
        }
      }
      if (carryChord?.chord) {
        projectedChords.push({
          ...carryChord,
          time: Number(seg.virtualStartSec.toFixed(4)),
        });
      }
    }

    for (const c of inSeg) {
      const t = Number(c.time) || 0;
      projectedChords.push({
        ...c,
        time: Number(Math.max(seg.virtualStartSec, t + seg.offsetDeltaSec).toFixed(4)),
      });
    }
  }
  projectedChords.sort((a, b) => a.time - b.time);

  const rawLyrics = Array.isArray(pd?.lyrics) ? pd.lyrics : [];
  const projectedLyrics: any[] = [];
  for (const seg of segments) {
    for (let lIdx = 0; lIdx < rawLyrics.length; lIdx++) {
      const l = rawLyrics[lIdx];
      if (!l || l.placed === false) continue;

      const hasStartMs = typeof l.startMs === 'number' && Number.isFinite(l.startMs);
      const rawStartSec = hasStartMs ? l.startMs / 1000 : Number(l.time);
      if (!Number.isFinite(rawStartSec)) continue;

      const srcMusSec = rawStartSec - lyricReferencePreRollSec;
      if (srcMusSec < seg.sourceStartSec - 0.14 || srcMusSec >= seg.sourceEndSec - 0.1) {
        continue;
      }

      const virtMusSec = Math.max(seg.virtualStartSec, srcMusSec + seg.offsetDeltaSec);
      const projStartSec = virtMusSec + lyricReferencePreRollSec;
      const maxAllowedEndSec = seg.virtualEndSec + lyricReferencePreRollSec + 0.18;

      const rawDurSec =
        typeof l.durationMs === 'number' && Number.isFinite(l.durationMs) && l.durationMs > 0
          ? l.durationMs / 1000
          : typeof l.duration === 'number' && Number.isFinite(l.duration) && l.duration > 0
          ? l.duration
          : 3.5;

      const clampedDurSec = Math.max(
        0.25,
        Math.min(rawDurSec, Math.max(0.25, maxAllowedEndSec - projStartSec))
      );

      projectedLyrics.push({
        ...l,
        id: `${typeof l.id === 'string' && l.id ? l.id : `lyr_${lIdx}`}__arr_${seg.stepIndex}`,
        startMs: Math.round(projStartSec * 1000),
        durationMs: Math.round(clampedDurSec * 1000),
        time: Number(projStartSec.toFixed(4)),
        duration: Number(clampedDurSec.toFixed(4)),
      });
    }
  }
  projectedLyrics.sort((a, b) => a.startMs - b.startMs);

  let projectedBeatTimes: number[] | undefined = pd?.beatTimes;
  if (Array.isArray(pd?.beatTimes) && pd.beatTimes.length > 0) {
    const rawBeats = pd.beatTimes
      .map((t: any) => Number(t))
      .filter((t: number) => Number.isFinite(t))
      .sort((a: number, b: number) => a - b);

    const outBeats: number[] = [];
    for (const seg of segments) {
      for (const b of rawBeats) {
        if (b >= seg.sourceStartSec - 0.03 && b < seg.sourceEndSec - 0.03) {
          const virtB = Number(Math.max(0, b + seg.offsetDeltaSec).toFixed(4));
          if (outBeats.length === 0 || virtB - outBeats[outBeats.length - 1] > 0.04) {
            outBeats.push(virtB);
          }
        }
      }
    }
    if (outBeats.length > 0) {
      projectedBeatTimes = outBeats;
    }
  }

  const virtualMusicDurationSec = Number(Math.max(beatDur, virtualCursor).toFixed(4));
  const signature = computeArrangementSignature(arrangement, pd.sections);

  const projectedPrompterData = {
    ...pd,
    firstBeatOffset: baseFirstBeat,
    sections: projectedSections,
    chords: projectedChords,
    lyrics: projectedLyrics,
    ...(projectedBeatTimes ? { beatTimes: projectedBeatTimes } : {}),
  };

  return {
    isActive: true,
    signature,
    sourceMusicDurationSec,
    virtualMusicDurationSec,
    crossfadeMs,
    sourceRegions,
    segments,
    coalescedSpans,
    projectedPrompterData,
  };
}

/**
 * Proyecta visualmente la envolvente de forma de onda (peaks[]) al orden del arreglo.
 */
export function projectWaveformPeaksToArrangement(
  sourcePeaks: number[] | undefined,
  compiled: CompiledArrangementResult
): number[] {
  if (!Array.isArray(sourcePeaks) || sourcePeaks.length === 0 || !compiled.isActive) {
    return sourcePeaks || [];
  }
  const srcDur = Math.max(0.1, compiled.sourceMusicDurationSec);
  const virtDur = Math.max(0.1, compiled.virtualMusicDurationSec);
  const bucketCount = sourcePeaks.length;
  const out = new Array<number>(bucketCount).fill(0.05);

  for (let i = 0; i < bucketCount; i++) {
    const virtTime = (i / bucketCount) * virtDur;
    const span = compiled.coalescedSpans.find(
      (sp) => virtTime >= sp.virtualStartSec && virtTime <= sp.virtualEndSec
    );
    if (!span) continue;
    const srcTime = span.sourceStartSec + (virtTime - span.virtualStartSec);
    const srcIdx = Math.max(
      0,
      Math.min(sourcePeaks.length - 1, Math.floor((srcTime / srcDur) * sourcePeaks.length))
    );
    out[i] = sourcePeaks[srcIdx];
  }
  return out;
}

/**
 * Ensamblador PCM No Destructivo en Memoria RAM (<15ms para canciones completas WAV/MP3).
 * Preserva el Pre-Roll inicial 1:1, fusiona segmentos contiguos con copia bit a bit y aplica
 * micro-crossfade pre-transitorio con correlación de fase en los saltos nuevos para cero clics.
 */
export function assembleArrangedAudioBuffer(
  audioCtx: BaseAudioContext,
  sourceBuffer: AudioBuffer,
  compiled: CompiledArrangementResult,
  options?: {
    preRollSec?: number;
    crossfadeMs?: number;
    tailPadSec?: number;
  }
): AudioBuffer {
  if (!compiled?.isActive || !compiled.coalescedSpans.length || !sourceBuffer) {
    return sourceBuffer;
  }

  const sr = sourceBuffer.sampleRate;
  const numCh = sourceBuffer.numberOfChannels;
  const preRollSec = Math.max(0, options?.preRollSec ?? 0);
  const preRollSamples = Math.min(sourceBuffer.length, Math.round(preRollSec * sr));

  const xfadeMs = Math.max(4, Math.min(40, options?.crossfadeMs ?? compiled.crossfadeMs ?? DEFAULT_CROSSFADE_MS));
  const xfadeSamplesBase = Math.round((xfadeMs / 1000) * sr);
  const tailPadSamples = Math.max(0, Math.round((options?.tailPadSec ?? 0.35) * sr));
  const virtualMusicSamples = Math.max(1, Math.round(compiled.virtualMusicDurationSec * sr));
  const totalOutSamples = preRollSamples + virtualMusicSamples + tailPadSamples;

  const outBuffer = audioCtx.createBuffer(numCh, totalOutSamples, sr);

  // Precalcular si cada costura tiene alta correlación de fase en canal 0 (crossfade lineal vs igual potencia)
  const useLinearPerSpan = new Map<number, boolean>();
  if (numCh > 0) {
    const ch0 = sourceBuffer.getChannelData(0);
    for (const span of compiled.coalescedSpans) {
      if (span.spanIndex === 0 || !span.isDiscontinuousFromPrev) continue;
      const srcStart = preRollSamples + Math.round(span.sourceStartSec * sr);
      const dstStart = preRollSamples + Math.round(span.virtualStartSec * sr);
      const n = Math.min(
        xfadeSamplesBase,
        dstStart - preRollSamples,
        Math.round(span.durationSec * sr)
      );
      if (n >= 16 && srcStart - n >= preRollSamples) {
        const prevSpan = compiled.coalescedSpans[span.spanIndex - 1];
        const prevSrcEnd = preRollSamples + Math.round(prevSpan.sourceEndSec * sr);
        if (prevSrcEnd - n >= preRollSamples && srcStart <= ch0.length) {
          let dot = 0;
          let eA = 0;
          let eB = 0;
          for (let k = 0; k < n; k++) {
            const a = ch0[prevSrcEnd - n + k] || 0;
            const b = ch0[srcStart - n + k] || 0;
            dot += a * b;
            eA += a * a;
            eB += b * b;
          }
          const denom = Math.sqrt(eA * eB);
          const corr = denom > 1e-7 ? dot / denom : 1;
          useLinearPerSpan.set(span.spanIndex, corr >= 0.25);
        }
      }
    }
  }

  for (let ch = 0; ch < numCh; ch++) {
    const srcCh = sourceBuffer.getChannelData(ch);
    const outCh = outBuffer.getChannelData(ch);

    // 1. Pre-Roll idéntico bit a bit
    if (preRollSamples > 0) {
      outCh.set(srcCh.subarray(0, preRollSamples), 0);
    }

    // 2. Copiar bloques musicales fusionados + aplicar micro-crossfade pre-transitorio en costuras
    for (const span of compiled.coalescedSpans) {
      const dstStart = preRollSamples + Math.round(span.virtualStartSec * sr);
      const srcStart = preRollSamples + Math.round(span.sourceStartSec * sr);
      const spanSamples = Math.max(0, Math.round(span.durationSec * sr));

      const availableSrc = Math.max(0, srcCh.length - srcStart);
      const availableDst = Math.max(0, outCh.length - dstStart);
      const copyLen = Math.min(spanSamples, availableSrc, availableDst);

      if (copyLen > 0) {
        outCh.set(srcCh.subarray(srcStart, srcStart + copyLen), dstStart);
      }

      if (span.spanIndex === 0 && dstStart > preRollSamples && copyLen > 32) {
        // Entrada limpia cuando step 0 empieza en `baseFirstBeat` tras silencio inicial
        const rampIn = Math.min(Math.round(0.004 * sr), copyLen);
        for (let k = 0; k < rampIn; k++) {
          outCh[dstStart + k] *= k / rampIn;
        }
      } else if (span.spanIndex > 0 && span.isDiscontinuousFromPrev && copyLen > 32) {
        const n = Math.min(
          xfadeSamplesBase,
          dstStart - preRollSamples,
          Math.floor(copyLen / 3)
        );
        if (n >= 16 && srcStart - n >= preRollSamples && srcStart <= srcCh.length) {
          const linear = useLinearPerSpan.get(span.spanIndex) ?? false;
          for (let k = 0; k < n; k++) {
            const u = k / n;
            const outSample = outCh[dstStart - n + k];
            const inSample = srcCh[srcStart - n + k];
            const mixed = linear
              ? (1 - u) * outSample + u * inSample
              : Math.cos(u * Math.PI * 0.5) * outSample + Math.sin(u * Math.PI * 0.5) * inSample;
            outCh[dstStart - n + k] = Math.max(-1, Math.min(1, mixed));
          }
        } else {
          // Si saltó al origen exacto `srcStart ≈ preRoll` sin muestra previa, micro-ramp de 4ms anti-clic
          const m = Math.min(Math.round(0.004 * sr), dstStart - preRollSamples, copyLen);
          if (m >= 8) {
            for (let k = 0; k < m; k++) {
              outCh[dstStart - m + k] *= 1 - k / m;
              outCh[dstStart + k] *= k / m;
            }
          }
        }
      }
    }

    // 3. Preservar cola suave al final del último bloque para evitar corte seco
    const lastSpan = compiled.coalescedSpans[compiled.coalescedSpans.length - 1];
    if (lastSpan && tailPadSamples > 0) {
      const lastDstEnd = preRollSamples + Math.round(lastSpan.virtualEndSec * sr);
      const lastSrcEnd = preRollSamples + Math.round(lastSpan.sourceEndSec * sr);
      const maxDstTail = Math.max(0, outCh.length - lastDstEnd);
      const maxSrcTail = Math.max(0, srcCh.length - lastSrcEnd);
      const tailLen = Math.min(tailPadSamples, maxDstTail, maxSrcTail);
      if (tailLen > 16) {
        for (let k = 0; k < tailLen; k++) {
          const fade = Math.cos((k / tailLen) * Math.PI * 0.5);
          outCh[lastDstEnd + k] = srcCh[lastSrcEnd + k] * fade;
        }
      }
    }
  }

  return outBuffer;
}

export interface MergeArrangementIntoPrompterParams {
  localPrompterData: any;
  remotePrompterData?: any | null;
  nextArrangement: SongArrangementConfig;
  sourceMusicDurationSec?: number;
  nowIso?: string;
}

/**
 * Fusiona de forma no destructiva un arreglo en vivo sobre `prompter_data`,
 * preservando acordes, letras, BPM, beatTimes y configuraciones existentes aun si
 * el servidor devuelve un documento parcial o nulo.
 */
export function mergeArrangementIntoPrompterData(params: MergeArrangementIntoPrompterParams): {
  mergedPrompterData: any;
  normalizedArrangement: SongArrangementConfig;
} {
  const nowIso = params.nowIso || new Date().toISOString();
  const localObj =
    params.localPrompterData && typeof params.localPrompterData === 'object'
      ? params.localPrompterData
      : {};
  const remoteObj =
    params.remotePrompterData && typeof params.remotePrompterData === 'object'
      ? params.remotePrompterData
      : {};

  const base: any = { ...localObj, ...remoteObj };
  const rawSections =
    Array.isArray(base.sections) && base.sections.length > 0
      ? base.sections
      : Array.isArray(localObj.sections)
      ? localObj.sections
      : [];
  const stabilizedSections = ensureSectionsHaveStableIds(rawSections);

  const candidateDur =
    params.sourceMusicDurationSec && params.sourceMusicDurationSec > 0
      ? params.sourceMusicDurationSec
      : params.nextArrangement.sourceMusicDurationSec &&
        params.nextArrangement.sourceMusicDurationSec > 0
      ? params.nextArrangement.sourceMusicDurationSec
      : resolveSourceMusicDurationSec({ ...base, sections: stabilizedSections });

  let normalizedSteps = Array.isArray(params.nextArrangement.steps)
    ? params.nextArrangement.steps
    : [];
  if (
    params.nextArrangement.enabled &&
    normalizedSteps.length === 0 &&
    stabilizedSections.length > 0
  ) {
    const regions = resolveSourceSectionRegions(
      { ...base, sections: stabilizedSections },
      candidateDur
    );
    normalizedSteps = createDefaultArrangementSteps(regions);
  }

  const normalizedArrangement: SongArrangementConfig = {
    ...params.nextArrangement,
    steps: normalizedSteps,
    sourceMusicDurationSec: Number(candidateDur.toFixed(4)),
    updatedAt: nowIso,
  };

  const mergedPrompterData = {
    ...base,
    sections: stabilizedSections,
    arrangement: normalizedArrangement,
    sectionsUpdatedAt: nowIso,
  };

  return { mergedPrompterData, normalizedArrangement };
}

export interface ReconcileIncomingPrompterParams {
  localPrompterData: any;
  incomingPrompterData: any;
  preserveUnsavedLocalArrangement: boolean;
}

/**
 * Reconcilia `prompter_data` entrante (por focus, Realtime o Sync) sin sobrescribir
 * un arreglo local sin guardar o más reciente que el remoto, mientras adopta
 * letras, acordes o fondos actualizados desde Studio.
 */
export function reconcileIncomingPrompterWithLocalArrangement(
  params: ReconcileIncomingPrompterParams
): any {
  const localObj =
    params.localPrompterData && typeof params.localPrompterData === 'object'
      ? params.localPrompterData
      : null;
  const incomingObj =
    params.incomingPrompterData && typeof params.incomingPrompterData === 'object'
      ? params.incomingPrompterData
      : null;

  if (!incomingObj) return localObj;
  if (!localObj?.arrangement) return incomingObj;

  const localUpdatedRaw =
    typeof localObj.arrangement.updatedAt === 'string' ? localObj.arrangement.updatedAt : '';
  const incomingUpdatedRaw =
    typeof incomingObj?.arrangement?.updatedAt === 'string'
      ? incomingObj.arrangement.updatedAt
      : '';
  const localTs = localUpdatedRaw ? Date.parse(localUpdatedRaw) : NaN;
  const incomingTs = incomingUpdatedRaw ? Date.parse(incomingUpdatedRaw) : NaN;
  const localIsNewer =
    Boolean(localUpdatedRaw) &&
    (!incomingUpdatedRaw ||
      (Number.isFinite(localTs) && Number.isFinite(incomingTs)
        ? localTs > incomingTs
        : localUpdatedRaw > incomingUpdatedRaw));

  if (params.preserveUnsavedLocalArrangement || localIsNewer) {
    const candidateSections =
      Array.isArray(incomingObj.sections) && incomingObj.sections.length > 0
        ? incomingObj.sections
        : Array.isArray(localObj.sections)
        ? localObj.sections
        : [];
    return {
      ...incomingObj,
      sections: ensureSectionsHaveStableIds(candidateSections),
      arrangement: localObj.arrangement,
      sectionsUpdatedAt: localObj.sectionsUpdatedAt || incomingObj.sectionsUpdatedAt,
    };
  }

  return incomingObj;
}

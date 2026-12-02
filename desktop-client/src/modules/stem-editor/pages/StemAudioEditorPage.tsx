import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  Headphones,
  Layers,
  Loader2,
  Lock,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Sliders,
  Sparkles,
  Square,
  Undo2,
  Volume2,
} from 'lucide-react';
import '../styles/stemEditor.css';
import WaveformPeaksWorker from '../../mastering-pro/sampler/workers/waveformPeaks.worker.ts?worker';
import type { WaveformPyramid } from '../../mastering-pro/sampler/workers/waveformPeaks.worker';
import {
  sanitizeDownloadBaseName,
  triggerFileDownload,
} from '../../mastering-pro/sampler/engine/SampleExport';
import {
  MIN_REMAINING_DURATION_SEC,
  computeFadeOutGain,
  detectTrailingSilenceCutSec,
  renderTailTrimmedAudioBuffer,
  snapCutSecToMusicalGrid,
} from '../engine/stemTailTrimmerEngine';
import {
  batchTrimAllSongStemsTail,
  encodeBufferForStemFormat,
  fetchSongsAndStemsForEditor,
  resolveStemOutputFormat,
  restoreOriginalStemInSupabase,
  saveTrimmedStemAsNewTrackInSupabase,
  updateExistingStemTailInSupabase,
} from '../services/stemEditorSupabaseService';
import { StemTailWaveformCanvas } from '../components/StemTailWaveformCanvas';
import type {
  FadeOutCurveType,
  SongWithStemsForEditor,
  StemOutputFormat,
  TailSnapResolution,
} from '../types/stemEditor.types';

interface EditorHistorySnapshot {
  cutEndSec: number;
  fadeOutMs: number;
  fadeOutCurve: FadeOutCurveType;
  zeroCrossingSnap: boolean;
}

const FADE_PRESETS_MS = [
  { label: '6 ms', ms: 6 },
  { label: '50 ms', ms: 50 },
  { label: '250 ms', ms: 250 },
  { label: '1 s', ms: 1000 },
  { label: '2.5 s', ms: 2500 },
  { label: '5 s', ms: 5000 },
] as const;

const OUTPUT_FORMAT_OPTIONS: Array<{ id: StemOutputFormat; label: string }> = [
  { id: 'auto', label: 'Original' },
  { id: 'wav', label: 'WAV 24' },
  { id: 'mp3', label: 'MP3 320' },
];

const NUDGE_STEPS = [
  { label: '-1 s', delta: -1 },
  { label: '-100 ms', delta: -0.1 },
  { label: '-10 ms', delta: -0.01 },
  { label: '+10 ms', delta: 0.01 },
  { label: '+100 ms', delta: 0.1 },
  { label: '+1 s', delta: 1 },
] as const;

function formatTimeDetailed(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const ms = Math.round((rem - whole) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function splitTimeParts(sec: number): { main: string; ms: string } {
  const formatted = formatTimeDetailed(sec);
  const [main, ms] = formatted.split('.');
  return { main: main || '00:00', ms: ms || '000' };
}

interface AppleSpringSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}

const AppleSpringSwitch: React.FC<AppleSpringSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  label,
}) => {
  const prefersReducedMotion = useReducedMotion();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2.5 text-[13px] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed bg-transparent border-0 p-0"
    >
      <span
        className="relative inline-flex items-center w-9 h-5 rounded-full p-0.5 transition-colors duration-200"
        style={{
          backgroundColor: checked ? 'rgba(100, 210, 255, 0.25)' : 'var(--se-well-active)',
          border: checked ? '1px solid var(--se-ice-border)' : '1px solid var(--se-hairline-strong)',
        }}
      >
        <motion.span
          className="w-3.5 h-3.5 rounded-full block"
          animate={{ x: checked ? 16 : 0 }}
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : { type: 'spring', stiffness: 520, damping: 32, mass: 0.7 }
          }
          style={{
            backgroundColor: checked ? 'var(--se-ice)' : 'var(--se-ink-secondary)',
          }}
        />
      </span>
      <span style={{ color: checked ? 'var(--se-white)' : 'var(--se-ink-secondary)' }}>
        {label}
      </span>
    </button>
  );
};

export const StemAudioEditorPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const prefersReducedMotion = useReducedMotion();

  const senderIdRef = useRef<string>(`stem_editor_${Math.random().toString(36).slice(2, 10)}`);

  const [songs, setSongs] = useState<SongWithStemsForEditor[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState<boolean>(true);
  const [selectedSongId, setSelectedSongId] = useState<string>('');
  const [selectedStemId, setSelectedStemId] = useState<string>('');

  // Decoded Audio State
  const [sourceBuffer, setSourceBuffer] = useState<AudioBuffer | null>(null);
  const [waveformPyramid, setWaveformPyramid] = useState<WaveformPyramid | null>(null);
  const [loadingAudio, setLoadingAudio] = useState<boolean>(false);
  const [audioLoadError, setAudioLoadError] = useState<string | null>(null);

  // Reference Companion Track (Master or Drums) for musical ending check
  const [listenWithMaster, setListenWithMaster] = useState<boolean>(false);
  const [masterGuideVolumePct, setMasterGuideVolumePct] = useState<number>(45);
  const [masterGuideBuffer, setMasterGuideBuffer] = useState<AudioBuffer | null>(null);
  const [masterGuideStemName, setMasterGuideStemName] = useState<string>('');
  const [loadingMasterGuide, setLoadingMasterGuide] = useState<boolean>(false);

  // Tail Trim Parameters
  const [cutEndSec, setCutEndSec] = useState<number>(0);
  const [fadeOutMs, setFadeOutMs] = useState<number>(6);
  const [fadeOutCurve, setFadeOutCurve] = useState<FadeOutCurveType>('sine');
  const [zeroCrossingSnap, setZeroCrossingSnap] = useState<boolean>(true);
  const [snapResolution, setSnapResolution] = useState<TailSnapResolution>('off');
  const [outputFormat, setOutputFormat] = useState<StemOutputFormat>('auto');

  // Undo / Redo Stacks (up to 25 steps)
  const [pastHistory, setPastHistory] = useState<EditorHistorySnapshot[]>([]);
  const [futureHistory, setFutureHistory] = useState<EditorHistorySnapshot[]>([]);

  // Transport Playback State
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playheadSec, setPlayheadSec] = useState<number>(0);

  // Save / Batch / Export State
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveProgressPct, setSaveProgressPct] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [saveSuccessInfo, setSaveSuccessInfo] = useState<{
    message: string;
    stemName: string;
    newDurationSec: number;
  } | null>(null);

  // Modals
  const [showBatchModal, setShowBatchModal] = useState<boolean>(false);
  const [trimPrompterGridBeyondCut, setTrimPrompterGridBeyondCut] = useState<boolean>(true);
  const [showNewTrackModal, setShowNewTrackModal] = useState<boolean>(false);
  const [newTrackNameDraft, setNewTrackNameDraft] = useState<string>('');

  // Web Audio & Worker Refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const peaksWorkerRef = useRef<Worker | null>(null);
  const peaksJobIdRef = useRef<number>(0);
  const stemSourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const stemGainNodeRef = useRef<GainNode | null>(null);
  const guideSourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const guideGainNodeRef = useRef<GainNode | null>(null);
  const playStartCtxRef = useRef<number>(0);
  const playOffsetSecRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const isPlayingRef = useRef<boolean>(false);
  isPlayingRef.current = isPlaying;

  const cutEndSecRef = useRef<number>(cutEndSec);
  cutEndSecRef.current = cutEndSec;
  const playheadSecRef = useRef<number>(playheadSec);
  playheadSecRef.current = playheadSec;

  const ensureAudioContext = useCallback((): AudioContext => {
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = new AC({ latencyHint: 'interactive' });
    }
    if (audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume();
    }
    return audioCtxRef.current;
  }, []);

  const stopPlayback = useCallback((resetToZero = false) => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    try {
      stemSourceNodeRef.current?.stop();
      stemSourceNodeRef.current?.disconnect();
    } catch {
      // ignore
    }
    try {
      guideSourceNodeRef.current?.stop();
      guideSourceNodeRef.current?.disconnect();
    } catch {
      // ignore
    }
    stemSourceNodeRef.current = null;
    guideSourceNodeRef.current = null;
    stemGainNodeRef.current = null;
    guideGainNodeRef.current = null;
    isPlayingRef.current = false;
    setIsPlaying(false);
    if (resetToZero) {
      playOffsetSecRef.current = 0;
      setPlayheadSec(0);
    } else if (audioCtxRef.current) {
      setPlayheadSec((prev) => Math.max(0, Math.min(cutEndSecRef.current, prev)));
    }
  }, []);

  // Cleanup AudioContext & Worker on unmount
  useEffect(() => {
    try {
      const w = new WaveformPeaksWorker();
      w.onmessage = (
        ev: MessageEvent<{ id: number; success: boolean; pyramid?: WaveformPyramid }>
      ) => {
        if (ev.data?.success && ev.data.pyramid && ev.data.id === peaksJobIdRef.current) {
          setWaveformPyramid(ev.data.pyramid);
        }
      };
      peaksWorkerRef.current = w;
    } catch {
      peaksWorkerRef.current = null;
    }

    return () => {
      stopPlayback(true);
      try {
        peaksWorkerRef.current?.terminate();
      } catch {
        // ignore
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
    };
  }, [stopPlayback]);

  // Fetch Catalog from Supabase
  const loadCatalog = useCallback(
    async (preferredSongId?: string, preferredStemId?: string) => {
      setLoadingCatalog(true);
      try {
        const list = await fetchSongsAndStemsForEditor();
        setSongs(list);

        if (list.length === 0) return;

        const paramSongId =
          preferredSongId ||
          searchParams.get('songId') ||
          sessionStorage.getItem('tandu_active_song_id') ||
          '';
        const chosenSong =
          list.find((s) => s.id === paramSongId) ||
          list.find((s) => s.stems.length > 0) ||
          list[0];

        setSelectedSongId(chosenSong.id);
        sessionStorage.setItem('tandu_active_song_id', chosenSong.id);

        const paramStemId = preferredStemId || searchParams.get('stemId') || '';
        const chosenStem =
          chosenSong.stems.find((st) => st.id === paramStemId) ||
          chosenSong.stems.find((st) => !st.isMaster) ||
          chosenSong.stems[0];
        setSelectedStemId(chosenStem?.id || '');
      } catch (err) {
        setAudioLoadError(
          err instanceof Error ? err.message : 'Error cargando catálogo de canciones.'
        );
      } finally {
        setLoadingCatalog(false);
      }
    },
    [searchParams]
  );

  useEffect(() => {
    void loadCatalog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedSong = useMemo(
    () => songs.find((s) => s.id === selectedSongId) ?? null,
    [songs, selectedSongId]
  );

  const selectedStem = useMemo(
    () => selectedSong?.stems.find((st) => st.id === selectedStemId) ?? null,
    [selectedSong, selectedStemId]
  );

  // Sync URL query params quietly when selection changes
  useEffect(() => {
    if (!selectedSongId) return;
    sessionStorage.setItem('tandu_active_song_id', selectedSongId);
    const next = new URLSearchParams();
    next.set('songId', selectedSongId);
    if (selectedStemId) next.set('stemId', selectedStemId);
    setSearchParams(next, { replace: true });
  }, [selectedSongId, selectedStemId, setSearchParams]);

  // Decode Selected Stem AudioBuffer & Build Waveform Peaks Pyramid
  useEffect(() => {
    stopPlayback(true);
    setSourceBuffer(null);
    setWaveformPyramid(null);
    setAudioLoadError(null);
    setPastHistory([]);
    setFutureHistory([]);
    setSaveSuccessInfo(null);

    if (!selectedStem?.fileUrl) return;

    let cancelled = false;
    setLoadingAudio(true);

    void (async () => {
      try {
        const res = await fetch(selectedStem.fileUrl);
        if (!res.ok) {
          throw new Error(`No se pudo descargar "${selectedStem.name}" (HTTP ${res.status}).`);
        }
        const raw = await res.arrayBuffer();
        if (cancelled) return;

        const ctx = ensureAudioContext();
        const decoded = await ctx.decodeAudioData(raw.slice(0));
        if (cancelled) return;

        setSourceBuffer(decoded);
        setCutEndSec(decoded.duration);
        setFadeOutMs(6);
        setFadeOutCurve('sine');
        setPlayheadSec(0);
        playOffsetSecRef.current = 0;

        if (peaksWorkerRef.current) {
          const jobId = ++peaksJobIdRef.current;
          const leftClone = new Float32Array(decoded.getChannelData(0));
          const rightClone =
            decoded.numberOfChannels > 1
              ? new Float32Array(decoded.getChannelData(1))
              : new Float32Array(leftClone);
          peaksWorkerRef.current.postMessage(
            {
              id: jobId,
              left: leftClone,
              right: rightClone,
              sampleRate: decoded.sampleRate,
            },
            [leftClone.buffer, rightClone.buffer]
          );
        }
      } catch (err) {
        if (!cancelled) {
          setAudioLoadError(
            err instanceof Error ? err.message : 'Error decodificando el audio del stem.'
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingAudio(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedStem?.id, selectedStem?.fileUrl, ensureAudioContext, stopPlayback]);

  // Decode Song Companion Reference Track (Master or Drums) when toggled on
  useEffect(() => {
    setMasterGuideBuffer(null);
    setMasterGuideStemName('');
    if (!listenWithMaster || !selectedSong) return;

    const companion =
      selectedSong.stems.find((s) => s.id !== selectedStemId && s.isMaster) ||
      selectedSong.stems.find(
        (s) => s.id !== selectedStemId && /drum|bater/i.test(s.name)
      ) ||
      selectedSong.stems.find((s) => s.id !== selectedStemId);

    if (!companion) return;

    let cancelled = false;
    setLoadingMasterGuide(true);
    setMasterGuideStemName(companion.name);

    void (async () => {
      try {
        const res = await fetch(companion.fileUrl);
        if (!res.ok) return;
        const arr = await res.arrayBuffer();
        const ctx = ensureAudioContext();
        const decoded = await ctx.decodeAudioData(arr.slice(0));
        if (!cancelled) {
          setMasterGuideBuffer(decoded);
        }
      } catch {
        // non-blocking guide error
      } finally {
        if (!cancelled) {
          setLoadingMasterGuide(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [listenWithMaster, selectedSong, selectedStemId, ensureAudioContext]);

  // Live guide volume update during playback
  useEffect(() => {
    if (guideGainNodeRef.current && audioCtxRef.current) {
      const vol = listenWithMaster ? Math.max(0, Math.min(1, masterGuideVolumePct / 100)) : 0;
      guideGainNodeRef.current.gain.setTargetAtTime(vol, audioCtxRef.current.currentTime, 0.02);
    }
  }, [listenWithMaster, masterGuideVolumePct]);

  // Snapshot Helper for Undo/Redo
  const pushSnapshot = useCallback(
    (next: EditorHistorySnapshot) => {
      setPastHistory((prev) => [
        ...prev.slice(-24),
        { cutEndSec, fadeOutMs, fadeOutCurve, zeroCrossingSnap },
      ]);
      setFutureHistory([]);
      setCutEndSec(next.cutEndSec);
      setFadeOutMs(next.fadeOutMs);
      setFadeOutCurve(next.fadeOutCurve);
      setZeroCrossingSnap(next.zeroCrossingSnap);
    },
    [cutEndSec, fadeOutMs, fadeOutCurve, zeroCrossingSnap]
  );

  const handleUndo = useCallback(() => {
    if (pastHistory.length === 0) return;
    const prevSnap = pastHistory[pastHistory.length - 1];
    setFutureHistory((f) => [
      ...f,
      { cutEndSec, fadeOutMs, fadeOutCurve, zeroCrossingSnap },
    ]);
    setPastHistory((p) => p.slice(0, -1));
    setCutEndSec(prevSnap.cutEndSec);
    setFadeOutMs(prevSnap.fadeOutMs);
    setFadeOutCurve(prevSnap.fadeOutCurve);
    setZeroCrossingSnap(prevSnap.zeroCrossingSnap);
  }, [pastHistory, cutEndSec, fadeOutMs, fadeOutCurve, zeroCrossingSnap]);

  const handleRedo = useCallback(() => {
    if (futureHistory.length === 0) return;
    const nextSnap = futureHistory[futureHistory.length - 1];
    setPastHistory((p) => [
      ...p,
      { cutEndSec, fadeOutMs, fadeOutCurve, zeroCrossingSnap },
    ]);
    setFutureHistory((f) => f.slice(0, -1));
    setCutEndSec(nextSnap.cutEndSec);
    setFadeOutMs(nextSnap.fadeOutMs);
    setFadeOutCurve(nextSnap.fadeOutCurve);
    setZeroCrossingSnap(nextSnap.zeroCrossingSnap);
  }, [futureHistory, cutEndSec, fadeOutMs, fadeOutCurve, zeroCrossingSnap]);

  const resolveSnappedCut = useCallback(
    (rawSec: number): number => {
      const dur = sourceBuffer?.duration ?? 0;
      if (dur <= 0) return 0;
      return snapCutSecToMusicalGrid({
        rawSec,
        durationSec: dur,
        resolution: snapResolution,
        bpm: selectedSong?.bpm,
        firstBeatOffset: selectedSong?.firstBeatOffset,
        beatTimes: selectedSong?.beatTimes,
        downbeats: selectedSong?.downbeats,
      });
    },
    [sourceBuffer?.duration, snapResolution, selectedSong]
  );

  const handlePreviewCutSec = useCallback(
    (rawSec: number) => {
      const snapped = resolveSnappedCut(rawSec);
      setCutEndSec(snapped);
    },
    [resolveSnappedCut]
  );

  const dragStartCutRef = useRef<number | null>(null);
  const handleCommitCutSec = useCallback(
    (rawSec: number) => {
      const snapped = resolveSnappedCut(rawSec);
      const prevCut = dragStartCutRef.current ?? cutEndSec;
      dragStartCutRef.current = null;
      if (Math.abs(snapped - prevCut) > 0.0005) {
        setPastHistory((prev) => [
          ...prev.slice(-24),
          { cutEndSec: prevCut, fadeOutMs, fadeOutCurve, zeroCrossingSnap },
        ]);
        setFutureHistory([]);
      }
      setCutEndSec(snapped);
      if (playheadSecRef.current > snapped) {
        setPlayheadSec(Math.max(0, snapped - 1));
        playOffsetSecRef.current = Math.max(0, snapped - 1);
      }
    },
    [resolveSnappedCut, cutEndSec, fadeOutMs, fadeOutCurve, zeroCrossingSnap]
  );

  const nudgeCutSec = useCallback(
    (deltaSec: number) => {
      if (!sourceBuffer) return;
      const target = Math.max(
        MIN_REMAINING_DURATION_SEC,
        Math.min(sourceBuffer.duration, cutEndSec + deltaSec)
      );
      pushSnapshot({
        cutEndSec: target,
        fadeOutMs,
        fadeOutCurve,
        zeroCrossingSnap,
      });
    },
    [sourceBuffer, cutEndSec, fadeOutMs, fadeOutCurve, zeroCrossingSnap, pushSnapshot]
  );

  const handleAutoDetectSilence = useCallback(() => {
    if (!sourceBuffer) return;
    const { suggestedCutSec, detectedSilenceTailSec } = detectTrailingSilenceCutSec({
      left: sourceBuffer.getChannelData(0),
      right: sourceBuffer.numberOfChannels > 1 ? sourceBuffer.getChannelData(1) : null,
      sampleRate: sourceBuffer.sampleRate,
      thresholdDb: -58,
      releasePaddingMs: 250,
    });
    const finalCut = resolveSnappedCut(suggestedCutSec);
    pushSnapshot({
      cutEndSec: finalCut,
      fadeOutMs: Math.max(fadeOutMs, 25),
      fadeOutCurve,
      zeroCrossingSnap,
    });
    setStatusMessage(
      detectedSilenceTailSec > 0.05
        ? `Silencio final detectado: se recortarán ${detectedSilenceTailSec.toFixed(2)} s de cola vacía.`
        : 'No se encontró una cola larga de silencio al final; ajusta la cuchilla manualmente.'
    );
  }, [sourceBuffer, resolveSnappedCut, pushSnapshot, fadeOutMs, fadeOutCurve, zeroCrossingSnap]);

  // Real-time Zero-Latency Web Audio Playback through [offset .. cutEndSec] with exact Fade-Out
  const startPlaybackFrom = useCallback(
    (requestedOffsetSec: number) => {
      if (!sourceBuffer) return;
      stopPlayback(false);

      const ctx = ensureAudioContext();
      const targetCut = Math.max(MIN_REMAINING_DURATION_SEC, Math.min(sourceBuffer.duration, cutEndSec));
      const offset =
        requestedOffsetSec >= targetCut - 0.04
          ? 0
          : Math.max(0, requestedOffsetSec);
      const remainingPlaySec = Math.max(0.02, targetCut - offset);

      const src = ctx.createBufferSource();
      src.buffer = sourceBuffer;
      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(1.0, ctx.currentTime);

      const fadeSec = Math.max(0.004, Math.min(remainingPlaySec, fadeOutMs / 1000));
      const fadeStartSecAbs = targetCut - fadeSec;
      const now = ctx.currentTime;

      if (offset >= fadeStartSecAbs) {
        const startProg = (offset - fadeStartSecAbs) / Math.max(0.001, fadeSec);
        gainNode.gain.setValueAtTime(computeFadeOutGain(startProg, fadeOutCurve), now);
      }

      const curveSteps = 24;
      const curveArr = new Float32Array(curveSteps);
      const curveStartRel = Math.max(0, fadeStartSecAbs - offset);
      const curveDur = Math.max(0.005, remainingPlaySec - curveStartRel);
      for (let i = 0; i < curveSteps; i++) {
        const p = i / (curveSteps - 1);
        const absTime = offset + curveStartRel + p * curveDur;
        const pFade = (absTime - fadeStartSecAbs) / Math.max(0.001, fadeSec);
        curveArr[i] = computeFadeOutGain(pFade, fadeOutCurve);
      }
      gainNode.gain.setValueCurveAtTime(curveArr, now + curveStartRel, curveDur);

      src.connect(gainNode);
      gainNode.connect(ctx.destination);

      stemSourceNodeRef.current = src;
      stemGainNodeRef.current = gainNode;

      if (listenWithMaster && masterGuideBuffer && offset < masterGuideBuffer.duration - 0.02) {
        const gSrc = ctx.createBufferSource();
        gSrc.buffer = masterGuideBuffer;
        const gGain = ctx.createGain();
        gGain.gain.setValueAtTime(Math.max(0, Math.min(1, masterGuideVolumePct / 100)), now);
        gSrc.connect(gGain);
        gGain.connect(ctx.destination);
        guideSourceNodeRef.current = gSrc;
        guideGainNodeRef.current = gGain;
        gSrc.start(now, offset, Math.min(remainingPlaySec, masterGuideBuffer.duration - offset));
      }

      playStartCtxRef.current = now - offset;
      playOffsetSecRef.current = offset;
      isPlayingRef.current = true;
      setIsPlaying(true);
      setPlayheadSec(offset);

      src.start(now, offset, remainingPlaySec);

      const tick = () => {
        if (!isPlayingRef.current || !audioCtxRef.current) return;
        const elapsed = audioCtxRef.current.currentTime - playStartCtxRef.current;
        if (elapsed >= targetCut - 0.008) {
          stopPlayback(false);
          playOffsetSecRef.current = Math.max(0, targetCut - 5);
          setPlayheadSec(targetCut);
          return;
        }
        setPlayheadSec(elapsed);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [
      sourceBuffer,
      cutEndSec,
      fadeOutMs,
      fadeOutCurve,
      listenWithMaster,
      masterGuideBuffer,
      masterGuideVolumePct,
      ensureAudioContext,
      stopPlayback,
    ]
  );

  const handleTogglePlay = useCallback(() => {
    if (!sourceBuffer) return;
    if (isPlayingRef.current) {
      if (audioCtxRef.current) {
        playOffsetSecRef.current = Math.max(
          0,
          Math.min(cutEndSecRef.current, audioCtxRef.current.currentTime - playStartCtxRef.current)
        );
      }
      stopPlayback(false);
    } else {
      startPlaybackFrom(playheadSecRef.current);
    }
  }, [sourceBuffer, stopPlayback, startPlaybackFrom]);

  const handlePreviewEnding5s = useCallback(() => {
    if (!sourceBuffer) return;
    const previewStart = Math.max(0, cutEndSec - 5);
    startPlaybackFrom(previewStart);
  }, [sourceBuffer, cutEndSec, startPlaybackFrom]);

  const handleSeek = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, Math.min(cutEndSec, sec));
      playOffsetSecRef.current = clamped;
      setPlayheadSec(clamped);
      if (isPlayingRef.current) {
        startPlaybackFrom(clamped);
      }
    },
    [cutEndSec, startPlaybackFrom]
  );

  // Keyboard shortcuts (guarded when typing inside inputs/selects)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        e.preventDefault();
        handleRedo();
      } else if (e.key === '[') {
        e.preventDefault();
        nudgeCutSec(-0.01);
      } else if (e.key === ']') {
        e.preventDefault();
        nudgeCutSec(0.01);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleTogglePlay, handleUndo, handleRedo, nudgeCutSec]);

  const hasPendingTrimChanges = useMemo(() => {
    if (!sourceBuffer) return false;
    return sourceBuffer.duration - cutEndSec > 0.01 || fadeOutMs > 12;
  }, [sourceBuffer, cutEndSec, fadeOutMs]);

  const buildRenderedBuffer = useCallback((): AudioBuffer => {
    if (!sourceBuffer) throw new Error('No hay audio cargado para procesar.');
    const ctx = ensureAudioContext();
    const { buffer } = renderTailTrimmedAudioBuffer(ctx, sourceBuffer, {
      cutEndSec,
      fadeOutMs,
      fadeOutCurve,
      zeroCrossingSnap,
    });
    return buffer;
  }, [sourceBuffer, ensureAudioContext, cutEndSec, fadeOutMs, fadeOutCurve, zeroCrossingSnap]);

  const handleUpdateExistingStem = async () => {
    if (!selectedSong || !selectedStem || !sourceBuffer || isSaving) return;
    stopPlayback(false);
    setIsSaving(true);
    setSaveProgressPct(5);
    setSaveSuccessInfo(null);
    setStatusMessage('Preparando recorte sin pérdida de tempo...');

    try {
      const trimmedBuf = buildRenderedBuffer();
      const updated = await updateExistingStemTailInSupabase({
        song: selectedSong,
        stem: selectedStem,
        trimmedBuffer: trimmedBuf,
        outputFormat,
        fadeOutMs,
        fadeOutCurve,
        senderId: senderIdRef.current,
        onStatus: (msg, pct) => {
          setStatusMessage(msg);
          setSaveProgressPct(pct);
        },
      });

      setSongs((prev) =>
        prev.map((song) =>
          song.id !== selectedSong.id
            ? song
            : {
                ...song,
                stems: song.stems.map((st) => (st.id === updated.id ? updated : st)),
              }
        )
      );
      setSaveSuccessInfo({
        message: `Pista "${updated.name}" actualizada en "${selectedSong.title}".`,
        stemName: updated.name,
        newDurationSec: trimmedBuf.duration,
      });
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? `Error al actualizar pista: ${err.message}` : 'Error guardando en Supabase.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAsNewTrack = async () => {
    if (!selectedSong || !selectedStem || !sourceBuffer || isSaving) return;
    stopPlayback(false);
    setIsSaving(true);
    setSaveProgressPct(5);
    setSaveSuccessInfo(null);

    try {
      const trimmedBuf = buildRenderedBuffer();
      const created = await saveTrimmedStemAsNewTrackInSupabase({
        song: selectedSong,
        sourceStem: selectedStem,
        trimmedBuffer: trimmedBuf,
        newTrackName: newTrackNameDraft || `${selectedStem.name} (Recortada)`,
        outputFormat,
        fadeOutMs,
        fadeOutCurve,
        senderId: senderIdRef.current,
        onStatus: (msg, pct) => {
          setStatusMessage(msg);
          setSaveProgressPct(pct);
        },
      });

      setSongs((prev) =>
        prev.map((song) =>
          song.id !== selectedSong.id
            ? song
            : { ...song, stems: [...song.stems, created] }
        )
      );
      setSelectedStemId(created.id);
      setShowNewTrackModal(false);
      setSaveSuccessInfo({
        message: `Nueva pista "${created.name}" agregada a "${selectedSong.title}".`,
        stemName: created.name,
        newDurationSec: trimmedBuf.duration,
      });
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? `Error creando nueva pista: ${err.message}` : 'Error en Supabase.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleRestoreOriginal = async () => {
    if (!selectedSong || !selectedStem || isSaving) return;
    stopPlayback(false);
    setIsSaving(true);
    setSaveProgressPct(40);
    setStatusMessage('Restaurando audio original previo de la pista...');

    try {
      const restored = await restoreOriginalStemInSupabase({
        stem: selectedStem,
        senderId: senderIdRef.current,
      });
      setSongs((prev) =>
        prev.map((song) =>
          song.id !== selectedSong.id
            ? song
            : {
                ...song,
                stems: song.stems.map((st) => (st.id === restored.id ? restored : st)),
              }
        )
      );
      setSaveProgressPct(100);
      setStatusMessage(`Pista "${restored.name}" restaurada a su versión original.`);
      setSaveSuccessInfo(null);
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : 'No se pudo restaurar la pista original.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDownloadLocal = async () => {
    if (!selectedStem || !sourceBuffer || isSaving) return;
    setIsSaving(true);
    setStatusMessage('Generando copia de audio local...');
    try {
      const trimmedBuf = buildRenderedBuffer();
      const fmt = resolveStemOutputFormat(outputFormat, selectedStem);
      const encoded = await encodeBufferForStemFormat(trimmedBuf, fmt);
      const safeName = sanitizeDownloadBaseName(selectedStem.name, 'stem');
      triggerFileDownload(encoded.blob, `${safeName}_recortada.${encoded.extension}`);
      setStatusMessage(`Descargado "${safeName}_recortada.${encoded.extension}".`);
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : 'No se pudo exportar la copia local.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmBatchTrim = async () => {
    if (!selectedSong || isSaving) return;
    stopPlayback(false);
    setShowBatchModal(false);
    setIsSaving(true);
    setSaveProgressPct(0);
    setSaveSuccessInfo(null);

    try {
      const result = await batchTrimAllSongStemsTail({
        song: selectedSong,
        trimOptions: {
          cutEndSec,
          fadeOutMs,
          fadeOutCurve,
          zeroCrossingSnap,
        },
        trimPrompterGridBeyondCut,
        senderId: senderIdRef.current,
        onProgress: (cur, total, name) => {
          setStatusMessage(`Recortando lote (${cur}/${total}): ${name}...`);
          setSaveProgressPct(Math.round((cur / Math.max(1, total)) * 95));
        },
      });

      await loadCatalog(selectedSong.id, selectedStemId);
      setSaveProgressPct(100);
      setSaveSuccessInfo({
        message: `Lote completado en "${selectedSong.title}": ${result.updatedCount} pistas recortadas (${result.skippedCount} ya eran más cortas).`,
        stemName: `${result.updatedCount} pistas`,
        newDurationSec: cutEndSec,
      });
      setStatusMessage(null);
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? `Error en recorte por lote: ${err.message}` : 'Error en lote.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const originalDur = sourceBuffer?.duration ?? 0;
  const removedTailSec = Math.max(0, originalDur - cutEndSec);
  const canRestoreOriginal = Boolean(
    selectedStem?.originalBackupUrl || selectedStem?.previousFileUrl
  );

  const affectedBatchStemsCount = useMemo(() => {
    if (!selectedSong) return 0;
    return selectedSong.stems.filter(
      (s) => !s.durationSeconds || s.durationSeconds > cutEndSec + 0.02
    ).length;
  }, [selectedSong, cutEndSec]);

  const playheadParts = splitTimeParts(playheadSec);
  const springTransition = prefersReducedMotion
    ? { duration: 0 }
    : { type: 'spring' as const, stiffness: 460, damping: 34, mass: 0.75 };

  return (
    <div className="se-studio min-h-full flex flex-col justify-between select-none">
      {/* Top Unified Console Container */}
      <div className="flex flex-col flex-1">
        {/* Band 1: Header Bar */}
        <header className="se-hairline-b px-6 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--se-well)',
                border: '1px solid var(--se-red-border)',
                color: 'var(--se-red)',
              }}
            >
              <Scissors size={18} />
            </div>
            <div className="flex flex-col">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-[20px] font-semibold tracking-[-0.025em] text-[var(--se-white)]">
                  Recorte final de pista
                </h1>
                <span
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11.5px] font-medium"
                  style={{
                    backgroundColor: 'var(--se-ice-soft)',
                    border: '1px solid var(--se-ice-border)',
                    color: 'var(--se-ice)',
                  }}
                >
                  <Lock size={11} />
                  <span>Tempo e inicio 0:00 intactos</span>
                </span>
              </div>
              <p className="text-[13px] text-[var(--se-ink-secondary)] mt-0.5">
                Ajusta el cierre de cualquier stem sin desplazar la mezcla ni modificar el BPM y actualiza la canción al instante.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => void loadCatalog(selectedSongId, selectedStemId)}
              disabled={loadingCatalog || isSaving}
              className="se-btn se-btn-ghost px-3.5 h-9 text-xs"
            >
              <RefreshCw size={13} className={loadingCatalog ? 'animate-spin' : ''} />
              <span>Actualizar lista</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/editor')}
              className="se-btn se-btn-ice px-3.5 h-9 text-xs"
            >
              <Music size={13} />
              <span>Abrir en Prompter</span>
            </button>
          </div>
        </header>

        {/* Band 2: Flush Source Selector Strip */}
        <section className="se-hairline-b px-6 py-3.5 bg-[var(--se-stage)] grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          <div className="lg:col-span-5 flex flex-col gap-1.5">
            <label
              htmlFor="se-song-select"
              className="text-[12.5px] font-medium text-[var(--se-ink-secondary)]"
            >
              Canción del proyecto
            </label>
            <select
              id="se-song-select"
              value={selectedSongId}
              onChange={(e) => {
                const nextSong = songs.find((s) => s.id === e.target.value);
                setSelectedSongId(e.target.value);
                const firstStem =
                  nextSong?.stems.find((st) => !st.isMaster) || nextSong?.stems[0];
                setSelectedStemId(firstStem?.id || '');
              }}
              disabled={loadingCatalog || isSaving}
              className="se-select w-full"
            >
              {songs.length === 0 && <option value="">Cargando canciones...</option>}
              {songs.map((song) => (
                <option key={song.id} value={song.id}>
                  {song.title} ({song.stems.length} pistas)
                  {song.bpm ? ` — ${song.bpm} BPM` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-5 flex flex-col gap-1.5">
            <label
              htmlFor="se-stem-select"
              className="text-[12.5px] font-medium text-[var(--se-ink-secondary)]"
            >
              Pista de audio a recortar
            </label>
            <select
              id="se-stem-select"
              value={selectedStemId}
              onChange={(e) => setSelectedStemId(e.target.value)}
              disabled={!selectedSong || selectedSong.stems.length === 0 || isSaving}
              className="se-select w-full"
            >
              {!selectedSong || selectedSong.stems.length === 0 ? (
                <option value="">Esta canción no tiene pistas de audio</option>
              ) : (
                selectedSong.stems.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.isMaster ? '[Master] ' : ''}
                    {st.name}
                    {st.durationSeconds ? ` (${formatTimeDetailed(st.durationSeconds)})` : ''}
                    {st.rawMetadata?.tail_trimmed ? ' [Recortada]' : ''}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="lg:col-span-2 flex flex-wrap lg:justify-end items-center gap-2 pb-0.5">
            {selectedSong?.bpm ? (
              <span
                className="se-tnum px-2.5 py-1.5 rounded-lg text-xs font-semibold"
                style={{
                  backgroundColor: 'var(--se-ice-soft)',
                  border: '1px solid var(--se-ice-border)',
                  color: 'var(--se-ice)',
                }}
              >
                {selectedSong.bpm} BPM
              </span>
            ) : null}
            {selectedSong?.musicalKey ? (
              <span
                className="se-tnum px-2.5 py-1.5 rounded-lg text-xs font-semibold"
                style={{
                  backgroundColor: 'var(--se-well)',
                  border: '1px solid var(--se-hairline-strong)',
                  color: 'var(--se-white)',
                }}
              >
                {selectedSong.musicalKey}
              </span>
            ) : null}
            {selectedStem ? (
              <span
                className="se-tnum px-2.5 py-1.5 rounded-lg text-xs font-medium uppercase"
                style={{
                  backgroundColor: 'var(--se-well)',
                  border: '1px solid var(--se-hairline)',
                  color: 'var(--se-ink-secondary)',
                }}
              >
                {resolveStemOutputFormat('auto', selectedStem)}
              </span>
            ) : null}
          </div>
        </section>

        {/* Band 3: Cinema LCD Transport + Waveform Hero */}
        <section className="flex flex-col flex-1">
          {/* Transport & 3-Cell Cinema LCD Readout */}
          <div className="se-hairline-b px-6 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleTogglePlay}
                disabled={!sourceBuffer || loadingAudio}
                className="se-btn se-btn-white px-4 h-9 text-xs"
                title="Reproducir o pausar (Espacio)"
              >
                {isPlaying ? (
                  <Pause size={14} fill="currentColor" />
                ) : (
                  <Play size={14} fill="currentColor" />
                )}
                <span>{isPlaying ? 'Pausar' : 'Escuchar'}</span>
              </button>

              <button
                type="button"
                onClick={() => stopPlayback(true)}
                disabled={!sourceBuffer}
                className="se-btn se-btn-ghost w-9 h-9 p-0"
                title="Detener y volver a 0:00"
                aria-label="Detener reproducción"
              >
                <Square size={13} fill="currentColor" />
              </button>

              <button
                type="button"
                onClick={handlePreviewEnding5s}
                disabled={!sourceBuffer || loadingAudio}
                className="se-btn se-btn-ice px-3.5 h-9 text-xs"
                title="Escuchar los últimos 5 segundos previos al corte final"
              >
                <Headphones size={14} />
                <span>Probar cierre (-5 s)</span>
              </button>

              <div className="hidden sm:block w-[1px] h-6 bg-[var(--se-hairline)] mx-1" />

              <div className="flex items-center gap-3">
                <AppleSpringSwitch
                  checked={listenWithMaster}
                  onChange={setListenWithMaster}
                  disabled={!selectedSong || selectedSong.stems.length < 2}
                  label={
                    masterGuideStemName
                      ? `Guía ${masterGuideStemName}`
                      : 'Guía Master'
                  }
                />
                {loadingMasterGuide && (
                  <Loader2 size={13} className="animate-spin text-[var(--se-ice)]" />
                )}
                <AnimatePresence initial={false}>
                  {listenWithMaster && (
                    <motion.div
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -6 }}
                      transition={springTransition}
                      className="flex items-center gap-2 text-xs text-[var(--se-ink-secondary)]"
                    >
                      <Volume2 size={13} className="text-[var(--se-ice)]" />
                      <input
                        type="range"
                        min={10}
                        max={100}
                        value={masterGuideVolumePct}
                        onChange={(e) => setMasterGuideVolumePct(Number(e.target.value))}
                        className="se-slider w-20"
                        aria-label="Volumen de pista guía"
                      />
                      <span className="se-tnum text-[11.5px] w-9 text-right text-[var(--se-white)]">
                        {masterGuideVolumePct}%
                      </span>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>

            {/* 3-Cell LCD Readout separated by crisp hairlines */}
            <div className="flex items-center divide-x divide-[var(--se-hairline)]">
              <div className="pr-5">
                <div className="text-[11.5px] text-[var(--se-ink-secondary)]">Reproducción</div>
                <div className="se-tnum text-[22px] font-semibold leading-tight text-[var(--se-white)] mt-0.5">
                  {playheadParts.main}
                  <span className="text-[15px] text-[var(--se-ice)]">.{playheadParts.ms}</span>
                </div>
              </div>

              <div className="px-5">
                <div className="text-[11.5px] text-[var(--se-ink-secondary)]">Punto final</div>
                <div className="flex items-baseline gap-2 mt-0.5">
                  <span className="se-tnum text-[22px] font-semibold leading-tight text-[var(--se-white)]">
                    {formatTimeDetailed(cutEndSec)}
                  </span>
                  <span className="se-tnum text-[11.5px] text-[var(--se-ink-muted)]">
                    / {formatTimeDetailed(originalDur)}
                  </span>
                </div>
              </div>

              <div className="pl-5">
                <div className="text-[11.5px] text-[var(--se-ink-secondary)]">Recorte</div>
                <div
                  className="se-tnum text-[22px] font-semibold leading-tight mt-0.5"
                  style={{
                    color:
                      removedTailSec > 0.01 ? 'var(--se-red)' : 'var(--se-ink-muted)',
                  }}
                >
                  -{removedTailSec.toFixed(2)} s
                </div>
              </div>
            </div>
          </div>

          {/* Inline Audio Decode Status / Error Strip */}
          <AnimatePresence>
            {loadingAudio && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springTransition}
                className="se-hairline-b px-6 py-2.5 flex items-center gap-2.5 text-[13px]"
                style={{
                  backgroundColor: 'var(--se-ice-soft)',
                  color: 'var(--se-ice)',
                }}
              >
                <Loader2 size={15} className="animate-spin shrink-0" />
                <span>Descargando y decodificando forma de onda de "{selectedStem?.name}"...</span>
              </motion.div>
            )}
            {audioLoadError && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={springTransition}
                className="se-hairline-b px-6 py-2.5 flex items-center gap-2.5 text-[13px]"
                style={{
                  backgroundColor: 'var(--se-red-soft)',
                  color: 'var(--se-red)',
                }}
              >
                <AlertTriangle size={15} className="shrink-0" />
                <span>{audioLoadError}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Waveform Stage */}
          <div className="px-6 py-5 bg-[var(--se-bg)] flex-1 flex flex-col justify-center">
            <StemTailWaveformCanvas
              buffer={sourceBuffer}
              pyramid={waveformPyramid}
              cutEndSec={cutEndSec}
              fadeOutMs={fadeOutMs}
              fadeOutCurve={fadeOutCurve}
              playheadSec={playheadSec}
              isPlaying={isPlaying}
              bpm={selectedSong?.bpm}
              firstBeatOffset={selectedSong?.firstBeatOffset}
              beatTimes={selectedSong?.beatTimes}
              downbeats={selectedSong?.downbeats}
              sections={selectedSong?.sections}
              chords={selectedSong?.chords}
              onPreviewCutEndSec={(sec) => {
                if (dragStartCutRef.current === null) {
                  dragStartCutRef.current = cutEndSec;
                }
                handlePreviewCutSec(sec);
              }}
              onCommitCutEndSec={handleCommitCutSec}
              onSeekSec={handleSeek}
            />
          </div>
        </section>
      </div>

      {/* Band 4: 3-Column Precision Inspector & Commit Console */}
      <footer className="bg-[var(--se-stage)]">
        <div className="se-hairline-t grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-[var(--se-hairline)]">
          {/* Column 1: Posición y cuantización */}
          <div className="xl:col-span-4 p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-medium text-[var(--se-white)]">
                Posición de corte
              </span>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={pastHistory.length === 0}
                  className="se-btn se-btn-ghost w-8 h-8 p-0 rounded-lg"
                  title="Deshacer (Ctrl+Z)"
                  aria-label="Deshacer"
                >
                  <Undo2 size={14} />
                </button>
                <button
                  type="button"
                  onClick={handleRedo}
                  disabled={futureHistory.length === 0}
                  className="se-btn se-btn-ghost w-8 h-8 p-0 rounded-lg"
                  title="Rehacer (Ctrl+Y)"
                  aria-label="Rehacer"
                >
                  <Redo2 size={14} />
                </button>
                <button
                  type="button"
                  disabled={!sourceBuffer || Math.abs(originalDur - cutEndSec) < 0.005}
                  onClick={() =>
                    sourceBuffer &&
                    pushSnapshot({
                      cutEndSec: sourceBuffer.duration,
                      fadeOutMs,
                      fadeOutCurve,
                      zeroCrossingSnap,
                    })
                  }
                  className="se-btn se-btn-ghost px-2.5 h-8 text-xs rounded-lg"
                >
                  Restablecer
                </button>
              </div>
            </div>

            {/* Unified Tactile Step Bar */}
            <div className="grid grid-cols-6 rounded-xl overflow-hidden border border-[var(--se-hairline)] divide-x divide-[var(--se-hairline)] bg-[var(--se-well)]">
              {NUDGE_STEPS.map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  disabled={!sourceBuffer}
                  onClick={() => nudgeCutSec(btn.delta)}
                  className="se-tnum py-2 text-[11.5px] font-medium text-[var(--se-ink)] hover:bg-[var(--se-well-hover)] hover:text-[var(--se-white)] active:bg-[var(--se-well-active)] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed border-0 bg-transparent"
                >
                  {btn.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={handleAutoDetectSilence}
                disabled={!sourceBuffer}
                className="se-btn se-btn-ice px-3 h-8 text-xs"
                title="Detectar automáticamente la cola de silencio al final de la pista"
              >
                <Sparkles size={13} />
                <span>Detectar silencio final</span>
              </button>

              <select
                value={snapResolution}
                onChange={(e) => setSnapResolution(e.target.value as TailSnapResolution)}
                disabled={!selectedSong?.bpm}
                className="se-select se-select-compact"
                aria-label="Cuantización de imán musical"
              >
                <option value="off">Imán: Libre (ms)</option>
                <option value="bar">Imán: Compás</option>
                <option value="1/4">Imán: Negra 1/4</option>
                <option value="1/8">Imán: Corchea 1/8</option>
                <option value="1/16">Imán: Semicorchea 1/16</option>
                <option value="1/32">Imán: Fusa 1/32</option>
              </select>
            </div>

            <div className="pt-1">
              <AppleSpringSwitch
                checked={zeroCrossingSnap}
                onChange={setZeroCrossingSnap}
                label="Cruce por cero anti-clic (±4 ms)"
              />
            </div>
          </div>

          {/* Column 2: Fundido de salida */}
          <div className="xl:col-span-4 p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sliders size={14} className="text-[var(--se-ice)]" />
                <span className="text-[14px] font-medium text-[var(--se-white)]">
                  Fundido de salida
                </span>
              </div>
              <span className="se-tnum text-[13px] font-semibold text-[var(--se-ice)]">
                {fadeOutMs >= 1000 ? `${(fadeOutMs / 1000).toFixed(2)} s` : `${fadeOutMs} ms`}
              </span>
            </div>

            <div className="se-segmented w-full justify-between" role="group" aria-label="Duración preestablecida de fundido">
              {FADE_PRESETS_MS.map((fp) => {
                const isActive = fadeOutMs === fp.ms;
                return (
                  <button
                    key={fp.ms}
                    type="button"
                    disabled={!sourceBuffer}
                    data-active={isActive}
                    onClick={() =>
                      pushSnapshot({
                        cutEndSec,
                        fadeOutMs: fp.ms,
                        fadeOutCurve,
                        zeroCrossingSnap,
                      })
                    }
                    className="se-segmented-btn se-tnum flex-1 py-1.5 text-[11.5px]"
                  >
                    {isActive && (
                      <motion.span
                        layoutId="se-fade-seg"
                        className="se-segmented-pill"
                        transition={springTransition}
                      />
                    )}
                    <span className="relative z-10">{fp.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-3 pt-1">
              <input
                type="range"
                min={0}
                max={5000}
                step={2}
                value={fadeOutMs}
                disabled={!sourceBuffer}
                onChange={(e) => setFadeOutMs(Number(e.target.value))}
                className="se-slider flex-1"
                aria-label="Duración de fundido de salida en milisegundos"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-[12.5px] text-[var(--se-ink-secondary)]">Curva</span>
              <select
                value={fadeOutCurve}
                disabled={!sourceBuffer}
                onChange={(e) => setFadeOutCurve(e.target.value as FadeOutCurveType)}
                className="se-select se-select-compact flex-1 max-w-[220px]"
                aria-label="Curva de fundido de salida"
              >
                <option value="sine">Senoidal suave</option>
                <option value="logarithmic">Caída natural (Reverb)</option>
                <option value="linear">Lineal</option>
              </select>
            </div>
          </div>

          {/* Column 3: Formato y guardado en la canción */}
          <div className="xl:col-span-4 p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-medium text-[var(--se-white)]">
                Formato y guardado
              </span>

              <div className="se-segmented" role="group" aria-label="Formato de archivo de salida">
                {OUTPUT_FORMAT_OPTIONS.map((opt) => {
                  const isActive = outputFormat === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isSaving}
                      data-active={isActive}
                      onClick={() => setOutputFormat(opt.id)}
                      className="se-segmented-btn px-2.5 py-1 text-[11.5px]"
                    >
                      {isActive && (
                        <motion.span
                          layoutId="se-fmt-seg"
                          className="se-segmented-pill"
                          transition={springTransition}
                        />
                      )}
                      <span className="relative z-10">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={handleUpdateExistingStem}
              disabled={!sourceBuffer || !selectedStem || isSaving || !hasPendingTrimChanges}
              className="se-btn se-btn-red w-full h-10 text-[13.5px]"
              title={
                hasPendingTrimChanges
                  ? 'Subir audio recortado a Supabase y actualizar esta pista en la canción'
                  : 'Mueve la cuchilla roja hacia la izquierda para recortar el final antes de guardar'
              }
            >
              {isSaving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              <span>Actualizar pista en la canción</span>
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadLocal}
                disabled={!sourceBuffer || isSaving}
                className="se-btn se-btn-ghost flex-1 px-3 h-8.5 text-xs"
              >
                <Download size={13} />
                <span>Descargar</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!selectedStem) return;
                  setNewTrackNameDraft(`${selectedStem.name} (Recortada)`);
                  setShowNewTrackModal(true);
                }}
                disabled={!sourceBuffer || !selectedStem || isSaving}
                className="se-btn se-btn-ghost flex-1 px-3 h-8.5 text-xs"
              >
                <Plus size={13} />
                <span>Nueva pista</span>
              </button>

              <button
                type="button"
                onClick={() => setShowBatchModal(true)}
                disabled={!sourceBuffer || !selectedSong || selectedSong.stems.length < 2 || isSaving}
                className="se-btn se-btn-ice flex-1 px-3 h-8.5 text-xs"
                title="Aplicar este mismo punto final a todas las pistas de la canción"
              >
                <Layers size={13} />
                <span>Aplicar a todas</span>
              </button>

              {canRestoreOriginal && (
                <button
                  type="button"
                  onClick={handleRestoreOriginal}
                  disabled={isSaving}
                  className="se-btn se-btn-danger-outline w-full px-3 h-8 text-xs mt-0.5"
                  title="Volver a apuntar esta pista a su audio original previo al recorte"
                >
                  <RotateCcw size={13} />
                  <span>Restaurar pista original</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Animated Upload / Progress & Post-Save Song Assembly Drawer */}
        <AnimatePresence>
          {(isSaving || statusMessage) && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={springTransition}
              className="se-hairline-t px-6 py-3 bg-[#06080C] flex flex-col gap-2"
            >
              <div className="flex items-center justify-between text-[12.5px] text-[var(--se-ink)]">
                <span>{statusMessage || 'Procesando...'}</span>
                {isSaving && (
                  <span className="se-tnum text-[var(--se-ice)] font-semibold">
                    {saveProgressPct}%
                  </span>
                )}
              </div>
              {isSaving && (
                <div className="se-progress-track">
                  <div
                    className="se-progress-fill"
                    style={{
                      transform: `scaleX(${Math.max(0.03, Math.min(1, saveProgressPct / 100))})`,
                    }}
                  />
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {saveSuccessInfo && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={springTransition}
              className="se-hairline-t px-6 py-4 flex flex-wrap items-center justify-between gap-4"
              style={{
                backgroundColor: '#050910',
                borderTopColor: 'var(--se-ice-border)',
              }}
            >
              <div className="flex items-start gap-3">
                <CheckCircle2 size={18} className="text-[var(--se-ice)] shrink-0 mt-0.5" />
                <div>
                  <div className="text-[14px] font-medium text-[var(--se-white)]">
                    {saveSuccessInfo.message}
                  </div>
                  <div className="text-[12.5px] text-[var(--se-ink-secondary)] mt-0.5">
                    Nueva duración{' '}
                    <span className="se-tnum text-[var(--se-ice)]">
                      {formatTimeDetailed(saveSuccessInfo.newDurationSec)}
                    </span>{' '}
                    con tempo intacto.{' '}
                    {selectedSong?.hasExportedLiveMix
                      ? 'Esta canción ya tiene un Mix En Vivo exportado: puedes re-exportarlo en Studio Prompter.'
                      : 'Lista para mezclar y armar en Studio Prompter.'}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => navigate('/studio')}
                  className="se-btn se-btn-ghost px-3.5 h-9 text-xs"
                >
                  Ver en Stem Studio
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/editor')}
                  className="se-btn se-btn-white px-4 h-9 text-xs"
                >
                  <span>Armar canción en Prompter</span>
                  <ArrowRight size={14} />
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </footer>

      {/* Modal: Save as New Track */}
      <AnimatePresence>
        {showNewTrackModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.16 }}
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={springTransition}
              className="w-full max-w-md rounded-2xl bg-[#0B0D12] border border-[var(--se-hairline-strong)] p-6 shadow-2xl flex flex-col gap-4"
            >
              <h3 className="text-[17px] font-semibold text-[var(--se-white)]">
                Guardar como nueva pista
              </h3>
              <p className="text-[13px] text-[var(--se-ink-secondary)] leading-relaxed">
                Se conservará intacta la pista original y se agregará esta copia recortada dentro de{' '}
                <span className="text-[var(--se-white)] font-medium">{selectedSong?.title}</span>.
              </p>
              <input
                type="text"
                value={newTrackNameDraft}
                onChange={(e) => setNewTrackNameDraft(e.target.value)}
                placeholder="Nombre de la nueva pista"
                className="w-full rounded-xl bg-[var(--se-well)] border border-[var(--se-hairline-strong)] px-3.5 py-2.5 text-sm text-[var(--se-white)] focus:outline-none"
              />
              <div className="flex justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowNewTrackModal(false)}
                  className="se-btn se-btn-ghost px-4 h-9 text-xs"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleSaveAsNewTrack}
                  className="se-btn se-btn-white px-4 h-9 text-xs"
                >
                  Guardar pista
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Batch Trim All Stems of Song */}
      <AnimatePresence>
        {showBatchModal && selectedSong && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.16 }}
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={springTransition}
              className="w-full max-w-lg rounded-2xl bg-[#0B0D12] border border-[var(--se-hairline-strong)] p-6 shadow-2xl flex flex-col gap-4"
            >
              <div className="flex items-center gap-2.5">
                <Layers size={18} className="text-[var(--se-ice)]" />
                <h3 className="text-[17px] font-semibold text-[var(--se-white)]">
                  Recortar final de toda la canción ({formatTimeDetailed(cutEndSec)})
                </h3>
              </div>
              <p className="text-[13px] text-[var(--se-ink-secondary)] leading-relaxed">
                Esta acción recortará exactamente en{' '}
                <span className="se-tnum font-semibold text-[var(--se-white)]">
                  {formatTimeDetailed(cutEndSec)}
                </span>{' '}
                las {affectedBatchStemsCount} pistas que superan esta duración en{' '}
                <span className="text-[var(--se-white)] font-medium">"{selectedSong.title}"</span>,
                manteniendo <span className="se-tnum text-[var(--se-ice)]">0:00</span> y el BPM
                intactos y guardando respaldo original de cada una.
              </p>

              <div className="rounded-xl bg-[var(--se-well)] border border-[var(--se-hairline)] p-3.5">
                <AppleSpringSwitch
                  checked={trimPrompterGridBeyondCut}
                  onChange={setTrimPrompterGridBeyondCut}
                  label={`Ajustar también compases, acordes y secciones en Prompter hasta ${formatTimeDetailed(cutEndSec)}`}
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowBatchModal(false)}
                  className="se-btn se-btn-ghost px-4 h-9 text-xs"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleConfirmBatchTrim}
                  className="se-btn se-btn-red px-4 h-9 text-xs"
                >
                  Recortar {affectedBatchStemsCount} pistas en lote
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default StemAudioEditorPage;

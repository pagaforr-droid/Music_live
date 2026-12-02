import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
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
  { label: '6 ms Anti-Clic', ms: 6 },
  { label: '50 ms', ms: 50 },
  { label: '250 ms', ms: 250 },
  { label: '1 s', ms: 1000 },
  { label: '2.5 s', ms: 2500 },
  { label: '5 s', ms: 5000 },
];

function formatTimeDetailed(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const ms = Math.round((rem - whole) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export const StemAudioEditorPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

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
      // Preserve visual pause position safely inside [0, cutEndSec]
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

        // Compute multi-res peaks in background worker (cloning arrays so AudioBuffer stays intact!)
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
        ? `✨ Silencio final detectado: se recortarán ${detectedSilenceTailSec.toFixed(2)}s de cola vacía.`
        : '✨ No se encontró una cola larga de silencio al final; puedes ajustar el marcador manualmente.'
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

      // Schedule exact Fade-Out envelope into the GainNode so the user hears the cut live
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

      // Companion Guide Track (Master / Drums) in sample-accurate sync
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
        message: `Pista "${updated.name}" actualizada correctamente en la canción "${selectedSong.title}".`,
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
        message: `Nueva pista "${created.name}" agregada a la canción "${selectedSong.title}".`,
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
      setStatusMessage(`↺ Pista "${restored.name}" restaurada a su versión original.`);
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
      setStatusMessage(`⬇ Descargado "${safeName}_recortada.${encoded.extension}".`);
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

  return (
    <div className="min-h-full bg-[#090A0F] text-zinc-100 p-4 md:p-6 flex flex-col gap-4 select-none">
      {/* Studio Page Header */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#10121B] p-4 flex flex-wrap items-center justify-between gap-4 shadow-lg">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-rose-500/25 to-sky-500/15 border border-rose-500/35 flex items-center justify-center text-rose-400 shrink-0">
            <Scissors size={21} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg md:text-xl font-bold tracking-tight text-white">
                Editor de Stems · Recorte Final
              </h1>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                <Lock size={10} />
                Tempo 100% Intacto
              </span>
            </div>
            <p className="text-xs text-zinc-400 mt-0.5">
              Elige cualquier canción y pista, recorta la cola final sin mover el inicio (`0:00`) ni alterar el BPM y actualiza la pista para armar tus canciones.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadCatalog(selectedSongId, selectedStemId)}
            disabled={loadingCatalog || isSaving}
            className="px-3 py-2 rounded-xl bg-[#171A26] hover:bg-[#1E2232] border border-white/[0.08] text-xs font-medium text-zinc-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <RefreshCw size={13} className={loadingCatalog ? 'animate-spin' : ''} />
            <span>Actualizar Lista</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/editor')}
            className="px-3.5 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-xs font-semibold text-sky-200 flex items-center gap-1.5 cursor-pointer"
          >
            <Music size={13} />
            <span>Armar Canción (Prompter)</span>
          </button>
        </div>
      </div>

      {/* Song & Stem Selector Row */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#10121B] p-4 grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-end">
        <div className="lg:col-span-5 flex flex-col gap-1.5">
          <label className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            1. Canción / Proyecto
          </label>
          <select
            value={selectedSongId}
            onChange={(e) => {
              const nextSong = songs.find((s) => s.id === e.target.value);
              setSelectedSongId(e.target.value);
              const firstStem =
                nextSong?.stems.find((st) => !st.isMaster) || nextSong?.stems[0];
              setSelectedStemId(firstStem?.id || '');
            }}
            disabled={loadingCatalog || isSaving}
            className="w-full rounded-xl bg-[#161925] border border-white/[0.1] px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-rose-500/60"
          >
            {songs.length === 0 && <option value="">Cargando canciones...</option>}
            {songs.map((song) => (
              <option key={song.id} value={song.id}>
                {song.title} ({song.stems.length} pistas)
                {song.bpm ? ` · ${song.bpm} BPM` : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="lg:col-span-5 flex flex-col gap-1.5">
          <label className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            2. Archivo / Pista (Stem) a Recortar
          </label>
          <select
            value={selectedStemId}
            onChange={(e) => setSelectedStemId(e.target.value)}
            disabled={!selectedSong || selectedSong.stems.length === 0 || isSaving}
            className="w-full rounded-xl bg-[#161925] border border-white/[0.1] px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-rose-500/60"
          >
            {!selectedSong || selectedSong.stems.length === 0 ? (
              <option value="">Esta canción no tiene pistas de audio</option>
            ) : (
              selectedSong.stems.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.isMaster ? '★ ' : ''}
                  {st.name}
                  {st.durationSeconds ? ` (${formatTimeDetailed(st.durationSeconds)})` : ''}
                  {st.rawMetadata?.tail_trimmed ? ' · Recortada' : ''}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="lg:col-span-2 flex flex-wrap lg:justify-end gap-1.5 pb-1">
          {selectedSong?.bpm ? (
            <span className="px-2.5 py-1.5 rounded-xl bg-[#171A26] border border-white/[0.08] text-xs font-mono text-sky-300 font-bold">
              {selectedSong.bpm} BPM
            </span>
          ) : null}
          {selectedSong?.musicalKey ? (
            <span className="px-2.5 py-1.5 rounded-xl bg-[#171A26] border border-white/[0.08] text-xs font-mono text-amber-300 font-bold">
              {selectedSong.musicalKey}
            </span>
          ) : null}
          {selectedStem ? (
            <span className="px-2.5 py-1.5 rounded-xl bg-[#171A26] border border-white/[0.08] text-xs font-mono text-zinc-300 uppercase">
              {resolveStemOutputFormat('auto', selectedStem)}
            </span>
          ) : null}
        </div>
      </div>

      {/* Audio Loading / Error Alert */}
      {loadingAudio && (
        <div className="rounded-2xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 flex items-center gap-3 text-sm text-sky-200">
          <Loader2 size={16} className="animate-spin shrink-0" />
          <span>Descargando y decodificando forma de onda de "{selectedStem?.name}"...</span>
        </div>
      )}
      {audioLoadError && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 flex items-center gap-3 text-sm text-rose-200">
          <AlertTriangle size={16} className="shrink-0" />
          <span>{audioLoadError}</span>
        </div>
      )}

      {/* Waveform Tail Editor Canvas */}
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

      {/* Transport + Precision Controls Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Transport & Time Readout */}
        <div className="xl:col-span-5 rounded-2xl border border-white/[0.08] bg-[#10121B] p-4 flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleTogglePlay}
                disabled={!sourceBuffer || loadingAudio}
                className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
                title="Reproducir / Pausar (Espacio)"
              >
                {isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
                <span>{isPlaying ? 'Pausar' : 'Escuchar'}</span>
              </button>
              <button
                type="button"
                onClick={() => stopPlayback(true)}
                disabled={!sourceBuffer}
                className="p-2 rounded-xl bg-[#171A26] hover:bg-[#1E2232] border border-white/[0.08] text-zinc-300 cursor-pointer disabled:opacity-40"
                title="Detener y volver a 0:00"
              >
                <Square size={14} fill="currentColor" />
              </button>
              <button
                type="button"
                onClick={handlePreviewEnding5s}
                disabled={!sourceBuffer || loadingAudio}
                className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                title="Escuchar los últimos 5 segundos antes del corte final"
              >
                <Headphones size={13} />
                <span>Probar Final (-5s)</span>
              </button>
            </div>

            <div className="font-mono text-xs text-zinc-300 tabular-nums">
              {formatTimeDetailed(playheadSec)} /{' '}
              <span className="text-sky-300 font-bold">{formatTimeDetailed(cutEndSec)}</span>
            </div>
          </div>

          {/* Companion Guide Track (Master/Drums) Toggle */}
          <div className="rounded-xl border border-white/[0.06] bg-[#141723] p-2.5 flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={listenWithMaster}
                onChange={(e) => setListenWithMaster(e.target.checked)}
                disabled={!selectedSong || selectedSong.stems.length < 2}
                className="accent-sky-400 w-3.5 h-3.5 cursor-pointer"
              />
              <span className="font-medium">
                Escuchar junto con {masterGuideStemName || 'Master / Batería'}
              </span>
              {loadingMasterGuide && <Loader2 size={12} className="animate-spin text-sky-400" />}
            </label>
            {listenWithMaster && (
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                <Volume2 size={13} />
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={masterGuideVolumePct}
                  onChange={(e) => setMasterGuideVolumePct(Number(e.target.value))}
                  className="w-20 accent-sky-400 cursor-pointer"
                />
                <span className="font-mono text-[11px] w-8 text-right">{masterGuideVolumePct}%</span>
              </div>
            )}
          </div>

          {/* Original vs Trimmed Readout */}
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl bg-[#141723] border border-white/[0.06] p-2">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Original</div>
              <div className="font-mono text-xs font-bold text-zinc-300 mt-0.5 tabular-nums">
                {formatTimeDetailed(originalDur)}
              </div>
            </div>
            <div className="rounded-xl bg-[#141723] border border-sky-500/25 p-2">
              <div className="text-[10px] uppercase tracking-wider text-sky-400">Nuevo Final</div>
              <div className="font-mono text-xs font-bold text-white mt-0.5 tabular-nums">
                {formatTimeDetailed(cutEndSec)}
              </div>
            </div>
            <div className="rounded-xl bg-[#141723] border border-rose-500/25 p-2">
              <div className="text-[10px] uppercase tracking-wider text-rose-400">Recortado</div>
              <div className="font-mono text-xs font-bold text-rose-300 mt-0.5 tabular-nums">
                -{removedTailSec.toFixed(2)}s
              </div>
            </div>
          </div>
        </div>

        {/* Fine Cut Controls & Snap & Fade-Out */}
        <div className="xl:col-span-7 rounded-2xl border border-white/[0.08] bg-[#10121B] p-4 flex flex-col gap-3.5">
          {/* Nudge + Auto-Silence + Undo/Redo */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 mr-1">
                Ajustar Final:
              </span>
              {[
                { label: '-1s', delta: -1 },
                { label: '-100ms', delta: -0.1 },
                { label: '-10ms', delta: -0.01 },
                { label: '+10ms', delta: 0.01 },
                { label: '+100ms', delta: 0.1 },
                { label: '+1s', delta: 1 },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  disabled={!sourceBuffer}
                  onClick={() => nudgeCutSec(btn.delta)}
                  className="px-2 py-1 rounded-lg bg-[#161925] hover:bg-[#1E2232] border border-white/[0.08] text-[11px] font-mono text-zinc-200 cursor-pointer disabled:opacity-40"
                >
                  {btn.label}
                </button>
              ))}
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
                className="px-2.5 py-1 rounded-lg bg-[#161925] hover:bg-[#1E2232] border border-white/[0.08] text-[11px] text-zinc-300 cursor-pointer disabled:opacity-40"
              >
                Restablecer 100%
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleAutoDetectSilence}
                disabled={!sourceBuffer}
                className="px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                title="Detectar automáticamente el silencio vacío al final de la pista"
              >
                <Sparkles size={13} />
                <span>Auto-Silencio</span>
              </button>
              <button
                type="button"
                onClick={handleUndo}
                disabled={pastHistory.length === 0}
                className="p-1.5 rounded-lg bg-[#161925] hover:bg-[#1E2232] border border-white/[0.08] text-zinc-300 cursor-pointer disabled:opacity-35"
                title="Deshacer (Ctrl+Z)"
              >
                <Undo2 size={14} />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={futureHistory.length === 0}
                className="p-1.5 rounded-lg bg-[#161925] hover:bg-[#1E2232] border border-white/[0.08] text-zinc-300 cursor-pointer disabled:opacity-35"
                title="Rehacer (Ctrl+Y)"
              >
                <Redo2 size={14} />
              </button>
            </div>
          </div>

          {/* Snap & Zero Crossing */}
          <div className="flex flex-wrap items-center gap-3 border-t border-white/[0.06] pt-3">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Imán Musical:
              </span>
              <select
                value={snapResolution}
                onChange={(e) => setSnapResolution(e.target.value as TailSnapResolution)}
                disabled={!selectedSong?.bpm}
                className="rounded-lg bg-[#161925] border border-white/[0.08] px-2.5 py-1 text-xs text-zinc-200 disabled:opacity-45"
              >
                <option value="off">Libre (ms exactos)</option>
                <option value="bar">Compás (Bar)</option>
                <option value="1/4">Negra (1/4)</option>
                <option value="1/8">Corchea (1/8)</option>
                <option value="1/16">Semicorchea (1/16)</option>
                <option value="1/32">Fusa (1/32)</option>
              </select>
            </div>

            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={zeroCrossingSnap}
                onChange={(e) => setZeroCrossingSnap(e.target.checked)}
                className="accent-emerald-400 w-3.5 h-3.5 cursor-pointer"
              />
              <span>Cruce por Cero anti-clic (±4 ms)</span>
            </label>
          </div>

          {/* Fade-Out Controls */}
          <div className="flex flex-col gap-2 border-t border-white/[0.06] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sliders size={13} className="text-cyan-400" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Fade-Out de Cierre:
                </span>
                <span className="font-mono text-xs font-bold text-cyan-300">
                  {fadeOutMs >= 1000 ? `${(fadeOutMs / 1000).toFixed(2)} s` : `${fadeOutMs} ms`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {FADE_PRESETS_MS.map((fp) => (
                  <button
                    key={fp.ms}
                    type="button"
                    disabled={!sourceBuffer}
                    onClick={() =>
                      pushSnapshot({
                        cutEndSec,
                        fadeOutMs: fp.ms,
                        fadeOutCurve,
                        zeroCrossingSnap,
                      })
                    }
                    className={`px-2 py-0.5 rounded-md text-[10.5px] font-mono border cursor-pointer disabled:opacity-40 ${
                      fadeOutMs === fp.ms
                        ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200 font-bold'
                        : 'bg-[#161925] border-white/[0.08] text-zinc-400 hover:text-white'
                    }`}
                  >
                    {fp.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <input
                type="range"
                min={0}
                max={5000}
                step={2}
                value={fadeOutMs}
                disabled={!sourceBuffer}
                onChange={(e) => setFadeOutMs(Number(e.target.value))}
                className="flex-1 min-w-[160px] accent-cyan-400 cursor-pointer"
              />
              <select
                value={fadeOutCurve}
                disabled={!sourceBuffer}
                onChange={(e) => setFadeOutCurve(e.target.value as FadeOutCurveType)}
                className="rounded-lg bg-[#161925] border border-white/[0.08] px-2.5 py-1 text-xs text-zinc-200"
              >
                <option value="sine">Curva Senoidal (Suave)</option>
                <option value="logarithmic">Caída Natural (Reverb)</option>
                <option value="linear">Curva Lineal</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Save / Update Track in Song Bar */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#10121B] p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              Formato al Guardar:
            </span>
            <select
              value={outputFormat}
              onChange={(e) => setOutputFormat(e.target.value as StemOutputFormat)}
              disabled={isSaving}
              className="rounded-xl bg-[#161925] border border-white/[0.08] px-3 py-1.5 text-xs text-zinc-200"
            >
              <option value="auto">
                Automático (
                {selectedStem
                  ? resolveStemOutputFormat('auto', selectedStem).toUpperCase()
                  : 'WAV'}
                )
              </option>
              <option value="wav">WAV 24-bit Studio (Sin pérdida)</option>
              <option value="mp3">MP3 320 kbps</option>
            </select>

            {canRestoreOriginal && (
              <button
                type="button"
                onClick={handleRestoreOriginal}
                disabled={isSaving}
                className="px-3 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-xs font-semibold text-amber-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                title="Volver a apuntar esta pista a su audio original completo previo al recorte"
              >
                <RotateCcw size={13} />
                <span>Restaurar Original</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadLocal}
              disabled={!sourceBuffer || isSaving}
              className="px-3.5 py-2.5 rounded-xl bg-[#161925] hover:bg-[#1E2232] border border-white/[0.1] text-xs font-semibold text-zinc-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Download size={14} />
              <span>Descargar Copia</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!selectedStem) return;
                setNewTrackNameDraft(`${selectedStem.name} (Recortada)`);
                setShowNewTrackModal(true);
              }}
              disabled={!sourceBuffer || !selectedStem || isSaving}
              className="px-3.5 py-2.5 rounded-xl bg-[#161925] hover:bg-[#1E2232] border border-white/[0.1] text-xs font-semibold text-zinc-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Plus size={14} />
              <span>Guardar como Nueva Pista</span>
            </button>

            <button
              type="button"
              onClick={() => setShowBatchModal(true)}
              disabled={!sourceBuffer || !selectedSong || selectedSong.stems.length < 2 || isSaving}
              className="px-3.5 py-2.5 rounded-xl bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/35 text-xs font-semibold text-violet-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              title="Aplicar exactamente este punto final a todas las pistas de la canción"
            >
              <Layers size={14} />
              <span>Recortar Todas las Pistas Aquí</span>
            </button>

            <button
              type="button"
              onClick={handleUpdateExistingStem}
              disabled={!sourceBuffer || !selectedStem || isSaving || !hasPendingTrimChanges}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#E11D48] to-[#BE123C] hover:from-[#F43F5E] hover:to-[#E11D48] text-white text-xs font-bold flex items-center gap-2 shadow-lg cursor-pointer disabled:opacity-40 transition-all"
              title={
                hasPendingTrimChanges
                  ? 'Subir audio recortado a Supabase y actualizar esta pista en la canción'
                  : 'Mueve el marcador rojo hacia la izquierda para recortar el final antes de actualizar'
              }
            >
              {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>Actualizar Pista en la Canción</span>
            </button>
          </div>
        </div>

        {/* Upload / Processing Progress */}
        {(isSaving || statusMessage) && (
          <div className="rounded-xl border border-white/[0.08] bg-[#141723] px-3.5 py-2.5 flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs text-zinc-200">
              <span>{statusMessage || 'Procesando...'}</span>
              {isSaving && <span className="font-mono text-sky-300">{saveProgressPct}%</span>}
            </div>
            {isSaving && (
              <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-sky-400 to-rose-500 transition-all duration-200"
                  style={{ width: `${Math.max(4, saveProgressPct)}%` }}
                />
              </div>
            )}
          </div>
        )}

        {/* Success Banner + Direct Link to Assemble Song */}
        {saveSuccessInfo && (
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 size={18} className="text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-semibold text-emerald-200">
                  {saveSuccessInfo.message}
                </div>
                <div className="text-xs text-emerald-300/80 mt-0.5">
                  Nueva duración: {formatTimeDetailed(saveSuccessInfo.newDurationSec)} · Tempo 100% intacto.
                  {selectedSong?.hasExportedLiveMix
                    ? ' Esta canción ya tenía un Mix En Vivo exportado: puedes re-exportarlo en Studio Prompter para incluir este recorte.'
                    : ' Lista para mezclar y armar en Studio Prompter.'}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => navigate('/studio')}
                className="px-3 py-2 rounded-xl bg-[#161925] hover:bg-[#1E2232] border border-white/[0.1] text-xs font-semibold text-zinc-200 cursor-pointer"
              >
                Ver en Stem Studio
              </button>
              <button
                type="button"
                onClick={() => navigate('/editor')}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <span>Armar Canción en Prompter</span>
                <ArrowRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal: Save as New Track */}
      {showNewTrackModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#12141E] p-5 shadow-2xl flex flex-col gap-4">
            <h3 className="text-base font-bold text-white">Guardar como Nueva Pista</h3>
            <p className="text-xs text-zinc-400">
              Se conservará intacta la pista original y se agregará esta copia recortada dentro de{' '}
              <span className="text-zinc-200 font-semibold">{selectedSong?.title}</span>.
            </p>
            <input
              type="text"
              value={newTrackNameDraft}
              onChange={(e) => setNewTrackNameDraft(e.target.value)}
              placeholder="Nombre de la nueva pista..."
              className="w-full rounded-xl bg-[#181B28] border border-white/15 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-sky-400"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewTrackModal(false)}
                className="px-4 py-2 rounded-xl bg-[#1A1D2B] text-xs font-semibold text-zinc-300 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveAsNewTrack}
                className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold cursor-pointer"
              >
                Guardar Pista
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Batch Trim All Stems of Song */}
      {showBatchModal && selectedSong && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#12141E] p-5 shadow-2xl flex flex-col gap-4">
            <div className="flex items-center gap-2.5 text-violet-300">
              <Layers size={19} />
              <h3 className="text-base font-bold text-white">
                Recortar Final de Toda la Canción ({formatTimeDetailed(cutEndSec)})
              </h3>
            </div>
            <p className="text-xs text-zinc-300 leading-relaxed">
              Esta acción recortará exactamente en{' '}
              <span className="font-mono font-bold text-white">{formatTimeDetailed(cutEndSec)}</span>{' '}
              ({affectedBatchStemsCount} pistas que superan esta duración en{' '}
              <span className="font-semibold text-white">"{selectedSong.title}"</span>), manteniendo
              el inicio <code className="text-emerald-300">0:00</code> y el BPM 100% intactos y
              guardando respaldo original de cada una.
            </p>
            <label className="flex items-start gap-2.5 rounded-xl bg-[#171A27] border border-white/[0.08] p-3 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={trimPrompterGridBeyondCut}
                onChange={(e) => setTrimPrompterGridBeyondCut(e.target.checked)}
                className="accent-violet-400 mt-0.5 w-3.5 h-3.5 cursor-pointer"
              />
              <span>
                Ajustar también la grilla de compases, acordes y secciones de Studio Prompter para
                que terminen en {formatTimeDetailed(cutEndSec)}.
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBatchModal(false)}
                className="px-4 py-2 rounded-xl bg-[#1A1D2B] text-xs font-semibold text-zinc-300 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmBatchTrim}
                className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold cursor-pointer"
              >
                Recortar {affectedBatchStemsCount} Pistas en Lote
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default StemAudioEditorPage;

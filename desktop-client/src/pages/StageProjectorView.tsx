import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Maximize2, Wifi, X } from 'lucide-react';
import {
  LyricVisualizer,
  type LyricLine,
  type ProjectorClockAnchor,
  normalizeLyricsForVisualizer,
} from '../components/LyricVisualizer';
import {
  DEFAULT_PROJECTOR_DISPLAY_SETTINGS,
  PROJECTOR_CHANNEL_NAME,
  PROJECTOR_REALTIME_CHANNEL,
  PROJECTOR_STORAGE_SNAPSHOT_KEY,
  PROJECTOR_TAURI_EVENT,
  type ManualProjectedLine,
  type ProjectorCurtainMode,
  type ProjectorDisplaySettings,
  type ProjectorSongPayload,
  type ProjectorWireMessage,
  computeProjectorClockAnchor,
  computeWallClockNowMs,
  interpolateProjectorMediaTimeSec,
  loadSavedProjectorDisplaySettings,
} from '../hooks/useStageProjectorManager';

function readInitialSnapshotFromStorage(): ProjectorSongPayload {
  try {
    const raw = localStorage.getItem(PROJECTOR_STORAGE_SNAPSHOT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ProjectorSongPayload;
      if (parsed && typeof parsed === 'object') {
        return {
          ...parsed,
          lyrics: normalizeLyricsForVisualizer(parsed.lyrics),
          // Al abrir de cero desde disco, no asumir reproducción si no ha llegado clock sync
          isPlaying: false,
        };
      }
    }
  } catch {}
  return {
    songId: null,
    title: 'TANDU STAGE',
    lyrics: [],
    bpm: 120,
    firstBeatOffset: 0,
    mediaTimeSec: 0,
    isPlaying: false,
    isBlackout: false,
    curtainMode: 'none',
    sentAtWallMs: Date.now(),
  };
}

function isTauriRuntime(): boolean {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

function formatClockMmSs(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface StageConfidenceTeleprompterProps {
  songState: ProjectorSongPayload;
  clockAnchor: ProjectorClockAnchor;
  displaySettings: ProjectorDisplaySettings;
  manualLine: ManualProjectedLine | null;
  liveSectionName?: string;
}

function StageConfidenceTeleprompter({
  songState,
  clockAnchor,
  displaySettings,
  manualLine,
  liveSectionName,
}: StageConfidenceTeleprompterProps) {
  const [liveTimeMs, setLiveTimeMs] = useState<number>(
    () => interpolateProjectorMediaTimeSec(clockAnchor) * 1000
  );

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      setLiveTimeMs(interpolateProjectorMediaTimeSec(clockAnchor) * 1000);
      if (clockAnchor.isPlaying) {
        rafId = requestAnimationFrame(tick);
      }
    };
    tick();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [clockAnchor]);

  const placedSorted = useMemo<LyricLine[]>(() => {
    const candidates = normalizeLyricsForVisualizer(songState.lyrics);
    const hasExplicitlyPlaced = candidates.some((l) => l.placed !== false);
    const hasDistinctUnplaced = !hasExplicitlyPlaced && candidates.some((l) => l.startMs > 500);
    const filtered = hasExplicitlyPlaced
      ? candidates.filter((l) => l.placed !== false)
      : hasDistinctUnplaced
        ? candidates
        : [];
    return [...filtered].sort((a, b) => a.startMs - b.startMs);
  }, [songState.lyrics]);

  const activeIdx = useMemo(
    () =>
      placedSorted.findIndex(
        (line) => liveTimeMs >= line.startMs && liveTimeMs <= line.startMs + line.durationMs
      ),
    [placedSorted, liveTimeMs]
  );

  const activeLine = activeIdx >= 0 ? placedSorted[activeIdx] : null;
  const nextLine = useMemo(() => {
    if (activeIdx >= 0) return placedSorted[activeIdx + 1] || null;
    return placedSorted.find((l) => l.startMs > liveTimeMs) || null;
  }, [activeIdx, placedSorted, liveTimeMs]);

  const msUntilNext = !activeLine && nextLine ? Math.max(0, nextLine.startMs - liveTimeMs) : null;

  const resolvedSection = useMemo(() => {
    if (liveSectionName) return liveSectionName;
    const secs = songState.sections;
    if (!Array.isArray(secs) || secs.length === 0) return null;
    const curSec = liveTimeMs / 1000;
    let found: string | null = null;
    for (const s of secs) {
      if (curSec >= (Number(s.startTime) || 0) - 0.15) {
        found = s.name;
      }
    }
    return found;
  }, [liveSectionName, songState.sections, liveTimeMs]);

  const activeProgressPct = activeLine
    ? Math.max(0, Math.min(100, ((liveTimeMs - activeLine.startMs) / Math.max(100, activeLine.durationMs)) * 100))
    : 0;

  const padPct = Math.max(2, Math.min(12, displaySettings.overscanMarginPct || 3));
  const titleFontRem = Math.max(2.2, Math.min(5.2, 3.4 * (displaySettings.fontScale || 1)));

  return (
    <div
      className="w-full h-full bg-[#050609] text-white flex flex-col justify-between select-none"
      style={{ padding: `${padPct}%` }}
    >
      {/* Top Confidence Header */}
      <div className="flex items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <span className="px-3 py-1 rounded-full bg-rose-600/20 border border-rose-500/40 text-rose-300 text-xs font-extrabold tracking-widest uppercase shrink-0">
            Monitor Escenario
          </span>
          <h1 className="text-xl md:text-2xl font-extrabold text-white/95 truncate">
            {songState.title || 'TANDU STAGE'}
          </h1>
        </div>
        <div className="flex items-center gap-3 shrink-0 font-mono">
          {resolvedSection && (
            <span className="px-3.5 py-1 rounded-lg bg-amber-500/20 border border-amber-400/50 text-amber-200 text-sm font-black uppercase tracking-wider">
              {resolvedSection}
            </span>
          )}
          <span className="px-3 py-1 rounded-lg bg-white/10 text-white/80 text-sm font-bold">
            {Math.round(songState.bpm || 120)} BPM
          </span>
          <span className="px-3 py-1 rounded-lg bg-white/10 text-emerald-300 text-sm font-bold">
            {formatClockMmSs(liveTimeMs / 1000)}
          </span>
        </div>
      </div>

      {/* Main Focal Teleprompter Stage */}
      <div
        className="flex-1 flex flex-col items-center justify-center text-center px-4 gap-8 transition-transform"
        style={{
          transform: `translateY(${(displaySettings.verticalOffset || 0) * 160}px)`,
        }}
      >
        {manualLine ? (
          <>
            <span className="px-3 py-1 rounded-full bg-sky-500/20 border border-sky-400/40 text-sky-300 text-xs font-bold uppercase tracking-widest">
              Diapositiva Manual En Vivo
            </span>
            <p
              className="font-black leading-tight tracking-tight text-white max-w-5xl whitespace-pre-line"
              style={{ fontSize: `${titleFontRem}rem` }}
            >
              {manualLine.text}
            </p>
            {manualLine.nextText && (
              <div className="mt-4 px-6 py-3 rounded-2xl bg-white/[0.04] border border-white/10 max-w-4xl">
                <p className="text-[11px] font-bold uppercase tracking-widest text-white/40 mb-1">
                  Siguiente
                </p>
                <p className="text-xl md:text-2xl font-semibold text-white/60">
                  {manualLine.nextText}
                </p>
              </div>
            )}
          </>
        ) : activeLine ? (
          <>
            <p
              className="font-black leading-tight tracking-tight text-white max-w-5xl whitespace-pre-line"
              style={{ fontSize: `${titleFontRem}rem` }}
            >
              {activeLine.text}
            </p>
            <div className="w-full max-w-2xl h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-rose-500 to-amber-400 transition-all duration-75"
                style={{ width: `${activeProgressPct}%` }}
              />
            </div>
            {nextLine && (
              <div className="mt-2 px-6 py-3.5 rounded-2xl bg-white/[0.05] border border-white/10 max-w-4xl">
                <p className="text-[11px] font-bold uppercase tracking-widest text-amber-300/75 mb-1">
                  Siguiente Línea
                </p>
                <p className="text-xl md:text-3xl font-semibold text-white/75 leading-snug">
                  {nextLine.text}
                </p>
              </div>
            )}
          </>
        ) : nextLine ? (
          <div className="flex flex-col items-center gap-5 max-w-4xl">
            <div className="px-5 py-2 rounded-full bg-rose-500/20 border border-rose-500/50 text-rose-200 text-lg font-extrabold tracking-wide">
              {msUntilNext !== null && msUntilNext > 0
                ? `ENTRA EN ${(msUntilNext / 1000).toFixed(1)}s`
                : 'PREPARADO'}
            </div>
            <p className="text-xs font-bold uppercase tracking-widest text-white/45">
              Próxima Entrada Vocal
            </p>
            <p
              className="font-extrabold leading-tight text-amber-200/95 whitespace-pre-line"
              style={{ fontSize: `${Math.max(1.9, titleFontRem * 0.78)}rem` }}
            >
              “{nextLine.text}”
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 text-white/55">
            <p className="text-2xl font-bold text-white/85">{songState.title || 'TANDU STAGE'}</p>
            <p className="text-sm">
              {placedSorted.length === 0
                ? 'Tema sin tiempos sincronizados — usa el Disparador Manual en tu consola.'
                : 'Sin letras activas en este momento.'}
            </p>
          </div>
        )}
      </div>

      {/* Bottom Song Sections Bar */}
      <div className="flex items-center justify-between gap-4 border-t border-white/10 pt-3 text-xs text-white/50">
        <span>TANDU STAGE CONFIDENCE</span>
        <span>{clockAnchor.isPlaying ? 'EN REPRODUCCIÓN' : 'EN PAUSA / LISTO'}</span>
      </div>
    </div>
  );
}

export default function StageProjectorView() {
  const [songState, setSongState] = useState<ProjectorSongPayload>(() =>
    readInitialSnapshotFromStorage()
  );
  const [clockAnchor, setClockAnchor] = useState<ProjectorClockAnchor>(() => ({
    mediaTimeSec: songState.mediaTimeSec || 0,
    anchorPerfMs: typeof performance !== 'undefined' ? performance.now() : 0,
    isPlaying: Boolean(songState.isPlaying),
    playbackRate: songState.playbackRate ?? 1,
  }));
  const [displaySettings, setDisplaySettings] = useState<ProjectorDisplaySettings>(
    () => songState.displaySettings || loadSavedProjectorDisplaySettings()
  );
  const [curtainMode, setCurtainMode] = useState<ProjectorCurtainMode>(
    () => songState.curtainMode ?? (songState.isBlackout ? 'blackout' : 'none')
  );
  const [isFrozen, setIsFrozen] = useState<boolean>(() => Boolean(songState.isFrozen));
  const [frozenAnchor, setFrozenAnchor] = useState<ProjectorClockAnchor | null>(null);
  const [manualLine, setManualLine] = useState<ManualProjectedLine | null>(
    () => songState.manualLine ?? null
  );
  const [liveSectionName, setLiveSectionName] = useState<string | undefined>(undefined);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [showControlsHint, setShowControlsHint] = useState<boolean>(true);
  const [fsBannerDismissed, setFsBannerDismissed] = useState<boolean>(false);
  const [cursorHidden, setCursorHidden] = useState<boolean>(false);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1920,
    height: typeof window !== 'undefined' ? window.innerHeight : 1080,
  }));

  const isWirelessClient = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('wireless') === '1';
  }, []);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const hasReceivedAckRef = useRef<boolean>(false);
  const hintTimerRef = useRef<number | null>(null);
  const isFullscreenRef = useRef<boolean>(false);
  const songIdRef = useRef<string | null>(songState.songId);
  const latestAnchorRef = useRef<ProjectorClockAnchor>(clockAnchor);

  songIdRef.current = songState.songId;
  latestAnchorRef.current = clockAnchor;

  const updateFullscreenFlag = useCallback((nextFs: boolean) => {
    isFullscreenRef.current = nextFs;
    setIsFullscreen(nextFs);
  }, []);

  const sendToMaster = useCallback((msg: ProjectorWireMessage) => {
    if (channelRef.current) {
      try {
        channelRef.current.postMessage(msg);
      } catch {}
    }
    if (window.opener && !window.opener.closed) {
      try {
        window.opener.postMessage(msg, window.location.origin);
      } catch {}
    }
    if (isTauriRuntime()) {
      emit(PROJECTOR_TAURI_EVENT, msg).catch(() => {});
    }
  }, []);

  const enterOrToggleFullscreen = useCallback(
    async (forceEnter = false, preferredLabel?: string) => {
      if (isTauriRuntime()) {
        try {
          const curWin = getCurrentWindow();
          const currentFs = await curWin.isFullscreen();
          const targetFs = forceEnter ? true : !currentFs;
          await curWin.setFullscreen(targetFs);
          updateFullscreenFlag(targetFs);
          return;
        } catch {}
      }

      if (!forceEnter && document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
        return;
      }

      const el = document.documentElement as any;
      if (!el || typeof el.requestFullscreen !== 'function') return;

      try {
        const winAny = window as any;
        if (typeof winAny.getScreenDetails === 'function') {
          const perm = await navigator.permissions
            ?.query({ name: 'window-management' as PermissionName })
            .catch(() => null);
          if (perm?.state === 'granted') {
            const details = await winAny.getScreenDetails();
            const targetScreen =
              (preferredLabel &&
                details.screens?.find((s: any) => s.label === preferredLabel)) ||
              details.screens?.find((s: any) => !s.isPrimary) ||
              details.currentScreen;
            if (targetScreen) {
              await el.requestFullscreen({ screen: targetScreen });
              return;
            }
          }
        }
      } catch {}

      await el.requestFullscreen().catch(() => {});
    },
    [updateFullscreenFlag]
  );

  // Gestión de visibilidad del cursor, tamaño de pantalla y sincronización real de fullscreen (Tauri + Web)
  useEffect(() => {
    const syncNativeFullscreenState = async () => {
      if (isTauriRuntime()) {
        try {
          const fs = await getCurrentWindow().isFullscreen();
          updateFullscreenFlag(Boolean(fs));
          return;
        } catch {}
      }
      updateFullscreenFlag(Boolean(document.fullscreenElement));
    };

    const bumpActivity = () => {
      setCursorHidden(false);
      setShowControlsHint(true);
      if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current);
      hintTimerRef.current = window.setTimeout(() => {
        setCursorHidden(true);
        setShowControlsHint(false);
      }, 2400);
    };

    const onFullscreenChange = () => {
      void syncNativeFullscreenState();
    };

    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
      void syncNativeFullscreenState();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'f' || e.key === 'F' || e.key === 'F11') {
        e.preventDefault();
        void enterOrToggleFullscreen(false);
      }
    };

    void syncNativeFullscreenState();
    bumpActivity();
    window.addEventListener('mousemove', bumpActivity);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current);
      window.removeEventListener('mousemove', bumpActivity);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, [enterOrToggleFullscreen, updateFullscreenFlag]);

  const applyWireMessage = useCallback(
    (data: ProjectorWireMessage | null | undefined) => {
      if (!data || typeof data !== 'object') return;
      const nowWall = computeWallClockNowMs();
      const nowPerf = performance.now();

      if (data.type === 'PROJECTOR_FULL_STATE' || data.type === 'PROJECTOR_LOAD_SONG') {
        hasReceivedAckRef.current = true;
        const p = data.payload;
        setSongState({
          ...p,
          lyrics: normalizeLyricsForVisualizer(p.lyrics),
        });
        if (p.displaySettings) {
          setDisplaySettings(p.displaySettings);
        }
        if (p.curtainMode !== undefined) {
          setCurtainMode(p.curtainMode);
        } else {
          setCurtainMode(p.isBlackout ? 'blackout' : 'none');
        }
        if (typeof p.isFrozen === 'boolean') {
          setIsFrozen(p.isFrozen);
          if (!p.isFrozen) setFrozenAnchor(null);
        }
        if ('manualLine' in p) {
          setManualLine(p.manualLine ?? null);
        }
        const nextAnchor = computeProjectorClockAnchor(
          {
            mediaTimeSec: p.mediaTimeSec,
            sentAtWallMs: p.sentAtWallMs,
            isPlaying: p.isPlaying,
            playbackRate: p.playbackRate,
          },
          nowWall,
          nowPerf
        );
        latestAnchorRef.current = nextAnchor;
        setClockAnchor(nextAnchor);
      } else if (data.type === 'PROJECTOR_CLOCK_SYNC') {
        hasReceivedAckRef.current = true;
        const p = data.payload;
        if (p.currentSectionName !== undefined) {
          setLiveSectionName(p.currentSectionName);
        }
        setSongState((prev) => ({
          ...prev,
          isPlaying: p.isPlaying,
          isBlackout: p.isBlackout,
          mediaTimeSec: p.mediaTimeSec,
        }));
        const nextAnchor = computeProjectorClockAnchor(
          {
            mediaTimeSec: p.mediaTimeSec,
            sentAtWallMs: p.sentAtWallMs,
            isPlaying: p.isPlaying,
            playbackRate: p.playbackRate,
          },
          nowWall,
          nowPerf
        );
        latestAnchorRef.current = nextAnchor;
        setClockAnchor(nextAnchor);
      } else if (data.type === 'PROJECTOR_BLACKOUT') {
        const nextBlackout = Boolean(data.payload?.isBlackout);
        setSongState((prev) => ({ ...prev, isBlackout: nextBlackout }));
        setCurtainMode((prev) => (nextBlackout ? 'blackout' : prev === 'blackout' ? 'none' : prev));
      } else if (data.type === 'PROJECTOR_CURTAIN') {
        const nextCurtain = data.payload?.curtainMode || 'none';
        setCurtainMode(nextCurtain);
        setSongState((prev) => ({ ...prev, isBlackout: nextCurtain === 'blackout' }));
      } else if (data.type === 'PROJECTOR_FREEZE') {
        const nextFreeze = Boolean(data.payload?.isFrozen);
        if (nextFreeze) {
          const snappedSec = interpolateProjectorMediaTimeSec(latestAnchorRef.current, nowPerf);
          setFrozenAnchor({
            mediaTimeSec: snappedSec,
            anchorPerfMs: nowPerf,
            isPlaying: false,
            playbackRate: 1,
          });
        } else {
          setFrozenAnchor(null);
        }
        setIsFrozen(nextFreeze);
      } else if (data.type === 'PROJECTOR_DISPLAY_SETTINGS') {
        if (data.payload?.settings) {
          setDisplaySettings({ ...DEFAULT_PROJECTOR_DISPLAY_SETTINGS, ...data.payload.settings });
        }
      } else if (data.type === 'PROJECTOR_MANUAL_LINE') {
        setManualLine(data.payload?.manualLine ?? null);
      } else if (data.type === 'PROJECTOR_ENTER_FULLSCREEN') {
        void enterOrToggleFullscreen(true, data.payload?.targetScreenLabel);
      } else if (data.type === ('PROJECTOR_SYNC' as any) && (data as any).payload) {
        // Retrocompatibilidad con formato legado
        const legacy = (data as any).payload;
        hasReceivedAckRef.current = true;
        setSongState((prev) => ({
          ...prev,
          title: legacy.title || prev.title,
          lyrics: normalizeLyricsForVisualizer(legacy.lyrics),
          settings: legacy.settings,
          bpm: legacy.bpm || 120,
          firstBeatOffset: legacy.firstBeatOffset || 0,
          beatTimes: legacy.beatTimes,
          background: legacy.background,
          mediaTimeSec: Number(legacy.currentTime) || 0,
          isPlaying: Boolean(legacy.isPlaying),
        }));
        const nextAnchor = computeProjectorClockAnchor(
          {
            mediaTimeSec: Number(legacy.currentTime) || 0,
            isPlaying: Boolean(legacy.isPlaying),
          },
          nowWall,
          nowPerf
        );
        latestAnchorRef.current = nextAnchor;
        setClockAnchor(nextAnchor);
      }
    },
    [enterOrToggleFullscreen]
  );

  // Escucha triple redundante + handshake inmediato PROJECTOR_HELLO
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(PROJECTOR_CHANNEL_NAME);
      channelRef.current = ch;
    }

    if (ch) {
      ch.onmessage = (ev) => applyWireMessage(ev.data as ProjectorWireMessage);
    }

    const onWindowMsg = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      applyWireMessage(ev.data as ProjectorWireMessage);
    };
    window.addEventListener('message', onWindowMsg);

    const onStorageSync = (ev: StorageEvent) => {
      if (ev.key === PROJECTOR_STORAGE_SNAPSHOT_KEY && ev.newValue) {
        try {
          const parsed = JSON.parse(ev.newValue) as ProjectorSongPayload;
          applyWireMessage({ type: 'PROJECTOR_FULL_STATE', payload: parsed });
        } catch {}
      }
    };
    window.addEventListener('storage', onStorageSync);

    let unlistenTauri: (() => void) | null = null;
    if (isTauriRuntime()) {
      listen<ProjectorWireMessage>(PROJECTOR_TAURI_EVENT, (ev) => {
        applyWireMessage(ev.payload);
      })
        .then((fn) => {
          unlistenTauri = fn;
        })
        .catch(() => {});
    }

    const emitHello = () => {
      sendToMaster({
        type: 'PROJECTOR_HELLO',
        payload: {
          width: window.innerWidth,
          height: window.innerHeight,
          isFullscreen: isFullscreenRef.current,
          songId: songIdRef.current,
        },
      });
    };

    emitHello();
    const retry1 = window.setTimeout(() => {
      if (!hasReceivedAckRef.current) emitHello();
    }, 300);
    const retry2 = window.setTimeout(() => {
      if (!hasReceivedAckRef.current) emitHello();
    }, 1000);

    const heartbeatTimer = window.setInterval(() => {
      sendToMaster({
        type: 'PROJECTOR_HEARTBEAT',
        payload: {
          width: window.innerWidth,
          height: window.innerHeight,
          isFullscreen: isFullscreenRef.current,
          songId: songIdRef.current,
        },
      });
    }, 2000);

    const onBeforeUnload = () => {
      sendToMaster({ type: 'PROJECTOR_BYE' });
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      window.clearTimeout(retry1);
      window.clearTimeout(retry2);
      window.clearInterval(heartbeatTimer);
      window.removeEventListener('message', onWindowMsg);
      window.removeEventListener('storage', onStorageSync);
      window.removeEventListener('beforeunload', onBeforeUnload);
      if (unlistenTauri) unlistenTauri();
      sendToMaster({ type: 'PROJECTOR_BYE' });
      if (ch) ch.close();
      channelRef.current = null;
    };
  }, [applyWireMessage, sendToMaster]);

  // Modo receptor inalámbrico opcional (?wireless=1 en Smart TV, iPad o navegador en red)
  useEffect(() => {
    if ((!isWirelessClient && !displaySettings.wirelessBridgeEnabled) || typeof window === 'undefined') {
      return;
    }

    let cancelled = false;
    let realtimeCh: any = null;

    import('../lib/supabase')
      .then(({ supabase }) => {
        if (cancelled || !supabase) return;
        realtimeCh = supabase.channel(PROJECTOR_REALTIME_CHANNEL, {
          config: { broadcast: { self: false } },
        });
        realtimeCh.on('broadcast', { event: 'projector-msg' }, (msg: any) => {
          if (msg?.payload) {
            applyWireMessage(msg.payload as ProjectorWireMessage);
          }
        });
        realtimeCh.subscribe((status: string) => {
          if (!cancelled && status === 'SUBSCRIBED') {
            realtimeCh.send({
              type: 'broadcast',
              event: 'projector-hello',
              payload: { sentAtWallMs: computeWallClockNowMs() },
            });
          }
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (realtimeCh) {
        try {
          realtimeCh.unsubscribe?.();
        } catch {}
      }
    };
  }, [isWirelessClient, displaySettings.wirelessBridgeEnabled, applyWireMessage]);

  const effectiveAnchor = isFrozen && frozenAnchor ? frozenAnchor : clockAnchor;
  const effectiveIsBlackout = curtainMode === 'blackout' || Boolean(songState.isBlackout);
  const isLowerThird = displaySettings.displayMode === 'lower_third';
  const isStageConfidence = displaySettings.displayMode === 'stage_confidence';

  const containerBgClass = isLowerThird
    ? displaySettings.lowerThirdBgMode === 'chroma_green'
      ? 'bg-[#00b140]'
      : 'bg-transparent'
    : 'bg-black';

  const visualizerBackground = useMemo(() => {
    if (isLowerThird) {
      return { type: 'transparent', pulseWithBpm: false };
    }
    return songState.background;
  }, [isLowerThird, songState.background]);

  const visualizerSettings = useMemo(
    () => ({
      ...(songState.settings || {}),
      fontScale: displaySettings.fontScale,
      verticalOffset: displaySettings.verticalOffset,
      overscanMarginPct: displaySettings.overscanMarginPct,
      showIntroCountdown: isStageConfidence ? true : displaySettings.showIntroCountdown,
      showStandbyTitle: isLowerThird ? false : displaySettings.showStandbyTitle,
      lowerThirdMode: isLowerThird,
    }),
    [songState.settings, displaySettings, isStageConfidence, isLowerThird]
  );

  const manualScaleFontRem = Math.max(2.6, Math.min(6, 4.1 * (displaySettings.fontScale || 1)));

  return (
    <div
      onDoubleClick={() => void enterOrToggleFullscreen(false)}
      className={`w-screen h-screen ${containerBgClass} overflow-hidden select-none relative ${
        cursorHidden ? 'cursor-none' : 'cursor-default'
      }`}
    >
      {/* Lienzo principal / Modo Confianza / Modo Broadcast */}
      <div
        className={`w-full h-full ${displaySettings.mirrorHorizontal ? 'scale-x-[-1]' : ''}`}
      >
        {isStageConfidence ? (
          <StageConfidenceTeleprompter
            songState={songState}
            clockAnchor={effectiveAnchor}
            displaySettings={displaySettings}
            manualLine={manualLine}
            liveSectionName={liveSectionName}
          />
        ) : (
          <div className="w-full h-full relative">
            <LyricVisualizer
              currentTime={effectiveAnchor.mediaTimeSec}
              lyrics={songState.lyrics}
              isPlaying={effectiveAnchor.isPlaying}
              songTitle={songState.title}
              settings={visualizerSettings}
              bpm={songState.bpm}
              firstBeatOffset={songState.firstBeatOffset}
              beatTimes={songState.beatTimes}
              background={visualizerBackground}
              clockAnchor={effectiveAnchor}
            />

            {/* Superposición de Diapositiva Manual (para temas sin tiempos o improvisación) */}
            {manualLine && (
              <div
                className={`absolute inset-0 flex px-10 pointer-events-none ${
                  isLowerThird ? 'items-end justify-center pb-12' : 'items-center justify-center'
                }`}
                style={{
                  padding: `${Math.max(3, displaySettings.overscanMarginPct || 0)}%`,
                }}
              >
                {isLowerThird ? (
                  <div
                    className={`max-w-5xl w-full px-8 py-5 rounded-2xl text-center shadow-2xl ${
                      displaySettings.lowerThirdBgMode === 'dark_pill'
                        ? 'bg-black/85 border border-white/15 backdrop-blur-md'
                        : 'bg-black/65'
                    }`}
                  >
                    <p
                      className="font-black text-white leading-tight whitespace-pre-line"
                      style={{
                        fontSize: `${Math.max(1.8, manualScaleFontRem * 0.65)}rem`,
                      }}
                    >
                      {manualLine.text}
                    </p>
                  </div>
                ) : (
                  <div
                    className="max-w-5xl w-full text-center px-8 py-10 rounded-3xl bg-black/55 backdrop-blur-sm border border-white/10 shadow-2xl"
                    style={{
                      transform: `translateY(${(displaySettings.verticalOffset || 0) * 180}px)`,
                    }}
                  >
                    <p
                      className="font-black text-white leading-tight tracking-tight whitespace-pre-line drop-shadow-[0_6px_28px_rgba(0,0,0,0.9)]"
                      style={{ fontSize: `${manualScaleFontRem}rem` }}
                    >
                      {manualLine.text}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Cortina 1: Patrón de Ajuste 16:9 / Overscan */}
      {curtainMode === 'test_pattern' && !effectiveIsBlackout && (
        <div className="absolute inset-0 bg-[#0b0f17] text-white flex flex-col items-center justify-center p-8 z-30">
          {/* Cuadrícula de alineación */}
          <div
            className="absolute inset-0 opacity-25 pointer-events-none"
            style={{
              backgroundImage:
                'linear-gradient(to right, rgba(255,255,255,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.22) 1px, transparent 1px)',
              backgroundSize: '80px 80px',
            }}
          />
          {/* Zona segura 5% (Action Safe) y 10% (Title Safe) */}
          <div className="absolute inset-[5%] border-2 border-dashed border-emerald-400/75 rounded-lg pointer-events-none" />
          <div className="absolute inset-[10%] border-2 border-sky-400/75 rounded-lg pointer-events-none" />

          {/* Barra superior SMPTE simplificada */}
          <div className="relative z-10 w-full max-w-2xl rounded-2xl bg-black/80 border border-white/20 backdrop-blur-md p-6 text-center shadow-2xl space-y-4">
            <div className="h-3 w-full rounded-full overflow-hidden flex">
              <span className="flex-1 bg-white" />
              <span className="flex-1 bg-amber-400" />
              <span className="flex-1 bg-cyan-400" />
              <span className="flex-1 bg-emerald-500" />
              <span className="flex-1 bg-fuchsia-500" />
              <span className="flex-1 bg-rose-600" />
              <span className="flex-1 bg-blue-600" />
            </div>
            <div>
              <p className="text-xs font-extrabold uppercase tracking-[0.25em] text-emerald-400">
                Patrón de Calibración 16:9 · TANDU STAGE
              </p>
              <h2 className="text-2xl font-black mt-1">
                {viewportSize.width} × {viewportSize.height} px
              </h2>
            </div>
            <p className="text-xs text-white/75 leading-relaxed">
              Verifica que las líneas verdes (5% borde) y azules (10% zona segura de texto) sean
              visibles en toda la pantalla LED o proyector. Si los bordes se cortan, aumenta{' '}
              <strong>Margen Seguro (Overscan)</strong> en tu consola.
            </p>
            <div className="flex items-center justify-center gap-3 text-[11px] font-mono text-white/80">
              <span className="px-2.5 py-1 rounded bg-white/10">
                Margen Overscan: {displaySettings.overscanMarginPct}%
              </span>
              <span className="px-2.5 py-1 rounded bg-white/10">
                Modo: {displaySettings.displayMode}
              </span>
              <span className="px-2.5 py-1 rounded bg-white/10">
                {isFullscreen ? 'PANTALLA COMPLETA' : 'MODO VENTANA'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Cortina 2: Logo / Espera de Escenario */}
      {curtainMode === 'standby_logo' && !effectiveIsBlackout && (
        <div className="absolute inset-0 bg-[#05060a] flex flex-col items-center justify-center p-10 z-30">
          <div className="w-24 h-1 rounded-full bg-gradient-to-r from-transparent via-[#e11d48] to-transparent mb-6" />
          <p className="text-xs font-extrabold tracking-[0.35em] text-white/45 uppercase mb-3">
            EN ESPERA · ESCENARIO EN VIVO
          </p>
          <h1 className="text-4xl md:text-6xl font-black tracking-tight text-white text-center">
            {songState.title || 'TANDU STAGE'}
          </h1>
          <div className="w-24 h-1 rounded-full bg-gradient-to-r from-transparent via-white/25 to-transparent mt-6" />
        </div>
      )}

      {/* Cortina 3: Blackout Total */}
      <div
        className={`absolute inset-0 bg-black pointer-events-none transition-opacity duration-200 z-40 ${
          effectiveIsBlackout ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Indicador discreto Wireless si aplica */}
      {isWirelessClient && !effectiveIsBlackout && showControlsHint && (
        <div className="fixed top-4 left-4 z-50 px-3 py-1.5 rounded-full bg-black/75 border border-emerald-400/30 text-emerald-300 text-[11px] font-semibold flex items-center gap-1.5">
          <Wifi size={12} />
          <span>Modo Receptor Inalámbrico</span>
        </div>
      )}

      {/* Banner guiado de Pantalla Completa para Navegadores cuando está en modo ventana */}
      {!isFullscreen && !fsBannerDismissed && !effectiveIsBlackout && !isTauriRuntime() && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2.5 rounded-full bg-zinc-950/90 border border-rose-500/50 text-white shadow-2xl backdrop-blur-md">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void enterOrToggleFullscreen(true);
            }}
            className="flex items-center gap-2 text-xs font-bold tracking-wide cursor-pointer hover:text-rose-300 transition-colors"
          >
            <Maximize2 size={14} className="text-[#e11d48]" />
            <span>Toca aquí para PANTALLA COMPLETA HDMI (o pulsa F11 / Doble clic)</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setFsBannerDismissed(true);
            }}
            aria-label="Ocultar aviso de pantalla completa"
            className="ml-1 p-1 rounded-full text-white/50 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Píldora Tauri discreta solo en movimiento si por alguna razón salió de Fullscreen */}
      {!isFullscreen && showControlsHint && isTauriRuntime() && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void enterOrToggleFullscreen(true);
          }}
          className="fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-full bg-black/75 hover:bg-black text-white/90 border border-white/20 backdrop-blur-md text-[11px] font-semibold tracking-wide flex items-center gap-2 shadow-xl transition-opacity cursor-pointer"
        >
          <Maximize2 size={13} className="text-[#e11d48]" />
          <span>Pantalla Completa HDMI [Doble Clic / F]</span>
        </button>
      )}
    </div>
  );
}

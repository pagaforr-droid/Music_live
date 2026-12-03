import { useCallback, useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Maximize2 } from 'lucide-react';
import {
  LyricVisualizer,
  type ProjectorClockAnchor,
  normalizeLyricsForVisualizer,
} from '../components/LyricVisualizer';
import {
  PROJECTOR_CHANNEL_NAME,
  PROJECTOR_STORAGE_SNAPSHOT_KEY,
  PROJECTOR_TAURI_EVENT,
  type ProjectorSongPayload,
  type ProjectorWireMessage,
  computeProjectorClockAnchor,
  computeWallClockNowMs,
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
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [showControlsHint, setShowControlsHint] = useState<boolean>(true);
  const [cursorHidden, setCursorHidden] = useState<boolean>(false);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const hasReceivedAckRef = useRef<boolean>(false);
  const hintTimerRef = useRef<number | null>(null);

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
          setIsFullscreen(targetFs);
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
    []
  );

  // Gestión de visibilidad del cursor y píldora de fullscreen
  useEffect(() => {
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
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'f' || e.key === 'F' || e.key === 'F11') {
        e.preventDefault();
        void enterOrToggleFullscreen(false);
      }
    };

    bumpActivity();
    window.addEventListener('mousemove', bumpActivity);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current);
      window.removeEventListener('mousemove', bumpActivity);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, [enterOrToggleFullscreen]);

  // Escucha triple redundante + handshake inmediato PROJECTOR_HELLO
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(PROJECTOR_CHANNEL_NAME);
      channelRef.current = ch;
    }

    const applyWireMessage = (data: ProjectorWireMessage | null | undefined) => {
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
        setClockAnchor(
          computeProjectorClockAnchor(
            {
              mediaTimeSec: p.mediaTimeSec,
              sentAtWallMs: p.sentAtWallMs,
              isPlaying: p.isPlaying,
              playbackRate: p.playbackRate,
            },
            nowWall,
            nowPerf
          )
        );
      } else if (data.type === 'PROJECTOR_CLOCK_SYNC') {
        hasReceivedAckRef.current = true;
        const p = data.payload;
        setSongState((prev) => ({
          ...prev,
          isPlaying: p.isPlaying,
          isBlackout: p.isBlackout,
          mediaTimeSec: p.mediaTimeSec,
        }));
        setClockAnchor(
          computeProjectorClockAnchor(
            {
              mediaTimeSec: p.mediaTimeSec,
              sentAtWallMs: p.sentAtWallMs,
              isPlaying: p.isPlaying,
              playbackRate: p.playbackRate,
            },
            nowWall,
            nowPerf
          )
        );
      } else if (data.type === 'PROJECTOR_BLACKOUT') {
        setSongState((prev) => ({ ...prev, isBlackout: Boolean(data.payload?.isBlackout) }));
      } else if (data.type === 'PROJECTOR_ENTER_FULLSCREEN') {
        void enterOrToggleFullscreen(true, data.payload?.targetScreenLabel);
      } else if (
        data.type === ('PROJECTOR_SYNC' as any) &&
        (data as any).payload
      ) {
        // Retrocompatibilidad con formato legado si existiera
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
        setClockAnchor(
          computeProjectorClockAnchor(
            {
              mediaTimeSec: Number(legacy.currentTime) || 0,
              isPlaying: Boolean(legacy.isPlaying),
            },
            nowWall,
            nowPerf
          )
        );
      }
    };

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
          isFullscreen: Boolean(document.fullscreenElement),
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
          isFullscreen: Boolean(document.fullscreenElement),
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
  }, [enterOrToggleFullscreen, sendToMaster]);

  return (
    <div
      onDoubleClick={() => void enterOrToggleFullscreen(false)}
      className={`w-screen h-screen bg-black overflow-hidden select-none relative ${
        cursorHidden ? 'cursor-none' : 'cursor-default'
      }`}
    >
      <LyricVisualizer
        currentTime={songState.mediaTimeSec}
        lyrics={songState.lyrics}
        isPlaying={songState.isPlaying}
        settings={songState.settings}
        bpm={songState.bpm}
        firstBeatOffset={songState.firstBeatOffset}
        beatTimes={songState.beatTimes}
        background={songState.background}
        clockAnchor={clockAnchor}
      />

      {/* Cortina Blackout de escenario para transiciones limpias */}
      <div
        className={`absolute inset-0 bg-black pointer-events-none transition-opacity duration-200 ${
          songState.isBlackout ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Píldora discreta solo visible cuando no está en Fullscreen y hubo movimiento reciente */}
      {!isFullscreen && showControlsHint && (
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

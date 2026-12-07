import { useCallback, useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import {
  availableMonitors,
  LogicalPosition,
  LogicalSize,
  primaryMonitor,
} from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import {
  type LyricLine,
  type ProjectorClockAnchor,
  normalizeLyricsForVisualizer,
} from '../components/LyricVisualizer';
import { resolveLyricsTimeMapping } from '../utils/cueEngine';
import {
  compileLiveArrangement,
  resolveSourceMusicDurationSec,
} from '../utils/arrangementEngine';

export const PROJECTOR_CHANNEL_NAME = 'tandu_stage_projector';
export const PROJECTOR_TAURI_EVENT = 'tandu:projector-sync';
export const PROJECTOR_STORAGE_SNAPSHOT_KEY = 'tandu_projector_last_song_snapshot_v1';
export const PROJECTOR_WINDOW_LABEL = 'stage-projector';

export interface DetectedStageDisplay {
  id: string;
  label: string;
  isPrimary: boolean;
  isExternal: boolean;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
  width: number;
  height: number;
  source: 'tauri' | 'window_management' | 'fallback_screen';
}

export interface ProjectorSongPayload {
  songId: string | null;
  title: string;
  lyrics: LyricLine[];
  settings?: any;
  bpm: number;
  firstBeatOffset: number;
  beatTimes?: number[];
  background?: any;
  mediaTimeSec: number;
  isPlaying: boolean;
  isBlackout: boolean;
  playbackRate?: number;
  sentAtWallMs: number;
}

export interface ProjectorClockPayload {
  songId: string | null;
  mediaTimeSec: number;
  isPlaying: boolean;
  isBlackout: boolean;
  playbackRate?: number;
  sentAtWallMs: number;
}

export type ProjectorWireMessage =
  | { type: 'PROJECTOR_FULL_STATE'; payload: ProjectorSongPayload }
  | { type: 'PROJECTOR_LOAD_SONG'; payload: ProjectorSongPayload }
  | { type: 'PROJECTOR_CLOCK_SYNC'; payload: ProjectorClockPayload }
  | { type: 'PROJECTOR_BLACKOUT'; payload: { isBlackout: boolean; sentAtWallMs: number } }
  | {
      type: 'PROJECTOR_ENTER_FULLSCREEN';
      payload?: { targetScreenLabel?: string; displayId?: string };
    }
  | { type: 'PROJECTOR_HELLO'; payload?: { width?: number; height?: number; isFullscreen?: boolean } }
  | { type: 'PROJECTOR_HEARTBEAT'; payload?: { width?: number; height?: number; isFullscreen?: boolean } }
  | { type: 'PROJECTOR_BYE' };

export function computeWallClockNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.timeOrigin === 'number') {
    return performance.timeOrigin + performance.now();
  }
  return Date.now();
}

export function computeProjectorClockAnchor(
  msg: {
    mediaTimeSec: number;
    sentAtWallMs?: number;
    isPlaying: boolean;
    playbackRate?: number;
  },
  receiverWallNowMs: number = computeWallClockNowMs(),
  receiverPerfNowMs: number = typeof performance !== 'undefined' ? performance.now() : 0
): ProjectorClockAnchor {
  const rate = typeof msg.playbackRate === 'number' && Number.isFinite(msg.playbackRate) ? msg.playbackRate : 1;
  const rawBase = Number(msg.mediaTimeSec);
  const baseTime = Number.isFinite(rawBase) ? rawBase : 0;

  if (!msg.isPlaying) {
    return {
      mediaTimeSec: baseTime,
      anchorPerfMs: receiverPerfNowMs,
      isPlaying: false,
      playbackRate: rate,
    };
  }

  let transitMs = 0;
  if (typeof msg.sentAtWallMs === 'number' && Number.isFinite(msg.sentAtWallMs)) {
    const diff = receiverWallNowMs - msg.sentAtWallMs;
    if (diff > 0 && diff <= 250) {
      transitMs = diff;
    }
  }

  return {
    mediaTimeSec: baseTime + (transitMs / 1000) * rate,
    anchorPerfMs: receiverPerfNowMs,
    isPlaying: true,
    playbackRate: rate,
  };
}

export function interpolateProjectorMediaTimeSec(
  anchor: ProjectorClockAnchor,
  nowPerfMs: number = typeof performance !== 'undefined' ? performance.now() : 0
): number {
  const rawBase = Number(anchor.mediaTimeSec);
  const base = Number.isFinite(rawBase) ? rawBase : 0;
  if (!anchor.isPlaying) return base;
  const rate = typeof anchor.playbackRate === 'number' && Number.isFinite(anchor.playbackRate) ? anchor.playbackRate : 1;
  const elapsedSec = Math.max(0, (nowPerfMs - anchor.anchorPerfMs) / 1000);
  return base + elapsedSec * rate;
}

export function buildProjectorSongPayload(
  song: any | null,
  state: {
    currentTimeSec: number;
    isPlaying: boolean;
    isBlackout: boolean;
    playbackRate?: number;
  }
): ProjectorSongPayload {
  const nowWall = computeWallClockNowMs();
  if (!song) {
    return {
      songId: null,
      title: 'TANDU STAGE',
      lyrics: [],
      bpm: 120,
      firstBeatOffset: 0,
      mediaTimeSec: 0,
      isPlaying: false,
      isBlackout: Boolean(state.isBlackout),
      playbackRate: state.playbackRate ?? 1,
      sentAtWallMs: nowWall,
    };
  }

  const { lyricReferencePreRollSec } = resolveLyricsTimeMapping(song);
  const compiled = compileLiveArrangement(
    song,
    resolveSourceMusicDurationSec(song),
    lyricReferencePreRollSec
  );
  const effectivePd = compiled.isActive ? compiled.projectedPrompterData : song.prompter_data;

  const syncedLyricTime = (Number(state.currentTimeSec) || 0) + lyricReferencePreRollSec;
  const rawBeatTimes = Array.isArray(effectivePd?.beatTimes)
    ? effectivePd.beatTimes.map((t: number) => Number(t) + lyricReferencePreRollSec)
    : undefined;

  return {
    songId: song.id || null,
    title: song.title || 'TANDU STAGE',
    lyrics: normalizeLyricsForVisualizer(effectivePd?.lyrics),
    settings: effectivePd?.lyric_settings,
    bpm: Number(effectivePd?.bpm) || 120,
    firstBeatOffset: (Number(effectivePd?.firstBeatOffset) || 0) + lyricReferencePreRollSec,
    beatTimes: rawBeatTimes,
    background: effectivePd?.background,
    mediaTimeSec: syncedLyricTime,
    isPlaying: Boolean(state.isPlaying),
    isBlackout: Boolean(state.isBlackout),
    playbackRate: state.playbackRate ?? 1,
    sentAtWallMs: nowWall,
  };
}

function isTauriEnvironment(): boolean {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

export interface UseStageProjectorManagerOptions {
  currentSong: any | null;
  isPlaying: boolean;
  /** Devuelve el tiempo visual exacto de la canción (en segundos, relativo al Compás 1; negativo en Pre-Roll). */
  getLiveVisualTimeSec: () => number;
  /** Callback ejecutado por el reloj de Worker incluso si la ventana principal está minimizada/oculta. */
  onBackgroundTransportTick?: () => void;
  enabled?: boolean;
}

export function useStageProjectorManager(options: UseStageProjectorManagerOptions) {
  const {
    currentSong,
    isPlaying,
    getLiveVisualTimeSec,
    onBackgroundTransportTick,
    enabled = true,
  } = options;

  const [displays, setDisplays] = useState<DetectedStageDisplay[]>([]);
  const [selectedDisplayId, setSelectedDisplayId] = useState<string>('');
  const [isExtendedHint, setIsExtendedHint] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return Boolean((window.screen as any)?.isExtended);
  });
  const [windowMgmtPermission, setWindowMgmtPermission] = useState<
    'granted' | 'prompt' | 'denied' | 'unsupported'
  >('prompt');
  const [isProjectorConnected, setIsProjectorConnected] = useState<boolean>(false);
  const [projectorResolution, setProjectorResolution] = useState<string>('');
  const [isBlackout, setIsBlackout] = useState<boolean>(false);
  const [projectorError, setProjectorError] = useState<string | null>(null);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const popupRef = useRef<Window | null>(null);
  const tauriWinRef = useRef<WebviewWindow | null>(null);
  const screenDetailsRef = useRef<any>(null);
  const lastHeartbeatAtRef = useRef<number>(0);

  const currentSongRef = useRef<any | null>(currentSong);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const isBlackoutRef = useRef<boolean>(isBlackout);
  const getLiveVisualTimeSecRef = useRef(getLiveVisualTimeSec);
  const onBackgroundTickRef = useRef(onBackgroundTransportTick);

  currentSongRef.current = currentSong;
  isPlayingRef.current = isPlaying;
  isBlackoutRef.current = isBlackout;
  getLiveVisualTimeSecRef.current = getLiveVisualTimeSec;
  onBackgroundTickRef.current = onBackgroundTransportTick;

  const persistSnapshot = useCallback((payload: ProjectorSongPayload) => {
    try {
      localStorage.setItem(PROJECTOR_STORAGE_SNAPSHOT_KEY, JSON.stringify(payload));
    } catch {}
  }, []);

  const dispatchMessage = useCallback(
    (msg: ProjectorWireMessage, persistPayload?: ProjectorSongPayload) => {
      if (persistPayload) {
        persistSnapshot(persistPayload);
      }
      if (channelRef.current) {
        try {
          channelRef.current.postMessage(msg);
        } catch {}
      }
      if (popupRef.current && !popupRef.current.closed) {
        try {
          popupRef.current.postMessage(msg, window.location.origin);
        } catch {}
      }
      if (isTauriEnvironment()) {
        emit(PROJECTOR_TAURI_EVENT, msg).catch(() => {});
      }
    },
    [persistSnapshot]
  );

  const syncFullState = useCallback(
    (kind: 'PROJECTOR_FULL_STATE' | 'PROJECTOR_LOAD_SONG' = 'PROJECTOR_FULL_STATE') => {
      const payload = buildProjectorSongPayload(currentSongRef.current, {
        currentTimeSec: getLiveVisualTimeSecRef.current(),
        isPlaying: isPlayingRef.current,
        isBlackout: isBlackoutRef.current,
      });
      dispatchMessage({ type: kind, payload }, payload);
    },
    [dispatchMessage]
  );

  const syncClockNow = useCallback(
    (overrideVisualSec?: number) => {
      const song = currentSongRef.current;
      const { lyricReferencePreRollSec } = resolveLyricsTimeMapping(song);
      const visualSec =
        typeof overrideVisualSec === 'number' && Number.isFinite(overrideVisualSec)
          ? overrideVisualSec
          : getLiveVisualTimeSecRef.current();
      const mediaTimeSec = (Number(visualSec) || 0) + lyricReferencePreRollSec;
      const msg: ProjectorWireMessage = {
        type: 'PROJECTOR_CLOCK_SYNC',
        payload: {
          songId: song?.id || null,
          mediaTimeSec,
          isPlaying: isPlayingRef.current,
          isBlackout: isBlackoutRef.current,
          playbackRate: 1,
          sentAtWallMs: computeWallClockNowMs(),
        },
      };
      dispatchMessage(msg);
    },
    [dispatchMessage]
  );

  const applyDetectedDisplays = useCallback((list: DetectedStageDisplay[]) => {
    setDisplays(list);
    setSelectedDisplayId((prev) => {
      if (prev && list.some((d) => d.id === prev)) return prev;
      const firstExternal = list.find((d) => d.isExternal);
      return firstExternal?.id || list[0]?.id || '';
    });
  }, []);

  const readDisplaysFromScreenDetails = useCallback(
    (details: any) => {
      if (!details || !Array.isArray(details.screens)) return;
      const mapped: DetectedStageDisplay[] = details.screens.map((scr: any, idx: number) => {
        const isPrimary = Boolean(scr.isPrimary);
        const labelBase =
          typeof scr.label === 'string' && scr.label.trim().length > 0
            ? scr.label.trim()
            : isPrimary
            ? 'Pantalla Principal'
            : `Pantalla Externa ${idx + 1}`;
        return {
          id: `wm-${idx}-${labelBase}-${scr.width}x${scr.height}`,
          label: labelBase,
          isPrimary,
          isExternal: !isPrimary,
          availLeft: Number(scr.availLeft ?? scr.left ?? 0),
          availTop: Number(scr.availTop ?? scr.top ?? 0),
          availWidth: Number(scr.availWidth ?? scr.width ?? 1280),
          availHeight: Number(scr.availHeight ?? scr.height ?? 720),
          width: Number(scr.width ?? 1920),
          height: Number(scr.height ?? 1080),
          source: 'window_management',
        };
      });
      setIsExtendedHint(mapped.some((d) => d.isExternal) || Boolean((window.screen as any)?.isExtended));
      applyDetectedDisplays(mapped);
    },
    [applyDetectedDisplays]
  );

  const detectDisplays = useCallback(
    async (fromUserGesture = false): Promise<DetectedStageDisplay[]> => {
      setProjectorError(null);

      // 1. Tauri v2 Desktop Monitors
      if (isTauriEnvironment()) {
        try {
          const [monitors, primary] = await Promise.all([
            availableMonitors(),
            primaryMonitor(),
          ]);
          const mapped: DetectedStageDisplay[] = monitors.map((m, idx) => {
            const scale = m.scaleFactor || 1;
            const pos = m.position.toLogical(scale);
            const sz = m.size.toLogical(scale);
            const workPos = m.workArea.position.toLogical(scale);
            const workSz = m.workArea.size.toLogical(scale);
            const isPrimary = primary
              ? primary.name === m.name &&
                primary.position.x === m.position.x &&
                primary.position.y === m.position.y
              : idx === 0;
            return {
              id: `tauri-${idx}-${m.name || 'display'}-${m.size.width}x${m.size.height}`,
              label: m.name || (isPrimary ? 'Monitor Principal' : `HDMI / Pantalla ${idx + 1}`),
              isPrimary,
              isExternal: !isPrimary,
              availLeft: Math.round(workPos.x ?? pos.x),
              availTop: Math.round(workPos.y ?? pos.y),
              availWidth: Math.round(workSz.width ?? sz.width),
              availHeight: Math.round(workSz.height ?? sz.height),
              width: Math.round(sz.width),
              height: Math.round(sz.height),
              source: 'tauri',
            };
          });
          setIsExtendedHint(mapped.some((d) => d.isExternal));
          applyDetectedDisplays(mapped);
          return mapped;
        } catch (err) {
          console.warn('[Projector] Error enumerando monitores Tauri:', err);
        }
      }

      // 2. Chromium / Edge Window Management API (getScreenDetails)
      const winAny = window as any;
      if (typeof winAny.getScreenDetails === 'function') {
        try {
          let canCall = fromUserGesture;
          if (!canCall && navigator.permissions?.query) {
            try {
              const perm = await navigator.permissions.query({
                name: 'window-management' as PermissionName,
              });
              setWindowMgmtPermission(perm.state as any);
              canCall = perm.state === 'granted';
            } catch {}
          }

          if (canCall) {
            const details = await winAny.getScreenDetails();
            screenDetailsRef.current = details;
            setWindowMgmtPermission('granted');
            details.onscreenschange = () => readDisplaysFromScreenDetails(details);
            readDisplaysFromScreenDetails(details);
            return (details.screens || []).map((scr: any, idx: number) => ({
              id: `wm-${idx}-${scr.label || 'display'}-${scr.width}x${scr.height}`,
              label: scr.label || (scr.isPrimary ? 'Pantalla Principal' : `Pantalla Externa ${idx + 1}`),
              isPrimary: Boolean(scr.isPrimary),
              isExternal: !scr.isPrimary,
              availLeft: Number(scr.availLeft ?? scr.left ?? 0),
              availTop: Number(scr.availTop ?? scr.top ?? 0),
              availWidth: Number(scr.availWidth ?? scr.width ?? 1280),
              availHeight: Number(scr.availHeight ?? scr.height ?? 720),
              width: Number(scr.width ?? 1920),
              height: Number(scr.height ?? 1080),
              source: 'window_management' as const,
            }));
          }
        } catch (err: any) {
          if (err?.name === 'NotAllowedError') {
            setWindowMgmtPermission('denied');
          }
        }
      } else {
        setWindowMgmtPermission('unsupported');
      }

      // 3. Fallback estándar del navegador
      const scr: any = window.screen;
      const extended = Boolean(scr?.isExtended);
      setIsExtendedHint(extended);
      const fallback: DetectedStageDisplay[] = [
        {
          id: 'fallback-primary',
          label: extended
            ? 'Pantalla Principal (Concede permiso para elegir HDMI)'
            : 'Pantalla Principal (Ventana)',
          isPrimary: true,
          isExternal: false,
          availLeft: Number(scr?.availLeft ?? 0),
          availTop: Number(scr?.availTop ?? 0),
          availWidth: Number(scr?.availWidth ?? 1280),
          availHeight: Number(scr?.availHeight ?? 720),
          width: Number(scr?.width ?? 1280),
          height: Number(scr?.height ?? 720),
          source: 'fallback_screen',
        },
      ];
      applyDetectedDisplays(fallback);
      return fallback;
    },
    [applyDetectedDisplays, readDisplaysFromScreenDetails]
  );

  // Configurar canales de escucha + detección silenciosa inicial
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(PROJECTOR_CHANNEL_NAME);
      channelRef.current = ch;
    }

    const handleIncomingMessage = (data: ProjectorWireMessage | null | undefined) => {
      if (!data || typeof data !== 'object') return;
      if (data.type === 'PROJECTOR_HELLO') {
        lastHeartbeatAtRef.current = Date.now();
        setIsProjectorConnected(true);
        if (data.payload?.width && data.payload?.height) {
          setProjectorResolution(`${data.payload.width}×${data.payload.height}`);
        }
        // Responder al instante con estado completo aunque la canción esté en pausa
        syncFullState('PROJECTOR_FULL_STATE');
      } else if (data.type === 'PROJECTOR_HEARTBEAT') {
        lastHeartbeatAtRef.current = Date.now();
        setIsProjectorConnected(true);
        if (data.payload?.width && data.payload?.height) {
          setProjectorResolution(`${data.payload.width}×${data.payload.height}`);
        }
      } else if (data.type === 'PROJECTOR_BYE') {
        setIsProjectorConnected(false);
        setProjectorResolution('');
      }
    };

    if (ch) {
      ch.onmessage = (ev) => handleIncomingMessage(ev.data as ProjectorWireMessage);
    }

    const onWindowMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      handleIncomingMessage(ev.data as ProjectorWireMessage);
    };
    window.addEventListener('message', onWindowMessage);

    let unlistenTauri: (() => void) | null = null;
    if (isTauriEnvironment()) {
      listen<ProjectorWireMessage>(PROJECTOR_TAURI_EVENT, (ev) => {
        handleIncomingMessage(ev.payload);
      })
        .then((fn) => {
          unlistenTauri = fn;
        })
        .catch(() => {});
    }

    // Watchdog de conexión del proyector
    const watchdog = window.setInterval(() => {
      if (popupRef.current && popupRef.current.closed) {
        popupRef.current = null;
        setIsProjectorConnected(false);
        setProjectorResolution('');
        return;
      }
      if (
        lastHeartbeatAtRef.current > 0 &&
        Date.now() - lastHeartbeatAtRef.current > 6500
      ) {
        setIsProjectorConnected(false);
      }
    }, 2000);

    // Escuchar cambios físicos de pantalla (conexión/desconexión HDMI)
    const scrAny: any = window.screen;
    const onScreenChange = () => {
      setIsExtendedHint(Boolean(scrAny?.isExtended));
      void detectDisplays(false);
    };
    if (scrAny && typeof scrAny.addEventListener === 'function') {
      scrAny.addEventListener('change', onScreenChange);
    }

    void detectDisplays(false);

    return () => {
      window.clearInterval(watchdog);
      window.removeEventListener('message', onWindowMessage);
      if (scrAny && typeof scrAny.removeEventListener === 'function') {
        scrAny.removeEventListener('change', onScreenChange);
      }
      if (unlistenTauri) unlistenTauri();
      if (ch) ch.close();
      channelRef.current = null;
    };
  }, [enabled, detectDisplays, syncFullState]);

  // Sincronizar automáticamente cuando cambia la canción, letras, background, arreglo o blackout
  useEffect(() => {
    if (!enabled) return;
    syncFullState('PROJECTOR_LOAD_SONG');
  }, [
    enabled,
    currentSong?.id,
    currentSong?.title,
    currentSong?.prompter_data?.lyrics,
    currentSong?.prompter_data?.lyric_settings,
    currentSong?.prompter_data?.background,
    currentSong?.prompter_data?.bpm,
    currentSong?.prompter_data?.firstBeatOffset,
    currentSong?.prompter_data?.beatTimes,
    currentSong?.prompter_data?.arrangement,
    currentSong?.prompter_data?.sections,
    isBlackout,
    syncFullState,
  ]);

  // Sincronizar cambios discretos de Play/Pause inmediatamente
  useEffect(() => {
    if (!enabled) return;
    syncClockNow();
  }, [enabled, isPlaying, syncClockNow]);

  // Web Worker de reloj inmune a background throttling cuando la consola pierde el foco o se minimiza
  useEffect(() => {
    if (!enabled || !isPlaying || typeof Worker === 'undefined') return;

    let worker: Worker | null = null;
    let blobUrl: string | null = null;

    try {
      const code =
        'let t=null;onmessage=function(e){if(e.data==="start"){if(t)clearInterval(t);t=setInterval(function(){postMessage("tick");},350);}else if(e.data==="stop"){if(t)clearInterval(t);t=null;}};';
      blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
      worker = new Worker(blobUrl);
      worker.onmessage = () => {
        onBackgroundTickRef.current?.();
        syncClockNow();
      };
      worker.postMessage('start');
    } catch {
      const fallbackTimer = window.setInterval(() => {
        onBackgroundTickRef.current?.();
        syncClockNow();
      }, 350);
      return () => window.clearInterval(fallbackTimer);
    }

    return () => {
      if (worker) {
        try {
          worker.postMessage('stop');
          worker.terminate();
        } catch {}
      }
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [enabled, isPlaying, syncClockNow]);

  const launchOrInjectProjector = useCallback(
    async (explicitDisplayId?: string) => {
      setProjectorError(null);
      const targetId = explicitDisplayId || selectedDisplayId;
      const targetDisplay =
        displays.find((d) => d.id === targetId) ||
        displays.find((d) => d.isExternal) ||
        displays[0] ||
        null;

      // Persistir snapshot antes de abrir para que la ventana hija dibuje en 0 ms
      const snapshotPayload = buildProjectorSongPayload(currentSongRef.current, {
        currentTimeSec: getLiveVisualTimeSecRef.current(),
        isPlaying: isPlayingRef.current,
        isBlackout: isBlackoutRef.current,
      });
      persistSnapshot(snapshotPayload);

      // RUTA A: Tauri v2 Desktop (Inyección nativa directa sin bordes en el monitor HDMI)
      if (isTauriEnvironment()) {
        try {
          const freshMonitors = await detectDisplays(false);
          const chosen =
            freshMonitors.find((d) => d.id === targetId) ||
            freshMonitors.find((d) => d.isExternal) ||
            freshMonitors[0];

          const existing = await WebviewWindow.getByLabel(PROJECTOR_WINDOW_LABEL);
          if (existing) {
            tauriWinRef.current = existing;
            if (chosen) {
              await existing.setFullscreen(false).catch(() => {});
              await existing
                .setPosition(new LogicalPosition(chosen.availLeft, chosen.availTop))
                .catch(() => {});
              await existing
                .setSize(new LogicalSize(chosen.width, chosen.height))
                .catch(() => {});
            }
            await existing.setDecorations(false).catch(() => {});
            await existing.setFullscreen(true).catch(() => {});
            await existing.show().catch(() => {});
            syncFullState('PROJECTOR_FULL_STATE');
            return;
          }

          const win = new WebviewWindow(PROJECTOR_WINDOW_LABEL, {
            url: '/projector',
            title: 'TANDU STAGE — Proyector HDMI',
            x: chosen ? chosen.availLeft : 0,
            y: chosen ? chosen.availTop : 0,
            width: chosen ? chosen.width : 1280,
            height: chosen ? chosen.height : 720,
            decorations: false,
            fullscreen: true,
            focus: false,
          });
          tauriWinRef.current = win;
          win.once('tauri://created', () => {
            setIsProjectorConnected(true);
            syncFullState('PROJECTOR_FULL_STATE');
          });
          win.once('tauri://error', (err) => {
            console.warn('[Projector] Error creando WebviewWindow Tauri:', err);
            setProjectorError('No se pudo abrir la ventana HDMI nativa.');
          });
          return;
        } catch (err: any) {
          console.warn('[Projector] Fallback desde Tauri window API:', err);
        }
      }

      // RUTA B: Navegador (Chrome / Edge) — Abrir síncronamente dentro del gesto de clic
      const left = targetDisplay ? Math.round(targetDisplay.availLeft) : 0;
      const top = targetDisplay ? Math.round(targetDisplay.availTop) : 0;
      const width = targetDisplay ? Math.max(800, Math.round(targetDisplay.availWidth)) : 1280;
      const height = targetDisplay ? Math.max(600, Math.round(targetDisplay.availHeight)) : 720;

      const features = `left=${left},top=${top},width=${width},height=${height},menubar=no,toolbar=no,location=no,status=no,resizable=yes`;
      const opened = window.open('/projector', 'TanduStageProjector', features);
      if (!opened) {
        setProjectorError(
          'El navegador bloqueó la ventana emergente. Permite ventanas emergentes para TANDU.'
        );
        return;
      }

      popupRef.current = opened;
      setIsProjectorConnected(true);

      // Si aún no teníamos permiso de Window Management API, pedirlo ahora tras abrir la ventana
      let resolvedDisplay = targetDisplay;
      if (
        (!resolvedDisplay || !resolvedDisplay.isExternal) &&
        typeof (window as any).getScreenDetails === 'function'
      ) {
        const fresh = await detectDisplays(true);
        const ext = fresh.find((d) => d.id === targetId) || fresh.find((d) => d.isExternal);
        if (ext) {
          resolvedDisplay = ext;
          try {
            opened.moveTo(ext.availLeft, ext.availTop);
            opened.resizeTo(ext.availWidth, ext.availHeight);
          } catch {}
        }
      }

      window.setTimeout(() => {
        syncFullState('PROJECTOR_FULL_STATE');
        if (resolvedDisplay?.isExternal) {
          dispatchMessage({
            type: 'PROJECTOR_ENTER_FULLSCREEN',
            payload: {
              targetScreenLabel: resolvedDisplay.label,
              displayId: resolvedDisplay.id,
            },
          });
        }
      }, 150);
    },
    [
      selectedDisplayId,
      displays,
      persistSnapshot,
      detectDisplays,
      syncFullState,
      dispatchMessage,
    ]
  );

  const closeProjector = useCallback(async () => {
    if (popupRef.current && !popupRef.current.closed) {
      try {
        popupRef.current.close();
      } catch {}
    }
    popupRef.current = null;

    if (isTauriEnvironment()) {
      try {
        const existing =
          tauriWinRef.current || (await WebviewWindow.getByLabel(PROJECTOR_WINDOW_LABEL));
        if (existing) {
          await existing.close();
        }
      } catch {}
      tauriWinRef.current = null;
    }

    setIsProjectorConnected(false);
    setProjectorResolution('');
  }, []);

  const toggleBlackout = useCallback(
    (forceNext?: boolean) => {
      setIsBlackout((prev) => {
        const next = typeof forceNext === 'boolean' ? forceNext : !prev;
        isBlackoutRef.current = next;
        dispatchMessage({
          type: 'PROJECTOR_BLACKOUT',
          payload: { isBlackout: next, sentAtWallMs: computeWallClockNowMs() },
        });
        const full = buildProjectorSongPayload(currentSongRef.current, {
          currentTimeSec: getLiveVisualTimeSecRef.current(),
          isPlaying: isPlayingRef.current,
          isBlackout: next,
        });
        persistSnapshot(full);
        return next;
      });
    },
    [dispatchMessage, persistSnapshot]
  );

  const externalDisplay = displays.find((d) => d.isExternal) || null;
  const selectedDisplay = displays.find((d) => d.id === selectedDisplayId) || externalDisplay || displays[0] || null;

  return {
    displays,
    selectedDisplayId,
    setSelectedDisplayId,
    selectedDisplay,
    externalDisplay,
    hasExternalDisplay: Boolean(externalDisplay) || isExtendedHint,
    isExtendedHint,
    windowMgmtPermission,
    isProjectorConnected,
    projectorResolution,
    isBlackout,
    projectorError,
    detectDisplays,
    launchOrInjectProjector,
    closeProjector,
    toggleBlackout,
    syncClockNow,
    syncFullState,
  };
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
export const PROJECTOR_DISPLAY_SETTINGS_KEY = 'tandu_projector_display_settings_v1';
export const PROJECTOR_REALTIME_CHANNEL = 'tandu_stage_projector_wireless';
export const PROJECTOR_WINDOW_LABEL = 'stage-projector';

export type ProjectorDisplayMode = 'audience' | 'stage_confidence' | 'lower_third';
export type ProjectorCurtainMode = 'none' | 'blackout' | 'standby_logo' | 'test_pattern';

export interface ProjectorDisplaySettings {
  displayMode: ProjectorDisplayMode;
  fontScale: number;
  verticalOffset: number;
  overscanMarginPct: number;
  showIntroCountdown: boolean;
  showStandbyTitle: boolean;
  lowerThirdBgMode: 'transparent' | 'chroma_green' | 'dark_pill';
  mirrorHorizontal: boolean;
  wirelessBridgeEnabled: boolean;
}

export const DEFAULT_PROJECTOR_DISPLAY_SETTINGS: ProjectorDisplaySettings = {
  displayMode: 'audience',
  fontScale: 1,
  verticalOffset: 0,
  overscanMarginPct: 0,
  showIntroCountdown: false,
  showStandbyTitle: true,
  lowerThirdBgMode: 'dark_pill',
  mirrorHorizontal: false,
  wirelessBridgeEnabled: false,
};

export interface ManualProjectedLine {
  id: string;
  text: string;
  nextText?: string;
  sectionName?: string;
}

export interface SongLyricsReadiness {
  status: 'ready' | 'unplaced_only' | 'empty';
  totalLines: number;
  syncedLines: number;
  unplacedLines: number;
  firstEntrySec: number | null;
  manualCandidates: ManualProjectedLine[];
}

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

export interface ProjectorSectionCue {
  id?: string;
  name: string;
  startTime: number;
  endTime?: number;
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
  sections?: ProjectorSectionCue[];
  mediaTimeSec: number;
  isPlaying: boolean;
  isBlackout: boolean;
  curtainMode?: ProjectorCurtainMode;
  isFrozen?: boolean;
  displaySettings?: ProjectorDisplaySettings;
  manualLine?: ManualProjectedLine | null;
  readinessStatus?: SongLyricsReadiness['status'];
  playbackRate?: number;
  sentAtWallMs: number;
}

export interface ProjectorClockPayload {
  songId: string | null;
  mediaTimeSec: number;
  isPlaying: boolean;
  isBlackout: boolean;
  currentSectionName?: string;
  playbackRate?: number;
  sentAtWallMs: number;
}

export type ProjectorWireMessage =
  | { type: 'PROJECTOR_FULL_STATE'; payload: ProjectorSongPayload }
  | { type: 'PROJECTOR_LOAD_SONG'; payload: ProjectorSongPayload }
  | { type: 'PROJECTOR_CLOCK_SYNC'; payload: ProjectorClockPayload }
  | { type: 'PROJECTOR_BLACKOUT'; payload: { isBlackout: boolean; sentAtWallMs: number } }
  | { type: 'PROJECTOR_CURTAIN'; payload: { curtainMode: ProjectorCurtainMode; sentAtWallMs: number } }
  | { type: 'PROJECTOR_FREEZE'; payload: { isFrozen: boolean; sentAtWallMs: number } }
  | {
      type: 'PROJECTOR_DISPLAY_SETTINGS';
      payload: { settings: ProjectorDisplaySettings; sentAtWallMs: number };
    }
  | {
      type: 'PROJECTOR_MANUAL_LINE';
      payload: { manualLine: ManualProjectedLine | null; sentAtWallMs: number };
    }
  | {
      type: 'PROJECTOR_ENTER_FULLSCREEN';
      payload?: { targetScreenLabel?: string; displayId?: string };
    }
  | {
      type: 'PROJECTOR_HELLO';
      payload?: { width?: number; height?: number; isFullscreen?: boolean; songId?: string | null };
    }
  | {
      type: 'PROJECTOR_HEARTBEAT';
      payload?: { width?: number; height?: number; isFullscreen?: boolean; songId?: string | null };
    }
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

export function analyzeSongLyricsReadiness(song: any | null): SongLyricsReadiness {
  if (!song) {
    return {
      status: 'empty',
      totalLines: 0,
      syncedLines: 0,
      unplacedLines: 0,
      firstEntrySec: null,
      manualCandidates: [],
    };
  }

  const { lyricReferencePreRollSec } = resolveLyricsTimeMapping(song);
  const compiled = compileLiveArrangement(
    song,
    resolveSourceMusicDurationSec(song),
    lyricReferencePreRollSec
  );
  const effectivePd = compiled.isActive ? compiled.projectedPrompterData : song.prompter_data;

  const candidates = normalizeLyricsForVisualizer(effectivePd?.lyrics);
  if (candidates.length === 0) {
    const fallbackText =
      typeof song.lyrics === 'string'
        ? song.lyrics
        : typeof effectivePd?.text === 'string'
          ? effectivePd.text
          : '';
    const textLines = fallbackText
      .split(/\r?\n/)
      .map((l: string) => l.trim())
      .filter((l: string) => l.length > 0);
    if (textLines.length === 0) {
      return {
        status: 'empty',
        totalLines: 0,
        syncedLines: 0,
        unplacedLines: 0,
        firstEntrySec: null,
        manualCandidates: [],
      };
    }
    const manualCandidates: ManualProjectedLine[] = textLines.map((txt: string, i: number) => ({
      id: `text-line-${i}`,
      text: txt,
      nextText: textLines[i + 1],
    }));
    return {
      status: 'unplaced_only',
      totalLines: textLines.length,
      syncedLines: 0,
      unplacedLines: textLines.length,
      firstEntrySec: null,
      manualCandidates,
    };
  }

  const hasExplicitlyPlaced = candidates.some((l) => l.placed !== false);
  const hasDistinctUnplacedTimestamps = !hasExplicitlyPlaced && candidates.some((l) => l.startMs > 500);
  const synced = hasExplicitlyPlaced
    ? candidates.filter((l) => l.placed !== false)
    : hasDistinctUnplacedTimestamps
      ? candidates
      : [];

  const syncedIds = new Set(synced.map((l) => l.id));
  const unplacedCount = candidates.filter((l) => !syncedIds.has(l.id)).length;
  const firstEntrySec =
    synced.length > 0
      ? Math.max(0, Math.min(...synced.map((l) => Number(l.startMs) || 0)) / 1000)
      : null;

  const orderedForManual =
    synced.length > 0 ? [...synced].sort((a, b) => a.startMs - b.startMs) : candidates;
  const nonEmptyLines = orderedForManual.filter((l) => l.text && l.text.trim().length > 0);
  const manualCandidates: ManualProjectedLine[] = nonEmptyLines.map((line, i) => ({
    id: line.id,
    text: line.text.trim(),
    nextText: nonEmptyLines[i + 1]?.text?.trim(),
  }));

  const status: SongLyricsReadiness['status'] =
    synced.length > 0 ? 'ready' : candidates.length > 0 ? 'unplaced_only' : 'empty';

  return {
    status,
    totalLines: candidates.length,
    syncedLines: synced.length,
    unplacedLines: unplacedCount,
    firstEntrySec,
    manualCandidates,
  };
}

export function loadSavedProjectorDisplaySettings(): ProjectorDisplaySettings {
  if (typeof window === 'undefined') return { ...DEFAULT_PROJECTOR_DISPLAY_SETTINGS };
  try {
    const raw = window.localStorage.getItem(PROJECTOR_DISPLAY_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_PROJECTOR_DISPLAY_SETTINGS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PROJECTOR_DISPLAY_SETTINGS };
    return {
      ...DEFAULT_PROJECTOR_DISPLAY_SETTINGS,
      ...parsed,
      displayMode:
        parsed.displayMode === 'stage_confidence' || parsed.displayMode === 'lower_third'
          ? parsed.displayMode
          : 'audience',
      fontScale:
        typeof parsed.fontScale === 'number' && Number.isFinite(parsed.fontScale)
          ? Math.max(0.7, Math.min(1.5, parsed.fontScale))
          : DEFAULT_PROJECTOR_DISPLAY_SETTINGS.fontScale,
      verticalOffset:
        typeof parsed.verticalOffset === 'number' && Number.isFinite(parsed.verticalOffset)
          ? Math.max(-0.25, Math.min(0.25, parsed.verticalOffset))
          : DEFAULT_PROJECTOR_DISPLAY_SETTINGS.verticalOffset,
      overscanMarginPct:
        typeof parsed.overscanMarginPct === 'number' && Number.isFinite(parsed.overscanMarginPct)
          ? Math.max(0, Math.min(12, parsed.overscanMarginPct))
          : DEFAULT_PROJECTOR_DISPLAY_SETTINGS.overscanMarginPct,
      lowerThirdBgMode:
        parsed.lowerThirdBgMode === 'transparent' || parsed.lowerThirdBgMode === 'chroma_green'
          ? parsed.lowerThirdBgMode
          : 'dark_pill',
    };
  } catch {
    return { ...DEFAULT_PROJECTOR_DISPLAY_SETTINGS };
  }
}

export function buildProjectorSongPayload(
  song: any | null,
  state: {
    currentTimeSec: number;
    isPlaying: boolean;
    isBlackout: boolean;
    playbackRate?: number;
    curtainMode?: ProjectorCurtainMode;
    isFrozen?: boolean;
    displaySettings?: ProjectorDisplaySettings;
    manualLine?: ManualProjectedLine | null;
  }
): ProjectorSongPayload {
  const nowWall = computeWallClockNowMs();
  const effectiveCurtain: ProjectorCurtainMode =
    state.curtainMode ?? (state.isBlackout ? 'blackout' : 'none');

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
      curtainMode: effectiveCurtain,
      isFrozen: Boolean(state.isFrozen),
      displaySettings: state.displaySettings,
      manualLine: state.manualLine ?? null,
      readinessStatus: 'empty',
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
  const rawSections = Array.isArray(effectivePd?.sections)
    ? effectivePd.sections.map((s: any) => ({
        id: s.id,
        name: String(s.name || 'Sección'),
        startTime: Number(s.startTime) || 0,
        endTime: typeof s.endTime === 'number' ? s.endTime : undefined,
      }))
    : undefined;
  const readiness = analyzeSongLyricsReadiness(song);

  return {
    songId: song.id || null,
    title: song.title || 'TANDU STAGE',
    lyrics: normalizeLyricsForVisualizer(effectivePd?.lyrics),
    settings: effectivePd?.lyric_settings,
    bpm: Number(effectivePd?.bpm) || 120,
    firstBeatOffset: (Number(effectivePd?.firstBeatOffset) || 0) + lyricReferencePreRollSec,
    beatTimes: rawBeatTimes,
    background: effectivePd?.background,
    sections: rawSections,
    mediaTimeSec: syncedLyricTime,
    isPlaying: Boolean(state.isPlaying),
    isBlackout: Boolean(state.isBlackout),
    curtainMode: effectiveCurtain,
    isFrozen: Boolean(state.isFrozen),
    displaySettings: state.displaySettings,
    manualLine: state.manualLine ?? null,
    readinessStatus: readiness.status,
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
  currentSectionName?: string;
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
    currentSectionName,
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
  const [isProjectorFullscreen, setIsProjectorFullscreen] = useState<boolean>(false);
  const [projectorResolution, setProjectorResolution] = useState<string>('');
  const [isBlackout, setIsBlackout] = useState<boolean>(false);
  const [curtainMode, setCurtainMode] = useState<ProjectorCurtainMode>('none');
  const [isFrozen, setIsFrozen] = useState<boolean>(false);
  const [displaySettings, setDisplaySettings] = useState<ProjectorDisplaySettings>(
    loadSavedProjectorDisplaySettings
  );
  const [manualLine, setManualLine] = useState<ManualProjectedLine | null>(null);
  const [wirelessStatus, setWirelessStatus] = useState<'off' | 'connecting' | 'ready'>('off');
  const [projectorError, setProjectorError] = useState<string | null>(null);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const realtimeChannelRef = useRef<any>(null);
  const lastWirelessClockSentAtRef = useRef<number>(0);
  const popupRef = useRef<Window | null>(null);
  const tauriWinRef = useRef<WebviewWindow | null>(null);
  const screenDetailsRef = useRef<any>(null);
  const lastHeartbeatAtRef = useRef<number>(0);

  const currentSongRef = useRef<any | null>(currentSong);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const currentSectionNameRef = useRef<string | undefined>(currentSectionName);
  const isBlackoutRef = useRef<boolean>(isBlackout);
  const curtainModeRef = useRef<ProjectorCurtainMode>(curtainMode);
  const isFrozenRef = useRef<boolean>(isFrozen);
  const displaySettingsRef = useRef<ProjectorDisplaySettings>(displaySettings);
  const manualLineRef = useRef<ManualProjectedLine | null>(manualLine);
  const getLiveVisualTimeSecRef = useRef(getLiveVisualTimeSec);
  const onBackgroundTickRef = useRef(onBackgroundTransportTick);

  currentSongRef.current = currentSong;
  isPlayingRef.current = isPlaying;
  currentSectionNameRef.current = currentSectionName;
  isBlackoutRef.current = isBlackout;
  curtainModeRef.current = curtainMode;
  isFrozenRef.current = isFrozen;
  displaySettingsRef.current = displaySettings;
  manualLineRef.current = manualLine;
  getLiveVisualTimeSecRef.current = getLiveVisualTimeSec;
  onBackgroundTickRef.current = onBackgroundTransportTick;

  const lyricsReadiness = useMemo(
    () => analyzeSongLyricsReadiness(currentSong),
    [
      currentSong?.id,
      currentSong?.title,
      currentSong?.lyrics,
      currentSong?.prompter_data?.lyrics,
      currentSong?.prompter_data?.arrangement,
      currentSong?.prompter_data?.sections,
      currentSong?.prompter_data?.bpm,
      currentSong?.prompter_data?.firstBeatOffset,
    ]
  );

  const buildCurrentFullPayload = useCallback(
    (overrides?: {
      isBlackout?: boolean;
      curtainMode?: ProjectorCurtainMode;
      isFrozen?: boolean;
      displaySettings?: ProjectorDisplaySettings;
      manualLine?: ManualProjectedLine | null;
    }) => {
      return buildProjectorSongPayload(currentSongRef.current, {
        currentTimeSec: getLiveVisualTimeSecRef.current(),
        isPlaying: isPlayingRef.current,
        isBlackout: overrides?.isBlackout ?? isBlackoutRef.current,
        curtainMode: overrides?.curtainMode ?? curtainModeRef.current,
        isFrozen: overrides?.isFrozen ?? isFrozenRef.current,
        displaySettings: overrides?.displaySettings ?? displaySettingsRef.current,
        manualLine:
          overrides && 'manualLine' in overrides ? overrides.manualLine : manualLineRef.current,
      });
    },
    []
  );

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
      if (realtimeChannelRef.current && displaySettingsRef.current.wirelessBridgeEnabled) {
        const now = Date.now();
        const isHighFreqClock = msg.type === 'PROJECTOR_CLOCK_SYNC';
        if (!isHighFreqClock || now - lastWirelessClockSentAtRef.current >= 900) {
          if (isHighFreqClock) lastWirelessClockSentAtRef.current = now;
          try {
            realtimeChannelRef.current.send({
              type: 'broadcast',
              event: 'projector-msg',
              payload: msg,
            });
          } catch {}
        }
      }
    },
    [persistSnapshot]
  );

  const syncFullState = useCallback(
    (kind: 'PROJECTOR_FULL_STATE' | 'PROJECTOR_LOAD_SONG' = 'PROJECTOR_FULL_STATE') => {
      const payload = buildCurrentFullPayload();
      dispatchMessage({ type: kind, payload }, payload);
    },
    [buildCurrentFullPayload, dispatchMessage]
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
          currentSectionName: currentSectionNameRef.current,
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
            const toLogicalPoint = (pt: any, fallback: { x: number; y: number }) =>
              pt && typeof pt.toLogical === 'function' ? pt.toLogical(scale) : pt || fallback;
            const toLogicalSize = (s: any, fallback: { width: number; height: number }) =>
              s && typeof s.toLogical === 'function' ? s.toLogical(scale) : s || fallback;

            const pos = toLogicalPoint(m.position, { x: 0, y: 0 });
            const sz = toLogicalSize(m.size, { width: 1280, height: 720 });
            const workPos = toLogicalPoint(m.workArea?.position, pos);
            const workSz = toLogicalSize(m.workArea?.size, sz);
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
              availLeft: Math.round(workPos.x ?? pos.x ?? 0),
              availTop: Math.round(workPos.y ?? pos.y ?? 0),
              availWidth: Math.round(workSz.width ?? sz.width ?? 1280),
              availHeight: Math.round(workSz.height ?? sz.height ?? 720),
              width: Math.round(sz.width ?? 1280),
              height: Math.round(sz.height ?? 720),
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
        if (typeof data.payload?.isFullscreen === 'boolean') {
          setIsProjectorFullscreen(data.payload.isFullscreen);
        }
        if (data.payload?.width && data.payload?.height) {
          setProjectorResolution(`${data.payload.width}×${data.payload.height}`);
        }
        // Responder al instante con estado completo aunque la canción esté en pausa
        syncFullState('PROJECTOR_FULL_STATE');
      } else if (data.type === 'PROJECTOR_HEARTBEAT') {
        lastHeartbeatAtRef.current = Date.now();
        setIsProjectorConnected(true);
        if (typeof data.payload?.isFullscreen === 'boolean') {
          setIsProjectorFullscreen(data.payload.isFullscreen);
        }
        if (data.payload?.width && data.payload?.height) {
          setProjectorResolution(`${data.payload.width}×${data.payload.height}`);
        }
        const expectedSongId = currentSongRef.current?.id || null;
        if (data.payload?.songId !== undefined && data.payload.songId !== expectedSongId) {
          syncFullState('PROJECTOR_FULL_STATE');
        }
      } else if (data.type === 'PROJECTOR_BYE') {
        setIsProjectorConnected(false);
        setIsProjectorFullscreen(false);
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
        setIsProjectorFullscreen(false);
        setProjectorResolution('');
        return;
      }
      if (
        lastHeartbeatAtRef.current > 0 &&
        Date.now() - lastHeartbeatAtRef.current > 6500
      ) {
        setIsProjectorConnected(false);
        setIsProjectorFullscreen(false);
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

  // Puente inalámbrico opcional por Supabase Realtime (TV Smart / Tablet / Teléfono en el escenario)
  useEffect(() => {
    if (!enabled || !displaySettings.wirelessBridgeEnabled || typeof window === 'undefined') {
      if (realtimeChannelRef.current) {
        try {
          realtimeChannelRef.current.unsubscribe?.();
        } catch {}
        realtimeChannelRef.current = null;
      }
      setWirelessStatus('off');
      return;
    }

    let cancelled = false;
    setWirelessStatus('connecting');

    import('../lib/supabase')
      .then(({ supabase }) => {
        if (cancelled || !supabase) return;
        const ch = supabase.channel(PROJECTOR_REALTIME_CHANNEL, {
          config: { broadcast: { self: false } },
        });
        ch.on('broadcast', { event: 'projector-hello' }, () => {
          syncFullState('PROJECTOR_FULL_STATE');
        });
        ch.subscribe((status: string) => {
          if (cancelled) return;
          if (status === 'SUBSCRIBED') {
            realtimeChannelRef.current = ch;
            setWirelessStatus('ready');
            syncFullState('PROJECTOR_FULL_STATE');
          }
        });
        realtimeChannelRef.current = ch;
      })
      .catch(() => {
        if (!cancelled) setWirelessStatus('off');
      });

    return () => {
      cancelled = true;
      if (realtimeChannelRef.current) {
        try {
          realtimeChannelRef.current.unsubscribe?.();
        } catch {}
        realtimeChannelRef.current = null;
      }
      setWirelessStatus('off');
    };
  }, [enabled, displaySettings.wirelessBridgeEnabled, syncFullState]);

  // Limpiar diapositiva manual al cambiar de tema
  useEffect(() => {
    manualLineRef.current = null;
    setManualLine(null);
  }, [currentSong?.id]);

  // Sincronizar automáticamente cuando cambia la canción, letras, background, arreglo o blackout
  useEffect(() => {
    if (!enabled) return;
    syncFullState('PROJECTOR_LOAD_SONG');
  }, [
    enabled,
    currentSong?.id,
    currentSong?.title,
    currentSong?.lyrics,
    currentSong?.prompter_data?.lyrics,
    currentSong?.prompter_data?.lyric_settings,
    currentSong?.prompter_data?.background,
    currentSong?.prompter_data?.bpm,
    currentSong?.prompter_data?.firstBeatOffset,
    currentSong?.prompter_data?.beatTimes,
    currentSong?.prompter_data?.arrangement,
    currentSong?.prompter_data?.sections,
    isBlackout,
    curtainMode,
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
      const snapshotPayload = buildCurrentFullPayload();
      persistSnapshot(snapshotPayload);

      // Reiniciar timestamp del watchdog para evitar falsa desconexión mientras carga la ventana
      lastHeartbeatAtRef.current = Date.now();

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
            lastHeartbeatAtRef.current = Date.now();
            setIsProjectorConnected(true);
            setIsProjectorFullscreen(true);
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
            lastHeartbeatAtRef.current = Date.now();
            setIsProjectorConnected(true);
            setIsProjectorFullscreen(true);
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

      // RUTA B: Navegador (Chrome / Edge) — Reutilizar ventana viva o abrir síncronamente dentro del gesto de clic
      const left = targetDisplay ? Math.round(targetDisplay.availLeft) : 0;
      const top = targetDisplay ? Math.round(targetDisplay.availTop) : 0;
      const width = targetDisplay ? Math.max(800, Math.round(targetDisplay.availWidth)) : 1280;
      const height = targetDisplay ? Math.max(600, Math.round(targetDisplay.availHeight)) : 720;

      if (popupRef.current && !popupRef.current.closed) {
        try {
          if (targetDisplay) {
            popupRef.current.moveTo(left, top);
            popupRef.current.resizeTo(width, height);
          }
          popupRef.current.focus();
        } catch {}
        lastHeartbeatAtRef.current = Date.now();
        setIsProjectorConnected(true);
        syncFullState('PROJECTOR_FULL_STATE');
        return;
      }

      const features = `left=${left},top=${top},width=${width},height=${height},menubar=no,toolbar=no,location=no,status=no,resizable=yes`;
      const opened = window.open('/projector', 'TanduStageProjector', features);
      if (!opened) {
        setProjectorError(
          'El navegador bloqueó la ventana emergente. Permite ventanas emergentes para TANDU.'
        );
        return;
      }

      popupRef.current = opened;
      lastHeartbeatAtRef.current = Date.now();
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
      buildCurrentFullPayload,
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

    lastHeartbeatAtRef.current = 0;
    setIsProjectorConnected(false);
    setIsProjectorFullscreen(false);
    setProjectorResolution('');
  }, []);

  const setCurtain = useCallback(
    (nextMode: ProjectorCurtainMode) => {
      const nextBlackout = nextMode === 'blackout';
      curtainModeRef.current = nextMode;
      isBlackoutRef.current = nextBlackout;
      setCurtainMode(nextMode);
      setIsBlackout(nextBlackout);
      const sentAtWallMs = computeWallClockNowMs();
      dispatchMessage({
        type: 'PROJECTOR_CURTAIN',
        payload: { curtainMode: nextMode, sentAtWallMs },
      });
      dispatchMessage({
        type: 'PROJECTOR_BLACKOUT',
        payload: { isBlackout: nextBlackout, sentAtWallMs },
      });
      persistSnapshot(buildCurrentFullPayload({ curtainMode: nextMode, isBlackout: nextBlackout }));
    },
    [buildCurrentFullPayload, dispatchMessage, persistSnapshot]
  );

  const toggleBlackout = useCallback(
    (forceNext?: boolean) => {
      const next = typeof forceNext === 'boolean' ? forceNext : !isBlackoutRef.current;
      const nextCurtain: ProjectorCurtainMode = next
        ? 'blackout'
        : curtainModeRef.current === 'blackout'
          ? 'none'
          : curtainModeRef.current;
      setCurtain(nextCurtain);
    },
    [setCurtain]
  );

  const toggleFreeze = useCallback(
    (forceNext?: boolean) => {
      const next = typeof forceNext === 'boolean' ? forceNext : !isFrozenRef.current;
      isFrozenRef.current = next;
      setIsFrozen(next);
      dispatchMessage({
        type: 'PROJECTOR_FREEZE',
        payload: { isFrozen: next, sentAtWallMs: computeWallClockNowMs() },
      });
      persistSnapshot(buildCurrentFullPayload({ isFrozen: next }));
    },
    [buildCurrentFullPayload, dispatchMessage, persistSnapshot]
  );

  const updateDisplaySettings = useCallback(
    (patch: Partial<ProjectorDisplaySettings>) => {
      const next: ProjectorDisplaySettings = {
        ...displaySettingsRef.current,
        ...patch,
      };
      displaySettingsRef.current = next;
      setDisplaySettings(next);
      try {
        window.localStorage.setItem(PROJECTOR_DISPLAY_SETTINGS_KEY, JSON.stringify(next));
      } catch {}
      dispatchMessage({
        type: 'PROJECTOR_DISPLAY_SETTINGS',
        payload: { settings: next, sentAtWallMs: computeWallClockNowMs() },
      });
      persistSnapshot(buildCurrentFullPayload({ displaySettings: next }));
    },
    [buildCurrentFullPayload, dispatchMessage, persistSnapshot]
  );

  const projectManualLine = useCallback(
    (line: ManualProjectedLine | null) => {
      manualLineRef.current = line;
      setManualLine(line);
      dispatchMessage({
        type: 'PROJECTOR_MANUAL_LINE',
        payload: { manualLine: line, sentAtWallMs: computeWallClockNowMs() },
      });
      persistSnapshot(buildCurrentFullPayload({ manualLine: line }));
    },
    [buildCurrentFullPayload, dispatchMessage, persistSnapshot]
  );

  const clearManualLine = useCallback(() => {
    projectManualLine(null);
  }, [projectManualLine]);

  const requestProjectorFullscreen = useCallback(async () => {
    if (isTauriEnvironment()) {
      try {
        const existing =
          tauriWinRef.current || (await WebviewWindow.getByLabel(PROJECTOR_WINDOW_LABEL));
        if (existing) {
          await existing.setDecorations(false).catch(() => {});
          await existing.setFullscreen(true);
          setIsProjectorFullscreen(true);
        }
      } catch {}
    }
    const target = displays.find((d) => d.id === selectedDisplayId) || displays[0];
    dispatchMessage({
      type: 'PROJECTOR_ENTER_FULLSCREEN',
      payload: target ? { targetScreenLabel: target.label, displayId: target.id } : undefined,
    });
  }, [displays, selectedDisplayId, dispatchMessage]);

  const externalDisplay = displays.find((d) => d.isExternal) || null;
  const selectedDisplay =
    displays.find((d) => d.id === selectedDisplayId) || externalDisplay || displays[0] || null;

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
    isProjectorFullscreen,
    projectorResolution,
    isBlackout,
    curtainMode,
    isFrozen,
    displaySettings,
    manualLine,
    lyricsReadiness,
    wirelessStatus,
    projectorError,
    detectDisplays,
    launchOrInjectProjector,
    closeProjector,
    toggleBlackout,
    setCurtain,
    toggleFreeze,
    updateDisplaySettings,
    projectManualLine,
    clearManualLine,
    requestProjectorFullscreen,
    syncClockNow,
    syncFullState,
  };
}

import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Prompter, getSectionSolidStyle } from '../components/Prompter';
import { LyricVisualizer } from '../components/LyricVisualizer';
import { LiveArrangementPanel } from '../components/LiveArrangementPanel';
import StageProjectorView from './StageProjectorView';
import { StageProjectorAssistantModal } from '../components/StageProjectorAssistantModal';
import { useStageProjectorManager } from '../hooks/useStageProjectorManager';
import {
  Play,
  Pause,
  Square,
  SkipBack,
  SkipForward,
  Music,
  LayoutList,
  Wifi,
  WifiOff,
  Type,
  Columns,
  Repeat,
  Volume2,
  Headphones,
  Maximize2,
  RefreshCw,
  Check,
  Radio,
  Lock,
  Sliders,
  Activity,
  Zap,
  CloudDownload,
  HardDrive,
  Loader2,
  Smartphone,
  Monitor,
  EyeOff,
  ShieldCheck,
  Layers,
} from 'lucide-react';
import {
  type ReadySlaveClient,
  useSyncMaster,
  measureAudioContextOutputLatencyMs,
  computeMasterStartAtForContextTime,
} from '../hooks/useSyncMaster';
import {
  type LocalMp3TrackMeta,
  type PracticeSongItem,
  computeSongChannelSignature,
  downloadInEarPlaylistToLocalVault,
  ensureSongMp3CachedInDevice,
  evaluateInEarPlaylistReadiness,
  evaluateSongVaultState,
  formatBytesCompact,
  readDecryptedTrackArrayBuffer,
  readLocalTrackMeta,
  readLocalVaultSummary,
  requestPersistentDeviceStorage,
  resolvePreferredMp3Source,
  wipeAudioArrayBufferInRam,
} from '../services/musicianLocalAudioVault';
import {
  type LiveWavTrackMeta,
  buildOrderedSongsForSetlistFromCatalog,
  computeLiveWavChannelSig,
  evaluateLiveConcertSongShield,
  fetchAndCacheLiveWavChannel,
  loadCueBuffersWithLocalBunker,
  readCachedLiveStageCatalog,
  readCachedSongStemsMeta,
  readLiveWavBunkerSummary,
  readLiveWavChannelFromBunker,
  readLiveWavTrackMeta,
  saveCachedSongStemsMeta,
  syncLiveSetlistSongsDeltaWithBunker,
  syncLiveSetlistsWithBunker,
  upsertSingleLiveSongInBunker,
} from '../services/liveStageLocalBunker';
import { StageEqualizerConsole, LoadedStemSummary } from '../components/StageEqualizerConsole';
import { detectInstrumentCategory, InstrumentCategory } from '../utils/instrumentIcons';
import {
  CUE_NAMES,
  CueBuffersMap,
  CueOffsetsMap,
  computeSongCueSignature,
  parsePcmWavToAudioBuffer,
  synthesizeLiveCueBuffer,
  shouldSynthesizeLiveCueInRam,
  shouldSynthesizeCueInRehearsalMp3Mode,
  resolveEffectivePreRoll,
  resolveEffectivePreRollBars,
  resolveEffectivePlaybackBounds,
  resolveLyricsTimeMapping,
} from '../utils/cueEngine';
import {
  type SongArrangementConfig,
  assembleArrangedAudioBuffer,
  compileLiveArrangement,
  computeArrangementSignature,
  hasActiveLiveArrangement,
  mergeArrangementIntoPrompterData,
  reconcileIncomingPrompterWithLocalArrangement,
  resolveSourceMusicDurationSec,
} from '../utils/arrangementEngine';
import {
  STAGE_EQ_18_BANDS,
  StageEqProfile,
  StageBusDspNodes,
  MultiChannelPatchConfig,
  EqMemoryScope,
  StemBusGroupId,
  LIVE_STORAGE_KEYS,
  DEFAULT_STAGE_EQ_PROFILE,
  analyzeStagePatch,
  computeCueBalanceGains,
  createStageSafetySoftClipCurve,
  createStageBusDspNodes,
  applyProfileToStageBusDspNodes,
  configureDiscreteMultichannelDestination,
  findMatchingOutputDevice,
  resolveConsoleTarget,
  resolvePairIndices,
  resolveCueIndices,
  resolveStemConsoleTarget,
  computeRequiredMergerChannels,
  mapInstrumentCategoryToBusGroup,
  loadStoredJson,
  loadNormalizedMultiChannelPatch,
  loadStoredEqScope,
  loadStoredRoutingMode,
  notifyStageIoUpdated,
  subscribeStageIoUpdates,
} from '../utils/liveConsoleDSP';

interface DecodedStemBuffer {
  id: string;
  name: string;
  category: InstrumentCategory;
  group: StemBusGroupId;
  volume: number;
  pan: number;
  buffer: AudioBuffer;
}

const FAKE_BAND_ID = "00000000-0000-0000-0000-000000000000";

interface PcRamCachedSongEntry {
  fohBuffer: AudioBuffer;
  cueBuffer: AudioBuffer;
  cueSource: 'mix' | 'ram';
  audioTier?: 'wav_master' | 'mp3_failover' | 'mp3_rehearsal';
}

interface PcRawLinearSongEntry {
  rawFohBuffer: AudioBuffer;
  rawCueBuffer: AudioBuffer | null;
  audioTier: 'wav_master' | 'mp3_failover' | 'mp3_rehearsal';
  rawSourceMusicDurationSec: number;
}

// Cachés persistentes a nivel de módulo: sobreviven al cambiar a otros módulos de la app y volver a Live Concert (0ms, sin pantalla de carga)
const MODULE_PC_RAM_AUDIO_CACHE = new Map<string, PcRamCachedSongEntry>();
const MODULE_RAW_LINEAR_AUDIO_CACHE = new Map<string, PcRawLinearSongEntry>();
const MODULE_VOICE_CUE_BUFFERS: CueBuffersMap = {};
const MODULE_VOICE_CUE_OFFSETS: CueOffsetsMap = {};
const moduleLiveConcertSnapshot: {
  selectedSetlistId: string | null;
  setlists: any[];
  songs: any[];
  currentSongIndex: number;
  pcVaultTracksBySongId: Record<string, LocalMp3TrackMeta>;
  pcWavTracksBySongId: Record<string, LiveWavTrackMeta>;
  dirtyFromStudio: boolean;
} = {
  selectedSetlistId: null,
  setlists: [],
  songs: [],
  currentSongIndex: 0,
  pcVaultTracksBySongId: {},
  pcWavTracksBySongId: {},
  dirtyFromStudio: false,
};

function invalidateSongInModuleRamCache(songId: string, includeRaw = true) {
  if (!songId) return;
  for (const key of Array.from(MODULE_PC_RAM_AUDIO_CACHE.keys())) {
    if (key.includes(`|${songId}|`) || key.startsWith(`${songId}|`)) {
      MODULE_PC_RAM_AUDIO_CACHE.delete(key);
    }
  }
  if (includeRaw) {
    for (const key of Array.from(MODULE_RAW_LINEAR_AUDIO_CACHE.keys())) {
      if (key.includes(`|${songId}|`) || key.startsWith(`${songId}|`)) {
        MODULE_RAW_LINEAR_AUDIO_CACHE.delete(key);
      }
    }
  }
}

// Escuchar cambios hechos en Studio Prompter / Lyric Studio incluso cuando el usuario salió temporalmente de Live Concert
if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  try {
    const bgSyncChannel = new BroadcastChannel('tandu_stage_sync');
    bgSyncChannel.onmessage = (event) => {
      if (event.data?.senderId === 'live_concert_local') return;
      const msgType = event.data?.type;
      const songId = event.data?.songId;
      if (
        songId &&
        (msgType === 'LIVE_MIX_EXPORTED' ||
          msgType === 'PROMPTER_UPDATED' ||
          msgType === 'SONG_LYRICS_UPDATED')
      ) {
        moduleLiveConcertSnapshot.dirtyFromStudio = true;
        if (msgType === 'LIVE_MIX_EXPORTED' || msgType === 'PROMPTER_UPDATED') {
          invalidateSongInModuleRamCache(songId, msgType === 'LIVE_MIX_EXPORTED');
        }
      }
    };
  } catch {}
}

export default function LiveConcert() {
  const isProjectorWindow =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('projector') === '1';

  if (isProjectorWindow) {
    return <StageProjectorView />;
  }

  return <LiveConcertConsole />;
}

function LiveConcertConsole() {
  const navigate = useNavigate();
  const isProjectorWindow = false;
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );
  const [activeAudioTier, setActiveAudioTier] = useState<
    'wav_master' | 'mp3_failover' | 'mp3_rehearsal' | null
  >(null);
  const [isProjectorModalOpen, setIsProjectorModalOpen] = useState(false);
  const [isArrangementPanelOpen, setIsArrangementPanelOpen] = useState(false);
  const [isSavingArrangement, setIsSavingArrangement] = useState(false);
  const [rawSourceMusicDurBySongId, setRawSourceMusicDurBySongId] = useState<Record<string, number>>({});
  const rawSourceMusicDurBySongIdRef = useRef<Record<string, number>>({});
  const unsavedArrangementSongIdsRef = useRef<Set<string>>(new Set());
  const pendingCloudArrangementBySongIdRef = useRef<Record<string, SongArrangementConfig>>({});
  const arrangementSaveRevRef = useRef<number>(0);
  useEffect(() => {
    rawSourceMusicDurBySongIdRef.current = rawSourceMusicDurBySongId;
  }, [rawSourceMusicDurBySongId]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      const pendingEntries = Object.entries(pendingCloudArrangementBySongIdRef.current);
      if (pendingEntries.length === 0) return;

      void (async () => {
        for (const [songId, pendingConfig] of pendingEntries) {
          try {
            const localSong =
              songsRef.current.find((s) => s.id === songId) ||
              (currentSongRef.current?.id === songId ? currentSongRef.current : null);
            const { data: remoteRow, error: fetchErr } = await supabase
              .from('songs')
              .select('prompter_data')
              .eq('id', songId)
              .single();
            const { mergedPrompterData } = mergeArrangementIntoPrompterData({
              localPrompterData: localSong?.prompter_data,
              remotePrompterData: !fetchErr && remoteRow ? remoteRow.prompter_data : null,
              nextArrangement: pendingConfig,
              sourceMusicDurationSec: pendingConfig.sourceMusicDurationSec,
              nowIso: pendingConfig.updatedAt,
            });
            const { error: updateErr } = await supabase
              .from('songs')
              .update({ prompter_data: mergedPrompterData })
              .eq('id', songId);
            if (!updateErr) {
              delete pendingCloudArrangementBySongIdRef.current[songId];
              unsavedArrangementSongIdsRef.current.delete(songId);
              if (localSong) {
                const syncedSong = { ...localSong, prompter_data: mergedPrompterData };
                if (currentSongRef.current?.id === songId) {
                  currentSongRef.current = syncedSong;
                }
                const nextList = songsRef.current.map((s) => (s.id === songId ? syncedSong : s));
                songsRef.current = nextList;
                moduleLiveConcertSnapshot.songs = nextList;
                setSongs(nextList);
                void upsertSingleLiveSongInBunker(syncedSong);
              }
            }
          } catch {}
        }
      })();
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const [setlists, setSetlists] = useState<any[]>(() => moduleLiveConcertSnapshot.setlists);
  const [selectedSetlistId, setSelectedSetlistId] = useState<string | null>(() => {
    return (
      sessionStorage.getItem('tandu_active_setlist_id') ||
      moduleLiveConcertSnapshot.selectedSetlistId
    );
  });
  const [viewMode, setViewMode] = useState<'dual' | 'prompter' | 'lyrics'>('dual');

  const [songs, setSongs] = useState<any[]>(() => {
    const activeId =
      sessionStorage.getItem('tandu_active_setlist_id') ||
      moduleLiveConcertSnapshot.selectedSetlistId;
    return activeId && moduleLiveConcertSnapshot.selectedSetlistId === activeId
      ? moduleLiveConcertSnapshot.songs
      : [];
  });
  const [currentSongIndex, setCurrentSongIndex] = useState<number>(() => {
    const activeId =
      sessionStorage.getItem('tandu_active_setlist_id') ||
      moduleLiveConcertSnapshot.selectedSetlistId;
    return activeId && moduleLiveConcertSnapshot.selectedSetlistId === activeId
      ? moduleLiveConcertSnapshot.currentSongIndex
      : 0;
  });
  const currentSong = songs[currentSongIndex] || null;

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [, setAudioTime] = useState(0);
  const [totalDuration, setTotalDuration] = useState(0);
  const totalDurationRef = useRef<number>(0);
  const [skipPreRoll, setSkipPreRoll] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('tandu_live_skip_preroll') === '1';
    } catch {
      return false;
    }
  });
  const skipPreRollRef = useRef<boolean>(skipPreRoll);
  useEffect(() => {
    skipPreRollRef.current = skipPreRoll;
    try {
      sessionStorage.setItem('tandu_live_skip_preroll', skipPreRoll ? '1' : '0');
    } catch {}
  }, [skipPreRoll]);
  const isApplyingExternalIoSyncRef = useRef(false);
  const [routingMode, setRoutingMode] = useState<'StereoInEar' | 'StereoSplit' | 'MultiChannel'>(() => loadStoredRoutingMode());
  const routingModeRef = useRef<'StereoInEar' | 'StereoSplit' | 'MultiChannel'>(routingMode);
  useEffect(() => {
    routingModeRef.current = routingMode;
    try { localStorage.setItem(LIVE_STORAGE_KEYS.ROUTING_MODE, routingMode); } catch {}
    if (!isApplyingExternalIoSyncRef.current) {
      notifyStageIoUpdated('live_concert');
    }
  }, [routingMode]);

  // Console DSP: Ecualizador de 18 Bandas + Matriz Multicanal
  const [isEqDrawerOpen, setIsEqDrawerOpen] = useState<boolean>(false);
  const isEqDrawerOpenRef = useRef<boolean>(false);
  useEffect(() => { isEqDrawerOpenRef.current = isEqDrawerOpen; }, [isEqDrawerOpen]);

  const [eqMemoryScope, setEqMemoryScope] = useState<EqMemoryScope>(() => loadStoredEqScope());
  const handleChangeMemoryScope = (scope: EqMemoryScope) => {
    setEqMemoryScope(scope);
    try { localStorage.setItem(LIVE_STORAGE_KEYS.EQ_SCOPE, scope); } catch {}
    notifyStageIoUpdated('live_concert');
  };

  const [globalEqProfile, setGlobalEqProfile] = useState<StageEqProfile>(() =>
    loadStoredJson<StageEqProfile>(LIVE_STORAGE_KEYS.EQ_GLOBAL, DEFAULT_STAGE_EQ_PROFILE)
  );
  const [songEqProfiles, setSongEqProfiles] = useState<Record<string, StageEqProfile>>(() => {
    try {
      const raw = localStorage.getItem(LIVE_STORAGE_KEYS.EQ_SONGS);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const activeEqProfile: StageEqProfile =
    eqMemoryScope === 'per_song' && currentSong?.id && songEqProfiles[currentSong.id]
      ? songEqProfiles[currentSong.id]
      : globalEqProfile;
  const activeEqProfileRef = useRef<StageEqProfile>(activeEqProfile);
  useEffect(() => { activeEqProfileRef.current = activeEqProfile; }, [activeEqProfile]);

  const updateActiveEqProfile = (updater: (prev: StageEqProfile) => StageEqProfile) => {
    if (eqMemoryScope === 'per_song' && currentSong?.id) {
      const songId = currentSong.id;
      setSongEqProfiles((prevMap) => {
        const base = prevMap[songId] || globalEqProfile;
        const next = updater(base);
        const updatedMap = { ...prevMap, [songId]: next };
        try { localStorage.setItem(LIVE_STORAGE_KEYS.EQ_SONGS, JSON.stringify(updatedMap)); } catch {}
        notifyStageIoUpdated('live_concert');
        return updatedMap;
      });
    } else {
      setGlobalEqProfile((prev) => {
        const next = updater(prev);
        try { localStorage.setItem(LIVE_STORAGE_KEYS.EQ_GLOBAL, JSON.stringify(next)); } catch {}
        notifyStageIoUpdated('live_concert');
        return next;
      });
    }
  };

  const [multiChannelPatch, setMultiChannelPatch] = useState<MultiChannelPatchConfig>(() =>
    loadNormalizedMultiChannelPatch()
  );
  const multiChannelPatchRef = useRef<MultiChannelPatchConfig>(multiChannelPatch);
  useEffect(() => {
    multiChannelPatchRef.current = multiChannelPatch;
    try { localStorage.setItem(LIVE_STORAGE_KEYS.MC_PATCH, JSON.stringify(multiChannelPatch)); } catch {}
    if (!isApplyingExternalIoSyncRef.current) {
      notifyStageIoUpdated('live_concert');
    }
  }, [multiChannelPatch]);

  // Escuchar cambios externos (StageSoundcheck u otra ventana) evitando auto-eco
  useEffect(() => {
    if (isProjectorWindow) return;
    return subscribeStageIoUpdates(
      () => {
        isApplyingExternalIoSyncRef.current = true;
        setRoutingMode(loadStoredRoutingMode());
        setMultiChannelPatch(loadNormalizedMultiChannelPatch());
        setEqMemoryScope(loadStoredEqScope());
        setGlobalEqProfile(loadStoredJson<StageEqProfile>(LIVE_STORAGE_KEYS.EQ_GLOBAL, DEFAULT_STAGE_EQ_PROFILE));
        try {
          const rawSongsEq = localStorage.getItem(LIVE_STORAGE_KEYS.EQ_SONGS);
          if (rawSongsEq) setSongEqProfiles(JSON.parse(rawSongsEq));
        } catch {}
        window.setTimeout(() => {
          isApplyingExternalIoSyncRef.current = false;
        }, 0);
      },
      { ignoreSource: 'live_concert' }
    );
  }, [isProjectorWindow]);

  const [hardwareMaxChannels, setHardwareMaxChannels] = useState<number>(2);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [sinkSwitchError, setSinkSwitchError] = useState<boolean>(false);
  const hardwareLatencyMsRef = useRef<number>(0);
  const [loadedStemsSummary, setLoadedStemsSummary] = useState<LoadedStemSummary[]>([]);
  const [isLoadingStems, setIsLoadingStems] = useState<boolean>(false);

  const [isRefreshingSong, setIsRefreshingSong] = useState(false);


  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);

  // Modo Concierto (Stage Lock / Key Arms)
  const [isConcertMode, setIsConcertMode] = useState<boolean>(false);
  const isConcertModeRef = useRef<boolean>(false);
  useEffect(() => { isConcertModeRef.current = isConcertMode; }, [isConcertMode]);

  // Stage OSD Feedback Flotante
  const [stageOsd, setStageOsd] = useState<{
    type: 'play' | 'pause' | 'stop' | 'next' | 'prev' | 'mode_on' | 'mode_off';
    label: string;
    sublabel?: string;
  } | null>(null);
  const osdTimeoutRef = useRef<any>(null);

  const triggerStageOsd = (
    type: 'play' | 'pause' | 'stop' | 'next' | 'prev' | 'mode_on' | 'mode_off',
    label: string,
    sublabel?: string
  ) => {
    if (osdTimeoutRef.current) clearTimeout(osdTimeoutRef.current);
    setStageOsd({ type, label, sublabel });
    osdTimeoutRef.current = setTimeout(() => {
      setStageOsd(null);
    }, 850);
  };

  const toggleConcertMode = () => {
    (document.activeElement as HTMLElement)?.blur();
    setIsConcertMode((prev) => {
      const next = !prev;
      if (next) {
        setIsArrangementPanelOpen(false);
        triggerStageOsd(
          'mode_on',
          'MODO CONCIERTO ARMADO',
          'Barra espaciadora y pedales listos para el show'
        );
      } else {
        triggerStageOsd(
          'mode_off',
          'MODO EDICIÓN / REPOSO',
          'Atajos en reposo (Seguro contra disparos accidentales)'
        );
      }
      return next;
    });
  };

  // Faders Independientes: Salida Público (FOH - R), Salida Músicos (CUE - L) y Master
  const [masterVolume] = useState<number>(1.0);
  const [fohVolume, setFohVolume] = useState<number>(1.0);
  const [cueVolume, setCueVolume] = useState<number>(1.0);
  const [muteCueEmergency, setMuteCueEmergency] = useState<boolean>(false);

  // Vamp Loop en Vivo
  const [isVamping, setIsVamping] = useState<boolean>(false);
  const vampRangeRef = useRef<{ active: boolean; start: number; end: number }>({ active: false, start: 0, end: 0 });

  const [playbackMode, setPlaybackMode] = useState<'LIVE' | 'REHEARSAL'>('REHEARSAL');
  const playbackModeRef = useRef<'LIVE' | 'REHEARSAL'>(playbackMode);
  useEffect(() => {
    playbackModeRef.current = playbackMode;
    try {
      sessionStorage.setItem('tandu_live_playback_mode', playbackMode);
    } catch {}
  }, [playbackMode]);

  // Memoria Local Persistente de la PC (IndexedDB MP3 Vault + Bóveda WAV Master) + Caché LRU en RAM
  const [pcVaultTracksBySongId, setPcVaultTracksBySongId] = useState<
    Record<string, LocalMp3TrackMeta>
  >(() => moduleLiveConcertSnapshot.pcVaultTracksBySongId);
  const pcVaultTracksBySongIdRef = useRef<Record<string, LocalMp3TrackMeta>>(
    moduleLiveConcertSnapshot.pcVaultTracksBySongId
  );
  useEffect(() => {
    pcVaultTracksBySongIdRef.current = pcVaultTracksBySongId;
    moduleLiveConcertSnapshot.pcVaultTracksBySongId = pcVaultTracksBySongId;
  }, [pcVaultTracksBySongId]);

  const [pcWavTracksBySongId, setPcWavTracksBySongId] = useState<
    Record<string, LiveWavTrackMeta>
  >(() => moduleLiveConcertSnapshot.pcWavTracksBySongId);
  const pcWavTracksBySongIdRef = useRef<Record<string, LiveWavTrackMeta>>(
    moduleLiveConcertSnapshot.pcWavTracksBySongId
  );
  useEffect(() => {
    pcWavTracksBySongIdRef.current = pcWavTracksBySongId;
    moduleLiveConcertSnapshot.pcWavTracksBySongId = pcWavTracksBySongId;
  }, [pcWavTracksBySongId]);

  const [isDownloadingSetlistToPc, setIsDownloadingSetlistToPc] =
    useState<boolean>(false);
  const isDownloadingSetlistToPcRef = useRef<boolean>(false);
  useEffect(() => {
    isDownloadingSetlistToPcRef.current = isDownloadingSetlistToPc;
  }, [isDownloadingSetlistToPc]);
  const [pcDownloadProgressMsg, setPcDownloadProgressMsg] = useState<string>('');
  const [redownloadingSongId, setRedownloadingSongId] = useState<string | null>(
    null
  );
  const pcRamAudioCacheRef = useRef<Map<string, PcRamCachedSongEntry>>(
    MODULE_PC_RAM_AUDIO_CACHE
  );
  const projectorSyncClockRef = useRef<(overrideVisualSec?: number) => void>(() => {});
  const projectorSyncFullRef = useRef<
    (kind?: 'PROJECTOR_FULL_STATE' | 'PROJECTOR_LOAD_SONG') => void
  >(() => {});

  // Network Sync (Para In-Ears de Práctica MP3 por Wi-Fi)
  const [broadcastEnabled, setBroadcastEnabled] = useState(false);
  const broadcastEnabledRef = useRef<boolean>(false);
  const connectionsRef = useRef<number>(0);
  const readyClientsRef = useRef<ReadySlaveClient[]>([]);
  const playGateReqIdRef = useRef<number>(0);
  const [isArmingInEarWait, setIsArmingInEarWait] = useState<boolean>(false);
  const selectedSetlistIdRef = useRef<string | null>(selectedSetlistId);
  useEffect(() => { broadcastEnabledRef.current = broadcastEnabled; }, [broadcastEnabled]);
  useEffect(() => { selectedSetlistIdRef.current = selectedSetlistId; }, [selectedSetlistId]);

  const getNextSongInSetlist = () => {
    const idx = currentSongIndexRef.current;
    const all = songsRef.current;
    return idx >= 0 && idx + 1 < all.length ? all[idx + 1] : null;
  };

  const buildMasterSyncSnapshot = () => {
    const curSong = currentSongRef.current || currentSong;
    const nextSong = getNextSongInSetlist();
    if (!curSong) {
      return {
        type: 'STATE_SNAPSHOT' as const,
        setlistId: selectedSetlistIdRef.current,
        nextSongData: nextSong,
        isPlaying: false,
      };
    }
    const ctx = audioCtxRef.current;
    const playingNow = Boolean(broadcastEnabledRef.current && isPlayingRef.current && ctx);
    const curGlobalOffset = playingNow && ctx
      ? Math.max(0, ctx.currentTime - startTimeRef.current)
      : Math.max(0, pauseTimeRef.current);
    const livePcLatMs =
      measureAudioContextOutputLatencyMs(ctx) || hardwareLatencyMsRef.current || 0;
    if (livePcLatMs > 0) {
      hardwareLatencyMsRef.current = livePcLatMs;
    }
    const ctxNow = ctx ? ctx.currentTime : 0;
    const startAt = computeMasterStartAtForContextTime(
      ctx,
      ctxNow,
      multiChannelPatchRef.current.syncOffsetMs || 0,
      livePcLatMs
    );
    return {
      type: 'STATE_SNAPSHOT' as const,
      setlistId: selectedSetlistIdRef.current,
      songId: curSong.id,
      cueSig: computeSongCueSignature(curSong),
      nextSongId: nextSong?.id ?? null,
      songData: curSong,
      nextSongData: nextSong,
      isPlaying: playingNow,
      startAt,
      offset: curGlobalOffset,
    };
  };

  const {
    broadcast,
    connections,
    readyClients,
    scanDevices,
    isScanning,
    channelStatus: inEarChannelStatus,
  } = useSyncMaster(isProjectorWindow ? '' : FAKE_BAND_ID, {
    getStateSnapshot: buildMasterSyncSnapshot,
  });
  useEffect(() => {
    connectionsRef.current = connections;
    readyClientsRef.current = readyClients;
  }, [connections, readyClients]);

  const handleToggleInEarBroadcast = (forceNext?: boolean) => {
    const next = typeof forceNext === 'boolean' ? forceNext : !broadcastEnabled;
    if (next && playbackModeRef.current === 'LIVE') {
      if (isPlayingRef.current) {
        pauseRef.current(true);
      }
      setPlaybackMode('REHEARSAL');
      setSyncFeedback('Modo Ensayo (MP3) activado para sincronizar celulares In-Ear');
      setTimeout(() => setSyncFeedback(null), 2800);
    }
    setBroadcastEnabled(next);
    if (next) {
      scanDevices();
    }
  };

  const handleTogglePlaybackMode = (nextMode?: 'LIVE' | 'REHEARSAL') => {
    if (isPlayingRef.current) return;
    const target = nextMode || (playbackModeRef.current === 'LIVE' ? 'REHEARSAL' : 'LIVE');
    if (target === 'LIVE' && broadcastEnabledRef.current) {
      setBroadcastEnabled(false);
      setSyncFeedback('Consola Vivo (WAV): In-Ear Wi-Fi desactivado (uso exclusivo en consola)');
      setTimeout(() => setSyncFeedback(null), 2800);
    }
    setPlaybackMode(target);
  };

  const [isInEarRadarOpen, setIsInEarRadarOpen] = useState(false);
  const inEarRadarRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!isInEarRadarOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (inEarRadarRef.current && !inEarRadarRef.current.contains(event.target as Node)) {
        setIsInEarRadarOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isInEarRadarOpen]);

  const [isDraggingSlider, setIsDraggingSlider] = useState(false);
  const [localSliderTime, setLocalSliderTime] = useState(0);

  // Audio Context & Nodes
  const audioCtxRef = useRef<AudioContext | null>(null);
  const fohSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const cueSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const stemSourcesRef = useRef<{ id: string; name: string; category: InstrumentCategory; source: AudioBufferSourceNode; gainNode: GainNode; pannerNode: StereoPannerNode; baseVolume: number; group: StemBusGroupId }[]>([]);

  // Buffers loaded in RAM
  const fohBufferRef = useRef<AudioBuffer | null>(null);
  const cueBufferRef = useRef<AudioBuffer | null>(null);
  const stemCacheRef = useRef<Map<string, DecodedStemBuffer[]>>(new Map());
  const stemRawCacheRef = useRef<Map<string, DecodedStemBuffer[]>>(new Map());
  const stemInflightPromisesRef = useRef<Map<string, Promise<DecodedStemBuffer[]>>>(new Map());
  const activeStemsRef = useRef<DecodedStemBuffer[]>([]);

  // Persistent DSP & Routing Nodes
  const masterGainRef = useRef<GainNode | null>(null);
  const fohGainRef = useRef<GainNode | null>(null);
  const cueGainRef = useRef<GainNode | null>(null);

  // FOH 18-Band EQ + HPF + Headroom + Safety Soft-Clip Limiter + Analyser
  const fohHpfRef = useRef<BiquadFilterNode | null>(null);
  const fohEqNodesRef = useRef<BiquadFilterNode[]>([]);
  const fohHeadroomGainRef = useRef<GainNode | null>(null);
  const fohShaperRef = useRef<WaveShaperNode | null>(null);
  const fohAnalyserRef = useRef<AnalyserNode | null>(null);
  const safetyCurveRef = useRef<Float32Array<ArrayBuffer> | null>(null);

  // CUE In-Ear Tone + Analyser
  const cueToneLowpassRef = useRef<BiquadFilterNode | null>(null);
  const cueTonePeakRef = useRef<BiquadFilterNode | null>(null);
  const cueAnalyserRef = useRef<AnalyserNode | null>(null);

  // Routing Tail Nodes
  const fohPannerRef = useRef<StereoPannerNode | null>(null);
  const cuePannerRef = useRef<StereoPannerNode | null>(null);
  const fohSplitterRef = useRef<ChannelSplitterNode | null>(null);
  const cueSplitterRef = useRef<ChannelSplitterNode | null>(null);
  const cueMonoSumGainRef = useRef<GainNode | null>(null);
  const mergerRef = useRef<ChannelMergerNode | null>(null);
  const stemTailNodesRef = useRef<AudioNode[]>([]);
  const stemBusDspChainsRef = useRef<StageBusDspNodes[]>([]);

  const fohVolumeRef = useRef<number>(fohVolume);
  const cueVolumeRef = useRef<number>(cueVolume);
  const muteCueEmergencyRef = useRef<boolean>(muteCueEmergency);
  const masterVolumeRef = useRef<number>(masterVolume);
  useEffect(() => { fohVolumeRef.current = fohVolume; }, [fohVolume]);
  useEffect(() => { cueVolumeRef.current = cueVolume; }, [cueVolume]);
  useEffect(() => { muteCueEmergencyRef.current = muteCueEmergency; }, [muteCueEmergency]);
  useEffect(() => { masterVolumeRef.current = masterVolume; }, [masterVolume]);

  // Time tracking
  const startTimeRef = useRef(0);
  const pauseTimeRef = useRef(0);
  const animationFrameRef = useRef(0);
  const isPlayingRef = useRef(false);

  // UI States
  const [isLoading, setIsLoading] = useState(false);
  const [loadStatus, setLoadStatus] = useState('');
  const [liveCueSource, setLiveCueSource] = useState<'mix' | 'ram'>('mix');

  // Caché global en RAM de las 11 Voces Guía (WAV PCM prioritario) compartido a nivel de módulo
  const cueBuffersCacheRef = useRef<CueBuffersMap>(MODULE_VOICE_CUE_BUFFERS);
  const cueOffsetsCacheRef = useRef<CueOffsetsMap>(MODULE_VOICE_CUE_OFFSETS);
  const cueLoadPromiseRef = useRef<Promise<number> | null>(null);
  const activeCueSignatureRef = useRef<string>('');

  // Pre-carga silenciosa de la SIGUIENTE canción (indexada por songId + playbackMode + URLs + firma CUE para evitar cruces)
  const prefetchedSongRef = useRef<{
    songId: string;
    playbackMode: 'LIVE' | 'REHEARSAL';
    fohUrl: string;
    cueUrl: string;
    cueSignature: string;
    cueSource: 'mix' | 'ram';
    audioTier?: 'wav_master' | 'mp3_failover' | 'mp3_rehearsal';
    fohBuffer: AudioBuffer;
    cueBuffer: AudioBuffer;
  } | null>(null);
  const isPrefetchingRef = useRef(false);
  const loadRequestIdRef = useRef<number>(0);
  const loadAbortControllerRef = useRef<AbortController | null>(null);
  const autoPlayOnLoadRef = useRef(false);
  const songsRef = useRef<any[]>([]);
  const currentSongIndexRef = useRef<number>(0);
  const currentSongRef = useRef<any>(null);
  const isLoadingRef = useRef<boolean>(false);

  const playRef = useRef<() => void>(() => {});
  const pauseRef = useRef<(silent?: boolean) => void>(() => {});
  const stopRef = useRef<() => void>(() => {});
  const nextSongRef = useRef<() => void>(() => {});
  const prevSongRef = useRef<() => void>(() => {});

  const getSafetyCurve = () => {
    if (!safetyCurveRef.current) {
      safetyCurveRef.current = createStageSafetySoftClipCurve(-0.3);
    }
    return safetyCurveRef.current;
  };

  const ensureDspGraph = () => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;

    if (!masterGainRef.current) {
      masterGainRef.current = ctx.createGain();
      masterGainRef.current.gain.value = masterVolumeRef.current;
      masterGainRef.current.connect(ctx.destination);
    }

    if (!fohGainRef.current) {
      fohGainRef.current = ctx.createGain();
      fohGainRef.current.gain.value = fohVolumeRef.current;

      const chain = createStageBusDspNodes(ctx, getSafetyCurve());
      fohHpfRef.current = chain.hpf;
      fohEqNodesRef.current = chain.eqBands;
      fohHeadroomGainRef.current = chain.headroomGain;
      fohShaperRef.current = chain.shaper;

      fohAnalyserRef.current = ctx.createAnalyser();
      fohAnalyserRef.current.fftSize = 4096;
      fohAnalyserRef.current.smoothingTimeConstant = 0.78;

      fohGainRef.current.connect(chain.hpf);
      chain.output.connect(fohAnalyserRef.current);
    }

    if (!cueGainRef.current) {
      cueGainRef.current = ctx.createGain();
      cueGainRef.current.gain.value = muteCueEmergencyRef.current ? 0 : cueVolumeRef.current;

      cueToneLowpassRef.current = ctx.createBiquadFilter();
      cueToneLowpassRef.current.type = 'lowpass';
      cueToneLowpassRef.current.frequency.value = 20000;
      cueToneLowpassRef.current.Q.value = 0.707;

      cueTonePeakRef.current = ctx.createBiquadFilter();
      cueTonePeakRef.current.type = 'peaking';
      cueTonePeakRef.current.frequency.value = 1800;
      cueTonePeakRef.current.Q.value = 1.2;
      cueTonePeakRef.current.gain.value = 0;

      cueAnalyserRef.current = ctx.createAnalyser();
      cueAnalyserRef.current.fftSize = 256;
      cueAnalyserRef.current.smoothingTimeConstant = 0.78;

      cueGainRef.current.connect(cueToneLowpassRef.current);
      cueToneLowpassRef.current.connect(cueTonePeakRef.current);
      cueTonePeakRef.current.connect(cueAnalyserRef.current);
    }
  };

  const applyAllDspParams = (profile: StageEqProfile) => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    ensureDspGraph();
    const curve = getSafetyCurve();

    if (
      fohHpfRef.current &&
      fohEqNodesRef.current.length === STAGE_EQ_18_BANDS.length &&
      fohHeadroomGainRef.current &&
      fohShaperRef.current
    ) {
      applyProfileToStageBusDspNodes(
        ctx,
        {
          hpf: fohHpfRef.current,
          eqBands: fohEqNodesRef.current,
          headroomGain: fohHeadroomGainRef.current,
          shaper: fohShaperRef.current,
          output: fohShaperRef.current,
        },
        profile,
        curve
      );
    }

    // Actualizar cadenas DSP de stems si el modo Multitrack Stems está activo
    stemBusDspChainsRef.current.forEach((chain) => {
      applyProfileToStageBusDspNodes(ctx, chain, profile, curve);
    });

    // Tono In-Ear del canal MÚSICOS (CUE)
    if (cueToneLowpassRef.current && cueTonePeakRef.current) {
      const now = ctx.currentTime;
      if (profile.cueTone === 'warm_wood') {
        cueToneLowpassRef.current.frequency.setTargetAtTime(3400, now, 0.02);
        cueTonePeakRef.current.frequency.setTargetAtTime(650, now, 0.02);
        cueTonePeakRef.current.gain.setTargetAtTime(2.5, now, 0.02);
      } else if (profile.cueTone === 'clear_voice') {
        cueToneLowpassRef.current.frequency.setTargetAtTime(12000, now, 0.02);
        cueTonePeakRef.current.frequency.setTargetAtTime(2100, now, 0.02);
        cueTonePeakRef.current.gain.setTargetAtTime(4.0, now, 0.02);
      } else {
        cueToneLowpassRef.current.frequency.setTargetAtTime(20000, now, 0.02);
        cueTonePeakRef.current.frequency.setTargetAtTime(1800, now, 0.02);
        cueTonePeakRef.current.gain.setTargetAtTime(0, now, 0.02);
      }
    }
  };

  const refreshHardwareDevices = async () => {
    const ctx = audioCtxRef.current;
    if (ctx) {
      setHardwareMaxChannels(ctx.destination.maxChannelCount || 2);
      const rawLat = ((ctx as any).baseLatency || 0) + ((ctx as any).outputLatency || 0);
      hardwareLatencyMsRef.current = Math.round(rawLat * 1000);
    }
    try {
      if (navigator.mediaDevices?.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = devices.filter((d) => d.kind === 'audiooutput');
        setAudioOutputs(outputs);

        const patchNow = multiChannelPatchRef.current;
        if (patchNow.sinkId || patchNow.sinkLabel) {
          const matched = findMatchingOutputDevice(outputs, patchNow.sinkId, patchNow.sinkLabel);
          if (matched && (matched.deviceId !== patchNow.sinkId || matched.label !== patchNow.sinkLabel)) {
            setMultiChannelPatch((prev) => ({
              ...prev,
              sinkId: matched.deviceId === 'default' ? '' : matched.deviceId,
              sinkLabel: matched.label || prev.sinkLabel,
            }));
          }
        }
      }
    } catch {}
  };

  const getSongCueSignature = (song: any): string => {
    return computeSongCueSignature(song);
  };

  const ensureLiveCueBuffersLoaded = async (ctx: AudioContext): Promise<number> => {
    if (!ctx || ctx.state === 'closed') return Object.keys(cueBuffersCacheRef.current).length;
    const existing = Object.keys(cueBuffersCacheRef.current).length;
    if (existing >= CUE_NAMES.length) return existing;
    if (cueLoadPromiseRef.current) return cueLoadPromiseRef.current;

    const promise = (async () => {
      try {
        const loaded = await loadCueBuffersWithLocalBunker(ctx);
        Object.assign(MODULE_VOICE_CUE_BUFFERS, loaded.cueBuffers);
        Object.assign(MODULE_VOICE_CUE_OFFSETS, loaded.cueOffsets);
        cueBuffersCacheRef.current = MODULE_VOICE_CUE_BUFFERS;
        cueOffsetsCacheRef.current = MODULE_VOICE_CUE_OFFSETS;
        return Object.keys(cueBuffersCacheRef.current).length;
      } catch (err) {
        console.warn('[LiveConcert] Error precargando voces guía en RAM:', err);
        return Object.keys(cueBuffersCacheRef.current).length;
      } finally {
        cueLoadPromiseRef.current = null;
      }
    })();

    cueLoadPromiseRef.current = promise;
    return promise;
  };

  const resolveCueBufferForSong = async (
    song: any,
    decodedFoh: AudioBuffer,
    decodedCue: AudioBuffer | null,
    forceRam = false,
    outputChannels: 1 | 2 = 2
  ): Promise<{ buffer: AudioBuffer; source: 'mix' | 'ram' } | null> => {
    const ctx = audioCtxRef.current;
    const needsRam = forceRam || !decodedCue || shouldSynthesizeLiveCueInRam(song);
    if (!needsRam && decodedCue) {
      return { buffer: decodedCue, source: 'mix' };
    }

    if (ctx && Number(song?.prompter_data?.bpm) > 0) {
      try {
        const loadedCount = await ensureLiveCueBuffersLoaded(ctx);
        if (loadedCount > 0 || !decodedCue) {
          const savedClick = song?.prompter_data?.mixConfig?.click;
          const savedCues = song?.prompter_data?.mixConfig?.cues;
          const synthBuf = await synthesizeLiveCueBuffer(
            ctx,
            song.prompter_data,
            decodedFoh.duration,
            cueBuffersCacheRef.current,
            cueOffsetsCacheRef.current,
            0.85,
            {
              exactPreRollSec: resolveEffectivePreRoll(song),
              clickVolume:
                typeof savedClick?.volume === 'number' && Number.isFinite(savedClick.volume)
                  ? savedClick.volume
                  : 0.8,
              clickPan:
                typeof savedClick?.pan === 'number' && Number.isFinite(savedClick.pan)
                  ? savedClick.pan
                  : 0,
              clickMuted: savedClick?.muted === true,
              cueVolume:
                typeof savedCues?.volume === 'number' && Number.isFinite(savedCues.volume)
                  ? savedCues.volume
                  : 0.85,
              cuePan:
                typeof savedCues?.pan === 'number' && Number.isFinite(savedCues.pan)
                  ? savedCues.pan
                  : 0,
              cueMuted: savedCues?.muted === true,
              outputChannels,
            }
          );
          return { buffer: synthBuf, source: 'ram' };
        }
      } catch (err) {
        console.warn('[LiveConcert] Fallo síntesis de Voz Guía en RAM, usando CUE exportado:', err);
      }
    }

    return decodedCue ? { buffer: decodedCue, source: 'mix' } : null;
  };

  const refreshActiveCueInRam = async (updatedSong: any) => {
    if (!audioCtxRef.current || !fohBufferRef.current || !updatedSong?.id) return;
    if (currentSongRef.current?.id !== updatedSong.id) return;
    const nextSig = `${updatedSong.id}|${getSongCueSignature(updatedSong)}`;
    if (nextSig === activeCueSignatureRef.current) return;
    if (!shouldSynthesizeLiveCueInRam(updatedSong)) return;

    const resolved = await resolveCueBufferForSong(
      updatedSong,
      fohBufferRef.current,
      cueBufferRef.current,
      true
    );
    if (resolved && currentSongRef.current?.id === updatedSong.id) {
      cueBufferRef.current = resolved.buffer;
      activeCueSignatureRef.current = nextSig;
      setLiveCueSource(resolved.source);
    }
  };

  useEffect(() => {
    if (isProjectorWindow) return;

    let alive = true;

    // 1. Hidratación Instantánea Offline-First desde IndexedDB (< 50 ms, 0 queries bloqueantes)
    Promise.all([
      readCachedLiveStageCatalog().catch(() => null),
      readLiveWavBunkerSummary().catch(() => ({})),
      readLocalVaultSummary().catch(() => null),
    ]).then(([cachedCatalog, wavSum, mp3Sum]) => {
      if (!alive) return;
      if (wavSum) setPcWavTracksBySongId(wavSum);
      if (mp3Sum) setPcVaultTracksBySongId(mp3Sum.tracksBySongId);

      if (cachedCatalog?.setlists?.length && moduleLiveConcertSnapshot.setlists.length === 0) {
        setSetlists(cachedCatalog.setlists);
        const savedId = sessionStorage.getItem('tandu_active_setlist_id');
        const targetId =
          savedId && cachedCatalog.setlists.some((s: any) => s.id === savedId)
            ? savedId
            : selectedSetlistIdRef.current || cachedCatalog.setlists[0]?.id || null;

        if (targetId && !selectedSetlistIdRef.current) {
          setSelectedSetlistId(targetId);
        }
        if (targetId && songsRef.current.length === 0) {
          const cachedSongs = buildOrderedSongsForSetlistFromCatalog(cachedCatalog, targetId);
          if (cachedSongs.length > 0) {
            setSongs(cachedSongs);
            setCurrentSongIndex(0);
          }
        }
      }

      // 2. Revalidación silenciosa en segundo plano si hay internet
      if (
        moduleLiveConcertSnapshot.setlists.length === 0 ||
        moduleLiveConcertSnapshot.dirtyFromStudio
      ) {
        void fetchSetlists();
      }
    });

    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    const initialSink =
      multiChannelPatchRef.current.sinkId && multiChannelPatchRef.current.sinkId !== 'default'
        ? multiChannelPatchRef.current.sinkId
        : '';
    try {
      audioCtxRef.current = new AudioContextClass(
        initialSink
          ? ({ latencyHint: 'interactive', sinkId: initialSink } as any)
          : { latencyHint: 'interactive' }
      );
    } catch {
      try {
        audioCtxRef.current = new AudioContextClass({ latencyHint: 'interactive' });
      } catch {
        audioCtxRef.current = new AudioContextClass();
      }
    }
    ensureDspGraph();
    applyAllDspParams(activeEqProfileRef.current);
    refreshHardwareDevices();
    void ensureLiveCueBuffersLoaded(audioCtxRef.current);
    void requestPersistentDeviceStorage();

    let deviceChangeTimer: number | null = null;
    const handleDeviceChange = () => {
      if (deviceChangeTimer) window.clearTimeout(deviceChangeTimer);
      deviceChangeTimer = window.setTimeout(() => {
        deviceChangeTimer = null;
        refreshHardwareDevices();
        buildRoutingGraph();
      }, 350);
    };
    navigator.mediaDevices?.addEventListener('devicechange', handleDeviceChange);

    return () => {
      alive = false;
      if (deviceChangeTimer) window.clearTimeout(deviceChangeTimer);
      loadAbortControllerRef.current?.abort();
      navigator.mediaDevices?.removeEventListener('devicechange', handleDeviceChange);
      pauseRef.current(true);
      if (audioCtxRef.current) audioCtxRef.current.close();
    };
  }, [isProjectorWindow]);

  // Aplicar Sink ID de interfaz USB Multicanal cuando cambia en el Patchbay
  useEffect(() => {
    if (isProjectorWindow) return;
    const ctx = audioCtxRef.current as any;
    if (!ctx || typeof ctx.setSinkId !== 'function') return;
    const targetSink = multiChannelPatch.sinkId || '';
    ctx
      .setSinkId(targetSink)
      .then(() => {
        setSinkSwitchError(false);
        if (audioCtxRef.current) {
          setHardwareMaxChannels(audioCtxRef.current.destination.maxChannelCount || 2);
          const rawLat =
            ((audioCtxRef.current as any).baseLatency || 0) +
            ((audioCtxRef.current as any).outputLatency || 0);
          hardwareLatencyMsRef.current = Math.round(rawLat * 1000);
          buildRoutingGraph();
        }
      })
      .catch((err: any) => {
        setSinkSwitchError(true);
        console.warn('[LiveConcert] setSinkId no disponible o rechazado:', err);
      });
  }, [multiChannelPatch.sinkId, isProjectorWindow]);

  useEffect(() => {
    if (isProjectorWindow) return;
    prefetchedSongRef.current = null;
    if (selectedSetlistId) {
      sessionStorage.setItem('tandu_active_setlist_id', selectedSetlistId);
      // Si ya tenemos las canciones de este Setlist en memoria y no hubo cambios en Studio, reutilizarlas al instante (0 queries)
      if (
        moduleLiveConcertSnapshot.selectedSetlistId === selectedSetlistId &&
        moduleLiveConcertSnapshot.songs.length > 0 &&
        !moduleLiveConcertSnapshot.dirtyFromStudio
      ) {
        if (songs.length === 0) {
          setSongs(moduleLiveConcertSnapshot.songs);
          setCurrentSongIndex(moduleLiveConcertSnapshot.currentSongIndex);
        }
        return;
      }
      moduleLiveConcertSnapshot.selectedSetlistId = selectedSetlistId;
      moduleLiveConcertSnapshot.dirtyFromStudio = false;

      // Mostrar de inmediato las canciones cacheadas en IndexedDB mientras se ejecuta Delta Sync ligero en paralelo
      readCachedLiveStageCatalog()
        .then((cat) => {
          const cachedSongs = buildOrderedSongsForSetlistFromCatalog(cat, selectedSetlistId);
          if (cachedSongs.length > 0 && selectedSetlistIdRef.current === selectedSetlistId) {
            setSongs(cachedSongs);
            setCurrentSongIndex(0);
          }
        })
        .catch(() => {});

      void fetchSetlistSongs(selectedSetlistId, {
        preserveCurrentSong:
          moduleLiveConcertSnapshot.selectedSetlistId === selectedSetlistId,
      });
    } else {
      moduleLiveConcertSnapshot.selectedSetlistId = null;
      moduleLiveConcertSnapshot.songs = [];
      moduleLiveConcertSnapshot.currentSongIndex = 0;
      setSongs([]);
      setCurrentSongIndex(0);
    }
  }, [selectedSetlistId, isProjectorWindow]);

  useEffect(() => {
    songsRef.current = songs;
    if (selectedSetlistId) {
      moduleLiveConcertSnapshot.selectedSetlistId = selectedSetlistId;
      moduleLiveConcertSnapshot.songs = songs;
    }
  }, [songs, selectedSetlistId]);
  useEffect(() => {
    currentSongIndexRef.current = currentSongIndex;
    moduleLiveConcertSnapshot.currentSongIndex = currentSongIndex;
  }, [currentSongIndex]);
  useEffect(() => {
    moduleLiveConcertSnapshot.setlists = setlists;
  }, [setlists]);
  useEffect(() => { currentSongRef.current = currentSong; }, [currentSong]);
  useEffect(() => { isLoadingRef.current = isLoading; }, [isLoading]);

  // Limpiar caché de prefetch al alternar CONSOLA VIVO ↔ MODO PRÁCTICA
  useEffect(() => {
    prefetchedSongRef.current = null;
  }, [playbackMode]);

  // Cargar audio al cambiar canción, URLs exportadas o modo (SIN cortar por alternar Wi-Fi In-Ear)
  useEffect(() => {
    if (isProjectorWindow) return;
    if (currentSong) {
      setIsVamping(false);
      vampRangeRef.current = { active: false, start: 0, end: 0 };
      loadSongAudio(currentSong, autoPlayOnLoadRef.current);
      autoPlayOnLoadRef.current = false;
    }
  }, [
    currentSongIndex,
    currentSong?.id,
    currentSong?.foh_mix_url,
    currentSong?.cue_mix_url,
    currentSong?.foh_mobile_url,
    currentSong?.cue_mobile_url,
    playbackMode,
    isProjectorWindow,
  ]);

  const wasBroadcastEnabledRef = useRef<boolean>(false);

  // Efecto no destructivo: al activar el interruptor Wi-Fi In-Ear, enviar estado inicial sin duplicar LOAD_SONG al cambiar canción
  useEffect(() => {
    const justEnabled = broadcastEnabled && !wasBroadcastEnabledRef.current;
    wasBroadcastEnabledRef.current = broadcastEnabled;
    if (isProjectorWindow || !justEnabled || !currentSong) return;

    const snap = buildMasterSyncSnapshot();
    if (snap.isPlaying) {
      broadcast(snap);
    } else {
      const nextInList = getNextSongInSetlist();
      broadcast({
        type: 'LOAD_SONG',
        setlistId: selectedSetlistId,
        songId: currentSong.id,
        cueSig: computeSongCueSignature(currentSong),
        nextSongId: nextInList?.id ?? null,
        songData: currentSong,
        nextSongData: nextInList,
        offset: pauseTimeRef.current,
      });
    }
  }, [broadcastEnabled, currentSong?.id, selectedSetlistId, isProjectorWindow]);

  // Pulso ultraligero de fase (Heartbeat cada 1.5s) mientras reproduce con Wi-Fi activo para mantener desvío <15ms en todos los celulares
  useEffect(() => {
    if (isProjectorWindow || !broadcastEnabled || !isPlaying) return;
    let tickCount = 0;
    const timer = window.setInterval(() => {
      const ctx = audioCtxRef.current;
      if (!isPlayingRef.current || !broadcastEnabledRef.current || !ctx) return;
      const curSong = currentSongRef.current;
      if (!curSong) return;
      tickCount += 1;
      const ctxNow = ctx.currentTime;
      const curGlobalOffset = Math.max(0, ctxNow - startTimeRef.current);
      const livePcLatMs =
        measureAudioContextOutputLatencyMs(ctx) || hardwareLatencyMsRef.current || 0;
      if (livePcLatMs > 0) {
        hardwareLatencyMsRef.current = livePcLatMs;
      }
      const startAt = computeMasterStartAtForContextTime(
        ctx,
        ctxNow,
        multiChannelPatchRef.current.syncOffsetMs || 0,
        livePcLatMs
      );
      const nextInList = getNextSongInSetlist();
      broadcast({
        type: 'HEARTBEAT',
        setlistId: selectedSetlistIdRef.current,
        songId: curSong.id,
        cueSig: computeSongCueSignature(curSong),
        nextSongId: nextInList?.id ?? null,
        ...(tickCount % 4 === 1 ? { songData: curSong, nextSongData: nextInList } : {}),
        isPlaying: true,
        startAt,
        offset: curGlobalOffset,
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [isPlaying, broadcastEnabled, isProjectorWindow, broadcast]);

  // Sincronizar DSP (EQ 18 Bandas, HPF, Limiter, Cue Tone) en vivo con cero clics
  useEffect(() => {
    if (isProjectorWindow) return;
    applyAllDspParams(activeEqProfile);
  }, [activeEqProfile, isProjectorWindow]);

  // Actualizar ganancias en tiempo real (Master, FOH Público y CUE Músicos)
  useEffect(() => {
    if (masterGainRef.current && audioCtxRef.current) {
      masterGainRef.current.gain.setTargetAtTime(masterVolume, audioCtxRef.current.currentTime, 0.03);
    }
  }, [masterVolume]);

  useEffect(() => {
    if (audioCtxRef.current) {
      const now = audioCtxRef.current.currentTime;
      if (fohGainRef.current) {
        fohGainRef.current.gain.setTargetAtTime(fohVolume, now, 0.03);
      }
      stemSourcesRef.current.forEach((entry) => {
        entry.gainNode.gain.setTargetAtTime(entry.baseVolume * fohVolume, now, 0.03);
      });
    }
  }, [fohVolume]);

  useEffect(() => {
    if (cueGainRef.current && audioCtxRef.current) {
      const effectiveCue = muteCueEmergency ? 0 : cueVolume;
      cueGainRef.current.gain.setTargetAtTime(effectiveCue, audioCtxRef.current.currentTime, 0.03);
    }
  }, [cueVolume, muteCueEmergency]);

  const headerFohMeterRef = useRef<HTMLDivElement | null>(null);
  const headerCueMeterRef = useRef<HTMLDivElement | null>(null);

  // Reconstruir matriz de ruteo en vivo al cambiar modo o parche multicanal
  useEffect(() => {
    if (isProjectorWindow) return;
    buildRoutingGraph();
  }, [routingMode, multiChannelPatch, hardwareMaxChannels, isProjectorWindow]);

  // Mini medidores VU de barra superior sin re-renders en React (0 setState en 60 FPS)
  useEffect(() => {
    if (isProjectorWindow || !isPlaying) {
      if (headerFohMeterRef.current) headerFohMeterRef.current.style.width = '0%';
      if (headerCueMeterRef.current) headerCueMeterRef.current.style.width = '0%';
      return;
    }
    let rafId = 0;
    let fohHold = 0;
    let cueHold = 0;
    const fohBuf = new Uint8Array(1024);
    const cueBuf = new Uint8Array(256);

    const tickHeaderMeters = () => {
      if (fohAnalyserRef.current && headerFohMeterRef.current) {
        fohAnalyserRef.current.getByteTimeDomainData(fohBuf);
        let peak = 0;
        for (let i = 0; i < fohBuf.length; i += 2) {
          const v = Math.abs((fohBuf[i] - 128) / 128);
          if (v > peak) peak = v;
        }
        fohHold = peak > fohHold ? peak : fohHold * 0.85 + peak * 0.15;
        headerFohMeterRef.current.style.width = `${Math.min(100, Math.round(fohHold * 100))}%`;
      }
      if (cueAnalyserRef.current && headerCueMeterRef.current) {
        cueAnalyserRef.current.getByteTimeDomainData(cueBuf);
        let peak = 0;
        for (let i = 0; i < cueBuf.length; i++) {
          const v = Math.abs((cueBuf[i] - 128) / 128);
          if (v > peak) peak = v;
        }
        cueHold = peak > cueHold ? peak : cueHold * 0.85 + peak * 0.15;
        headerCueMeterRef.current.style.width = `${Math.min(100, Math.round(cueHold * 100))}%`;
      }
      rafId = requestAnimationFrame(tickHeaderMeters);
    };

    rafId = requestAnimationFrame(tickHeaderMeters);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, isProjectorWindow]);

  const fetchSetlists = async () => {
    const { setlists: nextSetlists } = await syncLiveSetlistsWithBunker(FAKE_BAND_ID);
    if (nextSetlists && nextSetlists.length > 0) {
      setSetlists(nextSetlists);
      const savedId = sessionStorage.getItem('tandu_active_setlist_id');
      if (savedId && nextSetlists.some((s: any) => s.id === savedId)) {
        setSelectedSetlistId(savedId);
      } else if (!selectedSetlistId) {
        setSelectedSetlistId(nextSetlists[0].id);
      }
    }
  };

  const fetchSetlistSongs = async (
    setId: string,
    options?: { preserveCurrentSong?: boolean; forceFullPrompter?: boolean }
  ): Promise<any[]> => {
    const [deltaRes, vaultSum, wavSum] = await Promise.all([
      syncLiveSetlistSongsDeltaWithBunker(setId, {
        forceFullPrompter: options?.forceFullPrompter,
      }),
      readLocalVaultSummary().catch(() => null),
      readLiveWavBunkerSummary().catch(() => null),
    ]);

    if (vaultSum) {
      setPcVaultTracksBySongId(vaultSum.tracksBySongId);
    }
    if (wavSum) {
      setPcWavTracksBySongId(wavSum);
    }

    const mapped = deltaRes.songs || [];
    if (mapped.length === 0 && songsRef.current.length > 0 && deltaRes.fromCacheOnly) {
      return songsRef.current;
    }

    const prevActiveId = currentSongRef.current?.id;
    setSongs(mapped);

    if (options?.preserveCurrentSong && prevActiveId) {
      const keptIdx = mapped.findIndex((s) => s.id === prevActiveId);
      setCurrentSongIndex(keptIdx >= 0 ? keptIdx : 0);
    } else {
      setCurrentSongIndex(0);
    }
    return mapped;
  };

  // Actualizar Setlist completo desde Supabase (detecta cambios hechos en Stem Studio / Studio Prompter / Setlist Builder)
  const handleRefreshSetlistFromStudio = async () => {
    if (isRefreshingSong) return;
    setIsRefreshingSong(true);
    try {
      await fetchSetlists();
      if (selectedSetlistId) {
        const prevSongSnap = currentSongRef.current;
        const updatedList = await fetchSetlistSongs(selectedSetlistId, {
          preserveCurrentSong: true,
          forceFullPrompter: true,
        });
        prefetchedSongRef.current = null;
        pcRamAudioCacheRef.current.clear();
        MODULE_RAW_LINEAR_AUDIO_CACHE.clear();
        stemCacheRef.current.clear();
        stemRawCacheRef.current.clear();

        const nextActive =
          updatedList.find((s) => s.id === prevSongSnap?.id) ||
          updatedList[0] ||
          null;

        if (nextActive && !isPlayingRef.current) {
          await loadSongAudio(nextActive, false);
        }
        setSyncFeedback('¡Setlist actualizado con los cambios de Studio!');
        setTimeout(() => setSyncFeedback(null), 2800);
      }
    } catch (err) {
      console.warn('[LiveConcert] Error actualizando setlist:', err);
    } finally {
      setIsRefreshingSong(false);
    }
  };

  // Descargar y blindar en la memoria local de la PC (Respaldo MP3 + WAV Master en modo LIVE)
  const handleDownloadPendingSetlistToPc = useCallback(
    async (targetSongs?: any[], silent = false, includeWavMaster = true) => {
      const list = (targetSongs || songsRef.current || []) as PracticeSongItem[];
      if (list.length === 0 || isDownloadingSetlistToPcRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!silent) {
          setSyncFeedback('Modo Offline activo: reproduciendo desde memoria local del PC');
          setTimeout(() => setSyncFeedback(null), 2800);
        }
        return;
      }

      const mp3Readiness = evaluateInEarPlaylistReadiness(
        list,
        pcVaultTracksBySongIdRef.current
      );
      const pendingWavs =
        includeWavMaster && playbackModeRef.current === 'LIVE'
          ? list.filter((s) => {
              if (!s?.foh_mix_url) return false;
              const shield = evaluateLiveConcertSongShield(
                s,
                pcWavTracksBySongIdRef.current[s.id],
                pcVaultTracksBySongIdRef.current[s.id]
              );
              return !shield.hasLocalWav;
            })
          : [];

      if (mp3Readiness.pendingSongs.length === 0 && pendingWavs.length === 0) {
        if (!silent) {
          setSyncFeedback('¡Todo el Setlist está blindado en la memoria local del PC!');
          setTimeout(() => setSyncFeedback(null), 2500);
        }
        return;
      }

      setIsDownloadingSetlistToPc(true);
      isDownloadingSetlistToPcRef.current = true;
      let savedAny = 0;

      try {
        // 1. Asegurar respaldo ligero MP3 en Bóveda Cifrada (1:1 In-Ear + Failover instantáneo)
        if (mp3Readiness.pendingSongs.length > 0) {
          const res = await downloadInEarPlaylistToLocalVault({
            songs: list,
            tracksBySongId: pcVaultTracksBySongIdRef.current,
            onTrackSaved: (songId, meta) => {
              setPcVaultTracksBySongId((prev) => ({ ...prev, [songId]: meta }));
            },
            onSongProgress: ({ currentIndex, totalToDownload, songTitle }) => {
              setPcDownloadProgressMsg(
                `Respaldo Offline (${currentIndex}/${totalToDownload}): ${songTitle}`
              );
            },
          });
          setPcVaultTracksBySongId(res.summary.tracksBySongId);
          savedAny += res.downloadedCount;
        }

        // 2. En Consola En Vivo, persistir también los WAV Master por chunks en IndexedDB
        for (let i = 0; i < pendingWavs.length; i++) {
          const s = pendingWavs[i];
          if (!s?.foh_mix_url) continue;
          setPcDownloadProgressMsg(
            `Guardando WAV Master (${i + 1}/${pendingWavs.length}): ${s.title}`
          );
          try {
            await fetchAndCacheLiveWavChannel({
              song: s,
              channel: 'foh',
              url: s.foh_mix_url,
            });
            const wantsRamCue = !s.cue_mix_url || shouldSynthesizeLiveCueInRam(s);
            if (!wantsRamCue && s.cue_mix_url) {
              await fetchAndCacheLiveWavChannel({
                song: s,
                channel: 'cue',
                url: s.cue_mix_url,
              });
            }
            const wavMeta = await readLiveWavTrackMeta(s.id);
            if (wavMeta) {
              setPcWavTracksBySongId((prev) => ({ ...prev, [s.id]: wavMeta }));
            }
            savedAny += 1;
          } catch (wavErr) {
            console.warn('[LiveConcert] Omitido WAV de respaldo (MP3 ya guardado):', s.title, wavErr);
          }
        }

        if (!silent && savedAny > 0) {
          setSyncFeedback(
            '¡Setlist guardado en memoria local del PC (listo para tocar sin internet)!'
          );
          setTimeout(() => setSyncFeedback(null), 3000);
        }
      } catch (err) {
        console.warn('[LiveConcert] Error guardando setlist en memoria local PC:', err);
      } finally {
        setIsDownloadingSetlistToPc(false);
        isDownloadingSetlistToPcRef.current = false;
        setPcDownloadProgressMsg('');
      }
    },
    []
  );

  // Forzar re-descarga desde la nube (Volver a Descargar) de todo el Setlist o de una canción individual
  const handleForceRedownloadSetlistToPc = async () => {
    const list = (songsRef.current || []) as PracticeSongItem[];
    if (list.length === 0 || isDownloadingSetlistToPc) return;

    setIsDownloadingSetlistToPc(true);
    isDownloadingSetlistToPcRef.current = true;
    try {
      prefetchedSongRef.current = null;
      pcRamAudioCacheRef.current.clear();
      MODULE_RAW_LINEAR_AUDIO_CACHE.clear();
      stemCacheRef.current.clear();
      stemRawCacheRef.current.clear();

      const exportable = list.filter(
        (s) =>
          Boolean(
            s.foh_mobile_url || s.foh_mix_url || s.cue_mobile_url || s.cue_mix_url
          )
      );

      for (let i = 0; i < exportable.length; i++) {
        const s = exportable[i];
        setPcDownloadProgressMsg(
          `Re-descargando (${i + 1}/${exportable.length}): ${s.title}...`
        );
        const meta = await ensureSongMp3CachedInDevice({
          song: s,
          includeCue: true,
          forceRefresh: true,
        });
        setPcVaultTracksBySongId((prev) => ({ ...prev, [s.id]: meta }));

        if (playbackModeRef.current === 'LIVE' && s.foh_mix_url) {
          try {
            await fetchAndCacheLiveWavChannel({
              song: s,
              channel: 'foh',
              url: s.foh_mix_url,
              forceRefresh: true,
            });
            if (s.cue_mix_url && !shouldSynthesizeLiveCueInRam(s)) {
              await fetchAndCacheLiveWavChannel({
                song: s,
                channel: 'cue',
                url: s.cue_mix_url,
                forceRefresh: true,
              });
            }
            const wavMeta = await readLiveWavTrackMeta(s.id);
            if (wavMeta) {
              setPcWavTracksBySongId((prev) => ({ ...prev, [s.id]: wavMeta }));
            }
          } catch {}
        }
      }

      const [freshSummary, freshWavSummary] = await Promise.all([
        readLocalVaultSummary(),
        readLiveWavBunkerSummary(),
      ]);
      setPcVaultTracksBySongId(freshSummary.tracksBySongId);
      setPcWavTracksBySongId(freshWavSummary);

      if (currentSongRef.current && !isPlayingRef.current) {
        await loadSongAudio(currentSongRef.current, false);
      }
      setSyncFeedback('¡Setlist re-descargado y actualizado en la memoria del PC!');
      setTimeout(() => setSyncFeedback(null), 2800);
    } catch (err: any) {
      console.warn('[LiveConcert] Error re-descargando setlist:', err);
    } finally {
      setIsDownloadingSetlistToPc(false);
      isDownloadingSetlistToPcRef.current = false;
      setPcDownloadProgressMsg('');
    }
  };

  const handleRedownloadSingleSongToPc = async (
    song: any,
    e?: React.MouseEvent
  ) => {
    e?.stopPropagation();
    if (!song?.id || redownloadingSongId) return;

    setRedownloadingSongId(song.id);
    try {
      // Consultar versión más reciente de la canción en Supabase antes de re-descargar el audio
      const { data: freshRow } = await supabase
        .from('songs')
        .select('id, title, foh_mix_url, cue_mix_url, foh_mobile_url, cue_mobile_url, prompter_data')
        .eq('id', song.id)
        .single();

      const targetSong = freshRow ? { ...song, ...freshRow } : song;
      if (freshRow) {
        setSongs((prev) =>
          prev.map((s) => (s.id === song.id ? targetSong : s))
        );
        void upsertSingleLiveSongInBunker(targetSong);
      }

      // Invalidar entradas en RAM para esta canción
      invalidateSongInModuleRamCache(song.id);
      stemCacheRef.current.delete(song.id);
      stemRawCacheRef.current.delete(song.id);
      if (prefetchedSongRef.current?.songId === song.id) {
        prefetchedSongRef.current = null;
      }

      const meta = await ensureSongMp3CachedInDevice({
        song: targetSong,
        includeCue: true,
        forceRefresh: true,
      });
      setPcVaultTracksBySongId((prev) => ({ ...prev, [song.id]: meta }));

      if (playbackModeRef.current === 'LIVE' && targetSong.foh_mix_url) {
        try {
          await fetchAndCacheLiveWavChannel({
            song: targetSong,
            channel: 'foh',
            url: targetSong.foh_mix_url,
            forceRefresh: true,
          });
          if (targetSong.cue_mix_url && !shouldSynthesizeLiveCueInRam(targetSong)) {
            await fetchAndCacheLiveWavChannel({
              song: targetSong,
              channel: 'cue',
              url: targetSong.cue_mix_url,
              forceRefresh: true,
            });
          }
          const wavMeta = await readLiveWavTrackMeta(targetSong.id);
          if (wavMeta) {
            setPcWavTracksBySongId((prev) => ({ ...prev, [song.id]: wavMeta }));
          }
        } catch {}
      }

      if (currentSongRef.current?.id === song.id && !isPlayingRef.current) {
        await loadSongAudio(targetSong, false);
      }
      setSyncFeedback(`¡"${targetSong.title}" re-descargada en la memoria del PC!`);
      setTimeout(() => setSyncFeedback(null), 2500);
    } catch (err) {
      console.warn('[LiveConcert] Error re-descargando canción:', err);
    } finally {
      setRedownloadingSongId(null);
    }
  };

  const refreshSongData = async (targetSongId?: string, silent = false) => {
    const songId = targetSongId || currentSong?.id;
    if (!songId) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    if (!silent) setIsRefreshingSong(true);
    try {
      const { data, error } = await supabase
        .from('songs')
        .select('id, title, foh_mix_url, cue_mix_url, foh_mobile_url, cue_mobile_url, prompter_data')
        .eq('id', songId)
        .single();

      if (error) throw error;
      if (data) {
        const prevMatch =
          songsRef.current.find((s) => s.id === songId) ||
          (currentSongRef.current?.id === songId ? currentSongRef.current : null);
        const preserveLocal =
          unsavedArrangementSongIdsRef.current.has(songId) ||
          Boolean(pendingCloudArrangementBySongIdRef.current[songId]);
        const reconciledPd = reconcileIncomingPrompterWithLocalArrangement({
          localPrompterData: prevMatch?.prompter_data,
          incomingPrompterData: data.prompter_data,
          preserveUnsavedLocalArrangement: preserveLocal,
        });
        const mergedUpdatedSong = prevMatch
          ? { ...prevMatch, ...data, prompter_data: reconciledPd }
          : { ...data, prompter_data: reconciledPd };

        if (currentSongRef.current?.id === songId) {
          currentSongRef.current = mergedUpdatedSong;
        }
        const nextList = songsRef.current.map((s) => (s.id === songId ? mergedUpdatedSong : s));
        songsRef.current = nextList;
        moduleLiveConcertSnapshot.songs = nextList;
        setSongs(nextList);
        void upsertSingleLiveSongInBunker(mergedUpdatedSong);

        if (mergedUpdatedSong && currentSongRef.current?.id === songId) {
          const urlsChanged =
            mergedUpdatedSong.foh_mix_url !== prevMatch?.foh_mix_url ||
            mergedUpdatedSong.cue_mix_url !== prevMatch?.cue_mix_url ||
            mergedUpdatedSong.foh_mobile_url !== prevMatch?.foh_mobile_url ||
            mergedUpdatedSong.cue_mobile_url !== prevMatch?.cue_mobile_url;
          const prevArrSig = computeArrangementSignature(
            prevMatch?.prompter_data?.arrangement,
            prevMatch?.prompter_data?.sections
          );
          const nextArrSig = computeArrangementSignature(
            reconciledPd?.arrangement,
            reconciledPd?.sections
          );
          if (!urlsChanged && prevArrSig !== nextArrSig && !isPlayingRef.current) {
            void loadSongAudio(mergedUpdatedSong, false);
          } else if (!urlsChanged) {
            void refreshActiveCueInRam(mergedUpdatedSong);
          }
        }
        if (!silent) {
          setSyncFeedback('¡Letras sincronizadas!');
          setTimeout(() => setSyncFeedback(null), 2500);
        }
      }
    } catch (err: any) {
      console.warn('[LiveConcert] Error refreshing song data:', err);
    } finally {
      if (!silent) setIsRefreshingSong(false);
    }
  };

  // Escucha instantánea de cambios guardados en Lyric Studio / Studio Prompter (Cero Latencia <1ms en la misma máquina)
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel('tandu_stage_sync');
    bc.onmessage = (event) => {
      if (event.data?.senderId === 'live_concert_local') return;
      const msgType = event.data?.type;
      const incomingData = event.data?.prompter_data || event.data?.prompterData;
      if (
        (msgType === 'SONG_LYRICS_UPDATED' ||
          msgType === 'PROMPTER_UPDATED' ||
          msgType === 'LIVE_MIX_EXPORTED') &&
        event.data.songId &&
        incomingData
      ) {
        const { songId } = event.data;
        if (msgType === 'LIVE_MIX_EXPORTED' || msgType === 'PROMPTER_UPDATED') {
          invalidateSongInModuleRamCache(songId, msgType === 'LIVE_MIX_EXPORTED');
          if (prefetchedSongRef.current?.songId === songId) {
            prefetchedSongRef.current = null;
          }
        }
        const prevMatch =
          songsRef.current.find((s) => s.id === songId) ||
          (currentSongRef.current?.id === songId ? currentSongRef.current : null);
        const preserveLocal =
          unsavedArrangementSongIdsRef.current.has(songId) ||
          Boolean(pendingCloudArrangementBySongIdRef.current[songId]);
        const reconciledPd = reconcileIncomingPrompterWithLocalArrangement({
          localPrompterData: prevMatch?.prompter_data,
          incomingPrompterData: incomingData || prevMatch?.prompter_data,
          preserveUnsavedLocalArrangement: preserveLocal,
        });
        const updatedSongForCue = prevMatch
          ? {
              ...prevMatch,
              prompter_data: reconciledPd,
              ...(event.data.foh_mix_url ? { foh_mix_url: event.data.foh_mix_url } : {}),
              ...(event.data.cue_mix_url ? { cue_mix_url: event.data.cue_mix_url } : {}),
              ...(event.data.foh_mobile_url ? { foh_mobile_url: event.data.foh_mobile_url } : {}),
              ...(event.data.cue_mobile_url ? { cue_mobile_url: event.data.cue_mobile_url } : {}),
            }
          : null;
        if (updatedSongForCue) {
          if (currentSongRef.current?.id === songId) {
            currentSongRef.current = updatedSongForCue;
          }
          void upsertSingleLiveSongInBunker(updatedSongForCue);
        }
        const nextList = songsRef.current.map((s) =>
          s.id === songId && updatedSongForCue ? updatedSongForCue : s
        );
        songsRef.current = nextList;
        moduleLiveConcertSnapshot.songs = nextList;
        setSongs(nextList);

        if (msgType === 'PROMPTER_UPDATED' && updatedSongForCue && currentSongRef.current?.id === songId) {
          const prevArrSig = computeArrangementSignature(
            prevMatch?.prompter_data?.arrangement,
            prevMatch?.prompter_data?.sections
          );
          const nextArrSig = computeArrangementSignature(
            reconciledPd?.arrangement,
            reconciledPd?.sections
          );
          if (prevArrSig !== nextArrSig && !isPlayingRef.current) {
            void loadSongAudio(updatedSongForCue, false);
          } else {
            void refreshActiveCueInRam(updatedSongForCue);
          }
        }
        setSyncFeedback(
          msgType === 'LIVE_MIX_EXPORTED'
            ? '¡Mix En Vivo actualizado desde Studio!'
            : msgType === 'PROMPTER_UPDATED'
            ? '¡Prompter actualizado desde Studio!'
            : '¡Letras actualizadas en vivo!'
        );
        setTimeout(() => setSyncFeedback(null), 2500);
      }
    };

    return () => {
      bc.close();
    };
  }, []);

  // Supabase Realtime channel para sincronización entre diferentes computadoras/músicos
  useEffect(() => {
    if (isProjectorWindow) return;
    const channel = supabase
      .channel('live_concert_songs_sync')
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'songs' },
        (payload) => {
          if (payload.new && payload.new.id) {
            const updated = payload.new as any;
            if (prefetchedSongRef.current?.songId === updated.id) {
              prefetchedSongRef.current = null;
            }
            const prevMatch =
              songsRef.current.find((s) => s.id === updated.id) ||
              (currentSongRef.current?.id === updated.id ? currentSongRef.current : null);
            const preserveLocal =
              unsavedArrangementSongIdsRef.current.has(updated.id) ||
              Boolean(pendingCloudArrangementBySongIdRef.current[updated.id]);
            const reconciledPd = reconcileIncomingPrompterWithLocalArrangement({
              localPrompterData: prevMatch?.prompter_data,
              incomingPrompterData: updated.prompter_data || prevMatch?.prompter_data,
              preserveUnsavedLocalArrangement: preserveLocal,
            });
            const updatedSongForCue = prevMatch
              ? {
                  ...prevMatch,
                  prompter_data: reconciledPd,
                  title: updated.title || prevMatch.title,
                  ...(updated.foh_mix_url ? { foh_mix_url: updated.foh_mix_url } : {}),
                  ...(updated.cue_mix_url ? { cue_mix_url: updated.cue_mix_url } : {}),
                  ...(updated.foh_mobile_url ? { foh_mobile_url: updated.foh_mobile_url } : {}),
                  ...(updated.cue_mobile_url ? { cue_mobile_url: updated.cue_mobile_url } : {}),
                }
              : null;
            if (updatedSongForCue) {
              if (currentSongRef.current?.id === updated.id) {
                currentSongRef.current = updatedSongForCue;
              }
              void upsertSingleLiveSongInBunker(updatedSongForCue);
            }
            const nextList = songsRef.current.map((s) =>
              s.id === updated.id && updatedSongForCue ? updatedSongForCue : s
            );
            songsRef.current = nextList;
            moduleLiveConcertSnapshot.songs = nextList;
            setSongs(nextList);

            if (updatedSongForCue && currentSongRef.current?.id === updated.id) {
              const urlsChanged =
                updatedSongForCue.foh_mix_url !== prevMatch?.foh_mix_url ||
                updatedSongForCue.cue_mix_url !== prevMatch?.cue_mix_url ||
                updatedSongForCue.foh_mobile_url !== prevMatch?.foh_mobile_url ||
                updatedSongForCue.cue_mobile_url !== prevMatch?.cue_mobile_url;
              const prevArrSig = computeArrangementSignature(
                prevMatch?.prompter_data?.arrangement,
                prevMatch?.prompter_data?.sections
              );
              const nextArrSig = computeArrangementSignature(
                reconciledPd?.arrangement,
                reconciledPd?.sections
              );
              if (!urlsChanged && prevArrSig !== nextArrSig && !isPlayingRef.current) {
                void loadSongAudio(updatedSongForCue, false);
              } else if (!urlsChanged) {
                void refreshActiveCueInRam(updatedSongForCue);
              }
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [isProjectorWindow]);

  // Revalidar canción al regresar el foco a la ventana de Live Concert (solo si hay red)
  useEffect(() => {
    if (isProjectorWindow) return;
    const onFocus = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (currentSong?.id) {
        refreshSongData(currentSong.id, true);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [currentSong?.id, isProjectorWindow]);

  const buildArrangedStemsFromRaw = (
    ctx: AudioContext,
    rawList: DecodedStemBuffer[],
    songObj: any
  ): DecodedStemBuffer[] => {
    if (!songObj || rawList.length === 0 || !hasActiveLiveArrangement(songObj)) {
      return rawList;
    }
    const maxStemDur = rawList.reduce((m, s) => Math.max(m, s.buffer.duration || 0), 0);
    const compiled = compileLiveArrangement(songObj, maxStemDur > 0 ? maxStemDur : undefined, 0);
    if (!compiled.isActive) return rawList;
    return rawList.map((st) => ({
      ...st,
      buffer: assembleArrangedAudioBuffer(ctx, st.buffer, compiled, { preRollSec: 0 }),
    }));
  };

  const loadSongStemsForMultitrack = async (
    songId: string,
    targetSongOverride?: any
  ): Promise<DecodedStemBuffer[]> => {
    const ctx = audioCtxRef.current;
    if (!ctx || !songId) return [];

    const songObj =
      targetSongOverride ||
      songsRef.current.find((s) => s.id === songId) ||
      (currentSongRef.current?.id === songId ? currentSongRef.current : null);

    const cachedRaw = stemRawCacheRef.current.get(songId);
    if (cachedRaw) {
      const arranged = buildArrangedStemsFromRaw(ctx, cachedRaw, songObj);
      stemCacheRef.current.set(songId, arranged);
      if (currentSongRef.current?.id === songId) {
        activeStemsRef.current = arranged;
        setLoadedStemsSummary(
          arranged.map((st) => ({ id: st.id, name: st.name, group: st.group, volume: st.volume }))
        );
      }
      return arranged;
    }

    const inflight = stemInflightPromisesRef.current.get(songId);
    if (inflight) {
      return inflight;
    }

    const promise = (async () => {
      setIsLoadingStems(true);
      try {
        let rows: any[] | null = null;
        if (typeof navigator === 'undefined' || navigator.onLine !== false) {
          try {
            const { data, error } = await supabase
              .from('stems')
              .select('*')
              .eq('song_id', songId)
              .order('name');
            if (!error && Array.isArray(data)) {
              rows = data;
              void saveCachedSongStemsMeta(songId, data);
            }
          } catch {}
        }

        if (!rows) {
          rows = await readCachedSongStemsMeta(songId);
        }

        if (!rows || rows.length === 0) {
          if (currentSongRef.current?.id === songId) {
            activeStemsRef.current = [];
            setLoadedStemsSummary([]);
          }
          return [];
        }

        const hasSeparated = rows.length > 1 && rows.some((r: any) => !r.metadata?.is_master);
        const candidateRows = rows.filter((r: any) => {
          const lower = (r.name || '').toLowerCase();
          const isClickOrCue =
            lower.includes('click') || lower.includes('metronomo') || lower.includes('cue') || lower.includes('guia');
          if (isClickOrCue) return false;
          if (hasSeparated && r.metadata?.is_master) return false;
          return Boolean(r.file_url);
        });
        const hasAnySolo = candidateRows.some((r: any) => r.metadata?.solo === true);
        const activeRows = candidateRows.filter((r: any) => {
          if (r.metadata?.muted === true) return false;
          if (hasAnySolo && r.metadata?.solo !== true) return false;
          return true;
        });

        const decodedList: DecodedStemBuffer[] = [];
        await Promise.all(
          activeRows.map(async (row: any) => {
            try {
              const res = await fetch(row.file_url);
              if (!res.ok) return;
              const arr = await res.arrayBuffer();
              if (!audioCtxRef.current) return;
              const buf = await audioCtxRef.current.decodeAudioData(arr);
              const cat = detectInstrumentCategory(row.name || '', row.metadata?.instrument_icon);
              const group = mapInstrumentCategoryToBusGroup(cat);
              decodedList.push({
                id: row.id,
                name: row.name,
                category: cat,
                group,
                volume: row.metadata?.volume !== undefined ? Number(row.metadata.volume) : 0.8,
                pan: row.metadata?.pan !== undefined ? Number(row.metadata.pan) : 0,
                buffer: buf,
              });
            } catch (err) {
              console.warn('[LiveConcert] Stem decode skipped:', row.name, err);
            }
          })
        );

        if (stemRawCacheRef.current.size >= 2) {
          const oldestKey = stemRawCacheRef.current.keys().next().value;
          if (oldestKey) {
            stemRawCacheRef.current.delete(oldestKey);
            stemCacheRef.current.delete(oldestKey);
          }
        }
        stemRawCacheRef.current.set(songId, decodedList);
        const latestSongObj =
          songsRef.current.find((s) => s.id === songId) ||
          (currentSongRef.current?.id === songId ? currentSongRef.current : songObj);
        const arrangedList = buildArrangedStemsFromRaw(ctx, decodedList, latestSongObj);
        stemCacheRef.current.set(songId, arrangedList);
        if (currentSongRef.current?.id === songId) {
          activeStemsRef.current = arrangedList;
          setLoadedStemsSummary(
            arrangedList.map((st) => ({ id: st.id, name: st.name, group: st.group, volume: st.volume }))
          );
        }
        return arrangedList;
      } catch (err) {
        console.warn('[LiveConcert] Error cargando stems multitrack:', err);
        if (currentSongRef.current?.id === songId) {
          activeStemsRef.current = [];
          setLoadedStemsSummary([]);
        }
        return [];
      } finally {
        stemInflightPromisesRef.current.delete(songId);
        setIsLoadingStems(false);
      }
    })();

    stemInflightPromisesRef.current.set(songId, promise);
    return promise;
  };

  // Cargar stems automáticamente cuando el usuario activa Modo Multitrack Stems Separados
  useEffect(() => {
    if (isProjectorWindow || !currentSong?.id) return;
    if (routingMode === 'MultiChannel' && multiChannelPatch.consoleBusMode === 'multitrack_stems') {
      loadSongStemsForMultitrack(currentSong.id).then(() => {
        if (isPlayingRef.current) {
          pause(true);
          setTimeout(() => playRef.current(), 35);
        } else {
          buildRoutingGraph();
        }
      });
    } else if (isPlayingRef.current && stemSourcesRef.current.length > 0) {
      // Volvió de Multitrack Stems a Bus FOH mientras sonaba
      pause(true);
      setTimeout(() => playRef.current(), 35);
    }
  }, [multiChannelPatch.consoleBusMode, routingMode, currentSong?.id, isProjectorWindow]);

  const getPreRoll = (song: any) => {
    const s = song || currentSongRef.current || currentSong;
    return resolveEffectivePreRoll(s);
  };

  const getInitialPositionsForSong = (song: any) => {
    const preRoll = getPreRoll(song);
    if (skipPreRollRef.current && preRoll > 0) {
      return { globalOffset: preRoll, visualTime: 0 };
    }
    return { globalOffset: 0, visualTime: -preRoll };
  };

  const handleToggleSkipPreRoll = () => {
    (document.activeElement as HTMLElement)?.blur();
    setSkipPreRoll((prev) => {
      const next = !prev;
      skipPreRollRef.current = next;
      const curSong = currentSongRef.current;
      if (curSong && !isPlayingRef.current) {
        const preRoll = getPreRoll(curSong);
        // Si estamos en reposo al inicio de la canción (en zona pre-roll o en 0), reposicionar de inmediato
        if (pauseTimeRef.current <= preRoll + 0.05) {
          const nextGlobal = next ? preRoll : 0;
          const nextVisual = next ? 0 : -preRoll;
          pauseTimeRef.current = nextGlobal;
          setCurrentTime(nextVisual);
          setAudioTime(nextGlobal);
        }
      }
      return next;
    });
  };

  const getPcRamCacheKey = (song: any, mode: 'LIVE' | 'REHEARSAL' = playbackModeRef.current): string => {
    const fohSig = computeSongChannelSignature(song as PracticeSongItem, 'foh');
    const cueSig = computeSongChannelSignature(song as PracticeSongItem, 'cue');
    return `${mode}|${song?.id || ''}|${getSongCueSignature(song)}|${fohSig}|${cueSig}`;
  };

  const getRawLinearCacheKey = (song: any, mode: 'LIVE' | 'REHEARSAL' = playbackModeRef.current): string => {
    const fohSig = computeSongChannelSignature(song as PracticeSongItem, 'foh');
    const cueSig = computeSongChannelSignature(song as PracticeSongItem, 'cue');
    return `${mode}|${song?.id || ''}|${fohSig}|${cueSig}`;
  };

  const storeInRawLinearCache = (key: string, entry: PcRawLinearSongEntry) => {
    if (!key) return;
    if (MODULE_RAW_LINEAR_AUDIO_CACHE.has(key)) {
      MODULE_RAW_LINEAR_AUDIO_CACHE.delete(key);
    } else if (MODULE_RAW_LINEAR_AUDIO_CACHE.size >= 3) {
      const oldestKey = MODULE_RAW_LINEAR_AUDIO_CACHE.keys().next().value;
      if (oldestKey) {
        MODULE_RAW_LINEAR_AUDIO_CACHE.delete(oldestKey);
      }
    }
    MODULE_RAW_LINEAR_AUDIO_CACHE.set(key, entry);
  };

  const storeInPcRamCache = (
    key: string,
    entry: PcRamCachedSongEntry
  ) => {
    if (!key) return;
    if (pcRamAudioCacheRef.current.has(key)) {
      pcRamAudioCacheRef.current.delete(key);
    } else if (pcRamAudioCacheRef.current.size >= 4) {
      const oldestKey = pcRamAudioCacheRef.current.keys().next().value;
      if (oldestKey) {
        pcRamAudioCacheRef.current.delete(oldestKey);
      }
    }
    pcRamAudioCacheRef.current.set(key, entry);
  };

  const decodeBufferWithPcmFallback = async (
    ctx: AudioContext,
    arr: ArrayBuffer
  ): Promise<AudioBuffer> => {
    try {
      return await ctx.decodeAudioData(arr.slice(0));
    } catch (decodeErr) {
      const pcm = parsePcmWavToAudioBuffer(ctx, arr);
      if (pcm) return pcm;
      throw decodeErr;
    }
  };

  const resolveRawBackupMp3Buffers = async (
    song: any,
    signal?: AbortSignal,
    onStatus?: (msg: string) => void
  ): Promise<PcRawLinearSongEntry | null> => {
    const ctx = audioCtxRef.current;
    if (!ctx || !song?.id) return null;

    const fohBytes = await readDecryptedTrackArrayBuffer(song.id, 'foh');
    const cueBytes = await readDecryptedTrackArrayBuffer(song.id, 'cue');
    if (!fohBytes || fohBytes.byteLength === 0) return null;

    onStatus?.(`Modo Respaldo Offline: Cargando "${song.title}" desde Memoria Local...`);
    if (signal?.aborted || !audioCtxRef.current) {
      wipeAudioArrayBufferInRam(fohBytes);
      wipeAudioArrayBufferInRam(cueBytes);
      return null;
    }

    const decodedFoh = await ctx.decodeAudioData(fohBytes.slice(0));
    let decodedCue: AudioBuffer | null = null;
    if (cueBytes && cueBytes.byteLength > 0 && !signal?.aborted && audioCtxRef.current) {
      decodedCue = await ctx.decodeAudioData(cueBytes.slice(0)).catch(() => null);
    }

    wipeAudioArrayBufferInRam(fohBytes);
    wipeAudioArrayBufferInRam(cueBytes);

    const preRollSec = resolveEffectivePreRoll(song);
    return {
      rawFohBuffer: decodedFoh,
      rawCueBuffer: decodedCue,
      audioTier: 'mp3_failover',
      rawSourceMusicDurationSec: resolveSourceMusicDurationSec(song, decodedFoh.duration, preRollSec),
    };
  };

  /**
   * Motor dual resiliente LiveConcert + Compilador No Destructivo de Estructura En Vivo:
   * - `REHEARSAL` (Modo Práctica / In-Ear Wi-Fi): usa 100% MP3 de la Bóveda Local (`foh_mobile.mp3` + `cue_mobile.mp3`).
   * - `LIVE` (Consola Vivo): prioriza WAV Master sin pérdida desde RAM o Stage Bunker (IndexedDB) con failover automático a MP3 local.
   * - Mantiene intactos los buffers lineales en `MODULE_RAW_LINEAR_AUDIO_CACHE` para re-ensamblar arreglos en ~12 ms en RAM sin recargar disco/nube.
   */
  const resolveAndDecodeSongBuffers = async (
    song: any,
    mode: 'LIVE' | 'REHEARSAL',
    signal?: AbortSignal,
    onStatus?: (msg: string) => void
  ): Promise<PcRamCachedSongEntry | null> => {
    const ctx = audioCtxRef.current;
    if (!ctx || !song?.id) return null;

    const ramKey = getPcRamCacheKey(song, mode);
    const ramCached = pcRamAudioCacheRef.current.get(ramKey);
    if (ramCached) {
      pcRamAudioCacheRef.current.delete(ramKey);
      pcRamAudioCacheRef.current.set(ramKey, ramCached);
      return ramCached;
    }

    const rawKey = getRawLinearCacheKey(song, mode);
    let rawEntry = MODULE_RAW_LINEAR_AUDIO_CACHE.get(rawKey) || null;
    if (rawEntry) {
      MODULE_RAW_LINEAR_AUDIO_CACHE.delete(rawKey);
      MODULE_RAW_LINEAR_AUDIO_CACHE.set(rawKey, rawEntry);
    }

    // Obtener los AudioBuffer lineales fuente (desde caché RAM o desde Stage Bunker / Bóveda MP3 / Nube)
    if (!rawEntry) {
      if (mode === 'LIVE') {
        const wavFohUrl = song.foh_mix_url || song.foh_mobile_url;
        const wavCueUrl = song.cue_mix_url || song.cue_mobile_url;
        const wantsRamCue = !wavCueUrl || shouldSynthesizeLiveCueInRam(song);
        const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;

        const localWavFoh = await readLiveWavChannelFromBunker({
          songId: song.id,
          channel: 'foh',
          expectedSig: computeLiveWavChannelSig(song, 'foh'),
          allowStaleWhenOffline: true,
        });

        if (!localWavFoh && isOfflineNow) {
          rawEntry = await resolveRawBackupMp3Buffers(song, signal, onStatus);
          if (!rawEntry) {
            throw new Error('Sin conexión a internet y esta canción aún no fue guardada en el PC.');
          }
        } else if (!wavFohUrl && !localWavFoh) {
          rawEntry = await resolveRawBackupMp3Buffers(song, signal, onStatus);
          if (!rawEntry) return null;
        } else {
          const hasLocalMp3Backup = Boolean(
            pcVaultTracksBySongIdRef.current[song.id]?.hasFoh ||
              (await readLocalTrackMeta(song.id))?.hasFoh
          );
          try {
            onStatus?.(
              localWavFoh
                ? 'Cargando WAV sin pérdida desde Memoria Local del PC...'
                : 'Descargando WAV sin pérdida para Consola En Vivo...'
            );
            const [fohArr] = await Promise.all([
              localWavFoh
                ? Promise.resolve(localWavFoh)
                : fetchAndCacheLiveWavChannel({
                    song,
                    channel: 'foh',
                    url: wavFohUrl,
                    signal,
                    timeoutMs: hasLocalMp3Backup ? 8000 : 45000,
                  }),
              wantsRamCue ? ensureLiveCueBuffersLoaded(ctx) : Promise.resolve(0),
            ]);
            if (signal?.aborted || !audioCtxRef.current) return null;

            const decodedFoh = await decodeBufferWithPcmFallback(ctx, fohArr);
            if (signal?.aborted || !audioCtxRef.current) return null;

            let rawDecodedCue: AudioBuffer | null = null;
            if (!wantsRamCue && wavCueUrl) {
              try {
                const cueArr = await fetchAndCacheLiveWavChannel({
                  song,
                  channel: 'cue',
                  url: wavCueUrl,
                  signal,
                  timeoutMs: hasLocalMp3Backup ? 8000 : 45000,
                });
                if (signal?.aborted || !audioCtxRef.current) return null;
                rawDecodedCue = await decodeBufferWithPcmFallback(ctx, cueArr);
              } catch (cueErr: any) {
                if (cueErr?.name === 'AbortError') throw cueErr;
                rawDecodedCue = null;
              }
            }

            readLiveWavTrackMeta(song.id)
              .then((meta) => {
                if (meta) setPcWavTracksBySongId((prev) => ({ ...prev, [song.id]: meta }));
              })
              .catch(() => {});

            const preRollSec = resolveEffectivePreRoll(song);
            rawEntry = {
              rawFohBuffer: decodedFoh,
              rawCueBuffer: rawDecodedCue,
              audioTier: 'wav_master',
              rawSourceMusicDurationSec: resolveSourceMusicDurationSec(song, decodedFoh.duration, preRollSec),
            };
          } catch (wavErr: any) {
            if (wavErr?.name === 'AbortError' || signal?.aborted) throw wavErr;
            rawEntry = await resolveRawBackupMp3Buffers(song, signal, onStatus);
            if (!rawEntry) throw wavErr;
            console.warn('[LiveConcert] Failover automático a respaldo MP3 local:', song.title);
          }
        }
      } else {
        // RUTA 2: MODO ENSAYO / PRÁCTICA (MP3 1:1 con celulares In-Ear)
        const cueSrc = resolvePreferredMp3Source(song as PracticeSongItem, 'cue');
        const storedMeta =
          (await readLocalTrackMeta(song.id)) ||
          pcVaultTracksBySongIdRef.current[song.id];
        const ev = evaluateSongVaultState(song as PracticeSongItem, storedMeta);

        let fohBytes = await readDecryptedTrackArrayBuffer(song.id, 'foh');
        let cueBytes = await readDecryptedTrackArrayBuffer(song.id, 'cue');

        const wantsRamCueEarly = shouldSynthesizeCueInRehearsalMp3Mode(
          song,
          Boolean(cueSrc.url || (cueBytes && cueBytes.byteLength > 0))
        );

        const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
        const needsVaultDownload =
          !fohBytes ||
          (!isOfflineNow && ev.status === 'update_available') ||
          (!isOfflineNow && !wantsRamCueEarly && cueSrc.url && (!cueBytes || ev.cueNeedsDownload));

        if (needsVaultDownload) {
          if (isOfflineNow) {
            throw new Error(`Sin conexión y "${song.title}" aún no está guardada en el PC.`);
          }
          onStatus?.(
            `Descargando MP3 de ensayo "${song.title}" en Memoria Local del PC...`
          );
          const [updatedMeta] = await Promise.all([
            ensureSongMp3CachedInDevice({
              song: song as PracticeSongItem,
              includeCue: true,
              signal,
              onProgress: (msg) => {
                if (msg) onStatus?.(msg);
              },
            }),
            wantsRamCueEarly ? ensureLiveCueBuffersLoaded(ctx) : Promise.resolve(0),
          ]);
          if (signal?.aborted) return null;
          setPcVaultTracksBySongId((prev) => ({
            ...prev,
            [song.id]: updatedMeta,
          }));
          fohBytes = await readDecryptedTrackArrayBuffer(song.id, 'foh');
          cueBytes = await readDecryptedTrackArrayBuffer(song.id, 'cue');
        } else {
          onStatus?.('Preparando MP3 de ensayo desde Memoria Local del PC (1:1 In-Ear)...');
          if (wantsRamCueEarly) {
            await ensureLiveCueBuffersLoaded(ctx);
          }
        }

        if (signal?.aborted || !audioCtxRef.current || !fohBytes) return null;

        const decodedFoh = await ctx.decodeAudioData(fohBytes.slice(0));
        let rawDecodedCue: AudioBuffer | null = null;
        if (cueBytes && cueBytes.byteLength > 0 && !signal?.aborted && audioCtxRef.current) {
          rawDecodedCue = await ctx.decodeAudioData(cueBytes.slice(0)).catch(() => null);
        }

        wipeAudioArrayBufferInRam(fohBytes);
        wipeAudioArrayBufferInRam(cueBytes);

        const preRollSec = resolveEffectivePreRoll(song);
        rawEntry = {
          rawFohBuffer: decodedFoh,
          rawCueBuffer: rawDecodedCue,
          audioTier: 'mp3_rehearsal',
          rawSourceMusicDurationSec: resolveSourceMusicDurationSec(song, decodedFoh.duration, preRollSec),
        };
      }

      if (rawEntry) {
        storeInRawLinearCache(rawKey, rawEntry);
      }
    }

    if (!rawEntry || signal?.aborted || !audioCtxRef.current) return null;

    if (song.id) {
      setRawSourceMusicDurBySongId((prev) =>
        prev[song.id] === rawEntry!.rawSourceMusicDurationSec
          ? prev
          : { ...prev, [song.id]: rawEntry!.rawSourceMusicDurationSec }
      );
    }

    const preRollSec = resolveEffectivePreRoll(song);
    const lyricMap = resolveLyricsTimeMapping(song);
    const compiled = compileLiveArrangement(
      song,
      rawEntry.rawSourceMusicDurationSec,
      lyricMap.lyricReferencePreRollSec
    );

    // Camino A: Arreglo En Vivo activo -> ensamblar PCM en RAM (~12ms) + Voz Guía predictiva 1 compás antes de cada salto
    if (compiled.isActive) {
      onStatus?.('Ensamblando estructura en vivo en RAM (cero cortes)...');
      const arrangedFoh = assembleArrangedAudioBuffer(ctx, rawEntry.rawFohBuffer, compiled, {
        preRollSec,
      });
      const outChannels: 1 | 2 =
        rawEntry.audioTier === 'wav_master' && mode === 'LIVE' ? 2 : 1;

      const arrangedSongForCue = {
        ...song,
        prompter_data: compiled.projectedPrompterData,
      };
      let resolvedCue = await resolveCueBufferForSong(
        arrangedSongForCue,
        arrangedFoh,
        null,
        true,
        outChannels
      );

      if (!resolvedCue && rawEntry.rawCueBuffer) {
        const arrangedCue = assembleArrangedAudioBuffer(ctx, rawEntry.rawCueBuffer, compiled, {
          preRollSec,
        });
        resolvedCue = { buffer: arrangedCue, source: 'mix' };
      }

      if (!resolvedCue) {
        throw new Error('No se pudo preparar el canal CUE del arreglo en vivo.');
      }

      const arrangedResult: PcRamCachedSongEntry = {
        fohBuffer: arrangedFoh,
        cueBuffer: resolvedCue.buffer,
        cueSource: resolvedCue.source,
        audioTier: rawEntry.audioTier,
      };
      storeInPcRamCache(ramKey, arrangedResult);
      return arrangedResult;
    }

    // Camino B: Estructura Original Lineal (1:1)
    let resolvedCue: { buffer: AudioBuffer; source: 'mix' | 'ram' } | null = null;
    if (rawEntry.audioTier === 'wav_master' && mode === 'LIVE') {
      const wavCueUrl = song.cue_mix_url || song.cue_mobile_url;
      const wantsRamCue = !wavCueUrl || shouldSynthesizeLiveCueInRam(song);
      if (wantsRamCue) {
        resolvedCue = await resolveCueBufferForSong(song, rawEntry.rawFohBuffer, null, true, 2);
      } else {
        resolvedCue = await resolveCueBufferForSong(song, rawEntry.rawFohBuffer, rawEntry.rawCueBuffer, false, 2);
      }
      if (!resolvedCue && Number(song?.prompter_data?.bpm) > 0) {
        resolvedCue = await resolveCueBufferForSong(song, rawEntry.rawFohBuffer, null, true, 2);
      }
    } else {
      const wantsRamCue = shouldSynthesizeCueInRehearsalMp3Mode(
        song,
        Boolean(rawEntry.rawCueBuffer)
      );
      if (!wantsRamCue && rawEntry.rawCueBuffer) {
        resolvedCue = { buffer: rawEntry.rawCueBuffer, source: 'mix' };
      } else {
        resolvedCue = await resolveCueBufferForSong(
          song,
          rawEntry.rawFohBuffer,
          rawEntry.rawCueBuffer,
          true,
          1
        );
        if (!resolvedCue && rawEntry.rawCueBuffer) {
          resolvedCue = { buffer: rawEntry.rawCueBuffer, source: 'mix' };
        }
      }
    }

    if (!resolvedCue) {
      throw new Error('No se pudo preparar el canal CUE de músicos.');
    }

    const result: PcRamCachedSongEntry = {
      fohBuffer: rawEntry.rawFohBuffer,
      cueBuffer: resolvedCue.buffer,
      cueSource: resolvedCue.source,
      audioTier: rawEntry.audioTier,
    };
    storeInPcRamCache(ramKey, result);
    return result;
  };

  // Cola P2 cortés: respalda silenciosamente 1 canción a la vez solo cuando ni P0 ni P1 están ocupados
  const bgQueueTimerRef = useRef<number | null>(null);
  const bgQueueRunningRef = useRef<boolean>(false);

  const schedulePoliteBackgroundBackup = useCallback(() => {
    if (bgQueueTimerRef.current) window.clearTimeout(bgQueueTimerRef.current);
    bgQueueTimerRef.current = window.setTimeout(async () => {
      bgQueueTimerRef.current = null;
      if (
        bgQueueRunningRef.current ||
        isLoadingRef.current ||
        isPrefetchingRef.current ||
        isDownloadingSetlistToPcRef.current
      ) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      const list = (songsRef.current || []) as PracticeSongItem[];
      const readiness = evaluateInEarPlaylistReadiness(
        list,
        pcVaultTracksBySongIdRef.current
      );
      if (readiness.pendingSongs.length === 0) return;

      bgQueueRunningRef.current = true;
      try {
        for (const pendingSong of readiness.pendingSongs) {
          if (
            isLoadingRef.current ||
            isPrefetchingRef.current ||
            isDownloadingSetlistToPcRef.current ||
            (typeof navigator !== 'undefined' && navigator.onLine === false)
          ) {
            break;
          }
          const savedMeta = await ensureSongMp3CachedInDevice({
            song: pendingSong,
            includeCue: true,
          });
          setPcVaultTracksBySongId((prev) => ({ ...prev, [pendingSong.id]: savedMeta }));
        }
      } catch {
        // Silencioso: no interrumpir el show por errores de fondo
      } finally {
        bgQueueRunningRef.current = false;
      }
    }, 1500);
  }, []);

  useEffect(() => {
    return () => {
      if (bgQueueTimerRef.current) window.clearTimeout(bgQueueTimerRef.current);
    };
  }, []);

  const loadSongAudio = async (song: any, shouldAutoPlay = false) => {
    if (!audioCtxRef.current) return;

    const reqId = ++loadRequestIdRef.current;
    loadAbortControllerRef.current?.abort();
    const abortController = new AbortController();
    loadAbortControllerRef.current = abortController;

    pause(true);
    const { globalOffset: initGlobal, visualTime: initVisual } =
      getInitialPositionsForSong(song);
    setCurrentTime(initVisual);
    setAudioTime(initGlobal);
    pauseTimeRef.current = initGlobal;
    projectorSyncClockRef.current?.(initVisual);
    activeStemsRef.current = [];
    setLoadedStemsSummary([]);
    setActiveAudioTier(null);

    const mode = playbackModeRef.current;
    const targetFohUrl =
      mode === 'REHEARSAL'
        ? song.foh_mobile_url || song.foh_mix_url
        : song.foh_mix_url || song.foh_mobile_url;
    const targetCueUrl =
      mode === 'REHEARSAL'
        ? song.cue_mobile_url || song.cue_mix_url
        : song.cue_mix_url || song.cue_mobile_url;
    const songCueSig = getSongCueSignature(song);
    const fullCueSig = `${song.id}|${songCueSig}`;
    const ramKey = getPcRamCacheKey(song, mode);

    // 1. Verificar Caché RAM o Prefetch de la siguiente canción (Transición en 0ms sin red ni espera)
    const ramCached = pcRamAudioCacheRef.current.get(ramKey);
    const prefetched = prefetchedSongRef.current;
    const matchedPrefetch =
      prefetched &&
      prefetched.songId === song.id &&
      prefetched.playbackMode === mode &&
      prefetched.fohUrl === (targetFohUrl || '') &&
      prefetched.cueUrl === (targetCueUrl || '') &&
      prefetched.cueSignature === songCueSig
        ? prefetched
        : null;

    const instantHit =
      ramCached ||
      (matchedPrefetch
        ? {
            fohBuffer: matchedPrefetch.fohBuffer,
            cueBuffer: matchedPrefetch.cueBuffer,
            cueSource: matchedPrefetch.cueSource,
            audioTier: matchedPrefetch.audioTier,
          }
        : null);

    if (instantHit) {
      if (matchedPrefetch) {
        storeInPcRamCache(ramKey, instantHit);
        prefetchedSongRef.current = null;
      }
      fohBufferRef.current = instantHit.fohBuffer;
      cueBufferRef.current = instantHit.cueBuffer;
      activeCueSignatureRef.current = fullCueSig;
      setLiveCueSource(instantHit.cueSource);
      setActiveAudioTier(instantHit.audioTier || (mode === 'REHEARSAL' ? 'mp3_rehearsal' : 'wav_master'));
      const dur = instantHit.fohBuffer.duration;
      totalDurationRef.current = dur;
      setTotalDuration(dur);
      setLoadStatus('');

      const nextInSetlist = getNextSongInSetlist();
      if (broadcastEnabledRef.current) {
        broadcast({
          type: 'LOAD_SONG',
          setlistId: selectedSetlistIdRef.current,
          songId: song.id,
          cueSig: songCueSig,
          songData: song,
          nextSongData: nextInSetlist,
          offset: initGlobal,
        });
      }

      if (
        routingModeRef.current === 'MultiChannel' &&
        multiChannelPatchRef.current.consoleBusMode === 'multitrack_stems'
      ) {
        await loadSongStemsForMultitrack(song.id, song);
        if (loadRequestIdRef.current !== reqId) return;
      }

      if (nextInSetlist) {
        void prefetchNextSong(nextInSetlist).finally(() => schedulePoliteBackgroundBackup());
      } else {
        schedulePoliteBackgroundBackup();
      }

      if (shouldAutoPlay) {
        setTimeout(() => {
          if (loadRequestIdRef.current === reqId) playRef.current();
        }, 20);
      }
      return;
    }

    if (
      prefetched &&
      (prefetched.songId === song.id || prefetched.playbackMode !== mode)
    ) {
      prefetchedSongRef.current = null;
    }

    fohBufferRef.current = null;
    cueBufferRef.current = null;
    activeCueSignatureRef.current = '';
    setLiveCueSource('mix');
    totalDurationRef.current = 0;
    setTotalDuration(0);

    const canSynthesizeRamCue = Number(song?.prompter_data?.bpm) > 0;
    const shieldInfo = evaluateLiveConcertSongShield(
      song,
      pcWavTracksBySongIdRef.current[song.id],
      pcVaultTracksBySongIdRef.current[song.id]
    );
    if ((!targetFohUrl || (!targetCueUrl && !canSynthesizeRamCue)) && !shieldInfo.isProtectedOffline) {
      setIsLoading(false);
      setLoadStatus(
        mode === 'REHEARSAL'
          ? 'Falta exportar el MP3 de ensayo de esta canción en Studio Prompter.'
          : 'Falta exportar el Mix En Vivo de esta canción en Studio Prompter.'
      );
      return;
    }

    setIsLoading(true);
    setLoadStatus('Preparando pista desde Memoria Local del PC...');

    try {
      const resolved = await resolveAndDecodeSongBuffers(
        song,
        mode,
        abortController.signal,
        (msg) => {
          if (loadRequestIdRef.current === reqId) setLoadStatus(msg);
        }
      );
      if (loadRequestIdRef.current !== reqId || !resolved) return;

      fohBufferRef.current = resolved.fohBuffer;
      cueBufferRef.current = resolved.cueBuffer;
      activeCueSignatureRef.current = fullCueSig;
      setLiveCueSource(resolved.cueSource);
      setActiveAudioTier(resolved.audioTier || (mode === 'REHEARSAL' ? 'mp3_rehearsal' : 'wav_master'));
      totalDurationRef.current = resolved.fohBuffer.duration;
      setTotalDuration(resolved.fohBuffer.duration);

      if (
        routingModeRef.current === 'MultiChannel' &&
        multiChannelPatchRef.current.consoleBusMode === 'multitrack_stems'
      ) {
        setLoadStatus('Cargando stems discretos multicanal para consola...');
        await loadSongStemsForMultitrack(song.id, song);
        if (loadRequestIdRef.current !== reqId) return;
      }

      setLoadStatus('');

      const nextInSetlist = getNextSongInSetlist();
      if (broadcastEnabledRef.current) {
        broadcast({
          type: 'LOAD_SONG',
          setlistId: selectedSetlistIdRef.current,
          songId: song.id,
          cueSig: songCueSig,
          songData: song,
          nextSongData: nextInSetlist,
          offset: initGlobal,
        });
      }

      // Pre-decodificar inmediatamente la siguiente canción (P1) y después respaldar en cola P2
      if (nextInSetlist) {
        void prefetchNextSong(nextInSetlist).finally(() => schedulePoliteBackgroundBackup());
      } else {
        schedulePoliteBackgroundBackup();
      }

      if (shouldAutoPlay) {
        setTimeout(() => {
          if (loadRequestIdRef.current === reqId) playRef.current();
        }, 25);
      }
    } catch (e: any) {
      if (e?.name === 'AbortError' || loadRequestIdRef.current !== reqId) return;
      console.error(e);
      setLoadStatus('Error al cargar audio: ' + e.message);
    } finally {
      if (loadRequestIdRef.current === reqId) {
        setIsLoading(false);
      }
    }
  };

  const prefetchNextSong = async (nextSong: any) => {
    if (!audioCtxRef.current || isPrefetchingRef.current || !nextSong?.id)
      return;
    const mode = playbackModeRef.current;
    const targetFohUrl =
      mode === 'REHEARSAL'
        ? nextSong.foh_mobile_url || nextSong.foh_mix_url
        : nextSong.foh_mix_url || nextSong.foh_mobile_url;
    const targetCueUrl =
      mode === 'REHEARSAL'
        ? nextSong.cue_mobile_url || nextSong.cue_mix_url
        : nextSong.cue_mix_url || nextSong.cue_mobile_url;
    const canSynthesizeRamCue = Number(nextSong?.prompter_data?.bpm) > 0;
    const shieldInfo = evaluateLiveConcertSongShield(
      nextSong,
      pcWavTracksBySongIdRef.current[nextSong.id],
      pcVaultTracksBySongIdRef.current[nextSong.id]
    );

    if ((!targetFohUrl || (!targetCueUrl && !canSynthesizeRamCue)) && !shieldInfo.isProtectedOffline) return;

    const cueSignature = getSongCueSignature(nextSong);

    // Notificar a los celulares In-Ear para que también pre-decodifiquen la siguiente canción en RAM
    if (broadcastEnabledRef.current) {
      broadcast({
        type: 'PREFETCH_SONG',
        setlistId: selectedSetlistIdRef.current,
        songId: nextSong.id,
        nextSongData: nextSong,
      });
    }

    isPrefetchingRef.current = true;
    try {
      const resolved = await resolveAndDecodeSongBuffers(nextSong, mode);
      if (!resolved || playbackModeRef.current !== mode) return;
      prefetchedSongRef.current = {
        songId: nextSong.id,
        playbackMode: mode,
        fohUrl: targetFohUrl || '',
        cueUrl: targetCueUrl || '',
        cueSignature,
        cueSource: resolved.cueSource,
        audioTier: resolved.audioTier,
        fohBuffer: resolved.fohBuffer,
        cueBuffer: resolved.cueBuffer,
      };
    } catch {
      prefetchedSongRef.current = null;
    } finally {
      isPrefetchingRef.current = false;
    }
  };

  const isUsingMultitrackStems = (): boolean => {
    const ctx = audioCtxRef.current;
    if (!ctx) return false;
    const maxCh = ctx.destination.maxChannelCount || 2;
    return (
      routingModeRef.current === 'MultiChannel' &&
      maxCh >= 4 &&
      multiChannelPatchRef.current.consoleBusMode === 'multitrack_stems' &&
      activeStemsRef.current.length > 0
    );
  };

  const buildRoutingGraph = () => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;

    ensureDspGraph();
    applyAllDspParams(activeEqProfileRef.current);

    // Desconectar únicamente la cola de ruteo (sin cortar sources activos -> cambio de ruteo sin glitch)
    try { fohAnalyserRef.current?.disconnect(); } catch {}
    try { cueAnalyserRef.current?.disconnect(); } catch {}
    try { fohPannerRef.current?.disconnect(); } catch {}
    try { cuePannerRef.current?.disconnect(); } catch {}
    try { fohSplitterRef.current?.disconnect(); } catch {}
    try { cueSplitterRef.current?.disconnect(); } catch {}
    try { cueMonoSumGainRef.current?.disconnect(); } catch {}
    try { mergerRef.current?.disconnect(); } catch {}
    try { masterGainRef.current?.disconnect(); } catch {}

    stemSourcesRef.current.forEach((st) => {
      try { st.pannerNode.disconnect(); } catch {}
    });
    stemTailNodesRef.current.forEach((n) => {
      try { n.disconnect(); } catch {}
    });
    stemTailNodesRef.current = [];
    stemBusDspChainsRef.current = [];

    const maxChannels = ctx.destination.maxChannelCount || 2;
    setHardwareMaxChannels(maxChannels);

    const reqRoutingMode = routingModeRef.current;
    const patch = multiChannelPatchRef.current;
    // PROTECCIÓN CRÍTICA DE ESCENARIO: Si el hardware tiene <4 canales, jamás caer a StereoInEar (filtraría Click al público) -> usar StereoSplit (L=CUE, R=FOH)
    let actualRoutingMode: 'StereoInEar' | 'StereoSplit' | 'MultiChannel' = reqRoutingMode;
    if (reqRoutingMode === 'MultiChannel' && maxChannels < 4) {
      actualRoutingMode = 'StereoSplit';
    }

    if (actualRoutingMode === 'MultiChannel') {
      const targetChannels = computeRequiredMergerChannels(
        patch,
        maxChannels,
        activeStemsRef.current
      );

      const { activeChannels } = configureDiscreteMultichannelDestination(ctx, targetChannels);

      if (masterGainRef.current) {
        masterGainRef.current.channelCount = activeChannels;
        masterGainRef.current.channelCountMode = 'explicit';
        masterGainRef.current.channelInterpretation = 'discrete';
        masterGainRef.current.gain.value = masterVolumeRef.current;
        masterGainRef.current.connect(ctx.destination);
      }

      mergerRef.current = ctx.createChannelMerger(activeChannels);
      mergerRef.current.channelInterpretation = 'discrete';
      mergerRef.current.connect(masterGainRef.current!);

      // 1. Conectar Bus MÚSICOS (CUE = Click + Guía) con Balance L/R independiente
      cueSplitterRef.current = ctx.createChannelSplitter(2);
      cueAnalyserRef.current!.connect(cueSplitterRef.current);
      const { leftGain: cueLVol, rightGain: cueRVol } = computeCueBalanceGains(patch.cueBalance);
      const cueBalL = ctx.createGain();
      cueBalL.gain.value = cueLVol;
      const cueBalR = ctx.createGain();
      cueBalR.gain.value = cueRVol;
      stemTailNodesRef.current.push(cueBalL, cueBalR);
      cueSplitterRef.current.connect(cueBalL, 0);
      cueSplitterRef.current.connect(cueBalR, 1);

      const cuePatch = resolveCueIndices(patch.cueRouting, activeChannels);
      if (cuePatch.isMono) {
        cueMonoSumGainRef.current = ctx.createGain();
        cueMonoSumGainRef.current.gain.value = 0.707;
        cueBalL.connect(cueMonoSumGainRef.current);
        cueBalR.connect(cueMonoSumGainRef.current);
        cueMonoSumGainRef.current.connect(mergerRef.current, 0, cuePatch.leftIdx);
      } else {
        cueBalL.connect(mergerRef.current, 0, cuePatch.leftIdx);
        cueBalR.connect(mergerRef.current, 0, cuePatch.rightIdx);
      }

      const connectStereoPairWithPolarity = (
        splitter: ChannelSplitterNode,
        leftIdx: number,
        rightIdx: number,
        invertR: boolean
      ) => {
        splitter.connect(mergerRef.current!, 0, leftIdx);
        if (invertR) {
          const invGain = ctx.createGain();
          invGain.gain.value = -1;
          splitter.connect(invGain, 1);
          invGain.connect(mergerRef.current!, 0, rightIdx);
          stemTailNodesRef.current.push(invGain);
        } else {
          splitter.connect(mergerRef.current!, 1, rightIdx);
        }
      };

      // 2. Conectar Música hacia Consola (Multitrack Stems Separados OR Bus Estéreo FOH)
      if (patch.consoleBusMode === 'multitrack_stems' && stemSourcesRef.current.length > 0) {
        // Agrupar stems por destino físico (reglas globales + overrides + grupo)
        const targetBusInputs = new Map<string, GainNode>();

        stemSourcesRef.current.forEach((entry) => {
          const { target } = resolveStemConsoleTarget(
            { id: entry.id, name: entry.name, group: entry.group, category: entry.category },
            patch
          );
          let busInput = targetBusInputs.get(target);
          if (!busInput) {
            busInput = ctx.createGain();
            busInput.gain.value = 1.0;
            targetBusInputs.set(target, busInput);
            stemTailNodesRef.current.push(busInput);

            let signalEnd: AudioNode = busInput;
            if (patch.applyEqToStems) {
              const curve = getSafetyCurve();
              const chain = createStageBusDspNodes(ctx, curve);
              applyProfileToStageBusDspNodes(ctx, chain, activeEqProfileRef.current, curve);
              busInput.connect(chain.hpf);
              signalEnd = chain.output;
              stemBusDspChainsRef.current.push(chain);
              stemTailNodesRef.current.push(chain.hpf, ...chain.eqBands, chain.headroomGain, chain.shaper);
            }

            // Tap pasivo al analizador FOH (sin salida a merger) para mantener vivo el espectro FFT y VU meter
            const meterTap = ctx.createGain();
            meterTap.gain.value = 0.45;
            signalEnd.connect(meterTap);
            meterTap.connect(fohAnalyserRef.current!);
            stemTailNodesRef.current.push(meterTap);

            const resolved = resolveConsoleTarget(target, activeChannels);
            const splitter = ctx.createChannelSplitter(2);
            signalEnd.connect(splitter);
            stemTailNodesRef.current.push(splitter);

            if (resolved.isMono) {
              const monoSum = ctx.createGain();
              monoSum.gain.value = 0.707;
              splitter.connect(monoSum, 0);
              splitter.connect(monoSum, 1);
              monoSum.connect(mergerRef.current!, 0, resolved.leftIdx);
              stemTailNodesRef.current.push(monoSum);
            } else {
              connectStereoPairWithPolarity(
                splitter,
                resolved.leftIdx,
                resolved.rightIdx,
                Boolean(patch.fohPolarityInvertR)
              );
            }
          }
          entry.pannerNode.connect(busInput);
        });
      } else {
        // Bus FOH Estéreo Real L/R (Split explícito de 2 canales para no colapsar estéreo a mono!)
        fohSplitterRef.current = ctx.createChannelSplitter(2);
        fohAnalyserRef.current!.connect(fohSplitterRef.current);
        const [fohL, fohR] = resolvePairIndices(patch.fohPair, activeChannels);
        connectStereoPairWithPolarity(
          fohSplitterRef.current,
          fohL,
          fohR,
          Boolean(patch.fohPolarityInvertR)
        );
      }
      return;
    }

    // MODO ESTÉREO (StereoInEar o StereoSplit Seguro)
    try {
      ctx.destination.channelInterpretation = 'speakers';
      ctx.destination.channelCountMode = 'explicit';
      ctx.destination.channelCount = Math.min(2, maxChannels);
    } catch {}

    if (masterGainRef.current) {
      masterGainRef.current.channelCount = 2;
      masterGainRef.current.channelCountMode = 'max';
      masterGainRef.current.channelInterpretation = 'speakers';
      masterGainRef.current.gain.value = masterVolumeRef.current;
      masterGainRef.current.connect(ctx.destination);
    }

    fohPannerRef.current = ctx.createStereoPanner();
    fohPannerRef.current.pan.value = actualRoutingMode === 'StereoSplit' ? 1 : 0;
    if (patch.fohPolarityInvertR && actualRoutingMode === 'StereoInEar') {
      const fSp = ctx.createChannelSplitter(2);
      const fMg = ctx.createChannelMerger(2);
      const invR = ctx.createGain();
      invR.gain.value = -1;
      fohAnalyserRef.current!.connect(fSp);
      fSp.connect(fMg, 0, 0);
      fSp.connect(invR, 1);
      invR.connect(fMg, 0, 1);
      fMg.connect(fohPannerRef.current);
      stemTailNodesRef.current.push(fSp, fMg, invR);
    } else {
      fohAnalyserRef.current!.connect(fohPannerRef.current);
    }
    fohPannerRef.current.connect(masterGainRef.current!);

    cuePannerRef.current = ctx.createStereoPanner();
    cuePannerRef.current.pan.value = actualRoutingMode === 'StereoSplit' ? -1 : 0;
    if (patch.cueBalance && Math.abs(patch.cueBalance) > 0.01) {
      const { leftGain, rightGain } = computeCueBalanceGains(patch.cueBalance);
      const cSp = ctx.createChannelSplitter(2);
      const cMg = ctx.createChannelMerger(2);
      const gL = ctx.createGain();
      gL.gain.value = leftGain;
      const gR = ctx.createGain();
      gR.gain.value = rightGain;
      cueAnalyserRef.current!.connect(cSp);
      cSp.connect(gL, 0);
      cSp.connect(gR, 1);
      gL.connect(cMg, 0, 0);
      gR.connect(cMg, 0, 1);
      cMg.connect(cuePannerRef.current);
      stemTailNodesRef.current.push(cSp, cMg, gL, gR);
    } else {
      cueAnalyserRef.current!.connect(cuePannerRef.current);
    }
    cuePannerRef.current.connect(masterGainRef.current!);
  };

  const schedulePcAudioSourcesAt = (
    ctx: AudioContext,
    targetCtxTime: number,
    offsetSec: number,
    fadeOldAtCtxTime?: number
  ) => {
    const oldFoh = fohSourceRef.current;
    const oldCue = cueSourceRef.current;
    const oldStems = [...stemSourcesRef.current];

    if (fadeOldAtCtxTime !== undefined) {
      try { oldFoh?.stop(fadeOldAtCtxTime); } catch {}
      try { oldCue?.stop(fadeOldAtCtxTime); } catch {}
      oldStems.forEach((st) => {
        try { st.source.stop(fadeOldAtCtxTime); } catch {}
      });
    } else {
      if (oldFoh) {
        try { oldFoh.stop(); oldFoh.disconnect(); } catch {}
      }
      if (oldCue) {
        try { oldCue.stop(); oldCue.disconnect(); } catch {}
      }
      oldStems.forEach((st) => {
        try { st.source.stop(); st.source.disconnect(); st.gainNode.disconnect(); st.pannerNode.disconnect(); } catch {}
      });
    }

    fohSourceRef.current = null;
    cueSourceRef.current = null;
    stemSourcesRef.current = [];

    ensureDspGraph();
    const useMultitrack = isUsingMultitrackStems();

    if (useMultitrack) {
      stemSourcesRef.current = activeStemsRef.current.map((stem) => {
        const src = ctx.createBufferSource();
        src.buffer = stem.buffer;
        const gainNode = ctx.createGain();
        gainNode.gain.value = stem.volume * fohVolumeRef.current;
        const pannerNode = ctx.createStereoPanner();
        pannerNode.pan.value = stem.pan || 0;
        src.connect(gainNode);
        gainNode.connect(pannerNode);
        return {
          id: stem.id,
          name: stem.name,
          category: stem.category,
          source: src,
          gainNode,
          pannerNode,
          baseVolume: stem.volume,
          group: stem.group,
        };
      });
      buildRoutingGraph();
      const preRoll = getPreRoll(currentSongRef.current || currentSong);
      stemSourcesRef.current.forEach((entry) => {
        if (offsetSec < preRoll) {
          entry.source.start(targetCtxTime + (preRoll - offsetSec), 0);
        } else {
          const stemOffset = offsetSec - preRoll;
          if (stemOffset < (entry.source.buffer?.duration || 0)) {
            entry.source.start(targetCtxTime, stemOffset);
          }
        }
      });
    } else {
      buildRoutingGraph();
      const newFoh = ctx.createBufferSource();
      newFoh.buffer = fohBufferRef.current!;
      newFoh.connect(fohGainRef.current!);
      fohSourceRef.current = newFoh;
      newFoh.start(targetCtxTime, offsetSec);
    }

    const newCue = ctx.createBufferSource();
    newCue.buffer = cueBufferRef.current!;
    newCue.connect(cueGainRef.current!);
    cueSourceRef.current = newCue;
    newCue.start(targetCtxTime, offsetSec);
  };

  const play = async () => {
    const ctx = audioCtxRef.current;
    if (!ctx || !fohBufferRef.current || !cueBufferRef.current) return;

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    if (typeof (ctx as any).setSinkId === 'function') {
      const desiredSink =
        multiChannelPatchRef.current.sinkId && multiChannelPatchRef.current.sinkId !== 'default'
          ? multiChannelPatchRef.current.sinkId
          : '';
      if ((ctx as any).sinkId !== desiredSink) {
        try {
          await (ctx as any).setSinkId(desiredSink);
          setSinkSwitchError(false);
        } catch {
          setSinkSwitchError(true);
        }
      }
      const nextMaxCh = ctx.destination?.maxChannelCount || 2;
      setHardwareMaxChannels(nextMaxCh);
      buildRoutingGraph();
    }

    const gateId = ++playGateReqIdRef.current;
    const curSongAtStart = currentSongRef.current || currentSong;

    // Gate de Armado In-Ear: en Modo Ensayo MP3 con celulares conectados, si algún celular está
    // terminando de decodificar esta canción (~100ms), esperar hasta 1.5s a que todos reporten listo
    if (
      broadcastEnabledRef.current &&
      playbackModeRef.current === 'REHEARSAL' &&
      curSongAtStart?.id &&
      readyClientsRef.current.length > 0
    ) {
      const checkAllPhonesReady = () => {
        const activePeers = readyClientsRef.current.filter(
          (c) => c.audioState !== 'closed'
        );
        if (activePeers.length === 0) return true;
        return activePeers.every(
          (c) => c.readySongId === curSongAtStart.id && c.songReady
        );
      };

      if (!checkAllPhonesReady()) {
        setIsArmingInEarWait(true);
        broadcast({
          type: 'LOAD_SONG',
          setlistId: selectedSetlistIdRef.current,
          songId: curSongAtStart.id,
          cueSig: getSongCueSignature(curSongAtStart),
          songData: curSongAtStart,
          nextSongData: getNextSongInSetlist(),
          offset: pauseTimeRef.current,
        });

        const waitDeadline = Date.now() + 1500;
        while (
          !checkAllPhonesReady() &&
          Date.now() < waitDeadline &&
          playGateReqIdRef.current === gateId &&
          currentSongRef.current?.id === curSongAtStart.id
        ) {
          await new Promise((r) => window.setTimeout(r, 30));
        }
        setIsArmingInEarWait(false);

        if (
          playGateReqIdRef.current !== gateId ||
          currentSongRef.current?.id !== curSongAtStart.id
        ) {
          return;
        }
      }
    }

    const maxOffset = Math.max(0, (fohBufferRef.current.duration || 0) - 0.05);
    const offset = Math.max(0, Math.min(pauseTimeRef.current, maxOffset));

    // Preparar nodos primero sin usar `targetCtxTime` aún para no sufrir jitter de CPU
    const hasActiveWifiSlaves =
      broadcastEnabledRef.current &&
      playbackModeRef.current === 'REHEARSAL' &&
      (connectionsRef.current > 0 || broadcastEnabledRef.current);
    const maxObservedSlaveRttMs = readyClientsRef.current.reduce(
      (maxRtt, c) => (typeof c.rttMs === 'number' && c.rttMs > maxRtt ? c.rttMs : maxRtt),
      0
    );
    const delayMs = hasActiveWifiSlaves
      ? Math.max(440, Math.min(650, Math.round(maxObservedSlaveRttMs * 1.5 + 340)))
      : 25;

    const ctxNow = ctx.currentTime;
    const startAudioContextTime = ctxNow + delayMs / 1000;
    schedulePcAudioSourcesAt(ctx, startAudioContextTime, offset);

    if (broadcastEnabledRef.current) {
      const curSong = currentSongRef.current || currentSong;
      const nextInList = getNextSongInSetlist();
      const livePcLatMs =
        measureAudioContextOutputLatencyMs(ctx) || hardwareLatencyMsRef.current || 0;
      if (livePcLatMs > 0) {
        hardwareLatencyMsRef.current = livePcLatMs;
      }
      const startAt = computeMasterStartAtForContextTime(
        ctx,
        startAudioContextTime,
        multiChannelPatchRef.current.syncOffsetMs || 0,
        livePcLatMs
      );
      broadcast({
        type: 'PLAY',
        setlistId: selectedSetlistIdRef.current,
        songId: curSong?.id,
        cueSig: getSongCueSignature(curSong),
        nextSongId: nextInList?.id ?? null,
        songData: curSong,
        nextSongData: nextInList,
        startAt,
        offset,
      });
    }

    startTimeRef.current = startAudioContextTime - offset;
    setIsPlaying(true);
    isPlayingRef.current = true;
    projectorSyncClockRef.current();
    updateTime();
    triggerStageOsd('play', 'LANZANDO SHOW', (currentSongRef.current || currentSong)?.title || '');
  };

  const pause = (silent = false) => {
    ++playGateReqIdRef.current;
    setIsArmingInEarWait(false);
    if (!audioCtxRef.current || !isPlayingRef.current) return;

    if (fohSourceRef.current) {
      try { fohSourceRef.current.stop(); fohSourceRef.current.disconnect(); } catch {}
      fohSourceRef.current = null;
    }
    if (cueSourceRef.current) {
      try { cueSourceRef.current.stop(); cueSourceRef.current.disconnect(); } catch {}
      cueSourceRef.current = null;
    }
    stemSourcesRef.current.forEach((st) => {
      try { st.source.stop(); st.source.disconnect(); st.gainNode.disconnect(); st.pannerNode.disconnect(); } catch {}
    });
    stemSourcesRef.current = [];

    const clampedPauseGlobal = Math.max(0, audioCtxRef.current.currentTime - startTimeRef.current);
    pauseTimeRef.current = clampedPauseGlobal;
    const curSong = currentSongRef.current || currentSong;
    setAudioTime(clampedPauseGlobal);
    setCurrentTime(clampedPauseGlobal - getPreRoll(curSong));
    setIsPlaying(false);
    isPlayingRef.current = false;
    cancelAnimationFrame(animationFrameRef.current);
    projectorSyncClockRef.current();

    if (broadcastEnabledRef.current) {
      broadcast({
        type: 'PAUSE',
        setlistId: selectedSetlistIdRef.current,
        songId: curSong?.id,
        offset: clampedPauseGlobal,
      });
    }

    if (!silent) {
      triggerStageOsd(
        'pause',
        'SHOW EN PAUSA',
        isConcertModeRef.current ? 'Presiona [ESPACIO] para reanudar' : 'Haz clic para reanudar'
      );
    }
  };

  const updateTime = () => {
    if (!audioCtxRef.current || !isPlayingRef.current) return;
    
    const rawGlobalTime = audioCtxRef.current.currentTime - startTimeRef.current;
    const globalTime = Math.max(0, rawGlobalTime);
    const curSong = currentSongRef.current || currentSong;
    const curTotalDur = totalDurationRef.current;
    const { preRollSec: preRoll, autoAdvanceAtGlobalSec } = resolveEffectivePlaybackBounds(curSong, curTotalDur);
    const visualTime = globalTime - preRoll;
    const remaining = autoAdvanceAtGlobalSec - globalTime;

    // Verificar Vamp Loop activo en vivo
    if (vampRangeRef.current.active && visualTime >= vampRangeRef.current.end) {
      seekTo(vampRangeRef.current.start);
      return;
    }

    // Pre-carga silenciosa de la siguiente canción cuando quedan ~30 seg
    if (remaining <= 30 && remaining > 0) {
      const idx = currentSongIndexRef.current;
      const allSongs = songsRef.current;
      if (idx < allSongs.length - 1) {
        const next = allSongs[idx + 1];
        const hasValidPrefetch =
          prefetchedSongRef.current &&
          prefetchedSongRef.current.songId === next?.id &&
          prefetchedSongRef.current.playbackMode === playbackModeRef.current;
        if (next && !hasValidPrefetch && !isPrefetchingRef.current) {
          prefetchNextSong(next);
        }
      }
    }

    // Fin de canción: auto-avance al siguiente track usando duración musical real (sin cola muerta de 5s)
    if (autoAdvanceAtGlobalSec > 0 && globalTime >= autoAdvanceAtGlobalSec) {
      pause(true);
      const idx = currentSongIndexRef.current;
      const allSongs = songsRef.current;
      if (idx < allSongs.length - 1) {
        autoPlayOnLoadRef.current = true;
        setCurrentSongIndex(idx + 1);
      } else {
        const { globalOffset: initGlobal, visualTime: initVisual } = getInitialPositionsForSong(curSong);
        pauseTimeRef.current = initGlobal;
        setCurrentTime(initVisual);
        setAudioTime(initGlobal);
      }
      return;
    }

    setAudioTime(globalTime);
    setCurrentTime(visualTime);
    animationFrameRef.current = requestAnimationFrame(updateTime);
  };

  const seekTo = (newVisualTime: number) => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const wasPlaying = isPlayingRef.current;

    const curSong = currentSongRef.current || currentSong;
    const preRoll = getPreRoll(curSong);
    const curTotalDur = totalDurationRef.current;
    const maxGlobal = curTotalDur > 0 ? curTotalDur : Math.max(0, newVisualTime + preRoll);
    const globalTime = Math.max(0, Math.min(newVisualTime + preRoll, maxGlobal));
    const clampedVisual = globalTime - preRoll;

    if (wasPlaying && fohBufferRef.current && cueBufferRef.current) {
      // Salto programado atómico en compás (0ms de silencio muerto en PC + salto simultáneo en celulares)
      const maxRtt = readyClientsRef.current.reduce(
        (m, c) => (typeof c.rttMs === 'number' && c.rttMs > m ? c.rttMs : m),
        0
      );
      const jumpDelayMs = broadcastEnabledRef.current
        ? Math.max(240, Math.min(420, Math.round(maxRtt * 1.4 + 200)))
        : 25;
      const jumpCtxTime = ctx.currentTime + jumpDelayMs / 1000;
      schedulePcAudioSourcesAt(ctx, jumpCtxTime, globalTime, jumpCtxTime);

      window.setTimeout(() => {
        if (isPlayingRef.current) {
          startTimeRef.current = jumpCtxTime - globalTime;
          projectorSyncClockRef.current();
        }
      }, jumpDelayMs);

      pauseTimeRef.current = globalTime;
      setCurrentTime(clampedVisual);
      setAudioTime(globalTime);
      projectorSyncClockRef.current(clampedVisual);

      if (broadcastEnabledRef.current) {
        const livePcLatMs =
          measureAudioContextOutputLatencyMs(ctx) || hardwareLatencyMsRef.current || 0;
        const startAt = computeMasterStartAtForContextTime(
          ctx,
          jumpCtxTime,
          multiChannelPatchRef.current.syncOffsetMs || 0,
          livePcLatMs
        );
        broadcast({
          type: 'SEEK',
          songId: curSong?.id,
          cueSig: getSongCueSignature(curSong),
          offset: globalTime,
          isPlaying: true,
          startAt,
        });
      }
      return;
    }

    pauseTimeRef.current = globalTime;
    setCurrentTime(clampedVisual);
    setAudioTime(globalTime);
    projectorSyncClockRef.current(clampedVisual);

    if (broadcastEnabledRef.current) {
      broadcast({
        type: 'SEEK',
        songId: curSong?.id,
        cueSig: getSongCueSignature(curSong),
        offset: globalTime,
        isPlaying: false,
      });
    }
  };

  const handleToggleVampSection = (start: number, end: number) => {
    if (isVamping) {
      setIsVamping(false);
      vampRangeRef.current = { active: false, start: 0, end: 0 };
    } else {
      setIsVamping(true);
      vampRangeRef.current = { active: true, start, end };
    }
  };

  const stop = () => {
    pause(true);
    const curSong = currentSongRef.current || currentSong;
    const { globalOffset: initGlobal, visualTime: initVisual } = getInitialPositionsForSong(curSong);
    pauseTimeRef.current = initGlobal;
    setCurrentTime(initVisual);
    setAudioTime(initGlobal);
    projectorSyncClockRef.current();
    if (broadcastEnabledRef.current) {
      broadcast({
        type: 'STOP',
        setlistId: selectedSetlistIdRef.current,
        songId: curSong?.id,
        offset: initGlobal,
      });
    }
    triggerStageOsd(
      'stop',
      'SHOW DETENIDO',
      initGlobal > 0 ? 'Rebobinado al Inicio Directo (00:00)' : 'Rebobinado al Conteo Pre-Roll'
    );
  };

  const getLiveVisualTimeSec = useCallback(() => {
    const curSong = currentSongRef.current;
    const preRoll = getPreRoll(curSong);
    const ctx = audioCtxRef.current;
    if (isPlayingRef.current && ctx) {
      const globalSec = Math.max(0, ctx.currentTime - startTimeRef.current);
      return globalSec - preRoll;
    }
    return pauseTimeRef.current - preRoll;
  }, []);

  const handleBackgroundTransportTick = useCallback(() => {
    const ctx = audioCtxRef.current;
    if (!ctx || !isPlayingRef.current) return;
    const curSong = currentSongRef.current;
    const curTotalDur = totalDurationRef.current;
    const globalTime = Math.max(0, ctx.currentTime - startTimeRef.current);
    const { preRollSec, autoAdvanceAtGlobalSec } = resolveEffectivePlaybackBounds(
      curSong,
      curTotalDur
    );
    const visualTime = globalTime - preRollSec;

    if (vampRangeRef.current.active && visualTime >= vampRangeRef.current.end) {
      seekTo(vampRangeRef.current.start);
      return;
    }

    if (autoAdvanceAtGlobalSec > 0 && globalTime >= autoAdvanceAtGlobalSec) {
      pause(true);
      const idx = currentSongIndexRef.current;
      const allSongs = songsRef.current;
      if (idx < allSongs.length - 1) {
        autoPlayOnLoadRef.current = true;
        setCurrentSongIndex(idx + 1);
      } else {
        const { globalOffset: initGlobal, visualTime: initVisual } =
          getInitialPositionsForSong(curSong);
        pauseTimeRef.current = initGlobal;
        setCurrentTime(initVisual);
        setAudioTime(initGlobal);
      }
    }
  }, []);

  const projectorManager = useStageProjectorManager({
    currentSong,
    isPlaying,
    getLiveVisualTimeSec,
    onBackgroundTransportTick: handleBackgroundTransportTick,
    enabled: !isProjectorWindow,
  });
  projectorSyncClockRef.current = projectorManager.syncClockNow;
  projectorSyncFullRef.current = projectorManager.syncFullState;
  const hasSyncedLyricsForDisplay = projectorManager.lyricsReadiness.syncedLines > 0;
  const hasUnplacedLyricsOnly = projectorManager.lyricsReadiness.status === 'unplaced_only';

  const nextSong = () => {
    if (currentSongIndex < songs.length - 1) {
      const nextIdx = currentSongIndex + 1;
      setCurrentSongIndex(nextIdx);
      triggerStageOsd('next', 'SIGUIENTE CANCIÓN', songs[nextIdx]?.title || '');
    }
  };

  const prevSong = () => {
    if (currentSongIndex > 0) {
      const prevIdx = currentSongIndex - 1;
      setCurrentSongIndex(prevIdx);
      triggerStageOsd('prev', 'CANCIÓN ANTERIOR', songs[prevIdx]?.title || '');
    }
  };

  useEffect(() => {
    playRef.current = play;
    pauseRef.current = pause;
    stopRef.current = stop;
    nextSongRef.current = nextSong;
    prevSongRef.current = prevSong;
  });

  // Atajos de Teclado y Pedales de Escenario (Armados EXCLUSIVAMENTE en Modo Concierto)
  useEffect(() => {
    if (isProjectorWindow) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEqDrawerOpenRef.current && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsEqDrawerOpen(false);
        return;
      }

      // 1. Si Modo Concierto está apagado, no intervenir en absoluto
      if (!isConcertModeRef.current) return;

      // 2. Si el usuario está escribiendo en un campo de texto, textarea o elemento editable, no interferir
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target &&
        ((target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range') ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (isTextInput) return;

      // 3. Ignorar repeticiones por mantener tecla o pedal presionado
      if (e.repeat) return;

      const code = e.code;
      const key = e.key;

      // ESPACIO: Play / Pause toggle
      if (code === 'Space' || key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        (document.activeElement as HTMLElement)?.blur();

        const curSong = currentSongRef.current;
        const hasLoadedOrSource = Boolean(
          (fohBufferRef.current && cueBufferRef.current) ||
            curSong?.foh_mix_url ||
            curSong?.foh_mobile_url
        );
        if (isLoadingRef.current || !curSong || !hasLoadedOrSource) return;

        if (isPlayingRef.current) {
          pauseRef.current();
        } else {
          playRef.current();
        }
        return;
      }

      // S o Escape: Stop
      if (code === 'KeyS' || key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        (document.activeElement as HTMLElement)?.blur();
        stopRef.current();
        return;
      }

      // Flecha Derecha o N: Siguiente canción
      if (code === 'ArrowRight' || code === 'KeyN') {
        e.preventDefault();
        e.stopPropagation();
        (document.activeElement as HTMLElement)?.blur();
        nextSongRef.current();
        return;
      }

      // Flecha Izquierda o P: Canción anterior
      if (code === 'ArrowLeft' || code === 'KeyP') {
        e.preventDefault();
        e.stopPropagation();
        (document.activeElement as HTMLElement)?.blur();
        prevSongRef.current();
        return;
      }

      // M: Silenciar / Restaurar CUE de Músicos
      if (code === 'KeyM') {
        e.preventDefault();
        e.stopPropagation();
        setMuteCueEmergency((prev) => !prev);
        return;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (!isConcertModeRef.current) return;
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener('keydown', handleKeyDown, { passive: false });
    window.addEventListener('keyup', handleKeyUp, { passive: false });
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [isProjectorWindow]);

  const formatTime = (time: number) => {
    if (isNaN(time)) return '00:00.00';
    const isNeg = time < 0;
    const absTime = Math.abs(time);
    const mins = Math.floor(absTime / 60);
    const secs = Math.floor(absTime % 60);
    const ms = Math.floor((absTime % 1) * 100);
    return `${isNeg ? '-' : ''}${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
  };

  const rawSourceMusicDur = useMemo(() => {
    if (!currentSong) return 0;
    const fromRam = rawSourceMusicDurBySongId[currentSong.id];
    if (typeof fromRam === 'number' && fromRam > 0) return fromRam;
    return resolveSourceMusicDurationSec(currentSong);
  }, [currentSong, rawSourceMusicDurBySongId]);

  const lyricMapping = useMemo(() => resolveLyricsTimeMapping(currentSong), [currentSong]);

  const compiledCurrentArrangement = useMemo(
    () =>
      compileLiveArrangement(
        currentSong,
        rawSourceMusicDur > 0 ? rawSourceMusicDur : undefined,
        lyricMapping.lyricReferencePreRollSec
      ),
    [currentSong, rawSourceMusicDur, lyricMapping.lyricReferencePreRollSec]
  );

  const effectivePrompterData = compiledCurrentArrangement.isActive
    ? compiledCurrentArrangement.projectedPrompterData
    : currentSong?.prompter_data;

  const handleApplyLiveArrangement = useCallback(
    async (
      nextConfig: SongArrangementConfig,
      opts?: { persist?: boolean; toastMsg?: string }
    ): Promise<{ ok: boolean; persistedCloud: boolean; errorMsg?: string }> => {
      const target = currentSongRef.current;
      if (!target?.id || isConcertModeRef.current) {
        return { ok: false, persistedCloud: false };
      }

      pauseRef.current(true);
      setIsVamping(false);
      vampRangeRef.current = { active: false, start: 0, end: 0 };

      const nowIso = new Date().toISOString();
      const { mergedPrompterData, normalizedArrangement } = mergeArrangementIntoPrompterData({
        localPrompterData: target.prompter_data,
        nextArrangement: nextConfig,
        sourceMusicDurationSec: rawSourceMusicDurBySongIdRef.current[target.id],
        nowIso,
      });

      const updatedSong = {
        ...target,
        prompter_data: mergedPrompterData,
      };

      currentSongRef.current = updatedSong;
      const nextSongsList = songsRef.current.map((s) =>
        s.id === updatedSong.id ? updatedSong : s
      );
      songsRef.current = nextSongsList;
      moduleLiveConcertSnapshot.songs = nextSongsList;
      setSongs(nextSongsList);

      if (!opts?.persist) {
        arrangementSaveRevRef.current += 1;
        unsavedArrangementSongIdsRef.current.add(updatedSong.id);
      } else {
        setIsSavingArrangement(true);
      }

      // Persistir inmediatamente en Stage Bunker IndexedDB (0ms offline-first)
      await upsertSingleLiveSongInBunker(updatedSong);

      // Emitir sincronización local entre pestañas y actualizar Proyector HDMI
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          const bc = new BroadcastChannel('tandu_stage_sync');
          bc.postMessage({
            senderId: 'live_concert_local',
            type: 'PROMPTER_UPDATED',
            songId: updatedSong.id,
            prompterData: updatedSong.prompter_data,
            prompter_data: updatedSong.prompter_data,
          });
          bc.close();
        }
      } catch {}
      projectorSyncFullRef.current('PROJECTOR_LOAD_SONG');

      const safeReloadArrangedAudio = async () => {
        try {
          await loadSongAudio(updatedSong, false);
        } catch (audioErr) {
          console.warn(
            '[LiveConcert] Audio no re-ensamblado tras cambio de estructura:',
            audioErr
          );
        }
      };

      if (!opts?.persist) {
        await safeReloadArrangedAudio();
        if (opts?.toastMsg) {
          setSyncFeedback(opts.toastMsg);
          setTimeout(() => setSyncFeedback(null), 2600);
        }
        return { ok: true, persistedCloud: false };
      }

      const saveRev = ++arrangementSaveRevRef.current;

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          pendingCloudArrangementBySongIdRef.current[updatedSong.id] = normalizedArrangement;
          await safeReloadArrangedAudio();
          setSyncFeedback(
            'Estructura guardada en este PC (se sincronizará al volver internet)'
          );
          setTimeout(() => setSyncFeedback(null), 3200);
          return { ok: true, persistedCloud: false };
        }

        const persistCloudTask = async (): Promise<{
          ok: boolean;
          persistedCloud: boolean;
          errorMsg?: string;
        }> => {
          const { data: remoteRow, error: fetchErr } = await supabase
            .from('songs')
            .select('prompter_data')
            .eq('id', updatedSong.id)
            .single();

          const { mergedPrompterData: cloudMergedPd } = mergeArrangementIntoPrompterData({
            localPrompterData: updatedSong.prompter_data,
            remotePrompterData: !fetchErr && remoteRow ? remoteRow.prompter_data : null,
            nextArrangement: normalizedArrangement,
            sourceMusicDurationSec: normalizedArrangement.sourceMusicDurationSec,
            nowIso,
          });

          const { error: updateErr } = await supabase
            .from('songs')
            .update({ prompter_data: cloudMergedPd })
            .eq('id', updatedSong.id);

          if (updateErr) {
            pendingCloudArrangementBySongIdRef.current[updatedSong.id] = normalizedArrangement;
            setSyncFeedback('Guardado en PC · No se pudo sincronizar con la nube');
            setTimeout(() => setSyncFeedback(null), 3200);
            return { ok: false, persistedCloud: false, errorMsg: updateErr.message };
          }

          delete pendingCloudArrangementBySongIdRef.current[updatedSong.id];
          if (arrangementSaveRevRef.current === saveRev) {
            unsavedArrangementSongIdsRef.current.delete(updatedSong.id);
            const latestLocal =
              songsRef.current.find((s) => s.id === updatedSong.id) || updatedSong;
            const finalMergedSong = { ...latestLocal, prompter_data: cloudMergedPd };
            if (currentSongRef.current?.id === updatedSong.id) {
              currentSongRef.current = finalMergedSong;
            }
            const refreshedList = songsRef.current.map((s) =>
              s.id === updatedSong.id ? finalMergedSong : s
            );
            songsRef.current = refreshedList;
            moduleLiveConcertSnapshot.songs = refreshedList;
            setSongs(refreshedList);
            await upsertSingleLiveSongInBunker(finalMergedSong);
          }

          setSyncFeedback(opts.toastMsg || '¡Estructura guardada en PC y nube!');
          setTimeout(() => setSyncFeedback(null), 2800);
          return { ok: true, persistedCloud: true };
        };

        const [, cloudRes] = await Promise.all([safeReloadArrangedAudio(), persistCloudTask()]);
        return cloudRes;
      } catch (err: any) {
        console.warn('[LiveConcert] Error guardando estructura:', err);
        pendingCloudArrangementBySongIdRef.current[updatedSong.id] = normalizedArrangement;
        setSyncFeedback('Guardado en PC · No se pudo sincronizar con la nube');
        setTimeout(() => setSyncFeedback(null), 3200);
        return { ok: false, persistedCloud: false, errorMsg: err?.message };
      } finally {
        setIsSavingArrangement(false);
      }
    },
    []
  );

  const handleAuditionArrangementSeam = useCallback(
    (virtualSeamSec: number, barDurSec: number) => {
      const targetStart = Math.max(0, virtualSeamSec - Math.max(1.5, barDurSec * 2));
      seekTo(targetStart);
      if (!isPlayingRef.current) {
        window.setTimeout(() => {
          playRef.current();
        }, 40);
      }
    },
    []
  );

  const songSections = effectivePrompterData?.sections || [];
  const playbackBounds = resolveEffectivePlaybackBounds(currentSong, totalDuration);
  const activePreRoll = playbackBounds.preRollSec;
  const activePreRollBars = resolveEffectivePreRollBars(currentSong);
  const displayMusicDuration = playbackBounds.musicDurationSec;
  const sliderVisualValue = isDraggingSlider ? localSliderTime : currentTime;
  const sliderTotalSpan = Math.max(0.001, displayMusicDuration + activePreRoll);
  const sliderProgressPct =
    currentSong && totalDuration > 0
      ? Math.max(0, Math.min(100, ((sliderVisualValue + activePreRoll) / sliderTotalSpan) * 100))
      : 0;
  const syncedLyricTime = currentTime + lyricMapping.lyricReferencePreRollSec;
  const syncedLyricFirstBeatOffset =
    (Number(effectivePrompterData?.firstBeatOffset) || 0) + lyricMapping.lyricReferencePreRollSec;
  const syncedLyricBeatTimes = Array.isArray(effectivePrompterData?.beatTimes)
    ? effectivePrompterData.beatTimes.map((t: number) => Number(t) + lyricMapping.lyricReferencePreRollSec)
    : undefined;

  return (
    <div className="h-screen bg-white text-zinc-900 flex flex-col font-sans overflow-hidden select-none relative">
      {/* Indicador luminoso superior de MODO CONCIERTO ARMADO */}
      {isConcertMode && (
        <div className="absolute top-0 left-0 right-0 h-[3px] bg-[#e11d48] z-50 shadow-[0_0_12px_#e11d48] animate-pulse" />
      )}

      {/* HEADER / CONSOLA MAESTRA DE ESCENARIO (Azul Claro Suave + Auto-Wrap Responsivo) */}
      <header className="min-h-[82px] px-4 py-2.5 flex flex-wrap items-center justify-between shrink-0 z-20 gap-2.5 bg-gradient-to-b from-[#D7E6FA] to-[#E5EFFB] border-b border-[#B9D0EE] shadow-[0_2px_10px_rgba(30,64,124,0.08)]">
        {/* ISLA 1: Identidad del Show, Setlist, Modo & Armado de Concierto */}
        <div className="apple-glass-island p-1.5 rounded-2xl flex flex-wrap items-center gap-1.5 bg-white/95 border border-[#C6DAF3] shadow-xs max-w-full">
          {/* Live Stage Badge Sólido */}
          <div className="ruby-pill-accent text-white font-semibold px-3.5 py-1.5 rounded-full uppercase tracking-[0.14em] text-[10.5px] flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
            LIVE STAGE
          </div>

          {/* Setlist Selector + Quick Refresh from Stem Studio */}
          <div className="relative flex items-center gap-1">
            <select
              disabled={isConcertMode}
              className={`bg-transparent hover:bg-zinc-100 focus:bg-white text-zinc-900 px-3 py-1.5 rounded-full outline-none font-medium text-xs transition-all cursor-pointer max-w-[180px] border border-transparent focus:border-zinc-300 ${
                isConcertMode ? 'opacity-60 cursor-not-allowed' : ''
              }`}
              value={selectedSetlistId || ''}
              onChange={(e) => setSelectedSetlistId(e.target.value)}
              title={isConcertMode ? "Repertorio bloqueado durante Modo Concierto" : "Seleccionar Setlist"}
            >
              <option value="" className="bg-white text-zinc-900">Cargar Setlist...</option>
              {setlists.map(sl => (
                <option key={sl.id} value={sl.id} className="bg-white text-zinc-900">{sl.title}</option>
              ))}
            </select>
            <button
              type="button"
              disabled={isConcertMode || isRefreshingSong || isPlaying}
              onClick={() => void handleRefreshSetlistFromStudio()}
              className="p-1.5 rounded-full bg-zinc-100 hover:bg-zinc-200 text-zinc-700 hover:text-zinc-950 border border-zinc-200 transition-all disabled:opacity-40 cursor-pointer"
              title="Actualizar Setlist (traer cambios recientes de Stem Studio / Studio Prompter)"
            >
              <RefreshCw size={12} className={isRefreshingSong ? 'animate-spin text-[#e11d48]' : ''} />
            </button>
          </div>

          {/* Mode Toggle Pill */}
          <div
            onClick={() => handleTogglePlaybackMode()}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full transition-all cursor-pointer text-[10px] font-semibold uppercase tracking-wider ${
              playbackMode === 'LIVE'
                ? 'bg-rose-50 text-rose-700 border border-rose-300'
                : 'bg-amber-50 text-amber-800 border border-amber-300'
            } ${isPlaying ? 'opacity-40 cursor-not-allowed' : 'hover:brightness-105'}`}
            title={playbackMode === 'LIVE' ? "Modo Concierto En Vivo (Audio WAV sin pérdida exclusivo en PC)" : "Modo Práctica / Ensayo (Audio ligero MP3 1:1 con celulares In-Ear)"}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${playbackMode === 'LIVE' ? 'bg-[#e11d48]' : 'bg-[#f59e0b]'}`} />
            <span>{playbackMode === 'LIVE' ? 'CONSOLA VIVO (WAV)' : 'MODO PRÁCTICA (MP3)'}</span>
          </div>

          {/* Botón Maestro "MODO CONCIERTO" */}
          <button
            type="button"
            onClick={toggleConcertMode}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full transition-all cursor-pointer text-[10px] font-bold uppercase tracking-wider select-none ${
              isConcertMode
                ? 'bg-[#e11d48] text-white shadow-sm ring-2 ring-[#e11d48]/25 hover:bg-[#be123c]'
                : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200 border border-zinc-200'
            }`}
            title={
              isConcertMode
                ? "MODO CONCIERTO ARMADO: Barra espaciadora y pedales activos"
                : "Activar Modo Concierto para armar la barra espaciadora y pedales"
            }
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isConcertMode ? 'bg-white animate-ping' : 'bg-zinc-400'
              }`}
            />
            {isConcertMode ? (
              <>
                <Radio size={11} className="animate-pulse" />
                <span>EN CONCIERTO</span>
              </>
            ) : (
              <>
                <Lock size={10} />
                <span>MODO CONCIERTO: OFF</span>
              </>
            )}
          </button>
        </div>

        {/* ISLA 2: Reloj Digital, Título & Scrubber de Escenario */}
        <div className="apple-glass-island px-4 py-2 rounded-2xl flex flex-col items-center flex-1 min-w-[280px] max-w-[560px] bg-white/95 border border-[#C6DAF3] shadow-xs">
          <div className="w-full flex flex-wrap items-center justify-between gap-x-2 gap-y-1 mb-1.5 px-0.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[13.5px] font-bold text-zinc-900 truncate max-w-[210px] tracking-tight">
                {currentSong ? currentSong.title : 'Sin canción activa'}
              </span>
              {currentSong?.prompter_data?.key && (
                <span className="kapuha-contrast-pill text-[10px] font-mono px-2.5 py-0.5 rounded-full">
                  {currentSong.prompter_data.key}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="text-3xl leading-none font-mono font-medium text-black tracking-tight tabular-nums">
                {formatTime(currentTime)}
              </span>
              {currentSong?.prompter_data?.bpm && (
                <span className="text-[10.5px] font-mono font-medium px-2.5 py-0.5 rounded-full bg-zinc-100 text-zinc-800 border border-zinc-200 tabular-nums">
                  {Math.round(currentSong.prompter_data.bpm)} BPM &bull; {currentSong.prompter_data?.timeSignature || '4/4'}
                </span>
              )}
              {activePreRoll > 0 && (
                <button
                  type="button"
                  onClick={handleToggleSkipPreRoll}
                  className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-bold uppercase tracking-wider border transition-all cursor-pointer ${
                    skipPreRoll
                      ? 'bg-sky-600 text-white border-sky-600 shadow-2xs'
                      : 'bg-zinc-100 text-zinc-700 border-zinc-200 hover:bg-zinc-200'
                  }`}
                  title={
                    skipPreRoll
                      ? 'Inicio Directo ACTIVO: Salta el Pre-Roll y arranca directo en 00:00'
                      : `Pre-Roll activo (${activePreRollBars}C · ${activePreRoll.toFixed(1)}s). Clic para saltar al inicio directo`
                  }
                >
                  <Zap size={10} />
                  <span>{skipPreRoll ? 'Directo' : `PRE ${activePreRollBars}C`}</span>
                </button>
              )}
            </div>
          </div>

          <div className="w-full flex items-center gap-2.5 group">
            <input
              type="range"
              min={-activePreRoll}
              max={displayMusicDuration > 0 ? displayMusicDuration : 100}
              step="0.1"
              value={sliderVisualValue}
              onPointerDown={() => {
                setLocalSliderTime(currentTime);
                setIsDraggingSlider(true);
              }}
              onPointerUp={(e) => {
                const nextVal = parseFloat(e.currentTarget.value);
                setIsDraggingSlider(false);
                seekTo(nextVal);
              }}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                setLocalSliderTime(val);
                if (!isPlaying) {
                  seekTo(val);
                }
              }}
              disabled={isLoading || !currentSong}
              className="flex-1 h-1.5 rounded-full appearance-none cursor-pointer disabled:opacity-30 group-hover:h-2 transition-all"
              style={{
                background:
                  currentSong && totalDuration > 0
                    ? `linear-gradient(to right, #e11d48 ${sliderProgressPct}%, #e2e8f0 ${sliderProgressPct}%)`
                    : '#e2e8f0',
              }}
            />
            {displayMusicDuration > 0 && (
              <span className="text-[10px] font-mono font-normal text-zinc-600 shrink-0 tabular-nums">
                {formatTime(displayMusicDuration).slice(0, 5)}
              </span>
            )}
          </div>
        </div>

        {/* ISLA 3: Rack de Audio, Faders Táctiles Duales, EQ 18 Bandas y Ruteo Multicanal */}
        <div className="apple-glass-island px-3.5 py-2 rounded-2xl flex flex-wrap items-center gap-x-3 gap-y-2 bg-white/95 border border-[#C6DAF3] shadow-xs max-w-full">
          {/* Fader Público FOH (R) + Mini Medidor VU */}
          <div className="flex flex-col min-w-[108px] w-28">
            <div className="flex justify-between items-center gap-1.5 mb-1">
              <span className="text-[9px] text-[#e11d48] font-bold uppercase tracking-wider flex items-center gap-1 whitespace-nowrap">
                <Volume2 size={11} /> PÚBLICO (R)
              </span>
              <span className="text-[10.5px] font-mono font-medium text-zinc-900 tabular-nums shrink-0">{Math.round(fohVolume * 100)}%</span>
            </div>
            <input
              type="range" min="0" max="1.3" step="0.01"
              value={fohVolume}
              onChange={(e) => setFohVolume(parseFloat(e.target.value))}
              className="w-full h-1.5 rounded-full appearance-none cursor-pointer"
              style={{
                background: `linear-gradient(to right, #e11d48 ${(fohVolume / 1.3) * 100}%, #e2e8f0 ${(fohVolume / 1.3) * 100}%)`
              }}
              title="Volumen hacia Consola Principal / Público"
            />
            <div className="w-full h-[3px] bg-zinc-200 rounded-full overflow-hidden mt-1">
              <div
                ref={headerFohMeterRef}
                className="h-full bg-gradient-to-r from-emerald-500 via-amber-500 to-[#e11d48]"
                style={{ width: '0%' }}
              />
            </div>
          </div>

          <div className="hidden sm:block w-px h-7 bg-slate-200" />

          {/* Fader Músicos CUE (L) + Mini Medidor VU */}
          <div className="flex flex-col min-w-[128px] w-32">
            <div className="flex justify-between items-center gap-1.5 mb-1">
              <span
                className="text-[9px] text-[#b45309] font-bold uppercase tracking-wider flex items-center gap-1 whitespace-nowrap"
                title={
                  liveCueSource === 'ram'
                    ? 'Click y Voz Guía sintetizados en RAM desde las secciones actualizadas'
                    : 'Click y Voz Guía reproducidos desde el Mix CUE exportado'
                }
              >
                <Headphones size={11} /> MÚSICOS
                {liveCueSource === 'ram' && (
                  <span className="text-[7px] px-1 py-0 rounded bg-emerald-100 text-emerald-800 border border-emerald-300 font-extrabold">
                    IA
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={() => setMuteCueEmergency(v => !v)}
                className={`text-[9.5px] font-mono font-medium px-1.5 py-0.5 rounded-md transition-all tabular-nums shrink-0 ${
                  muteCueEmergency
                    ? 'bg-[#e11d48] text-white font-bold'
                    : 'bg-zinc-100 text-zinc-800 hover:bg-zinc-200 border border-zinc-200'
                }`}
                title="Silenciar Click/Guía de emergencia"
              >
                {muteCueEmergency ? 'MUTE' : `${Math.round(cueVolume * 100)}%`}
              </button>
            </div>
            <input
              type="range" min="0" max="1.3" step="0.01"
              value={muteCueEmergency ? 0 : cueVolume}
              onChange={(e) => {
                setMuteCueEmergency(false);
                setCueVolume(parseFloat(e.target.value));
              }}
              className="w-full h-1.5 rounded-full appearance-none cursor-pointer"
              style={{
                background: `linear-gradient(to right, #f59e0b ${(((muteCueEmergency ? 0 : cueVolume) / 1.3) * 100)}%, #e2e8f0 ${(((muteCueEmergency ? 0 : cueVolume) / 1.3) * 100)}%)`
              }}
              title="Volumen de Click y Voz Guía hacia Monitores / In-Ears"
            />
            <div className="w-full h-[3px] bg-zinc-200 rounded-full overflow-hidden mt-1">
              <div
                ref={headerCueMeterRef}
                className="h-full bg-gradient-to-r from-emerald-500 to-amber-500"
                style={{ width: '0%' }}
              />
            </div>
          </div>

          {(multiChannelPatch.cueBalance ?? 0) <= -0.8 && (
            <button
              type="button"
              onClick={() => {
                (document.activeElement as HTMLElement)?.blur();
                setIsEqDrawerOpen(true);
              }}
              className="px-2 py-1 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-[9px] font-extrabold uppercase tracking-wider hover:bg-amber-100 transition-all cursor-pointer"
              title="El Balance CUE está cargado al canal L (Solo Click) y puede atenuar la Voz Guía (R). Haz clic para ajustarlo en EQ 18B / Matriz."
            >
              ⚠️ Solo Click (L)
            </button>
          )}

          <div className="hidden sm:block w-px h-7 bg-slate-200" />

          {/* Selector de Ruteo Físico */}
          <div className="flex flex-col">
            <div className="flex items-center gap-1">
              <span className="text-[8px] text-zinc-500 font-medium uppercase tracking-wider">Ruteo</span>
              {routingMode === 'MultiChannel' && (
                <span
                  className={`text-[8px] font-mono px-1 rounded font-bold ${
                    hardwareMaxChannels >= 4
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {hardwareMaxChannels >= 4 ? `${hardwareMaxChannels}ch` : 'Split'}
                </span>
              )}
            </div>
            <select
              className="bg-transparent text-[11px] font-semibold outline-none text-zinc-800 cursor-pointer hover:text-black max-w-[140px]"
              value={routingMode}
              onChange={(e) => setRoutingMode(e.target.value as 'StereoInEar' | 'StereoSplit' | 'MultiChannel')}
            >
              <option value="StereoInEar" className="bg-white text-zinc-900">🎧 In-Ear Estéreo</option>
              <option value="StereoSplit" className="bg-white text-zinc-900">🔀 Split L/R (Cable Y)</option>
              <option value="MultiChannel" className="bg-white text-zinc-900">🎛️ USB Multi (4+ Ch)</option>
            </select>
          </div>

          {/* Botón Semáforo Verificador Soundcheck & I/O */}
          {(() => {
            const selectedOut = findMatchingOutputDevice(
              audioOutputs,
              multiChannelPatch.sinkId,
              multiChannelPatch.sinkLabel
            );
            const sinkMissing = Boolean(
              multiChannelPatch.sinkId &&
                multiChannelPatch.sinkId !== 'default' &&
                audioOutputs.length > 0 &&
                !selectedOut
            );
            const activeOutLabel =
              selectedOut?.label ||
              audioOutputs.find((d) => d.deviceId === 'default')?.label ||
              audioOutputs[0]?.label ||
              multiChannelPatch.sinkLabel ||
              '';

            const iifeAnalysis = analyzeStagePatch(
              routingMode,
              multiChannelPatch,
              hardwareMaxChannels,
              loadedStemsSummary.map((s) => ({
                id: s.id,
                name: s.name,
                group: s.group,
                category: detectInstrumentCategory(s.name),
              })),
              {
                activeDeviceLabel: activeOutLabel,
                activeDeviceLatencyMs: Math.round(hardwareLatencyMsRef.current),
                sinkMissingOrRejected: sinkSwitchError || sinkMissing,
              }
            );

            const isCritical = iifeAnalysis.preflightLevel === 'critical';
            const isWarning = iifeAnalysis.preflightLevel === 'warning';
            const badgeText =
              sinkSwitchError || sinkMissing
                ? 'I/O USB !'
                : iifeAnalysis.cueFohConflicts.length > 0
                ? 'I/O COLISIÓN'
                : iifeAnalysis.outOfRangeIssues.length > 0
                ? 'I/O !'
                : iifeAnalysis.isFallbackSplit
                ? 'I/O Split'
                : iifeAnalysis.isBluetoothRisk
                ? 'I/O BT !'
                : routingMode === 'MultiChannel'
                ? `I/O ${hardwareMaxChannels}ch`
                : routingMode === 'StereoSplit'
                ? 'I/O L/R'
                : 'I/O';

            return (
              <button
                type="button"
                onClick={() => {
                  (document.activeElement as HTMLElement)?.blur();
                  navigate('/soundcheck');
                }}
                className={`px-2.5 py-2 rounded-xl transition-all flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider cursor-pointer border ${
                  isCritical
                    ? 'bg-rose-50 text-rose-800 border-rose-300 hover:bg-rose-100 animate-pulse'
                    : isWarning
                    ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                    : routingMode === 'MultiChannel'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                    : 'bg-zinc-100 text-zinc-800 border-zinc-200 hover:bg-zinc-900 hover:text-white hover:border-zinc-900'
                }`}
                title={
                  sinkSwitchError || sinkMissing
                    ? 'Interfaz USB desconectada o rechazada. Clic para revisar en Soundcheck & I/O.'
                    : iifeAnalysis.cueFohConflicts.length > 0
                    ? `Colisión CUE/FOH en ${iifeAnalysis.cueFohConflicts.map((c) => `CH ${c.chNum}`).join(', ')}. Clic para corregir.`
                    : iifeAnalysis.outOfRangeIssues.length > 0
                    ? `Canales fuera de rango (${iifeAnalysis.outOfRangeIssues.map((o) => `${o.busLabel} → ${o.target}`).join(', ')}).`
                    : iifeAnalysis.isFallbackSplit
                    ? 'Interfaz <4 canales: Protección Split L/R activa. Clic para abrir Soundcheck & I/O.'
                    : 'Abrir Verificador de Hardware & Soundcheck Canal por Canal (Pre-Show)'
                }
              >
                <Activity
                  size={13}
                  className={
                    isCritical
                      ? 'text-rose-600'
                      : isWarning
                      ? 'text-amber-600'
                      : routingMode === 'MultiChannel'
                      ? 'text-emerald-600'
                      : 'text-[#e11d48]'
                  }
                />
                <span>{badgeText}</span>
              </button>
            );
          })()}

          {/* Botón Rack Ecualizador 18 Bandas + Matriz Multicanal */}
          <button
            type="button"
            onClick={() => {
              (document.activeElement as HTMLElement)?.blur();
              refreshHardwareDevices();
              setIsEqDrawerOpen((v) => !v);
            }}
            className={`px-2.5 py-2 rounded-xl transition-all flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider cursor-pointer border ${
              isEqDrawerOpen
                ? 'bg-zinc-950 text-white border-zinc-950 shadow-sm'
                : activeEqProfile.enabled &&
                  (activeEqProfile.hpfFreq > 0 || activeEqProfile.gains.some((g) => Math.abs(g) > 0.05))
                ? 'bg-rose-50 text-[#e11d48] border-rose-300 hover:bg-rose-100'
                : 'bg-zinc-100 text-zinc-700 border-zinc-200 hover:text-black hover:bg-zinc-200'
            }`}
            title="Abrir Ecualizador Quirúrgico de 18 Bandas, Presets de Ensayo y Matriz Multicanal"
          >
            <Sliders size={13} />
            <span>EQ 18B</span>
            {activeEqProfile.enabled &&
              (activeEqProfile.hpfFreq > 0 || activeEqProfile.gains.some((g) => Math.abs(g) > 0.05)) && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#e11d48] animate-pulse" />
              )}
          </button>

          {/* In-Ear Sync Beacon + Buscador Rápido RPC */}
          <div ref={inEarRadarRef} className="relative flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                (document.activeElement as HTMLElement)?.blur();
                handleToggleInEarBroadcast();
              }}
              className={`px-2.5 py-2 rounded-xl transition-all flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider cursor-pointer border ${
                broadcastEnabled
                  ? 'bg-blue-600 text-white border-blue-700 shadow-sm hover:bg-blue-700'
                  : connections > 0
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                  : 'bg-zinc-100 text-zinc-700 hover:text-zinc-950 border-zinc-200 hover:bg-zinc-200'
              }`}
              title={`Transmitir In-Ear MP3 Wi-Fi a celulares para ensayos (${connections} ${connections === 1 ? 'conectado' : 'conectados'}). Activa automáticamente Modo Práctica MP3.`}
            >
              <Wifi size={13} />
              <span>IN-EAR</span>
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9.5px] font-mono font-bold tabular-nums ${
                  broadcastEnabled
                    ? connections > 0
                      ? 'bg-emerald-400/25 text-emerald-100 border border-emerald-300/40'
                      : 'bg-white/20 text-white'
                    : connections > 0
                    ? 'bg-emerald-600 text-white'
                    : 'bg-zinc-200 text-zinc-700'
                }`}
              >
                {connections > 0 && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full animate-pulse ${
                      broadcastEnabled ? 'bg-emerald-300' : 'bg-white'
                    }`}
                  />
                )}
                {connections}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                (document.activeElement as HTMLElement)?.blur();
                scanDevices();
                setIsInEarRadarOpen((prev) => !prev);
              }}
              className={`p-2 rounded-xl transition-all flex items-center justify-center cursor-pointer border ${
                isInEarRadarOpen
                  ? 'bg-zinc-900 text-white border-zinc-900'
                  : 'bg-zinc-100 text-zinc-700 hover:text-zinc-950 border-zinc-200 hover:bg-zinc-200'
              }`}
              title="Buscar dispositivos In-Ear conectados al instante (RPC) y ver detalle"
            >
              <RefreshCw size={13} className={isScanning ? 'animate-spin text-blue-600' : ''} />
            </button>

            {isInEarRadarOpen && (
              <div className="absolute left-0 xl:left-auto xl:right-0 top-full mt-2 w-80 max-w-[calc(100vw-2rem)] bg-white border border-[#B9D0EE] rounded-2xl shadow-2xl p-3.5 z-50 text-zinc-900">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-zinc-200">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <Smartphone size={14} className="text-blue-600 shrink-0" />
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-zinc-900 truncate">
                        Celulares In-Ear ({connections})
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 mt-0.5 text-[10px] font-semibold">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          inEarChannelStatus === 'connected'
                            ? 'bg-emerald-500'
                            : inEarChannelStatus === 'connecting'
                            ? 'bg-amber-400 animate-pulse'
                            : 'bg-rose-500'
                        }`}
                      />
                      <span className="text-zinc-500">
                        {inEarChannelStatus === 'connected'
                          ? 'Radar RPC Activo (<50ms)'
                          : inEarChannelStatus === 'connecting'
                          ? 'Conectando canal Realtime...'
                          : 'Canal desconectado'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      (document.activeElement as HTMLElement)?.blur();
                      scanDevices();
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-extrabold uppercase tracking-wider flex items-center gap-1 cursor-pointer shrink-0 transition-all"
                    title="Lanzar búsqueda rápida RPC a todos los celulares"
                  >
                    <RefreshCw size={11} className={isScanning ? 'animate-spin' : ''} />
                    <span>{isScanning ? 'Buscando...' : 'Buscar RPC'}</span>
                  </button>
                </div>

                {/* Estado de transmisión */}
                <div className="flex items-center justify-between gap-2 py-2 border-b border-zinc-100">
                  <span className="text-[10.5px] font-semibold text-zinc-600">
                    Transmisión Ensayo MP3:
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      (document.activeElement as HTMLElement)?.blur();
                      handleToggleInEarBroadcast();
                    }}
                    className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider cursor-pointer transition-all border ${
                      broadcastEnabled
                        ? 'bg-blue-600 text-white border-blue-700'
                        : 'bg-zinc-100 text-zinc-700 border-zinc-300 hover:bg-zinc-200'
                    }`}
                  >
                    {broadcastEnabled ? 'ACTIVA (ON)' : 'EN PAUSA (OFF)'}
                  </button>
                </div>

                {/* Lista viva de celulares conectados */}
                <div className="mt-2.5 max-h-56 overflow-y-auto space-y-1.5">
                  {readyClients.length === 0 ? (
                    <div className="rounded-xl bg-zinc-50 border border-dashed border-zinc-200 p-3 text-center">
                      <p className="text-[11px] font-semibold text-zinc-600">
                        Sin celulares conectados en este momento
                      </p>
                      <p className="text-[10px] text-zinc-400 mt-1 leading-relaxed">
                        En el celular, abre <strong>In-Ear Monitor</strong> y pulsa{' '}
                        <strong>&ldquo;2. Conectar y Sincronizar&rdquo;</strong>. Aparecerá al instante.
                      </p>
                    </div>
                  ) : (
                    readyClients.map((client) => {
                      const isBlocked = client.audioState && client.audioState !== 'running';
                      const isThisSongReady =
                        !currentSong?.id
                          ? client.songReady
                          : client.readySongId === currentSong.id && client.songReady;
                      const isLanDirect = client.transportMode === 'lan_direct';

                      return (
                        <div
                          key={client.clientId}
                          className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border ${
                            isBlocked
                              ? 'bg-rose-50/80 border-rose-300'
                              : isThisSongReady
                              ? 'bg-emerald-50/70 border-emerald-200/80'
                              : 'bg-amber-50/70 border-amber-200/80'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                isBlocked
                                  ? 'bg-rose-500 animate-ping'
                                  : isThisSongReady
                                  ? 'bg-emerald-500'
                                  : 'bg-amber-500 animate-pulse'
                              }`}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <p className="text-[11px] font-bold text-zinc-900 truncate">
                                  {client.deviceLabel || 'Músico In-Ear'}
                                </p>
                                <span
                                  className={`text-[8px] font-extrabold uppercase px-1 rounded ${
                                    isLanDirect
                                      ? 'bg-blue-100 text-blue-800 border border-blue-200'
                                      : 'bg-zinc-100 text-zinc-600 border border-zinc-200'
                                  }`}
                                >
                                  {isLanDirect ? 'LAN' : 'Nube'}
                                </span>
                              </div>
                              <p className="text-[9.5px] font-semibold text-zinc-500 flex items-center gap-1.5 flex-wrap mt-0.5">
                                <span
                                  className={
                                    isBlocked
                                      ? 'text-rose-700 font-extrabold'
                                      : isThisSongReady
                                      ? 'text-emerald-700 font-bold'
                                      : 'text-amber-700 font-semibold'
                                  }
                                >
                                  {isBlocked
                                    ? '⚠ Audio bloqueado'
                                    : isThisSongReady
                                    ? '✓ Listo (este tema)'
                                    : 'Cargando MP3...'}
                                </span>
                                {typeof client.rttMs === 'number' && client.rttMs > 0 && (
                                  <span className="font-mono text-[9px] px-1.5 py-0 rounded bg-white border border-zinc-200 text-zinc-700">
                                    {client.rttMs} ms
                                  </span>
                                )}
                                {typeof client.driftMs === 'number' && isPlaying && (
                                  <span className="font-mono text-[9px] px-1 py-0 rounded bg-white border border-zinc-200 text-zinc-600">
                                    {client.driftMs >= 0 ? `+${client.driftMs}` : client.driftMs}ms
                                  </span>
                                )}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`text-[9px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full text-white shrink-0 ${
                              isBlocked
                                ? 'bg-rose-600'
                                : isThisSongReady
                                ? 'bg-emerald-600'
                                : 'bg-amber-500'
                            }`}
                          >
                            {isBlocked ? 'BLOQ' : isThisSongReady ? 'LISTO' : 'CARGA'}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* MAIN LAYOUT */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Loading Overlay */}
        {isLoading && (
          <div className="absolute inset-0 bg-[#08090c]/90 z-40 flex flex-col items-center justify-center backdrop-blur-2xl">
            <div className="relative w-16 h-16 flex items-center justify-center mb-5">
              <div className="absolute inset-0 border-4 border-rose-500/20 rounded-full" />
              <div className="absolute inset-0 border-4 border-rose-500 border-t-transparent rounded-full animate-spin shadow-[0_0_20px_rgba(244,63,94,0.5)]" />
              <Music size={22} className="text-rose-400" />
            </div>
            <h2 className="text-xl font-semibold text-white mb-1.5 tracking-tight">{currentSong?.title}</h2>
            <p className="text-zinc-400 font-mono text-xs uppercase tracking-widest">{loadStatus}</p>
          </div>
        )}

        {/* SETLIST SIDEBAR (Fondo Blanco, Letras Negras) */}
        <div className="w-84 bg-[#f8f9fa] border-r border-zinc-200 flex flex-col z-10 shrink-0">
          {(() => {
            const setlistReadiness = evaluateInEarPlaylistReadiness(
              songs as PracticeSongItem[],
              pcVaultTracksBySongId
            );
            const songShields = songs.map((s) =>
              evaluateLiveConcertSongShield(
                s,
                pcWavTracksBySongId[s.id],
                pcVaultTracksBySongId[s.id]
              )
            );
            const exportableCount = songShields.filter((sh) => sh.hasMix).length;
            const protectedCount = songShields.filter((sh) => sh.isProtectedOffline).length;
            const wavProtectedCount = songShields.filter((sh) => sh.hasLocalWav).length;
            const pendingWavCount =
              playbackMode === 'LIVE'
                ? songs.filter(
                    (s, idx) => Boolean(s?.foh_mix_url) && !songShields[idx]?.hasLocalWav
                  ).length
                : 0;
            const pendingCount = Math.max(
              setlistReadiness.pendingSongs.length,
              pendingWavCount
            );
            const totalWavBytes = Object.values(pcWavTracksBySongId).reduce(
              (acc, m) => acc + (m?.totalBytes || 0),
              0
            );
            const totalCachedBytes = setlistReadiness.totalCachedBytes + totalWavBytes;

            return (
              <div className="px-4 py-3 border-b border-zinc-200 bg-white space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="font-bold flex items-center text-zinc-900 text-xs uppercase tracking-wider">
                    <LayoutList size={15} className="mr-2 text-[#e11d48]" /> Repertorio En Vivo
                  </h2>
                  <div className="flex items-center gap-1.5">
                    {!isOnline && (
                      <span
                        className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-[9px] font-extrabold text-amber-900 uppercase tracking-wider flex items-center gap-1"
                        title="Sin conexión a internet: operando desde memoria local del PC"
                      >
                        <WifiOff size={9} /> Offline
                      </span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[9.5px] font-mono font-bold tabular-nums flex items-center gap-1 ${
                        exportableCount > 0 && protectedCount === exportableCount
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-amber-50 border-amber-200 text-amber-800'
                      }`}
                      title={`Blindaje Offline en PC: ${protectedCount}/${exportableCount} protegidas (${wavProtectedCount} WAV Master · ${setlistReadiness.readySongs.length} Respaldo MP3)${
                        totalCachedBytes > 0 ? ` · ${formatBytesCompact(totalCachedBytes)}` : ''
                      }`}
                    >
                      <HardDrive
                        size={10}
                        className={
                          exportableCount > 0 && protectedCount === exportableCount
                            ? 'text-emerald-600'
                            : 'text-amber-600'
                        }
                      />
                      <span>
                        {protectedCount}/{exportableCount} PC
                      </span>
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-zinc-100 border border-zinc-200 text-[10px] font-mono font-medium text-zinc-800 tabular-nums">
                      {songs.length} {songs.length === 1 ? 'TEMA' : 'TEMAS'}
                    </span>
                  </div>
                </div>

                {activeAudioTier === 'mp3_failover' && (
                  <div className="text-[10px] font-bold text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-1 flex items-center gap-1.5">
                    <ShieldCheck size={12} className="text-amber-700 shrink-0" />
                    <span className="truncate">Respaldo Offline Activo (show protegido sin red)</span>
                  </div>
                )}

                {/* Botonera: Actualizar Setlist (desde Stem Studio) + Guardar / Volver a Descargar en PC */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={isRefreshingSong || isDownloadingSetlistToPc || isPlaying || !isOnline}
                    onClick={() => void handleRefreshSetlistFromStudio()}
                    className="px-2.5 py-1.5 rounded-xl bg-zinc-100 hover:bg-zinc-200 text-zinc-800 border border-zinc-200 text-[10px] font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all disabled:opacity-40 cursor-pointer"
                    title="Actualizar Setlist con los últimos cambios hechos en Stem Studio o Studio Prompter"
                  >
                    <RefreshCw
                      size={11}
                      className={isRefreshingSong ? 'animate-spin text-[#e11d48]' : 'text-zinc-700'}
                    />
                    <span>Actualizar Setlist</span>
                  </button>

                  {pendingCount > 0 ? (
                    <button
                      type="button"
                      disabled={isDownloadingSetlistToPc || exportableCount === 0 || !isOnline}
                      onClick={() => void handleDownloadPendingSetlistToPc(songs, false, true)}
                      className="px-2.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 border border-amber-600/30 text-[10px] font-extrabold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all disabled:opacity-40 cursor-pointer shadow-2xs"
                      title={`Descargar y blindar en la memoria local del PC las ${pendingCount} canciones pendientes`}
                    >
                      {isDownloadingSetlistToPc ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <CloudDownload size={12} />
                      )}
                      <span>Guardar en PC ({pendingCount})</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isDownloadingSetlistToPc || exportableCount === 0 || isPlaying || !isOnline}
                      onClick={() => void handleForceRedownloadSetlistToPc()}
                      className="px-2.5 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-300 text-[10px] font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all disabled:opacity-40 cursor-pointer"
                      title="Volver a descargar desde la nube todas las canciones del Setlist y actualizar la memoria local del PC"
                    >
                      {isDownloadingSetlistToPc ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <CloudDownload size={12} className="text-emerald-700" />
                      )}
                      <span>Volver a Descargar</span>
                    </button>
                  )}
                </div>

                {pcDownloadProgressMsg && (
                  <div className="text-[10px] font-mono font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1 truncate">
                    {pcDownloadProgressMsg}
                  </div>
                )}
                {syncFeedback && (
                  <div className="text-[10px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1 truncate flex items-center gap-1">
                    <Check size={11} className="text-emerald-600 shrink-0" />
                    <span className="truncate">{syncFeedback}</span>
                  </div>
                )}
              </div>
            );
          })()}

          <div className="flex-1 overflow-y-auto p-3 space-y-2 light-stage-scrollbar">
            {songs.map((s, idx) => {
              const songShield = evaluateLiveConcertSongShield(
                s,
                pcWavTracksBySongId[s.id],
                pcVaultTracksBySongId[s.id]
              );
              const hasMix = songShield.hasMix;
              const hasLyrics = Boolean(s.prompter_data?.lyrics?.length > 0);
              const isSelected = idx === currentSongIndex;
              const isCachedInPc = songShield.isProtectedOffline;
              const isWavCached = songShield.shieldTier === 'wav_master';
              const isRedownloadingThis = redownloadingSongId === s.id;

              // Variantes de tema multi-color inspiradas en Uiverse (Emerald, Blue, Amber, Rose, Purple)
              const themeClasses = [
                'track-theme-emerald',
                'track-theme-blue',
                'track-theme-amber',
                'track-theme-rose',
                'track-theme-purple',
              ];
              const themeClass = themeClasses[idx % themeClasses.length];

              // Progreso interactivo del track cuando está reproduciéndose
              const trackProgress = isSelected && totalDuration > 0
                ? sliderProgressPct
                : 0;

              return (
                <div
                  key={s.id || idx}
                  onClick={() => setCurrentSongIndex(idx)}
                  className={`group live-track-card ${themeClass} ${isSelected ? 'is-selected' : ''}`}
                >
                  {/* Barra de progreso inferior reactiva al audio en vivo */}
                  <div
                    className="live-track-progress"
                    style={{
                      width: isSelected ? `${trackProgress}%` : '0%',
                      opacity: isSelected && trackProgress > 0 ? 1 : 0,
                    }}
                  />

                  {/* Index Badge or Animated Equalizer Bars */}
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-xs font-mono tabular-nums mr-3 shrink-0 transition-transform group-hover:scale-105 font-bold shadow-xs"
                    style={{
                      backgroundColor: 'var(--badge-bg)',
                      color: 'var(--badge-text)',
                    }}
                  >
                    {isSelected && isPlaying ? (
                      <div className="flex items-end gap-[2px] h-3.5">
                        <span className="w-[2.5px] bg-white rounded-full animate-eq-1" />
                        <span className="w-[2.5px] bg-white rounded-full animate-eq-2" />
                        <span className="w-[2.5px] bg-white rounded-full animate-eq-3" />
                        <span className="w-[2.5px] bg-white rounded-full animate-eq-4" />
                      </div>
                    ) : (
                      String(idx + 1).padStart(2, '0')
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1">
                      <p
                        className="truncate text-[13.5px] tracking-tight font-bold"
                        style={{ color: 'var(--title-color)' }}
                      >
                        {s.title}
                      </p>
                      {s.prompter_data?.key && (
                        <span
                          className="text-[9.5px] font-mono px-2 py-0.5 rounded-full shrink-0 font-bold bg-white/80 border shadow-xs"
                          style={{
                            color: 'var(--content-color)',
                            borderColor: 'var(--border-active)',
                          }}
                        >
                          {s.prompter_data.key}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      {!hasMix ? (
                        <span className="text-[9px] px-2 py-0.5 rounded-full bg-rose-100/90 text-rose-800 border border-rose-300 font-semibold uppercase tracking-wider">
                          Sin Mix
                        </span>
                      ) : isWavCached ? (
                        <span
                          className="text-[9px] px-2 py-0.5 rounded-full bg-white/95 text-emerald-800 border border-emerald-400 font-extrabold uppercase tracking-wide flex items-center gap-1 shadow-xs"
                          title="WAV Master sin pérdida + Respaldo local guardados en el PC (0% dependencia de red)"
                        >
                          <Check size={9} className="text-emerald-600" /> WAV PC
                        </span>
                      ) : isCachedInPc ? (
                        <span
                          className="text-[9px] px-2 py-0.5 rounded-full bg-white/90 text-emerald-800 border border-emerald-300 font-bold uppercase tracking-wide flex items-center gap-1 shadow-xs"
                          title="Respaldo local guardado en el PC (Arranque garantizado sin internet)"
                        >
                          <Check size={9} className="text-emerald-600" /> En PC
                        </span>
                      ) : (
                        <span className="text-[9px] px-2 py-0.5 rounded-full bg-white/90 text-amber-800 border border-amber-300 font-bold uppercase tracking-wide flex items-center gap-1 shadow-xs">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" /> Mix Nube
                        </span>
                      )}
                      {hasLyrics && (
                        <span className="text-[9px] px-2 py-0.5 rounded-full bg-white/90 text-zinc-800 border border-zinc-200 font-semibold uppercase tracking-wide shadow-xs">
                          Lyrics
                        </span>
                      )}
                      {hasActiveLiveArrangement(s) && (
                        <span
                          className="text-[9px] px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 font-extrabold uppercase tracking-wide flex items-center gap-0.5 shadow-xs"
                          title="Esta canción tiene un Arreglo de Estructura En Vivo activo"
                        >
                          <Layers size={8} /> Arreglo
                        </span>
                      )}
                      {s.prompter_data?.bpm && (
                        <span
                          className="text-[9.5px] font-mono font-bold tabular-nums"
                          style={{ color: 'var(--content-color)' }}
                        >
                          {Math.round(s.prompter_data.bpm)} BPM
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Botón individual: Volver a descargar esta canción en el PC */}
                  {hasMix && (
                    <button
                      type="button"
                      disabled={isRedownloadingThis || isDownloadingSetlistToPc || isPlaying}
                      onClick={(e) => void handleRedownloadSingleSongToPc(s, e)}
                      className="ml-1.5 w-7 h-7 rounded-lg flex items-center justify-center bg-white/75 hover:bg-white border border-black/10 text-zinc-700 hover:text-zinc-950 opacity-75 group-hover:opacity-100 transition-all shrink-0 cursor-pointer disabled:opacity-35"
                      title={
                        isCachedInPc
                          ? `Volver a descargar "${s.title}" desde la nube`
                          : `Descargar y guardar "${s.title}" en la memoria local del PC`
                      }
                    >
                      {isRedownloadingThis ? (
                        <Loader2 size={12} className="animate-spin text-[#e11d48]" />
                      ) : (
                        <CloudDownload size={13} />
                      )}
                    </button>
                  )}

                  {/* Icono temático Uiverse de estado */}
                  <div
                    className="ml-2 w-6 h-6 rounded-lg flex items-center justify-center opacity-65 group-hover:opacity-100 transition-opacity shrink-0"
                    style={{ color: 'var(--content-color)' }}
                    title={isSelected ? "Pista seleccionada en vivo" : "Hacer clic para activar pista"}
                  >
                    {idx % 5 === 0 && (
                      <svg className="w-4 h-4" aria-hidden="true" fill="none" viewBox="0 0 24 24">
                        <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M8.5 11.5 11 14l4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                      </svg>
                    )}
                    {idx % 5 === 1 && (
                      <svg className="w-4 h-4" aria-hidden="true" fill="none" viewBox="0 0 24 24">
                        <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M10 11h2v5m-2 0h4m-2.592-8.5h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                      </svg>
                    )}
                    {idx % 5 === 2 && (
                      <svg className="w-4 h-4" aria-hidden="true" fill="none" viewBox="0 0 24 24">
                        <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M12 13V8m0 8h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                      </svg>
                    )}
                    {idx % 5 === 3 && (
                      <svg className="w-4 h-4" aria-hidden="true" fill="none" viewBox="0 0 24 24">
                        <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="m15 9-6 6m0-6 6 6m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                      </svg>
                    )}
                    {idx % 5 === 4 && (
                      <svg className="w-4 h-4" aria-hidden="true" fill="none" viewBox="0 0 24 24">
                        <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
                      </svg>
                    )}
                  </div>
                </div>
              );
            })}
            {songs.length === 0 && (
              <div className="text-center text-zinc-500 py-14 px-6 text-xs font-normal bg-white rounded-2xl border border-dashed border-zinc-200">
                Selecciona un Setlist en la barra superior para cargar las canciones del show.
              </div>
            )}
          </div>

          {/* CONTROLES DE TRANSPORTE DE ESCENARIO */}
          <div className="p-4 bg-white border-t border-zinc-200 grid grid-cols-3 gap-2.5">
            {/* Header de Modo Concierto & Teclado Armado */}
            <div className="col-span-3 flex items-center justify-between pb-2 mb-0.5 border-b border-zinc-100">
              <div className="flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full ${
                    isConcertMode ? 'bg-[#e11d48] animate-ping' : 'bg-zinc-400'
                  }`}
                />
                <span className="text-[10px] font-bold tracking-wider uppercase text-zinc-700">
                  {isConcertMode ? 'TECLADO / PEDAL ARMADO' : 'MODO REPOSO'}
                </span>
              </div>
              <button
                type="button"
                onClick={toggleConcertMode}
                className={`px-2.5 py-1 rounded-full text-[9.5px] font-bold tracking-wider uppercase transition-all flex items-center gap-1 cursor-pointer ${
                  isConcertMode
                    ? 'bg-[#e11d48] text-white shadow-xs hover:bg-[#be123c]'
                    : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 border border-zinc-200'
                }`}
                title="Conmutar Modo Concierto para armar o desarmar atajos de teclado y pedales"
              >
                {isConcertMode ? (
                  <>
                    <Radio size={10} className="animate-pulse" />
                    <span>EN CONCIERTO</span>
                  </>
                ) : (
                  <>
                    <Lock size={10} />
                    <span>ACTIVAR</span>
                  </>
                )}
              </button>
            </div>

            <button
              onClick={(e) => {
                (e.currentTarget as HTMLElement)?.blur();
                prevSong();
              }}
              disabled={currentSongIndex === 0}
              className="stage-tactile-btn py-3 rounded-xl flex items-center justify-center text-zinc-700 hover:text-black transition-all disabled:opacity-30 relative group"
              title={isConcertMode ? "Canción Anterior [Flecha Izq / P]" : "Canción Anterior"}
            >
              <SkipBack size={18} />
              {isConcertMode && (
                <span className="absolute bottom-1 text-[8px] font-mono text-zinc-400 group-hover:text-zinc-600">
                  ◀
                </span>
              )}
            </button>
            <button
              onClick={(e) => {
                (e.currentTarget as HTMLElement)?.blur();
                stop();
              }}
              disabled={!currentSong}
              className="stage-tactile-btn py-3 rounded-xl flex items-center justify-center text-zinc-700 hover:text-black transition-all disabled:opacity-30 relative group"
              title={isConcertMode ? "Detener y volver al Conteo Pre-Roll [S / Escape]" : "Detener y volver al Conteo Pre-Roll"}
            >
              <Square size={16} fill="currentColor" />
              {isConcertMode && (
                <span className="absolute bottom-1 text-[8px] font-mono text-zinc-400 group-hover:text-zinc-600">
                  ESC
                </span>
              )}
            </button>
            <button
              onClick={(e) => {
                (e.currentTarget as HTMLElement)?.blur();
                nextSong();
              }}
              disabled={currentSongIndex === songs.length - 1}
              className="stage-tactile-btn py-3 rounded-xl flex items-center justify-center text-zinc-700 hover:text-black transition-all disabled:opacity-30 relative group"
              title={isConcertMode ? "Siguiente Canción [Flecha Der / N]" : "Siguiente Canción"}
            >
              <SkipForward size={18} />
              {isConcertMode && (
                <span className="absolute bottom-1 text-[8px] font-mono text-zinc-400 group-hover:text-zinc-600">
                  ▶
                </span>
              )}
            </button>

            <button
              onClick={(e) => {
                (e.currentTarget as HTMLElement)?.blur();
                if (isPlaying) {
                  pause();
                } else {
                  play();
                }
              }}
              disabled={
                isLoading ||
                !currentSong ||
                (!(fohBufferRef.current && cueBufferRef.current) &&
                  !(currentSong.foh_mix_url || currentSong.foh_mobile_url))
              }
              className={`col-span-3 py-3.5 rounded-2xl flex items-center justify-center text-xs font-semibold transition-all tracking-widest uppercase border ${
                isPlaying
                  ? 'bg-black text-white border-black hover:bg-zinc-800'
                  : 'ruby-pill-accent text-white border-transparent hover:brightness-105 active:scale-[0.98]'
              } disabled:opacity-30`}
            >
              <div className="flex items-center justify-center gap-2">
                {isArmingInEarWait ? (
                  <Loader2 size={17} className="animate-spin mr-0.5" />
                ) : isPlaying ? (
                  <Pause size={19} fill="currentColor" className="mr-0.5" />
                ) : (
                  <Play size={19} fill="currentColor" className="mr-0.5 ml-0.5" />
                )}
                <span>
                  {isArmingInEarWait
                    ? 'SINCRONIZANDO IN-EAR...'
                    : isPlaying
                    ? 'PAUSAR SHOW'
                    : broadcastEnabled && readyClients.length > 0 && currentSong?.id
                    ? `LANZAR (${readyClients.filter((c) => c.readySongId === currentSong.id && c.songReady).length}/${readyClients.length} LISTOS)`
                    : 'LANZAR CANCIÓN'}
                </span>
                {isConcertMode && (
                  <kbd className="ml-2 text-[9px] font-mono px-2 py-0.5 rounded-md bg-white/20 border border-white/30 text-white tracking-widest font-bold">
                    ESPACIO
                  </kbd>
                )}
              </div>
            </button>
          </div>
        </div>

        {/* ÁREA PRINCIPAL DE PROYECCIÓN Y MONITOREO EN VIVO */}
        <div className="flex-1 bg-white flex flex-col relative overflow-hidden">
          {/* Barra Superior del Escenario: Salto Rápido de Secciones + Selector de Vista + Proyector HDMI */}
          <div className="min-h-[52px] bg-[#EAF2FC] border-b border-[#C4D7F0] px-4 py-2 flex flex-wrap items-center justify-between gap-2.5 z-30 shrink-0">
            {/* Botonera de Salto Rápido a Secciones (Auto-Wrap con scroll limpio si hay muchas repeticiones) */}
            <div className="flex flex-wrap items-center gap-1.5 py-0.5 max-h-[82px] overflow-y-auto light-stage-scrollbar pr-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-600 mr-1 shrink-0">
                Secciones:
              </span>
              {songSections.length === 0 ? (
                <span className="text-[11px] text-slate-500 italic">Sin marcadores configurados</span>
              ) : (
                songSections.map((sec: any, sIdx: number) => {
                  const nextSec = songSections[sIdx + 1];
                  const secEnd = (typeof sec.duration === 'number' && sec.duration > 0) ? sec.time + sec.duration : (nextSec ? nextSec.time : totalDuration);
                  const isSecActive = currentTime >= sec.time && currentTime < secEnd;
                  const secStyle = getSectionSolidStyle(sec.baseName || sec.name || sec.section || '');
                  return (
                    <button
                      key={sec.id || sIdx}
                      onClick={(e) => {
                        (e.currentTarget as HTMLElement)?.blur();
                        seekTo(sec.time);
                      }}
                      className={`px-3 py-1 rounded-full text-[10.5px] uppercase tracking-wider transition-all shrink-0 flex items-center gap-1.5 cursor-pointer ${
                        isSecActive
                          ? `${secStyle.bg} text-white font-bold shadow-xs ring-2 ring-black`
                          : 'bg-white/90 hover:bg-white text-slate-800 border border-[#C6DAF3] font-semibold shadow-2xs'
                      }`}
                      title={`Saltar a ${sec.name || sec.section}`}
                    >
                      <span className="text-[10px]">{secStyle.emoji}</span>
                      <span>{sec.name || sec.section}</span>
                      {sec.isRepeatedOccurrence && (
                        <Repeat size={10} className="opacity-85 shrink-0" />
                      )}
                    </button>
                  );
                })
              )}
              {currentSong && (
                <button
                  type="button"
                  disabled={isConcertMode}
                  onClick={(e) => {
                    (e.currentTarget as HTMLElement)?.blur();
                    setIsArrangementPanelOpen((v) => !v);
                  }}
                  className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider flex items-center gap-1 transition-all shrink-0 ml-1 border ${
                    isConcertMode
                      ? 'bg-zinc-100 text-zinc-400 border-zinc-200 cursor-not-allowed opacity-60'
                      : isArrangementPanelOpen
                      ? 'bg-zinc-900 text-white border-zinc-900 shadow-xs cursor-pointer'
                      : compiledCurrentArrangement.isActive
                      ? 'bg-rose-600 text-white border-rose-700 hover:bg-rose-500 shadow-xs cursor-pointer'
                      : 'bg-white hover:bg-zinc-100 text-slate-800 border-[#C6DAF3] cursor-pointer shadow-2xs'
                  }`}
                  title={
                    isConcertMode
                      ? 'Edición de estructura bloqueada mientras MODO CONCIERTO está activo'
                      : 'Ordenar o repetir secciones (Puente, Coro, etc.) sin modificar el audio original'
                  }
                >
                  <Layers size={11} />
                  <span>
                    {compiledCurrentArrangement.isActive ? 'Estructura Activa' : 'Ordenar / Repetir'}
                  </span>
                </button>
              )}
              {isVamping && (
                <button
                  onClick={() => handleToggleVampSection(0, 0)}
                  className="px-3 py-1 rounded-full text-[10px] font-semibold uppercase ruby-pill-accent text-white flex items-center gap-1 shrink-0 ml-1"
                >
                  <Repeat size={11} /> Salir Loop
                </button>
              )}
            </div>

            {/* Apple Segmented View Mode Control + External Projector */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="apple-segmented-control flex items-center">
                <button
                  onClick={() => setViewMode('dual')}
                  className={`apple-segment-item ${viewMode === 'dual' ? 'active' : ''}`}
                  title="Ver Acordes y Proyección simultáneamente"
                >
                  <Columns size={12} />
                  <span>Stage Dual</span>
                </button>
                <button
                  onClick={() => setViewMode('prompter')}
                  className={`apple-segment-item ${viewMode === 'prompter' ? 'active' : ''}`}
                >
                  <Music size={12} />
                  <span>Solo Acordes</span>
                </button>
                <button
                  onClick={() => setViewMode('lyrics')}
                  className={`apple-segment-item ${viewMode === 'lyrics' ? 'active' : ''}`}
                >
                  <Type size={12} />
                  <span>Solo Letras</span>
                </button>
              </div>

              {/* Asistente Guiado HDMI & Control de Escenario */}
              <div className="relative flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    (document.activeElement as HTMLElement)?.blur();
                    setIsProjectorModalOpen(true);
                  }}
                  className={`px-3.5 py-1.5 rounded-full text-[11px] font-semibold uppercase tracking-wide flex items-center gap-1.5 transition-all cursor-pointer border ${
                    projectorManager.isProjectorConnected
                      ? projectorManager.isBlackout
                        ? 'bg-amber-500 text-slate-950 border-amber-600 font-extrabold shadow-xs'
                        : 'bg-emerald-600 text-white border-emerald-700 font-extrabold shadow-xs hover:bg-emerald-700'
                      : 'apple-glass-card text-zinc-800 hover:text-black hover:border-[#e11d48]'
                  }`}
                  title={
                    projectorManager.isProjectorConnected
                      ? projectorManager.isBlackout
                        ? 'HDMI en Blackout. Haz clic para abrir el Asistente y Cabina HDMI.'
                        : `HDMI en Vivo (${projectorManager.projectorResolution || 'Conectado'}). Clic para calibrar o cambiar modo.`
                      : 'Abrir Asistente Paso a Paso para conectar y proyectar en pantalla HDMI'
                  }
                >
                  <Monitor
                    size={13}
                    className={
                      projectorManager.isProjectorConnected ? 'text-white' : 'text-[#e11d48]'
                    }
                  />
                  <span>
                    {projectorManager.isProjectorConnected
                      ? projectorManager.isBlackout
                        ? 'HDMI: BLACKOUT'
                        : 'HDMI EN VIVO'
                      : projectorManager.hasExternalDisplay
                        ? 'Proyectar HDMI · Listo'
                        : 'Proyector HDMI'}
                  </span>
                  {projectorManager.lyricsReadiness.status === 'unplaced_only' && (
                    <span
                      className="w-2 h-2 rounded-full bg-amber-400"
                      title="Tema con letras en Bandeja: usa el Disparador Manual dentro del Asistente"
                    />
                  )}
                </button>

                {projectorManager.isProjectorConnected && (
                  <button
                    type="button"
                    onClick={() => projectorManager.toggleBlackout()}
                    className={`px-2.5 py-1.5 rounded-full text-[10.5px] font-extrabold uppercase tracking-wide flex items-center gap-1 border cursor-pointer transition-all ${
                      projectorManager.isBlackout
                        ? 'bg-amber-500 text-slate-950 border-amber-600'
                        : 'bg-zinc-900 hover:bg-black text-white border-zinc-900'
                    }`}
                    title="Blackout rápido: apaga o enciende la pantalla HDMI al instante"
                  >
                    <EyeOff size={12} />
                    <span>{projectorManager.isBlackout ? 'On' : 'Blackout'}</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => refreshSongData()}
                disabled={!currentSong || isRefreshingSong}
                className={`apple-glass-card px-3.5 py-1.5 rounded-full text-[11px] font-semibold uppercase tracking-wide flex items-center gap-1.5 transition-all cursor-pointer ${
                  syncFeedback
                    ? 'border-emerald-500 text-emerald-600 bg-emerald-50/50'
                    : 'text-zinc-800 hover:text-black hover:border-zinc-400'
                }`}
                title="Sincronizar letras y cambios guardados recientemente en Lyric Studio"
              >
                {syncFeedback ? (
                  <>
                    <Check size={12} className="text-emerald-500" />
                    <span>{syncFeedback}</span>
                  </>
                ) : (
                  <>
                    <RefreshCw
                      size={12}
                      className={`text-[#e11d48] ${isRefreshingSong ? 'animate-spin' : ''}`}
                    />
                    <span>{isRefreshingSong ? 'Sincronizando...' : 'Sincronizar'}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <LiveArrangementPanel
            isOpen={isArrangementPanelOpen && !isConcertMode}
            onClose={() => setIsArrangementPanelOpen(false)}
            song={currentSong}
            compiled={compiledCurrentArrangement}
            rawSourceMusicDurationSec={rawSourceMusicDur}
            currentTimeSec={currentTime}
            isPlaying={isPlaying}
            isSaving={isSavingArrangement}
            isOnline={isOnline}
            onApplyArrangement={(nextCfg, opts) => handleApplyLiveArrangement(nextCfg, opts)}
            onAuditionSeam={handleAuditionArrangementSeam}
            onJumpToVirtualTime={(vt) => seekTo(vt)}
            onOpenStudioPrompter={() => {
              if (currentSong?.id) {
                sessionStorage.setItem('tandu_active_song_id', currentSong.id);
              }
              navigate('/editor');
            }}
          />

          <div className="flex-1 p-4 overflow-y-auto overflow-x-hidden light-stage-scrollbar flex flex-col relative">
            {currentSong ? (
              viewMode === 'dual' ? (
                <div className="min-h-full w-full grid grid-rows-[minmax(330px,46fr)_minmax(280px,54fr)] gap-3.5">
                  {/* Mitad Superior: Grilla de Compases, Acordes y Voz Guía */}
                  <div className="h-full min-h-0 w-full rounded-2xl overflow-hidden border border-zinc-200 bg-white">
                    <Prompter
                      currentTime={currentTime}
                      totalDuration={displayMusicDuration > 0 ? displayMusicDuration : undefined}
                      preRollDuration={activePreRoll}
                      preRollBars={activePreRollBars}
                      lyricsTimeOffset={lyricMapping.prompterLyricsOffsetSec}
                      bpm={effectivePrompterData?.bpm || 0}
                      timeSignature={effectivePrompterData?.timeSignature}
                      baseOffset={effectivePrompterData?.firstBeatOffset}
                      beatTimes={effectivePrompterData?.beatTimes}
                      chords={effectivePrompterData?.chords || []}
                      sections={effectivePrompterData?.sections || []}
                      lyrics={effectivePrompterData?.lyrics || []}
                      isVamping={isVamping}
                      onVampTrigger={handleToggleVampSection}
                      onSeek={(t) => seekTo(t)}
                      isEditing={false}
                    />
                  </div>
                  {/* Mitad Inferior: Proyección de Letras o Aviso Elegante sin Letras */}
                  {hasSyncedLyricsForDisplay ? (
                    <div className="h-full min-h-0 w-full rounded-2xl overflow-hidden border border-zinc-200 bg-black relative">
                      <LyricVisualizer
                        currentTime={syncedLyricTime}
                        lyrics={effectivePrompterData?.lyrics || []}
                        isPlaying={isPlaying}
                        songTitle={currentSong?.title}
                        settings={{
                          ...(effectivePrompterData?.lyric_settings || {}),
                          showStandbyTitle: true,
                        }}
                        bpm={effectivePrompterData?.bpm || 120}
                        firstBeatOffset={syncedLyricFirstBeatOffset}
                        beatTimes={syncedLyricBeatTimes}
                        background={effectivePrompterData?.background}
                      />
                    </div>
                  ) : (
                    <div className="h-full min-h-0 w-full rounded-2xl overflow-hidden border border-zinc-200 bg-white flex flex-col items-center justify-center p-8 text-center relative shadow-xs">
                      <div className="w-14 h-14 rounded-2xl bg-zinc-100 border border-zinc-200 flex items-center justify-center mb-3 shadow-xs">
                        <Type size={26} className="text-zinc-600" />
                      </div>
                      <h3 className="text-sm font-bold text-zinc-900 uppercase tracking-widest">
                        {hasUnplacedLyricsOnly
                          ? 'Letras guardadas en Bandeja (Modo Manual disponible)'
                          : 'Canción sin letras sincronizadas'}
                      </h3>
                      <p className="text-xs text-zinc-500 max-w-md mt-1.5 leading-relaxed font-normal">
                        {hasUnplacedLyricsOnly
                          ? `Hay ${projectorManager.lyricsReadiness.unplacedLines} líneas cargadas sin tiempos en la Línea de Tiempo. Puedes dispararlas manualmente al instante desde el Asistente HDMI.`
                          : 'Esta pista aún no tiene lírica cargada o acaba de ser configurada en Lyric Studio.'}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 mt-4">
                        {hasUnplacedLyricsOnly && (
                          <button
                            type="button"
                            onClick={() => setIsProjectorModalOpen(true)}
                            className="px-4 py-2.5 rounded-xl bg-[#e11d48] hover:bg-[#be123c] text-white font-bold text-xs uppercase tracking-wider transition-all shadow-sm flex items-center gap-2 cursor-pointer active:scale-95"
                          >
                            <Monitor size={13} />
                            <span>Abrir Disparador Manual HDMI</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => refreshSongData()}
                          disabled={isRefreshingSong}
                          className="px-4 py-2.5 rounded-xl border border-zinc-300 hover:bg-zinc-100 text-zinc-800 font-bold text-xs uppercase tracking-wider transition-all shadow-xs flex items-center gap-2 cursor-pointer active:scale-95"
                        >
                          <RefreshCw size={13} className={isRefreshingSong ? 'animate-spin text-[#e11d48]' : 'text-[#e11d48]'} />
                          <span>{isRefreshingSong ? 'Buscando letras...' : 'Sincronizar ahora'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setViewMode('prompter')}
                          className="px-4 py-2.5 rounded-xl bg-black hover:bg-zinc-800 text-white font-bold text-xs uppercase tracking-wider transition-all shadow-sm flex items-center gap-2 cursor-pointer active:scale-95"
                        >
                          <Maximize2 size={13} />
                          <span>Maximizar a 'Solo Acordes'</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : viewMode === 'prompter' ? (
                <div className="h-full min-h-[360px] relative z-10 w-full rounded-2xl overflow-hidden border border-zinc-200 bg-white">
                  <Prompter
                    currentTime={currentTime}
                    totalDuration={displayMusicDuration > 0 ? displayMusicDuration : undefined}
                    preRollDuration={activePreRoll}
                    preRollBars={activePreRollBars}
                    lyricsTimeOffset={lyricMapping.prompterLyricsOffsetSec}
                    bpm={effectivePrompterData?.bpm || 0}
                    timeSignature={effectivePrompterData?.timeSignature}
                    baseOffset={effectivePrompterData?.firstBeatOffset}
                    beatTimes={effectivePrompterData?.beatTimes}
                    chords={effectivePrompterData?.chords || []}
                    sections={effectivePrompterData?.sections || []}
                    lyrics={effectivePrompterData?.lyrics || []}
                    isVamping={isVamping}
                    onVampTrigger={handleToggleVampSection}
                    onSeek={(t) => seekTo(t)}
                    isEditing={false}
                  />
                </div>
              ) : (
                <div className="h-full min-h-[300px] relative z-10 w-full rounded-2xl overflow-hidden border border-zinc-200 bg-black">
                  {hasSyncedLyricsForDisplay ? (
                    <LyricVisualizer
                      currentTime={syncedLyricTime}
                      lyrics={effectivePrompterData?.lyrics || []}
                      isPlaying={isPlaying}
                      songTitle={currentSong?.title}
                      settings={{
                        ...(effectivePrompterData?.lyric_settings || {}),
                        showStandbyTitle: true,
                      }}
                      bpm={effectivePrompterData?.bpm || 120}
                      firstBeatOffset={syncedLyricFirstBeatOffset}
                      beatTimes={syncedLyricBeatTimes}
                      background={effectivePrompterData?.background}
                    />
                  ) : (
                    <div className="h-full w-full bg-white flex flex-col items-center justify-center p-8 text-center">
                      <div className="w-16 h-16 rounded-2xl bg-zinc-100 border border-zinc-200 flex items-center justify-center mb-3 shadow-xs">
                        <Type size={28} className="text-zinc-600" />
                      </div>
                      <h3 className="text-base font-bold text-zinc-900 uppercase tracking-widest">
                        {hasUnplacedLyricsOnly
                          ? 'Letras guardadas en Bandeja (Modo Manual disponible)'
                          : 'Sin letras para proyectar'}
                      </h3>
                      <p className="text-xs text-zinc-500 max-w-sm mt-1.5 font-normal">
                        {hasUnplacedLyricsOnly
                          ? `Hay ${projectorManager.lyricsReadiness.unplacedLines} líneas cargadas sin tiempos. Usa el Asistente HDMI para proyectarlas manualmente al instante.`
                          : 'Esta pista aún no tiene lírica cargada o acaba de ser configurada en Lyric Studio.'}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 mt-4">
                        {hasUnplacedLyricsOnly && (
                          <button
                            type="button"
                            onClick={() => setIsProjectorModalOpen(true)}
                            className="px-4 py-2.5 rounded-xl bg-[#e11d48] hover:bg-[#be123c] text-white font-bold text-xs uppercase tracking-wider transition-all shadow-sm flex items-center gap-2 cursor-pointer"
                          >
                            <Monitor size={13} />
                            <span>Abrir Disparador Manual HDMI</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => refreshSongData()}
                          disabled={isRefreshingSong}
                          className="px-4 py-2 rounded-xl border border-zinc-300 hover:bg-zinc-100 text-zinc-800 font-bold text-xs uppercase tracking-wider transition-all shadow-xs flex items-center gap-2 cursor-pointer active:scale-95"
                        >
                          <RefreshCw size={13} className={isRefreshingSong ? 'animate-spin text-[#e11d48]' : 'text-[#e11d48]'} />
                          <span>{isRefreshingSong ? 'Buscando letras...' : 'Sincronizar ahora'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setViewMode('prompter')}
                          className="px-4 py-2 rounded-xl bg-black hover:bg-zinc-800 text-white font-bold text-xs uppercase tracking-wider transition-all shadow-sm flex items-center gap-2 cursor-pointer active:scale-95"
                        >
                          <Maximize2 size={13} />
                          <span>Ver Acordes del Show</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            ) : (
              <div className="h-full flex flex-col items-center justify-center relative overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-50">
                <div className="w-16 h-16 rounded-2xl bg-white border border-zinc-200 flex items-center justify-center mb-4 shadow-sm">
                  <Music size={28} className="text-[#e11d48]" />
                </div>
                <span className="text-zinc-900 text-base font-bold tracking-[0.25em] uppercase">
                  CONSOLA EN ESPERA DE SETLIST
                </span>
                <span className="text-zinc-500 text-xs mt-2 font-normal">
                  Selecciona un repertorio en la parte superior para iniciar el show en vivo
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* HUD OSD Flotante de Escenario (Feedback táctil instantáneo a distancia) */}
      {stageOsd && (
        <div className="fixed inset-0 pointer-events-none z-50 flex items-center justify-center">
          <div className="apple-glass-card bg-black/90 backdrop-blur-md text-white border border-white/15 px-8 py-5 rounded-3xl shadow-2xl flex items-center gap-4 transition-all">
            {stageOsd.type === 'play' && (
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-400 shrink-0">
                <Play size={24} fill="currentColor" className="ml-1" />
              </div>
            )}
            {stageOsd.type === 'pause' && (
              <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-400 shrink-0">
                <Pause size={24} fill="currentColor" />
              </div>
            )}
            {stageOsd.type === 'stop' && (
              <div className="w-12 h-12 rounded-2xl bg-rose-500/20 border border-rose-400/40 flex items-center justify-center text-rose-400 shrink-0">
                <Square size={20} fill="currentColor" />
              </div>
            )}
            {(stageOsd.type === 'next' || stageOsd.type === 'prev') && (
              <div className="w-12 h-12 rounded-2xl bg-sky-500/20 border border-sky-400/40 flex items-center justify-center text-sky-400 shrink-0">
                {stageOsd.type === 'next' ? <SkipForward size={22} /> : <SkipBack size={22} />}
              </div>
            )}
            {stageOsd.type === 'mode_on' && (
              <div className="w-12 h-12 rounded-2xl bg-[#e11d48]/25 border border-[#e11d48]/50 flex items-center justify-center text-[#e11d48] shrink-0">
                <Radio size={24} className="animate-pulse" />
              </div>
            )}
            {stageOsd.type === 'mode_off' && (
              <div className="w-12 h-12 rounded-2xl bg-zinc-700/40 border border-zinc-600/50 flex items-center justify-center text-zinc-300 shrink-0">
                <Lock size={22} />
              </div>
            )}
            <div className="flex flex-col text-left min-w-0">
              <span className="text-sm font-bold tracking-wider uppercase text-white">
                {stageOsd.label}
              </span>
              {stageOsd.sublabel && (
                <span className="text-xs text-zinc-400 max-w-sm truncate font-medium mt-0.5">
                  {stageOsd.sublabel}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Rack DSP: Ecualizador de 18 Bandas & Matriz de Salida Multicanal */}
      <StageEqualizerConsole
        isOpen={isEqDrawerOpen}
        onClose={() => setIsEqDrawerOpen(false)}
        profile={activeEqProfile}
        onChangeProfile={updateActiveEqProfile}
        memoryScope={eqMemoryScope}
        onChangeMemoryScope={handleChangeMemoryScope}
        currentSongTitle={currentSong?.title}
        routingMode={routingMode}
        onChangeRoutingMode={setRoutingMode}
        multiChannelPatch={multiChannelPatch}
        onChangeMultiChannelPatch={setMultiChannelPatch}
        hardwareMaxChannels={hardwareMaxChannels}
        audioOutputs={audioOutputs}
        fohAnalyser={fohAnalyserRef.current}
        cueAnalyser={cueAnalyserRef.current}
        sinkSwitchError={sinkSwitchError}
        loadedStems={loadedStemsSummary}
        isLoadingStems={isLoadingStems}
        onOpenSoundcheck={() => {
          setIsEqDrawerOpen(false);
          navigate('/soundcheck');
        }}
      />

      {/* Asistente Paso a Paso & Cabina En Vivo Proyector HDMI */}
      <StageProjectorAssistantModal
        isOpen={isProjectorModalOpen}
        onClose={() => setIsProjectorModalOpen(false)}
        songTitle={currentSong?.title || ''}
        displays={projectorManager.displays}
        selectedDisplayId={projectorManager.selectedDisplayId}
        setSelectedDisplayId={projectorManager.setSelectedDisplayId}
        hasExternalDisplay={projectorManager.hasExternalDisplay}
        isExtendedHint={projectorManager.isExtendedHint}
        windowMgmtPermission={projectorManager.windowMgmtPermission}
        isProjectorConnected={projectorManager.isProjectorConnected}
        isProjectorFullscreen={projectorManager.isProjectorFullscreen}
        projectorResolution={projectorManager.projectorResolution}
        isBlackout={projectorManager.isBlackout}
        curtainMode={projectorManager.curtainMode}
        isFrozen={projectorManager.isFrozen}
        displaySettings={projectorManager.displaySettings}
        manualLine={projectorManager.manualLine}
        lyricsReadiness={projectorManager.lyricsReadiness}
        wirelessStatus={projectorManager.wirelessStatus}
        projectorError={projectorManager.projectorError}
        detectDisplays={projectorManager.detectDisplays}
        launchOrInjectProjector={projectorManager.launchOrInjectProjector}
        closeProjector={projectorManager.closeProjector}
        toggleBlackout={projectorManager.toggleBlackout}
        setCurtain={projectorManager.setCurtain}
        toggleFreeze={projectorManager.toggleFreeze}
        updateDisplaySettings={projectorManager.updateDisplaySettings}
        projectManualLine={projectorManager.projectManualLine}
        clearManualLine={projectorManager.clearManualLine}
        requestProjectorFullscreen={projectorManager.requestProjectorFullscreen}
      />
    </div>
  );
}

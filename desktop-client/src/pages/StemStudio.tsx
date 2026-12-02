import { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import './StemStudio.css';
import { supabase } from '../lib/supabase';
import StemUploader from '../components/StemUploader';
import {
  DSP_PRESETS,
  processAudioBufferDspV2,
  type DspFormat,
  type DspPreset,
  type PitchMode,
} from '../lib/dspDecorrelator';
import { Music, FolderPlus, Disc3, FileAudio, Loader2, Trash2, Sparkles, CheckCircle, RefreshCw, Play, Pause, Plus, Shield, Zap, Cloud, Star, ArrowRight, Edit3, Save, Search, ChevronRight, Layers, Scissors } from 'lucide-react';
import {
  findMasterAndDrumStems,
  decodeAudioUrlToBuffer,
  repairAndRelockBeatGrid,
  mixProjectStemsToMasterBlob,
} from '../utils/beatGridDSP';
import { loadLameJs } from '../utils/loadLameJs';

const FAKE_BAND_ID = "00000000-0000-0000-0000-000000000000";

const DSP_MIME: Record<DspFormat, string> = { wav: 'audio/wav', flac: 'audio/flac', mp3: 'audio/mpeg' };
const DSP_POLL_MS = 5000;
const DSP_MAX_POLLS = 720; // 60 min (incluye cold boot de la GPU)

const PRESET_SHORT_LABEL: Record<DspPreset, string> = {
  transparent: 'Transparent',
  stealth: 'Stealth',
  cloak: 'MaxCloak',
};

/** Supabase Storage rechaza acentos y varios símbolos en las rutas. */
const sanitizeFileName = (name: string) =>
  name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_');

export default function StemStudio() {
  const navigate = useNavigate();
  const [songs, setSongs] = useState<any[]>([]);
  const [selectedSongId, setSelectedSongId] = useState<string | null>(() => {
    return sessionStorage.getItem('tandu_active_song_id');
  });
  const [stems, setStems] = useState<any[]>([]);
  const [loadingSongs, setLoadingSongs] = useState(true);
  const [loadingStems, setLoadingStems] = useState(false);
  const [projectSearch, setProjectSearch] = useState('');

  // AI Generator & Grid Metadata state
  const [isGeneratingAI, setIsGeneratingAI] = useState(false);
  const [isRelockingLocal, setIsRelockingLocal] = useState(false);
  const [isCreatingMaster, setIsCreatingMaster] = useState(false);
  const [isSavingMeta, setIsSavingMeta] = useState(false);
  const [aiSuccessMessage, setAiSuccessMessage] = useState<string | null>(null);
  const [manualKey, setManualKey] = useState<string>('');
  const [manualBpm, setManualBpm] = useState<string>('');
  const [timeSignature, setTimeSignature] = useState<string>('4/4');
  const [showSplitterComplement, setShowSplitterComplement] = useState<boolean>(false);

  // Watermark DSP v2 state
  const [watermarkJobStatus, setWatermarkJobStatus] = useState<'idle' | 'pending' | 'processing' | 'completed' | 'failed'>('idle');
  const [cleanAudioUrl, setCleanAudioUrl] = useState<string | null>(null);
  const [dspMessage, setDspMessage] = useState<string | null>(null);
  const [dspFormat, setDspFormat] = useState<DspFormat>('wav');
  const [dspPreset, setDspPreset] = useState<DspPreset>('stealth');
  const [dspEngine, setDspEngine] = useState<'local' | 'cloud'>('local');
  const [pitchMode, setPitchMode] = useState<PitchMode>('lock_440');
  const [useSmartRemix, setUseSmartRemix] = useState(true);
  const [useAntiSuno, setUseAntiSuno] = useState(true);
  const [useTransientPunch, setUseTransientPunch] = useState(true);
  const [useTapeBed, setUseTapeBed] = useState(true);
  const [useSideBloom, setUseSideBloom] = useState(true);
  const [useGhostMidiBass, setUseGhostMidiBass] = useState(true);
  const [useConstellationPoison, setUseConstellationPoison] = useState(false);
  const [useConstellationTilt, setUseConstellationTilt] = useState(true);
  const [usePhaseDispersion, setUsePhaseDispersion] = useState(true);
  const [decorrelatingStemId, setDecorrelatingStemId] = useState<string | null>(null);
  const [dspTelemetry, setDspTelemetry] = useState<{
    preset: string;
    speedShiftPct: number;
    peakDbtp: number;
    decorrelationPct: number;
    engine: string;
    timeSec?: number;
  } | null>(null);
  const dspBusyRef = useRef(false);
  const mountedRef = useRef(true);
  const selectedSongRef = useRef<string | null>(null);

  // AI Splitter State
  const [isSplitting, setIsSplitting] = useState(false);
  const [splitMessage, setSplitMessage] = useState<string | null>(null);
  const [splitFormat, setSplitFormat] = useState<'mp3' | 'wav'>('mp3');
  
  // Audio Playback & Real Waveform State
  const [playingStemId, setPlayingStemId] = useState<string | null>(null);
  const [playProgress, setPlayProgress] = useState<{ current: number; duration: number }>({ current: 0, duration: 0 });
  const [waveformsMap, setWaveformsMap] = useState<Record<string, number[]>>({});
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const decodeWaveformForStem = async (stem: any) => {
    if (!stem?.id || !stem?.file_url || waveformsMap[stem.id]) return;
    try {
      const res = await fetch(stem.file_url);
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      try {
        const audioBuf = await ctx.decodeAudioData(buf.slice(0));
        const raw = audioBuf.getChannelData(0);
        const bars = 80;
        const blockSize = Math.max(1, Math.floor(raw.length / bars));
        const peaks: number[] = [];
        let maxPeak = 0.01;
        for (let i = 0; i < bars; i++) {
          let sum = 0;
          const start = i * blockSize;
          const step = Math.max(1, Math.floor(blockSize / 64));
          let count = 0;
          for (let j = 0; j < blockSize && start + j < raw.length; j += step) {
            const v = Math.abs(raw[start + j]);
            if (v > sum) sum = v;
            count++;
          }
          peaks.push(sum);
          if (sum > maxPeak) maxPeak = sum;
        }
        const normalized = peaks.map(p => Math.max(8, Math.min(96, Math.round((p / maxPeak) * 92))));
        if (mountedRef.current) {
          setWaveformsMap(prev => ({ ...prev, [stem.id]: normalized }));
        }
      } finally {
        ctx.close().catch(() => {});
      }
    } catch {
      // Fallback silencioso si CORS o red impide decodificar
    }
  };

  const togglePlay = (stem: any) => {
    if (playingStemId === stem.id) {
      audioRef.current?.pause();
      setPlayingStemId(null);
    } else {
      if (audioRef.current) {
        audioRef.current.src = stem.file_url;
        audioRef.current.play().catch(e => console.error("Playback failed", e));
        setPlayingStemId(stem.id);
        setPlayProgress({ current: 0, duration: stem.metadata?.duration_seconds || 0 });
        decodeWaveformForStem(stem);
      }
    }
  };

  const handleSeekAudio = (stem: any, e: React.MouseEvent<HTMLDivElement>) => {
    if (playingStemId !== stem.id || !audioRef.current || !audioRef.current.duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audioRef.current.currentTime = pct * audioRef.current.duration;
    setPlayProgress({ current: audioRef.current.currentTime, duration: audioRef.current.duration });
  };

  useEffect(() => {
    fetchSongs();
  }, []);

  useEffect(() => {
    selectedSongRef.current = selectedSongId;
    if (selectedSongId) {
      sessionStorage.setItem('tandu_active_song_id', selectedSongId);
      fetchStems(selectedSongId);
      const activeSong = songs.find(s => s.id === selectedSongId);
      if (activeSong) {
        const pd = activeSong.prompter_data || {};
        setTimeSignature(pd.timeSignature || '4/4');
        setManualKey(pd.key || '');
        setManualBpm(pd.bpm ? String(Math.round(Number(pd.bpm))) : '');
      }
      if (audioRef.current) {
        audioRef.current.pause();
        setPlayingStemId(null);
      }
      if (!dspBusyRef.current) {
        setWatermarkJobStatus('idle');
        setCleanAudioUrl(null);
        setDspMessage(null);
        setDspTelemetry(null);
      }
    } else {
      setStems([]);
    }
  }, [selectedSongId, songs]);

  // Stop DSP polling when the page unmounts & sync tail-trimmed stems in real time
  useEffect(() => {
    mountedRef.current = true;
    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      bc = new BroadcastChannel('tandu_stage_sync');
      bc.onmessage = (event) => {
        if (event.data?.type === 'STEM_AUDIO_UPDATED' && event.data?.songId === selectedSongRef.current) {
          const updatedStemId = event.data.stemId as string | undefined;
          if (updatedStemId) {
            setWaveformsMap((prev) => {
              const next = { ...prev };
              delete next[updatedStemId];
              return next;
            });
          }
          if (selectedSongRef.current) {
            void fetchStems(selectedSongRef.current);
          }
        }
      };
    }
    return () => {
      mountedRef.current = false;
      bc?.close();
    };
  }, []);

  const [isUploadingWatermark, setIsUploadingWatermark] = useState(false);

  /**
   * Ejecuta la decorrelación Stealth Master DSP v3 (5 vectores agresivos) tanto para
   * un archivo subido como para una pista ya existente en el proyecto (1-Click Track Decorrelation).
   */
  const executeDspDecorrelation = async (params: {
    file?: File;
    existingStem?: any;
  }) => {
    const { file, existingStem } = params;
    if ((!file && !existingStem) || !selectedSongId || dspBusyRef.current) return;

    const targetSongId = selectedSongId;
    const format = dspFormat;
    const preset = dspPreset;
    const engine = dspEngine;
    const mime = DSP_MIME[format];
    const ts = Date.now();

    const rawName = file ? file.name : (existingStem?.name || 'Track');
    const baseName = rawName.replace(/\.[^.]+$/, '').replace(/\s*\(DSP[^)]*\)\s*$/i, '') || rawName;
    const presetLabel = PRESET_SHORT_LABEL[preset];
    const outputPath = `${FAKE_BAND_ID}/${targetSongId}/${ts}_${sanitizeFileName(baseName)}_DSP_${preset}.${format}`;

    let inputPath = '';
    let inputUploaded = false;

    dspBusyRef.current = true;
    if (existingStem?.id) setDecorrelatingStemId(existingStem.id);
    setWatermarkJobStatus('pending');
    setCleanAudioUrl(null);
    setDspTelemetry(null);

    const runLocalPipeline = async (): Promise<{
      finalUrl: string;
      speedShiftPct: number;
      peakDbtp: number;
      decorrelationPct: number;
      timeSec: number;
    }> => {
      setWatermarkJobStatus('processing');
      setDspMessage(
        file
          ? '[1/5] Decodificando archivo de audio en Motor Local DSP v3...'
          : `[1/5] Descargando y decodificando "${existingStem.name}"...`
      );

      const arrayBuffer = file
        ? await file.arrayBuffer()
        : await (async () => {
            const res = await fetch(existingStem.file_url);
            if (!res.ok) throw new Error(`No se pudo descargar la pista (${res.status})`);
            return res.arrayBuffer();
          })();

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const audioCtx = new AudioCtx({ sampleRate: 44100 });
      let decodedBuffer: AudioBuffer;
      try {
        decodedBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
      } finally {
        audioCtx.close().catch(() => {});
      }

      const result = await processAudioBufferDspV2(
        decodedBuffer,
        preset,
        format,
        (stepMsg) => {
          if (mountedRef.current) setDspMessage(`DSP v4 • ${stepMsg}`);
        },
        {
          pitchMode: pitchMode,
          smartRemix: useSmartRemix,
          lockOriginalPitch: pitchMode === 'lock_440',
          antiSunoHumanizer: useAntiSuno,
          humanTransientPunch: useTransientPunch,
          tapeWarmthBed: useTapeBed,
          sideBloom: useSideBloom,
          ghostMidiBass: useGhostMidiBass,
          constellationPoison: useConstellationPoison,
          constellationTilt: useConstellationTilt,
          phaseDispersion: usePhaseDispersion,
        }
      );

      if (mountedRef.current) {
        setIsUploadingWatermark(true);
        setDspMessage('Subiendo Master Decorrelacionado a Supabase Storage...');
      }

      const { error: saveError } = await supabase.storage
        .from('audios')
        .upload(outputPath, result.blob, { contentType: mime, upsert: true });
      if (saveError) throw new Error(`Error guardando el resultado en Storage: ${saveError.message}`);

      const finalUrl = supabase.storage.from('audios').getPublicUrl(outputPath).data.publicUrl;
      return {
        finalUrl,
        speedShiftPct: result.speedShiftPct,
        peakDbtp: result.peakDbtp,
        decorrelationPct: result.decorrelationPct,
        timeSec: result.processingTimeSec,
      };
    };

    try {
      let finalUrl = '';
      let speedShiftPct = 3.2;
      let peakDbtp = -0.3;
      let decorrelationPct = preset === 'cloak' ? 98.2 : preset === 'stealth' ? 92.4 : 78.5;
      let usedEngine: 'local' | 'cloud' = engine;
      let timeSec: number | undefined;
      let predictionId: string | undefined;

      if (engine === 'local') {
        const localRes = await runLocalPipeline();
        finalUrl = localRes.finalUrl;
        speedShiftPct = localRes.speedShiftPct;
        peakDbtp = localRes.peakDbtp;
        decorrelationPct = localRes.decorrelationPct;
        timeSec = localRes.timeSec;
      } else {
        try {
          const tCloud0 = performance.now();
          let audioUrl = existingStem?.file_url || '';

          if (file) {
            setIsUploadingWatermark(true);
            setDspMessage('Subiendo archivo original para Cloud Worker...');
            inputPath = `${FAKE_BAND_ID}/temp/dsp_${ts}_${sanitizeFileName(file.name)}`;
            const { error: uploadError } = await supabase.storage
              .from('audios')
              .upload(inputPath, file, { contentType: file.type || undefined });
            if (uploadError) throw new Error(`Error subiendo audio: ${uploadError.message}`);
            inputUploaded = true;
            audioUrl = supabase.storage.from('audios').getPublicUrl(inputPath).data.publicUrl;
          }

          const { data: signed, error: signError } = await supabase.storage
            .from('audios')
            .createSignedUploadUrl(outputPath);
          if (signError) console.warn('[DSP] Sin URL firmada, se usará la salida de Replicate:', signError.message);

          setIsUploadingWatermark(false);
          setDspMessage(`Iniciando job Cloud DSP v3 (${presetLabel})...`);

          const startRes = await fetch('/api/ai/watermark', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioUrl,
              uploadUrl: signed?.signedUrl,
              jobId: String(ts),
              outputFormat: format,
              preset,
              pitchMode,
              smartRemix: useSmartRemix,
              lockOriginalPitch: pitchMode === 'lock_440',
              antiSunoHumanizer: useAntiSuno,
              humanTransientPunch: useTransientPunch,
              tapeWarmthBed: useTapeBed,
              sideBloom: useSideBloom,
              ghostMidiBass: useGhostMidiBass,
              constellationPoison: useConstellationPoison,
            }),
          });
          const startData = await startRes.json().catch(() => ({}));
          if (!startRes.ok) throw new Error(startData.error || `Error ${startRes.status} al iniciar el job DSP`);
          predictionId = startData.predictionId;

          let output: any = null;
          for (let poll = 1; poll <= DSP_MAX_POLLS; poll++) {
            await new Promise((r) => setTimeout(r, DSP_POLL_MS));
            if (!mountedRef.current) return;

            const statusRes = await fetch('/api/ai/watermark-status', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ predictionId }),
            });
            const statusData = await statusRes.json().catch(() => ({}));
            if (!statusRes.ok) throw new Error(statusData.error || `Error ${statusRes.status} consultando el job`);

            if (statusData.done) {
              if (statusData.failed) throw new Error(statusData.error || 'El worker DSP falló');
              output = statusData.output;
              break;
            }

            if (statusData.status === 'starting') {
              setWatermarkJobStatus('pending');
              setDspMessage(`Despertando contenedor Cloud... (${poll})`);
            } else {
              setWatermarkJobStatus('processing');
              setDspMessage(
                statusData.step
                  ? `Cloud ${statusData.step}`
                  : `Decorrelacionando audio en Cloud (${presetLabel})... (${poll})`
              );
            }
          }
          if (output == null) throw new Error('Tiempo de espera agotado para el job DSP');

          setDspMessage('Guardando resultado en Storage...');
          const uploadedByWorker = signed && (output?.uploaded === true || output === 'uploaded');
          if (!uploadedByWorker) {
            const replicateUrl = typeof output === 'string' ? output : output?.file;
            if (typeof replicateUrl !== 'string' || !replicateUrl.startsWith('http')) {
              throw new Error('El worker no devolvió un archivo válido');
            }
            const fileRes = await fetch(replicateUrl);
            if (!fileRes.ok) throw new Error(`Replicate devolvió error ${fileRes.status} al descargar el resultado`);
            const blob = await fileRes.blob();
            const { error: saveError } = await supabase.storage
              .from('audios')
              .upload(outputPath, blob, { contentType: mime, upsert: true });
            if (saveError) throw new Error(`Error guardando el resultado en Storage: ${saveError.message}`);
          }
          finalUrl = supabase.storage.from('audios').getPublicUrl(outputPath).data.publicUrl;
          if (typeof output?.speed_shift_pct === 'number') speedShiftPct = output.speed_shift_pct;
          if (typeof output?.peak_dbtp === 'number') peakDbtp = output.peak_dbtp;
          if (typeof output?.decorrelation_pct === 'number') decorrelationPct = output.decorrelation_pct;
          timeSec = Number(((performance.now() - tCloud0) / 1000).toFixed(1));
        } catch (cloudErr: any) {
          console.warn('[DSP] Cloud worker no disponible, ejecutando automáticamente en Motor Local DSP v3:', cloudErr);
          usedEngine = 'local';
          const localRes = await runLocalPipeline();
          finalUrl = localRes.finalUrl;
          speedShiftPct = localRes.speedShiftPct;
          peakDbtp = localRes.peakDbtp;
          decorrelationPct = localRes.decorrelationPct;
          timeSec = localRes.timeSec;
        }
      }

      const { error: stemError } = await supabase.from('stems').insert({
        song_id: targetSongId,
        name: `${baseName} (DSP ${presetLabel})`,
        file_url: finalUrl,
        type: 'Audio',
        metadata: {
          original_name: `${baseName}_DSP_${preset}.${format}`,
          format: mime,
          is_master: false,
          dsp_watermark: true,
          dsp_preset: preset,
          dsp_engine: usedEngine,
          speed_shift_pct: speedShiftPct,
          peak_dbtp: peakDbtp,
          decorrelation_pct: decorrelationPct,
          prediction_id: predictionId,
        },
      });
      if (stemError) throw new Error(`Error registrando el stem: ${stemError.message}`);

      if (!mountedRef.current) return;
      setCleanAudioUrl(finalUrl);
      setDspTelemetry({
        preset: presetLabel,
        speedShiftPct,
        peakDbtp,
        decorrelationPct,
        engine: usedEngine === 'local' ? 'Local DSP v3' : 'Cloud DSP v3',
        timeSec,
      });
      setWatermarkJobStatus('completed');
      setDspMessage(
        `¡Decorrelación ${presetLabel} (${decorrelationPct}% Evasión) completada${timeSec ? ` en ${timeSec}s` : ''}! Guardado como "${baseName} (DSP ${presetLabel})".`
      );
      if (selectedSongRef.current === targetSongId) fetchStems(targetSongId);
    } catch (error: any) {
      console.error('[DSP]', error);
      if (mountedRef.current) {
        setWatermarkJobStatus('failed');
        setDspMessage(`Falló el proceso: ${error.message}`);
      }
    } finally {
      dspBusyRef.current = false;
      if (mountedRef.current) {
        setIsUploadingWatermark(false);
        setDecorrelatingStemId(null);
      }
      if (inputUploaded && inputPath) {
        supabase.storage.from('audios').remove([inputPath]).catch(() => {});
      }
    }
  };

  /**
   * Remezcla Multi-Pista Inteligente: Toma los stems del proyecto actual,
   * aplica rebalanceo quirúrgico por instrumento (Vocals, Drums, Bass, Other),
   * suma no-correlacionada y decorrelación master con bajada de tono.
   */
  const handleRemixProjectStems = async () => {
    if (!selectedSongId || dspBusyRef.current) return;
    const projectStems = stems.filter((s) => !s.metadata?.dsp_watermark && s.file_url);
    if (projectStems.length === 0) {
      alert("No hay pistas o stems en este proyecto para remezclar.");
      return;
    }

    const targetSongId = selectedSongId;
    const format = dspFormat;
    const preset = dspPreset;
    const mime = DSP_MIME[format];
    const ts = Date.now();
    const activeSong = songs.find((s) => s.id === targetSongId);
    const baseName = activeSong?.title || 'Project';
    const presetLabel = PRESET_SHORT_LABEL[preset];
    const pitchLabel =
      pitchMode === 'drop_semitone'
        ? 'DropEb'
        : pitchMode === 'a432_detune'
        ? '432Hz'
        : pitchMode === 'detune_down'
        ? 'Detune50'
        : pitchMode === 'lock_440'
        ? '440Hz'
        : 'Varispeed';
    const outputPath = `${FAKE_BAND_ID}/${targetSongId}/${ts}_${sanitizeFileName(baseName)}_RemixedMaster_${pitchLabel}.${format}`;

    dspBusyRef.current = true;
    setWatermarkJobStatus('processing');
    setCleanAudioUrl(null);
    setDspTelemetry(null);

    try {
      setDspMessage(`[1/5] Descargando y decodificando ${projectStems.length} stems del proyecto...`);
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const audioCtx = new AudioCtx({ sampleRate: 44100 });

      let maxLen = 0;
      const decodedStems: { name: string; buffer: AudioBuffer; type: string }[] = [];

      try {
        for (let i = 0; i < projectStems.length; i++) {
          const st = projectStems[i];
          setDspMessage(`[1/5] Decodificando stem ${i + 1}/${projectStems.length}: "${st.name}"...`);
          const res = await fetch(st.file_url);
          if (!res.ok) throw new Error(`No se pudo descargar "${st.name}" (${res.status})`);
          const ab = await res.arrayBuffer();
          const buf = await audioCtx.decodeAudioData(ab.slice(0));
          if (buf.length > maxLen) maxLen = buf.length;
          decodedStems.push({ name: (st.name || '').toLowerCase(), buffer: buf, type: st.type || '' });
        }
      } finally {
        audioCtx.close().catch(() => {});
      }

      setDspMessage(`[2/5] Remezclando quirúrgicamente ${decodedStems.length} capas instrumentales...`);
      await new Promise((r) => setTimeout(r, 10));

      const mixL = new Float32Array(maxLen);
      const mixR = new Float32Array(maxLen);

      for (const st of decodedStems) {
        const bL = st.buffer.getChannelData(0);
        const bR = st.buffer.numberOfChannels > 1 ? st.buffer.getChannelData(1) : bL;
        const bLen = bL.length;

        // Gain weightings: subtly rebalances the mix to break STFT constellation hashes
        let gain = 1.0;
        if (st.name.includes('vocal') || st.name.includes('voz') || st.type.toLowerCase().includes('vocal')) {
          gain = 0.89; // -1.0 dB pocketing so vocals don't monopolize peak hashes
        } else if (st.name.includes('drum') || st.name.includes('bater') || st.type.toLowerCase().includes('drum')) {
          gain = 1.08; // +0.7 dB punch
        } else if (st.name.includes('bass') || st.name.includes('bajo')) {
          gain = 1.04; // +0.3 dB warm sub-body
        } else {
          gain = 1.08; // +0.7 dB wide harmonic field
        }

        for (let i = 0; i < bLen; i++) {
          mixL[i] += bL[i] * gain;
          mixR[i] += bR[i] * gain;
        }
      }

      // Create AudioBuffer from mixed channels
      const offlineCtx = new (window.OfflineAudioContext || (window as any).webkitOfflineAudioContext)(2, maxLen, 44100);
      const mixAudioBuffer = offlineCtx.createBuffer(2, maxLen, 44100);
      mixAudioBuffer.copyToChannel(mixL, 0);
      mixAudioBuffer.copyToChannel(mixR, 1);

      setDspMessage(`[3/5] Aplicando DSP Evasivo (${pitchLabel}) y limitador...`);
      const result = await processAudioBufferDspV2(
        mixAudioBuffer,
        preset,
        format,
        (stepMsg) => {
          if (mountedRef.current) setDspMessage(`DSP v4 Remixer • ${stepMsg}`);
        },
        {
          pitchMode,
          smartRemix: useSmartRemix,
          lockOriginalPitch: pitchMode === 'lock_440',
          antiSunoHumanizer: useAntiSuno,
          humanTransientPunch: useTransientPunch,
          tapeWarmthBed: useTapeBed,
          sideBloom: useSideBloom,
          ghostMidiBass: useGhostMidiBass,
          constellationPoison: useConstellationPoison,
          constellationTilt: useConstellationTilt,
          phaseDispersion: usePhaseDispersion,
        }
      );

      if (mountedRef.current) {
        setIsUploadingWatermark(true);
        setDspMessage('Guardando Master Remezclado en Supabase Storage...');
      }

      const { error: saveError } = await supabase.storage
        .from('audios')
        .upload(outputPath, result.blob, { contentType: mime, upsert: true });
      if (saveError) throw new Error(`Error guardando en Storage: ${saveError.message}`);

      const finalUrl = supabase.storage.from('audios').getPublicUrl(outputPath).data.publicUrl;

      const { error: stemError } = await supabase.from('stems').insert({
        song_id: targetSongId,
        name: `${baseName} (Master Remezclado ${pitchLabel})`,
        file_url: finalUrl,
        type: 'Audio',
        metadata: {
          original_name: `${baseName}_Remixed_${pitchLabel}.${format}`,
          format: mime,
          is_master: false,
          dsp_watermark: true,
          dsp_preset: preset,
          dsp_engine: 'local',
          speed_shift_pct: result.speedShiftPct,
          peak_dbtp: result.peakDbtp,
          decorrelation_pct: result.decorrelationPct,
          is_stem_remix: true,
        },
      });
      if (stemError) throw new Error(`Error registrando el stem: ${stemError.message}`);

      if (!mountedRef.current) return;
      setCleanAudioUrl(finalUrl);
      setDspTelemetry({
        preset: `${presetLabel} Remixer`,
        speedShiftPct: result.speedShiftPct,
        peakDbtp: result.peakDbtp,
        decorrelationPct: result.decorrelationPct,
        engine: 'Local DSP v4',
        timeSec: result.processingTimeSec,
      });
      setWatermarkJobStatus('completed');
      setDspMessage(
        `¡Remezcla de ${decodedStems.length} stems completada en ${result.processingTimeSec}s! Guardado como "${baseName} (Master Remezclado ${pitchLabel})".`
      );
      if (selectedSongRef.current === targetSongId) fetchStems(targetSongId);
    } catch (err: any) {
      console.error('[DSP Remixer]', err);
      if (mountedRef.current) {
        setWatermarkJobStatus('failed');
        setDspMessage(`Falló la remezcla: ${err.message}`);
      }
    } finally {
      dspBusyRef.current = false;
      if (mountedRef.current) {
        setIsUploadingWatermark(false);
      }
    }
  };

  const handleUploadAndProcessWatermark = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;
    try {
      await executeDspDecorrelation({ file });
    } finally {
      inputEl.value = '';
    }
  };

  const handleDecorrelateExistingStem = async (stem: any) => {
    if (!stem?.file_url || dspBusyRef.current) return;
    await executeDspDecorrelation({ existingStem: stem });
  };

  const handleCreateNewProject = async () => {
    const projectName = prompt("Nombre del nuevo proyecto:");
    if (!projectName) return;
    
    try {
      const { data, error } = await supabase
        .from('songs')
        .insert({ band_id: FAKE_BAND_ID, title: projectName })
        .select('id')
        .single();
        
      if (error) throw error;
      
      await fetchSongs();
      setSelectedSongId(data.id);
    } catch (err: any) {
      alert("Error al crear carpeta: " + err.message);
    }
  };

  const handleRenameProject = async (song: any, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextTitle = prompt("Nuevo nombre del proyecto:", song.title);
    if (!nextTitle || nextTitle.trim() === song.title) return;
    const { error } = await supabase.from('songs').update({ title: nextTitle.trim() }).eq('id', song.id);
    if (error) {
      alert("Error al renombrar: " + error.message);
      return;
    }
    fetchSongs();
  };

  const handleDeleteProject = async (song: any, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm(`¿Eliminar el proyecto "${song.title}" y todas sus pistas asociadas?`)) return;
    await supabase.from('stems').delete().eq('song_id', song.id);
    const { error } = await supabase.from('songs').delete().eq('id', song.id);
    if (error) {
      alert("Error al eliminar proyecto: " + error.message);
      return;
    }
    if (selectedSongId === song.id) {
      setSelectedSongId(null);
      sessionStorage.removeItem('tandu_active_song_id');
    }
    fetchSongs();
  };

  const toggleMasterStem = async (targetStem: any) => {
    if (!selectedSongId) return;
    const willBeMaster = !(targetStem.metadata?.is_master === true);
    try {
      for (const s of stems) {
        const nextIsMaster = s.id === targetStem.id ? willBeMaster : false;
        if (Boolean(s.metadata?.is_master) !== nextIsMaster) {
          const nextMeta = { ...(s.metadata || {}), is_master: nextIsMaster };
          await supabase.from('stems').update({ metadata: nextMeta }).eq('id', s.id);
        }
      }
      await fetchStems(selectedSongId);
    } catch (err: any) {
      alert("Error al actualizar pista Master: " + err.message);
    }
  };

  const handleSaveGridMeta = async () => {
    if (!selectedSongId) return;
    setIsSavingMeta(true);
    try {
      const { data: songData } = await supabase.from('songs').select('prompter_data').eq('id', selectedSongId).single();
      const currentPrompterData = songData?.prompter_data || {};
      const parsedBpm = Number(manualBpm);
      const nextPrompterData = {
        ...currentPrompterData,
        timeSignature: timeSignature || '4/4',
        key: manualKey.trim(),
        ...(parsedBpm > 20 && parsedBpm < 300 ? { bpm: parsedBpm } : {}),
      };
      const { error } = await supabase.from('songs').update({ prompter_data: nextPrompterData }).eq('id', selectedSongId);
      if (error) throw error;
      setAiSuccessMessage("Parámetros de Compás, Tonalidad y Tempo guardados.");
      fetchSongs();
      setTimeout(() => setAiSuccessMessage(null), 3500);
    } catch (err: any) {
      alert("Error guardando parámetros: " + err.message);
    } finally {
      setIsSavingMeta(false);
    }
  };

  const fetchSongs = async () => {
    setLoadingSongs(true);
    const { data } = await supabase
      .from('songs')
      .select('*')
      .order('title');
    if (data) {
      setSongs(data);
      const savedId = sessionStorage.getItem('tandu_active_song_id');
      if (savedId && data.some((s: any) => s.id === savedId)) {
        setSelectedSongId(savedId);
      }
    }
    setLoadingSongs(false);
  };

  const fetchStems = async (songId: string) => {
    setLoadingStems(true);
    const { data } = await supabase
      .from('stems')
      .select('*')
      .eq('song_id', songId)
      .order('name');
    if (data) {
      setStems(data);
      // Pre-decodificar ondas en segundo plano para las primeras pistas
      data.slice(0, 6).forEach((s: any) => decodeWaveformForStem(s));
    }
    setLoadingStems(false);
  };

  const handleUploadComplete = (newSongId?: string) => {
    fetchSongs();
    if (newSongId) {
      setSelectedSongId(newSongId);
      fetchStems(newSongId);
    } else if (selectedSongId) {
      fetchStems(selectedSongId);
    }
  };

  const handleGenerateChordsAI = async () => {
    if (!selectedSongId) return;
    setIsGeneratingAI(true);
    setAiSuccessMessage(null);
    
    try {
      const { masterStem, drumStem } = findMasterAndDrumStems(stems);
      const refName = masterStem ? `★ ${masterStem.name} (Master)` : (stems[0]?.name || 'Stems');
      setAiSuccessMessage(`Paso 1/2: Analizando Tempo y Compás desde ${refName}...`);

      const beatsRes = await fetch('/api/ai/beats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ songId: selectedSongId, stems })
      });
      const beatsData = await beatsRes.json();
      if (!beatsRes.ok) throw new Error(beatsData.error || 'Error iniciando Sakemin');
      
      const beatsPredictionId = beatsData.predictionId;
      let isBeatsDone = false;
      let beatsPrompterData: any = null;
      let pollCount = 1;

      while (!isBeatsDone && pollCount < 300) {
        await new Promise(r => setTimeout(r, 2000));
        const statusRes = await fetch('/api/ai/beats_status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ predictionId: beatsPredictionId })
        });
        const statusData = await statusRes.json();
        if (!statusRes.ok) throw new Error(statusData.error || 'Error en polling tempo');
        
        if (statusData.done) {
           isBeatsDone = true;
           
           let rawOutput = statusData.data;
           if (Array.isArray(rawOutput) && rawOutput.length > 0 && typeof rawOutput[0] === 'string' && rawOutput[0].startsWith('http')) {
             const beatFileRes = await fetch(rawOutput[0]);
             rawOutput = await beatFileRes.json();
           }
           
           const newSections: any[] = [];
           if (rawOutput.segments && rawOutput.segments.length > 0) {
             rawOutput.segments.forEach((seg: any) => {
                newSections.push({ name: seg.label.toUpperCase(), time: seg.start });
             });
           }

           const rawBeats: number[] = rawOutput.beats || [];
           const rawDownbeats: number[] = rawOutput.downbeats || [];
           const rawBpm: number = Number(rawOutput.bpm) || 120;

           // Paso 2/2: Motor DSP "Smart Re-Lock & Silence Bridge" sobre el archivo Master (+ Drums si existe)
           setAiSuccessMessage(
             `Paso 2/2: Verificando silencios prolongados y re-sincronizando grilla con ${masterStem?.name || 'Master'}...`
           );

           const masterUrl = masterStem?.file_url || masterStem?.url;
           const drumUrl = drumStem && drumStem.id !== masterStem?.id ? (drumStem.file_url || drumStem.url) : null;
           const [masterBuffer, drumBuffer] = await Promise.all([
             masterUrl ? decodeAudioUrlToBuffer(masterUrl) : Promise.resolve(null),
             drumUrl ? decodeAudioUrlToBuffer(drumUrl) : Promise.resolve(null)
           ]);

           if (masterBuffer) {
             const repaired = repairAndRelockBeatGrid({
               rawBeats,
               rawDownbeats,
               rawBpm,
               timeSignature: timeSignature || '4/4',
               masterBuffer,
               drumBuffer,
               referenceTrackName: masterStem?.name || 'Master'
             });

             beatsPrompterData = {
               bpm: repaired.bpm,
               beatTimes: repaired.beatTimes,
               downbeats: repaired.downbeats,
               firstBeatOffset: repaired.firstBeatOffset,
               sections: newSections,
               telemetrySummary: repaired.telemetrySummary
             };
           } else {
             let beatTimes: number[] = [...rawBeats];
             const firstDownbeatTime = rawDownbeats.length > 0 ? rawDownbeats[0] : (beatTimes.length > 0 ? beatTimes[0] : 0);

             if (beatTimes.length > 0 && rawBpm > 0) {
               const beatInterval = 60 / rawBpm;
               let firstBeat = beatTimes[0];
               while (firstBeat - beatInterval >= 0) {
                 firstBeat -= beatInterval;
                 beatTimes.unshift(firstBeat);
               }
               let lastBeat = beatTimes[beatTimes.length - 1];
               while (lastBeat + beatInterval <= 600) {
                 lastBeat += beatInterval;
                 beatTimes.push(lastBeat);
               }
             }

             beatsPrompterData = {
               bpm: rawBpm,
               beatTimes,
               downbeats: rawDownbeats,
               firstBeatOffset: firstDownbeatTime,
               sections: newSections,
               telemetrySummary: `¡Tempo (${Math.round(rawBpm)} BPM), Compás (${timeSignature || '4/4'}) y Grilla guardados!`
             };
           }
        } else {
           if (statusData.status === 'starting' && pollCount > 10) {
             setAiSuccessMessage(`Paso 1/2: IA Tempo despertando (Cold Boot, puede tardar hasta 5-10 min) (Intento ${pollCount})`);
           } else {
             setAiSuccessMessage(`Paso 1/2: IA Tempo Procesando... Estado: ${statusData.status} (Intento ${pollCount})`);
           }
        }
        pollCount++;
      }

      if (!isBeatsDone || !beatsPrompterData) {
         throw new Error('Timeout esperando el análisis de Tempo');
      }

      setAiSuccessMessage(`Tempo (${Math.round(beatsPrompterData.bpm)} BPM) procesado. Guardando grilla...`);
      
      const { data: songData } = await supabase.from('songs').select('prompter_data').eq('id', selectedSongId).single();
      const currentPrompterData = songData?.prompter_data || {};
      
      const finalPrompterData = {
        ...currentPrompterData,
        bpm: beatsPrompterData.bpm,
        timeSignature: timeSignature || currentPrompterData.timeSignature || '4/4',
        key: manualKey.trim() || currentPrompterData.key || '',
        beatTimes: beatsPrompterData.beatTimes,
        downbeats: beatsPrompterData.downbeats,
        firstBeatOffset: beatsPrompterData.firstBeatOffset,
        sections: beatsPrompterData.sections.length > 0 ? beatsPrompterData.sections : currentPrompterData.sections,
        lastAiDetection: new Date().toLocaleString('es-PE')
      };

      const { error: updateError } = await supabase.from('songs').update({ prompter_data: finalPrompterData }).eq('id', selectedSongId);
      if (updateError) throw new Error(updateError.message);

      setManualBpm(String(Math.round(Number(beatsPrompterData.bpm))));
      setAiSuccessMessage(beatsPrompterData.telemetrySummary || `¡Tempo (${Math.round(beatsPrompterData.bpm)} BPM), Compás (${finalPrompterData.timeSignature}) y Grilla guardados!`);
      fetchSongs();
      setTimeout(() => setAiSuccessMessage(null), 6500);

    } catch (error: any) {
      console.error("Error saving AI:", error);
      alert(`Falló la detección IA: ${error.message}`);
    } finally {
      setIsGeneratingAI(false);
    }
  };

  const handleRelockSilencesLocal = async () => {
    if (!selectedSongId || stems.length === 0) return;
    setIsRelockingLocal(true);
    setAiSuccessMessage(null);

    try {
      const { masterStem, drumStem } = findMasterAndDrumStems(stems);
      if (!masterStem) {
        throw new Error('No se encontró una pista Master o de referencia para analizar.');
      }

      setAiSuccessMessage(`Analizando silencios prolongados en "${masterStem.name}" y re-calculando tempo/fase...`);

      const { data: songData } = await supabase.from('songs').select('prompter_data').eq('id', selectedSongId).single();
      const currentPrompterData = songData?.prompter_data || {};

      const baseBpm = Number(manualBpm) || Number(currentPrompterData.bpm) || 120;
      const activeTimeSig = timeSignature || currentPrompterData.timeSignature || '4/4';

      const masterUrl = masterStem.file_url || masterStem.url;
      const drumUrl = drumStem && drumStem.id !== masterStem.id ? (drumStem.file_url || drumStem.url) : null;

      const [masterBuffer, drumBuffer] = await Promise.all([
        decodeAudioUrlToBuffer(masterUrl),
        drumUrl ? decodeAudioUrlToBuffer(drumUrl) : Promise.resolve(null)
      ]);

      if (!masterBuffer) {
        throw new Error('No se pudo decodificar el audio del Master para el re-cálculo DSP.');
      }

      const existingBeats: number[] = Array.isArray(currentPrompterData.beatTimes) && currentPrompterData.beatTimes.length > 0
        ? currentPrompterData.beatTimes
        : [];
      const existingDownbeats: number[] = Array.isArray(currentPrompterData.downbeats)
        ? currentPrompterData.downbeats
        : (currentPrompterData.firstBeatOffset !== undefined ? [Number(currentPrompterData.firstBeatOffset)] : []);

      const repaired = repairAndRelockBeatGrid({
        rawBeats: existingBeats,
        rawDownbeats: existingDownbeats,
        rawBpm: baseBpm,
        timeSignature: activeTimeSig,
        masterBuffer,
        drumBuffer,
        referenceTrackName: masterStem.name || 'Master'
      });

      const finalPrompterData = {
        ...currentPrompterData,
        bpm: repaired.bpm,
        timeSignature: activeTimeSig,
        key: manualKey.trim() || currentPrompterData.key || '',
        beatTimes: repaired.beatTimes,
        downbeats: repaired.downbeats,
        firstBeatOffset: repaired.firstBeatOffset,
        lastAiDetection: new Date().toLocaleString('es-PE')
      };

      const { error: updateError } = await supabase
        .from('songs')
        .update({ prompter_data: finalPrompterData })
        .eq('id', selectedSongId);

      if (updateError) throw new Error(updateError.message);

      setManualBpm(String(Math.round(Number(repaired.bpm))));
      setAiSuccessMessage(repaired.telemetrySummary);
      fetchSongs();
      setTimeout(() => setAiSuccessMessage(null), 6500);
    } catch (err: any) {
      console.error('Error en Re-Lock local de silencios:', err);
      alert(`Error al re-sincronizar silencios: ${err.message}`);
    } finally {
      setIsRelockingLocal(false);
    }
  };

  /**
   * Crea automáticamente una pista "Master" mezclando todos los tracks musicales cargados
   * en el proyecto actual (100% tiempo y tono original) y la agrega a la carpeta como ★ Master.
   */
  const handleCreateMasterFromStems = async () => {
    if (!selectedSongId || stems.length === 0 || isCreatingMaster) return;
    setIsCreatingMaster(true);
    setAiSuccessMessage(null);

    const targetSongId = selectedSongId;
    const activeSong = songs.find(s => s.id === targetSongId);
    const baseTitle = (activeSong?.title || 'Proyecto').trim();
    const masterTrackName = `${baseTitle} - Master`;

    try {
      const mixResult = await mixProjectStemsToMasterBlob(stems, (msg) => {
        if (mountedRef.current) setAiSuccessMessage(msg);
      });

      if (mountedRef.current) {
        setAiSuccessMessage(`Subiendo "${masterTrackName}" a la carpeta del proyecto...`);
      }

      const ts = Date.now();
      const safeFileName = `${ts}_${sanitizeFileName(baseTitle)}_Master.${mixResult.extension}`;
      const storagePath = `${FAKE_BAND_ID}/${targetSongId}/${safeFileName}`;

      const { error: uploadError } = await supabase.storage
        .from('audios')
        .upload(storagePath, mixResult.blob, {
          contentType: mixResult.mimeType,
          upsert: true
        });

      if (uploadError) {
        throw new Error(`Error subiendo archivo Master al Storage: ${uploadError.message}`);
      }

      const { data: publicUrlData } = supabase.storage.from('audios').getPublicUrl(storagePath);

      // Desmarcar cualquier otro stem que tuviera is_master = true para dejar este nuevo como el Master principal
      for (const s of stems) {
        if (s.metadata?.is_master === true) {
          const nextMeta = { ...(s.metadata || {}), is_master: false };
          await supabase.from('stems').update({ metadata: nextMeta }).eq('id', s.id);
        }
      }

      const { error: dbError } = await supabase.from('stems').insert({
        song_id: targetSongId,
        name: masterTrackName,
        file_url: publicUrlData.publicUrl,
        type: 'Audio',
        metadata: {
          duration_seconds: mixResult.durationSeconds,
          format: mixResult.mimeType,
          original_name: `${masterTrackName}.${mixResult.extension}`,
          is_master: true,
          is_generated_master: true,
          tracks_mixed: mixResult.tracksMixed
        }
      });

      if (dbError) {
        throw new Error(`Error registrando pista Master en la carpeta: ${dbError.message}`);
      }

      await fetchStems(targetSongId);
      setAiSuccessMessage(
        `¡Archivo "${masterTrackName}" creado de ${mixResult.tracksMixed} pistas y asignado como ★ Master de referencia!`
      );
      setTimeout(() => {
        if (mountedRef.current) setAiSuccessMessage(null);
      }, 6500);
    } catch (err: any) {
      console.error('Error creando Master desde stems:', err);
      alert(`No se pudo crear el archivo Master: ${err.message}`);
    } finally {
      if (mountedRef.current) {
        setIsCreatingMaster(false);
      }
    }
  };

  const deleteStem = async (stemId: string) => {
    if (!confirm('¿Estás seguro de que quieres eliminar esta pista?')) return;
    
    if (playingStemId === stemId) {
      audioRef.current?.pause();
      setPlayingStemId(null);
    }
    
    const { error } = await supabase.from('stems').delete().eq('id', stemId);
    if (!error && selectedSongId) {
      fetchStems(selectedSongId);
    } else if (error) {
      console.error("Error al borrar stem:", error);
      alert("Error al borrar el archivo");
    }
  };

  const convertToMp3 = async (blob: Blob, onProgress: (msg: string) => void): Promise<Blob> => {
    onProgress('Preparando conversor MP3...');
    const lamejs = await loadLameJs();

    onProgress('Decodificando WAV...');
    const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);

    onProgress('Codificando a MP3 Alta Calidad...');
    const channels = audioBuffer.numberOfChannels;
    const sampleRateMp3 = audioBuffer.sampleRate;
    const encoder = new lamejs.Mp3Encoder(channels, sampleRateMp3, 320);
    
    const left = audioBuffer.getChannelData(0);
    const right = channels > 1 ? audioBuffer.getChannelData(1) : left;

    const sampleBlockSize = 1152;
    const mp3Data = [];

    const floatTo16BitPCM = (input: Float32Array, output: Int16Array, offset: number, length: number) => {
        for (let i = 0; i < length; i++) {
            const s = Math.max(-1, Math.min(1, input[offset + i]));
            output[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }
    };

    let sampleOffset = 0;
    while (sampleOffset < left.length) {
        const length = Math.min(sampleBlockSize, left.length - sampleOffset);
        const leftChunk16 = new Int16Array(length);
        const rightChunk16 = new Int16Array(length);
        
        floatTo16BitPCM(left, leftChunk16, sampleOffset, length);
        floatTo16BitPCM(right, rightChunk16, sampleOffset, length);
        
        const mp3buf = encoder.encodeBuffer(leftChunk16, rightChunk16);
        if (mp3buf.length > 0) mp3Data.push(new Int8Array(mp3buf));
        sampleOffset += sampleBlockSize;
    }
    const mp3buf = encoder.flush();
    if (mp3buf.length > 0) mp3Data.push(new Int8Array(mp3buf));
    
    return new Blob(mp3Data, { type: 'audio/mpeg' });
  };

  const handleSplitMP3 = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsSplitting(true);
    setSplitMessage("Preparando destino para los Stems...");
    
    try {
      // Si ya hay un proyecto abierto, depositar dentro del proyecto actual; si no, crear uno nuevo
      let targetSongId = selectedSongId;
      if (!targetSongId) {
        const newSongName = file.name.split('.').slice(0, -1).join('.') || file.name;
        const { data: newSongData, error: songError } = await supabase
          .from('songs')
          .insert({ band_id: FAKE_BAND_ID, title: newSongName })
          .select('id')
          .single();
          
        if (songError) throw new Error("No se pudo crear la canción: " + songError.message);
        targetSongId = newSongData.id;
        setSelectedSongId(targetSongId);
        await fetchSongs();
      }

      setSplitMessage("Subiendo archivo original...");
      
      const storagePath = `${FAKE_BAND_ID}/temp/${Date.now()}_${sanitizeFileName(file.name)}`;
      const { error: uploadError } = await supabase.storage.from('audios').upload(storagePath, file);
      if (uploadError) throw new Error("Error subiendo audio: " + uploadError.message);

      const { data: publicUrlData } = supabase.storage.from('audios').getPublicUrl(storagePath);
      const audioUrl = publicUrlData.publicUrl;

      setSplitMessage("Iniciando IA en la nube...");

      const res = await fetch('/api/ai/split', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioUrl })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al iniciar IA');

      const { predictionId } = data;
      setSplitMessage("Separando pistas (Esto puede tomar 1-3 minutos)...");

      let pollCount = 1;
      const poll = async () => {
        try {
          const statusRes = await fetch('/api/ai/split-status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ predictionId })
          });
          const statusData = await statusRes.json();
          if (!statusRes.ok) throw new Error(statusData.error || 'Error en polling');

          if (statusData.done) {
            setSplitMessage("¡Separación completada! Descargando stems y guardando...");
            
            const outputUrls = Array.isArray(statusData.output) ? statusData.output : [statusData.output];
            
            for (let i = 0; i < outputUrls.length; i++) {
              const url = outputUrls[i];
              if (typeof url !== 'string' || !url.startsWith('http')) continue;
              
              let stemName = `Stem ${i}`;
              let isMasterFlag = false;
              
              if (url.includes('bass')) stemName = 'Bass';
              else if (url.includes('drums')) stemName = 'Drums';
              else if (url.includes('other')) stemName = 'Other';
              else if (url.includes('vocals')) stemName = 'Vocals';
              else if (url.includes('instrum') && !url.includes('instrum2')) {
                 stemName = 'Mezcla Master';
                 isMasterFlag = true;
              }
              else continue;
              
              const fetchRes = await fetch(url);
              if (!fetchRes.ok) throw new Error(`Replicate devolvió error ${fetchRes.status} para ${stemName}`);
              let blob = await fetchRes.blob();
              
              let fileExt = 'wav';
              let mimeType = 'audio/wav';

              if (splitFormat === 'mp3') {
                 blob = await convertToMp3(blob, (msg) => setSplitMessage(`[${stemName}] ${msg}`));
                 fileExt = 'mp3';
                 mimeType = 'audio/mpeg';
                 setSplitMessage(`Subiendo ${stemName} (MP3) a la nube...`);
              }
              
              const finalPath = `${FAKE_BAND_ID}/${targetSongId}/${Date.now()}_${stemName}.${fileExt}`;
              const { error: stemUploadError } = await supabase.storage.from('audios').upload(finalPath, blob, { contentType: mimeType });
              
              if (stemUploadError) throw new Error(`Error guardando ${stemName} en Storage: ` + stemUploadError.message);
              
              const { data: finalUrl } = supabase.storage.from('audios').getPublicUrl(finalPath);
              
              await supabase.from('stems').insert({
                song_id: targetSongId,
                name: stemName,
                file_url: finalUrl.publicUrl,
                type: 'Audio',
                metadata: { original_name: `${stemName}.${fileExt}`, format: mimeType, is_master: isMasterFlag }
              });
            }

            setSplitMessage("¡Todo listo!");
            setTimeout(() => setSplitMessage(null), 5000);
            if (targetSongId) fetchStems(targetSongId);

            await supabase.storage.from('audios').remove([storagePath]);
            setIsSplitting(false);
          } else {
            setSplitMessage(`Procesando... intento ${pollCount}`);
            pollCount++;
            setTimeout(poll, 5000);
          }
        } catch (error: any) {
          console.error("Error en poll:", error);
          alert("Error: " + error.message);
          setSplitMessage("Error al procesar las pistas.");
          setIsSplitting(false);
        }
      };
      
      setTimeout(poll, 5000);
      
    } catch (error: any) {
      console.error("Error en split:", error);
      alert("Error crítico: " + error.message);
      setIsSplitting(false);
      setSplitMessage(null);
    } finally {
      if (e.target) e.target.value = '';
    }
  };

  const formatMmSs = (sec: number) => {
    if (!sec || !Number.isFinite(sec)) return '00:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const activeSongObj = songs.find(s => s.id === selectedSongId);
  const { trueMasterStem: currentMasterStem } = findMasterAndDrumStems(stems);

  return (
    <div className="h-full flex flex-col bg-[#f8f9fa] overflow-hidden text-zinc-900 select-none relative">
      {/* Hidden Audio Player for Previews */}
      <audio
        ref={audioRef}
        onTimeUpdate={() => {
          if (audioRef.current) {
            setPlayProgress({
              current: audioRef.current.currentTime,
              duration: audioRef.current.duration || playProgress.duration || 0,
            });
          }
        }}
        onLoadedMetadata={() => {
          if (audioRef.current) {
            setPlayProgress({
              current: audioRef.current.currentTime,
              duration: audioRef.current.duration || 0,
            });
          }
        }}
        onEnded={() => setPlayingStemId(null)}
        onError={() => {
          console.error("Audio playback error");
          setPlayingStemId(null);
        }}
      />

      {/* Header - TANDU /STAGE Studio Header */}
      <div className="flex items-center justify-between px-6 py-3.5 bg-white border-b border-zinc-200 shadow-xs shrink-0 z-20">
        <div className="flex items-center gap-3.5">
          <div className="w-9 h-9 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center shadow-xs">
            <Disc3 className="text-[#e11d48]" size={18} strokeWidth={2.5} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xs font-black text-zinc-950 tracking-[0.18em] uppercase">1. Stem Studio &bull; Master Grid</h1>
              <span className="text-[9px] font-mono font-bold px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-800 border border-zinc-200">
                STAGE RACK
              </span>
            </div>
            <p className="text-[11px] text-zinc-500 mt-0.5 font-medium">Carga de Stems Separados + Pista Master para Tempo y Compás IA</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {activeSongObj && (
            <button
              onClick={() => navigate('/editor')}
              className="px-4 py-2 rounded-xl ruby-pill-accent text-white text-[11px] font-black uppercase tracking-wider flex items-center gap-2 shadow-xs hover:brightness-105 active:scale-98 transition-all cursor-pointer"
              title="Continuar al Paso 2: Configurar Acordes, Voz Guía y Exportar Mezcla En Vivo"
            >
              <span>Paso 2: Abrir en Studio Prompter</span>
              <ArrowRight size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Main Workspace */}
      <div className="flex flex-1 overflow-hidden relative z-10">
        {/* Sidebar - Project/Song Browser */}
        <div className="w-84 xl:w-90 flex flex-col bg-white border-r border-zinc-200 shrink-0 z-10 shadow-xs select-none">
          {/* Studio Header */}
          <div className="px-4 py-3.5 border-b border-zinc-200 bg-white flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-[#e11d48] shadow-2xs">
                <Music size={14} strokeWidth={2.5} />
              </div>
              <div className="flex items-center gap-1.5">
                <h2 className="text-[11px] font-black text-zinc-950 uppercase tracking-[0.16em]">Proyectos</h2>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-700 border border-zinc-200 tabular-nums">
                  {songs.length}
                </span>
              </div>
            </div>

            {/* + Nuevo button with offer-card__btn pill aesthetic */}
            <button
              onClick={handleCreateNewProject}
              className="group pl-2.5 pr-3 py-1 flex items-center gap-1.5 rounded-full bg-zinc-950 hover:bg-[#e11d48] text-white border border-transparent text-[10px] font-bold uppercase tracking-wider transition-all duration-200 cursor-pointer shadow-xs active:scale-95"
              title="Crear Nueva Canción / Proyecto"
            >
              <span className="w-4 h-4 rounded-full bg-white/20 flex items-center justify-center text-white transition-transform group-hover:rotate-90 duration-200">
                <Plus size={10} strokeWidth={3} />
              </span>
              <span>Nuevo</span>
            </button>
          </div>

          {/* Search Filter Bar */}
          <div className="px-3.5 py-2.5 border-b border-zinc-100 bg-zinc-50/50">
            <div className="relative flex items-center">
              <Search size={12} className="absolute left-2.5 text-zinc-400 pointer-events-none" />
              <input
                type="text"
                value={projectSearch}
                onChange={(e) => setProjectSearch(e.target.value)}
                placeholder="Buscar canciones o pistas..."
                className="w-full pl-7 pr-7 py-1.5 text-xs rounded-xl bg-white border border-zinc-200 focus:border-[#e11d48] focus:ring-1 focus:ring-[#e11d48]/20 outline-none text-zinc-900 placeholder:text-zinc-400 font-medium transition-all shadow-2xs"
              />
              {projectSearch && (
                <button
                  type="button"
                  onClick={() => setProjectSearch('')}
                  className="absolute right-2.5 text-zinc-400 hover:text-black text-xs font-bold p-0.5"
                  title="Limpiar búsqueda"
                >
                  ✕
                </button>
              )}
            </div>
          </div>

          {/* Projects List with offer-card option styling */}
          <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-2">
            {loadingSongs ? (
              <div className="flex items-center gap-2.5 text-zinc-500 p-6 justify-center">
                <Loader2 size={16} className="animate-spin text-[#e11d48]" />
                <span className="text-xs font-semibold">Cargando catálogo...</span>
              </div>
            ) : songs.length === 0 ? (
              <div className="text-zinc-500 text-xs p-8 text-center rounded-2xl border border-dashed border-zinc-200 bg-zinc-50/50 flex flex-col items-center gap-3">
                <FolderPlus size={28} className="text-zinc-400" />
                <p className="font-medium">No hay proyectos aún. Crea uno nuevo o sube tus stems.</p>
                <button
                  onClick={handleCreateNewProject}
                  className="mt-1 px-4 py-1.5 rounded-full bg-zinc-900 text-white text-[11px] font-bold hover:bg-[#e11d48] transition-all cursor-pointer shadow-xs active:scale-95"
                >
                  + Crear Primer Proyecto
                </button>
              </div>
            ) : (
              (() => {
                const filtered = songs.filter(s =>
                  !projectSearch.trim() || s.title?.toLowerCase().includes(projectSearch.toLowerCase())
                );

                if (filtered.length === 0) {
                  return (
                    <div className="text-zinc-500 text-xs p-6 text-center rounded-2xl border border-dashed border-zinc-200 bg-zinc-50">
                      No se encontraron proyectos con "{projectSearch}".
                    </div>
                  );
                }

                return filtered.map((song, sIdx) => {
                  const pd = song.prompter_data || {};
                  const hasGrid = Boolean(pd.bpm || (pd.beatTimes && pd.beatTimes.length > 0));
                  const hasChords = Boolean(pd.chords && pd.chords.length > 0);
                  const hasLyrics = Boolean(pd.lyrics && pd.lyrics.length > 0);
                  const hasLiveMix = Boolean((song.foh_mix_url && song.cue_mix_url) || pd.live_mix_url);
                  const isSelected = selectedSongId === song.id;

                  return (
                    <div
                      key={song.id}
                      onClick={() => setSelectedSongId(song.id)}
                      className={`group relative w-full text-left p-3.5 rounded-[20px] text-xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] cursor-pointer border overflow-hidden active:scale-[0.985] ${
                        isSelected
                          ? 'bg-gradient-to-r from-rose-50/90 via-rose-50/40 to-white border-2 border-[#e11d48] text-zinc-950 font-bold shadow-[0_8px_24px_rgba(225,29,72,0.12)]'
                          : 'bg-white hover:bg-zinc-50/90 border-zinc-200/90 hover:border-zinc-300 text-zinc-800 font-semibold shadow-xs hover:shadow-sm'
                      }`}
                    >
                      {/* Left Accent Bar for Selected Item */}
                      {isSelected && (
                        <div className="absolute left-0 top-3 bottom-3 w-1.25 bg-[#e11d48] rounded-r-full shadow-[0_0_10px_#e11d48]" />
                      )}

                      {/* Top Row: Track Number Squircle, Title, Pipeline Progress & Actions */}
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span
                            className={`w-7 h-7 rounded-xl flex items-center justify-center text-[10px] font-mono font-black shrink-0 transition-all duration-200 ${
                              isSelected
                                ? 'bg-[#e11d48] text-white shadow-xs scale-105'
                                : 'bg-zinc-100 text-zinc-700 border border-zinc-200/80 group-hover:bg-zinc-200/80 group-hover:text-black'
                            }`}
                          >
                            {String(sIdx + 1).padStart(2, '0')}
                          </span>
                          <div className="truncate font-bold text-[13px] text-zinc-950 tracking-tight group-hover:text-black">
                            {song.title}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {/* Micro Readiness Tracker (offer-card__progress micro) */}
                          <div
                            className="hidden sm:flex items-center gap-1 bg-zinc-100/90 px-1.5 py-1 rounded-full border border-zinc-200/60"
                            title="Pipeline: Stems > Grilla > Acordes > Letras/Mix"
                          >
                            <div className="w-1.5 h-1.5 rounded-full bg-rose-500" title="Stems multitrack" />
                            <div
                              className={`w-1.5 h-1.5 rounded-full transition-colors ${
                                hasGrid ? 'bg-purple-500 shadow-[0_0_6px_#a855f7]' : 'bg-zinc-300'
                              }`}
                              title={hasGrid ? 'Grilla & BPM' : 'Sin Grilla'}
                            />
                            <div
                              className={`w-1.5 h-1.5 rounded-full transition-colors ${
                                hasChords ? 'bg-sky-500 shadow-[0_0_6px_#0ea5e9]' : 'bg-zinc-300'
                              }`}
                              title={hasChords ? 'Acordes Detectados' : 'Sin Acordes'}
                            />
                            <div
                              className={`w-1.5 h-1.5 rounded-full transition-colors ${
                                hasLyrics || hasLiveMix ? 'bg-emerald-500 shadow-[0_0_6px_#10b981]' : 'bg-zinc-300'
                              }`}
                              title={hasLyrics || hasLiveMix ? 'Show / Mix Listo' : 'Pendiente'}
                            />
                          </div>

                          {/* Quick Actions (fade in on hover) */}
                          <div className="flex items-center opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                            <button
                              type="button"
                              onClick={(e) => handleRenameProject(song, e)}
                              className="p-1 rounded-lg hover:bg-zinc-200 text-zinc-500 hover:text-black transition-all cursor-pointer"
                              title="Renombrar proyecto"
                            >
                              <Edit3 size={11} />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => handleDeleteProject(song, e)}
                              className="p-1 rounded-lg hover:bg-rose-100 text-zinc-400 hover:text-rose-600 transition-all cursor-pointer"
                              title="Eliminar proyecto"
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>

                          {/* Sleek Circular Arrow (offer-card__option-arrow) */}
                          <div
                            className={`w-6 h-6 rounded-full flex items-center justify-center transition-all duration-200 shrink-0 ${
                              isSelected
                                ? 'bg-[#e11d48] text-white shadow-xs'
                                : 'bg-zinc-100 text-zinc-400 group-hover:bg-zinc-200 group-hover:text-zinc-800 group-hover:translate-x-0.5'
                            }`}
                          >
                            <ChevronRight size={12} strokeWidth={2.5} />
                          </div>
                        </div>
                      </div>

                      {/* Badges Row */}
                      <div className="flex flex-wrap items-center gap-1 pl-9">
                        {pd.bpm && (
                          <span className="text-[9px] font-mono font-bold px-2 py-0.5 rounded-full bg-white text-zinc-800 border border-zinc-200 tabular-nums shadow-2xs">
                            {Math.round(Number(pd.bpm))} BPM
                          </span>
                        )}
                        <span
                          className={`text-[8px] font-black uppercase px-2 py-0.5 rounded-full border shadow-2xs transition-all ${
                            hasGrid
                              ? 'bg-purple-50 text-purple-800 border-purple-200'
                              : 'bg-zinc-50 text-zinc-400 border-zinc-200/80'
                          }`}
                        >
                          Grilla
                        </span>
                        <span
                          className={`text-[8px] font-black uppercase px-2 py-0.5 rounded-full border shadow-2xs transition-all ${
                            hasChords
                              ? 'bg-sky-50 text-sky-800 border-sky-200'
                              : 'bg-zinc-50 text-zinc-400 border-zinc-200/80'
                          }`}
                        >
                          Acordes
                        </span>
                        <span
                          className={`text-[8px] font-black uppercase px-2 py-0.5 rounded-full border shadow-2xs transition-all ${
                            hasLyrics
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-zinc-50 text-zinc-400 border-zinc-200/80'
                          }`}
                        >
                          Lyrics
                        </span>
                        {hasLiveMix && (
                          <span className="text-[8px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-300 shadow-2xs flex items-center gap-1 font-bold">
                            Mix Listo
                          </span>
                        )}
                      </div>
                    </div>
                  );
                });
              })()
            )}
          </div>

          {/* Sidebar Bottom Footer Indicator */}
          <div className="p-3 border-t border-zinc-200 bg-zinc-50/70 flex items-center justify-between text-[11px] text-zinc-500 font-medium">
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block animate-pulse" />
              Nube Sincronizada
            </span>
            <span className="text-[10px] font-mono font-semibold text-zinc-400">TANDU STAGE</span>
          </div>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col overflow-y-auto bg-[#f8f9fa] custom-scrollbar relative">
          {!selectedSongId ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 sm:p-10 overflow-y-auto my-auto">
              {/* DAW Launchpad Card inspired by user snippet */}
              <div className="offer-card animate-in fade-in zoom-in-95 duration-300">
                {/* Progress Tracker Bar */}
                <div className="offer-card__progress">
                  <div className="offer-card__progress-step offer-card__progress-step--active" title="Paso 1: Stems Multitrack" />
                  <div className="offer-card__progress-step" title="Paso 2: Detección BPM & Grilla" />
                  <div className="offer-card__progress-step" title="Paso 3: Extracción Acordes IA" />
                  <div className="offer-card__progress-step" title="Paso 4: Letras Sincronizadas" />
                  <div className="offer-card__progress-step" title="Paso 5: Mezcla FOH & In-Ear" />
                  <div className="offer-card__progress-step" title="Paso 6: Show en Vivo" />
                </div>

                {/* Header with 3D Folder Graphic */}
                <div className="offer-card__header">
                  <div className="offer-card__icon-container">
                    <svg className="folder-svg" viewBox="0 0 100 100" fill="none">
                      <path d="M15 35 C15 30 20 25 25 25 L40 25 C45 25 48 28 50 32 L53 36 C55 39 58 40 62 40 L75 40 C80 40 85 45 85 50 L85 80 C85 88 78 92 75 92 L25 92 C18 92 15 88 15 80 Z" fill="#20222a" />
                      <g transform="translate(0, -2)">
                        <path d="M30 25 L65 25 C68 25 70 27 70 30 L70 50 C70 53 68 55 65 55 L30 55 C27 55 25 53 25 50 L25 30 C25 27 27 25 30 25 Z" fill="#9da1b4" transform="rotate(-12 50 50)" />
                        <path d="M35 30 L70 30 C73 30 75 32 75 35 L75 55 C75 58 73 60 70 60 L35 60 C32 60 30 58 30 55 L30 35 C30 32 32 30 35 30 Z" fill="#ffffff" transform="rotate(-4 50 50)" />
                        <text x={37} y={44} fontFamily="'Geist', 'Inter', sans-serif" fontSize={5.5} fill="#09090b" fontWeight={700} letterSpacing="0.05em" transform="rotate(-4 50 50)">
                          STEMS LIVE
                        </text>
                      </g>
                      <path d="M10 48 C10 43 15 40 22 40 L78 40 C85 40 90 43 90 48 L88 80 C87 88 80 94 75 94 L25 94 C20 94 13 88 12 80 Z" fill="url(#folderFrontDaw)" />
                      <path d="M10 48 C10 43 15 40 22 40 L78 40 C85 40 90 43 90 48 L89 54 L11 54 Z" fill="rgba(255,255,255,0.08)" />
                      <defs>
                        <linearGradient id="folderFrontDaw" x1={0} y1={0} x2={0} y2={1}>
                          <stop offset="0%" stopColor="#373946" />
                          <stop offset="100%" stopColor="#1a1c24" />
                        </linearGradient>
                      </defs>
                    </svg>
                  </div>
                  <div className="offer-card__title">Estudio de Producción & Stems</div>
                  <div className="offer-card__subtitle">
                    Selecciona un proyecto de la lista lateral o elige cómo deseas inicializar tu sesión de show en vivo:
                  </div>
                </div>

                {/* Interactive Options */}
                <div className="offer-card__options">
                  <label
                    className="offer-card__option"
                    onClick={() => handleCreateNewProject()}
                  >
                    <div className="offer-card__option-content">
                      <div className="offer-card__option-icon-wrapper">
                        <FolderPlus size={18} />
                      </div>
                      <div className="offer-card__option-text">
                        <span className="offer-card__option-title">Crear Nuevo Proyecto</span>
                        <span className="offer-card__option-desc">Inicializa una sesión limpia en la nube</span>
                      </div>
                      <div className="offer-card__option-arrow">
                        <ChevronRight size={14} />
                      </div>
                    </div>
                  </label>

                  <label
                    className="offer-card__option"
                    onClick={() => {
                      if (songs.length > 0) {
                        setSelectedSongId(songs[0].id);
                      } else {
                        handleCreateNewProject();
                      }
                    }}
                  >
                    <div className="offer-card__option-content">
                      <div className="offer-card__option-icon-wrapper" style={{ background: '#1c1b36', color: '#8b5cf6' }}>
                        <Layers size={18} />
                      </div>
                      <div className="offer-card__option-text">
                        <span className="offer-card__option-title">Cargar Stems Separados</span>
                        <span className="offer-card__option-desc">Batería, Bajo, Guitarras, Voces, Metrónomo</span>
                      </div>
                      <div className="offer-card__option-arrow">
                        <ChevronRight size={14} />
                      </div>
                    </div>
                  </label>

                  <label
                    className="offer-card__option"
                    onClick={() => {
                      if (songs.length > 0) {
                        setSelectedSongId(songs[0].id);
                        setShowSplitterComplement(true);
                      } else {
                        handleCreateNewProject();
                      }
                    }}
                  >
                    <div className="offer-card__option-content">
                      <div className="offer-card__option-icon-wrapper" style={{ background: '#2e1f0e', color: '#f59e0b' }}>
                        <Sparkles size={18} />
                      </div>
                      <div className="offer-card__option-text">
                        <span className="offer-card__option-title">Separador Inteligente IA</span>
                        <span className="offer-card__option-desc">Sube 1 archivo MP3/WAV y extrae los stems</span>
                      </div>
                      <div className="offer-card__option-arrow">
                        <ChevronRight size={14} />
                      </div>
                    </div>
                  </label>
                </div>

                {/* Footer Buttons */}
                <div className="offer-card__footer">
                  <button
                    type="button"
                    onClick={() => navigate('/hub')}
                    className="offer-card__btn offer-card__btn--back"
                  >
                    <span className="offer-card__btn-icon">
                      <ArrowRight size={13} className="rotate-180" />
                    </span>
                    Hub Principal
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/editor')}
                    className="offer-card__btn offer-card__btn--skip"
                  >
                    Prompter
                    <span className="offer-card__btn-icon">
                      <ArrowRight size={13} />
                    </span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="w-full max-w-[1750px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
              {/* Top Controls Toolbar */}
              <div className="flex flex-col xl:flex-row gap-5 shrink-0">
                {/* 1. CARGA PRINCIPAL DE STEMS SEPARADOS + COMPLEMENTO IA SPLITTER */}
                <div className="bg-white border border-zinc-200 rounded-2xl p-5 md:p-6 flex flex-col justify-between gap-4 shadow-xs flex-1 min-w-0">
                  <div className="flex items-center justify-between pb-3 border-b border-zinc-200 gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-center shrink-0">
                        <FolderPlus size={14} className="text-[#e11d48]" />
                      </div>
                      <h3 className="text-xs font-black text-zinc-950 uppercase tracking-wider whitespace-nowrap">
                        Paso 1: Cargar Stems Separados + Pista Master
                      </h3>
                    </div>
                    <span className="text-[10px] font-black uppercase tracking-wider px-3 py-1 rounded-full bg-rose-50 text-rose-800 border border-rose-200 shrink-0 whitespace-nowrap">
                      Flujo Principal
                    </span>
                  </div>

                  <div className="flex flex-col gap-3.5">
                    <StemUploader
                      songId={selectedSongId}
                      bandId={FAKE_BAND_ID}
                      onUploadComplete={handleUploadComplete}
                      compact={true}
                    />

                    {/* Complemento: Separador IA desde 1 archivo */}
                    <div className="border-t border-zinc-200 pt-3 flex flex-col gap-2.5">
                      <div className="flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => setShowSplitterComplement(v => !v)}
                          className="text-[11px] font-bold text-zinc-600 hover:text-black flex items-center gap-2 transition-colors cursor-pointer"
                        >
                          <Sparkles size={13} className="text-amber-500 shrink-0" />
                          <span>Complemento: ¿No tienes los stems separados? Extraer desde 1 canción con IA</span>
                          <span className="text-[10px] text-zinc-400 ml-1">{showSplitterComplement ? '▲' : '▼'}</span>
                        </button>
                        {isSplitting && (
                          <span className="text-[10.5px] text-amber-600 font-bold animate-pulse">{splitMessage}</span>
                        )}
                      </div>

                      {(showSplitterComplement || isSplitting) && (
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 bg-zinc-50 p-3.5 rounded-xl border border-zinc-200">
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[10.5px] font-black text-zinc-600 uppercase tracking-wider">Salida:</span>
                            <select
                              value={splitFormat}
                              onChange={(e) => setSplitFormat(e.target.value as 'mp3' | 'wav')}
                              disabled={isSplitting}
                              className="bg-white text-xs text-zinc-900 font-bold border border-zinc-300 rounded-lg px-3 py-1.5 outline-none cursor-pointer shadow-xs"
                            >
                              <option value="mp3">MP3 320k (Ligero)</option>
                              <option value="wav">WAV (Sin pérdida)</option>
                            </select>
                          </div>
                          <div className="relative flex-1 h-[38px] group bg-amber-50 hover:bg-amber-100 border border-amber-300 rounded-xl flex items-center justify-center px-4 cursor-pointer transition-all overflow-hidden shadow-xs">
                            <input type="file" accept="audio/mpeg, audio/wav, audio/mp3" onChange={handleSplitMP3} disabled={isSplitting} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed z-10" />
                            <div className="flex items-center gap-2 pointer-events-none z-0">
                              {isSplitting ? <RefreshCw size={14} className="animate-spin text-amber-600 shrink-0" /> : <Sparkles size={14} className="text-amber-600 shrink-0" />}
                              <span className="text-xs font-black text-amber-900 truncate">
                                {isSplitting ? splitMessage : "Subir 1 Archivo Completo para Separar en Stems"}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* 2. GRILLA GLOBAL Y TEMPO (DESDE EL ARCHIVO MASTER) */}
                <div className="bg-white border border-zinc-200 rounded-2xl p-5 md:p-6 flex flex-col justify-between gap-4 shadow-xs flex-1 min-w-0">
                  <div className="flex flex-wrap items-center justify-between pb-3 border-b border-zinc-200 gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-2.5 h-2.5 rounded-full bg-purple-500 animate-pulse shadow-xs shrink-0" />
                      <h3 className="text-xs font-black text-zinc-950 uppercase tracking-wider whitespace-nowrap">
                        Paso 2: Grilla Global, Compás y Tempo
                      </h3>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      {currentMasterStem ? (
                        <>
                          <span className="flex items-center gap-1.5 text-[10px] font-bold px-3 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-300 shadow-xs whitespace-nowrap">
                            <Star size={11} className="fill-amber-500 text-amber-500 shrink-0" />
                            <span>Fuente IA: <strong className="font-black text-amber-950">{currentMasterStem.name}</strong></span>
                          </span>
                          <button
                            type="button"
                            onClick={handleCreateMasterFromStems}
                            disabled={isCreatingMaster || isGeneratingAI || stems.length === 0}
                            className="flex items-center gap-1.5 text-[10px] font-bold px-2.5 py-1 rounded-full bg-zinc-100 hover:bg-amber-50 text-zinc-700 hover:text-amber-900 border border-zinc-300 hover:border-amber-300 transition-all cursor-pointer shadow-xs whitespace-nowrap disabled:opacity-40"
                            title="Volver a mezclar todos los tracks cargados para crear un nuevo archivo Master"
                          >
                            {isCreatingMaster ? <RefreshCw size={11} className="animate-spin text-amber-600 shrink-0" /> : <Layers size={11} className="text-amber-600 shrink-0" />}
                            <span>{isCreatingMaster ? "Creando Master..." : "Re-Crear Master"}</span>
                          </button>
                        </>
                      ) : stems.length > 0 ? (
                        <button
                          type="button"
                          onClick={handleCreateMasterFromStems}
                          disabled={isCreatingMaster || isGeneratingAI}
                          className="flex items-center gap-1.5 text-[10.5px] font-black px-3.5 py-1.5 rounded-full bg-amber-500 hover:bg-amber-600 text-white border border-amber-600 transition-all cursor-pointer shadow-xs whitespace-nowrap disabled:opacity-50"
                          title="Este proyecto no tiene pista Master. Haz clic para mezclar todos los tracks cargados y agregar automáticamente el archivo Master a la carpeta."
                        >
                          {isCreatingMaster ? <RefreshCw size={12} className="animate-spin shrink-0" /> : <Layers size={12} className="shrink-0" />}
                          <span>{isCreatingMaster ? "Mezclando Stems..." : "★ Crear Archivo Master (Mezclar Tracks)"}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div className="flex flex-col gap-1 min-w-0">
                      <label className="text-[10px] font-black text-zinc-600 uppercase tracking-wider">Compás</label>
                      <select value={timeSignature} onChange={(e) => setTimeSignature(e.target.value)} className="h-[38px] bg-white border border-zinc-300 rounded-xl text-xs text-zinc-950 font-bold px-3 focus:border-black focus:outline-none shadow-xs cursor-pointer">
                        <option value="4/4">4/4</option>
                        <option value="3/4">3/4</option>
                        <option value="6/8">6/8</option>
                      </select>
                    </div>
                    <div className="flex flex-col gap-1 min-w-0">
                      <label className="text-[10px] font-black text-zinc-600 uppercase tracking-wider">Tempo (BPM)</label>
                      <input
                        type="number"
                        value={manualBpm}
                        onChange={(e) => setManualBpm(e.target.value)}
                        placeholder="Auto IA"
                        className="h-[38px] bg-white border border-zinc-300 rounded-xl text-xs text-zinc-950 font-mono font-bold px-3 focus:border-black focus:outline-none placeholder:text-zinc-400 shadow-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1 min-w-0">
                      <label className="text-[10px] font-black text-zinc-600 uppercase tracking-wider">Tonalidad (Key)</label>
                      <input
                        type="text"
                        value={manualKey}
                        onChange={(e) => setManualKey(e.target.value)}
                        placeholder="Ej. Do Mayor / Am"
                        className="h-[38px] bg-white border border-zinc-300 rounded-xl text-xs text-zinc-950 font-bold px-3 focus:border-black focus:outline-none placeholder:text-zinc-400 shadow-xs"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={handleSaveGridMeta}
                      disabled={isSavingMeta}
                      className="h-[38px] px-4 bg-zinc-100 hover:bg-zinc-200 border border-zinc-300 text-zinc-800 text-xs font-bold rounded-full flex items-center justify-center gap-1.5 transition-all shrink-0 cursor-pointer shadow-xs whitespace-nowrap"
                      title="Guardar Compás, BPM manual y Tonalidad"
                    >
                      <Save size={14} />
                      <span>Guardar</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleRelockSilencesLocal}
                      disabled={isRelockingLocal || isGeneratingAI || stems.length === 0}
                      className="h-[38px] px-4 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-black rounded-full flex items-center justify-center gap-1.5 disabled:opacity-40 transition-all shrink-0 cursor-pointer shadow-xs whitespace-nowrap"
                      title="Recalcula en 2s los silencios largos y re-sincroniza el tempo/compás tomando el archivo Master (sin esperar a la nube)"
                    >
                      {isRelockingLocal ? <RefreshCw className="animate-spin shrink-0 text-amber-700" size={13} /> : <Zap className="shrink-0 text-amber-600" size={13} />}
                      <span>{isRelockingLocal ? "Re-Calculando..." : "Re-Sincronizar Silencios"}</span>
                    </button>
                    <button
                      onClick={handleGenerateChordsAI}
                      disabled={isGeneratingAI || isRelockingLocal || stems.length === 0}
                      className="flex-1 h-[38px] px-5 ruby-pill-accent text-white text-xs font-black uppercase tracking-wider rounded-full flex items-center justify-center gap-2 disabled:opacity-40 transition-all cursor-pointer shadow-xs hover:brightness-105 active:scale-98 whitespace-nowrap min-w-[210px]"
                    >
                      {isGeneratingAI ? <RefreshCw className="animate-spin shrink-0" size={14} /> : <Sparkles className="shrink-0" size={14} />}
                      <span className="truncate">
                        {isGeneratingAI ? "Analizando Master..." : "Capturar Tempo y Crear Grilla (IA)"}
                      </span>
                    </button>
                  </div>
                  {aiSuccessMessage && (
                    <div className="text-[10.5px] text-emerald-800 bg-emerald-50 px-3.5 py-2 rounded-xl border border-emerald-300 font-semibold truncate shadow-xs">
                      {aiSuccessMessage}
                    </div>
                  )}
                </div>
              </div>

              {/* Tracks / Stems Section (DAW Hardware Rack Style) */}
              <div className="bg-white border border-zinc-200 flex flex-col rounded-2xl overflow-hidden shadow-xs shrink-0">
                {/* Tracks Header */}
                <div className="flex items-center px-6 py-3.5 bg-zinc-50 border-b border-zinc-200">
                  <div className="w-[360px] flex items-center justify-between pr-3 shrink-0">
                    <span className="text-[10.5px] font-black text-zinc-600 uppercase tracking-[0.14em]">
                      Pista / Stem ({stems.length})
                    </span>
                    {stems.length > 0 && (
                      <button
                        type="button"
                        onClick={handleCreateMasterFromStems}
                        disabled={isCreatingMaster || isGeneratingAI}
                        className="h-7 px-3 rounded-full bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer shadow-xs whitespace-nowrap disabled:opacity-40"
                        title="Mezcla todos los tracks cargados de este proyecto para crear un archivo Master de referencia y lo agrega automáticamente a esta carpeta"
                      >
                        {isCreatingMaster ? <RefreshCw size={11} className="animate-spin text-amber-700 shrink-0" /> : <Layers size={11} className="text-amber-600 shrink-0" />}
                        <span>{isCreatingMaster ? "Mezclando..." : "+ Crear Master"}</span>
                      </button>
                    )}
                  </div>
                  <div className="flex-1 text-[10.5px] font-black text-zinc-600 uppercase tracking-[0.14em] pl-6">
                    Forma de Onda Real (Clic para adelantar/retroceder al reproducir)
                  </div>
                  <div className="w-[210px] text-[10.5px] font-black text-zinc-600 uppercase tracking-[0.14em] text-right pr-2 shrink-0">
                    Master IA / Controles
                  </div>
                </div>

                {loadingStems ? (
                  <div className="flex items-center justify-center py-16 text-zinc-500">
                    <Loader2 size={20} className="animate-spin mr-3 text-[#e11d48]" />
                    <span className="text-sm font-medium">Cargando stems...</span>
                  </div>
                ) : stems.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-16 bg-zinc-50">
                    <div className="w-13 h-13 rounded-2xl bg-white border border-zinc-200 flex items-center justify-center mb-3 shadow-xs">
                      <FileAudio size={22} className="text-zinc-400" />
                    </div>
                    <p className="text-sm text-zinc-900 font-bold">Esta canción aún no tiene Stems</p>
                    <p className="text-xs text-zinc-500 mt-1">Sube tus stems separados arriba (incluyendo el archivo Master) para comenzar.</p>
                  </div>
                ) : (
                  <div className="flex flex-col divide-y divide-zinc-100">
                    {stems.map((stem, stemIdx) => {
                      const isThisDecorrelating = decorrelatingStemId === stem.id;
                      const isDspBusy = watermarkJobStatus === 'pending' || watermarkJobStatus === 'processing' || isUploadingWatermark;
                      const isDspTrack = Boolean(stem.metadata?.dsp_watermark);
                      const isMasterTrack = Boolean(stem.metadata?.is_master) || (currentMasterStem?.id === stem.id && (stem.name || '').toLowerCase().includes('master'));
                      const isPlayingThis = playingStemId === stem.id;
                      const waveformBars = waveformsMap[stem.id];
                      const progressRatio = isPlayingThis && playProgress.duration > 0
                        ? Math.min(1, Math.max(0, playProgress.current / playProgress.duration))
                        : 0;

                      return (
                        <div
                          key={stem.id}
                          className={`flex min-h-[72px] transition-all duration-200 group ${
                            isMasterTrack
                              ? 'bg-amber-50/40 hover:bg-amber-50/70'
                              : isPlayingThis
                              ? 'bg-emerald-50/40'
                              : 'bg-white hover:bg-zinc-50/80'
                          }`}
                        >
                          {/* Track Info */}
                          <div className="w-[360px] px-6 py-3.5 flex flex-col justify-center border-r border-zinc-100 bg-white/70 shrink-0 min-w-0">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div
                                className={`w-6 h-6 shrink-0 rounded-lg flex items-center justify-center shadow-xs ${
                                  isMasterTrack
                                    ? 'bg-amber-100 text-amber-800 border border-amber-300'
                                    : isDspTrack
                                    ? 'bg-blue-100 text-blue-800 border border-blue-300'
                                    : 'bg-zinc-100 text-zinc-700 border border-zinc-200'
                                }`}
                              >
                                {isPlayingThis ? (
                                  <div className="flex items-end gap-[1.5px] h-3">
                                    <span className="w-[2px] bg-emerald-600 rounded-full animate-eq-1" />
                                    <span className="w-[2px] bg-emerald-600 rounded-full animate-eq-2" />
                                    <span className="w-[2px] bg-emerald-600 rounded-full animate-eq-3" />
                                  </div>
                                ) : isMasterTrack ? (
                                  <Star size={12} className="fill-amber-500 text-amber-500" />
                                ) : isDspTrack ? (
                                  <Shield size={12} />
                                ) : (
                                  <FileAudio size={12} />
                                )}
                              </div>
                              <span className="text-[13px] font-bold text-zinc-950 leading-snug truncate tracking-tight" title={stem.name}>
                                {stem.name}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 pl-8.5 mt-1.5">
                              {isMasterTrack ? (
                                <span className="text-[8.5px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-300 shadow-xs whitespace-nowrap">
                                  ★ MASTER (Fuente Tempo / Acordes IA)
                                </span>
                              ) : (
                                <span className="text-[9px] text-zinc-500 uppercase tracking-wider font-bold">{stem.type || 'Stem'}</span>
                              )}
                              {isDspTrack && (
                                <span className="text-[8.5px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200 shadow-xs whitespace-nowrap">
                                  DSP {stem.metadata?.dsp_preset ? String(stem.metadata.dsp_preset).toUpperCase() : 'CLEAN'}
                                </span>
                              )}
                              {Boolean(stem.metadata?.tail_trimmed) && (
                                <span className="text-[8.5px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 shadow-xs whitespace-nowrap">
                                  ✂ Recortada
                                </span>
                              )}
                              {isPlayingThis && (
                                <span className="text-[9px] font-mono text-emerald-700 font-bold ml-auto tabular-nums whitespace-nowrap">
                                  {formatMmSs(playProgress.current)} / {formatMmSs(playProgress.duration)}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Real / Interactive Waveform area */}
                          <div className="flex-1 flex items-center px-5 py-2.5 relative min-w-0">
                            <div
                              onClick={(e) => handleSeekAudio(stem, e)}
                              className={`absolute inset-y-2.5 left-5 right-5 bg-zinc-100 border rounded-xl flex items-center justify-center overflow-hidden transition-all ${
                                isPlayingThis ? 'border-emerald-500 cursor-pointer shadow-xs' : 'border-zinc-200'
                              }`}
                            >
                              {isPlayingThis && (
                                <div
                                  className="absolute inset-y-0 left-0 bg-emerald-500/15 border-r-2 border-emerald-500 pointer-events-none z-10 transition-all duration-100"
                                  style={{ width: `${progressRatio * 100}%` }}
                                />
                              )}
                              <div className={`w-full h-full flex items-center gap-[1.5px] px-3 transition-opacity duration-300 ${isPlayingThis ? 'opacity-95' : 'opacity-60 group-hover:opacity-80'}`}>
                                {Array.from({ length: 100 }).map((_, i) => {
                                  const barHeight = waveformBars
                                    ? waveformBars[i % (waveformBars.length || 1)] || 15
                                    : 12 + ((i * (29 + stemIdx * 7) + stemIdx * 19) % 76);
                                  const isPlayedBar = isPlayingThis && (i / 100) <= progressRatio;
                                  return (
                                    <div
                                      key={i}
                                      className={`flex-1 rounded-full transition-all ${
                                        isPlayedBar
                                          ? 'bg-emerald-600 shadow-xs'
                                          : isMasterTrack
                                          ? 'bg-amber-400'
                                          : isDspTrack
                                          ? 'bg-blue-400'
                                          : 'bg-zinc-400'
                                      }`}
                                      style={{ height: `${barHeight}%` }}
                                    />
                                  );
                                })}
                              </div>
                            </div>
                          </div>

                          {/* Controls (Right) */}
                          <div className="w-auto flex items-center justify-end px-4 gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => toggleMasterStem(stem)}
                              className={`h-8 px-3 rounded-full flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider border transition-all cursor-pointer shadow-xs whitespace-nowrap ${
                                isMasterTrack
                                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                                  : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border-zinc-200 hover:text-amber-700'
                              }`}
                              title={isMasterTrack ? "Esta es la pista Master que lee la IA para el Tempo y Acordes" : "Marcar esta pista como el archivo Master para la IA"}
                            >
                              <Star size={12} className={isMasterTrack ? "fill-amber-500 text-amber-500 shrink-0" : "shrink-0"} />
                              <span>Master</span>
                            </button>
                            <button
                              onClick={() => togglePlay(stem)}
                              className={`w-8 h-8 flex items-center justify-center rounded-full border transition-all cursor-pointer shadow-xs shrink-0 ${
                                isPlayingThis
                                  ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
                                  : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border-zinc-200 hover:text-emerald-700'
                              }`}
                              title={isPlayingThis ? "Pausar" : "Escuchar pista"}
                            >
                              {isPlayingThis ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" className="ml-0.5" />}
                            </button>
                            <button
                              onClick={() => handleDecorrelateExistingStem(stem)}
                              disabled={isDspBusy}
                              className={`w-8 h-8 flex items-center justify-center rounded-full border transition-all cursor-pointer shadow-xs shrink-0 ${
                                isThisDecorrelating
                                  ? 'text-blue-700 bg-blue-100 border-blue-300'
                                  : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border-zinc-200 hover:text-blue-700 disabled:opacity-30 disabled:cursor-not-allowed'
                              }`}
                              title={`Decorrelacionar "${stem.name}" con preset ${PRESET_SHORT_LABEL[dspPreset]}`}
                            >
                              {isThisDecorrelating ? <Loader2 size={13} className="animate-spin" /> : <Shield size={13} />}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                navigate(
                                  `/stem-editor?songId=${encodeURIComponent(
                                    selectedSongId || ''
                                  )}&stemId=${encodeURIComponent(stem.id)}`
                                )
                              }
                              className="px-2.5 h-8 flex items-center gap-1 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[10px] font-bold transition-all cursor-pointer shadow-xs shrink-0 whitespace-nowrap"
                              title={`Recortar el final de "${stem.name}" sin alterar el tempo`}
                            >
                              <Scissors size={12} />
                              <span>Recortar</span>
                            </button>
                            <button
                              onClick={() =>
                                navigate(
                                  `/mastering?audioUrl=${encodeURIComponent(
                                    stem.file_url || ''
                                  )}&title=${encodeURIComponent(
                                    stem.name || 'Track'
                                  )}&songId=${encodeURIComponent(
                                    selectedSongId || ''
                                  )}`
                                )
                              }
                              className="px-2.5 h-8 flex items-center gap-1 rounded-full bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 text-[10px] font-bold transition-all cursor-pointer shadow-xs shrink-0"
                              title={`Enviar "${stem.name}" a Studio Mastering Pro`}
                            >
                              <Sparkles size={12} />
                              <span>Master Pro</span>
                            </button>
                            <button
                              onClick={() => deleteStem(stem.id)}
                              className="w-8 h-8 flex items-center justify-center bg-zinc-100 hover:bg-rose-50 text-zinc-500 hover:text-rose-600 border border-zinc-200 rounded-full transition-all cursor-pointer shadow-xs shrink-0"
                              title="Eliminar pista"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* DSP Watermark Module (Stealth Master DSP v4) */}
              <div className="bg-white border border-zinc-200 rounded-2xl p-5 flex flex-col gap-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-200">
                  <div className="flex items-center gap-2.5">
                    <div className="w-2.5 h-2.5 rounded-full bg-blue-600 shadow-[0_0_8px_rgba(37,99,235,0.4)]" />
                    <h3 className="text-[11px] font-extrabold text-zinc-950 uppercase tracking-[0.14em]">
                      Stealth Master DSP v4 — Pure Studio Clarity Anti-Fingerprint
                    </h3>
                  </div>

                  {/* Dual-Engine Switcher */}
                  <div className="flex items-center bg-zinc-100 p-1 rounded-full border border-zinc-200 shadow-xs">
                    <button
                      type="button"
                      onClick={() => setDspEngine('local')}
                      disabled={watermarkJobStatus === 'pending' || watermarkJobStatus === 'processing' || isUploadingWatermark}
                      className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                        dspEngine === 'local'
                          ? 'bg-white text-blue-700 border border-blue-200 shadow-xs'
                          : 'text-zinc-600 hover:text-zinc-950'
                      }`}
                      title="Procesa en el cliente en 2-4 segundos sin esperas de Cold Boot"
                    >
                      <Zap size={11} />
                      Motor Local (&lt;3s)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDspEngine('cloud')}
                      disabled={watermarkJobStatus === 'pending' || watermarkJobStatus === 'processing' || isUploadingWatermark}
                      className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                        dspEngine === 'cloud'
                          ? 'bg-white text-purple-700 border border-purple-200 shadow-xs'
                          : 'text-zinc-600 hover:text-zinc-950'
                      }`}
                      title="Ejecuta en el worker remoto de Replicate (con fallback local automático)"
                    >
                      <Cloud size={11} />
                      Cloud Worker
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-4 flex-1 justify-between">
                  <p className="text-[11px] text-zinc-600 leading-relaxed font-sans">
                    Ataque psicoacústico quirúrgico sin ensuciar el audio: <code className="text-blue-700 font-mono font-semibold bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">🎹 Ghost MIDI Sub-Bass (55-185 Hz, máscara Fletcher-Munson)</code>, <code className="text-blue-700 font-mono font-semibold bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">🎯 Constellation Poisoning (Gabor 350-4800 Hz con máscara Bark)</code>, <code className="text-blue-700 font-mono font-semibold bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">Desplazamiento CQT (+2.0% a +4.35%)</code> y <code className="text-blue-700 font-mono font-semibold bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">🛡️ Dispersión All-Pass Estática (0.0 dB plana, cero flanger)</code> manteniendo agudos cristalinos hasta 18.8 kHz.
                  </p>

                  {/* 3 Preset Selector Cards */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {DSP_PRESETS.map((p) => {
                      const active = dspPreset === p.id;
                      const isBusy = watermarkJobStatus === 'pending' || watermarkJobStatus === 'processing' || isUploadingWatermark;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          disabled={isBusy}
                          onClick={() => setDspPreset(p.id)}
                          className={`text-left p-3.5 rounded-2xl border transition-all flex flex-col justify-between gap-1.5 cursor-pointer ${
                            active
                              ? 'bg-blue-50/70 border-2 border-blue-600 shadow-xs'
                              : 'bg-white hover:bg-zinc-50 border border-zinc-200 hover:border-zinc-300 shadow-xs'
                          } disabled:opacity-50 disabled:cursor-not-allowed`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className={`text-xs font-black ${active ? 'text-blue-950' : 'text-zinc-900'}`}>
                              {p.name}
                            </span>
                            <span
                              className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                                active
                                  ? 'bg-blue-600 text-white shadow-xs'
                                  : 'bg-zinc-100 text-zinc-600 border border-zinc-200'
                              }`}
                            >
                              {p.badge}
                            </span>
                          </div>
                          <p className={`text-[10px] leading-snug font-medium ${active ? 'text-blue-900/80' : 'text-zinc-500'}`}>
                            {p.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {/* Psychoacoustic & Stealth Countermeasures Toggles */}
                  <div className="flex flex-wrap items-center gap-2.5 pt-1.5">
                    <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mr-1 shrink-0">
                      Módulos Activos:
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPitchMode((m) =>
                          m === 'drop_semitone'
                            ? 'a432_detune'
                            : m === 'a432_detune'
                            ? 'detune_down'
                            : m === 'detune_down'
                            ? 'lock_440'
                            : m === 'lock_440'
                            ? 'varispeed_up'
                            : 'drop_semitone'
                        )
                      }
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        pitchMode === 'drop_semitone'
                          ? 'bg-purple-50 text-purple-900 border-purple-300 shadow-xs'
                          : pitchMode === 'a432_detune'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-300 shadow-xs'
                          : pitchMode === 'detune_down'
                          ? 'bg-amber-50 text-amber-800 border-amber-300 shadow-xs'
                          : pitchMode === 'lock_440'
                          ? 'bg-sky-50 text-sky-800 border-sky-300 shadow-xs'
                          : 'bg-zinc-100 text-zinc-700 border-zinc-200 shadow-xs'
                      }`}
                      title={
                        pitchMode === 'drop_semitone'
                          ? 'Drop Eb (-100 cents / 1 Semitono Abajo): La técnica más potente de la industria. Cambia todas las notas musicales un semitono abajo sin desafinar entre instrumentos, rompiendo al 100% las matrices cromáticas de ContentID y Shazam.'
                          : pitchMode === 'a432_detune'
                          ? 'Afinación maestra A=432 Hz (-31.8 cents) 100% coherente en fase estéreo. Voz más cálida y con cuerpo, sin acelerar ni sonar chillona.'
                          : pitchMode === 'detune_down'
                          ? 'Micro-Detune (-50 cents / Cuarto de tono abajo): Desvía los picos espectrales entre las celdas de detección de audio.'
                          : pitchMode === 'lock_440'
                          ? 'Mantiene la afinación A=440 Hz al 100% idéntica al original (0.0 cents).'
                          : 'Acelera la canción (+2% a +4% / +50 cents).'
                      }
                    >
                      <span>
                        {pitchMode === 'drop_semitone'
                          ? '🎸 Drop Eb (-1 Semitono)'
                          : pitchMode === 'a432_detune'
                          ? '🎻 A=432 Hz (Fase Pura)'
                          : pitchMode === 'detune_down'
                          ? '🎛️ Detune (-50 Cents)'
                          : pitchMode === 'lock_440'
                          ? '🔒 Tono 440 Hz (Exacto)'
                          : '⚡ Varispeed (+50 Cents)'}
                      </span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">
                        {pitchMode === 'drop_semitone'
                          ? '-100 CENTS'
                          : pitchMode === 'a432_detune'
                          ? '-31.8 CENTS'
                          : pitchMode === 'detune_down'
                          ? '-50 CENTS'
                          : pitchMode === 'lock_440'
                          ? '0.0 CENTS'
                          : '+50 CENTS'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseSmartRemix((v) => !v)}
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        useSmartRemix
                          ? 'bg-indigo-50 text-indigo-900 border-indigo-300 shadow-xs'
                          : 'bg-zinc-100 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200 shadow-xs'
                      }`}
                      title="Remezclador Dinámico Multi-Elemento: Rebalancea quirúrgicamente la relación transiente/vocal y expande el canal Side L-R para alterar la constelación de picos (Shazam/ContentID) sin perder claridad ni alterar la identidad del tema."
                    >
                      <span>🎛️ Remezcla Dinámica (Stem Rebalance)</span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">{useSmartRemix ? 'ACTIVO' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseAntiSuno((v) => !v)}
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        useAntiSuno
                          ? 'bg-rose-50 text-rose-800 border-rose-300 shadow-xs'
                          : 'bg-zinc-100 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200 shadow-xs'
                      }`}
                      title="Neutralizador Forense Anti-Suno v2: Corte ultrasónico 8º orden a 17.8 kHz, 5 notches quirúrgicos (8.8k-17.1k), De-Cuantizador de Formantes Vocales RVQ de Suma Cero (700 Hz-6.8 kHz) y micro-jitter de 3 osciladores."
                    >
                      <span>🛡️ Anti-Suno Shield v2</span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">{useAntiSuno ? 'HUMANIZADO' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseTransientPunch((v) => !v)}
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        useTransientPunch
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-300 shadow-xs'
                          : 'bg-zinc-100 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200 shadow-xs'
                      }`}
                      title="Micro-Articulación Acústica Humana: Realza el micro-ataque rápido (<5ms) de la percusión y consonantes en frecuencias altas sin modular ni multiplicar el volumen del tema, garantizando estabilidad total de volumen (0.0 dB pumping)."
                    >
                      <span>🥁 Pegada Acústica (Crest Factor)</span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">{useTransientPunch ? 'HUMANO (ESTABLE)' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseTapeBed((v) => !v)}
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        useTapeBed
                          ? 'bg-amber-50 text-amber-800 border-amber-300 shadow-xs'
                          : 'bg-zinc-100 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200 shadow-xs'
                      }`}
                      title="Capa acústica orgánica de calidez de cinta analógica a -39.5 dBFS con compuerta de envolvente dinámica (0 en silencios). Rellena los valles inter-transientes sin generar soplido continuo de difusión."
                    >
                      <span>🎛️ Cinta Analógica (-39.5 dB)</span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">{useTapeBed ? 'ON' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseSideBloom((v) => !v)}
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        useSideBloom
                          ? 'bg-sky-50 text-sky-800 border-sky-300 shadow-xs'
                          : 'bg-zinc-100 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200 shadow-xs'
                      }`}
                      title="Difusión espacial Schroeder en canal Side (L-R) por encima de 220 Hz. Destruye el downmix mono (L+R)/2 de Shazam y ContentID mientras crea amplitud 3D natural en estéreo con afinación intacta."
                    >
                      <span>🌐 Bloom Espacial Side (L-R)</span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">{useSideBloom ? 'ON' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseGhostMidiBass((v) => !v)}
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        useGhostMidiBass
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-300 shadow-xs'
                          : 'bg-zinc-100 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200 shadow-xs'
                      }`}
                      title="Ghost MIDI Sub-Bass 3x Turbo Key-Locked: Rastrea la nota fundamental real del bajo de la canción (zero-crossings) e inyecta un sintetizador Moog analógico de 6 armónicos (55-850 Hz) con Overlap-Add Hann del 50% (volumen 100% constante, +10 dB de potencia)."
                    >
                      <span>🎹 Ghost MIDI Sub-Bass 3x (55-850 Hz)</span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">{useGhostMidiBass ? 'TURBO KEY-LOCK' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseConstellationPoison((v) => !v)}
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        useConstellationPoison
                          ? 'bg-blue-50 text-blue-800 border-blue-300 shadow-xs'
                          : 'bg-zinc-100 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200 shadow-xs'
                      }`}
                      title="Micro-ráfagas Gabor por salto de frecuencia (350-4.8 kHz). Desactivado por defecto para evitar que clasificadores confundan los chirps con ruido de difusión de Riffusion."
                    >
                      <span>🎯 Gabor Chirps</span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">{useConstellationPoison ? 'ON' : 'OFF (ANTI-DIFFUSION)'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseConstellationTilt((v) => !v)}
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        useConstellationTilt
                          ? 'bg-amber-50 text-amber-800 border-amber-300 shadow-xs'
                          : 'bg-zinc-100 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200 shadow-xs'
                      }`}
                      title="Tilt Espectral Multiplicativo de Suma Cero: Intercambia la dominancia de picos espectrales en 3 pares complementarios (±1.3 dB) donde la suma de energía es estrictamente 0.00 dB, garantizando un volumen constante e invariable."
                    >
                      <span>🎛️ Tilt Espectral (Suma Cero)</span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">{useConstellationTilt ? 'ESTABLE' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUsePhaseDispersion((v) => !v)}
                      className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                        usePhaseDispersion
                          ? 'bg-purple-50 text-purple-800 border-purple-300 shadow-xs'
                          : 'bg-zinc-100 hover:bg-zinc-200/70 text-zinc-600 border border-zinc-200 shadow-xs'
                      }`}
                      title="Red All-Pass estática + Micro-Warp Estéreo Opuesto de 1-Tap (>380 Hz): Respuesta de 0.00 dB exacta en estéreo (cero fluctuaciones de volumen ni cancelación de graves), pero destruye los armónicos de Suno cuando el bot suma 0.5*(L+R) a mono."
                    >
                      <span>🛡️ Dispersión de Fase Estática (0.0 dB)</span>
                      <span className="text-[8.5px] uppercase font-mono font-semibold">{usePhaseDispersion ? 'ON' : 'OFF'}</span>
                    </button>
                  </div>

                  <div className="flex flex-col gap-3.5 pt-1">
                    {cleanAudioUrl && (
                      <div className="flex flex-col gap-2 bg-zinc-50 border border-zinc-200 rounded-2xl p-4 shadow-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                          <span className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider flex items-center gap-1.5">
                            <CheckCircle size={13} />
                            Master Decorrelacionado Listo
                          </span>
                          {dspTelemetry && (
                            <div className="flex flex-wrap items-center gap-2 text-[9px] font-bold uppercase tracking-wider">
                              <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 font-mono">
                                {dspTelemetry.decorrelationPct}% Evasión
                              </span>
                              <span className="px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800 border border-blue-200">
                                {dspTelemetry.preset}
                              </span>
                              <span className="px-2.5 py-0.5 rounded-full bg-white text-zinc-800 border border-zinc-200 font-mono">
                                +{dspTelemetry.speedShiftPct}% Varispeed
                              </span>
                              <span className="px-2.5 py-0.5 rounded-full bg-white text-zinc-800 border border-zinc-200 font-mono">
                                {dspTelemetry.peakDbtp} dBTP
                              </span>
                              <span className="px-2.5 py-0.5 rounded-full bg-white text-zinc-600 border border-zinc-200 font-mono">
                                {dspTelemetry.engine}{dspTelemetry.timeSec ? ` • ${dspTelemetry.timeSec}s` : ''}
                              </span>
                            </div>
                          )}
                        </div>
                        <audio controls src={cleanAudioUrl} className="w-full h-8 opacity-95 hover:opacity-100 transition rounded-lg">
                          Tu navegador no soporta audio.
                        </audio>
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3.5">
                      <div className="flex items-center justify-between sm:justify-start gap-2.5 bg-white border border-zinc-200 rounded-full px-4.5 py-2 shrink-0 shadow-xs">
                        <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest whitespace-nowrap">Formato Salida:</span>
                        <select
                          value={dspFormat}
                          onChange={(e) => setDspFormat(e.target.value as DspFormat)}
                          disabled={watermarkJobStatus === 'pending' || watermarkJobStatus === 'processing' || isUploadingWatermark}
                          className="bg-transparent text-xs text-zinc-900 font-bold outline-none cursor-pointer"
                        >
                          <option value="wav">WAV 16-bit (Máxima compatibilidad)</option>
                          <option value="flac">FLAC 24-bit (Sin pérdida Studio)</option>
                          <option value="mp3">MP3 320k CBR (Ahorra espacio)</option>
                        </select>
                      </div>

                      {stems && stems.filter((s) => !s.metadata?.dsp_watermark).length > 1 && (
                        <button
                          type="button"
                          onClick={handleRemixProjectStems}
                          disabled={watermarkJobStatus === 'pending' || watermarkJobStatus === 'processing' || isUploadingWatermark}
                          className="h-[42px] px-4 rounded-full bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white flex items-center justify-center gap-2 text-xs font-black tracking-wider uppercase shadow-md hover:shadow-lg active:scale-[0.99] transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                          title="Remezcla automáticamente todas las pistas del proyecto actual rebalanceando voz, batería y estéreo con el tono seleccionado"
                        >
                          <Layers size={14} className="shrink-0" />
                          <span>Remezclar Stems ({stems.filter((s) => !s.metadata?.dsp_watermark).length})</span>
                        </button>
                      )}

                      <div className="relative flex-1 h-[42px] group bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-full flex items-center justify-center transition-all shadow-md hover:shadow-lg active:scale-[0.99] overflow-hidden cursor-pointer px-4">
                        <input
                          type="file"
                          accept="audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg"
                          onChange={handleUploadAndProcessWatermark}
                          disabled={watermarkJobStatus === 'pending' || watermarkJobStatus === 'processing' || isUploadingWatermark}
                          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed z-10"
                        />
                        <div className="flex items-center gap-2 pointer-events-none z-0 text-xs font-black tracking-wider uppercase text-white whitespace-nowrap">
                          {(watermarkJobStatus === 'pending' || watermarkJobStatus === 'processing' || isUploadingWatermark) ? (
                            <RefreshCw className="animate-spin shrink-0" size={14} />
                          ) : (
                            <Sparkles className="shrink-0" size={14} />
                          )}
                          {isUploadingWatermark
                            ? "Subiendo Master..."
                            : watermarkJobStatus === 'pending'
                            ? "Iniciando DSP v4..."
                            : watermarkJobStatus === 'processing'
                            ? (dspEngine === 'local' ? "Remezclando y Procesando en Motor Local..." : "Procesando en Cloud GPU...")
                            : `Subir y Decorrelacionar Audio (${PRESET_SHORT_LABEL[dspPreset]} • ${pitchMode === 'drop_semitone' ? 'Drop Eb -100c' : pitchMode === 'a432_detune' ? 'A=432Hz' : pitchMode === 'detune_down' ? '-50c' : pitchMode === 'lock_440' ? '440Hz' : '+50c'})`}
                        </div>
                      </div>
                    </div>

                    {dspMessage && (
                      <div className={`text-[10px] px-3.5 py-2 rounded-xl border break-words font-medium ${watermarkJobStatus === 'failed' ? 'bg-red-50 text-red-800 border-red-200' : watermarkJobStatus === 'completed' ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-blue-50 text-blue-800 border-blue-200'}`}>
                        {dspMessage}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

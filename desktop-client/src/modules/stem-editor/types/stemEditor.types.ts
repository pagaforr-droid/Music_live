export type FadeOutCurveType = 'sine' | 'linear' | 'logarithmic';

export type TailSnapResolution = 'off' | 'bar' | '1/4' | '1/8' | '1/16' | '1/32';

export type StemOutputFormat = 'auto' | 'wav' | 'mp3';

export interface TailTrimOptions {
  cutEndSec: number;
  fadeOutMs: number;
  fadeOutCurve: FadeOutCurveType;
  zeroCrossingSnap: boolean;
}

export interface TailTrimResult {
  left: Float32Array;
  right: Float32Array;
  numChannels: 1 | 2;
  sampleRate: number;
  originalFrames: number;
  trimmedFrames: number;
  originalDurationSec: number;
  trimmedDurationSec: number;
  removedTailSec: number;
  appliedCutSample: number;
  fadeOutSamples: number;
}

export interface StemEntryForEditor {
  id: string;
  songId: string;
  name: string;
  fileUrl: string;
  type: string;
  isMaster: boolean;
  format: string;
  durationSeconds?: number;
  originalBackupUrl?: string;
  originalBackupDurationSeconds?: number;
  previousFileUrl?: string;
  lastTailTrimAt?: string;
  rawMetadata: Record<string, unknown>;
}

export interface SongWithStemsForEditor {
  id: string;
  title: string;
  bandId: string;
  bpm?: number;
  musicalKey?: string;
  timeSignature?: string;
  firstBeatOffset?: number;
  beatTimes?: number[];
  downbeats?: number[];
  sections?: Array<{ time: number; name: string }>;
  chords?: Array<{ time: number; chord: string }>;
  hasExportedLiveMix: boolean;
  stems: StemEntryForEditor[];
}

export interface StemAudioUpdatedBroadcast {
  type: 'STEM_AUDIO_UPDATED';
  senderId?: string;
  songId: string;
  stemId: string;
  fileUrl: string;
  durationSec: number;
}

import React from 'react';
import { motion } from 'framer-motion';
import { Power, Layers, ArrowRight } from 'lucide-react';
import type {
  MasteringSectionId,
  SurgicalOverrides,
} from '../types/mastering.types';
import { normalizeSectionToggles } from '../presets/proPresetsCatalog';

interface SectionPowerPillProps {
  enabled: boolean;
  onToggle: () => void;
  label?: string;
  title?: string;
  compact?: boolean;
}

export const SectionPowerPill: React.FC<SectionPowerPillProps> = ({
  enabled,
  onToggle,
  label,
  title,
  compact = false,
}) => {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={title ?? (enabled ? 'Desactivar sección (Bypass)' : 'Activar sección')}
      className={`inline-flex items-center gap-1 rounded-lg border font-mono font-bold transition-colors cursor-pointer shrink-0 ${
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[10.5px]'
      } ${
        enabled
          ? 'bg-sky-50 border-sky-300 text-sky-800 hover:bg-sky-100'
          : 'bg-slate-100 border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-200/70'
      }`}
    >
      <Power
        size={compact ? 10 : 11}
        className={enabled ? 'text-sky-600' : 'text-slate-400'}
      />
      <span>{label ? `${label} · ${enabled ? 'ON' : 'OFF'}` : enabled ? 'ON' : 'OFF'}</span>
    </button>
  );
};

interface MasteringSignalChainBarProps {
  overrides: SurgicalOverrides;
  intensityPct: number;
  isBypassed: boolean;
  onToggleSection: (sectionId: MasteringSectionId) => void;
  onSetAllSections: (enabled: boolean) => void;
}

export const MasteringSignalChainBar: React.FC<
  MasteringSignalChainBarProps
> = ({
  overrides,
  intensityPct,
  isBypassed,
  onToggleSection,
  onSetAllSections,
}) => {
  const toggles = normalizeSectionToggles(overrides.sectionToggles);
  const activeNotchesCount = (overrides.resonanceNotches || []).filter(
    (n) => n.enabled
  ).length;
  const activeEqCount = (overrides.customEqBands || []).filter(
    (b) => b.enabled !== false && (b.type === 'notch' || Math.abs(b.gainDb) >= 0.05)
  ).length;

  const stages: Array<{
    id: MasteringSectionId;
    step: string;
    name: string;
    enabled: boolean;
    detail: string;
  }> = [
    {
      id: 'drumLayering',
      step: '1B',
      name: 'Drum Layer',
      enabled: overrides.drumLayering.enabled,
      detail: overrides.drumLayering.enabled
        ? `K:${Math.round(overrides.drumLayering.kickMix * 100)}% S:${Math.round(overrides.drumLayering.snareMix * 100)}%`
        : 'BYPASS',
    },
    {
      id: 'subsonicHpf',
      step: '2A',
      name: 'Subsonic HPF',
      enabled: toggles.subsonicHpfEnabled,
      detail: toggles.subsonicHpfEnabled
        ? `${overrides.highPassFreq} Hz Cut`
        : 'BYPASS',
    },
    {
      id: 'eq',
      step: '2B',
      name: 'EQ M/S',
      enabled: toggles.eqEnabled,
      detail: toggles.eqEnabled ? `${activeEqCount}/6 Activas` : 'BYPASS',
    },
    {
      id: 'resonanceKiller',
      step: '2C',
      name: 'Line Killer',
      enabled: toggles.resonanceKillerEnabled,
      detail: toggles.resonanceKillerEnabled
        ? `${activeNotchesCount} Notch · ${overrides.resonanceKillerPct ?? 100}%`
        : 'BYPASS',
    },
    {
      id: 'stereoImager',
      step: '3',
      name: 'Stereo & Mono',
      enabled: toggles.stereoImagerEnabled,
      detail: toggles.stereoImagerEnabled
        ? `${overrides.stereoWidthPct}% · M:${overrides.monoMakerFreq}Hz`
        : 'BYPASS (100%)',
    },
    {
      id: 'compressor',
      step: '4A',
      name: 'Bus Comp',
      enabled: toggles.compressorEnabled,
      detail: toggles.compressorEnabled
        ? `${overrides.compressorRatio.toFixed(1)}:1 · ${overrides.compressorGlueMixPct}%`
        : 'BYPASS',
    },
    {
      id: 'saturation',
      step: '4B',
      name: 'Saturación 4x',
      enabled: toggles.saturationEnabled,
      detail: toggles.saturationEnabled
        ? overrides.tapeDrivePct > 0
          ? `${overrides.saturationType.toUpperCase()} ${overrides.tapeDrivePct}%`
          : `${overrides.saturationType.toUpperCase()} 0%`
        : 'BYPASS',
    },
    {
      id: 'forensicHumanizer',
      step: '4C',
      name: 'Restaurador',
      enabled: overrides.forensicHumanizer.enabled,
      detail: overrides.forensicHumanizer.enabled
        ? overrides.forensicHumanizer.cqtDeQuantizeMode === 'a432_detune'
          ? '432Hz Tape'
          : overrides.forensicHumanizer.cqtDeQuantizeMode === 'detune_down'
          ? '-50c Tape'
          : overrides.forensicHumanizer.cqtDeQuantizeMode === 'drop_semitone'
          ? 'Drop Eb'
          : '440Hz Clean'
        : 'BYPASS',
    },
    {
      id: 'limiter',
      step: '5',
      name: 'Maximizer Lim',
      enabled: toggles.limiterEnabled,
      detail: toggles.limiterEnabled
        ? `${overrides.targetLufs.toFixed(1)} LUFS · ${overrides.ceilingDbTp.toFixed(1)}TP`
        : 'BYPASS (Unity)',
    },
  ];

  const activeCount = stages.filter((s) => s.enabled).length;
  const macroDry = intensityPct <= 0.5;

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 360, damping: 30, delay: 0.02 }}
      className="w-full rounded-2xl mastering-surface px-4 py-3 flex flex-col gap-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center text-sky-600">
            <Layers size={13} />
          </div>
          <span className="text-xs font-semibold tracking-tight text-slate-900">
            Cadena de Procesamiento Modular (Activa / Bypass por Sección)
          </span>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-700 font-bold">
            {activeCount}/9 Secciones ON · Vivo = Export 1:1
          </span>
          {isBypassed && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 font-semibold">
              Monitoreo A · ORIGINAL activo (pulsa B · MASTER PRO para oír las secciones)
            </span>
          )}
          {!isBypassed && macroDry && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 font-semibold">
              Macro Intensidad en 0% Dry (sube la intensidad para aplicar procesamiento)
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSetAllSections(true)}
            className="px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-200 text-[10.5px] font-mono font-semibold text-sky-800 transition-colors cursor-pointer"
          >
            Activar Todo
          </button>
          <button
            type="button"
            onClick={() => onSetAllSections(false)}
            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-200 text-[10.5px] font-mono font-semibold text-slate-600 transition-colors cursor-pointer"
          >
            Todo OFF (Dry)
          </button>
        </div>
      </div>

      {/* Signal Flow Pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {stages.map((stage, idx) => (
          <React.Fragment key={stage.id}>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={() => onToggleSection(stage.id)}
              title={`Haz clic para ${stage.enabled ? 'desactivar (bypass)' : 'activar'} ${stage.name}`}
              className={`px-2.5 py-1.5 rounded-xl border text-left transition-colors cursor-pointer flex items-center gap-2 ${
                stage.enabled && !macroDry
                  ? 'bg-white hover:bg-sky-50/70 border-sky-300 shadow-2xs'
                  : 'bg-slate-100/75 hover:bg-slate-100 border-slate-200 opacity-65'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  stage.enabled && !macroDry
                    ? 'bg-sky-500 shadow-[0_0_6px_rgba(14,165,233,0.5)]'
                    : 'bg-slate-300'
                }`}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1 text-[10.5px] font-semibold leading-tight text-slate-900">
                  <span className="font-mono text-[9.5px] text-slate-400">
                    {stage.step}
                  </span>
                  <span>{stage.name}</span>
                </div>
                <div
                  className={`text-[9.5px] font-mono leading-tight mt-0.5 ${
                    stage.enabled && !macroDry
                      ? 'text-sky-700 font-semibold'
                      : 'text-slate-500'
                  }`}
                >
                  {stage.detail}
                </div>
              </div>
              <Power
                size={11}
                className={
                  stage.enabled && !macroDry ? 'text-sky-600' : 'text-slate-400'
                }
              />
            </motion.button>
            {idx < stages.length - 1 && (
              <ArrowRight
                size={11}
                className="text-slate-300 hidden 2xl:inline-block shrink-0"
              />
            )}
          </React.Fragment>
        ))}
      </div>
    </motion.div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Headphones,
  Layers,
  Plus,
  Redo2,
  Repeat,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { getSectionSolidStyle } from './Prompter';
import {
  type ArrangementPreset,
  type ArrangementStep,
  type CompiledArrangementResult,
  type ResolvedSourceSectionRegion,
  type SongArrangementConfig,
  createDefaultArrangementSteps,
} from '../utils/arrangementEngine';

export interface LiveArrangementPanelProps {
  isOpen: boolean;
  onClose: () => void;
  song: any | null;
  compiled: CompiledArrangementResult;
  rawSourceMusicDurationSec: number;
  currentTimeSec: number;
  isPlaying: boolean;
  isSaving: boolean;
  isOnline: boolean;
  onApplyArrangement: (
    nextConfig: SongArrangementConfig,
    options?: { persist?: boolean; toastMsg?: string }
  ) => Promise<{ ok: boolean; persistedCloud: boolean; errorMsg?: string }> | void;
  onAuditionSeam: (virtualSeamTimeSec: number, barDurationSec: number) => void;
  onJumpToVirtualTime: (virtualTimeSec: number) => void;
  onOpenStudioPrompter: () => void;
}

function formatCompactMmSs(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const LiveArrangementPanel: React.FC<LiveArrangementPanelProps> = ({
  isOpen,
  onClose,
  song,
  compiled,
  rawSourceMusicDurationSec,
  currentTimeSec,
  isSaving,
  onApplyArrangement,
  onAuditionSeam,
  onJumpToVirtualTime,
  onOpenStudioPrompter,
}) => {
  const [dragStepIndex, setDragStepIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [undoStack, setUndoStack] = useState<SongArrangementConfig[]>([]);
  const [redoStack, setRedoStack] = useState<SongArrangementConfig[]>([]);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [showPresetForm, setShowPresetForm] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [saveBanner, setSaveBanner] = useState<'idle' | 'saved_cloud' | 'saved_local' | 'error'>(
    'idle'
  );
  const blocksStripRef = useRef<HTMLDivElement | null>(null);
  const saveBannerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setUndoStack([]);
    setRedoStack([]);
    setShowPresetForm(false);
    setPresetNameDraft('');
    setHasUnsavedChanges(false);
    setSaveBanner('idle');
  }, [song?.id]);

  useEffect(() => {
    return () => {
      if (saveBannerTimerRef.current) {
        window.clearTimeout(saveBannerTimerRef.current);
      }
    };
  }, []);

  if (!isOpen || !song) return null;

  const sourceRegions: ResolvedSourceSectionRegion[] = compiled.sourceRegions || [];
  const bpm = Math.max(20, Math.min(300, Number(song?.prompter_data?.bpm) || 120));
  const beatsPerBar = parseInt(String(song?.prompter_data?.timeSignature || '4/4').split('/')[0], 10) || 4;
  const barDurSec = (60 / bpm) * beatsPerBar;

  const storedArrangement: SongArrangementConfig = song?.prompter_data?.arrangement || {
    enabled: false,
    crossfadeMs: 14,
    steps: [],
    presets: [],
  };

  const currentArrangement: SongArrangementConfig = {
    enabled: Boolean(storedArrangement.enabled),
    name: storedArrangement.name,
    crossfadeMs: storedArrangement.crossfadeMs ?? 14,
    sourceMusicDurationSec:
      rawSourceMusicDurationSec > 0
        ? Number(rawSourceMusicDurationSec.toFixed(4))
        : storedArrangement.sourceMusicDurationSec,
    steps:
      Array.isArray(storedArrangement.steps) && storedArrangement.steps.length > 0
        ? storedArrangement.steps
        : createDefaultArrangementSteps(sourceRegions),
    presets: Array.isArray(storedArrangement.presets) ? storedArrangement.presets : [],
    activePresetId: storedArrangement.activePresetId ?? null,
    updatedAt: storedArrangement.updatedAt,
  };

  const applySaveFeedbackFromResult = (
    res: { ok: boolean; persistedCloud: boolean; errorMsg?: string } | void
  ) => {
    if (saveBannerTimerRef.current) {
      window.clearTimeout(saveBannerTimerRef.current);
      saveBannerTimerRef.current = null;
    }
    if (!res) {
      setHasUnsavedChanges(false);
      return;
    }
    if (res.ok && res.persistedCloud) {
      setHasUnsavedChanges(false);
      setSaveBanner('saved_cloud');
      saveBannerTimerRef.current = window.setTimeout(() => {
        setSaveBanner('idle');
        saveBannerTimerRef.current = null;
      }, 3200);
    } else if (res.ok && !res.persistedCloud) {
      setHasUnsavedChanges(false);
      setSaveBanner('saved_local');
    } else {
      setSaveBanner('error');
    }
  };

  const pushNextConfig = (
    nextConfig: SongArrangementConfig,
    opts?: { persist?: boolean; toastMsg?: string; recordUndo?: boolean }
  ) => {
    if (opts?.recordUndo !== false) {
      setUndoStack((prev) => [...prev.slice(-29), currentArrangement]);
      setRedoStack([]);
    }
    if (opts?.persist !== true) {
      setHasUnsavedChanges(true);
      setSaveBanner('idle');
    }
    return onApplyArrangement(
      {
        ...nextConfig,
        sourceMusicDurationSec:
          rawSourceMusicDurationSec > 0
            ? Number(rawSourceMusicDurationSec.toFixed(4))
            : nextConfig.sourceMusicDurationSec,
        updatedAt: new Date().toISOString(),
      },
      { persist: opts?.persist ?? false, toastMsg: opts?.toastMsg }
    );
  };

  const handleToggleEnabled = (nextEnabled: boolean) => {
    const baseSteps =
      currentArrangement.steps.length > 0
        ? currentArrangement.steps
        : createDefaultArrangementSteps(sourceRegions);
    pushNextConfig(
      {
        ...currentArrangement,
        enabled: nextEnabled,
        steps: baseSteps,
      },
      {
        persist: false,
        toastMsg: nextEnabled
          ? 'Arreglo En Vivo activado (ensamblado en RAM)'
          : 'Modo Original (1:1) restaurado',
      }
    );
  };

  const handleMoveStep = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    const steps = [...currentArrangement.steps];
    if (fromIdx >= steps.length || toIdx >= steps.length) return;
    const [moved] = steps.splice(fromIdx, 1);
    steps.splice(toIdx, 0, moved);
    pushNextConfig({
      ...currentArrangement,
      enabled: true,
      activePresetId: null,
      steps,
    });
  };

  const handleInsertStep = (
    region: ResolvedSourceSectionRegion,
    placement: 'after_index' | 'before_final' | 'at_end',
    afterIndex?: number
  ) => {
    const newStep: ArrangementStep = {
      stepId: `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sectionId: region.id,
      sectionNameSnapshot: region.name,
      sectionTimeSnapshot: region.musicalDownbeatStartSec,
      cueEnabled: region.cueEnabled,
    };
    const steps = [...currentArrangement.steps];
    if (placement === 'after_index' && typeof afterIndex === 'number') {
      steps.splice(afterIndex + 1, 0, newStep);
    } else if (placement === 'before_final' && steps.length >= 2) {
      const lastStep = steps[steps.length - 1];
      const lastRegion = sourceRegions.find((r) => r.id === lastStep.sectionId);
      const lastLabel = (lastStep.sectionNameSnapshot || lastRegion?.name || '').toUpperCase();
      const isLastFinal =
        lastLabel.includes('FINAL') || lastLabel.includes('OUTRO') || lastLabel.includes('CODA');
      steps.splice(isLastFinal ? steps.length - 1 : steps.length, 0, newStep);
    } else {
      steps.push(newStep);
    }
    pushNextConfig(
      {
        ...currentArrangement,
        enabled: true,
        activePresetId: null,
        steps,
      },
      { toastMsg: `"${region.name}" agregado al arreglo` }
    );
  };

  const handleRemoveStep = (idx: number) => {
    if (currentArrangement.steps.length <= 1) return;
    const steps = currentArrangement.steps.filter((_, i) => i !== idx);
    pushNextConfig({
      ...currentArrangement,
      enabled: true,
      activePresetId: null,
      steps,
    });
  };

  const handleToggleStepCue = (idx: number) => {
    const steps = currentArrangement.steps.map((st, i) => {
      if (i !== idx) return st;
      const curCue = st.cueEnabled !== false;
      return { ...st, cueEnabled: !curCue };
    });
    pushNextConfig({
      ...currentArrangement,
      enabled: true,
      steps,
    });
  };

  const handleAdjustStepBars = (idx: number, deltaBars: number) => {
    const steps = currentArrangement.steps.map((st, i) => {
      if (i !== idx) return st;
      const nextDelta = Math.max(-16, Math.min(16, (st.lengthBarsDelta || 0) + deltaBars));
      return { ...st, lengthBarsDelta: nextDelta };
    });
    pushNextConfig({
      ...currentArrangement,
      enabled: true,
      steps,
    });
  };

  const handleRestoreOriginal = () => {
    const originalSteps = createDefaultArrangementSteps(sourceRegions);
    pushNextConfig(
      {
        ...currentArrangement,
        enabled: false,
        activePresetId: null,
        steps: originalSteps,
      },
      { toastMsg: 'Estructura restaurada al orden original' }
    );
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [currentArrangement, ...r.slice(0, 29)]);
    setHasUnsavedChanges(true);
    setSaveBanner('idle');
    onApplyArrangement(prev, { persist: false });
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[0];
    setRedoStack((r) => r.slice(1));
    setUndoStack((s) => [...s.slice(-29), currentArrangement]);
    setHasUnsavedChanges(true);
    setSaveBanner('idle');
    onApplyArrangement(next, { persist: false });
  };

  const handleSaveStructureClick = async () => {
    const res = await onApplyArrangement(currentArrangement, {
      persist: true,
      toastMsg: currentArrangement.enabled
        ? '¡Estructura en vivo guardada en PC y nube!'
        : '¡Estructura original (1:1) guardada!',
    });
    applySaveFeedbackFromResult(res);
  };

  const handleSavePreset = async () => {
    const clean = presetNameDraft.trim();
    if (!clean) return;
    const newPreset: ArrangementPreset = {
      id: `preset_${Date.now()}`,
      name: clean,
      steps: currentArrangement.steps,
      crossfadeMs: currentArrangement.crossfadeMs ?? 14,
      updatedAt: new Date().toISOString(),
    };
    const nextPresets = [...(currentArrangement.presets || []), newPreset];
    const res = await pushNextConfig(
      {
        ...currentArrangement,
        enabled: true,
        activePresetId: newPreset.id,
        presets: nextPresets,
      },
      { persist: true, toastMsg: `Preset "${clean}" guardado` }
    );
    applySaveFeedbackFromResult(res);
    setPresetNameDraft('');
    setShowPresetForm(false);
  };

  const handleLoadPreset = (presetId: string) => {
    if (!presetId) {
      handleToggleEnabled(false);
      return;
    }
    const found = (currentArrangement.presets || []).find((p) => p.id === presetId);
    if (!found) return;
    pushNextConfig(
      {
        ...currentArrangement,
        enabled: true,
        activePresetId: found.id,
        crossfadeMs: found.crossfadeMs ?? currentArrangement.crossfadeMs ?? 14,
        steps: found.steps,
      },
      { persist: false, toastMsg: `Preset "${found.name}" activado` }
    );
  };

  const displaySegments = compiled.isActive
    ? compiled.segments
    : sourceRegions.map((r, idx) => ({
        stepIndex: idx,
        stepId: currentArrangement.steps[idx]?.stepId || r.id,
        sectionId: r.id,
        name: r.name,
        baseName: r.name,
        isRepeatedOccurrence: false,
        occurrenceNumber: 1,
        isDiscontinuousFromPrev: false,
        cueEnabled: r.cueEnabled,
        sourceStartSec: r.sourceStartSec,
        sourceEndSec: r.sourceEndSec,
        durationSec: r.durationSec,
        bars: r.bars,
        virtualStartSec: r.sourceStartSec,
        virtualEndSec: r.sourceEndSec,
        offsetDeltaSec: 0,
      }));

  const deltaSec = compiled.isActive
    ? compiled.virtualMusicDurationSec - compiled.sourceMusicDurationSec
    : 0;
  const deltaBars = Math.round(deltaSec / Math.max(0.25, barDurSec));

  return (
    <div className="bg-white border-b border-[#B9D0EE] px-4 py-3 z-20 shrink-0 shadow-[0_6px_22px_rgba(15,23,42,0.08)] space-y-2.5 max-h-[40vh] overflow-y-auto light-stage-scrollbar">
      {/* Cabecera de Control */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-zinc-900">
            <Layers size={14} className="text-[#e11d48]" />
            <span>Estructura En Vivo</span>
          </div>

          {/* Conmutador Original vs Arreglo */}
          <div className="flex items-center bg-zinc-100 p-0.5 rounded-full border border-zinc-200">
            <button
              type="button"
              onClick={() => handleToggleEnabled(false)}
              className={`px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                !compiled.isActive
                  ? 'bg-zinc-900 text-white shadow-2xs'
                  : 'text-zinc-600 hover:text-zinc-950'
              }`}
            >
              Original (1:1)
            </button>
            <button
              type="button"
              disabled={sourceRegions.length === 0}
              onClick={() => handleToggleEnabled(true)}
              className={`px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer disabled:opacity-40 ${
                compiled.isActive
                  ? 'bg-[#e11d48] text-white shadow-2xs'
                  : 'text-zinc-600 hover:text-zinc-950'
              }`}
            >
              Arreglo Activo
            </button>
          </div>

          {/* Resumen de Duración */}
          {sourceRegions.length > 0 && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200 text-[10.5px] font-mono text-slate-700 tabular-nums">
              <span>Orig: {formatCompactMmSs(compiled.sourceMusicDurationSec)}</span>
              {compiled.isActive && (
                <>
                  <ChevronRight size={11} className="text-slate-400" />
                  <strong className="text-[#e11d48]">
                    Vivo: {formatCompactMmSs(compiled.virtualMusicDurationSec)}
                  </strong>
                  {Math.abs(deltaBars) >= 1 && (
                    <span className="px-1.5 py-0 rounded-full bg-rose-100 text-rose-800 text-[9.5px] font-bold">
                      {deltaBars > 0 ? `+${deltaBars}c` : `${deltaBars}c`}
                    </span>
                  )}
                </>
              )}
            </div>
          )}

          {/* Presets */}
          {sourceRegions.length > 0 && (
            <div className="flex items-center gap-1">
              {(currentArrangement.presets?.length || 0) > 0 && (
                <select
                  value={currentArrangement.activePresetId || ''}
                  onChange={(e) => handleLoadPreset(e.target.value)}
                  className="bg-zinc-50 border border-zinc-200 rounded-full px-2.5 py-1 text-[10.5px] font-semibold text-zinc-800 outline-none cursor-pointer"
                  title="Cargar variante guardada para esta canción"
                >
                  <option value="">Variante personalizada...</option>
                  {currentArrangement.presets!.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              )}

              {showPresetForm ? (
                <div className="flex items-center gap-1 bg-zinc-50 border border-zinc-300 rounded-full px-2 py-0.5">
                  <input
                    type="text"
                    value={presetNameDraft}
                    onChange={(e) => setPresetNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSavePreset();
                      if (e.key === 'Escape') setShowPresetForm(false);
                    }}
                    placeholder="Nombre preset..."
                    className="bg-transparent text-[10.5px] text-zinc-900 outline-none w-28"
                  />
                  <button
                    type="button"
                    onClick={handleSavePreset}
                    className="p-0.5 text-emerald-700 hover:text-emerald-900 cursor-pointer"
                    title="Guardar Preset"
                  >
                    <Check size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPresetForm(false)}
                    className="p-0.5 text-zinc-500 hover:text-zinc-900 cursor-pointer"
                    title="Cancelar"
                  >
                    <X size={12} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowPresetForm(true)}
                  className="px-2.5 py-1 rounded-full bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border border-zinc-200 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                  title="Guardar el arreglo actual como Preset reutilizable"
                >
                  <Sparkles size={10} className="text-[#e11d48]" />
                  <span>Guardar Preset</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            className="p-1.5 rounded-full bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border border-zinc-200 disabled:opacity-35 cursor-pointer"
            title="Deshacer cambio de estructura"
          >
            <Undo2 size={12} />
          </button>
          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            className="p-1.5 rounded-full bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border border-zinc-200 disabled:opacity-35 cursor-pointer"
            title="Rehacer cambio de estructura"
          >
            <Redo2 size={12} />
          </button>

          {compiled.isActive && (
            <button
              type="button"
              onClick={handleRestoreOriginal}
              className="px-2.5 py-1 rounded-full bg-zinc-100 hover:bg-zinc-200 text-zinc-800 border border-zinc-200 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 cursor-pointer"
              title="Volver al orden original de la pista sin perder el audio"
            >
              <RotateCcw size={11} />
              <span>Original</span>
            </button>
          )}

          {hasUnsavedChanges && !isSaving && (
            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[9.5px] font-bold">
              Sin guardar
            </span>
          )}
          {saveBanner === 'saved_cloud' && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[9.5px] font-bold flex items-center gap-1">
              <Check size={10} /> Guardado en PC y nube
            </span>
          )}
          {saveBanner === 'saved_local' && (
            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[9.5px] font-bold flex items-center gap-1">
              <Check size={10} /> Guardado en PC (pendiente nube)
            </span>
          )}
          {saveBanner === 'error' && (
            <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 text-[9.5px] font-bold flex items-center gap-1">
              <AlertCircle size={10} /> Error al guardar en nube (respaldado en PC)
            </span>
          )}

          <button
            type="button"
            disabled={isSaving || sourceRegions.length === 0}
            onClick={() => void handleSaveStructureClick()}
            className="px-3 py-1 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-[10.5px] font-extrabold uppercase tracking-wider flex items-center gap-1.5 shadow-2xs disabled:opacity-40 cursor-pointer"
            title="Guardar estructura en la memoria local del PC (Stage Bunker) y sincronizar con Supabase"
          >
            <Save size={11} />
            <span>{isSaving ? 'Guardando...' : 'Guardar Estructura'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full bg-zinc-100 hover:bg-zinc-200 text-zinc-600 hover:text-zinc-950 border border-zinc-200 cursor-pointer"
            title="Cerrar panel de estructura"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Contenido Principal */}
      {sourceRegions.length === 0 ? (
        <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-amber-950 font-medium">
            Esta canción todavía no tiene marcadores de sección (<span className="font-bold">INTRO, VERSO, PUENTE, CORO, FINAL</span>). Márcalos una vez en Studio Prompter para poder ordenarlos o repetirlos aquí sin tocar el audio.
          </div>
          <button
            type="button"
            onClick={onOpenStudioPrompter}
            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-[10.5px] font-bold uppercase tracking-wider cursor-pointer shrink-0"
          >
            Ir a Studio Prompter
          </button>
        </div>
      ) : (
        <>
          {/* Tira de Bloques del Arreglo */}
          <div className="space-y-1.5">
            {displaySegments.length > 4 && (
              <div className="flex items-center justify-between text-[10px] text-zinc-500">
                <span className="font-mono font-semibold tabular-nums">
                  {displaySegments.length} bloques en secuencia
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      blocksStripRef.current?.scrollBy({ left: -360, behavior: 'smooth' })
                    }
                    className="p-1 rounded-lg bg-zinc-100 hover:bg-zinc-200 border border-zinc-200 text-zinc-700 cursor-pointer"
                    title="Desplazar secuencia a la izquierda"
                  >
                    <ChevronLeft size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      blocksStripRef.current?.scrollBy({ left: 360, behavior: 'smooth' })
                    }
                    className="p-1 rounded-lg bg-zinc-100 hover:bg-zinc-200 border border-zinc-200 text-zinc-700 cursor-pointer"
                    title="Desplazar secuencia a la derecha"
                  >
                    <ChevronRight size={12} />
                  </button>
                </div>
              </div>
            )}

            <div
              ref={blocksStripRef}
              className="flex items-stretch gap-2 overflow-x-auto pb-2 light-stage-scrollbar"
            >
            {displaySegments.map((seg, idx) => {
              const stStyle = getSectionSolidStyle(seg.baseName);
              const isCurrentPlayingBlock =
                currentTimeSec >= seg.virtualStartSec - 0.05 &&
                currentTimeSec < seg.virtualEndSec - 0.05;
              const isDropTarget = dragOverIndex === idx && dragStepIndex !== idx;

              return (
                <React.Fragment key={seg.stepId || idx}>
                  {idx > 0 && seg.isDiscontinuousFromPrev && (
                    <div className="flex flex-col items-center justify-center shrink-0 px-0.5 gap-1">
                      <span
                        className="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-extrabold uppercase flex items-center gap-0.5"
                        title={`Salto musical con crossfade automático (${compiled.crossfadeMs}ms)`}
                      >
                        <Zap size={9} /> Salto
                      </span>
                      <button
                        type="button"
                        onClick={() => onAuditionSeam(seg.virtualStartSec, barDurSec)}
                        className="px-2 py-0.5 rounded-full bg-zinc-900 hover:bg-black text-white text-[9px] font-bold uppercase flex items-center gap-1 shadow-2xs cursor-pointer"
                        title="Escuchar 2 compases antes de esta unión para validar transición, Voz Guía y letras"
                      >
                        <Headphones size={9} /> Probar
                      </button>
                    </div>
                  )}

                  <div
                    draggable
                    onDragStart={(e) => {
                      setDragStepIndex(idx);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', String(idx));
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverIndex(idx);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragStepIndex !== null) {
                        handleMoveStep(dragStepIndex, idx);
                      }
                      setDragStepIndex(null);
                      setDragOverIndex(null);
                    }}
                    onDragEnd={() => {
                      setDragStepIndex(null);
                      setDragOverIndex(null);
                    }}
                    className={`min-w-[190px] max-w-[220px] shrink-0 rounded-xl border p-2 transition-all flex flex-col justify-between gap-1.5 bg-zinc-50 cursor-grab active:cursor-grabbing ${
                      isDropTarget
                        ? 'ring-2 ring-[#e11d48] border-[#e11d48] bg-rose-50/40'
                        : isCurrentPlayingBlock
                        ? 'ring-2 ring-zinc-900 border-zinc-900 bg-white shadow-xs'
                        : 'border-zinc-200 hover:border-zinc-300'
                    }`}
                  >
                    {/* Top Row: #Order + Color Pill + Repeat Badge */}
                    <div
                      onClick={() => onJumpToVirtualTime(seg.virtualStartSec)}
                      className="flex items-center justify-between gap-1 cursor-pointer"
                      title={`Clic para saltar a ${seg.name} (${formatCompactMmSs(seg.virtualStartSec)})`}
                    >
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="text-[9.5px] font-mono font-bold text-zinc-500">
                          {idx + 1}.
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[9.5px] font-extrabold uppercase tracking-wider truncate ${stStyle.bg} text-white`}
                        >
                          {seg.name}
                        </span>
                      </div>
                      {seg.isRepeatedOccurrence && (
                        <span
                          className="p-0.5 rounded-full bg-purple-100 text-purple-800 border border-purple-300 shrink-0"
                          title="Sección repetida no destructivamente"
                        >
                          <Repeat size={9} />
                        </span>
                      )}
                    </div>

                    {/* Timing Row */}
                    <div className="flex items-center justify-between text-[9.5px] font-mono text-zinc-600 px-0.5 tabular-nums">
                      <span>{Math.round(seg.bars * 10) / 10} comp.</span>
                      <span>
                        {formatCompactMmSs(seg.virtualStartSec)}–{formatCompactMmSs(seg.virtualEndSec)}
                      </span>
                    </div>

                    {/* Quick Action Controls */}
                    <div className="flex items-center justify-between gap-1 pt-1 border-t border-zinc-200/80">
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveStep(idx, idx - 1)}
                          className="p-1 rounded bg-white hover:bg-zinc-200 border border-zinc-200 text-zinc-700 disabled:opacity-30 cursor-pointer"
                          title="Mover a la izquierda"
                        >
                          <ArrowLeft size={10} />
                        </button>
                        <button
                          type="button"
                          disabled={idx === displaySegments.length - 1}
                          onClick={() => handleMoveStep(idx, idx + 1)}
                          className="p-1 rounded bg-white hover:bg-zinc-200 border border-zinc-200 text-zinc-700 disabled:opacity-30 cursor-pointer"
                          title="Mover a la derecha"
                        >
                          <ArrowRight size={10} />
                        </button>
                      </div>

                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => handleAdjustStepBars(idx, -1)}
                          className="px-1 py-0.5 rounded bg-white hover:bg-zinc-200 border border-zinc-200 text-[9px] font-mono font-bold text-zinc-700 cursor-pointer"
                          title="Acortar 1 compás"
                        >
                          -1c
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAdjustStepBars(idx, 1)}
                          className="px-1 py-0.5 rounded bg-white hover:bg-zinc-200 border border-zinc-200 text-[9px] font-mono font-bold text-zinc-700 cursor-pointer"
                          title="Alargar 1 compás"
                        >
                          +1c
                        </button>
                      </div>

                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => handleToggleStepCue(idx)}
                          className={`p-1 rounded border cursor-pointer ${
                            seg.cueEnabled
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-zinc-100 text-zinc-400 border-zinc-200'
                          }`}
                          title={seg.cueEnabled ? 'Voz Guía activa' : 'Voz Guía silenciada'}
                        >
                          {seg.cueEnabled ? <Volume2 size={10} /> : <VolumeX size={10} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const reg = sourceRegions.find((r) => r.id === seg.sectionId);
                            if (reg) handleInsertStep(reg, 'after_index', idx);
                          }}
                          className="p-1 rounded bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 cursor-pointer"
                          title="Repetir este bloque inmediatamente después"
                        >
                          <Copy size={10} />
                        </button>
                        <button
                          type="button"
                          disabled={displaySegments.length <= 1}
                          onClick={() => handleRemoveStep(idx)}
                          className="p-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 disabled:opacity-30 cursor-pointer"
                          title="Quitar este paso del arreglo (no borra la sección original)"
                        >
                          <Trash2 size={10} />
                        </button>
                      </div>
                    </div>
                  </div>
                </React.Fragment>
              );
            })}
            </div>
          </div>

          {/* Paleta Rápida de Inserción (1-Clic "Antes del Final") */}
          <div className="flex items-center justify-between gap-3 pt-1.5 border-t border-zinc-200/80">
            <div className="flex items-center gap-1.5 overflow-x-auto light-stage-scrollbar pb-1.5 min-w-0 flex-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 mr-1 shrink-0">
                + Repetir antes del Final:
              </span>
              {sourceRegions.map((reg) => {
                const st = getSectionSolidStyle(reg.name);
                return (
                  <button
                    key={reg.id}
                    type="button"
                    onClick={() => handleInsertStep(reg, 'before_final')}
                    className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 transition-all cursor-pointer shrink-0 border border-transparent hover:brightness-110 ${st.bg} text-white shadow-2xs`}
                    title={`Insertar una repetición de "${reg.name}" (${reg.bars}c) justo antes del FINAL`}
                  >
                    <Plus size={10} />
                    <span>{reg.name}</span>
                    <span className="text-[9px] opacity-80 font-mono">
                      ({Math.round(reg.bars)}c)
                    </span>
                  </button>
                );
              })}
            </div>

            <span className="text-[10px] text-zinc-500 font-medium shrink-0 hidden xl:inline">
              Arrastra bloques o usa <strong>Probar</strong> en cada salto · Audio intacto
            </span>
          </div>
        </>
      )}
    </div>
  );
};

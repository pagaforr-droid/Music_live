import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  EyeOff,
  Grid,
  Layers,
  ListMusic,
  Maximize2,
  Monitor,
  Pause,
  Play,
  Power,
  Radio,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sparkles,
  Tv,
  Wifi,
  X,
  AlertTriangle,
  FlipHorizontal2,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type {
  DetectedStageDisplay,
  ManualProjectedLine,
  ProjectorCurtainMode,
  ProjectorDisplayMode,
  ProjectorDisplaySettings,
  SongLyricsReadiness,
} from '../hooks/useStageProjectorManager';

interface StageProjectorAssistantModalProps {
  isOpen: boolean;
  onClose: () => void;
  songTitle: string;
  displays: DetectedStageDisplay[];
  selectedDisplayId: string;
  setSelectedDisplayId: (id: string) => void;
  hasExternalDisplay: boolean;
  isExtendedHint: boolean;
  windowMgmtPermission: 'granted' | 'prompt' | 'denied' | 'unsupported';
  isProjectorConnected: boolean;
  isProjectorFullscreen: boolean;
  projectorResolution: string;
  isBlackout: boolean;
  curtainMode: ProjectorCurtainMode;
  isFrozen: boolean;
  displaySettings: ProjectorDisplaySettings;
  manualLine: ManualProjectedLine | null;
  lyricsReadiness: SongLyricsReadiness;
  wirelessStatus: 'off' | 'connecting' | 'ready';
  projectorError: string | null;
  detectDisplays: (fromUserGesture?: boolean) => Promise<DetectedStageDisplay[]>;
  launchOrInjectProjector: (explicitDisplayId?: string) => Promise<void>;
  closeProjector: () => Promise<void>;
  toggleBlackout: (forceNext?: boolean) => void;
  setCurtain: (mode: ProjectorCurtainMode) => void;
  toggleFreeze: (forceNext?: boolean) => void;
  updateDisplaySettings: (patch: Partial<ProjectorDisplaySettings>) => void;
  projectManualLine: (line: ManualProjectedLine | null) => void;
  clearManualLine: () => void;
  requestProjectorFullscreen: () => Promise<void>;
}

type AssistantTab = 'setup' | 'live' | 'manual' | 'wireless';

export function StageProjectorAssistantModal({
  isOpen,
  onClose,
  songTitle,
  displays,
  selectedDisplayId,
  setSelectedDisplayId,
  hasExternalDisplay,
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
}: StageProjectorAssistantModalProps) {
  const [activeTab, setActiveTab] = useState<AssistantTab>('setup');
  const [isScanning, setIsScanning] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const wasOpenRef = useRef(false);

  // Elegir la pestaña más útil únicamente al abrir el asistente (sin interrumpir mientras el usuario opera)
  useEffect(() => {
    const opening = isOpen && !wasOpenRef.current;
    wasOpenRef.current = isOpen;
    if (!opening) return;

    if (isProjectorConnected && lyricsReadiness.status === 'unplaced_only') {
      setActiveTab('manual');
    } else if (isProjectorConnected) {
      setActiveTab('live');
    } else {
      setActiveTab('setup');
    }
  }, [isOpen, isProjectorConnected, lyricsReadiness.status]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const wirelessUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/projector?wireless=1';
    return `${window.location.origin}/projector?wireless=1`;
  }, []);

  if (!isOpen) return null;

  const handleScanDisplays = async () => {
    setIsScanning(true);
    try {
      await detectDisplays(true);
    } finally {
      setIsScanning(false);
    }
  };

  const handleCopyWirelessUrl = async () => {
    try {
      await navigator.clipboard.writeText(wirelessUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {}
  };

  const manualIndex = manualLine
    ? lyricsReadiness.manualCandidates.findIndex((c) => c.id === manualLine.id)
    : -1;

  const stepPrevManual = () => {
    const list = lyricsReadiness.manualCandidates;
    if (list.length === 0) return;
    const targetIdx = manualIndex <= 0 ? 0 : manualIndex - 1;
    projectManualLine(list[targetIdx]);
  };

  const stepNextManual = () => {
    const list = lyricsReadiness.manualCandidates;
    if (list.length === 0) return;
    const targetIdx = manualIndex < 0 ? 0 : Math.min(list.length - 1, manualIndex + 1);
    projectManualLine(list[targetIdx]);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl max-h-[90vh] bg-white border border-[#B9D0EE] rounded-3xl shadow-2xl flex flex-col overflow-hidden text-zinc-900">
        {/* Header del Asistente */}
        <div className="px-6 py-4 bg-gradient-to-r from-[#DCEAFE] via-[#EAF2FE] to-[#F3F8FF] border-b border-[#C6DAF3] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[#e11d48] text-white flex items-center justify-center shadow-sm shrink-0">
              <Monitor size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-extrabold tracking-tight text-zinc-900">
                  Asistente Proyector HDMI & Escenario
                </h2>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider flex items-center gap-1.5 border ${
                    isProjectorConnected
                      ? isBlackout
                        ? 'bg-amber-100 text-amber-900 border-amber-300'
                        : 'bg-emerald-100 text-emerald-900 border-emerald-300'
                      : hasExternalDisplay
                        ? 'bg-sky-100 text-sky-900 border-sky-300'
                        : 'bg-zinc-100 text-zinc-700 border-zinc-300'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isProjectorConnected
                        ? isBlackout
                          ? 'bg-amber-500'
                          : 'bg-emerald-500 animate-pulse'
                        : hasExternalDisplay
                          ? 'bg-sky-500'
                          : 'bg-zinc-400'
                    }`}
                  />
                  {isProjectorConnected
                    ? isBlackout
                      ? 'BLACKOUT ACTIVO'
                      : `EN VIVO ${projectorResolution ? `· ${projectorResolution}` : ''}`
                    : hasExternalDisplay
                      ? 'HDMI DETECTADO'
                      : 'PENDIENTE DE CONEXIÓN'}
                </span>
              </div>
              <p className="text-xs text-zinc-600 truncate mt-0.5">
                Tema actual: <strong className="text-zinc-900">{songTitle || 'Sin tema cargado'}</strong>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isProjectorConnected && (
              <button
                type="button"
                onClick={() => toggleBlackout()}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold uppercase tracking-wider flex items-center gap-1.5 border cursor-pointer transition-all ${
                  isBlackout
                    ? 'bg-amber-500 text-slate-950 border-amber-600 shadow-sm'
                    : 'bg-white hover:bg-zinc-100 text-zinc-800 border-zinc-300'
                }`}
              >
                <EyeOff size={13} />
                <span>{isBlackout ? 'Quitar Negro' : 'Blackout'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar asistente"
              className="w-9 h-9 rounded-xl bg-white/90 hover:bg-white border border-zinc-200 text-zinc-600 hover:text-zinc-900 flex items-center justify-center cursor-pointer"
            >
              <X size={17} />
            </button>
          </div>
        </div>

        {/* Barra de Pestañas */}
        <div className="px-6 pt-3 pb-2 border-b border-zinc-200 bg-zinc-50/70 flex flex-wrap items-center gap-1.5">
          {[
            { id: 'setup' as const, label: '1 · Guía de Conexión HDMI', icon: Monitor },
            { id: 'live' as const, label: '2 · Cabina & Calibración', icon: Sliders },
            {
              id: 'manual' as const,
              label: `3 · Disparador Manual (${lyricsReadiness.manualCandidates.length})`,
              icon: ListMusic,
            },
            { id: 'wireless' as const, label: '4 · Smart TV / Tablet Wi-Fi', icon: Wifi },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border ${
                  active
                    ? 'bg-zinc-900 text-white border-zinc-900 shadow-xs'
                    : 'bg-white text-zinc-700 border-zinc-200 hover:border-zinc-400 hover:text-zinc-900'
                }`}
              >
                <Icon size={13} className={active ? 'text-[#fb7185]' : 'text-zinc-500'} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Cuerpo Scrollable */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {projectorError && (
            <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-start gap-2.5">
              <AlertTriangle size={16} className="text-rose-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Aviso de proyección</p>
                <p className="text-rose-700 mt-0.5">{projectorError}</p>
              </div>
            </div>
          )}

          {/* TAB 1: GUÍA PASO A PASO */}
          {activeTab === 'setup' && (
            <div className="space-y-5">
              {/* PASO 1 */}
              <section className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-3 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="w-7 h-7 rounded-full bg-zinc-900 text-white text-xs font-black flex items-center justify-center">
                      1
                    </span>
                    <div>
                      <h3 className="text-sm font-extrabold text-zinc-900">
                        Conecta el cable HDMI y usa modo «Extender Pantalla»
                      </h3>
                      <p className="text-xs text-zinc-500">
                        Si duplicas tu pantalla, el público verá tus controles. Con{' '}
                        <strong>Extender</strong>, tú ves la consola y el público solo las letras.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleScanDisplays()}
                    disabled={isScanning}
                    className="px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-black text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60 shadow-xs"
                  >
                    <RefreshCw size={13} className={isScanning ? 'animate-spin' : ''} />
                    <span>{isScanning ? 'Escaneando...' : 'Detectar Pantallas HDMI'}</span>
                  </button>
                </div>

                {/* Atajos Windows / Mac */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11px]">
                  <div className="px-3 py-2 rounded-xl bg-sky-50/70 border border-sky-200 text-sky-950">
                    <span className="font-extrabold">Windows:</span> Pulsa{' '}
                    <kbd className="px-1.5 py-0.5 rounded bg-white border border-sky-300 font-mono font-bold">
                      Win + P
                    </kbd>{' '}
                    y elige <strong>Extender</strong>. Luego pulsa <em>Detectar Pantallas</em>.
                  </div>
                  <div className="px-3 py-2 rounded-xl bg-indigo-50/70 border border-indigo-200 text-indigo-950">
                    <span className="font-extrabold">macOS:</span> Ajustes del Sistema → Pantallas →{' '}
                    <strong>Usar como pantalla extendida</strong>.
                  </div>
                </div>

                {windowMgmtPermission === 'denied' && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs">
                    <strong>Permiso del navegador bloqueado:</strong> Para detectar monitores
                    HDMI desde el navegador, haz clic en el icono de candado/ajustes junto a la URL
                    y permite <strong>Administración de ventanas</strong>, luego vuelve a pulsar{' '}
                    <em>Detectar Pantallas</em>.
                  </div>
                )}

                {windowMgmtPermission === 'prompt' && isExtendedHint && (
                  <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 text-xs">
                    Tu equipo reporta un escritorio extendido conectado. Haz clic en{' '}
                    <strong>«Detectar Pantallas HDMI»</strong> arriba para seleccionar directamente
                    tu proyector o pantalla LED.
                  </div>
                )}

                {/* Tarjetas de Pantallas Detectadas */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  {displays.map((d) => {
                    const selected = d.id === selectedDisplayId;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => setSelectedDisplayId(d.id)}
                        className={`text-left p-3 rounded-2xl border-2 transition-all cursor-pointer flex items-start justify-between gap-2 ${
                          selected
                            ? d.isExternal
                              ? 'border-emerald-500 bg-emerald-50/50 shadow-xs'
                              : 'border-[#e11d48] bg-rose-50/40 shadow-xs'
                            : 'border-zinc-200 hover:border-zinc-300 bg-zinc-50/50'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {d.isExternal ? (
                              <Tv size={14} className="text-emerald-600 shrink-0" />
                            ) : (
                              <Monitor size={14} className="text-zinc-500 shrink-0" />
                            )}
                            <span
                              className={`text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                                d.isExternal
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-zinc-200 text-zinc-700'
                              }`}
                            >
                              {d.isExternal ? 'Salida Externa HDMI / TV' : 'Pantalla Principal (PC)'}
                            </span>
                          </div>
                          <p className="text-xs font-bold text-zinc-900 truncate mt-1.5">{d.label}</p>
                          <p className="text-[11px] font-mono text-zinc-500 mt-0.5">
                            {d.width} × {d.height} px · Pos ({d.availLeft}, {d.availTop})
                          </p>
                        </div>
                        {selected && <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* PASO 2: DIAGNÓSTICO AUTOMÁTICO DE LETRAS */}
              <section className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-2.5 shadow-xs">
                <div className="flex items-center gap-2.5">
                  <span className="w-7 h-7 rounded-full bg-zinc-900 text-white text-xs font-black flex items-center justify-center">
                    2
                  </span>
                  <h3 className="text-sm font-extrabold text-zinc-900">
                    Diagnóstico de Letras del Tema Actual
                  </h3>
                </div>

                {lyricsReadiness.status === 'ready' ? (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
                      <span>
                        <strong>Letras listas y sincronizadas automáticamente:</strong>{' '}
                        {lyricsReadiness.syncedLines} líneas ubicadas en el tiempo
                        {lyricsReadiness.firstEntrySec !== null
                          ? ` (primera entrada aprox. ${lyricsReadiness.firstEntrySec.toFixed(1)}s)`
                          : ''}
                        .
                      </span>
                    </div>
                    {lyricsReadiness.manualCandidates.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('manual')}
                        className="text-[11px] font-bold text-emerald-800 underline cursor-pointer"
                      >
                        Ver diapositivas manuales
                      </button>
                    )}
                  </div>
                ) : lyricsReadiness.status === 'unplaced_only' ? (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs space-y-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold">
                          Este tema tiene {lyricsReadiness.unplacedLines} líneas guardadas en Bandeja,
                          pero ninguna está ubicada en la Línea de Tiempo.
                        </p>
                        <p className="text-amber-900 mt-0.5">
                          Por seguridad, TANDU evita amontonar todas las letras en 00:00. Puedes{' '}
                          <strong>proyectarlas manualmente línea por línea ahora mismo</strong> o
                          sincronizarlas con el audio en Lyric Studio.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('manual')}
                      className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] cursor-pointer"
                    >
                      Abrir Disparador Manual ({lyricsReadiness.manualCandidates.length} frases)
                    </button>
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200 text-zinc-700 text-xs">
                    Este tema aún no tiene letras cargadas. Al proyectar se mostrará el título de
                    escenario (o la cortina Logo / Blackout que elijas).
                  </div>
                )}
              </section>

              {/* PASO 3: MODO DE PANTALLA + INYECTAR */}
              <section className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-3 shadow-xs">
                <div className="flex items-center gap-2.5">
                  <span className="w-7 h-7 rounded-full bg-[#e11d48] text-white text-xs font-black flex items-center justify-center">
                    3
                  </span>
                  <div>
                    <h3 className="text-sm font-extrabold text-zinc-900">
                      Elige qué quieres mostrar en esta pantalla y Proyecta
                    </h3>
                    <p className="text-xs text-zinc-500">
                      Puedes cambiar el modo en vivo en cualquier instante sin reiniciar la ventana.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {[
                    {
                      mode: 'audience' as ProjectorDisplayMode,
                      title: 'Público / Congregación',
                      desc: 'Visuales 16:9 HD completos, tipografía escénica y fondos dinámicos sin distracciones.',
                    },
                    {
                      mode: 'stage_confidence' as ProjectorDisplayMode,
                      title: 'Confianza Músicos',
                      desc: 'Teleprompter de piso: línea actual grande + Siguiente Línea + Sección + BPM.',
                    },
                    {
                      mode: 'lower_third' as ProjectorDisplayMode,
                      title: 'OBS / Transmisión Vivo',
                      desc: 'Subtítulos en tercio inferior con fondo Chroma Verde o Transparente.',
                    },
                  ].map((item) => {
                    const active = displaySettings.displayMode === item.mode;
                    return (
                      <button
                        key={item.mode}
                        type="button"
                        onClick={() => updateDisplaySettings({ displayMode: item.mode })}
                        className={`text-left p-3 rounded-2xl border-2 transition-all cursor-pointer ${
                          active
                            ? 'border-[#e11d48] bg-rose-50/40 shadow-xs'
                            : 'border-zinc-200 hover:border-zinc-300 bg-white'
                        }`}
                      >
                        <p className="text-xs font-extrabold text-zinc-900">{item.title}</p>
                        <p className="text-[11px] text-zinc-600 mt-1 leading-relaxed">{item.desc}</p>
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => void launchOrInjectProjector()}
                    className="flex-1 min-w-[230px] py-3 px-5 rounded-2xl bg-[#e11d48] hover:bg-[#be123c] text-white text-xs font-extrabold uppercase tracking-wider flex items-center justify-center gap-2 shadow-md cursor-pointer transition-all"
                  >
                    <Maximize2 size={15} />
                    <span>
                      {isProjectorConnected
                        ? 'Actualizar / Mover a Pantalla Seleccionada'
                        : 'Proyectar en Pantalla Ahora'}
                    </span>
                  </button>

                  {isProjectorConnected && !isProjectorFullscreen && (
                    <button
                      type="button"
                      onClick={() => void requestProjectorFullscreen()}
                      className="py-3 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold uppercase tracking-wider flex items-center gap-1.5 shadow-sm cursor-pointer"
                    >
                      <Maximize2 size={14} />
                      <span>Forzar Pantalla Completa</span>
                    </button>
                  )}

                  {isProjectorConnected && (
                    <button
                      type="button"
                      onClick={() =>
                        setCurtain(curtainMode === 'test_pattern' ? 'none' : 'test_pattern')
                      }
                      className={`py-3 px-4 rounded-2xl text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 border cursor-pointer ${
                        curtainMode === 'test_pattern'
                          ? 'bg-sky-600 text-white border-sky-700'
                          : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-800 border-zinc-200'
                      }`}
                    >
                      <Grid size={14} />
                      <span>{curtainMode === 'test_pattern' ? 'Quitar Patrón' : 'Patrón 16:9'}</span>
                    </button>
                  )}

                  {isProjectorConnected && (
                    <button
                      type="button"
                      onClick={() => void closeProjector()}
                      className="py-3 px-4 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 cursor-pointer"
                    >
                      <Power size={14} />
                      <span>Cerrar Proyección</span>
                    </button>
                  )}
                </div>
              </section>
            </div>
          )}

          {/* TAB 2: CABINA EN VIVO & CALIBRACIÓN */}
          {activeTab === 'live' && (
            <div className="space-y-5">
              {/* Cortinas Escénicas Instantáneas */}
              <section className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-zinc-700">
                    Cortinas de Escenario & Control En Vivo
                  </h3>
                  <button
                    type="button"
                    onClick={() => toggleFreeze()}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border cursor-pointer ${
                      isFrozen
                        ? 'bg-sky-600 text-white border-sky-700'
                        : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-800 border-zinc-200'
                    }`}
                  >
                    {isFrozen ? <Play size={13} /> : <Pause size={13} />}
                    <span>{isFrozen ? 'Descongelar Cuadro' : 'Congelar Cuadro (Freeze)'}</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { mode: 'none' as ProjectorCurtainMode, label: 'En Vivo (Letras)', icon: Sparkles },
                    { mode: 'blackout' as ProjectorCurtainMode, label: 'Blackout (Negro)', icon: EyeOff },
                    { mode: 'standby_logo' as ProjectorCurtainMode, label: 'Logo / Espera', icon: Layers },
                    { mode: 'test_pattern' as ProjectorCurtainMode, label: 'Patrón Ajuste 16:9', icon: Grid },
                  ].map((c) => {
                    const Icon = c.icon;
                    const active = curtainMode === c.mode;
                    return (
                      <button
                        key={c.mode}
                        type="button"
                        onClick={() => setCurtain(c.mode)}
                        className={`p-3 rounded-xl border text-xs font-bold flex flex-col items-center justify-center gap-1.5 cursor-pointer transition-all ${
                          active
                            ? c.mode === 'blackout'
                              ? 'bg-amber-500 text-slate-950 border-amber-600 shadow-xs'
                              : 'bg-zinc-900 text-white border-zinc-900 shadow-xs'
                            : 'bg-zinc-50 hover:bg-zinc-100 text-zinc-700 border-zinc-200'
                        }`}
                      >
                        <Icon size={16} />
                        <span>{c.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Calibración de Sala */}
              <section className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-zinc-700">
                    Calibración de Sala (sin modificar los temas guardados)
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      updateDisplaySettings({
                        fontScale: 1,
                        verticalOffset: 0,
                        overscanMarginPct: 0,
                        mirrorHorizontal: false,
                      })
                    }
                    className="text-[11px] font-bold text-zinc-500 hover:text-zinc-900 flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw size={12} />
                    <span>Restaurar valores</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200 space-y-2">
                    <div className="flex justify-between text-xs font-bold">
                      <span>Tamaño Global de Letra</span>
                      <span className="font-mono text-[#e11d48]">
                        {Math.round(displaySettings.fontScale * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.7}
                      max={1.5}
                      step={0.05}
                      value={displaySettings.fontScale}
                      onChange={(e) =>
                        updateDisplaySettings({ fontScale: parseFloat(e.target.value) })
                      }
                      className="w-full accent-[#e11d48] cursor-pointer"
                    />
                  </div>

                  <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200 space-y-2">
                    <div className="flex justify-between text-xs font-bold">
                      <span>Altura Vertical</span>
                      <span className="font-mono text-[#e11d48]">
                        {displaySettings.verticalOffset > 0 ? '+' : ''}
                        {Math.round(displaySettings.verticalOffset * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-0.25}
                      max={0.25}
                      step={0.02}
                      value={displaySettings.verticalOffset}
                      onChange={(e) =>
                        updateDisplaySettings({ verticalOffset: parseFloat(e.target.value) })
                      }
                      className="w-full accent-[#e11d48] cursor-pointer"
                    />
                  </div>

                  <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200 space-y-2">
                    <div className="flex justify-between text-xs font-bold">
                      <span>Margen Seguro (Overscan LED)</span>
                      <span className="font-mono text-[#e11d48]">
                        {displaySettings.overscanMarginPct}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={12}
                      step={1}
                      value={displaySettings.overscanMarginPct}
                      onChange={(e) =>
                        updateDisplaySettings({ overscanMarginPct: parseInt(e.target.value, 10) })
                      }
                      className="w-full accent-[#e11d48] cursor-pointer"
                    />
                  </div>
                </div>

                {/* Opciones de visibilidad y OBS */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <label className="flex items-center justify-between p-3 rounded-xl border border-zinc-200 bg-zinc-50/70 cursor-pointer">
                    <div>
                      <p className="text-xs font-bold">Mostrar cuenta regresiva en Intro (Público)</p>
                      <p className="text-[11px] text-zinc-500">
                        Apagado mantiene la pantalla limpia para el público durante intros.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={displaySettings.showIntroCountdown}
                      onChange={(e) =>
                        updateDisplaySettings({ showIntroCountdown: e.target.checked })
                      }
                      className="w-4 h-4 accent-[#e11d48]"
                    />
                  </label>

                  <label className="flex items-center justify-between p-3 rounded-xl border border-zinc-200 bg-zinc-50/70 cursor-pointer">
                    <div>
                      <p className="text-xs font-bold">Título elegante en Pausa / Espera</p>
                      <p className="text-[11px] text-zinc-500">
                        Muestra el nombre del tema cuando no hay versos sonando.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={displaySettings.showStandbyTitle}
                      onChange={(e) =>
                        updateDisplaySettings({ showStandbyTitle: e.target.checked })
                      }
                      className="w-4 h-4 accent-[#e11d48]"
                    />
                  </label>

                  <label className="flex items-center justify-between p-3 rounded-xl border border-zinc-200 bg-zinc-50/70 cursor-pointer">
                    <div className="flex items-center gap-2">
                      <FlipHorizontal2 size={15} className="text-zinc-500 shrink-0" />
                      <div>
                        <p className="text-xs font-bold">Espejo Horizontal (Cristal Beam-Splitter)</p>
                        <p className="text-[11px] text-zinc-500">
                          Invierte el texto para teleprompters de vidrio reflejado.
                        </p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={displaySettings.mirrorHorizontal}
                      onChange={(e) =>
                        updateDisplaySettings({ mirrorHorizontal: e.target.checked })
                      }
                      className="w-4 h-4 accent-[#e11d48]"
                    />
                  </label>

                  {displaySettings.displayMode === 'lower_third' && (
                    <div className="p-3 rounded-xl border border-zinc-200 bg-zinc-50/70 flex items-center justify-between gap-2">
                      <span className="text-xs font-bold">Fondo Tercio Inferior (OBS):</span>
                      <select
                        value={displaySettings.lowerThirdBgMode}
                        onChange={(e) =>
                          updateDisplaySettings({
                            lowerThirdBgMode: e.target.value as ProjectorDisplaySettings['lowerThirdBgMode'],
                          })
                        }
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-300 bg-white text-xs font-semibold"
                      >
                        <option value="dark_pill">Pastilla Oscura + Transparente</option>
                        <option value="chroma_green">Chroma Key Verde (#00B140)</option>
                        <option value="transparent">Transparente Puro</option>
                      </select>
                    </div>
                  )}
                </div>

                {!isProjectorConnected && (
                  <button
                    type="button"
                    onClick={() => void launchOrInjectProjector()}
                    className="w-full py-2.5 rounded-xl bg-[#e11d48] hover:bg-[#be123c] text-white text-xs font-extrabold uppercase tracking-wider cursor-pointer"
                  >
                    Abrir Ventana HDMI con esta Calibración
                  </button>
                )}
              </section>
            </div>
          )}

          {/* TAB 3: DISPARADOR MANUAL (MODO DIAPOSITIVAS / TEMAS SIN SINCRONIZAR) */}
          {activeTab === 'manual' && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-zinc-900 text-white flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-extrabold uppercase tracking-widest text-rose-400">
                    {manualLine ? 'Proyectando Diapositiva Manual En Vivo' : 'Modo Línea de Tiempo Automático'}
                  </p>
                  <p className="text-sm font-bold truncate mt-1">
                    {manualLine ? manualLine.text : 'Haz clic en cualquier verso abajo para lanzarlo al instante en la pantalla.'}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={lyricsReadiness.manualCandidates.length === 0}
                    onClick={stepPrevManual}
                    className="p-2 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-40 cursor-pointer"
                    title="Frase anterior"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    type="button"
                    disabled={lyricsReadiness.manualCandidates.length === 0}
                    onClick={stepNextManual}
                    className="p-2 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-40 cursor-pointer"
                    title="Siguiente frase"
                  >
                    <ChevronRight size={16} />
                  </button>
                  {manualLine && (
                    <button
                      type="button"
                      onClick={clearManualLine}
                      className="px-3 py-2 rounded-xl bg-[#e11d48] hover:bg-[#be123c] text-xs font-extrabold uppercase tracking-wider cursor-pointer"
                    >
                      Volver a Automático
                    </button>
                  )}
                </div>
              </div>

              {lyricsReadiness.manualCandidates.length === 0 ? (
                <div className="p-8 rounded-2xl border border-dashed border-zinc-300 text-center text-xs text-zinc-500">
                  Esta canción no contiene líneas de texto cargadas todavía.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {lyricsReadiness.manualCandidates.map((cand, idx) => {
                    const isCurrent = manualLine?.id === cand.id;
                    return (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => projectManualLine(isCurrent ? null : cand)}
                        className={`text-left p-3 rounded-2xl border transition-all cursor-pointer flex items-start gap-2.5 ${
                          isCurrent
                            ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
                            : 'bg-white hover:bg-zinc-50 text-zinc-900 border-zinc-200'
                        }`}
                      >
                        <span
                          className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-md shrink-0 mt-0.5 ${
                            isCurrent ? 'bg-white/20 text-white' : 'bg-zinc-100 text-zinc-500'
                          }`}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span className="text-xs font-semibold leading-snug line-clamp-2">
                          {cand.text}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: SMART TV / IPAD INALÁMBRICO */}
          {activeTab === 'wireless' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-zinc-200 bg-white p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-2xl bg-sky-100 text-sky-700 flex items-center justify-center shrink-0">
                      <Radio size={20} />
                    </div>
                    <div>
                      <h3 className="text-sm font-extrabold text-zinc-900">
                        Proyección Inalámbrica a Smart TV / Tablet / iPad
                      </h3>
                      <p className="text-xs text-zinc-500">
                        Sincroniza letras por Wi-Fi sin cables HDMI usando TANDU Realtime.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      updateDisplaySettings({
                        wirelessBridgeEnabled: !displaySettings.wirelessBridgeEnabled,
                      })
                    }
                    className={`px-4 py-2 rounded-xl text-xs font-extrabold uppercase tracking-wider cursor-pointer transition-all ${
                      displaySettings.wirelessBridgeEnabled
                        ? 'bg-emerald-600 text-white'
                        : 'bg-zinc-900 text-white hover:bg-black'
                    }`}
                  >
                    {displaySettings.wirelessBridgeEnabled
                      ? wirelessStatus === 'ready'
                        ? 'Puente Activo ✓'
                        : 'Conectando...'
                      : 'Activar Puente Wi-Fi'}
                  </button>
                </div>

                <div className="p-3.5 rounded-2xl bg-zinc-50 border border-zinc-200 space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                    Abre esta dirección en el navegador de la Smart TV o Tablet:
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-3 py-2 rounded-xl bg-white border border-zinc-200 text-xs font-mono text-zinc-800 truncate">
                      {wirelessUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyWirelessUrl()}
                      className="px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-black text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      <Copy size={13} />
                      <span>{copiedUrl ? '¡Copiado!' : 'Copiar URL'}</span>
                    </button>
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

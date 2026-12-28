import { CheckCircle2, AlertCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentCopilotDrawer } from './components/AgentCopilotDrawer';
import { AutoSegmentPanel, type ExtractMultipartOptions } from './components/AutoSegmentPanel';
import { CalibrationStudio } from './components/CalibrationStudio';
import { DevicePanel } from './components/DevicePanel';
import { FlushMatrixModal } from './components/FlushMatrixModal';
import { PrepareSidebar } from './components/PrepareSidebar';
import { PreviewPanel } from './components/PreviewPanel';
import { TitleBar } from './components/TitleBar';
import { Viewport3D } from './components/Viewport3D';
import {
  buildOrcaProfileBundle,
  buildRealOrcaCliProfileFiles,
  computeAutoFlushMatrix,
  createDefaultFlushSettings,
  createDefaultSlotsForNozzle,
  DEFAULT_IFS_SLOTS,
  getCalibrationDefaults,
  getDefaultProcessPresetForNozzle,
  PROCESS_PRESETS,
} from './data/ad5xPresets';
import {
  buildOpenSourceLlmSystemPrompt,
  evaluatePrintWatchdog,
  runBuiltinAD5XAgent,
} from './engine/ad5xAgent';
import { buildAD5XGcode3mf, triggerDesktopOrBrowserDownload } from './engine/export3mf';
import { parseOrcaGcodeToSliceResult } from './engine/gcodeParser';
import { createCalibrationModel, createSampleModel, loadModelFromBuffer } from './engine/meshLoader';
import { analyzeModelColors, autoSegmentMesh, cleanupModelMicroIslands } from './engine/meshSegmenter';
import {
  addSurfacePegToModel,
  createPrintableDowelPinModel,
  solidifySceneModel,
  type ConnectorOptions,
  type ConnectorShape,
} from './engine/meshSolidifier';
import { evaluatePrintabilityGuard, type PrintGuardFixId } from './engine/printabilityGuard';
import { slicePlate } from './engine/slicerEngine';
import { autoArrangeModels, cutModelAtHeight, exportModelsToBinarySTL } from './engine/stlExporter';
import { exportModelsToMulticolor3MF, plateHasMulticolorPainting } from './engine/threeMfExporter';
import type {
  AD5XTelemetry,
  AgentAction,
  AgentMessage,
  AgentProviderSettings,
  AiSegmenterSettings,
  AppTab,
  BuildPlateType,
  CalibrationType,
  FirmwareMode,
  FlushSettings,
  IfsSlot,
  NozzleSize,
  PreviewColorMode,
  PrinterConnectionSettings,
  PrintJobRecord,
  ProcessSettings,
  SceneModel,
  SliceResult,
} from './types/slicer';

function buildSyncedSlots(prevSlots: IfsSlot[], colorsHex: Array<string | null>): IfsSlot[] {
  return prevSlots.map((slot, idx) =>
    colorsHex[idx]
      ? { ...slot, colorHex: colorsHex[idx]!, name: `Canal ${slot.slotId} (${colorsHex[idx]})` }
      : slot
  );
}

function prepareImportedModel(model: SceneModel, fileName: string): {
  model: SceneModel;
  openWizard: boolean;
  autoSegmented: boolean;
  colorCount: number;
  plateCount: number;
} {
  const isColoredAsset = /\.(glb|gltf|fbx)$/i.test(fileName);
  const colorInfo = analyzeModelColors(model.triangleColorsRgb);

  if (colorInfo.hasMultipleColors && model.triangleCount <= 180000) {
    const res = autoSegmentMesh(model, {
      method: 'glb_texture_colors',
      angleThresholdDeg: 32,
      targetParts: colorInfo.estimatedColors,
      maxColorsPerPlate: 4,
      minimizeSwaps: true,
    });
    return {
      model: {
        ...model,
        segmentedRegions: res.regions,
        faceSlotMap: res.faceSlotMap,
      },
      openWizard: true,
      autoSegmented: true,
      colorCount: res.regions.length,
      plateCount: res.plateSummary.length,
    };
  }

  if (colorInfo.hasMultipleColors || isColoredAsset) {
    return {
      model,
      openWizard: true,
      autoSegmented: false,
      colorCount: colorInfo.estimatedColors,
      plateCount: 0,
    };
  }

  return { model, openWizard: false, autoSegmented: false, colorCount: 0, plateCount: 0 };
}

const INITIAL_TELEMETRY: AD5XTelemetry = {
  online: true,
  printerName: 'Flashforge AD5X (Simulação Stock)',
  firmwareVersion: 'v3.1.5 Stock IFS',
  status: 'idle',
  nozzleTemp: 28.4,
  nozzleTarget: 0,
  bedTemp: 25.1,
  bedTarget: 0,
  progress: 0,
  currentLayer: 0,
  totalLayers: 0,
  currentFile: '',
  fanSpeedPercent: 0,
  ledOn: true,
  cameraStreamUrl: '',
  ifsBays: [
    { slotId: 1, loaded: true, materialName: 'HS-PLA', colorHex: '#00b36b', active: true },
    { slotId: 2, loaded: true, materialName: 'HS-PLA', colorHex: '#f1f5f9', active: false },
    { slotId: 3, loaded: true, materialName: 'PLA', colorHex: '#1f2329', active: false },
    { slotId: 4, loaded: true, materialName: 'PLA', colorHex: '#f97316', active: false },
  ],
};

export default function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<AppTab>('prepare');
  const [firmwareMode, setFirmwareMode] = useState<FirmwareMode>('stock');
  const [nozzleSize, setNozzleSize] = useState<NozzleSize>(0.25);
  const nozzleSizeRef = useRef<NozzleSize>(nozzleSize);
  nozzleSizeRef.current = nozzleSize;
  const [plateType, setPlateType] = useState<BuildPlateType>('textured_pei');
  const [slotsByNozzle, setSlotsByNozzle] = useState<Record<NozzleSize, IfsSlot[]>>(() => ({
    0.25: createDefaultSlotsForNozzle(0.25),
    0.4: DEFAULT_IFS_SLOTS.map((slot) => ({ ...slot })),
  }));
  const [processByNozzle, setProcessByNozzle] = useState<Record<NozzleSize, ProcessSettings>>(() => ({
    0.25: getDefaultProcessPresetForNozzle(0.25),
    0.4: getDefaultProcessPresetForNozzle(0.4),
  }));
  const slots = slotsByNozzle[nozzleSize];
  const process = processByNozzle[nozzleSize];
  const setSlots = useCallback(
    (updater: IfsSlot[] | ((prev: IfsSlot[]) => IfsSlot[])) => {
      const targetNozzle = nozzleSizeRef.current;
      setSlotsByNozzle((prev) => ({
        ...prev,
        [targetNozzle]:
          typeof updater === 'function' ? updater(prev[targetNozzle]) : updater,
      }));
    },
    []
  );
  const setProcess = useCallback(
    (updater: ProcessSettings | ((prev: ProcessSettings) => ProcessSettings)) => {
      const targetNozzle = nozzleSizeRef.current;
      setProcessByNozzle((prev) => ({
        ...prev,
        [targetNozzle]:
          typeof updater === 'function' ? updater(prev[targetNozzle]) : updater,
      }));
    },
    []
  );
  const [flush, setFlush] = useState<FlushSettings>(() =>
    createDefaultFlushSettings(createDefaultSlotsForNozzle(0.25), 'stock')
  );

  // Initialize build plate with 4-color AD5X Badge sample so user sees live IFS immediately
  const [models, setModels] = useState<SceneModel[]>(() => [createSampleModel('ad5x_badge_4color')]);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(() => null);
  const [undoStack, setUndoStack] = useState<SceneModel[][]>([]);
  const [redoStack, setRedoStack] = useState<SceneModel[][]>([]);
  const lastHistoryPushRef = useRef(0);

  const snapshotModels = useCallback((list: SceneModel[]): SceneModel[] => {
    return list.map((m) => ({
      ...m,
      position: [m.position[0], m.position[1], m.position[2]],
      rotation: [m.rotation[0], m.rotation[1], m.rotation[2]],
      scale: [m.scale[0], m.scale[1], m.scale[2]],
      colorBands: m.colorBands.map((b) => ({ ...b })),
      faceSlotMap: m.faceSlotMap ? { ...m.faceSlotMap } : undefined,
    }));
  }, []);

  const pushHistorySnapshot = useCallback(
    (current: SceneModel[], coalesceMs = 0) => {
      const now = performance.now();
      if (coalesceMs > 0 && now - lastHistoryPushRef.current < coalesceMs) {
        return;
      }
      lastHistoryPushRef.current = now;
      const snap = snapshotModels(current);
      setUndoStack((prev) => [...prev.slice(-19), snap]);
      setRedoStack([]);
    },
    [snapshotModels]
  );

  const [sliceResult, setSliceResult] = useState<SliceResult | null>(null);
  const [isSlicing, setIsSlicing] = useState(false);
  const [pendingGuardReslice, setPendingGuardReslice] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [previewLayer, setPreviewLayer] = useState(1);
  const [previewColorMode, setPreviewColorMode] = useState<PreviewColorMode>('filament');
  const [flushModalOpen, setFlushModalOpen] = useState(false);
  const [autoSegmentOpen, setAutoSegmentOpen] = useState(false);
  const [colorViewMode, setColorViewMode] = useState<'real_colors' | 'ifs_slots'>('real_colors');
  const [aiSegmenterSettings, setAiSegmenterSettings] = useState<AiSegmenterSettings>({
    endpointUrl: 'http://127.0.0.1:8765',
    apiKey: '',
    backend: 'auto',
  });

  // Device LAN & Telemetry State
  const [connection, setConnection] = useState<PrinterConnectionSettings>({
    protocol: 'stock_8898',
    ip: '192.168.1.58',
    port: 8898,
    serialNumber: '',
    checkCode: '',
    simulationMode: true,
    orcaCliPath: '',
    preferOrcaCli: true,
  });
  const [orcaEngine, setOrcaEngine] = useState<{
    detected: boolean;
    bundled: boolean;
    executablePath: string;
    version: string;
    label: string;
  }>({
    detected: false,
    bundled: false,
    executablePath: '',
    version: '',
    label: 'Motor Nativo BambOrca (verificando Orca C++...)',
  });
  const [useOrcaEngine, setUseOrcaEngine] = useState<boolean>(true);
  const [telemetry, setTelemetry] = useState<AD5XTelemetry>(INITIAL_TELEMETRY);
  const [statusLog, setStatusLog] = useState<string>(
    'Modo Simulação AD5X ativo. Desmarque "Modo Simulação" em Dispositivo para conectar à sua AD5X real na LAN.'
  );
  const [jobHistory, setJobHistory] = useState<PrintJobRecord[]>([]);
  const [livePolling, setLivePolling] = useState<boolean>(true);
  const [storeHydrated, setStoreHydrated] = useState<boolean>(false);

  // Open-Source AD5X Agent State
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentThinking, setAgentThinking] = useState(false);
  const [agentProvider, setAgentProvider] = useState<AgentProviderSettings>({
    provider: 'builtin',
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b',
    apiKey: '',
    watchdogEnabled: true,
    autoAnalyzeOnSlice: true,
  });
  const [agentMessages, setAgentMessages] = useState<AgentMessage[]>([
    {
      id: 'welcome_ad5x',
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      source: 'builtin_expert',
      content:
        'Olá! Sou seu **Agente Copiloto AD5X Open-Source**.\n\nCarreguei um modelo de demonstração **4 Cores IFS** na mesa 220×220 mm da Flashforge AD5X. Você também pode importar **`.glb` / `.fbx` / `.obj` / `.stl`** e clicar em **Segmentar IA** para gerar **Cor de Vértices por foto**, dividir em **Multi-Partes Multicores** (sem limite de 4 cores!) e fatiar com o **Motor Orca C++ embutido**!',
      actions: [
        {
          id: 'welcome_antipoop',
          label: 'Otimizar Purga IFS (Anti-Poop)',
          description: 'Configura Purga no Infill + Matriz Perceptual 4×4',
          kind: 'optimize_antipoop',
        },
        {
          id: 'welcome_zmod',
          label: 'Ativar Modo Z-Mod + QuickSwap-5X',
          description: 'Alterna para modo Klipper + Retract-Before-Cut 20mm + Nopoop',
          kind: 'switch_zmod_quickswap',
        },
      ],
    },
  ]);

  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const showToast = useCallback((text: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ type, text });
    window.setTimeout(() => setToast(null), 4200);
  }, []);

  // Load persisted desktop settings on startup
  useEffect(() => {
    let active = true;
    const hydrate = async () => {
      try {
        const saved = window.electronAPI?.loadLocalStore
          ? await window.electronAPI.loadLocalStore<{
              connection?: PrinterConnectionSettings;
              agentProvider?: AgentProviderSettings;
              aiSegmenterSettings?: AiSegmenterSettings;
              firmwareMode?: FirmwareMode;
              slots?: IfsSlot[];
            }>('ad5x_settings_v1')
          : JSON.parse(localStorage.getItem('ad5x_settings_v1') || 'null');
        if (active && saved) {
          if (saved.connection) setConnection((c) => ({ ...c, ...saved.connection }));
          if (saved.agentProvider) setAgentProvider((p) => ({ ...p, ...saved.agentProvider }));
          if (saved.aiSegmenterSettings) setAiSegmenterSettings((a) => ({ ...a, ...saved.aiSegmenterSettings }));
          if (saved.firmwareMode) setFirmwareMode(saved.firmwareMode);
          if (Array.isArray(saved.slots) && saved.slots.length === 4) setSlots(saved.slots);
        }
      } catch {
        // ignore corrupt store
      } finally {
        if (active) setStoreHydrated(true);
      }
    };
    void hydrate();
    return () => {
      active = false;
    };
  }, []);

  // Save settings automatically whenever user edits connection, Ollama model, AI worker, firmware, or IFS slots
  useEffect(() => {
    if (!storeHydrated) return;
    const payload = { connection, agentProvider, aiSegmenterSettings, firmwareMode, slots };
    if (window.electronAPI?.saveLocalStore) {
      void window.electronAPI.saveLocalStore('ad5x_settings_v1', payload);
    } else {
      try {
        localStorage.setItem('ad5x_settings_v1', JSON.stringify(payload));
      } catch {
        // ignore quota errors
      }
    }
  }, [storeHydrated, connection, agentProvider, aiSegmenterSettings, firmwareMode, slots]);

  // Auto-detect embedded autonomous OrcaSlicer C++ engine on startup (or custom path)
  const refreshOrcaEngine = useCallback(async (customPath?: string) => {
    if (!window.electronAPI?.detectOrcaCli) {
      setOrcaEngine({
        detected: false,
        bundled: false,
        executablePath: '',
        version: '',
        label: 'Motor Nativo BambOrca (Web/Preview)',
      });
      return;
    }
    const res = await window.electronAPI.detectOrcaCli(customPath || undefined);
    setOrcaEngine({
      detected: res.detected,
      bundled: Boolean(res.bundled),
      executablePath: res.executablePath,
      version: res.version,
      label: res.engineLabel,
    });
    if (res.detected && res.executablePath && !customPath) {
      setConnection((c) => (c.orcaCliPath ? c : { ...c, orcaCliPath: res.executablePath }));
    }
  }, []);

  useEffect(() => {
    if (!storeHydrated) return;
    void refreshOrcaEngine(connection.orcaCliPath || undefined);
  }, [storeHydrated, connection.orcaCliPath, refreshOrcaEngine]);

  // Select first model on initial mount
  useEffect(() => {
    if (!selectedModelId && models.length > 0) {
      setSelectedModelId(models[0].id);
    }
  }, [models, selectedModelId]);

  // Simulated AD5X print telemetry progression when simulation mode + printing
  useEffect(() => {
    if (!connection.simulationMode || telemetry.status !== 'printing') return;
    const timer = window.setInterval(() => {
      setTelemetry((prev) => {
        if (prev.status !== 'printing') return prev;
        const nextLayer = Math.min(prev.totalLayers, prev.currentLayer + 1);
        const pct = prev.totalLayers > 0 ? Math.round((nextLayer / prev.totalLayers) * 100) : 100;
        const done = nextLayer >= prev.totalLayers;
        return {
          ...prev,
          currentLayer: nextLayer,
          progress: pct,
          nozzleTemp: done ? 48 : prev.nozzleTarget + (Math.random() - 0.5) * 1.4,
          bedTemp: done ? 35 : prev.bedTarget + (Math.random() - 0.5) * 0.6,
          fanSpeedPercent: done ? 0 : nextLayer > 2 ? 100 : 0,
          status: done ? 'idle' : 'printing',
        };
      });
    }, 1800);
    return () => window.clearInterval(timer);
  }, [connection.simulationMode, telemetry.status]);

  // Watchdog live alerts
  const watchdogAlerts = useMemo(() => {
    if (!agentProvider.watchdogEnabled) return [];
    return evaluatePrintWatchdog({
      firmwareMode,
      nozzleSize,
      models,
      slots,
      process,
      flush,
      sliceResult,
      telemetry,
    });
  }, [agentProvider.watchdogEnabled, firmwareMode, nozzleSize, models, slots, process, flush, sliceResult, telemetry]);

  const handleToggleFirmwareMode = useCallback(() => {
    setFirmwareMode((prev) => {
      const next: FirmwareMode = prev === 'stock' ? 'zmod_quickswap' : 'stock';
      setFlush((f) => ({
        ...f,
        matrix: computeAutoFlushMatrix(slots, next),
        multiplier: next === 'zmod_quickswap' ? 0.65 : 0.8,
        retractBeforeCutMm: next === 'zmod_quickswap' ? 16 : 0,
        quickswapParallel: next === 'zmod_quickswap',
        ifsFeedSpeedMmMin: next === 'zmod_quickswap' ? 2600 : 1200,
      }));
      setConnection((c) => ({
        ...c,
        protocol: next === 'zmod_quickswap' ? 'moonraker_7125' : 'stock_8898',
        port: next === 'zmod_quickswap' ? 7125 : 8898,
      }));
      setProcess((p) => ({ ...p, enableKamp: next === 'zmod_quickswap' }));
      setTelemetry((t) =>
        connection.simulationMode
          ? {
              ...t,
              printerName:
                next === 'zmod_quickswap'
                  ? 'Flashforge AD5X (Simulação Z-Mod)'
                  : 'Flashforge AD5X (Simulação Stock)',
              firmwareVersion: next === 'zmod_quickswap' ? 'Z-Mod 1.7 + QuickSwap-5X' : 'v3.1.5 Stock IFS',
            }
          : t
      );
      showToast(
        next === 'zmod_quickswap'
          ? 'Modo Z-Mod + QuickSwap-5X ativado (Retract-Before-Cut 16mm + KAMP + Moonraker 7125)'
          : 'Modo Firmware Original Stock IFS ativado (Porta 8898 + .gcode.3mf)'
      );
      return next;
    });
  }, [slots, showToast, connection.simulationMode]);

  const handleNozzleSizeChange = useCallback(
    (next: NozzleSize) => {
      nozzleSizeRef.current = next;
      setNozzleSize(next);
      setFlush((f) => ({
        ...f,
        matrix: computeAutoFlushMatrix(slotsByNozzle[next], firmwareMode),
      }));
      showToast(`Bico ${next.toFixed(2)} mm ativado (perfis isolados de 0.25 e 0.40 mm).`);
    },
    [slotsByNozzle, firmwareMode, showToast]
  );

  const handleUpdateSlot = useCallback((toolIndex: 0 | 1 | 2 | 3, patch: Partial<IfsSlot>) => {
    setSlots((prev) => prev.map((s) => (s.toolIndex === toolIndex ? { ...s, ...patch } : s)));
  }, []);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((rPrev) => [...rPrev.slice(-19), snapshotModels(models)]);
    setModels(previous);
    setSelectedModelId((curr) =>
      curr && previous.some((m) => m.id === curr) ? curr : previous[0]?.id ?? null
    );
    setSliceResult(null);
  }, [undoStack, models, snapshotModels]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const nextState = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((uPrev) => [...uPrev.slice(-19), snapshotModels(models)]);
    setModels(nextState);
    setSelectedModelId((curr) =>
      curr && nextState.some((m) => m.id === curr) ? curr : nextState[0]?.id ?? null
    );
    setSliceResult(null);
  }, [redoStack, models, snapshotModels]);

  const handleSelectPlateGroup = useCallback(
    (plateGroup: number | 'all') => {
      if (plateGroup === 'all') {
        setModels((prev) => prev.map((m) => ({ ...m, visible: true })));
        setSliceResult(null);
        showToast('Mostrando todas as mesas / peças.');
        return;
      }
      const nextModels = models.map((m) => ({ ...m, visible: m.plateGroup === plateGroup }));
      const plateVisible = nextModels.filter((m) => m.visible);
      if (plateVisible.length === 0) return;

      setModels(nextModels);
      setSelectedModelId(plateVisible[0].id);
      setSliceResult(null);

      const slotColors: [string | null, string | null, string | null, string | null] = [
        null,
        null,
        null,
        null,
      ];
      for (const pm of plateVisible) {
        for (const reg of pm.segmentedRegions ?? []) {
          const sIdx = Math.max(0, Math.min(3, reg.assignedSlot ?? 0));
          if (!slotColors[sIdx]) {
            slotColors[sIdx] = reg.colorHex;
          }
        }
      }
      const syncedCount = slotColors.filter(Boolean).length;
      if (syncedCount > 0) {
        setSlots((prev) => buildSyncedSlots(prev, slotColors));
        setColorViewMode('ifs_slots');
        showToast(
          `Mesa ${plateGroup} isolada e ${syncedCount} ${
            syncedCount === 1 ? 'cor sincronizada' : 'cores sincronizadas'
          } nos Canais IFS!`
        );
      } else {
        showToast(`Mesa ${plateGroup} isolada (${plateVisible.length} peças).`);
      }
    },
    [models, showToast]
  );

  const handleUpdateModel = useCallback(
    (id: string, patch: Partial<SceneModel>) => {
      pushHistorySnapshot(models, 250);
      setModels((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
    },
    [models, pushHistorySnapshot]
  );

  const handleDuplicateModel = useCallback(
    (id: string) => {
      const target = models.find((m) => m.id === id);
      if (!target) return;
      pushHistorySnapshot(models);
      const clone: SceneModel = {
        ...target,
        id: `clone_${Date.now()}`,
        name: `${target.name} (Cópia)`,
        geometry: target.geometry.clone(),
        position: [Math.min(75, target.position[0] + 35), target.position[1], target.position[2]],
      };
      setModels((prev) => [...prev, clone]);
      setSelectedModelId(clone.id);
    },
    [models, pushHistorySnapshot]
  );

  const handleDeleteModel = useCallback(
    (id: string) => {
      if (!models.some((m) => m.id === id)) return;
      pushHistorySnapshot(models);
      const next = models.filter((m) => m.id !== id);
      setModels(next);
      setSelectedModelId((curr) => (curr === id ? next[0]?.id ?? null : curr));
    },
    [models, pushHistorySnapshot]
  );

  const handleAutoArrange = useCallback(() => {
    pushHistorySnapshot(models);
    setModels((prev) => autoArrangeModels(prev));
    showToast('Peças auto-organizadas na mesa 220×220 mm da AD5X.');
  }, [models, pushHistorySnapshot, showToast]);

  const handleCutModelAtZ = useCallback(
    (id: string, cutZ: number, connectorOptions?: ConnectorOptions) => {
      const target = models.find((m) => m.id === id);
      if (!target) {
        showToast('Escolha uma altura Z dentro do volume da peça para cortar.', 'err');
        return;
      }
      const split = cutModelAtHeight(target, cutZ, connectorOptions);
      if (!split) {
        showToast('Escolha uma altura Z dentro do volume da peça para cortar.', 'err');
        return;
      }
      pushHistorySnapshot(models);
      const inserted = [split.bottom, split.top, ...split.connectors];
      setModels((prev) => {
        const next = prev.flatMap((m) => (m.id === id ? inserted : [m]));
        return split.connectors.length > 0 ? autoArrangeModels(next) : next;
      });
      setSelectedModelId(split.top.id);
      setSliceResult(null);
      if (split.connectorCount > 0) {
        const kindLabel =
          connectorOptions?.kind === 'plug'
            ? 'pino(s) embutido(s)'
            : `cavilha(s) + ${split.connectorCount * 2} furo(s)`;
        showToast(`Peça cortada em Z = ${cutZ.toFixed(1)} mm com ${split.connectorCount} ${kindLabel}.`);
      } else {
        showToast(`Peça cortada em Z = ${cutZ.toFixed(1)} mm (Base + Topo gerados na mesa).`);
      }
    },
    [models, pushHistorySnapshot, showToast]
  );

  const handleAddSurfacePeg = useCallback(
    (
      id: string,
      localPoint: [number, number, number],
      localNormal: [number, number, number],
      options: { shape: ConnectorShape; diameterMm: number; heightMm: number; faceIndex?: number }
    ) => {
      const target = models.find((m) => m.id === id);
      if (!target) return;
      const updated = addSurfacePegToModel(target, localPoint, localNormal, options);
      pushHistorySnapshot(models);
      setModels((prev) => prev.map((m) => (m.id === id ? updated : m)));
      setSliceResult(null);
      showToast(
        `Pino ${options.shape === 'hex' ? 'hexagonal' : options.shape === 'square' ? 'quadrado' : 'cilíndrico'} Ø${options.diameterMm.toFixed(1)}mm adicionado à face!`
      );
    },
    [models, pushHistorySnapshot, showToast]
  );

  const handleSpawnDowelPin = useCallback(
    (options: { shape: ConnectorShape; diameterMm: number; depthMm: number; toleranceMm: number }) => {
      const dowel = createPrintableDowelPinModel({
        ...options,
        plateGroup: 1,
        slotIndex: 0,
      });
      pushHistorySnapshot(models);
      setModels((prev) => autoArrangeModels([...prev, dowel]));
      setSelectedModelId(dowel.id);
      setSliceResult(null);
      showToast(`${dowel.name} adicionada à mesa (impressão horizontal).`);
    },
    [models, pushHistorySnapshot, showToast]
  );

  const handleSolidifyModel = useCallback(
    (id: string) => {
      const target = models.find((m) => m.id === id);
      if (!target) return;
      const { model: solid, result } = solidifySceneModel(target, {
        enabled: true,
        mode: 'auto',
        wallThicknessMm: 2.4,
        groundDisconnectedComponents: true,
      });
      pushHistorySnapshot(models);
      setModels((prev) => prev.map((m) => (m.id === id ? solid : m)));
      setSliceResult(null);
      if (result.strategyUsed === 'already_solid') {
        showToast('A peça já está sólida e estanque (nenhuma alteração necessária).');
      } else {
        showToast(
          `Peça solidificada (${result.strategyUsed}): ${result.openEdgesBefore} → ${result.openEdgesAfter} bordas abertas` +
            (result.discardedComponents > 0 ? `, ${result.discardedComponents} fragmento(s) removido(s)` : '') +
            '.'
        );
      }
    },
    [models, pushHistorySnapshot, showToast]
  );

  const handleDropFiles = useCallback(
    async (files: FileList) => {
      const imported: SceneModel[] = [];
      let shouldOpenWizard = false;
      let lastPrepared: ReturnType<typeof prepareImportedModel> | null = null;
      for (const file of Array.from(files)) {
        if (!/\.(stl|obj|3mf|glb|gltf|fbx)$/i.test(file.name)) continue;
        try {
          const buf = await file.arrayBuffer();
          const rawModel = await loadModelFromBuffer(file.name, buf, 0);
          const prepared = prepareImportedModel(rawModel, file.name);
          imported.push(prepared.model);
          lastPrepared = prepared;
          if (prepared.openWizard) shouldOpenWizard = true;
        } catch (err) {
          showToast(err instanceof Error ? err.message : `Erro ao ler ${file.name}.`, 'err');
        }
      }
      if (imported.length > 0) {
        pushHistorySnapshot(models);
        setModels((prev) => autoArrangeModels([...prev, ...imported]));
        setSelectedModelId(imported[imported.length - 1].id);
        setActiveTab('prepare');
        if (shouldOpenWizard) {
          setColorViewMode('real_colors');
          setAgentOpen(false);
          setAutoSegmentOpen(true);
        }
        if (imported.length === 1 && lastPrepared?.autoSegmented) {
          showToast(
            `"${lastPrepared.model.name}" analisado: ${lastPrepared.colorCount} cores → ${lastPrepared.plateCount} ${
              lastPrepared.plateCount === 1 ? 'mesa' : 'mesas'
            } AD5X!`
          );
        } else if (imported.length === 1 && lastPrepared?.openWizard) {
          showToast(`"${lastPrepared.model.name}" importado! Assistente Multicor aberto ao lado.`);
        } else {
          showToast(
            imported.length === 1
              ? `Modelo "${imported[0].name}" importado via Arrastar & Soltar.`
              : `${imported.length} modelos importados e organizados na mesa AD5X.`
          );
        }
      }
    },
    [models, pushHistorySnapshot, showToast]
  );

  const handleSyncPlateColorsToIfs = useCallback(
    (colorsHex: Array<string | null>) => {
      const count = colorsHex.filter(Boolean).length;
      setSlots((prev) => buildSyncedSlots(prev, colorsHex));
      setColorViewMode('ifs_slots');
      showToast(`${Math.min(4, count)} cores da mesa sincronizadas nos Canais IFS C1–C4!`);
    },
    [showToast]
  );

  const handleImportModel = useCallback(async () => {
    if (window.electronAPI?.openModelDialog) {
      const file = await window.electronAPI.openModelDialog();
      if (!file) return;
      try {
        const rawModel = await loadModelFromBuffer(file.name, new Uint8Array(file.buffer).buffer, 0);
        const prepared = prepareImportedModel(rawModel, file.name);
        pushHistorySnapshot(models);
        setModels((prev) => [...prev, prepared.model]);
        setSelectedModelId(prepared.model.id);
        setActiveTab('prepare');
        if (prepared.openWizard) {
          setColorViewMode('real_colors');
          setAgentOpen(false);
          setAutoSegmentOpen(true);
        }
        if (prepared.autoSegmented) {
          showToast(
            `"${prepared.model.name}" analisado: ${prepared.colorCount} cores → ${prepared.plateCount} ${
              prepared.plateCount === 1 ? 'mesa' : 'mesas'
            } AD5X!`
          );
        } else if (prepared.openWizard) {
          showToast(`"${prepared.model.name}" importado! Assistente Multicor aberto ao lado.`);
        } else {
          showToast(`Modelo "${prepared.model.name}" importado para a mesa 220×220 mm.`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Erro ao importar modelo.', 'err');
      }
    } else {
      fileInputRef.current?.click();
    }
  }, [models, pushHistorySnapshot, showToast]);

  const handleBrowserFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const rawModel = await loadModelFromBuffer(file.name, buf, 0);
      const prepared = prepareImportedModel(rawModel, file.name);
      pushHistorySnapshot(models);
      setModels((prev) => [...prev, prepared.model]);
      setSelectedModelId(prepared.model.id);
      setActiveTab('prepare');
      if (prepared.openWizard) {
        setColorViewMode('real_colors');
        setAgentOpen(false);
        setAutoSegmentOpen(true);
      }
      if (prepared.autoSegmented) {
        showToast(
          `"${prepared.model.name}" analisado: ${prepared.colorCount} cores → ${prepared.plateCount} ${
            prepared.plateCount === 1 ? 'mesa' : 'mesas'
          } AD5X!`
        );
      } else if (prepared.openWizard) {
        showToast(`"${prepared.model.name}" importado! Assistente Multicor aberto ao lado.`);
      } else {
        showToast(`Modelo "${prepared.model.name}" importado para a mesa AD5X.`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao ler arquivo 3D.', 'err');
    } finally {
      e.target.value = '';
    }
  };

  const handleAddSampleModel = useCallback(
    (preset: 'ad5x_badge_4color' | 'calibration_cube' | 'benchy_block' | 'ifs_keychain') => {
      const sample = createSampleModel(preset);
      setModels([sample]);
      setSelectedModelId(sample.id);
      setSliceResult(null);
      setActiveTab('prepare');
      showToast(`Modelo "${sample.name}" carregado na mesa AD5X.`);
    },
    [showToast]
  );

  const handleInstallOrcaProfiles = useCallback(async () => {
    if (!window.electronAPI?.installOrcaProfiles) {
      showToast('Instalação automática de perfis exige o app desktop Windows (.exe).', 'err');
      return;
    }
    const built = buildRealOrcaCliProfileFiles({
      nozzleSize,
      plateType,
      firmwareMode,
      process,
      slots,
      flush,
    });
    const res = await window.electronAPI.installOrcaProfiles({
      machines: [{ fileName: built.machineFileName, content: built.machineJson }],
      processes: [{ fileName: built.processFileName, content: built.processJson }],
      filaments: built.filamentJsons.map((content, i) => ({
        fileName: `BambOrca_AD5X_C${i + 1}_${slots[i]?.material ?? 'PLA'}.json`,
        content,
      })),
    });
    if (res.ok) {
      showToast(`${res.installedCount} perfis AD5X instalados em ${res.targetDir}!`);
    } else {
      showToast(res.error ?? 'Erro ao instalar perfis no OrcaSlicer.', 'err');
    }
  }, [nozzleSize, plateType, firmwareMode, process, slots, flush, showToast]);

  const runSlice = useCallback(
    async (overrideModels?: SceneModel[], overrideSlots?: IfsSlot[]) => {
      const targetModels = overrideModels ?? models;
      const targetSlots = overrideSlots ?? slots;
      const visibleModels = targetModels.filter((m) => m.visible);
      if (visibleModels.length === 0) {
        showToast('Adicione pelo menos um modelo visível na mesa antes de fatiar.', 'err');
        return;
      }

      setIsSlicing(true);
      await new Promise((r) => window.setTimeout(r, 25));

      try {
        const isCalibrationPlate = visibleModels.some((m) => Boolean(m.calibrationMeta));
        const shouldUseOrcaCpp =
          !isCalibrationPlate &&
          useOrcaEngine &&
          orcaEngine.detected &&
          Boolean(orcaEngine.executablePath) &&
          Boolean(window.electronAPI?.sliceWithOrcaCli);

        let result: SliceResult | null = null;
        let usedOrcaCpp = false;

        if (shouldUseOrcaCpp && window.electronAPI?.sliceWithOrcaCli) {
          const isMulticolor = plateHasMulticolorPainting(visibleModels);
          const modelBytes = isMulticolor
            ? await exportModelsToMulticolor3MF(visibleModels, targetSlots)
            : exportModelsToBinarySTL(visibleModels, { centerOffsetMm: [110, 110] });
          const modelFileName = isMulticolor ? 'bamborca_plate.3mf' : 'bamborca_plate.stl';

          const profileFiles = buildRealOrcaCliProfileFiles({
            nozzleSize,
            plateType,
            firmwareMode,
            process,
            slots: targetSlots,
            flush,
          });
          const orcaRes = await window.electronAPI.sliceWithOrcaCli({
            executablePath: orcaEngine.executablePath,
            modelBytes,
            modelFileName,
            machineJson: profileFiles.machineJson,
            processJson: profileFiles.processJson,
            filamentJsons: profileFiles.filamentJsons,
            filamentColors: profileFiles.filamentColors,
            bedTypeName: profileFiles.bedTypeName,
          });

          if (orcaRes.ok && orcaRes.gcode) {
            result = parseOrcaGcodeToSliceResult({
              gcode: orcaRes.gcode,
              orca3mfBytes: orcaRes.threeMfBytes,
              slots: targetSlots,
              process,
              flush,
              nozzleSize,
              firmwareMode,
            });
            usedOrcaCpp = true;
          } else {
            showToast(
              `Motor Orca C++ retornou aviso (${(orcaRes.error ?? 'fallback').slice(0, 90)}). Usando motor nativo...`,
              'err'
            );
          }
        }

        if (!result) {
          result = slicePlate({
            models: targetModels,
            slots: targetSlots,
            process,
            flush,
            nozzleSize,
            plateType,
            firmwareMode,
          });
        }

        setSliceResult(result);
        setPreviewLayer(result.totalLayers);
        setActiveTab('preview');
        showToast(
          usedOrcaCpp
            ? `Fatiado com Motor Orca C++ (${result.totalLayers} camadas • ${result.totalWeightGrams}g • Arachne/Árvore real)`
            : `Fatiado em ${result.totalLayers} camadas • ${result.totalWeightGrams}g • Economia Anti-Poop: ${result.savedPurgeGrams}g`
        );

        if (agentProvider.autoAnalyzeOnSlice) {
          const audit = runBuiltinAD5XAgent('Analisar meu fatiamento atual', {
            firmwareMode,
            nozzleSize,
            models: targetModels,
            slots: targetSlots,
            process,
            flush,
            sliceResult: result,
            telemetry,
          });
          setAgentMessages((prev) => [
            ...prev,
            {
              id: `audit_${Date.now()}`,
              role: 'assistant',
              timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
              source: 'builtin_expert',
              content: audit.reply,
              actions: audit.actions,
            },
          ]);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Falha ao fatiar mesa.', 'err');
      } finally {
        setIsSlicing(false);
      }
    },
    [
      models,
      slots,
      process,
      flush,
      nozzleSize,
      plateType,
      firmwareMode,
      useOrcaEngine,
      orcaEngine,
      agentProvider.autoAnalyzeOnSlice,
      telemetry,
      showToast,
    ]
  );

  const handleExtractMultipart = useCallback(
    (
      sourceModelId: string,
      newParts: SceneModel[],
      modeLabel: string,
      options?: ExtractMultipartOptions
    ) => {
      let preparedParts = newParts;
      if (options?.isolateFirstPlate && newParts.length > 1) {
        const hasPlate1 = newParts.some((p, idx) => (p.plateGroup ?? idx + 1) === 1);
        preparedParts = newParts.map((p, idx) => ({
          ...p,
          visible: hasPlate1 ? (p.plateGroup ?? idx + 1) === 1 : idx === 0,
        }));
      }

      const nextModels = [...models.filter((m) => m.id !== sourceModelId), ...preparedParts];
      const nextSlots = options?.syncColorsHex?.length
        ? buildSyncedSlots(slots, options.syncColorsHex)
        : slots;
      const firstVisible = preparedParts.find((p) => p.visible) ?? preparedParts[0];

      pushHistorySnapshot(models);
      setModels(nextModels);
      if (firstVisible) setSelectedModelId(firstVisible.id);
      setSliceResult(null);
      setAutoSegmentOpen(false);
      if (options?.syncColorsHex?.length) {
        setSlots(nextSlots);
        setColorViewMode('ifs_slots');
      }

      if (options?.sliceAfter) {
        showToast(
          `${preparedParts.length} peças geradas! Fatiando Mesa 1 (ative as demais pelo olho em Objetos na Mesa).`
        );
        void runSlice(nextModels, nextSlots);
      } else {
        showToast(`${preparedParts.length} peças criadas (${modeLabel}) e organizadas na mesa AD5X!`);
      }
    },
    [models, slots, pushHistorySnapshot, runSlice, showToast]
  );

  const handleSyncAndSliceCurrent = useCallback(
    (colorsHex: Array<string | null>) => {
      const nextSlots = colorsHex.some(Boolean) ? buildSyncedSlots(slots, colorsHex) : slots;
      if (colorsHex.some(Boolean)) {
        setSlots(nextSlots);
        setColorViewMode('ifs_slots');
      }
      setAutoSegmentOpen(false);
      void runSlice(models, nextSlots);
    },
    [models, slots, runSlice]
  );

  const handleGenerateCalibration = useCallback(
    (
      type: CalibrationType,
      params: {
        startValue: number;
        endValue: number;
        stepValue: number;
        slotIndex: 0 | 1 | 2 | 3;
        secondarySlotIndex?: 0 | 1 | 2 | 3;
      }
    ) => {
      const calibModel = createCalibrationModel(type, params);
      const nextModels = [calibModel];
      setModels(nextModels);
      setSelectedModelId(calibModel.id);
      void runSlice(nextModels);
    },
    [runSlice]
  );

  const handleExport3mf = useCallback(async () => {
    if (!sliceResult) return;
    setExportBusy(true);
    try {
      const jobName = (models.find((m) => m.visible)?.name || models[0]?.name || 'ad5x_plate').replace(
        /[^a-zA-Z0-9_-]/g,
        '_'
      );
      const bytes =
        sliceResult.orca3mfBytes ??
        (await buildAD5XGcode3mf({
          result: sliceResult,
          slots,
          process,
          flush,
          nozzleSize,
          firmwareMode,
          jobName,
        }));
      const res = await triggerDesktopOrBrowserDownload({
        fileName: `${jobName}_AD5X.gcode.3mf`,
        data: bytes,
        filters: [{ name: 'Flashforge AD5X 3MF (.gcode.3mf)', extensions: ['3mf'] }],
      });
      if (res.saved) {
        showToast(
          sliceResult.orca3mfBytes
            ? `Arquivo .gcode.3mf oficial do Motor Orca C++ salvo (${res.filePath ?? 'Downloads'})!`
            : `Arquivo .gcode.3mf salvo (${res.filePath ?? 'Downloads'}). Pronto para remapeamento IFS na AD5X!`
        );
      }
    } finally {
      setExportBusy(false);
    }
  }, [sliceResult, models, slots, process, flush, nozzleSize, firmwareMode, showToast]);

  const handleExportGcode = useCallback(async () => {
    if (!sliceResult) return;
    setExportBusy(true);
    try {
      const jobName = (models.find((m) => m.visible)?.name || models[0]?.name || 'ad5x_plate').replace(
        /[^a-zA-Z0-9_-]/g,
        '_'
      );
      const res = await triggerDesktopOrBrowserDownload({
        fileName: `${jobName}_AD5X.gcode`,
        data: sliceResult.gcode,
        filters: [{ name: 'G-code Flashforge AD5X (.gcode)', extensions: ['gcode'] }],
      });
      if (res.saved) showToast(`G-code exportado (${sliceResult.gcodeLines} linhas).`);
    } finally {
      setExportBusy(false);
    }
  }, [sliceResult, models, showToast]);

  const handleExportOrcaProfile = useCallback(async () => {
    const bundle = buildOrcaProfileBundle(nozzleSize, firmwareMode, process, slots, flush);
    const res = await triggerDesktopOrBrowserDownload({
      fileName: `FF_AD5X_BambOrca_${firmwareMode}_Profile.json`,
      data: JSON.stringify(bundle, null, 2),
      filters: [{ name: 'OrcaSlicer JSON Profile (.json)', extensions: ['json'] }],
    });
    if (res.saved) showToast('Bundle de perfis OrcaSlicer / AD5X exportado!');
  }, [nozzleSize, firmwareMode, process, slots, flush, showToast]);

  const handleRefreshTelemetry = useCallback(async () => {
    if (connection.simulationMode) {
      setTelemetry((prev) => ({
        ...prev,
        online: true,
        printerName:
          firmwareMode === 'zmod_quickswap'
            ? 'Flashforge AD5X (Simulação Z-Mod)'
            : 'Flashforge AD5X (Simulação Stock)',
        firmwareVersion: firmwareMode === 'zmod_quickswap' ? 'Z-Mod 1.7 + QuickSwap-5X' : 'v3.1.5 Stock IFS',
        ifsBays: slots.map((s, i) => ({
          slotId: s.slotId,
          loaded: true,
          materialName: s.material,
          colorHex: s.colorHex,
          active: i === 0,
        })),
      }));
      setStatusLog('Simulação AD5X sincronizada com seus 4 canais IFS.');
      return;
    }

    if (!window.electronAPI) {
      setStatusLog('Conexão LAN direta exige o app desktop Electron (sem bloqueio CORS do navegador).');
      return;
    }

    if (connection.protocol === 'moonraker_7125') {
      const res = await window.electronAPI.getMoonrakerDetail(connection.ip, connection.port);
      if (res.ok && res.data) {
        setTelemetry(res.data);
        setStatusLog(`Conectado ao Z-Mod/Moonraker em ${connection.ip}:${connection.port}.`);
      } else {
        setTelemetry((prev) => ({ ...prev, online: false, status: 'offline' }));
        setStatusLog(`Erro Moonraker: ${res.error ?? 'Sem resposta'}`);
      }
    } else {
      const res = await window.electronAPI.getAD5XDetail({
        ip: connection.ip,
        port: connection.port,
        serialNumber: connection.serialNumber,
        checkCode: connection.checkCode,
      });
      if (res.ok && res.data) {
        setTelemetry(res.data);
        setStatusLog(
          `Conectado à AD5X Stock (${connection.ip}:${connection.port || 8898}) • Atualizado às ${new Date().toLocaleTimeString('pt-BR')}`
        );
      } else {
        // Fallback to TCP 8899 when Stock LAN HTTP is closed
        const tcpRes = await window.electronAPI.getTcp8899Telemetry(connection.ip);
        if (tcpRes.ok && tcpRes.data) {
          setTelemetry(tcpRes.data);
          setStatusLog(`Conectado via fallback TCP 8899 (${connection.ip}). Ative Modo LAN p/ porta 8898 ou instale Z-Mod (:7125).`);
        } else {
          setTelemetry((prev) => ({ ...prev, online: false, status: 'offline' }));
          setStatusLog(`Erro AD5X Stock: ${res.error ?? 'Verifique IP, Serial e Check Code'}`);
        }
      }
    }
  }, [connection, firmwareMode, slots]);

  // Reliable 3-second real-time LAN telemetry polling (never gets stuck showing "idle" while printing!)
  useEffect(() => {
    if (!livePolling || connection.simulationMode || !window.electronAPI || !connection.ip) return;
    const timer = window.setInterval(() => {
      void handleRefreshTelemetry();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [livePolling, connection.simulationMode, connection.ip, handleRefreshTelemetry]);

  const handleSendMoonrakerMacro = useCallback(
    async (script: string) => {
      if (connection.simulationMode) {
        setStatusLog(`[Simulação ${connection.protocol === 'moonraker_7125' ? 'Z-Mod' : 'TCP 8899'}] Comando executado: ${script}`);
        showToast(`Comando simulado: ${script}`);
        return;
      }
      if (!window.electronAPI) return;
      if (connection.protocol === 'stock_8898') {
        const res = await window.electronAPI.sendTcp8899Gcode(connection.ip, script);
        setStatusLog(res.message);
        showToast(res.message.slice(0, 90), res.ok ? 'ok' : 'err');
      } else {
        const res = await window.electronAPI.sendMoonrakerGcode(connection.ip, script, connection.port || 7125);
        setStatusLog(res.message);
        showToast(res.message, res.ok ? 'ok' : 'err');
      }
    },
    [connection, showToast]
  );

  const handleSetTemperature = useCallback(
    async (targets: { nozzle?: number; bed?: number }) => {
      if (connection.simulationMode) {
        setTelemetry((prev) => ({
          ...prev,
          nozzleTarget: targets.nozzle ?? prev.nozzleTarget,
          bedTarget: targets.bed ?? prev.bedTarget,
          status: (targets.nozzle ?? 0) > 0 || (targets.bed ?? 0) > 0 ? 'heating' : prev.status === 'heating' ? 'idle' : prev.status,
        }));
        const msg = `[Simulação] Temp ajustada: Bico ${targets.nozzle ?? '—'}°C / Mesa ${targets.bed ?? '—'}°C`;
        setStatusLog(msg);
        showToast(msg);
        return;
      }
      if (!window.electronAPI) return;
      if (connection.protocol === 'moonraker_7125') {
        const cmds: string[] = [];
        if (targets.nozzle !== undefined) cmds.push(`M104 S${Math.max(0, Math.round(targets.nozzle))}`);
        if (targets.bed !== undefined) cmds.push(`M140 S${Math.max(0, Math.round(targets.bed))}`);
        const res = await window.electronAPI.sendMoonrakerGcode(
          connection.ip,
          cmds.join('\n'),
          connection.port || 7125
        );
        setStatusLog(res.message);
        showToast(res.message, res.ok ? 'ok' : 'err');
      } else {
        const res = await window.electronAPI.setAD5XTemperature(
          {
            ip: connection.ip,
            port: connection.port,
            serialNumber: connection.serialNumber,
            checkCode: connection.checkCode,
          },
          targets
        );
        setStatusLog(res.message);
        showToast(res.message, res.ok ? 'ok' : 'err');
      }
    },
    [connection, showToast]
  );

  const handleHomeAxes = useCallback(async () => {
    if (connection.simulationMode) {
      setStatusLog('[Simulação] Home (G28) concluído.');
      showToast('Home (G28) simulado!');
      return;
    }
    if (!window.electronAPI) return;
    if (connection.protocol === 'moonraker_7125') {
      const res = await window.electronAPI.sendMoonrakerGcode(connection.ip, 'G28', connection.port || 7125);
      setStatusLog(res.message);
      showToast(res.message, res.ok ? 'ok' : 'err');
    } else {
      const res = await window.electronAPI.homeAD5X({
        ip: connection.ip,
        port: connection.port,
        serialNumber: connection.serialNumber,
        checkCode: connection.checkCode,
      });
      setStatusLog(res.message);
      showToast(res.message, res.ok ? 'ok' : 'err');
    }
  }, [connection, showToast]);

  const handleIfsBayAction = useCallback(
    async (action: 'load' | 'unload' | 'cancel', slotId: 1 | 2 | 3 | 4) => {
      if (connection.simulationMode) {
        setTelemetry((prev) => ({
          ...prev,
          ifsBays: prev.ifsBays.map((b) => ({
            ...b,
            active: action === 'load' ? b.slotId === slotId : action === 'unload' && b.slotId === slotId ? false : b.active,
          })),
        }));
        const msg = `[Simulação] IFS Bay ${slotId}: ${action}`;
        setStatusLog(msg);
        showToast(msg);
        return;
      }
      if (!window.electronAPI) return;
      if (connection.protocol === 'moonraker_7125') {
        const script =
          action === 'load' ? `COLOR INDEX=${slotId - 1}` : action === 'unload' ? 'CUT_FILAMENT' : 'CANCEL_PRINT';
        const res = await window.electronAPI.sendMoonrakerGcode(connection.ip, script, connection.port || 7125);
        setStatusLog(res.message);
        showToast(res.message, res.ok ? 'ok' : 'err');
      } else {
        const res = await window.electronAPI.controlAD5XIfs(
          {
            ip: connection.ip,
            port: connection.port,
            serialNumber: connection.serialNumber,
            checkCode: connection.checkCode,
          },
          action,
          slotId
        );
        setStatusLog(res.message);
        showToast(res.message, res.ok ? 'ok' : 'err');
      }
    },
    [connection, showToast]
  );

  const handleSyncIfsFromPrinter = useCallback(() => {
    const knownMats = new Set<string>(['PLA', 'HS-PLA', 'PLA-Silk', 'PLA-CF', 'PETG', 'TPU-64D', 'ABS', 'ASA']);
    setSlots((prev) =>
      prev.map((slot) => {
        const bay = telemetry.ifsBays.find((b) => b.slotId === slot.slotId);
        if (!bay || !bay.loaded) return slot;
        const normalizedMat = knownMats.has(bay.materialName)
          ? (bay.materialName as IfsSlot['material'])
          : slot.material;
        return {
          ...slot,
          colorHex: bay.colorHex || slot.colorHex,
          material: normalizedMat,
          name: `Bay ${bay.slotId} (${bay.materialName})`,
        };
      })
    );
    showToast('Canais IFS C1–C4 sincronizados com as baias físicas da AD5X!');
  }, [telemetry.ifsBays, showToast]);

  const handleAnalyzeCameraSnapshot = useCallback(
    async (base64Jpeg: string, modeLabel: string): Promise<string> => {
      const prompt = `Analise esta imagem ao vivo capturada via ${modeLabel} da minha impressora 3D Flashforge AD5X (Status: ${telemetry.status}, Camada ${telemetry.currentLayer}/${telemetry.totalLayers}, Bico ${telemetry.nozzleTemp.toFixed(1)}°C, Mesa ${telemetry.bedTemp.toFixed(1)}°C).
Verifique de forma objetiva em Português:
1) Há sinais de espaguete, falha de extrusão ou deslocamento de camada?
2) Há descolamento na mesa (warping) ou bolha/acúmulo no bico?
3) Se visível, como está a qualidade da 1ª camada ou transição de cor IFS?
Responda com um veredito curto: [OK], [ATENÇÃO] ou [PAUSAR IMPRESSÃO] + explicação prática.`;

      if (agentProvider.provider !== 'builtin' && window.electronAPI?.chatLocalLlm) {
        const res = await window.electronAPI.chatLocalLlm(agentProvider, [
          {
            role: 'system',
            content:
              'Você é um inspetor de visão computacional especialista em impressão 3D FDM para Flashforge AD5X. Seja direto, técnico e confiável.',
          },
          { role: 'user', content: prompt, images: [base64Jpeg] },
        ]);
        if (res.ok && res.reply) {
          const replyText = res.reply;
          setAgentMessages((prev) => [
            ...prev,
            {
              id: `vis_${Date.now()}`,
              role: 'assistant',
              timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
              source: agentProvider.provider === 'ollama' ? 'ollama' : 'openai_compatible',
              content: `**Inspeção Visual (${modeLabel}):**\n${replyText}`,
              actions:
                replyText.toUpperCase().includes('PAUSAR') || replyText.toUpperCase().includes('ESPAGUETE')
                  ? [
                      {
                        id: `pause_vis_${Date.now()}`,
                        label: 'Pausar AD5X Imediatamente',
                        description: 'Possível falha visual detectada pela IA',
                        kind: 'pause_printer',
                      },
                    ]
                  : undefined,
            },
          ]);
          return replyText;
        }
        return `Não foi possível rodar visão no modelo "${agentProvider.model}" (${res.error ?? 'verifique se o modelo escolhido no Ollama suporta imagem, ex: Gemma4 / Qwen3.5 / LLaVA'}).`;
      }

      const hint =
        'Selecione **Ollama Local** na aba "Motor IA" do Agente AD5X à direita e escolha um modelo com visão (como seu `Gemma4-12B-QAT` ou `Qwen3.5-9B`) para analisar os frames da câmera automaticamente!';
      setAgentMessages((prev) => [
        ...prev,
        {
          id: `vis_hint_${Date.now()}`,
          role: 'assistant',
          timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
          source: 'builtin_expert',
          content: hint,
        },
      ]);
      return 'Snapshot capturado! Ative Ollama Local na aba Motor IA do Agente (ex: Gemma4-12B-QAT) para diagnóstico visual automático.';
    },
    [agentProvider, telemetry]
  );

  const handleSendControl = useCallback(
    async (cmd: 'pause' | 'resume' | 'cancel' | 'led_on' | 'led_off') => {
      if (connection.simulationMode) {
        setTelemetry((prev) => ({
          ...prev,
          status:
            cmd === 'pause'
              ? 'paused'
              : cmd === 'resume'
                ? 'printing'
                : cmd === 'cancel'
                  ? 'idle'
                  : prev.status,
          ledOn: cmd === 'led_on' ? true : cmd === 'led_off' ? false : prev.ledOn,
        }));
        setStatusLog(`Comando "${cmd}" aplicado no Modo Simulação AD5X.`);
        return;
      }
      if (!window.electronAPI) return;
      if (connection.protocol === 'moonraker_7125') {
        const macroMap = {
          pause: 'PAUSE',
          resume: 'RESUME',
          cancel: 'CANCEL_PRINT',
          led_on: 'LED_ON',
          led_off: 'LED_OFF',
        };
        const res = await window.electronAPI.sendMoonrakerGcode(
          connection.ip,
          macroMap[cmd],
          connection.port
        );
        setStatusLog(res.message);
      } else {
        const res = await window.electronAPI.sendAD5XControl(
          {
            ip: connection.ip,
            port: connection.port,
            serialNumber: connection.serialNumber,
            checkCode: connection.checkCode,
          },
          cmd
        );
        setStatusLog(res.message);
      }
    },
    [connection]
  );

  const handleSendSlicedPrint = useCallback(
    async (slotMap: Record<number, number>, printNow: boolean) => {
      if (!sliceResult) {
        showToast('Fatie a mesa antes de enviar para a AD5X.', 'err');
        return;
      }

      const jobName = `${(models.find((m) => m.visible)?.name || models[0]?.name || 'ad5x_job').replace(
        /[^a-zA-Z0-9_-]/g,
        '_'
      )}.gcode.3mf`;
      const bytes =
        sliceResult.orca3mfBytes ??
        (await buildAD5XGcode3mf({
          result: sliceResult,
          slots,
          process,
          flush,
          nozzleSize,
          firmwareMode,
          jobName,
        }));

      const primarySlot = slots[sliceResult.usedSlots[0] ?? 0] ?? slots[0];
      const recordJob = (status: PrintJobRecord['status']) => {
        setJobHistory((prev) => [
          {
            id: `job_${Date.now()}`,
            fileName: jobName,
            startedAt: new Date().toLocaleTimeString('pt-BR'),
            firmwareMode,
            status,
            weightGrams: sliceResult.totalWeightGrams,
            savedPurgeGrams: sliceResult.savedPurgeGrams,
            filamentChanges: sliceResult.filamentChanges,
            durationLabel: `${Math.round(sliceResult.estimatedTimeSeconds / 60)} min`,
          },
          ...prev,
        ]);
      };

      if (connection.simulationMode || !window.electronAPI) {
        setTelemetry((prev) => ({
          ...prev,
          online: true,
          status: printNow ? 'printing' : 'idle',
          currentFile: jobName,
          nozzleTarget: printNow ? primarySlot.nozzleTemp : 0,
          nozzleTemp: printNow ? primarySlot.nozzleTemp - 1.5 : prev.nozzleTemp,
          bedTarget: printNow ? primarySlot.bedTemp : 0,
          bedTemp: printNow ? primarySlot.bedTemp - 0.5 : prev.bedTemp,
          currentLayer: printNow ? 1 : 0,
          totalLayers: sliceResult.totalLayers,
          progress: printNow ? 2 : 0,
          fanSpeedPercent: 0,
        }));
        recordJob(printNow ? 'printing' : 'completed');
        setActiveTab('device');
        setStatusLog(
          printNow
            ? `[Simulação] "${jobName}" enviado e iniciado com mapeamento IFS (${sliceResult.usedSlots.length} canais). Watchdog monitorando!`
            : `[Simulação] "${jobName}" salvo na memória da AD5X.`
        );
        showToast(printNow ? 'Impressão iniciada na AD5X (Watchdog ativo)!' : 'Arquivo enviado à AD5X!');
        return;
      }

      if (connection.protocol === 'moonraker_7125') {
        const res = await window.electronAPI.uploadMoonrakerFile({
          ip: connection.ip,
          port: connection.port,
          fileName: jobName,
          fileBytes: bytes,
          printNow,
        });
        setStatusLog(res.message);
        showToast(res.message, res.ok ? 'ok' : 'err');
        if (res.ok) {
          recordJob(printNow ? 'printing' : 'completed');
          setActiveTab('device');
          void handleRefreshTelemetry();
        }
      } else {
        const materialMappings = sliceResult.usedSlots.map((toolIdx) => {
          const s = slots[toolIdx];
          const targetBay = slotMap[toolIdx] ?? toolIdx + 1;
          const bay = telemetry.ifsBays.find((b) => b.slotId === targetBay);
          return {
            toolId: toolIdx,
            slotId: targetBay,
            materialName: s.material,
            toolMaterialColor: s.colorHex,
            slotMaterialColor: bay?.colorHex ?? s.colorHex,
          };
        });
        const res = await window.electronAPI.uploadAndPrintAD5X({
          config: {
            ip: connection.ip,
            port: connection.port,
            serialNumber: connection.serialNumber,
            checkCode: connection.checkCode,
          },
          fileName: jobName,
          fileBytes: bytes,
          printNow,
          levelingBeforePrint: process.levelingBeforePrint,
          flowCalibration: process.flowCalibrationOnStart,
          useMatlStation: sliceResult.usedSlots.length > 0,
          gcodeToolCnt: sliceResult.usedSlots.length,
          materialMappings,
        });
        setStatusLog(res.message);
        showToast(res.message, res.ok ? 'ok' : 'err');
        if (res.ok) {
          recordJob(printNow ? 'printing' : 'completed');
          setActiveTab('device');
          void handleRefreshTelemetry();
        }
      }
    },
    [
      sliceResult,
      models,
      slots,
      process,
      flush,
      nozzleSize,
      firmwareMode,
      connection,
      telemetry.ifsBays,
      handleRefreshTelemetry,
      showToast,
    ]
  );

  const printGuardReport = useMemo(
    () =>
      evaluatePrintabilityGuard({
        models,
        process,
        slots,
        flush,
        sliceResult,
        nozzleSize,
        telemetry,
        isOnline: telemetry.online && !connection.simulationMode,
      }),
    [models, process, slots, flush, sliceResult, nozzleSize, telemetry, connection.simulationMode]
  );

  const handleApplyGuardFix = useCallback(
    (fixId: PrintGuardFixId) => {
      switch (fixId) {
        case 'drop_to_bed':
          setModels((prev) =>
            prev.map((m) => (m.visible ? { ...m, position: [m.position[0], m.position[1], 0] } : m))
          );
          showToast('Peças apoiadas em Z=0 na mesa PEI! Clique em "Fatiar Mesa" para atualizar o G-code.');
          break;
        case 'enable_brim':
          setProcess((p) => ({ ...p, brimType: 'outer_only', brimWidth: Math.max(6, p.brimWidth) }));
          showToast('Brim externo 6 mm ativado para máxima adesão na PEI!');
          break;
        case 'enable_tree_support':
          setProcess((p) => ({
            ...p,
            enableSupport: true,
            supportType: 'tree',
            supportStyle: 'tree_organic',
            supportOnBuildPlateOnly: true,
          }));
          showToast('Suporte Árvore Orgânico ativado (apenas na mesa PEI)!');
          break;
        case 'auto_arrange':
          setModels((prev) => autoArrangeModels(prev));
          showToast('Peças reorganizadas dentro do volume 220×220×220 mm da AD5X!');
          break;
        case 'enable_prime_tower':
          setFlush((f) => ({ ...f, enablePrimeTower: true, primeTowerWidth: Math.max(30, f.primeTowerWidth) }));
          showToast('Torre de Prime ativada para estabilizar pressão pós-troca IFS!');
          break;
        case 'auto_calc_flush':
          setFlush((f) => ({
            ...f,
            matrix: computeAutoFlushMatrix(slots, firmwareMode),
            multiplier: Math.max(1.0, f.multiplier),
          }));
          showToast('Matriz de purga recalculada com volumes seguros (sem mancha escuro→claro)!');
          break;
        case 'safe_first_layer':
          setProcess((p) => ({
            ...p,
            firstLayerSpeed: Math.min(55, p.firstLayerSpeed),
            firstLayerHeight: Math.max(Number((nozzleSize * 0.5).toFixed(2)), p.firstLayerHeight),
          }));
          showToast('1ª camada ajustada para máxima aderência na PEI (≤ 55 mm/s)!');
          break;
        case 'clean_micro_islands': {
          let totalRemoved = 0;
          setModels((prev) =>
            prev.map((m) => {
              if (!m.visible || !m.faceSlotMap) return m;
              const cleaned = cleanupModelMicroIslands(m, 0.6);
              totalRemoved += cleaned.removedCount;
              return {
                ...m,
                faceSlotMap: cleaned.faceSlotMap,
                segmentedRegions: cleaned.segmentedRegions,
              };
            })
          );
          showToast(`${totalRemoved} micro-ilha(s) < 0.6 mm² removida(s)!`);
          break;
        }
      }
      if (activeTab === 'preview') setPendingGuardReslice(true);
    },
    [slots, firmwareMode, nozzleSize, activeTab, showToast]
  );

  useEffect(() => {
    if (pendingGuardReslice) {
      setPendingGuardReslice(false);
      void runSlice();
    }
  }, [pendingGuardReslice, runSlice]);

  // Open-Source Agent chat handler
  const handleSendAgentPrompt = useCallback(
    async (text: string) => {
      const now = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const userMsg: AgentMessage = {
        id: `u_${Date.now()}`,
        role: 'user',
        content: text,
        timestamp: now,
        source: 'builtin_expert',
      };
      setAgentMessages((prev) => [...prev, userMsg]);
      setAgentThinking(true);

      const ctx = {
        firmwareMode,
        nozzleSize,
        models,
        slots,
        process,
        flush,
        sliceResult,
        telemetry,
      };

      try {
        if (agentProvider.provider !== 'builtin' && window.electronAPI?.chatLocalLlm) {
          const sysPrompt = buildOpenSourceLlmSystemPrompt(ctx);
          const res = await window.electronAPI.chatLocalLlm(agentProvider, [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: text },
          ]);
          if (res.ok && res.reply) {
            const builtIn = runBuiltinAD5XAgent(text, ctx);
            setAgentMessages((prev) => [
              ...prev,
              {
                id: `a_${Date.now()}`,
                role: 'assistant',
                content: res.reply!,
                timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
                source: agentProvider.provider === 'ollama' ? 'ollama' : 'openai_compatible',
                actions: builtIn.actions,
              },
            ]);
            return;
          }
        }

        // Built-in AD5X Specialist Brain (instant, zero-dependency, offline fallback)
        const result = runBuiltinAD5XAgent(text, ctx);
        setAgentMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            content: result.reply,
            timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
            source: 'builtin_expert',
            actions: result.actions,
          },
        ]);
      } finally {
        setAgentThinking(false);
      }
    },
    [agentProvider, firmwareMode, nozzleSize, models, slots, process, flush, sliceResult, telemetry]
  );

  // Execute 1-click Agent actions directly on slicer or AD5X printer!
  const handleExecuteAgentAction = useCallback(
    (action: AgentAction) => {
      if (action.kind === 'optimize_antipoop') {
        setFlush((prev) => ({
          ...prev,
          matrix: computeAutoFlushMatrix(slots, firmwareMode),
          multiplier: firmwareMode === 'zmod_quickswap' ? 0.58 : 0.72,
          flushIntoInfill: true,
          flushIntoSupport: true,
          earlyNozzlePark: true,
          primeTowerWidth: 26,
        }));
        showToast('Agente aplicou otimização Anti-Poop IFS (Purga no Infill + Matriz Perceptual)!');
      } else if (action.kind === 'enable_overhang_protection') {
        setProcess((prev) => ({ ...prev, overhangSlowdown: true }));
        showToast('Proteção de overhang ativada para AD5X.');
      } else if (action.kind === 'switch_zmod_quickswap') {
        if (firmwareMode !== 'zmod_quickswap') handleToggleFirmwareMode();
      } else if (action.kind === 'enable_supports') {
        setProcess((prev) => ({ ...prev, enableSupport: true, supportType: 'tree' }));
        showToast('Suporte Árvore Orgânico ativado.');
      } else if (action.kind === 'apply_speed_profile') {
        if (nozzleSize === 0.25) {
          setProcess(PROCESS_PRESETS['0.14mm PETG Funcional 0.25mm AD5X (Resistência & Fluxo)']);
          showToast('Perfil 0.14mm Funcional (0.25 mm) aplicado!');
        } else {
          setProcess(PROCESS_PRESETS['0.20mm Turbo CoreXY (Máx. Performance)']);
          showToast('Perfil Turbo CoreXY aplicado!');
        }
      } else if (action.kind === 'pause_printer') {
        void handleSendControl('pause');
      } else if (action.kind === 'generate_calibration') {
        const type = (action.payload?.type as CalibrationType) ?? 'pressure_advance';
        const defaults = getCalibrationDefaults(type, nozzleSize, slots[0].material);
        handleGenerateCalibration(type, {
          startValue: defaults.startValue,
          endValue: defaults.endValue,
          stepValue: defaults.stepValue,
          slotIndex: 0,
          secondarySlotIndex: type === 'ifs_flush' ? 1 : undefined,
        });
      }
    },
    [nozzleSize, slots, firmwareMode, handleToggleFirmwareMode, handleSendControl, handleGenerateCalibration, showToast]
  );

  return (
    <div className="h-screen w-screen flex flex-col bg-[#16181c] text-[#eceff4] overflow-hidden">
      {/* Hidden browser file fallback */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".stl,.obj,.3mf,.glb,.gltf,.fbx"
        onChange={handleBrowserFileChange}
        className="hidden"
      />

      {/* Custom Desktop TitleBar */}
      <TitleBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        firmwareMode={firmwareMode}
        onToggleFirmwareMode={handleToggleFirmwareMode}
        isSlicing={isSlicing}
        onSlicePlate={() => void runSlice()}
        hasSliceResult={Boolean(sliceResult)}
        agentOpen={agentOpen}
        onToggleAgent={() =>
          setAgentOpen((prev) => {
            const next = !prev;
            if (next) setAutoSegmentOpen(false);
            return next;
          })
        }
        unreadAlerts={watchdogAlerts.length}
        printerOnline={telemetry.online}
      />

      {/* Main Studio Workspace */}
      <main className="flex-1 flex min-h-0 overflow-hidden relative">
        {activeTab === 'prepare' && (
          <>
            <PrepareSidebar
              nozzleSize={nozzleSize}
              onNozzleSizeChange={handleNozzleSizeChange}
              plateType={plateType}
              onPlateTypeChange={setPlateType}
              firmwareMode={firmwareMode}
              orcaEngineLabel={orcaEngine.label}
              orcaEngineReady={orcaEngine.detected}
              useOrcaEngine={useOrcaEngine}
              onToggleUseOrcaEngine={setUseOrcaEngine}
              slots={slots}
              onUpdateSlot={handleUpdateSlot}
              onOpenFlushModal={() => setFlushModalOpen(true)}
              models={models}
              selectedModelId={selectedModelId}
              onSelectModel={setSelectedModelId}
              onUpdateModel={handleUpdateModel}
              onSelectPlateGroup={handleSelectPlateGroup}
              process={process}
              onUpdateProcess={(patch) => setProcess((p) => ({ ...p, ...patch }))}
              onSelectProcessPreset={(name) => {
                const found = PROCESS_PRESETS[name];
                if (found) setProcess(found);
              }}
              flush={flush}
              onUpdateFlush={(patch) => setFlush((f) => ({ ...f, ...patch }))}
            />
            <Viewport3D
              mode="prepare"
              models={models}
              selectedModelId={selectedModelId}
              onSelectModel={setSelectedModelId}
              onUpdateModel={handleUpdateModel}
              onDuplicateModel={handleDuplicateModel}
              onDeleteModel={handleDeleteModel}
              onAutoArrange={handleAutoArrange}
              onCutModelAtZ={handleCutModelAtZ}
              onAddSurfacePeg={handleAddSurfacePeg}
              onSpawnDowelPin={handleSpawnDowelPin}
              onSolidifyModel={handleSolidifyModel}
              onImportModel={handleImportModel}
              onDropFiles={handleDropFiles}
              onAddSampleModel={handleAddSampleModel}
              slots={slots}
              flush={flush}
              sliceResult={sliceResult}
              previewLayer={previewLayer}
              onPreviewLayerChange={setPreviewLayer}
              previewColorMode={previewColorMode}
              onPreviewColorModeChange={setPreviewColorMode}
              colorViewMode={colorViewMode}
              autoSegmentOpen={autoSegmentOpen}
              canUndo={undoStack.length > 0}
              canRedo={redoStack.length > 0}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onToggleAutoSegment={() =>
                setAutoSegmentOpen((prev) => {
                  const next = !prev;
                  if (next) setAgentOpen(false);
                  return next;
                })
              }
            />
            <AutoSegmentPanel
              open={autoSegmentOpen}
              onClose={() => setAutoSegmentOpen(false)}
              model={models.find((m) => m.id === selectedModelId) ?? models[0] ?? null}
              slots={slots}
              colorViewMode={colorViewMode}
              onColorViewModeChange={setColorViewMode}
              aiSettings={aiSegmenterSettings}
              onUpdateAiSettings={(patch) => setAiSegmenterSettings((prev) => ({ ...prev, ...patch }))}
              onUpdateModel={handleUpdateModel}
              onExtractMultipart={handleExtractMultipart}
              onSyncPlateColorsToIfs={handleSyncPlateColorsToIfs}
              onSyncAndSliceCurrent={handleSyncAndSliceCurrent}
              onToast={showToast}
            />
          </>
        )}

        {activeTab === 'preview' && (
          <>
            <PreviewPanel
              sliceResult={sliceResult}
              slots={slots}
              printGuardReport={printGuardReport}
              onApplyGuardFix={handleApplyGuardFix}
              onExport3mf={handleExport3mf}
              onExportGcode={handleExportGcode}
              onExportOrcaProfile={handleExportOrcaProfile}
              onSendToPrinter={() => setActiveTab('device')}
              exportBusy={exportBusy}
            />
            <Viewport3D
              mode="preview"
              models={models}
              selectedModelId={selectedModelId}
              onSelectModel={setSelectedModelId}
              onUpdateModel={handleUpdateModel}
              onDuplicateModel={handleDuplicateModel}
              onDeleteModel={handleDeleteModel}
              onAutoArrange={handleAutoArrange}
              onCutModelAtZ={handleCutModelAtZ}
              onImportModel={handleImportModel}
              onDropFiles={handleDropFiles}
              onAddSampleModel={handleAddSampleModel}
              slots={slots}
              flush={flush}
              sliceResult={sliceResult}
              previewLayer={previewLayer}
              onPreviewLayerChange={setPreviewLayer}
              previewColorMode={previewColorMode}
              onPreviewColorModeChange={setPreviewColorMode}
            />
          </>
        )}

        {activeTab === 'calibration' && (
          <CalibrationStudio
            nozzleSize={nozzleSize}
            slots={slots}
            flush={flush}
            onGenerateAndSlice={handleGenerateCalibration}
            onApplySlotCalibration={(toolIdx, patch, label) => {
              handleUpdateSlot(toolIdx, patch);
              showToast(`${label} salvo no Canal IFS ${toolIdx + 1}!`);
            }}
            onApplyFlushCell={(fromIdx, toIdx, vol) => {
              setFlush((prev) => ({
                ...prev,
                matrix: prev.matrix.map((row, ri) =>
                  row.map((cell, ci) => (ri === fromIdx && ci === toIdx ? vol : cell))
                ),
              }));
              showToast(`Purga IFS C${fromIdx + 1}→C${toIdx + 1} calibrada para ${vol} mm³!`);
            }}
          />
        )}

        {activeTab === 'device' && (
          <DevicePanel
            connection={connection}
            onUpdateConnection={(patch) => setConnection((c) => ({ ...c, ...patch }))}
            telemetry={telemetry}
            onRefreshTelemetry={handleRefreshTelemetry}
            onSendControl={handleSendControl}
            onSendMoonrakerMacro={handleSendMoonrakerMacro}
            onSetTemperature={(t) => void handleSetTemperature(t)}
            onHomeAxes={() => void handleHomeAxes()}
            onIfsBayAction={(action, slotId) => void handleIfsBayAction(action, slotId)}
            onSyncIfsFromPrinter={handleSyncIfsFromPrinter}
            onSendSlicedPrint={handleSendSlicedPrint}
            onAnalyzeCameraSnapshot={handleAnalyzeCameraSnapshot}
            firmwareMode={firmwareMode}
            onFirmwareModeChange={(m) => {
              if (m !== firmwareMode) handleToggleFirmwareMode();
            }}
            slots={slots}
            flush={flush}
            sliceResult={sliceResult}
            jobHistory={jobHistory}
            statusLog={statusLog}
            livePolling={livePolling}
            onToggleLivePolling={setLivePolling}
            orcaEngine={orcaEngine}
            useOrcaEngine={useOrcaEngine}
            onToggleUseOrcaEngine={setUseOrcaEngine}
            onRefreshOrcaEngine={refreshOrcaEngine}
            onInstallOrcaProfiles={handleInstallOrcaProfiles}
          />
        )}

        {/* Open-Source AD5X Agent Copilot & Print Watchdog Drawer */}
        <AgentCopilotDrawer
          open={agentOpen}
          onClose={() => setAgentOpen(false)}
          messages={agentMessages}
          onSendPrompt={handleSendAgentPrompt}
          onExecuteAction={handleExecuteAgentAction}
          isThinking={agentThinking}
          alerts={watchdogAlerts}
          telemetry={telemetry}
          providerSettings={agentProvider}
          onUpdateProvider={(patch) => setAgentProvider((p) => ({ ...p, ...patch }))}
        />

        {/* Toast Notification */}
        {toast && (
          <div
            className={`fixed bottom-24 left-1/2 -translate-x-1/2 max-w-md px-3.5 py-2 rounded-lg shadow-2xl border text-[12px] font-medium flex items-center gap-2 z-50 pointer-events-none ${
              toast.type === 'ok'
                ? 'bg-[#16221c]/95 border-[#00b36b]/60 text-[#34d399]'
                : 'bg-[#2a1618]/95 border-[#ef4444]/60 text-[#fca5a5]'
            }`}
          >
            {toast.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
        )}
      </main>

      {/* 4x4 IFS Flush Matrix Modal */}
      <FlushMatrixModal
        open={flushModalOpen}
        onClose={() => setFlushModalOpen(false)}
        slots={slots}
        flush={flush}
        firmwareMode={firmwareMode}
        onUpdateFlush={(patch) => setFlush((f) => ({ ...f, ...patch }))}
      />
    </div>
  );
}

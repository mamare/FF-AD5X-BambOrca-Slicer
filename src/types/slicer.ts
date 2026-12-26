import type * as THREE from 'three';

export type AppTab = 'prepare' | 'preview' | 'calibration' | 'device';
export type FirmwareMode = 'stock' | 'zmod_quickswap';
export type NozzleSize = 0.25 | 0.4 | 0.6 | 0.8;
export type BuildPlateType = 'textured_pei' | 'smooth_pei' | 'cool_plate';
export type FilamentMaterial =
  | 'PLA'
  | 'HS-PLA'
  | 'PLA-Silk'
  | 'PLA-CF'
  | 'PETG'
  | 'TPU-64D'
  | 'ABS'
  | 'ASA';

export type InfillPattern =
  | 'gyroid'
  | 'crosshatch'
  | 'grid'
  | 'rectilinear'
  | 'triangles'
  | 'honeycomb'
  | 'adaptivecubic'
  | 'lightning';
export type SupportType = 'tree' | 'normal';
export type SupportStyle = 'tree_organic' | 'tree_slim' | 'tree_strong' | 'grid' | 'snug';
export type WallGenerator = 'arachne' | 'classic';
export type WallOrder = 'inner/outer' | 'outer/inner' | 'inner/outer/inner';
export type ScarfSeamMode = 'none' | 'contour' | 'contour_and_hole';
export type IroningType = 'no_ironing' | 'top' | 'all_solid';
export type SurfacePattern = 'monotonic' | 'monotonicline' | 'concentric' | 'hilbertcurve';
export type BrimType = 'none' | 'outer_only' | 'outer_and_inner' | 'skirt';
export type SeamPosition = 'aligned' | 'back' | 'nearest' | 'random';
export type PreviewColorMode = 'line_type' | 'filament' | 'speed';

export type LineType =
  | 'outer_wall'
  | 'inner_wall'
  | 'infill'
  | 'top_bottom'
  | 'support'
  | 'prime_tower'
  | 'brim'
  | 'travel';

export interface IfsSlot {
  slotId: 1 | 2 | 3 | 4;
  toolIndex: 0 | 1 | 2 | 3;
  enabled: boolean;
  name: string;
  material: FilamentMaterial;
  colorHex: string;
  nozzleTemp: number;
  firstLayerNozzleTemp: number;
  bedTemp: number;
  flowRatio: number;
  pressureAdvance: number;
  maxVolumetricSpeed: number;
  retractionLength: number;
  retractionSpeed: number;
  coolingPercent: number;
  densityGcm3: number;
  costPerKgBRL: number;
}

export interface FlushSettings {
  matrix: number[][]; // 4x4 mm³ volumes from row -> col
  multiplier: number; // 0.4 to 2.0
  flushIntoInfill: boolean;
  flushIntoSupport: boolean;
  flushIntoObject: boolean;
  retractBeforeCutMm: number; // 0 in stock, 16-20mm in Z-Mod/QuickSwap
  earlyNozzlePark: boolean;
  enablePrimeTower: boolean;
  primeTowerWidth: number; // mm
  primeTowerVolume: number; // mm³ per swap
  primeTowerX: number; // mm (0..220)
  primeTowerY: number; // mm (0..220)
  quickswapParallel: boolean;
  ifsFeedSpeedMmMin: number; // e.g. 1200 stock, 2800 QuickSwap
}

export interface ProcessSettings {
  presetName: string;
  // Quality (Orca)
  layerHeight: number;
  firstLayerHeight: number;
  lineWidth: number;
  wallGenerator: WallGenerator;
  wallOrder: WallOrder;
  preciseWall: boolean;
  seamPosition: SeamPosition;
  seamScarf: ScarfSeamMode;
  elephantFootCompensation: number;
  xyContourCompensation: number;
  xyHoleCompensation: number;
  ironingType: IroningType;
  adaptiveLayerHeight: boolean;
  // Strength (Orca)
  wallLoops: number;
  topShellLayers: number;
  bottomShellLayers: number;
  topSurfacePattern: SurfacePattern;
  sparseInfillDensity: number;
  sparseInfillPattern: InfillPattern;
  // Speed & Accel (Orca CoreXY)
  firstLayerSpeed: number;
  outerWallSpeed: number;
  innerWallSpeed: number;
  sparseInfillSpeed: number;
  bridgeSpeed: number;
  travelSpeed: number;
  overhangSlowdown: boolean; // AD5X has no auxiliary part fan!
  overhangSpeed25: number;
  overhangSpeed50: number;
  overhangSpeed75: number;
  normalAccel: number;
  outerWallAccel: number;
  squareCornerVelocity: number;
  // Support (Orca Tree/Normal)
  enableSupport: boolean;
  supportType: SupportType;
  supportStyle: SupportStyle;
  supportThresholdAngle: number;
  supportTopZDistance: number;
  supportInterfaceLayers: number;
  supportOnBuildPlateOnly: boolean;
  // Adhesion & Others
  brimType: BrimType;
  brimWidth: number;
  zHopHeight: number;
  enableKamp: boolean; // Z-Mod adaptive bed mesh
  levelingBeforePrint: boolean;
  flowCalibrationOnStart: boolean;
}

export interface ColorHeightBand {
  id: string;
  minZ: number;
  maxZ: number;
  slotIndex: 0 | 1 | 2 | 3;
}

export type CalibrationType =
  | 'temp_tower'
  | 'flow_pass1'
  | 'flow_pass2'
  | 'pressure_advance'
  | 'retraction'
  | 'max_volumetric'
  | 'vfa_tolerance'
  | 'ifs_flush';

export interface CalibrationMeta {
  type: CalibrationType;
  startValue: number;
  endValue: number;
  stepValue: number;
  bandHeightMm: number;
  slotIndex: 0 | 1 | 2 | 3;
  secondarySlotIndex?: 0 | 1 | 2 | 3;
  unit: string;
  label: string;
}

export interface SegmentedRegion {
  id: number;
  label: string;
  triangleIndices: number[];
  areaPercent: number;
  centerZ: number;
  colorHex: string; // Unlimited real color (from GLB texture or palette)
  plateGroup: number; // 1-indexed build plate / multipart assembly group (<= 4 colors per plate)
  assignedSlot: 0 | 1 | 2 | 3; // IFS slot C1..C4 inside its plate group
}

export type SegmentationMethod =
  | 'glb_texture_colors'
  | 'smart_parts'
  | 'relief_emboss'
  | 'height_zones'
  | 'neural_gpu';
export type AiSegmenterBackend = 'auto' | 'hunyuan_p3sam' | 'sam2_multiview' | 'partfield' | 'spectral_cuda';

export interface AiSegmenterHealth {
  online: boolean;
  gpuName: string;
  vramTotalGb: number;
  vramFreeGb: number;
  activeBackend: string;
  availableBackends: string[];
  error?: string;
}

export interface AiSegmenterSettings {
  endpointUrl: string; // e.g. http://127.0.0.1:8765 (RTX 3060 local) or cloud URL
  apiKey: string;
  backend: AiSegmenterBackend;
}

export interface SceneModel {
  id: string;
  name: string;
  geometry: THREE.BufferGeometry;
  position: [number, number, number]; // mm in bed coordinates (-110..110 for X/Y, Z >= 0)
  rotation: [number, number, number]; // degrees
  scale: [number, number, number];
  slotIndex: 0 | 1 | 2 | 3;
  colorBands: ColorHeightBand[];
  faceSlotMap?: Record<number, 0 | 1 | 2 | 3>; // Per-triangle 3D painted IFS channel
  triangleColorsRgb?: Uint8Array; // Original per-triangle RGB (len = triCount * 3) sampled from GLB/GLTF textures
  segmentedRegions?: SegmentedRegion[]; // Semantic / geometric / texture parts (unlimited colors & multipart groups)
  plateGroup?: number; // Optional build-plate index when split into multipart assembly
  visible: boolean;
  isCalibration?: boolean;
  calibrationMeta?: CalibrationMeta;
  dimensions: [number, number, number]; // unscaled bounding box mm
  triangleCount: number;
}

export interface ToolpathSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  z: number;
  lineType: LineType;
  slotIndex: 0 | 1 | 2 | 3;
  speedMmS: number;
  extrusionMm: number;
}

export interface SlicedLayer {
  layerIndex: number;
  z: number;
  layerHeight: number;
  segments: ToolpathSegment[];
  slotsUsed: number[];
  calibrationNote?: string;
}

export interface SliceWarning {
  severity: 'info' | 'warning' | 'error';
  code: string;
  title: string;
  detail: string;
}

export interface SliceResult {
  slicedAt: string;
  firmwareMode: FirmwareMode;
  engineUsed: 'builtin' | 'orca_cli';
  layers: SlicedLayer[];
  totalLayers: number;
  gcode: string;
  gcodeLines: number;
  orca3mfBytes?: Uint8Array;
  estimatedTimeSeconds: number;
  totalWeightGrams: number;
  modelWeightGrams: number;
  purgeWeightGrams: number;
  primeTowerWeightGrams: number;
  baselineStockPurgeGrams: number;
  savedPurgeGrams: number;
  savedCostBRL: number;
  totalCostBRL: number;
  filamentChanges: number;
  perSlotGrams: [number, number, number, number];
  usedSlots: number[];
  warnings: SliceWarning[];
}

export interface PrinterConnectionSettings {
  protocol: 'stock_8898' | 'moonraker_7125';
  ip: string;
  port: number;
  serialNumber: string;
  checkCode: string;
  simulationMode: boolean;
  orcaCliPath: string;
  preferOrcaCli: boolean;
}

export interface AD5XIfsBayTelemetry {
  slotId: number;
  loaded: boolean;
  materialName: string;
  colorHex: string;
  active: boolean;
}

export interface AD5XTelemetry {
  online: boolean;
  printerName: string;
  firmwareVersion: string;
  status: 'idle' | 'printing' | 'paused' | 'calibrating' | 'heating' | 'error' | 'offline';
  nozzleTemp: number;
  nozzleTarget: number;
  bedTemp: number;
  bedTarget: number;
  progress: number;
  currentLayer: number;
  totalLayers: number;
  currentFile: string;
  fanSpeedPercent: number;
  ledOn: boolean;
  cameraStreamUrl: string;
  ifsBays: AD5XIfsBayTelemetry[];
}

export interface AgentAction {
  id: string;
  label: string;
  description: string;
  kind:
    | 'optimize_antipoop'
    | 'enable_overhang_protection'
    | 'switch_zmod_quickswap'
    | 'enable_supports'
    | 'generate_calibration'
    | 'pause_printer'
    | 'apply_speed_profile';
  payload?: Record<string, unknown>;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  source: 'builtin_expert' | 'ollama' | 'openai_compatible';
  actions?: AgentAction[];
}

export interface WatchdogAlert {
  id: string;
  timestamp: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  detail: string;
  resolved?: boolean;
}

export interface PrintJobRecord {
  id: string;
  fileName: string;
  startedAt: string;
  firmwareMode: FirmwareMode;
  status: 'completed' | 'printing' | 'paused' | 'cancelled';
  weightGrams: number;
  savedPurgeGrams: number;
  filamentChanges: number;
  durationLabel: string;
}

export interface AgentProviderSettings {
  provider: 'builtin' | 'ollama' | 'openai_compatible';
  baseUrl: string;
  model: string;
  apiKey: string;
  watchdogEnabled: boolean;
  autoAnalyzeOnSlice: boolean;
}

export interface ElectronBridgeAPI {
  isDesktop: boolean;
  platform: string;
  windowMinimize: () => Promise<void>;
  windowMaximizeToggle: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  openModelDialog: () => Promise<{ name: string; buffer: Uint8Array } | null>;
  saveFileDialog: (options: {
    defaultPath: string;
    filters: Array<{ name: string; extensions: string[] }>;
    data: Uint8Array | string;
  }) => Promise<{ saved: boolean; filePath?: string }>;
  pickExecutableDialog: () => Promise<string | null>;
  saveLocalStore: (key: string, value: unknown) => Promise<boolean>;
  loadLocalStore: <T = unknown>(key: string) => Promise<T | null>;
  discoverAD5X: () => Promise<Array<{ ip: string; name: string; serialNumber: string; port: number }>>;
  getAD5XDetail: (config: { ip: string; port?: number; tcpPort?: number; serialNumber: string; checkCode: string }) => Promise<{
    ok: boolean;
    data?: AD5XTelemetry;
    error?: string;
  }>;
  sendAD5XControl: (
    config: { ip: string; port?: number; tcpPort?: number; serialNumber: string; checkCode: string },
    command: 'pause' | 'resume' | 'cancel' | 'led_on' | 'led_off'
  ) => Promise<{ ok: boolean; message: string }>;
  setAD5XTemperature: (
    config: { ip: string; port?: number; tcpPort?: number; serialNumber: string; checkCode: string },
    targets: { nozzle?: number; bed?: number }
  ) => Promise<{ ok: boolean; message: string }>;
  homeAD5X: (config: {
    ip: string;
    port?: number;
    tcpPort?: number;
    serialNumber: string;
    checkCode: string;
  }) => Promise<{ ok: boolean; message: string }>;
  controlAD5XIfs: (
    config: { ip: string; port?: number; tcpPort?: number; serialNumber: string; checkCode: string },
    action: 'load' | 'unload' | 'cancel',
    slot: 1 | 2 | 3 | 4
  ) => Promise<{ ok: boolean; message: string }>;
  configureAD5XIfsSlot: (
    config: { ip: string; port?: number; tcpPort?: number; serialNumber: string; checkCode: string },
    slot: 1 | 2 | 3 | 4,
    materialName: string,
    colorHex: string
  ) => Promise<{ ok: boolean; message: string }>;
  listAD5XFiles: (config: {
    ip: string;
    port?: number;
    tcpPort?: number;
    serialNumber: string;
    checkCode: string;
  }) => Promise<{ ok: boolean; files: string[]; error?: string }>;
  uploadAndPrintAD5X: (payload: {
    config: { ip: string; port?: number; tcpPort?: number; serialNumber: string; checkCode: string };
    fileName: string;
    fileBytes: Uint8Array;
    printNow: boolean;
    levelingBeforePrint: boolean;
    flowCalibration: boolean;
    useMatlStation: boolean;
    gcodeToolCnt: number;
    materialMappings: Array<{
      toolId: number;
      slotId: number;
      materialName: string;
      toolMaterialColor: string;
      slotMaterialColor: string;
    }>;
  }) => Promise<{ ok: boolean; message: string }>;
  pingTcp8899: (ip: string, tcpPort?: number) => Promise<{ ok: boolean; output?: string; error?: string }>;
  sendTcp8899Gcode: (ip: string, command: string, tcpPort?: number) => Promise<{ ok: boolean; message: string }>;
  getTcp8899Telemetry: (ip: string, tcpPort?: number) => Promise<{ ok: boolean; data?: AD5XTelemetry; error?: string }>;
  scanPrinterPorts: (ip: string) => Promise<Array<{ port: number; label: string; open: boolean }>>;
  openExternalUrl: (url: string) => Promise<boolean>;
  getMoonrakerDetail: (ip: string, port?: number) => Promise<{
    ok: boolean;
    data?: AD5XTelemetry;
    error?: string;
  }>;
  sendMoonrakerGcode: (ip: string, script: string, port?: number) => Promise<{ ok: boolean; message: string }>;
  uploadMoonrakerFile: (payload: {
    ip: string;
    port?: number;
    fileName: string;
    fileBytes: Uint8Array;
    printNow: boolean;
  }) => Promise<{ ok: boolean; message: string }>;
  detectOrcaCli: (customPath?: string) => Promise<{
    detected: boolean;
    bundled: boolean;
    executablePath: string;
    version: string;
    engineLabel: string;
    userProfilesDir: string;
  }>;
  sliceWithOrcaCli: (req: {
    executablePath: string;
    modelBytes: Uint8Array;
    modelFileName: string;
    machineJson: string;
    processJson: string;
    filamentJsons: string[];
    filamentColors: string[];
    bedTypeName: string;
  }) => Promise<{
    ok: boolean;
    gcode?: string;
    threeMfBytes?: Uint8Array;
    sliceInfoXml?: string;
    stdout?: string;
    error?: string;
  }>;
  installOrcaProfiles: (payload: {
    machines: Array<{ fileName: string; content: string }>;
    processes: Array<{ fileName: string; content: string }>;
    filaments: Array<{ fileName: string; content: string }>;
  }) => Promise<{ ok: boolean; targetDir: string; installedCount: number; error?: string }>;
  openInOrcaGui: (options: {
    executablePath: string;
    modelBytes: Uint8Array;
    fileName: string;
  }) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  listOllamaModels: (baseUrl?: string) => Promise<{
    online: boolean;
    models: string[];
    error?: string;
  }>;
  chatLocalLlm: (
    config: {
      provider: 'builtin' | 'ollama' | 'openai_compatible';
      baseUrl: string;
      model: string;
      apiKey?: string;
    },
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string; images?: string[] }>
  ) => Promise<{ ok: boolean; reply?: string; error?: string }>;
  startRtspCamera: (rtspUrl: string) => Promise<{ ok: boolean; mjpegUrl?: string; error?: string }>;
  stopRtspCamera: () => Promise<boolean>;
  checkAiSegmenterHealth: (endpointUrl: string, apiKey?: string) => Promise<AiSegmenterHealth>;
  runAiMeshSegmentation: (payload: {
    endpointUrl: string;
    apiKey?: string;
    modelBytes: Uint8Array;
    fileName: string;
    numParts: number;
    numIfsColors: number;
    backend: AiSegmenterBackend;
    paletteHex?: string[];
  }) => Promise<{
    ok: boolean;
    backendUsed?: string;
    elapsedMs?: number;
    removedMicroIslands?: number;
    estimatedConfidencePct?: number;
    regions?: SegmentedRegion[];
    faceSlotMap?: Record<number, 0 | 1 | 2 | 3>;
    error?: string;
  }>;
  openAiSegmenterFolder: () => Promise<{ ok: boolean; folderPath: string; error?: string }>;
}

declare global {
  interface Window {
    electronAPI?: ElectronBridgeAPI;
  }
}

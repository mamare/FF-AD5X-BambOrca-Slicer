import { contextBridge, ipcRenderer } from 'electron';

export interface ElectronBridgeAPI {
  isDesktop: boolean;
  platform: NodeJS.Platform;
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
    data?: unknown;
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
  getTcp8899Telemetry: (ip: string, tcpPort?: number) => Promise<{ ok: boolean; data?: unknown; error?: string }>;
  scanPrinterPorts: (ip: string) => Promise<Array<{ port: number; label: string; open: boolean }>>;
  openExternalUrl: (url: string) => Promise<boolean>;
  getMoonrakerDetail: (ip: string, port?: number) => Promise<{
    ok: boolean;
    data?: unknown;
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
  checkAiSegmenterHealth: (endpointUrl: string, apiKey?: string) => Promise<{
    online: boolean;
    gpuName: string;
    vramTotalGb: number;
    vramFreeGb: number;
    activeBackend: string;
    availableBackends: string[];
    error?: string;
  }>;
  runAiMeshSegmentation: (payload: {
    endpointUrl: string;
    apiKey?: string;
    modelBytes: Uint8Array;
    fileName: string;
    numParts: number;
    numIfsColors: number;
    backend: string;
    paletteHex?: string[];
  }) => Promise<{
    ok: boolean;
    backendUsed?: string;
    elapsedMs?: number;
    removedMicroIslands?: number;
    estimatedConfidencePct?: number;
    regions?: unknown[];
    faceSlotMap?: Record<number, 0 | 1 | 2 | 3>;
    error?: string;
  }>;
  openAiSegmenterFolder: () => Promise<{ ok: boolean; folderPath: string; error?: string }>;
}

const api: ElectronBridgeAPI = {
  isDesktop: true,
  platform: process.platform,
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximizeToggle: () => ipcRenderer.invoke('window:maximize-toggle'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  openModelDialog: () => ipcRenderer.invoke('dialog:open-model'),
  saveFileDialog: (options) => ipcRenderer.invoke('dialog:save-file', options),
  pickExecutableDialog: () => ipcRenderer.invoke('dialog:pick-executable'),
  saveLocalStore: (key, value) => ipcRenderer.invoke('store:save', key, value),
  loadLocalStore: (key) => ipcRenderer.invoke('store:load', key),
  discoverAD5X: () => ipcRenderer.invoke('ad5x:discover'),
  getAD5XDetail: (config) => ipcRenderer.invoke('ad5x:detail', config),
  sendAD5XControl: (config, command) => ipcRenderer.invoke('ad5x:control', config, command),
  setAD5XTemperature: (config, targets) => ipcRenderer.invoke('ad5x:set-temp', config, targets),
  homeAD5X: (config) => ipcRenderer.invoke('ad5x:home', config),
  controlAD5XIfs: (config, action, slot) => ipcRenderer.invoke('ad5x:ifs-control', config, action, slot),
  configureAD5XIfsSlot: (config, slot, materialName, colorHex) =>
    ipcRenderer.invoke('ad5x:ifs-config', config, slot, materialName, colorHex),
  listAD5XFiles: (config) => ipcRenderer.invoke('ad5x:gcode-list', config),
  uploadAndPrintAD5X: (payload) => ipcRenderer.invoke('ad5x:upload-print', payload),
  pingTcp8899: (ip, tcpPort) => ipcRenderer.invoke('ad5x:ping-tcp', ip, tcpPort),
  sendTcp8899Gcode: (ip, command, tcpPort) => ipcRenderer.invoke('ad5x:send-tcp-gcode', ip, command, tcpPort),
  getTcp8899Telemetry: (ip, tcpPort) => ipcRenderer.invoke('ad5x:tcp-telemetry', ip, tcpPort),
  scanPrinterPorts: (ip) => ipcRenderer.invoke('ad5x:scan-ports', ip),
  openExternalUrl: (url) => ipcRenderer.invoke('shell:open-external', url),
  getMoonrakerDetail: (ip, port) => ipcRenderer.invoke('moonraker:detail', ip, port),
  sendMoonrakerGcode: (ip, script, port) => ipcRenderer.invoke('moonraker:gcode', ip, script, port),
  uploadMoonrakerFile: (payload) => ipcRenderer.invoke('moonraker:upload', payload),
  detectOrcaCli: (customPath) => ipcRenderer.invoke('orca:detect', customPath),
  sliceWithOrcaCli: (req) => ipcRenderer.invoke('orca:slice-cli', req),
  installOrcaProfiles: (payload) => ipcRenderer.invoke('orca:install-profiles', payload),
  openInOrcaGui: (options) => ipcRenderer.invoke('orca:open-gui', options),
  listOllamaModels: (baseUrl) => ipcRenderer.invoke('agent:ollama-models', baseUrl),
  chatLocalLlm: (config, messages) => ipcRenderer.invoke('agent:chat', config, messages),
  startRtspCamera: (rtspUrl) => ipcRenderer.invoke('camera:start-rtsp', rtspUrl),
  stopRtspCamera: () => ipcRenderer.invoke('camera:stop-rtsp'),
  checkAiSegmenterHealth: (endpointUrl, apiKey) => ipcRenderer.invoke('aiSeg:health', endpointUrl, apiKey),
  runAiMeshSegmentation: (payload) => ipcRenderer.invoke('aiSeg:segment', payload),
  openAiSegmenterFolder: () => ipcRenderer.invoke('aiSeg:open-folder'),
};

contextBridge.exposeInMainWorld('electronAPI', api);

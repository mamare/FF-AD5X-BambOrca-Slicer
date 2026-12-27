import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import {
  chatWithLocalLlm,
  listOllamaModels,
  type AgentChatMessage,
  type AgentProviderConfig,
} from './agentBridge';
import {
  checkAiSegmenterHealth,
  openAiSegmenterFolder,
  runAiMeshSegmentation,
} from './aiSegmenter';
import { startRtspToMjpegProxy, stopRtspProxy } from './cameraProxy';
import {
  configureAD5XIfsSlot,
  controlAD5XIfs,
  discoverAD5XPrinters,
  getAD5XDetail,
  getTcp8899Telemetry,
  homeAD5X,
  listAD5XFiles,
  queryTcp8899,
  scanPrinterPorts,
  sendAD5XControl,
  sendTcp8899Gcode,
  setAD5XTemperature,
  uploadAndPrintAD5X,
  type AD5XConnectionConfig,
  type AD5XMaterialMapping,
} from './flashforgeApi';
import {
  getMoonrakerDetail,
  sendMoonrakerGcode,
  uploadMoonrakerFile,
} from './moonrakerApi';
import {
  detectOrcaCli,
  installProfilesToOrca,
  openModelInOrcaGui,
  sliceWithOrcaCli,
  type OrcaSliceCliRequest,
} from './orcaEngine';

let mainWindow: BrowserWindow | null = null;

function getStoreDir(): string {
  const dir = path.join(app.getPath('userData'), 'ad5x-bamborca-data');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#16181c',
    frame: false,
    titleBarStyle: 'hidden',
    show: false,
    title: 'FF-AD5X BambOrca Slicer',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('window:maximize-toggle', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });

  ipcMain.handle('window:close', () => {
    mainWindow?.close();
  });

  ipcMain.handle('dialog:open-model', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Importar Modelo 3D para Flashforge AD5X',
      properties: ['openFile'],
      filters: [
        { name: 'Modelos 3D (GLB, GLTF, FBX, STL, OBJ, 3MF)', extensions: ['glb', 'gltf', 'fbx', 'stl', 'obj', '3mf'] },
        { name: 'Todos os arquivos', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0];
    const buf = fs.readFileSync(filePath);
    return {
      name: path.basename(filePath),
      buffer: new Uint8Array(buf),
    };
  });

  ipcMain.handle(
    'dialog:save-file',
    async (
      _event,
      options: {
        defaultPath: string;
        filters: Array<{ name: string; extensions: string[] }>;
        data: Uint8Array | string;
      }
    ) => {
      if (!mainWindow) return { saved: false };
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Exportar arquivo para Flashforge AD5X',
        defaultPath: options.defaultPath,
        filters: options.filters,
      });
      if (result.canceled || !result.filePath) {
        return { saved: false };
      }
      if (typeof options.data === 'string') {
        fs.writeFileSync(result.filePath, options.data, 'utf-8');
      } else {
        fs.writeFileSync(result.filePath, Buffer.from(options.data));
      }
      return { saved: true, filePath: result.filePath };
    }
  );

  ipcMain.handle('dialog:pick-executable', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Selecionar Executável OrcaSlicer / Orca-Flashforge',
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [{ name: 'Executável Windows', extensions: ['exe'] }]
          : [{ name: 'Todos os arquivos', extensions: ['*'] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('store:save', (_event, key: string, value: unknown) => {
    const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, '_');
    const target = path.join(getStoreDir(), `${safeKey}.json`);
    fs.writeFileSync(target, JSON.stringify(value, null, 2), 'utf-8');
    return true;
  });

  ipcMain.handle('store:load', (_event, key: string) => {
    const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, '_');
    const target = path.join(getStoreDir(), `${safeKey}.json`);
    if (!fs.existsSync(target)) return null;
    try {
      return JSON.parse(fs.readFileSync(target, 'utf-8'));
    } catch {
      return null;
    }
  });

  ipcMain.handle('ad5x:discover', () => discoverAD5XPrinters());

  ipcMain.handle('ad5x:detail', async (_event, config: AD5XConnectionConfig) => {
    try {
      const data = await getAD5XDetail(config);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(
    'ad5x:control',
    async (_event, config: AD5XConnectionConfig, command: 'pause' | 'resume' | 'cancel' | 'led_on' | 'led_off') => {
      try {
        return await sendAD5XControl(config, command);
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle(
    'ad5x:set-temp',
    async (_event, config: AD5XConnectionConfig, targets: { nozzle?: number; bed?: number }) => {
      try {
        return await setAD5XTemperature(config, targets);
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle('ad5x:home', async (_event, config: AD5XConnectionConfig) => {
    try {
      return await homeAD5X(config);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(
    'ad5x:ifs-control',
    async (_event, config: AD5XConnectionConfig, action: 'load' | 'unload' | 'cancel', slot: 1 | 2 | 3 | 4) => {
      try {
        return await controlAD5XIfs(config, action, slot);
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle(
    'ad5x:ifs-config',
    async (
      _event,
      config: AD5XConnectionConfig,
      slot: 1 | 2 | 3 | 4,
      materialName: string,
      colorHex: string
    ) => {
      try {
        return await configureAD5XIfsSlot(config, slot, materialName, colorHex);
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle('ad5x:gcode-list', async (_event, config: AD5XConnectionConfig) => {
    try {
      return await listAD5XFiles(config);
    } catch (err) {
      return { ok: false, files: [], error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(
    'ad5x:upload-print',
    async (
      _event,
      payload: {
        config: AD5XConnectionConfig;
        fileName: string;
        fileBytes: Uint8Array;
        printNow: boolean;
        levelingBeforePrint: boolean;
        flowCalibration: boolean;
        useMatlStation: boolean;
        gcodeToolCnt: number;
        materialMappings: AD5XMaterialMapping[];
      }
    ) => {
      try {
        return await uploadAndPrintAD5X({
          ...payload,
          fileBuffer: Buffer.from(payload.fileBytes),
        });
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle('ad5x:ping-tcp', async (_event, ip: string, tcpPort = 8899) => {
    try {
      const output = await queryTcp8899(ip, '~M115\r\n', 3000, tcpPort);
      return { ok: true, output };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('ad5x:send-tcp-gcode', async (_event, ip: string, command: string, tcpPort = 8899) => {
    try {
      return await sendTcp8899Gcode(ip, command, tcpPort);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('ad5x:tcp-telemetry', async (_event, ip: string, tcpPort = 8899) => {
    try {
      const data = await getTcp8899Telemetry(ip, tcpPort);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('ad5x:scan-ports', (_event, ip: string) => scanPrinterPorts(ip));

  ipcMain.handle('shell:open-external', async (_event, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
      return true;
    }
    return false;
  });

  ipcMain.handle('moonraker:detail', async (_event, ip: string, port = 7125) => {
    try {
      const data = await getMoonrakerDetail(ip, port);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('moonraker:gcode', async (_event, ip: string, script: string, port = 7125) => {
    try {
      return await sendMoonrakerGcode(ip, script, port);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(
    'moonraker:upload',
    async (
      _event,
      payload: {
        ip: string;
        port?: number;
        fileName: string;
        fileBytes: Uint8Array;
        printNow: boolean;
      }
    ) => {
      try {
        return await uploadMoonrakerFile(
          payload.ip,
          payload.fileName,
          Buffer.from(payload.fileBytes),
          payload.printNow,
          payload.port ?? 7125
        );
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle('orca:detect', (_event, customPath?: string) => detectOrcaCli(customPath));
  ipcMain.handle('orca:slice-cli', (_event, req: OrcaSliceCliRequest) => sliceWithOrcaCli(req));
  ipcMain.handle(
    'orca:install-profiles',
    (
      _event,
      payload: {
        machines: Array<{ fileName: string; content: string }>;
        processes: Array<{ fileName: string; content: string }>;
        filaments: Array<{ fileName: string; content: string }>;
      }
    ) => installProfilesToOrca(payload)
  );
  ipcMain.handle(
    'orca:open-gui',
    (_event, options: { executablePath: string; modelBytes: Uint8Array; fileName: string }) =>
      openModelInOrcaGui(options)
  );
  ipcMain.handle('agent:ollama-models', (_event, baseUrl?: string) => listOllamaModels(baseUrl));
  ipcMain.handle(
    'agent:chat',
    (_event, config: AgentProviderConfig, messages: AgentChatMessage[]) =>
      chatWithLocalLlm(config, messages)
  );
  ipcMain.handle('camera:start-rtsp', (_event, rtspUrl: string) => startRtspToMjpegProxy(rtspUrl));
  ipcMain.handle('camera:stop-rtsp', () => {
    stopRtspProxy();
    return true;
  });
  ipcMain.handle('aiSeg:health', (_event, endpointUrl: string, apiKey?: string) =>
    checkAiSegmenterHealth(endpointUrl, apiKey)
  );
  ipcMain.handle(
    'aiSeg:segment',
    (
      _event,
      payload: {
        endpointUrl: string;
        apiKey?: string;
        modelBytes: Uint8Array;
        fileName: string;
        numParts: number;
        numIfsColors: number;
        backend: string;
        paletteHex?: string[];
      }
    ) => runAiMeshSegmentation(payload)
  );
  ipcMain.handle('aiSeg:open-folder', () => openAiSegmenterFolder());
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerIpcHandlers();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    stopRtspProxy();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}

import {
  Activity,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  Flame,
  FolderSearch,
  Lightbulb,
  Network,
  Pause,
  Play,
  Radar,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  Terminal,
  Thermometer,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import { generateQuickSwapFilamentJson, generateZModQuickSwapConfig } from '../data/ad5xPresets';
import { triggerDesktopOrBrowserDownload } from '../engine/export3mf';
import type {
  AD5XTelemetry,
  FirmwareMode,
  FlushSettings,
  IfsSlot,
  PrinterConnectionSettings,
  PrintJobRecord,
  SliceResult,
} from '../types/slicer';
import { CameraMonitorCard } from './CameraMonitorCard';

interface DevicePanelProps {
  connection: PrinterConnectionSettings;
  onUpdateConnection: (patch: Partial<PrinterConnectionSettings>) => void;
  telemetry: AD5XTelemetry;
  onRefreshTelemetry: () => void;
  onSendControl: (cmd: 'pause' | 'resume' | 'cancel' | 'led_on' | 'led_off') => void;
  onSendMoonrakerMacro: (script: string) => void;
  onSetTemperature: (targets: { nozzle?: number; bed?: number }) => void;
  onHomeAxes: () => void;
  onIfsBayAction: (action: 'load' | 'unload' | 'cancel', slotId: 1 | 2 | 3 | 4) => void;
  onSyncIfsFromPrinter: () => void;
  onSendSlicedPrint: (mapping: Record<number, number>, printNow: boolean) => void;
  onAnalyzeCameraSnapshot: (base64Jpeg: string, modeLabel: string) => Promise<string>;
  firmwareMode: FirmwareMode;
  onFirmwareModeChange: (mode: FirmwareMode) => void;
  slots: IfsSlot[];
  flush: FlushSettings;
  sliceResult: SliceResult | null;
  jobHistory: PrintJobRecord[];
  statusLog: string;
  livePolling: boolean;
  onToggleLivePolling: (v: boolean) => void;
  orcaEngine: {
    detected: boolean;
    bundled: boolean;
    executablePath: string;
    version: string;
    label: string;
  };
  useOrcaEngine: boolean;
  onToggleUseOrcaEngine: (v: boolean) => void;
  onRefreshOrcaEngine: (customPath?: string) => Promise<void>;
  onInstallOrcaProfiles: () => Promise<void>;
}

function hexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full || '808080', 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function redmeanDist2(aHex: string, bHex: string): number {
  const [r1, g1, b1] = hexRgb(aHex);
  const [r2, g2, b2] = hexRgb(bHex);
  const rMean = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return (2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db;
}

function computeSmartSlotMap(
  usedSlots: number[],
  slots: IfsSlot[],
  bays: AD5XTelemetry['ifsBays']
): Record<number, number> {
  const loadedBays = bays.filter((b) => b.loaded);
  const pool = loadedBays.length > 0 ? loadedBays : bays;
  const out: Record<number, number> = { 0: 1, 1: 2, 2: 3, 3: 4 };
  const taken = new Set<number>();

  for (const toolIdx of usedSlots) {
    const toolColor = slots[toolIdx]?.colorHex ?? '#808080';
    let bestBay = pool[0]?.slotId ?? toolIdx + 1;
    let bestDist = Infinity;
    for (const bay of pool) {
      const dist = redmeanDist2(toolColor, bay.colorHex) + (taken.has(bay.slotId) ? 1e9 : 0);
      if (dist < bestDist) {
        bestDist = dist;
        bestBay = bay.slotId;
      }
    }
    out[toolIdx] = bestBay;
    taken.add(bestBay);
  }
  return out;
}

const ZMOD_STEPS = [
  {
    id: 'usb_fat32',
    title: '1. Formate um pendrive em FAT32 e baixe o Z-Mod oficial para AD5X',
    detail: 'Baixe o arquivo AD5X-zmod-*.tgz na página Releases do ghzserg/zmod e copie para a raiz do pendrive (sem descompactar).',
  },
  {
    id: 'usb_flash',
    title: '2. Instale na AD5X (100% reversível para Stock depois)',
    detail: 'Desligue a AD5X, espete o pendrive, ligue a impressora e aguarde reiniciar. Retire o pendrive e reinicie novamente.',
  },
  {
    id: 'fluidd_update',
    title: '3. Conecte aqui pela porta 7125 (Moonraker) e atualize módulos no Fluidd',
    detail: 'Abra http://IP_DA_AD5X no navegador ou clique em "Testar Portas" aqui ao lado — a porta 7125 ficará VERDE.',
  },
  {
    id: 'nopoop_quickswap',
    title: '4. Desative o Poop fixo de 90mm×2 e instale o QuickSwap-5X',
    detail: 'Execute USE_TRASH_ON_PRINT=0 + FIX_SCV=1 + LOAD_ZOFFSET=1 em 1 clique abaixo, ative GuppyScreen/DISPLAY_OFF e instale o plugin QuickSwap-5X com nosso filament.json!',
  },
];

export function DevicePanel({
  connection,
  onUpdateConnection,
  telemetry,
  onRefreshTelemetry,
  onSendControl,
  onSendMoonrakerMacro,
  onSetTemperature,
  onHomeAxes,
  onIfsBayAction,
  onSyncIfsFromPrinter,
  onSendSlicedPrint,
  onAnalyzeCameraSnapshot,
  firmwareMode,
  onFirmwareModeChange,
  slots,
  flush,
  sliceResult,
  jobHistory,
  statusLog,
  livePolling,
  onToggleLivePolling,
  orcaEngine,
  useOrcaEngine,
  onToggleUseOrcaEngine,
  onRefreshOrcaEngine,
  onInstallOrcaProfiles,
}: DevicePanelProps) {
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<Array<{ ip: string; name: string; serialNumber: string }>>([]);
  const [scanningPorts, setScanningPorts] = useState(false);
  const [portResults, setPortResults] = useState<Array<{ port: number; label: string; open: boolean }>>([]);
  const [slotMap, setSlotMap] = useState<Record<number, number>>({ 0: 1, 1: 2, 2: 3, 3: 4 });
  const [showMacroPreview, setShowMacroPreview] = useState(false);
  const [consoleCmd, setConsoleCmd] = useState('');
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});

  const openExternal = (url: string) => {
    if (window.electronAPI?.openExternalUrl) {
      void window.electronAPI.openExternalUrl(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleDiscover = async () => {
    setDiscovering(true);
    try {
      if (window.electronAPI?.discoverAD5X) {
        const list = await window.electronAPI.discoverAD5X();
        setDiscovered(list);
      } else {
        setDiscovered([{ ip: '192.168.100.222', name: 'Flashforge AD5X (Simulado)', serialNumber: 'SNAD5X2026001' }]);
      }
    } finally {
      setDiscovering(false);
    }
  };

  const handleScanPorts = async () => {
    if (!connection.ip) return;
    setScanningPorts(true);
    try {
      if (window.electronAPI?.scanPrinterPorts) {
        const res = await window.electronAPI.scanPrinterPorts(connection.ip);
        setPortResults(res);
        const hasMoonraker = res.find((p) => p.port === 7125 && p.open);
        if (hasMoonraker) {
          onUpdateConnection({ protocol: 'moonraker_7125', port: 7125, simulationMode: false });
          onFirmwareModeChange('zmod_quickswap');
        }
      }
    } finally {
      setScanningPorts(false);
    }
  };

  const handleDetectOrca = async () => {
    await onRefreshOrcaEngine(connection.orcaCliPath || undefined);
  };

  const handlePickOrcaExe = async () => {
    if (!window.electronAPI?.pickExecutableDialog) return;
    const picked = await window.electronAPI.pickExecutableDialog();
    if (picked) {
      onUpdateConnection({ orcaCliPath: picked });
      await onRefreshOrcaEngine(picked);
    }
  };

  const handleDownloadZModCfg = async () => {
    const cfg = generateZModQuickSwapConfig(flush, slots);
    await triggerDesktopOrBrowserDownload({
      fileName: 'ad5x_bamborca_macros.cfg',
      data: cfg,
      filters: [{ name: 'Klipper Config (.cfg)', extensions: ['cfg'] }],
    });
  };

  const handleDownloadQuickSwapJson = async () => {
    const json = generateQuickSwapFilamentJson(flush, slots);
    await triggerDesktopOrBrowserDownload({
      fileName: 'filament.json',
      data: json,
      filters: [{ name: 'QuickSwap-5X Filament JSON (.json)', extensions: ['json'] }],
    });
  };

  const handleConsoleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = consoleCmd.trim();
    if (!cmd) return;
    onSendMoonrakerMacro(cmd);
    setConsoleCmd('');
  };

  return (
    <div className="flex-1 h-full bg-[#16181c] overflow-y-auto p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Top Row: Connection + Live Telemetry */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Connection & Protocol Card */}
          <div className="lg:col-span-5 bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {telemetry.online ? (
                  <Wifi className="w-4 h-4 text-[#00c978]" />
                ) : (
                  <WifiOff className="w-4 h-4 text-[#f87171]" />
                )}
                <h2 className="text-[14px] font-bold text-white">Conexão LAN — Flashforge AD5X</h2>
              </div>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px] text-[#38bdf8] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={livePolling}
                    onChange={(e) => onToggleLivePolling(e.target.checked)}
                    className="accent-[#00b36b]"
                  />
                  <span>Auto 3s</span>
                </label>
                <label className="flex items-center gap-1.5 text-[11px] text-[#34d399] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={connection.simulationMode}
                    onChange={(e) => onUpdateConnection({ simulationMode: e.target.checked })}
                    className="accent-[#00b36b]"
                  />
                  <span>Simulação</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 bg-[#131519] p-1 rounded-lg border border-[#2b303a]">
              <button
                onClick={() => {
                  onUpdateConnection({ protocol: 'stock_8898', port: 8898 });
                  onFirmwareModeChange('stock');
                }}
                className={`py-1.5 rounded text-[11px] font-semibold cursor-pointer ${
                  connection.protocol === 'stock_8898'
                    ? 'bg-[#282d38] text-[#00c978]'
                    : 'text-[#8c95a6] hover:text-white'
                }`}
              >
                Firmware Stock (8898/8899)
              </button>
              <button
                onClick={() => {
                  onUpdateConnection({ protocol: 'moonraker_7125', port: 7125 });
                  onFirmwareModeChange('zmod_quickswap');
                }}
                className={`py-1.5 rounded text-[11px] font-semibold cursor-pointer ${
                  connection.protocol === 'moonraker_7125'
                    ? 'bg-[#282d38] text-[#00c978]'
                    : 'text-[#8c95a6] hover:text-white'
                }`}
              >
                Z-Mod / Moonraker (7125)
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-[12px]">
              <label className="col-span-2 space-y-1">
                <span className="text-[#9aa3b2] text-[11px]">IP da AD5X na Rede Local</span>
                <input
                  type="text"
                  placeholder="192.168.100.222"
                  value={connection.ip}
                  onChange={(e) => onUpdateConnection({ ip: e.target.value })}
                  className="w-full bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-white"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#9aa3b2] text-[11px]">Porta</span>
                <input
                  type="number"
                  value={connection.port}
                  onChange={(e) => onUpdateConnection({ port: Number(e.target.value) || 7125 })}
                  className="w-full bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-white"
                />
              </label>
            </div>

            {connection.protocol === 'stock_8898' && (
              <div className="grid grid-cols-2 gap-2.5 text-[12px]">
                <label className="space-y-1">
                  <span className="text-[#9aa3b2] text-[11px]">Número de Série</span>
                  <input
                    type="text"
                    placeholder="SN..."
                    value={connection.serialNumber}
                    onChange={(e) => onUpdateConnection({ serialNumber: e.target.value })}
                    className="w-full bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#9aa3b2] text-[11px]">Check Code (LAN Mode)</span>
                  <input
                    type="password"
                    placeholder="Código da tela AD5X"
                    value={connection.checkCode}
                    onChange={(e) => onUpdateConnection({ checkCode: e.target.value })}
                    className="w-full bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-white"
                  />
                </label>
              </div>
            )}

            <div className="grid grid-cols-3 gap-1.5">
              <button
                onClick={handleDiscover}
                disabled={discovering}
                className="py-1.5 px-2 rounded bg-[#252932] hover:bg-[#303643] border border-[#384050] text-[11px] text-[#e5e7eb] flex items-center justify-center gap-1 cursor-pointer"
              >
                <Radar className={`w-3.5 h-3.5 text-[#38bdf8] ${discovering ? 'animate-spin' : ''}`} />
                <span>Descobrir</span>
              </button>
              <button
                onClick={handleScanPorts}
                disabled={scanningPorts}
                className="py-1.5 px-2 rounded bg-[#252932] hover:bg-[#303643] border border-[#384050] text-[11px] text-[#e5e7eb] flex items-center justify-center gap-1 cursor-pointer"
              >
                <Network className="w-3.5 h-3.5 text-[#f59e0b]" />
                <span>{scanningPorts ? 'Testando...' : 'Testar Portas'}</span>
              </button>
              <button
                onClick={onRefreshTelemetry}
                className="py-1.5 px-2 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-semibold text-[11px] flex items-center justify-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Conectar</span>
              </button>
            </div>

            {portResults.length > 0 && (
              <div className="bg-[#131519] border border-[#2a2f3a] rounded-lg p-2.5 space-y-1 text-[11px]">
                <div className="text-[10px] uppercase tracking-wider text-[#8c95a6] font-semibold">
                  Diagnóstico de Portas em {connection.ip}
                </div>
                {portResults.map((p) => (
                  <div key={p.port} className="flex items-center justify-between font-mono-num">
                    <span className="text-[#cbd5e1]">
                      :{p.port} <span className="text-[#7c8596]">({p.label})</span>
                    </span>
                    <span className={p.open ? 'text-[#34d399] font-semibold' : 'text-[#6c7586]'}>
                      {p.open ? 'ABERTA' : 'FECHADA'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {discovered.length > 0 && (
              <div className="space-y-1">
                {discovered.map((d) => (
                  <button
                    key={d.ip}
                    onClick={() =>
                      onUpdateConnection({
                        ip: d.ip,
                        serialNumber: d.serialNumber || connection.serialNumber,
                      })
                    }
                    className="w-full text-left px-2.5 py-1.5 rounded bg-[#14161a] hover:bg-[#232732] border border-[#2f3542] text-[11px] font-mono-num flex items-center justify-between cursor-pointer"
                  >
                    <span className="text-white">{d.name}</span>
                    <span className="text-[#34d399]">{d.ip}</span>
                  </button>
                ))}
              </div>
            )}

            {statusLog && (
              <div className="text-[11px] font-mono-num bg-[#131519] border border-[#2a2f3a] rounded px-2.5 py-2 text-[#9aa3b2] whitespace-pre-wrap">
                {statusLog}
              </div>
            )}
          </div>

          {/* Right: Live Telemetry + Controls + IFS Bay Reader */}
          <div className="lg:col-span-7 bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-bold text-white">{telemetry.printerName}</h2>
                  <span
                    className={`text-[10px] font-mono-num px-2 py-0.5 rounded-full uppercase font-semibold ${
                      telemetry.status === 'printing'
                        ? 'bg-[#00b36b]/20 text-[#34d399]'
                        : telemetry.status === 'paused'
                          ? 'bg-[#f59e0b]/20 text-[#fbbf24]'
                          : telemetry.status === 'error'
                            ? 'bg-[#ef4444]/20 text-[#f87171]'
                            : 'bg-[#2a2f3a] text-[#cbd5e1]'
                    }`}
                  >
                    {telemetry.status}
                  </span>
                </div>
                <span className="text-[11px] text-[#8c95a6] font-mono-num">
                  Firmware: {telemetry.firmwareVersion} • Arquivo: {telemetry.currentFile || 'Nenhum'}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {connection.protocol === 'moonraker_7125' && connection.ip && (
                  <button
                    onClick={() => openExternal(`http://${connection.ip}`)}
                    title="Abrir Fluidd no navegador"
                    className="px-2.5 py-1.5 rounded bg-[#252932] hover:bg-[#313744] text-[#38bdf8] border border-[#353b48] text-[11px] flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>Fluidd</span>
                  </button>
                )}
                <button
                  onClick={() => onSendControl(telemetry.status === 'paused' ? 'resume' : 'pause')}
                  title="Pausar / Retomar"
                  className="p-2 rounded bg-[#252932] hover:bg-[#313744] text-[#fbbf24] border border-[#353b48] cursor-pointer"
                >
                  {telemetry.status === 'paused' ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={() => onSendControl('cancel')}
                  title="Parar impressão"
                  className="p-2 rounded bg-[#252932] hover:bg-[#ef4444]/20 text-[#f87171] border border-[#353b48] cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => onSendControl(telemetry.ledOn ? 'led_off' : 'led_on')}
                  title="Alternar LED"
                  className={`p-2 rounded border cursor-pointer ${
                    telemetry.ledOn
                      ? 'bg-[#f59e0b]/15 border-[#f59e0b]/50 text-[#fbbf24]'
                      : 'bg-[#252932] border-[#353b48] text-[#9aa3b2]'
                  }`}
                >
                  <Lightbulb className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Live Sensors */}
            <div className="grid grid-cols-4 gap-2.5">
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="flex items-center gap-1 text-[10px] text-[#8c95a6]">
                  <Flame className="w-3 h-3 text-[#f97316]" />
                  <span>Bico (300 °C)</span>
                </div>
                <div className="text-[16px] font-bold font-mono-num text-white mt-0.5">
                  {telemetry.nozzleTemp.toFixed(1)}°
                  <span className="text-[11px] text-[#6c7586] font-normal">/{telemetry.nozzleTarget}°</span>
                </div>
              </div>
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="flex items-center gap-1 text-[10px] text-[#8c95a6]">
                  <Thermometer className="w-3 h-3 text-[#38bdf8]" />
                  <span>Mesa (110 °C)</span>
                </div>
                <div className="text-[16px] font-bold font-mono-num text-white mt-0.5">
                  {telemetry.bedTemp.toFixed(1)}°
                  <span className="text-[11px] text-[#6c7586] font-normal">/{telemetry.bedTarget}°</span>
                </div>
              </div>
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="flex items-center gap-1 text-[10px] text-[#8c95a6]">
                  <Activity className="w-3 h-3 text-[#00c978]" />
                  <span>Progresso</span>
                </div>
                <div className="text-[16px] font-bold font-mono-num text-[#34d399] mt-0.5">
                  {telemetry.progress}%
                </div>
              </div>
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="text-[10px] text-[#8c95a6]">Camada / Fan</div>
                <div className="text-[14px] font-bold font-mono-num text-white mt-0.5">
                  {telemetry.currentLayer}/{telemetry.totalLayers}
                  <span className="text-[11px] text-[#38bdf8] ml-1.5">{telemetry.fanSpeedPercent}%</span>
                </div>
              </div>
            </div>

            {/* Quick AD5X Hardware Controls (Simulation, Stock 8898, Z-Mod Moonraker) */}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                onClick={() => onSetTemperature({ nozzle: 215, bed: 55 })}
                className="px-2.5 py-1 rounded bg-[#232732] hover:bg-[#2f3544] border border-[#353b48] text-[#fbbf24] font-medium cursor-pointer"
                title="Pré-aquecer PLA (Bico 215°C / Mesa 55°C)"
              >
                PLA (215°/55°)
              </button>
              <button
                onClick={() => onSetTemperature({ nozzle: 245, bed: 75 })}
                className="px-2.5 py-1 rounded bg-[#232732] hover:bg-[#2f3544] border border-[#353b48] text-[#fb923c] font-medium cursor-pointer"
                title="Pré-aquecer PETG (Bico 245°C / Mesa 75°C)"
              >
                PETG (245°/75°)
              </button>
              <button
                onClick={() => onSetTemperature({ nozzle: 0, bed: 0 })}
                className="px-2.5 py-1 rounded bg-[#232732] hover:bg-[#2f3544] border border-[#353b48] text-[#38bdf8] font-medium cursor-pointer"
                title="Desligar aquecedores (Esfriar)"
              >
                Esfriar (0°)
              </button>
              <button
                onClick={onHomeAxes}
                className="px-2.5 py-1 rounded bg-[#232732] hover:bg-[#2f3544] border border-[#353b48] text-[#e5e7eb] font-medium cursor-pointer"
                title="Referenciar eixos (Home G28)"
              >
                Home (G28)
              </button>
            </div>

            {/* IFS Physical 4-Bay Status + Mapper */}
            <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-white">
                  Módulo IFS — 4 Canais Físicos & Mapeamento do Projeto
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={onSyncIfsFromPrinter}
                    className="px-2 py-0.5 rounded bg-[#232833] hover:bg-[#2f3645] border border-[#38bdf8]/40 text-[#7dd3fc] text-[10px] font-semibold cursor-pointer"
                    title="Copia cores e materiais detectados nas baias físicas da AD5X para os canais C1–C4 do fatiador"
                  >
                    Ler IFS da AD5X → Fatiador
                  </button>
                  <span className="text-[10px] font-mono-num text-[#9aa3b2]">
                    {sliceResult ? `${sliceResult.usedSlots.length} cores no projeto` : 'Fatie um projeto para enviar'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {telemetry.ifsBays.map((bay) => (
                  <div
                    key={bay.slotId}
                    className={`rounded-md p-2 border text-center space-y-1 ${
                      bay.active ? 'bg-[#00b36b]/12 border-[#00b36b]' : 'bg-[#1c1f26] border-[#2e3340]'
                    }`}
                  >
                    <div className="flex items-center justify-center gap-1.5">
                      <span
                        className="w-3.5 h-3.5 rounded-full border border-white/25"
                        style={{ backgroundColor: bay.colorHex }}
                      />
                      <span className="text-[11px] font-mono-num font-bold text-white">Bay {bay.slotId}</span>
                    </div>
                    <div className="text-[11px] text-[#cbd5e1]">{bay.loaded ? bay.materialName : 'Vazio'}</div>
                    {bay.active && <div className="text-[9px] text-[#34d399] font-semibold">NO BICO</div>}
                    <div className="flex items-center justify-center gap-1 pt-0.5">
                      <button
                        onClick={() => onIfsBayAction('load', bay.slotId as 1 | 2 | 3 | 4)}
                        title={`Carregar Bay ${bay.slotId}`}
                        className="px-1.5 py-0.5 rounded bg-[#252a36] hover:bg-[#00b36b]/25 text-[9px] text-[#34d399] cursor-pointer"
                      >
                        Carregar
                      </button>
                      <button
                        onClick={() => onIfsBayAction('unload', bay.slotId as 1 | 2 | 3 | 4)}
                        title={`Descarregar Bay ${bay.slotId}`}
                        className="px-1.5 py-0.5 rounded bg-[#252a36] hover:bg-[#f59e0b]/25 text-[9px] text-[#fbbf24] cursor-pointer"
                      >
                        Recuar
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {sliceResult && (
                <div className="pt-2 border-t border-[#262b35] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {sliceResult.usedSlots.map((toolIdx) => (
                      <div
                        key={toolIdx}
                        className="flex items-center gap-1.5 bg-[#1e222b] border border-[#323846] rounded px-2 py-1 text-[11px]"
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: slots[toolIdx]?.colorHex }}
                        />
                        <span className="font-mono-num text-white">T{toolIdx}</span>
                        <span className="text-[#7c8596]">→</span>
                        <select
                          aria-label={`Mapear T${toolIdx} para baia IFS`}
                          value={slotMap[toolIdx] ?? toolIdx + 1}
                          onChange={(e) =>
                            setSlotMap((prev) => ({ ...prev, [toolIdx]: Number(e.target.value) }))
                          }
                          className="bg-[#121418] text-white font-mono-num rounded px-1"
                        >
                          {[1, 2, 3, 4].map((bayId) => (
                            <option key={bayId} value={bayId}>
                              IFS {bayId}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                    <button
                      onClick={() =>
                        setSlotMap(computeSmartSlotMap(sliceResult.usedSlots, slots, telemetry.ifsBays))
                      }
                      className="px-2 py-1 rounded bg-[#252932] hover:bg-[#313744] border border-[#38bdf8]/40 text-[#7dd3fc] text-[10px] font-semibold cursor-pointer"
                      title="Associa automaticamente cada cor do fatiamento à baia física mais próxima no IFS"
                    >
                      Auto-Mapear Cores
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => onSendSlicedPrint(slotMap, false)}
                      className="px-3 py-1.5 rounded bg-[#252932] hover:bg-[#313744] text-white text-[11px] font-medium cursor-pointer"
                    >
                      Apenas Enviar
                    </button>
                    <button
                      onClick={() => onSendSlicedPrint(slotMap, true)}
                      className="px-3.5 py-1.5 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-bold text-[11px] flex items-center gap-1.5 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Enviar e Imprimir (.gcode.3mf)</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Real Multi-Source Camera & Ollama Vision Monitor */}
        <CameraMonitorCard
          printerIp={connection.ip}
          defaultMjpegUrl={telemetry.cameraStreamUrl}
          isPrinting={telemetry.status === 'printing'}
          onAnalyzeSnapshot={onAnalyzeCameraSnapshot}
          onOpenExternal={openExternal}
        />

        {/* Bottom Row: Complete Z-Mod + QuickSwap-5X Upgrade Wizard & Klipper Console + Orca CLI */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Z-Mod + QuickSwap-5X + Nopoop Upgrade & Control Center */}
          <div className="lg:col-span-7 bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-[#00c978]" />
                <h3 className="text-[14px] font-bold text-white">
                  Kit Upgrade AD5X — Z-Mod + Nopoop + QuickSwap-5X (Fim dos 90mm×2!)
                </h3>
              </div>
              <span className="text-[10px] font-mono-num px-2 py-0.5 rounded bg-[#00b36b]/15 text-[#34d399]">
                Economia de 55–80% na purga
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-[11px]">
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="text-[#8c95a6]">Poop por Troca</div>
                <div className="font-mono-num text-[14px] font-bold text-white mt-1">
                  180mm <span className="text-[#00c978]">→ 0mm*</span>
                </div>
                <div className="text-[10px] text-[#6c7586] mt-0.5">USE_TRASH_ON_PRINT=0</div>
              </div>
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="text-[#8c95a6]">Retract-Before-Cut</div>
                <div className="font-mono-num text-[14px] font-bold text-white mt-1">
                  0mm <span className="text-[#00c978]">→ 20mm</span>
                </div>
                <div className="text-[10px] text-[#6c7586] mt-0.5">QuickSwap filament.json</div>
              </div>
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="text-[#8c95a6]">Tempo por Troca</div>
                <div className="font-mono-num text-[14px] font-bold text-white mt-1">
                  66s <span className="text-[#00c978]">→ 38s</span>
                </div>
                <div className="text-[10px] text-[#6c7586] mt-0.5">Troca paralela + KAMP</div>
              </div>
            </div>

            {/* Interactive Step-by-Step Z-Mod Installation Checklist */}
            <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-white flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#38bdf8]" />
                  <span>Passo a Passo Seguro do Upgrade (Pendrive FAT32)</span>
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    onClick={() => openExternal('https://github.com/ghzserg/zmod/releases')}
                    className="px-2 py-0.5 rounded bg-[#232833] hover:bg-[#2f3645] text-[#34d399] text-[10px] font-mono-num cursor-pointer"
                  >
                    Baixar Z-Mod ↗
                  </button>
                  <button
                    onClick={() => openExternal('https://github.com/ninjamida/quickswap-5x')}
                    className="px-2 py-0.5 rounded bg-[#232833] hover:bg-[#2f3645] text-[#7dd3fc] text-[10px] font-mono-num cursor-pointer"
                  >
                    QuickSwap-5X ↗
                  </button>
                  <button
                    onClick={() => openExternal('https://github.com/ghzserg/zmod/wiki/Setup_en')}
                    className="px-2 py-0.5 rounded bg-[#232833] hover:bg-[#2f3645] text-[#cbd5e1] text-[10px] font-mono-num cursor-pointer"
                  >
                    Wiki Oficial ↗
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                {ZMOD_STEPS.map((st) => (
                  <label
                    key={st.id}
                    className="flex items-start gap-2.5 p-2 rounded bg-[#1b1f27] border border-[#2a2f3a] cursor-pointer text-[11px]"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(checkedSteps[st.id])}
                      onChange={(e) => setCheckedSteps((prev) => ({ ...prev, [st.id]: e.target.checked }))}
                      className="mt-0.5 accent-[#00b36b]"
                    />
                    <div>
                      <div className={`font-semibold ${checkedSteps[st.id] ? 'line-through text-[#6c7586]' : 'text-white'}`}>
                        {st.title}
                      </div>
                      <div className="text-[#9aa3b2] text-[10px] mt-0.5">{st.detail}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            {/* 1-Click Z-Mod / QuickSwap Moonraker Macros */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#8c95a6]">
                {connection.protocol === 'moonraker_7125'
                  ? 'Comandos Z-Mod & QuickSwap-5X em 1 Clique (via Moonraker :7125)'
                  : 'Comandos Rápidos (requer Z-Mod :7125) / Console TCP (:8899)'}
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                {[
                  {
                    label: 'Zerar Poop do Firmware (Nopoop)',
                    cmd: 'SAVE_ZMOD_DATA USE_TRASH_ON_PRINT=0',
                  },
                  {
                    label: 'Ativar Fix SCV + Load Z-Offset',
                    cmd: 'SAVE_ZMOD_DATA FIX_SCV=1 LOAD_ZOFFSET=1',
                  },
                  {
                    label: 'Calibrar Input Shaper (X/Y)',
                    cmd: 'ZSHAPER X=1 Y=1',
                  },
                  {
                    label: 'QuickSwap: Calibrar Vel. IFS (C1)',
                    cmd: 'QS_IFS_CALIBRATION_SPEED CHANNEL=1',
                  },
                  {
                    label: 'QuickSwap: Calibrar Recuo Combinado',
                    cmd: 'QS_IFS_CALIBRATION_COMBINED_UNLOAD',
                  },
                  {
                    label: 'KAMP: Malha Adaptativa Agora',
                    cmd: 'BED_MESH_CALIBRATE ADAPTIVE=1',
                  },
                ].map((m) => (
                  <button
                    key={m.cmd}
                    onClick={() => onSendMoonrakerMacro(m.cmd)}
                    title={m.cmd}
                    className="text-left px-2.5 py-1.5 rounded bg-[#232732] hover:bg-[#2d3342] border border-[#343b49] text-[#e5e7eb] cursor-pointer"
                  >
                    <div className="font-medium text-white truncate">{m.label}</div>
                    <div className="text-[9px] font-mono-num text-[#34d399] truncate">{m.cmd}</div>
                  </button>
                ))}
              </div>

              <form onSubmit={handleConsoleSubmit} className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  value={consoleCmd}
                  onChange={(e) => setConsoleCmd(e.target.value)}
                  placeholder={
                    connection.protocol === 'moonraker_7125'
                      ? 'Console Klipper direto (ex: M115, SAVE_ZMOD_DATA, ZFLASH)...'
                      : 'Console TCP Stock 8899 (ex: ~M115, ~M105, ~G28)...'
                  }
                  className="flex-1 bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-[11px] text-white"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded bg-[#252932] hover:bg-[#313744] border border-[#384050] text-[#34d399] text-[11px] font-semibold cursor-pointer"
                >
                  Enviar
                </button>
              </form>
            </div>

            {/* Config File Downloads */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                onClick={handleDownloadQuickSwapJson}
                className="px-3 py-1.5 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-semibold text-[11px] flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Baixar filament.json (QuickSwap-5X)</span>
              </button>
              <button
                onClick={handleDownloadZModCfg}
                className="px-3 py-1.5 rounded bg-[#252932] hover:bg-[#313744] border border-[#00b36b]/40 text-[#34d399] font-semibold text-[11px] flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Baixar ad5x_bamborca_macros.cfg</span>
              </button>
              <button
                onClick={() => setShowMacroPreview((v) => !v)}
                className="px-2.5 py-1.5 rounded bg-[#252932] hover:bg-[#313744] text-[#d1d5db] text-[11px] flex items-center gap-1 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-[#38bdf8]" />
                <span>{showMacroPreview ? 'Ocultar' : 'Ver Código'}</span>
              </button>
            </div>

            {showMacroPreview && (
              <pre className="p-3 bg-[#111317] border border-[#2a2f3a] rounded-lg text-[10px] font-mono-num text-[#94a3b8] max-h-52 overflow-auto whitespace-pre-wrap">
                {generateZModQuickSwapConfig(flush, slots)}
              </pre>
            )}
          </div>

          {/* Right: Autonomous Embedded Orca C++ Engine + Job History */}
          <div className="lg:col-span-5 space-y-5">
            <div className="bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-[#00c978]" />
                  <h3 className="text-[13px] font-bold text-white">Motor de Fatiamento C++ (Orca Embutido)</h3>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                    orcaEngine.bundled
                      ? 'bg-[#00b36b]/20 text-[#34d399] border border-[#00b36b]/40'
                      : orcaEngine.detected
                        ? 'bg-[#38bdf8]/15 text-[#7dd3fc] border border-[#38bdf8]/35'
                        : 'bg-[#2a2f3a] text-[#9aa3b2]'
                  }`}
                >
                  {orcaEngine.bundled
                    ? '100% Autônomo'
                    : orcaEngine.detected
                      ? 'Externo Detectado'
                      : 'Motor Nativo'}
                </span>
              </div>
              <p className="text-[11px] text-[#9aa3b2]">
                O BambOrca já traz o motor <strong>OrcaSlicer C++ v2.5.4</strong> embutido dentro da instalação
                (Arachne, Suporte Árvore Orgânico, Costura Scarf, Ironing e <code>.gcode.3mf</code> real) — sem depender
                de instalar o Orca separado!
              </p>

              <label className="flex items-center justify-between p-2.5 rounded-lg bg-[#14161a] border border-[#2a2f3a] text-[11px] cursor-pointer">
                <div>
                  <div className="font-semibold text-white">Usar Motor Orca C++ ao Fatiar</div>
                  <div className="text-[10px] text-[#8c95a6]">{orcaEngine.label}</div>
                </div>
                <input
                  type="checkbox"
                  checked={useOrcaEngine}
                  onChange={(e) => onToggleUseOrcaEngine(e.target.checked)}
                  className="accent-[#00b36b] w-4 h-4"
                />
              </label>

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  placeholder="Automático (resources\orca-engine\orca-slicer.exe)"
                  value={connection.orcaCliPath}
                  onChange={(e) => onUpdateConnection({ orcaCliPath: e.target.value })}
                  className="flex-1 bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 text-[11px] font-mono-num text-white"
                />
                <button
                  onClick={handlePickOrcaExe}
                  className="p-1.5 rounded bg-[#252932] hover:bg-[#313744] border border-[#353b48] text-[#cbd5e1] cursor-pointer"
                  title="Escolher outro executável (opcional)"
                >
                  <FolderSearch className="w-4 h-4" />
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  onClick={handleDetectOrca}
                  className="px-3 py-1 rounded bg-[#252932] hover:bg-[#313744] text-[11px] text-white cursor-pointer"
                >
                  Re-detectar Motor
                </button>
                <button
                  onClick={() => void onInstallOrcaProfiles()}
                  className="px-3 py-1 rounded bg-[#00b36b]/15 hover:bg-[#00b36b]/25 border border-[#00b36b]/40 text-[11px] text-[#34d399] font-medium cursor-pointer flex items-center gap-1"
                  title="Instala os perfis verificados FF-AD5X BambOrca também na pasta do OrcaSlicer instalado no Windows"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Sincronizar Perfis no Orca</span>
                </button>
              </div>
            </div>

            {/* Print Job History */}
            <div className="bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-3">
              <h3 className="text-[13px] font-bold text-white">Histórico de Trabalhos AD5X</h3>
              {jobHistory.length === 0 ? (
                <p className="text-[11px] text-[#6c7586]">Nenhum trabalho enviado nesta sessão ainda.</p>
              ) : (
                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                  {jobHistory.map((job) => (
                    <div
                      key={job.id}
                      className="p-2.5 rounded-lg bg-[#14161a] border border-[#2a2f3a] flex items-center justify-between text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{job.fileName}</div>
                        <div className="text-[#8c95a6] font-mono-num text-[10px]">
                          {job.weightGrams}g • {job.filamentChanges} trocas • Economia {job.savedPurgeGrams}g
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-[#00b36b]/15 text-[#34d399] font-mono-num text-[10px]">
                        {job.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

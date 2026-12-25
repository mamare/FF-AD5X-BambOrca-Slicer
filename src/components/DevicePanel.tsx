import {
  Activity,
  CheckCircle2,
  Cpu,
  Download,
  Flame,
  FolderSearch,
  Lightbulb,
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
import { generateZModQuickSwapConfig } from '../data/ad5xPresets';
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

interface DevicePanelProps {
  connection: PrinterConnectionSettings;
  onUpdateConnection: (patch: Partial<PrinterConnectionSettings>) => void;
  telemetry: AD5XTelemetry;
  onRefreshTelemetry: () => void;
  onSendControl: (cmd: 'pause' | 'resume' | 'cancel' | 'led_on' | 'led_off') => void;
  onSendSlicedPrint: (mapping: Record<number, number>, printNow: boolean) => void;
  firmwareMode: FirmwareMode;
  onFirmwareModeChange: (mode: FirmwareMode) => void;
  slots: IfsSlot[];
  flush: FlushSettings;
  sliceResult: SliceResult | null;
  jobHistory: PrintJobRecord[];
  statusLog: string;
}

export function DevicePanel({
  connection,
  onUpdateConnection,
  telemetry,
  onRefreshTelemetry,
  onSendControl,
  onSendSlicedPrint,
  firmwareMode,
  onFirmwareModeChange,
  slots,
  flush,
  sliceResult,
  jobHistory,
  statusLog,
}: DevicePanelProps) {
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<Array<{ ip: string; name: string; serialNumber: string }>>([]);
  const [orcaInfo, setOrcaInfo] = useState<{ detected: boolean; version: string; label: string } | null>(null);
  const [slotMap, setSlotMap] = useState<Record<number, number>>({ 0: 1, 1: 2, 2: 3, 3: 4 });
  const [showMacroPreview, setShowMacroPreview] = useState(false);

  const handleDiscover = async () => {
    setDiscovering(true);
    try {
      if (window.electronAPI?.discoverAD5X) {
        const list = await window.electronAPI.discoverAD5X();
        setDiscovered(list);
      } else {
        setDiscovered([{ ip: '192.168.1.58', name: 'Flashforge AD5X (Simulado)', serialNumber: 'SNAD5X2026001' }]);
      }
    } finally {
      setDiscovering(false);
    }
  };

  const handleDetectOrca = async () => {
    if (window.electronAPI?.detectOrcaCli) {
      const res = await window.electronAPI.detectOrcaCli(connection.orcaCliPath || undefined);
      setOrcaInfo({ detected: res.detected, version: res.version, label: res.engineLabel });
      if (res.detected && res.executablePath) {
        onUpdateConnection({ orcaCliPath: res.executablePath });
      }
    } else {
      setOrcaInfo({
        detected: false,
        version: '',
        label: 'Execute como app desktop Windows (.exe) para detectar OrcaSlicer CLI local.',
      });
    }
  };

  const handlePickOrcaExe = async () => {
    if (!window.electronAPI?.pickExecutableDialog) return;
    const picked = await window.electronAPI.pickExecutableDialog();
    if (picked) {
      onUpdateConnection({ orcaCliPath: picked });
      const res = await window.electronAPI.detectOrcaCli(picked);
      setOrcaInfo({ detected: res.detected, version: res.version, label: res.engineLabel });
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
              <label className="flex items-center gap-1.5 text-[11px] text-[#34d399] cursor-pointer">
                <input
                  type="checkbox"
                  checked={connection.simulationMode}
                  onChange={(e) => onUpdateConnection({ simulationMode: e.target.checked })}
                  className="accent-[#00b36b]"
                />
                <span>Modo Simulação</span>
              </label>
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
                Firmware Stock (Porta 8898)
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
                  placeholder="192.168.1.58"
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
                  onChange={(e) => onUpdateConnection({ port: Number(e.target.value) || 8898 })}
                  className="w-full bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-white"
                />
              </label>
            </div>

            {connection.protocol === 'stock_8898' && (
              <div className="grid grid-cols-2 gap-2.5 text-[12px]">
                <label className="space-y-1">
                  <span className="text-[#9aa3b2] text-[11px]">Número de Série (Tela AD5X)</span>
                  <input
                    type="text"
                    placeholder="SN..."
                    value={connection.serialNumber}
                    onChange={(e) => onUpdateConnection({ serialNumber: e.target.value })}
                    className="w-full bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#9aa3b2] text-[11px]">Check Code (LAN Code)</span>
                  <input
                    type="password"
                    placeholder="Código de verificação"
                    value={connection.checkCode}
                    onChange={(e) => onUpdateConnection({ checkCode: e.target.value })}
                    className="w-full bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-white"
                  />
                </label>
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                onClick={handleDiscover}
                disabled={discovering}
                className="flex-1 py-1.5 px-3 rounded bg-[#252932] hover:bg-[#303643] border border-[#384050] text-[12px] text-[#e5e7eb] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Radar className={`w-3.5 h-3.5 text-[#38bdf8] ${discovering ? 'animate-spin' : ''}`} />
                <span>{discovering ? 'Buscando LAN...' : 'Descobrir AD5X'}</span>
              </button>
              <button
                onClick={onRefreshTelemetry}
                className="flex-1 py-1.5 px-3 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-semibold text-[12px] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Conectar / Ler Status</span>
              </button>
            </div>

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
              <div className="text-[11px] font-mono-num bg-[#131519] border border-[#2a2f3a] rounded px-2.5 py-2 text-[#9aa3b2]">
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

              {/* Quick Printer Controls */}
              <div className="flex items-center gap-1.5">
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

            {/* IFS Physical 4-Bay Status + Mapper */}
            <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-white">
                  Módulo IFS — 4 Canais Físicos & Mapeamento do Projeto
                </span>
                <span className="text-[10px] font-mono-num text-[#9aa3b2]">
                  {sliceResult ? `${sliceResult.usedSlots.length} cores no projeto` : 'Fatie um projeto para enviar'}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {telemetry.ifsBays.map((bay) => (
                  <div
                    key={bay.slotId}
                    className={`rounded-md p-2.5 border text-center space-y-1 ${
                      bay.active
                        ? 'bg-[#00b36b]/12 border-[#00b36b]'
                        : 'bg-[#1c1f26] border-[#2e3340]'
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

        {/* Bottom Row: Z-Mod / QuickSwap-5X Optimization Hub + Orca CLI + Job History */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Z-Mod + QuickSwap-5X + KAMP Firmware Optimization Hub */}
          <div className="lg:col-span-7 bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-[#00c978]" />
                <h3 className="text-[14px] font-bold text-white">
                  Central de Otimização de Performance & Firmware (Stock vs Z-Mod + QuickSwap-5X)
                </h3>
              </div>
              <span className="text-[10px] font-mono-num px-2 py-0.5 rounded bg-[#00b36b]/15 text-[#34d399]">
                Economia de até 60% na purga
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-[11px]">
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="text-[#8c95a6]">Tempo por Troca IFS</div>
                <div className="font-mono-num text-[14px] font-bold text-white mt-1">
                  66s <span className="text-[#00c978]">→ 38s</span>
                </div>
                <div className="text-[10px] text-[#6c7586] mt-0.5">Com QuickSwap-5X paralelo</div>
              </div>
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="text-[#8c95a6]">Retract-Before-Cut</div>
                <div className="font-mono-num text-[14px] font-bold text-white mt-1">
                  0mm <span className="text-[#00c978]">→ 16mm</span>
                </div>
                <div className="text-[10px] text-[#6c7586] mt-0.5">Reduz ~45–60% do "poop"</div>
              </div>
              <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3">
                <div className="text-[#8c95a6]">Nivelamento KAMP</div>
                <div className="font-mono-num text-[14px] font-bold text-white mt-1">
                  Mesa toda <span className="text-[#00c978]">→ Só peça</span>
                </div>
                <div className="text-[10px] text-[#6c7586] mt-0.5">Início 3× mais rápido</div>
              </div>
            </div>

            <div className="bg-[#14161a] border border-[#2b303a] rounded-lg p-3.5 text-[11px] text-[#cbd5e1] space-y-1.5">
              <div className="font-semibold text-white flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#38bdf8]" />
                <span>Roteiro Seguro para Evoluir sua AD5X (Sem Perder Garantia / Reversível):</span>
              </div>
              <p>
                <b>Fase 1 (Hoje no Stock):</b> Use <code>.gcode.3mf</code> + Purga no Preenchimento + Matriz Perceptual 4×4 + Calibração de Fluxo/Temperatura aqui no app.
              </p>
              <p>
                <b>Fase 2 (Quando quiser máximo desempenho):</b> Instale <b>Z-Mod</b> via pendrive (reversível para Stock) + plugin <b>QuickSwap-5X</b> + nosso pacote <code>ad5x_bamborca_macros.cfg</code> com Retract-Before-Cut, KAMP e Early Nozzle Park.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleDownloadZModCfg}
                className="px-3.5 py-1.5 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-semibold text-[12px] flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Baixar ad5x_bamborca_macros.cfg (Z-Mod / QuickSwap)</span>
              </button>
              <button
                onClick={() => setShowMacroPreview((v) => !v)}
                className="px-3 py-1.5 rounded bg-[#252932] hover:bg-[#313744] text-[#d1d5db] text-[12px] flex items-center gap-1.5 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-[#38bdf8]" />
                <span>{showMacroPreview ? 'Ocultar Macros' : 'Ver Código Klipper'}</span>
              </button>
            </div>

            {showMacroPreview && (
              <pre className="p-3 bg-[#111317] border border-[#2a2f3a] rounded-lg text-[10px] font-mono-num text-[#94a3b8] max-h-52 overflow-auto whitespace-pre-wrap">
                {generateZModQuickSwapConfig(flush, slots)}
              </pre>
            )}
          </div>

          {/* Right: OrcaSlicer CLI Engine + Job History */}
          <div className="lg:col-span-5 space-y-5">
            <div className="bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[#38bdf8]" />
                <h3 className="text-[13px] font-bold text-white">Motor de Fatiamento Externo (OrcaSlicer CLI)</h3>
              </div>
              <p className="text-[11px] text-[#9aa3b2]">
                O app já possui motor nativo instantâneo. Opcionalmente, vincule o <code>orca-slicer.exe</code> do Windows para fatiar malhas complexas com árvores orgânicas do Orca real usando nossos perfis AD5X.
              </p>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  placeholder="C:\Program Files\OrcaSlicer\orca-slicer.exe"
                  value={connection.orcaCliPath}
                  onChange={(e) => onUpdateConnection({ orcaCliPath: e.target.value })}
                  className="flex-1 bg-[#131519] border border-[#323846] rounded px-2.5 py-1.5 text-[11px] font-mono-num text-white"
                />
                <button
                  onClick={handlePickOrcaExe}
                  className="p-1.5 rounded bg-[#252932] hover:bg-[#313744] border border-[#353b48] text-[#cbd5e1] cursor-pointer"
                  title="Procurar executável"
                >
                  <FolderSearch className="w-4 h-4" />
                </button>
              </div>
              <div className="flex items-center justify-between">
                <button
                  onClick={handleDetectOrca}
                  className="px-3 py-1 rounded bg-[#252932] hover:bg-[#313744] text-[11px] text-white cursor-pointer"
                >
                  Detectar Automaticamente
                </button>
                {orcaInfo && (
                  <span
                    className={`text-[11px] flex items-center gap-1 ${
                      orcaInfo.detected ? 'text-[#34d399]' : 'text-[#9aa3b2]'
                    }`}
                  >
                    {orcaInfo.detected && <CheckCircle2 className="w-3.5 h-3.5" />}
                    <span>{orcaInfo.label}</span>
                  </span>
                )}
              </div>
            </div>

            {/* Print Job History */}
            <div className="bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-3">
              <h3 className="text-[13px] font-bold text-white">Histórico de Trabalhos AD5X</h3>
              {jobHistory.length === 0 ? (
                <p className="text-[11px] text-[#6c7586]">Nenhum trabalho enviado nesta sessão ainda.</p>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {jobHistory.map((job) => (
                    <div
                      key={job.id}
                      className="p-2.5 rounded-lg bg-[#14161a] border border-[#2a2f3a] flex items-center justify-between text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{job.fileName}</div>
                        <div className="text-[#8c95a6] font-mono-num text-[10px]">
                          {job.weightGrams}g • {job.filamentChanges} trocas • Economia -{job.savedPurgeGrams}g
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

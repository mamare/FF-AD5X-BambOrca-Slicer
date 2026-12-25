import {
  Bot,
  Cpu,
  Gauge,
  Layers,
  Minus,
  Play,
  SlidersHorizontal,
  Square,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import type { AppTab, FirmwareMode } from '../types/slicer';

interface TitleBarProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  firmwareMode: FirmwareMode;
  onToggleFirmwareMode: () => void;
  isSlicing: boolean;
  onSlicePlate: () => void;
  hasSliceResult: boolean;
  agentOpen: boolean;
  onToggleAgent: () => void;
  unreadAlerts: number;
  printerOnline: boolean;
}

export function TitleBar({
  activeTab,
  onTabChange,
  firmwareMode,
  onToggleFirmwareMode,
  isSlicing,
  onSlicePlate,
  hasSliceResult,
  agentOpen,
  onToggleAgent,
  unreadAlerts,
  printerOnline,
}: TitleBarProps) {
  const isDesktop = Boolean(window.electronAPI?.isDesktop);

  const tabs: Array<{ id: AppTab; label: string; icon: typeof Layers; badge?: string }> = [
    { id: 'prepare', label: 'Preparar', icon: Layers },
    { id: 'preview', label: 'Visualizar', icon: Play, badge: hasSliceResult ? 'OK' : undefined },
    { id: 'calibration', label: 'Calibração', icon: Gauge },
    { id: 'device', label: 'Dispositivo', icon: Wifi, badge: printerOnline ? 'LAN' : undefined },
  ];

  return (
    <header className="h-11 bg-[#14161a] border-b border-[#2b303a] flex items-center justify-between px-3 select-none app-drag shrink-0 z-30">
      {/* Left: Brand & AD5X Firmware Toggle */}
      <div className="flex items-center gap-2.5 app-no-drag shrink-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-md bg-[#00b36b] flex items-center justify-center shadow-sm shadow-[#00b36b]/20 shrink-0">
            <SlidersHorizontal className="w-4 h-4 text-[#0e1512]" strokeWidth={2.5} />
          </div>
          <div className="leading-tight">
            <div className="flex items-center gap-1.5">
              <h1 className="text-[13px] font-bold tracking-tight text-white whitespace-nowrap">FF-AD5X BambOrca</h1>
              <span className="hidden xl:inline-block text-[10px] font-mono-num px-1.5 py-0.5 rounded bg-[#232730] text-[#9aa3b2] border border-[#323846] whitespace-nowrap">
                v1.0
              </span>
            </div>
          </div>
        </div>

        <button
          id="btn-toggle-firmware-mode"
          onClick={onToggleFirmwareMode}
          title="Alternar entre Firmware Original (Stock IFS) e Z-Mod Klipper + QuickSwap-5X"
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            firmwareMode === 'zmod_quickswap'
              ? 'bg-[#00b36b]/15 border-[#00b36b]/50 text-[#34d399]'
              : 'bg-[#22262f] border-[#353b48] text-[#cbd5e1] hover:border-[#4b5563]'
          }`}
        >
          {firmwareMode === 'zmod_quickswap' ? (
            <Zap className="w-3.5 h-3.5 text-[#34d399] shrink-0" />
          ) : (
            <Cpu className="w-3.5 h-3.5 text-[#94a3b8] shrink-0" />
          )}
          <span>{firmwareMode === 'zmod_quickswap' ? 'Z-Mod + QuickSwap-5X' : 'Firmware Stock IFS'}</span>
        </button>
      </div>

      {/* Center: Main Bambu/Orca Studio Tabs */}
      <nav className="flex items-center gap-1 bg-[#1b1e24] p-0.5 rounded-md border border-[#2a2f39] app-no-drag shrink-0">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`tab-${tab.id}`}
              onClick={() => onTabChange(tab.id)}
              className={`flex items-center gap-1.5 px-3 py-1 rounded text-[12px] font-medium transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-[#2a2f3a] text-white shadow-sm'
                  : 'text-[#9aa3b2] hover:text-white hover:bg-[#22262e]'
              }`}
            >
              <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#00c978]' : 'text-[#7c8596]'}`} />
              <span>{tab.label}</span>
              {tab.badge && (
                <span
                  className={`text-[9px] font-mono-num px-1 rounded whitespace-nowrap ${
                    tab.badge === 'LAN'
                      ? 'bg-[#00b36b]/20 text-[#34d399]'
                      : 'bg-[#38bdf8]/20 text-[#7dd3fc]'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Right: Open-Source Agent Toggle + Slice Plate CTA + Window Controls */}
      <div className="flex items-center gap-2 app-no-drag shrink-0">
        <button
          id="btn-toggle-agent"
          onClick={onToggleAgent}
          className={`relative flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            agentOpen
              ? 'bg-[#00b36b]/15 border-[#00b36b]/60 text-[#34d399]'
              : 'bg-[#22262f] border-[#333946] text-[#d1d5db] hover:bg-[#2a2f3a]'
          }`}
        >
          <Bot className="w-3.5 h-3.5 shrink-0" />
          <span>Agente AD5X</span>
          {unreadAlerts > 0 && (
            <span className="ml-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#f59e0b] text-[#14161a] text-[10px] font-bold flex items-center justify-center font-mono-num">
              {unreadAlerts}
            </span>
          )}
        </button>

        <button
          id="btn-slice-plate"
          onClick={onSlicePlate}
          disabled={isSlicing}
          className="flex items-center gap-1.5 px-3.5 py-1 rounded bg-[#00b36b] hover:bg-[#00c978] disabled:opacity-60 text-[#0c1410] font-semibold text-[12px] transition-colors shadow-sm cursor-pointer whitespace-nowrap shrink-0"
        >
          <Play className="w-3.5 h-3.5 fill-current shrink-0" />
          <span>{isSlicing ? 'Fatiando...' : 'Fatiar Mesa'}</span>
        </button>

        {isDesktop && (
          <div className="flex items-center ml-1 pl-2 border-l border-[#2b303a]">
            <button
              aria-label="Minimizar"
              onClick={() => void window.electronAPI?.windowMinimize()}
              className="w-7 h-7 flex items-center justify-center rounded hover:bg-[#2a2f3a] text-[#9aa3b2] hover:text-white cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              aria-label="Maximizar"
              onClick={() => void window.electronAPI?.windowMaximizeToggle()}
              className="w-7 h-7 flex items-center justify-center rounded hover:bg-[#2a2f3a] text-[#9aa3b2] hover:text-white cursor-pointer"
            >
              <Square className="w-3 h-3" />
            </button>
            <button
              aria-label="Fechar"
              onClick={() => void window.electronAPI?.windowClose()}
              className="w-7 h-7 flex items-center justify-center rounded hover:bg-[#dc2626] text-[#9aa3b2] hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

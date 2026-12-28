import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Droplets,
  Eye,
  EyeOff,
  Flame,
  Gauge,
  Grid3X3,
  Layers,
  Shield,
  Sliders,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import {
  BUILD_PLATES,
  getMaterialPresetForNozzle,
  getProcessPresetsForNozzle,
  SUPPORTED_NOZZLES,
} from '../data/ad5xPresets';
import type {
  BrimType,
  BuildPlateType,
  FilamentMaterial,
  FirmwareMode,
  FlushSettings,
  IfsSlot,
  InfillPattern,
  IroningType,
  NozzleSize,
  ProcessSettings,
  ScarfSeamMode,
  SceneModel,
  SupportStyle,
  SupportType,
  SurfacePattern,
  WallGenerator,
  WallOrder,
} from '../types/slicer';

interface PrepareSidebarProps {
  nozzleSize: NozzleSize;
  onNozzleSizeChange: (n: NozzleSize) => void;
  plateType: BuildPlateType;
  onPlateTypeChange: (p: BuildPlateType) => void;
  firmwareMode: FirmwareMode;
  orcaEngineLabel: string;
  orcaEngineReady: boolean;
  useOrcaEngine: boolean;
  onToggleUseOrcaEngine: (v: boolean) => void;
  slots: IfsSlot[];
  onUpdateSlot: (toolIndex: 0 | 1 | 2 | 3, patch: Partial<IfsSlot>) => void;
  onOpenFlushModal: () => void;
  models: SceneModel[];
  selectedModelId: string | null;
  onSelectModel: (id: string) => void;
  onUpdateModel: (id: string, patch: Partial<SceneModel>) => void;
  onSelectPlateGroup?: (plateGroup: number | 'all') => void;
  process: ProcessSettings;
  onUpdateProcess: (patch: Partial<ProcessSettings>) => void;
  onSelectProcessPreset: (presetName: string) => void;
  flush: FlushSettings;
  onUpdateFlush: (patch: Partial<FlushSettings>) => void;
}

type ProcessTab = 'quality' | 'strength' | 'speed' | 'support' | 'ifs' | 'others';

function isLightHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 175;
}

export function PrepareSidebar({
  nozzleSize,
  onNozzleSizeChange,
  plateType,
  onPlateTypeChange,
  firmwareMode,
  orcaEngineLabel,
  orcaEngineReady,
  useOrcaEngine,
  onToggleUseOrcaEngine,
  slots,
  onUpdateSlot,
  onOpenFlushModal,
  models,
  selectedModelId,
  onSelectModel,
  onUpdateModel,
  onSelectPlateGroup,
  process,
  onUpdateProcess,
  onSelectProcessPreset,
  flush,
  onUpdateFlush,
}: PrepareSidebarProps) {
  const [expandedSlot, setExpandedSlot] = useState<number | null>(null);
  const [procTab, setProcTab] = useState<ProcessTab>('quality');

  const materials: FilamentMaterial[] = [
    'HS-PLA',
    'PLA',
    'PLA-Silk',
    'PLA-CF',
    'PETG',
    'TPU-64D',
    'ABS',
    'ASA',
  ];

  return (
    <aside className="w-[348px] shrink-0 h-full bg-[#1b1e24] border-r border-[#2b303a] flex flex-col overflow-hidden">
      {/* Printer & Plate Block */}
      <div className="p-3 border-b border-[#2b303a] space-y-2 bg-[#1e2128]">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8c95a6]">
            Impressora & Motor C++
          </span>
          <span className="text-[10px] font-mono-num text-[#00c978] bg-[#00b36b]/15 px-1.5 py-0.5 rounded">
            0.25 / 0.40 mm
          </span>
        </div>

        <div className="grid grid-cols-5 gap-1.5">
          <div className="col-span-3 bg-[#14161a] border border-[#313642] rounded px-2.5 py-1.5 text-[12px] font-medium text-white truncate">
            Flashforge AD5X
          </div>
          <select
            aria-label="Diâmetro do bico"
            value={nozzleSize}
            onChange={(e) => onNozzleSizeChange(Number(e.target.value) as NozzleSize)}
            className="col-span-2 bg-[#14161a] border border-[#313642] rounded px-2 py-1.5 text-[12px] font-mono-num text-white cursor-pointer"
          >
            {SUPPORTED_NOZZLES.map((size) => (
              <option key={size} value={size}>
                {size.toFixed(2)} mm
              </option>
            ))}
          </select>
        </div>

        <select
          aria-label="Tipo de mesa"
          value={plateType}
          onChange={(e) => onPlateTypeChange(e.target.value as BuildPlateType)}
          className="w-full bg-[#14161a] border border-[#313642] rounded px-2.5 py-1.5 text-[11px] text-[#d1d5db] cursor-pointer"
        >
          {(Object.keys(BUILD_PLATES) as BuildPlateType[]).map((key) => (
            <option key={key} value={key}>
              {BUILD_PLATES[key].label}
            </option>
          ))}
        </select>

        {/* Embedded Autonomous Orca C++ Engine Switch */}
        <label className="flex items-center justify-between gap-2 bg-[#14161a] border border-[#2d3340] rounded px-2.5 py-1.5 text-[11px] cursor-pointer">
          <span className="truncate text-[#cbd5e1]" title={orcaEngineLabel}>
            <span className={orcaEngineReady ? 'text-[#34d399] font-semibold' : 'text-[#9aa3b2]'}>
              {orcaEngineReady ? '● ' : '○ '}
              {orcaEngineLabel}
            </span>
          </span>
          <input
            type="checkbox"
            checked={useOrcaEngine && orcaEngineReady}
            disabled={!orcaEngineReady}
            onChange={(e) => onToggleUseOrcaEngine(e.target.checked)}
            className="accent-[#00b36b] cursor-pointer disabled:opacity-40"
          />
        </label>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#2b303a]">
        {/* IFS 4-Slot Filament Rack */}
        <section className="p-3 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#00c978]" />
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#d1d5db]">
                Filamentos IFS (4 Canais)
              </span>
            </div>
            <button
              id="btn-open-flush-matrix"
              onClick={onOpenFlushModal}
              className="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-[#252932] hover:bg-[#313744] text-[#34d399] border border-[#00b36b]/40 cursor-pointer"
            >
              <Droplets className="w-3 h-3" />
              <span>Purga 4×4</span>
            </button>
          </div>

          <div className="space-y-1.5">
            {slots.map((slot) => {
              const isExp = expandedSlot === slot.toolIndex;
              return (
                <div
                  key={slot.slotId}
                  className="bg-[#22262e] border border-[#303542] rounded-md overflow-hidden"
                >
                  <div className="flex items-center gap-2 px-2 py-1.5">
                    <label
                      title="Alterar cor do canal IFS"
                      className="relative w-6 h-6 rounded flex items-center justify-center text-[10px] font-bold font-mono-num cursor-pointer border border-white/25 shrink-0"
                      style={{
                        backgroundColor: slot.colorHex,
                        color: isLightHex(slot.colorHex) ? '#111827' : '#ffffff',
                      }}
                    >
                      {slot.slotId}
                      <input
                        type="color"
                        value={slot.colorHex}
                        onChange={(e) => onUpdateSlot(slot.toolIndex, { colorHex: e.target.value })}
                        className="opacity-0 absolute inset-0 cursor-pointer"
                      />
                    </label>

                    <select
                      value={slot.material}
                      onChange={(e) => {
                        const mat = e.target.value as FilamentMaterial;
                        const preset = getMaterialPresetForNozzle(mat, nozzleSize);
                        onUpdateSlot(slot.toolIndex, {
                          ...preset,
                          name: `${mat} Canal ${slot.slotId}`,
                        });
                      }}
                      className="flex-1 bg-[#16181c] border border-[#323846] rounded px-2 py-1 text-[11px] font-medium text-white cursor-pointer"
                    >
                      {materials.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>

                    <span className="text-[10px] font-mono-num text-[#9aa3b2] w-11 text-right">
                      {slot.nozzleTemp}°C
                    </span>

                    <button
                      onClick={() => setExpandedSlot(isExp ? null : slot.toolIndex)}
                      className="p-1 rounded hover:bg-[#2f3542] text-[#9aa3b2] cursor-pointer"
                      title="Ajuste fino do filamento (PA, Fluxo, Retração)"
                    >
                      {isExp ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  {isExp && (
                    <div className="px-2.5 pb-2.5 pt-1.5 border-t border-[#2d323e] bg-[#1a1d23] grid grid-cols-2 gap-2 text-[11px]">
                      <label className="space-y-0.5">
                        <span className="text-[#8c95a6]">Bico (°C)</span>
                        <input
                          type="number"
                          min={170}
                          max={300}
                          value={slot.nozzleTemp}
                          onChange={(e) =>
                            onUpdateSlot(slot.toolIndex, { nozzleTemp: Number(e.target.value) || 210 })
                          }
                          className="w-full bg-[#131519] border border-[#323846] rounded px-2 py-0.5 font-mono-num text-white"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[#8c95a6]">Mesa (°C)</span>
                        <input
                          type="number"
                          min={0}
                          max={110}
                          value={slot.bedTemp}
                          onChange={(e) =>
                            onUpdateSlot(slot.toolIndex, { bedTemp: Number(e.target.value) || 55 })
                          }
                          className="w-full bg-[#131519] border border-[#323846] rounded px-2 py-0.5 font-mono-num text-white"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[#8c95a6]">Fluxo (Ratio)</span>
                        <input
                          type="number"
                          step={0.01}
                          min={0.7}
                          max={1.25}
                          value={slot.flowRatio}
                          onChange={(e) =>
                            onUpdateSlot(slot.toolIndex, { flowRatio: Number(e.target.value) || 0.98 })
                          }
                          className="w-full bg-[#131519] border border-[#323846] rounded px-2 py-0.5 font-mono-num text-white"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[#8c95a6]">Pressure Adv (K)</span>
                        <input
                          type="number"
                          step={0.002}
                          min={0}
                          max={0.2}
                          value={slot.pressureAdvance}
                          onChange={(e) =>
                            onUpdateSlot(slot.toolIndex, { pressureAdvance: Number(e.target.value) || 0 })
                          }
                          className="w-full bg-[#131519] border border-[#323846] rounded px-2 py-0.5 font-mono-num text-white"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[#8c95a6]">MVS (mm³/s)</span>
                        <input
                          type="number"
                          step={1}
                          min={4}
                          max={35}
                          value={slot.maxVolumetricSpeed}
                          onChange={(e) =>
                            onUpdateSlot(slot.toolIndex, { maxVolumetricSpeed: Number(e.target.value) || 18 })
                          }
                          className="w-full bg-[#131519] border border-[#323846] rounded px-2 py-0.5 font-mono-num text-white"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[#8c95a6]">Retração (mm)</span>
                        <input
                          type="number"
                          step={0.1}
                          min={0}
                          max={3}
                          value={slot.retractionLength}
                          onChange={(e) =>
                            onUpdateSlot(slot.toolIndex, { retractionLength: Number(e.target.value) || 0.8 })
                          }
                          className="w-full bg-[#131519] border border-[#323846] rounded px-2 py-0.5 font-mono-num text-white"
                        />
                      </label>
                      <label className="col-span-2 space-y-0.5">
                        <span className="text-[#8c95a6]">Custo do Filamento (R$/kg)</span>
                        <input
                          type="number"
                          step={5}
                          min={20}
                          max={800}
                          value={slot.costPerKgBRL}
                          onChange={(e) =>
                            onUpdateSlot(slot.toolIndex, { costPerKgBRL: Number(e.target.value) || 120 })
                          }
                          className="w-full bg-[#131519] border border-[#323846] rounded px-2 py-0.5 font-mono-num text-white"
                        />
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Objects on Plate */}
        <section className="p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8c95a6]">
              Objetos na Mesa ({models.length})
            </span>
          </div>
          {(() => {
            const plateGroups = Array.from(
              new Set(
                models
                  .map((m) => m.plateGroup)
                  .filter((pg): pg is number => typeof pg === 'number' && pg >= 1)
              )
            ).sort((a, b) => a - b);
            if (plateGroups.length < 2 || !onSelectPlateGroup) return null;
            const visibleModels = models.filter((m) => m.visible);
            const allVisible = visibleModels.length === models.length;
            const isolatedPlate =
              !allVisible &&
              visibleModels.length > 0 &&
              plateGroups.find((pg) => visibleModels.every((m) => m.plateGroup === pg));
            return (
              <div className="p-2 rounded-lg bg-[#14171d] border border-[#2c3342] space-y-1.5">
                <div className="text-[10px] font-semibold text-[#9aa3b2] flex items-center gap-1">
                  <Layers className="w-3 h-3 text-[#34d399]" />
                  <span>Mesas (Pratos) — {plateGroups.length} mesas</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  <button
                    data-plate-btn="all"
                    onClick={() => onSelectPlateGroup('all')}
                    className={`px-2 py-1 rounded text-[10px] font-semibold cursor-pointer ${
                      allVisible
                        ? 'bg-[#00b36b] text-[#0c1410]'
                        : 'bg-[#20242d] text-[#cbd5e1] hover:bg-[#2a303d]'
                    }`}
                  >
                    Todas
                  </button>
                  {plateGroups.map((pg) => {
                    const plateModels = models.filter((m) => m.plateGroup === pg);
                    const colors: string[] = [];
                    for (const pm of plateModels) {
                      for (const reg of pm.segmentedRegions ?? []) {
                        if (!colors.includes(reg.colorHex) && colors.length < 4) {
                          colors.push(reg.colorHex);
                        }
                      }
                    }
                    const isActive = isolatedPlate === pg;
                    return (
                      <button
                        key={pg}
                        data-plate-btn={String(pg)}
                        onClick={() => onSelectPlateGroup(pg)}
                        className={`flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold cursor-pointer border ${
                          isActive
                            ? 'bg-[#00b36b]/20 border-[#00b36b] text-[#34d399]'
                            : 'bg-[#20242d] border-[#2e3442] text-[#cbd5e1] hover:bg-[#2a303d]'
                        }`}
                        title={`Isolar Mesa ${pg} e sincronizar suas cores nos canais IFS`}
                      >
                        <span>Mesa {pg}</span>
                        {colors.length > 0 && (
                          <span className="flex items-center gap-0.5 ml-0.5">
                            {colors.map((hex, i) => (
                              <span
                                key={`${pg}_${hex}_${i}`}
                                className="w-2 h-2 rounded-full border border-white/25"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}
          {models.length === 0 ? (
            <p className="text-[11px] text-[#6c7586] italic">
              Importe um GLB/FBX/STL/OBJ/3MF ou escolha um modelo na barra superior.
            </p>
          ) : (
            <div className="space-y-1">
              {models.map((m) => {
                const isSel = m.id === selectedModelId;
                return (
                  <div
                    key={m.id}
                    onClick={() => onSelectModel(m.id)}
                    className={`flex items-center gap-2 px-2 py-1.5 rounded border text-[12px] cursor-pointer transition-colors ${
                      isSel
                        ? 'bg-[#00b36b]/12 border-[#00b36b]/60 text-white'
                        : 'bg-[#22262e] border-[#2f3440] text-[#cbd5e1] hover:border-[#434a5a]'
                    }`}
                  >
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateModel(m.id, { visible: !m.visible });
                      }}
                      className="text-[#9aa3b2] hover:text-white cursor-pointer"
                    >
                      {m.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 opacity-45" />}
                    </button>
                    <span className="flex-1 truncate font-medium">{m.name}</span>
                    {m.colorBands.length > 0 && (
                      <span className="text-[9px] font-mono-num px-1 py-0.5 rounded bg-[#00b36b]/20 text-[#34d399]">
                        {m.colorBands.length} faixas
                      </span>
                    )}
                    <select
                      aria-label="Canal IFS do objeto"
                      value={m.slotIndex}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        onUpdateModel(m.id, { slotIndex: Number(e.target.value) as 0 | 1 | 2 | 3 })
                      }
                      className="bg-[#14161a] border border-[#343a47] rounded px-1.5 py-0.5 text-[10px] font-mono-num text-white cursor-pointer"
                    >
                      {slots.map((s) => (
                        <option key={s.slotId} value={s.toolIndex}>
                          C{s.slotId}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Process Presets & Tabs */}
        <section className="p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8c95a6]">
              Processo (Orca / AD5X)
            </span>
          </div>

          <select
            aria-label="Perfil de processo"
            value={process.presetName}
            onChange={(e) => onSelectProcessPreset(e.target.value)}
            className="w-full bg-[#14161a] border border-[#313642] rounded px-2.5 py-1.5 text-[11px] font-medium text-white cursor-pointer"
          >
            {Object.keys(getProcessPresetsForNozzle(nozzleSize)).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>

          <div className="grid grid-cols-3 gap-1 bg-[#14161a] p-1 rounded border border-[#2a2f39]">
            {(
              [
                { id: 'quality', label: 'Qualidade', icon: Layers },
                { id: 'strength', label: 'Força', icon: Shield },
                { id: 'speed', label: 'Velocidade', icon: Gauge },
                { id: 'support', label: 'Suporte', icon: Grid3X3 },
                { id: 'ifs', label: 'IFS / Purga', icon: Droplets },
                { id: 'others', label: 'Outros', icon: Wrench },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  onClick={() => setProcTab(t.id)}
                  className={`flex items-center justify-center gap-1 py-1 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                    procTab === t.id
                      ? 'bg-[#282d38] text-[#00c978]'
                      : 'text-[#8c95a6] hover:text-white'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          <div className="space-y-2 text-[12px]">
            {procTab === 'quality' && (
              <>
                <NumberRow
                  label="Altura da camada (mm)"
                  value={process.layerHeight}
                  step={0.02}
                  min={0.08}
                  max={0.4}
                  onChange={(v) => onUpdateProcess({ layerHeight: v })}
                />
                <NumberRow
                  label="Altura 1ª camada (mm)"
                  value={process.firstLayerHeight}
                  step={0.02}
                  min={0.12}
                  max={0.4}
                  onChange={(v) => onUpdateProcess({ firstLayerHeight: v })}
                />
                <NumberRow
                  label="Largura de linha (mm)"
                  value={process.lineWidth}
                  step={0.02}
                  min={0.22}
                  max={0.95}
                  onChange={(v) => onUpdateProcess({ lineWidth: v })}
                />
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce] text-[11px]">Gerador de paredes</span>
                  <select
                    value={process.wallGenerator}
                    onChange={(e) => onUpdateProcess({ wallGenerator: e.target.value as WallGenerator })}
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="arachne">Arachne (Recomendado)</option>
                    <option value="classic">Clássico</option>
                  </select>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce] text-[11px]">Ordem de paredes</span>
                  <select
                    value={process.wallOrder}
                    onChange={(e) => onUpdateProcess({ wallOrder: e.target.value as WallOrder })}
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="inner/outer">Interna / Externa</option>
                    <option value="outer/inner">Externa / Interna</option>
                    <option value="inner/outer/inner">Interna / Externa / Interna</option>
                  </select>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce] text-[11px]">Costura Scarf Seam</span>
                  <select
                    value={process.seamScarf}
                    onChange={(e) => onUpdateProcess({ seamScarf: e.target.value as ScarfSeamMode })}
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="none">Desligada</option>
                    <option value="contour">Contorno (Invisível)</option>
                    <option value="contour_and_hole">Contorno + Furos</option>
                  </select>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce] text-[11px]">Posição da costura</span>
                  <select
                    value={process.seamPosition}
                    onChange={(e) =>
                      onUpdateProcess({ seamPosition: e.target.value as ProcessSettings['seamPosition'] })
                    }
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="aligned">Alinhada</option>
                    <option value="back">Traseira</option>
                    <option value="nearest">Mais próxima</option>
                    <option value="random">Aleatória</option>
                  </select>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce] text-[11px]">Ironing (Alisamento)</span>
                  <select
                    value={process.ironingType}
                    onChange={(e) => onUpdateProcess({ ironingType: e.target.value as IroningType })}
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="no_ironing">Desligado</option>
                    <option value="top">Superfícies de Topo</option>
                    <option value="all_solid">Todas Camadas Sólidas</option>
                  </select>
                </div>
                <NumberRow
                  label="Compens. Pé de Elefante (mm)"
                  value={process.elephantFootCompensation}
                  step={0.05}
                  min={0}
                  max={0.5}
                  onChange={(v) => onUpdateProcess({ elephantFootCompensation: v })}
                />
                <NumberRow
                  label="Compensação XY Furos (mm)"
                  value={process.xyHoleCompensation}
                  step={0.02}
                  min={-0.3}
                  max={0.3}
                  onChange={(v) => onUpdateProcess({ xyHoleCompensation: v })}
                />
                <ToggleRow
                  label="Parede precisa (Precise Wall)"
                  checked={process.preciseWall}
                  onChange={(c) => onUpdateProcess({ preciseWall: c })}
                />
                <ToggleRow
                  label="Altura de camada adaptativa"
                  checked={process.adaptiveLayerHeight}
                  onChange={(c) => onUpdateProcess({ adaptiveLayerHeight: c })}
                />
              </>
            )}

            {procTab === 'strength' && (
              <>
                <NumberRow
                  label="Paredes (Wall Loops)"
                  value={process.wallLoops}
                  step={1}
                  min={1}
                  max={8}
                  onChange={(v) => onUpdateProcess({ wallLoops: Math.round(v) })}
                />
                <NumberRow
                  label="Camadas de topo"
                  value={process.topShellLayers}
                  step={1}
                  min={1}
                  max={10}
                  onChange={(v) => onUpdateProcess({ topShellLayers: Math.round(v) })}
                />
                <NumberRow
                  label="Camadas de base"
                  value={process.bottomShellLayers}
                  step={1}
                  min={1}
                  max={10}
                  onChange={(v) => onUpdateProcess({ bottomShellLayers: Math.round(v) })}
                />
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce] text-[11px]">Superfície de topo</span>
                  <select
                    value={process.topSurfacePattern}
                    onChange={(e) => onUpdateProcess({ topSurfacePattern: e.target.value as SurfacePattern })}
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="monotonicline">Monotonic Line</option>
                    <option value="monotonic">Monotonic</option>
                    <option value="concentric">Concêntrico</option>
                    <option value="hilbertcurve">Curva de Hilbert</option>
                  </select>
                </div>
                <NumberRow
                  label="Preenchimento (%)"
                  value={process.sparseInfillDensity}
                  step={5}
                  min={0}
                  max={100}
                  onChange={(v) => onUpdateProcess({ sparseInfillDensity: Math.round(v) })}
                />
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce] text-[11px]">Padrão de preenchimento</span>
                  <select
                    value={process.sparseInfillPattern}
                    onChange={(e) =>
                      onUpdateProcess({ sparseInfillPattern: e.target.value as InfillPattern })
                    }
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="gyroid">Gyroid (Sem colisão)</option>
                    <option value="crosshatch">Cross Hatch (Orca Pro)</option>
                    <option value="adaptivecubic">Adaptive Cubic</option>
                    <option value="grid">Grid</option>
                    <option value="rectilinear">Retilíneo</option>
                    <option value="triangles">Triângulos</option>
                    <option value="honeycomb">Colmeia</option>
                    <option value="lightning">Lightning (Econômico)</option>
                  </select>
                </div>
              </>
            )}

            {procTab === 'speed' && (
              <>
                <NumberRow
                  label="1ª Camada (mm/s)"
                  value={process.firstLayerSpeed}
                  step={5}
                  min={15}
                  max={120}
                  onChange={(v) => onUpdateProcess({ firstLayerSpeed: v })}
                />
                <NumberRow
                  label="Parede externa (mm/s)"
                  value={process.outerWallSpeed}
                  step={10}
                  min={30}
                  max={300}
                  onChange={(v) => onUpdateProcess({ outerWallSpeed: v })}
                />
                <NumberRow
                  label="Parede interna (mm/s)"
                  value={process.innerWallSpeed}
                  step={10}
                  min={40}
                  max={300}
                  onChange={(v) => onUpdateProcess({ innerWallSpeed: v })}
                />
                <NumberRow
                  label="Preenchimento (mm/s)"
                  value={process.sparseInfillSpeed}
                  step={10}
                  min={40}
                  max={300}
                  onChange={(v) => onUpdateProcess({ sparseInfillSpeed: v })}
                />
                <NumberRow
                  label="Pontes / Bridge (mm/s)"
                  value={process.bridgeSpeed}
                  step={5}
                  min={15}
                  max={120}
                  onChange={(v) => onUpdateProcess({ bridgeSpeed: v })}
                />
                <NumberRow
                  label="Viagem CoreXY (mm/s)"
                  value={process.travelSpeed}
                  step={20}
                  min={100}
                  max={600}
                  onChange={(v) => onUpdateProcess({ travelSpeed: v })}
                />
                <NumberRow
                  label="Aceleração normal (mm/s²)"
                  value={process.normalAccel}
                  step={1000}
                  min={2000}
                  max={20000}
                  onChange={(v) => onUpdateProcess({ normalAccel: v })}
                />
                <NumberRow
                  label="Aceleração externa (mm/s²)"
                  value={process.outerWallAccel}
                  step={500}
                  min={1000}
                  max={12000}
                  onChange={(v) => onUpdateProcess({ outerWallAccel: v })}
                />
                <NumberRow
                  label="Square Corner Vel / SCV (mm/s)"
                  value={process.squareCornerVelocity}
                  step={1}
                  min={3}
                  max={15}
                  onChange={(v) => onUpdateProcess({ squareCornerVelocity: v })}
                />
                <ToggleRow
                  label="Desacelerar em overhangs (AD5X)"
                  checked={process.overhangSlowdown}
                  onChange={(c) => onUpdateProcess({ overhangSlowdown: c })}
                />
                {process.overhangSlowdown && (
                  <div className="grid grid-cols-3 gap-1.5 bg-[#14161a] p-2 rounded border border-[#2b303a] text-[10px]">
                    <label className="space-y-0.5">
                      <span className="text-[#8c95a6]">25–50%</span>
                      <input
                        type="number"
                        value={process.overhangSpeed25}
                        onChange={(e) => onUpdateProcess({ overhangSpeed25: Number(e.target.value) || 50 })}
                        className="w-full bg-[#1b1f27] border border-[#323846] rounded px-1.5 py-0.5 font-mono-num text-white"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[#8c95a6]">50–75%</span>
                      <input
                        type="number"
                        value={process.overhangSpeed50}
                        onChange={(e) => onUpdateProcess({ overhangSpeed50: Number(e.target.value) || 30 })}
                        className="w-full bg-[#1b1f27] border border-[#323846] rounded px-1.5 py-0.5 font-mono-num text-white"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[#8c95a6]">75–100%</span>
                      <input
                        type="number"
                        value={process.overhangSpeed75}
                        onChange={(e) => onUpdateProcess({ overhangSpeed75: Number(e.target.value) || 18 })}
                        className="w-full bg-[#1b1f27] border border-[#323846] rounded px-1.5 py-0.5 font-mono-num text-white"
                      />
                    </label>
                  </div>
                )}
              </>
            )}

            {procTab === 'support' && (
              <>
                <ToggleRow
                  label="Ativar suportes automáticos"
                  checked={process.enableSupport}
                  onChange={(c) => onUpdateProcess({ enableSupport: c })}
                />
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce] text-[11px]">Tipo de suporte</span>
                  <select
                    value={process.supportType}
                    onChange={(e) => onUpdateProcess({ supportType: e.target.value as SupportType })}
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="tree">Árvore (Tree Auto)</option>
                    <option value="normal">Normal (Auto)</option>
                  </select>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce] text-[11px]">Estilo Orca</span>
                  <select
                    value={process.supportStyle}
                    onChange={(e) => onUpdateProcess({ supportStyle: e.target.value as SupportStyle })}
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="tree_organic">Árvore Orgânica</option>
                    <option value="tree_slim">Árvore Fina (Slim)</option>
                    <option value="tree_strong">Árvore Forte</option>
                    <option value="snug">Justo (Snug)</option>
                    <option value="grid">Grade (Grid)</option>
                  </select>
                </div>
                <NumberRow
                  label="Ângulo limite (°)"
                  value={process.supportThresholdAngle}
                  step={5}
                  min={15}
                  max={65}
                  onChange={(v) => onUpdateProcess({ supportThresholdAngle: v })}
                />
                <NumberRow
                  label="Distância Z Topo (mm)"
                  value={process.supportTopZDistance}
                  step={0.02}
                  min={0.08}
                  max={0.4}
                  onChange={(v) => onUpdateProcess({ supportTopZDistance: v })}
                />
                <NumberRow
                  label="Camadas de interface"
                  value={process.supportInterfaceLayers}
                  step={1}
                  min={0}
                  max={5}
                  onChange={(v) => onUpdateProcess({ supportInterfaceLayers: Math.round(v) })}
                />
                <ToggleRow
                  label="Suporte somente na mesa PEI"
                  checked={process.supportOnBuildPlateOnly}
                  onChange={(c) => onUpdateProcess({ supportOnBuildPlateOnly: c })}
                />
              </>
            )}

            {procTab === 'ifs' && (
              <>
                <ToggleRow
                  label="Purga no preenchimento (Anti-Poop)"
                  checked={flush.flushIntoInfill}
                  onChange={(c) => onUpdateFlush({ flushIntoInfill: c })}
                />
                <ToggleRow
                  label="Purga nos suportes"
                  checked={flush.flushIntoSupport}
                  onChange={(c) => onUpdateFlush({ flushIntoSupport: c })}
                />
                <ToggleRow
                  label="Torre de purga / prime"
                  checked={flush.enablePrimeTower}
                  onChange={(c) => onUpdateFlush({ enablePrimeTower: c })}
                />
                <ToggleRow
                  label="Estacionamento antecipado (anti-bolha)"
                  checked={flush.earlyNozzlePark}
                  onChange={(c) => onUpdateFlush({ earlyNozzlePark: c })}
                />
                <NumberRow
                  label="Multiplicador de purga"
                  value={flush.multiplier}
                  step={0.05}
                  min={0.4}
                  max={2.0}
                  onChange={(v) => onUpdateFlush({ multiplier: v })}
                />
                {firmwareMode === 'zmod_quickswap' ? (
                  <NumberRow
                    label="Retract-Before-Cut (mm)"
                    value={flush.retractBeforeCutMm}
                    step={1}
                    min={0}
                    max={20}
                    onChange={(v) => onUpdateFlush({ retractBeforeCutMm: v })}
                  />
                ) : (
                  <div className="p-2 rounded bg-[#f59e0b]/10 border border-[#f59e0b]/30 text-[11px] text-[#fbbf24] flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      No Firmware Stock, Retract-Before-Cut fica travado. Alterne para{' '}
                      <b>Z-Mod + QuickSwap-5X</b> no topo para economia máxima (-55% purga).
                    </span>
                  </div>
                )}
                <button
                  onClick={onOpenFlushModal}
                  className="w-full py-1.5 rounded bg-[#252932] hover:bg-[#313744] border border-[#00b36b]/40 text-[#34d399] font-medium text-[11px] cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>Abrir Matriz de Purga 4×4 Completa</span>
                </button>
              </>
            )}

            {procTab === 'others' && (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-[#b6bfce]">Aderência à mesa</span>
                  <select
                    value={process.brimType}
                    onChange={(e) => onUpdateProcess({ brimType: e.target.value as BrimType })}
                    className="bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="none">Nenhum</option>
                    <option value="skirt">Skirt (Saia)</option>
                    <option value="outer_only">Brim Externo</option>
                    <option value="outer_and_inner">Brim Externo + Interno</option>
                  </select>
                </div>
                <NumberRow
                  label="Largura do Brim (mm)"
                  value={process.brimWidth}
                  step={1}
                  min={2}
                  max={15}
                  onChange={(v) => onUpdateProcess({ brimWidth: v })}
                />
                <NumberRow
                  label="Z-Hop na retração (mm)"
                  value={process.zHopHeight}
                  step={0.1}
                  min={0}
                  max={1.2}
                  onChange={(v) => onUpdateProcess({ zHopHeight: v })}
                />
                <ToggleRow
                  label="Nivelar mesa antes de imprimir"
                  checked={process.levelingBeforePrint}
                  onChange={(c) => onUpdateProcess({ levelingBeforePrint: c })}
                />
                <ToggleRow
                  label="KAMP malha adaptativa (Z-Mod)"
                  checked={process.enableKamp}
                  onChange={(c) => onUpdateProcess({ enableKamp: c })}
                />
                <div className="pt-1 flex items-center gap-1.5 text-[10px] text-[#7c8596]">
                  <Flame className="w-3 h-3 text-[#f97316]" />
                  <span>Limites AD5X ativos: Bico ≤ 300 °C • Mesa ≤ 110 °C</span>
                </div>
              </>
            )}
          </div>
        </section>
      </div>
    </aside>
  );
}

function NumberRow({
  label,
  value,
  step,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  step: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2">
      <span className="text-[#b6bfce] text-[11px]">{label}</span>
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        value={value}
        onChange={(e) => {
          const parsed = Number(e.target.value);
          if (!Number.isNaN(parsed)) onChange(Math.max(min, Math.min(max, parsed)));
        }}
        className="w-20 bg-[#14161a] border border-[#323846] rounded px-2 py-1 text-[11px] font-mono-num text-right text-white"
      />
    </label>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (c: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 cursor-pointer">
      <span className="text-[#b6bfce] text-[11px]">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="w-4 h-4 accent-[#00b36b] cursor-pointer"
      />
    </label>
  );
}

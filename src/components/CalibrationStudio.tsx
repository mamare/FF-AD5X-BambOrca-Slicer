import {
  Activity,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Droplets,
  Flame,
  Gauge,
  MoveVertical,
  Play,
  Ruler,
  Waves,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { getCalibrationDefaults } from '../data/ad5xPresets';
import type { CalibrationType, FlushSettings, IfsSlot, NozzleSize } from '../types/slicer';

interface CalibrationStudioProps {
  nozzleSize: NozzleSize;
  slots: IfsSlot[];
  flush: FlushSettings;
  onGenerateAndSlice: (
    type: CalibrationType,
    params: {
      startValue: number;
      endValue: number;
      stepValue: number;
      slotIndex: 0 | 1 | 2 | 3;
      secondarySlotIndex?: 0 | 1 | 2 | 3;
    }
  ) => void;
  onApplySlotCalibration: (toolIndex: 0 | 1 | 2 | 3, patch: Partial<IfsSlot>, label: string) => void;
  onApplyFlushCell: (fromIdx: number, toIdx: number, volumeMm3: number) => void;
}

interface CalibSpec {
  id: CalibrationType;
  title: string;
  subtitle: string;
  icon: typeof Flame;
  unit: string;
}

const CALIB_SPECS: CalibSpec[] = [
  {
    id: 'temp_tower',
    title: 'Torre de Temperatura',
    subtitle: 'Define a temperatura ideal de ponte, brilho e adesão entre camadas no hotend 300 °C.',
    icon: Flame,
    unit: '°C',
  },
  {
    id: 'flow_pass1',
    title: 'Taxa de Fluxo — Pass 1 (Grosso)',
    subtitle: 'Gera 9 placas estilo OrcaSlicer (-20% a +20%) para calibrar superfície superior lisa.',
    icon: Waves,
    unit: '%',
  },
  {
    id: 'flow_pass2',
    title: 'Taxa de Fluxo — Pass 2 (Fino)',
    subtitle: 'Refinamento fino (-9% a 0% ou 0% a +9%) após aplicar o resultado do Pass 1.',
    icon: Waves,
    unit: '%',
  },
  {
    id: 'pressure_advance',
    title: 'Pressure Advance (PA / K)',
    subtitle: 'Elimina cantos arredondados e falhas na costura em altas acelerações CoreXY.',
    icon: Activity,
    unit: 'K',
  },
  {
    id: 'retraction',
    title: 'Torre de Retração (Direct Drive)',
    subtitle: 'Testa distância de retração por faixa de altura para eliminar teias (stringing).',
    icon: MoveVertical,
    unit: 'mm',
  },
  {
    id: 'max_volumetric',
    title: 'Fluxo Volumétrico Máximo (MVS)',
    subtitle: 'Descobre o limite real em mm³/s antes de sub-extrusão ou cliques no extrusor.',
    icon: Gauge,
    unit: 'mm³/s',
  },
  {
    id: 'vfa_tolerance',
    title: 'VFA & Tolerância CoreXY',
    subtitle: 'Varredura de velocidade para encontrar paredes limpas sem artefatos verticais (ghosting).',
    icon: Ruler,
    unit: 'mm/s',
  },
  {
    id: 'ifs_flush',
    title: 'Escada de Purga IFS (Anti-Poop)',
    subtitle: 'Exclusivo AD5X: testa 6 volumes de purga entre 2 canais IFS para zerar contaminação gastando o mínimo.',
    icon: Droplets,
    unit: 'mm³',
  },
];

export function CalibrationStudio({
  nozzleSize,
  slots,
  flush,
  onGenerateAndSlice,
  onApplySlotCalibration,
  onApplyFlushCell,
}: CalibrationStudioProps) {
  const [selectedType, setSelectedType] = useState<CalibrationType>('temp_tower');
  const [slotIndex, setSlotIndex] = useState<0 | 1 | 2 | 3>(0);
  const [secondarySlotIndex, setSecondarySlotIndex] = useState<0 | 1 | 2 | 3>(1);

  const spec = CALIB_SPECS.find((s) => s.id === selectedType) ?? CALIB_SPECS[0];
  const activeSlot = slots[slotIndex] ?? slots[0];
  const defaults = getCalibrationDefaults(spec.id, nozzleSize, activeSlot.material);

  const [startValue, setStartValue] = useState<number>(defaults.startValue);
  const [endValue, setEndValue] = useState<number>(defaults.endValue);
  const [stepValue, setStepValue] = useState<number>(defaults.stepValue);

  // Result calculator inputs
  const [measuredInput, setMeasuredInput] = useState<number>(activeSlot.nozzleTemp);
  const [appliedToast, setAppliedToast] = useState<string>('');

  useEffect(() => {
    const nextDefaults = getCalibrationDefaults(selectedType, nozzleSize, activeSlot.material);
    setStartValue(nextDefaults.startValue);
    setEndValue(nextDefaults.endValue);
    setStepValue(nextDefaults.stepValue);
    if (selectedType === 'temp_tower') setMeasuredInput(activeSlot.nozzleTemp);
    else if (selectedType === 'flow_pass1' || selectedType === 'flow_pass2') setMeasuredInput(0);
    else if (selectedType === 'pressure_advance') setMeasuredInput(activeSlot.pressureAdvance);
    else if (selectedType === 'retraction') setMeasuredInput(activeSlot.retractionLength);
    else if (selectedType === 'max_volumetric') setMeasuredInput(activeSlot.maxVolumetricSpeed);
    else if (selectedType === 'ifs_flush') setMeasuredInput(flush.matrix[slotIndex]?.[secondarySlotIndex] ?? 260);
    else setMeasuredInput(nozzleSize === 0.25 ? 60 : 180);
    setAppliedToast('');
  }, [
    selectedType,
    nozzleSize,
    slotIndex,
    activeSlot.material,
    activeSlot.nozzleTemp,
    activeSlot.pressureAdvance,
    activeSlot.retractionLength,
    activeSlot.maxVolumetricSpeed,
    secondarySlotIndex,
    flush.matrix,
  ]);

  const handleSelectSpec = (next: CalibSpec) => {
    setSelectedType(next.id);
    setAppliedToast('');
  };

  const computedFlow = Number((activeSlot.flowRatio * ((100 + measuredInput) / 100)).toFixed(3));

  const handleApplyResult = () => {
    if (selectedType === 'temp_tower') {
      onApplySlotCalibration(
        slotIndex,
        { nozzleTemp: Math.round(measuredInput), firstLayerNozzleTemp: Math.round(measuredInput) + 5 },
        `Temperatura ${Math.round(measuredInput)}°C`
      );
      setAppliedToast(`Temperatura ${Math.round(measuredInput)}°C salva no Canal IFS ${slotIndex + 1}!`);
    } else if (selectedType === 'flow_pass1' || selectedType === 'flow_pass2') {
      onApplySlotCalibration(slotIndex, { flowRatio: computedFlow }, `Fluxo ${computedFlow}`);
      setAppliedToast(`Novo Flow Ratio ${computedFlow} salvo no Canal IFS ${slotIndex + 1}!`);
    } else if (selectedType === 'pressure_advance') {
      const k = Number(measuredInput.toFixed(4));
      onApplySlotCalibration(slotIndex, { pressureAdvance: k }, `Pressure Advance K=${k}`);
      setAppliedToast(`Pressure Advance K=${k} salvo no Canal IFS ${slotIndex + 1}!`);
    } else if (selectedType === 'retraction') {
      const r = Number(measuredInput.toFixed(2));
      onApplySlotCalibration(slotIndex, { retractionLength: r }, `Retração ${r}mm`);
      setAppliedToast(`Retração ${r} mm salva no Canal IFS ${slotIndex + 1}!`);
    } else if (selectedType === 'max_volumetric') {
      const safeMvs = Number((measuredInput * 0.9).toFixed(1));
      onApplySlotCalibration(slotIndex, { maxVolumetricSpeed: safeMvs }, `MVS ${safeMvs} mm³/s`);
      setAppliedToast(`MVS seguro (90%): ${safeMvs} mm³/s salvo no Canal IFS ${slotIndex + 1}!`);
    } else if (selectedType === 'ifs_flush') {
      const vol = Math.round(measuredInput);
      onApplyFlushCell(slotIndex, secondarySlotIndex, vol);
      setAppliedToast(
        `Volume de purga C${slotIndex + 1}→C${secondarySlotIndex + 1} = ${vol} mm³ atualizado na Matriz IFS!`
      );
    }
  };

  const Icon = spec.icon;

  return (
    <div className="flex-1 h-full bg-[#16181c] overflow-y-auto p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#2b303a] pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-[18px] font-bold text-white tracking-tight">
                Suíte de Calibração Avançada — Flashforge AD5X
              </h2>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold font-mono-num bg-[#00b36b]/15 text-[#34d399] border border-[#00b36b]/40">
                Bico Ativo: {nozzleSize.toFixed(2)} mm • {activeSlot.material}
              </span>
            </div>
            <p className="text-[12px] text-[#9aa3b2]">
              Gera geometrias reais + G-code com varredura automática por camada (estilo OrcaSlicer) e grava os valores calibrados direto nos canais do IFS.
            </p>
          </div>
          <div className="flex items-center gap-2 bg-[#1e2127] border border-[#313642] rounded-lg px-3 py-1.5 text-[12px]">
            <span className="text-[#9aa3b2]">Canal IFS Alvo:</span>
            {slots.map((s) => (
              <button
                key={s.slotId}
                onClick={() => setSlotIndex(s.toolIndex)}
                className={`flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-mono-num cursor-pointer ${
                  slotIndex === s.toolIndex
                    ? 'border-[#00c978] bg-[#00b36b]/15 text-white'
                    : 'border-[#313642] text-[#9aa3b2] hover:text-white'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: s.colorHex }} />
                <span>C{s.slotId} ({s.material})</span>
              </button>
            ))}
          </div>
        </div>

        {nozzleSize === 0.25 && (
          <div className="flex items-start gap-3 bg-[#f59e0b]/10 border border-[#f59e0b]/35 rounded-lg px-4 py-3 text-[12px] text-[#fde68a]">
            <AlertTriangle className="w-4 h-4 text-[#f59e0b] shrink-0 mt-0.5" />
            <div>
              <strong className="text-[#fef3c7]">Atenção no OrcaSlicer / Orca-Flashforge com bico 0.25 mm:</strong>{' '}
              ao gerar testes de calibração integrados (Flow, PA, Retração, MVS), o Orca pode sobrescrever{' '}
              <code className="px-1 rounded bg-black/30 font-mono-num">layer_height</code> para{' '}
              <code className="px-1 rounded bg-black/30 font-mono-num">0.20 mm</code>. Antes de fatiar cada teste, confirme{' '}
              <code className="px-1 rounded bg-black/30 font-mono-num">layer_height = 0.12 mm</code> e{' '}
              <code className="px-1 rounded bg-black/30 font-mono-num">1ª camada = 0.15 mm</code>.
            </div>
          </div>
        )}

        {/* Main 2-column layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Calibration Test Catalog */}
          <div className="lg:col-span-5 space-y-2">
            {CALIB_SPECS.map((item) => {
              const ItemIcon = item.icon;
              const active = item.id === selectedType;
              return (
                <button
                  key={item.id}
                  id={`calib-card-${item.id}`}
                  onClick={() => handleSelectSpec(item)}
                  className={`w-full text-left p-3.5 rounded-lg border transition-all cursor-pointer flex items-start gap-3 ${
                    active
                      ? 'bg-[#222630] border-[#00b36b] shadow-md'
                      : 'bg-[#1b1e24] border-[#2b303a] hover:border-[#404858]'
                  }`}
                >
                  <div
                    className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 mt-0.5 ${
                      active ? 'bg-[#00b36b] text-[#0c1410]' : 'bg-[#252932] text-[#9aa3b2]'
                    }`}
                  >
                    <ItemIcon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-white">{item.title}</span>
                      {item.id === 'ifs_flush' && (
                        <span className="text-[9px] font-mono-num px-1.5 py-0.5 rounded bg-[#00b36b]/20 text-[#34d399]">
                          AD5X IFS
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#9aa3b2] mt-0.5 leading-snug">{item.subtitle}</p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Configurator + Result Calculator */}
          <div className="lg:col-span-7 space-y-5">
            {/* Test Generator Card */}
            <div className="bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-[#00b36b]/15 border border-[#00b36b]/40 flex items-center justify-center">
                  <Icon className="w-5 h-5 text-[#00c978]" />
                </div>
                <div>
                  <h3 className="text-[15px] font-bold text-white">{spec.title}</h3>
                  <p className="text-[12px] text-[#9aa3b2]">{defaults.tip}</p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 pt-1">
                <label className="space-y-1 text-[12px]">
                  <span className="text-[#9aa3b2]">Início ({spec.unit})</span>
                  <input
                    type="number"
                    step={defaults.stepValue < 1 ? 0.005 : 1}
                    value={startValue}
                    onChange={(e) => setStartValue(Number(e.target.value))}
                    className="w-full bg-[#131519] border border-[#323846] rounded-md px-3 py-2 font-mono-num text-white"
                  />
                </label>
                <label className="space-y-1 text-[12px]">
                  <span className="text-[#9aa3b2]">Fim ({spec.unit})</span>
                  <input
                    type="number"
                    step={defaults.stepValue < 1 ? 0.005 : 1}
                    value={endValue}
                    onChange={(e) => setEndValue(Number(e.target.value))}
                    className="w-full bg-[#131519] border border-[#323846] rounded-md px-3 py-2 font-mono-num text-white"
                  />
                </label>
                <label className="space-y-1 text-[12px]">
                  <span className="text-[#9aa3b2]">Passo ({spec.unit})</span>
                  <input
                    type="number"
                    step={defaults.stepValue < 1 ? 0.005 : 1}
                    value={stepValue}
                    onChange={(e) => setStepValue(Number(e.target.value))}
                    className="w-full bg-[#131519] border border-[#323846] rounded-md px-3 py-2 font-mono-num text-white"
                  />
                </label>
              </div>

              {selectedType === 'ifs_flush' && (
                <div className="bg-[#22262f] border border-[#313642] rounded-lg p-3 flex items-center justify-between text-[12px]">
                  <span className="text-[#cbd5e1]">Transição testada (Cor Escura → Cor Clara):</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono-num px-2 py-1 rounded bg-[#14161a] text-white">
                      De C{slotIndex + 1} ({activeSlot.material})
                    </span>
                    <span className="text-[#00c978]">→</span>
                    <select
                      value={secondarySlotIndex}
                      onChange={(e) => setSecondarySlotIndex(Number(e.target.value) as 0 | 1 | 2 | 3)}
                      className="bg-[#14161a] border border-[#353b48] rounded px-2 py-1 font-mono-num text-white"
                    >
                      {slots.map((s) => (
                        <option key={s.slotId} value={s.toolIndex}>
                          Para C{s.slotId} ({s.material})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <button
                id="btn-generate-calibration"
                onClick={() =>
                  onGenerateAndSlice(selectedType, {
                    startValue,
                    endValue,
                    stepValue,
                    slotIndex,
                    secondarySlotIndex: selectedType === 'ifs_flush' ? secondarySlotIndex : undefined,
                  })
                }
                className="w-full py-2.5 rounded-lg bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-bold text-[13px] flex items-center justify-center gap-2 shadow cursor-pointer"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>Gerar Geometria 3D e Fatiar Teste na Mesa AD5X</span>
              </button>
            </div>

            {/* Interactive Calibration Result Calculator */}
            <div className="bg-[#1b1e24] border border-[#2f3542] rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2 text-[14px] font-bold text-white">
                <Calculator className="w-4 h-4 text-[#38bdf8]" />
                <span>Calculadora de Resultado & Gravação no Canal IFS {slotIndex + 1}</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
                <label className="space-y-1">
                  <span className="text-[#9aa3b2]">
                    {selectedType === 'flow_pass1' || selectedType === 'flow_pass2'
                      ? 'Melhor placa visual (ex: -5 ou +2 em %)'
                      : selectedType === 'max_volumetric'
                        ? 'Fluxo onde iniciou falha (mm³/s — aplicaremos 90%)'
                        : `Melhor valor observado (${spec.unit})`}
                  </span>
                  <input
                    type="number"
                    step={
                      selectedType === 'pressure_advance'
                        ? nozzleSize === 0.25
                          ? 0.005
                          : 0.002
                        : selectedType === 'retraction'
                          ? 0.1
                          : selectedType === 'max_volumetric' && nozzleSize === 0.25
                            ? 0.5
                            : 1
                    }
                    value={measuredInput}
                    onChange={(e) => setMeasuredInput(Number(e.target.value))}
                    className="w-full bg-[#131519] border border-[#353b48] rounded-md px-3 py-2 font-mono-num text-white"
                  />
                </label>

                <div className="bg-[#14161a] border border-[#2b303a] rounded-md p-3 flex flex-col justify-center">
                  <span className="text-[10px] uppercase tracking-wider text-[#8c95a6]">
                    Valor Atual no Canal {slotIndex + 1} → Novo Valor
                  </span>
                  <div className="text-[14px] font-bold font-mono-num text-[#34d399] mt-1">
                    {selectedType === 'temp_tower' && `${activeSlot.nozzleTemp}°C → ${Math.round(measuredInput)}°C`}
                    {(selectedType === 'flow_pass1' || selectedType === 'flow_pass2') &&
                      `${activeSlot.flowRatio} → ${computedFlow}`}
                    {selectedType === 'pressure_advance' &&
                      `${activeSlot.pressureAdvance} → ${Number(measuredInput).toFixed(4)}`}
                    {selectedType === 'retraction' &&
                      `${activeSlot.retractionLength}mm → ${Number(measuredInput).toFixed(2)}mm`}
                    {selectedType === 'max_volumetric' &&
                      `${activeSlot.maxVolumetricSpeed} → ${(measuredInput * 0.9).toFixed(1)} mm³/s`}
                    {selectedType === 'vfa_tolerance' && `Velocidade doce sugerida: ${Math.round(measuredInput)} mm/s`}
                    {selectedType === 'ifs_flush' &&
                      `${flush.matrix[slotIndex]?.[secondarySlotIndex] ?? 260} → ${Math.round(measuredInput)} mm³`}
                  </div>
                </div>
              </div>

              {selectedType !== 'vfa_tolerance' && (
                <button
                  onClick={handleApplyResult}
                  className="px-4 py-2 rounded-md bg-[#252932] hover:bg-[#313744] border border-[#00b36b]/50 text-[#34d399] font-semibold text-[12px] cursor-pointer"
                >
                  Salvar Calibração Direto no Perfil IFS
                </button>
              )}

              {appliedToast && (
                <div className="flex items-center gap-2 text-[12px] text-[#34d399] bg-[#00b36b]/12 border border-[#00b36b]/35 rounded-md px-3 py-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{appliedToast}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

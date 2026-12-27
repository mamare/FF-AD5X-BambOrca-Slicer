import { Droplets, RotateCcw, Sparkles, X, Zap } from 'lucide-react';
import { computeAutoFlushMatrix } from '../data/ad5xPresets';
import type { FirmwareMode, FlushSettings, IfsSlot } from '../types/slicer';

interface FlushMatrixModalProps {
  open: boolean;
  onClose: () => void;
  slots: IfsSlot[];
  flush: FlushSettings;
  firmwareMode: FirmwareMode;
  onUpdateFlush: (patch: Partial<FlushSettings>) => void;
}

export function FlushMatrixModal({
  open,
  onClose,
  slots,
  flush,
  firmwareMode,
  onUpdateFlush,
}: FlushMatrixModalProps) {
  if (!open) return null;

  const updateCell = (row: number, col: number, value: number) => {
    const next = flush.matrix.map((r, ri) =>
      r.map((cell, ci) => (ri === row && ci === col ? Math.max(0, Math.min(800, value)) : cell))
    );
    onUpdateFlush({ matrix: next });
  };

  const handleAutoCalc = () => {
    onUpdateFlush({
      matrix: computeAutoFlushMatrix(slots, firmwareMode),
    });
  };

  const applyAggressiveEco = () => {
    onUpdateFlush({
      matrix: computeAutoFlushMatrix(slots, 'zmod_quickswap'),
      multiplier: firmwareMode === 'zmod_quickswap' ? 0.55 : 0.7,
      flushIntoInfill: true,
      flushIntoSupport: true,
      earlyNozzlePark: true,
      retractBeforeCutMm: firmwareMode === 'zmod_quickswap' ? 17 : 0,
      primeTowerWidth: 26,
      primeTowerVolume: 24,
    });
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="w-full max-w-3xl bg-[#1c1f26] border border-[#343a47] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#16181c] border-b border-[#2c313d] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#00b36b]/15 border border-[#00b36b]/40 flex items-center justify-center">
              <Droplets className="w-4 h-4 text-[#00c978]" />
            </div>
            <div>
              <h2 className="text-[14px] font-bold text-white">
                Matriz de Purga IFS 4×4 & Motor Anti-Desperdício (AD5X)
              </h2>
              <p className="text-[11px] text-[#9aa3b2]">
                Volumes em mm³ na transição De (linha) → Para (coluna). Preto→Branco exige mais purga que Branco→Preto.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded hover:bg-[#2a2f3a] text-[#9aa3b2] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto max-h-[78vh]">
          {/* Quick Presets */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#232730] border border-[#313642] rounded-lg p-3">
            <div className="flex items-center gap-3">
              <label className="text-[12px] text-[#cbd5e1] flex items-center gap-2">
                <span>Multiplicador Global:</span>
                <input
                  type="number"
                  step={0.05}
                  min={0.4}
                  max={2.0}
                  value={flush.multiplier}
                  onChange={(e) =>
                    onUpdateFlush({
                      multiplier: Math.max(0.4, Math.min(2.0, Number(e.target.value) || 0.8)),
                    })
                  }
                  className="w-20 bg-[#14161a] border border-[#353b48] rounded px-2 py-1 font-mono-num text-white text-right"
                />
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleAutoCalc}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2c313d] hover:bg-[#363c4b] text-[#e5e7eb] text-[12px] font-medium cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#38bdf8]" />
                <span>Auto-Calcular por Cor</span>
              </button>
              <button
                onClick={applyAggressiveEco}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] text-[12px] font-semibold cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Aplicar Eco Anti-Poop (-50%)</span>
              </button>
            </div>
          </div>

          {/* 4x4 Matrix Table */}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr>
                  <th className="p-2 text-left text-[11px] text-[#8c95a6] font-medium">De \ Para</th>
                  {slots.map((s) => (
                    <th key={s.slotId} className="p-2 text-center">
                      <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-[#232730] border border-[#323846]">
                        <span
                          className="w-3 h-3 rounded-full border border-white/25"
                          style={{ backgroundColor: s.colorHex }}
                        />
                        <span className="font-mono-num text-white">C{s.slotId}</span>
                        <span className="text-[10px] text-[#9aa3b2]">{s.material}</span>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {slots.map((fromSlot, ri) => (
                  <tr key={fromSlot.slotId} className="border-t border-[#2b303a]">
                    <td className="p-2">
                      <div className="inline-flex items-center gap-1.5">
                        <span
                          className="w-3.5 h-3.5 rounded-full border border-white/25"
                          style={{ backgroundColor: fromSlot.colorHex }}
                        />
                        <span className="font-mono-num font-semibold text-white">Canal {fromSlot.slotId}</span>
                      </div>
                    </td>
                    {slots.map((toSlot, ci) => {
                      const val = flush.matrix[ri]?.[ci] ?? 0;
                      const eff = Math.round(val * flush.multiplier);
                      return (
                        <td key={toSlot.slotId} className="p-2 text-center">
                          {ri === ci ? (
                            <span className="text-[#4b5563] font-mono-num">—</span>
                          ) : (
                            <div className="flex flex-col items-center gap-0.5">
                              <input
                                type="number"
                                step={10}
                                min={0}
                                max={800}
                                value={val}
                                onChange={(e) => updateCell(ri, ci, Number(e.target.value) || 0)}
                                className="w-20 bg-[#14161a] border border-[#353b48] focus:border-[#00c978] rounded px-2 py-1 text-center font-mono-num text-white"
                              />
                              <span className="text-[10px] font-mono-num text-[#6c7586]">
                                efetivo: {eff} mm³
                              </span>
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Anti-Poop & QuickSwap-5X Controls */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="bg-[#22262f] border border-[#313642] rounded-lg p-3.5 space-y-2.5">
              <h3 className="text-[12px] font-semibold text-white">Redução de Desperdício na Peça</h3>
              <label className="flex items-center justify-between text-[12px] text-[#cbd5e1] cursor-pointer">
                <span>Purgar no preenchimento (Flush into Infill)</span>
                <input
                  type="checkbox"
                  checked={flush.flushIntoInfill}
                  onChange={(e) => onUpdateFlush({ flushIntoInfill: e.target.checked })}
                  className="w-4 h-4 accent-[#00b36b]"
                />
              </label>
              <label className="flex items-center justify-between text-[12px] text-[#cbd5e1] cursor-pointer">
                <span>Purgar nos suportes (Flush into Support)</span>
                <input
                  type="checkbox"
                  checked={flush.flushIntoSupport}
                  onChange={(e) => onUpdateFlush({ flushIntoSupport: e.target.checked })}
                  className="w-4 h-4 accent-[#00b36b]"
                />
              </label>
              <label className="flex items-center justify-between text-[12px] text-[#cbd5e1] cursor-pointer">
                <span>Objeto de sacrifício (Flush into Object)</span>
                <input
                  type="checkbox"
                  checked={flush.flushIntoObject}
                  onChange={(e) => onUpdateFlush({ flushIntoObject: e.target.checked })}
                  className="w-4 h-4 accent-[#00b36b]"
                />
              </label>
              <label className="flex items-center justify-between text-[12px] text-[#cbd5e1]">
                <span>Largura da Torre de Purga (mm)</span>
                <input
                  type="number"
                  min={15}
                  max={60}
                  value={flush.primeTowerWidth}
                  onChange={(e) =>
                    onUpdateFlush({ primeTowerWidth: Math.max(15, Math.min(60, Number(e.target.value) || 30)) })
                  }
                  className="w-20 bg-[#14161a] border border-[#353b48] rounded px-2 py-0.5 font-mono-num text-right text-white"
                />
              </label>
            </div>

            <div className="bg-[#22262f] border border-[#313642] rounded-lg p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-white flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-[#00c978]" />
                  <span>Otimização de Hardware IFS / QuickSwap</span>
                </h3>
                <span className="text-[10px] font-mono-num px-1.5 py-0.5 rounded bg-[#14161a] text-[#9aa3b2]">
                  {firmwareMode === 'zmod_quickswap' ? 'Z-Mod Ativo' : 'Stock IFS'}
                </span>
              </div>
              <label className="flex items-center justify-between text-[12px] text-[#cbd5e1] cursor-pointer">
                <span>Estacionar bico antes do corte (anti-bolha)</span>
                <input
                  type="checkbox"
                  checked={flush.earlyNozzlePark}
                  onChange={(e) => onUpdateFlush({ earlyNozzlePark: e.target.checked })}
                  className="w-4 h-4 accent-[#00b36b]"
                />
              </label>
              <label className="flex items-center justify-between text-[12px] text-[#cbd5e1]">
                <span>Retract-Before-Cut (mm) [Z-Mod]</span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  disabled={firmwareMode !== 'zmod_quickswap'}
                  value={flush.retractBeforeCutMm}
                  onChange={(e) =>
                    onUpdateFlush({ retractBeforeCutMm: Math.max(0, Math.min(20, Number(e.target.value) || 0)) })
                  }
                  className="w-20 bg-[#14161a] border border-[#353b48] rounded px-2 py-0.5 font-mono-num text-right text-white disabled:opacity-40"
                />
              </label>
              <label className="flex items-center justify-between text-[12px] text-[#cbd5e1]">
                <span>Velocidade avanço IFS (mm/min)</span>
                <input
                  type="number"
                  step={100}
                  min={800}
                  max={3000}
                  disabled={firmwareMode !== 'zmod_quickswap'}
                  value={flush.ifsFeedSpeedMmMin}
                  onChange={(e) =>
                    onUpdateFlush({ ifsFeedSpeedMmMin: Math.max(800, Math.min(3000, Number(e.target.value) || 1200)) })
                  }
                  className="w-20 bg-[#14161a] border border-[#353b48] rounded px-2 py-0.5 font-mono-num text-right text-white disabled:opacity-40"
                />
              </label>
              <label className="flex items-center justify-between text-[12px] text-[#cbd5e1] cursor-pointer">
                <span>Ações em paralelo QuickSwap-5X (-28s/troca)</span>
                <input
                  type="checkbox"
                  disabled={firmwareMode !== 'zmod_quickswap'}
                  checked={flush.quickswapParallel}
                  onChange={(e) => onUpdateFlush({ quickswapParallel: e.target.checked })}
                  className="w-4 h-4 accent-[#00b36b] disabled:opacity-40"
                />
              </label>
            </div>
          </div>
        </div>

        <div className="px-5 py-3 bg-[#16181c] border-t border-[#2c313d] flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-semibold text-[12px] cursor-pointer"
          >
            Salvar Matriz IFS
          </button>
        </div>
      </div>
    </div>
  );
}

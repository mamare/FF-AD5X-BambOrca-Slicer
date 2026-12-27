import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Code2,
  Download,
  FileArchive,
  FileJson,
  Info,
  Leaf,
  Repeat,
  Scale,
  Send,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import type { PrintabilityReport, PrintGuardFixId } from '../engine/printabilityGuard';
import type { IfsSlot, SliceResult } from '../types/slicer';

interface PreviewPanelProps {
  sliceResult: SliceResult | null;
  slots: IfsSlot[];
  printGuardReport: PrintabilityReport;
  onApplyGuardFix: (fixId: PrintGuardFixId) => void;
  onExport3mf: () => void;
  onExportGcode: () => void;
  onExportOrcaProfile: () => void;
  onSendToPrinter: () => void;
  exportBusy: boolean;
}

function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function PreviewPanel({
  sliceResult,
  slots,
  printGuardReport,
  onApplyGuardFix,
  onExport3mf,
  onExportGcode,
  onExportOrcaProfile,
  onSendToPrinter,
  exportBusy,
}: PreviewPanelProps) {
  const [showGcode, setShowGcode] = useState(false);

  if (!sliceResult) {
    return (
      <aside className="w-[336px] shrink-0 h-full bg-[#1b1e24] border-r border-[#2b303a] p-5 flex flex-col items-center justify-center text-center gap-3">
        <FileArchive className="w-10 h-10 text-[#4b5563]" />
        <p className="text-[13px] font-semibold text-white">Nenhum fatiamento ativo</p>
        <p className="text-[12px] text-[#8c95a6]">
          Clique em <b>Fatiar Mesa</b> no canto superior direito para gerar camadas, caminhos 3D,
          estimativa de purga IFS e G-code nativo da AD5X.
        </p>
      </aside>
    );
  }

  const wastePct =
    sliceResult.totalWeightGrams > 0
      ? Math.round(
          ((sliceResult.purgeWeightGrams + sliceResult.primeTowerWeightGrams) /
            sliceResult.totalWeightGrams) *
            100
        )
      : 0;

  return (
    <aside className="w-[336px] shrink-0 h-full bg-[#1b1e24] border-r border-[#2b303a] flex flex-col overflow-hidden">
      <div className="p-3.5 border-b border-[#2b303a] bg-[#1e2128]">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#9aa3b2]">
            Resumo do Fatiamento AD5X
          </span>
          <span className="text-[10px] font-mono-num px-1.5 py-0.5 rounded bg-[#00b36b]/15 text-[#34d399]">
            {sliceResult.totalLayers} camadas
          </span>
        </div>

        {/* Core KPI Grid */}
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-[#15181d] border border-[#2d323e] rounded-md p-2.5">
            <div className="flex items-center gap-1 text-[10px] text-[#8c95a6] mb-0.5">
              <Clock className="w-3 h-3 text-[#38bdf8]" />
              <span>Tempo Estimado</span>
            </div>
            <div className="text-[15px] font-bold font-mono-num text-white">
              {formatDuration(sliceResult.estimatedTimeSeconds)}
            </div>
          </div>
          <div className="bg-[#15181d] border border-[#2d323e] rounded-md p-2.5">
            <div className="flex items-center gap-1 text-[10px] text-[#8c95a6] mb-0.5">
              <Scale className="w-3 h-3 text-[#00c978]" />
              <span>Peso & Custo</span>
            </div>
            <div className="text-[15px] font-bold font-mono-num text-white">
              {sliceResult.totalWeightGrams.toFixed(1)}g
              <span className="text-[11px] font-normal text-[#9aa3b2] ml-1.5">
                R$ {sliceResult.totalCostBRL.toFixed(2)}
              </span>
            </div>
          </div>
          <div className="bg-[#15181d] border border-[#2d323e] rounded-md p-2.5">
            <div className="flex items-center gap-1 text-[10px] text-[#8c95a6] mb-0.5">
              <Repeat className="w-3 h-3 text-[#f59e0b]" />
              <span>Trocas IFS</span>
            </div>
            <div className="text-[14px] font-bold font-mono-num text-white">
              {sliceResult.filamentChanges} trocas
            </div>
          </div>
          <div className="bg-[#15181d] border border-[#2d323e] rounded-md p-2.5">
            <div className="flex items-center gap-1 text-[10px] text-[#8c95a6] mb-0.5">
              <Leaf className="w-3 h-3 text-[#34d399]" />
              <span>Economia Anti-Poop</span>
            </div>
            <div className="text-[14px] font-bold font-mono-num text-[#34d399]">
              {sliceResult.savedPurgeGrams > 0 ? `-${sliceResult.savedPurgeGrams.toFixed(1)}g` : '0.0g'}
              <span className="text-[10px] font-normal ml-1">
                (R$ {sliceResult.savedCostBRL.toFixed(2)})
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Scrollable Breakdown */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {/* Guardiao AD5X (>= 96% Printability Pre-Flight) */}
        <div
          className={`rounded-lg p-3 border space-y-2 text-[11px] ${
            printGuardReport.ready
              ? 'bg-[#00b36b]/10 border-[#00b36b]/40'
              : printGuardReport.scorePct >= 82
                ? 'bg-[#f59e0b]/10 border-[#f59e0b]/45'
                : 'bg-[#ef4444]/10 border-[#ef4444]/45'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-semibold text-white">
              <ShieldCheck
                className={`w-4 h-4 shrink-0 ${
                  printGuardReport.ready ? 'text-[#34d399]' : printGuardReport.scorePct >= 82 ? 'text-[#fbbf24]' : 'text-[#f87171]'
                }`}
              />
              <span>Guardião AD5X (Meta ≥ 96%)</span>
            </span>
            <span
              className={`px-1.5 py-0.5 rounded font-mono-num font-bold text-[10px] ${
                printGuardReport.ready
                  ? 'bg-[#00b36b]/25 text-[#34d399]'
                  : printGuardReport.scorePct >= 82
                    ? 'bg-[#f59e0b]/25 text-[#fbbf24]'
                    : 'bg-[#ef4444]/25 text-[#f87171]'
              }`}
            >
              {printGuardReport.scorePct}%
            </span>
          </div>
          <div className="h-1.5 bg-[#121418] rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                printGuardReport.ready ? 'bg-[#00c978]' : printGuardReport.scorePct >= 82 ? 'bg-[#f59e0b]' : 'bg-[#ef4444]'
              }`}
              style={{ width: `${printGuardReport.scorePct}%` }}
            />
          </div>
          {printGuardReport.ready ? (
            <div className="text-[10px] text-[#34d399]">
              ✓ Pronta para envio seguro na AD5X (contato, suportes, purga e 1ª camada aprovados).
            </div>
          ) : (
            <div className="space-y-1.5 pt-0.5">
              {printGuardReport.checks
                .filter((c) => c.status !== 'pass')
                .map((c) => (
                  <div
                    key={c.id}
                    className="p-2 rounded bg-[#14171d]/80 border border-[#2f3644] flex flex-col gap-1.5"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-white text-[10px] leading-tight">
                        {c.title} <span className="text-[#fca5a5] font-mono-num">(-{c.penaltyPct}%)</span>
                      </div>
                      <div className="text-[10px] text-[#9aa3b2] mt-0.5 leading-snug">{c.detail}</div>
                    </div>
                    {c.fixId && c.fixLabel && (
                      <button
                        onClick={() => onApplyGuardFix(c.fixId!)}
                        className="self-start px-2.5 py-1 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-bold text-[10px] shrink-0 flex items-center gap-1 cursor-pointer"
                      >
                        <Wrench className="w-2.5 h-2.5" />
                        <span>{c.fixLabel}</span>
                      </button>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>

        {/* Waste Breakdown */}
        <div className="bg-[#22262e] border border-[#303542] rounded-lg p-3 space-y-2 text-[11px]">
          <div className="flex items-center justify-between font-semibold text-white">
            <span>Distribuição de Material</span>
            <span className="font-mono-num text-[#9aa3b2]">Desperdício: {wastePct}%</span>
          </div>
          <div className="space-y-1 text-[#cbd5e1] font-mono-num">
            <div className="flex justify-between">
              <span className="text-[#9aa3b2]">Peça útil:</span>
              <span>{sliceResult.modelWeightGrams.toFixed(2)} g</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#9aa3b2]">Purga na calha (Poop):</span>
              <span className="text-[#fbbf24]">{sliceResult.purgeWeightGrams.toFixed(2)} g</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#9aa3b2]">Torre de Prime:</span>
              <span className="text-[#38bdf8]">{sliceResult.primeTowerWeightGrams.toFixed(2)} g</span>
            </div>
            {sliceResult.baselineStockPurgeGrams > 0 && (
              <div className="flex justify-between pt-1 border-t border-[#2f3440] text-[#34d399]">
                <span>Vs. Purga Stock Padrão:</span>
                <span>{sliceResult.baselineStockPurgeGrams.toFixed(1)} g → {sliceResult.purgeWeightGrams.toFixed(1)} g</span>
              </div>
            )}
          </div>
        </div>

        {/* Per-IFS Channel Breakdown */}
        <div className="bg-[#22262e] border border-[#303542] rounded-lg p-3 space-y-2">
          <div className="text-[11px] font-semibold text-white">Consumo por Canal IFS</div>
          {slots.map((slot) => {
            const g = sliceResult.perSlotGrams[slot.toolIndex];
            const pct =
              sliceResult.totalWeightGrams > 0 ? Math.min(100, (g / sliceResult.totalWeightGrams) * 100) : 0;
            const used = sliceResult.usedSlots.includes(slot.toolIndex);
            return (
              <div key={slot.slotId} className={`space-y-1 ${used ? '' : 'opacity-40'}`}>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="flex items-center gap-1.5 text-[#e5e7eb]">
                    <span
                      className="w-2.5 h-2.5 rounded-full border border-white/25"
                      style={{ backgroundColor: slot.colorHex }}
                    />
                    <span className="font-mono-num">C{slot.slotId}</span>
                    <span className="text-[#9aa3b2]">{slot.material}</span>
                  </span>
                  <span className="font-mono-num text-white">{g.toFixed(2)} g</span>
                </div>
                <div className="h-1.5 bg-[#15181d] rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${pct}%`, backgroundColor: slot.colorHex }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Line Type Color Legend */}
        <div className="bg-[#22262e] border border-[#303542] rounded-lg p-3 space-y-1.5">
          <div className="text-[11px] font-semibold text-white">Legenda (Tipo de Linha)</div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px] text-[#cbd5e1]">
            {[
              { label: 'Parede Externa', color: '#f97316' },
              { label: 'Parede Interna', color: '#eab308' },
              { label: 'Preenchimento', color: '#ef4444' },
              { label: 'Topo / Base', color: '#38bdf8' },
              { label: 'Torre de Purga', color: '#00c978' },
              { label: 'Brim / Skirt', color: '#22c55e' },
            ].map((item) => (
              <div key={item.label} className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: item.color }} />
                <span>{item.label}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Warnings */}
        {sliceResult.warnings.length > 0 && (
          <div className="space-y-1.5">
            {sliceResult.warnings.map((w, i) => (
              <div
                key={`${w.code}_${i}`}
                className={`p-2.5 rounded-lg border text-[11px] flex items-start gap-2 ${
                  w.severity === 'error'
                    ? 'bg-[#ef4444]/12 border-[#ef4444]/40 text-[#fca5a5]'
                    : w.severity === 'warning'
                      ? 'bg-[#f59e0b]/12 border-[#f59e0b]/40 text-[#fcd34d]'
                      : 'bg-[#38bdf8]/10 border-[#38bdf8]/35 text-[#bae6fd]'
                }`}
              >
                {w.severity === 'info' ? (
                  <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="font-semibold">{w.title}</div>
                  <div className="opacity-85 mt-0.5 leading-snug">{w.detail}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* G-code Live Inspector */}
        <div className="bg-[#22262e] border border-[#303542] rounded-lg overflow-hidden">
          <button
            onClick={() => setShowGcode((v) => !v)}
            className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-medium text-[#d1d5db] hover:bg-[#2a2f3a] cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <Code2 className="w-3.5 h-3.5 text-[#00c978]" />
              <span>Inspecionar G-code ({sliceResult.gcodeLines.toLocaleString()} linhas)</span>
            </span>
            <span className="text-[10px] text-[#8c95a6]">{showGcode ? 'Ocultar' : 'Expandir'}</span>
          </button>
          {showGcode && (
            <pre className="p-2.5 bg-[#121418] text-[10px] font-mono-num text-[#94a3b8] max-h-48 overflow-auto border-t border-[#2b303a] whitespace-pre-wrap">
              {sliceResult.gcode.split('\n').slice(0, 120).join('\n')}
              {sliceResult.gcodeLines > 120 ? '\n... (exporte o arquivo completo para ver todas as linhas)' : ''}
            </pre>
          )}
        </div>
      </div>

      {/* Export & Print Action Footer */}
      <div className="p-3 border-t border-[#2b303a] bg-[#16181c] space-y-2">
        <button
          id="btn-send-to-ad5x"
          onClick={onSendToPrinter}
          disabled={exportBusy}
          className="w-full py-2 rounded-md bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-bold text-[12px] flex items-center justify-center gap-1.5 shadow cursor-pointer"
        >
          <Send className="w-3.5 h-3.5" />
          <span>Imprimir na AD5X via LAN (IFS)</span>
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            id="btn-export-3mf"
            onClick={onExport3mf}
            disabled={exportBusy}
            className="py-1.5 px-2 rounded bg-[#252932] hover:bg-[#303643] border border-[#384050] text-white text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <FileArchive className="w-3.5 h-3.5 text-[#00c978]" />
            <span>.gcode.3mf</span>
          </button>
          <button
            id="btn-export-gcode"
            onClick={onExportGcode}
            disabled={exportBusy}
            className="py-1.5 px-2 rounded bg-[#252932] hover:bg-[#303643] border border-[#384050] text-[#d1d5db] text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#38bdf8]" />
            <span>.gcode</span>
          </button>
        </div>

        <button
          onClick={onExportOrcaProfile}
          className="w-full py-1.5 px-2 rounded bg-[#1d2027] hover:bg-[#272b35] border border-[#2f3542] text-[#9aa3b2] hover:text-white text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <FileJson className="w-3.5 h-3.5" />
          <span>Exportar Bundle Perfis OrcaSlicer (.json)</span>
        </button>

        <div className="flex items-center gap-1 text-[10px] text-[#6c7586] justify-center">
          <CheckCircle2 className="w-3 h-3 text-[#00b36b]" />
          <span>.gcode.3mf habilita remapeamento IFS na tela da AD5X</span>
        </div>
      </div>
    </aside>
  );
}

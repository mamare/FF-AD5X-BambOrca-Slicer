import {
  CheckCircle2,
  Cpu,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Palette,
  RefreshCw,
  Scissors,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  applyRegionsToFaceSlotMap,
  autoSegmentMesh,
  buildPlateSummaryFromRegions,
  extractRegionsToMultipartModels,
  planMultiColorPlates,
  projectReferenceImageColors,
} from '../engine/meshSegmenter';
import { exportModelsToBinarySTL } from '../engine/stlExporter';
import type {
  AiSegmenterBackend,
  AiSegmenterHealth,
  AiSegmenterSettings,
  IfsSlot,
  SceneModel,
  SegmentationMethod,
  SegmentedRegion,
} from '../types/slicer';

interface AutoSegmentPanelProps {
  open: boolean;
  onClose: () => void;
  model: SceneModel | null;
  slots: IfsSlot[];
  colorViewMode: 'real_colors' | 'ifs_slots';
  onColorViewModeChange: (mode: 'real_colors' | 'ifs_slots') => void;
  aiSettings: AiSegmenterSettings;
  onUpdateAiSettings: (patch: Partial<AiSegmenterSettings>) => void;
  onUpdateModel: (id: string, patch: Partial<SceneModel>) => void;
  onExtractMultipart: (sourceModelId: string, newParts: SceneModel[], modeLabel: string) => void;
  onSyncPlateColorsToIfs: (colorsHex: string[]) => void;
  onToast: (text: string, type?: 'ok' | 'err') => void;
}

export function AutoSegmentPanel({
  open,
  onClose,
  model,
  slots,
  colorViewMode,
  onColorViewModeChange,
  aiSettings,
  onUpdateAiSettings,
  onUpdateModel,
  onExtractMultipart,
  onSyncPlateColorsToIfs,
  onToast,
}: AutoSegmentPanelProps) {
  const imgInputRef = useRef<HTMLInputElement>(null);

  const hasOriginalColors = Boolean(model?.triangleColorsRgb && model.triangleColorsRgb.length > 0);
  const [method, setMethod] = useState<SegmentationMethod>(
    hasOriginalColors ? 'glb_texture_colors' : 'smart_parts'
  );
  const [targetParts, setTargetParts] = useState<number>(hasOriginalColors ? 8 : 6);
  const [maxColorsPerPlate, setMaxColorsPerPlate] = useState<number>(4);
  const [angleThreshold, setAngleThreshold] = useState<number>(32);
  const [running, setRunning] = useState(false);

  // Reference image -> Vertex Colors state
  const [refImageUrl, setRefImageUrl] = useState<string>('');
  const [refImageData, setRefImageData] = useState<ImageData | null>(null);
  const [refYawDeg, setRefYawDeg] = useState<number>(0);
  const [refFlipX, setRefFlipX] = useState<boolean>(false);
  const [refBgTol, setRefBgTol] = useState<number>(28);

  // RTX 3060 / Cloud GPU Worker health
  const [gpuHealth, setGpuHealth] = useState<AiSegmenterHealth | null>(null);
  const [checkingGpu, setCheckingGpu] = useState(false);

  useEffect(() => {
    if (hasOriginalColors && method === 'smart_parts') {
      setMethod('glb_texture_colors');
    }
  }, [hasOriginalColors, method]);

  const checkGpuHealth = async () => {
    setCheckingGpu(true);
    try {
      if (window.electronAPI?.checkAiSegmenterHealth) {
        const res = await window.electronAPI.checkAiSegmenterHealth(
          aiSettings.endpointUrl,
          aiSettings.apiKey
        );
        setGpuHealth(res);
      } else {
        const base = (aiSettings.endpointUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
        const res = await fetch(`${base}/health`);
        if (res.ok) {
          const data = (await res.json()) as AiSegmenterHealth;
          setGpuHealth({ ...data, online: true });
        } else {
          setGpuHealth({
            online: false,
            gpuName: '',
            vramTotalGb: 0,
            vramFreeGb: 0,
            activeBackend: '',
            availableBackends: [],
            error: `HTTP ${res.status}`,
          });
        }
      }
    } catch {
      setGpuHealth({
        online: false,
        gpuName: '',
        vramTotalGb: 0,
        vramFreeGb: 0,
        activeBackend: '',
        availableBackends: [],
        error: 'Worker offline',
      });
    } finally {
      setCheckingGpu(false);
    }
  };

  useEffect(() => {
    if (open && method === 'neural_gpu') {
      void checkGpuHealth();
    }
  }, [open, method]);

  const regions = model?.segmentedRegions ?? [];
  const plateSummary = useMemo(() => buildPlateSummaryFromRegions(regions), [regions]);

  if (!open) return null;

  const handleReferenceImageFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const maxSide = 768;
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const w = Math.max(16, Math.round(img.width * scale));
      const h = Math.max(16, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(img, 0, 0, w, h);
        setRefImageData(ctx.getImageData(0, 0, w, h));
        setRefImageUrl(url);
        onToast('Imagem de referência carregada! Clique em "Gerar Cor de Vértices" para pintar o modelo 3D.');
      }
    };
    img.src = url;
    e.target.value = '';
  };

  const handleProjectReferenceColors = () => {
    if (!model || !refImageData) return;
    const rgb = projectReferenceImageColors(model, refImageData, {
      yawDeg: refYawDeg,
      mirrorFlipX: refFlipX,
      bgTolerance: refBgTol,
    });
    onUpdateModel(model.id, {
      triangleColorsRgb: rgb,
      faceSlotMap: undefined,
      segmentedRegions: undefined,
    });
    onColorViewModeChange('real_colors');
    setMethod('glb_texture_colors');
    onToast('Cor de vértices gerada a partir da foto de referência! Agora clique em "Analisar & Segmentar 3D".');
  };

  const handleRunSegmentation = async () => {
    if (!model) {
      onToast('Selecione um modelo 3D na mesa primeiro.', 'err');
      return;
    }
    setRunning(true);
    try {
      if (method === 'neural_gpu') {
        const stlBytes = exportModelsToBinarySTL([model]);
        if (window.electronAPI?.runAiMeshSegmentation) {
          const res = await window.electronAPI.runAiMeshSegmentation({
            endpointUrl: aiSettings.endpointUrl,
            apiKey: aiSettings.apiKey,
            modelBytes: stlBytes,
            fileName: `${model.name}.stl`,
            numParts: targetParts,
            numIfsColors: maxColorsPerPlate,
            backend: aiSettings.backend,
          });
          if (res.ok && res.regions && res.regions.length > 0) {
            onUpdateModel(model.id, {
              segmentedRegions: res.regions,
              faceSlotMap: res.faceSlotMap ?? applyRegionsToFaceSlotMap(res.regions),
            });
            onColorViewModeChange('real_colors');
            onToast(
              `IA GPU (${res.backendUsed ?? 'CUDA'}) detectou ${res.regions.length} partes em ${res.elapsedMs ?? 0}ms!`
            );
            return;
          }
          onToast(
            `Worker GPU offline ou erro (${res.error ?? 'inicie install_rtx3060.bat'}). Rodando motor embutido...`,
            'err'
          );
        } else {
          onToast('Worker GPU requer o app desktop (.exe) ou endpoint CORS ativo. Usando motor embutido...', 'err');
        }
      }

      // Instant built-in CPU segmentation (GLB/Vertex Colors OR Geometric Smart Parts OR Relief OR Z-Zones)
      const effectiveMethod =
        method === 'neural_gpu'
          ? hasOriginalColors
            ? 'glb_texture_colors'
            : 'smart_parts'
          : method === 'glb_texture_colors' && !hasOriginalColors
            ? 'smart_parts'
            : method;

      const result = autoSegmentMesh(model, {
        method: effectiveMethod,
        angleThresholdDeg: angleThreshold,
        targetParts,
        maxColorsPerPlate,
        minimizeSwaps: true,
      });

      onUpdateModel(model.id, {
        segmentedRegions: result.regions,
        faceSlotMap: result.faceSlotMap,
      });
      onColorViewModeChange('real_colors');
      onToast(
        `${result.regions.length} partes/cores detectadas em ${result.elapsedMs}ms → agrupadas em ${result.plateSummary.length} ${
          result.plateSummary.length === 1 ? 'mesa' : 'mesas'
        } AD5X!`
      );
    } finally {
      setRunning(false);
    }
  };

  const updateRegion = (regionId: number, patch: Partial<SegmentedRegion>) => {
    if (!model || !model.segmentedRegions) return;
    const nextRegions = model.segmentedRegions.map((r) => (r.id === regionId ? { ...r, ...patch } : r));
    onUpdateModel(model.id, {
      segmentedRegions: nextRegions,
      faceSlotMap: applyRegionsToFaceSlotMap(nextRegions),
    });
  };

  const handleAutoPlanPlates = () => {
    if (!model || !model.segmentedRegions) return;
    const planned = planMultiColorPlates(model.segmentedRegions, maxColorsPerPlate);
    onUpdateModel(model.id, {
      segmentedRegions: planned.regions,
      faceSlotMap: applyRegionsToFaceSlotMap(planned.regions),
    });
    onToast(`Reorganizado automaticamente em ${planned.plates.length} mesas (≤ ${maxColorsPerPlate} cores IFS/mesa)!`);
  };

  const handleExtract = (mode: 'by_plate_group' | 'by_region') => {
    if (!model || !model.segmentedRegions || model.segmentedRegions.length === 0) {
      onToast('Execute a segmentação primeiro antes de extrair multi-partes.', 'err');
      return;
    }
    const parts = extractRegionsToMultipartModels(model, model.segmentedRegions, mode);
    if (parts.length === 0) {
      onToast('Não foi possível extrair partes válidas.', 'err');
      return;
    }
    onExtractMultipart(
      model.id,
      parts,
      mode === 'by_plate_group' ? 'Multi-Partes Multicores (por Mesa)' : 'Peças Separadas Monocor (0 Purga)'
    );
  };

  return (
    <aside className="absolute top-14 right-3 bottom-3 w-[356px] bg-[#181b21]/97 backdrop-blur-md border border-[#323846] rounded-xl shadow-2xl z-30 flex flex-col overflow-hidden text-[11px]">
      {/* Hidden ref image input */}
      <input
        ref={imgInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={handleReferenceImageFile}
        className="hidden"
      />

      {/* Header */}
      <div className="px-3.5 py-2.5 bg-[#1f232c] border-b border-[#2f3542] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#00c978]" />
          <div>
            <div className="font-bold text-white text-[12px]">Auto-Segmentador 3D IA & Multi-Partes</div>
            <div className="text-[10px] text-[#8c95a6]">
              N-Cores ilimitado • GLB/FBX/OBJ/STL + Foto Ref. • RTX 3060 / Nuvem
            </div>
          </div>
        </div>
        <button
          onClick={onClose}
          className="p-1 rounded hover:bg-[#2c3240] text-[#9aa3b2] hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {!model ? (
          <div className="p-4 text-center text-[#8c95a6] bg-[#14161a] rounded-lg border border-[#2a2f3a]">
            Importe um modelo <code>.glb</code>, <code>.fbx</code>, <code>.obj</code> ou <code>.stl</code> na mesa 3D para começar.
          </div>
        ) : (
          <>
            {/* Active Model & Color View Switch */}
            <div className="p-2.5 rounded-lg bg-[#14161a] border border-[#2a2f3a] space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white truncate max-w-[190px]">{model.name}</span>
                <span className="text-[10px] font-mono-num text-[#8c95a6]">
                  {model.triangleCount.toLocaleString()} tris
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => onColorViewModeChange('real_colors')}
                  className={`flex-1 py-1 rounded text-[10px] font-semibold cursor-pointer ${
                    colorViewMode === 'real_colors'
                      ? 'bg-[#00b36b]/20 text-[#34d399] border border-[#00b36b]/50'
                      : 'bg-[#20242d] text-[#9aa3b2]'
                  }`}
                >
                  Cores Reais (N-Cores)
                </button>
                <button
                  onClick={() => onColorViewModeChange('ifs_slots')}
                  className={`flex-1 py-1 rounded text-[10px] font-semibold cursor-pointer ${
                    colorViewMode === 'ifs_slots'
                      ? 'bg-[#38bdf8]/20 text-[#7dd3fc] border border-[#38bdf8]/50'
                      : 'bg-[#20242d] text-[#9aa3b2]'
                  }`}
                >
                  Canais IFS (C1–C4)
                </button>
              </div>
            </div>

            {/* Reference Image -> Vertex Colors Generator (works on colorless STL / OBJ / FBX!) */}
            <div className="p-2.5 rounded-lg bg-[#1c2029] border border-[#313847] space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5 text-[#f59e0b]" />
                  <span>Gerar Cor de Vértices por Foto (STL/OBJ/FBX)</span>
                </span>
                {hasOriginalColors && (
                  <span className="px-1.5 py-0.5 rounded bg-[#00b36b]/15 text-[#34d399] text-[9px] font-semibold">
                    Vertex Colors OK
                  </span>
                )}
              </div>
              <p className="text-[10px] text-[#9aa3b2] leading-snug">
                Seu modelo não tem cor? Anexe a foto de referência do personagem para projetar as cores nos vértices da malha automaticamente!
              </p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => imgInputRef.current?.click()}
                  className="px-2.5 py-1.5 rounded bg-[#262b36] hover:bg-[#323948] border border-[#3c4455] text-white text-[10px] font-medium cursor-pointer flex items-center gap-1.5"
                >
                  <ImageIcon className="w-3 h-3 text-[#fbbf24]" />
                  <span>{refImageUrl ? 'Trocar Foto Ref.' : 'Anexar Foto Ref.'}</span>
                </button>
                {refImageUrl && (
                  <img
                    src={refImageUrl}
                    alt="Referência"
                    className="w-10 h-10 rounded object-cover border border-[#3f4656]"
                  />
                )}
                {refImageData && (
                  <button
                    onClick={handleProjectReferenceColors}
                    className="flex-1 py-1.5 px-2 rounded bg-[#f59e0b] hover:bg-[#fbbf24] text-[#111317] font-bold text-[10px] cursor-pointer"
                  >
                    Projetar Cores 3D
                  </button>
                )}
              </div>
              {refImageData && (
                <div className="grid grid-cols-2 gap-2 pt-1 text-[10px]">
                  <label className="space-y-0.5">
                    <span className="text-[#9aa3b2]">Ângulo Frente: {refYawDeg}°</span>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={15}
                      value={refYawDeg}
                      onChange={(e) => setRefYawDeg(Number(e.target.value))}
                      className="w-full accent-[#f59e0b]"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[#9aa3b2]">Recorte Fundo: {refBgTol}</span>
                    <input
                      type="range"
                      min={10}
                      max={70}
                      step={2}
                      value={refBgTol}
                      onChange={(e) => setRefBgTol(Number(e.target.value))}
                      className="w-full accent-[#f59e0b]"
                    />
                  </label>
                  <label className="col-span-2 flex items-center gap-1.5 text-[#cbd5e1] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={refFlipX}
                      onChange={(e) => setRefFlipX(e.target.checked)}
                      className="accent-[#f59e0b]"
                    />
                    <span>Espelhar projeção horizontalmente (X)</span>
                  </label>
                </div>
              )}
            </div>

            {/* Segmentation Engine & N-Colors Controls */}
            <div className="p-2.5 rounded-lg bg-[#1c2029] border border-[#313847] space-y-2.5">
              <div className="font-semibold text-white flex items-center gap-1.5">
                <Wand2 className="w-3.5 h-3.5 text-[#34d399]" />
                <span>Motor de Análise & Segmentação</span>
              </div>

              <select
                value={method}
                onChange={(e) => setMethod(e.target.value as SegmentationMethod)}
                className="w-full bg-[#131519] border border-[#353c4c] rounded px-2 py-1.5 text-[11px] text-white"
              >
                <option value="glb_texture_colors">
                  Cores Reais GLB / Vertex Colors (até 12 cores — Instantâneo)
                </option>
                <option value="smart_parts">Partes Geométricas por Arestas/Curvatura (CPU)</option>
                <option value="neural_gpu">IA Neural GPU — RTX 3060 12GB / Nuvem (Hunyuan P3-SAM / CUDA)</option>
                <option value="relief_emboss">Detector de Relevo / Logo / Contorno</option>
                <option value="height_zones">Zonas por Altura Z (Mínimo de Trocas)</option>
              </select>

              {method === 'neural_gpu' && (
                <div className="p-2 rounded bg-[#131519] border border-[#2a303d] space-y-2 text-[10px]">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1 font-semibold text-[#cbd5e1]">
                      <Cpu className="w-3.5 h-3.5 text-[#38bdf8]" />
                      <span>Worker GPU (RTX 3060 / Nuvem)</span>
                    </span>
                    <button
                      onClick={() => void checkGpuHealth()}
                      className="text-[#38bdf8] hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${checkingGpu ? 'animate-spin' : ''}`} />
                      <span>Testar</span>
                    </button>
                  </div>
                  {gpuHealth && (
                    <div
                      className={`px-2 py-1 rounded flex items-center gap-1.5 ${
                        gpuHealth.online
                          ? 'bg-[#00b36b]/15 text-[#34d399] border border-[#00b36b]/35'
                          : 'bg-[#ef4444]/10 text-[#fca5a5] border border-[#ef4444]/30'
                      }`}
                    >
                      <CheckCircle2 className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {gpuHealth.online
                          ? `${gpuHealth.gpuName} (${gpuHealth.vramFreeGb}/${gpuHealth.vramTotalGb}GB) • ${gpuHealth.activeBackend}`
                          : 'Offline — rode ai-segmenter/install_rtx3060.bat ou cole URL Nuvem'}
                      </span>
                    </div>
                  )}
                  <input
                    type="text"
                    value={aiSettings.endpointUrl}
                    onChange={(e) => onUpdateAiSettings({ endpointUrl: e.target.value })}
                    placeholder="http://127.0.0.1:8765 ou https://seu-worker-nuvem..."
                    className="w-full bg-[#1b1f27] border border-[#323846] rounded px-2 py-1 font-mono-num text-white"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={aiSettings.backend}
                      onChange={(e) => onUpdateAiSettings({ backend: e.target.value as AiSegmenterBackend })}
                      className="bg-[#1b1f27] border border-[#323846] rounded px-1.5 py-1 text-white"
                    >
                      <option value="auto">Auto (Melhor GPU)</option>
                      <option value="hunyuan_p3sam">Hunyuan3D-Part (P3-SAM)</option>
                      <option value="partfield">NVIDIA PartField</option>
                      <option value="spectral_cuda">Spectral CUDA (Rápido)</option>
                    </select>
                    <button
                      onClick={() => void window.electronAPI?.openAiSegmenterFolder?.()}
                      className="px-2 py-1 rounded bg-[#252a36] hover:bg-[#313847] text-[#34d399] font-medium flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>Pasta RTX 3060</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 text-[10px]">
                <label className="space-y-1">
                  <span className="text-[#cbd5e1] flex justify-between">
                    <span>Partes / Cores:</span>
                    <strong className="text-[#34d399] font-mono-num">{targetParts}</strong>
                  </span>
                  <input
                    type="range"
                    min={2}
                    max={method === 'glb_texture_colors' ? 12 : 16}
                    step={1}
                    value={targetParts}
                    onChange={(e) => setTargetParts(Number(e.target.value))}
                    className="w-full accent-[#00b36b]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#cbd5e1] flex justify-between">
                    <span>Máx. Cores/Mesa:</span>
                    <strong className="text-[#38bdf8] font-mono-num">{maxColorsPerPlate} IFS</strong>
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={4}
                    step={1}
                    value={maxColorsPerPlate}
                    onChange={(e) => setMaxColorsPerPlate(Number(e.target.value))}
                    className="w-full accent-[#38bdf8]"
                  />
                </label>
              </div>

              {method === 'smart_parts' && (
                <label className="block space-y-0.5 text-[10px]">
                  <span className="text-[#9aa3b2]">Sensibilidade de Aresta (Ângulo): {angleThreshold}°</span>
                  <input
                    type="range"
                    min={15}
                    max={65}
                    step={1}
                    value={angleThreshold}
                    onChange={(e) => setAngleThreshold(Number(e.target.value))}
                    className="w-full accent-[#00b36b]"
                  />
                </label>
              )}

              <button
                onClick={() => void handleRunSegmentation()}
                disabled={running}
                className="w-full py-2 rounded-lg bg-[#00b36b] hover:bg-[#00c978] disabled:opacity-50 text-[#0c1410] font-bold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{running ? 'Segmentando malha 3D...' : 'Analisar & Segmentar 3D Agora'}</span>
              </button>
            </div>

            {/* Detected Regions & Multi-Plate 4-Color AD5X Planner */}
            {regions.length > 0 && (
              <div className="space-y-2.5">
                {/* Multi-Plate Summary Cards */}
                <div className="p-2.5 rounded-lg bg-[#14171d] border border-[#2c3342] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-[#38bdf8]" />
                      <span>Plano Multi-Partes AD5X ({plateSummary.length} mesas)</span>
                    </span>
                    <button
                      onClick={handleAutoPlanPlates}
                      className="text-[10px] text-[#34d399] hover:underline cursor-pointer"
                    >
                      Auto-Agrupar
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {plateSummary.map((p) => (
                      <div
                        key={p.plateGroup}
                        className="p-2 rounded bg-[#1b1f28] border border-[#2d3444] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-white text-[10px] truncate">{p.label}</div>
                          <div className="flex items-center gap-1 mt-1">
                            {p.colorsHex.map((hex, i) => (
                              <span
                                key={`${p.plateGroup}_${hex}_${i}`}
                                className="w-4 h-4 rounded border border-white/25"
                                style={{ backgroundColor: hex }}
                                title={`Canal IFS ${i + 1}: ${hex}`}
                              />
                            ))}
                            <span className="text-[9px] text-[#8c95a6] ml-1">{p.totalAreaPercent}%</span>
                          </div>
                        </div>
                        <button
                          onClick={() => onSyncPlateColorsToIfs(p.colorsHex)}
                          className="px-2 py-1 rounded bg-[#252b38] hover:bg-[#313a4b] text-[#7dd3fc] text-[9px] font-semibold shrink-0 cursor-pointer"
                          title="Carrega as cores desta mesa nos 4 canais IFS do fatiador"
                        >
                          Usar no IFS
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* 1-Click Multipart Extraction */}
                  <div className="grid grid-cols-1 gap-1.5 pt-1">
                    <button
                      onClick={() => handleExtract('by_plate_group')}
                      className="w-full py-1.5 px-2.5 rounded bg-[#38bdf8] hover:bg-[#7dd3fc] text-[#0b1320] font-bold text-[10px] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      <span>Gerar Multi-Partes Multicores (por Mesa IFS)</span>
                    </button>
                    <button
                      onClick={() => handleExtract('by_region')}
                      className="w-full py-1.5 px-2.5 rounded bg-[#252a36] hover:bg-[#313847] border border-[#3a4356] text-[#e5e7eb] font-semibold text-[10px] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Palette className="w-3.5 h-3.5 text-[#34d399]" />
                      <span>Separar Cada Cor em Peça Monocor (0 Purga)</span>
                    </button>
                  </div>
                </div>

                {/* Fine-Adjustment per-region list */}
                <div className="p-2.5 rounded-lg bg-[#14171d] border border-[#2c3342] space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8c95a6]">
                    Ajuste Fino das {regions.length} Partes (Mesa & Canal IFS)
                  </div>
                  <div className="space-y-1 max-h-56 overflow-y-auto pr-0.5">
                    {regions.map((reg) => (
                      <div
                        key={reg.id}
                        className="p-1.5 rounded bg-[#1b1f28] border border-[#2a303f] flex items-center justify-between gap-1.5"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <input
                            type="color"
                            value={reg.colorHex}
                            onChange={(e) => updateRegion(reg.id, { colorHex: e.target.value })}
                            className="w-4 h-4 rounded border-0 bg-transparent cursor-pointer shrink-0"
                            title="Alterar cor real da parte"
                          />
                          <div className="min-w-0">
                            <div className="text-[10px] font-medium text-white truncate">{reg.label}</div>
                            <div className="text-[9px] text-[#8c95a6] font-mono-num">
                              {reg.areaPercent}% • Z={reg.centerZ}mm
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <select
                            value={reg.plateGroup}
                            onChange={(e) => updateRegion(reg.id, { plateGroup: Number(e.target.value) })}
                            className="bg-[#12151b] border border-[#32394a] rounded px-1 py-0.5 text-[9px] text-[#7dd3fc] font-mono-num"
                            title="Grupo / Mesa de Impressão"
                          >
                            {[1, 2, 3, 4, 5, 6].map((pg) => (
                              <option key={pg} value={pg}>
                                M{pg}
                              </option>
                            ))}
                          </select>
                          {slots.map((s) => (
                            <button
                              key={s.slotId}
                              onClick={() => updateRegion(reg.id, { assignedSlot: s.toolIndex })}
                              className={`w-4 h-4 rounded-full border cursor-pointer ${
                                reg.assignedSlot === s.toolIndex
                                  ? 'border-white scale-110 ring-1 ring-[#00c978]'
                                  : 'border-white/25 opacity-55 hover:opacity-100'
                              }`}
                              style={{ backgroundColor: s.colorHex }}
                              title={`Canal IFS ${s.slotId} (${s.material})`}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

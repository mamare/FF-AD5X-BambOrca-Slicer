import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Minus,
  Palette,
  Plus,
  RefreshCw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  analyzeModelColors,
  applyRegionsToFaceSlotMap,
  autoSegmentMesh,
  buildPlateSummaryFromRegions,
  cleanupModelMicroIslands,
  exportModelToColoredPLY,
  extractPhotoPalette,
  extractRegionsToMultipartModels,
  type ExtractRegionsOptions,
  planMultiColorPlates,
  projectReferenceImageColors,
} from '../engine/meshSegmenter';
import {
  DEFAULT_CONNECTOR_OPTIONS,
  DEFAULT_SOLIDIFY_OPTIONS,
  type ConnectorKind,
  type ConnectorShape,
  type SolidifyMode,
} from '../engine/meshSolidifier';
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

export interface ExtractMultipartOptions {
  syncColorsHex?: Array<string | null>;
  sliceAfter?: boolean;
  isolateFirstPlate?: boolean;
}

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
  onExtractMultipart: (
    sourceModelId: string,
    newParts: SceneModel[],
    modeLabel: string,
    options?: ExtractMultipartOptions
  ) => void;
  onSyncPlateColorsToIfs: (colorsHex: Array<string | null>) => void;
  onSyncAndSliceCurrent: (colorsHex: Array<string | null>) => void;
  onToast: (text: string, type?: 'ok' | 'err') => void;
}

type WizardStep = 1 | 2 | 3;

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
  onSyncAndSliceCurrent,
  onToast,
}: AutoSegmentPanelProps) {
  const imgInputRef = useRef<HTMLInputElement>(null);
  const extraImgInputRef = useRef<HTMLInputElement>(null);
  const extraViewTargetRef = useRef<'back' | 'left' | 'right'>('back');
  const refImageUrlRef = useRef<string>('');

  const colorInfo = useMemo(() => analyzeModelColors(model?.triangleColorsRgb), [model?.triangleColorsRgb]);
  const regions = model?.segmentedRegions ?? [];
  const plateSummary = useMemo(() => buildPlateSummaryFromRegions(regions), [regions]);

  const [step, setStep] = useState<WizardStep>(regions.length > 0 ? 2 : 1);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showPhotoInColored, setShowPhotoInColored] = useState(false);
  const [showPhotoAdjust, setShowPhotoAdjust] = useState(false);
  const [showFineTune, setShowFineTune] = useState(false);

  const [method, setMethod] = useState<SegmentationMethod>(
    colorInfo.hasMultipleColors ? 'glb_texture_colors' : 'smart_parts'
  );
  const [targetParts, setTargetParts] = useState<number>(
    regions.length > 0 ? regions.length : colorInfo.estimatedColors
  );
  const [maxColorsPerPlate, setMaxColorsPerPlate] = useState<number>(4);
  const [angleThreshold, setAngleThreshold] = useState<number>(32);
  const [running, setRunning] = useState(false);

  // Reference image -> Multi-View Vertex Colors state
  const [refImageUrl, setRefImageUrl] = useState<string>('');
  const [refImageData, setRefImageData] = useState<ImageData | null>(null);
  const [extraViews, setExtraViews] = useState<{
    back?: ImageData | null;
    left?: ImageData | null;
    right?: ImageData | null;
  }>({});
  const [refYawDeg, setRefYawDeg] = useState<number>(0);
  const [refFlipX, setRefFlipX] = useState<boolean>(false);
  const [refBgTol, setRefBgTol] = useState<number>(28);

  // Locked Target Filament Palette (CIE-Lab anti-muddy colors)
  const [lockPalette, setLockPalette] = useState<boolean>(false);
  const [paletteColors, setPaletteColors] = useState<Array<{ hex: string; active: boolean }>>([]);
  const [newPaletteHex, setNewPaletteHex] = useState<string>('#ef4444');

  // Quality & micro-island stats from last run
  const [lastConfidencePct, setLastConfidencePct] = useState<number | null>(null);
  const [lastRemovedIslands, setLastRemovedIslands] = useState<number>(0);

  // RTX 3060 / Cloud GPU Worker health
  const [gpuHealth, setGpuHealth] = useState<AiSegmenterHealth | null>(null);
  const [checkingGpu, setCheckingGpu] = useState(false);

  // Auto-solidification & assembly connectors (Step 3)
  const [autoSolidify, setAutoSolidify] = useState<boolean>(DEFAULT_SOLIDIFY_OPTIONS.enabled);
  const [solidifyMode, setSolidifyMode] = useState<SolidifyMode>(DEFAULT_SOLIDIFY_OPTIONS.mode);
  const [wallThicknessMm, setWallThicknessMm] = useState<number>(DEFAULT_SOLIDIFY_OPTIONS.wallThicknessMm);
  const [enableConnectors, setEnableConnectors] = useState<boolean>(DEFAULT_CONNECTOR_OPTIONS.enabled);
  const [connectorKind, setConnectorKind] = useState<ConnectorKind>(DEFAULT_CONNECTOR_OPTIONS.kind);
  const [connectorShape, setConnectorShape] = useState<ConnectorShape>(DEFAULT_CONNECTOR_OPTIONS.shape);
  const [connectorDiameterMm, setConnectorDiameterMm] = useState<number>(DEFAULT_CONNECTOR_OPTIONS.diameterMm);
  const [connectorDepthMm, setConnectorDepthMm] = useState<number>(DEFAULT_CONNECTOR_OPTIONS.depthMm);
  const [connectorToleranceMm, setConnectorToleranceMm] = useState<number>(DEFAULT_CONNECTOR_OPTIONS.toleranceMm);
  const [connectorCountPerCut, setConnectorCountPerCut] = useState<number>(DEFAULT_CONNECTOR_OPTIONS.countPerCut);

  const revokeRefImageUrl = () => {
    if (refImageUrlRef.current) {
      URL.revokeObjectURL(refImageUrlRef.current);
      refImageUrlRef.current = '';
    }
  };

  // Cleanup object URL on unmount
  useEffect(() => {
    return () => {
      revokeRefImageUrl();
    };
  }, []);

  // Reset wizard state whenever the selected model changes
  useEffect(() => {
    revokeRefImageUrl();
    setRefImageUrl('');
    setRefImageData(null);
    setExtraViews({});
    setShowPhotoInColored(false);
    setShowPhotoAdjust(false);
    setShowFineTune(false);
    setLastConfidencePct(null);
    setLastRemovedIslands(0);

    const info = analyzeModelColors(model?.triangleColorsRgb);
    setMethod(info.hasMultipleColors ? 'glb_texture_colors' : 'smart_parts');
    setTargetParts(
      model?.segmentedRegions && model.segmentedRegions.length > 0
        ? model.segmentedRegions.length
        : info.estimatedColors
    );
    setPaletteColors(info.palettePreview.map((hex) => ({ hex, active: true })));
    setLockPalette(false);
    setStep(model?.segmentedRegions && model.segmentedRegions.length > 0 ? 2 : 1);
  }, [model?.id]);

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
        const headers: Record<string, string> = {};
        if (aiSettings.apiKey?.trim()) headers.Authorization = `Bearer ${aiSettings.apiKey.trim()}`;
        const res = await fetch(`${base}/health`, { headers });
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
    if (open && showAdvanced && method === 'neural_gpu') {
      void checkGpuHealth();
    }
  }, [open, showAdvanced, method]);

  if (!open) return null;

  const hasResults = regions.length > 0;
  const maxPartsForMethod = method === 'glb_texture_colors' ? 12 : 16;

  const adjustTargetParts = (delta: number, maxLimit: number) => {
    setTargetParts((prev) => Math.max(2, Math.min(maxLimit, prev + delta)));
  };

  const decodeImageFileToData = (file: File, onDone: (data: ImageData, url: string) => void) => {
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
        onDone(ctx.getImageData(0, 0, w, h), url);
      } else {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      onToast('Não foi possível abrir esta imagem.', 'err');
    };
    img.src = url;
  };

  const handleReferenceImageFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    decodeImageFileToData(file, (imgData, url) => {
      revokeRefImageUrl();
      refImageUrlRef.current = url;
      setRefImageData(imgData);
      setRefImageUrl(url);
      const extracted = extractPhotoPalette(imgData, 8, refBgTol);
      if (extracted.length >= 2) {
        setPaletteColors(extracted.map((hex) => ({ hex, active: true })));
        setTargetParts(extracted.length);
      }
      onToast('Foto carregada! Revise a paleta sugerida ou clique em "Aplicar foto e analisar".');
    });
    e.target.value = '';
  };

  const handleExtraViewFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const viewKey = extraViewTargetRef.current;
    decodeImageFileToData(file, (imgData, url) => {
      URL.revokeObjectURL(url);
      setExtraViews((prev) => ({ ...prev, [viewKey]: imgData }));
      const label = viewKey === 'back' ? 'Costas' : viewKey === 'left' ? 'Esquerda' : 'Direita';
      onToast(`Vista ${label} adicionada! Clique em "Aplicar foto e analisar".`);
    });
    e.target.value = '';
  };

  const getActiveLockedPalette = (): string[] | undefined => {
    if (!lockPalette) return undefined;
    const active = paletteColors.filter((c) => c.active).map((c) => c.hex);
    return active.length >= 2 ? active : undefined;
  };

  const handleApplyPhotoAndSegment = () => {
    if (!model || !refImageData) return;
    setRunning(true);
    try {
      const rgb = projectReferenceImageColors(model, refImageData, {
        yawDeg: refYawDeg,
        mirrorFlipX: refFlipX,
        bgTolerance: refBgTol,
        multiViews: extraViews,
        snapToCreases: true,
      });
      const projectedInfo = analyzeModelColors(rgb);
      const locked = getActiveLockedPalette();
      const result = autoSegmentMesh(
        { ...model, triangleColorsRgb: rgb },
        {
          method: 'glb_texture_colors',
          angleThresholdDeg: angleThreshold,
          targetParts: locked ? locked.length : projectedInfo.estimatedColors,
          maxColorsPerPlate,
          minimizeSwaps: true,
          lockedPaletteHex: locked,
          cleanMicroIslands: true,
        }
      );

      onUpdateModel(model.id, {
        triangleColorsRgb: rgb,
        segmentedRegions: result.regions,
        faceSlotMap: result.faceSlotMap,
      });
      if (!locked && projectedInfo.palettePreview.length >= 2) {
        setPaletteColors(projectedInfo.palettePreview.map((hex) => ({ hex, active: true })));
      }
      setLastConfidencePct(result.estimatedConfidencePct ?? null);
      setLastRemovedIslands(result.removedMicroIslands ?? 0);
      setTargetParts(locked ? locked.length : projectedInfo.estimatedColors);
      setMethod('glb_texture_colors');
      onColorViewModeChange('real_colors');
      setStep(2);
      onToast(
        `Foto aplicada: ${result.regions.length} cores detectadas → ${result.plateSummary.length} ${
          result.plateSummary.length === 1 ? 'mesa' : 'mesas'
        } AD5X!`
      );
    } finally {
      setRunning(false);
    }
  };

  const handleCleanMicroIslands = () => {
    if (!model) return;
    const cleaned = cleanupModelMicroIslands(model, 0.6);
    onUpdateModel(model.id, {
      faceSlotMap: cleaned.faceSlotMap,
      segmentedRegions: cleaned.segmentedRegions,
    });
    setLastRemovedIslands((prev) => prev + cleaned.removedCount);
    onToast(
      cleaned.removedCount > 0
        ? `${cleaned.removedCount} micro-ilha(s) < 0.6 mm² mesclada(s) na cor vizinha!`
        : 'Nenhuma micro-ilha encontrada — peça já está limpa!'
    );
  };

  const handleRunSegmentation = async (requestedMethod: SegmentationMethod) => {
    if (!model) {
      onToast('Selecione um modelo 3D na mesa primeiro.', 'err');
      return;
    }
    const locked = getActiveLockedPalette();
    setRunning(true);
    try {
      if (requestedMethod === 'neural_gpu') {
        const hasRgb = Boolean(model.triangleColorsRgb && model.triangleColorsRgb.length >= model.triangleCount * 3);
        const payloadBytes = hasRgb ? exportModelToColoredPLY(model) : exportModelsToBinarySTL([model]);
        const payloadName = hasRgb ? `${model.name}.ply` : `${model.name}.stl`;

        let res: {
          ok: boolean;
          backendUsed?: string;
          elapsedMs?: number;
          removedMicroIslands?: number;
          estimatedConfidencePct?: number;
          regions?: SegmentedRegion[];
          faceSlotMap?: Record<number, 0 | 1 | 2 | 3>;
          error?: string;
        };

        if (window.electronAPI?.runAiMeshSegmentation) {
          res = await window.electronAPI.runAiMeshSegmentation({
            endpointUrl: aiSettings.endpointUrl,
            apiKey: aiSettings.apiKey,
            modelBytes: payloadBytes,
            fileName: payloadName,
            numParts: locked ? locked.length : targetParts,
            numIfsColors: maxColorsPerPlate,
            backend: aiSettings.backend,
            paletteHex: locked,
          });
        } else {
          try {
            const base = (aiSettings.endpointUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
            const form = new FormData();
            const copy = new Uint8Array(payloadBytes.byteLength);
            copy.set(payloadBytes);
            form.append('file', new Blob([copy.buffer], { type: 'application/octet-stream' }), payloadName);
            form.append('num_parts', String(locked ? locked.length : targetParts));
            form.append('num_ifs_colors', String(maxColorsPerPlate));
            form.append('backend', aiSettings.backend || 'auto');
            if (locked && locked.length >= 2) form.append('palette_hex', locked.join(','));
            const headers: Record<string, string> = {};
            if (aiSettings.apiKey?.trim()) headers.Authorization = `Bearer ${aiSettings.apiKey.trim()}`;
            const resp = await fetch(`${base}/segment`, { method: 'POST', headers, body: form });
            if (!resp.ok) {
              res = { ok: false, error: `HTTP ${resp.status}` };
            } else {
              res = (await resp.json()) as typeof res;
            }
          } catch (err) {
            res = { ok: false, error: err instanceof Error ? err.message : 'Worker offline' };
          }
        }

        if (res.ok && res.regions && res.regions.length > 0) {
          const validRegions = res.regions
            .map((r) => ({
              ...r,
              assignedSlot: Math.max(0, Math.min(3, r.assignedSlot ?? 0)) as 0 | 1 | 2 | 3,
              triangleIndices: Array.isArray(r.triangleIndices)
                ? r.triangleIndices.filter((ti) => Number.isInteger(ti) && ti >= 0 && ti < model.triangleCount)
                : [],
            }))
            .filter((r) => r.triangleIndices.length > 0);

          if (validRegions.length > 0) {
            onUpdateModel(model.id, {
              segmentedRegions: validRegions,
              faceSlotMap: applyRegionsToFaceSlotMap(validRegions),
            });
            setLastConfidencePct(res.estimatedConfidencePct ?? null);
            setLastRemovedIslands(res.removedMicroIslands ?? 0);
            onColorViewModeChange('real_colors');
            setStep(2);
            onToast(
              `IA GPU (${res.backendUsed ?? 'CUDA'}) detectou ${validRegions.length} partes em ${res.elapsedMs ?? 0}ms!`
            );
            return;
          }
          onToast('Worker GPU retornou índices incompatíveis. Usando motor embutido...', 'err');
        } else {
          onToast(
            `Worker GPU offline (${res.error ?? 'inicie install_rtx3060.bat'}). Usando motor embutido...`,
            'err'
          );
        }
      }

      const effectiveMethod =
        requestedMethod === 'neural_gpu'
          ? colorInfo.hasMultipleColors
            ? 'glb_texture_colors'
            : 'smart_parts'
          : requestedMethod === 'glb_texture_colors' && !colorInfo.hasMultipleColors
            ? 'smart_parts'
            : requestedMethod;

      const result = autoSegmentMesh(model, {
        method: effectiveMethod,
        angleThresholdDeg: angleThreshold,
        targetParts: effectiveMethod === 'glb_texture_colors' ? Math.min(12, targetParts) : targetParts,
        maxColorsPerPlate,
        minimizeSwaps: true,
        lockedPaletteHex: effectiveMethod === 'glb_texture_colors' ? locked : undefined,
        cleanMicroIslands: true,
      });

      onUpdateModel(model.id, {
        segmentedRegions: result.regions,
        faceSlotMap: result.faceSlotMap,
      });
      setLastConfidencePct(result.estimatedConfidencePct ?? null);
      setLastRemovedIslands(result.removedMicroIslands ?? 0);
      onColorViewModeChange('real_colors');
      setStep(2);
      onToast(
        `${result.regions.length} partes detectadas → ${result.plateSummary.length} ${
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
    onToast(`Reorganizado em ${planned.plates.length} mesas (≤ ${maxColorsPerPlate} cores/mesa).`);
  };

  const handleExtract = (
    mode: 'by_plate_group' | 'by_region',
    options?: ExtractMultipartOptions
  ) => {
    if (!model || !model.segmentedRegions || model.segmentedRegions.length === 0) {
      onToast('Analise o modelo primeiro antes de gerar as peças.', 'err');
      return;
    }
    const extractOpts: ExtractRegionsOptions = {
      solidify: {
        enabled: autoSolidify,
        mode: solidifyMode,
        wallThicknessMm,
        groundDisconnectedComponents: mode === 'by_region',
      },
      connectors: {
        enabled: enableConnectors,
        kind: connectorKind,
        shape: connectorShape,
        diameterMm: connectorDiameterMm,
        depthMm: connectorDepthMm,
        toleranceMm: connectorToleranceMm,
        countPerCut: connectorCountPerCut,
      },
    };
    const parts = extractRegionsToMultipartModels(model, model.segmentedRegions, mode, extractOpts);
    if (parts.length === 0) {
      onToast('Não foi possível gerar peças válidas.', 'err');
      return;
    }

    let nextOptions = options;
    if (options?.syncColorsHex || options?.isolateFirstPlate) {
      const plate1Part = parts.find((p) => (p.plateGroup ?? 1) === 1) ?? parts[0];
      const extractedSlotColors: Array<string | null> = [null, null, null, null];
      for (const reg of plate1Part.segmentedRegions ?? []) {
        const sIdx = Math.max(0, Math.min(3, reg.assignedSlot ?? 0));
        if (!extractedSlotColors[sIdx]) extractedSlotColors[sIdx] = reg.colorHex;
      }
      if (extractedSlotColors.some(Boolean)) {
        nextOptions = { ...options, syncColorsHex: extractedSlotColors };
      }
    }

    onExtractMultipart(
      model.id,
      parts,
      mode === 'by_plate_group' ? 'Multi-Partes por Mesa IFS' : 'Peças Monocor (0 Purga)',
      nextOptions
    );
    onClose();
  };

  const handleKeepWhole4Colors = () => {
    if (!model) return;
    const effectiveMethod = colorInfo.hasMultipleColors ? 'glb_texture_colors' : 'smart_parts';
    const res = autoSegmentMesh(model, {
      method: effectiveMethod,
      angleThresholdDeg: angleThreshold,
      targetParts: 4,
      maxColorsPerPlate: 4,
      minimizeSwaps: true,
      cleanMicroIslands: true,
    });
    onUpdateModel(model.id, {
      segmentedRegions: res.regions,
      faceSlotMap: res.faceSlotMap,
    });
    setLastConfidencePct(res.estimatedConfidencePct ?? null);
    setLastRemovedIslands(res.removedMicroIslands ?? 0);
    onSyncAndSliceCurrent(res.plateSummary[0]?.slotColors ?? []);
    onClose();
  };

  const renderLockedPalette = () =>
    paletteColors.length > 0 ? (
      <div className="p-2 rounded bg-[#14161a] border border-[#2a2f3a] space-y-1.5 text-[10px]">
        <label className="flex items-center gap-1.5 text-[#cbd5e1] cursor-pointer">
          <input
            type="checkbox"
            checked={lockPalette}
            onChange={(e) => setLockPalette(e.target.checked)}
            className="accent-[#00b36b]"
          />
          <span>Travar paleta alvo (evita cores intermediárias)</span>
        </label>
        <div className="flex flex-wrap items-center gap-1">
          {paletteColors.map((pc, idx) => (
            <button
              key={`${pc.hex}_${idx}`}
              type="button"
              onClick={() =>
                setPaletteColors((prev) =>
                  prev.map((item, i) => (i === idx ? { ...item, active: !item.active } : item))
                )
              }
              title={`${pc.hex} (${pc.active ? 'ativa — clique para desativar' : 'inativa'})`}
              className={`w-5 h-5 rounded border cursor-pointer transition-opacity ${
                pc.active ? 'border-white/60 opacity-100' : 'border-white/15 opacity-25'
              }`}
              style={{ backgroundColor: pc.hex }}
            />
          ))}
          <input
            type="color"
            value={newPaletteHex}
            onChange={(e) => setNewPaletteHex(e.target.value)}
            className="w-5 h-5 rounded border-0 bg-transparent cursor-pointer"
            title="Escolher nova cor de filamento"
          />
          <button
            type="button"
            onClick={() =>
              setPaletteColors((prev) =>
                prev.length >= 12 ? prev : [...prev, { hex: newPaletteHex, active: true }]
              )
            }
            className="px-1.5 py-0.5 rounded bg-[#252b38] hover:bg-[#313a4b] text-[#34d399] font-semibold cursor-pointer"
          >
            + Cor
          </button>
        </div>
      </div>
    ) : null;

  const renderPhotoUploader = (accentBorder = false) => (
    <div
      className={`p-3 rounded-lg bg-[#1c2029] border space-y-2.5 ${
        accentBorder ? 'border-[#f59e0b]/45' : 'border-[#313847]'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-white text-[12px] flex items-center gap-1.5">
          <ImageIcon className="w-4 h-4 text-[#f59e0b] shrink-0" />
          <span>Pintar com Foto de Referência</span>
        </span>
        {accentBorder && (
          <span className="px-1.5 py-0.5 rounded bg-[#f59e0b]/15 text-[#fbbf24] text-[9px] font-semibold shrink-0">
            Recomendado
          </span>
        )}
      </div>
      <p className="text-[11px] text-[#9aa3b2] leading-snug">
        Envie uma foto ou arte frontal do personagem para colorir o modelo 3D e já separar as partes.
      </p>

      <div className="flex items-center gap-2">
        <button
          onClick={() => imgInputRef.current?.click()}
          className="px-3 py-2 rounded-lg bg-[#262b36] hover:bg-[#323948] border border-[#3c4455] text-white text-[11px] font-semibold cursor-pointer flex items-center gap-1.5"
        >
          <ImageIcon className="w-3.5 h-3.5 text-[#fbbf24]" />
          <span>{refImageUrl ? 'Trocar foto' : 'Anexar foto do personagem'}</span>
        </button>
        {refImageUrl && (
          <img
            src={refImageUrl}
            alt="Foto de referência"
            className="w-11 h-11 rounded-md object-cover border border-[#4b5563]"
          />
        )}
      </div>

      {refImageData && (
        <div className="space-y-2 pt-0.5">
          <div className="space-y-1">
            <span className="text-[10px] text-[#9aa3b2] block">
              Vistas extras (opcional — +precisão costas/laterais):
            </span>
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { key: 'back' as const, label: 'Costas' },
                  { key: 'left' as const, label: 'Esq.' },
                  { key: 'right' as const, label: 'Dir.' },
                ] as const
              ).map((v) => {
                const attached = Boolean(extraViews[v.key]);
                return (
                  <button
                    key={v.key}
                    type="button"
                    onClick={() => {
                      extraViewTargetRef.current = v.key;
                      extraImgInputRef.current?.click();
                    }}
                    className={`py-1 px-1.5 rounded text-[10px] font-medium border cursor-pointer truncate ${
                      attached
                        ? 'bg-[#00b36b]/15 border-[#00b36b]/45 text-[#34d399]'
                        : 'bg-[#14161a] border-[#2e3442] text-[#cbd5e1] hover:bg-[#252b38]'
                    }`}
                  >
                    {attached ? `✓ ${v.label}` : `+ ${v.label}`}
                  </button>
                );
              })}
            </div>
          </div>

          {renderLockedPalette()}

          <button
            onClick={handleApplyPhotoAndSegment}
            disabled={running}
            className="w-full py-2.5 rounded-lg bg-[#f59e0b] hover:bg-[#fbbf24] disabled:opacity-50 text-[#111317] font-bold text-[12px] flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-4 h-4" />
            <span>{running ? 'Aplicando foto...' : 'Aplicar foto e analisar'}</span>
          </button>

          <button
            onClick={() => setShowPhotoAdjust((v) => !v)}
            className="w-full flex items-center justify-between px-2 py-1 rounded text-[10px] text-[#cbd5e1] hover:bg-[#252b38] cursor-pointer"
          >
            <span>Ajustar ângulo / recorte</span>
            {showPhotoAdjust ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          {showPhotoAdjust && (
            <div className="p-2.5 rounded bg-[#14161a] border border-[#2a2f3a] space-y-2 text-[10px]">
              <div className="grid grid-cols-2 gap-2">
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
              </div>
              <label className="flex items-center gap-1.5 text-[#cbd5e1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={refFlipX}
                  onChange={(e) => setRefFlipX(e.target.checked)}
                  className="accent-[#f59e0b]"
                />
                <span>Espelhar horizontalmente (X)</span>
              </label>
              <button
                onClick={handleApplyPhotoAndSegment}
                disabled={running}
                className="w-full py-1.5 rounded bg-[#252b38] hover:bg-[#313a4b] text-[#fbbf24] font-semibold cursor-pointer"
              >
                Reaplicar foto
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <aside className="w-[348px] shrink-0 h-full bg-[#181b21] border-l border-[#2b303a] flex flex-col overflow-hidden z-20 text-[11px]">
      <input
        ref={imgInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={handleReferenceImageFile}
        className="hidden"
      />
      <input
        ref={extraImgInputRef}
        type="file"
        accept="image/*"
        data-photo-input="extra"
        onChange={handleExtraViewFile}
        className="hidden"
      />

      {/* Header */}
      <div className="px-3.5 py-2.5 bg-[#1f232c] border-b border-[#2f3542] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-[#00c978] shrink-0" />
          <div className="min-w-0">
            <div className="font-bold text-white text-[13px] leading-tight">Assistente Multicor</div>
            <div className="text-[10px] text-[#8c95a6] truncate">
              {model ? model.name : 'Importe um modelo 3D'}
            </div>
          </div>
        </div>
        <button
          onClick={onClose}
          title="Fechar assistente"
          className="p-1 rounded hover:bg-[#2c3240] text-[#9aa3b2] hover:text-white cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* 3-Step Progress Bar */}
      <div className="px-3 py-2 bg-[#16191f] border-b border-[#2a2f3a] grid grid-cols-3 gap-1">
        {(
          [
            { id: 1 as const, label: '1. Analisar', disabled: false },
            { id: 2 as const, label: '2. Revisar', disabled: !hasResults },
            { id: 3 as const, label: '3. Gerar e Fatiar', disabled: !hasResults },
          ] as const
        ).map((item) => {
          const active = step === item.id;
          const completed = hasResults && step > item.id;
          return (
            <button
              key={item.id}
              disabled={item.disabled}
              onClick={() => setStep(item.id)}
              className={`py-1.5 px-1 rounded-md text-[10px] font-semibold transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed truncate ${
                active
                  ? 'bg-[#00b36b] text-[#0c1410] font-bold'
                  : completed
                    ? 'bg-[#00b36b]/15 text-[#34d399] border border-[#00b36b]/35 hover:bg-[#00b36b]/25'
                    : 'bg-[#20242d] text-[#9aa3b2] hover:bg-[#282e39]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {!model ? (
          <div className="p-4 text-center text-[#9aa3b2] bg-[#14161a] rounded-lg border border-[#2a2f3a] space-y-1.5">
            <div className="font-semibold text-white text-[12px]">Nenhum modelo selecionado</div>
            <p className="text-[11px] leading-snug">
              Importe um arquivo <code>.glb</code>, <code>.fbx</code>, <code>.obj</code>, <code>.stl</code> ou{' '}
              <code>.3mf</code> na mesa para começar.
            </p>
          </div>
        ) : step === 1 ? (
          <>
            {colorInfo.hasMultipleColors ? (
              <div className="p-3 rounded-lg bg-[#1c2029] border border-[#00b36b]/35 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white text-[12px]">Cores detectadas</span>
                  <span className="px-2 py-0.5 rounded-full bg-[#00b36b]/20 text-[#34d399] text-[10px] font-bold">
                    {colorInfo.estimatedColors} cores
                  </span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {colorInfo.palettePreview.map((hex, i) => (
                    <span
                      key={`${hex}_${i}`}
                      className="w-6 h-6 rounded-md border border-white/25 shadow-sm"
                      style={{ backgroundColor: hex }}
                      title={hex}
                    />
                  ))}
                </div>

                <p className="text-[11px] text-[#9aa3b2] leading-snug">
                  O assistente agrupa automaticamente as cores em mesas de até {maxColorsPerPlate} cores IFS da AD5X.
                </p>

                {renderLockedPalette()}

                <div className="flex items-center justify-between bg-[#14161a] border border-[#2a2f3a] rounded-lg px-3 py-2">
                  <span className="text-[11px] text-[#cbd5e1] font-medium">Cores / Partes</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => adjustTargetParts(-1, 12)}
                      disabled={targetParts <= 2}
                      className="w-7 h-7 rounded-md bg-[#252a36] hover:bg-[#323948] disabled:opacity-35 text-white flex items-center justify-center cursor-pointer"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="w-7 text-center font-mono-num font-bold text-[#34d399] text-[13px]">
                      {Math.min(12, targetParts)}
                    </span>
                    <button
                      onClick={() => adjustTargetParts(1, 12)}
                      disabled={targetParts >= 12}
                      className="w-7 h-7 rounded-md bg-[#252a36] hover:bg-[#323948] disabled:opacity-35 text-white flex items-center justify-center cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <button
                  onClick={() => void handleRunSegmentation('glb_texture_colors')}
                  disabled={running}
                  className="w-full py-2.5 rounded-lg bg-[#00b36b] hover:bg-[#00c978] disabled:opacity-50 text-[#0c1410] font-bold text-[12px] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>{running ? 'Analisando cores...' : 'Analisar e separar cores'}</span>
                </button>

                <button
                  onClick={() => setShowPhotoInColored((v) => !v)}
                  className="w-full text-center text-[10px] text-[#9aa3b2] hover:text-[#fbbf24] underline cursor-pointer"
                >
                  {showPhotoInColored
                    ? 'Esconder foto de referência'
                    : 'Usar foto de referência no lugar das cores'}
                </button>

                {showPhotoInColored && renderPhotoUploader(false)}
              </div>
            ) : (
              <>
                {renderPhotoUploader(true)}

                <div className="p-3 rounded-lg bg-[#1c2029] border border-[#313847] space-y-2.5">
                  <div className="font-semibold text-white text-[12px]">Separar por formato 3D</div>
                  <p className="text-[11px] text-[#9aa3b2] leading-snug">
                    Sem foto? Divide a peça automaticamente pelas arestas e curvas da malha.
                  </p>
                  <div className="flex items-center justify-between bg-[#14161a] border border-[#2a2f3a] rounded-lg px-3 py-2">
                    <span className="text-[11px] text-[#cbd5e1] font-medium">Quantidade de partes</span>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => adjustTargetParts(-1, 16)}
                        disabled={targetParts <= 2}
                        className="w-7 h-7 rounded-md bg-[#252a36] hover:bg-[#323948] disabled:opacity-35 text-white flex items-center justify-center cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-7 text-center font-mono-num font-bold text-[#34d399] text-[13px]">
                        {targetParts}
                      </span>
                      <button
                        onClick={() => adjustTargetParts(1, 16)}
                        disabled={targetParts >= 16}
                        className="w-7 h-7 rounded-md bg-[#252a36] hover:bg-[#323948] disabled:opacity-35 text-white flex items-center justify-center cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <button
                    onClick={() => void handleRunSegmentation('smart_parts')}
                    disabled={running}
                    className="w-full py-2.5 rounded-lg bg-[#00b36b] hover:bg-[#00c978] disabled:opacity-50 text-[#0c1410] font-bold text-[12px] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>{running ? 'Analisando formato...' : 'Analisar por formato 3D'}</span>
                  </button>
                </div>
              </>
            )}

            {/* Collapsible Advanced Options */}
            <div className="rounded-lg bg-[#14161a] border border-[#2a2f3a] overflow-hidden">
              <button
                onClick={() => setShowAdvanced((v) => !v)}
                className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold text-[#cbd5e1] hover:bg-[#1e222b] cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#8c95a6]" />
                  <span>Avançado (Motor / RTX 3060 GPU)</span>
                </span>
                {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              {showAdvanced && (
                <div className="p-3 border-t border-[#2a2f3a] space-y-2.5">
                  <label className="block space-y-1">
                    <span className="text-[10px] text-[#9aa3b2]">Motor de segmentação</span>
                    <select
                      value={method}
                      onChange={(e) => setMethod(e.target.value as SegmentationMethod)}
                      className="w-full bg-[#1b1f27] border border-[#353c4c] rounded px-2 py-1.5 text-[11px] text-white"
                    >
                      <option value="glb_texture_colors">Cores GLB / Vértices (até 12 cores)</option>
                      <option value="smart_parts">Partes Geométricas (Arestas/Curvatura)</option>
                      <option value="neural_gpu">IA GPU — RTX 3060 / Nuvem (Hunyuan P3-SAM)</option>
                      <option value="relief_emboss">Detector de Relevo / Logo</option>
                      <option value="height_zones">Zonas por Altura Z</option>
                    </select>
                  </label>

                  {method === 'neural_gpu' && (
                    <div className="p-2 rounded bg-[#1b1f27] border border-[#2a303d] space-y-2 text-[10px]">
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
                              : 'Offline — rode install_rtx3060.bat ou cole URL'}
                          </span>
                        </div>
                      )}
                      <input
                        type="text"
                        value={aiSettings.endpointUrl}
                        onChange={(e) => onUpdateAiSettings({ endpointUrl: e.target.value })}
                        placeholder="http://127.0.0.1:8765"
                        className="w-full bg-[#131519] border border-[#323846] rounded px-2 py-1 font-mono-num text-white"
                      />
                      <input
                        type="password"
                        value={aiSettings.apiKey}
                        onChange={(e) => onUpdateAiSettings({ apiKey: e.target.value })}
                        placeholder="API Key (opcional — Cloud GPU)"
                        aria-label="API Key do Worker GPU"
                        className="w-full bg-[#131519] border border-[#323846] rounded px-2 py-1 font-mono-num text-white"
                      />
                      <div className="grid grid-cols-2 gap-1.5">
                        <select
                          value={aiSettings.backend}
                          onChange={(e) =>
                            onUpdateAiSettings({ backend: e.target.value as AiSegmenterBackend })
                          }
                          className="bg-[#131519] border border-[#323846] rounded px-1.5 py-1 text-white"
                        >
                          <option value="auto">Auto (Melhor GPU)</option>
                          <option value="hunyuan_p3sam">Hunyuan3D-Part</option>
                          <option value="sam2_multiview">SAM2 Multi-Vista (RTX 3060)</option>
                          <option value="partfield">NVIDIA PartField</option>
                          <option value="spectral_cuda">Spectral CUDA</option>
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
                        <span>Partes/Cores:</span>
                        <strong className="text-[#34d399] font-mono-num">
                          {Math.min(maxPartsForMethod, targetParts)}
                        </strong>
                      </span>
                      <input
                        type="range"
                        min={2}
                        max={maxPartsForMethod}
                        step={1}
                        value={Math.min(maxPartsForMethod, targetParts)}
                        onChange={(e) => setTargetParts(Number(e.target.value))}
                        className="w-full accent-[#00b36b]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[#cbd5e1] flex justify-between">
                        <span>Máx./Mesa:</span>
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
                      <span className="text-[#9aa3b2]">Sensibilidade de aresta: {angleThreshold}°</span>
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
                    onClick={() => void handleRunSegmentation(method)}
                    disabled={running}
                    className="w-full py-2 rounded-lg bg-[#252b38] hover:bg-[#313a4b] border border-[#3a4356] text-white font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                  >
                    {running ? 'Rodando...' : 'Rodar com opções avançadas'}
                  </button>
                </div>
              )}
            </div>
          </>
        ) : step === 2 ? (
          <>
            {/* Big Summary Banner */}
            <div className="p-3 rounded-lg bg-[#14171d] border border-[#00b36b]/40 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[14px] font-bold text-white leading-tight">
                  {regions.length} partes → {plateSummary.length}{' '}
                  {plateSummary.length === 1 ? 'mesa' : 'mesas'} AD5X
                </div>
                <Layers className="w-4 h-4 text-[#34d399] shrink-0" />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  {lastConfidencePct !== null && (
                    <span
                      className={`px-1.5 py-0.5 rounded font-mono-num font-bold ${
                        lastConfidencePct >= 80
                          ? 'bg-[#00b36b]/20 text-[#34d399]'
                          : 'bg-[#f59e0b]/20 text-[#fbbf24]'
                      }`}
                    >
                      Precisão est. {lastConfidencePct}% • Meta ≥ 80%
                    </span>
                  )}
                  {lastRemovedIslands > 0 && (
                    <span className="text-[#9aa3b2] font-mono-num">
                      {lastRemovedIslands} micro-ilha(s) limpa(s)
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleCleanMicroIslands}
                  className="px-2 py-0.5 rounded bg-[#252b38] hover:bg-[#313a4b] border border-[#3a4356] text-[#cbd5e1] text-[10px] font-semibold cursor-pointer"
                >
                  Limpar Micro-Ilhas
                </button>
              </div>

              <div className="flex items-center gap-1 bg-[#1b1f28] p-0.5 rounded-md border border-[#2d3444]">
                <button
                  onClick={() => onColorViewModeChange('real_colors')}
                  className={`flex-1 py-1 rounded text-[10px] font-semibold cursor-pointer ${
                    colorViewMode === 'real_colors'
                      ? 'bg-[#00b36b]/20 text-[#34d399]'
                      : 'text-[#9aa3b2] hover:text-white'
                  }`}
                >
                  Cores reais
                </button>
                <button
                  onClick={() => onColorViewModeChange('ifs_slots')}
                  className={`flex-1 py-1 rounded text-[10px] font-semibold cursor-pointer ${
                    colorViewMode === 'ifs_slots'
                      ? 'bg-[#38bdf8]/20 text-[#7dd3fc]'
                      : 'text-[#9aa3b2] hover:text-white'
                  }`}
                >
                  Canais IFS (C1–C4)
                </button>
              </div>
            </div>

            {/* Plate Summary Cards */}
            <div className="space-y-2">
              {plateSummary.map((p) => (
                <div
                  key={p.plateGroup}
                  className="p-2.5 rounded-lg bg-[#1c2029] border border-[#2f3646] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-white text-[12px]">Mesa {p.plateGroup}</span>
                      <span className="text-[10px] text-[#8c95a6] font-mono-num">{p.totalAreaPercent}%</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {p.colorsHex.map((hex, i) => (
                        <span
                          key={`${p.plateGroup}_${hex}_${i}`}
                          className="w-5 h-5 rounded-md border border-white/25"
                          style={{ backgroundColor: hex }}
                          title={`Canal IFS ${i + 1}: ${hex}`}
                        />
                      ))}
                    </div>
                  </div>
                  <button
                    onClick={() => onSyncPlateColorsToIfs(p.slotColors)}
                    className="px-2.5 py-1.5 rounded-md bg-[#252b38] hover:bg-[#313a4b] border border-[#3a4356] text-[#7dd3fc] text-[10px] font-semibold shrink-0 cursor-pointer"
                  >
                    Aplicar no IFS
                  </button>
                </div>
              ))}
            </div>

            {/* Collapsible Manual Fine Tune */}
            <div className="rounded-lg bg-[#14161a] border border-[#2a2f3a] overflow-hidden">
              <button
                onClick={() => setShowFineTune((v) => !v)}
                className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold text-[#cbd5e1] hover:bg-[#1e222b] cursor-pointer"
              >
                <span>Ajustar partes manualmente ({regions.length})</span>
                {showFineTune ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              {showFineTune && (
                <div className="p-2.5 border-t border-[#2a2f3a] space-y-2">
                  <div className="flex justify-end">
                    <button
                      onClick={handleAutoPlanPlates}
                      className="px-2 py-1 rounded bg-[#252b38] hover:bg-[#313a4b] text-[#34d399] text-[10px] font-semibold cursor-pointer"
                    >
                      Reagrupar
                    </button>
                  </div>
                  <div className="space-y-1 max-h-52 overflow-y-auto pr-0.5">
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
                            title="Alterar cor da parte"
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
                            title="Mesa de impressão"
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
              )}
            </div>

            <p className="text-[10px] text-[#8c95a6] leading-snug px-0.5">
              Para retocar direto no 3D, clique no pincel (<strong className="text-[#cbd5e1]">Pintura IFS</strong>)
              na barra superior.
            </p>
          </>
        ) : (
          <>
            <div
              data-section="assembly-solidify"
              className="p-2.5 rounded-lg bg-[#14171d] border border-[#2f3646] space-y-2 text-[11px]"
            >
              <div className="flex items-center justify-between">
                <span className="font-bold text-white text-[11px]">Montagem &amp; Solidificação</span>
                <span className="text-[9px] text-[#8c95a6]">AD5X Estanque</span>
              </div>

              <label className="flex items-center gap-2 text-[#e5e7eb] cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSolidify}
                  onChange={(e) => setAutoSolidify(e.target.checked)}
                  className="accent-[#00b36b]"
                />
                <span>Auto-solidificar cascas abertas (Z = 0)</span>
              </label>

              {autoSolidify && (
                <div className="grid grid-cols-2 gap-1.5 pl-5">
                  <select
                    value={solidifyMode}
                    onChange={(e) => setSolidifyMode(e.target.value as SolidifyMode)}
                    className="bg-[#1b1f27] border border-[#2f3646] rounded px-1.5 py-1 text-[10px] text-[#e5e7eb]"
                  >
                    <option value="auto">Auto (Recomendado)</option>
                    <option value="cap_loops">Fechar Bordas</option>
                    <option value="thicken">Espessar Parede</option>
                  </select>
                  <label className="flex items-center gap-1 text-[10px] text-[#9aa3b2]">
                    <span>Esp.</span>
                    <input
                      type="number"
                      min={0.8}
                      max={8}
                      step={0.2}
                      value={wallThicknessMm}
                      onChange={(e) => setWallThicknessMm(Math.max(0.8, Number(e.target.value) || 2.4))}
                      className="w-full bg-[#1b1f27] border border-[#2f3646] rounded px-1.5 py-1 text-[10px] text-[#e5e7eb] font-mono-num"
                    />
                    <span>mm</span>
                  </label>
                </div>
              )}

              <div className="border-t border-[#262b36] pt-2">
                <label className="flex items-center gap-2 text-[#e5e7eb] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableConnectors}
                    onChange={(e) => setEnableConnectors(e.target.checked)}
                    className="accent-[#00b36b]"
                  />
                  <span>Conectores de montagem nos cortes</span>
                </label>
              </div>

              {enableConnectors && (
                <div className="space-y-1.5 pl-5">
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={connectorKind}
                      onChange={(e) => setConnectorKind(e.target.value as ConnectorKind)}
                      className="bg-[#1b1f27] border border-[#2f3646] rounded px-1.5 py-1 text-[10px] text-[#e5e7eb]"
                    >
                      <option value="dowel">Cavilha Solta (2 furos)</option>
                      <option value="plug">Pino Embutido + Furo</option>
                    </select>
                    <select
                      value={connectorShape}
                      onChange={(e) => setConnectorShape(e.target.value as ConnectorShape)}
                      className="bg-[#1b1f27] border border-[#2f3646] rounded px-1.5 py-1 text-[10px] text-[#e5e7eb]"
                    >
                      <option value="hex">Hexagonal (sem giro)</option>
                      <option value="cylinder">Cilíndrico</option>
                      <option value="square">Quadrado</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-4 gap-1 text-[10px] text-[#9aa3b2]">
                    <label className="space-y-0.5">
                      <span>Ø mm</span>
                      <input
                        type="number"
                        min={2}
                        max={12}
                        step={0.5}
                        value={connectorDiameterMm}
                        onChange={(e) => setConnectorDiameterMm(Math.max(2, Number(e.target.value) || 4.5))}
                        className="w-full bg-[#1b1f27] border border-[#2f3646] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span>Prof.</span>
                      <input
                        type="number"
                        min={1.5}
                        max={15}
                        step={0.5}
                        value={connectorDepthMm}
                        onChange={(e) => setConnectorDepthMm(Math.max(1.5, Number(e.target.value) || 4))}
                        className="w-full bg-[#1b1f27] border border-[#2f3646] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span>Folga</span>
                      <input
                        type="number"
                        min={0}
                        max={0.8}
                        step={0.05}
                        value={connectorToleranceMm}
                        onChange={(e) => setConnectorToleranceMm(Math.max(0, Number(e.target.value) || 0))}
                        className="w-full bg-[#1b1f27] border border-[#2f3646] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span>Pinos</span>
                      <input
                        type="number"
                        min={1}
                        max={8}
                        step={1}
                        value={connectorCountPerCut}
                        onChange={(e) => setConnectorCountPerCut(Math.max(1, Math.min(8, Math.round(Number(e.target.value) || 2))))}
                        className="w-full bg-[#1b1f27] border border-[#2f3646] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>

            {plateSummary.length <= 1 ? (
              <div className="space-y-3">
                <div className="p-3 rounded-lg bg-[#00b36b]/12 border border-[#00b36b]/40 space-y-2.5">
                  <div className="font-bold text-white text-[13px]">
                    Cabe tudo em 1 mesa AD5X ({plateSummary[0]?.colorsHex.length ?? regions.length} cores IFS).
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(plateSummary[0]?.colorsHex ?? []).map((hex, i) => (
                      <span
                        key={`${hex}_${i}`}
                        className="w-6 h-6 rounded-md border border-white/25"
                        style={{ backgroundColor: hex }}
                        title={`Canal IFS ${i + 1}: ${hex}`}
                      />
                    ))}
                  </div>
                  <button
                    onClick={() => {
                      onSyncAndSliceCurrent(plateSummary[0]?.slotColors ?? []);
                      onClose();
                    }}
                    className="w-full py-2.5 rounded-lg bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-bold text-[12px] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>Aplicar cores no IFS e Fatiar</span>
                  </button>
                </div>

                <button
                  onClick={() =>
                    handleExtract('by_region', { sliceAfter: false, isolateFirstPlate: false })
                  }
                  className="w-full py-2 px-3 rounded-lg bg-[#20242d] hover:bg-[#2b313e] border border-[#323846] text-[#e5e7eb] font-semibold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Palette className="w-3.5 h-3.5 text-[#34d399]" />
                  <span>Separar cada cor em peça monocor (0 purga)</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="p-3 rounded-lg bg-[#14171d] border border-[#2f3646] text-[12px] text-[#cbd5e1] leading-snug">
                  <strong className="text-white">{regions.length} cores</strong> divididas em{' '}
                  <strong className="text-[#34d399]">{plateSummary.length} mesas</strong> (até{' '}
                  {maxColorsPerPlate} cores por mesa).
                </div>

                <div className="p-3 rounded-lg bg-[#00b36b]/10 border border-[#00b36b]/40 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-white">Fatiar agora</span>
                    <span className="px-1.5 py-0.5 rounded bg-[#00b36b]/20 text-[#34d399] text-[9px] font-bold">
                      Recomendado
                    </span>
                  </div>
                  <p className="text-[10px] text-[#a7f3d0]/85 leading-snug">
                    Cortes sólidos com tampa plana fechada (pescoço/cintura — até 4 cores IFS por peça, prontas para imprimir e colar).
                  </p>
                  <button
                    onClick={() =>
                      handleExtract('by_plate_group', {
                        syncColorsHex: plateSummary[0]?.slotColors,
                        sliceAfter: true,
                        isolateFirstPlate: true,
                      })
                    }
                    className="w-full py-2.5 rounded-lg bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-bold text-[12px] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Scissors className="w-4 h-4" />
                    <span>Gerar {plateSummary.length} peças e Fatiar Mesa 1</span>
                  </button>
                  <button
                    onClick={() =>
                      handleExtract('by_plate_group', {
                        sliceAfter: false,
                        isolateFirstPlate: false,
                      })
                    }
                    className="w-full py-2 px-3 rounded-lg bg-[#20242d] hover:bg-[#2b313e] border border-[#353c4c] text-[#e5e7eb] font-semibold text-[11px] cursor-pointer"
                  >
                    Só gerar as {plateSummary.length} peças na mesa (sem fatiar)
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleKeepWhole4Colors}
                  className="w-full py-2 px-3 rounded-lg bg-[#1d2838] hover:bg-[#263449] border border-[#38bdf8]/40 text-[#7dd3fc] font-semibold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#38bdf8]" />
                  <span>Manter peça inteira em 4 cores (sem cortar)</span>
                </button>

                <button
                  onClick={() =>
                    handleExtract('by_region', { sliceAfter: false, isolateFirstPlate: false })
                  }
                  className="w-full py-2 px-3 rounded-lg bg-[#20242d] hover:bg-[#2b313e] border border-[#323846] text-[#e5e7eb] font-semibold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Palette className="w-3.5 h-3.5 text-[#34d399]" />
                  <span>Separar em {regions.length} peças monocor (0 purga)</span>
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Pinned Bottom Navigation */}
      {model && step === 2 && (
        <div className="px-3 py-2.5 bg-[#16191f] border-t border-[#2a2f3a] flex items-center gap-2">
          <button
            onClick={() => setStep(1)}
            className="px-3 py-2 rounded-lg bg-[#232732] hover:bg-[#2f3544] text-[#cbd5e1] font-semibold text-[11px] flex items-center gap-1 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Voltar</span>
          </button>
          <button
            onClick={() => setStep(3)}
            className="flex-1 py-2 rounded-lg bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-bold text-[12px] flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span>Próximo: Gerar e Fatiar</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {model && step === 3 && (
        <div className="px-3 py-2.5 bg-[#16191f] border-t border-[#2a2f3a]">
          <button
            onClick={() => setStep(2)}
            className="px-3 py-2 rounded-lg bg-[#232732] hover:bg-[#2f3544] text-[#cbd5e1] font-semibold text-[11px] flex items-center gap-1 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Revisar</span>
          </button>
        </div>
      )}
    </aside>
  );
}

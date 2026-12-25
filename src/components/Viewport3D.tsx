import {
  ArrowDownToLine,
  Box,
  Compass,
  Copy,
  Crosshair,
  FolderOpen,
  Layers,
  Maximize2,
  Move,
  Paintbrush,
  Pause,
  Play,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { AD5X_SPECS } from '../data/ad5xPresets';
import type {
  AppTab,
  FlushSettings,
  IfsSlot,
  LineType,
  PreviewColorMode,
  SceneModel,
  SliceResult,
} from '../types/slicer';

interface Viewport3DProps {
  mode: AppTab;
  models: SceneModel[];
  selectedModelId: string | null;
  onSelectModel: (id: string | null) => void;
  onUpdateModel: (id: string, patch: Partial<SceneModel>) => void;
  onDuplicateModel: (id: string) => void;
  onDeleteModel: (id: string) => void;
  onImportModel: () => void;
  onAddSampleModel: (preset: 'ad5x_badge_4color' | 'calibration_cube' | 'benchy_block' | 'ifs_keychain') => void;
  slots: IfsSlot[];
  flush: FlushSettings;
  sliceResult: SliceResult | null;
  previewLayer: number;
  onPreviewLayerChange: (layer: number) => void;
  previewColorMode: PreviewColorMode;
  onPreviewColorModeChange: (mode: PreviewColorMode) => void;
}

const LINE_TYPE_COLORS: Record<LineType, number> = {
  outer_wall: 0xf97316,
  inner_wall: 0xeab308,
  infill: 0xef4444,
  top_bottom: 0x38bdf8,
  support: 0x10b981,
  prime_tower: 0x00c978,
  brim: 0x22c55e,
  travel: 0x64748b,
};

function createAD5XBedTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Textured PEI dark graphite base
  ctx.fillStyle = '#1f232a';
  ctx.fillRect(0, 0, size, size);

  // Subtle PEI grain
  ctx.fillStyle = 'rgba(255,255,255,0.025)';
  for (let i = 0; i < 6500; i++) {
    const x = (i * 73) % size;
    const y = (i * 197 + Math.floor(i / 14) * 31) % size;
    ctx.fillRect(x, y, 2, 2);
  }

  // 10mm minor grid (22 cells across 220mm)
  const cell = size / 22;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 22; i++) {
    const p = i * cell;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Major 50mm grid & center crosshair
  ctx.strokeStyle = 'rgba(0, 179, 107, 0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(size / 2, 0);
  ctx.lineTo(size / 2, size);
  ctx.moveTo(0, size / 2);
  ctx.lineTo(size, size / 2);
  ctx.stroke();

  // Outer perimeter border
  ctx.strokeStyle = 'rgba(0, 179, 107, 0.65)';
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, size - 8, size - 8);

  // Rear purge chute marker (top of texture = Y=220 rear)
  ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
  ctx.fillRect(28, 14, 210, 32);
  ctx.fillStyle = '#f59e0b';
  ctx.font = 'bold 17px monospace';
  ctx.fillText('CORTADOR / CALHA IFS', 42, 36);

  // Front Flashforge AD5X silkscreen branding
  ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
  ctx.font = 'bold 26px Inter, sans-serif';
  ctx.fillText('FLASHFORGE AD5X', 34, size - 34);
  ctx.fillStyle = 'rgba(0, 201, 120, 0.85)';
  ctx.font = '600 18px monospace';
  ctx.fillText('220 × 220 × 220 mm  •  PEI TEXTURIZADA  •  IFS 4-CORES', 320, size - 36);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 8;
  return tex;
}

/** Colors each triangle vertex according to model's height colorBands or base slotIndex. */
function buildColoredMeshGeometry(model: SceneModel, slots: IfsSlot[]): THREE.BufferGeometry {
  const geo = model.geometry.clone();
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    let slotIdx = model.slotIndex;
    if (model.colorBands.length > 0) {
      for (const band of model.colorBands) {
        if (z >= band.minZ - 0.01 && z <= band.maxZ + 0.01) {
          slotIdx = band.slotIndex;
          break;
        }
      }
    }
    c.set(slots[slotIdx]?.colorHex ?? '#00b36b');
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function speedToColor(speed: number): THREE.Color {
  const t = Math.max(0, Math.min(1, (speed - 40) / 260));
  const color = new THREE.Color();
  // Blue (slow) -> Emerald (medium) -> Amber -> Red (300mm/s)
  color.setHSL((1 - t) * 0.62, 0.88, 0.54);
  return color;
}

export function Viewport3D({
  mode,
  models,
  selectedModelId,
  onSelectModel,
  onUpdateModel,
  onDuplicateModel,
  onDeleteModel,
  onImportModel,
  onAddSampleModel,
  slots,
  flush,
  sliceResult,
  previewLayer,
  onPreviewLayerChange,
  previewColorMode,
  onPreviewColorModeChange,
}: Viewport3DProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelsGroupRef = useRef<THREE.Group | null>(null);
  const toolpathGroupRef = useRef<THREE.Group | null>(null);
  const towerMeshRef = useRef<THREE.Mesh | null>(null);

  const [showSampleMenu, setShowSampleMenu] = useState(false);
  const [activeTool, setActiveTool] = useState<'none' | 'move' | 'rotate' | 'scale' | 'paint'>('none');
  const [paintSlot, setPaintSlot] = useState<0 | 1 | 2 | 3>(0);
  const [paintMinZ, setPaintMinZ] = useState(0);
  const [paintMaxZ, setPaintMaxZ] = useState(5);
  const [moveRatio, setMoveRatio] = useState(1);
  const [isPlaying, setIsPlaying] = useState(false);

  const selectedModel = models.find((m) => m.id === selectedModelId) ?? null;

  // Initialize Three.js WebGL Studio Scene once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x181b20);

    const camera = new THREE.PerspectiveCamera(
      42,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      1,
      2500
    );
    camera.position.set(175, 165, 225);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 22, 0);
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.minDistance = 55;
    controls.maxDistance = 680;
    controls.update();
    controlsRef.current = controls;

    // Industrial studio lighting
    scene.add(new THREE.AmbientLight(0xdbe4f0, 0.72));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.05);
    keyLight.position.set(140, 260, 180);
    keyLight.castShadow = true;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.45);
    rimLight.position.set(-180, 140, -140);
    scene.add(rimLight);

    // Printer Z-up root group (rotate -90deg around X so +Z is UP!)
    const printerRoot = new THREE.Group();
    printerRoot.rotation.x = -Math.PI / 2;
    scene.add(printerRoot);

    // Textured PEI Build Plate (220x220 mm)
    const bedGeo = new THREE.PlaneGeometry(AD5X_SPECS.bedX, AD5X_SPECS.bedY);
    const bedMat = new THREE.MeshStandardMaterial({
      map: createAD5XBedTexture(),
      roughness: 0.72,
      metalness: 0.25,
    });
    const bedMesh = new THREE.Mesh(bedGeo, bedMat);
    bedMesh.position.set(0, 0, -0.15);
    bedMesh.receiveShadow = true;
    printerRoot.add(bedMesh);

    // Bed aluminum base thickness
    const plateBase = new THREE.Mesh(
      new THREE.BoxGeometry(AD5X_SPECS.bedX + 4, AD5X_SPECS.bedY + 4, 3),
      new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.6, metalness: 0.6 })
    );
    plateBase.position.set(0, 0, -1.75);
    printerRoot.add(plateBase);

    // Subtle 220x220x220 build volume cage
    const volumeEdges = new THREE.EdgesGeometry(
      new THREE.BoxGeometry(AD5X_SPECS.bedX, AD5X_SPECS.bedY, AD5X_SPECS.bedZ)
    );
    const volumeCage = new THREE.LineSegments(
      volumeEdges,
      new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.42 })
    );
    volumeCage.position.set(0, 0, AD5X_SPECS.bedZ / 2);
    printerRoot.add(volumeCage);

    // Prime Tower preview mesh (shown in Prepare when multi-color active)
    const towerMesh = new THREE.Mesh(
      new THREE.BoxGeometry(32, 32, 20),
      new THREE.MeshStandardMaterial({
        color: 0x00b36b,
        transparent: true,
        opacity: 0.22,
        roughness: 0.5,
      })
    );
    const towerWire = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(32, 32, 20)),
      new THREE.LineBasicMaterial({ color: 0x00c978, transparent: true, opacity: 0.65 })
    );
    towerMesh.add(towerWire);
    towerMesh.visible = false;
    printerRoot.add(towerMesh);
    towerMeshRef.current = towerMesh;

    const modelsGroup = new THREE.Group();
    printerRoot.add(modelsGroup);
    modelsGroupRef.current = modelsGroup;

    const toolpathGroup = new THREE.Group();
    printerRoot.add(toolpathGroup);
    toolpathGroupRef.current = toolpathGroup;

    // Click raycasting for selecting 3D models
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };
    const onPointerUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(modelsGroup.children, false);
      if (hits.length > 0 && hits[0].object.userData.modelId) {
        onSelectModel(String(hits[0].object.userData.modelId));
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    let animId = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [onSelectModel]);

  // Sync 3D models in Prepare mode
  useEffect(() => {
    const group = modelsGroupRef.current;
    const tower = towerMeshRef.current;
    if (!group) return;

    while (group.children.length > 0) {
      const child = group.children[0] as THREE.Mesh;
      group.remove(child);
      child.geometry.dispose();
      if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
      else child.material.dispose();
    }

    const showSolidModels = mode !== 'preview' || !sliceResult;
    group.visible = showSolidModels;

    const usedSlots = new Set<number>();
    let maxHeight = 14;

    for (const model of models) {
      if (!model.visible) continue;
      usedSlots.add(model.slotIndex);
      for (const b of model.colorBands) usedSlots.add(b.slotIndex);
      maxHeight = Math.max(maxHeight, model.dimensions[2] * model.scale[2]);

      const coloredGeo = buildColoredMeshGeometry(model, slots);
      const isSel = model.id === selectedModelId;
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.42,
        metalness: 0.08,
        emissive: isSel ? new THREE.Color(0x00b36b) : new THREE.Color(0x000000),
        emissiveIntensity: isSel ? 0.14 : 0,
      });

      const mesh = new THREE.Mesh(coloredGeo, mat);
      mesh.position.set(model.position[0], model.position[1], model.position[2]);
      mesh.rotation.set(
        THREE.MathUtils.degToRad(model.rotation[0]),
        THREE.MathUtils.degToRad(model.rotation[1]),
        THREE.MathUtils.degToRad(model.rotation[2])
      );
      mesh.scale.set(model.scale[0], model.scale[1], model.scale[2]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.modelId = model.id;
      group.add(mesh);
    }

    if (tower) {
      const showTower = showSolidModels && flush.enablePrimeTower && usedSlots.size > 1;
      tower.visible = showTower;
      if (showTower) {
        const sx = flush.primeTowerWidth / 32;
        const sz = Math.max(6, maxHeight) / 20;
        tower.scale.set(sx, sx, sz);
        tower.position.set(
          flush.primeTowerX - AD5X_SPECS.bedX / 2,
          flush.primeTowerY - AD5X_SPECS.bedY / 2,
          Math.max(6, maxHeight) / 2
        );
      }
    }
  }, [models, selectedModelId, slots, mode, sliceResult, flush]);

  // Sync sliced toolpath lines in Preview mode
  useEffect(() => {
    const group = toolpathGroupRef.current;
    if (!group) return;

    while (group.children.length > 0) {
      const child = group.children[0] as THREE.LineSegments;
      group.remove(child);
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }

    if (mode !== 'preview' || !sliceResult || sliceResult.layers.length === 0) {
      group.visible = false;
      return;
    }

    group.visible = true;
    const maxLayerIdx = Math.min(sliceResult.layers.length - 1, Math.max(0, previewLayer - 1));
    const halfX = AD5X_SPECS.bedX / 2;
    const halfY = AD5X_SPECS.bedY / 2;

    const positions: number[] = [];
    const colors: number[] = [];
    const tmpColor = new THREE.Color();

    for (let li = 0; li <= maxLayerIdx; li++) {
      const layer = sliceResult.layers[li];
      const isTopLayer = li === maxLayerIdx;
      const segLimit = isTopLayer
        ? Math.max(1, Math.floor(layer.segments.length * moveRatio))
        : layer.segments.length;

      for (let si = 0; si < segLimit; si++) {
        const seg = layer.segments[si];
        positions.push(seg.x1 - halfX, seg.y1 - halfY, seg.z, seg.x2 - halfX, seg.y2 - halfY, seg.z);

        if (previewColorMode === 'filament') {
          tmpColor.set(slots[seg.slotIndex]?.colorHex ?? '#00b36b');
        } else if (previewColorMode === 'speed') {
          tmpColor.copy(speedToColor(seg.speedMmS));
        } else {
          tmpColor.setHex(LINE_TYPE_COLORS[seg.lineType] ?? 0x00b36b);
        }

        const brightness = isTopLayer ? 1.0 : 0.72;
        colors.push(
          tmpColor.r * brightness,
          tmpColor.g * brightness,
          tmpColor.b * brightness,
          tmpColor.r * brightness,
          tmpColor.g * brightness,
          tmpColor.b * brightness
        );
      }
    }

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const lineMat = new THREE.LineBasicMaterial({ vertexColors: true });
    group.add(new THREE.LineSegments(lineGeo, lineMat));
  }, [mode, sliceResult, previewLayer, moveRatio, previewColorMode, slots]);

  // Layer playback timer in Preview mode
  useEffect(() => {
    if (!isPlaying || mode !== 'preview' || !sliceResult) return;
    const timer = window.setInterval(() => {
      onPreviewLayerChange(previewLayer >= sliceResult.totalLayers ? 1 : previewLayer + 1);
    }, 140);
    return () => window.clearInterval(timer);
  }, [isPlaying, mode, sliceResult, previewLayer, onPreviewLayerChange]);

  const setCameraPreset = (preset: 'iso' | 'top' | 'front' | 'right') => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    ctrl.target.set(0, 18, 0);
    if (preset === 'iso') cam.position.set(175, 165, 225);
    if (preset === 'top') cam.position.set(0, 320, 0.1);
    if (preset === 'front') cam.position.set(0, 55, 270);
    if (preset === 'right') cam.position.set(270, 55, 0);
    ctrl.update();
  };

  const currentLayerInfo =
    mode === 'preview' && sliceResult
      ? sliceResult.layers[Math.min(sliceResult.layers.length - 1, Math.max(0, previewLayer - 1))]
      : null;

  return (
    <div className="relative flex-1 h-full bg-[#181b20] overflow-hidden">
      <div ref={mountRef} className="w-full h-full" />

      {/* Top Floating Bambu/Orca Studio Toolbar */}
      <div className="absolute top-3 left-1/2 -translate-x-1/2 flex flex-wrap items-center justify-center gap-1 bg-[#1e2127]/95 backdrop-blur-md border border-[#313642] rounded-lg px-2 py-1 shadow-xl z-10 max-w-[calc(100%-24px)]">
        <button
          id="btn-import-model"
          onClick={onImportModel}
          title="Importar STL, OBJ ou 3MF"
          className="flex items-center gap-1.5 px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap bg-[#272b34] hover:bg-[#323845] text-white transition-colors cursor-pointer"
        >
          <FolderOpen className="w-3.5 h-3.5 text-[#00c978] shrink-0" />
          <span>Importar</span>
        </button>

        <div className="relative">
          <button
            id="btn-sample-models"
            onClick={() => setShowSampleMenu((v) => !v)}
            className="flex items-center gap-1.5 px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap text-[#d1d5db] hover:bg-[#2a2f3a] transition-colors cursor-pointer"
          >
            <Box className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
            <span>Modelos</span>
          </button>
          {showSampleMenu && (
            <div className="absolute left-0 top-9 w-56 bg-[#1e2127] border border-[#353b48] rounded-lg shadow-2xl p-1 z-30">
              {[
                { id: 'ad5x_badge_4color' as const, label: 'Emblema AD5X 4-Cores IFS' },
                { id: 'ifs_keychain' as const, label: 'Chaveiro Bicolor IFS' },
                { id: 'benchy_block' as const, label: 'Barco Teste CoreXY 3-Cores' },
                { id: 'calibration_cube' as const, label: 'Cubo XYZ AD5X 20mm' },
              ].map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    onAddSampleModel(item.id);
                    setShowSampleMenu(false);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded text-[12px] text-[#e5e7eb] hover:bg-[#00b36b]/20 hover:text-white cursor-pointer"
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="w-px h-5 bg-[#313642] mx-1" />

        {mode === 'prepare' && (
          <>
            {[
              { id: 'move' as const, label: 'Mover', icon: Move },
              { id: 'rotate' as const, label: 'Girar', icon: RotateCw },
              { id: 'scale' as const, label: 'Escala', icon: Maximize2 },
              { id: 'paint' as const, label: 'Pintura IFS', icon: Paintbrush },
            ].map((tool) => {
              const Icon = tool.icon;
              const isAct = activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  disabled={!selectedModel}
                  onClick={() => setActiveTool(isAct ? 'none' : tool.id)}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-[12px] transition-colors cursor-pointer disabled:opacity-35 ${
                    isAct
                      ? 'bg-[#00b36b] text-[#0c1410] font-semibold'
                      : 'text-[#cbd5e1] hover:bg-[#2a2f3a]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">{tool.label}</span>
                </button>
              );
            })}

            <div className="w-px h-5 bg-[#313642] mx-1" />

            <button
              disabled={!selectedModel}
              title="Centralizar na mesa AD5X"
              onClick={() =>
                selectedModel && onUpdateModel(selectedModel.id, { position: [0, 0, 0] })
              }
              className="p-1.5 rounded text-[#cbd5e1] hover:bg-[#2a2f3a] disabled:opacity-35 cursor-pointer"
            >
              <Crosshair className="w-3.5 h-3.5" />
            </button>
            <button
              disabled={!selectedModel}
              title="Apoiar na mesa (Z=0)"
              onClick={() =>
                selectedModel &&
                onUpdateModel(selectedModel.id, {
                  position: [selectedModel.position[0], selectedModel.position[1], 0],
                })
              }
              className="p-1.5 rounded text-[#cbd5e1] hover:bg-[#2a2f3a] disabled:opacity-35 cursor-pointer"
            >
              <ArrowDownToLine className="w-3.5 h-3.5" />
            </button>
            <button
              disabled={!selectedModel}
              title="Duplicar objeto"
              onClick={() => selectedModel && onDuplicateModel(selectedModel.id)}
              className="p-1.5 rounded text-[#cbd5e1] hover:bg-[#2a2f3a] disabled:opacity-35 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
            <button
              disabled={!selectedModel}
              title="Remover objeto"
              onClick={() => selectedModel && onDeleteModel(selectedModel.id)}
              className="p-1.5 rounded text-[#f87171] hover:bg-[#ef4444]/15 disabled:opacity-35 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </>
        )}

        {mode === 'preview' && (
          <div className="flex items-center gap-1 whitespace-nowrap">
            <span className="text-[11px] text-[#9aa3b2] px-1 hidden 2xl:inline">Cor:</span>
            {[
              { id: 'line_type' as const, label: 'Tipo' },
              { id: 'filament' as const, label: 'IFS' },
              { id: 'speed' as const, label: 'Veloc.' },
            ].map((opt) => (
              <button
                key={opt.id}
                onClick={() => onPreviewColorModeChange(opt.id)}
                className={`px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                  previewColorMode === opt.id
                    ? 'bg-[#00b36b] text-[#0c1410] font-semibold'
                    : 'text-[#cbd5e1] hover:bg-[#2a2f3a]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Floating Transform / IFS Height-Range Paint Popover */}
      {mode === 'prepare' && selectedModel && activeTool !== 'none' && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 bg-[#1e2127]/95 backdrop-blur-md border border-[#353b48] rounded-lg px-3.5 py-2.5 shadow-2xl z-10 min-w-[330px]">
          {activeTool === 'move' && (
            <div className="flex items-center gap-3 text-[12px]">
              <span className="text-[#9aa3b2] font-medium">Posição (mm)</span>
              {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                <label key={axis} className="flex items-center gap-1">
                  <span className="text-[11px] text-[#9aa3b2] font-mono-num">{axis}</span>
                  <input
                    type="number"
                    step={2}
                    value={selectedModel.position[idx]}
                    onChange={(e) => {
                      const next: [number, number, number] = [...selectedModel.position];
                      next[idx] = Number(e.target.value) || 0;
                      onUpdateModel(selectedModel.id, { position: next });
                    }}
                    className="w-16 bg-[#14161a] border border-[#353b48] rounded px-1.5 py-0.5 text-[12px] font-mono-num text-white"
                  />
                </label>
              ))}
            </div>
          )}

          {activeTool === 'rotate' && (
            <div className="flex items-center gap-3 text-[12px]">
              <span className="text-[#9aa3b2] font-medium">Rotação (°)</span>
              {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                <label key={axis} className="flex items-center gap-1">
                  <span className="text-[11px] text-[#9aa3b2] font-mono-num">{axis}</span>
                  <input
                    type="number"
                    step={15}
                    value={selectedModel.rotation[idx]}
                    onChange={(e) => {
                      const next: [number, number, number] = [...selectedModel.rotation];
                      next[idx] = Number(e.target.value) || 0;
                      onUpdateModel(selectedModel.id, { rotation: next });
                    }}
                    className="w-16 bg-[#14161a] border border-[#353b48] rounded px-1.5 py-0.5 text-[12px] font-mono-num text-white"
                  />
                </label>
              ))}
            </div>
          )}

          {activeTool === 'scale' && (
            <div className="flex items-center gap-3 text-[12px]">
              <span className="text-[#9aa3b2] font-medium">Escala Uniforme (%)</span>
              <input
                type="number"
                min={10}
                max={400}
                step={5}
                value={Math.round(selectedModel.scale[0] * 100)}
                onChange={(e) => {
                  const pct = Math.max(10, Math.min(400, Number(e.target.value) || 100)) / 100;
                  onUpdateModel(selectedModel.id, { scale: [pct, pct, pct] });
                }}
                className="w-20 bg-[#14161a] border border-[#353b48] rounded px-2 py-0.5 font-mono-num text-white"
              />
              <span className="text-[11px] text-[#7c8596] font-mono-num">
                {(selectedModel.dimensions[0] * selectedModel.scale[0]).toFixed(1)}×
                {(selectedModel.dimensions[1] * selectedModel.scale[1]).toFixed(1)}×
                {(selectedModel.dimensions[2] * selectedModel.scale[2]).toFixed(1)} mm
              </span>
            </div>
          )}

          {activeTool === 'paint' && (
            <div className="space-y-2 text-[12px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">Pintura IFS por Faixa de Altura (Z)</span>
                <span className="text-[11px] text-[#9aa3b2] font-mono-num">
                  Altura máx: {(selectedModel.dimensions[2] * selectedModel.scale[2]).toFixed(1)} mm
                </span>
              </div>
              <div className="flex items-center gap-2">
                {slots.map((s) => (
                  <button
                    key={s.slotId}
                    onClick={() => setPaintSlot(s.toolIndex)}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] cursor-pointer ${
                      paintSlot === s.toolIndex
                        ? 'border-[#00c978] bg-[#2a2f3a] text-white'
                        : 'border-[#313642] text-[#9aa3b2]'
                    }`}
                  >
                    <span className="w-2.5 h-2.5 rounded-full border border-white/20" style={{ background: s.colorHex }} />
                    <span>C{s.slotId}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1 text-[11px] text-[#9aa3b2]">
                  Z mín:
                  <input
                    type="number"
                    step={0.5}
                    min={0}
                    value={paintMinZ}
                    onChange={(e) => setPaintMinZ(Number(e.target.value) || 0)}
                    className="w-14 bg-[#14161a] border border-[#353b48] rounded px-1.5 py-0.5 text-white font-mono-num"
                  />
                </label>
                <label className="flex items-center gap-1 text-[11px] text-[#9aa3b2]">
                  Z máx:
                  <input
                    type="number"
                    step={0.5}
                    min={0.2}
                    value={paintMaxZ}
                    onChange={(e) => setPaintMaxZ(Number(e.target.value) || 1)}
                    className="w-14 bg-[#14161a] border border-[#353b48] rounded px-1.5 py-0.5 text-white font-mono-num"
                  />
                </label>
                <button
                  onClick={() => {
                    const nextBands = [
                      ...selectedModel.colorBands,
                      {
                        id: `band_${Date.now()}`,
                        minZ: Math.min(paintMinZ, paintMaxZ),
                        maxZ: Math.max(paintMinZ, paintMaxZ),
                        slotIndex: paintSlot,
                      },
                    ];
                    onUpdateModel(selectedModel.id, { colorBands: nextBands });
                  }}
                  className="px-2.5 py-1 rounded bg-[#00b36b] text-[#0c1410] font-semibold text-[11px] cursor-pointer"
                >
                  + Aplicar Faixa
                </button>
                {selectedModel.colorBands.length > 0 && (
                  <button
                    onClick={() => onUpdateModel(selectedModel.id, { colorBands: [] })}
                    className="px-2 py-1 rounded bg-[#2a2f3a] text-[#f87171] text-[11px] cursor-pointer"
                  >
                    Limpar
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Camera View Controls (Bottom Left) */}
      <div className="absolute bottom-3 left-3 flex items-center gap-2 z-10">
        <div className="flex items-center gap-1 bg-[#1e2127]/90 backdrop-blur border border-[#313642] rounded-md p-1">
          <Compass className="w-3.5 h-3.5 text-[#7c8596] mx-1" />
          {(
            [
              { id: 'iso', label: 'Iso' },
              { id: 'top', label: 'Topo' },
              { id: 'front', label: 'Frente' },
              { id: 'right', label: 'Direita' },
            ] as const
          ).map((v) => (
            <button
              key={v.id}
              onClick={() => setCameraPreset(v.id)}
              className="px-2 py-0.5 rounded text-[11px] text-[#cbd5e1] hover:bg-[#2c313c] hover:text-white cursor-pointer"
            >
              {v.label}
            </button>
          ))}
        </div>

        {selectedModel && (
          <div className="bg-[#1e2127]/90 backdrop-blur border border-[#313642] rounded-md px-2.5 py-1 text-[11px] font-mono-num text-[#cbd5e1]">
            <span className="text-[#00c978] font-semibold mr-2">{selectedModel.name}</span>
            {(selectedModel.dimensions[0] * selectedModel.scale[0]).toFixed(1)} ×{' '}
            {(selectedModel.dimensions[1] * selectedModel.scale[1]).toFixed(1)} ×{' '}
            {(selectedModel.dimensions[2] * selectedModel.scale[2]).toFixed(1)} mm
            <span className="text-[#6c7586] ml-2">({selectedModel.triangleCount.toLocaleString()} tris)</span>
          </div>
        )}
      </div>

      {/* Preview Mode Layer & Move Scrubber (Right Vertical + Bottom Center) */}
      {mode === 'preview' && sliceResult && (
        <>
          <div className="absolute right-3 top-16 bottom-16 w-14 bg-[#1e2127]/92 backdrop-blur border border-[#313642] rounded-lg flex flex-col items-center py-2.5 z-10">
            <Layers className="w-4 h-4 text-[#00c978] mb-1" />
            <span className="text-[11px] font-mono-num font-bold text-white">{previewLayer}</span>
            <span className="text-[9px] font-mono-num text-[#7c8596] mb-2">/{sliceResult.totalLayers}</span>
            <div className="flex-1 flex items-center justify-center">
              <input
                type="range"
                min={1}
                max={Math.max(1, sliceResult.totalLayers)}
                value={previewLayer}
                onChange={(e) => {
                  setIsPlaying(false);
                  onPreviewLayerChange(Number(e.target.value));
                }}
                style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
                className="h-full cursor-pointer"
              />
            </div>
            <span className="text-[10px] font-mono-num text-[#38bdf8] mt-2">
              {currentLayerInfo ? `${currentLayerInfo.z.toFixed(2)}mm` : '0.00'}
            </span>
          </div>

          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-3 bg-[#1e2127]/95 backdrop-blur border border-[#313642] rounded-lg px-3.5 py-2 shadow-xl z-10 min-w-[360px]">
            <button
              onClick={() => setIsPlaying((p) => !p)}
              className="w-7 h-7 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] flex items-center justify-center cursor-pointer"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            </button>
            <div className="flex-1 flex flex-col gap-0.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#9aa3b2]">Progresso da Camada {previewLayer}</span>
                {currentLayerInfo?.calibrationNote && (
                  <span className="px-1.5 py-0.5 rounded bg-[#f59e0b]/20 text-[#fbbf24] font-mono-num text-[10px]">
                    {currentLayerInfo.calibrationNote}
                  </span>
                )}
              </div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.02}
                value={moveRatio}
                onChange={(e) => setMoveRatio(Number(e.target.value))}
                className="w-full cursor-pointer"
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

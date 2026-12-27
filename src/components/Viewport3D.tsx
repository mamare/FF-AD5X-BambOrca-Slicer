import {
  ArrowDownToLine,
  Box,
  Compass,
  Copy,
  Crosshair,
  FolderOpen,
  LayoutGrid,
  Layers,
  Link2,
  Maximize2,
  Move,
  Paintbrush,
  Pause,
  Play,
  Redo2,
  RotateCw,
  Scissors,
  Sparkles,
  SquareDashedBottom,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { AD5X_SPECS } from '../data/ad5xPresets';
import { applyRegionsToFaceSlotMap, paintSmartCreaseFill, paintSphericalBrush } from '../engine/meshSegmenter';
import type { ConnectorKind, ConnectorOptions, ConnectorShape } from '../engine/meshSolidifier';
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
  onAutoArrange: () => void;
  onCutModelAtZ: (id: string, cutZ: number, connectorOptions?: ConnectorOptions) => void;
  onAddSurfacePeg?: (
    id: string,
    localPoint: [number, number, number],
    localNormal: [number, number, number],
    options: { shape: ConnectorShape; diameterMm: number; heightMm: number; faceIndex?: number }
  ) => void;
  onSpawnDowelPin?: (options: {
    shape: ConnectorShape;
    diameterMm: number;
    depthMm: number;
    toleranceMm: number;
  }) => void;
  onSolidifyModel?: (id: string) => void;
  onImportModel: () => void;
  onDropFiles: (files: FileList) => void;
  onAddSampleModel: (preset: 'ad5x_badge_4color' | 'calibration_cube' | 'benchy_block' | 'ifs_keychain') => void;
  slots: IfsSlot[];
  flush: FlushSettings;
  sliceResult: SliceResult | null;
  previewLayer: number;
  onPreviewLayerChange: (layer: number) => void;
  previewColorMode: PreviewColorMode;
  onPreviewColorModeChange: (mode: PreviewColorMode) => void;
  colorViewMode?: 'real_colors' | 'ifs_slots';
  autoSegmentOpen?: boolean;
  onToggleAutoSegment?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  children?: ReactNode;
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

type PrepareTool = 'none' | 'move' | 'rotate' | 'scale' | 'lay_on_face' | 'cut' | 'connector' | 'paint';

/** Computes the exact lowest Z coordinate after applying rotation (deg) and scale, so meshes land flush on Z=0. */
function computeRotatedMinZ(
  geometry: THREE.BufferGeometry,
  rotationDeg: [number, number, number],
  scale: [number, number, number]
): number {
  const posAttr = geometry.attributes.position;
  if (!posAttr || posAttr.count === 0) return 0;
  const quat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      THREE.MathUtils.degToRad(rotationDeg[0]),
      THREE.MathUtils.degToRad(rotationDeg[1]),
      THREE.MathUtils.degToRad(rotationDeg[2]),
      'XYZ'
    )
  );
  const mat = new THREE.Matrix4().compose(
    new THREE.Vector3(0, 0, 0),
    quat,
    new THREE.Vector3(scale[0], scale[1], scale[2])
  );
  const v = new THREE.Vector3();
  let minZ = Infinity;
  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mat);
    if (v.z < minZ) minZ = v.z;
  }
  return Number.isFinite(minZ) ? minZ : 0;
}

function createAD5XBedTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#1f232a';
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = 'rgba(255,255,255,0.025)';
  for (let i = 0; i < 6500; i++) {
    const x = (i * 73) % size;
    const y = (i * 197 + Math.floor(i / 14) * 31) % size;
    ctx.fillRect(x, y, 2, 2);
  }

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

  ctx.strokeStyle = 'rgba(0, 179, 107, 0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(size / 2, 0);
  ctx.lineTo(size / 2, size);
  ctx.moveTo(0, size / 2);
  ctx.lineTo(size, size / 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(0, 179, 107, 0.65)';
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, size - 8, size - 8);

  ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
  ctx.fillRect(28, 14, 210, 32);
  ctx.fillStyle = '#f59e0b';
  ctx.font = 'bold 17px monospace';
  ctx.fillText('CORTADOR / CALHA IFS', 42, 36);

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

/**
 * Colors each triangle vertex according to:
 * - `real_colors` mode: fine-brush overrides > N-color segmented regions > original GLB/FBX/Reference-Photo Vertex Colors > Z-bands > slot
 * - `ifs_slots` mode: pure 4-color AD5X IFS channel preview (C1..C4)
 */
function buildColoredMeshGeometry(
  model: SceneModel,
  slots: IfsSlot[],
  colorViewMode: 'real_colors' | 'ifs_slots' = 'real_colors'
): THREE.BufferGeometry {
  const geo = model.geometry.clone();
  const pos = geo.attributes.position;
  const triCount = Math.floor(pos.count / 3);
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  const faceMap = model.faceSlotMap;
  const origRgb = model.triangleColorsRgb;

  // Map triangle -> region color & default region slot for fast O(1) lookup
  let triRegionHex: string[] | null = null;
  let triRegionSlot: Int8Array | null = null;
  if (colorViewMode === 'real_colors' && model.segmentedRegions && model.segmentedRegions.length > 0) {
    triRegionHex = new Array<string>(triCount);
    triRegionSlot = new Int8Array(triCount).fill(-1);
    for (const reg of model.segmentedRegions) {
      for (const ti of reg.triangleIndices) {
        if (ti >= 0 && ti < triCount) {
          triRegionHex[ti] = reg.colorHex;
          triRegionSlot[ti] = reg.assignedSlot;
        }
      }
    }
  }

  for (let i = 0; i < pos.count; i++) {
    const faceIdx = Math.floor(i / 3);

    if (colorViewMode === 'real_colors') {
      const paintedSlot = faceMap?.[faceIdx];
      const regHex = triRegionHex?.[faceIdx];
      const regSlot = triRegionSlot?.[faceIdx] ?? -1;

      if (regHex) {
        // If user manually touched up this face with the 3D brush to a different IFS slot, show the brush color!
        if (paintedSlot !== undefined && regSlot !== -1 && paintedSlot !== regSlot) {
          c.set(slots[paintedSlot]?.colorHex ?? regHex);
        } else {
          c.set(regHex);
        }
      } else if (paintedSlot !== undefined) {
        c.set(slots[paintedSlot]?.colorHex ?? '#00b36b');
      } else if (origRgb && faceIdx * 3 + 2 < origRgb.length) {
        c.setRGB(
          origRgb[faceIdx * 3] / 255,
          origRgb[faceIdx * 3 + 1] / 255,
          origRgb[faceIdx * 3 + 2] / 255,
          THREE.SRGBColorSpace
        );
      } else {
        let slotIdx: 0 | 1 | 2 | 3 = model.slotIndex;
        if (model.colorBands.length > 0) {
          const z = pos.getZ(i);
          for (const band of model.colorBands) {
            if (z >= band.minZ - 0.01 && z <= band.maxZ + 0.01) {
              slotIdx = band.slotIndex;
              break;
            }
          }
        }
        c.set(slots[slotIdx]?.colorHex ?? '#00b36b');
      }
    } else {
      let slotIdx: 0 | 1 | 2 | 3 = model.slotIndex;
      if (faceMap && faceMap[faceIdx] !== undefined) {
        slotIdx = faceMap[faceIdx];
      } else if (model.colorBands.length > 0) {
        const z = pos.getZ(i);
        for (const band of model.colorBands) {
          if (z >= band.minZ - 0.01 && z <= band.maxZ + 0.01) {
            slotIdx = band.slotIndex;
            break;
          }
        }
      }
      c.set(slots[slotIdx]?.colorHex ?? '#00b36b');
    }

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
  onAutoArrange,
  onCutModelAtZ,
  onAddSurfacePeg,
  onSpawnDowelPin,
  onSolidifyModel,
  onImportModel,
  onDropFiles,
  onAddSampleModel,
  slots,
  flush,
  sliceResult,
  previewLayer,
  onPreviewLayerChange,
  previewColorMode,
  onPreviewColorModeChange,
  colorViewMode = 'real_colors',
  autoSegmentOpen = false,
  onToggleAutoSegment,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  children,
}: Viewport3DProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const transformRef = useRef<TransformControls | null>(null);
  const modelsGroupRef = useRef<THREE.Group | null>(null);
  const toolpathGroupRef = useRef<THREE.Group | null>(null);
  const towerMeshRef = useRef<THREE.Mesh | null>(null);
  const cutPlaneRef = useRef<THREE.Mesh | null>(null);
  const cutMarkersGroupRef = useRef<THREE.Group | null>(null);
  const isDraggingGizmoRef = useRef(false);
  const lastGizmoDragEndRef = useRef(0);
  const isPaintingStrokeRef = useRef(false);
  const strokeModelIdRef = useRef<string | null>(null);
  const strokeFaceMapRef = useRef<Record<number, 0 | 1 | 2 | 3> | null>(null);
  const lastStrokeTimeRef = useRef(0);

  const [showSampleMenu, setShowSampleMenu] = useState(false);
  const [activeTool, setActiveTool] = useState<PrepareTool>('none');
  const [paintMode, setPaintMode] = useState<'sphere_brush' | 'region_fill' | 'face_bucket' | 'height_band'>(
    'sphere_brush'
  );
  const [paintSlot, setPaintSlot] = useState<0 | 1 | 2 | 3>(0);
  const [brushRadiusMm, setBrushRadiusMm] = useState<number>(6);
  const [smartFillAngleDeg, setSmartFillAngleDeg] = useState<number>(28);
  const [paintMinZ, setPaintMinZ] = useState(0);
  const [paintMaxZ, setPaintMaxZ] = useState(5);
  const [cutZ, setCutZ] = useState(6);
  const [cutConnEnabled, setCutConnEnabled] = useState(false);
  const [cutConnKind, setCutConnKind] = useState<ConnectorKind>('dowel');
  const [cutConnShape, setCutConnShape] = useState<ConnectorShape>('hex');
  const [cutConnDiam, setCutConnDiam] = useState(4.5);
  const [cutConnDepth, setCutConnDepth] = useState(4.0);
  const [cutConnTol, setCutConnTol] = useState(0.2);
  const [cutConnCount, setCutConnCount] = useState(2);
  const [customCutPoints, setCustomCutPoints] = useState<Array<[number, number]>>([]);
  const [manualConnShape, setManualConnShape] = useState<ConnectorShape>('hex');
  const [manualConnDiam, setManualConnDiam] = useState(4.5);
  const [manualConnHeight, setManualConnHeight] = useState(4.0);
  const [manualConnTol, setManualConnTol] = useState(0.2);
  const [moveRatio, setMoveRatio] = useState(1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const selectedModel = models.find((m) => m.id === selectedModelId) ?? null;

  useEffect(() => {
    setCustomCutPoints([]);
  }, [activeTool, selectedModelId]);

  // Keep latest values in refs for Three.js pointer, gizmo & keyboard shortcut callbacks
  const latestRef = useRef({
    mode,
    activeTool,
    paintMode,
    paintSlot,
    brushRadiusMm,
    smartFillAngleDeg,
    cutConnEnabled,
    cutConnDiam,
    manualConnShape,
    manualConnDiam,
    manualConnHeight,
    models,
    selectedModelId,
    onSelectModel,
    onUpdateModel,
    onAddSurfacePeg,
    onAutoArrange,
    onDeleteModel,
    onDuplicateModel,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
  });
  latestRef.current = {
    mode,
    activeTool,
    paintMode,
    paintSlot,
    brushRadiusMm,
    smartFillAngleDeg,
    cutConnEnabled,
    cutConnDiam,
    manualConnShape,
    manualConnDiam,
    manualConnHeight,
    models,
    selectedModelId,
    onSelectModel,
    onUpdateModel,
    onAddSurfacePeg,
    onAutoArrange,
    onDeleteModel,
    onDuplicateModel,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
  };

  // Initialize Three.js WebGL Studio Scene + Interactive TransformControls Gizmo once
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
    camera.position.set(210, 195, 265);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 42, 0);
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.minDistance = 45;
    controls.maxDistance = 680;
    controls.update();
    controlsRef.current = controls;

    // Interactive 3D TransformControls Gizmo (Move / Rotate / Scale right on the mesh!)
    const transform = new TransformControls(camera, renderer.domElement);
    transform.setSpace('world');
    transform.setSize(0.85);
    scene.add(transform.getHelper());
    transformRef.current = transform;

    transform.addEventListener('dragging-changed', (ev) => {
      const dragging = Boolean(ev.value);
      isDraggingGizmoRef.current = dragging;
      if (!dragging) lastGizmoDragEndRef.current = performance.now();
      controls.enabled = !dragging;
      if (!dragging && transform.object) {
        const obj = transform.object;
        const mid = String(obj.userData.modelId || '');
        if (mid) {
          latestRef.current.onUpdateModel(mid, {
            position: [
              Number(obj.position.x.toFixed(1)),
              Number(obj.position.y.toFixed(1)),
              Number(Math.max(0, obj.position.z).toFixed(1)),
            ],
            rotation: [
              Math.round(THREE.MathUtils.radToDeg(obj.rotation.x)),
              Math.round(THREE.MathUtils.radToDeg(obj.rotation.y)),
              Math.round(THREE.MathUtils.radToDeg(obj.rotation.z)),
            ],
            scale: [
              Number(Math.max(0.1, obj.scale.x).toFixed(2)),
              Number(Math.max(0.1, obj.scale.y).toFixed(2)),
              Number(Math.max(0.1, obj.scale.z).toFixed(2)),
            ],
          });
        }
      }
    });

    // Studio lighting
    scene.add(new THREE.AmbientLight(0xdbe4f0, 0.72));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.05);
    keyLight.position.set(140, 260, 180);
    keyLight.castShadow = true;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.45);
    rimLight.position.set(-180, 140, -140);
    scene.add(rimLight);

    // Printer Z-up root group
    const printerRoot = new THREE.Group();
    printerRoot.rotation.x = -Math.PI / 2;
    scene.add(printerRoot);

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

    const plateBase = new THREE.Mesh(
      new THREE.BoxGeometry(AD5X_SPECS.bedX + 4, AD5X_SPECS.bedY + 4, 3),
      new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.6, metalness: 0.6 })
    );
    plateBase.position.set(0, 0, -1.75);
    printerRoot.add(plateBase);

    const volumeEdges = new THREE.EdgesGeometry(
      new THREE.BoxGeometry(AD5X_SPECS.bedX, AD5X_SPECS.bedY, AD5X_SPECS.bedZ)
    );
    const volumeCage = new THREE.LineSegments(
      volumeEdges,
      new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.42 })
    );
    volumeCage.position.set(0, 0, AD5X_SPECS.bedZ / 2);
    printerRoot.add(volumeCage);

    // Prime Tower preview mesh
    const towerMesh = new THREE.Mesh(
      new THREE.BoxGeometry(32, 32, 20),
      new THREE.MeshStandardMaterial({ color: 0x00b36b, transparent: true, opacity: 0.22, roughness: 0.5 })
    );
    towerMesh.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(32, 32, 20)),
        new THREE.LineBasicMaterial({ color: 0x00c978, transparent: true, opacity: 0.65 })
      )
    );
    towerMesh.visible = false;
    printerRoot.add(towerMesh);
    towerMeshRef.current = towerMesh;

    // Interactive Z-Cut Preview Plane
    const cutPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(140, 140),
      new THREE.MeshBasicMaterial({
        color: 0x00c978,
        transparent: true,
        opacity: 0.26,
        side: THREE.DoubleSide,
      })
    );
    cutPlane.visible = false;
    printerRoot.add(cutPlane);
    cutPlaneRef.current = cutPlane;

    const cutMarkersGroup = new THREE.Group();
    printerRoot.add(cutMarkersGroup);
    cutMarkersGroupRef.current = cutMarkersGroup;

    const modelsGroup = new THREE.Group();
    printerRoot.add(modelsGroup);
    modelsGroupRef.current = modelsGroup;

    const toolpathGroup = new THREE.Group();
    printerRoot.add(toolpathGroup);
    toolpathGroupRef.current = toolpathGroup;

    // Raycast click: select object, Lay-on-Face, or 3D Face-Angle Bucket Painting!
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const castModels = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      return raycaster.intersectObjects(modelsGroup.children, false);
    };

    const paintStrokeAtEvent = (e: PointerEvent, force = false) => {
      const cur = latestRef.current;
      if (cur.mode !== 'prepare' || cur.activeTool !== 'paint' || cur.paintMode !== 'sphere_brush') {
        return false;
      }
      const now = performance.now();
      if (!force && now - lastStrokeTimeRef.current < 45) return true;
      const hits = castModels(e);
      if (hits.length === 0) return false;
      const hit = hits[0];
      const mid = String(hit.object.userData.modelId || '');
      const model = cur.models.find((m) => m.id === mid);
      if (!model) return false;

      const baseMap =
        strokeModelIdRef.current === mid && strokeFaceMapRef.current
          ? strokeFaceMapRef.current
          : model.faceSlotMap;
      const localHit = hit.object.worldToLocal(hit.point.clone());
      const nextMap = paintSphericalBrush(
        { ...model, faceSlotMap: baseMap },
        localHit,
        cur.brushRadiusMm,
        cur.paintSlot
      );
      strokeModelIdRef.current = mid;
      strokeFaceMapRef.current = nextMap;
      lastStrokeTimeRef.current = now;
      cur.onUpdateModel(mid, { faceSlotMap: nextMap });
      return true;
    };

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
      const cur = latestRef.current;
      if (
        e.button === 0 &&
        cur.mode === 'prepare' &&
        cur.activeTool === 'paint' &&
        cur.paintMode === 'sphere_brush' &&
        !isDraggingGizmoRef.current
      ) {
        const hitPainted = paintStrokeAtEvent(e, true);
        if (hitPainted) {
          isPaintingStrokeRef.current = true;
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!isPaintingStrokeRef.current) return;
      paintStrokeAtEvent(e, false);
    };

    const onPointerLeave = () => {
      isPaintingStrokeRef.current = false;
      strokeModelIdRef.current = null;
      strokeFaceMapRef.current = null;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (isPaintingStrokeRef.current) {
        isPaintingStrokeRef.current = false;
        strokeModelIdRef.current = null;
        strokeFaceMapRef.current = null;
        return;
      }
      if (isDraggingGizmoRef.current || performance.now() - lastGizmoDragEndRef.current < 120) {
        return;
      }
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
      const cur = latestRef.current;

      // 0) Cut plane click: toggle manual connector points when Z-Cut connectors are enabled
      if (
        cur.mode === 'prepare' &&
        cur.activeTool === 'cut' &&
        cur.cutConnEnabled &&
        cutPlane.visible &&
        cur.selectedModelId
      ) {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const planeHits = raycaster.intersectObject(cutPlane, false);
        const selMesh = modelsGroup.children.find(
          (ch) => ch.userData.modelId === cur.selectedModelId
        );
        if (planeHits.length > 0 && selMesh) {
          const localPt = selMesh.worldToLocal(planeHits[0].point.clone());
          const lx = Number(localPt.x.toFixed(2));
          const ly = Number(localPt.y.toFixed(2));
          const removeDist = Math.max(3, cur.cutConnDiam);
          setCustomCutPoints((prev) => {
            const idx = prev.findIndex((p) => Math.hypot(p[0] - lx, p[1] - ly) < removeDist);
            if (idx >= 0) {
              return prev.filter((_, i) => i !== idx);
            }
            if (prev.length >= 8) return prev;
            return [...prev, [lx, ly]];
          });
          return;
        }
      }

      const hits = castModels(e);
      if (hits.length === 0) return;

      const hit = hits[0];
      const mid = String(hit.object.userData.modelId || '');
      if (!mid) return;

      const model = cur.models.find((m) => m.id === mid);
      if (!model) return;

      // 0b) Manual Connector Tool: click a 3D face to add a watertight peg
      if (cur.activeTool === 'connector' && hit.face && cur.onAddSurfacePeg) {
        const localPt = hit.object.worldToLocal(hit.point.clone());
        const localNormal = hit.face.normal.clone().normalize();
        cur.onAddSurfacePeg(
          mid,
          [localPt.x, localPt.y, localPt.z],
          [localNormal.x, localNormal.y, localNormal.z],
          {
            shape: cur.manualConnShape,
            diameterMm: cur.manualConnDiam,
            heightMm: cur.manualConnHeight,
            faceIndex: hit.faceIndex ?? undefined,
          }
        );
        return;
      }

      // 1) Lay on Face: align clicked face normal to -Z (down onto PEI bed) and land flush at Z=0
      if (cur.activeTool === 'lay_on_face' && hit.face) {
        const localNormal = hit.face.normal.clone().normalize();
        const curEuler = new THREE.Euler(
          THREE.MathUtils.degToRad(model.rotation[0]),
          THREE.MathUtils.degToRad(model.rotation[1]),
          THREE.MathUtils.degToRad(model.rotation[2]),
          'XYZ'
        );
        const curQuat = new THREE.Quaternion().setFromEuler(curEuler);
        const worldNormal = localNormal.clone().applyQuaternion(curQuat).normalize();
        const downVec = new THREE.Vector3(0, 0, -1);
        const deltaQuat = new THREE.Quaternion().setFromUnitVectors(worldNormal, downVec);
        const finalQuat = deltaQuat.multiply(curQuat);
        const finalEuler = new THREE.Euler().setFromQuaternion(finalQuat, 'XYZ');
        const nextRot: [number, number, number] = [
          Math.round(THREE.MathUtils.radToDeg(finalEuler.x)),
          Math.round(THREE.MathUtils.radToDeg(finalEuler.y)),
          Math.round(THREE.MathUtils.radToDeg(finalEuler.z)),
        ];
        const minZ = computeRotatedMinZ(model.geometry, nextRot, model.scale);
        cur.onUpdateModel(mid, {
          rotation: nextRot,
          position: [model.position[0], model.position[1], Number((-minZ).toFixed(2))],
        });
        return;
      }

      // 2a) 3D Spherical Fine-Adjustment Brush (single-click fallback)
      if (cur.activeTool === 'paint' && cur.paintMode === 'sphere_brush' && hit.object) {
        const localHit = hit.object.worldToLocal(hit.point.clone());
        const nextMap = paintSphericalBrush(model, localHit, cur.brushRadiusMm, cur.paintSlot);
        cur.onUpdateModel(mid, { faceSlotMap: nextMap });
        return;
      }

      // 2b) 1-Click AI Segmented Region Repaint directly on the 3D mesh!
      if (cur.activeTool === 'paint' && cur.paintMode === 'region_fill' && hit.faceIndex != null) {
        if (model.segmentedRegions && model.segmentedRegions.length > 0) {
          const hitReg = model.segmentedRegions.find((r) => r.triangleIndices.includes(hit.faceIndex!));
          if (hitReg) {
            const nextRegions = model.segmentedRegions.map((r) =>
              r.id === hitReg.id ? { ...r, assignedSlot: cur.paintSlot } : r
            );
            cur.onUpdateModel(mid, {
              segmentedRegions: nextRegions,
              faceSlotMap: applyRegionsToFaceSlotMap(nextRegions),
            });
            return;
          }
        }
      }

      // 2c) Smart Crease Fill (stops at 3D creases + CIE-Lab color boundaries!)
      if (cur.activeTool === 'paint' && cur.paintMode === 'face_bucket' && hit.faceIndex != null) {
        const nextMap = paintSmartCreaseFill(model, hit.faceIndex, cur.paintSlot, {
          maxCreaseAngleDeg: cur.smartFillAngleDeg,
          respectColors: true,
        });
        cur.onUpdateModel(mid, { faceSlotMap: nextMap });
        return;
      }

      cur.onSelectModel(mid);
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);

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
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      transform.detach();
      transform.dispose();
      controls.dispose();
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  // Reassign OrbitControls mouse buttons so left-drag paints smoothly in sphere_brush mode
  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;
    if (mode === 'prepare' && activeTool === 'paint' && paintMode === 'sphere_brush') {
      controls.mouseButtons = {
        LEFT: undefined as unknown as THREE.MOUSE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.ROTATE,
      };
    } else {
      controls.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.PAN,
      };
    }
    return () => {
      controls.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.PAN,
      };
    };
  }, [mode, activeTool, paintMode]);

  // OrcaSlicer-compatible keyboard shortcuts in Prepare mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const cur = latestRef.current;
      if (cur.mode !== 'prepare') return;

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) cur.onRedo?.();
        else cur.onUndo?.();
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        cur.onRedo?.();
        return;
      }
      if (mod && key === 'd') {
        const sel = cur.models.find((m) => m.id === cur.selectedModelId);
        if (sel) {
          e.preventDefault();
          cur.onDuplicateModel(sel.id);
        }
        return;
      }
      if (mod || e.altKey) return;

      if (e.key === 'Escape') {
        setActiveTool('none');
        return;
      }
      if (cur.activeTool === 'paint' && ['1', '2', '3', '4'].includes(e.key)) {
        setPaintSlot((Number(e.key) - 1) as 0 | 1 | 2 | 3);
        return;
      }

      const sel = cur.models.find((m) => m.id === cur.selectedModelId);
      if (key === 'a') {
        if (cur.models.length > 0) cur.onAutoArrange();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
        e.preventDefault();
        cur.onDeleteModel(sel.id);
        return;
      }
      if (!sel) return;

      if (key === 't') setActiveTool((prev) => (prev === 'move' ? 'none' : 'move'));
      else if (key === 'r') setActiveTool((prev) => (prev === 'rotate' ? 'none' : 'rotate'));
      else if (key === 's') setActiveTool((prev) => (prev === 'scale' ? 'none' : 'scale'));
      else if (key === 'f') setActiveTool((prev) => (prev === 'lay_on_face' ? 'none' : 'lay_on_face'));
      else if (key === 'c') {
        setCutZ(Number(((sel.dimensions[2] * sel.scale[2]) / 2).toFixed(1)));
        setActiveTool((prev) => (prev === 'cut' ? 'none' : 'cut'));
      } else if (key === 'k') {
        setActiveTool((prev) => (prev === 'connector' ? 'none' : 'connector'));
      } else if (key === 'n') {
        setActiveTool((prev) => (prev === 'paint' ? 'none' : 'paint'));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Sync 3D models, TransformControls gizmo attachment, and Z-Cut Plane
  useEffect(() => {
    const group = modelsGroupRef.current;
    const tower = towerMeshRef.current;
    const transform = transformRef.current;
    const cutPlane = cutPlaneRef.current;
    if (!group) return;

    transform?.detach();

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
    let selectedMesh: THREE.Mesh | null = null;

    for (const model of models) {
      if (!model.visible) continue;
      usedSlots.add(model.slotIndex);
      for (const b of model.colorBands) usedSlots.add(b.slotIndex);
      if (model.faceSlotMap) {
        Object.values(model.faceSlotMap).forEach((s) => usedSlots.add(s));
      }
      maxHeight = Math.max(maxHeight, model.dimensions[2] * model.scale[2]);

      const coloredGeo = buildColoredMeshGeometry(model, slots, colorViewMode);
      const isSel = model.id === selectedModelId;
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.42,
        metalness: 0.08,
        side: THREE.DoubleSide,
        shadowSide: THREE.FrontSide,
        emissive: new THREE.Color(0x000000),
        emissiveIntensity: 0,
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
      if (isSel) selectedMesh = mesh;
    }

    // OrcaSlicer-style thin green bounding outline around selected model (keeps dark filaments true-to-life!)
    let selectionHelper: THREE.Box3Helper | null = null;
    if (showSolidModels && mode === 'prepare' && selectedMesh && group.parent) {
      selectedMesh.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(selectedMesh);
      if (!box.isEmpty()) {
        // Convert world-space box back into printerRoot local Z-up coords
        const invParent = new THREE.Matrix4().copy(group.parent.matrixWorld).invert();
        box.applyMatrix4(invParent);
        selectionHelper = new THREE.Box3Helper(box, 0x00c978);
        const hMat = selectionHelper.material as THREE.LineBasicMaterial;
        hMat.transparent = true;
        hMat.opacity = 0.65;
        group.parent.add(selectionHelper);
      }
    }

    // Attach 3D Gizmo when Move / Rotate / Scale tool is active in Prepare mode
    if (
      transform &&
      showSolidModels &&
      mode === 'prepare' &&
      selectedMesh &&
      (activeTool === 'move' || activeTool === 'rotate' || activeTool === 'scale')
    ) {
      transform.setMode(activeTool === 'move' ? 'translate' : activeTool);
      transform.attach(selectedMesh);
    }

    // Show interactive Z-Cut Plane & custom connector preview pegs when Cut tool is active
    if (cutPlane) {
      const showCut = showSolidModels && mode === 'prepare' && activeTool === 'cut' && Boolean(selectedModel);
      cutPlane.visible = showCut;
      if (showCut && selectedModel) {
        cutPlane.position.set(selectedModel.position[0], selectedModel.position[1], cutZ);
      }
    }

    const markersGroup = cutMarkersGroupRef.current;
    if (markersGroup) {
      while (markersGroup.children.length > 0) {
        const ch = markersGroup.children[0] as THREE.Mesh;
        markersGroup.remove(ch);
        ch.geometry?.dispose();
        if (Array.isArray(ch.material)) ch.material.forEach((m) => m.dispose());
        else ch.material?.dispose();
      }
      if (
        showSolidModels &&
        mode === 'prepare' &&
        activeTool === 'cut' &&
        cutConnEnabled &&
        selectedModel &&
        selectedMesh &&
        customCutPoints.length > 0
      ) {
        selectedMesh.updateMatrixWorld(true);
        const radSegs = cutConnShape === 'hex' ? 6 : cutConnShape === 'square' ? 4 : 16;
        const rotOffset = cutConnShape === 'hex' ? Math.PI / 6 : cutConnShape === 'square' ? Math.PI / 4 : 0;
        const previewH = Math.max(2, cutConnDepth * 2);
        for (const [lx, ly] of customCutPoints) {
          const geo = new THREE.CylinderGeometry(cutConnDiam * 0.5, cutConnDiam * 0.5, previewH, radSegs);
          geo.rotateX(Math.PI / 2); // align cylinder axis to Z-up
          geo.rotateZ(rotOffset);
          const mat = new THREE.MeshStandardMaterial({
            color: 0x38bdf8,
            transparent: true,
            opacity: 0.78,
            roughness: 0.3,
          });
          const marker = new THREE.Mesh(geo, mat);
          const worldPt = new THREE.Vector3(lx, ly, cutZ / Math.max(0.01, selectedModel.scale[2]));
          selectedMesh.localToWorld(worldPt);
          if (group.parent) group.parent.worldToLocal(worldPt);
          marker.position.copy(worldPt);
          markersGroup.add(marker);
        }
      }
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

    return () => {
      if (selectionHelper && group.parent) {
        group.parent.remove(selectionHelper);
        selectionHelper.geometry.dispose();
        (selectionHelper.material as THREE.Material).dispose();
      }
    };
  }, [
    models,
    selectedModelId,
    selectedModel,
    slots,
    mode,
    sliceResult,
    flush,
    activeTool,
    cutZ,
    cutConnEnabled,
    customCutPoints,
    cutConnDiam,
    cutConnShape,
    cutConnDepth,
    colorViewMode,
  ]);

  // Sync sliced toolpath lines in Preview mode (works for BOTH built-in & real OrcaSlicer C++ G-code!)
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

  // Playback timer in Preview mode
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
    ctrl.target.set(0, 42, 0);
    if (preset === 'iso') cam.position.set(210, 195, 265);
    if (preset === 'top') cam.position.set(0, 320, 0.1);
    if (preset === 'front') cam.position.set(0, 55, 270);
    if (preset === 'right') cam.position.set(270, 55, 0);
    ctrl.update();
  };

  const currentLayerInfo =
    mode === 'preview' && sliceResult
      ? sliceResult.layers[Math.min(sliceResult.layers.length - 1, Math.max(0, previewLayer - 1))]
      : null;

  const selectedHeight = selectedModel ? Math.max(1, selectedModel.dimensions[2] * selectedModel.scale[2]) : 20;

  return (
    <div
      className="relative flex-1 min-w-0 h-full bg-[#181b20] overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer.files?.length > 0) {
          onDropFiles(e.dataTransfer.files);
        }
      }}
    >
      <div ref={mountRef} className="w-full h-full" />

      {isDragOver && (
        <div className="pointer-events-none absolute inset-4 rounded-xl border-2 border-dashed border-[#00c978] bg-[#00b36b]/15 flex items-center justify-center z-30">
          <div className="text-[16px] font-bold text-[#34d399] text-center px-4">
            Solte seu arquivo .GLB, .FBX, .STL, .OBJ ou .3MF na mesa 220×220 mm da AD5X
          </div>
        </div>
      )}

      {/* Top Toolbar + Contextual Tool Bar (flex-col stack — NEVER overlaps at any width) */}
      <div className="absolute top-3 inset-x-3 flex flex-col items-center gap-2 z-20 pointer-events-none">
        <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-1 bg-[#1e2127]/95 backdrop-blur-md border border-[#313642] rounded-lg px-2 py-1 shadow-xl max-w-full">
          <button
            id="btn-import-model"
            onClick={onImportModel}
            title="Importar GLB, FBX, STL, OBJ ou 3MF (ou arraste para a mesa)"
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
              <span className="hidden 2xl:inline">Modelos</span>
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

          <div className="w-px h-5 bg-[#313642] mx-0.5" />

          {mode === 'prepare' && (
            <>
              {(onUndo || onRedo) && (
                <>
                  <button
                    disabled={!canUndo}
                    title="Desfazer [Ctrl+Z]"
                    onClick={onUndo}
                    className="p-1.5 rounded text-[#cbd5e1] hover:bg-[#2a2f3a] disabled:opacity-35 cursor-pointer"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    disabled={!canRedo}
                    title="Refazer [Ctrl+Y]"
                    onClick={onRedo}
                    className="p-1.5 rounded text-[#cbd5e1] hover:bg-[#2a2f3a] disabled:opacity-35 cursor-pointer"
                  >
                    <Redo2 className="w-3.5 h-3.5" />
                  </button>
                  <div className="w-px h-5 bg-[#313642] mx-0.5" />
                </>
              )}

              {[
                { id: 'move' as const, label: 'Mover', icon: Move, title: 'Mover [T] (Gizmo 3D + valores)' },
                { id: 'rotate' as const, label: 'Girar', icon: RotateCw, title: 'Girar [R] (Gizmo 3D + graus)' },
                { id: 'scale' as const, label: 'Escala', icon: Maximize2, title: 'Escala [S] (Gizmo 3D + % / Altura mm)' },
                { id: 'lay_on_face' as const, label: 'Deitar Face', icon: SquareDashedBottom, title: 'Deitar Face [F] — clique numa face para apoiar na mesa' },
                { id: 'cut' as const, label: 'Cortar Z', icon: Scissors, title: 'Cortar Z [C] — dividir peça em Base + Topo' },
                { id: 'connector' as const, label: 'Conector', icon: Link2, title: 'Conector [K] — adicionar pino na face 3D, gerar cavilha ou solidificar casca' },
                { id: 'paint' as const, label: 'Pintura IFS', icon: Paintbrush, title: 'Pintura IFS [N] — pincel 3D, região IA, balde ou faixa Z' },
              ].map((tool) => {
                const Icon = tool.icon;
                const isAct = activeTool === tool.id;
                return (
                  <button
                    key={tool.id}
                    data-tool={tool.id}
                    disabled={!selectedModel}
                    title={tool.title}
                    onClick={() => {
                      if (tool.id === 'cut' && selectedModel) {
                        setCutZ(Number(((selectedModel.dimensions[2] * selectedModel.scale[2]) / 2).toFixed(1)));
                      }
                      setActiveTool(isAct ? 'none' : tool.id);
                    }}
                    className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] whitespace-nowrap transition-colors cursor-pointer disabled:opacity-35 ${
                      isAct
                        ? 'bg-[#00b36b] text-[#0c1410] font-semibold'
                        : 'text-[#cbd5e1] hover:bg-[#2a2f3a]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden">{tool.label}</span>
                  </button>
                );
              })}

              <div className="w-px h-5 bg-[#313642] mx-0.5" />

              {onToggleAutoSegment && (
                <button
                  id="btn-auto-segment"
                  onClick={onToggleAutoSegment}
                  title="Assistente Multicor / Auto-Segmentar IA / Foto de Referência (N-Cores)"
                  className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    autoSegmentOpen
                      ? 'bg-[#00b36b] text-[#0c1410]'
                      : 'bg-[#00b36b]/15 text-[#34d399] border border-[#00b36b]/40 hover:bg-[#00b36b]/25'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>Segmentar IA</span>
                </button>
              )}

              <button
                disabled={models.length === 0}
                title="Auto-Organizar todos os objetos na mesa 220×220 [A]"
                onClick={onAutoArrange}
                className="p-1.5 rounded text-[#38bdf8] hover:bg-[#2a2f3a] disabled:opacity-35 cursor-pointer"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
              <button
                disabled={!selectedModel}
                title="Centralizar objeto na mesa"
                onClick={() => selectedModel && onUpdateModel(selectedModel.id, { position: [0, 0, 0] })}
                className="p-1.5 rounded text-[#cbd5e1] hover:bg-[#2a2f3a] disabled:opacity-35 cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
              <button
                disabled={!selectedModel}
                title="Apoiar na mesa (Z=0)"
                onClick={() => {
                  if (!selectedModel) return;
                  const minZ = computeRotatedMinZ(
                    selectedModel.geometry,
                    selectedModel.rotation,
                    selectedModel.scale
                  );
                  onUpdateModel(selectedModel.id, {
                    position: [
                      selectedModel.position[0],
                      selectedModel.position[1],
                      Number((-minZ).toFixed(2)),
                    ],
                  });
                }}
                className="p-1.5 rounded text-[#cbd5e1] hover:bg-[#2a2f3a] disabled:opacity-35 cursor-pointer"
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
              </button>
              <button
                disabled={!selectedModel}
                title="Duplicar objeto [Ctrl+D]"
                onClick={() => selectedModel && onDuplicateModel(selectedModel.id)}
                className="p-1.5 rounded text-[#cbd5e1] hover:bg-[#2a2f3a] disabled:opacity-35 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              <button
                disabled={!selectedModel}
                title="Remover objeto [Delete]"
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

        {/* Floating Tool Contextual Bar (stacked directly under top toolbar) */}
        {mode === 'prepare' && selectedModel && activeTool !== 'none' && (
          <div
            data-context-bar={activeTool}
            className="pointer-events-auto bg-[#1e2127]/95 backdrop-blur-md border border-[#353b48] rounded-lg px-3 py-2 shadow-2xl max-w-full"
          >
            {activeTool === 'move' && (
              <div className="flex flex-wrap items-center justify-center gap-2.5 text-[12px]">
                <span className="text-[#00c978] font-semibold text-[11px]">Gizmo 3D + mm</span>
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
              <div className="flex flex-wrap items-center justify-center gap-2 text-[12px]">
                <span className="text-[#00c978] font-semibold text-[11px]">Rotação (°)</span>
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
                <div className="flex items-center gap-1 pl-1 border-l border-[#353b48]">
                  <button
                    onClick={() => {
                      const nextRot: [number, number, number] = [
                        selectedModel.rotation[0],
                        selectedModel.rotation[1],
                        selectedModel.rotation[2] - 90,
                      ];
                      onUpdateModel(selectedModel.id, { rotation: nextRot });
                    }}
                    className="px-2 py-0.5 rounded bg-[#252a36] hover:bg-[#323948] text-[#cbd5e1] text-[10px] font-mono-num cursor-pointer"
                    title="Girar -90° no eixo Z"
                  >
                    -90° Z
                  </button>
                  <button
                    onClick={() => {
                      const nextRot: [number, number, number] = [
                        selectedModel.rotation[0],
                        selectedModel.rotation[1],
                        selectedModel.rotation[2] + 90,
                      ];
                      onUpdateModel(selectedModel.id, { rotation: nextRot });
                    }}
                    className="px-2 py-0.5 rounded bg-[#252a36] hover:bg-[#323948] text-[#cbd5e1] text-[10px] font-mono-num cursor-pointer"
                    title="Girar +90° no eixo Z"
                  >
                    +90° Z
                  </button>
                  <button
                    onClick={() => {
                      const minZ = computeRotatedMinZ(selectedModel.geometry, [0, 0, 0], selectedModel.scale);
                      onUpdateModel(selectedModel.id, {
                        rotation: [0, 0, 0],
                        position: [selectedModel.position[0], selectedModel.position[1], Number((-minZ).toFixed(2))],
                      });
                    }}
                    className="px-2 py-0.5 rounded bg-[#252a36] hover:bg-[#323948] text-[#f87171] text-[10px] cursor-pointer"
                    title="Zerar rotação"
                  >
                    0°
                  </button>
                </div>
              </div>
            )}

            {activeTool === 'scale' && (
              <div className="flex flex-wrap items-center justify-center gap-2.5 text-[12px]">
                <span className="text-[#00c978] font-semibold text-[11px]">Escala</span>
                <label className="flex items-center gap-1 text-[11px] text-[#9aa3b2]">
                  <span>%</span>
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
                    className="w-16 bg-[#14161a] border border-[#353b48] rounded px-1.5 py-0.5 font-mono-num text-white"
                  />
                </label>
                <label className="flex items-center gap-1 text-[11px] text-[#9aa3b2]">
                  <span>Altura Z (mm)</span>
                  <input
                    aria-label="Altura Z (mm)"
                    type="number"
                    min={2}
                    max={220}
                    step={1}
                    value={Number((selectedModel.dimensions[2] * selectedModel.scale[2]).toFixed(1))}
                    onChange={(e) => {
                      const targetH = Math.max(2, Math.min(220, Number(e.target.value) || 20));
                      const baseH = Math.max(0.1, selectedModel.dimensions[2]);
                      const factor = Number((targetH / baseH).toFixed(3));
                      onUpdateModel(selectedModel.id, { scale: [factor, factor, factor] });
                    }}
                    className="w-16 bg-[#14161a] border border-[#353b48] rounded px-1.5 py-0.5 font-mono-num text-white"
                  />
                </label>
                <button
                  onClick={() => onUpdateModel(selectedModel.id, { scale: [1, 1, 1] })}
                  className="px-2 py-0.5 rounded bg-[#252a36] hover:bg-[#323948] text-[#cbd5e1] text-[10px] font-mono-num cursor-pointer"
                  title="Restaurar escala original 100%"
                >
                  100%
                </button>
                <span className="text-[11px] text-[#7c8596] font-mono-num">
                  {(selectedModel.dimensions[0] * selectedModel.scale[0]).toFixed(1)}×
                  {(selectedModel.dimensions[1] * selectedModel.scale[1]).toFixed(1)}×
                  {(selectedModel.dimensions[2] * selectedModel.scale[2]).toFixed(1)} mm
                </span>
              </div>
            )}

            {activeTool === 'lay_on_face' && (
              <div className="text-[11px] text-[#dbe1eb] flex flex-wrap items-center justify-between gap-2.5">
              <span>
                <b className="text-[#00c978]">Deitar na Face:</b> clique em qualquer face plana do modelo 3D para
                apoiá-la automaticamente na mesa PEI.
              </span>
              <button
                onClick={() => setActiveTool('none')}
                className="px-2 py-0.5 rounded bg-[#2a2f3a] text-white text-[11px] cursor-pointer"
              >
                Concluir
              </button>
            </div>
          )}

          {activeTool === 'cut' && (
            <div className="space-y-2 text-[12px] min-w-[290px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">Corte Plano Horizontal (Z)</span>
                <span className="font-mono-num text-[#34d399] text-[11px]">Z = {cutZ.toFixed(1)} mm</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={Math.max(1, selectedHeight - 0.5)}
                step={0.5}
                value={cutZ}
                onChange={(e) => setCutZ(Number(e.target.value))}
                className="w-full cursor-pointer"
              />

              <div className="border-t border-[#2d323e] pt-2 space-y-1.5 text-[11px]">
                <label className="flex items-center gap-2 text-[#e5e7eb] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cutConnEnabled}
                    onChange={(e) => setCutConnEnabled(e.target.checked)}
                    className="accent-[#00b36b]"
                  />
                  <span>Conectores de Montagem</span>
                </label>

                {cutConnEnabled && (
                  <div className="space-y-1.5 pl-4">
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        value={cutConnKind}
                        onChange={(e) => setCutConnKind(e.target.value as ConnectorKind)}
                        className="bg-[#14161a] border border-[#2d323e] rounded px-1.5 py-1 text-[10px] text-[#e5e7eb]"
                      >
                        <option value="dowel">Cavilha Solta</option>
                        <option value="plug">Pino Embutido</option>
                      </select>
                      <select
                        value={cutConnShape}
                        onChange={(e) => setCutConnShape(e.target.value as ConnectorShape)}
                        className="bg-[#14161a] border border-[#2d323e] rounded px-1.5 py-1 text-[10px] text-[#e5e7eb]"
                      >
                        <option value="hex">Hexagonal</option>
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
                          value={cutConnDiam}
                          onChange={(e) => setCutConnDiam(Math.max(2, Number(e.target.value) || 4.5))}
                          className="w-full bg-[#14161a] border border-[#2d323e] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span>Prof.</span>
                        <input
                          type="number"
                          min={1.5}
                          max={15}
                          step={0.5}
                          value={cutConnDepth}
                          onChange={(e) => setCutConnDepth(Math.max(1.5, Number(e.target.value) || 4))}
                          className="w-full bg-[#14161a] border border-[#2d323e] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span>Folga</span>
                        <input
                          type="number"
                          min={0}
                          max={0.8}
                          step={0.05}
                          value={cutConnTol}
                          onChange={(e) => setCutConnTol(Math.max(0, Number(e.target.value) || 0))}
                          className="w-full bg-[#14161a] border border-[#2d323e] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span>Pinos</span>
                        <input
                          type="number"
                          min={1}
                          max={8}
                          step={1}
                          value={cutConnCount}
                          onChange={(e) => setCutConnCount(Math.max(1, Math.min(8, Math.round(Number(e.target.value) || 2))))}
                          className="w-full bg-[#14161a] border border-[#2d323e] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                        />
                      </label>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-[#7dd3fc]">
                      <span>
                        {customCutPoints.length > 0
                          ? `${customCutPoints.length} ponto(s) manual(is) no plano`
                          : 'Clique no plano verde p/ posicionar pinos'}
                      </span>
                      {customCutPoints.length > 0 && (
                        <button
                          onClick={() => setCustomCutPoints([])}
                          className="px-1.5 py-0.5 rounded bg-[#2a2f3a] hover:bg-[#353c4a] text-[#e5e7eb] text-[10px] cursor-pointer"
                        >
                          Limpar (Auto)
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setActiveTool('none')}
                  className="px-2.5 py-1 rounded bg-[#2a2f3a] text-[#cbd5e1] text-[11px] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  onClick={() => {
                    const connOpts: ConnectorOptions | undefined = cutConnEnabled
                      ? {
                          enabled: true,
                          kind: cutConnKind,
                          shape: cutConnShape,
                          diameterMm: cutConnDiam,
                          depthMm: cutConnDepth,
                          toleranceMm: cutConnTol,
                          countPerCut: cutConnCount,
                          customPoints: customCutPoints.length > 0 ? customCutPoints : undefined,
                        }
                      : undefined;
                    onCutModelAtZ(selectedModel.id, cutZ, connOpts);
                    setCustomCutPoints([]);
                    setActiveTool('none');
                  }}
                  className="px-3 py-1 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] font-semibold text-[11px] cursor-pointer"
                >
                  Executar Corte (Base + Topo)
                </button>
              </div>
            </div>
          )}

          {activeTool === 'connector' && (
            <div className="space-y-2 text-[11px] min-w-[280px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">Conectores &amp; Solidificação</span>
                <span className="text-[10px] text-[#7dd3fc]">Clique na face 3D p/ pino</span>
              </div>
              <div className="grid grid-cols-4 gap-1.5 text-[10px] text-[#9aa3b2]">
                <label className="space-y-0.5 col-span-1">
                  <span>Formato</span>
                  <select
                    value={manualConnShape}
                    onChange={(e) => setManualConnShape(e.target.value as ConnectorShape)}
                    className="w-full bg-[#14161a] border border-[#2d323e] rounded px-1 py-0.5 text-[#e5e7eb]"
                  >
                    <option value="hex">Hex</option>
                    <option value="cylinder">Cil</option>
                    <option value="square">Quad</option>
                  </select>
                </label>
                <label className="space-y-0.5">
                  <span>Ø mm</span>
                  <input
                    type="number"
                    min={2}
                    max={12}
                    step={0.5}
                    value={manualConnDiam}
                    onChange={(e) => setManualConnDiam(Math.max(2, Number(e.target.value) || 4.5))}
                    className="w-full bg-[#14161a] border border-[#2d323e] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                  />
                </label>
                <label className="space-y-0.5">
                  <span>Alt./Prof.</span>
                  <input
                    type="number"
                    min={1.5}
                    max={15}
                    step={0.5}
                    value={manualConnHeight}
                    onChange={(e) => setManualConnHeight(Math.max(1.5, Number(e.target.value) || 4))}
                    className="w-full bg-[#14161a] border border-[#2d323e] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                  />
                </label>
                <label className="space-y-0.5">
                  <span>Folga</span>
                  <input
                    type="number"
                    min={0}
                    max={0.8}
                    step={0.05}
                    value={manualConnTol}
                    onChange={(e) => setManualConnTol(Math.max(0, Number(e.target.value) || 0))}
                    className="w-full bg-[#14161a] border border-[#2d323e] rounded px-1 py-0.5 text-[#e5e7eb] font-mono-num"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                {onSpawnDowelPin && (
                  <button
                    onClick={() =>
                      onSpawnDowelPin({
                        shape: manualConnShape,
                        diameterMm: manualConnDiam,
                        depthMm: manualConnHeight,
                        toleranceMm: manualConnTol,
                      })
                    }
                    className="px-2.5 py-1 rounded bg-[#1d2838] hover:bg-[#263449] border border-[#38bdf8]/40 text-[#7dd3fc] text-[10px] font-semibold cursor-pointer"
                  >
                    Gerar Cavilha Avulsa
                  </button>
                )}
                {onSolidifyModel && (
                  <button
                    onClick={() => onSolidifyModel(selectedModel.id)}
                    className="px-2.5 py-1 rounded bg-[#00b36b]/20 hover:bg-[#00b36b]/30 border border-[#00b36b]/40 text-[#34d399] text-[10px] font-semibold cursor-pointer"
                  >
                    Solidificar Casca Aberta
                  </button>
                )}
                <button
                  onClick={() => setActiveTool('none')}
                  className="px-2.5 py-1 rounded bg-[#2a2f3a] text-white text-[10px] cursor-pointer"
                >
                  Concluir
                </button>
              </div>
            </div>
          )}

          {activeTool === 'paint' && (
            <div className="space-y-2 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-white text-[11px]">Ajuste Fino & Pintura IFS</span>
                <div className="flex flex-wrap gap-1 bg-[#14161a] p-0.5 rounded border border-[#2d323e] text-[10px]">
                  {[
                    { id: 'sphere_brush' as const, label: 'Pincel 3D' },
                    { id: 'region_fill' as const, label: 'Região IA' },
                    { id: 'face_bucket' as const, label: 'Smart Fill' },
                    { id: 'height_band' as const, label: 'Faixa Z' },
                  ].map((pm) => (
                    <button
                      key={pm.id}
                      onClick={() => setPaintMode(pm.id)}
                      className={`px-2 py-0.5 rounded cursor-pointer ${
                        paintMode === pm.id ? 'bg-[#00b36b] text-[#0c1410] font-bold' : 'text-[#9aa3b2]'
                      }`}
                    >
                      {pm.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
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
                {selectedModel.faceSlotMap && (
                  <button
                    onClick={() =>
                      onUpdateModel(selectedModel.id, { faceSlotMap: undefined, segmentedRegions: undefined })
                    }
                    className="ml-auto px-2 py-1 rounded bg-[#2a2f3a] text-[#f87171] text-[10px] shrink-0 cursor-pointer"
                  >
                    Limpar Pintura
                  </button>
                )}
              </div>

              {paintMode === 'sphere_brush' && (
                <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-[#9aa3b2]">
                  <span className="shrink-0">Raio do Pincel: <strong className="text-[#34d399] font-mono-num">{brushRadiusMm} mm</strong></span>
                  <input
                    type="range"
                    min={1.5}
                    max={20}
                    step={0.5}
                    value={brushRadiusMm}
                    onChange={(e) => setBrushRadiusMm(Number(e.target.value))}
                    className="flex-1 min-w-[100px] accent-[#00b36b]"
                  />
                  <span className="text-[10px] shrink-0">Arraste p/ pintar • Botão direito gira • 1–4 troca cor</span>
                </div>
              )}

              {paintMode === 'region_fill' && (
                <div className="text-[11px] text-[#9aa3b2]">
                  Clique em qualquer parte segmentada pela IA no modelo 3D para repintar a parte inteira com o Canal {paintSlot + 1}.
                </div>
              )}

              {paintMode === 'face_bucket' && (
                <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-[#9aa3b2]">
                  <span className="shrink-0">
                    Ângulo de Vinco: <strong className="text-[#34d399] font-mono-num">{smartFillAngleDeg}°</strong>
                  </span>
                  <input
                    type="range"
                    min={12}
                    max={55}
                    step={1}
                    value={smartFillAngleDeg}
                    onChange={(e) => setSmartFillAngleDeg(Number(e.target.value))}
                    className="flex-1 min-w-[90px] accent-[#00b36b]"
                  />
                  <span className="text-[10px] shrink-0">Preenche até vinco 3D / cor (C{paintSlot + 1})</span>
                </div>
              )}

              {paintMode === 'height_band' && (
                <div className="flex flex-wrap items-center gap-2">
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
                    + Faixa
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
              )}
            </div>
          )}
        </div>
      )}
      </div>

      {/* Optional Overlay Panel */}
      {children}

      {/* Preview Mode Vertical Layer Slider (Right) */}
      {mode === 'preview' && sliceResult && (
        <div className="absolute right-3 top-16 bottom-20 w-14 bg-[#1e2127]/92 backdrop-blur border border-[#313642] rounded-lg flex flex-col items-center py-2.5 z-10">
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
      )}

      {/* Unified Bottom Bar: Camera Controls + Model Dimensions / Preview Playback (NEVER overlaps) */}
      <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 z-10 pointer-events-none">
        <div
          data-testid="camera-controls-bar"
          className="pointer-events-auto flex flex-wrap items-center gap-2 max-w-full"
        >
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

          {mode === 'prepare' && selectedModel && (
            <div className="max-w-full truncate bg-[#1e2127]/90 backdrop-blur border border-[#313642] rounded-md px-2.5 py-1 text-[11px] font-mono-num text-[#cbd5e1]">
              <span className="text-[#00c978] font-semibold mr-2">{selectedModel.name}</span>
              {(selectedModel.dimensions[0] * selectedModel.scale[0]).toFixed(1)} ×{' '}
              {(selectedModel.dimensions[1] * selectedModel.scale[1]).toFixed(1)} ×{' '}
              {(selectedModel.dimensions[2] * selectedModel.scale[2]).toFixed(1)} mm
              <span className="text-[#6c7586] ml-2">({selectedModel.triangleCount.toLocaleString()} tris)</span>
            </div>
          )}
        </div>

        {mode === 'preview' && sliceResult && (
          <div
            data-testid="preview-playback-bar"
            className="pointer-events-auto flex items-center gap-3 bg-[#1e2127]/95 backdrop-blur border border-[#313642] rounded-lg px-3 py-1.5 shadow-xl min-w-[260px] flex-1 max-w-md"
          >
            <button
              onClick={() => setIsPlaying((p) => !p)}
              className="w-7 h-7 rounded bg-[#00b36b] hover:bg-[#00c978] text-[#0c1410] flex items-center justify-center cursor-pointer shrink-0"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            </button>
            <div className="flex-1 flex flex-col gap-0.5 min-w-0">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#9aa3b2] truncate">
                  Camada {previewLayer} •{' '}
                  <b className="text-[#34d399]">
                    {sliceResult.engineUsed === 'orca_cli' ? 'Orca C++ Embutido' : 'Motor Nativo'}
                  </b>
                </span>
                {currentLayerInfo?.calibrationNote && (
                  <span className="px-1.5 py-0.5 rounded bg-[#f59e0b]/20 text-[#fbbf24] font-mono-num text-[10px] shrink-0">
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
        )}
      </div>
    </div>
  );
}

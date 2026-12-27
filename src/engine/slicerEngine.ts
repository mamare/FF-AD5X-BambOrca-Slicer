import * as THREE from 'three';
import { AD5X_SPECS, BUILD_PLATES, validateIfsCompatibility } from '../data/ad5xPresets';
import type {
  BuildPlateType,
  FirmwareMode,
  FlushSettings,
  IfsSlot,
  NozzleSize,
  ProcessSettings,
  SceneModel,
  SlicedLayer,
  SliceResult,
  ToolpathSegment,
} from '../types/slicer';

interface Seg2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  slotIndex?: 0 | 1 | 2 | 3;
}

const FILAMENT_AREA_MM2 = Math.PI * (1.75 / 2) ** 2; // ~2.40528 mm²

function resolveSlotForHeight(model: SceneModel, localZ: number): 0 | 1 | 2 | 3 {
  if (model.colorBands.length > 0) {
    for (const band of model.colorBands) {
      if (localZ >= band.minZ && localZ <= band.maxZ) {
        return band.slotIndex;
      }
    }
  }
  return model.slotIndex;
}

/**
 * Extracts transformed triangles in printer bed coordinates (0..220, 0..220, 0..220).
 */
function extractWorldTriangles(model: SceneModel): {
  triangles: Float32Array;
  minZ: number;
  maxZ: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  const posAttr = model.geometry.attributes.position;
  const count = posAttr.count;
  const out = new Float32Array(count * 3);

  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      THREE.MathUtils.degToRad(model.rotation[0]),
      THREE.MathUtils.degToRad(model.rotation[1]),
      THREE.MathUtils.degToRad(model.rotation[2]),
      'XYZ'
    )
  );
  // Printer bed center (0,0) in scene maps to (110,110) in G-code bed coordinates
  const pos = new THREE.Vector3(
    model.position[0] + AD5X_SPECS.bedX / 2,
    model.position[1] + AD5X_SPECS.bedY / 2,
    model.position[2]
  );
  const scl = new THREE.Vector3(model.scale[0], model.scale[1], model.scale[2]);
  matrix.compose(pos, quat, scl);

  const v = new THREE.Vector3();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(matrix);
    out[i * 3] = v.x;
    out[i * 3 + 1] = v.y;
    out[i * 3 + 2] = v.z;
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;
  }

  return { triangles: out, minZ, maxZ, minX, maxX, minY, maxY };
}

/**
 * Intersects all triangles with horizontal plane z = planeZ, returning 2D perimeter segments.
 */
function sliceTrianglesAtZ(
  triangles: Float32Array,
  planeZ: number,
  faceSlotMap?: Record<number, 0 | 1 | 2 | 3>,
  fallbackSlot: 0 | 1 | 2 | 3 = 0
): Seg2D[] {
  const segs: Seg2D[] = [];
  const triCount = Math.floor(triangles.length / 9);
  const eps = 1e-5;

  for (let t = 0; t < triCount; t++) {
    const base = t * 9;
    const x0 = triangles[base];
    const y0 = triangles[base + 1];
    const z0 = triangles[base + 2];
    const x1 = triangles[base + 3];
    const y1 = triangles[base + 4];
    const z1 = triangles[base + 5];
    const x2 = triangles[base + 6];
    const y2 = triangles[base + 7];
    const z2 = triangles[base + 8];

    const zMin = Math.min(z0, z1, z2);
    const zMax = Math.max(z0, z1, z2);
    if (planeZ < zMin - eps || planeZ > zMax + eps || Math.abs(zMax - zMin) < eps) {
      continue;
    }

    const pts: Array<[number, number]> = [];
    const edges: Array<[number, number, number, number, number, number]> = [
      [x0, y0, z0, x1, y1, z1],
      [x1, y1, z1, x2, y2, z2],
      [x2, y2, z2, x0, y0, z0],
    ];

    for (const [ax, ay, az, bx, by, bz] of edges) {
      if ((az <= planeZ && bz > planeZ) || (bz <= planeZ && az > planeZ)) {
        const ratio = (planeZ - az) / (bz - az);
        pts.push([ax + ratio * (bx - ax), ay + ratio * (by - ay)]);
      }
    }

    if (pts.length >= 2) {
      const dx = pts[1][0] - pts[0][0];
      const dy = pts[1][1] - pts[0][1];
      if (dx * dx + dy * dy > 1e-4) {
        const slot =
          faceSlotMap && faceSlotMap[t] !== undefined ? faceSlotMap[t] : fallbackSlot;
        segs.push({
          x1: pts[0][0],
          y1: pts[0][1],
          x2: pts[1][0],
          y2: pts[1][1],
          slotIndex: slot,
        });
      }
    }
  }
  return segs;
}

/**
 * Generates clipped scanline infill segments inside 2D slice contour segments using even-odd parity.
 */
function generateClippedInfill(
  contour: Seg2D[],
  spacing: number,
  angleRad: number,
  gyroidWave: boolean,
  inset: number
): Seg2D[] {
  if (contour.length < 3 || spacing <= 0) return [];
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);

  // Rotate contour into scanline space
  let minY = Infinity;
  let maxY = -Infinity;
  const rotSegs = contour.map((s) => {
    const rx1 = s.x1 * cosA + s.y1 * sinA;
    const ry1 = -s.x1 * sinA + s.y1 * cosA;
    const rx2 = s.x2 * cosA + s.y2 * sinA;
    const ry2 = -s.x2 * sinA + s.y2 * cosA;
    if (ry1 < minY) minY = ry1;
    if (ry1 > maxY) maxY = ry1;
    if (ry2 < minY) minY = ry2;
    if (ry2 > maxY) maxY = ry2;
    return { x1: rx1, y1: ry1, x2: rx2, y2: ry2 };
  });

  const out: Seg2D[] = [];
  let rowIdx = 0;
  for (let y = minY + spacing * 0.5; y < maxY; y += spacing) {
    const xs: number[] = [];
    for (const s of rotSegs) {
      if ((s.y1 <= y && s.y2 > y) || (s.y2 <= y && s.y1 > y)) {
        const t = (y - s.y1) / (s.y2 - s.y1);
        xs.push(s.x1 + t * (s.x2 - s.x1));
      }
    }
    xs.sort((a, b) => a - b);

    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xa = xs[i] + inset;
      const xb = xs[i + 1] - inset;
      if (xb - xa < 0.8) continue;

      if (gyroidWave && xb - xa > 4) {
        const waveStep = 3.2;
        const amp = Math.min(spacing * 0.28, 1.1);
        let prevX = xa;
        let prevY = y + Math.sin(xa * 0.45 + rowIdx) * amp;
        for (let cx = xa + waveStep; cx <= xb; cx += waveStep) {
          const nx = Math.min(cx, xb);
          const ny = y + Math.sin(nx * 0.45 + rowIdx) * amp;
          out.push({
            x1: prevX * cosA - prevY * sinA,
            y1: prevX * sinA + prevY * cosA,
            x2: nx * cosA - ny * sinA,
            y2: nx * sinA + ny * cosA,
          });
          prevX = nx;
          prevY = ny;
        }
      } else {
        const xStart = rowIdx % 2 === 0 ? xa : xb;
        const xEnd = rowIdx % 2 === 0 ? xb : xa;
        out.push({
          x1: xStart * cosA - y * sinA,
          y1: xStart * sinA + y * cosA,
          x2: xEnd * cosA - y * sinA,
          y2: xEnd * sinA + y * cosA,
        });
      }
    }
    rowIdx++;
  }
  return out;
}

/** Generates inset wall loops by scaling contour toward local centroid. */
function generateInsetWall(contour: Seg2D[], insetMm: number): Seg2D[] {
  if (contour.length === 0) return [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of contour) {
    if (s.x1 < minX) minX = s.x1;
    if (s.x1 > maxX) maxX = s.x1;
    if (s.y1 < minY) minY = s.y1;
    if (s.y1 > maxY) maxY = s.y1;
  }
  const w = maxX - minX;
  const d = maxY - minY;
  if (w < insetMm * 3 || d < insetMm * 3) return [];
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const sx = Math.max(0.2, (w - insetMm * 2) / w);
  const sy = Math.max(0.2, (d - insetMm * 2) / d);

  return contour.map((s) => ({
    x1: cx + (s.x1 - cx) * sx,
    y1: cy + (s.y1 - cy) * sy,
    x2: cx + (s.x2 - cx) * sx,
    y2: cy + (s.y2 - cy) * sy,
  }));
}

function segmentLength(s: Seg2D): number {
  return Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
}

function calcExtrusionMm(lenMm: number, lineWidth: number, layerHeight: number, flowRatio: number): number {
  const volMm3 = lenMm * lineWidth * layerHeight * flowRatio;
  return volMm3 / FILAMENT_AREA_MM2;
}

export function slicePlate(options: {
  models: SceneModel[];
  slots: IfsSlot[];
  process: ProcessSettings;
  flush: FlushSettings;
  nozzleSize: NozzleSize;
  plateType: BuildPlateType;
  firmwareMode: FirmwareMode;
}): SliceResult {
  const { models, slots, process, flush, nozzleSize, plateType, firmwareMode } = options;
  const visibleModels = models.filter((m) => m.visible);

  if (visibleModels.length === 0) {
    throw new Error('Nenhum modelo visível na mesa 220×220 mm da Flashforge AD5X.');
  }

  const extracted = visibleModels.map((model) => ({
    model,
    ...extractWorldTriangles(model),
  }));

  const plateMeta = BUILD_PLATES[plateType];
  const globalMaxZ = Math.min(AD5X_SPECS.bedZ, Math.max(...extracted.map((e) => e.maxZ)));
  const globalMinX = Math.min(...extracted.map((e) => e.minX));
  const globalMaxX = Math.max(...extracted.map((e) => e.maxX));
  const globalMinY = Math.min(...extracted.map((e) => e.minY));
  const globalMaxY = Math.max(...extracted.map((e) => e.maxY));

  const layerHeights: number[] = [];
  const layerZs: number[] = [];
  let curZ = process.firstLayerHeight;
  layerHeights.push(process.firstLayerHeight);
  layerZs.push(curZ);

  const maxLayersCap = 450; // Keeps real-time desktop UI instant even at 0.12mm
  let stepH = Math.max(0.08, process.layerHeight);
  if ((globalMaxZ - curZ) / stepH > maxLayersCap) {
    stepH = (globalMaxZ - curZ) / maxLayersCap;
  }

  while (curZ + stepH * 0.5 < globalMaxZ) {
    const adaptiveFactor =
      process.adaptiveLayerHeight && curZ > globalMaxZ * 0.65 ? 0.78 : 1.0;
    const h = Number((stepH * adaptiveFactor).toFixed(3));
    curZ = Number((curZ + h).toFixed(3));
    if (curZ > globalMaxZ + 0.05) break;
    layerHeights.push(h);
    layerZs.push(curZ);
  }

  const layers: SlicedLayer[] = [];
  const usedSlotSet = new Set<number>();
  const perSlotFilamentMm: [number, number, number, number] = [0, 0, 0, 0];
  let modelFilamentMm = 0;
  let primeTowerFilamentMm = 0;
  let purgeVolumeMm3 = 0;
  let baselineStockPurgeMm3 = 0;
  let filamentChanges = 0;
  let estimatedTimeSeconds = process.levelingBeforePrint ? 95 : 35;

  // Determine first used slot
  let activeSlot: 0 | 1 | 2 | 3 = resolveSlotForHeight(visibleModels[0], 0.1);
  usedSlotSet.add(activeSlot);

  // Check if multi-color across the whole plate (object slots, Z bands, OR faceSlotMap painting/AI segmentation)
  const allCandidateSlots = new Set<number>();
  for (const m of visibleModels) {
    allCandidateSlots.add(m.slotIndex);
    for (const b of m.colorBands) allCandidateSlots.add(b.slotIndex);
    if (m.faceSlotMap) {
      for (const s of Object.values(m.faceSlotMap)) allCandidateSlots.add(s);
    }
  }
  const isMultiColor = allCandidateSlots.size > 1;

  // G-code buffer
  const gcodeLines: string[] = [];
  const primarySlot = slots[activeSlot] ?? slots[0];
  const targetBedTemp = Math.max(0, Math.min(AD5X_SPECS.maxBedTemp, primarySlot.bedTemp + plateMeta.bedOffsetC));

  gcodeLines.push('; ======================================================================');
  gcodeLines.push('; Generated by FF-AD5X BambOrca Slicer v1.0.0 (Open-Source MIT)');
  gcodeLines.push(`; Printer: Flashforge AD5X (CoreXY 220x220x220) | Nozzle: ${nozzleSize}mm`);
  gcodeLines.push(`; Firmware Mode: ${firmwareMode === 'stock' ? 'Official Stock IFS' : 'Z-Mod Klipper + QuickSwap-5X'}`);
  gcodeLines.push(`; Build Plate: ${plateMeta.label} | Layer Height: ${process.layerHeight}mm`);
  gcodeLines.push(`; Multi-Color IFS: ${isMultiColor ? 'ENABLED (4-Channel)' : 'Single-Channel'}`);
  gcodeLines.push(`; Anti-Poop Flush Multiplier: ${flush.multiplier.toFixed(2)} | Flush Into Infill: ${flush.flushIntoInfill}`);
  gcodeLines.push('; ======================================================================');
  gcodeLines.push('');

  if (firmwareMode === 'stock') {
    gcodeLines.push('; --- Flashforge AD5X Stock Start G-code ---');
    gcodeLines.push('M140 S' + targetBedTemp + ' ; Aquecer mesa');
    gcodeLines.push('M104 S' + primarySlot.firstLayerNozzleTemp + ' ; Pre-aquecer bico');
    gcodeLines.push('G90 ; Coordenadas absolutas');
    gcodeLines.push('M83 ; Extrusao relativa');
    gcodeLines.push('G28 ; Home XYZ CoreXY');
    gcodeLines.push('M190 S' + targetBedTemp + ' ; Aguardar mesa');
    gcodeLines.push('M109 S' + primarySlot.firstLayerNozzleTemp + ' ; Aguardar bico');
    gcodeLines.push(`T${activeSlot} ; Selecionar canal IFS ${activeSlot + 1} (${primarySlot.material})`);
    gcodeLines.push('G1 X10 Y10 Z0.3 F12000 ; Linha de purga frontal AD5X');
    gcodeLines.push('G1 X100 Y10 E12.0 F1500');
    gcodeLines.push('G92 E0');
  } else {
    gcodeLines.push('; --- Flashforge AD5X Z-Mod Klipper + QuickSwap-5X Start G-code ---');
    gcodeLines.push(
      `START_PRINT EXTRUDER_TEMP=${primarySlot.firstLayerNozzleTemp} BED_TEMP=${targetBedTemp}`
    );
    gcodeLines.push(`SET_PRINT_STATS_INFO TOTAL_LAYER=${layerZs.length}`);
    if (process.enableKamp) {
      gcodeLines.push('BED_MESH_CALIBRATE ADAPTIVE=1 ; KAMP malha adaptativa na area da peca');
    }
    gcodeLines.push(`SET_PRESSURE_ADVANCE ADVANCE=${primarySlot.pressureAdvance.toFixed(4)}`);
    gcodeLines.push(`M204 S${process.normalAccel}`);
    gcodeLines.push(`COLOR INDEX=${activeSlot} ; Canal IFS inicial ${activeSlot + 1}`);
    gcodeLines.push('M83');
  }
  gcodeLines.push('');

  const towerX = Math.max(20, Math.min(AD5X_SPECS.bedX - 20, flush.primeTowerX));
  const towerY = Math.max(20, Math.min(AD5X_SPECS.bedY - 20, flush.primeTowerY));
  const towerHalf = flush.primeTowerWidth / 2;

  let lastCalibBand = -1;
  let lastHeadX = 100;
  let lastHeadY = 10;

  for (let li = 0; li < layerZs.length; li++) {
    const z = layerZs[li];
    const lh = layerHeights[li];
    const slicePlaneZ = Math.max(0.05, z - lh * 0.5);
    const layerSegments: ToolpathSegment[] = [];
    const layerSlotSet = new Set<number>();
    let calibrationNote: string | undefined;

    gcodeLines.push(`;LAYER_CHANGE`);
    gcodeLines.push(`;Z:${z.toFixed(3)}`);
    gcodeLines.push(`;HEIGHT:${lh.toFixed(3)}`);
    if (firmwareMode === 'zmod_quickswap') {
      gcodeLines.push(`SET_PRINT_STATS_INFO CURRENT_LAYER=${li + 1}`);
    }
    gcodeLines.push(`G1 Z${z.toFixed(3)} F${Math.round(process.travelSpeed * 30)}`);

    // First-layer fan off, ramp up afterwards
    if (li === 0) {
      gcodeLines.push('M106 S0 ; Fan desligada na 1a camada');
    } else if (li === 2) {
      const fanPwm = Math.round((primarySlot.coolingPercent / 100) * 255);
      gcodeLines.push(`M106 S${fanPwm} ; Ventilacao de peca ${primarySlot.coolingPercent}%`);
    }

    // Calibration injection per Z band
    let speedMultiplier = 1.0;
    let flowMultiplier = 1.0;
    let activeRetractLen = primarySlot.retractionLength;

    const calibModel = visibleModels.find((m) => m.isCalibration && m.calibrationMeta);
    if (calibModel?.calibrationMeta) {
      const meta = calibModel.calibrationMeta;
      const bandIdx = Math.max(0, Math.floor(Math.max(0, z - 1.4) / meta.bandHeightMm));
      const direction = meta.endValue >= meta.startValue ? 1 : -1;
      const stepAbs = Math.abs(meta.stepValue);
      const rawVal = meta.startValue + direction * bandIdx * stepAbs;
      const clampedVal =
        direction > 0
          ? Math.min(meta.endValue, rawVal)
          : Math.max(meta.endValue, rawVal);

      if (meta.type === 'temp_tower') {
        calibrationNote = `Temp: ${Math.round(clampedVal)}°C`;
        if (bandIdx !== lastCalibBand) {
          gcodeLines.push(`M104 S${Math.round(clampedVal)} ; Calibracao Torre Temp Faixa ${bandIdx + 1}`);
          lastCalibBand = bandIdx;
        }
      } else if (meta.type === 'pressure_advance') {
        calibrationNote = `PA K=${clampedVal.toFixed(3)}`;
        if (bandIdx !== lastCalibBand) {
          gcodeLines.push(
            `SET_PRESSURE_ADVANCE ADVANCE=${clampedVal.toFixed(4)} ; Calibracao PA AD5X (M900 K${clampedVal.toFixed(3)})`
          );
          lastCalibBand = bandIdx;
        }
      } else if (meta.type === 'retraction') {
        activeRetractLen = clampedVal;
        calibrationNote = `Retracao: ${clampedVal.toFixed(2)}mm`;
        if (bandIdx !== lastCalibBand) {
          gcodeLines.push(`; Calibracao Retracao Faixa ${bandIdx + 1}: ${clampedVal.toFixed(2)}mm`);
          lastCalibBand = bandIdx;
        }
      } else if (meta.type === 'max_volumetric') {
        const targetSpeed = clampedVal / Math.max(0.02, process.lineWidth * lh);
        speedMultiplier = Math.max(0.25, Math.min(2.5, targetSpeed / Math.max(40, process.outerWallSpeed)));
        calibrationNote = `MVS: ${clampedVal.toFixed(1)} mm³/s`;
        if (bandIdx !== lastCalibBand) {
          gcodeLines.push(`; Calibracao Fluxo Volumetrico: ${clampedVal.toFixed(1)} mm3/s (~${Math.round(targetSpeed)} mm/s)`);
          lastCalibBand = bandIdx;
        }
      } else if (meta.type === 'vfa_tolerance') {
        speedMultiplier = Math.max(0.25, Math.min(2.0, clampedVal / Math.max(40, process.outerWallSpeed)));
        calibrationNote = `VFA: ${Math.round(clampedVal)} mm/s`;
        if (bandIdx !== lastCalibBand) {
          gcodeLines.push(`; Calibracao VFA Velocidade: ${Math.round(clampedVal)} mm/s`);
          lastCalibBand = bandIdx;
        }
      } else if (meta.type === 'flow_pass1' || meta.type === 'flow_pass2') {
        const deltaPct = meta.type === 'flow_pass1' ? -20 + (li % 9) * 5 : -9 + (li % 9) * 1;
        flowMultiplier = 1 + deltaPct / 100;
        calibrationNote = `Fluxo: ${deltaPct >= 0 ? '+' : ''}${deltaPct}%`;
        if (li === 0) {
          gcodeLines.push(`M221 S${Math.round(flowMultiplier * 100)} ; Fluxo calibracao`);
        }
      } else if (meta.type === 'ifs_flush') {
        calibrationNote = `Purga IFS: ${Math.round(clampedVal)} mm³`;
      }
    }

    // Brim / Skirt on layer 0
    if (li === 0 && process.brimType !== 'none') {
      const margin = process.brimType === 'skirt' ? 6 : 2;
      const loops = process.brimType === 'skirt' ? 2 : Math.max(2, Math.round(process.brimWidth / process.lineWidth / 2));
      for (let b = 0; b < loops; b++) {
        const pad = margin + b * process.lineWidth * 1.6;
        const bx0 = Math.max(4, globalMinX - pad);
        const bx1 = Math.min(AD5X_SPECS.bedX - 4, globalMaxX + pad);
        const by0 = Math.max(4, globalMinY - pad);
        const by1 = Math.min(AD5X_SPECS.bedY - 4, globalMaxY + pad);
        const rect: Seg2D[] = [
          { x1: bx0, y1: by0, x2: bx1, y2: by0 },
          { x1: bx1, y1: by0, x2: bx1, y2: by1 },
          { x1: bx1, y1: by1, x2: bx0, y2: by1 },
          { x1: bx0, y1: by1, x2: bx0, y2: by0 },
        ];
        for (const seg of rect) {
          const len = segmentLength(seg);
          const e = calcExtrusionMm(len, process.lineWidth, lh, primarySlot.flowRatio);
          layerSegments.push({
            ...seg,
            z,
            lineType: 'brim',
            slotIndex: activeSlot,
            speedMmS: 50,
            extrusionMm: e,
          });
          modelFilamentMm += e;
          perSlotFilamentMm[activeSlot] += e;
        }
      }
    }

    // Slice each visible model on this Z plane
    for (const item of extracted) {
      if (slicePlaneZ < item.minZ || slicePlaneZ > item.maxZ) continue;
      const localZ = slicePlaneZ - item.minZ;
      const fallbackSlot = resolveSlotForHeight(item.model, localZ);
      const contour = sliceTrianglesAtZ(
        item.triangles,
        slicePlaneZ,
        item.model.faceSlotMap,
        fallbackSlot
      );
      if (contour.length === 0) continue;

      // Group contour segments by resolved IFS slot (activeSlot first to minimize filament swaps!)
      const colorGroups = new Map<0 | 1 | 2 | 3, Seg2D[]>();
      for (const seg of contour) {
        const s = seg.slotIndex ?? fallbackSlot;
        let grp = colorGroups.get(s);
        if (!grp) {
          grp = [];
          colorGroups.set(s, grp);
        }
        grp.push(seg);
      }

      const orderedSlots = Array.from(colorGroups.keys()).sort((a, b) => {
        if (a === activeSlot) return -1;
        if (b === activeSlot) return 1;
        return (colorGroups.get(b)?.length ?? 0) - (colorGroups.get(a)?.length ?? 0);
      });

      let dominantSlot = orderedSlots[0];
      let dominantCount = -1;
      for (const s of orderedSlots) {
        const cnt = colorGroups.get(s)?.length ?? 0;
        if (cnt > dominantCount) {
          dominantCount = cnt;
          dominantSlot = s;
        }
      }

      const layerSegStartIdx = layerSegments.length;

      for (const neededSlot of orderedSlots) {
        const groupContour = colorGroups.get(neededSlot) ?? [];
        if (groupContour.length === 0) continue;

        const slotCfg = slots[neededSlot] ?? slots[0];
        usedSlotSet.add(neededSlot);
        layerSlotSet.add(neededSlot);

        // Handle IFS Automatic Filament Change!
        if (neededSlot !== activeSlot) {
          filamentChanges++;
          const rawMatrixVol = flush.matrix[activeSlot]?.[neededSlot] ?? 240;
          let effectivePurgeMm3 = rawMatrixVol * flush.multiplier;

          // Apply AD5X Anti-Poop savings
          if (flush.flushIntoInfill) effectivePurgeMm3 *= 0.72;
          if (flush.flushIntoSupport && process.enableSupport) effectivePurgeMm3 *= 0.85;
          if (flush.flushIntoObject) effectivePurgeMm3 *= 0.82;
          if (firmwareMode === 'zmod_quickswap' && flush.retractBeforeCutMm > 0) {
            effectivePurgeMm3 = Math.max(45, effectivePurgeMm3 - flush.retractBeforeCutMm * 5.2);
          }

          // Calibration override for IFS flush ladder
          if (calibModel?.calibrationMeta?.type === 'ifs_flush') {
            const meta = calibModel.calibrationMeta;
            const bandIdx = Math.max(0, Math.floor(Math.max(0, z - 2.0) / meta.bandHeightMm));
            effectivePurgeMm3 = Math.min(meta.endValue, meta.startValue + bandIdx * meta.stepValue);
          }

          purgeVolumeMm3 += effectivePurgeMm3;
          baselineStockPurgeMm3 += AD5X_SPECS.defaultStockFlushPerSwapMm3;

          const purgeFilMm = effectivePurgeMm3 / FILAMENT_AREA_MM2;
          perSlotFilamentMm[neededSlot] += purgeFilMm;
          estimatedTimeSeconds +=
            firmwareMode === 'zmod_quickswap' && flush.quickswapParallel
              ? AD5X_SPECS.quickswapTimeSec
              : AD5X_SPECS.stockSwapTimeSec;

          gcodeLines.push(`; --- IFS FILAMENT CHANGE: Canal ${activeSlot + 1} (T${activeSlot}) -> Canal ${neededSlot + 1} (T${neededSlot}) ---`);
          if (firmwareMode === 'stock') {
            if (flush.earlyNozzlePark) {
              gcodeLines.push(`G1 Z${Math.min(AD5X_SPECS.bedZ, z + 2.0).toFixed(3)} F3000 ; Elevacao preventiva anti-bolha`);
              gcodeLines.push('G1 X15 Y215 F24000 ; Park no cortador/calha traseira');
            }
            gcodeLines.push(`M104 S${slotCfg.nozzleTemp} ; Temperatura do canal ${neededSlot + 1}`);
            gcodeLines.push(`T${neededSlot} ; Troca automatica IFS Stock (retract_toolchange=0mm, park=1mm)`);
            gcodeLines.push(`; Purga estimada: ${Math.round(effectivePurgeMm3)} mm3 (${purgeFilMm.toFixed(1)}mm filamento)`);
          } else {
            gcodeLines.push(`M104 S${slotCfg.nozzleTemp}`);
            gcodeLines.push(`SET_PRESSURE_ADVANCE ADVANCE=${slotCfg.pressureAdvance.toFixed(4)}`);
            gcodeLines.push(
              `BAMBORCA_EARLY_PARK_SWAP TOOL=${neededSlot} ; QuickSwap-5X + Retract-Before-Cut (${flush.retractBeforeCutMm}mm)`
            );
            gcodeLines.push(
              `G1 E${Math.max(12, purgeFilMm * 0.45).toFixed(2)} F420 ; Purga otimizada na calha (${Math.round(effectivePurgeMm3)} mm3)`
            );
          }
          gcodeLines.push(`G1 Z${z.toFixed(3)} F6000`);
          activeSlot = neededSlot;
        }

        const outerSpeed = Math.min(
          AD5X_SPECS.maxPrintSpeed,
          (li === 0 ? 50 : process.outerWallSpeed) * speedMultiplier * (process.overhangSlowdown && li > 2 ? 0.92 : 1.0)
        );
        const innerSpeed = Math.min(AD5X_SPECS.maxPrintSpeed, (li === 0 ? 70 : process.innerWallSpeed) * speedMultiplier);
        const infillSpeed = Math.min(AD5X_SPECS.maxPrintSpeed, (li === 0 ? 80 : process.sparseInfillSpeed) * speedMultiplier);

        // Outer Wall for this color group
        for (const seg of groupContour) {
          const len = segmentLength(seg);
          const e = calcExtrusionMm(len, process.lineWidth, lh, slotCfg.flowRatio * flowMultiplier);
          layerSegments.push({
            x1: seg.x1,
            y1: seg.y1,
            x2: seg.x2,
            y2: seg.y2,
            z,
            lineType: 'outer_wall',
            slotIndex: neededSlot,
            speedMmS: outerSpeed,
            extrusionMm: e,
          });
          modelFilamentMm += e;
          perSlotFilamentMm[neededSlot] += e;
          estimatedTimeSeconds += len / Math.max(10, outerSpeed);
        }

        // Emit inner walls + solid/sparse infill once per model using the full contour on the dominant color
        if (neededSlot === dominantSlot) {
          const innerCount = Math.max(0, Math.min(5, process.wallLoops - 1));
          for (let w = 1; w <= innerCount; w++) {
            const innerLoop = generateInsetWall(contour, w * process.lineWidth * 1.05);
            for (const seg of innerLoop) {
              const len = segmentLength(seg);
              const e = calcExtrusionMm(len, process.lineWidth, lh, slotCfg.flowRatio * flowMultiplier);
              layerSegments.push({
                x1: seg.x1,
                y1: seg.y1,
                x2: seg.x2,
                y2: seg.y2,
                z,
                lineType: 'inner_wall',
                slotIndex: neededSlot,
                speedMmS: innerSpeed,
                extrusionMm: e,
              });
              modelFilamentMm += e;
              perSlotFilamentMm[neededSlot] += e;
              estimatedTimeSeconds += len / Math.max(10, innerSpeed);
            }
          }

          const isBottom = li < process.bottomShellLayers;
          const isTop = li >= layerZs.length - process.topShellLayers;
          const isSolid = isBottom || isTop;
          const wallInset = process.wallLoops * process.lineWidth * 0.95;

          if (isSolid) {
            const angle = li % 2 === 0 ? Math.PI / 4 : -Math.PI / 4;
            const solidSegs = generateClippedInfill(contour, process.lineWidth * 1.45, angle, false, wallInset);
            for (const seg of solidSegs) {
              const len = segmentLength(seg);
              const e = calcExtrusionMm(len, process.lineWidth, lh, slotCfg.flowRatio * flowMultiplier);
              layerSegments.push({
                x1: seg.x1,
                y1: seg.y1,
                x2: seg.x2,
                y2: seg.y2,
                z,
                lineType: 'top_bottom',
                slotIndex: neededSlot,
                speedMmS: innerSpeed,
                extrusionMm: e,
              });
              modelFilamentMm += e;
              perSlotFilamentMm[neededSlot] += e;
              estimatedTimeSeconds += len / Math.max(10, innerSpeed);
            }
          } else if (process.sparseInfillDensity > 0) {
            const spacing = Math.max(1.4, (process.lineWidth * 100) / Math.max(5, process.sparseInfillDensity));
            const isGyroid = process.sparseInfillPattern === 'gyroid';
            const angles =
              process.sparseInfillPattern === 'grid'
                ? [Math.PI / 4, -Math.PI / 4]
                : process.sparseInfillPattern === 'triangles'
                  ? [0, Math.PI / 3, -Math.PI / 3]
                  : [li % 2 === 0 ? Math.PI / 4 : -Math.PI / 4];

            for (const a of angles) {
              const infSegs = generateClippedInfill(
                contour,
                angles.length > 1 ? spacing * 1.45 : spacing,
                a,
                isGyroid,
                wallInset
              );
              for (const seg of infSegs) {
                const len = segmentLength(seg);
                const e = calcExtrusionMm(len, process.lineWidth, lh, slotCfg.flowRatio * flowMultiplier);
                layerSegments.push({
                  x1: seg.x1,
                  y1: seg.y1,
                  x2: seg.x2,
                  y2: seg.y2,
                  z,
                  lineType: 'infill',
                  slotIndex: neededSlot,
                  speedMmS: infillSpeed,
                  extrusionMm: e,
                });
                modelFilamentMm += e;
                perSlotFilamentMm[neededSlot] += e;
                estimatedTimeSeconds += len / Math.max(10, infillSpeed);
              }
            }
          }
        }
      }

      // Emit concise real G-code moves only for segments added by this model
      if (layerSegments.length > layerSegStartIdx) {
        const slotCfg = slots[activeSlot] ?? slots[0];
        let emitted = 0;
        for (let si = layerSegStartIdx; si < layerSegments.length; si++) {
          if (emitted > 260) break;
          const seg = layerSegments[si];
          if (Math.hypot(seg.x1 - lastHeadX, seg.y1 - lastHeadY) > 1.2) {
            if (activeRetractLen > 0) {
              gcodeLines.push(`G1 E-${activeRetractLen.toFixed(2)} F${Math.round(slotCfg.retractionSpeed * 60)}`);
            }
            gcodeLines.push(
              `G0 X${seg.x1.toFixed(2)} Y${seg.y1.toFixed(2)} F${Math.round(process.travelSpeed * 60)}`
            );
            if (activeRetractLen > 0) {
              gcodeLines.push(`G1 E${activeRetractLen.toFixed(2)} F${Math.round(slotCfg.retractionSpeed * 60)}`);
            }
          }
          gcodeLines.push(
            `G1 X${seg.x2.toFixed(2)} Y${seg.y2.toFixed(2)} E${seg.extrusionMm.toFixed(4)} F${Math.round(seg.speedMmS * 60)}`
          );
          lastHeadX = seg.x2;
          lastHeadY = seg.y2;
          emitted++;
        }
      }
    }

    // Generate Prime Tower on multi-color plates
    if (isMultiColor && flush.enablePrimeTower) {
      const tx0 = towerX - towerHalf;
      const tx1 = towerX + towerHalf;
      const ty0 = towerY - towerHalf;
      const ty1 = towerY + towerHalf;
      const towerPerimeter: Seg2D[] = [
        { x1: tx0, y1: ty0, x2: tx1, y2: ty0 },
        { x1: tx1, y1: ty0, x2: tx1, y2: ty1 },
        { x1: tx1, y1: ty1, x2: tx0, y2: ty1 },
        { x1: tx0, y1: ty1, x2: tx0, y2: ty0 },
      ];
      for (const seg of towerPerimeter) {
        const len = segmentLength(seg);
        const e = calcExtrusionMm(len, process.lineWidth, lh, 1.0);
        layerSegments.push({
          ...seg,
          z,
          lineType: 'prime_tower',
          slotIndex: activeSlot,
          speedMmS: 140,
          extrusionMm: e,
        });
        primeTowerFilamentMm += e;
        perSlotFilamentMm[activeSlot] += e;
        estimatedTimeSeconds += len / 140;
      }
      // Prime tower zig-zag wipe lines
      const wipeLines = 4;
      for (let w = 1; w <= wipeLines; w++) {
        const wy = ty0 + (w / (wipeLines + 1)) * (ty1 - ty0);
        const seg: Seg2D = { x1: tx0 + 1.2, y1: wy, x2: tx1 - 1.2, y2: wy };
        const len = segmentLength(seg);
        const e = calcExtrusionMm(len, process.lineWidth, lh, 1.0);
        layerSegments.push({
          ...seg,
          z,
          lineType: 'prime_tower',
          slotIndex: activeSlot,
          speedMmS: 140,
          extrusionMm: e,
        });
        primeTowerFilamentMm += e;
        perSlotFilamentMm[activeSlot] += e;
      }
    }

    layers.push({
      layerIndex: li,
      z,
      layerHeight: lh,
      segments: layerSegments,
      slotsUsed: Array.from(layerSlotSet),
      calibrationNote,
    });
  }

  gcodeLines.push('');
  if (firmwareMode === 'stock') {
    gcodeLines.push('; --- Flashforge AD5X Stock End G-code ---');
    gcodeLines.push('M104 S0 ; Desligar bico');
    gcodeLines.push('M140 S0 ; Desligar mesa');
    gcodeLines.push('M106 S0 ; Desligar ventoinha');
    gcodeLines.push('G91');
    gcodeLines.push('G1 Z10 F3000');
    gcodeLines.push('G90');
    gcodeLines.push('G28 X Y ; Estacionar cabecote');
    gcodeLines.push('M84 ; Desligar motores');
  } else {
    gcodeLines.push('; --- Flashforge AD5X Z-Mod End G-code ---');
    gcodeLines.push('END_PRINT');
  }

  // Compute accurate weights (grams) & BRL cost
  const gramsPerMm = (idx: number) => {
    const density = slots[idx]?.densityGcm3 ?? 1.24;
    return (FILAMENT_AREA_MM2 * density) / 1000;
  };

  const perSlotGrams: [number, number, number, number] = [
    Number((perSlotFilamentMm[0] * gramsPerMm(0)).toFixed(2)),
    Number((perSlotFilamentMm[1] * gramsPerMm(1)).toFixed(2)),
    Number((perSlotFilamentMm[2] * gramsPerMm(2)).toFixed(2)),
    Number((perSlotFilamentMm[3] * gramsPerMm(3)).toFixed(2)),
  ];

  const avgDensity = 1.24;
  const modelWeightGrams = Number(((modelFilamentMm * FILAMENT_AREA_MM2 * avgDensity) / 1000).toFixed(2));
  const primeTowerWeightGrams = Number(((primeTowerFilamentMm * FILAMENT_AREA_MM2 * avgDensity) / 1000).toFixed(2));
  const purgeWeightGrams = Number(((purgeVolumeMm3 * avgDensity) / 1000).toFixed(2));
  const baselineStockPurgeGrams = Number(((baselineStockPurgeMm3 * avgDensity) / 1000).toFixed(2));
  const savedPurgeGrams = Number(Math.max(0, baselineStockPurgeGrams - purgeWeightGrams).toFixed(2));
  const totalWeightGrams = Number((modelWeightGrams + primeTowerWeightGrams + purgeWeightGrams).toFixed(2));

  const avgCostPerGram =
    slots.reduce((acc, s) => acc + s.costPerKgBRL / 1000, 0) / Math.max(1, slots.length);
  const totalCostBRL = Number((totalWeightGrams * avgCostPerGram).toFixed(2));
  const savedCostBRL = Number((savedPurgeGrams * avgCostPerGram).toFixed(2));

  const usedSlots = Array.from(usedSlotSet).sort((a, b) => a - b);
  const warnings = validateIfsCompatibility(slots, usedSlots, nozzleSize, firmwareMode, process, flush);

  // Check bed bounds warning
  if (globalMinX < 0 || globalMaxX > AD5X_SPECS.bedX || globalMinY < 0 || globalMaxY > AD5X_SPECS.bedY || globalMaxZ > AD5X_SPECS.bedZ) {
    warnings.unshift({
      severity: 'error',
      code: 'OUT_OF_BOUNDS',
      title: 'Modelo excede o volume 220×220×220 mm da AD5X',
      detail: 'Use "Centralizar" ou reduza a escala do objeto para caber na mesa magnética da Flashforge AD5X.',
    });
  }

  return {
    slicedAt: new Date().toISOString(),
    firmwareMode,
    engineUsed: 'builtin',
    layers,
    totalLayers: layers.length,
    gcode: gcodeLines.join('\n'),
    gcodeLines: gcodeLines.length,
    estimatedTimeSeconds: Math.round(estimatedTimeSeconds),
    totalWeightGrams,
    modelWeightGrams,
    purgeWeightGrams,
    primeTowerWeightGrams,
    baselineStockPurgeGrams,
    savedPurgeGrams,
    savedCostBRL,
    totalCostBRL,
    filamentChanges,
    perSlotGrams,
    usedSlots,
    warnings,
  };
}

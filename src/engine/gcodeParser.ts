import { AD5X_SPECS, validateIfsCompatibility } from '../data/ad5xPresets';
import type {
  FirmwareMode,
  FlushSettings,
  IfsSlot,
  LineType,
  NozzleSize,
  ProcessSettings,
  SlicedLayer,
  SliceResult,
  ToolpathSegment,
} from '../types/slicer';

function mapOrcaTypeComment(raw: string): LineType {
  const t = raw.toLowerCase();
  if (t.includes('outer wall') || t.includes('external perimeter')) return 'outer_wall';
  if (t.includes('inner wall') || t.includes('perimeter') || t.includes('overhang')) return 'inner_wall';
  if (t.includes('top') || t.includes('bottom') || t.includes('solid infill') || t.includes('bridge')) return 'top_bottom';
  if (t.includes('support')) return 'support';
  if (t.includes('prime tower') || t.includes('wipe tower')) return 'prime_tower';
  if (t.includes('brim') || t.includes('skirt')) return 'brim';
  return 'infill';
}

function parseOrcaTimeSeconds(gcode: string): number {
  const m = gcode.match(/estimated printing time[^=]*=\s*(.+)/i);
  if (!m) return 0;
  const str = m[1];
  const d = Number(str.match(/(\d+)\s*d/i)?.[1] ?? 0);
  const h = Number(str.match(/(\d+)\s*h/i)?.[1] ?? 0);
  const min = Number(str.match(/(\d+)\s*m/i)?.[1] ?? 0);
  const s = Number(str.match(/(\d+)\s*s/i)?.[1] ?? 0);
  return d * 86400 + h * 3600 + min * 60 + s;
}

/**
 * Parses real G-code emitted by the embedded OrcaSlicer C++ CLI engine into structured 3D layers,
 * toolpath line types (Arachne walls, Tree Supports, Infill, Prime Tower), IFS tool usage, and metrics.
 */
export function parseOrcaGcodeToSliceResult(options: {
  gcode: string;
  orca3mfBytes?: Uint8Array;
  slots: IfsSlot[];
  process: ProcessSettings;
  flush: FlushSettings;
  nozzleSize: NozzleSize;
  firmwareMode: FirmwareMode;
}): SliceResult {
  const { gcode, orca3mfBytes, slots, process, flush, nozzleSize, firmwareMode } = options;
  const lines = gcode.split(/\r?\n/);

  const layers: SlicedLayer[] = [];
  let curLayerSegments: ToolpathSegment[] = [];
  let curLayerSlots = new Set<number>();
  let curZ = process.firstLayerHeight;
  let curLayerHeight = process.firstLayerHeight;
  let curX = 110;
  let curY = 110;
  let curSpeedMmS = 120;
  let curType: LineType = 'outer_wall';
  let curSlot: 0 | 1 | 2 | 3 = 0;
  let relativeExtrusion = true;
  let lastAbsE = 0;

  const usedSlotSet = new Set<number>([0]);
  const perSlotE: [number, number, number, number] = [0, 0, 0, 0];
  let modelE = 0;
  let primeTowerE = 0;
  let filamentChanges = 0;
  let hasStartedLayers = false;

  const pushLayer = () => {
    if (curLayerSegments.length === 0) return;
    layers.push({
      layerIndex: layers.length,
      z: Number(curZ.toFixed(3)),
      layerHeight: curLayerHeight,
      segments: curLayerSegments,
      slotsUsed: Array.from(curLayerSlots),
    });
    curLayerSegments = [];
    curLayerSlots = new Set<number>();
  };

  // Sample safeguard so giant 500k-line Orca prints stay buttery-smooth in WebGL
  const stride = lines.length > 180000 ? 3 : lines.length > 90000 ? 2 : 1;
  let moveCounter = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;

    if (raw.startsWith(';')) {
      if (raw.startsWith(';LAYER_CHANGE')) {
        if (hasStartedLayers) pushLayer();
        hasStartedLayers = true;
      } else if (raw.startsWith(';Z:')) {
        const zVal = parseFloat(raw.slice(3));
        if (!Number.isNaN(zVal)) curZ = zVal;
      } else if (raw.startsWith(';HEIGHT:')) {
        const hVal = parseFloat(raw.slice(8));
        if (!Number.isNaN(hVal)) curLayerHeight = hVal;
      } else if (raw.startsWith(';TYPE:')) {
        curType = mapOrcaTypeComment(raw.slice(6));
      }
      continue;
    }

    const code = raw.split(';')[0].trim();
    if (!code) continue;

    if (code === 'M83') {
      relativeExtrusion = true;
      continue;
    }
    if (code === 'M82') {
      relativeExtrusion = false;
      continue;
    }
    if (code.startsWith('G92')) {
      const eMatch = code.match(/E([-+]?\d*\.?\d+)/);
      if (eMatch) lastAbsE = parseFloat(eMatch[1]);
      continue;
    }

    const toolMatch = code.match(/^T([0-3])\b/) ?? code.match(/COLOR\s+INDEX=([0-3])\b/i);
    if (toolMatch) {
      const nextSlot = Number(toolMatch[1]) as 0 | 1 | 2 | 3;
      if (hasStartedLayers && nextSlot !== curSlot) {
        filamentChanges++;
      }
      curSlot = nextSlot;
      usedSlotSet.add(curSlot);
      continue;
    }

    if (code.startsWith('G0 ') || code.startsWith('G1 ')) {
      let nx = curX;
      let ny = curY;
      let nz = curZ;
      let deltaE = 0;

      const xM = code.match(/X([-+]?\d*\.?\d+)/);
      const yM = code.match(/Y([-+]?\d*\.?\d+)/);
      const zM = code.match(/Z([-+]?\d*\.?\d+)/);
      const fM = code.match(/F([-+]?\d*\.?\d+)/);
      const eM = code.match(/E([-+]?\d*\.?\d+)/);

      if (xM) nx = parseFloat(xM[1]);
      if (yM) ny = parseFloat(yM[1]);
      if (zM) nz = parseFloat(zM[1]);
      if (fM) curSpeedMmS = Math.max(5, parseFloat(fM[1]) / 60);
      if (eM) {
        const eVal = parseFloat(eM[1]);
        if (relativeExtrusion) {
          deltaE = eVal;
        } else {
          deltaE = eVal - lastAbsE;
          lastAbsE = eVal;
        }
      }

      if (deltaE > 0.0001 && (nx !== curX || ny !== curY)) {
        perSlotE[curSlot] += deltaE;
        if (curType === 'prime_tower') primeTowerE += deltaE;
        else modelE += deltaE;
        curLayerSlots.add(curSlot);

        moveCounter++;
        if (moveCounter % stride === 0 || curType === 'outer_wall' || curType === 'support') {
          curLayerSegments.push({
            x1: curX,
            y1: curY,
            x2: nx,
            y2: ny,
            z: nz,
            lineType: curType,
            slotIndex: curSlot,
            speedMmS: curSpeedMmS,
            extrusionMm: deltaE,
          });
        }
      }

      curX = nx;
      curY = ny;
      curZ = nz;
    }
  }
  pushLayer();

  // Extract OrcaSlicer's own reported weight & time if available
  const filamentArea = Math.PI * (1.75 / 2) ** 2;
  const toGrams = (eMm: number, density = 1.24) => Number(((eMm * filamentArea * density) / 1000).toFixed(2));

  const perSlotGrams: [number, number, number, number] = [
    toGrams(perSlotE[0], slots[0]?.densityGcm3 ?? 1.24),
    toGrams(perSlotE[1], slots[1]?.densityGcm3 ?? 1.24),
    toGrams(perSlotE[2], slots[2]?.densityGcm3 ?? 1.24),
    toGrams(perSlotE[3], slots[3]?.densityGcm3 ?? 1.24),
  ];

  const reportedWeightM = gcode.match(/total filament used \[g\]\s*=\s*([\d.]+)/i);
  const modelWeightGrams = toGrams(modelE);
  const primeTowerWeightGrams = toGrams(primeTowerE);
  const baselineStockPurgeGrams = Number(
    ((filamentChanges * AD5X_SPECS.defaultStockFlushPerSwapMm3 * 1.24) / 1000).toFixed(2)
  );
  const estPurgeFactor = firmwareMode === 'zmod_quickswap' ? 0.35 : 0.72;
  const purgeWeightGrams = Number((baselineStockPurgeGrams * estPurgeFactor * flush.multiplier).toFixed(2));
  const savedPurgeGrams = Number(Math.max(0, baselineStockPurgeGrams - purgeWeightGrams).toFixed(2));

  const totalWeightGrams = reportedWeightM
    ? Number(parseFloat(reportedWeightM[1]).toFixed(2))
    : Number((modelWeightGrams + primeTowerWeightGrams + purgeWeightGrams).toFixed(2));

  const avgCostPerGram = slots.reduce((acc, s) => acc + s.costPerKgBRL / 1000, 0) / Math.max(1, slots.length);
  const parsedTime = parseOrcaTimeSeconds(gcode);
  const usedSlots = Array.from(usedSlotSet).sort((a, b) => a - b);

  return {
    slicedAt: new Date().toISOString(),
    firmwareMode,
    engineUsed: 'orca_cli',
    layers,
    totalLayers: layers.length,
    gcode,
    gcodeLines: lines.length,
    orca3mfBytes,
    estimatedTimeSeconds: parsedTime > 0 ? parsedTime : Math.max(120, layers.length * 14),
    totalWeightGrams,
    modelWeightGrams,
    purgeWeightGrams,
    primeTowerWeightGrams,
    baselineStockPurgeGrams,
    savedPurgeGrams,
    savedCostBRL: Number((savedPurgeGrams * avgCostPerGram).toFixed(2)),
    totalCostBRL: Number((totalWeightGrams * avgCostPerGram).toFixed(2)),
    filamentChanges,
    perSlotGrams,
    usedSlots,
    warnings: validateIfsCompatibility(slots, usedSlots, nozzleSize, firmwareMode, process, flush),
  };
}

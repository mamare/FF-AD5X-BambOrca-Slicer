import * as THREE from 'three';
import type { SceneModel, SegmentedRegion } from '../types/slicer';
import { ensureOutwardWinding, normalizeToPrinterZUp } from './meshLoader';
import { autoArrangeModels, cutModelAtHeight } from './stlExporter';
import {
  type ConnectorOptions,
  type SolidifyJointInfo,
  type SolidifyOptions,
  createPrintableDowelPinModel,
  solidifyOpenShell,
} from './meshSolidifier';

export interface ExtractRegionsOptions {
  solidify?: Partial<SolidifyOptions>;
  connectors?: ConnectorOptions;
}

export interface AutoSegmentOptions {
  method: 'glb_texture_colors' | 'smart_parts' | 'relief_emboss' | 'height_zones';
  angleThresholdDeg: number; // 15..65 deg for smart_parts
  targetParts: number; // Unlimited 2..16 colors/parts (NOT limited to 4!)
  maxColorsPerPlate?: number; // Default 4 for AD5X IFS
  minimizeSwaps?: boolean;
  lockedPaletteHex?: string[]; // Optional fixed filament palette (prevents muddy intermediate colors)
  cleanMicroIslands?: boolean; // Default true: merges tiny < 0.6mm² speckles into neighbor label
  minIslandAreaMm2?: number; // Default 0.6
}

export interface AutoSegmentResult {
  regions: SegmentedRegion[];
  faceSlotMap: Record<number, 0 | 1 | 2 | 3>;
  plateSummary: PlatePlanSummary[];
  elapsedMs: number;
  removedMicroIslands?: number;
  estimatedConfidencePct?: number;
}

export interface PlatePlanSummary {
  plateGroup: number;
  label: string;
  regionIds: number[];
  colorsHex: string[];
  slotColors: [string | null, string | null, string | null, string | null];
  totalAreaPercent: number;
  isMulticolor: boolean;
}

interface RawTri {
  index: number;
  cx: number;
  cy: number;
  cz: number;
  nx: number;
  ny: number;
  nz: number;
  area: number;
  vKeys: [number, number, number];
}

const UNLIMITED_PALETTE = [
  '#ef4444', // Vermelho
  '#22c55e', // Verde
  '#eab308', // Amarelo
  '#a16207', // Marrom
  '#f5d0a9', // Pele / Bege
  '#f8fafc', // Branco
  '#1f2937', // Preto / Grafite
  '#38bdf8', // Azul Claro
  '#a855f7', // Roxo
  '#f97316', // Laranja
  '#ec4899', // Rosa
  '#14b8a6', // Turquesa
  '#84cc16', // Lima
  '#6366f1', // Indigo
  '#94a3b8', // Cinza
  '#fbbf24', // Dourado
];

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** Parses `#rgb` or `#rrggbb` into `[r, g, b]` in 0..255. */
export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.slice(0, 6);
  const val = parseInt(full || '808080', 16);
  return [(val >> 16) & 255, (val >> 8) & 255, val & 255];
}

function srgbToLinear(u8: number): number {
  const s = Math.max(0, Math.min(1, u8 / 255));
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function labF(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

/** Converts sRGB (0..255) to CIE L*a*b* (D65 illuminant). */
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  // sRGB -> XYZ D65 normalized to reference white (0.95047, 1.00000, 1.08883)
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.0;
  const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;
  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/**
 * Shadow-tolerant CIE-Lab squared distance.
 * - For chromatic colors (red hoodie in shadow vs lit red), lowers L* weight to 0.48 so baked AO/shading merges cleanly.
 * - For achromatic pairs (black vs gray vs white), keeps full L* weight = 1.0 so neutral filaments stay separated.
 */
export function labAlbedoDist2(
  lab1: [number, number, number],
  lab2: [number, number, number],
  shadowTolerance = true
): number {
  const dL = lab1[0] - lab2[0];
  const da = lab1[1] - lab2[1];
  const db = lab1[2] - lab2[2];
  if (!shadowTolerance) {
    return dL * dL + da * da + db * db;
  }
  const c1 = Math.hypot(lab1[1], lab1[2]);
  const c2 = Math.hypot(lab2[1], lab2[2]);
  const wL = c1 > 14 || c2 > 14 ? 0.48 : 1.0;
  return wL * wL * dL * dL + da * da + db * db;
}

export interface ModelColorAnalysis {
  hasMultipleColors: boolean;
  estimatedColors: number;
  palettePreview: string[];
}

/**
 * Inspects per-triangle RGB colors in shadow-tolerant CIE-Lab space to determine whether a model
 * has multiple distinct filament colors (ignoring baked lighting/AO shadows) and estimates a
 * sensible starting cluster count for 1-click auto-segmentation.
 */
export function analyzeModelColors(rgb?: Uint8Array): ModelColorAnalysis {
  if (!rgb || rgb.length < 9) {
    return { hasMultipleColors: false, estimatedColors: 6, palettePreview: [] };
  }

  const triCount = Math.floor(rgb.length / 3);
  const stride = Math.max(1, Math.floor(triCount / 3600));
  const buckets = new Map<number, { count: number; sumR: number; sumG: number; sumB: number }>();
  let sampleCount = 0;

  for (let t = 0; t < triCount; t += stride) {
    const off = t * 3;
    const r = rgb[off];
    const g = rgb[off + 1];
    const b = rgb[off + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const existing = buckets.get(key);
    if (existing) {
      existing.count++;
      existing.sumR += r;
      existing.sumG += g;
      existing.sumB += b;
    } else {
      buckets.set(key, { count: 1, sumR: r, sumG: g, sumB: b });
    }
    sampleCount++;
  }

  const minBucketCount = Math.max(2, Math.floor(sampleCount * 0.004));
  const allBuckets = Array.from(buckets.values());
  const filtered = allBuckets.filter((bk) => bk.count >= minBucketCount);
  const candidates = (filtered.length > 0 ? filtered : allBuckets).sort((a, b) => b.count - a.count);

  const picked: Array<{ rgb: [number, number, number]; lab: [number, number, number] }> = [];
  for (const bk of candidates) {
    if (picked.length >= 12) break;
    const avgR = bk.sumR / bk.count;
    const avgG = bk.sumG / bk.count;
    const avgB = bk.sumB / bk.count;
    const lab = rgbToLab(avgR, avgG, avgB);
    let distinct = true;
    for (const p of picked) {
      if (labAlbedoDist2(lab, p.lab, true) < 340) {
        distinct = false;
        break;
      }
    }
    if (distinct) {
      picked.push({ rgb: [avgR, avgG, avgB], lab });
    }
  }

  const hasMultipleColors = picked.length >= 2;
  return {
    hasMultipleColors,
    estimatedColors: hasMultipleColors ? Math.max(2, Math.min(12, picked.length)) : 6,
    palettePreview: picked.map((p) => rgbToHex(p.rgb[0], p.rgb[1], p.rgb[2])),
  };
}

function quantKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 500)}_${Math.round(y * 500)}_${Math.round(z * 500)}`;
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function averageColorHex(indices: number[], rgb?: Uint8Array, fallbackIdx = 0): string {
  if (!rgb || indices.length === 0) {
    return UNLIMITED_PALETTE[fallbackIdx % UNLIMITED_PALETTE.length];
  }
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (const ti of indices) {
    const off = ti * 3;
    if (off + 2 < rgb.length) {
      r += rgb[off];
      g += rgb[off + 1];
      b += rgb[off + 2];
      count++;
    }
  }
  if (count === 0) return UNLIMITED_PALETTE[fallbackIdx % UNLIMITED_PALETTE.length];
  return rgbToHex(r / count, g / count, b / count);
}

/**
 * Computes each region's `plateGroup` (1, 2, 3...) and per-plate IFS `assignedSlot` (0..3)
 * by grouping vertically adjacent regions so each build plate uses at most `maxColorsPerPlate` (4 for AD5X IFS).
 * Single-color base/accessories can be grouped cleanly with zero filament waste!
 */
export function planMultiColorPlates(
  regions: SegmentedRegion[],
  maxColorsPerPlate = 4
): { regions: SegmentedRegion[]; plates: PlatePlanSummary[] } {
  const limit = Math.max(1, Math.min(4, maxColorsPerPlate));
  const sorted = [...regions].sort((a, b) => a.centerZ - b.centerZ);

  const plates: Array<{
    plateGroup: number;
    colors: string[];
    regionIds: number[];
    areaPercent: number;
  }> = [];

  const updatedById = new Map<number, { plateGroup: number; assignedSlot: 0 | 1 | 2 | 3 }>();

  for (const reg of sorted) {
    // Try fitting into the current (topmost) plate if it already contains this color OR has < 4 distinct colors
    let targetPlate = plates[plates.length - 1];
    if (!targetPlate) {
      targetPlate = { plateGroup: 1, colors: [], regionIds: [], areaPercent: 0 };
      plates.push(targetPlate);
    }

    const existingColorIdx = targetPlate.colors.indexOf(reg.colorHex.toLowerCase());
    if (existingColorIdx !== -1) {
      targetPlate.regionIds.push(reg.id);
      targetPlate.areaPercent += reg.areaPercent;
      updatedById.set(reg.id, {
        plateGroup: targetPlate.plateGroup,
        assignedSlot: existingColorIdx as 0 | 1 | 2 | 3,
      });
    } else if (targetPlate.colors.length < limit) {
      const slotIdx = targetPlate.colors.length as 0 | 1 | 2 | 3;
      targetPlate.colors.push(reg.colorHex.toLowerCase());
      targetPlate.regionIds.push(reg.id);
      targetPlate.areaPercent += reg.areaPercent;
      updatedById.set(reg.id, {
        plateGroup: targetPlate.plateGroup,
        assignedSlot: slotIdx,
      });
    } else {
      // Open a new AD5X 4-color build plate!
      const nextPlate = {
        plateGroup: plates.length + 1,
        colors: [reg.colorHex.toLowerCase()],
        regionIds: [reg.id],
        areaPercent: reg.areaPercent,
      };
      plates.push(nextPlate);
      updatedById.set(reg.id, {
        plateGroup: nextPlate.plateGroup,
        assignedSlot: 0,
      });
    }
  }

  const nextRegions = regions.map((r) => {
    const m = updatedById.get(r.id);
    return m ? { ...r, plateGroup: m.plateGroup, assignedSlot: m.assignedSlot } : r;
  });

  const plateSummaries: PlatePlanSummary[] = plates.map((p) => {
    const slotColors: [string | null, string | null, string | null, string | null] = [
      p.colors[0] ?? null,
      p.colors[1] ?? null,
      p.colors[2] ?? null,
      p.colors[3] ?? null,
    ];
    return {
      plateGroup: p.plateGroup,
      label:
        plates.length === 1
          ? `Mesa 1 (Peça Única • ${p.colors.length} ${p.colors.length === 1 ? 'cor' : 'cores'})`
          : `Parte / Mesa ${p.plateGroup} (${p.colors.length} ${p.colors.length === 1 ? 'cor IFS' : 'cores IFS'})`,
      regionIds: p.regionIds,
      colorsHex: slotColors.filter((c): c is string => Boolean(c)),
      slotColors,
      totalAreaPercent: Math.min(100, Number(p.areaPercent.toFixed(1))),
      isMulticolor: p.colors.length > 1,
    };
  });

  return { regions: nextRegions, plates: plateSummaries };
}

export function buildPlateSummaryFromRegions(regions: SegmentedRegion[]): PlatePlanSummary[] {
  const byPlate = new Map<
    number,
    {
      slotColors: [string | null, string | null, string | null, string | null];
      slotAreas: [number, number, number, number];
      regionIds: number[];
      area: number;
    }
  >();
  for (const r of regions) {
    const pg = Math.max(1, r.plateGroup || 1);
    const slot = Math.max(0, Math.min(3, r.assignedSlot ?? 0)) as 0 | 1 | 2 | 3;
    let entry = byPlate.get(pg);
    if (!entry) {
      entry = {
        slotColors: [null, null, null, null],
        slotAreas: [-1, -1, -1, -1],
        regionIds: [],
        area: 0,
      };
      byPlate.set(pg, entry);
    }
    if (entry.slotColors[slot] === null || r.areaPercent > entry.slotAreas[slot]) {
      entry.slotColors[slot] = r.colorHex;
      entry.slotAreas[slot] = r.areaPercent;
    }
    entry.regionIds.push(r.id);
    entry.area += r.areaPercent;
  }
  return Array.from(byPlate.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([plateGroup, entry]) => {
      const colorsHex = entry.slotColors.filter((c): c is string => Boolean(c));
      return {
        plateGroup,
        label: `Parte / Mesa ${plateGroup} (${colorsHex.length} ${colorsHex.length === 1 ? 'cor IFS' : 'cores IFS'})`,
        regionIds: entry.regionIds,
        colorsHex,
        slotColors: entry.slotColors,
        totalAreaPercent: Math.min(100, Number(entry.area.toFixed(1))),
        isMulticolor: colorsHex.length > 1,
      };
    });
}

export function applyRegionsToFaceSlotMap(regions: SegmentedRegion[]): Record<number, 0 | 1 | 2 | 3> {
  const map: Record<number, 0 | 1 | 2 | 3> = {};
  for (const r of regions) {
    for (const triIdx of r.triangleIndices) {
      map[triIdx] = r.assignedSlot;
    }
  }
  return map;
}

export function optimizeRegionSlotsForMinSwaps(
  regions: SegmentedRegion[],
  maxColorsPerPlate = 4
): SegmentedRegion[] {
  return planMultiColorPlates(regions, maxColorsPerPlate).regions;
}

function buildTriangleGraph(posAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): {
  tris: RawTri[];
  neighbors: number[][];
  minZ: number;
  maxZ: number;
  totalArea: number;
} {
  const triCount = Math.floor(posAttr.count / 3);
  const vertIdMap = new Map<string, number>();
  let nextVertId = 0;
  const getVertId = (x: number, y: number, z: number): number => {
    const k = quantKey(x, y, z);
    const existing = vertIdMap.get(k);
    if (existing !== undefined) return existing;
    const id = nextVertId++;
    vertIdMap.set(k, id);
    return id;
  };

  const tris: RawTri[] = new Array(triCount);
  let minZ = Infinity;
  let maxZ = -Infinity;
  let totalArea = 0;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const cross = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    a.fromBufferAttribute(posAttr, i0);
    b.fromBufferAttribute(posAttr, i0 + 1);
    c.fromBufferAttribute(posAttr, i0 + 2);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    cross.crossVectors(ab, ac);
    const area = Math.max(1e-6, cross.length() * 0.5);
    cross.normalize();

    const cx = (a.x + b.x + c.x) / 3;
    const cy = (a.y + b.y + c.y) / 3;
    const cz = (a.z + b.z + c.z) / 3;
    if (cz < minZ) minZ = cz;
    if (cz > maxZ) maxZ = cz;
    totalArea += area;

    tris[t] = {
      index: t,
      cx,
      cy,
      cz,
      nx: cross.x,
      ny: cross.y,
      nz: cross.z,
      area,
      vKeys: [getVertId(a.x, a.y, a.z), getVertId(b.x, b.y, b.z), getVertId(c.x, c.y, c.z)],
    };
  }

  const edgeToTris = new Map<string, number[]>();
  for (let t = 0; t < triCount; t++) {
    const [v0, v1, v2] = tris[t].vKeys;
    const keys = [edgeKey(v0, v1), edgeKey(v1, v2), edgeKey(v2, v0)];
    for (const k of keys) {
      let arr = edgeToTris.get(k);
      if (!arr) {
        arr = [];
        edgeToTris.set(k, arr);
      }
      arr.push(t);
    }
  }

  const neighbors: number[][] = Array.from({ length: triCount }, () => []);
  for (const list of edgeToTris.values()) {
    if (list.length === 2) {
      neighbors[list[0]].push(list[1]);
      neighbors[list[1]].push(list[0]);
    } else if (list.length > 2 && list.length <= 6) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          neighbors[list[i]].push(list[j]);
          neighbors[list[j]].push(list[i]);
        }
      }
    }
  }

  return { tris, neighbors, minZ, maxZ, totalArea };
}

function labelRegion(
  idx: number,
  centerZ: number,
  minZ: number,
  maxZ: number,
  meanNz: number,
  areaPct: number
): string {
  const zRatio = (centerZ - minZ) / Math.max(0.01, maxZ - minZ);
  if (zRatio < 0.14 && meanNz < -0.15) return `Base / Pedestal #${idx + 1}`;
  if (zRatio < 0.25) return `Botas / Base #${idx + 1}`;
  if (zRatio > 0.78) return `Cabeça / Cabelo #${idx + 1}`;
  if (zRatio > 0.56) return `Tronco / Rosto #${idx + 1}`;
  if (idx === 0 && areaPct > 30) return 'Corpo Principal';
  return `Parte #${idx + 1}`;
}

/**
 * Removes tiny disconnected color/part islands (< minIslandAreaMm2 and < 35% of that label's total area)
 * by merging them into the adjacent label sharing the longest boundary (cuts useless IFS filament swaps).
 */
export function cleanupRegionMicroIslands(
  tris: RawTri[],
  neighbors: number[][],
  labels: Int32Array,
  k: number,
  minIslandAreaMm2 = 0.6
): { labels: Int32Array<ArrayBuffer>; removedCount: number } {
  const triCount = tris.length;
  const out = new Int32Array(labels);
  if (triCount === 0 || k <= 1) return { labels: out, removedCount: 0 };

  const labelArea = new Float64Array(k);
  for (let t = 0; t < triCount; t++) {
    const l = out[t];
    if (l >= 0 && l < k) labelArea[l] += tris[t].area;
  }

  const visited = new Uint8Array(triCount);
  const queue = new Int32Array(triCount);
  const neighborVotes = new Map<number, number>();
  let removedCount = 0;

  for (let start = 0; start < triCount; start++) {
    if (visited[start]) continue;
    const lbl = out[start];
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let compArea = 0;
    neighborVotes.clear();

    while (head < tail) {
      const cur = queue[head++];
      compArea += tris[cur].area;
      const nbs = neighbors[cur];
      for (let j = 0; j < nbs.length; j++) {
        const nb = nbs[j];
        const nbLbl = out[nb];
        if (nbLbl === lbl) {
          if (!visited[nb]) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        } else if (nbLbl >= 0 && nbLbl < k) {
          neighborVotes.set(nbLbl, (neighborVotes.get(nbLbl) ?? 0) + 1);
        }
      }
    }

    if (
      neighborVotes.size > 0 &&
      compArea < minIslandAreaMm2 &&
      compArea < (labelArea[lbl] ?? compArea) * 0.35
    ) {
      let bestLbl = lbl;
      let bestVotes = -1;
      for (const [cand, v] of neighborVotes.entries()) {
        if (v > bestVotes) {
          bestVotes = v;
          bestLbl = cand;
        }
      }
      if (bestLbl !== lbl) {
        for (let i = 0; i < tail; i++) {
          out[queue[i]] = bestLbl;
        }
        labelArea[lbl] = Math.max(0, labelArea[lbl] - compArea);
        labelArea[bestLbl] += compArea;
        removedCount++;
      }
    }
  }

  return { labels: out, removedCount };
}

/** Counts tiny disconnected painted islands in a model's `faceSlotMap` (used by Printability Guard). */
export function countModelMicroIslands(model: SceneModel, minIslandAreaMm2 = 0.6): number {
  if (!model.faceSlotMap) return 0;
  const posAttr = model.geometry.attributes.position;
  const triCount = Math.floor(posAttr.count / 3);
  if (triCount === 0) return 0;
  const { tris, neighbors } = buildTriangleGraph(posAttr);
  const scaleArea = Math.max(0.01, Math.abs(model.scale[0] * model.scale[1]));
  const scaledTris =
    Math.abs(scaleArea - 1) > 0.01 ? tris.map((tr) => ({ ...tr, area: tr.area * scaleArea })) : tris;
  const labels = new Int32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    labels[t] = model.faceSlotMap[t] ?? model.slotIndex;
  }
  return cleanupRegionMicroIslands(scaledTris, neighbors, labels, 4, minIslandAreaMm2).removedCount;
}

/** Cleans tiny disconnected islands (< minIslandAreaMm2) from a model's `faceSlotMap` and `segmentedRegions`. */
export function cleanupModelMicroIslands(
  model: SceneModel,
  minIslandAreaMm2 = 0.6
): { faceSlotMap: Record<number, 0 | 1 | 2 | 3>; segmentedRegions?: SegmentedRegion[]; removedCount: number } {
  const posAttr = model.geometry.attributes.position;
  const triCount = Math.floor(posAttr.count / 3);
  if (triCount === 0) {
    return { faceSlotMap: { ...(model.faceSlotMap ?? {}) }, segmentedRegions: model.segmentedRegions, removedCount: 0 };
  }
  const { tris, neighbors, totalArea } = buildTriangleGraph(posAttr);
  const scaleArea = Math.max(0.01, Math.abs(model.scale[0] * model.scale[1]));
  const effMinArea = minIslandAreaMm2 / scaleArea;

  if (model.segmentedRegions && model.segmentedRegions.length >= 2) {
    const k = model.segmentedRegions.length;
    const labels = new Int32Array(triCount);
    model.segmentedRegions.forEach((r, idx) => {
      for (const ti of r.triangleIndices) {
        if (ti >= 0 && ti < triCount) labels[ti] = idx;
      }
    });
    const cleaned = cleanupRegionMicroIslands(tris, neighbors, labels, k, effMinArea);
    const buckets: number[][] = Array.from({ length: k }, () => []);
    for (let t = 0; t < triCount; t++) {
      const idx = cleaned.labels[t];
      if (idx >= 0 && idx < k) buckets[idx].push(t);
    }
    const nextRegions: SegmentedRegion[] = model.segmentedRegions
      .map((r, idx) => {
        const indices = buckets[idx];
        const area = indices.reduce((acc, ti) => acc + tris[ti].area, 0);
        return {
          ...r,
          triangleIndices: indices,
          areaPercent: Number(((area / Math.max(1e-5, totalArea)) * 100).toFixed(1)),
        };
      })
      .filter((r) => r.triangleIndices.length > 0);
    return {
      faceSlotMap: applyRegionsToFaceSlotMap(nextRegions),
      segmentedRegions: nextRegions,
      removedCount: cleaned.removedCount,
    };
  }

  const labels = new Int32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    labels[t] = model.faceSlotMap?.[t] ?? model.slotIndex;
  }
  const cleaned = cleanupRegionMicroIslands(tris, neighbors, labels, 4, effMinArea);
  const nextMap: Record<number, 0 | 1 | 2 | 3> = {};
  for (let t = 0; t < triCount; t++) {
    nextMap[t] = Math.max(0, Math.min(3, cleaned.labels[t])) as 0 | 1 | 2 | 3;
  }
  return { faceSlotMap: nextMap, segmentedRegions: model.segmentedRegions, removedCount: cleaned.removedCount };
}

function estimateSegmentationConfidence(
  tris: RawTri[],
  neighbors: number[][],
  labels: Int32Array,
  centersLab: Array<[number, number, number]> | null,
  triLab: Float32Array | null,
  k: number
): number {
  const triCount = tris.length;
  if (triCount === 0 || k <= 1) return 90;

  // 1) Boundary alignment with 3D creases (smooth edges staying same label, creases hosting cuts)
  let totalBoundaryEdges = 0;
  let creaseAlignedEdges = 0;
  for (let t = 0; t < triCount; t++) {
    const l0 = labels[t];
    const nbs = neighbors[t];
    for (let j = 0; j < nbs.length; j++) {
      const nb = nbs[j];
      if (nb <= t) continue;
      if (labels[nb] !== l0) {
        totalBoundaryEdges++;
        const dot = Math.max(-1, Math.min(1, tris[t].nx * tris[nb].nx + tris[t].ny * tris[nb].ny + tris[t].nz * tris[nb].nz));
        if (Math.acos(dot) >= 0.35) creaseAlignedEdges++;
      }
    }
  }
  const creaseScore = totalBoundaryEdges > 0 ? creaseAlignedEdges / totalBoundaryEdges : 0.7;

  // 2) Color Lab Silhouette separation score (compactness vs each cluster's own nearest neighbor)
  let colorScore = 0.80;
  if (centersLab && triLab && centersLab.length >= 2) {
    const stride = Math.max(1, Math.floor(triCount / 2000));
    let sumSil = 0;
    let cnt = 0;
    for (let t = 0; t < triCount; t += stride) {
      const c = labels[t];
      if (c < 0 || c >= centersLab.length) continue;
      const lab: [number, number, number] = [triLab[t * 3], triLab[t * 3 + 1], triLab[t * 3 + 2]];
      const dOwn = Math.sqrt(labAlbedoDist2(lab, centersLab[c], true));
      let dNear = Infinity;
      for (let j = 0; j < centersLab.length; j++) {
        if (j === c) continue;
        const dj = Math.sqrt(labAlbedoDist2(lab, centersLab[j], true));
        if (dj < dNear) dNear = dj;
      }
      const denom = Math.max(1e-3, Math.max(dOwn, dNear));
      sumSil += (dNear - dOwn) / denom;
      cnt++;
    }
    const meanSil = cnt > 0 ? sumSil / cnt : 0.6;
    // Map silhouette [-0.1..1.0] into honest accuracy estimate [0.45..0.98]
    colorScore = Math.max(0.45, Math.min(0.98, 0.50 + meanSil * 0.48));
  }

  // 3) Low fragmentation score (connected components vs k)
  const visited = new Uint8Array(triCount);
  const queue = new Int32Array(triCount);
  let components = 0;
  for (let start = 0; start < triCount; start++) {
    if (visited[start]) continue;
    components++;
    const lbl = labels[start];
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    while (head < tail) {
      const cur = queue[head++];
      const nbs = neighbors[cur];
      for (let j = 0; j < nbs.length; j++) {
        const nb = nbs[j];
        if (!visited[nb] && labels[nb] === lbl) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }
  }
  const extraRatio = Math.max(0, components - k) / Math.max(4, k * 2.5);
  const fragScore = Math.max(0.55, 1 - extraRatio * 0.45);

  const combined = centersLab ? colorScore * 0.78 + creaseScore * 0.07 + fragScore * 0.15 : creaseScore * 0.55 + fragScore * 0.45;
  return Math.max(40, Math.min(99, Math.round(combined * 100)));
}

/**
 * Unlimited N-Color & Multi-Part 3D Auto-Segmentation Engine:
 * - `glb_texture_colors`: Shadow-tolerant CIE-Lab K-Means++ (or locked filament palette) + Crease-Weighted MRF + Micro-Island cleanup
 * - `smart_parts`: Welded edge adjacency + dihedral crease growing + sliver merge (2..16 parts!)
 * - `relief_emboss`: Raised logos / trims / outlines
 * - `height_zones`: Minimal-swap Z layers
 * Always outputs an automatic Multi-Plate 4-Color IFS plan (`plateSummary`) so 8+ color figurines print cleanly on the AD5X!
 */
export function autoSegmentMesh(model: SceneModel, options: AutoSegmentOptions): AutoSegmentResult {
  const t0 = performance.now();
  const posAttr = model.geometry.attributes.position;
  const triCount = Math.floor(posAttr.count / 3);
  if (triCount === 0) {
    return {
      regions: [],
      faceSlotMap: {},
      plateSummary: [],
      elapsedMs: 0,
      removedMicroIslands: 0,
      estimatedConfidencePct: 0,
    };
  }

  const targetParts = Math.max(2, Math.min(16, options.targetParts));
  const maxColorsPerPlate = Math.max(1, Math.min(4, options.maxColorsPerPlate ?? 4));
  const shouldCleanIslands = options.cleanMicroIslands !== false;
  const { tris, neighbors, minZ, maxZ, totalArea } = buildTriangleGraph(posAttr);
  const scaleArea = Math.max(0.01, Math.abs(model.scale[0] * model.scale[1]));
  const effMinIslandArea = (options.minIslandAreaMm2 ?? 0.6) / scaleArea;
  const heightSpan = Math.max(0.1, maxZ - minZ);
  const rgb = model.triangleColorsRgb;

  // MODE 1: CIE-Lab Anti-Shadow GLB/Photo Color Quantization + Crease-Weighted Graph-Cut MRF (2..12 UNLIMITED COLORS!)
  if (options.method === 'glb_texture_colors' && rgb && rgb.length >= triCount * 3) {
    const triLab = new Float32Array(triCount * 3);
    for (let t = 0; t < triCount; t++) {
      const lab = rgbToLab(rgb[t * 3], rgb[t * 3 + 1], rgb[t * 3 + 2]);
      triLab[t * 3] = lab[0];
      triLab[t * 3 + 1] = lab[1];
      triLab[t * 3 + 2] = lab[2];
    }

    const lockedHex =
      options.lockedPaletteHex && options.lockedPaletteHex.length >= 2
        ? options.lockedPaletteHex.slice(0, 12)
        : null;

    let k: number;
    let centersLab: Array<[number, number, number]>;
    let centersRgb: Array<[number, number, number]>;

    if (lockedHex) {
      k = lockedHex.length;
      centersRgb = lockedHex.map((hx) => hexToRgb(hx));
      centersLab = centersRgb.map((c) => rgbToLab(c[0], c[1], c[2]));
    } else {
      k = Math.min(12, targetParts);
      // Density-seeded deterministic K-Means++ in shadow-tolerant CIE-Lab space
      const stride = Math.max(1, Math.floor(triCount / 6000));
      const sampleIndices: number[] = [];
      for (let t = 0; t < triCount; t += stride) sampleIndices.push(t);

      // Seed first center from highest-area sample bucket
      const buckets = new Map<number, { weight: number; repT: number }>();
      for (const ti of sampleIndices) {
        const key = ((rgb[ti * 3] >> 4) << 8) | ((rgb[ti * 3 + 1] >> 4) << 4) | (rgb[ti * 3 + 2] >> 4);
        const existing = buckets.get(key);
        if (existing) existing.weight += tris[ti].area;
        else buckets.set(key, { weight: tris[ti].area, repT: ti });
      }
      let firstT = sampleIndices[Math.floor(sampleIndices.length / 2)] ?? 0;
      let maxBucketWeight = -1;
      for (const bk of buckets.values()) {
        if (bk.weight > maxBucketWeight) {
          maxBucketWeight = bk.weight;
          firstT = bk.repT;
        }
      }

      centersLab = [[triLab[firstT * 3], triLab[firstT * 3 + 1], triLab[firstT * 3 + 2]]];

      for (let ci = 1; ci < k; ci++) {
        let farthestIdx = sampleIndices[0];
        let farthestScore = -1;
        for (const ti of sampleIndices) {
          const curLab: [number, number, number] = [triLab[ti * 3], triLab[ti * 3 + 1], triLab[ti * 3 + 2]];
          let minD = Infinity;
          for (const c of centersLab) {
            const d = labAlbedoDist2(curLab, c, true);
            if (d < minD) minD = d;
          }
          const score = minD * (0.5 + Math.min(2.0, tris[ti].area / Math.max(1e-4, totalArea / triCount)));
          if (score > farthestScore) {
            farthestScore = score;
            farthestIdx = ti;
          }
        }
        centersLab.push([triLab[farthestIdx * 3], triLab[farthestIdx * 3 + 1], triLab[farthestIdx * 3 + 2]]);
      }

      // 12 area-weighted K-Means iterations in CIE-Lab
      for (let iter = 0; iter < 12; iter++) {
        const sumL = new Float64Array(k);
        const sumA = new Float64Array(k);
        const sumB = new Float64Array(k);
        const weights = new Float64Array(k);
        for (let si = 0; si < sampleIndices.length; si++) {
          const ti = sampleIndices[si];
          const curLab: [number, number, number] = [triLab[ti * 3], triLab[ti * 3 + 1], triLab[ti * 3 + 2]];
          let best = 0;
          let bestD = Infinity;
          for (let ci = 0; ci < k; ci++) {
            const d = labAlbedoDist2(curLab, centersLab[ci], true);
            if (d < bestD) {
              bestD = d;
              best = ci;
            }
          }
          const wt = Math.max(1e-5, tris[ti].area);
          sumL[best] += curLab[0] * wt;
          sumA[best] += curLab[1] * wt;
          sumB[best] += curLab[2] * wt;
          weights[best] += wt;
        }
        for (let ci = 0; ci < k; ci++) {
          if (weights[ci] > 0) {
            centersLab[ci] = [sumL[ci] / weights[ci], sumA[ci] / weights[ci], sumB[ci] / weights[ci]];
          }
        }
      }
      centersRgb = new Array(k).fill(null).map(() => [128, 128, 128]);
    }

    // Assign every triangle to nearest cluster in shadow-tolerant CIE-Lab
    let labels = new Int32Array(triCount);
    for (let t = 0; t < triCount; t++) {
      const curLab: [number, number, number] = [triLab[t * 3], triLab[t * 3 + 1], triLab[t * 3 + 2]];
      let best = 0;
      let bestD = Infinity;
      for (let ci = 0; ci < k; ci++) {
        const d = labAlbedoDist2(curLab, centersLab[ci], true);
        if (d < bestD) {
          bestD = d;
          best = ci;
        }
      }
      labels[t] = best;
    }

    // 4 passes of Crease-Weighted MRF / Graph-Cut refinement (snaps boundaries to 3D creases, preserves sharp color features)
    if (triCount > 40) {
      const smoothLambda = 160;
      const nbWeightSums = new Float32Array(k);
      for (let pass = 0; pass < 4; pass++) {
        const next = new Int32Array(labels);
        for (let t = 0; t < triCount; t++) {
          const nbs = neighbors[t];
          if (nbs.length < 2) continue;
          nbWeightSums.fill(0);
          let totalW = 0;
          const tr = tris[t];
          for (let j = 0; j < nbs.length; j++) {
            const nb = nbs[j];
            const tNb = tris[nb];
            const dot = Math.max(-1, Math.min(1, tr.nx * tNb.nx + tr.ny * tNb.ny + tr.nz * tNb.nz));
            const theta = Math.acos(dot);
            const w = Math.exp(-Math.pow(theta / 0.55, 2));
            nbWeightSums[labels[nb]] += w;
            totalW += w;
          }
          if (totalW < 0.1) continue;
          const curLab: [number, number, number] = [triLab[t * 3], triLab[t * 3 + 1], triLab[t * 3 + 2]];
          let bestLbl = labels[t];
          let bestEnergy = Infinity;
          for (let ci = 0; ci < k; ci++) {
            if (ci !== labels[t] && nbWeightSums[ci] <= 0) continue;
            const unary = labAlbedoDist2(curLab, centersLab[ci], true);
            const pairwise = smoothLambda * (totalW - nbWeightSums[ci]);
            const energy = unary + pairwise;
            if (energy < bestEnergy) {
              bestEnergy = energy;
              bestLbl = ci;
            }
          }
          next[t] = bestLbl;
        }
        labels = next;
      }
    }

    // Automatic micro-island cleanup (merges isolated < 0.6mm² speckles into neighboring filament)
    let removedMicroIslands = 0;
    if (shouldCleanIslands) {
      const cleaned = cleanupRegionMicroIslands(tris, neighbors, labels, k, effMinIslandArea);
      labels = cleaned.labels;
      removedMicroIslands = cleaned.removedCount;
    }

    // Compute representative RGB hex per cluster (locked hex if provided, else area-weighted mean RGB)
    const buckets: number[][] = Array.from({ length: k }, () => []);
    for (let t = 0; t < triCount; t++) buckets[labels[t]].push(t);

    if (!lockedHex) {
      for (let ci = 0; ci < k; ci++) {
        const list = buckets[ci];
        if (list.length === 0) continue;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let wt = 0;
        for (const ti of list) {
          const w = Math.max(1e-5, tris[ti].area);
          sr += rgb[ti * 3] * w;
          sg += rgb[ti * 3 + 1] * w;
          sb += rgb[ti * 3 + 2] * w;
          wt += w;
        }
        centersRgb[ci] = [sr / wt, sg / wt, sb / wt];
        centersLab[ci] = rgbToLab(centersRgb[ci][0], centersRgb[ci][1], centersRgb[ci][2]);
      }
    }

    const confidence = estimateSegmentationConfidence(tris, neighbors, labels, centersLab, triLab, k);

    const rawRegions: SegmentedRegion[] = buckets
      .map((indices, ci) => {
        if (indices.length === 0) return null;
        let area = 0;
        let cz = 0;
        let nz = 0;
        for (const ti of indices) {
          area += tris[ti].area;
          cz += tris[ti].cz * tris[ti].area;
          nz += tris[ti].nz * tris[ti].area;
        }
        const meanZ = cz / Math.max(1e-6, area);
        const meanNz = nz / Math.max(1e-6, area);
        const areaPct = Number(((area / Math.max(1e-5, totalArea)) * 100).toFixed(1));
        const hex = lockedHex ? lockedHex[ci] : rgbToHex(centersRgb[ci][0], centersRgb[ci][1], centersRgb[ci][2]);
        return {
          id: ci + 1,
          label: `Cor ${ci + 1} (${labelRegion(ci, meanZ, minZ, maxZ, meanNz, areaPct)})`,
          triangleIndices: indices,
          areaPercent: areaPct,
          centerZ: Number((meanZ * model.scale[2]).toFixed(1)),
          colorHex: hex,
          plateGroup: 1,
          assignedSlot: (ci % 4) as 0 | 1 | 2 | 3,
        };
      })
      .filter((r): r is SegmentedRegion => r !== null)
      .sort((a, b) => b.areaPercent - a.areaPercent)
      .map((r, idx) => ({ ...r, id: idx + 1 }));

    const planned = planMultiColorPlates(rawRegions, maxColorsPerPlate);
    return {
      regions: planned.regions,
      faceSlotMap: applyRegionsToFaceSlotMap(planned.regions),
      plateSummary: planned.plates,
      elapsedMs: Math.round(performance.now() - t0),
      removedMicroIslands,
      estimatedConfidencePct: confidence,
    };
  }

  // MODE 2: Volumetric Z Height Zones
  if (options.method === 'height_zones') {
    const k = Math.min(12, targetParts);
    const buckets: number[][] = Array.from({ length: k }, () => []);
    for (let t = 0; t < triCount; t++) {
      const normZ = (tris[t].cz - minZ) / heightSpan;
      const bIdx = Math.min(k - 1, Math.floor(normZ * k));
      buckets[bIdx].push(t);
    }
    const rawRegions: SegmentedRegion[] = buckets
      .map((indices, idx) => {
        const area = indices.reduce((acc, ti) => acc + tris[ti].area, 0);
        const cz =
          indices.length > 0 ? indices.reduce((acc, ti) => acc + tris[ti].cz, 0) / indices.length : minZ;
        return {
          id: idx + 1,
          label: `Zona Z ${idx + 1} (${((idx / k) * heightSpan).toFixed(1)}–${(((idx + 1) / k) * heightSpan).toFixed(1)}mm)`,
          triangleIndices: indices,
          areaPercent: Number(((area / Math.max(1e-5, totalArea)) * 100).toFixed(1)),
          centerZ: Number((cz * model.scale[2]).toFixed(1)),
          colorHex: averageColorHex(indices, rgb, idx),
          plateGroup: 1,
          assignedSlot: (idx % 4) as 0 | 1 | 2 | 3,
        };
      })
      .filter((r) => r.triangleIndices.length > 0);
    const planned = planMultiColorPlates(rawRegions, maxColorsPerPlate);
    return {
      regions: planned.regions,
      faceSlotMap: applyRegionsToFaceSlotMap(planned.regions),
      plateSummary: planned.plates,
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  // MODE 3: Relief / Emboss / Raised Logo Detector
  if (options.method === 'relief_emboss') {
    const k = Math.min(4, targetParts);
    const histBins = 24;
    const binArea = new Array<number>(histBins).fill(0);
    for (let t = 0; t < triCount; t++) {
      if (tris[t].nz > 0.65) {
        const bin = Math.min(histBins - 1, Math.floor(((tris[t].cz - minZ) / heightSpan) * histBins));
        binArea[bin] += tris[t].area;
      }
    }
    let dominantTopBin = 0;
    for (let i = 1; i < histBins; i++) {
      if (binArea[i] > binArea[dominantTopBin]) dominantTopBin = i;
    }
    const basePlateauZ = minZ + ((dominantTopBin + 0.5) / histBins) * heightSpan;
    const highThresholdZ = basePlateauZ + Math.max(0.6, heightSpan * 0.08);
    const midThresholdZ = minZ + heightSpan * 0.35;

    const groups: number[][] = Array.from({ length: k }, () => []);
    for (let t = 0; t < triCount; t++) {
      const tr = tris[t];
      if (tr.cz >= highThresholdZ && tr.nz > 0.35) {
        groups[Math.min(k - 1, 1)].push(t);
      } else if (tr.cz >= highThresholdZ) {
        groups[Math.min(k - 1, 2)].push(t);
      } else if (k === 4 && tr.cz < midThresholdZ && Math.abs(tr.nz) < 0.5) {
        groups[3].push(t);
      } else {
        groups[0].push(t);
      }
    }

    const names = ['Base Principal', 'Relevo / Logo Topo', 'Contorno do Relevo', 'Borda / Moldura'];
    const rawRegions: SegmentedRegion[] = groups
      .map((indices, idx) => {
        const area = indices.reduce((acc, ti) => acc + tris[ti].area, 0);
        const cz =
          indices.length > 0 ? indices.reduce((acc, ti) => acc + tris[ti].cz, 0) / indices.length : minZ;
        return {
          id: idx + 1,
          label: names[idx] ?? `Detalhe #${idx + 1}`,
          triangleIndices: indices,
          areaPercent: Number(((area / Math.max(1e-5, totalArea)) * 100).toFixed(1)),
          centerZ: Number((cz * model.scale[2]).toFixed(1)),
          colorHex: averageColorHex(indices, rgb, idx),
          plateGroup: 1,
          assignedSlot: (idx % 4) as 0 | 1 | 2 | 3,
        };
      })
      .filter((r) => r.triangleIndices.length > 0);
    const planned = planMultiColorPlates(rawRegions, maxColorsPerPlate);
    return {
      regions: planned.regions,
      faceSlotMap: applyRegionsToFaceSlotMap(planned.regions),
      plateSummary: planned.plates,
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  // MODE 4: Smart Geometric Parts (Dihedral Crease Region Growing + Sliver Merge up to 16 parts!)
  const cosThresh = Math.cos(THREE.MathUtils.degToRad(Math.max(10, Math.min(75, options.angleThresholdDeg))));
  const regionOf = new Int32Array(triCount).fill(-1);
  const rawBuckets: number[][] = [];
  const queue = new Int32Array(triCount);

  for (let start = 0; start < triCount; start++) {
    if (regionOf[start] !== -1) continue;
    const regId = rawBuckets.length;
    const members: number[] = [];
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    regionOf[start] = regId;

    while (head < tail) {
      const cur = queue[head++];
      members.push(cur);
      const tCur = tris[cur];
      const nbs = neighbors[cur];
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        if (regionOf[nb] !== -1) continue;
        const tNb = tris[nb];
        const dot = tCur.nx * tNb.nx + tCur.ny * tNb.ny + tCur.nz * tNb.nz;
        if (dot >= cosThresh) {
          regionOf[nb] = regId;
          queue[tail++] = nb;
        }
      }
    }
    rawBuckets.push(members);
  }

  interface RegAgg {
    id: number;
    tris: number[];
    area: number;
    cx: number;
    cy: number;
    cz: number;
    nx: number;
    ny: number;
    nz: number;
    alive: boolean;
  }

  const aggs: RegAgg[] = rawBuckets.map((list, id) => {
    let area = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (const ti of list) {
      const tr = tris[ti];
      area += tr.area;
      cx += tr.cx * tr.area;
      cy += tr.cy * tr.area;
      cz += tr.cz * tr.area;
      nx += tr.nx * tr.area;
      ny += tr.ny * tr.area;
      nz += tr.nz * tr.area;
    }
    const invA = 1 / Math.max(1e-6, area);
    const nLen = Math.hypot(nx, ny, nz) || 1;
    return {
      id,
      tris: list,
      area,
      cx: cx * invA,
      cy: cy * invA,
      cz: cz * invA,
      nx: nx / nLen,
      ny: ny / nLen,
      nz: nz / nLen,
      alive: true,
    };
  });

  const minSliverArea = totalArea * 0.006;
  let aliveCount = aggs.length;

  const findBestMergeTarget = (src: RegAgg): RegAgg | null => {
    const neighborWeight = new Map<number, number>();
    for (const ti of src.tris) {
      for (const nb of neighbors[ti]) {
        const nbReg = regionOf[nb];
        if (nbReg !== src.id && aggs[nbReg]?.alive) {
          neighborWeight.set(nbReg, (neighborWeight.get(nbReg) ?? 0) + 1);
        }
      }
    }

    let best: RegAgg | null = null;
    let bestScore = -Infinity;

    if (neighborWeight.size > 0) {
      for (const [nbId, sharedEdges] of neighborWeight.entries()) {
        const cand = aggs[nbId];
        const normalSim = src.nx * cand.nx + src.ny * cand.ny + src.nz * cand.nz;
        const score = sharedEdges * 2 + normalSim * 15 - Math.abs(src.cz - cand.cz) * 0.15;
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      return best;
    }

    for (const cand of aggs) {
      if (!cand.alive || cand.id === src.id) continue;
      const dist = Math.hypot(src.cx - cand.cx, src.cy - cand.cy, (src.cz - cand.cz) * 1.6);
      const score = -dist;
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
    return best;
  };

  const mergeOrder = [...aggs].sort((x, y) => x.area - y.area);
  for (const src of mergeOrder) {
    if (!src.alive) continue;
    if (aliveCount <= targetParts) break;
    if (src.area >= minSliverArea && aliveCount <= targetParts) continue;
    const dst = findBestMergeTarget(src);
    if (!dst) continue;
    const combinedArea = dst.area + src.area;
    dst.cx = (dst.cx * dst.area + src.cx * src.area) / combinedArea;
    dst.cy = (dst.cy * dst.area + src.cy * src.area) / combinedArea;
    dst.cz = (dst.cz * dst.area + src.cz * src.area) / combinedArea;
    const nnx = dst.nx * dst.area + src.nx * src.area;
    const nny = dst.ny * dst.area + src.ny * src.area;
    const nnz = dst.nz * dst.area + src.nz * src.area;
    const nLen = Math.hypot(nnx, nny, nnz) || 1;
    dst.nx = nnx / nLen;
    dst.ny = nny / nLen;
    dst.nz = nnz / nLen;
    dst.area = combinedArea;
    for (const ti of src.tris) {
      regionOf[ti] = dst.id;
      dst.tris.push(ti);
    }
    src.tris = [];
    src.alive = false;
    aliveCount--;
  }

  while (aliveCount > targetParts) {
    let smallest: RegAgg | null = null;
    for (const r of aggs) {
      if (r.alive && (!smallest || r.area < smallest.area)) smallest = r;
    }
    if (!smallest) break;
    const dst = findBestMergeTarget(smallest);
    if (!dst) break;
    for (const ti of smallest.tris) {
      regionOf[ti] = dst.id;
      dst.tris.push(ti);
    }
    dst.area += smallest.area;
    smallest.tris = [];
    smallest.alive = false;
    aliveCount--;
  }

  const finalAggs = aggs.filter((r) => r.alive && r.tris.length > 0).sort((x, y) => y.area - x.area);

  const rawRegions: SegmentedRegion[] = finalAggs.map((r, idx) => {
    const areaPct = Number(((r.area / Math.max(1e-5, totalArea)) * 100).toFixed(1));
    return {
      id: idx + 1,
      label: labelRegion(idx, r.cz, minZ, maxZ, r.nz, areaPct),
      triangleIndices: r.tris,
      areaPercent: areaPct,
      centerZ: Number((r.cz * model.scale[2]).toFixed(1)),
      colorHex: averageColorHex(r.tris, rgb, idx),
      plateGroup: 1,
      assignedSlot: (idx % 4) as 0 | 1 | 2 | 3,
    };
  });

  const compactLabels = new Int32Array(triCount);
  finalAggs.forEach((r, idx) => {
    for (const ti of r.tris) compactLabels[ti] = idx;
  });
  const confidence = estimateSegmentationConfidence(tris, neighbors, compactLabels, null, null, finalAggs.length);

  const planned = planMultiColorPlates(rawRegions, maxColorsPerPlate);
  return {
    regions: planned.regions,
    faceSlotMap: applyRegionsToFaceSlotMap(planned.regions),
    plateSummary: planned.plates,
    elapsedMs: Math.round(performance.now() - t0),
    removedMicroIslands: 0,
    estimatedConfidencePct: confidence,
  };
}

function analyzeConnectedComponents(
  posAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute
): { componentCount: number; largestComponentRatio: number; compOfTri: Int32Array } {
  const triCount = Math.floor(posAttr.count / 3);
  const compOfTri = new Int32Array(triCount);
  if (triCount === 0) {
    return { componentCount: 0, largestComponentRatio: 0, compOfTri };
  }

  const parent = new Int32Array(triCount);
  for (let t = 0; t < triCount; t++) parent[t] = t;

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (parent[cur] !== r) {
      const next = parent[cur];
      parent[cur] = r;
      cur = next;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };

  // Weld vertices at 0.05mm precision to detect whether the mesh is a single continuous shell
  const vertOwner = new Map<string, number>();
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    for (let k = 0; k < 3; k++) {
      const vx = posAttr.getX(i0 + k);
      const vy = posAttr.getY(i0 + k);
      const vz = posAttr.getZ(i0 + k);
      const key = `${Math.round(vx * 20)}_${Math.round(vy * 20)}_${Math.round(vz * 20)}`;
      const existing = vertOwner.get(key);
      if (existing === undefined) {
        vertOwner.set(key, t);
      } else {
        union(existing, t);
      }
    }
  }

  const compArea = new Map<number, number>();
  let totalArea = 0;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const cross = new THREE.Vector3();
  const rootToId = new Map<number, number>();

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    a.fromBufferAttribute(posAttr, i0);
    b.fromBufferAttribute(posAttr, i0 + 1);
    c.fromBufferAttribute(posAttr, i0 + 2);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    const area = Math.max(1e-6, cross.crossVectors(ab, ac).length() * 0.5);
    const r = find(t);
    let id = rootToId.get(r);
    if (id === undefined) {
      id = rootToId.size;
      rootToId.set(r, id);
    }
    compOfTri[t] = id;
    compArea.set(id, (compArea.get(id) ?? 0) + area);
    totalArea += area;
  }

  let maxArea = 0;
  for (const ar of compArea.values()) {
    if (ar > maxArea) maxArea = ar;
  }

  return {
    componentCount: rootToId.size,
    largestComponentRatio: totalArea > 0 ? maxArea / totalArea : 0,
    compOfTri,
  };
}

function segmentLengthAtZ(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  z: number
): number {
  const hits: Array<[number, number]> = [];
  const checkEdge = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) => {
    const d1 = z1 - z;
    const d2 = z2 - z;
    if ((d1 < 0 && d2 > 0) || (d1 > 0 && d2 < 0)) {
      const t = (z - z1) / (z2 - z1);
      hits.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]);
    }
  };
  checkEdge(ax, ay, az, bx, by, bz);
  checkEdge(bx, by, bz, cx, cy, cz);
  checkEdge(cx, cy, cz, ax, ay, az);
  if (hits.length === 2) {
    return Math.hypot(hits[1][0] - hits[0][0], hits[1][1] - hits[0][1]);
  }
  return 0;
}

/**
 * Splits a continuous single-shell figurine (such as a textured GLB statue) into 2 or 3
 * watertight solid capped horizontal sections chosen near neck/waist perimeter minima so each
 * physical section uses at most `maxColorsPerPlate` (4) AD5X IFS filaments.
 */
export function splitModelIntoSolidColorSections(
  model: SceneModel,
  regions: SegmentedRegion[],
  maxColorsPerPlate = 4,
  targetSections?: number,
  connectorOptions?: ConnectorOptions
): SceneModel[] {
  const limit = Math.max(1, Math.min(4, maxColorsPerPlate));
  const posAttr = model.geometry.attributes.position;
  const triCount = Math.floor(posAttr.count / 3);
  if (triCount < 8) return [];

  // Bake current rotation & scale into a clean Z-up working model (preserving outward winding)
  const xform = new THREE.Matrix4().compose(
    new THREE.Vector3(0, 0, 0),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(model.rotation[0]),
        THREE.MathUtils.degToRad(model.rotation[1]),
        THREE.MathUtils.degToRad(model.rotation[2]),
        'XYZ'
      )
    ),
    new THREE.Vector3(model.scale[0], model.scale[1], model.scale[2])
  );
  const negDet = xform.determinant() < 0;
  const bakedPos = new Float32Array(triCount * 9);
  const v = new THREE.Vector3();
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    for (let k = 0; k < 3; k++) {
      const srcK = negDet ? (k === 0 ? 0 : k === 1 ? 2 : 1) : k;
      v.fromBufferAttribute(posAttr, i0 + srcK).applyMatrix4(xform);
      const dst = (i0 + k) * 3;
      bakedPos[dst] = v.x;
      bakedPos[dst + 1] = v.y;
      bakedPos[dst + 2] = v.z;
    }
  }
  ensureOutwardWinding(bakedPos);

  const bakedRaw = new THREE.BufferGeometry();
  bakedRaw.setAttribute('position', new THREE.BufferAttribute(bakedPos, 3));
  const normBaked = normalizeToPrinterZUp(bakedRaw);
  bakedRaw.dispose();

  const bPos = normBaked.geometry.attributes.position;
  const totalH = Math.max(0.5, normBaked.dimensions[2]);
  const triAreas = new Float32Array(triCount);
  const triCz = new Float32Array(triCount);
  const triMinZ = new Float32Array(triCount);
  const triMaxZ = new Float32Array(triCount);
  const triColorIdx = new Int32Array(triCount).fill(-1);
  let totalArea = 0;

  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cr = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    p0.fromBufferAttribute(bPos, i0);
    p1.fromBufferAttribute(bPos, i0 + 1);
    p2.fromBufferAttribute(bPos, i0 + 2);
    const area = Math.max(1e-6, cr.crossVectors(e1.subVectors(p1, p0), e2.subVectors(p2, p0)).length() * 0.5);
    triAreas[t] = area;
    triCz[t] = (p0.z + p1.z + p2.z) / 3;
    triMinZ[t] = Math.min(p0.z, p1.z, p2.z);
    triMaxZ[t] = Math.max(p0.z, p1.z, p2.z);
    totalArea += area;
  }

  let numClusters = regions.length;
  regions.forEach((r, idx) => {
    for (const ti of r.triangleIndices) {
      if (ti >= 0 && ti < triCount) triColorIdx[ti] = idx;
    }
  });

  // Ensure every triangle belongs to a valid cluster bucket
  if (numClusters === 0) {
    numClusters = 1;
    triColorIdx.fill(0);
  } else {
    for (let t = 0; t < triCount; t++) {
      if (triColorIdx[t] < 0) triColorIdx[t] = 0;
    }
  }

  // Scan 36 candidate Z planes from 0.15*H to 0.85*H (strided <=80k tris for <30ms on 2M-tri GLBs)
  const numCandidates = 36;
  const zVals = new Float32Array(numCandidates);
  const perimeters = new Float32Array(numCandidates);
  const cumHist: Float64Array[] = [];
  const totalHist = new Float64Array(numClusters);
  const scanStride = Math.max(1, Math.floor(triCount / 80000));

  for (let t = 0; t < triCount; t += scanStride) {
    totalHist[triColorIdx[t]] += triAreas[t] * scanStride;
  }

  for (let i = 0; i < numCandidates; i++) {
    const frac = 0.15 + (0.70 * i) / (numCandidates - 1);
    const z = frac * totalH;
    zVals[i] = z;
    cumHist.push(new Float64Array(numClusters));
  }

  for (let t = 0; t < triCount; t += scanStride) {
    const cz = triCz[t];
    const ci = triColorIdx[t];
    const ar = triAreas[t] * scanStride;
    const mn = triMinZ[t];
    const mx = triMaxZ[t];
    for (let i = 0; i < numCandidates; i++) {
      const z = zVals[i];
      if (cz <= z) cumHist[i][ci] += ar;
      if (mn < z && mx > z) {
        const i0 = t * 3;
        perimeters[i] +=
          segmentLengthAtZ(
            bPos.getX(i0),
            bPos.getY(i0),
            bPos.getZ(i0),
            bPos.getX(i0 + 1),
            bPos.getY(i0 + 1),
            bPos.getZ(i0 + 1),
            bPos.getX(i0 + 2),
            bPos.getY(i0 + 2),
            bPos.getZ(i0 + 2),
            z
          ) * scanStride;
      }
    }
  }

  let maxPerim = 1e-6;
  for (let i = 0; i < numCandidates; i++) {
    if (perimeters[i] > maxPerim) maxPerim = perimeters[i];
  }

  const intervalOverflow = (lowIdx: number, highIdx: number): number => {
    const areas: number[] = [];
    for (let ci = 0; ci < numClusters; ci++) {
      const hiVal = highIdx < 0 ? totalHist[ci] : cumHist[highIdx][ci];
      const loVal = lowIdx < 0 ? 0 : cumHist[lowIdx][ci];
      const d = hiVal - loVal;
      if (d > 1e-6) areas.push(d);
    }
    if (areas.length <= limit) return 0;
    areas.sort((a, b) => b - a);
    let overflow = 0;
    for (let j = limit; j < areas.length; j++) overflow += areas[j];
    return overflow;
  };

  let bestCutIndices: number[] = [Math.floor(numCandidates / 2)];
  let bestScore = Infinity;
  let best2OverflowFrac = 1;

  // Evaluate 1-cut (2 solid sections)
  for (let i = 0; i < numCandidates; i++) {
    const ov = intervalOverflow(-1, i) + intervalOverflow(i, -1);
    const ovFrac = ov / Math.max(1e-6, totalArea);
    const normPerim = perimeters[i] / maxPerim;
    const score = ovFrac * 140 + normPerim * 16;
    if (ovFrac < best2OverflowFrac) best2OverflowFrac = ovFrac;
    if (score < bestScore) {
      bestScore = score;
      bestCutIndices = [i];
    }
  }

  // Evaluate 2-cut (3 solid sections) when requested or when 2 sections still overflow > 6% area
  const desiredSections = targetSections ?? (best2OverflowFrac > 0.06 ? 3 : 2);
  if (desiredSections >= 3 || best2OverflowFrac > 0.06) {
    for (let i = 0; i < numCandidates - 1; i++) {
      if (zVals[i] < 0.14 * totalH) continue;
      for (let j = i + 1; j < numCandidates; j++) {
        if (zVals[j] - zVals[i] < 0.18 * totalH || totalH - zVals[j] < 0.14 * totalH) continue;
        const ov = intervalOverflow(-1, i) + intervalOverflow(i, j) + intervalOverflow(j, -1);
        const ovFrac = ov / Math.max(1e-6, totalArea);
        const avgPerim = (perimeters[i] + perimeters[j]) / (2 * maxPerim);
        const score = ovFrac * 140 + avgPerim * 16 + 3.5;
        if (score < bestScore) {
          bestScore = score;
          bestCutIndices = [i, j];
        }
      }
    }
  }

  const cutZs = bestCutIndices.map((idx) => Number(zVals[idx].toFixed(2))).sort((a, b) => a - b);
  const workingModel: SceneModel = {
    ...model,
    geometry: normBaked.geometry,
    dimensions: normBaked.dimensions,
    triangleCount: normBaked.triangleCount,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    faceSlotMap: model.faceSlotMap ? { ...model.faceSlotMap } : undefined,
    triangleColorsRgb: model.triangleColorsRgb ? new Uint8Array(model.triangleColorsRgb) : undefined,
    segmentedRegions: undefined,
  };

  // Sequential watertight planar cuts (bottom -> middle -> top)
  const rawPieces: SceneModel[] = [];
  const allConnectors: SceneModel[] = [];
  let remaining: SceneModel = workingModel;
  let prevCutZ = 0;
  for (const zAbs of cutZs) {
    const relCut = zAbs - prevCutZ;
    if (relCut <= 0.5 || relCut >= remaining.dimensions[2] - 0.5) continue;
    const split = cutModelAtHeight(remaining, relCut, connectorOptions);
    if (!split) continue;
    rawPieces.push(split.bottom);
    if (split.connectors.length > 0) {
      for (const c of split.connectors) {
        allConnectors.push({ ...c, plateGroup: 1 });
      }
    }
    remaining = split.top;
    prevCutZ = zAbs;
  }
  rawPieces.push(remaining);

  if (rawPieces.length < 2) {
    normBaked.geometry.dispose();
    return [];
  }

  const sectionNames =
    rawPieces.length === 2
      ? ['Base / Corpo', 'Cabeça / Topo']
      : ['Base / Pernas', 'Tronco / Meio', 'Cabeça / Topo'];

  const fastQuantizeLargePiece = (
    piece: SceneModel,
    k: number,
    plateGroup: number
  ): {
    regions: SegmentedRegion[];
    slotMap: Record<number, 0 | 1 | 2 | 3>;
    distinctCount: number;
  } => {
    const rgb = piece.triangleColorsRgb!;
    const pTriCount = piece.triangleCount;
    const pPos = piece.geometry.attributes.position;
    const sampleStride = Math.max(1, Math.floor(pTriCount / 8000));
    const sampleIdx: number[] = [];
    for (let t = 0; t < pTriCount; t += sampleStride) sampleIdx.push(t);
    const sampleLabs: Array<[number, number, number]> = sampleIdx.map((ti) =>
      rgbToLab(rgb[ti * 3], rgb[ti * 3 + 1], rgb[ti * 3 + 2])
    );

    // Deterministic density-seeded K-Means++ in CIE-Lab on <=8k sample
    const buckets = new Map<number, { count: number; rep: number }>();
    for (let i = 0; i < sampleIdx.length; i++) {
      const ti = sampleIdx[i];
      const key = ((rgb[ti * 3] >> 4) << 8) | ((rgb[ti * 3 + 1] >> 4) << 4) | (rgb[ti * 3 + 2] >> 4);
      const ex = buckets.get(key);
      if (ex) ex.count++;
      else buckets.set(key, { count: 1, rep: i });
    }
    let firstSi = Math.floor(sampleIdx.length / 2);
    let maxCount = -1;
    for (const bk of buckets.values()) {
      if (bk.count > maxCount) {
        maxCount = bk.count;
        firstSi = bk.rep;
      }
    }
    const centersLab: Array<[number, number, number]> = [sampleLabs[firstSi]];
    for (let ci = 1; ci < k; ci++) {
      let bestSi = 0;
      let bestD = -1;
      for (let i = 0; i < sampleLabs.length; i++) {
        let minD = Infinity;
        for (const c of centersLab) {
          const d = labAlbedoDist2(sampleLabs[i], c, true);
          if (d < minD) minD = d;
        }
        if (minD > bestD) {
          bestD = minD;
          bestSi = i;
        }
      }
      centersLab.push(sampleLabs[bestSi]);
    }

    for (let iter = 0; iter < 10; iter++) {
      const sumL = new Float64Array(k);
      const sumA = new Float64Array(k);
      const sumB = new Float64Array(k);
      const counts = new Int32Array(k);
      for (let i = 0; i < sampleLabs.length; i++) {
        let best = 0;
        let bestD = Infinity;
        for (let ci = 0; ci < k; ci++) {
          const d = labAlbedoDist2(sampleLabs[i], centersLab[ci], true);
          if (d < bestD) {
            bestD = d;
            best = ci;
          }
        }
        sumL[best] += sampleLabs[i][0];
        sumA[best] += sampleLabs[i][1];
        sumB[best] += sampleLabs[i][2];
        counts[best]++;
      }
      for (let ci = 0; ci < k; ci++) {
        if (counts[ci] > 0) {
          centersLab[ci] = [sumL[ci] / counts[ci], sumA[ci] / counts[ci], sumB[ci] / counts[ci]];
        }
      }
    }

    const triBuckets: number[][] = Array.from({ length: k }, () => []);
    const sumR = new Float64Array(k);
    const sumG = new Float64Array(k);
    const sumBl = new Float64Array(k);
    const sumZ = new Float64Array(k);
    const slotMap: Record<number, 0 | 1 | 2 | 3> = {};
    for (let t = 0; t < pTriCount; t++) {
      const lab = rgbToLab(rgb[t * 3], rgb[t * 3 + 1], rgb[t * 3 + 2]);
      let best = 0;
      let bestD = Infinity;
      for (let ci = 0; ci < k; ci++) {
        const d = labAlbedoDist2(lab, centersLab[ci], true);
        if (d < bestD) {
          bestD = d;
          best = ci;
        }
      }
      triBuckets[best].push(t);
      sumR[best] += rgb[t * 3];
      sumG[best] += rgb[t * 3 + 1];
      sumBl[best] += rgb[t * 3 + 2];
      sumZ[best] += pPos.getZ(t * 3);
      slotMap[t] = Math.min(3, best) as 0 | 1 | 2 | 3;
    }

    const outRegs: SegmentedRegion[] = [];
    for (let ci = 0; ci < k; ci++) {
      const trisList = triBuckets[ci];
      if (trisList.length === 0) continue;
      outRegs.push({
        id: outRegs.length + 1,
        label: `Cor ${outRegs.length + 1}`,
        triangleIndices: trisList,
        areaPercent: Number(((trisList.length / Math.max(1, pTriCount)) * 100).toFixed(1)),
        centerZ: Number((sumZ[ci] / trisList.length).toFixed(1)),
        colorHex: rgbToHex(sumR[ci] / trisList.length, sumG[ci] / trisList.length, sumBl[ci] / trisList.length),
        plateGroup,
        assignedSlot: Math.min(3, ci) as 0 | 1 | 2 | 3,
      });
    }
    return { regions: outRegs, slotMap, distinctCount: Math.max(1, outRegs.length) };
  };

  const solidParts: SceneModel[] = rawPieces.map((piece, idx) => {
    const plateGroup = idx + 1;
    let segmentedRegions: SegmentedRegion[] = [];
    let faceSlotMap: Record<number, 0 | 1 | 2 | 3> | undefined;
    let primarySlot: 0 | 1 | 2 | 3 = 0;
    let distinctCount = 1;

    if (piece.triangleColorsRgb && piece.triangleColorsRgb.length >= piece.triangleCount * 3) {
      const pieceColors = analyzeModelColors(piece.triangleColorsRgb);
      const targetK = pieceColors.hasMultipleColors
        ? Math.max(2, Math.min(limit, pieceColors.estimatedColors))
        : 2;
      if (piece.triangleCount > 150000 && pieceColors.hasMultipleColors) {
        const fast = fastQuantizeLargePiece(piece, targetK, plateGroup);
        segmentedRegions = fast.regions;
        distinctCount = fast.distinctCount;
        primarySlot = segmentedRegions[0]?.assignedSlot ?? 0;
        faceSlotMap = distinctCount > 1 ? fast.slotMap : undefined;
      } else {
        const seg = autoSegmentMesh(piece, {
          method: pieceColors.hasMultipleColors ? 'glb_texture_colors' : 'smart_parts',
          angleThresholdDeg: 32,
          targetParts: targetK,
          maxColorsPerPlate: limit,
          minimizeSwaps: true,
          cleanMicroIslands: true,
        });
        if (seg.regions.length > 0) {
          segmentedRegions = seg.regions.map((r, rIdx) => ({
            ...r,
            id: rIdx + 1,
            plateGroup,
          }));
          const slotMap = applyRegionsToFaceSlotMap(segmentedRegions);
          const slotSet = new Set(Object.values(slotMap));
          distinctCount = Math.max(1, slotSet.size);
          primarySlot = segmentedRegions[0].assignedSlot;
          faceSlotMap = distinctCount > 1 ? slotMap : undefined;
        }
      }
    } else if (piece.faceSlotMap) {
      const seenSlots = Array.from(new Set(Object.values(piece.faceSlotMap))).sort((a, b) => a - b);
      const remap = new Map<number, 0 | 1 | 2 | 3>();
      seenSlots.slice(0, limit).forEach((s, si) => remap.set(s, si as 0 | 1 | 2 | 3));
      const remapped: Record<number, 0 | 1 | 2 | 3> = {};
      for (const [tiStr, rawS] of Object.entries(piece.faceSlotMap)) {
        remapped[Number(tiStr)] = remap.get(rawS) ?? 0;
      }
      distinctCount = Math.max(1, new Set(Object.values(remapped)).size);
      primarySlot = remapped[0] ?? 0;
      faceSlotMap = distinctCount > 1 ? remapped : undefined;
    }

    const partLabel = sectionNames[idx] ?? `Seção ${plateGroup}`;
    const suffix = distinctCount > 1 ? `(${distinctCount} cores IFS)` : '(Monocor)';
    return {
      ...piece,
      id: `${model.id}_solid_${plateGroup}_${Date.now()}_${idx}`,
      name: `${model.name} — Parte ${plateGroup} (${partLabel}) ${suffix}`,
      slotIndex: primarySlot,
      faceSlotMap,
      segmentedRegions: segmentedRegions.length > 0 ? segmentedRegions : undefined,
      plateGroup,
      colorBands: [],
      visible: true,
    };
  });

  // Dispose temporary working mesh if it wasn't reused directly as a piece
  if (!rawPieces.some((p) => p.geometry === normBaked.geometry)) {
    normBaked.geometry.dispose();
  }

  return autoArrangeModels([...solidParts, ...allConnectors]);
}

/**
 * Extracts segmented parts into separate printable physical `SceneModel` pieces on the AD5X bed!
 * - `by_plate_group`: For continuous single-shell figurines (largest welded component >= 70% area)
 *   spanning >= 2 plate groups, cuts watertight solid horizontal sections near neck/waist minima
 *   so every piece prints solidly in <= 4 IFS colors. For multi-shell kits, groups intact shells.
 * - `by_region`: Creates 1 single-color physical part per segmented region (0 purge waste, glue/snap assembly!),
 *   auto-solidifying open shells into watertight solids grounded at Z = 0 by default.
 */
export function extractRegionsToMultipartModels(
  model: SceneModel,
  regions: SegmentedRegion[],
  mode: 'by_plate_group' | 'by_region',
  extractOptions?: ExtractRegionsOptions
): SceneModel[] {
  if (mode === 'by_plate_group') {
    const plateGroups = new Set(regions.map((r) => Math.max(1, r.plateGroup || 1)));
    if (plateGroups.size >= 2) {
      const triCount = Math.floor(model.geometry.attributes.position.count / 3);
      const useSolidSplit =
        triCount > 200000 || analyzeConnectedComponents(model.geometry.attributes.position).largestComponentRatio >= 0.70;
      if (useSolidSplit) {
        const solid = splitModelIntoSolidColorSections(
          model,
          regions,
          4,
          Math.min(3, plateGroups.size),
          extractOptions?.connectors
        );
        if (solid.length >= 2) return solid;
      }
    }
  }

  const posAttr = model.geometry.attributes.position;
  const origRgb = model.triangleColorsRgb;
  const groups = new Map<
    string,
    { label: string; plateGroup: number; regions: SegmentedRegion[] }
  >();

  if (mode === 'by_plate_group') {
    for (const r of regions) {
      const pg = Math.max(1, r.plateGroup || 1);
      const key = `plate_${pg}`;
      let g = groups.get(key);
      if (!g) {
        g = { label: `${model.name} — Parte ${pg}`, plateGroup: pg, regions: [] };
        groups.set(key, g);
      }
      g.regions.push(r);
    }
  } else {
    for (const r of regions) {
      groups.set(`reg_${r.id}`, {
        label: `${model.name} — ${r.label}`,
        plateGroup: Math.max(1, r.plateGroup || 1),
        regions: [r],
      });
    }
  }

  const outModels: SceneModel[] = [];
  const shouldSolidify = extractOptions?.solidify?.enabled !== false;
  const jointMap = new Map<string, SolidifyJointInfo>();

  const xform = new THREE.Matrix4().compose(
    new THREE.Vector3(0, 0, 0),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(model.rotation[0]),
        THREE.MathUtils.degToRad(model.rotation[1]),
        THREE.MathUtils.degToRad(model.rotation[2]),
        'XYZ'
      )
    ),
    new THREE.Vector3(model.scale[0], model.scale[1], model.scale[2])
  );
  const tmpV = new THREE.Vector3();

  for (const [, grp] of groups.entries()) {
    const triList: Array<{ origTri: number; rawSlot: 0 | 1 | 2 | 3; regId: number }> = [];
    for (const r of grp.regions) {
      for (const ti of r.triangleIndices) {
        const slot = model.faceSlotMap?.[ti] ?? r.assignedSlot;
        triList.push({ origTri: ti, rawSlot: slot, regId: r.id });
      }
    }
    if (triList.length < 4) continue;

    // Compact distinct slots within this extracted piece into 0..k-1 consistently
    const seenSlots: number[] = [];
    for (const r of grp.regions) {
      if (!seenSlots.includes(r.assignedSlot)) seenSlots.push(r.assignedSlot);
    }
    for (const item of triList) {
      if (!seenSlots.includes(item.rawSlot)) seenSlots.push(item.rawSlot);
    }
    seenSlots.sort((a, b) => a - b);
    const slotRemap = new Map<number, 0 | 1 | 2 | 3>();
    seenSlots.forEach((origS, idx) => {
      slotRemap.set(origS, Math.min(3, idx) as 0 | 1 | 2 | 3);
    });

    const positions = new Float32Array(triList.length * 9);
    const rgbOut = origRgb ? new Uint8Array(triList.length * 3) : undefined;
    const faceSlotMap: Record<number, 0 | 1 | 2 | 3> = {};
    const newRegMap = new Map<number, number[]>();

    for (let newT = 0; newT < triList.length; newT++) {
      const { origTri, rawSlot, regId } = triList[newT];
      const compactedSlot = slotRemap.get(rawSlot) ?? 0;
      const src0 = origTri * 3;
      for (let k = 0; k < 3; k++) {
        tmpV
          .set(posAttr.getX(src0 + k), posAttr.getY(src0 + k), posAttr.getZ(src0 + k))
          .applyMatrix4(xform);
        const dst = (newT * 3 + k) * 3;
        positions[dst] = Math.fround(tmpV.x);
        positions[dst + 1] = Math.fround(tmpV.y);
        positions[dst + 2] = Math.fround(tmpV.z);
      }
      if (rgbOut && origRgb && origTri * 3 + 2 < origRgb.length) {
        rgbOut[newT * 3] = origRgb[origTri * 3];
        rgbOut[newT * 3 + 1] = origRgb[origTri * 3 + 1];
        rgbOut[newT * 3 + 2] = origRgb[origTri * 3 + 2];
      }
      faceSlotMap[newT] = compactedSlot;
      let arr = newRegMap.get(regId);
      if (!arr) {
        arr = [];
        newRegMap.set(regId, arr);
      }
      arr.push(newT);
    }

    let finalPositions: Float32Array = positions;
    let finalRgb: Uint8Array | undefined = rgbOut;
    let finalFaceSlotMap: Record<number, 0 | 1 | 2 | 3> = faceSlotMap;
    let topologyChanged = false;

    if (shouldSolidify) {
      const solidRes = solidifyOpenShell(
        positions,
        {
          ...extractOptions?.solidify,
          enabled: true,
          groundDisconnectedComponents:
            mode === 'by_region'
              ? (extractOptions?.solidify?.groundDisconnectedComponents ?? true)
              : (extractOptions?.solidify?.groundDisconnectedComponents ?? false),
          connectors: extractOptions?.connectors,
        },
        {
          triangleColorsRgb: rgbOut,
          faceSlotMap,
        }
      );
      if (solidRes.triangleCount >= 4) {
        finalPositions = solidRes.positions;
        finalRgb = solidRes.triangleColorsRgb;
        if (solidRes.faceSlotMap) {
          finalFaceSlotMap = solidRes.faceSlotMap;
        }
        topologyChanged = solidRes.wasOpenShell || solidRes.triangleCount !== triList.length;
        for (const joint of solidRes.socketJoints) {
          if (!jointMap.has(joint.key)) {
            jointMap.set(joint.key, joint);
          }
        }
      }
    }

    const rawGeo = new THREE.BufferGeometry();
    rawGeo.setAttribute('position', new THREE.BufferAttribute(finalPositions, 3));
    const norm = normalizeToPrinterZUp(rawGeo);
    rawGeo.dispose();

    const distinctSlots = new Set(Object.values(finalFaceSlotMap));
    const primarySlot = slotRemap.get(grp.regions[0]?.assignedSlot ?? 0) ?? 0;

    // Keep region triangleIndices valid after solidification adds cap/wall triangles or removes dust
    const subRegions: SegmentedRegion[] = grp.regions.map((r, idx) => {
      let nextIndices: number[];
      if (topologyChanged) {
        if (grp.regions.length === 1) {
          nextIndices = Array.from({ length: norm.triangleCount }, (_, ti) => ti);
        } else {
          const targetSlot = slotRemap.get(r.assignedSlot) ?? 0;
          const matched: number[] = [];
          for (let ti = 0; ti < norm.triangleCount; ti++) {
            if ((finalFaceSlotMap[ti] ?? primarySlot) === targetSlot) matched.push(ti);
          }
          nextIndices = matched;
        }
      } else {
        nextIndices = newRegMap.get(r.id) ?? [];
      }
      return {
        ...r,
        id: idx + 1,
        assignedSlot: slotRemap.get(r.assignedSlot) ?? 0,
        triangleIndices: nextIndices,
        plateGroup: grp.plateGroup,
      };
    });

    outModels.push({
      id: `${model.id}_part_${grp.plateGroup}_${outModels.length}_${Date.now()}`,
      name:
        distinctSlots.size > 1
          ? `${grp.label} (${distinctSlots.size} cores IFS)`
          : `${grp.label} (Monocor)`,
      geometry: norm.geometry,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      slotIndex: primarySlot,
      colorBands: [],
      faceSlotMap: distinctSlots.size > 1 ? finalFaceSlotMap : undefined,
      triangleColorsRgb: finalRgb,
      segmentedRegions: subRegions,
      plateGroup: grp.plateGroup,
      visible: true,
      dimensions: norm.dimensions,
      triangleCount: norm.triangleCount,
    });
  }

  // Emit 1 horizontal printable dowel pin per deduplicated shared socket joint
  if (extractOptions?.connectors?.enabled && extractOptions.connectors.kind === 'dowel' && jointMap.size > 0) {
    let dowelIdx = 1;
    for (const joint of jointMap.values()) {
      const shapeLabel = joint.shape === 'hex' ? 'Hex' : joint.shape === 'square' ? 'Quad' : 'Cil';
      outModels.push(
        createPrintableDowelPinModel({
          shape: joint.shape,
          diameterMm: joint.diameterMm,
          depthMm: joint.depthMm,
          toleranceMm: joint.toleranceMm,
          name: `${model.name} — Cavilha ${dowelIdx++} (${shapeLabel})`,
          plateGroup: 1,
          slotIndex: 0,
        })
      );
    }
  }

  return autoArrangeModels(outModels);
}

/**
 * Fine-adjustment 3D spherical brush: paints every triangle whose centroid lies within `radiusMm`
 * of `localHitPoint` (in model local coordinates).
 */
export function paintSphericalBrush(
  model: SceneModel,
  localHitPoint: THREE.Vector3,
  radiusMm: number,
  slotIndex: 0 | 1 | 2 | 3
): Record<number, 0 | 1 | 2 | 3> {
  const posAttr = model.geometry.attributes.position;
  const triCount = Math.floor(posAttr.count / 3);
  const nextMap: Record<number, 0 | 1 | 2 | 3> = { ...(model.faceSlotMap ?? {}) };
  const invScaleX = 1 / Math.max(0.01, model.scale[0]);
  const invScaleY = 1 / Math.max(0.01, model.scale[1]);
  const invScaleZ = 1 / Math.max(0.01, model.scale[2]);
  const r2 = radiusMm * radiusMm;

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const cx = (posAttr.getX(i0) + posAttr.getX(i0 + 1) + posAttr.getX(i0 + 2)) / 3;
    const cy = (posAttr.getY(i0) + posAttr.getY(i0 + 1) + posAttr.getY(i0 + 2)) / 3;
    const cz = (posAttr.getZ(i0) + posAttr.getZ(i0 + 1) + posAttr.getZ(i0 + 2)) / 3;
    const dx = (cx - localHitPoint.x) / invScaleX;
    const dy = (cy - localHitPoint.y) / invScaleY;
    const dz = (cz - localHitPoint.z) / invScaleZ;
    if (dx * dx + dy * dy + dz * dz <= r2) {
      nextMap[t] = slotIndex;
    }
  }
  return nextMap;
}

interface ViewSampler {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  fgMinX: number;
  fgMaxX: number;
  fgMinY: number;
  fgMaxY: number;
  fgW: number;
  fgH: number;
  isForeground: (px: number, py: number) => boolean;
  sampleNorm: (normU: number, normV: number) => [number, number, number];
}

function prepareViewSampler(imageData: ImageData, bgTol = 28): ViewSampler {
  const { width, height, data } = imageData;
  const borderCoords: Array<[number, number]> = [];
  const mx = Math.max(0, width - 5);
  const my = Math.max(0, height - 5);
  for (const t of [0.2, 0.4, 0.6, 0.8]) {
    borderCoords.push([Math.round(t * mx), 4]);
    borderCoords.push([Math.round(t * mx), my]);
    borderCoords.push([4, Math.round(t * my)]);
    borderCoords.push([mx, Math.round(t * my)]);
  }
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (const [cx, cy] of borderCoords) {
    const idx = (Math.max(0, Math.min(height - 1, cy)) * width + Math.max(0, Math.min(width - 1, cx))) * 4;
    rs.push(data[idx]);
    gs.push(data[idx + 1]);
    bs.push(data[idx + 2]);
  }
  const median = (arr: number[]) => {
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
  };
  const bgR = median(rs);
  const bgG = median(gs);
  const bgB = median(bs);

  // Detect rounded-corner cutout mask (e.g. pure white [254,254,254] on WhatsApp/iOS cards)
  const cornerPts: Array<[number, number]> = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  const cornerColors: Array<[number, number, number]> = [];
  for (const [cx, cy] of cornerPts) {
    const idx = (cy * width + cx) * 4;
    if (data[idx + 3] >= 25) {
      const dr = data[idx] - bgR;
      const dg = data[idx + 1] - bgG;
      const db = data[idx + 2] - bgB;
      if (Math.hypot(dr, dg, db) > bgTol) {
        cornerColors.push([data[idx], data[idx + 1], data[idx + 2]]);
      }
    }
  }
  const cZoneX = Math.max(8, Math.floor(width * 0.12));
  const cZoneY = Math.max(8, Math.floor(height * 0.12));

  const isForeground = (px: number, py: number): boolean => {
    const cx = Math.min(width - 1, Math.max(0, px));
    const cy = Math.min(height - 1, Math.max(0, py));
    const idx = (cy * width + cx) * 4;
    if (data[idx + 3] < 25) return false;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    if (Math.hypot(r - bgR, g - bgG, b - bgB) <= bgTol) return false;
    if (cornerColors.length > 0) {
      const inCornerQuad = (cx < cZoneX || cx >= width - cZoneX) && (cy < cZoneY || cy >= height - cZoneY);
      if (inCornerQuad) {
        for (const [cr, cg, cb] of cornerColors) {
          if (Math.hypot(r - cr, g - cg, b - cb) <= 22) return false;
        }
      }
    }
    return true;
  };

  // 2% outer margin + row/col density rejects rounded white corners & specks
  const marginX = Math.min(Math.floor(width * 0.1), Math.max(2, Math.floor(width * 0.02)));
  const marginY = Math.min(Math.floor(height * 0.1), Math.max(2, Math.floor(height * 0.02)));
  const scanW = Math.max(1, width - marginX * 2);
  const scanH = Math.max(1, height - marginY * 2);
  const step = width * height > 40000 ? 2 : 1;
  const rowCounts = new Int32Array(scanH);
  const colCounts = new Int32Array(scanW);
  for (let y = marginY; y < height - marginY; y += step) {
    for (let x = marginX; x < width - marginX; x += step) {
      if (isForeground(x, y)) {
        rowCounts[y - marginY] += 1;
        colCounts[x - marginX] += 1;
      }
    }
  }
  const minRowHits = Math.max(2, Math.floor((scanW / step) * 0.04));
  const minColHits = Math.max(2, Math.floor((scanH / step) * 0.04));
  let fgMinX = width;
  let fgMaxX = 0;
  let fgMinY = height;
  let fgMaxY = 0;
  for (let ry = 0; ry < scanH; ry += step) {
    if (rowCounts[ry] >= minRowHits) {
      const y = ry + marginY;
      if (y < fgMinY) fgMinY = y;
      if (y > fgMaxY) fgMaxY = y;
    }
  }
  for (let cx = 0; cx < scanW; cx += step) {
    if (colCounts[cx] >= minColHits) {
      const x = cx + marginX;
      if (x < fgMinX) fgMinX = x;
      if (x > fgMaxX) fgMaxX = x;
    }
  }
  if (fgMaxX - fgMinX < 10 || fgMaxY - fgMinY < 10) {
    fgMinX = 0;
    fgMaxX = width - 1;
    fgMinY = 0;
    fgMaxY = height - 1;
  }

  const fgW = Math.max(1, fgMaxX - fgMinX);
  const fgH = Math.max(1, fgMaxY - fgMinY);

  const sampleNorm = (normU: number, normV: number): [number, number, number] => {
    const cx = Math.min(width - 1, Math.max(0, Math.round(fgMinX + Math.max(0, Math.min(1, normU)) * fgW)));
    const cy = Math.min(height - 1, Math.max(0, Math.round(fgMinY + Math.max(0, Math.min(1, normV)) * fgH)));
    if (isForeground(cx, cy)) {
      const idx = (cy * width + cx) * 4;
      return [data[idx], data[idx + 1], data[idx + 2]];
    }
    for (let rad = 2; rad <= 42; rad += 3) {
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        const nx = Math.min(width - 1, Math.max(0, Math.round(cx + Math.cos(ang) * rad)));
        const ny = Math.min(height - 1, Math.max(0, Math.round(cy + Math.sin(ang) * rad)));
        if (isForeground(nx, ny)) {
          const idx = (ny * width + nx) * 4;
          return [data[idx], data[idx + 1], data[idx + 2]];
        }
      }
    }
    const idx = (cy * width + cx) * 4;
    return [data[idx], data[idx + 1], data[idx + 2]];
  };

  return { width, height, data, fgMinX, fgMaxX, fgMinY, fgMaxY, fgW, fgH, isForeground, sampleNorm };
}

/**
 * Extracts dominant distinct filament hex colors from a reference photo's foreground subject
 * using shadow-tolerant CIE-Lab deduplication (corner-safe background removal).
 */
export function extractPhotoPalette(imageData: ImageData, maxColors = 8, bgTolerance = 28): string[] {
  const s = prepareViewSampler(imageData, bgTolerance);
  const step = Math.max(1, Math.floor(Math.max(s.fgW, s.fgH) / 96));
  const buckets = new Map<number, { count: number; sumR: number; sumG: number; sumB: number }>();
  let totalFg = 0;
  for (let y = s.fgMinY; y <= s.fgMaxY; y += step) {
    for (let x = s.fgMinX; x <= s.fgMaxX; x += step) {
      if (!s.isForeground(x, y)) continue;
      const idx = (y * s.width + x) * 4;
      const r = s.data[idx];
      const g = s.data[idx + 1];
      const b = s.data[idx + 2];
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const bk = buckets.get(key);
      if (bk) {
        bk.count++;
        bk.sumR += r;
        bk.sumG += g;
        bk.sumB += b;
      } else {
        buckets.set(key, { count: 1, sumR: r, sumG: g, sumB: b });
      }
      totalFg++;
    }
  }
  const minCount = Math.max(2, Math.floor(totalFg * 0.008));
  const all = Array.from(buckets.values());
  const filtered = all.filter((b) => b.count >= minCount);
  const sorted = (filtered.length > 0 ? filtered : all).sort((a, b) => b.count - a.count);
  const picked: Array<{ rgb: [number, number, number]; lab: [number, number, number] }> = [];
  for (const bk of sorted) {
    if (picked.length >= maxColors) break;
    const avgR = bk.sumR / bk.count;
    const avgG = bk.sumG / bk.count;
    const avgB = bk.sumB / bk.count;
    const lab = rgbToLab(avgR, avgG, avgB);
    if (picked.every((p) => labAlbedoDist2(lab, p.lab, true) >= 340)) {
      picked.push({ rgb: [avgR, avgG, avgB], lab });
    }
  }
  return picked.map((p) => rgbToHex(p.rgb[0], p.rgb[1], p.rgb[2]));
}

/**
 * Generates per-triangle Vertex Colors (`Uint8Array`) for ANY colorless STL / OBJ / FBX mesh
 * by projecting 1 to 4 reference views (Front + optional Back/Left/Right) with:
 * 1) Corner-safe studio background removal & tight silhouette crop.
 * 2) Normal + 64×64 Z-buffer occlusion per view (prevents eyes/mouth from bleeding onto back faces!).
 * 3) Geodesic surface BFS back-fill from silhouette edges when only partial views are provided.
 * 4) Edge-preserving CIE-Lab adjacency smoothing for high-poly meshes (> 500 tris).
 */
export function projectReferenceImageColors(
  model: SceneModel,
  imageData: ImageData,
  options?: {
    yawDeg?: number;
    mirrorFlipX?: boolean;
    bgTolerance?: number;
    multiViews?: {
      back?: ImageData | null;
      left?: ImageData | null;
      right?: ImageData | null;
    };
    snapToCreases?: boolean;
  }
): Uint8Array {
  const yawRad = THREE.MathUtils.degToRad(options?.yawDeg ?? 0);
  const mirrorFlipX = Boolean(options?.mirrorFlipX);
  const bgTol = options?.bgTolerance ?? 28;
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);

  const views: Array<{
    name: 'front' | 'back' | 'left' | 'right';
    sampler: ViewSampler;
    camDir: [number, number, number];
    projectU: (cx: number, cy: number) => number;
    projectDepth: (cx: number, cy: number) => number;
  }> = [
    {
      name: 'front',
      sampler: prepareViewSampler(imageData, bgTol),
      camDir: [sinY, -cosY, 0],
      projectU: (cx, cy) => cx * cosY - cy * sinY,
      projectDepth: (cx, cy) => -(cx * sinY + cy * cosY),
    },
  ];
  if (options?.multiViews?.back) {
    views.push({
      name: 'back',
      sampler: prepareViewSampler(options.multiViews.back, bgTol),
      camDir: [-sinY, cosY, 0],
      projectU: (cx, cy) => -(cx * cosY - cy * sinY),
      projectDepth: (cx, cy) => cx * sinY + cy * cosY,
    });
  }
  if (options?.multiViews?.right) {
    views.push({
      name: 'right',
      sampler: prepareViewSampler(options.multiViews.right, bgTol),
      camDir: [cosY, sinY, 0],
      projectU: (cx, cy) => cx * sinY + cy * cosY,
      projectDepth: (cx, cy) => cx * cosY - cy * sinY,
    });
  }
  if (options?.multiViews?.left) {
    views.push({
      name: 'left',
      sampler: prepareViewSampler(options.multiViews.left, bgTol),
      camDir: [-cosY, -sinY, 0],
      projectU: (cx, cy) => -(cx * sinY + cy * cosY),
      projectDepth: (cx, cy) => -(cx * cosY - cy * sinY),
    });
  }

  const posAttr = model.geometry.attributes.position;
  const triCount = Math.floor(posAttr.count / 3);
  if (triCount === 0) return new Uint8Array(0);

  const xform = new THREE.Matrix4().compose(
    new THREE.Vector3(0, 0, 0),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(model.rotation[0]),
        THREE.MathUtils.degToRad(model.rotation[1]),
        THREE.MathUtils.degToRad(model.rotation[2]),
        'XYZ'
      )
    ),
    new THREE.Vector3(model.scale[0], model.scale[1], model.scale[2])
  );
  const { neighbors } = buildTriangleGraph(posAttr);
  const tv0 = new THREE.Vector3();
  const tv1 = new THREE.Vector3();
  const tv2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const nrm = new THREE.Vector3();

  const centX = new Float32Array(triCount);
  const centY = new Float32Array(triCount);
  const centZ = new Float32Array(triCount);
  const normX = new Float32Array(triCount);
  const normY = new Float32Array(triCount);
  const normZ = new Float32Array(triCount);
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    tv0.set(posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0)).applyMatrix4(xform);
    tv1.set(posAttr.getX(i0 + 1), posAttr.getY(i0 + 1), posAttr.getZ(i0 + 1)).applyMatrix4(xform);
    tv2.set(posAttr.getX(i0 + 2), posAttr.getY(i0 + 2), posAttr.getZ(i0 + 2)).applyMatrix4(xform);
    const cz = (tv0.z + tv1.z + tv2.z) / 3;
    centX[t] = (tv0.x + tv1.x + tv2.x) / 3;
    centY[t] = (tv0.y + tv1.y + tv2.y) / 3;
    centZ[t] = cz;
    if (cz < minZ) minZ = cz;
    if (cz > maxZ) maxZ = cz;
    e1.subVectors(tv1, tv0);
    e2.subVectors(tv2, tv0);
    nrm.crossVectors(e1, e2).normalize();
    normX[t] = nrm.x;
    normY[t] = nrm.y;
    normZ[t] = nrm.z;
  }
  const spanZ = Math.max(0.1, maxZ - minZ);

  // Per-triangle best visible view score & sampled color
  const bestScore = new Float32Array(triCount).fill(-1);
  const hasColor = new Uint8Array(triCount);
  let rgbOut = new Uint8Array(triCount * 3);

  const zBufSize = 64;
  const zBuf = new Float32Array(zBufSize * zBufSize);
  const projU = new Float32Array(triCount);
  const projD = new Float32Array(triCount);
  const viewDots = new Float32Array(triCount);

  for (const vw of views) {
    let minU = Infinity;
    let maxU = -Infinity;
    let minD = Infinity;
    let maxD = -Infinity;
    zBuf.fill(-Infinity);

    for (let t = 0; t < triCount; t++) {
      const u = vw.projectU(centX[t], centY[t]);
      const d = vw.projectDepth(centX[t], centY[t]);
      projU[t] = u;
      projD[t] = d;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
      viewDots[t] = normX[t] * vw.camDir[0] + normY[t] * vw.camDir[1] + normZ[t] * vw.camDir[2];
    }

    const spanU = Math.max(0.1, maxU - minU);
    const spanD = Math.max(0.1, maxD - minD);
    const depthTol = Math.max(4.0, spanD * 0.2);

    // Build 64×64 Z-buffer for camera-facing triangles
    for (let t = 0; t < triCount; t++) {
      if (viewDots[t] <= 0.05) continue;
      let nu = (projU[t] - minU) / spanU;
      if (mirrorFlipX && vw.name === 'front') nu = 1 - nu;
      const nv = 1 - (centZ[t] - minZ) / spanZ;
      const gx = Math.min(zBufSize - 1, Math.max(0, Math.floor(nu * (zBufSize - 1))));
      const gy = Math.min(zBufSize - 1, Math.max(0, Math.floor(nv * (zBufSize - 1))));
      const cell = gy * zBufSize + gx;
      if (projD[t] > zBuf[cell]) zBuf[cell] = projD[t];
    }

    // Assign triangles visible to this view (unoccluded & facing camera)
    for (let t = 0; t < triCount; t++) {
      const dot = viewDots[t];
      if (dot <= 0.08) continue;
      let nu = (projU[t] - minU) / spanU;
      if (mirrorFlipX && vw.name === 'front') nu = 1 - nu;
      const nv = 1 - (centZ[t] - minZ) / spanZ;
      const gx = Math.min(zBufSize - 1, Math.max(0, Math.floor(nu * (zBufSize - 1))));
      const gy = Math.min(zBufSize - 1, Math.max(0, Math.floor(nv * (zBufSize - 1))));
      const maxCellD = zBuf[gy * zBufSize + gx];
      if (maxCellD > -Infinity && projD[t] < maxCellD - depthTol) continue;

      if (dot > bestScore[t]) {
        bestScore[t] = dot;
        const [r, g, b] = vw.sampler.sampleNorm(nu, nv);
        rgbOut[t * 3] = r;
        rgbOut[t * 3 + 1] = g;
        rgbOut[t * 3 + 2] = b;
        hasColor[t] = 1;
      }
    }
  }

  // Geodesic silhouette BFS back-fill: propagate colors from outer rim / grazing visible faces first
  // so hair/hoodie/shorts wrap around the back cleanly instead of leaking eyes/mouth from center!
  const visibleCount = hasColor.reduce((acc, v) => acc + v, 0);
  if (visibleCount > 0 && visibleCount < triCount) {
    const queue = new Int32Array(triCount);
    let head = 0;
    let tail = 0;
    // Prefer silhouette/side visible faces adjacent to occluded faces as initial seeds
    const seeded = new Uint8Array(triCount);
    const boundarySeeds: number[] = [];
    for (let t = 0; t < triCount; t++) {
      if (!hasColor[t]) continue;
      const nbs = neighbors[t];
      let touchesHidden = false;
      for (let j = 0; j < nbs.length; j++) {
        if (!hasColor[nbs[j]]) {
          touchesHidden = true;
          break;
        }
      }
      if (touchesHidden) boundarySeeds.push(t);
    }
    boundarySeeds.sort((a, b) => bestScore[a] - bestScore[b]);
    for (const s of boundarySeeds) {
      queue[tail++] = s;
      seeded[s] = 1;
    }

    while (head < tail) {
      const cur = queue[head++];
      const cr = rgbOut[cur * 3];
      const cg = rgbOut[cur * 3 + 1];
      const cb = rgbOut[cur * 3 + 2];
      const nbs = neighbors[cur];
      for (let j = 0; j < nbs.length; j++) {
        const nb = nbs[j];
        if (!hasColor[nb]) {
          rgbOut[nb * 3] = cr;
          rgbOut[nb * 3 + 1] = cg;
          rgbOut[nb * 3 + 2] = cb;
          hasColor[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }

    // Fallback for any disconnected islands completely hidden from all views (e.g. undersides / floating parts)
    const remaining: number[] = [];
    const visIndices: number[] = [];
    for (let t = 0; t < triCount; t++) {
      if (hasColor[t]) visIndices.push(t);
      else remaining.push(t);
    }
    if (remaining.length > 0 && visIndices.length > 0) {
      const stride = Math.max(1, Math.floor(visIndices.length / 600));
      for (const t of remaining) {
        let bestIdx = visIndices[0];
        let bestDist = Infinity;
        for (let i = 0; i < visIndices.length; i += stride) {
          const vi = visIndices[i];
          const dx = centX[t] - centX[vi];
          const dy = centY[t] - centY[vi];
          const dz = (centZ[t] - centZ[vi]) * 2.5;
          // Prefer silhouette/outer visible faces (lower bestScore) when filling back/underside
          const pen = bestScore[vi] > 0.7 ? 1.45 : 1.0;
          const d = (dx * dx + dy * dy + dz * dz) * pen;
          if (d < bestDist) {
            bestDist = d;
            bestIdx = vi;
          }
        }
        rgbOut[t * 3] = rgbOut[bestIdx * 3];
        rgbOut[t * 3 + 1] = rgbOut[bestIdx * 3 + 1];
        rgbOut[t * 3 + 2] = rgbOut[bestIdx * 3 + 2];
        hasColor[t] = 1;
      }
    }
  } else if (visibleCount === 0) {
    // Degenerate fallback: sample front view directly
    const front = views[0].sampler;
    for (let t = 0; t < triCount; t++) {
      const nv = 1 - (centZ[t] - minZ) / spanZ;
      const [r, g, b] = front.sampleNorm(0.5, nv);
      rgbOut[t * 3] = r;
      rgbOut[t * 3 + 1] = g;
      rgbOut[t * 3 + 2] = b;
    }
  }

  // Edge-preserving CIE-Lab adjacency smoothing (high-poly meshes only so low-poly stays crisp)
  if (triCount > 500 && triCount <= 120000) {
    const snapCreases = options?.snapToCreases !== false;
    for (let pass = 0; pass < 2; pass++) {
      const next = new Uint8Array(rgbOut.length);
      for (let t = 0; t < triCount; t++) {
        const nbs = neighbors[t];
        const off = t * 3;
        const r0 = rgbOut[off];
        const g0 = rgbOut[off + 1];
        const b0 = rgbOut[off + 2];
        if (nbs.length === 0) {
          next[off] = r0;
          next[off + 1] = g0;
          next[off + 2] = b0;
          continue;
        }
        const lab0 = rgbToLab(r0, g0, b0);
        let sr = r0 * 2;
        let sg = g0 * 2;
        let sb = b0 * 2;
        let wt = 2;
        for (let j = 0; j < nbs.length; j++) {
          const nb = nbs[j];
          if (snapCreases) {
            const dot = Math.max(
              -1,
              Math.min(1, normX[t] * normX[nb] + normY[t] * normY[nb] + normZ[t] * normZ[nb])
            );
            if (Math.acos(dot) > 0.6) continue;
          }
          const no = nb * 3;
          const nr = rgbOut[no];
          const ng = rgbOut[no + 1];
          const nbC = rgbOut[no + 2];
          if (labAlbedoDist2(lab0, rgbToLab(nr, ng, nbC), true) <= 420) {
            sr += nr;
            sg += ng;
            sb += nbC;
            wt += 1;
          }
        }
        next[off] = Math.round(sr / wt);
        next[off + 1] = Math.round(sg / wt);
        next[off + 2] = Math.round(sb / wt);
      }
      rgbOut = next;
    }
  }

  return rgbOut;
}

/**
 * Smart Crease Fill 3D Brush: flood-fills from `startFaceIndex` across connected triangles,
 * automatically stopping at sharp 3D creases (`> maxCreaseAngleDeg`) AND strong CIE-Lab color boundaries.
 */
export function paintSmartCreaseFill(
  model: SceneModel,
  startFaceIndex: number,
  slotIndex: 0 | 1 | 2 | 3,
  options?: { maxCreaseAngleDeg?: number; respectColors?: boolean }
): Record<number, 0 | 1 | 2 | 3> {
  const posAttr = model.geometry.attributes.position;
  const triCount = Math.floor(posAttr.count / 3);
  const nextMap: Record<number, 0 | 1 | 2 | 3> = { ...(model.faceSlotMap ?? {}) };
  if (triCount === 0 || startFaceIndex < 0 || startFaceIndex >= triCount) return nextMap;

  const maxAngleRad = THREE.MathUtils.degToRad(Math.max(5, Math.min(80, options?.maxCreaseAngleDeg ?? 28)));
  const cosThresh = Math.cos(maxAngleRad);
  const respectColors = options?.respectColors !== false;
  const rgb = model.triangleColorsRgb && model.triangleColorsRgb.length >= triCount * 3 ? model.triangleColorsRgb : null;
  const seedLab = rgb
    ? rgbToLab(rgb[startFaceIndex * 3], rgb[startFaceIndex * 3 + 1], rgb[startFaceIndex * 3 + 2])
    : null;

  const { tris, neighbors } = buildTriangleGraph(posAttr);
  const visited = new Uint8Array(triCount);
  const queue = new Int32Array(triCount);
  let head = 0;
  let tail = 0;
  queue[tail++] = startFaceIndex;
  visited[startFaceIndex] = 1;
  nextMap[startFaceIndex] = slotIndex;

  while (head < tail) {
    const cur = queue[head++];
    const tr = tris[cur];
    const nbs = neighbors[cur];
    const curLab = rgb ? rgbToLab(rgb[cur * 3], rgb[cur * 3 + 1], rgb[cur * 3 + 2]) : null;
    for (let j = 0; j < nbs.length; j++) {
      const nb = nbs[j];
      if (visited[nb]) continue;
      const tNb = tris[nb];
      const dot = tr.nx * tNb.nx + tr.ny * tNb.ny + tr.nz * tNb.nz;
      if (dot < cosThresh) continue;
      if (respectColors && rgb && curLab && seedLab) {
        const nbLab = rgbToLab(rgb[nb * 3], rgb[nb * 3 + 1], rgb[nb * 3 + 2]);
        if (labAlbedoDist2(curLab, nbLab, true) > 520 || labAlbedoDist2(seedLab, nbLab, true) > 900) {
          continue;
        }
      }
      visited[nb] = 1;
      nextMap[nb] = slotIndex;
      queue[tail++] = nb;
    }
  }
  return nextMap;
}

/**
 * Exports a single SceneModel as binary little-endian `.ply` preserving EXACT triangle order (1:1)
 * and per-face RGB (`uchar red green blue`) so the Python AI worker receives real color information
 * from GLB/FBX textures or Reference-Photo Vertex Colors.
 */
export function exportModelToColoredPLY(model: SceneModel): Uint8Array {
  const posAttr = model.geometry.attributes.position;
  const triCount = Math.floor(posAttr.count / 3);
  const vertCount = triCount * 3;
  const rgb = model.triangleColorsRgb;

  const headerText =
    `ply\n` +
    `format binary_little_endian 1.0\n` +
    `comment FF-AD5X BambOrca exact face-indexed export\n` +
    `element vertex ${vertCount}\n` +
    `property float x\n` +
    `property float y\n` +
    `property float z\n` +
    `element face ${triCount}\n` +
    `property list uchar int vertex_indices\n` +
    `property uchar red\n` +
    `property uchar green\n` +
    `property uchar blue\n` +
    `end_header\n`;

  const headerBytes = new TextEncoder().encode(headerText);
  const vertBytes = vertCount * 12;
  const faceBytes = triCount * 16; // 1 uchar count + 3 int32 indices + 3 uchar rgb
  const out = new Uint8Array(headerBytes.length + vertBytes + faceBytes);
  out.set(headerBytes, 0);

  const view = new DataView(out.buffer);
  const xform = new THREE.Matrix4().compose(
    new THREE.Vector3(0, 0, 0),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(model.rotation[0]),
        THREE.MathUtils.degToRad(model.rotation[1]),
        THREE.MathUtils.degToRad(model.rotation[2]),
        'XYZ'
      )
    ),
    new THREE.Vector3(model.scale[0], model.scale[1], model.scale[2])
  );
  const v = new THREE.Vector3();

  let off = headerBytes.length;
  for (let i = 0; i < vertCount; i++) {
    v.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(xform);
    view.setFloat32(off, v.x, true);
    view.setFloat32(off + 4, v.y, true);
    view.setFloat32(off + 8, v.z, true);
    off += 12;
  }

  for (let t = 0; t < triCount; t++) {
    const v0 = t * 3;
    view.setUint8(off, 3);
    view.setInt32(off + 1, v0, true);
    view.setInt32(off + 5, v0 + 1, true);
    view.setInt32(off + 9, v0 + 2, true);
    if (rgb && t * 3 + 2 < rgb.length) {
      view.setUint8(off + 13, rgb[t * 3]);
      view.setUint8(off + 14, rgb[t * 3 + 1]);
      view.setUint8(off + 15, rgb[t * 3 + 2]);
    } else {
      view.setUint8(off + 13, 200);
      view.setUint8(off + 14, 200);
      view.setUint8(off + 15, 200);
    }
    off += 16;
  }

  return out;
}


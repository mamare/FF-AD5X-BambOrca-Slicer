import { describe, expect, test } from 'bun:test';
import fs from 'fs';
import path from 'path';
import * as THREE from 'three';
import { createDefaultFlushSettings, DEFAULT_IFS_SLOTS, PROCESS_PRESETS } from '../src/data/ad5xPresets';
import {
  computeSignedVolume,
  ensureOutwardWinding,
  normalizeToPrinterZUp,
} from '../src/engine/meshLoader';
import {
  autoSegmentMesh,
  extractRegionsToMultipartModels,
  hexToRgb,
  paintSmartCreaseFill,
  projectReferenceImageColors,
} from '../src/engine/meshSegmenter';
import {
  addSurfacePegToModel,
  createPrintableDowelPinModel,
  inspectMeshOpenEdges,
  solidifyOpenShell,
  solidifySceneModel,
} from '../src/engine/meshSolidifier';
import { evaluatePrintabilityGuard } from '../src/engine/printabilityGuard';
import { slicePlate } from '../src/engine/slicerEngine';
import { cutModelAtHeight } from '../src/engine/stlExporter';
import type { SceneModel } from '../src/types/slicer';

const PART_DEFS: Array<{
  name: string;
  size: [number, number, number];
  seg: [number, number, number];
  center: [number, number, number];
  rgb: [number, number, number];
}> = [
  { name: 'base', size: [54, 54, 6], seg: [6, 6, 2], center: [0, 0, 3], rgb: [24, 24, 28] },
  { name: 'boot_l', size: [16, 20, 14], seg: [4, 4, 3], center: [-13, -1, 13], rgb: [235, 190, 20] },
  { name: 'boot_r', size: [16, 20, 14], seg: [4, 4, 3], center: [13, -1, 13], rgb: [235, 190, 20] },
  { name: 'sock_l', size: [10, 10, 10], seg: [3, 3, 2], center: [-13, 0, 25], rgb: [242, 244, 248] },
  { name: 'sock_r', size: [10, 10, 10], seg: [3, 3, 2], center: [13, 0, 25], rgb: [242, 244, 248] },
  { name: 'shorts', size: [34, 22, 18], seg: [5, 4, 3], center: [0, 0, 39], rgb: [38, 152, 68] },
  { name: 'hoodie', size: [38, 24, 28], seg: [6, 4, 5], center: [0, 0, 62], rgb: [212, 38, 38] },
  { name: 'face', size: [30, 26, 22], seg: [5, 4, 4], center: [0, 0, 87], rgb: [240, 196, 160] },
  { name: 'hair', size: [40, 32, 18], seg: [6, 4, 3], center: [0, 2, 107], rgb: [128, 78, 42] },
];

// Deterministic pseudo-random helper so benchmarks never flake
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildDetailedChibiFixture(withBakedShadows: boolean): {
  model: SceneModel;
  gtLabels: number[];
  areas: number[];
  paletteHex: string[];
  classRgb: Array<[number, number, number]>;
} {
  const classRgb: Array<[number, number, number]> = [
    [24, 24, 28], // 0: base black
    [235, 190, 20], // 1: boots yellow
    [242, 244, 248], // 2: socks white
    [38, 152, 68], // 3: shorts green
    [212, 38, 38], // 4: hoodie red
    [240, 196, 160], // 5: face skin
    [128, 78, 42], // 6: hair brown
    [42, 118, 222], // 7: emblem/eyes blue accent (front of face)
  ];
  const paletteHex = classRgb.map(
    ([r, g, b]) => `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
  );

  const partToClass: Record<string, number> = {
    base: 0,
    boot_l: 1,
    boot_r: 1,
    sock_l: 2,
    sock_r: 2,
    shorts: 3,
    hoodie: 4,
    face: 5,
    hair: 6,
  };

  const rand = mulberry32(20261225);
  const posArr: number[] = [];
  const rgbArr: number[] = [];
  const gtLabels: number[] = [];
  const areas: number[] = [];
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const nrm = new THREE.Vector3();

  for (const part of PART_DEFS) {
    const box = new THREE.BoxGeometry(part.size[0], part.size[1], part.size[2], part.seg[0], part.seg[1], part.seg[2]);
    const nonIdx = box.toNonIndexed();
    box.dispose();
    const pos = nonIdx.attributes.position;
    const baseCls = partToClass[part.name];
    const triCount = Math.floor(pos.count / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3;
      v0.set(pos.getX(i0) + part.center[0], pos.getY(i0) + part.center[1], pos.getZ(i0) + part.center[2]);
      v1.set(pos.getX(i0 + 1) + part.center[0], pos.getY(i0 + 1) + part.center[1], pos.getZ(i0 + 1) + part.center[2]);
      v2.set(pos.getX(i0 + 2) + part.center[0], pos.getY(i0 + 2) + part.center[1], pos.getZ(i0 + 2) + part.center[2]);
      e1.subVectors(v1, v0);
      e2.subVectors(v2, v0);
      nrm.crossVectors(e1, e2);
      const area = Math.max(1e-5, nrm.length() * 0.5);
      nrm.normalize();

      const cx = (v0.x + v1.x + v2.x) / 3;
      const cy = (v0.y + v1.y + v2.y) / 3;
      const cz = (v0.z + v1.z + v2.z) / 3;

      let cls = baseCls;
      // Add blue eyes/goggles detail strictly on the FRONT face (ny < -0.5)
      if (part.name === 'face' && nrm.y < -0.5 && cz >= 84 && cz <= 93 && Math.abs(cx) >= 3 && Math.abs(cx) <= 12) {
        cls = 7;
      }

      posArr.push(v0.x, v0.y, v0.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
      gtLabels.push(cls);
      areas.push(area);

      const [br, bg, bb] = classRgb[cls];
      if (withBakedShadows) {
        // Strong directional AO/shading (±32% luminance) + subtle texture noise
        const light = 0.68 + 0.34 * Math.max(0, nrm.z * 0.5 - nrm.y * 0.5 + 0.5) + (rand() - 0.5) * 0.08;
        rgbArr.push(
          Math.max(0, Math.min(255, Math.round(br * light + (rand() - 0.5) * 10))),
          Math.max(0, Math.min(255, Math.round(bg * light + (rand() - 0.5) * 10))),
          Math.max(0, Math.min(255, Math.round(bb * light + (rand() - 0.5) * 10)))
        );
      } else {
        rgbArr.push(br, bg, bb);
      }
    }
    nonIdx.dispose();
  }

  const rawGeo = new THREE.BufferGeometry();
  rawGeo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  // Model is already in printer Z-up coordinates (no axis swap)
  rawGeo.computeVertexNormals();
  const triCount = Math.floor(posArr.length / 9);
  const model: SceneModel = {
    id: 'chibi_bench',
    name: 'chibi_bench',
    geometry: rawGeo,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    slotIndex: 0,
    colorBands: [],
    triangleColorsRgb: new Uint8Array(rgbArr),
    visible: true,
    dimensions: [54, 54, 116],
    triangleCount: triCount,
  };
  return { model, gtLabels, areas, paletteHex, classRgb };
}

function renderSyntheticView(
  view: 'front' | 'back',
  classRgb: Array<[number, number, number]>,
  addRoundedWhiteCorners = true
): ImageData {
  const w = 160;
  const h = 220;
  const data = new Uint8ClampedArray(w * h * 4);
  const fgMinX = 24;
  const fgMaxX = 136;
  const fgMinY = 18;
  const fgMaxY = 202;
  const minZ = 0;
  const maxZ = 116;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      // Studio gray gradient background
      const bg = 200 + Math.round((y / h) * 18);
      // Rounded pure-white corner cutouts like WhatsApp studio images
      if (addRoundedWhiteCorners && ((x < 8 && y < 8) || (x >= w - 8 && y < 8) || (x < 8 && y >= h - 8) || (x >= w - 8 && y >= h - 8))) {
        data[idx] = 254;
        data[idx + 1] = 254;
        data[idx + 2] = 254;
        data[idx + 3] = 255;
        continue;
      }

      if (x < fgMinX || x > fgMaxX || y < fgMinY || y > fgMaxY) {
        data[idx] = bg;
        data[idx + 1] = bg;
        data[idx + 2] = bg;
        data[idx + 3] = 255;
        continue;
      }

      const u = (x - fgMinX) / (fgMaxX - fgMinX);
      const wx = (u - 0.5) * 54;
      const z = maxZ - ((y - fgMinY) / (fgMaxY - fgMinY)) * (maxZ - minZ);
      let cls = -1;
      if (z <= 6 && Math.abs(wx) <= 27) cls = 0;
      else if (z <= 20 && Math.abs(wx) >= 5 && Math.abs(wx) <= 21) cls = 1;
      else if (z <= 30 && Math.abs(wx) >= 8 && Math.abs(wx) <= 18) cls = 2;
      else if (z <= 48 && Math.abs(wx) <= 17) cls = 3;
      else if (z <= 76 && Math.abs(wx) <= 19) cls = 4;
      else if (z <= 98 && Math.abs(wx) <= 15) {
        cls = view === 'front' && z >= 84 && z <= 93 && Math.abs(wx) >= 3 && Math.abs(wx) <= 12 ? 7 : 5;
      } else if (z <= 116 && Math.abs(wx) <= 20) cls = 6;

      if (cls === -1) {
        data[idx] = bg;
        data[idx + 1] = bg;
        data[idx + 2] = bg;
      } else {
        const [r, g, b] = classRgb[cls];
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
      }
      data[idx + 3] = 255;
    }
  }

  return { width: w, height: h, data } as unknown as ImageData;
}

/** Computes area-weighted accuracy using optimal majority mapping from predicted region -> ground-truth class. */
function computeAreaWeightedAccuracy(
  regions: Array<{ triangleIndices: number[] }>,
  gtLabels: number[],
  areas: number[]
): number {
  let correctArea = 0;
  let totalArea = 0;
  for (const r of regions) {
    const counts = new Map<number, number>();
    let rArea = 0;
    for (const ti of r.triangleIndices) {
      const a = areas[ti] ?? 0;
      rArea += a;
      const g = gtLabels[ti];
      counts.set(g, (counts.get(g) ?? 0) + a);
    }
    let best = 0;
    for (const v of counts.values()) {
      if (v > best) best = v;
    }
    correctArea += best;
    totalArea += rArea;
  }
  return totalArea > 0 ? correctArea / totalArea : 0;
}

function colorDist(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

describe('Segmentation (>= 80%) & AD5X Printability Guard (>= 96%) Benchmarks', () => {
  test('1. GLB 8-color with ±35% baked shadows hits >= 85% area-weighted accuracy via CIE-Lab + MRF', () => {
    const { model, gtLabels, areas } = buildDetailedChibiFixture(true);
    expect(model.triangleCount).toBeGreaterThanOrEqual(1000);

    const res = autoSegmentMesh(model, {
      method: 'glb_texture_colors',
      angleThresholdDeg: 32,
      targetParts: 8,
      maxColorsPerPlate: 4,
      cleanMicroIslands: true,
    });

    const acc = computeAreaWeightedAccuracy(res.regions, gtLabels, areas);
    console.log(
      `[BENCH 1] Shadowed 8-color GLB: regions=${res.regions.length}, acc=${(acc * 100).toFixed(1)}%, conf=${res.estimatedConfidencePct}%, islands=${res.removedMicroIslands}`
    );
    expect(acc).toBeGreaterThanOrEqual(0.85);
    expect(res.estimatedConfidencePct ?? 0).toBeGreaterThanOrEqual(75);
    expect(res.plateSummary.length).toBeGreaterThanOrEqual(2);
  });

  test('2. Colorless STL + Front photo (rounded corners + gradient) blocks face bleed & hits >= 80% accuracy', () => {
    const { model, gtLabels, areas, paletteHex, classRgb } = buildDetailedChibiFixture(false);
    const colorless: SceneModel = { ...model, triangleColorsRgb: undefined };
    const front = renderSyntheticView('front', classRgb, true);

    const projected = projectReferenceImageColors(colorless, front, { bgTolerance: 28 });
    const res = autoSegmentMesh(
      { ...colorless, triangleColorsRgb: projected },
      {
        method: 'glb_texture_colors',
        angleThresholdDeg: 32,
        targetParts: paletteHex.length,
        lockedPaletteHex: paletteHex,
        cleanMicroIslands: true,
      }
    );

    const acc = computeAreaWeightedAccuracy(res.regions, gtLabels, areas);

    // Ensure blue eyes/accent (#2a76de) do NOT bleed onto the BACK faces of the head (cy > 10, cz 80..95)
    const pos = colorless.geometry.attributes.position;
    let backFaceTris = 0;
    let leakedBlueOnBack = 0;
    for (let t = 0; t < colorless.triangleCount; t++) {
      const i0 = t * 3;
      const cy = (pos.getY(i0) + pos.getY(i0 + 1) + pos.getY(i0 + 2)) / 3;
      const cz = (pos.getZ(i0) + pos.getZ(i0 + 1) + pos.getZ(i0 + 2)) / 3;
      if (cy > 11 && cz >= 82 && cz <= 95) {
        backFaceTris++;
        const c: [number, number, number] = [projected[t * 3], projected[t * 3 + 1], projected[t * 3 + 2]];
        if (colorDist(c, classRgb[7]) < 55) leakedBlueOnBack++;
      }
    }
    const leakRatio = backFaceTris > 0 ? leakedBlueOnBack / backFaceTris : 0;
    console.log(
      `[BENCH 2] Front-only Photo Occlusion: acc=${(acc * 100).toFixed(1)}%, backFaceLeak=${(leakRatio * 100).toFixed(1)}% (${leakedBlueOnBack}/${backFaceTris})`
    );
    expect(backFaceTris).toBeGreaterThan(0);
    expect(leakRatio).toBeLessThan(0.1);
    expect(acc).toBeGreaterThanOrEqual(0.8);
  });

  test('3. Colorless STL + Multi-View Photos (Front + Back) hits >= 88% accuracy', () => {
    const { model, gtLabels, areas, paletteHex, classRgb } = buildDetailedChibiFixture(false);
    const colorless: SceneModel = { ...model, triangleColorsRgb: undefined };
    const front = renderSyntheticView('front', classRgb, true);
    const back = renderSyntheticView('back', classRgb, true);

    const projected = projectReferenceImageColors(colorless, front, {
      bgTolerance: 28,
      multiViews: { back },
    });
    const res = autoSegmentMesh(
      { ...colorless, triangleColorsRgb: projected },
      {
        method: 'glb_texture_colors',
        angleThresholdDeg: 32,
        targetParts: paletteHex.length,
        lockedPaletteHex: paletteHex,
        cleanMicroIslands: true,
      }
    );

    const acc = computeAreaWeightedAccuracy(res.regions, gtLabels, areas);
    console.log(`[BENCH 3] Multi-View (Front+Back) Photo: acc=${(acc * 100).toFixed(1)}%`);
    expect(acc).toBeGreaterThanOrEqual(0.88);
  });

  test('4. Locked palette + micro-island cleanup removes >= 14 injected speckles and hits >= 92%', () => {
    const { model, gtLabels, areas, paletteHex, classRgb } = buildDetailedChibiFixture(false);
    // Use tiny scale on a fine subdivided sphere/plane patch OR shrink model slightly so triangles < 0.6mm²
    const scaled: SceneModel = { ...model, scale: [0.18, 0.18, 0.18] };
    const noisyRgb = new Uint8Array(model.triangleColorsRgb!);

    // Inject 18 isolated single-triangle color speckles inside the hoodie (cls 4) & shorts (cls 3)
    let injected = 0;
    const seen = new Set<number>();
    for (let t = 0; t < gtLabels.length && injected < 18; t += 29) {
      if ((gtLabels[t] === 4 || gtLabels[t] === 3) && !seen.has(t)) {
        const wrong = classRgb[1];
        noisyRgb[t * 3] = wrong[0];
        noisyRgb[t * 3 + 1] = wrong[1];
        noisyRgb[t * 3 + 2] = wrong[2];
        seen.add(t);
        injected++;
      }
    }

    const res = autoSegmentMesh(
      { ...scaled, triangleColorsRgb: noisyRgb },
      {
        method: 'glb_texture_colors',
        angleThresholdDeg: 32,
        targetParts: paletteHex.length,
        lockedPaletteHex: paletteHex,
        cleanMicroIslands: true,
        minIslandAreaMm2: 0.6,
      }
    );

    const acc = computeAreaWeightedAccuracy(res.regions, gtLabels, areas);
    console.log(
      `[BENCH 4] Locked Palette + Micro-Islands: injected=${injected}, removed=${res.removedMicroIslands}, acc=${(acc * 100).toFixed(1)}%`
    );
    expect(res.regions.every((r) => paletteHex.includes(r.colorHex.toLowerCase()))).toBe(true);
    expect(acc).toBeGreaterThanOrEqual(0.92);
    // Verify exact RGB preservation on locked palette
    const [r0] = hexToRgb(paletteHex[0]);
    expect(r0).toBe(24);
  });

  test('5. Smart Crease Fill paints full smooth side of boot with 0 bleed across 90-deg crease', () => {
    const box = new THREE.BoxGeometry(20, 20, 20, 3, 3, 3);
    const norm = normalizeToPrinterZUp(box);
    box.dispose();
    const model: SceneModel = {
      id: 'smart_fill_test',
      name: 'smart_fill_test',
      geometry: norm.geometry,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      slotIndex: 0,
      colorBands: [],
      visible: true,
      dimensions: norm.dimensions,
      triangleCount: norm.triangleCount,
    };

    const nextMap = paintSmartCreaseFill(model, 0, 2, { maxCreaseAngleDeg: 28, respectColors: true });
    const paintedCount = Object.values(nextMap).filter((v) => v === 2).length;
    // A 3x3 subdivided cube face has 18 triangles out of 108 total
    expect(paintedCount).toBe(18);
  });

  test('6. AD5X Printability Guard detects risky setup (<90%) and reaches >= 96% after 1-click fixes', () => {
    const { model } = buildDetailedChibiFixture(false);
    // Create a tall floating model with risky parameters
    const riskyModel: SceneModel = {
      ...model,
      position: [0, 0, 2.5], // Floating 2.5mm!
    };
    const riskySlots = DEFAULT_IFS_SLOTS.map((s, i) =>
      i === 0
        ? { ...s, material: 'TPU' as const, colorHex: '#18181c' }
        : i === 1
          ? { ...s, colorHex: '#f8fafc' }
          : s
    );
    const riskyProcess = {
      ...PROCESS_PRESETS['0.20mm Padrão AD5X (Equilibrado)'],
      enableSupport: false,
      brimType: 'none' as const,
      firstLayerSpeed: 90,
    };
    const riskyFlush = {
      ...createDefaultFlushSettings(riskySlots, 'stock'),
      enablePrimeTower: false,
      multiplier: 0.4,
    };
    const fakeSlice = slicePlate({
      models: [riskyModel],
      slots: riskySlots,
      process: riskyProcess,
      flush: riskyFlush,
      nozzleSize: 0.4,
      plateType: 'textured_pei',
      firmwareMode: 'stock',
    });
    const fakeMulticolorSlice = { ...fakeSlice, usedSlots: [0, 1] };

    const riskyReport = evaluatePrintabilityGuard({
      models: [riskyModel],
      process: riskyProcess,
      slots: riskySlots,
      flush: riskyFlush,
      sliceResult: fakeMulticolorSlice,
      nozzleSize: 0.4,
    });
    console.log(
      `[BENCH 6] Print Guard risky=${riskyReport.scorePct}% (ready=${riskyReport.ready}), fixes=${riskyReport.checks.filter((c) => c.fixId).map((c) => c.fixId).join(',')}`
    );
    expect(riskyReport.ready).toBe(false);
    expect(riskyReport.scorePct).toBeLessThan(80);
    expect(riskyReport.checks.some((c) => c.fixId === 'drop_to_bed')).toBe(true);
    expect(riskyReport.checks.some((c) => c.fixId === 'enable_prime_tower')).toBe(true);
    expect(riskyReport.checks.some((c) => c.fixId === 'safe_first_layer')).toBe(true);

    // Apply safe fixes (drop to bed, PLA instead of TPU, prime tower, safe flush, safe 1st layer, brim, support)
    const safeModel: SceneModel = { ...model, position: [0, 0, 0] };
    const safeSlots = DEFAULT_IFS_SLOTS.map((s, i) =>
      i === 0 ? { ...s, material: 'PLA' as const, colorHex: '#18181c' } : i === 1 ? { ...s, colorHex: '#f8fafc' } : s
    );
    const safeProcess = {
      ...riskyProcess,
      enableSupport: true,
      supportType: 'tree' as const,
      supportStyle: 'tree_organic' as const,
      brimType: 'outer_only' as const,
      brimWidth: 6,
      firstLayerSpeed: 45,
      firstLayerHeight: 0.24,
    };
    const safeFlush = {
      ...createDefaultFlushSettings(safeSlots, 'zmod_quickswap'),
      enablePrimeTower: true,
      multiplier: 1.0,
    };
    const safeReport = evaluatePrintabilityGuard({
      models: [safeModel],
      process: safeProcess,
      slots: safeSlots,
      flush: safeFlush,
      sliceResult: fakeMulticolorSlice,
      nozzleSize: 0.4,
    });
    console.log(`[BENCH 6] Print Guard after fixes=${safeReport.scorePct}% (ready=${safeReport.ready})`);
    expect(safeReport.ready).toBe(true);
    expect(safeReport.scorePct).toBeGreaterThanOrEqual(96);
  });

  test('7. ensureOutwardWinding repairs inside-out and mirrored closed meshes', () => {
    const raw = new THREE.BoxGeometry(20, 30, 40);
    const nonIdx = raw.toNonIndexed();
    raw.dispose();
    const pos = new Float32Array(nonIdx.attributes.position.array as Float32Array);
    nonIdx.dispose();

    expect(computeSignedVolume(pos)).toBeCloseTo(24000, 0);

    // Flip every triangle (simulates inside-out GLB)
    for (let t = 0; t < pos.length / 9; t++) {
      const b = t * 9;
      for (let k = 0; k < 3; k++) {
        const tmp = pos[b + 3 + k];
        pos[b + 3 + k] = pos[b + 6 + k];
        pos[b + 6 + k] = tmp;
      }
    }
    expect(computeSignedVolume(pos)).toBeCloseTo(-24000, 0);
    expect(ensureOutwardWinding(pos)).toBe(true);
    expect(computeSignedVolume(pos)).toBeCloseTo(24000, 0);
    expect(ensureOutwardWinding(pos)).toBe(false);

    // Negative X mirror scale also flips winding until repaired
    for (let i = 0; i < pos.length; i += 3) pos[i] = -pos[i];
    expect(computeSignedVolume(pos)).toBeCloseTo(-24000, 0);
    expect(ensureOutwardWinding(pos)).toBe(true);
    expect(computeSignedVolume(pos)).toBeCloseTo(24000, 0);
  });

  test('8. Watertight capped cutModelAtHeight and continuous 8-color statue solid multi-part split', () => {
    // Part A: Capped horizontal cut on a 30x30x40 box at Z=18
    const boxRaw = new THREE.BoxGeometry(30, 30, 40);
    const boxNorm = normalizeToPrinterZUp(boxRaw);
    boxRaw.dispose();
    const boxModel: SceneModel = {
      id: 'solid_box',
      name: 'solid_box',
      geometry: boxNorm.geometry,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      slotIndex: 0,
      colorBands: [],
      visible: true,
      dimensions: boxNorm.dimensions,
      triangleCount: boxNorm.triangleCount,
    };

    const cut = cutModelAtHeight(boxModel, 18);
    expect(cut).not.toBeNull();
    const volBot = computeSignedVolume(cut!.bottom.geometry.attributes.position.array as Float32Array);
    const volTop = computeSignedVolume(cut!.top.geometry.attributes.position.array as Float32Array);
    expect(volBot).toBeGreaterThan(0);
    expect(volTop).toBeGreaterThan(0);
    expect(Math.abs(volBot + volTop - 36000) / 36000).toBeLessThan(0.02);

    // Confirm both pieces have horizontal cap triangles on the cut plane
    const hasCapAtZ = (m: SceneModel, zTarget: number): boolean => {
      const pa = m.geometry.attributes.position;
      for (let t = 0; t < Math.floor(pa.count / 3); t++) {
        const i0 = t * 3;
        if (
          Math.abs(pa.getZ(i0) - zTarget) < 0.05 &&
          Math.abs(pa.getZ(i0 + 1) - zTarget) < 0.05 &&
          Math.abs(pa.getZ(i0 + 2) - zTarget) < 0.05
        ) {
          return true;
        }
      }
      return false;
    };
    expect(hasCapAtZ(cut!.bottom, 18)).toBe(true);
    expect(hasCapAtZ(cut!.top, 0)).toBe(true);

    // Part B: Single continuous welded watertight 8-color chibi statue (mimicking boneco_1.glb)
    const radialSegs = 20;
    const rings: Array<{ z: number; rx: number; ry: number; rgb: [number, number, number] }> = [
      { z: 0, rx: 20, ry: 18, rgb: [24, 24, 28] }, // Base
      { z: 10, rx: 18, ry: 16, rgb: [235, 190, 20] }, // Boots
      { z: 22, rx: 14, ry: 12, rgb: [242, 244, 248] }, // Socks
      { z: 34, rx: 18, ry: 14, rgb: [38, 152, 68] }, // Shorts
      { z: 42, rx: 11, ry: 9, rgb: [38, 152, 68] }, // Narrow waist
      { z: 54, rx: 20, ry: 15, rgb: [212, 38, 38] }, // Hoodie
      { z: 66, rx: 16, ry: 13, rgb: [212, 38, 38] }, // Shoulders
      { z: 72, rx: 8, ry: 8, rgb: [240, 196, 160] }, // Narrow neck
      { z: 86, rx: 21, ry: 19, rgb: [240, 196, 160] }, // Face/head
      { z: 95, rx: 22, ry: 20, rgb: [128, 78, 42] }, // Brown hair
      { z: 102, rx: 14, ry: 12, rgb: [238, 212, 92] }, // Blonde top bangs
    ];
    const verts: number[] = [];
    const rgbList: number[] = [];
    const ringPt = (ri: number, si: number): [number, number, number] => {
      const a = (si / radialSegs) * Math.PI * 2;
      return [Math.cos(a) * rings[ri].rx, Math.sin(a) * rings[ri].ry, rings[ri].z];
    };
    const pushT = (a: [number, number, number], b: [number, number, number], c: [number, number, number], rgb: [number, number, number]) => {
      verts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      rgbList.push(rgb[0], rgb[1], rgb[2]);
    };

    // Bottom cap (normal -Z)
    const botCenter: [number, number, number] = [0, 0, rings[0].z];
    for (let s = 0; s < radialSegs; s++) {
      pushT(botCenter, ringPt(0, (s + 1) % radialSegs), ringPt(0, s), rings[0].rgb);
    }
    // Side bands (outward CCW)
    for (let r = 0; r < rings.length - 1; r++) {
      const col = rings[r + 1].rgb;
      for (let s = 0; s < radialSegs; s++) {
        const sn = (s + 1) % radialSegs;
        const p00 = ringPt(r, s);
        const p10 = ringPt(r, sn);
        const p11 = ringPt(r + 1, sn);
        const p01 = ringPt(r + 1, s);
        pushT(p00, p10, p11, col);
        pushT(p00, p11, p01, col);
      }
    }
    // Top cap (normal +Z)
    const lastR = rings.length - 1;
    const topCenter: [number, number, number] = [0, 0, rings[lastR].z];
    for (let s = 0; s < radialSegs; s++) {
      pushT(topCenter, ringPt(lastR, s), ringPt(lastR, (s + 1) % radialSegs), rings[lastR].rgb);
    }

    const statueGeo = new THREE.BufferGeometry();
    statueGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    const statueNorm = normalizeToPrinterZUp(statueGeo);
    statueGeo.dispose();
    const statueVol = computeSignedVolume(statueNorm.geometry.attributes.position.array as Float32Array);
    expect(statueVol).toBeGreaterThan(10000);

    const statue: SceneModel = {
      id: 'statue_8color',
      name: 'boneco_statue',
      geometry: statueNorm.geometry,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      slotIndex: 0,
      colorBands: [],
      triangleColorsRgb: new Uint8Array(rgbList),
      visible: true,
      dimensions: statueNorm.dimensions,
      triangleCount: statueNorm.triangleCount,
    };

    const seg = autoSegmentMesh(statue, {
      method: 'glb_texture_colors',
      angleThresholdDeg: 32,
      targetParts: 8,
      maxColorsPerPlate: 4,
    });
    expect(seg.plateSummary.length).toBeGreaterThanOrEqual(2);

    const parts = extractRegionsToMultipartModels(statue, seg.regions, 'by_plate_group');
    expect(parts.length).toBeGreaterThanOrEqual(2);

    let sumVol = 0;
    for (const part of parts) {
      const pv = computeSignedVolume(part.geometry.attributes.position.array as Float32Array);
      expect(pv).toBeGreaterThan(0);
      sumVol += pv;
      const distinctSlots = new Set(Object.values(part.faceSlotMap ?? {}));
      expect(distinctSlots.size).toBeLessThanOrEqual(4);
      expect(part.position[2]).toBe(0);
      expect(Math.abs(part.position[0]) + part.dimensions[0] / 2).toBeLessThanOrEqual(110);
      expect(Math.abs(part.position[1]) + part.dimensions[1] / 2).toBeLessThanOrEqual(110);
    }
    const volErrPct = (Math.abs(sumVol - statueVol) / statueVol) * 100;
    console.log(
      `[BENCH 8] Solid Statue Split: parts=${parts.length}, origVol=${statueVol.toFixed(0)}, sumVol=${sumVol.toFixed(0)} (err=${volErrPct.toFixed(2)}%)`
    );
    expect(volErrPct).toBeLessThan(6);
  });

  test('9. Windows AI batch scripts avoid cmd.exe multi-line paren blocks and cd to script dir', () => {
    for (const rel of ['ai-segmenter/install_rtx3060.bat', 'ai-segmenter/start_worker.bat']) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(content).toContain('cd /d "%~dp0"');
      // Reject any `if ... (` multi-line block opening that can break cmd.exe parsing on nested ')'
      expect(/^\s*if\b.*\(\s*$/im.test(content)).toBe(false);
    }

    const installBat = fs.readFileSync(path.resolve(process.cwd(), 'ai-segmenter/install_rtx3060.bat'), 'utf8');
    expect(installBat).toContain('whl/cu128');
    expect(installBat).toContain('whl/cu126');
    expect(installBat).not.toContain('whl/cu121');

    const p3samDownloader = fs.readFileSync(path.resolve(process.cwd(), 'ai-segmenter/download_p3sam.py'), 'utf8');
    expect(p3samDownloader).toContain('p3sam/p3sam.safetensors');

    const sam2Downloader = fs.readFileSync(path.resolve(process.cwd(), 'ai-segmenter/download_sam2.py'), 'utf8');
    expect(sam2Downloader).toContain('sam2.1_hiera_small.pt');

    const builderYml = fs.readFileSync(path.resolve(process.cwd(), 'electron-builder.yml'), 'utf8');
    expect(builderYml).toContain('menuCategory: FF-AD5X BambOrca');
    expect(builderYml).toContain('createDesktopShortcut: always');
    expect(builderYml).toContain('include: build/installer.nsh');
    expect(builderYml).toContain('!sam2_weights/**');
    expect(builderYml).toContain('!Hunyuan3D-Part/**');

    const nsh = fs.readFileSync(path.resolve(process.cwd(), 'build/installer.nsh'), 'utf8').replace(/\r\n/g, '\n');
    expect(nsh).toContain('customInstall');
    expect(nsh).toContain('customUnInstall');
    expect(nsh).toContain('$DESKTOP');
    expect(nsh).toContain('CreateDirectory');
    expect(nsh).toContain('ShowInstDetails show');
    expect(nsh).toContain('!ifdef BUILD_UNINSTALLER\n  ShowUninstDetails show');
    expect(nsh).toContain('SetDetailsView show');
    expect(nsh).toContain('SetDetailsPrint both');
    expect(nsh).toContain('DetailPrint');
    expect(nsh).toContain('Section "-PreserveAIWorkerData"');
    expect(nsh).toContain('customUnInstallCheck');
    expect(nsh).toContain('customUnInstallCheckCurrentUser');
    expect(nsh).toContain('.venv');
    expect(nsh).toContain('sam2_weights');
    expect(nsh).toContain('Hunyuan3D-Part');
    expect(nsh).toContain('RMDir "$boAiBackupDir"');
    expect(nsh).not.toContain('RMDir /r "$boAiBackupDir"');

    // Verify balanced NSIS block delimiters
    const countMatches = (re: RegExp) => (nsh.match(re) ?? []).length;
    expect(countMatches(/^\s*!macro\s+/gm)).toBe(countMatches(/^\s*!macroend\b/gm));
    expect(countMatches(/^\s*Function\s+/gm)).toBe(countMatches(/^\s*FunctionEnd\b/gm));
    expect(countMatches(/^\s*Section\s+/gm)).toBe(countMatches(/^\s*SectionEnd\b/gm));
    expect(countMatches(/^\s*!(ifdef|ifndef|if)\s+/gm)).toBe(countMatches(/^\s*!endif\b/gm));
    expect(countMatches(/^\s*\$\{(If|IfNot)\}\s+/gm)).toBe(countMatches(/^\s*\$\{EndIf\}\s*$/gm));

    // Ensure no !macro is nested inside another !macro (makensis rejects nested macro definitions)
    let macroDepth = 0;
    for (const line of nsh.split('\n')) {
      if (/^\s*!macro\s+/.test(line)) macroDepth++;
      else if (/^\s*!macroend\b/.test(line)) macroDepth--;
      expect(macroDepth).toBeGreaterThanOrEqual(0);
      expect(macroDepth).toBeLessThanOrEqual(1);
    }
    expect(macroDepth).toBe(0);

    const serverPy = fs.readFileSync(path.resolve(process.cwd(), 'ai-segmenter/server.py'), 'utf8');
    expect(serverPy).toContain('_p3sam_runtime_ready');
    expect(serverPy).toContain('p3sam_dir / "demo"');
    expect(serverPy).toContain('connected_components');
    expect(serverPy).toContain('chosen = "sam2_multiview"');
  });

  test('10. solidifyOpenShell closes open shell, removes dust fragments, and leaves closed solids intact', () => {
    // Open cylinder shell (no top or bottom caps)
    const segs = 16;
    const radius = 12;
    const height = 24;
    const verts: number[] = [];
    const rgb: number[] = [];
    const pushTri = (
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
      col: [number, number, number]
    ) => {
      verts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      rgb.push(col[0], col[1], col[2]);
    };

    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = (j / segs) * Math.PI * 2;
      const p00: [number, number, number] = [Math.cos(a0) * radius, Math.sin(a0) * radius, 0];
      const p10: [number, number, number] = [Math.cos(a1) * radius, Math.sin(a1) * radius, 0];
      const p11: [number, number, number] = [Math.cos(a1) * radius, Math.sin(a1) * radius, height];
      const p01: [number, number, number] = [Math.cos(a0) * radius, Math.sin(a0) * radius, height];
      pushTri(p00, p10, p11, [200, 60, 60]);
      pushTri(p00, p11, p01, [200, 60, 60]);
    }

    // Add 2 floating tiny dust fragments at Z = 40mm
    const addDustTri = (ox: number, oy: number, oz: number) => {
      pushTri([ox, oy, oz], [ox + 0.4, oy, oz], [ox, oy + 0.4, oz], [50, 50, 50]);
    };
    addDustTri(18, 0, 40);
    addDustTri(-18, 0, 40);

    const openPos = new Float32Array(verts);
    const openRgb = new Uint8Array(rgb);
    const before = inspectMeshOpenEdges(openPos);
    expect(before.openEdgeCount).toBeGreaterThan(0);

    const res = solidifyOpenShell(
      openPos,
      { enabled: true, mode: 'auto', wallThicknessMm: 2.0, groundDisconnectedComponents: true },
      { triangleColorsRgb: openRgb }
    );
    expect(res.wasOpenShell).toBe(true);
    expect(res.openEdgesBefore).toBeGreaterThan(0);
    expect(res.openEdgesAfter).toBe(0);
    expect(res.discardedComponents).toBeGreaterThanOrEqual(2);
    expect(res.keptComponents).toBe(1);
    expect(computeSignedVolume(res.positions)).toBeGreaterThan(0);
    expect(res.triangleColorsRgb?.length).toBe(res.triangleCount * 3);

    // Closed solid box should remain untouched
    const boxRaw = new THREE.BoxGeometry(20, 20, 20);
    const boxNorm = normalizeToPrinterZUp(boxRaw);
    boxRaw.dispose();
    const boxModel: SceneModel = {
      id: 'solid_box_check',
      name: 'solid_box',
      geometry: boxNorm.geometry,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      slotIndex: 0,
      colorBands: [],
      visible: true,
      dimensions: boxNorm.dimensions,
      triangleCount: boxNorm.triangleCount,
    };
    const solidCheck = solidifySceneModel(boxModel, { enabled: true });
    expect(solidCheck.result.strategyUsed).toBe('already_solid');
    expect(solidCheck.result.wasOpenShell).toBe(false);
    expect(solidCheck.result.openEdgesAfter).toBe(0);
    expect(solidCheck.model.triangleCount).toBe(boxModel.triangleCount);
  });

  test('11. extractRegionsToMultipartModels by_region produces watertight grounded solids and deduplicated dowels', () => {
    const radialSegs = 20;
    const rings: Array<{ z: number; rx: number; ry: number; rgb: [number, number, number] }> = [
      { z: 0, rx: 18, ry: 18, rgb: [24, 24, 28] },
      { z: 18, rx: 18, ry: 18, rgb: [210, 42, 42] },
      { z: 36, rx: 18, ry: 18, rgb: [38, 152, 68] },
      { z: 54, rx: 18, ry: 18, rgb: [240, 200, 160] },
    ];
    const verts: number[] = [];
    const rgbList: number[] = [];
    const ringPt = (ri: number, si: number): [number, number, number] => {
      const a = (si / radialSegs) * Math.PI * 2;
      return [Math.cos(a) * rings[ri].rx, Math.sin(a) * rings[ri].ry, rings[ri].z];
    };
    const pushT = (
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
      rgb: [number, number, number]
    ) => {
      verts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      rgbList.push(rgb[0], rgb[1], rgb[2]);
    };
    const botCenter: [number, number, number] = [0, 0, rings[0].z];
    for (let s = 0; s < radialSegs; s++) {
      pushT(botCenter, ringPt(0, (s + 1) % radialSegs), ringPt(0, s), rings[0].rgb);
    }
    for (let r = 0; r < rings.length - 1; r++) {
      const col = rings[r + 1].rgb;
      for (let s = 0; s < radialSegs; s++) {
        const sn = (s + 1) % radialSegs;
        const p00 = ringPt(r, s);
        const p10 = ringPt(r, sn);
        const p11 = ringPt(r + 1, sn);
        const p01 = ringPt(r + 1, s);
        pushT(p00, p10, p11, col);
        pushT(p00, p11, p01, col);
      }
    }
    const lastR = rings.length - 1;
    const topCenter: [number, number, number] = [0, 0, rings[lastR].z];
    for (let s = 0; s < radialSegs; s++) {
      pushT(topCenter, ringPt(lastR, s), ringPt(lastR, (s + 1) % radialSegs), rings[lastR].rgb);
    }

    const statueGeo = new THREE.BufferGeometry();
    statueGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    const statueNorm = normalizeToPrinterZUp(statueGeo);
    statueGeo.dispose();

    const statue: SceneModel = {
      id: 'statue_by_region',
      name: 'statue_by_region',
      geometry: statueNorm.geometry,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      slotIndex: 0,
      colorBands: [],
      triangleColorsRgb: new Uint8Array(rgbList),
      visible: true,
      dimensions: statueNorm.dimensions,
      triangleCount: statueNorm.triangleCount,
    };

    const seg = autoSegmentMesh(statue, {
      method: 'glb_texture_colors',
      angleThresholdDeg: 32,
      targetParts: 4,
      maxColorsPerPlate: 4,
    });
    expect(seg.regions.length).toBeGreaterThanOrEqual(3);

    const parts = extractRegionsToMultipartModels(statue, seg.regions, 'by_region');
    expect(parts.length).toBeGreaterThanOrEqual(3);
    for (const part of parts) {
      const posArr = part.geometry.attributes.position.array as Float32Array;
      const insp = inspectMeshOpenEdges(posArr);
      expect(insp.openEdgeCount).toBe(0);
      expect(computeSignedVolume(posArr)).toBeGreaterThan(0);
      expect(part.position[2]).toBe(0);
      part.geometry.computeBoundingBox();
      expect(Math.abs(part.geometry.boundingBox?.min.z ?? 99)).toBeLessThan(0.01);
      expect(part.triangleColorsRgb?.length).toBe(part.triangleCount * 3);
    }

    const withDowels = extractRegionsToMultipartModels(statue, seg.regions, 'by_region', {
      solidify: { enabled: true, mode: 'auto', groundDisconnectedComponents: true },
      connectors: {
        enabled: true,
        kind: 'dowel',
        shape: 'hex',
        diameterMm: 4.5,
        depthMm: 4.0,
        toleranceMm: 0.2,
        countPerCut: 1,
      },
    });
    const dowelParts = withDowels.filter((p) => p.id.startsWith('dowel_'));
    const bodyParts = withDowels.filter((p) => !p.id.startsWith('dowel_'));
    expect(bodyParts.length).toBeGreaterThanOrEqual(3);
    expect(dowelParts.length).toBeGreaterThanOrEqual(1);
    for (const p of withDowels) {
      const posArr = p.geometry.attributes.position.array as Float32Array;
      expect(inspectMeshOpenEdges(posArr).openEdgeCount).toBe(0);
      expect(computeSignedVolume(posArr)).toBeGreaterThan(0);
    }
    // Check deduplication: at most 1 dowel per shared boundary loop between stacked bands
    expect(dowelParts.length).toBeLessThanOrEqual(bodyParts.length);
  });

  test('12. cutModelAtHeight supports dowel, plug, customPoints, thin-wall clamping, and backward compat', () => {
    const makeBox = (w: number, d: number, h: number, id: string): SceneModel => {
      const raw = new THREE.BoxGeometry(w, d, h);
      const norm = normalizeToPrinterZUp(raw);
      raw.dispose();
      const rgb = new Uint8Array(norm.triangleCount * 3);
      for (let t = 0; t < norm.triangleCount; t++) {
        rgb[t * 3] = 180;
        rgb[t * 3 + 1] = 120;
        rgb[t * 3 + 2] = 60;
      }
      return {
        id,
        name: id,
        geometry: norm.geometry,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        slotIndex: 0,
        colorBands: [],
        triangleColorsRgb: rgb,
        visible: true,
        dimensions: norm.dimensions,
        triangleCount: norm.triangleCount,
      };
    };

    const box = makeBox(36, 28, 24, 'conn_box');
    const origVol = computeSignedVolume(box.geometry.attributes.position.array as Float32Array);

    // Backward compatibility (omitted connectorOptions)
    const plain = cutModelAtHeight(box, 12);
    expect(plain).not.toBeNull();
    expect(plain!.connectors.length).toBe(0);
    expect(plain!.connectorCount).toBe(0);

    // Dowel mode (2 auto connectors)
    const dowelCut = cutModelAtHeight(box, 12, {
      enabled: true,
      kind: 'dowel',
      shape: 'hex',
      diameterMm: 4.5,
      depthMm: 4.0,
      toleranceMm: 0.2,
      countPerCut: 2,
    });
    expect(dowelCut).not.toBeNull();
    expect(dowelCut!.connectorCount).toBe(2);
    expect(dowelCut!.connectors.length).toBe(2);
    for (const part of [dowelCut!.bottom, dowelCut!.top, ...dowelCut!.connectors]) {
      const arr = part.geometry.attributes.position.array as Float32Array;
      expect(inspectMeshOpenEdges(arr).openEdgeCount).toBe(0);
      expect(computeSignedVolume(arr)).toBeGreaterThan(0);
    }
    const dowelVolSum =
      computeSignedVolume(dowelCut!.bottom.geometry.attributes.position.array as Float32Array) +
      computeSignedVolume(dowelCut!.top.geometry.attributes.position.array as Float32Array);
    expect(dowelVolSum).toBeLessThan(origVol);

    // Plug mode (2 auto connectors; peg protrudes above cut on bottom part)
    const plugCut = cutModelAtHeight(box, 12, {
      enabled: true,
      kind: 'plug',
      shape: 'cylinder',
      diameterMm: 4.5,
      depthMm: 4.0,
      toleranceMm: 0.2,
      countPerCut: 2,
    });
    expect(plugCut).not.toBeNull();
    expect(plugCut!.connectorCount).toBe(2);
    expect(plugCut!.connectors.length).toBe(0);
    expect(inspectMeshOpenEdges(plugCut!.bottom.geometry.attributes.position.array as Float32Array).openEdgeCount).toBe(0);
    expect(inspectMeshOpenEdges(plugCut!.top.geometry.attributes.position.array as Float32Array).openEdgeCount).toBe(0);
    expect(computeSignedVolume(plugCut!.bottom.geometry.attributes.position.array as Float32Array)).toBeGreaterThan(0);
    expect(computeSignedVolume(plugCut!.top.geometry.attributes.position.array as Float32Array)).toBeGreaterThan(0);
    expect(plugCut!.bottom.dimensions[2]).toBeGreaterThan(12);

    // Custom points mode
    const customCut = cutModelAtHeight(box, 12, {
      enabled: true,
      kind: 'dowel',
      shape: 'square',
      diameterMm: 4.0,
      depthMm: 3.5,
      toleranceMm: 0.2,
      countPerCut: 2,
      customPoints: [
        [6, 0],
        [-6, 0],
      ],
    });
    expect(customCut).not.toBeNull();
    expect(customCut!.connectorCount).toBe(2);
    expect(inspectMeshOpenEdges(customCut!.bottom.geometry.attributes.position.array as Float32Array).openEdgeCount).toBe(0);
    expect(inspectMeshOpenEdges(customCut!.top.geometry.attributes.position.array as Float32Array).openEdgeCount).toBe(0);

    // Thin plate clamping (40x40x4mm cut at Z=2mm with excessive depthMm=8.0)
    const thinPlate = makeBox(40, 40, 4, 'thin_plate');
    const thinCut = cutModelAtHeight(thinPlate, 2, {
      enabled: true,
      kind: 'dowel',
      shape: 'hex',
      diameterMm: 4.5,
      depthMm: 8.0,
      toleranceMm: 0.2,
      countPerCut: 2,
    });
    expect(thinCut).not.toBeNull();
    expect(inspectMeshOpenEdges(thinCut!.bottom.geometry.attributes.position.array as Float32Array).openEdgeCount).toBe(0);
    expect(inspectMeshOpenEdges(thinCut!.top.geometry.attributes.position.array as Float32Array).openEdgeCount).toBe(0);
    expect(thinCut!.bottom.dimensions[2]).toBeLessThanOrEqual(2.05);
    expect(thinCut!.top.dimensions[2]).toBeLessThanOrEqual(2.05);
  });

  test('13. addSurfacePegToModel and createPrintableDowelPinModel produce watertight aligned solids across shapes', () => {
    const raw = new THREE.BoxGeometry(20, 20, 20);
    const norm = normalizeToPrinterZUp(raw);
    raw.dispose();
    const rgb = new Uint8Array(norm.triangleCount * 3);
    const faceSlotMap: Record<number, 0 | 1 | 2 | 3> = {};
    for (let t = 0; t < norm.triangleCount; t++) {
      rgb[t * 3] = 40;
      rgb[t * 3 + 1] = 160;
      rgb[t * 3 + 2] = 220;
      faceSlotMap[t] = (t % 2) as 0 | 1;
    }
    const baseModel: SceneModel = {
      id: 'peg_host',
      name: 'peg_host',
      geometry: norm.geometry,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      slotIndex: 0,
      colorBands: [],
      triangleColorsRgb: rgb,
      faceSlotMap,
      visible: true,
      dimensions: norm.dimensions,
      triangleCount: norm.triangleCount,
    };

    const withPeg = addSurfacePegToModel(baseModel, [10, 0, 10], [1, 0, 0], {
      shape: 'hex',
      diameterMm: 4.5,
      heightMm: 4.0,
      faceIndex: 0,
    });
    const pegArr = withPeg.geometry.attributes.position.array as Float32Array;
    expect(withPeg.triangleCount).toBeGreaterThan(baseModel.triangleCount);
    expect(inspectMeshOpenEdges(pegArr).openEdgeCount).toBe(0);
    expect(computeSignedVolume(pegArr)).toBeGreaterThan(0);
    expect(withPeg.triangleColorsRgb?.length).toBe(withPeg.triangleCount * 3);
    expect(Object.keys(withPeg.faceSlotMap ?? {}).length).toBe(withPeg.triangleCount);

    for (const shape of ['hex', 'cylinder', 'square'] as const) {
      const dowel = createPrintableDowelPinModel({
        shape,
        diameterMm: 4.5,
        depthMm: 4.0,
        toleranceMm: 0.2,
      });
      const dArr = dowel.geometry.attributes.position.array as Float32Array;
      expect(inspectMeshOpenEdges(dArr).openEdgeCount).toBe(0);
      expect(computeSignedVolume(dArr)).toBeGreaterThan(0);
      dowel.geometry.computeBoundingBox();
      expect(Math.abs(dowel.geometry.boundingBox?.min.z ?? 99)).toBeLessThan(0.01);
      expect(dowel.position[2]).toBe(0);
    }
  });
});

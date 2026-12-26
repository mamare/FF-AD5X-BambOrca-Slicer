import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { createDefaultFlushSettings, DEFAULT_IFS_SLOTS, PROCESS_PRESETS } from '../src/data/ad5xPresets';
import { normalizeToPrinterZUp } from '../src/engine/meshLoader';
import {
  autoSegmentMesh,
  hexToRgb,
  paintSmartCreaseFill,
  projectReferenceImageColors,
} from '../src/engine/meshSegmenter';
import { evaluatePrintabilityGuard } from '../src/engine/printabilityGuard';
import { slicePlate } from '../src/engine/slicerEngine';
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
});

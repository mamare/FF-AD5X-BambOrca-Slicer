import * as THREE from 'three';
import { AD5X_SPECS } from '../data/ad5xPresets';
import type { SceneModel } from '../types/slicer';
import { normalizeToPrinterZUp } from './meshLoader';

/**
 * Exports all visible SceneModels (with position, rotation, scale applied in bed coordinates)
 * into a single binary STL Uint8Array ready for OrcaSlicer CLI or GUI handoff.
 */
export function exportModelsToBinarySTL(
  models: SceneModel[],
  options?: { centerOffsetMm?: [number, number] }
): Uint8Array {
  const visible = models.filter((m) => m.visible);
  const offsetX = options?.centerOffsetMm?.[0] ?? 0;
  const offsetY = options?.centerOffsetMm?.[1] ?? 0;
  let totalTriangles = 0;

  const bakedArrays: Float32Array[] = [];

  for (const model of visible) {
    const posAttr = model.geometry.attributes.position;
    const count = posAttr.count;
    const triCount = Math.floor(count / 3);
    totalTriangles += triCount;

    const matrix = new THREE.Matrix4();
    const quat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(model.rotation[0]),
        THREE.MathUtils.degToRad(model.rotation[1]),
        THREE.MathUtils.degToRad(model.rotation[2]),
        'XYZ'
      )
    );
    const pos = new THREE.Vector3(
      model.position[0] + offsetX,
      model.position[1] + offsetY,
      model.position[2]
    );
    const scl = new THREE.Vector3(model.scale[0], model.scale[1], model.scale[2]);
    matrix.compose(pos, quat, scl);

    const out = new Float32Array(triCount * 9);
    const v = new THREE.Vector3();
    for (let i = 0; i < triCount * 3; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(matrix);
      out[i * 3] = v.x;
      out[i * 3 + 1] = v.y;
      out[i * 3 + 2] = v.z;
    }
    bakedArrays.push(out);
  }

  const buffer = new ArrayBuffer(84 + totalTriangles * 50);
  const view = new DataView(buffer);

  // 80-byte header
  const header = 'FF-AD5X BambOrca Slicer Binary STL';
  for (let i = 0; i < header.length; i++) {
    view.setUint8(i, header.charCodeAt(i));
  }
  view.setUint32(80, totalTriangles, true);

  let offset = 84;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (const arr of bakedArrays) {
    const triCount = Math.floor(arr.length / 9);
    for (let t = 0; t < triCount; t++) {
      const i = t * 9;
      a.set(arr[i], arr[i + 1], arr[i + 2]);
      b.set(arr[i + 3], arr[i + 4], arr[i + 5]);
      c.set(arr[i + 6], arr[i + 7], arr[i + 8]);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      n.crossVectors(ab, ac).normalize();

      view.setFloat32(offset, n.x, true);
      view.setFloat32(offset + 4, n.y, true);
      view.setFloat32(offset + 8, n.z, true);
      view.setFloat32(offset + 12, a.x, true);
      view.setFloat32(offset + 16, a.y, true);
      view.setFloat32(offset + 20, a.z, true);
      view.setFloat32(offset + 24, b.x, true);
      view.setFloat32(offset + 28, b.y, true);
      view.setFloat32(offset + 32, b.z, true);
      view.setFloat32(offset + 36, c.x, true);
      view.setFloat32(offset + 40, c.y, true);
      view.setFloat32(offset + 44, c.z, true);
      view.setUint16(offset + 48, 0, true);
      offset += 50;
    }
  }

  return new Uint8Array(buffer);
}

type Pt3 = [number, number, number];

function lerpPtAtZ(p1: Pt3, p2: Pt3, cutZ: number): Pt3 {
  const dz = p2[2] - p1[2];
  const t = Math.abs(dz) < 1e-8 ? 0 : (cutZ - p1[2]) / dz;
  return [
    p1[0] + (p2[0] - p1[0]) * t,
    p1[1] + (p2[1] - p1[1]) * t,
    cutZ,
  ];
}

function clipTriangleByZPlane(
  p0: Pt3,
  p1: Pt3,
  p2: Pt3,
  cutZ: number
): { below: Array<[Pt3, Pt3, Pt3]>; above: Array<[Pt3, Pt3, Pt3]>; capEdge?: [Pt3, Pt3] } {
  const pts: Pt3[] = [p0, p1, p2];
  const eps = 1e-5;
  const dists = pts.map((p) => p[2] - cutZ);
  const allBelow = dists.every((d) => d <= eps);
  const allAbove = dists.every((d) => d >= -eps);

  if (allBelow) return { below: [[p0, p1, p2]], above: [] };
  if (allAbove) return { below: [], above: [[p0, p1, p2]] };

  // Find lone vertex on one side of the cut plane (preserving winding order via cyclic rotation)
  const isAbove = dists.map((d) => d > 0);
  const aboveCount = isAbove.filter(Boolean).length;
  const loneIsAbove = aboveCount === 1;
  const loneIdx = isAbove.findIndex((a) => a === loneIsAbove);
  const vLone = pts[loneIdx];
  const vNext = pts[(loneIdx + 1) % 3];
  const vPrev = pts[(loneIdx + 2) % 3];

  const i1 = lerpPtAtZ(vLone, vNext, cutZ);
  const i2 = lerpPtAtZ(vLone, vPrev, cutZ);

  const loneTri: [Pt3, Pt3, Pt3] = [vLone, i1, i2];
  const quadTri1: [Pt3, Pt3, Pt3] = [i1, vNext, vPrev];
  const quadTri2: [Pt3, Pt3, Pt3] = [i1, vPrev, i2];

  // CCW oriented around the solid interior when viewed from +Z
  const capEdge: [Pt3, Pt3] = loneIsAbove ? [i1, i2] : [i2, i1];

  return loneIsAbove
    ? { below: [quadTri1, quadTri2], above: [loneTri], capEdge }
    : { below: [loneTri], above: [quadTri1, quadTri2], capEdge };
}

interface CapSegment {
  a: [number, number];
  b: [number, number];
  rgb?: [number, number, number];
  slot?: 0 | 1 | 2 | 3;
}

interface CapTriResult {
  tri: [Pt3, Pt3, Pt3];
  rgb?: [number, number, number];
  slot?: 0 | 1 | 2 | 3;
}

function pointInPolygon2D(px: number, py: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function signedArea2D(poly: Array<[number, number]>): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s * 0.5;
}

function capPlanarCutSection(
  segments: CapSegment[],
  cutZ: number
): { topCapTris: CapTriResult[]; bottomCapTris: CapTriResult[] } {
  const validSegs = segments.filter((s) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) >= 1e-5);
  if (validSegs.length < 3) return { topCapTris: [], bottomCapTris: [] };

  const qKey = (p: [number, number]): string => `${Math.round(p[0] * 50)}_${Math.round(p[1] * 50)}`;
  const startBuckets = new Map<string, number[]>();
  const startPtByKey = new Map<string, [number, number]>();
  const used = new Uint8Array(validSegs.length);

  for (let i = 0; i < validSegs.length; i++) {
    const sk = qKey(validSegs[i].a);
    let list = startBuckets.get(sk);
    if (!list) {
      list = [];
      startBuckets.set(sk, list);
      startPtByKey.set(sk, validSegs[i].a);
    }
    list.push(i);
  }

  interface RawLoop {
    pts: Array<[number, number]>;
    area: number;
    rgb?: [number, number, number];
    slot?: 0 | 1 | 2 | 3;
  }
  const loops: RawLoop[] = [];

  for (let i = 0; i < validSegs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const pts: Array<[number, number]> = [validSegs[i].a];
    const loopSegs: CapSegment[] = [validSegs[i]];
    const startKey = qKey(validSegs[i].a);
    let curPt = validSegs[i].b;
    let curKey = qKey(curPt);
    let safety = validSegs.length + 4;

    while (curKey !== startKey && safety-- > 0) {
      pts.push(curPt);
      const bucket = startBuckets.get(curKey);
      let nextIdx = -1;
      if (bucket) {
        for (const cand of bucket) {
          if (!used[cand]) {
            nextIdx = cand;
            break;
          }
        }
      }

      if (nextIdx === -1) {
        // Snap open tip to nearest unused segment start within 1.5mm (handles slightly non-manifold GLBs)
        let bestDist = 1.5;
        for (const [k, bList] of startBuckets.entries()) {
          if (k === startKey) {
            const dStart = Math.hypot(pts[0][0] - curPt[0], pts[0][1] - curPt[1]);
            if (dStart < bestDist) {
              bestDist = dStart;
              nextIdx = -2; // close back to start
            }
            continue;
          }
          let avail = -1;
          for (const cand of bList) {
            if (!used[cand]) {
              avail = cand;
              break;
            }
          }
          if (avail === -1) continue;
          const sp = startPtByKey.get(k);
          if (!sp) continue;
          const d = Math.hypot(sp[0] - curPt[0], sp[1] - curPt[1]);
          if (d < bestDist) {
            bestDist = d;
            nextIdx = avail;
          }
        }
        if (nextIdx === -2) {
          curKey = startKey;
          break;
        }
      }

      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      loopSegs.push(validSegs[nextIdx]);
      curPt = validSegs[nextIdx].b;
      curKey = qKey(curPt);
    }

    // Deduplicate near-identical consecutive vertices
    const cleanPts: Array<[number, number]> = [];
    for (const p of pts) {
      const prev = cleanPts[cleanPts.length - 1];
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 1e-4) {
        cleanPts.push(p);
      }
    }
    if (cleanPts.length >= 2) {
      const first = cleanPts[0];
      const last = cleanPts[cleanPts.length - 1];
      if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-4) cleanPts.pop();
    }
    if (cleanPts.length < 3) continue;

    const area = signedArea2D(cleanPts);
    if (Math.abs(area) <= 0.05) continue;

    // Majority vote for loop RGB and IFS slot
    let rgbVote: [number, number, number] | undefined;
    const rgbCounts = new Map<string, { count: number; rgb: [number, number, number] }>();
    const slotCounts = [0, 0, 0, 0];
    let hasSlot = false;
    for (const seg of loopSegs) {
      if (seg.rgb) {
        const rk = `${seg.rgb[0] >> 3}_${seg.rgb[1] >> 3}_${seg.rgb[2] >> 3}`;
        const existing = rgbCounts.get(rk);
        if (existing) existing.count++;
        else rgbCounts.set(rk, { count: 1, rgb: seg.rgb });
      }
      if (seg.slot !== undefined) {
        slotCounts[seg.slot]++;
        hasSlot = true;
      }
    }
    let bestRgbCount = 0;
    for (const entry of rgbCounts.values()) {
      if (entry.count > bestRgbCount) {
        bestRgbCount = entry.count;
        rgbVote = entry.rgb;
      }
    }
    let slotVote: 0 | 1 | 2 | 3 | undefined;
    if (hasSlot) {
      let bestS = 0;
      for (let s = 1; s < 4; s++) if (slotCounts[s] > slotCounts[bestS]) bestS = s;
      slotVote = bestS as 0 | 1 | 2 | 3;
    }

    loops.push({ pts: cleanPts, area, rgb: rgbVote, slot: slotVote });
  }

  const outers = loops.filter((l) => l.area > 0).sort((a, b) => a.area - b.area);
  const holes = loops.filter((l) => l.area < 0);
  const holesByOuter: RawLoop[][] = outers.map(() => []);

  for (const hole of holes) {
    const testPt = hole.pts[0];
    let assigned = -1;
    for (let oi = 0; oi < outers.length; oi++) {
      if (pointInPolygon2D(testPt[0], testPt[1], outers[oi].pts)) {
        assigned = oi;
        break;
      }
    }
    if (assigned >= 0) {
      holesByOuter[assigned].push(hole);
    }
  }

  const topCapTris: CapTriResult[] = [];
  const bottomCapTris: CapTriResult[] = [];

  for (let oi = 0; oi < outers.length; oi++) {
    const outer = outers[oi];
    const outerHoles = holesByOuter[oi];
    const contourVec2 = outer.pts.map(([x, y]) => new THREE.Vector2(x, y));
    const holeVec2s = outerHoles.map((h) => h.pts.map(([x, y]) => new THREE.Vector2(x, y)));
    const allPts: Array<[number, number]> = [...outer.pts];
    for (const h of outerHoles) {
      for (const p of h.pts) allPts.push(p);
    }

    let faces: number[][] = [];
    try {
      faces = THREE.ShapeUtils.triangulateShape(contourVec2, holeVec2s);
    } catch {
      continue;
    }

    for (const f of faces) {
      let ia = f[0];
      let ib = f[1];
      let ic = f[2];
      const pa = allPts[ia];
      const pb = allPts[ib];
      const pc = allPts[ic];
      if (!pa || !pb || !pc) continue;
      const cross2d = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
      if (Math.abs(cross2d) < 1e-7) continue;
      if (cross2d < 0) {
        const tmp = ib;
        ib = ic;
        ic = tmp;
      }
      const pA = allPts[ia];
      const pB = allPts[ib];
      const pC = allPts[ic];
      topCapTris.push({
        tri: [
          [pA[0], pA[1], cutZ],
          [pB[0], pB[1], cutZ],
          [pC[0], pC[1], cutZ],
        ],
        rgb: outer.rgb,
        slot: outer.slot,
      });
      bottomCapTris.push({
        tri: [
          [pA[0], pA[1], cutZ],
          [pC[0], pC[1], cutZ],
          [pB[0], pB[1], cutZ],
        ],
        rgb: outer.rgb,
        slot: outer.slot,
      });
    }
  }

  return { topCapTris, bottomCapTris };
}

/**
 * Splits a model horizontally at `cutZ` (in model height mm) into two clean planar printable geometries
 * (Bottom & Top), clipping straddling triangles at the cut plane, capping the cut cross-section watertight,
 * and preserving vertex RGB colors and per-triangle IFS `faceSlotMap` assignments.
 */
export function cutModelAtHeight(
  model: SceneModel,
  cutZ: number
): { bottom: SceneModel; top: SceneModel } | null {
  const posAttr = model.geometry.attributes.position;
  const count = posAttr.count;
  const triCount = Math.floor(count / 3);
  const bottomVerts: number[] = [];
  const topVerts: number[] = [];
  const origRgb = model.triangleColorsRgb;
  const origFaceMap = model.faceSlotMap;

  const bottomRgb: number[] = [];
  const topRgb: number[] = [];
  const bottomFaceMap: Record<number, 0 | 1 | 2 | 3> = {};
  const topFaceMap: Record<number, 0 | 1 | 2 | 3> = {};
  const capSegments: CapSegment[] = [];
  let bottomTriCount = 0;
  let topTriCount = 0;

  const localCutZ = cutZ / Math.max(0.01, model.scale[2]);

  const pushTri = (
    targetVerts: number[],
    targetRgb: number[],
    targetFaceMap: Record<number, 0 | 1 | 2 | 3>,
    triIdxRef: 'bottom' | 'top',
    tri: [Pt3, Pt3, Pt3],
    srcTri: number
  ) => {
    for (const p of tri) {
      targetVerts.push(p[0], p[1], p[2]);
    }
    const dstIdx = triIdxRef === 'bottom' ? bottomTriCount++ : topTriCount++;
    if (origRgb && srcTri * 3 + 2 < origRgb.length) {
      targetRgb.push(origRgb[srcTri * 3], origRgb[srcTri * 3 + 1], origRgb[srcTri * 3 + 2]);
    }
    if (origFaceMap && origFaceMap[srcTri] !== undefined) {
      targetFaceMap[dstIdx] = origFaceMap[srcTri];
    }
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const p0: Pt3 = [posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0)];
    const p1: Pt3 = [posAttr.getX(i0 + 1), posAttr.getY(i0 + 1), posAttr.getZ(i0 + 1)];
    const p2: Pt3 = [posAttr.getX(i0 + 2), posAttr.getY(i0 + 2), posAttr.getZ(i0 + 2)];
    const { below, above, capEdge } = clipTriangleByZPlane(p0, p1, p2, localCutZ);

    for (const tri of below) {
      pushTri(bottomVerts, bottomRgb, bottomFaceMap, 'bottom', tri, t);
    }
    for (const tri of above) {
      pushTri(topVerts, topRgb, topFaceMap, 'top', tri, t);
    }
    if (capEdge) {
      const segRgb: [number, number, number] | undefined =
        origRgb && t * 3 + 2 < origRgb.length
          ? [origRgb[t * 3], origRgb[t * 3 + 1], origRgb[t * 3 + 2]]
          : undefined;
      capSegments.push({
        a: [capEdge[0][0], capEdge[0][1]],
        b: [capEdge[1][0], capEdge[1][1]],
        rgb: segRgb,
        slot: origFaceMap?.[t],
      });
    }
  }

  if (bottomVerts.length < 9 || topVerts.length < 9) {
    return null;
  }

  // Seal both cut faces with oriented watertight caps
  const { topCapTris, bottomCapTris } = capPlanarCutSection(capSegments, localCutZ);
  for (const ct of topCapTris) {
    for (const p of ct.tri) bottomVerts.push(p[0], p[1], p[2]);
    const dstIdx = bottomTriCount++;
    if (origRgb) {
      const rgb = ct.rgb ?? [180, 180, 180];
      bottomRgb.push(rgb[0], rgb[1], rgb[2]);
    }
    if (origFaceMap) {
      bottomFaceMap[dstIdx] = ct.slot ?? 0;
    }
  }
  for (const ct of bottomCapTris) {
    for (const p of ct.tri) topVerts.push(p[0], p[1], p[2]);
    const dstIdx = topTriCount++;
    if (origRgb) {
      const rgb = ct.rgb ?? [180, 180, 180];
      topRgb.push(rgb[0], rgb[1], rgb[2]);
    }
    if (origFaceMap) {
      topFaceMap[dstIdx] = ct.slot ?? 0;
    }
  }

  const rawBottom = new THREE.BufferGeometry();
  rawBottom.setAttribute('position', new THREE.Float32BufferAttribute(bottomVerts, 3));
  const normBottom = normalizeToPrinterZUp(rawBottom);
  rawBottom.dispose();

  const rawTop = new THREE.BufferGeometry();
  rawTop.setAttribute('position', new THREE.Float32BufferAttribute(topVerts, 3));
  const normTop = normalizeToPrinterZUp(rawTop);
  rawTop.dispose();

  const shiftX = Math.max(20, (model.dimensions[0] * model.scale[0]) / 2 + 8);
  const now = Date.now();

  const bottom: SceneModel = {
    ...model,
    id: `${model.id}_bot_${now}`,
    name: `${model.name} (Base)`,
    geometry: normBottom.geometry,
    dimensions: normBottom.dimensions,
    triangleCount: normBottom.triangleCount,
    position: [Math.max(-90, model.position[0] - shiftX * 0.5), model.position[1], 0],
    colorBands: [],
    triangleColorsRgb: origRgb && bottomRgb.length === bottomTriCount * 3 ? new Uint8Array(bottomRgb) : undefined,
    faceSlotMap: Object.keys(bottomFaceMap).length > 0 ? bottomFaceMap : undefined,
    segmentedRegions: undefined,
  };

  const top: SceneModel = {
    ...model,
    id: `${model.id}_top_${now + 1}`,
    name: `${model.name} (Topo)`,
    geometry: normTop.geometry,
    dimensions: normTop.dimensions,
    triangleCount: normTop.triangleCount,
    position: [Math.min(90, model.position[0] + shiftX * 0.5), model.position[1], 0],
    colorBands: [],
    triangleColorsRgb: origRgb && topRgb.length === topTriCount * 3 ? new Uint8Array(topRgb) : undefined,
    faceSlotMap: Object.keys(topFaceMap).length > 0 ? topFaceMap : undefined,
    segmentedRegions: undefined,
  };

  return { bottom, top };
}

/**
 * Auto-arranges all visible models cleanly onto the 220x220 AD5X build plate using shelf packing.
 */
export function autoArrangeModels(models: SceneModel[], gapMm = 8): SceneModel[] {
  const maxW = AD5X_SPECS.bedX - 24;
  let cursorX = -maxW / 2;
  let cursorY = -maxW / 2;
  let rowDepth = 0;

  // Sort tallest/largest footprint first for tighter packing
  const sorted = [...models].sort((a, b) => {
    const areaA = a.dimensions[0] * a.scale[0] * a.dimensions[1] * a.scale[1];
    const areaB = b.dimensions[0] * b.scale[0] * b.dimensions[1] * b.scale[1];
    return areaB - areaA;
  });

  const positioned = new Map<string, [number, number, number]>();
  for (const m of sorted) {
    const w = m.dimensions[0] * m.scale[0];
    const d = m.dimensions[1] * m.scale[1];
    if (cursorX + w > maxW / 2 && rowDepth > 0) {
      cursorX = -maxW / 2;
      cursorY += rowDepth + gapMm;
      rowDepth = 0;
    }
    positioned.set(m.id, [Number((cursorX + w / 2).toFixed(1)), Number((cursorY + d / 2).toFixed(1)), 0]);
    cursorX += w + gapMm;
    rowDepth = Math.max(rowDepth, d);
  }

  // Re-center whole bounding cluster around (0, 0)
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const m of models) {
    const p = positioned.get(m.id) ?? m.position;
    const hw = (m.dimensions[0] * m.scale[0]) / 2;
    const hd = (m.dimensions[1] * m.scale[1]) / 2;
    minX = Math.min(minX, p[0] - hw);
    maxX = Math.max(maxX, p[0] + hw);
    minY = Math.min(minY, p[1] - hd);
    maxY = Math.max(maxY, p[1] + hd);
  }
  const offsetX = (minX + maxX) / 2;
  const offsetY = (minY + maxY) / 2;

  return models.map((m) => {
    const p = positioned.get(m.id) ?? m.position;
    return {
      ...m,
      position: [Number((p[0] - offsetX).toFixed(1)), Number((p[1] - offsetY).toFixed(1)), 0],
    };
  });
}

import * as THREE from 'three';
import { AD5X_SPECS } from '../data/ad5xPresets';
import type { SceneModel } from '../types/slicer';
import { normalizeToPrinterZUp } from './meshLoader';
import {
  type ConnectorOptions,
  type ConnectorShape,
  buildConnectorRing2D,
  buildDownwardSocketTriangles,
  buildOpenBasePegTriangles,
  buildUpwardSocketTriangles,
  createPrintableDowelPinModel,
} from './meshSolidifier';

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

interface CutConnectorPlacement {
  outerIdx: number;
  cx: number;
  cy: number;
  pegRadiusLocal: number;
  holeRadiusLocal: number;
  depthBelowLocal: number;
  depthAboveLocal: number;
  diameterMm: number;
  depthMm: number;
  toleranceMm: number;
  shape: ConnectorShape;
}

interface RawCapLoop {
  pts: Array<[number, number]>;
  area: number;
  rgb?: [number, number, number];
  slot?: 0 | 1 | 2 | 3;
}

function distToPolygonEdges2D(px: number, py: number, poly: Array<[number, number]>): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / len2)) : 0;
    const d = Math.hypot(px - (a[0] + vx * t), py - (a[1] + vy * t));
    if (d < best) best = d;
  }
  return best;
}

function distToOuterAndHoles2D(
  px: number,
  py: number,
  outer: Array<[number, number]>,
  holes: Array<Array<[number, number]>>
): number {
  let best = distToPolygonEdges2D(px, py, outer);
  for (const h of holes) {
    const d = distToPolygonEdges2D(px, py, h);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Casts vertical rays straight down (-Z) and up (+Z) from `(x, y, cutZ)` against the model triangles
 * (fast XY bbox pre-filter) to measure exact solid wall clearance above and below a horizontal cut plane.
 */
export function measureVerticalClearance(
  positions: Float32Array,
  x: number,
  y: number,
  cutZ: number
): { belowMm: number; aboveMm: number } {
  const triCount = Math.floor(positions.length / 9);
  let bestBelow = Infinity;
  let bestAbove = Infinity;
  const eps = 1e-5;

  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const x0 = positions[b];
    const y0 = positions[b + 1];
    const x1 = positions[b + 3];
    const y1 = positions[b + 4];
    const x2 = positions[b + 6];
    const y2 = positions[b + 7];

    const minX = x0 < x1 ? (x0 < x2 ? x0 : x2) : x1 < x2 ? x1 : x2;
    if (x < minX - eps) continue;
    const maxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : x1 > x2 ? x1 : x2;
    if (x > maxX + eps) continue;
    const minY = y0 < y1 ? (y0 < y2 ? y0 : y2) : y1 < y2 ? y1 : y2;
    if (y < minY - eps) continue;
    const maxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : y1 > y2 ? y1 : y2;
    if (y > maxY + eps) continue;

    // 2D barycentric coordinates
    const v0x = x2 - x0;
    const v0y = y2 - y0;
    const v1x = x1 - x0;
    const v1y = y1 - y0;
    const v2x = x - x0;
    const v2y = y - y0;

    const dot00 = v0x * v0x + v0y * v0y;
    const dot01 = v0x * v1x + v0y * v1y;
    const dot02 = v0x * v2x + v0y * v2y;
    const dot11 = v1x * v1x + v1y * v1y;
    const dot12 = v1x * v2x + v1y * v2y;
    const denom = dot00 * dot11 - dot01 * dot01;
    if (Math.abs(denom) < 1e-10) continue;

    const invDenom = 1 / denom;
    const u = (dot11 * dot02 - dot01 * dot12) * invDenom;
    const v = (dot00 * dot12 - dot01 * dot02) * invDenom;
    if (u < -1e-4 || v < -1e-4 || u + v > 1 + 1e-4) continue;

    const z0 = positions[b + 2];
    const z1 = positions[b + 5];
    const z2 = positions[b + 8];
    const zHit = z0 + (z2 - z0) * u + (z1 - z0) * v;
    const dz = zHit - cutZ;
    if (dz < -0.15) {
      const dist = -dz;
      if (dist < bestBelow) bestBelow = dist;
    } else if (dz > 0.15) {
      if (dz < bestAbove) bestAbove = dz;
    }
  }

  return {
    belowMm: Number.isFinite(bestBelow) ? bestBelow : 0,
    aboveMm: Number.isFinite(bestAbove) ? bestAbove : 0,
  };
}

function selectCutConnectorPlacements(
  outers: RawCapLoop[],
  holesByOuter: RawCapLoop[][],
  positions: Float32Array,
  cutZ: number,
  options: ConnectorOptions,
  scale: [number, number, number]
): CutConnectorPlacement[] {
  if (!options.enabled || outers.length === 0) return [];

  const sx = Math.max(0.01, Math.abs(scale[0]));
  const sy = Math.max(0.01, Math.abs(scale[1]));
  const sz = Math.max(0.01, Math.abs(scale[2]));
  const avgXY = (sx + sy) * 0.5;

  const reqDiamMm = Math.max(1.8, options.diameterMm);
  const reqDepthMm = Math.max(1.2, options.depthMm);
  const tolMm = Math.max(0, options.toleranceMm);
  const minWallXYMm = 0.8;
  const minWallZMm = 1.0;
  const minRadiusMm = 0.8;
  const minDepthMm = 1.0;

  const reqPegRLocal = (reqDiamMm * 0.5) / avgXY;
  const tolLocal = tolMm / avgXY;
  const minWallXYLocal = minWallXYMm / avgXY;
  const minRadiusLocal = minRadiusMm / avgXY;
  const reqDepthLocal = reqDepthMm / sz;
  const minWallZLocal = minWallZMm / sz;
  const minDepthLocal = minDepthMm / sz;

  const findEnclosingOuter = (px: number, py: number): number => {
    for (let oi = 0; oi < outers.length; oi++) {
      if (!pointInPolygon2D(px, py, outers[oi].pts)) continue;
      let insideHole = false;
      for (const h of holesByOuter[oi]) {
        if (pointInPolygon2D(px, py, h.pts)) {
          insideHole = true;
          break;
        }
      }
      if (!insideHole) return oi;
    }
    return -1;
  };

  const evaluateCandidate = (cx: number, cy: number, outerIdx: number): CutConnectorPlacement | null => {
    const outer = outers[outerIdx];
    const holes = holesByOuter[outerIdx].map((h) => h.pts);
    const edgeDist = distToOuterAndHoles2D(cx, cy, outer.pts, holes);
    const maxHoleR = edgeDist - minWallXYLocal;
    const effHoleR = Math.min(reqPegRLocal + tolLocal, maxHoleR);
    const effPegR = effHoleR - tolLocal;
    if (effPegR < minRadiusLocal || effHoleR < minRadiusLocal) return null;

    const clearance = measureVerticalClearance(positions, cx, cy, cutZ);
    const effBelow = Math.min(reqDepthLocal, Math.max(0, clearance.belowMm - minWallZLocal));
    const effAbove = Math.min(reqDepthLocal, Math.max(0, clearance.aboveMm - minWallZLocal));
    if (effBelow < minDepthLocal || effAbove < minDepthLocal) return null;

    // Equalize socket/peg depth safely so both pieces stay intact
    const effDepthLocal = Math.min(effBelow, effAbove);

    return {
      outerIdx,
      cx: Math.fround(cx),
      cy: Math.fround(cy),
      pegRadiusLocal: effPegR,
      holeRadiusLocal: effHoleR,
      depthBelowLocal: effDepthLocal,
      depthAboveLocal: effDepthLocal,
      diameterMm: Number((effPegR * 2 * avgXY).toFixed(2)),
      depthMm: Number((effDepthLocal * sz).toFixed(2)),
      toleranceMm: tolMm,
      shape: options.shape,
    };
  };

  const placed: CutConnectorPlacement[] = [];

  // 1) Custom user-placed points on the cut plane
  if (options.customPoints && options.customPoints.length > 0) {
    for (const [px, py] of options.customPoints) {
      const oi = findEnclosingOuter(px, py);
      if (oi < 0) continue;
      const cand = evaluateCandidate(px, py, oi);
      if (!cand) continue;
      const minSep = cand.holeRadiusLocal * 2 + 1.2 / avgXY;
      if (placed.some((p) => p.outerIdx === oi && Math.hypot(p.cx - cand.cx, p.cy - cand.cy) < minSep)) {
        continue;
      }
      placed.push(cand);
    }
    return placed;
  }

  // 2) Automatic placement maximizing wall margin and mutual separation
  const targetCount = Math.max(1, Math.min(8, Math.round(options.countPerCut || 2)));
  const candidates: Array<{ placement: CutConnectorPlacement; margin: number }> = [];

  for (let oi = 0; oi < outers.length; oi++) {
    const pts = outers[oi].pts;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    const w = maxX - minX;
    const h = maxY - minY;
    if (w < minRadiusLocal * 4 || h < minRadiusLocal * 4) continue;

    // Sample interior 9x9 grid plus bbox center
    const gridN = 9;
    const seenPts: Array<[number, number]> = [[(minX + maxX) * 0.5, (minY + maxY) * 0.5]];
    for (let gx = 1; gx < gridN; gx++) {
      for (let gy = 1; gy < gridN; gy++) {
        seenPts.push([minX + (w * gx) / gridN, minY + (h * gy) / gridN]);
      }
    }

    const holes = holesByOuter[oi].map((hl) => hl.pts);
    for (const [cx, cy] of seenPts) {
      if (findEnclosingOuter(cx, cy) !== oi) continue;
      const edgeDist = distToOuterAndHoles2D(cx, cy, pts, holes);
      if (edgeDist < minRadiusLocal + minWallXYLocal + tolLocal) continue;
      const cand = evaluateCandidate(cx, cy, oi);
      if (!cand) continue;
      candidates.push({ placement: cand, margin: edgeDist });
    }
  }

  if (candidates.length === 0) return [];

  // Pick first candidate with best wall margin (and full requested diameter if available)
  candidates.sort((a, b) => {
    const fullA = a.placement.pegRadiusLocal >= reqPegRLocal - 1e-3 ? 1 : 0;
    const fullB = b.placement.pegRadiusLocal >= reqPegRLocal - 1e-3 ? 1 : 0;
    if (fullA !== fullB) return fullB - fullA;
    return b.margin - a.margin;
  });

  if (targetCount === 1) {
    return [candidates[0].placement];
  }

  // Greedy farthest-point sampling weighted by wall clearance
  placed.push(candidates[0].placement);
  while (placed.length < targetCount) {
    let bestScore = -1;
    let bestIdx = -1;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      let minDist = Infinity;
      let tooClose = false;
      for (const p of placed) {
        const d = Math.hypot(p.cx - c.placement.cx, p.cy - c.placement.cy);
        const minSep = p.holeRadiusLocal + c.placement.holeRadiusLocal + 1.4 / avgXY;
        if (p.outerIdx === c.placement.outerIdx && d < minSep) {
          tooClose = true;
          break;
        }
        if (d < minDist) minDist = d;
      }
      if (tooClose) continue;
      const score = minDist * 0.7 + c.margin * 0.8 + (c.placement.pegRadiusLocal >= reqPegRLocal - 1e-3 ? 5 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    placed.push(candidates[bestIdx].placement);
  }

  return placed;
}

function triangulateCapWithHoles(
  outer: RawCapLoop,
  baseHoles: RawCapLoop[],
  connectorRingsCCW: Array<Array<[number, number]>>,
  cutZ: number,
  flipForBottomCap: boolean
): CapTriResult[] {
  const contourVec2 = outer.pts.map(([x, y]) => new THREE.Vector2(Math.fround(x), Math.fround(y)));
  const allPts: Array<[number, number]> = outer.pts.map(([x, y]) => [Math.fround(x), Math.fround(y)]);
  const holeVec2s: THREE.Vector2[][] = [];

  for (const h of baseHoles) {
    const hPts: Array<[number, number]> = h.pts.map(([x, y]) => [Math.fround(x), Math.fround(y)]);
    holeVec2s.push(hPts.map(([x, y]) => new THREE.Vector2(x, y)));
    for (const p of hPts) allPts.push(p);
  }

  // Connector holes must wind CW inside CCW outer contour (reverse of CCW ring)
  for (const ringCCW of connectorRingsCCW) {
    const cwVecs: THREE.Vector2[] = [];
    for (let k = ringCCW.length - 1; k >= 0; k--) {
      const p: [number, number] = [Math.fround(ringCCW[k][0]), Math.fround(ringCCW[k][1])];
      cwVecs.push(new THREE.Vector2(p[0], p[1]));
      allPts.push(p);
    }
    holeVec2s.push(cwVecs);
  }

  let faces: number[][] = [];
  try {
    faces = THREE.ShapeUtils.triangulateShape(contourVec2, holeVec2s);
  } catch {
    return [];
  }

  let tris: Array<[number, number, number]> = [];
  for (const f of faces) {
    let ia = f[0];
    let ib = f[1];
    let ic = f[2];
    const pa = allPts[ia];
    const pb = allPts[ib];
    const pc = allPts[ic];
    if (!pa || !pb || !pc || ia === ib || ib === ic || ic === ia) continue;
    const cross2d = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
    if (Math.abs(cross2d) < 1e-7) continue;
    if (cross2d < 0) {
      const tmp = ib;
      ib = ic;
      ic = tmp;
    }
    tris.push([ia, ib, ic]);
  }

  // Earcut may simplify collinear points on outer/hole loops (e.g., BoxGeometry midpoints or aligned square holes),
  // leaving T-junctions against side walls or adjacent hole rims. Fast-path in O(F) when all boundary edges match.
  if (holeVec2s.length > 0 && tris.length > 0) {
    const dirEdgeSet = new Set<string>();
    for (const [ia, ib, ic] of tris) {
      dirEdgeSet.add(`${ia}_${ib}`);
      dirEdgeSet.add(`${ib}_${ic}`);
      dirEdgeSet.add(`${ic}_${ia}`);
    }

    const reqVertices = new Set<number>();
    const addLoopReqs = (start: number, len: number) => {
      for (let i = 0; i < len; i++) {
        const a = start + i;
        const b = start + ((i + 1) % len);
        if (!dirEdgeSet.has(`${a}_${b}`)) {
          reqVertices.add(a);
          reqVertices.add(b);
        }
      }
    };
    let cursor = 0;
    addLoopReqs(cursor, outer.pts.length);
    cursor += outer.pts.length;
    for (const h of baseHoles) {
      addLoopReqs(cursor, h.pts.length);
      cursor += h.pts.length;
    }
    for (const ringCCW of connectorRingsCCW) {
      addLoopReqs(cursor, ringCCW.length);
      cursor += ringCCW.length;
    }

    if (reqVertices.size > 0) {
      const eps = 1e-4;
      for (const m of reqVertices) {
        const pm = allPts[m];
        if (!pm) continue;
        const nextTris: Array<[number, number, number]> = [];
        for (const tri of tris) {
          let splitEdge = -1;
          for (let e = 0; e < 3; e++) {
            const u = tri[e];
            const w = tri[(e + 1) % 3];
            if (u === m || w === m) continue;
            const pu = allPts[u];
            const pw = allPts[w];
            const minX = Math.min(pu[0], pw[0]) - eps;
            const maxX = Math.max(pu[0], pw[0]) + eps;
            const minY = Math.min(pu[1], pw[1]) - eps;
            const maxY = Math.max(pu[1], pw[1]) + eps;
            if (pm[0] < minX || pm[0] > maxX || pm[1] < minY || pm[1] > maxY) continue;
            const vx = pw[0] - pu[0];
            const vy = pw[1] - pu[1];
            const len2 = vx * vx + vy * vy;
            if (len2 < 1e-10) continue;
            const t = ((pm[0] - pu[0]) * vx + (pm[1] - pu[1]) * vy) / len2;
            if (t <= 1e-4 || t >= 1 - 1e-4) continue;
            const dist = Math.hypot(pm[0] - (pu[0] + vx * t), pm[1] - (pu[1] + vy * t));
            if (dist < eps) {
              splitEdge = e;
              break;
            }
          }
          if (splitEdge >= 0) {
            const u = tri[splitEdge];
            const w = tri[(splitEdge + 1) % 3];
            const opp = tri[(splitEdge + 2) % 3];
            nextTris.push([u, m, opp], [m, w, opp]);
          } else {
            nextTris.push(tri);
          }
        }
        tris = nextTris;
      }
    }
  }

  const out: CapTriResult[] = [];
  const zF = Math.fround(cutZ);
  for (const [ia, ib, ic] of tris) {
    const pA = allPts[ia];
    const pB = allPts[ib];
    const pC = allPts[ic];
    out.push({
      tri: flipForBottomCap
        ? [
            [pA[0], pA[1], zF],
            [pC[0], pC[1], zF],
            [pB[0], pB[1], zF],
          ]
        : [
            [pA[0], pA[1], zF],
            [pB[0], pB[1], zF],
            [pC[0], pC[1], zF],
          ],
      rgb: outer.rgb,
      slot: outer.slot,
    });
  }
  return out;
}

function capPlanarCutSection(
  segments: CapSegment[],
  cutZ: number,
  connectorContext?: {
    positions: Float32Array;
    options: ConnectorOptions;
    scale: [number, number, number];
  }
): {
  topCapTris: CapTriResult[];
  bottomCapTris: CapTriResult[];
  placements: CutConnectorPlacement[];
} {
  const validSegs = segments.filter((s) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) >= 1e-5);
  if (validSegs.length < 3) return { topCapTris: [], bottomCapTris: [], placements: [] };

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

  const loops: RawCapLoop[] = [];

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
  const holesByOuter: RawCapLoop[][] = outers.map(() => []);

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

  const placements =
    connectorContext?.options.enabled
      ? selectCutConnectorPlacements(
          outers,
          holesByOuter,
          connectorContext.positions,
          cutZ,
          connectorContext.options,
          connectorContext.scale
        )
      : [];

  const placementsByOuter: CutConnectorPlacement[][] = outers.map(() => []);
  for (const pl of placements) {
    placementsByOuter[pl.outerIdx].push(pl);
  }

  const topCapTris: CapTriResult[] = [];
  const bottomCapTris: CapTriResult[] = [];
  const connKind = connectorContext?.options.kind ?? 'dowel';

  for (let oi = 0; oi < outers.length; oi++) {
    const outer = outers[oi];
    const outerHoles = holesByOuter[oi];
    const outerPlacements = placementsByOuter[oi];

    if (outerPlacements.length === 0) {
      // Exact default path (single triangulation mirrored for bottom & top caps)
      const baseTop = triangulateCapWithHoles(outer, outerHoles, [], cutZ, false);
      const baseBot = triangulateCapWithHoles(outer, outerHoles, [], cutZ, true);
      topCapTris.push(...baseTop);
      bottomCapTris.push(...baseBot);
      continue;
    }

    if (connKind === 'plug') {
      // Separate radii: Base has smaller peg radius (`rPeg`), Top has larger socket radius (`rHole = rPeg + tol`)
      const pegRings = outerPlacements.map((p) => buildConnectorRing2D(p.cx, p.cy, p.pegRadiusLocal, p.shape));
      const holeRings = outerPlacements.map((p) => buildConnectorRing2D(p.cx, p.cy, p.holeRadiusLocal, p.shape));

      const baseCap = triangulateCapWithHoles(outer, outerHoles, pegRings, cutZ, false);
      const topCap = triangulateCapWithHoles(outer, outerHoles, holeRings, cutZ, true);

      if (baseCap.length === 0 || topCap.length === 0) {
        // Safe fallback: cap solid if polygon hole triangulation fails
        topCapTris.push(...triangulateCapWithHoles(outer, outerHoles, [], cutZ, false));
        bottomCapTris.push(...triangulateCapWithHoles(outer, outerHoles, [], cutZ, true));
        continue;
      }

      topCapTris.push(...baseCap);
      bottomCapTris.push(...topCap);

      for (const p of outerPlacements) {
        const pegH = Math.max(
          0.8,
          p.depthAboveLocal - Math.max(0.15, p.toleranceMm) / Math.max(0.01, Math.abs(connectorContext?.scale[2] ?? 1))
        );
        const pegTris = buildOpenBasePegTriangles(p.cx, p.cy, cutZ, pegH, p.pegRadiusLocal, p.shape);
        for (const tri of pegTris) {
          topCapTris.push({ tri, rgb: outer.rgb, slot: outer.slot });
        }
        const sockTris = buildUpwardSocketTriangles(p.cx, p.cy, cutZ, p.depthAboveLocal, p.holeRadiusLocal, p.shape);
        for (const tri of sockTris) {
          bottomCapTris.push({ tri, rgb: outer.rgb, slot: outer.slot });
        }
      }
    } else {
      // Dowel mode: both Base and Top get watertight socket holes (`rHole = rPeg + tol`)
      const holeRings = outerPlacements.map((p) => buildConnectorRing2D(p.cx, p.cy, p.holeRadiusLocal, p.shape));
      const baseCap = triangulateCapWithHoles(outer, outerHoles, holeRings, cutZ, false);
      const topCap = triangulateCapWithHoles(outer, outerHoles, holeRings, cutZ, true);

      if (baseCap.length === 0 || topCap.length === 0) {
        topCapTris.push(...triangulateCapWithHoles(outer, outerHoles, [], cutZ, false));
        bottomCapTris.push(...triangulateCapWithHoles(outer, outerHoles, [], cutZ, true));
        continue;
      }

      topCapTris.push(...baseCap);
      bottomCapTris.push(...topCap);

      for (const p of outerPlacements) {
        const downTris = buildDownwardSocketTriangles(p.cx, p.cy, cutZ, p.depthBelowLocal, p.holeRadiusLocal, p.shape);
        for (const tri of downTris) {
          topCapTris.push({ tri, rgb: outer.rgb, slot: outer.slot });
        }
        const upTris = buildUpwardSocketTriangles(p.cx, p.cy, cutZ, p.depthAboveLocal, p.holeRadiusLocal, p.shape);
        for (const tri of upTris) {
          bottomCapTris.push({ tri, rgb: outer.rgb, slot: outer.slot });
        }
      }
    }
  }

  return { topCapTris, bottomCapTris, placements };
}

/**
 * Splits a model horizontally at `cutZ` (in model height mm) into two clean planar printable geometries
 * (Bottom & Top), clipping straddling triangles at the cut plane, capping the cut cross-section watertight,
 * optionally carving watertight dowel sockets or plug pegs (with safe thin-wall clamping),
 * and preserving vertex RGB colors and per-triangle IFS `faceSlotMap` assignments.
 */
export function cutModelAtHeight(
  model: SceneModel,
  cutZ: number,
  connectorOptions?: ConnectorOptions
): { bottom: SceneModel; top: SceneModel; connectors: SceneModel[]; connectorCount: number } | null {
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

  const localCutZ = Math.fround(cutZ / Math.max(0.01, model.scale[2]));

  const pushTri = (
    targetVerts: number[],
    targetRgb: number[],
    targetFaceMap: Record<number, 0 | 1 | 2 | 3>,
    triIdxRef: 'bottom' | 'top',
    tri: [Pt3, Pt3, Pt3],
    srcTri: number
  ) => {
    for (const p of tri) {
      targetVerts.push(Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2]));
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

  // Seal both cut faces with oriented watertight caps (+ optional connectors)
  const connectorContext =
    connectorOptions?.enabled
      ? {
          positions: posAttr.array as Float32Array,
          options: connectorOptions,
          scale: model.scale,
        }
      : undefined;

  const { topCapTris, bottomCapTris, placements } = capPlanarCutSection(
    capSegments,
    localCutZ,
    connectorContext
  );
  for (const ct of topCapTris) {
    for (const p of ct.tri) bottomVerts.push(Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2]));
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
    for (const p of ct.tri) topVerts.push(Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2]));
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

  // Emit standalone horizontal printable dowel pins when kind === 'dowel'
  const connectors: SceneModel[] = [];
  if (connectorOptions?.enabled && connectorOptions.kind === 'dowel' && placements.length > 0) {
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      connectors.push(
        createPrintableDowelPinModel({
          shape: p.shape,
          diameterMm: p.diameterMm,
          depthMm: p.depthMm,
          toleranceMm: p.toleranceMm,
          name: `${model.name} — Cavilha ${i + 1} (${p.shape === 'hex' ? 'Hex' : p.shape === 'square' ? 'Quad' : 'Cil'})`,
          plateGroup: model.plateGroup ?? 1,
          slotIndex: model.slotIndex,
        })
      );
    }
  }

  return { bottom, top, connectors, connectorCount: placements.length };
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

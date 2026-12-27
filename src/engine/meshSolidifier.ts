import * as THREE from 'three';
import type { SceneModel } from '../types/slicer';
import { computeSignedVolume, ensureOutwardWinding, normalizeToPrinterZUp } from './meshLoader';

export type ConnectorKind = 'dowel' | 'plug';
export type ConnectorShape = 'hex' | 'cylinder' | 'square';

export interface ConnectorOptions {
  enabled: boolean;
  kind: ConnectorKind;
  shape: ConnectorShape;
  diameterMm: number;
  depthMm: number;
  toleranceMm: number;
  countPerCut: number;
  customPoints?: Array<[number, number]>;
}

export const DEFAULT_CONNECTOR_OPTIONS: ConnectorOptions = {
  enabled: false,
  kind: 'dowel',
  shape: 'hex',
  diameterMm: 4.5,
  depthMm: 4.0,
  toleranceMm: 0.2,
  countPerCut: 2,
};

export type SolidifyMode = 'auto' | 'cap_loops' | 'thicken';

export interface SolidifyOptions {
  enabled: boolean;
  mode: SolidifyMode;
  wallThicknessMm: number;
  minComponentAreaRatio: number;
  minComponentAreaMm2: number;
  groundDisconnectedComponents: boolean;
  componentGapMm: number;
  connectors?: ConnectorOptions;
}

export const DEFAULT_SOLIDIFY_OPTIONS: SolidifyOptions = {
  enabled: true,
  mode: 'auto',
  wallThicknessMm: 2.4,
  minComponentAreaRatio: 0.015,
  minComponentAreaMm2: 4.0,
  groundDisconnectedComponents: false,
  componentGapMm: 4.0,
};

export interface OpenEdgeInspection {
  triangleCount: number;
  weldedVertexCount: number;
  totalEdges: number;
  openEdgeCount: number;
  nonManifoldEdgeCount: number;
  isWatertight: boolean;
  signedVolumeMm3: number;
}

export interface SolidifyJointInfo {
  key: string;
  diameterMm: number;
  depthMm: number;
  shape: ConnectorShape;
  toleranceMm: number;
  center: [number, number, number];
  normal: [number, number, number];
}

export interface SolidifyMeshResult {
  positions: Float32Array;
  triangleColorsRgb?: Uint8Array;
  faceSlotMap?: Record<number, 0 | 1 | 2 | 3>;
  triangleCount: number;
  wasOpenShell: boolean;
  strategyUsed: 'already_solid' | 'cap_loops' | 'thicken' | 'hybrid';
  openEdgesBefore: number;
  openEdgesAfter: number;
  discardedComponents: number;
  keptComponents: number;
  socketJoints: SolidifyJointInfo[];
}

export type Pt3 = [number, number, number];
export type Tri3 = [Pt3, Pt3, Pt3];

export interface OpenDirectedEdge {
  a: number;
  b: number;
  tri: number;
}

export interface WeldedMeshData {
  triVerts: Int32Array;
  vertPositions: Float32Array;
  uniqueCount: number;
}

export interface EdgeCountData {
  totalEdges: number;
  openEdgeCount: number;
  nonManifoldEdgeCount: number;
  openDirectedEdges: OpenDirectedEdge[];
}

function nextPow2(n: number): number {
  let p = 16;
  while (p < n) p <<= 1;
  return p;
}

function hash3Int(x: number, y: number, z: number): number {
  let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function f32(v: number): number {
  return Math.fround(v);
}

/**
 * Welds coincident vertices using an O(N) open-addressing integer hash table
 * (no string allocation per vertex). Returned vertex positions are stored in Float32Array
 * so coordinates stay bit-identical when written back to BufferGeometry.
 */
export function weldVerticesFast(positions: Float32Array, quantScale = 1000): WeldedMeshData {
  const vertCount = Math.floor(positions.length / 3);
  const triVerts = new Int32Array(vertCount);
  if (vertCount === 0) {
    return { triVerts, vertPositions: new Float32Array(0), uniqueCount: 0 };
  }

  const cap = nextPow2(Math.max(32, Math.ceil(vertCount * 0.75) * 2));
  const mask = cap - 1;
  const tableIdx = new Int32Array(cap);
  tableIdx.fill(-1);

  const qxArr = new Int32Array(vertCount);
  const qyArr = new Int32Array(vertCount);
  const qzArr = new Int32Array(vertCount);
  const outPos = new Float32Array(vertCount * 3);
  let uniqueCount = 0;

  for (let i = 0; i < vertCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const qx = Math.round(x * quantScale) | 0;
    const qy = Math.round(y * quantScale) | 0;
    const qz = Math.round(z * quantScale) | 0;

    let slot = hash3Int(qx, qy, qz) & mask;
    let found = -1;
    while (true) {
      const existing = tableIdx[slot];
      if (existing === -1) break;
      if (qxArr[existing] === qx && qyArr[existing] === qy && qzArr[existing] === qz) {
        found = existing;
        break;
      }
      slot = (slot + 1) & mask;
    }

    if (found === -1) {
      found = uniqueCount++;
      tableIdx[slot] = found;
      qxArr[found] = qx;
      qyArr[found] = qy;
      qzArr[found] = qz;
      outPos[found * 3] = x;
      outPos[found * 3 + 1] = y;
      outPos[found * 3 + 2] = z;
    }
    triVerts[i] = found;
  }

  return {
    triVerts,
    vertPositions: outPos.subarray(0, uniqueCount * 3),
    uniqueCount,
  };
}

/**
 * Counts undirected edges using an open-addressing Float64 key hash table.
 * Records the first directed occurrence (a -> b, tri) so open boundary edges
 * can be chained directly without rebuilding another hash table.
 */
export function countUndirectedEdgesFast(triVerts: Int32Array, uniqueVertCount: number): EdgeCountData {
  const triCount = Math.floor(triVerts.length / 3);
  if (triCount === 0 || uniqueVertCount === 0) {
    return { totalEdges: 0, openEdgeCount: 0, nonManifoldEdgeCount: 0, openDirectedEdges: [] };
  }

  const maxSlots = nextPow2(Math.max(64, triCount * 4));
  const mask = maxSlots - 1;
  const stride = Math.max(1, uniqueVertCount + 1);

  const keys = new Float64Array(maxSlots);
  keys.fill(-1);
  const counts = new Int32Array(maxSlots);
  const firstA = new Int32Array(maxSlots);
  const firstB = new Int32Array(maxSlots);
  const firstTri = new Int32Array(maxSlots);

  let totalEdges = 0;

  const insertEdge = (a: number, b: number, tri: number) => {
    if (a === b) return;
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = lo * stride + hi;

    let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) >>> 0;
    h ^= h >>> 15;
    let slot = h & mask;

    while (true) {
      const k = keys[slot];
      if (k === -1) {
        keys[slot] = key;
        counts[slot] = 1;
        firstA[slot] = a;
        firstB[slot] = b;
        firstTri[slot] = tri;
        totalEdges++;
        return;
      }
      if (k === key) {
        counts[slot]++;
        return;
      }
      slot = (slot + 1) & mask;
    }
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const v0 = triVerts[i0];
    const v1 = triVerts[i0 + 1];
    const v2 = triVerts[i0 + 2];
    if (v0 === v1 || v1 === v2 || v2 === v0) continue;
    insertEdge(v0, v1, t);
    insertEdge(v1, v2, t);
    insertEdge(v2, v0, t);
  }

  let openEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  const openDirectedEdges: OpenDirectedEdge[] = [];

  for (let s = 0; s < maxSlots; s++) {
    const c = counts[s];
    if (c === 0) continue;
    if (c === 1) {
      openEdgeCount++;
      openDirectedEdges.push({ a: firstA[s], b: firstB[s], tri: firstTri[s] });
    } else if (c > 2) {
      nonManifoldEdgeCount++;
    }
  }

  return { totalEdges, openEdgeCount, nonManifoldEdgeCount, openDirectedEdges };
}

/**
 * Inspects a non-indexed triangle buffer for open boundary edges, non-manifold edges,
 * watertightness, and signed volume.
 */
export function inspectMeshOpenEdges(positions: Float32Array, quantScale = 1000): OpenEdgeInspection {
  const triangleCount = Math.floor(positions.length / 9);
  if (triangleCount === 0) {
    return {
      triangleCount: 0,
      weldedVertexCount: 0,
      totalEdges: 0,
      openEdgeCount: 0,
      nonManifoldEdgeCount: 0,
      isWatertight: false,
      signedVolumeMm3: 0,
    };
  }
  const welded = weldVerticesFast(positions, quantScale);
  const edges = countUndirectedEdgesFast(welded.triVerts, welded.uniqueCount);
  const signedVolumeMm3 = computeSignedVolume(positions);
  return {
    triangleCount,
    weldedVertexCount: welded.uniqueCount,
    totalEdges: edges.totalEdges,
    openEdgeCount: edges.openEdgeCount,
    nonManifoldEdgeCount: edges.nonManifoldEdgeCount,
    isWatertight: edges.openEdgeCount === 0 && triangleCount >= 4,
    signedVolumeMm3,
  };
}

/**
 * Builds a CCW 2D connector cross-section ring in Float32 precision so hole vertices
 * in planar caps weld bit-identically with peg/socket walls.
 * - `hex`: flat bottom/top when printed horizontally (offset +30 deg)
 * - `square`: flat bottom/top when printed horizontally (offset +45 deg)
 * - `cylinder`: regular polygon (`segmentsOverride ?? 16`)
 */
export function buildConnectorRing2D(
  cx: number,
  cy: number,
  radiusMm: number,
  shape: ConnectorShape,
  segmentsOverride?: number
): Array<[number, number]> {
  const r = Math.max(0.25, radiusMm);
  const segs =
    shape === 'hex'
      ? 6
      : shape === 'square'
        ? 4
        : Math.max(8, Math.round(segmentsOverride ?? 16));
  const offset = shape === 'hex' ? Math.PI / 6 : shape === 'square' ? Math.PI / 4 : 0;

  const ring: Array<[number, number]> = [];
  for (let i = 0; i < segs; i++) {
    const a = offset + (i / segs) * Math.PI * 2;
    ring.push([f32(cx + Math.cos(a) * r), f32(cy + Math.sin(a) * r)]);
  }
  return ring;
}

/**
 * Builds an upward-protruding peg whose OPEN base lies on a +Z cap at `zBase`.
 * Base directed edges are `ring[i] -> ring[j]` (CCW), matching a CW hole cut in a +Z cap.
 * Top tip is gently chamfered for easy assembly on AD5X prints.
 */
export function buildOpenBasePegTriangles(
  cx: number,
  cy: number,
  zBase: number,
  heightMm: number,
  radiusMm: number,
  shape: ConnectorShape
): Tri3[] {
  const ring = buildConnectorRing2D(cx, cy, radiusMm, shape);
  const n = ring.length;
  const h = Math.max(0.5, heightMm);
  const chamfer = Math.min(0.6, h * 0.2, radiusMm * 0.25);
  const z0 = f32(zBase);
  const zMid = f32(zBase + Math.max(0.2, h - chamfer));
  const zTop = f32(zBase + h);
  const topRing = buildConnectorRing2D(cx, cy, Math.max(0.2, radiusMm - chamfer), shape);
  const cTop: Pt3 = [f32(cx), f32(cy), zTop];

  const tris: Tri3[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const b0: Pt3 = [ring[i][0], ring[i][1], z0];
    const b1: Pt3 = [ring[j][0], ring[j][1], z0];
    const m0: Pt3 = [ring[i][0], ring[i][1], zMid];
    const m1: Pt3 = [ring[j][0], ring[j][1], zMid];
    const t0: Pt3 = [topRing[i][0], topRing[i][1], zTop];
    const t1: Pt3 = [topRing[j][0], topRing[j][1], zTop];

    // Shaft walls (outward normals; base edge b0 -> b1 matches CW hole)
    tris.push([b0, b1, m1], [b0, m1, m0]);
    // Chamfer taper
    tris.push([m0, m1, t1], [m0, t1, t0]);
    // Top cap (+Z normal)
    tris.push([cTop, t0, t1]);
  }
  return tris;
}

/**
 * Builds a cavity extending DOWNWARD (-Z) from an OPEN mouth on a +Z cap at `zBase`.
 * Rim directed edges are `ring[i] -> ring[j]` (CCW), matching a CW hole cut in a +Z cap.
 * Side wall normals point inward toward the cavity axis; bottom floor normal points +Z.
 */
export function buildDownwardSocketTriangles(
  cx: number,
  cy: number,
  zBase: number,
  depthMm: number,
  radiusMm: number,
  shape: ConnectorShape
): Tri3[] {
  const ring = buildConnectorRing2D(cx, cy, radiusMm, shape);
  const n = ring.length;
  const d = Math.max(0.5, depthMm);
  const zTop = f32(zBase);
  const zBot = f32(zBase - d);
  const cBot: Pt3 = [f32(cx), f32(cy), zBot];

  const tris: Tri3[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const u0: Pt3 = [ring[i][0], ring[i][1], zTop];
    const u1: Pt3 = [ring[j][0], ring[j][1], zTop];
    const d0: Pt3 = [ring[i][0], ring[i][1], zBot];
    const d1: Pt3 = [ring[j][0], ring[j][1], zBot];

    // Inward cavity walls (rim edge u0 -> u1 matches CW hole)
    tris.push([u0, u1, d1], [u0, d1, d0]);
    // Floor (+Z normal into cavity)
    tris.push([cBot, d0, d1]);
  }
  return tris;
}

/**
 * Builds a cavity extending UPWARD (+Z) from an OPEN mouth on a -Z cap at `zBase`.
 * Rim directed edges are `ring[j] -> ring[i]` (CW), matching a CCW hole cut in a -Z cap.
 * Side wall normals point inward toward the cavity axis; ceiling normal points -Z.
 */
export function buildUpwardSocketTriangles(
  cx: number,
  cy: number,
  zBase: number,
  depthMm: number,
  radiusMm: number,
  shape: ConnectorShape
): Tri3[] {
  const ring = buildConnectorRing2D(cx, cy, radiusMm, shape);
  const n = ring.length;
  const d = Math.max(0.5, depthMm);
  const zBot = f32(zBase);
  const zTop = f32(zBase + d);
  const cTop: Pt3 = [f32(cx), f32(cy), zTop];

  const tris: Tri3[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const d0: Pt3 = [ring[i][0], ring[i][1], zBot];
    const d1: Pt3 = [ring[j][0], ring[j][1], zBot];
    const u0: Pt3 = [ring[i][0], ring[i][1], zTop];
    const u1: Pt3 = [ring[j][0], ring[j][1], zTop];

    // Inward cavity walls (rim edge d1 -> d0 matches CCW hole)
    tris.push([d1, d0, u0], [d1, u0, u1]);
    // Ceiling (-Z normal into cavity)
    tris.push([cTop, u1, u0]);
  }
  return tris;
}

/**
 * Builds a completely closed watertight prism from `zMin` to `zMax` with chamfered ends.
 */
export function buildConnectorPegTriangles(
  cx: number,
  cy: number,
  zMin: number,
  zMax: number,
  radiusMm: number,
  shape: ConnectorShape
): Tri3[] {
  const lo = Math.min(zMin, zMax);
  const hi = Math.max(zMin, zMax);
  const h = Math.max(0.6, hi - lo);
  const r = Math.max(0.25, radiusMm);
  const chamfer = Math.min(0.6, h * 0.18, r * 0.25);
  const rTip = Math.max(0.2, r - chamfer);

  const z0 = f32(lo);
  const z1 = f32(lo + chamfer);
  const z2 = f32(hi - chamfer);
  const z3 = f32(hi);

  const ring0 = buildConnectorRing2D(cx, cy, rTip, shape);
  const ring1 = buildConnectorRing2D(cx, cy, r, shape);
  const ring2 = buildConnectorRing2D(cx, cy, r, shape);
  const ring3 = buildConnectorRing2D(cx, cy, rTip, shape);
  const n = ring1.length;

  const cBot: Pt3 = [f32(cx), f32(cy), z0];
  const cTop: Pt3 = [f32(cx), f32(cy), z3];
  const tris: Tri3[] = [];

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const p00: Pt3 = [ring0[i][0], ring0[i][1], z0];
    const p01: Pt3 = [ring0[j][0], ring0[j][1], z0];
    const p10: Pt3 = [ring1[i][0], ring1[i][1], z1];
    const p11: Pt3 = [ring1[j][0], ring1[j][1], z1];
    const p20: Pt3 = [ring2[i][0], ring2[i][1], z2];
    const p21: Pt3 = [ring2[j][0], ring2[j][1], z2];
    const p30: Pt3 = [ring3[i][0], ring3[i][1], z3];
    const p31: Pt3 = [ring3[j][0], ring3[j][1], z3];

    // Bottom cap (-Z)
    tris.push([cBot, p01, p00]);
    // Bottom chamfer
    tris.push([p00, p01, p11], [p00, p11, p10]);
    // Straight body
    tris.push([p10, p11, p21], [p10, p21, p20]);
    // Top chamfer
    tris.push([p20, p21, p31], [p20, p31, p30]);
    // Top cap (+Z)
    tris.push([cTop, p30, p31]);
  }
  return tris;
}

let dowelSeq = 0;

/**
 * Generates a standalone printable horizontal dowel pin resting flat on Z = 0
 * (axis along X, cross-section in YZ so hex/square shapes sit on a flat face for max layer strength).
 */
export function createPrintableDowelPinModel(options?: {
  shape?: ConnectorShape;
  diameterMm?: number;
  depthMm?: number;
  toleranceMm?: number;
  lengthMm?: number;
  name?: string;
  plateGroup?: number;
  slotIndex?: 0 | 1 | 2 | 3;
}): SceneModel {
  const shape: ConnectorShape = options?.shape ?? 'hex';
  const diameterMm = Math.max(1.8, options?.diameterMm ?? 4.5);
  const depthMm = Math.max(1.5, options?.depthMm ?? 4.0);
  const toleranceMm = Math.max(0, options?.toleranceMm ?? 0.2);
  const lengthMm = Math.max(2.0, options?.lengthMm ?? 2 * depthMm - toleranceMm);
  const radiusMm = diameterMm * 0.5;

  const verticalTris = buildConnectorPegTriangles(0, 0, 0, lengthMm, radiusMm, shape);
  // Rotate +Z axis onto +X axis: (x, y, z) -> (z, x, y) preserves handedness!
  // Check: det([[0,0,1],[1,0,0],[0,1,0]]) = +1 (right-handed rotation!)
  const positions = new Float32Array(verticalTris.length * 9);
  let off = 0;
  for (let t = 0; t < verticalTris.length; t++) {
    const tri = verticalTris[t];
    for (let k = 0; k < 3; k++) {
      const p = tri[k];
      positions[off++] = f32(p[2]);
      positions[off++] = f32(p[0]);
      positions[off++] = f32(p[1]);
    }
  }

  ensureOutwardWinding(positions);
  const rawGeo = new THREE.BufferGeometry();
  rawGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const norm = normalizeToPrinterZUp(rawGeo);
  rawGeo.dispose();

  const shapeLabel = shape === 'hex' ? 'Hex' : shape === 'square' ? 'Quad' : 'Cil';
  dowelSeq++;

  return {
    id: `dowel_${shape}_${Date.now()}_${dowelSeq}`,
    name: options?.name ?? `Cavilha ${shapeLabel} Ø${diameterMm.toFixed(1)}×${lengthMm.toFixed(1)}mm`,
    geometry: norm.geometry,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    slotIndex: options?.slotIndex ?? 0,
    colorBands: [],
    plateGroup: options?.plateGroup ?? 1,
    visible: true,
    dimensions: norm.dimensions,
    triangleCount: norm.triangleCount,
  };
}

function buildOrthonormalBasis(nIn: [number, number, number]): {
  u: [number, number, number];
  v: [number, number, number];
  n: [number, number, number];
} {
  const nLen = Math.hypot(nIn[0], nIn[1], nIn[2]);
  const n: [number, number, number] =
    nLen > 1e-8 ? [nIn[0] / nLen, nIn[1] / nLen, nIn[2] / nLen] : [0, 0, 1];
  const ref: [number, number, number] = Math.abs(n[2]) < 0.85 ? [0, 0, 1] : [1, 0, 0];
  // u = normalize(ref x n)
  let ux = ref[1] * n[2] - ref[2] * n[1];
  let uy = ref[2] * n[0] - ref[0] * n[2];
  let uz = ref[0] * n[1] - ref[1] * n[0];
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  // v = n x u (so u x v = +n, right-handed!)
  const vx = n[1] * uz - n[2] * uy;
  const vy = n[2] * ux - n[0] * uz;
  const vz = n[0] * uy - n[1] * ux;
  return { u: [ux, uy, uz], v: [vx, vy, vz], n };
}

/**
 * Attaches a closed watertight connector peg onto a model surface at `(localPoint, localNormal)`,
 * compensating for `model.scale` so the peg keeps accurate real-world mm dimensions.
 * Keeps `triangleColorsRgb` and `faceSlotMap` strictly aligned with `triangleCount`.
 */
export function addSurfacePegToModel(
  model: SceneModel,
  localPoint: [number, number, number],
  localNormal: [number, number, number],
  options?: {
    shape?: ConnectorShape;
    diameterMm?: number;
    heightMm?: number;
    embedMm?: number;
    faceIndex?: number;
  }
): SceneModel {
  const shape: ConnectorShape = options?.shape ?? 'hex';
  const diameterMm = Math.max(1.8, options?.diameterMm ?? 4.5);
  const heightMm = Math.max(1.0, options?.heightMm ?? 4.0);
  const embedMm = Math.max(0.2, options?.embedMm ?? Math.min(1.0, heightMm * 0.25));
  const radiusMm = diameterMm * 0.5;

  const sx = Math.max(0.01, Math.abs(model.scale[0]));
  const sy = Math.max(0.01, Math.abs(model.scale[1]));
  const sz = Math.max(0.01, Math.abs(model.scale[2]));

  // Build orthonormal frame in scaled mm space so peg stays round/hex/square even under non-uniform scale
  const worldLikeNormal: [number, number, number] = [
    localNormal[0] / sx,
    localNormal[1] / sy,
    localNormal[2] / sz,
  ];
  const { u, v, n } = buildOrthonormalBasis(worldLikeNormal);
  const pegTrisLocalFrame = buildConnectorPegTriangles(0, 0, -embedMm, heightMm, radiusMm, shape);

  const posAttr = model.geometry.attributes.position;
  const origTriCount = Math.floor(posAttr.count / 3);
  const origArr = posAttr.array as Float32Array;
  const newTriCount = origTriCount + pegTrisLocalFrame.length;
  const nextPositions = new Float32Array(newTriCount * 9);
  nextPositions.set(origArr.subarray(0, origTriCount * 9), 0);

  const pCenterScaled: [number, number, number] = [
    localPoint[0] * sx,
    localPoint[1] * sy,
    localPoint[2] * sz,
  ];

  let off = origTriCount * 9;
  for (let t = 0; t < pegTrisLocalFrame.length; t++) {
    const tri = pegTrisLocalFrame[t];
    for (let k = 0; k < 3; k++) {
      const lx = tri[k][0];
      const ly = tri[k][1];
      const lz = tri[k][2];
      const wx = pCenterScaled[0] + u[0] * lx + v[0] * ly + n[0] * lz;
      const wy = pCenterScaled[1] + u[1] * lx + v[1] * ly + n[1] * lz;
      const wz = pCenterScaled[2] + u[2] * lx + v[2] * ly + n[2] * lz;
      nextPositions[off++] = f32(wx / sx);
      nextPositions[off++] = f32(wy / sy);
      nextPositions[off++] = f32(wz / sz);
    }
  }

  // Keep RGB aligned
  let nextRgb: Uint8Array | undefined;
  if (model.triangleColorsRgb && model.triangleColorsRgb.length >= origTriCount * 3) {
    nextRgb = new Uint8Array(newTriCount * 3);
    nextRgb.set(model.triangleColorsRgb.subarray(0, origTriCount * 3), 0);
    let r = 180;
    let g = 180;
    let b = 180;
    if (options?.faceIndex != null && options.faceIndex >= 0 && options.faceIndex < origTriCount) {
      r = model.triangleColorsRgb[options.faceIndex * 3];
      g = model.triangleColorsRgb[options.faceIndex * 3 + 1];
      b = model.triangleColorsRgb[options.faceIndex * 3 + 2];
    } else if (origTriCount > 0) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      const step = Math.max(1, Math.floor(origTriCount / 512));
      let cnt = 0;
      for (let t = 0; t < origTriCount; t += step) {
        sr += model.triangleColorsRgb[t * 3];
        sg += model.triangleColorsRgb[t * 3 + 1];
        sb += model.triangleColorsRgb[t * 3 + 2];
        cnt++;
      }
      if (cnt > 0) {
        r = Math.round(sr / cnt);
        g = Math.round(sg / cnt);
        b = Math.round(sb / cnt);
      }
    }
    for (let t = origTriCount; t < newTriCount; t++) {
      nextRgb[t * 3] = r;
      nextRgb[t * 3 + 1] = g;
      nextRgb[t * 3 + 2] = b;
    }
  }

  // Keep faceSlotMap aligned
  let nextFaceSlotMap: Record<number, 0 | 1 | 2 | 3> | undefined;
  if (model.faceSlotMap) {
    nextFaceSlotMap = { ...model.faceSlotMap };
    const pegSlot: 0 | 1 | 2 | 3 =
      options?.faceIndex != null && model.faceSlotMap[options.faceIndex] !== undefined
        ? model.faceSlotMap[options.faceIndex]
        : model.slotIndex;
    for (let t = origTriCount; t < newTriCount; t++) {
      nextFaceSlotMap[t] = pegSlot;
    }
  }

  // Track bbox shift so the model stays anchored where the user clicked instead of jumping on the bed
  model.geometry.computeBoundingBox();
  const oldBox = model.geometry.boundingBox ? model.geometry.boundingBox.clone() : new THREE.Box3();
  const oldCenter = new THREE.Vector3();
  oldBox.getCenter(oldCenter);

  const rawGeo = new THREE.BufferGeometry();
  rawGeo.setAttribute('position', new THREE.BufferAttribute(nextPositions, 3));
  rawGeo.computeBoundingBox();
  const newBox = rawGeo.boundingBox ?? new THREE.Box3();
  const newCenter = new THREE.Vector3();
  newBox.getCenter(newCenter);
  const norm = normalizeToPrinterZUp(rawGeo);
  rawGeo.dispose();

  const shiftX = (newCenter.x - oldCenter.x) * model.scale[0];
  const shiftY = (newCenter.y - oldCenter.y) * model.scale[1];

  return {
    ...model,
    geometry: norm.geometry,
    dimensions: norm.dimensions,
    triangleCount: norm.triangleCount,
    position: [
      Number((model.position[0] + shiftX).toFixed(2)),
      Number((model.position[1] + shiftY).toFixed(2)),
      0,
    ],
    triangleColorsRgb: nextRgb,
    faceSlotMap: nextFaceSlotMap,
    segmentedRegions: undefined,
  };
}

interface ComponentChunk {
  positions: Float32Array;
  rgb?: Uint8Array;
  slots?: Uint8Array; // 255 = absent
  area: number;
  triCount: number;
}

function triangleArea(p: Float32Array, triIdx: number): number {
  const b = triIdx * 9;
  const ax = p[b + 3] - p[b];
  const ay = p[b + 4] - p[b + 1];
  const az = p[b + 5] - p[b + 2];
  const bx = p[b + 6] - p[b];
  const by = p[b + 7] - p[b + 1];
  const bz = p[b + 8] - p[b + 2];
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  return 0.5 * Math.hypot(cx, cy, cz);
}

function stripDegenerateTriangles(
  positions: Float32Array,
  rgb?: Uint8Array,
  slots?: Uint8Array
): { positions: Float32Array; rgb?: Uint8Array; slots?: Uint8Array } {
  const triCount = Math.floor(positions.length / 9);
  const welded = weldVerticesFast(positions, 1000);
  const keepIdx: number[] = [];
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const v0 = welded.triVerts[i0];
    const v1 = welded.triVerts[i0 + 1];
    const v2 = welded.triVerts[i0 + 2];
    if (v0 === v1 || v1 === v2 || v2 === v0) continue;
    keepIdx.push(t);
  }
  if (keepIdx.length === triCount) {
    return { positions, rgb, slots };
  }
  const outPos = new Float32Array(keepIdx.length * 9);
  const outRgb = rgb ? new Uint8Array(keepIdx.length * 3) : undefined;
  const outSlots = slots ? new Uint8Array(keepIdx.length) : undefined;
  for (let i = 0; i < keepIdx.length; i++) {
    const src = keepIdx[i];
    outPos.set(positions.subarray(src * 9, src * 9 + 9), i * 9);
    if (outRgb && rgb) {
      outRgb[i * 3] = rgb[src * 3];
      outRgb[i * 3 + 1] = rgb[src * 3 + 1];
      outRgb[i * 3 + 2] = rgb[src * 3 + 2];
    }
    if (outSlots && slots) {
      outSlots[i] = slots[src];
    }
  }
  return { positions: outPos, rgb: outRgb, slots: outSlots };
}

function splitIntoConnectedComponents(
  positions: Float32Array,
  rgb?: Uint8Array,
  slots?: Uint8Array,
  quantScale = 1000
): ComponentChunk[] {
  const triCount = Math.floor(positions.length / 9);
  if (triCount === 0) return [];

  const welded = weldVerticesFast(positions, quantScale);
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
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };

  const vertOwner = new Int32Array(welded.uniqueCount);
  vertOwner.fill(-1);
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    for (let k = 0; k < 3; k++) {
      const v = welded.triVerts[i0 + k];
      const own = vertOwner[v];
      if (own === -1) vertOwner[v] = t;
      else union(own, t);
    }
  }

  const buckets = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const r = find(t);
    let list = buckets.get(r);
    if (!list) {
      list = [];
      buckets.set(r, list);
    }
    list.push(t);
  }

  const chunks: ComponentChunk[] = [];
  for (const list of buckets.values()) {
    const cTris = list.length;
    const cPos = new Float32Array(cTris * 9);
    const cRgb = rgb ? new Uint8Array(cTris * 3) : undefined;
    const cSlots = slots ? new Uint8Array(cTris) : undefined;
    let area = 0;
    for (let i = 0; i < cTris; i++) {
      const src = list[i];
      cPos.set(positions.subarray(src * 9, src * 9 + 9), i * 9);
      area += triangleArea(positions, src);
      if (cRgb && rgb) {
        cRgb[i * 3] = rgb[src * 3];
        cRgb[i * 3 + 1] = rgb[src * 3 + 1];
        cRgb[i * 3 + 2] = rgb[src * 3 + 2];
      }
      if (cSlots && slots) {
        cSlots[i] = slots[src];
      }
    }
    chunks.push({ positions: cPos, rgb: cRgb, slots: cSlots, area, triCount: cTris });
  }
  return chunks;
}

function measureDirectedRayDistance(
  positions: Float32Array,
  origin: Pt3,
  dir: Pt3
): number {
  const triCount = Math.floor(positions.length / 9);
  const eps = 1e-6;
  let bestT = Infinity;

  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2];
  const dx = dir[0];
  const dy = dir[1];
  const dz = dir[2];

  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const ax = positions[b];
    const ay = positions[b + 1];
    const az = positions[b + 2];
    const e1x = positions[b + 3] - ax;
    const e1y = positions[b + 4] - ay;
    const e1z = positions[b + 5] - az;
    const e2x = positions[b + 6] - ax;
    const e2y = positions[b + 7] - ay;
    const e2z = positions[b + 8] - az;

    // Möller–Trumbore ray-triangle intersection
    const hx = dy * e2z - dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y - dy * e2x;
    const a = e1x * hx + e1y * hy + e1z * hz;
    if (a > -eps && a < eps) continue;
    const invA = 1 / a;
    const sx = ox - ax;
    const sy = oy - ay;
    const sz = oz - az;
    const u = invA * (sx * hx + sy * hy + sz * hz);
    if (u < -1e-4 || u > 1 + 1e-4) continue;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = invA * (dx * qx + dy * qy + dz * qz);
    if (v < -1e-4 || u + v > 1 + 1e-4) continue;
    const dist = invA * (e2x * qx + e2y * qy + e2z * qz);
    if (dist > 0.15 && dist < bestT) {
      bestT = dist;
    }
  }
  return Number.isFinite(bestT) ? bestT : 0;
}

function pointInPoly2D(px: number, py: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const hit = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function distToPolyEdges2D(px: number, py: number, poly: Array<[number, number]>): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    let t = 0;
    if (len2 > 1e-12) {
      t = Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / len2));
    }
    const d = Math.hypot(px - (a[0] + vx * t), py - (a[1] + vy * t));
    if (d < best) best = d;
  }
  return best;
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

function majorityColorAndSlot(
  edges: OpenDirectedEdge[],
  rgb?: Uint8Array,
  slots?: Uint8Array
): { rgb: [number, number, number]; slot: number } {
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let cCnt = 0;
  const sCounts = [0, 0, 0, 0];
  let hasSlot = false;
  for (const e of edges) {
    if (rgb && e.tri * 3 + 2 < rgb.length) {
      rSum += rgb[e.tri * 3];
      gSum += rgb[e.tri * 3 + 1];
      bSum += rgb[e.tri * 3 + 2];
      cCnt++;
    }
    if (slots && e.tri < slots.length && slots[e.tri] < 4) {
      sCounts[slots[e.tri]]++;
      hasSlot = true;
    }
  }
  let bestSlot = 255;
  if (hasSlot) {
    bestSlot = 0;
    for (let s = 1; s < 4; s++) if (sCounts[s] > sCounts[bestSlot]) bestSlot = s;
  }
  return {
    rgb:
      cCnt > 0
        ? [Math.round(rSum / cCnt), Math.round(gSum / cCnt), Math.round(bSum / cCnt)]
        : [180, 180, 180],
    slot: bestSlot,
  };
}

/**
 * Attempts to close an open shell by chaining its boundary edges into closed loops
 * and triangulating each loop (planar ShapeUtils triangulation with optional dowel cavity,
 * or exact centroid-fan fallback for curved loops).
 */
function tryCapBoundaryLoops(
  compPos: Float32Array,
  compRgb: Uint8Array | undefined,
  compSlots: Uint8Array | undefined,
  compArea: number,
  wallThicknessMm: number,
  connectors?: ConnectorOptions
): {
  ok: boolean;
  positions: Float32Array;
  rgb?: Uint8Array;
  slots?: Uint8Array;
  joints: SolidifyJointInfo[];
} {
  const cleaned = stripDegenerateTriangles(compPos, compRgb, compSlots);
  const pos = cleaned.positions;
  const rgb = cleaned.rgb;
  const slots = cleaned.slots;

  const welded = weldVerticesFast(pos, 1000);
  const edgeData = countUndirectedEdgesFast(welded.triVerts, welded.uniqueCount);
  if (edgeData.nonManifoldEdgeCount > 0 || edgeData.openDirectedEdges.length < 3) {
    return { ok: false, positions: pos, rgb, slots, joints: [] };
  }

  // Group open edges by their start vertex `a` (cap must traverse opposite direction `b -> a`!)
  // So when chaining cap edges, start at `e.b` and advance to `e.a`.
  const outMap = new Map<number, number[]>();
  const openEdges = edgeData.openDirectedEdges;
  for (let i = 0; i < openEdges.length; i++) {
    const startV = openEdges[i].b; // reversed open edge
    let list = outMap.get(startV);
    if (!list) {
      list = [];
      outMap.set(startV, list);
    }
    list.push(i);
  }

  const used = new Uint8Array(openEdges.length);
  const loops: Array<{ vertIds: number[]; edges: OpenDirectedEdge[] }> = [];

  for (let i = 0; i < openEdges.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const first = openEdges[i];
    const startV = first.b;
    let curV = first.a;
    const vertIds: number[] = [startV];
    const loopEdges: OpenDirectedEdge[] = [first];
    let safety = openEdges.length + 2;

    while (curV !== startV && safety-- > 0) {
      vertIds.push(curV);
      const cands = outMap.get(curV);
      let nextIdx = -1;
      if (cands) {
        for (const ci of cands) {
          if (!used[ci]) {
            nextIdx = ci;
            break;
          }
        }
      }
      if (nextIdx === -1) {
        // Incomplete boundary chain — bail out to thicken fallback
        return { ok: false, positions: pos, rgb, slots, joints: [] };
      }
      used[nextIdx] = 1;
      loopEdges.push(openEdges[nextIdx]);
      curV = openEdges[nextIdx].a;
    }

    if (curV !== startV || vertIds.length < 3) {
      return { ok: false, positions: pos, rgb, slots, joints: [] };
    }
    loops.push({ vertIds, edges: loopEdges });
  }

  if (loops.length === 0) {
    return { ok: false, positions: pos, rgb, slots, joints: [] };
  }

  // Component centroid to verify outward orientation of loop normal
  const vp = welded.vertPositions;
  let compCx = 0;
  let compCy = 0;
  let compCz = 0;
  const origTriCount = Math.floor(pos.length / 9);
  for (let v = 0; v < welded.uniqueCount; v++) {
    compCx += vp[v * 3];
    compCy += vp[v * 3 + 1];
    compCz += vp[v * 3 + 2];
  }
  if (welded.uniqueCount > 0) {
    compCx /= welded.uniqueCount;
    compCy /= welded.uniqueCount;
    compCz /= welded.uniqueCount;
  }

  const extraTris: number[] = [];
  const extraRgb: number[] = [];
  const extraSlots: number[] = [];
  const joints: SolidifyJointInfo[] = [];

  const getVert = (vid: number): Pt3 => [vp[vid * 3], vp[vid * 3 + 1], vp[vid * 3 + 2]];

  const pushExtraTri = (a: Pt3, b: Pt3, c: Pt3, col: [number, number, number], slot: number) => {
    extraTris.push(
      f32(a[0]), f32(a[1]), f32(a[2]),
      f32(b[0]), f32(b[1]), f32(b[2]),
      f32(c[0]), f32(c[1]), f32(c[2])
    );
    if (rgb) extraRgb.push(col[0], col[1], col[2]);
    if (slots) extraSlots.push(slot);
  };

  for (const loop of loops) {
    const pts3: Pt3[] = loop.vertIds.map(getVert);
    const nPts = pts3.length;
    const { rgb: col, slot } = majorityColorAndSlot(loop.edges, rgb, slots);

    // Centroid + Newell normal (matches reversed open-edge loop winding)
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let i = 0; i < nPts; i++) {
      const p = pts3[i];
      const q = pts3[(i + 1) % nPts];
      cx += p[0];
      cy += p[1];
      cz += p[2];
      nx += (p[1] - q[1]) * (p[2] + q[2]);
      ny += (p[2] - q[2]) * (p[0] + q[0]);
      nz += (p[0] - q[0]) * (p[1] + q[1]);
    }
    cx /= nPts;
    cy /= nPts;
    cz /= nPts;
    const nLen = Math.hypot(nx, ny, nz);

    let usedPlanarCap = false;
    if (nLen > 1e-6 && nPts >= 4) {
      const { u, v, n } = buildOrthonormalBasis([nx / nLen, ny / nLen, nz / nLen]);
      let avgRad = 0;
      let maxOutOfPlane = 0;
      const pts2: Array<[number, number]> = [];
      for (let i = 0; i < nPts; i++) {
        const rx = pts3[i][0] - cx;
        const ry = pts3[i][1] - cy;
        const rz = pts3[i][2] - cz;
        const dPlane = rx * n[0] + ry * n[1] + rz * n[2];
        if (Math.abs(dPlane) > maxOutOfPlane) maxOutOfPlane = Math.abs(dPlane);
        const px = rx * u[0] + ry * u[1] + rz * u[2];
        const py = rx * v[0] + ry * v[1] + rz * v[2];
        pts2.push([px, py]);
        avgRad += Math.hypot(px, py);
      }
      avgRad /= nPts;

      if (avgRad > 0.2 && maxOutOfPlane <= Math.max(1.2, avgRad * 0.18)) {
        const area2 = signedArea2D(pts2);
        // Only use planar ShapeUtils when loop winds CCW in (U, V) (positive signed area)
        if (area2 > 0.05) {
          const allPts3: Pt3[] = [...pts3];
          const holeVec2s: THREE.Vector2[][] = [];
          let carvedSocket = false;
          let socketTrisLocal: Tri3[] = [];
          let socketJoint: SolidifyJointInfo | null = null;

          // Optional dowel socket on planar loop cap if requested and interior clearance suffices
          if (connectors?.enabled && connectors.kind === 'dowel') {
            const reqR = Math.max(0.9, connectors.diameterMm * 0.5) + Math.max(0, connectors.toleranceMm);
            const inrad = distToPolyEdges2D(0, 0, pts2);
            if (pointInPoly2D(0, 0, pts2) && inrad >= reqR + 1.0) {
              // Ensure `-n` actually points toward the solid interior
              const dotOut = (cx - compCx) * n[0] + (cy - compCy) * n[1] + (cz - compCz) * n[2];
              if (dotOut >= 0) {
                const inwardDist = measureDirectedRayDistance(
                  pos,
                  [cx, cy, cz],
                  [-n[0], -n[1], -n[2]]
                );
                const effDepth = Math.min(connectors.depthMm, Math.max(0, inwardDist - 1.0));
                if (effDepth >= 1.2) {
                  const holeRingCCW = buildConnectorRing2D(0, 0, reqR, connectors.shape);
                  // Convert hole ring vertices into exact shared Float32 3D coordinates
                  const holePts3: Pt3[] = holeRingCCW.map(([hx, hy]) => [
                    f32(cx + u[0] * hx + v[0] * hy),
                    f32(cy + u[1] * hx + v[1] * hy),
                    f32(cz + u[2] * hx + v[2] * hy),
                  ]);
                  // Project back to 2D for ShapeUtils (CW hole inside CCW outer)
                  const holePts2CW: THREE.Vector2[] = [];
                  for (let k = holeRingCCW.length - 1; k >= 0; k--) {
                    holePts2CW.push(new THREE.Vector2(holeRingCCW[k][0], holeRingCCW[k][1]));
                    allPts3.push(holePts3[k]);
                  }
                  holeVec2s.push(holePts2CW);

                  // Build downward socket directly from the exact `holePts3` rim vertices
                  const nRing = holePts3.length;
                  const cBot3: Pt3 = [
                    f32(cx - n[0] * effDepth),
                    f32(cy - n[1] * effDepth),
                    f32(cz - n[2] * effDepth),
                  ];
                  const dPts3: Pt3[] = holePts3.map((hp) => [
                    f32(hp[0] - n[0] * effDepth),
                    f32(hp[1] - n[1] * effDepth),
                    f32(hp[2] - n[2] * effDepth),
                  ]);
                  socketTrisLocal = [];
                  for (let k = 0; k < nRing; k++) {
                    const kn = (k + 1) % nRing;
                    socketTrisLocal.push(
                      [holePts3[k], holePts3[kn], dPts3[kn]],
                      [holePts3[k], dPts3[kn], dPts3[k]],
                      [cBot3, dPts3[k], dPts3[kn]]
                    );
                  }
                  carvedSocket = true;
                  const key = `${Math.round(cx / 2)}_${Math.round(cy / 2)}_${Math.round(cz / 2)}`;
                  socketJoint = {
                    key,
                    diameterMm: connectors.diameterMm,
                    depthMm: Number(effDepth.toFixed(2)),
                    shape: connectors.shape,
                    toleranceMm: connectors.toleranceMm,
                    center: [f32(cx), f32(cy), f32(cz)],
                    normal: [f32(n[0]), f32(n[1]), f32(n[2])],
                  };
                }
              }
            }
          }

          try {
            const contourVec2 = pts2.map(([x, y]) => new THREE.Vector2(x, y));
            const faces = THREE.ShapeUtils.triangulateShape(contourVec2, holeVec2s);
            if (faces.length > 0) {
              // Build allPts2 matching allPts3 ordering to verify CCW winding in (U, V)
              const allPts2: Array<[number, number]> = [...pts2];
              if (carvedSocket) {
                const reqR = Math.max(0.9, connectors!.diameterMm * 0.5) + Math.max(0, connectors!.toleranceMm);
                const holeRingCCW = buildConnectorRing2D(0, 0, reqR, connectors!.shape);
                for (let k = holeRingCCW.length - 1; k >= 0; k--) {
                  allPts2.push(holeRingCCW[k]);
                }
              }

              for (const f of faces) {
                let ia = f[0];
                let ib = f[1];
                let ic = f[2];
                const pa = allPts2[ia];
                const pb = allPts2[ib];
                const pc = allPts2[ic];
                if (!pa || !pb || !pc) continue;
                const cross = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
                if (cross < 0) {
                  const tmp = ib;
                  ib = ic;
                  ic = tmp;
                }
                pushExtraTri(allPts3[ia], allPts3[ib], allPts3[ic], col, slot);
              }
              if (carvedSocket && socketJoint) {
                for (const st of socketTrisLocal) {
                  pushExtraTri(st[0], st[1], st[2], col, slot);
                }
                joints.push(socketJoint);
              }
              usedPlanarCap = true;
            }
          } catch {
            usedPlanarCap = false;
          }
        }
      }
    }

    if (!usedPlanarCap) {
      // Exact centroid-fan cap: guarantees every reversed boundary edge (v_cur -> v_next) is mated 1:1
      const cPt: Pt3 = [f32(cx), f32(cy), f32(cz)];
      for (let i = 0; i < nPts; i++) {
        const j = (i + 1) % nPts;
        pushExtraTri(pts3[i], pts3[j], cPt, col, slot);
      }
    }
  }

  const outPos = new Float32Array(origTriCount * 9 + extraTris.length);
  outPos.set(pos.subarray(0, origTriCount * 9), 0);
  outPos.set(extraTris, origTriCount * 9);

  let outRgb: Uint8Array | undefined;
  if (rgb) {
    outRgb = new Uint8Array(origTriCount * 3 + extraRgb.length);
    outRgb.set(rgb.subarray(0, origTriCount * 3), 0);
    outRgb.set(extraRgb, origTriCount * 3);
  }

  let outSlots: Uint8Array | undefined;
  if (slots) {
    outSlots = new Uint8Array(origTriCount + extraSlots.length);
    outSlots.set(slots.subarray(0, origTriCount), 0);
    outSlots.set(extraSlots, origTriCount);
  }

  // Re-inspect to verify watertightness and meaningful enclosed volume
  const check = inspectMeshOpenEdges(outPos, 1000);
  const minVol = Math.max(0.5, compArea * 0.08 * Math.min(wallThicknessMm, 1.0));
  if (check.openEdgeCount > 0 || Math.abs(check.signedVolumeMm3) < minVol) {
    return { ok: false, positions: pos, rgb, slots, joints: [] };
  }

  // Now that the shell is closed, ensure outward positive signed volume
  if (check.signedVolumeMm3 < 0) {
    ensureOutwardWinding(outPos);
  }

  return { ok: true, positions: outPos, rgb: outRgb, slots: outSlots, joints };
}

/**
 * Thickens an open surface into a closed watertight solid wall of thickness `wallThicknessMm`.
 * Propagates consistent triangle orientation across shared edges via BFS before computing
 * area-weighted vertex normals, then emits front face + offset back face + side skirt along open edges.
 */
function thickenOpenShell(
  compPos: Float32Array,
  compRgb: Uint8Array | undefined,
  compSlots: Uint8Array | undefined,
  wallThicknessMm: number
): { positions: Float32Array; rgb?: Uint8Array; slots?: Uint8Array } {
  const cleaned = stripDegenerateTriangles(compPos, compRgb, compSlots);
  const pos = cleaned.positions;
  const rgb = cleaned.rgb;
  const slots = cleaned.slots;
  const triCount = Math.floor(pos.length / 9);
  if (triCount === 0) {
    return { positions: new Float32Array(0), rgb: rgb ? new Uint8Array(0) : undefined, slots: slots ? new Uint8Array(0) : undefined };
  }

  const thickness = Math.max(0.4, wallThicknessMm);
  const welded = weldVerticesFast(pos, 1000);
  const triVerts = welded.triVerts;
  const vp = welded.vertPositions;
  const uniqueV = welded.uniqueCount;

  // Build edge -> incident triangle list for BFS orientation consistency
  const stride = Math.max(1, uniqueV + 1);
  const edgeMap = new Map<number, Array<{ tri: number; a: number; b: number }>>();
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const vs = [triVerts[i0], triVerts[i0 + 1], triVerts[i0 + 2]];
    for (let k = 0; k < 3; k++) {
      const a = vs[k];
      const b = vs[(k + 1) % 3];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = lo * stride + hi;
      let list = edgeMap.get(key);
      if (!list) {
        list = [];
        edgeMap.set(key, list);
      }
      list.push({ tri: t, a, b });
    }
  }

  // Mutable working winding indices per triangle
  const t0 = new Int32Array(triCount);
  const t1 = new Int32Array(triCount);
  const t2 = new Int32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    t0[t] = triVerts[t * 3];
    t1[t] = triVerts[t * 3 + 1];
    t2[t] = triVerts[t * 3 + 2];
  }

  const flipped = new Uint8Array(triCount);
  const visited = new Uint8Array(triCount);
  const queue = new Int32Array(triCount);

  for (let seed = 0; seed < triCount; seed++) {
    if (visited[seed]) continue;
    let head = 0;
    let tail = 0;
    visited[seed] = 1;
    queue[tail++] = seed;

    while (head < tail) {
      const cur = queue[head++];
      const curVs = [t0[cur], t1[cur], t2[cur]];
      for (let k = 0; k < 3; k++) {
        const a = curVs[k];
        const b = curVs[(k + 1) % 3];
        const lo = a < b ? a : b;
        const hi = a < b ? b : a;
        const inc = edgeMap.get(lo * stride + hi);
        if (!inc || inc.length !== 2) continue;
        const other = inc[0].tri === cur ? inc[1] : inc[0];
        if (visited[other.tri]) continue;
        // Consistent orientation requires neighbor to traverse this edge in opposite direction (b -> a)
        const otherSameDir = other.a === a && other.b === b;
        if (otherSameDir) {
          const tmp = t1[other.tri];
          t1[other.tri] = t2[other.tri];
          t2[other.tri] = tmp;
          flipped[other.tri] = 1;
        }
        visited[other.tri] = 1;
        queue[tail++] = other.tri;
      }
    }
  }

  // Area-weighted vertex normals on welded vertices
  const vnx = new Float64Array(uniqueV);
  const vny = new Float64Array(uniqueV);
  const vnz = new Float64Array(uniqueV);

  for (let t = 0; t < triCount; t++) {
    const a = t0[t];
    const b = t1[t];
    const c = t2[t];
    const ax = vp[a * 3];
    const ay = vp[a * 3 + 1];
    const az = vp[a * 3 + 2];
    const e1x = vp[b * 3] - ax;
    const e1y = vp[b * 3 + 1] - ay;
    const e1z = vp[b * 3 + 2] - az;
    const e2x = vp[c * 3] - ax;
    const e2y = vp[c * 3 + 1] - ay;
    const e2z = vp[c * 3 + 2] - az;
    const fx = e1y * e2z - e1z * e2y;
    const fy = e1z * e2x - e1x * e2z;
    const fz = e1x * e2y - e1y * e2x;

    vnx[a] += fx;
    vny[a] += fy;
    vnz[a] += fz;
    vnx[b] += fx;
    vny[b] += fy;
    vnz[b] += fz;
    vnx[c] += fx;
    vny[c] += fy;
    vnz[c] += fz;
  }

  const backPos = new Float32Array(uniqueV * 3);
  for (let v = 0; v < uniqueV; v++) {
    let nx = vnx[v];
    let ny = vny[v];
    let nz = vnz[v];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }
    backPos[v * 3] = f32(vp[v * 3] - nx * thickness);
    backPos[v * 3 + 1] = f32(vp[v * 3 + 1] - ny * thickness);
    backPos[v * 3 + 2] = f32(vp[v * 3 + 2] - nz * thickness);
  }

  // Re-collect oriented open edges on (t0, t1, t2)
  const orientedTriVerts = new Int32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    orientedTriVerts[t * 3] = t0[t];
    orientedTriVerts[t * 3 + 1] = t1[t];
    orientedTriVerts[t * 3 + 2] = t2[t];
  }
  const edgesAfterOrient = countUndirectedEdgesFast(orientedTriVerts, uniqueV);
  const openEdges = edgesAfterOrient.openDirectedEdges;

  const totalTris = triCount * 2 + openEdges.length * 2;
  const outPos = new Float32Array(totalTris * 9);
  const outRgb = rgb ? new Uint8Array(totalTris * 3) : undefined;
  const outSlots = slots ? new Uint8Array(totalTris) : undefined;

  let wPos = 0;
  const writeVert = (arr: Float32Array, vid: number) => {
    outPos[wPos++] = arr[vid * 3];
    outPos[wPos++] = arr[vid * 3 + 1];
    outPos[wPos++] = arr[vid * 3 + 2];
  };

  // Front shell + back shell
  for (let t = 0; t < triCount; t++) {
    const a = t0[t];
    const b = t1[t];
    const c = t2[t];
    writeVert(vp, a);
    writeVert(vp, b);
    writeVert(vp, c);
    if (outRgb && rgb) {
      outRgb[t * 3] = rgb[t * 3];
      outRgb[t * 3 + 1] = rgb[t * 3 + 1];
      outRgb[t * 3 + 2] = rgb[t * 3 + 2];
    }
    if (outSlots && slots) outSlots[t] = slots[t];
  }

  for (let t = 0; t < triCount; t++) {
    const a = t0[t];
    const b = t1[t];
    const c = t2[t];
    // Reversed winding for offset back surface
    writeVert(backPos, a);
    writeVert(backPos, c);
    writeVert(backPos, b);
    const dst = triCount + t;
    if (outRgb && rgb) {
      outRgb[dst * 3] = rgb[t * 3];
      outRgb[dst * 3 + 1] = rgb[t * 3 + 1];
      outRgb[dst * 3 + 2] = rgb[t * 3 + 2];
    }
    if (outSlots && slots) outSlots[dst] = slots[t];
  }

  // Side skirt sealing every open edge (a -> b) with [b, a, a'] and [b, a', b']
  let dstTri = triCount * 2;
  for (const e of openEdges) {
    const a = e.a;
    const b = e.b;
    // Tri 1: [b, a, a']
    writeVert(vp, b);
    writeVert(vp, a);
    writeVert(backPos, a);
    // Tri 2: [b, a', b']
    writeVert(vp, b);
    writeVert(backPos, a);
    writeVert(backPos, b);

    if (outRgb && rgb) {
      const r = rgb[e.tri * 3];
      const g = rgb[e.tri * 3 + 1];
      const bl = rgb[e.tri * 3 + 2];
      outRgb[dstTri * 3] = r;
      outRgb[dstTri * 3 + 1] = g;
      outRgb[dstTri * 3 + 2] = bl;
      outRgb[(dstTri + 1) * 3] = r;
      outRgb[(dstTri + 1) * 3 + 1] = g;
      outRgb[(dstTri + 1) * 3 + 2] = bl;
    }
    if (outSlots && slots) {
      const s = slots[e.tri];
      outSlots[dstTri] = s;
      outSlots[dstTri + 1] = s;
    }
    dstTri += 2;
  }

  void flipped;
  if (computeSignedVolume(outPos) < 0) {
    ensureOutwardWinding(outPos);
  }
  return { positions: outPos, rgb: outRgb, slots: outSlots };
}

interface BBox2D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
}

function computePositionsBounds(positions: Float32Array): BBox2D {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
  }
  if (!Number.isFinite(minZ)) return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0 };
  return { minX, maxX, minY, maxY, minZ };
}

function translatePositionsInPlace(positions: Float32Array, dx: number, dy: number, dz: number): void {
  if (dx === 0 && dy === 0 && dz === 0) return;
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = f32(positions[i] + dx);
    positions[i + 1] = f32(positions[i + 1] + dy);
    positions[i + 2] = f32(positions[i + 2] + dz);
  }
}

function slotsArrayToRecord(slots?: Uint8Array): Record<number, 0 | 1 | 2 | 3> | undefined {
  if (!slots) return undefined;
  const rec: Record<number, 0 | 1 | 2 | 3> = {};
  let hasAny = false;
  for (let i = 0; i < slots.length; i++) {
    const v = slots[i];
    if (v < 4) {
      rec[i] = v as 0 | 1 | 2 | 3;
      hasAny = true;
    }
  }
  return hasAny ? rec : undefined;
}

/**
 * Auto-solidifies open shells into watertight solids, discards floating dust fragments,
 * preserves already-solid closed parts intact, optionally carves dowel sockets on planar boundary loops,
 * and optionally grounds disconnected components individually at Z = 0 with collision-free XY shelf packing.
 */
export function solidifyOpenShell(
  positions: Float32Array,
  options?: Partial<SolidifyOptions>,
  attrs?: {
    triangleColorsRgb?: Uint8Array;
    faceSlotMap?: Record<number, 0 | 1 | 2 | 3>;
  }
): SolidifyMeshResult {
  const opts: SolidifyOptions = {
    ...DEFAULT_SOLIDIFY_OPTIONS,
    ...(options ?? {}),
  };

  const triCountInput = Math.floor(positions.length / 9);
  const inputRgb =
    attrs?.triangleColorsRgb && attrs.triangleColorsRgb.length >= triCountInput * 3
      ? attrs.triangleColorsRgb.subarray(0, triCountInput * 3)
      : undefined;

  let inputSlots: Uint8Array | undefined;
  if (attrs?.faceSlotMap && Object.keys(attrs.faceSlotMap).length > 0) {
    inputSlots = new Uint8Array(triCountInput);
    inputSlots.fill(255);
    for (const [k, v] of Object.entries(attrs.faceSlotMap)) {
      const idx = Number(k);
      if (idx >= 0 && idx < triCountInput && v >= 0 && v <= 3) {
        inputSlots[idx] = v;
      }
    }
  }

  const initial = inspectMeshOpenEdges(positions, 1000);
  if (!opts.enabled || triCountInput === 0) {
    return {
      positions: new Float32Array(positions),
      triangleColorsRgb: inputRgb ? new Uint8Array(inputRgb) : undefined,
      faceSlotMap: attrs?.faceSlotMap ? { ...attrs.faceSlotMap } : undefined,
      triangleCount: triCountInput,
      wasOpenShell: !initial.isWatertight,
      strategyUsed: 'already_solid',
      openEdgesBefore: initial.openEdgeCount,
      openEdgesAfter: initial.openEdgeCount,
      discardedComponents: 0,
      keptComponents: triCountInput > 0 ? 1 : 0,
      socketJoints: [],
    };
  }

  // Fast path: already watertight single solid (check grounding only when multiple components could exist)
  if (initial.isWatertight && Math.abs(initial.signedVolumeMm3) > 1e-3 && !opts.groundDisconnectedComponents) {
    const outPos = new Float32Array(positions);
    if (initial.signedVolumeMm3 < 0) ensureOutwardWinding(outPos);
    return {
      positions: outPos,
      triangleColorsRgb: inputRgb ? new Uint8Array(inputRgb) : undefined,
      faceSlotMap: attrs?.faceSlotMap ? { ...attrs.faceSlotMap } : undefined,
      triangleCount: triCountInput,
      wasOpenShell: false,
      strategyUsed: 'already_solid',
      openEdgesBefore: 0,
      openEdgesAfter: 0,
      discardedComponents: 0,
      keptComponents: 1,
      socketJoints: [],
    };
  }

  // Separate connected components via welded Union-Find
  const allComponents = splitIntoConnectedComponents(positions, inputRgb, inputSlots, 1000);
  if (allComponents.length === 0) {
    return {
      positions: new Float32Array(0),
      triangleColorsRgb: inputRgb ? new Uint8Array(0) : undefined,
      faceSlotMap: undefined,
      triangleCount: 0,
      wasOpenShell: !initial.isWatertight,
      strategyUsed: 'already_solid',
      openEdgesBefore: initial.openEdgeCount,
      openEdgesAfter: 0,
      discardedComponents: 0,
      keptComponents: 0,
      socketJoints: [],
    };
  }

  // Discard tiny dust/fragments while always retaining the largest component
  allComponents.sort((a, b) => b.area - a.area);
  const totalArea = allComponents.reduce((acc, c) => acc + c.area, 0);
  const minKeepArea = Math.max(totalArea * opts.minComponentAreaRatio, opts.minComponentAreaMm2);

  const keptRaw: ComponentChunk[] = [];
  let discardedComponents = 0;
  allComponents.forEach((comp, idx) => {
    if (idx === 0 || (comp.triCount >= 4 && comp.area >= minKeepArea)) {
      keptRaw.push(comp);
    } else {
      discardedComponents++;
    }
  });

  // If already watertight and only 1 component remains (even if grounding was requested), preserve intact
  if (
    initial.isWatertight &&
    Math.abs(initial.signedVolumeMm3) > 1e-3 &&
    keptRaw.length === 1 &&
    discardedComponents === 0
  ) {
    const outPos = new Float32Array(keptRaw[0].positions);
    if (computeSignedVolume(outPos) < 0) ensureOutwardWinding(outPos);
    if (opts.groundDisconnectedComponents) {
      const b = computePositionsBounds(outPos);
      translatePositionsInPlace(outPos, 0, 0, -b.minZ);
    }
    return {
      positions: outPos,
      triangleColorsRgb: keptRaw[0].rgb ? new Uint8Array(keptRaw[0].rgb) : undefined,
      faceSlotMap: slotsArrayToRecord(keptRaw[0].slots),
      triangleCount: Math.floor(outPos.length / 9),
      wasOpenShell: false,
      strategyUsed: 'already_solid',
      openEdgesBefore: 0,
      openEdgesAfter: 0,
      discardedComponents: 0,
      keptComponents: 1,
      socketJoints: [],
    };
  }

  const processedParts: Array<{
    positions: Float32Array;
    rgb?: Uint8Array;
    slots?: Uint8Array;
  }> = [];
  const socketJoints: SolidifyJointInfo[] = [];

  let anyCap = false;
  let anyThicken = false;
  let anyOpenBefore = false;

  for (const comp of keptRaw) {
    const compPos = comp.positions;
    const compRgb = comp.rgb;
    const compSlots = comp.slots;

    // Explicit TS 7 types prevent subtype narrowing errors on reassignment
    let finalPos: Float32Array = compPos;
    let finalRgb: Uint8Array | undefined = compRgb;
    let finalSlots: Uint8Array | undefined = compSlots;

    const compInfo = inspectMeshOpenEdges(compPos, 1000);
    if (compInfo.isWatertight && Math.abs(compInfo.signedVolumeMm3) > 1e-3) {
      if (compInfo.signedVolumeMm3 < 0) {
        finalPos = new Float32Array(compPos);
        ensureOutwardWinding(finalPos);
      }
    } else {
      anyOpenBefore = true;
      let closedByCap = false;

      if (opts.mode === 'auto' || opts.mode === 'cap_loops') {
        const capRes = tryCapBoundaryLoops(
          compPos,
          compRgb,
          compSlots,
          comp.area,
          opts.wallThicknessMm,
          opts.connectors
        );
        if (capRes.ok) {
          finalPos = capRes.positions;
          finalRgb = capRes.rgb;
          finalSlots = capRes.slots;
          socketJoints.push(...capRes.joints);
          closedByCap = true;
          anyCap = true;
        }
      }

      if (!closedByCap && (opts.mode === 'auto' || opts.mode === 'thicken' || opts.mode === 'cap_loops')) {
        const thkRes = thickenOpenShell(compPos, compRgb, compSlots, opts.wallThicknessMm);
        finalPos = thkRes.positions;
        finalRgb = thkRes.rgb;
        finalSlots = thkRes.slots;
        anyThicken = true;
      }
    }

    processedParts.push({ positions: finalPos, rgb: finalRgb, slots: finalSlots });
  }

  // Ground each disconnected component individually on Z = 0 and eliminate XY overlaps if needed
  if (opts.groundDisconnectedComponents && processedParts.length > 0) {
    const bounds = processedParts.map((p) => {
      const b = computePositionsBounds(p.positions);
      translatePositionsInPlace(p.positions, 0, 0, -b.minZ);
      return { ...b, minZ: 0 };
    });

    if (processedParts.length >= 2) {
      const gap = Math.max(1, opts.componentGapMm);
      let hasOverlap = false;
      for (let i = 0; i < bounds.length && !hasOverlap; i++) {
        for (let j = i + 1; j < bounds.length; j++) {
          const a = bounds[i];
          const b = bounds[j];
          const overlapX = a.minX < b.maxX + gap * 0.5 && a.maxX + gap * 0.5 > b.minX;
          const overlapY = a.minY < b.maxY + gap * 0.5 && a.maxY + gap * 0.5 > b.minY;
          if (overlapX && overlapY) {
            hasOverlap = true;
            break;
          }
        }
      }

      if (hasOverlap) {
        // Shelf-pack components cleanly in XY while keeping minZ = 0
        const indices = processedParts.map((_, i) => i);
        indices.sort((ia, ib) => {
          const areaA = (bounds[ia].maxX - bounds[ia].minX) * (bounds[ia].maxY - bounds[ia].minY);
          const areaB = (bounds[ib].maxX - bounds[ib].minX) * (bounds[ib].maxY - bounds[ib].minY);
          return areaB - areaA;
        });

        let totalFootprint = 0;
        for (const b of bounds) {
          totalFootprint += Math.max(1, (b.maxX - b.minX + gap) * (b.maxY - b.minY + gap));
        }
        const rowWidth = Math.max(60, Math.sqrt(totalFootprint) * 1.25);
        let cx = 0;
        let cy = 0;
        let rowDepth = 0;
        const targetPos: Array<[number, number]> = processedParts.map(() => [0, 0]);

        for (const idx of indices) {
          const b = bounds[idx];
          const w = Math.max(0.5, b.maxX - b.minX);
          const d = Math.max(0.5, b.maxY - b.minY);
          if (cx > 0 && cx + w > rowWidth) {
            cx = 0;
            cy += rowDepth + gap;
            rowDepth = 0;
          }
          targetPos[idx] = [cx - b.minX, cy - b.minY];
          cx += w + gap;
          rowDepth = Math.max(rowDepth, d);
        }

        // Apply translations and re-center cluster around (0, 0)
        let cMinX = Infinity;
        let cMaxX = -Infinity;
        let cMinY = Infinity;
        let cMaxY = -Infinity;
        for (let i = 0; i < processedParts.length; i++) {
          const [dx, dy] = targetPos[i];
          translatePositionsInPlace(processedParts[i].positions, dx, dy, 0);
          cMinX = Math.min(cMinX, bounds[i].minX + dx);
          cMaxX = Math.max(cMaxX, bounds[i].maxX + dx);
          cMinY = Math.min(cMinY, bounds[i].minY + dy);
          cMaxY = Math.max(cMaxY, bounds[i].maxY + dy);
        }
        const offX = (cMinX + cMaxX) * 0.5;
        const offY = (cMinY + cMaxY) * 0.5;
        for (const part of processedParts) {
          translatePositionsInPlace(part.positions, -offX, -offY, 0);
        }
      }
    }
  }

  // Concatenate all kept solid components into a single aligned output buffer
  let totalTris = 0;
  for (const p of processedParts) totalTris += Math.floor(p.positions.length / 9);
  const outPos = new Float32Array(totalTris * 9);
  const outRgb = inputRgb ? new Uint8Array(totalTris * 3) : undefined;
  const outSlots = inputSlots ? new Uint8Array(totalTris) : undefined;
  if (outSlots) outSlots.fill(255);

  let triCursor = 0;
  for (const p of processedParts) {
    const tCount = Math.floor(p.positions.length / 9);
    outPos.set(p.positions.subarray(0, tCount * 9), triCursor * 9);
    if (outRgb && p.rgb) {
      outRgb.set(p.rgb.subarray(0, tCount * 3), triCursor * 3);
    }
    if (outSlots && p.slots) {
      outSlots.set(p.slots.subarray(0, tCount), triCursor);
    }
    triCursor += tCount;
  }

  const after = inspectMeshOpenEdges(outPos, 1000);
  const strategyUsed: SolidifyMeshResult['strategyUsed'] =
    anyCap && anyThicken
      ? 'hybrid'
      : anyThicken
        ? 'thicken'
        : anyCap
          ? 'cap_loops'
          : 'already_solid';

  return {
    positions: outPos,
    triangleColorsRgb: outRgb,
    faceSlotMap: slotsArrayToRecord(outSlots),
    triangleCount: totalTris,
    wasOpenShell: anyOpenBefore || !initial.isWatertight,
    strategyUsed,
    openEdgesBefore: initial.openEdgeCount,
    openEdgesAfter: after.openEdgeCount,
    discardedComponents,
    keptComponents: processedParts.length,
    socketJoints,
  };
}

/**
 * Convenience wrapper operating directly on a `SceneModel`.
 * Bakes current rotation & scale, solidifies open shells, keeps RGB/faceSlotMap synced,
 * and emits printable horizontal dowel pins when `connectors.kind === 'dowel'` created sockets.
 */
export function solidifySceneModel(
  model: SceneModel,
  options?: Partial<SolidifyOptions>
): { model: SceneModel; result: SolidifyMeshResult; connectors: SceneModel[] } {
  const posAttr = model.geometry.attributes.position;
  const vertCount = posAttr.count;
  const triCount = Math.floor(vertCount / 3);
  const baked = new Float32Array(triCount * 9);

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
  for (let i = 0; i < triCount * 3; i++) {
    v.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(xform);
    baked[i * 3] = f32(v.x);
    baked[i * 3 + 1] = f32(v.y);
    baked[i * 3 + 2] = f32(v.z);
  }

  const result = solidifyOpenShell(baked, options, {
    triangleColorsRgb: model.triangleColorsRgb,
    faceSlotMap: model.faceSlotMap,
  });

  const rawGeo = new THREE.BufferGeometry();
  rawGeo.setAttribute('position', new THREE.BufferAttribute(result.positions, 3));
  const norm = normalizeToPrinterZUp(rawGeo);
  rawGeo.dispose();

  const updatedModel: SceneModel = {
    ...model,
    geometry: norm.geometry,
    dimensions: norm.dimensions,
    triangleCount: norm.triangleCount,
    position: [model.position[0], model.position[1], 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    triangleColorsRgb: result.triangleColorsRgb,
    faceSlotMap: result.faceSlotMap,
    segmentedRegions: undefined,
  };

  const connectors: SceneModel[] = [];
  if (options?.connectors?.enabled && options.connectors.kind === 'dowel' && result.socketJoints.length > 0) {
    const seen = new Set<string>();
    for (const j of result.socketJoints) {
      if (seen.has(j.key)) continue;
      seen.add(j.key);
      connectors.push(
        createPrintableDowelPinModel({
          shape: j.shape,
          diameterMm: j.diameterMm,
          depthMm: j.depthMm,
          toleranceMm: j.toleranceMm,
          plateGroup: model.plateGroup ?? 1,
          slotIndex: model.slotIndex,
        })
      );
    }
  }

  return { model: updatedModel, result, connectors };
}

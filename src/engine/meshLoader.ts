import JSZip from 'jszip';
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { CalibrationMeta, CalibrationType, ColorHeightBand, SceneModel } from '../types/slicer';

function mergeBufferGeometries(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const nonIndexed = geometries.map((g) => {
    const ni = g.index ? g.toNonIndexed() : g.clone();
    totalVerts += ni.attributes.position.count;
    return ni;
  });

  const positions = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of nonIndexed) {
    const pos = g.attributes.position.array as Float32Array;
    positions.set(pos, offset);
    offset += pos.length;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.computeVertexNormals();
  return merged;
}

/**
 * Normalizes a geometry into Z-up printer coordinates:
 * centered in X and Y around 0, resting cleanly at Z = 0.
 */
export function normalizeToPrinterZUp(raw: THREE.BufferGeometry): {
  geometry: THREE.BufferGeometry;
  dimensions: [number, number, number];
  triangleCount: number;
} {
  const geo = raw.index ? raw.toNonIndexed() : raw.clone();
  geo.computeBoundingBox();
  const box = geo.boundingBox ?? new THREE.Box3();
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  geo.translate(-center.x, -center.y, -box.min.z);
  geo.computeVertexNormals();
  geo.computeBoundingBox();

  return {
    geometry: geo,
    dimensions: [
      Number(Math.max(size.x, 0.1).toFixed(2)),
      Number(Math.max(size.y, 0.1).toFixed(2)),
      Number(Math.max(size.z, 0.1).toFixed(2)),
    ],
    triangleCount: Math.floor(geo.attributes.position.count / 3),
  };
}

/**
 * Computes the signed volume of a non-indexed triangle position buffer (x,y,z per vertex)
 * relative to its bounding-box center for numerical precision. Positive = outward CCW winding.
 */
export function computeSignedVolume(positions: Float32Array): number {
  const triCount = Math.floor(positions.length / 9);
  if (triCount < 4) return 0;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < triCount * 9; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;

  let vol6 = 0;
  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const ax = positions[b] - cx;
    const ay = positions[b + 1] - cy;
    const az = positions[b + 2] - cz;
    const bx = positions[b + 3] - cx;
    const by = positions[b + 4] - cy;
    const bz = positions[b + 5] - cz;
    const dx = positions[b + 6] - cx;
    const dy = positions[b + 7] - cy;
    const dz = positions[b + 8] - cz;
    vol6 +=
      ax * (by * dz - bz * dy) +
      ay * (bz * dx - bx * dz) +
      az * (bx * dy - by * dx);
  }
  return vol6 / 6;
}

function flipTriangleInPlace(positions: Float32Array, triIdx: number): void {
  const b = triIdx * 9;
  const t1x = positions[b + 3];
  const t1y = positions[b + 4];
  const t1z = positions[b + 5];
  positions[b + 3] = positions[b + 6];
  positions[b + 4] = positions[b + 7];
  positions[b + 5] = positions[b + 8];
  positions[b + 6] = t1x;
  positions[b + 7] = t1y;
  positions[b + 8] = t1z;
}

/**
 * Ensures closed shells in a non-indexed triangle position array have outward (positive signed volume)
 * winding. Flips vertices (v1, v2) in place so triangle indices stay 100% aligned with `triangleColorsRgb`.
 */
export function ensureOutwardWinding(positions: Float32Array): boolean {
  const triCount = Math.floor(positions.length / 9);
  if (triCount < 4) return false;

  if (triCount > 160000) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < triCount * 9; i += 3) {
      const x = positions[i];
      const y = positions[i + 1];
      const z = positions[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const bboxVol = Math.max(0, (maxX - minX) * (maxY - minY) * (maxZ - minZ));
    const vol = computeSignedVolume(positions);
    if (vol < 0 && Math.abs(vol) > Math.max(1e-5, bboxVol * 1e-4)) {
      for (let t = 0; t < triCount; t++) flipTriangleInPlace(positions, t);
      return true;
    }
    return false;
  }

  // Group triangles into welded connected shells (1e-3 unit precision) via iterative Union-Find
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

  const vertOwner = new Map<string, number>();
  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    for (let k = 0; k < 3; k++) {
      const off = b + k * 3;
      const key = `${Math.round(positions[off] * 1000)}_${Math.round(positions[off + 1] * 1000)}_${Math.round(positions[off + 2] * 1000)}`;
      const existing = vertOwner.get(key);
      if (existing === undefined) {
        vertOwner.set(key, t);
      } else {
        union(existing, t);
      }
    }
  }

  const compTris = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const r = find(t);
    let list = compTris.get(r);
    if (!list) {
      list = [];
      compTris.set(r, list);
    }
    list.push(t);
  }

  let anyFlipped = false;
  for (const list of compTris.values()) {
    if (list.length < 4) continue;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const t of list) {
      const b = t * 9;
      for (let k = 0; k < 3; k++) {
        const off = b + k * 3;
        const x = positions[off];
        const y = positions[off + 1];
        const z = positions[off + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const bboxVol = Math.max(0, (maxX - minX) * (maxY - minY) * (maxZ - minZ));

    let vol6 = 0;
    for (const t of list) {
      const b = t * 9;
      const ax = positions[b] - cx;
      const ay = positions[b + 1] - cy;
      const az = positions[b + 2] - cz;
      const bx = positions[b + 3] - cx;
      const by = positions[b + 4] - cy;
      const bz = positions[b + 5] - cz;
      const dx = positions[b + 6] - cx;
      const dy = positions[b + 7] - cy;
      const dz = positions[b + 8] - cz;
      vol6 +=
        ax * (by * dz - bz * dy) +
        ay * (bz * dx - bx * dz) +
        az * (bx * dy - by * dx);
    }
    const vol = vol6 / 6;
    if (vol < 0 && Math.abs(vol) > Math.max(1e-5, bboxVol * 1e-4)) {
      for (const t of list) flipTriangleInPlace(positions, t);
      anyFlipped = true;
    }
  }
  return anyFlipped;
}

function makeBoxZUp(w: number, d: number, h: number, cx = 0, cy = 0, cz = 0): THREE.BufferGeometry {
  // BoxGeometry(width=X, height=Y, depth=Z) -> we map depth=Y and height=Z directly!
  const g = new THREE.BoxGeometry(w, d, h);
  g.translate(cx, cy, cz + h / 2);
  return g;
}

function makeCylinderZUp(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  radialSegments = 24,
  cx = 0,
  cy = 0,
  cz = 0
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments);
  // Three.js Cylinder is Y-up; rotate +90deg around X so axis is Z-up
  g.rotateX(Math.PI / 2);
  g.translate(cx, cy, cz + height / 2);
  return g;
}

/** Parses binary or ASCII STL into a Z-up BufferGeometry. */
export function parseSTL(buffer: ArrayBuffer): THREE.BufferGeometry {
  const view = new DataView(buffer);
  const isBinary = (() => {
    if (buffer.byteLength < 84) return false;
    const faceCount = view.getUint32(80, true);
    const expectedSize = 84 + faceCount * 50;
    if (expectedSize === buffer.byteLength) return true;
    const header = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(80, buffer.byteLength)));
    return !header.trimStart().startsWith('solid');
  })();

  if (isBinary) {
    const faceCount = view.getUint32(80, true);
    const positions = new Float32Array(faceCount * 9);
    let offset = 84;
    for (let i = 0; i < faceCount; i++) {
      offset += 12; // skip normal
      for (let v = 0; v < 9; v++) {
        positions[i * 9 + v] = view.getFloat32(offset, true);
        offset += 4;
      }
      offset += 2; // attribute byte count
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return geo;
  }

  const text = new TextDecoder().decode(buffer);
  const verts: number[] = [];
  const regex = /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    verts.push(parseFloat(match[1]), parseFloat(match[2]), parseFloat(match[3]));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts), 3));
  return geo;
}

/** Parses Wavefront OBJ into a BufferGeometry. */
export function parseOBJ(text: string): THREE.BufferGeometry {
  const rawVerts: Array<[number, number, number]> = [];
  const positions: number[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('v ')) {
      const parts = line.split(/\s+/);
      rawVerts.push([parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3])]);
    } else if (line.startsWith('f ')) {
      const parts = line.split(/\s+/).slice(1);
      const indices = parts.map((token) => {
        const idx = parseInt(token.split('/')[0], 10);
        return idx < 0 ? rawVerts.length + idx : idx - 1;
      });
      for (let i = 1; i < indices.length - 1; i++) {
        const a = rawVerts[indices[0]];
        const b = rawVerts[indices[i]];
        const c = rawVerts[indices[i + 1]];
        if (a && b && c) {
          positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  return geo;
}

/** Parses a 3MF (ZIP with 3D/3dmodel.model XML) into a BufferGeometry. */
export async function parse3MF(buffer: ArrayBuffer): Promise<THREE.BufferGeometry> {
  const zip = await JSZip.loadAsync(buffer);
  const modelFiles = Object.keys(zip.files).filter((name) => name.toLowerCase().endsWith('.model'));
  if (modelFiles.length === 0) {
    throw new Error('Arquivo .3mf não contém malha 3D (.model).');
  }

  const allPositions: number[] = [];
  for (const fileName of modelFiles) {
    const xml = await zip.files[fileName].async('text');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const meshes = Array.from(doc.getElementsByTagName('mesh'));
    for (const mesh of meshes) {
      const vertices: Array<[number, number, number]> = [];
      const vertexNodes = Array.from(mesh.getElementsByTagName('vertex'));
      for (const v of vertexNodes) {
        vertices.push([
          parseFloat(v.getAttribute('x') ?? '0'),
          parseFloat(v.getAttribute('y') ?? '0'),
          parseFloat(v.getAttribute('z') ?? '0'),
        ]);
      }
      const triNodes = Array.from(mesh.getElementsByTagName('triangle'));
      for (const t of triNodes) {
        const a = vertices[parseInt(t.getAttribute('v1') ?? '0', 10)];
        const b = vertices[parseInt(t.getAttribute('v2') ?? '0', 10)];
        const c = vertices[parseInt(t.getAttribute('v3') ?? '0', 10)];
        if (a && b && c) {
          allPositions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        }
      }
    }
  }

  if (allPositions.length === 0) {
    throw new Error('Nenhuma malha triangular encontrada dentro do .3mf.');
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(allPositions), 3));
  return geo;
}

function sampleTextureImageData(texture: THREE.Texture | null | undefined): ImageData | null {
  if (!texture || !texture.image) return null;
  const img = texture.image as HTMLImageElement | HTMLCanvasElement | ImageBitmap | { width?: number; height?: number };
  const w = Math.min(1024, Math.max(1, img.width || 0));
  const h = Math.min(1024, Math.max(1, img.height || 0));
  if (!w || !h) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img as CanvasImageSource, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  } catch {
    return null;
  }
}

/**
 * Parses binary `.glb` or JSON `.gltf` (e.g. Hunyuan3D / Tripo / Blender figurines),
 * converts Y-up to printer Z-up, auto-scales meter-unit assets into printable mm,
 * and samples exact per-triangle RGB colors from embedded PBR textures or vertex colors.
 */
export async function parseGLB(buffer: ArrayBuffer): Promise<{
  geometry: THREE.BufferGeometry;
  triangleColorsRgb?: Uint8Array;
}> {
  const loader = new GLTFLoader();
  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    loader.parse(
      buffer,
      '',
      (result) => resolve(result),
      (err) => reject(err instanceof Error ? err : new Error(String(err)))
    );
  });

  gltf.scene.updateMatrixWorld(true);
  const yUpToZUp = new THREE.Matrix4().makeRotationX(Math.PI / 2);

  const positionChunks: Float32Array[] = [];
  const rgbChunks: Uint8Array[] = [];
  let hasAnyColorInfo = false;

  const v = new THREE.Vector3();
  const tmpColor = new THREE.Color();

  gltf.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const rawGeo = obj.geometry as THREE.BufferGeometry;
    const nonIdx = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();
    const posAttr = nonIdx.attributes.position;
    if (!posAttr || posAttr.count < 3) {
      nonIdx.dispose();
      return;
    }

    const triCount = Math.floor(posAttr.count / 3);
    const matList = Array.isArray(obj.material) ? obj.material : [obj.material];
    const matInfos = matList.map((rawMat) => {
      const std = rawMat as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial | undefined;
      return {
        stdMat: std,
        texData: sampleTextureImageData(std?.map),
        baseColor: std && 'color' in std && std.color ? std.color.clone() : new THREE.Color('#cbd5e1'),
        flipY: std?.map ? std.map.flipY : false,
      };
    });
    const hasGroups = Array.isArray(obj.material) && nonIdx.groups.length > 0;
    const uvAttr = nonIdx.attributes.uv;
    const colorAttr = nonIdx.attributes.color;

    if (matInfos.some((mi) => mi.texData || (mi.stdMat && 'color' in mi.stdMat)) || colorAttr) {
      hasAnyColorInfo = true;
    }

    const resolveMatInfo = (triIdx: number) => {
      if (!hasGroups) return matInfos[0];
      const vStart = triIdx * 3;
      for (const grp of nonIdx.groups) {
        if (vStart >= grp.start && vStart < grp.start + grp.count) {
          return matInfos[grp.materialIndex ?? 0] ?? matInfos[0];
        }
      }
      return matInfos[0];
    };

    const bakedMatrix = new THREE.Matrix4().multiplyMatrices(yUpToZUp, obj.matrixWorld);
    const negDet = bakedMatrix.determinant() < 0;
    const posOut = new Float32Array(triCount * 9);
    const rgbOut = new Uint8Array(triCount * 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3;
      const mi = resolveMatInfo(t);
      const texData = mi?.texData ?? null;
      const baseColor = mi?.baseColor ?? new THREE.Color('#cbd5e1');
      const flipY = mi?.flipY ?? false;

      for (let k = 0; k < 3; k++) {
        const srcK = negDet ? (k === 0 ? 0 : k === 1 ? 2 : 1) : k;
        v.fromBufferAttribute(posAttr, i0 + srcK).applyMatrix4(bakedMatrix);
        const dst = (i0 + k) * 3;
        posOut[dst] = v.x;
        posOut[dst + 1] = v.y;
        posOut[dst + 2] = v.z;
      }

      let r = Math.round(baseColor.r * 255);
      let g = Math.round(baseColor.g * 255);
      let b = Math.round(baseColor.b * 255);

      if (texData && uvAttr) {
        const u = (uvAttr.getX(i0) + uvAttr.getX(i0 + 1) + uvAttr.getX(i0 + 2)) / 3;
        const vCoord = (uvAttr.getY(i0) + uvAttr.getY(i0 + 1) + uvAttr.getY(i0 + 2)) / 3;
        const uu = ((u % 1) + 1) % 1;
        const vvRaw = ((vCoord % 1) + 1) % 1;
        const vv = flipY ? 1 - vvRaw : vvRaw;
        const px = Math.min(texData.width - 1, Math.max(0, Math.floor(uu * texData.width)));
        const py = Math.min(texData.height - 1, Math.max(0, Math.floor(vv * texData.height)));
        const idx = (py * texData.width + px) * 4;
        r = texData.data[idx];
        g = texData.data[idx + 1];
        b = texData.data[idx + 2];
      } else if (colorAttr) {
        const cr = (colorAttr.getX(i0) + colorAttr.getX(i0 + 1) + colorAttr.getX(i0 + 2)) / 3;
        const cg = (colorAttr.getY(i0) + colorAttr.getY(i0 + 1) + colorAttr.getY(i0 + 2)) / 3;
        const cb = (colorAttr.getZ(i0) + colorAttr.getZ(i0 + 1) + colorAttr.getZ(i0 + 2)) / 3;
        tmpColor.setRGB(cr, cg, cb).convertLinearToSRGB();
        r = Math.round(Math.min(1, Math.max(0, tmpColor.r)) * 255);
        g = Math.round(Math.min(1, Math.max(0, tmpColor.g)) * 255);
        b = Math.round(Math.min(1, Math.max(0, tmpColor.b)) * 255);
      } else {
        tmpColor.copy(baseColor).convertLinearToSRGB();
        r = Math.round(Math.min(1, Math.max(0, tmpColor.r)) * 255);
        g = Math.round(Math.min(1, Math.max(0, tmpColor.g)) * 255);
        b = Math.round(Math.min(1, Math.max(0, tmpColor.b)) * 255);
      }

      rgbOut[t * 3] = r;
      rgbOut[t * 3 + 1] = g;
      rgbOut[t * 3 + 2] = b;
    }

    ensureOutwardWinding(posOut);
    positionChunks.push(posOut);
    rgbChunks.push(rgbOut);
    nonIdx.dispose();
  });

  if (positionChunks.length === 0) {
    throw new Error('Nenhuma malha 3D encontrada dentro do arquivo .glb/.gltf.');
  }

  const totalFloats = positionChunks.reduce((acc, a) => acc + a.length, 0);
  const totalRgb = rgbChunks.reduce((acc, a) => acc + a.length, 0);
  const mergedPos = new Float32Array(totalFloats);
  const mergedRgb = new Uint8Array(totalRgb);

  let pOff = 0;
  for (const chunk of positionChunks) {
    mergedPos.set(chunk, pOff);
    pOff += chunk.length;
  }
  let cOff = 0;
  for (const chunk of rgbChunks) {
    mergedRgb.set(chunk, cOff);
    cOff += chunk.length;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(mergedPos, 3));
  geo.computeBoundingBox();

  // Auto-scale meter-unit GLB models (Hunyuan3D / Blender exports are often 0.2..2.0 meters)
  if (geo.boundingBox) {
    const size = new THREE.Vector3();
    geo.boundingBox.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z);
    if (maxDim > 0 && maxDim < 12) {
      const targetMm = 120; // Ideal 120mm figurine height for AD5X 220x220x220 bed
      const s = targetMm / maxDim;
      geo.scale(s, s, s);
    } else if (maxDim > 215) {
      const s = 180 / maxDim;
      geo.scale(s, s, s);
    }
  }

  return {
    geometry: geo,
    triangleColorsRgb: hasAnyColorInfo ? mergedRgb : undefined,
  };
}

/**
 * Parses `.fbx` models (e.g. Blender/Mixamo/Hunyuan figurines), converts Y-up to printer Z-up,
 * auto-scales into printable mm, and extracts per-triangle RGB from textures, vertex colors, or materials.
 */
export function parseFBX(buffer: ArrayBuffer): {
  geometry: THREE.BufferGeometry;
  triangleColorsRgb?: Uint8Array;
} {
  const loader = new FBXLoader();
  const group = loader.parse(buffer, '');
  group.updateMatrixWorld(true);
  const yUpToZUp = new THREE.Matrix4().makeRotationX(Math.PI / 2);

  const positionChunks: Float32Array[] = [];
  const rgbChunks: Uint8Array[] = [];
  let hasAnyColorInfo = false;
  const v = new THREE.Vector3();
  const tmpColor = new THREE.Color();

  group.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const rawGeo = obj.geometry as THREE.BufferGeometry;
    const nonIdx = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();
    const posAttr = nonIdx.attributes.position;
    if (!posAttr || posAttr.count < 3) {
      nonIdx.dispose();
      return;
    }

    const triCount = Math.floor(posAttr.count / 3);
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const stdMat = mat as THREE.MeshStandardMaterial | THREE.MeshPhongMaterial | undefined;
    const texData = sampleTextureImageData(stdMat?.map);
    const uvAttr = nonIdx.attributes.uv;
    const colorAttr = nonIdx.attributes.color;
    const baseColor =
      stdMat && 'color' in stdMat && stdMat.color ? stdMat.color.clone() : new THREE.Color('#cbd5e1');

    if (texData || colorAttr || (stdMat && 'color' in stdMat)) {
      hasAnyColorInfo = true;
    }

    const bakedMatrix = new THREE.Matrix4().multiplyMatrices(yUpToZUp, obj.matrixWorld);
    const negDet = bakedMatrix.determinant() < 0;
    const posOut = new Float32Array(triCount * 9);
    const rgbOut = new Uint8Array(triCount * 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3;
      for (let k = 0; k < 3; k++) {
        const srcK = negDet ? (k === 0 ? 0 : k === 1 ? 2 : 1) : k;
        v.fromBufferAttribute(posAttr, i0 + srcK).applyMatrix4(bakedMatrix);
        const dst = (i0 + k) * 3;
        posOut[dst] = v.x;
        posOut[dst + 1] = v.y;
        posOut[dst + 2] = v.z;
      }

      let r = 203;
      let g = 213;
      let b = 225;
      if (texData && uvAttr) {
        const u = (uvAttr.getX(i0) + uvAttr.getX(i0 + 1) + uvAttr.getX(i0 + 2)) / 3;
        const vCoord = (uvAttr.getY(i0) + uvAttr.getY(i0 + 1) + uvAttr.getY(i0 + 2)) / 3;
        const uu = ((u % 1) + 1) % 1;
        const vv = 1 - (((vCoord % 1) + 1) % 1);
        const px = Math.min(texData.width - 1, Math.max(0, Math.floor(uu * texData.width)));
        const py = Math.min(texData.height - 1, Math.max(0, Math.floor(vv * texData.height)));
        const idx = (py * texData.width + px) * 4;
        r = texData.data[idx];
        g = texData.data[idx + 1];
        b = texData.data[idx + 2];
      } else if (colorAttr) {
        const cr = (colorAttr.getX(i0) + colorAttr.getX(i0 + 1) + colorAttr.getX(i0 + 2)) / 3;
        const cg = (colorAttr.getY(i0) + colorAttr.getY(i0 + 1) + colorAttr.getY(i0 + 2)) / 3;
        const cb = (colorAttr.getZ(i0) + colorAttr.getZ(i0 + 1) + colorAttr.getZ(i0 + 2)) / 3;
        tmpColor.setRGB(cr, cg, cb).convertLinearToSRGB();
        r = Math.round(Math.min(1, Math.max(0, tmpColor.r)) * 255);
        g = Math.round(Math.min(1, Math.max(0, tmpColor.g)) * 255);
        b = Math.round(Math.min(1, Math.max(0, tmpColor.b)) * 255);
      } else {
        tmpColor.copy(baseColor).convertLinearToSRGB();
        r = Math.round(Math.min(1, Math.max(0, tmpColor.r)) * 255);
        g = Math.round(Math.min(1, Math.max(0, tmpColor.g)) * 255);
        b = Math.round(Math.min(1, Math.max(0, tmpColor.b)) * 255);
      }

      rgbOut[t * 3] = r;
      rgbOut[t * 3 + 1] = g;
      rgbOut[t * 3 + 2] = b;
    }

    ensureOutwardWinding(posOut);
    positionChunks.push(posOut);
    rgbChunks.push(rgbOut);
    nonIdx.dispose();
  });

  if (positionChunks.length === 0) {
    throw new Error('Nenhuma malha 3D encontrada dentro do arquivo .fbx.');
  }

  const mergedPos = new Float32Array(positionChunks.reduce((acc, a) => acc + a.length, 0));
  const mergedRgb = new Uint8Array(rgbChunks.reduce((acc, a) => acc + a.length, 0));
  let pOff = 0;
  for (const chunk of positionChunks) {
    mergedPos.set(chunk, pOff);
    pOff += chunk.length;
  }
  let cOff = 0;
  for (const chunk of rgbChunks) {
    mergedRgb.set(chunk, cOff);
    cOff += chunk.length;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(mergedPos, 3));
  geo.computeBoundingBox();

  if (geo.boundingBox) {
    const size = new THREE.Vector3();
    geo.boundingBox.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z);
    if (maxDim > 0 && maxDim < 12) {
      const s = 120 / maxDim;
      geo.scale(s, s, s);
    } else if (maxDim > 215) {
      const s = 180 / maxDim;
      geo.scale(s, s, s);
    }
  }

  return {
    geometry: geo,
    triangleColorsRgb: hasAnyColorInfo ? mergedRgb : undefined,
  };
}

export async function loadModelFromBuffer(
  fileName: string,
  buffer: ArrayBuffer,
  slotIndex: 0 | 1 | 2 | 3 = 0
): Promise<SceneModel> {
  const lower = fileName.toLowerCase();
  let rawGeo: THREE.BufferGeometry;
  let triangleColorsRgb: Uint8Array | undefined;

  if (lower.endsWith('.stl')) {
    rawGeo = parseSTL(buffer);
  } else if (lower.endsWith('.obj')) {
    rawGeo = parseOBJ(new TextDecoder().decode(buffer));
  } else if (lower.endsWith('.3mf')) {
    rawGeo = await parse3MF(buffer);
  } else if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
    const parsed = await parseGLB(buffer);
    rawGeo = parsed.geometry;
    triangleColorsRgb = parsed.triangleColorsRgb;
  } else if (lower.endsWith('.fbx')) {
    const parsed = parseFBX(buffer);
    rawGeo = parsed.geometry;
    triangleColorsRgb = parsed.triangleColorsRgb;
  } else {
    throw new Error('Formato não suportado. Use .stl, .obj, .3mf, .glb, .gltf ou .fbx.');
  }

  const preparedGeo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  const posArr = preparedGeo.attributes.position?.array;
  if (posArr instanceof Float32Array) {
    ensureOutwardWinding(posArr);
  }
  const { geometry, dimensions, triangleCount } = normalizeToPrinterZUp(preparedGeo);
  if (preparedGeo !== rawGeo) preparedGeo.dispose();
  rawGeo.dispose();

  return {
    id: `model_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: fileName.replace(/\.(stl|obj|3mf|glb|gltf|fbx)$/i, ''),
    geometry,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    slotIndex,
    colorBands: [],
    triangleColorsRgb,
    visible: true,
    dimensions,
    triangleCount,
  };
}

/** Procedural built-in sample models to showcase AD5X 4-color IFS immediately. */
export function createSampleModel(
  preset: 'ad5x_badge_4color' | 'calibration_cube' | 'benchy_block' | 'ifs_keychain'
): SceneModel {
  let parts: THREE.BufferGeometry[] = [];
  let name = '';
  let colorBands: ColorHeightBand[] = [];
  let slotIndex: 0 | 1 | 2 | 3 = 0;

  if (preset === 'ad5x_badge_4color') {
    name = 'Emblema AD5X 4-Cores IFS';
    slotIndex = 2; // Black base
    parts = [
      makeBoxZUp(64, 42, 4, 0, 0, 0),
      makeBoxZUp(58, 36, 3, 0, 0, 4),
      makeBoxZUp(46, 12, 3, 0, 8, 7),
      makeBoxZUp(46, 12, 3, 0, -8, 7),
      makeCylinderZUp(6, 6, 3, 24, -18, 0, 10),
      makeCylinderZUp(6, 6, 3, 24, 0, 0, 10),
      makeCylinderZUp(6, 6, 3, 24, 18, 0, 10),
    ];
    colorBands = [
      { id: 'b1', minZ: 0, maxZ: 4, slotIndex: 2 },
      { id: 'b2', minZ: 4, maxZ: 7, slotIndex: 0 },
      { id: 'b3', minZ: 7, maxZ: 10, slotIndex: 1 },
      { id: 'b4', minZ: 10, maxZ: 13.5, slotIndex: 3 },
    ];
  } else if (preset === 'calibration_cube') {
    name = 'Cubo XYZ AD5X 20mm';
    slotIndex = 0;
    parts = [
      makeBoxZUp(20, 20, 20, 0, 0, 0),
      makeBoxZUp(14, 21.2, 4, 0, 0, 8),
      makeBoxZUp(21.2, 14, 4, 0, 0, 8),
    ];
  } else if (preset === 'ifs_keychain') {
    name = 'Chaveiro Bicolor IFS';
    slotIndex = 2;
    parts = [
      makeBoxZUp(56, 22, 3.2, 0, 0, 0),
      makeCylinderZUp(11, 11, 3.2, 24, -28, 0, 0),
      makeBoxZUp(44, 14, 2.2, 2, 0, 3.2),
      makeBoxZUp(34, 6, 1.8, 2, 0, 5.4),
    ];
    colorBands = [
      { id: 'k1', minZ: 0, maxZ: 3.2, slotIndex: 2 },
      { id: 'k2', minZ: 3.2, maxZ: 5.4, slotIndex: 1 },
      { id: 'k3', minZ: 5.4, maxZ: 7.4, slotIndex: 0 },
    ];
  } else {
    name = 'Barco Teste CoreXY';
    slotIndex = 0;
    parts = [
      makeBoxZUp(52, 26, 14, 0, 0, 0),
      makeBoxZUp(22, 20, 18, -4, 0, 14),
      makeBoxZUp(26, 22, 3, -4, 0, 32),
      makeCylinderZUp(4.5, 5, 11, 20, -10, 0, 35),
      makeBoxZUp(14, 16, 8, 19, 0, 14),
    ];
    colorBands = [
      { id: 'bn1', minZ: 0, maxZ: 14, slotIndex: 0 },
      { id: 'bn2', minZ: 14, maxZ: 32, slotIndex: 1 },
      { id: 'bn3', minZ: 32, maxZ: 46.5, slotIndex: 3 },
    ];
  }

  const merged = mergeBufferGeometries(parts);
  const { geometry, dimensions, triangleCount } = normalizeToPrinterZUp(merged);
  merged.dispose();

  return {
    id: `sample_${preset}_${Date.now()}`,
    name,
    geometry,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    slotIndex,
    colorBands,
    visible: true,
    dimensions,
    triangleCount,
  };
}

/** Generates real 3D test meshes + calibration metadata for Orca/AD5X Calibration Studio. */
export function createCalibrationModel(
  type: CalibrationType,
  params: {
    startValue: number;
    endValue: number;
    stepValue: number;
    slotIndex: 0 | 1 | 2 | 3;
    secondarySlotIndex?: 0 | 1 | 2 | 3;
  }
): SceneModel {
  const parts: THREE.BufferGeometry[] = [];
  let colorBands: ColorHeightBand[] = [];
  let name = '';
  let bandHeightMm = 8;
  let unit = '';
  let label = '';

  if (type === 'temp_tower') {
    name = `Torre Temp ${params.startValue}→${params.endValue}°C`;
    bandHeightMm = 8;
    unit = '°C';
    label = 'Temperatura';
    const steps = Math.max(2, Math.min(10, Math.round(Math.abs(params.startValue - params.endValue) / Math.max(1, Math.abs(params.stepValue))) + 1));
    parts.push(makeBoxZUp(58, 18, 1.6, 0, 0, 0));
    for (let i = 0; i < steps; i++) {
      const z0 = 1.6 + i * bandHeightMm;
      // Left tower, right tower, bridge bar, overhang fin
      parts.push(makeBoxZUp(14, 14, bandHeightMm, -20, 0, z0));
      parts.push(makeBoxZUp(14, 14, bandHeightMm, 20, 0, z0));
      parts.push(makeBoxZUp(28, 10, 2.0, 0, 0, z0 + bandHeightMm - 2.0));
      parts.push(makeCylinderZUp(1.2, 3.2, 5.5, 12, 0, 0, z0));
    }
  } else if (type === 'flow_pass1' || type === 'flow_pass2') {
    const isPass1 = type === 'flow_pass1';
    name = isPass1 ? 'Calibração Fluxo (Pass 1: -20% a +20%)' : 'Calibração Fluxo (Pass 2 Fino)';
    bandHeightMm = 2.4;
    unit = '%';
    label = 'Taxa de Fluxo';
    // 9 Orca-style test tiles arranged 3x3 on the 220x220 bed
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        const cx = (col - 1) * 38;
        const cy = (row - 1) * 26;
        parts.push(makeBoxZUp(30, 18, 2.4, cx, cy, 0));
        parts.push(makeBoxZUp(6, 12, 0.8, cx - 10, cy, 2.4));
      }
    }
  } else if (type === 'pressure_advance') {
    name = `Torre Pressure Advance (${params.startValue}→${params.endValue})`;
    bandHeightMm = 5;
    unit = 'K';
    label = 'Pressure Advance';
    const steps = 8;
    parts.push(makeBoxZUp(68, 44, 1.2, 0, 0, 0));
    for (let i = 0; i < steps; i++) {
      const z0 = 1.2 + i * bandHeightMm;
      // Hollow chevron/corner test walls
      parts.push(makeBoxZUp(60, 4, bandHeightMm, 0, -16, z0));
      parts.push(makeBoxZUp(60, 4, bandHeightMm, 0, 16, z0));
      parts.push(makeBoxZUp(4, 36, bandHeightMm, -28, 0, z0));
      parts.push(makeBoxZUp(4, 36, bandHeightMm, 28, 0, z0));
    }
  } else if (type === 'retraction') {
    name = `Torre Retração (${params.startValue}→${params.endValue}mm)`;
    bandHeightMm = 5;
    unit = 'mm';
    label = 'Retração';
    const totalH = 40;
    parts.push(makeBoxZUp(46, 16, 1.6, 0, 0, 0));
    parts.push(makeCylinderZUp(4.5, 5.5, totalH, 20, -16, 0, 1.6));
    parts.push(makeCylinderZUp(4.5, 5.5, totalH, 20, 16, 0, 1.6));
  } else if (type === 'max_volumetric') {
    name = `Fluxo Volumétrico Máx (${params.startValue}→${params.endValue} mm³/s)`;
    bandHeightMm = 4;
    unit = 'mm³/s';
    label = 'Volumétrico';
    // Classic Orca continuous serpentine speed/flow wall
    parts.push(makeBoxZUp(90, 26, 1.2, 0, 0, 0));
    parts.push(makeBoxZUp(86, 3.2, 36, 0, -9, 1.2));
    parts.push(makeBoxZUp(86, 3.2, 36, 0, 9, 1.2));
    parts.push(makeBoxZUp(3.2, 21.2, 36, -41.4, 0, 1.2));
    parts.push(makeBoxZUp(3.2, 21.2, 36, 41.4, 0, 1.2));
  } else if (type === 'vfa_tolerance') {
    name = `Torre VFA + Tolerância AD5X (${params.startValue}→${params.endValue} mm/s)`;
    bandHeightMm = 6;
    unit = 'mm/s';
    label = 'Velocidade VFA';
    parts.push(makeBoxZUp(74, 30, 3.2, 0, 0, 0));
    // VFA stepped resonance wall + clearance pillars
    parts.push(makeBoxZUp(68, 5, 42, 0, 9, 3.2));
    for (let i = 0; i < 5; i++) {
      parts.push(makeCylinderZUp(4.2 - i * 0.15, 4.2 - i * 0.15, 10, 24, -26 + i * 13, -7, 3.2));
    }
  } else {
    // AD5X IFS 4-Color Flush Purge Ladder!
    const sec = params.secondarySlotIndex ?? (((params.slotIndex + 1) % 4) as 0 | 1 | 2 | 3);
    name = `Escada de Purga IFS (C${params.slotIndex + 1}→C${sec + 1})`;
    bandHeightMm = 4;
    unit = 'mm³';
    label = 'Volume de Purga IFS';
    const steps = 6;
    parts.push(makeBoxZUp(56, 22, 2.0, 0, 0, 0));
    for (let i = 0; i < steps; i++) {
      const z0 = 2.0 + i * bandHeightMm;
      parts.push(makeBoxZUp(52 - i * 2, 18, bandHeightMm, 0, 0, z0));
      colorBands.push({
        id: `flush_a_${i}`,
        minZ: z0,
        maxZ: z0 + bandHeightMm * 0.45,
        slotIndex: params.slotIndex,
      });
      colorBands.push({
        id: `flush_b_${i}`,
        minZ: z0 + bandHeightMm * 0.45,
        maxZ: z0 + bandHeightMm,
        slotIndex: sec,
      });
    }
  }

  const merged = mergeBufferGeometries(parts);
  const { geometry, dimensions, triangleCount } = normalizeToPrinterZUp(merged);
  merged.dispose();

  const calibrationMeta: CalibrationMeta = {
    type,
    startValue: params.startValue,
    endValue: params.endValue,
    stepValue: params.stepValue,
    bandHeightMm,
    slotIndex: params.slotIndex,
    secondarySlotIndex: params.secondarySlotIndex,
    unit,
    label,
  };

  return {
    id: `calib_${type}_${Date.now()}`,
    name,
    geometry,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    slotIndex: params.slotIndex,
    colorBands,
    visible: true,
    isCalibration: true,
    calibrationMeta,
    dimensions,
    triangleCount,
  };
}

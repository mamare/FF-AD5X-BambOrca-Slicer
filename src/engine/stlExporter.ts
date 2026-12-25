import * as THREE from 'three';
import { AD5X_SPECS } from '../data/ad5xPresets';
import type { SceneModel } from '../types/slicer';
import { normalizeToPrinterZUp } from './meshLoader';

/**
 * Exports all visible SceneModels (with position, rotation, scale applied in bed coordinates)
 * into a single binary STL Uint8Array ready for OrcaSlicer CLI or GUI handoff.
 */
export function exportModelsToBinarySTL(models: SceneModel[]): Uint8Array {
  const visible = models.filter((m) => m.visible);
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
    const pos = new THREE.Vector3(model.position[0], model.position[1], model.position[2]);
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

/**
 * Splits a model horizontally at `cutZ` (in model height mm) into two separate printable geometries (Bottom & Top).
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

  const localCutZ = cutZ / Math.max(0.01, model.scale[2]);

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const z0 = posAttr.getZ(i0);
    const z1 = posAttr.getZ(i0 + 1);
    const z2 = posAttr.getZ(i0 + 2);
    const avgZ = (z0 + z1 + z2) / 3;

    const target = avgZ <= localCutZ ? bottomVerts : topVerts;
    for (let k = 0; k < 3; k++) {
      target.push(posAttr.getX(i0 + k), posAttr.getY(i0 + k), posAttr.getZ(i0 + k));
    }
  }

  if (bottomVerts.length < 9 || topVerts.length < 9) {
    return null;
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

  const bottom: SceneModel = {
    ...model,
    id: `${model.id}_bot_${Date.now()}`,
    name: `${model.name} (Base)`,
    geometry: normBottom.geometry,
    dimensions: normBottom.dimensions,
    triangleCount: normBottom.triangleCount,
    position: [Math.max(-90, model.position[0] - shiftX * 0.5), model.position[1], 0],
    colorBands: [],
    faceSlotMap: undefined,
  };

  const top: SceneModel = {
    ...model,
    id: `${model.id}_top_${Date.now() + 1}`,
    name: `${model.name} (Topo)`,
    geometry: normTop.geometry,
    dimensions: normTop.dimensions,
    triangleCount: normTop.triangleCount,
    position: [Math.min(90, model.position[0] + shiftX * 0.5), model.position[1], 0],
    colorBands: [],
    faceSlotMap: undefined,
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

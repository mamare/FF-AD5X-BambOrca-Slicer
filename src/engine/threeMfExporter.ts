import JSZip from 'jszip';
import * as THREE from 'three';
import type { IfsSlot, SceneModel } from '../types/slicer';

/**
 * Exact Bambu Studio / OrcaSlicer `paint_color` leaf nibble encoding for unsplit triangles:
 * - Slot 1 (toolIndex 0): "4"  (0b0100 -> leaf, state 1)
 * - Slot 2 (toolIndex 1): "8"  (0b1000 -> leaf, state 2)
 * - Slot 3 (toolIndex 2): "0C" (0b1100 escape -> next nibble 0 + 3 = 3)
 * - Slot 4 (toolIndex 3): "1C" (0b1100 escape -> next nibble 1 + 3 = 4)
 */
export function encodeOrcaPaintColor(toolIndex: 0 | 1 | 2 | 3): string {
  switch (toolIndex) {
    case 0:
      return '4';
    case 1:
      return '8';
    case 2:
      return '0C';
    case 3:
      return '1C';
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Checks whether the plate has any multi-color assignments (face painting, AI segmentation, Z bands,
 * or multiple objects using different IFS slots).
 */
export function plateHasMulticolorPainting(models: SceneModel[]): boolean {
  const visible = models.filter((m) => m.visible);
  if (visible.length === 0) return false;
  const distinctSlots = new Set<number>(visible.map((m) => m.slotIndex));
  if (distinctSlots.size > 1) return true;
  return visible.some(
    (m) =>
      (m.faceSlotMap && Object.keys(m.faceSlotMap).length > 0) ||
      (m.colorBands && m.colorBands.length > 0) ||
      m.slotIndex !== 0
  );
}

/**
 * Exports all visible SceneModels into an authentic Bambu/Orca-compatible multi-color `.3mf`
 * containing:
 * - Per-triangle `paint_color` attributes (`"4"`, `"8"`, `"0C"`, `"1C"`) for AI-segmented / 3D-painted faces & Z-bands
 * - `Metadata/model_settings.config` mapping every object to its base IFS extruder (`1..4`)
 * Ready to be sliced directly by the embedded autonomous `orca-slicer.exe` C++ engine!
 */
export async function exportModelsToMulticolor3MF(
  models: SceneModel[],
  _slots: IfsSlot[]
): Promise<Uint8Array> {
  const visible = models.filter((m) => m.visible);
  const zip = new JSZip();

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  <Default Extension="config" ContentType="text/xml"/>
</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`
  );

  const objectXmlChunks: string[] = [];
  const buildItems: string[] = [];
  const settingsObjects: string[] = [];
  const plateInstances: string[] = [];

  const v = new THREE.Vector3();

  visible.forEach((model, idx) => {
    const objectId = idx + 1;
    const posAttr = model.geometry.attributes.position;
    const triCount = Math.floor(posAttr.count / 3);

    const matrix = new THREE.Matrix4();
    const quat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(model.rotation[0]),
        THREE.MathUtils.degToRad(model.rotation[1]),
        THREE.MathUtils.degToRad(model.rotation[2]),
        'XYZ'
      )
    );
    // Shift from centered (-110..110) bed coords to AD5X 0..220 bed coords
    const pos = new THREE.Vector3(model.position[0] + 110, model.position[1] + 110, model.position[2]);
    const scl = new THREE.Vector3(model.scale[0], model.scale[1], model.scale[2]);
    matrix.compose(pos, quat, scl);

    // Pre-pass: ensure rotated models never sink below Z = 0 in OrcaSlicer
    let minWorldZ = Infinity;
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(matrix);
      if (v.z < minWorldZ) minWorldZ = v.z;
    }
    const liftZ = minWorldZ < 0 ? -minWorldZ : 0;

    // Deduplicate vertices for compact, valid 3MF mesh
    const vertMap = new Map<string, number>();
    const verticesXml: string[] = [];
    const trianglesXml: string[] = [];
    let vertCount = 0;

    const getVertIndex = (x: number, y: number, z: number): number => {
      const rx = Number(x.toFixed(4));
      const ry = Number(y.toFixed(4));
      const rz = Number(z.toFixed(4));
      const key = `${rx}|${ry}|${rz}`;
      const existing = vertMap.get(key);
      if (existing !== undefined) return existing;
      const id = vertCount++;
      vertMap.set(key, id);
      verticesXml.push(`          <vertex x="${rx}" y="${ry}" z="${rz}"/>`);
      return id;
    };

    const faceMap = model.faceSlotMap;
    const bands = model.colorBands;

    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3;
      const triVerts: [number, number, number] = [0, 0, 0];
      let zAvgWorld = 0;
      for (let k = 0; k < 3; k++) {
        v.fromBufferAttribute(posAttr, i0 + k).applyMatrix4(matrix);
        const wz = v.z + liftZ;
        zAvgWorld += wz;
        triVerts[k] = getVertIndex(v.x, v.y, wz);
      }
      zAvgWorld /= 3;

      let triSlot: 0 | 1 | 2 | 3 = model.slotIndex;
      if (faceMap && faceMap[t] !== undefined) {
        triSlot = faceMap[t];
      } else if (bands.length > 0) {
        const hitBand = bands.find((b) => zAvgWorld >= b.minZ && zAvgWorld <= b.maxZ);
        if (hitBand) triSlot = hitBand.slotIndex;
      }

      trianglesXml.push(
        `          <triangle v1="${triVerts[0]}" v2="${triVerts[1]}" v3="${triVerts[2]}" paint_color="${encodeOrcaPaintColor(triSlot)}"/>`
      );
    }

    objectXmlChunks.push(`    <object id="${objectId}" name="${escapeXml(model.name)}" type="model">
      <mesh>
        <vertices>
${verticesXml.join('\n')}
        </vertices>
        <triangles>
${trianglesXml.join('\n')}
        </triangles>
      </mesh>
    </object>`);

    buildItems.push(`    <item objectid="${objectId}" printable="1"/>`);

    settingsObjects.push(`  <object id="${objectId}">
    <metadata key="name" value="${escapeXml(model.name)}"/>
    <metadata key="extruder" value="${model.slotIndex + 1}"/>
    <part id="1" subtype="normal_part">
      <metadata key="name" value="${escapeXml(model.name)}"/>
      <metadata key="extruder" value="${model.slotIndex + 1}"/>
    </part>
  </object>`);

    plateInstances.push(`    <model_instance>
      <metadata key="object_id" value="${objectId}"/>
      <metadata key="instance_id" value="0"/>
    </model_instance>`);
  });

  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">
  <metadata name="Application">BambuStudio-2.3.4</metadata>
  <metadata name="BambuStudio:3mfVersion">1</metadata>
  <metadata name="slic3rpe:MmPaintingVersion">1</metadata>
  <resources>
${objectXmlChunks.join('\n')}
  </resources>
  <build>
${buildItems.join('\n')}
  </build>
</model>`;

  const modelSettingsXml = `<?xml version="1.0" encoding="UTF-8"?>
<config>
${settingsObjects.join('\n')}
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value="AD5X Plate 1"/>
${plateInstances.join('\n')}
  </plate>
</config>`;

  zip.file('3D/3dmodel.model', modelXml);
  zip.file('Metadata/model_settings.config', modelSettingsXml);

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

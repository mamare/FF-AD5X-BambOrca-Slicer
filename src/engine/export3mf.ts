import JSZip from 'jszip';
import { buildOrcaProfileBundle } from '../data/ad5xPresets';
import type { FirmwareMode, FlushSettings, IfsSlot, NozzleSize, ProcessSettings, SliceResult } from '../types/slicer';

function renderPlateThumbnailPng(result: SliceResult, slots: IfsSlot[]): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      resolve(new Uint8Array());
      return;
    }

    // Dark textured AD5X bed preview thumbnail
    ctx.fillStyle = '#181b20';
    ctx.fillRect(0, 0, 256, 256);

    ctx.strokeStyle = '#2a2f38';
    ctx.lineWidth = 1;
    for (let i = 16; i < 240; i += 22) {
      ctx.beginPath();
      ctx.moveTo(i, 16);
      ctx.lineTo(i, 240);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(16, i);
      ctx.lineTo(240, i);
      ctx.stroke();
    }

    ctx.strokeStyle = '#00b36b';
    ctx.lineWidth = 2;
    ctx.strokeRect(16, 16, 224, 224);

    // Project top/middle sliced segments
    const sampleStep = Math.max(1, Math.floor(result.layers.length / 25));
    for (let li = 0; li < result.layers.length; li += sampleStep) {
      const layer = result.layers[li];
      for (const seg of layer.segments) {
        if (seg.lineType !== 'outer_wall' && seg.lineType !== 'prime_tower') continue;
        ctx.strokeStyle = slots[seg.slotIndex]?.colorHex ?? '#00b36b';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(16 + (seg.x1 / 220) * 224, 240 - (seg.y1 / 220) * 224);
        ctx.lineTo(16 + (seg.x2 / 220) * 224, 240 - (seg.y2 / 220) * 224);
        ctx.stroke();
      }
    }

    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 11px monospace';
    ctx.fillText('FF-AD5X BambOrca', 22, 32);

    canvas.toBlob(async (blob) => {
      if (!blob) {
        resolve(new Uint8Array());
        return;
      }
      const buf = await blob.arrayBuffer();
      resolve(new Uint8Array(buf));
    }, 'image/png');
  });
}

/**
 * Packages a sliced job as an authentic Flashforge AD5X `.gcode.3mf` archive.
 * Includes Metadata/plate_1.gcode, Metadata/slice_info.config (for Stock touchscreen IFS channel remapping!),
 * Metadata/project_settings.config, and Metadata/plate_1.png thumbnail.
 */
export async function buildAD5XGcode3mf(options: {
  result: SliceResult;
  slots: IfsSlot[];
  process: ProcessSettings;
  flush: FlushSettings;
  nozzleSize: NozzleSize;
  firmwareMode: FirmwareMode;
  jobName: string;
}): Promise<Uint8Array> {
  const { result, slots, process, flush, nozzleSize, firmwareMode, jobName } = options;
  const zip = new JSZip();

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
  <Default Extension="gcode" ContentType="text/x.gcode" />
  <Default Extension="config" ContentType="text/xml" />
  <Default Extension="png" ContentType="image/png" />
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
  <Relationship Target="/Metadata/plate_1.png" Id="rel-2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" />
</Relationships>`;

  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Application">FF-AD5X BambOrca Slicer 1.0.0</metadata>
  <metadata name="Title">${jobName}</metadata>
  <resources />
  <build />
</model>`;

  const filamentEntries = result.usedSlots
    .map((slotIdx) => {
      const s = slots[slotIdx];
      return `    <filament id="${slotIdx + 1}" tray_info_idx="AD5X_IFS_${slotIdx + 1}" type="${s.material}" color="${s.colorHex}" used_m="${(
        result.perSlotGrams[slotIdx] / 2.98
      ).toFixed(2)}" used_g="${result.perSlotGrams[slotIdx].toFixed(2)}" />`;
    })
    .join('\n');

  const sliceInfoXml = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <header>
    <header_item key="X-BBL-Client-Type" value="slicer" />
    <header_item key="X-BBL-Client-Version" value="01.00.00.00" />
  </header>
  <plate>
    <metadata key="index" value="1" />
    <metadata key="printer_model_id" value="Flashforge AD5X" />
    <metadata key="nozzle_diameters" value="${nozzleSize}" />
    <metadata key="prediction" value="${result.estimatedTimeSeconds}" />
    <metadata key="weight" value="${result.totalWeightGrams.toFixed(2)}" />
    <metadata key="gcode_file" value="Metadata/plate_1.gcode" />
    <metadata key="thumbnail_file" value="Metadata/plate_1.png" />
    <metadata key="ifs_enabled" value="${result.usedSlots.length > 1 ? 'true' : 'false'}" />
${filamentEntries}
  </plate>
</config>`;

  const projectSettings = buildOrcaProfileBundle(nozzleSize, firmwareMode, process, slots, flush);
  const thumbBytes = await renderPlateThumbnailPng(result, slots);

  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', relsXml);
  zip.file('3D/3dmodel.model', modelXml);
  zip.file('Metadata/plate_1.gcode', result.gcode);
  zip.file('Metadata/slice_info.config', sliceInfoXml);
  zip.file('Metadata/project_settings.config', JSON.stringify(projectSettings, null, 2));
  if (thumbBytes.length > 0) {
    zip.file('Metadata/plate_1.png', thumbBytes);
  }

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export async function triggerDesktopOrBrowserDownload(options: {
  fileName: string;
  data: Uint8Array | string;
  filters: Array<{ name: string; extensions: string[] }>;
}): Promise<{ saved: boolean; filePath?: string }> {
  if (window.electronAPI?.saveFileDialog) {
    return window.electronAPI.saveFileDialog({
      defaultPath: options.fileName,
      filters: options.filters,
      data: options.data,
    });
  }

  // Fallback for Vite browser dev preview
  const blobPart: BlobPart =
    typeof options.data === 'string'
      ? options.data
      : new Uint8Array(options.data).buffer;
  const blob = new Blob([blobPart], {
    type: typeof options.data === 'string' ? 'text/plain;charset=utf-8' : 'application/octet-stream',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = options.fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { saved: true, filePath: options.fileName };
}

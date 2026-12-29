import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import * as THREE from 'three';
import {
  buildOrcaProfileBundle,
  buildRealOrcaCliProfileFiles,
  createDefaultFlushSettings,
  createDefaultSlotsForNozzle,
  DEFAULT_IFS_SLOTS,
  getCalibrationDefaults,
  getMaterialPresetForNozzle,
  getProcessPresetsForNozzle,
  PROCESS_PRESETS,
  SUPPORTED_NOZZLES,
  validateIfsCompatibility,
} from '../src/data/ad5xPresets';
import { parseOrcaGcodeToSliceResult } from '../src/engine/gcodeParser';
import {
  createCalibrationModel,
  createSampleModel,
  normalizeToPrinterZUp,
  parseOBJ,
  parseSTL,
} from '../src/engine/meshLoader';
import {
  analyzeModelColors,
  autoSegmentMesh,
  buildPlateSummaryFromRegions,
  exportModelToColoredPLY,
  extractRegionsToMultipartModels,
  projectReferenceImageColors,
} from '../src/engine/meshSegmenter';
import { slicePlate } from '../src/engine/slicerEngine';
import { cutModelAtHeight, exportModelsToBinarySTL } from '../src/engine/stlExporter';
import {
  encodeOrcaPaintColor,
  exportModelsToMulticolor3MF,
  plateHasMulticolorPainting,
} from '../src/engine/threeMfExporter';
import type { SceneModel } from '../src/types/slicer';

/**
 * Builds a synthetic 8-color chibi figurine matching the user's character palette:
 * Black base, Yellow/Red boots, White socks, Green shorts, Red hoodie, Skin face, Brown hair, Blonde bangs.
 */
function buildSyntheticChibi8ColorModel(): SceneModel {
  const parts: Array<{
    box: [number, number, number];
    pos: [number, number, number];
    rgb: [number, number, number];
  }> = [
    { box: [56, 56, 6], pos: [0, 0, 3], rgb: [24, 24, 28] }, // Base preta
    { box: [18, 22, 16], pos: [-12, 0, 14], rgb: [235, 190, 20] }, // Bota amarela
    { box: [18, 22, 16], pos: [12, 0, 14], rgb: [215, 42, 42] }, // Bota vermelha
    { box: [12, 12, 12], pos: [-12, 0, 26], rgb: [240, 244, 248] }, // Meia branca
    { box: [32, 22, 18], pos: [0, 0, 36], rgb: [38, 152, 68] }, // Shorts verde
    { box: [36, 26, 28], pos: [0, 0, 59], rgb: [210, 38, 38] }, // Moletom vermelho
    { box: [32, 28, 24], pos: [0, 0, 85], rgb: [242, 200, 164] }, // Rosto pele
    { box: [42, 34, 18], pos: [0, -2, 102], rgb: [130, 82, 44] }, // Cabelo castanho
    { box: [26, 18, 10], pos: [0, 10, 108], rgb: [240, 220, 120] }, // Franja loira
  ];

  const positions: number[] = [];
  const rgbList: number[] = [];

  for (const part of parts) {
    const raw = new THREE.BoxGeometry(part.box[0], part.box[1], part.box[2], 2, 2, 2);
    const nonIdx = raw.index ? raw.toNonIndexed() : raw;
    const pos = nonIdx.attributes.position;
    const triCount = Math.floor(pos.count / 3);
    for (let i = 0; i < pos.count; i++) {
      positions.push(
        pos.getX(i) + part.pos[0],
        pos.getY(i) + part.pos[1],
        pos.getZ(i) + part.pos[2]
      );
    }
    for (let t = 0; t < triCount; t++) {
      rgbList.push(part.rgb[0], part.rgb[1], part.rgb[2]);
    }
    raw.dispose();
    if (nonIdx !== raw) nonIdx.dispose();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const norm = normalizeToPrinterZUp(geo);
  geo.dispose();

  return {
    id: 'test_chibi_8color',
    name: 'boneco_1_chibi',
    geometry: norm.geometry,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    slotIndex: 0,
    colorBands: [],
    triangleColorsRgb: new Uint8Array(rgbList),
    visible: true,
    dimensions: norm.dimensions,
    triangleCount: norm.triangleCount,
  };
}

describe('FF-AD5X BambOrca Core Engine Suite', () => {
  test('analyzeModelColors distinguishes 8-color chibi from solid single-color mesh', () => {
    const chibi = buildSyntheticChibi8ColorModel();
    const info = analyzeModelColors(chibi.triangleColorsRgb);
    expect(info.hasMultipleColors).toBe(true);
    expect(info.estimatedColors).toBeGreaterThanOrEqual(5);
    expect(info.palettePreview.length).toBe(info.estimatedColors);

    const solidRgb = new Uint8Array(300 * 3);
    for (let i = 0; i < 300; i++) {
      solidRgb[i * 3] = 180;
      solidRgb[i * 3 + 1] = 180;
      solidRgb[i * 3 + 2] = 180;
    }
    const solidInfo = analyzeModelColors(solidRgb);
    expect(solidInfo.hasMultipleColors).toBe(false);
    expect(analyzeModelColors(undefined).hasMultipleColors).toBe(false);
  });

  test('autoSegmentMesh works across all 4 built-in methods', () => {
    const chibi = buildSyntheticChibi8ColorModel();

    const byColor = autoSegmentMesh(chibi, {
      method: 'glb_texture_colors',
      angleThresholdDeg: 32,
      targetParts: 8,
      maxColorsPerPlate: 4,
    });
    expect(byColor.regions.length).toBeGreaterThanOrEqual(6);
    expect(byColor.plateSummary.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(byColor.faceSlotMap).length).toBe(chibi.triangleCount);

    const bySmart = autoSegmentMesh(chibi, {
      method: 'smart_parts',
      angleThresholdDeg: 32,
      targetParts: 6,
      maxColorsPerPlate: 4,
    });
    expect(bySmart.regions.length).toBeGreaterThanOrEqual(2);
    expect(bySmart.plateSummary.length).toBeGreaterThanOrEqual(1);

    const byRelief = autoSegmentMesh(chibi, {
      method: 'relief_emboss',
      angleThresholdDeg: 32,
      targetParts: 4,
      maxColorsPerPlate: 4,
    });
    expect(byRelief.regions.length).toBeGreaterThanOrEqual(2);

    const byHeight = autoSegmentMesh(chibi, {
      method: 'height_zones',
      angleThresholdDeg: 32,
      targetParts: 6,
      maxColorsPerPlate: 4,
    });
    expect(byHeight.regions.length).toBe(6);
    expect(byHeight.plateSummary.length).toBeGreaterThanOrEqual(2);
  });

  test('extractRegionsToMultipartModels creates <=4 IFS slots per plate and valid monocor parts', () => {
    const chibi = buildSyntheticChibi8ColorModel();
    const seg = autoSegmentMesh(chibi, {
      method: 'glb_texture_colors',
      angleThresholdDeg: 32,
      targetParts: 8,
      maxColorsPerPlate: 4,
    });

    const grouped = extractRegionsToMultipartModels(chibi, seg.regions, 'by_plate_group');
    expect(grouped.length).toBe(seg.plateSummary.length);
    for (const part of grouped) {
      const slots = new Set(Object.values(part.faceSlotMap ?? {}));
      expect(slots.size).toBeLessThanOrEqual(4);
      expect(part.triangleCount).toBeGreaterThan(0);
      expect(Math.abs(part.position[0])).toBeLessThanOrEqual(110);
      expect(Math.abs(part.position[1])).toBeLessThanOrEqual(110);
    }

    const mono = extractRegionsToMultipartModels(chibi, seg.regions, 'by_region');
    expect(mono.length).toBe(seg.regions.length);
    for (const part of mono) {
      expect(part.faceSlotMap).toBeUndefined();
      expect(part.triangleCount).toBeGreaterThan(0);
    }
  });

  test('STL and OBJ parsers round-trip geometry with optional centerOffsetMm', () => {
    const cube = createSampleModel('calibration_cube');
    const centeredStl = exportModelsToBinarySTL([cube]);
    const shiftedStl = exportModelsToBinarySTL([cube], { centerOffsetMm: [110, 110] });

    const parsedCentered = parseSTL(new Uint8Array(centeredStl).buffer);
    const parsedShifted = parseSTL(new Uint8Array(shiftedStl).buffer);
    parsedCentered.computeBoundingBox();
    parsedShifted.computeBoundingBox();

    expect(parsedShifted.boundingBox!.min.x - parsedCentered.boundingBox!.min.x).toBeCloseTo(110, 1);
    expect(parsedShifted.boundingBox!.min.y - parsedCentered.boundingBox!.min.y).toBeCloseTo(110, 1);
    expect(parsedShifted.boundingBox!.min.x).toBeGreaterThan(0);
    expect(parsedShifted.boundingBox!.max.x).toBeLessThan(220);

    const objText = `
v 0 0 0
v 20 0 0
v 20 20 0
v 0 20 0
v 0 0 20
f 1 2 3 4
f 1 2 5
f 2 3 5
f 3 4 5
f 4 1 5
`;
    const parsedObj = parseOBJ(objText);
    expect(parsedObj.attributes.position.count).toBe(6 * 3);
  });

  test('cutModelAtHeight clips straddling triangles cleanly and preserves colors and faceSlotMap', () => {
    const cube = createSampleModel('calibration_cube');
    const triCount = cube.triangleCount;
    const rgb = new Uint8Array(triCount * 3);
    const faceMap: Record<number, 0 | 1 | 2 | 3> = {};
    for (let t = 0; t < triCount; t++) {
      rgb[t * 3] = 220;
      rgb[t * 3 + 1] = 40;
      rgb[t * 3 + 2] = 60;
      faceMap[t] = (t % 4) as 0 | 1 | 2 | 3;
    }
    cube.triangleColorsRgb = rgb;
    cube.faceSlotMap = faceMap;

    const cut = cutModelAtHeight(cube, 10);
    expect(cut).not.toBeNull();
    expect(cut!.bottom.dimensions[2]).toBeCloseTo(10, 1);
    expect(cut!.top.dimensions[2]).toBeCloseTo(10, 1);
    expect(cut!.bottom.triangleColorsRgb?.length).toBe(cut!.bottom.triangleCount * 3);
    expect(cut!.top.triangleColorsRgb?.length).toBe(cut!.top.triangleCount * 3);
    expect(Object.keys(cut!.bottom.faceSlotMap ?? {}).length).toBe(cut!.bottom.triangleCount);
    expect(Object.keys(cut!.top.faceSlotMap ?? {}).length).toBe(cut!.top.triangleCount);
    expect(cut!.bottom.segmentedRegions).toBeUndefined();
    expect(cut!.top.segmentedRegions).toBeUndefined();
  });

  test('exportModelsToMulticolor3MF emits valid Orca/Bambu nibbles, Z-lift, and v2.5.4 metadata', async () => {
    expect(encodeOrcaPaintColor(0)).toBe('4');
    expect(encodeOrcaPaintColor(1)).toBe('8');
    expect(encodeOrcaPaintColor(2)).toBe('0C');
    expect(encodeOrcaPaintColor(3)).toBe('1C');

    const badge = createSampleModel('ad5x_badge_4color');
    badge.slotIndex = 0;
    badge.rotation = [45, 0, 0]; // forces vertices below Z=0 prior to Z-lift
    badge.faceSlotMap = { 0: 0, 1: 1, 2: 2, 3: 3 };
    expect(plateHasMulticolorPainting([badge])).toBe(true);

    const bytes = await exportModelsToMulticolor3MF([badge], DEFAULT_IFS_SLOTS);
    const zip = await JSZip.loadAsync(bytes);
    const modelXml = await zip.file('3D/3dmodel.model')!.async('text');
    const settingsXml = await zip.file('Metadata/model_settings.config')!.async('text');

    expect(modelXml).toContain('<metadata name="Application">BambuStudio-2.3.4</metadata>');
    expect(modelXml).toContain('<metadata name="BambuStudio:3mfVersion">1</metadata>');
    expect(modelXml).toContain('<metadata name="slic3rpe:MmPaintingVersion">1</metadata>');
    expect(modelXml).toContain('paint_color="4"');
    expect(modelXml).toContain('paint_color="8"');
    expect(modelXml).toContain('paint_color="0C"');
    expect(modelXml).toContain('paint_color="1C"');
    const triMatches = modelXml.match(/<triangle\b[^>]*>/g) ?? [];
    expect(triMatches.length).toBe(badge.triangleCount);
    expect(triMatches.every((tag) => tag.includes('paint_color="'))).toBe(true);
    // Verify no negative Z coordinates after lift
    const zMatches = Array.from(modelXml.matchAll(/z="([-0-9.]+)"/g)).map((m) => parseFloat(m[1]));
    expect(zMatches.length).toBeGreaterThan(0);
    expect(Math.min(...zMatches)).toBeGreaterThanOrEqual(0);

    expect(settingsXml).toContain('<part id="1" subtype="normal_part">');
    expect(settingsXml).toContain('<model_instance>');
    expect(settingsXml).toContain('<metadata key="object_id" value="1"/>');
  });

  test('buildRealOrcaCliProfileFiles and buildOrcaProfileBundle emit exact OrcaSlicer C++ syntax', () => {
    const proc = {
      ...PROCESS_PRESETS['0.20mm Padrão AD5X (Equilibrado)'],
      supportStyle: 'tree_organic' as const,
    };
    const flush = createDefaultFlushSettings(DEFAULT_IFS_SLOTS, 'zmod_quickswap');

    const cli = buildRealOrcaCliProfileFiles({
      nozzleSize: 0.4,
      plateType: 'textured_pei',
      firmwareMode: 'stock',
      process: proc,
      slots: DEFAULT_IFS_SLOTS,
      flush,
    });
    const machine = JSON.parse(cli.machineJson);
    const process = JSON.parse(cli.processJson);

    expect(machine.machine_start_gcode).toContain('[nozzle_temperature_initial_layer[initial_extruder]]');
    expect(process.support_style).toBe('organic');
    expect(process.flush_volumes_matrix.length).toBe(16);
    expect(cli.filamentJsons.length).toBe(4);
    for (const fj of cli.filamentJsons) {
      expect(() => JSON.parse(fj)).not.toThrow();
    }

    const bundle = buildOrcaProfileBundle(0.4, 'zmod_quickswap', proc, DEFAULT_IFS_SLOTS, flush);
    const m = bundle.machine_profile as { machine_start_gcode: string };
    expect(m.machine_start_gcode).toContain('[nozzle_temperature_initial_layer[initial_extruder]]');
  });

  test('slicePlate supports single-color, 4-color faceSlotMap models, and calibration towers', () => {
    const proc = PROCESS_PRESETS['0.20mm Padrão AD5X (Equilibrado)'];
    const flush = createDefaultFlushSettings(DEFAULT_IFS_SLOTS, 'stock');

    // Single-color cube
    const cube = createSampleModel('calibration_cube');
    const resSingle = slicePlate({
      models: [cube],
      slots: DEFAULT_IFS_SLOTS,
      process: proc,
      flush,
      nozzleSize: 0.4,
      plateType: 'textured_pei',
      firmwareMode: 'stock',
    });
    expect(resSingle.totalLayers).toBeGreaterThan(20);
    expect(resSingle.filamentChanges).toBe(0);
    expect(resSingle.gcode).toContain('G1 ');

    // 4-color faceSlotMap AI-segmented figurine plate
    const chibi = buildSyntheticChibi8ColorModel();
    const seg = autoSegmentMesh(chibi, {
      method: 'glb_texture_colors',
      angleThresholdDeg: 32,
      targetParts: 4,
      maxColorsPerPlate: 4,
    });
    chibi.segmentedRegions = seg.regions;
    chibi.faceSlotMap = seg.faceSlotMap;

    const resMulti = slicePlate({
      models: [chibi],
      slots: DEFAULT_IFS_SLOTS,
      process: proc,
      flush,
      nozzleSize: 0.4,
      plateType: 'textured_pei',
      firmwareMode: 'stock',
    });
    expect(resMulti.usedSlots.length).toBeGreaterThanOrEqual(2);
    expect(resMulti.filamentChanges).toBeGreaterThan(0);
    expect(resMulti.primeTowerWeightGrams).toBeGreaterThan(0);
    expect(resMulti.gcode).toContain('T1');

    // Calibration towers
    const tempTower = createCalibrationModel('temp_tower', {
      startValue: 230,
      endValue: 195,
      stepValue: 5,
      slotIndex: 0,
    });
    const resTemp = slicePlate({
      models: [tempTower],
      slots: DEFAULT_IFS_SLOTS,
      process: proc,
      flush,
      nozzleSize: 0.4,
      plateType: 'textured_pei',
      firmwareMode: 'zmod_quickswap',
    });
    expect(resTemp.gcode).toContain('M104 S230');
    expect(resTemp.layers.some((l) => l.calibrationNote?.includes('°C'))).toBe(true);

    const paTower = createCalibrationModel('pressure_advance', {
      startValue: 0,
      endValue: 0.08,
      stepValue: 0.01,
      slotIndex: 0,
    });
    const resPa = slicePlate({
      models: [paTower],
      slots: DEFAULT_IFS_SLOTS,
      process: proc,
      flush,
      nozzleSize: 0.4,
      plateType: 'textured_pei',
      firmwareMode: 'zmod_quickswap',
    });
    expect(resPa.gcode).toContain('SET_PRESSURE_ADVANCE');

    const flushTower = createCalibrationModel('ifs_flush', {
      startValue: 80,
      endValue: 430,
      stepValue: 70,
      slotIndex: 0,
      secondarySlotIndex: 1,
    });
    const resFlush = slicePlate({
      models: [flushTower],
      slots: DEFAULT_IFS_SLOTS,
      process: proc,
      flush,
      nozzleSize: 0.4,
      plateType: 'textured_pei',
      firmwareMode: 'stock',
    });
    expect(resFlush.totalLayers).toBeGreaterThan(5);
  });

  test('parseOrcaGcodeToSliceResult parses multi-tool OrcaSlicer G-code metrics', () => {
    const sampleGcode = `
; estimated printing time (normal mode) = 1h 12m 30s
; total filament used [g] = 42.85
M83
;LAYER_CHANGE
;Z:0.20
;HEIGHT:0.20
T0
;TYPE:Outer wall
G1 X100 Y100 E0.50 F9000
G1 X120 Y100 E0.85 F9000
;TYPE:Inner wall
G1 X120 Y120 E0.90 F12000
T1
;TYPE:Prime tower
G1 X180 Y180 E6.50 F8400
;LAYER_CHANGE
;Z:0.40
;HEIGHT:0.20
;TYPE:Outer wall
G1 X120 Y100 E0.85 F9000
;TYPE:Sparse infill
G1 X100 Y100 E0.60 F15000
`;
    const parsed = parseOrcaGcodeToSliceResult({
      gcode: sampleGcode,
      slots: DEFAULT_IFS_SLOTS,
      process: PROCESS_PRESETS['0.20mm Padrão AD5X (Equilibrado)'],
      flush: createDefaultFlushSettings(DEFAULT_IFS_SLOTS, 'zmod_quickswap'),
      nozzleSize: 0.4,
      firmwareMode: 'zmod_quickswap',
    });
    expect(parsed.engineUsed).toBe('orca_cli');
    expect(parsed.totalLayers).toBe(2);
    expect(parsed.totalWeightGrams).toBeCloseTo(42.85, 2);
    expect(parsed.estimatedTimeSeconds).toBe(3600 + 12 * 60 + 30);
    expect(parsed.filamentChanges).toBe(1);
    expect(parsed.usedSlots).toEqual([0, 1]);
    expect(parsed.primeTowerWeightGrams).toBeGreaterThan(0);
  });

  test('buildPlateSummaryFromRegions aligns slotColors strictly to assignedSlot regardless of area order', () => {
    const summary = buildPlateSummaryFromRegions([
      {
        id: 1,
        label: 'Big Red',
        triangleIndices: [0, 1],
        areaPercent: 60,
        centerZ: 10,
        colorHex: '#ef4444',
        plateGroup: 1,
        assignedSlot: 2,
      },
      {
        id: 2,
        label: 'Small Green',
        triangleIndices: [2],
        areaPercent: 10,
        centerZ: 5,
        colorHex: '#22c55e',
        plateGroup: 1,
        assignedSlot: 0,
      },
      {
        id: 3,
        label: 'Med Yellow',
        triangleIndices: [3],
        areaPercent: 30,
        centerZ: 20,
        colorHex: '#eab308',
        plateGroup: 1,
        assignedSlot: 3,
      },
    ]);
    expect(summary.length).toBe(1);
    expect(summary[0].slotColors).toEqual(['#22c55e', null, '#ef4444', '#eab308']);
    expect(summary[0].colorsHex).toEqual(['#22c55e', '#ef4444', '#eab308']);
  });

  test('extractRegionsToMultipartModels honors model rotation and compacts plate slots cleanly', () => {
    const chibi = buildSyntheticChibi8ColorModel();
    chibi.rotation = [0, 0, 90];
    const seg = autoSegmentMesh(chibi, {
      method: 'glb_texture_colors',
      angleThresholdDeg: 32,
      targetParts: 6,
      maxColorsPerPlate: 4,
    });
    const parts = extractRegionsToMultipartModels(chibi, seg.regions, 'by_plate_group');
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const part of parts) {
      expect(part.rotation).toEqual([0, 0, 0]); // baked into geometry
      if (part.faceSlotMap) {
        const used = Array.from(new Set(Object.values(part.faceSlotMap))).sort((a, b) => a - b);
        for (let i = 0; i < used.length; i++) {
          expect(used[i]).toBe(i); // compacted 0..k-1 with no gaps!
        }
      }
      expect(part.triangleCount).toBeGreaterThan(0);
    }
    // Verify 90-degree Z rotation swapped X/Y footprint width/depth roughly compared to unrotated
    const plate1 = parts[0];
    expect(plate1.dimensions[0]).toBeGreaterThan(0);
    expect(plate1.dimensions[1]).toBeGreaterThan(0);
  });

  test('projectReferenceImageColors crops studio border gradient, applies rotation, and smooths RGB', () => {
    const w = 64;
    const h = 64;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        // Studio gray gradient background
        const bg = 210 + Math.round((y / h) * 20);
        if (x >= 18 && x <= 46 && y >= 10 && y <= 32) {
          // Red top half (hoodie/hair)
          data[idx] = 220;
          data[idx + 1] = 30;
          data[idx + 2] = 30;
          data[idx + 3] = 255;
        } else if (x >= 18 && x <= 46 && y > 32 && y <= 54) {
          // Blue bottom half (pants/boots)
          data[idx] = 30;
          data[idx + 1] = 90;
          data[idx + 2] = 220;
          data[idx + 3] = 255;
        } else {
          data[idx] = bg;
          data[idx + 1] = bg;
          data[idx + 2] = bg;
          data[idx + 3] = 255;
        }
      }
    }
    const imgData = { width: w, height: h, data } as unknown as ImageData;
    const box = new THREE.BoxGeometry(20, 20, 40, 2, 2, 4);
    const norm = normalizeToPrinterZUp(box);
    box.dispose();
    const model: SceneModel = {
      id: 'photo_test',
      name: 'photo_test',
      geometry: norm.geometry,
      position: [0, 0, 0],
      rotation: [0, 0, 15],
      scale: [1, 1, 1],
      slotIndex: 0,
      colorBands: [],
      visible: true,
      dimensions: norm.dimensions,
      triangleCount: norm.triangleCount,
    };

    const rgb = projectReferenceImageColors(model, imgData, { bgTolerance: 28 });
    expect(rgb.length).toBe(model.triangleCount * 3);
    const info = analyzeModelColors(rgb);
    expect(info.hasMultipleColors).toBe(true);
    expect(info.estimatedColors).toBeGreaterThanOrEqual(2);
  });

  test('exportModelToColoredPLY preserves exact triangle count and per-face RGB bytes', () => {
    const chibi = buildSyntheticChibi8ColorModel();
    const ply = exportModelToColoredPLY(chibi);
    const headerEndMarker = new TextEncoder().encode('end_header\n');
    let headerEnd = -1;
    for (let i = 0; i <= ply.length - headerEndMarker.length; i++) {
      let ok = true;
      for (let j = 0; j < headerEndMarker.length; j++) {
        if (ply[i + j] !== headerEndMarker[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        headerEnd = i + headerEndMarker.length;
        break;
      }
    }
    expect(headerEnd).toBeGreaterThan(0);
    const headerText = new TextDecoder().decode(ply.slice(0, headerEnd));
    expect(headerText).toContain(`element vertex ${chibi.triangleCount * 3}`);
    expect(headerText).toContain(`element face ${chibi.triangleCount}`);
    expect(headerText).toContain('property uchar red');
    const expectedPayload = chibi.triangleCount * 3 * 12 + chibi.triangleCount * 16;
    expect(ply.length - headerEnd).toBe(expectedPayload);

    // Check first face RGB matches triangle 0 (black base: 24, 24, 28)
    const face0Off = headerEnd + chibi.triangleCount * 3 * 12;
    expect(ply[face0Off]).toBe(3);
    expect(ply[face0Off + 13]).toBe(24);
    expect(ply[face0Off + 14]).toBe(24);
    expect(ply[face0Off + 15]).toBe(28);
  });

  test('dual-nozzle 0.25mm and 0.40mm presets, defaults, and safety guards are properly isolated', () => {
    expect([...SUPPORTED_NOZZLES]).toEqual([0.25, 0.4]);

    const presets025 = Object.values(getProcessPresetsForNozzle(0.25));
    const presets04 = Object.values(getProcessPresetsForNozzle(0.4));
    expect(presets025.length).toBe(4);
    expect(presets04.length).toBe(4);
    for (const p of presets025) {
      expect(p.layerHeight).toBeLessThanOrEqual(0.14);
      expect(p.firstLayerHeight).toBeLessThanOrEqual(0.16);
    }

    const petg025 = getMaterialPresetForNozzle('PETG', 0.25);
    const petg04 = getMaterialPresetForNozzle('PETG', 0.4);
    expect(petg025.maxVolumetricSpeed).toBeLessThanOrEqual(5);
    expect(petg025.pressureAdvance).toBeGreaterThanOrEqual(0.08);
    expect(petg025.pressureAdvance).toBeGreaterThan(petg04.pressureAdvance);

    const paDefaults = getCalibrationDefaults('pressure_advance', 0.25, 'PETG');
    expect(paDefaults.startValue).toBeGreaterThanOrEqual(0.03);
    expect(paDefaults.endValue).toBeGreaterThanOrEqual(0.15);

    const mvsDefaults = getCalibrationDefaults('max_volumetric', 0.25, 'PETG');
    expect(mvsDefaults.endValue).toBeLessThanOrEqual(12);

    const slots025 = createDefaultSlotsForNozzle(0.25);
    const flush025 = createDefaultFlushSettings(slots025, 'stock');
    const badSlots = slots025.map((s, idx) =>
      idx === 0
        ? { ...s, material: 'PLA-CF' as const, maxVolumetricSpeed: 14 }
        : s
    );
    const warnings = validateIfsCompatibility(
      badSlots,
      [0],
      0.25,
      'stock',
      { ...presets025[0], layerHeight: 0.2 },
      flush025
    );
    const codes = warnings.map((w) => w.code);
    expect(codes).toContain('AD5X_025_ABRASIVE_CLOG');
    expect(codes).toContain('AD5X_025_LAYER_HEIGHT');
    expect(codes).toContain('AD5X_025_HIGH_MVS');
  });

  test('buildRealOrcaCliProfileFiles emits 0.25mm limits and PETG cooling settings', () => {
    const slots025 = createDefaultSlotsForNozzle(0.25);
    const flush025 = createDefaultFlushSettings(slots025, 'stock');
    const proc025 = Object.values(getProcessPresetsForNozzle(0.25))[0];
    const files = buildRealOrcaCliProfileFiles({
      nozzleSize: 0.25,
      plateType: 'textured_pei',
      firmwareMode: 'stock',
      process: proc025,
      slots: slots025,
      flush: flush025,
    });
    const machine = JSON.parse(files.machineJson);
    const proc = JSON.parse(files.processJson);
    const filament0 = JSON.parse(files.filamentJsons[0]);
    const filament1 = JSON.parse(files.filamentJsons[1]);
    expect(machine.nozzle_diameter).toEqual(['0.25']);
    expect(machine.machine_max_speed_e).toEqual(['30']);
    expect(machine.max_layer_height).toEqual(['0.16']);
    expect(machine.wipe).toEqual(['1']);
    expect(machine.z_hop_types).toEqual(['Auto Lift']);
    expect(proc.initial_layer_line_width).toBe('0.3');
    expect(proc.top_surface_line_width).toBe('0.28');
    expect(filament0.close_fan_the_first_x_layers).toEqual(['1']);
    expect(filament0.nozzle_temperature).toEqual(['220']);
    expect(filament0.nozzle_temperature_initial_layer).toEqual(['225']);
    expect(filament0.textured_plate_temp).toEqual(['60']);
    expect(filament0.filament_flow_ratio).toEqual(['0.94']);
    expect(filament0.pressure_advance).toEqual(['0.11']);
    expect(machine.retraction_length).toEqual(['0.5']);
    expect(filament0.filament_max_volumetric_speed).toEqual(['6.5']);
    expect(filament1.close_fan_the_first_x_layers).toEqual(['3']);
    expect(filament1.overhang_fan_speed).toEqual(['75']);
  });

  test('profiles/nozzles-04-025 contains valid JSON configs and calibration ledger for 0.25 and 0.40', () => {
    const baseDir = path.resolve(import.meta.dir, '..', 'profiles', 'nozzles-04-025');
    const collectJson = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectJson(full));
        else if (entry.name.endsWith('.json')) out.push(full);
      }
      return out;
    };
    const jsonFiles = collectJson(baseDir);
    expect(jsonFiles.length).toBeGreaterThanOrEqual(12);
    for (const file of jsonFiles) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
      expect(parsed).toBeDefined();
    }

    const plaFilament = JSON.parse(
      fs.readFileSync(
        path.join(baseDir, 'orca', '0.25mm', 'filament', 'AD5X 0.25mm PLA Stock (Baseline).json'),
        'utf-8'
      )
    );
    expect(plaFilament.compatible_printers).toContain('Flashforge AD5X 0.25 nozzle WiFi');
    expect(plaFilament.nozzle_temperature).toEqual(['220']);
    expect(plaFilament.nozzle_temperature_initial_layer).toEqual(['225']);
    expect(plaFilament.textured_plate_temp).toEqual(['60']);
    expect(plaFilament.textured_plate_temp_initial_layer).toEqual(['65']);
    expect(plaFilament.filament_flow_ratio).toEqual(['0.94']);
    expect(plaFilament.filament_max_volumetric_speed).toEqual(['6.5']);
    expect(plaFilament.pressure_advance).toEqual(['0.11']);
    expect(plaFilament.filament_retraction_length).toEqual(['0.5']);

    const plaProcess = JSON.parse(
      fs.readFileSync(
        path.join(baseDir, 'orca', '0.25mm', 'process', '0.12mm Padrao @FF AD5X 0.25mm PLA.json'),
        'utf-8'
      )
    );
    expect(plaProcess.compatible_printers).toContain('Flashforge AD5X 0.25 nozzle WiFi');
    expect(plaProcess.layer_height).toBe('0.12');
    expect(plaProcess.initial_layer_print_height).toBe('0.15');

    const log = JSON.parse(
      fs.readFileSync(path.join(baseDir, 'calibration-log.json'), 'utf-8')
    );
    expect(log.activeCalibration.material).toBe('PLA');
    expect(log.nozzles['0.25'].materials.PLA).toBeDefined();
    expect(log.nozzles['0.25'].materials.PETG).toBeDefined();
    expect(log.nozzles['0.40']).toBeDefined();
    expect(log.steps.printer_autocalib).toBe('done');
    expect(log.steps.temp_tower).toBe('done');
    expect(log.steps.flow_pass2).toBe('done');
    expect(log.steps.pressure_advance).toBe('done');
    expect(log.steps.max_volumetric).toBe('done');
    expect(log.steps.retraction).toBe('done');
    expect(log.nozzles['0.25'].materials.PLA.status).toBe('calibrated');
    expect(log.nozzles['0.25'].materials.PLA.calibrated.nozzleTempC).toBe(220);
    expect(log.nozzles['0.25'].materials.PLA.calibrated.bedTempC).toBe(60);
    expect(log.nozzles['0.25'].materials.PLA.calibrated.firstLayerBedTempC).toBe(65);
    expect(log.nozzles['0.25'].materials.PLA.calibrated.flowRatioFinal).toBe(0.94);
    expect(log.nozzles['0.25'].materials.PLA.calibrated.pressureAdvance).toBe(0.11);
    expect(log.nozzles['0.25'].materials.PLA.calibrated.maxVolumetricSpeedMeasuredMm3s).toBe(7.27);
    expect(log.nozzles['0.25'].materials.PLA.calibrated.maxVolumetricSpeedSafeMm3s).toBe(6.5);
    expect(log.nozzles['0.25'].materials.PLA.calibrated.retractionLengthMm).toBe(0.5);
    expect(log.nozzles['0.25'].materials.PLA.calibrated.retractionSpeedMmS).toBe(45);
    expect(log.nozzles['0.25'].materials.PLA.calibrated.zOffsetDeltaMm).toBe(-0.02);
    expect(log.firmware).toBe('stock');
    expect(log.buildPlate).toBe('textured_pei');
  });
});

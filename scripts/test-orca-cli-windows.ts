import fs from 'fs';
import path from 'path';
import {
  buildRealOrcaCliProfileFiles,
  createDefaultFlushSettings,
  DEFAULT_IFS_SLOTS,
  PROCESS_PRESETS,
} from '../src/data/ad5xPresets';
import { parseOrcaGcodeToSliceResult } from '../src/engine/gcodeParser';
import { createSampleModel } from '../src/engine/meshLoader';
import { exportModelsToBinarySTL } from '../src/engine/stlExporter';
import { exportModelsToMulticolor3MF } from '../src/engine/threeMfExporter';
import { detectOrcaCli, sliceWithOrcaCli } from '../electron/orcaEngine';

async function main() {
  const exePath = path.resolve(process.cwd(), 'vendor', 'orca-engine', 'orca-slicer.exe');
  if (!fs.existsSync(exePath)) {
    throw new Error(`Embedded OrcaSlicer binary not found at: ${exePath}`);
  }

  console.log('[ORCA-SMOKE] Detecting embedded OrcaSlicer C++ engine...');
  const status = await detectOrcaCli();
  if (!status.detected || !status.bundled) {
    throw new Error(`detectOrcaCli failed to detect bundled engine: ${JSON.stringify(status)}`);
  }
  console.log(`[ORCA-SMOKE] Detected: ${status.engineLabel} at ${status.executablePath}`);

  const processSettings = PROCESS_PRESETS['0.20mm Padrão AD5X (Equilibrado)'];
  const slots = DEFAULT_IFS_SLOTS;

  // Test 1: Single-color STL (Stock mode)
  console.log('[ORCA-SMOKE] Test 1: Single-color Calibration Cube STL (Stock IFS)...');
  const cube = createSampleModel('calibration_cube');
  const cubeStl = exportModelsToBinarySTL([cube], { centerOffsetMm: [110, 110] });
  const stockFlush = createDefaultFlushSettings(slots, 'stock');
  const stockProfiles = buildRealOrcaCliProfileFiles({
    nozzleSize: 0.4,
    plateType: 'textured_pei',
    firmwareMode: 'stock',
    process: processSettings,
    slots,
    flush: stockFlush,
  });

  const cubeRes = await sliceWithOrcaCli({
    executablePath: exePath,
    modelBytes: cubeStl,
    modelFileName: 'calibration_cube.stl',
    machineJson: stockProfiles.machineJson,
    processJson: stockProfiles.processJson,
    filamentJsons: [stockProfiles.filamentJsons[0]],
    filamentColors: [stockProfiles.filamentColors[0]],
    bedTypeName: stockProfiles.bedTypeName,
  });

  if (!cubeRes.ok || !cubeRes.gcode) {
    throw new Error(`Single-color STL slice FAILED: ${cubeRes.error}\nstdout: ${cubeRes.stdout?.slice(-500)}`);
  }
  const cubeLines = cubeRes.gcode.split(/\r?\n/).length;
  if (cubeLines < 50) {
    throw new Error(`Single-color G-code unexpectedly short (${cubeLines} lines)`);
  }
  const cubeParsed = parseOrcaGcodeToSliceResult({
    gcode: cubeRes.gcode,
    orca3mfBytes: cubeRes.threeMfBytes,
    slots,
    process: processSettings,
    flush: stockFlush,
    nozzleSize: 0.4,
    firmwareMode: 'stock',
  });
  console.log(
    `[ORCA-SMOKE] Test 1 PASS: ${cubeLines} G-code lines, ${cubeParsed.totalLayers} layers, ${cubeParsed.totalWeightGrams}g`
  );

  // Test 2: 4-color painted AD5X badge .3mf (Z-Mod QuickSwap mode)
  console.log('[ORCA-SMOKE] Test 2: 4-Color Painted AD5X Badge .3mf (Z-Mod QuickSwap)...');
  const badge = createSampleModel('ad5x_badge_4color');
  const badge3mf = await exportModelsToMulticolor3MF([badge], slots);
  const zmodFlush = createDefaultFlushSettings(slots, 'zmod_quickswap');
  const zmodProfiles = buildRealOrcaCliProfileFiles({
    nozzleSize: 0.4,
    plateType: 'textured_pei',
    firmwareMode: 'zmod_quickswap',
    process: processSettings,
    slots,
    flush: zmodFlush,
  });

  const badgeRes = await sliceWithOrcaCli({
    executablePath: exePath,
    modelBytes: badge3mf,
    modelFileName: 'ad5x_badge_4color.3mf',
    machineJson: zmodProfiles.machineJson,
    processJson: zmodProfiles.processJson,
    filamentJsons: zmodProfiles.filamentJsons,
    filamentColors: zmodProfiles.filamentColors,
    bedTypeName: zmodProfiles.bedTypeName,
  });

  if (!badgeRes.ok || !badgeRes.gcode) {
    throw new Error(`Multicolor 3MF slice FAILED: ${badgeRes.error}\nstdout: ${badgeRes.stdout?.slice(-500)}`);
  }
  const badgeLines = badgeRes.gcode.split(/\r?\n/).length;
  if (badgeLines < 50) {
    throw new Error(`Multicolor G-code unexpectedly short (${badgeLines} lines)`);
  }
  const badgeParsed = parseOrcaGcodeToSliceResult({
    gcode: badgeRes.gcode,
    orca3mfBytes: badgeRes.threeMfBytes,
    slots,
    process: processSettings,
    flush: zmodFlush,
    nozzleSize: 0.4,
    firmwareMode: 'zmod_quickswap',
  });
  console.log(
    `[ORCA-SMOKE] Test 2 PASS: ${badgeLines} G-code lines, ${badgeParsed.totalLayers} layers, ${badgeParsed.totalWeightGrams}g, usedSlots=${JSON.stringify(badgeParsed.usedSlots)}, changes=${badgeParsed.filamentChanges}`
  );
  if (badgeParsed.usedSlots.length < 2) {
    throw new Error(
      `Expected multicolor 3MF to emit >=2 used tools in OrcaSlicer G-code, got: ${JSON.stringify(badgeParsed.usedSlots)}`
    );
  }
  console.log('[ORCA-SMOKE] ALL REAL WINDOWS ORCA-SLICER v2.5.4 SMOKE TESTS PASSED!');
}

main().catch((err) => {
  console.error('[ORCA-SMOKE] ERROR:', err);
  process.exit(1);
});

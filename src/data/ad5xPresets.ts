import type {
  BuildPlateType,
  CalibrationType,
  FilamentMaterial,
  FirmwareMode,
  FlushSettings,
  IfsSlot,
  NozzleSize,
  ProcessSettings,
  SliceWarning,
} from '../types/slicer';

export const SUPPORTED_NOZZLES: readonly NozzleSize[] = [0.25, 0.4] as const;

export const AD5X_SPECS = {
  model: 'Flashforge AD5X',
  kinematics: 'CoreXY',
  bedX: 220,
  bedY: 220,
  bedZ: 220,
  maxNozzleTemp: 300,
  maxBedTemp: 110,
  maxTravelSpeed: 600,
  maxPrintSpeed: 300,
  maxAcceleration: 20000,
  ifsChannels: 4,
  hasAuxPartFan: false,
  stockSwapTimeSec: 66,
  quickswapTimeSec: 38,
  defaultStockFlushPerSwapMm3: 480,
};

export const MATERIAL_PRESETS: Record<
  FilamentMaterial,
  Omit<IfsSlot, 'slotId' | 'toolIndex' | 'enabled' | 'name' | 'colorHex'>
> = {
  PLA: {
    material: 'PLA',
    nozzleTemp: 215,
    firstLayerNozzleTemp: 220,
    bedTemp: 55,
    flowRatio: 0.98,
    pressureAdvance: 0.036,
    maxVolumetricSpeed: 21,
    retractionLength: 0.8,
    retractionSpeed: 40,
    coolingPercent: 100,
    densityGcm3: 1.24,
    costPerKgBRL: 115,
  },
  'HS-PLA': {
    material: 'HS-PLA',
    nozzleTemp: 220,
    firstLayerNozzleTemp: 225,
    bedTemp: 55,
    flowRatio: 0.98,
    pressureAdvance: 0.032,
    maxVolumetricSpeed: 26,
    retractionLength: 0.7,
    retractionSpeed: 45,
    coolingPercent: 100,
    densityGcm3: 1.24,
    costPerKgBRL: 135,
  },
  'PLA-Silk': {
    material: 'PLA-Silk',
    nozzleTemp: 220,
    firstLayerNozzleTemp: 225,
    bedTemp: 60,
    flowRatio: 0.97,
    pressureAdvance: 0.04,
    maxVolumetricSpeed: 15,
    retractionLength: 0.8,
    retractionSpeed: 35,
    coolingPercent: 100,
    densityGcm3: 1.24,
    costPerKgBRL: 145,
  },
  'PLA-CF': {
    material: 'PLA-CF',
    nozzleTemp: 225,
    firstLayerNozzleTemp: 230,
    bedTemp: 60,
    flowRatio: 0.96,
    pressureAdvance: 0.028,
    maxVolumetricSpeed: 18,
    retractionLength: 0.8,
    retractionSpeed: 40,
    coolingPercent: 100,
    densityGcm3: 1.29,
    costPerKgBRL: 195,
  },
  PETG: {
    material: 'PETG',
    nozzleTemp: 245,
    firstLayerNozzleTemp: 250,
    bedTemp: 75,
    flowRatio: 0.95,
    pressureAdvance: 0.048,
    maxVolumetricSpeed: 16,
    retractionLength: 1.0,
    retractionSpeed: 35,
    coolingPercent: 50,
    densityGcm3: 1.27,
    costPerKgBRL: 125,
  },
  'TPU-64D': {
    material: 'TPU-64D',
    nozzleTemp: 230,
    firstLayerNozzleTemp: 235,
    bedTemp: 50,
    flowRatio: 1.0,
    pressureAdvance: 0.06,
    maxVolumetricSpeed: 8,
    retractionLength: 0.4,
    retractionSpeed: 25,
    coolingPercent: 80,
    densityGcm3: 1.21,
    costPerKgBRL: 180,
  },
  ABS: {
    material: 'ABS',
    nozzleTemp: 265,
    firstLayerNozzleTemp: 270,
    bedTemp: 100,
    flowRatio: 0.94,
    pressureAdvance: 0.038,
    maxVolumetricSpeed: 20,
    retractionLength: 0.8,
    retractionSpeed: 40,
    coolingPercent: 20,
    densityGcm3: 1.04,
    costPerKgBRL: 130,
  },
  ASA: {
    material: 'ASA',
    nozzleTemp: 270,
    firstLayerNozzleTemp: 275,
    bedTemp: 100,
    flowRatio: 0.94,
    pressureAdvance: 0.036,
    maxVolumetricSpeed: 20,
    retractionLength: 0.8,
    retractionSpeed: 40,
    coolingPercent: 20,
    densityGcm3: 1.07,
    costPerKgBRL: 165,
  },
};

export const DEFAULT_IFS_SLOTS: IfsSlot[] = [
  {
    slotId: 1,
    toolIndex: 0,
    enabled: true,
    name: 'HS-PLA Verde Bambu',
    colorHex: '#00b36b',
    ...MATERIAL_PRESETS['HS-PLA'],
  },
  {
    slotId: 2,
    toolIndex: 1,
    enabled: true,
    name: 'HS-PLA Branco Neve',
    colorHex: '#f1f5f9',
    ...MATERIAL_PRESETS['HS-PLA'],
  },
  {
    slotId: 3,
    toolIndex: 2,
    enabled: true,
    name: 'PLA Preto Fosco',
    colorHex: '#1f2329',
    ...MATERIAL_PRESETS.PLA,
  },
  {
    slotId: 4,
    toolIndex: 3,
    enabled: true,
    name: 'PLA Laranja Flash',
    colorHex: '#f97316',
    ...MATERIAL_PRESETS.PLA,
  },
];

export const MATERIAL_PRESETS_025: Record<
  FilamentMaterial,
  Omit<IfsSlot, 'slotId' | 'toolIndex' | 'enabled' | 'name' | 'colorHex'>
> = {
  PLA: {
    ...MATERIAL_PRESETS.PLA,
    nozzleTemp: 220,
    firstLayerNozzleTemp: 225,
    bedTemp: 60,
    flowRatio: 0.94,
    pressureAdvance: 0.11,
    maxVolumetricSpeed: 6.5,
    retractionLength: 0.5,
    retractionSpeed: 45,
  },
  'HS-PLA': {
    ...MATERIAL_PRESETS['HS-PLA'],
    pressureAdvance: 0.08,
    maxVolumetricSpeed: 8.0,
    retractionLength: 0.7,
    retractionSpeed: 45,
  },
  'PLA-Silk': {
    ...MATERIAL_PRESETS['PLA-Silk'],
    pressureAdvance: 0.09,
    maxVolumetricSpeed: 5.0,
    retractionLength: 0.7,
    retractionSpeed: 35,
  },
  'PLA-CF': {
    ...MATERIAL_PRESETS['PLA-CF'],
    pressureAdvance: 0.08,
    maxVolumetricSpeed: 3.5,
    retractionLength: 0.6,
  },
  PETG: {
    ...MATERIAL_PRESETS.PETG,
    nozzleTemp: 245,
    firstLayerNozzleTemp: 250,
    bedTemp: 75,
    flowRatio: 0.96,
    pressureAdvance: 0.10,
    maxVolumetricSpeed: 4.5,
    retractionLength: 0.8,
    retractionSpeed: 40,
    coolingPercent: 35,
    densityGcm3: 1.27,
    costPerKgBRL: 125,
  },
  'TPU-64D': {
    ...MATERIAL_PRESETS['TPU-64D'],
    pressureAdvance: 0.12,
    maxVolumetricSpeed: 2.5,
    retractionLength: 0.3,
    retractionSpeed: 25,
  },
  ABS: {
    ...MATERIAL_PRESETS.ABS,
    pressureAdvance: 0.09,
    maxVolumetricSpeed: 5.5,
    retractionLength: 0.7,
    retractionSpeed: 40,
  },
  ASA: {
    ...MATERIAL_PRESETS.ASA,
    pressureAdvance: 0.09,
    maxVolumetricSpeed: 5.5,
    retractionLength: 0.7,
    retractionSpeed: 40,
  },
};

export function getMaterialPresetForNozzle(
  material: FilamentMaterial,
  nozzleSize: NozzleSize
): Omit<IfsSlot, 'slotId' | 'toolIndex' | 'enabled' | 'name' | 'colorHex'> {
  return nozzleSize === 0.25 ? MATERIAL_PRESETS_025[material] : MATERIAL_PRESETS[material];
}

export function createDefaultSlotsForNozzle(nozzleSize: NozzleSize): IfsSlot[] {
  if (nozzleSize === 0.4) {
    return DEFAULT_IFS_SLOTS.map((slot) => ({ ...slot }));
  }
  return [
    {
      slotId: 1,
      toolIndex: 0,
      enabled: true,
      name: 'PLA 0.25mm (Calibrado)',
      colorHex: '#00b36b',
      ...MATERIAL_PRESETS_025.PLA,
    },
    {
      slotId: 2,
      toolIndex: 1,
      enabled: true,
      name: 'PETG 0.25mm (Próximo)',
      colorHex: '#0ea5e9',
      ...MATERIAL_PRESETS_025.PETG,
    },
    {
      slotId: 3,
      toolIndex: 2,
      enabled: true,
      name: 'HS-PLA Verde Bambu',
      colorHex: '#00b36b',
      ...MATERIAL_PRESETS_025['HS-PLA'],
    },
    {
      slotId: 4,
      toolIndex: 3,
      enabled: true,
      name: 'PLA Preto Fosco',
      colorHex: '#1f2329',
      ...MATERIAL_PRESETS_025.PLA,
    },
  ];
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full || '808080', 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Computes an authentic Bambu/Orca perceptual color transition flush matrix (mm³).
 * Dark -> Light transitions (e.g. Black -> White) require much more flushing than Light -> Dark.
 */
export function computeAutoFlushMatrix(slots: IfsSlot[], firmwareMode: FirmwareMode): number[][] {
  const retractBonus = firmwareMode === 'zmod_quickswap' ? 0.62 : 0.88;
  return slots.map((fromSlot, i) =>
    slots.map((toSlot, j) => {
      if (i === j) return 0;
      const lumFrom = relativeLuminance(fromSlot.colorHex);
      const lumTo = relativeLuminance(toSlot.colorHex);
      const [r1, g1, b1] = hexToRgb(fromSlot.colorHex);
      const [r2, g2, b2] = hexToRgb(toSlot.colorHex);
      const colorDist = Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2) / 441.67;

      let baseMm3 = 160 + colorDist * 220;
      if (lumTo > lumFrom) {
        // Dark -> Light transition bleeds heavily (especially into white/yellow)
        baseMm3 += (lumTo - lumFrom) * 340;
      } else {
        // Light -> Dark covers quickly
        baseMm3 -= (lumFrom - lumTo) * 90;
      }

      const adjusted = Math.round((Math.max(85, Math.min(620, baseMm3)) * retractBonus) / 5) * 5;
      return adjusted;
    })
  );
}

export function createDefaultFlushSettings(slots: IfsSlot[], firmwareMode: FirmwareMode): FlushSettings {
  return {
    matrix: computeAutoFlushMatrix(slots, firmwareMode),
    multiplier: firmwareMode === 'zmod_quickswap' ? 0.65 : 0.8,
    flushIntoInfill: true,
    flushIntoSupport: true,
    flushIntoObject: false,
    retractBeforeCutMm: firmwareMode === 'zmod_quickswap' ? 16 : 0,
    earlyNozzlePark: true,
    enablePrimeTower: true,
    primeTowerWidth: 32,
    primeTowerVolume: 35,
    primeTowerX: 185,
    primeTowerY: 185,
    quickswapParallel: firmwareMode === 'zmod_quickswap',
    ifsFeedSpeedMmMin: firmwareMode === 'zmod_quickswap' ? 2600 : 1200,
  };
}

const PROCESS_PRESETS_04: Record<string, ProcessSettings> = {
  '0.20mm Padrão AD5X (Equilibrado)': {
    presetName: '0.20mm Padrão AD5X (Equilibrado)',
    layerHeight: 0.2,
    firstLayerHeight: 0.24,
    lineWidth: 0.42,
    wallGenerator: 'arachne',
    wallOrder: 'inner/outer',
    preciseWall: true,
    seamPosition: 'aligned',
    seamScarf: 'contour',
    elephantFootCompensation: 0.15,
    xyContourCompensation: 0,
    xyHoleCompensation: 0.05,
    ironingType: 'no_ironing',
    adaptiveLayerHeight: false,
    wallLoops: 3,
    topShellLayers: 4,
    bottomShellLayers: 3,
    topSurfacePattern: 'monotonicline',
    sparseInfillDensity: 15,
    sparseInfillPattern: 'gyroid',
    firstLayerSpeed: 50,
    outerWallSpeed: 160,
    innerWallSpeed: 240,
    sparseInfillSpeed: 270,
    bridgeSpeed: 50,
    travelSpeed: 500,
    overhangSlowdown: true,
    overhangSpeed25: 60,
    overhangSpeed50: 35,
    overhangSpeed75: 20,
    normalAccel: 10000,
    outerWallAccel: 5000,
    squareCornerVelocity: 9,
    enableSupport: false,
    supportType: 'tree',
    supportStyle: 'tree_organic',
    supportThresholdAngle: 35,
    supportTopZDistance: 0.2,
    supportInterfaceLayers: 2,
    supportOnBuildPlateOnly: true,
    brimType: 'outer_only',
    brimWidth: 5,
    zHopHeight: 0.4,
    enableKamp: false,
    levelingBeforePrint: true,
    flowCalibrationOnStart: false,
  },
  '0.20mm Turbo CoreXY (Máx. Performance)': {
    presetName: '0.20mm Turbo CoreXY (Máx. Performance)',
    layerHeight: 0.2,
    firstLayerHeight: 0.24,
    lineWidth: 0.44,
    wallGenerator: 'arachne',
    wallOrder: 'inner/outer',
    preciseWall: false,
    seamPosition: 'nearest',
    seamScarf: 'none',
    elephantFootCompensation: 0.15,
    xyContourCompensation: 0,
    xyHoleCompensation: 0,
    ironingType: 'no_ironing',
    adaptiveLayerHeight: false,
    wallLoops: 2,
    topShellLayers: 4,
    bottomShellLayers: 3,
    topSurfacePattern: 'monotonic',
    sparseInfillDensity: 12,
    sparseInfillPattern: 'crosshatch',
    firstLayerSpeed: 65,
    outerWallSpeed: 220,
    innerWallSpeed: 300,
    sparseInfillSpeed: 300,
    bridgeSpeed: 55,
    travelSpeed: 600,
    overhangSlowdown: true,
    overhangSpeed25: 80,
    overhangSpeed50: 45,
    overhangSpeed75: 25,
    normalAccel: 16000,
    outerWallAccel: 8000,
    squareCornerVelocity: 11,
    enableSupport: false,
    supportType: 'tree',
    supportStyle: 'tree_slim',
    supportThresholdAngle: 35,
    supportTopZDistance: 0.2,
    supportInterfaceLayers: 2,
    supportOnBuildPlateOnly: true,
    brimType: 'skirt',
    brimWidth: 3,
    zHopHeight: 0.2,
    enableKamp: true,
    levelingBeforePrint: false,
    flowCalibrationOnStart: false,
  },
  '0.12mm Alta Qualidade (Detalhe Fino)': {
    presetName: '0.12mm Alta Qualidade (Detalhe Fino)',
    layerHeight: 0.12,
    firstLayerHeight: 0.2,
    lineWidth: 0.4,
    wallGenerator: 'arachne',
    wallOrder: 'inner/outer/inner',
    preciseWall: true,
    seamPosition: 'aligned',
    seamScarf: 'contour_and_hole',
    elephantFootCompensation: 0.12,
    xyContourCompensation: 0,
    xyHoleCompensation: 0.05,
    ironingType: 'top',
    adaptiveLayerHeight: true,
    wallLoops: 3,
    topShellLayers: 6,
    bottomShellLayers: 5,
    topSurfacePattern: 'monotonicline',
    sparseInfillDensity: 15,
    sparseInfillPattern: 'gyroid',
    firstLayerSpeed: 40,
    outerWallSpeed: 100,
    innerWallSpeed: 180,
    sparseInfillSpeed: 200,
    bridgeSpeed: 40,
    travelSpeed: 450,
    overhangSlowdown: true,
    overhangSpeed25: 50,
    overhangSpeed50: 30,
    overhangSpeed75: 15,
    normalAccel: 7000,
    outerWallAccel: 3500,
    squareCornerVelocity: 7,
    enableSupport: true,
    supportType: 'tree',
    supportStyle: 'tree_organic',
    supportThresholdAngle: 30,
    supportTopZDistance: 0.16,
    supportInterfaceLayers: 3,
    supportOnBuildPlateOnly: true,
    brimType: 'outer_only',
    brimWidth: 5,
    zHopHeight: 0.4,
    enableKamp: true,
    levelingBeforePrint: true,
    flowCalibrationOnStart: true,
  },
  '0.24mm Protótipo / Peça Mecânica': {
    presetName: '0.24mm Protótipo / Peça Mecânica',
    layerHeight: 0.24,
    firstLayerHeight: 0.28,
    lineWidth: 0.45,
    wallGenerator: 'classic',
    wallOrder: 'inner/outer/inner',
    preciseWall: true,
    seamPosition: 'back',
    seamScarf: 'none',
    elephantFootCompensation: 0.15,
    xyContourCompensation: 0,
    xyHoleCompensation: 0.08,
    ironingType: 'no_ironing',
    adaptiveLayerHeight: false,
    wallLoops: 4,
    topShellLayers: 5,
    bottomShellLayers: 4,
    topSurfacePattern: 'monotonic',
    sparseInfillDensity: 25,
    sparseInfillPattern: 'gyroid',
    firstLayerSpeed: 45,
    outerWallSpeed: 150,
    innerWallSpeed: 230,
    sparseInfillSpeed: 250,
    bridgeSpeed: 45,
    travelSpeed: 500,
    overhangSlowdown: true,
    overhangSpeed25: 55,
    overhangSpeed50: 30,
    overhangSpeed75: 18,
    normalAccel: 10000,
    outerWallAccel: 5000,
    squareCornerVelocity: 9,
    enableSupport: false,
    supportType: 'normal',
    supportStyle: 'snug',
    supportThresholdAngle: 40,
    supportTopZDistance: 0.22,
    supportInterfaceLayers: 2,
    supportOnBuildPlateOnly: false,
    brimType: 'outer_only',
    brimWidth: 6,
    zHopHeight: 0.4,
    enableKamp: false,
    levelingBeforePrint: true,
    flowCalibrationOnStart: false,
  },
};

const BASE_025_PRESET: ProcessSettings = {
  presetName: '0.12mm Padrão 0.25mm AD5X (Calibração & Detalhe)',
  layerHeight: 0.12,
  firstLayerHeight: 0.15,
  lineWidth: 0.26,
  wallGenerator: 'arachne',
  wallOrder: 'inner/outer',
  preciseWall: true,
  seamPosition: 'aligned',
  seamScarf: 'none',
  elephantFootCompensation: 0.1,
  xyContourCompensation: 0,
  xyHoleCompensation: 0.04,
  ironingType: 'no_ironing',
  adaptiveLayerHeight: false,
  wallLoops: 3,
  topShellLayers: 7,
  bottomShellLayers: 5,
  topSurfacePattern: 'monotonicline',
  sparseInfillDensity: 15,
  sparseInfillPattern: 'gyroid',
  firstLayerSpeed: 25,
  outerWallSpeed: 60,
  innerWallSpeed: 110,
  sparseInfillSpeed: 100,
  bridgeSpeed: 30,
  travelSpeed: 400,
  overhangSlowdown: true,
  overhangSpeed25: 40,
  overhangSpeed50: 25,
  overhangSpeed75: 15,
  normalAccel: 5000,
  outerWallAccel: 2500,
  squareCornerVelocity: 7,
  enableSupport: false,
  supportType: 'tree',
  supportStyle: 'tree_organic',
  supportThresholdAngle: 35,
  supportTopZDistance: 0.12,
  supportInterfaceLayers: 3,
  supportOnBuildPlateOnly: true,
  brimType: 'outer_only',
  brimWidth: 4,
  zHopHeight: 0.3,
  enableKamp: false,
  levelingBeforePrint: true,
  flowCalibrationOnStart: false,
};

const PROCESS_PRESETS_025: Record<string, ProcessSettings> = {
  '0.12mm Padrão 0.25mm AD5X (Calibração & Detalhe)': {
    ...BASE_025_PRESET,
  },
  '0.10mm Ultra Detalhe 0.25mm AD5X (Miniaturas)': {
    ...BASE_025_PRESET,
    presetName: '0.10mm Ultra Detalhe 0.25mm AD5X (Miniaturas)',
    layerHeight: 0.1,
    firstLayerHeight: 0.15,
    lineWidth: 0.25,
    wallLoops: 3,
    topShellLayers: 8,
    bottomShellLayers: 5,
    firstLayerSpeed: 20,
    outerWallSpeed: 50,
    innerWallSpeed: 90,
    sparseInfillSpeed: 90,
    bridgeSpeed: 25,
    travelSpeed: 380,
    normalAccel: 4000,
    outerWallAccel: 2000,
    squareCornerVelocity: 6,
    supportTopZDistance: 0.1,
    zHopHeight: 0.3,
    levelingBeforePrint: true,
  },
  '0.08mm Micro Detalhe 0.25mm AD5X (Máx. Resolução)': {
    ...BASE_025_PRESET,
    presetName: '0.08mm Micro Detalhe 0.25mm AD5X (Máx. Resolução)',
    layerHeight: 0.08,
    firstLayerHeight: 0.14,
    lineWidth: 0.25,
    wallLoops: 4,
    topShellLayers: 10,
    bottomShellLayers: 6,
    firstLayerSpeed: 20,
    outerWallSpeed: 45,
    innerWallSpeed: 80,
    sparseInfillSpeed: 80,
    bridgeSpeed: 25,
    travelSpeed: 350,
    normalAccel: 3500,
    outerWallAccel: 1800,
    squareCornerVelocity: 6,
    supportTopZDistance: 0.08,
    zHopHeight: 0.25,
    levelingBeforePrint: true,
  },
  '0.14mm PETG Funcional 0.25mm AD5X (Resistência & Fluxo)': {
    ...BASE_025_PRESET,
    presetName: '0.14mm PETG Funcional 0.25mm AD5X (Resistência & Fluxo)',
    layerHeight: 0.14,
    firstLayerHeight: 0.16,
    lineWidth: 0.28,
    wallLoops: 4,
    topShellLayers: 6,
    bottomShellLayers: 5,
    sparseInfillDensity: 20,
    firstLayerSpeed: 25,
    outerWallSpeed: 65,
    innerWallSpeed: 115,
    sparseInfillSpeed: 100,
    bridgeSpeed: 30,
    travelSpeed: 420,
    normalAccel: 5000,
    outerWallAccel: 2500,
    squareCornerVelocity: 7,
    supportTopZDistance: 0.14,
    zHopHeight: 0.3,
    levelingBeforePrint: true,
  },
};

export const PROCESS_PRESETS_BY_NOZZLE: Record<NozzleSize, Record<string, ProcessSettings>> = {
  0.25: PROCESS_PRESETS_025,
  0.4: PROCESS_PRESETS_04,
};

export const PROCESS_PRESETS: Record<string, ProcessSettings> = {
  ...PROCESS_PRESETS_BY_NOZZLE[0.4],
  ...PROCESS_PRESETS_BY_NOZZLE[0.25],
};

export function getProcessPresetsForNozzle(nozzleSize: NozzleSize): Record<string, ProcessSettings> {
  return PROCESS_PRESETS_BY_NOZZLE[nozzleSize];
}

export function getDefaultProcessPresetForNozzle(nozzleSize: NozzleSize): ProcessSettings {
  const presets = PROCESS_PRESETS_BY_NOZZLE[nozzleSize];
  const firstKey = Object.keys(presets)[0];
  return { ...presets[firstKey] };
}

export function getCalibrationDefaults(
  type: CalibrationType,
  nozzleSize: NozzleSize,
  material: FilamentMaterial
): { startValue: number; endValue: number; stepValue: number; tip: string } {
  const is025 = nozzleSize === 0.25;
  const isPetg = material === 'PETG';
  const isHighTemp = material === 'ABS' || material === 'ASA';

  switch (type) {
    case 'temp_tower':
      if (isPetg && is025) {
        return {
          startValue: 255,
          endValue: 225,
          stepValue: 5,
          tip: 'PETG no bico 0.25 mm geralmente pede +5 °C vs 0.40 mm (faixa típica 240–250 °C). No OrcaSlicer, trave layer_height em 0.12 mm antes de fatiar.',
        };
      }
      if (isPetg) {
        return {
          startValue: 260,
          endValue: 225,
          stepValue: 5,
          tip: 'Para PETG no bico 0.40 mm na AD5X, teste 260→225 °C e avalie brilho, pontes e adesão entre camadas.',
        };
      }
      if (isHighTemp) {
        return {
          startValue: 280,
          endValue: 245,
          stepValue: 5,
          tip: `Para ${material} na AD5X, comece em 280→245 °C e evite correntes de ar (mesa 100 °C).`,
        };
      }
      return {
        startValue: 230,
        endValue: 195,
        stepValue: 5,
        tip: is025
          ? `Para ${material} no bico 0.25 mm comece em 230→195 °C e confira layer_height = 0.12 mm no OrcaSlicer.`
          : 'Para HS-PLA na AD5X comece em 230→195 °C; para PETG use 260→225 °C.',
      };

    case 'flow_pass1':
      return {
        startValue: -20,
        endValue: 20,
        stepValue: 5,
        tip: is025
          ? 'ATENÇÃO OrcaSlicer: ao gerar Flow Pass 1, confira se o Orca não sobrescreveu layer_height para 0.20 mm — volte para 0.12 mm (1ª camada 0.15 mm)!'
          : 'Escolha a placa mais lisa ao toque sem falhas entre linhas e digite o valor na calculadora.',
      };

    case 'flow_pass2':
      return {
        startValue: -9,
        endValue: 0,
        stepValue: 1,
        tip: is025
          ? 'Refinamento fino no bico 0.25 mm (-9% a 0%). Confira novamente layer_height = 0.12 mm (1ª camada 0.15 mm) antes de fatiar.'
          : 'Use após o Pass 1 para obter tolerância dimensional ±0.1 mm na AD5X.',
      };

    case 'pressure_advance':
      if (is025 && isPetg) {
        return {
          startValue: 0.04,
          endValue: 0.18,
          stepValue: 0.01,
          tip: 'O bico 0.25 mm tem maior resistência hidráulica (∝ 1/r⁴). Para PETG na AD5X, a faixa típica fica entre 0.08 e 0.15 — prefira o método PA Pattern na PEI Texturizada.',
        };
      }
      if (is025) {
        return {
          startValue: 0.04,
          endValue: 0.16,
          stepValue: 0.01,
          tip: `No bico 0.25 mm, o PA de ${material} é bem maior que no 0.40 mm devido à restrição do orifício. Use PA Pattern na PEI Texturizada.`,
        };
      }
      return {
        startValue: 0.0,
        endValue: 0.08,
        stepValue: 0.01,
        tip: 'Na AD5X Direct Drive (0.40 mm), PLA normalmente fica entre 0.028 e 0.042; PETG entre 0.045 e 0.065.',
      };

    case 'retraction':
      if (is025) {
        return {
          startValue: 0.2,
          endValue: 1.4,
          stepValue: 0.1,
          tip: 'No bico 0.25 mm, evite retração > 1.4 mm (risco alto de heat creep e entupimento, principalmente com PETG). Busque o menor valor limpo.',
        };
      }
      return {
        startValue: 0.2,
        endValue: 1.6,
        stepValue: 0.2,
        tip: 'Evite retração > 1.8 mm no extrusor Direct Drive da AD5X para não causar entupimento.',
      };

    case 'max_volumetric':
      if (is025 && isPetg) {
        return {
          startValue: 1.5,
          endValue: 10,
          stepValue: 0.5,
          tip: 'PETG comum no bico 0.25 mm costuma atingir o teto entre 3.5–6.5 mm³/s (HS-PETG até ~8 mm³/s). Aplique 85–90% do valor medido antes de fatiar peças.',
        };
      }
      if (is025) {
        return {
          startValue: 2,
          endValue: 12,
          stepValue: 0.5,
          tip: `No bico 0.25 mm, ${material} tem fluxo volumétrico bem menor que no 0.40 mm. Use 85–90% da altura onde surgir falha ou mudança fosco/brilhante.`,
        };
      }
      return {
        startValue: 8,
        endValue: 28,
        stepValue: 2,
        tip: 'Meça com paquímetro a altura (mm) onde começa falha na parede e multiplique com segurança de 90%.',
      };

    case 'vfa_tolerance':
      if (is025) {
        return {
          startValue: 30,
          endValue: 140,
          stepValue: 15,
          tip: 'Com bico 0.25 mm, priorize paredes externas limpas entre 45–80 mm/s para evitar ghosting e sub-extrusão.',
        };
      }
      return {
        startValue: 60,
        endValue: 280,
        stepValue: 30,
        tip: 'A AD5X CoreXY costuma apresentar paredes mais limpas entre 140–220 mm/s.',
      };

    case 'ifs_flush':
      if (is025) {
        return {
          startValue: 60,
          endValue: 360,
          stepValue: 60,
          tip: 'Teste Preto → Branco (pior caso) no bico 0.25 mm. O menor orifício facilita purga mais limpa com volumes um pouco menores.',
        };
      }
      return {
        startValue: 80,
        endValue: 430,
        stepValue: 70,
        tip: 'Teste Preto → Branco (pior caso). O primeiro degrau 100% limpo é seu volume real para a Matriz 4×4.',
      };
  }
}

export const BUILD_PLATES: Record<BuildPlateType, { label: string; bedOffsetC: number; desc: string }> = {
  textured_pei: {
    label: 'PEI Texturizada AD5X (Original)',
    bedOffsetC: 0,
    desc: 'Placa magnética padrão da AD5X — ótima aderência para PLA, PETG e TPU.',
  },
  smooth_pei: {
    label: 'PEI Lisa / Efeito Carbono',
    bedOffsetC: 5,
    desc: 'Base espelhada. Recomenda-se +5 °C na mesa e cola bastão para PETG.',
  },
  cool_plate: {
    label: 'Cool Plate / Baixa Temp (PLA)',
    bedOffsetC: -15,
    desc: 'Economia de energia e menos empenamento em peças grandes de PLA.',
  },
};

export function validateIfsCompatibility(
  slots: IfsSlot[],
  usedSlotIndices: number[],
  nozzleSize: NozzleSize,
  firmwareMode: FirmwareMode,
  process: ProcessSettings,
  flush: FlushSettings
): SliceWarning[] {
  const warnings: SliceWarning[] = [];
  const active = usedSlotIndices.map((idx) => slots[idx]).filter(Boolean);

  if (active.length > 1) {
    const bedTemps = active.map((s) => s.bedTemp);
    const nozzleTemps = active.map((s) => s.nozzleTemp);
    const bedDelta = Math.max(...bedTemps) - Math.min(...bedTemps);
    const nozzleDelta = Math.max(...nozzleTemps) - Math.min(...nozzleTemps);

    if (bedDelta > 25 || nozzleDelta > 45) {
      warnings.push({
        severity: 'error',
        code: 'IFS_TEMP_MISMATCH',
        title: 'Incompatibilidade térmica entre canais do IFS',
        detail: `Diferença de ${nozzleDelta}°C no bico / ${bedDelta}°C na mesa entre ${active
          .map((s) => `C${s.slotId} (${s.material})`)
          .join(', ')}. O firmware Stock da AD5X bloqueia fatiamento de materiais muito distantes (ex: PLA + ABS).`,
      });
    }
  }

  for (const s of active) {
    if ((s.material === 'ABS' || s.material === 'ASA') && s.bedTemp >= 95) {
      warnings.push({
        severity: 'warning',
        code: 'AD5X_OPEN_FRAME_WARP',
        title: `${s.material} em estrutura aberta na AD5X`,
        detail:
          'A AD5X é CoreXY aberta de fábrica. Sem kit de fechamento (enclosure), ABS/ASA pode empenar; use brim de 8 mm e ventilação ≤ 20%.',
      });
    }
    if (s.material === 'TPU-64D') {
      if (nozzleSize === 0.25) {
        warnings.push({
          severity: 'warning',
          code: 'AD5X_025_TPU_CLOG',
          title: 'Risco alto de entupimento com TPU 64D no bico 0.25 mm',
          detail:
            'TPU 64D no bico 0.25 mm sofre muita contrapressão no IFS e extrusora. Prefira o bico 0.40 mm (ou mantenha fluxo ≤ 2.5 mm³/s e retração ≤ 0.3 mm).',
        });
      } else {
        warnings.push({
          severity: 'info',
          code: 'AD5X_TPU_NOZZLE',
          title: 'Dica Flashforge para TPU 64D no IFS',
          detail:
            'A Flashforge recomenda bico de 0.6 mm para TPU 64D multicolor no IFS; neste fork 0.25/0.40 mm mantenha fluxo ≤ 8 mm³/s com 0.40 mm.',
        });
      }
    }
    if (nozzleSize === 0.25 && s.material === 'PLA-CF') {
      warnings.push({
        severity: 'error',
        code: 'AD5X_025_ABRASIVE_CLOG',
        title: 'Filamento com fibra (PLA-CF) bloqueado no bico 0.25 mm',
        detail:
          'O bico 0.25 mm da AD5X (latão + ponta aço inox) entope rapidamente com partículas/fibras. Troque para o bico 0.40 mm ou use filamento puro sem carga.',
      });
    }
    if (nozzleSize === 0.25 && s.maxVolumetricSpeed > 9) {
      warnings.push({
        severity: 'warning',
        code: 'AD5X_025_HIGH_MVS',
        title: `MVS muito alto (${s.maxVolumetricSpeed} mm³/s) para bico 0.25 mm`,
        detail:
          'No bico 0.25 mm, valores acima de 9 mm³/s causam sub-extrusão e cliques no extrusor. Para PETG comum comece em 4.5 mm³/s e calibre o limite real.',
      });
    }
    if (nozzleSize === 0.25 && s.material === 'PETG' && s.coolingPercent > 60) {
      warnings.push({
        severity: 'info',
        code: 'AD5X_025_PETG_COOLING',
        title: `Ventilação alta (${s.coolingPercent}%) para PETG no bico 0.25 mm`,
        detail:
          'PETG perde adesão entre camadas finas com fan alto. Recomenda-se 0% nas 3 primeiras camadas, 25–45% normal e ~75% apenas em overhangs.',
      });
    }
  }

  if (nozzleSize === 0.25 && process.layerHeight > 0.16) {
    warnings.push({
      severity: 'warning',
      code: 'AD5X_025_LAYER_HEIGHT',
      title: `Altura de camada (${process.layerHeight} mm) acima do limite seguro para 0.25 mm`,
      detail:
        'Para o bico 0.25 mm da AD5X mantenha layer_height entre 0.08 mm e 0.16 mm (padrão recomendado: 0.12 mm). Valores como 0.20 mm causam falha de adesão.',
    });
  }

  if (!process.overhangSlowdown) {
    warnings.push({
      severity: 'warning',
      code: 'AD5X_NO_AUX_FAN',
      title: 'AD5X não possui ventoinha auxiliar lateral',
      detail:
        'Ative "Desacelerar em Overhangs" para evitar cantos arrebitados em balanços > 45° na AD5X.',
    });
  }

  if (firmwareMode === 'stock' && active.length > 1) {
    warnings.push({
      severity: 'info',
      code: 'STOCK_FLUSH_LIMIT',
      title: 'Dica Anti-Desperdício (Stock vs Z-Mod)',
      detail:
        flush.retractBeforeCutMm > 0
          ? 'Retração antes do corte exige firmware Z-Mod + QuickSwap-5X. No Stock, o corte é fixo pelo firmware — exporte em .gcode.3mf e use Purga no Preenchimento para economizar!'
          : 'No Firmware Stock, a purga no bico tem mínimo fixo. Ativar Purga no Preenchimento ou migrar para Z-Mod + QuickSwap-5X reduz o "poop" em até 45–60%.',
    });
  }

  return warnings;
}

export function generateZModQuickSwapConfig(flush: FlushSettings, slots: IfsSlot[]): string {
  const avgPa = (slots.reduce((acc, s) => acc + s.pressureAdvance, 0) / slots.length).toFixed(3);
  return `# ============================================================================
# FF-AD5X BambOrca Slicer — Pacote de Otimização Z-Mod + QuickSwap-5X + KAMP
# Gerado automaticamente para Flashforge AD5X (CoreXY 220x220x220, IFS 4 Cores)
# ============================================================================
# INSTRUÇÕES SEGURAS:
# 1. Faça backup do seu printer.cfg / mod_data no Fluidd antes de aplicar.
# 2. Envie este arquivo para mod_data/ad5x_bamborca_macros.cfg no Fluidd.
# 3. Adicione [include ad5x_bamborca_macros.cfg] no seu user.cfg do Z-Mod.
# ============================================================================

[gcode_macro BAMBORCA_CONFIG]
variable_retract_before_cut: ${flush.retractBeforeCutMm.toFixed(1)}
variable_ifs_feed_speed: ${flush.ifsFeedSpeedMmMin}
variable_early_park_z_hop: 5.0
variable_cutter_park_x: 15.0
variable_cutter_park_y: 215.0
variable_default_pa: ${avgPa}
gcode:
  RESPOND MSG="BambOrca AD5X Otimizado carregado | Retract-Before-Cut=${flush.retractBeforeCutMm}mm | IFS Speed=${flush.ifsFeedSpeedMmMin}"

[gcode_macro BAMBORCA_EARLY_PARK_SWAP]
description: Estaciona o bico longe da peça antes do corte para eliminar bolhas e economizar purga
gcode:
  {% set target_tool = params.TOOL|default(0)|int %}
  {% set retract_len = printer["gcode_macro BAMBORCA_CONFIG"].retract_before_cut|float %}
  {% set park_x = printer["gcode_macro BAMBORCA_CONFIG"].cutter_park_x|float %}
  {% set park_y = printer["gcode_macro BAMBORCA_CONFIG"].cutter_park_y|float %}
  SAVE_GCODE_STATE NAME=BAMBORCA_SWAP_STATE
  G91
  {% if printer.toolhead.position.z < 212 %}
    G1 Z5.0 F3000 ; Afasta a mesa 5mm antes de mover
  {% endif %}
  G90
  G1 X{park_x} Y{park_y} F24000 ; Estacionamento antecipado perto do cortador
  {% if retract_len > 0 %}
    ; Retração antes do corte (Retract-Before-Cut): puxa filamento da zona quente
    M83
    G1 E-{retract_len} F1800
    G4 P250
  {% endif %}
  ; Aciona troca otimizada do canal IFS (0..3)
  COLOR INDEX={target_tool}
  RESTORE_GCODE_STATE NAME=BAMBORCA_SWAP_STATE MOVE=1 MOVE_SPEED=350

[gcode_macro BAMBORCA_CALIBRATE_QUICKSWAP]
description: Guia de calibração de velocidade e distância do IFS (QuickSwap-5X)
gcode:
  RESPOND MSG="1) Garanta extrusora vazia e execute: QS_IFS_CALIBRATION_SPEED"
  RESPOND MSG="2) Para calibrar recuo combinado (bico frio): QS_IFS_CALIBRATION_COMBINED_UNLOAD"
  RESPOND MSG="3) Salve filament_ifs_speed=${flush.ifsFeedSpeedMmMin} e filament_unload_after_cutting=23"
`;
}

/**
 * Generates an authentic QuickSwap-5X `filament.json` configuration for AD5X + Z-Mod (Nopoop mode).
 * Uses QuickSwap's recommended `filament_unload_before_cutting: 20` and `filament_extruder_speed = round(MVS * 24.95)`.
 */
export function generateQuickSwapFilamentJson(flush: FlushSettings, slots: IfsSlot[]): string {
  const byMaterial: Record<string, Record<string, number>> = {
    default: {
      filament_unload_before_cutting: Math.max(16, Math.min(22, flush.retractBeforeCutMm || 20)),
      filament_unload_after_cutting: 1,
      nozzle_cleaning_length: 22,
      filament_unload_into_tube: 65,
      filament_unload_after_drop: 8,
      filament_ifs_speed: flush.ifsFeedSpeedMmMin || 2600,
      filament_extruder_speed: 450,
    },
  };

  for (const s of slots) {
    const key = s.material.toUpperCase();
    const isFlexible = key.includes('TPU');
    byMaterial[key] = {
      filament_unload_before_cutting: isFlexible ? 0 : Math.max(16, Math.min(22, flush.retractBeforeCutMm || 20)),
      filament_ifs_speed: isFlexible ? 900 : flush.ifsFeedSpeedMmMin || 2600,
      filament_extruder_speed: Math.round(s.maxVolumetricSpeed * 24.95),
    };
  }

  return JSON.stringify(byMaterial, null, 2);
}

export function buildOrcaProfileBundle(
  nozzleSize: NozzleSize,
  firmwareMode: FirmwareMode,
  process: ProcessSettings,
  slots: IfsSlot[],
  flush: FlushSettings
): Record<string, unknown> {
  return {
    generator: 'FF-AD5X BambOrca Slicer v1.0.0',
    printer_model: 'Flashforge AD5X',
    firmware_mode: firmwareMode,
    machine_profile: {
      name: `Flashforge AD5X ${nozzleSize}mm (${firmwareMode === 'stock' ? 'Stock IFS' : 'Z-Mod QuickSwap'})`,
      printable_area: ['0x0', '220x0', '220x220', '0x220'],
      printable_height: '220',
      nozzle_diameter: [String(nozzleSize)],
      gcode_flavor: 'klipper',
      machine_max_speed_x: ['600'],
      machine_max_speed_y: ['600'],
      machine_max_acceleration_x: ['20000'],
      machine_max_acceleration_y: ['20000'],
      retract_length_toolchange: [firmwareMode === 'stock' ? '0' : String(flush.retractBeforeCutMm)],
      parking_pos_retraction: '1',
      machine_start_gcode:
        firmwareMode === 'stock'
          ? 'M190 S[bed_temperature_initial_layer_single]\nM109 S[nozzle_temperature_initial_layer[initial_extruder]]\nG28\nT[initial_extruder]'
          : 'START_PRINT EXTRUDER_TEMP=[nozzle_temperature_initial_layer[initial_extruder]] BED_TEMP=[bed_temperature_initial_layer_single]\nSET_PRINT_STATS_INFO TOTAL_LAYER=[total_layer_count]',
      change_filament_gcode:
        firmwareMode === 'stock'
          ? 'T[next_extruder]'
          : 'BAMBORCA_EARLY_PARK_SWAP TOOL=[next_extruder]',
      machine_end_gcode: firmwareMode === 'stock' ? 'M104 S0\nM140 S0\nG28 X Y\nM84' : 'END_PRINT',
    },
    process_profile: {
      name: process.presetName,
      layer_height: String(process.layerHeight),
      initial_layer_print_height: String(process.firstLayerHeight),
      line_width: String(process.lineWidth),
      wall_loops: String(process.wallLoops),
      top_shell_layers: String(process.topShellLayers),
      bottom_shell_layers: String(process.bottomShellLayers),
      sparse_infill_density: `${process.sparseInfillDensity}%`,
      sparse_infill_pattern: process.sparseInfillPattern,
      outer_wall_speed: String(process.outerWallSpeed),
      inner_wall_speed: String(process.innerWallSpeed),
      sparse_infill_speed: String(process.sparseInfillSpeed),
      travel_speed: String(process.travelSpeed),
      flush_into_infill: flush.flushIntoInfill ? '1' : '0',
      flush_into_support: flush.flushIntoSupport ? '1' : '0',
      flush_multiplier: String(flush.multiplier),
      enable_prime_tower: flush.enablePrimeTower ? '1' : '0',
    },
    ifs_filaments: slots.map((s) => ({
      slot: s.slotId,
      tool: `T${s.toolIndex}`,
      name: s.name,
      type: s.material,
      color: s.colorHex,
      nozzle_temperature: s.nozzleTemp,
      bed_temperature: s.bedTemp,
      filament_flow_ratio: s.flowRatio,
      pressure_advance: s.pressureAdvance,
      filament_max_volumetric_speed: s.maxVolumetricSpeed,
      retraction_length: s.retractionLength,
    })),
    flush_volumes_matrix_mm3: flush.matrix,
  };
}

/**
 * Generates authentic OrcaSlicer v2.5.4 JSON profile files (machine, process, 4x IFS filaments)
 * used BOTH by the embedded autonomous `orca-slicer.exe` CLI engine and for 1-click Orca user profile export.
 */
export function buildRealOrcaCliProfileFiles(options: {
  nozzleSize: NozzleSize;
  plateType: BuildPlateType;
  firmwareMode: FirmwareMode;
  process: ProcessSettings;
  slots: IfsSlot[];
  flush: FlushSettings;
}): {
  machineJson: string;
  processJson: string;
  filamentJsons: string[];
  filamentColors: string[];
  bedTypeName: string;
  machineFileName: string;
  processFileName: string;
} {
  const { nozzleSize, plateType, firmwareMode, process, slots, flush } = options;
  const isZMod = firmwareMode === 'zmod_quickswap';

  const bedTypeName =
    plateType === 'textured_pei'
      ? 'Textured PEI Plate'
      : plateType === 'smooth_pei'
        ? 'High Temp Plate'
        : 'Cool Plate';

  const machineName = `FF-AD5X BambOrca ${nozzleSize}mm (${isZMod ? 'Z-Mod QuickSwap' : 'Stock IFS'})`;
  const processName = `BambOrca ${process.layerHeight.toFixed(2)}mm AD5X`;

  const machineObj = {
    type: 'machine',
    name: machineName,
    from: 'User',
    version: '2.3.0.0',
    printer_settings_id: machineName,
    gcode_flavor: 'klipper',
    printable_area: ['0x0', '220x0', '220x220', '0x220'],
    printable_height: '220',
    nozzle_diameter: [String(nozzleSize)],
    nozzle_type: 'stainless_steel',
    min_layer_height: ['0.08'],
    max_layer_height: [nozzleSize === 0.25 ? '0.16' : '0.28'],
    extruder_colour: slots.map((s) => s.colorHex),
    single_extruder_multi_material: '1',
    machine_max_speed_x: ['600'],
    machine_max_speed_y: ['600'],
    machine_max_speed_z: ['20'],
    machine_max_speed_e: [nozzleSize === 0.25 ? '30' : '60'],
    machine_max_acceleration_x: ['20000'],
    machine_max_acceleration_y: ['20000'],
    machine_max_acceleration_z: ['500'],
    machine_max_acceleration_e: ['5000'],
    machine_max_acceleration_extruding: ['20000'],
    machine_max_acceleration_retracting: ['5000'],
    machine_max_acceleration_travel: ['20000'],
    machine_max_jerk_x: [String(process.squareCornerVelocity)],
    machine_max_jerk_y: [String(process.squareCornerVelocity)],
    retraction_length: [String(slots[0]?.retractionLength ?? 0.8)],
    retraction_speed: [String(slots[0]?.retractionSpeed ?? 40)],
    deretraction_speed: [String(slots[0]?.retractionSpeed ?? 40)],
    wipe: ['1'],
    wipe_distance: ['2'],
    retract_before_wipe: ['100%'],
    z_hop: [String(process.zHopHeight)],
    z_hop_types: ['Auto Lift'],
    retract_length_toolchange: [isZMod ? String(flush.retractBeforeCutMm) : '0'],
    parking_pos_retraction: '1',
    machine_start_gcode: isZMod
      ? `START_PRINT EXTRUDER_TEMP=[nozzle_temperature_initial_layer[initial_extruder]] BED_TEMP=[bed_temperature_initial_layer_single]\nSET_PRINT_STATS_INFO TOTAL_LAYER=[total_layer_count]${
          process.enableKamp ? '\nBED_MESH_CALIBRATE ADAPTIVE=1' : ''
        }`
      : 'M140 S[bed_temperature_initial_layer_single]\nM104 S[nozzle_temperature_initial_layer[initial_extruder]]\nG28\nM190 S[bed_temperature_initial_layer_single]\nM109 S[nozzle_temperature_initial_layer[initial_extruder]]\nT[initial_extruder]',
    change_filament_gcode: isZMod
      ? 'BAMBORCA_EARLY_PARK_SWAP TOOL=[next_extruder]'
      : 'T[next_extruder]',
    machine_end_gcode: isZMod ? 'END_PRINT' : 'M104 S0\nM140 S0\nM106 S0\nG28 X Y\nM84',
    layer_change_gcode: isZMod ? 'SET_PRINT_STATS_INFO CURRENT_LAYER={layer_num + 1}' : '',
  };

  const processObj = {
    type: 'process',
    name: processName,
    from: 'User',
    version: '2.3.0.0',
    print_settings_id: processName,
    layer_height: String(process.layerHeight),
    initial_layer_print_height: String(process.firstLayerHeight),
    line_width: String(process.lineWidth),
    initial_layer_line_width: String(nozzleSize === 0.25 ? 0.3 : 0.45),
    outer_wall_line_width: String(process.lineWidth),
    inner_wall_line_width: String(nozzleSize === 0.25 ? 0.3 : Number((process.lineWidth * 1.07).toFixed(2))),
    sparse_infill_line_width: String(nozzleSize === 0.25 ? 0.3 : Number((process.lineWidth * 1.07).toFixed(2))),
    top_surface_line_width: String(nozzleSize === 0.25 ? 0.28 : process.lineWidth),
    wall_generator: process.wallGenerator,
    wall_sequence: process.wallOrder === 'inner/outer' ? 'inner wall/outer wall' : process.wallOrder === 'outer/inner' ? 'outer wall/inner wall' : 'inner-outer-inner wall',
    precise_outer_wall: process.preciseWall ? '1' : '0',
    seam_position: process.seamPosition,
    seam_slope_type:
      process.seamScarf === 'contour'
        ? 'external'
        : process.seamScarf === 'contour_and_hole'
          ? 'all'
          : 'none',
    elefant_foot_compensation: String(process.elephantFootCompensation),
    xy_contour_compensation: String(process.xyContourCompensation),
    xy_hole_compensation: String(process.xyHoleCompensation),
    ironing_type:
      process.ironingType === 'no_ironing'
        ? 'no ironing'
        : process.ironingType === 'all_solid'
          ? 'solid'
          : 'top',
    wall_loops: String(process.wallLoops),
    top_shell_layers: String(process.topShellLayers),
    bottom_shell_layers: String(process.bottomShellLayers),
    top_surface_pattern: process.topSurfacePattern,
    sparse_infill_density: `${process.sparseInfillDensity}%`,
    sparse_infill_pattern: process.sparseInfillPattern,
    initial_layer_speed: String(process.firstLayerSpeed),
    outer_wall_speed: String(process.outerWallSpeed),
    inner_wall_speed: String(process.innerWallSpeed),
    sparse_infill_speed: String(process.sparseInfillSpeed),
    bridge_speed: String(process.bridgeSpeed),
    travel_speed: String(process.travelSpeed),
    slow_down_for_layer_cooling: process.overhangSlowdown ? '1' : '0',
    overhang_1_4_speed: String(process.overhangSpeed25),
    overhang_2_4_speed: String(process.overhangSpeed50),
    overhang_3_4_speed: String(process.overhangSpeed75),
    overhang_4_4_speed: String(Math.max(10, Math.round(process.overhangSpeed75 * 0.7))),
    default_acceleration: String(process.normalAccel),
    outer_wall_acceleration: String(process.outerWallAccel),
    enable_support: process.enableSupport ? '1' : '0',
    support_type: process.supportType === 'tree' ? 'tree(auto)' : 'normal(auto)',
    support_style: process.supportStyle === 'tree_organic' ? 'organic' : process.supportStyle,
    support_threshold_angle: String(process.supportThresholdAngle),
    support_top_z_distance: String(process.supportTopZDistance),
    support_interface_top_layers: String(process.supportInterfaceLayers),
    support_on_build_plate_only: process.supportOnBuildPlateOnly ? '1' : '0',
    brim_type: process.brimType === 'skirt' ? 'no_brim' : process.brimType === 'none' ? 'no_brim' : process.brimType,
    brim_width: String(process.brimWidth),
    skirt_loops: process.brimType === 'skirt' ? '2' : '0',
    enable_prime_tower: flush.enablePrimeTower ? '1' : '0',
    prime_tower_width: String(flush.primeTowerWidth),
    prime_volume: String(flush.primeTowerVolume),
    flush_into_infill: flush.flushIntoInfill ? '1' : '0',
    flush_into_support: flush.flushIntoSupport ? '1' : '0',
    flush_into_objects: flush.flushIntoObject ? '1' : '0',
    flush_multiplier: String(flush.multiplier),
    flush_volumes_matrix: flush.matrix.flat().map(String),
  };

  const filamentJsons = slots.map((s) =>
    JSON.stringify(
      {
        type: 'filament',
        name: `BambOrca AD5X C${s.slotId} ${s.material}`,
        from: 'User',
        version: '2.3.0.0',
        filament_settings_id: [`BambOrca AD5X C${s.slotId} ${s.material}`],
        filament_type: [s.material.includes('PLA') ? 'PLA' : s.material.includes('TPU') ? 'TPU' : s.material],
        filament_colour: [s.colorHex],
        filament_diameter: ['1.75'],
        filament_density: [String(s.densityGcm3)],
        filament_flow_ratio: [String(s.flowRatio)],
        nozzle_temperature: [String(s.nozzleTemp)],
        nozzle_temperature_initial_layer: [String(s.firstLayerNozzleTemp)],
        textured_plate_temp: [String(s.bedTemp)],
        textured_plate_temp_initial_layer: [String(s.bedTemp)],
        hot_plate_temp: [String(s.bedTemp + 5)],
        hot_plate_temp_initial_layer: [String(s.bedTemp + 5)],
        cool_plate_temp: [String(Math.max(35, s.bedTemp - 15))],
        cool_plate_temp_initial_layer: [String(Math.max(35, s.bedTemp - 15))],
        enable_pressure_advance: ['1'],
        pressure_advance: [String(s.pressureAdvance)],
        filament_max_volumetric_speed: [String(s.maxVolumetricSpeed)],
        close_fan_the_first_x_layers: [s.material === 'PETG' || s.material === 'ABS' || s.material === 'ASA' ? '3' : '1'],
        fan_min_speed: [String(s.coolingPercent)],
        fan_max_speed: [String(s.coolingPercent)],
        overhang_fan_speed: [s.material === 'PETG' ? '75' : String(s.coolingPercent)],
        filament_cost: [String(s.costPerKgBRL)],
      },
      null,
      2
    )
  );

  return {
    machineJson: JSON.stringify(machineObj, null, 2),
    processJson: JSON.stringify(processObj, null, 2),
    filamentJsons,
    filamentColors: slots.map((s) => s.colorHex),
    bedTypeName,
    machineFileName: `${machineName.replace(/[<>:"/\\|?*]/g, '_')}.json`,
    processFileName: `${processName.replace(/[<>:"/\\|?*]/g, '_')}.json`,
  };
}


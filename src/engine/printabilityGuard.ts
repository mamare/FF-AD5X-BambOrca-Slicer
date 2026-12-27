import * as THREE from 'three';
import type {
  AD5XTelemetry,
  FlushSettings,
  IfsSlot,
  ProcessSettings,
  SceneModel,
  SliceResult,
} from '../types/slicer';
import { countModelMicroIslands, hexToRgb } from './meshSegmenter';

export type PrintGuardFixId =
  | 'drop_to_bed'
  | 'enable_brim'
  | 'enable_tree_support'
  | 'auto_arrange'
  | 'enable_prime_tower'
  | 'auto_calc_flush'
  | 'safe_first_layer'
  | 'clean_micro_islands';

export interface PrintGuardCheck {
  id: string;
  status: 'pass' | 'warn' | 'fail';
  title: string;
  detail: string;
  penaltyPct: number;
  fixId?: PrintGuardFixId;
  fixLabel?: string;
}

export interface PrintabilityReport {
  scorePct: number;
  targetPct: 96;
  ready: boolean;
  checks: PrintGuardCheck[];
  metrics: {
    bedContactAreaMm2: number;
    overhangAreaMm2: number;
    overhangPercent: number;
    maxHeightMm: number;
    microIslandCount: number;
  };
}

function luma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Evaluates a sliced (or prepared) AD5X plate against real-world CoreXY / IFS failure modes
 * to target >= 96% first-try physical print reliability.
 */
export function evaluatePrintabilityGuard(input: {
  models: SceneModel[];
  process: ProcessSettings;
  slots: IfsSlot[];
  flush: FlushSettings;
  sliceResult: SliceResult | null;
  nozzleSize: number;
  telemetry?: AD5XTelemetry;
  isOnline?: boolean;
}): PrintabilityReport {
  const { models, process, slots, flush, sliceResult, nozzleSize, telemetry, isOnline } = input;
  const activeModels = models.filter((m) => m.visible && !m.isCalibration);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let bedContactAreaMm2 = 0;
  let overhangAreaMm2 = 0;
  let totalAreaMm2 = 0;
  let microIslandCount = 0;

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const scaleVec = new THREE.Vector3();
  const posVec = new THREE.Vector3();
  const xform = new THREE.Matrix4();

  for (const m of activeModels) {
    const posAttr = m.geometry.attributes.position;
    const triCount = Math.floor(posAttr.count / 3);
    if (triCount === 0) continue;

    euler.set(
      THREE.MathUtils.degToRad(m.rotation[0]),
      THREE.MathUtils.degToRad(m.rotation[1]),
      THREE.MathUtils.degToRad(m.rotation[2]),
      'XYZ'
    );
    quat.setFromEuler(euler);
    scaleVec.set(m.scale[0], m.scale[1], m.scale[2]);
    posVec.set(m.position[0], m.position[1], m.position[2]);
    xform.compose(posVec, quat, scaleVec);

    let modelMinZ = Infinity;
    const stride = triCount > 16000 ? Math.max(1, Math.floor(triCount / 8000)) : 1;

    // Collect upward faces (bucketed by 0.5mm Z) and candidate downward faces so
    // flush-stacked sub-parts (e.g. multi-box badges/GLBs) are not falsely flagged as overhangs.
    const upBuckets = new Map<
      number,
      Array<{ ax: number; ay: number; bx: number; by: number; cx: number; cy: number; z: number; minX: number; maxX: number; minY: number; maxY: number }>
    >();
    const downCandidates: Array<{ cx: number; cy: number; avgZ: number; area: number }> = [];

    for (let t = 0; t < triCount; t += stride) {
      const i0 = t * 3;
      v0.set(posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0)).applyMatrix4(xform);
      v1.set(posAttr.getX(i0 + 1), posAttr.getY(i0 + 1), posAttr.getZ(i0 + 1)).applyMatrix4(xform);
      v2.set(posAttr.getX(i0 + 2), posAttr.getY(i0 + 2), posAttr.getZ(i0 + 2)).applyMatrix4(xform);

      for (const vv of [v0, v1, v2]) {
        if (vv.x < minX) minX = vv.x;
        if (vv.x > maxX) maxX = vv.x;
        if (vv.y < minY) minY = vv.y;
        if (vv.y > maxY) maxY = vv.y;
        if (vv.z < minZ) minZ = vv.z;
        if (vv.z > maxZ) maxZ = vv.z;
        if (vv.z < modelMinZ) modelMinZ = vv.z;
      }

      e1.subVectors(v1, v0);
      e2.subVectors(v2, v0);
      nrm.crossVectors(e1, e2);
      const area = nrm.length() * 0.5 * stride;
      if (area <= 1e-6) continue;
      nrm.normalize();
      totalAreaMm2 += area;

      const avgZ = (v0.z + v1.z + v2.z) / 3;
      if (avgZ <= 0.35) {
        bedContactAreaMm2 += area;
      } else if (avgZ > 1.0 && nrm.z < -0.616) {
        // Steep overhang candidate (> 52 deg from vertical)
        downCandidates.push({
          cx: (v0.x + v1.x + v2.x) / 3,
          cy: (v0.y + v1.y + v2.y) / 3,
          avgZ,
          area,
        });
      } else if (nrm.z > 0.616) {
        const key = Math.round(avgZ * 2);
        let bucket = upBuckets.get(key);
        if (!bucket) {
          bucket = [];
          upBuckets.set(key, bucket);
        }
        bucket.push({
          ax: v0.x,
          ay: v0.y,
          bx: v1.x,
          by: v1.y,
          cx: v2.x,
          cy: v2.y,
          z: avgZ,
          minX: Math.min(v0.x, v1.x, v2.x) - 0.05,
          maxX: Math.max(v0.x, v1.x, v2.x) + 0.05,
          minY: Math.min(v0.y, v1.y, v2.y) - 0.05,
          maxY: Math.max(v0.y, v1.y, v2.y) + 0.05,
        });
      }
    }

    for (const d of downCandidates) {
      const baseKey = Math.round(d.avgZ * 2);
      let supported = false;
      for (let dk = -1; dk <= 1 && !supported; dk++) {
        const bucket = upBuckets.get(baseKey + dk);
        if (!bucket) continue;
        for (const u of bucket) {
          if (Math.abs(u.z - d.avgZ) > 0.45) continue;
          if (d.cx < u.minX || d.cx > u.maxX || d.cy < u.minY || d.cy > u.maxY) continue;
          // Exact 2D XY point-in-triangle check for centroid support
          const d1 = (d.cx - u.bx) * (u.ay - u.by) - (u.ax - u.bx) * (d.cy - u.by);
          const d2 = (d.cx - u.cx) * (u.by - u.cy) - (u.bx - u.cx) * (d.cy - u.cy);
          const d3 = (d.cx - u.ax) * (u.cy - u.ay) - (u.cx - u.ax) * (d.cy - u.ay);
          const hasNeg = d1 < -1e-4 || d2 < -1e-4 || d3 < -1e-4;
          const hasPos = d1 > 1e-4 || d2 > 1e-4 || d3 > 1e-4;
          if (!(hasNeg && hasPos)) {
            supported = true;
            break;
          }
        }
      }
      if (!supported) overhangAreaMm2 += d.area;
    }

    if (m.faceSlotMap && triCount <= 20000) {
      microIslandCount += countModelMicroIslands(m, 0.6);
    }
  }

  const maxHeightMm = Number.isFinite(maxZ) && Number.isFinite(minZ) ? Math.max(0, maxZ - Math.min(0, minZ)) : 0;
  const overhangPercent = totalAreaMm2 > 0 ? (overhangAreaMm2 / totalAreaMm2) * 100 : 0;
  const checks: PrintGuardCheck[] = [];

  // 1) Bed contact & floating check
  if (activeModels.length === 0) {
    checks.push({
      id: 'bed_contact',
      status: 'pass',
      title: 'Apoio na Mesa PEI',
      detail: 'Sem peças regulares para avaliar (calibração ativa).',
      penaltyPct: 0,
    });
  } else if (minZ > 0.15) {
    checks.push({
      id: 'bed_contact',
      status: 'fail',
      title: 'Peça flutuando acima da mesa',
      detail: `Base a Z=${minZ.toFixed(2)} mm. Risco alto de soltura / spaghetti.`,
      penaltyPct: 20,
      fixId: 'drop_to_bed',
      fixLabel: 'Apoiar Z=0',
    });
  } else {
    const slenderness = maxHeightMm / Math.max(1, Math.sqrt(Math.max(1, bedContactAreaMm2)));
    if ((bedContactAreaMm2 < 60 || slenderness > 3.2) && process.brimType === 'none') {
      checks.push({
        id: 'bed_contact',
        status: 'warn',
        title: 'Baixa adesão na mesa PEI',
        detail: `Área de contato ${bedContactAreaMm2.toFixed(0)} mm² (esbeltez ${slenderness.toFixed(1)}×) sem Brim.`,
        penaltyPct: 12,
        fixId: 'enable_brim',
        fixLabel: 'Ativar Brim 6mm',
      });
    } else {
      checks.push({
        id: 'bed_contact',
        status: 'pass',
        title: 'Apoio na Mesa PEI',
        detail: `Contato ${bedContactAreaMm2.toFixed(0)} mm² • Z=${Math.max(0, minZ).toFixed(2)} mm.`,
        penaltyPct: 0,
      });
    }
  }

  // 2) Overhangs > 52 deg without support
  if (overhangAreaMm2 > 18 && overhangPercent > 3.5 && !process.enableSupport) {
    checks.push({
      id: 'overhang_risk',
      status: 'warn',
      title: 'Balanços > 52° sem suporte',
      detail: `${overhangAreaMm2.toFixed(0)} mm² (${overhangPercent.toFixed(1)}%) sujeitos a queda/deformação.`,
      penaltyPct: 12,
      fixId: 'enable_tree_support',
      fixLabel: 'Ativar Suporte Árvore',
    });
  } else {
    checks.push({
      id: 'overhang_risk',
      status: 'pass',
      title: 'Balanços & Suportes',
      detail: process.enableSupport
        ? 'Suporte ativo protegendo áreas em balanço.'
        : `Baixo risco (${overhangPercent.toFixed(1)}% > 52°).`,
      penaltyPct: 0,
    });
  }

  // 3) AD5X volume bounds (220×220×220)
  if (
    activeModels.length > 0 &&
    (minX < -110.2 || maxX > 110.2 || minY < -110.2 || maxY > 110.2 || maxZ > 220.2)
  ) {
    checks.push({
      id: 'bed_bounds',
      status: 'fail',
      title: 'Peça fora do volume 220×220×220',
      detail: `Limites X[${minX.toFixed(0)},${maxX.toFixed(0)}] Y[${minY.toFixed(0)},${maxY.toFixed(0)}] Z=${maxZ.toFixed(0)} mm.`,
      penaltyPct: 25,
      fixId: 'auto_arrange',
      fixLabel: 'Auto-Organizar',
    });
  } else {
    checks.push({
      id: 'bed_bounds',
      status: 'pass',
      title: 'Volume AD5X (220³ mm)',
      detail: 'Todas as peças cabem com margem na mesa.',
      penaltyPct: 0,
    });
  }

  // 4) Multicolor Prime Tower & Dark→Light bleed guard
  const usedSlots = sliceResult?.usedSlots ?? Array.from(new Set(activeModels.map((m) => m.slotIndex)));
  if (usedSlots.length >= 2) {
    if (!flush.enablePrimeTower) {
      checks.push({
        id: 'ifs_prime_tower',
        status: 'warn',
        title: 'Torre de Prime desligada',
        detail: 'Impressão multicor sem torre pode gerar bolhas/falhas de pressão pós-corte.',
        penaltyPct: 6,
        fixId: 'enable_prime_tower',
        fixLabel: 'Ativar Torre Prime',
      });
    } else {
      checks.push({
        id: 'ifs_prime_tower',
        status: 'pass',
        title: 'Torre de Prime IFS',
        detail: `Ativa (${flush.primeTowerWidth} mm) estabilizando pressão após troca.`,
        penaltyPct: 0,
      });
    }

    let bleedRiskPair: string | null = null;
    for (const from of usedSlots) {
      for (const to of usedSlots) {
        if (from === to) continue;
        const sf = slots[from];
        const st = slots[to];
        if (!sf || !st) continue;
        const diff = luma(st.colorHex) - luma(sf.colorHex);
        const vol = (flush.matrix[from]?.[to] ?? 180) * flush.multiplier;
        if (diff > 110 && vol < 220) {
          bleedRiskPair = `C${from + 1}→C${to + 1} (${Math.round(vol)} mm³)`;
          break;
        }
      }
      if (bleedRiskPair) break;
    }
    if (bleedRiskPair) {
      checks.push({
        id: 'ifs_purge_bleed',
        status: 'warn',
        title: 'Risco de mancha escuro → claro',
        detail: `Purga baixa em ${bleedRiskPair}. Recomendado ≥ 220 mm³.`,
        penaltyPct: 5,
        fixId: 'auto_calc_flush',
        fixLabel: 'Purga Segura',
      });
    } else {
      checks.push({
        id: 'ifs_purge_bleed',
        status: 'pass',
        title: 'Matriz de Purga IFS',
        detail: 'Volumes suficientes entre tons escuros e claros.',
        penaltyPct: 0,
      });
    }
  }

  // 5) Material compatibility (TPU jam in IFS + mixed bed temps + live bay mismatch)
  const activeSlots = usedSlots.map((idx) => slots[idx]).filter(Boolean);
  const hasTpu = activeSlots.some((s) => String(s.material).toUpperCase().includes('TPU'));
  const bedTemps = activeSlots.map((s) => s.bedTemp);
  const bedSpread = bedTemps.length >= 2 ? Math.max(...bedTemps) - Math.min(...bedTemps) : 0;
  if (hasTpu && usedSlots.length >= 2) {
    checks.push({
      id: 'ifs_material_match',
      status: 'fail',
      title: 'TPU no módulo IFS multicor',
      detail: 'TPU macio pode enroscar no cortador/alimentador IFS. Use carretel externo.',
      penaltyPct: 18,
    });
  } else if (bedSpread > 25) {
    checks.push({
      id: 'ifs_material_match',
      status: 'warn',
      title: 'Materiais com mesa incompatível',
      detail: `Diferença de ${bedSpread}°C entre filamentos ativos (risco de warping/descolar).`,
      penaltyPct: 10,
    });
  } else if (isOnline && telemetry) {
    const mismatch = activeSlots.find((s) => {
      const bay = telemetry.ifsBays.find((b) => b.slotId === s.slotId);
      return bay && bay.loaded && !bay.materialName.toUpperCase().includes(s.material.toUpperCase().replace('HS-', ''));
    });
    if (mismatch) {
      checks.push({
        id: 'ifs_material_match',
        status: 'warn',
        title: 'Filamento diferente da baia AD5X',
        detail: `Canal C${mismatch.slotId} pede ${mismatch.material}, mas a baia física indica outro material.`,
        penaltyPct: 4,
      });
    } else {
      checks.push({
        id: 'ifs_material_match',
        status: 'pass',
        title: 'Compatibilidade IFS',
        detail: 'Temperaturas e materiais compatíveis com o módulo IFS.',
        penaltyPct: 0,
      });
    }
  } else {
    checks.push({
      id: 'ifs_material_match',
      status: 'pass',
      title: 'Compatibilidade IFS',
      detail: 'Materiais compatíveis para impressão conjunta na AD5X.',
      penaltyPct: 0,
    });
  }

  // 6) First layer speed & height safety
  if (process.firstLayerSpeed > 65 || process.firstLayerHeight < nozzleSize * 0.4) {
    checks.push({
      id: 'first_layer_safe',
      status: 'warn',
      title: '1ª camada agressiva',
      detail: `${process.firstLayerSpeed} mm/s • altura ${process.firstLayerHeight} mm (recomendado ≤ 60 mm/s).`,
      penaltyPct: 5,
      fixId: 'safe_first_layer',
      fixLabel: '1ª Camada Segura',
    });
  } else {
    checks.push({
      id: 'first_layer_safe',
      status: 'pass',
      title: '1ª Camada Segura (PEI)',
      detail: `${process.firstLayerSpeed} mm/s • ${process.firstLayerHeight} mm.`,
      penaltyPct: 0,
    });
  }

  // 7) Micro-islands check
  if (microIslandCount >= 4) {
    checks.push({
      id: 'micro_islands',
      status: 'warn',
      title: `${microIslandCount} micro-ilhas de cor (< 0.6 mm²)`,
      detail: 'Geram trocas IFS minúsculas, entupimento ou manchas na superfície.',
      penaltyPct: 5,
      fixId: 'clean_micro_islands',
      fixLabel: 'Limpar Ilhas',
    });
  } else {
    checks.push({
      id: 'micro_islands',
      status: 'pass',
      title: 'Limpeza de Micro-Ilhas',
      detail: microIslandCount === 0 ? 'Sem manchas isoladas.' : `${microIslandCount} detalhe(s) mínimo(s) aceitável(is).`,
      penaltyPct: 0,
    });
  }

  const totalPenalty = checks.reduce((acc, c) => acc + c.penaltyPct, 0);
  const scorePct = Math.max(0, Math.min(100, Math.round(100 - totalPenalty)));
  return {
    scorePct,
    targetPct: 96,
    ready: scorePct >= 96,
    checks,
    metrics: {
      bedContactAreaMm2: Number(bedContactAreaMm2.toFixed(1)),
      overhangAreaMm2: Number(overhangAreaMm2.toFixed(1)),
      overhangPercent: Number(overhangPercent.toFixed(1)),
      maxHeightMm: Number(maxHeightMm.toFixed(1)),
      microIslandCount,
    },
  };
}

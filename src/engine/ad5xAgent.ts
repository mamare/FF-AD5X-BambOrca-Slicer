import type {
  AD5XTelemetry,
  AgentAction,
  FirmwareMode,
  FlushSettings,
  IfsSlot,
  NozzleSize,
  ProcessSettings,
  SceneModel,
  SliceResult,
  WatchdogAlert,
} from '../types/slicer';

export interface AD5XAgentContext {
  firmwareMode: FirmwareMode;
  nozzleSize: NozzleSize;
  models: SceneModel[];
  slots: IfsSlot[];
  process: ProcessSettings;
  flush: FlushSettings;
  sliceResult: SliceResult | null;
  telemetry: AD5XTelemetry;
}

/**
 * Evaluates live AD5X telemetry and active slice metrics to produce real-time Watchdog alerts.
 */
export function evaluatePrintWatchdog(ctx: AD5XAgentContext): WatchdogAlert[] {
  const alerts: WatchdogAlert[] = [];
  const now = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const t = ctx.telemetry;

  if (t.status === 'error') {
    alerts.push({
      id: 'wd_printer_error',
      timestamp: now,
      severity: 'critical',
      title: 'Erro reportado pela Flashforge AD5X',
      detail: 'A impressora entrou em estado de erro. Verifique possível bloqueio no tubo 4-em-1 do IFS ou falha térmica.',
    });
  }

  if (t.status === 'printing' && t.nozzleTarget >= 180) {
    const diff = Math.abs(t.nozzleTemp - t.nozzleTarget);
    if (diff > 6) {
      alerts.push({
        id: 'wd_nozzle_drift',
        timestamp: now,
        severity: 'critical',
        title: `Oscilação térmica no bico (${t.nozzleTemp.toFixed(1)}°C vs alvo ${t.nozzleTarget}°C)`,
        detail: 'Diferença acima de 6°C durante impressão ativa. Considere pausar e verificar o termistor ou PID.',
      });
    }
  }

  if (t.status === 'printing' && t.bedTarget >= 45 && t.bedTarget - t.bedTemp > 5) {
    alerts.push({
      id: 'wd_bed_drop',
      timestamp: now,
      severity: 'warning',
      title: `Queda de temperatura na mesa PEI (${t.bedTemp.toFixed(1)}°C / ${t.bedTarget}°C)`,
      detail: 'Mesa abaixo do alvo pode causar descolamento (warping) em peças grandes na estrutura aberta da AD5X.',
    });
  }

  if (t.status === 'printing' && t.currentLayer > 3 && t.fanSpeedPercent < 40) {
    const activeSlot = ctx.slots.find((s) => s.material.includes('PLA'));
    if (activeSlot) {
      alerts.push({
        id: 'wd_low_fan_pla',
        timestamp: now,
        severity: 'warning',
        title: `Ventilação baixa (${t.fanSpeedPercent}%) na camada ${t.currentLayer}`,
        detail: 'A AD5X não possui fan auxiliar lateral; para PLA acima da camada 3 recomenda-se fan em 80–100%.',
      });
    }
  }

  if (ctx.sliceResult && ctx.sliceResult.filamentChanges > 0) {
    const wasteRatio =
      (ctx.sliceResult.purgeWeightGrams + ctx.sliceResult.primeTowerWeightGrams) /
      Math.max(0.1, ctx.sliceResult.totalWeightGrams);
    if (wasteRatio > 0.35) {
      alerts.push({
        id: 'wd_high_poop',
        timestamp: now,
        severity: 'warning',
        title: `Alto desperdício IFS detectado (${Math.round(wasteRatio * 100)}% do peso total)`,
        detail: `Purga + torre somam ${(ctx.sliceResult.purgeWeightGrams + ctx.sliceResult.primeTowerWeightGrams).toFixed(1)}g em ${ctx.sliceResult.filamentChanges} trocas. Use o otimizador Anti-Poop ou Z-Mod QuickSwap-5X.`,
      });
    }
  }

  return alerts;
}

/**
 * Generates system prompt with live AD5X telemetry and slicer snapshot for local open-source LLMs (Ollama / LM Studio).
 */
export function buildOpenSourceLlmSystemPrompt(ctx: AD5XAgentContext): string {
  const sliceSummary = ctx.sliceResult
    ? `Fatiamento ativo: ${ctx.sliceResult.totalLayers} camadas, ${ctx.sliceResult.totalWeightGrams}g totais (${ctx.sliceResult.modelWeightGrams}g peça, ${ctx.sliceResult.purgeWeightGrams}g purga, ${ctx.sliceResult.primeTowerWeightGrams}g torre), ${ctx.sliceResult.filamentChanges} trocas IFS, economia atual ${ctx.sliceResult.savedPurgeGrams}g (R$ ${ctx.sliceResult.savedCostBRL}).`
    : 'Nenhum fatiamento executado ainda.';

  return `Você é o Agente Especialista Open-Source do FF-AD5X BambOrca Slicer, focado 100% na impressora 3D Flashforge AD5X (CoreXY 220x220x220mm, hotend 300°C, 600mm/s, 20000mm/s², IFS 4 cores, sem fan auxiliar lateral).
Responda sempre em Português do Brasil, de forma técnica, direta e prática, focando em reduzir desperdício de purga ("poop") e maximizar qualidade/velocidade.

ESTADO ATUAL DO FATIADOR:
- Firmware selecionado: ${ctx.firmwareMode === 'stock' ? 'Original Stock IFS (porta 8898, .gcode.3mf)' : 'Z-Mod Klipper + QuickSwap-5X + KAMP (porta 7125)'}
- Bico: ${ctx.nozzleSize}mm | Camada: ${ctx.process.layerHeight}mm | Velocidade parede externa: ${ctx.process.outerWallSpeed}mm/s | Aceleração: ${ctx.process.normalAccel}mm/s²
- Anti-Poop: multiplicador=${ctx.flush.multiplier}, flushIntoInfill=${ctx.flush.flushIntoInfill}, flushIntoSupport=${ctx.flush.flushIntoSupport}, retractBeforeCut=${ctx.flush.retractBeforeCutMm}mm
- Canais IFS: ${ctx.slots.map((s) => `C${s.slotId}=${s.material} (${s.nozzleTemp}°C, PA=${s.pressureAdvance}, Flow=${s.flowRatio})`).join(' | ')}
- Objetos na mesa: ${ctx.models.map((m) => `${m.name} (${m.dimensions.join('x')}mm)`).join(', ') || 'nenhum'}
- ${sliceSummary}
- Telemetria da AD5X: status=${ctx.telemetry.status}, bico=${ctx.telemetry.nozzleTemp}/${ctx.telemetry.nozzleTarget}°C, mesa=${ctx.telemetry.bedTemp}/${ctx.telemetry.bedTarget}°C, progresso=${ctx.telemetry.progress}% (camada ${ctx.telemetry.currentLayer}/${ctx.telemetry.totalLayers}).`;
}

/**
 * Built-in deterministic AD5X expert engine (100% offline, open-source, zero external LLM needed).
 * Analyzes user query + full slicer/printer context and returns tailored advice + 1-click executable actions.
 */
export function runBuiltinAD5XAgent(
  prompt: string,
  ctx: AD5XAgentContext
): { reply: string; actions: AgentAction[] } {
  const q = prompt.toLowerCase();
  const actions: AgentAction[] = [];

  // 1. Waste / Poop / Purge Optimization
  if (
    q.includes('desperd') ||
    q.includes('poop') ||
    q.includes('purga') ||
    q.includes('econom') ||
    q.includes('ifs')
  ) {
    const sr = ctx.sliceResult;
    const statsLine = sr
      ? `No fatiamento atual você tem **${sr.filamentChanges} trocas IFS**, gastando **${sr.purgeWeightGrams.toFixed(1)}g de purga** + **${sr.primeTowerWeightGrams.toFixed(1)}g na torre** (já economizando ${sr.savedPurgeGrams.toFixed(1)}g vs padrão Stock).`
      : 'Fatie sua mesa primeiro para eu calcular exatamente quantos gramas de purga podemos cortar.';

    actions.push({
      id: 'act_antipoop',
      label: 'Aplicar Preset Anti-Poop Máximo',
      description: 'Ativa Purga no Preenchimento + Suportes + Matriz Perceptual + Early Park',
      kind: 'optimize_antipoop',
    });

    if (ctx.firmwareMode === 'stock') {
      actions.push({
        id: 'act_zmod',
        label: 'Ativar Modo Z-Mod + QuickSwap-5X',
        description: 'Libera Retract-Before-Cut (16mm) e reduz tempo de troca de 66s para 38s',
        kind: 'switch_zmod_quickswap',
      });
    }

    actions.push({
      id: 'act_calib_flush',
      label: 'Gerar Escada de Purga IFS',
      description: 'Imprime teste 2 cores (80→430 mm³) para achar o mínimo sem mancha',
      kind: 'generate_calibration',
      payload: { type: 'ifs_flush' },
    });

    return {
      reply: `**Análise Anti-Desperdício (Flashforge AD5X IFS)**\n\n${statsLine}\n\nPara derrubar o desperdício na AD5X:\n1. **Purga no Preenchimento + Suportes**: redireciona até 30% da purga para o interior invisível da peça.\n2. **Calibrar Escada de Purga IFS**: descubra o volume mínimo real entre sua cor mais escura e a mais clara.\n3. **Firmware Z-Mod + QuickSwap-5X**: libera *Retract-Before-Cut* (puxa 16 mm antes da lâmina cortar), economizando **45% a 60% de purga** e cortando cada troca de **66s → 38s**.\n4. **Orientação na mesa**: girar peças para reduzir trocas por camada é a otimização mais poderosa em multicolorido.`,
      actions,
    };
  }

  // 2. Z-Mod / Firmware / Performance
  if (q.includes('z-mod') || q.includes('zmod') || q.includes('firmware') || q.includes('quickswap') || q.includes('veloc') || q.includes('perf')) {
    actions.push({
      id: 'act_zmod_perf',
      label: 'Ativar Modo Z-Mod + QuickSwap-5X + KAMP',
      description: 'Habilita macros Klipper, KAMP e Retract-Before-Cut',
      kind: 'switch_zmod_quickswap',
    });
    actions.push({
      id: 'act_turbo',
      label: 'Aplicar Perfil Turbo CoreXY (220/300 mm/s)',
      description: 'Maximiza velocidade respeitando limite de 20.000 mm/s² e proteção de overhang',
      kind: 'apply_speed_profile',
    });
    actions.push({
      id: 'act_mvs',
      label: 'Gerar Teste Fluxo Volumétrico (MVS)',
      description: 'Descobre o limite real em mm³/s do seu filamento no hotend 300 °C',
      kind: 'generate_calibration',
      payload: { type: 'max_volumetric' },
    });

    return {
      reply: `**Otimização Máxima de Performance & Firmware na AD5X**\n\nComo sua AD5X tem apenas 2 semanas, o melhor caminho progressivo é:\n- **Hoje (Stock Firmware)**: use sempre exportação **.gcode.3mf** (habilita remapeamento IFS na tela), calibre **Fluxo + Pressure Advance + MVS**, e mantenha *Desacelerar em Overhangs* ativo (pois a AD5X não tem ventoinha auxiliar lateral).\n- **Upgrade de Alto Impacto (Z-Mod + QuickSwap-5X)**: é reversível para o Stock e desbloqueia:\n  • **QuickSwap-5X**: troca de cor paralela (**66s → 38s**)\n  • **Retract-Before-Cut (16 mm)**: corta desperdício de purga em até **55%**\n  • **KAMP**: nivelamento adaptativo apenas na área da peça (3× mais rápido)\n  • **Fluidd / Moonraker (porta 7125)**: controle total de Input Shaper e macros direto deste app.`,
      actions,
    };
  }

  // 3. Print Monitoring / Telemetry / Troubleshooting
  if (q.includes('impres') || q.includes('monitor') || q.includes('status') || q.includes('diag') || q.includes('erro') || q.includes('bolha') || q.includes('teia')) {
    const t = ctx.telemetry;
    const alerts = evaluatePrintWatchdog(ctx);
    if (t.status === 'printing') {
      actions.push({
        id: 'act_pause_print',
        label: 'Pausar Impressão na AD5X',
        description: 'Envia comando de pausa segura via LAN',
        kind: 'pause_printer',
      });
    }
    actions.push({
      id: 'act_calib_retract',
      label: 'Gerar Torre de Retração (Anti-Teias)',
      description: 'Testa 0.2→1.6 mm para o Direct Drive da AD5X',
      kind: 'generate_calibration',
      payload: { type: 'retraction' },
    });

    const alertSummary =
      alerts.length > 0
        ? `\n\n**Alertas do Watchdog (${alerts.length}):**\n${alerts.map((a) => `- [${a.severity.toUpperCase()}] ${a.title}: ${a.detail}`).join('\n')}`
        : '\n\n**Watchdog Ativo:** Nenhuma anomalia térmica ou de fluxo detectada no momento.';

    return {
      reply: `**Monitoramento em Tempo Real — ${t.printerName}**\n\n- **Estado:** ${t.status.toUpperCase()} (${t.progress}% • Camada ${t.currentLayer}/${t.totalLayers})\n- **Bico:** ${t.nozzleTemp.toFixed(1)}°C / ${t.nozzleTarget}°C | **Mesa:** ${t.bedTemp.toFixed(1)}°C / ${t.bedTarget}°C | **Fan:** ${t.fanSpeedPercent}%${alertSummary}\n\nSe notar bolhas nas trocas de cor, mantenha **Estacionamento Antecipado (Early Nozzle Park)** ativado; se notar teias (stringing), rode a Torre de Retração (ideal na AD5X Direct Drive: **0.6–1.0 mm**).`,
      actions,
    };
  }

  // 4. Default Full Audit of Current Plate / Slice
  const sr = ctx.sliceResult;
  const issues: string[] = [];

  if (!ctx.process.overhangSlowdown) {
    issues.push('Desaceleração em overhangs está **desligada** (risco na AD5X por não ter fan auxiliar).');
    actions.push({
      id: 'act_overhang',
      label: 'Ativar Proteção de Overhang AD5X',
      description: 'Liga desaceleração automática em balanços',
      kind: 'enable_overhang_protection',
    });
  }

  if (!ctx.flush.flushIntoInfill || ctx.flush.multiplier > 0.8) {
    issues.push('Otimizador Anti-Poop pode ser mais agressivo (Purga no preenchimento + multiplicador otimizado).');
    actions.push({
      id: 'act_opt_plate',
      label: 'Otimizar Purga IFS da Mesa',
      description: 'Ativa Purga no Infill/Suporte e recalcula Matriz 4×4',
      kind: 'optimize_antipoop',
    });
  }

  if (ctx.models.some((m) => m.dimensions[2] * m.scale[2] > 28) && !ctx.process.enableSupport) {
    actions.push({
      id: 'act_support',
      label: 'Ativar Suporte Árvore Orgânico',
      description: 'Protege peças altas/complexas com remoção fácil',
      kind: 'enable_supports',
    });
  }

  actions.push({
    id: 'act_calib_pa',
    label: 'Calibrar Pressure Advance (AD5X)',
    description: 'Melhora quinas em alta aceleração CoreXY',
    kind: 'generate_calibration',
    payload: { type: 'pressure_advance' },
  });

  const summary = sr
    ? `**Auditoria do Fatiamento Atual**\n- **Camadas:** ${sr.totalLayers} | **Peso:** ${sr.totalWeightGrams}g (R$ ${sr.totalCostBRL.toFixed(2)})\n- **Trocas IFS:** ${sr.filamentChanges} | **Purga:** ${sr.purgeWeightGrams}g | **Economia Anti-Poop:** -${sr.savedPurgeGrams}g\n- **Modo:** ${ctx.firmwareMode === 'stock' ? 'Firmware Stock IFS' : 'Z-Mod + QuickSwap-5X'}`
    : `**Auditoria da Mesa AD5X (${ctx.models.length} objeto(s))**\n- Bico **${ctx.nozzleSize} mm**, camada **${ctx.process.layerHeight} mm**, velocidade externa **${ctx.process.outerWallSpeed} mm/s**.\n- Clique em **Fatiar Mesa** para eu analisar o consumo exato de cada canal IFS e a purga.`;

  const findingsText =
    issues.length > 0
      ? `\n\n**Pontos de Otimização Encontrados:**\n${issues.map((i) => `• ${i}`).join('\n')}`
      : '\n\n**Tudo bem equilibrado!** Suas configurações atuais respeitam bem os limites mecânicos e térmicos da Flashforge AD5X.';

  return {
    reply: `${summary}${findingsText}\n\nVocê pode aplicar minhas sugestões abaixo com 1 clique ou conectar um modelo **Ollama open-source local** na aba *Motor IA* deste painel.`,
    actions,
  };
}

import dgram from 'dgram';
import http from 'http';
import net from 'net';

export interface AD5XConnectionConfig {
  ip: string;
  port?: number;
  tcpPort?: number;
  serialNumber: string;
  checkCode: string;
}

export interface AD5XIfsBayTelemetry {
  slotId: number; // 1..4
  loaded: boolean;
  materialName: string;
  colorHex: string;
  active: boolean;
}

export interface AD5XTelemetry {
  online: boolean;
  printerName: string;
  firmwareVersion: string;
  status: 'idle' | 'printing' | 'paused' | 'calibrating' | 'heating' | 'error' | 'offline';
  nozzleTemp: number;
  nozzleTarget: number;
  bedTemp: number;
  bedTarget: number;
  progress: number;
  currentLayer: number;
  totalLayers: number;
  currentFile: string;
  fanSpeedPercent: number;
  ledOn: boolean;
  cameraStreamUrl: string;
  ifsBays: AD5XIfsBayTelemetry[];
  rawMessage?: string;
}

export interface AD5XMaterialMapping {
  toolId: number; // 0..3
  slotId: number; // 1..4
  materialName: string;
  toolMaterialColor: string;
  slotMaterialColor: string;
}

export interface AD5XUploadRequest {
  config: AD5XConnectionConfig;
  fileName: string;
  fileBuffer: Buffer;
  printNow: boolean;
  levelingBeforePrint: boolean;
  flowCalibration: boolean;
  useMatlStation: boolean;
  gcodeToolCnt: number;
  materialMappings: AD5XMaterialMapping[];
}

export interface DiscoveredPrinter {
  ip: string;
  name: string;
  serialNumber: string;
  port: number;
}

function postJson8898(
  ip: string,
  path: string,
  payload: Record<string, unknown>,
  timeoutMs = 5000,
  port = 8898
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: ip,
        port,
        path,
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf-8');
          try {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            resolve(parsed);
          } catch {
            reject(new Error(`Resposta inválida da AD5X (HTTP ${res.statusCode}): ${raw.slice(0, 160)}`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Tempo limite esgotado ao conectar em ${ip}:${port}`));
    });
    req.on('error', (err) => reject(err));
    req.write(body);
    req.end();
  });
}

function parseIfsBays(detail: Record<string, unknown>): AD5XIfsBayTelemetry[] {
  const matlInfo = detail.matlStationInfo as Record<string, unknown> | undefined;
  const rawSlots = (matlInfo?.slotInfos ?? detail.slotInfos) as Array<Record<string, unknown>> | undefined;
  const currentSlot = Number(matlInfo?.currentSlot || matlInfo?.currentLoadSlot || 0);

  if (Array.isArray(rawSlots) && rawSlots.length > 0) {
    return [1, 2, 3, 4].map((slotId) => {
      const match = rawSlots.find((s) => Number(s.slotId ?? s.id) === slotId) ?? rawSlots[slotId - 1];
      const hasFilament = Boolean(match?.hasFilament ?? match?.loaded ?? (match?.materialName && match.materialName !== ''));
      const rawColor = String(match?.materialColor ?? match?.color ?? '#64748b').split(';')[0].trim();
      const cleaned = rawColor.replace(/^#/, '').replace(/^0x/i, '');
      const colorHex = /^[0-9a-fA-F]{6}$/.test(cleaned)
        ? `#${cleaned.toLowerCase()}`
        : rawColor.startsWith('#') && rawColor.length >= 4
          ? rawColor.slice(0, 7)
          : '#64748b';
      return {
        slotId,
        loaded: hasFilament,
        materialName: String(match?.materialName ?? (hasFilament ? 'PLA' : 'Vazio')),
        colorHex,
        active: currentSlot === slotId,
      };
    });
  }

  return [1, 2, 3, 4].map((slotId) => ({
    slotId,
    loaded: false,
    materialName: 'Desconhecido',
    colorHex: '#64748b',
    active: false,
  }));
}

function mapPrinterStatus(rawStatus: unknown): AD5XTelemetry['status'] {
  const s = String(rawStatus ?? '').toLowerCase();
  if (s.includes('print') || s === 'building' || s === 'busy') return 'printing';
  if (s.includes('pause')) return 'paused';
  if (s.includes('calibrat') || s.includes('level')) return 'calibrating';
  if (s.includes('heat')) return 'heating';
  if (s.includes('error') || s.includes('fail')) return 'error';
  if (s.includes('ready') || s.includes('idle') || s === 'completed') return 'idle';
  return 'idle';
}

export async function getAD5XDetail(config: AD5XConnectionConfig): Promise<AD5XTelemetry> {
  const res = await postJson8898(
    config.ip,
    '/detail',
    {
      serialNumber: config.serialNumber,
      checkCode: config.checkCode,
    },
    5000,
    config.port ?? 8898
  );

  if (res.code !== undefined && Number(res.code) !== 0) {
    throw new Error(String(res.message ?? `Erro Flashforge API código ${res.code}`));
  }

  const d = (res.detail ?? res) as Record<string, unknown>;
  const rawNozzle = d.rightTemp ?? d.nozzleTemp ?? d.extruderTemp ?? d.leftTemp ?? 0;
  const rawNozzleTarget =
    d.rightTargetTemp ?? d.nozzleTargetTemp ?? d.extruderTargetTemp ?? d.leftTargetTemp ?? 0;
  const rawFan = Number(d.coolingFanSpeed ?? d.coolingFanLeftSpeed ?? d.fanSpeed ?? 0);
  const fanSpeedPercent = rawFan > 100 ? Math.round((rawFan / 255) * 100) : Math.round(rawFan);
  const rawProg = Number(d.printProgress ?? 0);

  return {
    online: true,
    printerName: String(d.name ?? 'Flashforge AD5X'),
    firmwareVersion: String(d.firmwareVersion ?? 'Stock Firmware'),
    status: mapPrinterStatus(d.status),
    nozzleTemp: Number(rawNozzle),
    nozzleTarget: Number(rawNozzleTarget),
    bedTemp: Number(d.platTemp ?? 0),
    bedTarget: Number(d.platTargetTemp ?? 0),
    progress: Math.round(rawProg * (rawProg <= 1 && rawProg > 0 ? 100 : 1)),
    currentLayer: Number(d.printLayer ?? 0),
    totalLayers: Number(d.targetPrintLayer ?? 0),
    currentFile: String(d.printFileName ?? ''),
    fanSpeedPercent,
    ledOn: String(d.lightStatus ?? '').toLowerCase() === 'open' || d.lightStatus === 1,
    cameraStreamUrl: String(d.cameraStreamUrl ?? ''),
    ifsBays: parseIfsBays(d),
  };
}

export async function sendAD5XControl(
  config: AD5XConnectionConfig,
  command: 'pause' | 'resume' | 'cancel' | 'led_on' | 'led_off'
): Promise<{ ok: boolean; message: string }> {
  let cmd = 'jobCtl_cmd';
  let args: Record<string, unknown> = {};

  if (command === 'pause') {
    args = { jobID: '', action: 'pause' };
  } else if (command === 'resume') {
    args = { jobID: '', action: 'continue' };
  } else if (command === 'cancel') {
    args = { jobID: '', action: 'cancel' };
  } else if (command === 'led_on') {
    cmd = 'lightControl_cmd';
    args = { status: 'open' };
  } else if (command === 'led_off') {
    cmd = 'lightControl_cmd';
    args = { status: 'close' };
  }

  const res = await postJson8898(
    config.ip,
    '/control',
    {
      serialNumber: config.serialNumber,
      checkCode: config.checkCode,
      payload: { cmd, args },
    },
    5000,
    config.port ?? 8898
  );

  const ok = res.code === undefined || Number(res.code) === 0;
  return {
    ok,
    message: ok ? `Comando "${command}" enviado para AD5X.` : String(res.message ?? 'Falha ao enviar comando.'),
  };
}

/**
 * Sends `temperatureCtl_cmd` to AD5X Stock API.
 * Per spec: 0°C -> -100 (heater off), omitted/undefined -> -200 (no change).
 */
export async function setAD5XTemperature(
  config: AD5XConnectionConfig,
  targets: { nozzle?: number; bed?: number }
): Promise<{ ok: boolean; message: string }> {
  const rightNozzle =
    targets.nozzle === undefined ? -200 : targets.nozzle <= 0 ? -100 : Math.min(300, Math.round(targets.nozzle));
  const platform =
    targets.bed === undefined ? -200 : targets.bed <= 0 ? -100 : Math.min(110, Math.round(targets.bed));

  const res = await postJson8898(
    config.ip,
    '/control',
    {
      serialNumber: config.serialNumber,
      checkCode: config.checkCode,
      payload: {
        cmd: 'temperatureCtl_cmd',
        args: {
          platform,
          rightNozzle,
          leftNozzle: -200,
          chamber: -200,
        },
      },
    },
    5000,
    config.port ?? 8898
  );

  const ok = res.code === undefined || Number(res.code) === 0;
  return {
    ok,
    message: ok
      ? `Temperatura AD5X ajustada (Bico: ${targets.nozzle ?? '—'}°C, Mesa: ${targets.bed ?? '—'}°C).`
      : String(res.message ?? 'Falha ao ajustar temperatura na AD5X.'),
  };
}

export async function homeAD5X(config: AD5XConnectionConfig): Promise<{ ok: boolean; message: string }> {
  const res = await postJson8898(
    config.ip,
    '/control',
    {
      serialNumber: config.serialNumber,
      checkCode: config.checkCode,
      payload: { cmd: 'homingCtrl_cmd', args: {} },
    },
    8000,
    config.port ?? 8898
  );
  const ok = res.code === undefined || Number(res.code) === 0;
  return {
    ok,
    message: ok ? 'Comando Home (G28) enviado para AD5X.' : String(res.message ?? 'Falha ao executar Home.'),
  };
}

export async function controlAD5XIfs(
  config: AD5XConnectionConfig,
  action: 'load' | 'unload' | 'cancel',
  slot: 1 | 2 | 3 | 4
): Promise<{ ok: boolean; message: string }> {
  const actionCode = action === 'load' ? 0 : action === 'unload' ? 1 : 2;
  const res = await postJson8898(
    config.ip,
    '/control',
    {
      serialNumber: config.serialNumber,
      checkCode: config.checkCode,
      payload: {
        cmd: 'ms_cmd',
        args: { action: actionCode, slot },
      },
    },
    8000,
    config.port ?? 8898
  );
  const ok = res.code === undefined || Number(res.code) === 0;
  return {
    ok,
    message: ok
      ? `IFS Bay ${slot}: comando "${action}" enviado.`
      : String(res.message ?? `Falha ao controlar IFS Bay ${slot}.`),
  };
}

export async function configureAD5XIfsSlot(
  config: AD5XConnectionConfig,
  slot: 1 | 2 | 3 | 4,
  materialName: string,
  colorHex: string
): Promise<{ ok: boolean; message: string }> {
  const res = await postJson8898(
    config.ip,
    '/control',
    {
      serialNumber: config.serialNumber,
      checkCode: config.checkCode,
      payload: {
        cmd: 'msConfig_cmd',
        args: { slot, mt: materialName, rgb: colorHex },
      },
    },
    5000,
    config.port ?? 8898
  );
  const ok = res.code === undefined || Number(res.code) === 0;
  return {
    ok,
    message: ok
      ? `IFS Bay ${slot} configurado (${materialName} ${colorHex}).`
      : String(res.message ?? `Falha ao configurar IFS Bay ${slot}.`),
  };
}

export async function listAD5XFiles(
  config: AD5XConnectionConfig
): Promise<{ ok: boolean; files: string[]; error?: string }> {
  try {
    const res = await postJson8898(
      config.ip,
      '/gcodeList',
      {
        serialNumber: config.serialNumber,
        checkCode: config.checkCode,
      },
      5000,
      config.port ?? 8898
    );
    if (res.code !== undefined && Number(res.code) !== 0) {
      return { ok: false, files: [], error: String(res.message ?? `Código ${res.code}`) };
    }
    const rawList = (res.gcodeList ?? res.files ?? []) as Array<string | { name?: string; fileName?: string }>;
    const files = Array.isArray(rawList)
      ? rawList.map((item) => (typeof item === 'string' ? item : String(item?.fileName ?? item?.name ?? ''))).filter(Boolean)
      : [];
    return { ok: true, files };
  } catch (err) {
    return { ok: false, files: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export async function uploadAndPrintAD5X(reqData: AD5XUploadRequest): Promise<{ ok: boolean; message: string }> {
  const { config, fileName, fileBuffer, printNow, levelingBeforePrint, flowCalibration, useMatlStation, gcodeToolCnt, materialMappings } = reqData;

  const encodedMappings = Buffer.from(JSON.stringify(materialMappings), 'utf-8').toString('base64');
  const boundary = `----BambOrcaAD5X${Date.now()}`;
  const safeFileName = fileName.replace(/["\r\n]/g, '_');
  const partHead = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="gcodeFile"; filename="${safeFileName}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    'utf-8'
  );
  const partTail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');
  const multipartBody = Buffer.concat([partHead, fileBuffer, partTail]);

  const uploadRes = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const req = http.request(
      {
        hostname: config.ip,
        port: config.port ?? 8898,
        path: '/uploadGcode',
        method: 'POST',
        timeout: 60000,
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': multipartBody.length,
          serialNumber: config.serialNumber,
          checkCode: config.checkCode,
          fileSize: String(fileBuffer.length),
          printNow: String(Boolean(printNow)).toLowerCase(),
          levelingBeforePrint: String(Boolean(levelingBeforePrint)).toLowerCase(),
          flowCalibration: String(Boolean(flowCalibration)).toLowerCase(),
          firstLayerInspection: 'false',
          timeLapseVideo: 'false',
          useMatlStation: String(Boolean(useMatlStation)).toLowerCase(),
          gcodeToolCnt: String(Math.max(1, Math.min(4, gcodeToolCnt))),
          materialMappings: encodedMappings,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf-8');
          try {
            resolve(JSON.parse(raw) as Record<string, unknown>);
          } catch {
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
              resolve({ code: 0, message: 'Upload concluído' });
            } else {
              reject(new Error(`Falha no upload HTTP ${res.statusCode}: ${raw.slice(0, 180)}`));
            }
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Tempo limite esgotado durante envio do arquivo para a AD5X.'));
    });
    req.on('error', (err) => reject(err));
    req.write(multipartBody);
    req.end();
  });

  if (uploadRes.code !== undefined && Number(uploadRes.code) !== 0) {
    return {
      ok: false,
      message: String(uploadRes.message ?? `AD5X recusou o arquivo (código ${uploadRes.code})`),
    };
  }

  return {
    ok: true,
    message: printNow
      ? `Arquivo "${fileName}" enviado e impressão iniciada na AD5X (IFS ${useMatlStation ? 'ativo' : 'desativado'}).`
      : `Arquivo "${fileName}" salvo na memória interna da AD5X.`,
  };
}

export function queryTcp8899(ip: string, command = '~M115\r\n', timeoutMs = 3000, tcpPort = 8899): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let output = '';

    socket.setTimeout(timeoutMs);
    socket.connect(tcpPort, ip, () => {
      socket.write(command);
    });

    socket.on('data', (chunk) => {
      output += chunk.toString('utf-8');
      if (output.includes('ok')) {
        socket.end();
      }
    });

    socket.on('close', () => resolve(output.trim()));
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error(`Sem resposta TCP na porta ${tcpPort} (${ip})`));
    });
    socket.on('error', (err) => reject(err));
  });
}

export async function sendTcp8899Gcode(
  ip: string,
  rawCmd: string,
  tcpPort = 8899
): Promise<{ ok: boolean; message: string }> {
  const trimmed = rawCmd.trim();
  if (!trimmed) return { ok: false, message: 'Comando vazio.' };
  const formatted = `${trimmed.startsWith('~') ? trimmed : `~${trimmed}`}\r\n`;
  try {
    const output = await queryTcp8899(ip, formatted, 4000, tcpPort);
    return { ok: true, message: output || `Comando TCP enviado: ${trimmed}` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

function checkTcpPort(ip: string, port: number, timeoutMs = 1600): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, ip);
  });
}

export interface PortScanResult {
  port: number;
  label: string;
  open: boolean;
}

export async function scanPrinterPorts(ip: string): Promise<PortScanResult[]> {
  const targets = [
    { port: 8898, label: 'Stock HTTP API (LAN Mode)' },
    { port: 8899, label: 'Stock TCP G-code' },
    { port: 7125, label: 'Z-Mod / Moonraker API' },
    { port: 80, label: 'Fluidd / Mainsail Web' },
    { port: 8080, label: 'Câmera MJPEG (Opcional)' },
  ];
  return Promise.all(
    targets.map(async (t) => ({
      ...t,
      open: await checkTcpPort(ip, t.port),
    }))
  );
}

/**
 * Fallback telemetry over legacy TCP 8899 (~M105 + ~M27) when Stock LAN HTTP 8898 is closed.
 */
export async function getTcp8899Telemetry(ip: string, tcpPort = 8899): Promise<AD5XTelemetry> {
  const m105 = await queryTcp8899(ip, '~M105\r\n', 2500, tcpPort);
  let m27 = '';
  try {
    m27 = await queryTcp8899(ip, '~M27\r\n', 2500, tcpPort);
  } catch {
    // ignore
  }
  const t0Match = m105.match(/T0?:([\d.]+)\s*\/\s*([\d.]+)/i);
  const bMatch = m105.match(/B:([\d.]+)\s*\/\s*([\d.]+)/i);
  const progMatch = m27.match(/SD printing byte\s+(\d+)\s*\/\s*(\d+)/i);
  const layerMatch = m27.match(/Layer:\s*(\d+)\s*\/\s*(\d+)/i);

  const curBytes = progMatch ? Number(progMatch[1]) : 0;
  const totBytes = progMatch ? Number(progMatch[2]) : 0;
  const progress = totBytes > 0 ? Math.round((curBytes / totBytes) * 100) : 0;
  const isPrinting = totBytes > 0 && curBytes < totBytes;

  return {
    online: true,
    printerName: 'Flashforge AD5X (TCP 8899 Fallback)',
    firmwareVersion: 'Stock FW (Ative LAN Mode ou Z-Mod p/ IFS completo)',
    status: isPrinting ? 'printing' : 'idle',
    nozzleTemp: t0Match ? Number(t0Match[1]) : 0,
    nozzleTarget: t0Match ? Number(t0Match[2]) : 0,
    bedTemp: bMatch ? Number(bMatch[1]) : 0,
    bedTarget: bMatch ? Number(bMatch[2]) : 0,
    progress,
    currentLayer: layerMatch ? Number(layerMatch[1]) : 0,
    totalLayers: layerMatch ? Number(layerMatch[2]) : 0,
    currentFile: isPrinting ? 'Impressão ativa (TCP 8899)' : '',
    fanSpeedPercent: 0,
    ledOn: false,
    cameraStreamUrl: '',
    ifsBays: [1, 2, 3, 4].map((slotId) => ({
      slotId,
      loaded: true,
      materialName: 'IFS (via 8898/Z-Mod)',
      colorHex: '#64748b',
      active: false,
    })),
  };
}

export function discoverAD5XPrinters(timeoutMs = 2500): Promise<DiscoveredPrinter[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredPrinter>();
    const socket = dgram.createSocket('udp4');

    socket.on('error', () => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(Array.from(found.values()));
    });

    socket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf-8').replace(/\0/g, ' ').trim();
      const serialMatch = text.match(/SN[A-Z0-9]{6,}/i) ?? text.match(/[A-Z0-9]{10,}/);
      const nameMatch = text.match(/AD5X[^\s]*/i) ?? text.match(/FlashForge[^\r\n]*/i);
      found.set(rinfo.address, {
        ip: rinfo.address,
        name: nameMatch ? nameMatch[0] : 'Flashforge AD5X',
        serialNumber: serialMatch ? serialMatch[0] : '',
        port: 8898,
      });
    });

    socket.bind(() => {
      try {
        socket.setBroadcast(true);
        const probe = Buffer.from('c0a800de46500000', 'hex');
        socket.send(probe, 0, probe.length, 19000, '255.255.255.255');
        socket.send(Buffer.from('~M115\r\n'), 8899, '255.255.255.255');
      } catch {
        // ignore broadcast errors in restricted networks
      }
    });

    setTimeout(() => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(Array.from(found.values()));
    }, timeoutMs);
  });
}

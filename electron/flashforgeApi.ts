import dgram from 'dgram';
import http from 'http';
import net from 'net';

export interface AD5XConnectionConfig {
  ip: string;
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
  timeoutMs = 5000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: ip,
        port: 8898,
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
      reject(new Error(`Tempo limite esgotado ao conectar em ${ip}:8898`));
    });
    req.on('error', (err) => reject(err));
    req.write(body);
    req.end();
  });
}

function parseIfsBays(detail: Record<string, unknown>): AD5XIfsBayTelemetry[] {
  const matlInfo = detail.matlStationInfo as Record<string, unknown> | undefined;
  const rawSlots = (matlInfo?.slotInfos ?? detail.slotInfos) as Array<Record<string, unknown>> | undefined;
  const currentSlot = Number(matlInfo?.currentSlot ?? 0);

  if (Array.isArray(rawSlots) && rawSlots.length > 0) {
    return [1, 2, 3, 4].map((slotId) => {
      const match = rawSlots.find((s) => Number(s.slotId ?? s.id) === slotId) ?? rawSlots[slotId - 1];
      const hasFilament = Boolean(match?.hasFilament ?? match?.loaded ?? (match?.materialName && match.materialName !== ''));
      const rawColor = String(match?.materialColor ?? match?.color ?? '#64748b');
      const colorHex = rawColor.startsWith('#') ? rawColor : `#${rawColor.replace(/^0x/, '').slice(0, 6) || '64748b'}`;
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
  const res = await postJson8898(config.ip, '/detail', {
    serialNumber: config.serialNumber,
    checkCode: config.checkCode,
  });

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

  const res = await postJson8898(config.ip, '/control', {
    serialNumber: config.serialNumber,
    checkCode: config.checkCode,
    payload: { cmd, args },
  });

  const ok = res.code === undefined || Number(res.code) === 0;
  return {
    ok,
    message: ok ? `Comando "${command}" enviado para AD5X.` : String(res.message ?? 'Falha ao enviar comando.'),
  };
}

export async function uploadAndPrintAD5X(reqData: AD5XUploadRequest): Promise<{ ok: boolean; message: string }> {
  const { config, fileName, fileBuffer, printNow, levelingBeforePrint, flowCalibration, useMatlStation, gcodeToolCnt, materialMappings } = reqData;

  const encodedMappings = Buffer.from(JSON.stringify(materialMappings), 'utf-8').toString('base64');

  const uploadRes = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const req = http.request(
      {
        hostname: config.ip,
        port: 8898,
        path: '/uploadGcode',
        method: 'POST',
        timeout: 60000,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': fileBuffer.length,
          serialNumber: config.serialNumber,
          checkCode: config.checkCode,
          fileSize: String(fileBuffer.length),
          printNow: String(printNow),
          levelingBeforePrint: String(levelingBeforePrint),
          flowCalibration: String(flowCalibration),
          useMatlStation: String(useMatlStation),
          gcodeToolCnt: String(gcodeToolCnt),
          materialMappings: encodedMappings,
          'Content-Disposition': `attachment; filename="${encodeURIComponent(fileName)}"`,
          fileName: encodeURIComponent(fileName),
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
    req.write(fileBuffer);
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

export function queryTcp8899(ip: string, command = '~M115\r\n', timeoutMs = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let output = '';

    socket.setTimeout(timeoutMs);
    socket.connect(8899, ip, () => {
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
      reject(new Error(`Sem resposta TCP na porta 8899 (${ip})`));
    });
    socket.on('error', (err) => reject(err));
  });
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
 * Fallback telemetry over legacy TCP 8899 (~M105 + ~M27 + ~M119) when Stock LAN HTTP 8898 is closed.
 */
export async function getTcp8899Telemetry(ip: string): Promise<AD5XTelemetry> {
  const m105 = await queryTcp8899(ip, '~M105\r\n', 2500);
  let m27 = '';
  try {
    m27 = await queryTcp8899(ip, '~M27\r\n', 2500);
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

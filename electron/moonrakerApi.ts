import http from 'http';
import type { AD5XTelemetry } from './flashforgeApi';

function requestMoonraker(
  ip: string,
  port: number,
  method: 'GET' | 'POST',
  path: string,
  body?: string | Buffer,
  contentType = 'application/json',
  timeoutMs = 5000
): Promise<{ status: number; raw: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: ip,
        port,
        path,
        method,
        timeout: timeoutMs,
        headers: body
          ? {
              'Content-Type': contentType,
              'Content-Length': Buffer.byteLength(body),
            }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            raw: Buffer.concat(chunks).toString('utf-8'),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout conectando ao Moonraker/Z-Mod em ${ip}:${port}`));
    });
    req.on('error', (err) => reject(err));
    if (body) req.write(body);
    req.end();
  });
}

export async function getMoonrakerDetail(ip: string, port = 7125): Promise<AD5XTelemetry> {
  const query =
    '/printer/objects/query?extruder&heater_bed&print_stats&virtual_sdcard&fan&display_status';
  const res = await requestMoonraker(ip, port, 'GET', query);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Moonraker respondeu HTTP ${res.status}`);
  }
  const parsed = JSON.parse(res.raw) as {
    result?: { status?: Record<string, Record<string, unknown>> };
  };
  const st = parsed.result?.status ?? {};
  const ext = st.extruder ?? {};
  const bed = st.heater_bed ?? {};
  const ps = st.print_stats ?? {};
  const vsd = st.virtual_sdcard ?? {};
  const fan = st.fan ?? {};
  const info = (ps.info ?? {}) as Record<string, unknown>;

  const rawState = String(ps.state ?? 'standby').toLowerCase();
  const status: AD5XTelemetry['status'] =
    rawState === 'printing'
      ? 'printing'
      : rawState === 'paused'
        ? 'paused'
        : rawState === 'error'
          ? 'error'
          : 'idle';

  let ifsBays: AD5XTelemetry['ifsBays'] = [1, 2, 3, 4].map((slotId) => ({
    slotId,
    loaded: true,
    materialName: 'PLA',
    colorHex: ['#00b36b', '#f8fafc', '#18181b', '#f97316'][slotId - 1],
    active: slotId === 1,
  }));

  try {
    const svRes = await requestMoonraker(
      ip,
      port,
      'GET',
      '/printer/objects/query?save_variables',
      undefined,
      'application/json',
      2500
    );
    if (svRes.status >= 200 && svRes.status < 300) {
      const svParsed = JSON.parse(svRes.raw) as {
        result?: { status?: { save_variables?: { variables?: Record<string, unknown> } } };
      };
      const vars = svParsed.result?.status?.save_variables?.variables ?? {};
      const activeTool = Number(vars.current_tool ?? vars.active_slot ?? vars.ifs_current_slot ?? 1);
      const parsedBays = [1, 2, 3, 4].map((slotId) => {
        const rawMat = vars[`ifs_material_${slotId}`] ?? vars[`spool_${slotId}_type`];
        const rawCol = vars[`ifs_color_${slotId}`] ?? vars[`spool_${slotId}_color`];
        const colStr = typeof rawCol === 'string' ? rawCol.split(';')[0].trim() : '';
        const normCol = /^[0-9a-fA-F]{6}$/.test(colStr.replace(/^#/, ''))
          ? `#${colStr.replace(/^#/, '').toLowerCase()}`
          : ['#00b36b', '#f8fafc', '#18181b', '#f97316'][slotId - 1];
        return {
          slotId,
          loaded: true,
          materialName: typeof rawMat === 'string' && rawMat ? rawMat : 'PLA',
          colorHex: normCol,
          active: activeTool === slotId,
        };
      });
      if (Object.keys(vars).some((k) => k.startsWith('ifs_') || k.startsWith('spool_'))) {
        ifsBays = parsedBays;
      }
    }
  } catch {
    // Graceful fallback when save_variables is unavailable on this Z-Mod build
  }

  return {
    online: true,
    printerName: 'Flashforge AD5X (Z-Mod Klipper)',
    firmwareVersion: 'Z-Mod / Moonraker',
    status,
    nozzleTemp: Number(ext.temperature ?? 0),
    nozzleTarget: Number(ext.target ?? 0),
    bedTemp: Number(bed.temperature ?? 0),
    bedTarget: Number(bed.target ?? 0),
    progress: Math.round(Number(vsd.progress ?? 0) * 100),
    currentLayer: Number(info.current_layer ?? 0),
    totalLayers: Number(info.total_layer ?? 0),
    currentFile: String(ps.filename ?? ''),
    fanSpeedPercent: Math.round(Number(fan.speed ?? 0) * 100),
    ledOn: true,
    cameraStreamUrl: `http://${ip}:8080/?action=stream`,
    ifsBays,
  };
}

export async function sendMoonrakerGcode(
  ip: string,
  script: string,
  port = 7125
): Promise<{ ok: boolean; message: string }> {
  const res = await requestMoonraker(
    ip,
    port,
    'POST',
    '/printer/gcode/script',
    JSON.stringify({ script })
  );
  const ok = res.status >= 200 && res.status < 300;
  return {
    ok,
    message: ok ? `Macro/G-code enviado via Moonraker: ${script}` : `Erro Moonraker HTTP ${res.status}`,
  };
}

export async function uploadMoonrakerFile(
  ip: string,
  fileName: string,
  fileBuffer: Buffer,
  printNow: boolean,
  port = 7125
): Promise<{ ok: boolean; message: string }> {
  const boundary = `----BambOrcaAD5X${Date.now()}`;
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    'utf-8'
  );
  const printField = printNow
    ? Buffer.from(
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="print"\r\n\r\ntrue`,
        'utf-8'
      )
    : Buffer.alloc(0);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');
  const multipart = Buffer.concat([head, fileBuffer, printField, tail]);

  const res = await requestMoonraker(
    ip,
    port,
    'POST',
    '/server/files/upload',
    multipart,
    `multipart/form-data; boundary=${boundary}`,
    60000
  );
  const ok = res.status >= 200 && res.status < 300;
  return {
    ok,
    message: ok
      ? printNow
        ? `"${fileName}" enviado e iniciado via Moonraker/Z-Mod!`
        : `"${fileName}" salvo no Moonraker/Z-Mod.`
      : `Falha Moonraker upload HTTP ${res.status}: ${res.raw.slice(0, 140)}`,
  };
}

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import fs from 'fs';
import http from 'http';
import JSZip from 'jszip';
import net from 'net';
import os from 'os';
import path from 'path';
import {
  configureAD5XIfsSlot,
  controlAD5XIfs,
  getAD5XDetail,
  getTcp8899Telemetry,
  homeAD5X,
  listAD5XFiles,
  sendAD5XControl,
  sendTcp8899Gcode,
  setAD5XTemperature,
  uploadAndPrintAD5X,
} from '../electron/flashforgeApi';
import {
  getMoonrakerDetail,
  sendMoonrakerGcode,
  uploadMoonrakerFile,
} from '../electron/moonrakerApi';
import { sliceWithOrcaCli } from '../electron/orcaEngine';
import {
  buildRealOrcaCliProfileFiles,
  createDefaultFlushSettings,
  DEFAULT_IFS_SLOTS,
  PROCESS_PRESETS,
} from '../src/data/ad5xPresets';
import { parseOrcaGcodeToSliceResult } from '../src/engine/gcodeParser';
import { createSampleModel } from '../src/engine/meshLoader';
import { exportModelsToMulticolor3MF } from '../src/engine/threeMfExporter';

describe('AD5X Hardware Protocols & Orca CLI Integration Suite', () => {
  let stockServer: http.Server;
  let stockPort = 0;
  const stockRequests: Array<{ path: string; headers: http.IncomingHttpHeaders; body: Buffer }> = [];

  let tcpServer: net.Server;
  let tcpPort = 0;
  const tcpCommands: string[] = [];

  let moonrakerServer: http.Server;
  let moonrakerPort = 0;
  const moonrakerRequests: Array<{ method: string; url: string; body: string }> = [];

  beforeAll(async () => {
    // 1) Mock FlashForge AD5X Stock HTTP API (8898 protocol)
    stockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        stockRequests.push({ path: req.url || '', headers: req.headers, body });
        res.setHeader('Content-Type', 'application/json');

        if (req.url === '/detail') {
          res.end(
            JSON.stringify({
              code: 0,
              detail: {
                name: 'AD5X-Bancada',
                firmwareVersion: '1.2.1',
                status: 'ready',
                rightTemp: 214.8,
                rightTargetTemp: 215,
                platTemp: 55.1,
                platTargetTemp: 55,
                coolingFanSpeed: 128,
                lightStatus: 'open',
                printProgress: 0,
                printLayer: 0,
                targetPrintLayer: 0,
                matlStationInfo: {
                  slotCnt: 4,
                  currentSlot: 0,
                  currentLoadSlot: 2,
                  slotInfos: [
                    { slotId: 1, hasFilament: true, materialName: 'PLA', materialColor: '#00b36b;extra' },
                    { slotId: 2, hasFilament: true, materialName: 'HS-PLA', materialColor: '#f8fafc;0' },
                    { slotId: 3, hasFilament: true, materialName: 'PLA', materialColor: '#1f2329' },
                    { slotId: 4, hasFilament: true, materialName: 'PETG', materialColor: '0xff5500' },
                  ],
                },
              },
            })
          );
          return;
        }

        if (req.url === '/gcodeList') {
          res.end(JSON.stringify({ code: 0, gcodeList: ['benchy.gcode.3mf', { fileName: 'boneco.gcode.3mf' }] }));
          return;
        }

        res.end(JSON.stringify({ code: 0, message: 'ok' }));
      });
    });
    await new Promise<void>((r) => stockServer.listen(0, '127.0.0.1', () => r()));
    stockPort = (stockServer.address() as net.AddressInfo).port;

    // 2) Mock AD5X Legacy TCP Server (8899 protocol)
    tcpServer = net.createServer((socket) => {
      socket.on('data', (chunk) => {
        const cmd = chunk.toString('utf-8').trim();
        tcpCommands.push(cmd);
        if (cmd.startsWith('~M105')) {
          socket.write('CMD M105 Received.\r\nT0:209.5/210.0 B:59.8/60.0\r\nok\r\n');
        } else if (cmd.startsWith('~M27')) {
          socket.write('CMD M27 Received.\r\nSD printing byte 450/1000\r\nLayer: 18/40\r\nok\r\n');
        } else if (cmd.startsWith('~M115')) {
          socket.write('CMD M115 Received.\r\nMachine Type: Flashforge AD5X\r\nok\r\n');
        } else {
          socket.write(`CMD ${cmd} Received.\r\nok\r\n`);
        }
      });
    });
    await new Promise<void>((r) => tcpServer.listen(0, '127.0.0.1', () => r()));
    tcpPort = (tcpServer.address() as net.AddressInfo).port;

    // 3) Mock Z-Mod / Moonraker HTTP Server (7125 protocol)
    moonrakerServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf-8');
        moonrakerRequests.push({ method: req.method || '', url: req.url || '', body });
        res.setHeader('Content-Type', 'application/json');

        if ((req.url || '').includes('save_variables')) {
          res.end(
            JSON.stringify({
              result: {
                status: {
                  save_variables: {
                    variables: {
                      current_tool: 3,
                      ifs_material_1: 'HS-PLA',
                      ifs_color_1: '#ef4444',
                      ifs_material_2: 'PLA',
                      ifs_color_2: '#eab308;note',
                      ifs_material_3: 'PLA',
                      ifs_color_3: '#18181b',
                      ifs_material_4: 'PETG',
                      ifs_color_4: '#38bdf8',
                    },
                  },
                },
              },
            })
          );
          return;
        }

        if ((req.url || '').startsWith('/printer/objects/query')) {
          res.end(
            JSON.stringify({
              result: {
                status: {
                  extruder: { temperature: 220.4, target: 220 },
                  heater_bed: { temperature: 60.2, target: 60 },
                  print_stats: { state: 'printing', filename: 'chibi_mesa1.gcode.3mf', info: { current_layer: 12, total_layer: 100 } },
                  virtual_sdcard: { progress: 0.24 },
                  fan: { speed: 0.75 },
                },
              },
            })
          );
          return;
        }

        res.end(JSON.stringify({ result: 'ok' }));
      });
    });
    await new Promise<void>((r) => moonrakerServer.listen(0, '127.0.0.1', () => r()));
    moonrakerPort = (moonrakerServer.address() as net.AddressInfo).port;
  });

  afterAll(async () => {
    stockServer?.close();
    tcpServer?.close();
    moonrakerServer?.close();
  });

  it('AD5X Stock 8898: /detail strips ;color suffixes, prefers rightTemp, and resolves currentLoadSlot', async () => {
    const cfg = { ip: '127.0.0.1', port: stockPort, serialNumber: 'SN123', checkCode: '9999' };
    const tel = await getAD5XDetail(cfg);
    expect(tel.online).toBe(true);
    expect(tel.nozzleTemp).toBeCloseTo(214.8, 1);
    expect(tel.nozzleTarget).toBe(215);
    expect(tel.bedTemp).toBeCloseTo(55.1, 1);
    expect(tel.fanSpeedPercent).toBe(50);
    expect(tel.ledOn).toBe(true);
    expect(tel.ifsBays[0].colorHex).toBe('#00b36b');
    expect(tel.ifsBays[1].active).toBe(true); // currentLoadSlot fallback
    expect(tel.ifsBays[3].colorHex).toBe('#ff5500');
  });

  it('AD5X Stock 8898: /control temperatureCtl_cmd, homingCtrl_cmd, ms_cmd, msConfig_cmd, and /gcodeList', async () => {
    const cfg = { ip: '127.0.0.1', port: stockPort, serialNumber: 'SN123', checkCode: '9999' };
    stockRequests.length = 0;

    expect((await sendAD5XControl(cfg, 'pause')).ok).toBe(true);
    expect((await setAD5XTemperature(cfg, { nozzle: 215, bed: 0 })).ok).toBe(true);
    expect((await setAD5XTemperature(cfg, { nozzle: 240 })).ok).toBe(true);
    expect((await homeAD5X(cfg)).ok).toBe(true);
    expect((await controlAD5XIfs(cfg, 'load', 2)).ok).toBe(true);
    expect((await configureAD5XIfsSlot(cfg, 3, 'PETG', '#00ff88')).ok).toBe(true);

    const payloads = stockRequests
      .filter((r) => r.path === '/control')
      .map((r) => JSON.parse(r.body.toString('utf-8')).payload);

    expect(payloads[0]).toEqual({ cmd: 'jobCtl_cmd', args: { jobID: '', action: 'pause' } });
    expect(payloads[1]).toEqual({
      cmd: 'temperatureCtl_cmd',
      args: { platform: -100, rightNozzle: 215, leftNozzle: -200, chamber: -200 },
    });
    expect(payloads[2]).toEqual({
      cmd: 'temperatureCtl_cmd',
      args: { platform: -200, rightNozzle: 240, leftNozzle: -200, chamber: -200 },
    });
    expect(payloads[3]).toEqual({ cmd: 'homingCtrl_cmd', args: {} });
    expect(payloads[4]).toEqual({ cmd: 'ms_cmd', args: { action: 0, slot: 2 } });
    expect(payloads[5]).toEqual({ cmd: 'msConfig_cmd', args: { slot: 3, mt: 'PETG', rgb: '#00ff88' } });

    const files = await listAD5XFiles(cfg);
    expect(files.ok).toBe(true);
    expect(files.files).toEqual(['benchy.gcode.3mf', 'boneco.gcode.3mf']);
  });

  it('AD5X Stock 8898: /uploadGcode uses authentic multipart/form-data gcodeFile and Base64 materialMappings', async () => {
    const cfg = { ip: '127.0.0.1', port: stockPort, serialNumber: 'SN123', checkCode: '9999' };
    stockRequests.length = 0;
    const rawData = Buffer.from('FAKE_3MF_ZIP_CONTENT_0123456789');
    const mappings = [
      { toolId: 0, slotId: 2, materialName: 'PLA', toolMaterialColor: '#00b36b', slotMaterialColor: '#f8fafc' },
      { toolId: 1, slotId: 1, materialName: 'PLA', toolMaterialColor: '#ef4444', slotMaterialColor: '#00b36b' },
    ];

    const res = await uploadAndPrintAD5X({
      config: cfg,
      fileName: 'chibi_mesa1.gcode.3mf',
      fileBuffer: rawData,
      printNow: true,
      levelingBeforePrint: true,
      flowCalibration: false,
      useMatlStation: true,
      gcodeToolCnt: 2,
      materialMappings: mappings,
    });
    expect(res.ok).toBe(true);

    const up = stockRequests.find((r) => r.path === '/uploadGcode');
    expect(up).toBeDefined();
    expect(String(up!.headers['content-type'])).toContain('multipart/form-data; boundary=');
    expect(up!.headers.filesize).toBe(String(rawData.length));
    expect(up!.headers.usematlstation).toBe('true');
    expect(up!.headers.gcodetoolcnt).toBe('2');
    expect(up!.headers.printnow).toBe('true');
    expect(up!.headers.firstlayerinspection).toBe('false');
    expect(up!.headers.timelapsevideo).toBe('false');

    const decodedMap = JSON.parse(
      Buffer.from(String(up!.headers.materialmappings), 'base64').toString('utf-8')
    );
    expect(decodedMap).toEqual(mappings);

    const bodyText = up!.body.toString('utf-8');
    expect(bodyText).toContain('name="gcodeFile"; filename="chibi_mesa1.gcode.3mf"');
    expect(bodyText).toContain('FAKE_3MF_ZIP_CONTENT_0123456789');
  });

  it('AD5X TCP 8899: reads M105/M27 telemetry and sends raw G-code commands', async () => {
    tcpCommands.length = 0;
    const tel = await getTcp8899Telemetry('127.0.0.1', tcpPort);
    expect(tel.nozzleTemp).toBeCloseTo(209.5, 1);
    expect(tel.bedTemp).toBeCloseTo(59.8, 1);
    expect(tel.progress).toBe(45);
    expect(tel.currentLayer).toBe(18);
    expect(tel.totalLayers).toBe(40);
    expect(tel.status).toBe('printing');

    const gcodeRes = await sendTcp8899Gcode('127.0.0.1', 'G28', tcpPort);
    expect(gcodeRes.ok).toBe(true);
    expect(tcpCommands).toContain('~G28');
  });

  it('Z-Mod Moonraker 7125: queries live temps + save_variables IFS spools, sends macros, and uploads .gcode.3mf', async () => {
    moonrakerRequests.length = 0;
    const tel = await getMoonrakerDetail('127.0.0.1', moonrakerPort);
    expect(tel.online).toBe(true);
    expect(tel.status).toBe('printing');
    expect(tel.progress).toBe(24);
    expect(tel.nozzleTemp).toBeCloseTo(220.4, 1);
    expect(tel.ifsBays[0].colorHex).toBe('#ef4444');
    expect(tel.ifsBays[1].colorHex).toBe('#eab308');
    expect(tel.ifsBays[2].active).toBe(true);

    const macroRes = await sendMoonrakerGcode('127.0.0.1', 'SAVE_ZMOD_DATA USE_TRASH_ON_PRINT=0', moonrakerPort);
    expect(macroRes.ok).toBe(true);

    const upRes = await uploadMoonrakerFile(
      '127.0.0.1',
      'chibi_mesa1.gcode.3mf',
      Buffer.from('MOONRAKER_3MF_BYTES'),
      true,
      moonrakerPort
    );
    expect(upRes.ok).toBe(true);
    const upReq = moonrakerRequests.find((r) => r.url === '/server/files/upload');
    expect(upReq).toBeDefined();
    expect(upReq!.body).toContain('filename="chibi_mesa1.gcode.3mf"');
    expect(upReq!.body).toContain('name="print"');
    expect(upReq!.body).toContain('MOONRAKER_3MF_BYTES');
  });

  it.skipIf(process.platform === 'win32')('sliceWithOrcaCli invokes CLI flags cleanly and parses emitted multicolor .gcode.3mf', async () => {
    const tmpBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-orca-'));
    const mockExe = path.join(tmpBinDir, 'orca-slicer');
    const argsLog = path.join(tmpBinDir, 'args.txt');

    // Create a mock executable using bun to emit a real .gcode.3mf archive & inspect input .3mf
    const script = `#!/usr/bin/env bash
set -e
printf "%s\\n" "$@" > "${argsLog}"
OUT_3MF=""
OUT_DIR=""
MODEL_PATH=""
while [ $# -gt 0 ]; do
  case "$1" in
    --export-3mf) OUT_3MF="$2"; shift 2 ;;
    --outputdir) OUT_DIR="$2"; shift 2 ;;
    --datadir|--slice|--curr-bed-type|--load-settings|--load-filaments|--filament-colour) shift 2 ;;
    --allow-newer-file) shift ;;
    *) MODEL_PATH="$1"; shift ;;
  esac
done
if [[ "$OUT_3MF" != /* && -n "$OUT_DIR" ]]; then
  OUT_3MF="$OUT_DIR/$OUT_3MF"
fi
bun -e "
import fs from 'fs';
import JSZip from 'jszip';
const inZip = await JSZip.loadAsync(fs.readFileSync(process.argv[1]));
const modelXml = await inZip.file('3D/3dmodel.model').async('text');
if (!modelXml.includes('paint_color=')) throw new Error('missing paint_color');
if (!modelXml.includes('BambuStudio-2.3.4')) throw new Error('missing BambuStudio-2.3.4');
const out = new JSZip();
out.file('Metadata/plate_1.gcode', ';LAYER_CHANGE\\n;Z:0.2\\nM83\\nT0\\n;TYPE:Outer wall\\nG1 X100 Y100 F6000\\nG1 X120 Y100 E2.5\\nT1\\nG1 X120 Y120 E2.5\\n; total filament used [g] = 4.2\\n; estimated printing time (normal mode) = 2m 15s\\n');
out.file('Metadata/slice_info.config', '<config><plate/></config>');
fs.writeFileSync(process.argv[2], await out.generateAsync({ type: 'uint8array' }));
" "$MODEL_PATH" "$OUT_3MF"
`;
    fs.writeFileSync(mockExe, script, { mode: 0o755 });

    try {
      const badge = createSampleModel('ad5x_badge_4color');
      const threeMf = await exportModelsToMulticolor3MF([badge], DEFAULT_IFS_SLOTS);
      const flush = createDefaultFlushSettings(DEFAULT_IFS_SLOTS, 'zmod_quickswap');
      const profiles = buildRealOrcaCliProfileFiles({
        nozzleSize: 0.4,
        plateType: 'textured_pei',
        firmwareMode: 'zmod_quickswap',
        process: PROCESS_PRESETS['0.20mm Padrão AD5X (Equilibrado)'],
        slots: DEFAULT_IFS_SLOTS,
        flush,
      });

      const cliRes = await sliceWithOrcaCli({
        executablePath: mockExe,
        modelBytes: threeMf,
        modelFileName: 'badge.3mf',
        machineJson: profiles.machineJson,
        processJson: profiles.processJson,
        filamentJsons: profiles.filamentJsons,
        filamentColors: profiles.filamentColors,
        bedTypeName: profiles.bedTypeName,
      });

      expect(cliRes.ok).toBe(true);
      expect(cliRes.gcode).toContain('T1');
      expect(cliRes.threeMfBytes).toBeDefined();

      const parsed = parseOrcaGcodeToSliceResult({
        gcode: cliRes.gcode!,
        orca3mfBytes: cliRes.threeMfBytes,
        slots: DEFAULT_IFS_SLOTS,
        process: PROCESS_PRESETS['0.20mm Padrão AD5X (Equilibrado)'],
        flush,
        nozzleSize: 0.4,
        firmwareMode: 'zmod_quickswap',
      });
      expect(parsed.engineUsed).toBe('orca_cli');
      expect(parsed.usedSlots).toEqual([0, 1]);
      expect(parsed.totalWeightGrams).toBeCloseTo(4.2, 1);

      const argsText = fs.readFileSync(argsLog, 'utf-8');
      expect(argsText).toContain('--load-filaments');
      expect(argsText).toContain('--filament-colour');
      expect(argsText).toContain('--export-3mf');
    } finally {
      fs.rmSync(tmpBinDir, { recursive: true, force: true });
    }
  });
});

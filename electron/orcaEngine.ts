import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface OrcaEngineStatus {
  detected: boolean;
  executablePath: string;
  version: string;
  engineLabel: string;
}

const WINDOWS_CANDIDATES = [
  'C:\\Program Files\\OrcaSlicer\\orca-slicer.exe',
  'C:\\Program Files\\Orca-Flashforge\\orca-flashforge.exe',
  'C:\\Program Files (x86)\\OrcaSlicer\\orca-slicer.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'OrcaSlicer', 'orca-slicer.exe'),
  path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Orca-Flashforge', 'orca-flashforge.exe'),
];

const UNIX_CANDIDATES = [
  '/usr/bin/orca-slicer',
  '/usr/local/bin/orca-slicer',
  '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer',
  '/Applications/Orca-Flashforge.app/Contents/MacOS/Orca-Flashforge',
];

export function detectOrcaCli(customPath?: string): Promise<OrcaEngineStatus> {
  const candidates = [
    ...(customPath ? [customPath] : []),
    ...(process.platform === 'win32' ? WINDOWS_CANDIDATES : UNIX_CANDIDATES),
  ].filter(Boolean);

  const found = candidates.find((candidate) => {
    try {
      return fs.existsSync(candidate);
    } catch {
      return false;
    }
  });

  if (!found) {
    return Promise.resolve({
      detected: false,
      executablePath: '',
      version: '',
      engineLabel: 'Não instalado (usando Motor Nativo BambOrca)',
    });
  }

  return new Promise((resolve) => {
    execFile(found, ['--version'], { timeout: 4000 }, (err, stdout) => {
      const version = !err && stdout ? stdout.trim().split('\n')[0] : 'Detectado';
      const isFF = found.toLowerCase().includes('flashforge');
      resolve({
        detected: true,
        executablePath: found,
        version,
        engineLabel: isFF ? 'Orca-Flashforge CLI' : 'OrcaSlicer CLI',
      });
    });
  });
}

export async function sliceWithOrcaCli(options: {
  executablePath: string;
  modelBuffer: Buffer;
  modelFileName: string;
  machineProfileJson: string;
  processProfileJson: string;
  filamentProfileJson: string;
}): Promise<{ ok: boolean; gcode?: string; error?: string }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-ad5x-orca-'));
  try {
    const modelPath = path.join(tmpDir, options.modelFileName);
    const machinePath = path.join(tmpDir, 'ad5x_machine.json');
    const processPath = path.join(tmpDir, 'ad5x_process.json');
    const filamentPath = path.join(tmpDir, 'ad5x_filament.json');
    const outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(outDir, { recursive: true });

    fs.writeFileSync(modelPath, options.modelBuffer);
    fs.writeFileSync(machinePath, options.machineProfileJson, 'utf-8');
    fs.writeFileSync(processPath, options.processProfileJson, 'utf-8');
    fs.writeFileSync(filamentPath, options.filamentProfileJson, 'utf-8');

    const args = [
      '--slice',
      '0',
      '--load-settings',
      `${machinePath};${processPath}`,
      '--load-filaments',
      filamentPath,
      '--outputdir',
      outDir,
      modelPath,
    ];

    await new Promise<void>((resolve, reject) => {
      execFile(options.executablePath, args, { timeout: 60000 }, (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(stderr || err.message));
        } else {
          resolve();
        }
      });
    });

    const generated = fs.readdirSync(outDir).find((f) => f.endsWith('.gcode'));
    if (!generated) {
      return { ok: false, error: 'OrcaSlicer CLI concluiu sem gerar arquivo .gcode.' };
    }

    const gcode = fs.readFileSync(path.join(outDir, generated), 'utf-8');
    return { ok: true, gcode };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

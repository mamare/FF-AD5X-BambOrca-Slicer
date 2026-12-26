import { execFile, spawn } from 'child_process';
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';

export interface OrcaEngineStatus {
  detected: boolean;
  bundled: boolean;
  executablePath: string;
  version: string;
  engineLabel: string;
  userProfilesDir: string;
}

function getBundledCandidates(): string[] {
  const exeName = process.platform === 'win32' ? 'orca-slicer.exe' : 'orca-slicer';
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return [
    ...(resPath ? [path.join(resPath, 'orca-engine', exeName)] : []),
    path.join(process.cwd(), 'vendor', 'orca-engine', exeName),
  ];
}

const WINDOWS_CANDIDATES = [
  'C:\\Program Files\\OrcaSlicer\\orca-slicer.exe',
  'C:\\Program Files\\Orca-Flashforge\\orca-flashforge.exe',
  'C:\\Program Files\\Flash Studio\\flash-studio.exe',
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

export function resolveOrcaUserDir(): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const userRoot = path.join(appData, 'OrcaSlicer', 'user');
    if (fs.existsSync(userRoot)) {
      const dirs = fs
        .readdirSync(userRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
      const numeric = dirs.find((n) => /^\d{6,}$/.test(n));
      return path.join(userRoot, numeric ?? 'default');
    }
    return path.join(userRoot, 'default');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'OrcaSlicer', 'user', 'default');
  }
  return path.join(os.homedir(), '.config', 'OrcaSlicer', 'user', 'default');
}

export function detectOrcaCli(customPath?: string): Promise<OrcaEngineStatus> {
  const userProfilesDir = resolveOrcaUserDir();
  const bundledList = getBundledCandidates();
  const bundledFound = bundledList.find((c) => {
    try {
      return fs.existsSync(c);
    } catch {
      return false;
    }
  });

  const externalCandidates = [
    ...(customPath ? [customPath] : []),
    ...(process.platform === 'win32' ? WINDOWS_CANDIDATES : UNIX_CANDIDATES),
  ].filter(Boolean);

  const found =
    bundledFound ??
    externalCandidates.find((candidate) => {
      try {
        return fs.existsSync(candidate);
      } catch {
        return false;
      }
    });

  if (!found) {
    return Promise.resolve({
      detected: false,
      bundled: false,
      executablePath: '',
      version: '',
      engineLabel: 'Motor Nativo Integrado (Orca C++ não encontrado)',
      userProfilesDir,
    });
  }

  const isBundled = Boolean(bundledFound && found === bundledFound);

  return new Promise((resolve) => {
    execFile(found, ['--version'], { timeout: 6000, cwd: path.dirname(found) }, (err, stdout) => {
      const version = !err && stdout ? stdout.trim().split('\n')[0] : 'v2.5.4';
      const isFF = found.toLowerCase().includes('flashforge') || found.toLowerCase().includes('flash studio');
      resolve({
        detected: true,
        bundled: isBundled,
        executablePath: found,
        version,
        engineLabel: isBundled
          ? `Orca C++ Embutido (${version})`
          : isFF
            ? 'Orca-Flashforge / Flash Studio'
            : `OrcaSlicer C++ (${version})`,
        userProfilesDir,
      });
    });
  });
}

export interface OrcaSliceCliRequest {
  executablePath: string;
  modelBytes: Uint8Array;
  modelFileName: string;
  machineJson: string;
  processJson: string;
  filamentJsons: string[];
  filamentColors: string[];
  bedTypeName: string;
}

export interface OrcaSliceCliResponse {
  ok: boolean;
  gcode?: string;
  threeMfBytes?: Uint8Array;
  sliceInfoXml?: string;
  stdout?: string;
  error?: string;
}

/**
 * Runs the real OrcaSlicer C++ CLI engine (`--slice 0 --export-3mf`), extracts the real generated
 * `Metadata/plate_1.gcode` and returns BOTH the untouched `.gcode.3mf` binary and G-code text.
 */
export async function sliceWithOrcaCli(options: OrcaSliceCliRequest): Promise<OrcaSliceCliResponse> {
  if (!options.executablePath || !fs.existsSync(options.executablePath)) {
    return {
      ok: false,
      error: 'Executável do OrcaSlicer não encontrado. Clique em "Detectar Automaticamente" na aba Dispositivo.',
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-ad5x-bamborca-'));
  try {
    const modelPath = path.join(tmpDir, options.modelFileName);
    const machinePath = path.join(tmpDir, 'ad5x_machine.json');
    const processPath = path.join(tmpDir, 'ad5x_process.json');
    const dataDir = path.join(tmpDir, 'orca-data');
    const outDir = path.join(tmpDir, 'out');
    const out3mfFileName = 'plate_sliced.gcode.3mf';
    const out3mfPath = path.join(outDir, out3mfFileName);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    fs.writeFileSync(modelPath, Buffer.from(options.modelBytes));
    fs.writeFileSync(machinePath, options.machineJson, 'utf-8');
    fs.writeFileSync(processPath, options.processJson, 'utf-8');

    const filPaths: string[] = [];
    options.filamentJsons.forEach((jsonStr, idx) => {
      const fp = path.join(tmpDir, `ad5x_filament_${idx + 1}.json`);
      fs.writeFileSync(fp, jsonStr, 'utf-8');
      filPaths.push(fp);
    });

    const args = [
      '--datadir',
      dataDir,
      '--slice',
      '0',
      '--allow-newer-file',
      '--curr-bed-type',
      options.bedTypeName || 'Textured PEI Plate',
      '--load-settings',
      `${machinePath};${processPath}`,
      ...(filPaths.length > 0 ? ['--load-filaments', filPaths.join(';')] : []),
      ...(options.filamentColors.length > 0 ? ['--filament-colour', options.filamentColors.join(';')] : []),
      '--outputdir',
      outDir,
      '--export-3mf',
      out3mfFileName,
      modelPath,
    ];

    const execResult = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      execFile(
        options.executablePath,
        args,
        {
          timeout: 180000,
          maxBuffer: 16 * 1024 * 1024,
          cwd: path.dirname(options.executablePath),
        },
        (err, stdout, stderr) => {
          if (err) {
            reject(new Error(`${stderr || stdout || err.message}`.slice(-800)));
          } else {
            resolve({ stdout: stdout || '', stderr: stderr || '' });
          }
        }
      );
    });

    // Check exported .gcode.3mf or fallback .gcode
    if (fs.existsSync(out3mfPath)) {
      const buf = fs.readFileSync(out3mfPath);
      const zip = await JSZip.loadAsync(buf);
      const gcodeEntry =
        zip.file('Metadata/plate_1.gcode') ??
        Object.values(zip.files).find((f) => f.name.toLowerCase().endsWith('.gcode'));
      const sliceInfoEntry = zip.file('Metadata/slice_info.config');

      const gcode = gcodeEntry ? await gcodeEntry.async('text') : '';
      const sliceInfoXml = sliceInfoEntry ? await sliceInfoEntry.async('text') : '';

      if (!gcode) {
        return {
          ok: false,
          error: 'OrcaSlicer gerou o .3mf mas sem Metadata/plate_1.gcode interno.',
          stdout: execResult.stdout,
        };
      }

      return {
        ok: true,
        gcode,
        threeMfBytes: new Uint8Array(buf),
        sliceInfoXml,
        stdout: execResult.stdout,
      };
    }

    const fallbackGcode = fs.readdirSync(outDir).find((f) => f.endsWith('.gcode'));
    if (fallbackGcode) {
      const gcode = fs.readFileSync(path.join(outDir, fallbackGcode), 'utf-8');
      return { ok: true, gcode, stdout: execResult.stdout };
    }

    return {
      ok: false,
      error: `OrcaSlicer CLI concluiu sem gerar saída. Log: ${(execResult.stderr || execResult.stdout).slice(-300)}`,
    };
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

/**
 * Installs verified FF-AD5X BambOrca Machine, Process, and Filament JSON profiles directly into
 * the user's OrcaSlicer user profile directory (%APPDATA%\OrcaSlicer\user\<id|default>\).
 */
export function installProfilesToOrca(payload: {
  machines: Array<{ fileName: string; content: string }>;
  processes: Array<{ fileName: string; content: string }>;
  filaments: Array<{ fileName: string; content: string }>;
}): { ok: boolean; targetDir: string; installedCount: number; error?: string } {
  const baseDir = resolveOrcaUserDir();
  try {
    const machineDir = path.join(baseDir, 'machine');
    const processDir = path.join(baseDir, 'process');
    const filamentDir = path.join(baseDir, 'filament');
    fs.mkdirSync(machineDir, { recursive: true });
    fs.mkdirSync(processDir, { recursive: true });
    fs.mkdirSync(filamentDir, { recursive: true });

    let count = 0;
    for (const item of payload.machines) {
      fs.writeFileSync(path.join(machineDir, item.fileName), item.content, 'utf-8');
      count++;
    }
    for (const item of payload.processes) {
      fs.writeFileSync(path.join(processDir, item.fileName), item.content, 'utf-8');
      count++;
    }
    for (const item of payload.filaments) {
      fs.writeFileSync(path.join(filamentDir, item.fileName), item.content, 'utf-8');
      count++;
    }

    return { ok: true, targetDir: baseDir, installedCount: count };
  } catch (err) {
    return {
      ok: false,
      targetDir: baseDir,
      installedCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Exports the current plate STL/3MF to a temp file and launches the user's OrcaSlicer GUI directly with it.
 */
export function openModelInOrcaGui(options: {
  executablePath: string;
  modelBytes: Uint8Array;
  fileName: string;
}): { ok: boolean; filePath?: string; error?: string } {
  if (!options.executablePath || !fs.existsSync(options.executablePath)) {
    return { ok: false, error: 'Selecione o caminho do orca-slicer.exe primeiro.' };
  }
  try {
    const dir = path.join(os.tmpdir(), 'ff-ad5x-bamborca-handoff');
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, options.fileName);
    fs.writeFileSync(filePath, Buffer.from(options.modelBytes));
    const child = spawn(options.executablePath, [filePath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return { ok: true, filePath };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

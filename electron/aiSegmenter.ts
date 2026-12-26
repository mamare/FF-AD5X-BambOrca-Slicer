import { shell } from 'electron';
import fs from 'fs';
import path from 'path';

export interface AiSegmenterHealthResponse {
  online: boolean;
  gpuName: string;
  vramTotalGb: number;
  vramFreeGb: number;
  activeBackend: string;
  availableBackends: string[];
  error?: string;
}

export async function checkAiSegmenterHealth(
  endpointUrl: string,
  apiKey?: string
): Promise<AiSegmenterHealthResponse> {
  const base = (endpointUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const headers: Record<string, string> = {};
    if (apiKey?.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;

    const res = await fetch(`${base}/health`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return {
        online: false,
        gpuName: '',
        vramTotalGb: 0,
        vramFreeGb: 0,
        activeBackend: '',
        availableBackends: [],
        error: `HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as Partial<AiSegmenterHealthResponse>;
    return {
      online: true,
      gpuName: data.gpuName || 'GPU Worker',
      vramTotalGb: Number(data.vramTotalGb ?? 0),
      vramFreeGb: Number(data.vramFreeGb ?? 0),
      activeBackend: data.activeBackend || 'spectral_cuda',
      availableBackends: Array.isArray(data.availableBackends) ? data.availableBackends : ['spectral_cuda'],
    };
  } catch (err) {
    return {
      online: false,
      gpuName: '',
      vramTotalGb: 0,
      vramFreeGb: 0,
      activeBackend: '',
      availableBackends: [],
      error: err instanceof Error ? err.message : 'Worker offline',
    };
  }
}

export async function runAiMeshSegmentation(payload: {
  endpointUrl: string;
  apiKey?: string;
  modelBytes: Uint8Array;
  fileName: string;
  numParts: number;
  numIfsColors: number;
  backend: string;
  paletteHex?: string[];
}): Promise<{
  ok: boolean;
  backendUsed?: string;
  elapsedMs?: number;
  removedMicroIslands?: number;
  estimatedConfidencePct?: number;
  regions?: Array<{
    id: number;
    label: string;
    triangleIndices: number[];
    areaPercent: number;
    centerZ: number;
    colorHex: string;
    plateGroup: number;
    assignedSlot: 0 | 1 | 2 | 3;
  }>;
  faceSlotMap?: Record<number, 0 | 1 | 2 | 3>;
  error?: string;
}> {
  const base = (payload.endpointUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
  try {
    const form = new FormData();
    const copy = new Uint8Array(payload.modelBytes.byteLength);
    copy.set(payload.modelBytes);
    const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
    form.append('file', blob, payload.fileName || 'model.stl');
    form.append('num_parts', String(payload.numParts));
    form.append('num_ifs_colors', String(payload.numIfsColors));
    form.append('backend', payload.backend || 'auto');
    if (payload.paletteHex && payload.paletteHex.length >= 2) {
      form.append('palette_hex', payload.paletteHex.join(','));
    }

    const headers: Record<string, string> = {};
    if (payload.apiKey?.trim()) headers.Authorization = `Bearer ${payload.apiKey.trim()}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180000);
    const res = await fetch(`${base}/segment`, {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, error: `Worker retornou HTTP ${res.status}: ${txt.slice(0, 200)}` };
    }

    const data = (await res.json()) as {
      ok?: boolean;
      backendUsed?: string;
      elapsedMs?: number;
      removedMicroIslands?: number;
      estimatedConfidencePct?: number;
      regions?: Array<{
        id: number;
        label: string;
        triangleIndices: number[];
        areaPercent: number;
        centerZ: number;
        colorHex: string;
        plateGroup: number;
        assignedSlot: 0 | 1 | 2 | 3;
      }>;
      faceSlotMap?: Record<number, 0 | 1 | 2 | 3>;
      detail?: string;
    };

    return {
      ok: Boolean(data.ok),
      backendUsed: data.backendUsed,
      elapsedMs: data.elapsedMs,
      removedMicroIslands: data.removedMicroIslands,
      estimatedConfidencePct: data.estimatedConfidencePct,
      regions: data.regions,
      faceSlotMap: data.faceSlotMap,
      error: data.detail,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Não foi possível conectar em ${base}: ${err.message}`
          : 'Erro de conexão com o worker IA.',
    };
  }
}

export async function openAiSegmenterFolder(): Promise<{ ok: boolean; folderPath: string; error?: string }> {
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(resPath ? [path.join(resPath, 'ai-segmenter')] : []),
    path.join(process.cwd(), 'ai-segmenter'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    return { ok: false, folderPath: '', error: 'Pasta ai-segmenter não encontrada.' };
  }
  const openErr = await shell.openPath(found);
  return { ok: !openErr, folderPath: found, error: openErr || undefined };
}

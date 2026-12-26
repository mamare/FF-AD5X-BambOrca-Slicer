import http from 'http';
import https from 'https';

export interface AgentProviderConfig {
  provider: 'builtin' | 'ollama' | 'openai_compatible';
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface AgentChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: string[];
}

function requestJson(
  urlStr: string,
  method: 'GET' | 'POST',
  bodyObj?: unknown,
  headers?: Record<string, string>,
  timeoutMs = 25000
): Promise<{ status: number; data: unknown }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const lib = parsed.protocol === 'https:' ? https : http;
    const body = bodyObj ? JSON.stringify(bodyObj) : undefined;

    const req = lib.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
          ...(headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf-8');
          try {
            resolve({ status: res.statusCode ?? 0, data: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode ?? 0, data: { raw } });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Tempo limite excedido ao consultar ${urlStr}`));
    });
    req.on('error', (err) => reject(err));
    if (body) req.write(body);
    req.end();
  });
}

export async function listOllamaModels(baseUrl = 'http://127.0.0.1:11434'): Promise<{
  online: boolean;
  models: string[];
  error?: string;
}> {
  try {
    const clean = baseUrl.replace(/\/+$/, '');
    const res = await requestJson(`${clean}/api/tags`, 'GET', undefined, undefined, 3500);
    if (res.status >= 200 && res.status < 300) {
      const payload = res.data as { models?: Array<{ name?: string }> };
      const models = (payload.models ?? []).map((m) => String(m.name ?? '')).filter(Boolean);
      return { online: true, models };
    }
    return { online: false, models: [], error: `HTTP ${res.status}` };
  } catch (err) {
    return {
      online: false,
      models: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function chatWithLocalLlm(
  config: AgentProviderConfig,
  messages: AgentChatMessage[]
): Promise<{ ok: boolean; reply?: string; error?: string }> {
  const cleanBase = config.baseUrl.replace(/\/+$/, '');
  try {
    if (config.provider === 'ollama') {
      const res = await requestJson(
        `${cleanBase}/api/chat`,
        'POST',
        {
          model: config.model || 'qwen2.5:7b',
          messages,
          stream: false,
          options: { temperature: 0.35 },
        },
        undefined,
        45000
      );
      if (res.status >= 200 && res.status < 300) {
        const data = res.data as { message?: { content?: string } };
        const reply = data.message?.content?.trim();
        if (reply) return { ok: true, reply };
      }
      return { ok: false, error: `Ollama respondeu HTTP ${res.status}` };
    }

    if (config.provider === 'openai_compatible') {
      const endpoint = cleanBase.endsWith('/v1')
        ? `${cleanBase}/chat/completions`
        : `${cleanBase}/v1/chat/completions`;
      const headers: Record<string, string> = {};
      if (config.apiKey) {
        headers.Authorization = `Bearer ${config.apiKey}`;
      }
      const formattedMessages = messages.map((m) =>
        m.images && m.images.length > 0
          ? {
              role: m.role,
              content: [
                { type: 'text', text: m.content },
                ...m.images.map((b64) => ({
                  type: 'image_url',
                  image_url: { url: `data:image/jpeg;base64,${b64}` },
                })),
              ],
            }
          : { role: m.role, content: m.content }
      );
      const res = await requestJson(
        endpoint,
        'POST',
        {
          model: config.model || 'local-model',
          messages: formattedMessages,
          temperature: 0.35,
        },
        headers,
        60000
      );
      if (res.status >= 200 && res.status < 300) {
        const data = res.data as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const reply = data.choices?.[0]?.message?.content?.trim();
        if (reply) return { ok: true, reply };
      }
      return { ok: false, error: `Endpoint OpenAI-compatible respondeu HTTP ${res.status}` };
    }

    return { ok: false, error: 'Provedor built-in roda diretamente no motor especialista local.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

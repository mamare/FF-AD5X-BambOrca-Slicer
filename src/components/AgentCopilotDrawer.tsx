import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cpu,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type {
  AD5XTelemetry,
  AgentAction,
  AgentMessage,
  AgentProviderSettings,
  WatchdogAlert,
} from '../types/slicer';

interface AgentCopilotDrawerProps {
  open: boolean;
  onClose: () => void;
  messages: AgentMessage[];
  onSendPrompt: (text: string) => void;
  onExecuteAction: (action: AgentAction) => void;
  isThinking: boolean;
  alerts: WatchdogAlert[];
  telemetry: AD5XTelemetry;
  providerSettings: AgentProviderSettings;
  onUpdateProvider: (patch: Partial<AgentProviderSettings>) => void;
}

export function AgentCopilotDrawer({
  open,
  onClose,
  messages,
  onSendPrompt,
  onExecuteAction,
  isThinking,
  alerts,
  telemetry,
  providerSettings,
  onUpdateProvider,
}: AgentCopilotDrawerProps) {
  const [subTab, setSubTab] = useState<'chat' | 'watchdog' | 'settings'>('chat');
  const [input, setInput] = useState('');
  const [ollamaStatus, setOllamaStatus] = useState<{
    checked: boolean;
    online: boolean;
    models: string[];
    error?: string;
  }>({ checked: false, online: false, models: [] });

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isThinking) return;
    onSendPrompt(trimmed);
    setInput('');
  };

  const handleCheckOllama = async () => {
    if (window.electronAPI?.listOllamaModels) {
      const res = await window.electronAPI.listOllamaModels(providerSettings.baseUrl);
      setOllamaStatus({ checked: true, ...res });
      if (res.online && res.models.length > 0 && !providerSettings.model) {
        onUpdateProvider({ model: res.models[0] });
      }
    } else {
      try {
        const resp = await fetch(`${providerSettings.baseUrl.replace(/\/+$/, '')}/api/tags`);
        const json = (await resp.json()) as { models?: Array<{ name?: string }> };
        const models = (json.models ?? []).map((m) => String(m.name ?? '')).filter(Boolean);
        setOllamaStatus({ checked: true, online: true, models });
      } catch {
        setOllamaStatus({
          checked: true,
          online: false,
          models: [],
          error: 'Ollama não detectado em 127.0.0.1:11434 (você pode continuar usando o Motor Especialista Integrado).',
        });
      }
    }
  };

  const quickPrompts = [
    'Analisar meu fatiamento atual',
    'Como reduzir desperdício de purga IFS?',
    'Vale instalar Z-Mod + QuickSwap-5X?',
    'Diagnosticar impressão e telemetria',
  ];

  return (
    <aside className="w-[375px] shrink-0 h-full bg-[#1a1d23] border-l border-[#2b303a] flex flex-col overflow-hidden z-20">
      {/* Header */}
      <div className="px-3.5 py-2.5 bg-[#15171c] border-b border-[#2b303a] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-md bg-[#00b36b]/15 border border-[#00b36b]/45 flex items-center justify-center">
            <Bot className="w-4 h-4 text-[#00c978]" />
          </div>
          <div>
            <div className="text-[12px] font-bold text-white flex items-center gap-1.5">
              <span>Agente AD5X Open-Source</span>
              <span className="text-[9px] font-mono-num px-1 py-0.5 rounded bg-[#232730] text-[#34d399]">
                MIT
              </span>
            </div>
            <div className="text-[10px] text-[#8c95a6]">
              {providerSettings.provider === 'builtin'
                ? 'Especialista AD5X Offline (Integrado)'
                : providerSettings.provider === 'ollama'
                  ? `Ollama Local • ${providerSettings.model || 'qwen2.5'}`
                  : `API Local • ${providerSettings.model || 'local'}`}
            </div>
          </div>
        </div>
        <button
          onClick={onClose}
          className="p-1 rounded hover:bg-[#2a2f3a] text-[#9aa3b2] hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Sub-tabs */}
      <div className="grid grid-cols-3 gap-1 p-1.5 bg-[#16181d] border-b border-[#2b303a] text-[11px]">
        <button
          onClick={() => setSubTab('chat')}
          className={`py-1 rounded font-medium flex items-center justify-center gap-1 cursor-pointer ${
            subTab === 'chat' ? 'bg-[#262b35] text-[#00c978]' : 'text-[#8c95a6] hover:text-white'
          }`}
        >
          <Sparkles className="w-3 h-3" />
          <span>Copiloto</span>
        </button>
        <button
          onClick={() => setSubTab('watchdog')}
          className={`py-1 rounded font-medium flex items-center justify-center gap-1 cursor-pointer ${
            subTab === 'watchdog' ? 'bg-[#262b35] text-[#00c978]' : 'text-[#8c95a6] hover:text-white'
          }`}
        >
          <Activity className="w-3 h-3" />
          <span>Watchdog</span>
          {alerts.length > 0 && (
            <span className="px-1 rounded-full bg-[#f59e0b] text-[#14161a] text-[9px] font-bold font-mono-num">
              {alerts.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setSubTab('settings')}
          className={`py-1 rounded font-medium flex items-center justify-center gap-1 cursor-pointer ${
            subTab === 'settings' ? 'bg-[#262b35] text-[#00c978]' : 'text-[#8c95a6] hover:text-white'
          }`}
        >
          <Cpu className="w-3 h-3" />
          <span>Motor IA</span>
        </button>
      </div>

      {/* Chat Tab */}
      {subTab === 'chat' && (
        <>
          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-lg p-3 text-[12px] leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-[#252a34] border border-[#353c4a] text-white ml-6'
                    : 'bg-[#1f232b] border border-[#2d323e] text-[#dbe1eb] mr-2'
                }`}
              >
                <div className="flex items-center justify-between text-[10px] text-[#7c8596] mb-1">
                  <span className="font-semibold text-[#9aa3b2]">
                    {msg.role === 'user'
                      ? 'Você'
                      : msg.source === 'ollama'
                        ? 'Agente AD5X (Ollama)'
                        : msg.source === 'openai_compatible'
                          ? 'Agente AD5X (LLM Local)'
                          : 'Agente Especialista AD5X'}
                  </span>
                  <span className="font-mono-num">{msg.timestamp}</span>
                </div>
                <div className="whitespace-pre-wrap">
                  {msg.content.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, idx) => {
                    if (part.startsWith('**') && part.endsWith('**')) {
                      return (
                        <strong key={idx} className="font-semibold text-white">
                          {part.slice(2, -2)}
                        </strong>
                      );
                    }
                    if (part.startsWith('`') && part.endsWith('`')) {
                      return (
                        <code
                          key={idx}
                          className="px-1 py-0.5 rounded bg-[#14161a] text-[#34d399] font-mono-num text-[11px]"
                        >
                          {part.slice(1, -1)}
                        </code>
                      );
                    }
                    return <span key={idx}>{part}</span>;
                  })}
                </div>

                {msg.actions && msg.actions.length > 0 && (
                  <div className="mt-2.5 pt-2 border-t border-[#2d323e] space-y-1.5">
                    {msg.actions.map((act) => (
                      <button
                        key={act.id}
                        onClick={() => onExecuteAction(act)}
                        className="w-full text-left px-2.5 py-1.5 rounded bg-[#00b36b]/12 hover:bg-[#00b36b]/22 border border-[#00b36b]/45 text-[#34d399] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                          <Wrench className="w-3 h-3 shrink-0" />
                          <span>{act.label}</span>
                        </div>
                        <div className="text-[10px] text-[#9aa3b2] mt-0.5">{act.description}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {isThinking && (
              <div className="text-[11px] text-[#9aa3b2] px-2 py-1 animate-pulse">
                Analisando geometria, purga IFS e telemetria da AD5X...
              </div>
            )}
          </div>

          {/* Quick prompts + Input */}
          <div className="p-2.5 border-t border-[#2b303a] bg-[#15171c] space-y-2">
            <div className="flex flex-wrap gap-1">
              {quickPrompts.map((qp) => (
                <button
                  key={qp}
                  onClick={() => onSendPrompt(qp)}
                  className="text-[10px] px-2 py-1 rounded bg-[#22262f] hover:bg-[#2c313d] border border-[#313642] text-[#cbd5e1] cursor-pointer"
                >
                  {qp}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Pergunte sobre fatiamento, IFS, Z-Mod ou impressão..."
                className="flex-1 bg-[#1e2128] border border-[#323846] focus:border-[#00c978] rounded-md px-2.5 py-1.5 text-[12px] text-white outline-none"
              />
              <button
                type="submit"
                disabled={isThinking || !input.trim()}
                className="p-2 rounded-md bg-[#00b36b] hover:bg-[#00c978] disabled:opacity-40 text-[#0c1410] cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        </>
      )}

      {/* Watchdog Monitor Tab */}
      {subTab === 'watchdog' && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
          <div className="bg-[#21252e] border border-[#303542] rounded-lg p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-white">Print Watchdog Ativo</span>
              <input
                type="checkbox"
                checked={providerSettings.watchdogEnabled}
                onChange={(e) => onUpdateProvider({ watchdogEnabled: e.target.checked })}
                className="w-4 h-4 accent-[#00b36b] cursor-pointer"
              />
            </div>
            <p className="text-[11px] text-[#9aa3b2]">
              Monitora automaticamente variação térmica do bico (±6 °C), queda da mesa PEI, ventilação PLA e taxa de desperdício IFS.
            </p>
            <div className="grid grid-cols-3 gap-1.5 pt-1 text-center font-mono-num text-[11px]">
              <div className="bg-[#14161a] rounded p-1.5 border border-[#2b303a]">
                <div className="text-[9px] text-[#7c8596]">BICO</div>
                <div className="text-white font-semibold">{telemetry.nozzleTemp.toFixed(0)}°C</div>
              </div>
              <div className="bg-[#14161a] rounded p-1.5 border border-[#2b303a]">
                <div className="text-[9px] text-[#7c8596]">MESA</div>
                <div className="text-white font-semibold">{telemetry.bedTemp.toFixed(0)}°C</div>
              </div>
              <div className="bg-[#14161a] rounded p-1.5 border border-[#2b303a]">
                <div className="text-[9px] text-[#7c8596]">CAMADA</div>
                <div className="text-[#34d399] font-semibold">
                  {telemetry.currentLayer}/{telemetry.totalLayers}
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#8c95a6]">
              Alertas em Tempo Real ({alerts.length})
            </div>
            {alerts.length === 0 ? (
              <div className="p-4 rounded-lg bg-[#14161a] border border-[#2b303a] text-center space-y-1.5">
                <CheckCircle2 className="w-6 h-6 text-[#00c978] mx-auto" />
                <div className="text-[12px] font-medium text-white">Operação Nominal</div>
                <p className="text-[11px] text-[#8c95a6]">
                  Nenhuma anomalia térmica, mecânica ou de desperdício crítico detectada.
                </p>
              </div>
            ) : (
              alerts.map((a) => (
                <div
                  key={a.id}
                  className={`p-3 rounded-lg border text-[11px] space-y-1 ${
                    a.severity === 'critical'
                      ? 'bg-[#ef4444]/12 border-[#ef4444]/45 text-[#fca5a5]'
                      : 'bg-[#f59e0b]/12 border-[#f59e0b]/45 text-[#fcd34d]'
                  }`}
                >
                  <div className="flex items-center justify-between font-semibold">
                    <span className="flex items-center gap-1.5">
                      {a.severity === 'critical' ? (
                        <ShieldAlert className="w-3.5 h-3.5" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5" />
                      )}
                      <span>{a.title}</span>
                    </span>
                    <span className="font-mono-num text-[10px] opacity-80">{a.timestamp}</span>
                  </div>
                  <p className="opacity-90 leading-snug">{a.detail}</p>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Open-Source LLM Settings Tab */}
      {subTab === 'settings' && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 text-[12px]">
          <div className="space-y-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8c95a6]">
              Motor do Agente (100% Open-Source)
            </span>
            <select
              value={providerSettings.provider}
              onChange={(e) => {
                const p = e.target.value as AgentProviderSettings['provider'];
                onUpdateProvider({
                  provider: p,
                  baseUrl:
                    p === 'ollama'
                      ? 'http://127.0.0.1:11434'
                      : p === 'openai_compatible'
                        ? 'http://127.0.0.1:1234/v1'
                        : providerSettings.baseUrl,
                });
              }}
              className="w-full bg-[#14161a] border border-[#323846] rounded px-2.5 py-2 text-white"
            >
              <option value="builtin">Especialista AD5X Offline (Integrado — Zero Setup)</option>
              <option value="ollama">Ollama Local (Llama 3.1 / Qwen 2.5 / Gemma 3)</option>
              <option value="openai_compatible">LM Studio / OpenAI-Compatible Local</option>
            </select>
          </div>

          {providerSettings.provider !== 'builtin' && (
            <div className="space-y-2.5 bg-[#21252e] border border-[#303542] rounded-lg p-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-[#9aa3b2]">URL do Servidor Local</span>
                <input
                  type="text"
                  value={providerSettings.baseUrl}
                  onChange={(e) => onUpdateProvider({ baseUrl: e.target.value })}
                  className="w-full bg-[#14161a] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-[11px] text-white"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-[#9aa3b2]">Modelo Open-Source</span>
                <input
                  type="text"
                  placeholder="qwen2.5:7b"
                  value={providerSettings.model}
                  onChange={(e) => onUpdateProvider({ model: e.target.value })}
                  className="w-full bg-[#14161a] border border-[#323846] rounded px-2.5 py-1.5 font-mono-num text-[11px] text-white"
                />
              </label>

              {providerSettings.provider === 'ollama' && (
                <button
                  onClick={handleCheckOllama}
                  className="w-full py-1.5 rounded bg-[#2a303c] hover:bg-[#353d4d] text-[#34d399] text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Detectar Modelos no Ollama Local</span>
                </button>
              )}

              {ollamaStatus.checked && (
                <div className="text-[11px] bg-[#14161a] rounded p-2 border border-[#2b303a]">
                  {ollamaStatus.online ? (
                    <div className="space-y-1">
                      <div className="text-[#34d399] font-semibold">
                        Ollama online ({ollamaStatus.models.length} modelos)
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {ollamaStatus.models.map((m) => (
                          <button
                            key={m}
                            onClick={() => onUpdateProvider({ model: m })}
                            className="px-1.5 py-0.5 rounded bg-[#232833] text-white font-mono-num text-[10px] hover:bg-[#00b36b] hover:text-[#0c1410] cursor-pointer"
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="text-[#fbbf24]">{ollamaStatus.error}</div>
                  )}
                </div>
              )}
            </div>
          )}

          <label className="flex items-center justify-between bg-[#21252e] border border-[#303542] rounded-lg p-3 cursor-pointer">
            <div>
              <div className="text-[12px] font-medium text-white">Auditar automaticamente ao fatiar</div>
              <div className="text-[10px] text-[#8c95a6]">
                O agente revisa desperdício IFS e overhangs após cada fatiamento.
              </div>
            </div>
            <input
              type="checkbox"
              checked={providerSettings.autoAnalyzeOnSlice}
              onChange={(e) => onUpdateProvider({ autoAnalyzeOnSlice: e.target.checked })}
              className="w-4 h-4 accent-[#00b36b]"
            />
          </label>
        </div>
      )}
    </aside>
  );
}

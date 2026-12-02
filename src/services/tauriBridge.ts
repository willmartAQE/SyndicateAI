import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import {
  HardwareSpecs,
  HeartbeatPayload,
  Language,
  LeaderboardEntry,
  NetworkModelInfo,
  NetworkStats,
  OllamaModel,
  OllamaStatus,
  OllamaStreamPayload,
  SharingStatus,
  TaskSettlement,
} from '../types';
import { calculateLocalTier } from '../utils/codeExtractor';

// Verifica se l'app e' eseguita dentro il runtime nativo Tauri v2 o nel browser
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

// Timer e controller di fallback usati in puro browser senza Tauri
let browserHeartbeatTimer: number | null = null;
let browserAbortController: AbortController | null = null;
const browserWorkerAbortControllers = new Map<string, AbortController>();

function detectBrowserRepetitiveLoop(text: string): number | null {
  const len = text.length;
  const maxPat = Math.min(Math.floor(len / 3), 240);
  for (let patLen = 64; patLen <= maxPat; patLen += 1) {
    const s3 = text.slice(len - patLen, len);
    const s2 = text.slice(len - 2 * patLen, len - patLen);
    const s1 = text.slice(len - 3 * patLen, len - 2 * patLen);
    if (s3 === s2 && s2 === s1) {
      return len - patLen;
    }
  }
  return null;
}

/**
 * Controlla lo stato di Ollama (via Tauri Rust o fetch diretto in browser).
 */
export async function checkOllamaStatus(ollamaUrl: string): Promise<OllamaStatus> {
  if (isTauriRuntime()) {
    return invoke<OllamaStatus>('check_ollama_status', { ollamaUrl });
  }

  const endpoint = ollamaUrl.replace(/\/+$/, '') || 'http://localhost:11434';
  try {
    const res = await fetch(`${endpoint}/api/version`);
    if (res.ok) {
      const data = (await res.json()) as { version?: string };
      return {
        running: true,
        version: data.version || null,
        endpoint,
        error: null,
      };
    }
    return {
      running: false,
      version: null,
      endpoint,
      error: `Ollama ha risposto con stato HTTP ${res.status}`,
    };
  } catch {
    return {
      running: false,
      version: null,
      endpoint,
      error: 'Ollama non rilevato in locale. Assicurati che sia installato e avviato.',
    };
  }
}

/**
 * Recupera l'elenco dei modelli installati in Ollama.
 */
export async function listModels(ollamaUrl: string): Promise<OllamaModel[]> {
  if (isTauriRuntime()) {
    return invoke<OllamaModel[]>('list_models', { ollamaUrl });
  }

  const endpoint = ollamaUrl.replace(/\/+$/, '') || 'http://localhost:11434';
  const res = await fetch(`${endpoint}/api/tags`);
  if (!res.ok) {
    throw new Error(`Errore Ollama HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    models?: Array<{
      name: string;
      size?: number;
      modified_at?: string;
      details?: { family?: string; parameter_size?: string };
    }>;
  };

  return (data.models || []).map((m) => ({
    name: m.name,
    size: m.size || 0,
    modifiedAt: m.modified_at || null,
    family: m.details?.family || null,
    parameterSize: m.details?.parameter_size || null,
  }));
}

export interface GenerateCodeOptions {
  prompt: string;
  model: string;
  ollamaUrl: string;
  language?: Language;
  systemOverride?: string;
  temperature?: number;
  maxTokens?: number;
  emitStream?: boolean;
  onBrowserChunk?: (payload: OllamaStreamPayload) => void;
}

export interface ExecuteWorkerTaskOptions {
  jobId: string;
  prompt: string;
  model: string;
  ollamaUrl: string;
  language?: Language;
  systemOverride?: string;
  temperature?: number;
  maxTokens?: number;
  onChunk?: (payload: WorkerJobChunkPayload) => void;
}

export interface WorkerJobChunkPayload {
  jobId: string;
  token: string;
  done: boolean;
  model: string;
}

export interface WorkerJobResult {
  jobId: string;
  fullResponse: string;
  tokensGenerated: number;
  durationMs: number;
  model: string;
}

/**
 * Interrompe un job worker remoto specifico (Tauri o browser).
 */
export async function cancelWorkerJob(jobId: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('cancel_worker_job', { jobId });
    return;
  }
  const controller = browserWorkerAbortControllers.get(jobId);
  if (controller) {
    controller.abort();
    browserWorkerAbortControllers.delete(jobId);
  }
}

/**
 * Esegue un task di inferenza su Ollama per conto di un altro nodo SYND,
 * senza interferire con la chat locale dell'utente.
 */
export async function executeWorkerTask(
  options: ExecuteWorkerTaskOptions
): Promise<WorkerJobResult> {
  const {
    jobId,
    prompt,
    model,
    ollamaUrl,
    language = 'it',
    systemOverride,
    temperature = 0.2,
    maxTokens = 1024,
    onChunk,
  } = options;

  if (isTauriRuntime()) {
    return invoke<WorkerJobResult>('execute_worker_task', {
      jobId,
      prompt,
      model,
      ollamaUrl,
      language,
      systemOverride,
      temperature,
      maxTokens,
    });
  }

  const endpoint = ollamaUrl.replace(/\/+$/, '') || 'http://localhost:11434';
  const targetModel = model.trim() || 'codellama:7b';
  const replyLanguage = language === 'en' ? 'English' : 'Italian';
  const systemPrompt =
    systemOverride?.trim() ||
    `You are Synd AI, an ultra-concise expert coding assistant. Output clean, bug-free code inside fenced markdown blocks first, followed by at most 2 concise sentences in ${replyLanguage}.`;

  const controller = new AbortController();
  browserWorkerAbortControllers.set(jobId, controller);
  const startedAt = performance.now();

  const res = await fetch(`${endpoint}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: controller.signal,
    body: JSON.stringify({
      model: targetModel,
      prompt,
      system: systemPrompt,
      stream: true,
      keep_alive: '10m',
      options: {
        temperature,
        top_p: 0.9,
        repeat_penalty: 1.12,
        num_ctx: 4096,
        num_predict: maxTokens,
      },
    }),
  });

  if (!res.ok || !res.body) {
    browserWorkerAbortControllers.delete(jobId);
    const errText = await res.text().catch(() => '');
    throw new Error(`Errore Ollama worker (HTTP ${res.status}): ${errText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullResponse = '';
  let tokenChunks = 0;
  let evalCount: number | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parsed = JSON.parse(trimmed) as {
          response?: string;
          done?: boolean;
          error?: string;
          eval_count?: number;
        };
        if (parsed.error) throw new Error(parsed.error);
        if (typeof parsed.eval_count === 'number') {
          evalCount = parsed.eval_count;
        }
        if (parsed.response) {
          tokenChunks += 1;
          fullResponse += parsed.response;
          const cutIdx = detectBrowserRepetitiveLoop(fullResponse);
          if (cutIdx !== null) {
            fullResponse = fullResponse.slice(0, cutIdx);
            await reader.cancel().catch(() => {});
            return {
              jobId,
              fullResponse,
              tokensGenerated: evalCount ?? tokenChunks,
              durationMs: Math.round(performance.now() - startedAt),
              model: targetModel,
            };
          }
          onChunk?.({
            jobId,
            token: parsed.response,
            done: Boolean(parsed.done),
            model: targetModel,
          });
        }
      }
    }
  } finally {
    browserWorkerAbortControllers.delete(jobId);
  }

  return {
    jobId,
    fullResponse,
    tokensGenerated: evalCount ?? tokenChunks,
    durationMs: Math.round(performance.now() - startedAt),
    model: targetModel,
  };
}

/**
 * Interrompe la generazione Ollama corrente (Tauri o browser).
 */
export async function cancelGeneration(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('cancel_generation');
    return;
  }
  browserAbortController?.abort();
  browserAbortController = null;
}

/**
 * Apre il selettore file nativo per scegliere cartella e nome file in cui salvare il codice.
 * Ritorna il percorso salvato o null se l'utente annulla.
 */
export async function saveCodeFile(
  content: string,
  defaultFilename: string
): Promise<string | null> {
  if (isTauriRuntime()) {
    return invoke<string | null>('save_code_file', { content, defaultFilename });
  }

  // Fallback browser con File System Access API (se disponibile) o Blob download
  const win = window as Window & {
    showSaveFilePicker?: (opts: {
      suggestedName?: string;
    }) => Promise<{
      name: string;
      createWritable: () => Promise<{
        write: (data: string) => Promise<void>;
        close: () => Promise<void>;
      }>;
    }>;
  };

  if (typeof win.showSaveFilePicker === 'function') {
    try {
      const handle = await win.showSaveFilePicker({ suggestedName: defaultFilename });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return handle.name;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
    }
  }

  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = defaultFilename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return defaultFilename;
}

/**
 * Avvia la generazione di codice in streaming tramite Ollama ottimizzata per velocita' e basso consumo token.
 */
export async function generateCode(options: GenerateCodeOptions): Promise<string> {
  const {
    prompt,
    model,
    ollamaUrl,
    language = 'it',
    systemOverride,
    temperature = 0.2,
    maxTokens = 1024,
    emitStream = true,
    onBrowserChunk,
  } = options;

  if (isTauriRuntime()) {
    return invoke<string>('generate_code', {
      prompt,
      model,
      ollamaUrl,
      language,
      systemOverride,
      temperature,
      maxTokens,
      emitStream,
    });
  }

  const endpoint = ollamaUrl.replace(/\/+$/, '') || 'http://localhost:11434';
  const targetModel = model.trim() || 'codellama:7b';
  const replyLanguage = language === 'en' ? 'English' : 'Italian';
  const systemPrompt =
    systemOverride?.trim() ||
    `You are Synd AI, an ultra-concise expert coding assistant. Output clean, bug-free code inside fenced markdown blocks first, followed by at most 2 concise sentences in ${replyLanguage}.`;

  browserAbortController?.abort();
  browserAbortController = new AbortController();

  const res = await fetch(`${endpoint}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: browserAbortController.signal,
    body: JSON.stringify({
      model: targetModel,
      prompt,
      system: systemPrompt,
      stream: true,
      keep_alive: '10m',
      options: {
        temperature,
        top_p: 0.9,
        repeat_penalty: 1.12,
        num_ctx: 4096,
        num_predict: maxTokens,
      },
    }),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    if (res.status === 404 || errText.includes('not found')) {
      throw new Error(
        `Modello '${targetModel}' non trovato in locale. Esegui \`ollama pull ${targetModel}\` oppure scegli un altro modello.`
      );
    }
    throw new Error(`Errore Ollama (HTTP ${res.status}): ${errText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullResponse = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parsed = JSON.parse(trimmed) as { response?: string; done?: boolean; error?: string };
        if (parsed.error) throw new Error(parsed.error);
        if (parsed.response) {
          fullResponse += parsed.response;
          const cutIdx = detectBrowserRepetitiveLoop(fullResponse);
          if (cutIdx !== null) {
            fullResponse = fullResponse.slice(0, cutIdx);
            await reader.cancel().catch(() => {});
            return fullResponse;
          }
          if (emitStream) {
            onBrowserChunk?.({
              token: parsed.response,
              done: Boolean(parsed.done),
              model: targetModel,
            });
          }
        }
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return fullResponse;
    }
    throw err;
  } finally {
    browserAbortController = null;
  }

  return fullResponse;
}

/**
 * Ottiene le specifiche hardware reali tramite Rust (con fallback simulato in modalita' Web).
 */
export async function getHardwareSpecs(): Promise<HardwareSpecs> {
  if (isTauriRuntime()) {
    return invoke<HardwareSpecs>('get_hardware_specs');
  }

  const memoryEstimate =
    typeof navigator !== 'undefined' && 'deviceMemory' in navigator
      ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory || 16)
      : 16;

  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 8 : 8;
  // Mini-benchmark FP32 rapido in JS (~40ms) per la modalita' Web Preview
  const start = performance.now();
  let acc = 1.0001;
  let ops = 0;
  while (performance.now() - start < 40) {
    for (let i = 0; i < 4096; i += 1) {
      acc = acc * 1.0000001 + 0.0000001;
    }
    ops += 8192;
  }
  const elapsedSec = Math.max((performance.now() - start) / 1000, 0.001);
  // Scala per il thread singolo JS rispetto ai core logici disponibili
  const measuredCpuGflops = Number(
    (Math.min((ops / elapsedSec / 1e9) * cores * 8, cores * 25)).toFixed(1)
  );
  if (acc === 0) console.log(acc);

  return {
    cpuModel: 'Browser Sandbox CPU',
    cpuCores: cores,
    ramGb: memoryEstimate,
    gpuName: null,
    gpuVramGb: 0,
    measuredCpuGflops,
    estimatedGpuTflops: 0,
    estimatedTotalTflops: Number((measuredCpuGflops / 1000).toFixed(2)),
    os: 'Web Preview',
    nodeLabel: 'SYND-Web',
  };
}

/**
 * Registra il nodo e avvia l'invio periodico degli heartbeat ogni 5 secondi.
 */
export async function startSharingMode(params: {
  serverUrl: string;
  nodeName: string;
  existingNodeId: string | null;
  authToken?: string | null;
  signedAuth?: { publicKey: string; authTimestamp: number; signature: string } | null;
  specs: HardwareSpecs | null;
  onBrowserHeartbeat?: (payload: HeartbeatPayload) => void;
  onBrowserError?: (message: string) => void;
}): Promise<SharingStatus> {
  if (isTauriRuntime()) {
    return invoke<SharingStatus>('start_sharing_mode', {
      serverUrl: params.serverUrl,
      nodeName: params.nodeName,
      existingNodeId: params.existingNodeId,
      authToken: params.authToken ?? null,
      publicKey: params.signedAuth?.publicKey ?? null,
      authTimestamp: params.signedAuth?.authTimestamp ?? null,
      signature: params.signedAuth?.signature ?? null,
    });
  }

  // Fallback per modalita' anteprima Web senza backend Rust
  const baseUrl = params.serverUrl.replace(/\/+$/, '');
  const specs = params.specs || (await getHardwareSpecs());

  const regRes = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nodeId: params.existingNodeId,
      name: params.nodeName || specs.nodeLabel,
      cpuModel: specs.cpuModel,
      cpuCores: specs.cpuCores,
      ramGb: specs.ramGb,
      gpuName: specs.gpuName,
      gpuVramGb: specs.gpuVramGb,
      measuredCpuGflops: specs.measuredCpuGflops,
      ...(params.signedAuth || {}),
    }),
  });

  if (!regRes.ok) {
    throw new Error(`Registrazione nodo fallita (HTTP ${regRes.status}).`);
  }

  const reg = (await regRes.json()) as {
    nodeId: string;
    tier: 'S' | 'A' | 'B' | 'C';
    credits: number;
    authToken?: string;
  };
  const resolvedToken = reg.authToken || params.authToken || null;

  const sendTick = async () => {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (resolvedToken) {
        headers['X-Synd-Token'] = resolvedToken;
      }
      const hbRes = await fetch(`${baseUrl}/heartbeat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ nodeId: reg.nodeId, sharing: true }),
      });
      if (hbRes.ok) {
        const payload = (await hbRes.json()) as HeartbeatPayload;
        params.onBrowserHeartbeat?.(payload);
      }
    } catch {
      params.onBrowserError?.('Server di coordinamento non raggiungibile.');
    }
  };

  await sendTick();
  if (browserHeartbeatTimer !== null) {
    window.clearInterval(browserHeartbeatTimer);
  }
  browserHeartbeatTimer = window.setInterval(sendTick, 5000);

  return {
    isSharing: true,
    nodeId: reg.nodeId,
    tier: reg.tier || calculateLocalTier(specs.ramGb, specs.gpuVramGb),
    credits: reg.credits,
    serverUrl: baseUrl,
    message: 'Sharing Mode attiva (modalita Web Preview).',
    authToken: resolvedToken,
  };
}

/**
 * Ferma la Sharing Mode e invia un ultimo heartbeat con sharing: false.
 */
export async function stopSharingMode(
  serverUrl: string,
  nodeId: string | null,
  authToken?: string | null
): Promise<SharingStatus> {
  if (isTauriRuntime()) {
    return invoke<SharingStatus>('stop_sharing_mode');
  }

  if (browserHeartbeatTimer !== null) {
    window.clearInterval(browserHeartbeatTimer);
    browserHeartbeatTimer = null;
  }

  const baseUrl = serverUrl.replace(/\/+$/, '');
  let credits = 0;
  let tier: 'S' | 'A' | 'B' | 'C' | null = null;

  if (nodeId) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) {
        headers['X-Synd-Token'] = authToken;
      }
      const res = await fetch(`${baseUrl}/heartbeat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ nodeId, sharing: false }),
      });
      if (res.ok) {
        const data = (await res.json()) as HeartbeatPayload;
        credits = data.credits;
        tier = data.tier;
      }
    } catch {
      // Ignora errori di rete in fase di arresto
    }
  }

  return {
    isSharing: false,
    nodeId,
    tier,
    credits,
    serverUrl: baseUrl,
    message: 'Sharing Mode disattivata.',
    authToken: authToken ?? null,
  };
}

/**
 * Registra il nodo al primo avvio (senza attivare necessariamente la Sharing Mode) per ottenere Node ID, Tier e authToken.
 */
export async function registerNodeOnServer(
  serverUrl: string,
  specs: HardwareSpecs,
  nodeName: string,
  existingNodeId: string | null,
  signedAuth?: { publicKey: string; authTimestamp: number; signature: string } | null
): Promise<{
  nodeId: string;
  name: string;
  tier: 'S' | 'A' | 'B' | 'C';
  credits: number;
  authToken?: string;
  verifiedIdentity?: boolean;
}> {
  const baseUrl = serverUrl.replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nodeId: existingNodeId,
      name: nodeName || specs.nodeLabel,
      cpuModel: specs.cpuModel,
      cpuCores: specs.cpuCores,
      ramGb: specs.ramGb,
      gpuName: specs.gpuName,
      gpuVramGb: specs.gpuVramGb,
      measuredCpuGflops: specs.measuredCpuGflops,
      ...(signedAuth || {}),
    }),
  });

  if (!res.ok) {
    throw new Error(`Impossibile registrare il nodo (HTTP ${res.status})`);
  }

  return res.json();
}

/**
 * Recupera la classifica globale e le statistiche dal server di coordinamento.
 */
export async function fetchLeaderboardFromServer(serverUrl: string): Promise<{
  leaderboard: LeaderboardEntry[];
  stats: NetworkStats;
  networkModels?: NetworkModelInfo[];
  recentSettlements?: TaskSettlement[];
}> {
  const baseUrl = serverUrl.replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/leaderboard`);
  if (!res.ok) {
    throw new Error(`Leaderboard non disponibile (HTTP ${res.status})`);
  }
  return res.json();
}

/**
 * Sottoscrive tutti gli eventi Tauri emessi dal backend Rust.
 */
export async function subscribeTauriEvents(handlers: {
  onOllamaChunk: (payload: OllamaStreamPayload) => void;
  onOllamaError: (error: string) => void;
  onHeartbeat: (payload: HeartbeatPayload) => void;
  onSyndError: (error: string) => void;
  onWorkerChunk?: (payload: WorkerJobChunkPayload) => void;
}): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }

  const promises: Array<Promise<UnlistenFn>> = [
    listen<OllamaStreamPayload>('ollama-chunk', (e) => handlers.onOllamaChunk(e.payload)),
    listen<string>('ollama-error', (e) => handlers.onOllamaError(e.payload)),
    listen<HeartbeatPayload>('synd-heartbeat', (e) => handlers.onHeartbeat(e.payload)),
    listen<string>('synd-error', (e) => handlers.onSyndError(e.payload)),
  ];

  if (handlers.onWorkerChunk) {
    const workerChunkHandler = handlers.onWorkerChunk;
    promises.push(
      listen<WorkerJobChunkPayload>('worker-job-chunk', (e) => workerChunkHandler(e.payload))
    );
  }

  const unlisteners = await Promise.all(promises);

  return () => {
    for (const unlisten of unlisteners) {
      unlisten();
    }
  };
}


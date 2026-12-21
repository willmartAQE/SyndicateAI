import { invoke, listen, UnlistenFn, hasNativeTransport } from './rpcRuntime';
import {
  ActiveNetworkJob,
  CodeSearchMatch,
  CpuValidationResult,
  DatasetExampleInput,
  DatasetStats,
  EngineInstallProgress,
  EngineInstallResult,
  EngineRecommendation,
  ExternalLinkContent,
  HardwareSpecs,
  HeartbeatPayload,
  Language,
  LeaderboardEntry,
  NetworkModelInfo,
  NetworkStats,
  OllamaModel,
  OllamaInstallProgress,
  OllamaStatus,
  OllamaStreamPayload,
  RagIndexProgress,
  RagIndexStatus,
  RagSearchResponse,
  RuntimeSmokeResult,
  SavedLoraAdapter,
  SharingStatus,
  TaskSettlement,
  TrainerEnvironmentStatus,
  TrainingJobConfig,
  TrainingLocalResult,
  TrainingProgressEvent,
} from '../types';
import { calculateLocalTier, hasUsableCodeOrText } from '../utils/codeExtractor';

// Verifica se l'app e' eseguita in un contesto con trasporto nativo: il runtime
// Tauri (renderer) oppure un adattatore RPC installato dall'extension host.
export function isTauriRuntime(): boolean {
  return hasNativeTransport();
}

// Timer e controller di fallback usati in puro browser senza Tauri
let browserHeartbeatTimer: number | null = null;
let browserAbortController: AbortController | null = null;
let browserModelInstallAbortController: AbortController | null = null;
const browserWorkerAbortControllers = new Map<string, AbortController>();
let runtimeEngineApiKey = '';

export function setRuntimeEngineApiKey(apiKey: string | null | undefined): void {
  runtimeEngineApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
}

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
 * Rimuove eventuali UTF-16 lone surrogates (es. emoji troncate a meta' da `.slice()`)
 * che in JSON producono `\ud83d` isolati rifiutati da `serde_json` lato Rust con
 * "unexpected end of hex escape".
 */
export function sanitizeUtf16ForJson(text: string): string {
  if (!text || !/[\uD800-\uDFFF]/.test(text)) {
    return text;
  }
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // lone low surrogate: salta
    } else {
      out += text[i];
    }
  }
  return out;
}

/**
 * Controlla lo stato di Ollama (via Tauri Rust o fetch diretto in browser).
 */
export async function checkOllamaStatus(
  ollamaUrl: string,
  engineApiKey?: string
): Promise<OllamaStatus> {
  const resolvedKey = engineApiKey?.trim() || runtimeEngineApiKey || null;
  if (isTauriRuntime()) {
    return invoke<OllamaStatus>('check_ollama_status', {
      ollamaUrl,
      engineApiKey: resolvedKey,
    });
  }

  const endpoint = ollamaUrl.replace(/\/+$/, '') || 'http://localhost:11434';
  try {
    const res = await fetch(`${endpoint}/api/version`);
    if (res.ok) {
      const data = (await res.json()) as { version?: string };
      let loadedModels: OllamaStatus['loadedModels'] = [];
      let cpuOffloadActive = false;
      try {
        const psController = new AbortController();
        const psTimer = window.setTimeout(() => psController.abort(), 1500);
        const psRes = await fetch(`${endpoint}/api/ps`, { signal: psController.signal });
        window.clearTimeout(psTimer);
        if (psRes.ok) {
          const psData = (await psRes.json()) as {
            models?: Array<{
              name: string;
              size?: number;
              size_vram?: number;
              context_length?: number;
            }>;
          };
          loadedModels = (psData.models || []).map((m) => {
            const sizeBytes = Number(m.size) || 0;
            const vramBytes = Number(m.size_vram) || 0;
            const vramPercent =
              sizeBytes > 0 ? Math.round((Math.min(vramBytes, sizeBytes) / sizeBytes) * 100) : 0;
            return {
              name: m.name,
              sizeBytes,
              vramBytes,
              vramPercent,
              contextLength: m.context_length,
            };
          });
          cpuOffloadActive = loadedModels.some((m) => m.sizeBytes > 0 && m.vramPercent < 90);
        }
      } catch {
        // Ignora errori secondari su /api/ps
      }
      return {
        running: true,
        version: data.version || null,
        endpoint,
        error: null,
        loadedModels,
        cpuOffloadActive,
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
 * Avvia automaticamente `ollama serve` in background (solo in runtime Tauri e su endpoint locale)
 * se il demone non risponde, attendendo fino a ~8s che diventi operativo.
 */
export async function ensureOllamaRunning(
  ollamaUrl: string,
  engineApiKey?: string
): Promise<OllamaStatus> {
  const resolvedKey = engineApiKey?.trim() || runtimeEngineApiKey || null;
  if (isTauriRuntime()) {
    return invoke<OllamaStatus>('ensure_ollama_running', {
      ollamaUrl,
      engineApiKey: resolvedKey,
    });
  }
  return checkOllamaStatus(ollamaUrl, engineApiKey);
}

export async function installOllama(): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Installazione automatica di Ollama disponibile solo nell’app desktop.');
  }
  await invoke<void>('install_ollama');
}

/**
 * Recupera l'elenco dei modelli installati in Ollama.
 */
export async function listModels(
  ollamaUrl: string,
  engineApiKey?: string
): Promise<OllamaModel[]> {
  const resolvedKey = engineApiKey?.trim() || runtimeEngineApiKey || null;
  if (isTauriRuntime()) {
    return invoke<OllamaModel[]>('list_models', {
      ollamaUrl,
      engineApiKey: resolvedKey,
    });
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

export interface DroppedAttachmentPayload {
  name: string;
  kind: 'image' | 'text' | string;
  mimeType: string;
  sizeBytes: number;
  base64?: string | null;
  textContent?: string | null;
  truncated: boolean;
}

export async function readDroppedAttachment(
  filePath: string
): Promise<DroppedAttachmentPayload> {
  if (!isTauriRuntime()) {
    throw new Error('Lettura percorso drag-and-drop disponibile solo nel runtime desktop.');
  }
  return invoke<DroppedAttachmentPayload>('read_dropped_attachment', { filePath });
}

export interface GenerateCodeOptions {
  prompt: string;
  model: string;
  ollamaUrl: string;
  engineApiKey?: string;
  language?: Language;
  systemOverride?: string;
  temperature?: number;
  maxTokens?: number;
  numCtx?: number;
  repeatPenalty?: number;
  repeatLastN?: number;
  jsonSchema?: Record<string, unknown>;
  emitStream?: boolean;
  images?: string[];
  onBrowserChunk?: (payload: OllamaStreamPayload) => void;
}

export interface ExecuteWorkerTaskOptions {
  jobId: string;
  prompt: string;
  model: string;
  ollamaUrl: string;
  engineApiKey?: string;
  language?: Language;
  systemOverride?: string;
  temperature?: number;
  maxTokens?: number;
  numCtx?: number;
  repeatPenalty?: number;
  repeatLastN?: number;
  jsonSchema?: Record<string, unknown>;
  images?: string[];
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
    engineApiKey,
    language = 'it',
    systemOverride,
    temperature = 0.2,
    maxTokens = 1024,
    numCtx,
    repeatPenalty,
    repeatLastN,
    jsonSchema,
    images,
    onChunk,
  } = options;

  const resolvedNumCtx =
    typeof numCtx === 'number' && Number.isFinite(numCtx)
      ? Math.max(512, Math.min(16384, Math.round(numCtx)))
      : prompt.length < 1600
        ? 1024
        : 2048;

  if (isTauriRuntime()) {
    return invoke<WorkerJobResult>('execute_worker_task', {
      jobId,
      prompt: sanitizeUtf16ForJson(prompt),
      model,
      ollamaUrl,
      language,
      systemOverride: systemOverride ? sanitizeUtf16ForJson(systemOverride) : systemOverride,
      temperature,
      maxTokens,
      numCtx: resolvedNumCtx,
      repeatPenalty: repeatPenalty ?? null,
      repeatLastN: repeatLastN ?? null,
      jsonSchema: jsonSchema ?? null,
      images: images && images.length > 0 ? images : null,
      engineApiKey: engineApiKey?.trim() || runtimeEngineApiKey || null,
    });
  }

  const endpoint = ollamaUrl.replace(/\/+$/, '') || 'http://localhost:11434';
  const targetModel = model.trim() || 'codellama:7b';
  const replyLanguage = language === 'en' ? 'English' : 'Italian';
  const systemPrompt =
    systemOverride?.trim() ||
    `You are Syndai, Syndicate AI's ultra-concise coding assistant. When generating or editing code, output ONLY clean, bug-free code inside fenced markdown block(s) with NO intro, NO outro, and NO post-code explanation. Answer concisely in ${replyLanguage} only for non-coding questions.`;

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
      think: false,
      keep_alive: 0,
      ...(jsonSchema ? { format: jsonSchema } : {}),
      ...(images && images.length > 0 ? { images } : {}),
      options: {
        temperature,
        top_p: 0.9,
        repeat_penalty: repeatPenalty ?? (temperature >= 0.45 ? 1.15 : 1.08),
        repeat_last_n: repeatLastN ?? (temperature >= 0.45 ? 256 : 128),
        num_ctx: resolvedNumCtx,
        num_predict: maxTokens,
      },
    }),
  });

  if (!res.ok || !res.body) {
    browserWorkerAbortControllers.delete(jobId);
    const errText = await res.text().catch(() => '');
    if (
      res.status === 400 &&
      (errText.toLowerCase().includes('multimodal') ||
        errText.toLowerCase().includes('does not support'))
    ) {
      throw new Error(
        `Il modello worker '${targetModel}' non supporta richieste con immagini (multimodali).`
      );
    }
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

  if (!hasUsableCodeOrText(fullResponse)) {
    throw new Error(
      `Il modello '${targetModel}' non ha prodotto alcuna risposta visibile.`
    );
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
    engineApiKey,
    language = 'it',
    systemOverride,
    temperature = 0.2,
    maxTokens = 1024,
    numCtx,
    repeatPenalty,
    repeatLastN,
    jsonSchema,
    emitStream = true,
    images,
    onBrowserChunk,
  } = options;

  if (isTauriRuntime()) {
    return invoke<string>('generate_code', {
      prompt: sanitizeUtf16ForJson(prompt),
      model,
      ollamaUrl,
      language,
      systemOverride: systemOverride ? sanitizeUtf16ForJson(systemOverride) : systemOverride,
      temperature,
      maxTokens,
      numCtx: numCtx ?? null,
      repeatPenalty: repeatPenalty ?? null,
      repeatLastN: repeatLastN ?? null,
      jsonSchema: jsonSchema ?? null,
      emitStream,
      images: images && images.length > 0 ? images : null,
      engineApiKey: engineApiKey?.trim() || runtimeEngineApiKey || null,
    });
  }

  const endpoint = ollamaUrl.replace(/\/+$/, '') || 'http://localhost:11434';
  const targetModel = model.trim() || 'codellama:7b';
  const replyLanguage = language === 'en' ? 'English' : 'Italian';
  const systemPrompt =
    systemOverride?.trim() ||
    `You are Syndai, Syndicate AI's ultra-concise coding assistant. When generating or editing code, output ONLY clean, bug-free code inside fenced markdown block(s) with NO intro, NO outro, and NO post-code explanation. Answer concisely in ${replyLanguage} only for non-coding questions.`;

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
      think: false,
      keep_alive: '10m',
      ...(jsonSchema ? { format: jsonSchema } : {}),
      ...(images && images.length > 0 ? { images } : {}),
      options: {
        temperature,
        top_p: 0.9,
        repeat_penalty: repeatPenalty ?? (temperature >= 0.45 ? 1.15 : 1.08),
        repeat_last_n: repeatLastN ?? (temperature >= 0.45 ? 256 : 128),
        num_ctx: numCtx ?? 4096,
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
    if (
      res.status === 400 &&
      (errText.toLowerCase().includes('multimodal') ||
        errText.toLowerCase().includes('does not support'))
    ) {
      throw new Error(
        `Il modello '${targetModel}' non supporta immagini (multimodali). Installa o seleziona un modello vision (es. qwen3.5:4b o gemma4) oppure usa Auto/Rete.`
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

  if (!hasUsableCodeOrText(fullResponse)) {
    throw new Error(`Il modello '${targetModel}' non ha prodotto alcuna risposta visibile.`);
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
 * Fallback locale in modalita' Browser Preview che replica esattamente `recommend_engine` in Rust.
 */
export function recommendEngineFallback(specs: HardwareSpecs): EngineRecommendation {
  const osLower = specs.os.toLowerCase();
  const gpuLower = (specs.gpuName || '').toLowerCase();
  const cpuLower = specs.cpuModel.toLowerCase();

  const isAppleSilicon =
    (osLower.includes('mac') || osLower.includes('darwin')) &&
    (gpuLower.includes('apple') || cpuLower.includes('apple'));

  const hardwareSummary = isAppleSilicon
    ? `Apple Silicon · ${specs.ramGb.toFixed(1)} GB Unified RAM`
    : specs.gpuName
      ? specs.gpuVramGb > 0
        ? `${specs.gpuName} · ${specs.gpuVramGb.toFixed(1)} GB VRAM · ${specs.ramGb.toFixed(1)} GB RAM`
        : `${specs.gpuName} · ${specs.ramGb.toFixed(1)} GB RAM`
      : `CPU Only (${specs.cpuCores} core) · ${specs.ramGb.toFixed(1)} GB RAM`;

  let profile: 'pro' | 'performance' | 'balanced' | 'light' = 'light';
  let isProNode = false;

  if (isAppleSilicon) {
    if (specs.ramGb >= 64) {
      profile = 'pro';
      isProNode = true;
    } else if (specs.ramGb >= 32) {
      profile = 'performance';
    } else if (specs.ramGb >= 16) {
      profile = 'balanced';
    }
  } else if (specs.gpuVramGb >= 24 || specs.ramGb >= 64) {
    profile = 'pro';
    isProNode = true;
  } else if (specs.gpuVramGb >= 12) {
    profile = 'performance';
  } else if (specs.gpuVramGb >= 8 || (specs.ramGb >= 16 && specs.gpuVramGb > 0)) {
    profile = 'balanced';
  }

  if (profile === 'pro') {
    return {
      modelId: 'deepseek-coder-v2:16b',
      displayName: 'DeepSeek-Coder-V2:Lite',
      rationaleIt: 'Massima intelligenza, ragionamento complesso e architettura multi-file.',
      rationaleEn: 'Peak coding intelligence, deep reasoning, and complex multi-file tasks.',
      estimatedSizeGb: 16.0,
      estimatedSizeLabel: '~16 GB',
      tierProfile: 'pro',
      isProNode,
      isAppleSilicon,
      hardwareSummary,
    };
  }

  if (profile === 'performance') {
    return {
      modelId: 'qwen2.5-coder:14b',
      displayName: 'Qwen 2.5 Coder:14b',
      rationaleIt: 'Alta precisione in Agent Mode, patch chirurgiche e ragionamento multi-file interamente in VRAM.',
      rationaleEn: 'High coding precision for Agent Mode, surgical patches, and multi-file edits inside VRAM.',
      estimatedSizeGb: 9.0,
      estimatedSizeLabel: '~9.0 GB',
      tierProfile: 'performance',
      isProNode,
      isAppleSilicon,
      hardwareSummary,
    };
  }

  if (profile === 'balanced') {
    return {
      modelId: 'qwen2.5-coder:7b',
      displayName: 'Qwen 2.5 Coder:7b',
      rationaleIt: 'Miglior bilanciamento velocità/qualità per il Vibe Coding quotidiano.',
      rationaleEn: 'Best speed-to-quality balance for everyday Vibe Coding.',
      estimatedSizeGb: 4.7,
      estimatedSizeLabel: '~4.7 GB',
      tierProfile: 'balanced',
      isProNode,
      isAppleSilicon,
      hardwareSummary,
    };
  }

  return {
    modelId: 'qwen2.5-coder:3b',
    displayName: 'Qwen 2.5 Coder:3b',
    rationaleIt: 'Leggero, instruct e reattivo: compatibile con Agent Mode su CPU o RAM ridotta.',
    rationaleEn: 'Lightweight instruct model: fast and Agent-compatible on CPU or compact RAM.',
    estimatedSizeGb: 1.9,
    estimatedSizeLabel: '~1.9 GB',
    tierProfile: 'light',
    isProNode,
    isAppleSilicon,
    hardwareSummary,
  };
}

/**
 * Ritorna il motore AI ottimale consigliato automaticamente dal backend Rust (o fallback browser).
 */
export async function getEngineRecommendation(
  specs?: HardwareSpecs | null
): Promise<EngineRecommendation> {
  if (isTauriRuntime()) {
    return invoke<EngineRecommendation>('get_engine_recommendation');
  }
  const resolved = specs || (await getHardwareSpecs());
  return recommendEngineFallback(resolved);
}

/**
 * Annulla un eventuale download modello in corso.
 */
export async function cancelModelInstall(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('cancel_model_install');
    return;
  }
  if (browserModelInstallAbortController) {
    browserModelInstallAbortController.abort();
    browserModelInstallAbortController = null;
  }
}

/**
 * Scarica e attiva il modello consigliato via Ollama `/api/pull` (streaming progresso & velocita' MB/s).
 */
export async function installRecommendedModel(options: {
  modelName?: string;
  ollamaUrl: string;
  onProgress?: (progress: EngineInstallProgress) => void;
}): Promise<EngineInstallResult> {
  if (isTauriRuntime()) {
    return invoke<EngineInstallResult>('install_recommended_model', {
      modelName: options.modelName ?? null,
      ollamaUrl: options.ollamaUrl,
    });
  }

  const endpoint = options.ollamaUrl.replace(/\/+$/, '') || 'http://localhost:11434';
  const rawModel = options.modelName?.trim() || '';
  const targetModel = rawModel
    ? rawModel
        .replace(/^huggingface:\/\//i, 'hf.co/')
        .replace(/^https?:\/\/(?:www\.)?huggingface\.co\//i, 'hf.co/')
        .replace(/\/+$/, '')
    : (await getEngineRecommendation()).modelId;
  const displayName =
    targetModel === 'deepseek-coder-v2:16b'
      ? 'DeepSeek-Coder-V2:Lite'
      : targetModel === 'qwen2.5-coder:14b'
        ? 'Qwen 2.5 Coder:14b'
        : targetModel === 'qwen2.5-coder:7b'
          ? 'Qwen 2.5 Coder:7b'
          : targetModel === 'qwen2.5-coder:3b'
            ? 'Qwen 2.5 Coder:3b'
            : targetModel === 'starcoder2:3b'
              ? 'StarCoder2:3b'
              : targetModel;

  browserModelInstallAbortController?.abort();
  browserModelInstallAbortController = new AbortController();

  options.onProgress?.({
    modelId: targetModel,
    status: 'pulling manifest',
    completedBytes: 0,
    totalBytes: 0,
    percent: 0,
    speedMbps: 0,
    done: false,
  });

  const res = await fetch(`${endpoint}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: browserModelInstallAbortController.signal,
    body: JSON.stringify({ name: targetModel, stream: true }),
  });

  if (!res.ok || !res.body) {
    throw new Error(`Errore download Ollama (HTTP ${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lastCompleted = 0;
  let lastTotal = 0;
  let lastSampleTime = performance.now();
  let lastSampleBytes = 0;
  let smoothedMbps = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) {
          try {
            const parsed = JSON.parse(line) as {
              status?: string;
              completed?: number;
              total?: number;
              error?: string;
            };
            if (parsed.error) {
              throw new Error(`Errore Ollama: ${parsed.error}`);
            }
            const status = parsed.status || 'downloading';
            const completed = parsed.completed ?? lastCompleted;
            const total = parsed.total ?? lastTotal;
            if (completed < lastSampleBytes) {
              lastSampleBytes = completed;
              lastSampleTime = performance.now();
            }
            const elapsedSec = (performance.now() - lastSampleTime) / 1000;
            if (elapsedSec >= 0.25 && completed >= lastSampleBytes) {
              const instant = (completed - lastSampleBytes) / (1024 * 1024) / elapsedSec;
              smoothedMbps =
                smoothedMbps === 0 ? instant : smoothedMbps * 0.6 + instant * 0.4;
              lastSampleBytes = completed;
              lastSampleTime = performance.now();
            }
            lastCompleted = completed;
            lastTotal = total;

            const percent =
              total > 0
                ? Math.min(100, Math.max(0, (completed / total) * 100))
                : status.toLowerCase() === 'success'
                  ? 100
                  : 0;

            options.onProgress?.({
              modelId: targetModel,
              status,
              completedBytes: completed,
              totalBytes: total,
              percent: Number(percent.toFixed(1)),
              speedMbps: Number(smoothedMbps.toFixed(2)),
              done: status.toLowerCase() === 'success',
            });
          } catch (err) {
            if (err instanceof Error && err.message.startsWith('Errore Ollama:')) {
              throw err;
            }
          }
        }
        idx = buffer.indexOf('\n');
      }
    }
  } finally {
    browserModelInstallAbortController = null;
  }

  options.onProgress?.({
    modelId: targetModel,
    status: 'success',
    completedBytes: Math.max(lastTotal, lastCompleted),
    totalBytes: Math.max(lastTotal, lastCompleted),
    percent: 100,
    speedMbps: Number(smoothedMbps.toFixed(2)),
    done: true,
  });

  return {
    modelId: targetModel,
    displayName,
    success: true,
    message: `${displayName} installato e attivato.`,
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
  activeJobs?: ActiveNetworkJob[];
}> {
  const baseUrl = serverUrl.replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/leaderboard`);
  if (!res.ok) {
    throw new Error(`Leaderboard non disponibile (HTTP ${res.status})`);
  }
  return res.json();
}

/**
 * Risultato del controllo aggiornamenti Git locale vs origin.
 */
export interface UpdateCheckResult {
  updateAvailable: boolean;
  canAutoUpdate: boolean;
  localVersion: string;
  remoteVersion: string | null;
  localCommit: string | null;
  remoteCommit: string | null;
  branch: string;
  projectDir: string | null;
  releaseUrl?: string | null;
  error: string | null;
}

/**
 * Controlla se su `origin/<branch>` sono presenti nuovi commit rispetto a `HEAD` locale.
 */
export async function checkAppUpdate(): Promise<UpdateCheckResult | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<UpdateCheckResult>('check_app_update');
  } catch {
    return null;
  }
}

/**
 * Avvia lo script di auto-aggiornamento scollegato (`git pull` + `--build` + riavvio) e chiude l'app.
 */
export async function triggerAppUpdate(): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Auto-aggiornamento disponibile solo nella desktop app.');
  }
  return invoke<string>('trigger_app_update');
}

/**
 * Apre un URL esterno nel browser di sistema (usato per scaricare gli installer delle nuove Release).
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('open_external_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Legge e interpreta fino a 4 link esterni (GitHub repo/blob/tree/gist/issue, JSON, Markdown o HTML) tramite backend Rust.
 */
export async function fetchExternalLinks(urls: string[]): Promise<ExternalLinkContent[]> {
  if (!isTauriRuntime() || urls.length === 0) {
    return [];
  }
  return invoke<ExternalLinkContent[]>('fetch_external_links', { urls });
}

/**
 * Cerca repository GitHub pubblici e documentazione web/API ufficiale quando l'utente non ha incollato un URL esplicito.
 */
export async function searchExternalContext(
  queries: string[],
  includeGithub = true
): Promise<ExternalLinkContent[]> {
  if (!isTauriRuntime() || queries.length === 0) {
    return [];
  }
  return invoke<ExternalLinkContent[]>('search_external_context', {
    queries,
    includeGithub,
  });
}

// ============================================================================
// AGENT MODE BRIDGE (Filesystem, Git Versioning, Terminal & Context)
// ============================================================================

function requireTauriAgent(): void {
  if (!isTauriRuntime()) {
    throw new Error('Agent Mode richiede la desktop app Tauri nativa (accede al filesystem locale in sandbox).');
  }
}

export async function pickProjectFolder(): Promise<string | null> {
  requireTauriAgent();
  return invoke<string | null>('pick_project_folder');
}

export async function openProjectFolder(path: string): Promise<import('../types').ProjectOverview> {
  requireTauriAgent();
  return invoke<import('../types').ProjectOverview>('open_project_folder', { path });
}

export async function getProjectTree(): Promise<import('../types').ProjectOverview> {
  requireTauriAgent();
  return invoke<import('../types').ProjectOverview>('get_project_tree');
}

export async function readProjectFile(path: string): Promise<import('../types').ProjectFileContent> {
  requireTauriAgent();
  return invoke<import('../types').ProjectFileContent>('read_file', { path });
}

export async function writeProjectFile(
  path: string,
  content: string
): Promise<import('../types').FileWriteResult> {
  requireTauriAgent();
  return invoke<import('../types').FileWriteResult>('write_file', { path, content });
}

export async function deleteProjectFile(path: string): Promise<string> {
  requireTauriAgent();
  return invoke<string>('delete_file', { path });
}

export async function createProjectDirectory(path: string): Promise<string> {
  requireTauriAgent();
  return invoke<string>('create_directory', { path });
}

export async function initGitIfNeeded(): Promise<boolean> {
  requireTauriAgent();
  return invoke<boolean>('init_git_if_needed');
}

export async function createGitCheckpoint(): Promise<import('../types').CheckpointResult> {
  requireTauriAgent();
  return invoke<import('../types').CheckpointResult>('create_checkpoint');
}

export async function getDiffSinceCheckpoint(): Promise<import('../types').AgentFileDiff[]> {
  requireTauriAgent();
  return invoke<import('../types').AgentFileDiff[]>('get_diff_since_checkpoint');
}

export async function rollbackToCheckpoint(): Promise<string> {
  requireTauriAgent();
  return invoke<string>('rollback_to_checkpoint');
}

export async function acceptGitChanges(
  message?: string | null
): Promise<import('../types').AcceptChangesResult> {
  requireTauriAgent();
  return invoke<import('../types').AcceptChangesResult>('accept_changes', {
    message: message ?? null,
  });
}

export async function runTerminalCommand(
  command: string,
  workingDir?: string | null
): Promise<import('../types').CommandOutputResult> {
  requireTauriAgent();
  return invoke<import('../types').CommandOutputResult>('run_terminal_command', {
    command,
    workingDir: workingDir ?? null,
  });
}

export async function getCommandOutput(): Promise<import('../types').CommandOutputResult | null> {
  requireTauriAgent();
  return invoke<import('../types').CommandOutputResult | null>('get_command_output');
}

export async function buildProjectContext(): Promise<import('../types').ProjectContextPayload> {
  requireTauriAgent();
  return invoke<import('../types').ProjectContextPayload>('build_project_context');
}

export async function indexProjectRag(
  force = false,
  ollamaUrl?: string
): Promise<RagIndexStatus | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<RagIndexStatus>('index_project_rag', { force, ollamaUrl });
}

export async function queryProjectRag(params: {
  query: string;
  ollamaUrl?: string;
  topK?: number;
  excludePaths?: string[];
}): Promise<RagSearchResponse> {
  if (!isTauriRuntime() || !params.query.trim()) {
    return {
      hits: [],
      totalChars: 0,
      usedSemantic: false,
      embeddingModel: null,
    };
  }
  return invoke<RagSearchResponse>('query_project_rag', {
    query: params.query,
    ollamaUrl: params.ollamaUrl,
    topK: params.topK ?? 6,
    excludePaths: params.excludePaths ?? [],
  });
}

export async function getRagStatus(ollamaUrl?: string): Promise<RagIndexStatus | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<RagIndexStatus>('get_rag_status', { ollamaUrl });
}

export async function clearProjectRag(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('clear_project_rag');
}

export async function ctxSearch(params: {
  query: string;
  scope?: 'project' | 'session' | 'all';
  sessionId?: string;
  limit?: number;
}): Promise<import('../types').ContextSearchHit[]> {
  if (!isTauriRuntime() || !params.query.trim()) {
    return [];
  }
  return invoke<import('../types').ContextSearchHit[]>('ctx_search', {
    query: params.query,
    scope: params.scope ?? 'project',
    sessionId: params.sessionId,
    limit: params.limit ?? 6,
  });
}

export async function ctxStats(): Promise<import('../types').ContextStats | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<import('../types').ContextStats>('ctx_stats');
}

export async function ctxClear(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('ctx_clear');
}

export async function ctxIndexText(params: {
  content: string;
  source: string;
  sessionId?: string;
  category?: string;
  thresholdBytes?: number;
}): Promise<import('../types').CompressedOutput | null> {
  if (!isTauriRuntime()) return null;
  return invoke<import('../types').CompressedOutput>('ctx_index_text', {
    content: params.content,
    source: params.source,
    sessionId: params.sessionId,
    category: params.category,
    thresholdBytes: params.thresholdBytes,
  });
}

export async function subscribeRagIndexProgress(
  onProgress: (progress: RagIndexProgress) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<RagIndexProgress>('rag-index-progress', (event) => {
    onProgress(event.payload);
  });
}

export async function searchProjectFiles(
  queries: string[],
  maxResults = 12
): Promise<CodeSearchMatch[]> {
  if (!isTauriRuntime() || queries.length === 0) {
    return [];
  }
  return invoke<CodeSearchMatch[]>('search_in_files', { queries, maxResults });
}

/**
 * Sincronizza l'authToken corrente con il backend Rust così il loop heartbeat usa sempre il token aggiornato.
 * Propaga eventuali errori IPC in modo che il chiamante possa invalidare lo stato locale.
 */
export async function runParallelCpuValidation(
  paths: string[]
): Promise<CpuValidationResult> {
  if (!isTauriRuntime() || paths.length === 0) {
    return {
      success: true,
      checkedFiles: 0,
      threadsUsed: 0,
      durationMs: 0,
      summary: 'CPU validation skipped.',
      issues: [],
    };
  }
  return invoke<CpuValidationResult>('run_parallel_cpu_validation', { paths });
}

/**
 * Fix 3.49 (classe 5) — gate "red-before-fix": verifica che il test di regressione aggiunto da un
 * bug-fix sia ROSSO sul codice pre-fix. `files` = moduli sorgente pre-esistenti toccati, col
 * contenuto **pre-fix**: il core li ripristina temporaneamente, esegue la suite e pretende che
 * fallisca. Ritorna l'issue (test non significativo) oppure `null` (test valido / non applicabile).
 */
export async function verifyRegressionTestRedBeforeFix(
  files: { path: string; content: string }[]
): Promise<import('../types').CpuValidationIssue | null> {
  if (!isTauriRuntime() || files.length === 0) {
    return null;
  }
  return invoke<import('../types').CpuValidationIssue | null>(
    'verify_regression_test_red_before_fix',
    { files }
  );
}

export async function runProjectRuntimeSmokeTest(
  paths: string[]
): Promise<RuntimeSmokeResult> {
  if (!isTauriRuntime() || paths.length === 0) {
    return {
      success: true,
      durationMs: 0,
      checksRun: [],
      summary: 'Runtime smoke test skipped.',
      issues: [],
    };
  }
  return invoke<RuntimeSmokeResult>('run_project_runtime_smoke_test', { paths });
}

export async function syncAuthTokenToBackend(authToken: string | null): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('sync_auth_token', { authToken });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error('[Syndicate AI] Errore sync_auth_token verso backend Rust:', detail);
    throw new Error(`Sincronizzazione token di autenticazione fallita: ${detail}`);
  }
}

/**
 * Sottoscrive tutti gli eventi Tauri emessi dal backend Rust.
 */
export async function subscribeTauriEvents(handlers: {
  onOllamaChunk: (payload: OllamaStreamPayload) => void;
  onOllamaError: (error: string) => void;
  onHeartbeat: (payload: HeartbeatPayload) => void;
  onSyndError: (error: string) => void;
  onAuthExpired?: () => void;
  onWorkerChunk?: (payload: WorkerJobChunkPayload) => void;
  onEngineInstallProgress?: (payload: EngineInstallProgress) => void;
  onOllamaInstallProgress?: (payload: OllamaInstallProgress) => void;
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

  if (handlers.onAuthExpired) {
    const authExpiredHandler = handlers.onAuthExpired;
    promises.push(listen<string>('synd-auth-expired', () => authExpiredHandler()));
  }

  if (handlers.onWorkerChunk) {
    const workerChunkHandler = handlers.onWorkerChunk;
    promises.push(
      listen<WorkerJobChunkPayload>('worker-job-chunk', (e) => workerChunkHandler(e.payload))
    );
  }

  if (handlers.onEngineInstallProgress) {
    const progressHandler = handlers.onEngineInstallProgress;
    promises.push(
      listen<EngineInstallProgress>('engine-install-progress', (e) =>
        progressHandler(e.payload)
      )
    );
  }

  if (handlers.onOllamaInstallProgress) {
    const progressHandler = handlers.onOllamaInstallProgress;
    promises.push(
      listen<OllamaInstallProgress>('ollama-install-progress', (e) =>
        progressHandler(e.payload)
      )
    );
  }

  const unlisteners = await Promise.all(promises);

  return () => {
    for (const unlisten of unlisteners) {
      unlisten();
    }
  };
}

export interface WorkerTrainingResult {
  jobId: string;
  chunks: string[];
  archiveBytes: number;
  archiveSha256?: string;
  datasetSha256?: string;
  samplesCount: number;
  finalLoss?: number | null;
}

export async function checkTrainerEnvironment(): Promise<TrainerEnvironmentStatus> {
  if (!isTauriRuntime()) {
    return {
      pythonFound: false,
      pythonVersion: '',
      pythonExecutable: 'python3',
      venvActive: false,
      torchAvailable: false,
      cudaAvailable: false,
      mpsAvailable: false,
      bitsandbytesAvailable: false,
      peftAvailable: false,
      transformersAvailable: false,
      trlAvailable: false,
      datasetsAvailable: false,
      gpuVramGb: 0,
      readyForLora: false,
      readyForQlora: false,
      trainingBackends: [],
    };
  }
  return invoke<TrainerEnvironmentStatus>('check_trainer_environment');
}

export async function installTrainerDependencies(): Promise<TrainerEnvironmentStatus> {
  if (!isTauriRuntime()) {
    throw new Error('Setup ambiente Python disponibile solo su app Desktop.');
  }
  return invoke<TrainerEnvironmentStatus>('install_trainer_dependencies');
}

export async function getProjectDatasetStats(): Promise<DatasetStats> {
  if (!isTauriRuntime()) {
    return {
      totalExamples: 0,
      datasetPath: '.syndai/training-dataset.jsonl',
      lastUpdatedMs: 0,
      samplePreviews: [],
    };
  }
  return invoke<DatasetStats>('get_project_dataset_stats');
}

export async function appendDatasetExamples(
  examples: DatasetExampleInput[]
): Promise<DatasetStats> {
  if (!isTauriRuntime() || examples.length === 0) {
    return getProjectDatasetStats();
  }
  return invoke<DatasetStats>('append_dataset_examples', { examples });
}

export async function exportProjectDataset(): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Export dataset disponibile solo su app Desktop.');
  }
  return invoke<string>('export_project_dataset');
}

export async function runLocalLoraTraining(
  config: TrainingJobConfig
): Promise<TrainingLocalResult> {
  if (!isTauriRuntime()) {
    throw new Error('Training LoRA locale disponibile solo su app Desktop.');
  }
  return invoke<TrainingLocalResult>('run_local_lora_training', { config });
}

export async function executeWorkerTrainingJob(params: {
  jobId: string;
  baseModelHf: string;
  method: string;
  epochs: number;
  loraRank: number;
  learningRate: number;
  maxSeqLen: number;
  datasetJsonl: string;
  hfToken?: string;
  dryRun?: boolean;
  expectedDatasetSha256?: string;
}): Promise<WorkerTrainingResult> {
  if (!isTauriRuntime()) {
    throw new Error('Worker training remoto disponibile solo su app Desktop.');
  }
  return invoke<WorkerTrainingResult>('execute_worker_training_job', params);
}

export async function cancelTrainingJob(jobId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('cancel_training_job', { jobId });
}

export async function saveRemoteLoraAdapter(params: {
  adapterName: string;
  chunksB64: string[];
  baseModelHf?: string;
  method?: string;
  expectedArchiveSha256?: string;
  datasetSha256?: string;
}): Promise<SavedLoraAdapter> {
  if (!isTauriRuntime()) {
    throw new Error('Salvataggio adattatore disponibile solo su app Desktop.');
  }
  return invoke<SavedLoraAdapter>('save_remote_lora_adapter', params);
}

export async function listSavedAdapters(): Promise<SavedLoraAdapter[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<SavedLoraAdapter[]>('list_saved_adapters');
}

export async function mergeLoraAdapterToOllama(params: {
  adapterName: string;
  baseModelHf: string;
  ollamaModelName: string;
  hfToken?: string;
}): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Merge e importazione Ollama disponibile solo su app Desktop.');
  }
  return invoke<string>('merge_lora_adapter_to_ollama', params);
}

export async function subscribeTrainerEvents(handlers: {
  onProgress?: (ev: TrainingProgressEvent) => void;
  onLog?: (ev: { jobId?: string; level?: string; message?: string }) => void;
  onWorkerProgress?: (ev: TrainingProgressEvent) => void;
  onWorkerLog?: (ev: { jobId?: string; level?: string; message?: string }) => void;
}): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const listeners: Array<Promise<UnlistenFn>> = [];
  if (handlers.onProgress) {
    const fn = handlers.onProgress;
    listeners.push(listen<TrainingProgressEvent>('trainer-progress', (e) => fn(e.payload)));
  }
  if (handlers.onLog) {
    const fn = handlers.onLog;
    listeners.push(listen<{ jobId?: string; level?: string; message?: string }>('trainer-log', (e) => fn(e.payload)));
  }
  if (handlers.onWorkerProgress) {
    const fn = handlers.onWorkerProgress;
    listeners.push(listen<TrainingProgressEvent>('worker-training-progress', (e) => fn(e.payload)));
  }
  if (handlers.onWorkerLog) {
    const fn = handlers.onWorkerLog;
    listeners.push(listen<{ jobId?: string; level?: string; message?: string }>('worker-training-log', (e) => fn(e.payload)));
  }
  const unsubs = await Promise.all(listeners);
  return () => {
    for (const u of unsubs) u();
  };
}

export interface LanPeerInfo {
  nodeId: string;
  alias: string;
  ip: string;
  tier: string;
  ramGb: number;
  gpuVramGb: number;
  estimatedTflops: number;
  isSharing: boolean;
  workerReady: boolean;
  engineBackend: string;
  models: string[];
  coordinatorUrl: string | null;
  lastSeenMs: number;
}

export interface AnnounceLanInput {
  nodeId: string;
  alias: string;
  tier: string;
  ramGb: number;
  gpuVramGb: number;
  estimatedTflops: number;
  isSharing: boolean;
  workerReady: boolean;
  engineBackend: string;
  models: string[];
  coordinatorPort: number | null;
}

export interface LlamaServerLaunchResult {
  running: boolean;
  endpoint: string;
  modelId: string;
  modelPath: string;
  binaryPath: string;
}

export async function announceLanBeacon(input: AnnounceLanInput): Promise<LanPeerInfo[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<LanPeerInfo[]>('announce_lan_beacon', { input });
}

export async function getLanPeers(): Promise<LanPeerInfo[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<LanPeerInfo[]>('get_lan_peers');
}

export async function pickGgufModel(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<string | null>('pick_gguf_model');
}

export async function launchGgufModel(
  modelPathOrUri: string,
  port?: number,
  ctxSize?: number
): Promise<LlamaServerLaunchResult> {
  if (!isTauriRuntime()) {
    throw new Error('La gestione diretta di llama-server richiede l app desktop Tauri.');
  }
  return invoke<LlamaServerLaunchResult>('launch_gguf_model', {
    modelPathOrUri,
    port: port ?? null,
    ctxSize: ctxSize ?? null,
  });
}

export async function stopLlamaServer(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('stop_llama_server');
}

export interface VoiceDictationStatus {
  ready: boolean;
  running: boolean;
  installed: boolean;
  wsUrl: string;
  modelId: string;
  supportedPlatform: boolean;
}

export async function getVoiceDictationStatus(): Promise<VoiceDictationStatus> {
  if (!isTauriRuntime()) {
    return {
      ready: false,
      running: false,
      installed: false,
      wsUrl: 'ws://127.0.0.1:11436',
      modelId: 'parakeet-tdt-0.6b-v3-int8',
      supportedPlatform: false,
    };
  }
  return invoke<VoiceDictationStatus>('get_voice_dictation_status');
}

export async function ensureVoiceDictationReady(
  onProgress?: (progress: EngineInstallProgress) => void
): Promise<VoiceDictationStatus> {
  if (!isTauriRuntime()) {
    throw new Error('La dettatura offline richiede l app desktop Tauri.');
  }
  let unlisten: UnlistenFn | null = null;
  if (onProgress) {
    unlisten = await listen<EngineInstallProgress>('voice-install-progress', (event) => {
      onProgress(event.payload);
    });
  }
  try {
    return await invoke<VoiceDictationStatus>('ensure_voice_dictation_ready');
  } finally {
    if (unlisten) unlisten();
  }
}

export async function stopVoiceDictationServer(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('stop_voice_dictation_server');
}

export async function cancelVoiceDictationInstall(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('cancel_voice_dictation_install');
}

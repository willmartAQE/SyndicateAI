import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import {
  HardwareSpecs,
  HeartbeatPayload,
  Language,
  LeaderboardEntry,
  NetworkStats,
  OllamaModel,
  OllamaStatus,
  OllamaStreamPayload,
  SharingStatus,
} from '../types';
import { calculateLocalTier } from '../utils/codeExtractor';

// Verifica se l'app e' eseguita dentro il runtime nativo Tauri v2 o nel browser
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

// Timer di fallback usato solo quando l'app e' aperta in puro browser senza Tauri
let browserHeartbeatTimer: number | null = null;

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

/**
 * Avvia la generazione di codice in streaming tramite Ollama.
 * In Tauri delega al comando Rust che emette `ollama-chunk`; in browser usa fetch streaming.
 */
export async function generateCode(
  prompt: string,
  model: string,
  ollamaUrl: string,
  language: Language = 'it',
  onBrowserChunk?: (payload: OllamaStreamPayload) => void
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('generate_code', { prompt, model, ollamaUrl, language });
  }

  const endpoint = ollamaUrl.replace(/\/+$/, '') || 'http://localhost:11434';
  const targetModel = model.trim() || 'codellama:7b';
  const replyLanguage = language === 'en' ? 'English' : 'Italian';

  const res = await fetch(`${endpoint}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: targetModel,
      prompt,
      system:
        `You are Synd AI, an expert AI coding assistant. Provide clean, well-structured code inside fenced markdown blocks with the appropriate language tag, followed by concise explanations in ${replyLanguage}.`,
      stream: true,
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
        onBrowserChunk?.({
          token: parsed.response,
          done: Boolean(parsed.done),
          model: targetModel,
        });
      }
    }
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
  specs: HardwareSpecs | null;
  onBrowserHeartbeat?: (payload: HeartbeatPayload) => void;
  onBrowserError?: (message: string) => void;
}): Promise<SharingStatus> {
  if (isTauriRuntime()) {
    return invoke<SharingStatus>('start_sharing_mode', {
      serverUrl: params.serverUrl,
      nodeName: params.nodeName,
      existingNodeId: params.existingNodeId,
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
    }),
  });

  if (!regRes.ok) {
    throw new Error(`Registrazione nodo fallita (HTTP ${regRes.status}).`);
  }

  const reg = (await regRes.json()) as {
    nodeId: string;
    tier: 'S' | 'A' | 'B' | 'C';
    credits: number;
  };

  const sendTick = async () => {
    try {
      const hbRes = await fetch(`${baseUrl}/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
  };
}

/**
 * Ferma la Sharing Mode e invia un ultimo heartbeat con sharing: false.
 */
export async function stopSharingMode(
  serverUrl: string,
  nodeId: string | null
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
      const res = await fetch(`${baseUrl}/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
  };
}

/**
 * Registra il nodo al primo avvio (senza attivare necessariamente la Sharing Mode) per ottenere Node ID e Tier.
 */
export async function registerNodeOnServer(
  serverUrl: string,
  specs: HardwareSpecs,
  nodeName: string,
  existingNodeId: string | null
): Promise<{ nodeId: string; name: string; tier: 'S' | 'A' | 'B' | 'C'; credits: number }> {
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
}): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }

  const unlisteners = await Promise.all([
    listen<OllamaStreamPayload>('ollama-chunk', (e) => handlers.onOllamaChunk(e.payload)),
    listen<string>('ollama-error', (e) => handlers.onOllamaError(e.payload)),
    listen<HeartbeatPayload>('synd-heartbeat', (e) => handlers.onHeartbeat(e.payload)),
    listen<string>('synd-error', (e) => handlers.onSyndError(e.payload)),
  ]);

  return () => {
    for (const unlisten of unlisteners) {
      unlisten();
    }
  };
}


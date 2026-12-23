import { LeaderboardEntry } from '../types';

/**
 * Backend di inferenza del nodo.
 * `llama.cpp-rpc` è riservato al Pillar C (sharding distribuito), fuori scope in Fase 0.
 */
export type NodeBackend = 'ollama' | 'vllm' | 'llama.cpp-rpc';

/**
 * Inviluppo di capacità di un nodo: sorgente unica della verità su
 * "quanto grande può essere il modello che questo nodo può eseguire".
 *
 * - `maxParamsFast`: massimo parametri (miliardi) che entra interamente in
 *   VRAM, quindi a velocità piena.
 * - `maxParamsUsable`: massimo parametri eseguibile con offload su RAM/CPU
 *   (più lento ma capace). In Fase 0 coincide con `maxParamsFast`; il
 *   Pillar B (gerarchia di memoria) lo espanderà.
 * - `measuredTokPerSec`: velocità reale misurata (0 se non disponibile).
 * - `backend`: runtime di inferenza del nodo.
 */
export interface CapabilityEnvelope {
  maxParamsFast: number;
  maxParamsUsable: number;
  measuredTokPerSec: number;
  backend: NodeBackend;
}

/**
 * Tetto di parametri (miliardi) che entra interamente in VRAM.
 * Logica invariata rispetto a `resolveMaxSafeParams` precedente.
 */
export function maxSafeParamsFast(gpuVramGb: number, ramGb: number): number {
  let maxSafeParams =
    gpuVramGb >= 64
      ? 74
      : gpuVramGb >= 40
        ? 36
        : gpuVramGb >= 20
          ? 34
          : gpuVramGb >= 12
            ? 16
            : gpuVramGb >= 6.5
              ? 8.5
              : gpuVramGb >= 3.5
                ? 4.5
                : 4.2;

  if (ramGb >= 32 && (gpuVramGb >= 6 || gpuVramGb === 0)) {
    maxSafeParams = Math.max(maxSafeParams, 16);
  } else if (ramGb >= 16 && (gpuVramGb >= 4 || gpuVramGb === 0)) {
    maxSafeParams = Math.max(maxSafeParams, 8.5);
  }
  return maxSafeParams;
}

/** Modalità di latenza del task (HATR §3.2): `interactive` esige tutta VRAM; `agentic` ammette offload su RAM. */
export type ExecutionLatencyMode = 'interactive' | 'agentic';

/** Riserva minima di RAM (GB) lasciata al sistema operativo prima di conteggiare l'offload CPU/RAM. */
export const RAM_OS_RESERVE_GB = 6;

/** Frazione della RAM oltre la riserva OS utilizzabile per spillare layer del modello (Pillar B). */
export const RAM_OFFLOAD_FACTOR = 0.55;

/** Rapporto massimo `usable / fast` per evitare spill patologici (>55% dei layer su CPU). */
export const MAX_OFFLOAD_PARAM_MULTIPLIER = 2.2;

/** Soglia minima di velocità stimata post-offload (tok/s) accettabile per un task agentico (§7.3). */
export const MIN_AGENTIC_OFFLOAD_TOK_PER_SEC = 2.5;

/**
 * Tetto di parametri eseguibile con offload parziale su RAM/CPU (HATR Pillar B, §3.2).
 *
 * `maxParamsUsable = f(VRAM + max(0, RAM - 6) * 0.55)`, cappato a `2.2 * maxParamsFast`
 * (e a 16B su nodi CPU-only) per evitare modelli con >55% dei layer su CPU a <1 tok/s.
 * Su un Tier B (6GB VRAM + 16GB RAM) sale da 8.5B (`fast`) a 16B (`usable`), sbloccando i 14B Q4.
 */
export function maxSafeParamsUsable(gpuVramGb: number, ramGb: number): number {
  const fast = maxSafeParamsFast(gpuVramGb, ramGb);
  if (ramGb <= RAM_OS_RESERVE_GB) return fast;

  const offloadRamGb = Math.max(0, ramGb - RAM_OS_RESERVE_GB) * RAM_OFFLOAD_FACTOR;
  const effectiveMemGb = Math.max(0, gpuVramGb) + offloadRamGb;

  let usable =
    effectiveMemGb >= 48
      ? 74
      : effectiveMemGb >= 22
        ? 34
        : effectiveMemGb >= 15
          ? 22
          : effectiveMemGb >= 10.5
            ? 16
            : effectiveMemGb >= 6.5
              ? 8.5
              : effectiveMemGb >= 5.0
                ? 7.5
                : 4.5;

  if (gpuVramGb <= 0) {
    usable = Math.min(usable, ramGb >= 32 ? 16 : 8.5);
  }
  const antiSpillCap = Number((fast * MAX_OFFLOAD_PARAM_MULTIPLIER).toFixed(1));
  usable = Math.min(usable, antiSpillCap);
  return Math.max(fast, usable);
}

/**
 * Frazione stimata `[0, 1]` dei layer del modello che spillano fuori dalla VRAM veloce in RAM/CPU.
 */
export function estimateSpilledLayerFraction(
  modelParamB: number,
  envelope: Pick<CapabilityEnvelope, 'maxParamsFast'>
): number {
  if (!Number.isFinite(modelParamB) || modelParamB <= 0) return 0;
  if (modelParamB <= envelope.maxParamsFast) return 0;
  const raw = (modelParamB - envelope.maxParamsFast) / modelParamB;
  return Math.max(0, Math.min(1, Number(raw.toFixed(4))));
}

/**
 * Fattore moltiplicativo `(0, 1]` sui tok/s dovuto ai layer spillati su RAM di sistema
 * (legge di Amdahl con banda DDR ~5x più lenta della VRAM dedicata: `1 / (1 + 4 * spill)`).
 */
export function estimateOffloadSpeedFactor(spilledFraction: number): number {
  const s = Math.max(0, Math.min(1, Number(spilledFraction) || 0));
  if (s === 0) return 1;
  return Number((1 / (1 + 4 * s)).toFixed(4));
}

/** Costruisce l'inviluppo di capacità di un nodo a partire dalle sue risorse. */
export function buildCapabilityEnvelope(input: {
  gpuVramGb?: number;
  ramGb?: number;
  backend?: NodeBackend;
  measuredTokPerSec?: number;
}): CapabilityEnvelope {
  const gpuVramGb = input.gpuVramGb ?? 0;
  const ramGb = input.ramGb ?? 0;
  return {
    maxParamsFast: maxSafeParamsFast(gpuVramGb, ramGb),
    maxParamsUsable: maxSafeParamsUsable(gpuVramGb, ramGb),
    measuredTokPerSec: input.measuredTokPerSec ?? 0,
    backend: input.backend ?? 'ollama',
  };
}

/** Estrae i miliardi di parametri espliciti dal nome (es. `7b` -> 7, `360m` -> 0.36); `null` se assenti. */
export function extractExplicitParamBillions(modelName: string): number | null {
  const lower = modelName.trim().toLowerCase();
  const matchB = lower.match(/(?:^|[:\-_/])(\d+(?:\.\d+)?)b(?:$|[^a-z0-9])/);
  if (matchB) return Number(matchB[1]) || null;
  const matchM = lower.match(/(?:^|[:\-_/])(\d+(?:\.\d+)?)m(?:$|[^a-z0-9])/);
  if (matchM && Number(matchM[1]) > 0) return Number((Number(matchM[1]) / 1000).toFixed(4));
  return null;
}

/** Estrae i miliardi di parametri dal nome modello (default 7 se non deducibili). */
export function extractModelParamBillions(modelName: string): number {
  const lower = modelName.trim().toLowerCase();
  const explicit = extractExplicitParamBillions(lower);
  if (explicit !== null) return explicit;
  if (/(?:^|[:\-_/])nano(?:$|[^a-z0-9])/.test(lower)) return 1.5;
  if (/(?:^|[:\-_/])mini(?:$|[^a-z0-9])/.test(lower)) return 3.8;
  if (lower.includes('coder-v2') && lower.includes('lite')) return 16;
  if (lower.includes('codestral')) return 22;
  return 7;
}

/** True se il modello entra comodamente in VRAM ridotta (~2-3.5 GB: <=4B, M-scale, mini/nano oppure Q3_K_M / Q2_K). */
export function isCompactVramModel(modelName: string): boolean {
  const lower = modelName.trim().toLowerCase();
  if (!lower) return false;
  if (/(q2_k|q3_k_s|q3_k_m)/.test(lower)) return true;
  if (/(:1b|1\.5b|:2b|:3b|:4b)/.test(lower)) return true;
  if (/(?:^|[:\-_/])(?:\d+(?:\.\d+)?m|mini|nano)(?:$|[^a-z0-9])/.test(lower)) return true;
  return false;
}

/** Velocità effettiva del nodo (tok/s misurati reali se presenti, altrimenti stima proporzionale ai TFLOPS). */
export function getEffectiveWorkerSpeed(worker: LeaderboardEntry): number {
  if (worker.measuredTokPerSec && worker.measuredTokPerSec > 0) {
    return worker.measuredTokPerSec;
  }
  return Math.max(0.5, (worker.estimatedTflops || 0) * 6);
}

import {
  LeaderboardEntry,
  NetworkModelInfo,
  NodeTier,
  OllamaModel,
} from '../types';
import {
  MIN_AGENTIC_OFFLOAD_TOK_PER_SEC,
  buildCapabilityEnvelope,
  estimateOffloadSpeedFactor,
  estimateSpilledLayerFraction,
  extractExplicitParamBillions,
  extractModelParamBillions,
  getEffectiveWorkerSpeed,
  isCompactVramModel,
  type CapabilityEnvelope,
  type ExecutionLatencyMode,
} from './nodeCapability';
import {
  defaultModelsForRole,
  isLowVramTaskCategory,
  workerSupportsTaskCategory,
} from './nodeRoles';
import type { TaskCategory } from './preRouter';

export interface ModelAvailabilityOption {
  name: string;
  installedLocally: boolean;
  remoteNodeCount: number;
  totalNodeCount: number;
  maxTier?: NodeTier;
}

export interface BuildModelAvailabilityParams {
  selectedModel: string;
  models: OllamaModel[];
  networkModels: NetworkModelInfo[];
  leaderboard: LeaderboardEntry[];
  nodeId: string | null;
  isSharing: boolean;
  ollamaRunning: boolean;
}

export interface ModelLabelFormatters {
  nodesCount: (count: number) => string;
  localBadge: string;
  remoteShort: string;
  remoteLabel: string;
}

function normalizeModelFamilyKey(modelName: string): string {
  let clean = modelName.trim().toLowerCase();
  if (!clean) return '';
  if (clean.includes('/')) {
    clean = clean.split('/').pop() || clean;
  }
  clean = clean.replace(/:latest$/i, '');
  let prev: string;
  do {
    prev = clean;
    clean = clean.replace(
      /(?:[-_](?:instruct|chat|awq|gptq|fp8|bf16|fp16|gguf|int4|int8)|[-:]q\d+_k_[msl]|[-:]q\d+_\d+)$/i,
      ''
    );
  } while (clean !== prev);
  return clean.replace(/[:_]+/g, '-');
}

/**
 * Confronta due nomi modello tra tag Ollama (`qwen2.5-coder:32b`) e HuggingFace/vLLM (`Qwen/Qwen2.5-Coder-32B-Instruct-AWQ`).
 */
export function modelNameMatches(candidate: string, target: string): boolean {
  const c = candidate.trim();
  const t = target.trim();
  if (!c || !t) return false;
  if (c === t || (!t.includes(':') && c.startsWith(`${t}:`))) {
    return true;
  }
  const cParam = extractExplicitParamBillions(c);
  const tParam = extractExplicitParamBillions(t);
  if (cParam !== null && tParam !== null && cParam !== tParam) {
    return false;
  }
  const ck = normalizeModelFamilyKey(c);
  const tk = normalizeModelFamilyKey(t);
  return Boolean(ck && tk && ck === tk);
}

/**
 * Calcola la disponibilità live per ciascun modello combinando Ollama locale,
 * `networkModels` del coordinatore e i worker pronti nella leaderboard.
 */
export function buildModelAvailabilityOptions({
  selectedModel,
  models,
  networkModels,
  leaderboard,
  nodeId,
  isSharing,
  ollamaRunning,
}: BuildModelAvailabilityParams): ModelAvailabilityOption[] {
  const uniqueNames = Array.from(
    new Set([
      selectedModel,
      ...models.map((m) => m.name),
      ...networkModels.map((nm) => nm.name),
    ])
  )
    .map((n) => n.trim())
    .filter(Boolean);

  if (uniqueNames.length === 0) {
    uniqueNames.push('codellama:7b');
  }

  const selfEntry = nodeId
    ? leaderboard.find((entry) => entry.nodeId === nodeId)
    : undefined;

  const options: ModelAvailabilityOption[] = uniqueNames.map((name) => {
    const installedLocally =
      ollamaRunning && models.some((m) => modelNameMatches(m.name, name));

    const exactMatch = networkModels.find((nm) => nm.name === name);
    let serverCount = exactMatch ? exactMatch.workerCount : 0;
    let maxTier = exactMatch?.maxTier;

    if (!exactMatch && !name.includes(':')) {
      for (const nm of networkModels) {
        if (modelNameMatches(nm.name, name) && nm.workerCount > serverCount) {
          serverCount = nm.workerCount;
          maxTier = nm.maxTier;
        }
      }
    }

    const selfCountedInServer = Boolean(
      installedLocally &&
        ((selfEntry?.workerReady &&
          (selfEntry.models || []).some((m) => modelNameMatches(m, name))) ||
          (!selfEntry && nodeId && isSharing))
    );

    const remoteFromServer = selfCountedInServer
      ? Math.max(0, serverCount - 1)
      : serverCount;

    const remoteFromLeaderboard = leaderboard.filter(
      (entry) =>
        entry.nodeId !== nodeId &&
        entry.isOnline &&
        entry.workerReady &&
        (entry.models || []).some((m) => modelNameMatches(m, name))
    ).length;

    const remoteNodeCount = Math.max(remoteFromServer, remoteFromLeaderboard);
    const totalNodeCount = remoteNodeCount + (installedLocally ? 1 : 0);

    return {
      name,
      installedLocally,
      remoteNodeCount,
      totalNodeCount,
      maxTier,
    };
  });

  return options.sort(
    (a, b) =>
      b.totalNodeCount - a.totalNodeCount ||
      Number(b.installedLocally) - Number(a.installedLocally) ||
      a.name.localeCompare(b.name)
  );
}

/**
 * Formatta l'etichetta visibile nelle dropdown dei modelli mostrando sempre il conteggio nodi.
 */
export function formatModelOptionLabel(
  option: ModelAvailabilityOption,
  labels: ModelLabelFormatters
): string {
  if (option.totalNodeCount === 0) {
    return `${option.name} (${labels.nodesCount(0)})`;
  }
  if (option.installedLocally && option.remoteNodeCount > 0) {
    return `${option.name} (${labels.nodesCount(option.totalNodeCount)}: ${labels.localBadge} + ${option.remoteNodeCount} ${labels.remoteShort})`;
  }
  if (option.installedLocally) {
    return `${option.name} (${labels.nodesCount(1)}: ${labels.localBadge})`;
  }
  return `${option.name} (${labels.nodesCount(option.remoteNodeCount)}: ${labels.remoteLabel})`;
}

const COMPACT_SWARM_PRIORITY = [
  'qwen2.5-coder:3b',
  'qwen3.5:4b',
  'qwen2.5-coder:1.5b',
  'deepseek-coder:1.3b',
  'llama3.2:3b',
];

/**
 * Ritorna true se il modello è solo completion/FIM (es. starcoder2:3b) e non instruct/chat.
 */
export function isFimCompletionOnlyModel(modelName: string): boolean {
  const lower = modelName.trim().toLowerCase();
  return /\b(?:starcoder2?|santacoder|codegeex)\b/.test(lower) && !/(?:instruct|chat)/.test(lower);
}

function scoreCodingFamily(modelName: string): number {
  const lower = modelName.trim().toLowerCase();
  let score = 50;
  if (lower.includes('qwen2.5-coder') || lower.includes('qwen3-coder')) score = 100;
  else if (lower.includes('deepseek-coder') || lower.includes('codestral')) score = 92;
  else if (lower.includes('qwen3.5') || lower.includes('qwen3')) score = 88;
  else if (lower.includes('codellama')) score = 82;
  else if (lower.includes('qwen')) score = 76;
  else if (
    lower.includes('gemma') ||
    lower.includes('llama') ||
    lower.includes('mistral') ||
    lower.includes('phi')
  ) {
    score = 68;
  } else if (lower.includes('yi')) {
    score = 46;
  } else if (lower.includes('starcoder')) {
    score = 35; // Base FIM completion fallback solo se non esistono modelli instruct
  }
  if (/(q3_k_m|q4_k_m)/.test(lower)) score += 2;
  return score;
}

/** Riconosce i modelli ultra-leggeri (~entro 3B) adatti ai ruoli a bassa VRAM (§3.5). */
const ULTRA_LIGHT_MODEL_RE =
  /(?:^|[:\-_/])(?:1b|1\.5b|2b|3b|135m|360m|mini|nano)(?:$|[^a-z0-9])/i;

/**
 * Scoring per i ruoli a bassa VRAM (HATR §3.5): premia i modelli che un Tier C esegue **bene**
 * (tiny instruct/coder) invece di spingere verso modelli pesanti che il nodo non regge.
 */
function scoreLowVramRoleModel(
  modelName: string,
  category: 'lint' | 'test_gen' | 'embedding'
): number {
  const lower = modelName.trim().toLowerCase();
  const explicitB = extractModelParamBillions(lower);
  const isRoleDefault = defaultModelsForRole(category).some((d) =>
    modelNameMatches(lower, d)
  );
  const isUltraLight = isRoleDefault || ULTRA_LIGHT_MODEL_RE.test(lower) || explicitB <= 3.5;
  if (!isUltraLight) return 20;
  const coderFamily = /qwen2\.5-coder|qwen3-coder|deepseek-coder|codestral/.test(lower);
  const instructFamily = /qwen2\.5|qwen3|phi3|smollm|gemma|llama|mistral/.test(lower);
  const base =
    category === 'test_gen'
      ? coderFamily
        ? 95
        : 82
      : category === 'lint'
        ? instructFamily
          ? 92
          : 74
        : instructFamily || coderFamily
          ? 88
          : 70;
  return isRoleDefault ? base + 8 : base;
}

export function scoreModelForTask(modelName: string, taskCategory: TaskCategory): number {
  if (taskCategory === 'coding') {
    return scoreCodingFamily(modelName);
  }
  if (taskCategory === 'lint' || taskCategory === 'test_gen' || taskCategory === 'embedding') {
    return scoreLowVramRoleModel(modelName, taskCategory);
  }
  const lower = modelName.trim().toLowerCase();
  if (isFimCompletionOnlyModel(lower)) {
    return 15;
  }

  let score = 55;
  if (taskCategory === 'book_document' || taskCategory === 'conversation') {
    if (lower.includes('mistral-nemo') || lower.includes('gemma3') || lower.includes('gemma2')) {
      score = 98;
    } else if (
      (lower.includes('qwen2.5') || lower.includes('qwen3')) &&
      !lower.includes('coder')
    ) {
      score = 94;
    } else if (lower.includes('llama3.3') || lower.includes('llama3.1') || lower.includes('llama3.2')) {
      score = 90;
    } else if (lower.includes('qwen2.5-coder') || lower.includes('qwen3-coder')) {
      score = 74;
    } else if (lower.includes('mistral') || lower.includes('llama')) {
      score = 80;
    } else if (lower.includes('yi')) {
      score = 45;
    }
  } else if (taskCategory === 'analysis') {
    if (lower.includes('deepseek-r1') || lower.includes('qwen3.5') || lower.includes('qwen3')) {
      score = 96;
    } else if (lower.includes('qwen2.5-coder') || lower.includes('mistral-nemo')) {
      score = 90;
    } else if (lower.includes('qwen2.5') || lower.includes('llama3') || lower.includes('gemma')) {
      score = 84;
    } else if (lower.includes('yi')) {
      score = 48;
    }
  } else {
    score = isCompactVramModel(lower) ? 85 : 70;
  }

  const paramsB = extractModelParamBillions(lower);
  if (taskCategory === 'book_document' || taskCategory === 'analysis') {
    if (paramsB >= 7 && paramsB <= 34) score += 6;
    else if (paramsB < 3) score -= 12;
  }
  return score;
}

function fitsExecutionEnvelope(params: {
  paramB: number;
  envelope: CapabilityEnvelope;
  executionMode: ExecutionLatencyMode;
  lowVramRole: boolean;
  measuredTokPerSec?: number;
}): boolean {
  const { paramB, envelope, executionMode, lowVramRole, measuredTokPerSec } = params;
  if (paramB <= envelope.maxParamsFast) return true;
  if (executionMode !== 'agentic' || lowVramRole) return false;
  if (paramB > envelope.maxParamsUsable) return false;
  if (measuredTokPerSec !== undefined && measuredTokPerSec > 0) {
    const spill = estimateSpilledLayerFraction(paramB, envelope);
    const estOffloadSpeed = measuredTokPerSec * estimateOffloadSpeedFactor(spill);
    if (estOffloadSpeed < MIN_AGENTIC_OFFLOAD_TOK_PER_SEC) {
      return false;
    }
  }
  return true;
}

/**
 * Separa i modelli installati sul nodo in `fastModels` (tutta VRAM) e `offloadModels`
 * (eseguibili con offload parziale VRAM+RAM su task agentici, HATR Pillar B §3.2).
 */
export function partitionFastAndOffloadModels(params: {
  installedModels: string[];
  gpuVramGb?: number;
  ramGb?: number;
}): { fastModels: string[]; offloadModels: string[] } {
  const { installedModels, gpuVramGb = 0, ramGb = 0 } = params;
  const envelope = buildCapabilityEnvelope({ gpuVramGb, ramGb });
  const unique = Array.from(
    new Set(installedModels.map((m) => m.trim()).filter(Boolean))
  ).filter((m) => !isFimCompletionOnlyModel(m));
  const fastModels: string[] = [];
  const offloadModels: string[] = [];
  for (const model of unique) {
    const paramB = extractModelParamBillions(model);
    if (paramB <= envelope.maxParamsFast) {
      fastModels.push(model);
    } else if (paramB <= envelope.maxParamsUsable) {
      offloadModels.push(model);
    }
  }
  return { fastModels, offloadModels };
}

/**
 * Seleziona il modello migliore tra quelli disponibili per uno specifico task senza forzare cambi silenziosi
 * quando l'utente ha già scelto un modello compatibile, ma consigliandolo se il divario qualitativo è netto.
 */
export function recommendBestAvailableModelForTask(params: {
  taskCategory: TaskCategory;
  installedModels: string[];
  remoteModels?: string[];
  selectedModel: string;
  gpuVramGb?: number;
  ramGb?: number;
  allowRemote?: boolean;
  executionMode?: ExecutionLatencyMode;
  measuredTokPerSec?: number;
}): {
  recommendedModel: string | null;
  source: 'local' | 'network' | null;
  scoreGain: number;
} {
  const {
    taskCategory,
    installedModels,
    remoteModels = [],
    selectedModel,
    gpuVramGb = 0,
    ramGb = 0,
    allowRemote = false,
    executionMode = 'interactive',
    measuredTokPerSec,
  } = params;

  const localPool = Array.from(
    new Set(installedModels.map((m) => m.trim()).filter(Boolean))
  ).filter((m) => !isFimCompletionOnlyModel(m));
  const remotePool = allowRemote
    ? Array.from(new Set(remoteModels.map((m) => m.trim()).filter(Boolean))).filter(
        (m) => !isFimCompletionOnlyModel(m)
      )
    : [];

  const envelope = buildCapabilityEnvelope({ gpuVramGb, ramGb, measuredTokPerSec });
  const lowVramRole = isLowVramTaskCategory(taskCategory);
  const localSafe = localPool.filter((m) =>
    fitsExecutionEnvelope({
      paramB: extractModelParamBillions(m),
      envelope,
      executionMode,
      lowVramRole,
      measuredTokPerSec,
    })
  );
  const effectiveLocal = localSafe.length > 0 ? localSafe : localPool;

  const candidates: Array<{ model: string; source: 'local' | 'network'; score: number; paramsB: number }> = [
    ...effectiveLocal.map((m) => ({
      model: m,
      source: 'local' as const,
      score: scoreModelForTask(m, taskCategory),
      paramsB: extractModelParamBillions(m),
    })),
    ...remotePool
      .filter((m) => !effectiveLocal.some((lm) => modelNameMatches(lm, m)))
      .map((m) => ({
        model: m,
        source: 'network' as const,
        score: scoreModelForTask(m, taskCategory),
        paramsB: extractModelParamBillions(m),
      })),
  ];

  if (candidates.length === 0) {
    return { recommendedModel: null, source: null, scoreGain: 0 };
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      (a.source === b.source ? b.paramsB - a.paramsB : a.source === 'local' ? -1 : 1)
  );
  const best = candidates[0];
  if (!best || modelNameMatches(best.model, selectedModel)) {
    return { recommendedModel: null, source: null, scoreGain: 0 };
  }

  const currentScore = scoreModelForTask(selectedModel, taskCategory);
  const scoreGain = best.score - currentScore;
  const selectedIsMissingEverywhere =
    !localPool.some((m) => modelNameMatches(m, selectedModel)) &&
    !remotePool.some((m) => modelNameMatches(m, selectedModel));

  if (selectedIsMissingEverywhere || scoreGain >= 15) {
    return {
      recommendedModel: best.model,
      source: best.source,
      scoreGain,
    };
  }

  return { recommendedModel: null, source: null, scoreGain: 0 };
}

/**
 * Seleziona il modello coding migliore che entra nelle risorse VRAM/RAM locali senza offload pesante.
 */
export function resolveBestFitModelForHardware(params: {
  installedModels: string[];
  gpuVramGb: number;
  ramGb?: number;
  preferredModel?: string;
  taskCategory?: TaskCategory;
  executionMode?: ExecutionLatencyMode;
  measuredTokPerSec?: number;
}): string | null {
  const {
    installedModels,
    gpuVramGb,
    ramGb = 0,
    preferredModel,
    taskCategory = 'coding',
    executionMode = 'interactive',
    measuredTokPerSec,
  } = params;
  const unique = Array.from(new Set(installedModels.map((m) => m.trim()).filter(Boolean)));
  if (unique.length === 0) return null;

  const envelope = buildCapabilityEnvelope({ gpuVramGb, ramGb, measuredTokPerSec });
  const lowVramRole = isLowVramTaskCategory(taskCategory);

  const usable =
    preferredModel && isFimCompletionOnlyModel(preferredModel)
      ? unique
      : unique.filter((m) => !isFimCompletionOnlyModel(m));
  const candidatePool = usable.length > 0 ? usable : unique;

  if (preferredModel) {
    const exact = candidatePool.find((m) => modelNameMatches(m, preferredModel));
    if (
      exact &&
      fitsExecutionEnvelope({
        paramB: extractModelParamBillions(exact),
        envelope,
        executionMode,
        lowVramRole,
        measuredTokPerSec,
      }) &&
      (!lowVramRole || extractModelParamBillions(exact) <= 3.8)
    ) {
      return exact;
    }
  }

  const fitsSafe = candidatePool.filter((m) =>
    fitsExecutionEnvelope({
      paramB: extractModelParamBillions(m),
      envelope,
      executionMode,
      lowVramRole,
      measuredTokPerSec,
    })
  );
  const pool = fitsSafe.length > 0 ? fitsSafe : candidatePool;

  return (
    [...pool].sort((a, b) => {
      const famDiff =
        scoreModelForTask(b, taskCategory) - scoreModelForTask(a, taskCategory);
      if (famDiff !== 0) return famDiff;
      const pa = extractModelParamBillions(a);
      const pb = extractModelParamBillions(b);
      if (lowVramRole) return pa - pb;
      return fitsSafe.length > 0 ? pb - pa : pa - pb;
    })[0] || null
  );
}

/**
 * Ordina i worker per capacità (velocità effettiva reale, poi tier) SENZA espellerli.
 *
 * Pillar A (HATR, Fase 1): la versione precedente *rimuoveva* ogni Tier C appena esisteva un
 * Tier B+ e scartava i nodi più lenti di `topSpeed/8`, uccidendo la partecipazione dei tier
 * deboli. Ora i Tier C restano eleggibili e in coda: vengono scelti solo quando sono la scelta
 * migliore disponibile o quando servono a parallelizzare un task decomponibile sulla rete.
 */
export function filterFastSwarmWorkers(
  workers: LeaderboardEntry[],
  taskCategory?: TaskCategory
): LeaderboardEntry[] {
  if (workers.length === 0) return [];
  const tierScore = (tier: NodeTier | undefined): number =>
    tier === 'S' ? 4 : tier === 'A' ? 3 : tier === 'B' ? 2 : 1;

  if (isLowVramTaskCategory(taskCategory)) {
    const isNotProvenStalled = (w: LeaderboardEntry): boolean =>
      w.measuredTokPerSec && w.measuredTokPerSec > 0
        ? w.measuredTokPerSec >= 1.5
        : getEffectiveWorkerSpeed(w) >= 0.5;
    const roleBucket = (w: LeaderboardEntry): number => {
      const supports = workerSupportsTaskCategory(w, taskCategory);
      if (!supports) return 0;
      const isTierBC = w.tier === 'B' || w.tier === 'C' || !w.tier;
      if (isTierBC && isNotProvenStalled(w)) return 2;
      return 1;
    };
    return [...workers].sort(
      (a, b) =>
        roleBucket(b) - roleBucket(a) ||
        getEffectiveWorkerSpeed(b) - getEffectiveWorkerSpeed(a) ||
        tierScore(b.tier) - tierScore(a.tier)
    );
  }

  return [...workers].sort(
    (a, b) =>
      getEffectiveWorkerSpeed(b) - getEffectiveWorkerSpeed(a) ||
      tierScore(b.tier) - tierScore(a.tier)
  );
}

/**
 * Seleziona il modello più veloce per lo Swarm P2P evitando CPU offload sui worker con VRAM limitata (~3 GB):
 * valuta prima il pool veloce di GPU (`filterFastSwarmWorkers`) per non farsi penalizzare dai nodi Tier C lenti.
 */
export function selectSwarmDispatchModel(params: {
  selectedModel: string;
  leaderboard: LeaderboardEntry[];
  requesterNodeId: string | null;
}): { model: string; switchedToCompact: boolean } {
  const { selectedModel, leaderboard, requesterNodeId } = params;
  const allReadyWorkers = leaderboard.filter(
    (entry) =>
      entry.nodeId !== requesterNodeId &&
      entry.isOnline &&
      entry.isSharing &&
      entry.workerReady &&
      (entry.models || []).length > 0
  );

  const readyWorkers = filterFastSwarmWorkers(allReadyWorkers);

  if (readyWorkers.length === 0) {
    return { model: selectedModel, switchedToCompact: false };
  }

  const matchingSelected = readyWorkers.filter((w) =>
    (w.models || []).some((m) => modelNameMatches(m, selectedModel))
  );
  const selectedIsCompact = isCompactVramModel(selectedModel);
  const allMatchingHaveHighVram =
    matchingSelected.length > 0 &&
    matchingSelected.every(
      (w) => (w.gpuVramGb || 0) >= Math.max(6.5, extractModelParamBillions(selectedModel) * 0.65)
    );
  const fastClusterIsHighVram =
    readyWorkers.length > 0 && readyWorkers.every((w) => (w.gpuVramGb || 0) >= 16);

  if (
    matchingSelected.length > 0 &&
    (selectedIsCompact || allMatchingHaveHighVram || fastClusterIsHighVram)
  ) {
    return { model: selectedModel, switchedToCompact: false };
  }

  const candidateStats = new Map<
    string,
    { count: number; totalTflops: number; priority: number }
  >();

  for (const w of readyWorkers) {
    for (const m of w.models || []) {
      if (!isCompactVramModel(m)) continue;
      const lower = m.toLowerCase();
      let priority = 50;
      const knownIdx = COMPACT_SWARM_PRIORITY.findIndex((p) => lower === p);
      if (knownIdx !== -1) {
        priority = 100 - knownIdx * 5;
      } else if (lower.includes('q3_k_m')) {
        priority = 92;
      }
      const prev = candidateStats.get(m) || { count: 0, totalTflops: 0, priority };
      prev.count += 1;
      prev.totalTflops += w.estimatedTflops || 0;
      prev.priority = Math.max(prev.priority, priority);
      candidateStats.set(m, prev);
    }
  }

  if (candidateStats.size === 0) {
    return { model: selectedModel, switchedToCompact: false };
  }

  const bestCompact = Array.from(candidateStats.entries()).sort(
    (a, b) =>
      b[1].count - a[1].count ||
      b[1].priority - a[1].priority ||
      b[1].totalTflops - a[1].totalTflops
  )[0]?.[0];

  if (!bestCompact) {
    return { model: selectedModel, switchedToCompact: false };
  }

  const bestStats = candidateStats.get(bestCompact)!;
  if (
    matchingSelected.length === 0 ||
    bestStats.count > matchingSelected.length ||
    (!selectedIsCompact && !allMatchingHaveHighVram)
  ) {
    return {
      model: bestCompact,
      switchedToCompact: !modelNameMatches(bestCompact, selectedModel),
    };
  }

  return { model: selectedModel, switchedToCompact: false };
}

/**
 * Determina i worker P2P idonei per Agent Mode evitando di inviare progetti grandi
 * in modalità `Auto` verso nodi CPU-only più lenti del computer locale.
 */
export function selectAgentP2pRoute(params: {
  leaderboard: LeaderboardEntry[];
  requesterNodeId: string | null;
  selectedModel: string;
  routingMode: string;
  localAvailable: boolean;
  localTflops: number;
  localVramGb?: number;
  localRamGb?: number;
  isAppleSiliconLocal?: boolean;
  isLargeProject: boolean;
  taskCategory?: TaskCategory;
}): { routeViaP2P: boolean; eligibleWorkers: LeaderboardEntry[] } {
  const {
    leaderboard,
    requesterNodeId,
    selectedModel,
    routingMode,
    localAvailable,
    localTflops,
    localVramGb = 0,
    localRamGb = 0,
    isAppleSiliconLocal = false,
    isLargeProject,
    taskCategory,
  } = params;

  const allowFimOnly = isFimCompletionOnlyModel(selectedModel);
  const readyWorkers = leaderboard.filter(
    (w) =>
      w.nodeId !== requesterNodeId &&
      w.isOnline &&
      w.isSharing &&
      w.workerReady &&
      (w.models || []).some((m) => allowFimOnly || !isFimCompletionOnlyModel(m))
  );

  const matchingWorkers = readyWorkers.filter((w) =>
    (w.models || []).some((m) => modelNameMatches(m, selectedModel))
  );
  // Best-fit routing can dispatch to any ready worker even if it hosts a different instruct model
  const baseCandidates = readyWorkers.length > 0 ? readyWorkers : matchingWorkers;
  const candidateWorkers = filterFastSwarmWorkers(baseCandidates, taskCategory);

  if (!requesterNodeId || candidateWorkers.length === 0 || routingMode === 'local') {
    return { routeViaP2P: false, eligibleWorkers: [] };
  }

  if (routingMode === 'network' || routingMode === 'swarm') {
    if (routingMode === 'network' && localAvailable) {
      const localSelf = leaderboard.find((w) => w.nodeId === requesterNodeId);
      const localSpeed = localSelf
        ? getEffectiveWorkerSpeed(localSelf)
        : Math.max(0.5, localTflops * 6);
      const hasRoleSpecializedRemote =
        isLowVramTaskCategory(taskCategory) &&
        candidateWorkers.some((w) => {
          const notStalled =
            w.measuredTokPerSec && w.measuredTokPerSec > 0
              ? w.measuredTokPerSec >= 1.5
              : getEffectiveWorkerSpeed(w) >= 0.5;
          return workerSupportsTaskCategory(w, taskCategory) && notStalled;
        });
      const hasTierBOrFastRemote = candidateWorkers.some(
        (w) => w.tier !== 'C' || getEffectiveWorkerSpeed(w) >= Math.max(2.5, localSpeed * 0.8)
      );
      if (!hasRoleSpecializedRemote && !hasTierBOrFastRemote) {
        return { routeViaP2P: false, eligibleWorkers: [] };
      }
    }
    return { routeViaP2P: true, eligibleWorkers: candidateWorkers };
  }

  if (!localAvailable) {
    return { routeViaP2P: true, eligibleWorkers: candidateWorkers };
  }

  const localSelf = leaderboard.find((w) => w.nodeId === requesterNodeId);
  const localSpeed = localSelf
    ? getEffectiveWorkerSpeed(localSelf)
    : Math.max(0.5, localTflops * 6);
  const localModelB = extractModelParamBillions(selectedModel);
  const isCpuBoundLowSpec =
    (localVramGb > 0 ? localVramGb < 6 && !isAppleSiliconLocal : localTflops < 2.5) ||
    (localRamGb > 0 && localRamGb <= 8);
  const isSlowLocalNode = localSpeed < 10 || localTflops < 2.5 || isCpuBoundLowSpec;

  if (isLargeProject || isSlowLocalNode) {
    const minOffloadSpeed = isSlowLocalNode
      ? Math.max(localSpeed * 1.4, 8)
      : Math.max(localSpeed * 1.5, 10);
    const fasterTierWorkers = candidateWorkers.filter((w) => {
      const workerMaxB = Math.max(
        0,
        ...(w.models || []).map((m) => extractModelParamBillions(m))
      );
      const hasStrongerResources =
        w.tier === 'S' ||
        w.tier === 'A' ||
        (w.gpuVramGb || 0) >= 6.0 ||
        workerMaxB >= Math.max(14, localModelB * 1.8);
      return hasStrongerResources && getEffectiveWorkerSpeed(w) >= minOffloadSpeed;
    });
    if (fasterTierWorkers.length > 0) {
      return {
        routeViaP2P: true,
        eligibleWorkers: fasterTierWorkers,
      };
    }

    // Esito intermedio (Pillar A): la macchina locale è debole e non esistono peer con risorse
    // superiori. Prima si ripiegava in locale o si aspettava un flagship; ora si offloa verso peer
    // di pari livello (anche Tier B/C) per parallelizzare i file indipendenti del task, così i nodi
    // deboli partecipano e i Tier A/S restano liberi per l'heavy lifting.
    if (isSlowLocalNode) {
      const peerWorkers = candidateWorkers.filter(
        (w) => getEffectiveWorkerSpeed(w) >= 2.0
      );
      if (peerWorkers.length > 0) {
        return { routeViaP2P: true, eligibleWorkers: peerWorkers };
      }
    }
  }

  // Macchina locale capace (Apple Silicon / GPU >= 6GB): offloa in Auto solo verso nodi flagship Tier S con modelli >= 14B
  const flagshipUpgradeWorkers = candidateWorkers.filter(
    (w) =>
      w.tier === 'S' &&
      (w.gpuVramGb || 0) >= 12 &&
      (w.models || []).some((m) => /(?:14b|22b|27b|32b|70b)/i.test(m))
  );
  if (flagshipUpgradeWorkers.length > 0) {
    return {
      routeViaP2P: true,
      eligibleWorkers: flagshipUpgradeWorkers,
    };
  }

  return { routeViaP2P: false, eligibleWorkers: [] };
}


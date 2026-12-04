import {
  LeaderboardEntry,
  NetworkModelInfo,
  NodeTier,
  OllamaModel,
} from '../types';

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

/**
 * Confronta due nomi modello Ollama gestendo anche selezioni senza tag esplicito (`codellama`).
 */
export function modelNameMatches(candidate: string, target: string): boolean {
  const c = candidate.trim();
  const t = target.trim();
  if (!c || !t) return false;
  return c === t || (!t.includes(':') && c.startsWith(`${t}:`));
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


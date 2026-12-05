import { create } from 'zustand';
import {
  ChatMessage,
  CodeBlock,
  DeepLoopLevel,
  EngineInstallProgress,
  EngineRecommendation,
  HardwareSpecs,
  HeartbeatPayload,
  Language,
  LeaderboardEntry,
  LoopProgress,
  LoopSummary,
  NetworkModelInfo,
  NetworkStats,
  NodeContributionSummary,
  NodeTier,
  OllamaModel,
  OllamaStatus,
  RoutingMode,
  SwarmBranchProgress,
  TaskSettlement,
} from '../types';
import { TRANSLATIONS } from '../i18n/translations';
import { syndNetworkClient } from '../services/syndNetworkClient';
import { signRegisterRequest } from '../utils/nodeIdentity';
import {
  cancelGeneration,
  cancelModelInstall,
  checkOllamaStatus,
  fetchLeaderboardFromServer,
  generateCode,
  getEngineRecommendation,
  getHardwareSpecs,
  installRecommendedModel,
  isTauriRuntime,
  listModels,
  registerNodeOnServer,
  startSharingMode,
  stopSharingMode,
  syncAuthTokenToBackend,
} from '../services/tauriBridge';
import { calculateLocalTier, extractCodeBlocks } from '../utils/codeExtractor';
import {
  buildForemanPrompt,
  buildMicrotaskHash,
  buildMicrotaskPrompt,
  buildReassemblyPrompt,
  CompletedMicrotask,
  computeTaskHash,
  isTrivialPrompt,
  parseForemanBlueprint,
  TaskBlueprint,
} from '../utils/taskAssemblyLine';

// Chiavi localStorage per persistenza leggera delle preferenze utente
const STORAGE_KEYS = {
  nodeId: 'synd_ai_node_id',
  nodeName: 'synd_ai_node_name',
  serverUrl: 'synd_ai_server_url',
  ollamaUrl: 'synd_ai_ollama_url',
  selectedModel: 'synd_ai_selected_model',
  language: 'synd_ai_language',
  deepLoopLevel: 'synd_ai_deep_loop',
  routingMode: 'synd_ai_routing_mode',
  authToken: 'synd_ai_auth_token',
};

const DEFAULT_PUBLIC_OR_LOCAL_SERVER_URL =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SYND_SERVER_URL
    ?.trim()
    .replace(/\/+$/, '') || 'https://synd-ai-wm-01.fly.dev';

let lastAuthRecoveryAt = 0;
let isRecoveringAuth = false;

function readStorage(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignora errori in ambienti con storage ristretto
  }
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim()) {
    return err;
  }
  return fallback;
}

interface AppStoreState {
  // Stato Ollama
  ollamaStatus: OllamaStatus;
  models: OllamaModel[];
  selectedModel: string;
  ollamaUrl: string;
  isCheckingOllama: boolean;

  // Stato Chat & Codice
  messages: ChatMessage[];
  isGenerating: boolean;
  isCancelled: boolean;
  deepLoopLevel: DeepLoopLevel;
  routingMode: RoutingMode;
  loopProgress: LoopProgress | null;
  streamingContent: string;
  codeBlocks: CodeBlock[];
  activeCodeBlockId: string | null;
  editableCode: string;

  // Stato Rete SYND & Crediti
  hardwareSpecs: HardwareSpecs | null;
  engineRecommendation: EngineRecommendation | null;
  isInstallingEngine: boolean;
  engineInstallProgress: EngineInstallProgress | null;
  engineInstallError: string | null;
  nodeId: string | null;
  authToken: string | null;
  verifiedIdentity: boolean;
  nodeName: string;
  tier: NodeTier;
  credits: number;
  isSharing: boolean;
  isTogglingShare: boolean;
  serverUrl: string;
  serverConnected: boolean;
  leaderboard: LeaderboardEntry[];
  networkStats: NetworkStats;
  networkModels: NetworkModelInfo[];
  recentSettlements: TaskSettlement[];
  activeWorkerJobs: number;
  lastHeartbeat: number | null;
  lastEarnedTick: number;

  // Stato UI
  language: Language;
  isSettingsOpen: boolean;
  networkError: string | null;

  // Azioni
  setLanguage: (lang: Language) => void;
  setDeepLoopLevel: (level: DeepLoopLevel) => void;
  setRoutingMode: (mode: RoutingMode) => void;
  setActiveWorkerJobs: (count: number) => void;
  stopGeneration: () => Promise<void>;
  initializeApp: () => Promise<void>;
  syncInitialRegistration: (specs: HardwareSpecs, resolvedName: string) => Promise<void>;
  recoverSharingAuth: () => Promise<void>;
  refreshOllama: (silent?: boolean) => Promise<void>;
  refreshEngineRecommendation: () => Promise<void>;
  applyEngineInstallProgress: (progress: EngineInstallProgress) => void;
  installAndActivateRecommendedEngine: () => Promise<void>;
  activateRecommendedEngine: () => void;
  cancelEngineInstall: () => Promise<void>;
  refreshLeaderboard: () => Promise<void>;
  sendPrompt: (prompt: string) => Promise<void>;
  appendStreamToken: (token: string) => void;
  setActiveCodeBlock: (blockId: string) => void;
  setEditableCode: (code: string) => void;
  toggleSharingMode: (forceValue?: boolean) => Promise<void>;
  applyHeartbeatPayload: (payload: HeartbeatPayload) => void;
  applyLiveNetworkUpdate: (
    stats: NetworkStats,
    leaderboard: LeaderboardEntry[],
    networkModels?: NetworkModelInfo[],
    recentSettlements?: TaskSettlement[]
  ) => void;
  setSelectedModel: (model: string) => void;
  setSettingsOpen: (open: boolean) => void;
  updateSettings: (settings: {
    nodeName: string;
    serverUrl: string;
    ollamaUrl: string;
    selectedModel: string;
  }) => Promise<void>;
  setNetworkError: (msg: string | null) => void;
  clearChat: () => void;
}

function generateAnonymousAlias(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `SYND-${suffix}`;
}

const EMPTY_NETWORK_STATS: NetworkStats = {
  totalNodes: 0,
  onlineNodes: 0,
  sharingNodes: 0,
  readyWorkerNodes: 0,
  activeRemoteJobs: 0,
  totalSettledTasks: 0,
  totalComputeCreditsSettled: 0,
  totalCredits: 0,
  liveCpuCores: 0,
  liveRamGb: 0,
  liveVramGb: 0,
  liveMeasuredCpuGflops: 0,
  liveEstimatedTflops: 0,
  sharingCpuCores: 0,
  sharingRamGb: 0,
  sharingVramGb: 0,
  sharingMeasuredCpuGflops: 0,
  sharingEstimatedTflops: 0,
};

function hasLocalModelInstalled(models: OllamaModel[], selectedModel: string): boolean {
  const req = selectedModel.trim();
  if (!req) return false;
  return models.some((m) => {
    if (m.name === req) return true;
    if (!req.includes(':') && m.name === `${req}:latest`) return true;
    if (req.endsWith(':latest') && m.name === req.slice(0, -7)) return true;
    return false;
  });
}

function workerMatchesModel(workerModels: string[] | undefined, requestedModel: string): boolean {
  if (!Array.isArray(workerModels) || workerModels.length === 0) return false;
  const req = requestedModel.trim();
  if (!req) return false;
  if (workerModels.includes(req)) return true;
  if (!req.includes(':') && workerModels.includes(`${req}:latest`)) return true;
  if (req.endsWith(':latest') && workerModels.includes(req.slice(0, -7))) return true;
  return workerModels.some((candidate) => candidate.endsWith(':latest') && candidate.slice(0, -7) === req);
}

function buildContributionsSummary(settlements: TaskSettlement[]): {
  contributions: NodeContributionSummary[];
  totalComputeUnits: number;
  totalCreditsCost: number;
} {
  if (settlements.length === 0) {
    return { contributions: [], totalComputeUnits: 0, totalCreditsCost: 0 };
  }

  const byNode = new Map<string, NodeContributionSummary>();
  let totalComputeUnits = 0;
  let totalCreditsCost = 0;

  for (const s of settlements) {
    totalComputeUnits += s.computeUnits;
    totalCreditsCost += s.creditsTransferred;

    const prev = byNode.get(s.workerNodeId);
    if (prev) {
      prev.durationSec = Number((prev.durationSec + s.durationSec).toFixed(2));
      prev.computeUnits = Number((prev.computeUnits + s.computeUnits).toFixed(4));
      prev.creditsTransferred = Number(
        (prev.creditsTransferred + s.creditsTransferred).toFixed(6)
      );
      prev.passes += 1;
    } else {
      byNode.set(s.workerNodeId, {
        workerNodeId: s.workerNodeId,
        workerName: s.workerName,
        workerTier: s.workerTier,
        workerTflops: s.workerTflops,
        durationSec: Number(s.durationSec.toFixed(2)),
        computeUnits: Number(s.computeUnits.toFixed(4)),
        creditsTransferred: Number(s.creditsTransferred.toFixed(6)),
        sharePercent: 0,
        passes: 1,
      });
    }
  }

  const contributions = Array.from(byNode.values())
    .map((entry) => ({
      ...entry,
      sharePercent:
        totalComputeUnits > 0
          ? Number(((entry.computeUnits / totalComputeUnits) * 100).toFixed(1))
          : 0,
    }))
    .sort((a, b) => b.computeUnits - a.computeUnits);

  return {
    contributions,
    totalComputeUnits: Number(totalComputeUnits.toFixed(4)),
    totalCreditsCost: Number(totalCreditsCost.toFixed(6)),
  };
}

function createWelcomeMessage(lang: Language): ChatMessage {
  return {
    id: 'welcome-msg',
    role: 'assistant',
    content: TRANSLATIONS[lang].chat.welcomeMessage,
    timestamp: Date.now(),
  };
}

function readInitialLanguage(): Language {
  const saved = readStorage(STORAGE_KEYS.language, 'it');
  return saved === 'en' || saved === 'tr' ? saved : 'it';
}

function readInitialDeepLoop(): DeepLoopLevel {
  const saved = readStorage(STORAGE_KEYS.deepLoopLevel, 'eco');
  if (saved === 'off' || saved === 'eco' || saved === 'max') return saved;
  return 'eco';
}

function readInitialRoutingMode(): RoutingMode {
  const saved = readStorage(STORAGE_KEYS.routingMode, 'auto');
  if (saved === 'local' || saved === 'auto' || saved === 'network' || saved === 'swarm') {
    return saved;
  }
  return 'auto';
}

const initialLanguage = readInitialLanguage();
const initialDeepLoop = readInitialDeepLoop();
const initialRoutingMode = readInitialRoutingMode();

export const useAppStore = create<AppStoreState>((set, get) => ({
  ollamaStatus: {
    running: false,
    version: null,
    endpoint: readStorage(STORAGE_KEYS.ollamaUrl, 'http://localhost:11434'),
    error: null,
  },
  models: [],
  selectedModel: readStorage(STORAGE_KEYS.selectedModel, 'codellama:7b'),
  ollamaUrl: readStorage(STORAGE_KEYS.ollamaUrl, 'http://localhost:11434'),
  isCheckingOllama: false,

  messages: [createWelcomeMessage(initialLanguage)],
  isGenerating: false,
  isCancelled: false,
  deepLoopLevel: initialDeepLoop,
  routingMode: initialRoutingMode,
  loopProgress: null,
  streamingContent: '',
  codeBlocks: [],
  activeCodeBlockId: null,
  editableCode: '',

  hardwareSpecs: null,
  engineRecommendation: null,
  isInstallingEngine: false,
  engineInstallProgress: null,
  engineInstallError: null,
  nodeId: readStorage(STORAGE_KEYS.nodeId, '') || null,
  authToken: readStorage(STORAGE_KEYS.authToken, '') || null,
  verifiedIdentity: false,
  nodeName: readStorage(STORAGE_KEYS.nodeName, ''),
  tier: 'C',
  credits: 0,
  isSharing: false,
  isTogglingShare: false,
  serverUrl: readStorage(STORAGE_KEYS.serverUrl, DEFAULT_PUBLIC_OR_LOCAL_SERVER_URL),
  serverConnected: false,
  leaderboard: [],
  networkStats: EMPTY_NETWORK_STATS,
  networkModels: [],
  recentSettlements: [],
  activeWorkerJobs: 0,
  lastHeartbeat: null,
  lastEarnedTick: 0,

  language: initialLanguage,
  isSettingsOpen: false,
  networkError: null,

  setLanguage: (lang: Language) => {
    writeStorage(STORAGE_KEYS.language, lang);
    set((state) => ({
      language: lang,
      messages: state.messages.map((m) =>
        m.id === 'welcome-msg' ? { ...m, content: TRANSLATIONS[lang].chat.welcomeMessage } : m
      ),
    }));
  },

  setDeepLoopLevel: (level: DeepLoopLevel) => {
    writeStorage(STORAGE_KEYS.deepLoopLevel, level);
    set({ deepLoopLevel: level });
  },

  setRoutingMode: (mode: RoutingMode) => {
    writeStorage(STORAGE_KEYS.routingMode, mode);
    set({ routingMode: mode });
  },

  setActiveWorkerJobs: (count: number) => set({ activeWorkerJobs: count }),

  stopGeneration: async () => {
    set({ isCancelled: true });
    await Promise.all([
      cancelGeneration(),
      syndNetworkClient.cancelActiveRemoteTask(),
    ]);
  },

  initializeApp: async () => {
    const specs = await getHardwareSpecs();
    const localTier = calculateLocalTier(specs.ramGb, specs.gpuVramGb);
    // Genera un alias anonimo casuale al primo avvio (nessun dato personale o hostname)
    let savedName = get().nodeName;
    if (!savedName) {
      savedName = generateAnonymousAlias();
      writeStorage(STORAGE_KEYS.nodeName, savedName);
    }

    set({
      hardwareSpecs: specs,
      tier: localTier,
      nodeName: savedName,
    });

    await Promise.all([
      get().refreshOllama(),
      get().refreshEngineRecommendation(),
      get().syncInitialRegistration(specs, savedName),
    ]);
  },

  refreshEngineRecommendation: async () => {
    try {
      const rec = await getEngineRecommendation(get().hardwareSpecs);
      set({ engineRecommendation: rec });
    } catch {
      // Non bloccante in avvio
    }
  },

  applyEngineInstallProgress: (progress: EngineInstallProgress) => {
    set({ engineInstallProgress: progress });
  },

  activateRecommendedEngine: () => {
    const rec = get().engineRecommendation;
    if (!rec) return;
    const matched = get().models.find(
      (m) =>
        m.name === rec.modelId ||
        m.name.startsWith(`${rec.modelId}:`) ||
        (!rec.modelId.includes(':') && m.name === `${rec.modelId}:latest`)
    );
    const chosen = matched ? matched.name : rec.modelId;
    get().setSelectedModel(chosen);
  },

  cancelEngineInstall: async () => {
    await cancelModelInstall();
    set({
      isInstallingEngine: false,
      engineInstallProgress: null,
    });
  },

  installAndActivateRecommendedEngine: async () => {
    if (get().isInstallingEngine) return;
    const { ollamaUrl, engineRecommendation } = get();
    const rec = engineRecommendation || (await getEngineRecommendation(get().hardwareSpecs));

    set({
      engineRecommendation: rec,
      isInstallingEngine: true,
      engineInstallError: null,
      engineInstallProgress: {
        modelId: rec.modelId,
        status: 'pulling manifest',
        completedBytes: 0,
        totalBytes: 0,
        percent: 0,
        speedMbps: 0,
        done: false,
      },
    });

    try {
      const result = await installRecommendedModel({
        modelName: rec.modelId,
        ollamaUrl,
        onProgress: (p) => set({ engineInstallProgress: p }),
      });
      await get().refreshOllama();
      const installedMatch = get().models.find(
        (m) => m.name === result.modelId || m.name.startsWith(`${result.modelId}:`)
      );
      get().setSelectedModel(installedMatch ? installedMatch.name : result.modelId);
      set({
        isInstallingEngine: false,
        engineInstallError: null,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : 'Errore durante il download del motore consigliato.';
      set({
        isInstallingEngine: false,
        engineInstallError: msg,
      });
    }
  },

  // Helper interno per registrare il nodo sul server all'avvio e caricare i crediti salvati
  syncInitialRegistration: async (specs: HardwareSpecs, resolvedName: string) => {
    const { serverUrl, nodeId } = get();
    const registerWithId = async (targetNodeId: string | null) => {
      const signedAuth = await signRegisterRequest(targetNodeId);
      const reg = await registerNodeOnServer(
        serverUrl,
        specs,
        resolvedName,
        targetNodeId,
        signedAuth
      );
      writeStorage(STORAGE_KEYS.nodeId, reg.nodeId);
      if (reg.authToken) {
        writeStorage(STORAGE_KEYS.authToken, reg.authToken);
        void syncAuthTokenToBackend(reg.authToken);
      }
      set({
        nodeId: reg.nodeId,
        authToken: reg.authToken ?? get().authToken,
        verifiedIdentity: Boolean(reg.verifiedIdentity),
        nodeName: reg.name,
        tier: reg.tier,
        credits: reg.credits,
        serverConnected: true,
        networkError: null,
      });
      await get().refreshLeaderboard();
    };

    try {
      await registerWithId(nodeId);
    } catch {
      // Se il vecchio nodeId apparteneva a un altro server o non e' piu' valido, ritenta come nuovo nodo
      if (nodeId) {
        try {
          writeStorage(STORAGE_KEYS.nodeId, null);
          writeStorage(STORAGE_KEYS.authToken, null);
          set({ nodeId: null, authToken: null, verifiedIdentity: false });
          await registerWithId(null);
          return;
        } catch {
          // Cade sul fallback serverConnected: false
        }
      }
      set({ serverConnected: false });
    }
  },

  refreshOllama: async (silent = false) => {
    const {
      ollamaUrl,
      selectedModel,
      networkModels,
      models: prevModels,
      ollamaStatus: prevStatus,
    } = get();
    if (!silent) {
      set({ isCheckingOllama: true });
    }

    try {
      const status = await checkOllamaStatus(ollamaUrl);
      if (status.running) {
        const availableModels = await listModels(ollamaUrl).catch(() => []);
        if (silent) {
          const prevSig = prevModels.map((m) => m.name).sort().join('\n');
          const nextSig = availableModels.map((m) => m.name).sort().join('\n');
          if (status.running !== prevStatus.running || prevSig !== nextSig) {
            set({
              ollamaStatus: status,
              models: availableModels,
            });
          }
          return;
        }

        // Se il modello salvato non e' presente ma ci sono altri modelli, mantiene comunque la selezione oppure suggerisce
        const hasCodellama = availableModels.some((m) => m.name.startsWith('codellama'));
        let nextModel = selectedModel;
        const availableOnNetwork = networkModels.some((nm) => nm.name === selectedModel);

        if (
          availableModels.length > 0 &&
          !availableOnNetwork &&
          !availableModels.some((m) => m.name === selectedModel || m.name.startsWith(`${selectedModel}:`))
        ) {
          if (hasCodellama) {
            nextModel = availableModels.find((m) => m.name.startsWith('codellama'))!.name;
          } else {
            nextModel = availableModels[0].name;
          }
          writeStorage(STORAGE_KEYS.selectedModel, nextModel);
        }

        set({
          ollamaStatus: status,
          models: availableModels,
          selectedModel: nextModel,
          isCheckingOllama: false,
        });
      } else {
        if (silent) {
          if (prevStatus.running || prevModels.length > 0) {
            set({
              ollamaStatus: status,
              models: [],
            });
          }
          return;
        }
        set({
          ollamaStatus: status,
          models: [],
          isCheckingOllama: false,
        });
      }
    } catch {
      if (silent) {
        if (prevStatus.running || prevModels.length > 0) {
          set({
            ollamaStatus: {
              running: false,
              version: null,
              endpoint: ollamaUrl,
              error: 'Impossibile verificare lo stato di Ollama.',
            },
            models: [],
          });
        }
        return;
      }
      set({
        ollamaStatus: {
          running: false,
          version: null,
          endpoint: ollamaUrl,
          error: 'Impossibile verificare lo stato di Ollama.',
        },
        isCheckingOllama: false,
      });
    }
  },

  refreshLeaderboard: async () => {
    const { serverUrl, nodeId } = get();
    try {
      const data = await fetchLeaderboardFromServer(serverUrl);
      const selfEntry = nodeId ? data.leaderboard.find((n) => n.nodeId === nodeId) : undefined;

      set((state) => ({
        leaderboard: data.leaderboard,
        networkStats: data.stats,
        networkModels: data.networkModels ?? state.networkModels,
        recentSettlements: data.recentSettlements ?? state.recentSettlements,
        serverConnected: true,
        networkError: null,
        credits: selfEntry ? selfEntry.credits : state.credits,
        tier: selfEntry ? selfEntry.tier : state.tier,
      }));
    } catch {
      set({ serverConnected: false });
    }
  },

  appendStreamToken: (token: string) => {
    set((state) => {
      const nextStreaming = state.streamingContent + token;
      const extracted = extractCodeBlocks(nextStreaming, 'streaming');
      const latestBlock = extracted[extracted.length - 1];

      return {
        streamingContent: nextStreaming,
        codeBlocks: extracted.length > 0 ? extracted : state.codeBlocks,
        activeCodeBlockId: latestBlock ? latestBlock.id : state.activeCodeBlockId,
        editableCode: latestBlock ? latestBlock.code : state.editableCode,
      };
    });
  },

  sendPrompt: async (prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed || get().isGenerating) return;

    const {
      selectedModel,
      ollamaUrl,
      ollamaStatus,
      models,
      language,
      deepLoopLevel,
      routingMode,
      nodeId,
      authToken,
    } = get();

    const maxPasses = deepLoopLevel === 'off' ? 1 : deepLoopLevel === 'eco' ? 2 : 3;
    const maxAuditCycles = deepLoopLevel === 'off' ? 0 : deepLoopLevel === 'eco' ? 1 : 2;
    const replyLanguage = ({ en: 'English', it: 'Italian', tr: 'Turkish' })[language];
    const startedAt = performance.now();
    const sessionId = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const localModelAvailable =
      ollamaStatus.running && hasLocalModelInstalled(models, selectedModel);
    const shouldUseSwarm = routingMode === 'swarm';
    const shouldUseNetwork =
      routingMode === 'network' || (routingMode === 'auto' && !localModelAvailable);

    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: trimmed,
      timestamp: Date.now(),
    };

    set((state) => ({
      messages: [...state.messages, userMessage],
      isGenerating: true,
      isCancelled: false,
      streamingContent: '',
      loopProgress: {
        phase: shouldUseSwarm ? 'planning' : 'draft',
        pass: 1,
        maxPasses: shouldUseSwarm ? 3 : maxPasses,
        executionMode: shouldUseSwarm
          ? 'swarm'
          : shouldUseNetwork
            ? 'network'
            : 'local',
      },
    }));

    const remoteSettlements: TaskSettlement[] = [];
    const usedRemoteWorkers: string[] = [];
    let usedLocal = false;
    let usedE2e = false;
    let resolvedModelName = selectedModel;

    // Modalita' Catena di Montaggio (Swarm Dinamico):
    // 1. Hash SHA-256 + Capofficina (Blueprint + Contratto Condiviso)
    // 2. Micro-task paralleli su worker live (con riassegnazione automatica su caduta) o fallback locale
    // 3. Ricomposizione finale sul nodo richiedente
    if (shouldUseSwarm) {
      try {
        const { leaderboard, tier: localTier, hardwareSpecs } = get();
        const readyRemoteWorkers = leaderboard.filter(
          (entry) =>
            entry.nodeId !== nodeId &&
            entry.isOnline &&
            entry.isSharing &&
            entry.workerReady &&
            workerMatchesModel(entry.models, selectedModel)
        );
        const remoteWorkerCount = readyRemoteWorkers.length;
        const canRunLocalOllama = ollamaStatus.running && models.length > 0;
        const localPlannerModel = localModelAvailable
          ? selectedModel
          : models[0]?.name || selectedModel;

        if (remoteWorkerCount === 0 && !canRunLocalOllama) {
          throw new Error(
            language === 'tr'
              ? `“${selectedModel}” için yerel Ollama modeli veya etkin SYND çalışanı yok.`
              : language === 'en'
              ? `No local Ollama model or live SYND worker available for '${selectedModel}'.`
              : `Nessun modello Ollama locale né worker SYND live disponibile per '${selectedModel}'.`
          );
        }

        if (remoteWorkerCount > 0 && !nodeId) {
          throw new Error(
            language === 'tr'
              ? 'Düğüm henüz SYND koordinatörüne kaydedilmedi.'
              : language === 'en'
              ? 'Node is not registered on the SYND coordinator yet.'
              : 'Nodo non ancora registrato sul coordinatore SYND.'
          );
        }

        const { shortHash: taskHash, fullHash } = await computeTaskHash(
          trimmed,
          selectedModel
        );

        const targetMicrotasks = isTrivialPrompt(trimmed)
          ? remoteWorkerCount >= 2
            ? 2
            : 1
          : remoteWorkerCount >= 2
            ? Math.min(remoteWorkerCount, deepLoopLevel === 'max' ? 5 : 4)
            : deepLoopLevel === 'max'
              ? 3
              : 2;

        set({
          loopProgress: {
            phase: 'planning',
            pass: 1,
            maxPasses: 3,
            executionMode: remoteWorkerCount > 0 ? 'swarm' : 'local',
            taskHash,
            assemblyLocalFallback: remoteWorkerCount === 0,
          },
        });

        let blueprint: TaskBlueprint;
        if (targetMicrotasks >= 2) {
          const foreman = buildForemanPrompt(trimmed, targetMicrotasks, language);
          let foremanRaw = '';

          if (canRunLocalOllama) {
            usedLocal = true;
            foremanRaw = await generateCode({
              prompt: foreman.prompt,
              model: localPlannerModel,
              ollamaUrl,
              language,
              systemOverride: foreman.systemOverride,
              temperature: 0.1,
              maxTokens: 520,
              emitStream: false,
            });
          } else if (nodeId) {
            const remoteForeman = await syndNetworkClient.dispatchRemoteTask({
              sessionId,
              requesterNodeId: nodeId,
              authToken,
              prompt: foreman.prompt,
              model: selectedModel,
              language,
              systemOverride: foreman.systemOverride,
              temperature: 0.1,
              maxTokens: 520,
              phase: 'planning' as unknown as 'draft',
              emitStream: false,
              onAssigned: (info) => {
                if (info.e2eEncrypted) usedE2e = true;
                resolvedModelName = info.model || resolvedModelName;
              },
            });
            foremanRaw = remoteForeman.fullResponse;
            if (remoteForeman.settlement) {
              remoteSettlements.push(remoteForeman.settlement);
              if (typeof remoteForeman.settlement.requesterBalanceAfter === 'number') {
                set({ credits: remoteForeman.settlement.requesterBalanceAfter });
              }
            }
          }

          blueprint = parseForemanBlueprint(
            foremanRaw,
            trimmed,
            taskHash,
            fullHash,
            targetMicrotasks,
            language
          );
        } else {
          blueprint = {
            taskHash,
            fullHash,
            summary: language === 'tr' ? 'Tek parçalı yerel görev' : language === 'en' ? 'Single-unit local task' : 'Task singolo locale',
            sharedContract: '',
            microtasks: [
              {
                subtaskId: 'mt-1',
                index: 0,
                microtaskHash: buildMicrotaskHash(taskHash, 0),
                title: language === 'tr' ? 'Doğrudan uygulama' : language === 'en' ? 'Direct Implementation' : 'Implementazione Diretta',
                scope: trimmed,
                deliverable: 'Complete solution',
              },
            ],
            fromFallback: false,
          };
        }

        if (get().isCancelled) {
          set({ isGenerating: false, isCancelled: false, loopProgress: null, streamingContent: '' });
          return;
        }

        let liveBranches: SwarmBranchProgress[] = [];
        let totalReassigned = 0;
        const completedParts: CompletedMicrotask[] = [];

        if (remoteWorkerCount > 0 && nodeId) {
          const microSubtasks = blueprint.microtasks.map((mt) => {
            const built = buildMicrotaskPrompt(blueprint, mt, language);
            return {
              subtaskId: mt.subtaskId,
              microtaskHash: mt.microtaskHash,
              label: mt.title,
              prompt: built.prompt,
              systemOverride: built.systemOverride,
              temperature: 0.2,
              maxTokens: 1024,
              phase: `mt-${mt.microtaskHash}`,
            };
          });

          const swarmRes = await syndNetworkClient.dispatchSwarmTask({
            sessionId,
            taskHash,
            requesterNodeId: nodeId,
            authToken,
            model: selectedModel,
            language,
            autoTrimToWorkers: false,
            allowReassign: true,
            subtasks: microSubtasks,
            onAssigned: (assignments) => {
              liveBranches = assignments.map((a) => {
                const spec = blueprint.microtasks.find((m) => m.subtaskId === a.subtaskId);
                return {
                  subtaskId: a.subtaskId,
                  microtaskHash: a.microtaskHash || spec?.microtaskHash,
                  label: a.label,
                  scopeSummary: spec?.scope,
                  workerNodeId: a.workerNodeId,
                  workerName: a.workerName,
                  workerTier: a.workerTier,
                  workerTflops: a.workerTflops,
                  status: 'running',
                  tokensCount: 0,
                  reassignedCount: 0,
                };
              });
              if (assignments[0]?.model) {
                resolvedModelName = assignments[0].model;
              }
              if (assignments.some((a) => a.e2eEncrypted)) {
                usedE2e = true;
              }
              set({
                loopProgress: {
                  phase: 'swarm',
                  pass: 2,
                  maxPasses: 3,
                  executionMode: 'swarm',
                  e2eEncrypted: assignments.some((a) => a.e2eEncrypted),
                  taskHash,
                  blueprintSummary: blueprint.summary,
                  sharedContract: blueprint.sharedContract,
                  assemblyLocalFallback: false,
                  swarmBranches: liveBranches,
                },
              });
            },
            onSubtaskReassigned: (info) => {
              totalReassigned += 1;
              liveBranches = liveBranches.map((b) =>
                b.subtaskId === info.subtaskId
                  ? {
                      ...b,
                      workerNodeId: info.workerNodeId,
                      workerName: info.workerName,
                      workerTier: info.workerTier,
                      workerTflops: info.workerTflops,
                      status: 'reassigned',
                      tokensCount: 0,
                      reassignedCount: (b.reassignedCount || 0) + 1,
                      error: undefined,
                    }
                  : b
              );
              set((state) => ({
                loopProgress: state.loopProgress
                  ? { ...state.loopProgress, swarmBranches: liveBranches }
                  : null,
              }));
            },
            onSubtaskChunk: (subtaskId, token) => {
              if (!token) return;
              liveBranches = liveBranches.map((b) =>
                b.subtaskId === subtaskId
                  ? {
                      ...b,
                      status: b.status === 'reassigned' ? 'running' : b.status,
                      tokensCount: b.tokensCount + 1,
                    }
                  : b
              );
              set((state) => ({
                loopProgress: state.loopProgress
                  ? { ...state.loopProgress, swarmBranches: liveBranches }
                  : null,
              }));
            },
            onSubtaskComplete: (subRes) => {
              liveBranches = liveBranches.map((b) =>
                b.subtaskId === subRes.subtaskId
                  ? {
                      ...b,
                      status: 'done',
                      durationSec: subRes.settlement?.durationSec,
                      creditsTransferred: subRes.settlement?.creditsTransferred,
                    }
                  : b
              );
              set((state) => ({
                loopProgress: state.loopProgress
                  ? { ...state.loopProgress, swarmBranches: liveBranches }
                  : null,
              }));
            },
            onSubtaskError: (subtaskId, errMsg) => {
              liveBranches = liveBranches.map((b) =>
                b.subtaskId === subtaskId
                  ? { ...b, status: 'error', error: errMsg }
                  : b
              );
              set((state) => ({
                loopProgress: state.loopProgress
                  ? { ...state.loopProgress, swarmBranches: liveBranches }
                  : null,
              }));
            },
          });

          for (const r of swarmRes.results) {
            if (r.settlement) {
              remoteSettlements.push(r.settlement);
            }
            const spec = blueprint.microtasks.find((m) => m.subtaskId === r.subtaskId);
            completedParts.push({
              subtaskId: r.subtaskId,
              microtaskHash: r.microtaskHash || spec?.microtaskHash || r.subtaskId,
              title: r.label,
              workerName: r.workerName,
              workerTier: r.workerTier,
              response: r.fullResponse,
            });
          }
          if (swarmRes.e2eEncrypted) {
            usedE2e = true;
          }
          if (typeof swarmRes.requesterBalanceAfter === 'number') {
            set({ credits: swarmRes.requesterBalanceAfter });
          }
        } else {
          // Fallback locale quando non ci sono altri nodi live connessi (0 SYND)
          usedLocal = true;
          const localWorkerName = TRANSLATIONS[language].chat.localBadge;
          const localTflops = hardwareSpecs?.estimatedTotalTflops || 0;
          liveBranches = blueprint.microtasks.map((mt) => ({
            subtaskId: mt.subtaskId,
            microtaskHash: mt.microtaskHash,
            label: mt.title,
            scopeSummary: mt.scope,
            workerNodeId: nodeId || 'local',
            workerName: localWorkerName,
            workerTier: localTier,
            workerTflops: localTflops,
            status: 'pending',
            tokensCount: 0,
            reassignedCount: 0,
          }));

          set({
            loopProgress: {
              phase: 'swarm',
              pass: 2,
              maxPasses: 3,
              executionMode: 'local',
              taskHash,
              blueprintSummary: blueprint.summary,
              sharedContract: blueprint.sharedContract,
              assemblyLocalFallback: true,
              swarmBranches: liveBranches,
            },
          });

          for (const mt of blueprint.microtasks) {
            if (get().isCancelled) break;
            const partStart = performance.now();
            liveBranches = liveBranches.map((b) =>
              b.subtaskId === mt.subtaskId ? { ...b, status: 'running' } : b
            );
            set((state) => ({
              loopProgress: state.loopProgress
                ? { ...state.loopProgress, swarmBranches: liveBranches }
                : null,
            }));

            const built = buildMicrotaskPrompt(blueprint, mt, language);
            const partResp = await generateCode({
              prompt: built.prompt,
              model: localPlannerModel,
              ollamaUrl,
              language,
              systemOverride: built.systemOverride,
              temperature: 0.2,
              maxTokens: 1024,
              emitStream: blueprint.microtasks.length === 1,
              onBrowserChunk: (chunk) => {
                if (
                  !isTauriRuntime() &&
                  blueprint.microtasks.length === 1 &&
                  chunk.token
                ) {
                  get().appendStreamToken(chunk.token);
                }
              },
            });

            const partDuration = Number(
              ((performance.now() - partStart) / 1000).toFixed(1)
            );
            liveBranches = liveBranches.map((b) =>
              b.subtaskId === mt.subtaskId
                ? {
                    ...b,
                    status: 'done',
                    durationSec: partDuration,
                    tokensCount: Math.max(1, Math.round(partResp.length / 4)),
                  }
                : b
            );
            set((state) => ({
              loopProgress: state.loopProgress
                ? { ...state.loopProgress, swarmBranches: liveBranches }
                : null,
            }));

            completedParts.push({
              subtaskId: mt.subtaskId,
              microtaskHash: mt.microtaskHash,
              title: mt.title,
              workerName: localWorkerName,
              workerTier: localTier,
              response: partResp,
            });
          }
        }

        // Ordina i micro-task completati secondo l'ordine del blueprint prima della ricomposizione
        const orderIndex = new Map(
          blueprint.microtasks.map((m, idx) => [m.subtaskId, idx])
        );
        completedParts.sort(
          (a, b) =>
            (orderIndex.get(a.subtaskId) ?? 999) -
            (orderIndex.get(b.subtaskId) ?? 999)
        );

        let finalText = completedParts[0]?.response || '';
        let reassembledLocally = false;

        // Fase 3 Ricomposizione finale: preferisce sempre Ollama locale sulla macchina richiedente
        if (completedParts.length >= 2 && !get().isCancelled) {
          const reassembly = buildReassemblyPrompt(
            trimmed,
            blueprint,
            completedParts,
            language
          );

          if (canRunLocalOllama) {
            usedLocal = true;
            reassembledLocally = true;
            set({
              streamingContent: '',
              loopProgress: {
                phase: 'synthesize',
                pass: 3,
                maxPasses: 3,
                executionMode: remoteWorkerCount > 0 ? 'swarm' : 'local',
                e2eEncrypted: usedE2e,
                taskHash,
                blueprintSummary: blueprint.summary,
                sharedContract: blueprint.sharedContract,
                assemblyLocalFallback: remoteWorkerCount === 0,
                workerName: TRANSLATIONS[language].chat.localBadge,
                workerTier: localTier,
                workerTflops: hardwareSpecs?.estimatedTotalTflops || 0,
                swarmBranches: liveBranches,
              },
            });

            const localAssembled = await generateCode({
              prompt: reassembly.prompt,
              model: localPlannerModel,
              ollamaUrl,
              language,
              systemOverride: reassembly.systemOverride,
              temperature: 0.15,
              maxTokens: 1536,
              emitStream: true,
              onBrowserChunk: (chunk) => {
                if (!isTauriRuntime() && chunk.token) {
                  get().appendStreamToken(chunk.token);
                }
              },
            });
            if (localAssembled.trim()) {
              finalText = localAssembled;
            }
          } else if (nodeId) {
            set({
              streamingContent: '',
              loopProgress: {
                phase: 'synthesize',
                pass: 3,
                maxPasses: 3,
                executionMode: 'swarm',
                e2eEncrypted: usedE2e,
                taskHash,
                blueprintSummary: blueprint.summary,
                sharedContract: blueprint.sharedContract,
                assemblyLocalFallback: false,
                swarmBranches: liveBranches,
              },
            });

            const synthRes = await syndNetworkClient.dispatchRemoteTask({
              sessionId,
              requesterNodeId: nodeId,
              authToken,
              prompt: reassembly.prompt,
              model: selectedModel,
              language,
              systemOverride: reassembly.systemOverride,
              temperature: 0.15,
              maxTokens: 1536,
              phase: 'synthesize',
              emitStream: true,
              onAssigned: (info) => {
                resolvedModelName = info.model || resolvedModelName;
                if (info.e2eEncrypted) {
                  usedE2e = true;
                }
                set({
                  loopProgress: {
                    phase: 'synthesize',
                    pass: 3,
                    maxPasses: 3,
                    executionMode: 'swarm',
                    e2eEncrypted: info.e2eEncrypted,
                    taskHash,
                    blueprintSummary: blueprint.summary,
                    sharedContract: blueprint.sharedContract,
                    assemblyLocalFallback: false,
                    workerName: info.workerName,
                    workerTier: info.workerTier,
                    workerTflops: info.workerTflops,
                    swarmBranches: liveBranches,
                  },
                });
              },
              onChunk: (token) => {
                if (token) get().appendStreamToken(token);
              },
            });

            if (synthRes.settlement) {
              remoteSettlements.push(synthRes.settlement);
              if (typeof synthRes.settlement.requesterBalanceAfter === 'number') {
                set({ credits: synthRes.settlement.requesterBalanceAfter });
              }
            }
            if (synthRes.fullResponse.trim()) {
              finalText = synthRes.fullResponse;
            }
          }
        }

        const msgId = `ai-${Date.now()}`;
        const blocks = extractCodeBlocks(finalText, msgId);
        const lastBlock = blocks[blocks.length - 1] || null;
        const durationSec = Number(((performance.now() - startedAt) / 1000).toFixed(1));
        const { contributions, totalComputeUnits, totalCreditsCost } =
          buildContributionsSummary(remoteSettlements);

        const aiMessage: ChatMessage = {
          id: msgId,
          role: 'assistant',
          content: finalText,
          model: resolvedModelName,
          timestamp: Date.now(),
          codeBlocks: blocks,
          loopSummary: {
            enabled: true,
            passesUsed: completedParts.length >= 2 ? 3 : 2,
            maxPasses: 3,
            earlyExit: completedParts.length < 2,
            durationSec,
            creditsCost: totalCreditsCost,
            executionMode: contributions.length > 0 ? 'swarm' : 'local',
            e2eEncrypted: usedE2e,
            taskHash,
            microtasksCount: completedParts.length,
            reassembledLocally,
            reassignedCount: totalReassigned,
            contributions: contributions.length > 0 ? contributions : undefined,
            totalComputeUnits: totalComputeUnits > 0 ? totalComputeUnits : undefined,
            swarmBranchesCount: completedParts.length,
          },
        };

        set((state) => ({
          messages: [...state.messages, aiMessage],
          isGenerating: false,
          isCancelled: false,
          loopProgress: null,
          streamingContent: '',
          codeBlocks: blocks.length > 0 ? blocks : state.codeBlocks,
          activeCodeBlockId: lastBlock ? lastBlock.id : state.activeCodeBlockId,
          editableCode: lastBlock ? lastBlock.code : state.editableCode,
        }));
      } catch (err) {
        const t = TRANSLATIONS[get().language];
        const errMsg = extractErrorMessage(err, t.chat.unexpectedError);

        set((state) => ({
          messages: [
            ...state.messages,
            {
              id: `err-${Date.now()}`,
              role: 'assistant',
              content: `${errMsg}\n\n${t.chat.syndFallbackNote}`,
              timestamp: Date.now(),
              isError: true,
            },
          ],
          isGenerating: false,
          isCancelled: false,
          loopProgress: null,
          streamingContent: '',
        }));
      }
      return;
    }

    const runPass = async (opts: {
      passPrompt: string;
      phase: 'draft' | 'audit' | 'refine';
      passNumber: number;
      systemOverride?: string;
      temperature: number;
      maxTokens: number;
      emitStream: boolean;
    }): Promise<string> => {
      if (shouldUseNetwork) {
        if (!nodeId) {
          throw new Error(
            language === 'tr'
              ? 'Düğüm henüz SYND koordinatörüne kaydedilmedi.'
              : language === 'en'
              ? 'Node is not registered on the SYND coordinator yet.'
              : 'Nodo non ancora registrato sul coordinatore SYND.'
          );
        }

        const remoteRes = await syndNetworkClient.dispatchRemoteTask({
          sessionId,
          requesterNodeId: nodeId,
          authToken,
          prompt: opts.passPrompt,
          model: selectedModel,
          language,
          systemOverride: opts.systemOverride,
          temperature: opts.temperature,
          maxTokens: opts.maxTokens,
          phase: opts.phase,
          excludeNodeIds: usedRemoteWorkers,
          emitStream: opts.emitStream,
          onAssigned: (info) => {
            if (!usedRemoteWorkers.includes(info.workerNodeId)) {
              usedRemoteWorkers.push(info.workerNodeId);
            }
            resolvedModelName = info.model || selectedModel;
            if (info.e2eEncrypted) {
              usedE2e = true;
            }
            set({
              loopProgress: {
                phase: opts.phase,
                pass: opts.passNumber,
                maxPasses,
                executionMode: 'network',
                e2eEncrypted: info.e2eEncrypted,
                workerName: info.workerName,
                workerTier: info.workerTier,
                workerTflops: info.workerTflops,
              },
            });
          },
          onChunk: (token) => {
            if (opts.emitStream && token) {
              get().appendStreamToken(token);
            }
          },
        });

        if (remoteRes.settlement) {
          remoteSettlements.push(remoteRes.settlement);
          if (typeof remoteRes.settlement.requesterBalanceAfter === 'number') {
            set({ credits: remoteRes.settlement.requesterBalanceAfter });
          }
        }

        return remoteRes.fullResponse;
      }

      usedLocal = true;
      return generateCode({
        prompt: opts.passPrompt,
        model: selectedModel,
        ollamaUrl,
        language,
        systemOverride: opts.systemOverride,
        temperature: opts.temperature,
        maxTokens: opts.maxTokens,
        emitStream: opts.emitStream,
        onBrowserChunk: (chunk) => {
          if (!isTauriRuntime() && opts.emitStream && chunk.token) {
            get().appendStreamToken(chunk.token);
          }
        },
      });
    };

    try {
      // Pass 1: Bozza iniziale veloce a bassa temperatura (code-first)
      const draftResponse = await runPass({
        passPrompt: trimmed,
        phase: 'draft',
        passNumber: 1,
        temperature: 0.2,
        maxTokens: 1024,
        emitStream: true,
      });

      let bestText = draftResponse || get().streamingContent;
      let passesUsed = 1;
      let earlyExit = false;
      let lastAuditNotes = '';

      // Deep Loop (Inkling-style): Micro-Audit silenzioso + Early-Exit PASS_OK + Rifinitura chirurgica
      for (let cycle = 1; cycle <= maxAuditCycles; cycle += 1) {
        if (get().isCancelled) break;

        const currentBlocks = extractCodeBlocks(bestText, `audit-${cycle}`);
        const codeForAudit =
          currentBlocks.length > 0
            ? currentBlocks.map((b) => `\`\`\`${b.language}\n${b.code}\n\`\`\``).join('\n\n')
            : bestText;

        set({
          loopProgress: {
            phase: 'audit',
            pass: cycle + 1,
            maxPasses,
            executionMode: shouldUseNetwork ? 'network' : 'local',
          },
        });

        const auditPrompt = [
          `User goal: ${trimmed}`,
          '',
          'Candidate code:',
          codeForAudit,
          '',
          'Check strictly for real bugs, syntax errors, edge cases, or missing requirements.',
          'If the code is solid and complete, reply ONLY with: PASS_OK',
          'Otherwise list at most 3 ultra-short bullet defects (max 15 words each).',
        ].join('\n');

        const auditRes = (
          await runPass({
            passPrompt: auditPrompt,
            phase: 'audit',
            passNumber: cycle + 1,
            systemOverride:
              'You are a strict, ultra-concise code auditor. Output ONLY `PASS_OK` or up to 3 short defect bullets. Never write code or prose.',
            temperature: 0.1,
            maxTokens: 220,
            emitStream: false,
          })
        ).trim();

        if (get().isCancelled) break;

        // Early-exit: se il codice supera il micro-audit, salta la rifinitura risparmiando tempo e token
        const upperAudit = auditRes.toUpperCase();
        const isCleanPass =
          upperAudit.startsWith('PASS_OK') ||
          (upperAudit.includes('PASS_OK') && auditRes.length < 40);

        if (isCleanPass || !auditRes) {
          earlyExit = true;
          break;
        }

        lastAuditNotes = auditRes;
        set({
          streamingContent: '',
          loopProgress: {
            phase: 'refine',
            pass: cycle + 1,
            maxPasses,
            executionMode: shouldUseNetwork ? 'network' : 'local',
          },
        });

        const refinePrompt = [
          `Original request: ${trimmed}`,
          '',
          'Current code:',
          codeForAudit,
          '',
          'Fix ONLY these verified defects:',
          auditRes,
          '',
          `Return the complete corrected code inside a fenced markdown block first, then 1-2 short sentences in ${replyLanguage}.`,
        ].join('\n');

        const refinedResponse = await runPass({
          passPrompt: refinePrompt,
          phase: 'refine',
          passNumber: cycle + 1,
          systemOverride: `You are Syndai, Syndicate AI's coding assistant, performing a surgical code refinement. Output ONLY the corrected fenced markdown code block followed by 1-2 concise sentences in ${replyLanguage}.`,
          temperature: 0.15,
          maxTokens: 1280,
          emitStream: true,
        });

        const refinedCandidate = refinedResponse || get().streamingContent;
        if (refinedCandidate.trim()) {
          bestText = refinedCandidate;
          passesUsed = cycle + 1;
        }
      }

      const finalText = bestText || get().streamingContent;
      const msgId = `ai-${Date.now()}`;
      const blocks = extractCodeBlocks(finalText, msgId);
      const lastBlock = blocks[blocks.length - 1] || null;
      const durationSec = Number(((performance.now() - startedAt) / 1000).toFixed(1));
      const { contributions, totalComputeUnits, totalCreditsCost } =
        buildContributionsSummary(remoteSettlements);

      const executionMode: 'local' | 'network' | 'hybrid' =
        contributions.length > 0 && usedLocal
          ? 'hybrid'
          : contributions.length > 0
            ? 'network'
            : 'local';

      const loopSummary: LoopSummary = {
        enabled: deepLoopLevel !== 'off',
        passesUsed,
        maxPasses,
        earlyExit,
        durationSec,
        auditNotes: lastAuditNotes || undefined,
        creditsCost: totalCreditsCost,
        executionMode,
        e2eEncrypted: usedE2e,
        contributions: contributions.length > 0 ? contributions : undefined,
        totalComputeUnits: totalComputeUnits > 0 ? totalComputeUnits : undefined,
      };

      const aiMessage: ChatMessage = {
        id: msgId,
        role: 'assistant',
        content: finalText,
        model: resolvedModelName,
        timestamp: Date.now(),
        codeBlocks: blocks,
        loopSummary,
      };

      set((state) => ({
        messages: [...state.messages, aiMessage],
        isGenerating: false,
        isCancelled: false,
        loopProgress: null,
        streamingContent: '',
        codeBlocks: blocks.length > 0 ? blocks : state.codeBlocks,
        activeCodeBlockId: lastBlock ? lastBlock.id : state.activeCodeBlockId,
        editableCode: lastBlock ? lastBlock.code : state.editableCode,
      }));
    } catch (err) {
      const t = TRANSLATIONS[get().language];
      const errMsg = extractErrorMessage(err, t.chat.unexpectedError);

      const errorMessage: ChatMessage = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content: `${errMsg}\n\n${t.chat.syndFallbackNote}`,
        timestamp: Date.now(),
        isError: true,
      };

      set((state) => ({
        messages: [...state.messages, errorMessage],
        isGenerating: false,
        isCancelled: false,
        loopProgress: null,
        streamingContent: '',
      }));
    }
  },

  setActiveCodeBlock: (blockId: string) => {
    const found = get().codeBlocks.find((b) => b.id === blockId);
    if (found) {
      set({
        activeCodeBlockId: found.id,
        editableCode: found.code,
      });
    }
  },

  setEditableCode: (code: string) => set({ editableCode: code }),

  toggleSharingMode: async (forceValue?: boolean) => {
    const state = get();
    if (state.isTogglingShare) return;

    const targetSharing = typeof forceValue === 'boolean' ? forceValue : !state.isSharing;
    set({ isTogglingShare: true, networkError: null });

    try {
      if (targetSharing) {
        const startWithId = async (
          targetNodeId: string | null,
          targetAuthToken: string | null
        ) => {
          const signedAuth = await signRegisterRequest(targetNodeId);
          return startSharingMode({
            serverUrl: state.serverUrl,
            nodeName: state.nodeName,
            existingNodeId: targetNodeId,
            authToken: targetAuthToken,
            signedAuth,
            specs: state.hardwareSpecs,
            onBrowserHeartbeat: (payload) => get().applyHeartbeatPayload(payload),
            onBrowserError: (msg) => set({ networkError: msg, serverConnected: false }),
          });
        };

        let res;
        try {
          res = await startWithId(state.nodeId, state.authToken);
        } catch (firstErr) {
          const firstMsg = extractErrorMessage(firstErr, '');
          if (state.nodeId && (firstMsg.includes('401') || firstMsg.includes('Firma'))) {
            writeStorage(STORAGE_KEYS.nodeId, null);
            writeStorage(STORAGE_KEYS.authToken, null);
            res = await startWithId(null, null);
          } else {
            throw firstErr;
          }
        }

        if (res.nodeId) {
          writeStorage(STORAGE_KEYS.nodeId, res.nodeId);
        }
        if (res.authToken) {
          writeStorage(STORAGE_KEYS.authToken, res.authToken);
        }

        set({
          isSharing: true,
          nodeId: res.nodeId || state.nodeId,
          authToken: res.authToken ?? state.authToken,
          tier: res.tier || state.tier,
          credits: res.credits,
          serverConnected: true,
          isTogglingShare: false,
        });
      } else {
        const res = await stopSharingMode(
          state.serverUrl,
          state.nodeId,
          state.authToken
        );
        set({
          isSharing: false,
          credits: res.credits || state.credits,
          isTogglingShare: false,
        });
      }

      await get().refreshLeaderboard();
    } catch (err) {
      const message = extractErrorMessage(
        err,
        'Impossibile aggiornare la Sharing Mode.'
      );
      set({
        isSharing: false,
        isTogglingShare: false,
        serverConnected: false,
        networkError: message,
      });
    }
  },

  applyHeartbeatPayload: (payload: HeartbeatPayload) => {
    set({
      nodeId: payload.nodeId,
      tier: payload.tier,
      credits: payload.credits,
      lastEarnedTick: payload.earnedThisTick,
      isSharing: payload.isSharing,
      lastHeartbeat: payload.lastHeartbeat,
      serverConnected: true,
      networkError: null,
      networkStats: {
        ...get().networkStats,
        onlineNodes: payload.onlineNodes,
        sharingNodes: payload.sharingNodes,
        liveCpuCores: payload.liveCpuCores ?? get().networkStats.liveCpuCores,
        liveRamGb: payload.liveRamGb ?? get().networkStats.liveRamGb,
        liveVramGb: payload.liveVramGb ?? get().networkStats.liveVramGb,
        liveMeasuredCpuGflops:
          payload.liveMeasuredCpuGflops ?? get().networkStats.liveMeasuredCpuGflops,
        liveEstimatedTflops:
          payload.liveEstimatedTflops ?? get().networkStats.liveEstimatedTflops,
        sharingCpuCores: payload.sharingCpuCores ?? get().networkStats.sharingCpuCores,
        sharingRamGb: payload.sharingRamGb ?? get().networkStats.sharingRamGb,
        sharingVramGb: payload.sharingVramGb ?? get().networkStats.sharingVramGb,
        sharingMeasuredCpuGflops:
          payload.sharingMeasuredCpuGflops ?? get().networkStats.sharingMeasuredCpuGflops,
        sharingEstimatedTflops:
          payload.sharingEstimatedTflops ?? get().networkStats.sharingEstimatedTflops,
      },
    });
  },

  recoverSharingAuth: async () => {
    const state = get();
    if (!state.isSharing || state.isTogglingShare || isRecoveringAuth) return;
    if (Date.now() - lastAuthRecoveryAt < 15_000) return;

    isRecoveringAuth = true;
    lastAuthRecoveryAt = Date.now();
    try {
      const specs = state.hardwareSpecs ?? (await getHardwareSpecs());
      const resolvedName = state.nodeName || generateAnonymousAlias();
      await get().syncInitialRegistration(specs, resolvedName);
      if (get().serverConnected) {
        set({ networkError: null });
      }
    } finally {
      isRecoveringAuth = false;
    }
  },

  applyLiveNetworkUpdate: (
    stats: NetworkStats,
    leaderboard: LeaderboardEntry[],
    networkModels?: NetworkModelInfo[],
    recentSettlements?: TaskSettlement[]
  ) => {
    const { nodeId } = get();
    const selfEntry = nodeId ? leaderboard.find((n) => n.nodeId === nodeId) : undefined;

    set((state) => ({
      networkStats: stats,
      leaderboard,
      networkModels: networkModels ?? state.networkModels,
      recentSettlements: recentSettlements ?? state.recentSettlements,
      serverConnected: true,
      credits: selfEntry ? selfEntry.credits : state.credits,
      tier: selfEntry ? selfEntry.tier : state.tier,
    }));
  },

  setSelectedModel: (model: string) => {
    writeStorage(STORAGE_KEYS.selectedModel, model);
    set({ selectedModel: model });
  },

  setSettingsOpen: (open: boolean) => set({ isSettingsOpen: open }),

  updateSettings: async ({ nodeName, serverUrl, ollamaUrl, selectedModel }) => {
    const prevServer = get().serverUrl;
    const prevIsSharing = get().isSharing;
    const prevNodeId = get().nodeId;
    const prevAuthToken = get().authToken;
    const cleanServer =
      serverUrl.trim().replace(/\/+$/, '') || DEFAULT_PUBLIC_OR_LOCAL_SERVER_URL;
    const cleanOllama = ollamaUrl.trim().replace(/\/+$/, '') || 'http://localhost:11434';
    const cleanName = nodeName.trim() || get().nodeName || generateAnonymousAlias();
    const serverChanged = cleanServer !== prevServer;

    if (serverChanged && prevIsSharing) {
      await stopSharingMode(prevServer, prevNodeId, prevAuthToken);
    }

    writeStorage(STORAGE_KEYS.nodeName, cleanName);
    writeStorage(STORAGE_KEYS.serverUrl, cleanServer);
    writeStorage(STORAGE_KEYS.ollamaUrl, cleanOllama);
    writeStorage(STORAGE_KEYS.selectedModel, selectedModel);

    if (serverChanged) {
      writeStorage(STORAGE_KEYS.nodeId, null);
      writeStorage(STORAGE_KEYS.authToken, null);
    }

    set((state) => ({
      nodeName: cleanName,
      serverUrl: cleanServer,
      ollamaUrl: cleanOllama,
      selectedModel,
      ...(serverChanged
        ? {
            nodeId: null,
            authToken: null,
            verifiedIdentity: false,
            isSharing: false,
          }
        : {}),
      networkError: serverChanged ? null : state.networkError,
    }));

    await get().refreshOllama();
    if (get().hardwareSpecs) {
      await get().syncInitialRegistration(get().hardwareSpecs!, cleanName);
    }
  },

  setNetworkError: (msg: string | null) => set({ networkError: msg }),

  clearChat: () =>
    set((state) => ({
      messages: [createWelcomeMessage(state.language)],
      streamingContent: '',
      codeBlocks: [],
      activeCodeBlockId: null,
      editableCode: '',
    })),
}));

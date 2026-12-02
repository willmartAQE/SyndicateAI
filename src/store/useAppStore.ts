import { create } from 'zustand';
import {
  ChatMessage,
  CodeBlock,
  DeepLoopLevel,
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
  checkOllamaStatus,
  fetchLeaderboardFromServer,
  generateCode,
  getHardwareSpecs,
  isTauriRuntime,
  listModels,
  registerNodeOnServer,
  startSharingMode,
  stopSharingMode,
} from '../services/tauriBridge';
import { calculateLocalTier, extractCodeBlocks } from '../utils/codeExtractor';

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
    .replace(/\/+$/, '') || 'http://localhost:3001';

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
  refreshOllama: () => Promise<void>;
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
  return saved === 'en' ? 'en' : 'it';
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

    await Promise.all([get().refreshOllama(), get().syncInitialRegistration(specs, savedName)]);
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

  refreshOllama: async () => {
    const { ollamaUrl, selectedModel } = get();
    set({ isCheckingOllama: true });

    try {
      const status = await checkOllamaStatus(ollamaUrl);
      if (status.running) {
        const availableModels = await listModels(ollamaUrl).catch(() => []);
        // Se il modello salvato non e' presente ma ci sono altri modelli, mantiene comunque la selezione oppure suggerisce
        const hasCodellama = availableModels.some((m) => m.name.startsWith('codellama'));
        const hasStarcoder = availableModels.some((m) => m.name.startsWith('starcoder'));
        let nextModel = selectedModel;

        if (
          availableModels.length > 0 &&
          !availableModels.some((m) => m.name === selectedModel || m.name.startsWith(`${selectedModel}:`))
        ) {
          if (hasCodellama) {
            nextModel = availableModels.find((m) => m.name.startsWith('codellama'))!.name;
          } else if (hasStarcoder) {
            nextModel = availableModels.find((m) => m.name.startsWith('starcoder'))!.name;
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
        set({
          ollamaStatus: status,
          models: [],
          isCheckingOllama: false,
        });
      }
    } catch {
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
    const replyLanguage = language === 'en' ? 'English' : 'Italian';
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
        phase: shouldUseSwarm ? 'swarm' : 'draft',
        pass: 1,
        maxPasses: shouldUseSwarm ? 2 : maxPasses,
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

    // Modalita' Swarm Parallelo: Fan-Out su piu' nodi live in parallelo + Fan-In Synthesis
    if (shouldUseSwarm) {
      try {
        if (!nodeId) {
          throw new Error(
            language === 'en'
              ? 'Node is not registered on the SYND coordinator yet.'
              : 'Nodo non ancora registrato sul coordinatore SYND.'
          );
        }

        const swarmSubtasks = [
          {
            subtaskId: 'architect',
            label: language === 'en' ? 'Architect' : 'Architettura',
            prompt: trimmed,
            systemOverride: `You are Synd AI Specialist #1 (Architecture & Clarity). Output clean, modular code inside fenced markdown blocks first, followed by 1 concise sentence in ${replyLanguage}.`,
            temperature: 0.2,
            maxTokens: 1024,
            phase: 'swarm-architect',
          },
          {
            subtaskId: 'optimizer',
            label: language === 'en' ? 'Edge-Cases & Perf' : 'Edge-Case & Perf',
            prompt: trimmed,
            systemOverride: `You are Synd AI Specialist #2 (Edge Cases, Types & Performance). Output robust, edge-case-safe code inside fenced markdown blocks first, followed by 1 concise sentence in ${replyLanguage}.`,
            temperature: 0.25,
            maxTokens: 1024,
            phase: 'swarm-optimizer',
          },
        ];

        if (deepLoopLevel === 'max') {
          swarmSubtasks.push({
            subtaskId: 'security',
            label: language === 'en' ? 'Security Audit' : 'Sicurezza',
            prompt: trimmed,
            systemOverride: `You are Synd AI Specialist #3 (Defensive Validation & Security). Output secure, validated code inside fenced markdown blocks first, followed by 1 concise sentence in ${replyLanguage}.`,
            temperature: 0.15,
            maxTokens: 1024,
            phase: 'swarm-security',
          });
        }

        let liveBranches: SwarmBranchProgress[] = [];

        const swarmRes = await syndNetworkClient.dispatchSwarmTask({
          sessionId,
          requesterNodeId: nodeId,
          authToken,
          model: selectedModel,
          language,
          autoTrimToWorkers: true,
          subtasks: swarmSubtasks,
          onAssigned: (assignments) => {
            liveBranches = assignments.map((a) => ({
              subtaskId: a.subtaskId,
              label: a.label,
              workerNodeId: a.workerNodeId,
              workerName: a.workerName,
              workerTier: a.workerTier,
              workerTflops: a.workerTflops,
              status: 'running',
              tokensCount: 0,
            }));
            if (assignments[0]?.model) {
              resolvedModelName = assignments[0].model;
            }
            if (assignments.some((a) => a.e2eEncrypted)) {
              usedE2e = true;
            }
            set({
              loopProgress: {
                phase: 'swarm',
                pass: 1,
                maxPasses: 2,
                executionMode: 'swarm',
                e2eEncrypted: assignments.some((a) => a.e2eEncrypted),
                swarmBranches: liveBranches,
              },
            });
          },
          onSubtaskChunk: (subtaskId, token) => {
            if (!token) return;
            liveBranches = liveBranches.map((b) =>
              b.subtaskId === subtaskId ? { ...b, tokensCount: b.tokensCount + 1 } : b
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
        }
        if (swarmRes.e2eEncrypted) {
          usedE2e = true;
        }
        if (typeof swarmRes.requesterBalanceAfter === 'number') {
          set({ credits: swarmRes.requesterBalanceAfter });
        }

        let finalText = swarmRes.results[0]?.fullResponse || '';

        // Fase 2 Fan-In Synthesis: se almeno 2 nodi hanno prodotto soluzioni, fonde il meglio in streaming
        if (swarmRes.results.length >= 2 && !get().isCancelled) {
          set({
            streamingContent: '',
            loopProgress: {
              phase: 'synthesize',
              pass: 2,
              maxPasses: 2,
              executionMode: 'swarm',
              swarmBranches: liveBranches,
            },
          });

          const candidateSections = swarmRes.results
            .map(
              (r, idx) =>
                `### Candidate #${idx + 1} (${r.label} • ${r.workerName} Tier ${r.workerTier})\n${r.fullResponse}`
            )
            .join('\n\n');

          const synthPrompt = [
            `Original user request: ${trimmed}`,
            '',
            candidateSections,
            '',
            `Synthesize the strongest, bug-free, complete solution combining the best parts of all candidates. Output the final code inside fenced markdown blocks first, followed by at most 2 concise sentences in ${replyLanguage}.`,
          ].join('\n');

          const synthRes = await syndNetworkClient.dispatchRemoteTask({
            sessionId,
            requesterNodeId: nodeId,
            authToken,
            prompt: synthPrompt,
            model: selectedModel,
            language,
            systemOverride: `You are Synd AI Fan-In Synthesizer. Combine multiple parallel specialist outputs into one clean, optimal, bug-free solution inside fenced markdown blocks first, followed by 1-2 short sentences in ${replyLanguage}.`,
            temperature: 0.15,
            maxTokens: 1280,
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
                  pass: 2,
                  maxPasses: 2,
                  executionMode: 'swarm',
                  e2eEncrypted: info.e2eEncrypted,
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
            passesUsed: swarmRes.results.length >= 2 ? 2 : 1,
            maxPasses: 2,
            earlyExit: swarmRes.results.length < 2,
            durationSec,
            creditsCost: totalCreditsCost,
            executionMode: 'swarm',
            e2eEncrypted: usedE2e,
            contributions,
            totalComputeUnits,
            swarmBranchesCount: swarmRes.results.length,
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
        const errMsg = err instanceof Error ? err.message : t.chat.unexpectedError;

        set((state) => ({
          messages: [
            ...state.messages,
            {
              id: `err-${Date.now()}`,
              role: 'assistant',
              content: `${errMsg}\n\n*${t.chat.syndFallbackNote}*`,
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
            language === 'en'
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
          systemOverride: `You are Synd AI performing a surgical code refinement. Output ONLY the corrected fenced markdown code block followed by 1-2 concise sentences in ${replyLanguage}.`,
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
      const errMsg = err instanceof Error ? err.message : t.chat.unexpectedError;

      const errorMessage: ChatMessage = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content: `${errMsg}\n\n*${t.chat.syndFallbackNote}*`,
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
    const cleanServer = serverUrl.trim().replace(/\/+$/, '') || 'http://localhost:3001';
    const cleanOllama = ollamaUrl.trim().replace(/\/+$/, '') || 'http://localhost:11434';
    const cleanName = nodeName.trim() || get().nodeName || generateAnonymousAlias();
    const serverChanged = cleanServer !== prevServer;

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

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
  NetworkStats,
  NodeTier,
  OllamaModel,
  OllamaStatus,
} from '../types';
import { TRANSLATIONS } from '../i18n/translations';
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
};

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
  loopProgress: LoopProgress | null;
  streamingContent: string;
  codeBlocks: CodeBlock[];
  activeCodeBlockId: string | null;
  editableCode: string;

  // Stato Rete SYND & Crediti
  hardwareSpecs: HardwareSpecs | null;
  nodeId: string | null;
  nodeName: string;
  tier: NodeTier;
  credits: number;
  isSharing: boolean;
  isTogglingShare: boolean;
  serverUrl: string;
  serverConnected: boolean;
  leaderboard: LeaderboardEntry[];
  networkStats: NetworkStats;
  lastHeartbeat: number | null;
  lastEarnedTick: number;

  // Stato UI
  language: Language;
  isSettingsOpen: boolean;
  networkError: string | null;

  // Azioni
  setLanguage: (lang: Language) => void;
  setDeepLoopLevel: (level: DeepLoopLevel) => void;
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
  applyLiveNetworkUpdate: (stats: NetworkStats, leaderboard: LeaderboardEntry[]) => void;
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

const initialLanguage = readInitialLanguage();
const initialDeepLoop = readInitialDeepLoop();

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
  loopProgress: null,
  streamingContent: '',
  codeBlocks: [],
  activeCodeBlockId: null,
  editableCode: '',

  hardwareSpecs: null,
  nodeId: readStorage(STORAGE_KEYS.nodeId, '') || null,
  nodeName: readStorage(STORAGE_KEYS.nodeName, ''),
  tier: 'C',
  credits: 0,
  isSharing: false,
  isTogglingShare: false,
  serverUrl: readStorage(STORAGE_KEYS.serverUrl, 'http://localhost:3001'),
  serverConnected: false,
  leaderboard: [],
  networkStats: EMPTY_NETWORK_STATS,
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

  stopGeneration: async () => {
    set({ isCancelled: true });
    await cancelGeneration();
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
    try {
      const reg = await registerNodeOnServer(serverUrl, specs, resolvedName, nodeId);
      writeStorage(STORAGE_KEYS.nodeId, reg.nodeId);
      set({
        nodeId: reg.nodeId,
        nodeName: reg.name,
        tier: reg.tier,
        credits: reg.credits,
        serverConnected: true,
        networkError: null,
      });
      await get().refreshLeaderboard();
    } catch {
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

    const { selectedModel, ollamaUrl, language, deepLoopLevel } = get();
    const maxPasses = deepLoopLevel === 'off' ? 1 : deepLoopLevel === 'eco' ? 2 : 3;
    const maxAuditCycles = deepLoopLevel === 'off' ? 0 : deepLoopLevel === 'eco' ? 1 : 2;
    const replyLanguage = language === 'en' ? 'English' : 'Italian';
    const startedAt = performance.now();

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
      loopProgress: { phase: 'draft', pass: 1, maxPasses },
    }));

    const runPass = async (opts: {
      passPrompt: string;
      systemOverride?: string;
      temperature: number;
      maxTokens: number;
      emitStream: boolean;
    }) => {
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
          loopProgress: { phase: 'audit', pass: cycle + 1, maxPasses },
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
          loopProgress: { phase: 'refine', pass: cycle + 1, maxPasses },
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

      const loopSummary: LoopSummary = {
        enabled: deepLoopLevel !== 'off',
        passesUsed,
        maxPasses,
        earlyExit,
        durationSec,
        auditNotes: lastAuditNotes || undefined,
        creditsCost: 0, // Inferenza 100% locale su Ollama = 0 Crediti SYND consumati
      };

      const aiMessage: ChatMessage = {
        id: msgId,
        role: 'assistant',
        content: finalText,
        model: selectedModel,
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
        const res = await startSharingMode({
          serverUrl: state.serverUrl,
          nodeName: state.nodeName,
          existingNodeId: state.nodeId,
          specs: state.hardwareSpecs,
          onBrowserHeartbeat: (payload) => get().applyHeartbeatPayload(payload),
          onBrowserError: (msg) => set({ networkError: msg, serverConnected: false }),
        });

        if (res.nodeId) {
          writeStorage(STORAGE_KEYS.nodeId, res.nodeId);
        }

        set({
          isSharing: true,
          nodeId: res.nodeId || state.nodeId,
          tier: res.tier || state.tier,
          credits: res.credits,
          serverConnected: true,
          isTogglingShare: false,
        });
      } else {
        const res = await stopSharingMode(state.serverUrl, state.nodeId);
        set({
          isSharing: false,
          credits: res.credits || state.credits,
          isTogglingShare: false,
        });
      }

      await get().refreshLeaderboard();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Impossibile aggiornare la Sharing Mode.';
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

  applyLiveNetworkUpdate: (stats: NetworkStats, leaderboard: LeaderboardEntry[]) => {
    const { nodeId } = get();
    const selfEntry = nodeId ? leaderboard.find((n) => n.nodeId === nodeId) : undefined;

    set((state) => ({
      networkStats: stats,
      leaderboard,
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
    const cleanServer = serverUrl.trim().replace(/\/+$/, '') || 'http://localhost:3001';
    const cleanOllama = ollamaUrl.trim().replace(/\/+$/, '') || 'http://localhost:11434';
    const cleanName = nodeName.trim() || get().nodeName || generateAnonymousAlias();

    writeStorage(STORAGE_KEYS.nodeName, cleanName);
    writeStorage(STORAGE_KEYS.serverUrl, cleanServer);
    writeStorage(STORAGE_KEYS.ollamaUrl, cleanOllama);
    writeStorage(STORAGE_KEYS.selectedModel, selectedModel);

    set({
      nodeName: cleanName,
      serverUrl: cleanServer,
      ollamaUrl: cleanOllama,
      selectedModel,
    });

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

import { create } from 'zustand';
import {
  AcceptChangesResult,
  ActiveNetworkJob,
  AgentActionPlan,
  AgentChatMessage,
  AgentFileDiff,
  AgentGuardKind,
  AgentPendingChange,
  AgentPermissionMode,
  AgentTaskStep,
  AppWorkspaceMode,
  ChatAttachment,
  ChatMessage,
  CodeBlock,
  CommandOutputResult,
  ContextIndexBadgeInfo,
  DatasetExampleInput,
  DatasetStats,
  DeepLoopLevel,
  EngineInstallProgress,
  EngineRecommendation,
  FileTaskProfileKind,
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
  OllamaInstallProgress,
  OllamaStatus,
  ProjectContextPayload,
  ProjectFileContent,
  ProjectOverview,
  RagIndexStatus,
  RoutingMode,
  SavedLoraAdapter,
  SwarmBranchProgress,
  TaskSettlement,
  ThemeMode,
  TrainerEnvironmentStatus,
  TrainingMethod,
  TrainingProgressEvent,
  TrainingTargetMode,
} from '../types';
import { TRANSLATIONS } from '../i18n/translations';
import { syndNetworkClient, TrainingCancelledError } from '../services/syndNetworkClient';
import { signRegisterRequest } from '../utils/nodeIdentity';
import {
  acceptGitChanges,
  appendDatasetExamples,
  buildProjectContext,
  cancelGeneration,
  cancelModelInstall,
  cancelTrainingJob,
  checkOllamaStatus,
  checkTrainerEnvironment,
  createGitCheckpoint,
  createProjectDirectory,
  ctxSearch,
  ctxStats,
  deleteProjectFile,
  ensureOllamaRunning,
  exportProjectDataset,
  fetchLeaderboardFromServer,
  generateCode,
  getDiffSinceCheckpoint,
  getEngineRecommendation,
  getHardwareSpecs,
  getProjectDatasetStats,
  fetchExternalLinks,
  getProjectTree,
  getRagStatus,
  indexProjectRag,
  LanPeerInfo,
  announceLanBeacon,
  getLanPeers,
  installRecommendedModel,
  installOllama,
  installTrainerDependencies,
  isTauriRuntime,
  launchGgufModel,
  listModels,
  listSavedAdapters,
  mergeLoraAdapterToOllama,
  openProjectFolder,
  pickGgufModel,
  pickProjectFolder,
  readProjectFile,
  registerNodeOnServer,
  rollbackToCheckpoint,
  runLocalLoraTraining,
  runParallelCpuValidation,
  runProjectRuntimeSmokeTest,
  runTerminalCommand,
  saveRemoteLoraAdapter,
  searchExternalContext,
  searchProjectFiles,
  setRuntimeEngineApiKey,
  startSharingMode,
  stopSharingMode,
  subscribeTrainerEvents,
  syncAuthTokenToBackend,
  verifyRegressionTestRedBeforeFix,
  writeProjectFile,
} from '../services/tauriBridge';
import {
  filterFastSwarmWorkers,
  isFimCompletionOnlyModel,
  recommendBestAvailableModelForTask,
  resolveBestFitModelForHardware,
  selectAgentP2pRoute,
} from '../utils/modelAvailability';
import {
  getEffectiveWorkerSpeed,
  type ExecutionLatencyMode,
} from '../utils/nodeCapability';
import { isLowVramTaskCategory } from '../utils/nodeRoles';
import {
  buildGuardInterceptionEvent,
  upsertCoalescedGuardMessage,
} from '../utils/guardEvents';
import {
  buildExecutionWaves,
  selectRelevantFilesForStep,
  shouldUseFileByFileOrchestration,
} from '../utils/planOrchestrator';
import {
  annotatePlanFilesWithProfiles,
  classifyPlannedFileProfile,
} from '../utils/fileTaskProfile';
import {
  buildStageOneRedTestPrompt,
  buildTddMilestoneMessage,
  checkLockedTestWriteViolation,
  classifyStageOneTestRun,
  deriveRegressionTestTargetPath,
  shouldActivateTwoStageTdd,
} from '../utils/redBeforeFixPipeline';
import { normalizePlanPath } from '../utils/planOrchestrator';
import {
  buildEnsembleProposerSchedule,
  evaluateEnsembleCandidates,
  shouldActivateAgentEnsemble,
  type BaselineFileSnapshot,
  type EnsembleProposalInput,
} from '../utils/ensembleOracle';
import {
  buildAgentDeepReviewPrompt,
  buildAgentExecutionPrompt,
  buildAgentPlanPrompt,
  buildAgentSingleFilePrompt,
  buildAgentSystemPrompt,
  detectAmbiguousAgentRequest,
  extractRuntimesLine,
  extractSearchKeywordsForPrePlan,
  formatRecentAgentHistoryForPrompt,
  isBookPdfAssemblyRequest,
  resolveAgentFollowUpRequest,
  WEB_UI_INTENT_RE,
} from '../utils/agentPrompt';
import {
  applySurgicalEdits,
  detectElidedOrPlaceholderContent,
  detectInvalidAgentFileContent,
  detectPublicApiSignatureMutation,
  detectSymptomMaskingInBugFix,
  detectTestContractViolation,
  detectUnrequestedDependencyAddition,
  enforceBookPdfAssemblyPlan,
  enforceGreenfieldWebAppPlan,
  isBugFixRequest,
  isTestFilePath,
  parseAgentPlanResponse,
  parseAgentToolActions,
  repairRustHashMapGetAssertions,
  repairRustIntegrationTestCrateRefs,
  repairRustPrivateStructFields,
  repairRustSelfImports,
  repairRustUndeclaredStdTypes,
  resolveImportedModulePath,
  reviewStaticContent,
  sanitizeAgentCommands,
  stripDanglingCargoTargets,
  SurgicalEditBlock,
  validateFrontendProjectIntegrity,
} from '../utils/agentActions';
import {
  calculateLocalTier,
  extractCodeBlocks,
  hasUsableCodeOrText,
} from '../utils/codeExtractor';
import { buildChatResponsePolicy } from '../utils/chatIntent';
import { buildPromptWithAttachments, isVisionCapableModel } from '../utils/attachments';
import {
  buildExternalLinksWarningMessage,
  enrichPromptWithExternalLinks,
  formatExternalLinksContextBlock,
} from '../utils/externalLinks';
import {
  buildSurgicalPatchDirective,
  evaluatePromptRoute,
  isDestructiveAgentPlan,
  isReadOnlyAgentPlan,
  PreRouteChoice,
  recordPreRouteCalibration,
  TaskCategory,
} from '../utils/preRouter';
import {
  ActiveFileSnippet,
  formatActiveFileForBudget,
  prioritizeActiveFilePaths,
  StateLoopDetector,
} from '../utils/agentContextGuard';
import {
  flattenProjectFilePaths,
  resolveAtMentionsAndSearchContext,
  resolveProjectRagContext,
} from '../utils/atMentions';
import {
  clearProjectChatHistory,
  clearLastOpenedProjectPath,
  loadLastOpenedProjectPath,
  loadProjectChatHistory,
  saveLastOpenedProjectPath,
  saveProjectChatHistory,
} from '../utils/projectHistory';
import { recordDebugLog } from '../utils/debugLogger';
import {
  AGENT_PLAN_JSON_SCHEMA,
  DEFAULT_COORDINATOR_URL,
  FOREMAN_BLUEPRINT_JSON_SCHEMA,
  getPrimaryCoordinatorUrl,
  normalizeCoordinatorUrls,
  normalizePullModelUri,
  TASK_PROFILE_JSON_SCHEMA,
} from '../utils/structuredSchemas';
import {
  buildTaskProfilePrompt,
  isTaskProfileEnabled,
  parseTaskProfile,
  profileToLegacyPlan,
  validatePlanAgainstProfile,
} from '../utils/taskProfile';
import {
  formatProjectMemoryBlock,
  readPages,
  updatePagesFromSession,
} from '../utils/projectPages';
import {
  buildForemanPrompt,
  buildMicrotaskHash,
  buildMicrotaskPrompt,
  buildReassemblyPrompt,
  CompletedMicrotask,
  computeTaskHash,
  estimateMicrotaskNumCtx,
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
  theme: 'synd_ai_theme',
  deepLoopLevel: 'synd_ai_audit_mode',
  routingMode: 'synd_ai_routing_mode',
  authToken: 'synd_ai_auth_token',
  engineApiKey: 'synd_ai_engine_api_key',
  allowRemoteTraining: 'synd_ai_allow_remote_training',
  autoCollectTrainingDataset: 'synd_ai_auto_collect_dataset',
};

const DEFAULT_PUBLIC_OR_LOCAL_SERVER_URL =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SYND_SERVER_URL
    ?.trim()
    .replace(/\/+$/, '') || 'https://synd-ai-wm-01.fly.dev';

let lastAuthRecoveryAt = 0;
let isRecoveringAuth = false;
// Tracciamento della velocità di generazione live (token al secondo, finestra ~1s).
let tokenWindowStartMs = 0;
let tokenWindowCount = 0;
let lastTokenAtMs = 0;
let tokenIdleTimer: ReturnType<typeof setTimeout> | null = null;
const planRagContextCache = new Map<string, string>();
const planRouteChoiceCache = new Map<string, PreRouteChoice>();

function readStorage(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function isLocalEngineUrl(endpoint: string): boolean {
  try {
    const hostname = new URL(endpoint).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  } catch {
    return false;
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
  ollamaInstallProgress: OllamaInstallProgress | null;
  models: OllamaModel[];
  selectedModel: string;
  ollamaUrl: string;
  engineApiKey: string;
  isCheckingOllama: boolean;

  // Stato Chat & Codice
  messages: ChatMessage[];
  isGenerating: boolean;
  isCancelled: boolean;
  deepLoopLevel: DeepLoopLevel;
  routingMode: RoutingMode;
  loopProgress: LoopProgress | null;
  streamingContent: string;
  tokensPerSecond: number;
  codeBlocks: CodeBlock[];
  activeCodeBlockId: string | null;
  editableCode: string;
  chatCodeGenerationRequested: boolean;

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
  creditsTimeForCompute: number;
  creditsEarnedFromCompute: number;
  creditsSpentOnCompute: number;
  isSharing: boolean;
  isTogglingShare: boolean;
  serverUrl: string;
  serverConnected: boolean;
  leaderboard: LeaderboardEntry[];
  networkStats: NetworkStats;
  networkModels: NetworkModelInfo[];
  recentSettlements: TaskSettlement[];
  activeNetworkJobs: ActiveNetworkJob[];
  lanPeers: LanPeerInfo[];
  activeWorkerJobs: number;
  lastHeartbeat: number | null;
  lastEarnedTick: number;

  // Stato UI
  language: Language;
  theme: ThemeMode;
  isSettingsOpen: boolean;
  isDebugOpen: boolean;
  networkError: string | null;

  // Azioni
  setLanguage: (lang: Language) => void;
  setTheme: (theme: ThemeMode) => void;
  setDeepLoopLevel: (level: DeepLoopLevel) => void;
  setRoutingMode: (mode: RoutingMode) => void;
  setActiveWorkerJobs: (count: number) => void;
  stopGeneration: () => Promise<void>;
  initializeApp: () => Promise<void>;
  syncInitialRegistration: (specs: HardwareSpecs, resolvedName: string) => Promise<void>;
  recoverSharingAuth: () => Promise<void>;
  refreshOllama: (silent?: boolean) => Promise<void>;
  bootstrapOllama: () => Promise<void>;
  applyOllamaInstallProgress: (progress: OllamaInstallProgress) => void;
  refreshEngineRecommendation: () => Promise<void>;
  applyEngineInstallProgress: (progress: EngineInstallProgress) => void;
  installAndActivateRecommendedEngine: (customModelUri?: string) => Promise<void>;
  pickAndLaunchGguf: (customUri?: string) => Promise<void>;
  activateRecommendedEngine: () => void;
  cancelEngineInstall: () => Promise<void>;
  refreshLeaderboard: () => Promise<void>;
  refreshLanPeers: () => Promise<void>;
  sendPrompt: (prompt: string, attachments?: ChatAttachment[]) => Promise<void>;
  appendStreamToken: (token: string) => void;
  setActiveCodeBlock: (blockId: string) => void;
  setEditableCode: (code: string) => void;
  toggleSharingMode: (forceValue?: boolean) => Promise<void>;
  applyHeartbeatPayload: (payload: HeartbeatPayload) => void;
  applyLiveNetworkUpdate: (
    stats: NetworkStats,
    leaderboard: LeaderboardEntry[],
    networkModels?: NetworkModelInfo[],
    recentSettlements?: TaskSettlement[],
    activeJobs?: ActiveNetworkJob[]
  ) => void;
  applyActiveJobsSnapshot: (
    activeJobs: ActiveNetworkJob[],
    activeRemoteJobs?: number
  ) => void;
  upsertRequesterActiveJob: (job: ActiveNetworkJob) => void;
  incrementRequesterActiveJobChunk: (jobId: string, chunkChars: number) => void;
  removeRequesterActiveJob: (jobId: string) => void;
  setSelectedModel: (model: string) => void;
  setSettingsOpen: (open: boolean) => void;
  setDebugOpen: (open: boolean) => void;
  toggleDebugOpen: () => void;
  updateSettings: (settings: {
    nodeName: string;
    serverUrl: string;
    ollamaUrl: string;
    selectedModel: string;
    engineApiKey?: string;
  }) => Promise<void>;
  setNetworkError: (msg: string | null) => void;
  clearChat: () => void;

  // Agent Mode State & Actions
  workspaceMode: AppWorkspaceMode;
  agentPermissionMode: AgentPermissionMode;
  agentProjectOverview: ProjectOverview | null;
  agentProjectContext: ProjectContextPayload | null;
  agentOpenTabs: string[];
  agentSelectedFilePath: string | null;
  agentCursorPositions: Record<string, number>;
  agentOpenedFiles: Record<string, ProjectFileContent>;
  agentOpenedFile: ProjectFileContent | null;
  agentDiffs: AgentFileDiff[];
  agentPendingChanges: Record<string, AgentPendingChange>;
  agentMessages: AgentChatMessage[];
  agentTerminalHistory: CommandOutputResult[];
  agentIsBusy: boolean;
  agentIsRefreshing: boolean;
  agentLastRefreshedAt: number | null;
  agentStatusText: string | null;
  agentTaskSteps: AgentTaskStep[];
  agentStreamingText: string;
  ragStatus: RagIndexStatus | null;
  ragIndexing: boolean;
  ragInstallingModel: boolean;
  setWorkspaceMode: (mode: AppWorkspaceMode) => void;
  setAgentPermissionMode: (mode: AgentPermissionMode) => void;
  openAgentProject: (path?: string, silentRestore?: boolean) => Promise<void>;
  closeAgentProject: () => void;
  refreshAgentProjectTree: () => Promise<void>;
  refreshRagStatus: () => Promise<void>;
  reindexProjectRag: (force?: boolean) => Promise<void>;
  installRagEmbeddingModel: () => Promise<void>;
  selectAgentFile: (relativePath: string) => Promise<void>;
  setAgentCursorPosition: (relativePath: string, lineNumber: number) => void;
  closeAgentTab: (relativePath: string) => void;
  saveManualAgentFile: (relativePath: string, content: string) => Promise<void>;
  sendAgentPrompt: (prompt: string, attachments?: ChatAttachment[]) => Promise<void>;
  proceedAgentPlan: (planId: string) => Promise<void>;
  cancelAgentPlan: (planId: string) => void;
  acceptAgentFileChange: (path: string, editedContent?: string) => Promise<void>;
  rejectAgentFileChange: (path: string) => Promise<void>;
  acceptAllAgentChanges: (commitMessage?: string) => Promise<AcceptChangesResult | null>;
  rollbackAgentCheckpoint: () => Promise<void>;
  runAgentTerminalCommand: (command: string) => Promise<CommandOutputResult | null>;
  runInlineCodeEdit: (params: {
    filePath: string | null;
    fullContent: string;
    selectedText: string;
    startLine: number;
    endLine: number;
    instruction: string;
    languageName: string;
  }) => Promise<string>;
  stageAgentInlineChange: (params: {
    filePath: string;
    originalBaseline: string;
    nextContent: string;
    summary: string;
  }) => Promise<void>;
  clearAgentChat: () => void;

  // Fine-Tuning LoRA & QLoRA (Modulo 3)
  allowRemoteTraining: boolean;
  autoCollectTrainingDataset: boolean;
  trainerEnv: TrainerEnvironmentStatus | null;
  isCheckingTrainerEnv: boolean;
  isInstallingTrainer: boolean;
  datasetStats: DatasetStats | null;
  isTrainingLora: boolean;
  activeTrainingRequestId: string | null;
  activeTrainingJobId: string | null;
  trainingProgress: TrainingProgressEvent | null;
  trainingLogs: string[];
  trainingError: string | null;
  savedAdapters: SavedLoraAdapter[];
  setAllowRemoteTraining: (enabled: boolean) => void;
  setAutoCollectTrainingDataset: (enabled: boolean) => void;
  refreshTrainerEnvironment: () => Promise<void>;
  setupTrainerDependencies: () => Promise<void>;
  refreshTrainingDatasetStats: () => Promise<void>;
  importTrainingDatasetJsonl: (jsonl: string) => Promise<void>;
  refreshSavedAdapters: () => Promise<void>;
  startLoraTraining: (params: {
    target: TrainingTargetMode;
    baseModelHf: string;
    ollamaModelName: string;
    method: TrainingMethod;
    epochs: number;
    loraRank: number;
    learningRate: number;
    maxSeqLen: number;
    hfToken?: string;
  }) => Promise<void>;
  cancelActiveLoraTraining: () => Promise<void>;
  mergeSavedAdapterToOllama: (params: {
    adapterName: string;
    baseModelHf: string;
    ollamaModelName: string;
    hfToken?: string;
  }) => Promise<void>;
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

function resolveLocalBestFitModel(
  models: OllamaModel[],
  hardwareSpecs: HardwareSpecs | null,
  preferredModel: string,
  requireVision = false,
  taskCategory: TaskCategory = 'coding',
  executionMode: ExecutionLatencyMode = 'interactive'
): string {
  if (requireVision) {
    const localVision = models.find((m) => isVisionCapableModel(m.name));
    if (localVision) return localVision.name;
  }
  const bestFit = resolveBestFitModelForHardware({
    installedModels: models.map((m) => m.name),
    gpuVramGb: hardwareSpecs?.gpuVramGb || 0,
    ramGb: hardwareSpecs?.ramGb || 0,
    preferredModel,
    taskCategory,
    executionMode,
  });
  return bestFit || models[0]?.name || preferredModel;
}

const TASK_CATEGORY_LABELS: Record<TaskCategory, { it: string; en: string }> = {
  book_document: { it: 'Libro / Testo lungo', en: 'Book / Long-form writing' },
  coding: { it: 'Coding', en: 'Coding' },
  analysis: { it: 'Analisi / Docs', en: 'Analysis / Docs' },
  conversation: { it: 'Chat', en: 'Chat' },
  greeting: { it: 'Saluto', en: 'Greeting' },
  lint: { it: 'Lint / Verifica', en: 'Lint / Check' },
  test_gen: { it: 'Test unitari', en: 'Unit tests' },
  embedding: { it: 'Chunking / Embedding', en: 'Chunking / Embedding' },
};

function buildTaskModelSuggestionMessage(params: {
  taskCategory: TaskCategory;
  selectedModel: string;
  models: OllamaModel[];
  leaderboard: LeaderboardEntry[];
  nodeId: string | null;
  routingMode: RoutingMode;
  hardwareSpecs: HardwareSpecs | null;
  language: Language;
  recentContents: string[];
  executionMode?: ExecutionLatencyMode;
}): string | null {
  const {
    taskCategory,
    selectedModel,
    models,
    leaderboard,
    nodeId,
    routingMode,
    hardwareSpecs,
    language,
    recentContents,
    executionMode = 'interactive',
  } = params;
  if (taskCategory === 'greeting') return null;

  const remoteModels = leaderboard
    .filter(
      (w) =>
        w.nodeId !== nodeId &&
        w.isOnline &&
        w.isSharing &&
        w.workerReady &&
        (w.models || []).length > 0
    )
    .flatMap((w) => w.models || []);

  const rec = recommendBestAvailableModelForTask({
    taskCategory,
    installedModels: models.map((m) => m.name),
    remoteModels,
    selectedModel,
    gpuVramGb: hardwareSpecs?.gpuVramGb || 0,
    ramGb: hardwareSpecs?.ramGb || 0,
    allowRemote: routingMode !== 'local',
    executionMode,
  });
  if (!rec.recommendedModel) return null;

  const taskLabel = TASK_CATEGORY_LABELS[taskCategory][language];
  const sourceLabel =
    rec.source === 'network'
      ? language === 'en'
        ? 'online worker'
        : 'rete P2P'
      : language === 'en'
        ? 'local'
        : 'locale';
  const msg =
    language === 'en'
      ? `💡 Recommended model for **${taskLabel}**: \`${rec.recommendedModel}\` (${sourceLabel}) is a stronger fit than \`${selectedModel}\` — you can select it in the model dropdown above.`
      : `💡 Modello consigliato per **${taskLabel}**: \`${rec.recommendedModel}\` (${sourceLabel}) è molto più adatto di \`${selectedModel}\` — puoi selezionarlo dal menu in alto.`;

  if (recentContents.slice(-4).some((c) => c.includes(rec.recommendedModel!))) {
    return null;
  }
  return msg;
}

function mergeActiveNetworkJobs(
  existing: ActiveNetworkJob[],
  incoming: ActiveNetworkJob[]
): ActiveNetworkJob[] {
  const byId = new Map(existing.map((job) => [job.jobId, job]));
  return incoming.map((serverJob) => {
    const prev = byId.get(serverJob.jobId);
    if (!prev) return serverJob;
    return {
      ...serverJob,
      startedAt: Math.min(prev.startedAt, serverJob.startedAt),
      chunksReceived: Math.max(prev.chunksReceived || 0, serverJob.chunksReceived || 0),
      charsReceived: Math.max(prev.charsReceived || 0, serverJob.charsReceived || 0),
      lastChunkAt: Math.max(prev.lastChunkAt || 0, serverJob.lastChunkAt || 0) || null,
    };
  });
}

async function dispatchRemoteWithRetry(params: {
  sessionId: string;
  requesterNodeId: string;
  authToken: string | null;
  prompt: string;
  model: string;
  language: Language;
  systemOverride?: string;
  temperature: number;
  repeatPenalty?: number;
  repeatLastN?: number;
  jsonSchema?: Record<string, unknown>;
  maxTokens: number;
  numCtx?: number;
  images?: string[];
  phase: 'draft' | 'audit' | 'refine' | 'synthesize';
  initialExcludeIds?: string[];
  hasAlternativeWorker: boolean;
  modelStrategy?: 'exact' | 'best-fit';
  taskCategory?: TaskCategory;
  executionMode?: ExecutionLatencyMode;
  emitStream: boolean;
  onAssigned?: (info: {
    workerNodeId: string;
    workerName: string;
    workerTier: NodeTier;
    workerTflops: number;
    model: string;
    e2eEncrypted: boolean;
  }) => void;
  onChunk?: (token: string) => void;
}) {
  let assignedWorkerId: string | null = null;
  const excludeIds = [...(params.initialExcludeIds || [])];

  try {
    return await syndNetworkClient.dispatchRemoteTask({
      sessionId: params.sessionId,
      requesterNodeId: params.requesterNodeId,
      authToken: params.authToken,
      prompt: params.prompt,
      model: params.model,
      language: params.language,
      systemOverride: params.systemOverride,
      temperature: params.temperature,
      repeatPenalty: params.repeatPenalty,
      repeatLastN: params.repeatLastN,
      jsonSchema: params.jsonSchema,
      maxTokens: params.maxTokens,
      numCtx: params.numCtx,
      phase: params.phase,
      excludeNodeIds: excludeIds,
      modelStrategy: params.modelStrategy,
      taskCategory: params.taskCategory,
      executionMode: params.executionMode,
      emitStream: params.emitStream,
      images: params.images,
      onAssigned: (info) => {
        assignedWorkerId = info.workerNodeId;
        params.onAssigned?.(info);
      },
      onChunk: params.onChunk,
    });
  } catch (firstErr) {
    if (!params.hasAlternativeWorker || !assignedWorkerId) {
      throw firstErr;
    }
    if (!excludeIds.includes(assignedWorkerId)) {
      excludeIds.push(assignedWorkerId);
    }
    return syndNetworkClient.dispatchRemoteTask({
      sessionId: `${params.sessionId}-retry`,
      requesterNodeId: params.requesterNodeId,
      authToken: params.authToken,
      prompt: params.prompt,
      model: params.model,
      language: params.language,
      systemOverride: params.systemOverride,
      temperature: params.temperature,
      repeatPenalty: params.repeatPenalty,
      repeatLastN: params.repeatLastN,
      jsonSchema: params.jsonSchema,
      maxTokens: params.maxTokens,
      numCtx: params.numCtx,
      phase: params.phase,
      excludeNodeIds: excludeIds,
      modelStrategy: params.modelStrategy,
      taskCategory: params.taskCategory,
      executionMode: params.executionMode,
      emitStream: params.emitStream,
      images: params.images,
      onAssigned: params.onAssigned,
      onChunk: params.onChunk,
    });
  }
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

function readInitialTheme(): ThemeMode {
  const saved = readStorage(STORAGE_KEYS.theme, 'dark');
  return saved === 'light' ? 'light' : 'dark';
}

export function applyThemeToDocument(theme: ThemeMode) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.classList.toggle('dark', theme === 'dark');
  root.classList.toggle('light', theme === 'light');
}

function readInitialDeepLoop(): DeepLoopLevel {
  const saved = readStorage(STORAGE_KEYS.deepLoopLevel, 'off');
  if (saved === 'off' || saved === 'eco' || saved === 'max') return saved;
  return 'off';
}

function readInitialRoutingMode(): RoutingMode {
  const saved = readStorage(STORAGE_KEYS.routingMode, 'auto');
  if (saved === 'local' || saved === 'auto' || saved === 'network' || saved === 'swarm') {
    return saved;
  }
  return 'auto';
}

const initialLanguage = readInitialLanguage();
const initialTheme = readInitialTheme();
const initialDeepLoop = readInitialDeepLoop();
const initialRoutingMode = readInitialRoutingMode();
const initialEngineApiKey = readStorage(STORAGE_KEYS.engineApiKey, '');
setRuntimeEngineApiKey(initialEngineApiKey);
applyThemeToDocument(initialTheme);

export const useAppStore = create<AppStoreState>((set, get) => ({
  ollamaStatus: {
    running: false,
    version: null,
    endpoint: readStorage(STORAGE_KEYS.ollamaUrl, 'http://localhost:11434'),
    error: null,
  },
  ollamaInstallProgress: null,
  models: [],
  selectedModel: readStorage(STORAGE_KEYS.selectedModel, 'codellama:7b'),
  ollamaUrl: readStorage(STORAGE_KEYS.ollamaUrl, 'http://localhost:11434'),
  engineApiKey: initialEngineApiKey,
  isCheckingOllama: false,

  messages: [createWelcomeMessage(initialLanguage)],
  isGenerating: false,
  isCancelled: false,
  deepLoopLevel: initialDeepLoop,
  routingMode: initialRoutingMode,
  loopProgress: null,
  streamingContent: '',
  tokensPerSecond: 0,
  codeBlocks: [],
  activeCodeBlockId: null,
  editableCode: '',
  chatCodeGenerationRequested: false,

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
  creditsTimeForCompute: 0,
  creditsEarnedFromCompute: 0,
  creditsSpentOnCompute: 0,
  isSharing: false,
  isTogglingShare: false,
  serverUrl: readStorage(STORAGE_KEYS.serverUrl, DEFAULT_PUBLIC_OR_LOCAL_SERVER_URL),
  serverConnected: false,
  leaderboard: [],
  networkStats: EMPTY_NETWORK_STATS,
  networkModels: [],
  recentSettlements: [],
  activeNetworkJobs: [],
  lanPeers: [],
  activeWorkerJobs: 0,
  lastHeartbeat: null,
  lastEarnedTick: 0,

  language: initialLanguage,
  theme: initialTheme,
  isSettingsOpen: false,
  isDebugOpen: false,
  networkError: null,

  workspaceMode: 'agent',
  agentPermissionMode: 'semi-auto',
  agentProjectOverview: null,
  agentProjectContext: null,
  agentOpenTabs: [],
  agentSelectedFilePath: null,
  agentCursorPositions: {},
  agentOpenedFiles: {},
  agentOpenedFile: null,
  agentDiffs: [],
  agentPendingChanges: {},
  agentMessages: [],
  agentTerminalHistory: [],
  agentIsBusy: false,
  agentIsRefreshing: false,
  agentLastRefreshedAt: null,
  agentStatusText: null,
  agentTaskSteps: [],
  agentStreamingText: '',
  ragStatus: null,
  ragIndexing: false,
  ragInstallingModel: false,
  allowRemoteTraining: readStorage(STORAGE_KEYS.allowRemoteTraining, 'false') === 'true',
  autoCollectTrainingDataset:
    readStorage(STORAGE_KEYS.autoCollectTrainingDataset, 'true') !== 'false',
  trainerEnv: null,
  isCheckingTrainerEnv: false,
  isInstallingTrainer: false,
  datasetStats: null,
  isTrainingLora: false,
  activeTrainingRequestId: null,
  activeTrainingJobId: null,
  trainingProgress: null,
  trainingLogs: [],
  trainingError: null,
  savedAdapters: [],

  setLanguage: (lang: Language) => {
    writeStorage(STORAGE_KEYS.language, lang);
    set((state) => ({
      language: lang,
      messages: state.messages.map((m) =>
        m.id === 'welcome-msg' ? { ...m, content: TRANSLATIONS[lang].chat.welcomeMessage } : m
      ),
    }));
  },

  setTheme: (theme: ThemeMode) => {
    writeStorage(STORAGE_KEYS.theme, theme);
    applyThemeToDocument(theme);
    set({ theme });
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
    set({
      isCancelled: true,
      agentIsBusy: false,
      agentStatusText: null,
      agentTaskSteps: [],
      agentStreamingText: '',
    });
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

    // Sharing Mode è attiva per ogni sessione; l'utente può disattivarla fino al prossimo avvio.
    if (!get().isSharing && get().serverConnected && get().nodeId) {
      await get().toggleSharingMode(true).catch(() => {});
    }

    if (!get().ollamaStatus.running && isLocalEngineUrl(get().ollamaUrl)) {
      await get().bootstrapOllama();
    }

    if (isTauriRuntime() && !get().agentProjectOverview) {
      const lastProject = loadLastOpenedProjectPath();
      if (lastProject) {
        await get().openAgentProject(lastProject, true).catch(() => {});
      }
    }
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

  applyOllamaInstallProgress: (progress: OllamaInstallProgress) => {
    set({ ollamaInstallProgress: progress });
  },

  bootstrapOllama: async () => {
    const currentProgress = get().ollamaInstallProgress;
    if (
      !isTauriRuntime() ||
      get().ollamaStatus.running ||
      !isLocalEngineUrl(get().ollamaUrl) ||
      (currentProgress && currentProgress.stage !== 'error' && currentProgress.stage !== 'waiting')
    ) {
      return;
    }

    set({
      ollamaInstallProgress: {
        stage: 'preparing',
        completedBytes: 0,
        totalBytes: 0,
        percent: 0,
      },
    });

    try {
      await installOllama();
      await get().refreshOllama();
      if (!get().ollamaStatus.running) {
        set((state) => ({
          ollamaInstallProgress: state.ollamaInstallProgress
            ? { ...state.ollamaInstallProgress, stage: 'waiting' }
            : null,
        }));
      }
    } catch (err) {
      const message = extractErrorMessage(err, 'Installazione di Ollama non riuscita.');
      set({
        ollamaInstallProgress: {
          stage: 'error',
          completedBytes: 0,
          totalBytes: 0,
          percent: 0,
        },
        networkError: message,
      });
    }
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

  installAndActivateRecommendedEngine: async (customModelUri?: string) => {
    if (get().isInstallingEngine) return;
    const { ollamaUrl, engineRecommendation } = get();
    const rec = engineRecommendation || (await getEngineRecommendation(get().hardwareSpecs));
    const normalizedCustom =
      typeof customModelUri === 'string' ? normalizePullModelUri(customModelUri) : '';
    const requestedModel = normalizedCustom || rec.modelId;

    set({
      engineRecommendation: rec,
      isInstallingEngine: true,
      engineInstallError: null,
      engineInstallProgress: {
        modelId: requestedModel,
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
        modelName: requestedModel,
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

  pickAndLaunchGguf: async (customUri?: string) => {
    if (get().isInstallingEngine) return;
    const trimmedCustom = typeof customUri === 'string' ? customUri.trim() : '';
    const targetUri = trimmedCustom || (await pickGgufModel());
    if (!targetUri) return;

    const shortLabel = targetUri.split('/').pop() || targetUri;
    set({
      isInstallingEngine: true,
      engineInstallError: null,
      engineInstallProgress: {
        modelId: shortLabel,
        status: 'starting llama-server',
        completedBytes: 0,
        totalBytes: 0,
        percent: 0,
        speedMbps: 0,
        done: false,
      },
    });

    try {
      const launched = await launchGgufModel(targetUri);
      writeStorage(STORAGE_KEYS.ollamaUrl, launched.endpoint);
      set({ ollamaUrl: launched.endpoint });
      await get().refreshOllama();
      get().setSelectedModel(launched.modelId);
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
            : 'Errore durante l avvio diretto di llama-server con il modello GGUF.';
      set({
        isInstallingEngine: false,
        engineInstallError: msg,
      });
    }
  },

  // Helper interno per registrare il nodo sul server all'avvio e caricare i crediti salvati
  syncInitialRegistration: async (specs: HardwareSpecs, resolvedName: string) => {
    const { serverUrl, nodeId } = get();
    const effectiveCoordinatorUrl =
      syndNetworkClient.getActiveServerUrl() || getPrimaryCoordinatorUrl(serverUrl, DEFAULT_COORDINATOR_URL);
    const registerWithId = async (targetNodeId: string | null) => {
      const signedAuth = await signRegisterRequest(targetNodeId);
      const reg = await registerNodeOnServer(
        effectiveCoordinatorUrl,
        specs,
        resolvedName,
        targetNodeId,
        signedAuth
      );
      writeStorage(STORAGE_KEYS.nodeId, reg.nodeId);
      const nextToken = reg.authToken ?? get().authToken ?? null;
      if (reg.authToken) {
        writeStorage(STORAGE_KEYS.authToken, reg.authToken);
      }
      if (nextToken) {
        try {
          await syncAuthTokenToBackend(nextToken);
        } catch (syncErr) {
          const syncMsg = extractErrorMessage(
            syncErr,
            'Errore sincronizzazione token con il backend Rust.'
          );
          writeStorage(STORAGE_KEYS.authToken, null);
          set({
            nodeId: reg.nodeId,
            authToken: null,
            verifiedIdentity: false,
            isSharing: false,
            serverConnected: false,
            networkError: syncMsg,
          });
          throw syncErr;
        }
      }
      set({
        nodeId: reg.nodeId,
        authToken: nextToken,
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
    } catch (err) {
      // Se il vecchio nodeId apparteneva a un altro server o non e' piu' valido, ritenta come nuovo nodo
      if (nodeId) {
        try {
          writeStorage(STORAGE_KEYS.nodeId, null);
          writeStorage(STORAGE_KEYS.authToken, null);
          await syncAuthTokenToBackend(null).catch(() => {});
          set({ nodeId: null, authToken: null, verifiedIdentity: false, isSharing: false });
          await registerWithId(null);
          return;
        } catch {
          // Cade sul fallback serverConnected: false
        }
      }
      const errMsg = extractErrorMessage(err, '');
      set({
        serverConnected: false,
        ...(errMsg ? { networkError: errMsg } : {}),
      });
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
      let status = await checkOllamaStatus(ollamaUrl);
      if (!status.running) {
        const now = Date.now();
        const prevAutoStart =
          typeof globalThis !== 'undefined'
            ? Number((globalThis as Record<string, unknown>).__syndLastOllamaAutoStartAt || 0)
            : 0;
        if (now - prevAutoStart >= 60_000) {
          if (typeof globalThis !== 'undefined') {
            (globalThis as Record<string, unknown>).__syndLastOllamaAutoStartAt = now;
          }
          status = await ensureOllamaRunning(ollamaUrl).catch(() => status);
        }
      }
      if (status.running) {
        const availableModels = await listModels(ollamaUrl).catch(() => []);
        set({ ollamaInstallProgress: null });
        if (silent) {
          const prevSig = prevModels.map((m) => m.name).sort().join('\n');
          const nextSig = availableModels.map((m) => m.name).sort().join('\n');
          if (status.running !== prevStatus.running || prevSig !== nextSig) {
            set({
              ollamaStatus: status,
              models: availableModels,
              ollamaInstallProgress: null,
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
          ollamaInstallProgress: null,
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
    const effectiveCoordinatorUrl =
      syndNetworkClient.getActiveServerUrl() || getPrimaryCoordinatorUrl(serverUrl, DEFAULT_COORDINATOR_URL);
    try {
      const data = await fetchLeaderboardFromServer(effectiveCoordinatorUrl);
      const selfEntry = nodeId ? data.leaderboard.find((n) => n.nodeId === nodeId) : undefined;

      set((state) => ({
        leaderboard: data.leaderboard,
        networkStats: data.stats,
        networkModels: data.networkModels ?? state.networkModels,
        recentSettlements: data.recentSettlements ?? state.recentSettlements,
        activeNetworkJobs: data.activeJobs
          ? mergeActiveNetworkJobs(state.activeNetworkJobs, data.activeJobs)
          : state.activeNetworkJobs,
        serverConnected: true,
        networkError: null,
        credits: selfEntry ? selfEntry.credits : state.credits,
        creditsTimeForCompute:
          selfEntry?.creditsTimeForCompute ?? state.creditsTimeForCompute,
        creditsEarnedFromCompute:
          selfEntry?.creditsEarnedFromCompute ?? state.creditsEarnedFromCompute,
        creditsSpentOnCompute:
          selfEntry?.creditsSpentOnCompute ?? state.creditsSpentOnCompute,
        tier: selfEntry ? selfEntry.tier : state.tier,
      }));
    } catch {
      set({ serverConnected: false });
    }
    void get().refreshLanPeers();
  },

  refreshLanPeers: async () => {
    if (!isTauriRuntime()) return;
    const state = get();
    try {
      const peers = await (state.nodeId
        ? announceLanBeacon({
            nodeId: state.nodeId,
            alias: state.nodeName || state.hardwareSpecs?.nodeLabel || 'Node',
            tier: state.tier,
            ramGb: state.hardwareSpecs?.ramGb ?? 0,
            gpuVramGb: state.hardwareSpecs?.gpuVramGb ?? 0,
            estimatedTflops: state.hardwareSpecs?.estimatedTotalTflops ?? 0,
            isSharing: state.isSharing,
            workerReady: state.isSharing && state.ollamaStatus.running,
            engineBackend: state.ollamaStatus.backend || 'ollama',
            models: state.models.slice(0, 12).map((m) => m.name),
            coordinatorPort: null,
          })
        : getLanPeers());
      const coordinatorUrls = peers
        .map((p) => p.coordinatorUrl)
        .filter((u): u is string => typeof u === 'string' && u.length > 0);
      if (coordinatorUrls.length > 0) {
        syndNetworkClient.mergeCoordinatorUrls(coordinatorUrls);
      }
      set({ lanPeers: peers });
    } catch {
      // Discovery LAN best-effort senza blocchi
    }
  },

  appendStreamToken: (token: string) => {
    // Velocità live: conta i token e calcola la media su una finestra scorrevole (~0.8s).
    const now = Date.now();
    if (tokenWindowStartMs === 0 || now - lastTokenAtMs > 1500) {
      tokenWindowStartMs = now;
      tokenWindowCount = 0;
    }
    tokenWindowCount += 1;
    lastTokenAtMs = now;
    let ratePatch: { tokensPerSecond: number } | null = null;
    const elapsedMs = now - tokenWindowStartMs;
    if (elapsedMs >= 800) {
      ratePatch = { tokensPerSecond: Number(((tokenWindowCount / elapsedMs) * 1000).toFixed(1)) };
      tokenWindowStartMs = now;
      tokenWindowCount = 0;
    }
    if (tokenIdleTimer) clearTimeout(tokenIdleTimer);
    tokenIdleTimer = setTimeout(() => {
      tokenWindowStartMs = 0;
      tokenWindowCount = 0;
      set({ tokensPerSecond: 0 });
    }, 1500);

    set((state) => {
      const base = ratePatch ?? {};
      if (state.workspaceMode === 'agent' && state.agentIsBusy) {
        return {
          ...base,
          agentStreamingText: state.agentStreamingText + token,
        };
      }
      const nextStreaming = state.streamingContent + token;
      if (!state.chatCodeGenerationRequested) {
        return { ...base, streamingContent: nextStreaming };
      }
      const extracted = extractCodeBlocks(nextStreaming, 'streaming');
      const latestBlock = extracted[extracted.length - 1];

      return {
        ...base,
        streamingContent: nextStreaming,
        codeBlocks: extracted.length > 0 ? extracted : state.codeBlocks,
        activeCodeBlockId: latestBlock ? latestBlock.id : state.activeCodeBlockId,
        editableCode: latestBlock ? latestBlock.code : state.editableCode,
      };
    });
  },

  sendPrompt: async (prompt: string, attachments: ChatAttachment[] = []) => {
    const rawTrimmed = prompt.trim();
    if ((!rawTrimmed && attachments.length === 0) || get().isGenerating) return;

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
      leaderboard,
    } = get();

    const trimmed =
      rawTrimmed ||
      (language === 'en'
        ? 'Analyze the attached files and images carefully.'
        : 'Analizza attentamente i file e le immagini allegate.');
    let { promptForModel, images } = buildPromptWithAttachments(trimmed, attachments);
    const hasImages = images.length > 0;
    const chatRoute = evaluatePromptRoute({
      prompt: trimmed,
      hasAttachments: attachments.length > 0,
      hasImages,
      deepLoopLevel,
      mode: 'chat',
    });
    const codeGenerationRequested = chatRoute.shouldGenerateCode;
    const chatResponsePolicy = codeGenerationRequested
      ? undefined
      : buildChatResponsePolicy(language);
    if (chatResponsePolicy) {
      promptForModel = `${chatResponsePolicy}\n\n${promptForModel}`;
    }
    recordDebugLog({
      level: 'info',
      source: 'PreRouter',
      message: `chat choice=${chatRoute.choice} task=${chatRoute.taskCategory} temp=${chatRoute.samplingProfile.temperature} rep=${chatRoute.samplingProfile.repeatPenalty}/${chatRoute.samplingProfile.repeatLastN} score=${chatRoute.complexityScore} tier=${chatRoute.preferredModelTier} numCtx=${chatRoute.recommendedNumCtx} maxTokens=${chatRoute.recommendedMaxTokens} conf=${chatRoute.confidence.toFixed(2)}`,
    });
    const effectiveChatNumCtx = Math.max(
      chatRoute.recommendedNumCtx,
      promptForModel.length > 8000 ? 8192 : promptForModel.length > 3500 ? 4096 : 2048
    );

    const localVisionModel = models.find((m) => isVisionCapableModel(m.name))?.name || null;
    const visionRemoteWorkers = leaderboard.filter(
      (w) =>
        w.nodeId !== nodeId &&
        w.isOnline &&
        w.isSharing &&
        w.workerReady &&
        (w.models || []).some((m) => isVisionCapableModel(m))
    );
    const remoteVisionWorker = visionRemoteWorkers[0];
    const remoteVisionModel =
      remoteVisionWorker?.models?.find((m) => isVisionCapableModel(m)) || null;

    const effectiveSelectedModel =
      hasImages && !isVisionCapableModel(selectedModel)
        ? localVisionModel || remoteVisionModel || selectedModel
        : selectedModel;
    const chatModelAdvice = !hasImages
      ? buildTaskModelSuggestionMessage({
          taskCategory: chatRoute.taskCategory,
          selectedModel: effectiveSelectedModel,
          models,
          leaderboard,
          nodeId,
          routingMode,
          hardwareSpecs: get().hardwareSpecs,
          language,
          recentContents: get().messages.map((m) => m.content),
        })
      : null;

    const buildNoVisionError = () =>
      new Error(
        language === 'en'
          ? `No vision model available for this image: '${selectedModel}' is text-only. Pull a local vision model (e.g. \`ollama pull qwen3.5:4b\` or \`gemma4\`) or switch to Auto/Net with an online vision node.`
          : `Nessun modello vision disponibile per analizzare l'immagine: '${selectedModel}' supporta solo testo. Installa un modello multimodale (es. \`ollama pull qwen3.5:4b\` o \`gemma4\`) oppure passa a Auto/Rete con un nodo vision online.`
      );

    if (
      hasImages &&
      !localVisionModel &&
      (routingMode === 'local' ||
        (routingMode === 'auto' && !remoteVisionWorker) ||
        ((routingMode === 'network' || routingMode === 'swarm') && !remoteVisionWorker))
    ) {
      const visionMsg = buildNoVisionError().message;
      set((state) => ({
        messages: [
          ...state.messages,
          {
            id: `user-${Date.now()}`,
            role: 'user',
            content: trimmed,
            timestamp: Date.now(),
            attachments: attachments.length > 0 ? attachments : undefined,
          },
          {
            id: `ai-err-${Date.now() + 1}`,
            role: 'assistant',
            content: visionMsg,
            timestamp: Date.now(),
            isError: true,
          },
        ],
      }));
      return;
    }

    const maxPasses = chatRoute.recommendedMaxPasses;
    const maxAuditCycles = chatRoute.recommendedMaxAuditCycles;
    const startedAt = performance.now();
    const sessionId = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const localModelAvailable =
      ollamaStatus.running && hasLocalModelInstalled(models, effectiveSelectedModel);
    const localSelfEntry = leaderboard.find((w) => w.nodeId === nodeId);
    const localChatSpeed = localSelfEntry
      ? getEffectiveWorkerSpeed(localSelfEntry)
      : Math.max(0.5, (get().hardwareSpecs?.estimatedTotalTflops || 0) * 6);
    const usableRemoteChatWorkers = leaderboard.filter(
      (w) =>
        w.nodeId !== nodeId &&
        w.isOnline &&
        w.isSharing &&
        w.workerReady &&
        (w.models || []).some(
          (m) => isFimCompletionOnlyModel(effectiveSelectedModel) || !isFimCompletionOnlyModel(m)
        )
    );
    const hasViableRemoteChatWorker = usableRemoteChatWorkers.some(
      (w) => w.tier !== 'C' || getEffectiveWorkerSpeed(w) >= Math.max(2.5, localChatSpeed * 0.8)
    );
    const shouldUseSwarm = routingMode === 'swarm';
    const canFallbackNetworkToLocal =
      routingMode === 'network' &&
      localModelAvailable &&
      !hasViableRemoteChatWorker &&
      (!hasImages || Boolean(localVisionModel));
    if (canFallbackNetworkToLocal) {
      recordDebugLog({
        level: 'info',
        source: 'P2P Routing',
        message: 'Nessun worker remoto Tier S/A/B pronto (eventuali Tier B online hanno WS/Ollama non pronto): esecuzione in locale.',
      });
    }
    const shouldUseNetwork =
      (routingMode === 'network' && !canFallbackNetworkToLocal) ||
      (routingMode === 'auto' &&
        (!localModelAvailable || (hasImages && !localVisionModel && Boolean(remoteVisionModel))));

    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: trimmed,
      timestamp: Date.now(),
      attachments: attachments.length > 0 ? attachments : undefined,
    };

    set((state) => ({
      messages: [
        ...state.messages,
        userMessage,
        ...(chatModelAdvice
          ? [
              {
                id: `model-advice-${Date.now()}`,
                role: 'system' as const,
                content: chatModelAdvice,
                timestamp: Date.now(),
              },
            ]
          : []),
      ],
      isGenerating: true,
      isCancelled: false,
      streamingContent: '',
      chatCodeGenerationRequested: codeGenerationRequested,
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
    let resolvedModelName = effectiveSelectedModel;

    const detectedExplicitUrls = chatRoute.explicitUrls;

    if (chatRoute.shouldFetchWeb) {
      const linkResult = await enrichPromptWithExternalLinks(
        trimmed,
        promptForModel,
        language
      );
      promptForModel = linkResult.enrichedPrompt;
      const linkWarn = buildExternalLinksWarningMessage(linkResult.fetchedLinks, language);
      if (linkWarn) {
        set((state) => ({
          messages: [
            ...state.messages,
            {
              id: `link-warn-${Date.now()}`,
              role: 'system',
              content: linkWarn,
              timestamp: Date.now(),
            },
          ],
        }));
      }
      if (get().isCancelled) {
        set({ isGenerating: false, loopProgress: null });
        return;
      }

      // Evita che modelli piccoli (es. 0.8B) inventino da zero contenuti di siti inesistenti o irraggiungibili
      // quando tutti gli URL espliciti/domini richiesti hanno fallito il fetch in una richiesta informativa di chat.
      const allRequestedUrlsFailed =
        detectedExplicitUrls.length > 0 &&
        linkResult.fetchedLinks.length > 0 &&
        linkResult.fetchedLinks.every((item) => !item.ok);

      if (allRequestedUrlsFailed && !codeGenerationRequested && !hasImages) {
        const failureLines = linkResult.fetchedLinks
          .map((item) => `- \`${item.url}\`: ${item.error || (language === 'en' ? 'unreachable' : 'irraggiungibile')}`)
          .join('\n');
        const honestReply =
          language === 'en'
            ? `I could not analyze the requested site because fetching failed:\n\n${failureLines}\n\nPlease check that the domain exists and is reachable (or paste the text/content directly).`
            : `Non posso analizzare il sito richiesto perché la lettura HTTP non è riuscita:\n\n${failureLines}\n\nVerifica che il dominio esista e sia raggiungibile (oppure incolla qui il testo della pagina), così evito di inventare informazioni non verificate.`;
        const aiMessage: ChatMessage = {
          id: `ai-${Date.now()}`,
          role: 'assistant',
          content: honestReply,
          timestamp: Date.now(),
        };
        set((state) => ({
          messages: [...state.messages, aiMessage],
          isGenerating: false,
          isCancelled: false,
          loopProgress: null,
          streamingContent: '',
        }));
        return;
      }
    }

    // Modalita' Catena di Montaggio (Swarm Dinamico):
    // 1. Hash SHA-256 + Capofficina (Blueprint + Contratto Condiviso)
    // 2. Micro-task paralleli su worker live (con riassegnazione automatica su caduta) o fallback locale
    // 3. Ricomposizione finale sul nodo richiedente
    if (shouldUseSwarm) {
      try {
        const { tier: localTier, hardwareSpecs } = get();
        // In Best-Fit per nodo passiamo la preferenza originale dell'utente (o modello vision se ci sono immagini):
        // ogni worker sceglie il match esatto (se sicuro in VRAM) oppure il miglior modello instruct disponibile.
        const swarmModel = effectiveSelectedModel;
        // Con Best-Fit per nodo tutti i worker pronti con almeno un modello partecipano allo Swarm
        const readyRemoteWorkers = leaderboard
          .filter(
            (entry) =>
              entry.nodeId !== nodeId &&
              entry.isOnline &&
              entry.isSharing &&
              entry.workerReady &&
              (entry.models || []).some(
                (m) => isFimCompletionOnlyModel(effectiveSelectedModel) || !isFimCompletionOnlyModel(m)
              )
          )
          .sort((a, b) => getEffectiveWorkerSpeed(b) - getEffectiveWorkerSpeed(a));
        const remoteWorkerCount = readyRemoteWorkers.length;
        const canRunLocalOllama = ollamaStatus.running && models.length > 0;
        const localVramGb = hardwareSpecs?.gpuVramGb || 0;
        const localInstalledNames = models.map((m) => m.name);
        const localBestFitModel =
          resolveBestFitModelForHardware({
            installedModels: localInstalledNames,
            gpuVramGb: localVramGb,
            preferredModel: selectedModel,
          }) ||
          (localModelAvailable
            ? selectedModel
            : hasLocalModelInstalled(models, swarmModel)
              ? swarmModel
              : models[0]?.name || selectedModel);
        const localPlannerModel = localBestFitModel;

        if (remoteWorkerCount === 0 && !canRunLocalOllama) {
          throw new Error(
            language === 'en'
              ? `No local Ollama model or live SYND worker available for '${swarmModel}'.`
              : `Nessun modello Ollama locale né worker SYND live disponibile per '${swarmModel}'.`
          );
        }

        if (remoteWorkerCount > 0 && !nodeId) {
          throw new Error(
            language === 'en'
              ? 'Node is not registered on the SYND coordinator yet.'
              : 'Nodo non ancora registrato sul coordinatore SYND.'
          );
        }

        const { shortHash: taskHash, fullHash } = await computeTaskHash(
          trimmed,
          selectedModel
        );

        const selfEntry = nodeId
          ? leaderboard.find((entry) => entry.nodeId === nodeId)
          : undefined;
        const localTflops = hardwareSpecs?.estimatedTotalTflops || 0;
        const rawLocalSpeed = selfEntry
          ? getEffectiveWorkerSpeed(selfEntry)
          : Math.max(0.5, localTflops * 6);
        const localEffectiveSpeed = ollamaStatus.cpuOffloadActive
          ? Math.max(0.5, rawLocalSpeed * 0.5)
          : rawLocalSpeed;

        const fastRemoteWorkers = readyRemoteWorkers
          .filter((worker) => getEffectiveWorkerSpeed(worker) >= localEffectiveSpeed)
          .sort((a, b) => getEffectiveWorkerSpeed(b) - getEffectiveWorkerSpeed(a));
        const fastRemoteWorkerCount = fastRemoteWorkers.length;
        const bestFastRemoteSpeed = fastRemoteWorkers[0]
          ? getEffectiveWorkerSpeed(fastRemoteWorkers[0])
          : 0;
        const localCompetitiveForSwarm = canRunLocalOllama;
        const viableFastRemoteCount = fastRemoteWorkerCount;

        const preferFastRemotePlanner =
          fastRemoteWorkerCount > 0 &&
          Boolean(nodeId) &&
          (!canRunLocalOllama || bestFastRemoteSpeed >= Math.max(localEffectiveSpeed * 2.2, 12));

        const totalFastCapacity =
          fastRemoteWorkerCount + (localCompetitiveForSwarm ? 1 : 0);

        const targetMicrotasks =
          !chatRoute.allowSwarmDecomposition || totalFastCapacity < 2
            ? 1
            : Math.min(totalFastCapacity, deepLoopLevel === 'max' ? 5 : 4);

        // Fast-path atomico: evita scomposizione Foreman + Swarm + Sintesi per singoli task o singolo nodo GPU veloce
        if (targetMicrotasks === 1 && remoteWorkerCount > 0 && nodeId) {
          set({
            loopProgress: {
              phase: 'draft',
              pass: 1,
              maxPasses: 1,
              executionMode: 'swarm',
              taskHash,
              assemblyLocalFallback: false,
            },
          });

          let directText = '';
          try {
              const directRes = await dispatchRemoteWithRetry({
                sessionId,
                requesterNodeId: nodeId,
                authToken,
                prompt: promptForModel,
                model: swarmModel,
                language,
                systemOverride: chatResponsePolicy,
                temperature: chatRoute.samplingProfile.temperature,
                repeatPenalty: chatRoute.samplingProfile.repeatPenalty,
                repeatLastN: chatRoute.samplingProfile.repeatLastN,
                maxTokens: chatRoute.recommendedMaxTokens,
                numCtx: effectiveChatNumCtx,
                phase: 'draft',
                hasAlternativeWorker: hasImages
                  ? visionRemoteWorkers.length > 1
                  : canRunLocalOllama
                    ? viableFastRemoteCount > 1
                    : remoteWorkerCount > 1,
                modelStrategy: hasImages && remoteVisionModel ? 'exact' : 'best-fit',
                taskCategory: chatRoute.taskCategory,
                emitStream: true,
                images: hasImages ? images : undefined,
              onAssigned: (info) => {
                if (info.e2eEncrypted) usedE2e = true;
                resolvedModelName = info.model || resolvedModelName;
                if (info.workerName && !usedRemoteWorkers.includes(info.workerName)) {
                  usedRemoteWorkers.push(info.workerName);
                }
                set({
                  loopProgress: {
                    phase: 'draft',
                    pass: 1,
                    maxPasses: 1,
                    executionMode: 'swarm',
                    e2eEncrypted: info.e2eEncrypted,
                    taskHash,
                    assemblyLocalFallback: false,
                    workerName: info.workerName,
                    workerTier: info.workerTier,
                    workerTflops: info.workerTflops,
                  },
                });
              },
              onChunk: (token) => {
                if (token) get().appendStreamToken(token);
              },
            });
            directText = directRes.fullResponse;
            if (!hasUsableCodeOrText(directText)) {
              throw new Error('Il nodo remoto ha restituito una risposta vuota.');
            }
            if (directRes.settlement) {
              remoteSettlements.push(directRes.settlement);
              if (typeof directRes.settlement.requesterBalanceAfter === 'number') {
                set({ credits: directRes.settlement.requesterBalanceAfter });
              }
            }
          } catch (remoteErr) {
            if (!canRunLocalOllama || get().isCancelled || (hasImages && !localVisionModel)) {
              throw hasImages && !localVisionModel && !get().isCancelled
                ? buildNoVisionError()
                : remoteErr;
            }
            usedLocal = true;
            const atomicFallbackModel =
              hasImages && localVisionModel ? localVisionModel : localBestFitModel;
            resolvedModelName = atomicFallbackModel;
            set({ streamingContent: '' });
            directText = await generateCode({
              prompt: promptForModel,
              model: atomicFallbackModel,
              ollamaUrl,
              language,
              systemOverride: chatResponsePolicy,
              temperature: chatRoute.samplingProfile.temperature,
              repeatPenalty: chatRoute.samplingProfile.repeatPenalty,
              repeatLastN: chatRoute.samplingProfile.repeatLastN,
              maxTokens: chatRoute.recommendedMaxTokens,
              numCtx: effectiveChatNumCtx,
              emitStream: true,
              images: hasImages ? images : undefined,
              onBrowserChunk: (chunk) => {
                if (!isTauriRuntime() && chunk.token) {
                  get().appendStreamToken(chunk.token);
                }
              },
            });
          }

          const msgId = `ai-${Date.now()}`;
          const blocks = codeGenerationRequested ? extractCodeBlocks(directText, msgId) : [];
          const lastBlock = blocks[blocks.length - 1] || null;
          const durationSec = Number(((performance.now() - startedAt) / 1000).toFixed(1));
          const { contributions, totalComputeUnits, totalCreditsCost } =
            buildContributionsSummary(remoteSettlements);

          const aiMessage: ChatMessage = {
            id: msgId,
            role: 'assistant',
            content: directText,
            model: resolvedModelName,
            timestamp: Date.now(),
            codeBlocks: blocks,
            loopSummary: {
              enabled: true,
              passesUsed: 1,
              maxPasses: 1,
              earlyExit: true,
              durationSec,
              creditsCost: totalCreditsCost,
              executionMode: contributions.length > 0 ? 'swarm' : 'local',
              e2eEncrypted: usedE2e,
              taskHash,
              microtasksCount: 1,
              reassembledLocally: usedLocal && contributions.length === 0,
              contributions: contributions.length > 0 ? contributions : undefined,
              totalComputeUnits: totalComputeUnits > 0 ? totalComputeUnits : undefined,
              swarmBranchesCount: 1,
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
          return;
        }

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

          const runForemanRemote = async () => {
            if (!nodeId) {
              throw new Error('Nodo non ancora registrato sul coordinatore SYND.');
            }
            const remoteForeman = await dispatchRemoteWithRetry({
              sessionId,
              requesterNodeId: nodeId,
              authToken,
              prompt: foreman.prompt,
              model: swarmModel,
              language,
              systemOverride: foreman.systemOverride,
              temperature: 0.1,
              jsonSchema: FOREMAN_BLUEPRINT_JSON_SCHEMA,
              maxTokens: 520,
              numCtx: 2048,
              phase: 'planning' as unknown as 'draft',
              hasAlternativeWorker: canRunLocalOllama
                ? viableFastRemoteCount > 1
                : remoteWorkerCount > 1,
              modelStrategy: 'best-fit',
              taskCategory: chatRoute.taskCategory,
              emitStream: false,
              onAssigned: (info) => {
                if (info.e2eEncrypted) usedE2e = true;
                resolvedModelName = info.model || resolvedModelName;
              },
            });
            if (remoteForeman.settlement) {
              remoteSettlements.push(remoteForeman.settlement);
              if (typeof remoteForeman.settlement.requesterBalanceAfter === 'number') {
                set({ credits: remoteForeman.settlement.requesterBalanceAfter });
              }
            }
            return remoteForeman.fullResponse;
          };

          const runForemanLocal = async () => {
            usedLocal = true;
            return generateCode({
              prompt: foreman.prompt,
              model: localPlannerModel,
              ollamaUrl,
              language,
              systemOverride: foreman.systemOverride,
              temperature: 0.1,
              jsonSchema: FOREMAN_BLUEPRINT_JSON_SCHEMA,
              maxTokens: 520,
              numCtx: 2048,
              emitStream: false,
            });
          };

          if (preferFastRemotePlanner || !canRunLocalOllama) {
            try {
              foremanRaw = await runForemanRemote();
            } catch (remoteForemanErr) {
              if (!canRunLocalOllama) throw remoteForemanErr;
              foremanRaw = await runForemanLocal();
            }
          } else {
            foremanRaw = await runForemanLocal();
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
            summary: language === 'en' ? 'Single-unit local task' : 'Task singolo locale',
            sharedContract: '',
            microtasks: [
              {
                subtaskId: 'mt-1',
                index: 0,
                microtaskHash: buildMicrotaskHash(taskHash, 0),
                title: language === 'en' ? 'Direct Implementation' : 'Implementazione Diretta',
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
          // Swarm ibrido: se il nodo locale è competitivo, prende il micro-task più leggero (`light`) in parallelo ai remoti
          const canHybridLocal =
            localCompetitiveForSwarm && blueprint.microtasks.length >= 2;
          const localMicrotask = canHybridLocal
            ? blueprint.microtasks[blueprint.microtasks.length - 1]
            : null;
          const remoteSpecs = localMicrotask
            ? blueprint.microtasks.slice(0, -1)
            : blueprint.microtasks;

          const microSubtasks = remoteSpecs.map((mt) => {
            const built = buildMicrotaskPrompt(blueprint, mt, language);
            return {
              subtaskId: mt.subtaskId,
              microtaskHash: mt.microtaskHash,
              label: mt.title,
              prompt: built.prompt,
              systemOverride: built.systemOverride,
              temperature: 0.2,
              maxTokens: 1024,
              numCtx: built.numCtx,
              phase: `mt-${mt.microtaskHash}`,
              weight: mt.weight || 'medium',
            };
          });

          const localWorkerName = language === 'en' ? 'Local (Hybrid)' : 'Locale (Ibrido)';
          const buildLocalHybridBranch = (): SwarmBranchProgress | null =>
            localMicrotask
              ? {
                  subtaskId: localMicrotask.subtaskId,
                  microtaskHash: localMicrotask.microtaskHash,
                  label: localMicrotask.title,
                  scopeSummary: localMicrotask.scope,
                  workerNodeId: nodeId || 'local',
                  workerName: localWorkerName,
                  workerTier: localTier,
                  workerTflops: localTflops,
                  model: localBestFitModel,
                  weight: localMicrotask.weight || 'light',
                  status: 'running',
                  tokensCount: 0,
                  reassignedCount: 0,
                }
              : null;

          const mergeHybridBranches = (
            remoteBranches: SwarmBranchProgress[],
            localOverride?: SwarmBranchProgress | null
          ): SwarmBranchProgress[] => {
            const existingLocal =
              localOverride ??
              liveBranches.find((b) => localMicrotask && b.subtaskId === localMicrotask.subtaskId) ??
              buildLocalHybridBranch();
            return existingLocal ? [...remoteBranches, existingLocal] : remoteBranches;
          };

          const remotePromise = syndNetworkClient.dispatchSwarmTask({
            sessionId,
            taskHash,
            requesterNodeId: nodeId,
            authToken,
            model: swarmModel,
            language,
            autoTrimToWorkers: true,
            allowReassign: true,
            farmerSpeed: localEffectiveSpeed,
            modelStrategy: 'best-fit',
            taskCategory: chatRoute.taskCategory,
            dynamicQueue: true,
            subtasks: microSubtasks,
            onAssigned: (assignments) => {
              const mappedRemote: SwarmBranchProgress[] = assignments.map((a) => {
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
                  model: a.model,
                  weight: spec?.weight,
                  status: 'running',
                  tokensCount: 0,
                  reassignedCount: 0,
                };
              });
              liveBranches = mergeHybridBranches(mappedRemote);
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
            onSubtaskAssigned: (a) => {
              const spec = blueprint.microtasks.find((m) => m.subtaskId === a.subtaskId);
              const nextBranch: SwarmBranchProgress = {
                subtaskId: a.subtaskId,
                microtaskHash: a.microtaskHash || spec?.microtaskHash,
                label: a.label,
                scopeSummary: spec?.scope,
                workerNodeId: a.workerNodeId,
                workerName: a.workerName,
                workerTier: a.workerTier,
                workerTflops: a.workerTflops,
                model: a.model,
                weight: spec?.weight,
                status: 'running',
                tokensCount: 0,
                reassignedCount: 0,
              };
              const exists = liveBranches.some((b) => b.subtaskId === a.subtaskId);
              liveBranches = exists
                ? liveBranches.map((b) => (b.subtaskId === a.subtaskId ? nextBranch : b))
                : [...liveBranches, nextBranch];
              set((state) => ({
                loopProgress: state.loopProgress
                  ? { ...state.loopProgress, swarmBranches: liveBranches }
                  : null,
              }));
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

          const runLocalHybridBranch = async (): Promise<CompletedMicrotask | null> => {
            if (!localMicrotask) return null;
            usedLocal = true;
            const partStart = performance.now();
            const built = buildMicrotaskPrompt(blueprint, localMicrotask, language);
            const partResp = await generateCode({
              prompt: built.prompt,
              model: localBestFitModel,
              ollamaUrl,
              language,
              systemOverride: built.systemOverride,
              temperature: 0.2,
              maxTokens: 1024,
              numCtx: built.numCtx,
              emitStream: false,
            });
            const partDuration = Number(
              ((performance.now() - partStart) / 1000).toFixed(1)
            );
            liveBranches = liveBranches.map((b) =>
              b.subtaskId === localMicrotask.subtaskId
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
            return {
              subtaskId: localMicrotask.subtaskId,
              microtaskHash: localMicrotask.microtaskHash,
              title: localMicrotask.title,
              workerName: localWorkerName,
              workerTier: localTier,
              response: partResp,
            };
          };

          const [swarmRes, localHybridPart] = await Promise.all([
            remotePromise,
            runLocalHybridBranch().catch(() => null),
          ]);

          if (localHybridPart && localHybridPart.response.trim()) {
            completedParts.push(localHybridPart);
          }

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
          const localWorkerName = language === 'en' ? 'Local' : 'Locale';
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
              numCtx: built.numCtx,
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

        // Fase 3 Ricomposizione finale: usa il nodo GPU veloce se molto superiore alla macchina locale
        if (completedParts.length >= 2 && !get().isCancelled) {
          const reassembly = buildReassemblyPrompt(
            trimmed,
            blueprint,
            completedParts,
            language
          );
          const synthCtx =
            reassembly.prompt.length + reassembly.systemOverride.length <= 2800
              ? 2048
              : 4096;

          const runSynthLocal = async () => {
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
                workerName: language === 'en' ? 'Local' : 'Locale',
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
              numCtx: synthCtx,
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
          };

          const runSynthRemote = async () => {
            if (!nodeId) {
              throw new Error('Nodo non ancora registrato sul coordinatore SYND.');
            }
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

            const synthRes = await dispatchRemoteWithRetry({
              sessionId,
              requesterNodeId: nodeId,
              authToken,
              prompt: reassembly.prompt,
              model: swarmModel,
              language,
              systemOverride: reassembly.systemOverride,
              temperature: 0.15,
              maxTokens: 1536,
              numCtx: synthCtx,
              phase: 'synthesize',
              hasAlternativeWorker: canRunLocalOllama
                ? viableFastRemoteCount > 1
                : remoteWorkerCount > 1,
              modelStrategy: 'best-fit',
              taskCategory: chatRoute.taskCategory,
              executionMode: 'agentic',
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
          };

          if (preferFastRemotePlanner || !canRunLocalOllama) {
            try {
              await runSynthRemote();
            } catch (remoteSynthErr) {
              if (!canRunLocalOllama) throw remoteSynthErr;
              await runSynthLocal();
            }
          } else {
            await runSynthLocal();
          }
        }

        const msgId = `ai-${Date.now()}`;
        const blocks = codeGenerationRequested ? extractCodeBlocks(finalText, msgId) : [];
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
      repeatPenalty?: number;
      repeatLastN?: number;
      maxTokens: number;
      numCtx?: number;
      emitStream: boolean;
      images?: string[];
    }): Promise<string> => {
      if (shouldUseNetwork) {
        if (!nodeId) {
          throw new Error(
            language === 'en'
              ? 'Node is not registered on the SYND coordinator yet.'
              : 'Nodo non ancora registrato sul coordinatore SYND.'
          );
        }

        const anyReadyWorkers = get().leaderboard.filter(
          (w) =>
            w.nodeId !== nodeId &&
            w.isOnline &&
            w.isSharing &&
            w.workerReady &&
            (w.models || []).length > 0
        );
        const fastReadyCount = filterFastSwarmWorkers(
          anyReadyWorkers,
          chatRoute.taskCategory
        ).length;

        try {
          const remoteRes = await dispatchRemoteWithRetry({
            sessionId,
            requesterNodeId: nodeId,
            authToken,
            prompt: opts.passPrompt,
            model: effectiveSelectedModel,
            language,
            systemOverride: opts.systemOverride,
            temperature: opts.temperature,
            repeatPenalty: opts.repeatPenalty,
            repeatLastN: opts.repeatLastN,
            maxTokens: opts.maxTokens,
            numCtx: opts.numCtx,
            images: opts.images,
            phase: opts.phase,
            initialExcludeIds: fastReadyCount > 1 ? usedRemoteWorkers : [],
            hasAlternativeWorker: fastReadyCount > 1,
            modelStrategy: hasImages && remoteVisionModel ? 'exact' : 'best-fit',
            taskCategory: chatRoute.taskCategory,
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

          if (!hasUsableCodeOrText(remoteRes.fullResponse)) {
            throw new Error('Il nodo remoto ha restituito una risposta vuota.');
          }

          return remoteRes.fullResponse;
        } catch (remoteErr) {
          if (
            routingMode === 'auto' &&
            !get().isCancelled &&
            ollamaStatus.running &&
            models.length > 0 &&
            !(hasImages && !localVisionModel)
          ) {
            usedLocal = true;
            const fallbackLocalModel = resolveLocalBestFitModel(
              models,
              get().hardwareSpecs,
              effectiveSelectedModel,
              hasImages,
              chatRoute.taskCategory
            );
            resolvedModelName = fallbackLocalModel;
            return generateCode({
              prompt: opts.passPrompt,
              model: fallbackLocalModel,
              ollamaUrl,
              language,
              systemOverride: opts.systemOverride,
              temperature: opts.temperature,
              repeatPenalty: opts.repeatPenalty,
              repeatLastN: opts.repeatLastN,
              maxTokens: opts.maxTokens,
              numCtx: opts.numCtx,
              emitStream: opts.emitStream,
              images: opts.images,
              onBrowserChunk: (chunk) => {
                if (!isTauriRuntime() && opts.emitStream && chunk.token) {
                  get().appendStreamToken(chunk.token);
                }
              },
            });
          }
          throw remoteErr;
        }
      }

      usedLocal = true;
      if (hasImages && !localVisionModel && !isVisionCapableModel(effectiveSelectedModel)) {
        throw buildNoVisionError();
      }
      const localExecutionModel = localModelAvailable
        ? effectiveSelectedModel
        : resolveLocalBestFitModel(
            models,
            get().hardwareSpecs,
            effectiveSelectedModel,
            hasImages,
            chatRoute.taskCategory
          );
      resolvedModelName = localExecutionModel;
      return generateCode({
        prompt: opts.passPrompt,
        model: localExecutionModel,
        ollamaUrl,
        language,
        systemOverride: opts.systemOverride,
        temperature: opts.temperature,
        repeatPenalty: opts.repeatPenalty,
        repeatLastN: opts.repeatLastN,
        maxTokens: opts.maxTokens,
        numCtx: opts.numCtx,
        emitStream: opts.emitStream,
        images: opts.images,
        onBrowserChunk: (chunk) => {
          if (!isTauriRuntime() && opts.emitStream && chunk.token) {
            get().appendStreamToken(chunk.token);
          }
        },
      });
    };

    try {
      // Pass 1: Bozza iniziale adattiva per categoria task (code vs prose/analisi)
      const draftResponse = await runPass({
        passPrompt: promptForModel,
        phase: 'draft',
        passNumber: 1,
        systemOverride: chatResponsePolicy,
        temperature: chatRoute.samplingProfile.temperature,
        repeatPenalty: chatRoute.samplingProfile.repeatPenalty,
        repeatLastN: chatRoute.samplingProfile.repeatLastN,
        maxTokens: chatRoute.recommendedMaxTokens,
        numCtx: effectiveChatNumCtx,
        emitStream: true,
        images: hasImages ? images : undefined,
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

        // Pre-controllo sintattico locale a costo zero su CPU (JSON) prima di invocare LLM audit
        let localSyntaxError = '';
        for (const blk of currentBlocks) {
          if (blk.language.toLowerCase() === 'json') {
            try {
              JSON.parse(blk.code);
            } catch (jsonErr) {
              localSyntaxError = `Invalid JSON syntax: ${
                jsonErr instanceof Error ? jsonErr.message : String(jsonErr)
              }`;
              break;
            }
          }
        }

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

        const auditRes = localSyntaxError
          ? `- ${localSyntaxError}`
          : (
              await runPass({
                passPrompt: auditPrompt,
                phase: 'audit',
                passNumber: cycle + 1,
                systemOverride:
                  'You are a strict, ultra-concise code auditor. Output ONLY `PASS_OK` or up to 3 short defect bullets. Never write code or prose.',
                temperature: 0.1,
                maxTokens: 220,
                numCtx: estimateMicrotaskNumCtx(auditPrompt),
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
          'Return ONLY the complete corrected code inside a fenced markdown block, with no intro or explanation.',
        ].join('\n');

        const refinedResponse = await runPass({
          passPrompt: refinePrompt,
          phase: 'refine',
          passNumber: cycle + 1,
          systemOverride:
            "You are Syndai, Syndicate AI's coding assistant, performing a surgical code refinement. Output ONLY the corrected fenced markdown code block with NO intro, NO outro, and NO explanation.",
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
      const blocks = codeGenerationRequested ? extractCodeBlocks(finalText, msgId) : [];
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
      const effectiveCoordinatorUrl =
        syndNetworkClient.getActiveServerUrl() || getPrimaryCoordinatorUrl(state.serverUrl, DEFAULT_COORDINATOR_URL);
      if (targetSharing) {
        const startWithId = async (
          targetNodeId: string | null,
          targetAuthToken: string | null
        ) => {
          const signedAuth = await signRegisterRequest(targetNodeId);
          return startSharingMode({
            serverUrl: effectiveCoordinatorUrl,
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
            await syncAuthTokenToBackend(null).catch(() => {});
            res = await startWithId(null, null);
          } else {
            throw firstErr;
          }
        }

        if (res.nodeId) {
          writeStorage(STORAGE_KEYS.nodeId, res.nodeId);
        }
        const resolvedToken = res.authToken ?? state.authToken ?? null;
        if (res.authToken) {
          writeStorage(STORAGE_KEYS.authToken, res.authToken);
        }
        try {
          await syncAuthTokenToBackend(resolvedToken);
        } catch (syncErr) {
          await stopSharingMode(effectiveCoordinatorUrl, res.nodeId || state.nodeId, resolvedToken).catch(
            () => {}
          );
          writeStorage(STORAGE_KEYS.authToken, null);
          set({
            isSharing: false,
            authToken: null,
            verifiedIdentity: false,
          });
          throw syncErr;
        }

        set({
          isSharing: true,
          nodeId: res.nodeId || state.nodeId,
          authToken: resolvedToken,
          tier: res.tier || state.tier,
          credits: res.credits,
          serverConnected: true,
          isTogglingShare: false,
        });
      } else {
        const res = await stopSharingMode(
          effectiveCoordinatorUrl,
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
    set((state) => ({
      nodeId: payload.nodeId,
      tier: payload.tier,
      credits: payload.credits,
      creditsTimeForCompute:
        payload.creditsTimeForCompute ?? state.creditsTimeForCompute,
      creditsEarnedFromCompute:
        payload.creditsEarnedFromCompute ?? state.creditsEarnedFromCompute,
      creditsSpentOnCompute:
        payload.creditsSpentOnCompute ?? state.creditsSpentOnCompute,
      lastEarnedTick: payload.earnedThisTick,
      isSharing: payload.isSharing,
      lastHeartbeat: payload.lastHeartbeat,
      serverConnected: true,
      networkError: null,
      networkStats: {
        ...state.networkStats,
        onlineNodes: payload.onlineNodes,
        sharingNodes: payload.sharingNodes,
        liveCpuCores: payload.liveCpuCores ?? state.networkStats.liveCpuCores,
        liveRamGb: payload.liveRamGb ?? state.networkStats.liveRamGb,
        liveVramGb: payload.liveVramGb ?? state.networkStats.liveVramGb,
        liveMeasuredCpuGflops:
          payload.liveMeasuredCpuGflops ?? state.networkStats.liveMeasuredCpuGflops,
        liveEstimatedTflops:
          payload.liveEstimatedTflops ?? state.networkStats.liveEstimatedTflops,
        sharingCpuCores: payload.sharingCpuCores ?? state.networkStats.sharingCpuCores,
        sharingRamGb: payload.sharingRamGb ?? state.networkStats.sharingRamGb,
        sharingVramGb: payload.sharingVramGb ?? state.networkStats.sharingVramGb,
        sharingMeasuredCpuGflops:
          payload.sharingMeasuredCpuGflops ?? state.networkStats.sharingMeasuredCpuGflops,
        sharingEstimatedTflops:
          payload.sharingEstimatedTflops ?? state.networkStats.sharingEstimatedTflops,
      },
    }));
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
    recentSettlements?: TaskSettlement[],
    activeJobs?: ActiveNetworkJob[]
  ) => {
    const { nodeId } = get();
    const selfEntry = nodeId ? leaderboard.find((n) => n.nodeId === nodeId) : undefined;

    set((state) => ({
      networkStats: stats,
      leaderboard,
      networkModels: networkModels ?? state.networkModels,
      recentSettlements: recentSettlements ?? state.recentSettlements,
      activeNetworkJobs: activeJobs
        ? mergeActiveNetworkJobs(state.activeNetworkJobs, activeJobs)
        : state.activeNetworkJobs,
      serverConnected: true,
      credits: selfEntry ? selfEntry.credits : state.credits,
      tier: selfEntry ? selfEntry.tier : state.tier,
    }));
  },

  applyActiveJobsSnapshot: (activeJobs: ActiveNetworkJob[], activeRemoteJobs?: number) => {
    set((state) => ({
      activeNetworkJobs: mergeActiveNetworkJobs(state.activeNetworkJobs, activeJobs),
      networkStats:
        typeof activeRemoteJobs === 'number'
          ? { ...state.networkStats, activeRemoteJobs }
          : state.networkStats,
    }));
  },

  upsertRequesterActiveJob: (job: ActiveNetworkJob) => {
    set((state) => {
      const others = state.activeNetworkJobs.filter((j) => j.jobId !== job.jobId);
      return { activeNetworkJobs: [...others, job] };
    });
  },

  incrementRequesterActiveJobChunk: (jobId: string, chunkChars: number) => {
    set((state) => {
      let found = false;
      const now = Date.now();
      const updated = state.activeNetworkJobs.map((job) => {
        if (job.jobId !== jobId) return job;
        found = true;
        return {
          ...job,
          chunksReceived: (job.chunksReceived || 0) + 1,
          charsReceived: (job.charsReceived || 0) + Math.max(0, chunkChars),
          lastChunkAt: now,
        };
      });
      return found ? { activeNetworkJobs: updated } : state;
    });
  },

  removeRequesterActiveJob: (jobId: string) => {
    set((state) => {
      const next = state.activeNetworkJobs.filter((j) => j.jobId !== jobId);
      return next.length === state.activeNetworkJobs.length
        ? state
        : { activeNetworkJobs: next };
    });
  },

  setSelectedModel: (model: string) => {
    writeStorage(STORAGE_KEYS.selectedModel, model);
    set({ selectedModel: model });
  },

  setSettingsOpen: (open: boolean) => set({ isSettingsOpen: open }),

  setDebugOpen: (open: boolean) => set({ isDebugOpen: open }),

  toggleDebugOpen: () => set((state) => ({ isDebugOpen: !state.isDebugOpen })),

  updateSettings: async ({ nodeName, serverUrl, ollamaUrl, selectedModel, engineApiKey }) => {
    const prevServer = get().serverUrl;
    const prevIsSharing = get().isSharing;
    const prevNodeId = get().nodeId;
    const prevAuthToken = get().authToken;
    const cleanServer = normalizeCoordinatorUrls(
      serverUrl,
      DEFAULT_PUBLIC_OR_LOCAL_SERVER_URL
    ).join(', ');
    const cleanOllama = ollamaUrl.trim().replace(/\/+$/, '') || 'http://localhost:11434';
    const cleanApiKey = typeof engineApiKey === 'string' ? engineApiKey.trim() : get().engineApiKey;
    const cleanName = nodeName.trim() || get().nodeName || generateAnonymousAlias();
    const serverChanged = cleanServer !== prevServer;

    if (serverChanged && prevIsSharing) {
      await stopSharingMode(
        getPrimaryCoordinatorUrl(prevServer, DEFAULT_COORDINATOR_URL),
        prevNodeId,
        prevAuthToken
      );
    }

    writeStorage(STORAGE_KEYS.nodeName, cleanName);
    writeStorage(STORAGE_KEYS.serverUrl, cleanServer);
    writeStorage(STORAGE_KEYS.ollamaUrl, cleanOllama);
    writeStorage(STORAGE_KEYS.selectedModel, selectedModel);
    writeStorage(STORAGE_KEYS.engineApiKey, cleanApiKey || null);
    setRuntimeEngineApiKey(cleanApiKey);

    if (serverChanged) {
      writeStorage(STORAGE_KEYS.nodeId, null);
      writeStorage(STORAGE_KEYS.authToken, null);
      try {
        await syncAuthTokenToBackend(null);
      } catch (syncErr) {
        const msg = extractErrorMessage(
          syncErr,
          'Impossibile revocare il token precedente nel backend Rust.'
        );
        set({
          nodeId: null,
          authToken: null,
          verifiedIdentity: false,
          isSharing: false,
          serverConnected: false,
          networkError: msg,
        });
      }
    }

    set((state) => ({
      nodeName: cleanName,
      serverUrl: cleanServer,
      ollamaUrl: cleanOllama,
      engineApiKey: cleanApiKey,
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

  setNetworkError: (msg: string | null) => {
    if (msg) {
      recordDebugLog({
        level: 'error',
        source: 'Network/App',
        message: msg,
      });
    }
    set({ networkError: msg });
  },

  clearChat: () =>
    set((state) => ({
      messages: [createWelcomeMessage(state.language)],
      streamingContent: '',
      codeBlocks: [],
      activeCodeBlockId: null,
      editableCode: '',
    })),

  setWorkspaceMode: (mode: AppWorkspaceMode) => set({ workspaceMode: mode }),

  setAgentPermissionMode: (mode: AgentPermissionMode) => set({ agentPermissionMode: mode }),

  openAgentProject: async (path?: string, silentRestore = false) => {
    const lang = get().language;
    try {
      const resolvedPath = path?.trim() ? path.trim() : await pickProjectFolder();
      if (!resolvedPath) return;
      planRagContextCache.clear();

      set({
        agentIsBusy: true,
        agentStreamingText: '',
        agentStatusText: lang === 'en' ? 'Scanning project...' : 'Scansione progetto...',
      });
      const overview = await openProjectFolder(resolvedPath);
      const context = await buildProjectContext();
      const diffs = await getDiffSinceCheckpoint().catch(() => []);
      const firstPath = context.mainFiles[0]?.path || null;
      const savedHistory = loadProjectChatHistory(overview.projectRoot);
      saveLastOpenedProjectPath(overview.projectRoot);

      set({
        workspaceMode: 'agent',
        agentProjectOverview: overview,
        agentProjectContext: context,
        agentDiffs: diffs,
        agentPendingChanges: {},
        agentOpenTabs: firstPath ? [firstPath] : [],
        agentSelectedFilePath: firstPath,
        agentCursorPositions: {},
        agentOpenedFiles: {},
        agentOpenedFile: null,
        agentIsBusy: false,
        agentStatusText: null,
        agentLastRefreshedAt: Date.now(),
        agentMessages: savedHistory,
        ragStatus: null,
      });

      if (firstPath) {
        await get().selectAgentFile(firstPath);
      }
      void get().reindexProjectRag(false);

      if (!silentRestore || savedHistory.length === 0) {
        set((state) => ({
          agentMessages: [
            ...state.agentMessages,
            {
              id: `agent-sys-${Date.now()}`,
              role: 'system',
              content:
                lang === 'en'
                  ? `Opened project **${overview.projectName}** (${overview.totalFiles} files, ${overview.totalLines} lines).${overview.isGitRepo ? '' : ' Git will auto-initialize before edits.'}`
                  : `Progetto aperto: **${overview.projectName}** (${overview.totalFiles} file, ${overview.totalLines} righe).${overview.isGitRepo ? '' : ' Git verrà inizializzato automaticamente al primo checkpoint.'}`,
              timestamp: Date.now(),
            },
          ],
        }));
      }
    } catch (err) {
      if (silentRestore) {
        set({ agentIsBusy: false, agentStatusText: null });
        return;
      }
      const msg = extractErrorMessage(err, 'Impossibile aprire la cartella progetto.');
      set((state) => ({
        agentIsBusy: false,
        agentStatusText: null,
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-err-${Date.now()}`,
            role: 'assistant',
            content: msg,
            timestamp: Date.now(),
            isError: true,
          },
        ],
      }));
    }
  },

  closeAgentProject: () => {
    const state = get();
    const projectRoot = state.agentProjectOverview?.projectRoot;
    if (!projectRoot || state.agentIsBusy || state.agentIsRefreshing) return;

    saveProjectChatHistory(projectRoot, state.agentMessages);
    clearLastOpenedProjectPath();
    planRagContextCache.clear();
    set({
      agentProjectOverview: null,
      agentProjectContext: null,
      agentOpenTabs: [],
      agentSelectedFilePath: null,
      agentCursorPositions: {},
      agentOpenedFiles: {},
      agentOpenedFile: null,
      agentDiffs: [],
      agentPendingChanges: {},
      agentTerminalHistory: [],
      agentIsRefreshing: false,
      agentLastRefreshedAt: null,
      agentStatusText: null,
      agentTaskSteps: [],
      agentStreamingText: '',
      ragStatus: null,
      ragIndexing: false,
      ragInstallingModel: false,
      agentMessages: [],
    });
  },

  refreshAgentProjectTree: async () => {
    if (!get().agentProjectOverview || get().agentIsRefreshing) return;
    set({ agentIsRefreshing: true });
    try {
      const openTabs = get().agentOpenTabs;
      const [overview, diffs, tabReads] = await Promise.all([
        getProjectTree(),
        getDiffSinceCheckpoint().catch(() => []),
        Promise.all(
          openTabs.map(async (tabPath) => {
            try {
              const file = await readProjectFile(tabPath);
              return [tabPath, file] as const;
            } catch {
              return [tabPath, null] as const;
            }
          })
        ),
      ]);

      const nextOpenedFiles: Record<string, ProjectFileContent> = { ...get().agentOpenedFiles };
      for (const [tabPath, file] of tabReads) {
        if (file) {
          nextOpenedFiles[tabPath] = file;
        }
      }
      const activePath = get().agentSelectedFilePath;
      set({
        agentProjectOverview: overview,
        agentDiffs: diffs,
        agentOpenedFiles: nextOpenedFiles,
        agentOpenedFile: activePath ? nextOpenedFiles[activePath] ?? null : null,
        agentLastRefreshedAt: Date.now(),
      });
    } catch (err) {
      const msg = extractErrorMessage(err, 'Errore aggiornamento albero progetto.');
      set((state) => ({
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-refresh-err-${Date.now()}`,
            role: 'assistant',
            content: msg,
            timestamp: Date.now(),
            isError: true,
          },
        ],
      }));
    } finally {
      set({ agentIsRefreshing: false });
    }
  },

  refreshRagStatus: async () => {
    if (!get().agentProjectOverview) return;
    try {
      const status = await getRagStatus(get().ollamaUrl);
      set({ ragStatus: status });
    } catch {
      // Non bloccante
    }
  },

  reindexProjectRag: async (force = false) => {
    const startedRoot = get().agentProjectOverview?.projectRoot;
    if (!startedRoot || get().ragIndexing) return;
    set({ ragIndexing: true });
    try {
      const status = await indexProjectRag(force, get().ollamaUrl);
      if (status && get().agentProjectOverview?.projectRoot === startedRoot) {
        set({ ragStatus: status });
      }
    } catch (err) {
      recordDebugLog({
        level: 'warn',
        source: 'RAG Indexer',
        message: extractErrorMessage(err, 'Indicizzazione RAG fallita.'),
      });
    } finally {
      set({ ragIndexing: false });
    }
  },

  installRagEmbeddingModel: async () => {
    if (get().ragInstallingModel) return;
    const { ollamaUrl } = get();
    set({ ragInstallingModel: true });
    try {
      await installRecommendedModel({
        modelName: 'nomic-embed-text',
        ollamaUrl,
        onProgress: (p) => set({ engineInstallProgress: p }),
      });
      await get().refreshOllama(true);
      await get().reindexProjectRag(true);
    } catch (err) {
      recordDebugLog({
        level: 'warn',
        source: 'RAG Embeddings',
        message: extractErrorMessage(err, 'Installazione nomic-embed-text fallita.'),
      });
    } finally {
      set({ ragInstallingModel: false, engineInstallProgress: null });
    }
  },

  selectAgentFile: async (relativePath: string) => {
    set((state) => ({
      agentOpenTabs: state.agentOpenTabs.includes(relativePath)
        ? state.agentOpenTabs
        : [...state.agentOpenTabs, relativePath],
      agentSelectedFilePath: relativePath,
      agentOpenedFile: state.agentOpenedFiles[relativePath] ?? state.agentOpenedFile,
    }));
    try {
      const content = await readProjectFile(relativePath);
      set((state) => ({
        agentOpenedFiles: {
          ...state.agentOpenedFiles,
          [relativePath]: content,
        },
        agentOpenedFile:
          state.agentSelectedFilePath === relativePath ? content : state.agentOpenedFile,
      }));
    } catch {
      const pending = get().agentPendingChanges[relativePath];
      if (pending) {
        const synthetic: ProjectFileContent = {
          path: relativePath,
          relativePath,
          content: pending.proposedContent,
          sizeBytes: pending.proposedContent.length,
          lineCount: pending.proposedContent.split('\n').length,
        };
        set((state) => ({
          agentOpenedFiles: {
            ...state.agentOpenedFiles,
            [relativePath]: synthetic,
          },
          agentOpenedFile:
            state.agentSelectedFilePath === relativePath ? synthetic : state.agentOpenedFile,
        }));
      } else if (get().agentSelectedFilePath === relativePath) {
        set({ agentOpenedFile: null });
      }
    }
  },

  closeAgentTab: (relativePath: string) => {
    set((state) => {
      const idx = state.agentOpenTabs.indexOf(relativePath);
      if (idx === -1) return {};
      const nextTabs = state.agentOpenTabs.filter((p) => p !== relativePath);
      const nextFiles = { ...state.agentOpenedFiles };
      delete nextFiles[relativePath];

      let nextSelected = state.agentSelectedFilePath;
      if (state.agentSelectedFilePath === relativePath) {
        if (nextTabs.length === 0) {
          nextSelected = null;
        } else {
          const fallbackIdx = Math.min(idx, nextTabs.length - 1);
          nextSelected = nextTabs[fallbackIdx];
        }
      }

      return {
        agentOpenTabs: nextTabs,
        agentOpenedFiles: nextFiles,
        agentSelectedFilePath: nextSelected,
        agentOpenedFile: nextSelected ? nextFiles[nextSelected] ?? null : null,
      };
    });
  },

  setAgentCursorPosition: (relativePath: string, lineNumber: number) => {
    const safeLine = Math.max(1, Math.floor(lineNumber || 1));
    set((state) => {
      if (state.agentCursorPositions[relativePath] === safeLine) return state;
      return {
        agentCursorPositions: {
          ...state.agentCursorPositions,
          [relativePath]: safeLine,
        },
      };
    });
  },

  saveManualAgentFile: async (relativePath: string, content: string) => {
    const prevFile = get().agentOpenedFiles[relativePath] || get().agentOpenedFile;
    const prevPending = get().agentPendingChanges[relativePath];
    await writeProjectFile(relativePath, content);
    const updated = await readProjectFile(relativePath).catch(() => null);
    set((state) => ({
      agentOpenTabs: state.agentOpenTabs.includes(relativePath)
        ? state.agentOpenTabs
        : [...state.agentOpenTabs, relativePath],
      agentOpenedFiles: updated
        ? { ...state.agentOpenedFiles, [relativePath]: updated }
        : state.agentOpenedFiles,
      agentOpenedFile:
        state.agentSelectedFilePath === relativePath ? updated : state.agentOpenedFile,
      agentPendingChanges: prevPending
        ? {
            ...state.agentPendingChanges,
            [relativePath]: {
              ...prevPending,
              proposedContent: content,
              status: 'accepted',
            },
          }
        : {
            ...state.agentPendingChanges,
            [relativePath]: {
              path: relativePath,
              action: 'modify',
              status: 'accepted',
              originalContent: prevFile?.content ?? content,
              proposedContent: content,
            },
          },
    }));
    await get().refreshAgentProjectTree();
  },

  runAgentTerminalCommand: async (command: string) => {
    const clean = command.trim();
    if (!clean) return null;
    try {
      const res = await runTerminalCommand(clean);
      set((state) => ({
        agentTerminalHistory: [...state.agentTerminalHistory.slice(-29), res],
      }));
      if (!res.success) {
        recordDebugLog({
          level: 'error',
          source: `Terminal (${clean})`,
          message: `Exit code ${res.exitCode}`,
          details: [res.stderr, res.stdout].filter(Boolean).join('\n'),
        });
      }

      await get().refreshAgentProjectTree();
      return res;
    } catch (err) {
      const errMsg = extractErrorMessage(err, 'Comando bloccato o fallito.');
      recordDebugLog({
        level: 'error',
        source: `Terminal (${clean})`,
        message: errMsg,
      });
      const synthetic: CommandOutputResult = {
        command: clean,
        workingDir: get().agentProjectOverview?.projectRoot || '.',
        stdout: '',
        stderr: errMsg,
        exitCode: 1,
        success: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      set((state) => ({
        agentTerminalHistory: [...state.agentTerminalHistory.slice(-29), synthetic],
      }));
      return synthetic;
    }
  },

  sendAgentPrompt: async (prompt: string, attachments: ChatAttachment[] = []) => {
    const rawTrimmed = prompt.trim();
    if ((!rawTrimmed && attachments.length === 0) || get().agentIsBusy || get().isGenerating) return;

    const {
      language,
      selectedModel,
      ollamaUrl,
      ollamaStatus,
      models,
      routingMode,
      nodeId,
      authToken,
      leaderboard,
      agentProjectOverview,
      agentPermissionMode,
    } = get();

    const trimmed =
      rawTrimmed ||
      (language === 'en'
        ? 'Analyze the attached files and images carefully.'
        : 'Analizza attentamente i file e le immagini allegate.');

    // Supporta `/debug` per aprire la finestra errori e `/open` anche senza progetto aperto
    if (trimmed.toLowerCase() === '/debug') {
      set({ isDebugOpen: true });
      return;
    }
    if (trimmed.toLowerCase().startsWith('/open')) {
      const targetArg = trimmed.slice(5).trim() || undefined;
      await get().openAgentProject(targetArg);
      return;
    }

    // Modalita' Chat / Scratchpad libera quando nessun progetto e' ancora aperto:
    // usa l'intero engine chat + Deep Loop + Distributed Swarm + Monaco live nel pannello centrale.
    if (!agentProjectOverview) {
      if (/^\/(read|run|undo|commit|context)\b/i.test(trimmed)) {
        set((state) => ({
          messages: [
            ...state.messages,
            {
              id: `u-${Date.now()}`,
              role: 'user',
              content: trimmed,
              timestamp: Date.now(),
              attachments: attachments.length > 0 ? attachments : undefined,
            },
            {
              id: `sys-${Date.now() + 1}`,
              role: 'assistant',
              content:
                language === 'en'
                  ? 'Open a project folder first (**Open Project** or `/open`) to use filesystem/Git slash commands.'
                  : 'Apri prima una cartella di progetto (**Apri Progetto** oppure `/open`) per usare i comandi filesystem/Git.',
              timestamp: Date.now(),
              isError: true,
            },
          ],
        }));
        return;
      }
      await get().sendPrompt(trimmed, attachments);
      return;
    }

    const { promptForModel: agentPromptWithAttachments, images: agentImages } =
      buildPromptWithAttachments(trimmed, attachments);
    const agentHasImages = agentImages.length > 0;
    const agentRoute = evaluatePromptRoute({
      prompt: trimmed,
      hasAttachments: attachments.length > 0,
      hasImages: agentHasImages,
      deepLoopLevel: get().deepLoopLevel,
      mode: 'agent',
    });
    recordDebugLog({
      level: 'info',
      source: 'PreRouter',
      message: `agent choice=${agentRoute.choice} task=${agentRoute.taskCategory} temp=${agentRoute.samplingProfile.temperature} rep=${agentRoute.samplingProfile.repeatPenalty}/${agentRoute.samplingProfile.repeatLastN} score=${agentRoute.complexityScore} rag=${agentRoute.ragBudget} surgical=${agentRoute.preferSurgicalPatch} autoExec=${agentRoute.allowAutoExecution}`,
    });
    const localVisionAgentModel = models.find((m) => isVisionCapableModel(m.name))?.name || null;
    const effectiveAgentModel =
      agentHasImages && !isVisionCapableModel(selectedModel) && localVisionAgentModel
        ? localVisionAgentModel
        : selectedModel;
    const agentModelAdvice = !agentHasImages
      ? buildTaskModelSuggestionMessage({
          taskCategory: agentRoute.taskCategory,
          selectedModel: effectiveAgentModel,
          models,
          leaderboard,
          nodeId,
          routingMode,
          hardwareSpecs: get().hardwareSpecs,
          language,
          recentContents: get().agentMessages.map((m) => m.content),
          executionMode: 'agentic',
        })
      : null;

    const userMsg: AgentChatMessage = {
      id: `agent-u-${Date.now()}`,
      role: 'user',
      content: trimmed,
      timestamp: Date.now(),
      attachments: attachments.length > 0 ? attachments : undefined,
    };
    set((state) => ({
      agentMessages: [
        ...state.agentMessages,
        userMsg,
        ...(agentModelAdvice
          ? [
              {
                id: `agent-model-advice-${Date.now()}`,
                role: 'system' as const,
                content: agentModelAdvice,
                timestamp: Date.now(),
              },
            ]
          : []),
      ],
    }));

    // Saluto puro in Agent Mode (valutato dal pre-router SystemOne): risponde subito in chat senza creare piani o file
    if (agentRoute.choice === 'pure_greeting') {
      const greetingSys = buildChatResponsePolicy(language);
      set({
        agentIsBusy: true,
        agentStreamingText: '',
        agentStatusText: language === 'en' ? 'Replying in chat...' : 'Risposta in chat...',
      });
      try {
        const localAvail = ollamaStatus.running && hasLocalModelInstalled(models, selectedModel);
        let replyText = '';
        if (!localAvail && nodeId) {
          const remoteRes = await dispatchRemoteWithRetry({
            sessionId: `agent-chat-${Date.now()}`,
            requesterNodeId: nodeId,
            authToken,
            prompt: `${greetingSys}\n\n${trimmed}`,
            model: selectedModel,
            language,
            systemOverride: greetingSys,
            temperature: 0.3,
            maxTokens: 256,
            numCtx: 2048,
            phase: 'draft',
            hasAlternativeWorker: false,
            modelStrategy: 'best-fit',
            taskCategory: agentRoute.taskCategory,
            emitStream: true,
            onChunk: (token) => get().appendStreamToken(token),
          });
          replyText = remoteRes.fullResponse;
        } else {
          const localModel = resolveLocalBestFitModel(
            models,
            get().hardwareSpecs,
            selectedModel,
            false,
            agentRoute.taskCategory
          );
          replyText = await generateCode({
            prompt: `${greetingSys}\n\n${trimmed}`,
            model: localModel,
            ollamaUrl,
            language,
            systemOverride: greetingSys,
            temperature: 0.3,
            maxTokens: 256,
            numCtx: 2048,
            emitStream: true,
          });
        }
        set((state) => ({
          agentIsBusy: false,
          agentStreamingText: '',
          agentStatusText: null,
          agentTaskSteps: state.agentTaskSteps.map((s) =>
            s.id === 'explore' ? { ...s, status: 'done' } : s
          ),
          agentMessages: [
            ...state.agentMessages,
            {
              id: `agent-reply-${Date.now()}`,
              role: 'assistant',
              model: selectedModel,
              content:
                replyText.trim() ||
                (language === 'en' ? 'Hello! How can I help with your project?' : 'Ciao! Come posso aiutarti sul progetto?'),
              timestamp: Date.now(),
            },
          ],
        }));
        return;
      } catch {
        set({ agentIsBusy: false, agentStreamingText: '', agentStatusText: null });
      }
    }

    // Gestione Slash Commands rapidi (/read, /run, /undo, /commit, /context)
    if (trimmed.startsWith('/')) {
      const [cmdRaw, ...restParts] = trimmed.split(/\s+/);
      const cmd = cmdRaw.toLowerCase();
      const rest = restParts.join(' ').trim();

      if (cmd === '/read') {
        if (!rest) {
          set((state) => ({
            agentMessages: [
              ...state.agentMessages,
              {
                id: `agent-s-${Date.now()}`,
                role: 'assistant',
                content:
                  language === 'en' ? 'Usage: `/read path/to/file`' : 'Uso: `/read percorso/del/file`',
                timestamp: Date.now(),
                isError: true,
              },
            ],
          }));
          return;
        }
        try {
          const file = await readProjectFile(rest);
          await get().selectAgentFile(file.relativePath);
          set((state) => ({
            agentMessages: [
              ...state.agentMessages,
              {
                id: `agent-s-${Date.now()}`,
                role: 'assistant',
                content: `📄 **${file.relativePath}** (${file.lineCount} lines, ${file.sizeBytes} bytes)\n\n\`\`\`\n${file.content.slice(0, 3500)}${file.content.length > 3500 ? '\n... [truncated]' : ''}\n\`\`\``,
                timestamp: Date.now(),
              },
            ],
          }));
        } catch (err) {
          set((state) => ({
            agentMessages: [
              ...state.agentMessages,
              {
                id: `agent-e-${Date.now()}`,
                role: 'assistant',
                content: extractErrorMessage(err, 'Errore lettura file.'),
                timestamp: Date.now(),
                isError: true,
              },
            ],
          }));
        }
        return;
      }

      if (cmd === '/run') {
        if (!rest) {
          set((state) => ({
            agentMessages: [
              ...state.agentMessages,
              {
                id: `agent-e-${Date.now()}`,
                role: 'assistant',
                content: language === 'en' ? 'Usage: `/run npm test`' : 'Uso: `/run npm test`',
                timestamp: Date.now(),
                isError: true,
              },
            ],
          }));
          return;
        }
        set({
          agentIsBusy: true,
          agentStatusText: `Running \`${rest}\`...`,
        });
        const cmdRes = await get().runAgentTerminalCommand(rest);
        const cmdIdxInfo: ContextIndexBadgeInfo | undefined =
          cmdRes?.compressed && (cmdRes.indexedChunks || 0) > 0
            ? {
                totalBytes: cmdRes.totalBytes || 0,
                shownBytes: cmdRes.shownBytes || 0,
                indexedChunks: cmdRes.indexedChunks || 0,
                source: cmdRes.command,
              }
            : undefined;
        set((state) => ({
          agentIsBusy: false,
          agentStatusText: null,
          agentMessages: [
            ...state.agentMessages,
            {
              id: `agent-cmd-${Date.now()}`,
              role: 'assistant',
              content: cmdRes?.success
                ? `✅ Command \`${rest}\` exited cleanly (0) in ${cmdRes.durationMs} ms.`
                : `❌ Command \`${rest}\` failed (exit ${cmdRes?.exitCode ?? 1}).`,
              commandResult: cmdRes || undefined,
              contextIndexInfo: cmdIdxInfo,
              timestamp: Date.now(),
              isError: !cmdRes?.success,
            },
          ],
        }));
        return;
      }

      if (cmd === '/ctx-search' || cmd === '/ctx') {
        const cleanQuery = rest.replace(/^["']|["']$/g, '').trim();
        if (!cleanQuery) {
          const stats = await ctxStats().catch(() => null);
          set((state) => ({
            agentMessages: [
              ...state.agentMessages,
              {
                id: `agent-ctxstats-${Date.now()}`,
                role: 'assistant',
                content: stats
                  ? language === 'en'
                    ? `📦 **Context Index**\n- Indexed source bytes: **${(stats.totalIndexedBytes / 1024).toFixed(1)} KB** (${stats.entryCount} entries, ${stats.chunkCount} chunks)\n- Index disk size: **${(stats.indexDiskBytes / 1024).toFixed(1)} KB**\n- Usage: \`/ctx-search <query>\``
                    : `📦 **Context Index**\n- Dati indicizzati: **${(stats.totalIndexedBytes / 1024).toFixed(1)} KB** (${stats.entryCount} sorgenti, ${stats.chunkCount} chunk)\n- Dimensione su disco: **${(stats.indexDiskBytes / 1024).toFixed(1)} KB**\n- Uso: \`/ctx-search <query>\``
                  : language === 'en'
                    ? 'Usage: `/ctx-search <query>`'
                    : 'Uso: `/ctx-search <query>`',
                timestamp: Date.now(),
              },
            ],
          }));
          return;
        }
        const hits = await ctxSearch({ query: cleanQuery, scope: 'project', limit: 5 }).catch(
          () => []
        );
        const body =
          hits.length > 0
            ? hits
                .map(
                  (h, i) =>
                    `### ${i + 1}. \`${h.source}\` (L${h.startLine}-${h.endLine}, score ${h.score})\n\`\`\`text\n${h.snippet}\n\`\`\``
                )
                .join('\n\n')
            : language === 'en'
              ? `No matches found in Context Index for "${cleanQuery}".`
              : `Nessun risultato trovato nel Context Index per "${cleanQuery}".`;
        set((state) => ({
          agentMessages: [
            ...state.agentMessages,
            {
              id: `agent-ctxsearch-${Date.now()}`,
              role: 'assistant',
              content: `🔍 **Context Search:** \`${cleanQuery}\`\n\n${body}`,
              timestamp: Date.now(),
            },
          ],
        }));
        return;
      }

      if (cmd === '/undo') {
        await get().rollbackAgentCheckpoint();
        return;
      }

      if (cmd === '/commit') {
        const msgArg = rest.replace(/^["']|["']$/g, '').trim() || undefined;
        await get().acceptAllAgentChanges(msgArg);
        return;
      }

      if (cmd === '/context') {
        const ctx = await buildProjectContext();
        set({ agentProjectContext: ctx });
        set((state) => ({
          agentMessages: [
            ...state.agentMessages,
            {
              id: `agent-ctx-${Date.now()}`,
              role: 'assistant',
              content: `🧠 **Project Context (${ctx.projectName})**\n- Files: **${ctx.fileCount}**\n- Total Lines: **${ctx.totalLines}**\n- Main files loaded: ${ctx.mainFiles.map((f) => `\`${f.path}\``).join(', ') || 'none'}\n- Recent commits: ${ctx.recentCommits.length}\n\n\`\`\`text\n${ctx.treeText}\n\`\`\``,
              timestamp: Date.now(),
            },
          ],
        }));
        return;
      }
    }

    const buildInitialAgentSteps = (lang: Language, viaP2p: boolean): AgentTaskStep[] => [
      {
        id: 'explore',
        title: lang === 'en' ? 'Inspect project, runtimes & references' : 'Analisi progetto, runtime & riferimenti',
        status: 'in_progress',
      },
      {
        id: 'plan',
        title: lang === 'en' ? 'Design architecture & plan' : 'Pianificazione architettura',
        status: 'pending',
      },
      {
        id: 'execute',
        title:
          lang === 'en'
            ? viaP2p
              ? 'Generate modules (P2P SYND)'
              : 'Implement modules locally'
            : viaP2p
              ? 'Generazione moduli (P2P SYND)'
              : 'Implementazione moduli in locale',
        status: 'pending',
      },
      {
        id: 'verify',
        title:
          lang === 'en'
            ? 'Syntax, integrity & runtime smoke test'
            : 'Validazione CPU, integrità & Smoke Test',
        status: 'pending',
      },
    ];

    const setStepStatus = (
      stepId: string,
      status: AgentTaskStep['status'],
      detail?: string
    ) => {
      set((state) => ({
        agentTaskSteps: state.agentTaskSteps.map((s) =>
          s.id === stepId ? { ...s, status, ...(detail !== undefined ? { detail } : {}) } : s
        ),
      }));
    };

    set({
      agentIsBusy: true,
      agentStreamingText: '',
      agentTaskSteps: buildInitialAgentSteps(language, false),
      agentStatusText:
        language === 'en'
          ? 'Building project context & planning...'
          : 'Analisi contesto progetto e pianificazione...',
    });

    try {
      const context = await buildProjectContext();
      set({ agentProjectContext: context });

      // Carica i file prioritari [agentSelectedFilePath, ...agentOpenTabs].slice(0, 2),
      // filtrando file sensibili (.env*, *secret*, *key*, *.pem) e usando finestra +/-60 righe se il budget e' stretto (<4096 token)
      const prioritizedTabs = prioritizeActiveFilePaths(
        get().agentSelectedFilePath,
        get().agentOpenTabs,
        2
      );
      const cursorPositions = get().agentCursorPositions;
      const estimatedRemainingTokens = Math.max(
        0,
        agentRoute.recommendedNumCtx - Math.ceil((context.promptContext.length + trimmed.length) / 3.5)
      );
      const activeBudgetTokens = Math.min(agentRoute.recommendedNumCtx, estimatedRemainingTokens);
      const openSnippetsRaw = await Promise.all(
        prioritizedTabs.map(async (tabPath) => {
          const cached = get().agentOpenedFiles[tabPath];
          const fileObj = cached || (await readProjectFile(tabPath).catch(() => null));
          if (!fileObj) return null;
          return formatActiveFileForBudget({
            path: tabPath,
            content: fileObj.content,
            cursorLine: cursorPositions[tabPath] || 1,
            contextBudgetTokens: activeBudgetTokens,
            fullFileMaxChars: 2200,
          });
        })
      );
      const openFileSnippets = openSnippetsRaw.filter(
        (x): x is ActiveFileSnippet => Boolean(x)
      );

      const isLargeProject = context.totalLines > 4000 || context.fileCount > 35;
      const localAvailable = ollamaStatus.running && hasLocalModelInstalled(models, selectedModel);
      const localHwSpecs = get().hardwareSpecs;
      const localTflops = localHwSpecs?.estimatedTotalTflops || 0;
      const { routeViaP2P, eligibleWorkers } = selectAgentP2pRoute({
        leaderboard,
        requesterNodeId: nodeId,
        selectedModel,
        routingMode,
        localAvailable,
        localTflops,
        localVramGb: localHwSpecs?.gpuVramGb || 0,
        localRamGb: localHwSpecs?.ramGb || 0,
        isAppleSiliconLocal:
          Boolean(localHwSpecs?.os === 'macos' && localHwSpecs?.cpuModel.toLowerCase().includes('apple')),
        isLargeProject,
        taskCategory: agentRoute.taskCategory,
      });

      const overviewTree = get().agentProjectOverview?.tree || [];
      const projectFiles = flattenProjectFilePaths(overviewTree);
      const previousAgentMessages = get().agentMessages.slice(0, -1);
      const planningRequest = resolveAgentFollowUpRequest(
        trimmed,
        previousAgentMessages,
        language
      );
      const attachmentContext =
        agentPromptWithAttachments === trimmed
          ? ''
          : agentPromptWithAttachments.slice(trimmed.length).trim();
      let enrichedAgentPrompt =
        planningRequest === trimmed
          ? agentPromptWithAttachments
          : `${planningRequest}${attachmentContext ? `\n\n${attachmentContext}` : ''}`;
      enrichedAgentPrompt = await resolveAtMentionsAndSearchContext({
        rawPrompt: trimmed,
        basePrompt: enrichedAgentPrompt,
        context,
        projectFiles,
        terminalHistory: get().agentTerminalHistory,
        alreadyLoadedPaths: openFileSnippets.map((f) => f.path),
        language,
      });

      // Explore-first automatico stile Antigravity: se il progetto ha già file e l'utente non ha usato @mention,
      // cerca corrispondenze reali nel codice prima di formulare il piano JSON.
      const usedExplicitAt = /(?:^|\s)@[a-z0-9_./-]+/i.test(trimmed);
      if (context.fileCount > 0 && !usedExplicitAt && agentRoute.choice !== 'read_only_inquiry') {
        const prePlanKeywords = extractSearchKeywordsForPrePlan(planningRequest);
        if (prePlanKeywords.length > 0) {
          const preMatches = await searchProjectFiles(prePlanKeywords, 6).catch(() => []);
          if (preMatches.length > 0) {
            const loadedPaths = new Set([
              ...openFileSnippets.map((f) => f.path),
              ...context.mainFiles.map((f) => f.path),
            ]);
            const extraHits = preMatches.filter((m) => !loadedPaths.has(m.path)).slice(0, 5);
            if (extraHits.length > 0) {
              const grepBlock = extraHits
                .map((m) => `- ${m.path}:${m.lineNumber}: ${m.lineText}`)
                .join('\n');
              enrichedAgentPrompt = `${enrichedAgentPrompt}\n\n=== PRE-PLAN WORKSPACE GREP ===\n${grepBlock}`;
            }
          }
        }
      }

      let externalWebContext = '';
      if (agentRoute.shouldFetchWeb) {
        set({
          agentStatusText:
            language === 'en'
              ? 'Searching & reading web references / docs...'
              : 'Ricerca & lettura fonti web e docs...',
        });
        const beforeLinks = enrichedAgentPrompt;
        const linkRes = await enrichPromptWithExternalLinks(
          trimmed,
          enrichedAgentPrompt,
          language
        );
        enrichedAgentPrompt = linkRes.enrichedPrompt;
        externalWebContext = enrichedAgentPrompt.slice(beforeLinks.length).trim();
        const linkWarn = buildExternalLinksWarningMessage(linkRes.fetchedLinks, language);
        if (linkWarn) {
          set((state) => ({
            agentMessages: [
              ...state.agentMessages,
              {
                id: `agent-link-warn-${Date.now()}`,
                role: 'system',
                content: linkWarn,
                timestamp: Date.now(),
              },
            ],
          }));
        }
      }

      const excludeFromRagPaths = Array.from(
        new Set([
          ...openFileSnippets.map((f) => f.path),
          ...context.mainFiles.slice(0, 4).map((f) => f.path),
        ])
      );
      const ragRes =
        agentRoute.ragBudget === 'none'
          ? { contextBlock: '', hits: [] }
          : await resolveProjectRagContext({
              rawPrompt: planningRequest,
              excludePaths: excludeFromRagPaths,
              ollamaUrl,
              topK: agentRoute.ragBudget === 'light' ? 3 : 6,
              maxChars: agentRoute.ragBudget === 'light' ? 2500 : 6000,
            });

      // Modalita' ispezione/diagnosi sola lettura: risponde direttamente senza pianificare o modificare file su disco
      if (agentRoute.choice === 'read_only_inquiry' && planningRequest === trimmed) {
        const readOnlySystem = `${buildChatResponsePolicy(language)}\n${
          language === 'en'
            ? `Read-only diagnostic mode on project "${context.projectName}". Explain clearly using only verified context; do NOT output file write blocks.`
            : `Modalità diagnostica in sola lettura sul progetto "${context.projectName}". Spiega chiaramente basandoti solo sul contesto reale; NON proporre modifiche o blocchi di scrittura file.`
        }`;
        const snippetsText = openFileSnippets
          .map((f) => `--- ${f.path} ---\n${f.content}`)
          .join('\n\n');
        const readOnlyPrompt = [
          enrichedAgentPrompt,
          snippetsText ? `=== OPEN FILES ===\n${snippetsText}` : '',
          ragRes.contextBlock,
        ]
          .filter(Boolean)
          .join('\n\n');
        const readOnlyCtx = Math.min(
          8192,
          Math.max(
            agentRoute.recommendedNumCtx,
            Math.ceil((readOnlySystem.length + readOnlyPrompt.length) / 3 / 1024) * 1024 + 1024
          )
        );
        set({
          agentStatusText:
            language === 'en'
              ? 'Inspecting project (read-only)...'
              : 'Analisi progetto (sola lettura)...',
        });

        let readOnlyAnswer = '';
        let readOnlyCost = 0;
        let readOnlyModel = effectiveAgentModel;
        if (routeViaP2P && nodeId) {
          try {
            const remoteRes = await dispatchRemoteWithRetry({
              sessionId: `agent-ro-${Date.now()}`,
              requesterNodeId: nodeId,
              authToken,
              prompt: readOnlyPrompt,
              model: effectiveAgentModel,
              language,
              systemOverride: readOnlySystem,
              temperature: agentRoute.samplingProfile.temperature,
              repeatPenalty: agentRoute.samplingProfile.repeatPenalty,
              repeatLastN: agentRoute.samplingProfile.repeatLastN,
              maxTokens: agentRoute.recommendedMaxTokens,
              numCtx: readOnlyCtx,
              phase: 'draft',
              hasAlternativeWorker: eligibleWorkers.length > 1,
              modelStrategy:
                agentHasImages && isVisionCapableModel(effectiveAgentModel) ? 'exact' : 'best-fit',
              taskCategory: agentRoute.taskCategory,
              emitStream: true,
              onAssigned: (info) => {
                if (info.model) readOnlyModel = info.model;
              },
              onChunk: (token) => {
                if (token) get().appendStreamToken(token);
              },
              images: agentHasImages ? agentImages : undefined,
            });
            readOnlyAnswer = remoteRes.fullResponse;
            readOnlyCost = remoteRes.settlement?.creditsTransferred || 0;
            if (typeof remoteRes.settlement?.requesterBalanceAfter === 'number') {
              set({ credits: remoteRes.settlement.requesterBalanceAfter });
            }
          } catch (remoteReadErr) {
            if (ollamaStatus.running && models.length > 0 && routingMode === 'auto') {
              const fallbackModel = resolveLocalBestFitModel(
                models,
                get().hardwareSpecs,
                effectiveAgentModel,
                agentHasImages,
                agentRoute.taskCategory
              );
              readOnlyModel = fallbackModel;
              set({ agentStreamingText: '' });
              readOnlyAnswer = await generateCode({
                prompt: readOnlyPrompt,
                model: fallbackModel,
                ollamaUrl,
                language,
                systemOverride: readOnlySystem,
                temperature: agentRoute.samplingProfile.temperature,
                repeatPenalty: agentRoute.samplingProfile.repeatPenalty,
                repeatLastN: agentRoute.samplingProfile.repeatLastN,
                maxTokens: agentRoute.recommendedMaxTokens,
                numCtx: readOnlyCtx,
                emitStream: true,
                images:
                  agentHasImages && isVisionCapableModel(fallbackModel)
                    ? agentImages
                    : undefined,
              });
            } else {
              throw remoteReadErr;
            }
          }
        } else {
          if (!ollamaStatus.running) {
            throw new Error(
              language === 'en'
                ? 'Ollama is offline and no remote P2P worker is available.'
                : 'Ollama è offline e non ci sono worker P2P disponibili.'
            );
          }
          const localModel = resolveLocalBestFitModel(
            models,
            get().hardwareSpecs,
            effectiveAgentModel,
            agentHasImages,
            agentRoute.taskCategory
          );
          readOnlyModel = localModel;
          readOnlyAnswer = await generateCode({
            prompt: readOnlyPrompt,
            model: localModel,
            ollamaUrl,
            language,
            systemOverride: readOnlySystem,
            temperature: agentRoute.samplingProfile.temperature,
            repeatPenalty: agentRoute.samplingProfile.repeatPenalty,
            repeatLastN: agentRoute.samplingProfile.repeatLastN,
            maxTokens: agentRoute.recommendedMaxTokens,
            numCtx: readOnlyCtx,
            emitStream: true,
            images:
              agentHasImages && isVisionCapableModel(localModel) ? agentImages : undefined,
          });
        }

        set((state) => ({
          agentIsBusy: false,
          agentStreamingText: '',
          agentStatusText: null,
          agentTaskSteps: state.agentTaskSteps.map((s) =>
            s.id === 'explore' ? { ...s, status: 'done' } : s
          ),
          agentMessages: [
            ...state.agentMessages,
            {
              id: `agent-ro-${Date.now()}`,
              role: 'assistant',
              model: readOnlyModel,
              content:
                readOnlyAnswer.trim() ||
                (language === 'en'
                  ? 'Inspection finished with no findings.'
                  : 'Analisi completata senza risultati.'),
              creditsCost: readOnlyCost > 0 ? readOnlyCost : undefined,
              timestamp: Date.now(),
            },
          ],
        }));
        return;
      }

      const deterministicClarification =
        agentRoute.choice !== 'read_only_inquiry'
          ? detectAmbiguousAgentRequest(planningRequest, context.fileCount, language)
          : null;
      if (deterministicClarification) {
        const clarifyPlanId = `plan-${Date.now()}`;
        const clarifyPlan: AgentActionPlan = {
          id: clarifyPlanId,
          prompt: enrichedAgentPrompt,
          rawPrompt: planningRequest,
          explanation: deterministicClarification.question,
          files: [],
          commands: [],
          clarificationQuestion: deterministicClarification.question,
          clarificationOptions: deterministicClarification.options,
          status: 'awaiting_confirmation',
          routedViaNetwork: false,
        };
        set((state) => ({
          agentIsBusy: false,
          agentStreamingText: '',
          agentStatusText: null,
          agentTaskSteps: state.agentTaskSteps.map((s) =>
            s.id === 'explore'
              ? { ...s, status: 'done' }
              : s.id === 'plan'
                ? { ...s, status: 'in_progress', detail: language === 'en' ? 'Clarification' : 'Chiarimento' }
                : s
          ),
          agentMessages: [
            ...state.agentMessages,
            {
              id: `agent-clarify-${Date.now()}`,
              role: 'assistant',
              model: selectedModel,
              content: deterministicClarification.question,
              plan: clarifyPlan,
              timestamp: Date.now(),
            },
          ],
        }));
        return;
      }

      setStepStatus('explore', 'done');
      setStepStatus(
        'plan',
        'in_progress',
        routeViaP2P ? `P2P (${eligibleWorkers.length} peer)` : selectedModel
      );

      if (agentRoute.preferSurgicalPatch) {
        enrichedAgentPrompt = `${enrichedAgentPrompt}\n\n${buildSurgicalPatchDirective(language)}`;
      }

      const conversationHistory =
        planningRequest === trimmed
          ? formatRecentAgentHistoryForPrompt(previousAgentMessages)
          : '';
      const systemPrompt = buildAgentSystemPrompt(context, language);
      const useTaskProfile = isTaskProfileEnabled();
      const planJsonSchema = useTaskProfile ? TASK_PROFILE_JSON_SCHEMA : AGENT_PLAN_JSON_SCHEMA;
      const planPrompt = useTaskProfile
        ? buildTaskProfilePrompt(
            enrichedAgentPrompt,
            context,
            language,
            openFileSnippets,
            conversationHistory,
            ragRes.contextBlock
          )
        : buildAgentPlanPrompt(
            enrichedAgentPrompt,
            context,
            language,
            openFileSnippets,
            conversationHistory,
            ragRes.contextBlock
          );
      const adaptivePlanCtx = Math.min(
        10240,
        Math.max(
          agentRoute.recommendedNumCtx,
          4096,
          Math.ceil((systemPrompt.length + planPrompt.length) / 3 / 1024) * 1024 + 1024
        )
      );

      let rawPlanText = '';
      let planCost = 0;
      let usedP2PPlan = false;

      if (routeViaP2P && nodeId) {
        set({
          agentStatusText:
            language === 'en'
              ? 'Planning via P2P network (E2E)...'
              : 'Pianificazione su rete P2P (E2E)...',
        });
        try {
          const remoteRes = await dispatchRemoteWithRetry({
            sessionId: `agent-plan-${Date.now()}`,
            requesterNodeId: nodeId,
            authToken,
            prompt: planPrompt,
            model: effectiveAgentModel,
            language,
            systemOverride: systemPrompt,
            temperature: 0.1,
            jsonSchema: planJsonSchema,
            maxTokens: 900,
            numCtx: adaptivePlanCtx,
            phase: 'draft',
            hasAlternativeWorker: eligibleWorkers.length > 1,
            modelStrategy:
              agentHasImages && isVisionCapableModel(effectiveAgentModel) ? 'exact' : 'best-fit',
            taskCategory: agentRoute.taskCategory,
            executionMode: 'agentic',
            emitStream: false,
            images: agentHasImages ? agentImages : undefined,
          });
          rawPlanText = remoteRes.fullResponse;
          planCost = remoteRes.settlement?.creditsTransferred || 0;
          usedP2PPlan = true;
        } catch (remotePlanErr) {
          if (ollamaStatus.running && models.length > 0 && routingMode === 'auto') {
            const fallbackModel = resolveLocalBestFitModel(
              models,
              get().hardwareSpecs,
              effectiveAgentModel,
              agentHasImages,
              agentRoute.taskCategory,
              'agentic'
            );
            rawPlanText = await generateCode({
              prompt: planPrompt,
              model: fallbackModel,
              ollamaUrl,
              language,
              systemOverride: systemPrompt,
              temperature: 0.1,
              jsonSchema: planJsonSchema,
              maxTokens: 900,
              numCtx: adaptivePlanCtx,
              emitStream: false,
              images: agentHasImages ? agentImages : undefined,
            });
          } else {
            throw remotePlanErr;
          }
        }
      } else {
        if (!ollamaStatus.running) {
          throw new Error(
            language === 'en'
              ? 'Ollama is offline and no remote P2P worker is available.'
              : 'Ollama è offline e non ci sono worker P2P disponibili.'
          );
        }
        const planModel = resolveLocalBestFitModel(
          models,
          get().hardwareSpecs,
          effectiveAgentModel,
          agentHasImages,
          agentRoute.taskCategory,
          'agentic'
        );
        rawPlanText = await generateCode({
          prompt: planPrompt,
          model: planModel,
          ollamaUrl,
          language,
          systemOverride: systemPrompt,
          temperature: 0.1,
          jsonSchema: planJsonSchema,
          maxTokens: 900,
          numCtx: adaptivePlanCtx,
          emitStream: false,
          images:
            agentHasImages && isVisionCapableModel(planModel)
              ? agentImages
              : undefined,
        });
      }

      const taskProfile = useTaskProfile ? parseTaskProfile(rawPlanText) : null;
      if (taskProfile) {
        const validation = validatePlanAgainstProfile(taskProfile, projectFiles);
        if (!validation.ok) {
          recordDebugLog({
            level: 'warn',
            source: 'task-profile',
            message: `Plan validation issues: ${validation.issues.join(' | ')}`,
          });
        }
      }
      const parsedPlan = taskProfile
        ? profileToLegacyPlan(taskProfile, planningRequest)
        : enforceGreenfieldWebAppPlan(
            enforceBookPdfAssemblyPlan(
              parseAgentPlanResponse(rawPlanText, planningRequest),
              planningRequest,
              projectFiles
            ),
            planningRequest,
            projectFiles
          );
      if (
        parsedPlan.clarificationQuestion &&
        parsedPlan.files.length === 0 &&
        agentRoute.choice !== 'read_only_inquiry'
      ) {
        const clarifyPlanId = `plan-${Date.now()}`;
        const clarifyPlan: AgentActionPlan = {
          id: clarifyPlanId,
          prompt: enrichedAgentPrompt,
          rawPrompt: planningRequest,
          externalContext: externalWebContext || undefined,
          explanation: parsedPlan.clarificationQuestion,
          files: [],
          commands: [],
          clarificationQuestion: parsedPlan.clarificationQuestion,
          clarificationOptions: parsedPlan.clarificationOptions,
          status: 'awaiting_confirmation',
          routedViaNetwork: usedP2PPlan,
          creditsCost: planCost > 0 ? planCost : undefined,
        };
        set((state) => ({
          agentIsBusy: false,
          agentStreamingText: '',
          agentStatusText: null,
          agentTaskSteps: state.agentTaskSteps.map((s) =>
            s.id === 'plan'
              ? {
                  ...s,
                  status: 'in_progress',
                  detail: language === 'en' ? 'Clarification' : 'Chiarimento',
                }
              : s
          ),
          agentMessages: [
            ...state.agentMessages,
            {
              id: `agent-clarify-llm-${Date.now()}`,
              role: 'assistant',
              model: selectedModel,
              content: parsedPlan.clarificationQuestion!,
              plan: clarifyPlan,
              timestamp: Date.now(),
            },
          ],
        }));
        return;
      }

      const planId = `plan-${Date.now()}`;
      planRouteChoiceCache.set(planId, agentRoute.choice);
      if (ragRes.contextBlock) {
        planRagContextCache.set(planId, ragRes.contextBlock);
      }
      const annotatedFiles = annotatePlanFilesWithProfiles(
        parsedPlan.files,
        planningRequest
      );
      const planObj: AgentActionPlan = {
        id: planId,
        prompt: enrichedAgentPrompt,
        rawPrompt: planningRequest,
        externalContext: externalWebContext || undefined,
        explanation: parsedPlan.explanation,
        files: annotatedFiles,
        commands: parsedPlan.commands,
        commitMessage: parsedPlan.commitMessage,
        status: 'awaiting_confirmation',
        routedViaNetwork: usedP2PPlan,
        creditsCost: planCost > 0 ? planCost : undefined,
        taskProfile: taskProfile || undefined,
      };

      const fileSummaryLines =
        planObj.files.length > 0
          ? planObj.files
              .map((f) => `- **${f.action.toUpperCase()}** \`${f.path}\`${f.summary ? `: ${f.summary}` : ''}`)
              .join('\n')
          : language === 'en'
            ? '- (Target files will be determined during execution)'
            : '- (I file esatti verranno determinati in esecuzione)';

      set((state) => ({
        agentIsBusy: false,
        agentStreamingText: '',
        agentStatusText: null,
        agentTaskSteps: state.agentTaskSteps.map((s) =>
          s.id === 'plan'
            ? {
                ...s,
                status: 'done',
                detail: `${planObj.files.length} file`,
              }
            : s.id === 'execute'
              ? {
                  ...s,
                  title:
                    language === 'en'
                      ? usedP2PPlan || routeViaP2P
                        ? 'Generate modules (P2P SYND)'
                        : 'Implement modules locally'
                      : usedP2PPlan || routeViaP2P
                        ? 'Generazione moduli (P2P SYND)'
                        : 'Implementazione moduli in locale',
                  detail:
                    usedP2PPlan || routeViaP2P
                      ? `${eligibleWorkers.length} peer`
                      : selectedModel,
                }
              : s
        ),
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-plan-${Date.now()}`,
            role: 'assistant',
            model: selectedModel,
            content: `${planObj.explanation}\n\n${fileSummaryLines}${
              planObj.commands.length > 0
                ? `\n\n💻 ${planObj.commands.map((c) => `\`${c}\``).join(', ')}`
                : ''
            }`,
            plan: planObj,
            timestamp: Date.now(),
          },
        ],
      }));

      const safeToAutoExecute =
        agentRoute.allowAutoExecution && !isDestructiveAgentPlan(planObj);

      if (
        (agentPermissionMode === 'full-auto' || agentPermissionMode === 'semi-auto') &&
        safeToAutoExecute
      ) {
        await get().proceedAgentPlan(planId);
      } else if (
        (agentPermissionMode === 'full-auto' || agentPermissionMode === 'semi-auto') &&
        !safeToAutoExecute
      ) {
        set((state) => ({
          agentMessages: [
            ...state.agentMessages,
            {
              id: `agent-guard-${Date.now()}`,
              role: 'system',
              content:
                language === 'en'
                  ? '⚠ Pre-router safety guard: automatic execution paused because the request is ambiguous or potentially destructive. Please review the plan and confirm manually.'
                  : '⚠ Protezione Pre-Router: esecuzione automatica sospesa perché la richiesta è ambigua o potenzialmente distruttiva. Verifica il piano e conferma manualmente.',
              timestamp: Date.now(),
            },
          ],
        }));
      }
    } catch (err) {
      set((state) => ({
        agentIsBusy: false,
        agentStreamingText: '',
        agentStatusText: null,
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-err-${Date.now()}`,
            role: 'assistant',
            content: extractErrorMessage(err, 'Errore pianificazione Agent Mode.'),
            timestamp: Date.now(),
            isError: true,
          },
        ],
      }));
    }
  },

  proceedAgentPlan: async (planId: string) => {
    const planMsg = get().agentMessages.find((m) => m.plan?.id === planId);
    const plan = planMsg?.plan;
    if (!plan || plan.status === 'executing' || plan.status === 'cancelled') return;
    const pdfBuilderTarget = plan.files.find((file) =>
      /(?:^|\/)build_pdf\.py$/i.test(file.path)
    )?.path;
    const isPdfAssemblyTask =
      isBookPdfAssemblyRequest(plan.prompt) || Boolean(pdfBuilderTarget);

    const {
      language,
      selectedModel,
      ollamaUrl,
      ollamaStatus,
      models,
      routingMode,
      deepLoopLevel,
      nodeId,
      authToken,
      leaderboard,
      agentPermissionMode,
    } = get();

    const updatePlanState = (patch: Partial<AgentActionPlan>) => {
      set((state) => ({
        agentMessages: state.agentMessages.map((m) =>
          m.plan?.id === planId ? { ...m, plan: { ...m.plan!, ...patch } } : m
        ),
      }));
    };

    const setExecStepStatus = (
      stepId: string,
      status: AgentTaskStep['status'],
      detail?: string
    ) => {
      set((state) => ({
        agentTaskSteps: state.agentTaskSteps.map((s) =>
          s.id === stepId ? { ...s, status, ...(detail !== undefined ? { detail } : {}) } : s
        ),
      }));
    };

    updatePlanState({ status: 'executing' });
    const trackedChoice = planRouteChoiceCache.get(planId);
    if (trackedChoice) {
      recordPreRouteCalibration(trackedChoice, true);
      planRouteChoiceCache.delete(planId);
    }
    // Contratto piano↔azione: un piano senza file dichiarati (o instradato in sola lettura) NON deve
    // produrre scritture. `planReadOnly` è il vincolo duro applicato al gate di scrittura; il flag
    // `readOnlyWritesBlocked` segnala che il modello ha comunque tentato di scrivere (mismatch).
    const planReadOnly = isReadOnlyAgentPlan({
      routeChoice: trackedChoice,
      files: plan.files,
    });
    let readOnlyWritesBlocked = false;
    let readOnlyBlockedCount = 0;
    let readOnlyBlockReason: string | undefined;
    set((state) => ({
      agentIsBusy: true,
      agentStreamingText: '',
      agentTaskSteps:
        state.agentTaskSteps.length > 0
          ? state.agentTaskSteps.map((s) =>
              s.id === 'explore' || s.id === 'plan'
                ? { ...s, status: 'done' }
                : s.id === 'execute'
                  ? { ...s, status: 'in_progress' }
                  : { ...s, status: 'pending', detail: undefined }
            )
          : [
              {
                id: 'explore',
                title:
                  language === 'en'
                    ? 'Inspect project, runtimes & references'
                    : 'Analisi progetto, runtime & riferimenti',
                status: 'done',
              },
              {
                id: 'plan',
                title:
                  language === 'en' ? 'Design architecture & plan' : 'Pianificazione architettura',
                status: 'done',
              },
              {
                id: 'execute',
                title:
                  language === 'en' ? 'Implement modules' : 'Implementazione moduli',
                status: 'in_progress',
              },
              {
                id: 'verify',
                title:
                  language === 'en'
                    ? 'Syntax, integrity & runtime smoke test'
                    : 'Validazione CPU, integrità & Smoke Test',
                status: 'pending',
              },
            ],
      agentStatusText:
        language === 'en' ? 'Creating Git checkpoint...' : 'Creazione checkpoint Git...',
    }));

    try {
      const [checkpoint, context] = await Promise.all([
        createGitCheckpoint(),
        buildProjectContext(),
      ]);

      // Carica in parallelo il contenuto attuale dei file pianificati + tab aperte + sorgenti principali nei progetti compatti
      const allTreeFiles = flattenProjectFilePaths(
        get().agentProjectOverview?.tree || []
      ).filter(
        (p) =>
          !/^(?:relative\/(?:path|dir)\/|package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$)/i.test(
            p
          )
      );
      const compactAutoPaths =
        context.fileCount <= 12 && context.totalLines <= 2500
          ? allTreeFiles
              .filter((p) =>
                /\.(?:html?|css|scss|js|mjs|ts|tsx|jsx|json|py|rs|md)$/i.test(p)
              )
              .slice(0, 8)
          : [];

      const plannedSet = new Set(plan.files.map((f) => f.path));
      const extraCandidatePaths = Array.from(
        new Set([...get().agentOpenTabs, ...compactAutoPaths])
      ).filter((p) => !plannedSet.has(p));

      const allTargetDescriptors = [
        ...plan.files,
        ...extraCandidatePaths
          .slice(0, 6)
          .map((p) => ({ path: p, action: 'reference', summary: '' })),
      ];

      const MAX_REFERENCE_FILE_CHARS = 1800;
      const MAX_TOTAL_REFERENCE_CHARS = 6000;
      let totalReferenceChars = 0;

      const originalContents = new Map<string, { existed: boolean; content: string }>();
      const rawTargetFiles = await Promise.all(
        allTargetDescriptors.map(async (f) => {
          if (f.action === 'create') {
            originalContents.set(f.path, { existed: false, content: '' });
            return { path: f.path, action: f.action };
          }
          try {
            const loaded = await readProjectFile(f.path);
            originalContents.set(f.path, { existed: true, content: loaded.content });
            return {
              path: f.path,
              action: f.action,
              currentContent: loaded.content,
            };
          } catch {
            originalContents.set(f.path, { existed: false, content: '' });
            return { path: f.path, action: f.action };
          }
        })
      );

      const targetFiles = rawTargetFiles.reduce<
        Array<{ path: string; action: string; currentContent?: string }>
      >((acc, f) => {
        if (f.action !== 'reference') {
          acc.push(f);
          return acc;
        }
        if (totalReferenceChars >= MAX_TOTAL_REFERENCE_CHARS || !f.currentContent) {
          return acc;
        }
        const remaining = MAX_TOTAL_REFERENCE_CHARS - totalReferenceChars;
        const limit = Math.min(MAX_REFERENCE_FILE_CHARS, remaining);
        const clipped =
          f.currentContent.length > limit
            ? `${f.currentContent.slice(0, limit)}\n... [estratto di riferimento troncato]`
            : f.currentContent;
        totalReferenceChars += clipped.length;
        acc.push({ ...f, currentContent: clipped });
        return acc;
      }, []);

      const planSummaryText = [
        plan.explanation,
        ...plan.files.map((f) => `${f.action}: ${f.path} (${f.summary})`),
      ].join('\n');

      const systemPrompt = buildAgentSystemPrompt(context, language);
      const planTaskCategory = evaluatePromptRoute({
        prompt: plan.rawPrompt || plan.prompt,
        mode: 'agent',
      }).taskCategory;
      const isLargeProject = context.totalLines > 4000 || context.fileCount > 35;
      const localAvailable = ollamaStatus.running && hasLocalModelInstalled(models, selectedModel);
      const localHwSpecs = get().hardwareSpecs;
      const localTflops = localHwSpecs?.estimatedTotalTflops || 0;
      const { routeViaP2P, eligibleWorkers } = selectAgentP2pRoute({
        leaderboard,
        requesterNodeId: nodeId,
        selectedModel,
        routingMode,
        localAvailable,
        localTflops,
        localVramGb: localHwSpecs?.gpuVramGb || 0,
        localRamGb: localHwSpecs?.ramGb || 0,
        isAppleSiliconLocal:
          Boolean(localHwSpecs?.os === 'macos' && localHwSpecs?.cpuModel.toLowerCase().includes('apple')),
        isLargeProject,
        taskCategory: planTaskCategory,
      });
      const shouldUseP2PExec = Boolean(plan.routedViaNetwork) || routeViaP2P;

      let totalCreditsCost = plan.creditsCost || 0;
      let previousError: string | undefined;
      // Distingue la CAUSA dell'ultimo errore: una patch chirurgica non allineata (SEARCH senza
      // match, scrittura troncata, blocco static review) va recuperata con una riscrittura completa;
      // un errore di compilazione/validazione (es. `cargo check`) va invece corretto con una patch
      // chirurgica mirata sulle righe incriminate, altrimenti il modello riscrive l'intero file e
      // introduce regressioni (riordini, cancellazioni collaterali).
      let previousErrorFromPatchFailure = false;
      const loopDetector = new StateLoopDetector();
      let loopHaltedReason: string | undefined;
      let finalSummary = '';
      let lastCommandFailed = false;
      let regressionTestRequirementFired = false;
      // Fix 3.49 (classe 5): il test di regressione è presente ma NON significativo (passa anche sul
      // codice pre-fix). Stato distinto da `regressionTestRequirementFired` per non essere azzerato
      // dal reset di fine piano (che riguarda solo il caso "test mancante").
      let regressionTestRedCheckFailed = false;
      let pdfOutputVerified = false;
      const executedCommands: CommandOutputResult[] = [];
      const investigationNotesList: string[] = [];
      const writtenFilesThisPlan = new Set<string>();
      const previousAttemptFileContents = new Map<string, string>();
      const readFilePaths = new Set<string>();
      const fetchedUrls = new Set<string>();
      const searchedQueries = new Set<string>();
      const probedCommands = new Set<string>();
      const searchedCtxQueries = new Set<string>();
      let latestContextIndexBadge: ContextIndexBadgeInfo | undefined;
      const pendingStatus: AgentPendingChange['status'] =
        agentPermissionMode === 'full-auto' ? 'accepted' : 'pending';

      const plannedWriteTargets = plan.files.filter(
        (f) => f.action !== 'delete'
      );

      const upsertTargetFileContent = (relPath: string, nextContent: string, action = 'modify') => {
        const idx = targetFiles.findIndex((t) => t.path === relPath);
        if (idx >= 0) {
          targetFiles[idx] = { ...targetFiles[idx], currentContent: nextContent };
        } else {
          targetFiles.push({ path: relPath, action, currentContent: nextContent });
        }
      };

      let patchErrorThisPass: string | undefined;
      // Fix 3.43 (E): esito dell'ultima verifica post-scrittura (compilazione + test del progetto)
      // che è stata effettivamente eseguita. Persiste tra i tentativi così che un fallimento NON
      // venga dimenticato quando il tentativo successivo non produce nuove scritture — caso in cui
      // la verifica verrebbe altrimenti saltata, facendo chiudere la run come "completata" con i
      // test ancora rossi (non-convergenza).
      let pendingVerificationError: string | undefined;
      const reportedStaticReviewNotes = new Set<string>();

      // Nome del crate Rust del progetto (package name del Cargo.toml, con `-`→`_`), usato per
      // riscrivere i `crate::` dei test di integrazione verso il nome reale della libreria.
      let rustCrateNameCache: string | null | undefined;
      const resolveRustCrateName = async (): Promise<string | undefined> => {
        if (rustCrateNameCache !== undefined) return rustCrateNameCache ?? undefined;
        let name: string | null = null;
        try {
          const manifest = await readProjectFile('Cargo.toml');
          const m = /\[package\][\s\S]*?^\s*name\s*=\s*["']([^"']+)["']/m.exec(manifest.content);
          if (m) name = m[1];
        } catch {
          /* nessun Cargo.toml */
        }
        if (!name) {
          const root = get().agentProjectOverview?.projectRoot;
          if (root) name = root.split(/[\\/]/).filter(Boolean).pop() || null;
        }
        rustCrateNameCache = name;
        return name ?? undefined;
      };

      // E0616: raccoglie i nomi acceduti come `.campo` negli ALTRI file del progetto (target
      // pianificati + modifiche già in pending). Serve a rendere `pub` i campi privati di un
      // `pub struct` letti da un modulo/crate diverso, senza allargare la visibilità di campi
      // realmente privati.
      const collectExternalFieldAccesses = (
        excludePath: string,
        pendingMap: Record<string, AgentPendingChange>
      ): Set<string> => {
        const names = new Set<string>();
        const bodies: string[] = [];
        for (const tf of targetFiles) {
          if (tf.path !== excludePath && typeof tf.currentContent === 'string') {
            bodies.push(tf.currentContent);
          }
        }
        for (const [p, change] of Object.entries(pendingMap)) {
          if (p !== excludePath && typeof change.proposedContent === 'string') {
            bodies.push(change.proposedContent);
          }
        }
        for (const body of bodies) {
          for (const m of body.matchAll(/\.([A-Za-z_][A-Za-z0-9_]*)/g)) names.add(m[1]);
        }
        return names;
      };

      const lockedTestPaths = new Set<string>();
      const cpuFastPathSatisfiedPaths = new Set<string>();
      let preVerifiedRedTestPath: string | null = null;

      const emitGuardInterception = (
        kind: AgentGuardKind,
        filePath: string,
        rawReason: string
      ) => {
        const event = buildGuardInterceptionEvent({
          kind,
          filePath,
          rawReason,
          language,
        });
        set((state) => ({
          agentMessages: upsertCoalescedGuardMessage(state.agentMessages, event, planId),
        }));
      };

      const commitWriteToProject = async (
        filePath: string,
        nextContent: string,
        pendingMap: Record<string, AgentPendingChange>,
        touchedPathsOut?: string[],
        options?: { unclosed?: boolean }
      ): Promise<boolean> => {
        // Guardia read-only (coerenza piano↔azione): il piano ha dichiarato 0 file, quindi nessuna
        // scrittura è ammessa. Blocca PRIMA di toccare il disco e registra il mismatch. NON
        // impostiamo `patchErrorThisPass` (servirebbe a marcare `lastCommandFailed` e salterebbe i
        // comandi read-only pianificati, es. `cargo test`): il mismatch è segnalato a fine piano.
        if (planReadOnly) {
          readOnlyWritesBlocked = true;
          readOnlyBlockedCount += 1;
          readOnlyBlockReason = `Blocked write to "${filePath}": the plan declared 0 files (read-only), so the agent must not modify the project.`;
          recordDebugLog({ level: 'warn', source: 'Read-Only Guard', message: readOnlyBlockReason });
          emitGuardInterception('read_only', filePath, readOnlyBlockReason);
          return false;
        }

        const lockedViolation = checkLockedTestWriteViolation(filePath, lockedTestPaths);
        if (lockedViolation) {
          patchErrorThisPass = lockedViolation;
          recordDebugLog({
            level: 'warn',
            source: 'Locked Test Guard',
            message: lockedViolation,
          });
          emitGuardInterception('locked_test', filePath, lockedViolation);
          return false;
        }

        let orig = originalContents.get(filePath);
        if (!orig) {
          try {
            const existing = await readProjectFile(filePath);
            orig = { existed: true, content: existing.content };
          } catch {
            orig = { existed: false, content: '' };
          }
          originalContents.set(filePath, orig);
        }
        if (options?.unclosed && orig.existed && orig.content.length > 200) {
          patchErrorThisPass = `Write for "${filePath}" was truncated before <<<END_SYND_WRITE>>> (${nextContent.length} chars emitted). Use compact <<<SYND_EDIT>>> patches or close <<<END_SYND_WRITE>>> properly so existing code is not truncated.`;
          emitGuardInterception('elision_shrink', filePath, patchErrorThisPass);
          return false;
        }

        // Guardia anti-elisione: se il modello "riassume" il file con un segnaposto al posto del
        // contenuto completo, scriverlo cancellerebbe codice reale. Rifiutiamo e chiediamo il file intero.
        const elisionReason = detectElidedOrPlaceholderContent(nextContent);
        if (elisionReason) {
          patchErrorThisPass = `Write for "${filePath}" contains an elision placeholder (${elisionReason}) instead of the complete content. Re-emit the FULL file inside <<<SYND_WRITE>>>, or apply minimal <<<SYND_EDIT>>> patches.`;
          recordDebugLog({ level: 'warn', source: 'Elision Guard', message: patchErrorThisPass });
          emitGuardInterception('elision_shrink', filePath, patchErrorThisPass);
          return false;
        }

        // Guardia contenuto (Fix 3.41): copre il risultato SIA di <<<SYND_WRITE>>> sia di
        // <<<SYND_EDIT>>>. (A) rifiuta il testo di una diff/patch incollato al posto del file;
        // (B) rifiuta un manifest JSON (es. package.json) sintatticamente invalido prodotto da una
        // patch. Registrando `patchErrorThisPass` l'agente riceve un errore e riprova, invece di
        // committare un file corrotto che passerebbe la sola compilazione (compile-only).
        const invalidContentReason = detectInvalidAgentFileContent(filePath, nextContent);
        if (invalidContentReason) {
          patchErrorThisPass = `Write for "${filePath}" rejected: ${invalidContentReason}. Emit the COMPLETE file content inside <<<SYND_WRITE>>> (never a diff/patch), and keep JSON manifests (package.json) syntactically valid.`;
          recordDebugLog({ level: 'warn', source: 'Content Guard', message: patchErrorThisPass });
          emitGuardInterception('content_diff', filePath, patchErrorThisPass);
          return false;
        }

        // Guardia "contratto di test" (Fix 3.42; estesa ai file NUOVI in Fix 3.50): il modello
        // tende a far tacere il compilatore mutando l'API pubblica e poi adattando i test, oppure
        // sostituendo il runner con uno non installato (`node --test` → `vitest`). Sui file
        // PRE-ESISTENTI il test è la specifica: rifiutiamo il cambio di runner in package.json e il
        // cambio di framework in un file di test. Sui file NUOVI rifiutiamo un test che usa globali
        // di un framework non importato (es. `describe`/`it`/`expect` di Jest): non compila
        // (`TS2593`/`TS2304`) e impedirebbe la convergenza del piano.
        if ((orig.existed && orig.content) || (!orig.existed && isTestFilePath(filePath))) {
          const contractViolation = detectTestContractViolation(filePath, orig.content, nextContent);
          if (contractViolation) {
            patchErrorThisPass = `Write for "${filePath}" rejected: ${contractViolation}. The tests/runner are the spec: fix the SOURCE under test, and make any test file IMPORT its test functions from the runner the project already uses (do not rely on undeclared jest/mocha globals like \`describe\`/\`it\`/\`expect\` — they are not installed here and the file will not compile).`;
            recordDebugLog({
              level: 'warn',
              source: 'Test Contract Guard',
              message: patchErrorThisPass,
            });
            emitGuardInterception('test_contract', filePath, contractViolation);
            return false;
          }
        }

        // Guardia "mutazione dipendenze" (Fix 3.43 F): riscrivere un package.json pre-esistente
        // aggiungendo NUOVE dipendenze non richieste (es. `eslint` mai usato) è un anti-pattern:
        // rompe lockfile/`npm ci` e allontana l'agente dalla causa reale. L'aggiunta è ammessa solo
        // se la richiesta dell'utente la menziona esplicitamente.
        if (orig.existed && orig.content) {
          const depMutation = detectUnrequestedDependencyAddition(
            filePath,
            orig.content,
            nextContent,
            corePlanPrompt
          );
          if (depMutation) {
            patchErrorThisPass = `Write for "${filePath}" rejected: ${depMutation}. Do not add dependencies the project did not already declare — fix the SOURCE or the test that fails instead.`;
            recordDebugLog({
              level: 'warn',
              source: 'Dependency Guard',
              message: patchErrorThisPass,
            });
            emitGuardInterception('dependency_mutation', filePath, depMutation);
            return false;
          }
        }

        // Guardia "contratto API pubblica" (Fix 3.44): cambiare la firma di una funzione esportata
        // (tipi dei parametri o tipo di ritorno) su un modulo pre-esistente per far tacere il
        // compilatore muta l'API pubblica: i test — la specifica — restano rossi. Rifiuta il write
        // con feedback mirato, salvo richiesta esplicita di cambio firma/API.
        if (orig.existed && orig.content) {
          const apiMutation = detectPublicApiSignatureMutation(
            filePath,
            orig.content,
            nextContent,
            corePlanPrompt
          );
          if (apiMutation) {
            patchErrorThisPass = `Write for "${filePath}" rejected: ${apiMutation}.`;
            recordDebugLog({
              level: 'warn',
              source: 'API Contract Guard',
              message: patchErrorThisPass,
            });
            emitGuardInterception('api_contract', filePath, apiMutation);
            return false;
          }
        }

        // Guardia "mascheratura del sintomo" (Fix 3.47): su un bug report che descrive un RISULTATO
        // errato su un input VALIDO (es. importi negativi/rimborsi), rifiutare l'input con un `throw`
        // aggiunto MASCHERA il sintomo invece di correggere il calcolo — e i test esistenti (che non
        // coprono quell'input) restano verdi. Rifiutiamo il write con feedback mirato; la richiesta
        // deve chiedere esplicitamente la validazione per poter aggiungere un guard.
        if (orig.existed && orig.content) {
          const maskedSymptom = detectSymptomMaskingInBugFix(
            filePath,
            orig.content,
            nextContent,
            corePlanPrompt
          );
          if (maskedSymptom) {
            patchErrorThisPass = `Write for "${filePath}" rejected: ${maskedSymptom}.`;
            recordDebugLog({
              level: 'warn',
              source: 'Symptom Masking Guard',
              message: patchErrorThisPass,
            });
            emitGuardInterception('symptom_masking', filePath, maskedSymptom);
            return false;
          }
        }

        // Guardia anti-rimpicciolimento: una riscrittura completa che elimina oltre il 55% di un
        // file esistente è quasi sempre un troncamento del modello (gemella della guardia su
        // <<<SYND_EDIT>>> che rifiuta le patch distruttive).
        if (
          orig.existed &&
          orig.content.length > 800 &&
          nextContent.trim().length < orig.content.length * 0.45
        ) {
          const removedPct = Math.round(
            (1 - nextContent.trim().length / orig.content.length) * 100
          );
          patchErrorThisPass = `Write for "${filePath}" would delete ~${removedPct}% of the existing file (${orig.content.length} -> ${nextContent.length} chars). Re-emit the COMPLETE file content, or use targeted <<<SYND_EDIT>>> patches for the intended change.`;
          recordDebugLog({ level: 'warn', source: 'Shrink Guard', message: patchErrorThisPass });
          emitGuardInterception('elision_shrink', filePath, patchErrorThisPass);
          return false;
        }

        // Riparazione deterministica Rust: rimuove gli import di primo livello impossibili (un `use`
        // che importa un nome definito nello stesso file → `E0603`/`E0255`). I modelli piccoli non
        // correggono quasi mai queste righe, quindi le sistemiamo prima della scrittura.
        if (/\.rs$/i.test(filePath)) {
          const repaired = repairRustSelfImports(nextContent, filePath);
          if (repaired !== nextContent) {
            nextContent = repaired;
            recordDebugLog({
              level: 'info',
              source: 'Rust Import Repair',
              message: `Riparati import impossibili in "${filePath}" (rimosso un nome auto-importato definito nel file).`,
            });
          }

          // Confronti in `assert_eq!/assert_ne!` tra `HashMap::get(k).unwrap()` (che è `&V`) e un
          // literal nudo (`E0277`): aggiungiamo la `&` al literal (`&V == &V`).
          const repairedAssert = repairRustHashMapGetAssertions(nextContent, filePath);
          if (repairedAssert !== nextContent) {
            nextContent = repairedAssert;
            recordDebugLog({
              level: 'info',
              source: 'Rust Assert Repair',
              message: `Riparato un confronto con riferimento in "${filePath}" (aggiunto \`&\` al literal per \`E0277\`).`,
            });
          }

          // Tipo std usato senza import (`File`, `HashMap`, `BufReader`, ...): inseriamo il `use`
          // corretto (`E0433`). Non tocchiamo i nomi già definiti/importati nel file.
          const repairedStdImports = repairRustUndeclaredStdTypes(nextContent, filePath);
          if (repairedStdImports !== nextContent) {
            nextContent = repairedStdImports;
            recordDebugLog({
              level: 'info',
              source: 'Rust Std Import Repair',
              message: `Inserito l'import dei tipi std mancanti in "${filePath}" (\`E0433\`).`,
            });
          }

          // Campo privato di `pub struct` letto da un altro file (`E0616`): lo rendiamo `pub`.
          const externalAccesses = collectExternalFieldAccesses(filePath, pendingMap);
          if (externalAccesses.size > 0) {
            const repairedFields = repairRustPrivateStructFields(
              nextContent,
              filePath,
              externalAccesses
            );
            if (repairedFields !== nextContent) {
              nextContent = repairedFields;
              recordDebugLog({
                level: 'info',
                source: 'Rust Field Visibility Repair',
                message: `Resi \`pub\` i campi di \`pub struct\` letti da altri moduli in "${filePath}" (\`E0616\`).`,
              });
            }
          }
        }

        // Nei test di integrazione (`tests/*.rs`) `crate::` è il crate di test, non la libreria:
        // `use crate::modulo::…` fallisce (`E0432`). Riscriviamo i riferimenti verso il nome reale
        // del crate del package, senza dipendere dal modello (che li riproduce identici).
        if (/^tests\/.*\.rs$/i.test(filePath.replace(/\\/g, '/'))) {
          const crateName = await resolveRustCrateName();
          if (crateName) {
            const repaired = repairRustIntegrationTestCrateRefs(nextContent, filePath, crateName);
            if (repaired !== nextContent) {
              nextContent = repaired;
              recordDebugLog({
                level: 'info',
                source: 'Rust Test Import Repair',
                message: `Riscritti i \`crate::\` in "${filePath}" verso il crate \`${crateName}\` (in un test di integrazione \`crate\` è il crate di test).`,
              });
            }
          }
        }

        // Guardia sui manifest Cargo: un target `[[bin]]/[[test]]/[[example]]/[[bench]]` con `path`
        // verso un file inesistente produce un *target resolution error* che blocca l'intero build
        // (mascherando ogni altro errore). Rimuoviamo le dichiarazioni pendenti per sbloccare la
        // compilazione; Cargo auto-scopre già `tests/`, `examples/` e `benches/`.
        if (/(?:^|\/)Cargo\.toml$/i.test(filePath)) {
          const candidatePaths = Array.from(
            nextContent.matchAll(/^\s*path\s*=\s*["']([^"']+)["']\s*$/gm)
          ).map((m) => m[1].trim());
          const missingPaths = new Set<string>();
          for (const candidate of candidatePaths) {
            if (!candidate) continue;
            const exists = await readProjectFile(candidate)
              .then(() => true)
              .catch(() => false);
            if (!exists) missingPaths.add(candidate);
          }
          const stripped = stripDanglingCargoTargets(nextContent, (p) => missingPaths.has(p));
          if (stripped.removed.length > 0) {
            nextContent = stripped.content;
            const noteText =
              language === 'en'
                ? `Removed dangling Cargo target(s) referencing missing files: ${stripped.removed.join(', ')}.`
                : `Rimossi target Cargo pendenti che puntano a file inesistenti: ${stripped.removed.join(', ')}.`;
            recordDebugLog({ level: 'warn', source: 'Cargo Manifest Guard', message: noteText });
            set((state) => ({
              agentMessages: [
                ...state.agentMessages,
                {
                  id: `agent-cargo-guard-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  role: 'system',
                  content: noteText,
                  timestamp: Date.now(),
                },
              ],
            }));
          }
        }

        const staticFindings = reviewStaticContent(nextContent);
        const criticalFindings = staticFindings.filter((f) => f.severity === 'critical');
        const warningFindings = staticFindings.filter((f) => f.severity === 'warning');

        if (criticalFindings.length > 0) {
          const reasonText = criticalFindings.map((f) => f.message).join(' ');
          patchErrorThisPass = `Static review blocked write to "${filePath}": ${reasonText}`;
          recordDebugLog({
            level: 'error',
            source: 'Static Review',
            message: patchErrorThisPass,
          });
          emitGuardInterception('static_security', filePath, reasonText);
          return false;
        }

        if (warningFindings.length > 0) {
          const warnText = warningFindings.map((f) => f.message).join(' ');
          const noteKey = `warning:${filePath}:${warnText}`;
          if (!reportedStaticReviewNotes.has(noteKey)) {
            reportedStaticReviewNotes.add(noteKey);
            set((state) => ({
              agentMessages: [
                ...state.agentMessages,
                {
                  id: `agent-static-warn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  role: 'system',
                  content:
                    language === 'en'
                      ? `Static review note (${filePath}): ${warnText}`
                      : `Nota verifica statica (${filePath}): ${warnText}`,
                  timestamp: Date.now(),
                },
              ],
            }));
          }
        }

        const prevRunContent = previousAttemptFileContents.get(filePath);
        if (prevRunContent === nextContent) {
          writtenFilesThisPlan.add(filePath);
          return false;
        }
        previousAttemptFileContents.set(filePath, nextContent);
        const writeRes = await writeProjectFile(filePath, nextContent);
        upsertTargetFileContent(
          writeRes.relativePath,
          nextContent,
          orig.existed ? 'modify' : 'create'
        );
        writtenFilesThisPlan.add(writeRes.relativePath);
        if (!orig.existed || orig.content !== nextContent) {
          if (touchedPathsOut) {
            touchedPathsOut.push(writeRes.relativePath);
          }
          pendingMap[writeRes.relativePath] = {
            path: writeRes.relativePath,
            action: orig.existed ? 'modify' : 'create',
            status: pendingStatus,
            originalContent: orig.content,
            proposedContent: nextContent,
          };
        }
        return true;
      };

      const resolveSurgicalPatchContent = async (
        filePath: string,
        edits: SurgicalEditBlock[]
      ): Promise<{ ok: boolean; nextContent: string; error?: string }> => {
        let baseContent = previousAttemptFileContents.get(filePath);
        if (baseContent === undefined) {
          const loaded = await readProjectFile(filePath).catch(() => null);
          if (!loaded) {
            return {
              ok: false,
              nextContent: '',
              error: `Cannot apply <<<SYND_EDIT>>> on non-existent file "${filePath}". Use <<<SYND_WRITE>>> instead.`,
            };
          }
          baseContent = loaded.content;
          if (!originalContents.has(filePath)) {
            originalContents.set(filePath, { existed: true, content: loaded.content });
          }
        }
        const patchRes = applySurgicalEdits(baseContent, edits);
        if (patchRes.matchedCount === 0 || (!patchRes.ok && patchRes.unmatchedSearches.length > 0)) {
          return {
            ok: false,
            nextContent: patchRes.nextContent,
            error: `Surgical <<<SYND_EDIT>>> in "${filePath}" failed (${patchRes.matchedCount} matched). Unmatched SEARCH block: ${patchRes.unmatchedSearches[0] || ''}. Output either exact SEARCH lines or a full <<<SYND_WRITE>>>.`,
          };
        }
        return { ok: true, nextContent: patchRes.nextContent };
      };

      const hwSpecs = get().hardwareSpecs;
      const isLocalCpuOnly =
        !hwSpecs ||
        (hwSpecs.gpuVramGb <= 2 &&
          !(hwSpecs.os === 'macos' && hwSpecs.cpuModel.toLowerCase().includes('apple')));
      const hasProTierWorker = eligibleWorkers.some(
        (w) => w.tier === 'S' || w.tier === 'A'
      );
      const maxTargetChars = Math.max(
        0,
        ...targetFiles.map((t) => (typeof t.currentContent === 'string' ? t.currentContent.length : 0))
      );
      const scaledFullWriteTokens = Math.min(
        8192,
        Math.max(4096, Math.ceil(maxTargetChars / 2.2) + 2500)
      );
      const execMaxTokens =
        shouldUseP2PExec
          ? scaledFullWriteTokens
          : isLocalCpuOnly
            ? Math.min(4096, Math.max(3072, Math.ceil(maxTargetChars / 2.5) + 1500))
            : Math.min(8192, Math.max(4096, scaledFullWriteTokens));
      const execMaxCtx =
        shouldUseP2PExec && !hasProTierWorker
          ? 16384
          : !shouldUseP2PExec && isLocalCpuOnly
            ? 6144
            : 16384;
      const localSafeCtx = isLocalCpuOnly ? 6144 : 16384;
      const localSafeTokens = isLocalCpuOnly ? 3072 : Math.min(8192, scaledFullWriteTokens);

      const trimPromptToFitCtx = (
        rawPrompt: string,
        sysPrompt: string,
        targetCtx: number
      ): string => {
        const maxPromptChars = Math.max(3000, Math.floor(targetCtx * 2.3) - sysPrompt.length);
        if (rawPrompt.length <= maxPromptChars) {
          return rawPrompt;
        }
        const headBudget = Math.floor(maxPromptChars * 0.6);
        const tailBudget = Math.max(1200, maxPromptChars - headBudget - 120);
        return `${rawPrompt.slice(0, headBudget)}\n\n... [contesto intermedio compresso per rientrare nella finestra di contesto ${targetCtx} token] ...\n\n${rawPrompt.slice(-tailBudget)}`;
      };

      const corePlanPrompt = plan.rawPrompt || plan.prompt;
      const runtimesSummary = extractRuntimesLine(context.promptContext);
      const execSampling = evaluatePromptRoute({
        prompt: corePlanPrompt,
        mode: 'agent',
      }).samplingProfile;
      const rewardedRemoteJobIds = new Set<string>();
      let activeAttemptRemoteJobIds: string[] = [];

      const runExecutionModel = async (params: {
        sessionTag: string;
        promptText: string;
        phase: 'refine' | 'audit';
        numCtx: number;
        emitStream: boolean;
        stepTaskCategory?: TaskCategory;
        stepExecutionMode?: ExecutionLatencyMode;
      }): Promise<string> => {
        const effectiveCategory = params.stepTaskCategory || execSampling.category;
        const effectiveExecMode: ExecutionLatencyMode =
          params.stepExecutionMode || 'agentic';
        const phaseTemperature =
          params.phase === 'audit'
            ? effectiveCategory === 'book_document'
              ? 0.4
              : 0.1
            : execSampling.temperature;
        const phaseRepeatPenalty = execSampling.repeatPenalty;
        const phaseRepeatLastN = execSampling.repeatLastN;
        if (shouldUseP2PExec && nodeId && eligibleWorkers.length > 0) {
          const requestedP2pCtx = Math.min(params.numCtx, execMaxCtx);
          const fittedPrompt = trimPromptToFitCtx(
            params.promptText,
            systemPrompt,
            requestedP2pCtx
          );
          try {
            const remoteRes = await dispatchRemoteWithRetry({
              sessionId: `agent-${params.sessionTag}-${Date.now()}`,
              requesterNodeId: nodeId,
              authToken,
              prompt: fittedPrompt,
              model: selectedModel,
              language,
              systemOverride: systemPrompt,
              temperature: phaseTemperature,
              repeatPenalty: phaseRepeatPenalty,
              repeatLastN: phaseRepeatLastN,
              maxTokens: execMaxTokens,
              numCtx: requestedP2pCtx,
              phase: params.phase,
              hasAlternativeWorker: eligibleWorkers.length > 1,
              modelStrategy: 'best-fit',
              taskCategory: effectiveCategory,
              executionMode: effectiveExecMode,
              emitStream: params.emitStream,
              onChunk: params.emitStream ? (token) => get().appendStreamToken(token) : undefined,
            });
            totalCreditsCost += remoteRes.settlement?.creditsTransferred || 0;
            if (
              remoteRes.settlement?.jobId &&
              remoteRes.settlement.workerNodeId !== nodeId
            ) {
              activeAttemptRemoteJobIds.push(remoteRes.settlement.jobId);
            }
            if (typeof remoteRes.settlement?.requesterBalanceAfter === 'number') {
              set({ credits: remoteRes.settlement.requesterBalanceAfter });
            }
            return remoteRes.fullResponse;
          } catch (remoteExecErr) {
            const errMsg =
              remoteExecErr instanceof Error ? remoteExecErr.message : String(remoteExecErr ?? '');
            const isCancelled = /annullat|cancel|abort/i.test(errMsg);
            const isContextLenErr = /context length|longer than the context/i.test(errMsg);
            if (!isCancelled) {
              const retryCtx = isContextLenErr
                ? Math.min(16384, Math.max(requestedP2pCtx + 2048, 8192))
                : requestedP2pCtx > 4096
                  ? 4096
                  : 3072;
              const retryPromptBudgetCtx = isContextLenErr
                ? Math.min(requestedP2pCtx, 4096)
                : retryCtx;
              const retryPrompt = trimPromptToFitCtx(
                params.promptText,
                systemPrompt,
                retryPromptBudgetCtx
              );
              const compactMaxTokens = Math.min(
                execMaxTokens,
                retryCtx >= 8192 ? 4096 : retryCtx > 4096 ? 3072 : 2560
              );
              await new Promise((resolve) => setTimeout(resolve, isContextLenErr ? 300 : 1500));
              try {
                const compactRes = await dispatchRemoteWithRetry({
                  sessionId: `agent-${params.sessionTag}-compact-${Date.now()}`,
                  requesterNodeId: nodeId,
                  authToken,
                  prompt: retryPrompt,
                  model: selectedModel,
                  language,
                  systemOverride: systemPrompt,
                  temperature: phaseTemperature,
                  repeatPenalty: phaseRepeatPenalty,
                  repeatLastN: phaseRepeatLastN,
                  maxTokens: compactMaxTokens,
                  numCtx: retryCtx,
                  phase: params.phase,
                  hasAlternativeWorker: eligibleWorkers.length > 1,
                  modelStrategy: 'best-fit',
                  taskCategory: effectiveCategory,
                  executionMode: effectiveExecMode,
                  emitStream: params.emitStream,
                  onChunk: params.emitStream ? (token) => get().appendStreamToken(token) : undefined,
                });
                totalCreditsCost += compactRes.settlement?.creditsTransferred || 0;
                if (
                  compactRes.settlement?.jobId &&
                  compactRes.settlement.workerNodeId !== nodeId
                ) {
                  activeAttemptRemoteJobIds.push(compactRes.settlement.jobId);
                }
                if (typeof compactRes.settlement?.requesterBalanceAfter === 'number') {
                  set({ credits: compactRes.settlement.requesterBalanceAfter });
                }
                return compactRes.fullResponse;
              } catch {
                // Prosegue verso fallback locale o errore originale
              }
            }
            if (ollamaStatus.running && models.length > 0 && routingMode === 'auto') {
              const execModel = resolveLocalBestFitModel(
                models,
                get().hardwareSpecs,
                selectedModel,
                false,
                effectiveCategory,
                effectiveExecMode
              );
              const targetLocalCtx = Math.min(params.numCtx, localSafeCtx);
              return generateCode({
                prompt: trimPromptToFitCtx(params.promptText, systemPrompt, targetLocalCtx),
                model: execModel,
                ollamaUrl,
                language,
                systemOverride: systemPrompt,
                temperature: phaseTemperature,
                repeatPenalty: phaseRepeatPenalty,
                repeatLastN: phaseRepeatLastN,
                maxTokens: localSafeTokens,
                numCtx: targetLocalCtx,
                emitStream: params.emitStream,
              });
            }
            throw remoteExecErr;
          }
        }
        const execModel = resolveLocalBestFitModel(
          models,
          get().hardwareSpecs,
          selectedModel,
          false,
          effectiveCategory,
          effectiveExecMode
        );
        const targetLocalCtx = Math.min(params.numCtx, localSafeCtx);
        return generateCode({
          prompt: trimPromptToFitCtx(params.promptText, systemPrompt, targetLocalCtx),
          model: execModel,
          ollamaUrl,
          language,
          systemOverride: systemPrompt,
          temperature: phaseTemperature,
          repeatPenalty: phaseRepeatPenalty,
          repeatLastN: phaseRepeatLastN,
          maxTokens: localSafeTokens,
          numCtx: targetLocalCtx,
          emitStream: params.emitStream,
        });
      };

      const isCompactModelForCascade =
        !hasProTierWorker ||
        /\b(?:1\.5b|3b|4b|6b|7b|8b|9b)\b/i.test(selectedModel);
      const useCascadeOnFirstPass = shouldUseFileByFileOrchestration({
        plannedWriteCount: plannedWriteTargets.length,
        isPdfAssemblyTask,
        planReadOnly,
      });

      const runSequentialTargetPass = async (
        targetsForPass: Array<{
          path: string;
          action: string;
          summary: string;
          dependsOn?: string[];
          taskProfileKind?: FileTaskProfileKind;
        }>,
        passPendingMap: Record<string, AgentPendingChange>,
        passTouchedOut: string[],
        succeededOut: Set<string>,
        failedOut: Array<{ path: string; error: string }>,
        tagPrefix: string,
        passErrorContext?: string,
        statusLabel?: string,
        forceFullWriteOnRepair = false
      ): Promise<{ summaryText: string; changed: boolean }> => {
        const canParallelizeP2P =
          shouldUseP2PExec &&
          Boolean(nodeId) &&
          eligibleWorkers.length >= 2 &&
          targetsForPass.length >= 2;
        const maxParallelWave = canParallelizeP2P ? Math.min(eligibleWorkers.length, 3) : 1;
        const executionWaves = buildExecutionWaves(targetsForPass, maxParallelWave);
        const totalStepsCount = executionWaves.reduce((acc, w) => acc + w.length, 0);
        const summaryLines: string[] = [];
        let changedAny = false;

        const processStepOutput = async (
          pf: { path: string; action: string; summary: string; dependsOn?: string[] },
          rawText: string,
          emptyErrMsg: string
        ) => {
          patchErrorThisPass = undefined;
          if (!rawText) {
            failedOut.push({ path: pf.path, error: emptyErrMsg });
            return;
          }
          const parsedCascade = parseAgentToolActions(rawText, [pf.path]);
          const cascadeAct = parsedCascade.actions.find(
            (a): a is Extract<typeof a, { type: 'write_file' | 'edit_file' }> =>
              a.type === 'write_file' || a.type === 'edit_file'
          );
          if (cascadeAct?.type === 'write_file') {
            if (
              await commitWriteToProject(
                cascadeAct.path,
                cascadeAct.content,
                passPendingMap,
                passTouchedOut,
                { unclosed: cascadeAct.unclosed }
              )
            ) {
              changedAny = true;
              succeededOut.add(cascadeAct.path);
              summaryLines.push(`✅ \`write_file(${cascadeAct.path})\``);
              // Aggiorna subito l'albero progetto così i file appaiono live (non solo al commit).
              void get().refreshAgentProjectTree();
            } else {
              failedOut.push({
                path: pf.path,
                error:
                  patchErrorThisPass ||
                  `Write block for "${pf.path}" failed static validation or was unchanged.`,
              });
            }
          } else if (cascadeAct?.type === 'edit_file') {
            const patchRes = await resolveSurgicalPatchContent(
              cascadeAct.path,
              cascadeAct.edits
            );
            if (patchRes.ok) {
              if (
                await commitWriteToProject(
                  cascadeAct.path,
                  patchRes.nextContent,
                  passPendingMap,
                  passTouchedOut
                )
              ) {
                changedAny = true;
                succeededOut.add(cascadeAct.path);
                summaryLines.push(`✂️ \`edit_file(${cascadeAct.path})\``);
                void get().refreshAgentProjectTree();
              } else {
                // Patch valida ma rifiutata al commit (es. guardia anti-rimpicciolimento):
                // registra il target per la recovery mirata.
                failedOut.push({
                  path: cascadeAct.path,
                  error:
                    patchErrorThisPass ||
                    `Patch for "${cascadeAct.path}" was rejected before commit.`,
                });
              }
            } else {
              patchErrorThisPass = patchRes.error;
              failedOut.push({
                path: cascadeAct.path,
                error:
                  patchRes.error ||
                  'Surgical patch SEARCH block did not match current file.',
              });
            }
          } else {
            failedOut.push({
              path: pf.path,
              error: `No valid <<<SYND_WRITE path="${pf.path}">>> block returned during step.`,
            });
          }
        };

        const buildTargetStepInput = (pf: {
          path: string;
          action: string;
          summary: string;
          dependsOn?: string[];
          taskProfileKind?: FileTaskProfileKind;
        }) => {
          const curTarget = targetFiles.find((t) => t.path === pf.path);
          const stepProfile = classifyPlannedFileProfile(pf, corePlanPrompt);
          const prunedRelatedFiles = selectRelevantFilesForStep({
            targetPath: pf.path,
            targetContent: curTarget?.currentContent,
            allFiles: targetFiles,
            explicitDependsOn: pf.dependsOn,
          });
          const promptText = buildAgentSingleFilePrompt({
            userRequest: corePlanPrompt,
            bookPdfAssembly: false,
            neutral: isTaskProfileEnabled(),
            planSummary: planSummaryText,
            runtimesSummary,
            filePath: pf.path,
            fileAction: pf.action,
            fileSummary: pf.summary,
            currentContent: curTarget?.currentContent,
            relatedFiles: prunedRelatedFiles,
            externalContext: plan.externalContext,
            investigationNotes:
              investigationNotesList.length > 0
                ? investigationNotesList.join('\n\n---\n\n').slice(-6_000)
                : undefined,
            previousError: passErrorContext,
            // Forziamo la riscrittura completa SOLO quando il passaggio precedente è fallito per una
            // patch chirurgica non recuperabile (SEARCH non allineato, scrittura troncata). Per gli
            // errori di compilazione/validazione NO: il modello deve emettere una patch mirata sulle
            // righe incriminate, non riscrivere l'intero file (evita regressioni e riordini).
            forceFullWrite: forceFullWriteOnRepair,
            language,
          });
          const numCtx = Math.min(
            execMaxCtx,
            Math.max(
              4096,
              Math.ceil((systemPrompt.length + promptText.length) / 3 / 1024) * 1024 + execMaxTokens
            )
          );
          return { pf, promptText, numCtx, stepProfile };
        };

        const tryDeterministicCpuFastPath = async (pf: {
          path: string;
          action: string;
          summary: string;
          taskProfileKind?: FileTaskProfileKind;
        }): Promise<boolean> => {
          const stepProfile = classifyPlannedFileProfile(pf, corePlanPrompt);
          if (!stepProfile.preferDeterministicCpuFirst || pf.action !== 'modify' || passErrorContext) {
            return false;
          }
          const cpuRes = await runParallelCpuValidation([pf.path]).catch(() => null);
          if (cpuRes && cpuRes.success && cpuRes.issues.length === 0) {
            succeededOut.add(pf.path);
            cpuFastPathSatisfiedPaths.add(pf.path);
            summaryLines.push(`⚡ \`cpu_lint(${pf.path})\` (0 tok)`);
            return true;
          }
          return false;
        };

        let completedSteps = 0;
        for (let waveIdx = 0; waveIdx < executionWaves.length; waveIdx += 1) {
          const rawWaveTargets = executionWaves[waveIdx];
          const waveTargets: typeof rawWaveTargets = [];
          for (const candidate of rawWaveTargets) {
            if (await tryDeterministicCpuFastPath(candidate)) {
              completedSteps += 1;
            } else {
              waveTargets.push(candidate);
            }
          }
          if (waveTargets.length === 0) {
            continue;
          }
          if (waveTargets.length > 1) {
            set({
              agentStreamingText: '',
              agentStatusText:
                statusLabel ||
                (language === 'en'
                  ? `P2P Swarm parallel wave (${waveTargets.length} peers): ${waveTargets.map((w) => w.path).join(', ')}...`
                  : `Onda parallela P2P (${waveTargets.length} peer): ${waveTargets.map((w) => w.path).join(', ')}...`),
            });
            const waveInputs = waveTargets.map((pf) => buildTargetStepInput(pf));
            const waveOutputs = await Promise.all(
              waveInputs.map(({ pf, promptText, numCtx, stepProfile }, wi) =>
                runExecutionModel({
                  sessionTag: `${tagPrefix}-wave-${waveIdx}-${wi}`,
                  promptText,
                  phase: 'refine',
                  numCtx,
                  emitStream: false,
                  stepTaskCategory: stepProfile.taskCategory,
                  stepExecutionMode: stepProfile.executionMode,
                })
                  .then((raw) => ({ pf, raw }))
                  .catch(() => ({ pf, raw: '' }))
              )
            );
            for (const { pf, raw } of waveOutputs) {
              await processStepOutput(
                pf,
                raw,
                `Empty model response during parallel P2P wave for "${pf.path}".`
              );
            }
            completedSteps += waveTargets.length;
          } else {
            const pf = waveTargets[0];
            completedSteps += 1;
            const stepIdx = completedSteps;
            const { promptText, numCtx, stepProfile } = buildTargetStepInput(pf);
            const roleBadge =
              language === 'en' ? stepProfile.badgeEn : stepProfile.badgeIt;
            set({
              agentStreamingText: '',
              agentStatusText:
                statusLabel ||
                (language === 'en'
                  ? `Step ${stepIdx}/${totalStepsCount} [${roleBadge}]: \`${pf.path}\`...`
                  : `Step ${stepIdx}/${totalStepsCount} [${roleBadge}]: \`${pf.path}\`...`),
            });
            const cascadeRaw = await runExecutionModel({
              sessionTag: `${tagPrefix}-${stepIdx - 1}`,
              promptText,
              phase: 'refine',
              numCtx,
              emitStream: true,
              stepTaskCategory: stepProfile.taskCategory,
              stepExecutionMode: stepProfile.executionMode,
            }).catch(() => '');
            await processStepOutput(
              pf,
              cascadeRaw,
              `Empty model response during sequential step for "${pf.path}".`
            );
          }
        }
        return {
          summaryText:
            summaryLines.length > 0
              ? summaryLines.join('\n')
              : language === 'en'
                ? 'Sequential file-by-file pass completed.'
                : 'Generazione sequenziale file-per-file completata.',
          changed: changedAny,
        };
      };

      const collectBrokenTargetsFromErrors = (
        errText: string,
        knownPaths: string[]
      ): Array<{ path: string; action: string; summary: string }> => {
        const picked = new Set<string>();
        for (const m of errText.matchAll(/\[([^\]\n]+)\]/g)) {
          const bracketVal = m[1].trim();
          if (knownPaths.includes(bracketVal)) {
            picked.add(bracketVal);
          }
          const colonIdx = errText.indexOf(':', (m.index || 0) + m[0].length);
          if (colonIdx > 0) {
            const after = errText.slice((m.index || 0) + m[0].length, colonIdx).trim();
            if (knownPaths.includes(after)) {
              picked.add(after);
            }
          }
        }
        for (const kp of knownPaths) {
          if (errText.includes(kp)) {
            picked.add(kp);
          }
        }
        if (
          /(?:Selettore DOM|Script (?:applicativo|client)|non trovato in nessun file HTML)/i.test(
            errText
          )
        ) {
          for (const hp of knownPaths) {
            if (/\.html?$/i.test(hp)) {
              picked.add(hp);
            }
          }
        }
        return Array.from(picked)
          .slice(0, 8)
          .map((p) => {
            const planned = plannedWriteTargets.find((pf) => pf.path === p);
            return {
              path: p,
              action: planned?.action || 'modify',
              summary: planned?.summary || 'Fix reported syntax or cross-file integrity error',
            };
          });
      };

      // I target pianificati con azione `delete` (es. l'entry legacy orfano "app.js" in
      // architettura Vite) vanno rimossi DETERMINISTICAMENTE: lasciandoli al modello questo li
      // riscriverebbe/patchherebbe all'infinito (loop di riparazione). Qui li eliminiamo una volta,
      // li togliamo dalle code (plannedWriteTargets/targetFiles) e li registriamo come pending "delete".
      const applyPlannedTargetDeletions = async (
        pendingMap: Record<string, AgentPendingChange>,
        touchedOut: string[]
      ): Promise<boolean> => {
        // Guardia read-only: un piano di sola lettura non cancella nulla. Segnala il mismatch SOLO
        // se il piano conteneva DAVVERO dei target `delete`; chiamata a vuoto (nessuna cancellazione)
        // è un no-op legittimo e NON deve marcare una violazione.
        if (planReadOnly) {
          if (plan.files.some((f) => f.action === 'delete')) {
            readOnlyWritesBlocked = true;
            readOnlyBlockedCount += 1;
            readOnlyBlockReason =
              readOnlyBlockReason ||
              'Blocked planned deletion: the plan is read-only (0 files).';
          }
          return false;
        }
        let didDelete = false;
        for (let i = plannedWriteTargets.length - 1; i >= 0; i -= 1) {
          const pf = plannedWriteTargets[i];
          if (pf.action !== 'delete') continue;
          const targetPath = pf.path;
          const lockViolation = checkLockedTestWriteViolation(targetPath, lockedTestPaths);
          if (lockViolation) {
            emitGuardInterception('locked_test', targetPath, lockViolation);
            plannedWriteTargets.splice(i, 1);
            continue;
          }
          plannedWriteTargets.splice(i, 1);
          const ti = targetFiles.findIndex((t) => t.path === targetPath);
          if (ti >= 0) targetFiles.splice(ti, 1);
          let origContent = '';
          try {
            origContent = (await readProjectFile(targetPath)).content;
          } catch {
            origContent = '';
          }
          await deleteProjectFile(targetPath).catch(() => {});
          pendingMap[targetPath] = {
            path: targetPath,
            action: 'delete',
            status: pendingStatus,
            originalContent: origContent,
            proposedContent: '',
          };
          touchedOut.push(targetPath);
          writtenFilesThisPlan.add(targetPath);
          didDelete = true;
        }
        if (didDelete) void get().refreshAgentProjectTree();
        return didDelete;
      };

      // Fase 4 (Pilastro 4) — Pipeline TDD Red-Before-Fix a 2 Stadi con Test Congelato:
      // Stadio 1 genera/aggiorna SOLO il test sul codice intatto e verifica che compili ed esca ROSSO;
      // poi congela il test in sola lettura (`lockedTestPaths`) per lo Stadio 2 (fix del sorgente).
      let pkgJsonForTdd: string | null =
        targetFiles.find((t) => normalizePlanPath(t.path) === 'package.json')?.currentContent ??
        null;
      if (pkgJsonForTdd === null && allTreeFiles.some((p) => normalizePlanPath(p) === 'package.json')) {
        pkgJsonForTdd = await readProjectFile('package.json')
          .then((r) => r.content)
          .catch(() => null);
      }

      if (
        shouldActivateTwoStageTdd({
          userRequest: corePlanPrompt,
          planReadOnly,
          isPdfAssemblyTask,
          plannedFiles: plannedWriteTargets,
          existingFilePaths: allTreeFiles,
          packageJsonContent: pkgJsonForTdd,
        })
      ) {
        const stageOneTestPath = deriveRegressionTestTargetPath({
          plannedFiles: plannedWriteTargets,
          existingFilePaths: allTreeFiles,
        });
        if (stageOneTestPath) {
          let testBaseline = originalContents.get(stageOneTestPath);
          if (!testBaseline) {
            try {
              const loadedTest = await readProjectFile(stageOneTestPath);
              testBaseline = { existed: true, content: loadedTest.content };
            } catch {
              testBaseline = { existed: false, content: '' };
            }
            originalContents.set(stageOneTestPath, testBaseline);
          }

          set((state) => ({
            agentStreamingText: '',
            agentStatusText:
              language === 'en'
                ? `🔴 Stage 1/2 TDD: generating failing regression test (${stageOneTestPath})...`
                : `🔴 Stadio 1/2 TDD: generazione test di regressione (${stageOneTestPath})...`,
            agentMessages: [
              ...state.agentMessages,
              buildTddMilestoneMessage({
                stage: 'generating_red_test',
                testFilePath: stageOneTestPath,
                language,
              }),
            ],
          }));

          const stageOnePendingMap: Record<string, AgentPendingChange> = {
            ...get().agentPendingChanges,
          };
          const stageOneAttemptedPaths = new Set<string>();
          let stageOneError: string | undefined;
          let currentStageOneTestBody = testBaseline.existed ? testBaseline.content : undefined;

          for (let redAttempt = 0; redAttempt < 2; redAttempt += 1) {
            patchErrorThisPass = undefined;
            const stageOnePrompt = buildStageOneRedTestPrompt({
              userRequest: corePlanPrompt,
              testFilePath: stageOneTestPath,
              existingTestContent: currentStageOneTestBody,
              sourceFiles: targetFiles.filter((t) => !isTestFilePath(t.path)),
              previousStageError: stageOneError,
              language,
            });
            const stageOneCtx = Math.min(
              execMaxCtx,
              Math.max(
                4096,
                Math.ceil((systemPrompt.length + stageOnePrompt.length) / 3 / 1024) * 1024 + 3072
              )
            );
            const rawStageOne = await runExecutionModel({
              sessionTag: `tdd-red-${redAttempt}`,
              promptText: stageOnePrompt,
              phase: 'refine',
              numCtx: stageOneCtx,
              emitStream: true,
              stepTaskCategory: 'test_gen',
              stepExecutionMode: 'interactive',
            }).catch(() => '');

            if (!rawStageOne) {
              stageOneError = 'Empty response when generating Stage 1 regression test.';
              continue;
            }

            const parsedRed = parseAgentToolActions(rawStageOne, [stageOneTestPath]);
            const testAct = parsedRed.actions.find(
              (a): a is Extract<typeof a, { type: 'write_file' | 'edit_file' }> =>
                (a.type === 'write_file' || a.type === 'edit_file') &&
                normalizePlanPath(a.path) === normalizePlanPath(stageOneTestPath)
            );

            if (!testAct) {
              stageOneError = `No <<<SYND_WRITE path="${stageOneTestPath}">>> block emitted.`;
              continue;
            }

            const resolvedTestPath = normalizePlanPath(testAct.path);
            if (!originalContents.has(resolvedTestPath)) {
              try {
                const existing = await readProjectFile(resolvedTestPath);
                originalContents.set(resolvedTestPath, {
                  existed: true,
                  content: existing.content,
                });
              } catch {
                originalContents.set(resolvedTestPath, { existed: false, content: '' });
              }
            }

            let committedStageOne = false;
            if (testAct.type === 'write_file') {
              committedStageOne = await commitWriteToProject(
                resolvedTestPath,
                testAct.content,
                stageOnePendingMap,
                undefined,
                { unclosed: testAct.unclosed }
              );
              if (committedStageOne) {
                currentStageOneTestBody = testAct.content;
                stageOneAttemptedPaths.add(resolvedTestPath);
              }
            } else {
              const patchRes = await resolveSurgicalPatchContent(
                resolvedTestPath,
                testAct.edits
              );
              if (patchRes.ok) {
                committedStageOne = await commitWriteToProject(
                  resolvedTestPath,
                  patchRes.nextContent,
                  stageOnePendingMap
                );
                if (committedStageOne) {
                  currentStageOneTestBody = patchRes.nextContent;
                  stageOneAttemptedPaths.add(resolvedTestPath);
                }
              } else {
                patchErrorThisPass = patchRes.error;
              }
            }

            if (!committedStageOne) {
              stageOneError =
                patchErrorThisPass ||
                `Stage 1 write to "${resolvedTestPath}" was rejected by deterministic guards.`;
              continue;
            }

            set({
              agentStatusText:
                language === 'en'
                  ? `🔴 Running pre-fix suite to confirm "${resolvedTestPath}" fails...`
                  : `🔴 Esecuzione test su codice pre-fix per confermare il rosso (${resolvedTestPath})...`,
            });
            const preFixValidation = await runParallelCpuValidation([resolvedTestPath]).catch(
              () => null
            );
            if (!preFixValidation) {
              stageOneError = 'Pre-fix test runner execution could not be completed.';
              break;
            }

            const verdict = classifyStageOneTestRun(preFixValidation);
            if (verdict === 'red_confirmed') {
              preVerifiedRedTestPath = resolvedTestPath;
              lockedTestPaths.add(resolvedTestPath);
              for (let idx = plannedWriteTargets.length - 1; idx >= 0; idx -= 1) {
                if (normalizePlanPath(plannedWriteTargets[idx].path) === resolvedTestPath) {
                  plannedWriteTargets.splice(idx, 1);
                }
              }
              const redFailureSummary = preFixValidation.issues
                .map((iss) => `[${iss.tool}] ${iss.file}: ${iss.message.slice(0, 600)}`)
                .join('\n');
              investigationNotesList.push(
                `--- STAGE 1 CONFIRMED FAILING REGRESSION TEST (LOCKED READ-ONLY: ${resolvedTestPath}) ---\n` +
                  `IMPORTANT: "${resolvedTestPath}" is now LOCKED READ-ONLY. Do NOT modify or delete "${resolvedTestPath}". Fix ONLY the source module(s) so this failing test passes:\n` +
                  redFailureSummary
              );
              set((state) => ({
                agentPendingChanges: stageOnePendingMap,
                agentMessages: [
                  ...state.agentMessages,
                  buildTddMilestoneMessage({
                    stage: 'red_confirmed',
                    testFilePath: resolvedTestPath,
                    language,
                  }),
                ],
              }));
              void get().refreshAgentProjectTree();
              recordDebugLog({
                level: 'info',
                source: 'Red-Before-Fix TDD',
                message: `Stage 1 confirmed RED on "${resolvedTestPath}" — test is now locked read-only for Stage 2 source fix.`,
              });
              break;
            }

            if (verdict === 'compile_or_syntax_error') {
              stageOneError = preFixValidation.issues
                .map((iss) => `[${iss.tool}] ${iss.file}: ${iss.message}`)
                .join('\n');
            } else {
              stageOneError =
                language === 'en'
                  ? `The test in "${resolvedTestPath}" PASSED even on the UNFIXED pre-fix code! Assert the exact input/expected output from the bug report so the test FAILS before the fix.`
                  : `Il test in "${resolvedTestPath}" e' passato VERDE anche sul codice NON corretto! Usa l'input esatto del bug report cosi' il test FALLISCE prima del fix.`;
            }
          }

          if (!preVerifiedRedTestPath) {
            // Ripristina SOLO i file effettivamente scritti nello Stadio 1 (mai file pendenti di piani precedenti!)
            for (const tp of stageOneAttemptedPaths) {
              const snap = originalContents.get(tp);
              if (snap?.existed) {
                await writeProjectFile(tp, snap.content).catch(() => {});
                upsertTargetFileContent(tp, snap.content, 'modify');
              } else {
                await deleteProjectFile(tp).catch(() => {});
                const tfIdx = targetFiles.findIndex((t) => normalizePlanPath(t.path) === tp);
                if (tfIdx >= 0) {
                  targetFiles.splice(tfIdx, 1);
                }
              }
              previousAttemptFileContents.delete(tp);
              writtenFilesThisPlan.delete(tp);
            }
            if (stageOneAttemptedPaths.size > 0) {
              void get().refreshAgentProjectTree();
            }
            patchErrorThisPass = undefined;
            set((state) => ({
              agentMessages: [
                ...state.agentMessages,
                buildTddMilestoneMessage({
                  stage: 'fallback_standard',
                  testFilePath: stageOneTestPath,
                  detail: stageOneError ? stageOneError.slice(0, 110) : undefined,
                  language,
                }),
              ],
            }));
          }
        }
      }

      for (let attempt = 0; attempt < 4; attempt += 1) {
        const attemptCommands: CommandOutputResult[] = [];
        set({
          agentStreamingText: '',
          agentStatusText:
            attempt === 0
              ? language === 'en'
                ? 'Analyzing & implementing changes...'
                : 'Analisi e implementazione modifiche...'
              : previousError
                ? language === 'en'
                  ? `Auto-fixing detected issues (${attempt}/3)...`
                  : `Correzione automatica problemi (${attempt}/3)...`
                : language === 'en'
                  ? `Writing code from gathered context (${attempt}/3)...`
                  : `Scrittura codice dal contesto raccolto (${attempt}/3)...`,
        });

        const nextPendingMap: Record<string, AgentPendingChange> = {
          ...get().agentPendingChanges,
        };
        const cmdsToRun: string[] = [];
        const passTouchedPaths: string[] = [];
        const succeededPathsThisPass = new Set<string>();
        const failedPatchTargets: Array<{ path: string; error: string }> = [];
        let investigatedInPass = false;
        let attemptChangedContent = false;
        activeAttemptRemoteJobIds = [];
        patchErrorThisPass = undefined;
        let rawExecText = '';
        let actions: ReturnType<typeof parseAgentToolActions>['actions'] = [];

        // Applica subito le cancellazioni pianificate (es. entry legacy orfano): così non finiscono
        // nei target di riparazione e il modello non prova a rigenerarle.
        if (await applyPlannedTargetDeletions(nextPendingMap, passTouchedPaths)) {
          attemptChangedContent = true;
        }

        const retryBrokenTargets =
          attempt >= 1 && !isPdfAssemblyTask && !planReadOnly && previousError
            ? collectBrokenTargetsFromErrors(
                previousError,
                Array.from(
                  new Set([
                    ...plannedWriteTargets.map((f) => f.path),
                    ...targetFiles.map((f) => f.path),
                  ])
                )
              )
            : [];

        if (attempt === 0 && useCascadeOnFirstPass) {
          const seqRes = await runSequentialTargetPass(
            plannedWriteTargets,
            nextPendingMap,
            passTouchedPaths,
            succeededPathsThisPass,
            failedPatchTargets,
            'cascade-0',
            previousError
          );
          if (seqRes.changed) {
            attemptChangedContent = true;
          }
          finalSummary = seqRes.summaryText;
        } else if (attempt >= 1 && retryBrokenTargets.length > 0 && retryBrokenTargets.length <= 4) {
          const repairRes = await runSequentialTargetPass(
            retryBrokenTargets,
            nextPendingMap,
            passTouchedPaths,
            succeededPathsThisPass,
            failedPatchTargets,
            `repair-${attempt}`,
            previousError,
            language === 'en'
              ? `Targeted repair (${attempt}/3)...`
              : `Riparazione mirata (${attempt}/3)...`,
            previousErrorFromPatchFailure
          );
          if (repairRes.changed) {
            attemptChangedContent = true;
          }
          if (repairRes.summaryText) {
            finalSummary = repairRes.summaryText;
          }
        } else {
          const neutralEngine = isTaskProfileEnabled();
          const execHistory = isPdfAssemblyTask && !neutralEngine
            ? ''
            : formatRecentAgentHistoryForPrompt(
                get().agentMessages.filter((m) => m.plan?.id !== planId)
              );
          const activeProjectRoot = get().agentProjectOverview?.projectRoot || '';
          const projectMemoryBlock = (isPdfAssemblyTask && !neutralEngine) || !activeProjectRoot
            ? ''
            : formatProjectMemoryBlock(readPages(activeProjectRoot), 200);
          const execPrompt = buildAgentExecutionPrompt({
            userRequest: plan.prompt,
            bookPdfAssembly: isPdfAssemblyTask,
            neutral: isTaskProfileEnabled(),
            planSummary: planSummaryText,
            targetFiles,
            context,
            language,
            previousError,
            investigationNotes:
              investigationNotesList.length > 0
                ? investigationNotesList.join('\n\n---\n\n').slice(-18_000)
                : undefined,
            conversationHistory: execHistory,
            ragContext: planRagContextCache.get(planId),
            projectMemory: projectMemoryBlock,
          });

          const adaptiveExecCtx = Math.min(
            execMaxCtx,
            Math.max(4096, Math.ceil((systemPrompt.length + execPrompt.length) / 3 / 1024) * 1024 + 4096)
          );

          const remoteProposerSlots =
            shouldUseP2PExec && nodeId ? Math.min(3, eligibleWorkers.length) : 0;
          const canAddHybridLocalProposer =
            remoteProposerSlots === 1 && ollamaStatus.running && models.length > 0;
          const totalAvailableProposers =
            remoteProposerSlots + (canAddHybridLocalProposer ? 1 : 0);
          const useEnsembleHere =
            !isPdfAssemblyTask &&
            shouldActivateAgentEnsemble({
              planReadOnly,
              taskCategory: execSampling.category,
              availableProposers: totalAvailableProposers,
              routingMode,
              deepLoopLevel: get().deepLoopLevel,
              attempt,
              selectedModel,
              userRequest: corePlanPrompt,
            });

          let handledByEnsemble = false;
          if (useEnsembleHere && nodeId && remoteProposerSlots >= 1) {
            const schedule = buildEnsembleProposerSchedule({
              baseTemperature: execSampling.temperature,
              proposerCount: Math.min(3, totalAvailableProposers),
              language,
            });
            const remoteSchedule = canAddHybridLocalProposer
              ? schedule.slice(0, remoteProposerSlots)
              : schedule;
            const localSlot = canAddHybridLocalProposer
              ? schedule[schedule.length - 1]
              : null;

            set({
              agentStreamingText: '',
              agentStatusText:
                language === 'en'
                  ? `P2P Ensemble MoA (${schedule.length} proposers + deterministic oracle)...`
                  : `Ensemble MoA P2P (${schedule.length} proposer + oracolo deterministico)...`,
            });

            try {
              const remoteSwarmPromise = syndNetworkClient.dispatchSwarmTask({
                sessionId: `agent-moa-${attempt}-${Date.now()}`,
                requesterNodeId: nodeId,
                authToken,
                model: selectedModel,
                language,
                autoTrimToWorkers: true,
                allowReassign: true,
                modelStrategy: 'best-fit',
                taskCategory: execSampling.category,
                executionMode: 'agentic',
                ensemble: true,
                subtasks: remoteSchedule.map((slot) => ({
                  subtaskId: `moa-p${slot.slotIndex + 1}`,
                  label: `Proposer ${slot.slotIndex + 1}`,
                  prompt: trimPromptToFitCtx(
                    `${execPrompt}\n\n${slot.diversityHint}`,
                    systemPrompt,
                    adaptiveExecCtx
                  ),
                  systemOverride: systemPrompt,
                  temperature: slot.temperature,
                  maxTokens: execMaxTokens,
                  numCtx: adaptiveExecCtx,
                  phase: `moa-${attempt}-${slot.slotIndex + 1}`,
                })),
              });

              const localProposalPromise: Promise<EnsembleProposalInput | null> = localSlot
                ? (async () => {
                    const localMoaModel = resolveLocalBestFitModel(
                      models,
                      get().hardwareSpecs,
                      selectedModel,
                      false,
                      execSampling.category,
                      'agentic'
                    );
                    const localRaw = await generateCode({
                      prompt: `${execPrompt}\n\n${localSlot.diversityHint}`,
                      model: localMoaModel,
                      ollamaUrl,
                      language,
                      systemOverride: systemPrompt,
                      temperature: localSlot.temperature,
                      repeatPenalty: execSampling.repeatPenalty,
                      repeatLastN: execSampling.repeatLastN,
                      maxTokens: execMaxTokens,
                      numCtx: adaptiveExecCtx,
                      emitStream: false,
                    });
                    return {
                      proposerId: `moa-local-${localSlot.slotIndex + 1}`,
                      workerNodeId: nodeId || 'local',
                      workerName: language === 'en' ? 'Local Node' : 'Nodo Locale',
                      workerTier: get().tier,
                      model: localMoaModel,
                      temperature: localSlot.temperature,
                      rawResponse: localRaw,
                    };
                  })().catch(() => null)
                : Promise.resolve(null);

              const [swarmRes, localProp] = await Promise.all([
                remoteSwarmPromise.catch(() => null),
                localProposalPromise,
              ]);

              if (swarmRes) {
                totalCreditsCost += swarmRes.totalCreditsTransferred || 0;
                if (typeof swarmRes.requesterBalanceAfter === 'number') {
                  set({ credits: swarmRes.requesterBalanceAfter });
                }
              }

              const proposals: EnsembleProposalInput[] = [];
              if (swarmRes) {
                for (let idx = 0; idx < swarmRes.results.length; idx += 1) {
                  const r = swarmRes.results[idx];
                  proposals.push({
                    proposerId: r.subtaskId || `moa-r${idx + 1}`,
                    jobId: r.jobId,
                    workerNodeId: r.workerNodeId,
                    workerName: r.workerName,
                    workerTier: r.workerTier,
                    model: r.model,
                    temperature: remoteSchedule[idx]?.temperature ?? execSampling.temperature,
                    rawResponse: r.fullResponse,
                  });
                }
              }
              if (localProp) {
                proposals.push(localProp);
              }

              if (proposals.length >= 2) {
                const ensembleBaseline = new Map<string, BaselineFileSnapshot>();
                const ensureBaselineRecorded = async (fPath: string) => {
                  if (!originalContents.has(fPath)) {
                    try {
                      const existing = await readProjectFile(fPath);
                      originalContents.set(fPath, { existed: true, content: existing.content });
                    } catch {
                      originalContents.set(fPath, { existed: false, content: '' });
                    }
                  }
                  if (!ensembleBaseline.has(fPath)) {
                    const prevAttempt = previousAttemptFileContents.get(fPath);
                    if (prevAttempt !== undefined) {
                      ensembleBaseline.set(fPath, { existed: true, content: prevAttempt });
                    } else {
                      const orig = originalContents.get(fPath)!;
                      ensembleBaseline.set(fPath, { existed: orig.existed, content: orig.content });
                    }
                  }
                };

                for (const tf of targetFiles) {
                  await ensureBaselineRecorded(tf.path);
                }

                const moaOutcome = await evaluateEnsembleCandidates({
                  userRequest: corePlanPrompt,
                  taskCategory: execSampling.category,
                  plannedPaths: plan.files.map((f) => f.path),
                  baselineFiles: ensembleBaseline,
                  proposals,
                  language,
                  writeWorkspaceFile: async (fPath, content) => {
                    await ensureBaselineRecorded(fPath);
                    await writeProjectFile(fPath, content);
                  },
                  deleteWorkspaceFile: async (fPath) => {
                    await deleteProjectFile(fPath).catch(() => {});
                  },
                  readWorkspaceFile: async (fPath) => {
                    await ensureBaselineRecorded(fPath);
                    return (await readProjectFile(fPath)).content;
                  },
                  verifyWorkspace: async (candTouched) => {
                    for (const touched of candTouched) {
                      const lockErr = checkLockedTestWriteViolation(touched, lockedTestPaths);
                      if (lockErr) {
                        return {
                          passed: false,
                          issues: [`[locked-test] ${lockErr}`],
                        };
                      }
                    }
                    const cpuCheck = await runParallelCpuValidation(candTouched).catch(() => null);
                    if (!cpuCheck) {
                      return {
                        passed: false,
                        issues: ['[cpu-validate] Parallel CPU validation failed internally'],
                      };
                    }
                    if (!cpuCheck.success) {
                      return {
                        passed: false,
                        issues: cpuCheck.issues.map(
                          (iss) => `[${iss.tool}] ${iss.file}: ${iss.message}`
                        ),
                      };
                    }
                    if (isBugFixRequest(corePlanPrompt) && !preVerifiedRedTestPath) {
                      const touchedExistingSrc = candTouched.some(
                        (p) =>
                          !isTestFilePath(p) &&
                          /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|rs|py|go)$/i.test(
                            p.replace(/\\/g, '/')
                          ) &&
                          originalContents.get(p)?.existed === true
                      );
                      const hasRegTest = candTouched.some((p) => isTestFilePath(p));
                      if (touchedExistingSrc && !hasRegTest) {
                        return {
                          passed: false,
                          issues: ['[regression-test] Missing regression test for bug fix'],
                        };
                      }
                      if (touchedExistingSrc && hasRegTest) {
                        const overlay = candTouched
                          .filter(
                            (p) =>
                              !isTestFilePath(p) &&
                              /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|rs|py|go)$/i.test(
                                p.replace(/\\/g, '/')
                              ) &&
                              originalContents.get(p)?.existed === true
                          )
                          .map((p) => ({
                            path: p,
                            content: originalContents.get(p)?.content ?? '',
                          }));
                        if (overlay.length > 0) {
                          const preFixGreen = await verifyRegressionTestRedBeforeFix(overlay).catch(
                            () => null
                          );
                          if (preFixGreen) {
                            return {
                              passed: false,
                              issues: [`[regression-test] ${preFixGreen.message}`],
                            };
                          }
                        }
                      }
                    }
                    return { passed: true, issues: [] };
                  },
                });

                const chosen = moaOutcome.winner || moaOutcome.bestFallback;
                if (chosen && chosen.proposedFiles.size > 0) {
                  handledByEnsemble = true;
                  actions = [];
                  for (const [fPath, fContent] of chosen.proposedFiles.entries()) {
                    const committed = await commitWriteToProject(
                      fPath,
                      fContent,
                      nextPendingMap,
                      passTouchedPaths
                    );
                    if (committed) {
                      attemptChangedContent = true;
                    }
                  }
                  void get().refreshAgentProjectTree();
                  if (
                    moaOutcome.winner &&
                    moaOutcome.winner.jobId &&
                    moaOutcome.winner.workerNodeId !== nodeId &&
                    !rewardedRemoteJobIds.has(moaOutcome.winner.jobId)
                  ) {
                    rewardedRemoteJobIds.add(moaOutcome.winner.jobId);
                    const bonusAck = await syndNetworkClient
                      .reportAcceptedContribution({
                        jobId: moaOutcome.winner.jobId,
                        requesterNodeId: nodeId,
                        authToken,
                        kind: 'ensemble_winning_candidate',
                      })
                      .catch(() => null);
                    if (bonusAck && bonusAck.bonusCreditsTransferred > 0) {
                      totalCreditsCost += bonusAck.bonusCreditsTransferred;
                      if (typeof bonusAck.requesterBalanceAfter === 'number') {
                        set({ credits: bonusAck.requesterBalanceAfter });
                      }
                    }
                  }
                  const moaBadge =
                    language === 'en'
                      ? `🧬 Ensemble MoA (${moaOutcome.greenCount}/${moaOutcome.evaluatedCount} green): selected **${chosen.workerName}** (\`${chosen.model}\`).`
                      : `🧬 Ensemble MoA (${moaOutcome.greenCount}/${moaOutcome.evaluatedCount} verdi): selezionato **${chosen.workerName}** (\`${chosen.model}\`).`;
                  finalSummary = chosen.summaryText
                    ? `${moaBadge}\n\n${chosen.summaryText}`
                    : moaBadge;
                  recordDebugLog({
                    level: 'info',
                    source: 'EnsembleOracle',
                    message: `evaluated=${moaOutcome.evaluatedCount} green=${moaOutcome.greenCount} dedup=${moaOutcome.deduplicatedCount} chosen=${chosen.proposerId} (${chosen.workerName} / ${chosen.model})`,
                  });
                }
              }
            } catch (moaErr) {
              recordDebugLog({
                level: 'warn',
                source: 'EnsembleOracle',
                message: `Ensemble fallback to single execution: ${extractErrorMessage(moaErr, 'unknown')}`,
              });
            }
          }

          if (!handledByEnsemble) {
            rawExecText = await runExecutionModel({
              sessionTag: `exec-${attempt}`,
              promptText: execPrompt,
              phase: 'refine',
              numCtx: adaptiveExecCtx,
              emitStream: true,
            });

            const parsedActions = parseAgentToolActions(
              rawExecText,
              plan.files.map((f) => f.path)
            );
            actions = isPdfAssemblyTask && !neutralEngine
              ? parsedActions.actions.filter(
                  (action) =>
                    action.type === 'write_file' &&
                    action.path.toLowerCase() ===
                      (pdfBuilderTarget || 'build_pdf.py').toLowerCase()
                )
              : parsedActions.actions;
            finalSummary = parsedActions.summaryText;
          }
        }

        for (const action of actions) {
          if (action.type === 'read_file') {
            const readKey = action.path.trim();
            if (readFilePaths.has(readKey)) {
              continue;
            }
            readFilePaths.add(readKey);
            set({
              agentStatusText: `Reading \`${action.path}\`...`,
            });
            try {
              const readRes = await readProjectFile(action.path);
              const alreadyInPrompt = targetFiles.some(
                (t) =>
                  t.path === readRes.relativePath &&
                  typeof t.currentContent === 'string' &&
                  t.currentContent.length > 0 &&
                  !t.currentContent.includes('... [estratto di riferimento troncato]')
              );
              upsertTargetFileContent(readRes.relativePath, readRes.content, 'reference');
              const readPayload = readRes.compressedSummary || readRes.content.slice(0, 6000);
              if (readRes.compressed && (readRes.indexedChunks || 0) > 0) {
                latestContextIndexBadge = {
                  totalBytes: readRes.sizeBytes,
                  shownBytes: readPayload.length,
                  indexedChunks: readRes.indexedChunks || 0,
                  source: readRes.relativePath,
                };
              }
              investigationNotesList.push(
                `--- READ PROJECT FILE: ${readRes.relativePath} ---\n${readPayload}`
              );
              if (!alreadyInPrompt) {
                investigatedInPass = true;
              }
            } catch (readErr) {
              investigationNotesList.push(
                `--- READ PROJECT FILE: ${action.path} ---\nError: ${extractErrorMessage(readErr, 'File not found')}`
              );
              investigatedInPass = true;
            }
          } else if (action.type === 'fetch_url') {
            const urlKey = action.url.trim();
            if (fetchedUrls.has(urlKey)) {
              continue;
            }
            fetchedUrls.add(urlKey);
            investigatedInPass = true;
            set({
              agentStatusText:
                language === 'en'
                  ? `Fetching ${action.url}...`
                  : `Lettura ${action.url}...`,
            });
            const links = await fetchExternalLinks([action.url]).catch(() => []);
            const block = formatExternalLinksContextBlock(links, language);
            if (block) {
              investigationNotesList.push(block);
            }
          } else if (action.type === 'search_external') {
            const queryKey = action.query.trim().toLowerCase();
            if (!queryKey || searchedQueries.has(queryKey)) {
              continue;
            }
            searchedQueries.add(queryKey);
            investigatedInPass = true;
            set({
              agentStatusText:
                language === 'en'
                  ? `Searching "${action.query}"...`
                  : `Ricerca "${action.query}"...`,
            });
            const includeGh =
              /\b(github|repo|api|sdk|library|css|html|theme|react|vue|tailwind|rust|npm)\b/i.test(
                action.query
              ) ||
              !/\b(libro|book|manuale|manual|guida|capitolo|capitoli|scaletta|ebook|romanzo)\b/i.test(
                plan.prompt
              );
            const links = await searchExternalContext([action.query], includeGh).catch(() => []);
            const block = formatExternalLinksContextBlock(links, language);
            if (block) {
              investigationNotesList.push(block);
            } else {
              investigationNotesList.push(
                `Search query "${action.query}" returned no external results.`
              );
            }
          } else if (action.type === 'ctx_search') {
            const pendingQ = action.queries.filter((q) => {
              const key = q.trim().toLowerCase();
              if (!key || searchedCtxQueries.has(key)) return false;
              searchedCtxQueries.add(key);
              return true;
            });
            if (pendingQ.length === 0) {
              continue;
            }
            investigatedInPass = true;
            set({
              agentStatusText:
                language === 'en'
                  ? `Searching context index (${pendingQ.join(', ')})...`
                  : `Ricerca Context Index (${pendingQ.join(', ')})...`,
            });
            const hitBatches = await Promise.all(
              pendingQ.map((q) =>
                ctxSearch({ query: q, scope: 'project', limit: 4 })
                  .then((hits) => ({ q, hits }))
                  .catch(() => ({ q, hits: [] }))
              )
            );
            for (const { q, hits } of hitBatches) {
              if (hits.length > 0) {
                const formatted = hits
                  .map(
                    (h) =>
                      `[${h.source} L${h.startLine}-${h.endLine} (${h.chunkId})]\n${h.snippet}`
                  )
                  .join('\n\n');
                investigationNotesList.push(
                  `--- CONTEXT INDEX SEARCH "${q}" ---\n${formatted}`
                );
              } else {
                investigationNotesList.push(
                  `Context Index search "${q}" returned no matches.`
                );
              }
            }
          } else if (action.type === 'create_directory') {
            if (planReadOnly) {
              readOnlyWritesBlocked = true;
              readOnlyBlockedCount += 1;
              readOnlyBlockReason =
                readOnlyBlockReason ||
                `Blocked directory creation "${action.path}": the plan is read-only (0 files).`;
              continue;
            }
            await createProjectDirectory(action.path);
          } else if (action.type === 'write_file') {
            if (
              await commitWriteToProject(
                action.path,
                action.content,
                nextPendingMap,
                passTouchedPaths,
                { unclosed: action.unclosed }
              )
            ) {
              attemptChangedContent = true;
              succeededPathsThisPass.add(action.path);
            } else {
              // Scrittura rifiutata dalle guardie (elision/anti-rimpicciolimento/troncamento):
              // registra il target così la recovery mirata (pendingPatchRecoveries) lo ripropone
              // con un prompt single-file dedicato e il motivo del rifiuto.
              failedPatchTargets.push({
                path: action.path,
                error:
                  patchErrorThisPass ||
                  `Write block for "${action.path}" produced no committed changes.`,
              });
            }
          } else if (action.type === 'edit_file') {
            const patchRes = await resolveSurgicalPatchContent(action.path, action.edits);
            if (patchRes.ok) {
              if (
                await commitWriteToProject(
                  action.path,
                  patchRes.nextContent,
                  nextPendingMap,
                  passTouchedPaths
                )
              ) {
                attemptChangedContent = true;
                succeededPathsThisPass.add(action.path);
              } else {
                // Patch valida ma rifiutata al commit (es. guardia anti-rimpicciolimento o
                // elision): registra il target per la recovery mirata.
                failedPatchTargets.push({
                  path: action.path,
                  error:
                    patchErrorThisPass ||
                    `Patch for "${action.path}" was rejected before commit.`,
                });
              }
            } else {
              patchErrorThisPass = patchRes.error;
              failedPatchTargets.push({
                path: action.path,
                error: patchRes.error || 'Surgical patch SEARCH block did not match current file.',
              });
            }
          } else if (action.type === 'delete_file') {
            if (planReadOnly) {
              readOnlyWritesBlocked = true;
              readOnlyBlockedCount += 1;
              readOnlyBlockReason =
                readOnlyBlockReason ||
                `Blocked deletion of "${action.path}": the plan is read-only (0 files).`;
              emitGuardInterception('read_only', action.path, readOnlyBlockReason);
              continue;
            }
            const lockedDeleteErr = checkLockedTestWriteViolation(action.path, lockedTestPaths);
            if (lockedDeleteErr) {
              patchErrorThisPass = lockedDeleteErr;
              recordDebugLog({
                level: 'warn',
                source: 'Locked Test Guard',
                message: lockedDeleteErr,
              });
              emitGuardInterception('locked_test', action.path, lockedDeleteErr);
              failedPatchTargets.push({ path: action.path, error: lockedDeleteErr });
              continue;
            }
            let orig = originalContents.get(action.path);
            if (!orig) {
              try {
                const existing = await readProjectFile(action.path);
                orig = { existed: true, content: existing.content };
              } catch {
                orig = { existed: false, content: '' };
              }
            }
            await deleteProjectFile(action.path);
            attemptChangedContent = true;
            passTouchedPaths.push(action.path);
            writtenFilesThisPlan.add(action.path);
            nextPendingMap[action.path] = {
              path: action.path,
              action: 'delete',
              status: pendingStatus,
              originalContent: orig.content,
              proposedContent: '',
            };
          } else if (action.type === 'run_command') {
            cmdsToRun.push(action.command);
          } else if (action.type === 'probe_environment') {
            // Introspezione read-only: esegue il comando e riporta l'esito nelle note
            // di investigazione così il modello lo vede al giro successivo, senza
            // toccare file né stato del progetto.
            if (probedCommands.has(action.command)) {
              continue;
            }
            probedCommands.add(action.command);
            set({ agentStatusText: `Probing environment \`${action.command}\`...` });
            try {
              const probeRes = await get().runAgentTerminalCommand(action.command);
              const probeOut = [probeRes?.stdout, probeRes?.stderr]
                .filter(Boolean)
                .join('\n')
                .trim();
              const probeBody =
                probeOut ||
                (probeRes?.success
                  ? '(no output)'
                  : `exit ${probeRes?.exitCode ?? 1}`);
              investigationNotesList.push(
                `--- ENVIRONMENT PROBE: ${action.command} ---\n${probeBody.slice(0, 2000)}`
              );
            } catch (probeErr) {
              investigationNotesList.push(
                `--- ENVIRONMENT PROBE: ${action.command} ---\nError: ${extractErrorMessage(probeErr, 'probe failed')}`
              );
            }
            investigatedInPass = true;
          }
        }

        // Recovery mirato per file: se il modello ha saltato file pianificati o non ha emesso delimitatori validi,
        // esegue una generazione dedicata per ogni singolo file mancante (molto piu' affidabile sui modelli 3B-14B).
        if (!investigatedInPass || attempt >= 2) {
          const missingPlanned = plannedWriteTargets.filter(
            (pf) => !writtenFilesThisPlan.has(pf.path)
          );
          if (missingPlanned.length > 0 && (attempt <= 1 || writtenFilesThisPlan.size === 0)) {
            for (const pf of missingPlanned.slice(0, 8)) {
              set({
                agentStreamingText: '',
                agentStatusText:
                  language === 'en'
                    ? `Writing \`${pf.path}\` directly...`
                    : `Scrittura mirata \`${pf.path}\`...`,
              });
              const curTarget = targetFiles.find((t) => t.path === pf.path);
              const singlePrompt = buildAgentSingleFilePrompt({
                userRequest: corePlanPrompt,
                bookPdfAssembly: isPdfAssemblyTask,
                neutral: isTaskProfileEnabled(),
                planSummary: planSummaryText,
                runtimesSummary,
                filePath: pf.path,
                fileAction: pf.action,
                fileSummary: pf.summary,
                currentContent: curTarget?.currentContent,
                relatedFiles: targetFiles,
                externalContext: plan.externalContext,
                investigationNotes:
                  investigationNotesList.length > 0
                    ? investigationNotesList.join('\n\n---\n\n').slice(-6_000)
                    : undefined,
                previousError,
                forceFullWrite: attempt >= 1,
                language,
              });
              const singleCtx = Math.min(
                16384,
                Math.max(4096, Math.ceil((systemPrompt.length + singlePrompt.length) / 3 / 1024) * 1024 + execMaxTokens)
              );
              const singleRaw = await runExecutionModel({
                sessionTag: `single-${attempt}`,
                promptText: singlePrompt,
                phase: 'refine',
                numCtx: singleCtx,
                emitStream: true,
              }).catch(() => '');

              if (singleRaw) {
                const parsedSingle = parseAgentToolActions(singleRaw, [pf.path]);
                const fileAct = parsedSingle.actions.find(
                  (a): a is Extract<typeof a, { type: 'write_file' | 'edit_file' }> =>
                    a.type === 'edit_file' || a.type === 'write_file'
                );
                if (fileAct?.type === 'write_file') {
                  if (
                    await commitWriteToProject(
                      fileAct.path,
                      fileAct.content,
                      nextPendingMap,
                      passTouchedPaths,
                      { unclosed: fileAct.unclosed }
                    )
                  ) {
                    attemptChangedContent = true;
                    succeededPathsThisPass.add(fileAct.path);
                  } else {
                    failedPatchTargets.push({
                      path: pf.path,
                      error:
                        patchErrorThisPass ||
                        `Write block for "${pf.path}" produced no committed changes.`,
                    });
                  }
                } else if (fileAct?.type === 'edit_file') {
                  const patchRes = await resolveSurgicalPatchContent(fileAct.path, fileAct.edits);
                  if (patchRes.ok) {
                    if (
                      await commitWriteToProject(
                        fileAct.path,
                        patchRes.nextContent,
                        nextPendingMap,
                        passTouchedPaths
                      )
                    ) {
                      attemptChangedContent = true;
                      succeededPathsThisPass.add(fileAct.path);
                    }
                  } else {
                    patchErrorThisPass = patchRes.error;
                    failedPatchTargets.push({
                      path: fileAct.path,
                      error:
                        patchRes.error ||
                        'Surgical patch SEARCH block did not match current file.',
                    });
                  }
                } else {
                  failedPatchTargets.push({
                    path: pf.path,
                    error: `No valid <<<SYND_WRITE path="${pf.path}">>> block returned.`,
                  });
                }
              } else {
                failedPatchTargets.push({
                  path: pf.path,
                  error: `Empty response when generating "${pf.path}".`,
                });
              }
            }
          }

          const pendingPatchRecoveries = failedPatchTargets.filter(
            (ft) => !succeededPathsThisPass.has(ft.path)
          );
          if (pendingPatchRecoveries.length > 0 && attempt < 3) {
            const seenPatchPaths = new Set<string>();
            for (const failedTarget of pendingPatchRecoveries) {
              if (seenPatchPaths.has(failedTarget.path)) continue;
              seenPatchPaths.add(failedTarget.path);
              const curTarget = targetFiles.find((t) => t.path === failedTarget.path);
              const plannedMeta = plannedWriteTargets.find((pf) => pf.path === failedTarget.path);
              set({
                agentStreamingText: '',
                agentStatusText:
                  language === 'en'
                    ? `Recovering \`${failedTarget.path}\` with full rewrite...`
                    : `Ripristino mirato di \`${failedTarget.path}\`...`,
              });
              const recoveryPrompt = buildAgentSingleFilePrompt({
                userRequest: corePlanPrompt,
                bookPdfAssembly: isPdfAssemblyTask,
                neutral: isTaskProfileEnabled(),
                planSummary: planSummaryText,
                runtimesSummary,
                filePath: failedTarget.path,
                fileAction: plannedMeta?.action || 'modify',
                fileSummary:
                  plannedMeta?.summary ||
                  `Fix remaining error cleanly: ${failedTarget.error.slice(0, 180)}`,
                currentContent: curTarget?.currentContent,
                relatedFiles: targetFiles,
                externalContext: plan.externalContext,
                investigationNotes:
                  investigationNotesList.length > 0
                    ? investigationNotesList.join('\n\n---\n\n').slice(-6_000)
                    : undefined,
                previousError: failedTarget.error,
                forceFullWrite: true,
                language,
              });
              const recoveryCtx = Math.min(
                16384,
                Math.max(
                  4096,
                  Math.ceil((systemPrompt.length + recoveryPrompt.length) / 3 / 1024) * 1024 +
                    execMaxTokens
                )
              );
              const recoveryRaw = await runExecutionModel({
                sessionTag: `recover-${attempt}`,
                promptText: recoveryPrompt,
                phase: 'refine',
                numCtx: recoveryCtx,
                emitStream: true,
              }).catch(() => '');

              if (recoveryRaw) {
                const parsedRecovery = parseAgentToolActions(recoveryRaw, [failedTarget.path]);
                const recoveryAct = parsedRecovery.actions.find(
                  (a): a is Extract<typeof a, { type: 'write_file' | 'edit_file' }> =>
                    a.type === 'write_file' || a.type === 'edit_file'
                );
                if (recoveryAct?.type === 'write_file') {
                  if (
                    await commitWriteToProject(
                      recoveryAct.path,
                      recoveryAct.content,
                      nextPendingMap,
                      passTouchedPaths,
                      { unclosed: recoveryAct.unclosed }
                    )
                  ) {
                    attemptChangedContent = true;
                    succeededPathsThisPass.add(recoveryAct.path);
                    patchErrorThisPass = undefined;
                  }
                } else if (recoveryAct?.type === 'edit_file') {
                  const patchRes2 = await resolveSurgicalPatchContent(
                    recoveryAct.path,
                    recoveryAct.edits
                  );
                  if (patchRes2.ok) {
                    if (
                      await commitWriteToProject(
                        recoveryAct.path,
                        patchRes2.nextContent,
                        nextPendingMap,
                        passTouchedPaths
                      )
                    ) {
                      attemptChangedContent = true;
                      succeededPathsThisPass.add(recoveryAct.path);
                      patchErrorThisPass = undefined;
                    }
                  }
                }
              }
            }
          }
        }

        // Aggiunge anche i comandi pianificati nella Fase 1 solo quando ci sono effettive scritture o nessuna investigazione pendente
        const pdfBuilderWasWritten = passTouchedPaths.some(
          (path) => path.toLowerCase() === (pdfBuilderTarget || 'build_pdf.py').toLowerCase()
        );
        if (
          (attempt === 0 &&
            (passTouchedPaths.length > 0 || !investigatedInPass || planReadOnly)) ||
          (isPdfAssemblyTask && (pdfBuilderWasWritten || !investigatedInPass))
        ) {
          for (const plannedCmd of plan.commands) {
            if (!cmdsToRun.includes(plannedCmd)) {
              cmdsToRun.push(plannedCmd);
            }
          }
          if (isPdfAssemblyTask && !cmdsToRun.includes('python3 build_pdf.py')) {
            cmdsToRun.push('python3 build_pdf.py');
          }
        }

        set({ agentPendingChanges: nextPendingMap });

        // Se l'Agente ha chiesto letture/ricerche senza ancora scrivere file, prosegui automaticamente al giro successivo.
        // Fix 3.43 (E): NON azzerare l'errore se resta una verifica rossa non risolta (altrimenti si
        // perderebbe l'unico suggerimento utile al modello per riparare).
        if (
          investigatedInPass &&
          passTouchedPaths.length === 0 &&
          cmdsToRun.length === 0 &&
          attempt < 3 &&
          !planReadOnly &&
          !pendingVerificationError
        ) {
          previousError = undefined;
          continue;
        }

        // Guardia anti-fallimento silenzioso: non chiudere MAI come completato con 0 scritture e 0 comandi.
        // I piani di sola lettura (0 file) sono l'eccezione: non ci si aspetta alcuna scrittura, quindi
        // non vanno sollecitati a produrre blocchi `<<<SYND_WRITE>>>`.
        if (
          !planReadOnly &&
          writtenFilesThisPlan.size === 0 &&
          cmdsToRun.length === 0 &&
          !investigatedInPass
        ) {
          recordDebugLog({
            level: 'warn',
            source: 'Agent Execution',
            message: `Attempt ${attempt + 1} produced 0 valid file writes`,
            details: rawExecText.slice(0, 600),
          });
          lastCommandFailed = true;
          previousError =
            'Your previous response produced ZERO valid <<<SYND_WRITE path="...">>> blocks. Output ONLY complete <<<SYND_WRITE path="...">>>...<<<END_SYND_WRITE>>> blocks for the target files immediately.';
          continue;
        }

        // Apre in tab i file modificati/creati e seleziona il primo
        const touchedPaths = Object.keys(nextPendingMap);
        for (const tp of touchedPaths.slice(0, 6)) {
          await get().selectAgentFile(tp);
        }
        if (touchedPaths.length > 0) {
          await get().selectAgentFile(touchedPaths[0]);
        }

        const stillMissingPlanned = plannedWriteTargets.filter(
          (pf) => !writtenFilesThisPlan.has(pf.path) && !cpuFastPathSatisfiedPaths.has(pf.path)
        );
        lastCommandFailed = Boolean(patchErrorThisPass);
        // Fix 3.43 (E): se un tentativo precedente ha lasciato una verifica ROSSA non risolta e
        // questo tentativo non l'ha ancora rieseguita, manteniamo l'errore visibile al modello
        // (altrimenti il fallimento dei test andrebbe perso e la run chiuderebbe "completata").
        previousError = patchErrorThisPass || pendingVerificationError;
        previousErrorFromPatchFailure = Boolean(patchErrorThisPass);
        if (!lastCommandFailed && stillMissingPlanned.length > 0 && attempt < 2) {
          lastCommandFailed = true;
          previousError = `Planned target file(s) still missing or unchanged: ${stillMissingPlanned
            .map((f) => f.path)
            .join(', ')}. Complete them using full <<<SYND_WRITE path="...">>> blocks.`;
        }

        // Validazione parallela su core CPU locali + integrità web + Runtime Smoke Test reale in sandbox
        // Fix 3.43 (E): rieseguiamo la verifica anche se questo tentativo non ha prodotto nuove
        // scritture, quando resta un fallimento di verifica non risolto (`pendingVerificationError`).
        if (
          touchedPaths.length > 0 &&
          !patchErrorThisPass &&
          (attemptChangedContent ||
            attempt === 0 ||
            passTouchedPaths.length > 0 ||
            Boolean(pendingVerificationError))
        ) {
          // Questa verifica ricalcola l'esito da zero.
          pendingVerificationError = undefined;
          setExecStepStatus('execute', 'done');
          setExecStepStatus('verify', 'in_progress', `attempt ${attempt + 1}`);
          set({
            agentStatusText:
              language === 'en'
                ? 'Validating files on parallel CPU cores...'
                : 'Validazione parallela su core CPU...',
          });
          const cpuVal = await runParallelCpuValidation(touchedPaths).catch((err) => {
            recordDebugLog({
              level: 'warn',
              source: 'CpuValidation',
              message: `runParallelCpuValidation è fallita: ${err instanceof Error ? err.message : String(err)}`,
            });
            return null;
          });
          // Se la validazione non è stata eseguita (errore interno) NON possiamo dichiarare un
          // esito "verde": sarebbe un falso successo nonostante errori reali nel codice.
          if (cpuVal === null) {
            lastCommandFailed = true;
            previousError =
              'La validazione parallela (cargo check / node / tsc) non è stata eseguita per un errore interno; impossibile confermare che il codice compili.';
            pendingVerificationError = previousError;
          }
          if (cpuVal && cpuVal.checkedFiles > 0) {
            const issueLines = cpuVal.issues
              .map((iss) => `[${iss.tool}] ${iss.file}: ${iss.message}`)
              .join('\n');
            const valRecord: CommandOutputResult = {
              command: `cpu-validate (${cpuVal.threadsUsed} threads)`,
              workingDir: context.projectRoot,
              stdout: cpuVal.success ? cpuVal.summary : '',
              stderr: cpuVal.success ? '' : `${cpuVal.summary}\n${issueLines}`,
              exitCode: cpuVal.success ? 0 : 1,
              success: cpuVal.success,
              durationMs: cpuVal.durationMs,
              timestamp: Date.now(),
            };
            executedCommands.push(valRecord);
            attemptCommands.push(valRecord);
            set((state) => ({
              agentTerminalHistory: [...state.agentTerminalHistory.slice(-29), valRecord],
            }));
            if (!cpuVal.success) {
              lastCommandFailed = true;
              previousError = `Parallel CPU syntax/type validation failed:\n${issueLines}`;
              // Fix 3.43 (E): memorizza il fallimento (compilazione E/O test del progetto) così da
              // non perderlo se il prossimo tentativo non produrrà nuove scritture.
              pendingVerificationError = previousError;
              // Errore di compilazione/validazione (non una patch non allineata): la riparazione
              // deve usare una patch chirurgica mirata, non forzare la riscrittura integrale.
              previousErrorFromPatchFailure = false;
            }
          }

          // Verifica cross-file full-stack (HTML/CSS/JS/Python/PHP/requirements)
          const touchedWebFiles =
            touchedPaths.some((p) =>
              /\.(?:html?|css|scss|js|mjs|jsx|ts|tsx|py|php)$|(?:^|\/)requirements\.txt$/i.test(p)
            ) || WEB_UI_INTENT_RE.test(corePlanPrompt);
          if (!patchErrorThisPass && touchedWebFiles) {
            const webFilesForCheck = targetFiles
              .filter(
                (tf) =>
                  typeof tf.currentContent === 'string' &&
                  nextPendingMap[tf.path]?.action !== 'delete'
              )
              .map((tf) => ({
                path: tf.path,
                content: tf.currentContent as string,
              }));
            const liveTreePaths = Array.from(
              new Set([
                ...allTreeFiles,
                ...Object.entries(nextPendingMap)
                  .filter(([, entry]) => entry.action !== 'delete')
                  .map(([p]) => p),
              ])
            );
            const webIssues = validateFrontendProjectIntegrity(
              webFilesForCheck,
              liveTreePaths,
              { requireWebUi: WEB_UI_INTENT_RE.test(corePlanPrompt) }
            );
            if (webIssues.length > 0) {
              // Se HTML referenzia asset locali mancanti (.css/.js), manca package.json/tsconfig.json o un import locale .ts/.tsx,
              // li accoda automaticamente nei target cosi' il giro di recovery li genera subito uno per uno.
              for (const iss of webIssues) {
                if (iss.startsWith('[package.json]') && !plannedWriteTargets.some((pf) => pf.path === 'package.json')) {
                  plannedWriteTargets.unshift({
                    path: 'package.json',
                    action: 'create',
                    summary: 'Manifest package.json con dipendenze e script TypeScript/React/Next reali',
                  });
                }
                if (iss.startsWith('[tsconfig.json]') && !plannedWriteTargets.some((pf) => pf.path === 'tsconfig.json')) {
                  plannedWriteTargets.unshift({
                    path: 'tsconfig.json',
                    action: 'create',
                    summary: 'Configurazione TypeScript con alias @/* e JSX preserve',
                  });
                }
                const missingModuleMatch = iss.match(
                  /^\[([^\]]+)\]\s+Import locale inesistente:\s+"([^"]+)"/
                );
                if (missingModuleMatch && (missingModuleMatch[2].startsWith('.') || missingModuleMatch[2].startsWith('@/'))) {
                  const importerPath = missingModuleMatch[1];
                  const rawSpec = missingModuleMatch[2].trim().split('?')[0];
                  const baseParts = rawSpec.startsWith('@/')
                    ? []
                    : importerPath.includes('/')
                      ? importerPath.slice(0, importerPath.lastIndexOf('/')).split('/')
                      : [];
                  const specParts = (rawSpec.startsWith('@/') ? rawSpec.slice(2) : rawSpec).split('/');
                  const resolvedParts: string[] = [...baseParts];
                  for (const seg of specParts) {
                    if (!seg || seg === '.') continue;
                    if (seg === '..') resolvedParts.pop();
                    else resolvedParts.push(seg);
                  }
                  const resolvedBase = resolvedParts.join('/');
                  // Import senza estensione: la risoluzione deve rispettare lo stack reale del
                  // progetto, altrimenti si crea il modulo con l'estensione sbagliata
                  // (es. `./pages/Checkin` da `src/App.jsx` -> `Checkin.ts` invece di `.jsx`).
                  const resolvedMod = resolvedBase
                    ? resolveImportedModulePath(resolvedBase, importerPath, [
                        ...allTreeFiles,
                        ...targetFiles.map((tf) => tf.path),
                        ...plannedWriteTargets.map((pf) => pf.path),
                      ])
                    : resolvedBase;
                  if (
                    resolvedMod &&
                    !resolvedMod.includes('..') &&
                    !plannedWriteTargets.some((pf) => pf.path === resolvedMod)
                  ) {
                    plannedWriteTargets.push({
                      path: resolvedMod,
                      action: 'create',
                      summary: `Modulo locale importato da ${importerPath} (${rawSpec})`,
                    });
                  }
                }
                const orphanEntryMatch = iss.match(
                  /^\[([^\]]+)\]\s+Entry legacy orfano\s+"([^"]+)"/
                );
                if (orphanEntryMatch) {
                  const orphanPath = orphanEntryMatch[2].trim().replace(/^\.\//, '');
                  if (orphanPath && !orphanPath.includes('..')) {
                    // Non ricreare l'orfano se era in coda come "create" e pianifica la rimozione.
                    const pendingIdx = plannedWriteTargets.findIndex((pf) => pf.path === orphanPath);
                    if (pendingIdx >= 0) plannedWriteTargets.splice(pendingIdx, 1);
                    if (
                      !plannedWriteTargets.some((pf) => pf.path === orphanPath && pf.action === 'delete')
                    ) {
                      plannedWriteTargets.push({
                        path: orphanPath,
                        action: 'delete',
                        summary: `Entry legacy orfano in architettura Vite (src/): rimozione di ${orphanPath}`,
                      });
                    }
                  }
                }
                if (iss.includes('manca il frontend UI')) {
                  // Remediation architecture-aware: NON forzare un frontend vanilla
                  // (index.html/app.js/styles.css "serviti dal backend") quando il piano è già
                  // React/Vue/Vite, altrimenti si mescolano due architetture e l'entry-point resta
                  // incoerente (es. index.html React + app.js vanilla). In quel caso si lascia che
                  // l'agente generi l'entry coerente con lo stack richiesto.
                  const isComponentUiPlan =
                    // Intento di stack dal piano/task: al primo check di un progetto greenfield i file
                    // (.jsx/.tsx/vite.config) NON esistono ancora, quindi il solo tree è insufficiente:
                    // se il piano richiama un framework/bundler JS non va iniettato il trio vanilla.
                    /\b(?:vite|webpack|next\.?js|nuxt|svelte(?:kit)?|remix|astro|vitejs|react|vue|angular|solid|tailwind|typescript|tsx|jsx)\b/i.test(
                      corePlanPrompt
                    ) ||
                    plannedWriteTargets.some((pf) => /\.(?:jsx|tsx|vue|svelte)$/i.test(pf.path)) ||
                    plannedWriteTargets.some((pf) => /(?:^|\/)vite\.config\.[^/]+$/i.test(pf.path)) ||
                    targetFiles.some((tf) => /\.(?:jsx|tsx|vue|svelte)$/i.test(tf.path)) ||
                    allTreeFiles.some((p) => /\.(?:jsx|tsx|vue|svelte)$/i.test(p));
                  if (!isComponentUiPlan) {
                    for (const [uiPath, uiSummary] of [
                      ['index.html', 'Entry-point HTML principale'],
                      ['styles.css', 'Foglio di stile responsive completo'],
                      ['app.js', "Logica client dell'applicazione"],
                    ] as const) {
                      if (!plannedWriteTargets.some((pf) => pf.path === uiPath)) {
                        plannedWriteTargets.push({
                          path: uiPath,
                          action: 'create',
                          summary: uiSummary,
                        });
                      }
                    }
                  }
                }
                const missingAssetMatch = iss.match(
                  /^\[([^\]]+)\]\s+Asset locale referenziato non trovato:\s+"([^"]+)"/
                );
                if (missingAssetMatch) {
                  const htmlDir = missingAssetMatch[1].includes('/')
                    ? missingAssetMatch[1].slice(0, missingAssetMatch[1].lastIndexOf('/'))
                    : '';
                  const cleanRef = missingAssetMatch[2]
                    .trim()
                    .replace(/^\.\//, '')
                    .replace(/^\//, '')
                    .split('?')[0];
                  if (
                    cleanRef &&
                    /\.(?:css|scss|js|mjs|jsx|tsx|json|webmanifest)$/i.test(cleanRef) &&
                    !cleanRef.includes('..')
                  ) {
                    const resolvedRef =
                      htmlDir && !cleanRef.startsWith(`${htmlDir}/`) && !cleanRef.includes('/')
                        ? `${htmlDir}/${cleanRef}`
                        : cleanRef;
                    if (!plannedWriteTargets.some((pf) => pf.path === resolvedRef)) {
                      plannedWriteTargets.push({
                        path: resolvedRef,
                        action: 'create',
                        summary: `Asset locale referenziato da ${missingAssetMatch[1]}`,
                      });
                    }
                  }
                }
              }
              const webErrText = webIssues.join('\n');
              const webRecord: CommandOutputResult = {
                command: 'frontend-integrity-check',
                workingDir: context.projectRoot,
                stdout: '',
                stderr: webErrText,
                exitCode: 1,
                success: false,
                durationMs: 1,
                timestamp: Date.now(),
              };
              executedCommands.push(webRecord);
              attemptCommands.push(webRecord);
              set((state) => ({
                agentTerminalHistory: [...state.agentTerminalHistory.slice(-29), webRecord],
              }));
              lastCommandFailed = true;
              const frontendErrBlock = `Frontend HTML/JS/API integrity check failed:\n${webErrText}`;
              previousError = previousError
                ? `${previousError}\n\n${frontendErrBlock}`
                : frontendErrBlock;
              pendingVerificationError = previousError;
            }
          }

          if (!patchErrorThisPass && !lastCommandFailed) {
            set({
              agentStatusText:
                language === 'en'
                  ? 'Running runtime smoke test in sandbox...'
                  : 'Esecuzione Smoke Test runtime in sandbox...',
            });
            const smokeTargets = Array.from(
              new Set([
                ...touchedPaths,
                ...allTreeFiles.filter((p) => /\.(?:html?|js|mjs|py)$/i.test(p)),
              ])
            );
            const smokeRes = await runProjectRuntimeSmokeTest(smokeTargets).catch(() => null);
            if (smokeRes && smokeRes.checksRun.length > 0) {
              const smokeIssueText = smokeRes.issues
                .map((iss) => `[${iss.tool}] ${iss.file}: ${iss.message}`)
                .join('\n');
              const smokeRecord: CommandOutputResult = {
                command: `runtime-smoke (${smokeRes.checksRun.join(', ')})`,
                workingDir: context.projectRoot,
                stdout: smokeRes.success ? smokeRes.summary : '',
                stderr: smokeRes.success ? '' : `${smokeRes.summary}\n${smokeIssueText}`,
                exitCode: smokeRes.success ? 0 : 1,
                success: smokeRes.success,
                durationMs: smokeRes.durationMs,
                timestamp: Date.now(),
              };
              executedCommands.push(smokeRecord);
              attemptCommands.push(smokeRecord);
              set((state) => ({
                agentTerminalHistory: [...state.agentTerminalHistory.slice(-29), smokeRecord],
              }));
              if (!smokeRes.success) {
                lastCommandFailed = true;
                const smokeErrBlock = `Runtime Smoke Test failed (app failed when actually executed in sandbox):\n${smokeIssueText}`;
                previousError = previousError
                  ? `${previousError}\n\n${smokeErrBlock}`
                  : smokeErrBlock;
                pendingVerificationError = previousError;
              }
            }
          }
        }

        if (!lastCommandFailed) {
          for (const cmd of sanitizeAgentCommands(cmdsToRun)) {
            set({
              agentStatusText: `Running \`${cmd}\`...`,
            });
            const res = await get().runAgentTerminalCommand(cmd);
            if (res) {
              executedCommands.push(res);
              attemptCommands.push(res);
              if (res.compressed && (res.indexedChunks || 0) > 0) {
                latestContextIndexBadge = {
                  totalBytes: res.totalBytes || 0,
                  shownBytes: res.shownBytes || 0,
                  indexedChunks: res.indexedChunks || 0,
                  source: res.command,
                };
              }
              if (!res.success) {
                lastCommandFailed = true;
                previousError = res.compressedSummary
                  ? `Command \`${cmd}\` failed (exit ${res.exitCode}):\n${res.compressedSummary}`
                  : `Command \`${cmd}\` failed (exit ${res.exitCode}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`;
                break;
              } else if (
                isPdfAssemblyTask &&
                /^(?:python3?|python)\s+(?:\.\/)?build_pdf\.py(?:\s|$)/i.test(cmd)
              ) {
                const findBookPdf = (
                  nodes: ProjectOverview['tree']
                ): ProjectOverview['tree'][number] | undefined => {
                  for (const node of nodes) {
                    if (!node.isDir && node.relativePath.toLowerCase() === 'book.pdf') {
                      return node;
                    }
                    const nested = findBookPdf(node.children);
                    if (nested) return nested;
                  }
                  return undefined;
                };
                const bookPdf = findBookPdf(get().agentProjectOverview?.tree || []);
                if (!bookPdf || bookPdf.sizeBytes === 0) {
                  lastCommandFailed = true;
                  previousError =
                    'The PDF build command exited successfully, but it did not create a non-empty book.pdf at the project root.';
                  break;
                }
                pdfOutputVerified = true;
              } else if (res.compressedSummary) {
                investigationNotesList.push(
                  `--- TERMINAL OUTPUT (${cmd}, exit 0) ---\n${res.compressedSummary}`
                );
              }
            }
          }
        }

        // Fix 3.48 (classe 5) — gate "test di regressione": il green gate (3.40) esegue solo i test
        // ESISTENTI, quindi per un bug-fix su un repo esistente un fix che tocca un modulo sorgente
        // PRE-ESISTENTE senza AGGIUNGERE/aggiornare un test che riproduca il difetto segnalato non è
        // verificabile: un "fix" che maschera il sintomo (throw) o che è no-op/dead-code passa
        // comunque, perché il difetto non è coperto. Richiediamo il test e NON chiudiamo il loop
        // "completato" finché manca: così il green gate diventa significativo (il nuovo test fa
        // fallire i falsi fix → rosso → il loop continua).
        if (
          !lastCommandFailed &&
          !pendingVerificationError &&
          isBugFixRequest(corePlanPrompt) &&
          !preVerifiedRedTestPath
        ) {
          const planPaths = Array.from(writtenFilesThisPlan);
          const touchedExistingSource = planPaths.some(
            (p) =>
              !isTestFilePath(p) &&
              /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|rs|py|go)$/i.test(p.replace(/\\/g, '/')) &&
              originalContents.get(p)?.existed === true
          );
          const addedRegressionTest = planPaths.some((p) => isTestFilePath(p));
          if (touchedExistingSource && !addedRegressionTest) {
            regressionTestRequirementFired = true;
            lastCommandFailed = true;
            previousError =
              language === 'en'
                ? 'REQUIRED: a bug fix on an existing project must ship a regression test that reproduces the reported defect (using the exact input from the report) and that would fail before the fix. Add or update a test file that exercises the fixed function, then run the test suite — without it the fix cannot be verified (a masking or no-op "fix" must not pass).'
                : 'OBBLIGATORIO: un bug-fix su un progetto esistente deve includere un test di regressione che riproduca il difetto segnalato (con l\'input esatto del report) e che fallirebbe PRIMA del fix. Aggiungi o aggiorna un file di test che eserciti la funzione corretta, poi esegui la suite: senza di esso il fix non è verificabile (un "fix" che maschera o che è no-op non deve passare).';
            pendingVerificationError = previousError;
            recordDebugLog({
              level: 'warn',
              source: 'Regression Test Guard',
              message:
                'Bug fix on an existing module without a regression test — the plan cannot complete until a test reproducing the reported defect is added.',
            });
          } else if (touchedExistingSource && addedRegressionTest) {
            // Fix 3.49 (classe 5) — "red-before-fix": avendo un test di regressione, pretendiamo che
            // sia SIGNIFICATIVO. Un test di regressione, per definizione, deve FALLIRE sul codice NON
            // corretto: se passa anche coi sorgenti pre-fix, non esercita il difetto segnalato (il
            // fix resta non verificato). L'overlay = i moduli sorgente PRE-ESISTENTI toccati, col
            // contenuto pre-fix: il core li ripristina temporaneamente ed esige la suite ROSSA.
            const overlay = planPaths
              .filter(
                (p) =>
                  !isTestFilePath(p) &&
                  /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|rs|py|go)$/i.test(p.replace(/\\/g, '/')) &&
                  originalContents.get(p)?.existed === true
              )
              .map((p) => ({ path: p, content: originalContents.get(p)?.content ?? '' }));
            if (overlay.length > 0) {
              let checkRan = false;
              const preFixStillGreen = await verifyRegressionTestRedBeforeFix(overlay)
                .then((res) => {
                  checkRan = true;
                  return res;
                })
                .catch((err) => {
                  recordDebugLog({
                    level: 'warn',
                    source: 'Regression Test Guard',
                    message: `verifica red-before-fix non eseguita: ${
                      err instanceof Error ? err.message : String(err)
                    }`,
                  });
                  return null;
                });
              regressionTestRedCheckFailed = Boolean(preFixStillGreen);
              if (preFixStillGreen) {
                lastCommandFailed = true;
                previousError =
                  language === 'en'
                    ? `The regression test is not meaningful: ${preFixStillGreen.message}`
                    : `Il test di regressione non è significativo: ${preFixStillGreen.message}`;
                pendingVerificationError = previousError;
                recordDebugLog({
                  level: 'warn',
                  source: 'Regression Test Guard',
                  message: `Regression test passes on the pre-fix sources (does not reproduce the reported defect) — the plan cannot complete: ${preFixStillGreen.message}`,
                });
              } else if (checkRan) {
                recordDebugLog({
                  level: 'info',
                  source: 'Regression Test Guard',
                  message:
                    'Red-before-fix check passed: the project suite is RED on the pre-fix sources, so the added regression test reproduces the reported defect.',
                });
              }
            }
          }
        }

        // Fix 3.43 (E): non chiudere il loop mentre resta un fallimento di verifica non risolto.
        // Senza questo, un tentativo senza nuove scritture azzererebbe `lastCommandFailed` e la run
        // terminerebbe "completata" pur con i test ancora rossi.
        if (!lastCommandFailed && !pendingVerificationError) {
          if (
            nodeId &&
            activeAttemptRemoteJobIds.length > 0 &&
            (attemptChangedContent || isLowVramTaskCategory(execSampling.category))
          ) {
            const acceptedKind = isLowVramTaskCategory(execSampling.category)
              ? 'verified_role_deliverable'
              : 'oracle_verified_patch';
            const uniqueJobIds = Array.from(new Set(activeAttemptRemoteJobIds));
            for (const acceptedJobId of uniqueJobIds) {
              if (!acceptedJobId || rewardedRemoteJobIds.has(acceptedJobId)) continue;
              rewardedRemoteJobIds.add(acceptedJobId);
              const bonusAck = await syndNetworkClient
                .reportAcceptedContribution({
                  jobId: acceptedJobId,
                  requesterNodeId: nodeId,
                  authToken,
                  kind: acceptedKind,
                })
                .catch(() => null);
              if (bonusAck && bonusAck.bonusCreditsTransferred > 0) {
                totalCreditsCost += bonusAck.bonusCreditsTransferred;
                if (typeof bonusAck.requesterBalanceAfter === 'number') {
                  set({ credits: bonusAck.requesterBalanceAfter });
                }
              }
            }
          }
          break;
        }

        // Un piano di sola lettura non deve innescare cicli di riscrittura: le scritture sono già
        // state bloccate dalla guardia read-only, quindi ogni ulteriore tentativo è inutile.
        if (planReadOnly) {
          break;
        }

        // State-Signature Loop Detection (< 0.1ms):
        // ferma solo su (command, stderrSig) identico senza modifiche ai file oppure su ciclo A -> B -> A.
        const stateSnapshotMap = new Map<string, string>();
        for (const [p, orig] of originalContents.entries()) {
          stateSnapshotMap.set(p, orig.existed ? orig.content : '');
        }
        for (const [p, pend] of Object.entries(get().agentPendingChanges)) {
          stateSnapshotMap.set(
            p,
            pend.action === 'delete' ? '__DELETED__' : pend.proposedContent
          );
        }
        for (const tf of targetFiles) {
          if (typeof tf.currentContent === 'string') {
            stateSnapshotMap.set(tf.path, tf.currentContent);
          }
        }
        for (const [p, cont] of previousAttemptFileContents.entries()) {
          if (get().agentPendingChanges[p]?.action !== 'delete') {
            stateSnapshotMap.set(p, cont);
          }
        }

        const loopOutcome = loopDetector.recordAndCheck({
          fileStateEntries: Array.from(stateSnapshotMap.entries()),
          executedCommands: attemptCommands,
          fallbackError: previousError || '',
          attemptChangedContent,
        });
        if (loopOutcome.loopDetected) {
          loopHaltedReason = loopOutcome.message;
          recordDebugLog({
            level: 'warn',
            source: 'Agent Execution',
            message: `State-Signature Loop Detection triggered on attempt ${attempt + 1} (${loopOutcome.reason})`,
            details: `${loopOutcome.fileTreeHash} | ${loopOutcome.commandErrorSig}`,
          });
          set((state) => ({
            agentMessages: [
              ...state.agentMessages,
              {
                id: `agent-loop-stop-${Date.now()}`,
                role: 'system',
                content:
                  language === 'en'
                    ? `🛑 Loop detected and stopped (${loopOutcome.reason}): ${loopOutcome.message}`
                    : `🛑 Loop rilevato e arrestato (${loopOutcome.reason}): ${loopOutcome.message}`,
                timestamp: Date.now(),
              },
            ],
          }));
          break;
        }
      }

      // Deep Loop transazionale: gira solo se esplicitamente attivo o su modelli non-compatti (>=14B / Pro worker)
      // e applica rollback automatico verso lo stato pre-audit validato se qualsiasi patch fallisce o degrada la sintassi.
      const touchedAfterLoop = Object.keys(get().agentPendingChanges);
      const shouldRunRequirementAudit =
        !loopHaltedReason &&
        !lastCommandFailed &&
        !isPdfAssemblyTask &&
        touchedAfterLoop.length > 0 &&
        (deepLoopLevel !== 'off' || (touchedAfterLoop.length >= 2 && !isCompactModelForCascade));
      if (shouldRunRequirementAudit) {
        set({
          agentStreamingText: '',
          agentStatusText:
            language === 'en'
              ? 'Deep Loop quality audit...'
              : 'Verifica qualitativa Deep Loop...',
        });

        const auditFiles = targetFiles
          .filter(
            (tf) =>
              typeof tf.currentContent === 'string' &&
              get().agentPendingChanges[tf.path]?.action !== 'delete' &&
              !checkLockedTestWriteViolation(tf.path, lockedTestPaths)
          )
          .map((tf) => ({ path: tf.path, content: tf.currentContent as string }));

        if (auditFiles.length > 0) {
          const auditPrompt = buildAgentDeepReviewPrompt({
            userRequest: corePlanPrompt,
            writtenFiles: auditFiles,
            language,
            neutral: isTaskProfileEnabled(),
          });
          const adaptiveAuditCtx = Math.min(
            16384,
            Math.max(4096, Math.ceil((systemPrompt.length + auditPrompt.length) / 3 / 1024) * 1024 + 4096)
          );

          let rawAuditText = '';
          if (shouldUseP2PExec && nodeId && eligibleWorkers.length > 0) {
            try {
              const remoteAudit = await dispatchRemoteWithRetry({
                sessionId: `agent-audit-${Date.now()}`,
                requesterNodeId: nodeId,
                authToken,
                prompt: auditPrompt,
                model: selectedModel,
                language,
                systemOverride: systemPrompt,
                temperature: execSampling.category === 'book_document' ? 0.35 : 0.1,
                repeatPenalty: execSampling.repeatPenalty,
                repeatLastN: execSampling.repeatLastN,
                maxTokens: 6144,
                numCtx: adaptiveAuditCtx,
                phase: 'audit',
                hasAlternativeWorker: eligibleWorkers.length > 1,
                modelStrategy: 'best-fit',
                taskCategory: execSampling.category,
                executionMode: 'agentic',
                emitStream: true,
                onChunk: (token) => get().appendStreamToken(token),
              });
              rawAuditText = remoteAudit.fullResponse;
              totalCreditsCost += remoteAudit.settlement?.creditsTransferred || 0;
            } catch {
              if (ollamaStatus.running && models.length > 0 && routingMode === 'auto') {
                const auditModel = resolveLocalBestFitModel(
                  models,
                  get().hardwareSpecs,
                  selectedModel,
                  false,
                  execSampling.category,
                  'agentic'
                );
                rawAuditText = await generateCode({
                  prompt: auditPrompt,
                  model: auditModel,
                  ollamaUrl,
                  language,
                  systemOverride: systemPrompt,
                  temperature: execSampling.category === 'book_document' ? 0.35 : 0.1,
                  repeatPenalty: execSampling.repeatPenalty,
                  repeatLastN: execSampling.repeatLastN,
                  maxTokens: 6144,
                  numCtx: adaptiveAuditCtx,
                  emitStream: true,
                }).catch(() => '');
              }
            }
          } else if (ollamaStatus.running && models.length > 0) {
            const auditModel = resolveLocalBestFitModel(
              models,
              get().hardwareSpecs,
              selectedModel,
              false,
              execSampling.category,
              'agentic'
            );
            rawAuditText = await generateCode({
              prompt: auditPrompt,
              model: auditModel,
              ollamaUrl,
              language,
              systemOverride: systemPrompt,
              temperature: execSampling.category === 'book_document' ? 0.35 : 0.1,
              repeatPenalty: execSampling.repeatPenalty,
              repeatLastN: execSampling.repeatLastN,
              maxTokens: 6144,
              numCtx: adaptiveAuditCtx,
              emitStream: true,
            }).catch(() => '');
          }

          if (rawAuditText && !rawAuditText.includes('LGTM_VERIFIED')) {
            const { actions: auditActions, summaryText: auditSummary } =
              parseAgentToolActions(
                rawAuditText,
                plan.files.map((f) => f.path)
              );
            const writeOrEditAuditActions = auditActions.filter(
              (a): a is Extract<typeof a, { type: 'write_file' | 'edit_file' }> =>
                a.type === 'write_file' || a.type === 'edit_file'
            );
            if (writeOrEditAuditActions.length > 0) {
              const preAuditPending = { ...get().agentPendingChanges };
              const preAuditSummary = finalSummary;
              const preAuditTargetFiles = targetFiles.map((t) => ({ ...t }));
              const preAuditPrevAttempt = new Map(previousAttemptFileContents);
              const preAuditWritten = new Set(writtenFilesThisPlan);
              const preAuditDisk = new Map<string, { existed: boolean; content: string }>();

              const candidateAuditPaths = Array.from(
                new Set([
                  ...Object.keys(preAuditPending),
                  ...writeOrEditAuditActions.map((a) => a.path),
                ])
              );
              for (const ap of candidateAuditPaths) {
                const pendingEntry = preAuditPending[ap];
                if (pendingEntry) {
                  preAuditDisk.set(ap, {
                    existed: true,
                    content: pendingEntry.proposedContent,
                  });
                } else {
                  try {
                    const loaded = await readProjectFile(ap);
                    preAuditDisk.set(ap, { existed: true, content: loaded.content });
                  } catch {
                    preAuditDisk.set(ap, { existed: false, content: '' });
                  }
                }
              }

              const nextPendingMap: Record<string, AgentPendingChange> = {
                ...preAuditPending,
              };
              let auditWrote = false;
              const auditFailedPaths: Array<{ path: string; error: string }> = [];
              for (const act of writeOrEditAuditActions) {
                patchErrorThisPass = undefined;
                if (act.type === 'write_file') {
                  if (
                    await commitWriteToProject(act.path, act.content, nextPendingMap, undefined, {
                      unclosed: act.unclosed,
                    })
                  ) {
                    auditWrote = true;
                  } else if (patchErrorThisPass) {
                    auditFailedPaths.push({
                      path: act.path,
                      error: patchErrorThisPass,
                    });
                  }
                } else if (act.type === 'edit_file') {
                  const patchRes = await resolveSurgicalPatchContent(act.path, act.edits);
                  if (patchRes.ok) {
                    if (await commitWriteToProject(act.path, patchRes.nextContent, nextPendingMap)) {
                      auditWrote = true;
                    } else if (patchErrorThisPass) {
                      auditFailedPaths.push({
                        path: act.path,
                        error: patchErrorThisPass,
                      });
                    }
                  } else {
                    auditFailedPaths.push({
                      path: act.path,
                      error: patchRes.error || 'Surgical patch failed during Deep Loop audit.',
                    });
                  }
                }
              }
              patchErrorThisPass = undefined;

              if (auditWrote || auditFailedPaths.length > 0) {
                if (auditWrote) {
                  set({ agentPendingChanges: nextPendingMap });
                  if (auditSummary) {
                    finalSummary = auditSummary;
                  }
                }
                const validatePostAudit = async (pendingSnapshot: Record<string, AgentPendingChange>) => {
                  const updatedPaths = Object.keys(pendingSnapshot);
                  const cpu =
                    updatedPaths.length > 0
                      ? await runParallelCpuValidation(updatedPaths).catch((err) => {
                          recordDebugLog({
                            level: 'warn',
                            source: 'CpuValidation',
                            message: `Validazione post-audit fallita: ${err instanceof Error ? err.message : String(err)}`,
                          });
                          return null;
                        })
                      : null;
                  const webFiles = targetFiles
                    .filter(
                      (tf) =>
                        typeof tf.currentContent === 'string' &&
                        pendingSnapshot[tf.path]?.action !== 'delete'
                    )
                    .map((tf) => ({
                      path: tf.path,
                      content: tf.currentContent as string,
                    }));
                  const liveTreePaths = Array.from(
                    new Set([
                      ...allTreeFiles,
                      ...Object.entries(pendingSnapshot)
                        .filter(([, entry]) => entry.action !== 'delete')
                        .map(([p]) => p),
                    ])
                  );
                  const webIssues =
                    webFiles.length > 0
                      ? validateFrontendProjectIntegrity(webFiles, liveTreePaths, {
                          requireWebUi: WEB_UI_INTENT_RE.test(corePlanPrompt),
                        })
                      : [];
                  return { updatedPaths, cpu, webFiles, webIssues };
                };

                let postVal = await validatePostAudit(nextPendingMap);
                // `cpu === null` con file da validare = validazione NON eseguita (errore interno):
                // non è un esito verde, quindi va trattato come problema.
                const hasPostErr =
                  auditFailedPaths.length > 0 ||
                  (postVal.updatedPaths.length > 0 && postVal.cpu === null) ||
                  Boolean(postVal.cpu && !postVal.cpu.success) ||
                  postVal.webIssues.length > 0;

                if (hasPostErr) {
                  const errParts: string[] = [];
                  for (const af of auditFailedPaths) {
                    errParts.push(`[${af.path}] ${af.error}`);
                  }
                  if (postVal.cpu && !postVal.cpu.success) {
                    errParts.push(
                      postVal.cpu.issues
                        .map((iss) => `[${iss.tool}] ${iss.file}: ${iss.message}`)
                        .join('\n')
                    );
                  }
                  if (postVal.updatedPaths.length > 0 && postVal.cpu === null) {
                    errParts.push(
                      'La validazione post-audit non è stata eseguita (errore interno): impossibile confermare che il codice compili.'
                    );
                  }
                  if (postVal.webIssues.length > 0) {
                    errParts.push(postVal.webIssues.join('\n'));
                  }
                  const combinedAuditErr = errParts.join('\n');
                  const auditBrokenTargets = collectBrokenTargetsFromErrors(
                    combinedAuditErr,
                    Array.from(
                      new Set([
                        ...Object.keys(nextPendingMap),
                        ...auditFailedPaths.map((f) => f.path),
                      ])
                    )
                  );
                  for (const brokenMeta of auditBrokenTargets.slice(0, 4)) {
                    const brokenTarget = targetFiles.find((t) => t.path === brokenMeta.path);
                    const auditFixPrompt = buildAgentSingleFilePrompt({
                      userRequest: corePlanPrompt,
                      bookPdfAssembly: isPdfAssemblyTask,
                      neutral: isTaskProfileEnabled(),
                      planSummary: planSummaryText,
                      runtimesSummary,
                      filePath: brokenMeta.path,
                      fileAction: 'modify',
                      fileSummary: `Repair validation error introduced during Deep Loop audit`,
                      currentContent: brokenTarget?.currentContent,
                      relatedFiles: targetFiles,
                      externalContext: plan.externalContext,
                      previousError: combinedAuditErr,
                      forceFullWrite: false,
                      language,
                    });
                    const auditFixRaw = await runExecutionModel({
                      sessionTag: `audit-fix-${brokenMeta.path}`,
                      promptText: auditFixPrompt,
                      phase: 'refine',
                      numCtx: adaptiveAuditCtx,
                      emitStream: false,
                    }).catch(() => '');
                    if (auditFixRaw) {
                      const parsedFix = parseAgentToolActions(auditFixRaw, [brokenMeta.path]);
                      const fixAct = parsedFix.actions.find(
                        (a): a is Extract<typeof a, { type: 'write_file' | 'edit_file' }> =>
                          a.type === 'write_file' || a.type === 'edit_file'
                      );
                      if (fixAct?.type === 'write_file') {
                        await commitWriteToProject(fixAct.path, fixAct.content, nextPendingMap, undefined, {
                          unclosed: fixAct.unclosed,
                        });
                      } else if (fixAct?.type === 'edit_file') {
                        const patchRes = await resolveSurgicalPatchContent(fixAct.path, fixAct.edits);
                        if (patchRes.ok) {
                          await commitWriteToProject(fixAct.path, patchRes.nextContent, nextPendingMap);
                        }
                      }
                    }
                  }
                  set({ agentPendingChanges: nextPendingMap });
                  postVal = await validatePostAudit(nextPendingMap);
                }

                const stillBrokenAfterAuditFix =
                  (postVal.updatedPaths.length > 0 && postVal.cpu === null) ||
                  Boolean(postVal.cpu && !postVal.cpu.success) ||
                  postVal.webIssues.length > 0 ||
                  (!auditWrote && auditFailedPaths.length > 0);

                if (stillBrokenAfterAuditFix) {
                  for (const [ap, snap] of preAuditDisk.entries()) {
                    if (snap.existed) {
                      await writeProjectFile(ap, snap.content).catch(() => {});
                    } else {
                      await deleteProjectFile(ap).catch(() => {});
                    }
                  }
                  targetFiles.length = 0;
                  targetFiles.push(...preAuditTargetFiles);
                  previousAttemptFileContents.clear();
                  for (const [k, v] of preAuditPrevAttempt.entries()) {
                    previousAttemptFileContents.set(k, v);
                  }
                  writtenFilesThisPlan.clear();
                  for (const w of preAuditWritten) {
                    writtenFilesThisPlan.add(w);
                  }
                  finalSummary = preAuditSummary;
                  set({ agentPendingChanges: preAuditPending });
                  recordDebugLog({
                    level: 'warn',
                    source: 'DeepLoop',
                    message: 'Rolled back invalid Deep Loop audit edits to preserve validated files.',
                    details: postVal.webIssues.join(' | ') || postVal.cpu?.summary,
                  });
                } else {
                  for (const tp of postVal.updatedPaths.slice(0, 6)) {
                    await get().selectAgentFile(tp);
                  }
                }
              }
            }
          }
        }
      }

      if (
        !loopHaltedReason &&
        !lastCommandFailed &&
        !pendingVerificationError &&
        preVerifiedRedTestPath
      ) {
        const verifiedPath = preVerifiedRedTestPath;
        set((state) => ({
          agentMessages: [
            ...state.agentMessages,
            buildTddMilestoneMessage({
              stage: 'green_verified',
              testFilePath: verifiedPath,
              language,
            }),
          ],
        }));
      }

      await get().refreshAgentProjectTree();
      const writtenList = Array.from(writtenFilesThisPlan);
      if (writtenList.length > 0) {
        finalSummary = finalSummary
          .replace(/^(?:✅\s*`write_file|✂️\s*`edit_file)\(([^)]+)\)`\s*$/gm, (line, p) =>
            writtenFilesThisPlan.has(String(p).trim()) ? line : ''
          )
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        void get().reindexProjectRag(false);
      }
      const zeroEffectFailure =
        writtenList.length === 0 &&
        executedCommands.length === 0 &&
        plan.files.length > 0;
      const pdfOutputFailure = isPdfAssemblyTask && !pdfOutputVerified;
      if (pdfOutputFailure) {
        lastCommandFailed = true;
        previousError =
          previousError ||
          'The PDF assembly task ended without verifying a non-empty book.pdf at the project root.';
        finalSummary =
          language === 'en'
            ? 'The PDF was not generated or verified; the task is incomplete.'
            : 'Il PDF non è stato generato o verificato: il task è incompleto.';
      } else if (zeroEffectFailure) {
        finalSummary =
          language === 'en'
            ? 'No project changes were made because the model produced no valid file or command actions.'
            : 'Nessuna modifica al progetto: il modello non ha prodotto blocchi di scrittura o comandi validi.';
      }

      // Coerenza piano↔azione: il piano è di sola lettura (0 file). Se il modello ha *comunque*
      // tentato di scrivere, le azioni sono state bloccate dalla guardia read-only: il contratto è
      // rispettato (0 file modificati), quindi l'esito è "completed" con una nota esplicita sul
      // tentativo bloccato — NON un errore, perché nessun dato è stato alterato.
      if (planReadOnly && !pdfOutputFailure && !zeroEffectFailure) {
        // Il risultato è il REPORT dei comandi (es. `cargo test`), non un build verde. L'uscita
        // non-zero di un comando diagnostico è un finding, non un fallimento del piano.
        const cmdNote =
          executedCommands.length > 0
            ? language === 'en'
              ? ` ${executedCommands.length} read-only command(s) executed.`
              : ` Eseguiti ${executedCommands.length} comandi di sola lettura.`
            : '';
        const warnNote =
          lastCommandFailed
            ? language === 'en'
              ? ' Note: some commands exited non-zero — see the output above; no files were modified.'
              : ' Nota: alcuni comandi sono terminati con codice non-zero — vedi output sopra; nessun file è stato modificato.'
            : '';
        const blockedNote =
          readOnlyWritesBlocked
            ? language === 'en'
              ? ` ${readOnlyBlockedCount} model write attempt(s) were blocked — no files were modified.`
              : ` ${readOnlyBlockedCount} tentativo/i di scrittura del modello bloccato/i — nessun file modificato.`
            : '';
        finalSummary =
          (language === 'en'
            ? 'Read-only plan completed: no files were modified on disk.'
            : 'Piano di sola lettura completato: nessun file è stato modificato su disco.') +
          cmdNote +
          warnNote +
          blockedNote;
      }

      // Per un piano di sola lettura l'esito non deve dipendere né dal codice d'uscita dei comandi
      // diagnostici né da un tentativo di scrittura bloccato: è "error" solo per difetti reali
      // (effetto nullo / PDF mancante) o per un piano NON read-only i cui comandi sono falliti.
      const planErrored =
        zeroEffectFailure || pdfOutputFailure || (lastCommandFailed && !planReadOnly);

      updatePlanState({
        status: planErrored ? 'error' : 'completed',
        creditsCost: totalCreditsCost > 0 ? Number(totalCreditsCost.toFixed(6)) : undefined,
      });

      const pkgTarget = targetFiles.find(
        (f) => f.path.trim().toLowerCase() === 'package.json' && typeof f.currentContent === 'string'
      );
      const finalProjectRoot = get().agentProjectOverview?.projectRoot || '';
      const { redactions: pageRedactions } = finalProjectRoot
        ? updatePagesFromSession(finalProjectRoot, {
            editedPaths: writtenList,
            treeText: context.treeText,
            packageJsonContent: pkgTarget?.currentContent,
            commandOutputs: executedCommands.map((c) => ({
              command: c.command,
              success: c.exitCode === 0,
            })),
          })
        : { redactions: [] };
      if (pageRedactions.length > 0) {
        recordDebugLog({
          level: 'warn',
          source: 'MemoryDefense',
          message: `Redacted ${pageRedactions.reduce((acc, r) => acc + r.count, 0)} secret(s) before persisting project pages.`,
        });
      }

      // Fix 3.48 (classe 5) — "B da nota a gate": per un bug-fix su un repo ESISTENTE, il green gate
      // (3.40) esegue solo i test PRE-ESISTENTI. Un fix che modifica un modulo sorgente esistente
      // senza aggiungere/aggiornare alcun test che riproduca il difetto segnalato NON è verificabile:
      // un "fix" che maschera il sintomo (throw) o che è no-op/dead-code passa comunque, perché il
      // difetto non è coperto (è il caso `splitEvenly(-100,3)` → somma −99). In quel caso il piano NON
      // può chiudersi "completato": il gate nel ciclo ri-prompta (vedi sopra) e, se il test resta
      // assente, l'esito finale è un errore con questa nota.
      const bugFixTestMissing =
        isBugFixRequest(corePlanPrompt) &&
        writtenList.some((p) => {
          const norm = p.replace(/\\/g, '/');
          if (isTestFilePath(norm)) return false;
          if (!/\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|rs|py|go)$/i.test(norm)) return false;
          return originalContents.get(p)?.existed === true;
        }) &&
        !writtenList.some((p) => isTestFilePath(p));
      const bugFixTestMissingNote = bugFixTestMissing
        ? language === 'en'
          ? '\n\n⚠️ **Not verified:** this bug fix touched an existing source module but added/updated no test that reproduces the reported bug. A regression test that exercises the fixed function (using the reported input) is required so the fix is checked, not just compiled.'
          : "\n\n⚠️ **Non verificato:** questo bug-fix ha toccato un modulo sorgente esistente ma non ha aggiunto/aggiornato alcun test che riproduca il bug segnalato. È richiesto un test di regressione che eserciti la funzione corretta (con l'input segnalato), così il fix viene verificato e non solo compilato."
        : '';
      if (bugFixTestMissing) {
        recordDebugLog({
          level: 'warn',
          source: 'Regression Test Guard',
          message: `Bug fix on an existing module without a regression test (${writtenList.join(
            ', '
          )}); the plan is not verified.`,
        });
      }
      // Se il test di regressione è stato aggiunto (obbligo del gate soddisfatto) E quel test è
      // significativo (`!regressionTestRedCheckFailed`, Fix 3.49), l'eventuale `previousError` della
      // richiesta non è più un residuo: va azzerato per non produrre un falso avviso nel messaggio
      // finale. Se invece il test c'è ma non è significativo, l'errore va conservato.
      if (regressionTestRequirementFired && !bugFixTestMissing && !regressionTestRedCheckFailed) {
        previousError = undefined;
        pendingVerificationError = undefined;
      }

      // L'etichetta distingue un vero errore di patch/sintassi (da riparare) da un comando
      // diagnostico terminato con codice non-zero (es. `cargo test` con test rossi attesi): nel
      // secondo caso non è un errore di sintassi e non va presentato come tale. Quando l'unico
      // residuo è il test di regressione mancante, la nota dedicata (`bugFixTestMissingNote`) lo
      // descrive: non duplichiamo qui il messaggio.
      const validationErrorNote =
        !zeroEffectFailure && previousError && !bugFixTestMissing
          ? previousErrorFromPatchFailure
            ? language === 'en'
              ? `\n\n⚠️ **Verification / syntax error remaining:**\n\`\`\`text\n${previousError.slice(0, 1200)}\n\`\`\``
              : `\n\n⚠️ **Errore di verifica / sintassi residuo:**\n\`\`\`text\n${previousError.slice(0, 1200)}\n\`\`\``
            : language === 'en'
              ? `\n\nℹ️ **Command exited non-zero:**\n\`\`\`text\n${previousError.slice(0, 1200)}\n\`\`\``
              : `\n\nℹ️ **Comando terminato con codice non-zero:**\n\`\`\`text\n${previousError.slice(0, 1200)}\n\`\`\``
          : '';

      const diskSummaryLine =
        writtenList.length > 0
          ? language === 'en'
            ? `\n\n📝 Files written to disk: ${writtenList.map((p) => `\`${p}\``).join(', ')}`
            : `\n\n📝 File scritti su disco: ${writtenList.map((p) => `\`${p}\``).join(', ')}`
          : zeroEffectFailure
            ? language === 'en'
              ? '\n\n❌ No files were modified on disk: the model failed to produce valid file write blocks (check `Cmd+Shift+D` logs or switch to a 7B+ coding model / Network worker).'
              : '\n\n❌ Nessun file modificato su disco: il modello non ha prodotto blocchi di scrittura validi (controlla `Cmd+Shift+D` o seleziona un modello coding 7B+ / Rete).'
            : '';

      setExecStepStatus(
        'execute',
        zeroEffectFailure ? 'failed' : 'done',
        `${writtenList.length} file`
      );
      setExecStepStatus(
        'verify',
        zeroEffectFailure || pdfOutputFailure || (lastCommandFailed && !planReadOnly)
          ? 'failed'
          : 'done',
        lastCommandFailed
          ? planReadOnly
            ? language === 'en'
              ? 'Command non-zero'
              : 'Comando non-zero'
            : language === 'en'
              ? 'Remaining errors'
              : 'Errori residui'
          : 'OK'
      );

      set((state) => ({
        agentIsBusy: false,
        agentStreamingText: '',
        agentStatusText: null,
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-done-${Date.now()}`,
            role: 'assistant',
            model: selectedModel,
            content: `${finalSummary}${diskSummaryLine}${validationErrorNote}${bugFixTestMissingNote}\n\n🔖 Git Checkpoint: \`${checkpoint.commitSha.slice(0, 7)}\`${
              totalCreditsCost > 0 ? ` • -${totalCreditsCost.toFixed(4)} SYND` : ''
            }`,
            commandResult: executedCommands[executedCommands.length - 1],
            contextIndexInfo: latestContextIndexBadge,
            timestamp: Date.now(),
            isError: planErrored,
          },
        ],
      }));
    } catch (err) {
      updatePlanState({ status: 'error' });
      setExecStepStatus('verify', 'failed');
      set((state) => ({
        agentIsBusy: false,
        agentStreamingText: '',
        agentStatusText: null,
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-err-${Date.now()}`,
            role: 'assistant',
            content: extractErrorMessage(err, 'Errore durante esecuzione Agent Mode.'),
            timestamp: Date.now(),
            isError: true,
          },
        ],
      }));
    } finally {
      planRagContextCache.delete(planId);
    }
  },

  cancelAgentPlan: (planId: string) => {
    planRagContextCache.delete(planId);
    const trackedChoice = planRouteChoiceCache.get(planId);
    if (trackedChoice) {
      recordPreRouteCalibration(trackedChoice, false);
      planRouteChoiceCache.delete(planId);
    }
    set((state) => ({
      agentMessages: state.agentMessages.map((m) =>
        m.plan?.id === planId ? { ...m, plan: { ...m.plan!, status: 'cancelled' } } : m
      ),
    }));
  },

  acceptAgentFileChange: async (path: string, editedContent?: string) => {
    const change = get().agentPendingChanges[path];
    if (!change) return;

    const finalContent = editedContent ?? change.proposedContent;
    if (change.action !== 'delete' && editedContent !== undefined) {
      await writeProjectFile(path, finalContent);
    }

    set((state) => ({
      agentPendingChanges: {
        ...state.agentPendingChanges,
        [path]: {
          ...change,
          proposedContent: finalContent,
          status: 'accepted',
        },
      },
    }));
    await get().refreshAgentProjectTree();
    if (get().agentSelectedFilePath === path) {
      await get().selectAgentFile(path);
    }
  },

  rejectAgentFileChange: async (path: string) => {
    const change = get().agentPendingChanges[path];
    if (!change) return;

    if (change.action === 'create') {
      await deleteProjectFile(path).catch(() => {});
      get().closeAgentTab(path);
    } else {
      await writeProjectFile(path, change.originalContent);
    }

    set((state) => {
      const next = { ...state.agentPendingChanges };
      delete next[path];
      return { agentPendingChanges: next };
    });
    await get().refreshAgentProjectTree();
    if (get().agentSelectedFilePath === path && change.action !== 'create') {
      await get().selectAgentFile(path);
    }
  },

  acceptAllAgentChanges: async (commitMessage?: string) => {
    if (get().agentIsBusy) return null;
    const lang = get().language;
    set({
      agentIsBusy: true,
      agentStatusText:
        lang === 'en'
          ? 'Accepting & committing changes to Git...'
          : 'Applicazione e commit delle modifiche in corso...',
    });

    try {
      const preAcceptChanges = Object.values(get().agentPendingChanges).filter(
        (c) => !c.path.startsWith('.syndai/') && c.proposedContent.trim().length > 0
      );
      const lastUserPrompt = [...get().agentMessages]
        .reverse()
        .find((m) => m.role === 'user')
        ?.content?.trim();

      const lastPlanMsg = [...get().agentMessages].reverse().find((m) => m.plan?.commitMessage);
      const resolvedMsg = commitMessage?.trim() || lastPlanMsg?.plan?.commitMessage || undefined;
      const result = await acceptGitChanges(resolvedMsg);
      set((state) => ({
        agentPendingChanges: {},
        agentDiffs: [],
        agentProjectOverview: state.agentProjectOverview
          ? {
              ...state.agentProjectOverview,
              isGitRepo: true,
              checkpointSha: result.commitSha,
            }
          : null,
        agentIsBusy: false,
        agentStatusText: null,
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-commit-${Date.now()}`,
            role: 'system',
            content:
              result.committedFiles > 0
                ? lang === 'en'
                  ? `✅ Accepted & committed **${result.committedFiles}** file(s) (\`${result.commitSha.slice(0, 7)}\`): _${result.message}_`
                  : `✅ Modifiche accettate e committate su **${result.committedFiles}** file (\`${result.commitSha.slice(0, 7)}\`): _${result.message}_`
                : lang === 'en'
                  ? `✅ All changes marked accepted (working tree clean at \`${result.commitSha.slice(0, 7)}\`).`
                  : `✅ Tutte le modifiche accettate (working tree pulito su \`${result.commitSha.slice(0, 7)}\`).`,
            timestamp: Date.now(),
          },
        ],
      }));

      await get().refreshAgentProjectTree();

      if (
        get().autoCollectTrainingDataset &&
        preAcceptChanges.length > 0 &&
        lastUserPrompt &&
        isTauriRuntime()
      ) {
        const joinedOutput = preAcceptChanges
          .map((c) => `FILE ${c.path}\n${c.proposedContent}`)
          .join('\n\n')
          .slice(0, 16000);
        if (joinedOutput.trim()) {
          appendDatasetExamples([
            {
              instruction: lastUserPrompt.slice(0, 4000),
              input: preAcceptChanges.map((c) => c.path).join(', '),
              output: joinedOutput,
              source: 'agent-verified',
            },
          ])
            .then((stats) => set({ datasetStats: stats }))
            .catch(() => {});
        }
      }

      return result;
    } catch (err) {
      set((state) => ({
        agentIsBusy: false,
        agentStatusText: null,
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-commit-err-${Date.now()}`,
            role: 'assistant',
            content: extractErrorMessage(err, 'Errore durante commit.'),
            timestamp: Date.now(),
            isError: true,
          },
        ],
      }));
      return null;
    }
  },

  rollbackAgentCheckpoint: async () => {
    const lang = get().language;
    try {
      const sha = await rollbackToCheckpoint();
      const selected = get().agentSelectedFilePath;
      set((state) => ({
        agentPendingChanges: {},
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-undo-${Date.now()}`,
            role: 'system',
            content:
              lang === 'en'
                ? `↩️ Rolled back project to checkpoint \`${sha.slice(0, 7)}\`.`
                : `↩️ Progetto ripristinato al checkpoint \`${sha.slice(0, 7)}\`.`,
            timestamp: Date.now(),
          },
        ],
      }));

      await get().refreshAgentProjectTree();
      if (selected) {
        await get().selectAgentFile(selected);
      }
    } catch (err) {
      set((state) => ({
        agentMessages: [
          ...state.agentMessages,
          {
            id: `agent-undo-err-${Date.now()}`,
            role: 'assistant',
            content: extractErrorMessage(err, 'Impossibile ripristinare il checkpoint.'),
            timestamp: Date.now(),
            isError: true,
          },
        ],
      }));
    }
  },

  runInlineCodeEdit: async ({
    filePath,
    fullContent,
    selectedText,
    startLine,
    endLine,
    instruction,
    languageName,
  }) => {
    const {
      selectedModel,
      ollamaUrl,
      ollamaStatus,
      models,
      language,
      routingMode,
      nodeId,
      authToken,
      hardwareSpecs,
      leaderboard,
    } = get();

    const lines = fullContent.split('\n');
    const isSelectionMode = Boolean(selectedText.trim()) && lines.length > 0;
    const safeStart = isSelectionMode ? Math.max(1, Math.min(startLine, lines.length)) : 1;
    const safeEnd = isSelectionMode
      ? Math.max(safeStart, Math.min(endLine, lines.length))
      : lines.length;

    const targetCode = isSelectionMode
      ? lines.slice(safeStart - 1, safeEnd).join('\n')
      : fullContent;
    const beforeContext = isSelectionMode
      ? lines.slice(Math.max(0, safeStart - 16), safeStart - 1).join('\n')
      : '';
    const afterContext = isSelectionMode
      ? lines.slice(safeEnd, Math.min(lines.length, safeEnd + 16)).join('\n')
      : '';

    const systemOverride =
      'You are a surgical inline code editor. Output ONLY the exact replacement code inside ONE fenced markdown block (```lang ... ```). No prose, no explanations, no line numbers.';

    const promptParts = [
      `FILE: ${filePath || 'scratchpad'} (${languageName})`,
      isSelectionMode
        ? `TARGET LINES ${safeStart}-${safeEnd} TO REPLACE:`
        : 'FULL FILE TO UPDATE:',
      ...(beforeContext ? [`--- CONTEXT BEFORE ---\n${beforeContext}`] : []),
      `\`\`\`${languageName}\n${targetCode}\n\`\`\``,
      ...(afterContext ? [`--- CONTEXT AFTER ---\n${afterContext}`] : []),
      `INSTRUCTION: ${instruction.trim()}`,
      isSelectionMode
        ? 'Return ONLY the replacement snippet for the TARGET LINES block.'
        : 'Return ONLY the complete updated file content inside one code block.',
    ];
    const inlinePrompt = promptParts.join('\n\n');
    const adaptiveCtx = Math.min(
      8192,
      Math.max(2048, Math.ceil(inlinePrompt.length / 3 / 1024) * 1024 + 1024)
    );

    const localAvailable =
      ollamaStatus.running && hasLocalModelInstalled(models, selectedModel);
    const shouldUseRemote =
      (routingMode === 'network' || routingMode === 'swarm' || (routingMode === 'auto' && !localAvailable)) &&
      Boolean(nodeId);

    let rawOutput = '';
    if (shouldUseRemote && nodeId) {
      const readyWorkers = leaderboard.filter(
        (w) =>
          w.nodeId !== nodeId &&
          w.isOnline &&
          w.isSharing &&
          w.workerReady &&
          (w.models || []).length > 0
      );
      if (readyWorkers.length > 0) {
        const res = await dispatchRemoteWithRetry({
          sessionId: `inline-edit-${Date.now()}`,
          requesterNodeId: nodeId,
          authToken,
          prompt: inlinePrompt,
          model: selectedModel,
          language,
          systemOverride,
          temperature: 0.15,
          maxTokens: 2048,
          numCtx: adaptiveCtx,
          phase: 'refine',
          hasAlternativeWorker: readyWorkers.length > 1,
          modelStrategy: 'best-fit',
          emitStream: false,
        });
        rawOutput = res.fullResponse;
      }
    }

    if (!rawOutput) {
      if (!ollamaStatus.running) {
        throw new Error(
          language === 'en'
            ? 'Ollama is offline and no remote worker is available for Cmd+K.'
            : 'Ollama non attivo e nessun nodo remoto disponibile per Cmd+K.'
        );
      }
      const targetModel = resolveLocalBestFitModel(models, hardwareSpecs, selectedModel);
      rawOutput = await generateCode({
        prompt: inlinePrompt,
        model: targetModel,
        ollamaUrl,
        language,
        systemOverride,
        temperature: 0.15,
        maxTokens: 2048,
        numCtx: adaptiveCtx,
        emitStream: false,
      });
    }

    const blocks = extractCodeBlocks(rawOutput, 'inline');
    let replacement =
      blocks.length > 0
        ? blocks[0].code
        : rawOutput
            .replace(/^```[a-zA-Z0-9_+-]*\r?\n?/, '')
            .replace(/\r?\n?```$/, '')
            .trimEnd();

    if (!replacement.trim()) {
      throw new Error(
        language === 'en'
          ? 'The model returned an empty inline edit.'
          : 'Il modello ha restituito una modifica vuota.'
      );
    }

    if (!isSelectionMode) {
      return replacement;
    }

    const updatedLines = [
      ...lines.slice(0, safeStart - 1),
      ...replacement.split('\n'),
      ...lines.slice(safeEnd),
    ];
    return updatedLines.join('\n');
  },

  stageAgentInlineChange: async ({ filePath, originalBaseline, nextContent, summary }) => {
    const existingPending = get().agentPendingChanges[filePath];
    const baseline = existingPending ? existingPending.originalContent : originalBaseline;

    await createGitCheckpoint().catch(() => null);
    const writeRes = await writeProjectFile(filePath, nextContent);
    set((state) => ({
      agentOpenedFiles: {
        ...state.agentOpenedFiles,
        [writeRes.relativePath]: {
          path: writeRes.relativePath,
          relativePath: writeRes.relativePath,
          content: nextContent,
          sizeBytes: writeRes.bytesWritten,
          lineCount: nextContent.split('\n').length,
        },
      },
      agentPendingChanges: {
        ...state.agentPendingChanges,
        [writeRes.relativePath]: {
          path: writeRes.relativePath,
          action: 'modify',
          status: 'pending',
          originalContent: baseline,
          proposedContent: nextContent,
          summary,
        },
      },
    }));
  },

  clearAgentChat: () => {
    const root = get().agentProjectOverview?.projectRoot;
    if (root) {
      clearProjectChatHistory(root);
    }
    set({ agentMessages: [], agentTaskSteps: [] });
  },

  setAllowRemoteTraining: (enabled: boolean) => {
    writeStorage(STORAGE_KEYS.allowRemoteTraining, enabled ? 'true' : 'false');
    set({ allowRemoteTraining: enabled });
  },

  setAutoCollectTrainingDataset: (enabled: boolean) => {
    writeStorage(STORAGE_KEYS.autoCollectTrainingDataset, enabled ? 'true' : 'false');
    set({ autoCollectTrainingDataset: enabled });
  },

  refreshTrainerEnvironment: async () => {
    set({ isCheckingTrainerEnv: true });
    try {
      const env = await checkTrainerEnvironment();
      set({ trainerEnv: env, isCheckingTrainerEnv: false });
    } catch {
      set({ isCheckingTrainerEnv: false });
    }
  },

  setupTrainerDependencies: async () => {
    set({
      isInstallingTrainer: true,
      trainingError: null,
      trainingLogs: [],
    });
    const unlisten = await subscribeTrainerEvents({
      onLog: (ev) => {
        if (ev.message) {
          set((s) => ({
            trainingLogs: [...s.trainingLogs.slice(-80), ev.message!],
          }));
        }
      },
    });
    try {
      const env = await installTrainerDependencies();
      set({ trainerEnv: env, isInstallingTrainer: false });
    } catch (err) {
      set({
        isInstallingTrainer: false,
        trainingError: extractErrorMessage(err, 'Setup PyTorch/LoRA fallito.'),
      });
    } finally {
      unlisten();
    }
  },

  refreshTrainingDatasetStats: async () => {
    try {
      const stats = await getProjectDatasetStats();
      set({ datasetStats: stats });
    } catch {
      // No open project yet
    }
  },

  importTrainingDatasetJsonl: async (jsonl: string) => {
    const parsed: DatasetExampleInput[] = [];
    for (const rawLine of jsonl.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      try {
        const obj = JSON.parse(line) as DatasetExampleInput;
        parsed.push(obj);
      } catch {
        // Ignore invalid JSON lines
      }
    }
    if (parsed.length === 0) {
      throw new Error('Nessun esempio JSONL valido trovato nel file selezionato.');
    }
    const stats = await appendDatasetExamples(parsed);
    set({ datasetStats: stats });
  },

  refreshSavedAdapters: async () => {
    try {
      const adapters = await listSavedAdapters();
      set({ savedAdapters: adapters });
    } catch {
      // Ignore outside Tauri
    }
  },

  startLoraTraining: async ({
    target,
    baseModelHf,
    ollamaModelName,
    method,
    epochs,
    loraRank,
    learningRate,
    maxSeqLen,
    hfToken,
  }) => {
    if (get().isTrainingLora) return;
    const jobId = `train-${Date.now()}`;
    const requestId = `req-train-${Date.now()}`;

    set({
      isTrainingLora: true,
      activeTrainingJobId: target === 'local' ? jobId : null,
      activeTrainingRequestId: target === 'remote' ? requestId : null,
      trainingError: null,
      trainingLogs: [],
      trainingProgress: {
        jobId,
        phase: target === 'remote' ? 'routing_gpu' : 'starting',
        epoch: 0,
        totalEpochs: epochs,
        step: 0,
        totalSteps: 1,
      },
    });

    const unlisten = await subscribeTrainerEvents({
      onProgress: (ev) => {
        if (ev.jobId && ev.jobId !== jobId) return;
        set({ trainingProgress: ev });
      },
      onLog: (ev) => {
        if (ev.jobId && ev.jobId !== jobId) return;
        if (ev.message) {
          set((s) => ({
            trainingLogs: [...s.trainingLogs.slice(-80), ev.message!],
          }));
        }
      },
    });

    try {
      if (target === 'local') {
        const res = await runLocalLoraTraining({
          jobId,
          baseModelHf,
          ollamaModelName,
          method,
          epochs,
          loraRank,
          learningRate,
          maxSeqLen,
          hfToken,
          allowAnyModel: true,
        });
        set((s) => ({
          trainingProgress: {
            jobId,
            phase: 'completed',
            epoch: epochs,
            totalEpochs: epochs,
            step: 1,
            totalSteps: 1,
            loss: res.finalLoss ?? undefined,
          },
          trainingLogs: [
            ...s.trainingLogs.slice(-80),
            res.ollamaModel
              ? `✅ Modello Ollama pronto: ${res.ollamaModel}`
              : `✅ Adattatore LoRA salvato in ${res.adapterDir}`,
          ],
        }));
        await get().refreshSavedAdapters();
        await get().refreshOllama();
      } else {
        const { nodeId, authToken } = get();
        if (!nodeId) {
          throw new Error('Nodo SYND non registrato per training distribuito P2P.');
        }
        const datasetJsonl = await exportProjectDataset();
        const remoteRes = await syndNetworkClient.dispatchRemoteTraining({
          requestId,
          requesterNodeId: nodeId,
          authToken,
          baseModelHf,
          method,
          epochs,
          loraRank,
          learningRate,
          maxSeqLen,
          datasetJsonl,
          hfToken,
          onAssigned: (info) => {
            set((s) => ({
              activeTrainingJobId: info.jobId,
              trainingLogs: [
                ...s.trainingLogs.slice(-80),
                `🔐 Job E2E assegnato a ${info.workerName} (Tier ${info.workerTier}${info.trainingVramGb > 0 ? ` · ${info.trainingVramGb}GB VRAM` : ''})`,
              ],
            }));
          },
          onProgress: (ev) => {
            set({ trainingProgress: ev });
          },
        });

        const safeAdapterName =
          ollamaModelName.trim().replace(/[^a-zA-Z0-9._-]/g, '-') || `remote-${Date.now()}`;
        const saved = await saveRemoteLoraAdapter({
          adapterName: safeAdapterName,
          chunksB64: remoteRes.chunksB64,
          baseModelHf,
          method,
          expectedArchiveSha256: remoteRes.archiveSha256,
          datasetSha256: remoteRes.datasetSha256,
        });
        set((s) => ({
          trainingProgress: {
            jobId: remoteRes.jobId,
            phase: 'completed',
            epoch: epochs,
            totalEpochs: epochs,
            step: 1,
            totalSteps: 1,
            loss: remoteRes.finalLoss ?? undefined,
          },
          trainingLogs: [
            ...s.trainingLogs.slice(-80),
            `✅ Adattatore PEFT E2E ricevuto (${(remoteRes.archiveBytes / (1024 * 1024)).toFixed(2)} MB) e salvato in ${saved.adapterDir}`,
            remoteRes.settlement
              ? `⚡ Settlement: ${remoteRes.settlement.creditsTransferred.toFixed(4)} SYND`
              : '',
          ].filter(Boolean),
        }));
        await get().refreshSavedAdapters();
        await get().refreshLeaderboard();
      }
    } catch (err) {
      if (err instanceof TrainingCancelledError) {
        set((s) => ({
          trainingLogs: [...s.trainingLogs.slice(-80), '⚠️ Training LoRA remoto annullato.'],
        }));
      } else {
        set({
          trainingError: extractErrorMessage(err, 'Errore durante fine-tuning LoRA.'),
        });
      }
    } finally {
      unlisten();
      if (target === 'remote') {
        await get().refreshLeaderboard().catch(() => {});
      }
      const st = get();
      if (
        (target === 'local' && st.activeTrainingJobId === jobId) ||
        (target === 'remote' && st.activeTrainingRequestId === requestId)
      ) {
        set({
          isTrainingLora: false,
          activeTrainingJobId: null,
          activeTrainingRequestId: null,
        });
      }
    }
  },

  cancelActiveLoraTraining: async () => {
    const { activeTrainingJobId, activeTrainingRequestId, nodeId, authToken } = get();
    set((s) => ({
      trainingLogs: [...s.trainingLogs.slice(-80), '⏳ Annullamento training in corso...'],
    }));
    if (activeTrainingRequestId && nodeId) {
      syndNetworkClient.cancelRemoteTraining(activeTrainingRequestId, nodeId, authToken);
    }
    if (activeTrainingJobId) {
      await cancelTrainingJob(activeTrainingJobId).catch(() => {});
    }
    if (!activeTrainingRequestId) {
      set({
        isTrainingLora: false,
        activeTrainingJobId: null,
        activeTrainingRequestId: null,
      });
    }
  },

  mergeSavedAdapterToOllama: async ({ adapterName, baseModelHf, ollamaModelName, hfToken }) => {
    set({ isTrainingLora: true, trainingError: null });
    try {
      const created = await mergeLoraAdapterToOllama({
        adapterName,
        baseModelHf,
        ollamaModelName,
        hfToken,
      });
      set((s) => ({
        trainingLogs: [
          ...s.trainingLogs.slice(-80),
          `✅ Adattatore '${adapterName}' fuso e importato in Ollama come '${created}'`,
        ],
      }));
      await get().refreshSavedAdapters();
      await get().refreshOllama();
    } catch (err) {
      set({
        trainingError: extractErrorMessage(err, 'Merge e importazione Ollama falliti.'),
      });
    } finally {
      set({ isTrainingLora: false });
    }
  },
}));

// Persiste automaticamente lo storico dialog box per progetto ad ogni aggiornamento messaggi
useAppStore.subscribe((state, prevState) => {
  if (
    state.agentMessages !== prevState.agentMessages &&
    state.agentProjectOverview?.projectRoot
  ) {
    saveProjectChatHistory(
      state.agentProjectOverview.projectRoot,
      state.agentMessages
    );
  }
});

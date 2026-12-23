import type { AcceptedContributionKind } from '../utils/incentives';
import type { ExecutionLatencyMode } from '../utils/nodeCapability';
import type { TaskCategory } from '../utils/preRouter';
import {
  ActiveNetworkJob,
  Language,
  LeaderboardEntry,
  NetworkModelInfo,
  NetworkStats,
  NodeTier,
  TaskSettlement,
  TrainingMethod,
  TrainingProgressEvent,
} from '../types';
import {
  decryptJsonPayload,
  deriveJobAesKey,
  E2eKeyPair,
  EncryptedEnvelope,
  encryptJsonPayload,
  generateEphemeralE2eKeyPair,
  getOrCreateWorkerE2eKeyPair,
  isE2eCryptoAvailable,
} from '../utils/e2eCrypto';
import { formatRedactionNotice, Redaction, redactSensitive } from '../utils/memoryDefense';
import { recordDebugLog } from '../utils/debugLogger';
import { getWebSocketCtor } from '../utils/runtimeEnv';
import { DEFAULT_COORDINATOR_URL, normalizeCoordinatorUrls } from '../utils/structuredSchemas';
import {
  cancelTrainingJob,
  cancelWorkerJob,
  executeWorkerTask,
  sanitizeUtf16ForJson,
  executeWorkerTrainingJob,
  subscribeTrainerEvents,
  WorkerJobChunkPayload,
} from './tauriBridge';
import { hasUsableCodeOrText } from '../utils/codeExtractor';

function formatWorkerError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'string' && err.trim()) return err.trim();
  return fallback;
}

/**
 * `true` se il socket è aperto, senza riferirsi direttamente a `WebSocket`
 * globale (host-agnostico: `WebSocket` può essere assente in Node < 22).
 */
function isSocketOpen(ws: WebSocket | null | undefined): boolean {
  const Ctor = getWebSocketCtor();
  return Boolean(Ctor && ws && ws.readyState === Ctor.OPEN);
}

async function computeUtf8Sha256Hex(text: string): Promise<string | undefined> {
  try {
    if (!globalThis.crypto?.subtle?.digest) return undefined;
    const digest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(text)
    );
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

export class TrainingCancelledError extends Error {
  constructor(message = 'Training remoto annullato.') {
    super(message);
    this.name = 'TrainingCancelledError';
  }
}

export interface WorkerCapabilities {
  nodeId: string | null;
  authToken?: string | null;
  isSharing: boolean;
  ollamaRunning: boolean;
  ollamaUrl: string;
  engineApiKey?: string;
  workerBackend?: string;
  gpuCount?: number;
  maxConcurrentJobs?: number;
  trainingCapable?: boolean;
  trainingBackends?: string[];
  trainingVramGb?: number;
  allowRemoteTraining?: boolean;
  localTrainingActive?: boolean;
  models: string[];
  offloadModels?: string[];
  maxParamsFast?: number;
  maxParamsUsable?: number;
}

export interface NetworkSnapshotHandlers {
  onNetworkUpdate: (payload: {
    stats: NetworkStats;
    leaderboard: LeaderboardEntry[];
    networkModels: NetworkModelInfo[];
    recentSettlements: TaskSettlement[];
    activeJobs?: ActiveNetworkJob[];
  }) => void;
  onActiveJobsUpdate?: (payload: {
    activeRemoteJobs: number;
    activeJobs: ActiveNetworkJob[];
  }) => void;
  onRequesterJobStarted?: (job: ActiveNetworkJob) => void;
  onRequesterJobChunk?: (jobId: string, chunkChars: number) => void;
  onRequesterJobEnded?: (jobId: string) => void;
  onWorkerJobsCountChange?: (activeCount: number) => void;
  onWorkerJobSettled?: (settlement?: { creditsEarned?: number }) => void;
}

export interface ReportAcceptedContributionOptions {
  jobId: string;
  requesterNodeId: string;
  authToken?: string | null;
  kind: AcceptedContributionKind;
}

export interface AcceptedContributionAck {
  accepted: boolean;
  alreadyAccepted: boolean;
  jobId: string;
  requesterNodeId: string;
  workerNodeId: string;
  contributionKind: AcceptedContributionKind | string;
  bonusCreditsTransferred: number;
  requesterBalanceAfter?: number;
  workerBalanceAfter?: number;
  settlement?: TaskSettlement;
}

export interface RemoteTaskAssignedInfo {
  jobId: string;
  workerNodeId: string;
  workerName: string;
  workerTier: NodeTier;
  workerTflops: number;
  model: string;
  e2eEncrypted: boolean;
}

export interface DispatchRemoteTrainingOptions {
  requestId?: string;
  requesterNodeId: string;
  authToken?: string | null;
  baseModelHf: string;
  method: TrainingMethod;
  epochs: number;
  loraRank: number;
  learningRate: number;
  maxSeqLen: number;
  datasetJsonl: string;
  hfToken?: string;
  maxDurationSec?: number;
  onAssigned?: (info: {
    jobId: string;
    workerName: string;
    workerTier: NodeTier;
    trainingVramGb: number;
  }) => void;
  onProgress?: (ev: TrainingProgressEvent) => void;
}

export interface RemoteTrainingResult {
  jobId: string;
  chunksB64: string[];
  archiveBytes: number;
  archiveSha256?: string;
  datasetSha256?: string;
  samplesCount: number;
  finalLoss?: number | null;
  settlement?: TaskSettlement | null;
}

interface PendingOutboundTraining {
  requestId: string;
  requesterNodeId: string;
  authToken?: string | null;
  e2eKeyPair: E2eKeyPair;
  aesKey?: CryptoKey;
  assignedJobId?: string;
  sealedPayload: {
    baseModelHf: string;
    method: TrainingMethod;
    epochs: number;
    loraRank: number;
    learningRate: number;
    maxSeqLen: number;
    datasetJsonl: string;
    datasetSha256?: string;
    hfToken?: string;
  };
  chunksB64: string[];
  expectedChunksTotal?: number;
  archiveSha256?: string;
  datasetSha256?: string;
  onAssigned?: DispatchRemoteTrainingOptions['onAssigned'];
  onProgress?: DispatchRemoteTrainingOptions['onProgress'];
  resolve: (result: RemoteTrainingResult) => void;
  reject: (err: Error) => void;
}

export interface DispatchRemoteTaskOptions {
  sessionId: string;
  requesterNodeId: string;
  authToken?: string | null;
  prompt: string;
  model: string;
  language: Language;
  systemOverride?: string;
  temperature?: number;
  maxTokens?: number;
  numCtx?: number;
  repeatPenalty?: number;
  repeatLastN?: number;
  jsonSchema?: Record<string, unknown>;
  phase: 'draft' | 'audit' | 'refine' | 'synthesize';
  excludeNodeIds?: string[];
  modelStrategy?: 'exact' | 'best-fit';
  taskCategory?: TaskCategory;
  executionMode?: ExecutionLatencyMode;
  emitStream: boolean;
  images?: string[];
  onAssigned?: (info: RemoteTaskAssignedInfo) => void;
  onChunk?: (token: string) => void;
}

export interface RemoteTaskResult {
  fullResponse: string;
  model: string;
  settlement: TaskSettlement;
  e2eEncrypted: boolean;
}

export interface SwarmSubtaskInput {
  subtaskId: string;
  microtaskHash?: string;
  label: string;
  prompt: string;
  systemOverride?: string;
  temperature?: number;
  maxTokens?: number;
  numCtx?: number;
  phase?: string;
  weight?: 'heavy' | 'medium' | 'light';
}

export interface SwarmAssignmentInfo {
  subtaskId: string;
  microtaskHash?: string;
  label: string;
  jobId: string;
  workerNodeId: string;
  workerName: string;
  workerTier: NodeTier;
  workerTflops: number;
  model: string;
  e2eEncrypted?: boolean;
}

export interface SwarmReassignmentInfo {
  subtaskId: string;
  microtaskHash?: string;
  label: string;
  oldJobId: string;
  jobId: string;
  workerNodeId: string;
  workerName: string;
  workerTier: NodeTier;
  workerTflops: number;
  model: string;
  retryCount: number;
  reasonCode: string;
  e2eEncrypted?: boolean;
}

export interface SwarmSubtaskResult {
  subtaskId: string;
  microtaskHash?: string;
  label: string;
  jobId: string;
  workerNodeId: string;
  workerName: string;
  workerTier: NodeTier;
  model: string;
  fullResponse: string;
  settlement: TaskSettlement;
}

export interface SwarmTaskResult {
  swarmId: string;
  taskHash?: string;
  results: SwarmSubtaskResult[];
  totalComputeUnits: number;
  totalCreditsTransferred: number;
  requesterBalanceAfter?: number;
  e2eEncrypted: boolean;
}

export interface DispatchSwarmTaskOptions {
  sessionId: string;
  taskHash?: string;
  requesterNodeId: string;
  authToken?: string | null;
  model: string;
  language: Language;
  autoTrimToWorkers?: boolean;
  allowReassign?: boolean;
  maxTflopsGap?: number;
  farmerSpeed?: number;
  modelStrategy?: 'exact' | 'best-fit';
  taskCategory?: TaskCategory;
  executionMode?: ExecutionLatencyMode;
  ensemble?: boolean;
  excludeNodeIds?: string[];
  dynamicQueue?: boolean;
  subtasks: SwarmSubtaskInput[];
  onAssigned?: (assignments: SwarmAssignmentInfo[]) => void;
  onSubtaskAssigned?: (assignment: SwarmAssignmentInfo) => void;
  onSubtaskReassigned?: (info: SwarmReassignmentInfo) => void;
  onSubtaskChunk?: (subtaskId: string, token: string) => void;
  onSubtaskComplete?: (result: SwarmSubtaskResult) => void;
  onSubtaskError?: (subtaskId: string, error: string) => void;
}

interface SealedTaskPayload {
  prompt: string;
  language: Language;
  systemOverride?: string;
  temperature?: number;
  maxTokens?: number;
  numCtx?: number;
  repeatPenalty?: number;
  repeatLastN?: number;
  jsonSchema?: Record<string, unknown>;
  images?: string[];
}

interface PendingOutboundRequest {
  requestId: string;
  requesterNodeId: string;
  phase: string;
  emitStream: boolean;
  e2eKeyPair?: E2eKeyPair;
  sealedPayload: SealedTaskPayload;
  assignedJobId?: string;
  e2eEncrypted: boolean;
  onAssigned?: (info: RemoteTaskAssignedInfo) => void;
  onChunk?: (token: string) => void;
  resolve: (result: RemoteTaskResult) => void;
  reject: (err: Error) => void;
}

interface PendingSwarmRequest {
  swarmId: string;
  requesterNodeId: string;
  taskHash?: string;
  language: Language;
  subtaskMap: Map<
    string,
    { input: SwarmSubtaskInput; e2eKeyPair?: E2eKeyPair; jobId?: string }
  >;
  assignedJobIds: string[];
  e2eEncrypted: boolean;
  decryptedSubtasks: Map<string, SwarmSubtaskResult>;
  onAssigned?: (assignments: SwarmAssignmentInfo[]) => void;
  onSubtaskAssigned?: (assignment: SwarmAssignmentInfo) => void;
  onSubtaskReassigned?: (info: SwarmReassignmentInfo) => void;
  onSubtaskChunk?: (subtaskId: string, token: string) => void;
  onSubtaskComplete?: (result: SwarmSubtaskResult) => void;
  onSubtaskError?: (subtaskId: string, error: string) => void;
  resolve: (result: SwarmTaskResult) => void;
  reject: (err: Error) => void;
}

class SyndNetworkClient {
  private ws: WebSocket | null = null;
  private serverUrl = DEFAULT_COORDINATOR_URL;
  private coordinatorUrls: string[] = [DEFAULT_COORDINATOR_URL];
  private coordinatorIdx = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wsWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private handlers: NetworkSnapshotHandlers | null = null;
  private capabilities: WorkerCapabilities = {
    nodeId: null,
    authToken: null,
    isSharing: false,
    ollamaRunning: false,
    ollamaUrl: 'http://localhost:11434',
    models: [],
  };
  private workerE2eKeyPair: E2eKeyPair | null = null;
  private pendingRequests = new Map<string, PendingOutboundRequest>();
  private pendingSwarms = new Map<string, PendingSwarmRequest>();
  private activeRequestIds = new Set<string>();
  private activeSwarmIds = new Set<string>();
  private activeWorkerJobs = new Set<string>();

  // Chiavi AES-256-GCM effimere per singolo job e code FIFO per preservare ordine chunk
  private workerJobKeys = new Map<string, CryptoKey>();
  private workerSendQueues = new Map<string, Promise<void>>();
  private requesterJobKeys = new Map<string, CryptoKey>();
  private requesterDecryptQueues = new Map<string, Promise<void>>();
  private pendingTrainingRequests = new Map<string, PendingOutboundTraining>();
  private trainingJobToRequestId = new Map<string, string>();
  private pendingWorkerTrainingAssignments = new Map<
    string,
    { aesKey: CryptoKey; baseModelHf: string }
  >();
  private activeWorkerTrainingJobs = new Set<string>();
  // Protezione anti-replay mono-direzionale per jobId già processati sullo stesso worker (zero clock skew)
  private processedWorkerJobIds = new Map<string, number>();

  private claimWorkerJobId(jobId: string): boolean {
    const nowMono = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const seenAt = this.processedWorkerJobIds.get(jobId);
    if (typeof seenAt === 'number' && nowMono - seenAt < 15 * 60_000) {
      return false;
    }
    this.processedWorkerJobIds.set(jobId, nowMono);
    if (this.processedWorkerJobIds.size > 500) {
      const oldestKey = this.processedWorkerJobIds.keys().next().value;
      if (oldestKey) this.processedWorkerJobIds.delete(oldestKey);
    }
    return true;
  }

  getActiveServerUrl(): string {
    return this.coordinatorUrls[this.coordinatorIdx] || this.serverUrl;
  }

  getCoordinatorUrls(): string[] {
    return [...this.coordinatorUrls];
  }

  mergeCoordinatorUrls(urls: string[]): string[] {
    const cleaned = urls
      .map((u) => (typeof u === 'string' ? u.trim().replace(/\/+$/, '') : ''))
      .filter((u) => /^https?:\/\/[^/\s]+/i.test(u));
    if (cleaned.length === 0) return [...this.coordinatorUrls];
    const next = [...this.coordinatorUrls];
    let added = 0;
    for (const url of cleaned) {
      if (!next.includes(url)) {
        next.push(url);
        added += 1;
      }
    }
    this.coordinatorUrls = next.slice(0, 12);
    if (added > 0) {
      recordDebugLog({
        level: 'info',
        source: 'Federation',
        message: `Discovered ${added} federated coordinator endpoint(s) (${this.coordinatorUrls.length} total).`,
      });
    }
    return [...this.coordinatorUrls];
  }

  private async refreshFederatedCoordinators(baseUrl: string): Promise<void> {
    if (typeof fetch !== 'function' || !baseUrl) return;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3000) : null;
    try {
      const resp = await fetch(`${baseUrl.replace(/\/+$/, '')}/peers/coordinators`, {
        signal: controller?.signal,
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        coordinators?: Array<{ url?: string }>;
      };
      if (Array.isArray(data?.coordinators)) {
        this.mergeCoordinatorUrls(
          data.coordinators.map((c) => (typeof c?.url === 'string' ? c.url : ''))
        );
      }
    } catch {
      // Silenzioso: la discovery federata è best-effort e non blocca mai la connessione
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  connect(serverUrl: string, handlers: NetworkSnapshotHandlers): () => void {
    this.coordinatorUrls = normalizeCoordinatorUrls(serverUrl, DEFAULT_COORDINATOR_URL);
    this.coordinatorIdx = 0;
    this.serverUrl = this.coordinatorUrls[0];
    this.handlers = handlers;
    this.disposed = false;

    void getOrCreateWorkerE2eKeyPair().then((kp) => {
      if (kp) {
        this.workerE2eKeyPair = kp;
        this.sendWorkerHello();
      }
    });

    this.openSocket();
    // Runtime senza WebSocket (es. extension host Node < 22): nessun watchdog né
    // riconnessione; il chiamante host usa il polling di fallback (spec §4).
    if (!getWebSocketCtor()) {
      return () => {
        this.disposed = true;
      };
    }
    if (this.wsWatchdogTimer !== null) {
      clearInterval(this.wsWatchdogTimer);
    }
    // Watchdog 25s: garantisce che un nodo in Sharing non resti con WebSocket silente/workerReady=false dopo restart del server o standby di rete
    this.wsWatchdogTimer = setInterval(() => {
      const WebSocketCtor = getWebSocketCtor();
      if (this.disposed || !WebSocketCtor) return;
      if (
        !this.ws ||
        this.ws.readyState === WebSocketCtor.CLOSED ||
        this.ws.readyState === WebSocketCtor.CLOSING
      ) {
        this.openSocket();
      } else if (isSocketOpen(this.ws) && this.capabilities.nodeId && this.capabilities.isSharing) {
        this.sendWorkerHello();
      }
    }, 25_000);

    return () => {
      this.disposed = true;
      if (this.wsWatchdogTimer !== null) {
        clearInterval(this.wsWatchdogTimer);
        this.wsWatchdogTimer = null;
      }
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.failAllPending('Connessione WebSocket chiusa.');
      this.ws?.close();
      this.ws = null;
    };
  }

  private openSocket() {
    if (this.disposed) return;

    const WebSocketCtor = getWebSocketCtor();
    if (!WebSocketCtor) return;

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // Ignora errori di chiusura
      }
      this.ws = null;
    }

    const activeUrl = this.coordinatorUrls[this.coordinatorIdx] || this.serverUrl;
    this.serverUrl = activeUrl;
    const wsUrl = `${activeUrl.replace(/^http/i, 'ws')}/ws`;
    const rotateCoordinator = () => {
      if (this.coordinatorUrls.length > 1) {
        this.coordinatorIdx = (this.coordinatorIdx + 1) % this.coordinatorUrls.length;
        recordDebugLog({
          level: 'warn',
          source: 'Coordinator Failover',
          message: `Switching coordinator endpoint -> ${this.coordinatorUrls[this.coordinatorIdx]}`,
        });
      }
    };
    try {
      const socket = new WebSocketCtor(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        void this.ensureWorkerE2eAndHello();
        void this.refreshFederatedCoordinators(activeUrl);
      };

      socket.onmessage = (event) => {
        this.handleMessage(String(event.data));
      };

      socket.onclose = () => {
        this.failAllPending('Connessione al server di coordinamento interrotta.');
        if (!this.disposed) {
          rotateCoordinator();
          this.reconnectTimer = setTimeout(() => this.openSocket(), 4000);
        }
      };

      socket.onerror = () => {
        // onclose gestisce il reconnect automatico
      };
    } catch {
      if (!this.disposed) {
        rotateCoordinator();
        this.reconnectTimer = setTimeout(() => this.openSocket(), 4000);
      }
    }
  }

  private async ensureWorkerE2eAndHello() {
    if (!this.workerE2eKeyPair) {
      this.workerE2eKeyPair = await getOrCreateWorkerE2eKeyPair();
    }
    this.sendWorkerHello();
  }

  updateWorkerCapabilities(next: WorkerCapabilities) {
    this.capabilities = {
      ...next,
      models: Array.from(new Set(next.models.filter(Boolean))),
      offloadModels: Array.from(new Set((next.offloadModels || []).filter(Boolean))),
    };
    void this.ensureWorkerE2eAndHello();
  }

  forwardWorkerChunk(payload: WorkerJobChunkPayload) {
    if (!this.activeWorkerJobs.has(payload.jobId)) return;

    const jobKey = this.workerJobKeys.get(payload.jobId);
    if (jobKey) {
      const prevQueue = this.workerSendQueues.get(payload.jobId) || Promise.resolve();
      const nextQueue = prevQueue
        .then(async () => {
          const currentKey = this.workerJobKeys.get(payload.jobId);
          if (!currentKey) return;
          const encryptedChunk = await encryptJsonPayload(currentKey, payload.jobId, {
            token: payload.token,
          });
          this.sendJson({
            type: 'worker-task-chunk',
            jobId: payload.jobId,
            encryptedChunk,
            done: payload.done,
          });
        })
        .catch(() => {});
      this.workerSendQueues.set(payload.jobId, nextQueue);
      return;
    }

    this.sendJson({
      type: 'worker-task-chunk',
      jobId: payload.jobId,
      token: payload.token,
      done: payload.done,
    });
  }

  private sendWorkerHello() {
    if (!this.capabilities.nodeId) return;
    this.sendJson({
      type: 'worker-hello',
      nodeId: this.capabilities.nodeId,
      authToken: this.capabilities.authToken ?? undefined,
      isSharing: this.capabilities.isSharing,
      ollamaRunning: Boolean(
        !this.capabilities.localTrainingActive && this.capabilities.ollamaRunning
      ),
      models: this.capabilities.models,
      ...(this.capabilities.offloadModels && this.capabilities.offloadModels.length > 0
        ? { offloadModels: this.capabilities.offloadModels }
        : {}),
      ...(typeof this.capabilities.maxParamsFast === 'number'
        ? { maxParamsFast: this.capabilities.maxParamsFast }
        : {}),
      ...(typeof this.capabilities.maxParamsUsable === 'number'
        ? { maxParamsUsable: this.capabilities.maxParamsUsable }
        : {}),
      workerBackend: this.capabilities.workerBackend ?? 'ollama',
      gpuCount: this.capabilities.gpuCount ?? 1,
      maxConcurrentJobs: this.capabilities.maxConcurrentJobs,
      trainingCapable: Boolean(
        !this.capabilities.localTrainingActive &&
          this.capabilities.allowRemoteTraining &&
          this.capabilities.trainingCapable
      ),
      trainingBackends: this.capabilities.allowRemoteTraining
        ? this.capabilities.trainingBackends ?? []
        : [],
      trainingVramGb: this.capabilities.allowRemoteTraining
        ? this.capabilities.trainingVramGb ?? 0
        : 0,
      e2ePublicKey: this.workerE2eKeyPair?.publicKeyB64 ?? undefined,
    });
  }

  private sendJson(payload: unknown): boolean {
    if (!this.ws || !isSocketOpen(this.ws)) {
      return false;
    }
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  private cleanupRequesterJob(jobId?: string) {
    if (!jobId) return;
    this.requesterJobKeys.delete(jobId);
    this.requesterDecryptQueues.delete(jobId);
    this.handlers?.onRequesterJobEnded?.(jobId);
  }

  private failAllPending(reason: string) {
    for (const [reqId, pending] of Array.from(this.pendingRequests.entries())) {
      this.pendingRequests.delete(reqId);
      this.cleanupRequesterJob(pending.assignedJobId);
      pending.reject(new Error(reason));
    }
    this.activeRequestIds.clear();

    for (const [swarmId, pending] of Array.from(this.pendingSwarms.entries())) {
      this.pendingSwarms.delete(swarmId);
      for (const jobId of pending.assignedJobIds) {
        this.cleanupRequesterJob(jobId);
      }
      pending.reject(new Error(reason));
    }
    this.activeSwarmIds.clear();

    for (const [reqId, pending] of Array.from(this.pendingTrainingRequests.entries())) {
      this.pendingTrainingRequests.delete(reqId);
      if (pending.assignedJobId) {
        this.trainingJobToRequestId.delete(pending.assignedJobId);
        this.cleanupRequesterJob(pending.assignedJobId);
      }
      pending.reject(new Error(reason));
    }
  }

  cancelRemoteTraining(requestId: string, requesterNodeId: string, authToken?: string | null): void {
    const pending = this.pendingTrainingRequests.get(requestId);
    this.sendJson({
      type: 'training-cancel',
      requestId,
      jobId: pending?.assignedJobId,
      requesterNodeId,
      authToken: authToken ?? undefined,
    });
  }

  async dispatchRemoteTraining(
    options: DispatchRemoteTrainingOptions
  ): Promise<RemoteTrainingResult> {
    if (!this.ws || !isSocketOpen(this.ws)) {
      throw new Error('Server WebSocket non connesso per il training GPU remoto.');
    }
    if (!isE2eCryptoAvailable()) {
      throw new Error('WebCrypto ECDH P-256 non disponibile per training E2E.');
    }
    const requestId =
      options.requestId ||
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `train-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const e2eKeyPair = await generateEphemeralE2eKeyPair();
    const datasetSha256 = await computeUtf8Sha256Hex(options.datasetJsonl);

    return new Promise<RemoteTrainingResult>((resolve, reject) => {
      this.pendingTrainingRequests.set(requestId, {
        requestId,
        requesterNodeId: options.requesterNodeId,
        authToken: options.authToken,
        e2eKeyPair,
        sealedPayload: {
          baseModelHf: options.baseModelHf,
          method: options.method,
          epochs: options.epochs,
          loraRank: options.loraRank,
          learningRate: options.learningRate,
          maxSeqLen: options.maxSeqLen,
          datasetJsonl: options.datasetJsonl,
          datasetSha256,
          hfToken: options.hfToken,
        },
        chunksB64: [],
        datasetSha256,
        onAssigned: options.onAssigned,
        onProgress: options.onProgress,
        resolve,
        reject,
      });

      const sent = this.sendJson({
        type: 'training-request',
        requestId,
        requesterNodeId: options.requesterNodeId,
        authToken: options.authToken ?? undefined,
        requesterE2ePublicKey: e2eKeyPair.publicKeyB64,
        baseModelHf: options.baseModelHf,
        method: options.method,
        maxDurationSec: options.maxDurationSec ?? 1800,
      });
      if (!sent) {
        this.pendingTrainingRequests.delete(requestId);
        reject(new Error('Connessione WebSocket persa durante training-request.'));
      }
    });
  }

  async cancelActiveRemoteTask(): Promise<void> {
    for (const reqId of Array.from(this.activeRequestIds)) {
      this.sendJson({
        type: 'task-cancel',
        requestId: reqId,
      });
    }
    for (const swarmId of Array.from(this.activeSwarmIds)) {
      this.sendJson({
        type: 'swarm-cancel',
        swarmId,
      });
    }
  }

  /**
   * HATR Fase 5 (Pilastro E) — Notifica al coordinatore che un contributo remoto
   * (es. candidato vincente dell'Ensemble MoA o patch verificata dall'oracolo deterministico)
   * è stato accettato, trasferendo il bonus zero-sum in modo idempotente per `jobId`.
   */
  async reportAcceptedContribution(
    options: ReportAcceptedContributionOptions
  ): Promise<AcceptedContributionAck | null> {
    const jobId = options.jobId?.trim();
    const requesterNodeId = options.requesterNodeId?.trim();
    if (!jobId || !requesterNodeId) return null;

    const resolvedToken = options.authToken ?? this.capabilities.authToken ?? undefined;
    const baseUrl = (this.serverUrl || DEFAULT_COORDINATOR_URL).replace(/\/+$/, '');

    if (typeof fetch === 'function' && baseUrl) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 4500) : null;
      try {
        const resp = await fetch(`${baseUrl}/settlements/accept`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(resolvedToken ? { 'x-synd-auth-token': resolvedToken } : {}),
          },
          body: JSON.stringify({
            jobId,
            requesterNodeId,
            authToken: resolvedToken,
            kind: options.kind,
          }),
          signal: controller?.signal,
        });
        if (resp.ok) {
          return (await resp.json()) as AcceptedContributionAck;
        }
      } catch {
        // Fallback best-effort via WebSocket qui sotto
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    }

    if (this.ws && isSocketOpen(this.ws)) {
      this.sendJson({
        type: 'contribution-accepted',
        jobId,
        requesterNodeId,
        authToken: resolvedToken,
        kind: options.kind,
      });
    }
    return null;
  }

  async dispatchRemoteTask(
    options: DispatchRemoteTaskOptions
  ): Promise<RemoteTaskResult> {
    if (!this.ws || !isSocketOpen(this.ws)) {
      throw new Error(
        'Server di coordinamento WebSocket non connesso per il Task Routing.'
      );
    }

    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const useE2e = isE2eCryptoAvailable();
    const e2eKeyPair = useE2e ? await generateEphemeralE2eKeyPair() : undefined;
    const promptRedaction = redactSensitive(sanitizeUtf16ForJson(options.prompt));
    const cleanPrompt = promptRedaction.redacted;
    const sysRedaction = options.systemOverride
      ? redactSensitive(sanitizeUtf16ForJson(options.systemOverride))
      : null;
    const cleanSystemOverride = sysRedaction ? sysRedaction.redacted : options.systemOverride;
    const allRedactions: Redaction[] = [
      ...promptRedaction.findings,
      ...(sysRedaction?.findings ?? []),
    ];
    if (allRedactions.length > 0) {
      recordDebugLog({
        level: 'warn',
        source: 'MemoryDefense',
        message: `${formatRedactionNotice(allRedactions)} before P2P task dispatch`,
      });
    }
    const sealedPayload: SealedTaskPayload = {
      prompt: cleanPrompt,
      language: options.language,
      systemOverride: cleanSystemOverride,
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      numCtx: options.numCtx,
      ...(options.repeatPenalty !== undefined ? { repeatPenalty: options.repeatPenalty } : {}),
      ...(options.repeatLastN !== undefined ? { repeatLastN: options.repeatLastN } : {}),
      ...(options.jsonSchema ? { jsonSchema: options.jsonSchema } : {}),
      ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
    };

    return new Promise<RemoteTaskResult>((resolve, reject) => {
      this.activeRequestIds.add(requestId);
      this.pendingRequests.set(requestId, {
        requestId,
        requesterNodeId: options.requesterNodeId,
        phase: options.phase,
        emitStream: options.emitStream,
        e2eKeyPair,
        sealedPayload,
        e2eEncrypted: false,
        onAssigned: options.onAssigned,
        onChunk: options.onChunk,
        resolve,
        reject,
      });

      const sent = this.sendJson(
        e2eKeyPair
          ? {
              type: 'task-request',
              requestId,
              sessionId: options.sessionId,
              requesterNodeId: options.requesterNodeId,
              authToken: options.authToken ?? this.capabilities.authToken ?? undefined,
              model: options.model,
              language: options.language,
              phase: options.phase,
              excludeNodeIds: options.excludeNodeIds || [],
              ...(options.modelStrategy ? { modelStrategy: options.modelStrategy } : {}),
              ...(options.taskCategory ? { taskCategory: options.taskCategory } : {}),
              ...(options.executionMode ? { executionMode: options.executionMode } : {}),
              e2e: true,
              requesterE2ePublicKey: e2eKeyPair.publicKeyB64,
            }
          : {
              type: 'task-request',
              requestId,
              sessionId: options.sessionId,
              requesterNodeId: options.requesterNodeId,
              authToken: options.authToken ?? this.capabilities.authToken ?? undefined,
              prompt: cleanPrompt,
              model: options.model,
              language: options.language,
              systemOverride: cleanSystemOverride,
              temperature: options.temperature,
              maxTokens: options.maxTokens,
              numCtx: options.numCtx,
              phase: options.phase,
              excludeNodeIds: options.excludeNodeIds || [],
              ...(options.modelStrategy ? { modelStrategy: options.modelStrategy } : {}),
              ...(options.taskCategory ? { taskCategory: options.taskCategory } : {}),
              ...(options.executionMode ? { executionMode: options.executionMode } : {}),
              ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
            }
      );

      if (!sent) {
        this.pendingRequests.delete(requestId);
        this.activeRequestIds.delete(requestId);
        reject(new Error('Impossibile inviare la richiesta sulla rete SYND.'));
      }
    });
  }

  async dispatchSwarmTask(options: DispatchSwarmTaskOptions): Promise<SwarmTaskResult> {
    if (!this.ws || !isSocketOpen(this.ws)) {
      throw new Error(
        'Server di coordinamento WebSocket non connesso per lo Swarm.'
      );
    }

    const swarmId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `swarm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const useE2e = isE2eCryptoAvailable();
    const subtaskMap = new Map<
      string,
      { input: SwarmSubtaskInput; e2eKeyPair?: E2eKeyPair; jobId?: string }
    >();

    const wireSubtasks: Array<Record<string, unknown> | SwarmSubtaskInput> = [];
    for (const sub of options.subtasks) {
      const promptRes = redactSensitive(sanitizeUtf16ForJson(sub.prompt));
      const sysRes = sub.systemOverride
        ? redactSensitive(sanitizeUtf16ForJson(sub.systemOverride))
        : null;
      const swarmRedactions = [
        ...promptRes.findings,
        ...(sysRes?.findings ?? []),
      ];
      if (swarmRedactions.length > 0) {
        recordDebugLog({
          level: 'warn',
          source: 'MemoryDefense',
          message: `${formatRedactionNotice(swarmRedactions)} before Swarm subtask ${sub.subtaskId}`,
        });
      }
      const cleanSub: SwarmSubtaskInput = {
        ...sub,
        prompt: promptRes.redacted,
        ...(sysRes ? { systemOverride: sysRes.redacted } : {}),
      };
      const e2eKeyPair = useE2e ? await generateEphemeralE2eKeyPair() : undefined;
      subtaskMap.set(sub.subtaskId, { input: cleanSub, e2eKeyPair });
      wireSubtasks.push(
        e2eKeyPair
          ? {
              subtaskId: cleanSub.subtaskId,
              ...(cleanSub.microtaskHash ? { microtaskHash: cleanSub.microtaskHash } : {}),
              ...(cleanSub.weight ? { weight: cleanSub.weight } : {}),
              label: cleanSub.label,
              phase: cleanSub.phase,
              requesterE2ePublicKey: e2eKeyPair.publicKeyB64,
            }
          : cleanSub
      );
    }

    return new Promise<SwarmTaskResult>((resolve, reject) => {
      this.activeSwarmIds.add(swarmId);
      this.pendingSwarms.set(swarmId, {
        swarmId,
        requesterNodeId: options.requesterNodeId,
        taskHash: options.taskHash,
        language: options.language,
        subtaskMap,
        assignedJobIds: [],
        e2eEncrypted: false,
        decryptedSubtasks: new Map(),
        onAssigned: options.onAssigned,
        onSubtaskAssigned: options.onSubtaskAssigned,
        onSubtaskReassigned: options.onSubtaskReassigned,
        onSubtaskChunk: options.onSubtaskChunk,
        onSubtaskComplete: options.onSubtaskComplete,
        onSubtaskError: options.onSubtaskError,
        resolve,
        reject,
      });

      const sent = this.sendJson({
        type: 'swarm-request',
        swarmId,
        ...(options.taskHash ? { taskHash: options.taskHash } : {}),
        sessionId: options.sessionId,
        requesterNodeId: options.requesterNodeId,
        authToken: options.authToken ?? this.capabilities.authToken ?? undefined,
        model: options.model,
        language: options.language,
        autoTrimToWorkers: options.autoTrimToWorkers ?? true,
        ...(options.allowReassign ? { allowReassign: true } : {}),
        ...(typeof options.maxTflopsGap === 'number' && options.maxTflopsGap > 0
          ? { maxTflopsGap: options.maxTflopsGap }
          : {}),
        ...(typeof options.farmerSpeed === 'number' && options.farmerSpeed > 0
          ? { farmerSpeed: options.farmerSpeed }
          : {}),
        ...(options.modelStrategy ? { modelStrategy: options.modelStrategy } : {}),
        ...(options.taskCategory ? { taskCategory: options.taskCategory } : {}),
        ...(options.executionMode ? { executionMode: options.executionMode } : {}),
        ...(options.ensemble ? { ensemble: true } : {}),
        ...(options.excludeNodeIds && options.excludeNodeIds.length > 0
          ? { excludeNodeIds: options.excludeNodeIds }
          : {}),
        ...(options.dynamicQueue ? { dynamicQueue: true } : {}),
        ...(useE2e ? { e2e: true } : {}),
        subtasks: wireSubtasks,
      });

      if (!sent) {
        this.pendingSwarms.delete(swarmId);
        this.activeSwarmIds.delete(swarmId);
        reject(new Error('Impossibile inviare la richiesta Swarm sulla rete SYND.'));
      }
    });
  }

  private handleMessage(raw: string) {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof msg.type === 'string' ? msg.type : '';

    if (
      type === 'network-snapshot' ||
      type === 'network-update' ||
      type === 'task-settled'
    ) {
      const stats = msg.stats as NetworkStats | undefined;
      const leaderboard = msg.leaderboard as LeaderboardEntry[] | undefined;
      const networkModels = (msg.networkModels as NetworkModelInfo[] | undefined) || [];
      const recentSettlements =
        (msg.recentSettlements as TaskSettlement[] | undefined) || [];
      const activeJobs = Array.isArray(msg.activeJobs)
        ? (msg.activeJobs as ActiveNetworkJob[])
        : undefined;

      if (stats && leaderboard) {
        this.handlers?.onNetworkUpdate({
          stats,
          leaderboard,
          networkModels,
          recentSettlements,
          activeJobs,
        });
      }
      return;
    }

    if (type === 'active-jobs-update') {
      const activeJobs = Array.isArray(msg.activeJobs)
        ? (msg.activeJobs as ActiveNetworkJob[])
        : [];
      this.handlers?.onActiveJobsUpdate?.({
        activeRemoteJobs: Number(msg.activeRemoteJobs ?? activeJobs.length),
        activeJobs,
      });
      return;
    }

    if (type === 'task-assigned') {
      void this.handleTaskAssigned(msg);
      return;
    }

    if (type === 'task-chunk') {
      this.handleTaskChunk(msg);
      return;
    }

    if (type === 'task-complete') {
      void this.handleTaskComplete(msg);
      return;
    }

    if (type === 'worker-contribution-accepted') {
      const bonus = Number(msg.bonusCreditsTransferred) || 0;
      if (bonus > 0) {
        this.handlers?.onWorkerJobSettled?.({ creditsEarned: bonus });
      }
      return;
    }

    if (type === 'task-error') {
      const reqId = String(msg.requestId || '');
      const pending = this.pendingRequests.get(reqId);
      if (!pending) return;

      this.pendingRequests.delete(reqId);
      this.activeRequestIds.delete(reqId);
      this.cleanupRequesterJob(pending.assignedJobId);
      pending.reject(new Error(String(msg.error || 'Errore durante il task remoto.')));
      return;
    }

    if (type === 'swarm-assigned') {
      void this.handleSwarmAssigned(msg);
      return;
    }

    if (type === 'swarm-subtask-assigned') {
      void this.handleSwarmDynamicSubtaskAssigned(msg);
      return;
    }

    if (type === 'swarm-subtask-reassigned') {
      void this.handleSwarmSubtaskReassigned(msg);
      return;
    }

    if (type === 'swarm-chunk') {
      this.handleSwarmChunk(msg);
      return;
    }

    if (type === 'swarm-subtask-complete') {
      void this.handleSwarmSubtaskComplete(msg);
      return;
    }

    if (type === 'swarm-subtask-error') {
      const swarmId = String(msg.swarmId || '');
      const pending = this.pendingSwarms.get(swarmId);
      if (pending) {
        this.cleanupRequesterJob(String(msg.jobId || ''));
        pending.onSubtaskError?.(
          String(msg.subtaskId || ''),
          String(msg.error || 'Subtask error')
        );
      }
      return;
    }

    if (type === 'swarm-complete') {
      void this.handleSwarmComplete(msg);
      return;
    }

    if (type === 'swarm-error') {
      const swarmId = String(msg.swarmId || '');
      const pending = this.pendingSwarms.get(swarmId);
      if (!pending) return;

      this.pendingSwarms.delete(swarmId);
      this.activeSwarmIds.delete(swarmId);
      for (const jobId of pending.assignedJobIds) {
        this.cleanupRequesterJob(jobId);
      }
      pending.reject(new Error(String(msg.error || 'Errore esecuzione Swarm.')));
      return;
    }

    if (type === 'worker-task-assign') {
      void this.handleIncomingWorkerTask(msg);
      return;
    }

    if (type === 'worker-task-cancel') {
      const jobId = String(msg.jobId || '');
      if (jobId) {
        this.activeWorkerJobs.delete(jobId);
        this.workerJobKeys.delete(jobId);
        this.workerSendQueues.delete(jobId);
        this.handlers?.onWorkerJobsCountChange?.(this.activeWorkerJobs.size);
        void cancelWorkerJob(jobId);
      }
      return;
    }

    if (type === 'training-assigned') {
      void this.handleTrainingAssigned(msg);
      return;
    }

    if (type === 'training-progress') {
      this.handleTrainingProgress(msg);
      return;
    }

    if (type === 'training-artifact-chunk') {
      this.handleTrainingArtifactChunk(msg);
      return;
    }

    if (type === 'training-complete') {
      void this.handleTrainingComplete(msg);
      return;
    }

    if (type === 'training-cancelled' || type === 'training-error') {
      const jobId = String(msg.jobId || '');
      const reqId =
        String(msg.requestId || '') || (jobId ? this.trainingJobToRequestId.get(jobId) || '' : '');
      const pending = reqId ? this.pendingTrainingRequests.get(reqId) : undefined;
      if (pending) {
        this.pendingTrainingRequests.delete(reqId);
        if (pending.assignedJobId) {
          this.trainingJobToRequestId.delete(pending.assignedJobId);
          this.cleanupRequesterJob(pending.assignedJobId);
        }
        if (type === 'training-cancelled') {
          pending.reject(
            new TrainingCancelledError(String(msg.error || 'Training remoto annullato.'))
          );
        } else {
          pending.reject(
            new Error(String(msg.error || 'Errore durante il training LoRA remoto.'))
          );
        }
      }
      return;
    }

    if (type === 'worker-training-assign') {
      void this.handleIncomingWorkerTrainingAssign(msg);
      return;
    }

    if (type === 'worker-training-payload') {
      void this.handleIncomingWorkerTrainingPayload(msg);
      return;
    }

    if (type === 'worker-training-cancel') {
      const jobId = String(msg.jobId || '');
      if (jobId) {
        this.pendingWorkerTrainingAssignments.delete(jobId);
        this.activeWorkerTrainingJobs.delete(jobId);
        void cancelTrainingJob(jobId);
      }
    }
  }

  private async handleTaskAssigned(msg: Record<string, unknown>) {
    const reqId = String(msg.requestId || '');
    const pending = this.pendingRequests.get(reqId);
    if (!pending) return;

    const jobId = String(msg.jobId || '');
    const isE2e = msg.e2e === true && typeof msg.workerE2ePublicKey === 'string';
    pending.assignedJobId = jobId;
    pending.e2eEncrypted = isE2e;

    if (isE2e && pending.e2eKeyPair) {
      try {
        const aesKey = await deriveJobAesKey(
          pending.e2eKeyPair.privateKey,
          String(msg.workerE2ePublicKey),
          jobId
        );
        this.requesterJobKeys.set(jobId, aesKey);
        this.requesterDecryptQueues.set(jobId, Promise.resolve());

        const encryptedPayload = await encryptJsonPayload(
          aesKey,
          jobId,
          pending.sealedPayload
        );
        this.sendJson({
          type: 'task-payload',
          requestId: reqId,
          jobId,
          requesterE2ePublicKey: pending.e2eKeyPair.publicKeyB64,
          encryptedPayload,
        });
      } catch (err) {
        this.pendingRequests.delete(reqId);
        this.activeRequestIds.delete(reqId);
        this.cleanupRequesterJob(jobId);
        pending.reject(
          err instanceof Error
            ? err
            : new Error('Errore nella cifratura E2E del payload.')
        );
        return;
      }
    }

    const assignedInfo: RemoteTaskAssignedInfo = {
      jobId,
      workerNodeId: String(msg.workerNodeId || ''),
      workerName: String(msg.workerName || ''),
      workerTier: (msg.workerTier as NodeTier) || 'C',
      workerTflops: Number(msg.workerTflops || 0),
      model: String(msg.model || ''),
      e2eEncrypted: isE2e,
    };
    this.handlers?.onRequesterJobStarted?.({
      jobId,
      requesterNodeId: pending.requesterNodeId,
      workerNodeId: assignedInfo.workerNodeId,
      workerName: assignedInfo.workerName || assignedInfo.workerNodeId,
      workerTier: assignedInfo.workerTier,
      model: assignedInfo.model,
      phase: pending.phase,
      state: 'running',
      startedAt: Date.now(),
      lastChunkAt: null,
      chunksReceived: 0,
      charsReceived: 0,
      e2e: isE2e,
    });
    pending.onAssigned?.(assignedInfo);
  }

  private handleTaskChunk(msg: Record<string, unknown>) {
    const reqId = String(msg.requestId || '');
    const pending = this.pendingRequests.get(reqId);
    if (!pending) return;

    const jobId = String(msg.jobId || pending.assignedJobId || '');

    if (msg.e2e === true && msg.encryptedChunk) {
      const env = msg.encryptedChunk as EncryptedEnvelope;
      const prevQueue = this.requesterDecryptQueues.get(jobId) || Promise.resolve();
      const nextQueue = prevQueue
        .then(async () => {
          const aesKey = this.requesterJobKeys.get(jobId);
          if (!aesKey) return;
          const decrypted = await decryptJsonPayload<{ token: string }>(
            aesKey,
            jobId,
            env
          );
          if (decrypted.token) {
            if (jobId) {
              this.handlers?.onRequesterJobChunk?.(jobId, decrypted.token.length);
            }
            if (pending.emitStream) {
              pending.onChunk?.(decrypted.token);
            }
          }
        })
        .catch(() => {});
      this.requesterDecryptQueues.set(jobId, nextQueue);
      return;
    }

    const token = typeof msg.token === 'string' ? msg.token : '';
    if (token) {
      if (jobId) {
        this.handlers?.onRequesterJobChunk?.(jobId, token.length);
      }
      if (pending.emitStream) {
        pending.onChunk?.(token);
      }
    }
  }

  private async handleTaskComplete(msg: Record<string, unknown>) {
    const reqId = String(msg.requestId || '');
    const pending = this.pendingRequests.get(reqId);
    if (!pending) return;

    this.pendingRequests.delete(reqId);
    this.activeRequestIds.delete(reqId);

    const jobId = String(msg.jobId || pending.assignedJobId || '');

    try {
      const queue = this.requesterDecryptQueues.get(jobId);
      if (queue) {
        await queue;
      }

      let fullResponse = String(msg.fullResponse || '');
      if (msg.e2e === true && msg.encryptedResponse) {
        const aesKey = this.requesterJobKeys.get(jobId);
        if (!aesKey) {
          throw new Error('Chiave E2E mancante per decifrare la risposta.');
        }
        const decrypted = await decryptJsonPayload<{ fullResponse: string }>(
          aesKey,
          jobId,
          msg.encryptedResponse as EncryptedEnvelope
        );
        fullResponse = decrypted.fullResponse || '';
      }

      if (!hasUsableCodeOrText(fullResponse)) {
        throw new Error('Il nodo remoto ha restituito una risposta vuota.');
      }

      pending.resolve({
        fullResponse,
        model: String(msg.model || ''),
        settlement: msg.settlement as TaskSettlement,
        e2eEncrypted: pending.e2eEncrypted || msg.e2e === true,
      });
    } catch (err) {
      pending.reject(
        err instanceof Error
          ? err
          : new Error('Impossibile decifrare la risposta E2E.')
      );
    } finally {
      this.cleanupRequesterJob(jobId);
    }
  }

  private async handleSwarmAssigned(msg: Record<string, unknown>) {
    const swarmId = String(msg.swarmId || '');
    const pending = this.pendingSwarms.get(swarmId);
    if (!pending || !Array.isArray(msg.assignments)) return;

    const rawAssignments = msg.assignments as Array<
      SwarmAssignmentInfo & { workerE2ePublicKey?: string }
    >;
    const isE2e = msg.e2e === true;
    pending.e2eEncrypted = isE2e;

    if (isE2e) {
      try {
        const sealedPayloads = [];
        for (const a of rawAssignments) {
          const entry = pending.subtaskMap.get(a.subtaskId);
          if (!entry || !entry.e2eKeyPair || !a.workerE2ePublicKey) {
            throw new Error(`Chiave E2E worker mancante per branch ${a.subtaskId}.`);
          }
          entry.jobId = a.jobId;
          pending.assignedJobIds.push(a.jobId);

          const aesKey = await deriveJobAesKey(
            entry.e2eKeyPair.privateKey,
            a.workerE2ePublicKey,
            a.jobId
          );
          this.requesterJobKeys.set(a.jobId, aesKey);
          this.requesterDecryptQueues.set(a.jobId, Promise.resolve());

          const encryptedPayload = await encryptJsonPayload<SealedTaskPayload>(
            aesKey,
            a.jobId,
            {
              prompt: entry.input.prompt,
              language: pending.language,
              systemOverride: entry.input.systemOverride,
              temperature: entry.input.temperature,
              maxTokens: entry.input.maxTokens,
              numCtx: entry.input.numCtx,
            }
          );

          sealedPayloads.push({
            subtaskId: a.subtaskId,
            jobId: a.jobId,
            requesterE2ePublicKey: entry.e2eKeyPair.publicKeyB64,
            encryptedPayload,
          });
        }

        this.sendJson({
          type: 'swarm-payload',
          swarmId,
          payloads: sealedPayloads,
        });
      } catch (err) {
        this.pendingSwarms.delete(swarmId);
        this.activeSwarmIds.delete(swarmId);
        for (const jobId of pending.assignedJobIds) {
          this.cleanupRequesterJob(jobId);
        }
        pending.reject(
          err instanceof Error
            ? err
            : new Error('Errore nella cifratura E2E dello Swarm.')
        );
        return;
      }
    } else {
      for (const a of rawAssignments) {
        pending.assignedJobIds.push(a.jobId);
      }
    }

    for (const a of rawAssignments) {
      const subEntry = pending.subtaskMap.get(a.subtaskId);
      this.handlers?.onRequesterJobStarted?.({
        jobId: a.jobId,
        requesterNodeId: pending.requesterNodeId,
        workerNodeId: a.workerNodeId,
        workerName: a.workerName || a.workerNodeId,
        workerTier: a.workerTier,
        model: a.model,
        phase: subEntry?.input.phase || 'swarm',
        swarmId,
        subtaskId: a.subtaskId,
        subtaskLabel: a.label,
        state: 'running',
        startedAt: Date.now(),
        lastChunkAt: null,
        chunksReceived: 0,
        charsReceived: 0,
        e2e: isE2e,
      });
    }

    pending.onAssigned?.(
      rawAssignments.map((a) => ({
        ...a,
        e2eEncrypted: isE2e,
      }))
    );
  }

  private async handleSwarmDynamicSubtaskAssigned(msg: Record<string, unknown>) {
    const swarmId = String(msg.swarmId || '');
    const pending = this.pendingSwarms.get(swarmId);
    const raw = msg.assignment as
      | (SwarmAssignmentInfo & { workerE2ePublicKey?: string })
      | undefined;
    if (!pending || !raw || !raw.subtaskId || !raw.jobId) return;

    const isE2e = msg.e2e === true && typeof raw.workerE2ePublicKey === 'string';
    const entry = pending.subtaskMap.get(raw.subtaskId);
    if (!entry) return;

    entry.jobId = raw.jobId;
    pending.assignedJobIds.push(raw.jobId);

    if (isE2e) {
      try {
        const keyPair = entry.e2eKeyPair || (await generateEphemeralE2eKeyPair());
        entry.e2eKeyPair = keyPair;
        const aesKey = await deriveJobAesKey(
          keyPair.privateKey,
          raw.workerE2ePublicKey!,
          raw.jobId
        );
        this.requesterJobKeys.set(raw.jobId, aesKey);
        this.requesterDecryptQueues.set(raw.jobId, Promise.resolve());

        const encryptedPayload = await encryptJsonPayload<SealedTaskPayload>(
          aesKey,
          raw.jobId,
          {
            prompt: entry.input.prompt,
            language: pending.language,
            systemOverride: entry.input.systemOverride,
            temperature: entry.input.temperature,
            maxTokens: entry.input.maxTokens,
            numCtx: entry.input.numCtx,
          }
        );

        this.sendJson({
          type: 'swarm-payload',
          swarmId,
          payloads: [
            {
              subtaskId: raw.subtaskId,
              jobId: raw.jobId,
              requesterE2ePublicKey: keyPair.publicKeyB64,
              encryptedPayload,
            },
          ],
        });
      } catch (err) {
        pending.onSubtaskError?.(
          raw.subtaskId,
          err instanceof Error
            ? err.message
            : 'Errore cifratura E2E micro-task accodato.'
        );
        return;
      }
    }

    this.handlers?.onRequesterJobStarted?.({
      jobId: raw.jobId,
      requesterNodeId: pending.requesterNodeId,
      workerNodeId: raw.workerNodeId,
      workerName: raw.workerName || raw.workerNodeId,
      workerTier: raw.workerTier,
      model: raw.model,
      phase: entry.input.phase || 'swarm',
      swarmId,
      subtaskId: raw.subtaskId,
      subtaskLabel: raw.label,
      state: 'running',
      startedAt: Date.now(),
      lastChunkAt: null,
      chunksReceived: 0,
      charsReceived: 0,
      e2e: isE2e || pending.e2eEncrypted,
    });

    pending.onSubtaskAssigned?.({
      ...raw,
      e2eEncrypted: isE2e || pending.e2eEncrypted,
    });
  }

  private async handleSwarmSubtaskReassigned(msg: Record<string, unknown>) {
    const swarmId = String(msg.swarmId || '');
    const pending = this.pendingSwarms.get(swarmId);
    if (!pending) return;

    const subtaskId = String(msg.subtaskId || '');
    const oldJobId = String(msg.oldJobId || '');
    const newJobId = String(msg.jobId || '');
    if (!subtaskId || !newJobId) return;

    if (oldJobId) {
      this.cleanupRequesterJob(oldJobId);
    }

    const entry = pending.subtaskMap.get(subtaskId);
    if (!entry) return;

    entry.jobId = newJobId;
    pending.assignedJobIds.push(newJobId);

    const isE2e = msg.e2e === true && typeof msg.workerE2ePublicKey === 'string';
    if (isE2e) {
      try {
        const freshKeyPair = await generateEphemeralE2eKeyPair();
        entry.e2eKeyPair = freshKeyPair;
        const aesKey = await deriveJobAesKey(
          freshKeyPair.privateKey,
          String(msg.workerE2ePublicKey),
          newJobId
        );
        this.requesterJobKeys.set(newJobId, aesKey);
        this.requesterDecryptQueues.set(newJobId, Promise.resolve());

        const encryptedPayload = await encryptJsonPayload<SealedTaskPayload>(
          aesKey,
          newJobId,
          {
            prompt: entry.input.prompt,
            language: pending.language,
            systemOverride: entry.input.systemOverride,
            temperature: entry.input.temperature,
            maxTokens: entry.input.maxTokens,
          }
        );

        this.sendJson({
          type: 'swarm-payload',
          swarmId,
          payloads: [
            {
              subtaskId,
              jobId: newJobId,
              requesterE2ePublicKey: freshKeyPair.publicKeyB64,
              encryptedPayload,
            },
          ],
        });
      } catch (err) {
        pending.onSubtaskError?.(
          subtaskId,
          err instanceof Error
            ? err.message
            : 'Errore nella cifratura E2E dopo riassegnazione.'
        );
        return;
      }
    }

    this.handlers?.onRequesterJobStarted?.({
      jobId: newJobId,
      requesterNodeId: pending.requesterNodeId,
      workerNodeId: String(msg.workerNodeId || ''),
      workerName: String(msg.workerName || ''),
      workerTier: (msg.workerTier as NodeTier) || 'C',
      model: String(msg.model || ''),
      phase: entry.input.phase || 'swarm',
      swarmId,
      subtaskId,
      subtaskLabel: String(msg.label || entry.input.label),
      state: 'running',
      startedAt: Date.now(),
      lastChunkAt: null,
      chunksReceived: 0,
      charsReceived: 0,
      e2e: isE2e || pending.e2eEncrypted,
    });

    pending.onSubtaskReassigned?.({
      subtaskId,
      microtaskHash:
        typeof msg.microtaskHash === 'string'
          ? msg.microtaskHash
          : entry.input.microtaskHash,
      label: String(msg.label || entry.input.label),
      oldJobId,
      jobId: newJobId,
      workerNodeId: String(msg.workerNodeId || ''),
      workerName: String(msg.workerName || ''),
      workerTier: (msg.workerTier as NodeTier) || 'C',
      workerTflops: Number(msg.workerTflops || 0),
      model: String(msg.model || ''),
      retryCount: Number(msg.retryCount || 1),
      reasonCode: String(msg.reasonCode || 'REASSIGNED'),
      e2eEncrypted: isE2e || pending.e2eEncrypted,
    });
  }

  private handleSwarmChunk(msg: Record<string, unknown>) {
    const swarmId = String(msg.swarmId || '');
    const pending = this.pendingSwarms.get(swarmId);
    if (!pending) return;

    const subtaskId = String(msg.subtaskId || '');
    if (!subtaskId) return;

    if (msg.e2e === true && msg.encryptedChunk) {
      const jobId = String(msg.jobId || '');
      const env = msg.encryptedChunk as EncryptedEnvelope;
      const prevQueue = this.requesterDecryptQueues.get(jobId) || Promise.resolve();
      const nextQueue = prevQueue
        .then(async () => {
          const aesKey = this.requesterJobKeys.get(jobId);
          if (!aesKey) return;
          const dec = await decryptJsonPayload<{ token: string }>(aesKey, jobId, env);
          if (dec.token) {
            if (jobId) {
              this.handlers?.onRequesterJobChunk?.(jobId, dec.token.length);
            }
            pending.onSubtaskChunk?.(subtaskId, dec.token);
          }
        })
        .catch(() => {});
      this.requesterDecryptQueues.set(jobId, nextQueue);
      return;
    }

    const token = typeof msg.token === 'string' ? msg.token : '';
    if (token) {
      const jobId = String(msg.jobId || '');
      if (jobId) {
        this.handlers?.onRequesterJobChunk?.(jobId, token.length);
      }
      pending.onSubtaskChunk?.(subtaskId, token);
    }
  }

  private async handleSwarmSubtaskComplete(msg: Record<string, unknown>) {
    const swarmId = String(msg.swarmId || '');
    const pending = this.pendingSwarms.get(swarmId);
    if (!pending) return;

    const jobId = String(msg.jobId || '');
    const settlement = msg.settlement as TaskSettlement;
    let fullResponse = String(msg.fullResponse || '');

    try {
      const queue = this.requesterDecryptQueues.get(jobId);
      if (queue) {
        await queue;
      }
      if (msg.e2e === true && msg.encryptedResponse) {
        const aesKey = this.requesterJobKeys.get(jobId);
        if (aesKey) {
          const dec = await decryptJsonPayload<{ fullResponse: string }>(
            aesKey,
            jobId,
            msg.encryptedResponse as EncryptedEnvelope
          );
          fullResponse = dec.fullResponse || '';
        }
      }
    } catch {
      // Fallback gestito in handleSwarmComplete se necessario
    }

    const subResult: SwarmSubtaskResult = {
      subtaskId: String(msg.subtaskId || ''),
      microtaskHash:
        typeof msg.microtaskHash === 'string'
          ? msg.microtaskHash
          : pending.subtaskMap.get(String(msg.subtaskId || ''))?.input.microtaskHash,
      label:
        pending.subtaskMap.get(String(msg.subtaskId || ''))?.input.label ||
        String(msg.subtaskId || ''),
      jobId,
      workerNodeId: settlement?.workerNodeId || '',
      workerName: settlement?.workerName || '',
      workerTier: (settlement?.workerTier as NodeTier) || 'C',
      model: String(msg.model || ''),
      fullResponse,
      settlement,
    };

    pending.decryptedSubtasks.set(jobId, subResult);
    this.handlers?.onRequesterJobEnded?.(jobId);
    pending.onSubtaskComplete?.(subResult);
  }

  private async handleSwarmComplete(msg: Record<string, unknown>) {
    const swarmId = String(msg.swarmId || '');
    const pending = this.pendingSwarms.get(swarmId);
    if (!pending) return;

    this.pendingSwarms.delete(swarmId);
    this.activeSwarmIds.delete(swarmId);

    const rawResults =
      (msg.results as Array<
        SwarmSubtaskResult & {
          e2e?: boolean;
          encryptedResponse?: EncryptedEnvelope | null;
        }
      >) || [];

    try {
      const finalResults: SwarmSubtaskResult[] = [];
      for (const r of rawResults) {
        const cached = pending.decryptedSubtasks.get(r.jobId);
        if (cached && cached.fullResponse) {
          finalResults.push(cached);
          continue;
        }

        const queue = this.requesterDecryptQueues.get(r.jobId);
        if (queue) {
          await queue;
        }

        let fullResponse = r.fullResponse || '';
        if ((r.e2e || pending.e2eEncrypted) && r.encryptedResponse) {
          const aesKey = this.requesterJobKeys.get(r.jobId);
          if (!aesKey) {
            throw new Error(`Chiave E2E mancante per branch ${r.subtaskId}.`);
          }
          const dec = await decryptJsonPayload<{ fullResponse: string }>(
            aesKey,
            r.jobId,
            r.encryptedResponse
          );
          fullResponse = dec.fullResponse || '';
        }

        finalResults.push({
          subtaskId: r.subtaskId,
          microtaskHash:
            r.microtaskHash ||
            pending.subtaskMap.get(r.subtaskId)?.input.microtaskHash,
          label: r.label,
          jobId: r.jobId,
          workerNodeId: r.workerNodeId,
          workerName: r.workerName,
          workerTier: r.workerTier,
          model: r.model,
          fullResponse,
          settlement: r.settlement,
        });
      }

      if (
        finalResults.length > 0 &&
        finalResults.every((r) => !hasUsableCodeOrText(r.fullResponse))
      ) {
        throw new Error('Tutti i branch dello Swarm hanno restituito risposte vuote.');
      }

      pending.resolve({
        swarmId,
        taskHash:
          typeof msg.taskHash === 'string' ? msg.taskHash : pending.taskHash,
        results: finalResults,
        totalComputeUnits: Number(msg.totalComputeUnits || 0),
        totalCreditsTransferred: Number(msg.totalCreditsTransferred || 0),
        requesterBalanceAfter:
          typeof msg.requesterBalanceAfter === 'number'
            ? msg.requesterBalanceAfter
            : undefined,
        e2eEncrypted: pending.e2eEncrypted,
      });
    } catch (err) {
      pending.reject(
        err instanceof Error
          ? err
          : new Error('Errore nella decifratura E2E dello Swarm.')
      );
    } finally {
      for (const jobId of pending.assignedJobIds) {
        this.cleanupRequesterJob(jobId);
      }
    }
  }

  private async handleIncomingWorkerTask(msg: Record<string, unknown>) {
    const jobId = String(msg.jobId || '');
    const model = String(msg.model || '');
    const isE2e = msg.e2e === true;
    if (!jobId || !model) return;
    if (!this.claimWorkerJobId(jobId)) {
      this.sendJson({
        type: 'worker-task-error',
        jobId,
        error: 'Replay bloccato: jobId già eseguito da questo worker.',
      });
      return;
    }

    if (
      !this.capabilities.isSharing ||
      !this.capabilities.ollamaRunning ||
      this.capabilities.localTrainingActive ||
      this.activeWorkerTrainingJobs.size > 0 ||
      this.pendingWorkerTrainingAssignments.size > 0
    ) {
      this.sendJson({
        type: 'worker-task-error',
        jobId,
        error: 'Worker non disponibile o GPU impegnata in training.',
      });
      return;
    }

    let prompt = String(msg.prompt || '');
    let language: Language = msg.language === 'en' ? 'en' : 'it';
    let systemOverride =
      typeof msg.systemOverride === 'string' ? msg.systemOverride : undefined;
    let temperature =
      typeof msg.temperature === 'number' ? msg.temperature : undefined;
    let maxTokens = typeof msg.maxTokens === 'number' ? msg.maxTokens : undefined;
    let numCtx = typeof msg.numCtx === 'number' ? msg.numCtx : undefined;
    let repeatPenalty =
      typeof msg.repeatPenalty === 'number' ? msg.repeatPenalty : undefined;
    let repeatLastN =
      typeof msg.repeatLastN === 'number' ? msg.repeatLastN : undefined;
    let jsonSchema =
      msg.jsonSchema && typeof msg.jsonSchema === 'object' && !Array.isArray(msg.jsonSchema)
        ? (msg.jsonSchema as Record<string, unknown>)
        : undefined;
    let images = Array.isArray(msg.images)
      ? msg.images.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : undefined;

    if (isE2e) {
      if (
        !this.workerE2eKeyPair ||
        typeof msg.requesterE2ePublicKey !== 'string' ||
        !msg.encryptedPayload
      ) {
        this.sendJson({
          type: 'worker-task-error',
          jobId,
          error: 'Chiave o payload E2E mancante sul worker.',
        });
        return;
      }

      try {
        const aesKey = await deriveJobAesKey(
          this.workerE2eKeyPair.privateKey,
          msg.requesterE2ePublicKey,
          jobId
        );
        const decrypted = await decryptJsonPayload<SealedTaskPayload>(
          aesKey,
          jobId,
          msg.encryptedPayload as EncryptedEnvelope
        );
        prompt = decrypted.prompt || '';
        language = decrypted.language === 'en' ? 'en' : 'it';
        systemOverride = decrypted.systemOverride;
        temperature = decrypted.temperature;
        maxTokens = decrypted.maxTokens;
        numCtx = decrypted.numCtx;
        repeatPenalty = decrypted.repeatPenalty;
        repeatLastN = decrypted.repeatLastN;
        jsonSchema = decrypted.jsonSchema;
        images = Array.isArray(decrypted.images)
          ? decrypted.images.filter((item): item is string => typeof item === 'string' && item.length > 0)
          : undefined;

        this.workerJobKeys.set(jobId, aesKey);
        this.workerSendQueues.set(jobId, Promise.resolve());
      } catch (err) {
        this.sendJson({
          type: 'worker-task-error',
          jobId,
          error:
            err instanceof Error
              ? `Decifratura E2E fallita: ${err.message}`
              : 'Decifratura E2E fallita sul worker.',
        });
        return;
      }
    }

    if (!prompt.trim()) {
      this.workerJobKeys.delete(jobId);
      this.workerSendQueues.delete(jobId);
      return;
    }

    this.activeWorkerJobs.add(jobId);
    this.handlers?.onWorkerJobsCountChange?.(this.activeWorkerJobs.size);
    const workerHeartbeatTimer = setInterval(() => {
      if (this.activeWorkerJobs.has(jobId)) {
        this.sendJson({ type: 'worker-task-heartbeat', jobId });
      }
    }, 15_000);

    try {
      const result = await executeWorkerTask({
        jobId,
        model,
        prompt,
        ollamaUrl: this.capabilities.ollamaUrl,
        engineApiKey: this.capabilities.engineApiKey,
        language,
        systemOverride,
        temperature,
        maxTokens,
        numCtx,
        repeatPenalty,
        repeatLastN,
        jsonSchema,
        images,
        onChunk: (chunk) => {
          // Modalita' Web Preview: i chunk arrivano dal callback invece che dall'evento Tauri
          this.forwardWorkerChunk(chunk);
        },
      });

      const sendQueue = this.workerSendQueues.get(jobId);
      if (sendQueue) {
        await sendQueue;
      }

      const aesKey = this.workerJobKeys.get(jobId);
      if (isE2e && aesKey) {
        const encryptedResponse = await encryptJsonPayload(aesKey, jobId, {
          fullResponse: result.fullResponse,
        });
        this.sendJson({
          type: 'worker-task-complete',
          jobId: result.jobId,
          e2e: true,
          encryptedResponse,
          tokensGenerated: result.tokensGenerated,
          durationMs: result.durationMs,
          model: result.model,
        });
      } else {
        this.sendJson({
          type: 'worker-task-complete',
          jobId: result.jobId,
          fullResponse: result.fullResponse,
          tokensGenerated: result.tokensGenerated,
          durationMs: result.durationMs,
          model: result.model,
        });
      }
      this.handlers?.onWorkerJobSettled?.();
    } catch (err) {
      this.sendJson({
        type: 'worker-task-error',
        jobId,
        error: formatWorkerError(err, 'Errore esecuzione worker Ollama.'),
      });
    } finally {
      clearInterval(workerHeartbeatTimer);
      this.activeWorkerJobs.delete(jobId);
      this.workerJobKeys.delete(jobId);
      this.workerSendQueues.delete(jobId);
      this.handlers?.onWorkerJobsCountChange?.(this.activeWorkerJobs.size);
    }
  }

  private async handleTrainingAssigned(msg: Record<string, unknown>) {
    const reqId = String(msg.requestId || '');
    const pending = this.pendingTrainingRequests.get(reqId);
    if (!pending) return;

    const jobId = String(msg.jobId || '');
    const peerPub = typeof msg.workerE2ePublicKey === 'string' ? msg.workerE2ePublicKey : '';
    if (!jobId || !peerPub) {
      this.pendingTrainingRequests.delete(reqId);
      pending.reject(new Error('Chiave E2E worker mancante per training-assigned.'));
      return;
    }

    try {
      const aesKey = await deriveJobAesKey(pending.e2eKeyPair.privateKey, peerPub, jobId);
      pending.assignedJobId = jobId;
      pending.aesKey = aesKey;
      this.trainingJobToRequestId.set(jobId, reqId);
      this.requesterJobKeys.set(jobId, aesKey);
      this.requesterDecryptQueues.set(jobId, Promise.resolve());

      pending.onAssigned?.({
        jobId,
        workerName: String(msg.workerName || 'GPU Worker'),
        workerTier: (String(msg.workerTier || 'A') as NodeTier),
        trainingVramGb: Number(msg.trainingVramGb || 0),
      });

      const encryptedPayload = await encryptJsonPayload(aesKey, jobId, pending.sealedPayload);
      this.sendJson({
        type: 'training-payload',
        jobId,
        encryptedPayload,
      });
    } catch (err) {
      this.pendingTrainingRequests.delete(reqId);
      this.cleanupRequesterJob(jobId);
      pending.reject(
        err instanceof Error ? err : new Error('Errore cifratura payload training E2E.')
      );
    }
  }

  private handleTrainingProgress(msg: Record<string, unknown>) {
    const jobId = String(msg.jobId || '');
    const reqId =
      String(msg.requestId || '') || (jobId ? this.trainingJobToRequestId.get(jobId) || '' : '');
    const pending = reqId ? this.pendingTrainingRequests.get(reqId) : undefined;
    if (!pending) return;

    if (msg.encryptedProgress && pending.aesKey && jobId) {
      const prev = this.requesterDecryptQueues.get(jobId) || Promise.resolve();
      const next = prev.then(async () => {
        try {
          const ev = await decryptJsonPayload<TrainingProgressEvent>(
            pending.aesKey!,
            jobId,
            msg.encryptedProgress as EncryptedEnvelope
          );
          pending.onProgress?.({ ...ev, jobId });
        } catch {
          // ignore malformed progress frame
        }
      });
      this.requesterDecryptQueues.set(jobId, next);
      return;
    }

    pending.onProgress?.({
      jobId,
      phase: typeof msg.phase === 'string' ? msg.phase : 'training',
      epoch: typeof msg.epoch === 'number' ? msg.epoch : undefined,
      totalEpochs: typeof msg.totalEpochs === 'number' ? msg.totalEpochs : undefined,
      step: typeof msg.step === 'number' ? msg.step : undefined,
      totalSteps: typeof msg.totalSteps === 'number' ? msg.totalSteps : undefined,
      loss: typeof msg.loss === 'number' ? msg.loss : undefined,
    });
  }

  private handleTrainingArtifactChunk(msg: Record<string, unknown>) {
    const jobId = String(msg.jobId || '');
    const reqId =
      String(msg.requestId || '') || (jobId ? this.trainingJobToRequestId.get(jobId) || '' : '');
    const pending = reqId ? this.pendingTrainingRequests.get(reqId) : undefined;
    if (!pending || !pending.aesKey || !msg.encryptedChunk || !jobId) return;

    const prev = this.requesterDecryptQueues.get(jobId) || Promise.resolve();
    const next = prev.then(async () => {
      const chunk = await decryptJsonPayload<{
        index: number;
        total: number;
        dataB64: string;
        archiveSha256?: string;
      }>(
        pending.aesKey!,
        jobId,
        msg.encryptedChunk as EncryptedEnvelope
      );
      if (typeof chunk.total === 'number' && chunk.total > 0) {
        pending.expectedChunksTotal = chunk.total;
      }
      if (typeof chunk.archiveSha256 === 'string' && chunk.archiveSha256.trim()) {
        pending.archiveSha256 = chunk.archiveSha256.trim();
      }
      pending.chunksB64[chunk.index] = chunk.dataB64;
    });
    this.requesterDecryptQueues.set(jobId, next);
  }

  private async handleTrainingComplete(msg: Record<string, unknown>) {
    const jobId = String(msg.jobId || '');
    const reqId =
      String(msg.requestId || '') || (jobId ? this.trainingJobToRequestId.get(jobId) || '' : '');
    const pending = reqId ? this.pendingTrainingRequests.get(reqId) : undefined;
    if (!pending) return;

    try {
      const q = jobId ? this.requesterDecryptQueues.get(jobId) : undefined;
      if (q) await q;
      this.pendingTrainingRequests.delete(reqId);
      if (jobId) {
        this.trainingJobToRequestId.delete(jobId);
        this.cleanupRequesterJob(jobId);
      }

      if (typeof pending.expectedChunksTotal === 'number' && pending.expectedChunksTotal > 0) {
        for (let idx = 0; idx < pending.expectedChunksTotal; idx += 1) {
          if (typeof pending.chunksB64[idx] !== 'string') {
            throw new Error(
              `Trasferimento archivio LoRA incompleto: chunk ${idx + 1}/${pending.expectedChunksTotal} mancante.`
            );
          }
        }
      }

      pending.resolve({
        jobId,
        chunksB64: pending.chunksB64.filter((c) => typeof c === 'string'),
        archiveBytes: Number(msg.archiveBytes || 0),
        archiveSha256: pending.archiveSha256,
        datasetSha256: pending.datasetSha256,
        samplesCount: Number(msg.samplesCount || 0),
        finalLoss: typeof msg.finalLoss === 'number' ? msg.finalLoss : null,
        settlement: (msg.settlement as TaskSettlement | undefined) ?? null,
      });
    } catch (err) {
      this.pendingTrainingRequests.delete(reqId);
      if (jobId) {
        this.trainingJobToRequestId.delete(jobId);
        this.cleanupRequesterJob(jobId);
      }
      pending.reject(
        err instanceof Error ? err : new Error('Errore ricezione adattatore LoRA E2E.')
      );
    }
  }

  private async handleIncomingWorkerTrainingAssign(msg: Record<string, unknown>) {
    const jobId = String(msg.jobId || '');
    if (!jobId) return;
    if (!this.claimWorkerJobId(jobId)) {
      this.sendJson({
        type: 'worker-training-error',
        jobId,
        error: 'Replay bloccato: training jobId già processato da questo worker.',
      });
      return;
    }
    if (
      this.capabilities.localTrainingActive ||
      this.activeWorkerJobs.size > 0 ||
      this.activeWorkerTrainingJobs.size > 0 ||
      this.pendingWorkerTrainingAssignments.size > 0
    ) {
      this.sendJson({
        type: 'worker-training-error',
        jobId,
        error: 'GPU worker desktop già impegnata su un job attivo.',
      });
      return;
    }
    if (
      !this.capabilities.allowRemoteTraining ||
      !this.capabilities.trainingCapable ||
      !this.workerE2eKeyPair ||
      !msg.requesterE2ePublicKey
    ) {
      this.sendJson({
        type: 'worker-training-error',
        jobId,
        error: 'Worker desktop non abilitato al training remoto.',
      });
      return;
    }

    try {
      const aesKey = await deriveJobAesKey(
        this.workerE2eKeyPair.privateKey,
        String(msg.requesterE2ePublicKey),
        jobId
      );
      this.pendingWorkerTrainingAssignments.set(jobId, {
        aesKey,
        baseModelHf: String(msg.baseModelHf || ''),
      });
    } catch (err) {
      this.sendJson({
        type: 'worker-training-error',
        jobId,
        error: formatWorkerError(err, 'Errore handshake E2E training.'),
      });
    }
  }

  private async handleIncomingWorkerTrainingPayload(msg: Record<string, unknown>) {
    const jobId = String(msg.jobId || '');
    const assignment = this.pendingWorkerTrainingAssignments.get(jobId);
    this.pendingWorkerTrainingAssignments.delete(jobId);
    if (!assignment || !msg.encryptedPayload) return;

    if (this.activeWorkerJobs.size > 0 || this.activeWorkerTrainingJobs.size > 0) {
      this.sendJson({
        type: 'worker-training-error',
        jobId,
        error: 'GPU worker impegnata su un altro job attivo.',
      });
      return;
    }

    this.activeWorkerTrainingJobs.add(jobId);
    let progressChain = Promise.resolve();
    let unlisten: () => void = () => {};

    try {
      const payload = await decryptJsonPayload<{
        baseModelHf: string;
        method: string;
        epochs?: number;
        loraRank?: number;
        learningRate?: number;
        maxSeqLen?: number;
        datasetJsonl: string;
        datasetSha256?: string;
        hfToken?: string;
      }>(assignment.aesKey, jobId, msg.encryptedPayload as EncryptedEnvelope);

      unlisten = await subscribeTrainerEvents({
        onWorkerProgress: (ev) => {
          if (ev.jobId && ev.jobId !== jobId) return;
          progressChain = progressChain
            .then(async () => {
              const enc = await encryptJsonPayload(assignment.aesKey, jobId, ev);
              this.sendJson({
                type: 'worker-training-progress',
                jobId,
                phase: ev.phase,
                epoch: ev.epoch,
                totalEpochs: ev.totalEpochs,
                step: ev.step,
                totalSteps: ev.totalSteps,
                loss: ev.loss,
                encryptedProgress: enc,
              });
            })
            .catch(() => {});
        },
      });

      const res = await executeWorkerTrainingJob({
        jobId,
        baseModelHf: String(payload.baseModelHf || assignment.baseModelHf),
        method: String(payload.method || 'qlora'),
        epochs: Number(payload.epochs || 2),
        loraRank: Number(payload.loraRank || 16),
        learningRate: Number(payload.learningRate || 2e-4),
        maxSeqLen: Number(payload.maxSeqLen || 1024),
        datasetJsonl: String(payload.datasetJsonl || ''),
        hfToken: payload.hfToken,
        expectedDatasetSha256: payload.datasetSha256,
      });

      await progressChain;

      for (let i = 0; i < res.chunks.length; i += 1) {
        if (!this.activeWorkerTrainingJobs.has(jobId)) break;
        const encryptedChunk = await encryptJsonPayload(assignment.aesKey, jobId, {
          index: i,
          total: res.chunks.length,
          dataB64: res.chunks[i],
          ...(i === 0 && res.archiveSha256 ? { archiveSha256: res.archiveSha256 } : {}),
        });
        this.sendJson({
          type: 'worker-training-artifact-chunk',
          jobId,
          encryptedChunk,
        });
      }

      if (this.activeWorkerTrainingJobs.has(jobId)) {
        this.sendJson({
          type: 'worker-training-complete',
          jobId,
          archiveBytes: res.archiveBytes,
          samplesCount: res.samplesCount,
          finalLoss: res.finalLoss ?? null,
        });
        this.handlers?.onWorkerJobSettled?.();
      }
    } catch (err) {
      if (this.activeWorkerTrainingJobs.has(jobId)) {
        this.sendJson({
          type: 'worker-training-error',
          jobId,
          error: formatWorkerError(err, 'Errore training remoto sul worker.'),
        });
      }
    } finally {
      unlisten();
      this.activeWorkerTrainingJobs.delete(jobId);
    }
  }
}

export const syndNetworkClient = new SyndNetworkClient();

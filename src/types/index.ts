// Tipi principali dell'applicazione Syndicate AI

export type Language = 'it' | 'en';

export type ThemeMode = 'dark' | 'light';

export type NodeTier = 'S' | 'A' | 'B' | 'C';

export type RoutingMode = 'local' | 'auto' | 'network' | 'swarm';

export interface OllamaLoadedModelInfo {
  name: string;
  sizeBytes: number;
  vramBytes: number;
  vramPercent: number;
  contextLength?: number;
}

export interface OllamaStatus {
  running: boolean;
  version: string | null;
  endpoint: string;
  error: string | null;
  loadedModels?: OllamaLoadedModelInfo[];
  cpuOffloadActive?: boolean;
  backend?: 'ollama' | 'openai' | 'vllm' | 'sglang' | string;
}

export interface OllamaInstallProgress {
  stage: string;
  completedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface OllamaModel {
  name: string;
  size: number;
  modifiedAt: string | null;
  family: string | null;
  parameterSize: string | null;
}

export interface OllamaStreamPayload {
  token: string;
  done: boolean;
  model: string;
}

export interface HardwareSpecs {
  cpuModel: string;
  cpuCores: number;
  ramGb: number;
  gpuName: string | null;
  gpuVramGb: number;
  gpuCount?: number;
  measuredCpuGflops: number;
  measuredRamBwGbs?: number;
  estimatedGpuTflops: number;
  estimatedTotalTflops: number;
  os: string;
  nodeLabel: string;
}

export interface EngineRecommendation {
  modelId: string;
  displayName: string;
  rationaleIt: string;
  rationaleEn: string;
  estimatedSizeGb: number;
  estimatedSizeLabel: string;
  tierProfile: 'pro' | 'performance' | 'balanced' | 'light' | string;
  isProNode: boolean;
  isAppleSilicon: boolean;
  hardwareSummary: string;
  estimatedTokPerSec?: number;
}

export interface EngineInstallProgress {
  modelId: string;
  status: string;
  completedBytes: number;
  totalBytes: number;
  percent: number;
  speedMbps: number;
  done: boolean;
}

export interface EngineInstallResult {
  modelId: string;
  displayName: string;
  success: boolean;
  message: string;
}

export interface SharingStatus {
  isSharing: boolean;
  nodeId: string | null;
  tier: NodeTier | null;
  credits: number;
  serverUrl: string;
  message: string;
  authToken?: string | null;
}

export interface HeartbeatPayload {
  nodeId: string;
  tier: NodeTier;
  credits: number;
  creditsTimeForCompute?: number;
  creditsEarnedFromCompute?: number;
  creditsSpentOnCompute?: number;
  earnedThisTick: number;
  isSharing: boolean;
  onlineNodes: number;
  sharingNodes: number;
  readyWorkerNodes?: number;
  readyTrainingNodes?: number;
  activeRemoteJobs?: number;
  liveCpuCores: number;
  liveRamGb: number;
  liveVramGb: number;
  liveMeasuredCpuGflops: number;
  liveEstimatedTflops: number;
  sharingCpuCores: number;
  sharingRamGb: number;
  sharingVramGb: number;
  sharingMeasuredCpuGflops: number;
  sharingEstimatedTflops: number;
  lastHeartbeat: number;
}

export interface NetworkModelInfo {
  name: string;
  workerCount: number;
  maxTier: NodeTier;
  totalTflops: number;
}

export interface TaskSettlement {
  jobId: string;
  sessionId?: string | null;
  requesterNodeId: string;
  workerNodeId: string;
  workerName: string;
  workerTier: NodeTier;
  workerTierFactor?: number;
  model: string;
  phase: 'draft' | 'audit' | 'refine' | string;
  workerTflops: number;
  durationSec: number;
  tokensGenerated: number;
  computeUnits: number;
  creditsTransferred: number;
  receiptHash?: string;
  contributionKind?: string | null;
  capabilityUpliftCredits?: number;
  acceptedContribution?: boolean;
  acceptedBonusCredits?: number;
  acceptedAt?: number | null;
  requesterBalanceAfter?: number;
  workerBalanceAfter?: number;
  createdAt: number;
}

export interface NodeContributionSummary {
  workerNodeId: string;
  workerName: string;
  workerTier: NodeTier;
  workerTflops: number;
  durationSec: number;
  computeUnits: number;
  creditsTransferred: number;
  sharePercent: number;
  passes: number;
}

export interface LeaderboardEntry {
  nodeId: string;
  name: string;
  cpuModel: string | null;
  cpuCores: number | null;
  ramGb: number;
  gpuName: string | null;
  gpuVramGb: number;
  gpuCount?: number;
  workerBackend?: string;
  maxConcurrentJobs?: number;
  measuredCpuGflops: number;
  estimatedTflops: number;
  measuredTokPerSec?: number;
  tier: NodeTier;
  credits: number;
  creditsTimeForCompute?: number;
  creditsEarnedFromCompute?: number;
  creditsSpentOnCompute?: number;
  isSharing: boolean;
  isOnline: boolean;
  verifiedIdentity?: boolean;
  e2eReady?: boolean;
  workerReady?: boolean;
  trainingReady?: boolean;
  trainingBackends?: string[];
  trainingVramGb?: number;
  busyTraining?: boolean;
  models?: string[];
  offloadModels?: string[];
  maxParamsFast?: number;
  maxParamsUsable?: number;
  memoryOffloadCapable?: boolean;
  busyJobs?: number;
  lastHeartbeat: number;
  createdAt: number;
}

export interface NetworkStats {
  totalNodes: number;
  onlineNodes: number;
  sharingNodes: number;
  readyWorkerNodes?: number;
  readyTrainingNodes?: number;
  activeRemoteJobs?: number;
  totalSettledTasks?: number;
  totalComputeCreditsSettled?: number;
  totalCredits: number;
  liveCpuCores: number;
  liveRamGb: number;
  liveVramGb: number;
  liveMeasuredCpuGflops: number;
  liveEstimatedTflops: number;
  sharingCpuCores: number;
  sharingRamGb: number;
  sharingVramGb: number;
  sharingMeasuredCpuGflops: number;
  sharingEstimatedTflops: number;
}

export interface CodeBlock {
  id: string;
  language: string;
  code: string;
  filenameHint?: string;
}

export type DeepLoopLevel = 'off' | 'eco' | 'max';

export interface SwarmBranchProgress {
  subtaskId: string;
  microtaskHash?: string;
  label: string;
  scopeSummary?: string;
  workerNodeId: string;
  workerName: string;
  workerTier: NodeTier;
  workerTflops: number;
  model?: string;
  weight?: 'heavy' | 'medium' | 'light';
  status: 'pending' | 'running' | 'reassigned' | 'done' | 'error';
  tokensCount: number;
  reassignedCount?: number;
  durationSec?: number;
  creditsTransferred?: number;
  error?: string;
}

export interface LoopProgress {
  phase: 'planning' | 'draft' | 'audit' | 'refine' | 'swarm' | 'synthesize';
  pass: number;
  maxPasses: number;
  executionMode?: 'local' | 'network' | 'swarm';
  e2eEncrypted?: boolean;
  taskHash?: string;
  blueprintSummary?: string;
  sharedContract?: string;
  assemblyLocalFallback?: boolean;
  workerName?: string;
  workerTier?: NodeTier;
  workerTflops?: number;
  swarmBranches?: SwarmBranchProgress[];
}

export interface LoopSummary {
  enabled: boolean;
  passesUsed: number;
  maxPasses: number;
  earlyExit: boolean;
  durationSec: number;
  auditNotes?: string;
  creditsCost: number;
  executionMode?: 'local' | 'network' | 'hybrid' | 'swarm';
  e2eEncrypted?: boolean;
  taskHash?: string;
  microtasksCount?: number;
  reassembledLocally?: boolean;
  reassignedCount?: number;
  contributions?: NodeContributionSummary[];
  totalComputeUnits?: number;
  swarmBranchesCount?: number;
}

export interface ChatAttachment {
  id: string;
  name: string;
  kind: 'image' | 'text';
  mimeType: string;
  sizeBytes: number;
  base64?: string;
  previewUrl?: string;
  textContent?: string;
  truncated?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model?: string;
  timestamp: number;
  attachments?: ChatAttachment[];
  codeBlocks?: CodeBlock[];
  loopSummary?: LoopSummary;
  isError?: boolean;
}

export type AppWorkspaceMode = 'vibe' | 'agent';

export type AgentPermissionMode = 'semi-auto' | 'full-auto';

export interface ProjectTreeNode {
  name: string;
  path: string;
  relativePath: string;
  isDir: boolean;
  sizeBytes: number;
  lineCount: number;
  children: ProjectTreeNode[];
}

export interface ProjectOverview {
  projectRoot: string;
  projectName: string;
  tree: ProjectTreeNode[];
  totalFiles: number;
  totalLines: number;
  isGitRepo: boolean;
  checkpointSha: string | null;
}

export interface ProjectFileContent {
  path: string;
  relativePath: string;
  content: string;
  sizeBytes: number;
  lineCount: number;
  compressed?: boolean;
  indexedChunks?: number;
  compressedSummary?: string | null;
}

export interface FileWriteResult {
  path: string;
  relativePath: string;
  bytesWritten: number;
  created: boolean;
}

export interface CheckpointResult {
  commitSha: string;
  createdNewCommit: boolean;
}

export interface AgentFileDiff {
  path: string;
  status: 'modified' | 'added' | 'deleted' | string;
  oldContent: string;
  newContent: string;
  unifiedDiff: string;
}

export interface AcceptChangesResult {
  commitSha: string;
  message: string;
  committedFiles: number;
}

export interface CommandOutputResult {
  command: string;
  workingDir: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  success: boolean;
  durationMs: number;
  timestamp: number;
  compressed?: boolean;
  totalBytes?: number;
  shownBytes?: number;
  indexedChunks?: number;
  compressedSummary?: string | null;
}

export interface CompressedOutput {
  compressed: boolean;
  summary: string;
  pointer: string;
  totalBytes: number;
  shownBytes: number;
  indexedChunks: number;
  source: string;
  sessionId: string;
  indexed: boolean;
}

export interface ContextSearchHit {
  chunkId: string;
  source: string;
  sessionId: string;
  category: string;
  startLine: number;
  endLine: number;
  snippet: string;
  score: number;
}

export interface ContextStats {
  totalIndexedBytes: number;
  chunkCount: number;
  entryCount: number;
  indexDiskBytes: number;
  indexPath: string;
  sources: string[];
}

export interface ContextIndexBadgeInfo {
  totalBytes: number;
  shownBytes: number;
  indexedChunks: number;
  source: string;
}

export interface MainFileSnippet {
  path: string;
  content: string;
  truncated: boolean;
}

export interface ProjectContextPayload {
  projectRoot: string;
  projectName: string;
  fileCount: number;
  totalLines: number;
  treeText: string;
  mainFiles: MainFileSnippet[];
  recentCommits: string[];
  recentLogTail: string | null;
  logLinesCount: number;
  projectRules?: string | null;
  promptContext: string;
}

export interface CodeSearchMatch {
  path: string;
  lineNumber: number;
  lineText: string;
  query: string;
}

export type FileTaskProfileKind =
  | 'heavy_generation'
  | 'test_generation'
  | 'lint_check'
  | 'doc_metadata';

export interface AgentPlannedFileChange {
  path: string;
  action: 'modify' | 'create' | 'delete';
  summary: string;
  dependsOn?: string[];
  taskProfileKind?: FileTaskProfileKind;
}

/**
 * Tipo di deliverable che l'agente sceglie in autonomia (Task Profile).
 * È un output del ragionamento, non un input indovinato via regex.
 */
export type DeliverableKind =
  | 'source_code'
  | 'web_app'
  | 'document'
  | 'book_pdf'
  | 'spreadsheet'
  | 'presentation'
  | 'dataset'
  | 'image'
  | 'cli'
  | 'library'
  | 'mixed'
  | 'other';

/** Verifica eseguibile su un artefatto prodotto (es. book.pdf non vuoto con header %PDF). */
export interface ArtifactCheck {
  path: string;
  minBytes?: number;
  headerMagic?: string;
  mustContain?: string[];
}

export interface PlannedStepFile {
  path: string;
  action: 'create' | 'modify' | 'delete' | 'reference';
  summary: string;
}

export interface PlannedStep {
  id: string;
  step: string;
  files: PlannedStepFile[];
  commands: string[];
  dependsOn: string[];
  verify: string;
}

export interface DeliverableSpec {
  kind: DeliverableKind;
  primaryArtifact: string;
  format: string;
  description: string;
}

export interface TaskStrategy {
  approach: string;
  toolchain: string[];
  rationale: string;
}

export interface TaskEnvironment {
  runtimes: string[];
  packages: string[];
  installRequired: boolean;
  fallbackPlan: string;
}

/**
 * Task Profile: il modello progetta e dichiara obiettivo, deliverable, strategia,
 * ambiente e criteri di successo. Sostituisce la classificazione a regex.
 */
export interface TaskProfile {
  goal: string;
  deliverable: DeliverableSpec;
  strategy: TaskStrategy;
  environment: TaskEnvironment;
  plan: PlannedStep[];
  successCriteria: string[];
  unknowns: string[];
  commitMessage: string;
}

export interface AgentActionPlan {
  id: string;
  prompt: string;
  rawPrompt?: string;
  externalContext?: string;
  explanation: string;
  files: AgentPlannedFileChange[];
  commands: string[];
  commitMessage?: string;
  clarificationQuestion?: string | null;
  clarificationOptions?: string[];
  status: 'awaiting_confirmation' | 'executing' | 'completed' | 'cancelled' | 'error';
  routedViaNetwork?: boolean;
  creditsCost?: number;
  /** Task Profile dichiarato dal modello (discovery-first), presente solo col flag Task Profile. */
  taskProfile?: TaskProfile;
}

export interface AgentTaskStep {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed';
  detail?: string;
}

export interface RuntimeSmokeResult {
  success: boolean;
  durationMs: number;
  checksRun: string[];
  summary: string;
  issues: CpuValidationIssue[];
}

export interface CpuValidationIssue {
  file: string;
  tool: string;
  message: string;
}

export interface CpuValidationResult {
  success: boolean;
  checkedFiles: number;
  threadsUsed: number;
  durationMs: number;
  summary: string;
  issues: CpuValidationIssue[];
}

export interface AgentPendingChange {
  path: string;
  action: 'modify' | 'create' | 'delete';
  status: 'pending' | 'accepted' | 'rejected';
  originalContent: string;
  proposedContent: string;
  summary?: string;
}

export type AgentGuardKind =
  | 'api_contract'
  | 'test_contract'
  | 'symptom_masking'
  | 'content_diff'
  | 'dependency_mutation'
  | 'elision_shrink'
  | 'read_only'
  | 'static_security'
  | 'locked_test';

export interface AgentGuardEvent {
  kind: AgentGuardKind;
  title: string;
  filePath: string;
  detail: string;
  recoveryHint: string;
  occurrences: number;
  timestamp: number;
}

export interface AgentTddMilestone {
  stage: 'generating_red_test' | 'red_confirmed' | 'green_verified' | 'fallback_standard';
  testFilePath: string;
  summary: string;
  timestamp: number;
}

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  attachments?: ChatAttachment[];
  model?: string;
  plan?: AgentActionPlan;
  commandResult?: CommandOutputResult;
  contextIndexInfo?: ContextIndexBadgeInfo;
  guardEvent?: AgentGuardEvent;
  guardPlanId?: string;
  tddMilestone?: AgentTddMilestone;
  isError?: boolean;
}

export interface ExternalLinkContent {
  url: string;
  resolvedUrl: string;
  kind: string;
  title: string;
  content: string;
  truncated: boolean;
  ok: boolean;
  error?: string | null;
  totalBytes?: number;
  indexedChunks?: number;
}

export interface ActiveNetworkJob {
  jobId: string;
  requesterNodeId: string;
  workerNodeId: string;
  workerName: string;
  workerTier: NodeTier;
  model: string;
  phase: string;
  swarmId?: string | null;
  subtaskId?: string | null;
  subtaskLabel?: string | null;
  state?: string;
  startedAt: number;
  lastChunkAt?: number | null;
  chunksReceived: number;
  charsReceived: number;
  e2e?: boolean;
}

export interface RagIndexStatus {
  indexedFiles: number;
  totalChunks: number;
  embeddingModel?: string | null;
  semanticEnabled: boolean;
  recommendedModel: string;
  lastIndexedAtMs: number;
  indexPath: string;
}

export interface RagQueryHit {
  path: string;
  startLine: number;
  endLine: number;
  content: string;
  score: number;
  matchedBy: string;
}

export interface RagSearchResponse {
  hits: RagQueryHit[];
  totalChars: number;
  usedSemantic: boolean;
  embeddingModel?: string | null;
}

export interface RagIndexProgress {
  processedFiles: number;
  totalFiles: number;
  totalChunks: number;
  semanticEnabled: boolean;
}

export type TrainingTargetMode = 'local' | 'remote';
export type TrainingMethod = 'qlora' | 'lora';

export interface TrainerEnvironmentStatus {
  pythonFound: boolean;
  pythonVersion: string;
  pythonExecutable: string;
  venvActive: boolean;
  torchAvailable: boolean;
  cudaAvailable: boolean;
  mpsAvailable: boolean;
  bitsandbytesAvailable: boolean;
  peftAvailable: boolean;
  transformersAvailable: boolean;
  trlAvailable: boolean;
  datasetsAvailable: boolean;
  gpuVramGb: number;
  readyForLora: boolean;
  readyForQlora: boolean;
  trainingBackends: string[];
}

export interface DatasetExampleInput {
  instruction?: string;
  input?: string;
  output?: string;
  prompt?: string;
  completion?: string;
  messages?: Array<{ role: string; content: string }>;
  source?: string;
}

export interface DatasetStats {
  totalExamples: number;
  datasetPath: string;
  lastUpdatedMs: number;
  samplePreviews: string[];
}

export interface TrainingJobConfig {
  jobId?: string;
  baseModelHf: string;
  ollamaModelName: string;
  method: TrainingMethod;
  epochs: number;
  loraRank: number;
  learningRate: number;
  maxSeqLen: number;
  datasetPath?: string;
  datasetJsonl?: string;
  hfToken?: string;
  allowAnyModel?: boolean;
  dryRun?: boolean;
}

export interface TrainingProgressEvent {
  jobId?: string;
  phase: string;
  epoch?: number;
  totalEpochs?: number;
  step?: number;
  totalSteps?: number;
  loss?: number;
  etaSec?: number;
  message?: string;
}

export interface TrainingLocalResult {
  jobId: string;
  adapterDir: string;
  archivePath: string;
  archiveBytes: number;
  mergedDir?: string | null;
  ollamaModel?: string | null;
  samplesCount: number;
  finalLoss?: number | null;
}

export interface SavedLoraAdapter {
  name: string;
  adapterDir: string;
  baseModelHf?: string | null;
  method?: string | null;
  createdAtMs: number;
  sizeBytes: number;
  hasMergedHf: boolean;
}

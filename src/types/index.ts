// Tipi principali dell'applicazione Synd AI

export type Language = 'it' | 'en';

export type NodeTier = 'S' | 'A' | 'B' | 'C';

export interface OllamaStatus {
  running: boolean;
  version: string | null;
  endpoint: string;
  error: string | null;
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
  os: string;
  nodeLabel: string;
}

export interface SharingStatus {
  isSharing: boolean;
  nodeId: string | null;
  tier: NodeTier | null;
  credits: number;
  serverUrl: string;
  message: string;
}

export interface HeartbeatPayload {
  nodeId: string;
  tier: NodeTier;
  credits: number;
  earnedThisTick: number;
  isSharing: boolean;
  onlineNodes: number;
  sharingNodes: number;
  liveCpuCores: number;
  liveRamGb: number;
  liveVramGb: number;
  liveEstimatedTflops: number;
  sharingCpuCores: number;
  sharingRamGb: number;
  sharingVramGb: number;
  sharingEstimatedTflops: number;
  lastHeartbeat: number;
}

export interface LeaderboardEntry {
  nodeId: string;
  name: string;
  cpuModel: string | null;
  cpuCores: number | null;
  ramGb: number;
  gpuName: string | null;
  gpuVramGb: number;
  tier: NodeTier;
  credits: number;
  isSharing: boolean;
  isOnline: boolean;
  lastHeartbeat: number;
  createdAt: number;
}

export interface NetworkStats {
  totalNodes: number;
  onlineNodes: number;
  sharingNodes: number;
  totalCredits: number;
  liveCpuCores: number;
  liveRamGb: number;
  liveVramGb: number;
  liveEstimatedTflops: number;
  sharingCpuCores: number;
  sharingRamGb: number;
  sharingVramGb: number;
  sharingEstimatedTflops: number;
}

export interface CodeBlock {
  id: string;
  language: string;
  code: string;
  filenameHint?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model?: string;
  timestamp: number;
  codeBlocks?: CodeBlock[];
  isError?: boolean;
}


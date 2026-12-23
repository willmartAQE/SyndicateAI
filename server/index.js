const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');
const { WebSocketServer } = require('ws');

// Configurazione host/porta, CORS e soglie temporali (in millisecondi)
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT) || 3001;
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const MAX_BODY_SIZE = process.env.MAX_BODY_SIZE || '2mb';
const BENCHMARK_ADMIN_TOKEN = String(process.env.SYND_BENCHMARK_ADMIN_TOKEN || '').trim();
const BENCHMARK_ADMIN_ENABLED = Buffer.byteLength(BENCHMARK_ADMIN_TOKEN, 'utf8') >= 32;
const ONLINE_THRESHOLD_MS = 15_000; // Un nodo e' considerato online se ha inviato ping negli ultimi 15s
const MAX_CREDIT_DELTA_SEC = 15; // Limite massimo per singolo tick heartbeat per evitare salti anomali
const WELCOME_BONUS_CREDITS = 20; // Crediti SYND di benvenuto per ogni nuova macchina registrata
const TIER_TASK_FACTOR = {
  S: 0.5,
  A: 0.3,
  B: 0.1,
  C: 0.05,
}; // Tier Factor (TF, crediti/secondo) del nodo che ESEGUE il lavoro (10x rispetto al rate/sec idle)
function getTaskFactorForTier(tier) {
  return TIER_TASK_FACTOR[String(tier || 'C').toUpperCase()] ?? TIER_TASK_FACTOR.C;
}
const TIER_CREDITS_PER_MINUTE = {
  S: 3.0,
  A: 1.8,
  B: 0.6,
  C: 0.3,
}; // Time-for-Compute passivo in Sharing Mode (SYND/min)
function getCreditsPerMinuteForTier(tier) {
  return TIER_CREDITS_PER_MINUTE[String(tier || 'C').toUpperCase()] ?? TIER_CREDITS_PER_MINUTE.C;
}
const WS_PING_INTERVAL_MS = 25_000; // Keepalive WS per reverse proxy (Cloudflare/Nginx/Railway)
const AUTH_TIMESTAMP_WINDOW_MS = 300_000; // Finestra replay +/- 5 min per firme /register
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_PER_MIN = 30;

// Regole Task Routing distribuito & settlement diretto P2P (TF del worker * secondi)
const MIN_TASK_COST = 0.0001; // Costo minimo per task remoto completato
const MIN_CREDITS_TO_ROUTE = 0.0001; // Saldo minimo richiesto per inviare un task sulla rete
const MIN_NODE_TFLOPS = 0.1; // Soglia minima per dare peso anche a nodi solo CPU
const PAYLOAD_TIMEOUT_MS = 15_000; // Finestra per ricevere il payload sigillato E2E dopo l'allocazione
const JOB_TIMEOUT_MS = 120_000; // Timeout di inattivita' senza nuovi chunk/completamento (120s)
const JOB_MAX_DURATION_MS = 360_000; // Durata massima assoluta di un job attivo in streaming (6 min)
const MIN_TRAINING_CREDITS_TO_ROUTE = 2.0;
const TRAINING_INACTIVITY_TIMEOUT_MS = 600_000; // 10 min senza progress event
const TRAINING_MAX_DURATION_MS = 1_800_000; // 30 min cap assoluto
const ALLOWED_REMOTE_TRAINING_PREFIXES = [
  'Qwen/Qwen2.5',
  'Qwen/Qwen3',
  'meta-llama/Llama-3',
  'mistralai/',
  'google/gemma',
  'deepseek-ai/',
  'codellama/',
  'bigcode/',
];
const TIER_RANK = { S: 4, A: 3, B: 2, C: 1 };

// Inizializzazione database SQLite locale (DB_PATH opzionale per test isolati)
const dbPath = process.env.DB_PATH || path.join(__dirname, 'db.sqlite');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

// Creazione tabella nodi se non esiste
db.exec(`
  CREATE TABLE IF NOT EXISTS nodes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cpu_model TEXT,
    cpu_cores INTEGER,
    ram_gb REAL NOT NULL,
    gpu_name TEXT,
    gpu_vram_gb REAL NOT NULL DEFAULT 0,
    measured_cpu_gflops REAL NOT NULL DEFAULT 0,
    estimated_tflops REAL NOT NULL DEFAULT 0,
    tier TEXT NOT NULL,
    credits REAL NOT NULL DEFAULT 0,
    is_sharing INTEGER NOT NULL DEFAULT 0,
    last_heartbeat INTEGER NOT NULL,
    last_credit_at INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_nodes_credits ON nodes(credits DESC);
  CREATE INDEX IF NOT EXISTS idx_nodes_heartbeat ON nodes(last_heartbeat DESC);

  CREATE TABLE IF NOT EXISTS task_settlements (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    requester_node_id TEXT NOT NULL,
    worker_node_id TEXT NOT NULL,
    worker_name TEXT NOT NULL,
    worker_tier TEXT NOT NULL,
    model TEXT NOT NULL,
    phase TEXT NOT NULL DEFAULT 'draft',
    worker_tflops REAL NOT NULL,
    duration_sec REAL NOT NULL,
    tokens_generated INTEGER NOT NULL DEFAULT 0,
    compute_units REAL NOT NULL,
    credits_transferred REAL NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_settlements_created ON task_settlements(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_settlements_requester ON task_settlements(requester_node_id);
  CREATE INDEX IF NOT EXISTS idx_settlements_worker ON task_settlements(worker_node_id);

  CREATE TABLE IF NOT EXISTS peer_trust (
    peer_id TEXT PRIMARY KEY,
    score REAL NOT NULL DEFAULT 50,
    success_count INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,
    last_updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_peer_trust_score ON peer_trust(score DESC);
`);

// Migrazione sicura per database esistenti creati prima dell'aggiunta delle metriche calibrate
const existingColumns = new Set(db.prepare('PRAGMA table_info(nodes)').all().map((c) => c.name));
if (!existingColumns.has('measured_cpu_gflops')) {
  db.exec('ALTER TABLE nodes ADD COLUMN measured_cpu_gflops REAL NOT NULL DEFAULT 0;');
}
if (!existingColumns.has('estimated_tflops')) {
  db.exec('ALTER TABLE nodes ADD COLUMN estimated_tflops REAL NOT NULL DEFAULT 0;');
}
if (!existingColumns.has('public_key')) {
  db.exec('ALTER TABLE nodes ADD COLUMN public_key TEXT;');
}
if (!existingColumns.has('auth_token_hash')) {
  db.exec('ALTER TABLE nodes ADD COLUMN auth_token_hash TEXT;');
}
if (!existingColumns.has('measured_tok_s')) {
  db.exec('ALTER TABLE nodes ADD COLUMN measured_tok_s REAL NOT NULL DEFAULT 0;');
}
if (!existingColumns.has('time_for_compute_credits')) {
  db.exec('ALTER TABLE nodes ADD COLUMN time_for_compute_credits REAL NOT NULL DEFAULT 0;');
}
if (!existingColumns.has('gpu_count')) {
  db.exec('ALTER TABLE nodes ADD COLUMN gpu_count INTEGER NOT NULL DEFAULT 1;');
}
if (!existingColumns.has('worker_backend')) {
  db.exec("ALTER TABLE nodes ADD COLUMN worker_backend TEXT NOT NULL DEFAULT 'ollama';");
}
if (!existingColumns.has('max_params_fast')) {
  db.exec('ALTER TABLE nodes ADD COLUMN max_params_fast REAL NOT NULL DEFAULT 0;');
}
if (!existingColumns.has('max_params_usable')) {
  db.exec('ALTER TABLE nodes ADD COLUMN max_params_usable REAL NOT NULL DEFAULT 0;');
}

const settlementColumns = new Set(
  db.prepare('PRAGMA table_info(task_settlements)').all().map((c) => c.name)
);
if (!settlementColumns.has('worker_tier_factor')) {
  db.exec('ALTER TABLE task_settlements ADD COLUMN worker_tier_factor REAL;');
}
if (!settlementColumns.has('receipt_hash')) {
  db.exec('ALTER TABLE task_settlements ADD COLUMN receipt_hash TEXT;');
}
if (!settlementColumns.has('contribution_kind')) {
  db.exec('ALTER TABLE task_settlements ADD COLUMN contribution_kind TEXT;');
}
if (!settlementColumns.has('capability_uplift_credits')) {
  db.exec('ALTER TABLE task_settlements ADD COLUMN capability_uplift_credits REAL NOT NULL DEFAULT 0;');
}
if (!settlementColumns.has('accepted_contribution')) {
  db.exec('ALTER TABLE task_settlements ADD COLUMN accepted_contribution INTEGER NOT NULL DEFAULT 0;');
}
if (!settlementColumns.has('accepted_bonus_credits')) {
  db.exec('ALTER TABLE task_settlements ADD COLUMN accepted_bonus_credits REAL NOT NULL DEFAULT 0;');
}
if (!settlementColumns.has('accepted_at')) {
  db.exec('ALTER TABLE task_settlements ADD COLUMN accepted_at INTEGER;');
}
// Allinea eventuali record storici legacy precedenti alla scala calibrata TF (crediti/s) * secondi
const legacySettlements = db
  .prepare(
    'SELECT id, worker_tier, duration_sec, worker_tier_factor FROM task_settlements WHERE (worker_tier_factor IS NULL OR worker_tier_factor > 0.5) AND COALESCE(capability_uplift_credits, 0) = 0 AND COALESCE(accepted_contribution, 0) = 0'
  )
  .all();
if (legacySettlements.length > 0) {
  const stmtBackfillSettlement = db.prepare(`
    UPDATE task_settlements
    SET worker_tier_factor = @worker_tier_factor,
        compute_units = @compute_units,
        credits_transferred = @credits_transferred
    WHERE id = @id
  `);
  const backfillSettlementsTx = db.transaction((rows) => {
    for (const r of rows) {
      const tf = getTaskFactorForTier(r.worker_tier);
      const dur = Number(r.duration_sec) || 0;
      const units = Number((tf * dur).toFixed(4));
      const credits = Number((tf * dur).toFixed(6));
      stmtBackfillSettlement.run({
        id: r.id,
        worker_tier_factor: tf,
        compute_units: units,
        credits_transferred: credits,
      });
    }
  });
  backfillSettlementsTx(legacySettlements);
}

/**
 * Calcola hash SHA-256 esadecimale del token di sessione nodo.
 */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Verifica una firma ECDSA P-256 (SHA-256, IEEE P1363) contro chiave pubblica SPKI base64.
 */
function verifyEcdsaSignature(publicKeyB64, message, signatureB64) {
  if (
    typeof publicKeyB64 !== 'string' ||
    typeof signatureB64 !== 'string' ||
    !publicKeyB64.trim() ||
    !signatureB64.trim()
  ) {
    return false;
  }
  try {
    const pubDer = Buffer.from(publicKeyB64.trim(), 'base64');
    const sigBuf = Buffer.from(signatureB64.trim(), 'base64');
    const keyObj = crypto.createPublicKey({ key: pubDer, format: 'der', type: 'spki' });
    return crypto.verify(
      'sha256',
      Buffer.from(message, 'utf8'),
      { key: keyObj, dsaEncoding: 'ieee-p1363' },
      sigBuf
    );
  } catch {
    return false;
  }
}

/**
 * Verifica che il richiedente possieda il token valido per i nodi con identità firmata.
 * I nodi legacy senza `public_key` restano compatibili.
 */
function verifyNodeAuth(nodeRow, authToken) {
  if (!nodeRow) return false;
  if (!nodeRow.public_key) return true;
  if (typeof authToken !== 'string' || !authToken.trim() || !nodeRow.auth_token_hash) {
    return false;
  }
  try {
    const providedHash = Buffer.from(hashToken(authToken.trim()), 'hex');
    const storedHash = Buffer.from(nodeRow.auth_token_hash, 'hex');
    if (providedHash.length !== storedHash.length) return false;
    return crypto.timingSafeEqual(providedHash, storedHash);
  } catch {
    return false;
  }
}

function verifyBenchmarkAdminToken(token) {
  if (!BENCHMARK_ADMIN_ENABLED || typeof token !== 'string' || !token) return false;
  const expectedHash = crypto.createHash('sha256').update(BENCHMARK_ADMIN_TOKEN).digest();
  const suppliedHash = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(expectedHash, suppliedHash);
}

/**
 * Stima i TFLOPS FP32 della GPU calibrati per classe hardware (integrata, dedicata, Apple Silicon).
 */
function estimateGpuTflops(gpuName, gpuVramGb = 0) {
  const vram = Number(gpuVramGb) || 0;
  if (vram <= 0) return 0;

  const name = String(gpuName || '').toLowerCase();
  let multiplier = 0.4;

  if (
    name.includes('rtx 5090') ||
    name.includes('rtx 4090') ||
    name.includes('h100') ||
    name.includes('h200')
  ) {
    multiplier = 2.8;
  } else if (
    name.includes('rtx 4080') ||
    name.includes('rtx 4070') ||
    name.includes('rtx 3090') ||
    name.includes('rtx 3080') ||
    name.includes('a100') ||
    name.includes('a6000')
  ) {
    multiplier = 1.6;
  } else if (
    name.includes('rtx') ||
    name.includes('quadro') ||
    name.includes('tesla') ||
    name.includes('nvidia') ||
    name.includes('rx 9') ||
    name.includes('rx 7') ||
    name.includes('rx 6')
  ) {
    multiplier = 1.0;
  } else if (
    name.includes('gtx') ||
    name.includes('radeon pro') ||
    name.includes('rx 5') ||
    name.includes('rx 4')
  ) {
    multiplier = 0.55;
  } else if (name.includes('apple') && (name.includes('max') || name.includes('ultra'))) {
    multiplier = 0.45;
  } else if (name.includes('apple')) {
    multiplier = 0.32;
  } else if (name.includes('intel') && name.includes('arc')) {
    multiplier = 0.85;
  } else if (name.includes('intel') && name.includes('iris')) {
    multiplier = 0.45;
  } else if (
    name.includes('uhd') ||
    name.includes('hd graphics') ||
    name.includes('vega') ||
    name.includes('integrated')
  ) {
    multiplier = 0.25;
  }

  return Number((vram * multiplier).toFixed(2));
}

/**
 * Calcola la potenza stimata totale del nodo combinando il benchmark CPU reale (se presente)
 * e la calibrazione della GPU.
 */
function calculateNodeComputeTflops(cpuCores, measuredCpuGflops, gpuName, gpuVramGb) {
  const gflops = Number(measuredCpuGflops) || 0;
  const cpuTflops = gflops > 0 ? gflops / 1000 : (Number(cpuCores) || 0) * 0.025;
  const gpuTflops = estimateGpuTflops(gpuName, gpuVramGb);
  return Number((cpuTflops + gpuTflops).toFixed(2));
}

// Backfill automatico per nodi gia' presenti con estimated_tflops = 0
const legacyNodes = db
  .prepare('SELECT id, cpu_cores, measured_cpu_gflops, gpu_name, gpu_vram_gb FROM nodes WHERE estimated_tflops = 0')
  .all();
if (legacyNodes.length > 0) {
  const stmtBackfill = db.prepare('UPDATE nodes SET estimated_tflops = @estimated_tflops WHERE id = @id');
  const backfillTx = db.transaction((rows) => {
    for (const r of rows) {
      stmtBackfill.run({
        id: r.id,
        estimated_tflops: calculateNodeComputeTflops(
          r.cpu_cores,
          r.measured_cpu_gflops,
          r.gpu_name,
          r.gpu_vram_gb
        ),
      });
    }
  });
  backfillTx(legacyNodes);
}

/**
 * Calcola il Tier hardware del nodo secondo le regole MVP:
 * - Tier S: RAM >= 64GB OR GPU VRAM >= 24GB
 * - Tier A: RAM >= 32GB OR GPU VRAM >= 12GB
 * - Tier B: RAM >= 16GB
 * - Tier C: Tutto il resto
 */
function calculateTier(ramGb, gpuVramGb = 0) {
  const ram = Number(ramGb) || 0;
  const vram = Number(gpuVramGb) || 0;

  if (ram >= 64 || vram >= 24) return 'S';
  if (ram >= 32 || vram >= 12) return 'A';
  if (ram >= 16) return 'B';
  return 'C';
}

// Query SQL preparate per migliori prestazioni
const stmtFindNodeById = db.prepare('SELECT * FROM nodes WHERE id = ?');
const stmtInsertNode = db.prepare(`
  INSERT INTO nodes (
    id, name, cpu_model, cpu_cores, ram_gb, gpu_name, gpu_vram_gb, gpu_count, worker_backend,
    measured_cpu_gflops, estimated_tflops, max_params_fast, max_params_usable,
    tier, credits, is_sharing, last_heartbeat, last_credit_at, created_at,
    public_key, auth_token_hash
  ) VALUES (
    @id, @name, @cpu_model, @cpu_cores, @ram_gb, @gpu_name, @gpu_vram_gb, @gpu_count, @worker_backend,
    @measured_cpu_gflops, @estimated_tflops, @max_params_fast, @max_params_usable,
    @tier, @credits, @is_sharing, @last_heartbeat, @last_credit_at, @created_at,
    @public_key, @auth_token_hash
  )
`);
const stmtUpdateNodeSpecs = db.prepare(`
  UPDATE nodes SET
    name = @name,
    cpu_model = @cpu_model,
    cpu_cores = @cpu_cores,
    ram_gb = @ram_gb,
    gpu_name = @gpu_name,
    gpu_vram_gb = @gpu_vram_gb,
    gpu_count = @gpu_count,
    worker_backend = @worker_backend,
    measured_cpu_gflops = @measured_cpu_gflops,
    estimated_tflops = @estimated_tflops,
    max_params_fast = @max_params_fast,
    max_params_usable = @max_params_usable,
    tier = @tier,
    last_heartbeat = @last_heartbeat
  WHERE id = @id
`);
const stmtUpdateNodeAuth = db.prepare(`
  UPDATE nodes SET
    public_key = @public_key,
    auth_token_hash = @auth_token_hash
  WHERE id = @id
`);
const stmtUpdateHeartbeat = db.prepare(`
  UPDATE nodes SET
    credits = @credits,
    time_for_compute_credits = @time_for_compute_credits,
    is_sharing = @is_sharing,
    last_heartbeat = @last_heartbeat,
    last_credit_at = @last_credit_at
  WHERE id = @id
`);
const stmtTouchHeartbeat = db.prepare(
  'UPDATE nodes SET last_heartbeat = @last_heartbeat WHERE id = @id'
);
const stmtLeaderboard = db.prepare(`
  SELECT
    id,
    name,
    cpu_model,
    cpu_cores,
    ram_gb,
    gpu_name,
    gpu_vram_gb,
    gpu_count,
    worker_backend,
    measured_cpu_gflops,
    estimated_tflops,
    measured_tok_s,
    max_params_fast,
    max_params_usable,
    time_for_compute_credits,
    tier,
    credits,
    is_sharing,
    public_key,
    last_heartbeat,
    created_at
  FROM nodes
  WHERE last_heartbeat >= @cutoff
  ORDER BY credits DESC, last_heartbeat DESC
  LIMIT 50
`);
const stmtFindPeerTrust = db.prepare('SELECT * FROM peer_trust WHERE peer_id = ?');
const stmtUpsertPeerTrust = db.prepare(`
  INSERT INTO peer_trust (peer_id, score, success_count, failure_count, last_updated_at)
  VALUES (@peer_id, @score, @success_count, @failure_count, @last_updated_at)
  ON CONFLICT(peer_id) DO UPDATE SET
    score = excluded.score,
    success_count = excluded.success_count,
    failure_count = excluded.failure_count,
    last_updated_at = excluded.last_updated_at
`);

const PEER_TRUST_BASELINE = 50;
const PEER_TRUST_MIN = 0;
const PEER_TRUST_MAX = 100;
const PEER_TRUST_HALF_LIFE_HOURS = 12;
const PEER_TRUST_CIRCUIT_THRESHOLD = 20;

function computeDecayedTrustScore(rawScore, lastUpdatedMs, nowMs = Date.now()) {
  const base = Number.isFinite(Number(rawScore)) ? Number(rawScore) : PEER_TRUST_BASELINE;
  const last = Number(lastUpdatedMs) || 0;
  if (last <= 0 || nowMs <= last) {
    return Math.max(PEER_TRUST_MIN, Math.min(PEER_TRUST_MAX, base));
  }
  const ageHours = (nowMs - last) / 3_600_000;
  const decay = Math.pow(0.5, ageHours / PEER_TRUST_HALF_LIFE_HOURS);
  const decayed = PEER_TRUST_BASELINE + (base - PEER_TRUST_BASELINE) * decay;
  return Math.max(PEER_TRUST_MIN, Math.min(PEER_TRUST_MAX, Number(decayed.toFixed(2))));
}

function getPeerTrustScore(peerId, nowMs = Date.now()) {
  if (!peerId) return PEER_TRUST_BASELINE;
  const row = stmtFindPeerTrust.get(peerId);
  if (!row) return PEER_TRUST_BASELINE;
  return computeDecayedTrustScore(row.score, row.last_updated_at, nowMs);
}

function recordPeerTrustOutcome(peerId, outcome, nowMs = Date.now()) {
  if (!peerId) return PEER_TRUST_BASELINE;
  const existing = stmtFindPeerTrust.get(peerId);
  const decayedPrev = existing
    ? computeDecayedTrustScore(existing.score, existing.last_updated_at, nowMs)
    : PEER_TRUST_BASELINE;
  const delta = outcome === 'accepted' ? 3 : outcome === 'success' ? 2 : -10;
  const nextScore = Math.max(
    PEER_TRUST_MIN,
    Math.min(PEER_TRUST_MAX, Number((decayedPrev + delta).toFixed(2)))
  );
  const successCount =
    (existing?.success_count || 0) + (outcome === 'success' || outcome === 'accepted' ? 1 : 0);
  const failureCount = (existing?.failure_count || 0) + (outcome === 'failure' ? 1 : 0);
  stmtUpsertPeerTrust.run({
    peer_id: peerId,
    score: nextScore,
    success_count: successCount,
    failure_count: failureCount,
    last_updated_at: nowMs,
  });
  return nextScore;
}

const stmtStats = db.prepare(`
  SELECT
    COUNT(*) AS totalNodes,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff THEN 1 ELSE 0 END), 0) AS onlineNodes,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff AND is_sharing = 1 THEN 1 ELSE 0 END), 0) AS sharingNodes,
    COALESCE(SUM(credits), 0) AS totalCredits,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff THEN COALESCE(cpu_cores, 0) ELSE 0 END), 0) AS liveCpuCores,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff THEN ram_gb ELSE 0 END), 0) AS liveRamGb,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff THEN gpu_vram_gb ELSE 0 END), 0) AS liveVramGb,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff THEN measured_cpu_gflops ELSE 0 END), 0) AS liveMeasuredCpuGflops,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff THEN estimated_tflops ELSE 0 END), 0) AS liveEstimatedTflops,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff AND is_sharing = 1 THEN COALESCE(cpu_cores, 0) ELSE 0 END), 0) AS sharingCpuCores,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff AND is_sharing = 1 THEN ram_gb ELSE 0 END), 0) AS sharingRamGb,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff AND is_sharing = 1 THEN gpu_vram_gb ELSE 0 END), 0) AS sharingVramGb,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff AND is_sharing = 1 THEN measured_cpu_gflops ELSE 0 END), 0) AS sharingMeasuredCpuGflops,
    COALESCE(SUM(CASE WHEN last_heartbeat >= @cutoff AND is_sharing = 1 THEN estimated_tflops ELSE 0 END), 0) AS sharingEstimatedTflops
  FROM nodes
`);

// Query per tracciamento settlement proporzionali e incentivi per contributo accettato (HATR Pillar E)
const stmtInsertSettlement = db.prepare(`
  INSERT INTO task_settlements (
    id, session_id, requester_node_id, worker_node_id, worker_name, worker_tier,
    worker_tier_factor, model, phase, worker_tflops, duration_sec, tokens_generated,
    compute_units, credits_transferred, receipt_hash,
    contribution_kind, capability_uplift_credits, accepted_contribution, accepted_bonus_credits, accepted_at,
    created_at
  ) VALUES (
    @id, @session_id, @requester_node_id, @worker_node_id, @worker_name, @worker_tier,
    @worker_tier_factor, @model, @phase, @worker_tflops, @duration_sec, @tokens_generated,
    @compute_units, @credits_transferred, @receipt_hash,
    @contribution_kind, @capability_uplift_credits, @accepted_contribution, @accepted_bonus_credits, @accepted_at,
    @created_at
  )
`);
const SETTLEMENT_SELECT_COLUMNS = `
    id AS jobId,
    session_id AS sessionId,
    requester_node_id AS requesterNodeId,
    worker_node_id AS workerNodeId,
    worker_name AS workerName,
    worker_tier AS workerTier,
    worker_tier_factor AS workerTierFactor,
    model,
    phase,
    worker_tflops AS workerTflops,
    duration_sec AS durationSec,
    tokens_generated AS tokensGenerated,
    compute_units AS computeUnits,
    credits_transferred AS creditsTransferred,
    receipt_hash AS receiptHash,
    contribution_kind AS contributionKind,
    capability_uplift_credits AS capabilityUpliftCredits,
    accepted_contribution AS acceptedContribution,
    accepted_bonus_credits AS acceptedBonusCredits,
    accepted_at AS acceptedAt,
    created_at AS createdAt
`;
const stmtFindSettlementById = db.prepare(`
  SELECT ${SETTLEMENT_SELECT_COLUMNS}
  FROM task_settlements
  WHERE id = ?
`);
const stmtAcceptSettlement = db.prepare(`
  UPDATE task_settlements SET
    compute_units = @compute_units,
    credits_transferred = @credits_transferred,
    receipt_hash = @receipt_hash,
    contribution_kind = @contribution_kind,
    accepted_contribution = 1,
    accepted_bonus_credits = @accepted_bonus_credits,
    accepted_at = @accepted_at
  WHERE id = @id
`);
const stmtRecentSettlements = db.prepare(`
  SELECT ${SETTLEMENT_SELECT_COLUMNS}
  FROM task_settlements
  ORDER BY created_at DESC
  LIMIT ?
`);
const stmtNodeSettlements = db.prepare(`
  SELECT ${SETTLEMENT_SELECT_COLUMNS}
  FROM task_settlements
  WHERE requester_node_id = @nodeId OR worker_node_id = @nodeId
  ORDER BY created_at DESC
  LIMIT @limit
`);
function enrichSettlementRow(row) {
  if (!row) return row;
  return {
    ...row,
    workerTierFactor: row.workerTierFactor ?? getTaskFactorForTier(row.workerTier),
    contributionKind: row.contributionKind ?? null,
    capabilityUpliftCredits: Number(Number(row.capabilityUpliftCredits || 0).toFixed(6)),
    acceptedContribution: Boolean(row.acceptedContribution),
    acceptedBonusCredits: Number(Number(row.acceptedBonusCredits || 0).toFixed(6)),
    acceptedAt: row.acceptedAt ?? null,
  };
}
const stmtSettlementStats = db.prepare(`
  SELECT
    COUNT(*) AS totalSettledTasks,
    COALESCE(SUM(credits_transferred), 0) AS totalComputeCreditsSettled
  FROM task_settlements
`);
const stmtNodeSettlementSummary = db.prepare(`
  SELECT
    COALESCE(SUM(CASE WHEN worker_node_id = @nodeId THEN 1 ELSE 0 END), 0) AS jobsServed,
    COALESCE(SUM(CASE WHEN requester_node_id = @nodeId THEN 1 ELSE 0 END), 0) AS jobsRequested,
    COALESCE(SUM(CASE WHEN worker_node_id = @nodeId THEN credits_transferred ELSE 0 END), 0) AS creditsEarnedFromCompute,
    COALESCE(SUM(CASE WHEN requester_node_id = @nodeId THEN credits_transferred ELSE 0 END), 0) AS creditsSpentOnCompute
  FROM task_settlements
`);
const stmtDeductCredits = db.prepare(
  'UPDATE nodes SET credits = MAX(0, ROUND(credits - @amount, 6)) WHERE id = @id'
);
const stmtAddCredits = db.prepare(
  'UPDATE nodes SET credits = ROUND(credits + @amount, 6) WHERE id = @id'
);
const stmtUpdateNodeTokPerSec = db.prepare(
  'UPDATE nodes SET measured_tok_s = @measured_tok_s WHERE id = @id'
);
const stmtUpdateNodeTimeForCompute = db.prepare(
  'UPDATE nodes SET time_for_compute_credits = @time_for_compute_credits WHERE id = @id'
);

// Backfill Time-for-Compute storico per nodi esistenti con saldo > welcome bonus
const tfcBackfillRows = db
  .prepare('SELECT id, credits, time_for_compute_credits FROM nodes WHERE time_for_compute_credits = 0 AND credits > @welcome')
  .all({ welcome: WELCOME_BONUS_CREDITS });
if (tfcBackfillRows.length > 0) {
  const backfillTfcTx = db.transaction((rows) => {
    for (const r of rows) {
      const s = stmtNodeSettlementSummary.get({ nodeId: r.id });
      const earnedCompute = Number(s?.creditsEarnedFromCompute || 0);
      const spentCompute = Number(s?.creditsSpentOnCompute || 0);
      const derivedTfc = Math.max(
        0,
        Number((Number(r.credits || 0) - WELCOME_BONUS_CREDITS - earnedCompute + spentCompute).toFixed(6))
      );
      if (derivedTfc > 0) {
        stmtUpdateNodeTimeForCompute.run({
          id: r.id,
          time_for_compute_credits: derivedTfc,
        });
      }
    }
  });
  backfillTfcTx(tfcBackfillRows);
}

// Backfill iniziale media tok/s reali dai settlement recenti per i nodi con measured_tok_s = 0
const tokBackfillRows = db
  .prepare(`
    SELECT worker_node_id AS nodeId,
           AVG(MIN(250.0, MAX(0.05, CAST(tokens_generated AS REAL) / MAX(duration_sec, 0.2)))) AS avgTokS
    FROM task_settlements
    WHERE tokens_generated >= 5 AND duration_sec >= 0.2
    GROUP BY worker_node_id
  `)
  .all();
if (tokBackfillRows.length > 0) {
  const backfillTokTx = db.transaction((rows) => {
    for (const r of rows) {
      const node = db.prepare('SELECT measured_tok_s FROM nodes WHERE id = ?').get(r.nodeId);
      if (node && (!node.measured_tok_s || node.measured_tok_s <= 0)) {
        stmtUpdateNodeTokPerSec.run({
          id: r.nodeId,
          measured_tok_s: Number(Number(r.avgTokS || 0).toFixed(2)),
        });
      }
    }
  });
  backfillTokTx(tokBackfillRows);
}

// Registri in memoria per worker WebSocket attivi, job distribuiti, training e swarm paralleli
const activeWorkers = new Map(); // nodeId -> { ws, nodeId, isSharing, ollamaRunning, models, trainingCapable, trainingBackends, trainingVramGb, busyTrainingJobId, busyJobs: Set<string>, updatedAt }
const wsToNodeId = new WeakMap(); // WebSocket -> nodeId
const wsAuthTokens = new WeakMap(); // WebSocket -> authToken
const activeJobs = new Map(); // jobId -> { jobId, requestId, swarmId?, subtaskId?, subtaskLabel?, sessionId, requesterWs, requesterNodeId, workerWs, workerNodeId, model, phase, startedAt, timeoutHandle }
const requestIdToJobId = new Map(); // requestId -> jobId
const activeTrainingJobs = new Map(); // jobId -> { jobId, requestId, requesterWs, requesterNodeId, workerWs, workerNodeId, baseModelHf, method, state, maxDurationMs, startedAt, settled, lastTimeoutArmAt, timeoutHandle }
const trainingRequestIdToJobId = new Map(); // requestId -> jobId
const activeSwarms = new Map(); // swarmId -> { swarmId, sessionId, requesterWs, requesterNodeId, jobIds: Set<string>, totalSubtasks, results: Array, errors: Array }
const rateLimitBuckets = new Map(); // nodeId -> number[] timestamps

function isAllowedRemoteTrainingModel(modelId) {
  const trimmed = String(modelId || '').trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\') || /\s/.test(trimmed)) {
    return false;
  }
  return ALLOWED_REMOTE_TRAINING_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * Rate limiter sliding-window (30 richieste/min per nodo richiedente).
 */
function checkRateLimit(nodeId) {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (rateLimitBuckets.get(nodeId) || []).filter((ts) => ts >= cutoff);
  if (recent.length >= RATE_LIMIT_MAX_PER_MIN) {
    rateLimitBuckets.set(nodeId, recent);
    return false;
  }
  recent.push(now);
  rateLimitBuckets.set(nodeId, recent);
  return true;
}

/**
 * Confronta il modello richiesto con quelli installati sul worker (gestisce il tag `:latest` implicito di Ollama).
 */
function extractExplicitParamB(modelName) {
  const lower = String(modelName || '').toLowerCase();
  const matchB = lower.match(/(?:^|[:\-_/])(\d+(?:\.\d+)?)b(?:$|[^a-z0-9])/);
  if (matchB) return Number(matchB[1]) || null;
  const matchM = lower.match(/(?:^|[:\-_/])(\d+(?:\.\d+)?)m(?:$|[^a-z0-9])/);
  if (matchM && Number(matchM[1]) > 0) return Number((Number(matchM[1]) / 1000).toFixed(4));
  return null;
}

function normalizeModelKey(modelName) {
  let clean = String(modelName || '').trim().toLowerCase();
  if (!clean) return '';
  if (clean.includes('/')) {
    clean = clean.split('/').pop() || clean;
  }
  clean = clean.replace(/:latest$/i, '');
  let prev;
  do {
    prev = clean;
    clean = clean.replace(/(?:[-_](?:instruct|chat|awq|gptq|fp8|bf16|fp16|gguf|int4|int8)|[-:]q\d+_k_[msl]|[-:]q\d+_\d+)$/i, '');
  } while (clean !== prev);
  return clean.replace(/[:_]+/g, '-');
}

function matchWorkerModel(workerModels, requestedModel) {
  if (!Array.isArray(workerModels) || workerModels.length === 0 || !requestedModel) {
    return null;
  }
  const req = String(requestedModel).trim();
  if (!req) return null;

  if (workerModels.includes(req)) {
    return req;
  }
  if (!req.includes(':')) {
    const withLatest = `${req}:latest`;
    if (workerModels.includes(withLatest)) {
      return withLatest;
    }
  }
  if (req.endsWith(':latest')) {
    const base = req.slice(0, -7);
    if (workerModels.includes(base)) {
      return base;
    }
  }
  for (const candidate of workerModels) {
    if (candidate.endsWith(':latest') && candidate.slice(0, -7) === req) {
      return candidate;
    }
  }

  // Fallback cross-format HuggingFace (es. Qwen/Qwen2.5-Coder-32B-Instruct-AWQ) <-> Ollama (qwen2.5-coder:32b)
  const reqKey = normalizeModelKey(req);
  const reqParam = extractExplicitParamB(req);
  if (reqKey) {
    for (const candidate of workerModels) {
      const candParam = extractExplicitParamB(candidate);
      if (reqParam !== null && candParam !== null && reqParam !== candParam) {
        continue;
      }
      if (normalizeModelKey(candidate) === reqKey) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Estrae i miliardi di parametri (es. 7b -> 7, 3.5:4b -> 4, Qwen2.5-Coder-32B-Instruct -> 32).
 */
function extractModelParamB(modelName) {
  const lower = String(modelName || '').toLowerCase();
  const explicit = extractExplicitParamB(lower);
  if (explicit !== null) return explicit;
  if (/(?:^|[:\-_/])nano(?:$|[^a-z0-9])/.test(lower)) return 1.5;
  if (/(?:^|[:\-_/])mini(?:$|[^a-z0-9])/.test(lower)) return 3.8;
  if (lower.includes('coder-v2') && lower.includes('lite')) return 16;
  if (lower.includes('codestral')) return 22;
  return 7;
}

const VALID_TASK_CATEGORIES = new Set([
  'book_document',
  'coding',
  'analysis',
  'conversation',
  'greeting',
  'lint',
  'test_gen',
  'embedding',
]);

const ULTRA_LIGHT_MODELS_BY_ROLE = {
  coding: ['qwen2.5-coder:3b', 'qwen2.5-coder:1.5b'],
  test_gen: ['qwen2.5-coder:3b', 'qwen2.5:1.5b'],
  lint: ['qwen2.5:1.5b', 'phi3:mini'],
  embedding: ['qwen2.5:1.5b', 'smollm:360m'],
  metadata: ['smollm:135m', 'smollm:360m'],
};

const ULTRA_LIGHT_MODEL_RE =
  /(?:^|[:\-_/])(?:1b|1\.5b|2b|3b|135m|360m|mini|nano)(?:$|[^a-z0-9])/i;

function normalizeTaskCategory(raw) {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return VALID_TASK_CATEGORIES.has(clean) ? clean : undefined;
}

function isLowVramTaskCategory(taskCategory) {
  return taskCategory === 'lint' || taskCategory === 'test_gen' || taskCategory === 'embedding';
}

function rowSupportsTaskCategory(row, taskCategory) {
  if (!taskCategory) return true;
  const maxParams = getMaxSafeParamsForNode(row);
  const tier = String(row?.tier || 'C').toUpperCase();
  if (taskCategory === 'coding') {
    return maxParams >= 6.5 || tier === 'S' || tier === 'A';
  }
  if (taskCategory === 'test_gen') {
    return maxParams >= 3;
  }
  return true;
}

function scoreModelForTaskCategory(modelName, taskCategory) {
  if (!isLowVramTaskCategory(taskCategory)) {
    return scoreCodingModelFamily(modelName);
  }
  const lower = String(modelName || '').trim().toLowerCase();
  const paramB = extractModelParamB(lower);
  const defaults = ULTRA_LIGHT_MODELS_BY_ROLE[taskCategory] || [];
  const isRoleDefault = defaults.some((d) => Boolean(matchWorkerModel([lower], d)));
  const isUltraLight = isRoleDefault || ULTRA_LIGHT_MODEL_RE.test(lower) || paramB <= 3.8;
  if (!isUltraLight) return 20;
  const coderFamily = /qwen2\.5-coder|qwen3-coder|deepseek-coder|codestral/.test(lower);
  const instructFamily = /qwen2\.5|qwen3|phi3|smollm|gemma|llama|mistral/.test(lower);
  const base =
    taskCategory === 'test_gen'
      ? coderFamily
        ? 95
        : 82
      : taskCategory === 'lint'
        ? instructFamily
          ? 92
          : 74
        : instructFamily || coderFamily
          ? 88
          : 70;
  return isRoleDefault ? base + 8 : base;
}

/**
 * Punteggio affinita' coding del modello per selezionare il miglior modello disponibile per nodo.
 */
function scoreCodingModelFamily(modelName) {
  const lower = String(modelName || '').toLowerCase();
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
  } else if (lower.includes('starcoder')) {
    score = 35; // Modello base FIM fallback solo se nessun instruct e' disponibile
  }
  if (lower.includes(':latest')) score -= 1;
  if (/(q3_k_m|q4_k_m)/.test(lower)) score += 2;
  return score;
}

const MIN_AGENTIC_OFFLOAD_TOK_PER_SEC = 2.5;

function normalizeExecutionMode(raw) {
  return raw === 'agentic' ? 'agentic' : 'interactive';
}

function computeHardwareMaxFastParams(vram, ram, tflops) {
  if (vram >= 64) return 74;
  if (vram >= 40) return 36;
  if (vram >= 20) return 34;
  if (vram >= 12) return 16;
  if (vram >= 6.0) return 8.5;
  if (vram <= 0 && ram >= 32 && tflops >= 4.0) return 16;
  if (ram >= 24 && tflops >= 3.0) return 8.5;
  if (vram <= 0 && ram >= 16 && tflops >= 2.0) return 8.5;
  if (vram >= 3.5) return 4.5;
  return 4.2;
}

function computeHardwareMaxUsableParams(vram, ram, tflops) {
  const fast = computeHardwareMaxFastParams(vram, ram, tflops);
  if (ram <= 6) return fast;
  const offloadRamGb = Math.max(0, ram - 6) * 0.55;
  const effectiveMemGb = Math.max(0, vram) + offloadRamGb;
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
  if (vram <= 0) {
    usable = Math.min(usable, ram >= 32 ? 16 : 8.5);
  }
  const antiSpillCap = Number((fast * 2.2).toFixed(1));
  usable = Math.min(usable, antiSpillCap);
  return Math.max(fast, usable);
}

/**
 * Limite massimo sicuro di parametri (in miliardi) che il nodo puo' reggere interamente in VRAM veloce.
 */
function getMaxSafeParamsForNode(row) {
  const vram = Number(row?.gpu_vram_gb) || 0;
  const ram = Number(row?.ram_gb) || 0;
  const tflops = Number(row?.estimated_tflops) || 0;
  const hwFast = computeHardwareMaxFastParams(vram, ram, tflops);
  const declared = Number(row?.max_params_fast);
  if (Number.isFinite(declared) && declared > 0) {
    return Math.min(hwFast, Math.max(4.2, declared));
  }
  return hwFast;
}

/**
 * Limite massimo di parametri eseguibile con offload parziale VRAM+RAM su task agentici (HATR Pillar B).
 */
function getMaxUsableParamsForNode(row) {
  const vram = Number(row?.gpu_vram_gb) || 0;
  const ram = Number(row?.ram_gb) || 0;
  const tflops = Number(row?.estimated_tflops) || 0;
  const fast = getMaxSafeParamsForNode(row);
  const hwUsable = computeHardwareMaxUsableParams(vram, ram, tflops);
  const declared = Number(row?.max_params_usable);
  if (Number.isFinite(declared) && declared > 0) {
    return Math.min(hwUsable, Math.max(fast, declared));
  }
  return Math.max(fast, hwUsable);
}

function estimateOffloadSpeedFactorForNode(paramB, row) {
  const maxFast = getMaxSafeParamsForNode(row);
  if (!Number.isFinite(paramB) || paramB <= maxFast) return 1;
  const spilled = Math.max(0, Math.min(1, (paramB - maxFast) / Math.max(0.5, paramB)));
  return Number((1 / (1 + 4 * spilled)).toFixed(4));
}

function fitsNodeExecutionEnvelope(paramB, row, executionMode, lowVramRole) {
  const maxFast = getMaxSafeParamsForNode(row);
  if (paramB <= maxFast) return true;
  if (executionMode !== 'agentic' || lowVramRole) return false;
  const maxUsable = getMaxUsableParamsForNode(row);
  if (paramB > maxUsable) return false;
  const measuredTokS = Number(row?.measured_tok_s) || 0;
  if (measuredTokS > 0) {
    const estOffloadSpeed = measuredTokS * estimateOffloadSpeedFactorForNode(paramB, row);
    if (estOffloadSpeed < MIN_AGENTIC_OFFLOAD_TOK_PER_SEC) {
      return false;
    }
  }
  return true;
}

/**
 * Identifica i modelli solo FIM base (es. starcoder/starcoder2 base) inadatti a task instruct/chat/agent.
 */
function isFimCompletionOnlyModel(modelName) {
  const lower = String(modelName || '').toLowerCase();
  return /\b(?:starcoder2?|santacoder|codegeex)\b/.test(lower) && !/(?:instruct|chat)/.test(lower);
}

/**
 * Risolve il modello eseguibile su un worker: in modalita' `exact` richiede il match esatto;
 * in modalita' `best-fit` sceglie il modello richiesto se regge in VRAM/CPU del nodo,
 * altrimenti il miglior modello coding instruct compatibile con le risorse hardware del nodo
 * (escludendo modelli solo-FIM come `starcoder2:3b`).
 */
function resolveWorkerModel(
  workerModels,
  row,
  requestedModel,
  modelStrategy = 'exact',
  taskCategory = undefined,
  executionMode = 'interactive'
) {
  if (!Array.isArray(workerModels) || workerModels.length === 0) return null;
  const exact = matchWorkerModel(workerModels, requestedModel);
  if (modelStrategy !== 'best-fit') {
    return exact;
  }

  const usableModels = isFimCompletionOnlyModel(requestedModel)
    ? workerModels
    : workerModels.filter((m) => !isFimCompletionOnlyModel(m));
  if (usableModels.length === 0) {
    return null;
  }

  const lowVramRole = isLowVramTaskCategory(taskCategory);
  if (
    exact &&
    !isFimCompletionOnlyModel(exact) &&
    fitsNodeExecutionEnvelope(extractModelParamB(exact), row, executionMode, lowVramRole) &&
    (!lowVramRole || extractModelParamB(exact) <= 3.8)
  ) {
    return exact;
  }

  const fitsSafe = usableModels.filter((m) =>
    fitsNodeExecutionEnvelope(extractModelParamB(m), row, executionMode, lowVramRole)
  );
  if (
    fitsSafe.length === 0 &&
    Number(row?.ram_gb || 0) > 0 &&
    Number(row?.ram_gb || 0) < 10 &&
    Number(row?.gpu_vram_gb || 0) < 6 &&
    usableModels.every((m) => extractModelParamB(m) > 4.5)
  ) {
    return null;
  }
  const pool = fitsSafe.length > 0 ? fitsSafe : usableModels;

  const ranked = [...pool].sort((a, b) => {
    const famDiff =
      scoreModelForTaskCategory(b, taskCategory) - scoreModelForTaskCategory(a, taskCategory);
    if (famDiff !== 0) return famDiff;
    const pa = extractModelParamB(a);
    const pb = extractModelParamB(b);
    if (lowVramRole) return pa - pb;
    return fitsSafe.length > 0 ? pb - pa : pa - pb;
  });

  return ranked[0] || (!isFimCompletionOnlyModel(exact) ? exact : null);
}

/**
 * Velocita' effettiva del nodo usata dal routing: usa `measured_tok_s` reale se disponibile,
 * altrimenti fallback proporzionale ai TFLOPS stimati (TFLOPS * 6).
 */
function getEffectiveNodeSpeed(row, tflops) {
  const tokS = Number(row?.measured_tok_s) || 0;
  if (tokS > 0) return tokS;
  return Math.max(0.5, (Number(tflops) || MIN_NODE_TFLOPS) * 6);
}

/**
 * Aggrega i modelli esposti dai worker attualmente pronti sulla rete SYND.
 */
function getNetworkModels(excludeNodeId = null) {
  const modelMap = new Map();

  for (const worker of activeWorkers.values()) {
    if (
      !worker.ws ||
      worker.ws.readyState !== 1 ||
      !worker.isSharing ||
      !worker.ollamaRunning
    ) {
      continue;
    }
    if (excludeNodeId && worker.nodeId === excludeNodeId) {
      continue;
    }

    const row = stmtFindNodeById.get(worker.nodeId);
    if (!row) continue;

    const tflops = Math.max(Number(row.estimated_tflops) || 0, MIN_NODE_TFLOPS);
    const tier = row.tier || 'C';
    const seen = new Set();

    for (const rawModel of worker.models || []) {
      const modelName = String(rawModel || '').trim();
      if (!modelName || seen.has(modelName)) continue;
      seen.add(modelName);

      const prev = modelMap.get(modelName) || {
        name: modelName,
        workerCount: 0,
        maxTier: 'C',
        totalTflops: 0,
      };
      prev.workerCount += 1;
      prev.totalTflops = Number((prev.totalTflops + tflops).toFixed(2));
      if ((TIER_RANK[tier] || 0) > (TIER_RANK[prev.maxTier] || 0)) {
        prev.maxTier = tier;
      }
      modelMap.set(modelName, prev);
    }
  }

  return Array.from(modelMap.values()).sort(
    (a, b) => b.workerCount - a.workerCount || b.totalTflops - a.totalTflops
  );
}

/**
 * Seleziona il miglior worker live disponibile per un modello e un richiedente.
 */
function isBatchingBackend(backend) {
  return backend === 'vllm' || backend === 'sglang' || backend === 'openai';
}

function computeWorkerMaxConcurrentJobs(worker, row) {
  const explicit = Number(worker?.maxConcurrentJobs);
  if (Number.isFinite(explicit) && explicit >= 1) {
    return Math.min(16, Math.max(1, Math.round(explicit)));
  }
  const backend = String(worker?.workerBackend || row?.worker_backend || 'ollama').toLowerCase();
  const gpuCount = Math.max(1, Number(worker?.gpuCount || row?.gpu_count || 1));
  const vram = Number(row?.gpu_vram_gb) || 0;
  if (isBatchingBackend(backend) && (gpuCount > 1 || vram >= 24)) {
    return Math.min(16, Math.max(4, gpuCount * 3));
  }
  if (gpuCount > 1) return 4;
  return 3;
}

/**
 * Filtra gli straggler Tier C troppo lenti rispetto ai worker Tier S/A/B o GPU veloci,
 * mantenendo il pool completo come fallback.
 */
function filterFastWorkerPool(candidates, maxSpeedGap = 8, maxBusyJobsPerFastNode = Infinity) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const topSpeed = candidates.reduce((best, c) => Math.max(best, c.effectiveSpeed || 0), 0);
  const canTakeJob = (c) => {
    const cap = Math.min(maxBusyJobsPerFastNode, c.maxConcurrentJobs || maxBusyJobsPerFastNode);
    return (c.busyCount || 0) < cap;
  };
  const hasTierBOrBetter = candidates.some((c) => (c.tierRank || 0) >= 2 && canTakeJob(c));
  const tierPreferred = hasTierBOrBetter
    ? candidates.filter((c) => (c.tierRank || 0) >= 2 && canTakeJob(c))
    : candidates;
  const base = tierPreferred.length > 0 ? tierPreferred : candidates;

  if (topSpeed < 4.0) return base;
  const minFastSpeed = Math.max(2.5, topSpeed / maxSpeedGap);
  const fast = base.filter(
    (c) => (c.effectiveSpeed || 0) >= minFastSpeed && canTakeJob(c)
  );
  return fast.length > 0 ? fast : base;
}

function compareRankedWorkers(a, b, taskCategory = undefined) {
  const trustA = Number.isFinite(a.trustScore) ? a.trustScore : PEER_TRUST_BASELINE;
  const trustB = Number.isFinite(b.trustScore) ? b.trustScore : PEER_TRUST_BASELINE;
  const trustedA = trustA >= PEER_TRUST_CIRCUIT_THRESHOLD ? 1 : 0;
  const trustedB = trustB >= PEER_TRUST_CIRCUIT_THRESHOLD ? 1 : 0;
  if (trustedB !== trustedA) return trustedB - trustedA;

  const capA = a.maxConcurrentJobs || 3;
  const capB = b.maxConcurrentJobs || 3;

  if (isLowVramTaskCategory(taskCategory)) {
    const lowVramBucket = (c, cap) => {
      if ((c.busyCount || 0) >= cap) return 0;
      if (!rowSupportsTaskCategory(c.row, taskCategory)) return 0;
      const measuredTokS = Number(c.row?.measured_tok_s) || 0;
      const notProvenStalled =
        measuredTokS > 0 ? measuredTokS >= 1.5 : (c.effectiveSpeed || 0) >= 0.5;
      if ((c.tierRank || 0) <= 2 && notProvenStalled) return 2;
      return 1;
    };
    const roleA = lowVramBucket(a, capA);
    const roleB = lowVramBucket(b, capB);
    if (roleB !== roleA) return roleB - roleA;
  } else {
    const bucketA = (a.tierRank || 0) >= 2 && (a.busyCount || 0) < capA ? 1 : 0;
    const bucketB = (b.tierRank || 0) >= 2 && (b.busyCount || 0) < capB ? 1 : 0;
    if (bucketB !== bucketA) return bucketB - bucketA;
  }

  // Penalizza gradualmente la velocita' stimata solo per i nodi sotto la baseline di trust (50)
  const trustScaleA = trustA < PEER_TRUST_BASELINE ? 0.4 + 0.6 * (trustA / PEER_TRUST_BASELINE) : 1.0;
  const trustScaleB = trustB < PEER_TRUST_BASELINE ? 0.4 + 0.6 * (trustB / PEER_TRUST_BASELINE) : 1.0;
  const penaltyA = isBatchingBackend(a.workerBackend) ? 0.25 : 0.65;
  const penaltyB = isBatchingBackend(b.workerBackend) ? 0.25 : 0.65;
  const adjSpeedA = ((a.effectiveSpeed || 0) * trustScaleA) / (1 + (a.busyCount || 0) * penaltyA);
  const adjSpeedB = ((b.effectiveSpeed || 0) * trustScaleB) / (1 + (b.busyCount || 0) * penaltyB);
  if (Math.abs(adjSpeedB - adjSpeedA) >= 0.5) return adjSpeedB - adjSpeedA;

  return (
    (b.capabilityBand || 0) - (a.capabilityBand || 0) ||
    (b.tierRank || 0) - (a.tierRank || 0) ||
    (Math.abs(trustB - trustA) >= 1 ? trustB - trustA : 0) ||
    (b.tflops || 0) - (a.tflops || 0) ||
    (a.busyCount || 0) - (b.busyCount || 0)
  );
}

function selectBestWorker({
  requesterNodeId,
  requestedModel,
  excludeNodeIds = [],
  requireE2e = false,
  modelStrategy = 'exact',
  taskCategory = undefined,
  executionMode = 'interactive',
}) {
  const excludedSet = new Set(Array.isArray(excludeNodeIds) ? excludeNodeIds : []);
  const allCandidates = [];
  const preferredCandidates = [];

  for (const worker of activeWorkers.values()) {
    if (
      !worker.ws ||
      worker.ws.readyState !== 1 ||
      !worker.isSharing ||
      !worker.ollamaRunning ||
      worker.busyTrainingJobId
    ) {
      continue;
    }
    if (requireE2e && !worker.e2ePublicKey) {
      continue;
    }
    if (worker.nodeId === requesterNodeId) {
      continue;
    }

    const row = stmtFindNodeById.get(worker.nodeId);
    if (!row || !row.is_sharing) {
      continue;
    }

    const matchedModel = resolveWorkerModel(
      worker.models,
      row,
      requestedModel,
      modelStrategy,
      taskCategory,
      executionMode
    );
    if (!matchedModel) {
      continue;
    }

    const tflops = Math.max(Number(row.estimated_tflops) || 0, MIN_NODE_TFLOPS);
    const paramB = extractModelParamB(matchedModel);
    const offloadFactor =
      executionMode === 'agentic' ? estimateOffloadSpeedFactorForNode(paramB, row) : 1;
    const effectiveSpeed = Number((getEffectiveNodeSpeed(row, tflops) * offloadFactor).toFixed(2));
    const capabilityBand =
      modelStrategy === 'best-fit' && effectiveSpeed >= 10
        ? (scoreCodingModelFamily(matchedModel) >= 80 ? 10 : 0) +
        (paramB >= 14 ? 3 : paramB >= 7 ? 2 : 1)
        : 0;
    const workerBackend = String(worker.workerBackend || row.worker_backend || 'ollama').toLowerCase();
    const maxConcurrentJobs = computeWorkerMaxConcurrentJobs(worker, row);
    const candidate = {
      worker,
      row,
      matchedModel,
      busyCount: worker.busyJobs.size,
      maxConcurrentJobs,
      workerBackend,
      tflops,
      effectiveSpeed,
      capabilityBand,
      tierRank: TIER_RANK[row.tier] || 0,
      trustScore: getPeerTrustScore(worker.nodeId),
    };

    allCandidates.push(candidate);
    if (!excludedSet.has(worker.nodeId)) {
      preferredCandidates.push(candidate);
    }
  }

  if (allCandidates.length === 0) return null;

  // Se l'esclusione (es. retry/pass 2) lascia solo nodi CPU-only ultra-lenti (< 3 tok/s)
  // mentre nel cluster esiste un nodo GPU veloce (>= 12 tok/s), evita di bloccare il task per 2 minuti.
  if (excludedSet.size > 0 && preferredCandidates.length > 0) {
    const bestAllSpeed = allCandidates.reduce((m, c) => Math.max(m, c.effectiveSpeed || 0), 0);
    const bestPrefSpeed = preferredCandidates.reduce(
      (m, c) => Math.max(m, c.effectiveSpeed || 0),
      0
    );
    if (bestAllSpeed >= 12 && bestPrefSpeed < 3.0) {
      return null;
    }
  }

  const basePool = preferredCandidates.length > 0 ? preferredCandidates : allCandidates;
  if (basePool.length === 0) return null;

  // Pillar A (HATR, Fase 1) + Fase 2 (Ruoli) — ranking capability-first o specializzato per ruolo.
  const pool = [...basePool].sort((a, b) => compareRankedWorkers(a, b, taskCategory));

  return pool[0];
}

/**
 * Seleziona piu' worker distinti simultaneamente per il Parallel Swarm Fan-Out.
 */
function selectDistinctWorkers({
  requesterNodeId,
  requestedModel,
  count,
  autoTrimToWorkers = true,
  requireE2e = false,
  maxTflopsGap = 0,
  minWorkerSpeed = 0,
  modelStrategy = 'exact',
  taskCategory = undefined,
  executionMode = 'interactive',
  ensemble = false,
  excludeNodeIds = [],
}) {
  const excludedSet = new Set(Array.isArray(excludeNodeIds) ? excludeNodeIds : []);
  const candidates = [];

  for (const worker of activeWorkers.values()) {
    if (
      !worker.ws ||
      worker.ws.readyState !== 1 ||
      !worker.isSharing ||
      !worker.ollamaRunning ||
      worker.busyTrainingJobId
    ) {
      continue;
    }
    if (requireE2e && !worker.e2ePublicKey) {
      continue;
    }
    if (worker.nodeId === requesterNodeId || excludedSet.has(worker.nodeId)) {
      continue;
    }

    const row = stmtFindNodeById.get(worker.nodeId);
    if (!row || !row.is_sharing) {
      continue;
    }

    const matchedModel = resolveWorkerModel(
      worker.models,
      row,
      requestedModel,
      modelStrategy,
      taskCategory,
      executionMode
    );
    if (!matchedModel) {
      continue;
    }

    const tflops = Math.max(Number(row.estimated_tflops) || 0, MIN_NODE_TFLOPS);
    const paramB = extractModelParamB(matchedModel);
    const offloadFactor =
      executionMode === 'agentic' ? estimateOffloadSpeedFactorForNode(paramB, row) : 1;
    const workerBackend = String(worker.workerBackend || row.worker_backend || 'ollama').toLowerCase();
    const gpuCount = Math.max(1, Number(worker.gpuCount || row.gpu_count || 1));
    const maxConcurrentJobs = computeWorkerMaxConcurrentJobs(worker, row);
    candidates.push({
      worker,
      row,
      matchedModel,
      busyCount: worker.busyJobs.size,
      maxConcurrentJobs,
      workerBackend,
      gpuCount,
      tflops,
      effectiveSpeed: Number((getEffectiveNodeSpeed(row, tflops) * offloadFactor).toFixed(2)),
      tierRank: TIER_RANK[row.tier] || 0,
      trustScore: getPeerTrustScore(worker.nodeId),
    });
  }

  if (candidates.length === 0) return [];

  const speedEligibleCandidates =
    minWorkerSpeed > 0
      ? candidates.filter((candidate) => candidate.effectiveSpeed >= minWorkerSpeed)
      : candidates;
  if (speedEligibleCandidates.length === 0) return [];

  const pool =
    maxTflopsGap > 0 && !isLowVramTaskCategory(taskCategory) && !ensemble
      ? filterFastWorkerPool(speedEligibleCandidates, maxTflopsGap)
      : speedEligibleCandidates;

  pool.sort((a, b) => compareRankedWorkers(a, b, taskCategory));

  // In modalità Ensemble (HATR Pillar D) vogliamo proposer fisicamente distinti (1 candidato per worker)
  if (ensemble && autoTrimToWorkers) {
    return pool.slice(0, Math.min(count, pool.length));
  }

  if (count <= pool.length) {
    return pool.slice(0, count);
  }

  if (autoTrimToWorkers) {
    // Prima 1 slot per ogni worker fisico distinto, poi slot paralleli extra sui nodi batching vLLM/SGLang o multi-GPU
    const slotted = [...pool];
    const perNodeExtraUsed = new Map();
    for (const c of pool) {
      perNodeExtraUsed.set(c.row.id, 1);
    }
    let progressed = true;
    while (slotted.length < count && progressed) {
      progressed = false;
      for (const c of pool) {
        if (slotted.length >= count) break;
        const canMultiSlot = isBatchingBackend(c.workerBackend) || c.gpuCount > 1;
        if (!canMultiSlot) continue;
        const maxSlotsForSwarm = isBatchingBackend(c.workerBackend)
          ? Math.min(4, Math.max(1, c.maxConcurrentJobs - c.busyCount))
          : Math.min(2, Math.max(1, c.maxConcurrentJobs - c.busyCount));
        const used = perNodeExtraUsed.get(c.row.id) || 1;
        if (used < maxSlotsForSwarm) {
          slotted.push(c);
          perNodeExtraUsed.set(c.row.id, used + 1);
          progressed = true;
        }
      }
    }
    return slotted;
  }

  const assigned = [];
  for (let i = 0; i < count; i += 1) {
    assigned.push(pool[i % pool.length]);
  }
  return assigned;
}

/**
 * Seleziona un worker di fallback per riassegnare un micro-task fallito o disconnesso.
 */
function selectFallbackWorkerForSwarm(swarm, failedWorkerIds = new Set()) {
  const candidates = [];
  const activeSwarmWorkerIds = new Set();

  for (const activeJobId of swarm.jobIds) {
    const activeJob = activeJobs.get(activeJobId);
    if (activeJob?.workerNodeId) {
      activeSwarmWorkerIds.add(activeJob.workerNodeId);
    }
  }

  for (const worker of activeWorkers.values()) {
    if (
      !worker.ws ||
      worker.ws.readyState !== 1 ||
      !worker.isSharing ||
      !worker.ollamaRunning ||
      worker.busyTrainingJobId
    ) {
      continue;
    }
    if (swarm.e2e && !worker.e2ePublicKey) {
      continue;
    }
    if (worker.nodeId === swarm.requesterNodeId || failedWorkerIds.has(worker.nodeId)) {
      continue;
    }

    const row = stmtFindNodeById.get(worker.nodeId);
    if (!row || !row.is_sharing) {
      continue;
    }

    const matchedModel = resolveWorkerModel(
      worker.models,
      row,
      swarm.requestedModel,
      swarm.modelStrategy || 'exact',
      swarm.taskCategory,
      swarm.executionMode || 'interactive'
    );
    if (!matchedModel) {
      continue;
    }

    const tflops = Math.max(Number(row.estimated_tflops) || 0, MIN_NODE_TFLOPS);
    const effectiveSpeed = getEffectiveNodeSpeed(row, tflops);
    if (swarm.minWorkerSpeed > 0 && effectiveSpeed < swarm.minWorkerSpeed) {
      continue;
    }
    candidates.push({
      worker,
      row,
      matchedModel,
      alreadyInSwarm: activeSwarmWorkerIds.has(worker.nodeId) ? 1 : 0,
      busyCount: worker.busyJobs.size,
      tflops,
      effectiveSpeed,
      tierRank: TIER_RANK[row.tier] || 0,
      trustScore: getPeerTrustScore(worker.nodeId),
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort(
    (a, b) =>
      (b.trustScore >= PEER_TRUST_CIRCUIT_THRESHOLD ? 1 : 0) -
      (a.trustScore >= PEER_TRUST_CIRCUIT_THRESHOLD ? 1 : 0) ||
      a.alreadyInSwarm - b.alreadyInSwarm ||
      a.busyCount - b.busyCount ||
      b.effectiveSpeed - a.effectiveSpeed ||
      b.tflops - a.tflops ||
      b.tierRank - a.tierRank
  );

  return candidates[0];
}

function computeSettlementReceiptHash({
  jobId,
  requesterNodeId,
  workerNodeId,
  model,
  computeUnits,
  creditsTransferred,
  createdAt,
}) {
  const canonical = `${jobId}|${requesterNodeId}|${workerNodeId}|${model}|${computeUnits}|${creditsTransferred}|${createdAt}`;
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

// HATR Fase 5 (Pilastro E) — Costanti incentivi per ruoli, offload VRAM+RAM e contributo accettato
const SPECIALIZED_ROLE_RATE_FLOOR = 0.22;
const SPECIALIZED_ROLE_MIN_CREDITS = 0.08;
const OFFLOAD_AGENTIC_HEAVY_RATE_FLOOR = 0.24;
const OFFLOAD_AGENTIC_MEDIUM_RATE_FLOOR = 0.16;
const MAX_OFFLOAD_UPLIFT_SEC = 90;
const ACCEPTED_CONTRIBUTION_BONUS_BY_KIND = Object.freeze({
  ensemble_winning_candidate: 0.45,
  oracle_verified_patch: 0.35,
  verified_role_deliverable: 0.15,
});

function normalizeAcceptedContributionKind(raw) {
  if (
    raw === 'ensemble_winning_candidate' ||
    raw === 'oracle_verified_patch' ||
    raw === 'verified_role_deliverable'
  ) {
    return raw;
  }
  return 'oracle_verified_patch';
}

function computeJobSettlementIncentive({
  workerTier,
  durationSec,
  requesterCredits,
  taskCategory,
  executionMode,
  modelParamB,
  nodeMaxParamsFast,
  benchmarkAdmin = false,
}) {
  const safeDuration = Math.max(Number(durationSec) || 0, 0.1);
  const billedDurationSec = Number(safeDuration.toFixed(2));
  const workerTierFactor = getTaskFactorForTier(workerTier);
  const baseRaw = workerTierFactor * billedDurationSec;

  let contributionKind = null;
  let upliftRaw = 0;

  const isSpecializedRole = isLowVramTaskCategory(taskCategory);
  const mode = executionMode === 'agentic' ? 'agentic' : 'interactive';
  const modelB = Number(modelParamB) || 0;
  const maxFastB = Number(nodeMaxParamsFast) || 0;
  const isAgenticOffload =
    mode === 'agentic' && modelB > 0 && maxFastB > 0 && modelB > maxFastB + 0.1;

  if (isSpecializedRole) {
    const effectiveRate = Math.max(workerTierFactor, SPECIALIZED_ROLE_RATE_FLOOR);
    const roleTarget = Math.max(
      SPECIALIZED_ROLE_MIN_CREDITS,
      effectiveRate * billedDurationSec
    );
    if (roleTarget > baseRaw + 1e-9) {
      upliftRaw = roleTarget - baseRaw;
      contributionKind = 'specialized_role';
    }
  } else if (isAgenticOffload) {
    const offloadFloor =
      modelB >= 12 ? OFFLOAD_AGENTIC_HEAVY_RATE_FLOOR : OFFLOAD_AGENTIC_MEDIUM_RATE_FLOOR;
    if (offloadFloor > workerTierFactor) {
      const upliftedSec = Math.min(billedDurationSec, MAX_OFFLOAD_UPLIFT_SEC);
      upliftRaw = (offloadFloor - workerTierFactor) * upliftedSec;
      if (upliftRaw > 1e-9) {
        contributionKind = 'offload_agentic';
      }
    }
  }

  const capabilityUpliftCredits = Number(Math.max(0, upliftRaw).toFixed(6));
  const totalUnitsRaw = baseRaw + capabilityUpliftCredits;
  const computeUnits = Number(totalUnitsRaw.toFixed(4));
  const rawCost = Math.max(MIN_TASK_COST, totalUnitsRaw);
  const availableCredits = Math.max(0, Number(requesterCredits) || 0);
  const creditsTransferred = benchmarkAdmin
    ? 0
    : Number(Math.min(rawCost, availableCredits).toFixed(6));

  return {
    workerTierFactor,
    billedDurationSec,
    capabilityUpliftCredits,
    computeUnits,
    creditsTransferred,
    contributionKind,
  };
}

/**
 * Transazione atomica SQLite per trasferire crediti SYND direttamente dal richiedente al worker
 * secondo la formula base `TF * secondi` + uplift HATR Pillar E (ruoli specializzati / offload agentico).
 */
const settleTaskCreditsTx = db.transaction((params) => {
  const {
    jobId,
    sessionId,
    requesterNodeId,
    workerNodeId,
    model,
    phase,
    taskCategory,
    executionMode,
    durationSec,
    tokensGenerated,
    now,
    benchmarkAdmin = false,
  } = params;

  const requester = stmtFindNodeById.get(requesterNodeId);
  const worker = stmtFindNodeById.get(workerNodeId);
  if (!requester || !worker) {
    throw new Error('Nodo richiedente o worker non trovato durante il settlement.');
  }

  const safeDuration = Math.max(Number(durationSec) || 0, 0.1);
  const workerTflops = Math.max(Number(worker.estimated_tflops) || 0, MIN_NODE_TFLOPS);
  const requesterCredits = Math.max(0, Number(requester.credits) || 0);
  const incentive = computeJobSettlementIncentive({
    workerTier: worker.tier,
    durationSec: safeDuration,
    requesterCredits,
    taskCategory,
    executionMode,
    modelParamB: extractModelParamB(model),
    nodeMaxParamsFast: getMaxSafeParamsForNode(worker),
    benchmarkAdmin,
  });
  const {
    workerTierFactor,
    billedDurationSec,
    capabilityUpliftCredits,
    computeUnits,
    creditsTransferred,
    contributionKind,
  } = incentive;

  if (creditsTransferred > 0) {
    stmtDeductCredits.run({ id: requesterNodeId, amount: creditsTransferred });
    stmtAddCredits.run({ id: workerNodeId, amount: creditsTransferred });
  }

  const updatedRequester = stmtFindNodeById.get(requesterNodeId);
  const updatedWorker = stmtFindNodeById.get(workerNodeId);

  const validTokens = Math.max(0, Math.floor(Number(tokensGenerated) || 0));
  if (validTokens >= 5 && safeDuration >= 0.2) {
    const instantTokPerSec = Math.min(250, Math.max(0.05, validTokens / safeDuration));
    const prevTokPerSec = Math.max(0, Number(worker.measured_tok_s) || 0);
    const nextTokPerSec = Number(
      (prevTokPerSec > 0 ? prevTokPerSec * 0.6 + instantTokPerSec * 0.4 : instantTokPerSec).toFixed(2)
    );
    stmtUpdateNodeTokPerSec.run({ id: workerNodeId, measured_tok_s: nextTokPerSec });
  }

  const receiptHash = computeSettlementReceiptHash({
    jobId,
    requesterNodeId,
    workerNodeId,
    model,
    computeUnits,
    creditsTransferred,
    createdAt: now,
  });

  stmtInsertSettlement.run({
    id: jobId,
    session_id: sessionId || null,
    requester_node_id: requesterNodeId,
    worker_node_id: workerNodeId,
    worker_name: worker.name,
    worker_tier: worker.tier,
    worker_tier_factor: workerTierFactor,
    model,
    phase: benchmarkAdmin ? `benchmark-${phase || 'draft'}` : phase || 'draft',
    worker_tflops: Number(workerTflops.toFixed(2)),
    duration_sec: billedDurationSec,
    tokens_generated: Math.max(0, Math.floor(Number(tokensGenerated) || 0)),
    compute_units: computeUnits,
    credits_transferred: creditsTransferred,
    receipt_hash: receiptHash,
    contribution_kind: contributionKind,
    capability_uplift_credits: capabilityUpliftCredits,
    accepted_contribution: 0,
    accepted_bonus_credits: 0,
    accepted_at: null,
    created_at: now,
  });

  return {
    jobId,
    sessionId: sessionId || null,
    requesterNodeId,
    workerNodeId,
    workerName: worker.name,
    workerTier: worker.tier,
    workerTierFactor,
    model,
    phase: benchmarkAdmin ? `benchmark-${phase || 'draft'}` : phase || 'draft',
    workerTflops: Number(workerTflops.toFixed(2)),
    durationSec: billedDurationSec,
    tokensGenerated: Math.max(0, Math.floor(Number(tokensGenerated) || 0)),
    computeUnits,
    creditsTransferred,
    receiptHash,
    contributionKind,
    capabilityUpliftCredits,
    acceptedContribution: false,
    acceptedBonusCredits: 0,
    acceptedAt: null,
    benchmarkAdmin: Boolean(benchmarkAdmin),
    requesterBalanceAfter: Number(Number(updatedRequester.credits).toFixed(6)),
    workerBalanceAfter: Number(Number(updatedWorker.credits).toFixed(6)),
    createdAt: now,
  };
});

/**
 * HATR Fase 5 (Pilastro E) — Transazione atomica SQLite idempotente per accreditare il bonus
 * di contributo accettato dall'oracolo deterministico del richiedente (zero-sum requester -> worker).
 */
const acceptContributionBonusTx = db.transaction((params) => {
  const { jobId, requesterNodeId, kind, now = Date.now() } = params;

  const existing = stmtFindSettlementById.get(jobId);
  if (!existing) {
    const err = new Error('Settlement del job non trovato.');
    err.code = 'SETTLEMENT_NOT_FOUND';
    err.httpStatus = 404;
    throw err;
  }

  if (existing.requesterNodeId !== requesterNodeId) {
    const err = new Error('Solo il nodo richiedente originario del job puo\' attestare il contributo accettato.');
    err.code = 'CONTRIBUTION_FORBIDDEN';
    err.httpStatus = 403;
    throw err;
  }

  const normalizedKind = normalizeAcceptedContributionKind(kind);

  if (Boolean(existing.acceptedContribution)) {
    const reqRow = stmtFindNodeById.get(requesterNodeId);
    const wrkRow = stmtFindNodeById.get(existing.workerNodeId);
    return {
      accepted: true,
      alreadyAccepted: true,
      jobId,
      requesterNodeId,
      workerNodeId: existing.workerNodeId,
      contributionKind: existing.contributionKind || normalizedKind,
      bonusCreditsTransferred: 0,
      requesterBalanceAfter: reqRow ? Number(Number(reqRow.credits).toFixed(6)) : undefined,
      workerBalanceAfter: wrkRow ? Number(Number(wrkRow.credits).toFixed(6)) : undefined,
      settlement: enrichSettlementRow(existing),
    };
  }

  const requester = stmtFindNodeById.get(requesterNodeId);
  const worker = stmtFindNodeById.get(existing.workerNodeId);
  if (!requester || !worker) {
    const err = new Error('Nodo richiedente o worker non trovato durante l\'accredito del bonus.');
    err.code = 'NODE_NOT_FOUND';
    err.httpStatus = 404;
    throw err;
  }

  const isBenchmarkSettlement = String(existing.phase || '').startsWith('benchmark-');
  const targetBonus = ACCEPTED_CONTRIBUTION_BONUS_BY_KIND[normalizedKind] || 0.35;
  const availableCredits = Math.max(0, Number(requester.credits) || 0);
  const bonusCreditsTransferred = isBenchmarkSettlement
    ? 0
    : Number(Math.min(targetBonus, availableCredits).toFixed(6));
  const bonusComputeUnits = Number(bonusCreditsTransferred.toFixed(4));

  if (bonusCreditsTransferred > 0) {
    stmtDeductCredits.run({ id: requesterNodeId, amount: bonusCreditsTransferred });
    stmtAddCredits.run({ id: existing.workerNodeId, amount: bonusCreditsTransferred });
  }

  const nextComputeUnits = Number(
    ((Number(existing.computeUnits) || 0) + bonusComputeUnits).toFixed(4)
  );
  const nextCreditsTransferred = Number(
    ((Number(existing.creditsTransferred) || 0) + bonusCreditsTransferred).toFixed(6)
  );
  const nextReceiptHash = computeSettlementReceiptHash({
    jobId,
    requesterNodeId,
    workerNodeId: existing.workerNodeId,
    model: existing.model,
    computeUnits: nextComputeUnits,
    creditsTransferred: nextCreditsTransferred,
    createdAt: existing.createdAt,
  });

  stmtAcceptSettlement.run({
    id: jobId,
    compute_units: nextComputeUnits,
    credits_transferred: nextCreditsTransferred,
    receipt_hash: nextReceiptHash,
    contribution_kind: normalizedKind,
    accepted_bonus_credits: bonusCreditsTransferred,
    accepted_at: now,
  });

  recordPeerTrustOutcome(existing.workerNodeId, 'accepted', now);

  const updatedRequester = stmtFindNodeById.get(requesterNodeId);
  const updatedWorker = stmtFindNodeById.get(existing.workerNodeId);
  const updatedSettlement = enrichSettlementRow(stmtFindSettlementById.get(jobId));

  return {
    accepted: true,
    alreadyAccepted: false,
    jobId,
    requesterNodeId,
    workerNodeId: existing.workerNodeId,
    contributionKind: normalizedKind,
    bonusCreditsTransferred,
    requesterBalanceAfter: Number(Number(updatedRequester.credits).toFixed(6)),
    workerBalanceAfter: Number(Number(updatedWorker.credits).toFixed(6)),
    settlement: updatedSettlement,
  };
});

/**
 * Invia un payload JSON sicuro su un socket WebSocket aperto.
 */
function sendWsJson(ws, data) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(data));
  }
}

/**
 * Rimuove un job attivo e pulisce timeout e riferimenti.
 */
function releaseActiveJob(jobId) {
  const job = activeJobs.get(jobId);
  if (!job) return null;
  if (job.timeoutHandle) {
    clearTimeout(job.timeoutHandle);
    job.timeoutHandle = null;
  }
  activeJobs.delete(jobId);
  if (job.requestId) {
    requestIdToJobId.delete(job.requestId);
  }
  const worker = activeWorkers.get(job.workerNodeId);
  if (worker) {
    worker.busyJobs.delete(jobId);
  }
  return job;
}

/**
 * Arma (o rinnova durante lo streaming) il timer di stallo limitato al tetto massimo `JOB_MAX_DURATION_MS`.
 */
function armRunningJobTimeout(job, onTimeout) {
  if (!job) return;
  if (job.timeoutHandle) {
    clearTimeout(job.timeoutHandle);
    job.timeoutHandle = null;
  }
  const now = Date.now();
  const elapsed = Math.max(0, now - (job.startedAt || now));
  const remainingMax = Math.max(1000, JOB_MAX_DURATION_MS - elapsed);
  const delayMs = Math.min(JOB_TIMEOUT_MS, remainingMax);
  job.onTimeout = onTimeout;
  job.lastTimeoutArmAt = now;
  job.timeoutHandle = setTimeout(() => {
    const timedOut = releaseActiveJob(job.jobId);
    if (!timedOut) return;
    onTimeout(timedOut);
  }, delayMs);
}

/**
 * Ritorna le statistiche aggregate correnti della rete SYND, inclusa la potenza di calcolo live calibrata.
 */
function getNetworkStats(now = Date.now()) {
  const cutoff = now - ONLINE_THRESHOLD_MS;
  const row = stmtStats.get({ cutoff });
  const settlementTotals = stmtSettlementStats.get();

  let readyWorkerNodes = 0;
  let readyTrainingNodes = 0;
  for (const worker of activeWorkers.values()) {
    if (
      worker.ws &&
      worker.ws.readyState === 1 &&
      worker.isSharing &&
      worker.ollamaRunning &&
      Array.isArray(worker.models) &&
      worker.models.length > 0
    ) {
      readyWorkerNodes += 1;
    }
    if (worker.ws && worker.ws.readyState === 1 && worker.isSharing && worker.trainingCapable) {
      readyTrainingNodes += 1;
    }
  }

  const liveCpuCores = Number(row.liveCpuCores) || 0;
  const liveRamGb = Number(Number(row.liveRamGb || 0).toFixed(1));
  const liveVramGb = Number(Number(row.liveVramGb || 0).toFixed(1));
  const liveMeasuredCpuGflops = Number(Number(row.liveMeasuredCpuGflops || 0).toFixed(1));
  const liveEstimatedTflops = Number(Number(row.liveEstimatedTflops || 0).toFixed(2));

  const sharingCpuCores = Number(row.sharingCpuCores) || 0;
  const sharingRamGb = Number(Number(row.sharingRamGb || 0).toFixed(1));
  const sharingVramGb = Number(Number(row.sharingVramGb || 0).toFixed(1));
  const sharingMeasuredCpuGflops = Number(Number(row.sharingMeasuredCpuGflops || 0).toFixed(1));
  const sharingEstimatedTflops = Number(Number(row.sharingEstimatedTflops || 0).toFixed(2));

  return {
    totalNodes: row.totalNodes,
    onlineNodes: row.onlineNodes,
    sharingNodes: row.sharingNodes,
    readyWorkerNodes,
    readyTrainingNodes,
    activeRemoteJobs: activeJobs.size,
    totalSettledTasks: Number(settlementTotals?.totalSettledTasks || 0),
    totalComputeCreditsSettled: Number(
      Number(settlementTotals?.totalComputeCreditsSettled || 0).toFixed(6)
    ),
    totalCredits: Number(Number(row.totalCredits).toFixed(6)),
    liveCpuCores,
    liveRamGb,
    liveVramGb,
    liveMeasuredCpuGflops,
    liveEstimatedTflops,
    sharingCpuCores,
    sharingRamGb,
    sharingVramGb,
    sharingMeasuredCpuGflops,
    sharingEstimatedTflops,
  };
}

function getActiveJobsSnapshot() {
  const jobs = [];
  for (const job of activeJobs.values()) {
    jobs.push({
      jobId: job.jobId,
      requesterNodeId: job.requesterNodeId,
      workerNodeId: job.workerNodeId,
      workerName: job.workerName || job.workerNodeId,
      workerTier: job.workerTier || 'C',
      model: job.model,
      phase: job.phase || 'draft',
      swarmId: job.swarmId || null,
      subtaskId: job.subtaskId || null,
      subtaskLabel: job.subtaskLabel || null,
      state: job.state || 'running',
      startedAt: job.startedAt,
      lastChunkAt: job.lastChunkAt || null,
      chunksReceived: Number(job.chunksReceived || 0),
      charsReceived: Number(job.charsReceived || 0),
      e2e: Boolean(job.e2e),
    });
  }
  return jobs;
}

function getNodeCreditBreakdown(nodeRow) {
  const summary = stmtNodeSettlementSummary.get({ nodeId: nodeRow.id });
  return {
    creditsTimeForCompute: Number(Number(nodeRow.time_for_compute_credits || 0).toFixed(6)),
    creditsEarnedFromCompute: Number(Number(summary?.creditsEarnedFromCompute || 0).toFixed(6)),
    creditsSpentOnCompute: Number(Number(summary?.creditsSpentOnCompute || 0).toFixed(6)),
  };
}

/**
 * Formatta un record DB nel payload JSON esposto al client.
 */
function serializeNode(row, now = Date.now()) {
  const isOnline = now - row.last_heartbeat <= ONLINE_THRESHOLD_MS;
  const liveWorker = activeWorkers.get(row.id);
  const workerReady = Boolean(
    liveWorker &&
    liveWorker.ws &&
    liveWorker.ws.readyState === 1 &&
    liveWorker.isSharing &&
    liveWorker.ollamaRunning &&
    liveWorker.models.length > 0
  );
  const trainingReady = Boolean(
    liveWorker && liveWorker.ws && liveWorker.ws.readyState === 1 && liveWorker.isSharing && liveWorker.trainingCapable
  );
  const breakdown = getNodeCreditBreakdown(row);

  const liveBackend = String(
    liveWorker?.workerBackend || row.worker_backend || 'ollama'
  ).toLowerCase();
  const liveGpuCount = Math.max(1, Number(liveWorker?.gpuCount || row.gpu_count || 1));
  const maxConcurrentJobs = computeWorkerMaxConcurrentJobs(liveWorker, row);

  const maxParamsFast = getMaxSafeParamsForNode(row);
  const maxParamsUsable = getMaxUsableParamsForNode(row);
  const workerModels = liveWorker ? liveWorker.models : [];
  const computedOffloadModels = workerModels.filter((m) => {
    if (isFimCompletionOnlyModel(m)) return false;
    const pb = extractModelParamB(m);
    return pb > maxParamsFast && pb <= maxParamsUsable;
  });
  const offloadModels =
    liveWorker && Array.isArray(liveWorker.offloadModels) && liveWorker.offloadModels.length > 0
      ? liveWorker.offloadModels
      : computedOffloadModels;

  return {
    nodeId: row.id,
    name: row.name,
    cpuModel: row.cpu_model,
    cpuCores: row.cpu_cores,
    ramGb: row.ram_gb,
    gpuName: row.gpu_name,
    gpuVramGb: row.gpu_vram_gb,
    gpuCount: liveGpuCount,
    workerBackend: liveBackend,
    maxConcurrentJobs,
    measuredCpuGflops: Number(Number(row.measured_cpu_gflops || 0).toFixed(1)),
    estimatedTflops: Number(Number(row.estimated_tflops || 0).toFixed(2)),
    measuredTokPerSec: Number(Number(row.measured_tok_s || 0).toFixed(2)),
    maxParamsFast,
    maxParamsUsable,
    memoryOffloadCapable: maxParamsUsable > maxParamsFast,
    tier: row.tier,
    credits: Number(Number(row.credits).toFixed(6)),
    creditsTimeForCompute: breakdown.creditsTimeForCompute,
    creditsEarnedFromCompute: breakdown.creditsEarnedFromCompute,
    creditsSpentOnCompute: breakdown.creditsSpentOnCompute,
    isSharing: Boolean(row.is_sharing),
    isOnline,
    verifiedIdentity: Boolean(row.public_key),
    e2eReady: Boolean(liveWorker && liveWorker.e2ePublicKey),
    workerReady,
    trainingReady,
    trainingBackends: liveWorker && Array.isArray(liveWorker.trainingBackends) ? liveWorker.trainingBackends : [],
    trainingVramGb: liveWorker ? Number(liveWorker.trainingVramGb || 0) : 0,
    busyTraining: Boolean(liveWorker && liveWorker.busyTrainingJobId),
    models: workerModels,
    offloadModels,
    busyJobs: liveWorker ? liveWorker.busyJobs.size : 0,
    lastHeartbeat: row.last_heartbeat,
    createdAt: row.created_at,
  };
}

const allowedOrigins =
  CORS_ORIGIN === '*'
    ? '*'
    : CORS_ORIGIN.split(',')
      .map((o) => o.trim())
      .filter(Boolean);

const app = express();
app.use(
  cors({
    origin: allowedOrigins === '*' ? true : allowedOrigins,
  })
);
app.use(express.json({ limit: MAX_BODY_SIZE }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 24 * 1024 * 1024 });

// Keepalive ping/pong ogni 25s per evitare timeout su proxy HTTPS/WSS pubblici
const wsKeepaliveTimer = setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    try {
      client.ping();
    } catch {
      // Ignora errori su socket in chiusura
    }
  }
}, WS_PING_INTERVAL_MS);

// Mantiene online i nodi con WebSocket attivo (senza accreditare Sharing Credits)
const wsPresenceTimer = setInterval(() => {
  const now = Date.now();
  let touched = 0;
  for (const worker of activeWorkers.values()) {
    if (worker.ws && worker.ws.readyState === 1) {
      stmtTouchHeartbeat.run({ id: worker.nodeId, last_heartbeat: now });
      touched += 1;
    }
  }
  if (touched > 0) {
    broadcastNetworkUpdate('network-update');
  }
}, 10_000);

// Finche' ci sono job attivi, invia telemetria live leggera (solo snapshot activeJobs, nessuna query SQLite)
const wsActiveJobsTimer = setInterval(() => {
  if (activeJobs.size === 0 || wss.clients.size === 0) return;
  broadcastActiveJobsUpdate();
}, 1500);

server.on('close', () => {
  clearInterval(wsKeepaliveTimer);
  clearInterval(wsPresenceTimer);
  clearInterval(wsActiveJobsTimer);
});

function broadcastActiveJobsUpdate() {
  if (wss.clients.size === 0) return;
  const payload = JSON.stringify({
    type: 'active-jobs-update',
    activeRemoteJobs: activeJobs.size,
    activeJobs: getActiveJobsSnapshot(),
    timestamp: Date.now(),
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

/**
 * Invia in broadcast gli aggiornamenti di stato rete ai client connessi via WebSocket.
 */
function broadcastNetworkUpdate(eventType = 'network-update') {
  if (wss.clients.size === 0) return;

  const now = Date.now();
  const cutoff = now - ONLINE_THRESHOLD_MS;
  const payload = JSON.stringify({
    type: eventType,
    stats: getNetworkStats(now),
    leaderboard: stmtLeaderboard.all({ cutoff }).map((row) => serializeNode(row, now)),
    networkModels: getNetworkModels(),
    recentSettlements: stmtRecentSettlements.all(15).map(enrichSettlementRow),
    activeJobs: getActiveJobsSnapshot(),
    timestamp: now,
  });

  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

/**
 * Helper condiviso per allocare un micro-task dello Swarm su uno specifico worker e armare timeout/E2E.
 */
function createAndArmSwarmJob(swarm, sub, selected, defaultIndex = 0) {
  const subtaskId =
    typeof sub.subtaskId === 'string' && sub.subtaskId.trim()
      ? sub.subtaskId.trim()
      : `branch-${defaultIndex + 1}`;
  const subtaskLabel =
    typeof sub.label === 'string' && sub.label.trim() ? sub.label.trim() : subtaskId;
  const microtaskHash =
    typeof sub.microtaskHash === 'string' && sub.microtaskHash.trim()
      ? sub.microtaskHash.trim().slice(0, 64)
      : null;
  const subtaskPhase =
    typeof sub.phase === 'string' ? sub.phase : `swarm-${subtaskId}`;

  swarm.subtaskMeta.set(subtaskId, {
    sub,
    label: subtaskLabel,
    microtaskHash,
    phase: subtaskPhase,
    failedWorkerIds: new Set(),
    retries: 0,
  });

  const jobId = crypto.randomUUID();
  const startedAt = Date.now();
  const isE2e = swarm.e2e === true;

  selected.worker.busyJobs.add(jobId);
  swarm.jobIds.add(jobId);

  const swarmJob = {
    jobId,
    requestId: null,
    swarmId: swarm.swarmId,
    taskHash: swarm.taskHash || null,
    subtaskId,
    microtaskHash,
    subtaskLabel,
    sessionId: swarm.sessionId,
    requesterWs: swarm.requesterWs,
    requesterNodeId: swarm.requesterNodeId,
    workerWs: selected.worker.ws,
    workerNodeId: selected.worker.nodeId,
    workerName: selected.row.name,
    workerTier: selected.row.tier,
    model: selected.matchedModel,
    phase: subtaskPhase,
    taskCategory: swarm.taskCategory || null,
    executionMode: swarm.executionMode || 'interactive',
    benchmarkAdmin: Boolean(swarm.benchmarkAdmin),
    e2e: isE2e,
    state: isE2e ? 'awaiting-payload' : 'running',
    requesterE2ePublicKey:
      typeof sub.requesterE2ePublicKey === 'string'
        ? sub.requesterE2ePublicKey.trim()
        : null,
    startedAt,
    lastChunkAt: null,
    chunksReceived: 0,
    charsReceived: 0,
    timeoutHandle: null,
    onTimeout: null,
  };
  activeJobs.set(jobId, swarmJob);
  broadcastActiveJobsUpdate();

  const onSwarmTimeout = (timedOut) => {
    if (timedOut.state === 'running') {
      sendWsJson(timedOut.workerWs, { type: 'worker-task-cancel', jobId });
    }
    handleSwarmSubtaskFailure(
      timedOut,
      timedOut.state === 'awaiting-payload' ? 'PAYLOAD_TIMEOUT' : 'JOB_TIMEOUT',
      timedOut.state === 'awaiting-payload'
        ? 'Timeout invio payload cifrato E2E.'
        : 'Timeout esecuzione subtask nello Swarm.'
    );
    broadcastNetworkUpdate('network-update');
  };

  if (isE2e) {
    swarmJob.onTimeout = onSwarmTimeout;
    swarmJob.timeoutHandle = setTimeout(() => {
      const timedOut = releaseActiveJob(jobId);
      if (timedOut) onSwarmTimeout(timedOut);
    }, PAYLOAD_TIMEOUT_MS);
  } else {
    armRunningJobTimeout(swarmJob, onSwarmTimeout);
  }

  const workerTflops = Math.max(Number(selected.row.estimated_tflops) || 0, MIN_NODE_TFLOPS);

  const assignment = {
    subtaskId,
    ...(microtaskHash ? { microtaskHash } : {}),
    label: subtaskLabel,
    jobId,
    workerNodeId: selected.row.id,
    workerName: selected.row.name,
    workerTier: selected.row.tier,
    workerTflops: Number(workerTflops.toFixed(2)),
    model: selected.matchedModel,
    benchmarkAdmin: Boolean(swarm.benchmarkAdmin),
    ...(isE2e ? { workerE2ePublicKey: selected.worker.e2ePublicKey } : {}),
  };

  const dispatchPayload = isE2e
    ? null
    : {
      workerWs: selected.worker.ws,
      payload: {
        type: 'worker-task-assign',
        jobId,
        model: selected.matchedModel,
        prompt: String(sub.prompt || ''),
        language: swarm.language,
        systemOverride:
          typeof sub.systemOverride === 'string' ? sub.systemOverride : undefined,
        temperature: typeof sub.temperature === 'number' ? sub.temperature : undefined,
        maxTokens: typeof sub.maxTokens === 'number' ? sub.maxTokens : undefined,
        numCtx: typeof sub.numCtx === 'number' ? sub.numCtx : undefined,
      },
    };

  return { assignment, dispatchPayload };
}

/**
 * Estrae il prossimo micro-task dalla coda dinamica dello Swarm e lo assegna al worker appena liberato.
 */
function dispatchNextQueuedSwarmSubtask(swarm, preferredWorkerNodeId = null) {
  if (!swarm || !Array.isArray(swarm.pendingQueue) || swarm.pendingQueue.length === 0) {
    return false;
  }

  let selected = null;
  if (preferredWorkerNodeId) {
    const worker = activeWorkers.get(preferredWorkerNodeId);
    const row = worker ? stmtFindNodeById.get(preferredWorkerNodeId) : null;
    const maxConc = worker && row ? computeWorkerMaxConcurrentJobs(worker, row) : 3;
    if (
      worker &&
      worker.ws &&
      worker.ws.readyState === 1 &&
      worker.isSharing &&
      worker.ollamaRunning &&
      !worker.busyTrainingJobId &&
      worker.busyJobs.size < maxConc &&
      (!swarm.e2e || worker.e2ePublicKey) &&
      row &&
      row.is_sharing
    ) {
      const matchedModel = resolveWorkerModel(
        worker.models,
        row,
        swarm.requestedModel,
        swarm.modelStrategy || 'exact'
      );
      if (matchedModel) {
        selected = { worker, row, matchedModel };
      }
    }
  }

  if (!selected) {
    selected = selectFallbackWorkerForSwarm(swarm, new Set());
  }
  if (!selected) return false;

  const nextSub = swarm.pendingQueue.shift();
  const nextIndex = (swarm.dispatchedCount = (swarm.dispatchedCount || 0) + 1);
  const { assignment, dispatchPayload } = createAndArmSwarmJob(
    swarm,
    nextSub,
    selected,
    nextIndex
  );

  sendWsJson(swarm.requesterWs, {
    type: 'swarm-subtask-assigned',
    swarmId: swarm.swarmId,
    ...(swarm.taskHash ? { taskHash: swarm.taskHash } : {}),
    benchmarkAdmin: Boolean(swarm.benchmarkAdmin),
    ...(swarm.e2e ? { e2e: true } : {}),
    assignment,
  });

  if (dispatchPayload) {
    sendWsJson(dispatchPayload.workerWs, dispatchPayload.payload);
  }
  return true;
}

/**
 * Finalizza uno Swarm parallelo quando tutte le sue subtask sono completate o fallite.
 */
function finalizeSwarmIfDone(swarmId) {
  const swarm = activeSwarms.get(swarmId);
  if (!swarm) return;

  if (swarm.results.length + swarm.errors.length < swarm.totalSubtasks) {
    return;
  }

  activeSwarms.delete(swarmId);

  if (swarm.results.length === 0) {
    sendWsJson(swarm.requesterWs, {
      type: 'swarm-error',
      swarmId,
      code: 'ALL_SUBTASKS_FAILED',
      error: swarm.errors[0]?.error || 'Tutti i nodi dello Swarm hanno restituito un errore.',
    });
    return;
  }

  let totalComputeUnits = 0;
  let totalCreditsTransferred = 0;
  for (const res of swarm.results) {
    totalComputeUnits += res.settlement.computeUnits || 0;
    totalCreditsTransferred += res.settlement.creditsTransferred || 0;
  }

  const requesterRow = stmtFindNodeById.get(swarm.requesterNodeId);
  sendWsJson(swarm.requesterWs, {
    type: 'swarm-complete',
    swarmId,
    ...(swarm.taskHash ? { taskHash: swarm.taskHash } : {}),
    results: swarm.results,
    errors: swarm.errors,
    totalComputeUnits: Number(totalComputeUnits.toFixed(4)),
    totalCreditsTransferred: Number(totalCreditsTransferred.toFixed(6)),
    requesterBalanceAfter: requesterRow
      ? Number(Number(requesterRow.credits).toFixed(6))
      : undefined,
  });
}

/**
 * Registra il fallimento di una singola subtask appartenente a uno Swarm
 * e tenta la riassegnazione automatica a un altro worker se abilitata.
 */
function handleSwarmSubtaskFailure(job, code, error) {
  const swarm = activeSwarms.get(job.swarmId);
  if (!swarm) return;
  swarm.jobIds.delete(job.jobId);

  if (
    job.workerNodeId &&
    code !== 'PAYLOAD_TIMEOUT' &&
    code !== 'SETTLEMENT_ERROR' &&
    code !== 'INVALID_ENCRYPTED_PAYLOAD'
  ) {
    recordPeerTrustOutcome(job.workerNodeId, 'failure');
  }

  const meta = swarm.subtaskMeta?.get(job.subtaskId);
  const canReassign =
    swarm.allowReassign === true &&
    meta &&
    code !== 'SETTLEMENT_ERROR' &&
    code !== 'INVALID_ENCRYPTED_PAYLOAD' &&
    meta.retries < swarm.maxRetriesPerSubtask;

  if (canReassign) {
    if (job.workerNodeId) {
      meta.failedWorkerIds.add(job.workerNodeId);
    }
    const fallback = selectFallbackWorkerForSwarm(swarm, meta.failedWorkerIds);
    if (fallback) {
      meta.retries += 1;
      const newJobId = crypto.randomUUID();
      const startedAt = Date.now();
      const isE2e = swarm.e2e === true;

      fallback.worker.busyJobs.add(newJobId);
      swarm.jobIds.add(newJobId);
      const reassignedJob = {
        jobId: newJobId,
        requestId: null,
        swarmId: swarm.swarmId,
        taskHash: swarm.taskHash || null,
        subtaskId: job.subtaskId,
        microtaskHash: meta.microtaskHash || job.microtaskHash || null,
        subtaskLabel: meta.label,
        sessionId: swarm.sessionId,
        requesterWs: swarm.requesterWs,
        requesterNodeId: swarm.requesterNodeId,
        workerWs: fallback.worker.ws,
        workerNodeId: fallback.worker.nodeId,
        workerName: fallback.row.name,
        workerTier: fallback.row.tier,
        model: fallback.matchedModel,
        phase: meta.phase,
        taskCategory: swarm.taskCategory || null,
        executionMode: swarm.executionMode || 'interactive',
        benchmarkAdmin: swarm.benchmarkAdmin === true,
        e2e: isE2e,
        state: isE2e ? 'awaiting-payload' : 'running',
        requesterE2ePublicKey: null,
        startedAt,
        lastChunkAt: null,
        chunksReceived: 0,
        charsReceived: 0,
        timeoutHandle: null,
        onTimeout: null,
      };
      activeJobs.set(newJobId, reassignedJob);
      broadcastActiveJobsUpdate();

      const onSwarmTimeout = (timedOut) => {
        if (timedOut.state === 'running') {
          sendWsJson(timedOut.workerWs, { type: 'worker-task-cancel', jobId: newJobId });
        }
        handleSwarmSubtaskFailure(
          timedOut,
          timedOut.state === 'awaiting-payload' ? 'PAYLOAD_TIMEOUT' : 'JOB_TIMEOUT',
          timedOut.state === 'awaiting-payload'
            ? 'Timeout invio payload cifrato E2E.'
            : 'Timeout esecuzione subtask nello Swarm.'
        );
        broadcastNetworkUpdate('network-update');
      };
      if (isE2e) {
        reassignedJob.onTimeout = onSwarmTimeout;
        reassignedJob.timeoutHandle = setTimeout(() => {
          const timedOut = releaseActiveJob(newJobId);
          if (timedOut) onSwarmTimeout(timedOut);
        }, PAYLOAD_TIMEOUT_MS);
      } else {
        armRunningJobTimeout(reassignedJob, onSwarmTimeout);
      }

      const workerTflops = Math.max(
        Number(fallback.row.estimated_tflops) || 0,
        MIN_NODE_TFLOPS
      );

      sendWsJson(swarm.requesterWs, {
        type: 'swarm-subtask-reassigned',
        swarmId: swarm.swarmId,
        ...(swarm.taskHash ? { taskHash: swarm.taskHash } : {}),
        subtaskId: job.subtaskId,
        ...(meta.microtaskHash ? { microtaskHash: meta.microtaskHash } : {}),
        label: meta.label,
        oldJobId: job.jobId,
        jobId: newJobId,
        workerNodeId: fallback.row.id,
        workerName: fallback.row.name,
        workerTier: fallback.row.tier,
        workerTflops: Number(workerTflops.toFixed(2)),
        model: fallback.matchedModel,
        retryCount: meta.retries,
        reasonCode: code,
        ...(isE2e ? { e2e: true, workerE2ePublicKey: fallback.worker.e2ePublicKey } : {}),
      });

      if (!isE2e) {
        sendWsJson(fallback.worker.ws, {
          type: 'worker-task-assign',
          jobId: newJobId,
          model: fallback.matchedModel,
          prompt: String(meta.sub.prompt || ''),
          language: swarm.language === 'en' ? 'en' : 'it',
          systemOverride:
            typeof meta.sub.systemOverride === 'string'
              ? meta.sub.systemOverride
              : undefined,
          temperature:
            typeof meta.sub.temperature === 'number' ? meta.sub.temperature : undefined,
          maxTokens:
            typeof meta.sub.maxTokens === 'number' ? meta.sub.maxTokens : undefined,
          numCtx:
            typeof meta.sub.numCtx === 'number' ? meta.sub.numCtx : undefined,
        });
      }

      broadcastNetworkUpdate('network-update');
      return;
    }
  }

  swarm.errors.push({
    subtaskId: job.subtaskId,
    jobId: job.jobId,
    code,
    error,
  });
  sendWsJson(job.requesterWs, {
    type: 'swarm-subtask-error',
    swarmId: job.swarmId,
    subtaskId: job.subtaskId,
    jobId: job.jobId,
    code,
    error,
  });
  dispatchNextQueuedSwarmSubtask(swarm);
  finalizeSwarmIfDone(job.swarmId);
}

/**
 * Seleziona un nodo worker GPU compatibile per un job di fine-tuning LoRA/QLoRA
 * garantendo mutua esclusione rigorosa rispetto all'inferenza attiva (`busyJobs.size === 0`).
 */
function selectTrainingWorker({ requesterNodeId, preferredMethod = 'qlora' }) {
  const candidates = [];
  const wantMethod = String(preferredMethod || 'qlora').toLowerCase();

  for (const worker of activeWorkers.values()) {
    if (
      !worker.ws ||
      worker.ws.readyState !== 1 ||
      !worker.isSharing ||
      !worker.trainingCapable ||
      !worker.e2ePublicKey
    ) {
      continue;
    }
    if (worker.nodeId === requesterNodeId) {
      continue;
    }
    if (worker.busyJobs.size > 0 || worker.busyTrainingJobId) {
      continue;
    }

    const row = stmtFindNodeById.get(worker.nodeId);
    if (!row || !row.is_sharing) {
      continue;
    }

    const backends = Array.isArray(worker.trainingBackends)
      ? worker.trainingBackends.map((b) => String(b).toLowerCase())
      : [];
    const methodMatch =
      wantMethod === 'qlora'
        ? backends.includes('qlora') || backends.includes('cuda')
          ? 2
          : backends.includes('lora') || backends.includes('mps')
            ? 1
            : 0
        : backends.includes('lora') || backends.includes('mps') || backends.includes('cuda')
          ? 2
          : 0;
    const vramGb = Math.max(Number(worker.trainingVramGb) || 0, Number(row.gpu_vram_gb) || 0);
    const tflops = Math.max(Number(row.estimated_tflops) || 0, MIN_NODE_TFLOPS);

    candidates.push({
      worker,
      row,
      methodMatch,
      vramGb,
      tflops,
      tierRank: TIER_RANK[row.tier] || 0,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort(
    (a, b) =>
      b.methodMatch - a.methodMatch ||
      b.vramGb - a.vramGb ||
      b.tierRank - a.tierRank ||
      b.tflops - a.tflops ||
      a.worker.nodeId.localeCompare(b.worker.nodeId)
  );
  return candidates[0];
}

function releaseAndSettleTrainingJob(job, { phase = 'lora-training' } = {}) {
  if (!job || job.settled) return null;
  job.settled = true;

  if (job.timeoutHandle) {
    clearTimeout(job.timeoutHandle);
    job.timeoutHandle = null;
  }
  activeTrainingJobs.delete(job.jobId);
  if (job.requestId) {
    trainingRequestIdToJobId.delete(job.requestId);
  }
  const worker = activeWorkers.get(job.workerNodeId);
  if (worker && worker.busyTrainingJobId === job.jobId) {
    worker.busyTrainingJobId = null;
  }

  if (job.state !== 'running') {
    return null;
  }

  const nowTs = Date.now();
  const durationSec = Math.max((nowTs - (job.startedAt || nowTs)) / 1000, 0.1);
  try {
    return settleTaskCreditsTx({
      jobId: job.jobId,
      sessionId: null,
      requesterNodeId: job.requesterNodeId,
      workerNodeId: job.workerNodeId,
      model: job.baseModelHf,
      phase,
      durationSec,
      tokensGenerated: 0,
      now: nowTs,
    });
  } catch (err) {
    console.error('[training-settlement] Errore settlement:', err);
    return null;
  }
}

function armTrainingJobTimeout(job) {
  if (!job || job.settled) return;
  if (job.timeoutHandle) {
    clearTimeout(job.timeoutHandle);
    job.timeoutHandle = null;
  }
  const now = Date.now();
  job.lastTimeoutArmAt = now;
  const elapsed = Math.max(0, now - (job.startedAt || now));
  const maxMs = Math.min(TRAINING_MAX_DURATION_MS, Math.max(60_000, Number(job.maxDurationMs) || TRAINING_MAX_DURATION_MS));
  const remainingMax = Math.max(1000, maxMs - elapsed);
  const delayMs = Math.min(TRAINING_INACTIVITY_TIMEOUT_MS, remainingMax);

  job.timeoutHandle = setTimeout(() => {
    const settlement = releaseAndSettleTrainingJob(job, { phase: 'lora-training-timeout' });
    sendWsJson(job.workerWs, {
      type: 'worker-training-cancel',
      jobId: job.jobId,
    });
    sendWsJson(job.requesterWs, {
      type: 'training-error',
      requestId: job.requestId,
      jobId: job.jobId,
      code: 'TRAINING_TIMEOUT',
      error: 'Timeout di inattività o durata massima raggiunta per il training remoto.',
      ...(settlement ? { settlement } : {}),
    });
    broadcastNetworkUpdate('network-update');
  }, delayMs);
}

/**
 * Pulisce lo stato quando un socket WebSocket si disconnette (worker o richiedente).
 */
function cleanupWorkerDisconnect(ws) {
  const disconnectedNodeId = wsToNodeId.get(ws);
  let stateChanged = false;

  if (disconnectedNodeId) {
    const existing = activeWorkers.get(disconnectedNodeId);
    if (existing && existing.ws === ws) {
      activeWorkers.delete(disconnectedNodeId);
      stateChanged = true;
    }
  }

  for (const [swarmId, swarm] of Array.from(activeSwarms.entries())) {
    if (swarm.requesterWs === ws) {
      activeSwarms.delete(swarmId);
    }
  }

  for (const [jobId, job] of Array.from(activeJobs.entries())) {
    if (job.workerWs === ws) {
      releaseActiveJob(jobId);
      if (job.swarmId) {
        handleSwarmSubtaskFailure(
          job,
          'WORKER_DISCONNECTED',
          'Il nodo worker remoto si è disconnesso durante l’elaborazione.'
        );
      } else {
        recordPeerTrustOutcome(job.workerNodeId, 'failure');
        sendWsJson(job.requesterWs, {
          type: 'task-error',
          requestId: job.requestId,
          jobId,
          code: 'WORKER_DISCONNECTED',
          error: 'Il nodo worker remoto si è disconnesso durante l’elaborazione.',
        });
      }
      stateChanged = true;
    } else if (job.requesterWs === ws) {
      releaseActiveJob(jobId);
      sendWsJson(job.workerWs, {
        type: 'worker-task-cancel',
        jobId,
      });
      stateChanged = true;
    }
  }

  for (const [jobId, tJob] of Array.from(activeTrainingJobs.entries())) {
    if (tJob.workerWs === ws) {
      recordPeerTrustOutcome(tJob.workerNodeId, 'failure');
      const settlement = releaseAndSettleTrainingJob(tJob, { phase: 'lora-training-disconnected' });
      sendWsJson(tJob.requesterWs, {
        type: 'training-error',
        requestId: tJob.requestId,
        jobId,
        code: 'WORKER_DISCONNECTED',
        error: 'Il nodo worker GPU si è disconnesso durante il fine-tuning.',
        ...(settlement ? { settlement } : {}),
      });
      stateChanged = true;
    } else if (tJob.requesterWs === ws) {
      releaseAndSettleTrainingJob(tJob, { phase: 'lora-training-requester-left' });
      sendWsJson(tJob.workerWs, {
        type: 'worker-training-cancel',
        jobId,
      });
      stateChanged = true;
    }
  }

  if (stateChanged) {
    broadcastNetworkUpdate('network-update');
  }
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  const now = Date.now();
  const cutoff = now - ONLINE_THRESHOLD_MS;
  ws.send(
    JSON.stringify({
      type: 'network-snapshot',
      stats: getNetworkStats(now),
      leaderboard: stmtLeaderboard.all({ cutoff }).map((row) => serializeNode(row, now)),
      networkModels: getNetworkModels(),
      recentSettlements: stmtRecentSettlements.all(15).map(enrichSettlementRow),
      activeJobs: getActiveJobsSnapshot(),
      timestamp: now,
    })
  );

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    // 1. Annuncio capacità worker live
    if (msg.type === 'worker-hello') {
      const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
      if (!nodeId) return;

      const nodeRow = stmtFindNodeById.get(nodeId);
      if (!nodeRow) return;

      const token =
        typeof msg.authToken === 'string' ? msg.authToken.trim() : wsAuthTokens.get(ws);
      if (!verifyNodeAuth(nodeRow, token)) {
        sendWsJson(ws, {
          type: 'auth-error',
          code: 'UNAUTHORIZED',
          error: 'Token di autenticazione nodo non valido per worker-hello.',
        });
        return;
      }
      if (token) {
        wsAuthTokens.set(ws, token);
      }

      const models = Array.isArray(msg.models)
        ? Array.from(new Set(msg.models.map((m) => String(m).trim()).filter(Boolean)))
        : [];
      const offloadModels = Array.isArray(msg.offloadModels)
        ? Array.from(new Set(msg.offloadModels.map((m) => String(m).trim()).filter(Boolean)))
        : [];
      const prev = activeWorkers.get(nodeId);
      const busyJobs = prev && prev.ws === ws ? prev.busyJobs : new Set();
      const busyTrainingJobId = prev && prev.ws === ws ? prev.busyTrainingJobId || null : null;

      const e2ePublicKey =
        typeof msg.e2ePublicKey === 'string' && msg.e2ePublicKey.trim()
          ? msg.e2ePublicKey.trim()
          : null;

      const rawBackend = typeof msg.workerBackend === 'string' ? msg.workerBackend.trim().toLowerCase() : '';
      const workerBackend = ['ollama', 'vllm', 'sglang', 'openai'].includes(rawBackend)
        ? rawBackend
        : String(nodeRow.worker_backend || 'ollama');
      const parsedHelloGpu = Number(msg.gpuCount);
      const gpuCount =
        Number.isFinite(parsedHelloGpu) && parsedHelloGpu >= 1
          ? Math.min(32, Math.round(parsedHelloGpu))
          : Math.max(1, Number(nodeRow.gpu_count || 1));
      const parsedHelloConc = Number(msg.maxConcurrentJobs);
      const maxConcurrentJobs =
        Number.isFinite(parsedHelloConc) && parsedHelloConc >= 1
          ? Math.min(16, Math.round(parsedHelloConc))
          : undefined;
      const trainingCapable = Boolean(msg.trainingCapable);
      const trainingBackends = Array.isArray(msg.trainingBackends)
        ? Array.from(new Set(msg.trainingBackends.map((b) => String(b).trim().toLowerCase()).filter(Boolean)))
        : [];
      const parsedTrainVram = Number(msg.trainingVramGb);
      const trainingVramGb =
        Number.isFinite(parsedTrainVram) && parsedTrainVram > 0
          ? Number(parsedTrainVram.toFixed(1))
          : Number(nodeRow.gpu_vram_gb || 0);

      wsToNodeId.set(ws, nodeId);
      stmtTouchHeartbeat.run({ id: nodeId, last_heartbeat: Date.now() });
      activeWorkers.set(nodeId, {
        ws,
        nodeId,
        isSharing: Boolean(msg.isSharing) && Boolean(nodeRow.is_sharing),
        ollamaRunning: Boolean(msg.ollamaRunning),
        models,
        offloadModels,
        e2ePublicKey,
        workerBackend,
        gpuCount,
        maxConcurrentJobs,
        trainingCapable,
        trainingBackends,
        trainingVramGb,
        busyTrainingJobId,
        busyJobs,
        updatedAt: Date.now(),
      });

      broadcastNetworkUpdate('network-update');
      return;
    }

    // 2. Richiesta di Task Routing singolo da un nodo richiedente
    if (msg.type === 'task-request') {
      const requestId = typeof msg.requestId === 'string' ? msg.requestId.trim() : '';
      const requesterNodeId =
        typeof msg.requesterNodeId === 'string' ? msg.requesterNodeId.trim() : '';
      const isE2e = msg.e2e === true;
      const requesterE2ePublicKey =
        typeof msg.requesterE2ePublicKey === 'string'
          ? msg.requesterE2ePublicKey.trim()
          : '';
      const prompt = typeof msg.prompt === 'string' ? msg.prompt : '';
      const requestedModel = typeof msg.model === 'string' ? msg.model.trim() : '';

      if (
        !requestId ||
        !requesterNodeId ||
        !requestedModel ||
        (isE2e ? !requesterE2ePublicKey : !prompt.trim())
      ) {
        sendWsJson(ws, {
          type: 'task-error',
          requestId,
          code: 'INVALID_REQUEST',
          error: 'Parametri task-request non validi o incompleti.',
        });
        return;
      }

      const requester = stmtFindNodeById.get(requesterNodeId);
      if (!requester) {
        sendWsJson(ws, {
          type: 'task-error',
          requestId,
          code: 'NODE_NOT_REGISTERED',
          error: 'Nodo richiedente non registrato sul server SYND.',
        });
        return;
      }

      const benchmarkAdmin = verifyBenchmarkAdminToken(msg.benchmarkAdminToken);
      if (benchmarkAdmin && !isE2e) {
        sendWsJson(ws, {
          type: 'task-error',
          requestId,
          code: 'E2E_REQUIRED',
          error: 'I task benchmark admin richiedono cifratura E2E.',
        });
        return;
      }
      const token =
        typeof msg.authToken === 'string' ? msg.authToken.trim() : wsAuthTokens.get(ws);
      if (!benchmarkAdmin && !verifyNodeAuth(requester, token)) {
        sendWsJson(ws, {
          type: 'task-error',
          requestId,
          code: 'UNAUTHORIZED',
          error: 'Identità nodo non autorizzata (token mancante o non valido).',
        });
        return;
      }

      if (!checkRateLimit(requesterNodeId)) {
        sendWsJson(ws, {
          type: 'task-error',
          requestId,
          code: 'RATE_LIMITED',
          error: 'Limite richieste al minuto superato. Riprova tra qualche secondo.',
        });
        return;
      }

      if (!benchmarkAdmin && (Number(requester.credits) || 0) < MIN_CREDITS_TO_ROUTE) {
        sendWsJson(ws, {
          type: 'task-error',
          requestId,
          code: 'INSUFFICIENT_CREDITS',
          error: `Crediti SYND insufficienti (${Number(requester.credits || 0).toFixed(4)} SYND). Attiva la Sharing Mode per accumulare almeno ${MIN_CREDITS_TO_ROUTE} SYND.`,
        });
        return;
      }

      const taskCategory = normalizeTaskCategory(msg.taskCategory);
      const executionMode = normalizeExecutionMode(msg.executionMode);
      const selected = selectBestWorker({
        requesterNodeId,
        requestedModel,
        excludeNodeIds: msg.excludeNodeIds,
        requireE2e: isE2e,
        modelStrategy: msg.modelStrategy === 'best-fit' ? 'best-fit' : 'exact',
        taskCategory,
        executionMode,
      });

      if (!selected) {
        sendWsJson(ws, {
          type: 'task-error',
          requestId,
          code: isE2e ? 'NO_E2E_WORKERS_AVAILABLE' : 'NO_WORKERS_AVAILABLE',
          error: isE2e
            ? `Nessun nodo worker E2E in Sharing Mode ha il modello '${requestedModel}' disponibile al momento.`
            : `Nessun nodo worker in Sharing Mode ha il modello '${requestedModel}' disponibile al momento.`,
        });
        return;
      }

      const jobId = crypto.randomUUID();
      const startedAt = Date.now();
      selected.worker.busyJobs.add(jobId);
      const singleJob = {
        jobId,
        requestId,
        sessionId: typeof msg.sessionId === 'string' ? msg.sessionId : null,
        requesterWs: ws,
        requesterNodeId,
        workerWs: selected.worker.ws,
        workerNodeId: selected.worker.nodeId,
        workerName: selected.row.name,
        workerTier: selected.row.tier,
        model: selected.matchedModel,
        phase: typeof msg.phase === 'string' ? msg.phase : 'draft',
        taskCategory: taskCategory || null,
        executionMode: executionMode || 'interactive',
        benchmarkAdmin,
        e2e: isE2e,
        state: isE2e ? 'awaiting-payload' : 'running',
        requesterE2ePublicKey: isE2e ? requesterE2ePublicKey : null,
        startedAt,
        lastChunkAt: null,
        chunksReceived: 0,
        charsReceived: 0,
        timeoutHandle: null,
        onTimeout: null,
      };
      activeJobs.set(jobId, singleJob);
      requestIdToJobId.set(requestId, jobId);
      broadcastActiveJobsUpdate();

      const onSingleTaskTimeout = (timedOut) => {
        if (timedOut.state === 'running') {
          recordPeerTrustOutcome(timedOut.workerNodeId, 'failure');
          sendWsJson(timedOut.workerWs, { type: 'worker-task-cancel', jobId });
        }
        sendWsJson(timedOut.requesterWs, {
          type: 'task-error',
          requestId: timedOut.requestId,
          jobId,
          code: timedOut.state === 'awaiting-payload' ? 'PAYLOAD_TIMEOUT' : 'JOB_TIMEOUT',
          error:
            timedOut.state === 'awaiting-payload'
              ? 'Timeout invio payload cifrato E2E.'
              : 'Timeout esecuzione task sul nodo remoto.',
        });
        broadcastNetworkUpdate('network-update');
      };
      if (isE2e) {
        singleJob.onTimeout = onSingleTaskTimeout;
        singleJob.timeoutHandle = setTimeout(() => {
          const timedOut = releaseActiveJob(jobId);
          if (timedOut) onSingleTaskTimeout(timedOut);
        }, PAYLOAD_TIMEOUT_MS);
      } else {
        armRunningJobTimeout(singleJob, onSingleTaskTimeout);
      }

      const workerTflops = Math.max(
        Number(selected.row.estimated_tflops) || 0,
        MIN_NODE_TFLOPS
      );

      sendWsJson(ws, {
        type: 'task-assigned',
        requestId,
        jobId,
        workerNodeId: selected.row.id,
        workerName: selected.row.name,
        workerTier: selected.row.tier,
        workerTflops: Number(workerTflops.toFixed(2)),
        model: selected.matchedModel,
        ...(isE2e
          ? { e2e: true, workerE2ePublicKey: selected.worker.e2ePublicKey }
          : {}),
        benchmarkAdmin,
      });

      if (!isE2e) {
        sendWsJson(selected.worker.ws, {
          type: 'worker-task-assign',
          jobId,
          model: selected.matchedModel,
          prompt,
          language: msg.language === 'en' ? 'en' : 'it',
          systemOverride:
            typeof msg.systemOverride === 'string' ? msg.systemOverride : undefined,
          temperature:
            typeof msg.temperature === 'number' ? msg.temperature : undefined,
          maxTokens: typeof msg.maxTokens === 'number' ? msg.maxTokens : undefined,
          numCtx: typeof msg.numCtx === 'number' ? msg.numCtx : undefined,
          ...(msg.jsonSchema && typeof msg.jsonSchema === 'object' && !Array.isArray(msg.jsonSchema)
            ? { jsonSchema: msg.jsonSchema }
            : {}),
          ...(Array.isArray(msg.images) && msg.images.length > 0
            ? { images: msg.images }
            : {}),
        });
      }

      broadcastNetworkUpdate('network-update');
      return;
    }

    // 2a. Consegna payload cifrato E2E dopo l'allocazione cieca del worker
    if (msg.type === 'task-payload') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId.trim() : '';
      const job = activeJobs.get(jobId);
      if (
        !job ||
        job.requesterWs !== ws ||
        !job.e2e ||
        job.state !== 'awaiting-payload'
      ) {
        return;
      }

      const env = msg.encryptedPayload;
      if (!env || typeof env.iv !== 'string' || typeof env.ciphertext !== 'string') {
        releaseActiveJob(jobId);
        sendWsJson(ws, {
          type: 'task-error',
          requestId: job.requestId,
          jobId,
          code: 'INVALID_ENCRYPTED_PAYLOAD',
          error: 'Payload E2E mancante o non valido.',
        });
        return;
      }

      job.state = 'running';
      job.startedAt = Date.now();
      armRunningJobTimeout(job, (timedOut) => {
        sendWsJson(timedOut.workerWs, { type: 'worker-task-cancel', jobId });
        sendWsJson(timedOut.requesterWs, {
          type: 'task-error',
          requestId: timedOut.requestId,
          jobId,
          code: 'JOB_TIMEOUT',
          error: 'Timeout esecuzione task sul nodo remoto.',
        });
        broadcastNetworkUpdate('network-update');
      });

      sendWsJson(job.workerWs, {
        type: 'worker-task-assign',
        jobId,
        model: job.model,
        e2e: true,
        requesterE2ePublicKey:
          typeof msg.requesterE2ePublicKey === 'string' && msg.requesterE2ePublicKey
            ? msg.requesterE2ePublicKey
            : job.requesterE2ePublicKey,
        encryptedPayload: {
          iv: env.iv,
          ciphertext: env.ciphertext,
        },
      });
      return;
    }

    // 2b. Richiesta Parallel Swarm Fan-Out su piu' worker simultanei
    if (msg.type === 'swarm-request') {
      const swarmId = typeof msg.swarmId === 'string' ? msg.swarmId.trim() : '';
      const taskHash =
        typeof msg.taskHash === 'string' && msg.taskHash.trim()
          ? msg.taskHash.trim().slice(0, 64)
          : null;
      const allowReassign = msg.allowReassign === true;
      const requesterNodeId =
        typeof msg.requesterNodeId === 'string' ? msg.requesterNodeId.trim() : '';
      const requestedModel = typeof msg.model === 'string' ? msg.model.trim() : '';
      const rawSubtasks = Array.isArray(msg.subtasks) ? msg.subtasks : [];
      const isE2e = msg.e2e === true;

      if (!swarmId || !requesterNodeId || !requestedModel || rawSubtasks.length === 0) {
        sendWsJson(ws, {
          type: 'swarm-error',
          swarmId,
          code: 'INVALID_REQUEST',
          error: 'Parametri swarm-request non validi o subtasks mancanti.',
        });
        return;
      }

      const requester = stmtFindNodeById.get(requesterNodeId);
      if (!requester) {
        sendWsJson(ws, {
          type: 'swarm-error',
          swarmId,
          code: 'NODE_NOT_REGISTERED',
          error: 'Nodo richiedente non registrato sul server SYND.',
        });
        return;
      }

      const benchmarkAdmin = verifyBenchmarkAdminToken(msg.benchmarkAdminToken);
      if (benchmarkAdmin && !isE2e) {
        sendWsJson(ws, {
          type: 'swarm-error',
          swarmId,
          code: 'E2E_REQUIRED',
          error: 'I task Swarm benchmark admin richiedono cifratura E2E.',
        });
        return;
      }
      const token =
        typeof msg.authToken === 'string' ? msg.authToken.trim() : wsAuthTokens.get(ws);
      if (!benchmarkAdmin && !verifyNodeAuth(requester, token)) {
        sendWsJson(ws, {
          type: 'swarm-error',
          swarmId,
          code: 'UNAUTHORIZED',
          error: 'Identità nodo non autorizzata (token mancante o non valido).',
        });
        return;
      }

      if (!checkRateLimit(requesterNodeId)) {
        sendWsJson(ws, {
          type: 'swarm-error',
          swarmId,
          code: 'RATE_LIMITED',
          error: 'Limite richieste al minuto superato. Riprova tra qualche secondo.',
        });
        return;
      }

      if (!benchmarkAdmin && (Number(requester.credits) || 0) < MIN_CREDITS_TO_ROUTE) {
        sendWsJson(ws, {
          type: 'swarm-error',
          swarmId,
          code: 'INSUFFICIENT_CREDITS',
          error: `Crediti SYND insufficienti (${Number(requester.credits || 0).toFixed(4)} SYND).`,
        });
        return;
      }

      const autoTrim = msg.autoTrimToWorkers !== false;
      const dynamicQueue = msg.dynamicQueue === true;
      const maxTflopsGap = Number(msg.maxTflopsGap) > 0 ? Number(msg.maxTflopsGap) : 0;
      const requestedFarmerSpeed = Number(msg.farmerSpeed);
      const minWorkerSpeed =
        Number.isFinite(requestedFarmerSpeed) && requestedFarmerSpeed > 0
          ? Math.min(10000, requestedFarmerSpeed)
          : getEffectiveNodeSpeed(
            requester,
            Number(requester.estimated_tflops) || MIN_NODE_TFLOPS
          );
      const modelStrategy = msg.modelStrategy === 'best-fit' ? 'best-fit' : 'exact';
      const taskCategory = normalizeTaskCategory(msg.taskCategory);
      const executionMode = normalizeExecutionMode(msg.executionMode);
      const isEnsemble = msg.ensemble === true;
      const excludeNodeIds = Array.isArray(msg.excludeNodeIds) ? msg.excludeNodeIds : [];
      const effectiveMinWorkerSpeed =
        isEnsemble || isLowVramTaskCategory(taskCategory)
          ? Math.min(minWorkerSpeed, 0.5)
          : minWorkerSpeed;

      const weightRank = { heavy: 3, medium: 2, light: 1 };
      const orderedSubtasks = isEnsemble
        ? [...rawSubtasks]
        : [...rawSubtasks].sort(
            (a, b) => (weightRank[b?.weight] || 2) - (weightRank[a?.weight] || 2)
          );

      const selectedWorkers = selectDistinctWorkers({
        requesterNodeId,
        requestedModel,
        count: orderedSubtasks.length,
        autoTrimToWorkers: dynamicQueue ? true : autoTrim,
        requireE2e: isE2e,
        maxTflopsGap,
        minWorkerSpeed: effectiveMinWorkerSpeed,
        modelStrategy,
        taskCategory,
        executionMode,
        ensemble: isEnsemble,
        excludeNodeIds,
      });

      if (selectedWorkers.length === 0) {
        sendWsJson(ws, {
          type: 'swarm-error',
          swarmId,
          code: minWorkerSpeed > 0 ? 'NO_FARMER_SPEED_WORKERS' : isE2e ? 'NO_E2E_WORKERS_AVAILABLE' : 'NO_WORKERS_AVAILABLE',
          error: minWorkerSpeed > 0
            ? `Nessun worker compatibile raggiunge la velocità del farmer (${minWorkerSpeed.toFixed(2)} token/s).`
            : isE2e
              ? `Nessun nodo worker E2E in Sharing Mode ha un modello compatibile con '${requestedModel}' per lo Swarm.`
              : `Nessun nodo worker in Sharing Mode ha un modello compatibile con '${requestedModel}' per lo Swarm.`,
        });
        return;
      }

      const activeSubtasks = orderedSubtasks.slice(0, selectedWorkers.length);
      const pendingQueue = dynamicQueue
        ? orderedSubtasks.slice(selectedWorkers.length)
        : [];
      const swarmState = {
        swarmId,
        taskHash,
        requestedModel,
        modelStrategy,
        taskCategory,
        executionMode,
        ensemble: isEnsemble,
        language: msg.language === 'en' ? 'en' : 'it',
        allowReassign,
        maxRetriesPerSubtask: 2,
        sessionId: typeof msg.sessionId === 'string' ? msg.sessionId : null,
        requesterWs: ws,
        requesterNodeId,
        benchmarkAdmin,
        minWorkerSpeed: effectiveMinWorkerSpeed,
        e2e: isE2e,
        jobIds: new Set(),
        subtaskMeta: new Map(),
        pendingQueue,
        dispatchedCount: activeSubtasks.length,
        totalSubtasks: activeSubtasks.length + pendingQueue.length,
        results: [],
        errors: [],
      };
      activeSwarms.set(swarmId, swarmState);

      const assignments = [];
      const dispatchPayloads = [];

      for (let i = 0; i < activeSubtasks.length; i += 1) {
        const sub = activeSubtasks[i] || {};
        const selected = selectedWorkers[i];
        const { assignment, dispatchPayload } = createAndArmSwarmJob(
          swarmState,
          sub,
          selected,
          i
        );
        assignments.push(assignment);
        if (dispatchPayload) {
          dispatchPayloads.push(dispatchPayload);
        }
      }

      sendWsJson(ws, {
        type: 'swarm-assigned',
        swarmId,
        benchmarkAdmin,
        ...(taskHash ? { taskHash } : {}),
        ...(isE2e ? { e2e: true } : {}),
        assignments,
      });

      if (!isE2e) {
        for (const item of dispatchPayloads) {
          sendWsJson(item.workerWs, item.payload);
        }
      }

      broadcastNetworkUpdate('network-update');
      return;
    }

    // 2b-bis. Consegna payload cifrati E2E per tutti i branch dello Swarm
    if (msg.type === 'swarm-payload') {
      const swarmId = typeof msg.swarmId === 'string' ? msg.swarmId.trim() : '';
      const swarm = activeSwarms.get(swarmId);
      if (!swarm || swarm.requesterWs !== ws || !swarm.e2e || !Array.isArray(msg.payloads)) {
        return;
      }

      for (const item of msg.payloads) {
        const jobId = typeof item?.jobId === 'string' ? item.jobId.trim() : '';
        const job = activeJobs.get(jobId);
        if (
          !job ||
          job.swarmId !== swarmId ||
          job.requesterWs !== ws ||
          job.state !== 'awaiting-payload'
        ) {
          continue;
        }
        const env = item?.encryptedPayload;
        if (!env || typeof env.iv !== 'string' || typeof env.ciphertext !== 'string') {
          releaseActiveJob(jobId);
          handleSwarmSubtaskFailure(
            job,
            'INVALID_ENCRYPTED_PAYLOAD',
            'Payload cifrato E2E non valido.'
          );
          continue;
        }

        job.state = 'running';
        job.startedAt = Date.now();
        armRunningJobTimeout(job, (timedOut) => {
          sendWsJson(timedOut.workerWs, { type: 'worker-task-cancel', jobId });
          handleSwarmSubtaskFailure(
            timedOut,
            'JOB_TIMEOUT',
            'Timeout esecuzione subtask nello Swarm.'
          );
          broadcastNetworkUpdate('network-update');
        });

        sendWsJson(job.workerWs, {
          type: 'worker-task-assign',
          jobId,
          model: job.model,
          e2e: true,
          requesterE2ePublicKey:
            typeof item.requesterE2ePublicKey === 'string' && item.requesterE2ePublicKey
              ? item.requesterE2ePublicKey
              : job.requesterE2ePublicKey,
          encryptedPayload: {
            iv: env.iv,
            ciphertext: env.ciphertext,
          },
        });
      }
      return;
    }

    // 2c. Cancellazione intero Swarm parallelo
    if (msg.type === 'swarm-cancel') {
      const swarmId = typeof msg.swarmId === 'string' ? msg.swarmId.trim() : '';
      const swarm = activeSwarms.get(swarmId);
      if (!swarm || swarm.requesterWs !== ws) return;

      activeSwarms.delete(swarmId);
      for (const jobId of Array.from(swarm.jobIds)) {
        const job = releaseActiveJob(jobId);
        if (job) {
          sendWsJson(job.workerWs, { type: 'worker-task-cancel', jobId });
        }
      }
      sendWsJson(swarm.requesterWs, {
        type: 'swarm-error',
        swarmId,
        code: 'CANCELLED',
        error: 'Esecuzione Swarm interrotta.',
      });
      broadcastNetworkUpdate('network-update');
      return;
    }

    // 3. Cancellazione richiesta dal client richiedente
    if (msg.type === 'task-cancel') {
      const requestId = typeof msg.requestId === 'string' ? msg.requestId.trim() : '';
      const jobId = requestIdToJobId.get(requestId);
      if (!jobId) return;
      const job = activeJobs.get(jobId);
      if (!job || job.requesterWs !== ws) return;

      releaseActiveJob(jobId);
      sendWsJson(job.workerWs, { type: 'worker-task-cancel', jobId });
      sendWsJson(job.requesterWs, {
        type: 'task-error',
        requestId,
        jobId,
        code: 'CANCELLED',
        error: 'Generazione remota interrotta.',
      });
      broadcastNetworkUpdate('network-update');
      return;
    }

    // 3b. Heartbeat del worker durante caricamento modello / prompt eval per evitare falsi timeout di stallo
    if (msg.type === 'worker-task-heartbeat') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId : '';
      const job = activeJobs.get(jobId);
      if (!job || job.workerWs !== ws || job.state !== 'running') return;
      const now = Date.now();
      const elapsedSinceStart = Math.max(0, now - (job.startedAt || now));
      const canRenewWithoutTokens = (job.chunksReceived || 0) > 0 || elapsedSinceStart < 180_000;
      if (
        canRenewWithoutTokens &&
        typeof job.onTimeout === 'function' &&
        now - (job.lastTimeoutArmAt || 0) >= 5000
      ) {
        armRunningJobTimeout(job, job.onTimeout);
      }
      return;
    }

    // 4. Streaming token dal worker verso il richiedente (singolo task o swarm branch)
    if (msg.type === 'worker-task-chunk') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId : '';
      const job = activeJobs.get(jobId);
      if (!job || job.workerWs !== ws) return;

      // Rinnova il timer di stallo finche' il worker sta effettivamente trasmettendo token
      if (
        job.state === 'running' &&
        typeof job.onTimeout === 'function' &&
        Date.now() - (job.lastTimeoutArmAt || 0) >= 2000
      ) {
        armRunningJobTimeout(job, job.onTimeout);
      }

      const tokenStr = typeof msg.token === 'string' ? msg.token : '';
      const approxChars = job.e2e
        ? msg.encryptedChunk && typeof msg.encryptedChunk.ciphertext === 'string'
          ? Math.max(1, Math.round(msg.encryptedChunk.ciphertext.length * 0.75))
          : 0
        : tokenStr.length;
      job.chunksReceived = (job.chunksReceived || 0) + 1;
      job.charsReceived = (job.charsReceived || 0) + approxChars;
      job.lastChunkAt = Date.now();

      const chunkData = job.e2e
        ? { e2e: true, encryptedChunk: msg.encryptedChunk || null }
        : { token: tokenStr };

      if (job.swarmId) {
        sendWsJson(job.requesterWs, {
          type: 'swarm-chunk',
          swarmId: job.swarmId,
          subtaskId: job.subtaskId,
          jobId,
          ...chunkData,
          done: Boolean(msg.done),
          workerNodeId: job.workerNodeId,
        });
      } else {
        sendWsJson(job.requesterWs, {
          type: 'task-chunk',
          requestId: job.requestId,
          jobId,
          ...chunkData,
          done: Boolean(msg.done),
          workerNodeId: job.workerNodeId,
        });
      }
      return;
    }

    // 5. Completamento job & accredito proporzionale alla potenza di calcolo usata
    if (msg.type === 'worker-task-complete') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId : '';
      const job = activeJobs.get(jobId);
      if (!job || job.workerWs !== ws) return;

      // Rinnova il timer di stallo finche' il worker sta effettivamente trasmettendo token
      if (
        job.state === 'running' &&
        typeof job.onTimeout === 'function' &&
        Date.now() - (job.lastTimeoutArmAt || 0) >= 2000
      ) {
        armRunningJobTimeout(job, job.onTimeout);
      }

      releaseActiveJob(jobId);
      const nowTs = Date.now();
      const durationSec = Math.max((nowTs - job.startedAt) / 1000, 0.1);

      try {
        const settlement = settleTaskCreditsTx({
          jobId,
          sessionId: job.sessionId,
          requesterNodeId: job.requesterNodeId,
          workerNodeId: job.workerNodeId,
          model: typeof msg.model === 'string' && msg.model ? msg.model : job.model,
          phase: job.phase,
          taskCategory: job.taskCategory,
          executionMode: job.executionMode,
          durationSec,
          tokensGenerated: Number(msg.tokensGenerated) || 0,
          now: nowTs,
          benchmarkAdmin: job.benchmarkAdmin === true,
        });
        recordPeerTrustOutcome(job.workerNodeId, 'success');

        const responsePayload = job.e2e
          ? { e2e: true, encryptedResponse: msg.encryptedResponse || null }
          : { fullResponse: typeof msg.fullResponse === 'string' ? msg.fullResponse : '' };

        if (job.swarmId) {
          const swarm = activeSwarms.get(job.swarmId);
          if (swarm) {
            swarm.jobIds.delete(jobId);
            swarm.results.push({
              subtaskId: job.subtaskId,
              ...(job.microtaskHash ? { microtaskHash: job.microtaskHash } : {}),
              label: job.subtaskLabel || job.subtaskId,
              jobId,
              workerNodeId: job.workerNodeId,
              workerName: settlement.workerName,
              workerTier: settlement.workerTier,
              model: settlement.model,
              ...responsePayload,
              settlement,
            });
            sendWsJson(job.requesterWs, {
              type: 'swarm-subtask-complete',
              swarmId: job.swarmId,
              ...(job.taskHash ? { taskHash: job.taskHash } : {}),
              subtaskId: job.subtaskId,
              ...(job.microtaskHash ? { microtaskHash: job.microtaskHash } : {}),
              jobId,
              ...responsePayload,
              model: settlement.model,
              settlement,
            });
            dispatchNextQueuedSwarmSubtask(swarm, job.workerNodeId);
            finalizeSwarmIfDone(job.swarmId);
          }
        } else {
          sendWsJson(job.requesterWs, {
            type: 'task-complete',
            requestId: job.requestId,
            jobId,
            ...responsePayload,
            model: settlement.model,
            settlement,
          });
        }

        broadcastNetworkUpdate('task-settled');
      } catch (err) {
        if (job.swarmId) {
          handleSwarmSubtaskFailure(
            job,
            'SETTLEMENT_ERROR',
            err instanceof Error ? err.message : 'Errore nel settlement crediti.'
          );
        } else {
          sendWsJson(job.requesterWs, {
            type: 'task-error',
            requestId: job.requestId,
            jobId,
            code: 'SETTLEMENT_ERROR',
            error: err instanceof Error ? err.message : 'Errore nel settlement crediti.',
          });
        }
      }
      return;
    }

    // 5b. Attestazione contributo accettato dall'oracolo deterministico del richiedente (HATR Pillar E)
    if (msg.type === 'contribution-accepted') {
      const ackId = typeof msg.ackId === 'string' ? msg.ackId.trim() : '';
      const jobId = typeof msg.jobId === 'string' ? msg.jobId.trim() : '';
      const requesterNodeId =
        typeof msg.requesterNodeId === 'string' ? msg.requesterNodeId.trim() : '';
      const kind = typeof msg.kind === 'string' ? msg.kind.trim() : 'oracle_verified_patch';

      if (!jobId || !requesterNodeId) {
        sendWsJson(ws, {
          type: 'contribution-accepted-error',
          ...(ackId ? { ackId } : {}),
          jobId,
          code: 'INVALID_REQUEST',
          error: 'Parametri contribution-accepted mancanti (jobId, requesterNodeId).',
        });
        return;
      }

      const requester = stmtFindNodeById.get(requesterNodeId);
      if (!requester) {
        sendWsJson(ws, {
          type: 'contribution-accepted-error',
          ...(ackId ? { ackId } : {}),
          jobId,
          code: 'NODE_NOT_REGISTERED',
          error: 'Nodo richiedente non registrato.',
        });
        return;
      }

      const token =
        typeof msg.authToken === 'string' ? msg.authToken.trim() : wsAuthTokens.get(ws);
      if (!verifyNodeAuth(requester, token)) {
        sendWsJson(ws, {
          type: 'contribution-accepted-error',
          ...(ackId ? { ackId } : {}),
          jobId,
          code: 'UNAUTHORIZED',
          error: 'Identita\' nodo richiedente non autorizzata.',
        });
        return;
      }

      if (!checkRateLimit(requesterNodeId)) {
        sendWsJson(ws, {
          type: 'contribution-accepted-error',
          ...(ackId ? { ackId } : {}),
          jobId,
          code: 'RATE_LIMITED',
          error: 'Limite richieste al minuto superato.',
        });
        return;
      }

      try {
        const result = acceptContributionBonusTx({
          jobId,
          requesterNodeId,
          kind,
          now: Date.now(),
        });
        sendWsJson(ws, {
          type: 'contribution-accepted-ack',
          ...(ackId ? { ackId } : {}),
          ...result,
        });
        if (!result.alreadyAccepted && result.bonusCreditsTransferred > 0) {
          const liveWinner = activeWorkers.get(result.workerNodeId);
          if (liveWinner?.ws) {
            sendWsJson(liveWinner.ws, {
              type: 'worker-contribution-accepted',
              jobId,
              contributionKind: result.contributionKind,
              bonusCreditsTransferred: result.bonusCreditsTransferred,
              workerBalanceAfter: result.workerBalanceAfter,
            });
          }
          broadcastNetworkUpdate('task-settled');
        }
      } catch (err) {
        sendWsJson(ws, {
          type: 'contribution-accepted-error',
          ...(ackId ? { ackId } : {}),
          jobId,
          code: err?.code || 'ACCEPT_CONTRIBUTION_ERROR',
          error: err instanceof Error ? err.message : 'Errore nell\'attestazione del contributo.',
        });
      }
      return;
    }

    // 6. Errore di esecuzione dal worker
    if (msg.type === 'worker-task-error') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId : '';
      const job = activeJobs.get(jobId);
      if (!job || job.workerWs !== ws) return;

      // Rinnova il timer di stallo finche' il worker sta effettivamente trasmettendo token
      if (
        job.state === 'running' &&
        typeof job.onTimeout === 'function' &&
        Date.now() - (job.lastTimeoutArmAt || 0) >= 2000
      ) {
        armRunningJobTimeout(job, job.onTimeout);
      }

      releaseActiveJob(jobId);
      const errMsg =
        typeof msg.error === 'string' && msg.error
          ? msg.error
          : 'Errore esecuzione Ollama sul nodo worker.';

      if (job.swarmId) {
        handleSwarmSubtaskFailure(job, 'WORKER_EXECUTION_ERROR', errMsg);
      } else {
        recordPeerTrustOutcome(job.workerNodeId, 'failure');
        sendWsJson(job.requesterWs, {
          type: 'task-error',
          requestId: job.requestId,
          jobId,
          code: 'WORKER_EXECUTION_ERROR',
          error: errMsg,
        });
      }
      broadcastNetworkUpdate('network-update');
      return;
    }

    // 7. Fine-Tuning LoRA / QLoRA distribuito E2E (mutua esclusione VRAM GPU)
    if (msg.type === 'training-request') {
      const requestId = typeof msg.requestId === 'string' ? msg.requestId.trim() : '';
      const requesterNodeId =
        typeof msg.requesterNodeId === 'string' ? msg.requesterNodeId.trim() : '';
      const requesterE2ePublicKey =
        typeof msg.requesterE2ePublicKey === 'string' ? msg.requesterE2ePublicKey.trim() : '';
      const baseModelHf = typeof msg.baseModelHf === 'string' ? msg.baseModelHf.trim() : '';
      const method = typeof msg.method === 'string' ? msg.method.trim().toLowerCase() : 'qlora';

      if (!requestId || !requesterNodeId || !requesterE2ePublicKey || !baseModelHf) {
        sendWsJson(ws, {
          type: 'training-error',
          requestId,
          code: 'INVALID_REQUEST',
          error: 'Parametri training-request non validi o incompleti.',
        });
        return;
      }

      const requester = stmtFindNodeById.get(requesterNodeId);
      if (!requester) {
        sendWsJson(ws, {
          type: 'training-error',
          requestId,
          code: 'NODE_NOT_REGISTERED',
          error: 'Nodo richiedente non registrato sul server SYND.',
        });
        return;
      }

      const token =
        typeof msg.authToken === 'string' ? msg.authToken.trim() : wsAuthTokens.get(ws);
      if (!verifyNodeAuth(requester, token)) {
        sendWsJson(ws, {
          type: 'training-error',
          requestId,
          code: 'UNAUTHORIZED',
          error: 'Identità nodo non autorizzata (token mancante o non valido).',
        });
        return;
      }

      if (!checkRateLimit(requesterNodeId)) {
        sendWsJson(ws, {
          type: 'training-error',
          requestId,
          code: 'RATE_LIMITED',
          error: 'Limite richieste al minuto superato. Riprova tra qualche secondo.',
        });
        return;
      }

      if ((Number(requester.credits) || 0) < MIN_TRAINING_CREDITS_TO_ROUTE) {
        sendWsJson(ws, {
          type: 'training-error',
          requestId,
          code: 'INSUFFICIENT_CREDITS',
          error: `Crediti SYND insufficienti (${Number(requester.credits || 0).toFixed(2)} SYND). Servono almeno ${MIN_TRAINING_CREDITS_TO_ROUTE.toFixed(1)} SYND per avviare un training GPU remoto.`,
        });
        return;
      }

      if (!isAllowedRemoteTrainingModel(baseModelHf)) {
        sendWsJson(ws, {
          type: 'training-error',
          requestId,
          code: 'UNTRUSTED_MODEL',
          error: `Il modello '${baseModelHf}' non è incluso nell'allowlist sicura per training remoto.`,
        });
        return;
      }

      const selected = selectTrainingWorker({
        requesterNodeId,
        preferredMethod: method,
      });
      if (!selected) {
        sendWsJson(ws, {
          type: 'training-error',
          requestId,
          code: 'NO_TRAINING_WORKERS_AVAILABLE',
          error: 'Nessun nodo GPU trainingReady libero al momento (tutte le GPU idonee sono occupate).',
        });
        return;
      }

      const jobId = crypto.randomUUID();
      const maxDurationSec = Math.min(1800, Math.max(60, Number(msg.maxDurationSec) || 1800));
      selected.worker.busyTrainingJobId = jobId;

      const tJob = {
        jobId,
        requestId,
        requesterWs: ws,
        requesterNodeId,
        workerWs: selected.worker.ws,
        workerNodeId: selected.worker.nodeId,
        baseModelHf,
        method,
        state: 'awaiting_payload',
        maxDurationMs: maxDurationSec * 1000,
        startedAt: Date.now(),
        lastTimeoutArmAt: Date.now(),
        settled: false,
        timeoutHandle: null,
      };
      tJob.timeoutHandle = setTimeout(() => {
        releaseAndSettleTrainingJob(tJob, { phase: 'lora-training-payload-timeout' });
        sendWsJson(tJob.workerWs, { type: 'worker-training-cancel', jobId });
        sendWsJson(tJob.requesterWs, {
          type: 'training-error',
          requestId,
          jobId,
          code: 'PAYLOAD_TIMEOUT',
          error: 'Timeout attesa dataset/config cifrata E2E per il training.',
        });
        broadcastNetworkUpdate('network-update');
      }, PAYLOAD_TIMEOUT_MS);

      activeTrainingJobs.set(jobId, tJob);
      trainingRequestIdToJobId.set(requestId, jobId);

      sendWsJson(selected.worker.ws, {
        type: 'worker-training-assign',
        jobId,
        requesterNodeId,
        requesterE2ePublicKey,
        baseModelHf,
        method,
      });

      sendWsJson(ws, {
        type: 'training-assigned',
        requestId,
        jobId,
        workerNodeId: selected.worker.nodeId,
        workerName: selected.row.name,
        workerTier: selected.row.tier,
        workerE2ePublicKey: selected.worker.e2ePublicKey,
        trainingVramGb: selected.vramGb,
      });
      broadcastNetworkUpdate('network-update');
      return;
    }

    if (msg.type === 'training-payload') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId.trim() : '';
      const tJob = activeTrainingJobs.get(jobId);
      if (!tJob || tJob.requesterWs !== ws || tJob.state !== 'awaiting_payload') return;
      if (!msg.encryptedPayload || typeof msg.encryptedPayload !== 'object') {
        releaseAndSettleTrainingJob(tJob);
        sendWsJson(tJob.workerWs, { type: 'worker-training-cancel', jobId });
        sendWsJson(ws, {
          type: 'training-error',
          requestId: tJob.requestId,
          jobId,
          code: 'INVALID_E2E_PAYLOAD',
          error: 'Payload E2E training mancante o non valido.',
        });
        broadcastNetworkUpdate('network-update');
        return;
      }

      tJob.state = 'running';
      tJob.startedAt = Date.now();
      armTrainingJobTimeout(tJob);
      sendWsJson(tJob.workerWs, {
        type: 'worker-training-payload',
        jobId,
        encryptedPayload: msg.encryptedPayload,
      });
      return;
    }

    if (msg.type === 'worker-training-progress') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId.trim() : '';
      const tJob = activeTrainingJobs.get(jobId);
      if (!tJob || tJob.workerWs !== ws || tJob.state !== 'running') return;
      if (Date.now() - (tJob.lastTimeoutArmAt || 0) >= 2000) {
        armTrainingJobTimeout(tJob);
      }
      sendWsJson(tJob.requesterWs, {
        type: 'training-progress',
        requestId: tJob.requestId,
        jobId,
        ...(msg.encryptedProgress ? { encryptedProgress: msg.encryptedProgress } : {}),
        ...(typeof msg.phase === 'string' ? { phase: msg.phase } : {}),
        ...(typeof msg.epoch === 'number' ? { epoch: msg.epoch } : {}),
        ...(typeof msg.totalEpochs === 'number' ? { totalEpochs: msg.totalEpochs } : {}),
        ...(typeof msg.step === 'number' ? { step: msg.step } : {}),
        ...(typeof msg.totalSteps === 'number' ? { totalSteps: msg.totalSteps } : {}),
        ...(typeof msg.loss === 'number' ? { loss: msg.loss } : {}),
      });
      return;
    }

    if (msg.type === 'worker-training-artifact-chunk') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId.trim() : '';
      const tJob = activeTrainingJobs.get(jobId);
      if (!tJob || tJob.workerWs !== ws || tJob.state !== 'running') return;
      if (Date.now() - (tJob.lastTimeoutArmAt || 0) >= 2000) {
        armTrainingJobTimeout(tJob);
      }
      sendWsJson(tJob.requesterWs, {
        type: 'training-artifact-chunk',
        requestId: tJob.requestId,
        jobId,
        encryptedChunk: msg.encryptedChunk,
      });
      return;
    }

    if (msg.type === 'worker-training-complete') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId.trim() : '';
      const tJob = activeTrainingJobs.get(jobId);
      if (!tJob || tJob.workerWs !== ws) return;

      const settlement = releaseAndSettleTrainingJob(tJob, { phase: 'lora-training' });
      recordPeerTrustOutcome(tJob.workerNodeId, 'success');
      sendWsJson(tJob.requesterWs, {
        type: 'training-complete',
        requestId: tJob.requestId,
        jobId,
        archiveBytes: Number(msg.archiveBytes) || 0,
        samplesCount: Number(msg.samplesCount) || 0,
        finalLoss: typeof msg.finalLoss === 'number' ? msg.finalLoss : null,
        settlement,
      });
      broadcastNetworkUpdate('task-settled');
      return;
    }

    if (msg.type === 'worker-training-error') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId.trim() : '';
      const tJob = activeTrainingJobs.get(jobId);
      if (!tJob || tJob.workerWs !== ws) return;

      const settlement = releaseAndSettleTrainingJob(tJob, { phase: 'lora-training-error' });
      recordPeerTrustOutcome(tJob.workerNodeId, 'failure');
      sendWsJson(tJob.requesterWs, {
        type: 'training-error',
        requestId: tJob.requestId,
        jobId,
        code: 'WORKER_EXECUTION_ERROR',
        error: typeof msg.error === 'string' && msg.error ? msg.error : 'Errore durante training LoRA sul worker GPU.',
        ...(settlement ? { settlement } : {}),
      });
      broadcastNetworkUpdate('network-update');
      return;
    }

    if (msg.type === 'training-cancel') {
      const jobId = typeof msg.jobId === 'string' ? msg.jobId.trim() : '';
      const requestId = typeof msg.requestId === 'string' ? msg.requestId.trim() : '';
      const resolvedId = jobId || (requestId ? trainingRequestIdToJobId.get(requestId) : '');
      const tJob = resolvedId ? activeTrainingJobs.get(resolvedId) : null;
      if (!tJob) return;

      const requester = stmtFindNodeById.get(tJob.requesterNodeId);
      const token =
        typeof msg.authToken === 'string' ? msg.authToken.trim() : wsAuthTokens.get(ws);
      if (tJob.requesterWs !== ws && !(requester && verifyNodeAuth(requester, token))) {
        return;
      }

      const settlement = releaseAndSettleTrainingJob(tJob, { phase: 'lora-training-cancelled' });
      sendWsJson(tJob.workerWs, {
        type: 'worker-training-cancel',
        jobId: tJob.jobId,
      });
      sendWsJson(tJob.requesterWs, {
        type: 'training-cancelled',
        requestId: tJob.requestId,
        jobId: tJob.jobId,
        ...(settlement ? { settlement } : {}),
      });
      broadcastNetworkUpdate('network-update');
      return;
    }
  });

  ws.on('close', () => {
    cleanupWorkerDisconnect(ws);
  });
});

// Endpoint di healthcheck rapido
app.get('/health', (_req, res) => {
  const now = Date.now();
  const stats = getNetworkStats(now);
  res.json({
    ok: true,
    protocolVersion: '2.1-swarm-e2e',
    authEnabled: true,
    swarmEnabled: true,
    e2eEnabled: true,
    benchmarkAdminEnabled: BENCHMARK_ADMIN_ENABLED,
    benchmarkCreditFree: true,
    ...stats,
    timestamp: now,
  });
});

// Federazione gratuita tra coordinatori (gossip URL per failover senza SPOF)
const COORDINATOR_GOSSIP_TTL_MS = 30 * 60_000;
const federatedCoordinators = new Map();
for (const rawSeed of [
  process.env.PUBLIC_COORDINATOR_URL || '',
  ...(process.env.COORDINATOR_SEEDS || '').split(/[\s,;]+/),
]) {
  const cleanSeed = String(rawSeed || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/.+/i.test(cleanSeed)) {
    federatedCoordinators.set(cleanSeed, {
      url: cleanSeed,
      source: 'seed',
      lastSeenAt: Date.now(),
    });
  }
}

function getActiveFederatedCoordinators(now = Date.now()) {
  for (const [url, entry] of federatedCoordinators.entries()) {
    if (entry.source !== 'seed' && now - entry.lastSeenAt > COORDINATOR_GOSSIP_TTL_MS) {
      federatedCoordinators.delete(url);
    }
  }
  return Array.from(federatedCoordinators.values()).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

app.get('/peers/coordinators', (_req, res) => {
  const now = Date.now();
  res.json({
    coordinators: getActiveFederatedCoordinators(now),
    timestamp: now,
  });
});

app.post('/peers/coordinators/announce', (req, res) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim().replace(/\/+$/, '') : '';
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return res.status(400).json({ error: 'URL coordinatore non valido.' });
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return res.status(400).json({ error: 'Protocollo coordinatore non supportato.' });
  }
  const host = parsedUrl.hostname.toLowerCase();
  const isPrivateOrLocal =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[0-1])\./.test(host);
  const allowPrivate = process.env.COORDINATOR_ALLOW_PRIVATE_GOSSIP === '1';
  if (isPrivateOrLocal && !allowPrivate) {
    return res.status(400).json({ error: 'Solo URL pubblici o LAN autorizzati in gossip.' });
  }

  const now = Date.now();
  const existing = federatedCoordinators.get(rawUrl);
  federatedCoordinators.set(rawUrl, {
    url: rawUrl,
    source: existing?.source || 'gossip',
    lastSeenAt: now,
  });
  if (federatedCoordinators.size > 64) {
    const oldest = Array.from(federatedCoordinators.entries()).find(([, v]) => v.source !== 'seed');
    if (oldest) federatedCoordinators.delete(oldest[0]);
  }
  res.json({
    ok: true,
    coordinators: getActiveFederatedCoordinators(now),
  });
});

/**
 * POST /register
 * Registra un nuovo nodo o aggiorna le specifiche hardware di un nodo esistente.
 * Supporta identita' crittografica anonima ECDSA P-256 + emissione authToken.
 */
app.post('/register', (req, res) => {
  try {
    const {
      nodeId: requestedId,
      name,
      cpuModel,
      cpuCores,
      ramGb,
      gpuName,
      gpuVramGb,
      gpuCount,
      workerBackend,
      measuredCpuGflops,
      maxParamsFast: requestedMaxFast,
      maxParamsUsable: requestedMaxUsable,
      publicKey,
      authTimestamp,
      signature,
    } = req.body || {};

    const parsedRam = Number(ramGb);
    if (!Number.isFinite(parsedRam) || parsedRam < 0) {
      return res.status(400).json({
        error: 'Parametro ramGb mancante o non valido.',
      });
    }

    const parsedVram = Number.isFinite(Number(gpuVramGb)) ? Number(gpuVramGb) : 0;
    const parsedGpuCount =
      Number.isFinite(Number(gpuCount)) && Number(gpuCount) >= 1
        ? Math.min(32, Math.round(Number(gpuCount)))
        : 1;
    const rawRegBackend =
      typeof workerBackend === 'string' ? workerBackend.trim().toLowerCase() : '';
    const parsedBackend = ['ollama', 'vllm', 'sglang', 'openai'].includes(rawRegBackend)
      ? rawRegBackend
      : 'ollama';
    const parsedCpuGflops =
      Number.isFinite(Number(measuredCpuGflops)) && Number(measuredCpuGflops) >= 0
        ? Number(Number(measuredCpuGflops).toFixed(1))
        : 0;
    const tier = calculateTier(parsedRam, parsedVram);
    const now = Date.now();
    const safeName =
      typeof name === 'string' && name.trim().length > 0
        ? name.trim().slice(0, 64)
        : `SYND-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const hasSignedPayload =
      typeof publicKey === 'string' &&
      publicKey.trim().length > 0 &&
      typeof signature === 'string' &&
      signature.trim().length > 0 &&
      Number.isFinite(Number(authTimestamp));

    if (hasSignedPayload) {
      const tsDiff = Math.abs(now - Number(authTimestamp));
      if (tsDiff > AUTH_TIMESTAMP_WINDOW_MS) {
        return res.status(401).json({
          error: 'Timestamp firma scaduto (fuori dalla finestra di +/- 5 minuti).',
        });
      }
    }

    const existing =
      typeof requestedId === 'string' && requestedId.trim().length > 0
        ? stmtFindNodeById.get(requestedId.trim())
        : null;

    if (existing) {
      let issuedAuthToken = null;

      if (existing.public_key) {
        if (!hasSignedPayload) {
          return res.status(401).json({
            error: 'Firma crittografica richiesta per aggiornare questo nodo verificato.',
          });
        }
        const expectedMsg = `register:${existing.id}:${Number(authTimestamp)}`;
        if (!verifyEcdsaSignature(existing.public_key, expectedMsg, signature)) {
          return res.status(401).json({
            error: 'Firma crittografica non valida per questo nodeId.',
          });
        }
        issuedAuthToken = crypto.randomBytes(32).toString('hex');
        stmtUpdateNodeAuth.run({
          id: existing.id,
          public_key: existing.public_key,
          auth_token_hash: hashToken(issuedAuthToken),
        });
      } else if (hasSignedPayload) {
        // Permette a un nodo legacy di associare la sua prima chiave pubblica verificata
        const expectedMsg = `register:${existing.id}:${Number(authTimestamp)}`;
        if (!verifyEcdsaSignature(publicKey, expectedMsg, signature)) {
          return res.status(401).json({
            error: 'Firma crittografica non valida.',
          });
        }
        issuedAuthToken = crypto.randomBytes(32).toString('hex');
        stmtUpdateNodeAuth.run({
          id: existing.id,
          public_key: publicKey.trim(),
          auth_token_hash: hashToken(issuedAuthToken),
        });
      }

      const nextCores = Number.isFinite(Number(cpuCores)) ? Number(cpuCores) : existing.cpu_cores;
      const nextCpuGflops = parsedCpuGflops > 0 ? parsedCpuGflops : existing.measured_cpu_gflops || 0;
      const nextGpuName = gpuName ? String(gpuName) : null;
      const nextEstimatedTflops = calculateNodeComputeTflops(
        nextCores,
        nextCpuGflops,
        nextGpuName,
        parsedVram
      );
      const hwMaxFast = computeHardwareMaxFastParams(parsedVram, parsedRam, nextEstimatedTflops);
      const hwMaxUsable = computeHardwareMaxUsableParams(parsedVram, parsedRam, nextEstimatedTflops);
      const resolvedMaxFast =
        Number.isFinite(Number(requestedMaxFast)) && Number(requestedMaxFast) > 0
          ? Math.min(hwMaxFast, Math.max(4.2, Number(requestedMaxFast)))
          : hwMaxFast;
      const resolvedMaxUsable =
        Number.isFinite(Number(requestedMaxUsable)) && Number(requestedMaxUsable) > 0
          ? Math.min(hwMaxUsable, Math.max(resolvedMaxFast, Number(requestedMaxUsable)))
          : Math.max(resolvedMaxFast, hwMaxUsable);

      stmtUpdateNodeSpecs.run({
        id: existing.id,
        name: safeName,
        cpu_model: cpuModel ? String(cpuModel) : existing.cpu_model,
        cpu_cores: nextCores,
        ram_gb: parsedRam,
        gpu_name: nextGpuName,
        gpu_vram_gb: parsedVram,
        gpu_count: parsedGpuCount > 1 || gpuCount !== undefined ? parsedGpuCount : existing.gpu_count || 1,
        worker_backend: rawRegBackend ? parsedBackend : existing.worker_backend || 'ollama',
        measured_cpu_gflops: nextCpuGflops,
        estimated_tflops: nextEstimatedTflops,
        max_params_fast: resolvedMaxFast,
        max_params_usable: resolvedMaxUsable,
        tier,
        last_heartbeat: now,
      });

      const updated = stmtFindNodeById.get(existing.id);
      const updatedMaxFast = getMaxSafeParamsForNode(updated);
      const updatedMaxUsable = getMaxUsableParamsForNode(updated);
      broadcastNetworkUpdate('node-updated');

      return res.json({
        nodeId: updated.id,
        name: updated.name,
        tier: updated.tier,
        gpuCount: Math.max(1, Number(updated.gpu_count || 1)),
        workerBackend: updated.worker_backend || 'ollama',
        credits: Number(Number(updated.credits).toFixed(6)),
        measuredCpuGflops: updated.measured_cpu_gflops,
        estimatedTflops: updated.estimated_tflops,
        maxParamsFast: updatedMaxFast,
        maxParamsUsable: updatedMaxUsable,
        memoryOffloadCapable: updatedMaxUsable > updatedMaxFast,
        isSharing: Boolean(updated.is_sharing),
        verifiedIdentity: Boolean(updated.public_key),
        ...(issuedAuthToken ? { authToken: issuedAuthToken } : {}),
      });
    }

    let storedPublicKey = null;
    let issuedAuthToken = null;
    if (hasSignedPayload) {
      const ts = Number(authTimestamp);
      const trimmedRequestedId =
        typeof requestedId === 'string' && requestedId.trim().length > 0
          ? requestedId.trim()
          : null;
      const validNewSig = verifyEcdsaSignature(
        publicKey,
        `register:new:${ts}`,
        signature
      );
      const validMigratedSig =
        trimmedRequestedId !== null &&
        verifyEcdsaSignature(
          publicKey,
          `register:${trimmedRequestedId}:${ts}`,
          signature
        );
      if (!validNewSig && !validMigratedSig) {
        return res.status(401).json({
          error: 'Firma crittografica di registrazione non valida.',
        });
      }
      storedPublicKey = publicKey.trim();
      issuedAuthToken = crypto.randomBytes(32).toString('hex');
    }

    const newNodeId = crypto.randomUUID();
    const parsedCores = Number.isFinite(Number(cpuCores)) ? Number(cpuCores) : null;
    const estimatedTflops = calculateNodeComputeTflops(
      parsedCores,
      parsedCpuGflops,
      gpuName ? String(gpuName) : null,
      parsedVram
    );
    const hwMaxFast = computeHardwareMaxFastParams(parsedVram, parsedRam, estimatedTflops);
    const hwMaxUsable = computeHardwareMaxUsableParams(parsedVram, parsedRam, estimatedTflops);
    const resolvedMaxFast =
      Number.isFinite(Number(requestedMaxFast)) && Number(requestedMaxFast) > 0
        ? Math.min(hwMaxFast, Math.max(4.2, Number(requestedMaxFast)))
        : hwMaxFast;
    const resolvedMaxUsable =
      Number.isFinite(Number(requestedMaxUsable)) && Number(requestedMaxUsable) > 0
        ? Math.min(hwMaxUsable, Math.max(resolvedMaxFast, Number(requestedMaxUsable)))
        : Math.max(resolvedMaxFast, hwMaxUsable);

    stmtInsertNode.run({
      id: newNodeId,
      name: safeName,
      cpu_model: cpuModel ? String(cpuModel) : null,
      cpu_cores: parsedCores,
      ram_gb: parsedRam,
      gpu_name: gpuName ? String(gpuName) : null,
      gpu_vram_gb: parsedVram,
      gpu_count: parsedGpuCount,
      worker_backend: parsedBackend,
      measured_cpu_gflops: parsedCpuGflops,
      estimated_tflops: estimatedTflops,
      max_params_fast: resolvedMaxFast,
      max_params_usable: resolvedMaxUsable,
      tier,
      credits: WELCOME_BONUS_CREDITS,
      is_sharing: 0,
      last_heartbeat: now,
      last_credit_at: null,
      created_at: now,
      public_key: storedPublicKey,
      auth_token_hash: issuedAuthToken ? hashToken(issuedAuthToken) : null,
    });

    broadcastNetworkUpdate('node-registered');

    return res.status(201).json({
      nodeId: newNodeId,
      name: safeName,
      tier,
      gpuCount: parsedGpuCount,
      workerBackend: parsedBackend,
      credits: WELCOME_BONUS_CREDITS,
      measuredCpuGflops: parsedCpuGflops,
      estimatedTflops,
      maxParamsFast: resolvedMaxFast,
      maxParamsUsable: resolvedMaxUsable,
      memoryOffloadCapable: resolvedMaxUsable > resolvedMaxFast,
      isSharing: false,
      verifiedIdentity: Boolean(storedPublicKey),
      ...(issuedAuthToken ? { authToken: issuedAuthToken } : {}),
    });
  } catch (err) {
    console.error('[POST /register] Errore:', err);
    return res.status(500).json({ error: 'Errore interno durante la registrazione nodo.' });
  }
});

/**
 * POST /heartbeat
 * Riceve il ping periodico (ogni ~5s) dai nodi.
 * Se il nodo e' in Sharing Mode, accredita Crediti SYND al minuto in base al Tier:
 * Tier S: 0.20/min | Tier A: 0.15/min | Tier B: 0.10/min | Tier C: 0.05/min.
 */
app.post('/heartbeat', (req, res) => {
  try {
    const { nodeId, sharing, authToken } = req.body || {};

    if (!nodeId || typeof nodeId !== 'string') {
      return res.status(400).json({ error: 'nodeId obbligatorio.' });
    }

    const node = stmtFindNodeById.get(nodeId.trim());
    if (!node) {
      return res.status(404).json({
        error: 'Nodo non registrato. Eseguire prima POST /register.',
      });
    }

    const headerToken = req.headers['x-synd-token'];
    const resolvedToken =
      typeof headerToken === 'string' && headerToken.trim()
        ? headerToken.trim()
        : typeof authToken === 'string'
          ? authToken.trim()
          : '';

    if (!verifyNodeAuth(node, resolvedToken)) {
      return res.status(401).json({
        error: 'Token di autenticazione nodo non valido o mancante.',
      });
    }

    const now = Date.now();
    const isSharingNow = Boolean(sharing);
    const creditsPerMinute = getCreditsPerMinuteForTier(node.tier);
    const activeBenchmarkStartedAt = [...activeJobs.values()]
      .filter((job) => job.workerNodeId === node.id && job.benchmarkAdmin === true)
      .reduce(
        (earliest, job) => Math.min(earliest, Number(job.startedAt) || now),
        now,
      );
    const creditEligibleUntil = Math.min(now, activeBenchmarkStartedAt);
    let updatedCredits = Number(node.credits) || 0;
    let earnedThisTick = 0;
    let nextCreditAt = null;

    if (isSharingNow) {
      if (node.is_sharing && node.last_credit_at) {
        const rawElapsedSec = Math.max(0, (creditEligibleUntil - node.last_credit_at) / 1000);
        const boundedElapsedSec = Math.min(rawElapsedSec, MAX_CREDIT_DELTA_SEC);
        earnedThisTick = (boundedElapsedSec / 60) * creditsPerMinute;
        updatedCredits += earnedThisTick;
      }
      nextCreditAt = now;
    }

    const roundedCredits = Number(updatedCredits.toFixed(6));
    const updatedTfcCredits = Number(
      ((Number(node.time_for_compute_credits) || 0) + earnedThisTick).toFixed(6)
    );

    stmtUpdateHeartbeat.run({
      id: node.id,
      credits: roundedCredits,
      time_for_compute_credits: updatedTfcCredits,
      is_sharing: isSharingNow ? 1 : 0,
      last_heartbeat: now,
      last_credit_at: nextCreditAt,
    });

    // Sincronizza subito lo stato di sharing del worker WebSocket connesso
    const liveWorker = activeWorkers.get(node.id);
    if (liveWorker) {
      liveWorker.isSharing = isSharingNow;
      liveWorker.updatedAt = now;
    }

    const stats = getNetworkStats(now);
    const settlementSummary = stmtNodeSettlementSummary.get({ nodeId: node.id });
    broadcastNetworkUpdate('heartbeat');

    return res.json({
      nodeId: node.id,
      tier: node.tier,
      credits: roundedCredits,
      creditsTimeForCompute: updatedTfcCredits,
      creditsEarnedFromCompute: Number(
        Number(settlementSummary?.creditsEarnedFromCompute || 0).toFixed(6)
      ),
      creditsSpentOnCompute: Number(
        Number(settlementSummary?.creditsSpentOnCompute || 0).toFixed(6)
      ),
      earnedThisTick: Number(earnedThisTick.toFixed(6)),
      creditsPerMinute,
      isSharing: isSharingNow,
      onlineNodes: stats.onlineNodes,
      sharingNodes: stats.sharingNodes,
      readyWorkerNodes: stats.readyWorkerNodes,
      activeRemoteJobs: stats.activeRemoteJobs,
      liveCpuCores: stats.liveCpuCores,
      liveRamGb: stats.liveRamGb,
      liveVramGb: stats.liveVramGb,
      liveMeasuredCpuGflops: stats.liveMeasuredCpuGflops,
      liveEstimatedTflops: stats.liveEstimatedTflops,
      sharingCpuCores: stats.sharingCpuCores,
      sharingRamGb: stats.sharingRamGb,
      sharingVramGb: stats.sharingVramGb,
      sharingMeasuredCpuGflops: stats.sharingMeasuredCpuGflops,
      sharingEstimatedTflops: stats.sharingEstimatedTflops,
      lastHeartbeat: now,
    });
  } catch (err) {
    console.error('[POST /heartbeat] Errore:', err);
    return res.status(500).json({ error: 'Errore interno durante heartbeat.' });
  }
});

/**
 * GET /leaderboard
 * Restituisce la classifica dei top contributor ordinata per crediti accumulati.
 */
app.get('/leaderboard', (_req, res) => {
  try {
    const now = Date.now();
    const cutoff = now - ONLINE_THRESHOLD_MS;
    const rows = stmtLeaderboard.all({ cutoff });
    const leaderboard = rows.map((row) => serializeNode(row, now));
    const stats = getNetworkStats(now);

    return res.json({
      leaderboard,
      stats,
      networkModels: getNetworkModels(),
      recentSettlements: stmtRecentSettlements.all(15).map(enrichSettlementRow),
      activeJobs: getActiveJobsSnapshot(),
      timestamp: now,
    });
  } catch (err) {
    console.error('[GET /leaderboard] Errore:', err);
    return res.status(500).json({ error: 'Errore interno nel recupero classifica.' });
  }
});

/**
 * GET /network/workers
 * Restituisce i worker anonimi pronti ad eseguire task remoti e l'elenco modelli aggregati.
 */
app.get('/network/workers', (_req, res) => {
  try {
    const now = Date.now();
    const workers = [];
    for (const worker of activeWorkers.values()) {
      if (
        !worker.ws ||
        worker.ws.readyState !== 1 ||
        !worker.isSharing ||
        !worker.ollamaRunning
      ) {
        continue;
      }
      const row = stmtFindNodeById.get(worker.nodeId);
      if (!row) continue;
      workers.push(serializeNode(row, now));
    }

    return res.json({
      workers,
      networkModels: getNetworkModels(),
      stats: getNetworkStats(now),
      timestamp: now,
    });
  } catch (err) {
    console.error('[GET /network/workers] Errore:', err);
    return res.status(500).json({ error: 'Errore interno nel recupero worker.' });
  }
});

/**
 * POST /settlements/accept
 * Attesta un contributo accettato dall'oracolo deterministico del richiedente (HATR Pillar E)
 * accreditando atomicamente il bonus zero-sum al worker vincitore in modo idempotente.
 */
app.post('/settlements/accept', (req, res) => {
  try {
    const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId.trim() : '';
    const requesterNodeId =
      typeof req.body?.requesterNodeId === 'string' ? req.body.requesterNodeId.trim() : '';
    const kind =
      typeof req.body?.kind === 'string' ? req.body.kind.trim() : 'oracle_verified_patch';
    const authToken =
      typeof req.body?.authToken === 'string'
        ? req.body.authToken.trim()
        : typeof req.headers['x-synd-auth-token'] === 'string'
          ? req.headers['x-synd-auth-token'].trim()
          : '';

    if (!jobId || !requesterNodeId) {
      return res.status(400).json({
        code: 'INVALID_REQUEST',
        error: 'Parametri mancanti: jobId e requesterNodeId sono obbligatori.',
      });
    }

    const requester = stmtFindNodeById.get(requesterNodeId);
    if (!requester) {
      return res.status(404).json({
        code: 'NODE_NOT_REGISTERED',
        error: 'Nodo richiedente non registrato.',
      });
    }

    if (!verifyNodeAuth(requester, authToken)) {
      return res.status(401).json({
        code: 'UNAUTHORIZED',
        error: 'Identita\' nodo richiedente non autorizzata.',
      });
    }

    if (!checkRateLimit(requesterNodeId)) {
      return res.status(429).json({
        code: 'RATE_LIMITED',
        error: 'Limite richieste al minuto superato.',
      });
    }

    const result = acceptContributionBonusTx({
      jobId,
      requesterNodeId,
      kind,
      now: Date.now(),
    });

    if (!result.alreadyAccepted && result.bonusCreditsTransferred > 0) {
      const liveWinner = activeWorkers.get(result.workerNodeId);
      if (liveWinner?.ws) {
        sendWsJson(liveWinner.ws, {
          type: 'worker-contribution-accepted',
          jobId,
          contributionKind: result.contributionKind,
          bonusCreditsTransferred: result.bonusCreditsTransferred,
          workerBalanceAfter: result.workerBalanceAfter,
        });
      }
      broadcastNetworkUpdate('task-settled');
    }

    return res.json(result);
  } catch (err) {
    const status = Number(err?.httpStatus) || 500;
    return res.status(status).json({
      code: err?.code || 'ACCEPT_CONTRIBUTION_ERROR',
      error: err instanceof Error ? err.message : 'Errore interno nell\'accredito contributo.',
    });
  }
});

/**
 * GET /settlements
 * Restituisce gli ultimi accrediti proporzionali (opzionalmente filtrati per nodeId).
 */
app.get('/settlements', (req, res) => {
  try {
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId.trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

    if (nodeId) {
      const settlements = stmtNodeSettlements.all({ nodeId, limit }).map(enrichSettlementRow);
      const rawSummary = stmtNodeSettlementSummary.get({ nodeId });
      return res.json({
        settlements,
        summary: {
          jobsServed: Number(rawSummary?.jobsServed || 0),
          jobsRequested: Number(rawSummary?.jobsRequested || 0),
          creditsEarnedFromCompute: Number(
            Number(rawSummary?.creditsEarnedFromCompute || 0).toFixed(6)
          ),
          creditsSpentOnCompute: Number(
            Number(rawSummary?.creditsSpentOnCompute || 0).toFixed(6)
          ),
        },
      });
    }

    return res.json({
      settlements: stmtRecentSettlements.all(limit).map(enrichSettlementRow),
      summary: null,
    });
  } catch (err) {
    console.error('[GET /settlements] Errore:', err);
    return res.status(500).json({ error: 'Errore interno nel recupero settlements.' });
  }
});

/**
 * GET /nodes/:id
 * Restituisce i dettagli aggiornati di un singolo nodo.
 */
app.get('/nodes/:id', (req, res) => {
  try {
    const node = stmtFindNodeById.get(req.params.id);
    if (!node) {
      return res.status(404).json({ error: 'Nodo non trovato.' });
    }
    return res.json(serializeNode(node, Date.now()));
  } catch (err) {
    console.error('[GET /nodes/:id] Errore:', err);
    return res.status(500).json({ error: 'Errore interno.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[Syndicate AI Server] Coordinatore attivo su http://${HOST}:${PORT}`);
  console.log(`[Syndicate AI Server] WebSocket attivo su ws://${HOST}:${PORT}/ws`);
  console.log(`[Syndicate AI Server] Database SQLite: ${dbPath}`);
});
// Avvia il bot Telegram (isolato, non blocca il coordinator)
import('./telegram-bot.mjs').catch(err => {
  console.warn('[Coordinator] Telegram bot non avviato:', err.message);
});
// Avvio Bot Telegram
import('./telegram-bot.mjs').catch(err => console.error('Errore caricamento bot:', err));

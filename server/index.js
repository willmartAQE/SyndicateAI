const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');
const { WebSocketServer } = require('ws');

// Configurazione porta e soglie temporali (in millisecondi)
const PORT = Number(process.env.PORT) || 3001;
const ONLINE_THRESHOLD_MS = 15_000; // Un nodo e' considerato online se ha inviato ping negli ultimi 15s
const MAX_CREDIT_DELTA_SEC = 15; // Limite massimo per singolo tick heartbeat per evitare salti anomali
const CREDITS_PER_MINUTE = 0.01; // Regola MVP: 0.01 Crediti SYND ogni minuto in Sharing Mode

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
`);

// Migrazione sicura per database esistenti creati prima dell'aggiunta delle metriche calibrate
const existingColumns = new Set(db.prepare('PRAGMA table_info(nodes)').all().map((c) => c.name));
if (!existingColumns.has('measured_cpu_gflops')) {
  db.exec('ALTER TABLE nodes ADD COLUMN measured_cpu_gflops REAL NOT NULL DEFAULT 0;');
}
if (!existingColumns.has('estimated_tflops')) {
  db.exec('ALTER TABLE nodes ADD COLUMN estimated_tflops REAL NOT NULL DEFAULT 0;');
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
    id, name, cpu_model, cpu_cores, ram_gb, gpu_name, gpu_vram_gb,
    measured_cpu_gflops, estimated_tflops,
    tier, credits, is_sharing, last_heartbeat, last_credit_at, created_at
  ) VALUES (
    @id, @name, @cpu_model, @cpu_cores, @ram_gb, @gpu_name, @gpu_vram_gb,
    @measured_cpu_gflops, @estimated_tflops,
    @tier, @credits, @is_sharing, @last_heartbeat, @last_credit_at, @created_at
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
    measured_cpu_gflops = @measured_cpu_gflops,
    estimated_tflops = @estimated_tflops,
    tier = @tier,
    last_heartbeat = @last_heartbeat
  WHERE id = @id
`);
const stmtUpdateHeartbeat = db.prepare(`
  UPDATE nodes SET
    credits = @credits,
    is_sharing = @is_sharing,
    last_heartbeat = @last_heartbeat,
    last_credit_at = @last_credit_at
  WHERE id = @id
`);
const stmtLeaderboard = db.prepare(`
  SELECT
    id,
    name,
    cpu_model,
    cpu_cores,
    ram_gb,
    gpu_name,
    gpu_vram_gb,
    measured_cpu_gflops,
    estimated_tflops,
    tier,
    credits,
    is_sharing,
    last_heartbeat,
    created_at
  FROM nodes
  WHERE last_heartbeat >= @cutoff
  ORDER BY credits DESC, last_heartbeat DESC
  LIMIT 50
`);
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

/**
 * Ritorna le statistiche aggregate correnti della rete SYND, inclusa la potenza di calcolo live calibrata.
 */
function getNetworkStats(now = Date.now()) {
  const cutoff = now - ONLINE_THRESHOLD_MS;
  const row = stmtStats.get({ cutoff });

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

/**
 * Formatta un record DB nel payload JSON esposto al client.
 */
function serializeNode(row, now = Date.now()) {
  const isOnline = now - row.last_heartbeat <= ONLINE_THRESHOLD_MS;
  return {
    nodeId: row.id,
    name: row.name,
    cpuModel: row.cpu_model,
    cpuCores: row.cpu_cores,
    ramGb: row.ram_gb,
    gpuName: row.gpu_name,
    gpuVramGb: row.gpu_vram_gb,
    measuredCpuGflops: Number(Number(row.measured_cpu_gflops || 0).toFixed(1)),
    estimatedTflops: Number(Number(row.estimated_tflops || 0).toFixed(2)),
    tier: row.tier,
    credits: Number(Number(row.credits).toFixed(6)),
    isSharing: Boolean(row.is_sharing),
    isOnline,
    lastHeartbeat: row.last_heartbeat,
    createdAt: row.created_at,
  };
}

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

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
    timestamp: now,
  });

  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

wss.on('connection', (ws) => {
  const now = Date.now();
  const cutoff = now - ONLINE_THRESHOLD_MS;
  ws.send(
    JSON.stringify({
      type: 'network-snapshot',
      stats: getNetworkStats(now),
      leaderboard: stmtLeaderboard.all({ cutoff }).map((row) => serializeNode(row, now)),
      timestamp: now,
    })
  );
});

// Endpoint di healthcheck rapido
app.get('/health', (_req, res) => {
  const now = Date.now();
  const stats = getNetworkStats(now);
  res.json({
    ok: true,
    ...stats,
    timestamp: now,
  });
});

/**
 * POST /register
 * Registra un nuovo nodo o aggiorna le specifiche hardware di un nodo esistente.
 * Ritorna Node ID, Tier assegnato e crediti accumulati.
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
      measuredCpuGflops,
    } = req.body || {};

    const parsedRam = Number(ramGb);
    if (!Number.isFinite(parsedRam) || parsedRam < 0) {
      return res.status(400).json({
        error: 'Parametro ramGb mancante o non valido.',
      });
    }

    const parsedVram = Number.isFinite(Number(gpuVramGb)) ? Number(gpuVramGb) : 0;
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

    const existing =
      typeof requestedId === 'string' && requestedId.trim().length > 0
        ? stmtFindNodeById.get(requestedId.trim())
        : null;

    if (existing) {
      const nextCores = Number.isFinite(Number(cpuCores)) ? Number(cpuCores) : existing.cpu_cores;
      const nextCpuGflops = parsedCpuGflops > 0 ? parsedCpuGflops : existing.measured_cpu_gflops || 0;
      const nextGpuName = gpuName ? String(gpuName) : null;
      const nextEstimatedTflops = calculateNodeComputeTflops(
        nextCores,
        nextCpuGflops,
        nextGpuName,
        parsedVram
      );

      stmtUpdateNodeSpecs.run({
        id: existing.id,
        name: safeName,
        cpu_model: cpuModel ? String(cpuModel) : existing.cpu_model,
        cpu_cores: nextCores,
        ram_gb: parsedRam,
        gpu_name: nextGpuName,
        gpu_vram_gb: parsedVram,
        measured_cpu_gflops: nextCpuGflops,
        estimated_tflops: nextEstimatedTflops,
        tier,
        last_heartbeat: now,
      });

      const updated = stmtFindNodeById.get(existing.id);
      broadcastNetworkUpdate('node-updated');

      return res.json({
        nodeId: updated.id,
        name: updated.name,
        tier: updated.tier,
        credits: Number(Number(updated.credits).toFixed(6)),
        measuredCpuGflops: updated.measured_cpu_gflops,
        estimatedTflops: updated.estimated_tflops,
        isSharing: Boolean(updated.is_sharing),
      });
    }

    const newNodeId = crypto.randomUUID();
    const parsedCores = Number.isFinite(Number(cpuCores)) ? Number(cpuCores) : null;
    const estimatedTflops = calculateNodeComputeTflops(
      parsedCores,
      parsedCpuGflops,
      gpuName ? String(gpuName) : null,
      parsedVram
    );

    stmtInsertNode.run({
      id: newNodeId,
      name: safeName,
      cpu_model: cpuModel ? String(cpuModel) : null,
      cpu_cores: parsedCores,
      ram_gb: parsedRam,
      gpu_name: gpuName ? String(gpuName) : null,
      gpu_vram_gb: parsedVram,
      measured_cpu_gflops: parsedCpuGflops,
      estimated_tflops: estimatedTflops,
      tier,
      credits: 0,
      is_sharing: 0,
      last_heartbeat: now,
      last_credit_at: null,
      created_at: now,
    });

    broadcastNetworkUpdate('node-registered');

    return res.status(201).json({
      nodeId: newNodeId,
      name: safeName,
      tier,
      credits: 0,
      measuredCpuGflops: parsedCpuGflops,
      estimatedTflops,
      isSharing: false,
    });
  } catch (err) {
    console.error('[POST /register] Errore:', err);
    return res.status(500).json({ error: 'Errore interno durante la registrazione nodo.' });
  }
});

/**
 * POST /heartbeat
 * Riceve il ping periodico (ogni ~5s) dai nodi.
 * Se il nodo e' in Sharing Mode, accredita 0.01 Crediti SYND al minuto.
 */
app.post('/heartbeat', (req, res) => {
  try {
    const { nodeId, sharing } = req.body || {};

    if (!nodeId || typeof nodeId !== 'string') {
      return res.status(400).json({ error: 'nodeId obbligatorio.' });
    }

    const node = stmtFindNodeById.get(nodeId.trim());
    if (!node) {
      return res.status(404).json({
        error: 'Nodo non registrato. Eseguire prima POST /register.',
      });
    }

    const now = Date.now();
    const isSharingNow = Boolean(sharing);
    let updatedCredits = Number(node.credits) || 0;
    let earnedThisTick = 0;
    let nextCreditAt = null;

    if (isSharingNow) {
      if (node.is_sharing && node.last_credit_at) {
        // Calcola i secondi trascorsi dall'ultimo accredito, con tetto di sicurezza
        const rawElapsedSec = Math.max(0, (now - node.last_credit_at) / 1000);
        const boundedElapsedSec = Math.min(rawElapsedSec, MAX_CREDIT_DELTA_SEC);
        earnedThisTick = (boundedElapsedSec / 60) * CREDITS_PER_MINUTE;
        updatedCredits += earnedThisTick;
      }
      // Avvia o aggiorna il timestamp di riferimento per il prossimo intervallo
      nextCreditAt = now;
    }

    const roundedCredits = Number(updatedCredits.toFixed(6));

    stmtUpdateHeartbeat.run({
      id: node.id,
      credits: roundedCredits,
      is_sharing: isSharingNow ? 1 : 0,
      last_heartbeat: now,
      last_credit_at: nextCreditAt,
    });

    const stats = getNetworkStats(now);
    broadcastNetworkUpdate('heartbeat');

    return res.json({
      nodeId: node.id,
      tier: node.tier,
      credits: roundedCredits,
      earnedThisTick: Number(earnedThisTick.toFixed(6)),
      isSharing: isSharingNow,
      onlineNodes: stats.onlineNodes,
      sharingNodes: stats.sharingNodes,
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
      timestamp: now,
    });
  } catch (err) {
    console.error('[GET /leaderboard] Errore:', err);
    return res.status(500).json({ error: 'Errore interno nel recupero classifica.' });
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

server.listen(PORT, () => {
  console.log(`[Synd AI Server] Coordinatore attivo su http://localhost:${PORT}`);
  console.log(`[Synd AI Server] WebSocket attivo su ws://localhost:${PORT}/ws`);
  console.log(`[Synd AI Server] Database SQLite: ${dbPath}`);
});


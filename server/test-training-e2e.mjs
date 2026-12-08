import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateE2eKeyPair,
  deriveJobAesKey as deriveAesKey,
  encryptJsonPayload as encryptJson,
  decryptJsonPayload as decryptJson,
} from './worker-headless.mjs';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_PORT = 3997;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-training-test-'));
const DB_PATH = path.join(TMP_DIR, 'test-db.sqlite');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) return await res.json();
    } catch {
      // Starting up
    }
    await delay(100);
  }
  throw new Error('Coordinator did not start in time.');
}

async function registerNode(payload) {
  const res = await fetch(`${BASE_URL}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(res.status, 201, `Expected 201 from /register, got ${res.status}`);
  return res.json();
}

async function setSharing(nodeId, sharing, authToken) {
  const res = await fetch(`${BASE_URL}/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, sharing, authToken }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

function connectWs() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function waitForWsMessage(ws, predicate, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', handler);
      reject(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`));
    }, timeoutMs);

    const handler = (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(msg);
      }
    };
    ws.on('message', handler);
  });
}

// WebSocket / E2E crypto imported directly from worker-headless.mjs so tests verify the exact canonical E2E protocol.

const serverProc = spawn('node', [path.join(__dirname, 'index.js')], {
  env: {
    ...process.env,
    PORT: String(TEST_PORT),
    DB_PATH,
    CORS_ORIGIN: '*',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let workerProc = null;

async function cleanup() {
  if (workerProc && !workerProc.killed) {
    workerProc.kill('SIGKILL');
  }
  if (!serverProc.killed) {
    serverProc.kill('SIGKILL');
  }
  await delay(150);
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}

try {
  await waitForHealth();

  // Seed DB nodes: richRequester (5.0 SYND), lowCreditRequester (0.5 SYND), mockBusyWorker (for mutual exclusion)
  const reqNode = await registerNode({
    name: 'Training-Requester',
    cpuModel: 'Apple M1',
    cpuCores: 8,
    ramGb: 16,
    gpuName: null,
    gpuVramGb: 0,
    estimatedTflops: 8,
    tier: 'B',
  });
  const lowNode = await registerNode({
    name: 'Poor-Requester',
    cpuModel: 'Intel i5',
    cpuCores: 4,
    ramGb: 8,
    gpuName: null,
    gpuVramGb: 0,
    estimatedTflops: 2,
    tier: 'C',
  });

  // Give Training-Requester >= 5 SYND directly via heartbeat boost? Wait: let's inject credits in DB via node sqlite or passive credit? Better: open DB directly with better-sqlite3 to give requester 10 SYND deterministically!
  const Database = require('better-sqlite3');
  const db = new Database(DB_PATH);
  db.prepare('UPDATE nodes SET credits = 10.0 WHERE id = ?').run(reqNode.nodeId);
  db.prepare('UPDATE nodes SET credits = 0.5 WHERE id = ?').run(lowNode.nodeId);
  db.close();

  // Start real headless worker with --enable-trainer and NO Ollama/vLLM running!
  const workerStateFile = path.join(TMP_DIR, 'headless-worker.json');
  let workerLogs = '';
  workerProc = spawn(
    'node',
    [
      path.join(__dirname, 'worker-headless.mjs'),
      '--server',
      BASE_URL,
      '--engine-url',
      'http://127.0.0.1:19999', // intentionally unused port -> ollamaRunning = false!
      '--name',
      'Headless-GPU-Trainer',
      '--state-file',
      workerStateFile,
      '--enable-trainer',
    ],
    {
      env: {
        ...process.env,
        SYND_TRAINER_DRY_RUN: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  workerProc.stdout.on('data', (d) => {
    workerLogs += d.toString();
  });
  workerProc.stderr.on('data', (d) => {
    workerLogs += d.toString();
  });

  // Poll /status until headless trainer node appears with trainingReady === true & workerReady === false
  let trainerEntry = null;
  const pollStart = Date.now();
  while (Date.now() - pollStart < 10_000) {
    const stRes = await fetch(`${BASE_URL}/leaderboard`);
    const st = await stRes.json();
    trainerEntry = (st.leaderboard || []).find((n) => n.name === 'Headless-GPU-Trainer');
    if (trainerEntry && trainerEntry.trainingReady === true) {
      break;
    }
    await delay(150);
  }
  assert.ok(trainerEntry, `Expected Headless-GPU-Trainer in leaderboard. Worker logs:\n${workerLogs}`);
  assert.equal(
    trainerEntry.workerReady,
    false,
    'Headless trainer without running Ollama/vLLM must have workerReady === false'
  );
  assert.equal(
    trainerEntry.trainingReady,
    true,
    'trainingReady must be decoupled from ollamaRunning'
  );
  assert.ok(
    Array.isArray(trainerEntry.trainingBackends) && trainerEntry.trainingBackends.length > 0,
    'Expected non-empty trainingBackends on trainer node'
  );

  // Connect Requester WS
  const reqWs = await connectWs();
  const poorWs = await connectWs();

  // Check 1: low credits rejected (< 2.0 SYND)
  poorWs.send(
    JSON.stringify({
      type: 'training-request',
      requestId: 'req-poor-1',
      requesterNodeId: lowNode.nodeId,
      authToken: lowNode.authToken,
      requesterE2ePublicKey: 'dummyKey',
      baseModelHf: 'Qwen/Qwen2.5-Coder-7B-Instruct',
      method: 'qlora',
    })
  );
  const poorErr = await waitForWsMessage(
    poorWs,
    (m) => m.type === 'training-error' && m.requestId === 'req-poor-1'
  );
  assert.equal(poorErr.code, 'INSUFFICIENT_CREDITS');

  // Check 2: untrusted model rejected
  const reqKp = await generateE2eKeyPair();
  const reqPubB64 = reqKp.publicKeyB64;
  reqWs.send(
    JSON.stringify({
      type: 'training-request',
      requestId: 'req-evil-1',
      requesterNodeId: reqNode.nodeId,
      authToken: reqNode.authToken,
      requesterE2ePublicKey: reqPubB64,
      baseModelHf: 'evil/custom-remote-code-model',
      method: 'lora',
    })
  );
  const evilErr = await waitForWsMessage(
    reqWs,
    (m) => m.type === 'training-error' && m.requestId === 'req-evil-1'
  );
  assert.equal(evilErr.code, 'UNTRUSTED_MODEL');

  // Check 3: Real E2E encrypted training via worker-headless.mjs --enable-trainer
  const datasetJsonl = [
    JSON.stringify({ instruction: 'Write hello world', input: '', output: 'print("hello")' }),
    JSON.stringify({ prompt: '2+2', completion: '4' }),
  ].join('\n');

  const chunksReceived = [];
  const progressEvents = [];
  let completeMsg = null;

  reqWs.on('message', async (raw) => {
    let m;
    try {
      m = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (m.requestId !== 'req-e2e-train-1' && m.jobId !== completeMsg?.jobId) {
      // We'll match after training-assigned sets currentJobId
    }
  });

  reqWs.send(
    JSON.stringify({
      type: 'training-request',
      requestId: 'req-e2e-train-1',
      requesterNodeId: reqNode.nodeId,
      authToken: reqNode.authToken,
      requesterE2ePublicKey: reqPubB64,
      baseModelHf: 'Qwen/Qwen2.5-Coder-7B-Instruct',
      method: 'qlora',
      maxDurationSec: 300,
    })
  );

  const assigned = await waitForWsMessage(
    reqWs,
    (m) => m.type === 'training-assigned' && m.requestId === 'req-e2e-train-1'
  );
  assert.ok(assigned.jobId);
  assert.ok(assigned.workerE2ePublicKey);

  const aesKey = await deriveAesKey(reqKp.privateKey, assigned.workerE2ePublicKey, assigned.jobId);
  const encPayload = await encryptJson(aesKey, assigned.jobId, {
    baseModelHf: 'Qwen/Qwen2.5-Coder-7B-Instruct',
    method: 'qlora',
    epochs: 2,
    loraRank: 8,
    learningRate: 2e-4,
    maxSeqLen: 512,
    datasetJsonl,
    hfToken: 'hf_SUPER_SECRET_DO_NOT_LOG',
  });

  // Collect progress, artifact chunks, and completion BEFORE sending payload so none are missed
  const donePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Training completion timed out')), 20_000);
    const onMsg = async (raw) => {
      const m = JSON.parse(String(raw));
      if (m.jobId !== assigned.jobId) return;
      if (m.type === 'training-progress') {
        if (m.encryptedProgress) {
          progressEvents.push(await decryptJson(aesKey, assigned.jobId, m.encryptedProgress));
        } else {
          progressEvents.push(m);
        }
      } else if (m.type === 'training-artifact-chunk') {
        const plain = await decryptJson(aesKey, assigned.jobId, m.encryptedChunk);
        chunksReceived[plain.index] = plain.dataB64;
      } else if (m.type === 'training-complete') {
        clearTimeout(timer);
        reqWs.off('message', onMsg);
        resolve(m);
      } else if (m.type === 'training-error') {
        clearTimeout(timer);
        reqWs.off('message', onMsg);
        reject(new Error(`Training failed unexpectedly: ${m.code} - ${m.error}`));
      }
    };
    reqWs.on('message', onMsg);
  });

  reqWs.send(
    JSON.stringify({
      type: 'training-payload',
      jobId: assigned.jobId,
      encryptedPayload: encPayload,
    })
  );

  completeMsg = await donePromise;
  assert.ok(progressEvents.length >= 1, 'Expected at least 1 decrypted training progress event');
  assert.ok(chunksReceived.length >= 1, 'Expected at least 1 decrypted adapter artifact chunk');
  assert.ok(completeMsg.settlement, 'Expected proportional settlement on training completion');
  assert.ok(completeMsg.settlement.creditsTransferred >= 0);

  // Reassemble adapter.tar.gz and verify archive integrity
  const archiveBuf = Buffer.concat(chunksReceived.map((b64) => Buffer.from(b64, 'base64')));
  const outTar = path.join(TMP_DIR, 'received-adapter.tar.gz');
  fs.writeFileSync(outTar, archiveBuf);
  const tarList = execFileSync('tar', ['-tzf', outTar], { encoding: 'utf8' });
  assert.ok(tarList.includes('adapter_config.json'), 'Reassembled tar must contain adapter_config.json');
  assert.ok(!workerLogs.includes('hf_SUPER_SECRET_DO_NOT_LOG'), 'hfToken must NEVER appear in worker logs!');

  // Check 4: Mutual exclusion test!
  // Register a fake worker advertising BOTH ollamaRunning=true + models=['qwen2.5-coder:7b'] AND trainingCapable=true
  const dualNode = await registerNode({
    name: 'Dual-GPU-Node',
    cpuModel: 'AMD EPYC',
    cpuCores: 16,
    ramGb: 64,
    gpuName: 'NVIDIA RTX 4090',
    gpuVramGb: 24,
    estimatedTflops: 82.6,
    tier: 'S',
  });
  await setSharing(dualNode.nodeId, true, dualNode.authToken);
  const dualWs = await connectWs();
  const dualKp = await generateE2eKeyPair();
  const dualPubB64 = dualKp.publicKeyB64;
  dualWs.send(
    JSON.stringify({
      type: 'worker-hello',
      nodeId: dualNode.nodeId,
      authToken: dualNode.authToken,
      isSharing: true,
      ollamaRunning: true,
      models: ['qwen2.5-coder:7b'],
      workerBackend: 'ollama',
      gpuCount: 1,
      e2ePublicKey: dualPubB64,
      trainingCapable: true,
      trainingBackends: ['cuda', 'qlora', 'lora'],
      trainingVramGb: 24,
    })
  );
  await delay(150);

  // Put Dual-GPU-Node into a live inference job first -> verify training CANNOT use Dual-GPU-Node (stop headless temporarily to isolate Dual-GPU-Node!)
  workerProc.kill('SIGKILL');
  await delay(300);

  const assignedInfPromise = waitForWsMessage(
    reqWs,
    (m) => m.type === 'task-assigned' && m.requestId === 'inf-busy-1'
  );
  reqWs.send(
    JSON.stringify({
      type: 'task-request',
      requestId: 'inf-busy-1',
      requesterNodeId: reqNode.nodeId,
      authToken: reqNode.authToken,
      prompt: 'hi',
      model: 'qwen2.5-coder:7b',
    })
  );
  const [workerInfMsg, assignedInf] = await Promise.all([
    waitForWsMessage(dualWs, (m) => m.type === 'worker-task-assign'),
    assignedInfPromise,
  ]);
  const infJobId = workerInfMsg.jobId || assignedInf?.jobId;
  assert.ok(infJobId);

  // While dualNode has active inference job, training-request must NOT route to dualNode
  reqWs.send(
    JSON.stringify({
      type: 'training-request',
      requestId: 'req-busy-excl',
      requesterNodeId: reqNode.nodeId,
      authToken: reqNode.authToken,
      requesterE2ePublicKey: reqPubB64,
      baseModelHf: 'Qwen/Qwen2.5-Coder-7B-Instruct',
      method: 'qlora',
    })
  );
  const busyExclErr = await waitForWsMessage(
    reqWs,
    (m) => m.type === 'training-error' && m.requestId === 'req-busy-excl'
  );
  assert.equal(busyExclErr.code, 'NO_TRAINING_WORKERS_AVAILABLE');
  dualWs.send(
    JSON.stringify({
      type: 'worker-task-complete',
      jobId: infJobId,
      fullResponse: 'done',
      tokensGenerated: 5,
      model: 'qwen2.5-coder:7b',
    })
  );
  await waitForWsMessage(reqWs, (m) => m.type === 'task-complete' && m.requestId === 'inf-busy-1');

  // Now start training on dualNode and verify inference is BLOCKED while training!
  reqWs.send(
    JSON.stringify({
      type: 'training-request',
      requestId: 'req-excl-2',
      requesterNodeId: reqNode.nodeId,
      authToken: reqNode.authToken,
      requesterE2ePublicKey: reqPubB64,
      baseModelHf: 'Qwen/Qwen2.5-Coder-7B-Instruct',
      method: 'qlora',
    })
  );
  const dualTrainAssign = await waitForWsMessage(
    dualWs,
    (m) => m.type === 'worker-training-assign'
  );
  await waitForWsMessage(
    reqWs,
    (m) => m.type === 'training-assigned' && m.requestId === 'req-excl-2'
  );

  // Send inference request -> MUST fail with NO_WORKERS_AVAILABLE because dualNode is busyTraining!
  reqWs.send(
    JSON.stringify({
      type: 'task-request',
      requestId: 'inf-blocked-by-train',
      requesterNodeId: reqNode.nodeId,
      authToken: reqNode.authToken,
      prompt: 'test',
      model: 'qwen2.5-coder:7b',
    })
  );
  const infBlockedErr = await waitForWsMessage(
    reqWs,
    (m) => m.type === 'task-error' && m.requestId === 'inf-blocked-by-train'
  );
  assert.equal(infBlockedErr.code, 'NO_WORKERS_AVAILABLE');

  // Send payload, emit 1 progress event, wait 250ms, then send training-cancel -> verify proportional settlement + clean unlock!
  const dualAes = await deriveAesKey(reqKp.privateKey, dualPubB64, dualTrainAssign.jobId);
  reqWs.send(
    JSON.stringify({
      type: 'training-payload',
      jobId: dualTrainAssign.jobId,
      encryptedPayload: await encryptJson(dualAes, dualTrainAssign.jobId, {
        baseModelHf: 'Qwen/Qwen2.5-Coder-7B-Instruct',
        method: 'qlora',
        datasetJsonl,
      }),
    })
  );
  await waitForWsMessage(dualWs, (m) => m.type === 'worker-training-payload');
  dualWs.send(
    JSON.stringify({
      type: 'worker-training-progress',
      jobId: dualTrainAssign.jobId,
      phase: 'training',
      epoch: 1,
      totalEpochs: 2,
    })
  );
  await delay(250);
  reqWs.send(
    JSON.stringify({
      type: 'training-cancel',
      jobId: dualTrainAssign.jobId,
      requesterNodeId: reqNode.nodeId,
      authToken: reqNode.authToken,
    })
  );
  const cancelWorkerMsg = await waitForWsMessage(
    dualWs,
    (m) => m.type === 'worker-training-cancel' && m.jobId === dualTrainAssign.jobId
  );
  assert.equal(cancelWorkerMsg.jobId, dualTrainAssign.jobId);

  const cancelledEvent = await waitForWsMessage(
    reqWs,
    (m) => m.type === 'training-cancelled' && m.jobId === dualTrainAssign.jobId
  );
  assert.ok(cancelledEvent.settlement, 'Cancelled training that entered running must emit proportional settlement');
  assert.ok(cancelledEvent.settlement.creditsTransferred >= 0);

  // Verify dualNode is unlocked for inference again!
  reqWs.send(
    JSON.stringify({
      type: 'task-request',
      requestId: 'inf-after-cancel',
      requesterNodeId: reqNode.nodeId,
      authToken: reqNode.authToken,
      prompt: 'hi again',
      model: 'qwen2.5-coder:7b',
    })
  );
  const reassignedInf = await waitForWsMessage(
    dualWs,
    (m) => m.type === 'worker-task-assign'
  );
  assert.ok(reassignedInf.jobId);

  reqWs.close();
  poorWs.close();
  dualWs.close();

  console.log('ALL_TRAINING_E2E_CHECKS_PASSED');
} finally {
  await cleanup();
}

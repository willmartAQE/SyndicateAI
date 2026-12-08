import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const Database = require('better-sqlite3');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_PORT = 3996;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-multigpu-test-'));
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
  throw new Error('Server did not start in time.');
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

// Pure coordinator function unit checks first
const srvSrc = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const fnSlice = srvSrc.slice(
  srvSrc.indexOf('function extractExplicitParamB'),
  srvSrc.indexOf('function getNetworkModels')
);
const pureMod = new Function(
  `${fnSlice}\nreturn { matchWorkerModel, extractModelParamB, getMaxSafeParamsForNode, resolveWorkerModel };`
)();

assert.equal(pureMod.getMaxSafeParamsForNode({ gpu_vram_gb: 96, ram_gb: 128, estimated_tflops: 268.8 }), 74);
assert.equal(pureMod.getMaxSafeParamsForNode({ gpu_vram_gb: 48, ram_gb: 64, estimated_tflops: 100 }), 36);
assert.equal(pureMod.extractModelParamB('Qwen/Qwen2.5-Coder-32B-Instruct-AWQ'), 32);
assert.equal(pureMod.extractModelParamB('meta-llama/Llama-3.3-70B-Instruct'), 70);

assert.equal(
  pureMod.matchWorkerModel(['Qwen/Qwen2.5-Coder-32B-Instruct-AWQ'], 'qwen2.5-coder:32b'),
  'Qwen/Qwen2.5-Coder-32B-Instruct-AWQ',
  'Should match HuggingFace vLLM ID with Ollama tag'
);
assert.equal(
  pureMod.matchWorkerModel(['Qwen/Qwen2.5-Coder-32B-Instruct-AWQ'], 'qwen2.5-coder:7b'),
  null,
  'Must NOT match 32B against 7B request'
);

// Live multi-GPU server & multi-slot swarm fan-out integration test
const serverProc = spawn(process.execPath, ['index.js'], {
  cwd: __dirname,
  env: {
    ...process.env,
    PORT: String(TEST_PORT),
    HOST: '127.0.0.1',
    DB_PATH,
  },
  stdio: 'pipe',
});

try {
  await waitForHealth();

  const reqNode = await registerNode({
    name: 'REQ-MAC',
    cpuModel: 'Apple M2',
    cpuCores: 8,
    ramGb: 16,
    gpuName: 'Apple M2',
    gpuVramGb: 12,
  });

  const vllmNode = await registerNode({
    name: 'SERVER-4X4090',
    cpuModel: 'AMD EPYC',
    cpuCores: 64,
    ramGb: 256,
    gpuName: '4× NVIDIA GeForce RTX 4090',
    gpuVramGb: 96,
    gpuCount: 4,
    workerBackend: 'vllm',
    measuredCpuGflops: 320,
  });

  assert.equal(vllmNode.tier, 'S');
  assert.equal(vllmNode.gpuCount, 4);
  assert.equal(vllmNode.workerBackend, 'vllm');
  assert.ok(vllmNode.estimatedTflops < 320, 'TFLOPS must scale linearly (~269), not quadratically!');

  const db = new Database(DB_PATH);
  db.prepare('UPDATE nodes SET credits = 50 WHERE id = ?').run(reqNode.nodeId);
  db.close();

  await setSharing(vllmNode.nodeId, true, vllmNode.authToken);

  const workerWs = await connectWs();
  const reqWs = await connectWs();

  const workerHelloPromise = new Promise((resolve) => {
    workerWs.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'worker-hello-ack' || (msg.type === 'network-update' && msg.leaderboard?.some((n) => n.nodeId === vllmNode.nodeId && n.workerReady))) {
        resolve(msg);
      }
      if (msg.type === 'worker-task-assign') {
        workerWs.send(
          JSON.stringify({
            type: 'worker-task-chunk',
            jobId: msg.jobId,
            token: `chunk:${msg.jobId}`,
            done: false,
          })
        );
        setTimeout(() => {
          workerWs.send(
            JSON.stringify({
              type: 'worker-task-complete',
              jobId: msg.jobId,
              fullResponse: `done:${msg.jobId}`,
              tokensGenerated: 12,
              durationMs: 25,
            })
          );
        }, 40);
      }
    });
  });

  workerWs.send(
    JSON.stringify({
      type: 'worker-hello',
      nodeId: vllmNode.nodeId,
      authToken: vllmNode.authToken,
      isSharing: true,
      ollamaRunning: true,
      workerBackend: 'vllm',
      gpuCount: 4,
      maxConcurrentJobs: 12,
      models: ['Qwen/Qwen2.5-Coder-32B-Instruct-AWQ', 'meta-llama/Llama-3.3-70B-Instruct'],
    })
  );

  await workerHelloPromise;

  const lbRes = await fetch(`${BASE_URL}/leaderboard`).then((r) => r.json());
  const lbVllm = lbRes.leaderboard.find((n) => n.nodeId === vllmNode.nodeId);
  assert.equal(lbVllm.gpuCount, 4);
  assert.equal(lbVllm.workerBackend, 'vllm');
  assert.equal(lbVllm.maxConcurrentJobs, 12);

  // Send a 3-branch Swarm to a SINGLE multi-GPU vLLM server -> all 3 must run concurrently!
  const swarmPromise = new Promise((resolve, reject) => {
    let assignedCount = 0;
    reqWs.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'swarm-assigned') {
        assignedCount = msg.assignments.length;
      } else if (msg.type === 'swarm-complete') {
        resolve({ assignedCount, results: msg.results });
      } else if (msg.type === 'swarm-error') {
        reject(new Error(msg.error));
      }
    });
    reqWs.send(
      JSON.stringify({
        type: 'swarm-request',
        swarmId: 'sw-multigpu-1',
        requesterNodeId: reqNode.nodeId,
        authToken: reqNode.authToken,
        model: 'qwen2.5-coder:32b',
        modelStrategy: 'exact',
        dynamicQueue: true,
        subtasks: [
          { id: 'b1', prompt: 'part 1' },
          { id: 'b2', prompt: 'part 2' },
          { id: 'b3', prompt: 'part 3' },
        ],
      })
    );
  });

  const swResult = await swarmPromise;
  assert.equal(swResult.assignedCount, 3, 'All 3 branches must fan out to 4x4090 vLLM slots in parallel');
  assert.equal(swResult.results.length, 3);

  workerWs.close();
  reqWs.close();
  console.log('ALL_MULTIGPU_COORDINATOR_CHECKS_PASSED');
} finally {
  serverProc.kill('SIGTERM');
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}

// Task 3: Headless worker CLI helpers + E2E + mock OpenAI SSE streaming test
const http = await import('node:http');
const headless = await import('./worker-headless.mjs');

assert.deepEqual(
  headless.parseNvidiaSmiCsv('NVIDIA GeForce RTX 4090, 24576\nNVIDIA GeForce RTX 4090, 24576\n'),
  { gpuName: '2× NVIDIA GeForce RTX 4090', gpuVramGb: 48, gpuCount: 2 }
);

// Byte-for-byte E2E compatibility test between client WebCrypto and headless worker crypto
const reqKp = await globalThis.crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const reqPubB64 = Buffer.from(await globalThis.crypto.subtle.exportKey('spki', reqKp.publicKey)).toString('base64');
const workerKp = await headless.generateE2eKeyPair();
const reqKey = await headless.deriveJobAesKey(reqKp.privateKey, workerKp.publicKeyB64, 'job-e2e-1');
const wrkKey = await headless.deriveJobAesKey(workerKp.privateKey, reqPubB64, 'job-e2e-1');

const sealed = await headless.encryptJsonPayload(reqKey, 'job-e2e-1', { prompt: 'Ciao multi-GPU!', maxTokens: 512 });
const unsealed = await headless.decryptJsonPayload(wrkKey, 'job-e2e-1', sealed);
assert.equal(unsealed.prompt, 'Ciao multi-GPU!');

// Mock OpenAI/vLLM SSE endpoint + dual Ollama/v1 detection test + full E2E roundtrip through coordinator + headless CLI
let dualTagsEnabled = false;
const mockServer = http.createServer((req, res) => {
  if (req.url === '/api/tags') {
    if (!dualTagsEnabled) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:7b' }] }));
    return;
  }
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'Qwen/Qwen2.5-Coder-32B-Instruct-AWQ' }] }));
    return;
  }
  if (req.url === '/v1/chat/completions') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"Fun"}}]}\n');
    setTimeout(() => {
      res.write('data: {"choices":[{"delta":{"content":"ziona!"}}]}\n\ndata: [DONE]\n');
      res.end();
    }, 20);
    return;
  }
  res.writeHead(404).end();
});

await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
const e2eTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-headless-e2e-'));
let e2eServerProc = null;
let headlessProc = null;
try {
  const addr = mockServer.address();
  const engineUrl = `http://127.0.0.1:${addr.port}`;

  // Dual /api/tags + /v1/models must be detected as 'ollama', NOT 'vllm'
  dualTagsEnabled = true;
  const probedOllama = await headless.probeEngine(engineUrl);
  assert.equal(probedOllama.backend, 'ollama', 'Must prioritize /api/tags over /v1/models');

  // Pure /v1/models (vLLM/SGLang) -> 'vllm'
  dualTagsEnabled = false;
  const probed = await headless.probeEngine(engineUrl);
  assert.equal(probed.backend, 'vllm');
  assert.deepEqual(probed.models, ['Qwen/Qwen2.5-Coder-32B-Instruct-AWQ']);

  const chunks = [];
  const res = await headless.executeEngineInference({
    engineUrl,
    backend: probed.backend,
    model: 'Qwen/Qwen2.5-Coder-32B-Instruct-AWQ',
    prompt: 'test',
    onToken: (tok) => chunks.push(tok),
  });
  assert.equal(res.fullResponse, 'Funziona!');
  assert.deepEqual(chunks, ['Fun', 'ziona!']);

  // Real E2E encrypted task-request dispatched through coordinator -> headless worker -> decrypted result
  const e2ePort = TEST_PORT + 1;
  const e2eBase = `http://127.0.0.1:${e2ePort}`;
  const e2eWsUrl = `ws://127.0.0.1:${e2ePort}/ws`;
  const e2eDbPath = path.join(e2eTmpDir, 'e2e-db.sqlite');
  const statePath = path.join(e2eTmpDir, 'worker-state.json');

  e2eServerProc = spawn(process.execPath, ['index.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(e2ePort), HOST: '127.0.0.1', DB_PATH: e2eDbPath },
    stdio: 'pipe',
  });
  for (let i = 0; i < 60; i += 1) {
    try {
      const h = await fetch(`${e2eBase}/health`);
      if (h.ok) break;
    } catch {}
    await delay(100);
  }

  const reqUser = await (
    await fetch(`${e2eBase}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'E2E-REQ', cpuModel: 'M2', cpuCores: 8, ramGb: 16, gpuVramGb: 12 }),
    })
  ).json();
  const db2 = new Database(e2eDbPath);
  db2.prepare('UPDATE nodes SET credits = 50 WHERE id = ?').run(reqUser.nodeId);
  db2.close();

  headlessProc = spawn(
    process.execPath,
    [
      'worker-headless.mjs',
      '--server', e2eBase,
      '--engine-url', engineUrl,
      '--name', 'HEADLESS-VLLM',
      '--state-file', statePath,
    ],
    { cwd: __dirname, stdio: 'pipe' }
  );

  // Wait until headless worker is registered and workerReady === true
  let headlessReady = false;
  for (let i = 0; i < 60; i += 1) {
    const lb = await fetch(`${e2eBase}/leaderboard`).then((r) => r.json());
    if (lb.leaderboard?.some((n) => n.name === 'HEADLESS-VLLM' && n.workerReady && n.e2eReady)) {
      headlessReady = true;
      break;
    }
    await delay(100);
  }
  assert.equal(headlessReady, true, 'Headless worker should become workerReady + e2eReady');

  // Execute real encrypted E2E task-request
  const reqE2eKp = await headless.generateE2eKeyPair();
  const clientWs = new WebSocket(e2eWsUrl);
  await new Promise((resolve) => clientWs.once('open', resolve));

  const finalPlaintext = await new Promise((resolve, reject) => {
    let jobAesKey = null;
    clientWs.on('message', async (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === 'task-assigned') {
        jobAesKey = await headless.deriveJobAesKey(reqE2eKp.privateKey, m.workerE2ePublicKey, m.jobId);
        const encPayload = await headless.encryptJsonPayload(jobAesKey, m.jobId, { prompt: 'Ciao!', maxTokens: 64 });
        clientWs.send(JSON.stringify({ type: 'task-payload', jobId: m.jobId, encryptedPayload: encPayload }));
      } else if (m.type === 'task-complete') {
        assert.equal(m.e2e, true);
        assert.ok(m.encryptedResponse, 'encryptedResponse MUST be forwarded (Critical bug regression test!)');
        const dec = await headless.decryptJsonPayload(jobAesKey, m.jobId, m.encryptedResponse);
        resolve(dec.fullResponse);
      } else if (m.type === 'task-error') {
        reject(new Error(m.error));
      }
    });
    clientWs.send(
      JSON.stringify({
        type: 'task-request',
        requestId: 'e2e-hl-1',
        requesterNodeId: reqUser.nodeId,
        model: 'qwen2.5-coder:32b',
        modelStrategy: 'exact',
        e2e: true,
        requesterE2ePublicKey: reqE2eKp.publicKeyB64,
      })
    );
  });
  assert.equal(finalPlaintext, 'Funziona!');
  clientWs.close();
  console.log('ALL_HEADLESS_WORKER_CHECKS_PASSED');
} finally {
  headlessProc?.kill('SIGTERM');
  e2eServerProc?.kill('SIGTERM');
  mockServer.close();
  fs.rmSync(e2eTmpDir, { recursive: true, force: true });
}

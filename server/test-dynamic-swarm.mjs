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
const TEST_PORT = 3995;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-dyn-swarm-test-'));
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
      // starting
    }
    await delay(100);
  }
  throw new Error('Server did not become healthy in time.');
}

async function registerNode(payload) {
  const res = await fetch(`${BASE_URL}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(res.status, 201);
  return res.json();
}

async function setSharing(nodeId, sharing) {
  const res = await fetch(`${BASE_URL}/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, sharing }),
  });
  assert.equal(res.status, 200);
}

function connectWs() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const messages = [];
    const listeners = new Set();

    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      messages.push(msg);
      for (const fn of listeners) fn(msg);
    });
    ws.on('open', () =>
      resolve({
        ws,
        messages,
        waitFor(predicate, timeoutMs = 6000) {
          const existing = messages.find(predicate);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              listeners.delete(onMsg);
              rej(new Error('Timed out waiting for WS message'));
            }, timeoutMs);
            function onMsg(msg) {
              if (predicate(msg)) {
                clearTimeout(timer);
                listeners.delete(onMsg);
                res(msg);
              }
            }
            listeners.add(onMsg);
          });
        },
      })
    );
    ws.on('error', reject);
  });
}

async function main() {
  const serverProc = spawn('node', [path.join(__dirname, 'index.js')], {
    env: { ...process.env, PORT: String(TEST_PORT), DB_PATH },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLogs = '';
  serverProc.stderr.on('data', (d) => { serverLogs += d.toString(); });
  serverProc.stdout.on('data', (d) => { serverLogs += d.toString(); });

  const sockets = [];
  try {
    await waitForHealth();

    const regReq = await registerNode({
      name: 'SYND-REQ',
      cpuModel: 'Intel Core',
      cpuCores: 4,
      ramGb: 16,
      gpuName: 'Intel Iris',
      gpuVramGb: 1.5,
      measuredCpuGflops: 60,
    });
    // GPU node 8GB VRAM (has starcoder2:3b, qwen3.5:4b, gemma4:12b) -> Best-Fit must pick qwen3.5:4b, skipping 12b offload!
    const regFastGpu = await registerNode({
      name: 'SYND-E22T',
      cpuModel: 'Core Ultra',
      cpuCores: 16,
      ramGb: 32,
      gpuName: 'NVIDIA RTX 5060 Ti',
      gpuVramGb: 8,
      measuredCpuGflops: 140,
    });
    // Second GPU node 8GB VRAM -> slower simulated speed so fast GPU pulls more queued tasks
    const regSecondGpu = await registerNode({
      name: 'SYND-W2',
      cpuModel: 'Ryzen 5',
      cpuCores: 8,
      ramGb: 16,
      gpuName: 'NVIDIA RTX 3060',
      gpuVramGb: 8,
      measuredCpuGflops: 110,
    });
    // Slow CPU straggler 0GB VRAM -> must be excluded by filterFastWorkerPool when fast GPUs exist!
    const regSlowCpu = await registerNode({
      name: 'SYND-MM7G',
      cpuModel: 'AMD A4',
      cpuCores: 2,
      ramGb: 6.9,
      gpuName: null,
      gpuVramGb: 0,
      measuredCpuGflops: 4.4,
    });

    const db = new Database(DB_PATH);
    db.prepare('UPDATE nodes SET credits = 10.0 WHERE id = ?').run(regReq.nodeId);
    db.close();

    await setSharing(regFastGpu.nodeId, true);
    await setSharing(regSecondGpu.nodeId, true);
    await setSharing(regSlowCpu.nodeId, true);

    const wsReq = await connectWs();
    const wsFast = await connectWs();
    const wsSecond = await connectWs();
    const wsSlow = await connectWs();
    sockets.push(wsReq, wsFast, wsSecond, wsSlow);

    wsFast.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: regFastGpu.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['starcoder2:3b', 'qwen3.5:4b', 'gemma4:12b'],
    }));
    wsSecond.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: regSecondGpu.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['starcoder2:3b', 'qwen2.5-coder:7b'],
    }));
    wsSlow.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: regSlowCpu.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['starcoder2:3b', 'qwen2.5-coder:7b'],
    }));

    function attachResponder(client, delayMs, tokens = 120) {
      const seenModels = [];
      client.ws.on('message', async (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'worker-task-assign') {
          seenModels.push(msg.model);
          await delay(delayMs);
          client.ws.send(JSON.stringify({
            type: 'worker-task-complete',
            jobId: msg.jobId,
            fullResponse: `// done on ${msg.model}`,
            tokensGenerated: tokens,
            durationMs: delayMs,
            model: msg.model,
          }));
        }
      });
      return seenModels;
    }

    const fastModels = attachResponder(wsFast, 220, 220);
    const secondModels = attachResponder(wsSecond, 700, 120);
    const slowModels = attachResponder(wsSlow, 2000, 10);

    await delay(150);

    const initialLeaderboard = await (await fetch(`${BASE_URL}/leaderboard`)).json();
    const initialFastNode = initialLeaderboard.leaderboard.find((n) => n.nodeId === regFastGpu.nodeId);
    const initialSecondNode = initialLeaderboard.leaderboard.find((n) => n.nodeId === regSecondGpu.nodeId);
    const getEffectiveSpeed = (node) =>
      node.measuredTokPerSec || Math.max(0.5, node.estimatedTflops * 6);
    const farmerSpeed = (getEffectiveSpeed(initialFastNode) + getEffectiveSpeed(initialSecondNode)) / 2;

    // Test 1: only workers at least as fast as the farmer get Swarm work, including queued tasks.
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'dyn-swarm-1',
      sessionId: 'sess-dyn-1',
      requesterNodeId: regReq.nodeId,
      model: 'qwen2.5-coder:7b',
      modelStrategy: 'best-fit',
      dynamicQueue: true,
      farmerSpeed,
      subtasks: [
        { subtaskId: 'mt-light', label: 'Tests', prompt: 'light task', weight: 'light' },
        { subtaskId: 'mt-heavy-1', label: 'Core Engine', prompt: 'heavy task 1', weight: 'heavy' },
        { subtaskId: 'mt-medium', label: 'API Layer', prompt: 'medium task', weight: 'medium' },
        { subtaskId: 'mt-heavy-2', label: 'Parser Core', prompt: 'heavy task 2', weight: 'heavy' },
      ],
    }));

    const assigned1 = await wsReq.waitFor(
      (m) => m.type === 'swarm-assigned' && m.swarmId === 'dyn-swarm-1'
    );
    assert.equal(assigned1.assignments.length, 1, 'Only the worker above the farmer speed threshold gets an initial task');
    assert.equal(assigned1.assignments[0].workerNodeId, regFastGpu.nodeId);
    assert.equal(assigned1.assignments[0].model, 'qwen3.5:4b', '8GB GPU selects qwen3.5:4b Best-Fit instead of 12b offload');
    // Verify heavy weights were ordered first
    assert.ok(
      assigned1.assignments[0].subtaskId.startsWith('mt-heavy'),
      `Fastest worker must get a heavy subtask first, got ${assigned1.assignments[0].subtaskId}`
    );

    const complete1 = await wsReq.waitFor(
      (m) => m.type === 'swarm-complete' && m.swarmId === 'dyn-swarm-1'
    );
    assert.equal(complete1.results.length, 4, 'All 4 queued subtasks completed via dynamic work-stealing');
    assert.equal(secondModels.length, 0, 'Worker below farmer speed must not receive initial or queued Swarm work');
    assert.equal(slowModels.length, 0, 'Slow 0GB CPU straggler must NOT be assigned parallel Swarm work');
    assert.ok(
      fastModels.length >= 3,
      `Fast worker (220ms) should steal extra queued tasks (>=3), ran ${fastModels.length}`
    );

    // Verify measuredTokPerSec recorded on /leaderboard for fast GPU vs second GPU
    const lbRes = await (await fetch(`${BASE_URL}/leaderboard`)).json();
    const fastNode = lbRes.leaderboard.find((n) => n.nodeId === regFastGpu.nodeId);
    const secondNode = lbRes.leaderboard.find((n) => n.nodeId === regSecondGpu.nodeId);
    assert.ok(fastNode.measuredTokPerSec > secondNode.measuredTokPerSec, 'Fast node must have higher measuredTokPerSec');

    console.log('ALL BEST-FIT, MEASURED TOK/S & DYNAMIC QUEUE TESTS PASSED:', {
      fastWorkerTasksRun: fastModels.length,
      secondWorkerTasksRun: secondModels.length,
      slowStragglerTasksRun: slowModels.length,
      fastBestFitModel: assigned1.assignments[0].model,
      fastTokPerSec: fastNode.measuredTokPerSec,
      secondTokPerSec: secondNode.measuredTokPerSec,
    });
  } finally {
    for (const c of sockets) c?.ws?.close();
    serverProc.kill('SIGTERM');
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

await main();

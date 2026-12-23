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
const TEST_PORT = 3991;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-routing-test-'));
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
      // Server starting up
    }
    await delay(100);
  }
  throw new Error('Coordination server did not become healthy in time.');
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

async function setSharing(nodeId, sharing) {
  const res = await fetch(`${BASE_URL}/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, sharing }),
  });
  assert.equal(res.status, 200, `Expected 200 from /heartbeat, got ${res.status}`);
  return res.json();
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
    ws.on('open', () => resolve({
      ws,
      messages,
      waitFor(predicate, timeoutMs = 5000) {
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
    }));
    ws.on('error', reject);
  });
}

async function main() {
  const serverProc = spawn('node', [path.join(__dirname, 'index.js')], {
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      DB_PATH,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLogs = '';
  serverProc.stdout.on('data', (d) => { serverLogs += String(d); });
  serverProc.stderr.on('data', (d) => { serverLogs += String(d); });

  let wsRequester;
  let wsWorker1;
  let wsWorker2;
  let wsWorkerC;
  let wsWorkerB;

  try {
    const health = await waitForHealth();
    assert.equal(health.benchmarkAdminEnabled, false);
    assert.equal(health.benchmarkCreditFree, true);

    // 1. Register 1 requester + 2 workers with distinct compute power
    const requester = await registerNode({
      name: 'SYND-REQ',
      cpuModel: 'Test CPU',
      cpuCores: 4,
      ramGb: 8,
      gpuName: null,
      gpuVramGb: 0,
      measuredCpuGflops: 120,
    });
    const worker1 = await registerNode({
      name: 'SYND-W1',
      cpuModel: 'Mid CPU',
      cpuCores: 8,
      ramGb: 16,
      gpuName: 'Apple M2',
      gpuVramGb: 12,
      measuredCpuGflops: 200,
    });
    const worker2 = await registerNode({
      name: 'SYND-W2',
      cpuModel: 'High CPU',
      cpuCores: 16,
      ramGb: 64,
      gpuName: 'NVIDIA RTX 4090',
      gpuVramGb: 24,
      measuredCpuGflops: 800,
    });

    assert.equal(requester.credits, 20);
    assert.equal(worker1.credits, requester.credits);
    assert.equal(worker2.credits, requester.credits);
    assert.equal(worker1.tier, 'A');
    assert.equal(worker2.tier, 'S');
    assert.ok(worker2.estimatedTflops > worker1.estimatedTflops);

    // Enable sharing on both workers
    await setSharing(worker1.nodeId, true);
    await setSharing(worker2.nodeId, true);

    // Connect all 3 via WebSocket
    wsRequester = await connectWs();
    wsWorker1 = await connectWs();
    wsWorker2 = await connectWs();

    // Announce worker capabilities
    wsWorker1.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: worker1.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b'],
    }));
    wsWorker2.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: worker2.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b', 'qwen2.5-coder:32b'],
    }));

    await delay(200);

    // Verify GET /network/workers exposes both ready workers and aggregated networkModels
    const workersRes = await fetch(`${BASE_URL}/network/workers`);
    assert.equal(workersRes.status, 200);
    const workersData = await workersRes.json();
    assert.equal(workersData.workers.length, 2);
    const codellamaInfo = workersData.networkModels.find((m) => m.name === 'codellama:7b');
    const qwenInfo = workersData.networkModels.find((m) => m.name === 'qwen2.5-coder:32b');
    assert.equal(codellamaInfo.workerCount, 2);
    assert.equal(qwenInfo.workerCount, 1);
    assert.equal(qwenInfo.maxTier, 'S');

    // 2. Verify INSUFFICIENT_CREDITS when requester has 0 credits
    const dbZero = new Database(DB_PATH);
    dbZero.prepare('UPDATE nodes SET credits = 0 WHERE id = ?').run(requester.nodeId);
    dbZero.close();

    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-insufficient',
      sessionId: 'sess-0',
      requesterNodeId: requester.nodeId,
      prompt: 'Write hello world',
      model: 'codellama:7b',
      language: 'en',
      phase: 'draft',
    }));
    const insufficientMsg = await wsRequester.waitFor(
      (m) => m.type === 'task-error' && m.requestId === 'req-insufficient'
    );
    assert.equal(insufficientMsg.code, 'INSUFFICIENT_CREDITS');

    // Restore requester's 2.0 SYND welcome bonus in the isolated temp DB to test TF * seconds transfers
    const db = new Database(DB_PATH);
    db.prepare('UPDATE nodes SET credits = 2.0 WHERE id = ?').run(requester.nodeId);
    db.close();

    // 3. Verify NO_WORKERS_AVAILABLE for unadvertised model
    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-nomodel',
      sessionId: 'sess-0',
      requesterNodeId: requester.nodeId,
      prompt: 'Write hello world',
      model: 'nonexistent-model:99b',
      language: 'en',
      phase: 'draft',
    }));
    const noModelMsg = await wsRequester.waitFor(
      (m) => m.type === 'task-error' && m.requestId === 'req-nomodel'
    );
    assert.equal(noModelMsg.code, 'NO_WORKERS_AVAILABLE');

    // Attach simulated Ollama worker handlers
    function attachWorkerResponder(client, delayMs, responseText) {
      client.ws.on('message', async (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'worker-task-assign') {
          await delay(delayMs / 2);
          client.ws.send(JSON.stringify({
            type: 'worker-task-chunk',
            jobId: msg.jobId,
            token: responseText.slice(0, 10),
            done: false,
          }));
          await delay(delayMs / 2);
          client.ws.send(JSON.stringify({
            type: 'worker-task-complete',
            jobId: msg.jobId,
            fullResponse: responseText,
            tokensGenerated: 42,
            durationMs: delayMs,
            model: msg.model,
          }));
        }
      });
    }

    attachWorkerResponder(wsWorker2, 650, '```js\nconsole.log("from W2");\n```');
    attachWorkerResponder(wsWorker1, 450, 'PASS_OK');

    // 4. Task #1: should route to highest-power Worker 2 (Tier S)
    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-1',
      sessionId: 'sess-1',
      requesterNodeId: requester.nodeId,
      prompt: 'Create JS factorial',
      model: 'codellama:7b',
      language: 'en',
      phase: 'draft',
    }));

    const assigned1 = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-1'
    );
    assert.equal(assigned1.workerNodeId, worker2.nodeId);

    const chunk1 = await wsRequester.waitFor(
      (m) => m.type === 'task-chunk' && m.requestId === 'req-1'
    );
    assert.equal(chunk1.workerNodeId, worker2.nodeId);

    const complete1 = await wsRequester.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === 'req-1'
    );
    const s1 = complete1.settlement;
    assert.equal(s1.workerNodeId, worker2.nodeId);
    assert.equal(s1.workerTierFactor, 0.5);
    assert.ok(s1.computeUnits > 0);
    assert.equal(
      s1.creditsTransferred,
      Number((s1.workerTierFactor * s1.durationSec).toFixed(6))
    );

    // 5. Task #2 with excludeNodeIds: [worker2.nodeId] -> routes to Worker 1
    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-2',
      sessionId: 'sess-1',
      requesterNodeId: requester.nodeId,
      prompt: 'Audit code',
      model: 'codellama:7b',
      language: 'en',
      phase: 'audit',
      excludeNodeIds: [worker2.nodeId],
    }));

    const assigned2 = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-2'
    );
    assert.equal(assigned2.workerNodeId, worker1.nodeId);

    const complete2 = await wsRequester.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === 'req-2'
    );
    const s2 = complete2.settlement;
    assert.equal(s2.workerNodeId, worker1.nodeId);
    assert.equal(s2.workerTierFactor, 0.3);
    assert.ok(s2.computeUnits > 0);
    assert.equal(
      s2.creditsTransferred,
      Number((s2.workerTierFactor * s2.durationSec).toFixed(6))
    );

    // 6. Verify TF * seconds payout and exact credit conservation (starting from 2.0 SYND welcome bonus)
    const requesterNode = await (await fetch(`${BASE_URL}/nodes/${requester.nodeId}`)).json();
    const w1Node = await (await fetch(`${BASE_URL}/nodes/${worker1.nodeId}`)).json();
    const w2Node = await (await fetch(`${BASE_URL}/nodes/${worker2.nodeId}`)).json();

    const requesterSpent = Number((2.0 - requesterNode.credits).toFixed(6));
    const totalCredited = Number((s1.creditsTransferred + s2.creditsTransferred).toFixed(6));
    assert.equal(requesterSpent, totalCredited, 'Requester debit must equal total credited');
    assert.ok(w2Node.credits >= Number((worker2.credits + s1.creditsTransferred).toFixed(6)));
    assert.ok(w1Node.credits >= Number((worker1.credits + s2.creditsTransferred).toFixed(6)));

    // Verify TF * seconds proportionality: Tier S (0.50 * ~0.65s) earned strictly more than Tier A (0.30 * ~0.45s)
    assert.ok(s1.creditsTransferred > s2.creditsTransferred);
    const expectedRatio = s1.computeUnits / s2.computeUnits;
    const actualRatio = s1.creditsTransferred / s2.creditsTransferred;
    assert.ok(
      Math.abs(expectedRatio - actualRatio) / expectedRatio < 0.02,
      `Expected payout ratio ~${expectedRatio.toFixed(4)}, got ${actualRatio.toFixed(4)}`
    );

    // 7. Verify task-cancel delivers worker-task-cancel
    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-cancel',
      sessionId: 'sess-2',
      requesterNodeId: requester.nodeId,
      prompt: 'Long running task',
      model: 'qwen2.5-coder:32b',
      language: 'en',
      phase: 'draft',
    }));
    const assignedCancel = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-cancel'
    );
    wsRequester.ws.send(JSON.stringify({
      type: 'task-cancel',
      requestId: 'req-cancel',
    }));
    const workerCancelMsg = await wsWorker2.waitFor(
      (m) => m.type === 'worker-task-cancel' && m.jobId === assignedCancel.jobId
    );
    assert.equal(workerCancelMsg.jobId, assignedCancel.jobId);
    const reqCancelErr = await wsRequester.waitFor(
      (m) => m.type === 'task-error' && m.requestId === 'req-cancel'
    );
    assert.equal(reqCancelErr.code, 'CANCELLED');

    // 8. Verify GET /settlements
    const settlementsRes = await fetch(`${BASE_URL}/settlements?nodeId=${requester.nodeId}`);
    assert.equal(settlementsRes.status, 200);
    const settlementsData = await settlementsRes.json();
    assert.equal(settlementsData.settlements.length, 2);
    assert.equal(settlementsData.summary.jobsRequested, 2);
    assert.equal(
      Number(settlementsData.summary.creditsSpentOnCompute.toFixed(6)),
      totalCredited
    );

    // 9. Verify HATR Phase 2 role-aware routing: low-VRAM roles ('lint') dispatch to Tier C with ultra-light model,
    // keeping Tier S/A free for heavy 'coding' tasks.
    const workerC = await registerNode({
      name: 'SYND-WC',
      cpuModel: 'Low CPU',
      cpuCores: 4,
      ramGb: 8,
      gpuName: null,
      gpuVramGb: 0,
      measuredCpuGflops: 120,
    });
    assert.equal(workerC.tier, 'C');
    await setSharing(workerC.nodeId, true);
    wsWorkerC = await connectWs();
    wsWorkerC.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: workerC.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['qwen2.5:1.5b', 'smollm:360m', 'codellama:7b'],
    }));
    wsWorker2.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: worker2.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b', 'qwen2.5:1.5b', 'qwen2.5-coder:32b'],
    }));
    attachWorkerResponder(wsWorkerC, 200, 'LINT_OK');
    await delay(150);

    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-hatr-lint',
      sessionId: 'sess-hatr',
      requesterNodeId: requester.nodeId,
      prompt: 'Run npm run lint and report warnings',
      model: 'codellama:7b',
      modelStrategy: 'best-fit',
      taskCategory: 'lint',
      language: 'en',
      phase: 'draft',
    }));
    const assignedLint = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-hatr-lint'
    );
    assert.equal(
      assignedLint.workerNodeId,
      workerC.nodeId,
      'Expected lint role to route to specialized Tier C worker instead of saturating Tier S/A'
    );
    assert.equal(
      assignedLint.model,
      'qwen2.5:1.5b',
      'Expected lint best-fit to select ultra-light qwen2.5:1.5b instead of 7B codellama'
    );
    const lintCDone = await wsRequester.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === 'req-hatr-lint'
    );

    // Fallback check: if Tier C is busy/excluded, Tier S handles 'lint' using ultra-light 1.5b (NOT 32b!)
    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-hatr-lint-fallback',
      sessionId: 'sess-hatr',
      requesterNodeId: requester.nodeId,
      prompt: 'Run eslint check',
      model: 'qwen2.5-coder:32b',
      modelStrategy: 'best-fit',
      taskCategory: 'lint',
      excludeNodeIds: [workerC.nodeId, worker1.nodeId],
      language: 'en',
      phase: 'draft',
    }));
    const assignedLintFallback = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-hatr-lint-fallback'
    );
    assert.equal(assignedLintFallback.workerNodeId, worker2.nodeId);
    assert.equal(
      assignedLintFallback.model,
      'qwen2.5:1.5b',
      'Expected Tier S fallback on lint to still pick ultra-light 1.5b over 32b'
    );
    await wsRequester.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === 'req-hatr-lint-fallback'
    );

    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-hatr-coding',
      sessionId: 'sess-hatr',
      requesterNodeId: requester.nodeId,
      prompt: 'Refactor multi-module parser',
      model: 'qwen2.5-coder:14b',
      modelStrategy: 'best-fit',
      taskCategory: 'coding',
      language: 'en',
      phase: 'draft',
    }));
    const assignedCoding = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-hatr-coding'
    );
    assert.ok(
      assignedCoding.workerNodeId === worker1.nodeId ||
        assignedCoding.workerNodeId === worker2.nodeId,
      'Expected heavy coding task to route to a Tier A/S worker and not Tier C'
    );
    assert.notEqual(assignedCoding.workerNodeId, workerC.nodeId);
    await wsRequester.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === 'req-hatr-coding'
    );

    // 10. Verify HATR Pillar B (Memory Hierarchy VRAM + RAM offload):
    // Tier B (6GB VRAM + 16GB RAM) declares maxParamsFast=8.5, maxParamsUsable=16 (clamped server-side),
    // serves 7B on 'interactive' tasks and unlocks 14B Q4 on 'agentic' tasks.
    const workerB = await registerNode({
      name: 'SYND-WB',
      cpuModel: 'Ryzen 5 5600',
      cpuCores: 6,
      ramGb: 16,
      gpuName: 'NVIDIA RTX 3060 Laptop',
      gpuVramGb: 6,
      measuredCpuGflops: 200,
      maxParamsFast: 8.5,
      maxParamsUsable: 999, // Spoofed value must be clamped by server to real hardware ceiling (16B)
      memoryOffloadCapable: true,
    });
    assert.equal(workerB.tier, 'B');
    assert.equal(workerB.maxParamsFast, 8.5);
    assert.equal(workerB.maxParamsUsable, 16);
    assert.equal(workerB.memoryOffloadCapable, true);

    await setSharing(workerB.nodeId, true);
    wsWorkerB = await connectWs();
    wsWorkerB.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: workerB.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['qwen2.5-coder:7b', 'qwen2.5-coder:14b'],
      offloadModels: ['qwen2.5-coder:14b'],
      maxParamsFast: 8.5,
      maxParamsUsable: 16,
    }));
    attachWorkerResponder(wsWorkerB, 350, '```ts\nexport const ok = true;\n```');
    await delay(150);

    const wbInfo = await (await fetch(`${BASE_URL}/nodes/${workerB.nodeId}`)).json();
    assert.equal(wbInfo.maxParamsFast, 8.5);
    assert.equal(wbInfo.maxParamsUsable, 16);
    assert.equal(wbInfo.memoryOffloadCapable, true);
    assert.deepEqual(wbInfo.offloadModels, ['qwen2.5-coder:14b']);

    // Interactive mode on Tier B (6GB VRAM + 16GB RAM) must stay within maxParamsFast (8.5B -> 7B)
    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-hatr-tierb-interactive',
      sessionId: 'sess-hatr-b',
      requesterNodeId: requester.nodeId,
      prompt: 'Quick chat reply',
      model: 'qwen2.5-coder:14b',
      modelStrategy: 'best-fit',
      taskCategory: 'coding',
      executionMode: 'interactive',
      excludeNodeIds: [worker1.nodeId, worker2.nodeId, workerC.nodeId],
      language: 'en',
      phase: 'draft',
    }));
    const assignedInteractiveB = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-hatr-tierb-interactive'
    );
    assert.equal(assignedInteractiveB.workerNodeId, workerB.nodeId);
    assert.equal(
      assignedInteractiveB.model,
      'qwen2.5-coder:7b',
      'Expected interactive task on Tier B (6GB+16GB) to stay in fast VRAM (7B)'
    );
    const InteractiveBDone = await wsRequester.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === 'req-hatr-tierb-interactive'
    );
    assert.equal(InteractiveBDone.settlement.workerTierFactor, 0.1);
    assert.equal(
      InteractiveBDone.settlement.capabilityUpliftCredits || 0,
      0,
      'Interactive 7B job within fast VRAM must have zero offload uplift'
    );

    // Agentic mode on Tier B (6GB VRAM + 16GB RAM) must unlock maxParamsUsable (16B -> 14B Q4)
    wsRequester.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-hatr-tierb-agentic',
      sessionId: 'sess-hatr-b',
      requesterNodeId: requester.nodeId,
      prompt: 'Multi-file agentic refactor',
      model: 'qwen2.5-coder:14b',
      modelStrategy: 'best-fit',
      taskCategory: 'coding',
      executionMode: 'agentic',
      excludeNodeIds: [worker1.nodeId, worker2.nodeId, workerC.nodeId],
      language: 'en',
      phase: 'draft',
    }));
    const assignedAgenticB = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-hatr-tierb-agentic'
    );
    assert.equal(assignedAgenticB.workerNodeId, workerB.nodeId);
    assert.equal(
      assignedAgenticB.model,
      'qwen2.5-coder:14b',
      'Expected agentic task on Tier B (6GB+16GB) to unlock 14B Q4 via VRAM+RAM offload'
    );
    const agenticBDone = await wsRequester.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === 'req-hatr-tierb-agentic'
    );

    // 11. Verify HATR Pillar D (Ensemble / MoA proposer fan-out across Tier B + Tier C):
    // Even with a high requester farmerSpeed (80 tok/s), `ensemble: true` dispatches parallel
    // proposals to Tier B (using 14B Q4 via `executionMode: 'agentic'`) and Tier C with distinct temperatures.
    const observedTemps = new Map();
    const recordAssignedTemp = (nodeLabel, client) => {
      client.ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'worker-task-assign' && typeof msg.temperature === 'number') {
          observedTemps.set(nodeLabel, msg.temperature);
        }
      });
    };
    recordAssignedTemp('B', wsWorkerB);
    recordAssignedTemp('C', wsWorkerC);

    wsRequester.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'swarm-hatr-ensemble',
      sessionId: 'sess-hatr-d',
      requesterNodeId: requester.nodeId,
      model: 'qwen2.5-coder:14b',
      modelStrategy: 'best-fit',
      taskCategory: 'coding',
      executionMode: 'agentic',
      ensemble: true,
      farmerSpeed: 80, // Without ensemble:true this would block Tier B/C with NO_FARMER_SPEED_WORKERS!
      excludeNodeIds: [worker1.nodeId, worker2.nodeId],
      language: 'en',
      autoTrimToWorkers: true,
      subtasks: [
        {
          subtaskId: 'prop-1',
          label: 'Proposer 1 (surgical)',
          prompt: 'Fix splitEvenly negative remainder (angle A)',
          temperature: 0.12,
          maxTokens: 512,
        },
        {
          subtaskId: 'prop-2',
          label: 'Proposer 2 (edge-cases)',
          prompt: 'Fix splitEvenly negative remainder (angle B)',
          temperature: 0.26,
          maxTokens: 512,
        },
      ],
    }));

    const ensembleAssigned = await wsRequester.waitFor(
      (m) =>
        (m.type === 'swarm-assigned' || m.type === 'swarm-error') &&
        m.swarmId === 'swarm-hatr-ensemble'
    );
    assert.equal(
      ensembleAssigned.type,
      'swarm-assigned',
      `Expected swarm-assigned for ensemble fan-out, got ${ensembleAssigned.code || ensembleAssigned.error}`
    );
    assert.equal(ensembleAssigned.assignments.length, 2);
    const assignedNodeIds = ensembleAssigned.assignments.map((a) => a.workerNodeId).sort();
    assert.deepEqual(assignedNodeIds, [workerB.nodeId, workerC.nodeId].sort());
    const tierBAssignment = ensembleAssigned.assignments.find(
      (a) => a.workerNodeId === workerB.nodeId
    );
    assert.equal(
      tierBAssignment.model,
      'qwen2.5-coder:14b',
      'Expected Tier B proposer in agentic ensemble to use 14B Q4 via Pillar B offload'
    );

    const ensembleDone = await wsRequester.waitFor(
      (m) => m.type === 'swarm-complete' && m.swarmId === 'swarm-hatr-ensemble'
    );
    assert.equal(ensembleDone.results.length, 2);
    assert.notEqual(
      observedTemps.get('B'),
      observedTemps.get('C'),
      'Expected distinct sampling temperatures forwarded to the ensemble proposers'
    );

    // 12. Verify HATR Pillar E (Incentives for Accepted Contribution):
    // 12a. Specialized role ('lint' on Tier C) & agentic offload (14B on Tier B) receive deterministic uplift
    // while keeping workerTierFactor <= 0.5 (legacy settlement backfill invariant).
    assert.equal(lintCDone.settlement.workerTierFactor, 0.05);
    assert.equal(lintCDone.settlement.contributionKind, 'specialized_role');
    assert.ok(
      lintCDone.settlement.capabilityUpliftCredits > 0,
      'Expected specialized lint role on Tier C to earn role parity uplift'
    );
    assert.ok(
      lintCDone.settlement.creditsTransferred >= 0.08,
      `Expected specialized lint deliverable floor >= 0.08 SYND, got ${lintCDone.settlement.creditsTransferred}`
    );

    assert.equal(agenticBDone.settlement.workerTierFactor, 0.1);
    assert.equal(agenticBDone.settlement.contributionKind, 'offload_agentic');
    assert.ok(
      agenticBDone.settlement.capabilityUpliftCredits > 0,
      'Expected Tier B serving 14B Q4 via VRAM+RAM offload to earn capability uplift'
    );
    assert.ok(
      agenticBDone.settlement.creditsTransferred >
        Number((0.1 * agenticBDone.settlement.durationSec).toFixed(6)),
      'Expected offloaded 14B settlement to exceed raw 0.10 * durationSec'
    );

    // 12b. Post-oracle accepted-contribution bonus: Tier C proposer wins the deterministic test oracle!
    const tierCEnsembleRes = ensembleDone.results.find((r) => r.workerNodeId === workerC.nodeId);
    const tierBEnsembleRes = ensembleDone.results.find((r) => r.workerNodeId === workerB.nodeId);
    assert.ok(tierCEnsembleRes && tierBEnsembleRes, 'Expected both Tier C and Tier B ensemble results');

    // Unauthorized caller (workerB trying to claim/accept a job requested by requester) must be rejected
    const forbiddenAcceptResp = await fetch(`${BASE_URL}/settlements/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: tierCEnsembleRes.jobId,
        requesterNodeId: workerB.nodeId,
        kind: 'ensemble_winning_candidate',
      }),
    });
    assert.equal(forbiddenAcceptResp.status, 403);

    const lbBeforeAccept = await (await fetch(`${BASE_URL}/leaderboard`)).json();
    const totalCreditsBeforeAccept = Number(
      lbBeforeAccept.leaderboard.reduce((acc, n) => acc + n.credits, 0).toFixed(6)
    );
    const reqBeforeAccept = await (await fetch(`${BASE_URL}/nodes/${requester.nodeId}`)).json();
    const wcBeforeAccept = await (await fetch(`${BASE_URL}/nodes/${workerC.nodeId}`)).json();

    wsRequester.ws.send(JSON.stringify({
      type: 'contribution-accepted',
      ackId: 'ack-moa-winner-c',
      jobId: tierCEnsembleRes.jobId,
      requesterNodeId: requester.nodeId,
      kind: 'ensemble_winning_candidate',
    }));

    const acceptAck = await wsRequester.waitFor(
      (m) => m.type === 'contribution-accepted-ack' && m.ackId === 'ack-moa-winner-c'
    );
    assert.equal(acceptAck.accepted, true);
    assert.equal(acceptAck.alreadyAccepted, false);
    assert.equal(acceptAck.contributionKind, 'ensemble_winning_candidate');
    assert.equal(acceptAck.bonusCreditsTransferred, 0.45);

    const reqAfterAccept = await (await fetch(`${BASE_URL}/nodes/${requester.nodeId}`)).json();
    const wcAfterAccept = await (await fetch(`${BASE_URL}/nodes/${workerC.nodeId}`)).json();
    const lbAfterAccept = await (await fetch(`${BASE_URL}/leaderboard`)).json();
    const totalCreditsAfterAccept = Number(
      lbAfterAccept.leaderboard.reduce((acc, n) => acc + n.credits, 0).toFixed(6)
    );

    assert.equal(
      Number((reqBeforeAccept.credits - reqAfterAccept.credits).toFixed(6)),
      0.45,
      'Requester must be debited exact accepted-contribution bonus'
    );
    assert.equal(
      Number((wcAfterAccept.credits - wcBeforeAccept.credits).toFixed(6)),
      0.45,
      'Winning Tier C worker must be credited exact accepted-contribution bonus'
    );
    assert.equal(
      totalCreditsAfterAccept,
      totalCreditsBeforeAccept,
      'Accepted-contribution bonus must preserve exact zero-sum SYND conservation across the network'
    );
    assert.ok(
      acceptAck.settlement.creditsTransferred > tierBEnsembleRes.settlement.creditsTransferred,
      'Winning Tier C ensemble proposer must earn more than unaccepted Tier B proposer'
    );

    // Idempotency: duplicate acceptance on the same jobId (via HTTP or WS) transfers 0 additional credits
    const dupHttpResp = await fetch(`${BASE_URL}/settlements/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: tierCEnsembleRes.jobId,
        requesterNodeId: requester.nodeId,
        kind: 'ensemble_winning_candidate',
      }),
    });
    assert.equal(dupHttpResp.status, 200);
    const dupBody = await dupHttpResp.json();
    assert.equal(dupBody.accepted, true);
    assert.equal(dupBody.alreadyAccepted, true);
    assert.equal(dupBody.bonusCreditsTransferred, 0);

    const wcSettlements = await (
      await fetch(`${BASE_URL}/settlements?nodeId=${workerC.nodeId}`)
    ).json();
    const updatedMoaRow = wcSettlements.settlements.find(
      (s) => s.jobId === tierCEnsembleRes.jobId
    );
    assert.ok(updatedMoaRow, 'Expected winning job settlement in workerC history');
    assert.equal(updatedMoaRow.acceptedContribution, true);
    assert.equal(updatedMoaRow.contributionKind, 'ensemble_winning_candidate');
    assert.equal(updatedMoaRow.acceptedBonusCredits, 0.45);
    assert.equal(
      wcSettlements.summary.creditsEarnedFromCompute,
      Number((wcAfterAccept.credits - workerC.credits).toFixed(6)),
      'Settlement summary creditsEarnedFromCompute must include accepted-contribution bonus'
    );

    console.log('ALL TASK ROUTING & PROPORTIONAL SETTLEMENT TESTS PASSED:', {
      worker2ComputeUnits: s1.computeUnits,
      worker2Credits: s1.creditsTransferred,
      worker1ComputeUnits: s2.computeUnits,
      worker1Credits: s2.creditsTransferred,
      requesterSpent,
      expectedRatio: Number(expectedRatio.toFixed(4)),
      actualRatio: Number(actualRatio.toFixed(4)),
    });
  } catch (err) {
    console.error('TEST FAILED:', err);
    console.error('SERVER LOGS:\n', serverLogs);
    process.exitCode = 1;
  } finally {
    wsRequester?.ws.close();
    wsWorker1?.ws.close();
    wsWorker2?.ws.close();
    wsWorkerC?.ws.close();
    wsWorkerB?.ws.close();
    serverProc.kill('SIGTERM');
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

await main();

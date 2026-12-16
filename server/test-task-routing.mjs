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
    serverProc.kill('SIGTERM');
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

await main();

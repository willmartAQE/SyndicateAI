import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const Database = require('better-sqlite3');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_PORT = 3992;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-swarm-auth-test-'));
const DB_PATH = path.join(TMP_DIR, 'test-swarm-db.sqlite');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createKeyPairIdentity() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const pubB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  return {
    publicKey: pubB64,
    signRegister(nodeId) {
      const authTimestamp = Date.now();
      const msg = `register:${nodeId || 'new'}:${authTimestamp}`;
      const sig = crypto.sign('sha256', Buffer.from(msg, 'utf8'), {
        key: privateKey,
        dsaEncoding: 'ieee-p1363',
      });
      return {
        publicKey: pubB64,
        authTimestamp,
        signature: sig.toString('base64'),
      };
    },
  };
}

async function waitForHealth(timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) return await res.json();
    } catch {
      // Starting
    }
    await delay(100);
  }
  throw new Error('Server did not become healthy in time.');
}

async function registerSignedNode(payload, identity) {
  const auth = identity.signRegister(payload.nodeId || null);
  const res = await fetch(`${BASE_URL}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, ...auth }),
  });
  return { status: res.status, data: await res.json() };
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

  const sockets = [];

  try {
    const health = await waitForHealth();
    assert.equal(health.protocolVersion, '2.1-swarm-e2e');
    assert.equal(health.authEnabled, true);
    assert.equal(health.swarmEnabled, true);

    // 1. Create ECDSA identities & register 1 requester + 3 distinct workers (Tier S, A, B)
    const idReq = createKeyPairIdentity();
    const idW1 = createKeyPairIdentity();
    const idW2 = createKeyPairIdentity();
    const idW3 = createKeyPairIdentity();
    const idAttacker = createKeyPairIdentity();

    const regReq = await registerSignedNode(
      { name: 'SYND-REQ', cpuCores: 4, ramGb: 8, gpuVramGb: 0, measuredCpuGflops: 120 },
      idReq
    );
    assert.equal(regReq.status, 201);
    assert.equal(regReq.data.verifiedIdentity, true);
    assert.equal(regReq.data.credits, 20);
    assert.ok(regReq.data.authToken);

    const regW1 = await registerSignedNode(
      { name: 'SYND-S', cpuCores: 16, ramGb: 64, gpuName: 'NVIDIA RTX 4090', gpuVramGb: 24, measuredCpuGflops: 900 },
      idW1
    );
    const regW2 = await registerSignedNode(
      { name: 'SYND-A', cpuCores: 10, ramGb: 32, gpuName: 'Apple M2 Max', gpuVramGb: 24, measuredCpuGflops: 400 },
      idW2
    );
    const regW3 = await registerSignedNode(
      { name: 'SYND-B', cpuCores: 8, ramGb: 16, gpuName: null, gpuVramGb: 0, measuredCpuGflops: 180 },
      idW3
    );
    assert.equal(regW1.status, 201);
    assert.equal(regW2.status, 201);
    assert.equal(regW3.status, 201);
    assert.equal(regW1.data.credits, regReq.data.credits);
    assert.equal(regW2.data.credits, regReq.data.credits);
    assert.equal(regW3.data.credits, regReq.data.credits);

    // 2. Verify spoofing protections on /register, /heartbeat, and WS
    const spoofRegister = await registerSignedNode(
      { nodeId: regReq.data.nodeId, name: 'SPOOF', cpuCores: 4, ramGb: 8 },
      idAttacker
    );
    assert.equal(spoofRegister.status, 401, 'Spoofed /register must fail with 401');

    const badHeartbeat = await fetch(`${BASE_URL}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Synd-Token': 'wrong-token' },
      body: JSON.stringify({ nodeId: regReq.data.nodeId, sharing: true }),
    });
    assert.equal(badHeartbeat.status, 401, 'Bad X-Synd-Token on /heartbeat must fail with 401');

    // Valid authenticated heartbeats to enable Sharing Mode on W1, W2, W3
    for (const worker of [regW1.data, regW2.data, regW3.data]) {
      const hb = await fetch(`${BASE_URL}/heartbeat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Synd-Token': worker.authToken,
        },
        body: JSON.stringify({ nodeId: worker.nodeId, sharing: true }),
      });
      assert.equal(hb.status, 200);
    }

    // Seed requester credits in temp DB
    const db = new Database(DB_PATH);
    db.prepare('UPDATE nodes SET credits = 5.0 WHERE id = ?').run(regReq.data.nodeId);
    db.close();

    // Connect all 4 via WS
    const wsReq = await connectWs();
    const wsW1 = await connectWs();
    const wsW2 = await connectWs();
    const wsW3 = await connectWs();
    const wsAttacker = await connectWs();
    sockets.push(wsReq, wsW1, wsW2, wsW3, wsAttacker);

    // Verify WS rejects unauthorized task/swarm requests
    wsAttacker.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'swarm-unauth',
      requesterNodeId: regReq.data.nodeId,
      authToken: 'forged-token',
      model: 'codellama:7b',
      subtasks: [{ subtaskId: 'a', label: 'A', prompt: 'hi' }],
    }));
    const unauthMsg = await wsAttacker.waitFor(
      (m) => m.type === 'swarm-error' && m.swarmId === 'swarm-unauth'
    );
    assert.equal(unauthMsg.code, 'UNAUTHORIZED');

    // Announce worker capabilities with valid tokens
    wsW1.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: regW1.data.nodeId,
      authToken: regW1.data.authToken,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b', 'qwen2.5-coder:32b'],
    }));
    wsW2.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: regW2.data.nodeId,
      authToken: regW2.data.authToken,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b', 'qwen2.5-coder:32b'],
    }));
    wsW3.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: regW3.data.nodeId,
      authToken: regW3.data.authToken,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b'],
    }));

    await delay(200);

    // Attach parallel worker responders with staggered delays
    function attachSwarmWorker(client, delayMs, tag, shouldDrop = false) {
      client.ws.on('message', async (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'worker-task-assign') {
          await delay(delayMs / 2);
          if (shouldDrop) {
            client.ws.close();
            return;
          }
          client.ws.send(JSON.stringify({
            type: 'worker-task-chunk',
            jobId: msg.jobId,
            token: `// ${tag}\n`,
            done: false,
          }));
          await delay(delayMs / 2);
          client.ws.send(JSON.stringify({
            type: 'worker-task-complete',
            jobId: msg.jobId,
            fullResponse: `\`\`\`ts\n// ${tag}\nexport const ok = true;\n\`\`\``,
            tokensGenerated: 30,
            durationMs: delayMs,
            model: msg.model,
          }));
        }
      });
    }

    attachSwarmWorker(wsW1, 600, 'W1-Arch');
    attachSwarmWorker(wsW2, 450, 'W2-Perf');
    attachSwarmWorker(wsW3, 350, 'W3-Sec');

    // 3. Test 3-worker simultaneous Swarm Fan-Out
    const swarm1Start = Date.now();
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'swarm-1',
      sessionId: 'sess-swarm-1',
      requesterNodeId: regReq.data.nodeId,
      authToken: regReq.data.authToken,
      model: 'codellama:7b',
      language: 'en',
      autoTrimToWorkers: true,
      subtasks: [
        { subtaskId: 'arch', label: 'Architect', prompt: 'Build cache' },
        { subtaskId: 'perf', label: 'Perf', prompt: 'Build cache fast' },
        { subtaskId: 'sec', label: 'Sec', prompt: 'Build cache safely' },
      ],
    }));

    const assigned1 = await wsReq.waitFor(
      (m) => m.type === 'swarm-assigned' && m.swarmId === 'swarm-1'
    );
    assert.equal(assigned1.assignments.length, 3);
    const assignedWorkerIds = new Set(assigned1.assignments.map((a) => a.workerNodeId));
    assert.equal(assignedWorkerIds.size, 3, 'All 3 subtasks must run on 3 distinct workers');

    const chunk1 = await wsReq.waitFor(
      (m) => m.type === 'swarm-chunk' && m.swarmId === 'swarm-1'
    );
    assert.ok(chunk1.subtaskId);

    const complete1 = await wsReq.waitFor(
      (m) => m.type === 'swarm-complete' && m.swarmId === 'swarm-1'
    );
    const swarm1Elapsed = Date.now() - swarm1Start;
    // Sequential would take 600+450+350=1400ms; parallel should finish in ~600-900ms
    assert.ok(swarm1Elapsed < 1200, `Expected parallel execution (<1200ms), took ${swarm1Elapsed}ms`);
    assert.equal(complete1.results.length, 3);

    const sumCredits1 = Number(
      complete1.results.reduce((acc, r) => acc + r.settlement.creditsTransferred, 0).toFixed(6)
    );
    assert.equal(
      Number(complete1.totalCreditsTransferred.toFixed(6)),
      sumCredits1
    );
    const reqSpent1 = Number((5.0 - complete1.requesterBalanceAfter).toFixed(6));
    assert.equal(reqSpent1, sumCredits1, 'Requester debit must equal sum of all 3 worker payouts');

    // Verify TF * seconds direct P2P payout across all 3 workers
    const TIER_TF_MAP = { S: 0.5, A: 0.3, B: 0.1, C: 0.05 };
    const rW1 = complete1.results.find((r) => r.workerNodeId === regW1.data.nodeId);
    const rW2 = complete1.results.find((r) => r.workerNodeId === regW2.data.nodeId);
    const rW3 = complete1.results.find((r) => r.workerNodeId === regW3.data.nodeId);
    for (const r of [rW1, rW2, rW3]) {
      assert.equal(r.settlement.workerTierFactor, TIER_TF_MAP[r.settlement.workerTier]);
      assert.equal(
        r.settlement.creditsTransferred,
        Number((r.settlement.workerTierFactor * r.settlement.durationSec).toFixed(6))
      );
    }
    assert.ok(rW1.settlement.creditsTransferred > rW2.settlement.creditsTransferred);
    assert.ok(rW2.settlement.creditsTransferred > rW3.settlement.creditsTransferred);
    assert.ok(rW3.settlement.creditsTransferred > 0);
    const expectedRatio = rW1.settlement.computeUnits / rW2.settlement.computeUnits;
    const actualRatio = rW1.settlement.creditsTransferred / rW2.settlement.creditsTransferred;
    assert.ok(
      Math.abs(expectedRatio - actualRatio) / expectedRatio < 0.02,
      `Expected ratio ~${expectedRatio.toFixed(4)}, got ${actualRatio.toFixed(4)}`
    );

    // 4. Test autoTrimToWorkers: 3 subtasks requested for qwen2.5-coder:32b (only W1 & W2 have it) -> trims to 2
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'swarm-2',
      sessionId: 'sess-swarm-2',
      requesterNodeId: regReq.data.nodeId,
      authToken: regReq.data.authToken,
      model: 'qwen2.5-coder:32b',
      autoTrimToWorkers: true,
      subtasks: [
        { subtaskId: 'a', label: 'A', prompt: 'Q1' },
        { subtaskId: 'b', label: 'B', prompt: 'Q2' },
        { subtaskId: 'c', label: 'C', prompt: 'Q3' },
      ],
    }));

    const assigned2 = await wsReq.waitFor(
      (m) => m.type === 'swarm-assigned' && m.swarmId === 'swarm-2'
    );
    assert.equal(assigned2.assignments.length, 2, 'autoTrimToWorkers must trim 3 subtasks to 2 matching workers');

    const complete2 = await wsReq.waitFor(
      (m) => m.type === 'swarm-complete' && m.swarmId === 'swarm-2'
    );
    assert.equal(complete2.results.length, 2);

    // 5. Test swarm-cancel cancels in-flight jobs on workers
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'swarm-cancel-test',
      sessionId: 'sess-swarm-cancel',
      requesterNodeId: regReq.data.nodeId,
      authToken: regReq.data.authToken,
      model: 'qwen2.5-coder:32b',
      autoTrimToWorkers: true,
      subtasks: [
        { subtaskId: 'x', label: 'X', prompt: 'Cancel me' },
        { subtaskId: 'y', label: 'Y', prompt: 'Cancel me too' },
      ],
    }));
    await wsReq.waitFor(
      (m) => m.type === 'swarm-assigned' && m.swarmId === 'swarm-cancel-test'
    );
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-cancel',
      swarmId: 'swarm-cancel-test',
      authToken: regReq.data.authToken,
    }));
    const swarmCancelled = await wsReq.waitFor(
      (m) => m.type === 'swarm-error' && m.swarmId === 'swarm-cancel-test'
    );
    assert.equal(swarmCancelled.code, 'CANCELLED');
    await wsW1.waitFor((m) => m.type === 'worker-task-cancel');

    // 6. Test fault tolerance: drop W3 mid-swarm while W1 & W2 succeed
    const wsW3Drop = await connectWs();
    sockets.push(wsW3Drop);
    wsW3Drop.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: regW3.data.nodeId,
      authToken: regW3.data.authToken,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b'],
    }));
    await delay(150);
    attachSwarmWorker(wsW3Drop, 200, 'W3-Drop', true);

    wsReq.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'swarm-fault',
      sessionId: 'sess-swarm-fault',
      requesterNodeId: regReq.data.nodeId,
      authToken: regReq.data.authToken,
      model: 'codellama:7b',
      autoTrimToWorkers: true,
      subtasks: [
        { subtaskId: 'arch', label: 'Architect', prompt: 'Fault test' },
        { subtaskId: 'perf', label: 'Perf', prompt: 'Fault test' },
        { subtaskId: 'sec', label: 'Sec', prompt: 'Fault test' },
      ],
    }));

    const subErr = await wsReq.waitFor(
      (m) => m.type === 'swarm-subtask-error' && m.swarmId === 'swarm-fault'
    );
    assert.equal(subErr.code, 'WORKER_DISCONNECTED');

    const completeFault = await wsReq.waitFor(
      (m) => m.type === 'swarm-complete' && m.swarmId === 'swarm-fault'
    );
    assert.equal(completeFault.results.length, 2, 'Remaining 2 branches must still complete gracefully');

    console.log('ALL SWARM + ECDSA AUTH TESTS PASSED:', {
      swarm1ElapsedMs: swarm1Elapsed,
      swarm1Workers: complete1.results.map((r) => ({
        name: r.workerName,
        computeUnits: r.settlement.computeUnits,
        credits: r.settlement.creditsTransferred,
      })),
      swarm1TotalCredits: sumCredits1,
      proportionalRatioExpected: Number(expectedRatio.toFixed(4)),
      proportionalRatioActual: Number(actualRatio.toFixed(4)),
      trimmedTo2Workers: assigned2.assignments.length,
      faultTolerantCompletedBranches: completeFault.results.length,
    });
  } catch (err) {
    console.error('TEST FAILED:', err);
    console.error('SERVER LOGS:\n', serverLogs);
    process.exitCode = 1;
  } finally {
    for (const s of sockets) {
      try { s.ws.close(); } catch { /* ignore */ }
    }
    serverProc.kill('SIGTERM');
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

await main();

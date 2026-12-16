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
const TEST_PORT = 3997;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-peer-trust-'));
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
      // Server booting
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
    ws.on('open', () =>
      resolve({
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
  serverProc.stdout.on('data', (d) => {
    serverLogs += String(d);
  });
  serverProc.stderr.on('data', (d) => {
    serverLogs += String(d);
  });

  let wsRequester;
  let wsFlaky;
  let wsReliable;

  try {
    await waitForHealth();

    const requester = await registerNode({
      name: 'TRUST-REQ',
      cpuModel: 'Test CPU',
      cpuCores: 4,
      ramGb: 16,
      gpuName: null,
      gpuVramGb: 0,
      measuredCpuGflops: 120,
    });
    // W-FLAKY ha hardware ~3x piu' veloce di W-RELIABLE, quindi domina finche' resta >= soglia trust (20)
    const flaky = await registerNode({
      name: 'W-FLAKY',
      cpuModel: 'RTX 4090 Node',
      cpuCores: 16,
      ramGb: 64,
      gpuName: 'NVIDIA RTX 4090',
      gpuVramGb: 24,
      measuredCpuGflops: 900,
    });
    const reliable = await registerNode({
      name: 'W-RELIABLE',
      cpuModel: 'RTX 3060 Node',
      cpuCores: 12,
      ramGb: 32,
      gpuName: 'NVIDIA RTX 3060',
      gpuVramGb: 12,
      measuredCpuGflops: 400,
    });

    await setSharing(flaky.nodeId, true);
    await setSharing(reliable.nodeId, true);

    wsRequester = await connectWs();
    wsFlaky = await connectWs();
    wsReliable = await connectWs();

    for (const [sock, node] of [
      [wsFlaky, flaky],
      [wsReliable, reliable],
    ]) {
      sock.ws.send(
        JSON.stringify({
          type: 'worker-hello',
          nodeId: node.nodeId,
          isSharing: true,
          ollamaRunning: true,
          models: ['qwen2.5-coder:7b'],
        })
      );
    }
    await delay(150);

    // W-FLAKY fallisce sempre con WORKER_EXECUTION_ERROR
    wsFlaky.ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'worker-task-assign') {
        wsFlaky.ws.send(
          JSON.stringify({
            type: 'worker-task-error',
            jobId: msg.jobId,
            error: 'Simulated Ollama crash on flaky worker',
          })
        );
      }
    });

    let reliableMode = 'complete';
    wsReliable.ws.on('message', async (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'worker-task-assign' && reliableMode === 'complete') {
        await delay(80);
        wsReliable.ws.send(
          JSON.stringify({
            type: 'worker-task-complete',
            jobId: msg.jobId,
            fullResponse: 'console.log("reliable ok");',
            tokensGenerated: 24,
            durationMs: 80,
            model: msg.model,
          })
        );
      }
    });

    // 1. 4 fallimenti consecutivi di W-FLAKY -> trust da 50 a 10 (< soglia 20)
    for (let i = 1; i <= 4; i += 1) {
      const reqId = `req-flaky-${i}`;
      wsRequester.ws.send(
        JSON.stringify({
          type: 'task-request',
          requestId: reqId,
          sessionId: 'sess-trust-1',
          requesterNodeId: requester.nodeId,
          prompt: `Task ${i}`,
          model: 'qwen2.5-coder:7b',
          language: 'en',
          phase: 'draft',
        })
      );
      const assigned = await wsRequester.waitFor(
        (m) => m.type === 'task-assigned' && m.requestId === reqId
      );
      assert.equal(assigned.workerNodeId, flaky.nodeId);
      const errMsg = await wsRequester.waitFor(
        (m) => m.type === 'task-error' && m.requestId === reqId
      );
      assert.equal(errMsg.code, 'WORKER_EXECUTION_ERROR');
    }

    const dbRead = new Database(DB_PATH, { readonly: true });
    const flakyRowAfter4 = dbRead
      .prepare('SELECT * FROM peer_trust WHERE peer_id = ?')
      .get(flaky.nodeId);
    dbRead.close();
    assert.equal(flakyRowAfter4.score, 10);
    assert.equal(flakyRowAfter4.failure_count, 4);
    assert.equal(flakyRowAfter4.success_count, 0);

    // 2. Task #5 senza excludeNodeIds: deve instradare automaticamente su W-RELIABLE
    wsRequester.ws.send(
      JSON.stringify({
        type: 'task-request',
        requestId: 'req-routed-reliable',
        sessionId: 'sess-trust-2',
        requesterNodeId: requester.nodeId,
        prompt: 'Task 5',
        model: 'qwen2.5-coder:7b',
        language: 'en',
        phase: 'draft',
      })
    );
    const assignedReliable = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-routed-reliable'
    );
    assert.equal(assignedReliable.workerNodeId, reliable.nodeId);

    await wsRequester.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === 'req-routed-reliable'
    );

    const dbRead2 = new Database(DB_PATH, { readonly: true });
    const reliableAfterOk = dbRead2
      .prepare('SELECT * FROM peer_trust WHERE peer_id = ?')
      .get(reliable.nodeId);
    dbRead2.close();
    assert.equal(reliableAfterOk.score, 52);
    assert.equal(reliableAfterOk.success_count, 1);
    assert.equal(reliableAfterOk.failure_count, 0);

    // 3. task-cancel dal requester NON deve penalizzare il worker
    reliableMode = 'hold';
    wsRequester.ws.send(
      JSON.stringify({
        type: 'task-request',
        requestId: 'req-cancel-safe',
        sessionId: 'sess-trust-3',
        requesterNodeId: requester.nodeId,
        prompt: 'Cancel test',
        model: 'qwen2.5-coder:7b',
        language: 'en',
        phase: 'draft',
      })
    );
    const assignedForCancel = await wsRequester.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-cancel-safe'
    );
    assert.equal(assignedForCancel.workerNodeId, reliable.nodeId);
    wsRequester.ws.send(
      JSON.stringify({
        type: 'task-cancel',
        requestId: 'req-cancel-safe',
        jobId: assignedForCancel.jobId,
      })
    );
    const cancelErr = await wsRequester.waitFor(
      (m) => m.type === 'task-error' && m.requestId === 'req-cancel-safe'
    );
    assert.equal(cancelErr.code, 'CANCELLED');

    const dbRead3 = new Database(DB_PATH, { readonly: true });
    const reliableAfterCancel = dbRead3
      .prepare('SELECT * FROM peer_trust WHERE peer_id = ?')
      .get(reliable.nodeId);
    dbRead3.close();
    assert.equal(reliableAfterCancel.score, 52);
    assert.equal(reliableAfterCancel.failure_count, 0);

    // 4. Verifica decadimento esponenziale verso 50 (half-life 12h): dopo 24h score 10 -> ~40, quindi -10 -> ~30
    const dbWrite = new Database(DB_PATH);
    dbWrite
      .prepare('UPDATE peer_trust SET last_updated_at = ? WHERE peer_id = ?')
      .run(Date.now() - 24 * 3_600_000, flaky.nodeId);
    dbWrite.close();

    wsRequester.ws.send(
      JSON.stringify({
        type: 'task-request',
        requestId: 'req-decay-check',
        sessionId: 'sess-trust-4',
        requesterNodeId: requester.nodeId,
        prompt: 'Decay check',
        model: 'qwen2.5-coder:7b',
        language: 'en',
        excludeNodeIds: [reliable.nodeId],
        phase: 'draft',
      })
    );
    await wsRequester.waitFor(
      (m) => m.type === 'task-error' && m.requestId === 'req-decay-check'
    );

    const dbRead4 = new Database(DB_PATH, { readonly: true });
    const flakyAfterDecay = dbRead4
      .prepare('SELECT * FROM peer_trust WHERE peer_id = ?')
      .get(flaky.nodeId);
    dbRead4.close();
    assert.ok(
      flakyAfterDecay.score >= 29.5 && flakyAfterDecay.score <= 30.5,
      `Expected ~30 after 24h decay (10 -> 40) minus 10 failure penalty, got ${flakyAfterDecay.score}`
    );

    console.log('ALL PEER TRUST SCORING TESTS PASSED:', {
      flakyAfter4: flakyRowAfter4.score,
      reliableAfterOk: reliableAfterOk.score,
      reliableAfterCancel: reliableAfterCancel.score,
      flakyAfter24hDecayAnd1Fail: flakyAfterDecay.score,
    });
  } catch (err) {
    console.error('SERVER LOGS:\n', serverLogs);
    throw err;
  } finally {
    try { wsRequester?.ws?.close(); } catch {}
    try { wsFlaky?.ws?.close(); } catch {}
    try { wsReliable?.ws?.close(); } catch {}
    serverProc.kill('SIGTERM');
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

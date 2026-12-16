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
const TEST_PORT = 3998;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-federation-'));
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
      PUBLIC_COORDINATOR_URL: 'https://primary.syndai.example',
      COORDINATOR_SEEDS: 'https://seed-eu.syndai.example, https://seed-us.syndai.example/',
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
  let wsWorker;

  try {
    await waitForHealth();

    // 1. Seeded coordinator list
    const initialPeersRes = await fetch(`${BASE_URL}/peers/coordinators`);
    assert.equal(initialPeersRes.status, 200);
    const initialPeers = await initialPeersRes.json();
    const initialUrls = initialPeers.coordinators.map((c) => c.url);
    assert.ok(initialUrls.includes('https://primary.syndai.example'));
    assert.ok(initialUrls.includes('https://seed-eu.syndai.example'));
    assert.ok(initialUrls.includes('https://seed-us.syndai.example'));

    // 2. Reject invalid / private SSRF URLs in default gossip mode
    for (const badUrl of [
      'not-a-url',
      'ftp://bad.example.com',
      'http://localhost:3001',
      'http://127.0.0.1:3001',
      'http://192.168.1.40:3001',
      'http://10.0.0.9:3001',
    ]) {
      const badRes = await fetch(`${BASE_URL}/peers/coordinators/announce`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: badUrl }),
      });
      assert.equal(badRes.status, 400, `Expected 400 for rejected gossip URL: ${badUrl}`);
    }

    // 3. Accept valid public coordinator URL & return in GET /peers/coordinators
    const announceRes = await fetch(`${BASE_URL}/peers/coordinators/announce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://community-node.syndai.example/' }),
    });
    assert.equal(announceRes.status, 200);
    const afterAnnounceRes = await fetch(`${BASE_URL}/peers/coordinators`);
    const afterAnnounce = await afterAnnounceRes.json();
    assert.ok(
      afterAnnounce.coordinators.some((c) => c.url === 'https://community-node.syndai.example')
    );

    // 4. Deterministic SHA-256 settlement receipt verification
    const requester = await registerNode({
      name: 'FED-REQ',
      cpuModel: 'Test CPU',
      cpuCores: 4,
      ramGb: 16,
      gpuName: null,
      gpuVramGb: 0,
      measuredCpuGflops: 120,
    });
    const worker = await registerNode({
      name: 'FED-WORKER',
      cpuModel: 'Test GPU',
      cpuCores: 12,
      ramGb: 32,
      gpuName: 'NVIDIA RTX 4080',
      gpuVramGb: 16,
      measuredCpuGflops: 650,
    });
    await setSharing(worker.nodeId, true);

    wsRequester = await connectWs();
    wsWorker = await connectWs();

    wsWorker.ws.send(
      JSON.stringify({
        type: 'worker-hello',
        nodeId: worker.nodeId,
        isSharing: true,
        ollamaRunning: true,
        models: ['qwen2.5-coder:7b'],
      })
    );
    await delay(150);

    wsWorker.ws.on('message', async (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'worker-task-assign') {
        await delay(60);
        wsWorker.ws.send(
          JSON.stringify({
            type: 'worker-task-complete',
            jobId: msg.jobId,
            fullResponse: 'export const ok = true;',
            tokensGenerated: 18,
            durationMs: 60,
            model: msg.model,
          })
        );
      }
    });

    const reqId = 'req-receipt-check';
    wsRequester.ws.send(
      JSON.stringify({
        type: 'task-request',
        requestId: reqId,
        sessionId: 'sess-receipt-1',
        requesterNodeId: requester.nodeId,
        prompt: 'Write ok flag',
        model: 'qwen2.5-coder:7b',
        language: 'en',
        phase: 'draft',
      })
    );

    const completeMsg = await wsRequester.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === reqId
    );
    const s = completeMsg.settlement;
    assert.ok(s && typeof s.receiptHash === 'string', 'Expected settlement.receiptHash');
    assert.match(s.receiptHash, /^[a-f0-9]{64}$/);

    const expectedCanonical = `${s.jobId}|${s.requesterNodeId}|${s.workerNodeId}|${s.model}|${s.computeUnits}|${s.creditsTransferred}|${s.createdAt}`;
    const expectedHash = crypto.createHash('sha256').update(expectedCanonical).digest('hex');
    assert.equal(s.receiptHash, expectedHash);

    const dbRead = new Database(DB_PATH, { readonly: true });
    const row = dbRead
      .prepare('SELECT receipt_hash FROM task_settlements WHERE id = ?')
      .get(s.jobId);
    dbRead.close();
    assert.equal(row?.receipt_hash, expectedHash);

    console.log('PASS: federation gossip + SSRF checks + SHA-256 settlement receipts verified.');
  } finally {
    wsRequester?.ws?.close();
    wsWorker?.ws?.close();
    serverProc.kill('SIGTERM');
    await delay(150);
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
    if (process.exitCode && serverLogs) {
      console.error(serverLogs);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});


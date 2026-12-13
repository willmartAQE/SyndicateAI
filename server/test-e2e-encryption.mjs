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

const subtle = globalThis.crypto.subtle;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_PORT = 3993;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-e2e-test-'));
const DB_PATH = path.join(TMP_DIR, 'test-e2e-db.sqlite');

const SECRET_PROMPT = 'TOP_SECRET_ALGO_98765_DO_NOT_LEAK';
const SECRET_SOLUTION_1 = 'SECRET_SOLUTION_ALPHA_111';
const SECRET_SOLUTION_2 = 'SECRET_SOLUTION_BETA_222';
const BENCHMARK_ADMIN_TOKEN = 'test-benchmark-admin-token-with-32-bytes-minimum';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bytesToBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function base64ToBytes(b64) {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

async function generateEcdhPair() {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const spki = await subtle.exportKey('spki', kp.publicKey);
  return {
    publicKeyB64: bytesToBase64(new Uint8Array(spki)),
    privateKey: kp.privateKey,
  };
}

async function deriveAesKey(privateKey, peerPubB64, jobId) {
  const peerPub = await subtle.importKey(
    'spki',
    base64ToBytes(peerPubB64),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const bits = await subtle.deriveBits({ name: 'ECDH', public: peerPub }, privateKey, 256);
  const hkdf = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const enc = new TextEncoder();
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode(`synd-e2e-v1:${jobId}`),
      info: enc.encode('aes-256-gcm'),
    },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptJson(aesKey, jobId, obj) {
  const enc = new TextEncoder();
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(jobId) },
    aesKey,
    enc.encode(JSON.stringify(obj))
  );
  return { iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ct)) };
}

async function decryptJson(aesKey, jobId, envelope) {
  const enc = new TextEncoder();
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(envelope.iv), additionalData: enc.encode(jobId) },
    aesKey,
    base64ToBytes(envelope.ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(pt));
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

function connectWs(wireLog) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const messages = [];
    const listeners = new Set();

    const origSend = ws.send.bind(ws);
    ws.send = (data) => {
      wireLog.push(String(data));
      return origSend(data);
    };

    ws.on('message', (raw) => {
      const rawStr = String(raw);
      wireLog.push(rawStr);
      const msg = JSON.parse(rawStr);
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
  const wireLog = [];
  const serverProc = spawn('node', [path.join(__dirname, 'index.js')], {
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      DB_PATH,
      SYND_BENCHMARK_ADMIN_TOKEN: BENCHMARK_ADMIN_TOKEN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const sockets = [];
  try {
    const health = await waitForHealth();
    assert.equal(health.e2eEnabled, true);
    assert.equal(health.protocolVersion, '2.1-swarm-e2e');
    assert.equal(health.benchmarkAdminEnabled, true);
    assert.equal(health.benchmarkCreditFree, true);

    const req = await registerNode({ name: 'E2E-REQ', cpuCores: 4, ramGb: 8, measuredCpuGflops: 120 });
    const wNoE2e = await registerNode({ name: 'NO-E2E-W', cpuCores: 16, ramGb: 64, gpuName: 'RTX 4090', gpuVramGb: 24, measuredCpuGflops: 800 });
    const w1 = await registerNode({ name: 'E2E-W1', cpuCores: 16, ramGb: 64, gpuName: 'RTX 4090', gpuVramGb: 24, measuredCpuGflops: 800 });
    const w2 = await registerNode({ name: 'E2E-W2', cpuCores: 8, ramGb: 32, gpuName: 'Apple M2 Max', gpuVramGb: 24, measuredCpuGflops: 400 });

    await setSharing(wNoE2e.nodeId, true);
    await setSharing(w1.nodeId, true);
    await setSharing(w2.nodeId, true);

    const db = new Database(DB_PATH);
    db.prepare('UPDATE nodes SET credits = 5.0 WHERE id = ?').run(req.nodeId);
    db.close();

    const wsReq = await connectWs(wireLog);
    const wsNoE2e = await connectWs(wireLog);
    sockets.push(wsReq, wsNoE2e);

    // 1. Fail-closed check: only non-E2E worker online -> NO_E2E_WORKERS_AVAILABLE
    wsNoE2e.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: wNoE2e.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b'],
    }));
    await delay(150);

    const ephFail = await generateEcdhPair();
    wsReq.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-fail-closed',
      requesterNodeId: req.nodeId,
      model: 'codellama:7b',
      e2e: true,
      requesterE2ePublicKey: ephFail.publicKeyB64,
    }));
    const failClosedMsg = await wsReq.waitFor(
      (m) => m.type === 'task-error' && m.requestId === 'req-fail-closed'
    );
    assert.equal(failClosedMsg.code, 'NO_E2E_WORKERS_AVAILABLE', 'Must fail closed when no E2E worker exists');

    // Disconnect non-E2E worker and connect 2 E2E workers
    wsNoE2e.ws.close();
    const wsW1 = await connectWs(wireLog);
    const wsW2 = await connectWs(wireLog);
    sockets.push(wsW1, wsW2);

    const kpW1 = await generateEcdhPair();
    const kpW2 = await generateEcdhPair();

    wsW1.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: w1.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b'],
      e2ePublicKey: kpW1.publicKeyB64,
    }));
    wsW2.ws.send(JSON.stringify({
      type: 'worker-hello',
      nodeId: w2.nodeId,
      isSharing: true,
      ollamaRunning: true,
      models: ['codellama:7b'],
      e2ePublicKey: kpW2.publicKeyB64,
    }));
    await delay(150);

    function attachE2eWorker(client, workerKp, secretReply, delayMs) {
      client.ws.on('message', async (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'worker-task-assign') {
          assert.equal(msg.e2e, true);
          assert.equal(msg.prompt, undefined, 'Coordinator must NOT send plaintext prompt');
          const aesKey = await deriveAesKey(workerKp.privateKey, msg.requesterE2ePublicKey, msg.jobId);
          const payload = await decryptJson(aesKey, msg.jobId, msg.encryptedPayload);
          assert.ok(payload.prompt.includes(SECRET_PROMPT));

          await delay(delayMs / 2);
          const encChunk = await encryptJson(aesKey, msg.jobId, { token: secretReply.slice(0, 12) });
          client.ws.send(JSON.stringify({
            type: 'worker-task-chunk',
            jobId: msg.jobId,
            encryptedChunk: encChunk,
            done: false,
          }));

          await delay(delayMs / 2);
          const encResp = await encryptJson(aesKey, msg.jobId, { fullResponse: secretReply });
          client.ws.send(JSON.stringify({
            type: 'worker-task-complete',
            jobId: msg.jobId,
            e2e: true,
            encryptedResponse: encResp,
            tokensGenerated: 25,
            durationMs: delayMs,
            model: msg.model,
          }));
        }
      });
    }

    attachE2eWorker(wsW1, kpW1, SECRET_SOLUTION_1, 350);
    attachE2eWorker(wsW2, kpW2, SECRET_SOLUTION_2, 250);

    // 2. Single E2E Task Routing
    const ephSingle = await generateEcdhPair();
    wsReq.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: 'req-e2e-1',
      sessionId: 'sess-e2e-1',
      requesterNodeId: req.nodeId,
      model: 'codellama:7b',
      e2e: true,
      requesterE2ePublicKey: ephSingle.publicKeyB64,
    }));

    const assigned1 = await wsReq.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === 'req-e2e-1'
    );
    assert.equal(assigned1.e2e, true);
    const aesSingle = await deriveAesKey(ephSingle.privateKey, assigned1.workerE2ePublicKey, assigned1.jobId);
    const encPayload1 = await encryptJson(aesSingle, assigned1.jobId, {
      prompt: SECRET_PROMPT,
      language: 'en',
      temperature: 0.2,
      maxTokens: 512,
    });

    // Verify AES-GCM tamper detection before sending
    const tampered = {
      iv: encPayload1.iv,
      ciphertext: encPayload1.ciphertext.slice(0, -4) + 'AAAA',
    };
    await assert.rejects(
      () => decryptJson(aesSingle, assigned1.jobId, tampered),
      'Tampered AES-GCM ciphertext must fail authentication'
    );

    wsReq.ws.send(JSON.stringify({
      type: 'task-payload',
      requestId: 'req-e2e-1',
      jobId: assigned1.jobId,
      requesterE2ePublicKey: ephSingle.publicKeyB64,
      encryptedPayload: encPayload1,
    }));

    const chunk1 = await wsReq.waitFor(
      (m) => m.type === 'task-chunk' && m.requestId === 'req-e2e-1'
    );
    assert.equal(chunk1.token, undefined);
    const decChunk1 = await decryptJson(aesSingle, assigned1.jobId, chunk1.encryptedChunk);
    assert.equal(decChunk1.token, SECRET_SOLUTION_1.slice(0, 12));

    const complete1 = await wsReq.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === 'req-e2e-1'
    );
    assert.equal(complete1.fullResponse, undefined);
    const decResp1 = await decryptJson(aesSingle, assigned1.jobId, complete1.encryptedResponse);
    assert.equal(decResp1.fullResponse, SECRET_SOLUTION_1);
    assert.ok(complete1.settlement.creditsTransferred > 0);

    // 3. Parallel E2E Swarm (2 workers simultaneously)
    const ephA = await generateEcdhPair();
    const ephB = await generateEcdhPair();
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'swarm-e2e-1',
      sessionId: 'sess-e2e-swarm',
      requesterNodeId: req.nodeId,
      model: 'codellama:7b',
      e2e: true,
      autoTrimToWorkers: true,
      subtasks: [
        { subtaskId: 'b1', label: 'Branch 1', requesterE2ePublicKey: ephA.publicKeyB64 },
        { subtaskId: 'b2', label: 'Branch 2', requesterE2ePublicKey: ephB.publicKeyB64 },
      ],
    }));

    const swarmAssigned = await wsReq.waitFor(
      (m) => m.type === 'swarm-assigned' && m.swarmId === 'swarm-e2e-1'
    );
    assert.equal(swarmAssigned.e2e, true);
    assert.equal(swarmAssigned.assignments.length, 2);

    const keyMap = new Map();
    const payloads = [];
    for (const a of swarmAssigned.assignments) {
      const eph = a.subtaskId === 'b1' ? ephA : ephB;
      const aes = await deriveAesKey(eph.privateKey, a.workerE2ePublicKey, a.jobId);
      keyMap.set(a.jobId, aes);
      payloads.push({
        subtaskId: a.subtaskId,
        jobId: a.jobId,
        requesterE2ePublicKey: eph.publicKeyB64,
        encryptedPayload: await encryptJson(aes, a.jobId, {
          prompt: `${SECRET_PROMPT} [${a.subtaskId}]`,
          language: 'en',
        }),
      });
    }

    wsReq.ws.send(JSON.stringify({
      type: 'swarm-payload',
      swarmId: 'swarm-e2e-1',
      payloads,
    }));

    const swarmComplete = await wsReq.waitFor(
      (m) => m.type === 'swarm-complete' && m.swarmId === 'swarm-e2e-1'
    );
    assert.equal(swarmComplete.results.length, 2);
    const decryptedSwarmTexts = [];
    for (const r of swarmComplete.results) {
      assert.equal(r.fullResponse, undefined);
      const dec = await decryptJson(keyMap.get(r.jobId), r.jobId, r.encryptedResponse);
      decryptedSwarmTexts.push(dec.fullResponse);
    }
    assert.ok(decryptedSwarmTexts.includes(SECRET_SOLUTION_1));
    assert.ok(decryptedSwarmTexts.includes(SECRET_SOLUTION_2));

    // 4. Benchmark admin requires E2E and never transfers credits, even with zero balance.
    const plaintextAdminRequestId = 'req-benchmark-plaintext';
    wsReq.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: plaintextAdminRequestId,
      requesterNodeId: req.nodeId,
      benchmarkAdminToken: BENCHMARK_ADMIN_TOKEN,
      prompt: 'plaintext must be rejected',
      model: 'codellama:7b',
    }));
    const plaintextAdminError = await wsReq.waitFor(
      (m) => m.type === 'task-error' && m.requestId === plaintextAdminRequestId
    );
    assert.equal(plaintextAdminError.code, 'E2E_REQUIRED');

    const benchmarkDb = new Database(DB_PATH);
    benchmarkDb.prepare('UPDATE nodes SET credits = 0 WHERE id = ?').run(req.nodeId);
    benchmarkDb.close();

    const balanceDb = new Database(DB_PATH);
    const benchmarkBalanceBefore = balanceDb
      .prepare('SELECT credits FROM nodes WHERE id = ?')
      .get(req.nodeId).credits;
    balanceDb.close();
    const ephBenchmark = await generateEcdhPair();
    const benchmarkRequestId = 'req-benchmark-admin';
    wsReq.ws.send(JSON.stringify({
      type: 'task-request',
      requestId: benchmarkRequestId,
      requesterNodeId: req.nodeId,
      benchmarkAdminToken: BENCHMARK_ADMIN_TOKEN,
      model: 'codellama:7b',
      e2e: true,
      requesterE2ePublicKey: ephBenchmark.publicKeyB64,
    }));
    const benchmarkAssigned = await wsReq.waitFor(
      (m) => m.type === 'task-assigned' && m.requestId === benchmarkRequestId
    );
    assert.equal(benchmarkAssigned.benchmarkAdmin, true);
    const workerCreditsDb = new Database(DB_PATH);
    workerCreditsDb.prepare(`
      UPDATE nodes
      SET credits = 12.345678, time_for_compute_credits = 7.654321,
          is_sharing = 1, last_credit_at = ?
      WHERE id = ?
    `).run(Date.now(), benchmarkAssigned.workerNodeId);
    workerCreditsDb.close();
    await delay(400);
    await setSharing(benchmarkAssigned.workerNodeId, true);
    const workerBalanceDb = new Database(DB_PATH);
    const workerCreditsDuringBenchmark = workerBalanceDb
      .prepare('SELECT credits, time_for_compute_credits FROM nodes WHERE id = ?')
      .get(benchmarkAssigned.workerNodeId);
    workerBalanceDb.close();
    assert.deepEqual(workerCreditsDuringBenchmark, {
      credits: 12.345678,
      time_for_compute_credits: 7.654321,
    });
    const benchmarkKey = await deriveAesKey(
      ephBenchmark.privateKey,
      benchmarkAssigned.workerE2ePublicKey,
      benchmarkAssigned.jobId,
    );
    wsReq.ws.send(JSON.stringify({
      type: 'task-payload',
      requestId: benchmarkRequestId,
      jobId: benchmarkAssigned.jobId,
      requesterE2ePublicKey: ephBenchmark.publicKeyB64,
      encryptedPayload: await encryptJson(benchmarkKey, benchmarkAssigned.jobId, {
        prompt: SECRET_PROMPT,
        language: 'en',
        temperature: 0.2,
        maxTokens: 512,
      }),
    }));
    const benchmarkComplete = await wsReq.waitFor(
      (m) => m.type === 'task-complete' && m.requestId === benchmarkRequestId
    );
    assert.equal(benchmarkComplete.settlement.benchmarkAdmin, true);
    assert.equal(benchmarkComplete.settlement.creditsTransferred, 0);
    assert.equal(benchmarkComplete.settlement.requesterBalanceAfter, 0);

    const swarmBenchmarkId = 'swarm-benchmark-admin';
    const ephSwarmBenchmark = [
      await generateEcdhPair(),
      await generateEcdhPair(),
    ];
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: swarmBenchmarkId,
      requesterNodeId: req.nodeId,
      benchmarkAdminToken: BENCHMARK_ADMIN_TOKEN,
      model: 'codellama:7b',
      e2e: true,
      autoTrimToWorkers: true,
      subtasks: ephSwarmBenchmark.map((keyPair, index) => ({
        subtaskId: `benchmark-${index + 1}`,
        label: `Benchmark ${index + 1}`,
        requesterE2ePublicKey: keyPair.publicKeyB64,
      })),
    }));
    const swarmBenchmarkAssigned = await wsReq.waitFor(
      (m) => m.type === 'swarm-assigned' && m.swarmId === swarmBenchmarkId
    );
    assert.equal(swarmBenchmarkAssigned.benchmarkAdmin, true);
    const swarmBenchmarkKeys = new Map();
    const swarmBenchmarkPayloads = [];
    for (const assignment of swarmBenchmarkAssigned.assignments) {
      const keyPair = ephSwarmBenchmark[Number(assignment.subtaskId.slice(-1)) - 1];
      const aesKey = await deriveAesKey(
        keyPair.privateKey,
        assignment.workerE2ePublicKey,
        assignment.jobId,
      );
      swarmBenchmarkKeys.set(assignment.jobId, aesKey);
      swarmBenchmarkPayloads.push({
        subtaskId: assignment.subtaskId,
        jobId: assignment.jobId,
        requesterE2ePublicKey: keyPair.publicKeyB64,
        encryptedPayload: await encryptJson(aesKey, assignment.jobId, {
          prompt: `${SECRET_PROMPT} [${assignment.subtaskId}]`,
          language: 'en',
        }),
      });
    }
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-payload',
      swarmId: swarmBenchmarkId,
      payloads: swarmBenchmarkPayloads,
    }));
    const swarmBenchmarkComplete = await wsReq.waitFor(
      (m) => m.type === 'swarm-complete' && m.swarmId === swarmBenchmarkId
    );
    assert.equal(swarmBenchmarkComplete.totalCreditsTransferred, 0);
    assert.ok(swarmBenchmarkComplete.results.length > 0);
    for (const result of swarmBenchmarkComplete.results) {
      assert.equal(result.settlement.benchmarkAdmin, true);
      assert.equal(result.settlement.creditsTransferred, 0);
      assert.ok(await decryptJson(
        swarmBenchmarkKeys.get(result.jobId),
        result.jobId,
        result.encryptedResponse,
      ));
    }

    // 6. CRITICAL PROOF: Zero plaintext on the entire WebSocket wire!
    const allWireText = wireLog.join('\n');
    assert.equal(allWireText.includes(SECRET_PROMPT), false, 'Secret prompt MUST NOT appear anywhere on the wire');
    assert.equal(allWireText.includes(SECRET_SOLUTION_1), false, 'Secret solution 1 MUST NOT appear anywhere on the wire');
    assert.equal(allWireText.includes(SECRET_SOLUTION_2), false, 'Secret solution 2 MUST NOT appear anywhere on the wire');

    console.log('ALL E2E ENCRYPTION TESTS PASSED:', {
      wireFramesChecked: wireLog.length,
      singleTaskSettlement: complete1.settlement.creditsTransferred,
      swarmTotalCredits: swarmComplete.totalCreditsTransferred,
      benchmarkAdminCredits: benchmarkComplete.settlement.creditsTransferred,
      benchmarkSwarmCredits: swarmBenchmarkComplete.totalCreditsTransferred,
      benchmarkRequesterBalanceBefore: benchmarkBalanceBefore,
      benchmarkRequesterBalanceAfter: benchmarkComplete.settlement.requesterBalanceAfter,
      plaintextLeaksFound: 0,
    });
  } catch (err) {
    console.error('E2E TEST FAILED:', err);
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

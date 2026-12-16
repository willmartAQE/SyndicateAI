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

const subtle = globalThis.crypto.subtle;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_PORT = 3994;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-assembly-test-'));
const DB_PATH = path.join(TMP_DIR, 'test-assembly-db.sqlite');

const SECRET_PROMPT_1 = 'CONFIDENTIAL_CORE_MODULE_ALPHA_42';
const SECRET_PROMPT_2 = 'CONFIDENTIAL_API_BRIDGE_BETA_84';
const SECRET_PROMPT_3 = 'CONFIDENTIAL_SECURITY_GUARD_GAMMA_99';
const SECRET_OUTPUT_PREFIX = 'SECRET_REASSEMBLED_PIECE_';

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

function connectWs(wireLog = null) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const messages = [];
    const listeners = new Set();

    if (wireLog) {
      const origSend = ws.send.bind(ws);
      ws.send = (data) => {
        wireLog.push(String(data));
        return origSend(data);
      };
    }

    ws.on('message', (raw) => {
      const rawStr = String(raw);
      if (wireLog) wireLog.push(rawStr);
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
    env: { ...process.env, PORT: String(TEST_PORT), DB_PATH },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLogs = '';
  serverProc.stderr.on('data', (d) => { serverLogs += d.toString(); });
  serverProc.stdout.on('data', (d) => { serverLogs += d.toString(); });

  const sockets = [];
  try {
    await waitForHealth();

    // Register 1 requester + 4 workers (W1..W4 ordered by descending hardware tier so W4 sits in standby)
    const regReq = await registerNode({
      name: 'SYND-REQ',
      cpuModel: 'Apple M2',
      cpuCores: 8,
      ramGb: 16,
      gpuName: 'Apple M2',
      gpuVramGb: 1.5,
      measuredCpuGflops: 60,
    });
    const regW1 = await registerNode({
      name: 'SYND-W1',
      cpuModel: 'Threadripper',
      cpuCores: 24,
      ramGb: 128,
      gpuName: 'NVIDIA RTX 4090',
      gpuVramGb: 24,
      measuredCpuGflops: 350,
    });
    const regW2 = await registerNode({
      name: 'SYND-W2',
      cpuModel: 'Ryzen 9',
      cpuCores: 16,
      ramGb: 64,
      gpuName: 'NVIDIA RTX 4080',
      gpuVramGb: 16,
      measuredCpuGflops: 240,
    });
    const regW3 = await registerNode({
      name: 'SYND-W3-DROP',
      cpuModel: 'Core i7',
      cpuCores: 12,
      ramGb: 32,
      gpuName: 'NVIDIA RTX 3060',
      gpuVramGb: 12,
      measuredCpuGflops: 150,
    });
    const regW4 = await registerNode({
      name: 'SYND-W4-BACKUP',
      cpuModel: 'Core i5',
      cpuCores: 8,
      ramGb: 16,
      gpuName: null,
      gpuVramGb: 0,
      measuredCpuGflops: 80,
    });

    const db = new Database(DB_PATH);
    db.prepare('UPDATE nodes SET credits = ? WHERE id = ?').run(5.0, regReq.nodeId);
    db.close();

    await setSharing(regW1.nodeId, true);
    await setSharing(regW2.nodeId, true);
    await setSharing(regW3.nodeId, true);
    await setSharing(regW4.nodeId, true);

    const wsReq = await connectWs(wireLog);
    const wsW1 = await connectWs(wireLog);
    const wsW2 = await connectWs(wireLog);
    const wsW3 = await connectWs(wireLog);
    const wsW4 = await connectWs(wireLog);
    sockets.push(wsReq, wsW1, wsW2, wsW3, wsW4);

    const w1E2e = await generateEcdhPair();
    const w2E2e = await generateEcdhPair();
    const w3E2e = await generateEcdhPair();
    const w4E2e = await generateEcdhPair();

    function attachWorker(client, nodeId, e2ePair, tag, shouldDrop = false) {
      client.ws.send(JSON.stringify({
        type: 'worker-hello',
        nodeId,
        isSharing: true,
        ollamaRunning: true,
        models: ['qwen2.5-coder:3b'],
        e2ePublicKey: e2ePair.publicKeyB64,
      }));

      client.ws.on('message', async (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type !== 'worker-task-assign') return;

        await delay(80);
        if (shouldDrop) {
          client.ws.close();
          return;
        }

        if (msg.e2e) {
          const aesKey = await deriveAesKey(e2ePair.privateKey, msg.requesterE2ePublicKey, msg.jobId);
          const dec = await decryptJson(aesKey, msg.jobId, msg.encryptedPayload);
          const replyText = `${SECRET_OUTPUT_PREFIX}${tag}:${dec.prompt.slice(0, 24)}`;
          const encChunk = await encryptJson(aesKey, msg.jobId, { token: `${SECRET_OUTPUT_PREFIX}${tag}\n` });
          client.ws.send(JSON.stringify({
            type: 'worker-task-chunk',
            jobId: msg.jobId,
            e2e: true,
            encryptedChunk: encChunk,
            done: false,
          }));
          await delay(80);
          const encResp = await encryptJson(aesKey, msg.jobId, { fullResponse: replyText });
          client.ws.send(JSON.stringify({
            type: 'worker-task-complete',
            jobId: msg.jobId,
            e2e: true,
            encryptedResponse: encResp,
            tokensGenerated: 20,
            durationMs: 160,
            model: msg.model,
          }));
        } else {
          client.ws.send(JSON.stringify({
            type: 'worker-task-chunk',
            jobId: msg.jobId,
            token: `// ${tag}\n`,
            done: false,
          }));
          await delay(80);
          client.ws.send(JSON.stringify({
            type: 'worker-task-complete',
            jobId: msg.jobId,
            fullResponse: `// ${tag}: ${msg.prompt}`,
            tokensGenerated: 20,
            durationMs: 160,
            model: msg.model,
          }));
        }
      });
    }

    attachWorker(wsW1, regW1.nodeId, w1E2e, 'W1');
    attachWorker(wsW2, regW2.nodeId, w2E2e, 'W2');
    attachWorker(wsW3, regW3.nodeId, w3E2e, 'W3-DROP', true);
    attachWorker(wsW4, regW4.nodeId, w4E2e, 'W4-BACKUP');

    await delay(200);

    // =========================================================================
    // TEST A: Plaintext Assembly Line + Task Hash + Failover Reassignment
    // =========================================================================
    const taskHashA = 'a1b2c3d4';
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'assembly-plain-1',
      taskHash: taskHashA,
      sessionId: 'sess-assembly-plain',
      requesterNodeId: regReq.nodeId,
      model: 'qwen2.5-coder:3b',
      language: 'it',
      autoTrimToWorkers: false,
      allowReassign: true,
      subtasks: [
        { subtaskId: 'mt-1', microtaskHash: `${taskHashA}-1`, label: 'Core', prompt: 'Part 1' },
        { subtaskId: 'mt-2', microtaskHash: `${taskHashA}-2`, label: 'API', prompt: 'Part 2' },
        { subtaskId: 'mt-3', microtaskHash: `${taskHashA}-3`, label: 'Guards', prompt: 'Part 3' },
      ],
    }));

    const assignedA = await wsReq.waitFor(
      (m) => m.type === 'swarm-assigned' && m.swarmId === 'assembly-plain-1'
    );
    assert.equal(assignedA.taskHash, taskHashA);
    assert.equal(assignedA.assignments.length, 3);
    assert.equal(assignedA.assignments[2].workerNodeId, regW3.nodeId);
    assert.equal(assignedA.assignments[2].microtaskHash, `${taskHashA}-3`);

    const reassignedA = await wsReq.waitFor(
      (m) => m.type === 'swarm-subtask-reassigned' && m.swarmId === 'assembly-plain-1'
    );
    assert.equal(reassignedA.taskHash, taskHashA);
    assert.equal(reassignedA.subtaskId, 'mt-3');
    assert.equal(reassignedA.microtaskHash, `${taskHashA}-3`);
    assert.ok(
      [regW1.nodeId, regW2.nodeId].includes(reassignedA.workerNodeId),
      'Dropped W3 must fail over to a worker at least as fast as the requester'
    );
    assert.equal(reassignedA.retryCount, 1);

    const completeA = await wsReq.waitFor(
      (m) => m.type === 'swarm-complete' && m.swarmId === 'assembly-plain-1'
    );
    assert.equal(completeA.taskHash, taskHashA);
    assert.equal(completeA.results.length, 3, 'All 3 micro-tasks must complete after failover');
    assert.equal(completeA.errors.length, 0);

    const mt3ResultA = completeA.results.find((r) => r.subtaskId === 'mt-3');
    assert.equal(mt3ResultA.workerNodeId, reassignedA.workerNodeId);
    assert.equal(mt3ResultA.microtaskHash, `${taskHashA}-3`);
    assert.ok(['W1', 'W2'].some((worker) => mt3ResultA.fullResponse.includes(worker)));

    // Verify the dropped and too-slow workers earned no extra credits.
    const dbCheckA = new Database(DB_PATH, { readonly: true });
    const w3RowA = dbCheckA.prepare('SELECT credits FROM nodes WHERE id = ?').get(regW3.nodeId);
    const w4RowA = dbCheckA.prepare('SELECT credits FROM nodes WHERE id = ?').get(regW4.nodeId);
    const fallbackRowA = dbCheckA.prepare('SELECT credits FROM nodes WHERE id = ?').get(reassignedA.workerNodeId);
    dbCheckA.close();
    assert.equal(Number(w3RowA.credits), Number(regW3.credits), 'Dropped worker W3 must earn 0 extra credits');
    assert.equal(Number(w4RowA.credits), Number(regW4.credits), 'Slower worker W4 must not receive failover work');
    const fallbackInitial = reassignedA.workerNodeId === regW1.nodeId ? Number(regW1.credits) : Number(regW2.credits);
    assert.ok(Number(fallbackRowA.credits) > fallbackInitial, 'Eligible failover worker must earn credits');

    // =========================================================================
    // TEST B: E2E Encrypted Assembly Line + Failover Reassignment
    // =========================================================================
    // Reconnect a dropping W3 for Test B
    const wsW3DropB = await connectWs(wireLog);
    sockets.push(wsW3DropB);
    attachWorker(wsW3DropB, regW3.nodeId, w3E2e, 'W3-DROP-B', true);
    await delay(150);

    const taskHashB = 'e5f60718';
    const e2eMap = {
      'mt-1': { kp: await generateEcdhPair(), prompt: SECRET_PROMPT_1 },
      'mt-2': { kp: await generateEcdhPair(), prompt: SECRET_PROMPT_2 },
      'mt-3': { kp: await generateEcdhPair(), prompt: SECRET_PROMPT_3 },
    };

    const jobKeys = new Map();
    const wireLogStartIdx = wireLog.length;

    wsReq.ws.send(JSON.stringify({
      type: 'swarm-request',
      swarmId: 'assembly-e2e-2',
      taskHash: taskHashB,
      sessionId: 'sess-assembly-e2e',
      requesterNodeId: regReq.nodeId,
      model: 'qwen2.5-coder:3b',
      language: 'en',
      autoTrimToWorkers: false,
      allowReassign: true,
      e2e: true,
      subtasks: [
        { subtaskId: 'mt-1', microtaskHash: `${taskHashB}-1`, label: 'Core', requesterE2ePublicKey: e2eMap['mt-1'].kp.publicKeyB64 },
        { subtaskId: 'mt-2', microtaskHash: `${taskHashB}-2`, label: 'API', requesterE2ePublicKey: e2eMap['mt-2'].kp.publicKeyB64 },
        { subtaskId: 'mt-3', microtaskHash: `${taskHashB}-3`, label: 'Guards', requesterE2ePublicKey: e2eMap['mt-3'].kp.publicKeyB64 },
      ],
    }));

    const assignedB = await wsReq.waitFor(
      (m) => m.type === 'swarm-assigned' && m.swarmId === 'assembly-e2e-2'
    );
    assert.equal(assignedB.e2e, true);

    const sealedPayloads = [];
    for (const a of assignedB.assignments) {
      const entry = e2eMap[a.subtaskId];
      const aesKey = await deriveAesKey(entry.kp.privateKey, a.workerE2ePublicKey, a.jobId);
      jobKeys.set(a.jobId, aesKey);
      sealedPayloads.push({
        subtaskId: a.subtaskId,
        jobId: a.jobId,
        requesterE2ePublicKey: entry.kp.publicKeyB64,
        encryptedPayload: await encryptJson(aesKey, a.jobId, { prompt: entry.prompt, language: 'en' }),
      });
    }
    wsReq.ws.send(JSON.stringify({ type: 'swarm-payload', swarmId: 'assembly-e2e-2', payloads: sealedPayloads }));

    const reassignedB = await wsReq.waitFor(
      (m) => m.type === 'swarm-subtask-reassigned' && m.swarmId === 'assembly-e2e-2'
    );
    assert.equal(reassignedB.e2e, true);
    assert.ok(reassignedB.workerE2ePublicKey, 'Reassigned E2E event must include backup worker ECDH key');
    assert.ok(
      [regW1.nodeId, regW2.nodeId].includes(reassignedB.workerNodeId),
      'E2E failover must also exclude workers slower than the requester'
    );

    // Requester re-encrypts ONLY mt-3 for the eligible worker's new jobId.
    const freshMt3Kp = await generateEcdhPair();
    const mt3BackupAes = await deriveAesKey(freshMt3Kp.privateKey, reassignedB.workerE2ePublicKey, reassignedB.jobId);
    jobKeys.set(reassignedB.jobId, mt3BackupAes);
    wsReq.ws.send(JSON.stringify({
      type: 'swarm-payload',
      swarmId: 'assembly-e2e-2',
      payloads: [{
        subtaskId: 'mt-3',
        jobId: reassignedB.jobId,
        requesterE2ePublicKey: freshMt3Kp.publicKeyB64,
        encryptedPayload: await encryptJson(mt3BackupAes, reassignedB.jobId, {
          prompt: SECRET_PROMPT_3,
          language: 'en',
        }),
      }],
    }));

    const completeB = await wsReq.waitFor(
      (m) => m.type === 'swarm-complete' && m.swarmId === 'assembly-e2e-2'
    );
    assert.equal(completeB.results.length, 3);

    // Decrypt all 3 results
    const decryptedOutputs = [];
    for (const r of completeB.results) {
      assert.equal(r.e2e, true);
      const aesKey = jobKeys.get(r.jobId);
      assert.ok(aesKey);
      const dec = await decryptJson(aesKey, r.jobId, r.encryptedResponse);
      decryptedOutputs.push(dec.fullResponse);
    }
    assert.ok(
      decryptedOutputs.some(
        (text) =>
          ['W1', 'W2'].some((worker) => text.includes(worker)) &&
          text.includes('CONFIDENTIAL_SECURITY')
      )
    );

    // Verify ZERO plaintext prompts or responses crossed the coordinator wire in Test B
    const testBWire = wireLog.slice(wireLogStartIdx).join('\n');
    for (const secret of [SECRET_PROMPT_1, SECRET_PROMPT_2, SECRET_PROMPT_3, SECRET_OUTPUT_PREFIX]) {
      assert.equal(
        testBWire.includes(secret),
        false,
        `Coordinator wire must never contain plaintext secret: ${secret}`
      );
    }

    console.log('ALL ASSEMBLY LINE TESTS PASSED:', {
      testATaskHash: completeA.taskHash,
      testAResults: completeA.results.map((r) => ({
        microtaskHash: r.microtaskHash,
        worker: r.workerName,
      })),
      testBTaskHash: completeB.taskHash,
      testBReassignedTo: reassignedB.workerName,
      zeroPlaintextLeakedOnWire: true,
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

#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const E2E_SALT_PREFIX = 'synd-e2e-v1:';
const E2E_HKDF_INFO = 'aes-256-gcm';
const RAW_TRAINING_CHUNK_BYTES = 1_500_000;
const ALLOWED_REMOTE_TRAINING_PREFIXES = [
  'Qwen/Qwen2.5',
  'Qwen/Qwen3',
  'meta-llama/Llama-3',
  'mistralai/',
  'google/gemma',
  'deepseek-ai/',
  'codellama/',
  'bigcode/',
];

export function isAllowedRemoteTrainingModel(modelId) {
  const trimmed = String(modelId || '').trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\') || /\s/.test(trimmed)) {
    return false;
  }
  return ALLOWED_REMOTE_TRAINING_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function resolveTrainerPythonExecutable() {
  const venvPy = path.join(os.homedir(), '.syndai', 'trainer-venv', 'bin', 'python');
  if (fs.existsSync(venvPy)) {
    return venvPy;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function resolveCanonicalTrainerScript() {
  const candidate = path.join(__dirname, '..', 'scripts', 'train_lora.py');
  if (fs.existsSync(candidate)) return candidate;
  const fallback = path.join(os.homedir(), '.syndai', 'trainer', 'train_lora.py');
  return fallback;
}

export function probeCanonicalTrainer({ dryRunTrainer = false, hw = null } = {}) {
  const pythonExec = resolveTrainerPythonExecutable();
  const scriptPath = resolveCanonicalTrainerScript();
  if (!fs.existsSync(scriptPath)) {
    return {
      trainingCapable: false,
      trainingBackends: [],
      trainingVramGb: 0,
      pythonExec,
      scriptPath,
    };
  }
  try {
    const out = execFileSync(pythonExec, [scriptPath, '--probe'], {
      encoding: 'utf8',
      timeout: 8000,
    });
    const probe = JSON.parse(String(out).trim());
    const backends = [];
    if (probe.cudaAvailable) backends.push('cuda');
    if (probe.mpsAvailable) backends.push('mps');
    if (probe.readyForQlora || (dryRunTrainer && Number(hw?.gpuVramGb || 0) >= 8)) backends.push('qlora');
    if (probe.readyForLora || dryRunTrainer) backends.push('lora');
    const trainingCapable = Boolean(probe.readyForLora || (dryRunTrainer && probe.pythonFound));
    const trainingVramGb = Number(probe.gpuVramGb || hw?.gpuVramGb || 0);
    return {
      trainingCapable,
      trainingBackends: Array.from(new Set(backends)),
      trainingVramGb,
      pythonExec,
      scriptPath,
    };
  } catch {
    return {
      trainingCapable: false,
      trainingBackends: [],
      trainingVramGb: 0,
      pythonExec,
      scriptPath,
    };
  }
}

async function runHeadlessTrainingSubprocess({
  pythonExec,
  scriptPath,
  jobId,
  payload,
  dryRun = false,
  signal,
  onProgress,
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-train-'), { mode: 0o700 });
  try {
    const datasetPath = path.join(tmpDir, 'dataset.jsonl');
    const outDir = path.join(tmpDir, 'out');
    const cfgPath = path.join(tmpDir, 'config.json');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(datasetPath, String(payload.datasetJsonl || ''), 'utf8');

    const cfgObj = {
      baseModelHf: String(payload.baseModelHf || '').trim(),
      method: String(payload.method || 'qlora').trim(),
      epochs: Math.max(1, Math.min(20, Number(payload.epochs) || 2)),
      loraRank: Math.max(4, Math.min(128, Number(payload.loraRank) || 16)),
      learningRate: Number(payload.learningRate) || 2e-4,
      maxSeqLen: Math.max(128, Math.min(8192, Number(payload.maxSeqLen) || 1024)),
      datasetPath,
      outputDir: outDir,
      mergeWeights: false,
      allowAnyModel: false,
    };
    if (typeof payload.hfToken === 'string' && payload.hfToken.trim()) {
      cfgObj.hfToken = payload.hfToken.trim();
    }
    fs.writeFileSync(cfgPath, JSON.stringify(cfgObj), { mode: 0o600 });

    const args = [scriptPath, '--mode', 'train', '--config', cfgPath];
    if (dryRun) {
      args.push('--dry-run');
    }

    const completeInfo = await new Promise((resolve, reject) => {
      const child = spawn(pythonExec, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let lineBuffer = '';
      let doneResult = null;
      let scriptErr = null;
      let stderrTail = '';

      const onAbort = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      const handleLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let ev;
        try {
          ev = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (ev.type === 'progress') {
          onProgress?.(ev);
        } else if (ev.type === 'complete') {
          doneResult = ev;
        } else if (ev.type === 'error') {
          scriptErr = ev.error || 'Errore train_lora.py';
        }
      };

      child.stdout.on('data', (chunk) => {
        lineBuffer += chunk.toString('utf8');
        let idx;
        while ((idx = lineBuffer.indexOf('\n')) !== -1) {
          const line = lineBuffer.slice(0, idx);
          lineBuffer = lineBuffer.slice(idx + 1);
          handleLine(line);
        }
      });
      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
      });
      child.on('error', (err) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      });
      child.on('close', (code) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (lineBuffer.trim()) handleLine(lineBuffer);
        if (signal?.aborted) {
          reject(new Error('Training annullato.'));
          return;
        }
        if (scriptErr) {
          reject(new Error(scriptErr));
          return;
        }
        if (code !== 0 || !doneResult) {
          reject(new Error(`train_lora.py exited with code ${code}: ${stderrTail}`));
          return;
        }
        resolve(doneResult);
      });
    });

    const archiveBuf = fs.readFileSync(completeInfo.archivePath);
    const chunks = [];
    for (let offset = 0; offset < archiveBuf.length; offset += RAW_TRAINING_CHUNK_BYTES) {
      chunks.push(archiveBuf.subarray(offset, offset + RAW_TRAINING_CHUNK_BYTES).toString('base64'));
    }

    return {
      jobId,
      chunks,
      archiveBytes: archiveBuf.length,
      samplesCount: Number(completeInfo.samplesCount) || 0,
      finalLoss: typeof completeInfo.finalLoss === 'number' ? completeInfo.finalLoss : null,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function parseNvidiaSmiCsv(stdout) {
  if (!stdout || typeof stdout !== 'string') return null;
  const rows = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(',');
    if (parts.length < 2) continue;
    const name = parts[0].trim();
    const memMb = Number(parts[1].trim());
    if (name && Number.isFinite(memMb) && memMb > 0) {
      rows.push({ name, memMb });
    }
  }
  if (rows.length === 0) return null;
  const gpuCount = rows.length;
  const totalMb = rows.reduce((s, r) => s + r.memMb, 0);
  const gpuVramGb = Math.round((totalMb / 1024) * 100) / 100;
  const first = rows[0].name;
  const gpuName =
    gpuCount === 1
      ? first
      : rows.every((r) => r.name === first)
        ? `${gpuCount}× ${first}`
        : `${first} + ${gpuCount - 1} GPU`;
  return { gpuName, gpuVramGb, gpuCount };
}

export function detectServerHardware() {
  const cpus = os.cpus() || [];
  const cpuCores = Math.max(1, cpus.length);
  const cpuModel = cpus[0]?.model?.trim() || os.arch();
  const ramGb = Math.round((os.totalmem() / 1024 ** 3) * 100) / 100;

  let gpu = null;
  try {
    const out = execFileSync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    gpu = parseNvidiaSmiCsv(out);
  } catch {
    gpu = null;
  }

  return {
    cpuModel,
    cpuCores,
    ramGb,
    gpuName: gpu?.gpuName || null,
    gpuVramGb: gpu?.gpuVramGb || 0,
    gpuCount: gpu?.gpuCount || 1,
  };
}

export async function generateE2eKeyPair() {
  const subtle = globalThis.crypto.subtle;
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const spki = await subtle.exportKey('spki', kp.publicKey);
  return {
    publicKeyB64: Buffer.from(spki).toString('base64'),
    privateKey: kp.privateKey,
  };
}

export async function deriveJobAesKey(privateKey, peerPublicKeyB64, jobId) {
  const subtle = globalThis.crypto.subtle;
  const peerKey = await subtle.importKey(
    'spki',
    Buffer.from(peerPublicKeyB64, 'base64'),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedBits = await subtle.deriveBits({ name: 'ECDH', public: peerKey }, privateKey, 256);
  const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const enc = new TextEncoder();
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode(`${E2E_SALT_PREFIX}${jobId}`),
      info: enc.encode(E2E_HKDF_INFO),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptJsonPayload(aesKey, jobId, data) {
  const subtle = globalThis.crypto.subtle;
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const encrypted = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(jobId), tagLength: 128 },
    aesKey,
    enc.encode(JSON.stringify(data))
  );
  return {
    iv: Buffer.from(iv).toString('base64'),
    ciphertext: Buffer.from(encrypted).toString('base64'),
  };
}

export async function decryptJsonPayload(aesKey, jobId, envelope) {
  const subtle = globalThis.crypto.subtle;
  const enc = new TextEncoder();
  const plain = await subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: Buffer.from(envelope.iv, 'base64'),
      additionalData: enc.encode(jobId),
      tagLength: 128,
    },
    aesKey,
    Buffer.from(envelope.ciphertext, 'base64')
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

function authHeaders(apiKey) {
  return apiKey && apiKey.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {};
}

export async function probeEngine(engineUrl, apiKey = '') {
  const cleanUrl = engineUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(`${cleanUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const json = await res.json();
      const models = Array.isArray(json?.models)
        ? json.models.map((m) => String(m?.name || '').trim()).filter(Boolean)
        : [];
      return { running: true, backend: 'ollama', models, engineUrl: cleanUrl };
    }
  } catch {
    // Try OpenAI-compatible vLLM / SGLang next
  }

  try {
    const res = await fetch(`${cleanUrl}/v1/models`, {
      headers: authHeaders(apiKey),
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const json = await res.json();
      const models = Array.isArray(json?.data)
        ? json.data.map((m) => String(m?.id || '').trim()).filter(Boolean)
        : [];
      const firstId = models.join(' ').toLowerCase();
      const backend = firstId.includes('sglang') ? 'sglang' : 'vllm';
      return { running: true, backend, models, engineUrl: cleanUrl };
    }
  } catch {
    // Offline
  }

  return { running: false, backend: 'ollama', models: [], engineUrl: cleanUrl };
}

export async function executeEngineInference({
  engineUrl,
  backend,
  model,
  prompt,
  systemOverride = '',
  temperature = 0.2,
  maxTokens = 2048,
  numCtx = 4096,
  apiKey = '',
  signal,
  onToken,
}) {
  const cleanUrl = engineUrl.replace(/\/+$/, '');
  const started = Date.now();
  const useOpenAi = backend === 'vllm' || backend === 'sglang' || backend === 'openai';
  const url = useOpenAi ? `${cleanUrl}/v1/chat/completions` : `${cleanUrl}/api/generate`;
  const systemText =
    systemOverride.trim() ||
    'You are Syndicate AI, an ultra-concise autonomous coding agent. Output complete, bug-free solutions cleanly.';

  const body = useOpenAi
    ? {
        model,
        messages: [
          { role: 'system', content: systemText },
          { role: 'user', content: prompt },
        ],
        temperature,
        max_tokens: maxTokens,
        stream: true,
      }
    : {
        model,
        prompt,
        system: systemText,
        stream: true,
        think: false,
        options: { temperature, num_predict: maxTokens, num_ctx: numCtx },
      };

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(apiKey) },
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok || !resp.body) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`Engine HTTP ${resp.status}: ${txt.slice(0, 300)}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let lineBuffer = '';
  let fullResponse = '';
  let tokenChunks = 0;

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) return;
    if (useOpenAi) {
      const payload = line.startsWith('data:') ? line.slice(5).trim() : line;
      if (payload === '[DONE]') return;
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }
      if (parsed?.error) {
        throw new Error(parsed.error.message || String(parsed.error));
      }
      const tok =
        parsed?.choices?.[0]?.delta?.content ??
        parsed?.choices?.[0]?.message?.content ??
        '';
      if (tok) {
        tokenChunks += 1;
        fullResponse += tok;
        onToken?.(tok);
      }
    } else {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        return;
      }
      if (parsed?.error) throw new Error(parsed.error);
      const tok = parsed?.response || '';
      if (tok) {
        tokenChunks += 1;
        fullResponse += tok;
        onToken?.(tok);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    lineBuffer += decoder.decode(value, { stream: true });
    let nlIdx;
    while ((nlIdx = lineBuffer.indexOf('\n')) !== -1) {
      const line = lineBuffer.slice(0, nlIdx);
      lineBuffer = lineBuffer.slice(nlIdx + 1);
      processLine(line);
    }
  }
  if (lineBuffer.trim()) {
    processLine(lineBuffer);
  }

  return {
    fullResponse,
    tokensGenerated: tokenChunks,
    durationMs: Date.now() - started,
  };
}

async function loadOrCreateWorkerIdentity(stateFile) {
  const subtle = globalThis.crypto.subtle;
  try {
    if (fs.existsSync(stateFile)) {
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (saved?.publicKeyB64 && saved?.privateKeyPkcs8B64) {
        const privateKey = await subtle.importKey(
          'pkcs8',
          Buffer.from(saved.privateKeyPkcs8B64, 'base64'),
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['sign']
        );
        return {
          nodeId: saved.nodeId || null,
          name: saved.name || null,
          authToken: saved.authToken || null,
          publicKeyB64: saved.publicKeyB64,
          privateKeyPkcs8B64: saved.privateKeyPkcs8B64,
          privateKey,
        };
      }
    }
  } catch {
    // Regenerate corrupt state cleanly
  }

  const kp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = await subtle.exportKey('spki', kp.publicKey);
  const pkcs8 = await subtle.exportKey('pkcs8', kp.privateKey);
  return {
    nodeId: null,
    name: null,
    authToken: null,
    publicKeyB64: Buffer.from(spki).toString('base64'),
    privateKeyPkcs8B64: Buffer.from(pkcs8).toString('base64'),
    privateKey: kp.privateKey,
  };
}

function saveWorkerState(stateFile, data) {
  const dir = path.dirname(stateFile);
  fs.mkdirSync(dir, { recursive: true });
  const serialized = JSON.stringify(
    {
      nodeId: data.nodeId,
      name: data.name,
      authToken: data.authToken,
      publicKeyB64: data.publicKeyB64,
      privateKeyPkcs8B64: data.privateKeyPkcs8B64,
    },
    null,
    2
  );
  fs.writeFileSync(stateFile, serialized, { mode: 0o600 });
  try {
    fs.chmodSync(stateFile, 0o600);
  } catch {
    // Best-effort on Windows
  }
}

async function signRegistration(identity) {
  const authTimestamp = Date.now();
  const target = identity.nodeId || 'new';
  const sig = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.privateKey,
    new TextEncoder().encode(`register:${target}:${authTimestamp}`)
  );
  return {
    publicKey: identity.publicKeyB64,
    authTimestamp,
    signature: Buffer.from(sig).toString('base64'),
  };
}

function parseCliArgs(argv) {
  const opts = {
    serverUrl: process.env.SYND_SERVER_URL || 'https://synd-ai-wm-01.fly.dev',
    engineUrl: process.env.SYND_ENGINE_URL || '',
    apiKey: process.env.SYND_ENGINE_API_KEY || '',
    name: process.env.SYND_NODE_NAME || '',
    stateFile:
      process.env.SYND_WORKER_STATE ||
      path.join(os.homedir(), '.syndai-headless-worker.json'),
    maxConcurrent: process.env.SYND_MAX_CONCURRENT
      ? Number(process.env.SYND_MAX_CONCURRENT)
      : undefined,
    enableTrainer: process.env.SYND_ENABLE_TRAINER === '1',
    dryRunTrainer: process.env.SYND_TRAINER_DRY_RUN === '1',
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--server' && argv[i + 1]) opts.serverUrl = argv[++i];
    else if (arg === '--engine-url' && argv[i + 1]) opts.engineUrl = argv[++i];
    else if (arg === '--api-key' && argv[i + 1]) opts.apiKey = argv[++i];
    else if (arg === '--name' && argv[i + 1]) opts.name = argv[++i];
    else if (arg === '--state-file' && argv[i + 1]) opts.stateFile = argv[++i];
    else if (arg === '--max-concurrent' && argv[i + 1]) opts.maxConcurrent = Number(argv[++i]);
    else if (arg === '--enable-trainer') opts.enableTrainer = true;
    else if (arg === '--dry-run-trainer') {
      opts.enableTrainer = true;
      opts.dryRunTrainer = true;
    }
  }
  opts.serverUrl = opts.serverUrl.replace(/\/+$/, '');
  return opts;
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`Syndicate AI Multi-GPU Headless Worker

Usage:
  node worker-headless.mjs [options]

Options:
  --server <url>           Coordinator URL (default: https://synd-ai-wm-01.fly.dev)
  --engine-url <url>       Local vLLM / SGLang / Ollama URL (default: auto-probe :8000 then :11434)
  --api-key <token>        Optional Bearer token for vLLM / OpenAI endpoints
  --name <alias>           Anonymous node alias
  --max-concurrent <n>     Max parallel jobs (1..16)
  --enable-trainer         Advertise LoRA/QLoRA training capability via train_lora.py
  --state-file <path>      Identity cache path (default: ~/.syndai-headless-worker.json)
`);
    return;
  }

  const hw = detectServerHardware();
  const trainerInfo = opts.enableTrainer
    ? probeCanonicalTrainer({ dryRunTrainer: opts.dryRunTrainer, hw })
    : { trainingCapable: false, trainingBackends: [], trainingVramGb: 0, pythonExec: 'python3', scriptPath: '' };
  if (opts.enableTrainer) {
    console.log(
      `[Worker Headless] Trainer probe: capable=${trainerInfo.trainingCapable} backends=[${trainerInfo.trainingBackends.join(', ')}] dryRun=${opts.dryRunTrainer}`
    );
  }
  const candidates = opts.engineUrl
    ? [opts.engineUrl]
    : ['http://127.0.0.1:8000', 'http://127.0.0.1:11434'];

  let engineState = { running: false, backend: 'ollama', models: [], engineUrl: candidates[0] };
  for (const url of candidates) {
    const probed = await probeEngine(url, opts.apiKey);
    if (probed.running) {
      engineState = probed;
      break;
    }
  }

  const identity = await loadOrCreateWorkerIdentity(opts.stateFile);
  const e2eKeyPair = await generateE2eKeyPair();
  const signedAuth = await signRegistration(identity);

  const regResp = await fetch(`${opts.serverUrl}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nodeId: identity.nodeId,
      name: opts.name || identity.name || undefined,
      cpuModel: hw.cpuModel,
      cpuCores: hw.cpuCores,
      ramGb: hw.ramGb,
      gpuName: hw.gpuName,
      gpuVramGb: hw.gpuVramGb,
      gpuCount: hw.gpuCount,
      workerBackend: engineState.backend,
      ...signedAuth,
    }),
  });
  if (!regResp.ok) {
    throw new Error(`Registration failed (HTTP ${regResp.status}): ${await regResp.text()}`);
  }
  const reg = await regResp.json();
  identity.nodeId = reg.nodeId;
  identity.name = reg.name;
  if (reg.authToken) identity.authToken = reg.authToken;
  saveWorkerState(opts.stateFile, identity);

  console.log(
    `[Worker Headless] Registered ${identity.name} (${identity.nodeId}) | Tier ${reg.tier} | GPU: ${hw.gpuName || 'CPU'} (${hw.gpuVramGb}GB x${hw.gpuCount}) | Backend: ${engineState.backend} (${engineState.models.length} models)`
  );

  const sendHeartbeat = async () => {
    try {
      await fetch(`${opts.serverUrl}/heartbeat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(identity.authToken ? { 'x-synd-token': identity.authToken } : {}),
        },
        body: JSON.stringify({ nodeId: identity.nodeId, sharing: true, authToken: identity.authToken }),
      });
    } catch {
      // Retry next tick
    }
  };
  await sendHeartbeat();
  setInterval(sendHeartbeat, 5000);

  let ws = null;
  const activeAborts = new Map();
  const pendingTrainingAssignments = new Map();
  const activeTrainingAborts = new Map();
  const processedJobIds = new Map();

  const claimHeadlessJobId = (jobId) => {
    const nowMono = performance.now();
    const seenAt = processedJobIds.get(jobId);
    if (typeof seenAt === 'number' && nowMono - seenAt < 15 * 60_000) {
      return false;
    }
    processedJobIds.set(jobId, nowMono);
    if (processedJobIds.size > 500) {
      const oldest = processedJobIds.keys().next().value;
      if (oldest) processedJobIds.delete(oldest);
    }
    return true;
  };

  const sendHello = () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'worker-hello',
        nodeId: identity.nodeId,
        authToken: identity.authToken,
        isSharing: true,
        ollamaRunning: engineState.running && engineState.models.length > 0,
        models: engineState.models,
        workerBackend: engineState.backend,
        gpuCount: hw.gpuCount,
        maxConcurrentJobs: opts.maxConcurrent,
        trainingCapable: trainerInfo.trainingCapable,
        trainingBackends: trainerInfo.trainingBackends,
        trainingVramGb: trainerInfo.trainingVramGb,
        e2ePublicKey: e2eKeyPair.publicKeyB64,
      })
    );
  };

  const connectSocket = () => {
    const wsUrl = `${opts.serverUrl.replace(/^http/i, 'ws')}/ws`;
    ws = new WebSocket(wsUrl);
    ws.on('open', sendHello);
    ws.on('close', () => setTimeout(connectSocket, 4000));
    ws.on('error', () => {});
    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type === 'worker-task-cancel' && msg.jobId) {
        activeAborts.get(msg.jobId)?.abort();
        activeAborts.delete(msg.jobId);
        return;
      }
      if (msg.type === 'worker-training-cancel' && msg.jobId) {
        const jid = String(msg.jobId);
        pendingTrainingAssignments.delete(jid);
        activeTrainingAborts.get(jid)?.abort();
        activeTrainingAborts.delete(jid);
        return;
      }
      if (msg.type === 'worker-training-assign' && msg.jobId) {
        const jobId = String(msg.jobId);
        if (!claimHeadlessJobId(jobId)) {
          ws?.send(
            JSON.stringify({
              type: 'worker-training-error',
              jobId,
              error: 'Replay bloccato: training jobId già processato da questo worker.',
            })
          );
          return;
        }
        if (activeAborts.size > 0 || activeTrainingAborts.size > 0 || pendingTrainingAssignments.size > 0) {
          ws?.send(
            JSON.stringify({
              type: 'worker-training-error',
              jobId,
              error: 'GPU worker occupato da un altro job attivo.',
            })
          );
          return;
        }
        if (!trainerInfo.trainingCapable || !msg.requesterE2ePublicKey) {
          ws?.send(
            JSON.stringify({
              type: 'worker-training-error',
              jobId,
              error: 'Worker headless non abilitato al training E2E.',
            })
          );
          return;
        }
        try {
          const aesKey = await deriveJobAesKey(
            e2eKeyPair.privateKey,
            String(msg.requesterE2ePublicKey),
            jobId
          );
          pendingTrainingAssignments.set(jobId, { aesKey, baseModelHf: String(msg.baseModelHf || '') });
        } catch (err) {
          ws?.send(
            JSON.stringify({
              type: 'worker-training-error',
              jobId,
              error: err instanceof Error ? err.message : 'Errore E2E training assign.',
            })
          );
        }
        return;
      }
      if (msg.type === 'worker-training-payload' && msg.jobId) {
        const jobId = String(msg.jobId);
        const assignment = pendingTrainingAssignments.get(jobId);
        pendingTrainingAssignments.delete(jobId);
        if (!assignment || !msg.encryptedPayload) return;
        if (activeAborts.size > 0 || activeTrainingAborts.size > 0) {
          ws?.send(
            JSON.stringify({
              type: 'worker-training-error',
              jobId,
              error: 'GPU worker occupato da un altro job attivo.',
            })
          );
          return;
        }

        const ac = new AbortController();
        activeTrainingAborts.set(jobId, ac);
        let progressChain = Promise.resolve();
        try {
          const payload = await decryptJsonPayload(assignment.aesKey, jobId, msg.encryptedPayload);
          if (!isAllowedRemoteTrainingModel(payload.baseModelHf)) {
            throw new Error(`Modello '${payload.baseModelHf}' non autorizzato sul worker training.`);
          }
          const res = await runHeadlessTrainingSubprocess({
            pythonExec: trainerInfo.pythonExec,
            scriptPath: trainerInfo.scriptPath,
            jobId,
            payload,
            dryRun: opts.dryRunTrainer,
            signal: ac.signal,
            onProgress: (ev) => {
              if (ws?.readyState !== WebSocket.OPEN) return;
              progressChain = progressChain
                .then(async () => {
                  const enc = await encryptJsonPayload(assignment.aesKey, jobId, ev);
                  if (ws?.readyState === WebSocket.OPEN) {
                    ws.send(
                      JSON.stringify({
                        type: 'worker-training-progress',
                        jobId,
                        phase: ev.phase,
                        epoch: ev.epoch,
                        totalEpochs: ev.totalEpochs,
                        step: ev.step,
                        totalSteps: ev.totalSteps,
                        loss: ev.loss,
                        encryptedProgress: enc,
                      })
                    );
                  }
                })
                .catch(() => {});
            },
          });
          await progressChain;

          for (let idx = 0; idx < res.chunks.length; idx += 1) {
            if (ac.signal.aborted || ws?.readyState !== WebSocket.OPEN) break;
            const encChunk = await encryptJsonPayload(assignment.aesKey, jobId, {
              index: idx,
              total: res.chunks.length,
              dataB64: res.chunks[idx],
            });
            ws.send(
              JSON.stringify({
                type: 'worker-training-artifact-chunk',
                jobId,
                encryptedChunk: encChunk,
              })
            );
          }

          if (!ac.signal.aborted && ws?.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'worker-training-complete',
                jobId,
                archiveBytes: res.archiveBytes,
                samplesCount: res.samplesCount,
                finalLoss: res.finalLoss,
              })
            );
          }
        } catch (err) {
          if (!ac.signal.aborted && ws?.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'worker-training-error',
                jobId,
                error: err instanceof Error ? err.message : String(err),
              })
            );
          }
        } finally {
          activeTrainingAborts.delete(jobId);
        }
        return;
      }
      if (msg.type !== 'worker-task-assign' || !msg.jobId) return;

      const jobId = String(msg.jobId);
      if (!claimHeadlessJobId(jobId)) {
        ws?.send(
          JSON.stringify({
            type: 'worker-task-error',
            jobId,
            error: 'Replay bloccato: jobId già eseguito da questo worker.',
          })
        );
        return;
      }
      if (activeTrainingAborts.size > 0 || pendingTrainingAssignments.size > 0) {
        ws?.send(
          JSON.stringify({
            type: 'worker-task-error',
            jobId,
            error: 'GPU worker impegnata su un job di training attivo.',
          })
        );
        return;
      }
      const ac = new AbortController();
      activeAborts.set(jobId, ac);
      const hb = setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'worker-task-heartbeat', jobId }));
        }
      }, 20_000);

      try {
        let aesKey = null;
        let payload = {
          prompt: String(msg.prompt || ''),
          systemOverride: String(msg.systemOverride || ''),
          temperature: typeof msg.temperature === 'number' ? msg.temperature : 0.2,
          maxTokens: typeof msg.maxTokens === 'number' ? msg.maxTokens : 2048,
          numCtx: typeof msg.numCtx === 'number' ? msg.numCtx : 4096,
        };

        if (msg.e2e === true) {
          if (!msg.requesterE2ePublicKey || !msg.encryptedPayload) {
            if (ws?.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'worker-task-error',
                  jobId,
                  error: 'Chiave o payload E2E mancante sul worker headless.',
                })
              );
            }
            return;
          }
          aesKey = await deriveJobAesKey(e2eKeyPair.privateKey, String(msg.requesterE2ePublicKey), jobId);
          payload = await decryptJsonPayload(aesKey, jobId, msg.encryptedPayload);
        }

        let chunkSendQueue = Promise.resolve();
        const result = await executeEngineInference({
          engineUrl: engineState.engineUrl,
          backend: engineState.backend,
          model: String(msg.model),
          prompt: String(payload.prompt || ''),
          systemOverride: String(payload.systemOverride || ''),
          temperature: payload.temperature,
          maxTokens: payload.maxTokens,
          numCtx: payload.numCtx,
          apiKey: opts.apiKey,
          signal: ac.signal,
          onToken: (tok) => {
            if (ws?.readyState !== WebSocket.OPEN) return;
            if (aesKey) {
              chunkSendQueue = chunkSendQueue
                .then(async () => {
                  const enc = await encryptJsonPayload(aesKey, jobId, { token: tok });
                  if (ws?.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'worker-task-chunk', jobId, encryptedChunk: enc, done: false }));
                  }
                })
                .catch(() => {});
            } else {
              ws.send(JSON.stringify({ type: 'worker-task-chunk', jobId, token: tok, done: false }));
            }
          },
        });
        await chunkSendQueue;

        if (ws?.readyState === WebSocket.OPEN) {
          if (aesKey) {
            const encryptedResponse = await encryptJsonPayload(aesKey, jobId, {
              fullResponse: result.fullResponse,
            });
            ws.send(
              JSON.stringify({
                type: 'worker-task-complete',
                jobId,
                e2e: true,
                encryptedResponse,
                tokensGenerated: result.tokensGenerated,
                durationMs: result.durationMs,
                model: String(msg.model),
              })
            );
          } else {
            ws.send(
              JSON.stringify({
                type: 'worker-task-complete',
                jobId,
                fullResponse: result.fullResponse,
                tokensGenerated: result.tokensGenerated,
                durationMs: result.durationMs,
                model: String(msg.model),
              })
            );
          }
        }
      } catch (err) {
        if (!ac.signal.aborted && ws?.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'worker-task-error',
              jobId,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        }
      } finally {
        clearInterval(hb);
        activeAborts.delete(jobId);
      }
    });
  };

  connectSocket();
  setInterval(async () => {
    const probeUrls = engineState.running ? [engineState.engineUrl] : candidates;
    let refreshed = { running: false, backend: 'ollama', models: [], engineUrl: candidates[0] };
    for (const url of probeUrls) {
      const res = await probeEngine(url, opts.apiKey);
      if (res.running) {
        refreshed = res;
        break;
      }
    }
    engineState = refreshed;
    sendHello();
  }, 25_000);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error('[Worker Headless] Fatal:', err);
    process.exit(1);
  });
}

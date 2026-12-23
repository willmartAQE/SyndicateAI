import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..', '..');

function loadTsModule(relPathFromSrc) {
  const absPath = path.join(SRC_ROOT, relPathFromSrc);
  const source = fs.readFileSync(absPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: absPath,
  });

  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (specifier === '../types' || specifier === '../services/tauriBridge') {
      return {};
    }
    if (specifier.startsWith('.')) {
      const resolvedBase = path.resolve(path.dirname(absPath), specifier);
      const candidateTs = resolvedBase.endsWith('.ts')
        ? resolvedBase
        : `${resolvedBase}.ts`;
      if (fs.existsSync(candidateTs)) {
        return loadTsModule(path.relative(SRC_ROOT, candidateTs));
      }
    }
    return require(specifier);
  };

  const fn = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`,
    { filename: absPath }
  );
  fn(mod.exports, localRequire, mod, absPath, path.dirname(absPath));
  return mod.exports;
}

const {
  MIN_AGENTIC_OFFLOAD_TOK_PER_SEC,
  buildCapabilityEnvelope,
  estimateOffloadSpeedFactor,
  estimateSpilledLayerFraction,
  extractModelParamBillions,
  getEffectiveWorkerSpeed,
  isCompactVramModel,
  maxSafeParamsFast,
  maxSafeParamsUsable,
} = loadTsModule('utils/nodeCapability.ts');

test('maxSafeParamsFast segue le soglie VRAM storiche', () => {
  assert.equal(maxSafeParamsFast(0, 0), 4.2);
  assert.equal(maxSafeParamsFast(4, 0), 4.5);
  assert.equal(maxSafeParamsFast(8, 0), 8.5);
  assert.equal(maxSafeParamsFast(16, 0), 16);
  assert.equal(maxSafeParamsFast(24, 0), 34);
  assert.equal(maxSafeParamsFast(48, 0), 36);
  assert.equal(maxSafeParamsFast(80, 0), 74);
});

test('maxSafeParamsFast applica i bonus RAM solo con VRAM assente o sufficiente', () => {
  assert.equal(maxSafeParamsFast(0, 32), 16);
  assert.equal(maxSafeParamsFast(0, 16), 8.5);
  assert.equal(maxSafeParamsFast(8, 32), 16);
  assert.equal(maxSafeParamsFast(4, 16), 8.5);
  // RAM abbondante ma VRAM sotto la soglia non alza il tetto veloce
  assert.equal(maxSafeParamsFast(3, 64), 4.2);
});

test('maxSafeParamsUsable (Pillar B) sblocca offload VRAM+RAM senza superare il cap di spill', () => {
  // Senza RAM oltre la riserva OS resta uguale a fast
  assert.equal(maxSafeParamsUsable(0, 0), maxSafeParamsFast(0, 0));
  assert.equal(maxSafeParamsUsable(0, 6), maxSafeParamsFast(0, 6));

  // Target spec §3.2: Tier B con 6GB VRAM + 16GB RAM -> fast 8.5B, usable >= 14B (16B) per eseguire un 14B Q4
  assert.equal(maxSafeParamsFast(6, 16), 8.5);
  assert.equal(maxSafeParamsUsable(6, 16), 16);

  // Tier C con 4GB VRAM + 8GB RAM -> fast 4.5B, usable 7.5B (può reggere un 7B Q4 in agentic)
  assert.equal(maxSafeParamsFast(4, 8), 4.5);
  assert.equal(maxSafeParamsUsable(4, 8), 7.5);

  // Tier B+ con 8GB VRAM + 32GB RAM -> fast 16B, usable 34B (può reggere un 32B Q4 in agentic)
  assert.equal(maxSafeParamsFast(8, 32), 16);
  assert.equal(maxSafeParamsUsable(8, 32), 34);

  // Cap anti-spill patologico: GPU minuscola (3GB) con 64GB RAM non deve tentare un 34B (90% CPU)
  const capped = maxSafeParamsUsable(3, 64);
  assert.ok(capped >= maxSafeParamsFast(3, 64));
  assert.ok(capped <= 9.5, `Expected anti-spill cap <= 9.5B on 3GB VRAM, got ${capped}`);
});

test('estimateSpilledLayerFraction e estimateOffloadSpeedFactor degradano i tok/s con lo spill su RAM', () => {
  const tierB = buildCapabilityEnvelope({ gpuVramGb: 6, ramGb: 16 });
  assert.equal(tierB.maxParamsFast, 8.5);
  assert.equal(tierB.maxParamsUsable, 16);

  // Modello che entra interamente in VRAM: zero spill, velocità piena (1.0x)
  assert.equal(estimateSpilledLayerFraction(7, tierB), 0);
  assert.equal(estimateOffloadSpeedFactor(0), 1);

  // Modello 14B Q4 su Tier B (6GB VRAM + 16GB RAM): spill parziale (~39%), velocità ridotta ma usabile
  const spill14b = estimateSpilledLayerFraction(14, tierB);
  assert.ok(spill14b > 0.3 && spill14b < 0.5, `Unexpected spill fraction: ${spill14b}`);
  const factor14b = estimateOffloadSpeedFactor(spill14b);
  assert.ok(factor14b > 0.3 && factor14b < 0.55, `Unexpected speed factor: ${factor14b}`);
  assert.ok(
    estimateOffloadSpeedFactor(0.5) < factor14b,
    'Greater RAM spill must yield a stronger speed penalty'
  );
  assert.ok(MIN_AGENTIC_OFFLOAD_TOK_PER_SEC >= 2.0);
});

test('buildCapabilityEnvelope espone i due tier di memoria e i default', () => {
  const env = buildCapabilityEnvelope({ gpuVramGb: 8, ramGb: 32 });
  assert.equal(env.maxParamsFast, 16);
  assert.equal(env.maxParamsUsable, 34);
  assert.equal(env.measuredTokPerSec, 0);
  assert.equal(env.backend, 'ollama');

  const custom = buildCapabilityEnvelope({
    gpuVramGb: 24,
    ramGb: 64,
    backend: 'vllm',
    measuredTokPerSec: 42,
  });
  assert.equal(custom.backend, 'vllm');
  assert.equal(custom.measuredTokPerSec, 42);
});

test('isCompactVramModel riconosce i modelli a VRAM ridotta', () => {
  assert.equal(isCompactVramModel('qwen2.5-coder:3b'), true);
  assert.equal(isCompactVramModel('qwen2.5-coder:1.5b'), true);
  assert.equal(isCompactVramModel('llama3.1:8b-q3_K_M'), true);
  assert.equal(isCompactVramModel('qwen2.5-coder:7b'), false);
  assert.equal(isCompactVramModel(''), false);
});

test('extractModelParamBillions deduce i parametri con default 7', () => {
  assert.equal(extractModelParamBillions('qwen2.5-coder:32b'), 32);
  assert.equal(extractModelParamBillions('llama3.1:8b'), 8);
  assert.equal(extractModelParamBillions('codestral'), 22);
  assert.equal(extractModelParamBillions('smollm:135m'), 0.135);
  assert.equal(extractModelParamBillions('smollm:360m'), 0.36);
  assert.equal(extractModelParamBillions('phi3:mini'), 3.8);
  assert.equal(extractModelParamBillions('modello-di-ignoto'), 7);
  assert.equal(isCompactVramModel('smollm:360m'), true);
  assert.equal(isCompactVramModel('phi3:mini'), true);
});

test('getEffectiveWorkerSpeed usa i tok/s misurati, altrimenti stima dai TFLOPS', () => {
  assert.equal(getEffectiveWorkerSpeed({ measuredTokPerSec: 12, estimatedTflops: 5 }), 12);
  assert.equal(getEffectiveWorkerSpeed({ estimatedTflops: 5 }), 30);
  assert.equal(getEffectiveWorkerSpeed({ estimatedTflops: 0 }), 0.5);
});

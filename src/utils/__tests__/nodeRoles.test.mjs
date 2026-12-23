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

const { buildCapabilityEnvelope } = loadTsModule('utils/nodeCapability.ts');
const {
  ROLE_PRIORITY,
  ROLE_TASK_CATEGORY,
  ULTRA_LIGHT_MODELS_BY_ROLE,
  recommendRolesForNode,
  defaultModelsForRole,
  taskCategoryToNodeRole,
  workerSupportsTaskCategory,
} = loadTsModule('utils/nodeRoles.ts');
const { scoreModelForTask, resolveBestFitModelForHardware } = loadTsModule(
  'utils/modelAvailability.ts'
);

test('Tier C occupations: no heavy coding, but test-gen/lint/embedding/metadata', () => {
  const envelope = buildCapabilityEnvelope({ gpuVramGb: 4, ramGb: 8 });
  assert.equal(envelope.maxParamsFast, 4.5);
  const roles = recommendRolesForNode('C', envelope);
  assert.deepEqual(roles, ['test_gen', 'lint', 'embedding', 'metadata']);
  assert.ok(!roles.includes('coding'));
});

test('Tier B master node can also take coding', () => {
  const envelope = buildCapabilityEnvelope({ gpuVramGb: 8, ramGb: 16 });
  assert.equal(envelope.maxParamsFast, 8.5);
  const roles = recommendRolesForNode('B', envelope);
  assert.deepEqual(roles, ['coding', 'test_gen', 'lint', 'embedding', 'metadata']);
});

test('Tier A / S nodes take every role', () => {
  const tierA = recommendRolesForNode('A', buildCapabilityEnvelope({ gpuVramGb: 12, ramGb: 32 }));
  const tierS = recommendRolesForNode('S', buildCapabilityEnvelope({ gpuVramGb: 64, ramGb: 128 }));
  assert.deepEqual(tierA, ROLE_PRIORITY);
  assert.deepEqual(tierS, ROLE_PRIORITY);
});

test('a pure-CPU node with low RAM stays useful for the light roles only', () => {
  const envelope = buildCapabilityEnvelope({ gpuVramGb: 0, ramGb: 8 });
  const roles = recommendRolesForNode(undefined, envelope);
  assert.ok(roles.includes('lint'));
  assert.ok(roles.includes('embedding'));
  assert.ok(roles.includes('metadata'));
  assert.ok(!roles.includes('coding'));
});

test('every role maps to a task category and has ultra-light defaults', () => {
  for (const role of ROLE_PRIORITY) {
    assert.equal(typeof ROLE_TASK_CATEGORY[role], 'string');
    assert.ok(ULTRA_LIGHT_MODELS_BY_ROLE[role].length > 0);
    assert.ok(defaultModelsForRole(role).length > 0);
  }
  assert.equal(ROLE_TASK_CATEGORY.metadata, 'analysis');
  assert.equal(ROLE_TASK_CATEGORY.test_gen, 'test_gen');
});

test('role scoring prefers ultra-light models for low-VRAM roles', () => {
  assert.ok(
    scoreModelForTask('qwen2.5-coder:3b', 'test_gen') >
      scoreModelForTask('qwen2.5-coder:32b', 'test_gen')
  );
  assert.ok(
    scoreModelForTask('qwen2.5:1.5b', 'lint') >
      scoreModelForTask('qwen2.5-coder:14b', 'lint')
  );
});

test('best-fit picks a tiny model for a low-VRAM role on a weak node', () => {
  const lintModel = resolveBestFitModelForHardware({
    installedModels: ['qwen2.5:1.5b', 'phi3:mini', 'qwen2.5-coder:14b'],
    gpuVramGb: 4,
    ramGb: 8,
    taskCategory: 'lint',
  });
  assert.equal(lintModel, 'qwen2.5:1.5b');

  const testGenModel = resolveBestFitModelForHardware({
    installedModels: ['qwen2.5-coder:3b', 'qwen2.5-coder:7b'],
    gpuVramGb: 8,
    ramGb: 16,
    taskCategory: 'test_gen',
  });
  assert.equal(testGenModel, 'qwen2.5-coder:3b');
});

test('best-fit overrides a heavy 7B preferredModel with an installed ultra-light model on low-VRAM roles', () => {
  // In produzione resolveLocalBestFitModel passa sempre preferredModel (= selectedModel utente).
  // Per un ruolo leggero (lint/test_gen/embedding) non deve restare incollato a qwen2.5:7b se c'è 1.5b.
  const lintWithHeavyPreferred = resolveBestFitModelForHardware({
    installedModels: ['qwen2.5:1.5b', 'qwen2.5:7b'],
    gpuVramGb: 8,
    ramGb: 16,
    preferredModel: 'qwen2.5:7b',
    taskCategory: 'lint',
  });
  assert.equal(lintWithHeavyPreferred, 'qwen2.5:1.5b');

  // Per il coding normale, invece, preferredModel 7B che entra in VRAM viene rispettato.
  const codingWithPreferred = resolveBestFitModelForHardware({
    installedModels: ['qwen2.5:1.5b', 'qwen2.5:7b'],
    gpuVramGb: 8,
    ramGb: 16,
    preferredModel: 'qwen2.5:7b',
    taskCategory: 'coding',
  });
  assert.equal(codingWithPreferred, 'qwen2.5:7b');

  // Se sul nodo non esiste alcun modello ultra-leggero, fa fallback sul 7B disponibile.
  const lintFallbackOnlyHeavy = resolveBestFitModelForHardware({
    installedModels: ['qwen2.5:7b'],
    gpuVramGb: 8,
    ramGb: 16,
    preferredModel: 'qwen2.5:7b',
    taskCategory: 'lint',
  });
  assert.equal(lintFallbackOnlyHeavy, 'qwen2.5:7b');

  // Tra modelli piccoli premia i default ultra-leggeri dichiarati in ULTRA_LIGHT_MODELS_BY_ROLE.
  const embeddingDefault = resolveBestFitModelForHardware({
    installedModels: ['llama3.2:3b', 'smollm:360m'],
    gpuVramGb: 4,
    ramGb: 8,
    preferredModel: 'qwen2.5:7b',
    taskCategory: 'embedding',
  });
  assert.equal(embeddingDefault, 'smollm:360m');
});

test('taskCategoryToNodeRole and workerSupportsTaskCategory gate heavy coding away from Tier C', () => {
  assert.equal(taskCategoryToNodeRole('coding'), 'coding');
  assert.equal(taskCategoryToNodeRole('test_gen'), 'test_gen');
  assert.equal(taskCategoryToNodeRole('lint'), 'lint');
  assert.equal(taskCategoryToNodeRole('embedding'), 'embedding');
  assert.equal(taskCategoryToNodeRole('analysis'), 'metadata');
  assert.equal(taskCategoryToNodeRole('conversation'), null);

  const tierCWorker = { tier: 'C', gpuVramGb: 4, ramGb: 8 };
  assert.equal(workerSupportsTaskCategory(tierCWorker, 'coding'), false);
  assert.equal(workerSupportsTaskCategory(tierCWorker, 'test_gen'), true);
  assert.equal(workerSupportsTaskCategory(tierCWorker, 'lint'), true);
  assert.equal(workerSupportsTaskCategory(tierCWorker, 'embedding'), true);
});

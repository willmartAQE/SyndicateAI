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

const { evaluatePromptRoute, isReadOnlyAgentPlan } = loadTsModule('utils/preRouter.ts');
const { recommendBestAvailableModelForTask, resolveBestFitModelForHardware } =
  loadTsModule('utils/modelAvailability.ts');

test('selects creative anti-repetition sampling profile for book/document tasks', () => {
  const route = evaluatePromptRoute({
    prompt: 'Scrivi il capitolo 1 del libro in italiano in chapters/01_intro.md',
    mode: 'agent',
  });
  assert.equal(route.taskCategory, 'book_document');
  assert.equal(route.samplingProfile.temperature, 0.62);
  assert.equal(route.samplingProfile.repeatPenalty, 1.16);
  assert.equal(route.samplingProfile.repeatLastN, 256);
});

test('selects deterministic low-temperature profile for coding and pdf assembly scripts', () => {
  const codeRoute = evaluatePromptRoute({
    prompt: 'Create src/utils/parser.ts with a JSON parser function',
    mode: 'agent',
  });
  assert.equal(codeRoute.taskCategory, 'coding');
  assert.equal(codeRoute.samplingProfile.temperature, 0.12);
  assert.equal(codeRoute.samplingProfile.repeatPenalty, 1.07);
  assert.equal(codeRoute.samplingProfile.repeatLastN, 128);

  const pdfRoute = evaluatePromptRoute({
    prompt: 'Crea build_pdf.py per unire tutti i capitoli del libro in un unico PDF',
    mode: 'agent',
  });
  assert.equal(pdfRoute.taskCategory, 'coding');
  assert.equal(pdfRoute.samplingProfile.temperature, 0.1);
});

test('selects balanced reasoning sampling profile for read-only analysis tasks', () => {
  const analysisRoute = evaluatePromptRoute({
    prompt: 'Spiegami come funziona preRouter.ts e valuta i colli di bottiglia?',
    mode: 'agent',
  });
  assert.equal(analysisRoute.taskCategory, 'analysis');
  assert.equal(analysisRoute.samplingProfile.temperature, 0.28);
  assert.equal(analysisRoute.samplingProfile.repeatPenalty, 1.1);
  assert.equal(analysisRoute.samplingProfile.repeatLastN, 192);
});

test('classifies specialized low-VRAM roles (lint, test_gen, embedding) without misclassifying bug fixes or HTML media', () => {
  const lintRoute = evaluatePromptRoute({
    prompt: 'Esegui npm run lint su src/utils/parser.ts e riporta eventuali errori o warning',
    mode: 'agent',
  });
  assert.equal(lintRoute.taskCategory, 'lint');
  assert.equal(lintRoute.samplingProfile.temperature, 0.05);
  assert.equal(lintRoute.preferredModelTier, 'fast_local');

  const testGenRoute = evaluatePromptRoute({
    prompt: 'Scrivi 3 test unitari per la funzione parseCsv in src/parser.ts',
    mode: 'agent',
  });
  assert.equal(testGenRoute.taskCategory, 'test_gen');
  assert.equal(testGenRoute.samplingProfile.temperature, 0.15);
  assert.equal(testGenRoute.preferredModelTier, 'fast_local');

  const embeddingRoute = evaluatePromptRoute({
    prompt: 'Dividi il codice in chunk e calcola gli embedding locali per il RAG',
    mode: 'agent',
  });
  assert.equal(embeddingRoute.taskCategory, 'embedding');
  assert.equal(embeddingRoute.samplingProfile.temperature, 0.1);
  assert.equal(embeddingRoute.preferredModelTier, 'fast_local');

  // Guardie anti-falso-positivo: un bug-fix che cita i test o una pagina HTML con video restano 'coding'
  const bugFixRoute = evaluatePromptRoute({
    prompt: 'Correggi la build rossa in src/format.ts e fai passare i test',
    mode: 'agent',
  });
  assert.equal(bugFixRoute.taskCategory, 'coding');

  const htmlVideoRoute = evaluatePromptRoute({
    prompt: 'Create an index.html page to embed a YouTube video player with CSS',
    mode: 'agent',
  });
  assert.equal(htmlVideoRoute.taskCategory, 'coding');
});

test('recommends a stronger available model per task category when gain is significant', () => {
  const bookAdvice = recommendBestAvailableModelForTask({
    taskCategory: 'book_document',
    installedModels: ['yi:6b-200k', 'qwen2.5:7b', 'qwen2.5-coder:7b'],
    selectedModel: 'yi:6b-200k',
    gpuVramGb: 8,
    ramGb: 16,
  });
  assert.equal(bookAdvice.recommendedModel, 'qwen2.5:7b');
  assert.equal(bookAdvice.source, 'local');

  const codingAdvice = recommendBestAvailableModelForTask({
    taskCategory: 'coding',
    installedModels: ['yi:6b-200k', 'qwen2.5-coder:7b'],
    selectedModel: 'yi:6b-200k',
    gpuVramGb: 8,
    ramGb: 16,
  });
  assert.equal(codingAdvice.recommendedModel, 'qwen2.5-coder:7b');

  const alreadyOptimal = recommendBestAvailableModelForTask({
    taskCategory: 'coding',
    installedModels: ['yi:6b-200k', 'qwen2.5-coder:7b'],
    selectedModel: 'qwen2.5-coder:7b',
    gpuVramGb: 8,
    ramGb: 16,
  });
  assert.equal(alreadyOptimal.recommendedModel, null);

  const autoBookFit = resolveBestFitModelForHardware({
    installedModels: ['yi:6b-200k', 'mistral-nemo:latest', 'qwen2.5-coder:7b'],
    gpuVramGb: 12,
    ramGb: 32,
    taskCategory: 'book_document',
  });
  assert.equal(autoBookFit, 'mistral-nemo:latest');
});

test('treats a plan with zero declared files as read-only (no-write contract)', () => {
  // Un piano che non elenca alcun file è, per contratto, un piano di sola lettura: la guardia
  // blocca qualunque scrittura anche quando la route non è esplicitamente read_only_inquiry.
  assert.equal(
    isReadOnlyAgentPlan({ routeChoice: 'project_modification', files: [] }),
    true
  );
  assert.equal(isReadOnlyAgentPlan({ routeChoice: undefined, files: [] }), true);
});

test('treats a read_only_inquiry route as read-only regardless of declared files', () => {
  assert.equal(
    isReadOnlyAgentPlan({
      routeChoice: 'read_only_inquiry',
      files: [{ action: 'modify' }],
    }),
    true
  );
});

test('allows writes when the plan declares at least one write target', () => {
  assert.equal(
    isReadOnlyAgentPlan({
      routeChoice: 'project_modification',
      files: [{ action: 'modify' }],
    }),
    false
  );
  assert.equal(
    isReadOnlyAgentPlan({
      routeChoice: 'code_generation',
      files: [{ action: 'create' }, { action: 'modify' }],
    }),
    false
  );
});


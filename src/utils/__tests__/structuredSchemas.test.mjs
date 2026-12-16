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

const moduleCache = new Map();

function loadTsModule(relPathFromSrc) {
  if (moduleCache.has(relPathFromSrc)) {
    return moduleCache.get(relPathFromSrc);
  }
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
  const dir = path.dirname(relPathFromSrc);
  const localRequire = (specifier) => {
    if (specifier === '../types' || specifier === '../services/tauriBridge') {
      return {};
    }
    if (specifier.startsWith('.')) {
      const normalized = path.posix
        .normalize(path.posix.join(dir.replace(/\\/g, '/'), `${specifier}.ts`))
        .replace(/\.ts\.ts$/, '.ts');
      return loadTsModule(normalized);
    }
    return require(specifier);
  };

  vm.runInNewContext(transpiled.outputText, {
    module: mod,
    exports: mod.exports,
    require: localRequire,
    process,
    console,
  });
  moduleCache.set(relPathFromSrc, mod.exports);
  return mod.exports;
}

const {
  AGENT_PLAN_JSON_SCHEMA,
  FOREMAN_BLUEPRINT_JSON_SCHEMA,
  normalizeCoordinatorUrls,
  getPrimaryCoordinatorUrl,
  normalizePullModelUri,
} = loadTsModule('utils/structuredSchemas.ts');
const { buildAgentExecutionPrompt } = loadTsModule('utils/agentPrompt.ts');

test('structured schemas enforce required keys and enums for Plan and Foreman', () => {
  assert.equal(AGENT_PLAN_JSON_SCHEMA.type, 'object');
  assert.deepEqual(
    Array.from(AGENT_PLAN_JSON_SCHEMA.required),
    ['explanation', 'files', 'commands', 'commitMessage']
  );
  assert.deepEqual(
    Array.from(FOREMAN_BLUEPRINT_JSON_SCHEMA.required),
    ['summary', 'sharedContract', 'microtasks']
  );
});

test('normalizeCoordinatorUrls parses comma-separated backup endpoints cleanly', () => {
  const list = normalizeCoordinatorUrls(
    'https://synd-ai-wm-01.fly.dev/, http://192.168.1.50:3001 , https://synd-ai-wm-01.fly.dev'
  );
  assert.deepEqual(
    Array.from(list),
    ['https://synd-ai-wm-01.fly.dev', 'http://192.168.1.50:3001']
  );
  assert.equal(
    getPrimaryCoordinatorUrl('http://localhost:3001, https://synd-ai-wm-01.fly.dev'),
    'http://localhost:3001'
  );
  assert.deepEqual(
    Array.from(normalizeCoordinatorUrls('')),
    ['https://synd-ai-wm-01.fly.dev']
  );
});

test('normalizePullModelUri converts Hugging Face URLs and preserves Ollama tags', () => {
  assert.equal(
    normalizePullModelUri('https://huggingface.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M/'),
    'hf.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M'
  );
  assert.equal(
    normalizePullModelUri(
      'https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/tree/main?show_file_info=Qwen3.8-27B-UD-IQ1_S.gguf'
    ),
    'hf.co/unsloth/Qwen3.8-27B-GGUF:UD-IQ1_S'
  );
  assert.equal(
    normalizePullModelUri('https://huggingface.co/unsloth/Qwen3-8B-GGUF/blob/main/Qwen3-8B-Q4_K_M.gguf'),
    'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M'
  );
  assert.equal(
    normalizePullModelUri('huggingface://TheBloke/phi-2-GGUF'),
    'hf.co/TheBloke/phi-2-GGUF'
  );
  assert.equal(normalizePullModelUri('qwen2.5-coder:7b'), 'qwen2.5-coder:7b');
});

test('buildAgentExecutionPrompt preserves invariant prefix across retries for KV-cache hits', () => {
  const context = {
    rootPath: '/tmp/repo',
    fileCount: 2,
    totalLines: 40,
    treeText: 'src/index.ts\npackage.json',
    mainFiles: [],
    recentCommits: [],
  };

  const baseParams = {
    userRequest: 'Fix auth helper',
    planSummary: 'Fix src/index.ts',
    targetFiles: [{ path: 'src/index.ts', action: 'modify', currentContent: 'export const a = 1;' }],
    context,
    language: 'en',
    projectMemory: '=== PROJECT MEMORY (PERSISTENT FACTS) ===\n- Stack (x1): TypeScript',
  };

  const attempt0 = buildAgentExecutionPrompt(baseParams);
  const attempt1 = buildAgentExecutionPrompt({
    ...baseParams,
    targetFiles: [{ path: 'src/index.ts', action: 'modify', currentContent: 'export const a = 2;' }],
    previousError: 'SyntaxError on line 1',
  });

  const marker = '=== TARGET FILES CURRENT CONTENT ===';
  const prefix0 = attempt0.slice(0, attempt0.indexOf(marker));
  const prefix1 = attempt1.slice(0, attempt1.indexOf(marker));
  assert.equal(prefix0, prefix1);
  assert.ok(prefix0.includes('=== PROJECT CONTEXT ==='));
  assert.ok(prefix0.includes('=== QUALITY & COMPLETENESS CONTRACT ==='));
  assert.ok(prefix0.includes('=== TOOL OUTPUT PROTOCOL ==='));
});

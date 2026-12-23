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
  classifyPlannedFileProfile,
  annotatePlanFilesWithProfiles,
  getFileTaskProfileMeta,
} = loadTsModule('utils/fileTaskProfile.ts');

test('classifyPlannedFileProfile maps source files to heavy_generation (coding + agentic)', () => {
  const spec = classifyPlannedFileProfile(
    { path: 'src/engine/router.ts', action: 'modify', summary: 'Refactor capability selection' },
    'Refactor router and add unit tests'
  );
  assert.equal(spec.kind, 'heavy_generation');
  assert.equal(spec.taskCategory, 'coding');
  assert.equal(spec.executionMode, 'agentic');
  assert.equal(spec.preferDeterministicCpuFirst, false);
});

test('classifyPlannedFileProfile maps test files to test_generation (test_gen + interactive Tier B/C)', () => {
  const specJs = classifyPlannedFileProfile(
    { path: 'src/utils/__tests__/router.test.mjs', action: 'create', summary: 'Add unit tests' },
    'Refactor router and add unit tests'
  );
  assert.equal(specJs.kind, 'test_generation');
  assert.equal(specJs.taskCategory, 'test_gen');
  assert.equal(specJs.executionMode, 'interactive');

  const specRust = classifyPlannedFileProfile(
    { path: 'tests/integration.rs', action: 'modify', summary: 'Update integration tests' },
    'Fix parser month filter'
  );
  assert.equal(specRust.kind, 'test_generation');
  assert.equal(specRust.taskCategory, 'test_gen');
});

test('classifyPlannedFileProfile maps lint/formatter steps to lint_check and only enables 0-token CPU skip on pure non-mutating checks', () => {
  // Editing .eslintrc.json rules IS a real file mutation -> routes to lint model (kind: lint_check), NOT skipped by CPU fast-path!
  const lintCfg = classifyPlannedFileProfile(
    { path: '.eslintrc.json', action: 'modify', summary: 'Adjust lint rules' },
    'Configure eslint'
  );
  assert.equal(lintCfg.kind, 'lint_check');
  assert.equal(lintCfg.taskCategory, 'lint');
  assert.equal(
    lintCfg.preferDeterministicCpuFirst,
    false,
    'Config edits must not be skipped by 0-token CPU check'
  );

  // Pure verification / check step without edit verbs -> 0-token CPU fast-path enabled!
  const lintStep = classifyPlannedFileProfile(
    { path: 'src/app.ts', action: 'modify', summary: 'Run lint and syntax format check only' },
    'Controlla lint e sintassi su src/app.ts'
  );
  assert.equal(lintStep.kind, 'lint_check');
  assert.equal(lintStep.preferDeterministicCpuFirst, true);

  // "Fix lint warning by updating code" contains edit verb -> must NOT skip LLM edit!
  const fixLintStep = classifyPlannedFileProfile(
    { path: 'src/app.ts', action: 'modify', summary: 'Fix lint warning on unused variable' },
    'Fix lint warning in src/app.ts'
  );
  assert.equal(fixLintStep.preferDeterministicCpuFirst, false);
});

test('classifyPlannedFileProfile maps docs/markdown to doc_metadata and annotatePlanFilesWithProfiles tags mixed plans', () => {
  const docSpec = classifyPlannedFileProfile(
    { path: 'README.md', action: 'create', summary: 'Document public API' },
    'Create README and tests'
  );
  assert.equal(docSpec.kind, 'doc_metadata');
  assert.equal(docSpec.taskCategory, 'analysis');
  assert.equal(docSpec.executionMode, 'interactive');

  const annotated = annotatePlanFilesWithProfiles(
    [
      { path: 'src/billing.ts', action: 'modify', summary: 'Implement billing' },
      { path: 'test/billing.test.ts', action: 'create', summary: 'Test billing edge cases' },
      { path: 'docs/API.md', action: 'create', summary: 'API docs' },
    ],
    'Implement billing module, tests, and API docs'
  );
  assert.deepEqual(
    annotated.map((f) => f.taskProfileKind),
    ['heavy_generation', 'test_generation', 'doc_metadata']
  );
  assert.ok(getFileTaskProfileMeta('test_generation').badgeIt.includes('Tier B/C'));
});

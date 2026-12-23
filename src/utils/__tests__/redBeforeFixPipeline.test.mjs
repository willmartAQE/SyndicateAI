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
  shouldActivateTwoStageTdd,
  deriveRegressionTestTargetPath,
  checkLockedTestWriteViolation,
  classifyStageOneTestRun,
  buildStageOneRedTestPrompt,
  buildTddMilestoneMessage,
} = loadTsModule('utils/redBeforeFixPipeline.ts');

test('shouldActivateTwoStageTdd activates only on bug-fix requests in repos with an executable test runner', () => {
  const validPkg = JSON.stringify({
    name: 'probe-fix-repo',
    scripts: { test: 'tsc && node --test dist/test/*.test.js' },
  });

  assert.equal(
    shouldActivateTwoStageTdd({
      userRequest:
        'La funzione splitEvenly sbaglia sui valori negativi: dividendo -100 tra 3 persone la somma non coincide. Correggi il bug.',
      planReadOnly: false,
      isPdfAssemblyTask: false,
      plannedFiles: [{ path: 'src/split.ts', action: 'modify' }],
      existingFilePaths: ['package.json', 'src/split.ts', 'test/split.test.ts'],
      packageJsonContent: validPkg,
    }),
    true
  );

  // Rust crate with Cargo.toml
  assert.equal(
    shouldActivateTwoStageTdd({
      userRequest: 'Fix filtro mese bug in src/parser.rs',
      planReadOnly: false,
      isPdfAssemblyTask: false,
      plannedFiles: [{ path: 'src/parser.rs', action: 'modify' }],
      existingFilePaths: ['Cargo.toml', 'src/parser.rs', 'tests/integration.rs'],
      packageJsonContent: null,
    }),
    true
  );

  // Feature request (not a bug fix) -> false
  assert.equal(
    shouldActivateTwoStageTdd({
      userRequest: 'Add dark mode toggle component to header',
      planReadOnly: false,
      isPdfAssemblyTask: false,
      plannedFiles: [{ path: 'src/Header.tsx', action: 'modify' }],
      existingFilePaths: ['package.json', 'src/Header.tsx', 'test/Header.test.tsx'],
      packageJsonContent: validPkg,
    }),
    false
  );

  // src-tauri/Cargo.toml ONLY (no root Cargo.toml and no valid root npm test) -> false (prevents cargo manifest error at root)
  assert.equal(
    shouldActivateTwoStageTdd({
      userRequest: 'Fix window title bug in src-tauri/src/main.rs',
      planReadOnly: false,
      isPdfAssemblyTask: false,
      plannedFiles: [{ path: 'src-tauri/src/main.rs', action: 'modify' }],
      existingFilePaths: ['src-tauri/Cargo.toml', 'src-tauri/src/main.rs'],
      packageJsonContent: null,
    }),
    false
  );
});

test('shouldActivateTwoStageTdd returns false when no executable test runner exists (static HTML/CSS or npm placeholder)', () => {
  const placeholderPkg = JSON.stringify({
    name: 'demo',
    scripts: { test: 'echo "Error: no test specified" && exit 1' },
  });

  assert.equal(
    shouldActivateTwoStageTdd({
      userRequest: 'Fix navbar alignment bug on mobile',
      planReadOnly: false,
      isPdfAssemblyTask: false,
      plannedFiles: [{ path: 'styles.css', action: 'modify' }],
      existingFilePaths: ['index.html', 'styles.css', 'app.js'],
      packageJsonContent: null,
    }),
    false
  );

  assert.equal(
    shouldActivateTwoStageTdd({
      userRequest: 'Fix total calculation bug in app.js',
      planReadOnly: false,
      isPdfAssemblyTask: false,
      plannedFiles: [{ path: 'app.js', action: 'modify' }],
      existingFilePaths: ['package.json', 'app.js'],
      packageJsonContent: placeholderPkg,
    }),
    false
  );
});

test('deriveRegressionTestTargetPath reuses planned or existing companion test matching project layout', () => {
  // 1) Planned test file already present -> reuse directly
  assert.equal(
    deriveRegressionTestTargetPath({
      plannedFiles: [
        { path: 'src/split.ts', action: 'modify' },
        { path: 'test/split.regression.test.ts', action: 'create' },
      ],
      existingFilePaths: ['package.json', 'src/split.ts', 'test/split.test.ts'],
    }),
    'test/split.regression.test.ts'
  );

  // 2) Only source file planned, existing companion test/split.test.ts exists -> reuse existing test file!
  assert.equal(
    deriveRegressionTestTargetPath({
      plannedFiles: [{ path: 'src/split.ts', action: 'modify' }],
      existingFilePaths: ['package.json', 'src/split.ts', 'test/split.test.ts'],
    }),
    'test/split.test.ts'
  );

  // 3) Only source file planned, existing test folder uses __tests__/*.test.mjs -> follow project convention
  assert.equal(
    deriveRegressionTestTargetPath({
      plannedFiles: [{ path: 'src/utils/router.ts', action: 'modify' }],
      existingFilePaths: ['package.json', 'src/utils/router.ts', 'src/utils/__tests__/other.test.mjs'],
    }),
    'src/utils/__tests__/router.test.mjs'
  );
});

test('checkLockedTestWriteViolation blocks writes/edits to locked regression test while allowing source edits', () => {
  const locked = new Set(['test/split.test.ts']);
  const blocked = checkLockedTestWriteViolation('./test\\split.test.ts', locked);
  assert.ok(blocked && blocked.includes('test/split.test.ts'));
  assert.equal(checkLockedTestWriteViolation('src/split.ts', locked), null);
});

test('classifyStageOneTestRun distinguishes clean RED test failure from syntax/compile error or false-GREEN', () => {
  // Test compiled cleanly and failed at assertion time (npm test / cargo test) -> 'red_confirmed'!
  assert.equal(
    classifyStageOneTestRun({
      success: false,
      issues: [{ file: 'package.json', tool: 'npm test', message: 'AssertionError: -99 !== -100' }],
    }),
    'red_confirmed'
  );

  // Test failed TypeScript compilation (TS2304 Cannot find name Cents) -> 'compile_or_syntax_error'!
  assert.equal(
    classifyStageOneTestRun({
      success: false,
      issues: [{ file: 'test/split.test.ts', tool: 'tsc', message: 'error TS2304: Cannot find name Cents' }],
    }),
    'compile_or_syntax_error'
  );

  // Runner/manifest/env/undeclared-test-global crashes must NOT be misclassified as 'red_confirmed'
  for (const badMsg of [
    'error: could not find `Cargo.toml` in `/tmp/app` or any parent directory',
    'error: failed to parse manifest at `/tmp/app/Cargo.toml`',
    'sh: vitest: command not found',
    'Command timed out after 120000ms',
    'ReferenceError: describe is not defined',
  ]) {
    assert.equal(
      classifyStageOneTestRun({
        success: false,
        issues: [{ file: 'package.json', tool: 'npm test', message: badMsg }],
      }),
      'compile_or_syntax_error',
      `Expected runner/env failure "${badMsg}" not to be treated as red_confirmed`
    );
  }

  // Suite passed GREEN even on untouched pre-fix code -> test didn't reproduce the bug! -> 'false_green'
  assert.equal(
    classifyStageOneTestRun({
      success: true,
      issues: [],
    }),
    'false_green'
  );

  const prompt = buildStageOneRedTestPrompt({
    userRequest: 'splitEvenly(-100, 3) sums to -99 instead of -100',
    testFilePath: 'test/split.test.ts',
    existingTestContent: 'import { test } from "node:test";\n',
    sourceFiles: [{ path: 'src/split.ts', currentContent: 'export function splitEvenly() {}' }],
    language: 'it',
  });
  assert.ok(prompt.includes('test/split.test.ts'));
  assert.ok(prompt.includes('NON modificare'));

  const milestoneMsg = buildTddMilestoneMessage({
    stage: 'red_confirmed',
    testFilePath: 'test/split.test.ts',
    language: 'it',
    now: 1700000005000,
  });
  assert.equal(milestoneMsg.tddMilestone.stage, 'red_confirmed');
  assert.deepEqual(JSON.parse(JSON.stringify(milestoneMsg)), milestoneMsg);
});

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

function loadTsModule(relPathFromSrc, extraMocks = {}) {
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
    if (Object.prototype.hasOwnProperty.call(extraMocks, specifier)) {
      return extraMocks[specifier];
    }
    if (specifier === '../types') return {};
    if (specifier.startsWith('.')) {
      const resolvedBase = path.resolve(path.dirname(absPath), specifier);
      const candidateTs = resolvedBase.endsWith('.ts')
        ? resolvedBase
        : `${resolvedBase}.ts`;
      if (fs.existsSync(candidateTs)) {
        return loadTsModule(path.relative(SRC_ROOT, candidateTs), extraMocks);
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

const { reviewStaticContent, applySurgicalEdits } = loadTsModule('utils/agentActions.ts');

test('detects real provider secrets as critical findings', () => {
  const openai = reviewStaticContent('export const key = "sk-AbCdEfGhIjKlMnOpQrSt1234";');
  assert.equal(openai.some((f) => f.severity === 'critical'), true);

  const github = reviewStaticContent(
    'const token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";'
  );
  assert.equal(github.some((f) => f.severity === 'critical'), true);

  const google = reviewStaticContent(
    'const gKey = "AIzaSyD-9xK3mP2vQ8wR1tL5zN7bC4fH6jK0mN1";'
  );
  assert.equal(google.some((f) => f.severity === 'critical'), true);

  const aws = reviewStaticContent('const awsId = "AKIAIOSFODNN7EXAMPLE";');
  assert.equal(aws.some((f) => f.severity === 'critical'), true);
});

test('detects generic hardcoded secret literals >= 16 chars', () => {
  const findings = reviewStaticContent(
    'const api_key = "prod_live_998877665544332211";'
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, 'critical');
});

test('excludes common placeholder secret values', () => {
  const placeholders = [
    'const api_key = "your-key-here-123456";',
    'const token = "xxxxxxxxxxxxxxxxxxxx";',
    'const secret = "placeholder-secret-value";',
    'const password = "changeme-local-dev-pass";',
    'const apiKey = "<insert-your-key-here>";',
  ];

  for (const snippet of placeholders) {
    const findings = reviewStaticContent(snippet);
    assert.deepEqual(findings, [], `Unexpected finding for placeholder: ${snippet}`);
  }
});

test('warns on async functions/callbacks without try/catch or .catch()', () => {
  const fnFindings = reviewStaticContent(
    'export async function fetchData() { return await fetch("/api"); }'
  );
  assert.equal(fnFindings.length, 1);
  assert.equal(fnFindings[0].severity, 'warning');

  const arrowFindings = reviewStaticContent(
    'const load = async () => { return await fetch("/api"); };'
  );
  assert.equal(arrowFindings.length, 1);
  assert.equal(arrowFindings[0].severity, 'warning');

  const handledTry = reviewStaticContent(
    'export async function safeFetch() { try { return await fetch("/api"); } catch (e) { return null; } }'
  );
  assert.deepEqual(handledTry, []);

  const handledCatch = reviewStaticContent(
    'export async function safePromise() { return fetch("/api").catch(() => null); }'
  );
  assert.deepEqual(handledCatch, []);
});

test('returns zero findings on safe synchronous code', () => {
  const findings = reviewStaticContent(
    'export function add(a: number, b: number): number { return a + b; }'
  );
  assert.deepEqual(findings, []);
});

test('edit_file surgical patch nextContent triggers static review before commit', () => {
  const baseFile = [
    'export const CONFIG = {',
    '  endpoint: "https://api.example.com",',
    '  api_key: "your-key-here-please",',
    '};',
  ].join('\n');

  const secretPatch = applySurgicalEdits(baseFile, [
    {
      search: '  api_key: "your-key-here-please",',
      replace: '  api_key: "real_production_secret_987654",',
    },
  ]);
  assert.equal(secretPatch.ok, true);
  const criticalFindings = reviewStaticContent(secretPatch.nextContent);
  assert.equal(criticalFindings.some((f) => f.severity === 'critical'), true);

  const asyncPatch = applySurgicalEdits('export function run() {\n  return 1;\n}\n', [
    {
      search: 'export function run() {\n  return 1;\n}',
      replace: 'export async function run() {\n  return await fetch("/status");\n}',
    },
  ]);
  assert.equal(asyncPatch.ok, true);
  const warnFindings = reviewStaticContent(asyncPatch.nextContent);
  assert.equal(warnFindings.some((f) => f.severity === 'warning'), true);
});

test('blocks degenerate prose repetition loops while allowing normal code', () => {
  const repeatedParagraph =
    'Il viaggiatore si propone di riflettere sul suo passato e sul futuro ogni giorno.';
  const loopingBook = [
    '# Introduzione',
    repeatedParagraph,
    repeatedParagraph,
    repeatedParagraph,
    repeatedParagraph,
  ].join('\n\n');
  const findings = reviewStaticContent(loopingBook);
  assert.equal(findings.some((f) => f.severity === 'critical'), true);

  const normalCode = [
    'import { a } from "./a";',
    'import { b } from "./b";',
    'const x = "some long non-secret description string value";',
    'const y = "some long non-secret description string value";',
  ].join('\n');
  assert.deepEqual(reviewStaticContent(normalCode), []);
});

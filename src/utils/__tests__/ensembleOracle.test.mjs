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
  buildEnsembleProposerSchedule,
  evaluateEnsembleCandidates,
  shouldActivateAgentEnsemble,
} = loadTsModule('utils/ensembleOracle.ts');

test('buildEnsembleProposerSchedule generates diverse temperatures and gates read-only / prose tasks', () => {
  const schedule = buildEnsembleProposerSchedule({
    baseTemperature: 0.12,
    proposerCount: 3,
  });
  assert.equal(schedule.length, 3);
  assert.ok(schedule[0].temperature < schedule[1].temperature);
  assert.ok(schedule[1].temperature < schedule[2].temperature);
  assert.notEqual(schedule[0].diversityHint, schedule[1].diversityHint);

  // Attivo con >=2 proposer su coding/bug-fix (swarm o repair o modelli piccoli con deepLoop attivo)
  assert.equal(
    shouldActivateAgentEnsemble({
      planReadOnly: false,
      taskCategory: 'coding',
      availableProposers: 3,
      routingMode: 'swarm',
      deepLoopLevel: 'eco',
      attempt: 0,
      selectedModel: 'qwen2.5-coder:3b',
    }),
    true
  );

  // Mai attivo su piani read-only, prosa/libri o con 1 solo nodo
  assert.equal(
    shouldActivateAgentEnsemble({
      planReadOnly: true,
      taskCategory: 'coding',
      availableProposers: 3,
      routingMode: 'swarm',
      deepLoopLevel: 'pro',
      attempt: 0,
      selectedModel: 'qwen2.5-coder:3b',
    }),
    false
  );
  assert.equal(
    shouldActivateAgentEnsemble({
      planReadOnly: false,
      taskCategory: 'book_document',
      availableProposers: 3,
      routingMode: 'swarm',
      deepLoopLevel: 'pro',
      attempt: 0,
      selectedModel: 'qwen2.5:3b',
    }),
    false
  );
  assert.equal(
    shouldActivateAgentEnsemble({
      planReadOnly: false,
      taskCategory: 'coding',
      availableProposers: 1,
      routingMode: 'auto',
      deepLoopLevel: 'pro',
      attempt: 1,
      selectedModel: 'qwen2.5-coder:3b',
    }),
    false
  );
});

test('Pillar D bug-fix convergence: 3 small proposers + deterministic test oracle beat single failing proposer and clean up orphan files', async () => {
  // Simula il repo esistente `splitEvenly`: somma quote su valori negativi (-100 / 3 -> -100).
  const baselineSource = [
    'export function splitEvenly(total: number, parts: number): number[] {',
    '  const base = Math.trunc(total / parts);',
    '  const remainder = total - base * parts;',
    '  const result = Array(parts).fill(base);',
    '  for (let i = 0; i < remainder; i++) result[i] += 1;',
    '  return result;',
    '}',
    '',
  ].join('\n');
  const baselineTest = [
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    'import { splitEvenly } from "../src/split";',
    'test("positive split", () => assert.deepEqual(splitEvenly(100, 3), [34, 33, 33]));',
    '',
  ].join('\n');

  const virtualDisk = new Map([
    ['src/split.ts', baselineSource],
    ['test/split.test.ts', baselineTest],
  ]);

  // Oracolo reale eseguito in VM sul codice proposto: compila TS ed esegue la funzione sui casi positivi e negativi!
  let oracleInvocations = 0;
  const runDeterministicTestOracle = async (touchedPaths) => {
    oracleInvocations += 1;
    const src = virtualDisk.get('src/split.ts') || '';
    const transpiled = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const mod = { exports: {} };
    try {
      vm.runInNewContext(
        `(function(exports){ ${transpiled.outputText} })(exports)`,
        { exports: mod.exports }
      );
      const { splitEvenly } = mod.exports;
      const pos = splitEvenly(100, 3);
      const neg = splitEvenly(-100, 3);
      const negGeneral = splitEvenly(-8, 3);
      const sum = (arr) => arr.reduce((a, b) => a + b, 0);
      if (sum(pos) !== 100) {
        return { passed: false, issues: ['[npm test] positive split sum !== 100'] };
      }
      if (sum(neg) !== -100 || sum(negGeneral) !== -8) {
        return {
          passed: false,
          issues: [`[npm test] negative split failed: got sum ${sum(neg)} and ${sum(negGeneral)}`],
        };
      }
      if (!touchedPaths.some((p) => p.includes('.test.'))) {
        return {
          passed: false,
          issues: ['[regression-test] bug fix on existing module requires a regression test'],
        };
      }
      return { passed: true, issues: [] };
    } catch (err) {
      return { passed: false, issues: [`[tsc/runtime] ${err.message}`] };
    }
  };

  // Proposer 1 (singolo default @ temp 0.12): dead-code + file extra orfano -> FALLISCE la test suite!
  const proposer1DeadCode = [
    '<<<SYND_WRITE path="src/split.ts">>>',
    baselineSource.replace(
      'for (let i = 0; i < remainder; i++) result[i] += 1;',
      'for (let i = 0; i < remainder; i++) { result[i] += 1; if (total < 0) result[i] -= 2; }'
    ),
    '<<<END_SYND_WRITE>>>',
    '<<<SYND_WRITE path="src/orphan_helper.ts">>>',
    'export const unused = 1;',
    '<<<END_SYND_WRITE>>>',
  ].join('\n');

  // Proposer 2 (1.5B @ temp 0.26): muta la firma pubblica (: string) -> BLOCCATO dalla guardia statica senza nemmeno invocare npm test!
  const proposer2ApiMutation = [
    '<<<SYND_WRITE path="src/split.ts">>>',
    'export function splitEvenly(total: number, parts: number): string {',
    '  return String(total / parts);',
    '}',
    '<<<END_SYND_WRITE>>>',
  ].join('\n');

  // Proposer 3 (3B @ temp 0.38): fix generale del resto negativo + regression test in node:test -> VERDE!
  const proposer3ValidFix = [
    '<<<SYND_WRITE path="src/split.ts">>>',
    [
      'export function splitEvenly(total: number, parts: number): number[] {',
      '  const base = Math.trunc(total / parts);',
      '  const remainder = total - base * parts;',
      '  const step = remainder >= 0 ? 1 : -1;',
      '  const result = Array(parts).fill(base);',
      '  for (let i = 0; i < Math.abs(remainder); i++) result[i] += step;',
      '  return result;',
      '}',
      '',
    ].join('\n'),
    '<<<END_SYND_WRITE>>>',
    '<<<SYND_WRITE path="test/split.test.ts">>>',
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { splitEvenly } from "../src/split";',
      'test("positive split", () => assert.deepEqual(splitEvenly(100, 3), [34, 33, 33]));',
      'test("negative refund split preserves total", () => {',
      '  assert.deepEqual(splitEvenly(-100, 3), [-34, -33, -33]);',
      '  assert.deepEqual(splitEvenly(-8, 3), [-3, -3, -2]);',
      '});',
      '',
    ].join('\n'),
    '<<<END_SYND_WRITE>>>',
  ].join('\n');

  const outcome = await evaluateEnsembleCandidates({
    userRequest:
      'La funzione di ripartizione degli importi sbaglia sui valori negativi: dividendo -100 tra 3 persone le quote non sommano a -100. Correggi la causa.',
    taskCategory: 'coding',
    plannedPaths: ['src/split.ts', 'test/split.test.ts'],
    baselineFiles: new Map([
      ['src/split.ts', { existed: true, content: baselineSource }],
      ['test/split.test.ts', { existed: true, content: baselineTest }],
    ]),
    proposals: [
      {
        proposerId: 'p1',
        workerNodeId: 'tier-c-1',
        workerName: 'SYND-C1',
        workerTier: 'C',
        model: 'qwen2.5-coder:3b',
        temperature: 0.12,
        rawResponse: proposer1DeadCode,
      },
      {
        proposerId: 'p2',
        workerNodeId: 'tier-c-2',
        workerName: 'SYND-C2',
        workerTier: 'C',
        model: 'qwen2.5:1.5b',
        temperature: 0.26,
        rawResponse: proposer2ApiMutation,
      },
      {
        proposerId: 'p3',
        jobId: 'job-tier-b-1',
        workerNodeId: 'tier-b-1',
        workerName: 'SYND-B1',
        workerTier: 'B',
        model: 'qwen2.5-coder:3b',
        temperature: 0.38,
        rawResponse: proposer3ValidFix,
      },
    ],
    writeWorkspaceFile: async (filePath, content) => {
      virtualDisk.set(filePath, content);
    },
    deleteWorkspaceFile: async (filePath) => {
      virtualDisk.delete(filePath);
    },
    readWorkspaceFile: async (filePath) => {
      if (!virtualDisk.has(filePath)) throw new Error(`Missing ${filePath}`);
      return virtualDisk.get(filePath);
    },
    verifyWorkspace: runDeterministicTestOracle,
  });

  // Il singolo proposer 1 avrebbe fallito; l'ensemble converge sul proposer 3 verde!
  assert.ok(outcome.winner, 'Expected a winning green candidate');
  assert.equal(outcome.winner.proposerId, 'p3');
  assert.equal(outcome.winner.jobId, 'job-tier-b-1');
  assert.equal(outcome.evaluatedCount, 3);
  assert.equal(outcome.greenCount, 1);
  // Proposer 2 è stato fermato dalla guardia statica API Contract Guard -> solo 2 esecuzioni dell'oracolo!
  assert.equal(oracleInvocations, 2);
  // Il file orfano creato dal proposer 1 perdente è stato rimosso dal disco durante il rollback!
  assert.equal(virtualDisk.has('src/orphan_helper.ts'), false);
  // Sul disco finale c'è esattamente il codice verificato del vincitore!
  assert.ok(virtualDisk.get('src/split.ts').includes('Math.abs(remainder)'));
  assert.ok(virtualDisk.get('test/split.test.ts').includes('negative refund split'));
});

test('Pillar D ranks multiple green candidates by scoreModelForTask, deduplicates identical patches, and falls back safely if verifier fails oracle', async () => {
  const virtualDisk = new Map([['src/math.ts', 'export function add(a: number, b: number): number { return a - b; }\n']]);
  let oracleRuns = 0;

  const goodPatchA = [
    '<<<SYND_WRITE path="src/math.ts">>>',
    'export function add(a: number, b: number): number { return a + b; }\n',
    '<<<END_SYND_WRITE>>>',
  ].join('\n');

  const goodPatchBDistinct = [
    '<<<SYND_WRITE path="src/math.ts">>>',
    'export function add(a: number, b: number): number {\n  const sum = a + b;\n  return sum;\n}\n',
    '<<<END_SYND_WRITE>>>',
  ].join('\n');

  const brokenVerifierMerge = [
    '<<<SYND_WRITE path="src/math.ts">>>',
    'export function add(a: number, b: number): number { return a * b; }\n',
    '<<<END_SYND_WRITE>>>',
  ].join('\n');

  const outcome = await evaluateEnsembleCandidates({
    userRequest: 'Implementa correttamente la somma in src/math.ts',
    taskCategory: 'coding',
    plannedPaths: ['src/math.ts'],
    baselineFiles: new Map([
      [
        'src/math.ts',
        {
          existed: true,
          content: 'export function add(a: number, b: number): number { return a - b; }\n',
        },
      ],
    ]),
    proposals: [
      {
        proposerId: 'generic-small',
        workerNodeId: 'c-1',
        workerName: 'C1',
        workerTier: 'C',
        model: 'llama3.2:3b',
        temperature: 0.12,
        rawResponse: goodPatchA,
      },
      {
        proposerId: 'duplicate-of-first',
        workerNodeId: 'c-2',
        workerName: 'C2',
        workerTier: 'C',
        model: 'llama3.2:3b',
        temperature: 0.24,
        rawResponse: goodPatchA, // Identico -> deduplicato!
      },
      {
        proposerId: 'coder-specialist',
        workerNodeId: 'b-1',
        workerName: 'B1',
        workerTier: 'B',
        model: 'qwen2.5-coder:7b',
        temperature: 0.28,
        rawResponse: goodPatchBDistinct,
      },
    ],
    writeWorkspaceFile: async (p, c) => virtualDisk.set(p, c),
    deleteWorkspaceFile: async (p) => virtualDisk.delete(p),
    readWorkspaceFile: async (p) => virtualDisk.get(p),
    verifyWorkspace: async () => {
      oracleRuns += 1;
      const code = virtualDisk.get('src/math.ts') || '';
      const passed = code.includes('a + b');
      return { passed, issues: passed ? [] : ['[npm test] add(2,3) !== 5'] };
    },
    // Verifier opzionale che produce un merge rotto -> l'oracolo lo boccia e preserva il vincitore verde!
    synthesizeGreenCandidates: async () => ({
      model: 'deepseek-coder:33b',
      workerName: 'Tier-S-Verifier',
      rawResponse: brokenVerifierMerge,
    }),
  });

  // 2 patch distinte + 1 tentativo verifier = 3 esecuzioni oracolo (il duplicato non ha rieseguito npm test!)
  assert.equal(oracleRuns, 3);
  assert.equal(outcome.deduplicatedCount, 1);
  assert.ok(outcome.winner);
  // Tra llama3.2:3b e qwen2.5-coder:7b entrambi verdi, vince qwen2.5-coder:7b per scoreModelForTask più alto!
  assert.equal(outcome.winner.proposerId, 'coder-specialist');
  assert.equal(outcome.verifierRejected, true);
  // E sul disco è stato ripristinato il codice verde di coder-specialist, NON il merge rotto del verifier!
  assert.ok(virtualDisk.get('src/math.ts').includes('const sum = a + b;'));
});

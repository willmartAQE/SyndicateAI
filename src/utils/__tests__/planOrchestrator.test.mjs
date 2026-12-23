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
  shouldUseFileByFileOrchestration,
  buildExecutionWaves,
  selectRelevantFilesForStep,
} = loadTsModule('utils/planOrchestrator.ts');
const { parseAgentPlanResponse } = loadTsModule('utils/agentActions.ts');
const { AGENT_PLAN_JSON_SCHEMA } = loadTsModule('utils/structuredSchemas.ts');

test('shouldUseFileByFileOrchestration is universal for 2..20 write targets regardless of model size or stack', () => {
  assert.equal(
    shouldUseFileByFileOrchestration({
      plannedWriteCount: 4,
      isPdfAssemblyTask: false,
      planReadOnly: false,
    }),
    true
  );
  assert.equal(
    shouldUseFileByFileOrchestration({
      plannedWriteCount: 1,
      isPdfAssemblyTask: false,
      planReadOnly: false,
    }),
    false
  );
  assert.equal(
    shouldUseFileByFileOrchestration({
      plannedWriteCount: 3,
      isPdfAssemblyTask: true,
      planReadOnly: false,
    }),
    false
  );
  assert.equal(
    shouldUseFileByFileOrchestration({
      plannedWriteCount: 3,
      isPdfAssemblyTask: false,
      planReadOnly: true,
    }),
    false
  );
});

test('buildExecutionWaves orders manifest/contracts before modules and respects explicit dependsOn', () => {
  const targets = [
    {
      path: 'test/cart.test.ts',
      action: 'create',
      summary: 'Unit tests for cart',
      dependsOn: ['src/cart.ts'],
    },
    {
      path: 'src/cart.ts',
      action: 'create',
      summary: 'Cart calculations',
      dependsOn: ['src/types.ts'],
    },
    {
      path: 'src/discount.ts',
      action: 'create',
      summary: 'Discount helpers',
      dependsOn: ['src/types.ts'],
    },
    {
      path: 'src/types.ts',
      action: 'create',
      summary: 'Shared types',
    },
    {
      path: 'package.json',
      action: 'modify',
      summary: 'Add scripts',
    },
  ];

  const waves = buildExecutionWaves(targets, 2);
  const wavePaths = waves.map((w) => w.map((item) => item.path));

  // Wave 0: package.json (manifest, rank 0)
  // Wave 1: src/types.ts (core types, rank 1)
  // Wave 2: src/cart.ts + src/discount.ts IN PARALLEL (both depend only on src/types.ts!)
  // Wave 3: test/cart.test.ts (depends on src/cart.ts)
  assert.deepEqual(wavePaths[0], ['package.json']);
  assert.deepEqual(wavePaths[1], ['src/types.ts']);
  assert.deepEqual(wavePaths[2].sort(), ['src/cart.ts', 'src/discount.ts']);
  assert.deepEqual(wavePaths[3], ['test/cart.test.ts']);
});

test('buildExecutionWaves breaks cyclic or unknown dependsOn deterministically without dropping files', () => {
  const cyclic = [
    { path: 'src/b.ts', action: 'modify', summary: 'B', dependsOn: ['src/a.ts', 'src/ghost.ts'] },
    { path: 'src/a.ts', action: 'modify', summary: 'A', dependsOn: ['src/b.ts'] },
  ];
  const waves = buildExecutionWaves(cyclic, 2);
  const flattened = waves.flat().map((x) => x.path);
  assert.equal(flattened.length, 2);
  assert.deepEqual(flattened, ['src/a.ts', 'src/b.ts']);
});

test('selectRelevantFilesForStep prunes unrelated files by >50% while retaining contracts, imports, and stem companions', () => {
  const noiseBody = 'export const bigUnrelatedModule = "' + 'x'.repeat(2600) + '";\n';
  const allFiles = [
    {
      path: 'package.json',
      action: 'reference',
      currentContent: '{"name":"demo","type":"module","scripts":{"test":"node --test"}}\n',
    },
    {
      path: 'src/types.ts',
      action: 'reference',
      currentContent: 'export type Cents = number;\nexport interface LineItem { price: Cents; }\n',
    },
    {
      path: 'src/money.ts',
      action: 'modify',
      currentContent: 'import type { Cents } from "./types";\nexport function addCents(a: Cents, b: Cents): Cents { return a + b; }\n',
    },
    {
      path: 'src/cart.ts',
      action: 'modify',
      currentContent: 'import { addCents } from "./money";\nimport type { LineItem } from "./types";\nexport function total(items: LineItem[]) { return items.reduce((s, i) => addCents(s, i.price), 0); }\n',
    },
    { path: 'src/cli_exporter.ts', action: 'reference', currentContent: noiseBody },
    { path: 'src/legacy_report.ts', action: 'reference', currentContent: noiseBody },
    { path: 'src/admin_audit.ts', action: 'reference', currentContent: noiseBody },
    { path: 'src/analytics_batch.ts', action: 'reference', currentContent: noiseBody },
    { path: 'src/csv_formatter.ts', action: 'reference', currentContent: noiseBody },
  ];

  const totalUnprunedChars = allFiles.reduce(
    (sum, f) => sum + (f.currentContent?.length || 0),
    0
  );

  const selected = selectRelevantFilesForStep({
    targetPath: 'src/cart.ts',
    targetContent: allFiles.find((f) => f.path === 'src/cart.ts').currentContent,
    allFiles,
    maxRelatedChars: 4500,
  });

  const selectedPaths = selected.map((f) => f.path);
  assert.ok(selectedPaths.includes('package.json'), 'Must keep project manifest');
  assert.ok(selectedPaths.includes('src/types.ts'), 'Must keep imported types contract');
  assert.ok(selectedPaths.includes('src/money.ts'), 'Must keep directly imported module');
  assert.ok(
    !selectedPaths.includes('src/analytics_batch.ts'),
    'Must prune unrelated heavy modules'
  );

  const prunedChars = selected.reduce((sum, f) => sum + (f.currentContent?.length || 0), 0);
  assert.ok(
    prunedChars < totalUnprunedChars * 0.4,
    `Expected >60% context reduction, got ${prunedChars} vs ${totalUnprunedChars}`
  );
});

test('parseAgentPlanResponse and AGENT_PLAN_JSON_SCHEMA support optional per-file dependsOn in default plans', () => {
  const fileItemSchema = AGENT_PLAN_JSON_SCHEMA.properties.files.items;
  assert.ok(fileItemSchema.properties.dependsOn, 'AGENT_PLAN_JSON_SCHEMA must allow optional dependsOn');

  const rawPlan = [
    '```json',
    JSON.stringify({
      explanation: 'Create types and cart',
      files: [
        { path: 'src/types.ts', action: 'create', summary: 'Types' },
        {
          path: 'src/cart.ts',
          action: 'create',
          summary: 'Cart logic',
          dependsOn: ['./src/types.ts'],
        },
      ],
      commands: ['npm test'],
      commitMessage: 'feat: cart',
    }),
    '```',
  ].join('\n');

  const parsed = parseAgentPlanResponse(rawPlan, 'Create cart');
  assert.equal(parsed.files.length, 2);
  assert.deepEqual(parsed.files[1].dependsOn, ['src/types.ts']);
});

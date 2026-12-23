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
  buildGuardInterceptionEvent,
  upsertCoalescedGuardMessage,
} = loadTsModule('utils/guardEvents.ts');

test('buildGuardInterceptionEvent formats localized IT and EN shield events across all guard kinds', () => {
  const itEvent = buildGuardInterceptionEvent({
    kind: 'api_contract',
    filePath: 'src/format.ts',
    rawReason:
      'Write for "src/format.ts" rejected: Public signature of percent() changed from number to string.',
    language: 'it',
    now: 1700000001000,
  });
  assert.equal(itEvent.kind, 'api_contract');
  assert.equal(itEvent.filePath, 'src/format.ts');
  assert.equal(itEvent.occurrences, 1);
  assert.ok(itEvent.title.includes('API Contract Guard'));
  assert.ok(itEvent.detail.includes('percent()'));
  assert.ok(
    !itEvent.detail.startsWith('Write for "src/format.ts" rejected:'),
    'Redundant prefix should be stripped for clean UI display'
  );
  assert.ok(itEvent.recoveryHint.toLowerCase().includes('firma'));

  const enDiffEvent = buildGuardInterceptionEvent({
    kind: 'content_diff',
    filePath: 'src/app.ts',
    rawReason: 'Write for "src/app.ts" rejected: Unified diff header @@ -1,4 +1,4 @@ detected.',
    language: 'en',
    now: 1700000002000,
  });
  assert.equal(enDiffEvent.kind, 'content_diff');
  assert.ok(enDiffEvent.title.includes('Content'));
  assert.ok(enDiffEvent.recoveryHint.toLowerCase().includes('complete file'));

  const lockedEvent = buildGuardInterceptionEvent({
    kind: 'locked_test',
    filePath: 'test/split.test.ts',
    rawReason: 'Regression test locked read-only during Stage 2 source fix',
    language: 'it',
    now: 1700000003000,
  });
  assert.equal(lockedEvent.kind, 'locked_test');
  assert.ok(lockedEvent.title.includes('Locked Test Guard'));
});

test('upsertCoalescedGuardMessage coalesces repeated (planId, kind, filePath) into xN counter without spamming chat', () => {
  let messages = [
    {
      id: 'user-1',
      role: 'user',
      content: 'Fix splitEvenly',
      timestamp: 1000,
    },
  ];

  for (let i = 1; i <= 3; i += 1) {
    const ev = buildGuardInterceptionEvent({
      kind: 'api_contract',
      filePath: 'src/format.ts',
      rawReason: `Attempt ${i}: mutated percent() return type`,
      language: 'it',
      now: 1000 + i * 100,
    });
    messages = upsertCoalescedGuardMessage(messages, ev, 'plan-42');
  }

  // Still only 2 messages total (user + 1 coalesced guard card with occurrences === 3)!
  assert.equal(messages.length, 2);
  assert.equal(messages[1].guardPlanId, 'plan-42');
  assert.equal(messages[1].guardEvent.occurrences, 3);
  assert.ok(messages[1].guardEvent.detail.includes('Attempt 3'));

  // Different guard kind or different filePath or different planId appends a distinct card
  const otherKind = buildGuardInterceptionEvent({
    kind: 'symptom_masking',
    filePath: 'src/format.ts',
    rawReason: 'Added early throw on negative input',
    language: 'it',
    now: 2000,
  });
  messages = upsertCoalescedGuardMessage(messages, otherKind, 'plan-42');
  assert.equal(messages.length, 3);
  assert.equal(messages[2].guardEvent.occurrences, 1);

  // Plain JSON serialization check (VS Code PresentationSnapshot invariant)
  const roundTripped = JSON.parse(JSON.stringify(messages));
  assert.deepEqual(roundTripped, messages);
});

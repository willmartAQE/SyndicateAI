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
    if (specifier === './preRouter') {
      return loadTsModule('utils/preRouter.ts');
    }
    if (specifier === './agentContextGuard') {
      return loadTsModule('utils/agentContextGuard.ts');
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
    Buffer,
    TextEncoder,
    TextDecoder,
    URL,
    localStorage: globalThis.localStorage,
  });
  moduleCache.set(relPathFromSrc, mod.exports);
  return mod.exports;
}

const { redactSensitive, formatRedactionNotice } = loadTsModule('utils/memoryDefense.ts');
const {
  readPages,
  updatePagesFromSession,
  clearPages,
  formatProjectMemoryBlock,
} = loadTsModule('utils/projectPages.ts');
const { buildAgentSystemPrompt, buildAgentExecutionPrompt } = loadTsModule('utils/agentPrompt.ts');

test('redactSensitive redacts real provider keys, PEMs, connection strings and assigned literals', () => {
  const openAi = `sk-${'A1b2C3d4E5f6G7h8I9j0K1L2'}`;
  const ghClassic = `ghp_${'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8'}`;
  const google = `AIza${'SyA1234567890_abcdefghijklmnopqrstu'}`;
  const aws = `AKIA${'1234567890ABCDEF'}`;
  const sample = [
    `const openai = "${openAi}";`,
    `const gh = "${ghClassic}";`,
    `const g = "${google}";`,
    `const a = "${aws}";`,
    `const db = "postgres://admin:RealSuperPass99@db.example.internal:5432/prod";`,
    `const apiKey = "super_live_secret_value_12345";`,
    `-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n-----END PRIVATE KEY-----`,
  ].join('\n');

  const res = redactSensitive(sample);
  assert.equal(res.redacted.includes(openAi), false);
  assert.equal(res.redacted.includes(ghClassic), false);
  assert.equal(res.redacted.includes(google), false);
  assert.equal(res.redacted.includes(aws), false);
  assert.equal(res.redacted.includes('RealSuperPass99'), false);
  assert.equal(res.redacted.includes('super_live_secret_value_12345'), false);
  assert.equal(res.redacted.includes('MIIEvQIBADANBg'), false);

  assert.ok(res.redacted.includes('[REDACTED:openai_key]'));
  assert.ok(res.redacted.includes('[REDACTED:github_token]'));
  assert.ok(res.redacted.includes('[REDACTED:google_api_key]'));
  assert.ok(res.redacted.includes('[REDACTED:aws_access_key]'));
  assert.ok(res.redacted.includes('[REDACTED:connection_string]'));
  assert.ok(res.redacted.includes('[REDACTED:assigned_secret]'));
  assert.ok(res.redacted.includes('[REDACTED:pem_private_key]'));

  const totalCount = res.findings.reduce((acc, f) => acc + f.count, 0);
  assert.equal(totalCount, 7);
  assert.ok(formatRedactionNotice(res.findings).includes('Redacted 7 secret(s)'));
});

test('redactSensitive leaves bare identifiers and placeholders untouched', () => {
  const safeCode = [
    'const token = getToken();',
    'const apiKey = process.env.OPENAI_API_KEY;',
    'const sample1 = "sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxx";',
    'const password = "your-password-placeholder-here";',
    'const secret = "${MY_RUNTIME_SECRET_VALUE}";',
    'const db = "postgres://user:changeme@localhost:5432/dev";',
  ].join('\n');

  const res = redactSensitive(safeCode);
  assert.equal(res.findings.length, 0);
  assert.equal(res.redacted, safeCode);
});

test('projectPages refines beliefs without LLM, redacts leaks, and stays within 200-token cap', () => {
  const root = '/tmp/hindsight-pages-test-repo';
  clearPages(root);
  assert.equal(readPages(root).length, 0);

  const secret = `sk-${'SecretLeak9876543210abcdefgh'}`;
  const first = updatePagesFromSession(root, {
    editedPaths: ['src/App.tsx', `notes-${secret}.txt`],
    treeText: 'package.json\nsrc/App.tsx\ntsc --noEmit\ncargo.toml',
    packageJsonContent: JSON.stringify({
      scripts: { test: 'node --test', build: 'vite build' },
      dependencies: { react: '^18.3.1', '@tauri-apps/api': '^2.1.0' },
      devDependencies: { typescript: '^5.6.3', vite: '^5.4.10' },
    }),
    commandOutputs: [{ command: 'node --test', success: true }],
  });

  assert.equal(first.pages.length, 3);
  assert.ok(first.redactions.some((r) => r.type === 'openai_key' && r.count >= 1));

  // Nessun segreto salvato in memoria persistente
  const storedAfterFirst = readPages(root);
  assert.equal(JSON.stringify(storedAfterFirst).includes(secret), false);
  const firstFlight = storedAfterFirst.find((p) => p.page === 'in-flight');
  assert.equal(firstFlight.proofCount, 1);

  // Seconda sessione: accumula evidenze e incrementa proofCount invece di sovrascrivere
  updatePagesFromSession(root, {
    editedPaths: ['src/utils/auth.ts'],
    treeText: 'package.json\nsrc/App.tsx\nsrc/utils/auth.ts',
    packageJsonContent: JSON.stringify({
      scripts: { test: 'node --test' },
      dependencies: { react: '^18.3.1' },
    }),
  });

  const afterSecond = readPages(root);
  const flight2 = afterSecond.find((p) => p.page === 'in-flight');
  assert.equal(flight2.proofCount, 2);
  assert.ok(flight2.evidence.includes('src/App.tsx'));
  assert.ok(flight2.evidence.includes('src/utils/auth.ts'));

  const bootBlock = formatProjectMemoryBlock(afterSecond, 200);
  const estimatedTokens = Math.ceil(bootBlock.length / 4);
  assert.ok(bootBlock.includes('=== PROJECT MEMORY (PERSISTENT FACTS) ==='));
  assert.ok(estimatedTokens <= 200, `Expected <= 200 tokens, got ${estimatedTokens}`);

  // Execution prompt include Project Memory; Plan JSON prompt resta invariato
  const mockContext = {
    rootPath: root,
    fileCount: 2,
    totalLines: 40,
    treeText: 'package.json\nsrc/App.tsx',
    mainFiles: [],
    recentCommits: [],
  };
  const planPrompt = buildAgentSystemPrompt(mockContext, 'en');
  assert.equal(planPrompt.includes('PROJECT MEMORY'), false);

  const execPrompt = buildAgentExecutionPrompt({
    userRequest: 'Update App.tsx',
    planSummary: 'Update App.tsx',
    targetFiles: [{ path: 'src/App.tsx', action: 'modify' }],
    context: mockContext,
    language: 'en',
    projectMemory: bootBlock,
  });
  assert.ok(execPrompt.includes('=== PROJECT MEMORY (PERSISTENT FACTS) ==='));
  console.log(`Hindsight boot memory measured size: ${bootBlock.length} chars (~${estimatedTokens} tokens)`);

  clearPages(root);
});

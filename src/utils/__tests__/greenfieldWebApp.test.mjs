import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');

const moduleCache = new Map();

function loadTsModule(relPathFromSrc) {
  const fullPath = path.resolve(__dirname, '../../', relPathFromSrc);
  if (moduleCache.has(fullPath)) return moduleCache.get(fullPath);

  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const module = { exports: {} };
  moduleCache.set(fullPath, module.exports);

  const localRequire = (spec) => {
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const targetNoExt = path.resolve(path.dirname(fullPath), spec);
      for (const ext of ['.ts', '.tsx', '.js', '/index.ts']) {
        if (fs.existsSync(targetNoExt + ext)) {
          return loadTsModule(path.relative(path.resolve(__dirname, '../../'), targetNoExt + ext));
        }
      }
    }
    return require(spec);
  };

  const sandbox = {
    module,
    exports: module.exports,
    require: localRequire,
    console,
    process,
  };
  vm.runInNewContext(transpiled, sandbox, { filename: fullPath });
  return module.exports;
}

const { buildAgentPlanPrompt } = loadTsModule('utils/agentPrompt.ts');
const { enforceGreenfieldWebAppPlan, validateFrontendProjectIntegrity } =
  loadTsModule('utils/agentActions.ts');

test('buildAgentPlanPrompt guides empty web app folders away from src/main.ts toward browser files', () => {
  const emptyContext = {
    rootPath: '/Users/demo/Desktop/Prova',
    fileCount: 0,
    totalLines: 0,
    treeText: '.gitignore',
    mainFiles: [],
    recentCommits: [],
    promptContext: 'Project structure: (empty)',
  };
  const prompt = buildAgentPlanPrompt(
    'crea una web app dedicata al trading analitico sulla borsa di wall street.',
    emptyContext,
    'it'
  );
  assert.ok(prompt.includes('index.html'));
  assert.ok(prompt.includes('styles.css'));
  assert.ok(prompt.includes('app.js'));
  assert.ok(!prompt.includes('"path": "src/main.ts"'));
});

test('enforceGreenfieldWebAppPlan upgrades a degenerate single-file src/main.ts plan on empty directory', () => {
  const plan = {
    explanation: 'Creo main.ts per la dashboard',
    files: [{ path: 'src/main.ts', action: 'create', summary: 'main file' }],
    commands: [],
    commitMessage: 'feat: init',
  };
  const upgraded = enforceGreenfieldWebAppPlan(
    plan,
    'crea una web app dedicata al trading analitico sulla borsa di wall street.',
    ['.gitignore']
  );
  assert.deepEqual(
    Array.from(upgraded.files.map((f) => f.path)),
    ['index.html', 'styles.css', 'app.js']
  );

  // Non deve modificare progetti Node/Vite esistenti con package.json
  const existingRepoPlan = enforceGreenfieldWebAppPlan(
    plan,
    'crea una web app',
    ['package.json', 'src/App.tsx']
  );
  assert.deepEqual(
    Array.from(existingRepoPlan.files.map((f) => f.path)),
    ['src/main.ts']
  );
});

test('validateFrontendProjectIntegrity catches unresolved relative imports and node-fetch without package.json', () => {
  const issues = validateFrontendProjectIntegrity(
    [
      {
        path: 'src/main.ts',
        content: `import { fetch } from 'node-fetch';\nimport { renderTradingChart } from './chartRenderer';\nasync function main() { const r = await fetch('https://example.com'); const d = await r.json(); renderTradingChart(d); }`,
      },
    ],
    ['src/main.ts']
  );
  assert.ok(issues.some((m) => m.includes('node-fetch')));
  assert.ok(issues.some((m) => m.includes('./chartRenderer')));
});

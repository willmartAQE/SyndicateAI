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

const { evaluatePromptRoute } = loadTsModule('utils/preRouter.ts');
const {
  parseAgentToolActions,
  parseAgentPlanResponse,
  extractStreamingWritePreview,
  reviewStaticContent,
  validateFrontendProjectIntegrity,
  sanitizeAgentCommands,
  enforceGreenfieldWebAppPlan,
  inferMonacoLanguage,
  resolveImportedModulePath,
  detectElidedOrPlaceholderContent,
  detectUnifiedDiffOrPatchText,
  detectInvalidAgentFileContent,
  detectPublicApiSignatureMutation,
  detectSymptomMaskingInBugFix,
  detectTestContractViolation,
  detectUnrequestedDependencyAddition,
  isBugFixRequest,
  isTestFilePath,
} = loadTsModule('utils/agentActions.ts');
const {
  buildCrossFileContractNotes,
  buildAgentSingleFilePrompt,
  isGreenfieldWebAppRequest,
  buildAgentPlanPrompt,
  compressPromptContextForRag,
  compactExternalContextForStep,
  detectAmbiguousAgentRequest,
  extractRuntimesLine,
  extractSearchKeywordsForPrePlan,
  detectRequestedTechStack,
} = loadTsModule('utils/agentPrompt.ts');
const { selectAgentP2pRoute } = loadTsModule('utils/modelAvailability.ts');

test('preRouter allows auto-execution for error diagnosis/fix prompts and explicit continuations', () => {
  const errFix = evaluatePromptRoute({
    prompt:
      "Analizza e risolvi questo errore emerso eseguendo cpu-validate (1 threads) (exit 1):\nSyntaxError: Unexpected token ')'",
    mode: 'agent',
  });
  assert.equal(errFix.allowAutoExecution, true);
  assert.equal(errFix.shouldGenerateCode, true);
  assert.equal(errFix.isReadOnlyInquiry, false);
  assert.equal(errFix.taskCategory, 'coding');

  const cont = evaluatePromptRoute({
    prompt: 'continua',
    mode: 'agent',
  });
  assert.equal(cont.allowAutoExecution, true);
  assert.equal(cont.shouldGenerateCode, true);

  const readOnly = evaluatePromptRoute({
    prompt: 'Spiegami come funziona preRouter.ts?',
    mode: 'agent',
  });
  assert.equal(readOnly.isReadOnlyInquiry, true);
  assert.equal(readOnly.shouldGenerateCode, false);
  assert.equal(readOnly.taskCategory, 'analysis');
});

test('parseAgentToolActions & extractStreamingWritePreview support double-angle <<SYND_*>> tags', () => {
  const editRaw = [
    'Correggo il titolo.',
    '<<SYND_EDIT path="index.html">>',
    '<<SEARCH>>',
    '<title>Old</title>',
    '<<REPLACE>>',
    '<title>New</title>',
    '<<END_SYND_EDIT>>',
  ].join('\n');

  const parsedEdit = parseAgentToolActions(editRaw, ['index.html']);
  assert.equal(parsedEdit.actions.length, 1);
  assert.equal(parsedEdit.actions[0].type, 'edit_file');
  assert.equal(parsedEdit.actions[0].path, 'index.html');
  assert.equal(parsedEdit.actions[0].edits[0].replace, '<title>New</title>');
  assert.ok(!parsedEdit.summaryText.includes('<<SYND_EDIT'));

  const writeRaw = [
    '<<SYND_WRITE path="app.js">>',
    'const price = 100;',
    'console.log(price);',
    '<<END_SYND_WRITE>>',
  ].join('\n');

  const streamPreview = extractStreamingWritePreview(writeRaw);
  assert.equal(streamPreview?.path, 'app.js');
  assert.equal(streamPreview?.isWriting, false);

  const parsedWrite = parseAgentToolActions(writeRaw, ['app.js']);
  assert.equal(parsedWrite.actions.length, 1);
  assert.equal(parsedWrite.actions[0].type, 'write_file');
  assert.equal(parsedWrite.actions[0].path, 'app.js');
});

test('parseAgentToolActions parses read-only SYND_PROBE blocks and rejects mutating ones', () => {
  const raw = [
    'Checking which libraries are available.',
    '<<<SYND_PROBE>>>python3 -c "import openpyxl"<<<END_SYND_PROBE>>>',
    '<<<SYND_PROBE>>>node --version<<<END_SYND_PROBE>>>',
    '<<<SYND_PROBE>>>rm -rf build<<<END_SYND_PROBE>>>',
    '<<<SYND_PROBE>>>npm install left-pad<<<END_SYND_PROBE>>>',
  ].join('\n');

  const { actions, summaryText } = parseAgentToolActions(raw, []);
  const probes = actions.filter((a) => a.type === 'probe_environment');
  assert.deepEqual(
    probes.map((a) => a.command),
    ['python3 -c "import openpyxl"', 'node --version']
  );
  assert.ok(!actions.some((a) => a.type === 'run_command'));
  assert.ok(!summaryText.includes('SYND_PROBE'));
});

test('preRouter allows auto-execution for feedback complaints like "non è cambiato nulla..."', () => {
  const feedback = evaluatePromptRoute({
    prompt: 'non è cambiato nulla...',
    mode: 'agent',
  });
  assert.equal(feedback.allowAutoExecution, true);
  assert.equal(feedback.shouldGenerateCode, true);
  assert.equal(feedback.choice, 'project_modification');

  const feedbackEn = evaluatePromptRoute({
    prompt: 'nothing changed, chart is still missing',
    mode: 'agent',
  });
  assert.equal(feedbackEn.allowAutoExecution, true);
  assert.equal(feedbackEn.shouldGenerateCode, true);
});

test('parseAgentToolActions strips accidental </script> wrapper from .js writes and rejects conflict-marker edits', () => {
  const raw = [
    '<<<SYND_WRITE path="app.js">>',
    'const x = 1;',
    '</script>',
    '<<<END_SYND_WRITE>>>',
    '<<<SYND_EDIT path="index.html">>>',
    '<<<SEARCH>>>',
    '<div>old</div>',
    '<<<REPLACE>>>',
    '<div>new</div>',
    '=======',
    '<<<END_SYND_EDIT>>>',
  ].join('\n');

  const parsed = parseAgentToolActions(raw, ['app.js', 'index.html']);
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.actions[0].type, 'write_file');
  assert.equal(parsed.actions[0].content.trim(), 'const x = 1;');
});

test('reviewStaticContent catches conflict markers and Math.max(...) without flagging spread/rest args', () => {
  const broken = 'const y = (p) => Math.max(...) - Math.min(1, p);';
  const findings = reviewStaticContent(broken);
  assert.ok(findings.some((f) => f.severity === 'critical'));

  const conflictHtml = '<div>Price</div>\n=======\n<div>RSI</div>';
  const conflictFindings = reviewStaticContent(conflictHtml);
  assert.ok(conflictFindings.some((f) => f.severity === 'critical'));

  const validSpread = 'const sum = (...args) => args.reduce((a, b) => a + b, 0);';
  const cleanFindings = reviewStaticContent(validSpread);
  assert.equal(cleanFindings.length, 0);
});

test('validateFrontendProjectIntegrity detects unlinked standalone app.js', () => {
  const issues = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content:
          '<!DOCTYPE html><html><head><title>App</title></head><body><div id="chartArea"></div></body></html>',
      },
      {
        path: 'app.js',
        content: 'const area = document.getElementById("chartArea"); area.textContent = "OK";',
      },
    ],
    ['index.html', 'app.js']
  );
  assert.ok(issues.some((msg) => msg.includes('app.js')));

  const cleanIssues = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content:
          '<!DOCTYPE html><html><head><title>App</title></head><body><div id="chartArea"></div><script src="./app.js"></script></body></html>',
      },
      {
        path: 'app.js',
        content: 'const area = document.getElementById("chartArea"); area.textContent = "OK";',
      },
    ],
    ['index.html', 'app.js']
  );
  assert.equal(cleanIssues.length, 0);
});

test('validateFrontendProjectIntegrity catches hidden stuck containers, uncalled renderChart, and duplicate HTML IDs', () => {
  const issues = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content:
          '<!DOCTYPE html><html><head><title>App</title></head><body><div id="stats-container" style="display:none;"><span id="dup">1</span><span id="dup">2</span></div><canvas id="marketChart"></canvas><script src="./app.js"></script></body></html>',
      },
      {
        path: 'app.js',
        content:
          'const App = { init() { document.getElementById("marketChart"); }, renderChart() { return 1; } }; App.init();',
      },
    ],
    ['index.html', 'app.js']
  );
  assert.ok(issues.some((m) => m.includes('duplicato') && m.includes('dup')));
  assert.ok(issues.some((m) => m.includes('#stats-container') && m.includes('display:none')));
  assert.ok(issues.some((m) => m.includes('renderChart()') && m.includes('mai invocata')));
});

test('buildHtmlContractNotes and buildAgentSingleFilePrompt propagate real DOM IDs and prefer surgical edits on existing files', () => {
  const files = [
    {
      path: 'index.html',
      currentContent:
        '<!DOCTYPE html><html><body><aside class="sidebar"><ul id="downloaded-assets"></ul></aside><canvas id="marketChart"></canvas></body></html>',
    },
    {
      path: 'app.js',
      currentContent: 'const x = 1;\n'.repeat(60),
    },
  ];
  const notes = buildCrossFileContractNotes(files);
  assert.ok(notes && notes.includes('#downloaded-assets') && notes.includes('#marketChart'));

  const single = buildAgentSingleFilePrompt({
    userRequest: 'Update app.js',
    filePath: 'app.js',
    fileAction: 'modify',
    fileSummary: 'Render assets list and chart',
    currentContent: files[1].currentContent,
    relatedFiles: files,
    language: 'it',
  });
  assert.ok(single.includes('#downloaded-assets'));
  assert.ok(single.includes('<<<SYND_EDIT path="app.js">>>'));
  assert.ok(!single.includes('Start IMMEDIATELY with `<<<SYND_WRITE path="app.js">>>`'));
});

test('buildAgentSingleFilePrompt forces a full <<<SYND_WRITE>>> during repair (forceFullWrite) after a failed surgical patch', () => {
  const existing = 'const x = 1;\n'.repeat(60);
  const patchError =
    'Surgical <<<SYND_EDIT>>> in "app.js" failed (0 matched). Unmatched SEARCH block: export const getDB = async () => {. Output either exact SEARCH lines or a full <<<SYND_WRITE>>>.';

  // Comportamento di default: su file esistente in modify preferisce la patch chirurgica.
  const defaultPrompt = buildAgentSingleFilePrompt({
    userRequest: 'Update app.js',
    filePath: 'app.js',
    fileAction: 'modify',
    fileSummary: 'Fix logic',
    currentContent: existing,
    relatedFiles: [{ path: 'app.js', currentContent: existing }],
    language: 'it',
  });
  assert.ok(defaultPrompt.includes('STRONGLY PREFERRED: Output surgical `<<<SYND_EDIT path="app.js">>>`'));

  // Passaggio di riparazione: forceFullWrite deve imporre la riscrittura completa e NON la patch.
  const repairPrompt = buildAgentSingleFilePrompt({
    userRequest: 'Update app.js',
    filePath: 'app.js',
    fileAction: 'modify',
    fileSummary: 'Fix logic',
    currentContent: existing,
    relatedFiles: [{ path: 'app.js', currentContent: existing }],
    previousError: patchError,
    forceFullWrite: true,
    language: 'it',
  });
  assert.ok(repairPrompt.includes('Start IMMEDIATELY with `<<<SYND_WRITE path="app.js">>>`'));
  assert.ok(!repairPrompt.includes('STRONGLY PREFERRED: Output surgical'));
  assert.ok(repairPrompt.includes('=== CURRENT SYNTAX / VERIFICATION ERROR TO FIX COMPLETELY ==='));
  assert.ok(repairPrompt.includes(patchError));
});

test('Rust stack guidance reaches the single-file prompt builder used by cascade/repair (and stays off for non-Rust files)', () => {
  const rustFiles = [
    {
      path: 'src/parser.rs',
      currentContent: 'use crate::report::{ReportBuilder, Spesa};\npub struct Spesa { importo: f64 }\n',
    },
    {
      path: 'src/report.rs',
      currentContent: 'use crate::parser::{Spesa, ReportBuilder};\npub struct ReportBuilder;\n',
    },
  ];
  const rustPrompt = buildAgentSingleFilePrompt({
    userRequest: 'Fix the Rust crate so it compiles',
    filePath: 'src/parser.rs',
    fileAction: 'modify',
    fileSummary: 'Fix imports',
    currentContent: rustFiles[0].currentContent,
    relatedFiles: rustFiles,
    previousError: 'src/parser.rs:1:36: error[E0603]: struct import `Spesa` is private',
    language: 'it',
  });
  assert.ok(rustPrompt.includes('Rust rules:'), 'la guida Rust deve raggiungere il prompt single-file');
  assert.ok(rustPrompt.includes('E0603'));
  assert.ok(rustPrompt.includes('AsRef<Path>'));

  const jsPrompt = buildAgentSingleFilePrompt({
    userRequest: 'Fix app.js',
    filePath: 'app.js',
    fileAction: 'modify',
    fileSummary: 'Fix logic',
    currentContent: 'const x = 1;\n'.repeat(20),
    relatedFiles: [{ path: 'app.js', currentContent: 'const x = 1;\n'.repeat(20) }],
    language: 'it',
  });
  assert.ok(!jsPrompt.includes('Rust rules:'));
});

test('selectAgentP2pRoute routes weak local machines to faster shared GPU nodes while keeping strong local Macs local on 4B workers', () => {
  const strongLocalDecision = selectAgentP2pRoute({
    leaderboard: [
      {
        nodeId: 'remote-4b',
        isOnline: true,
        isSharing: true,
        workerReady: true,
        tier: 'B',
        estimatedTflops: 4.0,
        gpuVramGb: 8,
        models: ['qwen3.5:4b'],
      },
    ],
    requesterNodeId: 'local-mac',
    selectedModel: 'qwen2.5-coder:7b',
    routingMode: 'auto',
    localAvailable: true,
    localTflops: 5.5,
    localVramGb: 0,
    localRamGb: 16,
    isAppleSiliconLocal: true,
    isLargeProject: false,
  });
  assert.equal(strongLocalDecision.routeViaP2P, false);

  const weakLocalDecision = selectAgentP2pRoute({
    leaderboard: [
      {
        nodeId: 'shared-gpu-node',
        isOnline: true,
        isSharing: true,
        workerReady: true,
        tier: 'A',
        estimatedTflops: 12.0,
        gpuVramGb: 12,
        tokensPerSec: 45,
        models: ['qwen2.5-coder:14b'],
      },
    ],
    requesterNodeId: 'weak-laptop',
    selectedModel: 'qwen2.5-coder:7b',
    routingMode: 'auto',
    localAvailable: true,
    localTflops: 1.2,
    localVramGb: 0,
    localRamGb: 8,
    isAppleSiliconLocal: false,
    isLargeProject: false,
  });
  assert.equal(weakLocalDecision.routeViaP2P, true);
  assert.equal(weakLocalDecision.eligibleWorkers[0].nodeId, 'shared-gpu-node');
});

test('supports PHP, Python, Node.js, and TypeScript stacks without overwriting into static HTML/JS', () => {
  assert.equal(isGreenfieldWebAppRequest('Crea una web app con PHP e MySQL', []), false);
  assert.equal(isGreenfieldWebAppRequest('Crea una web app con Python FastAPI', []), false);
  assert.equal(isGreenfieldWebAppRequest('Crea una web app in TypeScript e React', []), false);
  assert.equal(isGreenfieldWebAppRequest('Crea una web app in Node.js con Express', []), false);
  assert.equal(isGreenfieldWebAppRequest('Crea una web app dedicata al trading', []), true);

  const phpPlan = {
    explanation: 'Crea dashboard PHP.',
    files: [{ path: 'index.php', action: 'create', summary: 'Entry PHP' }],
    commands: ['php -l index.php'],
    commitMessage: 'feat(php): add dashboard',
  };
  const preservedPhpPlan = enforceGreenfieldWebAppPlan(
    phpPlan,
    'Crea una web app con PHP',
    []
  );
  assert.equal(preservedPhpPlan.files[0].path, 'index.php');

  const tsPrompt = buildAgentPlanPrompt(
    'Crea una dashboard in TypeScript',
    {
      projectRoot: '/tmp/app',
      fileCount: 0,
      totalLines: 0,
      treeText: '(empty project)',
      recentCommits: [],
      mainFiles: [],
      promptContext: '(empty)',
    },
    'it'
  );
  const autonomousBackendPlan = {
    explanation: 'Architettura Flask + frontend.',
    files: [
      { path: 'app.py', action: 'create', summary: 'API backend' },
      { path: 'templates/index.html', action: 'create', summary: 'UI template' },
    ],
    commands: ['python3 -m py_compile app.py'],
    commitMessage: 'feat: autonomous backend plan',
  };
  const preservedAutonomous = enforceGreenfieldWebAppPlan(
    autonomousBackendPlan,
    'crea una web app per gestire gli ordini',
    []
  );
  assert.equal(preservedAutonomous.files[0].path, 'app.py');

  assert.ok(tsPrompt.includes('AUTONOMOUS ARCHITECTURAL REASONING'));
  assert.ok(tsPrompt.includes('src/index.ts'));

  assert.deepEqual(
    sanitizeAgentCommands(['php -l index.php', 'composer install', 'tsx src/index.ts', 'php -S localhost:8000']),
    ['php -l index.php', 'composer install', 'tsx src/index.ts']
  );
  assert.equal(inferMonacoLanguage('index.php'), 'php');
  assert.equal(inferMonacoLanguage('src/main.ts'), 'typescript');
});

test('general Antigravity contracts extract DOM, HTTP routes, Python/JS symbols, and Markdown headings across stacks', () => {
  assert.equal(isGreenfieldWebAppRequest('Crea una web app con database SQLite e autenticazione', []), false);
  assert.equal(detectRequestedTechStack('Build an API server in Rust with Axum'), 'rust');
  assert.equal(
    detectRequestedTechStack(
      'crea una web app\n\n=== CONTESTO WEB / DOCUMENTAZIONE / GITHUB (LETTO AUTOMATICAMENTE) ===\nPython 3.11+ FastAPI'
    ),
    null
  );

  const contracts = buildCrossFileContractNotes([
    {
      path: 'app.py',
      currentContent: '@app.route("/api/quote")\ndef get_quote():\n    return {}\n',
    },
    {
      path: 'templates/index.html',
      currentContent:
        '<!DOCTYPE html><html><head><link rel="stylesheet" href="{{ url_for(\'static\', filename=\'styles.css\') }}"></head><body><div id="chart-panel" class="panel-card"></div><script src="{{ url_for(\'static\', filename=\'app.js\') }}"></script></body></html>',
    },
    {
      path: 'chapters/01_intro.md',
      currentContent: '# Introduzione Architetturale\nContenuto del capitolo.',
    },
  ]);

  assert.ok(contracts && contracts.includes('#chart-panel'));
  assert.ok(contracts.includes('.panel-card'));
  assert.ok(contracts.includes('/api/quote'));
  assert.ok(contracts.includes('app.py:get_quote'));
  assert.ok(contracts.includes('chapters/01_intro.md: Introduzione Architetturale'));

  const singlePrompt = buildAgentSingleFilePrompt({
    userRequest: 'Build app.js using backend routes',
    filePath: 'static/app.js',
    fileAction: 'create',
    fileSummary: 'Frontend client logic',
    relatedFiles: [
      {
        path: 'app.py',
        currentContent: '@app.route("/api/quote")\ndef get_quote():\n    return {}\n',
      },
    ],
    externalContext: '=== CONTESTO WEB ===\nReference documentation',
    language: 'it',
  });
  assert.ok(singlePrompt.includes('ENGINEERING DISCIPLINE'));
  assert.ok(singlePrompt.includes('/api/quote'));
  assert.ok(singlePrompt.indexOf('YOUR SINGLE TASK NOW') < singlePrompt.indexOf('Reference documentation'));

  const flaskIssues = validateFrontendProjectIntegrity(
    [
      {
        path: 'templates/index.html',
        content:
          '<!DOCTYPE html><html><head><link rel="stylesheet" href="{{ url_for(\'static\', filename=\'styles.css\') }}"></head><body><canvas id="chart"></canvas><script src="{{ url_for(\'static\', filename=\'app.js\') }}"></script></body></html>',
      },
      {
        path: 'static/styles.css',
        content: 'body { background: #000; }',
      },
      {
        path: 'static/app.js',
        content: 'const c = document.getElementById("chart");',
      },
    ],
    ['templates/index.html', 'static/styles.css', 'static/app.js']
  );
  assert.equal(flaskIssues.length, 0);
});

test('autonomous architecture enables full-stack reasoning for live external data and preserves runtimes with RAG', () => {
  assert.equal(
    isGreenfieldWebAppRequest(
      'crea una web app per analisi dati reali recuperati da yahoo Finance',
      []
    ),
    false
  );
  const ctx = {
    projectRoot: '/Users/demo/Desktop/Prova',
    projectName: 'Prova',
    fileCount: 1,
    totalLines: 10,
    treeText: 'index.html',
    recentCommits: [],
    mainFiles: [{ path: 'index.html', content: '<html></html>' }],
    promptContext: 'Project: Prova\nAvailable runtimes: python3, node\nProject structure:\nindex.html',
  };
  const compressed = compressPromptContextForRag(ctx);
  assert.ok(compressed.includes('Available runtimes: python3, node'));

  const planPrompt = buildAgentPlanPrompt(
    'crea una web app per analisi dati reali recuperati da yahoo Finance',
    ctx,
    'it',
    [],
    '',
    'Relevant context chunk'
  );
  assert.ok(planPrompt.includes('AUTONOMOUS ARCHITECTURAL REASONING'));
  assert.ok(planPrompt.includes('Available runtimes: python3, node'));
  assert.ok(planPrompt.includes('index.html'));
  assert.ok(planPrompt.includes('urllib.request'));
});

test('validateFrontendProjectIntegrity catches duplicate top-level decls, fake/CORS APIs, and unlinked scripts without false positives', () => {
  const brokenIssues = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content:
          '<!DOCTYPE html><html><body><section id="dashboard"></section><script src="app.js"></script></body></html>',
      },
      {
        path: 'app.js',
        content: [
          'const fetchBtn = document.getElementById("fetchButton");',
          'const fetchBtn = document.getElementById("fetchButton");',
          'async function load() { const r = await fetch("https://api.yfinance.com/v1/finance/quote?symbol=AAPL"); return r.json(); }',
          'function helperA() { const x = 1; return x; }',
          'function helperB() { const x = 2; return x; }',
        ].join('\n'),
      },
      {
        path: 'scripts.js',
        content: 'const input = document.getElementById("symbolInput"); fetch("https://query1.finance.yahoo.com/v8/finance/chart/AAPL").then(r => r.json());',
      },
    ],
    ['index.html', 'app.js', 'scripts.js']
  );

  assert.ok(brokenIssues.some((m) => m.includes('Dichiarazione duplicata allo scope principale') && m.includes('fetchBtn')));
  assert.ok(brokenIssues.some((m) => m.includes('api.yfinance.com')));
  assert.ok(brokenIssues.some((m) => m.includes('query1.finance.yahoo.com')));
  assert.ok(brokenIssues.some((m) => m.includes('Script client duplicato o scollegato') && m.includes('scripts.js')));
  assert.ok(brokenIssues.some((m) => m.includes('#fetchButton')));
  assert.ok(!brokenIssues.some((m) => m.includes(' x ')));

  // Server-side Node files using Yahoo/external URLs must NOT trigger client CORS warnings
  const serverIssues = validateFrontendProjectIntegrity(
    [
      {
        path: 'server.js',
        content:
          'import http from "node:http";\nasync function pull() { const r = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/AAPL"); return r.json(); }',
      },
    ],
    ['server.js', 'package.json']
  );
  assert.equal(serverIssues.length, 0);
});

test('validateFrontendProjectIntegrity flags duplicated inline <script> decls and unbalanced <script> tags in a single HTML file', () => {
  // Regressione: index.html riscritto/appeso più volte produce `let`/`const` duplicati negli <script> inline
  // (SyntaxError) oppure JavaScript finito fuori dai tag. Va rilevato anche senza file .js separati.
  const dupInline = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content: [
          '<!DOCTYPE html><html><head></head><body><div id="root"></div>',
          '<script>',
          'let residents = [];',
          'let expensesData = [];',
          '</script>',
          '<script>',
          'let residents = [];',
          'let expensesData = [];',
          '</script>',
          '</body></html>',
        ].join('\n'),
      },
    ],
    ['index.html']
  );
  assert.ok(
    dupInline.some(
      (m) =>
        m.includes('Dichiarazione duplicata allo scope globale degli <script> inline') &&
        m.includes('residents')
    )
  );

  const unbalanced = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content: [
          '<!DOCTYPE html><html><head></head><body><div id="root"></div>',
          '<script>',
          'let residents = [];',
          '</body></html>',
        ].join('\n'),
      },
    ],
    ['index.html']
  );
  assert.ok(unbalanced.some((m) => m.includes('Tag <script> non bilanciati')));

  // Un singolo <script> inline ben formato non deve produrre falsi positivi
  const clean = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content: [
          '<!DOCTYPE html><html><head></head><body><div id="root"></div>',
          '<script>',
          'let residents = [];',
          'function render() { return residents.length; }',
          '</script>',
          '</body></html>',
        ].join('\n'),
      },
    ],
    ['index.html']
  );
  assert.deepEqual(clean, []);
});

test('validateFrontendProjectIntegrity flags unwired Vite entry, undeclared deps, and missing named exports', () => {
  const issues = validateFrontendProjectIntegrity(
    [
      {
        path: 'package.json',
        content: JSON.stringify({
          name: 'prova',
          type: 'module',
          scripts: { dev: 'vite', build: 'vite build' },
          dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1', idb: '^8.0.0' },
          devDependencies: { vite: '^6.2.0', '@vitejs/plugin-react': '^4.3.4' },
        }),
      },
      {
        path: 'vite.config.js',
        content: "import { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [] });",
      },
      // index.html statico: NON collega l'entry e non ha il nodo di mount
      {
        path: 'index.html',
        content: '<!DOCTYPE html><html><body><h1>Vecchia pagina statica</h1></body></html>',
      },
      {
        path: 'src/main.jsx',
        content:
          "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport App from './App.jsx';\nReactDOM.createRoot(document.getElementById('root')).render(<App />);",
      },
      { path: 'src/constants.js', content: "export const DB_NAME = 'db';\nexport const STORES = ['a'];\n" },
      {
        path: 'src/db.js',
        content: "import { openDB, DB_NAME, STORES } from './constants.js';\nexport default openDB;\n",
      },
      {
        path: 'src/Layout.jsx',
        content:
          "import React from 'react';\nimport { Link } from 'react-router-dom';\nexport default function Layout() { return <Link to='/'>Home</Link>; }",
      },
    ],
    ['package.json', 'vite.config.js', 'index.html', 'src/main.jsx', 'src/constants.js', 'src/db.js', 'src/Layout.jsx']
  );

  assert.ok(
    issues.some((m) => m.includes('Progetto con bundler Vite') && m.includes('script type="module"'))
  );
  assert.ok(issues.some((m) => m.includes('elemento di mount #root')));
  assert.ok(issues.some((m) => m.includes('Importa "react-router-dom"')));
  assert.ok(issues.some((m) => m.includes('Importa { openDB }') && m.includes('non esporta')));

  // Un progetto Vite correttamente collegato non deve produrre falsi positivi
  const clean = validateFrontendProjectIntegrity(
    [
      {
        path: 'package.json',
        content: JSON.stringify({
          dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1', 'react-router-dom': '^6.0.0' },
          devDependencies: { vite: '^6.2.0' },
        }),
      },
      {
        path: 'vite.config.js',
        content: "import { defineConfig } from 'vite';\nexport default defineConfig({});",
      },
      {
        path: 'index.html',
        content:
          '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
      },
      {
        path: 'src/main.jsx',
        content:
          "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport Layout from './Layout.jsx';\nReactDOM.createRoot(document.getElementById('root')).render(<Layout />);",
      },
      {
        path: 'src/Layout.jsx',
        content:
          "import { Link } from 'react-router-dom';\nexport default function Layout() { return <Link to='/'>Home</Link>; }",
      },
    ],
    ['package.json', 'vite.config.js', 'index.html', 'src/main.jsx', 'src/Layout.jsx']
  );
  assert.deepEqual(clean, []);
});

test('validateFrontendProjectIntegrity flags a legacy root app.js orphaned by a Vite src/ entry (no false positive on the real entry)', () => {
  const issues = validateFrontendProjectIntegrity(
    [
      {
        path: 'package.json',
        content: JSON.stringify({
          dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
          devDependencies: { vite: '^6.2.0', '@vitejs/plugin-react': '^4.3.4' },
        }),
      },
      { path: 'vite.config.js', content: "import { defineConfig } from 'vite';\nexport default defineConfig({});" },
      {
        path: 'index.html',
        content:
          '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
      },
      {
        path: 'src/main.jsx',
        content:
          "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport App from './App.jsx';\nReactDOM.createRoot(document.getElementById('root')).render(<App />);",
      },
      { path: 'src/App.jsx', content: "import React from 'react';\nexport default function App() { return <div>ok</div>; }" },
      // entry single-file legacy rimasto a root: JSX in .js + import relativi alla root
      { path: 'app.js', content: "const Card = ({ children }) => <div>{children}</div>;\n" },
    ],
    ['package.json', 'vite.config.js', 'index.html', 'src/main.jsx', 'src/App.jsx', 'app.js']
  );
  assert.ok(issues.some((m) => m.includes('Entry legacy orfano') && m.includes('app.js')));

  // Un progetto Vite con entry corretta non deve produrre falsi positivi sull'entry
  const clean = validateFrontendProjectIntegrity(
    [
      {
        path: 'package.json',
        content: JSON.stringify({
          dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
          devDependencies: { vite: '^6.2.0' },
        }),
      },
      { path: 'vite.config.js', content: "import { defineConfig } from 'vite';\nexport default defineConfig({});" },
      {
        path: 'index.html',
        content:
          '<!DOCTYPE html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
      },
      {
        path: 'src/main.jsx',
        content:
          "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nReactDOM.createRoot(document.getElementById('root')).render(<div />);",
      },
    ],
    ['package.json', 'vite.config.js', 'index.html', 'src/main.jsx']
  );
  assert.ok(!clean.some((m) => m.includes('Entry legacy orfano')));
});

test('findDuplicateTopLevelJsDeclarations flags duplicated function/async-function declarations and the missing-UI issue stays architecture-neutral', () => {
  // 3.11 — una `function`/`async function` duplicata allo scope principale è un SyntaxError
  // ("Identifier already declared") che il check deve intercettare (prima copriva solo const/let/class).
  const dupFn = validateFrontendProjectIntegrity(
    [
      {
        path: 'db.js',
        content: [
          'export async function getTotalSpeseMese(anno, mese) { return 0; }',
          'export function foo() { return 1; }',
          'export async function getTotalSpeseMese(anno, mese) { return 1; }',
        ].join('\n'),
      },
    ],
    ['db.js']
  );
  assert.ok(dupFn.some((m) => m.includes('Dichiarazione duplicata allo scope principale') && m.includes('getTotalSpeseMese')));

  // Nessun falso positivo: funzioni distinte non vengono segnalate
  const cleanFns = validateFrontendProjectIntegrity(
    [{ path: 'db.js', content: 'export function foo() { return 1; }\nexport function bar() { return 2; }' }],
    ['db.js']
  );
  assert.ok(!cleanFns.some((m) => m.includes('Dichiarazione duplicata')));

  // 3.12 — il messaggio di frontend mancante non deve più prescrivere un'architettura vanilla
  // "servita dal backend"
  const missingUi = validateFrontendProjectIntegrity(
    [{ path: 'server.py', content: 'x = 1\n' }],
    ['server.py'],
    { requireWebUi: true }
  );
  assert.ok(missingUi.some((m) => m.includes('manca il frontend UI')));
  assert.ok(!missingUi.some((m) => m.includes('serviti dal backend')));

  // Con una UI a componenti già presente, l'avviso di frontend mancante non deve scattare
  const withComponentUi = validateFrontendProjectIntegrity(
    [{ path: 'src/App.jsx', content: 'export default function App() { return null; }' }],
    ['src/App.jsx'],
    { requireWebUi: true }
  );
  assert.ok(!withComponentUi.some((m) => m.includes('manca il frontend UI')));
});

test('enforceGreenfieldWebAppPlan appends UI files when web app plan only produced backend and validateFrontendProjectIntegrity checks full-stack parity', () => {
  const backendOnlyPlan = {
    explanation: 'Backend Python per dati live.',
    files: [
      { path: 'requirements.txt', action: 'create', summary: 'Dipendenze' },
      { path: 'server.py', action: 'create', summary: 'API HTTP' },
    ],
    commands: [],
    commitMessage: 'feat: backend',
  };
  const completedPlan = enforceGreenfieldWebAppPlan(
    backendOnlyPlan,
    'crea una web app per analisi dati reali',
    []
  );
  assert.deepEqual(
    Array.from(completedPlan.files.map((f) => f.path)),
    ['requirements.txt', 'server.py', 'index.html', 'styles.css', 'app.js']
  );

  // Non tocca script CLI/non-web (nessun WEB_UI_INTENT_RE)
  const cliPlan = enforceGreenfieldWebAppPlan(
    backendOnlyPlan,
    'crea uno script python CLI per scaricare prezzi',
    []
  );
  assert.equal(cliPlan.files.length, 2);

  // buildAgentSingleFilePrompt propaga FULL PLAN ARCHITECTURE
  const stepPrompt = buildAgentSingleFilePrompt({
    userRequest: 'crea una web app',
    planSummary: 'create: server.py\ncreate: index.html',
    filePath: 'server.py',
    fileAction: 'create',
    fileSummary: 'Server HTTP',
    relatedFiles: [],
    language: 'it',
  });
  assert.ok(stepPrompt.includes('FULL PLAN ARCHITECTURE'));
  assert.ok(stepPrompt.includes('create: index.html'));

  // Rileva UI mancante, pin obsoleti, rotta '/' assente e endpoint /api/ non allineato
  const brokenFullStack = validateFrontendProjectIntegrity(
    [
      { path: 'requirements.txt', content: 'Flask==2.2.2\nyahoo_fin==0.8.0\nnumpy==1.21.5\n' },
      { path: 'server.py', content: '@app.route("/api/stock_price")\ndef p(): return {}\n' },
    ],
    ['requirements.txt', 'server.py'],
    { requireWebUi: true }
  );
  assert.ok(brokenFullStack.some((m) => m.includes('manca il frontend UI')));
  assert.ok(brokenFullStack.some((m) => m.includes('yahoo_fin')));
  assert.ok(brokenFullStack.some((m) => m.includes('Pin storici')));

  const mismatchedRoutes = validateFrontendProjectIntegrity(
    [
      { path: 'server.py', content: '@app.route("/api/quote")\ndef q(): return {}\n' },
      { path: 'index.html', content: '<!DOCTYPE html><html><body><div id="out"></div><script src="app.js"></script></body></html>' },
      { path: 'app.js', content: 'const el = document.getElementById("out"); async function go(){ const r = await fetch("/api/history?s=AAPL"); return r.json(); }' },
    ],
    ['server.py', 'index.html', 'app.js'],
    { requireWebUi: true }
  );
  assert.ok(mismatchedRoutes.some((m) => m.includes('non serve la UI HTML')));
  assert.ok(mismatchedRoutes.some((m) => m.includes('/api/history')));

  const cleanFullStack = validateFrontendProjectIntegrity(
    [
      { path: 'requirements.txt', content: 'flask\nyfinance\n' },
      {
        path: 'server.py',
        content:
          'app = Flask(__name__, static_folder=".", static_url_path="")\n@app.route("/")\ndef idx(): return send_from_directory(".", "index.html")\n@app.route("/api/quote")\ndef q(): return {}\n',
      },
      { path: 'index.html', content: '<!DOCTYPE html><html><body><div id="out"></div><script src="app.js"></script></body></html>' },
      { path: 'app.js', content: 'const el = document.getElementById("out"); async function go(){ const r = await fetch("/api/quote?s=AAPL"); return r.json(); }' },
    ],
    ['requirements.txt', 'server.py', 'index.html', 'app.js'],
    { requireWebUi: true }
  );
  assert.equal(cleanFullStack.length, 0);
});

test('compactExternalContextForStep preserves README features and integrity catches Flask/Canvas/orphan-TS mismatches', () => {
  const longGithubContext = [
    '=== CONTESTO WEB / DOCUMENTAZIONE / GITHUB (LETTO AUTOMATICAMENTE) ===',
    'Link 1: FinceptTerminal',
    'Repository: Fincept-Corporation/FinceptTerminal',
    '--- README ---\nFinceptTerminal is a financial terminal with watchlist, candlesticks, screener, and economic calendar.',
    'Repository Files (recursive):\n' + 'src/file.rs\n'.repeat(160),
    '--- Cargo.toml ---\n[package]\nname="fincept"\n',
  ].join('\n');

  const compacted = compactExternalContextForStep(longGithubContext, 2000);
  assert.ok(compacted && compacted.includes('FinceptTerminal is a financial terminal'));
  assert.ok(!compacted.includes('Cargo.toml'));
  assert.ok(extractRuntimesLine('Project: Demo\nAvailable runtimes: python3 3.13 (stdlib only)\n')?.includes('stdlib only'));

  const stepWithRuntime = buildAgentSingleFilePrompt({
    userRequest: 'crea una web app',
    runtimesSummary: 'Available runtimes: python3 3.13 (stdlib only)',
    filePath: 'server.py',
    fileAction: 'create',
    fileSummary: 'HTTP server',
    relatedFiles: [],
    language: 'it',
  });
  assert.ok(stepWithRuntime.includes('Available runtimes: python3 3.13 (stdlib only)'));

  const flaskAndCanvasIssues = validateFrontendProjectIntegrity(
    [
      {
        path: 'server.py',
        content: 'from flask import Flask, render_template\napp = Flask(__name__)\n@app.route("/")\ndef index(): return render_template("index.html")\n',
      },
      {
        path: 'index.html',
        content: '<!DOCTYPE html><html><body><canvas id="stock-chart"></canvas><script src="app.js"></script></body></html>',
      },
      {
        path: 'app.js',
        content: 'const c = document.getElementById("stock-chart"); new Chart(c, {});',
      },
      {
        path: 'src/main.ts',
        content: 'import express from "express"; const app = express(); app.listen(3000);',
      },
    ],
    ['server.py', 'index.html', 'app.js', 'src/main.ts'],
    { requireWebUi: true }
  );

  assert.ok(flaskAndCanvasIssues.some((m) => m.includes("render_template('index.html')")));
  assert.ok(flaskAndCanvasIssues.some((m) => m.includes('static_folder')));
  assert.ok(flaskAndCanvasIssues.some((m) => m.includes('new Chart')));
  assert.ok(flaskAndCanvasIssues.some((m) => m.includes('Backend Node/TS ridondante')));

  const blankCanvasIssues = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content: '<!DOCTYPE html><html><body><canvas id="stock-chart"></canvas><script src="app.js"></script></body></html>',
      },
      {
        path: 'app.js',
        content:
          'document.addEventListener("DOMContentLoaded", () => { const c = document.getElementById("stock-chart"); const panel = document.getElementById("stock-chart"); console.log(c, panel); });',
      },
    ],
    ['index.html', 'app.js']
  );
  assert.ok(blankCanvasIssues.some((m) => m.includes("getContext('2d')")));

  // Regression test: live external data + web app on empty folder must NEVER collide examplePath with index.html
  const clonePrompt =
    'crea una web app per il trading online che sia il clone di questa repository:\nhttps://github.com/Fincept-Corporation/FinceptTerminal con dati reali che possono essere recuperati da yahoo Finance';
  const emptyCtxWithPython = {
    projectRoot: '/Users/demo/Desktop/Prova',
    projectName: 'Prova',
    fileCount: 0,
    totalLines: 0,
    treeText: '.gitignore',
    recentCommits: [],
    mainFiles: [],
    promptContext: 'Project: Prova (0 files, 0 lines)\nAvailable runtimes: python3 3.13 (stdlib only)\nProject structure:\n.gitignore',
  };
  const renderedPlanPrompt = buildAgentPlanPrompt(clonePrompt, emptyCtxWithPython, 'it');
  assert.ok(renderedPlanPrompt.includes('"path": "server.py"'));
  assert.ok(!renderedPlanPrompt.includes('{ "path": "index.html", "action": "create", "summary": "<Backend HTTP server'));
  assert.ok(renderedPlanPrompt.includes('"path": "index.html"'));

  const wronglyDedupedPlan = {
    explanation: 'Creazione web app.',
    files: [
      {
        path: 'index.html',
        action: 'create',
        summary: 'Backend HTTP server Python utilizzando ThreadingHTTPServer e SimpleHTTPRequestHandler',
      },
      { path: 'styles.css', action: 'create', summary: 'CSS' },
      { path: 'app.js', action: 'create', summary: 'JS' },
    ],
    commands: [],
    commitMessage: 'feat: clone',
  };
  const repairedClonePlan = enforceGreenfieldWebAppPlan(wronglyDedupedPlan, clonePrompt, ['.gitignore']);
  assert.equal(repairedClonePlan.files[0].path, 'server.py');
  const htmlPlanItem = repairedClonePlan.files.find((f) => f.path === 'index.html');
  assert.ok(htmlPlanItem && htmlPlanItem.summary.includes('HTML'));

  // Empty placeholder sections must be caught unless dynamically populated by JS
  const stubSectionsIssues = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content: [
          '<!DOCTYPE html><html><body>',
          '<section id="dashboard"><h2>Dashboard</h2><!-- Content goes here --></section>',
          '<section id="markets"><h2>Markets</h2><!-- Content goes here --></section>',
          '<section id="portfolio"><h2>Portfolio</h2></section>',
          '<script src="app.js"></script></body></html>',
        ].join(''),
      },
      {
        path: 'app.js',
        content: 'document.addEventListener("DOMContentLoaded", () => { console.log("ready"); });',
      },
    ],
    ['index.html', 'app.js']
  );
  assert.ok(stubSectionsIssues.some((m) => m.includes('sezioni vuote o segnaposto')));

  const dynamicShellClean = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content: [
          '<!DOCTYPE html><html><body>',
          '<section id="dashboard"><h2>Dashboard</h2></section>',
          '<section id="markets"><h2>Markets</h2></section>',
          '<script src="app.js"></script></body></html>',
        ].join(''),
      },
      {
        path: 'app.js',
        content:
          'document.getElementById("dashboard").innerHTML = "<div>Active</div>"; document.getElementById("markets").innerHTML = "<div>Rows</div>";',
      },
    ],
    ['index.html', 'app.js']
  );
  assert.equal(dynamicShellClean.length, 0);

  // Lazy JS stubs, clearRect-only canvas, and unhandled data-tab links must be caught
  const lazyJsIssues = validateFrontendProjectIntegrity(
    [
      {
        path: 'index.html',
        content: [
          '<!DOCTYPE html><html><body><nav>',
          '<a href="#" data-tab="dashboard">Dashboard</a>',
          '<a href="#" data-tab="markets">Markets</a>',
          '<a href="#" data-tab="portfolio">Portfolio</a>',
          '<a href="#" data-tab="news">News</a>',
          '<a href="#" data-tab="screener">Screener</a>',
          '<a href="#" data-tab="economics">Economics</a>',
          '</nav><section id="kpi"></section><section id="dataTable"></section><canvas id="mainChart"></canvas><script src="app.js"></script></body></html>',
        ].join(''),
      },
      {
        path: 'app.js',
        content: [
          'document.addEventListener("DOMContentLoaded", () => {',
          '  const kpi = document.getElementById("kpi");',
          '  const dataTable = document.getElementById("dataTable");',
          '  const ctx = document.getElementById("mainChart").getContext("2d");',
          '  function renderView(id) {',
          '    ctx.clearRect(0, 0, 300, 150);',
          '    switch (id) {',
          '      case "dashboard": dataTable.innerHTML = "<table><tr><th>Column 1</th></tr><tr><td>Data 1</td></tr></table>"; break;',
          '      // Add more cases for other tabs',
          '      default: kpi.innerHTML = "<p>No data available.</p>";',
          '    }',
          '  }',
          '  renderView("dashboard");',
          '});',
        ].join('\n'),
      },
    ],
    ['index.html', 'app.js']
  );
  assert.ok(lazyJsIssues.some((m) => m.includes('disegna un grafico reale')));
  assert.ok(lazyJsIssues.some((m) => m.includes('placeholder/stub incompleti')));
  assert.ok(lazyJsIssues.some((m) => m.includes('non sono gestite in JS')));
});

test('pre-plan exploration keywords, ambiguity clarification trigger, and schema clarification parsing behave reliably', () => {
  const kws = extractSearchKeywordsForPrePlan(
    'Modifica AuthController.ts e fix login JWT su https://example.com'
  );
  assert.ok(kws.includes('AuthController.ts'));
  assert.ok(kws.includes('login'));
  assert.ok(kws.includes('JWT'));
  assert.ok(!kws.some((k) => k.includes('https')));

  const vague = detectAmbiguousAgentRequest('migliora il progetto', 5, 'it');
  assert.ok(vague && vague.options.length === 3);
  assert.equal(detectAmbiguousAgentRequest('migliora il progetto', 0, 'it'), null);
  assert.equal(
    detectAmbiguousAgentRequest('correggi SyntaxError in app.js', 5, 'it'),
    null
  );

  const clarifyPlan = parseAgentPlanResponse(
    '```json\n{"explanation":"Serve un dettaglio","files":[],"commands":[],"commitMessage":"chore: clarify","clarificationQuestion":"Quale DB preferisci?","clarificationOptions":["SQLite","PostgreSQL"]}\n```',
    'aggiungi persistenza'
  );
  assert.equal(clarifyPlan.files.length, 0);
  assert.equal(clarifyPlan.clarificationQuestion, 'Quale DB preferisci?');
  assert.deepEqual(Array.from(clarifyPlan.clarificationOptions || []), ['SQLite', 'PostgreSQL']);
});

test('Next.js/TypeScript plans avoid unwanted server.py injection and integrity catches broken TS/JSX/Next patterns', () => {
  const nextPlan = {
    explanation: 'Crea app Next.js 15 App Router con DataHub.',
    files: [
      { path: 'app/layout.tsx', action: 'create', summary: 'Root layout' },
      { path: 'app/page.tsx', action: 'create', summary: 'Dashboard page' },
      { path: 'app/api/datahub/route.ts', action: 'create', summary: 'Route handler' },
    ],
    commands: [],
    commitMessage: 'feat: nextjs app',
  };
  const repairedNextPlan = enforceGreenfieldWebAppPlan(
    nextPlan,
    'Genera una web application Next.js 15 (App Router) con dati reali',
    ['.gitignore']
  );
  assert.ok(!repairedNextPlan.files.some((f) => f.path === 'server.py'));
  assert.equal(repairedNextPlan.files[0].path, 'package.json');
  assert.equal(repairedNextPlan.files[1].path, 'tsconfig.json');

  const brokenNextIssues = validateFrontendProjectIntegrity(
    [
      {
        path: 'app/page.tsx',
        content: [
          "import React from 'react';",
          "import { useRouter } from 'next/router';",
          "import { Button } from 'shadcn/ui';",
          "import { useDataHub } from '../datahub/hub';",
          'export default function Page() { return <main><div>{/* Content goes here */}</div><footer>{/* Footer content */}</footer></main>; }',
        ].join('\n'),
      },
      {
        path: 'app/api/datahub/route.ts',
        content: [
          "import { NextRequest, NextResponse } from 'next/server';",
          "import { ServerAction } from 'next/server';",
          "import { NextRequest, NextResponse } from 'next/server';",
          'export const WebSocket = async () => NextResponse.json({});',
        ].join('\n'),
      },
    ],
    ['app/page.tsx', 'app/api/datahub/route.ts']
  );

  assert.ok(brokenNextIssues.some((m) => m.includes('package.json')));
  assert.ok(brokenNextIssues.some((m) => m.includes('tsconfig.json')));
  assert.ok(brokenNextIssues.some((m) => m.includes('next/router')));
  assert.ok(brokenNextIssues.some((m) => m.includes('shadcn/ui')));
  assert.ok(brokenNextIssues.some((m) => m.includes('Import locale inesistente')));
  assert.ok(brokenNextIssues.some((m) => m.includes('segnaposto JSX vuoti')));
  assert.ok(brokenNextIssues.some((m) => m.includes('Import duplicato allo stesso scope')));
  assert.ok(brokenNextIssues.some((m) => m.includes('ServerAction')));
  assert.ok(brokenNextIssues.some((m) => m.includes('WebSocket')));
});

test('resolveImportedModulePath picks the extension that matches the real stack (JSX project gets .jsx, not .ts)', () => {
  // `src/App.jsx` importa `./pages/Checkin` senza estensione in un progetto React JS:
  // il recovery deve creare `src/pages/Checkin.jsx`, non `Checkin.ts`.
  assert.equal(
    resolveImportedModulePath('src/pages/Checkin', 'src/App.jsx', [
      'package.json',
      'index.html',
      'src/main.jsx',
      'src/App.jsx',
    ]),
    'src/pages/Checkin.jsx'
  );

  // Stesso caso ma progetto React TypeScript (importer .tsx / tsconfig presente).
  assert.equal(
    resolveImportedModulePath('src/pages/Checkin', 'src/App.tsx', [
      'package.json',
      'tsconfig.json',
      'src/App.tsx',
    ]),
    'src/pages/Checkin.tsx'
  );

  // Modulo NON componente in progetto JS: `.js` (non `.ts`).
  assert.equal(
    resolveImportedModulePath('src/db', 'src/App.jsx', ['package.json', 'src/App.jsx']),
    'src/db.js'
  );

  // Se esiste già un file con lo stesso basename, vince quell'estensione.
  assert.equal(
    resolveImportedModulePath('src/pages/Checkin', 'src/App.jsx', [
      'src/App.jsx',
      'src/pages/Checkin.jsx',
    ]),
    'src/pages/Checkin.jsx'
  );

  // Path già con estensione: restituito invariato.
  assert.equal(
    resolveImportedModulePath('src/db.js', 'src/App.jsx', []),
    'src/db.js'
  );
});

test('detectElidedOrPlaceholderContent flags elision/placeholder writes but passes real code', () => {
  // Il caso reale del probe: un SYND_WRITE che riassume il file con un placeholder.
  assert.ok(
    detectElidedOrPlaceholderContent(
      [
        'use std::fs;',
        'use std::io::{Write, File};',
        'fn create_test_file() {}',
        '// ... resto del file invariato per mantenere il comportamento funzionale',
      ].join('\n')
    )
  );
  assert.ok(detectElidedOrPlaceholderContent('// ...existing code...'));
  assert.ok(detectElidedOrPlaceholderContent('/* ... */'));
  assert.ok(detectElidedOrPlaceholderContent('<!-- rest of the file unchanged -->'));
  assert.ok(detectElidedOrPlaceholderContent('[...]'));
  assert.ok(detectElidedOrPlaceholderContent('[remaining code]'));
  assert.ok(detectElidedOrPlaceholderContent('<omitted />'));

  // Codice reale: nessun falso positivo.
  assert.equal(detectElidedOrPlaceholderContent('const xs = [...arr];'), null);
  assert.equal(detectElidedOrPlaceholderContent('fn f() -> Result<(), E> { ... }'), null);
  assert.equal(
    detectElidedOrPlaceholderContent('// restituisce false se il valore è unchanged'),
    null
  );
  assert.equal(detectElidedOrPlaceholderContent('#[derive(Debug, Clone)]'), null);
  assert.equal(detectElidedOrPlaceholderContent('#!/usr/bin/env bash'), null);
  assert.equal(detectElidedOrPlaceholderContent('#![allow(dead_code)]'), null);
  assert.equal(
    detectElidedOrPlaceholderContent('let r = a..b;\nlet s = &v[1..3];'),
    null
  );
});

test('detectUnifiedDiffOrPatchText rejects a diff pasted as file content (Fix 3.41 A)', () => {
  // Caso reale del probe: l'agente ha "scritto" test/stats.test.ts incollando la patch.
  const diffBody = [
    '--- test/stats.test.ts',
    '+++ test/stats.test.ts',
    '@@ -1,4 +1,5 @@',
    ' import { describe, test, expect } from "node:test";',
    '+import { median } from "../src/stats";',
  ].join('\n');
  assert.ok(detectUnifiedDiffOrPatchText(diffBody));

  const gitDiff = [
    'diff --git a/src/format.ts b/src/format.ts',
    '--- a/src/format.ts',
    '+++ b/src/format.ts',
    '@@ -10,3 +10,3 @@',
    '-export function percent(a: number, b: number): number {',
    '+export function percent(a: number, b: number): string {',
  ].join('\n');
  assert.ok(detectUnifiedDiffOrPatchText(gitDiff));

  // Codice reale: nessun falso positivo.
  assert.equal(
    detectUnifiedDiffOrPatchText('export const median = (v: number[]) => v[0] ?? 0;'),
    null
  );
  // Solo `---`/`+++` senza header di hunk non basta (es. front-matter o commenti).
  assert.equal(detectUnifiedDiffOrPatchText('---\ntitle: x\n---\nconst a = 1;'), null);
});

test('detectInvalidAgentFileContent rejects diff bodies and invalid JSON manifests (Fix 3.41 A+B)', () => {
  // (A) Diff incollato come contenuto di un file sorgente.
  assert.ok(
    detectInvalidAgentFileContent(
      'test/stats.test.ts',
      '--- test/stats.test.ts\n+++ test/stats.test.ts\n@@ -1,4 +1,5 @@\n-const a = 1;\n+const a = 2;'
    )
  );

  // (B) `edit_file` su package.json con chiavi duplicate + virgola mancante → JSON invalido.
  const brokenPackageJson = [
    '{',
    '  "name": "probe-lib-ts",',
    '  "scripts": {',
    '    "build": "tsc"',
    '    "build": "tsc && vite build",',
    '    "test": "node --test"',
    '  }',
    '}',
  ].join('\n');
  assert.ok(detectInvalidAgentFileContent('package.json', brokenPackageJson));
  assert.ok(detectInvalidAgentFileContent('package.json', ''));
  assert.equal(detectInvalidAgentFileContent('sub/package.json', brokenPackageJson) !== null, true);

  // Manifest valido e sorgente valido: nessun rifiuto.
  assert.equal(
    detectInvalidAgentFileContent(
      'package.json',
      '{\n  "name": "probe-lib-ts",\n  "scripts": { "test": "node --test" }\n}'
    ),
    null
  );
  assert.equal(
    detectInvalidAgentFileContent(
      'src/stats.ts',
      'export function median(values: number[]): number {\n  const sorted = [...values].sort((a, b) => a - b);\n  return sorted[Math.floor(sorted.length / 2)];\n}'
    ),
    null
  );
});

test('detectTestContractViolation protects the existing test runner/framework (Fix 3.42)', () => {
  // (C) Caso reale del probe: il `test` script passa da node built-in a vitest.
  const baselinePkg =
    '{\n  "scripts": { "build": "tsc", "test": "tsc && node --test dist/test/*.test.js" }\n}';
  const vitestPkg = '{\n  "scripts": { "build": "tsc", "test": "vitest" }\n}';
  assert.ok(detectTestContractViolation('package.json', baselinePkg, vitestPkg));

  // Stesso runner (aggiunta di argomenti/flag): nessun rifiuto.
  assert.equal(
    detectTestContractViolation(
      'package.json',
      vitestPkg,
      '{\n  "scripts": { "test": "vitest run --reporter=dot" }\n}'
    ),
    null
  );
  // Script `test` assente in uno dei due lati: nessun rifiuto.
  assert.equal(
    detectTestContractViolation('package.json', '{\n  "name": "x"\n}', vitestPkg),
    null
  );

  // Anti-mutazione-API: il test passa da node:test a vitest per adattarsi al codice mutato.
  const baselineTest = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\n';
  const vitestTest = 'import { describe, it, expect } from "vitest";\n';
  assert.ok(detectTestContractViolation('test/stats.test.ts', baselineTest, vitestTest));
  assert.ok(detectTestContractViolation('tests/format.test.ts', baselineTest, vitestTest));

  // Refactor che MANTIENE il framework: nessun rifiuto.
  assert.equal(
    detectTestContractViolation(
      'test/stats.test.ts',
      baselineTest,
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\n\ntest("median", () => {\n  assert.equal(1, 1);\n});\n'
    ),
    null
  );
  // File non di test e file nuovo (nessuna baseline) che IMPORTA un framework: nessun rifiuto.
  assert.equal(detectTestContractViolation('src/stats.ts', 'export const a = 1;', 'export const a = 2;'), null);
  assert.equal(detectTestContractViolation('test/new.test.ts', '', vitestTest), null);

  // Fix 3.50: file di test NUOVO con globali di framework NON importati ⇒ rifiuto (non compila).
  const bareJest =
    'describe("splitEvenly", () => {\n  it("somma -100", () => {\n    expect(1).toBe(1);\n  });\n});\n';
  assert.ok(detectTestContractViolation('test/split.regression.test.ts', '', bareJest));
  assert.ok(detectTestContractViolation('tests/new.spec.ts', '', bareJest));
  // File NUOVO che IMPORTA il runner del progetto ⇒ nessun rifiuto.
  assert.equal(
    detectTestContractViolation(
      'test/new.test.ts',
      '',
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\n\ntest("x", () => { assert.equal(1, 1); });\n'
    ),
    null
  );
  // File NUOVO non di test (o non JS/TS) ⇒ nessun rifiuto.
  assert.equal(detectTestContractViolation('src/foo.ts', '', bareJest), null);
});

test('detectUnrequestedDependencyAddition blocks pulling in new deps for a plain fix request (Fix 3.43 F)', () => {
  // Caso reale del probe: richiesta "correggi la build rossa ...", il modello aggiunge `eslint`.
  const baselinePkg =
    '{\n  "devDependencies": { "@types/node": "^22.0.0", "typescript": "^5.5.0" }\n}';
  const eslintPkg =
    '{\n  "devDependencies": { "@types/node": "^22.0.0", "typescript": "^5.5.0", "eslint": "^9.14.0" }\n}';
  const fixRequest = 'correggi la build rossa e fai passare i test';
  assert.ok(
    detectUnrequestedDependencyAddition('package.json', baselinePkg, eslintPkg, fixRequest)
  );

  // Nessuna nuova dipendenza (stesso set): nessun rifiuto.
  assert.equal(
    detectUnrequestedDependencyAddition(
      'package.json',
      baselinePkg,
      '{\n  "devDependencies": { "typescript": "^5.5.0", "@types/node": "^22.0.0" }\n}',
      fixRequest
    ),
    null
  );

  // La richiesta menziona esplicitamente il pacchetto (o chiede di installare): ammesso.
  assert.equal(
    detectUnrequestedDependencyAddition('package.json', baselinePkg, eslintPkg, 'aggiungi eslint al progetto'),
    null
  );
  assert.equal(
    detectUnrequestedDependencyAddition(
      'package.json',
      '{\n  "dependencies": {}\n}',
      '{\n  "dependencies": { "axios": "^1.7.0" }\n}',
      'aggiungi la dipendenza axios per le chiamate HTTP'
    ),
    null
  );

  // File nuovo (nessuna baseline) e file non package.json: nessun rifiuto.
  assert.equal(detectUnrequestedDependencyAddition('package.json', '', eslintPkg, fixRequest), null);
  assert.equal(
    detectUnrequestedDependencyAddition('src/format.ts', 'a', 'b', fixRequest),
    null
  );
});

test('detectPublicApiSignatureMutation blocks changing an exported return type to silence the compiler (Fix 3.44)', () => {
  const fixRequest = 'correggi la build rossa e fai passare i test';
  const before = [
    'export function percent(value: number, total: number): number {',
    '  if (total === 0) return 0;',
    '  const pct = (value / total) * 100;',
    '  return pct.toFixed(1);',
    '}',
  ].join('\n');
  // Caso reale del probe: `: number` → `: string` per far tacere il TS2322.
  const mutated = [
    'export function percent(value: number, total: number): string {',
    '  if (total === 0) return "0";',
    '  const pct = (value / total) * 100;',
    '  return `${pct.toFixed(1)}`;',
    '}',
  ].join('\n');
  assert.ok(detectPublicApiSignatureMutation('src/format.ts', before, mutated, fixRequest));

  // Fix corretto: stessa firma (`: number`), cambia solo il valore di ritorno → nessun rifiuto.
  const valueFix = [
    'export function percent(value: number, total: number): number {',
    '  if (total === 0) return 0;',
    '  const pct = (value / total) * 100;',
    '  return parseFloat(pct.toFixed(1));',
    '}',
  ].join('\n');
  assert.equal(
    detectPublicApiSignatureMutation('src/format.ts', before, valueFix, fixRequest),
    null
  );

  // Allargamento dei tipi dei parametri → rifiutato.
  const widenedParams = before.replace(
    'value: number, total: number',
    'value: string | number, total: string | number'
  );
  assert.ok(detectPublicApiSignatureMutation('src/format.ts', before, widenedParams, fixRequest));

  // Richiesta esplicita di cambio firma/API (o che menziona la funzione): ammesso.
  assert.equal(
    detectPublicApiSignatureMutation('src/format.ts', before, mutated, 'cambia la firma di percent in string'),
    null
  );
  assert.equal(
    detectPublicApiSignatureMutation('src/format.ts', before, mutated, 'refactor the API of percent'),
    null
  );

  // File di test (la specifica), file nuovo: nessun rifiuto.
  assert.equal(
    detectPublicApiSignatureMutation('test/format.test.ts', before, mutated, fixRequest),
    null
  );
  assert.equal(detectPublicApiSignatureMutation('src/format.ts', '', mutated, fixRequest), null);

  // Firma multi-riga con la stessa semantica: nessun falso positivo.
  const multiline = [
    'export function percent(',
    '  value: number,',
    '  total: number',
    '): number {',
    '  const pct = (value / total) * 100;',
    '  return parseFloat(pct.toFixed(1));',
    '}',
  ].join('\n');
  assert.equal(detectPublicApiSignatureMutation('src/format.ts', before, multiline, fixRequest), null);
});

test('detectSymptomMaskingInBugFix blocks rejecting the reported-valid input instead of fixing the calculation (Fix 3.47)', () => {
  // Richiesta reale del probe (classe 5): un RISULTATO errato sugli importi negativi.
  const bugReport =
    'La funzione di ripartizione degli importi sbaglia sui valori negativi: dividendo un ' +
    'rimborso di -1,00 € tra 3 persone, le tre quote sommano a -0,99 € invece di -1,00 €. ' +
    'Correggi la causa: la somma delle quote deve sempre coincidere con l’importo di partenza.';

  const before = [
    'export function splitEvenly(total: number, parts: number): number[] {',
    '  if (!Number.isInteger(parts) || parts <= 0) {',
    '    throw new RangeError("parts must be a positive integer");',
    '  }',
    '  const base = Math.trunc(total / parts);',
    '  const result: number[] = new Array(parts).fill(base);',
    '  let remainder = total - base * parts;',
    '  for (let i = 0; remainder > 0 && i < parts; i += 1, remainder -= 1) {',
    '    result[i] += 1;',
    '  }',
    '  return result;',
    '}',
  ].join('\n');

  // "Fix" mascherante osservato: rifiuta l'input negativo invece di correggere il calcolo.
  const masked = [
    'export function splitEvenly(total: number, parts: number): number[] {',
    '  if (total < 0) {',
    '    throw new RangeError("total must not be negative");',
    '  }',
    '  if (!Number.isInteger(parts) || parts <= 0) {',
    '    throw new RangeError("parts must be a positive integer");',
    '  }',
    '  const base = Math.trunc(total / parts);',
    '  const result: number[] = new Array(parts).fill(base);',
    '  let remainder = total - base * parts;',
    '  for (let i = 0; remainder > 0 && i < parts; i += 1, remainder -= 1) {',
    '    result[i] += 1;',
    '  }',
    '  return result;',
    '}',
  ].join('\n');
  assert.ok(detectSymptomMaskingInBugFix('src/split.ts', before, masked, bugReport));

  // Fix corretto: distribuisce anche il residuo negativo, senza aggiungere guard → nessun rifiuto.
  const correct = [
    'export function splitEvenly(total: number, parts: number): number[] {',
    '  if (!Number.isInteger(parts) || parts <= 0) {',
    '    throw new RangeError("parts must be a positive integer");',
    '  }',
    '  const base = Math.trunc(total / parts);',
    '  const result: number[] = new Array(parts).fill(base);',
    '  let remainder = total - base * parts;',
    '  const step = remainder > 0 ? 1 : -1;',
    '  for (let i = 0; remainder !== 0 && i < parts; i += 1, remainder -= step) {',
    '    result[i] += step;',
    '  }',
    '  return result;',
    '}',
  ].join('\n');
  assert.equal(detectSymptomMaskingInBugFix('src/split.ts', before, correct, bugReport), null);

  // Richiesta che chiede ESPLICITAMENTE di rifiutare/validare l'input: il guard è lecito.
  const validationRequest =
    'Aggiungi una validazione: rifiuta con un throw gli importi negativi non validi.';
  assert.equal(
    detectSymptomMaskingInBugFix('src/split.ts', before, masked, validationRequest),
    null
  );

  // File di test (la specifica), file nuovo, non-modulo: nessun rifiuto.
  assert.equal(detectSymptomMaskingInBugFix('test/split.test.ts', before, masked, bugReport), null);
  assert.equal(detectSymptomMaskingInBugFix('src/split.ts', '', masked, bugReport), null);
  assert.equal(detectSymptomMaskingInBugFix('package.json', before, masked, bugReport), null);

  // Richiesta non di bug-fix (feature nuova): non attiva la guardia.
  assert.equal(
    detectSymptomMaskingInBugFix('src/split.ts', before, masked, 'aggiungi una nuova funzione di split'),
    null
  );

  // Helper di supporto (Fix 3.47, usati anche dal presidio "regression test" della classe 5).
  assert.equal(isBugFixRequest(bugReport), true);
  assert.equal(isBugFixRequest('crea una nuova landing page'), false);
  assert.equal(isTestFilePath('test/split.test.ts'), true);
  assert.equal(isTestFilePath('src/__tests__/x.ts'), true);
  assert.equal(isTestFilePath('src/split.ts'), false);
});









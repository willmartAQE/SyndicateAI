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
  extractStreamingWritePreview,
  reviewStaticContent,
  validateFrontendProjectIntegrity,
  sanitizeAgentCommands,
  enforceGreenfieldWebAppPlan,
  inferMonacoLanguage,
} = loadTsModule('utils/agentActions.ts');
const {
  buildCrossFileContractNotes,
  buildAgentSingleFilePrompt,
  isGreenfieldWebAppRequest,
  buildAgentPlanPrompt,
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

test('buildHtmlContractNotes and buildAgentSingleFilePrompt propagate real DOM IDs and prefer full writes under 6KB', () => {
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
  assert.ok(single.includes('Start IMMEDIATELY with `<<<SYND_WRITE path="app.js">>>`'));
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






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
  });
  moduleCache.set(relPathFromSrc, mod.exports);
  return mod.exports;
}

const {
  buildTaskProfilePrompt,
  isTaskProfileEnabled,
  parseTaskProfile,
  profileToLegacyPlan,
  validatePlanAgainstProfile,
} = loadTsModule('utils/taskProfile.ts');
const { TASK_PROFILE_JSON_SCHEMA } = loadTsModule('utils/structuredSchemas.ts');
const { normalizeDeliverableKind, getCapability } = loadTsModule(
  'utils/deliverableCapabilities.ts'
);

const EMPTY_CONTEXT = {
  projectRoot: '/tmp/repo',
  projectName: 'repo',
  fileCount: 0,
  totalLines: 0,
  treeText: '',
  mainFiles: [],
  recentCommits: [],
  recentLogTail: null,
  logLinesCount: 0,
  promptContext: 'Available runtimes: node 20',
};

const BOOK_PDF_PROFILE_JSON = JSON.stringify({
  goal: 'Write a book about budgeting and export it as a PDF',
  deliverable: {
    kind: 'book_pdf',
    primaryArtifact: 'book.pdf',
    format: 'PDF',
    description: 'Un libro multi-capitolo esportato in PDF.',
  },
  strategy: {
    approach: 'Markdown chapters + build script',
    toolchain: ['markdown', 'python3'],
    rationale: 'Simple and reproducible',
  },
  environment: {
    runtimes: ['python3'],
    packages: ['reportlab'],
    installRequired: false,
    fallbackPlan: 'Use plain text render',
  },
  plan: [
    {
      id: '1',
      step: 'Write chapters',
      files: [
        { path: 'chapters/01_intro.md', action: 'create', summary: 'Intro' },
        { path: 'chapters/01_intro.md', action: 'create', summary: 'duplicate to be deduped' },
        { path: 'outline.md', action: 'reference', summary: 'reference only' },
      ],
      commands: [],
      dependsOn: [],
      verify: 'chapters exist',
    },
    {
      id: '2',
      step: 'Build pdf',
      files: [{ path: 'build_pdf.py', action: 'create', summary: 'builder' }],
      commands: ['python3 build_pdf.py', 'git add book.pdf'],
      dependsOn: ['1'],
      verify: 'book.pdf exists',
    },
  ],
  successCriteria: ['book.pdf exists and is non-empty'],
  unknowns: [],
  commitMessage: 'feat(book): add budgeting book',
});

test('TASK_PROFILE_JSON_SCHEMA declares the extended task-profile contract', () => {
  assert.equal(TASK_PROFILE_JSON_SCHEMA.type, 'object');
  assert.deepEqual(
    Array.from(TASK_PROFILE_JSON_SCHEMA.required),
    ['goal', 'deliverable', 'strategy', 'environment', 'plan', 'successCriteria', 'commitMessage']
  );
  const kindEnum = TASK_PROFILE_JSON_SCHEMA.properties.deliverable.properties.kind.enum;
  assert.ok(kindEnum.includes('spreadsheet'));
  assert.ok(kindEnum.includes('book_pdf'));
  assert.ok(kindEnum.includes('web_app'));
});

test('isTaskProfileEnabled defaults to false without throwing in a non-browser env', () => {
  assert.equal(isTaskProfileEnabled(), false);
});

test('buildTaskProfilePrompt asks the model to declare deliverable, environment and success criteria', () => {
  const prompt = buildTaskProfilePrompt('Crea un foglio di calcolo delle spese', EMPTY_CONTEXT, 'it');
  assert.ok(prompt.includes('USER REQUEST: Crea un foglio di calcolo delle spese'));
  assert.ok(prompt.includes('=== ENVIRONMENT PROBE (FACTS, NOT GUESSES) ==='));
  assert.ok(prompt.includes('Available runtimes: node 20'));
  assert.ok(prompt.includes('spreadsheet'));
  assert.ok(!/AUTONOMOUS ARCHITECTURAL REASONING/.test(prompt));
});

test('parseTaskProfile parses a valid fenced profile and normalizes the kind', () => {
  const raw = ['Sure!', '```json', BOOK_PDF_PROFILE_JSON, '```'].join('\n');
  const profile = parseTaskProfile(raw);
  assert.ok(profile);
  assert.equal(profile.deliverable.kind, 'book_pdf');
  assert.equal(profile.deliverable.primaryArtifact, 'book.pdf');
  assert.equal(profile.environment.installRequired, false);
  assert.deepEqual(Array.from(profile.successCriteria), ['book.pdf exists and is non-empty']);
  assert.equal(profile.plan.length, 2);
});

test('parseTaskProfile returns null for non-profile output (triggers legacy fallback)', () => {
  assert.equal(parseTaskProfile('Just a plain answer with no JSON.'), null);
  assert.equal(parseTaskProfile('```json\n{ "explanation": "x", "files": [] }\n```'), null);
});

test('profileToLegacyPlan flattens files, drops references, dedupes and strips git commands', () => {
  const profile = parseTaskProfile(BOOK_PDF_PROFILE_JSON);
  const legacy = profileToLegacyPlan(profile, 'fallback');
  const paths = Array.from(legacy.files).map((f) => f.path);
  assert.deepEqual(paths, ['chapters/01_intro.md', 'build_pdf.py']);
  assert.ok(!paths.includes('outline.md'));
  assert.deepEqual(Array.from(legacy.commands), ['python3 build_pdf.py']);
  assert.equal(legacy.explanation, 'Un libro multi-capitolo esportato in PDF.');
  assert.equal(legacy.clarificationQuestion, null);
});

test('validatePlanAgainstProfile flags duplicates and .git without injecting files', () => {
  const dupProfile = {
    goal: 'g',
    deliverable: {
      kind: 'web_app',
      primaryArtifact: 'index.html',
      format: 'html',
      description: 'd',
    },
    strategy: { approach: 'a', toolchain: [], rationale: 'r' },
    environment: { runtimes: [], packages: [], installRequired: false, fallbackPlan: 'f' },
    plan: [
      {
        id: '1',
        step: 'ui',
        files: [{ path: 'index.html', action: 'create', summary: 'ui' }],
        commands: [],
        dependsOn: [],
        verify: '',
      },
      {
        id: '2',
        step: 'dup',
        files: [{ path: 'index.html', action: 'modify', summary: 'again' }],
        commands: [],
        dependsOn: [],
        verify: '',
      },
    ],
    successCriteria: [],
    unknowns: [],
    commitMessage: 'x',
  };
  const dupResult = validatePlanAgainstProfile(dupProfile, []);
  assert.equal(dupResult.ok, false);
  assert.ok(dupResult.issues.some((i) => /duplicate/i.test(i)));

  const dirty = {
    ...dupProfile,
    plan: [
      {
        id: '1',
        step: 'bad',
        files: [{ path: '.git/config', action: 'modify', summary: 'nope' }],
        commands: [],
        dependsOn: [],
        verify: '',
      },
    ],
  };
  const dirtyResult = validatePlanAgainstProfile(dirty, []);
  assert.equal(dirtyResult.ok, false);
  assert.ok(dirtyResult.issues.some((i) => /\.git/.test(i)));
  // Non injection: la validazione non modifica il numero di file del piano.
  assert.equal(dirty.plan[0].files.length, 1);
});

test('validatePlanAgainstProfile accepts a clean plan', () => {
  const clean = {
    goal: 'g',
    deliverable: { kind: 'web_app', primaryArtifact: 'index.html', format: 'html', description: 'd' },
    strategy: { approach: 'a', toolchain: [], rationale: 'r' },
    environment: { runtimes: [], packages: [], installRequired: false, fallbackPlan: 'f' },
    plan: [
      {
        id: '1',
        step: 's',
        files: [
          { path: 'index.html', action: 'create', summary: 'ui' },
          { path: 'app.js', action: 'create', summary: 'logic' },
        ],
        commands: ['npm run build'],
        dependsOn: [],
        verify: 'v',
      },
    ],
    successCriteria: ['build passes'],
    unknowns: [],
    commitMessage: 'feat: web',
  };
  const result = validatePlanAgainstProfile(clean, []);
  assert.equal(result.ok, true);
  assert.equal(result.issues.length, 0);
});

test('normalizeDeliverableKind coerces unknown values to "other" and keeps valid ones', () => {
  assert.equal(normalizeDeliverableKind('Spreadsheet'), 'spreadsheet');
  assert.equal(normalizeDeliverableKind('book-pdf'), 'book_pdf');
  assert.equal(normalizeDeliverableKind('something-weird'), 'other');
  assert.equal(normalizeDeliverableKind(undefined), 'other');
});

test('getCapability exposes verification recipes per deliverable kind', () => {
  const book = getCapability('book_pdf');
  assert.ok(book.scaffoldHints.length > 0);
  assert.equal(book.verification.artifactChecks[0].path, 'book.pdf');
  assert.equal(book.verification.artifactChecks[0].headerMagic, '%PDF');
  assert.equal(getCapability('unknown-kind').kind, 'other');
});

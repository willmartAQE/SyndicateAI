import type {
  AgentChatMessage,
  AgentTddMilestone,
  CpuValidationIssue,
  Language,
} from '../types';
import { isBugFixRequest, isTestFilePath } from './agentActions';
import { normalizePlanPath } from './planOrchestrator';

/**
 * Fase 4 (Pilastro 4) — Pipeline TDD `Red-Before-Fix` a 2 Stadi con Test Congelato.
 *
 * Trasforma il bug-fixing su repository con test runner in un flusso di garanzia della qualita':
 * - Stadio 1 (`🔴`): genera/aggiorna SOLO il file di test sul codice sorgente INTATTO (pre-fix),
 *   verificando che il test compili pulito e che la suite risulti ROSSA (`red_confirmed`).
 * - Stadio 2 (`🟢`): congela il file di test in sola lettura (`checkLockedTestWriteViolation`)
 *   e lascia modificare all'agente SOLO i moduli sorgente finche' la suite diventa VERDE.
 */

const SOURCE_CODE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|rs|py|go)$/i;

const COMPILE_OR_SYNTAX_TOOL_RE =
  /^(?:tsc(?:\s+--noEmit)?|cargo\s+check|ts-syntax-check|ts-balance-check|node\s+--check|js-balance-check|json-parse|py_compile|php\s+-l|fs-read|html-script-check|html-script-balance)$/i;

const COMPILE_ERROR_IN_TEST_OUTPUT_RE =
  /(?:error\s+TS\d+:|error\[E\d+\]:|could not compile\s+`|could not find\s+`Cargo\.toml`|failed to parse manifest|command not found|Command timed out|timed out after|ReferenceError:\s+(?:describe|it|test|expect|beforeEach|afterEach)\s+is not defined|SyntaxError:|Cannot find module\s+['"]|ERR_MODULE_NOT_FOUND|non trovato nel PATH)/i;

function hasValidNpmTestScript(packageJsonContent: string | null | undefined): boolean {
  if (!packageJsonContent) return false;
  try {
    const parsed = JSON.parse(packageJsonContent) as {
      scripts?: Record<string, unknown>;
    };
    const testScript =
      typeof parsed?.scripts?.test === 'string' ? parsed.scripts.test.trim() : '';
    return Boolean(testScript) && !testScript.toLowerCase().includes('no test specified');
  } catch {
    return false;
  }
}

export function shouldActivateTwoStageTdd(params: {
  userRequest: string;
  planReadOnly: boolean;
  isPdfAssemblyTask: boolean;
  plannedFiles?: Array<{ path: string; action: string }>;
  existingFilePaths: string[];
  packageJsonContent?: string | null;
}): boolean {
  if (params.planReadOnly || params.isPdfAssemblyTask) {
    return false;
  }
  if (!isBugFixRequest(params.userRequest)) {
    return false;
  }

  const normExisting = params.existingFilePaths.map((p) => normalizePlanPath(p));
  const existingSet = new Set(normExisting);

  const hasCargoRunner = existingSet.has('Cargo.toml');
  const hasNodeRunner =
    existingSet.has('package.json') && hasValidNpmTestScript(params.packageJsonContent);

  if (!hasCargoRunner && !hasNodeRunner) {
    return false;
  }

  // Richiediamo che il progetto abbia almeno un modulo sorgente esistente toccato (o presente)
  const planned = params.plannedFiles || [];
  if (planned.length > 0) {
    const touchesExistingSource = planned.some((f) => {
      const np = normalizePlanPath(f.path);
      return (
        f.action !== 'delete' &&
        !isTestFilePath(np) &&
        SOURCE_CODE_EXT_RE.test(np) &&
        existingSet.has(np)
      );
    });
    if (!touchesExistingSource) {
      return false;
    }
  } else {
    const anySource = normExisting.some(
      (p) => !isTestFilePath(p) && SOURCE_CODE_EXT_RE.test(p)
    );
    if (!anySource) return false;
  }

  return true;
}

function extractStemLower(normPath: string): string {
  const base = normPath.split('/').pop() || normPath;
  return base
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/\.(?:test|spec|regression)$/i, '')
    .replace(/^test_/i, '')
    .toLowerCase();
}

export function deriveRegressionTestTargetPath(params: {
  plannedFiles: Array<{ path: string; action: string }>;
  existingFilePaths: string[];
}): string | null {
  const plannedTests = params.plannedFiles.filter(
    (f) => f.action !== 'delete' && isTestFilePath(f.path)
  );
  if (plannedTests.length > 0) {
    return normalizePlanPath(plannedTests[0].path);
  }

  const normExisting = params.existingFilePaths.map((p) => normalizePlanPath(p));
  const existingTests = normExisting.filter((p) => isTestFilePath(p));

  const primarySource = params.plannedFiles.find(
    (f) => f.action !== 'delete' && !isTestFilePath(f.path) && SOURCE_CODE_EXT_RE.test(f.path)
  );
  if (!primarySource) {
    return existingTests[0] || null;
  }

  const srcNorm = normalizePlanPath(primarySource.path);
  const srcStem = extractStemLower(srcNorm);
  const srcDir = srcNorm.includes('/') ? srcNorm.slice(0, srcNorm.lastIndexOf('/')) : '';
  const srcExtMatch = srcNorm.match(/(\.[a-z0-9]+)$/i);
  const srcExt = srcExtMatch ? srcExtMatch[1] : '.ts';

  // 1) Esiste gia' un file di test compagno con lo stesso stem (es. test/split.test.ts per src/split.ts)?
  const companion = existingTests.find((tp) => extractStemLower(tp) === srcStem);
  if (companion) {
    return companion;
  }

  // 2) Deduci directory ed estensione dai file di test esistenti del progetto
  if (existingTests.length > 0) {
    const sample = existingTests[0];
    const sampleExtMatch = sample.match(/(\.(?:test|spec)\.[a-z0-9]+)$/i);
    const testSuffix = sampleExtMatch ? sampleExtMatch[1] : `.test${srcExt}`;

    const sameDirTests = existingTests.find((tp) =>
      srcDir ? tp.startsWith(`${srcDir}/__tests__/`) : tp.startsWith('__tests__/')
    );
    if (sameDirTests) {
      const prefix = srcDir ? `${srcDir}/__tests__` : '__tests__';
      return `${prefix}/${srcStem}${testSuffix}`;
    }

    const sampleDir = sample.includes('/') ? sample.slice(0, sample.lastIndexOf('/')) : '';
    if (sampleDir === 'tests' && /\.rs$/i.test(srcNorm)) {
      return sample;
    }
    return sampleDir ? `${sampleDir}/${srcStem}${testSuffix}` : `${srcStem}${testSuffix}`;
  }

  // 3) Fallback standard per linguaggio
  if (/\.rs$/i.test(srcNorm)) {
    return 'tests/regression_fix.rs';
  }
  return `test/${srcStem}.test${srcExt}`;
}

export function checkLockedTestWriteViolation(
  filePath: string,
  lockedTestPaths: ReadonlySet<string>
): string | null {
  if (!lockedTestPaths || lockedTestPaths.size === 0) return null;
  const norm = normalizePlanPath(filePath);
  for (const locked of lockedTestPaths) {
    if (normalizePlanPath(locked) === norm) {
      return `Write to "${norm}" blocked: this regression test reproduced the bug in Stage 1 and is locked read-only during Stage 2. Fix the SOURCE module under test instead of modifying the test.`;
    }
  }
  return null;
}

export type StageOneTestClassification =
  | 'red_confirmed'
  | 'compile_or_syntax_error'
  | 'false_green';

export function classifyStageOneTestRun(validation: {
  success: boolean;
  issues: Array<Pick<CpuValidationIssue, 'file' | 'tool' | 'message'>>;
}): StageOneTestClassification {
  if (validation.success || validation.issues.length === 0) {
    return 'false_green';
  }

  const hasCompileOrSyntaxError = validation.issues.some(
    (iss) =>
      COMPILE_OR_SYNTAX_TOOL_RE.test(String(iss.tool || '').trim()) ||
      COMPILE_ERROR_IN_TEST_OUTPUT_RE.test(String(iss.message || ''))
  );
  if (hasCompileOrSyntaxError) {
    return 'compile_or_syntax_error';
  }

  return 'red_confirmed';
}

export function buildStageOneRedTestPrompt(params: {
  userRequest: string;
  testFilePath: string;
  existingTestContent?: string;
  sourceFiles: Array<{ path: string; currentContent?: string }>;
  previousStageError?: string;
  language: Language;
}): string {
  const isEn = params.language === 'en';
  const sourceContext = params.sourceFiles
    .slice(0, 3)
    .map(
      (sf) =>
        `--- READ-ONLY SOURCE UNDER TEST: ${sf.path} ---\n${(sf.currentContent || '').slice(0, 5500)}`
    )
    .join('\n\n');

  const existingBlock =
    typeof params.existingTestContent === 'string' && params.existingTestContent.trim()
      ? `\n--- EXISTING TEST FILE (${params.testFilePath}) ---\n${params.existingTestContent}\n`
      : '';

  const retryNote = params.previousStageError
    ? `\n--- PREVIOUS STAGE 1 ISSUE TO FIX ---\n${params.previousStageError}\n`
    : '';

  return [
    isEn
      ? '=== STAGE 1 OF 2 (RED-BEFORE-FIX TDD): WRITE ONLY THE FAILING REGRESSION TEST ==='
      : '=== STADIO 1 DI 2 (TDD RED-BEFORE-FIX): SCRIVI SOLO IL TEST DI REGRESSIONE CHE RIPRODUCE IL BUG ===',
    `BUG REPORT: ${params.userRequest}`,
    '',
    isEn
      ? `TARGET TEST FILE: ${params.testFilePath}`
      : `FILE DI TEST TARGET: ${params.testFilePath}`,
    isEn
      ? 'STRICT RULES: (1) Emit ONLY ONE <<<SYND_WRITE>>> (or <<<SYND_EDIT>>>) block for the target test file above. (2) Do NOT modify any source file in Stage 1. (3) Import the exact test runner and exported types/functions already used by this repository so the test COMPILES cleanly and FAILS at runtime/assertion on the current unfixed bug.'
      : 'REGOLE TASSATIVE: (1) Emetti UN SOLO blocco <<<SYND_WRITE>>> (o <<<SYND_EDIT>>>) per il file di test sopra. (2) NON modificare alcun file sorgente nello Stadio 1. (3) Importa esattamente il test runner e tutti i tipi/funzioni esportate del progetto cosi\' il test COMPILA senza errori ma FALLISCE sull\'asserzione riproducendo il bug attuale.',
    retryNote,
    existingBlock,
    sourceContext,
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildTddMilestoneMessage(params: {
  stage: AgentTddMilestone['stage'];
  testFilePath: string;
  language: Language;
  detail?: string;
  now?: number;
}): AgentChatMessage {
  const ts = typeof params.now === 'number' ? params.now : Date.now();
  const isEn = params.language === 'en';
  let summary = '';

  if (params.stage === 'generating_red_test') {
    summary = isEn
      ? `Generating regression test in \`${params.testFilePath}\` before touching source code...`
      : `Generazione test di regressione in \`${params.testFilePath}\` prima di toccare il codice sorgente...`;
  } else if (params.stage === 'red_confirmed') {
    summary = isEn
      ? `Pre-fix test run on \`${params.testFilePath}\`: FAILED (as expected). Bug confirmed — test is now locked read-only while fixing the source.`
      : `Esecuzione test su codice pre-fix (\`${params.testFilePath}\`): FALLITO (come previsto). Il bug e' confermato — test congelato in sola lettura per lo Stadio 2.`;
  } else if (params.stage === 'green_verified') {
    summary = isEn
      ? `Fix applied and verified against locked test \`${params.testFilePath}\`: PASSED.`
      : `Applicazione fix e riesecuzione suite col test congelato \`${params.testFilePath}\`: SUPERATO.`;
  } else {
    summary = isEn
      ? `Stage 1 test isolation did not converge cleanly${params.detail ? ` (${params.detail})` : ''}; continuing with standard guarded verification.`
      : `Isolamento test Stadio 1 non completato${params.detail ? ` (${params.detail})` : ''}; proseguo col ciclo protetto dal gate standard.`;
  }

  const icon =
    params.stage === 'green_verified'
      ? '🟢'
      : params.stage === 'fallback_standard'
        ? '🟡'
        : '🔴';

  const milestone: AgentTddMilestone = {
    stage: params.stage,
    testFilePath: params.testFilePath,
    summary,
    timestamp: ts,
  };

  return {
    id: `agent-tdd-${params.stage}-${ts}-${Math.random().toString(36).slice(2, 6)}`,
    role: 'system',
    content: `${icon} **Red-Before-Fix TDD** — ${summary}`,
    timestamp: ts,
    tddMilestone: milestone,
  };
}

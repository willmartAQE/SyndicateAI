import { hashProjectPath } from './projectHistory';
import { Redaction, redactSensitive } from './memoryDefense';

export type PageKind = 'conventions' | 'architecture' | 'in-flight';

export interface ProjectPage {
  page: PageKind;
  question: string;
  body: string;
  updatedAt: number;
  evidence: string[];
  proofCount: number;
}

export interface ProjectSessionFacts {
  editedPaths?: string[];
  treeText?: string;
  packageJsonContent?: string;
  commandOutputs?: Array<{ command: string; success?: boolean }>;
}

const PROJECT_PAGES_PREFIX = 'synd_ai_project_pages_v1_';
const MAX_EVIDENCE_ITEMS = 12;
const fallbackMemoryStore = new Map<string, string>();

function getStorageAdapter(): {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
} {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback in-memory fuori dal browser
  }
  return {
    getItem: (k: string) => fallbackMemoryStore.get(k) ?? null,
    setItem: (k: string, v: string) => {
      fallbackMemoryStore.set(k, v);
    },
    removeItem: (k: string) => {
      fallbackMemoryStore.delete(k);
    },
  };
}

function pageStorageKey(projectRoot: string): string {
  return `${PROJECT_PAGES_PREFIX}${hashProjectPath(projectRoot)}`;
}

function mergeUniqueStrings(prev: string[], next: string[], limit = MAX_EVIDENCE_ITEMS): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const raw of [...next, ...prev]) {
    const clean = raw.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    merged.push(clean);
    if (merged.length >= limit) break;
  }
  return merged;
}

function detectFrameworks(treeText: string, packageJsonContent: string): string[] {
  const detected = new Set<string>();
  const combined = `${treeText}\n${packageJsonContent}`.toLowerCase();

  if (/\bnext\b|"next":|next\.config\./.test(combined)) detected.add('Next.js');
  if (/"react":|react-dom|\breact\b/.test(combined)) detected.add('React');
  if (/tauri\.conf\.json|@tauri-apps|src-tauri/.test(combined)) detected.add('Tauri');
  if (/"vite":|vite\.config\./.test(combined)) detected.add('Vite');
  if (/fastapi|uvicorn/.test(combined)) detected.add('FastAPI');
  if (/"express":/.test(combined)) detected.add('Express');
  if (/cargo\.toml|\.rs\b/.test(combined)) detected.add('Rust');
  if (/tsconfig\.json|"typescript":/.test(combined)) detected.add('TypeScript');
  if (/pyproject\.toml|requirements\.txt|\.py\b/.test(combined)) detected.add('Python');

  return Array.from(detected).slice(0, 6);
}

function detectTestCommands(
  treeText: string,
  packageJsonContent: string,
  commandOutputs: Array<{ command: string; success?: boolean }>
): string[] {
  const cmds = new Set<string>();

  if (packageJsonContent.trim()) {
    try {
      const parsed = JSON.parse(packageJsonContent) as {
        scripts?: Record<string, unknown>;
      };
      const scripts = parsed?.scripts || {};
      if (typeof scripts.test === 'string' && scripts.test.trim()) {
        cmds.add(`npm test (${scripts.test.trim().slice(0, 48)})`);
      }
      if (typeof scripts.lint === 'string' && scripts.lint.trim()) {
        cmds.add('npm run lint');
      }
      if (typeof scripts.build === 'string' && scripts.build.trim()) {
        cmds.add('npm run build');
      }
    } catch {
      if (/"vitest"\b/.test(packageJsonContent)) cmds.add('vitest');
      if (/"jest"\b/.test(packageJsonContent)) cmds.add('jest');
    }
  }

  const lowerTree = treeText.toLowerCase();
  if (/cargo\.toml/.test(lowerTree)) cmds.add('cargo test');
  if (/pytest\.ini|pyproject\.toml/.test(lowerTree)) cmds.add('pytest');

  for (const item of commandOutputs) {
    if (item.success === false) continue;
    const c = item.command.trim();
    if (/\b(test|vitest|jest|pytest|cargo test|tsc|build)\b/i.test(c)) {
      cmds.add(c.slice(0, 60));
    }
  }

  return Array.from(cmds).slice(0, 4);
}

function detectLintTools(treeText: string, packageJsonContent: string): string[] {
  const combined = `${treeText}\n${packageJsonContent}`.toLowerCase();
  const tools: string[] = [];
  if (/eslint/.test(combined)) tools.push('ESLint');
  if (/prettier/.test(combined)) tools.push('Prettier');
  if (/tsconfig\.json/.test(combined)) tools.push('TypeScript strict check');
  if (/rustfmt|clippy/.test(combined)) tools.push('rustfmt/clippy');
  return tools;
}

/**
 * Legge le pagine persistenti di progetto da storage locale (zero I/O LLM, zero rete).
 */
export function readPages(projectRoot: string): ProjectPage[] {
  const cleanRoot = projectRoot.trim();
  if (!cleanRoot) return [];
  try {
    const raw = getStorageAdapter().getItem(pageStorageKey(cleanRoot));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is ProjectPage =>
        Boolean(
          p &&
            typeof p.page === 'string' &&
            typeof p.body === 'string' &&
            typeof p.proofCount === 'number'
        )
    );
  } catch {
    return [];
  }
}

export function clearPages(projectRoot: string): void {
  const cleanRoot = projectRoot.trim();
  if (!cleanRoot) return;
  try {
    getStorageAdapter().removeItem(pageStorageKey(cleanRoot));
  } catch {
    // Ignora errori storage
  }
}

/**
 * Aggiorna deterministicamente le pagine persistenti a fine sessione senza chiamare LLM.
 * Redige eventuali segreti prima di salvare su storage.
 */
export function updatePagesFromSession(
  projectRoot: string,
  facts: ProjectSessionFacts
): { pages: ProjectPage[]; redactions: Redaction[] } {
  const cleanRoot = projectRoot.trim();
  if (!cleanRoot) {
    return { pages: [], redactions: [] };
  }

  const now = Date.now();
  const prevPages = readPages(cleanRoot);
  const byKind = new Map<PageKind, ProjectPage>();
  for (const p of prevPages) {
    byKind.set(p.page, p);
  }

  const treeText = facts.treeText || '';
  const pkgJson = facts.packageJsonContent || '';
  const cmdOutputs = facts.commandOutputs || [];
  const editedPaths = (facts.editedPaths || [])
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, MAX_EVIDENCE_ITEMS);

  const redactionCounts = new Map<string, number>();
  const sanitizeText = (text: string): string => {
    const res = redactSensitive(text);
    for (const f of res.findings) {
      redactionCounts.set(f.type, (redactionCounts.get(f.type) ?? 0) + f.count);
    }
    return res.redacted;
  };

  // 1. Architecture
  const frameworks = detectFrameworks(treeText, pkgJson);
  const prevArch = byKind.get('architecture');
  const archEvidence = mergeUniqueStrings(
    prevArch?.evidence || [],
    [
      ...(pkgJson ? ['package.json'] : []),
      ...(/cargo\.toml/i.test(treeText) ? ['Cargo.toml'] : []),
      ...editedPaths.slice(0, 4),
    ],
    MAX_EVIDENCE_ITEMS
  );
  const archLine =
    frameworks.length > 0
      ? `Stack detected: ${frameworks.join(', ')}`
      : prevArch?.body || '';
  if (archLine) {
    byKind.set('architecture', {
      page: 'architecture',
      question: 'What frameworks and runtime stack does this project use?',
      body: sanitizeText(archLine),
      updatedAt: now,
      evidence: archEvidence.map(sanitizeText),
      proofCount: (prevArch?.proofCount || 0) + (frameworks.length > 0 ? 1 : 0),
    });
  }

  // 2. Conventions
  const testCmds = detectTestCommands(treeText, pkgJson, cmdOutputs);
  const lintTools = detectLintTools(treeText, pkgJson);
  const prevConv = byKind.get('conventions');
  const convParts: string[] = [];
  if (testCmds.length > 0) convParts.push(`Checks: ${testCmds.join(' | ')}`);
  if (lintTools.length > 0) convParts.push(`Lint: ${lintTools.join(', ')}`);
  const convBody =
    convParts.length > 0 ? convParts.join('; ') : prevConv?.body || '';
  if (convBody) {
    const convEvidence = mergeUniqueStrings(
      prevConv?.evidence || [],
      [...(pkgJson ? ['package.json'] : []), ...testCmds.slice(0, 2)],
      MAX_EVIDENCE_ITEMS
    );
    byKind.set('conventions', {
      page: 'conventions',
      question: 'What test and lint commands verify changes in this project?',
      body: sanitizeText(convBody),
      updatedAt: now,
      evidence: convEvidence.map(sanitizeText),
      proofCount: (prevConv?.proofCount || 0) + (convParts.length > 0 ? 1 : 0),
    });
  }

  // 3. In-flight
  const prevFlight = byKind.get('in-flight');
  const mergedFlightEvidence = mergeUniqueStrings(
    prevFlight?.evidence || [],
    editedPaths,
    MAX_EVIDENCE_ITEMS
  );
  if (mergedFlightEvidence.length > 0) {
    const flightBody = `Recent files (${mergedFlightEvidence.length}): ${mergedFlightEvidence
      .slice(0, 6)
      .join(', ')}`;
    byKind.set('in-flight', {
      page: 'in-flight',
      question: 'Which files were recently modified or actively worked on?',
      body: sanitizeText(flightBody),
      updatedAt: now,
      evidence: mergedFlightEvidence.map(sanitizeText),
      proofCount: (prevFlight?.proofCount || 0) + (editedPaths.length > 0 ? 1 : 0),
    });
  }

  const nextPages: ProjectPage[] = ['architecture', 'conventions', 'in-flight']
    .map((k) => byKind.get(k as PageKind))
    .filter((p): p is ProjectPage => Boolean(p));

  try {
    getStorageAdapter().setItem(pageStorageKey(cleanRoot), JSON.stringify(nextPages));
  } catch {
    // Ignora quota storage esaurita
  }

  const redactions: Redaction[] = Array.from(redactionCounts.entries()).map(
    ([type, count]) => ({ type, count })
  );

  return { pages: nextPages, redactions };
}

/**
 * Formatta un blocco compatto "Project memory" per la sola fase Execution,
 * troncato rigorosamente per righe entro `maxTokens` (default 200 token ~= 800 char).
 */
export function formatProjectMemoryBlock(
  pages: ProjectPage[],
  maxTokens = 200
): string {
  if (!pages || pages.length === 0) return '';
  const maxChars = Math.max(120, Math.floor(maxTokens) * 4);
  const lines: string[] = ['=== PROJECT MEMORY (PERSISTENT FACTS) ==='];

  for (const p of pages) {
    const body = p.body.trim();
    if (!body) continue;
    const prefix =
      p.page === 'architecture'
        ? '- Stack'
        : p.page === 'conventions'
          ? '- Conventions'
          : '- In-flight';
    const nextLine = `${prefix} (x${Math.max(1, p.proofCount)}): ${body}`;
    const candidate = [...lines, nextLine].join('\n');
    if (candidate.length > maxChars) {
      break;
    }
    lines.push(nextLine);
  }

  return lines.length > 1 ? lines.join('\n') : '';
}

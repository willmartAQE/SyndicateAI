import { Language, NodeTier } from '../types';

export type MicrotaskWeight = 'heavy' | 'medium' | 'light';

export interface MicrotaskSpec {
  subtaskId: string;
  index: number;
  microtaskHash: string;
  title: string;
  scope: string;
  deliverable: string;
  weight?: MicrotaskWeight;
}

export interface TaskBlueprint {
  taskHash: string;
  fullHash: string;
  summary: string;
  sharedContract: string;
  microtasks: MicrotaskSpec[];
  fromFallback: boolean;
}

export interface CompletedMicrotask {
  subtaskId: string;
  microtaskHash: string;
  title: string;
  workerName: string;
  workerTier?: NodeTier;
  response: string;
}

const MULTI_COMPONENT_KEYWORDS = [
  'app',
  'api',
  'frontend',
  'backend',
  'server',
  'database',
  'db',
  'auth',
  'login',
  'test',
  'crud',
  'dashboard',
  'endpoint',
  'component',
  'modulo',
  'classe',
  'sistema',
  'completo',
  'architettura',
  'pipeline',
  'cli',
  'bot',
  'react',
  'express',
  'rust',
  'hook',
  'parser',
];

function fnv1a32Hex(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Calcola l'hash SHA-256 del task principale (con fallback FNV-1a se WebCrypto non è disponibile).
 */
export async function computeTaskHash(
  prompt: string,
  model: string,
  nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
): Promise<{ shortHash: string; fullHash: string }> {
  const payload = `${prompt.trim()}::${model.trim()}::${nonce}`;
  try {
    if (globalThis.crypto?.subtle?.digest) {
      const encoded = new TextEncoder().encode(payload);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
      const bytes = Array.from(new Uint8Array(digest));
      const fullHash = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
      return {
        shortHash: fullHash.slice(0, 8),
        fullHash,
      };
    }
  } catch {
    // Fallback deterministico sotto
  }

  const h1 = fnv1a32Hex(payload, 0x811c9dc5);
  const h2 = fnv1a32Hex(payload.split('').reverse().join(''), 0x9e3779b9);
  const fullHash = `${h1}${h2}${fnv1a32Hex(`${h1}:${h2}`)}${fnv1a32Hex(`${h2}:${h1}`)}`.repeat(2);
  return {
    shortHash: fullHash.slice(0, 8),
    fullHash,
  };
}

/**
 * Genera l'identificativo univoco di un micro-task a partire dall'hash del task padre.
 */
export function buildMicrotaskHash(taskShortHash: string, index: number): string {
  return `${taskShortHash}-${index + 1}`;
}

/**
 * Valuta se un prompt rappresenta un singolo task atomico (es. una funzione o snippet mirato)
 * che conviene eseguire in un unico passaggio veloce senza scomposizione multi-stadio.
 */
export function isTrivialPrompt(prompt: string): boolean {
  const clean = prompt.trim().toLowerCase();
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (clean.length >= 220 || lines.length >= 4) return false;

  if (/(?:^|\s)(?:1\.|2\.|-\s|\*\s|•)/.test(clean)) return false;
  if (/\b(?:e anche|and also|inoltre|multi-?file|fullstack)\b/.test(clean)) return false;

  return !MULTI_COMPONENT_KEYWORDS.some((kw) =>
    new RegExp(`\\b${kw}\\b`, 'i').test(clean)
  );
}

function clampMicrotaskCount(count: number): number {
  if (!Number.isFinite(count)) return 2;
  return Math.max(2, Math.min(5, Math.floor(count)));
}

/**
 * Costruisce il prompt per il Capofficina (Foreman) che definisce il foglio misure e i micro-task.
 */
export function buildForemanPrompt(
  userPrompt: string,
  targetCount: number,
  language: Language
): { prompt: string; systemOverride: string } {
  const count = clampMicrotaskCount(targetCount);
  const langLabel = language === 'en' ? 'English' : 'Italian';

  const systemOverride = [
    'You are the Syndicate AI Assembly-Line Foreman.',
    'Decompose the user request into independent, minimal micro-tasks that different worker nodes can build in parallel without seeing unrelated files.',
    'Define an ultra-compact "sharedContract" (max ~180 words: exact interface signatures, types, or routes only—NEVER paste whole files).',
    'Keep each micro-task "scope" strictly self-contained and concise (<= 120 words) so workers run fast inside a 1024–2048 token window.',
    'Output STRICT valid JSON only, with NO markdown fences and NO extra prose.',
  ].join(' ');

  const prompt = [
    `Request: ${userPrompt}`,
    `Required micro-tasks count: ${count}`,
    `Field text language: ${langLabel}`,
    '',
    'Return ONLY JSON matching this exact schema:',
    '{',
    '  "summary": "1 concise sentence describing the architecture",',
    '  "sharedContract": "Exact shared types, function signatures, routes, or data keys all parts must obey",',
    '  "microtasks": [',
    '    {',
    '      "title": "Short 2-4 word module title",',
    '      "weight": "heavy" | "medium" | "light",',
    '      "scope": "Self-contained instructions for this piece only",',
    '      "deliverable": "Exact code artifact to output"',
    '    }',
    '  ]',
    '}',
  ].join('\n');

  return { prompt, systemOverride };
}

function buildFallbackBlueprint(
  userPrompt: string,
  taskHash: string,
  fullHash: string,
  targetCount: number,
  language: Language
): TaskBlueprint {
  const count = clampMicrotaskCount(targetCount);
  const isEn = language === 'en';

  const templates: Array<{ title: string; scope: string; deliverable: string }> = isEn
    ? [
        {
          title: 'Core Data & Logic',
          scope: `Implement the core data structures, types, and primary business logic required for: ${userPrompt}`,
          deliverable: 'Typed interfaces and core functions',
        },
        {
          title: 'Interface & Integration',
          scope: `Implement the public API, UI/handler layer, and input/output orchestration for: ${userPrompt}`,
          deliverable: 'Public handlers, components, or entrypoints',
        },
        {
          title: 'Validation & Edge Cases',
          scope: `Implement defensive input validation, error handling, and boundary-case guards for: ${userPrompt}`,
          deliverable: 'Validation helpers and error guards',
        },
        {
          title: 'Security & Performance',
          scope: `Harden security checks, sanitization, and performance optimizations for: ${userPrompt}`,
          deliverable: 'Hardened utilities and optimizations',
        },
        {
          title: 'Tests & Usage Example',
          scope: `Write clean unit tests and a minimal usage example verifying: ${userPrompt}`,
          deliverable: 'Executable tests and example usage',
        },
      ]
    : [
        {
          title: 'Dati & Logica Core',
          scope: `Implementa strutture dati, tipi principali e logica core per: ${userPrompt}`,
          deliverable: 'Tipi e funzioni principali',
        },
        {
          title: 'Interfaccia & Integrazione',
          scope: `Implementa API pubblica, componenti/handler e flusso input/output per: ${userPrompt}`,
          deliverable: 'Handler pubblici o componenti UI',
        },
        {
          title: 'Validazione & Edge-Case',
          scope: `Implementa validazione difensiva degli input, gestione errori e casi limite per: ${userPrompt}`,
          deliverable: 'Helper di validazione e guardie errori',
        },
        {
          title: 'Sicurezza & Performance',
          scope: `Rinforza controlli di sicurezza, sanitizzazione e ottimizzazioni per: ${userPrompt}`,
          deliverable: 'Utility sicure e ottimizzazioni',
        },
        {
          title: 'Test & Esempio Uso',
          scope: `Scrivi test essenziali e un esempio minimo di utilizzo per: ${userPrompt}`,
          deliverable: 'Test eseguibili ed esempio d’uso',
        },
      ];

  const chosen = templates.slice(0, count);
  return {
    taskHash,
    fullHash,
    summary: isEn
      ? `Modular ${count}-stage assembly plan`
      : `Piano modulare a ${count} micro-task`,
    sharedContract: isEn
      ? 'Use consistent naming, explicit TypeScript/language types, clean exports, and zero external assumptions.'
      : 'Usa nomi coerenti, tipi espliciti, export puliti e interfacce compatibili tra tutti i moduli.',
    microtasks: chosen.map((item, idx) => ({
      subtaskId: `mt-${idx + 1}`,
      index: idx,
      microtaskHash: buildMicrotaskHash(taskHash, idx),
      title: item.title,
      scope: item.scope,
      deliverable: item.deliverable,
      weight: idx === 0 ? 'heavy' : idx === chosen.length - 1 ? 'light' : 'medium',
    })),
    fromFallback: true,
  };
}

function normalizeMicrotaskWeight(
  rawWeight: unknown,
  title: string,
  scope: string,
  idx: number,
  total: number
): MicrotaskWeight {
  if (rawWeight === 'heavy' || rawWeight === 'medium' || rawWeight === 'light') {
    return rawWeight;
  }
  const text = `${title} ${scope}`.toLowerCase();
  if (/\b(test|example|esempio|doc|type|schema|config|validation)\b/.test(text)) {
    return 'light';
  }
  if (scope.length >= 220 || idx === 0) return 'heavy';
  if (idx === total - 1) return 'light';
  return 'medium';
}

const WEIGHT_PRIORITY: Record<MicrotaskWeight, number> = {
  heavy: 3,
  medium: 2,
  light: 1,
};

/**
 * Estrae e valida il blueprint JSON del Capofficina con fallback deterministico garantito.
 */
export function parseForemanBlueprint(
  rawResponse: string,
  userPrompt: string,
  taskHash: string,
  fullHash: string,
  targetCount: number,
  language: Language
): TaskBlueprint {
  const count = clampMicrotaskCount(targetCount);

  try {
    const withoutFences = rawResponse
      .replace(/```json\s*/gi, '')
      .replace(/```\s*/g, '')
      .trim();

    const firstBrace = withoutFences.indexOf('{');
    const lastBrace = withoutFences.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) {
      return buildFallbackBlueprint(userPrompt, taskHash, fullHash, count, language);
    }

    const jsonSlice = withoutFences
      .slice(firstBrace, lastBrace + 1)
      .replace(/,\s*([}\]])/g, '$1');

    const parsed = JSON.parse(jsonSlice) as {
      summary?: unknown;
      sharedContract?: unknown;
      microtasks?: Array<{
        title?: unknown;
        scope?: unknown;
        deliverable?: unknown;
        weight?: unknown;
      }>;
    };

    if (!Array.isArray(parsed.microtasks)) {
      return buildFallbackBlueprint(userPrompt, taskHash, fullHash, count, language);
    }

    const validItems = parsed.microtasks
      .map((item) => ({
        title: typeof item?.title === 'string' ? item.title.trim() : '',
        scope: typeof item?.scope === 'string' ? item.scope.trim() : '',
        deliverable:
          typeof item?.deliverable === 'string' ? item.deliverable.trim() : '',
        weight: item?.weight,
      }))
      .filter((item) => item.title.length > 0 && item.scope.length > 0)
      .slice(0, count);

    if (validItems.length < 2) {
      return buildFallbackBlueprint(userPrompt, taskHash, fullHash, count, language);
    }

    const summary =
      typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : language === 'en'
          ? `Modular ${validItems.length}-part assembly plan`
          : `Piano modulare a ${validItems.length} micro-task`;

    const sharedContract =
      typeof parsed.sharedContract === 'string' && parsed.sharedContract.trim()
        ? parsed.sharedContract.trim()
        : language === 'en'
          ? 'Keep exported symbols, types, and error formats consistent across modules.'
          : 'Mantieni coerenti simboli esportati, tipi e gestione errori tra tutti i moduli.';

    const weighted = validItems
      .map((item, idx) => ({
        subtaskId: `mt-${idx + 1}`,
        index: idx,
        microtaskHash: buildMicrotaskHash(taskHash, idx),
        title: item.title.slice(0, 64),
        scope: item.scope,
        deliverable: item.deliverable || item.title,
        weight: normalizeMicrotaskWeight(
          item.weight,
          item.title,
          item.scope,
          idx,
          validItems.length
        ),
      }))
      .sort((a, b) => WEIGHT_PRIORITY[b.weight] - WEIGHT_PRIORITY[a.weight]);

    return {
      taskHash,
      fullHash,
      summary,
      sharedContract,
      microtasks: weighted,
      fromFallback: false,
    };
  } catch {
    return buildFallbackBlueprint(userPrompt, taskHash, fullHash, count, language);
  }
}

function trimMicrotaskText(raw: string, maxChars: number): string {
  const clean = raw.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars).trimEnd()}\n... [trimmed to keep worker context fast]`;
}

/**
 * Stima il `num_ctx` ottimale (1024 o 2048) per micro-task worker riducendo la latenza di ~30-40%.
 */
export function estimateMicrotaskNumCtx(prompt: string, systemOverride = ''): number {
  const totalChars = prompt.length + systemOverride.length;
  return totalChars <= 1600 ? 1024 : 2048;
}

/**
 * Costruisce il prompt isolato e compatto per il singolo operaio (solo contratto essenziale + scope mirato).
 */
export function buildMicrotaskPrompt(
  blueprint: TaskBlueprint,
  task: MicrotaskSpec,
  _language: Language
): { prompt: string; systemOverride: string; numCtx: number } {
  const compactContract = trimMicrotaskText(blueprint.sharedContract, 900);
  const compactScope = trimMicrotaskText(task.scope, 1100);
  const compactDeliverable = trimMicrotaskText(task.deliverable, 240);

  const systemOverride = [
    `You are a Syndicate AI Assembly-Line Worker executing isolated micro-task #${task.microtaskHash}.`,
    'Implement ONLY your assigned component while strictly respecting the Shared Contract.',
    'Output ONLY clean, production-ready code inside fenced markdown block(s) with NO intro, NO outro, and NO post-code explanation.',
  ].join(' ');

  const prompt = [
    `Micro-task ID: #${task.microtaskHash}`,
    `Module: ${task.title}`,
    '',
    'Shared Contract (signatures/interfaces only):',
    compactContract,
    '',
    'Your isolated scope:',
    compactScope,
    '',
    `Expected deliverable: ${compactDeliverable}`,
  ].join('\n');

  return {
    prompt,
    systemOverride,
    numCtx: estimateMicrotaskNumCtx(prompt, systemOverride),
  };
}

/**
 * Costruisce il prompt finale di ricomposizione sulla macchina richiedente.
 */
export function buildReassemblyPrompt(
  originalPrompt: string,
  blueprint: TaskBlueprint,
  completed: CompletedMicrotask[],
  _language: Language
): { prompt: string; systemOverride: string } {
  const systemOverride = [
    `You are the Syndicate AI Final Assembler for task #${blueprint.taskHash}.`,
    'Stitch all completed micro-task outputs into one unified, cohesive, bug-free solution with consistent imports, types, and naming.',
    'Output ONLY the complete unified code inside fenced markdown block(s) with NO intro, NO outro, and NO post-code explanation.',
  ].join(' ');

  const partsText = completed
    .map(
      (part) =>
        `### Part [#${part.microtaskHash}] ${part.title} (from ${part.workerName}${part.workerTier ? ` • Tier ${part.workerTier}` : ''})\n${part.response}`
    )
    .join('\n\n');

  const prompt = [
    `Original task (#${blueprint.taskHash}): ${originalPrompt}`,
    '',
    'Shared Contract:',
    blueprint.sharedContract,
    '',
    'Completed Micro-Tasks to reassemble:',
    partsText,
    '',
    'Assemble and reconcile everything into a single ready-to-use solution. Output ONLY fenced markdown code block(s) with zero explanation.',
  ].join('\n');

  return { prompt, systemOverride };
}


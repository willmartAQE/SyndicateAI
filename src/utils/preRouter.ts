import { AgentActionPlan, DeepLoopLevel } from '../types';
import { isBookPdfAssemblyRequest } from './agentPrompt';
import {
  isExplicitCodeGenerationRequest,
  isPureGreetingPrompt,
} from './chatIntent';
import {
  extractExternalUrls,
  extractImplicitExternalQueries,
} from './externalLinks';
import { isTrivialPrompt } from './taskAssemblyLine';

export type PreRouteChoice =
  | 'pure_greeting'
  | 'web_lookup_analysis'
  | 'read_only_inquiry'
  | 'code_generation'
  | 'project_modification'
  | 'conversation_reply';

export type RagBudget = 'none' | 'light' | 'full';
export type PreferredModelTier = 'fast_local' | 'balanced' | 'reasoning_heavy';
export type TaskCategory =
  | 'book_document'
  | 'coding'
  | 'analysis'
  | 'conversation'
  | 'greeting'
  | 'lint'
  | 'test_gen'
  | 'embedding';

export interface TaskSamplingProfile {
  category: TaskCategory;
  temperature: number;
  repeatPenalty: number;
  repeatLastN: number;
}

export interface PreRouteNoulScores {
  /** Probabilità [0..1] che il messaggio sia solo un saluto / ringraziamento conversazionale. */
  greetingOnly: number;
  /** Probabilità [0..1] che l'utente chieda esplicitamente codice, patch o file. */
  codeGeneration: number;
  /** Probabilità [0..1] che serva recuperare un URL/dominio esterno o documentazione web. */
  webLookup: number;
  /** Probabilità [0..1] che servano file di progetto, RAG locale o contesto workspace. */
  projectContextNeeded: number;
  /** Probabilità [0..1] che il task giustifichi la scomposizione parallela Swarm P2P. */
  multiStepSwarm: number;
  /** Probabilità [0..1] che la richiesta sia di sola lettura/diagnostica (nessuna scrittura file). */
  readOnlyInquiry: number;
  /** Probabilità [0..1] che basti una patch chirurgica locale (<<<SYND_EDIT>>>) invece di riscrivere tutto. */
  surgicalPatchOnly: number;
  /** Probabilità [0..1] di azione massiva o potenzialmente distruttiva che richiede conferma. */
  destructiveOrBulkAction: number;
}

export interface PreRouteInput {
  prompt: string;
  hasAttachments?: boolean;
  hasImages?: boolean;
  hasAtMentions?: boolean;
  explicitUrls?: string[];
  implicitQueriesCount?: number;
  deepLoopLevel?: DeepLoopLevel;
  mode?: 'chat' | 'agent';
}

export interface PreRouteDecision {
  choice: PreRouteChoice;
  /** Margine di confidenza [0..1] dell'azione scelta rispetto alla soglia / alternativa. */
  confidence: number;
  /** True quando i segnali sono nella zona grigia e conviene il path conservativo/veloce. */
  isUncertain: boolean;
  /** Scala ordinale 1 (atomico/semplice), 2 (medio), 3 (multi-componente/ampio). */
  complexityScore: 1 | 2 | 3;
  noul: PreRouteNoulScores;
  explicitUrls: string[];
  implicitQueriesCount: number;
  shouldGenerateCode: boolean;
  shouldFetchWeb: boolean;
  isReadOnlyInquiry: boolean;
  preferSurgicalPatch: boolean;
  allowSwarmDecomposition: boolean;
  allowAutoExecution: boolean;
  semanticFallbackChoice?: PreRouteChoice;
  ragBudget: RagBudget;
  preferredModelTier: PreferredModelTier;
  taskCategory: TaskCategory;
  samplingProfile: TaskSamplingProfile;
  recommendedNumCtx: number;
  recommendedMaxTokens: number;
  recommendedMaxPasses: number;
  recommendedMaxAuditCycles: number;
}

/** Soglie calibrate per azione concreta (modello SystemOne: niente soglia fissa 0.5 su classi sbilanciate). */
const ACTION_THRESHOLDS = {
  greetingOnly: 0.7,
  codeGenerationChat: 0.55,
  codeGenerationAgent: 0.45,
  webLookup: 0.55,
  projectContextNeeded: 0.5,
  multiStepSwarm: 0.7,
  readOnlyInquiry: 0.62,
  surgicalPatchOnly: 0.62,
  destructiveOrBulkAction: 0.6,
} as const;

const ANALYTICAL_QUESTION_RE =
  /\b(?:spiegami|spiega|analizza|cos['’]?è|cosa fa|di cosa si tratta|come funziona|riassumi|confronta|valuta|puoi vedere|perch[eé]|che succede|controlla|verifica|ispeziona|vedi i log|che errore|che cos['’]?è|explain|analyze|what is|what does|how does|summarize|compare|review|why|check|inspect|what went wrong)\b/i;

const SURGICAL_FIX_RE =
  /\b(?:correggi|sistema|risolvi|aggiusta|ripara|fix|patch|rinomina|aggiorna riga|solo questo|solo la|sola funzione|errore di sintassi|syntax error|typo|bug|rimuovi comment|chiudi parentesi|tweak)\b/i;

const ERROR_DIAGNOSIS_FIX_RE =
  /\b(?:risolvi\s+questo\s+errore|analizza\s+e\s+risolvi|errore\s+emerso|syntaxerror|typeerror|referenceerror|frontend-integrity-check|cpu-validate|exit\s+1|traceback|exception|stack\s*trace|unexpected\s+(?:token|identifier))\b/i;

const EXPLICIT_CONTINUATION_RE =
  /^(?:continua|procedi|vai\s+avanti|riprendi|prosegui|fallo|continue|proceed|go\s+ahead|resume|keep\s+going)[.!]?$/i;

const AGENT_FEEDBACK_FIX_RE =
  /\b(?:non\s+[eè]\s+cambiato\s+nulla|non\s+ha\s+cambiato|non\s+modifica\s+(?:nulla|niente)|non\s+fa\s+(?:quanto\s+richiesto|quello|niente|nulla)|non\s+funziona|non\s+va\b|manca\s+ancora|non\s+vedo|rimasto\s+uguale|tutto\s+uguale|nothing\s+changed|didn['’]?t\s+change|still\s+not\s+working|doesn['’]?t\s+work|didn['’]?t\s+work|still\s+missing|not\s+updated)\b/i;

const FULL_CREATION_OR_REWRITE_RE =
  /\b(?:crea da zero|riscrivi tutto|riscrivi da zero|nuovo progetto|nuova app|inizializza|scaffold|boilerplate|build from scratch|rewrite entire|rewrite from scratch|generate full)\b/i;

const DESTRUCTIVE_BULK_RE =
  /\b(?:elimina\s+tutt[iaeo]|cancella\s+tutt[iaeo]|svuota\s+(?:tutt|la\s+cartella|il\s+progetto)|rimuovi\s+tutt[iaeo]|formatta|resetta\s+(?:tutto|il\s+progetto)|drop\s+table|rm\s+-rf|delete\s+all|remove\s+all|wipe\s+(?:all|everything)|reset\s+everything|overwrite\s+all|sovrascrivi\s+tutt[iaeo])\b/i;

const CODE_SYNTAX_CLUE_RE =
  /(?:```|\b(?:function|const|let|var|async|await|class|def|fn|pub fn|impl|struct|interface|import|export|SELECT\s+\*|CREATE\s+TABLE)\b|[a-z0-9_-]+\.(?:tsx?|jsx?|py|rs|go|css|html|json|sql|ya?ml|sh)\b)/i;

const WORKSPACE_EDIT_CLUE_RE =
  /(?:@[a-z0-9_./-]+|\b(?:src\/|src-tauri\/|server\/|public\/|components\/|utils\/|file|cartella|progetto|repo|repository|terminal|terminale|test|build|compila|bug|errore|error|stacktrace|patch|refactor)\b)/i;

const HEAVY_SCOPE_CLUE_RE =
  /(?:\b(?:architettura|architecture|fullstack|multi-?file|dashboard|autenticazione|database|migrazione|pipeline|sistema completo|end-to-end|e2e|refactor completo)\b|(?:^|\n)\s*(?:1\.|2\.|3\.|-\s|\*\s))/i;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * Restituisce un vincolo conciso per forzare modifiche chirurgiche ed evitare riscritture integrali inutili.
 */
export function buildSurgicalPatchDirective(language: 'it' | 'en'): string {
  return language === 'en'
    ? 'SURGICAL PATCH RULE: Apply the smallest targeted fix needed (prefer <<<SYND_EDIT>>> blocks over rewriting whole files from scratch).'
    : 'REGOLA PATCH CHIRURGICA: Applica solo la modifica minima mirata necessaria (preferisci patch chirurgiche <<<SYND_EDIT>>> invece di riscrivere interi file da zero).';
}

const CALIBRATION_STORAGE_KEY = 'synd_ai_prerouter_cal_v1';

export interface PreRouteCalibrationBias {
  codeGeneration: number;
  readOnlyInquiry: number;
  webLookup: number;
}

const DEFAULT_CALIBRATION_BIAS: PreRouteCalibrationBias = {
  codeGeneration: 0,
  readOnlyInquiry: 0,
  webLookup: 0,
};

function clampBias(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-0.1, Math.min(0.1, Number(value.toFixed(4))));
}

/**
 * Carica gli aggiustamenti di calibrazione locali (stile calibrazione per-domanda di Skejja).
 */
export function loadPreRouteCalibration(): PreRouteCalibrationBias {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_CALIBRATION_BIAS };
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CALIBRATION_BIAS };
    const parsed = JSON.parse(raw) as Partial<PreRouteCalibrationBias>;
    return {
      codeGeneration: clampBias(Number(parsed.codeGeneration) || 0),
      readOnlyInquiry: clampBias(Number(parsed.readOnlyInquiry) || 0),
      webLookup: clampBias(Number(parsed.webLookup) || 0),
    };
  } catch {
    return { ...DEFAULT_CALIBRATION_BIAS };
  }
}

/**
 * Aggiorna la calibrazione locale quando l'utente conferma o rifiuta un piano/rotta reale.
 */
export function recordPreRouteCalibration(
  choice: PreRouteChoice,
  accepted: boolean
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const current = loadPreRouteCalibration();
    const step = accepted ? 0.015 : -0.02;
    if (choice === 'project_modification' || choice === 'code_generation') {
      current.codeGeneration = clampBias(current.codeGeneration + step);
    } else if (choice === 'read_only_inquiry') {
      current.readOnlyInquiry = clampBias(current.readOnlyInquiry + step);
    } else if (choice === 'web_lookup_analysis') {
      current.webLookup = clampBias(current.webLookup + step);
    }
    localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Ignora storage non disponibile
  }
}

/**
 * Regola 5 (estesa al piano LLM): impedisce l'esecuzione automatica senza conferma
 * se il piano generato elimina piu file o esegue comandi shell potenzialmente irreversibili.
 */
export function isDestructiveAgentPlan(
  plan: Pick<AgentActionPlan, 'files' | 'commands'>
): boolean {
  const deletes = (plan.files || []).filter((f) => f.action === 'delete');
  if (deletes.length >= 2) return true;
  if (
    deletes.some((f) =>
      /^(?:src|src-tauri|server|public)\/(?:index|main|App|useAppStore)\b/i.test(f.path)
    )
  ) {
    return true;
  }
  const commands = plan.commands || [];
  return commands.some((cmd) =>
    /(?:\brm\s+-[a-z]*[rf]|\brmdir\b|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-z]*f|\bdrop\s+(?:table|database)\b|\btruncate\b|\bunlink\b)/i.test(
      cmd
    )
  );
}

/**
 * Guardia deterministica "no-write" (coerenza piano↔azione).
 *
 * Un piano che NON elenca alcun file da scrivere (0 file) è, per contratto, un piano di sola
 * lettura/no-op: qualunque blocco `<<<SYND_WRITE>>>`/`<<<SYND_EDIT>>>` emesso in esecuzione è un
 * mismatch piano↔azione e va bloccato PRIMA di toccare il disco. Vale a maggior ragione quando la
 * route del pre-router è `read_only_inquiry` (ispezione/diagnosi).
 *
 * Motivo: i modelli piccoli (es. 4B) "riscrivono comunque" i file anche quando il piano dichiara
 * zero modifiche (es. un test di idempotenza su un progetto già verde), trasformando un no-op in
 * una regressione. La guardia sposta l'intento dichiarato dal testo dell'istruzione a un vincolo
 * duro lato motore.
 */
export function isReadOnlyAgentPlan(params: {
  routeChoice?: PreRouteChoice;
  files: Pick<AgentActionPlan['files'][number], 'action'>[];
}): boolean {
  if (params.routeChoice === 'read_only_inquiry') return true;
  return (params.files || []).length === 0;
}

// --- Regola 6: Fallback semantico in-memory a zero latenza (< 0.5 ms, attivo solo su isUncertain) ---
const INTENT_PROTOTYPES: Array<{ choice: PreRouteChoice; samples: string[] }> = [
  {
    choice: 'read_only_inquiry',
    samples: [
      'non capisco perche succede questo problema',
      'secondo te dove sta il problema in questo punto',
      'fammi capire come funziona questo comportamento',
      'come mai rimane tutto fermo qui',
      'why is this behavior happening here',
      'help me understand how this logic behaves',
    ],
  },
  {
    choice: 'web_lookup_analysis',
    samples: [
      'dimmi di cosa tratta questo indirizzo online',
      'puoi vedere cosa pubblica questo sito internet',
      'check what this website is offering online',
      'tell me what this domain or web page is about',
    ],
  },
  {
    choice: 'project_modification',
    samples: [
      'vorrei cambiare il comportamento di questa schermata',
      'sistema il problema che blocca il caricamento',
      'aggiorna questa parte del pannello laterale',
      'update how this component handles clicks',
      'fix the broken layout inside the sidebar',
    ],
  },
  {
    choice: 'code_generation',
    samples: [
      'mi serve una utility per parsare questi dati',
      'scrivimi qualcosa che formatta le date in italiano',
      'give me a helper to parse these records',
      'write a clean function to format dates',
    ],
  },
  {
    choice: 'conversation_reply',
    samples: [
      'va bene continuiamo cosi per adesso',
      'che differenza ce tra rest e graphql',
      'qual e il vantaggio principale di questa scelta',
      'what is the main difference between rest and graphql',
      'sounds good lets keep going like this',
    ],
  },
];

type SparseVector = Map<string, number>;
let cachedPrototypeVectors: Array<{ choice: PreRouteChoice; vec: SparseVector }> | null = null;

function buildCharNgramVector(text: string): SparseVector {
  const norm = ` ${text.toLowerCase().replace(/[^a-z0-9àèéìòùç\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const vec: SparseVector = new Map();
  if (norm.length < 3) return vec;

  const words = norm.trim().split(' ');
  for (const w of words) {
    if (w.length >= 3) {
      const key = `w:${w}`;
      vec.set(key, (vec.get(key) || 0) + 1.4);
    }
  }
  for (let i = 0; i <= norm.length - 3; i += 1) {
    const tri = norm.slice(i, i + 3);
    vec.set(tri, (vec.get(tri) || 0) + 1);
  }
  let normSq = 0;
  for (const v of vec.values()) normSq += v * v;
  const inv = normSq > 0 ? 1 / Math.sqrt(normSq) : 0;
  if (inv > 0) {
    for (const [k, v] of vec.entries()) vec.set(k, v * inv);
  }
  return vec;
}

function cosineSparse(a: SparseVector, b: SparseVector): number {
  let dot = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [k, v] of small.entries()) {
    const bv = large.get(k);
    if (bv) dot += v * bv;
  }
  return dot;
}

function getPrototypeVectors(): Array<{ choice: PreRouteChoice; vec: SparseVector }> {
  if (!cachedPrototypeVectors) {
    cachedPrototypeVectors = [];
    for (const group of INTENT_PROTOTYPES) {
      for (const sample of group.samples) {
        cachedPrototypeVectors.push({
          choice: group.choice,
          vec: buildCharNgramVector(sample),
        });
      }
    }
  }
  return cachedPrototypeVectors;
}

function resolveUncertainIntentSemantically(
  prompt: string,
  mode: 'chat' | 'agent'
): { choice: PreRouteChoice; score: number; margin: number } | null {
  if (prompt.length < 8) return null;
  const queryVec = buildCharNgramVector(prompt);
  if (queryVec.size === 0) return null;

  const bestByChoice = new Map<PreRouteChoice, number>();
  for (const proto of getPrototypeVectors()) {
    if (mode === 'chat' && proto.choice === 'read_only_inquiry') continue;
    const sim = cosineSparse(queryVec, proto.vec);
    const prev = bestByChoice.get(proto.choice) || 0;
    if (sim > prev) bestByChoice.set(proto.choice, sim);
  }

  const ranked = Array.from(bestByChoice.entries()).sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) return null;
  const [topChoice, topScore] = ranked[0];
  const secondScore = ranked[1]?.[1] ?? 0;
  const margin = topScore - secondScore;
  if (topScore < 0.22 || margin < 0.04) return null;
  return { choice: topChoice, score: topScore, margin };
}

/**
 * Pre-router locale ispirato al paradigma SystemOne (Skejja):
 * 1) valuta segnali booleani indipendenti e calibrati (Noul) invece di catene if/else opache o catch-all;
 * 2) assegna un punteggio ordinale di complessità (Score 1..3);
 * 3) restituisce budget RAG, numCtx, maxTokens, classe modello e protezioni conservative.
 */
const BOOK_OR_PROSE_INTENT_RE =
  /\b(?:libro|book|capitol[oi]|chapter|chapters|manuale|manual|romanzo|racconto|storia|saggio|ebook|prefazione|introduzione|scaletta|outline|narrative|prose|story|essay)\b/i;

const WEB_APP_CLUE_RE =
  /\b(?:html|css|sito\s*web|website|webpage|web\s*app|react|vue|tailwind|frontend|api|endpoint|server|database|typescript|javascript|python|rust)\b/i;

const EMBEDDING_ROLE_RE =
  /(?:\b(?:chunking|embeddings|vectoriz[a-z]*|vettorizz[a-z]*)\b|\b(?:calcol[a-z]*|gener[a-z]*|comput[a-z]*|crea[a-z]*)\s+(?:gli\s+|le\s+|local\s+)?embeddings?\b|\b(?:divid[a-z]*|spezz[a-z]*|split)\b[^.\n]{0,48}\bchunks?\b|\bindicizz[a-z]*\b[^.\n]{0,40}\b(?:rag|embeddings?|chunks?)\b)/i;

const HTML_MEDIA_EMBED_RE = /\b(?:youtube|vimeo|iframe|video\s+player|<embed\b|<video\b)\b/i;

const LINT_ROLE_RE =
  /(?:\b(?:npm|pnpm|yarn)\s+run\s+lint\b|\b(?:npx\s+)?(?:eslint|stylelint|markdownlint|flake8|pylint)\b|\bruff\s+check\b|\bcargo\s+clippy\b|\bprettier\s+--check\b|\btsc\s+--noemit\b|\blinting\b|\b(?:esegui|lancia|controlla|verifica|run|check)\s+(?:il\s+|lo\s+|la\s+)?lint\b)/i;

const TEST_GEN_ROLE_RE =
  /(?:\b(?:scrivi|genera|aggiungi|crea|write|generate|add|create)\s+(?:dei\s+|alcuni\s+|nuovi\s+|\d+\s+|i\s+|gli\s+|some\s+|new\s+|the\s+)?(?:unit\s+tests?|test\s+unitari|test\s+cases?|casi\s+di\s+test|test\s+di\s+regressione|regression\s+tests?)\b|\bunit\s+test\s+suite\s+(?:per|for)\b)/i;

const PRIMARY_BUG_OR_BUILD_FIX_RE =
  /\b(?:build\s+rossa|correggi\s+(?:il\s+|la\s+)?(?:bug|build|errore|causa)|fix\s+(?:the\s+)?(?:bug|broken\s+build|compilation))\b/i;

export function detectSpecializedLowVramCategory(
  prompt: string
): 'lint' | 'test_gen' | 'embedding' | null {
  const trimmed = prompt.trim();
  if (!trimmed || FULL_CREATION_OR_REWRITE_RE.test(trimmed)) return null;

  if (
    EMBEDDING_ROLE_RE.test(trimmed) &&
    !(HTML_MEDIA_EMBED_RE.test(trimmed) && !/\b(?:rag|chunks?|chunking|vector|vettor)\b/i.test(trimmed))
  ) {
    return 'embedding';
  }

  if (LINT_ROLE_RE.test(trimmed) && !PRIMARY_BUG_OR_BUILD_FIX_RE.test(trimmed)) {
    return 'lint';
  }

  if (TEST_GEN_ROLE_RE.test(trimmed) && !PRIMARY_BUG_OR_BUILD_FIX_RE.test(trimmed)) {
    return 'test_gen';
  }

  return null;
}

const SAMPLING_PROFILES: Record<TaskCategory, Omit<TaskSamplingProfile, 'category'>> = {
  book_document: { temperature: 0.62, repeatPenalty: 1.16, repeatLastN: 256 },
  coding: { temperature: 0.12, repeatPenalty: 1.07, repeatLastN: 128 },
  analysis: { temperature: 0.28, repeatPenalty: 1.1, repeatLastN: 192 },
  conversation: { temperature: 0.5, repeatPenalty: 1.12, repeatLastN: 192 },
  greeting: { temperature: 0.4, repeatPenalty: 1.08, repeatLastN: 64 },
  // Ruoli a bassa VRAM (§3.5): deterministici e con contesto piccolo.
  lint: { temperature: 0.05, repeatPenalty: 1.05, repeatLastN: 96 },
  test_gen: { temperature: 0.15, repeatPenalty: 1.07, repeatLastN: 128 },
  embedding: { temperature: 0.1, repeatPenalty: 1.05, repeatLastN: 96 },
};

export function resolveTaskSamplingProfile(params: {
  prompt: string;
  choice: PreRouteChoice;
  shouldGenerateCode: boolean;
  isReadOnlyInquiry: boolean;
  preferSurgicalPatch?: boolean;
}): TaskSamplingProfile {
  const { prompt, choice, shouldGenerateCode, isReadOnlyInquiry, preferSurgicalPatch } = params;
  const trimmed = prompt.trim();

  if (choice === 'pure_greeting') {
    return { category: 'greeting', ...SAMPLING_PROFILES.greeting };
  }

  const specializedRole = detectSpecializedLowVramCategory(trimmed);
  if (specializedRole) {
    return { category: specializedRole, ...SAMPLING_PROFILES[specializedRole] };
  }

  const isPdfBuild = isBookPdfAssemblyRequest(trimmed);
  if (isPdfBuild) {
    return {
      category: 'coding',
      temperature: 0.1,
      repeatPenalty: SAMPLING_PROFILES.coding.repeatPenalty,
      repeatLastN: SAMPLING_PROFILES.coding.repeatLastN,
    };
  }

  const isBookProse =
    !isReadOnlyInquiry &&
    BOOK_OR_PROSE_INTENT_RE.test(trimmed) &&
    !WEB_APP_CLUE_RE.test(trimmed) &&
    !CODE_SYNTAX_CLUE_RE.test(trimmed);

  if (isBookProse) {
    return { category: 'book_document', ...SAMPLING_PROFILES.book_document };
  }

  if (choice === 'read_only_inquiry' || choice === 'web_lookup_analysis' || isReadOnlyInquiry) {
    return { category: 'analysis', ...SAMPLING_PROFILES.analysis };
  }

  if (shouldGenerateCode || choice === 'project_modification' || choice === 'code_generation') {
    return {
      category: 'coding',
      temperature: preferSurgicalPatch ? 0.1 : SAMPLING_PROFILES.coding.temperature,
      repeatPenalty: SAMPLING_PROFILES.coding.repeatPenalty,
      repeatLastN: SAMPLING_PROFILES.coding.repeatLastN,
    };
  }

  return { category: 'conversation', ...SAMPLING_PROFILES.conversation };
}

export function evaluatePromptRoute(input: PreRouteInput): PreRouteDecision {
  const trimmed = input.prompt.trim();
  const hasAttachments = Boolean(input.hasAttachments || input.hasImages);
  const hasImages = Boolean(input.hasImages);
  const hasAtMentions = Boolean(input.hasAtMentions || /(?:^|\s)@[a-z0-9_./-]+/i.test(trimmed));
  const forceRag = /\B@rag\b/i.test(trimmed);
  const explicitUrls = input.explicitUrls ?? extractExternalUrls(trimmed);
  const implicitQueriesCount =
    typeof input.implicitQueriesCount === 'number'
      ? input.implicitQueriesCount
      : explicitUrls.length === 0
        ? extractImplicitExternalQueries(trimmed).queries.length
        : 0;
  const mode = input.mode ?? 'chat';
  const deepLoopLevel = input.deepLoopLevel ?? 'off';

  const isSlashCommand = trimmed.startsWith('/');
  const pureGreeting =
    !hasAttachments &&
    !hasAtMentions &&
    !isSlashCommand &&
    explicitUrls.length === 0 &&
    isPureGreetingPrompt(trimmed);

  const explicitCodeReq = isExplicitCodeGenerationRequest(trimmed);
  const hasCodeClues = CODE_SYNTAX_CLUE_RE.test(trimmed);
  const hasWorkspaceClues = hasAtMentions || hasAttachments || WORKSPACE_EDIT_CLUE_RE.test(trimmed);
  const isAnalyticalQuestion = ANALYTICAL_QUESTION_RE.test(trimmed);
  const hasSurgicalVerb = SURGICAL_FIX_RE.test(trimmed);
  const isErrorDiagnosisFix = ERROR_DIAGNOSIS_FIX_RE.test(trimmed);
  const isAgentFeedbackFix = mode === 'agent' && AGENT_FEEDBACK_FIX_RE.test(trimmed);
  const isExplicitContinuation = mode === 'agent' && EXPLICIT_CONTINUATION_RE.test(trimmed);
  const hasFullRewriteCue = FULL_CREATION_OR_REWRITE_RE.test(trimmed);
  const hasDestructiveCue = DESTRUCTIVE_BULK_RE.test(trimmed);
  const trivialPrompt = isTrivialPrompt(trimmed);
  const heavyScope =
    HEAVY_SCOPE_CLUE_RE.test(trimmed) ||
    trimmed.length >= 320 ||
    trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0).length >= 5;

  // --- 1. NOUL: probabilità calibrate indipendenti (+ micro-bias da calibrazione locale) ---
  const cal = loadPreRouteCalibration();
  const greetingOnly = pureGreeting ? 0.96 : 0;

  let codeScore = 0.08 + cal.codeGeneration;
  if (explicitCodeReq) codeScore += 0.68;
  if (hasSurgicalVerb) codeScore += 0.55;
  if (isErrorDiagnosisFix || isAgentFeedbackFix) codeScore += 0.55;
  if (isExplicitContinuation) codeScore += 0.55;
  if (isBookPdfAssemblyRequest(trimmed)) codeScore += 0.45;
  if (hasCodeClues) codeScore += 0.22;
  if (hasAttachments && !isAnalyticalQuestion) codeScore += 0.14;
  if (mode === 'agent' && !pureGreeting) codeScore += 0.12;
  if (explicitUrls.length > 0 && isAnalyticalQuestion && !explicitCodeReq) codeScore -= 0.35;
  if (
    isAnalyticalQuestion &&
    !explicitCodeReq &&
    !hasSurgicalVerb &&
    !isErrorDiagnosisFix &&
    !isAgentFeedbackFix
  ) {
    codeScore -= 0.28;
  }
  if (pureGreeting) codeScore = 0;
  const codeGeneration = clamp01(codeScore);

  let webScore = 0;
  if (explicitUrls.length > 0) {
    webScore = 0.98;
  } else if (implicitQueriesCount > 0) {
    webScore = clamp01(0.78 + cal.webLookup);
  } else if (/\b(?:sito|website|url|link|pagina web|github)\b/i.test(trimmed) && !hasWorkspaceClues) {
    webScore = clamp01(0.42 + cal.webLookup);
  }
  const webLookup = clamp01(webScore);

  let projectScore = 0.05;
  if (isSlashCommand || hasAtMentions) projectScore += 0.85;
  if (
    hasWorkspaceClues ||
    isErrorDiagnosisFix ||
    isAgentFeedbackFix ||
    isExplicitContinuation
  ) {
    projectScore += 0.45;
  }
  if (mode === 'agent' && !pureGreeting) projectScore += 0.3;
  if (explicitUrls.length > 0 && !hasWorkspaceClues && mode === 'chat') projectScore -= 0.25;
  if (pureGreeting) projectScore = 0;
  const projectContextNeeded = clamp01(projectScore);

  let readOnlyScore = 0.05 + cal.readOnlyInquiry;
  if (
    !pureGreeting &&
    !isSlashCommand &&
    isAnalyticalQuestion &&
    !isErrorDiagnosisFix &&
    !isAgentFeedbackFix
  ) {
    readOnlyScore += 0.55;
  }
  if (trimmed.endsWith('?')) readOnlyScore += 0.16;
  if (
    !explicitCodeReq &&
    !hasSurgicalVerb &&
    !isErrorDiagnosisFix &&
    !isAgentFeedbackFix &&
    !isExplicitContinuation &&
    !hasFullRewriteCue &&
    !hasDestructiveCue
  ) {
    readOnlyScore += 0.18;
  }
  if (
    explicitCodeReq ||
    hasSurgicalVerb ||
    isErrorDiagnosisFix ||
    isAgentFeedbackFix ||
    isExplicitContinuation ||
    hasFullRewriteCue ||
    hasDestructiveCue
  ) {
    readOnlyScore -= 0.45;
  }
  if (pureGreeting) readOnlyScore = 0;
  const readOnlyInquiry = clamp01(readOnlyScore);

  let surgicalScore = 0.1;
  if (hasSurgicalVerb) surgicalScore += 0.6;
  if (hasCodeClues || hasAtMentions) surgicalScore += 0.15;
  if (trivialPrompt && !hasFullRewriteCue) surgicalScore += 0.12;
  if (hasFullRewriteCue || heavyScope || pureGreeting) surgicalScore -= 0.45;
  const surgicalPatchOnly = clamp01(surgicalScore);

  let destructiveScore = 0.04;
  if (hasDestructiveCue) destructiveScore += 0.82;
  if (/\b(?:tutti i file|all files|entire repo|intero progetto)\b/i.test(trimmed)) {
    destructiveScore += 0.18;
  }
  const destructiveOrBulkAction = clamp01(destructiveScore);

  let swarmScore = 0.05;
  if (!hasImages && codeGeneration >= ACTION_THRESHOLDS.codeGenerationChat) {
    if (!trivialPrompt) swarmScore += 0.45;
    if (heavyScope) swarmScore += 0.35;
    if (deepLoopLevel === 'max') swarmScore += 0.1;
  }
  if (pureGreeting || (explicitUrls.length > 0 && !explicitCodeReq) || readOnlyInquiry >= ACTION_THRESHOLDS.readOnlyInquiry) {
    swarmScore = 0;
  }
  const multiStepSwarm = clamp01(swarmScore);

  const noul: PreRouteNoulScores = {
    greetingOnly,
    codeGeneration,
    webLookup,
    projectContextNeeded,
    multiStepSwarm,
    readOnlyInquiry,
    surgicalPatchOnly,
    destructiveOrBulkAction,
  };

  // --- 2. SCORE: scala ordinale di complessità (1 = semplice/atomico, 2 = medio, 3 = ampio) ---
  const isReadOnlyInquiry =
    mode === 'agent' &&
    noul.readOnlyInquiry >= ACTION_THRESHOLDS.readOnlyInquiry &&
    noul.codeGeneration < ACTION_THRESHOLDS.codeGenerationAgent;

  const complexityScore: 1 | 2 | 3 =
    pureGreeting || (explicitUrls.length > 0 && !explicitCodeReq) || isReadOnlyInquiry
      ? 1
      : heavyScope || multiStepSwarm >= ACTION_THRESHOLDS.multiStepSwarm
        ? 3
        : !trivialPrompt || hasAttachments || implicitQueriesCount > 0
          ? 2
          : 1;

  // --- 3. CHOICE: selezione basata solo sulle azioni concrete che superano la soglia calibrata ---
  const codeThreshold =
    mode === 'agent'
      ? ACTION_THRESHOLDS.codeGenerationAgent
      : ACTION_THRESHOLDS.codeGenerationChat;

  const shouldGenerateCode = !isReadOnlyInquiry && noul.codeGeneration >= codeThreshold;
  const shouldFetchWeb = noul.webLookup >= ACTION_THRESHOLDS.webLookup;
  const preferSurgicalPatch =
    shouldGenerateCode && noul.surgicalPatchOnly >= ACTION_THRESHOLDS.surgicalPatchOnly;

  let choice: PreRouteChoice = 'conversation_reply';
  // Nessuna azione concreta ha superato la soglia: mantiene confidenza nella zona grigia (< 0.60)
  // cosi il classificatore semantico leggero può disambiguare senza penalizzare le frasi ovvie.
  let winningMargin = mode === 'agent' ? 0.04 : 0.08;

  if (noul.greetingOnly >= ACTION_THRESHOLDS.greetingOnly) {
    choice = 'pure_greeting';
    winningMargin = noul.greetingOnly - ACTION_THRESHOLDS.greetingOnly;
  } else if (shouldFetchWeb && !shouldGenerateCode) {
    choice = 'web_lookup_analysis';
    winningMargin = noul.webLookup - ACTION_THRESHOLDS.webLookup;
  } else if (isReadOnlyInquiry) {
    choice = 'read_only_inquiry';
    winningMargin = noul.readOnlyInquiry - ACTION_THRESHOLDS.readOnlyInquiry;
  } else if (shouldGenerateCode && noul.projectContextNeeded >= ACTION_THRESHOLDS.projectContextNeeded) {
    choice = 'project_modification';
    winningMargin = Math.min(
      noul.codeGeneration - codeThreshold,
      noul.projectContextNeeded - ACTION_THRESHOLDS.projectContextNeeded
    );
  } else if (shouldGenerateCode) {
    choice = 'code_generation';
    winningMargin = noul.codeGeneration - codeThreshold;
  }

  const confidence = clamp01(0.5 + winningMargin);
  let isUncertain = confidence < 0.6;
  let semanticFallbackChoice: PreRouteChoice | undefined;
  let resolvedShouldGenerateCode = shouldGenerateCode;
  let resolvedIsReadOnlyInquiry = isReadOnlyInquiry;
  let resolvedPreferSurgicalPatch = preferSurgicalPatch;

  // Attiva il classificatore semantico leggero SOLO sui casi incerti della zona grigia (< 0.5 ms in-memory)
  if (isUncertain && !pureGreeting && !isSlashCommand && explicitUrls.length === 0) {
    const semanticHit = resolveUncertainIntentSemantically(trimmed, mode);
    if (semanticHit) {
      semanticFallbackChoice = semanticHit.choice;
      if (semanticHit.choice === 'read_only_inquiry' && mode === 'agent') {
        choice = 'read_only_inquiry';
        resolvedIsReadOnlyInquiry = true;
        resolvedShouldGenerateCode = false;
        resolvedPreferSurgicalPatch = false;
      } else if (
        semanticHit.choice === 'project_modification' ||
        semanticHit.choice === 'code_generation'
      ) {
        choice =
          mode === 'agent' || noul.projectContextNeeded >= ACTION_THRESHOLDS.projectContextNeeded
            ? 'project_modification'
            : 'code_generation';
        resolvedIsReadOnlyInquiry = false;
        resolvedShouldGenerateCode = true;
      } else if (semanticHit.choice === 'conversation_reply') {
        choice = 'conversation_reply';
        resolvedIsReadOnlyInquiry = false;
        resolvedShouldGenerateCode = false;
        resolvedPreferSurgicalPatch = false;
      }
      if (semanticHit.margin >= 0.08) {
        isUncertain = false;
      }
    }
  }

  // --- 4. BUDGETS: RAG, modello, finestra contesto e protezioni anti-irreversibilità ---
  const ragBudget: RagBudget =
    pureGreeting ||
    (explicitUrls.length > 0 && noul.projectContextNeeded < ACTION_THRESHOLDS.projectContextNeeded && !forceRag) ||
    (hasAtMentions && !forceRag && trivialPrompt)
      ? 'none'
      : forceRag || (complexityScore >= 2 && !resolvedIsReadOnlyInquiry)
        ? 'full'
        : 'light';

  const samplingProfile = resolveTaskSamplingProfile({
    prompt: trimmed,
    choice,
    shouldGenerateCode: resolvedShouldGenerateCode,
    isReadOnlyInquiry: resolvedIsReadOnlyInquiry,
    preferSurgicalPatch: resolvedPreferSurgicalPatch,
  });
  const taskCategory = samplingProfile.category;
  const isLowVramSpecializedRole =
    taskCategory === 'lint' || taskCategory === 'test_gen' || taskCategory === 'embedding';

  const preferredModelTier: PreferredModelTier =
    pureGreeting ||
    isLowVramSpecializedRole ||
    (!resolvedShouldGenerateCode && complexityScore === 1)
      ? 'fast_local'
      : complexityScore === 3 || multiStepSwarm >= ACTION_THRESHOLDS.multiStepSwarm
        ? 'reasoning_heavy'
        : 'balanced';

  const recommendedNumCtx =
    pureGreeting
      ? 2048
      : complexityScore === 3
        ? 8192
        : complexityScore === 2 || shouldFetchWeb || mode === 'agent'
          ? 4096
          : 2048;

  const recommendedMaxTokens =
    pureGreeting
      ? 256
      : choice === 'conversation_reply'
        ? 768
        : resolvedIsReadOnlyInquiry || choice === 'web_lookup_analysis' || resolvedPreferSurgicalPatch
          ? 1024
          : 1536;

  const allowSwarmDecomposition =
    !isUncertain &&
    !hasImages &&
    resolvedShouldGenerateCode &&
    complexityScore >= 2 &&
    noul.multiStepSwarm >= ACTION_THRESHOLDS.multiStepSwarm;

  // L'incertezza del classificatore NON sospende l'auto-esecuzione: unico guardrail è la
  // reale pericolosità/distruttività del piano. Evita il falso blocco "Protezione Pre-Router".
  const allowAutoExecution =
    noul.destructiveOrBulkAction < ACTION_THRESHOLDS.destructiveOrBulkAction;

  const recommendedMaxPasses =
    !resolvedShouldGenerateCode || complexityScore === 1 || deepLoopLevel === 'off'
      ? 1
      : deepLoopLevel === 'eco'
        ? 2
        : 3;

  const recommendedMaxAuditCycles =
    !resolvedShouldGenerateCode || isUncertain || deepLoopLevel === 'off'
      ? 0
      : deepLoopLevel === 'eco'
        ? 1
        : 2;

  return {
    choice,
    confidence,
    isUncertain,
    complexityScore,
    noul,
    explicitUrls,
    implicitQueriesCount,
    shouldGenerateCode: resolvedShouldGenerateCode,
    shouldFetchWeb,
    isReadOnlyInquiry: resolvedIsReadOnlyInquiry,
    preferSurgicalPatch: resolvedPreferSurgicalPatch,
    allowSwarmDecomposition,
    allowAutoExecution,
    semanticFallbackChoice,
    ragBudget,
    preferredModelTier,
    taskCategory,
    samplingProfile,
    recommendedNumCtx,
    recommendedMaxTokens,
    recommendedMaxPasses,
    recommendedMaxAuditCycles,
  };
}

import { AgentChatMessage, Language, ProjectContextPayload } from '../types';
import { ActiveFileSnippet } from './agentContextGuard';

const BOOK_PDF_ASSEMBLY_RE = /\b(?:pdf|portable document format)\b/i;
const BOOK_CONTENT_RE =
  /\b(?:libro|book|capitol[oi]|chapter|chapters|\.md|markdown|contenuti|contents|indice|table of contents)\b/i;

export function isBookPdfAssemblyRequest(request: string): boolean {
  return (
    BOOK_PDF_ASSEMBLY_RE.test(request) &&
    BOOK_CONTENT_RE.test(request) &&
    /\b(?:genera|crea|produci|unisci|integra|combina|compila|esporta|genera|generate|create|merge|integrate|combine|compile|export|build|single|one|tutti|tutte|all)\b/i.test(
      request
    )
  );
}

function isShortContinuation(request: string): boolean {
  const normalized = request.trim().toLowerCase();
  return (
    normalized.length <= 80 &&
    (/^(?:riprova|riprovaci|retry|try again|again|continua|prosegui|continue)\b/i.test(
      normalized
    ) ||
      /^(?:build_pdf\.py|pdf|pdf libro|genera pdf)$/i.test(normalized))
  );
}

function isMissingPdfFeedback(request: string): boolean {
  return (
    /\b(?:pdf|libro|book)\b/i.test(request) &&
    /\b(?:non|not|manca|missing|creato|generated|fatto|done|realizzato)\b/i.test(request)
  );
}

function isPdfBuilderReference(request: string): boolean {
  return /^(?:build_pdf\.py|pdf|pdf libro|genera pdf)$/i.test(request.trim());
}

/**
 * Makes terse retries actionable while keeping the latest explicit request authoritative.
 */
export function resolveAgentFollowUpRequest(
  request: string,
  previousMessages: AgentChatMessage[],
  language: Language
): string {
  if (!isShortContinuation(request)) return request;

  const previousUserRequests = previousMessages
    .filter((message) => message.role === 'user' && !message.isError)
    .map((message) => message.content.trim())
    .filter(Boolean);
  if (previousUserRequests.length === 0) return request;

  const lastPreviousRequest = previousUserRequests[previousUserRequests.length - 1];
  const isCurrentPdfBuilderReference = isPdfBuilderReference(request);
  const previousPdfRequest = [...previousUserRequests]
    .reverse()
    .find((message) => isBookPdfAssemblyRequest(message));

  if (isCurrentPdfBuilderReference && previousPdfRequest) {
    const feedback = [...previousUserRequests]
      .reverse()
      .find((message) => isMissingPdfFeedback(message));
    const feedbackText = feedback ? `Latest feedback: "${feedback}".` : '';
    return language === 'en'
      ? `Complete the unfinished PDF deliverable from the user's request: "${previousPdfRequest}". ${feedbackText} Create or update build_pdf.py, then run it. Produce one PDF containing every chapter Markdown file in the project in natural/numeric chapter order, with a generated table of contents at the beginning. Do not substitute edits to individual chapters for the PDF deliverable.`
      : `Completa il PDF ancora mancante richiesto dall'utente: "${previousPdfRequest}". ${feedbackText} Crea o aggiorna build_pdf.py e poi eseguilo. Produci un solo PDF con tutti i capitoli Markdown del progetto in ordine naturale/numerico, iniziando con un indice dei contenuti generato. Non sostituire il PDF con modifiche ai singoli capitoli.`;
  }

  if (/^(?:riprova|riprovaci|retry|try again|again|continua|prosegui|continue)\b/i.test(request.trim())) {
    if (
      previousPdfRequest &&
      (isMissingPdfFeedback(lastPreviousRequest) ||
        isPdfBuilderReference(lastPreviousRequest))
    ) {
      return language === 'en'
        ? `Retry the original PDF task, which is still incomplete: "${previousPdfRequest}". Create or update build_pdf.py, run it, and produce one PDF containing all chapter Markdown files in natural/numeric order with a table of contents at the beginning. Do not edit chapters instead of creating the PDF.`
        : `Riprova il task PDF originale, ancora incompleto: "${previousPdfRequest}". Crea o aggiorna build_pdf.py, eseguilo e produci un solo PDF con tutti i capitoli Markdown in ordine naturale/numerico e con indice iniziale. Non modificare i capitoli al posto di creare il PDF.`;
    }
    return lastPreviousRequest;
  }

  return request;
}

/**
 * Riassume gli ultimi turni di conversazione del progetto così l'LLM può continuare
 * lo stesso task anche dopo chiusura/riapertura dell'app o del workspace.
 */
export function formatRecentAgentHistoryForPrompt(
  messages: AgentChatMessage[],
  maxMessages = 6,
  maxTotalChars = 1800
): string {
  const relevant = messages.filter(
    (m) =>
      (m.role === 'user' || m.role === 'assistant') &&
      !m.isError &&
      m.plan?.status !== 'error' &&
      m.plan?.status !== 'cancelled' &&
      m.content.trim()
  );
  if (relevant.length === 0) return '';

  const olderUserRules = relevant
    .slice(0, Math.max(0, relevant.length - maxMessages))
    .filter(
      (m) =>
        m.role === 'user' &&
        /\b(?:almeno|sempre|mai|non\s+deve|obbligator|strictly|always|never|at\s+least|must|outline\.md)\b/i.test(
          m.content
        )
    )
    .slice(-2)
    .map((m) => `[Standing Constraint]: ${m.content.replace(/\s+/g, ' ').trim().slice(0, 180)}`);

  const recent = relevant.slice(-maxMessages);
  const lines: string[] = [...olderUserRules];
  let total = lines.reduce((acc, l) => acc + l.length, 0);

  for (const msg of recent) {
    const roleLabel = msg.role === 'user' ? 'User' : 'Assistant';
    const rawBody = msg.content.replace(/\s+/g, ' ').trim();
    const maxPerMsg = msg.role === 'user' ? 360 : 280;
    const clipped =
      rawBody.length > maxPerMsg ? `${rawBody.slice(0, maxPerMsg)}...` : rawBody;
    const filesHint =
      msg.plan && msg.plan.files.length > 0
        ? ` [files: ${msg.plan.files.map((f) => f.path).join(', ')}]`
        : '';
    const line = `[${roleLabel}]: ${clipped}${filesHint}`;
    if (total + line.length > maxTotalChars && lines.length > 0) break;
    lines.push(line);
    total += line.length;
  }

  return lines.join('\n');
}

/**
 * Costruisce il System Prompt dettagliato per Syndicate AI in modalità Agent autonoma su filesystem locale.
 */
export function buildAgentSystemPrompt(
  context: ProjectContextPayload,
  language: Language
): string {
  const replyLang = language === 'en' ? 'English' : 'Italian';
  const now = new Date();
  const currentDateIso = now.toISOString().slice(0, 10);
  const currentYear = now.getFullYear();
  const commitsBlock =
    context.recentCommits.length > 0
      ? context.recentCommits.join('\n')
      : '(no git commits yet)';

  return [
    'You are Syndicate AI, an autonomous coding & technical writing agent working on a local project.',
    `Current date: ${currentDateIso} (current year: ${currentYear}). Always use ${currentYear} for current copyright/dates/latest info.`,
    'You have sandboxed access to the project filesystem, Git checkpoints, and a whitelisted terminal.',
    '',
    'Current project context:',
    `Project structure (${context.fileCount} files, ${context.totalLines} lines):`,
    context.treeText,
    '',
    'Recent changes (last 5 git commits):',
    commitsBlock,
    ...(context.projectRules
      ? ['', '=== PROJECT RULES (.syndrules / AGENTS.md) — MUST FOLLOW ===', context.projectRules]
      : []),
    '',
    'Rules:',
    '1. Only inspect/modify/create real project files using exact relative paths from the project tree (NEVER invent `relative/path/to/...` or touch `.git`).',
    '2. NEVER output `git add`, `git commit`, or `git init` commands (Syndicate AI handles checkpoints & commits automatically).',
    '3. Keep output strictly action-focused — skip verbose reasoning essays and never explain code line by line.',
    '4. Deliver complete, substantive work end-to-end (real APIs/error states/styling for apps; rich structured Markdown content with concrete details for books/manuals) rather than partial stubs or placeholder ellipses.',
    `5. Reply summaries concisely in ${replyLang} (1-2 sentences). Never invent APIs or leave TODO placeholders.`,
  ].join('\n');
}

const DOC_BOOK_INTENT_RE =
  /\b(libro|book|manuale|manual|capitolo|capitoli|chapter|chapters|scaletta|indice|outline|ebook|romanzo|articolo|tesi|saggio|guida|pdf)\b/i;
export const WEB_UI_INTENT_RE =
  /\b(html|css|sito\s*web|website|webpage|web\s*app(?:lication)?|webapp|app\s*web|pagina\s*web|dashboard|interfaccia\s*web|frontend|react|next\.?js|vue|tailwind|browser|dom|landing)\b/i;

export type RequestedTechStack = 'php' | 'python' | 'typescript' | 'node' | 'rust' | 'go' | null;

const EXPLICIT_PHP_RE = /\b(?:php|laravel|symfony|composer|wordpress|\.php)\b/i;
const EXPLICIT_PYTHON_RE = /\b(?:python|python3|fastapi|flask|django|streamlit|pytest|uvicorn|\.py)\b/i;
const EXPLICIT_TYPESCRIPT_RE = /\b(?:typescript|tsx|ts-node|tsconfig|next\.?js|vite\s*\+?\s*ts|\.tsx?)\b/i;
const EXPLICIT_NODE_RE = /\b(?:node\.?js|nodejs|express(?:\.js)?|fastify|nestjs|koa|npm\s+project|package\.json)\b/i;
const EXPLICIT_RUST_RE = /\b(?:rust|cargo|tauri|actix|axum|rocket|\.rs)\b/i;
const EXPLICIT_GO_RE = /\b(?:golang|go\s+mod|gin|fiber|echo\s+server|\.go)\b/i;
const EXPLICIT_BACKEND_NEED_RE =
  /\b(?:database|sqlite|postgres(?:ql)?|mysql|mariadb|mongodb|redis|api\s*server|backend|scraping|websocket|cron|auth(?:entication)?|autenticazione)\b/i;
const EXPLICIT_LIVE_EXTERNAL_DATA_RE =
  /\b(?:dati\s+reali|real[- ]?time\s+data|live\s+(?:data|feed|feeds|quotes?|prices?|api)|yahoo\s+finance|yfinance|api\s+reali|external\s+api|fetch\s+(?:real|live)|scraper|crawler|rss\s+feed)\b/i;

function stripExternalContextForDetection(text: string): string {
  const idx = text.search(/\n===\s*(?:CONTESTO WEB|EXTERNAL WEB)\b/i);
  return idx >= 0 ? text.slice(0, idx) : text;
}

export function detectRequestedTechStack(userRequest: string): RequestedTechStack {
  const cleanReq = stripExternalContextForDetection(userRequest);
  if (EXPLICIT_PYTHON_RE.test(cleanReq)) return 'python';
  if (EXPLICIT_PHP_RE.test(cleanReq)) return 'php';
  if (EXPLICIT_TYPESCRIPT_RE.test(cleanReq)) return 'typescript';
  if (EXPLICIT_NODE_RE.test(cleanReq)) return 'node';
  if (EXPLICIT_RUST_RE.test(cleanReq)) return 'rust';
  if (EXPLICIT_GO_RE.test(cleanReq)) return 'go';
  return null;
}

export function needsServerBackend(userRequest: string): boolean {
  const cleanReq = stripExternalContextForDetection(userRequest);
  return EXPLICIT_BACKEND_NEED_RE.test(cleanReq) || EXPLICIT_LIVE_EXTERNAL_DATA_RE.test(cleanReq);
}

export function isGreenfieldWebAppRequest(
  userRequest: string,
  projectPaths: string[]
): boolean {
  const cleanReq = stripExternalContextForDetection(userRequest);
  if (!WEB_UI_INTENT_RE.test(cleanReq)) return false;
  if (detectRequestedTechStack(cleanReq) !== null || needsServerBackend(cleanReq)) {
    return false;
  }
  const meaningful = projectPaths.filter((p) => {
    const clean = p.trim().toLowerCase();
    return clean && clean !== '.gitignore' && !clean.startsWith('.syndai/') && !clean.startsWith('.git/');
  });
  const hasPkgOrHtml = meaningful.some(
    (p) => /(?:^|\/)package\.json$/i.test(p) || /\.html?$/i.test(p)
  );
  if (hasPkgOrHtml) return false;
  return meaningful.length <= 2;
}

function isDocumentWritingTask(
  userRequest: string,
  context: ProjectContextPayload
): boolean {
  if (WEB_UI_INTENT_RE.test(userRequest)) return false;
  const hasExistingHtml = context.mainFiles.some((f) => /\.html?$/i.test(f.path));
  if (
    hasExistingHtml &&
    !/\b(pdf|libro|book|manuale|manual|capitolo|capitoli|chapter|chapters|scaletta|indice|ebook|romanzo|tesi|saggio|guida)\b/i.test(
      userRequest
    )
  ) {
    return false;
  }
  return DOC_BOOK_INTENT_RE.test(userRequest);
}

function pickPromptExamplePaths(
  userRequest: string,
  context: ProjectContextPayload
): {
  isDocTask: boolean;
  isGreenfieldWebApp: boolean;
  examplePath: string;
  readExamplePath: string;
  mkdirExamplePath: string;
  cmdExample: string;
} {
  const isDocTask = isDocumentWritingTask(userRequest, context);
  if (isDocTask) {
    const isPdfAssembly = isBookPdfAssemblyRequest(userRequest);
    return {
      isDocTask: true,
      isGreenfieldWebApp: false,
      examplePath: isPdfAssembly ? 'build_pdf.py' : 'chapters/01_intro.md',
      readExamplePath: 'outline.md',
      mkdirExamplePath: 'chapters',
      cmdExample: isPdfAssembly ? 'python3 build_pdf.py' : 'python3 -m py_compile build_pdf.py',
    };
  }
  const treePaths = context.treeText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('('));
  const isGreenfieldWebApp = isGreenfieldWebAppRequest(userRequest, [
    ...treePaths,
    ...context.mainFiles.map((f) => f.path),
  ]);
  if (isGreenfieldWebApp) {
    return {
      isDocTask: false,
      isGreenfieldWebApp: true,
      examplePath: 'index.html',
      readExamplePath: 'app.js',
      mkdirExamplePath: 'assets',
      cmdExample: 'node --check app.js',
    };
  }
  const requestedStack = detectRequestedTechStack(userRequest);
  if (requestedStack === 'php') {
    return {
      isDocTask: false,
      isGreenfieldWebApp: false,
      examplePath: 'index.php',
      readExamplePath: 'index.php',
      mkdirExamplePath: 'src',
      cmdExample: 'php -l index.php',
    };
  }
  if (requestedStack === 'python') {
    return {
      isDocTask: false,
      isGreenfieldWebApp: false,
      examplePath: 'app.py',
      readExamplePath: 'requirements.txt',
      mkdirExamplePath: 'src',
      cmdExample: 'python3 -m py_compile app.py',
    };
  }
  if (requestedStack === 'typescript') {
    return {
      isDocTask: false,
      isGreenfieldWebApp: false,
      examplePath: 'src/index.ts',
      readExamplePath: 'tsconfig.json',
      mkdirExamplePath: 'src',
      cmdExample: 'npx tsc --noEmit',
    };
  }
  if (requestedStack === 'node') {
    return {
      isDocTask: false,
      isGreenfieldWebApp: false,
      examplePath: 'server.js',
      readExamplePath: 'package.json',
      mkdirExamplePath: 'src',
      cmdExample: 'node --check server.js',
    };
  }
  if (requestedStack === 'rust') {
    return {
      isDocTask: false,
      isGreenfieldWebApp: false,
      examplePath: 'src/main.rs',
      readExamplePath: 'Cargo.toml',
      mkdirExamplePath: 'src',
      cmdExample: 'cargo check',
    };
  }
  if (requestedStack === 'go') {
    return {
      isDocTask: false,
      isGreenfieldWebApp: false,
      examplePath: 'main.go',
      readExamplePath: 'go.mod',
      mkdirExamplePath: 'internal',
      cmdExample: 'go build ./...',
    };
  }
  const runtimes = extractRuntimesLine(context.promptContext) || '';
  if (needsServerBackend(userRequest)) {
    if (/\bnode\b/i.test(runtimes) && !/\bpython3?\b/i.test(runtimes)) {
      return {
        isDocTask: false,
        isGreenfieldWebApp: false,
        examplePath: 'server.js',
        readExamplePath: 'package.json',
        mkdirExamplePath: 'src',
        cmdExample: 'node --check server.js',
      };
    }
    if (/\bphp\b/i.test(runtimes) && !/\bpython3?\b/i.test(runtimes)) {
      return {
        isDocTask: false,
        isGreenfieldWebApp: false,
        examplePath: 'index.php',
        readExamplePath: 'composer.json',
        mkdirExamplePath: 'src',
        cmdExample: 'php -l index.php',
      };
    }
    return {
      isDocTask: false,
      isGreenfieldWebApp: false,
      examplePath: 'server.py',
      readExamplePath: 'server.py',
      mkdirExamplePath: 'src',
      cmdExample: 'python3 -m py_compile server.py',
    };
  }
  const firstReal =
    context.mainFiles.find((f) => f.path && f.path !== 'package.json')?.path ||
    context.mainFiles[0]?.path ||
    (/\bpython3?\b/i.test(runtimes) && WEB_UI_INTENT_RE.test(userRequest)
      ? 'server.py'
      : WEB_UI_INTENT_RE.test(userRequest)
        ? 'index.html'
        : 'src/index.ts');
  return {
    isDocTask: false,
    isGreenfieldWebApp: false,
    examplePath: firstReal,
    readExamplePath: firstReal,
    mkdirExamplePath: WEB_UI_INTENT_RE.test(userRequest) ? 'assets' : 'src/utils',
    cmdExample: /\.py$/i.test(firstReal) ? `python3 -m py_compile ${firstReal}` : 'npm test',
  };
}

export function extractRuntimesLine(promptContext: string | undefined): string | undefined {
  if (!promptContext) return undefined;
  return promptContext
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /^Available runtimes:/i.test(line));
}

const PREPLAN_STOPWORDS = new Set([
  'crea', 'genera', 'fai', 'costruisci', 'scrivi', 'modifica', 'aggiorna', 'risolvi',
  'sistema', 'aggiungi', 'rimuovi', 'mostra', 'analizza', 'questa', 'questo', 'quello',
  'come', 'dove', 'perche', 'voglio', 'vorrei', 'che', 'con', 'per', 'una', 'uno',
  'del', 'della', 'dello', 'dei', 'degli', 'delle', 'nel', 'nella', 'sulla', 'sul',
  'make', 'create', 'build', 'write', 'update', 'modify', 'fix', 'solve', 'add',
  'remove', 'with', 'from', 'that', 'this', 'into', 'using', 'please', 'should',
  'web', 'app', 'file', 'files', 'code', 'project', 'progetto',
]);

/**
 * Estrae fino a 4 keyword tecniche significative dalla richiesta per l'esplorazione pre-piano stile Antigravity.
 */
export function extractSearchKeywordsForPrePlan(userRequest: string): string[] {
  const clean = stripExternalContextForDetection(userRequest)
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[^\w.\-/]+/g, ' ');
  const out: string[] = [];
  for (const tok of clean.split(/\s+/)) {
    const t = tok.trim();
    const lower = t.toLowerCase();
    if (lower.length < 3 || PREPLAN_STOPWORDS.has(lower)) continue;
    if (/^\d+$/.test(lower)) continue;
    if (!out.includes(t)) {
      out.push(t);
    }
    if (out.length >= 4) break;
  }
  return out;
}

/**
 * Rileva richieste autenticamente troppo generiche/ambigue su repo esistenti prima di pianificare modifiche cieche.
 */
export function detectAmbiguousAgentRequest(
  userRequest: string,
  fileCount: number,
  language: Language
): { question: string; options: string[] } | null {
  const trimmed = stripExternalContextForDetection(userRequest).trim();
  if (!trimmed || fileCount < 2) return null;
  if (trimmed.length > 55) return null;
  if (
    /@[a-z0-9_./-]+/i.test(trimmed) ||
    /https?:\/\//i.test(trimmed) ||
    /\.[a-z]{1,4}\b/i.test(trimmed) ||
    /\b(?:error|errore|bug|syntaxerror|typeerror|exit\s+1|test|pdf|build|commit)\b/i.test(trimmed)
  ) {
    return null;
  }
  const vagueMatch = /^(?:migliora|sistema|pulisci|aggiorna|ottimizza|rifai|completa|continua\s+il\s+progetto|improve|clean\s*up|refactor|fix\s+it|update\s+project)(?:\s+(?:tutto|il\s+progetto|il\s+codice|questo|everything|this|all|code))?[.!?]*$/i.test(
    trimmed
  );
  if (!vagueMatch) return null;
  return language === 'en'
    ? {
        question: 'Which part of the project should I focus on?',
        options: [
          'Fix bugs & add automated tests across existing files',
          'Refactor UI/UX layout & visual styling cleanly',
          'Inspect project first and propose a concise audit',
        ],
      }
    : {
        question: 'Su quale aspetto del progetto vuoi che mi concentri?',
        options: [
          'Correggi bug, errori runtime e aggiungi test sui file esistenti',
          'Migliora layout UI/UX, grafica e interattività',
          'Analizza prima il progetto in sola lettura e proponi un piano',
        ],
      };
}

/**
 * Riduce la sezione `mainFiles` a max 4 file / 4.000 caratteri quando il blocco RAG fornisce chunk mirati.
 */
export function compressPromptContextForRag(context: ProjectContextPayload): string {
  const runtimesLine = extractRuntimesLine(context.promptContext);
  const parts: string[] = [
    `Project structure (${context.fileCount} files, ${context.totalLines} lines):`,
    ...(runtimesLine ? [runtimesLine.trim()] : []),
    context.treeText,
  ];
  if (context.recentCommits.length > 0) {
    parts.push('', 'Recent commits:', context.recentCommits.join('\n'));
  }
  if (context.projectRules) {
    parts.push('', '=== PROJECT RULES ===', context.projectRules);
  }
  if (context.mainFiles.length > 0) {
    const picked: string[] = [];
    let used = 0;
    for (const mf of context.mainFiles.slice(0, 4)) {
      const cap = Math.min(1200, Math.max(0, 4000 - used));
      if (cap < 200) break;
      const body =
        mf.content.length > cap
          ? `${mf.content.slice(0, cap).replace(/[\uD800-\uDBFF]$/, '')}\n... [truncated]`
          : mf.content;
      picked.push(`--- ${mf.path} ---\n${body}`);
      used += body.length;
    }
    if (picked.length > 0) {
      parts.push('', '=== CORE PROJECT FILES (COMPACT) ===', picked.join('\n\n'));
    }
  }
  return parts.join('\n');
}

/**
 * Costruisce il prompt di Fase 1 (Analisi & Piano d'azione strutturato prima di toccare i file).
 */
export function buildAgentPlanPrompt(
  userRequest: string,
  context: ProjectContextPayload,
  language: Language,
  openFileSnippets: ActiveFileSnippet[] = [],
  conversationHistory = '',
  ragContext = ''
): string {
  const replyLang = language === 'en' ? 'English' : 'Italian';
  const { isDocTask, isGreenfieldWebApp, examplePath } = pickPromptExamplePaths(userRequest, context);
  const exampleAction =
    context.mainFiles.some((f) => f.path === examplePath) ||
    context.treeText.split(/\r?\n/).some((line) => line.trim() === examplePath)
    ? 'modify'
    : 'create';
  const pdfAssembly = isBookPdfAssemblyRequest(userRequest);

  const openFilesBlock =
    openFileSnippets.length > 0
      ? [
          '',
          '## ACTIVE_FILE_CONTEXT',
          ...openFileSnippets.map((f) => {
            const meta =
              f.isWindowed && f.startLine && f.endLine
                ? ` (lines ${f.startLine}-${f.endLine}, cursor line ${f.cursorLine || f.startLine})`
                : '';
            return `--- ACTIVE FILE: ${f.path}${meta} ---\n${f.content}`;
          }),
        ].join('\n')
      : '';
  const historyBlock = conversationHistory
    ? [
        '',
        '=== PREVIOUS DIALOG IN THIS PROJECT (BACKGROUND ONLY — PRIORITIZE USER REQUEST ABOVE IF APPROACH CHANGES) ===',
        conversationHistory,
      ].join('\n')
    : '';
  const hasRag = ragContext.trim().length > 0;
  const projectContextBlock = hasRag ? compressPromptContextForRag(context) : context.promptContext;

  const fullStackBackendPath = /\.(?:py|php|go|rs|ts|tsx)$|(?:server|backend|api)\.[jt]s$/i.test(
    examplePath
  )
    ? examplePath
    : 'server.py';

  return [
    `USER REQUEST: ${userRequest}`,
    historyBlock,
    '',
    '=== FULL PROJECT CONTEXT ===',
    projectContextBlock,
    ...(hasRag ? ['', ragContext.trim()] : []),
    openFilesBlock,
    ...(isDocTask
      ? [
          '',
          '=== DOCUMENT / BOOK MODE GUIDANCE ===',
          pdfAssembly
            ? 'This is a book PDF assembly task. Do not edit chapter contents; assemble the existing Markdown files into one PDF.'
            : 'This is a book/manual/document authoring task. Unless the user explicitly asked for HTML/web, plan Markdown chapter files (e.g. `chapters/01_...md`) and Python scripts (`build_pdf.py`) if PDF export is requested — NEVER plan or edit `.html` or `.css` files (ignore any leftover `.html` placeholder file on disk)!',
          'CRITICAL: Treat `outline.md`, `README.md`, and any existing index/spec/guide file as READ-ONLY references! NEVER include `outline.md` (or any other reference file) in "files" to modify unless the user EXPLICITLY asks to edit/add/update the outline itself.',
        ]
      : []),
    ...(pdfAssembly
      ? [
          '',
          '=== REQUIRED BOOK PDF DELIVERABLE ===',
          'The user asked for one actual PDF, not a chapter edit or a plan. The mandatory plan target is `build_pdf.py` (create it if missing, otherwise update it), and the mandatory command is `python3 build_pdf.py`.',
          'The script must discover every chapter `.md` file in the project (prefer the `chapters/` folder when present), sort chapter numbers naturally, generate a table of contents as the first pages, render all chapters into one non-empty PDF named `book.pdf`, and print the final output path. Do not edit chapter Markdown unless the user separately asked to change its content.',
          'List no individual chapters as write targets for this assembly request. The script must handle Markdown files and PDF-library errors explicitly, without silently reporting success when no PDF was created.',
        ]
      : []),
    ...(!isDocTask
      ? [
          '',
          '=== AUTONOMOUS ARCHITECTURAL REASONING (BEFORE CHOOSING FILES) ===',
          'The user does NOT need to specify languages, libraries, or architecture. Decide autonomously like a Principal Engineer:',
          '1. Analyze the goal & environment: check `Available runtimes` in context and choose either a full-stack architecture (backend server `server.py`/`server.js`/`index.php` + UI files `index.html`, `styles.css`, `app.js`) OR standalone client files (`index.html`, `styles.css`, `app.js`). Whenever a web app/UI is requested on an empty directory, NEVER plan ONLY backend files (`requirements.txt` + `server.py`) without frontend UI files (`index.html`, `styles.css`, `app.js`), and NEVER add duplicate backend languages (e.g. `src/main.ts` beside `server.py`).',
          '2. Zero-install runtime & CORS rule: browser `fetch()` CANNOT call CORS-restricted external sites directly. If `Available runtimes` shows `python3 ... (stdlib only)` (no `flask`/`yfinance` installed), prefer a zero-dependency Python stdlib `http.server` (`ThreadingHTTPServer` + `SimpleHTTPRequestHandler`) + `urllib.request` + `json` backend serving `/` (`index.html`, `styles.css`, `app.js`) and `/api/...` routes so it runs immediately without `ModuleNotFoundError`. Never pin old 2021-2022 packages (`Flask==2.2.2`, `numpy==1.21.5`, `yahoo_fin`).',
          '3. Architecture & UX depth (CRITICAL when external repo/reference URL is given): inspect the fetched repo README & `Visual modules / views showcased` in context. NEVER plan 10-20 empty static `<section>` stubs in `index.html`; instead specify ONE cohesive Workspace Shell in `index.html` with 6-10 clear module tabs (`data-tab="..."`), top search/filter toolbar (`<input>`, `<select>`, `<button>`), `#kpi` strip, `<canvas id="mainChart">`, `#dataTable`, and `<aside id="inspectorPanel">` populated via a unified `VIEWS` dictionary in `app.js`, using concrete dark/terminal or app CSS tokens (never plain `#007bff` light pages). Pick only finite verification commands.',
        ]
      : []),
    '',
    '=== REQUIRED OUTPUT FORMAT (PLAN PHASE — FAST STRICT JSON ONLY) ===',
    `Output ONLY ONE valid \`\`\`json ... \`\`\` block (NO intro text, NO markdown headings, NO prose outside JSON, NO code yet).`,
    `Set "explanation" in ${replyLang} to ONE short sentence stating ONLY what will be changed (do NOT describe implementation details).`,
    'Include in "files" ONLY the target file(s) that need to be created or modified — NEVER duplicate a path and NEVER assign backend server logic to `index.html`. Write concrete feature/route/UI summaries specific to USER REQUEST + fetched README modules (do NOT copy angle-bracket placeholders verbatim).',
    'NEVER put ".git" or duplicate entries in "files", and NEVER put "git add"/"git commit" in "commands". Only valid JSON matching this schema:',
    '```json',
    '{',
    `  "explanation": "<One concise sentence in ${replyLang} summarizing the concrete deliverable>",`,
    '  "files": [',
    ...(isGreenfieldWebApp
      ? [
          '    { "path": "index.html", "action": "create", "summary": "<Multi-panel HTML workspace specifying exact top bar, navigation tabs/modules, KPI strip, data table, and canvas IDs>" },',
          '    { "path": "styles.css", "action": "create", "summary": "<Complete design-system stylesheet specifying palette/tokens, responsive grid, tabular metrics, and panel styling>" },',
          '    { "path": "app.js", "action": "create", "summary": "<Client controller with DOMContentLoaded auto-load, interactive tabs/filters, state handling, and crisp Canvas 2D chart rendering>" }',
        ]
      : !isDocTask && WEB_UI_INTENT_RE.test(userRequest) && exampleAction === 'create'
        ? [
            `    { "path": "${fullStackBackendPath}", "action": "create", "summary": "<Backend HTTP server serving /, static assets, and concrete /api/... routes for real live data + resilient fallback>" },`,
            '    { "path": "index.html", "action": "create", "summary": "<HTML UI inspired by the referenced repo with exact sidebar/module tabs, search bar, KPI strip, tables, and <canvas>>" },',
            '    { "path": "styles.css", "action": "create", "summary": "<CSS stylesheet with concrete theme colors/tokens matching the reference style and responsive multi-panel grid>" },',
            '    { "path": "app.js", "action": "create", "summary": "<Client JS auto-loading /api/... endpoints on DOMContentLoaded, switching module views, and rendering Canvas 2D charts>" }',
          ]
        : [
            `    { "path": "${examplePath}", "action": "${exampleAction}", "summary": "<Concrete target modification>" }`,
          ]),
    '  ],',
    '  "commands": [],',
    '  "commitMessage": "<feat(scope): concrete short conventional commit message>"',
    '}',
    '```',
  ].join('\n');
}

/**
 * Costruisce il prompt di Fase 2 (Esecuzione step-by-step con blocchi tool deterministici).
 */
export function buildAgentExecutionPrompt(params: {
  userRequest: string;
  bookPdfAssembly?: boolean;
  neutral?: boolean;
  planSummary: string;
  targetFiles: Array<{ path: string; action: string; currentContent?: string }>;
  context: ProjectContextPayload;
  language: Language;
  previousError?: string;
  investigationNotes?: string;
  conversationHistory?: string;
  ragContext?: string;
  projectMemory?: string;
}): string {
  const {
    userRequest,
    bookPdfAssembly: forceBookPdfAssembly,
    planSummary,
    targetFiles,
    context,
    language,
    previousError,
    investigationNotes,
    conversationHistory,
    ragContext,
    projectMemory,
  } = params;
  const neutral = Boolean(params.neutral);
  const currentYear = new Date().getFullYear();
  const replyLang = language === 'en' ? 'English' : 'Italian';
  const bookPdfAssembly = neutral
    ? false
    : Boolean(forceBookPdfAssembly) || isBookPdfAssemblyRequest(userRequest);
  const {
    isDocTask: detectedDocTask,
    examplePath,
    readExamplePath,
    mkdirExamplePath,
    cmdExample,
  } =
    pickPromptExamplePaths(userRequest, context);
  const isDocTask = neutral ? false : bookPdfAssembly || detectedDocTask;
  const resolvedExamplePath = neutral
    ? targetFiles[0]?.path || examplePath
    : bookPdfAssembly
      ? 'build_pdf.py'
      : (isDocTask
          ? targetFiles.find((f) => !/\.html?$/i.test(f.path))?.path
          : targetFiles[0]?.path) || examplePath;

  const fileContentsSection = targetFiles
    .map((f) => {
      if (f.currentContent !== undefined) {
        return `--- EXISTING FILE: ${f.path} (${f.action}) ---\n${f.currentContent}`;
      }
      return `--- TARGET FILE: ${f.path} (${f.action}) ---\n(new or deleted file)`;
    })
    .join('\n\n');

  // Static -> Dynamic ordering so Ollama / vLLM / LocalAI reuse the invariant prefix in KV-cache across retries
  const runtimesLine = extractRuntimesLine(context.promptContext);
  const pythonTask =
    targetFiles.some((f) => /\.py$/i.test(f.path)) || /\bpython3?\b/i.test(runtimesLine || '');
  const rustTask =
    detectRequestedTechStack(userRequest) === 'rust' ||
    targetFiles.some((f) => /\.rs$/i.test(f.path)) ||
    /(?:^|\/)Cargo\.toml\b/i.test(context.treeText);
  const parts: string[] = [
    '=== PROJECT CONTEXT ===',
    ...(runtimesLine ? [runtimesLine] : []),
    context.treeText,
    ...(projectMemory && projectMemory.trim().length > 0
      ? ['', projectMemory.trim()]
      : []),
    '',
    '=== QUALITY & COMPLETENESS CONTRACT ===',
    ...(isDocTask
      ? [
          ...(bookPdfAssembly
            ? [
                '- PDF assembly task: do not author, rewrite, or edit chapter Markdown. Only create or update `build_pdf.py` to assemble the existing chapters into `book.pdf`.',
              ]
            : [
                `- Book/Manual/Document tasks: write deep, well-researched, publication-grade Markdown content (detailed chapter outlines, key concepts, practical rules, real-world examples, current year ${currentYear}) inside \`.md\` files (e.g. \`outline.md\`, \`chapters/01_...md\`).`,
              ]),
          '- STRICTLY FORBIDDEN for document/book tasks: DO NOT create or edit `.html` or `.css` files unless explicitly requested! Never output stub placeholder text like `Descrizione del capitolo 1...` or copyright 2023.',
          ...(bookPdfAssembly
            ? []
            : [
                '- If external context/search results are missing for the topic, run ONE focused `<<<SYND_SEARCH query="..." />>>` query first to gather up-to-date concepts, before writing.',
              ]),
        ]
      : [
          '- Follow every explicit constraint in the user request (languages, real vs simulated data, error handling, output format). Never fabricate static/mock arrays when real data or external APIs are requested, and surface real network/runtime errors cleanly.',
          '- Design complete, modular code: verify all imports, routes, DOM IDs, CSS selectors, and dependency manifests align across files, and apply full styling rather than minimal placeholders.',
          ...(pythonTask ? [PYTHON_PACKAGE_RULE] : []),
          ...(rustTask
            ? [
                RUST_MODULE_RULE,
                ...(hasRustLibAndBin(
                  `${targetFiles.map((f) => f.path).join('\n')}\n${context.treeText}`
                )
                  ? [RUST_LIB_BIN_RULE]
                  : []),
              ]
            : []),
        ]),
    ...(bookPdfAssembly
      ? [
          '- BOOK PDF ASSEMBLY IS THE PRIMARY DELIVERABLE: create/update `build_pdf.py`, discover all chapter Markdown files (prefer `chapters/`), sort naturally by chapter number, generate a table of contents at the beginning, write a single non-empty `book.pdf`, and run `python3 build_pdf.py`. Do not replace this deliverable with chapter edits or a plan-only response.',
          '- Use an available PDF library already declared/installed in the project; if unavailable, report the exact missing dependency rather than claiming the PDF was generated.',
        ]
      : []),
    '- Preserve existing working features unless asked to remove them, and ALWAYS write complete file contents (never ellipses `...` placeholders or partial stubs).',
    '',
    '=== TOOL OUTPUT PROTOCOL ===',
    'Emit ONLY the tool block(s) you need right now using these exact delimiters (NEVER copy or echo the bullet labels below):',
    ...(bookPdfAssembly
      ? [
          'For this PDF assembly task, you MUST create or fully replace `build_pdf.py` using exactly one complete SYND_WRITE block. Do not output a surgical patch, chapter edits, explanation, or a claim that files were written.',
          'The required command `python3 build_pdf.py` will be run by the Agent after the script is written.',
          'The write block must start on the first line:',
          '<<<SYND_WRITE path="build_pdf.py">>>',
          '...complete script content...',
          '<<<END_SYND_WRITE>>>',
        ]
      : [
          '- Surgical patch an EXISTING file (STRONGLY PREFERRED when fixing/updating part of an existing file — output ONLY changed lines to save time & credits):',
          `<<<SYND_EDIT path="${resolvedExamplePath}">>>`,
          '<<<SEARCH>>>',
          '...exact existing lines to replace (include 2-3 surrounding lines)...',
          '<<<REPLACE>>>',
          '...new replacement lines...',
          '<<<END_SYND_EDIT>>>',
        ]),
    '- Write/create a NEW file or perform a full rewrite (>60% changed — provide COMPLETE file content):',
    `<<<SYND_WRITE path="${resolvedExamplePath}">>>`,
    '...complete file content...',
    '<<<END_SYND_WRITE>>>',
    `- Read a missing file (ONLY if NOT already shown above): <<<SYND_READ path="${readExamplePath}" />>>`,
    isDocTask
      ? '- Search web (if needed): <<<SYND_SEARCH query="<concise topic keywords>" />>>'
      : '- Search web docs (if needed): <<<SYND_SEARCH query="<api or library keywords>" />>>',
    '- Search indexed large logs/docs/files (if an output above was compressed/indexed, supports `q1|q2` batch): <<<SYND_CTX_SEARCH query="<keywords>" />>>',
    '- Fetch public URL (if needed): <<<SYND_FETCH url="https://<public-url>" />>>',
    `- Create directory (if needed): <<<SYND_MKDIR path="${mkdirExamplePath}" />>>`,
    '- Delete file (ONLY if user/plan explicitly asks to delete): <<<SYND_DELETE path="obsolete.tmp" />>>',
    `- Run finite command (if needed, NO commas/&&): <<<SYND_CMD>>>${cmdExample}<<<END_SYND_CMD>>>`,
    '- Probe the environment READ-ONLY to discover which runtimes/libraries are actually available before choosing an approach (one read-only command per block, e.g. `node --version`, `python3 -c "import openpyxl"`, `pip3 list`): <<<SYND_PROBE>>>python3 -c "import openpyxl"<<<END_SYND_PROBE>>>',
    '',
    `USER REQUEST: ${userRequest}`,
    ...(conversationHistory
      ? [`PREVIOUS DIALOG (BACKGROUND ONLY — FOLLOW CURRENT USER REQUEST IF IT SPECIFIES A NEW APPROACH):\n${conversationHistory}`]
      : []),
    `APPROVED PLAN:\n${planSummary}`,
    '',
    '=== TARGET FILES CURRENT CONTENT ===',
    fileContentsSection,
  ];

  if (ragContext && ragContext.trim().length > 0) {
    parts.push('', ragContext.trim());
  }

  if (investigationNotes) {
    parts.push(
      '',
      '=== INVESTIGATED FILES / DOCS / SEARCH RESULTS ===',
      investigationNotes
    );
  }

  if (previousError) {
    const isSyntaxErr =
      /\b(?:SyntaxError|node --check|tsc|py_compile|json-parse|js-balance-check|Unexpected end of input|Parentesi|Blocchi aperti)\b/i.test(
        previousError
      );
    parts.push(
      '',
      '=== VERIFICATION / COMMAND ERROR OUTPUT (MUST DIAGNOSE AND FIX NOW) ===',
      previousError,
      ...(isSyntaxErr
        ? [
            'SYNTAX REPAIR RULE: The file currently fails syntax validation. Verify EVERY opening `(`, `{`, `[`, and backtick closes cleanly through the end of the file. If multiple blocks or trailing code are broken/missing, output a COMPLETE valid `<<<SYND_WRITE path="...">>>` replacement rather than a tiny end-of-file patch.',
          ]
        : [])
    );
  }

  parts.push(
    '',
    `After all tool blocks, add ONLY 1 short sentence in ${replyLang} summarizing what was done.`
  );

  return parts.join('\n');
}

/**
 * Costruisce il prompt di verifica critica Deep Loop in Agent Mode per evitare implementazioni parziali o superficiali.
 */
export function buildAgentDeepReviewPrompt(params: {
  userRequest: string;
  writtenFiles: Array<{ path: string; content: string }>;
  language: Language;
  neutral?: boolean;
}): string {
  const { userRequest, writtenFiles, language } = params;
  const neutral = Boolean(params.neutral);
  const replyLang = language === 'en' ? 'English' : 'Italian';
  const currentYear = new Date().getFullYear();
  const isDocTask = neutral
    ? false
    : DOC_BOOK_INTENT_RE.test(userRequest) &&
      !WEB_UI_INTENT_RE.test(userRequest) &&
      !writtenFiles.some((f) => /\.html?$/i.test(f.path));
  const snapshot = writtenFiles
    .map((f) => `--- CURRENT DISK FILE: ${f.path} ---\n${f.content}`)
    .join('\n\n');

  return [
    `ORIGINAL USER REQUEST: ${userRequest}`,
    '',
    '=== WRITTEN FILES ON DISK ===',
    snapshot,
    '',
    '=== DEEP LOOP QUALITY AUDIT ===',
    'Strictly audit the written files above against EVERY requirement in ORIGINAL USER REQUEST:',
    ...(isDocTask
      ? [
          '1. Completeness & Depth: Does every document/chapter cover the topic deeply with concrete explanations, coherent structure, and zero placeholder summaries or outdated years (`' + currentYear + '`)?',
          '2. Consistency: Do headings, terminology, and references match across files without leftover unrelated markup?',
        ]
      : [
          '1. Requirement Fidelity: Does the implementation satisfy EVERY explicit requirement in ORIGINAL USER REQUEST (languages, real external data vs local fallback, error states, features, depth)?',
          '2. Cross-File Integration: Do backend routes, frontend API calls, DOM IDs/selectors, imports, and CSS styles align cleanly with zero stubs or broken references?',
        ]),
    `3. If EVERYTHING is complete, rich, and bug-free, reply ONLY with \`LGTM_VERIFIED\` followed by 1 concise sentence in ${replyLang}.`,
    '4. Otherwise, IMMEDIATELY emit surgical `<<<SYND_EDIT path="...">>><<<SEARCH>>>...<<<REPLACE>>>...<<<END_SYND_EDIT>>>` patches for localized fixes, or COMPLETE `<<<SYND_WRITE path="...">>>...<<<END_SYND_WRITE>>>` blocks only if >60% of a file must change.',
  ].join('\n');
}

/**
 * Estrae i contratti reali dai file già presenti su disco (ID/classi DOM, rotte API, simboli pubblici e capitoli Markdown)
 * in modo generico per garantire coerenza tra step successivi su qualsiasi stack o documento.
 */
export function buildCrossFileContractNotes(
  files: Array<{ path: string; currentContent?: string }>
): string | undefined {
  const populated = files.filter(
    (f) => typeof f.currentContent === 'string' && f.currentContent.trim().length > 0
  );
  if (populated.length === 0) return undefined;

  const ids = new Set<string>();
  const classes = new Set<string>();
  const routes = new Set<string>();
  const symbols = new Set<string>();
  const headings = new Set<string>();

  for (const file of populated) {
    const body = file.currentContent || '';
    const lower = file.path.toLowerCase();

    if (/\.(?:html?|php|phtml)$/i.test(lower)) {
      for (const m of body.matchAll(/\bid=["']([A-Za-z0-9_-]+)["']/g)) {
        ids.add(`#${m[1]}`);
      }
      for (const m of body.matchAll(/\bclass=["']([^"']+)["']/g)) {
        for (const cls of m[1].trim().split(/\s+/)) {
          if (cls) classes.add(`.${cls}`);
        }
      }
    }

    if (/\.(?:py|php|js|mjs|ts|tsx|rs|go)$/i.test(lower)) {
      for (const m of body.matchAll(
        /(?:@(?:app|router|bp)\.(?:route|get|post|put|delete)\(\s*["']([^"']+)["']|\b(?:app|router)\.(?:get|post|put|delete)\(\s*["']([^"']+)["']|\bfetch\(\s*["'`](\/[^"'`]+)["'`])/g
      )) {
        const r = m[1] || m[2] || m[3];
        if (r) routes.add(r);
      }
      for (const m of body.matchAll(
        /^(?:export\s+(?:async\s+)?)?(?:def|class|function|pub\s+fn|func)\s+([A-Za-z_$][\w$]*)/gm
      )) {
        if (m[1]) symbols.add(`${file.path}:${m[1]}`);
      }
    }

    if (/\.md$/i.test(lower)) {
      for (const m of body.matchAll(/^#{1,2}\s+(.{2,80})$/gm)) {
        headings.add(`${file.path}: ${m[1].trim()}`);
      }
    }

    if (/(?:requirements\.txt|package\.json|composer\.json|pyproject\.toml|cargo\.toml)$/i.test(lower)) {
      headings.add(`Manifest: ${file.path}`);
    }
  }

  const lines: string[] = [];
  if (ids.size > 0) lines.push(`DOM IDs: ${Array.from(ids).slice(0, 35).join(', ')}`);
  if (classes.size > 0) lines.push(`DOM Classes: ${Array.from(classes).slice(0, 35).join(', ')}`);
  if (routes.size > 0) lines.push(`API/HTTP Routes: ${Array.from(routes).slice(0, 20).join(', ')}`);
  if (symbols.size > 0) lines.push(`Defined Symbols: ${Array.from(symbols).slice(0, 25).join(', ')}`);
  if (headings.size > 0) lines.push(`Document Headings: ${Array.from(headings).slice(0, 20).join(' | ')}`);

  if (lines.length === 0) return undefined;
  return [
    '=== EXTRACTED PROJECT CONTRACTS FROM WRITTEN FILES ===',
    ...lines,
    'Align strictly with these exact routes, symbol names, selectors, and document structure.',
  ].join('\n');
}

export const buildHtmlContractNotes = buildCrossFileContractNotes;

function formatWithLineNumbers(content: string): string {
  return content
    .split('\n')
    .map((line, idx) => `L${idx + 1}: ${line}`)
    .join('\n');
}

const UNIVERSAL_SINGLE_FILE_DISCIPLINE = [
  '=== ENGINEERING DISCIPLINE ===',
  '1. Honor every explicit requirement from USER REQUEST AND faithfully reflect the visual aesthetic, color palette (e.g. dark terminal/slate + crisp accent tokens for terminal/analytics tools — NEVER plain `#007bff` on `#f4f4f4`), and functional modules found in any referenced repository/URL.',
  '2. Runtime & API contracts: use ONLY packages/DOM IDs known to exist (NEVER reference an HTML ID like `chartCanvas` in JS unless it exists in `DOM IDs:` above or is created cleanly; if `Available runtimes` says Python `stdlib only`, use built-in `http.server` + `urllib.request` + `json`; if Flask is used with root `index.html`, use `send_from_directory(\'.\', \'index.html\')` + `static_folder=\'.\', static_url_path=\'\'`). Never invent fake `https://api.*` hosts or call unloaded `new Chart(...)`.',
  '3. Institutional depth & zero stubs (CRITICAL): NEVER emit `<!-- Content goes here -->`, `<th>Column 1</th>`, `<td>Data 1</td>`, `// Add more cases`, `No data available.`, or blank `clearRect`-only `<canvas>`! Build a complete Workspace Shell in `index.html` (6-10 `[data-tab]` nav items, search/filter toolbar, `#kpi`, `<canvas id="mainChart">`, `#dataTable`, `<aside id="inspectorPanel">`), AND in `app.js` define a single data-driven `VIEWS` registry covering EVERY `data-tab` declared in HTML (each with realistic metrics, domain table rows, inspector details, and numeric series) + a real `drawChart(series, labels)` function using `beginPath`/`moveTo`/`lineTo`/`stroke`/`fillRect`/`fillText` called on `DOMContentLoaded` and tab clicks.',
].join('\n');

export function compactExternalContextForStep(
  externalContext: string | undefined,
  maxChars = 2800
): string | undefined {
  if (!externalContext || !externalContext.trim()) return undefined;
  const trimmed = externalContext.trim();
  if (trimmed.length <= maxChars) return trimmed;

  const treeStart = trimmed.search(/(?:Repository Files \(recursive\)|Root Files):/i);
  const readmeIdx = trimmed.search(/---\s*README(?:\.md)?\s*---/i);
  if (readmeIdx > 0) {
    const introCap = treeStart > 0 ? Math.min(treeStart, 650) : Math.min(readmeIdx, 650);
    const intro = trimmed.slice(0, introCap).trim();
    const afterReadme = trimmed.slice(readmeIdx);
    const subTreeInAfter = afterReadme.search(/\n(?:Repository Files \(recursive\)|Root Files):/i);
    const readmeOnly = subTreeInAfter > 0 ? afterReadme.slice(0, subTreeInAfter).trim() : afterReadme.trim();
    const readmeBudget = Math.max(1000, maxChars - intro.length - 40);
    return `${intro}\n\n${readmeOnly.slice(0, readmeBudget).trim()}`;
  }
  return trimmed.slice(0, maxChars);
}

// Regole per-stack condivise tra il prompt di esecuzione multi-file
// (`buildAgentExecutionPrompt`) e quello single-file (`buildAgentSingleFilePrompt`).
// Il percorso cascade/riparazione usa il single-file, quindi la guida deve vivere qui
// per raggiungere il modello in ENTRAMBI i percorsi.
const PYTHON_PACKAGE_RULE =
  '- Python packages: sibling modules inside a package (a folder containing `__init__.py`) MUST be imported relatively (`from .mod import X`, `from . import mod`) and the package must remain importable as a whole — never use top-level `import mod` / `from mod import X` for a sibling module, which breaks the package at runtime.';
const RUST_MODULE_RULE =
  '- Rust rules: a struct/type belongs to exactly ONE module — never `use` a type you define in the same module, and import it from the module that owns it (re-import cycles cause `E0603` private-import errors: if the `use` mentions a type that THIS file also defines, delete that name from the `use` statement). A function taking `P: AsRef<Path>` must receive a path (`&str` / `PathBuf`), NOT an opened `std::fs::File` (which does not implement `AsRef<Path>`) — pass the path and let the function open it (`E0277`). Dereference values from `HashMap::get()` (`*map.get(k).unwrap()` or `.copied()`) before comparing them with a numeric/string literal (`E0277`). Declare every external crate you `use` in `Cargo.toml` under `[dependencies]`, or `[dev-dependencies]` when used only inside `#[cfg(test)]` (otherwise `E0432` unresolved import). Always `use` the std types you name — `File` from `std::fs`, `HashMap` from `std::collections`, `BufReader`/`BufWriter`/`Write` from `std::io`, `Path`/`PathBuf` from `std::path` — at the top of the file (otherwise `E0433`). Use owned values where an owned type is expected: to build a `String`/`Option<String>` from a `&str`, call `.to_string()`/`.into()` (e.g. `Some(line.to_string())`) instead of passing the lone `&str` (`E0308`). If a value must be `.clone()`d or moved out of a collection, its type needs `#[derive(Clone)]` (or `Copy`) — `clone()` on a type without it is `E0599`. A field read from another module/crate must be `pub` (or exposed through a public method): `E0616` means the field is private.';

const RUST_LIB_BIN_RULE =
  '- Rust lib+bin layout: when a package ships BOTH `src/lib.rs` and `src/main.rs`, they are SEPARATE crates. `main.rs` (the binary) must NOT re-declare `mod X;` for modules already declared in `lib.rs` — that creates a duplicate crate with its own private copies of every item, so their fields become private across crates (`E0616`). In `main.rs` import from the library crate instead: `use <crate_name>::X;` (the crate name is the package `name` with `-` replaced by `_`), and keep all `mod X;` declarations only in `lib.rs`.';

/** Rileva lo schema lib+bin Rust (entrambi `lib.rs` e `main.rs` presenti nel progetto). */
function hasRustLibAndBin(text: string): boolean {
  const t = text.replace(/\\/g, '/').toLowerCase();
  const lib = /(?:^|[/\s])(?:src\/)?lib\.rs(?![\w])/m.test(t);
  const bin = /(?:^|[/\s])(?:src\/)?main\.rs(?![\w])/m.test(t);
  return lib && bin;
}

/** Regole per-stack pertinenti in base alle estensioni coinvolte e allo stack richiesto. */
function stackGuidanceRules(userRequest: string, filePaths: string[]): string[] {
  const joined = filePaths.join('\n').toLowerCase();
  const rules: string[] = [];
  if (detectRequestedTechStack(userRequest) === 'python' || /\.py$/m.test(joined)) {
    rules.push(PYTHON_PACKAGE_RULE);
  }
  if (
    detectRequestedTechStack(userRequest) === 'rust' ||
    /\.rs$/m.test(joined) ||
    /(?:^|\/)cargo\.toml$/m.test(joined)
  ) {
    rules.push(RUST_MODULE_RULE);
    if (hasRustLibAndBin(filePaths.join('\n'))) rules.push(RUST_LIB_BIN_RULE);
  }
  return rules;
}

/**
 * Costruisce un prompt ultra-focalizzato su UN SOLO file target quando un modello locale/remoto
 * ha saltato un file del piano o non ha rispettato i delimitatori in modalità multi-file.
 */
export function buildAgentSingleFilePrompt(params: {
  userRequest: string;
  bookPdfAssembly?: boolean;
  neutral?: boolean;
  planSummary?: string;
  runtimesSummary?: string;
  filePath: string;
  fileAction: string;
  fileSummary: string;
  currentContent?: string;
  relatedFiles: Array<{ path: string; currentContent?: string }>;
  externalContext?: string;
  investigationNotes?: string;
  previousError?: string;
  forceFullWrite?: boolean;
  language: Language;
}): string {
  const {
    userRequest,
    bookPdfAssembly: forceBookPdfAssembly,
    planSummary,
    runtimesSummary,
    filePath,
    fileAction,
    fileSummary,
    currentContent,
    relatedFiles,
    externalContext,
    investigationNotes,
    previousError,
    forceFullWrite,
    language,
  } = params;
  const replyLang = language === 'en' ? 'English' : 'Italian';
  const neutral = Boolean(params.neutral);
  const bookPdfAssembly = neutral
    ? false
    : Boolean(forceBookPdfAssembly) || isBookPdfAssemblyRequest(userRequest);

  const relatedCandidates = relatedFiles.filter(
    (f) => f.path !== filePath && typeof f.currentContent === 'string'
  );
  const filteredForRepair =
    previousError && /\.(?:html?|js|mjs|ts|tsx|py|php)$/i.test(filePath)
      ? relatedCandidates.filter((f) => !/\.(?:css|scss)$/i.test(f.path))
      : relatedCandidates;
  const prioritizedRelated = /\.(?:js|mjs|ts|tsx|py|php)$/i.test(filePath)
    ? [
        ...filteredForRepair.filter((f) => !/\.(?:css|scss)$/i.test(f.path)),
        ...filteredForRepair.filter((f) => /\.(?:css|scss)$/i.test(f.path)),
      ]
    : filteredForRepair;
  const contextBlock = prioritizedRelated
    .slice(0, previousError ? 2 : 4)
    .map((f) => {
      const cap = previousError ? 3200 : 6000;
      const body =
        (f.currentContent || '').length > cap
          ? `${(f.currentContent || '').slice(0, cap)}\n... [truncated]`
          : f.currentContent || '';
      return `--- REFERENCE FILE: ${f.path} ---\n${body}`;
    })
    .join('\n\n');

  // Su un file esistente (modify) preferiamo SEMPRE la patch chirurgica <<<SYND_EDIT>>>
  // invece della riscrittura integrale, così l'output resta breve e non tronca il file.
  // La riscrittura completa resta disponibile via forceFullWrite (retry/recovery) o se non esiste contenuto.
  const preferSurgicalPatch =
    !forceFullWrite &&
    !(
      bookPdfAssembly &&
      /(?:^|\/)build_pdf\.py$/i.test(filePath)
    ) &&
    fileAction === 'modify' &&
    typeof currentContent === 'string';

  const formattedCurrentContent =
    currentContent !== undefined
      ? preferSurgicalPatch
        ? formatWithLineNumbers(currentContent)
        : currentContent
      : undefined;

  const parts = [
    `USER REQUEST: ${userRequest}`,
    '',
    `YOUR SINGLE TASK NOW: Fix/update \`${filePath}\` (${fileAction}: ${fileSummary || 'implement requested changes'}).`,
    '',
    formattedCurrentContent !== undefined
      ? `--- CURRENT CONTENT OF ${filePath} ---\n${formattedCurrentContent}`
      : `--- TARGET NEW FILE: ${filePath} ---\n(does not exist yet — create it in full)`,
  ];

  const crossFileContract = buildCrossFileContractNotes(relatedFiles);
  const compactExternalRef = compactExternalContextForStep(
    externalContext,
    previousError ? 900 : 2800
  );
  const combinedNotes = [
    ...(neutral ? [] : [UNIVERSAL_SINGLE_FILE_DISCIPLINE]),
    ...(neutral
      ? []
      : stackGuidanceRules(userRequest, [filePath, ...relatedFiles.map((f) => f.path)])),
    runtimesSummary?.trim() ? runtimesSummary.trim() : undefined,
    planSummary?.trim() ? `=== FULL PLAN ARCHITECTURE ===\n${planSummary.trim().slice(0, 1200)}` : undefined,
    crossFileContract,
    investigationNotes,
    compactExternalRef,
  ]
    .filter(Boolean)
    .join('\n\n');

  if (contextBlock) {
    parts.push('', '=== RELATED PROJECT FILES FOR CONSISTENCY ===', contextBlock);
  }
  if (combinedNotes) {
    parts.push('', '=== INVESTIGATED WEB / DOM CONTEXT ===', combinedNotes);
  }
  if (previousError) {
    parts.push('', '=== CURRENT SYNTAX / VERIFICATION ERROR TO FIX COMPLETELY ===', previousError);
  }

  parts.push(
    '',
    'CRITICAL OUTPUT RULE:',
    preferSurgicalPatch
      ? `STRONGLY PREFERRED: Output surgical \`<<<SYND_EDIT path="${filePath}">>>\` blocks (\`<<<SEARCH>>>...<<<REPLACE>>>...<<<END_SYND_EDIT>>>\`) for the exact lines that need fixing so the output never gets truncated. Only output full \`<<<SYND_WRITE path="${filePath}">>>...<<<END_SYND_WRITE>>>\` if the entire file is incomplete/corrupted or rewriting >60% of lines. Finish with 1 short sentence in ${replyLang}.`
      : `Start IMMEDIATELY with \`<<<SYND_WRITE path="${filePath}">>>\` on the first line (NO markdown code fence inside or outside it, NO intro prose), output the COMPLETE working \`${filePath}\` content, and finish with \`<<<END_SYND_WRITE>>>\`, followed by 1 short sentence in ${replyLang}.`
  );

  return parts.join('\n');
}

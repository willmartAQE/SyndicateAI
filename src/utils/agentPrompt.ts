import { AgentChatMessage, Language, ProjectContextPayload } from '../types';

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
const WEB_UI_INTENT_RE =
  /\b(html|css|sito\s*web|website|webpage|web\s*app|pagina\s*web|frontend|react|vue|tailwind|browser|dom|landing)\b/i;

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
  examplePath: string;
  readExamplePath: string;
  mkdirExamplePath: string;
  cmdExample: string;
} {
  const isDocTask = isDocumentWritingTask(userRequest, context);
  if (isDocTask) {
    return {
      isDocTask: true,
      examplePath: 'chapters/01_intro.md',
      readExamplePath: 'outline.md',
      mkdirExamplePath: 'chapters',
      cmdExample: 'python3 -m py_compile build_pdf.py',
    };
  }
  const firstReal =
    context.mainFiles.find((f) => f.path && f.path !== 'package.json')?.path ||
    context.mainFiles[0]?.path ||
    'src/main.ts';
  return {
    isDocTask: false,
    examplePath: firstReal,
    readExamplePath: firstReal,
    mkdirExamplePath: 'src/utils',
    cmdExample: 'npm test',
  };
}

/**
 * Riduce la sezione `mainFiles` a max 4 file / 4.000 caratteri quando il blocco RAG fornisce chunk mirati.
 */
export function compressPromptContextForRag(context: ProjectContextPayload): string {
  const parts: string[] = [
    `Project structure (${context.fileCount} files, ${context.totalLines} lines):`,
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
  openFileSnippets: Array<{ path: string; content: string }> = [],
  conversationHistory = '',
  ragContext = ''
): string {
  const replyLang = language === 'en' ? 'English' : 'Italian';
  const { isDocTask, examplePath } = pickPromptExamplePaths(userRequest, context);
  const exampleAction = context.mainFiles.some((f) => f.path === examplePath)
    ? 'modify'
    : 'create';

  const openFilesBlock =
    openFileSnippets.length > 0
      ? [
          '',
          '=== CURRENTLY OPEN EDITOR TABS ===',
          ...openFileSnippets.map((f) => `--- OPEN TAB: ${f.path} ---\n${f.content}`),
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
          'This is a book/manual/document authoring task. Unless the user explicitly asked for HTML/web, plan Markdown chapter files (e.g. `chapters/01_...md`) and Python scripts (`build_pdf.py`) if PDF export is requested — NEVER plan or edit `.html` or `.css` files (ignore any leftover `.html` placeholder file on disk)!',
          'CRITICAL: Treat `outline.md`, `README.md`, and any existing index/spec/guide file as READ-ONLY references! NEVER include `outline.md` (or any other reference file) in "files" to modify unless the user EXPLICITLY asks to edit/add/update the outline itself.',
        ]
      : []),
    '',
    '=== REQUIRED OUTPUT FORMAT (PLAN PHASE — FAST STRICT JSON ONLY) ===',
    `Output ONLY ONE valid \`\`\`json ... \`\`\` block (NO intro text, NO markdown headings, NO prose outside JSON, NO code yet).`,
    `Set "explanation" in ${replyLang} to ONE short sentence stating ONLY what will be changed (do NOT describe implementation details).`,
    'Include in "files" ONLY the minimal target file(s) that strictly need to be created or modified for this request — NEVER list read-only reference files.',
    'NEVER put ".git" or duplicate entries in "files", and NEVER put "git add"/"git commit" in "commands". Only valid JSON matching this schema:',
    '```json',
    '{',
    '  "explanation": "One concise sentence of the planned changes",',
    '  "files": [',
    `    { "path": "${examplePath}", "action": "${exampleAction}", "summary": "Short target edit" }`,
    '  ],',
    '  "commands": [],',
    '  "commitMessage": "feat(scope): short conventional commit message"',
    '}',
    '```',
  ].join('\n');
}

/**
 * Costruisce il prompt di Fase 2 (Esecuzione step-by-step con blocchi tool deterministici).
 */
export function buildAgentExecutionPrompt(params: {
  userRequest: string;
  planSummary: string;
  targetFiles: Array<{ path: string; action: string; currentContent?: string }>;
  context: ProjectContextPayload;
  language: Language;
  previousError?: string;
  investigationNotes?: string;
  conversationHistory?: string;
  ragContext?: string;
}): string {
  const {
    userRequest,
    planSummary,
    targetFiles,
    context,
    language,
    previousError,
    investigationNotes,
    conversationHistory,
    ragContext,
  } = params;
  const currentYear = new Date().getFullYear();
  const replyLang = language === 'en' ? 'English' : 'Italian';
  const { isDocTask, examplePath, readExamplePath, mkdirExamplePath, cmdExample } =
    pickPromptExamplePaths(userRequest, context);
  const resolvedExamplePath =
    (isDocTask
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

  const parts = [
    `USER REQUEST: ${userRequest}`,
    ...(conversationHistory
      ? [`PREVIOUS DIALOG (BACKGROUND ONLY — FOLLOW CURRENT USER REQUEST IF IT SPECIFIES A NEW APPROACH):\n${conversationHistory}`]
      : []),
    `APPROVED PLAN:\n${planSummary}`,
    '',
    '=== PROJECT CONTEXT ===',
    context.treeText,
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
    '=== QUALITY & COMPLETENESS CONTRACT ===',
    ...(isDocTask
      ? [
          `- Book/Manual/Document tasks: write deep, well-researched, publication-grade Markdown content (detailed chapter outlines, key concepts, practical rules, real-world examples, current year ${currentYear}) inside \`.md\` files (e.g. \`outline.md\`, \`chapters/01_...md\`).`,
          '- STRICTLY FORBIDDEN for document/book tasks: DO NOT create or edit `.html` or `.css` files unless explicitly requested! Never output stub placeholder text like `Descrizione del capitolo 1...` or copyright 2023.',
          '- If external context/search results are missing for the topic, run ONE focused `<<<SYND_SEARCH query="..." />>>` query first to gather up-to-date concepts, before writing.',
        ]
      : [
          '- API/Network tasks: verify real endpoint URLs, params, HTTP status checks (`res.ok`), `await res.json()`, and render ALL requested items visibly into the DOM with clear loading/error feedback. Declare every DOM variable (e.g. `document.getElementById(...)`); NEVER leave stub functions.',
          '- Theme/UI tasks: apply the full design system (CSS variables, colors, typography scale, spacing, layout grid, styled cards/tables, badges, hover/focus states, responsive rules) — NOT just body background/font.',
        ]),
    '- Preserve existing working features unless asked to remove them, and ALWAYS write complete file contents (never ellipses `...` placeholders or partial stubs).',
    '',
    '=== TOOL OUTPUT PROTOCOL ===',
    'Emit ONLY the tool block(s) you need right now using these exact delimiters (NEVER copy or echo the bullet labels below):',
    '- Surgical patch an EXISTING file (STRONGLY PREFERRED when fixing/updating part of an existing file — output ONLY changed lines to save time & credits):',
    `<<<SYND_EDIT path="${resolvedExamplePath}">>>`,
    '<<<SEARCH>>>',
    '...exact existing lines to replace (include 2-3 surrounding lines)...',
    '<<<REPLACE>>>',
    '...new replacement lines...',
    '<<<END_SYND_EDIT>>>',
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
}): string {
  const { userRequest, writtenFiles, language } = params;
  const replyLang = language === 'en' ? 'English' : 'Italian';
  const currentYear = new Date().getFullYear();
  const isDocTask =
    DOC_BOOK_INTENT_RE.test(userRequest) &&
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
          '1. Completeness & Depth: Are chapters, sections, core concepts, actionable explanations, and real examples richly written rather than vague one-line summaries or `...` placeholders?',
          `2. Accuracy & Format: Are the files proper Markdown (\`.md\`) with up-to-date references/year (${currentYear}), coherent structure, and zero leftover HTML/CSS boilerplate?`,
        ]
      : [
          '1. Completeness: Did you fully implement every requested feature and visual design change, or only superficial tweaks (e.g., changing only background/font instead of full theme CSS, layout, cards, typography, states)?',
          '2. Runtime & API correctness: Are ALL DOM IDs present in HTML, variables declared, API endpoints & query params real (never guessed `/v1/`), JSON fields parsed cleanly, and error/loading states rendered in UI?',
        ]),
    `3. If EVERYTHING is complete, rich, and bug-free, reply ONLY with \`LGTM_VERIFIED\` followed by 1 concise sentence in ${replyLang}.`,
    '4. Otherwise, IMMEDIATELY emit surgical `<<<SYND_EDIT path="...">>><<<SEARCH>>>...<<<REPLACE>>>...<<<END_SYND_EDIT>>>` patches for localized fixes, or COMPLETE `<<<SYND_WRITE path="...">>>...<<<END_SYND_WRITE>>>` blocks only if >60% of a file must change.',
  ].join('\n');
}

/**
 * Costruisce un prompt ultra-focalizzato su UN SOLO file target quando un modello locale/remoto
 * ha saltato un file del piano o non ha rispettato i delimitatori in modalità multi-file.
 */
export function buildAgentSingleFilePrompt(params: {
  userRequest: string;
  filePath: string;
  fileAction: string;
  fileSummary: string;
  currentContent?: string;
  relatedFiles: Array<{ path: string; currentContent?: string }>;
  investigationNotes?: string;
  previousError?: string;
  language: Language;
}): string {
  const {
    userRequest,
    filePath,
    fileAction,
    fileSummary,
    currentContent,
    relatedFiles,
    investigationNotes,
    previousError,
    language,
  } = params;
  const replyLang = language === 'en' ? 'English' : 'Italian';

  const contextBlock = relatedFiles
    .filter((f) => f.path !== filePath && typeof f.currentContent === 'string')
    .slice(0, 4)
    .map((f) => `--- REFERENCE FILE: ${f.path} ---\n${f.currentContent}`)
    .join('\n\n');

  const parts = [
    `USER REQUEST: ${userRequest}`,
    '',
    `YOUR SINGLE TASK NOW: Fix/update \`${filePath}\` (${fileAction}: ${fileSummary || 'implement requested changes'}).`,
    '',
    currentContent !== undefined
      ? `--- CURRENT CONTENT OF ${filePath} ---\n${currentContent}`
      : `--- TARGET NEW FILE: ${filePath} ---\n(does not exist yet — create it in full)`,
  ];

  if (contextBlock) {
    parts.push('', '=== RELATED PROJECT FILES FOR CONSISTENCY ===', contextBlock);
  }
  if (investigationNotes) {
    parts.push('', '=== INVESTIGATED WEB / DOCUMENTATION CONTEXT ===', investigationNotes);
  }
  if (previousError) {
    parts.push('', '=== CURRENT SYNTAX / VERIFICATION ERROR TO FIX COMPLETELY ===', previousError);
  }

  const preferSurgicalPatch =
    fileAction === 'modify' &&
    typeof currentContent === 'string' &&
    currentContent.length > 350;

  parts.push(
    '',
    'CRITICAL OUTPUT RULE:',
    preferSurgicalPatch
      ? `STRONGLY PREFERRED: Output surgical \`<<<SYND_EDIT path="${filePath}">>>\` blocks (\`<<<SEARCH>>>...<<<REPLACE>>>...<<<END_SYND_EDIT>>>\`) for the exact lines that need fixing so the output never gets truncated. Only output full \`<<<SYND_WRITE path="${filePath}">>>...<<<END_SYND_WRITE>>>\` if the entire file is incomplete/corrupted or rewriting >60% of lines. Finish with 1 short sentence in ${replyLang}.`
      : `Start IMMEDIATELY with \`<<<SYND_WRITE path="${filePath}">>>\` on the first line (NO markdown code fence inside or outside it, NO intro prose), output the COMPLETE working \`${filePath}\` content, and finish with \`<<<END_SYND_WRITE>>>\`, followed by 1 short sentence in ${replyLang}.`
  );

  return parts.join('\n');
}


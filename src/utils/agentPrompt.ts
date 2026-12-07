import { AgentChatMessage, Language, ProjectContextPayload } from '../types';

/**
 * Riassume gli ultimi turni di conversazione del progetto così l'LLM può continuare
 * lo stesso task anche dopo chiusura/riapertura dell'app o del workspace.
 */
export function formatRecentAgentHistoryForPrompt(
  messages: AgentChatMessage[],
  maxMessages = 10,
  maxTotalChars = 3000
): string {
  const relevant = messages.filter(
    (m) => (m.role === 'user' || m.role === 'assistant') && !m.isError && m.content.trim()
  );
  if (relevant.length === 0) return '';

  const recent = relevant.slice(-maxMessages);
  const lines: string[] = [];
  let total = 0;

  for (const msg of recent) {
    const roleLabel = msg.role === 'user' ? 'User' : 'Assistant';
    const rawBody = msg.content.replace(/\s+/g, ' ').trim();
    const maxPerMsg = msg.role === 'user' ? 420 : 520;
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
  const commitsBlock =
    context.recentCommits.length > 0
      ? context.recentCommits.join('\n')
      : '(no git commits yet)';

  return [
    'You are Syndicate AI, an autonomous coding agent working on a local project.',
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
    '1. Only modify/create real project files using exact relative paths from the project tree.',
    '2. NEVER include `.git` in file lists and NEVER output `git add`, `git commit`, or `git init` commands (Syndicate AI manages checkpoints & commits automatically).',
    '3. Keep output strictly action-focused — skip verbose reasoning essays and never explain CSS/code line by line.',
    `4. Reply summaries concisely in ${replyLang} (1-2 sentences). Never invent APIs or leave TODO placeholders.`,
  ].join('\n');
}

/**
 * Costruisce il prompt di Fase 1 (Analisi & Piano d'azione strutturato prima di toccare i file).
 */
export function buildAgentPlanPrompt(
  userRequest: string,
  context: ProjectContextPayload,
  language: Language,
  openFileSnippets: Array<{ path: string; content: string }> = [],
  conversationHistory = ''
): string {
  const replyLang = language === 'en' ? 'English' : 'Italian';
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
        '=== PREVIOUS DIALOG IN THIS PROJECT (CONTINUE CONTEXT FROM HERE) ===',
        conversationHistory,
      ].join('\n')
    : '';

  return [
    `USER REQUEST: ${userRequest}`,
    historyBlock,
    '',
    '=== FULL PROJECT CONTEXT ===',
    context.promptContext,
    openFilesBlock,
    '',
    '=== REQUIRED OUTPUT FORMAT (PLAN PHASE — FAST STRICT JSON ONLY) ===',
    `Output ONLY ONE valid \`\`\`json ... \`\`\` block (NO intro text, NO markdown headings, NO prose outside JSON, NO code yet).`,
    `Set "explanation" in ${replyLang} to ONE short sentence stating ONLY what will be changed (do NOT describe implementation details).`,
    'NEVER put ".git" in "files" and NEVER put "git add"/"git commit" in "commands". Only valid JSON types:',
    '```json',
    '{',
    '  "explanation": "One concise sentence of the planned changes",',
    '  "files": [',
    '    { "path": "index.html", "action": "modify", "summary": "Short target edit" }',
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
  conversationHistory?: string;
}): string {
  const {
    userRequest,
    planSummary,
    targetFiles,
    context,
    language,
    previousError,
    conversationHistory,
  } = params;
  const replyLang = language === 'en' ? 'English' : 'Italian';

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
      ? [`PREVIOUS DIALOG IN THIS PROJECT:\n${conversationHistory}`]
      : []),
    `APPROVED PLAN:\n${planSummary}`,
    '',
    '=== PROJECT CONTEXT ===',
    context.treeText,
    '',
    '=== TARGET FILES CURRENT CONTENT ===',
    fileContentsSection,
  ];

  if (previousError) {
    parts.push(
      '',
      '=== PREVIOUS COMMAND ERROR OUTPUT (PLEASE DIAGNOSE AND FIX) ===',
      previousError
    );
  }

  parts.push(
    '',
    '=== TOOL OUTPUT PROTOCOL ===',
    'Output EVERY file write, delete, directory creation, or terminal command immediately using these exact delimiters (NO prose before the tool blocks, NO step-by-step explanations):',
    '',
    'To create or overwrite a file (ALWAYS provide COMPLETE file content):',
    '<<<SYND_WRITE path="index.html">>>',
    '...complete file content...',
    '<<<END_SYND_WRITE>>>',
    '',
    'To delete a file:',
    '<<<SYND_DELETE path="obsolete.js" />>>',
    '',
    'To create an empty directory:',
    '<<<SYND_MKDIR path="src/utils" />>>',
    '',
    'To run a safe finite check/build/test command (ONE command per block, NO commas, NO &&, NO git add/commit, NO foreground servers like http-server/npm run dev):',
    '<<<SYND_CMD>>>npm test<<<END_SYND_CMD>>>',
    '',
    `After all tool blocks, add ONLY 1 short sentence in ${replyLang} listing what was updated.`
  );

  return parts.join('\n');
}


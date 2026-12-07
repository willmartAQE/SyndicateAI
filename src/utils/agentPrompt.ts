import { Language, ProjectContextPayload } from '../types';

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
    '',
    'When the user asks you to perform a task:',
    '1. First analyze the request and project context carefully.',
    '2. List the exact relative file paths you will modify, create, or delete, plus any terminal commands to run.',
    '3. Ask for confirmation before modifying files (unless the user explicitly confirms in Full Auto mode).',
    '4. Always ensure a git checkpoint is created before writing changes.',
    '5. Output concrete file edits and commands using the deterministic tool blocks defined below.',
    '6. After applying changes, explain clearly what you changed and why; if command errors occur, read stderr and fix them cleanly.',
    `Reply explanations cleanly in ${replyLang}. Never invent APIs or leave TODO placeholders.`,
  ].join('\n');
}

/**
 * Costruisce il prompt di Fase 1 (Analisi & Piano d'azione strutturato prima di toccare i file).
 */
export function buildAgentPlanPrompt(
  userRequest: string,
  context: ProjectContextPayload,
  language: Language,
  openFileSnippets: Array<{ path: string; content: string }> = []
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

  return [
    `USER REQUEST: ${userRequest}`,
    '',
    '=== FULL PROJECT CONTEXT ===',
    context.promptContext,
    openFilesBlock,
    '',
    '=== REQUIRED OUTPUT FORMAT (PLAN PHASE — DO NOT OUTPUT FULL CODE YET) ===',
    `Respond in ${replyLang} with a concise explanation and ONE strict JSON block inside \`\`\`json ... \`\`\` matching this schema (only include files that genuinely need changes):`,
    '```json',
    '{',
    '  "explanation": "Short summary of what you analyzed and why these edits are needed",',
    '  "files": [',
    '    { "path": "relative/path/file.ext", "action": "modify | create | delete", "summary": "What changes in this file" }',
    '  ],',
    '  "commands": ["optional safe test/install command like npm test or cargo check"],',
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
}): string {
  const { userRequest, planSummary, targetFiles, context, language, previousError } = params;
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
    'Output EVERY file write, delete, directory creation, or terminal command using these exact delimiters so the runtime can apply them cleanly:',
    '',
    'To create or overwrite a file (ALWAYS provide the COMPLETE updated file content, never truncated snippets):',
    '<<<SYND_WRITE path="relative/path/to/file.ext">>>',
    '...complete file content...',
    '<<<END_SYND_WRITE>>>',
    '',
    'To delete a file:',
    '<<<SYND_DELETE path="relative/path/to/file.ext" />>>',
    '',
    'To create an empty directory:',
    '<<<SYND_MKDIR path="relative/dir/path" />>>',
    '',
    'To run a safe finite check/build/test command (npm test, npm run build, tsc --noEmit, cargo test, pytest — ONE command per block, NO commas, NO &&, and NEVER launch blocking foreground servers like http-server or npm run dev or global npm install -g):',
    '<<<SYND_CMD>>>npm test<<<END_SYND_CMD>>>',
    '',
    `After all tool blocks, add a concise summary in ${replyLang} explaining each change made.`
  );

  return parts.join('\n');
}


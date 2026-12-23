import {
  AgentPlannedFileChange,
  Language,
  ProjectContextPayload,
  TaskProfile,
} from '../types';
import { ActiveFileSnippet } from './agentContextGuard';
import { compressPromptContextForRag, extractRuntimesLine } from './agentPrompt';
import { normalizeDeliverableKind } from './deliverableCapabilities';

/** Chiave del feature flag (localStorage): Task Profile attivo/disattivo. */
export const TASK_PROFILE_FLAG_KEY = 'synd_ai_task_profile_v2';

/**
 * Task Profile è attivo solo se il flag è esplicitamente abilitato.
 * Default OFF: il percorso legacy resta invariato finché non si fa l'A/B.
 */
export function isTaskProfileEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(TASK_PROFILE_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

function coercePlanAction(raw: unknown): AgentPlannedFileChange['action'] | 'reference' {
  const act = String(raw || 'modify').toLowerCase();
  if (act.includes('create') || act.includes('add')) return 'create';
  if (act.includes('delete') || act.includes('remove')) return 'delete';
  if (act.includes('reference') || act.includes('read')) return 'reference';
  return 'modify';
}

function stripGitCommands(commands: string[]): string[] {
  return commands
    .map((c) => String(c || '').trim())
    .filter((c) => c && !/^git\s/i.test(c));
}

/**
 * Costruisce il prompt che chiede al modello di produrre un Task Profile (discovery-first).
 * Firma allineata a `buildAgentPlanPrompt` per una sostituzione pulita nel call-site.
 */
export function buildTaskProfilePrompt(
  userRequest: string,
  context: ProjectContextPayload,
  language: Language,
  openFileSnippets: ActiveFileSnippet[] = [],
  conversationHistory = '',
  ragContext = ''
): string {
  const replyLang = language === 'en' ? 'English' : 'Italian';
  const hasRag = ragContext.trim().length > 0;
  const projectContextBlock = hasRag ? compressPromptContextForRag(context) : context.promptContext;
  const runtimesLine = extractRuntimesLine(context.promptContext) || '(unknown)';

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

  return [
    `USER REQUEST: ${userRequest}`,
    historyBlock,
    '',
    '=== FULL PROJECT CONTEXT ===',
    projectContextBlock,
    ...(hasRag ? ['', ragContext.trim()] : []),
    openFilesBlock,
    '',
    '=== ENVIRONMENT PROBE (FACTS, NOT GUESSES) ===',
    `Available runtimes: ${runtimesLine}`,
    `Existing files: ${context.fileCount}, total lines: ${context.totalLines}`,
    '',
    '=== YOUR JOB (DISCOVERY-FIRST) ===',
    'The user does NOT need to specify language, libraries, framework or architecture. YOU decide the right way to complete the task, probing the facts above.',
    'Produce ONE Task Profile JSON that declares: the goal, the deliverable type, your strategy/toolchain, the environment you need, an ordered step plan, and success criteria.',
    '',
    '=== REQUIRED OUTPUT FORMAT (PLAN PHASE — STRICT JSON ONLY) ===',
    'Output ONLY ONE valid ```json ... ``` block (NO intro text, NO markdown headings, NO prose outside JSON, NO code yet).',
    `Write "goal", "deliverable.description", "strategy.approach", "strategy.rationale", "plan[].step" and "successCriteria" in ${replyLang}.`,
    '"deliverable.kind" MUST be exactly one of: source_code, web_app, document, book_pdf, spreadsheet, presentation, dataset, image, cli, library, mixed, other.',
    'Choose the kind that matches what the user actually asked for (a spreadsheet is NOT source_code; a book/PDF is book_pdf; a website/app is web_app).',
    '"environment" must reflect real constraints (installRequired=false if the chosen toolchain runs with what is already available; provide a fallbackPlan).',
    'In "plan", include ONLY target files that must be created/modified (action create|modify|delete|reference). NEVER duplicate a path, NEVER use ".git", NEVER put "git add"/"git commit" in commands.',
    'Each plan step must have: id, step, files[{path,action,summary}], commands[], dependsOn[], verify.',
    'Only valid JSON matching this schema:',
    '```json',
    '{',
    `  "goal": "<one concise sentence in ${replyLang} restating the objective>",`,
    '  "deliverable": {',
    '    "kind": "<one enum value>",',
    `    "primaryArtifact": "<the main artifact you will produce, e.g. index.html, book.pdf, report.xlsx>",`,
    '    "format": "<format/tech, e.g. static HTML+CSS+JS, PDF, xlsx>",',
    `    "description": "<one concise sentence in ${replyLang}>"`,
    '  },',
    '  "strategy": {',
    `    "approach": "<how you will build it, in ${replyLang}>",`,
    '    "toolchain": ["<lang/lib/tool>"],',
    `    "rationale": "<why this approach/environment, in ${replyLang}>"`,
    '  },',
    '  "environment": {',
    '    "runtimes": ["<runtime needed>"],',
    '    "packages": ["<package needed>"],',
    '    "installRequired": false,',
    `    "fallbackPlan": "<what to do if a dependency is unavailable, in ${replyLang}>"`,
    '  },',
    '  "plan": [',
    '    { "id": "1", "step": "<step>", "files": [{ "path": "<path>", "action": "create", "summary": "<concrete>" }], "commands": [], "dependsOn": [], "verify": "<how to check this step>" }',
    '  ],',
    `  "successCriteria": ["<how we know the deliverable is complete & correct, in ${replyLang}>"],`,
    '  "unknowns": [],',
    '  "commitMessage": "<feat(scope): concrete short conventional commit message>"',
    '}',
    '```',
  ].join('\n');
}

function tryParseLenient(rawJson: string): any | null {
  try {
    return JSON.parse(rawJson.trim());
  } catch {
    const repaired = rawJson.trim().replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(repaired);
    } catch {
      return null;
    }
  }
}

function looksLikeTaskProfile(obj: any): boolean {
  return (
    obj &&
    typeof obj === 'object' &&
    obj.deliverable &&
    typeof obj.deliverable === 'object'
  );
}

/**
 * Estrae e normalizza un Task Profile dalla risposta del modello.
 * Ritorna null se non è un profile valido (il chiamante fa fallback al percorso legacy).
 */
export function parseTaskProfile(rawText: string): TaskProfile | null {
  const candidates: string[] = [];
  for (const match of rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    candidates.push(match[1]);
  }
  const rawObjMatch = rawText.match(/\{[\s\S]*"deliverable"[\s\S]*\}/);
  if (rawObjMatch) candidates.push(rawObjMatch[0]);

  for (const candidate of candidates) {
    const parsed = tryParseLenient(candidate);
    if (!looksLikeTaskProfile(parsed)) continue;

    const plan = Array.isArray(parsed.plan)
      ? parsed.plan
          .filter((s: any) => s && typeof s === 'object')
          .map((s: any, idx: number) => ({
            id: String(s.id || idx + 1),
            step: String(s.step || '').trim(),
            files: sanitizeFiles(s.files),
            commands: Array.isArray(s.commands) ? stripGitCommands(s.commands.map(String)) : [],
            dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map((d: unknown) => String(d)) : [],
            verify: String(s.verify || '').trim(),
          }))
      : [];

    const deliverable = parsed.deliverable || {};
    const strategy = parsed.strategy || {};
    const environment = parsed.environment || {};

    return {
      goal: String(parsed.goal || '').trim(),
      deliverable: {
        kind: normalizeDeliverableKind(deliverable.kind),
        primaryArtifact: String(deliverable.primaryArtifact || '').trim(),
        format: String(deliverable.format || '').trim(),
        description: String(deliverable.description || '').trim(),
      },
      strategy: {
        approach: String(strategy.approach || '').trim(),
        toolchain: Array.isArray(strategy.toolchain)
          ? strategy.toolchain.map((t: unknown) => String(t)).filter(Boolean)
          : [],
        rationale: String(strategy.rationale || '').trim(),
      },
      environment: {
        runtimes: Array.isArray(environment.runtimes)
          ? environment.runtimes.map((t: unknown) => String(t)).filter(Boolean)
          : [],
        packages: Array.isArray(environment.packages)
          ? environment.packages.map((t: unknown) => String(t)).filter(Boolean)
          : [],
        installRequired: Boolean(environment.installRequired),
        fallbackPlan: String(environment.fallbackPlan || '').trim(),
      },
      plan,
      successCriteria: Array.isArray(parsed.successCriteria)
        ? parsed.successCriteria.map((c: unknown) => String(c)).filter(Boolean)
        : [],
      unknowns: Array.isArray(parsed.unknowns)
        ? parsed.unknowns.map((u: unknown) => String(u)).filter(Boolean)
        : [],
      commitMessage: String(parsed.commitMessage || '').trim(),
    };
  }

  return null;
}

function sanitizeFiles(rawFiles: unknown): TaskProfile['plan'][number]['files'] {
  if (!Array.isArray(rawFiles)) return [];
  const seen = new Set<string>();
  const out: TaskProfile['plan'][number]['files'] = [];
  for (const raw of rawFiles) {
    if (!raw || typeof raw !== 'object') continue;
    const file = raw as any;
    const path = String(file.path || '').trim().replace(/^\.\//, '');
    if (!path || path.startsWith('/') || path.includes('..')) continue;
    if (/(^|\/)\.git(\/|$)/i.test(path)) continue;
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({
      path,
      action: coercePlanAction(file.action) as TaskProfile['plan'][number]['files'][number]['action'],
      summary: String(file.summary || '').trim(),
    });
  }
  return out;
}

/** Risultato leggero compatibile con il percorso pianificazione legacy. */
export interface LegacyPlanLike {
  explanation: string;
  files: AgentPlannedFileChange[];
  commands: string[];
  commitMessage: string;
  clarificationQuestion: null;
  clarificationOptions?: string[];
}

/**
 * Adapter di compatibilità: appiattisce il Task Profile nella forma del piano legacy
 * (files/commands/commitMessage) così il resto della pipeline resta invariato nello Step 1.
 */
export function profileToLegacyPlan(profile: TaskProfile, fallbackPrompt: string): LegacyPlanLike {
  const files: AgentPlannedFileChange[] = [];
  const seen = new Set<string>();
  const stepMutableFiles = new Map<string, string[]>();
  for (const step of profile.plan) {
    stepMutableFiles.set(
      step.id,
      step.files.filter((f) => f.action !== 'reference').map((f) => f.path)
    );
  }
  for (const step of profile.plan) {
    const upstreamPaths = Array.from(
      new Set(
        (step.dependsOn || []).flatMap((depId) => stepMutableFiles.get(depId) || [])
      )
    );
    for (const file of step.files) {
      if (file.action === 'reference') continue;
      if (seen.has(file.path)) continue;
      seen.add(file.path);
      const filteredDeps = upstreamPaths.filter((p) => p !== file.path);
      files.push({
        path: file.path,
        action: (file.action === 'create' || file.action === 'delete' ? file.action : 'modify'),
        summary: file.summary,
        ...(filteredDeps.length > 0 ? { dependsOn: filteredDeps } : {}),
      });
    }
  }

  const commands = stripGitCommands(profile.plan.flatMap((s) => s.commands)).slice(0, 12);

  const explanation =
    profile.deliverable.description ||
    profile.goal ||
    profile.strategy.approach ||
    fallbackPrompt.slice(0, 120);

  const commitMessage =
    profile.commitMessage || `feat(agent): ${fallbackPrompt.slice(0, 60)}`;

  return {
    explanation,
    files: files.length > 0 ? files : [],
    commands,
    commitMessage,
    clarificationQuestion: null,
  };
}

export interface PlanValidationResult {
  ok: boolean;
  issues: string[];
}

/**
 * Valida il piano contro il Task Profile — NON inietta mai file (sostituisce gli enforce).
 * Controlli di coerenza interni: path duplicati, `.git`, path non valido, piano vuoto.
 */
export function validatePlanAgainstProfile(
  profile: TaskProfile,
  projectPaths: string[] = []
): PlanValidationResult {
  const issues: string[] = [];
  const seen = new Set<string>();
  let fileCount = 0;

  for (const step of profile.plan) {
    for (const file of step.files) {
      fileCount += 1;
      const path = file.path;
      if (!path || path.startsWith('/') || path.includes('..')) {
        issues.push(`Invalid file path: "${path}"`);
      }
      if (/(^|\/)\.git(\/|$)/i.test(path)) {
        issues.push(`Refusing to touch .git: "${path}"`);
      }
      if (seen.has(path)) {
        issues.push(`Duplicate planned path: "${path}"`);
      }
      seen.add(path);
    }
    for (const cmd of step.commands) {
      if (/^git\s/i.test(cmd)) {
        issues.push(`Git commands are handled by the UI, not the agent: "${cmd}"`);
      }
    }
  }

  const readOnlyKinds = new Set(['image']);
  if (fileCount === 0 && !readOnlyKinds.has(profile.deliverable.kind)) {
    issues.push('Plan has no target files.');
  }

  // projectPaths è passato per contesto futuro (es. verifiche su path esistenti);
  // per ora non genera issue, evita falsi positivi.
  void projectPaths;

  return { ok: issues.length === 0, issues };
}

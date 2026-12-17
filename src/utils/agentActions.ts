import { AgentPlannedFileChange } from '../types';
import {
  isBookPdfAssemblyRequest,
  isGreenfieldWebAppRequest,
} from './agentPrompt';

export interface SurgicalEditBlock {
  search: string;
  replace: string;
}

export type ParsedAgentToolAction =
  | { type: 'read_file'; path: string }
  | { type: 'fetch_url'; url: string }
  | { type: 'search_external'; query: string }
  | { type: 'ctx_search'; queries: string[] }
  | { type: 'write_file'; path: string; content: string; unclosed?: boolean }
  | { type: 'edit_file'; path: string; edits: SurgicalEditBlock[] }
  | { type: 'delete_file'; path: string }
  | { type: 'create_directory'; path: string }
  | { type: 'run_command'; command: string };

export interface ParsedAgentPlanResponse {
  explanation: string;
  files: AgentPlannedFileChange[];
  commands: string[];
  commitMessage: string;
}

export function enforceBookPdfAssemblyPlan(
  plan: ParsedAgentPlanResponse,
  userRequest: string,
  projectPaths: string[]
): ParsedAgentPlanResponse {
  if (!isBookPdfAssemblyRequest(userRequest)) return plan;

  const scriptPath =
    projectPaths.find((path) => path.toLowerCase() === 'build_pdf.py') || 'build_pdf.py';
  const scriptExists = projectPaths.some(
    (path) => path.toLowerCase() === scriptPath.toLowerCase()
  );
  const command = 'python3 build_pdf.py';
  return {
    ...plan,
    explanation: 'Creo ed eseguo lo script che assembla tutti i capitoli in un unico PDF con indice iniziale.',
    files: [
      {
        path: scriptPath,
        action: scriptExists ? 'modify' : 'create',
        summary: 'Genera e verifica il PDF completo del libro con indice iniziale',
      },
    ],
    commands: [command],
    commitMessage: 'feat(book): genera il PDF completo con indice',
  };
}

/**
 * Evita che una richiesta generica di Web App client-side su cartella vuota degeneri in un singolo `src/main.ts` Node,
 * lasciando invece piena autonomia architetturale all'Agente quando progetta backend o stack espliciti.
 */
export function enforceGreenfieldWebAppPlan(
  plan: ParsedAgentPlanResponse,
  userRequest: string,
  projectPaths: string[]
): ParsedAgentPlanResponse {
  if (!isGreenfieldWebAppRequest(userRequest, projectPaths)) return plan;
  const hasConcreteMultiFilePlan =
    plan.files.length >= 2 &&
    plan.files.some((f) => /\.(?:html?|php|py|js|ts|tsx|jsx)$/i.test(f.path));
  if (hasConcreteMultiFilePlan) return plan;

  const hasSingleNonStubEntry =
    plan.files.length === 1 &&
    !/^src\/main\.ts$/i.test(plan.files[0].path) &&
    /\.(?:html?|php|py)$/i.test(plan.files[0].path);
  if (hasSingleNonStubEntry) return plan;

  const extraUsefulFiles = plan.files.filter(
    (f) =>
      f.path !== 'src/main.ts' &&
      f.path !== 'index.html' &&
      f.path !== 'styles.css' &&
      f.path !== 'app.js' &&
      /\.(css|js|svg|json)$/i.test(f.path)
  );
  const scaffoldFiles: AgentPlannedFileChange[] = [
    {
      path: 'index.html',
      action: 'create',
      summary: 'Entry-point HTML principale con struttura semantica, controlli interattivi e asset collegati',
    },
    {
      path: 'styles.css',
      action: 'create',
      summary: 'Foglio di stile completo responsive con variabili CSS e layout componenti',
    },
    {
      path: 'app.js',
      action: 'create',
      summary: 'Logica applicativa, gestione eventi DOM, dati e rendering interattivo',
    },
    ...extraUsefulFiles,
  ];
  return {
    ...plan,
    files: deduplicatePlannedFiles(scaffoldFiles),
  };
}

const DAEMON_OR_GLOBAL_CMD_RE =
  /^(?:https?-server\b|npx\s+(?:https?-server|serve|vite|live-server|nodemon)\b|python3?\s+-m\s+(?:http\.server|uvicorn|gunicorn|flask)\b|php\s+-S\b|(?:npm|pnpm|yarn|bun)\s+(?:run\s+(?:dev|start|preview|serve)|start)\b|vite\b|(?:npm|pnpm)\s+(?:install|i)\s+(?:-g|--global)\b)/i;

const FINITE_AGENT_ALLOWED_BINARIES = new Set([
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'node',
  'tsc',
  'tsx',
  'ts-node',
  'deno',
  'vitest',
  'jest',
  'eslint',
  'prettier',
  'cargo',
  'rustc',
  'rustfmt',
  'python',
  'python3',
  'pytest',
  'pip',
  'pip3',
  'uv',
  'ruff',
  'php',
  'composer',
  'go',
  'mvn',
  'gradle',
  'dotnet',
  'git',
  'ls',
  'dir',
  'pwd',
  'echo',
  'cat',
]);

/**
 * Pulisce i comandi suggeriti dall'LLM dividendo liste separate da virgole/`&&`/a capo,
 * rimuovendo prefissi tipo `Bash `/`$ ` ed escludendo server foreground o binari non in whitelist.
 */
export function sanitizeAgentCommands(rawCommands: string[]): string[] {
  const cleaned: string[] = [];

  for (const raw of rawCommands) {
    if (!raw) continue;
    const chunks = raw
      .split(/\r?\n|\s*&&\s*|\s*;\s*/g)
      .flatMap((part) => {
        if (!part.includes(',')) return [part];
        if (/["']/.test(part)) return [part];
        return part.split(/\s*,\s*/g);
      });

    for (const chunk of chunks) {
      let normalized = chunk
        .trim()
        .replace(/^`+|`+$/g, '')
        .replace(/,\s*$/, '')
        .trim();
      // Rimuove prefissi di tool/shell allucinati da modelli piccoli (es. "Bash npm test", "$ pytest")
      normalized = normalized
        .replace(/^(?:Bash|bash|sh|zsh|shell|cmd|powershell)\s*:\s*/i, '')
        .replace(/^(?:Bash|bash|sh|zsh|shell|\$)\s+/i, '')
        .trim();

      if (!normalized) continue;
      if (DAEMON_OR_GLOBAL_CMD_RE.test(normalized)) continue;
      // Syndicate AI gestisce automaticamente checkpoint e commit git tramite UI/Accept
      if (/^git\s+(?:init|add|commit|push|checkout|reset|rebase|merge)\b/i.test(normalized)) {
        continue;
      }

      const firstToken = (normalized.split(/\s+/)[0] || '')
        .toLowerCase()
        .replace(/\.(?:exe|cmd|bat)$/, '');
      if (!FINITE_AGENT_ALLOWED_BINARIES.has(firstToken)) continue;

      if (!cleaned.includes(normalized)) {
        cleaned.push(normalized);
      }
    }
  }

  return cleaned;
}

/**
 * Deduce il linguaggio Monaco Editor dall'estensione del file.
 */
export function inferMonacoLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  const ext = lower.split('.').pop() || '';
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'tsx':
      return 'typescript';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'jsx':
      return 'javascript';
    case 'rs':
      return 'rust';
    case 'py':
      return 'python';
    case 'php':
    case 'phtml':
      return 'php';
    case 'json':
    case 'lock':
      return 'json';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
      return 'css';
    case 'scss':
      return 'scss';
    case 'md':
      return 'markdown';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'toml':
      return 'ini';
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'shell';
    case 'ps1':
      return 'powershell';
    case 'sql':
      return 'sql';
    case 'go':
      return 'go';
    case 'java':
      return 'java';
    case 'xml':
    case 'svg':
      return 'xml';
    default:
      if (lower.endsWith('dockerfile')) return 'dockerfile';
      return 'plaintext';
  }
}

function isValidAgentPlanPath(rawPath: string): boolean {
  const clean = rawPath.trim().replace(/^\.\//, '');
  if (!clean) return false;
  if (clean === '.git' || clean.startsWith('.git/') || clean.includes('/.git')) return false;
  if (/(?:^|\/)relative\/(?:dir\/|path\/)/i.test(clean) || /path\/to\//i.test(clean)) {
    return false;
  }
  return true;
}

function deduplicatePlannedFiles(files: AgentPlannedFileChange[]): AgentPlannedFileChange[] {
  const seen = new Set<string>();
  const unique: AgentPlannedFileChange[] = [];
  for (const f of files) {
    const key = f.path.trim().replace(/^\.\//, '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push({ ...f, path: key });
  }
  return unique;
}

function tryParsePlanJsonLenient(rawJson: string): {
  explanation?: unknown;
  files?: Array<{ path?: unknown; action?: unknown; summary?: unknown }>;
  commands?: unknown[];
  commitMessage?: unknown;
} | null {
  try {
    return JSON.parse(rawJson.trim());
  } catch {
    // Ripara comuni errori JSON di modelli piccoli (es. `"create" if not exists`)
    const repaired = rawJson
      .trim()
      .replace(/("\s*(?:create|modify|delete)"\s+)if\s+not\s+exists/gi, '$1');
    try {
      return JSON.parse(repaired);
    } catch {
      return null;
    }
  }
}

/**
 * Estrae il piano JSON strutturato dalla risposta Fase 1 dell'Agente AI,
 * con fallback euristico se il modello produce testo misto.
 */
export function parseAgentPlanResponse(
  rawText: string,
  fallbackPrompt: string
): ParsedAgentPlanResponse {
  const jsonBlocks = Array.from(rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi));
  for (const match of jsonBlocks) {
    const parsed = tryParsePlanJsonLenient(match[1]);
    if (parsed && (Array.isArray(parsed.files) || typeof parsed.explanation === 'string')) {
      const files: AgentPlannedFileChange[] = (parsed.files || [])
        .filter(
          (f) =>
            f && typeof f.path === 'string' && isValidAgentPlanPath(f.path)
        )
        .map((f) => {
          const act = String(f.action || 'modify').toLowerCase();
          const action: AgentPlannedFileChange['action'] =
            act.includes('create') || act.includes('add')
              ? 'create'
              : act.includes('delete') || act.includes('remove')
                ? 'delete'
                : 'modify';
          return {
            path: String(f.path).trim().replace(/^\.\//, ''),
            action,
            summary: typeof f.summary === 'string' ? f.summary.trim() : '',
          };
        });

      const commands = Array.isArray(parsed.commands)
        ? sanitizeAgentCommands(parsed.commands.map((c) => String(c || '')))
        : [];

      const explanation =
        typeof parsed.explanation === 'string' && parsed.explanation.trim()
          ? parsed.explanation.trim()
          : fallbackPrompt.slice(0, 120);

      const commitMessage =
        typeof parsed.commitMessage === 'string' && parsed.commitMessage.trim()
          ? parsed.commitMessage.trim()
          : `feat(agent): ${fallbackPrompt.slice(0, 60)}`;

      return {
        explanation,
        files: deduplicatePlannedFiles(files),
        commands,
        commitMessage,
      };
    }
  }

  // Fallback se il modello risponde con JSON senza fence
  const rawJsonMatch = rawText.match(/\{[\s\S]*"files"\s*:\s*\[[\s\S]*\]\s*[\s\S]*\}/);
  if (rawJsonMatch) {
    const parsed = tryParsePlanJsonLenient(rawJsonMatch[0]);
    if (parsed && Array.isArray(parsed.files)) {
      return {
        explanation:
          typeof parsed.explanation === 'string' && parsed.explanation.trim()
            ? parsed.explanation.trim()
            : fallbackPrompt.slice(0, 120),
        files: deduplicatePlannedFiles(
          parsed.files
            .filter((f) => typeof f.path === 'string' && isValidAgentPlanPath(f.path))
            .map((f) => ({
              path: String(f.path).trim().replace(/^\.\//, ''),
              action:
                String(f.action || '').toLowerCase().includes('create')
                  ? 'create'
                  : String(f.action || '').toLowerCase().includes('delete')
                    ? 'delete'
                    : 'modify',
              summary: typeof f.summary === 'string' ? f.summary.trim() : '',
            }))
        ),
        commands: Array.isArray(parsed.commands)
          ? sanitizeAgentCommands(parsed.commands.map((c) => String(c || '')))
          : [],
        commitMessage:
          typeof parsed.commitMessage === 'string' && parsed.commitMessage.trim()
            ? parsed.commitMessage.trim()
            : `feat(agent): ${fallbackPrompt.slice(0, 60)}`,
      };
    }
  }

  return {
    explanation: rawText.replace(/```[\s\S]*?```/g, '').trim() || fallbackPrompt,
    files: [],
    commands: [],
    commitMessage: `feat(agent): ${fallbackPrompt.slice(0, 60)}`,
  };
}

export interface StreamingWritePreview {
  path: string;
  content: string;
  isWriting: boolean;
}

/**
 * Estrae in tempo reale l'ultimo blocco `<<<SYND_WRITE path="...">>>` dallo stream LLM
 * per mostrare il codice direttamente dentro Monaco Editor invece che nella box Thinking.
 */
export function extractStreamingWritePreview(rawText: string): StreamingWritePreview | null {
  if (!rawText) return null;
  const openRegex = /<{2,3}SYND_WRITE\s+path=["']([^"'\n]+)["']\s*>{1,3}\r?\n?/gi;
  let lastMatch: RegExpExecArray | null = null;
  for (const m of rawText.matchAll(openRegex)) {
    lastMatch = m;
  }
  if (!lastMatch || typeof lastMatch.index !== 'number') {
    return null;
  }
  const filePath = lastMatch[1].trim().replace(/^\.\//, '');
  if (!filePath) return null;

  const afterOpen = rawText.slice(lastMatch.index + lastMatch[0].length);
  const closeMatch = afterOpen.match(/<{2,3}\/?(?:END_)?SYND_WRITE>{1,3}/i);
  if (closeMatch && typeof closeMatch.index === 'number') {
    return {
      path: filePath,
      content: afterOpen.slice(0, closeMatch.index).replace(/\n$/, ''),
      isWriting: false,
    };
  }
  return {
    path: filePath,
    content: afterOpen,
    isWriting: true,
  };
}

/**
 * Estrae solo l'elenco sintetico delle operazioni in corso dallo stream (senza codice sorgente).
 */
export function extractStreamingOperations(rawText: string): string[] {
  if (!rawText) return [];
  const ops: string[] = [];
  for (const m of rawText.matchAll(/<{2,3}SYND_READ\s+path=["']([^"'\n]+)["']\s*\/?>{1,3}/gi)) {
    const p = m[1].trim().replace(/^\.\//, '');
    const label = `read: ${p}`;
    if (p && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<{2,3}SYND_FETCH\s+url=["']([^"'\n]+)["']\s*\/?>{1,3}/gi)) {
    const u = m[1].trim();
    const label = `fetch: ${u}`;
    if (u && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<{2,3}SYND_SEARCH\s+query=["']([^"'\n]+)["']\s*\/?>{1,3}/gi)) {
    const q = m[1].trim();
    const label = `search: ${q}`;
    if (q && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<{2,3}SYND_CTX_SEARCH\s+(?:query|queries)=["']([^"'\n]+)["']\s*\/?>{1,3}/gi)) {
    const q = m[1].trim();
    const label = `ctx: ${q}`;
    if (q && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<{2,3}SYND_WRITE\s+path=["']([^"'\n]+)["']\s*>{1,3}/gi)) {
    const p = m[1].trim().replace(/^\.\//, '');
    const label = `write: ${p}`;
    if (p && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<{2,3}SYND_EDIT\s+path=["']([^"'\n]+)["']\s*>{1,3}/gi)) {
    const p = m[1].trim().replace(/^\.\//, '');
    const label = `edit: ${p}`;
    if (p && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<{2,3}SYND_DELETE\s+path=["']([^"'\n]+)["']\s*\/?>{1,3}/gi)) {
    const p = m[1].trim().replace(/^\.\//, '');
    const label = `delete: ${p}`;
    if (p && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<{2,3}SYND_MKDIR\s+path=["']([^"'\n]+)["']\s*\/?>{1,3}/gi)) {
    const p = m[1].trim().replace(/^\.\//, '');
    const label = `mkdir: ${p}`;
    if (p && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<{2,3}SYND_CMD>{1,3}\s*([^\n<]+)/gi)) {
    const cmd = m[1].trim();
    const label = `cmd: ${cmd}`;
    if (cmd && !ops.includes(label)) ops.push(label);
  }
  return ops;
}

const SYND_TOOL_DELIMITER_RE =
  /<{2,3}(?:SYND_READ|SYND_FETCH|SYND_SEARCH|SYND_CTX_SEARCH|SYND_WRITE|END_SYND_WRITE|SYND_EDIT|END_SYND_EDIT|SYND_DELETE|SYND_MKDIR|SYND_CMD|END_SYND_CMD)\b/i;

const SHELL_FENCE_LANGS = new Set([
  'bash',
  'sh',
  'zsh',
  'shell',
  'console',
  'terminal',
  'cmd',
  'powershell',
  'ps1',
]);

function isValidAgentFileContent(filePath: string, content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;

  const isSyndicatePromptOrParser = /(?:^|\/)(?:agentActions\.ts|agentPrompt\.ts)$/i.test(
    filePath
  );
  if (!isSyndicatePromptOrParser && SYND_TOOL_DELIMITER_RE.test(trimmed)) {
    return false;
  }

  const lowerPath = filePath.toLowerCase();
  if (/(?:^|\/)package(?:-lock)?\.json$/i.test(lowerPath)) {
    try {
      const parsed = JSON.parse(trimmed);
      return Boolean(parsed && typeof parsed === 'object');
    } catch {
      return false;
    }
  }
  if (lowerPath.endsWith('.json')) {
    return trimmed.startsWith('{') || trimmed.startsWith('[');
  }
  return true;
}

function unwrapOuterMarkdownFence(rawContent: string, filePath?: string): string {
  const trimmed = rawContent.trim();
  const m = trimmed.match(/^```[a-zA-Z0-9_+-]*[^\n]*\r?\n([\s\S]*?)\r?\n```\s*$/);
  let cleaned = m && typeof m[1] === 'string' ? m[1] : rawContent;
  if (filePath && /\.(?:js|mjs|ts)$/i.test(filePath)) {
    cleaned = cleaned
      .replace(/^\s*<script(?:\s+[^>]*)?>\s*\r?\n?/i, '')
      .replace(/\r?\n?\s*<\/script>\s*$/i, '');
  } else if (filePath && /\.css$/i.test(filePath)) {
    cleaned = cleaned
      .replace(/^\s*<style(?:\s+[^>]*)?>\s*\r?\n?/i, '')
      .replace(/\r?\n?\s*<\/style>\s*$/i, '');
  }
  return cleaned.replace(/\n$/, '');
}

function guessPlannedPathByLang(
  lang: string,
  plannedPaths: string[],
  usedPaths: Set<string>
): string {
  const candidates = plannedPaths.filter((p) => !usedPaths.has(p));
  if (candidates.length === 0) return '';
  const l = lang.toLowerCase();
  const extMatch = candidates.find((p) => {
    const ext = p.toLowerCase().split('.').pop() || '';
    if (l === 'html' || l === 'htm') return ext === 'html' || ext === 'htm';
    if (l === 'css' || l === 'scss') return ext === 'css' || ext === 'scss';
    if (l === 'js' || l === 'javascript' || l === 'mjs') return ext === 'js' || ext === 'mjs';
    if (l === 'ts' || l === 'typescript') return ext === 'ts' || ext === 'tsx';
    if (l === 'py' || l === 'python') return ext === 'py';
    if (l === 'php') return ext === 'php' || ext === 'phtml';
    if (l === 'json') return ext === 'json';
    return false;
  });
  return extMatch || candidates[0] || '';
}

function parseSurgicalEditBlocks(rawBody: string): SurgicalEditBlock[] {
  const edits: SurgicalEditBlock[] = [];
  const rawConflictMarkerRe = /^(?:<{5,}\s*(?:SEARCH|HEAD)?|={5,}\s*|>{5,}\s*(?:REPLACE)?)\s*$/m;
  const blockRe =
    /<{2,3}SEARCH>{1,3}\r?\n?([\s\S]*?)\r?\n?<{2,3}REPLACE>{1,3}\r?\n?([\s\S]*?)(?=\r?\n?<{2,3}SEARCH>{1,3}|$)/gi;
  for (const m of rawBody.matchAll(blockRe)) {
    const search = unwrapOuterMarkdownFence(m[1]).replace(/\r\n/g, '\n');
    const replace = unwrapOuterMarkdownFence(m[2]).replace(/\r\n/g, '\n');
    if (search.trim().length > 0 && !rawConflictMarkerRe.test(replace)) {
      edits.push({ search, replace });
    }
  }
  if (edits.length === 0) {
    const legacyRe =
      /<<<<<<<\s*SEARCH\r?\n([\s\S]*?)\r?\n=======\r?\n([\s\S]*?)\r?\n>>>>>>>\s*REPLACE/g;
    for (const m of rawBody.matchAll(legacyRe)) {
      const search = m[1].replace(/\r\n/g, '\n');
      const replace = m[2].replace(/\r\n/g, '\n');
      if (search.trim().length > 0 && !rawConflictMarkerRe.test(replace)) {
        edits.push({ search, replace });
      }
    }
  }
  return edits;
}

/**
 * Applica patch chirurgiche `search -> replace` su un file esistente:
 * tenta prima il match esatto, poi il fallback tollerante su indentazione/spazi di fine riga.
 */
export function applySurgicalEdits(
  originalContent: string,
  edits: SurgicalEditBlock[]
): {
  ok: boolean;
  nextContent: string;
  matchedCount: number;
  unmatchedSearches: string[];
} {
  let content = originalContent.replace(/\r\n/g, '\n');
  let matchedCount = 0;
  const unmatchedSearches: string[] = [];

  if (
    content.length > 800 &&
    edits.some(
      (e) =>
        e.search.length > content.length * 0.55 &&
        e.replace.trim().length < e.search.trim().length * 0.15
    )
  ) {
    return {
      ok: false,
      nextContent: originalContent,
      matchedCount: 0,
      unmatchedSearches: [
        'Refused destructive edit that deletes >55% of the file with a short snippet; output complete <<<SYND_WRITE>>> instead.',
      ],
    };
  }

  for (const edit of edits) {
    const rawSearch = edit.search.replace(/\r\n/g, '\n');
    const search = /^L\d+:\s?/m.test(rawSearch)
      ? rawSearch.replace(/^L\d+:\s?/gm, '')
      : rawSearch;
    const rawReplace = edit.replace.replace(/\r\n/g, '\n');
    const replace = /^L\d+:\s?/m.test(rawSearch)
      ? rawReplace.replace(/^L\d+:\s?/gm, '')
      : rawReplace;
    if (!search.trim()) continue;

    const exactIdx = content.indexOf(search);
    if (exactIdx !== -1) {
      content =
        content.slice(0, exactIdx) + replace + content.slice(exactIdx + search.length);
      matchedCount += 1;
      continue;
    }

    // Fallback tollerante per riga (ignora differenze di spazi bianchi/indentazione ai bordi)
    const contentLines = content.split('\n');
    const searchLines = search.split('\n');
    while (searchLines.length > 0 && searchLines[0].trim() === '') searchLines.shift();
    while (searchLines.length > 0 && searchLines[searchLines.length - 1].trim() === '') {
      searchLines.pop();
    }

    let foundStart = -1;
    let foundEnd = -1;
    if (searchLines.length > 0) {
      for (let start = 0; start < contentLines.length; start += 1) {
        if (contentLines[start].trim() !== searchLines[0].trim()) continue;
        let ci = start;
        let si = 0;
        let allMatch = true;
        while (si < searchLines.length) {
          if (ci >= contentLines.length) {
            allMatch = false;
            break;
          }
          if (contentLines[ci].trim() === '' && searchLines[si].trim() !== '') {
            ci += 1;
            continue;
          }
          if (contentLines[ci].trim() !== searchLines[si].trim()) {
            allMatch = false;
            break;
          }
          ci += 1;
          si += 1;
        }
        if (allMatch) {
          foundStart = start;
          foundEnd = ci;
          break;
        }
      }
    }

    if (foundStart !== -1 && foundEnd > foundStart) {
      const replaceLines = replace.split('\n');
      contentLines.splice(foundStart, foundEnd - foundStart, ...replaceLines);
      content = contentLines.join('\n');
      matchedCount += 1;
    } else {
      unmatchedSearches.push(search.slice(0, 140));
    }
  }

  return {
    ok: matchedCount > 0 && unmatchedSearches.length === 0,
    nextContent: content,
    matchedCount,
    unmatchedSearches,
  };
}

/**
 * Estrae tutte le azioni tool (write_file, edit_file, delete_file, create_directory, run_command)
 * dalla risposta Fase 2 dell'Agente, includendo parsing resiliente e fallback su blocchi markdown.
 */
export function parseAgentToolActions(
  rawText: string,
  plannedPaths: string[] = []
): { actions: ParsedAgentToolAction[]; summaryText: string } {
  const actions: ParsedAgentToolAction[] = [];

  // 0. Investigation tools: <<<SYND_READ>>>, <<<SYND_FETCH>>>, <<<SYND_SEARCH>>> (tollerante su <</<<< e >>/>>>)
  const readRegex = /<{2,3}SYND_READ\s+path=["']([^"'\n]+)["']\s*\/?>{1,3}/gi;
  for (const match of rawText.matchAll(readRegex)) {
    const filePath = match[1].trim().replace(/^\.\//, '');
    if (filePath && isValidAgentPlanPath(filePath)) {
      actions.push({ type: 'read_file', path: filePath });
    }
  }

  const fetchRegex = /<{2,3}SYND_FETCH\s+url=["']([^"'\n]+)["']\s*\/?>{1,3}/gi;
  for (const match of rawText.matchAll(fetchRegex)) {
    const url = match[1].trim();
    if (/^https?:\/\//i.test(url)) {
      actions.push({ type: 'fetch_url', url });
    }
  }

  const searchRegex = /<{2,3}SYND_SEARCH\s+query=["']([^"'\n]+)["']\s*\/?>{1,3}/gi;
  for (const match of rawText.matchAll(searchRegex)) {
    const query = match[1].trim();
    if (query.length >= 2) {
      actions.push({ type: 'search_external', query });
    }
  }

  const ctxSearchRegex = /<{2,3}SYND_CTX_SEARCH\s+(?:query|queries)=["']([^"'\n]+)["']\s*\/?>{1,3}/gi;
  for (const match of rawText.matchAll(ctxSearchRegex)) {
    const rawQ = match[1].trim();
    const queries = rawQ
      .split('|')
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
      .slice(0, 4);
    if (queries.length > 0) {
      actions.push({ type: 'ctx_search', queries });
    }
  }

  // 1. Delimitatori espliciti <<<SYND_WRITE path="...">>> (tollerante su <</<<< e chiusure imperfette)
  const openWriteRegex = /<{2,3}SYND_WRITE\s+path=["']([^"'\n]+)["']\s*>{1,3}\r?\n?/gi;
  const closeWriteMarkerRe =
    /(?:<{2,3}\/?(?:END_)?SYND_WRITE>{1,3}|<\/SYND_WRITE>)/i;
  const nextToolMarkerRe =
    /<{2,3}SYND_(?:WRITE|EDIT|DELETE|MKDIR|CMD|READ|FETCH|SEARCH|CTX_SEARCH)\b/i;

  const writeMatches = Array.from(rawText.matchAll(openWriteRegex));
  for (let i = 0; i < writeMatches.length; i += 1) {
    const match = writeMatches[i];
    if (typeof match.index !== 'number') continue;
    const filePath = match[1].trim().replace(/^\.\//, '');
    const bodyStart = match.index + match[0].length;
    const rest = rawText.slice(bodyStart);

    const closeMatch = rest.match(closeWriteMarkerRe);
    const nextToolMatch = rest.match(nextToolMarkerRe);
    let endOffset = rest.length;
    if (closeMatch && typeof closeMatch.index === 'number') {
      endOffset = Math.min(endOffset, closeMatch.index);
    }
    if (nextToolMatch && typeof nextToolMatch.index === 'number') {
      endOffset = Math.min(endOffset, nextToolMatch.index);
    }

    const rawBody = rest.slice(0, endOffset);
    const cleanBody = unwrapOuterMarkdownFence(rawBody, filePath);
    // Se il tag finale mancava del tutto a fine stream, traccia `unclosed: true` cosi' lo store puo' rifiutare
    // di sovrascrivere un file esistente con un output troncato a meta' (es. limite maxTokens).
    const hadExplicitClose = Boolean(
      closeMatch && typeof closeMatch.index === 'number' && closeMatch.index <= endOffset
    );
    const bodyValid = hadExplicitClose ? cleanBody.trim().length > 0 : cleanBody.trim().length >= 30;

    if (
      filePath &&
      bodyValid &&
      isValidAgentPlanPath(filePath) &&
      isValidAgentFileContent(filePath, cleanBody)
    ) {
      actions.push({
        type: 'write_file',
        path: filePath,
        content: cleanBody,
        unclosed: !hadExplicitClose,
      });
    }
  }

  const writeRegex =
    /<{2,3}SYND_WRITE\s+path=["']([^"'\n]+)["']\s*>{1,3}\r?\n?[\s\S]*?(?:(?:<{2,3}\/?(?:END_)?SYND_WRITE>{1,3}|<\/SYND_WRITE>)|(?=<{2,3}SYND_(?:WRITE|EDIT|DELETE|MKDIR|CMD|READ|FETCH|SEARCH|CTX_SEARCH)\b)|$)/gi;

  // 1b. Patch chirurgiche <<<SYND_EDIT path="...">>><<<SEARCH>>>...<<<REPLACE>>>...<<<END_SYND_EDIT>>>
  const openEditRegex = /<{2,3}SYND_EDIT\s+path=["']([^"'\n]+)["']\s*>{1,3}\r?\n?/gi;
  const closeEditMarkerRe =
    /(?:<{2,3}\/?(?:END_)?SYND_EDIT>{1,3}|<\/SYND_EDIT>)/i;
  const editMatches = Array.from(rawText.matchAll(openEditRegex));
  for (const match of editMatches) {
    if (typeof match.index !== 'number') continue;
    const filePath = match[1].trim().replace(/^\.\//, '');
    const bodyStart = match.index + match[0].length;
    const rest = rawText.slice(bodyStart);
    const closeMatch = rest.match(closeEditMarkerRe);
    const nextToolMatch = rest.match(nextToolMarkerRe);
    let endOffset = rest.length;
    if (closeMatch && typeof closeMatch.index === 'number') {
      endOffset = Math.min(endOffset, closeMatch.index);
    }
    if (nextToolMatch && typeof nextToolMatch.index === 'number') {
      endOffset = Math.min(endOffset, nextToolMatch.index);
    }
    // Mai applicare una patch troncata senza chiusura esplicita: rischierebbe di tagliare a meta' il file!
    const hadExplicitClose = Boolean(
      closeMatch && typeof closeMatch.index === 'number' && closeMatch.index <= endOffset
    );
    if (!hadExplicitClose) {
      continue;
    }
    const rawBody = rest.slice(0, endOffset);
    const edits = parseSurgicalEditBlocks(rawBody);
    if (filePath && edits.length > 0 && isValidAgentPlanPath(filePath)) {
      actions.push({ type: 'edit_file', path: filePath, edits });
    }
  }

  const editRegex =
    /<{2,3}SYND_EDIT\s+path=["']([^"'\n]+)["']\s*>{1,3}\r?\n?[\s\S]*?(?:(?:<{2,3}\/?(?:END_)?SYND_EDIT>{1,3}|<\/SYND_EDIT>)|(?=<{2,3}SYND_(?:WRITE|EDIT|DELETE|MKDIR|CMD|READ|FETCH|SEARCH|CTX_SEARCH)\b)|$)/gi;

  // 2. <<<SYND_DELETE path="..." />>> (tollerante su />> e />>>)
  const deleteRegex = /<{2,3}SYND_DELETE\s+path=["']([^"'\n]+)["']\s*\/?>{1,3}/gi;
  for (const match of rawText.matchAll(deleteRegex)) {
    const filePath = match[1].trim().replace(/^\.\//, '');
    if (filePath && isValidAgentPlanPath(filePath)) {
      actions.push({ type: 'delete_file', path: filePath });
    }
  }

  // 3. <<<SYND_MKDIR path="..." />>>
  const mkdirRegex = /<{2,3}SYND_MKDIR\s+path=["']([^"'\n]+)["']\s*\/?>{1,3}/gi;
  for (const match of rawText.matchAll(mkdirRegex)) {
    const dirPath = match[1].trim().replace(/^\.\//, '');
    if (dirPath && isValidAgentPlanPath(dirPath)) {
      actions.push({ type: 'create_directory', path: dirPath });
    }
  }

  // 4. <<<SYND_CMD>>>...<<<END_SYND_CMD>>>
  const cmdRegex = /<{2,3}SYND_CMD>{1,3}\s*([\s\S]*?)\s*(?:<{2,3}\/?(?:END_)?SYND_CMD>{1,3}|<\/SYND_CMD>)/gi;
  for (const match of rawText.matchAll(cmdRegex)) {
    for (const cmd of sanitizeAgentCommands([match[1]])) {
      actions.push({ type: 'run_command', command: cmd });
    }
  }

  // 5. Fallback: se il modello ha usato ```lang path/to/file.ext, intestazione sopra il blocco o commento nella prima riga
  if (!actions.some((a) => a.type === 'write_file' || a.type === 'edit_file')) {
    const fenceRegex = /```([a-zA-Z0-9_+-]*)(?:[ \t]+([^\n`]+))?\r?\n([\s\S]*?)```/g;
    const usedFallbackPaths = new Set<string>();
    for (const match of rawText.matchAll(fenceRegex)) {
      const lang = (match[1] || '').toLowerCase();
      if (lang === 'json') continue;
      const body = match[3] || '';
      if (SYND_TOOL_DELIMITER_RE.test(body)) continue;

      let pathHint = (match[2] || '').trim().replace(/^file:\s*/i, '').replace(/^\.\//, '');

      if (!pathHint && typeof match.index === 'number') {
        const beforeSlice = rawText.slice(Math.max(0, match.index - 180), match.index);
        const headerLines = beforeSlice.trim().split(/\r?\n/).slice(-2).join(' ');
        const headerPathMatch = headerLines.match(
          /([A-Za-z0-9_./-]+\.(?:html?|css|scss|jsx?|tsx?|mjs|cjs|mts|cts|php|py|rs|json|md))\b/i
        );
        if (headerPathMatch) {
          pathHint = headerPathMatch[1].replace(/^\.\//, '');
        }
      }

      if (!pathHint) {
        const firstLine = body.split('\n')[0]?.trim() || '';
        const commentPath = firstLine.match(
          /^(?:\/\/|#|--|\/\*|<!--)\s*(?:file:\s*)?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)\s*(?:\*\/|-->)?$/
        );
        if (commentPath) {
          pathHint = commentPath[1].replace(/^\.\//, '');
        }
      }

      if (!pathHint && SHELL_FENCE_LANGS.has(lang)) {
        continue;
      }

      if (!pathHint && plannedPaths.length > 0) {
        pathHint = guessPlannedPathByLang(lang, plannedPaths, usedFallbackPaths);
      }

      const cleanContent = body.replace(/\n$/, '');
      if (
        pathHint &&
        isValidAgentPlanPath(pathHint) &&
        isValidAgentFileContent(pathHint, cleanContent)
      ) {
        usedFallbackPaths.add(pathHint);
        actions.push({ type: 'write_file', path: pathHint, content: cleanContent });
      }
    }
  }

  // Rimuove i blocchi tool grezzi ed eventuali intestazioni di protocollo copiate dal prompt
  const summaryText = rawText
    .replace(
      /(?:^|\n)#{0,6}\s*(?:Read another existing project file[^:\n]*:|Delete a file or create a directory:|Create or overwrite a file[^:\n]*:|Surgical patch an EXISTING file[^:\n]*:|Write\/create a NEW file[^:\n]*:|Search (?:the web|web API docs)[^:\n]*:|Fetch a public[^:\n]*:|Run a finite[^:\n]*:)\s*/gi,
      '\n'
    )
    .replace(readRegex, (_, p) => `\n🔎 \`read_file(${p})\``)
    .replace(fetchRegex, (_, u) => `\n🌐 \`fetch_url(${u})\``)
    .replace(searchRegex, (_, q) => `\n🔍 \`search_external(${q})\``)
    .replace(ctxSearchRegex, (_, q) => `\n📚 \`ctx_search(${q})\``)
    .replace(writeRegex, (_, p) => `\n✅ \`write_file(${p})\``)
    .replace(editRegex, (_, p) => `\n✂️ \`edit_file(${p})\``)
    .replace(deleteRegex, (_, p) => `\n🗑️ \`delete_file(${p})\``)
    .replace(mkdirRegex, (_, p) => `\n📁 \`create_directory(${p})\``)
    .replace(cmdRegex, (_, c) => `\n💻 \`run_command(${c})\``)
    .replace(/<{2,3}\/?(?:END_)?(?:SYND_[A-Z_]+|SEARCH|REPLACE)(?:\s+[^>\n]*)?\/?>{0,3}/gi, '')
    .replace(/<\/SYND_(?:WRITE|EDIT|CMD)>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { actions, summaryText: summaryText || rawText.trim() };
}

function resolveTemplateAssetPath(rawRef: string): { path: string; isDynamicTemplate: boolean } {
  const ref = rawRef.trim();
  const urlForMatch = ref.match(/url_for\(\s*['"]static['"]\s*,\s*filename=['"]([^'"]+)['"]\s*\)/i);
  if (urlForMatch?.[1]) {
    return {
      path: `static/${urlForMatch[1].replace(/^\.\//, '').replace(/^\//, '').split('?')[0]}`,
      isDynamicTemplate: false,
    };
  }
  const djangoStaticMatch = ref.match(/\{%\s*static\s+['"]([^'"]+)['"]\s*%\}/i);
  if (djangoStaticMatch?.[1]) {
    return {
      path: `static/${djangoStaticMatch[1].replace(/^\.\//, '').replace(/^\//, '').split('?')[0]}`,
      isDynamicTemplate: false,
    };
  }
  if (ref.includes('{{') || ref.includes('{%') || ref.includes('<?')) {
    return { path: ref, isDynamicTemplate: true };
  }
  return {
    path: ref.replace(/^\.\//, '').replace(/^\//, '').split('?')[0],
    isDynamicTemplate: false,
  };
}

/**
 * Verifica statica cross-file per app web/frontend generate dall'Agente:
 * rileva asset HTML mancanti, ID DOM inesistenti, stub `fetch()` senza parsing JSON e variabili DOM non dichiarate.
 */
export function validateFrontendProjectIntegrity(
  files: Array<{ path: string; content: string }>,
  allProjectPaths: string[]
): string[] {
  const issues: string[] = [];
  const pathSet = new Set(
    [...allProjectPaths, ...files.map((f) => f.path)].map((p) =>
      p.trim().replace(/^\.\//, '')
    )
  );
  const htmlFiles = files.filter((f) => /\.(?:html?|php|phtml)$/i.test(f.path));
  const scriptFiles = files.filter((f) => /\.(?:js|mjs|jsx|ts|tsx)$/i.test(f.path));

  const htmlIds = new Set<string>();
  for (const html of htmlFiles) {
    const seenHtmlIds = new Set<string>();
    for (const m of html.content.matchAll(/\bid=["']([A-Za-z0-9_-]+)["']/g)) {
      if (seenHtmlIds.has(m[1])) {
        issues.push(
          `[${html.path}] Attributo DOM duplicato id="${m[1]}" nello stesso file HTML (rimuovi il duplicato).`
        );
      }
      seenHtmlIds.add(m[1]);
      htmlIds.add(m[1]);
    }
    for (const m of html.content.matchAll(
      /<(?:script|link)[^>]+(?:src|href)=(?:"([^"]+)"|'([^']+)')/gi
    )) {
      const ref = (m[1] || m[2] || '').trim();
      if (!ref || /^(?:https?:|\/\/|data:|#|mailto:)/i.test(ref)) {
        continue;
      }
      const resolved = resolveTemplateAssetPath(ref);
      if (resolved.isDynamicTemplate) continue;
      const normalized = resolved.path;
      if (
        !pathSet.has(normalized) &&
        !pathSet.has(`public/${normalized}`) &&
        !pathSet.has(`static/${normalized}`) &&
        !pathSet.has(`dist/${normalized}`)
      ) {
        issues.push(
          `[${html.path}] Asset locale referenziato non trovato: "${ref}"`
        );
      }
    }
    if (
      /\.html?$/i.test(html.path) &&
      html.content.length > 80 &&
      !/<html[\s>]/i.test(html.content) &&
      !/<body[\s>]/i.test(html.content)
    ) {
      issues.push(
        `[${html.path}] Struttura HTML incompleta: manca <!DOCTYPE html><html><head>...<body>...</body></html>`
      );
    }
    const referencedScripts = Array.from(
      html.content.matchAll(/<script[^>]+src=(?:"([^"]+)"|'([^']+)')/gi)
    ).map((m) => resolveTemplateAssetPath(m[1] || m[2] || '').path);
    const standaloneAppJs = scriptFiles.find((s) => /(?:^|\/)(?:app|main)\.m?js$/i.test(s.path));
    if (
      !pathSet.has('package.json') &&
      standaloneAppJs &&
      !referencedScripts.some((ref) => ref === standaloneAppJs.path || ref.endsWith(`/${standaloneAppJs.path}`))
    ) {
      issues.push(
        `[${html.path}] Script applicativo "${standaloneAppJs.path}" presente nel progetto ma non collegato con <script src="./${standaloneAppJs.path}"></script>.`
      );
    }
  }

  for (const js of scriptFiles) {
    for (const m of js.content.matchAll(/\bid=["']([A-Za-z0-9_-]+)["']/g)) {
      htmlIds.add(m[1]);
    }
  }

  for (const js of scriptFiles) {
    if (htmlFiles.length > 0 && /\.(?:js|mjs)$/i.test(js.path)) {
      for (const m of js.content.matchAll(
        /document\.(?:getElementById\(\s*["']([^"']+)["']\s*\)|querySelector\(\s*["']#([A-Za-z0-9_-]+)["']\s*\))/g
      )) {
        const targetId = m[1] || m[2];
        if (targetId && !htmlIds.has(targetId)) {
          issues.push(
            `[${js.path}] Selettore DOM #${targetId} non trovato in nessun file HTML del progetto.`
          );
        }
      }
    }

    if (
      !pathSet.has('package.json') &&
      /(?:from\s+['"]node-fetch['"]|require\s*\(\s*['"]node-fetch['"]\s*\))/.test(js.content)
    ) {
      issues.push(
        `[${js.path}] 'node-fetch' non funziona nel browser e manca package.json; usa JavaScript vanilla/Canvas o fetch() nativo con fallback offline.`
      );
    }

    const baseDir = js.path.includes('/') ? js.path.slice(0, js.path.lastIndexOf('/')) : '';
    for (const m of js.content.matchAll(
      /(?:from\s+|import\s*\(|require\s*\()\s*['"](\.\.?\/[^'"]+)['"]/g
    )) {
      const rawRel = m[1].trim().split('?')[0];
      const joinedParts = [...(baseDir ? baseDir.split('/') : []), ...rawRel.split('/')];
      const resolvedParts: string[] = [];
      for (const seg of joinedParts) {
        if (!seg || seg === '.') continue;
        if (seg === '..') resolvedParts.pop();
        else resolvedParts.push(seg);
      }
      const resolved = resolvedParts.join('/');
      const candidates = [
        resolved,
        `${resolved}.js`,
        `${resolved}.mjs`,
        `${resolved}.ts`,
        `${resolved}.jsx`,
        `${resolved}.tsx`,
        `${resolved}/index.js`,
        `${resolved}/index.ts`,
        `${resolved}/index.tsx`,
      ];
      if (!candidates.some((c) => pathSet.has(c))) {
        issues.push(
          `[${js.path}] Import locale inesistente: "${rawRel}" (modulo assente nel progetto).`
        );
      }
    }

    if (/\bfetch\s*\(/.test(js.content)) {
      const parsesBody = /\.(?:json|text|blob|arrayBuffer)\s*\(/.test(js.content);
      if (!parsesBody) {
        issues.push(
          `[${js.path}] Chiama fetch() senza leggere la risposta (.json() / .text()) né renderizzare i dati.`
        );
      }
    }

    if (/api\.twelvedata\.com\/v1\//i.test(js.content)) {
      issues.push(
        `[${js.path}] Endpoint TwelveData non valido (/v1/ non esiste su api.twelvedata.com; usa /stocks, /quote o /time_series).`
      );
    }

    // Rileva assegnazioni a possibili variabili DOM non dichiarate (es. `debugMessage.textContent = ...`)
    const declaredNames = new Set<string>([
      'window',
      'document',
      'console',
      'navigator',
      'location',
      'history',
      'localStorage',
      'sessionStorage',
      'this',
      'globalThis',
      'module',
      'exports',
      'process',
    ]);
    for (const m of js.content.matchAll(
      /\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g
    )) {
      declaredNames.add(m[1]);
    }
    for (const m of js.content.matchAll(
      /(?:const|let|var)\s*\{([^}]+)\}/g
    )) {
      for (const part of m[1].split(',')) {
        const clean = part.split(':')[0]?.split('=')[0]?.trim();
        if (clean && /^[A-Za-z_$][\w$]*$/.test(clean)) {
          declaredNames.add(clean);
        }
      }
    }
    for (const m of js.content.matchAll(
      /\b([A-Za-z_$][\w$]*)\.(?:textContent|innerHTML|innerText|value|style)\s*=/g
    )) {
      const ident = m[1];
      if (!declaredNames.has(ident) && !htmlIds.has(ident)) {
        issues.push(
          `[${js.path}] Variabile DOM "${ident}" usata prima/senza dichiarazione (const ${ident} = document.getElementById(...)).`
        );
      }
    }

    if (htmlFiles.length > 0 && /\.(?:js|mjs)$/i.test(js.path)) {
      for (const fnMatch of js.content.matchAll(
        /\b(renderChart|drawChart|updateChart|renderAssetsList|updateUI)\s*\(\s*\)\s*\{/g
      )) {
        const fnName = fnMatch[1];
        const occurrences = js.content.match(new RegExp(`\\b${fnName}\\b`, 'g'))?.length || 0;
        const referencedInHtml = htmlFiles.some((h) => h.content.includes(fnName));
        if (occurrences <= 1 && !referencedInHtml) {
          issues.push(
            `[${js.path}] Funzione di rendering "${fnName}()" definita ma mai invocata nel flusso dati/init.`
          );
        }
      }
    }
  }

  const allScriptText = scriptFiles.map((s) => s.content).join('\n');
  for (const html of htmlFiles) {
    for (const m of html.content.matchAll(
      /<[^>]*\bid=["']([A-Za-z0-9_-]+)["'][^>]*style=["'][^"']*display\s*:\s*none[^"']*["'][^>]*>/gi
    )) {
      const hiddenId = m[1];
      const hasShowCode =
        allScriptText.includes(hiddenId) && /\.style\.display\s*=/.test(allScriptText);
      if (!hasShowCode) {
        issues.push(
          `[${html.path}] Elemento #${hiddenId} ha style="display:none" fisso ma nessuno script lo rende visibile.`
        );
      }
    }
    for (const m of html.content.matchAll(
      /\bonclick=["']\s*(?:[A-Za-z_$][\w$]*\.)?([A-Za-z_$][\w$]*)\s*\(/gi
    )) {
      const handlerName = m[1];
      if (!allScriptText.includes(handlerName)) {
        issues.push(
          `[${html.path}] Handler onclick="${handlerName}()" non definito negli script del progetto.`
        );
      }
    }
  }

  return Array.from(new Set(issues));
}

export interface ReviewFinding {
  severity: 'critical' | 'warning';
  message: string;
}

const KNOWN_SECRET_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'OpenAI/API key (sk-*)', pattern: /\bsk-[a-zA-Z0-9]{20,}/ },
  { label: 'GitHub PAT (ghp_*)', pattern: /\bghp_[a-zA-Z0-9]{36}\b/ },
  { label: 'Google API key (AIza*)', pattern: /\bAIza[a-zA-Z0-9_-]{35}\b/ },
  { label: 'AWS Access Key (AKIA*)', pattern: /\bAKIA[A-Z0-9]{16}\b/ },
];

const GENERIC_SECRET_ASSIGN_RE =
  /\b(api[_-]?key|secret|password|token)\s*[:=]\s*(['"])([^'"\n]{16,})\2/gi;

function isPlaceholderSecretValue(value: string): boolean {
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed) return true;
  if (
    lower.includes('placeholder') ||
    lower.includes('changeme') ||
    lower.includes('replace-me') ||
    lower.includes('replace_me') ||
    lower.includes('example') ||
    lower.includes('sample') ||
    lower.includes('dummy') ||
    lower.startsWith('your-') ||
    lower.startsWith('your_') ||
    lower.includes('your-key') ||
    lower.includes('your_key') ||
    lower.includes('your-token') ||
    lower.includes('your_token') ||
    lower.includes('insert_') ||
    lower.includes('enter_') ||
    /^(?:xxx+|test[-_]|demo[-_]|fake[-_])/.test(lower)
  ) {
    return true;
  }
  if (/^(.)\1+$/.test(trimmed) || /^[*•.-]+$/.test(trimmed)) {
    return true;
  }
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    return true;
  }
  return false;
}

/**
 * Esegue una verifica statica deterministica (zero LLM token cost) sul contenuto
 * generato prima di scriverlo su disco o proporre il diff.
 */
export function reviewStaticContent(content: string): ReviewFinding[] {
  if (!content || !content.trim()) return [];

  const findings: ReviewFinding[] = [];
  let secretDetected = false;

  for (const { label, pattern } of KNOWN_SECRET_PATTERNS) {
    if (pattern.test(content)) {
      findings.push({
        severity: 'critical',
        message: `Possible hardcoded secret detected (${label}). Move credentials to environment variables.`,
      });
      secretDetected = true;
      break;
    }
  }

  if (!secretDetected) {
    GENERIC_SECRET_ASSIGN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = GENERIC_SECRET_ASSIGN_RE.exec(content)) !== null) {
      const candidate = match[3] || '';
      if (!isPlaceholderSecretValue(candidate)) {
        findings.push({
          severity: 'critical',
          message: `Possible hardcoded ${match[1]} literal detected. Use environment variables instead of literal secrets.`,
        });
        break;
      }
    }
  }

  if (/\basync\s+(?:function\b|\()/.test(content) && !/try\s*\{|\.catch\s*\(/.test(content)) {
    findings.push({
      severity: 'warning',
      message: 'Async function/callback without try/catch or .catch() error handling.',
    });
  }

  if (/^(?:<<<<<<<\s*(?:SEARCH|HEAD)?|=======\s*|>>>>>>>\s*(?:REPLACE)?)\s*$/m.test(content)) {
    findings.push({
      severity: 'critical',
      message:
        'Unresolved conflict/patch marker (<<<<<<<, =======, or >>>>>>>) detected in output.',
    });
  }

  if (/[A-Za-z_$][A-Za-z0-9_$]*\s*\(\s*\.\.\.\s*\)/.test(content)) {
    findings.push({
      severity: 'critical',
      message:
        'Placeholder ellipsis "(...)" detected inside a call expression (for example Math.max(...)). Replace with complete working arguments.',
    });
  }

  const repeatedLine = detectDegenerateTextRepetition(content);
  if (repeatedLine) {
    findings.push({
      severity: 'critical',
      message: `Degenerate repetition loop detected (paragraph repeated ${repeatedLine.count} times). Regenerating with higher sampling diversity.`,
    });
  }

  return findings;
}

function isLikelyCodeOrMarkupLine(trimmed: string): boolean {
  if (/^(?:import|export|const|let|var|return|if|else|for|while|switch|case|break|continue|type|interface|class|def|fn|pub|use|#|\/\/|\/\*|\*|<|\{|\}|\[|\]|\|)/.test(trimmed)) {
    return true;
  }
  return /[;{}]$/.test(trimmed) && !/[.!?]$/.test(trimmed);
}

function detectDegenerateTextRepetition(
  content: string
): { line: string; count: number } | null {
  const counts = new Map<string, number>();
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length < 45 || !/\s/.test(trimmed)) continue;
    if (isLikelyCodeOrMarkupLine(trimmed)) continue;
    const normalized = trimmed.replace(/\s+/g, ' ').toLowerCase();
    const next = (counts.get(normalized) || 0) + 1;
    counts.set(normalized, next);
    if (next >= 4) {
      return { line: trimmed.slice(0, 80), count: next };
    }
  }
  return null;
}

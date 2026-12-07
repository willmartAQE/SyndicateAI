import { AgentPlannedFileChange } from '../types';

export type ParsedAgentToolAction =
  | { type: 'write_file'; path: string; content: string }
  | { type: 'delete_file'; path: string }
  | { type: 'create_directory'; path: string }
  | { type: 'run_command'; command: string };

export interface ParsedAgentPlanResponse {
  explanation: string;
  files: AgentPlannedFileChange[];
  commands: string[];
  commitMessage: string;
}

const DAEMON_OR_GLOBAL_CMD_RE =
  /^(?:https?-server\b|npx\s+(?:https?-server|serve|vite|live-server|nodemon)\b|python3?\s+-m\s+(?:http\.server|uvicorn|gunicorn|flask)\b|(?:npm|pnpm|yarn|bun)\s+(?:run\s+(?:dev|start|preview|serve)|start)\b|vite\b|(?:npm|pnpm)\s+(?:install|i)\s+(?:-g|--global)\b)/i;

const FINITE_AGENT_ALLOWED_BINARIES = new Set([
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'node',
  'tsc',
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
  if (/(?:relative\/(?:dir\/)?path\/|path\/to\/)/i.test(clean)) return false;
  return true;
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

      return { explanation, files, commands, commitMessage };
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
        files: parsed.files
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
          })),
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
  const openRegex = /<<<SYND_WRITE\s+path=["']([^"'\n]+)["']\s*>>>\r?\n?/g;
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
  const closeMatch = afterOpen.match(/<<<END_SYND_WRITE>{2,3}/);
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
  for (const m of rawText.matchAll(/<<<SYND_WRITE\s+path=["']([^"'\n]+)["']\s*>>>/g)) {
    const p = m[1].trim().replace(/^\.\//, '');
    const label = `write: ${p}`;
    if (p && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<<<SYND_DELETE\s+path=["']([^"'\n]+)["']\s*\/?>>>/g)) {
    const p = m[1].trim().replace(/^\.\//, '');
    const label = `delete: ${p}`;
    if (p && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<<<SYND_MKDIR\s+path=["']([^"'\n]+)["']\s*\/?>>>/g)) {
    const p = m[1].trim().replace(/^\.\//, '');
    const label = `mkdir: ${p}`;
    if (p && !ops.includes(label)) ops.push(label);
  }
  for (const m of rawText.matchAll(/<<<SYND_CMD>>>\s*([^\n<]+)/g)) {
    const cmd = m[1].trim();
    const label = `cmd: ${cmd}`;
    if (cmd && !ops.includes(label)) ops.push(label);
  }
  return ops;
}

const SYND_TOOL_DELIMITER_RE =
  /<<<(?:SYND_WRITE|END_SYND_WRITE|SYND_DELETE|SYND_MKDIR|SYND_CMD|END_SYND_CMD)\b/i;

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

/**
 * Estrae tutte le azioni tool (write_file, delete_file, create_directory, run_command)
 * dalla risposta Fase 2 dell'Agente, includendo un fallback su blocchi codice annotati con percorso file.
 */
export function parseAgentToolActions(
  rawText: string,
  plannedPaths: string[] = []
): { actions: ParsedAgentToolAction[]; summaryText: string } {
  const actions: ParsedAgentToolAction[] = [];

  // 1. Delimitatori espliciti <<<SYND_WRITE ...>>> ... <<<END_SYND_WRITE>>>
  const writeRegex =
    /<<<SYND_WRITE\s+path=["']([^"'\n]+)["']\s*>>>\r?\n?([\s\S]*?)<<<END_SYND_WRITE>{2,3}/g;
  for (const match of rawText.matchAll(writeRegex)) {
    const filePath = match[1].trim().replace(/^\.\//, '');
    let content = match[2];
    if (content.endsWith('\n')) {
      content = content.slice(0, -1);
    }
    if (filePath && isValidAgentFileContent(filePath, content)) {
      actions.push({ type: 'write_file', path: filePath, content });
    }
  }

  // 2. <<<SYND_DELETE path="..." />>>
  const deleteRegex = /<<<SYND_DELETE\s+path=["']([^"'\n]+)["']\s*\/?>>>/g;
  for (const match of rawText.matchAll(deleteRegex)) {
    const filePath = match[1].trim().replace(/^\.\//, '');
    if (filePath) {
      actions.push({ type: 'delete_file', path: filePath });
    }
  }

  // 3. <<<SYND_MKDIR path="..." />>>
  const mkdirRegex = /<<<SYND_MKDIR\s+path=["']([^"'\n]+)["']\s*\/?>>>/g;
  for (const match of rawText.matchAll(mkdirRegex)) {
    const dirPath = match[1].trim().replace(/^\.\//, '');
    if (dirPath) {
      actions.push({ type: 'create_directory', path: dirPath });
    }
  }

  // 4. <<<SYND_CMD>>>...<<<END_SYND_CMD>>>
  const cmdRegex = /<<<SYND_CMD>>>\s*([\s\S]*?)\s*<<<END_SYND_CMD>>>/g;
  for (const match of rawText.matchAll(cmdRegex)) {
    for (const cmd of sanitizeAgentCommands([match[1]])) {
      actions.push({ type: 'run_command', command: cmd });
    }
  }

  // 5. Fallback: se il modello ha usato ```lang path/to/file.ext oppure commento `// path/to/file.ext` nella prima riga
  if (!actions.some((a) => a.type === 'write_file')) {
    const fenceRegex = /```([a-zA-Z0-9_+-]*)(?:[ \t]+([^\n`]+))?\r?\n([\s\S]*?)```/g;
    let idx = 0;
    for (const match of rawText.matchAll(fenceRegex)) {
      const lang = (match[1] || '').toLowerCase();
      if (lang === 'json') continue;
      const body = match[3] || '';
      if (SYND_TOOL_DELIMITER_RE.test(body)) continue;

      let pathHint = (match[2] || '').trim().replace(/^file:\s*/i, '').replace(/^\.\//, '');

      if (!pathHint) {
        const firstLine = body.split('\n')[0]?.trim() || '';
        const commentPath = firstLine.match(/^(?:\/\/|#|--|\/\*)\s*(?:file:\s*)?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)\s*(?:\*\/)?$/);
        if (commentPath) {
          pathHint = commentPath[1].replace(/^\.\//, '');
        }
      }

      if (!pathHint && SHELL_FENCE_LANGS.has(lang)) {
        continue;
      }

      if (!pathHint && plannedPaths[idx]) {
        pathHint = plannedPaths[idx];
      }

      const cleanContent = body.replace(/\n$/, '');
      if (pathHint && isValidAgentFileContent(pathHint, cleanContent)) {
        actions.push({ type: 'write_file', path: pathHint, content: cleanContent });
        idx += 1;
      }
    }
  }

  // Rimuove i blocchi tool grezzi dal testo riassuntivo da mostrare in chat
  const summaryText = rawText
    .replace(writeRegex, (_, p) => `\n✅ \`write_file(${p})\``)
    .replace(deleteRegex, (_, p) => `\n🗑️ \`delete_file(${p})\``)
    .replace(mkdirRegex, (_, p) => `\n📁 \`create_directory(${p})\``)
    .replace(cmdRegex, (_, c) => `\n💻 \`run_command(${c})\``)
    .trim();

  return { actions, summaryText: summaryText || rawText.trim() };
}


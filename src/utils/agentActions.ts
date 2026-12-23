import { AgentPlannedFileChange } from '../types';
import {
  detectRequestedTechStack,
  isBookPdfAssemblyRequest,
  isGreenfieldWebAppRequest,
  needsServerBackend,
  WEB_UI_INTENT_RE,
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
  | { type: 'run_command'; command: string }
  | { type: 'probe_environment'; command: string };

export interface ParsedAgentPlanResponse {
  explanation: string;
  files: AgentPlannedFileChange[];
  commands: string[];
  commitMessage: string;
  clarificationQuestion?: string | null;
  clarificationOptions?: string[];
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
  const meaningful = projectPaths.filter((p) => {
    const clean = p.trim().toLowerCase();
    return clean && clean !== '.gitignore' && !clean.startsWith('.syndai/') && !clean.startsWith('.git/');
  });
  const hasExistingUiOrPkg = meaningful.some(
    (p) => /(?:^|\/)package\.json$/i.test(p) || /\.(?:html?|php|jsx|tsx|vue)$/i.test(p)
  );
  const cleanUserReq = userRequest.split(/\n===\s*(?:CONTESTO WEB|EXTERNAL WEB)\b/i)[0] || userRequest;
  const hasPlannedUi = plan.files.some((f) => /\.(?:html?|php|phtml|jsx|tsx|vue)$/i.test(f.path));
  const hasPlannedTsBackend = plan.files.some((f) =>
    /(?:^|\/)(?:app\/api\/|src\/app\/api\/|pages\/api\/|src\/adapters\/|src\/datahub\/|src\/contexts\/|next\.config\.|package\.json$)/i.test(
      f.path
    )
  );
  const hasPlannedBackend =
    hasPlannedTsBackend ||
    plan.files.some((f) =>
      /\.(?:py|php|rs|go)$|(?:^|\/)(?:requirements\.txt|server\.[jt]s|backend\.[jt]s|app\.ts|index\.php)$/i.test(
        f.path
      )
    );

  if (!hasExistingUiOrPkg && meaningful.length <= 2 && WEB_UI_INTENT_RE.test(cleanUserReq)) {
    const isNextOrTsReactPlan =
      hasPlannedTsBackend ||
      plan.files.some((f) => /\.(?:tsx|jsx)$/i.test(f.path)) ||
      /\b(?:next\.?js|react|app\s*router)\b/i.test(cleanUserReq);

    if (isNextOrTsReactPlan) {
      // Remove any accidentally injected Python server when the plan is TypeScript/Next.js/React without Python request
      const wantsPythonToo = /\bpython\b/i.test(cleanUserReq) && /\bworker\b/i.test(cleanUserReq);
      const filtered = wantsPythonToo
        ? plan.files
        : plan.files.filter((f) => !/^(?:server\.py|requirements\.txt)$/i.test(f.path));
      const extras: AgentPlannedFileChange[] = [];
      if (!filtered.some((f) => f.path === 'package.json')) {
        extras.push({
          path: 'package.json',
          action: 'create',
          summary: 'Dipendenze reali TypeScript / React / Next.js e script dev/build',
        });
      }
      if (
        filtered.some((f) => /\.tsx?$/i.test(f.path)) &&
        !filtered.some((f) => f.path === 'tsconfig.json')
      ) {
        extras.push({
          path: 'tsconfig.json',
          action: 'create',
          summary: 'Configurazione TypeScript strict con path alias @/*',
        });
      }
      if (extras.length > 0) {
        return {
          ...plan,
          files: deduplicatePlannedFiles([...extras, ...filtered]),
        };
      }
    }

    const fixedFiles = plan.files.map((f) => {
      if (
        /\.html?$/i.test(f.path) &&
        /\b(?:ThreadingHTTPServer|SimpleHTTPRequestHandler|HTTP\s+server\s+Python|http\.server|Flask)\b/i.test(
          f.summary
        ) &&
        !/\b(?:HTML|UI|layout|shell|interfaccia)\b/i.test(f.summary)
      ) {
        return {
          ...f,
          summary:
            'Interfaccia web multi-pannello HTML con header, navigazione/tab, KPI, tabella dati, controlli interattivi e <canvas>',
        };
      }
      return f;
    });

    if (!hasPlannedBackend && !hasPlannedTsBackend && needsServerBackend(cleanUserReq)) {
      const requested = detectRequestedTechStack(cleanUserReq);
      if (requested === 'typescript') {
        return {
          ...plan,
          files: deduplicatePlannedFiles([
            {
              path: 'package.json',
              action: 'create',
              summary: 'Dipendenze e script Node/TypeScript',
            },
            {
              path: 'tsconfig.json',
              action: 'create',
              summary: 'Configurazione TypeScript con alias @/*',
            },
            ...fixedFiles.filter((f) => f.path !== 'server.py'),
          ]),
        };
      }
      const backendPath =
        requested === 'node'
          ? 'server.js'
          : requested === 'php'
            ? 'index.php'
            : 'server.py';
      const backendEntry: AgentPlannedFileChange = {
        path: backendPath,
        action: 'create',
        summary:
          backendPath === 'server.py'
            ? 'Backend Python (http.server ThreadingHTTPServer + urllib.request) che serve /, file statici ed endpoint /api/... con dati live e fallback'
            : `Backend ${backendPath} che serve /, file statici ed endpoint /api/... con dati live e fallback`,
      };
      return {
        ...plan,
        files: deduplicatePlannedFiles([backendEntry, ...fixedFiles]),
      };
    }

    if (hasPlannedBackend && !hasPlannedUi) {
      const useTemplatesDir = fixedFiles.some((f) => /^templates\//i.test(f.path));
      const uiFiles: AgentPlannedFileChange[] = useTemplatesDir
        ? [
            {
              path: 'templates/index.html',
              action: 'create',
              summary: 'Interfaccia web HTML principale collegata al backend e agli asset statici',
            },
            {
              path: 'static/styles.css',
              action: 'create',
              summary: 'Foglio di stile completo responsive con layout componenti e design tokens',
            },
            {
              path: 'static/app.js',
              action: 'create',
              summary: 'Logica client-side collegata alle rotte /api/... del backend e rendering UI',
            },
          ]
        : [
            {
              path: 'index.html',
              action: 'create',
              summary: 'Entry-point HTML principale con controlli interattivi, tabelle e contenitori grafici',
            },
            {
              path: 'styles.css',
              action: 'create',
              summary: 'Foglio di stile completo responsive con variabili CSS e layout componenti',
            },
            {
              path: 'app.js',
              action: 'create',
              summary: 'Logica client-side collegata alle rotte /api/... del backend e rendering UI',
            },
          ];
      return {
        ...plan,
        files: deduplicatePlannedFiles([...fixedFiles, ...uiFiles]),
      };
    }
  }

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
 * Comandi ammessi per il probing read-only dell'ambiente (scoperta di runtime,
 * versioni e librerie disponibili). Non modificano alcun file né lo stato del progetto.
 */
const READ_ONLY_PROBE_RE = new RegExp(
  [
    '^[\\w.:+-]+ --version$',
    '^[\\w.:+-]+ -(?:v|V)$',
    '^python3? -c ["\'].*["\']$',
    '^node -e ["\'].*["\']$',
    '^ls(?: [^|;&><]*)?$',
    '^pwd$',
    '^echo [^|;&><]*$',
    '^cat [\\w./+-]+$',
    '^(?:npm|pnpm|yarn|bun) (?:ls|list)(?: [^|;&><]*)?$',
    '^pip3? (?:list|show|freeze)(?: [^|;&><]*)?$',
  ].join('|'),
  'i'
);

export function isReadOnlyProbeCommand(command: string): boolean {
  const clean = command.trim();
  if (!clean) return false;
  return READ_ONLY_PROBE_RE.test(clean);
}

/**
 * Normalizza i comandi contenuti in un blocco <<<SYND_PROBE>>>: sono comandi
 * read-only di introspezione, quindi non vengono filtrati dalla whitelist dei
 * binari di build ma solo dalla regola di sola lettura.
 */
export function sanitizeProbeCommands(rawCommands: string[]): string[] {
  const cleaned: string[] = [];
  for (const raw of rawCommands) {
    if (!raw) continue;
    for (const line of raw.split(/\r?\n/g)) {
      const normalized = line
        .trim()
        .replace(/^`+|`+$/g, '')
        .replace(/^(?:Bash|bash|sh|zsh|shell|\$)\s+/i, '')
        .replace(/^\$\s*/, '')
        .trim();
      if (!normalized) continue;
      if (!isReadOnlyProbeCommand(normalized)) continue;
      if (!cleaned.includes(normalized)) cleaned.push(normalized);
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
  clarificationQuestion?: unknown;
  clarificationOptions?: unknown[];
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
          const cleanPath = String(f.path).trim().replace(/^\.\//, '');
          const rawDeps = Array.isArray((f as { dependsOn?: unknown }).dependsOn)
            ? ((f as { dependsOn: unknown[] }).dependsOn)
                .map((d) => String(d || '').trim().replace(/\\/g, '/').replace(/^\.\//, ''))
                .filter((d) => Boolean(d) && d !== cleanPath && isValidAgentPlanPath(d))
            : [];
          return {
            path: cleanPath,
            action,
            summary: typeof f.summary === 'string' ? f.summary.trim() : '',
            ...(rawDeps.length > 0 ? { dependsOn: Array.from(new Set(rawDeps)) } : {}),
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

      const clarificationQuestion =
        typeof parsed.clarificationQuestion === 'string' && parsed.clarificationQuestion.trim()
          ? parsed.clarificationQuestion.trim()
          : null;
      const clarificationOptions = Array.isArray(parsed.clarificationOptions)
        ? parsed.clarificationOptions
            .map((o) => String(o || '').trim())
            .filter(Boolean)
            .slice(0, 4)
        : [];

      return {
        explanation,
        files: deduplicatePlannedFiles(files),
        commands,
        commitMessage,
        clarificationQuestion,
        clarificationOptions: clarificationOptions.length > 0 ? clarificationOptions : undefined,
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
            .map((f) => {
              const cleanPath = String(f.path).trim().replace(/^\.\//, '');
              const rawDeps = Array.isArray((f as { dependsOn?: unknown }).dependsOn)
                ? ((f as { dependsOn: unknown[] }).dependsOn)
                    .map((d) => String(d || '').trim().replace(/\\/g, '/').replace(/^\.\//, ''))
                    .filter((d) => Boolean(d) && d !== cleanPath && isValidAgentPlanPath(d))
                : [];
              return {
                path: cleanPath,
                action:
                  String(f.action || '').toLowerCase().includes('create')
                    ? 'create'
                    : String(f.action || '').toLowerCase().includes('delete')
                      ? 'delete'
                      : 'modify',
                summary: typeof f.summary === 'string' ? f.summary.trim() : '',
                ...(rawDeps.length > 0 ? { dependsOn: Array.from(new Set(rawDeps)) } : {}),
              };
            })
        ),
        commands: Array.isArray(parsed.commands)
          ? sanitizeAgentCommands(parsed.commands.map((c) => String(c || '')))
          : [],
        commitMessage:
          typeof parsed.commitMessage === 'string' && parsed.commitMessage.trim()
            ? parsed.commitMessage.trim()
            : `feat(agent): ${fallbackPrompt.slice(0, 60)}`,
        clarificationQuestion:
          typeof parsed.clarificationQuestion === 'string' && parsed.clarificationQuestion.trim()
            ? parsed.clarificationQuestion.trim()
            : null,
        clarificationOptions: Array.isArray(parsed.clarificationOptions)
          ? parsed.clarificationOptions
              .map((o) => String(o || '').trim())
              .filter(Boolean)
              .slice(0, 4)
          : undefined,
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
  for (const m of rawText.matchAll(/<{2,3}SYND_PROBE>{1,3}\s*([^\n<]+)/gi)) {
    const cmd = m[1].trim();
    const label = `probe: ${cmd}`;
    if (cmd && !ops.includes(label)) ops.push(label);
  }
  return ops;
}

const SYND_TOOL_DELIMITER_RE =
  /<{2,3}(?:SYND_READ|SYND_FETCH|SYND_SEARCH|SYND_CTX_SEARCH|SYND_WRITE|END_SYND_WRITE|SYND_EDIT|END_SYND_EDIT|SYND_DELETE|SYND_MKDIR|SYND_CMD|END_SYND_CMD|SYND_PROBE|END_SYND_PROBE)\b/i;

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

// Riconosce il testo di una *unified diff* / patch (intestazioni `--- `/`+++ `/`diff --git` +
// header di hunk `@@ -a,b +c,d @@`) emesso al posto del contenuto reale di un file. Il modello a
// volte "scrive" un file incollando la patch; senza questa guardia il diff verrebbe salvato come
// contenuto del file, distruggendo il sorgente.
const DIFF_HUNK_RE = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m;
const DIFF_HEADER_RE = /^(?:diff --git |\+\+\+ |--- )/m;

/** Restituisce una descrizione se `content` è una unified diff/patch, altrimenti `null`. */
export function detectUnifiedDiffOrPatchText(content: string): string | null {
  if (DIFF_HUNK_RE.test(content) && DIFF_HEADER_RE.test(content)) {
    return 'unified diff/patch text (expected the complete file content, not a diff)';
  }
  return null;
}

/**
 * Validazione del contenuto *risultante* di una scrittura/patch prima del commit su disco.
 * Copre i difetti writer di Fix 3.41: (A) `write_file` che incolla un diff come contenuto e
 * (B) `edit_file` che produce un manifest JSON (es. `package.json`) sintatticamente invalido.
 * Restituisce una motivazione leggibile, oppure `null` se il contenuto è accettabile.
 */
export function detectInvalidAgentFileContent(filePath: string, content: string): string | null {
  const diffReason = detectUnifiedDiffOrPatchText(content);
  if (diffReason) return diffReason;

  const trimmed = content.trim();
  if (!trimmed) return 'empty content';

  if (/(?:^|\/)package(?:-lock)?\.json$/i.test(filePath)) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object') return 'package.json must be a JSON object';
    } catch (err) {
      return `invalid JSON (${(err as Error).message})`;
    }
  }
  return null;
}

// Runner di test di terze parti riconoscibili dallo script `test` di package.json.
const KNOWN_THIRD_PARTY_TEST_RUNNERS = ['vitest', 'jest', 'mocha', 'ava', 'jasmine', 'tape', 'qunit'];

// Framework di test riconoscibili dagli import di un file di test.
const TEST_FRAMEWORK_IMPORT_RES: Array<{ name: string; re: RegExp }> = [
  { name: 'node:test', re: /(?:from|require\()\s*['"]node:test['"]/ },
  { name: 'vitest', re: /(?:from|require\()\s*['"]vitest['"]/ },
  { name: 'jest', re: /(?:from|require\()\s*['"](?:jest|@jest\/globals)['"]/ },
  { name: 'mocha', re: /(?:from|require\()\s*['"]mocha['"]/ },
  { name: 'ava', re: /(?:from|require\()\s*['"]ava['"]/ },
  { name: 'jasmine', re: /(?:from|require\()\s*['"]jasmine['"]/ },
  { name: 'tape', re: /(?:from|require\()\s*['"]tape['"]/ },
];

function parsePackageTestScript(content: string): string | null {
  try {
    const pkg = JSON.parse(content) as { scripts?: Record<string, unknown> };
    const test = pkg.scripts?.test;
    return typeof test === 'string' ? test : null;
  } catch {
    return null;
  }
}

function thirdPartyTestRunnersIn(script: string): Set<string> {
  const found = new Set<string>();
  for (const token of script.split(/[\s&|;]+/).filter(Boolean)) {
    const bin = token.split('/').pop() || token;
    if (KNOWN_THIRD_PARTY_TEST_RUNNERS.includes(bin)) found.add(bin);
  }
  return found;
}

function testFrameworksIn(content: string): Set<string> {
  const found = new Set<string>();
  for (const { name, re } of TEST_FRAMEWORK_IMPORT_RES) {
    if (re.test(content)) found.add(name);
  }
  return found;
}

// Fix 3.50 (classe 5): globali dei framework di test (Jest/Mocha/Vitest) che NON esistono in un
// progetto TypeScript/JavaScript "puro" (es. `node --test`): se usati SENZA importare alcun
// framework di test, il file non compila (`TS2593`/`TS2304`). Riconoscerli permette di guidare
// l'agente verso il runner del progetto invece di inventarne uno.
const BARE_TEST_GLOBAL_RE =
  /(?:^|[^\w.$])(?:describe|it|expect|beforeEach|afterEach|beforeAll|afterAll)\s*\(/;

function isJsTsPath(norm: string): boolean {
  return /\.(?:[cm]?[jt]sx?)$/i.test(norm);
}

export function isTestFilePath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, '/');
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(norm) || /(?:^|\/)(?:__tests__|tests?)\//i.test(norm)
  );
}

/**
 * Guardia "contratto di test" (Fix 3.42). Il modello tende a far tacere il compilatore mutando
 * l'API pubblica e poi adattando i test, oppure sostituendo il runner di test con uno non
 * installato (es. `node --test` → `vitest`). Sui file PRE-ESISTENTI questo è quasi sempre un
 * anti-pattern: **il test è la specifica**. Rifiutiamo:
 *  (a) il cambio del runner `test` in `package.json` verso uno di terze parti non usato prima;
 *  (b) la sostituzione/rimozione del framework di test in un file di test già esistente.
 * Restituisce la motivazione, oppure `null` se non c'è violazione.
 */
export function detectTestContractViolation(
  filePath: string,
  prevContent: string,
  nextContent: string
): string | null {
  const norm = filePath.replace(/\\/g, '/');

  if (/(?:^|\/)package\.json$/i.test(norm)) {
    const prevScript = parsePackageTestScript(prevContent);
    const nextScript = parsePackageTestScript(nextContent);
    if (!prevScript || !nextScript) return null;
    const prevRunners = thirdPartyTestRunnersIn(prevScript);
    const introduced = [...thirdPartyTestRunnersIn(nextScript)].filter((r) => !prevRunners.has(r));
    if (introduced.length > 0) {
      return `the "test" script now uses "${introduced[0]}", a test runner the project did not use before`;
    }
    return null;
  }

  if (isTestFilePath(norm) && prevContent.trim().length > 0) {
    const prevFrameworks = testFrameworksIn(prevContent);
    if (prevFrameworks.size === 0) return null;
    const nextFrameworks = testFrameworksIn(nextContent);
    const missing = [...prevFrameworks].filter((f) => !nextFrameworks.has(f));
    if (missing.length > 0) {
      return `the test file no longer uses its original test framework (${missing.join(', ')})`;
    }
    return null;
  }

  // Fix 3.50 (classe 5) — file di test NUOVO (nessuna baseline): il modello tende a inventare un
  // framework (globali Jest/Mocha `describe`/`it`/`expect`) che il progetto non usa né ha
  // installato, producendo un file che NON compila (`TS2593`/`TS2304`); il piano allora non
  // converge e il gate di regressione non può nemmeno essere esercitato. Sui file NUOVI esigiamo
  // che le funzioni di test siano IMPORTATE dal runner del progetto (come fanno i test esistenti),
  // non usate come globali.
  if (isTestFilePath(norm) && isJsTsPath(norm) && prevContent.trim().length === 0) {
    if (testFrameworksIn(nextContent).size === 0 && BARE_TEST_GLOBAL_RE.test(nextContent)) {
      return 'the new test file uses test-framework globals (describe/it/expect/…) without importing any test runner';
    }
  }
  return null;
}

// Chiavi dichiarate in uno qualunque dei gruppi di dipendenze di un package.json.
function packageDependencyKeys(content: string): Set<string> {
  const keys = new Set<string>();
  try {
    const pkg = JSON.parse(content) as Record<string, unknown>;
    for (const group of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ]) {
      const obj = pkg[group];
      if (obj && typeof obj === 'object') {
        for (const key of Object.keys(obj as Record<string, unknown>)) keys.add(key);
      }
    }
  } catch {
    // JSON invalido: la validazione di contenuto (Fix 3.41 B) se ne occupa separatamente.
  }
  return keys;
}

// La richiesta utente chiede esplicitamente di gestire dipendenze/pacchetti (l'aggiunta è legittima).
const DEPENDENCY_REQUEST_RE =
  /\b(?:dependenc(?:y|ies)|dipendenz\w*|npm\s+(?:install|i|add)|yarn\s+add|pnpm\s+add|package\.json)\b/i;

/**
 * Guardia "mutazione dipendenze" (Fix 3.43 F). Riscrivere un `package.json` PRE-ESISTENTE
 * aggiungendo NUOVE dipendenze non richieste è un anti-pattern osservato in run reali: il modello
 * "aggiusta" il progetto trascinandosi pacchetti (es. `eslint`) mai usati né installati, rompendo
 * il lockfile e `npm ci`. L'aggiunta è consentita SOLO se la richiesta dell'utente la menziona
 * esplicitamente (per nome) o chiede di installare/aggiungere dipendenze.
 * Restituisce la motivazione, oppure `null` se non c'è violazione.
 */
export function detectUnrequestedDependencyAddition(
  filePath: string,
  prevContent: string,
  nextContent: string,
  userRequest: string
): string | null {
  const norm = filePath.replace(/\\/g, '/');
  if (!/(?:^|\/)package\.json$/i.test(norm)) return null;
  if (prevContent.trim().length === 0) return null;

  const prevKeys = packageDependencyKeys(prevContent);
  const added = [...packageDependencyKeys(nextContent)].filter((key) => !prevKeys.has(key));
  if (added.length === 0) return null;

  const request = userRequest || '';
  if (DEPENDENCY_REQUEST_RE.test(request)) return null;
  const mentionsAdded = added.some((dep) =>
    new RegExp(`\\b${dep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(request)
  );
  if (mentionsAdded) return null;

  return `the write adds new dependenc${
    added.length > 1 ? 'ies' : 'y'
  } (${added.join(', ')}) to an existing package.json that did not need them`;
}

// Fix 3.44 (classe 4): presidio del "contratto API pubblica". Su un modulo SORGENTE pre-esistente,
// cambiare la FIRMA dichiarata di una funzione esportata (tipi dei parametri o tipo di ritorno) per
// far tacere il compilatore è un anti-pattern osservato in run reali: `percent(...): number` diventa
// `: string`, il `TS2322` sparisce ma i test — la specifica — restano rossi. La guardia rifiuta la
// mutazione salvo che la richiesta dell'utente la chieda esplicitamente.
const API_CHANGE_REQUEST_RE =
  /\b(?:signature|firma|return\s+type|tipo\s+di\s+ritorno|api|interface|breaking\s+change|refactor|rinomin\w*|renam\w*)\b/i;

function normalizeSignatureFragment(fragment: string): string {
  return fragment
    .replace(/\s+/g, ' ')
    .replace(/\s*([:,<>|&()[\]{}?=])\s*/g, '$1')
    .trim();
}

// Estrae le firme delle funzioni esportate come `export function nome(params): tipoRitorno`. Il
// conteggio bilanciato delle parentesi gestisce le firme multi-riga; un tipo di ritorno assente è
// registrato come stringa vuota (inferito).
function extractExportedFunctionSignatures(
  content: string
): Map<string, { params: string; returnType: string }> {
  const signatures = new Map<string, { params: string; returnType: string }>();
  const headerRe = /export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(content))) {
    const name = match[1];
    const openParen = headerRe.lastIndex - 1;
    let depth = 0;
    let cursor = openParen;
    for (; cursor < content.length; cursor += 1) {
      const ch = content[cursor];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) continue;
    const params = content.slice(openParen + 1, cursor);
    let j = cursor + 1;
    while (j < content.length && /\s/.test(content[j])) j += 1;
    let returnType = '';
    if (content[j] === ':') {
      j += 1;
      const start = j;
      while (j < content.length && content[j] !== '{' && content[j] !== '\n') j += 1;
      returnType = content.slice(start, j);
    }
    signatures.set(name, { params, returnType });
  }
  return signatures;
}

/**
 * Guardia "contratto API pubblica" (Fix 3.44). Rileva quando un write su un modulo sorgente
 * PRE-ESISTENTE cambia la firma dichiarata (tipi dei parametri o tipo di ritorno) di una funzione
 * esportata. Restituisce la motivazione, oppure `null` se non c'è violazione o se la richiesta
 * dell'utente chiede esplicitamente il cambio di firma/API o menziona la funzione.
 */
export function detectPublicApiSignatureMutation(
  filePath: string,
  prevContent: string,
  nextContent: string,
  userRequest: string
): string | null {
  const norm = filePath.replace(/\\/g, '/');
  if (!/\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i.test(norm)) return null;
  // I file di test SONO la specifica: non sono un "modulo sorgente" ai fini della guardia.
  if (/(?:^|\/)(?:tests?|__tests__)\//i.test(norm)) return null;
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(norm)) return null;
  if (prevContent.trim().length === 0) return null;

  const prev = extractExportedFunctionSignatures(prevContent);
  if (prev.size === 0) return null;
  const next = extractExportedFunctionSignatures(nextContent);

  const changed: string[] = [];
  const changedNames: string[] = [];
  for (const [name, before] of prev) {
    const after = next.get(name);
    if (!after) continue; // esportazione rimossa: non di competenza di questa guardia
    const beforeParams = normalizeSignatureFragment(before.params);
    const afterParams = normalizeSignatureFragment(after.params);
    const beforeReturn = normalizeSignatureFragment(before.returnType);
    const afterReturn = normalizeSignatureFragment(after.returnType);
    const parts: string[] = [];
    if (beforeParams !== afterParams) {
      parts.push(`parameters (${beforeParams || '—'} → ${afterParams || '—'})`);
    }
    if (beforeReturn !== afterReturn) {
      parts.push(`return type (${beforeReturn || 'inferred'} → ${afterReturn || 'inferred'})`);
    }
    if (parts.length > 0) {
      changed.push(`${name}: ${parts.join(', ')}`);
      changedNames.push(name);
    }
  }
  if (changed.length === 0) return null;

  const request = userRequest || '';
  if (API_CHANGE_REQUEST_RE.test(request)) return null;
  const mentionsName = changedNames.some((name) =>
    new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(request)
  );
  if (mentionsName) return null;

  return `the write changes the public signature of exported function(s) — ${changed.join(
    '; '
  )} — in an existing module; the existing tests are the spec. Fix the returned VALUE or the implementation instead of changing the public API signature`;
}

// Fix 3.47 (classe 5 — bug-fix su repo esistente). La richiesta dell'utente è un bug report.
const BUG_FIX_REQUEST_RE =
  /\b(?:fix|corregg\w*|bug|sbaglia\w*|sbagliat\w*|errat\w*|wrong|non\s+corrett\w*|malfunzion\w*|invece\s+di|dovrebbe|should)\b/i;

// La richiesta chiede ESPLICITAMENTE di validare/rifiutare l'input: aggiungere un guard è lecito.
const VALIDATION_REQUEST_RE =
  /\b(?:valid\w*|rifiut\w*|reject|throw|eccezion\w*|exception|sollev\w*|intercett\w*|non\s+valid\w*|invalid\w*|input\s+non|restrizion\w*|limita\w*)\b/i;

// La richiesta riguarda valori negativi / rimborsi o valori positivi (la "direzione" del bug).
const NEGATIVE_INPUT_TOPIC_RE =
  /\b(?:negative?|negativ\w+|rimbors\w*|refund|storn\w*|underflow)\b|<\s*0(?![\d.])|meno\s+di\s+zero/i;
const POSITIVE_INPUT_TOPIC_RE =
  /\b(?:positive?|positiv\w+)\b|>\s*0(?![\d.])|maggiore\s+di\s+zero/i;

// Condizioni di reiezione basate sul segno: `X < 0` / `X <= 0` (rifiuta negativi), `X > 0` / `X >= 0` (rifiuta positivi).
const REJECTS_NEGATIVE_VALUE_RE = /<=?\s*0(?![\d.])|<\s*zero/i;
const REJECTS_POSITIVE_VALUE_RE = />=?\s*0(?![\d.])|>\s*zero/i;

/**
 * Estrae le condizioni dei guard che lanciano (`if (COND) throw ...`), normalizzate. Serve a
 * distinguere i guard PRE-ESISTENTI (legittimi, es. `parts <= 0`) dai guard NUOVI aggiunti da un
 * write — quest'ultimi sono il segnale di una possibile mascheratura del sintomo.
 */
function extractThrowGuardConditions(content: string): Set<string> {
  const guards = new Set<string>();
  const ifRe = /\bif\s*\(/g;
  for (let m = ifRe.exec(content); m; m = ifRe.exec(content)) {
    const openParen = m.index + m[0].length - 1;
    let depth = 0;
    let cursor = openParen;
    for (; cursor < content.length; cursor += 1) {
      const ch = content[cursor];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) continue;
    const cond = content.slice(openParen + 1, cursor);

    let j = cursor + 1;
    while (j < content.length && /\s/.test(content[j])) j += 1;
    let body: string;
    if (content[j] === '{') {
      let brace = 0;
      const start = j;
      for (; j < content.length; j += 1) {
        const ch = content[j];
        if (ch === '{') brace += 1;
        else if (ch === '}') {
          brace -= 1;
          if (brace === 0) {
            j += 1;
            break;
          }
        }
      }
      body = content.slice(start, j);
    } else {
      const semi = content.indexOf(';', j);
      body = content.slice(j, semi === -1 ? content.length : semi + 1);
    }
    if (/\bthrow\b/.test(body)) guards.add(normalizeSignatureFragment(cond));
  }
  return guards;
}

export function isBugFixRequest(userRequest: string): boolean {
  return BUG_FIX_REQUEST_RE.test(userRequest || '');
}

/**
 * Guardia "mascheratura del sintomo" (Fix 3.47). Quando il bug report descrive un RISULTATO errato
 * su un input VALIDO (es. "un rimborso di -1,00 € diviso fra 3 somma a -0,99 €: la somma deve sempre
 * coincidere"), un modello piccolo può "risolverlo" RIFIUTANDO l'input — es. `if (total < 0) throw
 * new RangeError(...)` — invece di correggere il calcolo: i test esistenti, che non coprono
 * quell'input, restano verdi e il sintomo è solo nascosto. La guardia rifiuta un write su un modulo
 * sorgente PRE-ESISTENTE che AGGIUNGE una reiezione anticipata per la DIREZIONE di valori che la
 * richiesta dichiara validi (negativi/positivi), salvo che l'utente chieda esplicitamente la
 * validazione/il rifiuto dell'input. Restituisce la motivazione, oppure `null` se non c'è violazione.
 */
export function detectSymptomMaskingInBugFix(
  filePath: string,
  prevContent: string,
  nextContent: string,
  userRequest: string
): string | null {
  const norm = filePath.replace(/\\/g, '/');
  if (!/\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i.test(norm)) return null;
  if (isTestFilePath(norm)) return null;
  if (prevContent.trim().length === 0) return null;
  // Deve essere un modulo sorgente con API esportata (il "calcolo" da correggere).
  if (extractExportedFunctionSignatures(prevContent).size === 0) return null;

  const request = userRequest || '';
  if (!BUG_FIX_REQUEST_RE.test(request)) return null;
  if (VALIDATION_REQUEST_RE.test(request)) return null;

  const wantsNegative = NEGATIVE_INPUT_TOPIC_RE.test(request);
  const wantsPositive = POSITIVE_INPUT_TOPIC_RE.test(request);
  if (!wantsNegative && !wantsPositive) return null;

  const prevGuards = extractThrowGuardConditions(prevContent);
  const nextGuards = extractThrowGuardConditions(nextContent);
  const added = [...nextGuards].filter((guard) => !prevGuards.has(guard));

  for (const guard of added) {
    if (wantsNegative && REJECTS_NEGATIVE_VALUE_RE.test(guard)) {
      return `the write adds an early rejection (\`if (${guard}) throw\`) that refuses the very inputs the report describes as valid (negative amounts / refunds) — that masks the symptom instead of fixing it; the existing tests are the spec. Fix the CALCULATION so the result is correct for those inputs instead of rejecting them`;
    }
    if (wantsPositive && REJECTS_POSITIVE_VALUE_RE.test(guard)) {
      return `the write adds an early rejection (\`if (${guard}) throw\`) that refuses the very inputs the report describes as valid (positive amounts) — that masks the symptom instead of fixing it; the existing tests are the spec. Fix the CALCULATION so the result is correct for those inputs instead of rejecting them`;
    }
  }
  return null;
}

// Rileva i segnaposto di elisione con cui i modelli riassumono un file al posto del contenuto
// completo (commenti o marcatori che omettono il resto del file): scriverli sovrascriverebbe
// codice reale con un file mutilato.
const ELISION_PHRASE_RE =
  /\b(?:rest|remainder) of (?:the )?(?:file|code|content|function|method|tests?)\b|\b(?:remaining|existing) (?:code|lines|content|tests?)\b|\b(?:omitted|elided)\b|\btruncated (?:here|below|above)\b|\bkeep (?:the )?existing\b|\bmantieni (?:il )?(?:codice|resto)\b/i;
const ELISION_DOTS_RE = /(?:\.{3,}|…)/;
const ELISION_DOTS_HINT_RE =
  /\b(?:rest|resto|remaining|remainder|invariato|unchanged|omitted|elided|existing|file|codice|code|tests?)\b/i;
const ELISION_BRACKET_RE =
  /^\[\s*(?:\.{3,}|…|(?:rest|remaining|omitted|elided|truncated)\b[^\]]*)\s*\]$/i;
const ELISION_ANGLE_RE = /^<\s*(?:omitted|elided|truncated|placeholder)\s*\/?>$/i;

function isPlaceholderElisionBody(body: string): boolean {
  const b = body.trim();
  if (!b) return false;
  if (/^(?:\.{3,}|…+)$/.test(b)) return true;
  if (ELISION_PHRASE_RE.test(b)) return true;
  return ELISION_DOTS_RE.test(b) && ELISION_DOTS_HINT_RE.test(b);
}

/**
 * Restituisce una descrizione del segnaposto di elisione trovato nel contenuto, oppure `null`.
 */
export function detectElidedOrPlaceholderContent(content: string): string | null {
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^(?:\/\/|#|--|\/\*|\*|<!--)/.test(line)) {
      const body = line
        .replace(/^\/\*+\s?/, '')
        .replace(/^<!--\s?/, '')
        .replace(/^(?:\/\/|#|--|\*)\s?/, '')
        .replace(/\s?\*\/$/, '')
        .replace(/\s?-->$/, '')
        .trim();
      if (isPlaceholderElisionBody(body)) {
        return `placeholder comment "${line}"`;
      }
      continue;
    }

    if (ELISION_BRACKET_RE.test(line) || ELISION_ANGLE_RE.test(line)) {
      return `placeholder marker "${line}"`;
    }
  }
  return null;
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
 * Riparazione deterministica degli import Rust impossibili.
 *
 * In Rust un `use` di primo livello che importa un nome **definito nello stesso file** è sempre un
 * errore di compilazione (`E0603` "struct import is private" oppure `E0255` "the name is defined
 * multiple times"): vince la definizione locale, quindi il nome va semplicemente rimosso
 * dall'import. I modelli piccoli/locali tendono a **non toccare** queste righe `use` (le riproducono
 * identiche o le "riordinano"), quindi il caso viene risolto in modo deterministico prima della
 * scrittura, senza dipendere dal modello.
 *
 * Gestisce la forma raggruppata (`use path::{A, B as C};`) e quella singola (`use path::Name;`) solo
 * a livello di modulo (righe non indentate): gli import dentro `mod { ... }` restano invariati.
 */
export function repairRustSelfImports(content: string, filePath: string): string {
  if (!/\.rs$/i.test(filePath)) return content;

  const lines = content.replace(/\r\n/g, '\n').split('\n');

  // Nomi di item definiti a livello di modulo (colonna 0, eventualmente con prefisso `pub`).
  const defined = new Set<string>();
  const itemRe =
    /^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|union|trait|type|fn|const|static|mod)\s+([A-Za-z_][A-Za-z0-9_]*)/;
  const macroRe = /^macro_rules!\s+([A-Za-z_][A-Za-z0-9_]*)/;
  for (const line of lines) {
    const m = macroRe.exec(line) || itemRe.exec(line);
    if (m) defined.add(m[1]);
  }
  if (defined.size === 0) return content;

  const isConflictingLeaf = (spec: string): boolean => {
    const trimmed = spec.trim();
    if (!trimmed) return false;
    const aliased = /^[A-Za-z_][A-Za-z0-9_]*\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed);
    if (aliased) return defined.has(aliased[1]);
    return defined.has(trimmed.replace(/^r#/, ''));
  };

  let changed = false;
  const outLines: string[] = [];
  for (const line of lines) {
    const m = /^(pub(?:\([^)]*\))?\s+)?use\s+(.+);\s*$/.exec(line);
    if (!m) {
      outLines.push(line);
      continue;
    }
    const prefix = m[1] ? `${m[1]}use ` : 'use ';
    const body = m[2].trim();

    const grouped = /^([A-Za-z0-9_:]+)::\{(.*)\}$/.exec(body);
    if (grouped) {
      const specs = grouped[2]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const kept = specs.filter((s) => !isConflictingLeaf(s));
      if (kept.length === specs.length) {
        outLines.push(line);
        continue;
      }
      changed = true;
      if (kept.length === 0) continue; // tutti i nomi erano auto-import: elimina la riga
      if (kept.length === 1) {
        outLines.push(`${prefix}${grouped[1]}::${kept[0]};`);
        continue;
      }
      outLines.push(`${prefix}${grouped[1]}::{${kept.join(', ')}};`);
      continue;
    }

    const single = /^[A-Za-z0-9_:]+::(r#[A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*)$/.exec(body);
    if (single && isConflictingLeaf(single[1])) {
      changed = true;
      continue; // nome definito localmente: elimina l'import
    }
    outLines.push(line);
  }

  return changed ? outLines.join('\n') : content;
}

/**
 * Rimuove da un manifest Cargo.toml i target dichiarati (`[[bin]]`/`[[test]]`/`[[example]]`/
 * `[[bench]]`) il cui `path` punta a un file inesistente: Cargo fallisce con un *target resolution
 * error* che **blocca l'intera compilazione**, mascherando tutti gli altri errori. Cargo
 * auto-scopre già `tests/`, `examples/` e `benches/`, quindi rimuovere una dichiarazione pendente è
 * sicuro e sblocca il build. `isMissing` decide, per ogni path, se il file non esiste nel progetto.
 */
export function stripDanglingCargoTargets(
  content: string,
  isMissing: (relPath: string) => boolean
): { content: string; removed: string[] } {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  const removed: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const header = /^\s*\[\[(bin|test|example|bench)\]\]\s*$/.exec(lines[i]);
    if (!header) {
      out.push(lines[i]);
      i += 1;
      continue;
    }
    const kind = header[1];
    let j = i + 1;
    const block: string[] = [];
    while (j < lines.length && !/^\s*\[/.test(lines[j])) {
      block.push(lines[j]);
      j += 1;
    }
    const pathLine = block.find((l) => /^\s*path\s*=/.test(l));
    const pathMatch = pathLine ? /^\s*path\s*=\s*["']([^"']+)["']/.exec(pathLine) : null;
    const relPath = pathMatch ? pathMatch[1].trim() : '';
    if (relPath && isMissing(relPath)) {
      removed.push(`${kind}:${relPath}`);
      i = j;
      continue;
    }
    out.push(lines[i]);
    out.push(...block);
    i = j;
  }
  return { content: removed.length ? out.join('\n') : content, removed };
}

/**
 * Riparazione deterministica degli import `crate::` nei **test di integrazione** Rust.
 *
 * Un file sotto `tests/` è un *crate di test separato*: al suo interno `crate::` indica il crate di
 * test stesso, **non** la libreria del package. `use crate::parser::…` è quindi un errore di
 * compilazione (`E0432 unresolved import`) anche se il modulo `parser` esiste in `src/`. Il
 * riferimento corretto è il **nome del crate** (`use spesecsv::parser::…`). Essendo un errore
 * strutturale di layout Cargo, i modelli piccoli/locali lo riproducono identico; lo sistemiamo in
 * modo deterministico prima della scrittura.
 *
 * I `mod X;`/`mod X { … }` dichiarati localmente nel file restano l'unico caso in cui `crate::X` è
 * legittimo: quei riferimenti vengono lasciati invariati.
 */
export function repairRustIntegrationTestCrateRefs(
  content: string,
  filePath: string,
  crateName: string
): string {
  if (!/\.rs$/i.test(filePath)) return content;
  // Solo i file di primo livello del package (`tests/…`), esclusi eventuali `src/tests/…`.
  if (!/^tests\/.*\.rs$/i.test(filePath.replace(/\\/g, '/'))) return content;

  const crate = (crateName || '').trim().replace(/-/g, '_');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(crate)) return content;

  const locallyDeclared = new Set<string>();
  const modRe = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)/;
  for (const line of content.replace(/\r\n/g, '\n').split('\n')) {
    const m = modRe.exec(line);
    if (m) locallyDeclared.add(m[1]);
  }

  let changed = false;
  const out = content.replace(/\bcrate::([A-Za-z_][A-Za-z0-9_]*)/g, (match, name) => {
    if (locallyDeclared.has(name)) return match;
    changed = true;
    return `${crate}::${name}`;
  });
  return changed ? out : content;
}

/** Divide gli argomenti di una macro/chiamata Rust al primo livello (comma a profondità 0). */
function splitRustTopLevelArgs(
  src: string
): Array<{ text: string; start: number; end: number }> {
  const args: Array<{ text: string; start: number; end: number }> = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === '"') {
      i += 1;
      while (i < n) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "'") {
      const m = /^'(?:\\.|[^'\\])'/.exec(src.slice(i));
      if (m) {
        i += m[0].length;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) {
      args.push({ text: src.slice(start, i), start, end: i });
      start = i + 1;
    }
    i += 1;
  }
  args.push({ text: src.slice(start), start, end: n });
  return args;
}

const RUST_BARE_LITERAL_RE =
  /^(?:-?\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?(?:f32|f64|i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)'|true|false)$/;

function isRustBareLiteral(spec: string): boolean {
  return RUST_BARE_LITERAL_RE.test(spec.trim());
}

/**
 * `HashMap::get(k).unwrap()` (e `get(k).unwrap()` in generale) restituisce un **riferimento** `&V`.
 * Se il valore non viene dereferenziato (`.copied()`/`.cloned()`/`.to_owned()`/`.to_string()`)
 * stiamo confrontando `&V` con un valore.
 */
function isRustReferenceProducer(spec: string): boolean {
  const s = spec.trim();
  return (
    /\.get\s*\(/.test(s) &&
    /\.(?:unwrap|expect)\s*\(/.test(s) &&
    !/\.(?:copied|cloned|to_owned|to_string)\s*\(/.test(s)
  );
}

/**
 * Riparazione deterministica dei confronti con riferimenti Rust (`E0277`).
 *
 * `HashMap::get(k).unwrap()` restituisce `&V`, quindi confrontarlo con un literal nudo
 * (`assert_eq!(map.get(k).unwrap(), 80.0)`) non compila: manca `PartialEq<f64> for &f64`, esiste
 * solo `&V == &V` (impl blanket `PartialEq<&B> for &A`). I modelli piccoli riproducono la riga
 * identica, quindi sistemiamo in modo deterministico aggiungendo la `&` al literal nudo.
 * I casi già dereferenziati (`.copied()`/`.cloned()`) e i confronti già omogenei restano invariati.
 */
export function repairRustHashMapGetAssertions(content: string, filePath: string): string {
  if (!/\.rs$/i.test(filePath)) return content;

  const assertRe = /\b(?:debug_)?assert_(?:eq|ne)!\s*\(([\s\S]*?)\)\s*;/g;
  let changed = false;
  const out = content.replace(assertRe, (full, inner: string) => {
    const args = splitRustTopLevelArgs(inner);
    if (args.length !== 2) return full;
    const a = args[0].text.trim();
    const b = args[1].text.trim();
    let litIndex = -1;
    if (isRustReferenceProducer(a) && isRustBareLiteral(b)) litIndex = 1;
    else if (isRustReferenceProducer(b) && isRustBareLiteral(a)) litIndex = 0;
    if (litIndex === -1) return full;

    const arg = args[litIndex];
    const leadingWs = arg.text.length - arg.text.trimStart().length;
    const lit = arg.text.trimStart();
    const replacement = lit.startsWith('-') ? `&(${lit})` : `&${lit}`;
    const newInner =
      inner.slice(0, arg.start + leadingWs) +
      replacement +
      inner.slice(arg.start + leadingWs + lit.length);

    const open = full.indexOf('(');
    changed = true;
    return full.slice(0, open + 1) + newInner + full.slice(open + 1 + inner.length);
  });
  return changed ? out : content;
}

/** Tipo std → path canonico usato per inserire l'`use` mancante (`E0433`). */
const RUST_STD_TYPE_IMPORTS: Record<string, string> = {
  File: 'std::fs::File',
  FileType: 'std::fs::FileType',
  Metadata: 'std::fs::Metadata',
  DirEntry: 'std::fs::DirEntry',
  Path: 'std::path::Path',
  PathBuf: 'std::path::PathBuf',
  HashMap: 'std::collections::HashMap',
  HashSet: 'std::collections::HashSet',
  BTreeMap: 'std::collections::BTreeMap',
  BTreeSet: 'std::collections::BTreeSet',
  VecDeque: 'std::collections::VecDeque',
  BufReader: 'std::io::BufReader',
  BufWriter: 'std::io::BufWriter',
  Cursor: 'std::io::Cursor',
  Read: 'std::io::Read',
  Write: 'std::io::Write',
  BufRead: 'std::io::BufRead',
  Duration: 'std::time::Duration',
  Instant: 'std::time::Instant',
  SystemTime: 'std::time::SystemTime',
  Rc: 'std::rc::Rc',
  RefCell: 'std::cell::RefCell',
  Arc: 'std::sync::Arc',
  Mutex: 'std::sync::Mutex',
  RwLock: 'std::sync::RwLock',
  Command: 'std::process::Command',
  ExitStatus: 'std::process::ExitStatus',
  Cow: 'std::borrow::Cow',
};

/** Sostituisce con spazi commenti e literal (string/char/raw) per evitare falsi positivi sui nomi. */
function stripRustCommentsAndStrings(src: string): string {
  const out: string[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (src[i] === '/' && src[i + 1] === '*') {
          depth += 1;
          i += 2;
          continue;
        }
        if (src[i] === '*' && src[i + 1] === '/') {
          depth -= 1;
          i += 2;
          continue;
        }
        i += 1;
      }
      out.push(' ');
      continue;
    }
    if (ch === 'r' && (next === '"' || next === '#')) {
      let j = i + 1;
      let hashes = 0;
      while (src[j] === '#') {
        hashes += 1;
        j += 1;
      }
      if (src[j] === '"') {
        j += 1;
        const terminator = `"${'#'.repeat(hashes)}`;
        const end = src.indexOf(terminator, j);
        i = end === -1 ? n : end + terminator.length;
        out.push(' ');
        continue;
      }
    }
    if (ch === '"') {
      i += 1;
      while (i < n) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      out.push(' ');
      continue;
    }
    if (ch === "'") {
      const m = /^'(?:\\.|[^'\\])'/.exec(src.slice(i));
      if (m) {
        i += m[0].length;
        out.push(' ');
        continue;
      }
      out.push(ch);
      i += 1;
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join('');
}

/**
 * Riparazione deterministica dei tipi std usati **senza import** (`E0433`).
 *
 * Il caso tipico è un test di integrazione (`tests/*.rs`) o un modulo che usa `File::open`,
 * `HashMap::new()`, `BufReader::new()` senza il relativo `use std::…`. Aggiungiamo l'import
 * corretto subito dopo l'ultimo `use` di primo livello. I nomi già importati (anche via glob
 * `use path::*;`), i nomi definiti nel file e i riferimenti qualificati (`std::fs::File`) restano
 * invariati.
 */
export function repairRustUndeclaredStdTypes(content: string, filePath: string): string {
  if (!/\.rs$/i.test(filePath)) return content;

  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  const defined = new Set<string>();
  const itemRe =
    /^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|union|trait|type|fn|const|static|mod)\s+([A-Za-z_][A-Za-z0-9_]*)/;
  const macroRe = /^macro_rules!\s+([A-Za-z_][A-Za-z0-9_]*)/;
  for (const line of lines) {
    const m = macroRe.exec(line) || itemRe.exec(line);
    if (m) defined.add(m[1]);
  }

  // Pre-passo: sposta i tipi std importati dal modulo SBAGLIATO verso il path canonico
  // (es. `use std::io::{Write, File};` → `File` appartiene a `std::fs`). Un nome importato dal
  // modulo errato provoca `E0432`/`E0433`: lo correggiamo in modo deterministico prima di
  // aggiungere eventuali import mancanti. Le righe svuotate diventano `null` e vengono rimosse.
  const movedCanonicals: string[] = [];
  const rewrittenLines: (string | null)[] = lines.map((line) => {
    const m = /^(\s*)((?:pub(?:\([^)]*\))?\s+)?)use\s+([^;]+);\s*$/.exec(line);
    if (!m) return line;
    const indent = m[1];
    const vis = m[2];
    const body = m[3].trim();

    const group = /^([A-Za-z0-9_:]+)::\{(.+)\}$/.exec(body);
    if (group) {
      const prefix = group[1];
      const isStd = prefix === 'std' || prefix.startsWith('std::');
      const keep: string[] = [];
      for (const rawItem of group[2].split(',')) {
        const item = rawItem.trim();
        if (!item) continue;
        if (/\bas\b/.test(item) || item.includes('*') || item === 'self') {
          keep.push(item);
          continue;
        }
        const canonical = RUST_STD_TYPE_IMPORTS[item];
        // Sposta solo i tipi std importati dal modulo std SBAGLIATO; gli import da
        // `crate::`/`super::`/terze parti restano intatti (nessun falso positivo).
        if (isStd && canonical && canonical !== `${prefix}::${item}`) {
          movedCanonicals.push(canonical);
        } else {
          keep.push(item);
        }
      }
      if (keep.length === 0) return null;
      // `use std::io::{Write};` → `use std::io::Write;` (ma `self` va tenuto tra graffe).
      if (keep.length === 1 && keep[0] !== 'self') {
        return `${indent}${vis}use ${prefix}::${keep[0]};`;
      }
      return `${indent}${vis}use ${prefix}::{${keep.join(', ')}};`;
    }

    const single = /^([A-Za-z0-9_:]+)::([A-Za-z_][A-Za-z0-9_]*)$/.exec(body);
    if (single && body.startsWith('std::')) {
      const canonical = RUST_STD_TYPE_IMPORTS[single[2]];
      if (canonical && canonical !== body) {
        movedCanonicals.push(canonical);
        return null;
      }
    }
    return line;
  });

  const effectiveLines: string[] = [];
  for (const line of rewrittenLines) {
    if (line !== null) effectiveLines.push(line);
  }

  const importedBodies: string[] = [];
  const globPrefixes: string[] = [];
  for (const line of effectiveLines) {
    const m = /^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/.exec(line);
    if (!m) continue;
    importedBodies.push(m[1]);
    const g = /^([A-Za-z0-9_:]+)::\*\s*$/.exec(m[1].trim());
    if (g) globPrefixes.push(g[1]);
  }
  const importedText = importedBodies.join('\n');

  const code = stripRustCommentsAndStrings(normalized);

  const canonicals = new Set<string>();
  for (const canonical of movedCanonicals) {
    const simple = canonical.slice(canonical.lastIndexOf('::') + 2);
    if (defined.has(simple)) continue;
    canonicals.add(canonical);
  }
  for (const [name, path] of Object.entries(RUST_STD_TYPE_IMPORTS)) {
    if (defined.has(name)) continue;
    if (new RegExp(`\\b${name}\\b`).test(importedText)) continue;
    if (globPrefixes.some((p) => path === p || path.startsWith(`${p}::`))) continue;
    // Niente lookbehind: la webview (WebKit) piu' vecchia non lo supporta.
    if (!new RegExp(`(?:^|[^A-Za-z0-9_:.])${name}(?:[^A-Za-z0-9_]|$)`).test(code)) continue;
    canonicals.add(path);
  }

  const toAdd = Array.from(canonicals, (p) => `use ${p};`);
  const rewriteChanged =
    effectiveLines.length !== lines.length ||
    effectiveLines.some((l, i) => l !== lines[i]);
  if (toAdd.length === 0) {
    return rewriteChanged ? effectiveLines.join('\n') : content;
  }

  let lastUse = -1;
  for (let i = 0; i < effectiveLines.length; i += 1) {
    if (/^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+[^;]+;/.test(effectiveLines[i])) lastUse = i;
  }
  let insertAt: number;
  if (lastUse >= 0) {
    insertAt = lastUse + 1;
  } else {
    let k = 0;
    while (
      k < effectiveLines.length &&
      (effectiveLines[k].trim() === '' ||
        /^\s*#!?\[/.test(effectiveLines[k]) ||
        /^\s*\/\//.test(effectiveLines[k]) ||
        /^\s*\/\*/.test(effectiveLines[k]))
    ) {
      k += 1;
    }
    insertAt = k;
  }

  return [
    ...effectiveLines.slice(0, insertAt),
    ...toAdd,
    ...effectiveLines.slice(insertAt),
  ].join('\n');
}

/**
 * Riparazione deterministica dei campi privati letti da un altro modulo/crate (`E0616`).
 *
 * Un campo di `pub struct` acceduto come `.campo` da un ALTRO file deve essere `pub`.
 * Promuoviamo a `pub` **solo** i campi il cui nome è davvero usato come accesso esterno
 * (`externalAccessNames`), così non allarghiamo l'incapsulamento di campi realmente privati.
 * L'aggiunta di visibilità è sempre sicura per la compilazione (non rimuove nulla).
 */
export function repairRustPrivateStructFields(
  content: string,
  filePath: string,
  externalAccessNames: ReadonlySet<string>
): string {
  if (!/\.rs$/i.test(filePath)) return content;
  if (externalAccessNames.size === 0) return content;

  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const structOpenRe = /^\s*pub\s+struct\s+[A-Za-z_][A-Za-z0-9_]*\b[^;{]*\{\s*$/;
  const fieldRe = /^(\s*)(?!pub\b)([A-Za-z_][A-Za-z0-9_]*)\s*:\s*\S/;

  let insideStruct = false;
  let depth = 0;
  let changed = false;
  const out = lines.map((line) => {
    if (!insideStruct) {
      if (structOpenRe.test(line)) {
        insideStruct = true;
        depth = 1;
      }
      return line;
    }
    // corpo dello struct: traccia graffe annidate (tipi generici su più righe)
    for (const ch of line) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
    }
    if (depth <= 0) {
      insideStruct = false;
      depth = 0;
      return line;
    }
    const f = fieldRe.exec(line);
    if (f && externalAccessNames.has(f[2])) {
      changed = true;
      return `${f[1]}pub ${line.slice(f[1].length)}`;
    }
    return line;
  });

  return changed ? out.join('\n') : content;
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
    /<{2,3}SYND_(?:WRITE|EDIT|DELETE|MKDIR|CMD|PROBE|READ|FETCH|SEARCH|CTX_SEARCH)\b/i;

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
    /<{2,3}SYND_WRITE\s+path=["']([^"'\n]+)["']\s*>{1,3}\r?\n?[\s\S]*?(?:(?:<{2,3}\/?(?:END_)?SYND_WRITE>{1,3}|<\/SYND_WRITE>)|(?=<{2,3}SYND_(?:WRITE|EDIT|DELETE|MKDIR|CMD|PROBE|READ|FETCH|SEARCH|CTX_SEARCH)\b)|$)/gi;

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
    /<{2,3}SYND_EDIT\s+path=["']([^"'\n]+)["']\s*>{1,3}\r?\n?[\s\S]*?(?:(?:<{2,3}\/?(?:END_)?SYND_EDIT>{1,3}|<\/SYND_EDIT>)|(?=<{2,3}SYND_(?:WRITE|EDIT|DELETE|MKDIR|CMD|PROBE|READ|FETCH|SEARCH|CTX_SEARCH)\b)|$)/gi;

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

  // 4b. <<<SYND_PROBE>>>...<<<END_SYND_PROBE>>> — introspezione read-only dell'ambiente
  const probeRegex = /<{2,3}SYND_PROBE>{1,3}\s*([\s\S]*?)\s*(?:<{2,3}\/?(?:END_)?SYND_PROBE>{1,3}|<\/SYND_PROBE>)/gi;
  for (const match of rawText.matchAll(probeRegex)) {
    for (const cmd of sanitizeProbeCommands([match[1]])) {
      actions.push({ type: 'probe_environment', command: cmd });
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
    .replace(probeRegex, (_, c) => `\n🧪 \`probe_environment(${c})\``)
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

function findDuplicateTopLevelJsDeclarations(content: string): string[] {
  const seen = new Map<string, number>();
  const duplicates: string[] = [];
  let braceDepth = 0;
  let parenDepth = 0;
  let line = 1;
  let i = 0;
  let state: 'normal' | 'single' | 'double' | 'template' | 'line_comment' | 'block_comment' =
    'normal';
  let escaped = false;
  let lineBuffer = '';

  const checkStatementLine = (rawLine: string, lineNo: number) => {
    if (braceDepth !== 0 || parenDepth !== 0) return;
    const trimmed = rawLine.trim();
    const match = trimmed.match(
      /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:const|let|class|function\*?)\s+([A-Za-z_$][\w$]*)\b/
    );
    if (!match) return;
    const ident = match[1];
    if (seen.has(ident)) {
      duplicates.push(`${ident} (riga ${seen.get(ident)} e riga ${lineNo})`);
    } else {
      seen.set(ident, lineNo);
    }
  };

  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];

    if (ch === '\n') {
      checkStatementLine(lineBuffer, line);
      lineBuffer = '';
      line += 1;
      if (state === 'line_comment') {
        state = 'normal';
      }
      escaped = false;
      i += 1;
      continue;
    }

    if (state === 'line_comment') {
      i += 1;
      continue;
    }
    if (state === 'block_comment') {
      if (ch === '*' && next === '/') {
        state = 'normal';
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (state === 'single' || state === 'double' || state === 'template') {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (
        (state === 'single' && ch === "'") ||
        (state === 'double' && ch === '"') ||
        (state === 'template' && ch === '`')
      ) {
        state = 'normal';
      }
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      state = 'line_comment';
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      state = 'block_comment';
      i += 2;
      continue;
    }
    if (ch === "'") {
      state = 'single';
      lineBuffer += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      state = 'double';
      lineBuffer += ch;
      i += 1;
      continue;
    }
    if (ch === '`') {
      state = 'template';
      lineBuffer += ch;
      i += 1;
      continue;
    }

    if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    }

    if (braceDepth === 0 && parenDepth === 0) {
      lineBuffer += ch;
    }
    i += 1;
  }

  if (lineBuffer.trim()) {
    checkStatementLine(lineBuffer, line);
  }
  return duplicates;
}

/** Risolve un import relativo (`./x`, `../y`) nelle possibili estensioni/index. */
function resolveRelativeImportPath(baseDir: string, rawRel: string): string[] {
  const joinedParts = [...(baseDir ? baseDir.split('/') : []), ...rawRel.split('/')];
  const resolvedParts: string[] = [];
  for (const seg of joinedParts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') resolvedParts.pop();
    else resolvedParts.push(seg);
  }
  const resolved = resolvedParts.join('/');
  return [
    resolved,
    `${resolved}.js`,
    `${resolved}.mjs`,
    `${resolved}.jsx`,
    `${resolved}.ts`,
    `${resolved}.tsx`,
    `${resolved}/index.js`,
    `${resolved}/index.jsx`,
    `${resolved}/index.ts`,
    `${resolved}/index.tsx`,
  ];
}

/** Estrae i nomi esportati a livello top-level (ESM) da un modulo. */
function collectLocalExports(content: string): {
  names: Set<string>;
  hasStar: boolean;
  hasDefault: boolean;
} {
  const names = new Set<string>();
  let hasStar = false;
  const hasDefault = /\bexport\s+default\b/.test(content);
  if (!/\bexport\b/.test(content)) return { names, hasStar, hasDefault };
  if (/\bexport\s+\*\s*(?:as\s+[A-Za-z_$][\w$]*\s*)?from\b/.test(content)) hasStar = true;

  for (const m of content.matchAll(
    /\bexport\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/g
  )) {
    names.add(m[1]);
  }
  for (const m of content.matchAll(/\bexport\s*\{([^}]+)\}(?:\s*from\s*['"][^'"]+['"])?/g)) {
    for (const part of m[1].split(',')) {
      const seg = part.trim();
      if (!seg) continue;
      const alias = seg.split(/\s+as\s+/);
      const exported = (alias[1] || alias[0]).trim().replace(/^type\s+/, '');
      if (/^[A-Za-z_$][\w$]*$/.test(exported)) names.add(exported);
    }
  }
  return { names, hasStar, hasDefault };
}

/**
 * Sceglie l'estensione corretta per un import locale privo di estensione
 * (es. `./pages/Checkin`), rispettando lo stack reale del progetto: senza questo
 * il recovery genererebbe il modulo con l'estensione sbagliata (es. `.ts` invece di
 * `.jsx` in un progetto React JavaScript), riproducendo il medesimo errore.
 *
 * @param resolvedBase path del modulo risolto SENZA estensione (es. `src/pages/Checkin`)
 * @param importerPath path del file che effettua l'import (es. `src/App.jsx`)
 * @param knownPaths path già noti nel progetto (albero + target + scritture pianificate)
 */
export function resolveImportedModulePath(
  resolvedBase: string,
  importerPath: string,
  knownPaths: Iterable<string>
): string {
  if (!resolvedBase || /\.[a-z0-9]+$/i.test(resolvedBase)) return resolvedBase;
  const known = new Set(knownPaths);
  const extCandidates = ['.jsx', '.tsx', '.js', '.ts', '.mjs', '.json'];
  const existingWithExt = extCandidates
    .map((ext) => `${resolvedBase}${ext}`)
    .find((candidate) => known.has(candidate));
  if (existingWithExt) return existingWithExt;
  const basename = resolvedBase.slice(resolvedBase.lastIndexOf('/') + 1);
  const isComponent =
    /(?:^|\/)(?:components|ui|pages|views|screens)\//i.test(resolvedBase) ||
    /^[A-Z]/.test(basename);
  const isTsProject =
    /\.tsx?$/i.test(importerPath) ||
    known.has('tsconfig.json') ||
    [...known].some((p) => /\.tsx?$/i.test(p));
  if (isComponent) return `${resolvedBase}${isTsProject ? '.tsx' : '.jsx'}`;
  return `${resolvedBase}${isTsProject ? '.ts' : '.js'}`;
}

/**
 * Verifica statica cross-file per app web/frontend generate dall'Agente:
 * rileva asset HTML mancanti, ID DOM inesistenti, dichiarazioni duplicate, URL non esistenti/CORS-blocked e script duplicati.
 */
export function validateFrontendProjectIntegrity(
  files: Array<{ path: string; content: string }>,
  allProjectPaths: string[],
  options: { requireWebUi?: boolean } = {}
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
  const allReferencedScripts = new Set<string>();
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
    for (const ref of referencedScripts) {
      allReferencedScripts.add(ref);
    }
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

    // Architettura mista (bug reale): l'HTML usa un entry bundler (`type="module" src="/src/..."`),
    // ma a root resta un entry single-file legacy (app.js/main.js) NON collegato. In un progetto Vite
    // quel file è orfano: se contiene JSX dentro `.js`, `node --check` fallisce ("Unexpected token '<'")
    // e i suoi import relativi puntano alla root invece che a src/. Va rimosso per non bloccare il run.
    const usesSrcModuleEntry =
      /<script[^>]+type=["']module["'][^>]*\bsrc=["'][^"']*\/?src\/[^"']+["']/i.test(html.content) ||
      /<script[^>]+src=["'][^"']*\/?src\/[^"']+["'][^>]*type=["']module["']/i.test(html.content);
    if (usesSrcModuleEntry && pathSet.has('package.json')) {
      const rootLegacyEntry = Array.from(pathSet).find(
        (p) =>
          /^(?:app|main|index|script|bundle)\.m?js$/i.test(p) &&
          !referencedScripts.some((ref) => ref === p || ref.endsWith(`/${p}`))
      );
      if (rootLegacyEntry) {
        issues.push(
          `[${html.path}] Entry legacy orfano "${rootLegacyEntry}": l'HTML usa un entry Vite sotto src/ ma "${rootLegacyEntry}" resta a root, non collegato (JSX in .js / import relativi errati). Rimuovi "${rootLegacyEntry}".`
        );
      }
    }

    // Script inline: un file riscritto/appeso più volte produce `let`/`const` duplicati o tag <script> sbilanciati
    // (codice fuori dai tag). Sono errori strutturali che rompono l'esecuzione e vanno rilevati anche in un singolo HTML.
    const inlineScriptBodies: string[] = [];
    for (const m of html.content.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      const attrs = m[1] || '';
      if (/\bsrc\s*=/i.test(attrs)) continue;
      if (
        /\btype\s*=\s*["']?(?:module|application\/(?:json|ld\+json)|text\/(?:template|x-template|html))\b/i.test(
          attrs
        )
      ) {
        continue;
      }
      inlineScriptBodies.push(m[2] || '');
    }
    if (inlineScriptBodies.length > 0) {
      const dupInline = findDuplicateTopLevelJsDeclarations(inlineScriptBodies.join('\n'));
      if (dupInline.length > 0) {
        issues.push(
          `[${html.path}] Dichiarazione duplicata allo scope globale degli <script> inline (${dupInline
            .slice(0, 3)
            .join(', ')}) — causerebbe SyntaxError: il file sembra riscritto/appeso più volte, rimuovi i blocchi duplicati.`
        );
      }
    }
    const openScriptTags = (html.content.match(/<script\b/gi) || []).length;
    const closeScriptTags = (html.content.match(/<\/script\s*>/gi) || []).length;
    if (openScriptTags !== closeScriptTags) {
      issues.push(
        `[${html.path}] Tag <script> non bilanciati (${openScriptTags} aperti vs ${closeScriptTags} chiusi): del JavaScript è finito fuori dai tag <script> ed è ignorato dal browser.`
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
      /(?:from\s+|import\s*\(|require\s*\()\s*['"](\.\.?\/[^'"]+|@\/[^'"]+)['"]/g
    )) {
      const rawRel = m[1].trim().split('?')[0];
      const candidates: string[] = [];
      if (rawRel.startsWith('@/')) {
        const sub = rawRel.slice(2);
        for (const prefix of [sub, `src/${sub}`, `app/${sub}`]) {
          candidates.push(
            prefix,
            `${prefix}.js`,
            `${prefix}.mjs`,
            `${prefix}.ts`,
            `${prefix}.jsx`,
            `${prefix}.tsx`,
            `${prefix}/index.js`,
            `${prefix}/index.ts`,
            `${prefix}/index.tsx`
          );
        }
      } else {
        const joinedParts = [...(baseDir ? baseDir.split('/') : []), ...rawRel.split('/')];
        const resolvedParts: string[] = [];
        for (const seg of joinedParts) {
          if (!seg || seg === '.') continue;
          if (seg === '..') resolvedParts.pop();
          else resolvedParts.push(seg);
        }
        const resolved = resolvedParts.join('/');
        candidates.push(
          resolved,
          `${resolved}.js`,
          `${resolved}.mjs`,
          `${resolved}.ts`,
          `${resolved}.jsx`,
          `${resolved}.tsx`,
          `${resolved}/index.js`,
          `${resolved}/index.ts`,
          `${resolved}/index.tsx`
        );
      }
      if (!candidates.some((c) => pathSet.has(c))) {
        issues.push(
          `[${js.path}] Import locale inesistente: "${rawRel}" (modulo assente nel progetto).`
        );
      }
    }

    // Named export inesistente: `import { x } from './mod'` dove './mod' non esporta `x`
    // (errore frequente: simbolo importato dal modulo sbagliato, es. openDB da constants.js invece di 'idb').
    for (const im of js.content.matchAll(
      /^\s*import\s+([^'"]+?)\s+from\s+['"](\.\.?\/[^'"]+)['"]/gm
    )) {
      const clause = im[1];
      if (/^\s*type\b/.test(clause)) continue;
      const brace = clause.match(/\{([^}]*)\}/);
      if (!brace) continue;
      const spec = im[2].split('?')[0];
      const targetPath = resolveRelativeImportPath(baseDir, spec).find((c) =>
        files.some((f) => f.path === c)
      );
      if (!targetPath || !/\.(?:js|mjs|jsx|ts|tsx)$/i.test(targetPath)) continue;
      const targetFile = files.find((f) => f.path === targetPath);
      if (!targetFile) continue;
      const knownExports = collectLocalExports(targetFile.content);
      if (knownExports.hasStar || (knownExports.names.size === 0 && !knownExports.hasDefault)) {
        continue;
      }
      const importedNames: string[] = [];
      for (const part of brace[1].split(',')) {
        let seg = part.trim();
        if (!seg || /^type\s+/.test(seg)) continue;
        seg = seg.replace(/\s+as\s+[A-Za-z_$][\w$]*\s*$/, '').trim();
        if (/^[A-Za-z_$][\w$]*$/.test(seg)) importedNames.push(seg);
      }
      const missing = importedNames.filter(
        (n) => n !== 'default' && !knownExports.names.has(n)
      );
      if (missing.length > 0) {
        issues.push(
          `[${js.path}] Importa { ${missing.join(', ')} } da "${spec}" ma il modulo non esporta ${
            missing.length === 1 ? 'questo simbolo' : 'questi simboli'
          }: verifica il nome dell'export o l'origine dell'import.`
        );
      }
    }

    // Rileva identificatori importati duplicati nello stesso modulo (es. doppio import NextRequest/NextResponse)
    const importedIdents = new Map<string, number>();
    const dupImports: string[] = [];
    for (const im of js.content.matchAll(/^[ \t]*import\s+([^;\n]+?)\s+from\s+['"][^'"]+['"]/gm)) {
      const clause = im[1].replace(/\btype\s+/g, '');
      const bracesMatch = clause.match(/\{([^}]+)\}/);
      const specNames: string[] = [];
      if (bracesMatch?.[1]) {
        for (const part of bracesMatch[1].split(',')) {
          const clean = part.trim().split(/\s+as\s+/i).pop()?.trim();
          if (clean && /^[A-Za-z_$][\w$]*$/.test(clean)) specNames.push(clean);
        }
      }
      const defMatch = clause.replace(/\{[^}]*\}/g, '').match(/\b([A-Za-z_$][\w$]*)\b/);
      if (defMatch?.[1] && defMatch[1] !== 'as' && defMatch[1] !== 'from') {
        specNames.push(defMatch[1]);
      }
      for (const id of specNames) {
        if (importedIdents.has(id)) {
          dupImports.push(id);
        } else {
          importedIdents.set(id, 1);
        }
      }
    }
    if (dupImports.length > 0) {
      issues.push(
        `[${js.path}] Import duplicato allo stesso scope (${Array.from(new Set(dupImports)).slice(0, 4).join(', ')}): unifica o rimuovi gli import ripetuti.`
      );
    }

    if (/\bfrom\s+['"]shadcn\/ui['"]/.test(js.content)) {
      issues.push(
        `[${js.path}] Pacchetto npm "shadcn/ui" inesistente: usa componenti locali in @/components/ui/... o HTML/Tailwind nativi.`
      );
    }
    if (/^(?:src\/)?app\//i.test(js.path) && /\bfrom\s+['"]next\/router['"]/.test(js.content)) {
      issues.push(
        `[${js.path}] Importa "next/router" dentro Next.js App Router (app/): usa useRouter/usePathname da "next/navigation".`
      );
    }
    if (/\bServerAction\b/.test(js.content) && /\bfrom\s+['"]next\/server['"]/.test(js.content)) {
      issues.push(
        `[${js.path}] "ServerAction" non esiste in "next/server": definisci \`export async function GET(req: NextRequest) { ... }\`.`
      );
    }
    if (/(?:^|\/)app\/api\/.*\/route\.[jt]sx?$/i.test(js.path) && /\bexport\s+(?:const|async\s+function|function)\s+WebSocket\b/.test(js.content)) {
      issues.push(
        `[${js.path}] Route Handler Next.js App Router non supporta \`export const WebSocket\`: usa GET (JSON/SSE) o POST.`
      );
    }
    if (/\.(?:tsx|jsx)$/i.test(js.path)) {
      const jsxStubMatches = js.content.match(
        /\{\/\*\s*(?:Content\s+goes\s+here|Sidebar\s+content|Footer\s+content|TODO[^*]*)\s*\*\/\}/gi
      );
      if (jsxStubMatches && jsxStubMatches.length >= 2) {
        issues.push(
          `[${js.path}] Contiene ${jsxStubMatches.length} commenti segnaposto JSX vuoti (${jsxStubMatches[0]}): implementa componenti reali e dati al posto dei segnaposto.`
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

    if (/\.(?:js|mjs)$/i.test(js.path)) {
      const dupDecls = findDuplicateTopLevelJsDeclarations(js.content);
      if (dupDecls.length > 0) {
        issues.push(
          `[${js.path}] Dichiarazione duplicata allo scope principale (${dupDecls.slice(0, 3).join(', ')}) — causerebbe SyntaxError in esecuzione.`
        );
      }
    }

    const isClientScript =
      !/^(?:.*\/)?(?:server|backend|api|worker|cli|build|vite\.config|tailwind\.config|postcss\.config)\.[^/]+$/i.test(
        js.path
      ) && !/\b(?:createServer|express\(|Fastify\(|from\s+['"]node:|require\(['"](?:http|https|fs|path|express)['"]\))/.test(js.content);

    if (isClientScript) {
      const fakeHostMatch = js.content.match(
        /https?:\/\/(api\.yfinance\.com|api\.yahoofinance\.com|api\.fincept\.com|api\.example\.com|api\.placeholder\.[a-z]+)\b/i
      );
      if (fakeHostMatch) {
        issues.push(
          `[${js.path}] Dominio API inesistente/inventato "${fakeHostMatch[1]}": usa un endpoint reale o un backend proxy locale (/api/...) invece di URL fittizi.`
        );
      }
      const corsBlockedMatch = js.content.match(
        /\bfetch\(\s*['"`](https?:\/\/(?:query[12]\.finance\.yahoo\.com|finance\.yahoo\.com)\b[^'"`]*)/i
      );
      if (corsBlockedMatch) {
        issues.push(
          `[${js.path}] Chiamata browser diretta bloccata da CORS verso ${corsBlockedMatch[1]}: crea un piccolo backend proxy locale (Python/Node/PHP) che esponga /api/... e interroga quello dal frontend.`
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
  if (htmlFiles.length > 0 && !pathSet.has('package.json') && allReferencedScripts.size > 0) {
    for (const js of scriptFiles) {
      if (!/\.(?:js|mjs)$/i.test(js.path)) continue;
      if (
        /^(?:.*\/)?(?:server|backend|api|worker|cli|build|vite\.config|tailwind\.config|postcss\.config)\.[^/]+$/i.test(
          js.path
        )
      ) {
        continue;
      }
      const isLinkedInHtml = Array.from(allReferencedScripts).some(
        (ref) => ref === js.path || ref.endsWith(`/${js.path}`) || js.path.endsWith(`/${ref}`)
      );
      const jsBase = js.path.replace(/\.(?:js|mjs)$/i, '');
      const isImportedElsewhere = scriptFiles.some(
        (other) =>
          other.path !== js.path &&
          (other.content.includes(js.path) || other.content.includes(`./${jsBase}`) || other.content.includes(`/${jsBase}`))
      );
      const looksLikeDomClient = /\b(?:document|window)\.(?:getElementById|querySelector|addEventListener|createElement)/.test(
        js.content
      );
      if (!isLinkedInHtml && !isImportedElsewhere && looksLikeDomClient) {
        const primary = Array.from(allReferencedScripts)[0];
        issues.push(
          `[${js.path}] Script client duplicato o scollegato: "${js.path}" usa il DOM ma non è incluso con <script src> in HTML né importato (unificalo in "${primary}" o rimuovilo).`
        );
      }
    }
  }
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

    const emptySectionIds: string[] = [];
    for (const secMatch of html.content.matchAll(
      /<section\b([^>]*)>([\s\S]*?)<\/section>/gi
    )) {
      const attrs = secMatch[1] || '';
      const rawBody = secMatch[2] || '';
      const idMatch = attrs.match(/\bid=["']([A-Za-z0-9_-]+)["']/i);
      const secId = idMatch?.[1] || '';
      const hasPlaceholderComment =
        /<!--\s*(?:content|todo|placeholder|coming\s+soon|insert)[^>]*-->/i.test(rawBody);
      const withoutCommentsAndHeadings = rawBody
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>/gi, '')
        .trim();
      const hasRichChildElements =
        /<(?:input|button|select|textarea|canvas|table|ul|ol|form|div|article|dl|svg|p)\b/i.test(
          withoutCommentsAndHeadings
        );
      const plainText = withoutCommentsAndHeadings.replace(/<[^>]+>/g, '').trim();
      const populatedDynamicallyByJs = Boolean(
        secId &&
          allScriptText.includes(secId) &&
          /\.(?:innerHTML|textContent|appendChild|insertAdjacentHTML|replaceChildren)\b/.test(
            allScriptText
          )
      );
      if (
        !populatedDynamicallyByJs &&
        (hasPlaceholderComment || (!hasRichChildElements && plainText.length < 20))
      ) {
        emptySectionIds.push(secId ? `#${secId}` : 'section');
      }
    }
    if (emptySectionIds.length >= 2) {
      issues.push(
        `[${html.path}] Trovate ${emptySectionIds.length} sezioni vuote o segnaposto (${emptySectionIds.slice(0, 4).join(', ')}): elimina gli stub vuoti ("Content goes here") e costruisci una Workspace Shell dinamica renderizzata da app.js oppure popola realmente i pannelli con dati, tabelle, controlli e <canvas>.`
      );
    }
  }

  const hasReactOrVueUi = files.some((f) => /\.(?:jsx|tsx|vue)$/i.test(f.path));
  const tsOrTsxCount = files.filter((f) => /\.(?:ts|tsx)$/i.test(f.path)).length;
  if (tsOrTsxCount >= 2 && !pathSet.has('package.json')) {
    issues.push(
      '[package.json] Progetto TypeScript/React multi-file privo di `package.json`: genera package.json con dipendenze e script reali.'
    );
  }
  if (tsOrTsxCount >= 2 && !pathSet.has('tsconfig.json')) {
    issues.push(
      '[tsconfig.json] Progetto TypeScript multi-file privo di `tsconfig.json`: genera tsconfig.json con path alias @/*.'
    );
  }
  if (options.requireWebUi && htmlFiles.length === 0 && !hasReactOrVueUi) {
    issues.push(
      "[index.html] Il task richiede una web app completa ma manca il frontend UI. Genera l'entry-point e il frontend coerenti con lo stack richiesto dal task (per Vite/React: index.html con <script type=\"module\"> e i componenti del progetto); non introdurre un'architettura diversa da quella richiesta."
    );
  }

  const reqTxt = files.find((f) => /(?:^|\/)requirements\.txt$/i.test(f.path));
  if (reqTxt) {
    if (/\byahoo_fin\b/i.test(reqTxt.content)) {
      issues.push(
        `[${reqTxt.path}] Dipendenza obsoleta/instabile "yahoo_fin": usa \`yfinance\` (non pinnato) o la libreria standard Python (\`urllib.request\`) con fallback.`
      );
    }
    if (/(?:Flask==[012]\.|numpy==1\.2[0-5]|pandas==1\.[0-5])/i.test(reqTxt.content)) {
      issues.push(
        `[${reqTxt.path}] Pin storici di librerie Python incompatibili con Python recente (es. Flask==2.2.2, numpy==1.21, pandas==1.4): rimuovi i pin "==" obsoleti (usa ad es. \`flask\`, \`yfinance\`, \`requests\`).`
      );
    }
  }

  const backendServerFiles = files.filter(
    (f) =>
      /\.(?:py|php)$/i.test(f.path) ||
      (/^(?:.*\/)?(?:server|backend|api|main)\.[jt]s$/i.test(f.path) &&
        /\b(?:createServer|express\(|Fastify\(|app\.listen|listen\()/i.test(f.content))
  );
  const pyBackends = files.filter((f) => /\.py$/i.test(f.path));
  if (pyBackends.length > 0 && !pathSet.has('package.json')) {
    for (const extraNode of files.filter(
      (f) =>
        /^(?:.*\/)?(?:src\/)?(?:main|server|backend)\.[jt]s$/i.test(f.path) &&
        /\b(?:express\(|createServer|Fastify\(|app\.listen)\b/i.test(f.content)
    )) {
      issues.push(
        `[${extraNode.path}] Backend Node/TS ridondante senza package.json in un progetto che usa già Python (${pyBackends[0].path}): rimuovilo o usa solo il client JS in app.js.`
      );
    }
  }

  for (const py of pyBackends) {
    if (/open\(\s*['"]index\.html['"]/i.test(py.content) && !pathSet.has('index.html') && hasReactOrVueUi) {
      issues.push(
        `[${py.path}] Apre \`index.html\` ma questo è un progetto React/Next.js senza \`index.html\` statico in root: rimuovi il server ridondante oppure integra gli endpoint dentro Next.js /api/...`
      );
    }
    if (/#\s*Placeholder\s+for\s+fetching\s+data/i.test(py.content)) {
      issues.push(
        `[${py.path}] Contiene stub \`# Placeholder for fetching data\`: implementa fetch HTTP reale tramite \`urllib.request\` con fallback strutturato.`
      );
    }
    for (const tm of py.content.matchAll(/\brender_template\(\s*['"]([^'"]+)['"]/g)) {
      const tpl = tm[1].trim().replace(/^\.\//, '').replace(/^\//, '');
      const hasTemplatesPath = pathSet.has(`templates/${tpl}`);
      if (!hasTemplatesPath && (pathSet.has(tpl) || htmlFiles.some((h) => h.path === tpl))) {
        issues.push(
          `[${py.path}] \`render_template('${tpl}')\` cerca \`templates/${tpl}\` ma \`${tpl}\` è nella root: usa \`send_from_directory('.', '${tpl}')\` + \`Flask(__name__, static_folder='.', static_url_path='')\` oppure Python stdlib \`http.server\`.`
        );
      }
    }
    if (
      /\bFlask\s*\(__name__\s*\)/.test(py.content) &&
      htmlFiles.some((h) => !h.path.startsWith('templates/')) &&
      scriptFiles.some((s) => !s.path.startsWith('static/'))
    ) {
      issues.push(
        `[${py.path}] \`Flask(__name__)\` usa la cartella \`static/\` di default e darà 404 sugli asset in root (\`styles.css\`, \`app.js\`): imposta \`static_folder='.', static_url_path=''\` oppure usa Python stdlib \`http.server\`.`
      );
    }
  }

  const allHtmlCombined = htmlFiles.map((h) => h.content).join('\n');
  const htmlHasCanvas = /<canvas\b[^>]*>/i.test(allHtmlCombined);
  const allClientScripts = scriptFiles.filter(
    (s) => !backendServerFiles.some((b) => b.path === s.path)
  );
  const clientJsCombined = allClientScripts.map((s) => s.content).join('\n');
  const loadsChartJsCdn = /<script[^>]+src=["'][^"']*(?:chart\.js|echarts|plotly|apexcharts)[^"']*["']/i.test(
    allHtmlCombined
  );
  if (/\bnew\s+Chart\s*\(/.test(clientJsCombined) && !loadsChartJsCdn && !/\bimport\s+Chart\b/.test(clientJsCombined)) {
    issues.push(
      `[${allClientScripts[0]?.path || 'app.js'}] Usa \`new Chart(...)\` ma Chart.js non è caricato in HTML né importato: usa Canvas 2D nativo (\`canvas.getContext('2d')\`) o aggiungi lo script CDN.`
    );
  }
  if (
    htmlHasCanvas &&
    allClientScripts.length > 0 &&
    clientJsCombined.trim().length > 120
  ) {
    const hasChartLib = /\bnew\s+(?:Chart|ApexCharts)\b|Plotly\.|echarts\.init/.test(clientJsCombined);
    const has2dDrawCalls =
      /\.getContext\s*\(\s*['"]2d['"]\s*\)/.test(clientJsCombined) &&
      /\.(?:lineTo|fillRect|strokeRect|arc|stroke|fillText)\s*\(/.test(clientJsCombined);
    if (!hasChartLib && !has2dDrawCalls) {
      issues.push(
        `[${allClientScripts[0].path}] Elemento <canvas> presente in HTML ma nessun codice JavaScript disegna un grafico reale (mancano lineTo/fillRect/stroke/fillText su getContext('2d')): implementa il rendering completo dei dati sul canvas.`
      );
    }
  }

  for (const js of allClientScripts) {
    if (!/\.(?:js|mjs)$/i.test(js.path)) continue;
    const jsPlaceholderMatch = js.content.match(
      /(?:\/\/\s*Add\s+more\s+(?:cases|tabs|views|items)|\/\/\s*TODO\b|<th>\s*Column\s*1\s*<\/th>|<td>\s*Data\s*1\s*<\/td>|<td>\s*(?:Market|Item|Price)\s*1\s*<\/td>|<p>\s*No\s+data\s+available\.?\s*<\/p>)/i
    );
    if (jsPlaceholderMatch) {
      issues.push(
        `[${js.path}] Contiene placeholder/stub incompleti ("${jsPlaceholderMatch[0]}"): sostituisci lo switch parziale con un dizionario dati completo per tutte le viste/tab e righe/metriche realistiche.`
      );
    }

    const declaredTabs = Array.from(
      allHtmlCombined.matchAll(/\bdata-tab=["']([A-Za-z0-9_-]+)["']/g)
    ).map((m) => m[1]);
    if (declaredTabs.length >= 5) {
      const missingTabs = declaredTabs.filter((t) => !js.content.includes(t));
      if (missingTabs.length > Math.floor(declaredTabs.length / 2)) {
        issues.push(
          `[${js.path}] HTML dichiara ${declaredTabs.length} tab ma ${missingTabs.length} non sono gestite in JS (es. ${missingTabs.slice(0, 4).join(', ')}): usa una mappa dinamica VIEWS/MODULES che copra tutte le tab o riduci le tab in HTML a quelle realmente implementate.`
        );
      }
    }
  }

  if (htmlFiles.length > 0 && backendServerFiles.length > 0) {
    const backendCombined = backendServerFiles.map((b) => b.content).join('\n');
    const servesRootOrStatic =
      /['"]\/['"]|render_template|send_from_directory|StaticFiles|SimpleHTTPRequestHandler|FileResponse|express\.static|sendFile|readFile/i.test(
        backendCombined
      );
    if (!servesRootOrStatic) {
      issues.push(
        `[${backendServerFiles[0].path}] Il backend non serve la UI HTML su '/' (render_template / send_from_directory / express.static / http.server): aggiungi la rotta root '/' per servire ${htmlFiles[0].path}.`
      );
    }

    const declaredBackendRoutes = new Set<string>();
    for (const b of backendServerFiles) {
      for (const rm of b.content.matchAll(/['"`](\/api\/[A-Za-z0-9_./-]*)['"`]/g)) {
        declaredBackendRoutes.add(rm[1].replace(/\/+$/, ''));
      }
    }
    if (declaredBackendRoutes.size > 0) {
      for (const js of allClientScripts) {
        for (const fm of js.content.matchAll(
          /\bfetch\(\s*['"`](\/api\/[A-Za-z0-9_./-]+)(?:\?[^'"`]*)?['"`]/g
        )) {
          const calledRoute = fm[1].replace(/\/+$/, '');
          const matchedRoute = Array.from(declaredBackendRoutes).some(
            (r) => r === calledRoute || calledRoute.startsWith(`${r}/`) || r.startsWith(`${calledRoute}/`)
          );
          if (!matchedRoute) {
            issues.push(
              `[${js.path}] Chiama endpoint "${calledRoute}" non definito nei file backend (${backendServerFiles.map((b) => b.path).join(', ')}).`
            );
          }
        }
      }
    }
  }

  // Entry wiring del bundler (Vite): l'HTML di root DEVE collegare il JS/TS entry con
  // <script type="module"> e contenere il nodo di mount, altrimenti il bundler serve un HTML
  // statico e l'app (React/Vue) non viene mai montata.
  const pkgFile = files.find((f) => /(?:^|\/)package\.json$/i.test(f.path));
  const usesBundler =
    pathSet.has('vite.config.js') ||
    pathSet.has('vite.config.ts') ||
    pathSet.has('vite.config.mjs') ||
    (pkgFile ? /["']vite["']\s*:/.test(pkgFile.content) : false);
  if (usesBundler) {
    const rootHtml = htmlFiles.find((h) => /(?:^|\/)index\.html$/i.test(h.path));
    const mountEntry = files.find((f) =>
      /(?:^|\/)(?:src\/)?main\.(?:jsx|tsx|js|ts|mjs)$/i.test(f.path)
    );
    if (rootHtml && mountEntry) {
      if (!/<script\b[^>]*\btype\s*=\s*["']module["']/i.test(rootHtml.content)) {
        issues.push(
          `[${rootHtml.path}] Progetto con bundler Vite ma l'HTML non carica il bundle: manca <script type="module" src="/${mountEntry.path}"></script>; il bundler servirà l'HTML statico e l'app non verrà montata.`
        );
      }
      const mountIdMatch = mountEntry.content.match(
        /getElementById\(\s*["']([A-Za-z0-9_-]+)["']\s*\)/
      );
      if (
        mountIdMatch &&
        !new RegExp(`\\bid=["']${mountIdMatch[1]}["']`).test(rootHtml.content)
      ) {
        issues.push(
          `[${rootHtml.path}] Manca l'elemento di mount #${mountIdMatch[1]} richiesto da ${mountEntry.path}: aggiungi <div id="${mountIdMatch[1]}"></div> dove montare l'app.`
        );
      }
    }
  }

  // Dipendenze non dichiarate: un import bare (`import x from 'pkg'`) assente da package.json
  // fa fallire il build/runtime ("Cannot find module").
  if (pkgFile) {
    const declaredDeps = new Set<string>();
    try {
      const pkg = JSON.parse(pkgFile.content) as Record<string, unknown>;
      for (const key of [
        'dependencies',
        'devDependencies',
        'peerDependencies',
        'optionalDependencies',
      ]) {
        const deps = pkg[key];
        if (deps && typeof deps === 'object') {
          for (const dep of Object.keys(deps as Record<string, unknown>)) declaredDeps.add(dep);
        }
      }
    } catch {
      // package.json non valido: altri controlli lo segnalano
    }
    if (declaredDeps.size > 0) {
      for (const js of scriptFiles) {
        for (const im of js.content.matchAll(
          /^\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm
        )) {
          const spec = im[1];
          if (
            spec.startsWith('.') ||
            spec.startsWith('/') ||
            spec.startsWith('@/') ||
            spec.startsWith('~') ||
            spec.startsWith('node:')
          ) {
            continue;
          }
          if (
            /^(?:fs|path|os|url|http|https|crypto|child_process|events|stream|util|zlib|net|tls|querystring|assert|buffer|process|readline|worker_threads|timers|dns|dgram)(?:\/.*)?$/.test(
              spec
            )
          ) {
            continue;
          }
          const depName = spec.startsWith('@')
            ? spec.split('/').slice(0, 2).join('/')
            : spec.split('/')[0];
          if (depName && !declaredDeps.has(depName)) {
            issues.push(
              `[${js.path}] Importa "${depName}" ma non è dichiarato in package.json: aggiungilo alle dependencies/devDependencies o rimuovi l'import (causerebbe "Cannot find module").`
            );
          }
        }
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

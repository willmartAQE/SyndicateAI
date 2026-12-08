import {
  getDiffSinceCheckpoint,
  queryProjectRag,
  readProjectFile,
  searchProjectFiles,
} from '../services/tauriBridge';
import {
  CommandOutputResult,
  Language,
  ProjectContextPayload,
  ProjectTreeNode,
  RagQueryHit,
} from '../types';

export function flattenProjectFilePaths(nodes: ProjectTreeNode[]): string[] {
  const files: string[] = [];
  const walk = (list: ProjectTreeNode[]) => {
    for (const node of list) {
      if (node.isDir) {
        if (node.children?.length) walk(node.children);
      } else if (node.relativePath) {
        files.push(node.relativePath);
      }
    }
  };
  walk(nodes);
  return files;
}

export interface MentionSuggestion {
  id: string;
  insertText: string;
  label: string;
  category: 'special' | 'file';
  description?: string;
}

const SPECIAL_MENTIONS: Array<{
  tag: string;
  descIt: string;
  descEn: string;
}> = [
  {
    tag: '@git-diff',
    descIt: 'Allega diff delle modifiche locali',
    descEn: 'Attach uncommitted git diffs',
  },
  {
    tag: '@terminal',
    descIt: 'Allega ultimo output/errori del terminale',
    descEn: 'Attach latest terminal output/errors',
  },
  {
    tag: '@rules',
    descIt: 'Allega regole progetto (.syndrules / AGENTS.md)',
    descEn: 'Attach project rules (.syndrules / AGENTS.md)',
  },
  {
    tag: '@rag',
    descIt: 'Forza ricerca semantica RAG nel progetto',
    descEn: 'Force semantic RAG project retrieval',
  },
];

/**
 * Individua una query `@...` attiva immediatamente prima del cursore nel composer.
 */
export function extractTrailingMentionQuery(
  text: string,
  cursorPos: number
): { startIdx: number; endIdx: number; query: string } | null {
  const safePos = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, safePos);
  const match = before.match(/(?:^|\s)(@[A-Za-z0-9_./-]*)$/);
  if (!match || typeof match.index !== 'number') {
    return null;
  }
  const token = match[1];
  const startIdx = before.length - token.length;
  return {
    startIdx,
    endIdx: safePos,
    query: token.slice(1),
  };
}

/**
 * Restituisce suggerimenti filtrati (`@git-diff`, `@terminal`, `@rules`, file di progetto).
 */
export function buildMentionSuggestions(
  query: string,
  projectFiles: string[],
  language: Language
): MentionSuggestion[] {
  const q = query.trim().toLowerCase();
  const specials: MentionSuggestion[] = SPECIAL_MENTIONS.filter(
    (s) => !q || s.tag.slice(1).toLowerCase().includes(q)
  ).map((s) => ({
    id: s.tag,
    insertText: s.tag,
    label: s.tag,
    category: 'special',
    description: language === 'en' ? s.descEn : s.descIt,
  }));

  const fileMatches: MentionSuggestion[] = projectFiles
    .filter((filePath) => !q || filePath.toLowerCase().includes(q))
    .slice(0, 10 - Math.min(specials.length, 3))
    .map((filePath) => ({
      id: `file:${filePath}`,
      insertText: `@${filePath}`,
      label: filePath,
      category: 'file',
    }));

  return [...specials, ...fileMatches].slice(0, 10);
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'file',
  'code', 'function', 'class', 'const', 'import', 'export', 'return',
  'con', 'per', 'che', 'una', 'uno', 'dei', 'delle', 'degli', 'nella', 'sulla',
  'come', 'anche', 'sono', 'essere', 'fare', 'usa', 'usare', 'aggiungi', 'modifica',
  'crea', 'risolvi', 'sistema', 'errore', 'pagina', 'componente', 'test', 'file',
]);

/**
 * Estrae parole chiave tecniche/identificatori dal prompt per la ricerca rapida nei sorgenti.
 */
export function extractSearchKeywords(prompt: string): string[] {
  const withoutUrls = prompt.replace(/https?:\/\/\S+/g, ' ');
  const tokens = withoutUrls.match(/[A-Za-z_][A-Za-z0-9_.-]{2,40}/g) || [];
  const picked: string[] = [];

  for (const tok of tokens) {
    const clean = tok.replace(/^\.+|\.+$/g, '');
    if (clean.length < 3) continue;
    const lower = clean.toLowerCase();
    if (STOP_WORDS.has(lower)) continue;

    // Priorita' a camelCase, snake_case, estensioni o termini abbastanza specifici
    const isTechnical =
      /[A-Z]/.test(clean.slice(1)) ||
      clean.includes('_') ||
      clean.includes('.') ||
      clean.length >= 6;
    if (!isTechnical) continue;
    if (!picked.includes(clean)) {
      picked.push(clean);
      if (picked.length >= 4) break;
    }
  }

  return picked;
}

/**
 * Risolve le menzioni `@file`, `@git-diff`, `@terminal`, `@rules` e arricchisce
 * il prompt con eventuali match rapidi trovati in Rust (`search_in_files`).
 */
export async function resolveAtMentionsAndSearchContext(params: {
  rawPrompt: string;
  basePrompt: string;
  context: ProjectContextPayload;
  projectFiles: string[];
  terminalHistory: CommandOutputResult[];
  alreadyLoadedPaths: string[];
  language: Language;
}): Promise<string> {
  const {
    rawPrompt,
    basePrompt,
    context,
    projectFiles,
    terminalHistory,
    alreadyLoadedPaths,
    language,
  } = params;

  const sections: string[] = [];
  const lowerPrompt = rawPrompt.toLowerCase();

  // 1. @file mentions (solo file esistenti nel workspace)
  const mentionMatches = Array.from(rawPrompt.matchAll(/(?:^|\s)@([A-Za-z0-9_./-]+)/g)).map(
    (m) => m[1]
  );
  const projectFileSet = new Set(projectFiles);
  const loadedSet = new Set(alreadyLoadedPaths);
  const mentionedPaths: string[] = [];

  for (const candidate of mentionMatches) {
    if (
      candidate === 'git-diff' ||
      candidate === 'terminal' ||
      candidate === 'rules' ||
      candidate === 'rag'
    ) {
      continue;
    }
    const clean = candidate.replace(/^\.\//, '');
    const resolved = projectFileSet.has(clean)
      ? clean
      : projectFiles.find((p) => p.endsWith(`/${clean}`) || p === clean);
    if (resolved && !mentionedPaths.includes(resolved) && !loadedSet.has(resolved)) {
      mentionedPaths.push(resolved);
      if (mentionedPaths.length >= 5) break;
    }
  }

  if (mentionedPaths.length > 0) {
    const fileResults = await Promise.all(
      mentionedPaths.map(async (rel) => {
        try {
          const loaded = await readProjectFile(rel);
          const body =
            loaded.content.length > 4500
              ? `${loaded.content.slice(0, 4500)}\n... [truncated]`
              : loaded.content;
          return `--- MENTIONED @${rel} ---\n${body}`;
        } catch {
          return null;
        }
      })
    );
    const validFiles = fileResults.filter(Boolean) as string[];
    if (validFiles.length > 0) {
      sections.push(`=== MENTIONED FILES (@file) ===\n${validFiles.join('\n\n')}`);
    }
  }

  // 2. @git-diff
  if (lowerPrompt.includes('@git-diff')) {
    try {
      const diffs = await getDiffSinceCheckpoint();
      if (diffs.length > 0) {
        const diffText = diffs
          .slice(0, 6)
          .map((d) => `--- ${d.path} (${d.status}) ---\n${d.unifiedDiff.slice(0, 1800)}`)
          .join('\n\n');
        sections.push(`=== CURRENT GIT DIFF (@git-diff) ===\n${diffText}`);
      }
    } catch {
      // Nessun git diff disponibile
    }
  }

  // 3. @terminal
  if (lowerPrompt.includes('@terminal') && terminalHistory.length > 0) {
    const recentTerm = terminalHistory
      .slice(-3)
      .map((item) => {
        const output = [item.stdout, item.stderr].filter(Boolean).join('\n').trim();
        return `$ ${item.command} (exit ${item.exitCode})\n${output.slice(-1800)}`;
      })
      .join('\n\n');
    if (recentTerm) {
      sections.push(`=== TERMINAL HISTORY (@terminal) ===\n${recentTerm}`);
    }
  }

  // 4. @rules
  if (lowerPrompt.includes('@rules') && context.projectRules) {
    sections.push(`=== EXPLICIT RULES (@rules) ===\n${context.projectRules}`);
  }

  // 5. Ricerca rapida automatica su identificatori chiave (veloce, <10ms lato Rust)
  const keywords = extractSearchKeywords(rawPrompt);
  if (keywords.length > 0) {
    try {
      const hits = await searchProjectFiles(keywords, 12);
      if (hits.length > 0) {
        const lines = hits.map(
          (h) => `${h.path}:${h.lineNumber} [${h.query}] ${h.lineText}`
        );
        sections.push(`=== FAST CODEBASE SEARCH MATCHES ===\n${lines.join('\n')}`);
      }
    } catch {
      // Ricerca opzionale non bloccante
    }
  }

  if (sections.length === 0) {
    return basePrompt;
  }

  const label =
    language === 'en'
      ? 'Use these exact workspace matches & mentioned items cleanly:'
      : 'Usa questi riferimenti e risultati reali trovati nel progetto:';

  return `${basePrompt}\n\n${label}\n\n${sections.join('\n\n')}`;
}

export function formatRagHitsContextBlock(
  hits: RagQueryHit[],
  maxChars = 6000
): string {
  if (!Array.isArray(hits) || hits.length === 0) {
    return '';
  }
  const chunks: string[] = [];
  let usedChars = 0;

  for (const hit of hits) {
    const header = `--- ${hit.path} (lines ${hit.startLine}-${hit.endLine}, ${hit.matchedBy} ${hit.score}) ---`;
    const body = hit.content.trim();
    if (!body) continue;
    const entry = `${header}\n${body}`;
    if (chunks.length > 0 && usedChars + entry.length + 2 > maxChars) {
      break;
    }
    if (entry.length > maxChars && chunks.length === 0) {
      chunks.push(`${header}\n${body.slice(0, Math.max(200, maxChars - header.length - 4))}`);
      break;
    }
    chunks.push(entry);
    usedChars += entry.length + 2;
  }

  if (chunks.length === 0) {
    return '';
  }
  return `=== RELEVANT PROJECT CHUNKS (RAG) ===\n${chunks.join('\n\n')}`;
}

/**
 * Interroga l'indice RAG locale per recuperare i chunk più pertinenti entro un budget controllato,
 * saltando i file già inclusi integralmente nelle tab aperte o nei file principali.
 */
export async function resolveProjectRagContext(params: {
  rawPrompt: string;
  excludePaths: string[];
  ollamaUrl?: string;
  maxChars?: number;
  topK?: number;
}): Promise<{ contextBlock: string; hits: RagQueryHit[] }> {
  const { rawPrompt, excludePaths, ollamaUrl, maxChars = 6000, topK = 6 } = params;
  const cleanPrompt = rawPrompt.replace(/@rag\b/gi, ' ').trim();
  const forceRag = /\B@rag\b/i.test(rawPrompt);
  if (!forceRag && cleanPrompt.length <= 15) {
    return { contextBlock: '', hits: [] };
  }

  try {
    const res = await queryProjectRag({
      query: cleanPrompt || rawPrompt,
      ollamaUrl,
      topK,
      excludePaths,
    });
    const contextBlock = formatRagHitsContextBlock(res.hits, maxChars);
    return {
      contextBlock,
      hits: contextBlock ? res.hits : [],
    };
  } catch {
    return { contextBlock: '', hits: [] };
  }
}

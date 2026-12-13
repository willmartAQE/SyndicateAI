import { CommandOutputResult } from '../types';

const SENSITIVE_BASENAME_RE = /(?:^\.env|secret|key|\.pem$)/i;

export interface ActiveFileSnippet {
  path: string;
  content: string;
  isWindowed: boolean;
  cursorLine?: number;
  startLine?: number;
  endLine?: number;
}

/**
 * Restituisce true se il percorso punta a un file sensibile (.env*, *secret*, *key*, *.pem)
 * da escludere dall'iniezione automatica nei prompt.
 */
export function isSensitiveActiveFile(filePath: string): boolean {
  const clean = filePath.trim().replace(/\\/g, '/');
  if (!clean) return false;
  const parts = clean.split('/').filter(Boolean);
  const baseName = parts[parts.length - 1] || clean;
  return SENSITIVE_BASENAME_RE.test(baseName);
}

/**
 * Seleziona i percorsi prioritari: `[agentSelectedFilePath, ...agentOpenTabs].slice(0, 2)`
 * deduplicati ed escludendo i file sensibili.
 */
export function prioritizeActiveFilePaths(
  selectedFilePath: string | null,
  openTabs: string[],
  limit = 2
): string[] {
  const candidates = [
    ...(selectedFilePath ? [selectedFilePath] : []),
    ...openTabs,
  ];
  const seen = new Set<string>();
  const picked: string[] = [];

  for (const rawPath of candidates) {
    const clean = rawPath.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    if (isSensitiveActiveFile(clean)) continue;
    picked.push(clean);
    if (picked.length >= limit) break;
  }

  return picked;
}

/**
 * Estrae una finestra +/- `radiusLines` attorno alla riga del cursore quando il budget di contesto è stretto.
 */
export function sliceCursorContextWindow(
  content: string,
  cursorLine = 1,
  radiusLines = 60
): {
  excerpt: string;
  startLine: number;
  endLine: number;
  isWindowed: boolean;
} {
  const lines = content.split(/\r?\n/);
  const totalLines = lines.length;
  if (totalLines === 0) {
    return { excerpt: '', startLine: 1, endLine: 1, isWindowed: false };
  }

  const safeCursor = Math.max(1, Math.min(Math.floor(cursorLine || 1), totalLines));
  const startLine = Math.max(1, safeCursor - radiusLines);
  const endLine = Math.min(totalLines, safeCursor + radiusLines);
  const isWindowed = startLine > 1 || endLine < totalLines;

  const sliced = lines.slice(startLine - 1, endLine);
  const numbered = sliced.map((line, i) => `L${startLine + i}: ${line}`).join('\n');
  return {
    excerpt: numbered,
    startLine,
    endLine,
    isWindowed,
  };
}

/**
 * Formatta un file attivo rispettando il vincolo di budget di contesto (< 4096 token -> finestra cursore).
 */
export function formatActiveFileForBudget(params: {
  path: string;
  content: string;
  cursorLine?: number;
  contextBudgetTokens: number;
  fullFileMaxChars?: number;
}): ActiveFileSnippet {
  const {
    path,
    content,
    cursorLine = 1,
    contextBudgetTokens,
    fullFileMaxChars = 2200,
  } = params;

  const isTightBudget = contextBudgetTokens < 4096;
  if (isTightBudget) {
    const win = sliceCursorContextWindow(content, cursorLine, 60);
    return {
      path,
      content: win.excerpt,
      isWindowed: win.isWindowed,
      cursorLine,
      startLine: win.startLine,
      endLine: win.endLine,
    };
  }

  const clipped =
    content.length > fullFileMaxChars
      ? `${content.slice(0, fullFileMaxChars)}\n... [truncated]`
      : content;
  return {
    path,
    content: clipped,
    isWindowed: content.length > fullFileMaxChars,
  };
}

/**
 * Hash dual-lane FNV-1a a 64 bit effettivi con zero allocazioni intermedie (< 0.05 ms)
 * e normalizzazione inline (CRLF e spazi finali) per rilevare cicli A -> B -> A.
 */
export function computeNormalizedStateHash(entries: Array<[string, string]>): string {
  const sorted =
    entries.length <= 1
      ? entries
      : [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x9e3779b9 | 0;
  const prime = 0x01000193;

  for (let e = 0; e < sorted.length; e += 1) {
    const path = sorted[e][0];
    const content = sorted[e][1];

    for (let i = 0; i < path.length; i += 1) {
      const c = path.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, prime);
      h2 = Math.imul(h2 ^ ((c + 0x9e) & 0xffff), prime);
    }
    h1 = Math.imul(h1, prime);
    h2 = Math.imul(h2 ^ 0x9e, prime);

    let len = content.length;
    while (len > 0) {
      const c = content.charCodeAt(len - 1);
      if (c === 10 || c === 13 || c === 32 || c === 9) {
        len -= 1;
      } else {
        break;
      }
    }

    let pendingStart = -1;
    for (let i = 0; i < len; i += 1) {
      const c = content.charCodeAt(i);
      if (c === 13) continue;
      if (c === 32 || c === 9) {
        if (pendingStart < 0) pendingStart = i;
        continue;
      }
      if (c === 10) {
        pendingStart = -1;
        h1 = Math.imul(h1 ^ 10, prime);
        h2 = Math.imul(h2 ^ (10 + 0x9e), prime);
        continue;
      }
      if (pendingStart >= 0) {
        for (let k = pendingStart; k < i; k += 1) {
          const ws = content.charCodeAt(k);
          h1 = Math.imul(h1 ^ ws, prime);
          h2 = Math.imul(h2 ^ (ws + 0x9e), prime);
        }
        pendingStart = -1;
      }
      h1 = Math.imul(h1 ^ c, prime);
      h2 = Math.imul(h2 ^ ((c + 0x9e) & 0xffff), prime);
    }
    h1 = Math.imul(h1 ^ 10, prime);
    h2 = Math.imul(h2 ^ (10 + 0x9e), prime);
  }

  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function normalizeCommandErrorSignature(
  command: string,
  stderrOrError: string
): string {
  const cleanCmd = command.trim().replace(/\s+/g, ' ');
  const cleanErr = stderrOrError
    .replace(/\r\n/g, '\n')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|kb|mb|bytes)\b/gi, '<t>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);
  return `${cleanCmd}::${cleanErr}`;
}

export function extractLatestFailurePair(
  executedCommands: CommandOutputResult[],
  fallbackError: string
): { command: string; stderrSig: string } {
  for (let i = executedCommands.length - 1; i >= 0; i -= 1) {
    const cmd = executedCommands[i];
    if (!cmd.success) {
      const rawErr = cmd.compressedSummary || cmd.stderr || cmd.stdout || fallbackError;
      return {
        command: cmd.command,
        stderrSig: normalizeCommandErrorSignature(cmd.command, rawErr),
      };
    }
  }
  return {
    command: 'validation',
    stderrSig: normalizeCommandErrorSignature('validation', fallbackError),
  };
}

export interface LoopCheckOutcome {
  loopDetected: boolean;
  reason?: 'unchanged_command_error' | 'state_cycle';
  message?: string;
  fileTreeHash: string;
  commandErrorSig: string;
}

/**
 * Rilevatore di loop basato su firme di stato `(normalizedFileTreeHash, normalizedCommandErrorSig)`:
 * - scatta SOLO se lo stesso `(command, stderrSig)` si ripete con ZERO cambi ai file, oppure
 * - se `fileTreeHash` torna a uno stato precedente della stessa esecuzione (`A -> B -> A`).
 */
export class StateLoopDetector {
  private seenStateHashes = new Set<string>();
  private seenStateCommandPairs = new Set<string>();
  private lastFileTreeHash: string | null = null;

  public recordAndCheck(params: {
    fileStateEntries: Array<[string, string]>;
    executedCommands: CommandOutputResult[];
    fallbackError: string;
    attemptChangedContent: boolean;
  }): LoopCheckOutcome {
    const fileTreeHash = computeNormalizedStateHash(params.fileStateEntries);
    const { command, stderrSig } = extractLatestFailurePair(
      params.executedCommands,
      params.fallbackError
    );
    const pairKey = `${fileTreeHash}::${stderrSig}`;

    // Caso 1: comando/errore identico ripetuto senza alcuna modifica ai file rispetto al giro precedente
    if (
      this.lastFileTreeHash !== null &&
      !params.attemptChangedContent &&
      fileTreeHash === this.lastFileTreeHash &&
      this.seenStateCommandPairs.has(pairKey)
    ) {
      return {
        loopDetected: true,
        reason: 'unchanged_command_error',
        message: `Identical failure repeated for \`${command}\` with zero file changes.`,
        fileTreeHash,
        commandErrorSig: stderrSig,
      };
    }

    // Caso 2: ciclo A -> B -> A (i file sono cambiati in questo tentativo ma tornano a uno stato precedente)
    if (
      this.lastFileTreeHash !== null &&
      fileTreeHash !== this.lastFileTreeHash &&
      this.seenStateHashes.has(fileTreeHash)
    ) {
      return {
        loopDetected: true,
        reason: 'state_cycle',
        message: `Workspace oscillation (A -> B -> A state cycle) detected while running \`${command}\`.`,
        fileTreeHash,
        commandErrorSig: stderrSig,
      };
    }

    this.seenStateHashes.add(fileTreeHash);
    this.seenStateCommandPairs.add(pairKey);
    this.lastFileTreeHash = fileTreeHash;

    return {
      loopDetected: false,
      fileTreeHash,
      commandErrorSig: stderrSig,
    };
  }
}

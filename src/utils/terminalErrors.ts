import { CommandOutputResult } from '../types';

export interface TerminalErrorItem {
  id: string;
  headline: string;
  location?: string;
  fullBlock: string;
}

const ERROR_LINE_PATTERNS: RegExp[] = [
  // TypeScript: src/file.ts(10,5): error TS2345: ...  or  src/file.ts:10:5 - error TS2345: ...
  /^([^\s(:]+(?:\(\d+,\d+\)|:\d+:\d+))\s*(?:- )?error TS\d+:/i,
  // Rust / Cargo: error[E0425]: ... or error: ...
  /^error(?:\[E\d+\])?:\s+.+/i,
  // Python / Node / Vite / Rollup / Go exceptions
  /^(?:SyntaxError|TypeError|ReferenceError|RangeError|ModuleNotFoundError|ImportError|AssertionError|Error):\s+.+/,
  /^(?:npm ERR!|ERR_PNPM_|FAILED|FAIL\s+|Traceback \(most recent call last\)|\[vite\]\s*Internal server error)/i,
  // Generico file:line:col: error / Build failed
  /^(?:[^\s:]+:\d+:\d+:\s*error:|x\s+Build failed|FATAL ERROR:)/i,
];

const LOCATION_REGEX = /([A-Za-z0-9_./-]+\.[A-Za-z0-9]+(?::\d+(?::\d+)?|\(\d+,\d+\)))/;

/**
 * Estrae gli errori leggibili dall'output stdout/stderr di un comando eseguito nel Mini-Terminale,
 * cosi l'utente può cliccarci sopra per inviarli automaticamente all'Agent AI.
 */
export function extractTerminalErrors(item: CommandOutputResult): TerminalErrorItem[] {
  const combined = [item.stderr, item.stdout].filter((s) => s && s.trim().length > 0).join('\n');
  if (!combined) {
    if (!item.success) {
      return [
        {
          id: `${item.timestamp}-exit`,
          headline: `Command failed with exit code ${item.exitCode}`,
          fullBlock: `Command \`${item.command}\` failed with exit code ${item.exitCode}.`,
        },
      ];
    }
    return [];
  }

  const lines = combined.split(/\r?\n/);
  const results: TerminalErrorItem[] = [];
  const seenHeadlines = new Set<string>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.length < 4) continue;

    const matched = ERROR_LINE_PATTERNS.some((re) => re.test(line));
    if (!matched) continue;

    const dedupKey = line.slice(0, 120);
    if (seenHeadlines.has(dedupKey)) continue;
    seenHeadlines.add(dedupKey);

    const contextLines = [line];
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j += 1) {
      const next = lines[j].trimEnd();
      if (!next.trim()) break;
      contextLines.push(next);
    }

    const blockText = contextLines.join('\n');
    const locMatch = blockText.match(LOCATION_REGEX);

    results.push({
      id: `${item.timestamp}-${i}`,
      headline: line.length > 140 ? `${line.slice(0, 137)}...` : line,
      location: locMatch?.[1],
      fullBlock: blockText,
    });

    if (results.length >= 6) break;
  }

  if (results.length === 0 && !item.success) {
    const nonEmpty = lines.map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
    const tail = nonEmpty.slice(-6).join('\n');
    const headline = nonEmpty[nonEmpty.length - 1]?.trim() || `Exit code ${item.exitCode}`;
    const locMatch = tail.match(LOCATION_REGEX);

    results.push({
      id: `${item.timestamp}-fallback`,
      headline: headline.length > 140 ? `${headline.slice(0, 137)}...` : headline,
      location: locMatch?.[1],
      fullBlock: tail,
    });
  }

  return results;
}


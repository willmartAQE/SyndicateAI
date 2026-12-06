import { CodeBlock, NodeTier } from '../types';

/**
 * Mappa delle estensioni file associate ai linguaggi piu' comuni.
 */
const LANGUAGE_EXTENSION_MAP: Record<string, string> = {
  javascript: 'js',
  js: 'js',
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  jsx: 'jsx',
  python: 'py',
  py: 'py',
  rust: 'rs',
  rs: 'rs',
  go: 'go',
  html: 'html',
  css: 'css',
  json: 'json',
  bash: 'sh',
  sh: 'sh',
  sql: 'sql',
  yaml: 'yml',
  yml: 'yml',
};

/**
 * Normalizza l'etichetta del linguaggio di un blocco markdown.
 */
export function normalizeLanguage(rawLang?: string): string {
  const cleaned = (rawLang || '').trim().toLowerCase();
  if (!cleaned) return 'plaintext';
  if (cleaned === 'js') return 'javascript';
  if (cleaned === 'ts') return 'typescript';
  if (cleaned === 'py') return 'python';
  if (cleaned === 'rs') return 'rust';
  if (cleaned === 'sh' || cleaned === 'zsh') return 'bash';
  return cleaned;
}

/**
 * Suggerisce un nome file coerente con il linguaggio del blocco di codice.
 */
export function getFilenameForLanguage(language: string, index = 0): string {
  const ext = LANGUAGE_EXTENSION_MAP[language.toLowerCase()] || 'txt';
  const suffix = index > 0 ? `_${index + 1}` : '';
  return `synd_ai_snippet${suffix}.${ext}`;
}

/**
 * Estrae tutti i blocchi di codice racchiusi tra ``` ... ``` da una risposta AI.
 * Supporta anche blocchi ancora aperti durante lo streaming in tempo reale.
 */
export function extractCodeBlocks(markdown: string, messageId = 'stream'): CodeBlock[] {
  if (!markdown) return [];

  const blocks: CodeBlock[] = [];
  const closedRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  let lastMatchedEnd = 0;
  let match: RegExpExecArray | null;

  while ((match = closedRegex.exec(markdown)) !== null) {
    const language = normalizeLanguage(match[1]);
    const code = match[2].replace(/\n$/, '');
    lastMatchedEnd = match.index + match[0].length;
    if (!code.trim()) continue;
    const index = blocks.length;

    blocks.push({
      id: `${messageId}-block-${index}`,
      language,
      code,
      filenameHint: getFilenameForLanguage(language, index),
    });
  }

  // Controlla se esiste un blocco di codice attualmente aperto in streaming
  const remainder = markdown.slice(lastMatchedEnd);
  const openMatch = remainder.match(/```([a-zA-Z0-9_+-]*)\n([\s\S]*)$/);
  if (openMatch && openMatch[2].trim()) {
    const language = normalizeLanguage(openMatch[1]);
    const code = openMatch[2];
    const index = blocks.length;

    blocks.push({
      id: `${messageId}-block-${index}`,
      language,
      code,
      filenameHint: getFilenameForLanguage(language, index),
    });
  }

  return blocks;
}

/**
 * Ritorna true solo se il testo contiene codice o prose non vuoti
 * (scarta output composti esclusivamente da blocchi ``` vuoti).
 */
export function hasUsableCodeOrText(markdown: string): boolean {
  if (!markdown) return false;
  const cleaned = markdown
    .replace(/```[a-zA-Z0-9_+-]*\s*```/g, '')
    .replace(/```[a-zA-Z0-9_+-]*\s*$/g, '')
    .trim();
  return cleaned.length > 0;
}

/**
 * Calcola il Tier locale con le stesse soglie del server di coordinamento:
 * - Tier S: RAM >= 64GB OR GPU VRAM >= 24GB
 * - Tier A: RAM >= 32GB OR GPU VRAM >= 12GB
 * - Tier B: RAM >= 16GB
 * - Tier C: Tutto il resto
 */
export const TIER_CREDITS_PER_MINUTE: Record<NodeTier, number> = {
  S: 3.0,
  A: 1.8,
  B: 0.6,
  C: 0.3,
};

export function getTierCreditsPerMinute(tier: NodeTier): number {
  return TIER_CREDITS_PER_MINUTE[tier] ?? TIER_CREDITS_PER_MINUTE.C;
}

export function calculateLocalTier(ramGb: number, gpuVramGb = 0): NodeTier {
  if (ramGb >= 64 || gpuVramGb >= 24) return 'S';
  if (ramGb >= 32 || gpuVramGb >= 12) return 'A';
  if (ramGb >= 16) return 'B';
  return 'C';
}

/**
 * Formatta la dimensione in byte di un modello Ollama (es. "3.8 GB").
 */
export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value.toFixed(1)} ${units[idx]}`;
}


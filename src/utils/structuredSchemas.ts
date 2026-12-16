export const AGENT_PLAN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    explanation: { type: 'string' },
    files: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          action: { type: 'string', enum: ['create', 'modify', 'delete', 'reference'] },
          summary: { type: 'string' },
        },
        required: ['path', 'action', 'summary'],
      },
    },
    commands: {
      type: 'array',
      items: { type: 'string' },
    },
    commitMessage: { type: 'string' },
  },
  required: ['explanation', 'files', 'commands', 'commitMessage'],
};

export const FOREMAN_BLUEPRINT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    sharedContract: { type: 'string' },
    microtasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string' },
          weight: { type: 'string', enum: ['heavy', 'medium', 'light'] },
          scope: { type: 'string' },
          deliverable: { type: 'string' },
        },
        required: ['title', 'weight', 'scope', 'deliverable'],
      },
    },
  },
  required: ['summary', 'sharedContract', 'microtasks'],
};

export const DEFAULT_COORDINATOR_URL = 'https://synd-ai-wm-01.fly.dev';

/**
 * Converte una stringa singola o separata da virgole/a capo in lista deduplicata di URL coordinatore.
 */
export function normalizeCoordinatorUrls(
  rawInput: string | null | undefined,
  fallback = DEFAULT_COORDINATOR_URL
): string[] {
  const tokens = String(rawInput || '')
    .split(/[\s,;]+/)
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter((item) => /^https?:\/\/.+/i.test(item));

  const unique = Array.from(new Set(tokens));
  if (unique.length > 0) return unique;
  const cleanFallback = fallback.trim().replace(/\/+$/, '');
  return cleanFallback ? [cleanFallback] : [DEFAULT_COORDINATOR_URL];
}

export function getPrimaryCoordinatorUrl(
  rawInput: string | null | undefined,
  fallback = DEFAULT_COORDINATOR_URL
): string {
  return normalizeCoordinatorUrls(rawInput, fallback)[0];
}

/**
 * Normalizza URI Hugging Face (`https://huggingface.co/...` o `huggingface://...`) nel formato `hf.co/...`
 * supportato nativamente da Ollama `/api/pull`.
 */
export function normalizePullModelUri(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (/^huggingface:\/\//i.test(trimmed)) {
    return `hf.co/${trimmed.replace(/^huggingface:\/\//i, '').replace(/^\/+/, '')}`;
  }
  if (/^https?:\/\/(?:www\.)?huggingface\.co\//i.test(trimmed)) {
    return `hf.co/${trimmed
      .replace(/^https?:\/\/(?:www\.)?huggingface\.co\//i, '')
      .replace(/^\/+|\/+$/g, '')}`;
  }
  return trimmed;
}


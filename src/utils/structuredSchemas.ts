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
          dependsOn: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['path', 'action', 'summary'],
      },
    },
    commands: {
      type: 'array',
      items: { type: 'string' },
    },
    commitMessage: { type: 'string' },
    clarificationQuestion: { type: ['string', 'null'] },
    clarificationOptions: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['explanation', 'files', 'commands', 'commitMessage'],
};

/**
 * Schema del Task Profile (discovery-first): il modello dichiara obiettivo,
 * tipo di deliverable, strategia/toolchain, ambiente e criteri di successo.
 * Sostituisce la classificazione a regex come "cervello" del task.
 */
export const TASK_PROFILE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    goal: { type: 'string' },
    deliverable: {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: {
          type: 'string',
          enum: [
            'source_code',
            'web_app',
            'document',
            'book_pdf',
            'spreadsheet',
            'presentation',
            'dataset',
            'image',
            'cli',
            'library',
            'mixed',
            'other',
          ],
        },
        primaryArtifact: { type: 'string' },
        format: { type: 'string' },
        description: { type: 'string' },
      },
      required: ['kind', 'primaryArtifact', 'format', 'description'],
    },
    strategy: {
      type: 'object',
      additionalProperties: false,
      properties: {
        approach: { type: 'string' },
        toolchain: { type: 'array', items: { type: 'string' } },
        rationale: { type: 'string' },
      },
      required: ['approach', 'toolchain', 'rationale'],
    },
    environment: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runtimes: { type: 'array', items: { type: 'string' } },
        packages: { type: 'array', items: { type: 'string' } },
        installRequired: { type: 'boolean' },
        fallbackPlan: { type: 'string' },
      },
      required: ['runtimes', 'packages', 'installRequired', 'fallbackPlan'],
    },
    plan: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          step: { type: 'string' },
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
          commands: { type: 'array', items: { type: 'string' } },
          dependsOn: { type: 'array', items: { type: 'string' } },
          verify: { type: 'string' },
        },
        required: ['id', 'step', 'files', 'commands', 'dependsOn', 'verify'],
      },
    },
    successCriteria: { type: 'array', items: { type: 'string' } },
    unknowns: { type: 'array', items: { type: 'string' } },
    commitMessage: { type: 'string' },
  },
  required: [
    'goal',
    'deliverable',
    'strategy',
    'environment',
    'plan',
    'successCriteria',
    'commitMessage',
  ],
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

function extractQuantHintFromGgufFilename(fileName: string): string {
  const base = fileName.split('/').pop() || '';
  if (!/\.gguf$/i.test(base) || /mmproj/i.test(base)) return '';
  const match = base.match(
    /(?:[-_.])((?:UD-)?(?:IQ\d+_[A-Z0-9]+|Q\d+_[A-Z0-9_]+|Q\d+_\d|BF16|F16|F32))\.gguf$/i
  );
  return match ? match[1] : '';
}

/**
 * Normalizza URI Hugging Face (`https://huggingface.co/...`, link `/tree/...?show_file_info=`, `/blob/...`, `/resolve/...`, `huggingface://...`)
 * nel formato `hf.co/owner/repo[:quant]` supportato da Ollama `/api/pull`.
 */
export function normalizePullModelUri(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';

  let hfBody: string | null = null;
  if (/^huggingface:\/\//i.test(trimmed)) {
    hfBody = trimmed.replace(/^huggingface:\/\//i, '').replace(/^\/+/, '');
  } else if (/^https?:\/\/(?:www\.)?huggingface\.co\//i.test(trimmed)) {
    hfBody = trimmed.replace(/^https?:\/\/(?:www\.)?huggingface\.co\//i, '').replace(/^\/+/, '');
  } else if (/^hf\.co\//i.test(trimmed)) {
    hfBody = trimmed.replace(/^hf\.co\//i, '').replace(/^\/+/, '');
  }

  if (hfBody === null) {
    return trimmed;
  }

  const qIdx = hfBody.indexOf('?');
  const pathPart = (qIdx >= 0 ? hfBody.slice(0, qIdx) : hfBody).replace(/\/+$/, '');
  const queryPart = qIdx >= 0 ? hfBody.slice(qIdx + 1) : '';
  const segments = pathPart.split('/').filter(Boolean);
  if (segments.length < 2) {
    return `hf.co/${pathPart}`;
  }

  const owner = segments[0];
  const rawRepo = segments[1];
  const colonIdx = rawRepo.indexOf(':');
  const repo = colonIdx >= 0 ? rawRepo.slice(0, colonIdx) : rawRepo;
  let quantTag = colonIdx >= 0 ? rawRepo.slice(colonIdx + 1).trim() : '';

  if (!quantTag && queryPart) {
    for (const pair of queryPart.split('&')) {
      const eqIdx = pair.indexOf('=');
      if (eqIdx > 0 && pair.slice(0, eqIdx).trim() === 'show_file_info') {
        try {
          const decoded = decodeURIComponent(pair.slice(eqIdx + 1).trim());
          quantTag = extractQuantHintFromGgufFilename(decoded);
        } catch {
          quantTag = extractQuantHintFromGgufFilename(pair.slice(eqIdx + 1).trim());
        }
        break;
      }
    }
  }

  if (!quantTag && segments.length >= 5 && (segments[2] === 'blob' || segments[2] === 'resolve')) {
    quantTag = extractQuantHintFromGgufFilename(segments.slice(4).join('/'));
  }

  return quantTag ? `hf.co/${owner}/${repo}:${quantTag}` : `hf.co/${owner}/${repo}`;
}


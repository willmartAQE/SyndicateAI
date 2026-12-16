export interface Redaction {
  type: string;
  count: number;
}

export interface RedactionResult {
  redacted: string;
  findings: Redaction[];
}

const PLACEHOLDER_RE =
  /your[-_ ]?(?:key|token|secret)|xxx+|placeholder|changeme|example|<[^>]+>|\$\{[^}]+\}|process\.env/i;

function isPlaceholderSecret(value: string): boolean {
  return PLACEHOLDER_RE.test(value);
}

function recordFinding(counts: Map<string, number>, type: string): void {
  counts.set(type, (counts.get(type) ?? 0) + 1);
}

/**
 * Redige in modo deterministico i valori reali di segreti e credenziali prima della
 * persistenza su memoria locale o dell'invio ai nodi P2P (zero chiamate LLM, zero lookbehind).
 */
export function redactSensitive(content: string): RedactionResult {
  if (!content) {
    return { redacted: content, findings: [] };
  }

  const counts = new Map<string, number>();
  let redacted = content;

  // 1. Blocchi PEM completi o intestazioni troncate
  redacted = redacted.replace(
    /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----(?:[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----)?/g,
    (match) => {
      if (isPlaceholderSecret(match)) return match;
      recordFinding(counts, 'pem_private_key');
      return '[REDACTED:pem_private_key]';
    }
  );

  // 2. Stringhe di connessione DB / broker con user:password@
  redacted = redacted.replace(
    /\b(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/([^\s'"@]+):([^\s'"@]+)@([^\s'"]+)/gi,
    (match, _user, pass) => {
      if (isPlaceholderSecret(String(pass || ''))) return match;
      recordFinding(counts, 'connection_string');
      return '[REDACTED:connection_string]';
    }
  );

  // 3. OpenAI / Anthropic style (sk-...)
  redacted = redacted.replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, (match) => {
    if (isPlaceholderSecret(match)) return match;
    recordFinding(counts, 'openai_key');
    return '[REDACTED:openai_key]';
  });

  // 4. GitHub PAT (classic & fine-grained)
  redacted = redacted.replace(
    /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    (match) => {
      if (isPlaceholderSecret(match)) return match;
      recordFinding(counts, 'github_token');
      return '[REDACTED:github_token]';
    }
  );

  // 5. Google API key (AIza...)
  redacted = redacted.replace(/\bAIza[A-Za-z0-9_-]{35}\b/g, (match) => {
    if (isPlaceholderSecret(match)) return match;
    recordFinding(counts, 'google_api_key');
    return '[REDACTED:google_api_key]';
  });

  // 6. AWS Access Key ID (AKIA...)
  redacted = redacted.replace(/\bAKIA[A-Z0-9]{16}\b/g, (match) => {
    if (isPlaceholderSecret(match)) return match;
    recordFinding(counts, 'aws_access_key');
    return '[REDACTED:aws_access_key]';
  });

  // 7. Segreti assegnati a literal string (>= 12 char), preservando nome variabile e virgolette
  redacted = redacted.replace(
    /(\b(?:api[_-]?key|secret|password|passwd|token|access[_-]?token)\s*[:=]\s*['"])([^'"\n\r]{12,})(['"])/gi,
    (match, prefix, secretValue, quote) => {
      const valStr = String(secretValue || '');
      if (valStr.startsWith('[REDACTED:') || isPlaceholderSecret(valStr)) {
        return match;
      }
      recordFinding(counts, 'assigned_secret');
      return `${prefix}[REDACTED:assigned_secret]${quote}`;
    }
  );

  const findings: Redaction[] = Array.from(counts.entries()).map(([type, count]) => ({
    type,
    count,
  }));

  return { redacted, findings };
}

export function formatRedactionNotice(findings: Redaction[]): string {
  if (!findings.length) return '';
  const total = findings.reduce((acc, f) => acc + f.count, 0);
  const summary = findings.map((f) => `${f.type}×${f.count}`).join(', ');
  return `🛡️ Redacted ${total} secret(s) (${summary})`;
}


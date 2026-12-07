import { fetchExternalLinks, searchExternalContext } from '../services/tauriBridge';
import { ExternalLinkContent, Language } from '../types';

const HTTP_URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

const OWNER_REPO_RE = /\b([a-zA-Z0-9][a-zA-Z0-9_.-]{1,38}\/[a-zA-Z0-9][a-zA-Z0-9_.-]{1,38})\b/g;

const CONTEXT_TRIGGER_RE =
  /\b(?:github|repo(?:sitory)?|tema|theme|stile|style|design\s+system)\b([^.\n]{0,90})/gi;

const KNOWN_API_MENTION_RE =
  /\b(twelvedata|twelve\s+data|alphavantage|alpha\s+vantage|polygon\.io|finnhub|yfinance|yahoo\s+finance|coingecko|coinmarketcap|binance|openweather|openweathermap|newsapi|spotify|tmdb|pokeapi|github\s+api)\b/gi;

const GENERIC_STOPWORDS = new Set([
  'the',
  'from',
  'with',
  'that',
  'this',
  'into',
  'repo',
  'repository',
  'github',
  'tema',
  'theme',
  'design',
  'system',
  'alla',
  'dalla',
  'dall',
  'dell',
  'della',
  'del',
  'dei',
  'sul',
  'sulla',
  'nel',
  'nella',
  'per',
  'con',
  'una',
  'uno',
  'mio',
  'mia',
  'tuo',
  'app',
  'web',
  'css',
  'html',
  'stile',
  'style',
  'come',
  'usare',
  'usa',
  'applica',
  'applicare',
  'questo',
  'quella',
  'quello',
  'anche',
  'solo',
  'fatto',
  'bene',
  'tutto',
  'tutti',
]);

function stripTrailingUrlPunctuation(raw: string): string {
  let clean = raw.trim();
  while (clean.length > 0 && /[.,;:!?'"\]]$/.test(clean)) {
    clean = clean.slice(0, -1);
  }
  while (clean.endsWith(')')) {
    const opens = (clean.match(/\(/g) || []).length;
    const closes = (clean.match(/\)/g) || []).length;
    if (closes > opens) {
      clean = clean.slice(0, -1);
    } else {
      break;
    }
  }
  return clean;
}

/**
 * Estrae fino a 4 URL HTTP/HTTPS unici da un prompt utente.
 */
export function extractExternalUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(HTTP_URL_RE) || [];
  const seen = new Set<string>();
  const urls: string[] = [];

  for (const raw of matches) {
    const cleaned = stripTrailingUrlPunctuation(raw);
    if (!cleaned || seen.has(cleaned)) continue;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      seen.add(cleaned);
      urls.push(cleaned);
      if (urls.length >= 4) break;
    } catch {
      // Ignora URL malformati
    }
  }

  return urls;
}

/**
 * Rileva menzioni implicite di API esterne, librerie o repository GitHub quando l'utente non ha incollato un URL esplicito.
 */
export function extractImplicitExternalQueries(text: string): {
  queries: string[];
  includeGithub: boolean;
} {
  if (!text) return { queries: [], includeGithub: false };
  const queries: string[] = [];
  let includeGithub = /\b(?:github|repo(?:sitory)?|tema|theme)\b/i.test(text);

  for (const m of text.matchAll(OWNER_REPO_RE)) {
    const slug = (m[1] || '').trim();
    if (!slug || /\.(?:html|css|js|ts|tsx|jsx|json|md|png|jpg)$/i.test(slug)) continue;
    if (slug.startsWith('src/') || slug.startsWith('relative/') || slug.startsWith('v1/')) {
      continue;
    }
    if (!queries.includes(slug)) {
      queries.push(slug);
      includeGithub = true;
    }
    if (queries.length >= 2) break;
  }

  if (queries.length === 0) {
    for (const m of text.matchAll(CONTEXT_TRIGGER_RE)) {
      const tail = (m[1] || '').trim();
      const tokens = tail.match(/[a-zA-Z0-9][a-zA-Z0-9_.-]{2,38}/g) || [];
      for (const tok of tokens) {
        const lowerTok = tok.toLowerCase();
        if (GENERIC_STOPWORDS.has(lowerTok) || /^\d+$/.test(lowerTok)) continue;
        if (!queries.includes(tok)) {
          queries.push(tok);
          includeGithub = true;
        }
        break;
      }
      if (queries.length >= 2) break;
    }
  }

  for (const m of text.matchAll(KNOWN_API_MENTION_RE)) {
    const provider = (m[1] || '').trim().replace(/\s+/g, '');
    if (!provider) continue;
    const extraHint = /\b(nasdaq|stock|azioni|titoli|quote|price|prezzi)\b/i.test(text)
      ? ' stocks endpoint json docs'
      : ' rest api endpoint docs';
    const q = `${provider}${extraHint}`;
    if (!queries.includes(q)) {
      queries.push(q);
    }
    if (queries.length >= 3) break;
  }

  return { queries: queries.slice(0, 3), includeGithub };
}

/**
 * Formatta un elenco di risultati esterni scaricati per il prompt dell'LLM.
 */
export function formatExternalLinksContextBlock(
  fetchedLinks: ExternalLinkContent[],
  language: Language
): string {
  if (fetchedLinks.length === 0) return '';

  const header =
    language === 'en'
      ? '=== EXTERNAL LINK / API / GITHUB CONTEXT (AUTOMATICALLY FETCHED) ==='
      : '=== CONTESTO LINK ESTERNI / API / GITHUB (LETTO AUTOMATICAMENTE) ===';

  const footer =
    language === 'en'
      ? 'Use ONLY verified endpoints, parameters, JSON fields, CSS tokens, or code from above. Never guess fake API routes or styles.'
      : 'Usa SOLO endpoint, parametri, campi JSON, token CSS o codice reale recuperati sopra. Non inventare rotte API o stili falsi.';

  const blocks = fetchedLinks.map((item, idx) => {
    if (!item.ok) {
      return language === 'en'
        ? `[Link ${idx + 1}] ${item.url}\nStatus: Failed to fetch (${item.error || 'unknown error'})`
        : `[Link ${idx + 1}] ${item.url}\nStato: Lettura non riuscita (${item.error || 'errore sconosciuto'})`;
    }
    return [
      `[Link ${idx + 1}] (${item.kind}) ${item.title}`,
      `URL: ${item.url}`,
      item.resolvedUrl !== item.url ? `Resolved: ${item.resolvedUrl}` : null,
      item.content,
    ]
      .filter(Boolean)
      .join('\n');
  });

  return `${header}\n${blocks.join('\n\n---\n\n')}\n\n${footer}`;
}

/**
 * Se il prompt contiene URL esterni o menzioni esplicite di API/repo GitHub,
 * scarica il contenuto reale (doc/API/CSS/repo) e lo appende al prompt per il modello.
 */
export async function enrichPromptWithExternalLinks(
  rawUserText: string,
  baseModelPrompt: string,
  language: Language
): Promise<{
  enrichedPrompt: string;
  fetchedLinks: ExternalLinkContent[];
}> {
  const urls = extractExternalUrls(rawUserText);
  const implicit =
    urls.length === 0
      ? extractImplicitExternalQueries(rawUserText)
      : { queries: [], includeGithub: false };

  if (urls.length === 0 && implicit.queries.length === 0) {
    return { enrichedPrompt: baseModelPrompt, fetchedLinks: [] };
  }

  let fetchedLinks: ExternalLinkContent[] = [];
  try {
    if (urls.length > 0) {
      fetchedLinks = await fetchExternalLinks(urls);
    } else if (implicit.queries.length > 0) {
      fetchedLinks = await searchExternalContext(implicit.queries, implicit.includeGithub);
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (urls.length > 0) {
      fetchedLinks = urls.map((url) => ({
        url,
        resolvedUrl: url,
        kind: 'error',
        title: url,
        content: '',
        truncated: false,
        ok: false,
        error: detail,
      }));
    }
  }

  const formatted = formatExternalLinksContextBlock(fetchedLinks, language);
  if (!formatted) {
    return { enrichedPrompt: baseModelPrompt, fetchedLinks: [] };
  }

  return {
    enrichedPrompt: `${baseModelPrompt}\n\n${formatted}`,
    fetchedLinks,
  };
}


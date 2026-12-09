import { fetchExternalLinks, searchExternalContext } from '../services/tauriBridge';
import { ExternalLinkContent, Language } from '../types';

const HTTP_URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

const OWNER_REPO_RE = /\b([a-zA-Z0-9][a-zA-Z0-9_.-]{1,38}\/[a-zA-Z0-9][a-zA-Z0-9_.-]{1,38})\b/g;

const CONTEXT_TRIGGER_RE =
  /\b(?:github|repo(?:sitory)?|tema|theme|stile|style|design\s+system)\b([^.\n]{0,90})/gi;

const KNOWN_API_MENTION_RE =
  /\b(twelvedata|twelve\s+data|alphavantage|alpha\s+vantage|polygon\.io|finnhub|yfinance|yahoo\s+finance|coingecko|coinmarketcap|binance|openweather|openweathermap|newsapi|spotify|tmdb|pokeapi|github\s+api)\b/gi;

const TOPIC_RESEARCH_RE =
  /\b(manuale|libro|ebook|guida|corso|scaletta|indice|tesi|saggio|documentazione|book|manual|guide|handbook|tutorial|curriculum)\s+(?:di|su|sul|sulla|sullo|sui|sugli|sulle|per|about|on|for|of)?\s*([^.\n!?;]{3,90})/gi;

const TOPIC_STOPWORDS = new Set([
  'un',
  'una',
  'uno',
  'il',
  'lo',
  'la',
  'i',
  'gli',
  'le',
  'di',
  'da',
  'del',
  'della',
  'dello',
  'dei',
  'degli',
  'delle',
  'su',
  'sul',
  'sulla',
  'sullo',
  'sui',
  'sugli',
  'sulle',
  'per',
  'con',
  'in',
  'the',
  'a',
  'an',
  'of',
  'on',
  'for',
  'about',
  'and',
  'to',
  'pdf',
  'markdown',
  'html',
  'capitolo',
  'capitoli',
  'chapter',
  'chapters',
  'completo',
  'completa',
  'complete',
  'struttura',
  'strutturare',
  'scrivere',
  'scrivi',
  'creare',
  'crea',
]);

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

  if (queries.length === 0) {
    for (const m of text.matchAll(TOPIC_RESEARCH_RE)) {
      const noun = (m[1] || '').trim().toLowerCase();
      const rawClause = (m[2] || '').split(
        /[,;]|\b(?:in\s+pdf|con\s+esempi|per\s+favore|please|e\s+struttura|ho\s+chiesto)\b/i
      )[0];
      const words = (rawClause.match(/[a-zA-ZÀ-ÿ0-9][a-zA-ZÀ-ÿ0-9_.-]{1,30}/g) || [])
        .filter((w) => !TOPIC_STOPWORDS.has(w.toLowerCase()) && !GENERIC_STOPWORDS.has(w.toLowerCase()))
        .slice(0, 5);
      if (words.length >= 1) {
        const topicPhrase = words.join(' ');
        const q = `${noun} ${topicPhrase}`.trim();
        if (!queries.includes(q)) {
          queries.push(q);
        }
        if (words.length >= 2 && !queries.includes(`${topicPhrase} guida`) && queries.length < 2) {
          queries.push(topicPhrase);
        }
      }
      if (queries.length >= 2) break;
    }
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
      ? '=== EXTERNAL WEB / DOCS / GITHUB CONTEXT (AUTOMATICALLY FETCHED) ==='
      : '=== CONTESTO WEB / DOCUMENTAZIONE / GITHUB (LETTO AUTOMATICAMENTE) ===';

  const footer =
    language === 'en'
      ? 'Use verified facts, URLs, endpoints, JSON fields, or specifications from above when relevant. Never invent fake API routes or outdated copyright dates.'
      : 'Usa fatti, riferimenti, endpoint, campi JSON o specifiche reali recuperati sopra quando pertinenti. Non inventare rotte API false o date obsolete.';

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
      item.indexedChunks && item.indexedChunks > 0
        ? `Indexed: ${Math.max(1, Math.round((item.totalBytes || item.content.length) / 1024))} KB in ${item.indexedChunks} chunks (queryable via <<<SYND_CTX_SEARCH query="..." />>>)`
        : null,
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
export function buildExternalLinksWarningMessage(
  fetchedLinks: ExternalLinkContent[],
  language: Language
): string | null {
  const failed = fetchedLinks.filter((item) => !item.ok);
  if (failed.length === 0) return null;

  const lines = failed.map((item) => {
    const reason = item.error || (language === 'en' ? 'fetch failed' : 'errore lettura');
    return language === 'en'
      ? `⚠ Could not fetch ${item.url}: ${reason}. Proceeding without this context.`
      : `⚠ Impossibile leggere ${item.url}: ${reason}. Procedo senza questo contesto.`;
  });
  return lines.join('\n');
}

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


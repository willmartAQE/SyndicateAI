import { fetchExternalLinks, searchExternalContext } from '../services/tauriBridge';
import { ExternalLinkContent, Language } from '../types';

const HTTP_URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
// Domini web espliciti senza schema (es. tacendo.it, takengo.it, www.example.com/docs).
// Esclude intenzionalmente estensioni sorgente (.js, .ts, .rs, .py, .md, .json, .html, .css, .sh)
// per non scambiare nomi di file locali o framework (node.js, main.rs) per URL da scaricare.
const BARE_WEB_DOMAIN_RE =
  /\b(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:com|org|net|io|it|eu|ai|dev|app|co|me|info|biz|tv|gg|edu|gov|de|fr|es|uk|ch|nl|cloud|tech|online|site|store|shop)(?:\/[^\s<>"'`]*)?/gi;

const OWNER_REPO_RE = /\b([a-zA-Z0-9][a-zA-Z0-9_.-]{1,38}\/[a-zA-Z0-9][a-zA-Z0-9_.-]{1,38})\b/g;

const CONTEXT_TRIGGER_RE =
  /\b(?:github|repo(?:sitory)?|tema|theme|stile|style|design\s+system)\b([^.\n]{0,90})/gi;

const KNOWN_API_MENTION_RE =
  /\b(twelvedata|twelve\s+data|alphavantage|alpha\s+vantage|polygon\.io|finnhub|yfinance|yahoo\s+finance|coingecko|coinmarketcap|binance|openweather|openweathermap|newsapi|spotify|tmdb|pokeapi|github\s+api)\b/gi;

const TOPIC_RESEARCH_RE =
  /\b(manuale|libro|ebook|guida|corso|scaletta|indice|tesi|saggio|documentazione|book|manual|guide|handbook|tutorial|curriculum)\s+(?:di|su|sul|sulla|sullo|sui|sugli|sulle|per|about|on|for|of)?\s*([^.\n!?;]{3,90})/gi;

const EXPLICIT_WEB_SEARCH_RE =
  /\b(?:cerca|ricerca|trova|search|look\s+up|find)\b\s+(?:(?:su|sul|sulla|sullo|in|on|the)\s+)*(?:il\s+)?(?:web|internet|online|rete|github)\b(?:\s+(?:per|di|for|about|su))?\s*[:,-]?\s*(.{3,180})/i;

const EXPLICIT_WEB_SEARCH_SUFFIX_RE =
  /\b(?:cerca|ricerca|trova|search|look\s+up|find)\b\s+(?:for\s+)?(.{3,180}?)\s+(?:online|on\s+the\s+web|on\s+github)\b/i;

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
 * Estrae fino a 4 URL HTTP/HTTPS unici da un prompt utente (inclusi domini web espliciti senza schema come takengo.it).
 */
export function extractExternalUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(HTTP_URL_RE) || [];
  const seen = new Set<string>();
  const urls: string[] = [];

  const pushValidUrl = (candidate: string) => {
    if (!candidate || seen.has(candidate) || urls.length >= 4) return;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      const canonical = parsed.toString().replace(/\/$/, '') === candidate ? candidate : candidate;
      const dedupeKey = `${parsed.hostname.toLowerCase().replace(/^www\./, '')}${parsed.pathname}${parsed.search}`;
      if (seen.has(canonical) || seen.has(dedupeKey)) return;
      seen.add(canonical);
      seen.add(dedupeKey);
      urls.push(candidate);
    } catch {
      // Ignora URL malformati
    }
  };

  for (const raw of matches) {
    const cleaned = stripTrailingUrlPunctuation(raw);
    pushValidUrl(cleaned);
  }

  if (urls.length < 4) {
    // Maschera URL gia dotati di schema e indirizzi email per estrarre solo domini web nudi affidabili.
    const masked = text
      .replace(HTTP_URL_RE, (m) => ' '.repeat(m.length))
      .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, (m) => ' '.repeat(m.length));
    const bareRe = new RegExp(BARE_WEB_DOMAIN_RE.source, 'gi');
    let m: RegExpExecArray | null;
    while ((m = bareRe.exec(masked)) !== null) {
      const idx = m.index;
      if (idx > 0) {
        const prevChar = masked[idx - 1];
        if (prevChar === '/' || prevChar === ':' || prevChar === '@' || prevChar === '.' || prevChar === '_') {
          continue;
        }
      }
      const cleaned = stripTrailingUrlPunctuation(m[0]);
      if (!cleaned) continue;
      pushValidUrl(`https://${cleaned}`);
      if (urls.length >= 4) break;
    }
  }

  return urls;
}

/**
 * Rileva richieste di ricerca web esplicite e menzioni implicite di API, librerie o repository GitHub.
 */
export function extractImplicitExternalQueries(text: string): {
  queries: string[];
  includeGithub: boolean;
} {
  if (!text) return { queries: [], includeGithub: false };
  const queries: string[] = [];
  let includeGithub = /\b(?:github|repo(?:sitory)?|tema|theme)\b/i.test(text);
  const explicitSearch =
    text.match(EXPLICIT_WEB_SEARCH_RE) || text.match(EXPLICIT_WEB_SEARCH_SUFFIX_RE);
  const explicitQuery = explicitSearch?.[1]?.trim().replace(/[\s.!?;:,]+$/, '');
  if (explicitQuery && explicitQuery.length >= 3) {
    return {
      queries: [explicitQuery],
      includeGithub: /\bgithub\b/i.test(text),
    };
  }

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

  const baseFooter =
    language === 'en'
      ? 'Use verified facts, URLs, endpoints, JSON fields, or specifications from above when relevant. Never invent fake API routes or outdated copyright dates.'
      : 'Usa fatti, riferimenti, endpoint, campi JSON o specifiche reali recuperati sopra quando pertinenti. Non inventare rotte API false o date obsolete.';

  const hasFailedOrSparse = fetchedLinks.some(
    (item) => !item.ok || !item.content || item.content.trim().length < 40
  );
  const footer = hasFailedOrSparse
    ? language === 'en'
      ? `${baseFooter}\nMANDATORY ANTI-HALLUCINATION RULE: For any link above that failed, is unreachable, or lacks text, state explicitly that you could not verify or read it (citing the reason). NEVER invent, guess, or fabricate what the site is about.`
      : `${baseFooter}\nREGOLA OBBLIGATORIA ANTI-ALLUCINAZIONE: Per qualunque link sopra fallito, irraggiungibile o privo di testo utile, dichiara esplicitamente di non aver potuto verificarlo o leggerlo (indicando il motivo). NON inventare, supporre o fabbricare MAI cosa faccia il sito.`
    : baseFooter;

  const blocks = fetchedLinks.map((item, idx) => {
    if (!item.ok) {
      return language === 'en'
        ? `[Link ${idx + 1}] ${item.url}\nStatus: Failed to fetch (${item.error || 'unknown error'})`
        : `[Link ${idx + 1}] ${item.url}\nStato: Lettura non riuscita (${item.error || 'errore sconosciuto'})`;
    }
    const bodyContent =
      item.content && item.content.trim().length > 0
        ? item.content
        : language === 'en'
          ? '[Page reached, but static HTML contained no extractable body text or metadata (likely JS-only SPA).]'
          : '[Pagina raggiunta, ma HTML statico privo di testo o metadati estraibili (probabile SPA solo JS).]';
    return [
      `[Link ${idx + 1}] (${item.kind}) ${item.title}`,
      `URL: ${item.url}`,
      item.resolvedUrl !== item.url ? `Resolved: ${item.resolvedUrl}` : null,
      item.indexedChunks && item.indexedChunks > 0
        ? `Indexed: ${Math.max(1, Math.round((item.totalBytes || item.content.length) / 1024))} KB in ${item.indexedChunks} chunks (queryable via <<<SYND_CTX_SEARCH query="..." />>>)`
        : null,
      bodyContent,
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

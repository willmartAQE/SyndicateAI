import { fetchExternalLinks } from '../services/tauriBridge';
import { ExternalLinkContent, Language } from '../types';

const HTTP_URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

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
 * Se il prompt contiene URL esterni (inclusi repo/file GitHub), scarica il contenuto leggibile
 * e lo appende al prompt inviato al modello senza sporcare il messaggio mostrato in chat.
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
  if (urls.length === 0) {
    return { enrichedPrompt: baseModelPrompt, fetchedLinks: [] };
  }

  let fetchedLinks: ExternalLinkContent[] = [];
  try {
    fetchedLinks = await fetchExternalLinks(urls);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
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

  if (fetchedLinks.length === 0) {
    return { enrichedPrompt: baseModelPrompt, fetchedLinks: [] };
  }

  const header =
    language === 'en'
      ? '=== EXTERNAL LINK / GITHUB CONTEXT (AUTOMATICALLY FETCHED) ==='
      : '=== CONTESTO LINK ESTERNI / GITHUB (LETTO AUTOMATICAMENTE) ===';

  const footer =
    language === 'en'
      ? 'Use ONLY the real information/code fetched above when integrating or summarizing those links.'
      : 'Usa SOLO le informazioni e il codice reale recuperati sopra quando integri o interpreti questi link.';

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

  return {
    enrichedPrompt: `${baseModelPrompt}\n\n${header}\n${blocks.join('\n\n---\n\n')}\n\n${footer}`,
    fetchedLinks,
  };
}


import { Language } from '../types';

const CODE_ACTION_RE =
  /\b(?:crea(?:re|mi)?|scrivi(?:ere|mi)?|genera(?:re|mi)?|implementa(?:re|mi)?|aggiungi(?:ere|mi)?|modifica(?:re|mi)?|correggi(?:ere|mi)?|riscrivi(?:ere|mi)?|costruisci|sviluppa(?:re|mi)?|famm[ei]|prepara(?:mi)?|realizza(?:mi)?|damm[ei]|ottimizza(?:re)?|debug(?:ga|gare)?|refactor(?:ing|a)?|write|create|generate|implement|add|modify|change|fix|rewrite|build|develop|make|optimize)\b/i;

const CODE_ARTIFACT_RE =
  /\b(?:codice|code|funzion[ei]|function|method|metod[oi]|class(?:e|i|es)?|modulo|module|script|snippet|componente|component|query|regex|endpoint|route|hook|unit test|test unitari|programma|program|web page|pagina web|pagina|page|app|form|tabella|table|widget|bot|server|client|api|html|css|sql|python|rust|typescript|javascript|react)\b/i;

const PURE_GREETING_RE =
  /^(?:ciao|salve|hey|ehi|hello|hi|buongiorno|buonasera|buon\s+pomeriggio|good\s+(?:morning|afternoon|evening)|come\s+(?:stai|va)|how\s+are\s+you|grazie|thanks|thank\s+you)(?:\s+(?:syndai|syndicate(?:\s+ai)?|amico|bro|ragazzi|a\s+tutti))?[\s!.,?]*$/i;

/**
 * Restituisce true quando il prompt chiede esplicitamente di creare o modificare codice/artefatti tecnici.
 */
export function isExplicitCodeGenerationRequest(prompt: string): boolean {
  return CODE_ACTION_RE.test(prompt) && CODE_ARTIFACT_RE.test(prompt);
}

/**
 * Restituisce true per brevi saluti/ringraziamenti conversazionali privi di contesto tecnico.
 */
export function isPureGreetingPrompt(prompt: string): boolean {
  const clean = prompt.trim();
  return clean.length > 0 && clean.length <= 64 && PURE_GREETING_RE.test(clean);
}

/**
 * Genera la regola di risposta conversazionale quando il pre-router non rileva richieste di codice.
 */
export function buildChatResponsePolicy(language: Language): string {
  return language === 'en'
    ? 'Chat response rule: answer greetings, questions, and explanations directly in natural language. Do not generate code, code blocks, snippets, or filenames unless the user explicitly asks you to create or modify code.'
    : "Regola per la risposta in chat: rispondi a saluti, domande e richieste di spiegazione direttamente in linguaggio naturale. Non generare codice, blocchi di codice, snippet o nomi di file, a meno che l'utente chieda esplicitamente di creare o modificare codice.";
}

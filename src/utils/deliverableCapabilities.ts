import type { ArtifactCheck, DeliverableKind } from '../types';

/**
 * Capacità per tipo di deliverable.
 *
 * Punto chiave del redesign: la guidance e la verifica NON dipendono da regex
 * sull'input dell'utente, ma dal `kind` DICHIARATO dal modello nel Task Profile.
 * Aggiungere un nuovo tipo di task = aggiungere una entry dati qui.
 */
export interface Capability {
  kind: DeliverableKind;
  label: string;
  /** Istruzioni specifiche della capacità, iniettate nel prompt SOLO se il modello sceglie questo kind. */
  scaffoldHints: string;
  verification: {
    commands: string[];
    artifactChecks: ArtifactCheck[];
  };
}

const ALL_DELIVERABLE_KINDS: DeliverableKind[] = [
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
];

function genericHints(label: string): string {
  return [
    `Deliverable di tipo "${label}".`,
    '- Consegna file completi e funzionanti, senza segnaposto o stub.',
    '- Mantieni coerenza tra i file (nomi, import, riferimenti) e verifica che il risultato finale sia apribile/usabile.',
  ].join('\n');
}

export const DELIVERABLE_CAPABILITIES: Record<DeliverableKind, Capability> = {
  web_app: {
    kind: 'web_app',
    label: 'Sito web / app',
    scaffoldHints: [
      'Deliverable: sito web / applicazione frontend.',
      '- Scegli tu lo stack più adatto (HTML/CSS/JS statico, oppure un framework già disponibile nell\'ambiente). In assenza di vincoli preferisci la soluzione più semplice che soddisfi il requisito.',
      '- Coerenza end-to-end: ogni id/classe DOM referenziato esiste, ogni asset è linkato, nessun canvas vuoto senza disegno reale.',
      '- Se il progetto ha un backend/route API, allinea i contratti client↔server (path, payload, metodi).',
      '- Nessun segnaposto vuoto nelle sezioni UI: ogni tab/pannello deve avere contenuto reale.',
      '- Se serve un avvio, fornisci un comando chiaro e verifica che l\'app si avvii.',
    ].join('\n'),
    verification: { commands: [], artifactChecks: [] },
  },
  book_pdf: {
    kind: 'book_pdf',
    label: 'Libro / documento PDF',
    scaffoldHints: [
      'Deliverable: libro/documento multi-capitolo esportato in un unico PDF.',
      '- Scopri i capitoli come file Markdown ordinati (es. chapters/01_*.md, 02_*.md, …); non inventare percorsi non coerenti.',
      '- Il PDF finale deve includere una pagina di indice/sommario iniziale.',
      '- Produci un unico artefatto finale (es. book.pdf) e uno script di build riproducibile (es. build_pdf.py) se il PDF non è prodotto direttamente.',
      '- Contenuto sostanziale per capitolo: niente sezioni segnaposto.',
    ].join('\n'),
    verification: {
      commands: ['python3 build_pdf.py'],
      artifactChecks: [{ path: 'book.pdf', minBytes: 5000, headerMagic: '%PDF' }],
    },
  },
  document: {
    kind: 'document',
    label: 'Documento / manuale',
    scaffoldHints: [
      'Deliverable: documento testuale (Markdown o simile).',
      '- Struttura chiara: titolo, sezioni, sottosezioni.',
      '- Contenuto reale e completo, con esempi concreti; niente placeholder.',
      '- Usa l\'anno corrente nei riferimenti temporali.',
    ].join('\n'),
    verification: { commands: [], artifactChecks: [] },
  },
  spreadsheet: {
    kind: 'spreadsheet',
    label: 'Foglio di calcolo / dati',
    scaffoldHints: [
      'Deliverable: foglio di calcolo (xlsx/csv) o analisi dati.',
      '- Scegli la libreria disponibile nell\'ambiente (es. pandas + openpyxl) o un CSV puro se non serve formattazione.',
      '- Definisci intestazioni, tipi di colonna e formule/aggregazioni corrette; verifica che il file risultante sia apribile.',
    ].join('\n'),
    verification: { commands: [], artifactChecks: [] },
  },
  presentation: {
    kind: 'presentation',
    label: 'Presentazione / slide',
    scaffoldHints: [
      'Deliverable: presentazione a slide.',
      '- Struttura per slide con titolo e contenuto; copri il tema in modo completo ma sintetico.',
      '- Verifica che il file finale sia apribile.',
    ].join('\n'),
    verification: { commands: [], artifactChecks: [] },
  },
  dataset: {
    kind: 'dataset',
    label: 'Dataset / pipeline dati',
    scaffoldHints: [
      'Deliverable: dataset o pipeline di dati.',
      '- Definisci schema/colonne e formato di output (csv/json/parquet) coerenti con l\'uso previsto.',
      '- Documenta come rigenerare il dataset.',
    ].join('\n'),
    verification: { commands: [], artifactChecks: [] },
  },
  image: {
    kind: 'image',
    label: 'Immagine / asset grafico',
    scaffoldHints: [
      'Deliverable: asset grafico.',
      '- Produci il file immagine nel formato richiesto e verifica che sia generato e non vuoto.',
    ].join('\n'),
    verification: { commands: [], artifactChecks: [] },
  },
  cli: {
    kind: 'cli',
    label: 'Strumento CLI',
    scaffoldHints: [
      'Deliverable: strumento a riga di comando.',
      '- Implementa parsing argomenti, help e gestione errori.',
      '- Verifica che il comando principale si esegua senza errori.',
    ].join('\n'),
    verification: { commands: [], artifactChecks: [] },
  },
  library: {
    kind: 'library',
    label: 'Libreria / pacchetto',
    scaffoldHints: [
      'Deliverable: libreria riusabile.',
      '- API pubblica chiara, tipi/esportazioni coerenti, test o esempio d\'uso.',
    ].join('\n'),
    verification: { commands: [], artifactChecks: [] },
  },
  source_code: {
    kind: 'source_code',
    label: 'Codice (repo esistente)',
    scaffoldHints: [
      'Deliverable: modifica/aggiunta di codice nel repo esistente.',
      '- Rispetta le convenzioni del progetto; usa patch chirurgiche sui file esistenti.',
      '- Verifica che la build/test del progetto resti verde.',
    ].join('\n'),
    verification: { commands: [], artifactChecks: [] },
  },
  mixed: {
    kind: 'mixed',
    label: 'Deliverable multipli',
    scaffoldHints: genericHints('deliverable multipli'),
    verification: { commands: [], artifactChecks: [] },
  },
  other: {
    kind: 'other',
    label: 'Altro',
    scaffoldHints: genericHints('altro'),
    verification: { commands: [], artifactChecks: [] },
  },
};

/** Coerce una stringa arbitraria (output del modello) in un DeliverableKind valido. */
export function normalizeDeliverableKind(raw: unknown): DeliverableKind {
  if (typeof raw !== 'string') return 'other';
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return (ALL_DELIVERABLE_KINDS as string[]).includes(normalized)
    ? (normalized as DeliverableKind)
    : 'other';
}

export function getCapability(kind: DeliverableKind): Capability {
  return DELIVERABLE_CAPABILITIES[kind] ?? DELIVERABLE_CAPABILITIES.other;
}

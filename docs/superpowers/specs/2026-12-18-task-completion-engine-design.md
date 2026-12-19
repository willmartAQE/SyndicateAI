# Design Spec — Task Completion Engine (da "classify-and-template" a "discovery-and-plan")

**Data:** 2026-12-18
**Scope:** Riprogettazione del cervello di comprensione/pianificazione del task in Agent Mode, per renderlo capace di completare *qualsiasi* tipo di deliverable (codice, sito, libro/PDF, foglio di calcolo, slide, dataset, …) senza che l'utente debba dichiarare l'ambiente o lo stack.
**Deliverable prioritari (prima release):** Siti web / app (già presenti) e Documenti / libri / PDF.
**Stato:** Pronto per approvazione.

---

## 1. Obiettivo e Motivazione

### 1.1 Sintomo
L'agente completа i task in modo percepito come "mock": funziona bene solo per le forme che riconosce (sito web "greenfield", libro/PDF, pochi stack espliciti), e fuori da quelle degrada in output generico con bias web. L'utente deve specificare l'ambiente ("fallo in Python", "usa React", …) — cosa che un agente vero non dovrebbe richiedere.

### 1.2 Causa radice (verificata sul codice)
L'intelligenza del sistema **non è nel ragionamento del modello**, ma in tre meccanismi hardcoded:

1. **Tassonomia chiusa a 5 categorie** — `TaskCategory = 'book_document' | 'coding' | 'analysis' | 'conversation' | 'greeting'` (`src/utils/preRouter.ts:23`). Solo `coding` e `book_document` hanno una pipeline reale; ogni altro deliverable non ha rappresentazione.
2. **Classificazione a regex** — `isBookPdfAssemblyRequest`, `isGreenfieldWebAppRequest`, `detectRequestedTechStack`, `WEB_UI_INTENT_RE`, `DOC_BOOK_INTENT_RE`, `BOOK_OR_PROSE_INTENT_RE` decidono tutto via keyword IT/EN. Il *tipo* di task è un **input** indovinato, non un **output** del ragionamento.
3. **Iniezione di template + overwrite del piano** — `buildAgentPlanPrompt` (`src/utils/agentPrompt.ts:529`) inietta liste di file pre-autorate (`index.html`/`styles.css`/`app.js`, `chapters/01_intro.md`, `build_pdf.py`) e un blocco di regole architetturali hardcoded (`agentPrompt.ts:603-638`); `enforceGreenfieldWebAppPlan` / `enforceBookPdfAssemblyPlan` (`src/utils/agentActions.ts:35,67`) **riscrivono** il piano dell'LLM con scaffold fissi quando la regex matcha. Il modello riempie una scatola già decisa.

Corollario: `AGENT_PLAN_JSON_SCHEMA` (`src/utils/structuredSchemas.ts:1`) espone solo `explanation/files/commands/commitMessage`. Non può rappresentare **tipo di deliverable, toolchain, dipendenze, criteri di successo** → l'ambiente lo decide la regex, non l'agente.

### 1.3 Obiettivo
Spostare la comprensione/pianificazione dal livello regex/template al livello **ragionamento del modello guidato da fatti + capacità**, mantenendo i vantaggi attuali (offline, zero-token guard, RAG, verifica, economia SYND). In particolare:

- L'agente **sonda l'ambiente** (fatti, non indovinelli) e **dichiara** esso stesso deliverable, toolchain e passi.
- Il "tipo" di task è una **conseguenza** della pianificazione, non un bucket assegnato a monte.
- Gli `enforce…` che sovrascrivono il piano vengono **eliminati** e sostituiti da **validazione**.
- Nuovi tipi di deliverable si aggiungono **come dati** (registry di capacità), non come rami di codice.

### 1.4 Non-obiettivi (per questa iterazione)
- Nessun cambiamento al modello locale/Ollama, alla rete P2P o al sistema SYND.
- Nessuna nuova UI dedicata: si riusa la 3-panel workspace e il flusso diff accept/reject.
- Il pre-router veloce `<0.1ms` **resta** per il *routing* (velocità/modello/RAG/bench) — smette solo di fare da "cervello del task".
- Niente esecuzione headless: conferma utente invariata.

---

## 2. Architettura Target e Flusso Dati

Paradigma: **discovery-first** (come un agente reale). Cinque strati.

```
Richiesta utente
  │
  ├─► A. INTAKE & ENVIRONMENT PROBE  (deterministico, economico, NESSUN guess del tipo)
  │     • runtimes disponibili (già in `Available runtimes:` via extractRuntimesLine)
  │     • stato progetto: vuoto/ esistente, file "meaningful", manifest presenti, artefatti già esistenti
  │     • OS, allegati, @mentions, URL esterni
  │     output: EnvironmentProbe  →  entra nel prompt come FATTI
  │
  ├─► B. TASK PROFILE (autoriale del MODELLO — il "cervello")
  │     L'LLM produce UN TaskProfile JSON (schema esteso, sez. 3.2):
  │       goal · deliverable{kind,primaryArtifact,format} · strategy{approach,toolchain,rationale}
  │       environment{runtimes,packages,installRequired,fallback} · plan[step]
  │       successCriteria[] · unknowns[] · commitMessage
  │     Qui Syndicate DECIDE e DICHIARA l'ambiente.
  │
  ├─► C. CAPABILITY RESOLVER (registry DI DATI, non if/else)
  │     In base al `deliverable.kind` DICHIARATO dal modello, inietta:
  │       - scaffoldHints (guidance specifica della capacità)
  │       - verification (comandi + artifactChecks)
  │     Nessuna regex sull'input utente influenza i file: solo il kind scelto dal modello.
  │
  ├─► D. EXECUTION LOOP (invariato nei meccanismi, generalizzato nel contenuto)
  │     buildAgentExecutionPrompt usa la guidance del kind dichiarato; tool <<<SYND_*>>> invariati
  │
  └─► E. VERIFICATION LOOP (guidato dai successCriteria, non da regex sui file-type)
        - validazione del piano contro il profile (sostituisce gli enforce)
        - deep review che audita contro successCriteria[]
        - ArtifactChecks eseguibili (es. `python3 build_pdf.py` → book.pdf esiste, > soglia byte, header %PDF)
        - auto-correzione mirata (già esistente: feedback errori terminale + static review)
```

### 2.1 Cosa cambia concretamente rispetto a oggi

| Oggi | Target |
| --- | --- |
| Regex decide `TaskCategory` (5 valori) | Modello dichiara `deliverable.kind` (enum esteso) |
| `buildAgentPlanPrompt` inietta liste file fisse | Prompt chiede un `TaskProfile`; nessuna lista fissa |
| `enforceGreenfieldWebAppPlan`/`enforceBookPdfAssemblyPlan` riscrivono il piano | `validatePlanAgainstProfile` valida e **non inietta** |
| Schema piano: `files/commands` | Schema profile: + `deliverable/strategy/environment/successCriteria` |
| Verifica per file-type (HTML/PDF/…) | Verifica per `successCriteria` + `ArtifactCheck` |
| Nuovo tipo di task = nuovo ramo di codice | Nuovo tipo = nuova entry dati nel registry |

---

## 3. Decisioni Chiave e Specifiche

### 3.1 Enum `DeliverableKind` (estensibile)
```ts
export type DeliverableKind =
  | 'source_code'      // modifica/creazione di codice nel repo esistente
  | 'web_app'          // sito/app/UI (priorità 1)
  | 'document'         // documento di testo / Markdown / manuale
  | 'book_pdf'         // libro multi-capitolo → PDF (priorità 2)
  | 'spreadsheet'      // xlsx/csv + analisi dati
  | 'presentation'     // slide / pptx
  | 'dataset'          // dati strutturati / pipeline
  | 'image'            // asset grafico
  | 'cli'              // strumento a riga di comando
  | 'library'          // libreria riusabile
  | 'mixed'            // più deliverable (es. web app + dataset)
  | 'other';
```
Il modello sceglie liberamente; il resolver usa il valore solo per iniettare guidance/verifica. Valori non mappati → `other` (degrado graceful, nessun blocco).

### 3.2 Nuovo schema `TASK_PROFILE_JSON_SCHEMA`
Aggiunto in `src/utils/structuredSchemas.ts` accanto agli esistenti (manteniamo `FOREMAN_BLUEPRINT_JSON_SCHEMA`):

```jsonc
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "goal": { "type": "string" },
    "deliverable": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "kind": { "type": "string", "enum": [ /* DeliverableKind */ ] },
        "primaryArtifact": { "type": "string" },
        "format": { "type": "string" },
        "description": { "type": "string" }
      },
      "required": ["kind", "primaryArtifact", "format", "description"]
    },
    "strategy": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "approach": { "type": "string" },
        "toolchain": { "type": "array", "items": { "type": "string" } },
        "rationale": { "type": "string" }
      },
      "required": ["approach", "toolchain", "rationale"]
    },
    "environment": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "runtimes": { "type": "array", "items": { "type": "string" } },
        "packages": { "type": "array", "items": { "type": "string" } },
        "installRequired": { "type": "boolean" },
        "fallbackPlan": { "type": "string" }
      },
      "required": ["runtimes", "packages", "installRequired", "fallbackPlan"]
    },
    "plan": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false,
        "properties": {
          "id": { "type": "string" },
          "step": { "type": "string" },
          "files": { "type": "array", "items": {
            "type": "object", "additionalProperties": false,
            "properties": {
              "path": { "type": "string" },
              "action": { "type": "string", "enum": ["create","modify","delete","reference"] },
              "summary": { "type": "string" }
            }, "required": ["path","action","summary"] } },
          "commands": { "type": "array", "items": { "type": "string" } },
          "dependsOn": { "type": "array", "items": { "type": "string" } },
          "verify": { "type": "string" }
        },
        "required": ["id","step","files","commands","dependsOn","verify"]
      }
    },
    "successCriteria": { "type": "array", "items": { "type": "string" } },
    "unknowns": { "type": "array", "items": { "type": "string" } },
    "commitMessage": { "type": "string" }
  },
  "required": ["goal","deliverable","strategy","environment","plan","successCriteria","commitMessage"]
}
```

**Adapter di compatibilità:** una funzione `profileToLegacyPlan(profile): AgentActionPlan` appiattisce `plan[].files` e `plan[].commands` in `{ files, commands, commitMessage, explanation }`. Così il resto del pipeline (che consuma `AgentActionPlan`) resta quasi intatto nella prima fase.

### 3.3 Capability Registry (dati, non codice)
Nuovo modulo `src/utils/deliverableCapabilities.ts`:

```ts
export interface ArtifactCheck {
  path: string;                 // es. "book.pdf"
  minBytes?: number;
  headerMagic?: string;         // es. "%PDF"
  mustContain?: string[];       // es. ["Table of Contents"]
}
export interface Capability {
  kind: DeliverableKind;
  scaffoldHints: string;                        // guidance iniettata SOLO se il modello sceglie questo kind
  verification: { commands: string[]; artifactChecks: ArtifactCheck[] };
}
export const DELIVERABLE_CAPABILITIES: Record<DeliverableKind, Capability>;
```

Entry per la POC (priorità richieste):
- `web_app`: hint su coerenza DOM/route/asset (riusa la sostanza del blocco oggi hardcoded in `agentPrompt.ts:603-638`, ma **come testo di capacità**, iniettato solo quando il modello ha dichiarato `web_app`).
- `book_pdf`: hint su scoperta capitoli `.md`, ordinamento naturale, TOC iniziale, output unico `book.pdf`; `artifactChecks: [{ path: "book.pdf", minBytes: 5000, headerMagic: "%PDF" }]`; `commands: ["python3 build_pdf.py"]`.
- `document`: hint su profondità/struttura Markdown, real-world examples, anno corrente.

I placeholder di `source_code`, `spreadsheet`, ecc. possono partire minimi (`scaffoldHints` generico + nessuna artifactCheck) e crescere.

### 3.4 Demozione delle regex da "giudici" a "indizi deboli"
- `isBookPdfAssemblyRequest`, `isGreenfieldWebAppRequest`, `detectRequestedTechStack`, `needsServerBackend`, `WEB_UI_INTENT_RE`, `DOC_BOOK_INTENT_RE` **restano** ma cambiano ruolo: possono essere passati al modello come **prior debole** ("segnale utente: sembra una richiesta web/PDF, ma decidi tu"), **mai** come override del piano.
- `enforceGreenfieldWebAppPlan` e `enforceBookPdfAssemblyPlan` **vengono rimossi** (o degradati a no-op + deprecati) e il loro posto è preso da `validatePlanAgainstProfile`.

### 3.5 Verifica guidata dai criteri
- `validatePlanAgainstProfile(profile, projectPaths)` — controlli **di coerenza interni**: path non duplicati, niente `.git`, entrypoint coerente con `deliverable.kind`, comandi non git. **Non aggiunge mai file.**
- `buildAgentDeepReviewPrompt` viene generalizzato: l'audit usa `successCriteria[]` del profile invece dei rami `isDocTask`. Il verdetto `LGTM_VERIFIED` resta.
- Esecuzione degli `ArtifactCheck` dopo l'execution: riusa il canale comandi/terminale già esistente; un check fallito rientra come `previousError` nel loop di auto-correzione.

### 3.6 Pre-router: solo routing
`evaluatePromptRoute` continua a produrre i budget utili (`ragBudget`, `recommendedNumCtx/MaxTokens/MaxPasses/MaxAuditCycles`, `preferredModelTier`, `allowSwarmDecomposition`, `allowAutoExecution`) e il semaforo read-only/destructive. **Rimuovere l'uso di `taskCategory` come driver di contenuto**: al suo posto il `DeliverableKind` dichiarato dal modello guida sampling/guidance. Il sampling (`resolveTaskSamplingProfile`) viene esteso: se il profile dichiara `book_pdf`/`spreadsheet`, applica il profilo `coding`-like a bassa temperatura (come già oggi per il PDF via `isBookPdfAssemblyRequest`, `preRouter.ts:403`).

---

## 4. Interfacce e File Coinvolti

### 4.1 Nuovi file
- **`src/utils/taskProfile.ts`** (nuovo):
  - `buildTaskProfilePrompt(input): string` — prompt che chiede **solo** il `TaskProfile` (goal-first, con `EnvironmentProbe` come fatti e i segnali deboli come hint).
  - `parseTaskProfile(raw, fallbackContext): TaskProfile` — parse difensivo + fallback (riusa lo stile di `parseAgentPlanResponse`).
  - `profileToLegacyPlan(profile): AgentActionPlan` — adapter di compatibilità.
  - `validatePlanAgainstProfile(profile, projectPaths): { ok: boolean; issues: string[] }`.
- **`src/utils/deliverableCapabilities.ts`** (nuovo): `DELIVERABLE_CAPABILITIES`, `ArtifactCheck`, `getCapability(kind)`.

### 4.2 File modificati
- **`src/types/index.ts`**: aggiungere `DeliverableKind`, `TaskProfile`, `ArtifactCheck`; estendere `AgentActionPlan` con `taskProfile?: TaskProfile` (opzionale, retro-compatibile).
- **`src/utils/structuredSchemas.ts`**: aggiungere `TASK_PROFILE_JSON_SCHEMA` (sez. 3.2).
- **`src/utils/agentPrompt.ts`**:
  - `buildAgentPlanPrompt` (`:529`): sostituire l'iniezione template/blocchi hardcoded (`:603-638`) con la chiamata a `buildTaskProfilePrompt`.
  - Rimuovere/deprecare `pickPromptExamplePaths` (`:258`) e le regex di classificazione come *driver di contenuto*.
  - `buildAgentExecutionPrompt` (`:650`): l'iniezione di regole per kind viene presa da `getCapability(kind).scaffoldHints` invece che dai rami `isDocTask`/`bookPdfAssembly`.
  - `buildAgentSingleFilePrompt` (`:980`): la guidance `getCapability(kind)` sostituisce i rami `bookPdfAssembly`.
  - `buildAgentDeepReviewPrompt` (`:827`): audit contro `successCriteria[]`.
- **`src/utils/agentActions.ts`**:
  - Rimuovere `enforceBookPdfAssemblyPlan` (`:35`) e `enforceGreenfieldWebAppPlan` (`:67`).
  - `parseAgentPlanResponse` (`:482`) resta come parser dei blocchi tool (invariato).
  - Aggiungere l'import/uso di `validatePlanAgainstProfile`.
  - `validateFrontendProjectIntegrity` (`:1297`) resta: è una check di integrità **per il kind `web_app`**, invocata dal resolver, non da regex.
- **`src/utils/preRouter.ts`**: mantenere `evaluatePromptRoute` (`:439`); estendere `resolveTaskSamplingProfile` (`:389`) per accettare il `DeliverableKind` dichiarato; esporre i segnali deboli (già calcolati) al prompt come hint, non come verdict.
- **`src/store/useAppStore.ts`** (punti di aggancio esatti):
  - `:4600` `buildAgentPlanPrompt(...)` → `buildTaskProfilePrompt(...)`.
  - `:4638/:4666/:4697` `jsonSchema: AGENT_PLAN_JSON_SCHEMA` → `jsonSchema: TASK_PROFILE_JSON_SCHEMA` (con fallback al legacy se il modello non supporta `response_format`).
  - `:4708-4710` la catena `enforceGreenfieldWebAppPlan(enforceBookPdfAssemblyPlan(parseAgentPlanResponse(...)))` → `validatePlanAgainstProfile(profileToLegacyPlan(parseTaskProfile(...)))`.
  - `:1990` `buildForemanPrompt(...)` → passare il `kind` (sez. 4.3).
  - `:6420/:6910` `validateFrontendProjectIntegrity(...)` → invocazione condizionata a `kind === 'web_app'`.
- **`src/utils/taskAssemblyLine.ts`**: `buildForemanPrompt` (`:137`) e `buildFallbackBlueprint` (`:176`) accettano un `DeliverableKind` per produrre micro-task coerenti (capitoli/fogli/slide/moduli), mantenendo il default code-shaped per `source_code`.

### 4.3 Test
- **`src/utils/__tests__/taskProfile.test.mjs`** (nuovo):
  - `parseTaskProfile` su JSON valido/malformato/parziale → fallback robusto.
  - `validatePlanAgainstProfile` non aggiunge mai file; rileva path duplicati/`.git`.
  - `profileToLegacyPlan` produce `files/commands` corretti per un profile `book_pdf` e uno `web_app`.
- **`src/utils/__tests__/structuredSchemas.test.mjs`**: aggiungere assert su `TASK_PROFILE_JSON_SCHEMA.required`.
- **Adeguare** `greenfieldWebApp.test.mjs` / `agentReliability.test.mjs`: i test sugli `enforce…` vanno riscritti verso `validatePlanAgainstProfile` + capability `web_app`.
- **Nuovo caso non-code**: un profile con `kind: 'spreadsheet'` (o `book_pdf`) deve produrre un piano che il resolver accetta e per cui esistono gli `artifactChecks`.

---

## 5. Piano di Migrazione a Step

Ogni step è indipendente, verificabile e retro-compatibile con `npx tsc --noEmit && npm run build` + i test `.mjs`.

1. **Step 0 — Fondamenta (nessun cambio di comportamento).** Aggiungere tipi (`DeliverableKind`, `TaskProfile`), `TASK_PROFILE_JSON_SCHEMA`, modulo `deliverableCapabilities.ts` con le entry `web_app`/`book_pdf`/`document`. Test unitari sui nuovi moduli.
2. **Step 1 — TaskProfile in parallelo (dietro flag `synd_ai_task_profile_v2`).** Aggiungere `taskProfile.ts` + adapter; nello store, se il flag è attivo usa `buildTaskProfilePrompt` + `parseTaskProfile`, altrimenti il percorso attuale. Confronto A/B manuale su un sito web e un libro.
3. **Step 2 — Guidance e verifica dal kind.** Spostare le regole hardcoded di `buildAgentPlanPrompt`/`buildAgentExecutionPrompt` nelle capability; far pilotare l'execution dal `kind` dichiarato.
4. **Step 3 — Rimozione degli enforce.** Sostituire la catena `enforce…` con `validatePlanAgainstProfile`; aggiornare i test; rimuovere il codice morto (regex template).
5. **Step 4 — Verifica da successCriteria.** Generalizzare `buildAgentDeepReviewPrompt` e gli `ArtifactCheck`; far pilotare `validateFrontendProjectIntegrity` dal kind `web_app`.
6. **Step 5 — Foreman generalizzato.** Passare il `kind` a `buildForemanPrompt`/`buildFallbackBlueprint`.
7. **Step 6 — Pulizia.** Rimuovere il flag e il percorso legacy; aggiornare README/Core Architecture se necessario.

---

## 6. Rischi e Mitigazioni

| Rischio | Mitigazione |
| --- | --- |
| Modelli locali 4B–7B producono JSON profile malformato | Parse difensivo + fallback al piano legacy + `response_format` quando supportato; budget `numCtx` già presente |
| Regressioni su web app / PDF (casi oggi coperti bene) | Flag + A/B manuale nei primi step; i test `greenfieldWebApp`/`agentReliability` vengono riscritti **prima** di rimuovere gli enforce |
| Aumento token/latency (prompt profile più ricco) | `EnvironmentProbe` è compatto; il profile sostituisce il vecchio blocco template (offset di token ~neutro); RAG/compressione invariati |
| Perdita dell'economia/velocità del pre-router | Il pre-router **non** viene toccato nel routing; solo `taskCategory` smette di guidare il contenuto |
| Nuovi kind non previsti | `kind: 'other'` con `scaffoldHints` generico: nessun blocco, degrado graceful |

---

## 7. Criteri di Accettazione

1. Una richiesta **senza** stack dichiarato (es. "crea un sito per gestire una biblioteca", "scrivi un libro di 8 capitoli sul budget familiare e fammi il PDF") produce un `TaskProfile` con `deliverable.kind`, `environment` e `successCriteria` valorizzati, e completa il deliverable **senza** che l'utente specifichi l'ambiente.
2. Nessun percorso di codice **riscrive** i file del piano dell'LLM in base a regex sull'input.
3. Un kind nuovo (es. `spreadsheet`) è aggiungibile **aggiungendo solo dati** in `deliverableCapabilities.ts`.
4. `npx tsc --noEmit && npm run build` verdi; suite `src/utils/__tests__/*.mjs` verdi (con i test `enforce…` adeguati).
5. I casi web-app e libro/PDF mantengono la qualità attuale (A/B manuale su progetto vuoto).

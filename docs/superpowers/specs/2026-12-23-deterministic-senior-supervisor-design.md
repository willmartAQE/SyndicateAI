# Design Spec — Deterministic Senior Supervisor (Speed & Reliability Architecture)

**Data:** 2026-12-23
**Stato:** **IMPLEMENTATO, REVISIONATO & VERIFICATO (Fasi 1–4 completate, 2026-12-23)**
**Obiettivo guida:** Rendere Syndicate AI **più veloce e più affidabile** facendo lavorare il motore Rust/TS come un **Senior Engineer deterministico** che orchestra modelli locali/P2P veloci (**Junior**) su micro-compiti isolati, con routing hardware per singolo file, guardie visibili in UI e ciclo `Red-Before-Fix` a due stadi con test congelato.

---

## 1. Motivazione e Diagnosi sul Codice Attuale

Un modello locale da `3B–14B` non batte un modello cloud frontier sul ragionamento astratto monolitico, ma lo supera in **affidabilità verificata e latenza** quando l'architettura impedisce strutturalmente i quattro fallimenti tipici degli LLM:

1. **Crollo di contesto multi-file (Pilastro 1):** Oggi `sendAgentPrompt` ([`src/store/useAppStore.ts`](../../../src/store/useAppStore.ts)) genera già un piano JSON (`temperature: 0.1`), ma `useCascadeOnFirstPass` attiva l'esecuzione file-per-file **solo** su stack web o modelli `≤9B`, e inietta tutti i `targetFiles` nel prompt di ogni file. Su progetti TS/Rust/Python multi-modulo o modelli `14B`, il prompt monolitico spreca token di prompt-eval (lentezza) e mescola file diversi (errori).
2. **Routing hardware granulare per piano, non per file (Pilastro 2):** HATR Fasi 0–5 ([`2026-12-22-hardware-aware-task-routing-design.md`](2026-12-22-hardware-aware-task-routing-design.md)) ha introdotto i ruoli (`coding`, `test_gen`, `lint`, `embedding`), ma `planTaskCategory` classifica l'**intera richiesta utente** con una sola etichetta. Un piano misto (`src/split.ts` + `test/split.test.ts` + lint) non smista i file di test ai nodi veloci `1.5B–3.8B` (Tier B/C) né sostituisce il linting LLM con il check CPU deterministico a **0 token**.
3. **Guardie deterministiche invisibili all'utente (Pilastro 3):** `commitWriteToProject` ([`src/store/useAppStore.ts`](../../../src/store/useAppStore.ts)) applica 7 guardie deterministiche (`Read-Only`, `Elision`, `Content/Diff`, `Test Contract`, `Dependency`, `API Contract`, `Symptom Masking`, `Shrink`), ma scrive i blocchi **solo** in `recordDebugLog` (`Cmd+Shift+D`). L'utente percepisce lentezza invece di protezione attiva.
4. **`Red-Before-Fix` solo post-hoc e non bloccato in scrittura (Pilastro 4):** Fix 3.48/3.49/3.50 verifica che il test fallisca sul pre-fix **dopo** che il modello ha dovuto generare codice e test nello stesso turno. Separando fisicamente **Stadio 1 (solo test → verifica ROSSO sul codice intatto)** e **Stadio 2 (test congelato in sola lettura → fix del solo sorgente → verifica VERDE)**, si dimezza il carico cognitivo per i modelli `3B–7B` e si impedisce al modello di alterare il test per mascherare un fix errato.

---

## 2. Obiettivi, Non-Obiettivi e Anti-Obiettivi

### Obiettivi
- **Velocità:** Ridurre i token di prompt per singolo step (`35%–60%` in meno nei piani multi-file filtrando `relatedFiles` ai soli vicini dipendenti/importati), eliminare chiamate LLM inutili sui passi di solo lint/verifica (usando `runParallelCpuValidation` a 0 token) e parallelizzare i file indipendenti della stessa onda DAG su worker P2P eterogenei.
- **Affidabilità:** Esecuzione **sempre** file-per-file ordinata per dipendenze sui piani multi-file (`2..20` file), isolamento della riparazione ai soli file rotti, e pipeline TDD a 2 stadi col test congelato (`Locked Test Guard`) sui bug-fix di codice esistente.
- **Fiducia UX:** Esporre in [`AgentChatTerminalPane.tsx`](../../../src/components/agent/AgentChatTerminalPane.tsx) card compatte e deduplicate per gli interventi delle guardie (`🛡️`) e per le pietre miliari `🔴 Pre-Fix RED → 🟢 Post-Fix GREEN`, compatibili al 100% con lo snapshot serializzabile della webview VS Code ([`extension/src/presentationSlice.ts`](../../../extension/src/presentationSlice.ts)).

### Non-Obiettivi
- Non introdurre chiamate LLM extra di "riflessione verbosa" tra un file e l'altro: l'orchestratore tra gli step è codice TypeScript/Rust deterministico (`0 ms`, `0 token`).
- Non attivare il TDD a 2 stadi su progetti greenfield vuoti, task di documentazione/prosa o progetti privi di test runner rilevabile (`package.json` con script `test` reale, `Cargo.toml`, `pytest`/`unittest`).

### Anti-Obiettivi (cosa renderebbe il lavoro un fallimento)
- **Spam di messaggi guardia in chat:** Se un modello piccolo sbaglia 3 volte la stessa guardia sullo stesso file, la chat **non** deve riempirsi di 3 card identiche — gli eventi vanno coalesciati per `(guardKind, filePath)` con contatore `×N`.
- **Deadlock nello Stadio 1 TDD:** Se in un bug-fix il modello non riesce a produrre un test rosso compilabile entro `MAX_RED_STAGE_ATTEMPTS = 2`, il motore **non** deve bloccarsi in loop infinito: deve degradare in sicurezza al flusso standard protetto dal gate Fix 3.48/3.49 riportando lo stato reale.

---

## 3. Vincoli Tecnici Globali

1. **Zero lookbehind RegExp (`(?<=`, `(?<!`) in `src/`** — imposto da [`src/utils/__tests__/regexCompat.test.mjs`](../../../src/utils/__tests__/regexCompat.test.mjs) per compatibilità WebKit/macOS.
2. **Serializzabilità totale dello store (`PresentationSnapshot`)** — ogni nuovo campo in `AgentChatMessage`, `AgentPlannedFileChange` o `AgentTaskStep` deve essere JSON-puro (niente `Map`, `Set` o funzioni nello stato Zustand) per funzionare identicamente in Tauri Desktop e nell'estensione VS Code.
3. **Bilinguismo IT/EN** — tutti i messaggi UX delle guardie, dei badge profilo e degli stadi `Red-Before-Fix` rispettano `language: 'it' | 'en'`.
4. **Invarianza del Green Gate** — `core` (112+), `src-tauri` (15+, `0` warning), `extension` (52+), `server` (3 suite live) e `frontend` (`tsc --noEmit` + tutti i test `.test.mjs`) devono restare verdi a ogni singola fase.

---

## 4. Approcci Considerati e Ordine delle Fasi

Abbiamo valutato due ordini di rilascio:
- *Alternativa scartata (Big-Bang sul loop agente):* riscrivere contemporaneamente orchestratore DAG, routing per file, TDD a 2 stadi e UI in un unico blocco in `useAppStore.ts` (oltre 9.100 righe). Rischio alto di regressioni incrociate e difficile attribuzione dei guadagni di velocità.
- **Approccio scelto (4 Fasi modulari "Pure-Core + Thin-Store-Hook", ordinate per rapporto Impatto / Rischio):** ogni fase estrae un modulo puro in `src/utils/` testato in isolamento via TDD, aggiunge solo un hook sottile in `useAppStore.ts` e un rendering compatto in `AgentChatTerminalPane.tsx`, lasciando il prodotto rilasciabile a fine di ogni fase:

| Fase | Pilastro | Modulo Puro Principale | Guadagno Velocità / Affidabilità | Rischio |
|---|---|---|---|---|
| **Fase 1** | 🛡️ Pilastro 3 — Trasparenza Radicale Guardie | `src/utils/guardEvents.ts` | Visibilità immediata delle 8 guardie + coalescing anti-spam in UI Desktop & VS Code | Basso |
| **Fase 2** | 🏛️ Pilastro 1 — Orchestrazione Rigida DAG & Contesto Chirurgico | `src/utils/planOrchestrator.ts` | File-by-file universale (`2..20` file), onde DAG `dependsOn` e taglio `35%–60%` del contesto `relatedFiles` per step | Medio |
| **Fase 3** | 🧠 Pilastro 2 — `FileTaskProfile` & Routing HATR per Singolo File | `src/utils/fileTaskProfile.ts` | Smistamento per singolo file (`HeavyGeneration` → S/A/14B, `TestGeneration` → B/C ≤3.8B, `LintCheck` → CPU 0-token) + badge nel piano | Medio |
| **Fase 4** | 🧪 Pilastro 4 — Pipeline TDD `Red-Before-Fix` a 2 Stadi con Test Congelato | `src/utils/redBeforeFixPipeline.ts` | Stadio 1 `🔴` (solo test su sorgente intatto) + Stadio 2 `🟢` (`Locked Test Guard` + fix sorgente) + card `🔴 → 🟢` in UI | Medio-alto |

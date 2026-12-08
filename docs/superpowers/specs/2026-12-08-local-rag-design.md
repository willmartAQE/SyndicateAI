# Design Spec — Modulo 1: RAG Semantico Locale (Approccio A)

**Data:** 2026-12-08  
**Scope:** Prima parte della roadmap `1 -> 2 -> 3` (1. RAG semantico locale, 2. Worker Server Multi-GPU, 3. Fine-Tuning LoRA/QLoRA locale + remoto).  
**Stato:** Pronto per approvazione.

---

## 1. Obiettivo e Motivazione

Oggi in Syndicate AI:
- `build_project_context` (`src-tauri/src/agent.rs`) carica fino a 10 file chiave troncati a `3.500` caratteri ciascuno (budget totale `14.000`).
- `resolveAtMentionsAndSearchContext` (`src/utils/atMentions.ts`) cerca solo identificatori tecnici esatti tramite `search_in_files`.

Con modelli locali compatti (`4B–7B`) e su progetti medio-grandi o manuali/libri multi-capitolo, inviare file troncati alla cieca spreca context window, rallenta il TTFT (time-to-first-token) e fa perdere riferimenti semantici quando le parole nel prompt non coincidono letteralmente con gli identificatori nel file.

**Obiettivo del Modulo 1:** fornire un motore **RAG ibrido locale in Rust** (`src-tauri/src/rag.rs`) con **embeddings Ollama (`/api/embeddings`)** e **fallback/fusione lessicale BM25**, integrato direttamente in **Agent Mode** per **ridurre i token inviati e i tempi di elaborazione**, con zero dipendenze Python/PyTorch richieste agli utenti finali.

### Non-obiettivi (per questo modulo)
- Nessun server Python/FAISS o runtime ONNX incorporato nell'installer.
- Nessun indice condiviso sul coordinatore remoto (l'indice resta privato nel progetto locale dell'utente).
- Nessuna nuova modalità separata "Chat vs Agent" con progetto aperto (il RAG ottimizza direttamente il flusso esistente di **Agent Mode**).
- Worker multi-GPU (`vLLM`) e Fine-Tuning `LoRA/QLoRA` restano ai moduli 2 e 3.

---

## 2. Architettura e Flusso Dati

```
Workspace aperto (root)
  │
  ├─► scan & chunking incrementale (src-tauri/src/rag.rs)
  │     • Ignora `.git`, `node_modules`, `target`, `dist`, `.syndai`, binari, file > 512 KB
  │     • Divide per confini naturali (righe, intestazioni Markdown, blocchi fn/class/export)
  │     • Chunk target: ~900–1200 caratteri, overlap ~150 caratteri, max ~1500 chunk/progetto
  │     • Hash SHA-256 per file: re-indicizza SOLO i file creati/modificati o rimossi
  │
  ├─► Generazione Embeddings (Ollama local endpoint)
  │     • Rileva automaticamente un modello embedding installato via `/api/tags`
  │       (priorità: `nomic-embed-text`, `mxbai-embed-large`, `all-minilm`, `*embed*`, `*bge*`)
  │     • Se disponibile & attivo: calcola vettori via `POST {ollama_url}/api/embeddings`
  │       (con batch concorrenza limitata a 4 richieste HTTP per non saturare la GPU)
  │     • Se Ollama non ha modelli embedding o è offline: salva l'indice testuale/BM25
  │       senza bloccare l'utente (vettori popolati incrementalmente quando disponibili)
  │
  ├─► Persistenza incrementale su disco
  │     • `<project_root>/.syndai/rag-index.json` (aggiunto automaticamente a scan exclusion + `.gitignore` suggerito)
  │     • Contiene: `version`, `embeddingModel`, `files: Record<path, sha256>`, `chunks: Vec<RagChunk>`
  │
  └─► Retrieval ibrido (`query_project_rag`)
        • Query -> embedding (se `embeddingModel` attivo e coerente con l'indice)
        • Scoring per chunk:
            - Se vettori disponibili: `0.70 * cosine_similarity + 0.30 * normalized_bm25`
            - Se solo BM25 (nessun modello embedding): `1.00 * normalized_bm25`
        • Diversità per file: max 2 chunk per lo stesso file (fino a `topK` risultati, default `6`, budget totale ~6.500 caratteri)
        • Dedup automatico rispetto a `alreadyLoadedPaths` / `@file` già inclusi per esteso
```

---

## 3. Decisioni Chiave e Scelte d'Implementazione

1. **Approccio scelto (Approccio A vs ONNX vs Python):**
   - *Scartato Approccio B (ONNX/fastembed in Rust)*: +90–150 MB nel bundle e rischi di linking su macOS 12.7.6 / Windows.
   - *Scartato Approccio C (PyTorch microservice)*: 2–3 GB di dipendenze Python richieste anche a chi usa solo l'IDE.
   - *Scelto Approccio A (Rust + Ollama + BM25)*: zero dipendenze extra, 100% compatibile con Monterey `12.7.6` e Windows/Linux, fallback immediato garantito con BM25 anche senza modello embedding.
2. **Coerenza del modello embedding:**
   - Se cambia `embeddingModel` rispetto a `.syndai/rag-index.json` (es. utente installa `nomic-embed-text` dopo aver usato BM25, o cambia modello embedding), i vettori precedenti con dimensione/modello diverso vengono rigenerati in modo pulito.
3. **Gestione modello embedding opzionale:**
   - Nessun download forzato silenzioso all'avvio: se manca un modello embedding in Ollama, il sistema funziona subito via BM25 e mostra nell'area Agent/Impostazioni un indicatore compatto (es. `RAG: BM25 attiva · Consigliato nomic-embed-text (~274 MB)` con pulsante one-click di installazione che riusa il flusso progressivo esistente di download Ollama).
4. **Esclusione `.syndai/`:**
   - `.syndai` viene aggiunto a `EXCLUDED_DIRS` in `src-tauri/src/agent.rs` e all'esclusione dell'indexer stesso; inoltre la scrittura dell'indice usa write atomica (`tmp` + rename) ed è protetta in un lock/mutex per evitare corruzioni in caso di chiamate concorrenti.
5. **Riduzione budget contesto e scoping per fase *(scelta ingegneristica orientata alle prestazioni)*:**
   - **Taglio di `mainFiles`**: quando l'indice RAG è disponibile con almeno 1 chunk indicizzato, `mainFiles` in `useAppStore.ts` / `promptContext` viene ridotto da `14.000` caratteri (fino a 10 file) a un compatto riassunto strutturale di **massimo 4 file chiave / `4.000` caratteri** (es. `package.json`, regole, entrypoint), lasciando ai chunk RAG (`max 6` chunk, budget `5.500–6.500` caratteri) il compito di portare nel prompt solo le sezioni davvero pertinenti.
   - **Dedup rigoroso**: `alreadyLoadedPaths` include sia le tab aperte (`openFileSnippets`) sia i `mainFiles` residui, così il RAG non duplica mai snippet già presenti.
   - **Scoping per fase**: i chunk RAG vengono passati **separatamente** rispetto al `plan.prompt` di base (non concatenati in modo permanente in `plan.prompt`): entrano in **Fase 1 (Planning)** e nei riferimenti di **Fase 2 (Execution)** iniziale, ma vengono **esclusi** da *Single-File Recovery* e *Deep Loop Audit* (dove i `targetFiles` sono già caricati integralmente su disco), evitando di raddoppiare inutilmente il prompt sui modelli locali `4B–7B`.
6. **Fallback in browser dev (`!isTauriRuntime()`):**
   - In `tauriBridge.ts`, quando non si è dentro Tauri, i comandi RAG degradano in no-op (`null` / `[]`) senza errori.

---

## 4. Interfacce e File Coinvolti

### Backend Rust (`src-tauri`)
- **`src-tauri/src/rag.rs`** (nuovo modulo):
  - Tipi serializzati (`camelCase`): `RagIndexStatus`, `RagQueryHit`, `RagIndexProgress`.
  - Comandi Tauri:
    - `index_project_rag(force?: bool, ollama_url?: String) -> Result<RagIndexStatus, String>` (emette eventi `rag-index-progress` su Tauri).
    - `query_project_rag(query: String, ollama_url?: String, top_k?: usize, exclude_paths?: Vec<String>) -> Result<RagSearchResponse, String>`.
    - `get_rag_status(ollama_url?: String) -> Result<RagIndexStatus, String>`.
    - `clear_project_rag() -> Result<(), String>`.
- **`src-tauri/src/agent.rs`**: aggiunta `".syndai"` a `EXCLUDED_DIRS`.
- **`src-tauri/src/main.rs`**: registrazione `mod rag;` e dei 4 comandi Tauri in `generate_handler!`.

### Frontend TypeScript / React (`src/`)
- **`src/types/index.ts`**: interfacce `RagIndexStatus`, `RagQueryHit`, `RagSearchResponse`.
- **`src/services/tauriBridge.ts`**: wrapper `indexProjectRag`, `queryProjectRag`, `getRagStatus`, `clearProjectRag` (+ listener opzionale `rag-index-progress`).
- **`src/utils/atMentions.ts`**:
  - Estendere `resolveAtMentionsAndSearchContext` (o nuova funzione `resolveProjectRagContext`) per produrre un blocco `=== RELEVANT PROJECT CHUNKS (RAG) ===` separato (budget max `6.000` caratteri, max `2` chunk per file, esclusi i path in `alreadyLoadedPaths` tra tab aperte + `mainFiles`).
  - Supporto esplicito a `@rag` oltre all'attivazione automatica in `submitAgentRequest` quando il prompt ha lunghezza > 15 caratteri e il progetto ha chunk indicizzati.
- **`src/utils/agentPrompt.ts`**:
  - Accettare `ragContext?: string` opzionale su `buildAgentPlanPrompt` e `buildAgentExecutionPrompt` (non in `buildAgentDeepReviewPrompt` / `buildAgentSingleFilePrompt` per mantenere veloci recovery e audit).
  - Quando `ragContext` è valorizzato, comprimere la sezione `mainFiles` in `context.promptContext` a max `4.000` caratteri invece di `14.000`.
- **`src/store/useAppStore.ts`**:
  - Stato `ragStatus: RagIndexStatus | null`, `ragIndexing: boolean`.
  - Trigger automatico asincrono (non bloccante) di `refreshRagIndex()` all'apertura progetto (`openAgentProject`) e dopo modifiche completate (`proceedAgentPlan`), più invocazione di `queryProjectRag` in `submitAgentRequest` passando `ragContext` a Fase 1 (Planning) e Fase 2 (`proceedAgentPlan` execution).
- **UI compatta** (in sidebar/pannello Agent esistente — senza appesantire l'header):
  - Badge stato indice (`RAG: N chunk · semantico` oppure `RAG: N chunk · BM25`), pulsante `Re-indicizza` e pulsante one-click per scaricare `nomic-embed-text` se assente.

---

## 5. Strategia di Verifica

1. **Unit test Rust (`cargo test` in `src-tauri`)**:
   - Chunking con overlap su codice e Markdown, stabilità hash incrementale (file non modificato non viene rielaborato), scoring BM25 e coseno ibrido, diversità `<= 2` chunk per file, esclusione `.syndai` e file binari.
2. **Typecheck + Frontend build**:
   - Verifica regex Safari/WebKit (`grep -rnE "\(\?<[=!]" src/`), `npx tsc --noEmit`, `npm run build`.
3. **Test integrazione runtime**:
   - Apertura progetto reale (`Book Test` o repo codice), indicizzazione incrementale, query semantica con ed senza modello embedding (`nomic-embed-text` / fallback BM25), verifica che il prompt in Agent Mode contenga `=== RELEVANT PROJECT CHUNKS (RAG) ===` entro il budget.


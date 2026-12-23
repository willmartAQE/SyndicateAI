# Design Spec — Hardware-Aware Task Routing (HATR)

**Data:** 2026-12-22
**Scope:** Riprogettare la funzione obiettivo del **routing di modelli/task** della rete SYND, così che i nodi **Tier B e C** ("work above their potential") diventino contributori di prima classe invece di essere livellati verso il basso dal nodo più debole. Tre pilastri incrementali (**A** capability-first routing, **B** gerarchia di memoria VRAM+RAM, **D** ensemble/MoA) + un pilastro economico (**E** incentivi) + una stella polare non immediata (**C** inferenza distribuita).
**Deliverable prioritari (prima release):** Pillar A (rimozione dell'imbuto) e specializzazione per ruolo/tier.
**Stato:** **IMPLEMENTATO & VERIFICATO (Fasi 0–5 completate, 2026-12-23).**

---

## 1. Obiettivo e Motivazione

### 1.1 Sintomo
Il "prodotto" della rete è un **modello scelto per il minimo comune denominatore**: quando un task va in Swarm/Auto, l'intera richiesta viene **declassata** a un modello compatto (`qwen2.5-coder:3b`) scelto per *maggioranza di nodi*, e i nodi **Tier C** vengono **esclusi** a priori. Il tetto di qualità della rete diventa così quello del nodo più debole, e le macchine B/C — quelle che l'utente vorrebbe "sopra le proprie potenzialità" — finiscono per non contare né come qualità né come incentivo.

Sintesi dell'utente (verbatim, 2026-12-22):
> *"il problema/imbuto di Syndicate è l'uso dei modelli gratuiti ollama, ed in particolare il loro uso dimensionato a nodi con poca vram … volevo che anche macchine tier B e C potessero lavorare sopra le loro potenzialità."*

### 1.2 Causa radice (verificata sul codice)
Non è Ollama in sé: è la **funzione obiettivo** del router, invertita. Oggi il sistema **ottimizza la massima partecipazione** (quanti più nodi entrano nello stesso job), e nel farlo **livella verso il basso**.

> **Correzione post-mappatura (2026-12-22, Fase 1).** La mappatura del percorso di dispatch ha rivelato che **il router reale vive nel coordinatore** ([`server/index.js`](../../../server/index.js)): [`resolveWorkerModel`](../../../server/index.js) (best-fit per nodo), [`selectBestWorker`](../../../server/index.js)/[`selectDistinctWorkers`](../../../server/index.js), [`filterFastWorkerPool`](../../../server/index.js). Le funzioni frontend citate sotto hanno ruolo diverso rispetto alla diagnosi iniziale — vedi note.

**Funnel reale — partecipazione (i Tier C espulsi):**
1. **Frontend:** [`filterFastSwarmWorkers`](../../../src/utils/modelAvailability.ts) scartava **tutti** i Tier C se esisteva un Tier B+, e chiunque fosse più lento di `topSpeed/8`. Usato da [`selectAgentP2pRoute`](../../../src/utils/modelAvailability.ts) per decidere l'offload.
2. **Coordinatore:** [`selectBestWorker`](../../../server/index.js) invocava `filterFastWorkerPool(basePool, 8, 16)`, che applicava la stessa preferenza `tierRank >= 2` → **espulsione strutturale** dei Tier C dalle assegnazioni singole.

**Funnel latente — qualità (downgrade al "lowest common denominator"):**
- [`selectSwarmDispatchModel`](../../../src/utils/modelAvailability.ts) declassa l'intero job a un modello "compatto" scelto per **conteggio di nodi** — **ma è dead code** (esportato, mai chiamato). Il path reale (`swarmModel = effectiveSelectedModel` + `modelStrategy: 'best-fit'` in [`useAppStore.ts`](../../../src/store/useAppStore.ts)) fa già scegliere a ogni worker il miglior modello che il suo hardware regge, quindi il modello richiesto **non** è oggi un tetto LCD imposto alla rete. Il downgrade va evitato *per contratto* in monomodale (§3.1), ma non è la causa attiva del sintomo.

Aggravanti:
- **Tetto locale = memoria peggiore del nodo.** [`resolveMaxSafeParams`](../../../src/utils/modelAvailability.ts) chiude il tetto sulla **VRAM**, con un solo bump grezzo per la RAM: VRAM <3.5GB → 4.2B max (→ Pillar B).
- **Economia che punisce B/C.** Tier Factor ([`server/index.js`](../../../server/index.js), L19–L35): S 0.50 / A 0.30 / B 0.10 / C 0.05 crediti/s ⇒ B/C valgono il 20–10% di un Tier S (→ Pillar E).

### 1.3 Obiettivo (inversione della funzione obiettivo)
Passare da **"massima partecipazione"** a **"massima capacità per nodo, con la rete che amplifica invece di livellare"**. In concreto:
- **Capability-first**: scegliere il **miglior modello che l'host scelto regge**, poi l'host — non il modello che *più* host reggono.
- **I Tier B/C diventano utili per ciò che sanno fare** (ruoli specializzati), non esclusi.
- **La rete amplifica** i modelli piccoli (ensemble + oracolo di validazione già esistente), invece di degradarli.
- **L'incentivo premia il contributo accettato**, non la potenza grezza.

### 1.4 Non-obiettivi (per questa iterazione)
- **Nessuno sharding distribuito di modelli** (Pillar C): resta stella polare, non implementata ora (§6).
- **Nessun cambio al protocollo P2P, al ledger SYND o a E2EE**: si cambia il *routing* e la *selezione modello*, non il trasporto.
- Nessuna modifica alla sandbox/guardie di affidabilità (Fix 3.36–3.50): restano invariati e vengono **riusati** come oracolo del Pillar D.
- Nessun nuovo dialogo UI dedicato: si riusa la workspace esistente; il feedback passa da badge/etichette già presenti.

---

## 2. Principio architetturale: una sola fonte di verità sulla capacità

La logica di capacità è oggi **sparpagliata e contraddittoria** in quattro funzioni: `resolveMaxSafeParams`, `isCompactVramModel`, `selectSwarmDispatchModel`, `selectAgentP2pRoute`. Ogni pilastro la rilegge in modo diverso → comportamento incoerente.

**Decisione di design:** introdurre **un'unica astrazione pura** che tutti i pilastri consumano.

```
CapabilityEnvelope(host) = {
  maxParamsFast,       // modelli che entrano interamente in VRAM (tok/s alta)
  maxParamsUsable,     // modelli che entrano con offload su RAM/CPU (tok/s bassa)  ← Pillar B
  measuredTokPerSec,    // dal leaderboard (già presente)
  backend,             // 'ollama' | 'vllm' | 'llama.cpp-rpc'  (C futuro)
}
```

Sorgente unica dei **due tier di memoria** e del **costo velocità** dell'offload. Da qui derivano A, B e D.

### 2.1 Separare due modalità di dispatch (la correzione centrale)

Oggi una sola logica (SwarModal) decide in **tutti** i casi. Va separata in due:

| Modalità | Quando | Regola |
|---|---|---|
| **Monomodale** (default) | coding/reasoning/task singolo | **un** host, il **miglior modello che quell'host regge** |
| **SwarModal** (opt-in) | task **decomponibili** (N file indipendenti, capitoli, batch) | molti host deboli, **stesso** modello compatto, paralleli |

Il gate di decomponibilità **esiste già**: `allowSwarmDecomposition` in [`preRouter.ts`](../../../src/utils/preRouter.ts) (L748–L753). **Il difetto è che la logica swar-modal decide anche in modalità monomodale.** Separandole, l'imbuto sparisce per i task che contano.

### 2.2 Collocazione di `CapabilityEnvelope` (decisione aperta → §7)

Il routing vive oggi nel **frontend** (`src/utils/modelAvailability.ts`); il calcolo dei Tier/TF vive nel **coordinatore** (`server/index.js`); il sidecar Rust (`core`) potrebbe in futuro decidere in autonomia come worker. Raccomandazione: estrarre la modellazione **pura** in un modulo unico `src/utils/nodeCapability.ts` (TS, testabile, consumato da tutte le funzioni di routing) — con eventuale porting in `core` **solo** se/quando il sidecar deve instradare tasks in autonomia (Pillar C). Vedi §7 per le alternative.

---

## 3. I pilastri

### 3.1 Pillar A — Routing capability-first

> **Stato: FATTO (2026-12-22).** Implementato in [`modelAvailability.ts`](../../../src/utils/modelAvailability.ts) (`filterFastSwarmWorkers` a ranking; `selectAgentP2pRoute` a tre esiti) e in [`server/index.js`](../../../server/index.js) (`selectBestWorker` non espelle più i Tier C). Test: [`hardwareAwareRouting.test.mjs`](../../../src/utils/__tests__/hardwareAwareRouting.test.mjs).

**Obiettivo:** rimuovere l'imbuto di qualità e di partecipazione per i task che contano. Basso rischio, effetto immediato, **con l'hardware che i nodi hanno già**.

**Cambiamenti:**

1. **Selezione capability-first** (sostituisce la logica "modello per maggioranza"):
   - per ogni host calcolare il **miglior modello che supera la soglia di qualità del task** ([`scoreModelForTask`](../../../src/utils/modelAvailability.ts) già esiste);
   - ordinare gli host per **qualità × velocità** (`measuredTokPerSec` reale o `getEffectiveWorkerSpeed`), **non** per conteggio.
2. **Downgrade opt-in.** `selectSwarmDispatchModel` resta **solo** per la modalità SwarModal, gated da `allowSwarmDecomposition`. In monomodale **non** si declassa mai per "far entrare tutti".
3. **`filterFastSwarmWorkers` da espulsione a ranking.** Non cancellare i Tier C: **ordinarli**, mantenerli eleggibili quando sono la scelta migliore o quando il task è parallelo (evita la morte del tier C).
4. **`selectAgentP2pRoute` a tre esiti** (non solo "sé stesso" o "flagship"): offload anche verso **peer di pari livello** per i task **decomponibili** (es. file indipendenti), non solo verso nodi molto più forti.

**Criterio di successo:** un task di coding su una rete mista (S+A+B+C) non deve più essere declassato a ≤4B se **almeno un** host idoneo può reggere il modello scelto; i Tier C devono apparire come eleggibili per i task ai quali sono adatti.

---

### 3.2 Pillar B — Gerarchia di memoria (VRAM + RAM, CPU fallback)

> **Stato: FATTO (2026-12-22).** Implementato in [`nodeCapability.ts`](../../../src/utils/nodeCapability.ts), [`modelAvailability.ts`](../../../src/utils/modelAvailability.ts), [`core/src/engine.rs`](../../../core/src/engine.rs), [`core/src/sharing.rs`](../../../core/src/sharing.rs) e [`server/index.js`](../../../server/index.js). Test: [`nodeCapability.test.mjs`](../../../src/utils/__tests__/nodeCapability.test.mjs), [`hardwareAwareRouting.test.mjs`](../../../src/utils/__tests__/hardwareAwareRouting.test.mjs), `core` (`engine.rs`/`sharing.rs`) e [`server/test-task-routing.mjs`](../../../server/test-task-routing.mjs) (step 10).

**Obiettivo:** "lavorare sopra le proprie potenzialità" **senza toccare la rete**: sfruttare la RAM e la CPU come tier di memoria lento.

**Stato attuale:** `resolveMaxSafeParams(vram, ram)` cappa sulla VRAM con un bump grezzo della RAM. Un Tier B con **6GB VRAM + 16GB RAM** è cappato a ~8.5B; con **8GB VRAM + 32GB RAM**, ancor meno di quanto potrebbe.

**Cambiamenti:**

```
maxParamsUsable = f(VRAM + RAM * offloadFactor)      // es. 6GB VRAM + 16GB RAM → 14B Q4
penalitàVelocità = g(frazione layer spillati in CPU)  // tok/s degrada
```

- **Offload parziale** (equivalente di `n_gpu_layers` di llama.cpp; lato Ollama `num_gpu`). Il nodo **dichiara** nella registration ([`core/src/sharing.rs`](../../../core/src/sharing.rs)) anche i modelli che può reggere **con offload**, non solo quelli "fast".
- **Configurazione CPU fallback Ollama** (proposta utente, punto 3): impostare `num_gpu` per permettere l'offload quando la VRAM non basta. Per contesti < ~500 token è ampiamente accettabile.
- **Routing task-aware (velocità vs qualità):**
  - task **interattivo** (chat) → pretendere `maxParamsFast` (tutta VRAM);
  - task **batch/agentico** (fix multi-file, audit, generazione) → accettare `maxParamsUsable`: la lentezza è un prezzo giusto per **avere** la capacità.

**Criterio di successo:** un Tier B (6GB VRAM + 16GB RAM) deve poter eseguire un **14B Q4** su un task agentico (accettando tok/s basse), invece di essere cappato a un 8B.

**Rischi:** modelli con offload pesante a 2–4 tok/s sono inutili per l'interazione sincrona → mitigato dalla selezione task-aware; il tutto va misurato (tok/s reali) e non stimato.

---

### 3.3 Pillar D — Ensemble / Mixture-of-Agents (la rete che amplifica)

> **Stato: FATTO (2026-12-22).** Implementato in [`src/utils/ensembleOracle.ts`](../../../src/utils/ensembleOracle.ts), [`src/services/syndNetworkClient.ts`](../../../src/services/syndNetworkClient.ts), [`src/store/useAppStore.ts`](../../../src/store/useAppStore.ts) e [`server/index.js`](../../../server/index.js). Test: [`ensembleOracle.test.mjs`](../../../src/utils/__tests__/ensembleOracle.test.mjs) e [`server/test-task-routing.mjs`](../../../server/test-task-routing.mjs) (step 11).

**Obiettivo:** far superare ai modelli piccoli collettivi le prestazioni di un singolo modello piccolo, **riusando un oracolo oggettivo già presente**: le **guardie di validazione** ([`core/src/validation.rs`](../../../core/src/validation.rs), red-before-fix Fix 3.49).

**Flusso:**
1. **N proposer** (nodi piccoli, modelli/famiglie/temperature diverse) generano N **candidati** indipendenti (piani o patch).
2. **Oracolo deterministico**: il gate CPU + suite di test (`npm test`/`cargo test`, Fix 3.40) elimina i candidati **rossi**.
3. **Sintesi selettiva**: se sopravvive ≥1 candidato verde → vince il migliore per `scoreModelForTask`; opzionalmente un **verifier** (Tier A/S se online, o piccolo modello dedicato) fa merge/critica.

> **Nota di eleganza architetturale:** l'ensemble non deve "giudicare la bellezza del testo" — usa la **suite di test come funzione di selezione**. È il gemello *di rete* del "Deep Loop" 2×/3× locale. N modelli 3–4B + test verde > singolo 4B, in modo **misurabile**.

**Criterio di successo:** su un bug-fix con test suite, la qualità dell'esito ensemble deve superare (per tasso di converge) quella del singolo proposer, a parità di host disponibili.

---

### 3.4 Pillar E — Incentivi (add-on economico, in parallelo)

> **Stato: FATTO (2026-12-23).** Implementato in [`src/utils/incentives.ts`](../../../src/utils/incentives.ts), [`server/index.js`](../../../server/index.js) (`settleTaskCreditsTx`, `acceptContributionBonusTx`, WS `contribution-accepted`, HTTP `POST /settlements/accept`), [`src/services/syndNetworkClient.ts`](../../../src/services/syndNetworkClient.ts) (`reportAcceptedContribution`), [`src/utils/ensembleOracle.ts`](../../../src/utils/ensembleOracle.ts) e [`src/store/useAppStore.ts`](../../../src/store/useAppStore.ts). Test: [`incentives.test.mjs`](../../../src/utils/__tests__/incentives.test.mjs) e [`server/test-task-routing.mjs`](../../../server/test-task-routing.mjs) (step 12).

**Obiettivo:** se B/C devono contribuire (via offload lento, linting, embedding, partecipazione all'ensemble), la remunerazione va legata al **contributo accettato**, non ai secondi.

- Pagare **per contributo accettato**: lo shard/il candidato che ha superato l'oracolo (`ensemble_winning_candidate`, `oracle_verified_patch`); il ruolo di verifica/lint/test-gen/embedding eseguito (`specialized_role` + `verified_role_deliverable`); l'offload VRAM+RAM agentico (`offload_agentic`, con finestra anti-stall `90s`), mantenendo conservazione zero-sum rigorosa e retrocompatibilità `worker_tier_factor <= 0.5`.
- Allineare il TF così che B/C **non** siano resi irrilevanti da `filterFastSwarmWorkers` (che oggi li rimuove strutturalmente).
- Effetto collaterale desiderabile: il sistema **premia la qualità**, non la potenza grezza — coerente col resto.

---

### 3.5 Specializzazione per ruolo/tier (proposta utente, integrata)

**Obiettivo (proposta utente, 2026-12-22):** *"Hardware-Aware Task Routing — non mandare tutto a tutti. Smistare il lavoro in base all'hardware."* Non tutti i task richiedono un cervello da 7B; un Tier C non deve eseguire `qwen2.5:7b`.

**1. Modelli ultra-leggeri di default per il Tier C:**

| Modello | ~RAM | Adatto a |
|---|---|---|
| `qwen2.5:1.5b` | ~1.2 GB | regex, docstring, rinomina variabili, piccoli refactoring |
| `phi3:mini` | ~2.3 GB | logica di base, coding semplice |
| `smollm:135m`/`360m` | <1 GB | classificazione codice, estrazione metadati |

**2. Cambiare il *tipo* di task per i nodi a bassa VRAM** (decomporre invece di chiedere "rifattorizza questa classe"):

| Ruolo Tier C | Cosa fa | Costo VRAM |
|---|---|---|
| **RAG chunking & embedding** | dividere il codice in blocchi, calcolare embedding locali | bassa (CPU-heavy) |
| **Verifica & linting** | riceve un blocco e il compito "esegui `npm run lint`, riporta errori" | ~0 (puro compute) |
| **Scrittura di test unitari** | da una funzione già scritta (contesto piccolo) genera 3 test case | bassa (contesto piccolo) |

**3. Mappatura ruoli → categoria task.** Il `TaskProfile`/`TaskCategory` ([`preRouter.ts`](../../../src/utils/preRouter.ts)) va esteso con i ruoli sopra, così che il router possa assegnare **tipi di lavoro** (embed, lint, test-gen) che i Tier B/C eseguono **bene**, e non solo "coding".

**Integrazione coi pilastri:** questa sezione è il **braccio operativo di A** (instradare per tipo di lavoro) ed è la **fonte dei proposer di D** (i Tier C come generatori di test / verificatori / chunker nell'ensemble).

---

## 4. Fasi di implementazione (incrementali, green gate a ogni passo)

| Fase | Contenuto | Rischio | Verifica |
|---|---|---|---|
| **0** ✅ FATTO | Estrarre `CapabilityEnvelope` in `src/utils/nodeCapability.ts` (puro, nessun cambio di comportamento) | Basso | test unitari nuovi; comportamento invariato |
| **1 (A)** ✅ FATTO | Routing capability-first + separazione monomodale/swar-modal + `filterFastSwarmWorkers` a ranking + `selectAgentP2pRoute` a tre esiti | Medio | test su leaderboard miste S/A/B/C |
| **2 (X/ruoli)** ✅ FATTO | Ruoli Tier C (embed/lint/test-gen) + modelli ultra-leggeri di default + estensione `TaskCategory` + cablaggio end-to-end (`preRouter` → `modelAvailability` → `useAppStore`/`syndNetworkClient` → `server/index.js`) | Medio | test di assegnazione ruolo↔tier + test live WS coordinatore |
| **3 (B)** ✅ FATTO | `maxParamsUsable` (VRAM+RAM) + offload (`num_gpu` deterministico su VRAM totale) + routing task-aware (`interactive` vs `agentic`); dichiarazione capacità con offload nella registration (`core/src/sharing.rs` + `server/index.js`) | Medio | test su profili hardware (Tier B 6GB+16GB → 7B interactive / 14B Q4 agentic) + soglia `MIN_AGENTIC_OFFLOAD_TOK_PER_SEC` |
| **4 (D)** ✅ FATTO | Ensemble/MoA con oracolo deterministico (`ensembleOracle.ts` + fan-out `ensemble: true` su `server/index.js` + integrazione Agent Mode in `useAppStore.ts`) | Medio-alto | test di convergenza su bug-fix con test suite + deduplica + verifier safety + test live WS |
| **5 (E)** ✅ FATTO | Incentivi per contributo accettato (`incentives.ts` + uplift ruoli/offload + `acceptContributionBonusTx` zero-sum idempotente su `server/index.js` + segnalazione post-oracolo in `useAppStore.ts`) | Basso | test unitari incentivi + test live WS/HTTP ledger, idempotenza e conservazione SYND |
| **—** | **(C) sharding distribuito** — *stella polare, non in questa iterazione* | Alto | — |

**Ordine raccomandato:** 0 → 1 → 2 → 3 → 4 → 5. La fase 0 abilita tutto senza cambiare comportamenti (safe); la fase 1 rimuove l'imbuto con effetto immediato.

---

## 5. Criteri di successo complessivi

- **A:** un task monomodale non è mai declassato a ≤4B se un host idoneo può reggere il modello scelto; i Tier C sono eleggibili per i task a loro adatti.
- **B:** un Tier B (6GB VRAM + 16GB RAM) esegue un 14B Q4 su task agentico.
- **D:** l'esito ensemble batte il singolo proposer sul tasso di convergenza (test suite verde).
- **E:** il contributo di un Tier C è remunerato in proporzione al valore accettato.
- **Trasversale:** la modellazione della capacità è in **una sola** fonte di verità, testata.

---

## 6. Stella polare (fuori scope): Pillar C — inferenza distribuita

L'unico modo perché un nodo **esegua letteralmente** un modello che non entra nella sua memoria è lo **sharding** del modello su più nodi (pipeline/tensor parallel; backend RPC di llama.cpp). Rischi alti (banda LAN/WAN, latenza, fault tolerance). Va affrontato **dopo** che A/B/D hanno reso sana la base e la leaderboard pubblica già capability + tok/s reali. **Non in questa iterazione.**

---

## 7. Decisioni aperte

1. **Collocazione di `CapabilityEnvelope`.** (a) modulo TS unico nel frontend `src/utils/nodeCapability.ts` *(raccomandato per la fase 0–1)*; (b) porting in `core` (Rust) per decisioni autonome del sidecar; (c) condivisione col coordinatore (`server/index.js`, che già calcola Tier/TFLOPS). Le tre non si escludono: si può partire da (a) e migrare a (b/c) quando serve.
2. **Soglia di decomponibilità di un task** (quando una richiesta va in SwarModal vs monomodale): riusare `allowSwarmDecomposition` o alzare l'asticella?
3. **Tolleranza di velocità dell'offload** (Pillar B): quanto tok/s minimo accettare per un task agentico?
4. **Remunerazione per contributo (Pillar E):** definire cosa conta come "contributo accettato" (candidato verde? shard? embedding?), prima di toccare il ledger.

---

## 8. Verifica (green gate)

Nessuna modifica a runtime sandbox/guardie. Il gate resta:

```bash
# frontend React (routing/modello) — nuovi test per nodeCapability e per il router
npx tsc --noEmit -p tsconfig.json
node --test src/utils/__tests__/*.test.mjs
# core (se toccato: registration capaciità/offload)
cd core && cargo test --lib && cargo build
```

Baseline verde aggiornata (post-Fase 5): core **112**, src-tauri **15**, extension **52**, frontend **116** test; `tsc` e test live server puliti.

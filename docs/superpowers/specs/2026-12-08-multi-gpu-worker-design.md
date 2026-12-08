# Design Spec — Modulo 2: Supporto Worker Server Multi-GPU (vLLM / OpenAI-Compatible & Headless CLI)

**Data:** 2026-12-08  
**Scope:** Seconda parte della roadmap `1 -> 2 -> 3` (1. RAG semantico locale [completato], 2. Worker Server Multi-GPU, 3. Fine-Tuning LoRA/QLoRA locale + remoto).  
**Stato:** Pronto per approvazione.

---

## 1. Obiettivo e Motivazione

Oggi Syndicate AI presenta tre limiti sui sistemi e server multi-GPU:
1. **`detect_gpu`** (`src-tauri/src/main.rs`) legge solo la prima riga di `nvidia-smi`: un server con 4× RTX 4090 viene registrato come singola GPU (24 GB anziché 96 GB, `gpuCount = 1`).
2. **Solo protocollo Ollama**: `check_ollama_status`, `list_models`, `generate_code` e `execute_worker_task` parlano solo `/api/tags` e `/api/generate`; non possono collegarsi a engine PyTorch multi-GPU ad alta concorrenza come **vLLM** o **SGLang** (`/v1/models`, `/v1/chat/completions`).
3. **Coordinatore (`server/index.js`) e assenza di worker headless**: `getMaxSafeParamsForNode` arriva al massimo a `34B`, `filterFastWorkerPool` e `selectDistinctWorkers` bloccano tutti i nodi a `3` job / 1 slot per nodo nello Swarm, `matchWorkerModel` / `selectSwarmDispatchModel` non gestiscono bene ID HuggingFace di vLLM (es. `Qwen/Qwen2.5-Coder-32B-Instruct-AWQ`), e un server Linux headless non ha un daemon CLI E2E.

**Obiettivo del Modulo 2:** abilitare sia workstation desktop multi-GPU (App Tauri) sia server Linux/Docker headless (Worker CLI Node.js) a condividere potenza multi-GPU via **Ollama** o **vLLM / SGLang / OpenAI-compatible** in modo retrocompatibile e cifrato E2E.

### Non-obiettivi (per questo modulo)
- Nessun avvio automatico di container Docker NVIDIA dall'app desktop.
- Nessun training LoRA/QLoRA (riservato al Modulo 3).

---

## 2. Architettura del Sistema Multi-GPU

```
[Server / Workstation Multi-GPU]
  ├── Engine locale: Ollama (:11434) OPPURE vLLM / SGLang / LM Studio (:8000, OpenAI /v1)
  │
  ├── Opzione A: Desktop App (src-tauri/src/main.rs)
  │     • `detect_gpu` aggrega tutte le GPU NVIDIA / macOS -> total_vram_gb, gpu_count, gpu_name
  │     • Probing automatico backend (`/api/tags` vs `/v1/models`) + optional Bearer API key
  │     • Streaming unificato per `generate_code` & `execute_worker_task` (Ollama NDJSON o OpenAI SSE)
  │
  └── Opzione B: Headless CLI (`server/worker-headless.mjs`)
        • Zero WebView / Tauri richiesta (Node >= 20/22 con `crypto.subtle` nativo + `ws`)
        • Rileva multi-GPU via `nvidia-smi`, salva identità ECDSA P-256 + nodeId su JSON locale (`0600`)
        • Loop HTTP `/heartbeat` (5s) + WebSocket `/ws` (`worker-hello` + watchdog 25s)
        • Esegue fino a `maxConcurrentJobs` job paralleli con cifratura E2E ECDH/AES-256-GCM
              │
              ▼ WSS + E2E Ciphertext
[Coordinatore (`server/index.js`)]
  • Colonne SQLite idempotenti (`gpu_count`, `worker_backend`)
  • `getMaxSafeParamsForNode` esteso a >=40 GB (36B) e >=64 GB (74B)
  • `selectBestWorker` & `selectDistinctWorkers` abilitati a multi-slot batching su vLLM/multi-GPU
```

---

## 3. Specifiche Dettagliate e Decisioni Tecniche

### 3.1 Rilevamento Hardware Multi-GPU & Calcolo Lineare TFLOPS (`src-tauri/src/main.rs` & `server/index.js`)

1. **Aggregazione multi-GPU & TFLOPS lineari *(scelta risolutiva anti-errore quadratico)*:**
   - `parse_nvidia_smi_csv(stdout: &str) -> Option<(String, f64, usize)>` somma la VRAM di tutte le GPU valide (`> 0 MB`) in `gpu_vram_gb` (es. 4× RTX 4090 -> `96.0 GB`, `gpu_count = 4`, `gpu_name = "4× NVIDIA GeForce RTX 4090"`). Se le GPU sono eterogenee formatta `"NVIDIA RTX 4090 + 1 GPU"`. Con 1 sola GPU mantiene il nome identico di prima.
   - Poiché `estimate_gpu_tflops(gpu_name, gpu_vram_gb)` (in `main.rs`) e `estimateGpuTflops(gpuName, gpuVramGb)` (in `server/index.js`) calcolano **già** `total_vram_gb * tflops_per_gb`, **NON** si rimoltiplica per `gpu_count` (evitando una scala quadratica errata `gpu_count^2`). I TFLOPS restano esattamente lineari con la VRAM totale aggregata (es. 4× 4090 = `96 * 2.8 = 268.8 TFLOPS`) sia su Rust sia su `server/index.js`.
   - `HardwareSpecs` aggiunge `gpu_count: usize` (`#[serde(default = "default_one")]`) e `worker_backend` opzionale; `calculateNodeComputeTflops` su `server/index.js` resta perfettamente allineato.
2. **Probing Automatico Backend (`Ollama` vs `OpenAI/vLLM`) + Streaming SSE:**
   - Helper `detect_engine_backend(client, endpoint, api_key)`: prova prima `GET {endpoint}/api/tags` (Ollama, timeout breve) e in fallback `GET {endpoint}/v1/models` (OpenAI-compatible `vLLM`/`SGLang`/`LM Studio`, con opzionale header `Authorization: Bearer <api_key>`).
   - `check_ollama_status`, `list_models`, `generate_code` ed `execute_worker_task` supportano entrambi i backend: su OpenAI usano `POST {endpoint}/v1/chat/completions` (`stream: true`), leggendo chunk SSE `data: {...}` fino a `data: [DONE]` ed emettendo `ollama-chunk` / `worker-task-chunk` identici.
   - Il supporto Bearer API key opzionale è disponibile sia su headless CLI (`--api-key` / `SYND_ENGINE_API_KEY`) sia su `SettingsModal` / `useAppStore` (`engineApiKey` salvato in `localStorage`) in Tauri nativo (fallback browser resta su fetch locale).

### 3.2 Coordinatore Multi-GPU, Fan-Out & Normalizzazione Modelli (`server/index.js` & `modelAvailability.ts`)

1. **Schema DB & Fonte di Verità Live:**
   - Migrazione idempotente su `nodes`: `gpu_count INTEGER DEFAULT 1`, `worker_backend TEXT DEFAULT 'ollama'`.
   - `/register` accetta `gpuCount` (clamp `1..32`) e `workerBackend`.
   - **`worker-hello` è fonte di verità in tempo reale** per `workerBackend` (`'ollama' | 'vllm' | 'sglang' | 'openai'`), `gpuCount` e `maxConcurrentJobs` (inviato da `syndNetworkClient.ts` e `worker-headless.mjs` senza appesantire `start_sharing_mode`).
   - Calcolo `maxConcurrentJobs` lato coordinatore (clamp `1..16`): se il backend è `vllm`/`sglang`/`openai` e `gpuCount > 1 || gpuVramGb >= 24` -> `Math.min(16, Math.max(4, gpuCount * 3))`; se desktop `ollama` -> resta protetto a `3` (oppure `4` se multi-GPU dedicato `gpuCount > 1`).
2. **Swarm Fan-Out Multi-Slot & Modelli `70B+`:**
   - `getMaxSafeParamsForNode`: `if (vram >= 64) return 74; if (vram >= 40) return 36;` prima delle soglie esistenti (`20 -> 34`, `12 -> 16`, ecc.).
   - `filterFastWorkerPool`: usa `c.maxConcurrentJobs` invece di `3` fisso.
   - `compareRankedWorkers`: per backend con PagedAttention/continuous batching (`vllm`/`sglang`/`openai`), il divisore per job attivi è `1 + busyCount * 0.25` (anziché `0.65`) con soglia `busyCount < c.maxConcurrentJobs`.
   - **`selectDistinctWorkers` (Swarm):** assegna sempre **prima** i nodi fisici distinti disponibili; se restano subtask e ci sono nodi batching `vllm`/`sglang`/`openai` (o multi-GPU) con capacità libera (`maxConcurrentJobs - busyCount`), permette di assegnare fino a `4` slot paralleli per nodo ad alta concorrenza, evitando di bloccare uno Swarm 3-branch quando è online un singolo potente server 4× GPU! (`dispatchNextQueuedSwarmSubtask` rispetta `maxConcurrentJobs` del worker invece di bloccare su `worker.busyJobs.size >= 1`).
3. **Matching Modelli Cross-Format (`HuggingFace ID` vs `Ollama tag`) & Swarm No-Downgrade:**
   - Aggiornato `extractModelParamB` / `extractModelParamBillions` senza lookbehind (Safari Monterey safe): `(?:^|[:\-_/])(\d+(?:\.\d+)?)b(?:$|[^a-z0-9])`, riconoscendo sia `qwen2.5-coder:32b` sia `Qwen/Qwen2.5-Coder-32B-Instruct-AWQ` / `Llama-3.3-70B-Instruct`.
   - `matchWorkerModel` (`server/index.js`) e `modelNameMatches` (`modelAvailability.ts`) provano prima match esatto/`:latest`, poi una chiave normalizzata (rimuovendo prefisso `org/`, suffissi `-instruct`, `-chat`, `-awq`, `-gptq`, `-fp8`, `-gguf`, e normalizzando `-`/`:`).
   - `selectSwarmDispatchModel`: NON fa più downgrade a `3B/4B` compatti quando i worker veloci online hanno tutti `gpuVramGb >= 16` o ospitano modelli `14B–70B` compatibili con il modello selezionato.

### 3.3 Worker CLI Headless per Server Linux/Docker (`server/worker-headless.mjs`)

- Posizionato in `server/worker-headless.mjs` (usa `ws` già presente in `server/package.json` + Node built-in `node:crypto`, `node:fs`, `node:os`, `node:child_process`, zero nuove dipendenze). Script `"worker": "node worker-headless.mjs"` in `server/package.json`.
- CLI flags / env vars: `--server` (`SYND_SERVER_URL`), `--engine-url` (`SYND_ENGINE_URL`, auto-probe `:8000` poi `:11434`), `--api-key` (`SYND_ENGINE_API_KEY`), `--name`, `--state-file` (`~/.syndai-headless-worker.json`, permessi `0600`), `--max-concurrent`.
- Identità ECDSA P-256 + cifratura E2E ECDH P-256 / HKDF-SHA256 / AES-256-GCM tramite `globalThis.crypto.subtle` compatibile byte-per-byte con `src/utils/e2eCrypto.ts` e `src/utils/nodeIdentity.ts`.
- Watchdog WS 25s + HTTP heartbeat 5s + refresh modelli 30s + cancellazione `worker-task-cancel`.

---

## 4. Strategia di Verifica

1. **Test Rust (`cargo test`):** `parse_nvidia_smi_csv` (1 GPU, 4× identiche, miste, output vuoto), calcolo lineare TFLOPS, parser SSE OpenAI `/v1/chat/completions`, rilevamento backend.
2. **Test Coordinatore & Worker Headless (`node server/test-multigpu-and-e2e.mjs`):**
   - Registrazione `4× RTX 4090` (`96 GB`, `vllm`), `getMaxSafeParamsForNode` (`74B`), matching cross-format (`Qwen/Qwen2.5-Coder-32B-Instruct-AWQ` ↔ `qwen2.5-coder:32b`), multi-slot `selectDistinctWorkers` su singolo server vLLM, handshake & decifratura E2E reale tra client WebCrypto e `worker-headless.mjs` con mock SSE OpenAI server locale.
3. **Frontend TypeScript, Safari lookbehind & Build (`npx tsc --noEmit && npm run build`).**

# Multi-GPU Server Worker (Modulo 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Abilitare il supporto completo per server e workstation multi-GPU tramite rilevamento aggregato (`nvidia-smi` multi-linea, VRAM sommata e TFLOPS lineari), backend OpenAI-compatible (`vLLM` / `SGLang`), routing coordinatore fino a `74B` / fan-out multi-slot e worker CLI headless E2E cifrato.

**Architecture:** `src-tauri/src/main.rs` somma tutte le GPU rilevate e aggiunge un adattatore OpenAI-compatible (`/v1/models` + `/v1/chat/completions` streaming SSE) a fianco di Ollama mantenendo retrocompatibilità totale. `server/index.js` gestisce `gpuCount`, `workerBackend`, `maxConcurrentJobs`, matching modelli HuggingFace↔Ollama e fan-out multi-slot per server batching vLLM/SGLang. `server/worker-headless.mjs` consente a qualsiasi server Linux GPU headless di unirsi alla rete SYND via WebSocket cifrato E2E senza GUI Tauri.

**Tech Stack:** Rust (`reqwest`, `serde`, `futures_util`, `tokio`), Node.js `22+` (`ws`, WebCrypto `globalThis.crypto.subtle`), TypeScript/React/Zustand.

**Spec:** [2026-12-08-multi-gpu-worker-design.md](file:///Users/lucaperini/Desktop/SyndAI/docs/superpowers/specs/2026-12-08-multi-gpu-worker-design.md)

## Global Constraints

- TFLOPS strettamente **lineari** su VRAM totale aggregata (`VRAM_totale * fattore`), mai quadratici (`gpu_count^2`).
- Zero nuovi crate Rust in `Cargo.toml` e zero nuove dipendenze npm in `server/package.json`.
- Zero regex lookbehind (`(?<=...)`, `(?<!...)`) in `src/` per compatibilità macOS Monterey `12.7.6`.
- Retrocompatibilità garantita verso client `<= 0.1.43` (campi opzionali con default sicuri `gpuCount = 1`, `workerBackend = "ollama"`).
- Non eseguire bump versione, `tauri build`, commit o deploy finché tutti i moduli e le verifiche non sono completati o richiesti dall'utente.

## Review Focus

- **Parser `nvidia-smi` su rig eterogenei o output vuoto/errore:** `parse_nvidia_smi_csv` in Rust e Node deve ignorare righe malformate/NaN, formattare `N× Modello` per GPU identiche e `Modello1 + N GPU` per miste.
- **SSE OpenAI spezzato tra chunk TCP:** `data: {...}` può arrivare frammentato tra due chunk di rete o contenere più righe in un solo chunk; il buffer di linea deve accumulare fino a `\n` e gestire `[DONE]` o JSON parziali senza perdere token.
- **Retrocompatibilità `execute_worker_task` / `generate_code` su Ollama esistente:** le firme Tauri aggiungono solo parametri opzionali (`engine_api_key: Option<String>`), quindi chiamate esistenti continuano a funzionare invariate.
- **Matching HuggingFace ↔ Ollama senza falsi positivi:** `qwen2.5-coder:7b` deve fare match con `Qwen/Qwen2.5-Coder-7B-Instruct-AWQ` ma **NON** con `qwen2.5-coder:32b` (le dimensioni parametri `7b` vs `32b` devono corrispondere se entrambe presenti).
- **Concorrenza multi-slot Swarm su vLLM:** `dispatchNextQueuedSwarmSubtask` deve controllare `worker.busyJobs.size < maxConcurrentJobs` e mantenere distinta l'esclusione errori ramo (`failedWorkerIds`) per non riassegnare un ramo fallito allo stesso worker.

---

### Task 1: Multi-GPU & Adattatore OpenAI/vLLM in Rust (`src-tauri/src/main.rs`)

**Files:**
- Modify: `src-tauri/src/main.rs` (`OllamaStatus`, `HardwareSpecs`, `detect_gpu`, `check_ollama_status`, `list_models`, `generate_code`, `execute_worker_task`, `#[cfg(test)] mod tests`)

- [ ] **Step 1: Scrivere unit test in `src-tauri/src/main.rs` per `parse_nvidia_smi_csv`, `extract_openai_sse_delta` e linearità TFLOPS multi-GPU**
- [ ] **Step 2: Eseguire `cargo test --manifest-path src-tauri/Cargo.toml` e verificarne il fallimento TDD Red**
- [ ] **Step 3: Implementare `parse_nvidia_smi_csv`, `gpu_count` su `HardwareSpecs` (lineare su TFLOPS), probing `/api/tags` vs `/v1/models`, `backend` su `OllamaStatus`, `engine_api_key: Option<String>` e streaming SSE `/v1/chat/completions` in `generate_code` & `execute_worker_task`**
- [ ] **Step 4: Eseguire `cargo test --manifest-path src-tauri/Cargo.toml` (TDD Green)**

---

### Task 2: Coordinatore Multi-GPU, Fan-Out Multi-Slot & Matching Modelli (`server/index.js`)

**Files:**
- Modify: `server/index.js`
- Create: `server/test-multigpu-and-e2e.mjs`

- [ ] **Step 1: Scrivere i test del coordinatore in `server/test-multigpu-and-e2e.mjs` (`getMaxSafeParamsForNode` fino a `74B`, `matchWorkerModel` HuggingFace↔Ollama senza collisioni `7b`/`32b`, `selectDistinctWorkers` multi-slot per vLLM, `filterFastWorkerPool` con `maxConcurrentJobs > 3`)**
- [ ] **Step 2: Eseguire `node server/test-multigpu-and-e2e.mjs` e verificarne il fallimento TDD Red**
- [ ] **Step 3: Implementare in `server/index.js` migrazioni DB `gpu_count` & `worker_backend`, `/register`, `worker-hello`, `serializeNode`, `getMaxSafeParamsForNode` (>=64GB -> 74B), `normalizeModelKey` + `matchWorkerModel`, `compareRankedWorkers` batching-aware, `selectDistinctWorkers` & `dispatchNextQueuedSwarmSubtask` multi-slot**
- [ ] **Step 4: Eseguire `node server/test-multigpu-and-e2e.mjs` e tutti i `server/test-*.mjs` esistenti (TDD Green)**

---

### Task 3: Headless Server Worker CLI (`server/worker-headless.mjs`, `server/package.json`)

**Files:**
- Create: `server/worker-headless.mjs`
- Modify: `server/package.json` (`"worker": "node worker-headless.mjs"`)
- Modify: `server/test-multigpu-and-e2e.mjs` (aggiungere test roundtrip E2E cifrato reale contro server HTTP mock SSE OpenAI)

- [ ] **Step 1: Aggiungere a `server/test-multigpu-and-e2e.mjs` i test unitari/integrazione per `parseNvidiaSmiCsv`, deriva chiavi E2E compatibile byte-per-byte con `e2eCrypto.ts` (`HKDF-SHA256` + `AES-256-GCM`), e streaming SSE contro mock `/v1/chat/completions`**
- [ ] **Step 2: Eseguire il test e confermare fallimento prima di creare `worker-headless.mjs` (TDD Red)**
- [ ] **Step 3: Implementare `server/worker-headless.mjs` (esportando pure helpers testabili + CLI entrypoint guardato da `isMain`) con rilevamento multi-GPU, identità ECDSA P-256 persistita (`0600`), heartbeat 5s, WebSocket `worker-hello` + watchdog 25s, ed esecuzione concorrente Ollama / OpenAI SSE**
- [ ] **Step 4: Eseguire `node server/test-multigpu-and-e2e.mjs` (TDD Green)**

---

### Task 4: Frontend Types, Matching, Store & UI Multi-GPU (`src/`)

**Files:**
- Modify: `src/types/index.ts`, `src/utils/modelAvailability.ts`, `src/services/tauriBridge.ts`, `src/services/syndNetworkClient.ts`, `src/store/useAppStore.ts`, `src/components/SettingsModal.tsx`, `src/components/NetworkDashboard.tsx` (o view nodi esistente), `src/i18n/translations.ts`

- [ ] **Step 1: Aggiornare `modelAvailability.ts` (`extractModelParamBillions`, `modelNameMatches` cross-format lookbehind-free, `selectSwarmDispatchModel` no downgrade su nodi `>=16GB`) e aggiungere test JS dedicati**
- [ ] **Step 2: Aggiornare `types/index.ts`, `tauriBridge.ts`, `syndNetworkClient.ts` (`gpuCount`, `workerBackend`, `maxConcurrentJobs` in `worker-hello`), `useAppStore.ts` (`engineApiKey`), `SettingsModal.tsx` (campo API Key opzionale + badge multi-GPU/backend) e lista nodi con badge `4× GPU` / `vLLM`**
- [ ] **Step 3: Eseguire verifica completa (`cargo test`, `server/test-*.mjs`, check Safari lookbehind, `npx tsc --noEmit`, `npm run build`)**


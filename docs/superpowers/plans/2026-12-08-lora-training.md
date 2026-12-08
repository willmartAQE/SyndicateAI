# LoRA & QLoRA Fine-Tuning (Modulo 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrare una pipeline completa di Fine-Tuning **LoRA / QLoRA** eseguibile in locale (PyTorch CUDA/MPS + merge GGUF -> `ollama create`) oppure come **job remoto cifrato E2E** via coordinatore verso nodi GPU `trainingReady` con ritorno dell'adattatore PEFT compatto (`<= 3 MB`/chunk) e mutua esclusione VRAM GPU.

**Architecture:** Un singolo script Python canonico (`scripts/train_lora.py`) viene riusato sia dall'app desktop Tauri (`src-tauri/src/trainer.rs` via `include_str!`) sia dal worker CLI Linux (`server/worker-headless.mjs`). Il coordinatore (`server/index.js`) gestisce `trainingCapable` / `trainingReady` disaccoppiato da `ollamaRunning`, garantisce mutua esclusione tra inferenza e training (`busyTrainingJobId`), verifica allowlist modelli sicuri e crediti minimi (`2.0 SYND`), e trasporta dataset + chunk adattatore interamente cifrati E2E. La UI vive in un 4° tab dedicato (`Fine-Tuning LoRA`) dentro `SettingsModal.tsx`.

**Tech Stack:** Python (`torch`, `transformers`, `peft`, `trl`, `bitsandbytes`, `unittest`), Rust (`tauri`, `serde`, `tokio`), Node.js (`server/index.js`, `worker-headless.mjs`), TypeScript / React / Zustand.

**Spec:** [2026-12-08-lora-training-design.md](file:///Users/lucaperini/Desktop/SyndAI/docs/superpowers/specs/2026-12-08-lora-training-design.md)

## Global Constraints

- Nessun trasferimento di pesi fusi multi-GB attraverso WebSocket/Fly.io: trasferire via E2E solo dataset + archivio adattatore PEFT compatto (`tar.gz`) a chunk `<= 3 MB`.
- `trust_remote_code=False` sempre su worker remoti; allowlist prefissi HF sicuri (`Qwen/Qwen2.5`, `Qwen/Qwen3`, `meta-llama/Llama-3`, `mistralai/`, `google/gemma`, `deepseek-ai/`, `codellama/`, `bigcode/`).
- Mutua esclusione rigorosa GPU: nessun job di inferenza può essere assegnato a un worker mentre `busyTrainingJobId !== null`, e nessun training parte se `busyJobs.size > 0`.
- `hfToken` mai passato come argomento CLI né stampato in log/errori; solo via config privata o env temporanea rimossa a fine run.
- Zero regex lookbehind in `src/` (Safari Monterey `12.7.6`); nessun bump/commit/deploy finché non richiesto.

## Review Focus

- **Ollama moderno senza `ADAPTER`:** per importare in Ollama (`v0.30.7`) usare solo `FROM <merged.gguf>` dopo merge reale; per adattatori ricevuti da remoto offrire azione 1-click `merge_lora_adapter_to_ollama` quando PyTorch/HF locale è disponibile o uso diretto con `vLLM --enable-lora`.
- **Fallback QLoRA su Apple Silicon MPS:** se l'utente seleziona `qlora` su Mac Apple Silicon senza CUDA (`cudaAvailable: false, mpsAvailable: true`), fare downgrade automatico sicuro a `lora` fp16 con evento di warning esplicito invece di crashare su `bitsandbytes`.
- **Proporzionalità crediti su annullamento/caduta training remoto:** `training-cancel` e `cleanupWorkerDisconnect` devono regolare i crediti per i secondi trascorsi (`elapsedSec * tierFactor`) entro il saldo del richiedente e `maxDurationSec`.
- **Dimensione dataset/chunk e pulizia temp config con `hfToken`:** rimuovere file temporanei di config (`try/finally`) anche in caso di errore/cancellazione su entrambi `trainer.rs` e `worker-headless.mjs`.
- **Auto-raccolta dataset senza file spazzatura:** salvare `.syndai/training-dataset.jsonl` solo su `acceptAllAgentChanges` quando ci sono modifiche reali e contenuto non vuoto (escluso `.syndai/` stesso).

---

### Task 1: Runner Python Canonico (`scripts/train_lora.py`, `scripts/test_train_lora.py`)

**Files:**
- Create: `scripts/test_train_lora.py`
- Create: `scripts/train_lora.py`

- [ ] **Step 1: Scrivere `scripts/test_train_lora.py` con test `unittest` (zero dipendenza da PyTorch installato) per:**
  - normalizzazione dataset JSONL multi-formato (`messages`, `instruction/input/output`, `prompt/completion`, skip righe invalide),
  - validazione allowlist HF & divieto `trust_remote_code`,
  - Auto-fallback QLoRA -> LoRA quando `has_cuda=False` & `has_mps=True`,
  - `--probe` CLI output JSON valido,
  - `--mode train --dry-run` che scrive eventi JSON `progress`, produce archivio `adapter.tar.gz` e `manifest.json` senza loggare `hfToken`.
- [ ] **Step 2: Eseguire `python3 -m unittest scripts/test_train_lora.py` e confermare fallimento TDD Red**
- [ ] **Step 3: Implementare `scripts/train_lora.py`**
- [ ] **Step 4: Eseguire `python3 -m unittest scripts/test_train_lora.py` (TDD Green)**

---

### Task 2: Backend Rust Trainer & Dataset (`src-tauri/src/trainer.rs`, `src-tauri/src/main.rs`)

**Files:**
- Create: `src-tauri/src/trainer.rs`
- Modify: `src-tauri/src/main.rs` (`mod trainer;` + handler registration)

- [ ] **Step 1: Scrivere unit test in `src-tauri/src/trainer.rs::tests` per parsing dataset JSONL, append/dedup `.syndai/training-dataset.jsonl`, allowlist HF, Modelfile generation `FROM <merged.gguf>`, creazione/estrazione `.tar.gz` adapter o directory salvata**
- [ ] **Step 2: Eseguire `cargo test trainer::tests` e confermare fallimento TDD Red**
- [ ] **Step 3: Implementare `src-tauri/src/trainer.rs` (`check_trainer_environment`, `install_trainer_dependencies`, `get_project_dataset_stats`, `append_dataset_examples`, `export_project_dataset`, `run_local_lora_training`, `execute_worker_training_job`, `cancel_training_job`, `save_remote_lora_adapter`, `list_saved_adapters`, `merge_lora_adapter_to_ollama`) + registrazione in `src-tauri/src/main.rs`**
- [ ] **Step 4: Eseguire `cargo test --manifest-path src-tauri/Cargo.toml` (TDD Green)**

---

### Task 3: Coordinatore Training E2E & Headless Worker (`server/index.js`, `server/worker-headless.mjs`, `server/test-training-e2e.mjs`)

**Files:**
- Modify: `server/index.js`
- Modify: `server/worker-headless.mjs`
- Create: `server/test-training-e2e.mjs`

- [ ] **Step 1: Scrivere `server/test-training-e2e.mjs` coprendo:**
  - `trainingReady` disaccoppiato da `workerReady` (`ollamaRunning: false` ma `--enable-trainer` attivo!),
  - mutua esclusione VRAM (`busyTrainingJobId` esclude il nodo da `selectBestWorker` / `selectDistinctWorkers`; `busyJobs.size > 0` rifiuta `training-request`),
  - sicurezza crediti minimi (`< 2.0 SYND` rifiutato) & model allowlist (`evil/custom-code` rifiutato),
  - esecuzione reale cifrata E2E di un `training-request` con `worker-headless.mjs --enable-trainer` (`--dry-run` trainer test mock), streaming `training-progress`, ricezione chunk `training-artifact-chunk`, ricomposizione byte-per-byte `adapter.tar.gz`, e settlement proporzionale su completamento e su cancellazione!
- [ ] **Step 2: Eseguire `node server/test-training-e2e.mjs` e confermare TDD Red**
- [ ] **Step 3: Implementare il protocollo `training-*` + mutua esclusione + settlement in `server/index.js` e il handler `--enable-trainer` / `worker-training-assign` in `server/worker-headless.mjs`**
- [ ] **Step 4: Eseguire `node server/test-training-e2e.mjs` e tutte le `server/test-*.mjs` (TDD Green)**

---

### Task 4: Frontend Types, Bridge, Store & Tab `Fine-Tuning LoRA` (`src/`)

**Files:**
- Modify: `src/types/index.ts`, `src/services/tauriBridge.ts`, `src/services/syndNetworkClient.ts`, `src/store/useAppStore.ts`, `src/i18n/translations.ts`, `src/components/SettingsModal.tsx`, `src/components/NetworkPanel.tsx`, `src/App.tsx`

- [ ] **Step 1: Aggiungere tipi `TrainerEnvironmentStatus`, `DatasetStats`, `TrainingJobConfig`, `TrainingProgressEvent`, `TrainingJobResult`, `SavedLoraAdapter`, e campi `trainingReady` / `trainingBackends` su `LeaderboardEntry`**
- [ ] **Step 2: Esporre wrapper in `tauriBridge.ts` (incluso listener progress/log e fallback browser puliti) e metodi `dispatchRemoteTraining` / `cancelTraining` + handler worker remoto opt-in in `syndNetworkClient.ts`**
- [ ] **Step 3: Aggiungere stato/azioni training e auto-raccolta dataset su `acceptAllAgentChanges` in `useAppStore.ts`, oltre a sync `trainingCapable` in `App.tsx`**
- [ ] **Step 4: Aggiungere il 4° tab **`Fine-Tuning LoRA`** in `SettingsModal.tsx` (stato Python/GPU, setup venv, dataset, avvio training Locale/Rete E2E, progress live, lista adattatori & `Fondi/Importa in Ollama`, toggle opt-in worker remoto) e badge `GPU Train` in `NetworkPanel.tsx`**
- [ ] **Step 5: Verificare tutto (`python3 -m unittest scripts/test_train_lora.py`, `cargo test`, `server/test-*.mjs`, lookbehind check Safari, `npx tsc --noEmit`, `npm run build`)**


# Design Spec — Modulo 3: Fine-Tuning LoRA & QLoRA (Locale + Job Remoto Distribuito)

**Data:** 2026-12-08  
**Scope:** Terza e ultima parte della roadmap `1 -> 2 -> 3` (1. RAG semantico locale [completato], 2. Worker Server Multi-GPU [completato], 3. Fine-Tuning LoRA/QLoRA locale + remoto).  
**Stato:** Approvato (Scelta consigliata).

---

## 1. Obiettivo e Vincoli Reali

Ollama recente (`v0.30.7+`) non supporta più l'istruzione `ADAPTER` nel `Modelfile` (`"LoRA adapters are no longer supported"`): per creare un modello in Ollama serve un file **`.gguf` completo fuso (`FROM ./merged.gguf`)**. Allo stesso tempo, il coordinatore Fly.io (`256 MB` RAM, WebSocket `maxPayload: 24 MB`) non può inoltrare file da 4–15 GB.

**Soluzione adottata (Scelta Consigliata):**
- **Training Locale (PC/Mac con GPU CUDA o Apple Silicon MPS):** esegue LoRA/QLoRA, unisce i pesi (`merge_and_unload`), esporta `.gguf` fuso e crea automaticamente il modello su Ollama (`FROM ./merged.gguf` + `ollama create`).
- **Training Remoto E2E (via Coordinatore):** qualsiasi nodo `trainingReady` (**`worker-headless.mjs --enable-trainer`** oppure App Desktop con **opt-in esplicito `allowRemoteTraining`**) riceve il dataset cifrato E2E, addestra l'adattatore LoRA/QLoRA e restituisce il solo **adattatore PEFT compatto** (`adapter_config.json` + `adapter_model.safetensors`, ~`15–40 MB` in archive `.tar.gz` a chunk cifrati E2E `<= 3 MB`).
  - L'adattatore salvato in `~/.syndai/adapters/<jobName>/` è subito utilizzabile con **vLLM (`--enable-lora`)**, oppure fuso in `.gguf` / `ollama create` sul nodo locale tramite azione dedicata 1-click (`merge_lora_adapter_to_ollama`) se il PC ha Python/pesi base HF.

### Non-obiettivi
- Nessun trasferimento di pesi fusi multi-GB attraverso WebSocket/Fly.io o bucket S3 esterni.
- Nessun pre-bundling di PyTorch (2–4 GB) dentro l'installer Tauri.

---

## 2. Architettura Generale & Sicurezza

### 2.1 Raccolta Dataset (`src-tauri/src/trainer.rs` & `useAppStore.ts`)
- Salvataggio automatico opzionale (attivo di default per i progetti Agent Mode quando l'utente clicca **"Accetta Tutto"** in `acceptAllAgentChanges`) in `<project_root>/.syndai/training-dataset.jsonl`.
- Supporto lettura/normalizzazione di 3 formati JSONL standard: `{ messages }`, `{ instruction, input, output }`, `{ prompt, completion }`.
- Esclusione automatica di `.syndai/training-dataset.jsonl` da `collect_indexable_files` (già coperto dall'esclusione `.syndai`!) e `.gitignore`.

### 2.2 Runner Python Canonico (`scripts/train_lora.py`)
- Embedding in Rust tramite `include_str!("../../scripts/train_lora.py")` materializzato in `~/.syndai/trainer/train_lora.py`, e riuso diretto da `server/worker-headless.mjs` (`../scripts/train_lora.py`).
- Modalità CLI:
  - `--probe`: ispeziona Python, `torch`, `cuda`, `mps`, `peft`, `transformers`, `trl`, `bitsandbytes`, `gguf` e VRAM GPU, stampando JSON su stdout.
  - `--mode train --config <path.json>`:
    - Normalizza dataset multi-formato; valida config (incl. `--dry-run` per test automatici senza scaricare pesi HF).
    - **Sicurezza**: forza `trust_remote_code=False` e accetta `hf_token` solo da file temporaneo o stdin/env privato (mai in args CLI o log).
    - **QLoRA (`load_in_4bit=True`, NF4, `bnb_4bit_compute_dtype=bfloat16/float16`)** su NVIDIA CUDA; su Apple Silicon MPS esegue **auto-fallback sicuro a LoRA fp16** segnalando il motivo nei progress event.
    - Salva sempre l'adattatore PEFT in `output_dir/adapter/` + archivio compatto `adapter.tar.gz`.
    - Se `merge_gguf: true` (modalità locale o esplicito): esegue `merge_and_unload()`, converte in `.gguf` (`llama.cpp` converter / `gguf` writer) o salva `merged_hf/` pronto per Ollama `FROM ...`.
  - `--mode merge --adapter-dir <dir> --base-model <hf> --output-gguf <out.gguf>`: fonde successivamente un adattatore ricevuto da remoto in GGUF locale.

### 2.3 Protocollo Coordinatore (`server/index.js`) & Worker Training Remoto
- **`worker-hello`**: aggiunge campi opzionali `trainingCapable: Boolean`, `trainingBackends: string[]`, `trainingVramGb: number`. `serializeNode` espone `trainingReady: Boolean(liveWorker && liveWorker.ws?.readyState === 1 && liveWorker.isSharing && liveWorker.trainingCapable)` (**disaccoppiato** da `ollamaRunning`, così un nodo headless `--enable-trainer` può fare solo training anche senza vLLM/Ollama acceso!).
- **Esclusività GPU / Mutua Esclusione VRAM:**
  - Quando un worker sta eseguendo un job di training (`liveWorker.busyTrainingJobId !== null`), **NON** riceve job di inferenza (`selectBestWorker` / `selectDistinctWorkers` / `selectFallbackWorkerForSwarm` lo saltano) finché il training non termina.
  - Analogamente, `selectTrainingWorker` accetta il nodo solo se `liveWorker.busyJobs.size === 0 && !liveWorker.busyTrainingJobId` (nessuna contesa VRAM -> niente crash OOM!).
- **Sicurezza Modelli, Crediti & Timeout:**
  - `ALLOWED_REMOTE_TRAINING_PREFIXES`: `Qwen/Qwen2.5`, `Qwen/Qwen3`, `meta-llama/Llama-3`, `mistralai/`, `google/gemma`, `deepseek-ai/`, `codellama/`, `bigcode/` (controllato su `training-request` lato coordinatore e worker).
  - Crediti minimi richiesti per avviare un `training-request`: almeno **`2.0 SYND`** (oppure `MIN_TRAINING_CREDITS_TO_ROUTE`) + tetto massimo durata `1800s` (30 minuti, o `maxDurationSec` scelto dall'utente).
  - Timeout inattività training: **`600_000 ms` (10 min)** azzerato ad ogni `worker-training-progress`.
  - **Settlement proporzionale anche su annullamento/disconnessione**: calcola `tf * elapsedSec` (con cap `requester.credits`) così i nodi GPU vengono sempre retribuiti per il compute effettivo erogato!
- **Trasferimento Adattatore E2E a Chunk:**
  - Frames: `training-request` -> `training-assigned` -> `training-payload` (dataset + hfToken opzionale cifrati E2E) -> stream `worker-training-progress` / `training-progress` -> `worker-training-artifact-chunk` / `training-artifact-chunk` (`<= 3 MB` base64 per frame, cifrati AES-256-GCM) -> `worker-training-complete` / `training-complete`.

### 2.4 Backend Tauri (`src-tauri/src/trainer.rs`), Client & UI (`SettingsModal.tsx` Tab `Fine-Tuning LoRA`)
- **Tauri (`trainer.rs`):**
  - `check_trainer_environment`, `install_trainer_dependencies`, `get_project_dataset_stats`, `append_dataset_examples`, `export_project_dataset`, `run_local_lora_training`, `cancel_training_job`, `save_remote_lora_adapter`, `merge_lora_adapter_to_ollama`.
  - Supporto anche a worker training remoto dentro Tauri (opt-in `allowRemoteTraining`, disabilitato di default su desktop per sicurezza GPU, eseguibile con `execute_worker_training_job` quando attivo + `busyJobs == 0`).
- **UI Tab `Fine-Tuning LoRA` in `SettingsModal.tsx`:**
  - Stato locale GPU/PyTorch + tasto `Setup Ambiente PyTorch` (solo su nodi con GPU CUDA/Apple Silicon) + toggle opt-in *"Consenti job training remoti"* (visibile su macchine GPU) + contatore `Nodi GPU training pronti in rete`.
  - Sezione Dataset (esempi in `.syndai/training-dataset.jsonl`, toggle auto-raccolta Agent Mode, importa `.jsonl`).
  - Sezione Addestramento (`Locale` vs `Rete GPU P2P`, Metodo `QLoRA 4-bit` / `LoRA`, Modello Base HF + Nome Modello Ollama target, `Rank`, `Epoche`, `Learning Rate`, `HF Token opzionale`), progress bar epoca/step/loss live, elenco adattatori salvati in `~/.syndai/adapters/` con azione `Fondi & Importa in Ollama`.

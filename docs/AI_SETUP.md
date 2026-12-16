# Setting up Syndicate AI (Agent & Headless Worker Guide)

This guide gives AI coding assistants (or developers on headless Linux/GPU servers) exact, idempotent setup commands for running Syndicate AI locally, connecting external inference engines (`Ollama`, `llama.cpp`, `Colibri`, `vLLM`, `LocalAI`), or contributing GPU compute to the decentralized P2P swarm.

## Ground rules

- **Ask before downloading large models** or installing OS packages (`apt`, `brew`, `winget`).
- **Zero cloud accounts or API keys** are required. Every model and coordinator runs locally or over anonymous ECDSA P2P identities (`node-id` stored without email/hostname).
- **Local `.part` downloads** for `.gguf` and speech models automatically support HTTP `Range` resume if interrupted.

---

## 1. Prerequisites Check

```bash
git --version
node -v        # Node.js 20 or 22 LTS
rustc --version # Only needed for building the Tauri desktop app from source
```

---

## 2. Clone & Install Dependencies

```bash
git clone https://github.com/willmartAQE/SyndicateAI.git
cd SyndicateAI
npm install
npm --prefix server install
```

Or launch directly via npm CLI (no repo clone required):

```bash
npx syndicate-ai
```

---

## 3. Supported Local Inference Backends

Syndicate AI auto-detects both Ollama and OpenAI-compatible servers:

| Backend | Default Endpoint | Notes |
| :--- | :--- | :--- |
| **Ollama** | `http://127.0.0.1:11434` | Native `/api/chat`, `/api/pull`, `hf.co/...` tag pulls |
| **Built-in `llama-server` (`llama.cpp`)** | `http://127.0.0.1:11435` | Zero Ollama needed; auto-launches any `.gguf` or HF URL from **Settings → General → Run .gguf** |
| **Colibri / vLLM / SGLang** | `http://127.0.0.1:8000` | Ideal for MoE NVMe offloading (`colibri serve`) or multi-GPU tensor parallelism |
| **LocalAI** | `http://127.0.0.1:8080` | OpenAI `/v1` drop-in |

---

## 4. Run a Headless P2P GPU Worker (Linux / macOS / Server)

Once an inference server is running on `:8000` (e.g., `vLLM` or `colibri serve`) or `:11434` (`Ollama`):

```bash
cd server
npm install --omit=dev
node worker-headless.mjs --help
```

Start sharing compute (with optional local LoRA trainer enabled):

```bash
node worker-headless.mjs \
  --server https://synd-ai-wm-01.fly.dev \
  --engine-url http://127.0.0.1:8000 \
  --enable-trainer
```

Flags:
- `--server <url>`: Primary coordinator (default: `https://synd-ai-wm-01.fly.dev`).
- `--engine-url <url>`: Local `vLLM`, `Colibri`, `SGLang`, `llama-server`, or `Ollama` base URL (auto-probes `:8000` then `:11434`).
- `--max-concurrent <n>`: Parallel micro-tasks (`1..16`).
- `--enable-trainer`: Enables E2E-encrypted distributed LoRA fine-tuning jobs via `scripts/train_lora.py`.

---

## 5. Run a Private / Federated Coordinator Node

You can run an independent coordinator (no central Fly.io dependency):

```bash
cd server
PORT=3001 PUBLIC_COORDINATOR_URL="https://coord.example.com" node index.js
```

Useful environment variables:
- `COORDINATOR_SEEDS`: Comma-separated list of known federated coordinator URLs exposed at `GET /peers/coordinators`.
- `DB_PATH`: SQLite ledger path (tracks anonymous node scores, `peer_trust`, and SHA-256 `receipt_hash` settlement proofs).

---

## 6. Offline Speech-to-Text Dictation (`Parakeet TDT 0.6B v3`)

In the desktop app (`Syndicate AI.app` / Linux / Windows), clicking the microphone button triggers an automatic one-time setup into `~/.synd-ai/` using **zero-cloud `sherpa-onnx` + `parakeet-tdt-0.6b-v3-int8`** (~640 MB, 25 European languages including English & Italian with automatic punctuation).

---

## 7. Run Full Verification Suite

```bash
cd src-tauri && cargo test
cd .. && node --test src/utils/__tests__/*.mjs
npx tsc --noEmit
for f in server/test-*.mjs; do node "$f" || exit 1; done
```


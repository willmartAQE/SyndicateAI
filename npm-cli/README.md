<p align="center">
  <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/logo.png" alt="Syndicate AI Logo" width="220" />
</p>

<h1 align="center">Syndicate AI — Unified Agent IDE, VS Code Extension &amp; Decentralized Vibe Coding</h1>

<p align="center">
  <em>SYND: The Alliance They Can’t Control. One Machine is a Tool. The Syndicate is a Weapon.</em>
</p>

---

**Syndicate AI** (`v0.1.63`) is a cross-platform desktop IDE (**macOS**, **Windows**, **Linux**) and **VS Code / Open VSX extension** (`syndicate-ai.syndicate`) powered by a shared Rust sidecar (`syndicate-core`), **Tauri v2**, **React**, **Monaco Editor**, and **Ollama / vLLM / llama.cpp**. It combines a **Deterministic Senior Supervisor** (**2-Stage `Red-Before-Fix` Locked TDD**, **DAG Plan &amp; Execute**, **Live Coalesced Guard Cards**), **Hardware-Aware Task Routing (HATR)** with **Ensemble Mixture-of-Agents**, **Local Semantic RAG**, **Offline Voice Dictation**, **LoRA / QLoRA Fine-Tuning (local + P2P E2E)**, and **SYND Credits** — with **zero personal data** collected.

---

## Table of Contents

- [Quick Install (npm, Desktop & VS Code)](#quick-install-npm-desktop--vs-code)
- [Why Syndicate AI](#why-syndicate-ai)
- [Key Features (`v0.1.63`)](#key-features-v0163)
- [Security & Privacy Model](#security--privacy-model)
- [Tiering, HATR & SYND Credit Economy](#tiering-hatr--synd-credit-economy)
- [Headless Multi-GPU & Training Worker](#headless-multi-gpu--training-worker-linux-server)
- [Support & Donate](#support--donate)
- [License & Intellectual Property](#license--intellectual-property)

---

## Quick Install (npm, Desktop & VS Code)

```bash
npx syndicate-ai
# Or compile the native release desktop app directly:
npx syndicate-ai --build
```

- **Native Desktop Installers (`.dmg`, `.pkg`, `.exe`, `.msi`, `.rpm`, `.deb`, `.AppImage`)**: **[GitHub Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)**
- **VS Code Marketplace**: **[`syndicate-ai.syndicate`](https://marketplace.visualstudio.com/items?itemName=syndicate-ai.syndicate)**
- **Open VSX (Cursor / Windsurf / VSCodium)**: **[`syndicate-ai/syndicate`](https://open-vsx.org/extension/syndicate-ai/syndicate)**

---

## Why Syndicate AI

- **Deterministic Senior Supervisor Architecture**: Instead of trusting probabilistic LLM output blindly, the Rust/TS engine enforces universal DAG file-by-file execution (`50%+` smaller per-step prompt context), live deterministic guards (`API Contract`, `Test Contract`, `Symptom Masking`, `Content & Diff`, `Locked Test`), and a **2-Stage `Red-Before-Fix` TDD pipeline** that reproduces bugs on untouched code and locks the regression test read-only while fixing the source.
- **Hardware-Aware Task Routing (HATR) & Ensemble MoA**: Every node works above its hardware ceiling — per-file `FileTaskProfile` routing (`HeavyGeneration` on Tier S/A or Tier B `14B Q4` VRAM+RAM offload, `TestGeneration` on fast Tier B/C `1.5B–3.8B` models, `0`-token deterministic CPU lint fast-path), plus multi-proposer **Ensemble Mixture-of-Agents** filtered by the deterministic test-suite oracle.
- **100% Local-First & Zero Personal Data**: Run locally for **0 SYND** with zero cloud subscriptions or telemetry. Nodes authenticate via anonymous **ECDSA P-256** keys; P2P traffic is encrypted end-to-end (**ECDH P-256 + HKDF-SHA256 + AES-256-GCM**).

---

## Screenshots

<p align="center">
  <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/docs/screenshots/agent-chat.gif" alt="Syndicate AI — Live Agent Mode Demo" width="100%" />
</p>

| 3-Panel Agent IDE & Terminal Tests | Live Local Chat Demo |
| :---: | :---: |
| <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/docs/screenshots/agent-workspace.png" alt="3-Panel Agent IDE Workspace" width="100%" /> | <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/docs/screenshots/chat-video.gif" alt="Live Local Chat Demo" width="100%" /> |

---

## Key Features (`v0.1.63`)

- **3-Panel Agent IDE + Native VS Code Sidecar**: Shared `syndicate-core` JSON-RPC 2.0 Rust binary powers both the Tauri Desktop app and the native VS Code / Open VSX extension (with native VS Code Diff & Pseudoterminal integration).
- **2-Stage `Red-Before-Fix` TDD & Live Guard UX**: Stage 1 (`🔴`) isolates and confirms a failing regression test on untouched pre-fix code; Stage 2 (`🟢`) locks the test read-only and fixes only the source until the test suite passes, displaying coalesced `🛡️` shield cards whenever a deterministic guard blocks an unsafe LLM mutation.
- **Local Semantic RAG, Context Index & Offline Dictation**: Hybrid vector + BM25 index (`.syndai/rag-index.json`), `<= 4096 B` compressed terminal log summaries (`ctx_search`), native GGUF `llama-server` & zero-config UDP LAN mesh, plus offline Parakeet v3 voice dictation.
- **LoRA & QLoRA Fine-Tuning**: Train locally on CUDA or Apple Silicon MPS, or dispatch E2E-encrypted remote GPU fine-tuning with **SHA-256** dataset and `adapter.tar.gz` verification.

---

## Security & Privacy Model

- **Hardened Rust Sandbox (`core/src/sandbox.rs` & `paths.rs`)**: Confines all file operations inside `project_root`, blocks `.git`, `.ssh`, `.aws`, `.gnupg`, `.env*` (preserving `.env.example`/`.env.sample`/`.env.template`), `*.pem`, `*.key`, `id_rsa*`, and `*secret*` pre- and post-symlink canonicalization and inside CLI arguments/inline scripts, plus whitelists dev binaries without a shell.
- **P2P E2E + SHA-256 Settlement Receipts**: Ephemeral ECDH P-256 + HKDF-SHA256 + AES-256-GCM encryption, monotonic `jobId` anti-replay protection, decayed peer-trust circuit breakers, and SHA-256 settlement receipts.

---

## Tiering, HATR & SYND Credit Economy

Every new node receives **+20.0 SYND starter credits**. Sharing Mode accumulates passive Time-for-Compute credits every 5 seconds, and P2P inference settles zero-sum from requester to worker with **HATR Pillar E** role-parity uplift (for specialized `lint`/`test_gen`/`embedding` & `agentic` VRAM+RAM offload) plus deterministic **Accepted-Contribution Bonuses** (`+0.15` to `+0.45 SYND`) when a worker's candidate passes the requester's test oracle:

| Tier | Hardware Threshold | Sharing Reward | Base P2P Task Factor (`TF`) |
| :--- | :--- | :--- | :--- |
| **Tier S** | RAM `>= 64 GB` or VRAM `>= 24 GB` | `3.00 SYND / min` | `0.50 SYND / s` |
| **Tier A** | RAM `>= 32 GB` or VRAM `>= 12 GB` | `1.80 SYND / min` | `0.30 SYND / s` |
| **Tier B** | RAM `>= 16 GB` | `0.60 SYND / min` | `0.10 SYND / s` *(+ HATR offload/role uplift)* |
| **Tier C** | Other configurations | `0.30 SYND / min` | `0.05 SYND / s` *(+ HATR role uplift & oracle bonus)* |

---

## Headless Multi-GPU & Training Worker (Linux Server)

```bash
git clone https://github.com/willmartAQE/SyndicateAI.git
cd SyndicateAI/server && npm install --omit=dev
node worker-headless.mjs --server https://synd-ai-wm-01.fly.dev --engine-url http://127.0.0.1:8000 --enable-trainer
```

---

## Support & Donate

- **Ko-fi:** https://ko-fi.com/williammartin18336
- **Buy Me a Coffee:** https://buymeacoffee.com/syndicateai
- **thanks.dev:** https://thanks.dev/u/gh/willmartaqe

---

## License & Intellectual Property

- **License**: **[PolyForm Noncommercial License 1.0.0](https://github.com/willmartAQE/SyndicateAI/blob/main/LICENSE)** (`Copyright (c) 2026 Luca Perini` — see [NOTICE](https://github.com/willmartAQE/SyndicateAI/blob/main/NOTICE)).
- Personal, educational, and research use is permitted; commercial resale, paid SaaS/hosting, or monetized redistribution requires written permission. All **Syndicate AI / SYND** brand assets are reserved.

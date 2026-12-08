<p align="center">
  <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/logo.png" alt="Syndicate AI Logo" width="220" />
</p>

<h1 align="center">Syndicate AI — Unified Agent IDE &amp; Decentralized Vibe Coding</h1>

<p align="center">
  <em>SYND: The Alliance They Can’t Control. One Machine is a Tool. The Syndicate is a Weapon.</em>
</p>

---

**Syndicate AI** is a cross-platform desktop IDE (**macOS**, **Windows**, **Linux**) built with **Tauri v2**, **React**, **Rust**, **Monaco Editor**, and **Ollama / vLLM**. It combines an autonomous **3-Panel Coding Agent**, **Local Semantic RAG**, **Multi-GPU & Headless Server Workers**, **LoRA / QLoRA Fine-Tuning (local + P2P E2E)**, and **SYND Credits** — with **zero personal data** collected.

---

## Quick Install via npm

```bash
npx syndicate-ai
# Or compile the native release desktop app directly:
npx syndicate-ai --build
```

Native prebuilt installers (`.dmg`, `.pkg`, `.exe`, `.msi`, `.rpm`, `.deb`, `.AppImage`) are also published on **[GitHub Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)**.

---

## Why Syndicate AI

- **100% Local-First & Free**: Run models locally via Ollama or vLLM for **0 SYND** with zero cloud subscriptions or telemetry.
- **Zero Personal Data**: No accounts, emails, hostnames, IPs, or analytics. Nodes authenticate via anonymous **ECDSA P-256** keys; remote traffic is encrypted end-to-end (**ECDH P-256 + HKDF-SHA256 + AES-256-GCM**).
- **Local Semantic RAG**: Hybrid vector embeddings + BM25 code index stored per project in `.syndai/rag-index.json` with incremental hashing.
- **Multi-GPU & Headless CLI (`server/worker-headless.mjs`)**: Linear multi-GPU NVIDIA calibration, native vLLM / SGLang `/v1/chat/completions` streaming, and headless worker sharing.
- **LoRA & QLoRA Fine-Tuning**: Train locally on CUDA or Apple Silicon MPS (merged cleanly into Ollama `FROM`), or dispatch E2E-encrypted remote GPU fine-tuning returning compact PEFT adapters under strict VRAM mutual exclusion.

---

## Screenshots

<p align="center">
  <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/docs/screenshots/2.png" alt="Syndicate AI — Live Code Workspace" width="100%" />
</p>

| Workspace & Live Compute Power | Distributed Routing & Assembly Line |
| :---: | :---: |
| <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/docs/screenshots/1.png" alt="3-Column Workspace" width="100%" /> | <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/docs/screenshots/6.png" alt="Local / Auto / Net / Swarm Guide" width="100%" /> |

---

## Key Features

- **3-Panel Agent Workspace & Offline Monaco Diff**: Explorer, multi-tab Monaco Editor (red/green Diff Accept/Reject, `Cmd+K` inline edits), and bottom Sandboxed Terminal with 1-click AI error fixes.
- **`@mentions`, `.syndrules` & Cached Web/GitHub Reader**: Autocomplete `@file`, `@git-diff`, `@terminal`, `@rules`; fast Rust search (`search_in_files`); SSRF-safe cached Web & GitHub reader (5-min TTL, Markdown extraction, GitHub rate-limit reporting).
- **4 Routing Modes (`Local` / `Auto` / `Net` / `Swarm`)**: Distributed E2E micro-task Assembly Line with Foreman Shared Contract, auto-failover reassignment, live `tok/s` telemetry, and proportional settlement.
- **Fine-Tuning LoRA Tab & Auto-Dataset**: Collects verified Agent Mode diffs into `.syndai/training-dataset.jsonl`, supports local/remote LoRA & QLoRA training with live progress, and converts saved adapters into Ollama models.
- **Diagnostics**: Dark/Bright UI toggle + global **`Cmd+Shift+D` / `Ctrl+Shift+D`** Debug Console.

---

## Tiering & SYND Credit Economy

Every new node receives **+2.0 SYND starter credits**. Sharing Mode accumulates passive Time-for-Compute credits every 5 seconds, and P2P inference / remote LoRA training settles directly from requester to worker (`Worker TF × seconds`):

| Tier | Hardware Threshold | Sharing Reward | P2P Task Factor (`TF`) |
| :--- | :--- | :--- | :--- |
| **Tier S** | RAM `>= 64 GB` or VRAM `>= 24 GB` | `3.00 SYND / min` | `0.50 SYND / s` |
| **Tier A** | RAM `>= 32 GB` or VRAM `>= 12 GB` | `1.80 SYND / min` | `0.30 SYND / s` |
| **Tier B** | RAM `>= 16 GB` | `0.60 SYND / min` | `0.10 SYND / s` |
| **Tier C** | Other configurations | `0.30 SYND / min` | `0.05 SYND / s` |

---

## Headless Multi-GPU & Training Worker (Linux Server)

```bash
git clone https://github.com/willmartAQE/SyndicateAI.git
cd SyndicateAI/server && npm install --omit=dev
node worker-headless.mjs --server https://synd-ai-wm-01.fly.dev --engine-url http://127.0.0.1:8000 --enable-trainer
```

---

## License & Intellectual Property

- **License**: **[PolyForm Noncommercial License 1.0.0](https://github.com/willmartAQE/SyndicateAI/blob/main/LICENSE)** (`Copyright (c) 2026 Luca Perini` — see [NOTICE](https://github.com/willmartAQE/SyndicateAI/blob/main/NOTICE)).
- Personal, educational, and research use is permitted; commercial resale, paid SaaS/hosting, or monetized redistribution requires written permission. All **Syndicate AI / SYND** brand assets are reserved.

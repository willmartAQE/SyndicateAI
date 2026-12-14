<p align="center">
  <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/logo.png" alt="Syndicate AI Logo" width="220" />
</p>

<h1 align="center">Syndicate AI — Unified Agent IDE &amp; Decentralized Vibe Coding</h1>

<p align="center">
  <em>SYND: The Alliance They Can’t Control. One Machine is a Tool. The Syndicate is a Weapon.</em>
</p>

---

**Syndicate AI** (`v0.1.55`) is a cross-platform desktop IDE (**macOS**, **Windows**, **Linux**) built with **Tauri v2**, **React**, **Rust**, **Monaco Editor**, and **Ollama / vLLM**. It combines an autonomous **3-Panel Coding Agent**, **SystemOne Pre-Router**, **Local Semantic RAG + Smart Log Compression**, **Multi-GPU & Headless Server Workers**, **LoRA / QLoRA Fine-Tuning (local + P2P E2E)**, and **SYND Credits** — with **zero personal data** collected.

---

## Table of Contents

- [Quick Install via npm](#quick-install-via-npm)
- [Why Syndicate AI](#why-syndicate-ai)
- [Key Features (v0.1.55)](#key-features-v0155)
- [Security & Privacy Model](#security--privacy-model)
- [Official Release SHA-256 Checksums (`v0.1.55`)](#official-release-sha-256-checksums-v0155)
- [Tiering & SYND Credit Economy](#tiering--synd-credit-economy)
- [Headless Multi-GPU & Training Worker](#headless-multi-gpu--training-worker-linux-server)
- [Support & Donate](#support--donate)
- [License & Intellectual Property](#license--intellectual-property)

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
- **Local Semantic RAG & Context Compression**: Hybrid vector embeddings + BM25 code index stored per project in `.syndai/rag-index.json`, plus `<= 4096 B` `Head + [Error Matches ±2 lines] + Tail` terminal log summaries (`ctx_search`).
- **Multi-GPU & Headless CLI (`server/worker-headless.mjs`)**: Linear multi-GPU NVIDIA calibration, native vLLM / SGLang `/v1/chat/completions` streaming, and headless worker sharing.
- **LoRA & QLoRA Fine-Tuning**: Train locally on CUDA or Apple Silicon MPS (merged cleanly into Ollama `FROM`), or dispatch E2E-encrypted remote GPU fine-tuning with **SHA-256** verification on both JSONL datasets and reassembled `adapter.tar.gz` archives.

---

## Screenshots

<p align="center">
  <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/docs/screenshots/agent-chat.gif" alt="Syndicate AI — Live Agent Mode Demo" width="100%" />
</p>

| 3-Panel Agent IDE & Terminal Tests | Live Local Chat Demo |
| :---: | :---: |
| <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/docs/screenshots/agent-workspace.png" alt="3-Panel Agent IDE Workspace" width="100%" /> | <img src="https://raw.githubusercontent.com/willmartAQE/SyndicateAI/main/docs/screenshots/chat-video.gif" alt="Live Local Chat Demo" width="100%" /> |

---

## Key Features (`v0.1.55`)

- **3-Panel Agent Workspace & Offline Monaco Diff**: Explorer, multi-tab Monaco Editor (red/green Diff Accept/Reject, `Cmd+K` inline edits, `±60`-line cursor context windowing on tight token budgets), and bottom Sandboxed Terminal with 1-click AI error fixes.
- **SystemOne Local Pre-Router & Loop Guard**: `< 0.1ms` intent & complexity classifier (`read_only_inquiry` diagnostics, surgical `<<<SYND_EDIT>>>` enforcement, adaptive `ragBudget`, destructive-plan safety guard) + `< 0.05ms` state-signature loop detection (`A -> B -> A` & unchanged-error halt).
- **HTML-to-Markdown Web & GitHub Reader**: Detects bare domains and GitHub URLs in Chat & Agent Mode, isolates `<main>`/`<article>` + SPA `<meta>` tags, preserves `[label](href)` docs links, caches for 5 minutes, and blocks hallucinations when URLs fail.
- **4 Routing Modes (`Local` / `Auto` / `Net` / `Swarm`)**: Distributed E2E micro-task Assembly Line with Foreman Shared Contract, auto-failover reassignment, live `tok/s` telemetry, and proportional settlement.
- **Diagnostics & Theme**: Dark/Bright UI toggle, built-in **Donate** dialog, and global **`Cmd+Shift+D` / `Ctrl+Shift+D`** Debug Console.

---

## Security & Privacy Model

- **Hardened Rust Sandbox (`src-tauri/src/agent.rs`)**: Confines all file operations inside `project_root`, blocks `.git`, `.ssh`, `.aws`, `.gnupg`, `.env*` (preserving `.env.example`/`.env.sample`/`.env.template`), `*.pem`, `*.key`, `id_rsa*`, and `*secret*` pre- and post-symlink canonicalization and inside CLI arguments/inline scripts, plus whitelists dev binaries without a shell.
- **P2P E2E + Anti-Replay Guard**: Ephemeral ECDH P-256 + HKDF-SHA256 + AES-256-GCM encryption + monotonic `jobId` replay protection across desktop & headless workers.

---

## Official Release SHA-256 Checksums (`v0.1.55`)

| Platform | Installer Asset | SHA-256 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon)** | `Syndicate.AI_0.1.55_aarch64.dmg` | `76c1fb3bca1f5d8a66f58ec8cfa9ed4c621847f68fd8c410cc3941e89b744342` |
| **macOS (Intel)** | `Syndicate.AI_0.1.55_x64.dmg` | `cb868f9aa6ad2049a58303188a2577faa1882ba94b64d0d2bab683a2c3b91989` |
| **Windows (NSIS)** | `Syndicate.AI_0.1.55_x64-setup.exe` | `be4f120fc082b21120e69ce7abcbddd3436e0417412b2502e49bf1516e14d2d2` |
| **Windows (MSI)** | `Syndicate.AI_0.1.55_x64_en-US.msi` | `3d285134a5fe8e8f6a763d79ff6667b0673b66f1a8d978e888375e37ab565745` |
| **Linux (AppImage)** | `Syndicate.AI_0.1.55_amd64.AppImage` | `64da11bd5c5654ccd317f69fa21fad56808d690f2b97f49e206d1b65c3c478db` |
| **Linux (Debian/Ubuntu)** | `Syndicate.AI_0.1.55_amd64.deb` | `d0d6320dfe591d4526b043ec54261bfcd35a512bd52724499ae8f19aff850a5c` |
| **Linux (Fedora/RHEL)** | `Syndicate.AI-0.1.55-1.x86_64.rpm` | `772858ee5d576d771e961e8722a56e04875a3377895e6ddbfcc7db2cd39bf26c` |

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

## Support & Donate

- **Ko-fi:** https://ko-fi.com/williammartin18336
- **Buy Me a Coffee:** https://buymeacoffee.com/syndicateai
- **thanks.dev:** https://thanks.dev/u/gh/willmartaqe

---

## License & Intellectual Property

- **License**: **[PolyForm Noncommercial License 1.0.0](https://github.com/willmartAQE/SyndicateAI/blob/main/LICENSE)** (`Copyright (c) 2026 Luca Perini` — see [NOTICE](https://github.com/willmartAQE/SyndicateAI/blob/main/NOTICE)).
- Personal, educational, and research use is permitted; commercial resale, paid SaaS/hosting, or monetized redistribution requires written permission. All **Syndicate AI / SYND** brand assets are reserved.

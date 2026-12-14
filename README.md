<p align="center">
  <img src="./logo.png" alt="Syndicate AI Logo" width="220" />
</p>

<h1 align="center">Syndicate AI — Unified Agent IDE &amp; Decentralized Vibe Coding</h1>

<p align="center">
  <em>SYND: The Alliance They Can’t Control. One Machine is a Tool. The Syndicate is a Weapon.</em>
</p>

---

**Syndicate AI** is a cross-platform desktop IDE (**macOS**, **Windows**, **Linux**) built with **Tauri v2**, **React**, **Rust**, **Monaco Editor**, and **Ollama**. It combines an autonomous **3-Panel Coding Agent**, instant **Scratchpad Vibe Coding**, **local semantic RAG + smart log compression**, **E2E-encrypted P2P / Swarm distributed inference**, and **LoRA / QLoRA fine-tuning** — with **zero personal data** collected.

Latest official release: **[Syndicate AI Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)** (current version **`v0.1.55`**).

---

## Table of Contents

- [Why Syndicate AI](#why-syndicate-ai)
- [Key Features](#key-features)
  - [Agent IDE, Monaco & Ergonomics](#agent-ide-monaco--ergonomics)
  - [SystemOne Pre-Router, Context Compression & Web Reader](#systemone-pre-router-context-compression--web-reader)
  - [Routing Modes, Multi-GPU & Headless CLI](#routing-modes-multi-gpu--headless-cli)
  - [LoRA & QLoRA Fine-Tuning (Local + P2P E2E)](#lora--qlora-fine-tuning-local--p2p-e2e)
- [Screenshots](#screenshots)
- [Security & Privacy Model](#security--privacy-model)
- [Tiering & SYND Credit Economy](#tiering--synd-credit-economy)
- [Installation & Quick Start](#installation--quick-start)
  - [Option A — Download Prebuilt Installers](#option-a--download-prebuilt-installers-recommended)
  - [Option B — Quick Install via npm](#option-b--quick-install-via-npm)
  - [Option C — Build from Source](#option-c--build-from-source)
- [Official Release SHA-256 Checksums (`v0.1.55`)](#official-release-sha-256-checksums-v0155)
- [Tests & Project Layout](#tests--project-layout)
- [Support & Donate](#support--donate)
- [License & Intellectual Property](#license--intellectual-property)

---

## Why Syndicate AI

- **100% Local-First & Free**: Run models locally via Ollama for **0 SYND** with zero cloud subscriptions, telemetry, or vendor lock-in.
- **Zero Personal Data**: No accounts, emails, hostnames, IPs, or analytics. Nodes authenticate via anonymous **ECDSA P-256** keys; P2P/Swarm traffic is encrypted end-to-end (**ECDH P-256 + HKDF-SHA256 + AES-256-GCM**).
- **Community GPU Pooling**: Offload heavy prompts to faster online community nodes or split work across parallel **Swarm** workers — paying directly from node to node (`Tier Factor × seconds`), while earning credits whenever Sharing Mode is active.
- **Hardware-Smart Execution**: Automatically detects Apple Silicon unified memory, NVIDIA VRAM, and CPU speed; selects `best-fit` coding models per machine; unloads models cleanly on idle (`keep_alive: 0`).

---

## Key Features

### Agent IDE, Monaco & Ergonomics

- **3-Panel Agent Workspace & Live Diff**: File Explorer, multi-tab offline **Monaco Editor** (streaming edits live directly into the editor with red/green Diff **Accept / Reject**), and bottom **Sandboxed Terminal** with clickable error fixes.
- **Active File & Cursor Windowing (`## ACTIVE_FILE_CONTEXT`)**: Prioritizes `[agentSelectedFilePath, ...agentOpenTabs].slice(0, 2)`, excludes `.env*`, `*secret*`, `*key*`, and `*.pem`, and under tight `< 4096`-token budgets injects only the file path + `±60` lines around your current Monaco cursor line.
- **`Cmd+K` / `Ctrl+K` Inline Edit**: Surgical edits directly on selected blocks inside Monaco.
- **`@mentions` & Fast Rust Search**: `@file`, `@git-diff`, `@terminal`, `@rules`, `@rag` autocomplete + `< 10ms` Rust codebase search (`search_in_files`).
- **Local Semantic RAG ([`src-tauri/src/rag.rs`](./src-tauri/src/rag.rs))**: Hybrid embedding + BM25 code index stored per project in `.syndai/rag-index.json` with incremental hashing (zero data leaves your disk).
- **Project Rules & Projectless Chat**: Supports `.syndrules` / `AGENTS.md` / `.cursorrules` + persistent per-project chat history. Close the active project anytime to switch back to instant **Chat / Scratchpad** mode.
- **Automatic Ollama Setup**: Desktop startup checks Ollama, downloads and installs the official platform package if missing, and starts `ollama serve` (model pulls remain explicit/separate).
- **Drag & Drop + Vision + Adaptive UI**: Attach files or images (`Ctrl/Cmd+V` or Drag & Drop) with automatic vision routing, **Dark / Bright** theme toggle, built-in **Donate** dialog, and global **`Cmd+Shift+D`** / **`Ctrl+Shift+D`** Debug Console.

### SystemOne Pre-Router, Context Compression & Web Reader

- **SystemOne Local Pre-Router ([`src/utils/preRouter.ts`](./src/utils/preRouter.ts))**: Sub-millisecond (`< 0.1ms`) typed intent & complexity classifier (`Noul` / `Choice` / `Score`) with:
  - Read-only diagnostic routing (`read_only_inquiry`) so questions in Agent Mode answer directly without modifying files or generating plans;
  - Adaptive `ragBudget` (`none | light | full`), dynamic `numCtx`/`maxTokens`, and surgical `<<<SYND_EDIT>>>` enforcement (`surgicalPatchOnly`) to avoid rewriting whole files;
  - Lazy in-memory char-trigram semantic tie-breaking on uncertain prompts + local calibration bias + destructive-plan auto-exec safety pauses (`isDestructiveAgentPlan`).
- **State-Signature Loop Detection ([`src/utils/agentContextGuard.ts`](./src/utils/agentContextGuard.ts))**: Dual-lane FNV-1a state hashing (`< 0.05ms`) over `(normalizedFileTreeHash, normalizedCommandErrorSig)` stops execution only on unchanged repeated errors or `A -> B -> A` oscillation cycles, while allowing valid edit-and-retest TDD retries.
- **Smart Terminal & File Compression ([`src-tauri/src/context_index.rs`](./src-tauri/src/context_index.rs))**: Outputs above `6 KB` are indexed into a local full-text store (`ctx_search`) and compacted into a `<= 4096`-byte `Head + [Error Matches ±2 lines] + Tail` excerpt so 7B models see failing build/test stack traces immediately without extra bash turns.
- **Cached HTML-to-Markdown Web & GitHub Reader ([`src-tauri/src/external_links.rs`](./src-tauri/src/external_links.rs))**: Automatically detects URLs and bare web domains (e.g. `example.it`, `github.com/owner/repo`) in Chat & Agent Mode, strips `<nav>/<header>/<footer>/<aside>/<form>/<dialog>/<script>/<style>`, isolates `<main>`/`<article>` + `<meta>` tags (handling JS-only SPA shells), preserves navigable `[label](href)` links, caches for 5 minutes, and blocks LLM hallucinations when fetches fail.

### Routing Modes, Multi-GPU & Headless CLI

- **4 Routing Modes**:
  - **Local**: Runs strictly on your local Ollama (`0 SYND`).
  - **Auto**: Runs locally when ready; offloads heavy projects or missing/vision models to fast online GPU nodes (`best-fit`).
  - **Network (Net)**: Dispatches directly to the fastest online worker using `best-fit` model matching.
  - **Swarm**: Splits complex multi-part prompts via a **Foreman + Shared Contract (`#taskHash`)** into E2E-encrypted parallel micro-tasks with automatic failover reassignment and local reassembly.
- **Multi-GPU & Headless Server Worker ([`server/worker-headless.mjs`](./server/worker-headless.mjs))**: Linear multi-GPU NVIDIA `nvidia-smi` VRAM/TFLOPS calibration, native OpenAI / vLLM / SGLang `/v1/chat/completions` streaming, multi-slot Swarm concurrency, and headless CLI worker mode.
- **Network & Credits Dashboard**: Live view of **SYND Credits**, **Active Workers on Your Task** (real-time `tok/s`, timer, estimated cost), **Live Compute Power (TFLOPS)**, and peer rankings. Sharing Mode starts active for registered nodes and can be toggled from the header or Settings.

### LoRA & QLoRA Fine-Tuning (Local + P2P E2E)

- **Fine-Tuning Tab**: One-click Python/GPU venv setup (`~/.syndai/trainer-venv`), automatic dataset collection from verified Agent diffs (`.syndai/training-dataset.jsonl`), local CUDA / Apple Silicon MPS training merged directly into Ollama (`FROM`), and **E2E-encrypted remote GPU training** returning chunked PEFT `adapter.tar.gz` archives.
- **End-to-End SHA-256 Artifact Verification ([`src-tauri/src/trainer.rs`](./src-tauri/src/trainer.rs))**: Verifies dataset JSONL `SHA-256` before training starts, enforces chunk completeness (`0..N-1`), validates `archiveSha256` before `tar` extraction, and records both digests inside `manifest.json` under strict VRAM mutual exclusion (`busyTrainingJobId`).

---

## Screenshots

<p align="center">
  <img src="./docs/screenshots/2.png" alt="Syndicate AI — Live Code Workspace" width="100%" />
</p>

| Workspace & Live Compute Power | Distributed Routing & Assembly Line |
| :---: | :---: |
| <img src="./docs/screenshots/1.png" alt="3-Column Workspace" width="100%" /> | <img src="./docs/screenshots/6.png" alt="Local / Auto / Net / Swarm Guide" width="100%" /> |

---

## Security & Privacy Model

- **System-Level Sandboxed Filesystem & Commands ([`src-tauri/src/agent.rs`](./src-tauri/src/agent.rs))**:
  - `resolve_sandboxed_path` strictly confines operations inside `project_root` (blocking `..` traversal and symlink escapes) and hard-blocks sensitive paths **pre- and post-canonicalization**: `.git`, `.ssh`, `.aws`, `.gnupg`, `.env*` (preserving only `.env.example`/`.env.sample`/`.env.template`/`.env.dist`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, SSH keys (`id_rsa*`, `id_ed25519*`), `credentials.json`, and `*secret*`.
  - Terminal execution (`run_agent_command`) whitelists dev binaries (`npm`, `node`, `cargo`, `python`, `pytest`, `git status/diff`, `tsc`, etc.) without invoking shells (`;`, `&&`, `|`, `rm`, `curl`, `bash` blocked) and rejects arguments or inline scripts referencing blocked sensitive files.
  - Creates automatic **Git checkpoints** before file writes/edits for 1-click rollback.
- **P2P E2E & Replay Protection**: Remote inference, Swarm micro-tasks, and LoRA jobs use ephemeral **ECDH P-256 + HKDF-SHA256 + AES-256-GCM** encryption plus monotonic `processedWorkerJobIds` replay rejection (15-min window) on workers.
- **Local RAG & Safe Trainer ([`rag.rs`](./src-tauri/src/rag.rs), [`trainer.rs`](./src-tauri/src/trainer.rs))**: Blocks symlink indexing and `.syndai/` leaks; enforces HuggingFace model allowlists with `trust_remote_code=False` and `tar -tvzf` symlink/hardlink checks.
- **SSRF-Protected Link Reader ([`external_links.rs`](./src-tauri/src/external_links.rs))**: Blocks loopback, RFC1918 private networks, cloud metadata IPs, and unsafe redirects.
- **Minimal Coordinator State**: Stores only random UUIDs, anonymous aliases (`SYND-XXXX`), hardware specs, installed model names, credits, and settlement totals — never prompts, files, or IPs.

---

## Tiering & SYND Credit Economy

New nodes receive **+2.0 SYND starter credits**. Every hardware tier earns Time-for-Compute credits when Sharing Mode is active and defines the P2P task settlement rate (`Credits = Executing Worker TF × seconds`):

| Tier | Hardware Threshold | Sharing Reward | P2P Task Factor (`TF`) |
| :--- | :--- | :--- | :--- |
| **Tier S** | RAM `>= 64 GB` or VRAM `>= 24 GB` | `3.00 SYND / min` | `0.50 SYND / s` |
| **Tier A** | RAM `>= 32 GB` or VRAM `>= 12 GB` | `1.80 SYND / min` | `0.30 SYND / s` |
| **Tier B** | RAM `>= 16 GB` | `0.60 SYND / min` | `0.10 SYND / s` |
| **Tier C** | Other configurations | `0.30 SYND / min` | `0.05 SYND / s` |

---

## Installation & Quick Start

### Option A — Download Prebuilt Installers (Recommended)

Native packages for **Windows** (`.exe`, `.msi`), **macOS Apple Silicon & Intel** (`.dmg`, `.pkg`), and **Linux** (`.rpm`, `.deb`, `.AppImage`) are published on **[GitHub Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)** — no Node.js or Rust required.

Install **[Ollama](https://ollama.com/download)** (or let Syndicate AI install it on launch) and pull a coding model:

```bash
ollama pull qwen2.5-coder:7b   # 16+ GB RAM / 8+ GB VRAM (or qwen3.5:4b for lighter setups & vision)
```

### Option B — Quick Install via npm

```bash
npx syndicate-ai
# Or compile the native desktop app locally:
npx syndicate-ai --build
```

### Option C — Build from Source

<details>
<summary>OS Prerequisites (macOS / Windows / Linux)</summary>

- **Common**: Git, **Node.js 20 or 22 LTS**, **Rust & Cargo** (`rustup`), and **Ollama**.
- **macOS (10.15+)**: `xcode-select --install`, `brew install git node@22`.
- **Windows (10/11)**: Visual Studio 2022 Build Tools (*Desktop development with C++*) + Microsoft Edge WebView2 Runtime.
- **Linux**: `libwebkit2gtk-4.1-dev` (WebKitGTK 4.1), `libssl-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `patchelf`, `build-essential`.

</details>

```bash
git clone https://github.com/willmartAQE/SyndicateAI.git
cd SyndicateAI
npm run install:all

# Run desktop app in development (connects to public coordinator by default)
npm run tauri:dev

# Or build release bundle + Desktop shortcut
npm run install:desktop -- --build
```

For local self-hosting (coordination server + app): `npm run dev:all`, or deploy `server/` via [server/Dockerfile](./server/Dockerfile) / [server/fly.toml](./server/fly.toml) (`fly deploy --ha=false`).

To run a dedicated multi-GPU Linux server worker with vLLM & E2E LoRA fine-tuning:

```bash
cd server && npm install --omit=dev
node worker-headless.mjs --server https://synd-ai-wm-01.fly.dev --engine-url http://127.0.0.1:8000 --enable-trainer
```

---

## Official Release SHA-256 Checksums (`v0.1.55`)

Always verify downloaded installers against the official GitHub Release digests before running:

| Platform | Installer Asset | SHA-256 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon)** | `Syndicate.AI_0.1.55_aarch64.dmg` | `76c1fb3bca1f5d8a66f58ec8cfa9ed4c621847f68fd8c410cc3941e89b744342` |
| **macOS (Apple Silicon pkg)** | `Syndicate.AI_0.1.55_aarch64.pkg` | `131a739411648766e6a5d5cef9892797b8cfb23b39bdb18fc2c99a6921e70fc6` |
| **macOS (Intel)** | `Syndicate.AI_0.1.55_x64.dmg` | `cb868f9aa6ad2049a58303188a2577faa1882ba94b64d0d2bab683a2c3b91989` |
| **macOS (Intel pkg)** | `Syndicate.AI_0.1.55_x64.pkg` | `f50013afae8a5002cec6d027c1f4c7506930c698c646f4cb250c6a654485efed` |
| **Windows (NSIS)** | `Syndicate.AI_0.1.55_x64-setup.exe` | `be4f120fc082b21120e69ce7abcbddd3436e0417412b2502e49bf1516e14d2d2` |
| **Windows (MSI)** | `Syndicate.AI_0.1.55_x64_en-US.msi` | `3d285134a5fe8e8f6a763d79ff6667b0673b66f1a8d978e888375e37ab565745` |
| **Linux (AppImage)** | `Syndicate.AI_0.1.55_amd64.AppImage` | `64da11bd5c5654ccd317f69fa21fad56808d690f2b97f49e206d1b65c3c478db` |
| **Linux (Debian/Ubuntu)** | `Syndicate.AI_0.1.55_amd64.deb` | `d0d6320dfe591d4526b043ec54261bfcd35a512bd52724499ae8f19aff850a5c` |
| **Linux (Fedora/RHEL)** | `Syndicate.AI-0.1.55-1.x86_64.rpm` | `772858ee5d576d771e961e8722a56e04875a3377895e6ddbfcc7db2cd39bf26c` |

Verification commands:

```bash
# macOS (Apple Silicon)
shasum -a 256 Syndicate.AI_0.1.55_aarch64.dmg

# Linux
sha256sum Syndicate.AI_0.1.55_amd64.AppImage
```

```powershell
# Windows (PowerShell)
Get-FileHash Syndicate.AI_0.1.55_x64-setup.exe -Algorithm SHA256
```

---

## Tests & Project Layout

```text
SyndicateAI/
├── src/            # React + TypeScript + Zustand UI, Monaco Editor, Pre-Router, Context Guard, E2E crypto
├── src-tauri/      # Tauri v2 Rust backend (Ollama/vLLM bridge, sandboxed FS/Git, Context Index, RAG, LoRA trainer, Link Reader)
├── scripts/        # Canonical Python LoRA/QLoRA runner (train_lora.py), version bump & multi-OS bundlers
├── server/         # Node.js + Express + WebSocket + SQLite coordinator, headless multi-GPU CLI & E2E tests
├── docs/           # GitHub Pages website (index.html) & screenshots
└── npm-cli/        # Published npm installer CLI (`npx syndicate-ai`)
```

Run checks:

```bash
npx tsc --noEmit
npm run build
python3 -m unittest scripts/test_train_lora.py
(cd src-tauri && cargo test)
for f in server/test-*.mjs; do node "$f" || exit 1; done
```

---

<a href="https://ai.lounge.ai/tools/syndicate-ai#reviews" target="_blank" rel="noopener"><img src="https://ai.lounge.ai/api/review-badge/tool/syndicate-ai" alt="Syndicate AI reviews on AI Lounge" height="54" /></a>

## Support & Donate

**Keep Syndicate AI Free & Independent** — Syndicate AI will always remain free, open-source, and free from tracking. Every contribution goes directly toward software maintenance and dedicated hardware for the community P2P Data Center:

- **Ko-fi:** https://ko-fi.com/williammartin18336
- **Buy Me a Coffee:** https://buymeacoffee.com/syndicateai
- **thanks.dev:** https://thanks.dev/u/gh/willmartaqe

---

## License & Intellectual Property

- **License**: **[PolyForm Noncommercial License 1.0.0](./LICENSE)** (`Copyright (c) 2026 Luca Perini` — see [NOTICE](./NOTICE)).
- Personal, educational, and research use is permitted; commercial resale, paid SaaS/hosting, or monetized redistribution requires written permission. All **Syndicate AI / SYND** brand assets are reserved.

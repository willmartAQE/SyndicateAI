<p align="center">
  <img src="./logo.png" alt="Syndicate AI Logo" width="220" />
</p>

<h1 align="center">Syndicate AI — Unified Agent IDE &amp; Decentralized Vibe Coding</h1>

<p align="center">
  <em>SYND: The Alliance They Can’t Control. One Machine is a Tool. The Syndicate is a Weapon.</em>
</p>

---

**Syndicate AI** is a cross-platform desktop IDE (**macOS**, **Windows**, **Linux**) built with **Tauri v2**, **React**, **Rust**, **Monaco Editor**, and **Ollama**. It combines an autonomous **3-Panel Coding Agent**, instant **Scratchpad Vibe Coding**, **P2P / Swarm distributed inference** with end-to-end encryption, and **SYND Credits** — with **zero personal data** collected.

Latest official release: **[Syndicate AI Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)** (current version **`v0.1.44`**).

---

## Why Syndicate AI

- **100% Local-First & Free**: Run models locally via Ollama for **0 SYND** with zero cloud subscriptions or vendor lock-in.
- **Zero Personal Data**: No accounts, emails, hostnames, IPs, or telemetry. Nodes authenticate via anonymous **ECDSA P-256** keys; P2P/Swarm traffic is encrypted end-to-end (**ECDH P-256 + HKDF-SHA256 + AES-256-GCM**).
- **Community GPU Pooling**: Offload heavy prompts to faster online community nodes or split work across parallel **Swarm** workers — paying directly from node to node (`Tier Factor × seconds`), while earning credits whenever Sharing Mode is active.
- **Hardware-Smart Execution**: Automatically detects Apple Silicon unified memory, NVIDIA VRAM, and CPU speed; selects `best-fit` coding models per machine; unloads models cleanly on idle (`keep_alive: 0`).

---

## Key Features

- **3-Panel Agent Workspace & Live Diff**: File Explorer, multi-tab offline **Monaco Editor** (streaming edits live directly into the editor with red/green Diff **Accept / Reject**), and bottom **Sandboxed Terminal** with clickable error fixes.
- **Cursor/Antigravity Ergonomics Built-In**:
  - **`Cmd+K` / `Ctrl+K` Inline Edit** for surgical edits on selected blocks.
  - **`@file`, `@git-diff`, `@terminal`, `@rules`** mentions with keyboard autocomplete + `<10ms` Rust codebase search (`search_in_files`).
  - **`.syndrules` / `AGENTS.md` / `.cursorrules`** project rules + persistent per-project chat history.
  - **Built-in Web & GitHub Reader**: Paste GitHub repo/file/issue URLs or docs directly in chat/Agent prompts to fetch real context automatically.
  - **Drag & Drop + Vision Support**: Attach files or images directly from Finder/Explorer or clipboard (`Ctrl/Cmd+V`) with automatic vision-model routing.
- **4 Routing Modes**:
  - **Local**: Runs strictly on your Ollama (`0 SYND`).
  - **Auto**: Runs locally when ready; routes to fast remote GPU nodes (`best-fit`) for heavy projects or missing/vision models.
  - **Network (Net)**: Dispatches directly to the fastest online worker using `best-fit` model matching.
  - **Swarm**: Splits multi-part prompts via a **Foreman + Shared Contract (`#taskHash`)** into E2E-encrypted micro-tasks across fast workers with automatic failover and local reassembly.
- **Network & Credits Dashboard**: Live view of **SYND Credits**, **Active Workers on Your Task** (real-time tokens/sec, elapsed timer, estimated cost), **Live Compute Power (TFLOPS)**, and peer rankings.
- **Adaptive Dark / Bright UI & Debug Console**: Instant **Dark / Bright** theme toggle in Settings and global **`Cmd+Shift+D`** / **`Ctrl+Shift+D`** runtime/IPC/terminal diagnostic modal.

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

- **Sandboxed Filesystem & Commands ([`src-tauri/src/agent.rs`](./src-tauri/src/agent.rs))**: File operations are restricted to the opened `project_root` (blocking `..` traversal and `.git` writes), Git checkpoints are created automatically before edits, and terminal execution whitelists dev binaries (`npm`, `node`, `cargo`, `python`, `pytest`, `git status/diff`, `tsc`, etc.) without invoking shells (`;`, `&&`, `|`, `rm`, `curl`, `bash` blocked).
- **SSRF-Protected Link Reader ([`src-tauri/src/external_links.rs`](./src-tauri/src/external_links.rs))**: Blocks loopback, RFC1918 private networks, metadata IPs, and private redirects.
- **Minimal Coordinator State**: The coordinator stores only random UUIDs, anonymous aliases (`SYND-XXXX`), hardware specs, installed model names, credits, and settlement totals — never prompts, files, or IPs.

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

Install **[Ollama](https://ollama.com/download)** and pull a coding model (the in-app Engine Advisor also suggests and installs the best match for your hardware):

```bash
ollama pull qwen2.5-coder:7b   # 16+ GB RAM / 8+ GB VRAM (or qwen3.5:4b for lighter setups & vision)
```

### Option B — Build from Source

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

---

## Tests & Project Layout

```text
SyndicateAI/
├── src/            # React + TypeScript + Zustand UI, Monaco Editor, E2E crypto, Swarm client
├── src-tauri/      # Tauri v2 Rust backend (Ollama bridge, sandboxed FS/Git, hardware bench, link reader)
├── server/         # Node.js + Express + WebSocket + SQLite coordinator & integration tests
└── scripts/        # Version bump, heap-safe bundler & multi-OS installer scripts
```

Run checks:

```bash
npx tsc --noEmit
npm run build
(cd src-tauri && cargo test)
node server/test-task-routing.mjs
node server/test-swarm-and-auth.mjs
node server/test-e2e-encryption.mjs
node server/test-assembly-line.mjs
```

---

## License & Intellectual Property

- **License**: **[PolyForm Noncommercial License 1.0.0](./LICENSE)** (`Copyright (c) 2026 Luca Perini` — see [NOTICE](./NOTICE)).
- Personal, educational, and research use is permitted; commercial resale, paid SaaS/hosting, or monetized redistribution requires written permission. All **Syndicate AI / SYND** brand assets are reserved.

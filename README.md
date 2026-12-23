# Syndicate AI

**A free, local-first AI coding IDE for developers who want autonomous Cursor-style agent edits without cloud subscriptions, accounts, or telemetry.**

<p align="center">
  <img src="./docs/screenshots/agent-chat.gif" alt="Syndicate AI — Live Agent Mode Demo" width="100%" />
</p>

```bash
npx syndicate-ai
```

**[Download Installers (macOS / Windows / Linux)](https://github.com/willmartAQE/SyndicateAI/releases/latest)** · **[Live Demo & Showcase](https://willmartaqe.github.io/SyndicateAI/)** · **License:** [PolyForm Noncommercial 1.0.0](./LICENSE)

> *If Syndicate AI keeps your code private or saves you time, a ⭐ **star** helps more developers find it.*

---

## Why Developers Use It

- **Runs 100% locally via Ollama, `llama.cpp` (`.gguf`), Colibri, LocalAI, or vLLM** — `0` cloud API fees, `0` accounts, `0` telemetry. Supports resumable HTTP `Range` downloads and RAM-bandwidth-calibrated `tok/s` estimates.
- **3-Panel Agent IDE** — File explorer, offline **Monaco Editor** with live red/green **Accept / Reject** diffs (`Cmd+K` inline edits), and a sandboxed terminal with clickable error fixes.
- **Local RAG & Smart Context** — Hybrid embedding + BM25 index per project (`.syndai/rag-index.json`), `<= 4096`-byte smart error-preserving log compression (`ctx_search`), and SSRF-safe GitHub/docs link fetching.
- **Optional P2P GPU Network & Swarm** — Offload heavy tasks to faster community nodes or split prompts across **ECDH P-256 + AES-256-GCM** encrypted workers, or share idle GPU time to earn **SYND** credits.
- **Built-in LoRA / QLoRA Fine-Tuning** — Turn verified Agent diffs into custom Ollama models locally (CUDA / Apple Silicon MPS) or across encrypted peer GPUs.

---

## Who can see what (read this before installing)

Syndicate AI is local-first. The precise claims are:

- Your **full prompt and codebase never leave the requesting node**.
- **No accounts, no emails, no telemetry.**
- Opt-in P2P shares **only encrypted micro-task fragments**. The **executing peer sees its own fragment in plaintext** (it must, to do the work). The **coordinator routes ciphertext only** and never holds the decryption keys.

| Data | Requesting node | Executing peer | Coordinator |
| :--- | :---: | :---: | :---: |
| Full prompt / codebase | plaintext | never | never |
| Micro-task fragment | plaintext | plaintext (decrypted) | ciphertext only |
| `.env` / `.pem` / secrets | blocked by Rust sandbox | blocked + pre-dispatch redaction | never |
| Result / diff | plaintext (you review) | plaintext (generated) | ciphertext only |
| Anonymous node IDs | own + peer | own + requester | both |
| Payload size / timing | yes | yes | yes |
| ECDH shared secret | derived | derived | never holds |

### Known gaps (honest, current as of v0.1.63)

- The executing peer sees its fragment in plaintext; pattern-based redaction (`memoryDefense.ts`) strips known keys, PEMs, and connection strings before encryption, while arbitrary custom secrets embedded in code logic remain visible.
- **ECDSA IDs are linkable across sessions**; key rotation/revocation not yet implemented.
- **No result signing or quorum yet**; the current integrity check is your review of the live diff.
- A single **bootstrap coordinator URL** is configured by default; comma-separated backup endpoints, federated coordinator gossip (`/peers/coordinators`), and zero-config LAN discovery (`UDP 47891`) eliminate single-host lock-in, and local mode runs 100% offline.

```text
Requesting Node (local)              Coordinator (relay only)           Executing Peer (opt-in P2P)
┌─────────────────────────┐          ┌───────────────────────┐          ┌───────────────────────────┐
│ Full Prompt & Codebase  │          │                       │          │                           │
│ (.env/.pem blocked in   │          │ Routes base64         │          │ ECDH P-256 + HKDF-SHA256  │
│  Rust sandbox)          │          │ ciphertext only       │          │ decrypts ONLY its own     │
│        │                │          │                       │          │ micro-task fragment       │
│ Split + Redact Secrets  │ AES-256  │ Never holds AES keys  │ AES-256  │        │                  │
│ + Derive Ephemeral Key  ├─────────▶│ or plaintext prompts  ├─────────▶│ Runs Engine ──▶ Ciphertext│
└─────────────────────────┘   GCM    └───────────────────────┘   GCM    └───────────────────────────┘
```

---

## Install

Latest official release: **[Syndicate AI Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)** (current version **`v0.1.63`**).

### 1. Prebuilt Desktop App (Recommended)

Download the native installer for your OS from **[GitHub Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)** (`.dmg` / `.pkg` for macOS, `.exe` / `.msi` for Windows, `.AppImage` / `.deb` / `.rpm` for Linux), then pull a local coding model:

```bash
ollama pull qwen2.5-coder:7b
```

*(Syndicate AI also checks and installs Ollama automatically on first launch if missing, or runs standalone `.gguf` files directly via built-in `llama-server`.)*

> **macOS Apple Silicon ("is damaged and can't be opened" after browser download):**
> Because open-source builds are distributed without a paid Apple Developer notarization certificate, Chrome/Safari tag downloaded `.dmg`/`.pkg` files with macOS quarantine. After moving `Syndicate AI.app` to `/Applications`, clear quarantine once in Terminal:
> ```bash
> xattr -cr "/Applications/Syndicate AI.app"
> ```

### 2. Quick CLI Launcher (npm)

```bash
npx syndicate-ai
# Or build the native desktop bundle locally:
npx syndicate-ai --build
```

### 3. Build from Source

```bash
git clone https://github.com/willmartAQE/SyndicateAI.git
cd SyndicateAI
npm run install:all
npm run tauri:dev
```

<details>
<summary>OS build prerequisites & headless multi-GPU worker setup</summary>

- **Common**: Git, Node.js 20 or 22 LTS, Rust & Cargo (`rustup`), Ollama.
- **macOS (10.15+)**: `xcode-select --install`, `brew install git node@22`.
- **Windows (10/11)**: Visual Studio 2022 Build Tools (*Desktop development with C++*) + Microsoft Edge WebView2 Runtime.
- **Linux**: `libwebkit2gtk-4.1-dev`, `libssl-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `patchelf`, `build-essential`.

Run a dedicated Linux/macOS multi-GPU or Colibri/vLLM headless worker (see **[AI Setup Guide](./docs/AI_SETUP.md)** for machine-readable agent & server setup):

```bash
cd server && npm install --omit=dev
node worker-headless.mjs --server https://synd-ai-wm-01.fly.dev --engine-url http://127.0.0.1:8000 --enable-trainer
```

</details>

---

## Core Architecture

| Capability | What it does | Source |
| :--- | :--- | :--- |
| **SystemOne Pre-Router** | `< 0.1ms` local intent, task-adaptive sampling (`temperature`/`repeat_penalty`), model advisor & RAM-bandwidth `tok/s` estimate | [`src/utils/preRouter.ts`](./src/utils/preRouter.ts), [`src-tauri/src/main.rs`](./src-tauri/src/main.rs) |
| **Static Pre-Commit Review** | Zero-token guard blocking leaked API secrets and repetitive prose loops before disk writes | [`src/utils/agentActions.ts`](./src/utils/agentActions.ts) |
| **State-Signature Loop Guard** | Dual-lane FNV-1a hashing (`< 0.05ms`) stops infinite retry / `A -> B -> A` oscillation loops | [`src/utils/agentContextGuard.ts`](./src/utils/agentContextGuard.ts) |
| **Sandboxed FS & Commands** | Blocks `.env*`, `.git`, `.ssh`, `*.pem`, `*.key` + shell metacharacters with 1-click Git checkpoints | [`src-tauri/src/agent.rs`](./src-tauri/src/agent.rs) |
| **Local Semantic RAG** | Incremental embedding + BM25 code search (`< 10ms`) stored strictly on disk | [`src-tauri/src/rag.rs`](./src-tauri/src/rag.rs) |
| **Context Compression** | Compacts `> 6 KB` build/test logs into `Head + Errors + Tail` with full-text `ctx_search` | [`src-tauri/src/context_index.rs`](./src-tauri/src/context_index.rs) |
| **Web & GitHub Reader** | Cached HTML-to-Markdown docs & repo reader with SSRF protection | [`src-tauri/src/external_links.rs`](./src-tauri/src/external_links.rs) |
| **LoRA / QLoRA Trainer** | SHA-256 verified JSONL training + `FROM`-merged Ollama models | [`src-tauri/src/trainer.rs`](./src-tauri/src/trainer.rs) |
| **Standalone GGUF Runtime** | Managed zero-cost `llama-server` (`llama.cpp`) for local `.gguf` & Hugging Face models without Ollama | [`src-tauri/src/llama_runtime.rs`](./src-tauri/src/llama_runtime.rs) |
| **LAN Mesh & Coordinator Federation** | Zero-config UDP `47891` peer discovery + federated `/peers/coordinators` gossip, Peer Trust scoring & SHA-256 receipts | [`src-tauri/src/lan_mesh.rs`](./src-tauri/src/lan_mesh.rs), [`server/index.js`](./server/index.js) |
| **Offline Voice Dictation** | Zero-cloud 16 kHz speech-to-text powered by `sherpa-onnx` + `parakeet-tdt-0.6b-v3-int8` (25 European languages + punctuation) | [`src-tauri/src/voice_runtime.rs`](./src-tauri/src/voice_runtime.rs), [`src/utils/voiceDictation.ts`](./src/utils/voiceDictation.ts) |

---

## Demos & Screenshots

| 3-Panel Agent IDE & Terminal Tests | Live Chat Scratchpad |
| :---: | :---: |
| <img src="./docs/screenshots/agent-workspace.png" alt="3-Panel Agent IDE Workspace" width="100%" /> | <img src="./docs/screenshots/chat-video.gif" alt="Live Local Chat Demo" width="100%" /> |

<p align="center">
  <img src="./docs/screenshots/agent-html-preview.png" alt="Agent Live HTML Editing in Monaco Editor" width="100%" />
</p>

---

## Security, Privacy & Credits

- **Zero Personal Data**: No user accounts, emails, hostnames, IPs, or analytics. P2P & Swarm payloads use ephemeral **ECDH P-256 + HKDF-SHA256 + AES-256-GCM** encryption and replay-protected job IDs.
- **SYND Credits**: New nodes start with **+20 SYND**. Local mode is always **0 SYND**; Sharing Mode earns Time-for-Compute credits based on tier (`Tier S`: `>= 64 GB RAM` or `>= 24 GB VRAM`, down to `Tier C`).

<details>
<summary>Official Release SHA-256 Checksums (v0.1.60) & Project Layout</summary>

Verify your downloaded v0.1.60 installer before running:

```bash
# macOS (Apple Silicon)
shasum -a 256 Syndicate.AI_0.1.60_aarch64.dmg
# Windows (PowerShell)
Get-FileHash Syndicate.AI_0.1.60_x64-setup.exe -Algorithm SHA256
# Linux
sha256sum Syndicate.AI_0.1.60_amd64.AppImage
```

| Platform | Installer Asset | SHA-256 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon)** | `Syndicate.AI_0.1.60_aarch64.dmg` | `362e3134bec0faaefa69de6b02af1c2b7b6a3b84a2bed4d4a212ff6946116fe3` |
| **macOS (Apple Silicon pkg)** | `Syndicate.AI_0.1.60_aarch64.pkg` | `95b9a927c2536d93633ca2154b82fe269b9621c6217c5a06e70cf6feb43e81db` |
| **macOS (Intel)** | `Syndicate.AI_0.1.60_x64.dmg` | `0791c482e0d7dec548415e57a77195b9d455400497560363034dfbc69208ab55` |
| **macOS (Intel pkg)** | `Syndicate.AI_0.1.60_x64.pkg` | `2695ea02b45fb26414757624e4d0daa5c290fe9f326599b5f276af5219786da7` |
| **Windows (NSIS)** | `Syndicate.AI_0.1.60_x64-setup.exe` | `868202536ef371171ab16ed56882cb19863c3deb3e0dcceb6cabfd3b7bed3380` |
| **Windows (MSI)** | `Syndicate.AI_0.1.60_x64_en-US.msi` | `d1c68c472d9053ed639cf7616ceb122a91741648f590464a930b7a73f2df51b9` |
| **Linux (AppImage)** | `Syndicate.AI_0.1.60_amd64.AppImage` | `a8b1acc5d50db849fbd6fb5ca469790630fbd799bae02c903fc527b2a417d211` |
| **Linux (Debian/Ubuntu)** | `Syndicate.AI_0.1.60_amd64.deb` | `0426d13e3ea7024950f2f0cc30d442a52e07a6efd26388f752eca807bbf2b0ed` |
| **Linux (Fedora/RHEL)** | `Syndicate.AI-0.1.60-1.x86_64.rpm` | `c8a0fce0d1acf19eb288a8cfccd0b8ef41fabece89cc2fedf52eae1b9105838f` |

```text
SyndicateAI/
├── src/            # React + TypeScript UI, Monaco Editor, Pre-Router, Context Guard
├── src-tauri/      # Tauri v2 Rust backend (Ollama/vLLM, FS/Git sandbox, RAG, Link Reader, LoRA)
├── scripts/        # Canonical Python LoRA/QLoRA runner & multi-OS bundlers
├── server/         # Coordinator server & headless multi-GPU worker
├── docs/           # GitHub Pages website & screenshots
└── npm-cli/        # npm installer CLI (`npx syndicate-ai`)
```

Run checks:

```bash
npx tsc --noEmit && npm run build
(cd src-tauri && cargo test)
for f in server/test-*.mjs; do node "$f" || exit 1; done
```

</details>

---

<a href="https://ai.lounge.ai/tools/syndicate-ai#reviews" target="_blank" rel="noopener"><img src="https://ai.lounge.ai/api/review-badge/tool/syndicate-ai" alt="Syndicate AI reviews on AI Lounge" height="54" /></a>

## Support & License

- **Ko-fi:** https://ko-fi.com/williammartin18336 · **Buy Me a Coffee:** https://buymeacoffee.com/syndicateai · **thanks.dev:** https://thanks.dev/u/gh/willmartaqe
- **License:** **[PolyForm Noncommercial License 1.0.0](./LICENSE)** (`Copyright (c) 2026 Luca Perini` — [NOTICE](./NOTICE)). Free for personal, educational, and research use.

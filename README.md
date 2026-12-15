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

- **Runs 100% locally via Ollama** — `0` cloud API fees, `0` accounts, `0` telemetry.
- **3-Panel Agent IDE** — File explorer, offline **Monaco Editor** with live red/green **Accept / Reject** diffs (`Cmd+K` inline edits), and a sandboxed terminal with clickable error fixes.
- **Local RAG & Smart Context** — Hybrid embedding + BM25 index per project (`.syndai/rag-index.json`), `<= 4096`-byte smart error-preserving log compression (`ctx_search`), and SSRF-safe GitHub/docs link fetching.
- **Optional P2P GPU Network & Swarm** — Offload heavy tasks to faster community nodes or split prompts across **ECDH P-256 + AES-256-GCM** encrypted workers, or share idle GPU time to earn **SYND** credits.
- **Built-in LoRA / QLoRA Fine-Tuning** — Turn verified Agent diffs into custom Ollama models locally (CUDA / Apple Silicon MPS) or across encrypted peer GPUs.

---

## Install

Latest official release: **[Syndicate AI Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)** (current version **`v0.1.57`**).

### 1. Prebuilt Desktop App (Recommended)

Download the native installer for your OS from **[GitHub Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)** (`.dmg` / `.pkg` for macOS, `.exe` / `.msi` for Windows, `.AppImage` / `.deb` / `.rpm` for Linux), then pull a local coding model:

```bash
ollama pull qwen2.5-coder:7b
```

*(Syndicate AI also checks and installs Ollama automatically on first launch if missing.)*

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

Run a dedicated Linux multi-GPU vLLM worker with E2E LoRA fine-tuning:

```bash
cd server && npm install --omit=dev
node worker-headless.mjs --server https://synd-ai-wm-01.fly.dev --engine-url http://127.0.0.1:8000 --enable-trainer
```

</details>

---

## Core Architecture

| Capability | What it does | Source |
| :--- | :--- | :--- |
| **SystemOne Pre-Router** | `< 0.1ms` local intent, task-adaptive sampling (`temperature`/`repeat_penalty`), model advisor & context budget router | [`src/utils/preRouter.ts`](./src/utils/preRouter.ts) |
| **Static Pre-Commit Review** | Zero-token guard blocking leaked API secrets and repetitive prose loops before disk writes | [`src/utils/agentActions.ts`](./src/utils/agentActions.ts) |
| **State-Signature Loop Guard** | Dual-lane FNV-1a hashing (`< 0.05ms`) stops infinite retry / `A -> B -> A` oscillation loops | [`src/utils/agentContextGuard.ts`](./src/utils/agentContextGuard.ts) |
| **Sandboxed FS & Commands** | Blocks `.env*`, `.git`, `.ssh`, `*.pem`, `*.key` + shell metacharacters with 1-click Git checkpoints | [`src-tauri/src/agent.rs`](./src-tauri/src/agent.rs) |
| **Local Semantic RAG** | Incremental embedding + BM25 code search (`< 10ms`) stored strictly on disk | [`src-tauri/src/rag.rs`](./src-tauri/src/rag.rs) |
| **Context Compression** | Compacts `> 6 KB` build/test logs into `Head + Errors + Tail` with full-text `ctx_search` | [`src-tauri/src/context_index.rs`](./src-tauri/src/context_index.rs) |
| **Web & GitHub Reader** | Cached HTML-to-Markdown docs & repo reader with SSRF protection | [`src-tauri/src/external_links.rs`](./src-tauri/src/external_links.rs) |
| **LoRA / QLoRA Trainer** | SHA-256 verified JSONL training + `FROM`-merged Ollama models | [`src-tauri/src/trainer.rs`](./src-tauri/src/trainer.rs) |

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
- **SYND Credits**: New nodes start with **+2.0 SYND**. Local mode is always **0 SYND**; Sharing Mode earns Time-for-Compute credits based on tier (`Tier S`: `>= 64 GB RAM` or `>= 24 GB VRAM`, down to `Tier C`).

<details>
<summary>Official Release SHA-256 Checksums (v0.1.56) & Project Layout</summary>

| Platform | Installer Asset | SHA-256 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon)** | `Syndicate.AI_0.1.56_aarch64.dmg` | `92daca83489df4b4d0965bb92f031408d6afe1f90210a6c29e2ae067dd39370e` |
| **macOS (Apple Silicon pkg)** | `Syndicate.AI_0.1.56_aarch64.pkg` | `549b8f9171bd46107ea1fdffc18207791348aa24219b26106ce810870ab310fa` |
| **macOS (Intel)** | `Syndicate.AI_0.1.56_x64.dmg` | `0e38b3197d6f5c2b0af81c4d7072ce02338beaef471582042d0a1864e6ada150` |
| **macOS (Intel pkg)** | `Syndicate.AI_0.1.56_x64.pkg` | `40923ba81af7e328449d31fca235c389059502fb680495194c04cc2529c3f640` |
| **Windows (NSIS)** | `Syndicate.AI_0.1.56_x64-setup.exe` | `26820842ec9fe51d907d24349ba9b287c24a493b5d233a388d142ac362ddac11` |
| **Windows (MSI)** | `Syndicate.AI_0.1.56_x64_en-US.msi` | `0a008066e058ce4e4ce807751d2fa7e3af3d80a77cbbbecc13222a507d6fbb9d` |
| **Linux (AppImage)** | `Syndicate.AI_0.1.56_amd64.AppImage` | `2a2b4f163efad944ebfc337ad916168fdd1798802921ca2b87513dc33f11c09b` |
| **Linux (Debian/Ubuntu)** | `Syndicate.AI_0.1.56_amd64.deb` | `6b0f803461bf171a351851e1315285b8347841e4e363a1a6881653668fa3f99a` |
| **Linux (Fedora/RHEL)** | `Syndicate.AI-0.1.56-1.x86_64.rpm` | `b2f0203d3ca5c62bc02f477a189df6ca97cc318f017131490828bcc9d9d5ac91` |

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

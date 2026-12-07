<p align="center">
  <img src="./logo.png" alt="Syndicate AI Logo" width="260" />
</p>

<h1 align="center">Syndicate AI — Unified Agent IDE &amp; Decentralized Vibe Coding</h1>

<p align="center">
  <em>SYND: The Alliance They Can’t Control. One Machine is a Tool. The Syndicate is a Weapon.</em>
</p>

---

**Syndicate AI** (`v0.1.20`) is a cross-platform desktop application (**macOS**, **Windows**, **Linux**) built with **Tauri v2**, **React 18**, **Rust**, **Monaco Editor**, **Node.js**, and **Ollama** that unifies an autonomous **3-Panel Agent Coding IDE**, instant **Scratchpad Vibe Coding**, a **Distributed Micro-Task Assembly Line**, and a **`Cmd+Shift+D` Debug & Error Console** — while letting idle machines earn **SYND Credits** with zero personal data.

---

## Table of Contents

- [Why SYND? — The Developers' Syndicate](#why-synd--the-developers-syndicate)
- [Screenshots](#screenshots)
- [Privacy & Zero Personal Data Guarantee](#privacy--zero-personal-data-guarantee)
  - [What Syndicate AI NEVER Collects, Reads, or Stores](#what-syndicate-ai-never-collects-reads-or-stores)
  - [Exact Anonymous Payload Shared with the Coordinator](#exact-anonymous-payload-shared-with-the-coordinator)
- [How the Distributed Assembly Line Works (Dynamic Swarm)](#how-the-distributed-assembly-line-works-dynamic-swarm)
- [Key Features](#key-features)
- [Agent Mode (Unified Agent-First Coding IDE)](#agent-mode-unified-agent-first-coding-ide)
- [What's New (`v0.1.15` – `v0.1.20`)](#whats-new-v0115--v0120)
- [System Requirements Overview](#system-requirements-overview)
  - [Intelligent Engine Suggestion (Hardware-to-Model Table)](#intelligent-engine-suggestion-hardware-to-model-table)
- [Releases & Versioning](#releases--versioning)
  - [Download Prebuilt Installers](#download-prebuilt-installers)
  - [In-App Updates & Publishing New Releases](#in-app-updates--publishing-new-releases)
- [Native Installers (.exe / .msi / .dmg / .pkg / .rpm / .deb / .AppImage)](#native-installers-exe--msi--dmg--pkg--rpm--deb--appimage)
- [Detailed Installation by Operating System (Build from Source)](#detailed-installation-by-operating-system-build-from-source)
  - [macOS (Apple Silicon & Intel — macOS 10.15+)](#macos-apple-silicon--intel--macos-1015)
  - [Windows (Windows 10 / 11 — x64 & ARM64)](#windows-windows-10--11--x64--arm64)
  - [Linux (Ubuntu / Debian, Fedora / RHEL, Arch Linux)](#linux-ubuntu--debian-fedora--rhel-arch-linux)
- [Running Syndicate AI](#running-syndicate-ai)
- [Production Build & Desktop Shortcut](#production-build--desktop-shortcut)
- [Verification & Server Tests](#verification--server-tests)
- [Tiering System, SYND Credits & Compute Settlement](#tiering-system-synd-credits--compute-settlement)
  - [Credit & Settlement Rules](#credit--settlement-rules)
- [Project Architecture](#project-architecture)
- [Troubleshooting](#troubleshooting)
- [License & Intellectual Property](#license--intellectual-property)

---

## Why SYND? — The Developers' Syndicate

> **Cursor and Copilot rent your intelligence to Big Tech, turning your proprietary code into their training data. SYND is the first Developers' Syndicate: pool your hardware's idle power with the community, run local and distributed AI with radical privacy, and turn every line into code that is truly yours.**

- **Code Ownership, Zero Subscription Lock-in**: Run local models for free (`0 SYND`) or tap collective community hardware without paying recurring Big Tech API rents.
- **Collective Compute on Everyday Hardware**: Instead of requiring data-center GPUs, SYND turns ordinary developer laptops and desktops into a parallel assembly line.
- **Structural Privacy by Fragmentation + E2E**: Tasks are split into isolated micro-tasks encrypted end-to-end (`ECDH P-256 + AES-256-GCM`) and reassembled only on your machine — no single remote worker ever sees your full project.
- **Fair, Tier-Weighted P2P Syndicate Economy**: New machines start with a **+2 SYND welcome bonus**, idle hardware earns **SYND Credits** via Sharing Mode, and remote tasks settle peer-to-peer at **`Tier Factor (TF) × seconds`** based on the executing worker's Tier (with zero payout to dropped workers).

---

## Screenshots

<p align="center">
  <img src="./docs/screenshots/2.png" alt="Syndicate AI — Live Local Code Generation & Code Workspace" width="100%" />
</p>

| Workspace & Live Compute Power | Built-In Tutorial & Manifesto |
| :---: | :---: |
| <img src="./docs/screenshots/1.png" alt="3-Column Workspace & Live Compute Power" width="100%" /> | <img src="./docs/screenshots/3.png" alt="Developers' Syndicate Manifesto" width="100%" /> |
| **Beginner's Guide & Deep Loop** | **Tiered Credit Rates & Settlement** |
| <img src="./docs/screenshots/4.png" alt="Beginner Guide to Workspace & Deep Loop" width="100%" /> | <img src="./docs/screenshots/5.png" alt="Tiered Time-for-Compute Credit Rates" width="100%" /> |

<p align="center">
  <img src="./docs/screenshots/6.png" alt="Local / Auto / Net / Assembly-Line Swarm Routing Guide" width="75%" />
</p>

---

## Privacy & Zero Personal Data Guarantee

Syndicate AI is built around **Privacy-by-Design**. Only anonymous hardware compute capacity is ever shared — **never personal data**.

### What Syndicate AI NEVER Collects, Reads, or Stores
- **Zero personal identity**: No accounts, no emails, no names, no phone numbers, no OS user/hostname reading (even the Rust backend never reads `System::host_name()`).
- **Zero IP or network tracking**: The coordination server never logs or stores client IP addresses, cookies, or telemetry trackers.
- **Local vs Network Privacy**: In **Local** mode (or **Auto** when the model is installed locally), prompts, chat history, and generated code stay **100% local** on your machine via Ollama. When using **SYND Network** or **Parallel Swarm** routing, prompts and streaming tokens are **End-to-End encrypted** (`ECDH P-256 + HKDF-SHA256 + AES-256-GCM`) between the requester and each anonymous worker—the coordinator only relays opaque ciphertext with zero prompt persistence.

### Exact Anonymous Payload Shared with the Coordinator
- **Registration (`POST /register`)**: A random UUID (`nodeId`), an anonymous alias (`name`, e.g. `SYND-A4K9`), hardware compute specs (`cpuModel`, `cpuCores`, `ramGb`, `gpuName`, `gpuVramGb`, `measuredCpuGflops`), and an anonymous **ECDSA P-256** identity proof (`publicKey`, `authTimestamp`, `signature`).
- **Heartbeat (`POST /heartbeat`)**: `nodeId` and boolean `sharing` status (`true` / `false`), authenticated with the session header `X-Synd-Token`.
- **WebSocket Presence (while Sharing Mode is active)**: The list of locally installed Ollama model names so the coordinator can match incoming tasks to capable workers.

---

## How the Distributed Assembly Line Works (Dynamic Swarm)

When you select **Swarm** routing, Syndicate AI turns your machine and the connected community into a coordinated software factory instead of sending your whole project to a single remote machine:

```text
User Prompt
   │
   ▼  SHA-256 Task Hash (#a1b2c3d4)
[Stage 1 · Foreman (Local Ollama · 0 SYND)]
   ├─ Defines Shared Contract (exact types, function names, routes)
   └─ Splits project into 2–5 independent Micro-Tasks (#a1b2c3d4-1 .. -N)
   │
   ▼  Parallel Dispatch (ECDH P-256 + AES-256-GCM E2E)
[Stage 2 · Live Worker Nodes (or Local Fallback)]
   ├─ Worker 1 ──▶ #a1b2c3d4-1 (isolated scope + Shared Contract only)
   ├─ Worker 2 ──▶ #a1b2c3d4-2 (isolated scope + Shared Contract only)
   └─ Worker 3 ──▶ #a1b2c3d4-3 ──(if dropped)──▶ Auto-Reassign to Standby Worker
   │
   ▼  Results ordered by Micro-Task Hash
[Stage 3 · Local Reassembly (Your Machine · 0 SYND)]
   └─ Stitches all pieces into one unified, consistent solution
```

### Stage 1 — SHA-256 Task Hash & Foreman Blueprint (`planning`)
- Your client generates a unique **SHA-256 Task Hash** (e.g. `#a1b2c3d4`) and checks whether the prompt warrants multi-stage decomposition (trivial short queries skip unnecessary overhead).
- A local **Foreman** pass (`0 SYND` on your Ollama) creates a **Shared Contract** (exact interfaces, types, function names, and endpoints so every module fits together cleanly) plus **2 to 5 independent micro-tasks** (`#a1b2c3d4-1`, `#a1b2c3d4-2`, ...). If a lightweight local model produces malformed JSON, a deterministic fallback blueprint automatically takes over so the assembly line never stalls.

### Stage 2 — Privacy-Isolated Micro-Tasks & Auto-Failover (`swarm`)
- Each live worker node receives **only its assigned micro-task and the Shared Contract**, encrypted end-to-end (`ECDH P-256 + HKDF-SHA256 + AES-256-GCM`). **No remote worker ever sees your entire codebase or unrelated modules.**
- **Automatic Failover Reassignment**: If a worker disconnects, times out, or errors mid-execution, the coordinator immediately emits `swarm-subtask-reassigned`, dispatches that micro-task to a standby worker (generating a fresh ephemeral E2E keypair for the replacement job), completes the build without losing the rest of the Swarm, and awards **`0 SYND`** to the dropped node.
- **Local Assembly-Line Fallback**: If no remote workers are online (`0` remote nodes), Syndicate AI runs the decomposed micro-tasks sequentially on your own local Ollama (`0 SYND`) so you can test and use the full blueprint workflow solo.

### Stage 3 — Local Reassembly on Your Machine (`synthesize`)
- Completed micro-tasks return tagged with their hashes, are sorted in blueprint order, and are **reassembled into a single unified solution directly on your machine's Ollama (`0 SYND`)** whenever local Ollama is available — ensuring only your machine ever holds the finished project.

---

## Key Features

1. **Unified Agent-First IDE & Scratchpad Vibe Coding (`Local` / `Auto` / `Net` / `Swarm` + `Deep Loop`)**: Launches directly into a single cohesive 3-panel workspace (`AgentWorkspace.tsx`). Start coding immediately without opening a folder (**Scratchpad** mode) or open any repository for full autonomous editing. Stream tokens from local Ollama (`qwen2.5-coder:3b`, `qwen2.5-coder:7b`, `deepseek-coder-v2:16b`, etc.), route across live SYND Network nodes, or launch **Dynamic Assembly-Line Swarm** with **Deep Loop** (`Off` / `2× Eco` / `3× Max`, *Draft → Silent Micro-Audit → Surgical Refine* with smart `PASS_OK` early exit, `keep_alive` RAM caching, and instant **Stop**).
2. **Tier-Weighted P2P Settlement & Fail-Closed Anonymous Identity**: First-time node registrations receive **2.0 SYND starter credits** to test distributed execution immediately. Remote tasks settle directly from requester to executing worker via **`Credits = Executing Worker Tier Factor (TF) × seconds`** (`0.05` Tier S, `0.03` Tier A, `0.01` Tier B, `0.005` Tier C SYND/s; minimum `0.0001 SYND`). Each node generates a local anonymous **ECDSA P-256** identity (`X-Synd-Token` session header) with explicit fail-closed IPC error propagation (`syncAuthTokenToBackend`) that halts background heartbeats immediately upon token revocation. Local execution always costs **0 SYND**.
3. **Multi-Tab Offline Monaco Editor & GitHub-Style Diff Viewer**: Bundled completely offline inside Tauri with Web Workers (`monaco-editor@0.58.0`) plus a build-time Vite transform (`monacoWebkitRegexCompat`) rewriting unguarded RegExp lookbehinds so Monaco Workers run reliably even on macOS Monterey WKWebView (10.15+). Features closeable file tabs (`×`), Scratchpad Copy / native Save File tabs (`tauri-plugin-dialog`), side-by-side red/green diffs, live manual editing, **`[Accept Change]`**, **`[Reject Change]`**, **`[Accept All Changes]`**, and **`[Rollback Checkpoint]`**.
4. **Global Debug & Error Console (`Cmd+Shift+D` / `Ctrl+Shift+D` / `/debug`)**: Real-time diagnostic modal capturing `window.error`, `unhandledrejection`, `console.error`/`warn`, Tauri IPC failures, Ollama/coordinator errors, and terminal failures (250-entry ring buffer). Includes severity filtering, search, full JSON diagnostic report export (`appVersion`, `nodeId`, `tier`, `ollama`, `coordinator`, `projectRoot`), and one-click **"Resolve with AI"** dispatch.
5. **Bilingual Interface (IT / EN) & Startup Diagnostics**: Instant Italian/English language switcher in the top bar and settings modal, centered 5-second startup splash screen with the Zero Personal Data pledge, and a header Debug badge tracking captured error count.
6. **Live SYND Compute Power**: Real-time aggregation across all live online nodes combining a **real multithreaded Rust FP32 CPU mini-benchmark** (`GFLOPS`) with **GPU-class calibration** (distinguishing integrated GPUs, Apple Silicon unified memory, and dedicated NVIDIA/AMD cards) to show total **CPU Cores**, **Live RAM (GB)**, **GPU VRAM (GB)**, and calibrated **TFLOPS**.
7. **Automatic Hardware Tiering (S / A / B / C) & Engine Advisor**: Native Rust detection (`recommend_engine`) classifies your hardware and suggests the optimal local coding model with a streaming one-click Ollama installer showing MB/s progress.
8. **Dedicated `Network & Credits` Dashboard Tab & Live Leaderboard**: Open the spacious top-bar **`Network & Credits`** (`Rete & Crediti`) view or click your live `Tier | SYND` badge to inspect SYND Credits (`POST /heartbeat` every 5 seconds earning **3.00 / 1.80 / 0.60 / 0.30 SYND/min**), Sharing Mode status, Live Compute Power (`TFLOPS`), recent task settlements (`TF × s`), and live WebSocket rankings — keeping the 3-panel IDE focused on code and terminal.

---

## Agent Mode (Unified Agent-First Coding IDE)

Syndicate AI launches directly into the unified **3-Panel Agent Workspace** (`AgentWorkspace.tsx`) — removing any split between separate chat and IDE screens. You can run Scratchpad prompts immediately before opening a folder, or open any repository for full autonomous editing:

### 3-Panel Agent Workspace
- **Left Panel — Project Explorer & Scratchpad Snippets (`AgentFileExplorer.tsx`)**: Opens any folder (`pick_project_folder` / `open_project_folder`), scans files recursively (excluding `node_modules`, `.git`, `target`, `dist`, `__pycache__`, `.venv`), highlights AI-touched files in amber (**Pending Approval**) or green (**Accepted**), and indexes Scratchpad code blocks when no repo is opened.
- **Center Panel — Multi-Tab Monaco Editor & GitHub-Style Diff Viewer (`AgentEditorDiffPane.tsx`)**: Offline `monaco-editor` with closeable file tabs (`×`), Scratchpad Copy/Save tabs, and side-by-side red/green `<DiffEditor />` with **`[Accept Change]`**, **`[Reject Change]`**, **`[Edit Manually]`**, **`[Create File]`**, **`[Accept All Changes]`**, and **`[Rollback Checkpoint]`**.
- **Right Panel — Unified Agent Chat & Sandboxed Mini-Terminal (`AgentChatTerminalPane.tsx`)**:
  - **Scratchpad & Multi-Step Agent Flow**: Chat immediately without opening a folder (`Local` / `Auto` / `Net` / `Swarm` + `Deep Loop`), or work on an opened repo in **Semi-Auto** (`[Proceed]` confirmation) or **Full Auto** mode with live streaming diffs.
  - **Slash Commands**: `/open`, `/read <path>`, `/run <cmd>`, `/undo`, `/commit "msg"`, `/context`, `/debug`.
  - **Parallel Multi-Core CPU Validation & Clickable Terminal Errors (`run_parallel_cpu_validation` + `terminalErrors.ts`)**: Automatically validates modified JSON, JS (`node --check`), Python (`py_compile`), TypeScript (`tsc --noEmit`), and Rust (`cargo check`) files in parallel across local CPU cores before extra LLM retries, while terminal errors render as clickable badges sent straight to Agent AI.
  - **Low-VRAM Inference Tuning (`main.rs` + `taskAssemblyLine.ts`)**: Keeps models hot via RAM `keep_alive` (`-1` on `>= 12 GB` RAM, `"30m"` otherwise), computes `num_gpu` dynamically from live free VRAM (`(free_vram - 1 GB) / layer_gb`), sets compact micro-task context (`num_ctx: 1024 / 2048`), and auto-selects fast compact Swarm models (`starcoder2:3b`, `Q3_K_M`, `<= 4B`) to eliminate CPU-offload bottlenecks.
  - **Debug & Error Console (`Cmd+Shift+D` / `Ctrl+Shift+D`)**: Global runtime, IPC, Ollama, network, and terminal diagnostic window with JSON report export and one-click AI error resolution.

### Rust Backend Commands & Security Sandbox ([`src-tauri/src/agent.rs`](./src-tauri/src/agent.rs))
- **Filesystem**: `open_project_folder`, `get_project_tree`, `read_file`, `write_file`, `delete_file`, `create_directory`, strictly confined to the opened `project_root` (blocking `..` traversal, external symlinks, and direct `.git` writes).
- **Git Checkpointing**: `init_git_if_needed`, `create_checkpoint` (`"Syndicate AI checkpoint before changes"`), `get_diff_since_checkpoint`, `rollback_to_checkpoint`, and `accept_changes`.
- **Command Whitelist Terminal**: `run_terminal_command` and `get_command_output` spawn binaries directly (no shell invocation), blocking chaining/redirection (`;`, `&&`, `||`, `|`, `>`, `<`, `` ` ``, `$(...)`) and destructive commands (`rm`, `rmdir`, `format`, `mkfs`, `sudo`, `curl`, `wget`, `bash`, `powershell`, etc.) while permitting dev tools (`npm`, `npx`, `node`, `cargo`, `rustc`, `python`, `pytest`, `git status/diff/log/add/commit`, `go`, `tsc`).
- **Persistent Context**: `build_project_context` aggregates tree layout, key manifest/entry files, up to 500 tail lines of project `.log` files, and the last 5 git commits.

---

## What's New (`v0.1.15` – `v0.1.28`)

- **`v0.1.28` — Instruct-First Best-Fit Routing & Accurate CPU-Only Header Indicator**:
  - **Instruct-first model priority (`scoreCodingFamily` / `COMPACT_SWARM_PRIORITY`)**: demoted non-instruct base `starcoder2` models behind instruction-following coders (`qwen2.5-coder`, `deepseek-coder`, `qwen3.5`, `codellama`, `llama3.2`) and kept the user's selected model in `shouldUseSwarm` so Best-Fit resolves an instruct model (e.g., `qwen3.5:4b`) instead of downgrading to base FIM `starcoder2:3b`;
  - **Accurate header `CPU Only` vs `CPU Offload` badge**: distinguishes CPU-only hosts (`gpuVramGb < 4`, `0% VRAM`) cleanly from true GPU VRAM overflow offload.
- **`v0.1.27` — Best-Fit Per-Node Swarm, Measured `tok/s` Dynamic Queue & Credit Breakdown**:
  - **Best-Fit coding model per node (`resolveWorkerModel` / `resolveBestFitModelForHardware`)**: heterogeneous workers pick the strongest coding model fitting their real VRAM/RAM without CPU offload (`8 GB` GPU avoids `12B` spill, `<= 4 GB` runs compact `3B/4B`), eliminating cross-node tag mismatches;
  - **Measured `tok/s` EMA routing + Dynamic Work-Stealing Queue**: coordinator tracks live `measuredTokPerSec` (`eval_count / duration`) across settlements, assigns weighted `heavy`/`medium`/`light` micro-tasks, and dynamically feeds newly freed workers (`swarm-subtask-assigned` with E2E AES-GCM);
  - **Hybrid Local+Remote Swarm, `/api/ps` Offload Badge & Credit Ledger**: local Ollama runs light branches alongside remote GPUs when competitive, Ollama `/api/ps` detects CPU offload in header, and the Network Credits card tracks `Time-for-Compute`, `From Peers`, and `Spent` totals.
- **`v0.1.26` — Fast-Node-First Swarm Routing, Code-Only Chat & Expanded Terminal**:
  - **TFLOPS-aware Swarm scheduling (`filterFastWorkerPool` / `filterFastSwarmWorkers`)**: prioritizes the fastest GPU peers first and holds slow CPU-only nodes solely as fallback instead of creating multi-minute straggler stalls;
  - **Atomic single-task bypass & fast Pass 1/3**: routes concise/single-function prompts directly to the fastest peer without Foreman/Synthesis overhead, and offloads multi-stage Foreman/Synthesis to the GPU peer when far faster than local CPU;
  - **Streamlined Workspace UI**: moved `Tutorial & Manifesto` inside Settings, removed the duplicate `Network & Credits` header button (retaining the clickable `Tier | SYND` pill), switched code prompts to pure code-only output (no chat code duplication or verbose explanations), narrowed the chat pane, and expanded the bottom Sandbox Terminal.
- **`v0.1.25` — Stream-Aware Remote Timeouts, GPU-Safe Auto Routing & Failover**:
  - **Stream-aware coordinator timeout (`JOB_TIMEOUT_MS = 120s` idle / `360s` max)**: active `worker-task-chunk` streams keep refreshing the deadline so heavy remote jobs do not time out mid-generation;
  - **GPU-capable `Auto` P2P routing (`selectAgentP2pRoute`)**: prevents large projects in `Auto` mode from landing on slow Tier `C` CPU-only peers (`gpuVramGb < 6` / low TFLOPS);
  - **Automatic remote retry & local fallback (`dispatchRemoteWithRetry`)**: retries failed/timed-out remote jobs on alternate idle peers and falls back to local Ollama in `Auto` mode.
- **`v0.1.24` — Low-VRAM Bottleneck Optimizer & Parallel CPU Validation**:
  - **RAM `keep_alive` (`-1` / `"30m"`)** eliminating model reload penalties across tasks;
  - **Dynamic `num_gpu` layer calculation** from real free VRAM (`nvidia-smi` / Apple Silicon unified memory minus 1 GB safety margin);
  - **Compact Swarm P2P model routing** (`selectSwarmDispatchModel` favoring `starcoder2:3b`, `Q3_K_M`, `qwen2.5-coder:3b`, `qwen3.5:4b`) + **`num_ctx: 1024 / 2048`** micro-task slicing;
  - **Parallel Multi-Core CPU Validator (`run_parallel_cpu_validation`)** checking JSON, JS, Python, TypeScript, and Rust across CPU threads in milliseconds.
- **`v0.1.23` — Full Multi-OS Auto-Updater (Fedora `.rpm`, Debian `.deb`, Windows `.msi` & ARM64)**: Added package-type detection and desktop terminal launcher (`ptyxis` / `gnome-terminal` / `konsole` / `xfce4-terminal` on Linux; PowerShell console on Windows) for `.rpm`, `.deb`, `.AppImage`, `.exe`, `.msi`, and Git installs.
- **`v0.1.21` – `v0.1.22` — Dedicated `Network & Credits` Dashboard Tab**: Added top-bar `Network & Credits` (`Rete & Crediti`) view + clickable `Tier | SYND` pill and streamlined the bottom-right Agent pane to focus strictly on the Mini-Terminal.
- **`v0.1.20` — macOS WebKit Monterey+ Monaco Fix**: Added Vite pre-transform plugin `monacoWebkitRegexCompat` in both main and Web Worker pipelines to rewrite unguarded positive lookbehind RegExps (`(?<=...)`) in `monaco-editor@0.58.0`, eliminating `Invalid regular expression: invalid group specifier name` runtime crashes on older macOS WKWebView versions.
- **`v0.1.19` — Global Debug & Error Console (`Cmd+Shift+D` / `/debug`)**: Added `DebugConsoleModal` + `debugLogger` capturing `window.error`, unhandled promise rejections, `console.error`/`warn`, IPC, Ollama, and terminal errors with filtering, JSON diagnostic export, and 1-click AI resolution.
- **`v0.1.18` — Unified Agent-First IDE**: Merged legacy Vibe Chat and Code Viewer directly into `AgentWorkspace`, keeping Scratchpad coding, Deep Loop, and Swarm routing seamlessly available inside one workspace.
- **`v0.1.15` – `v0.1.16` — Multi-Tab Editor, Fail-Closed Auth & Clickable Errors**: Added closeable Monaco tabs, working `[Accept All Changes]`, streaming diffs, clickable terminal error badges, and fail-closed `sync_auth_token` heartbeat revocation guards.

---

## System Requirements Overview

| Requirement | Recommended Version | Purpose in Syndicate AI |
| :--- | :--- | :--- |
| **Git** | Latest | Clone the repository and manage updates |
| **Node.js & npm** | `>= 18` (**v20 LTS** or **v22 LTS** recommended) | Builds the React/Vite UI, runs Tauri CLI, and executes the Node.js coordination server (`server/`). LTS versions provide prebuilt `better-sqlite3` binaries (otherwise Python 3 + C/C++ build tools are required to compile it from source). |
| **Rust & Cargo** | Latest stable (`rustup`) | Compiles the Tauri v2 native backend (`src-tauri/`), hardware detection, and CPU benchmark |
| **OS Native Build & WebView Dependencies** | Platform-specific (see below) | Xcode CLT (macOS), VS C++ Build Tools + WebView2 (Windows), WebKitGTK 4.1 + GTK3 + OpenSSL + build tools (Linux) |
| **Ollama + Coding Model** | Latest (`ollama pull codellama:7b`) | Runs local LLM inference (`http://localhost:11434`) and executes worker jobs |
| **GPU Drivers (Optional)** | NVIDIA (`nvidia-smi`) / Apple Silicon | Enables dedicated GPU & VRAM detection (Apple Silicon unified memory is auto-detected via `system_profiler` on macOS) |

### Intelligent Engine Suggestion (Hardware-to-Model Table)

On startup (and inside **Settings → General**), the Rust backend (`recommend_engine`) automatically inspects your hardware and recommends the optimal coding engine with a built-in one-click installer (`install_recommended_model`) showing live download progress and MB/s speed:

| Detected Hardware | Recommended Engine | Ollama Pull Tag | Rationale | Estimated Size |
| :--- | :--- | :--- | :--- | :--- |
| **VRAM >= 24 GB** or **RAM >= 64 GB** *(Pro Node)* | **DeepSeek-Coder-V2:Lite** | `deepseek-coder-v2:16b` | Peak coding intelligence and complex multi-file reasoning | ~16 GB |
| **VRAM >= 8 GB** or **RAM >= 16 GB** *(with GPU / Apple Silicon)* | **Qwen 2.5 Coder:7b** | `qwen2.5-coder:7b` | Best speed-to-quality balance for everyday Vibe Coding | ~4.7 GB |
| **RAM < 16 GB** or **CPU Only** | **StarCoder2:3b** | `starcoder2:3b` | Lightweight, fast, and ideal for snippets on CPU | ~2.0 GB |

*(Apple Silicon Macs automatically prioritize **Unified RAM** over discrete VRAM estimates. If Ollama is not installed or offline, the advisor displays a direct **Download Ollama** prompt.)*

---

## Releases & Versioning

Latest official release: **[Syndicate AI Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)** (current version **`v0.1.36`**).

### Download Prebuilt Installers

Every tagged release (`v*`) triggers [`.github/workflows/release.yml`](./.github/workflows/release.yml) to compile native installers in parallel across Windows, macOS, and Linux — **no Node.js, Rust, or Git installation required**:

| Operating System | Architecture | Published Artifacts |
| :--- | :--- | :--- |
| **Windows** | `x64` | `Syndicate.AI_<ver>_x64-setup.exe` (NSIS), `Syndicate.AI_<ver>_x64_en-US.msi` (WiX) |
| **macOS** | Apple Silicon (`aarch64`) | `Syndicate.AI_<ver>_aarch64.dmg`, `Syndicate.AI_<ver>_aarch64.pkg` |
| **macOS** | Intel (`x64`) | `Syndicate.AI_<ver>_x64.dmg`, `Syndicate.AI_<ver>_x64.pkg` |
| **Linux (Fedora / RHEL)** | `x86_64` | `Syndicate.AI-<ver>-1.x86_64.rpm` |
| **Linux (Ubuntu / Debian)** | `amd64` | `Syndicate.AI_<ver>_amd64.deb` |
| **Linux (Universal)** | `amd64` | `Syndicate.AI_<ver>_amd64.AppImage` |

### In-App Updates & Publishing New Releases

- **Standalone Packaged Apps (`.dmg`, `.pkg`, `_x64-setup.exe`, `.msi`, `.rpm`, `.deb`, `.AppImage`)**: On startup and every 15 minutes, the desktop app queries the GitHub Releases API (`latest`). Clicking the top-bar update button downloads the matching installer directly to `~/.synd-ai/updates/`, launches a visible update terminal where required (PowerShell console on Windows for NSIS `/S` or WiX `.msi`; desktop terminal on Linux for Fedora/RHEL `.rpm` via `dnf`/`rpm` and Ubuntu/Debian `.deb` via `apt`/`dpkg`), swaps macOS `.dmg` / Linux `.AppImage` bundles in-place, and relaunches automatically.
- **Developer Git Installs**: Cloned repositories automatically compare local `HEAD` with `origin/main` and support 1-click `git pull` + local `--build` via the top-bar update button (with a cross-platform 4 GB Node build heap in `scripts/run-build.mjs`).
- **Releasing a New Version (Maintainers)**:
  ```bash
  # 1. Synchronize version & releaseDate across package.json, Cargo.toml, tauri.conf.json, README.md, and docs/
  npm run bump -- patch   # or minor / major

  # 2. Commit, push main, and push the v* tag to trigger automated multi-OS builds
  git push origin main
  git tag vX.Y.Z && git push origin vX.Y.Z
  ```

---

## Native Installers (.exe / .msi / .dmg / .pkg / .rpm / .deb / .AppImage)

Prebuilt native installers are automatically generated and published on **[GitHub Releases](https://github.com/willmartAQE/SyndicateAI/releases/latest)** via [`.github/workflows/release.yml`](./.github/workflows/release.yml) whenever a `v*` tag is pushed (zero Node.js, Rust, or Git setup required for end users):

| Operating System | Generated Installer Formats |
| :--- | :--- |
| **Windows (x64)** | `.exe` (NSIS Setup), `.msi` (WiX) |
| **macOS (Apple Silicon & Intel)** | `.dmg`, `.pkg` |
| **Linux (Fedora, Ubuntu, Universal)** | `.rpm`, `.deb`, `.AppImage` |

To build native installers locally for your current machine:

```bash
npm run package
```

> **Note on unsigned installers**: Until Apple Developer / Windows Authenticode certificates are attached, macOS Gatekeeper or Windows SmartScreen may ask you to confirm launching on the first run (*Right-click → Open* on macOS; *More info → Run anyway* on Windows).

---

## Detailed Installation by Operating System (Build from Source)

Follow the section for your operating system to install all system requirements, runtime dependencies, and **Syndicate AI** from scratch.

### macOS (Apple Silicon & Intel — macOS 10.15+)

#### 1. Install Xcode Command Line Tools
Required for the C/C++ toolchain, linker, and native Rust/Node builds:
```bash
xcode-select --install
```
Wait for the system installer dialog to complete before proceeding.

#### 2. Install Homebrew (Recommended)
If you do not already have [Homebrew](https://brew.sh/):
```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

#### 3. Install Git and Node.js LTS
```bash
brew install git node@22
```
*(Alternatively, install Node.js 20/22 LTS via `nvm` or the official macOS `.pkg` installer from [https://nodejs.org/](https://nodejs.org/). Make sure `node` and `npm` are in your `PATH`.)*

#### 4. Install Rust & Cargo
```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
```

#### 5. Install Ollama & Pull a Coding Model
Install Ollama via Homebrew or from [https://ollama.com/download](https://ollama.com/download):
```bash
brew install --cask ollama
```
Start the Ollama app (or run `ollama serve` in a terminal), then pull at least one coding model:
```bash
ollama pull codellama:7b
# Optional alternatives:
# ollama pull qwen2.5-coder:7b
# ollama pull starcoder
```
*(Apple Silicon unified memory GPU specs are automatically detected via `system_profiler`.)*

#### 6. Verify All Requirements
```bash
git --version
node -v
npm -v
rustc --version
cargo --version
ollama --version
```

#### 7. Clone & Install Syndicate AI
```bash
git clone https://github.com/willmartAQE/SyndicateAI.git
cd SyndicateAI
npm run install:all
```
This installs root frontend/Tauri dependencies, installs coordination server dependencies (`server/`), and creates **`Syndicate AI.app`** on your Desktop (`~/Desktop/Syndicate AI.app`).
- Double-clicking `~/Desktop/Syndicate AI.app` connects directly to the default public coordinator (`https://synd-ai-wm-01.fly.dev`) and launches Syndicate AI (the compiled release binary if built, or dev mode otherwise).
- To build the standalone macOS release `.app` and link it to the Desktop launcher in one command:
  ```bash
  npm run install:desktop -- --build
  ```

---

### Windows (Windows 10 / 11 — x64 & ARM64)

> **Important:** After installing build tools, Node.js, Rust, and Ollama, **close and reopen PowerShell** so the updated `PATH` environment variables are loaded.

#### 1. Install Git for Windows
In **PowerShell**:
```powershell
winget install --id Git.Git -e --source winget
```
*(Or download from [https://git-scm.com/download/win](https://git-scm.com/download/win).)*

#### 2. Install Microsoft Visual Studio C++ Build Tools
Required by Rust (MSVC toolchain), Tauri v2, and native Node.js modules (`better-sqlite3` if compiled from source):
```powershell
winget install Microsoft.VisualStudio.2022.BuildTools
```
Open **Visual Studio Installer**, click **Modify**, and make sure you select:
- **Desktop development with C++** (includes **MSVC v143 C++ x64/x86 build tools** and the **Windows 10/11 SDK**).

#### 3. Ensure Microsoft Edge WebView2 Runtime Is Installed
- **Windows 11**: Pre-installed by default.
- **Windows 10**: Install via `winget` or download the [Evergreen Bootstrapper](https://developer.microsoft.com/en-us/microsoft-edge/webview2/):
  ```powershell
  winget install Microsoft.EdgeWebView2Runtime
  ```

#### 4. Install Node.js LTS
```powershell
winget install OpenJS.NodeJS.LTS
```
*(Or download Node.js 20/22 LTS from [https://nodejs.org/](https://nodejs.org/).)*

#### 5. Install Rust & Cargo
```powershell
winget install Rustlang.Rustup
```
*(Or download `rustup-init.exe` from [https://rustup.rs/](https://rustup.rs/) and keep the default **MSVC** host triple.)*

#### 6. Install Ollama & Pull a Coding Model
```powershell
winget install Ollama.Ollama
```
*(Or download from [https://ollama.com/download](https://ollama.com/download).)*

Make sure Ollama is running (check the system tray icon, or run `ollama serve`), then pull a model:
```powershell
ollama pull codellama:7b
# Optional alternatives:
# ollama pull qwen2.5-coder:7b
# ollama pull starcoder
```
*(Optional: if you have an NVIDIA GPU, ensure up-to-date NVIDIA drivers are installed so `nvidia-smi` is available for automatic GPU/VRAM detection.)*

#### 7. Verify All Requirements
Open a **new** PowerShell window and run:
```powershell
git --version
node -v
npm -v
rustc --version
cargo --version
ollama --version
```

#### 8. Clone & Install Syndicate AI
```powershell
git clone https://github.com/willmartAQE/SyndicateAI.git
cd SyndicateAI
npm run install:all
```
This installs root and `server/` dependencies and automatically creates:
- Desktop shortcut: `Desktop\Syndicate AI.lnk`
- Start Menu shortcut: `Start Menu\Programs\Syndicate AI.lnk`
- Hidden launcher scripts in `%USERPROFILE%\.synd-ai\` (`synd-ai-launch.ps1` and `synd-ai-launch.vbs`) that launch Syndicate AI (already preconfigured for `https://synd-ai-wm-01.fly.dev`).

To compile the native release `.exe` and refresh the shortcuts:
```powershell
npm run install:desktop -- --build
```

---

### Linux (Ubuntu / Debian, Fedora / RHEL, Arch Linux)

#### 1. Install Tauri v2 & Native Build System Dependencies
Choose the command for your distribution:

- **Ubuntu / Debian** (Ubuntu 22.04+ / Debian 12+ — requires `libwebkit2gtk-4.1-dev` for Tauri v2):
  ```bash
  sudo apt update && sudo apt install -y \
    build-essential \
    curl \
    wget \
    file \
    git \
    python3 \
    pkg-config \
    libwebkit2gtk-4.1-dev \
    libssl-dev \
    libgtk-3-dev \
    libayatana-appindicator3-dev \
    librsvg2-dev \
    libxdo-dev \
    patchelf
  ```

- **Fedora / RHEL**:
  ```bash
  sudo dnf install -y \
    @development-tools \
    curl \
    wget \
    file \
    git \
    python3 \
    webkit2gtk4.1-devel \
    openssl-devel \
    gtk3-devel \
    libappindicator-gtk3-devel \
    librsvg2-devel \
    xdotool-devel \
    patchelf
  ```

- **Arch Linux / Manjaro**:
  ```bash
  sudo pacman -Syu --needed \
    base-devel \
    curl \
    wget \
    file \
    git \
    python \
    webkit2gtk-4.1 \
    openssl \
    gtk3 \
    libappindicator-gtk3 \
    librsvg \
    xdotool \
    patchelf
  ```

#### 2. Install Node.js LTS (`v20` or `v22`)
Distribution `apt`/`dnf` repositories often ship outdated Node versions. Installing via **nvm** is recommended:
```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc   # or source ~/.zshrc
nvm install 22
nvm use 22
```

#### 3. Install Rust & Cargo
```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
```

#### 4. Install Ollama & Pull a Coding Model
```bash
curl -fsSL https://ollama.com/install.sh | sh
```
Ensure the Ollama service is running:
```bash
sudo systemctl enable --now ollama
# Or run manually in a terminal if systemd is not used:
# ollama serve
```
Pull at least one coding model:
```bash
ollama pull codellama:7b
# Optional alternatives:
# ollama pull qwen2.5-coder:7b
# ollama pull starcoder
```
*(Optional: for NVIDIA GPUs, install proprietary NVIDIA drivers so `nvidia-smi` is available for automatic GPU/VRAM detection.)*

#### 5. Verify All Requirements
```bash
git --version
node -v
npm -v
rustc --version
cargo --version
ollama --version
```

#### 6. Clone & Install Syndicate AI
```bash
git clone https://github.com/willmartAQE/SyndicateAI.git
cd SyndicateAI
npm run install:all
```
This installs root and `server/` dependencies and creates:
- Desktop launcher: `~/Desktop/synd-ai.desktop`
- Application Menu entry: `~/.local/share/applications/synd-ai.desktop`
- Helper script: `~/.synd-ai/synd-ai-launch.sh` (launches Syndicate AI preconfigured for the public coordinator `https://synd-ai-wm-01.fly.dev`)

> **GNOME / Ubuntu Note:** If double-clicking `synd-ai.desktop` on your Desktop opens it as text or asks for permission, right-click the icon and choose **Allow Launching**.

To compile the native Linux release binary and refresh the launcher:
```bash
npm run install:desktop -- --build
```

---

## Running Syndicate AI

By default, every new installation connects automatically to the public SYND coordinator (**`https://synd-ai-wm-01.fly.dev`**) so nodes across macOS, Windows, and Linux see each other immediately.

### Option 1: Launch Connected to the Public Network
```bash
npm run tauri:dev
```
(Or double-click the Desktop shortcut created by `npm run install:desktop -- --build`.)

### Option 2: Local Testing / Self-Hosting (Server + Tauri Desktop App)
```bash
npm run dev:all
```
This launches simultaneously:
- The local **SYND Coordination Server** on `http://localhost:3001` (WebSocket at `ws://localhost:3001/ws`)
- The **Syndicate AI Tauri Desktop App** (Vite dev server on `http://localhost:1420`) — set **Settings → SYND Coordination Server URL** to `http://localhost:3001` (or pass `VITE_SYND_SERVER_URL=http://localhost:3001`) to point the client to your local server.

### Option 3: Separate Terminals (Local Server + Desktop Client)
Terminal 1 — Coordination server:
```bash
npm run dev:server
```
Terminal 2 — Tauri desktop client:
```bash
npm run tauri:dev
```

### Option 4: Web Preview Only (Browser Mode)
```bash
npm run dev:web
```
*(Note: in browser mode, hardware specs use a simulated fallback because native hardware detection runs through Tauri's Rust backend.)*

### Option 5: Public Coordinator Deployment (HTTPS / WSS)
To connect remote machines across the Internet:
1. Configure environment variables using [server/.env.example](./server/.env.example):
   - `HOST` (default `0.0.0.0`)
   - `PORT` (default `3001`)
   - `CORS_ORIGIN` (default `*`, or comma-separated allowed origins)
   - `DB_PATH` (default `./db.sqlite`)
   - `MAX_BODY_SIZE` (default `2mb`)
2. Deploy `server/` using [server/Dockerfile](./server/Dockerfile):
   ```bash
   docker build -t synd-coordinator ./server
   docker run -d -p 3001:3001 -v synd_data:/data --name synd-coordinator synd-coordinator
   ```
   Or deploy to Fly.io using [server/fly.toml](./server/fly.toml) on a **single machine** (`--ha=false`) with a persistent `synd_data` volume mounted at `/data`, behind TLS so `https://` and `wss://` work seamlessly.
3. Point desktop clients to your public coordinator in **Settings → SYND Coordination Server URL**, or compile with:
   ```bash
   VITE_SYND_SERVER_URL=https://your-coordinator.example.com npm run build
   ```

---

## Production Build & Desktop Shortcut

```bash
# Build React + TypeScript frontend
npm run build

# Package native desktop installers (.app/.dmg, .exe/.msi, .deb/.AppImage)
npm run tauri:build

# Install or refresh the Desktop launcher icon (macOS .app, Linux .desktop + App Menu, Windows .lnk + Start Menu)
npm run install:desktop

# Or build the native release bundle and install the Desktop icon in one step:
npm run install:desktop -- --build
```

---

## Verification & Server Tests

The coordination server includes standalone Node.js integration tests covering task routing, Swarm & ECDSA authentication, E2E encryption, and the Dynamic Assembly Line (hash propagation plus plaintext & E2E failover reassignment):

```bash
node server/test-task-routing.mjs
node server/test-swarm-and-auth.mjs
node server/test-e2e-encryption.mjs
node server/test-assembly-line.mjs
```

---

## Tiering System, SYND Credits & Compute Settlement

The coordination server ([server/index.js](./server/index.js)) classifies each registered node based on the anonymous hardware specs reported by the Rust client:

| Tier | Hardware Requirements | Time-for-Compute Rate | Task Tier Factor (`TF`) |
| :--- | :--- | :--- | :--- |
| **Tier S** | RAM `>= 64 GB` **OR** GPU VRAM `>= 24 GB` | **`3.00 SYND / min`** (`180.0 SYND/h`) | **`0.05 SYND / s`** |
| **Tier A** | RAM `>= 32 GB` **OR** GPU VRAM `>= 12 GB` | **`1.80 SYND / min`** (`108.0 SYND/h`) | **`0.03 SYND / s`** |
| **Tier B** | RAM `>= 16 GB` | **`0.60 SYND / min`** (`36.0 SYND/h`) | **`0.01 SYND / s`** |
| **Tier C** | Everything else | **`0.30 SYND / min`** (`18.0 SYND/h`) | **`0.005 SYND / s`** |

### Credit & Settlement Rules
- **Starter Welcome Bonus**: Every machine registering for the first time receives **2.0 SYND Credits** immediately to test remote and Swarm tasks.
- **Time-for-Compute (Sharing Mode)**: While **Sharing Mode** is active, the Rust backend sends a `POST /heartbeat` request every **5 seconds**. The server credits **SYND Credits per minute based on your hardware Tier** (`3.00` Tier S, `1.80` Tier A, `0.60` Tier B, `0.30` Tier C — exact `60 × TF`, computed as `elapsedSeconds / 60 * tierRate`, capped at `15s` per tick) and persists balances in `server/db.sqlite`.
- **Direct P2P Task Settlement (`TF × seconds`)**: Remote tasks settle directly from requester to the executing worker using the **executing worker's Tier Factor** (`Credits = Executing Worker TF × seconds`, minimum **0.0001 SYND**). For example, a 39.3-second task on a **Tier B** worker (`TF = 0.01`) transfers **0.39 SYND** directly to the Tier B node owner, while a 10-second task on **Tier S** (`TF = 0.05`) transfers **0.50 SYND**, recorded in `task_settlements`.
- **Local Execution**: Running prompts locally via your own Ollama instance always costs **0 SYND Credits**.

---

## Project Architecture

```text
SyndicateAI/
├── LICENSE                                # PolyForm Noncommercial License 1.0.0
├── NOTICE                                 # Copyright, anti-commercial & trademark notice
├── logo.png                               # High-resolution Syndicate AI logo
├── package.json                           # Root scripts and frontend/Tauri dependencies
├── vite.config.ts                         # Vite config (port 1420, chunking, monacoWebkitRegexCompat)
├── tailwind.config.js                     # Tailwind CSS configuration (Dark Mode)
├── public/
│   └── logo.png                           # Web-optimized logo for Splash Screen & UI
├── scripts/
│   ├── bump-version.mjs               # Synchronizes version across packages, README.md & GitHub Pages
│   ├── run-build.mjs                  # Cross-platform heap-safe (4 GB) TypeScript + Vite bundler
│   ├── install-desktop-shortcut.mjs   # Cross-platform Desktop/App Menu launcher installer
│   └── build-installers.mjs           # Native .exe/.msi/.dmg/.pkg/.deb/.rpm/.AppImage packager
├── .github/workflows/
│   └── release.yml                        # Automated multi-OS GitHub Releases installer pipeline
├── src/                                   # React + TypeScript + Zustand frontend
│   ├── App.tsx                            # Top navbar, IT/EN toggle, onboarding, auto-updater & Agent IDE host
│   ├── main.tsx                           # React entrypoint
│   ├── types/index.ts                     # Shared TypeScript interfaces (nodes, swarm, E2E, settlements)
│   ├── i18n/translations.ts               # Complete IT / EN localization dictionary
│   ├── store/useAppStore.ts               # Global Zustand store (chat, Deep Loop, Swarm, network, credits)
│   ├── services/
│   │   ├── tauriBridge.ts                 # Tauri v2 invoke/event wrapper + browser fallback
│   │   └── syndNetworkClient.ts           # WebSocket client for task routing, Swarm & E2E streaming
│   ├── utils/
│   │   ├── codeExtractor.ts               # Markdown code block parser & local Tier calculator
│   │   ├── modelAvailability.ts           # Live per-model node availability counter
│   │   ├── monacoSetup.ts                 # Offline Monaco Web Workers setup for Tauri WebView
│   │   ├── agentPrompt.ts                 # Agent Mode System Prompt & plan/execution prompt builders
│   │   ├── agentActions.ts                # Deterministic tool-call & plan parser + language inference
│   │   ├── terminalErrors.ts              # Sandbox terminal error extractor for click-to-AI fixing
│   │   ├── debugLogger.ts                 # Global runtime/IPC/console error capture (Cmd+Shift+D)
│   │   ├── nodeIdentity.ts                # Local ECDSA P-256 identity & request signing
│   │   ├── e2eCrypto.ts                   # ECDH P-256 + HKDF-SHA256 + AES-256-GCM payload encryption
│   │   └── taskAssemblyLine.ts            # SHA-256 task hashing, Foreman blueprint & local reassembly
│   └── components/
│       ├── agent/                         # Unified 3-panel Agent Mode + Scratchpad + Network UI
│       │   ├── AgentWorkspace.tsx
│       │   ├── AgentFileExplorer.tsx
│       │   ├── AgentEditorDiffPane.tsx
│       │   └── AgentChatTerminalPane.tsx
│       ├── SplashScreen.tsx               # 5-second centered logo splash screen & Zero Personal Data pledge
│       ├── DebugConsoleModal.tsx          # Cmd+Shift+D runtime/IPC/terminal Debug & Error Console modal
│       ├── EngineRecommendationCard.tsx   # Tech-Noir hardware-matched engine advisor & streaming installer
│       ├── NetworkPanel.tsx               # Embedded SYND Credits, Live Power & Leaderboard panel
│       └── SettingsModal.tsx              # Settings modal (Language, Ollama, Server URL, Sharing, Profile)
├── src-tauri/                             # Native Rust backend (Tauri v2)
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   ├── icons/                             # Generated app icons (.icns, .ico, .png) from logo.png
│   └── src/
│       ├── main.rs                        # Streaming Ollama, worker jobs, CPU benchmark, updater & state
│       └── agent.rs                       # Sandboxed FS, Git checkpoints, command whitelist & context builder
└── server/                                # Node.js coordination server
    ├── package.json
    ├── index.js                           # Express API (/health, /register, /heartbeat, /leaderboard,
    │                                      # /network/workers, /settlements, /nodes/:id) + WebSocket (/ws)
    ├── Dockerfile                         # Container image for public coordinator deployment
    ├── fly.toml                           # Fly.io single-machine deployment config with persistent volume
    ├── .env.example                       # Coordinator environment variable template
    ├── test-task-routing.mjs              # Integration test: distributed task routing & settlements
    ├── test-swarm-and-auth.mjs            # Integration test: parallel Swarm & ECDSA authentication
    ├── test-e2e-encryption.mjs            # Integration test: E2E encrypted prompt & token relay
    ├── test-assembly-line.mjs             # Integration test: task hashes & plaintext/E2E failover
    └── db.sqlite                          # Local SQLite database created automatically on startup
```

---

## Troubleshooting

- **"Ollama not detected" banner**: Make sure the Ollama service is running (`ollama serve` or launch the Ollama desktop app) and reachable at `http://localhost:11434`.
- **Model not found**: Run `ollama pull codellama:7b` (or another coding model) and click **Retry** in the app, **or** switch the routing selector to **Auto**, **Net**, or **Swarm** to route your prompt to live SYND Network workers that host the model.
- **Coordination server offline**: By default, the app uses `https://synd-ai-wm-01.fly.dev` (check `https://synd-ai-wm-01.fly.dev/health`). If you switched **Settings** to a local/self-hosted server, ensure `npm run dev:server` is running on port `3001` (verify `http://localhost:3001/health`) or update the Server URL inside **Settings**.
- **`better-sqlite3` fails to install or compile**: Use **Node.js 20 LTS** or **22 LTS** so prebuilt binaries are downloaded automatically; if using a newer/non-LTS Node version, ensure **Python 3** and a C/C++ compiler (`xcode-select --install` on macOS, Visual Studio "Desktop development with C++" on Windows, `build-essential python3` on Linux) are installed.
- **`rustc` or `cargo` command not found**: After installing Rust via `rustup`, run `source "$HOME/.cargo/env"` (macOS/Linux) or close and reopen PowerShell/Terminal (Windows).
- **Linux build fails on WebKitGTK / GTK headers**: Tauri v2 requires `libwebkit2gtk-4.1-dev` (not `4.0`). Re-run the `apt` / `dnf` / `pacman` dependency command in the Linux section above.
- **Windows linker (`link.exe`) or WebView2 error**: Open **Visual Studio Installer** and verify the **Desktop development with C++** workload is installed, and ensure **Microsoft Edge WebView2 Runtime** is present on Windows 10.
- **Port `3001` or `1420` already in use**: Stop any leftover `node` or `vite` process listening on `3001` (coordinator) or `1420` (Vite frontend) before running `npm run dev:all`.
- **Inspecting runtime, IPC, or WebKit/Monaco errors**: Press **`Cmd+Shift+D`** (macOS) / **`Ctrl+Shift+D`** (Windows/Linux) or type `/debug` in Agent Chat to open the **Debug & Error Console**, filter logs, copy a full JSON diagnostic report, or click **Resolve with AI**. Note that `vite.config.ts` automatically rewrites Monaco `0.58.0` lookbehind RegExps (`monacoWebkitRegexCompat`) for macOS Monterey WKWebView compatibility.

---

## License & Intellectual Property

- **License**: **[PolyForm Noncommercial License 1.0.0](./LICENSE)** (`Copyright (c) 2026 Luca Perini` — see [NOTICE](./NOTICE)).
- **Permitted**: Reading, inspecting, compiling, modifying, and running **Syndicate AI** for personal, educational, research, and strictly non-commercial purposes.
- **Prohibited without a written commercial license**: Selling, reselling, commercial hosting/SaaS, commercial redistribution, bundling into paid products, or monetizing derivative works.
- **Brand & Trademarks**: As stated in [NOTICE](./NOTICE), all rights to the **Syndicate AI** / **SYND** names, slogan, and visual assets (`logo.png`, `public/logo.png`, `src-tauri/icons/*`) are strictly reserved.


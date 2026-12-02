<p align="center">
  <img src="./logo.png" alt="Synd AI Logo" width="260" />
</p>

<h1 align="center">Synd AI — Decentralized Vibe Coding</h1>

<p align="center">
  <em>SYND: The Alliance They Can’t Control. One Machine is a Tool. The Syndicate is a Weapon.</em>
</p>

---

**Synd AI** is a cross-platform desktop application (macOS, Windows, Linux) built with **Tauri v2**, **React 18**, **Rust**, and **Ollama** that lets developers write prompts to generate code locally while sharing strictly anonymous idle compute capacity with the network in exchange for **SYND Credits**.

---

## Privacy & Zero Personal Data Guarantee

Synd AI is built around **Privacy-by-Design**. Only anonymous hardware compute capacity is ever shared — **never personal data**.

### What Synd AI NEVER Collects, Reads, or Stores
- **Zero personal identity**: No accounts, no emails, no names, no phone numbers, no OS user/hostname reading (even the Rust backend never reads `System::host_name()`).
- **Zero IP or network tracking**: The coordination server never logs or stores client IP addresses, cookies, or telemetry trackers.
- **Local vs Network Privacy**: In **Local** mode (or **Auto** when the model is installed locally), prompts, chat history, and generated code stay **100% local** on your machine via Ollama. When using **SYND Network** or **Parallel Swarm** routing, prompts and streaming tokens are **End-to-End encrypted** (`ECDH P-256 + HKDF-SHA256 + AES-256-GCM`) between the requester and each anonymous worker—the coordinator only relays opaque ciphertext with zero prompt persistence.

### Exact Anonymous Payload Shared with the Coordinator
When registering a node (`POST /register`) or sending a heartbeat (`POST /heartbeat`), the client only sends:
- A random UUID (`nodeId`) + an anonymous alias (e.g., `SYND-A4K9`)
- Hardware compute specs (`cpuModel`, `cpuCores`, `ramGb`, `gpuName`, `gpuVramGb`)
- Boolean `sharing` status (`true` / `false`)

---

## Key Features

1. **Streaming Vibe Coding Chat + Deep Loop Mode + Distributed Task Routing & Parallel Swarm**: Write coding prompts and stream code from your local Ollama model (`codellama:7b`, `starcoder`, or any locally installed model), route single tasks across live SYND Network nodes (`Local` / `Auto` / `Net`), or launch **Parallel Swarm (`Swarm`)** to fan out specialist branches simultaneously across multiple distinct live nodes and merge them via **Fan-In Synthesis**. Toggle **Deep Loop** (`Off` / `2× Eco` / `3× Max`) for Inkling-inspired *Draft → Silent Micro-Audit (max 220 tokens) → Surgical Refine* with smart **Early-Exit (`PASS_OK`)**, `keep_alive` RAM caching, anti-repetition loop guard, and instant **Stop**.
2. **Proportional Compute Settlement & Signed Anonymous Identity**: When routing tasks or Swarm branches across live worker nodes in Sharing Mode, the coordinator measures server-side execution duration and transfers **SYND Credits** from requester to each contributing worker in exact proportion to `worker_tflops × duration_sec` (`0.0001 SYND / (TFLOPS·s)`, minimum `0.0001 SYND` per remote task). Each node generates a local anonymous **ECDSA P-256** keypair (`X-Synd-Token` session authentication) to prevent node spoofing without any personal data. Local execution always consumes **0 SYND Credits**.
2. **Interactive Code Viewer**: Automatic fenced code block extraction with syntax highlighting (`highlight.js`), line numbers, live edit mode, one-click copy, and file download.
3. **Bilingual Interface (IT / EN) & Splash Screen**: Instant Italian/English language switcher in the top bar and settings modal, plus a centered 5-second startup splash screen with the Zero Personal Data pledge.
4. **Live SYND Compute Power**: Real-time aggregation across all live online nodes combining a **real multithreaded Rust FP32 CPU mini-benchmark** (`GFLOPS`) with **GPU-class calibration** (distinguishing integrated GPUs, Apple Silicon unified memory, and dedicated NVIDIA/AMD cards) to show total **CPU Cores**, **Live RAM (GB)**, **GPU VRAM (GB)**, and calibrated **TFLOPS**.
5. **Automatic Hardware Tiering (S / A / B / C)**: Native Rust detection of CPU, RAM, and GPU VRAM to classify your node on the network.
6. **Sharing Mode & "Time-for-Compute" SYND Credits**: Toggle resource sharing when your machine is idle; the client sends a heartbeat every 5 seconds to the coordination server, earning **0.01 SYND Credits per minute** persisted in SQLite.
7. **Live Leaderboard**: Real-time anonymous node rankings synchronized over WebSocket and HTTP.

---

## Prerequisites

Make sure the following tools are installed on your machine:

- **Node.js** `>= 18` (`v20+` or `v22+` recommended) and `npm`
- **Rust & Cargo** (`rustup` — required to build the Tauri backend)
- **Tauri v2 System Dependencies**:
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)
  - **Linux (Ubuntu/Debian)**: `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`
  - **Windows**: Microsoft Visual Studio C++ Build Tools & WebView2
- **Ollama**: Download and install Ollama from [https://ollama.com/download](https://ollama.com/download), then pull a coding model:

```bash
ollama pull codellama:7b
# or alternatively:
ollama pull starcoder
```

---

## Installation

Clone the repository and install dependencies for both the desktop client and the coordination server:

```bash
git clone https://github.com/willmartAQE/syndAI.git
cd syndAI
npm run install:all
```

*(This installs root and server packages and automatically creates the **Synd AI** Desktop icon on macOS, Linux, and Windows.)*

---

## Running in Development

### Option 1: Start Everything with One Command (Server + Tauri Desktop App)

```bash
npm run dev:all
```

This launches simultaneously:
- The **SYND Coordination Server** on `http://localhost:3001` (WebSocket at `ws://localhost:3001/ws`)
- The **Synd AI Tauri Desktop App** (Vite dev server on `http://localhost:1420`)

### Option 2: Separate Terminals

Terminal 1 — Coordination server:
```bash
npm run dev:server
```

Terminal 2 — Tauri desktop client:
```bash
npm run tauri:dev
```

### Option 3: Web Preview Only (Browser Mode)
```bash
npm run dev:web
```
*(Note: in browser mode, hardware specs use a simulated fallback because native hardware detection runs through Tauri's Rust backend.)*

### Option 4: Public Coordinator Deployment (HTTPS / WSS)
To connect remote machines across the Internet:
- Deploy `server/` using [server/Dockerfile](./server/Dockerfile) and [server/fly.toml](./server/fly.toml), and configure [server/.env.example](./server/.env.example) behind a TLS proxy (Caddy, Nginx, Fly.io, Railway, Render) so `https://` and `wss://` work seamlessly.
- Point clients to your public coordinator in **Settings → SYND Coordination Server URL** or build with `VITE_SYND_SERVER_URL=https://your-coordinator.example.com`.

---

## Production Build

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

## Tiering System & SYND Credits

The coordination server (`server/index.js`) classifies each registered node based on the anonymous hardware specs reported by the Rust client:

| Tier | Hardware Requirements |
| :--- | :--- |
| **Tier S** | RAM `>= 64 GB` **OR** GPU VRAM `>= 24 GB` |
| **Tier A** | RAM `>= 32 GB` **OR** GPU VRAM `>= 12 GB` |
| **Tier B** | RAM `>= 16 GB` |
| **Tier C** | Everything else |

### "Time-for-Compute" SYND Credit Rules
- While **Sharing Mode** is active, the Rust backend sends a `POST /heartbeat` request every **5 seconds**.
- The server credits **0.01 SYND Credits per minute** of active sharing (`elapsedSeconds / 60 * 0.01`) and persists balances in `server/db.sqlite`.

---

## Project Architecture

```text
syndAI/
├── logo.png                      # High-resolution Synd AI logo
├── package.json                  # Root scripts and frontend dependencies
├── vite.config.ts                # Vite configuration (port 1420)
├── tailwind.config.js            # Tailwind CSS configuration (Dark Mode)
├── public/
│   └── logo.png                  # Web-optimized logo for Splash Screen & UI
├── src/                          # React + TypeScript + Zustand frontend
│   ├── App.tsx                   # 3-column layout, navbar, IT/EN toggle, Ollama banner
│   ├── i18n/translations.ts      # Complete IT / EN localization dictionary
│   ├── store/useAppStore.ts      # Global Zustand store (chat, models, network, credits)
│   ├── services/tauriBridge.ts   # Tauri v2 invoke/event wrapper + browser fallback
│   ├── utils/codeExtractor.ts    # Markdown code block parser & local Tier calculator
│   └── components/
│       ├── SplashScreen.tsx      # 5-second centered logo splash screen & Zero Personal Data pledge
│       ├── ChatInterface.tsx     # Left sidebar: prompts & chat history
│       ├── CodeViewer.tsx        # Center panel: syntax highlighting & live editing
│       ├── NetworkPanel.tsx      # Right sidebar: SYND Credits, Live Power & Leaderboard
│       └── SettingsModal.tsx     # Settings modal (Language, Ollama, SYND Server, Sharing)
├── src-tauri/                    # Native Rust backend (Tauri v2)
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   ├── icons/                    # Generated app icons from logo.png
│   └── src/main.rs               # Streaming Ollama commands, anonymous hardware specs, heartbeat
└── server/                       # Node.js coordination server
    ├── package.json
    ├── index.js                  # Express API (/register, /heartbeat, /leaderboard) + Live Compute + WS
    └── db.sqlite                 # Local SQLite database created automatically on startup
```

---

## Troubleshooting

- **"Ollama not detected" banner**: Make sure the Ollama service is running (`ollama serve` or launch the Ollama desktop app) and reachable at `http://localhost:11434`.
- **Model not found**: Run `ollama pull codellama:7b` in your terminal, then click **Retry** in the app. In a future protocol release, tasks whose model is unavailable locally will be routed automatically to anonymous compute nodes on the SYND network.
- **Coordination server offline**: Ensure `npm run dev:server` is running on port `3001` (or update the Server URL inside **Settings**).

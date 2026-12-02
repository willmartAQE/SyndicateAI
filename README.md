<p align="center">
  <img src="./logo.png" alt="Synd AI Logo" width="260" />
</p>

<h1 align="center">Synd AI — Decentralized Vibe Coding</h1>

<p align="center">
  <em>A decentralized, peer-to-peer AI network powered by community compute. No data centers, no tokens, no gatekeepers. Just shared power and open intelligence.</em>
</p>

---

**Synd AI** is a cross-platform desktop application (macOS, Windows, Linux) built with **Tauri v2**, **React 18**, **Rust**, and **Ollama** that lets developers write prompts to generate code locally while sharing idle compute with the network in exchange for **P2P Credits**.

---

## Key Features

1. **Streaming Vibe Coding Chat**: Write coding prompts and stream code directly from your local Ollama model (`codellama:7b`, `starcoder`, or any locally installed model).
2. **Interactive Code Viewer**: Automatic fenced code block extraction with syntax highlighting (`highlight.js`), line numbers, live edit mode, one-click copy, and file download.
3. **Bilingual Interface (IT / EN) & Splash Screen**: Instant Italian/English language switcher in the top bar and settings modal, plus a centered 3-second startup splash screen.
4. **Automatic Hardware Tiering (S / A / B / C)**: Native Rust detection of CPU, RAM, and GPU VRAM to classify your node on the network.
5. **Sharing Mode & "Time-for-Compute" Credits**: Toggle resource sharing when your machine is idle; the client sends a heartbeat every 5 seconds to the coordination server, earning **0.01 P2P Credits per minute** persisted in SQLite.
6. **Live Leaderboard**: Real-time contributor rankings synchronized over WebSocket and HTTP.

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

*(This runs `npm install` at the root and `npm --prefix server install` inside `server/`.)*

---

## Running in Development

### Option 1: Start Everything with One Command (Server + Tauri Desktop App)

```bash
npm run dev:all
```

This launches simultaneously:
- The **Coordination Server** on `http://localhost:3001` (WebSocket at `ws://localhost:3001/ws`)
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

---

## Production Build

```bash
# Build React + TypeScript frontend
npm run build

# Package native desktop installers (.app/.dmg, .exe/.msi, .deb/.AppImage)
npm run tauri:build
```

---

## Tiering System & P2P Credits

The coordination server (`server/index.js`) classifies each registered node based on the hardware specs reported by the Rust client:

| Tier | Hardware Requirements |
| :--- | :--- |
| **Tier S** | RAM `>= 64 GB` **OR** GPU VRAM `>= 24 GB` |
| **Tier A** | RAM `>= 32 GB` **OR** GPU VRAM `>= 12 GB` |
| **Tier B** | RAM `>= 16 GB` |
| **Tier C** | Everything else |

### "Time-for-Compute" Credit Rules
- While **Sharing Mode** is active, the Rust backend sends a `POST /heartbeat` request every **5 seconds**.
- The server credits **0.01 P2P Credits per minute** of active sharing (`elapsedSeconds / 60 * 0.01`) and persists balances in `server/db.sqlite`.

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
│       ├── SplashScreen.tsx      # 3-second centered logo splash screen
│       ├── ChatInterface.tsx     # Left sidebar: prompts & chat history
│       ├── CodeViewer.tsx        # Center panel: syntax highlighting & live editing
│       ├── NetworkPanel.tsx      # Right sidebar: Tier, P2P Credits & Leaderboard
│       └── SettingsModal.tsx     # Settings modal (Language, Ollama, Server, Sharing)
├── src-tauri/                    # Native Rust backend (Tauri v2)
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   ├── icons/                    # Generated app icons from logo.png
│   └── src/main.rs               # Streaming Ollama commands, hardware specs, heartbeat
└── server/                       # Node.js coordination server
    ├── package.json
    ├── index.js                  # Express API (/register, /heartbeat, /leaderboard) + WS
    └── db.sqlite                 # Local SQLite database created automatically on startup
```

---

## Troubleshooting

- **"Ollama not detected" banner**: Make sure the Ollama service is running (`ollama serve` or launch the Ollama desktop app) and reachable at `http://localhost:11434`.
- **Model not found**: Run `ollama pull codellama:7b` in your terminal, then click **Retry** in the app. In a future protocol release, tasks whose model is unavailable locally will be routed automatically to peer nodes on the network.
- **Coordination server offline**: Ensure `npm run dev:server` is running on port `3001` (or update the Server URL inside **Settings**).

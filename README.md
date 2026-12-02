# Synd AI — Vibe Coding Decentralizzato

> *A decentralized, peer-to-peer AI network powered by community compute. No data centers, no tokens, no gatekeepers. Just shared power and open intelligence.*

Applicazione desktop cross-platform (macOS, Windows, Linux) basata su **Tauri v2**, **React 18**, **Rust** e **Ollama** per generare codice in locale con modelli AI e condividere la propria potenza di calcolo inutilizzata in cambio di **Crediti P2P**.

---

## Funzionalità Principali

1. **Vibe Coding Chat con Streaming**: Scrivi prompt di programmazione e ricevi codice in streaming dal tuo modello Ollama locale (`codellama:7b`, `starcoder` o qualsiasi altro modello installato).
2. **Code Viewer Interattivo**: Estrazione automatica dei blocchi di codice con syntax highlighting (`highlight.js`), numeri di riga, modalità modifica manuale, copia negli appunti e download diretto del file.
3. **Sistema di Tiering Automatico (S / A / B / C)**: Rilevamento automatico di CPU, RAM e GPU VRAM per classificare il tuo nodo sulla rete.
4. **Sharing Mode & Crediti "Time-for-Compute"**: Attiva la condivisione risorse quando il PC è idle; il client invia heartbeat ogni 5 secondi al server di coordinamento accumulando **0.01 Crediti P2P al minuto** salvati su SQLite.
5. **Leaderboard Live**: Classifica in tempo reale dei nodi contributori sincronizzata via WebSocket e HTTP.

---

## Prerequisiti

Assicurati di avere installato sul tuo sistema:

- **Node.js** `>= 18` (consigliato `v20+` o `v22+`) e `npm`
- **Rust & Cargo** (`rustup` — necessario per compilare il backend Tauri)
- **Dipendenze di sistema Tauri v2**:
  - macOS: Xcode Command Line Tools (`xcode-select --install`)
  - Linux (Ubuntu/Debian): `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`
  - Windows: Microsoft Visual Studio C++ Build Tools & WebView2
- **Ollama**: Scarica e installa Ollama da [https://ollama.com/download](https://ollama.com/download), poi scarica un modello di coding:

```bash
ollama pull codellama:7b
# oppure in alternativa:
ollama pull starcoder
```

---

## Installazione

Clona o apri la cartella del progetto ed esegui l'installazione sia per il client che per il server di coordinamento:

```bash
npm run install:all
```

*(Equivalente a eseguire `npm install` nella root e `npm --prefix server install` nella cartella `server/`).*

---

## Avvio in Sviluppo

### Opzione 1: Avvio completo con un solo comando (Server + App Desktop Tauri)

```bash
npm run dev:all
```

Questo comando avvia contemporaneamente:
- Il **Server di Coordinamento** su `http://localhost:3001` (con WebSocket su `ws://localhost:3001/ws`)
- L'**Applicazione Desktop Tauri** (con frontend Vite su `http://localhost:1420`)

### Opzione 2: Avvio separato (due terminali)

Terminale 1 — Server di coordinamento:
```bash
npm run dev:server
```

Terminale 2 — Client Tauri:
```bash
npm run tauri:dev
```

### Opzione 3: Solo anteprima Web (senza finestra Tauri)
```bash
npm run dev:web
```
*(Nota: in modalità browser le specifiche hardware usano un fallback simulato perché l'accesso hardware nativo passa dal backend Rust di Tauri).*

---

## Build di Produzione

```bash
# Compila frontend React + TypeScript
npm run build

# Genera il pacchetto desktop nativo (.app/.dmg, .exe/.msi, .deb/.AppImage)
npm run tauri:build
```

---

## Sistema di Tiering & Crediti

Il server (`server/index.js`) classifica ogni nodo registrato in base alle specifiche hardware inviate dal client Rust:

| Tier | Requisiti Hardware |
| :--- | :--- |
| **Tier S** | RAM `>= 64 GB` **OPPURE** GPU VRAM `>= 24 GB` |
| **Tier A** | RAM `>= 32 GB` **OPPURE** GPU VRAM `>= 12 GB` |
| **Tier B** | RAM `>= 16 GB` |
| **Tier C** | Tutto il resto |

### Regola Crediti "Time-for-Compute"
- Quando la **Sharing Mode** è attiva, il backend Rust invia un `POST /heartbeat` ogni **5 secondi**.
- Il server accredita **0.01 Crediti P2P ogni minuto** di condivisione effettiva (`elapsedSeconds / 60 * 0.01`) e salva il saldo nel database locale `server/db.sqlite`.

---

## Architettura del Progetto

```text
syndAI/
├── package.json              # Script root e dipendenze frontend
├── vite.config.ts            # Configurazione Vite (porta 1420)
├── tailwind.config.js        # Configurazione Tailwind CSS (Dark Mode)
├── src/                      # Frontend React + TypeScript + Zustand
│   ├── App.tsx               # Layout a 3 colonne, barra superiore, banner Ollama
│   ├── store/useAppStore.ts  # Stato globale Zustand (chat, modelli, rete, crediti)
│   ├── services/tauriBridge.ts # Wrapper comandi Tauri v2 ed eventi stream
│   ├── utils/codeExtractor.ts  # Parser blocchi di codice e calcolo Tier locale
│   └── components/
│       ├── ChatInterface.tsx # Sidebar sinistra: prompt e storico chat
│       ├── CodeViewer.tsx    # Area centrale: syntax highlighting ed editing
│       ├── NetworkPanel.tsx  # Sidebar destra: Tier, Crediti P2P e Leaderboard
│       └── SettingsModal.tsx # Modale impostazioni Ollama, Server e Sharing Mode
├── src-tauri/                # Backend nativo Rust (Tauri v2)
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   └── src/main.rs           # Comandi Ollama streaming, hardware specs, heartbeat
└── server/                   # Server di coordinamento Node.js
    ├── package.json
    ├── index.js              # API Express (/register, /heartbeat, /leaderboard) + WS
    └── db.sqlite             # Database SQLite generato automaticamente all'avvio
```

---

## Risoluzione Problemi

- **Banner "Ollama non rilevato"**: Assicurati che il servizio Ollama sia in esecuzione (`ollama serve` oppure apri l'app Ollama) e raggiungibile su `http://localhost:11434`.
- **Modello non trovato**: Esegui `ollama pull codellama:7b` nel terminale, poi clicca sul pulsante di aggiornamento modelli nell'app. In una futura release, i task senza modello locale verranno instradati automaticamente ai nodi della rete P2P.
- **Server di coordinamento offline**: Verifica che `npm run dev:server` sia attivo sulla porta `3001` (oppure modifica l'URL del server nelle Impostazioni).


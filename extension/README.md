# Syndicate AI

**A free, local-first AI coding agent for VS Code / VSCodium** — autonomous edits, native
diffs and a sandboxed terminal, with **no cloud subscriptions, accounts or telemetry**.

This extension is the VS Code client for **`syndicate-core`**, the Rust sidecar that runs
the agent locally and talks JSON-RPC over stdio.

## Features

- **Agent chat panel** — run autonomous coding tasks from inside the editor.
- **Native VS Code diffs** — accept / reject agent edits with the built-in diff editor
  (`Cmd/Ctrl` accept bar on the `syndicate-diff` scheme).
- **Sandboxed terminal** — a VS Code terminal whose commands are confined by the core
  sandbox (whitelist, path confinement, timeouts).
- **Command palette** — open a project, accept all changes, roll back a checkpoint, or run
  a sandboxed command.
- **Console-free updates of the sidecar** — the `syndicate-core` binary can be updated
  independently of the extension.

## Requirements

- VS Code `^1.85.0` (or a compatible editor such as VSCodium).
- A local model runtime — e.g. [Ollama](https://ollama.com) or a `llama.cpp` GGUF model —
  for generation. Everything runs on your machine.

## Commands

| Command | Description |
|---|---|
| `Syndicate: Apri pannello` | Open the agent panel. |
| `Syndicate: Ping core` | Check connectivity with the sidecar. |
| `Syndicate: Show core status` | Show core status / heartbeat. |
| `Syndicate: Apri progetto` | Open a project folder. |
| `Syndicate: Accetta tutte le modifiche` | Accept all pending agent edits. |
| `Syndicate: Ripristina checkpoint` | Roll back to a checkpoint. |
| `Syndicate: Apri terminale sandbox` | Open the sandboxed terminal. |
| `Syndicate: Esegui comando sandbox` | Run a command in the sandbox. |
| `Syndicate: Aggiorna sidecar` | Update the `syndicate-core` binary. |

## Settings

| Setting | Default | Description |
|---|---|---|
| `syndicate.coreBinaryPath` | `""` | Path to the `syndicate-core` binary. If empty, it is resolved automatically (env `SYNDICATE_CORE_BIN`, the extension `bin/`, or `core/target/debug` in development). |
| `syndicate.heartbeatMs` | `5000` | Interval (ms) of the heartbeat notifications emitted by the core. |
| `syndicate.sidecarUpdateUrl` | `""` | URL of the JSON manifest used to update the `syndicate-core` sidecar. If empty, the updater is disabled. |

## Privacy

Local-first: no accounts, no telemetry. Code and prompts stay on your machine unless you
explicitly join the optional P2P network.

## License

[PolyForm Noncommercial License 1.0.0](LICENSE) — Copyright (c) 2026 Luca Perini.

Project repository: <https://github.com/willmartAQE/SyndicateAI>

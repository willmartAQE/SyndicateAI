// Attivazione dell'estensione: risolve il binario del core, lo avvia e registra i comandi.
// Spike Fase 0: serve a dimostrare il ciclo avvio → registrazione → heartbeat → crediti.

import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CoreRpcClient } from './coreRpcClient';
import { CoreBridge } from './coreBridge';
import { NotificationBus } from './notifications';
import { installCoreRuntime } from './coreRuntime';
import { SyndicateWebviewPanel } from './webviewPanel';
import { NativeDiffController } from './nativeDiff';
import { SyndicatePseudoterminal, type SandboxCommandResult } from './nativeTerminal';
import { applyStoreAction, registerHostModule, startAppRuntime } from './orchestration';
import {
  applySidecarUpdate,
  checkSidecarUpdate,
  defaultDownload,
  defaultFetchText,
  resolveTargetKey,
} from './sidecarUpdater';

interface HeartbeatParams {
  seq: number;
  ts: number;
  nodeId: string | null;
}

let client: CoreRpcClient | undefined;
let notifications: NotificationBus | undefined;
let statusItem: vscode.StatusBarItem | undefined;
let lastHeartbeat: HeartbeatParams | undefined;

/**
 * Risolve il percorso del binario `syndicate-core` in ordine di priorità:
 * impostazione → env → `bin/` dell'estensione (pacchetto) → `core/target/{release,debug}` (sviluppo).
 */
function resolveCoreBinary(context: vscode.ExtensionContext): string | undefined {
  const configured = vscode.workspace
    .getConfiguration('syndicate')
    .get<string>('coreBinaryPath');

  const exeName = process.platform === 'win32' ? 'syndicate-core.exe' : 'syndicate-core';
  const candidates = [
    configured,
    process.env.SYNDICATE_CORE_BIN,
    context.asAbsolutePath(path.join('bin', exeName)),
    context.asAbsolutePath(path.join('..', 'core', 'target', 'release', exeName)),
    context.asAbsolutePath(path.join('..', 'core', 'target', 'debug', exeName)),
  ].filter((candidate): candidate is string => Boolean(candidate));

  return candidates.find((candidate) => fs.existsSync(candidate));
}

export function activate(context: vscode.ExtensionContext): void {
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusItem.command = 'syndicate.showStatus';
  context.subscriptions.push(statusItem);

  const binPath = resolveCoreBinary(context);
  if (!binPath) {
    statusItem.text = '$(warning) Syndicate: core assente';
    statusItem.tooltip = 'Compila `core/` con `cargo build` o imposta `syndicate.coreBinaryPath`';
    statusItem.show();
    void vscode.window.showWarningMessage(
      'Syndicate: binario syndicate-core non trovato. Esegui `cargo build` in core/.'
    );
    return;
  }

  const heartbeatMs =
    vscode.workspace.getConfiguration('syndicate').get<number>('heartbeatMs') ?? 5000;

  client = new CoreRpcClient({
    binPath,
    env: { SYNDICATE_HEARTBEAT_MS: String(heartbeatMs) },
  });

  const bridge = new CoreBridge(client);
  notifications = new NotificationBus(bridge);

  // Instrada `invoke`/`listen` del frontend (orchestratore) sul core e inietta
  // lo storage dell'estensione: da qui in poi `useAppStore` gira nell'host.
  // L'adattatore progetto riproduce `AgentState.project_root` (affondo 2.5c).
  const projectAdapter = installCoreRuntime(bridge, context);

  // Diff nativo (affondo 2.5a): la webview apre `vscode.diff` tramite il modulo
  // host `vscodeNative`; l'accettazione/rifiuto delega allo store (host).
  const nativeDiff = new NativeDiffController();
  registerHostModule('vscodeNative', nativeDiff.hostModule as unknown as Record<string, unknown>);
  context.subscriptions.push(nativeDiff);

  // Notifiche push del core (mappa l'odierno `listen()` di Tauri).
  void notifications.subscribe<HeartbeatParams>('heartbeat', (payload) => {
    lastHeartbeat = payload;
    statusItem!.text = `$(pulse) SYND ${lastHeartbeat.seq}`;
    statusItem!.tooltip = `Syndicate core — node: ${lastHeartbeat.nodeId ?? 'n/d'}`;
    statusItem!.show();
  });
  client.on('error', (error: Error) => {
    statusItem!.text = '$(circle-slash) SYND errore';
    statusItem!.tooltip = error.message;
  });
  client.on('exit', () => {
    statusItem!.text = '$(circle-slash) SYND offline';
  });

  client.start();

  // Runtime di orchestrazione dell'host (affondo 2.6): eventi push del core,
  // polling rete/Ollama, annuncio capabilities e init dell'app girano qui,
  // nell'host, mai nella webview.
  context.subscriptions.push({ dispose: startAppRuntime() });

  // Apre un terminale il cui I/O è la sandbox del core: ogni riga è eseguita da
  // `run_terminal_command` sul project root attivo (affondo 2.5b).
  const openSandboxTerminal = (): vscode.Terminal =>
    vscode.window.createTerminal({
      name: 'Syndicate Sandbox',
      pty: new SyndicatePseudoterminal('Syndicate Sandbox', async (command) => {
        const projectRoot = projectAdapter.getProjectRoot();
        if (!projectRoot) {
          throw new Error('Nessun progetto aperto: apri un progetto per usare la sandbox.');
        }
        return bridge.invoke<SandboxCommandResult>('run_terminal_command', { command, projectRoot });
      }),
    });

  // Root del progetto attivo o `undefined` (+ avviso) per i comandi di palette che
  // operano su un progetto già aperto.
  const projectRootOrWarn = (): string | undefined => {
    const root = projectAdapter.getProjectRoot();
    if (!root) {
      void vscode.window.showWarningMessage(
        'Syndicate: apri prima un progetto (Syndicate: Apri progetto).'
      );
    }
    return root;
  };

  // Updater del sidecar (affondo 3.3): scarica un nuovo `syndicate-core` da un
  // manifest JSON configurabile, verifica lo sha256 e sostituisce il binario con
  // swap atomico. Disattivato finché `syndicate.sidecarUpdateUrl` è vuoto.
  // `silent` = controllo automatico all'attivazione (non mostra nulla se già a posto).
  const updateSidecar = async (silent: boolean): Promise<void> => {
    const manifestUrl =
      vscode.workspace.getConfiguration('syndicate').get<string>('sidecarUpdateUrl') ?? '';
    if (!manifestUrl.trim()) {
      if (!silent) {
        void vscode.window.showWarningMessage(
          'Syndicate: imposta `syndicate.sidecarUpdateUrl` per abilitare gli aggiornamenti del sidecar.'
        );
      }
      return;
    }

    const target = resolveTargetKey(process.platform, process.arch);
    if (!target) {
      if (!silent) {
        void vscode.window.showErrorMessage(
          `Syndicate: piattaforma non supportata (${process.platform}-${process.arch}).`
        );
      }
      return;
    }

    // Versione corrente del sidecar: letta dal core in esecuzione; se offline,
    // si assume la più vecchia così qualunque versione del manifest risulta nuova.
    let currentVersion = '0.0.0';
    try {
      const res = await bridge.invoke<{ version: string }>('get_core_version');
      if (res?.version) currentVersion = res.version;
    } catch {
      // core non disponibile: procedi comunque col confronto su 0.0.0
    }

    const check = await checkSidecarUpdate({
      manifestUrl,
      currentVersion,
      target,
      fetchText: defaultFetchText,
    });

    if (check.reason === 'error') {
      if (!silent) {
        void vscode.window.showErrorMessage(
          `Syndicate: controllo aggiornamento sidecar fallito — ${check.error}`
        );
      }
      return;
    }
    if (!check.updateAvailable || !check.asset) {
      if (!silent) {
        void vscode.window.showInformationMessage(
          `Syndicate: sidecar già aggiornato (v${currentVersion}).`
        );
      }
      return;
    }

    const remoteVersion = check.remoteVersion!;
    const choice = silent
      ? await vscode.window.showInformationMessage(
          `Syndicate: nuova versione del sidecar disponibile (v${remoteVersion}).`,
          'Aggiorna',
          'Più tardi'
        )
      : await vscode.window.showInformationMessage(
          `Aggiornare il sidecar a v${remoteVersion}?`,
          { modal: true },
          'Aggiorna'
        );
    if (choice !== 'Aggiorna') return;

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Syndicate: aggiornamento sidecar v${remoteVersion}…`,
        },
        async () => {
          // Ferma il core per rilasciare il lock del binario (necessario su Windows);
          // verrà riavviato al reload della finestra.
          client?.dispose();
          client = undefined;
          await applySidecarUpdate({ asset: check.asset!, destPath: binPath, download: defaultDownload });
        }
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Syndicate: aggiornamento sidecar fallito — ${(error as Error).message}`
      );
      return;
    }

    const reload = 'Ricarica finestra';
    const action = await vscode.window.showInformationMessage(
      `Syndicate: sidecar aggiornato a v${remoteVersion}. Ricarica per riavviare il core.`,
      reload
    );
    if (action === reload) {
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('syndicate.ping', async () => {
      try {
        const res = await bridge.invoke<{ pong: boolean; ts: number }>('ping');
        void vscode.window.showInformationMessage(
          `Syndicate core: pong=${res.pong} (ts=${res.ts})`
        );
      } catch (error) {
        void vscode.window.showErrorMessage(`Ping fallito: ${(error as Error).message}`);
      }
    }),

    vscode.commands.registerCommand('syndicate.registerNode', async () => {
      const nodeId = `vscode-${vscode.env.machineId.slice(0, 8)}`;
      try {
        const res = await bridge.invoke<{ registered: boolean; nodeId: string }>('node_register', {
          nodeId,
        });
        void vscode.window.showInformationMessage(`Nodo registrato: ${res.nodeId}`);
      } catch (error) {
        void vscode.window.showErrorMessage(
          `Registrazione fallita: ${(error as Error).message}`
        );
      }
    }),

    vscode.commands.registerCommand('syndicate.openChat', () => {
      SyndicateWebviewPanel.show(context, bridge);
    }),

    // Accetta/rifiuta la modifica pendente dall'editor di diff nativo (affondo 2.5a):
    // l'azione gira nello store dell'host, come dal pannello webview.
    vscode.commands.registerCommand('syndicate.acceptNativeDiff', async () => {
      const target = NativeDiffController.activeDiffPath();
      if (!target) {
        void vscode.window.showInformationMessage('Nessun diff Syndicate attivo.');
        return;
      }
      await applyStoreAction('acceptAgentFileChange', [target]);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    }),

    vscode.commands.registerCommand('syndicate.rejectNativeDiff', async () => {
      const target = NativeDiffController.activeDiffPath();
      if (!target) {
        void vscode.window.showInformationMessage('Nessun diff Syndicate attivo.');
        return;
      }
      await applyStoreAction('rejectAgentFileChange', [target]);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    }),

    // Terminale nativo legato alla sandbox del core (affondo 2.5b): la UI è il
    // terminale VS Code, ma ogni comando è eseguito da `run_terminal_command` con
    // il project root del progetto attivo (whitelist/confinamento restano nel core).
    vscode.commands.registerCommand('syndicate.openNativeTerminal', () => {
      openSandboxTerminal().show();
    }),

    // Command palette (affondo 2.5c): le voci delegano alle azioni dello store
    // dell'host (dove gira l'orchestratore) e ai comandi core project-scoped.
    vscode.commands.registerCommand('syndicate.openProject', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Apri progetto Syndicate',
      });
      const root = picked?.[0]?.fsPath;
      if (!root) return;
      await applyStoreAction('openAgentProject', [root]);
      SyndicateWebviewPanel.show(context, bridge);
    }),

    vscode.commands.registerCommand('syndicate.acceptAllChanges', async () => {
      if (!projectRootOrWarn()) return;
      const result = (await applyStoreAction('acceptAllAgentChanges', [])) as {
        commitSha?: string;
      } | null;
      if (result?.commitSha) {
        void vscode.window.showInformationMessage(
          `Syndicate: modifiche accettate (${result.commitSha.slice(0, 7)}).`
        );
      } else {
        void vscode.window.showWarningMessage('Syndicate: nessuna modifica da accettare.');
      }
    }),

    vscode.commands.registerCommand('syndicate.rollbackCheckpoint', async () => {
      if (!projectRootOrWarn()) return;
      const confirm = await vscode.window.showWarningMessage(
        "Ripristinare il progetto all'ultimo checkpoint?",
        { modal: true },
        'Ripristina'
      );
      if (confirm !== 'Ripristina') return;
      await applyStoreAction('rollbackAgentCheckpoint', []);
      void vscode.window.showInformationMessage('Syndicate: progetto ripristinato al checkpoint.');
    }),

    vscode.commands.registerCommand('syndicate.runSandboxCommand', async () => {
      if (!projectRootOrWarn()) return;
      const command = await vscode.window.showInputBox({
        prompt: 'Comando da eseguire nella sandbox (whitelist del core)',
        placeHolder: 'es. git status',
      });
      if (!command?.trim()) return;
      const terminal = openSandboxTerminal();
      terminal.show();
      terminal.sendText(command.trim());
    }),

    vscode.commands.registerCommand('syndicate.showStatus', async () => {
      try {
        const specs = await bridge.invoke<{
          os: string;
          arch: string;
          cpuCores: number;
        }>('get_hardware_specs');
        const hb = lastHeartbeat
          ? `heartbeat #${lastHeartbeat.seq} (node ${lastHeartbeat.nodeId ?? 'n/d'})`
          : 'nessun heartbeat ricevuto';
        void vscode.window.showInformationMessage(
          `Syndicate core — ${specs.os}/${specs.arch}, ${specs.cpuCores} CPU — ${hb}`
        );
      } catch (error) {
        void vscode.window.showErrorMessage(`Status fallito: ${(error as Error).message}`);
      }
    }),

    vscode.commands.registerCommand('syndicate.updateSidecar', () => updateSidecar(false))
  );

  // Controllo automatico all'attivazione (silenzioso): se `syndicate.sidecarUpdateUrl`
  // è configurato e c'è una nuova versione del sidecar, propone l'aggiornamento.
  void updateSidecar(true);
}

export function deactivate(): void {
  notifications?.dispose();
  notifications = undefined;
  client?.dispose();
  client = undefined;
}

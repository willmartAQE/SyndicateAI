// Pannello webview dell'estensione (Fase 2, affondi 2.4a/2.4c).
//
// Glue VS Code attorno al contratto [`webviewProtocol`]. Crea il WebviewPanel con
// CSP + nonce, carica il bundle (`out/webview/main.js`), inoltra i messaggi
// webview → host a [`dispatchWebviewMessage`] e spinge lo **snapshot serializzabile**
// dello store di orchestrazione (dal bundle orchestratore) host → webview, in modo
// **coalesced** (lo store cambia a raffica durante lo streaming).
//
// La webview è solo view: riceve `state` (snapshot + elenco azioni) e manda `action`.
// Le azioni girano nell'extension host (autoritativo); l'esito torna come
// `action-result`. La logica di rete/agente resta nell'host (spec §4).

import * as vscode from 'vscode';
import type { CoreBridge } from './coreBridge';
import { dispatchWebviewMessage, HostToWebviewMessage, WebviewActionMessage } from './webviewProtocol';
import {
  applyHostCall,
  applyStoreAction,
  listStoreActions,
  selectStoreSnapshot,
  subscribeStore,
} from './orchestration';

/** Coalescing dei push di stato: al più un `state` ogni ~16ms (≈ un frame). */
const STATE_PUSH_INTERVAL_MS = 16;

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let text = '';
  for (let i = 0; i < 32; i += 1) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

export class SyndicateWebviewPanel {
  private static current: SyndicateWebviewPanel | undefined;

  private readonly disposables: vscode.Disposable[] = [];
  private unsubscribeStore: (() => void) | undefined;
  private statePushTimer: NodeJS.Timeout | undefined;

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    private readonly bridge: CoreBridge
  ) {
    this.panel.webview.html = this.buildHtml();
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (raw: unknown) => this.onMessage(raw),
      null,
      this.disposables
    );

    // Propaga alla webview ogni variazione dello store (coalesced).
    this.unsubscribeStore = subscribeStore(() => this.scheduleStatePush());
  }

  static show(context: vscode.ExtensionContext, bridge: CoreBridge): SyndicateWebviewPanel {
    if (SyndicateWebviewPanel.current) {
      SyndicateWebviewPanel.current.panel.reveal();
      return SyndicateWebviewPanel.current;
    }

    const panel = vscode.window.createWebviewPanel(
      'syndicate.chat',
      'Syndicate AI',
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'out', 'webview')],
      }
    );

    SyndicateWebviewPanel.current = new SyndicateWebviewPanel(panel, context.extensionUri, bridge);
    return SyndicateWebviewPanel.current;
  }

  private onMessage(raw: unknown): void {
    // Messaggi non riconosciuti vengono ignorati (contratto aperto a nuove azioni).
    dispatchWebviewMessage(raw, {
      onReady: () => {
        this.postState();
        this.checkCoreLiveness();
      },
      onAction: (action) => this.runAction(action),
    });
  }

  /** Esegue un'azione dello store (o una funzione host) e ne rimanda l'esito. */
  private runAction(action: WebviewActionMessage): void {
    const execution = action.target
      ? applyHostCall(action.target, action.name, action.args)
      : applyStoreAction(action.name, action.args);
    void execution.then(
      (result) =>
        this.post({ kind: 'action-result', id: action.id, ok: true, result: result ?? null }),
      (error: unknown) =>
        this.post({
          kind: 'action-result',
          id: action.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
    );
  }

  /** Verifica la raggiungibilità del core e la comunica alla webview. */
  private checkCoreLiveness(): void {
    void this.bridge
      .invoke('get_hardware_specs')
      .then(() => this.post({ kind: 'event', channel: 'core-status', payload: { online: true } }))
      .catch(() =>
        this.post({ kind: 'event', channel: 'core-status', payload: { online: false } })
      );
  }

  /** Programma un push di stato coalesced (evita una raffica durante lo streaming). */
  private scheduleStatePush(): void {
    if (this.statePushTimer) {
      return;
    }
    this.statePushTimer = setTimeout(() => {
      this.statePushTimer = undefined;
      this.postState();
    }, STATE_PUSH_INTERVAL_MS);
  }

  private postState(): void {
    this.post({ kind: 'state', state: selectStoreSnapshot(), actions: listStoreActions() });
  }

  private post(message: HostToWebviewMessage): void {
    void this.panel.webview.postMessage(message);
  }

  private buildHtml(): string {
    const webview = this.panel.webview;
    const nonce = getNonce();
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'out', 'webview', 'main.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'out', 'webview', 'main.css')
    );
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `img-src ${webview.cspSource} data:`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="it">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="stylesheet" href="${styleUri}" />
    <title>Syndicate AI</title>
  </head>
  <body>
    <div id="root"></div>
    <script nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
  }

  private dispose(): void {
    SyndicateWebviewPanel.current = undefined;
    if (this.statePushTimer) {
      clearTimeout(this.statePushTimer);
      this.statePushTimer = undefined;
    }
    this.unsubscribeStore?.();
    this.unsubscribeStore = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}

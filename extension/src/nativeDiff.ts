// Diff nativo di VS Code (Fase 2, affondo 2.5a).
//
// Apre l'editor di confronto nativo (`vscode.diff`) sui contenuti original/proposed
// di una modifica pendente (`AgentPendingChange`). I contenuti sono serviti da un
// `TextDocumentContentProvider` su schema dedicato: la webview non fa I/O, chiede
// al host di aprire il diff tramite il modulo host `vscodeNative` (registry
// `applyHostCall`), e l'host espone i due lati come documenti virtuali read-only.
//
// I bottoni di accettazione/rifiuto vivono nella barra del titolo dell'editor nativo
// (contributi `editor/title` in package.json) e delegano alle azioni dello store
// (`acceptAgentFileChange`/`rejectAgentFileChange`) già eseguite nell'host.

import * as vscode from 'vscode';

/** Schema degli URI virtuali serviti dal provider. */
export const NATIVE_DIFF_SCHEME = 'syndicate-diff';

export interface OpenNativeDiffParams {
  /** Percorso relativo del file nel progetto (identifica la modifica pendente). */
  path: string;
  originalContent?: string;
  proposedContent?: string;
  title?: string;
}

class NativeDiffContentProvider implements vscode.TextDocumentContentProvider {
  private readonly contents = new Map<string, string>();
  private seq = 0;

  /**
   * Registra un contenuto e ritorna l'URI virtuale che lo serve. Il `path` reale
   * è trasportato nel `query` così i comandi (accetta/rifiuta) sanno su quale
   * modifica agire leggendo l'editor attivo.
   */
  createUri(content: string, label: string, path: string): vscode.Uri {
    const token = `v${this.seq}`;
    this.seq += 1;
    this.contents.set(token, content);
    return vscode.Uri.from({
      scheme: NATIVE_DIFF_SCHEME,
      path: `/${token}/${label}`,
      query: path,
    });
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    const token = uri.path.split('/')[1] ?? '';
    return this.contents.get(token) ?? '';
  }
}

export class NativeDiffController implements vscode.Disposable {
  private readonly provider = new NativeDiffContentProvider();
  private readonly registration: vscode.Disposable;

  constructor() {
    this.registration = vscode.workspace.registerTextDocumentContentProvider(
      NATIVE_DIFF_SCHEME,
      this.provider
    );
  }

  /**
   * Modulo host esposto alla webview (registry `applyHostCall`). Apre il diff
   * nativo per i contenuti ricevuti; ritorna `true` se l'apertura è riuscita.
   */
  readonly hostModule = {
    openDiff: async (params: OpenNativeDiffParams): Promise<boolean> => {
      const basename = params.path.split('/').pop() || 'file';
      const original = this.provider.createUri(
        params.originalContent ?? '',
        `${basename} (originale)`,
        params.path
      );
      const modified = this.provider.createUri(
        params.proposedContent ?? '',
        `${basename} (proposto)`,
        params.path
      );
      const title = params.title ?? `Syndicate: ${params.path}`;
      await vscode.commands.executeCommand('vscode.diff', original, modified, title);
      return true;
    },
  };

  /** Percorso del file a cui appartiene l'editor attivo, se è un diff Syndicate. */
  static activeDiffPath(): string | undefined {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || document.uri.scheme !== NATIVE_DIFF_SCHEME) {
      return undefined;
    }
    return document.uri.query || undefined;
  }

  dispose(): void {
    this.registration.dispose();
  }
}

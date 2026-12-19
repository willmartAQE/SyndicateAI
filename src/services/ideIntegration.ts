// Integrazione IDE nativa (Fase 2, affondo 2.5a).
//
// Sorgente **condiviso** con l'app Tauri: nel desktop non esiste un editor di
// confronto nativo di VS Code, quindi qui è un no-op. Nel bundle webview, il
// plugin esbuild di `extension/build-webview.mjs` reindirizza questo modulo verso
// `extension/webview/shims/ideIntegration.ts`, che inoltra la richiesta
// all'extension host (modulo host `vscodeNative` → `vscode.diff`).

export interface NativeDiffRequest {
  /** Percorso relativo del file nel progetto. */
  path: string;
  originalContent?: string;
  proposedContent?: string;
  title?: string;
}

/** Vero solo nella build webview (abilitato dallo shim): nel desktop non c'è diff nativo. */
export const HAS_NATIVE_DIFF = false;

/** Apre il diff nativo di VS Code. Nel desktop è un no-op (ritorna `false`). */
export function openNativeDiff(_request: NativeDiffRequest): Promise<boolean> {
  return Promise.resolve(false);
}

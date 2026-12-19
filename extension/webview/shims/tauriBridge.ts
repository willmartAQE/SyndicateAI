// Shim di `tauriBridge` per il bundle webview (Fase 2, affondo 2.4c).
//
// I componenti React (condivisi con l'app Tauri) importano da
// `*/services/tauriBridge`; il plugin esbuild di `build-webview.mjs` reindirizza
// quelle import qui. La webview non fa I/O: ogni funzione **inoltra** la chiamata
// all'extension host, che esegue il vero `tauriBridge` (transport nativo sul core)
// e ne rimanda il risultato (`callHost` → `applyHostCall` sull'host).
//
// Sono **inerti** solo le funzioni che non attraversano il confine perché ricevono
// callback (`subscribeTauriEvents`) o proprietà di runtime (`isTauriRuntime`):
// l'host resta autoritativo e, nel modello a store ombra, lo stato torna alla
// webview come snapshot.

import { callHost } from '../bridge';

function forward(fn: string) {
  return (...args: unknown[]): Promise<unknown> => callHost('tauriBridge', fn, args);
}

// Aggiornamenti applicazione
export const checkAppUpdate = forward('checkAppUpdate');
export const triggerAppUpdate = forward('triggerAppUpdate');
export const openExternalUrl = forward('openExternalUrl');

// Link esterni / ricerca web
export const fetchExternalLinks = forward('fetchExternalLinks');
export const searchExternalContext = forward('searchExternalContext');

// Progetto / Git / RAG (letto dai componenti)
export const getDiffSinceCheckpoint = forward('getDiffSinceCheckpoint');
export const queryProjectRag = forward('queryProjectRag');
export const readProjectFile = forward('readProjectFile');
export const searchProjectFiles = forward('searchProjectFiles');
export const saveCodeFile = forward('saveCodeFile');
export const readDroppedAttachment = forward('readDroppedAttachment');

// Context index / Voice
export const ctxClear = forward('ctxClear');
export const ctxSearch = forward('ctxSearch');
export const ctxStats = forward('ctxStats');
export const cancelVoiceDictationInstall = forward('cancelVoiceDictationInstall');
export const ensureVoiceDictationReady = forward('ensureVoiceDictationReady');

/** Nell'estensione il trasporto nativo è sempre presente (l'host parla col core). */
export function isTauriRuntime(): boolean {
  return true;
}

/**
 * Gli eventi push sono gestiti dall'host (che aggiorna lo store); la webview
 * riceve lo stato via snapshot. Qui non c'è nulla da sottoscrivere.
 */
export function subscribeTauriEvents(_handlers?: unknown): Promise<() => void> {
  return Promise.resolve(() => {});
}

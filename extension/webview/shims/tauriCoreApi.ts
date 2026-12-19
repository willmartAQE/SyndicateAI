// Shim di `@tauri-apps/api/core` / `@tauri-apps/api/event` per la webview (Fase 2, affondo 2.4c).
//
// L'API nativa Tauri non esiste nella webview VS Code: l'I/O passa dal trasporto
// RPC del core, che vive **solo** nell'extension host (spec §4). Questo modulo
// rimpiazza le import di `rpcRuntime` nel bundle webview con stub inerti.

export async function invoke(): Promise<never> {
  throw new Error('Tauri invoke non disponibile nella webview: usa il ponte RPC.');
}

export async function listen(): Promise<() => void> {
  return () => {};
}

export type UnlistenFn = () => void;

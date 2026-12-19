// Shim di `@tauri-apps/api/webview` per la webview (Fase 2, affondo 2.4c).
//
// Il drag&drop nativo Tauri (`getCurrentWebview().onDragDropEvent`) non esiste in
// VS Code; il drop dei file è gestito dall'host/UI nativa. Stub inerte.

export function getCurrentWebview(): {
  onDragDropEvent: (cb?: unknown) => Promise<() => void>;
} {
  return {
    onDragDropEvent: () => Promise.resolve(() => {}),
  };
}

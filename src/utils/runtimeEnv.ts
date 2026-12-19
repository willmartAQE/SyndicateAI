// Ambiente runtime host-agnostico (Fase 2 del re-platforming).
//
// Nella webview (renderer Tauri, browser) si usano `globalThis.crypto` e
// `localStorage`. Nell'extension host Node si usa `globalThis.crypto` (Node >= 19)
// e uno storage chiave-valore **iniettato** (es. `vscode.ExtensionContext.globalState`);
// in mancanza di iniezione si ricade su `localStorage` se presente, altrimenti su
// una mappa in memoria.
//
// Obiettivo: gli util runtime (`e2eCrypto`, `nodeIdentity`, `projectHistory`) non
// dipendono più da `window`/`localStorage` diretti, restando invariati per la webview.

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

class InMemoryKeyValueStore implements KeyValueStore {
  private readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

let injectedStore: KeyValueStore | undefined;
let resolvedStore: KeyValueStore | undefined;

/** Inietta lo storage host-specifico (es. `globalState` dell'extension). */
export function setKeyValueStore(store: KeyValueStore | undefined): void {
  injectedStore = store;
  resolvedStore = undefined;
}

/** Storage chiave-valore attivo: iniettato → `localStorage` → in memoria. */
export function getKeyValueStore(): KeyValueStore {
  if (injectedStore) return injectedStore;
  if (!resolvedStore) {
    resolvedStore = detectLocalStorage() ?? new InMemoryKeyValueStore();
  }
  return resolvedStore;
}

function detectLocalStorage(): KeyValueStore | undefined {
  try {
    const candidate = (globalThis as { localStorage?: Partial<KeyValueStore> }).localStorage;
    if (
      candidate &&
      typeof candidate.getItem === 'function' &&
      typeof candidate.setItem === 'function' &&
      typeof candidate.removeItem === 'function'
    ) {
      return candidate as KeyValueStore;
    }
  } catch {
    // Accesso a `localStorage` vietato dal contesto: ricadi sull'in-memory.
  }
  return undefined;
}

/** WebCrypto host-agnostico (webview e Node >= 19); `undefined` se assente. */
export function getWebCrypto(): Crypto | undefined {
  const candidate = (globalThis as { crypto?: Crypto }).crypto;
  return candidate && candidate.subtle ? candidate : undefined;
}

/** `true` se WebCrypto è disponibile con `subtle` e `getRandomValues`. */
export function hasWebCrypto(): boolean {
  const candidate = getWebCrypto();
  return Boolean(candidate && typeof candidate.getRandomValues === 'function');
}

/**
 * Costruttore WebSocket host-agnostico: `WebSocket` da `globalThis` (browser e
 * Node >= 22). Ritorna `undefined` se assente (es. extension host Node < 22),
 * così i chiamanti possono degradare senza riferirsi direttamente a `window`.
 */
export function getWebSocketCtor(): typeof WebSocket | undefined {
  const candidate = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
  return typeof candidate === 'function' ? candidate : undefined;
}

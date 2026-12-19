// Ponte RPC dell'extension host (Fase 2 del re-platforming).
//
// Sostituisce `invoke`/`listen` di Tauri mantenendo le **firme identiche**:
// le firme di `@tauri-apps/api/core` e `@tauri-apps/api/event` sono replicate,
// così lo swap in `src/services/tauriBridge.ts` → `coreBridge.ts` è meccanico
// (spec §3.4: "le firme pubbliche non cambiano, cambia il trasporto").
//
// Questo file è puro Node (nessuna dipendenza da `vscode`), così è testabile
// in isolamento contro il binario reale.

import { CoreRpcClient } from './coreRpcClient';

export type UnlistenFn = () => void;

/** Evento push con la stessa forma `{ event, payload }` dei `listen` di Tauri. */
export interface BridgeEvent<T = unknown> {
  event: string;
  payload: T;
}

type Handler = (event: BridgeEvent) => void;

/**
 * Adattatore `invoke`/`listen` sopra [`CoreRpcClient`].
 * - `invoke(name, args)` → request/response RPC correlata per id.
 * - `listen(event, cb)` → fan-out per nome dei messaggi di notifica; `cb` riceve
 *   `{ event, payload }` esattamente come i `listen` di Tauri v2.
 */
export class CoreBridge {
  private readonly handlers = new Map<string, Set<Handler>>();

  constructor(private readonly client: CoreRpcClient) {
    this.client.on('notification', ({ method, params }: { method: string; params?: unknown }) => {
      this.dispatch(method, params);
    });
  }

  /** Mappa 1:1 l'`invoke(name, args)` di Tauri v2. */
  invoke<T = unknown>(
    name: string,
    args?: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<T> {
    return this.client.request<T>(name, args, timeoutMs);
  }

  /** Mappa l'`listen(event, cb)` di Tauri: ritorna la funzione di unsubscribe. */
  listen<T = unknown>(event: string, handler: (event: BridgeEvent<T>) => void): Promise<UnlistenFn> {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    const h = handler as Handler;
    set.add(h);
    return Promise.resolve(() => {
      set!.delete(h);
      if (set!.size === 0) {
        this.handlers.delete(event);
      }
    });
  }

  private dispatch(method: string, params: unknown): void {
    const set = this.handlers.get(method);
    if (!set || set.size === 0) return;
    const event: BridgeEvent = { event: method, payload: params };
    // Copia difensiva: un handler può fare unsubscribe durante il fan-out.
    for (const handler of [...set]) handler(event);
  }
}

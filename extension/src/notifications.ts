// Contratto e bus dei canali di notifica push del core (Fase 2, affondo 2.2).
//
// Sorgente unica dei **nomi** dei canali, allineata a:
// - `core/*.rs` — i `notify("nome", payload)` del sidecar;
// - `src/services/tauriBridge.ts::subscribeTauriEvents` — gli eventi `emit` di Tauri.
//
// I payload restano `unknown` sul filo: il consumatore fornisce il tipo con il
// generico di `subscribe`/`subscribeBatched`. Ciò che serve al bus è il
// contratto dei nomi + la classificazione dei canali ad alta frequenza.
//
// Puro Node (nessuna dipendenza da `vscode`), quindi testabile in isolamento.

import { CoreBridge, UnlistenFn } from './coreBridge';

/** Tutti i canali notifica emessi dal core (spec §3.3, più il `heartbeat` di liveness). */
export const NOTIFICATION_CHANNELS = [
  'heartbeat',
  'ollama-chunk',
  'ollama-error',
  'synd-heartbeat',
  'synd-error',
  'synd-auth-expired',
  'worker-job-chunk',
  'engine-install-progress',
  'ollama-install-progress',
  'rag-index-progress',
  'trainer-progress',
  'trainer-log',
  'worker-training-progress',
  'worker-training-log',
  'voice-install-progress',
  'app-exit-requested',
] as const;

export type NotificationName = (typeof NOTIFICATION_CHANNELS)[number];

/**
 * Canali ad alta frequenza (streaming di token / avanzamento). Vengono emessi a
 * raffica; il consumatore li riceve **coalescati** in batch tramite
 * [`NotificationBus.subscribeBatched`] per non essere sommerso (spec §3.3/§6.3).
 */
export const STREAMING_CHANNELS: ReadonlySet<NotificationName> = new Set<NotificationName>([
  'ollama-chunk',
  'worker-job-chunk',
  'rag-index-progress',
  'engine-install-progress',
  'ollama-install-progress',
  'trainer-progress',
  'trainer-log',
  'worker-training-progress',
  'worker-training-log',
  'voice-install-progress',
]);

/**
 * Accumula i payload di un canale streaming e li consegna in batch a intervalli
 * regolari. Il flush avviene al primo evento dopo l'apertura della finestra, così
 * una raffica in un singolo tick viene consegnata tutta insieme.
 */
export class Coalescer<P = unknown> {
  private buffer: P[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly flush: (batch: P[]) => void,
    private readonly intervalMs = 50
  ) {}

  push(payload: P): void {
    this.buffer.push(payload);
    if (this.timer === null) {
      this.timer = setTimeout(() => this.drain(), this.intervalMs);
    }
  }

  /** Svuota il buffer residuo (usato dalla dispose). */
  private drain(): void {
    this.timer = null;
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    this.flush(batch);
  }

  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.drain();
  }
}

/**
 * Facciata tipizzata sul [`CoreBridge`]: sostituisce l'uso diretto di
 * `bridge.listen` per i consumatori di notifiche. Le firme ricalcano `listen` di
 * Tauri (ritorno `Promise<UnlistenFn>`), ma con il nome del canale vincolato a
 * [`NotificationName`].
 */
export class NotificationBus {
  private readonly unlisteners = new Set<UnlistenFn>();
  private readonly coalescers = new Set<Coalescer<unknown>>();

  constructor(private readonly bridge: CoreBridge) {}

  /** Consegna singola (stessa semantica dei `listen` di Tauri). */
  async subscribe<P = unknown>(
    name: NotificationName,
    cb: (payload: P) => void
  ): Promise<UnlistenFn> {
    const unlisten = await this.bridge.listen<P>(name, ({ payload }) => cb(payload));
    this.unlisteners.add(unlisten);
    return () => {
      this.unlisteners.delete(unlisten);
      unlisten();
    };
  }

  /** Consegna coalescata: i payload accumulati arrivano in batch ogni `intervalMs`. */
  async subscribeBatched<P = unknown>(
    name: NotificationName,
    cb: (batch: P[]) => void,
    intervalMs = 50
  ): Promise<UnlistenFn> {
    const coalescer = new Coalescer<P>(cb, intervalMs);
    this.coalescers.add(coalescer as Coalescer<unknown>);
    const unlisten = await this.bridge.listen<P>(name, ({ payload }) => coalescer.push(payload));
    return () => {
      coalescer.dispose();
      this.coalescers.delete(coalescer as Coalescer<unknown>);
      unlisten();
    };
  }

  /** Rimuove tutte le sottoscrizioni attive e svuota i buffer in sospeso. */
  dispose(): void {
    for (const coalescer of this.coalescers) coalescer.dispose();
    this.coalescers.clear();
    for (const unlisten of this.unlisteners) unlisten();
    this.unlisteners.clear();
  }
}

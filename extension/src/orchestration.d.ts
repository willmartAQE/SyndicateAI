// Dichiarazioni del bundle "orchestrazione" (generato da esbuild in
// `out/orchestration.js`, sorgente `orchestration.entry.ts`). Il sorgente è
// escluso da `tsc`; qui si espone solo la superficie usata dall'estensione.
//
// I tipi dello storage sono strutturali per non dipendere dal grafo del frontend;
// quelli dello snapshot vengono dal contratto condiviso `presentationSlice`.

import type { PresentationSnapshot } from './presentationSlice';

export interface OrchestrationKeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface OrchestrationOptions {
  invoke: <T = unknown>(name: string, args?: Record<string, unknown>) => Promise<T>;
  listen: <T = unknown>(
    event: string,
    handler: (event: { event: string; payload: T }) => void
  ) => Promise<() => void>;
  keyValueStore?: OrchestrationKeyValueStore;
}

export function installOrchestration(options: OrchestrationOptions): void;

/** Snapshot serializzabile corrente dello store di orchestrazione (host → webview). */
export function selectStoreSnapshot(): PresentationSnapshot;

/** Nomi delle azioni dello store, inviati alla webview come schema. */
export function listStoreActions(): string[];

/** Notifica sulle variazioni dello store. Ritorna l'unsubscribe. */
export function subscribeStore(listener: (snapshot: PresentationSnapshot) => void): () => void;

/** Esegue un'azione dello store richiesta dalla webview. */
export function applyStoreAction(name: string, args: unknown[]): Promise<unknown>;

/** Root assoluta del progetto attivo (per i comandi core che richiedono `projectRoot`). */
export function getActiveAgentProjectRoot(): string | undefined;

/** Registra un modulo host aggiuntivo invocabile dalla webview (es. superficie VS Code). */
export function registerHostModule(name: string, mod: Record<string, unknown>): void;

/** Esegue una funzione di un modulo host (es. `tauriBridge`) richiesta dalla webview. */
export function applyHostCall(target: string, fn: string, args: unknown[]): Promise<unknown>;

/**
 * Avvia il runtime di orchestrazione dell'host (Fase 2, affondo 2.6): sottoscrive
 * gli eventi push del core, cabla il polling rete/Ollama, annuncia le capabilities
 * del nodo e inizializza l'app. Ritorna la funzione di arresto (cleanup).
 */
export function startAppRuntime(): () => void;

// Entry del bundle "orchestrazione" per l'extension host (Fase 2, affondi 2.3b/2.4c).
//
// Impacchetta il grafo del frontend (`src/`) in un modulo CommonJS caricabile in
// Node, così l'orchestratore (`useAppStore`/`syndNetworkClient`) gira nell'
// extension host con lo **stesso** codice della webview Tauri. Espone:
//   - l'installazione del trasporto RPC nativo (registry di `src/services/rpcRuntime`)
//     e dello storage iniettabile (`src/utils/runtimeEnv`);
//   - il **sezionamento dello store** (spec §4): lo snapshot host → webview
//     (`selectStoreSnapshot`/`subscribeStore`) e il dispatch delle azioni
//     (webview → host) via `applyStoreAction` — la webview è solo view.
//
// Questo file è un entry **solo per esbuild** (escluso da `tsc`, cfr. tsconfig.json).

import { setNativeRpc } from '../../src/services/rpcRuntime';
import type { NativeInvoke, NativeListen } from '../../src/services/rpcRuntime';
import { setKeyValueStore } from '../../src/utils/runtimeEnv';
import type { KeyValueStore } from '../../src/utils/runtimeEnv';
import { useAppStore } from '../../src/store/useAppStore';
import * as tauriBridge from '../../src/services/tauriBridge';
import { syndNetworkClient } from '../../src/services/syndNetworkClient';
import { startAppRuntime } from '../../src/services/appRuntime';
import { PresentationSnapshot, snapshotPresentation } from './presentationSlice';

// Re-export: caricare il bundle valuta l'intero grafo dell'orchestrazione
// (prova che è host-safe) e rende ispezionabili store/bridge nei test headless.
export { hasNativeTransport } from '../../src/services/rpcRuntime';
export { getHardwareSpecs } from '../../src/services/tauriBridge';
export { useAppStore };
export { startAppRuntime };

export interface OrchestrationOptions {
  invoke: NativeInvoke;
  listen: NativeListen;
  keyValueStore?: KeyValueStore;
}

/**
 * Installa il trasporto nativo e (opzionale) lo storage nell'extension host.
 * Da qui in poi `invoke`/`listen` di `tauriBridge` delegano all'adattatore (core).
 */
export function installOrchestration(options: OrchestrationOptions): void {
  if (options.keyValueStore) {
    setKeyValueStore(options.keyValueStore);
  }
  setNativeRpc({ invoke: options.invoke, listen: options.listen });
}

/** Snapshot serializzabile corrente dello store di orchestrazione (host → webview). */
export function selectStoreSnapshot(): PresentationSnapshot {
  return snapshotPresentation(useAppStore.getState() as unknown as Record<string, unknown>);
}

/** Nomi delle azioni dello store (funzioni), inviati una volta alla webview come schema. */
export function listStoreActions(): string[] {
  const state = useAppStore.getState() as unknown as Record<string, unknown>;
  return Object.keys(state).filter((key) => typeof state[key] === 'function');
}

/** Notifica sulle variazioni dello store. Ritorna l'unsubscribe. */
export function subscribeStore(listener: (snapshot: PresentationSnapshot) => void): () => void {
  return useAppStore.subscribe(() => listener(selectStoreSnapshot()));
}

/**
 * Root del progetto attivo (assoluta), dallo stato dell'orchestrazione. È il
 * valore che i comandi core project-scoped richiedono come `projectRoot` (in Tauri
 * lo iniettava `get_active_project_root`); l'host lo inoltra al sidecar.
 */
export function getActiveAgentProjectRoot(): string | undefined {
  const state = useAppStore.getState() as unknown as Record<string, unknown>;
  const overview = state.agentProjectOverview as { projectRoot?: unknown } | null | undefined;
  const root = overview?.projectRoot;
  return typeof root === 'string' && root.length > 0 ? root : undefined;
}

/**
 * Esegue un'azione dello store richiesta dalla webview (proxy di `useAppStore`).
 * L'host resta autoritativo: le azioni girano qui, con il trasporto nativo attivo.
 */
export async function applyStoreAction(name: string, args: unknown[]): Promise<unknown> {
  const state = useAppStore.getState() as unknown as Record<string, unknown>;
  const action = state[name];
  if (typeof action !== 'function') {
    throw new Error(`Azione dello store sconosciuta: ${name}`);
  }
  return await (action as (...actionArgs: unknown[]) => unknown)(...(args ?? []));
}

// Moduli host invocabili dalla webview per funzione (stesso principio del proxy
// delle azioni: la webview non fa I/O, inoltra la chiamata e riceve l'esito).
const HOST_MODULES: Record<string, Record<string, unknown>> = {
  tauriBridge: tauriBridge as unknown as Record<string, unknown>,
  syndNetworkClient: syndNetworkClient as unknown as Record<string, unknown>,
};

/**
 * Registra un modulo host aggiuntivo invocabile dalla webview (es. la superficie
 * VS Code nativa iniettata dall'estensione). Il modulo resta nell'extension host:
 * l'estensione passa solo funzioni, mai la webview (spec §4).
 */
export function registerHostModule(name: string, mod: Record<string, unknown>): void {
  HOST_MODULES[name] = mod;
}

/**
 * Esegue una funzione di un modulo host (es. `tauriBridge`) richiesta dalla
 * webview. Gli argomenti e il risultato devono essere serializzabili: le
 * funzioni che ricevono callback (es. `subscribeTauriEvents`) non passano di qui.
 */
export async function applyHostCall(
  target: string,
  fn: string,
  args: unknown[]
): Promise<unknown> {
  const mod = HOST_MODULES[target];
  if (!mod) {
    throw new Error(`Modulo host sconosciuto: ${target}`);
  }
  const callable = mod[fn];
  if (typeof callable !== 'function') {
    throw new Error(`Funzione host sconosciuta: ${target}.${fn}`);
  }
  // `.apply(mod, ...)`: preserva il `this` per i metodi di istanza
  // (es. `syndNetworkClient` è un singleton di classe).
  return await (callable as (...callArgs: unknown[]) => unknown).apply(mod, args ?? []);
}

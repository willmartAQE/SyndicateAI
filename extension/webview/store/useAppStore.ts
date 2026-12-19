// Store **ombra** della webview (Fase 2, affondo 2.4c).
//
// I componenti React (condivisi con l'app Tauri) importano `useAppStore` e lo usano
// come sempre — ma nel bundle webview questa import viene **reindirizzata** qui
// (plugin esbuild in `build-webview.mjs`). Lo store ombra:
//   - rispecchia lo **snapshot** dello store di orchestrazione pushato dall'host
//     (dati read-only: nessun I/O nella webview, spec §4);
//   - espone le azioni come **stub** che inoltrano l'intento all'orchestratore
//     (`callAction`) e ne attendono l'esito: l'host resta autoritativo.
//
// Il tipo `AppStoreState` è importato **type-only** (erased): nessuna dipendenza di
// runtime dallo store reale (che trascinerebbe rete/agente, solo host).

import { create } from 'zustand';
import type { AppStoreState } from '../../../src/store/useAppStore';
import { callAction, getActions, getSnapshot, subscribeSnapshot } from '../bridge';

/** Store ombra: stessa superficie di `AppStoreState`, popolata dall'host. */
export const useAppStore = create<AppStoreState>(() => ({}) as AppStoreState);

// Le azioni dello store reale diventano stub che risalgono all'host. Lo schema dei
// nomi arriva dall'host (elenco delle chiavi funzione) e viene installato una volta.
const installedActions = new Set<string>();

function installActions(names: string[]): void {
  const patch: Record<string, unknown> = {};
  for (const name of names) {
    if (installedActions.has(name)) {
      continue;
    }
    installedActions.add(name);
    patch[name] = (...args: unknown[]) => callAction(name, args);
  }
  if (Object.keys(patch).length > 0) {
    useAppStore.setState(patch as Partial<AppStoreState>, false);
  }
}

subscribeSnapshot((state, actions) => {
  useAppStore.setState(state as Partial<AppStoreState>, false);
  installActions(actions);
});
installActions(getActions());

/** Applica il tema al documento (funzione pura, re-esportata per i componenti). */
export function applyThemeToDocument(theme: string): void {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.classList.toggle('dark', theme === 'dark');
  root.classList.toggle('light', theme === 'light');
}

/** Snapshot iniziale già disponibile (vuoto finché l'host non risponde a `ready`). */
export function hasInitialSnapshot(): boolean {
  return Object.keys(getSnapshot()).length > 0;
}

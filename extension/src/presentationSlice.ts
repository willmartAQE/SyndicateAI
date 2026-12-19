// Slice di presentazione condivisa tra extension host e webview (Fase 2, affondi 2.4b/2.4c).
//
// Sezionamento dello store (spec §4, §11.2): l'orchestrazione (agente/rete/training)
// gira nell'extension host; la webview è **solo view**. Il ponte è:
//
//   - [`PresentationSnapshot`] — istantanea **serializzabile** dello store di
//     orchestrazione, con i **segreti rimossi** (mai `authToken`): i dati che la
//     webview rispecchia in sola lettura;
//   - [`snapshotPresentation`] — proiezione **pura** store → snapshot: elimina le
//     funzioni (le azioni non attraversano il confine come dati) e redige i segreti;
//   - [`StoreActionIntent`] — azione dello store che la webview **inoltra** all'host
//     (proxy delle azioni: la webview non esegue mai I/O).
//
// La webview ospita uno **store ombra** che rispecchia lo snapshot e le cui azioni
// sono stub che risalgono all'orchestratore. Il file non importa lo store né `vscode`:
// è sicuro sia per il bundle host (Node) sia per il bundle webview (browser).

/** Istantanea serializzabile dello store di orchestrazione (dati read-only). */
export type PresentationSnapshot = Record<string, unknown>;

/** Campi dello store mai esposti alla webview (segreti). */
export const REDACTED_STORE_FIELDS: readonly string[] = ['authToken'];

/** Azione dello store inoltrata dalla webview all'orchestratore (proxy di `useAppStore`). */
export interface StoreActionIntent {
  name: string;
  args: unknown[];
}

/**
 * Proiezione **pura** dello stato dello store in uno snapshot serializzabile:
 * mantiene i valori serializzabili, elimina le funzioni (le azioni restano
 * nell'host) e redige i segreti.
 */
export function snapshotPresentation(state: Record<string, unknown>): PresentationSnapshot {
  const snapshot: PresentationSnapshot = {};
  for (const key of Object.keys(state)) {
    if (REDACTED_STORE_FIELDS.includes(key)) {
      continue;
    }
    const value = state[key];
    if (typeof value === 'function') {
      continue;
    }
    snapshot[key] = value;
  }
  return snapshot;
}

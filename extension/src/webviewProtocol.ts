// Contratto dei messaggi tra extension host e webview (Fase 2, affondi 2.4a/2.4c).
//
// La webview è solo **view layer** (spec §4): riceve uno snapshot serializzabile
// dello store di orchestrazione e invia **azioni** (proxy) all'host autoritativo.
// Niente store condiviso: tutto passa da `postMessage` del WebviewPanel. I tipi
// dello snapshot/azioni vivono in [`presentationSlice`]; qui c'è l'involucro di
// trasporto e la logica pura di instradamento (validazione + dispatch), testabile
// senza dipendere da `vscode`.
//
// Direzioni:
//   - host → webview: `state` (snapshot + elenco azioni), `event` (push, es.
//     liveness del core), `action-result` (esito dell'azione richiesta);
//   - webview → host: `ready` (montaggio iniziale), `action` (azione dello store,
//     o — se `target` è valorizzato — una funzione di un modulo host, es.
//     `tauriBridge`).

import { PresentationSnapshot, StoreActionIntent } from './presentationSlice';

/**
 * Azione inoltrata dalla webview, con id di correlazione per la risposta.
 * Senza `target` è un'azione dello store (`useAppStore`); con `target` è una
 * funzione del modulo host indicato (es. `tauriBridge`) — stesso canale, stessa
 * correlazione: la webview resta priva di I/O.
 */
export type WebviewActionMessage = { kind: 'action'; id: number; target?: string } & StoreActionIntent;

/** Messaggi host → webview. */
export type HostToWebviewMessage =
  | { kind: 'state'; state: PresentationSnapshot; actions: string[] }
  | { kind: 'event'; channel: string; payload: unknown }
  | { kind: 'action-result'; id: number; ok: boolean; result?: unknown; error?: string };

/** Messaggi webview → host. */
export type WebviewToHostMessage = { kind: 'ready' } | WebviewActionMessage;

export interface WebviewRouterHandlers {
  onReady?(): void;
  onAction?(action: WebviewActionMessage): void;
}

/** Guardia su un'azione della webview (nome non vuoto, id numerico, args array). */
export function isWebviewAction(value: unknown): value is WebviewActionMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const action = value as { kind?: unknown; id?: unknown; name?: unknown; args?: unknown; target?: unknown };
  return (
    action.kind === 'action' &&
    typeof action.id === 'number' &&
    typeof action.name === 'string' &&
    action.name.length > 0 &&
    Array.isArray(action.args) &&
    (action.target === undefined || typeof action.target === 'string')
  );
}

/**
 * Valida un messaggio webview → host e lo instrada ai callback tipizzati.
 * Ritorna `true` se il messaggio è ben formato e riconosciuto, `false` altrimenti
 * (l'host ignora senza sollevare).
 */
export function dispatchWebviewMessage(raw: unknown, handlers: WebviewRouterHandlers): boolean {
  if (typeof raw !== 'object' || raw === null) {
    return false;
  }
  const message = raw as { kind?: unknown };

  if (message.kind === 'ready') {
    handlers.onReady?.();
    return true;
  }
  if (isWebviewAction(raw)) {
    handlers.onAction?.(raw);
    return true;
  }
  return false;
}

/** Guardia lato webview sui messaggi host → webview. */
export function isHostToWebviewMessage(raw: unknown): raw is HostToWebviewMessage {
  if (typeof raw !== 'object' || raw === null) {
    return false;
  }
  const message = raw as { kind?: unknown; state?: unknown; actions?: unknown; channel?: unknown; id?: unknown };

  if (message.kind === 'state') {
    return (
      typeof message.state === 'object' &&
      message.state !== null &&
      Array.isArray(message.actions)
    );
  }
  if (message.kind === 'event') {
    return typeof message.channel === 'string';
  }
  if (message.kind === 'action-result') {
    return typeof message.id === 'number' && typeof (raw as { ok?: unknown }).ok === 'boolean';
  }
  return false;
}

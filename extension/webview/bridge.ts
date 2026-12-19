// Ponte webview ↔ extension host (Fase 2, affondo 2.4c).
//
// Unico punto in cui la webview acquisisce l'API di VS Code (`acquireVsCodeApi`,
// invocabile una sola volta). Espone:
//   - [`startBridge`] — ascolta i messaggi host → webview e segnala `ready`;
//   - [`callAction`] — inoltra un'azione dello store all'orchestratore e ne attende
//     l'esito (request/response correlato per `id`);
//   - [`subscribeSnapshot`] — notifica sugli snapshot di stato ricevuti dall'host;
//   - [`subscribeEvent`] — notifiche push (es. liveness del core).
//
// La webview resta **solo view**: non esegue I/O, delega tutto all'host (spec §4).

import {
  HostToWebviewMessage,
  isHostToWebviewMessage,
  WebviewToHostMessage,
} from '../src/webviewProtocol';
import { PresentationSnapshot } from '../src/presentationSlice';

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();

function send(message: WebviewToHostMessage): void {
  vscode.postMessage(message);
}

interface PendingCall {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

const pendingCalls = new Map<number, PendingCall>();
let nextCallId = 1;

/** Inoltra un'azione dello store (o una funzione host) e ne attende l'esito. */
export function callAction(name: string, args: unknown[], target?: string): Promise<unknown> {
  const id = nextCallId;
  nextCallId += 1;
  return new Promise<unknown>((resolve, reject) => {
    pendingCalls.set(id, { resolve, reject });
    send({ kind: 'action', id, target, name, args });
  });
}

/** Inoltra una chiamata a una funzione di un modulo host (es. `tauriBridge`). */
export function callHost(target: string, fn: string, args: unknown[]): Promise<unknown> {
  return callAction(fn, args, target);
}

type SnapshotListener = (state: PresentationSnapshot, actions: string[]) => void;
const snapshotListeners = new Set<SnapshotListener>();
let currentState: PresentationSnapshot = {};
let currentActions: string[] = [];

/** Snapshot di stato più recente ricevuto dall'host (vuoto finché non arriva). */
export function getSnapshot(): PresentationSnapshot {
  return currentState;
}

/** Nomi delle azioni dello store forniti dall'host. */
export function getActions(): string[] {
  return currentActions;
}

/** Notifica sugli snapshot host → webview. Ritorna l'unsubscribe. */
export function subscribeSnapshot(listener: SnapshotListener): () => void {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

type EventListener = (payload: unknown) => void;
const eventListeners = new Map<string, Set<EventListener>>();

/** Notifica sulle push host → webview per canale (es. `core-status`). */
export function subscribeEvent(channel: string, listener: EventListener): () => void {
  let listeners = eventListeners.get(channel);
  if (!listeners) {
    listeners = new Set<EventListener>();
    eventListeners.set(channel, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
  };
}

/** Instrada un messaggio host → webview (puro: testabile senza `window`). */
export function handleHostMessage(raw: unknown): void {
  if (!isHostToWebviewMessage(raw)) {
    return;
  }
  if (raw.kind === 'state') {
    currentState = raw.state;
    currentActions = raw.actions;
    for (const listener of snapshotListeners) {
      listener(currentState, currentActions);
    }
  } else if (raw.kind === 'action-result') {
    const call = pendingCalls.get(raw.id);
    if (!call) {
      return;
    }
    pendingCalls.delete(raw.id);
    if (raw.ok) {
      call.resolve(raw.result);
    } else {
      call.reject(new Error(raw.error ?? 'azione fallita'));
    }
  } else if (raw.kind === 'event') {
    const listeners = eventListeners.get(raw.channel);
    if (listeners) {
      for (const listener of listeners) {
        listener(raw.payload);
      }
    }
  }
}

let started = false;

/** Avvia l'ascolto dei messaggi host → webview e segnala `ready`. Idempotente. */
export function startBridge(): void {
  if (started) {
    return;
  }
  started = true;
  window.addEventListener('message', (event: MessageEvent) =>
    handleHostMessage(event.data as HostToWebviewMessage)
  );
  send({ kind: 'ready' });
}

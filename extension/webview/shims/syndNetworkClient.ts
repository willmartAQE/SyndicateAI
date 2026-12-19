// Shim di `syndNetworkClient` per il bundle webview (Fase 2, affondo 2.4c).
//
// Il client di rete (WebSocket) è I/O: vive **solo** nell'extension host (spec §4).
// La webview reindirizza qui le import di `*/services/syndNetworkClient`. I metodi
// senza callback inoltrano all'host; `connect` (che riceve handler) resta inerte:
// la connessione è aperta dall'host e lo stato torna come snapshot.

import { callHost } from '../bridge';

function forward(fn: string) {
  return (...args: unknown[]): Promise<unknown> => callHost('syndNetworkClient', fn, args);
}

export class TrainingCancelledError extends Error {
  constructor(message = 'Training remoto annullato.') {
    super(message);
    this.name = 'TrainingCancelledError';
  }
}

export const syndNetworkClient = {
  /** La connessione WS è dell'host: qui non si apre nulla. */
  connect(_url: string, _handlers?: unknown): () => void {
    return () => {};
  },
  forwardWorkerChunk: forward('forwardWorkerChunk'),
  updateWorkerCapabilities: forward('updateWorkerCapabilities'),
  dispatchRemoteTask: forward('dispatchRemoteTask'),
  dispatchSwarmTask: forward('dispatchSwarmTask'),
  dispatchRemoteTraining: forward('dispatchRemoteTraining'),
  cancelActiveRemoteTask: forward('cancelActiveRemoteTask'),
  cancelRemoteTraining: forward('cancelRemoteTraining'),
  getActiveServerUrl: forward('getActiveServerUrl'),
  mergeCoordinatorUrls: forward('mergeCoordinatorUrls'),
};

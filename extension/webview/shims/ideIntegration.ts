// Shim di `ideIntegration` per il bundle webview (Fase 2, affondo 2.5a).
//
// La webview non apre editor: inoltra la richiesta all'extension host, che apre
// il diff nativo (`vscode.diff`) tramite il modulo host `vscodeNative`
// (registry `applyHostCall`). L'host resta autoritativo.

import { callHost } from '../bridge';
import type { NativeDiffRequest } from '../../../src/services/ideIntegration';

export const HAS_NATIVE_DIFF = true;

export function openNativeDiff(request: NativeDiffRequest): Promise<boolean> {
  return callHost('vscodeNative', 'openDiff', [request]).then((result) => result === true);
}

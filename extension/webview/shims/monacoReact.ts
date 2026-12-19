// Shim di `@monaco-editor/react` per la webview (Fase 2, affondo 2.4c).
//
// L'editor/diff è **nativo VS Code** (spec §5.2): nella webview Monaco non esiste.
// I componenti che lo importano (`AgentEditorDiffPane`) vengono resi inerti.

import React from 'react';

export const loader = {
  config(): void {},
  init(): Promise<unknown> {
    return Promise.resolve(null);
  },
};

export const DiffEditor: React.FC<Record<string, unknown>> = () => null;

const Editor: React.FC<Record<string, unknown>> = () => null;
export default Editor;

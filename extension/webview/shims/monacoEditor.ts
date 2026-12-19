// Shim dell'API Monaco per la webview (Fase 2, affondo 2.4c).
//
// Monaco non gira nella webview (editor/diff nativi VS Code, spec §5.2). Questo
// modulo rimpiazza `monaco-editor/editor/editor.api.js` importato da `monacoSetup`.

export const editor = {};
export const languages = { register: () => {}, getLanguages: () => [] };
export const Uri = { parse: (value: string) => ({ toString: () => value }) };

export default { editor, languages, Uri };

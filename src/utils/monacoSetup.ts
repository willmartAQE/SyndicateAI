import { loader } from '@monaco-editor/react';
import * as monacoApi from 'monaco-editor/editor/editor.api.js';

// Core editor + diff viewer features (senza monaco-lsp-client né ~55 linguaggi esotici)
import 'monaco-editor/features/codeEditor/register.js';
import 'monaco-editor/features/diffEditor/register.js';
import 'monaco-editor/features/codicon/register.js';
import 'monaco-editor/features/bracketMatching/register.js';
import 'monaco-editor/features/clipboard/register.js';
import 'monaco-editor/features/comment/register.js';
import 'monaco-editor/features/contextmenu/register.js';
import 'monaco-editor/features/cursorUndo/register.js';
import 'monaco-editor/features/diffEditorBreadcrumbs/register.js';
import 'monaco-editor/features/dnd/register.js';
import 'monaco-editor/features/find/register.js';
import 'monaco-editor/features/folding/register.js';
import 'monaco-editor/features/fontZoom/register.js';
import 'monaco-editor/features/format/register.js';
import 'monaco-editor/features/gotoLine/register.js';
import 'monaco-editor/features/hover/register.js';
import 'monaco-editor/features/indentation/register.js';
import 'monaco-editor/features/lineSelection/register.js';
import 'monaco-editor/features/linesOperations/register.js';
import 'monaco-editor/features/links/register.js';
import 'monaco-editor/features/multicursor/register.js';
import 'monaco-editor/features/parameterHints/register.js';
import 'monaco-editor/features/quickCommand/register.js';
import 'monaco-editor/features/readOnlyMessage/register.js';
import 'monaco-editor/features/smartSelect/register.js';
import 'monaco-editor/features/snippet/register.js';
import 'monaco-editor/features/suggest/register.js';
import 'monaco-editor/features/wordHighlighter/register.js';
import 'monaco-editor/features/wordOperations/register.js';

// Worker language features (JS/TS, JSON, CSS, HTML)
import 'monaco-editor/languages/features/json/register.js';
import 'monaco-editor/languages/features/css/register.js';
import 'monaco-editor/languages/features/html/register.js';
import 'monaco-editor/languages/features/typescript/register.js';

// Syntax highlighting principale per progetti software comuni
import 'monaco-editor/languages/definitions/typescript/register.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/css/register.js';
import 'monaco-editor/languages/definitions/scss/register.js';
import 'monaco-editor/languages/definitions/less/register.js';
import 'monaco-editor/languages/definitions/html/register.js';
import 'monaco-editor/languages/definitions/xml/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import 'monaco-editor/languages/definitions/yaml/register.js';
import 'monaco-editor/languages/definitions/ini/register.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/rust/register.js';
import 'monaco-editor/languages/definitions/go/register.js';
import 'monaco-editor/languages/definitions/java/register.js';
import 'monaco-editor/languages/definitions/cpp/register.js';
import 'monaco-editor/languages/definitions/csharp/register.js';
import 'monaco-editor/languages/definitions/shell/register.js';
import 'monaco-editor/languages/definitions/powershell/register.js';
import 'monaco-editor/languages/definitions/bat/register.js';
import 'monaco-editor/languages/definitions/sql/register.js';
import 'monaco-editor/languages/definitions/dockerfile/register.js';
import 'monaco-editor/languages/definitions/php/register.js';
import 'monaco-editor/languages/definitions/ruby/register.js';
import 'monaco-editor/languages/definitions/swift/register.js';
import 'monaco-editor/languages/definitions/kotlin/register.js';

import editorWorker from '../workers/editorWorker?worker';
import jsonWorker from '../workers/jsonWorker?worker';
import cssWorker from '../workers/cssWorker?worker';
import htmlWorker from '../workers/htmlWorker?worker';
import tsWorker from '../workers/tsWorker?worker';

let configured = false;

function wrapWorker(worker: Worker, label: string): Worker {
  worker.addEventListener('error', (ev) => {
    const detail = ev.message || `${label} worker error`;
    console.warn(`[Monaco Worker:${label}] ${detail}`);
    ev.preventDefault?.();
  });
  return worker;
}

/**
 * Configura Monaco Editor per l'esecuzione 100% offline dentro Tauri senza CDN esterni.
 */
export function ensureMonacoConfigured(): void {
  if (configured) return;
  configured = true;

  const win = self as typeof self & {
    MonacoEnvironment?: {
      getWorker: (_workerId: string, label: string) => Worker;
    };
  };

  win.MonacoEnvironment = {
    getWorker(_workerId: string, label: string): Worker {
      if (label === 'json') return wrapWorker(new jsonWorker(), label);
      if (label === 'css' || label === 'scss' || label === 'less')
        return wrapWorker(new cssWorker(), label);
      if (label === 'html' || label === 'handlebars' || label === 'razor')
        return wrapWorker(new htmlWorker(), label);
      if (label === 'typescript' || label === 'javascript')
        return wrapWorker(new tsWorker(), label);
      return wrapWorker(new editorWorker(), label || 'editor');
    },
  };

  loader.config({
    monaco: monacoApi as unknown as NonNullable<Parameters<typeof loader.config>[0]>['monaco'],
  });
}

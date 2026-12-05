import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from '../workers/editorWorker?worker';
import jsonWorker from '../workers/jsonWorker?worker';
import cssWorker from '../workers/cssWorker?worker';
import htmlWorker from '../workers/htmlWorker?worker';
import tsWorker from '../workers/tsWorker?worker';

let configured = false;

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
      if (label === 'json') return new jsonWorker();
      if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
      if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
      if (label === 'typescript' || label === 'javascript') return new tsWorker();
      return new editorWorker();
    },
  };

  loader.config({ monaco });
}

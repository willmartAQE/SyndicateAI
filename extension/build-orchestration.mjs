// Build del bundle "orchestrazione" per l'extension host (Fase 2, affondo 2.3b).
//
// Impacchetta il grafo del frontend condiviso (`src/`) in un modulo CommonJS
// caricabile in Node (`out/orchestration.js`). L'entry è `src/orchestration.entry.ts`.
// `@tauri-apps/api` viene incluso ma non chiamato (il ramo nativo è attivo).

import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [path.join(here, 'src', 'orchestration.entry.ts')],
  outfile: path.join(here, 'out', 'orchestration.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  sourcemap: true,
  logLevel: 'info',
});

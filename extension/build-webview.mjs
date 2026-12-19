// Build del bundle della webview (Fase 2, affondi 2.4a/2.4c).
//
// Impacchetta l'entry React (`webview/main.tsx`) in `out/webview/main.js`, un file
// IIFE caricabile dall'HTML del WebviewPanel sotto CSP con nonce. `react`/
// `react-dom` sono risolti da `node_modules` (root) e inclusi nel bundle.
//
// La webview è **solo view** (spec §4): i componenti React sono condivisi con
// l'app Tauri, quindi questo build li **reindirizza** verso:
//   - lo **store ombra** (`webview/store/useAppStore.ts`) al posto di quello reale;
//   - gli **shim** di I/O (`tauriBridge`/`syndNetworkClient`/`@tauri-apps/api`) che
//     inoltrano le chiamate all'host, e di Monaco (editor/diff nativi VS Code).
// Il CSS (Tailwind + `src/index.css`) è compilato a parte in `out/webview/main.css`.

import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs/promises';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import postcssImport from 'postcss-import';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const webviewDir = path.join(here, 'webview');
const outDir = path.join(here, 'out', 'webview');

// Mappa import del frontend Tauri → controparte della webview (store ombra + shim).
// I filtri sono RegExp sullo **specifier** (dai percorsi relativi `./`/`../`).
const REDIRECTS = [
  { filter: /\/services\/tauriBridge$/, to: path.join(webviewDir, 'shims', 'tauriBridge.ts') },
  {
    filter: /\/services\/syndNetworkClient$/,
    to: path.join(webviewDir, 'shims', 'syndNetworkClient.ts'),
  },
  {
    filter: /\/services\/ideIntegration$/,
    to: path.join(webviewDir, 'shims', 'ideIntegration.ts'),
  },
  { filter: /\/store\/useAppStore$/, to: path.join(webviewDir, 'store', 'useAppStore.ts') },
  { filter: /^@tauri-apps\/api\/webview$/, to: path.join(webviewDir, 'shims', 'tauriWebview.ts') },
  { filter: /^@tauri-apps\/api\/(core|event)$/, to: path.join(webviewDir, 'shims', 'tauriCoreApi.ts') },
  { filter: /^@monaco-editor\/react$/, to: path.join(webviewDir, 'shims', 'monacoReact.ts') },
  { filter: /^monaco-editor(\/|$)/, to: path.join(webviewDir, 'shims', 'monacoEditor.ts') },
  { filter: /\/utils\/monacoSetup$/, to: path.join(webviewDir, 'shims', 'monacoSetup.ts') },
];

/** Plugin esbuild: reindirizza le import condivise verso store ombra e shim. */
const webviewRedirectPlugin = {
  name: 'synd-webview-redirect',
  setup(build) {
    for (const { filter, to } of REDIRECTS) {
      build.onResolve({ filter }, () => ({ path: to }));
    }
  },
};

const rootPkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));

await fs.mkdir(outDir, { recursive: true });

await build({
  entryPoints: [path.join(webviewDir, 'main.tsx')],
  outfile: path.join(outDir, 'main.js'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2020',
  jsx: 'automatic',
  sourcemap: true,
  logLevel: 'info',
  define: {
    __APP_VERSION__: JSON.stringify(rootPkg.version ?? '0.0.0'),
    __APP_RELEASE_DATE__: JSON.stringify(rootPkg.releaseDate ?? ''),
  },
  plugins: [webviewRedirectPlugin],
});

// CSS: Tailwind + `src/index.css` → `out/webview/main.css`. I glob di `content`
// sono resi assoluti perché tailwind li risolve rispetto alla cwd (qui: `extension/`).
const tailwindModule = await import(pathToFileURL(path.join(root, 'tailwind.config.js')).href);
const tailwindConfig = tailwindModule.default ?? tailwindModule;
const cssInput = await fs.readFile(path.join(root, 'src', 'index.css'), 'utf8');
const cssResult = await postcss([
  postcssImport({ path: [path.join(root, 'src')] }),
  tailwindcss({
    ...tailwindConfig,
    content: [path.join(root, 'index.html'), path.join(root, 'src', '**', '*.{js,ts,jsx,tsx}')],
  }),
  autoprefixer(),
]).process(cssInput, { from: path.join(root, 'src', 'index.css') });
await fs.writeFile(path.join(outDir, 'main.css'), cssResult.css);

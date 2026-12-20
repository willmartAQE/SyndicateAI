import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import type { Plugin as EsbuildPlugin } from 'esbuild';

const rootPkg = JSON.parse(
  fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version?: string; releaseDate?: string };

/**
 * Riscrive le lookbehind RegExp (`(?<=...)`) di monaco-editor 0.58 non supportate
 * da WebKit / JavaScriptCore su macOS Monterey (pre-Safari 16.4), evitando crash a runtime.
 * Condivisa tra il build (Rollup) e l'ottimizzazione dipendenze di Vite (esbuild, dev).
 */
function rewriteMonacoWebkitRegex(code: string, normalizedId: string): string {
  let next = code;
  if (normalizedId.endsWith('defaultDocumentColorsComputer.js')) {
    next = next
      .replace(
        /^(\s*)const initialValidationRegex\s*=.*$/m,
        `$1const initialValidationRegex = /\\b(rgb|rgba|hsl|hsla)(\\([0-9\\s,.\\\\%\\/]*\\))|(?:^|['"\\s])(#)([A-Fa-f0-9]{8}|[A-Fa-f0-9]{6}|[A-Fa-f0-9]{4}|[A-Fa-f0-9]{3})(?=[\\s'";,)]|$)/gm;`
      )
      .replace(
        'const initialCaptureGroups = initialMatch.filter(captureGroup => captureGroup !== undefined);',
        `const leadChar = initialMatch[0]?.[0];
            if (leadChar && (leadChar === "'" || leadChar === '"' || /\\s/.test(leadChar))) {
                if (typeof initialMatch.index === 'number') initialMatch.index += 1;
                initialMatch[0] = initialMatch[0].slice(1);
            }
            const initialCaptureGroups = initialMatch.filter(captureGroup => captureGroup !== undefined);`
      );
  }
  if (normalizedId.endsWith('fuzzyScorer.js')) {
    next = next.replace('.replace(/(?<=.)#$/, \'\')', ".replace(/^(.+)#$/, '$1')");
  }
  return next;
}

function monacoWebkitRegexCompat(): Plugin {
  return {
    name: 'monaco-webkit-regex-compat',
    enforce: 'pre',
    transform(code, id) {
      const normalizedId = id.replace(/\\/g, '/');
      if (!normalizedId.includes('node_modules/monaco-editor/')) {
        return null;
      }
      const next = rewriteMonacoWebkitRegex(code, normalizedId);
      return next === code ? null : { code: next, map: null };
    },
  };
}

/**
 * In dev Vite pre-bundle le dipendenze con esbuild in `node_modules/.vite/deps`.
 * Quei moduli NON passano dal `transform` plugin (che agisce solo sui moduli sorgente),
 * quindi le lookbehind di monaco sopravvivono e fanno crashare la webview al load.
 * Questo plugin esbuild applica la stessa riscrittura durante l'ottimizzazione.
 */
function monacoWebkitRegexCompatOptimize(): EsbuildPlugin {
  return {
    name: 'monaco-webkit-regex-compat-optimize',
    setup(build) {
      build.onLoad({ filter: /monaco-editor/ }, async (args) => {
        const normalizedId = args.path.replace(/\\/g, '/');
        const code = await fs.promises.readFile(args.path, 'utf8');
        const next = rewriteMonacoWebkitRegex(code, normalizedId);
        if (next === code) return null;
        return { contents: next, loader: 'js' };
      });
    },
  };
}

// Configurazione Vite ottimizzata per Tauri v2
export default defineConfig({
  plugins: [react(), monacoWebkitRegexCompat()],
  worker: {
    format: 'iife',
    plugins: () => [monacoWebkitRegexCompat()],
  },
  optimizeDeps: {
    esbuildOptions: {
      plugins: [monacoWebkitRegexCompatOptimize()],
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(rootPkg.version || '0.1.0'),
    __APP_RELEASE_DATE__: JSON.stringify(
      rootPkg.releaseDate || new Date().toISOString().slice(0, 10)
    ),
  },
  // Evita che Vite pulisca lo schermo del terminale nascondendo i log Rust
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Ignora la cartella Rust per evitare ricaricamenti inutili
      ignored: ['**/src-tauri/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    target: ['es2020', 'safari14'],
    chunkSizeWarningLimit: 5000,
    rollupOptions: {
      output: {
        manualChunks(rawId) {
          const id = rawId.replace(/\\/g, '/');
          if (id.includes('node_modules/monaco-editor') || id.includes('node_modules/@monaco-editor')) {
            return 'vendor-monaco';
          }
          if (id.includes('node_modules/highlight.js')) {
            return 'vendor-highlight';
          }
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/zustand/') ||
            id.includes('node_modules/lucide-react/')
          ) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
});

import fs from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const rootPkg = JSON.parse(
  fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version?: string; releaseDate?: string };

// Configurazione Vite ottimizzata per Tauri v2
export default defineConfig({
  plugins: [react()],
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


import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Configurazione Vite ottimizzata per Tauri v2
export default defineConfig({
  plugins: [react()],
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
});


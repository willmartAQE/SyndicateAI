// Entry della webview (Fase 2, affondi 2.4a/2.4c).
//
// Monta la **App reale** (`src/App.tsx`, condivisa con l'app Tauri) dentro lo store
// ombra: il plugin di `build-webview.mjs` reindirizza le import dei componenti
// (`useAppStore` → store ombra, `tauriBridge`/`syndNetworkClient`/Monaco → shim).
//
// Il ponte [`startBridge`] è il trasporto verso l'extension host: riceve gli
// snapshot di stato (read-only) e inoltra le azioni/osserva gli eventi push. La
// webview resta **solo view** (spec §4). Il bundle è prodotto da `build-webview.mjs`.

import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../../src/App';
import { installGlobalDebugCapture } from '../../src/utils/debugLogger';
import { startBridge } from './bridge';
import { applyThemeToDocument } from './store/useAppStore';

startBridge();
installGlobalDebugCapture();
// Tema di partenza (la CSS usa il dark come default): la App lo riallinea allo
// snapshot non appena arriva dall'host.
applyThemeToDocument('dark');

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

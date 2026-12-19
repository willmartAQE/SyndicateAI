import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { startAppRuntime } from './services/appRuntime';
import { installGlobalDebugCapture } from './utils/debugLogger';
import { ensureMonacoConfigured } from './utils/monacoSetup';

installGlobalDebugCapture();
ensureMonacoConfigured();
// Nel renderer Tauri l'host è l'app stessa: il runtime di orchestrazione (eventi
// push, polling rete/Ollama, capabilities, init) gira qui, non nella webview.
startAppRuntime();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);


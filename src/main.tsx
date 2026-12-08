import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { installGlobalDebugCapture } from './utils/debugLogger';
import { ensureMonacoConfigured } from './utils/monacoSetup';

installGlobalDebugCapture();
ensureMonacoConfigured();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);


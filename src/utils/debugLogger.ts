export type DebugLogLevel = 'error' | 'warn' | 'info';

export interface DebugLogEntry {
  id: string;
  timestamp: number;
  level: DebugLogLevel;
  source: string;
  message: string;
  details?: string;
}

type DebugListener = (entries: DebugLogEntry[]) => void;

const MAX_DEBUG_ENTRIES = 250;
let entries: DebugLogEntry[] = [];
const listeners = new Set<DebugListener>();
let installed = false;
let seq = 0;

function formatArg(val: unknown): string {
  if (val instanceof Error) {
    return val.stack || `${val.name}: ${val.message}`;
  }
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

function notifyListeners(): void {
  const snapshot = entries.slice();
  for (const listener of listeners) {
    listener(snapshot);
  }
}

/**
 * Registra un evento di debug o errore nel buffer globale dell'app (visibile con Cmd+Shift+D).
 */
export function recordDebugLog(entry: Omit<DebugLogEntry, 'id' | 'timestamp'>): void {
  const cleanMessage = entry.message.trim() || '(empty error)';
  const next: DebugLogEntry = {
    id: `dbg-${Date.now()}-${(seq += 1)}`,
    timestamp: Date.now(),
    level: entry.level,
    source: entry.source,
    message: cleanMessage,
    details: entry.details?.trim() || undefined,
  };
  entries = [next, ...entries].slice(0, MAX_DEBUG_ENTRIES);
  notifyListeners();
}

export function getDebugLogs(): DebugLogEntry[] {
  return entries.slice();
}

export function clearDebugLogs(): void {
  entries = [];
  notifyListeners();
}

export function subscribeDebugLogs(listener: DebugListener): () => void {
  listeners.add(listener);
  listener(entries.slice());
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Installa listener globali su errori JS non gestiti, Promise rejection e console.error/warn.
 */
export function installGlobalDebugCapture(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);

  console.error = (...args: unknown[]) => {
    origError(...args);
    const first = args[0] !== undefined ? formatArg(args[0]) : 'console.error';
    const rest = args.slice(1).map(formatArg).join('\n');
    recordDebugLog({
      level: 'error',
      source: 'console.error',
      message: first.split('\n')[0] || first,
      details: [first, rest].filter(Boolean).join('\n'),
    });
  };

  console.warn = (...args: unknown[]) => {
    origWarn(...args);
    const first = args[0] !== undefined ? formatArg(args[0]) : 'console.warn';
    const rest = args.slice(1).map(formatArg).join('\n');
    recordDebugLog({
      level: 'warn',
      source: 'console.warn',
      message: first.split('\n')[0] || first,
      details: [first, rest].filter(Boolean).join('\n'),
    });
  };

  window.addEventListener('error', (event) => {
    const rawMsg = (event.message || '').trim();
    const isOpaqueScriptError =
      rawMsg === 'Script error.' && !event.filename && !event.lineno && !event.error;
    const isBenignResizeObserver =
      rawMsg.startsWith('ResizeObserver loop');

    if (isOpaqueScriptError || isBenignResizeObserver) {
      // Su macOS WKWebView (Monterey / Tauri custom scheme) ResizeObserver e eventi worker isolati
      // producono "Script error." senza stack né file: non è un errore applicativo bloccante.
      recordDebugLog({
        level: 'warn',
        source: 'window.error',
        message: rawMsg || 'Opaque WebKit event',
        details: isOpaqueScriptError
          ? 'Suppressed opaque WebKit Script error. (nessun filename/lineno/error).'
          : undefined,
      });
      return;
    }

    const location = event.filename
      ? `${event.filename}:${event.lineno}:${event.colno}`
      : undefined;
    const stack =
      event.error instanceof Error ? event.error.stack || event.error.message : undefined;
    recordDebugLog({
      level: 'error',
      source: 'window.error',
      message: rawMsg || 'Uncaught runtime error',
      details: [location, stack].filter(Boolean).join('\n'),
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const formatted = formatArg(event.reason);
    recordDebugLog({
      level: 'error',
      source: 'unhandledrejection',
      message: formatted.split('\n')[0] || 'Unhandled Promise rejection',
      details: formatted,
    });
  });

  recordDebugLog({
    level: 'info',
    source: 'DebugConsole',
    message: `Syndicate AI Debug Capture initialized (Cmd+Shift+D / Ctrl+Shift+D).`,
  });
}


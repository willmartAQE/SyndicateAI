import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bug,
  Check,
  Copy,
  Info,
  Search,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import { useAppStore } from '../store/useAppStore';
import {
  clearDebugLogs,
  DebugLogEntry,
  DebugLogLevel,
  subscribeDebugLogs,
} from '../utils/debugLogger';

export const DebugConsoleModal: React.FC = () => {
  const {
    language,
    isDebugOpen,
    setDebugOpen,
    nodeId,
    tier,
    ollamaStatus,
    serverUrl,
    serverConnected,
    agentProjectOverview,
    agentIsBusy,
    isGenerating,
    sendAgentPrompt,
  } = useAppStore();

  const t = TRANSLATIONS[language].debug;
  const [logs, setLogs] = useState<DebugLogEntry[]>([]);
  const [levelFilter, setLevelFilter] = useState<'all' | DebugLogLevel>('all');
  const [query, setQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    return subscribeDebugLogs(setLogs);
  }, []);

  useEffect(() => {
    if (!isDebugOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDebugOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDebugOpen, setDebugOpen]);

  const counts = useMemo(() => {
    let error = 0;
    let warn = 0;
    let info = 0;
    for (const item of logs) {
      if (item.level === 'error') error += 1;
      else if (item.level === 'warn') warn += 1;
      else info += 1;
    }
    return { total: logs.length, error, warn, info };
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((entry) => {
      if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
      if (!q) return true;
      return (
        entry.source.toLowerCase().includes(q) ||
        entry.message.toLowerCase().includes(q) ||
        (entry.details?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [logs, levelFilter, query]);

  if (!isDebugOpen) return null;

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1600);
    } catch {
      // Ignora errori clipboard
    }
  };

  const handleCopyReport = () => {
    const report = {
      appVersion: __APP_VERSION__,
      generatedAt: new Date().toISOString(),
      nodeId,
      tier,
      ollama: { running: ollamaStatus.running, endpoint: ollamaStatus.endpoint, version: ollamaStatus.version },
      coordinator: { connected: serverConnected, url: serverUrl },
      projectRoot: agentProjectOverview?.projectRoot || null,
      entries: logs,
    };
    void copyText('full-report', JSON.stringify(report, null, 2));
  };

  const handleAskAi = async (entry: DebugLogEntry) => {
    if (agentIsBusy || isGenerating) return;
    setDebugOpen(false);
    const body = [entry.message, entry.details].filter(Boolean).join('\n');
    const prompt =
      language === 'en'
        ? `Analyze and fix this ${entry.level} from \`${entry.source}\`:\n\n\`\`\`text\n${body}\n\`\`\``
        : `Analizza e risolvi questo evento (${entry.level}) proveniente da \`${entry.source}\`:\n\n\`\`\`text\n${body}\n\`\`\``;
    await sendAgentPrompt(prompt);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-md"
      onClick={() => setDebugOpen(false)}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-[#070b14] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/80 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30">
              <Bug className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-100">{t.title}</h2>
                <kbd className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                  {t.shortcutHint}
                </kbd>
              </div>
              <p className="text-[11px] text-slate-400">{t.subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyReport}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
            >
              {copiedId === 'full-report' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  {t.copied}
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  {t.copyReport}
                </>
              )}
            </button>
            <button
              type="button"
              onClick={clearDebugLogs}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t.clearLogs}
            </button>
            <button
              type="button"
              onClick={() => setDebugOpen(false)}
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Runtime Diagnostics Strip */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800/80 bg-slate-950/70 px-5 py-2 font-mono text-[10px] text-slate-400">
          <span className="font-sans font-semibold text-slate-300">{t.runtimeLabel}:</span>
          <span className="rounded bg-slate-900 px-1.5 py-0.5 text-cyan-300">
            v{__APP_VERSION__}
          </span>
          <span className="rounded bg-slate-900 px-1.5 py-0.5">Tier {tier}</span>
          <span
            className={`rounded px-1.5 py-0.5 ${
              ollamaStatus.running
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-amber-500/15 text-amber-300'
            }`}
          >
            Ollama: {ollamaStatus.running ? 'ON' : 'OFF'} ({ollamaStatus.endpoint})
          </span>
          <span
            className={`rounded px-1.5 py-0.5 ${
              serverConnected
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-rose-500/15 text-rose-300'
            }`}
          >
            Coordinator: {serverConnected ? 'ON' : 'OFF'} ({serverUrl})
          </span>
          {agentProjectOverview && (
            <span className="truncate rounded bg-slate-900 px-1.5 py-0.5 text-violet-300">
              {agentProjectOverview.projectName}
            </span>
          )}
        </div>

        {/* Filters + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-5 py-2.5">
          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
            {(
              [
                { id: 'all', label: `${t.filterAll} (${counts.total})` },
                { id: 'error', label: `${t.filterError} (${counts.error})` },
                { id: 'warn', label: `${t.filterWarn} (${counts.warn})` },
                { id: 'info', label: `${t.filterInfo} (${counts.info})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setLevelFilter(tab.id)}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  levelFilter === tab.id
                    ? tab.id === 'error'
                      ? 'bg-rose-500/25 text-rose-200'
                      : tab.id === 'warn'
                        ? 'bg-amber-500/25 text-amber-200'
                        : 'bg-cyan-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 py-1.5 pl-8 pr-3 text-xs text-slate-100 outline-none focus:border-cyan-500"
            />
          </div>
        </div>

        {/* Log Entries */}
        <div className="flex-1 space-y-2 overflow-y-auto p-5">
          {filteredLogs.length === 0 ? (
            <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
              {t.emptyState}
            </div>
          ) : (
            filteredLogs.map((entry) => {
              const isErr = entry.level === 'error';
              const isWarn = entry.level === 'warn';
              return (
                <div
                  key={entry.id}
                  className={`rounded-xl border p-3 text-xs ${
                    isErr
                      ? 'border-rose-500/35 bg-rose-950/20'
                      : isWarn
                        ? 'border-amber-500/35 bg-amber-950/15'
                        : 'border-slate-800 bg-slate-900/60'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {isErr ? (
                        <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
                      ) : isWarn ? (
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                      ) : (
                        <Info className="h-3.5 w-3.5 text-cyan-400" />
                      )}
                      <span
                        className={`rounded px-1.5 py-0.2 font-mono text-[10px] font-bold uppercase ${
                          isErr
                            ? 'bg-rose-500/20 text-rose-200'
                            : isWarn
                              ? 'bg-amber-500/20 text-amber-200'
                              : 'bg-cyan-500/20 text-cyan-200'
                        }`}
                      >
                        {entry.level}
                      </span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {entry.source}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        {new Date(entry.timestamp).toLocaleTimeString()}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            entry.id,
                            [entry.source, entry.message, entry.details].filter(Boolean).join('\n')
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                      >
                        {copiedId === entry.id ? (
                          <>
                            <Check className="h-2.5 w-2.5 text-emerald-400" />
                            {t.copied}
                          </>
                        ) : (
                          <>
                            <Copy className="h-2.5 w-2.5" />
                            {t.copyEntry}
                          </>
                        )}
                      </button>
                      {(isErr || isWarn) && (
                        <button
                          type="button"
                          disabled={agentIsBusy || isGenerating}
                          onClick={() => void handleAskAi(entry)}
                          className="inline-flex items-center gap-1 rounded bg-violet-500/25 px-2 py-0.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/35 disabled:opacity-45"
                        >
                          <Wand2 className="h-2.5 w-2.5" />
                          {t.askAiFix}
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="mt-1.5 break-words font-mono text-[11px] font-medium text-slate-100">
                    {entry.message}
                  </p>

                  {entry.details && entry.details !== entry.message && (
                    <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-950/90 p-2 font-mono text-[10px] text-slate-300">
                      {entry.details}
                    </pre>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};


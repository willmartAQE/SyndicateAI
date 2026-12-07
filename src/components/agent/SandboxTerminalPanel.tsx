import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Terminal,
  Wand2,
} from 'lucide-react';
import { TRANSLATIONS } from '../../i18n/translations';
import { useAppStore } from '../../store/useAppStore';
import { CommandOutputResult } from '../../types';
import { extractTerminalErrors, TerminalErrorItem } from '../../utils/terminalErrors';

export const SandboxTerminalPanel: React.FC = () => {
  const {
    language,
    isGenerating,
    agentProjectOverview,
    agentTerminalHistory,
    agentIsBusy,
    runAgentTerminalCommand,
    sendAgentPrompt,
  } = useAppStore();

  const t = TRANSLATIONS[language].agent;
  const [cmdInput, setCmdInput] = useState('');
  const [isCollapsed, setIsCollapsed] = useState(false);
  const terminalEndRef = useRef<HTMLDivElement>(null);

  const isBusy = agentIsBusy || isGenerating;
  const hasProject = Boolean(agentProjectOverview);

  useEffect(() => {
    if (!isCollapsed) {
      terminalEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [agentTerminalHistory, isCollapsed]);

  const totalTerminalErrors = useMemo(
    () =>
      agentTerminalHistory.reduce(
        (sum, item) => sum + extractTerminalErrors(item).length,
        0
      ),
    [agentTerminalHistory]
  );

  const handleTerminalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cmdInput.trim()) return;
    const cmd = cmdInput;
    setCmdInput('');
    if (isCollapsed) setIsCollapsed(false);
    await runAgentTerminalCommand(cmd);
  };

  const handleFixTerminalError = async (
    cmdItem: CommandOutputResult,
    errItem: TerminalErrorItem
  ) => {
    if (isBusy) return;
    const fixPrompt =
      language === 'en'
        ? `Diagnose and fix this error produced while running \`${cmdItem.command}\` (exit ${cmdItem.exitCode}):\n\n\`\`\`text\n${errItem.fullBlock}\n\`\`\``
        : `Analizza e risolvi questo errore emerso eseguendo \`${cmdItem.command}\` (exit ${cmdItem.exitCode}):\n\n\`\`\`text\n${errItem.fullBlock}\n\`\`\``;
    await sendAgentPrompt(fixPrompt);
  };

  return (
    <section
      className={`flex shrink-0 flex-col border-t border-slate-800 bg-[#050811] transition-[height] duration-150 ${
        isCollapsed ? 'h-8' : 'h-48'
      }`}
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/85 px-3">
        <button
          type="button"
          onClick={() => setIsCollapsed((prev) => !prev)}
          className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300 hover:text-emerald-200"
          title={isCollapsed ? t.terminalExpandTooltip : t.terminalCollapseTooltip}
        >
          <Terminal className="h-3.5 w-3.5" />
          <span>{t.terminalTitle}</span>
          {totalTerminalErrors > 0 && (
            <span className="rounded bg-rose-500/25 px-1.5 py-0.5 text-[9px] font-bold text-rose-300">
              {totalTerminalErrors}
            </span>
          )}
          {isCollapsed ? (
            <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          )}
        </button>

        <span className="truncate font-mono text-[10px] text-slate-500">
          {t.terminalWhitelistNote}
        </span>
      </div>

      {!isCollapsed && (
        <>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2 font-mono text-[11px]">
            {agentTerminalHistory.length === 0 ? (
              <p className="text-slate-500">{t.terminalEmpty}</p>
            ) : (
              agentTerminalHistory.map((item, idx) => {
                const detectedErrors = extractTerminalErrors(item);
                return (
                  <div key={`${item.timestamp}-${idx}`} className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-cyan-300">$ {item.command}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                          item.success
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {item.exitCode} ({item.durationMs}ms)
                      </span>
                    </div>
                    {item.stdout && (
                      <pre className="whitespace-pre-wrap break-words text-slate-200">
                        {item.stdout}
                      </pre>
                    )}
                    {item.stderr && (
                      <pre className="whitespace-pre-wrap break-words text-rose-300">
                        {item.stderr}
                      </pre>
                    )}

                    {detectedErrors.length > 0 && (
                      <div className="mt-1 space-y-1 rounded border border-rose-500/35 bg-rose-950/25 p-1.5 font-sans">
                        <div className="flex items-center gap-1 text-[10px] font-semibold text-rose-300">
                          <AlertCircle className="h-3 w-3 shrink-0" />
                          <span>{t.terminalErrorsHeader}</span>
                        </div>
                        <div className="space-y-1">
                          {detectedErrors.map((errItem) => (
                            <button
                              key={errItem.id}
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleFixTerminalError(item, errItem)}
                              className="flex w-full items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-left transition hover:border-rose-400 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                              title={errItem.fullBlock}
                            >
                              <div className="min-w-0 flex-1 overflow-hidden">
                                {errItem.location && (
                                  <span className="mb-0.5 inline-block rounded bg-slate-900 px-1 py-0.5 font-mono text-[9px] text-amber-300">
                                    {errItem.location}
                                  </span>
                                )}
                                <span className="block truncate font-mono text-[10px] text-rose-100">
                                  {errItem.headline}
                                </span>
                              </div>
                              <span className="inline-flex shrink-0 items-center gap-1 rounded bg-violet-500/25 px-1.5 py-0.5 text-[9px] font-bold text-violet-200">
                                <Wand2 className="h-2.5 w-2.5" />
                                {t.fixErrorWithAi}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
            <div ref={terminalEndRef} />
          </div>

          <form
            onSubmit={(e) => void handleTerminalSubmit(e)}
            className="flex shrink-0 items-center gap-2 border-t border-slate-800/80 bg-slate-950/60 px-3 py-1.5"
          >
            <span className="font-mono text-xs font-bold text-emerald-400">$</span>
            <input
              type="text"
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder={hasProject ? 'npm test' : t.terminalDisabledPlaceholder}
              disabled={!hasProject}
              className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-slate-100 outline-none placeholder:text-slate-600"
            />
            <button
              type="submit"
              disabled={!hasProject || !cmdInput.trim()}
              className="rounded border border-slate-700 bg-slate-800 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              Run
            </button>
          </form>
        </>
      )}
    </section>
  );
};


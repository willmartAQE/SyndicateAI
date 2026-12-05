import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cpu,
  Globe,
  Loader2,
  Play,
  Send,
  Shield,
  Terminal,
  Trash2,
  User,
  Wand2,
  XCircle,
} from 'lucide-react';
import { TRANSLATIONS } from '../../i18n/translations';
import { useAppStore } from '../../store/useAppStore';
import { CommandOutputResult, RoutingMode } from '../../types';
import {
  buildModelAvailabilityOptions,
  formatModelOptionLabel,
} from '../../utils/modelAvailability';
import { extractTerminalErrors, TerminalErrorItem } from '../../utils/terminalErrors';

export const AgentChatTerminalPane: React.FC = () => {
  const {
    language,
    selectedModel,
    models,
    networkModels,
    leaderboard,
    nodeId,
    isSharing,
    ollamaStatus,
    routingMode,
    agentPermissionMode,
    agentMessages,
    agentTerminalHistory,
    agentIsBusy,
    agentStatusText,
    agentStreamingText,
    agentProjectOverview,
    setSelectedModel,
    setRoutingMode,
    setAgentPermissionMode,
    sendAgentPrompt,
    proceedAgentPlan,
    cancelAgentPlan,
    runAgentTerminalCommand,
    refreshLeaderboard,
    clearAgentChat,
  } = useAppStore();

  const t = TRANSLATIONS[language].agent;
  const tc = TRANSLATIONS[language].chat;

  const [chatInput, setChatInput] = useState('');
  const [cmdInput, setCmdInput] = useState('');
  const chatEndRef = useRef<HTMLDivElement>(null);
  const terminalEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [agentMessages, agentStatusText, agentStreamingText]);

  useEffect(() => {
    terminalEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [agentTerminalHistory]);

  const modelOptions = buildModelAvailabilityOptions({
    selectedModel,
    models,
    networkModels,
    leaderboard,
    nodeId,
    isSharing,
    ollamaRunning: ollamaStatus.running,
  });

  const modelLabels = {
    nodesCount: tc.modelNodesCount,
    localBadge: tc.localBadge,
    remoteShort: tc.modelRemoteShort,
    remoteLabel: tc.modelRemoteLabel,
  };

  const routingOptions: Array<{ value: RoutingMode; label: string }> = [
    { value: 'local', label: tc.routingLocal },
    { value: 'auto', label: tc.routingAuto },
    { value: 'network', label: tc.routingNetwork },
  ];

  const handleChatSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!chatInput.trim() || agentIsBusy) return;
    const text = chatInput;
    setChatInput('');
    await sendAgentPrompt(text);
  };

  const handleTerminalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cmdInput.trim()) return;
    const cmd = cmdInput;
    setCmdInput('');
    await runAgentTerminalCommand(cmd);
  };

  const handleFixTerminalError = async (
    cmdItem: CommandOutputResult,
    errItem: TerminalErrorItem
  ) => {
    if (agentIsBusy) return;
    const fixPrompt =
      language === 'en'
        ? `Diagnose and fix this error produced while running \`${cmdItem.command}\` (exit ${cmdItem.exitCode}):\n\n\`\`\`text\n${errItem.fullBlock}\n\`\`\``
        : `Analizza e risolvi questo errore emerso eseguendo \`${cmdItem.command}\` (exit ${cmdItem.exitCode}):\n\n\`\`\`text\n${errItem.fullBlock}\n\`\`\``;
    await sendAgentPrompt(fixPrompt);
  };

  return (
    <aside className="flex h-full flex-col border-l border-slate-800/80 bg-slate-900/65">
      {/* Header Agent Chat */}
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-violet-500/20 text-violet-300">
            <Bot className="h-3.5 w-3.5" />
          </div>
          <div>
            <h2 className="text-xs font-bold text-slate-100">{t.chatTitle}</h2>
            <p className="text-[10px] text-slate-400">{t.chatSubtitle}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={clearAgentChat}
          disabled={agentIsBusy}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
          title={tc.clearTooltip}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Controlli Modello + Routing + Permessi (Semi-Auto vs Full Auto) */}
      <div className="space-y-1.5 border-b border-slate-800/60 bg-slate-950/50 px-3 py-2 text-[11px]">
        <div className="flex items-center gap-2">
          <Cpu className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
          <select
            value={selectedModel}
            onFocus={() => void refreshLeaderboard()}
            onChange={(e) => setSelectedModel(e.target.value)}
            disabled={agentIsBusy}
            className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500"
          >
            {modelOptions.map((opt) => (
              <option key={opt.name} value={opt.name}>
                {formatModelOptionLabel(opt, modelLabels)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="inline-flex items-center gap-1">
            <Globe className="h-3 w-3 text-cyan-400" />
            <div className="inline-flex rounded border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
              {routingOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setRoutingMode(opt.value)}
                  className={`rounded px-1.5 py-0.5 font-semibold ${
                    routingMode === opt.value
                      ? opt.value === 'network'
                        ? 'bg-cyan-500 text-slate-950'
                        : opt.value === 'auto'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'bg-slate-700 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="inline-flex items-center gap-1">
            <Shield className="h-3 w-3 text-amber-300" />
            <div className="inline-flex rounded border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
              <button
                type="button"
                onClick={() => setAgentPermissionMode('semi-auto')}
                className={`rounded px-1.5 py-0.5 font-semibold ${
                  agentPermissionMode === 'semi-auto'
                    ? 'bg-emerald-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t.semiAutoLabel}
              </button>
              <button
                type="button"
                onClick={() => setAgentPermissionMode('full-auto')}
                className={`rounded px-1.5 py-0.5 font-semibold ${
                  agentPermissionMode === 'full-auto'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t.fullAutoLabel}
              </button>
            </div>
          </div>
        </div>

        {agentPermissionMode === 'full-auto' && (
          <div className="flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
            <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
            <span>{t.fullAutoWarning}</span>
          </div>
        )}
      </div>

      {/* Chat & Piani multi-step (~62% altezza) */}
      <div className="min-h-0 flex-[3] space-y-2.5 overflow-y-auto px-3 py-2.5">
        {agentMessages.length === 0 && (
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-[11px] leading-relaxed text-slate-300">
            <p className="font-semibold text-cyan-300">{t.agentWelcomeTitle}</p>
            <p className="mt-1 text-slate-400">{t.agentWelcomeBody}</p>
            <div className="mt-2 flex flex-wrap gap-1">
              {['/context', '/run npm test', '/undo'].map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setChatInput(sc)}
                  className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300 hover:border-cyan-500"
                >
                  {sc}
                </button>
              ))}
            </div>
          </div>
        )}

        {agentMessages.map((msg) => (
          <div
            key={msg.id}
            className={`rounded-lg border px-2.5 py-2 text-xs ${
              msg.role === 'user'
                ? 'ml-4 border-cyan-500/30 bg-cyan-500/10 text-slate-100'
                : msg.isError
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                  : 'border-slate-800 bg-slate-950/80 text-slate-200'
            }`}
          >
            <div className="mb-1 flex items-center gap-1.5 text-[10px] text-slate-400">
              {msg.role === 'user' ? (
                <User className="h-3 w-3 text-cyan-300" />
              ) : (
                <Bot className="h-3 w-3 text-violet-300" />
              )}
              <span className="font-semibold">
                {msg.role === 'user' ? t.youLabel : msg.model ? `Agent (${msg.model})` : 'Syndicate Agent'}
              </span>
            </div>

            <div className="whitespace-pre-wrap break-words text-[11px] leading-relaxed">
              {msg.content}
            </div>

            {msg.plan && (
              <div className="mt-2 rounded border border-slate-800 bg-slate-900/90 p-2">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="font-semibold uppercase tracking-wide text-violet-300">
                    {t.planBadge} ({msg.plan.files.length} {t.filesLabel})
                  </span>
                  {msg.plan.routedViaNetwork && (
                    <span className="font-mono text-cyan-300">
                      P2P Tier S{msg.plan.creditsCost ? ` • -${msg.plan.creditsCost.toFixed(4)} SYND` : ''}
                    </span>
                  )}
                </div>

                {msg.plan.status === 'awaiting_confirmation' && (
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void proceedAgentPlan(msg.plan!.id)}
                      disabled={agentIsBusy}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" />
                      {t.proceedBtn}
                    </button>
                    <button
                      type="button"
                      onClick={() => cancelAgentPlan(msg.plan!.id)}
                      disabled={agentIsBusy}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700"
                    >
                      {t.cancelBtn}
                    </button>
                  </div>
                )}

                {msg.plan.status === 'executing' && (
                  <p className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-medium text-cyan-300">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {t.executingPlan}
                  </p>
                )}
                {msg.plan.status === 'completed' && (
                  <p className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-medium text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" />
                    {t.planDone}
                  </p>
                )}
                {msg.plan.status === 'cancelled' && (
                  <p className="mt-1.5 inline-flex items-center gap-1 text-[10px] text-slate-400">
                    <XCircle className="h-3 w-3" />
                    {t.planCancelled}
                  </p>
                )}
              </div>
            )}
          </div>
        ))}

        {agentStatusText && (
          <div className="space-y-1.5 rounded border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-2 text-[11px] text-cyan-200">
            <div className="flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-300" />
              <span className="font-medium">{agentStatusText}</span>
            </div>
            {agentStreamingText && (
              <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded bg-slate-950/80 p-1.5 font-mono text-[10px] text-slate-300">
                {agentStreamingText.slice(-900)}
              </pre>
            )}
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      {/* Input Chat Agent */}
      <form
        onSubmit={(e) => void handleChatSubmit(e)}
        className="border-t border-slate-800/80 bg-slate-950/60 p-2"
      >
        <div className="flex items-end gap-1.5">
          <textarea
            rows={2}
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleChatSubmit();
              }
            }}
            placeholder={
              agentProjectOverview ? t.chatPlaceholderReady : t.chatPlaceholderNoProject
            }
            disabled={agentIsBusy}
            className="min-w-0 flex-1 resize-none rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={agentIsBusy || !chatInput.trim()}
            className="rounded-md bg-cyan-500 p-2 text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>

      {/* Mini-Terminale Integrato (~38% altezza) */}
      <div className="flex min-h-0 flex-[2] flex-col border-t border-slate-800 bg-[#050811]">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-1.5">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            {t.terminalTitle}
          </span>
          <span className="text-[9px] text-slate-500">{t.terminalWhitelistNote}</span>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto p-2.5 font-mono text-[11px]">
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
                      className={`rounded px-1 text-[9px] font-bold ${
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
                            disabled={agentIsBusy}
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
          className="flex items-center gap-1.5 border-t border-slate-800/80 px-2.5 py-1.5"
        >
          <span className="font-mono text-xs font-bold text-emerald-400">$</span>
          <input
            type="text"
            value={cmdInput}
            onChange={(e) => setCmdInput(e.target.value)}
            placeholder={agentProjectOverview ? 'npm test' : t.terminalDisabledPlaceholder}
            disabled={!agentProjectOverview}
            className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-slate-100 outline-none placeholder:text-slate-600"
          />
          <button
            type="submit"
            disabled={!agentProjectOverview || !cmdInput.trim()}
            className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            Run
          </button>
        </form>
      </div>
    </aside>
  );
};

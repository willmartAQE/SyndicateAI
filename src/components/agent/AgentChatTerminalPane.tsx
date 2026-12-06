import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Code2,
  Cpu,
  Globe,
  Loader2,
  Lock,
  Play,
  Repeat,
  Send,
  Share2,
  Shield,
  Square,
  Terminal,
  Trash2,
  User,
  Wand2,
  XCircle,
  Zap,
} from 'lucide-react';
import { TRANSLATIONS } from '../../i18n/translations';
import { useAppStore } from '../../store/useAppStore';
import { CommandOutputResult, DeepLoopLevel, RoutingMode } from '../../types';
import {
  buildModelAvailabilityOptions,
  formatModelOptionLabel,
} from '../../utils/modelAvailability';
import { extractTerminalErrors, TerminalErrorItem } from '../../utils/terminalErrors';
import { NetworkPanel } from '../NetworkPanel';

function renderInlineMarkdown(text: string): React.ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((token, idx) => {
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-50">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-slate-900/90 px-1 py-0.5 font-mono text-[11px] text-cyan-300"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    return token;
  });
}

export const AgentChatTerminalPane: React.FC = () => {
  const {
    language,
    selectedModel,
    models,
    networkModels,
    leaderboard,
    nodeId,
    isSharing,
    credits,
    ollamaStatus,
    routingMode,
    deepLoopLevel,
    loopProgress,
    messages,
    isGenerating,
    streamingContent,
    agentPermissionMode,
    agentMessages,
    agentTerminalHistory,
    agentIsBusy,
    agentStatusText,
    agentStreamingText,
    agentProjectOverview,
    setSelectedModel,
    setRoutingMode,
    setDeepLoopLevel,
    setAgentPermissionMode,
    sendAgentPrompt,
    stopGeneration,
    proceedAgentPlan,
    cancelAgentPlan,
    runAgentTerminalCommand,
    refreshLeaderboard,
    clearAgentChat,
    clearChat,
  } = useAppStore();

  const t = TRANSLATIONS[language].agent;
  const tc = TRANSLATIONS[language].chat;

  const [chatInput, setChatInput] = useState('');
  const [cmdInput, setCmdInput] = useState('');
  const [bottomTab, setBottomTab] = useState<'terminal' | 'network'>(
    agentProjectOverview ? 'terminal' : 'network'
  );
  const chatEndRef = useRef<HTMLDivElement>(null);
  const terminalEndRef = useRef<HTMLDivElement>(null);
  const lastModelRefreshRef = useRef<number>(0);
  const prevTerminalCountRef = useRef<number>(agentTerminalHistory.length);
  const prevProjectRootRef = useRef<string | null>(agentProjectOverview?.projectRoot ?? null);

  const isBusy = agentIsBusy || isGenerating;
  const hasProject = Boolean(agentProjectOverview);

  useEffect(() => {
    const currentRoot = agentProjectOverview?.projectRoot ?? null;
    if (currentRoot && currentRoot !== prevProjectRootRef.current) {
      setBottomTab('terminal');
    }
    prevProjectRootRef.current = currentRoot;
  }, [agentProjectOverview]);

  useEffect(() => {
    if (agentTerminalHistory.length > prevTerminalCountRef.current) {
      setBottomTab('terminal');
    }
    prevTerminalCountRef.current = agentTerminalHistory.length;
  }, [agentTerminalHistory.length]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [
    agentMessages,
    agentStatusText,
    agentStreamingText,
    messages,
    streamingContent,
    loopProgress,
  ]);

  useEffect(() => {
    if (bottomTab === 'terminal') {
      terminalEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [agentTerminalHistory, bottomTab]);

  const totalTerminalErrors = useMemo(
    () =>
      agentTerminalHistory.reduce(
        (sum, item) => sum + extractTerminalErrors(item).length,
        0
      ),
    [agentTerminalHistory]
  );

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

  const activeModelOption = modelOptions.find((opt) => opt.name === selectedModel);
  const activeModelLabel = activeModelOption
    ? formatModelOptionLabel(activeModelOption, modelLabels)
    : selectedModel;

  const handleModelDropdownRefresh = () => {
    const now = Date.now();
    if (now - lastModelRefreshRef.current >= 3000) {
      lastModelRefreshRef.current = now;
      void refreshLeaderboard();
    }
  };

  const routingOptions: Array<{ value: RoutingMode; label: string }> = [
    { value: 'local', label: tc.routingLocal },
    { value: 'auto', label: tc.routingAuto },
    { value: 'network', label: tc.routingNetwork },
    { value: 'swarm', label: tc.routingSwarm },
  ];

  const loopLevels: Array<{ value: DeepLoopLevel; label: string }> = [
    { value: 'off', label: tc.deepLoopOff },
    { value: 'eco', label: tc.deepLoopEco },
    { value: 'max', label: tc.deepLoopMax },
  ];

  const readyWorkerCount = leaderboard.filter(
    (entry) => entry.nodeId !== nodeId && entry.isOnline && entry.workerReady
  ).length;

  const activePhaseText = loopProgress
    ? loopProgress.phase === 'planning'
      ? tc.phasePlanning
      : loopProgress.phase === 'draft'
        ? tc.phaseDraft
        : loopProgress.phase === 'audit'
          ? tc.phaseAudit
          : loopProgress.phase === 'swarm'
            ? tc.phaseSwarm
            : loopProgress.phase === 'synthesize'
              ? tc.phaseSynthesize
              : tc.phaseRefine
    : tc.inProgress;

  const handleChatSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!chatInput.trim() || isBusy) return;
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
    if (isBusy) return;
    const fixPrompt =
      language === 'en'
        ? `Diagnose and fix this error produced while running \`${cmdItem.command}\` (exit ${cmdItem.exitCode}):\n\n\`\`\`text\n${errItem.fullBlock}\n\`\`\``
        : `Analizza e risolvi questo errore emerso eseguendo \`${cmdItem.command}\` (exit ${cmdItem.exitCode}):\n\n\`\`\`text\n${errItem.fullBlock}\n\`\`\``;
    await sendAgentPrompt(fixPrompt);
  };

  const handleClearActiveChat = () => {
    if (hasProject) {
      clearAgentChat();
    } else {
      clearChat();
    }
  };

  return (
    <aside className="flex h-full flex-col border-l border-slate-800/80 bg-slate-900/65">
      {/* Header Chat Unificata */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-violet-500/20 text-violet-300">
            <Bot className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="truncate text-xs font-bold text-slate-100">{t.chatTitle}</h2>
              <span
                className={`shrink-0 rounded px-1.5 py-0.2 text-[9px] font-bold uppercase ${
                  hasProject
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-cyan-500/15 text-cyan-300'
                }`}
              >
                {hasProject ? agentProjectOverview?.projectName : t.chatScratchpadModeBadge}
              </span>
            </div>
            <p className="truncate text-[10px] text-slate-400">{t.chatSubtitle}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleClearActiveChat}
          disabled={isBusy}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
          title={tc.clearTooltip}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Controlli Modello + Routing (Local/Auto/Net/Swarm) + Deep Loop + Permessi */}
      <div className="space-y-1.5 border-b border-slate-800/60 bg-slate-950/50 px-3 py-2 text-[11px]">
        <div className="flex items-center gap-2">
          <Cpu className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
          <select
            value={selectedModel}
            title={activeModelLabel}
            onFocus={handleModelDropdownRefresh}
            onMouseDown={handleModelDropdownRefresh}
            onChange={(e) => setSelectedModel(e.target.value)}
            disabled={isBusy}
            className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-cyan-500"
          >
            {modelOptions.map((opt) => (
              <option key={opt.name} value={opt.name}>
                {formatModelOptionLabel(opt, modelLabels)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5" title={tc.routingTooltip}>
          <div className="inline-flex items-center gap-1">
            <Globe className="h-3 w-3 text-cyan-400" />
            <div className="inline-flex rounded border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
              {routingOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isBusy}
                  onClick={() => setRoutingMode(opt.value)}
                  className={`rounded px-1.5 py-0.5 font-semibold ${
                    routingMode === opt.value
                      ? opt.value === 'swarm'
                        ? 'bg-violet-500 text-white'
                        : opt.value === 'network'
                          ? 'bg-cyan-500 text-slate-950'
                          : opt.value === 'auto'
                            ? 'bg-emerald-500 text-slate-950'
                            : 'bg-slate-700 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  } disabled:opacity-50`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {readyWorkerCount > 0 && (
            <span className="rounded bg-cyan-500/10 px-1.5 py-0.5 text-[9px] font-medium text-cyan-300">
              {tc.routingReadyWorkers(readyWorkerCount)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="inline-flex items-center gap-1" title={tc.deepLoopTooltip}>
            <Repeat className="h-3 w-3 text-violet-400" />
            <div className="inline-flex rounded border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
              {loopLevels.map((lvl) => (
                <button
                  key={lvl.value}
                  type="button"
                  disabled={isBusy}
                  onClick={() => setDeepLoopLevel(lvl.value)}
                  className={`rounded px-1.5 py-0.5 font-semibold ${
                    deepLoopLevel === lvl.value
                      ? lvl.value === 'off'
                        ? 'bg-slate-700 text-white'
                        : lvl.value === 'eco'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'bg-violet-500 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  } disabled:opacity-50`}
                >
                  {lvl.label}
                </button>
              ))}
            </div>
          </div>

          {hasProject && (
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
          )}
        </div>

        {hasProject && agentPermissionMode === 'full-auto' && (
          <div className="flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
            <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
            <span>{t.fullAutoWarning}</span>
          </div>
        )}
      </div>

      {/* Stream Chat unificato: Scratchpad libero o Agent su Progetto */}
      <div className="min-h-0 flex-[3] space-y-2.5 overflow-y-auto px-3 py-2.5">
        {!hasProject ? (
          <>
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`rounded-lg border px-2.5 py-2 text-xs ${
                    isUser
                      ? 'ml-4 border-cyan-500/30 bg-cyan-500/10 text-slate-100'
                      : msg.isError
                        ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                        : 'border-slate-800 bg-slate-950/80 text-slate-200'
                  }`}
                >
                  <div className="mb-1 flex items-center gap-1.5 text-[10px] text-slate-400">
                    {isUser ? (
                      <User className="h-3 w-3 text-cyan-300" />
                    ) : (
                      <Bot className="h-3 w-3 text-violet-300" />
                    )}
                    <span className="font-semibold">
                      {isUser ? t.youLabel : msg.model ? `Syndicate (${msg.model})` : 'Syndicate AI'}
                    </span>
                  </div>

                  <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed">
                    {renderInlineMarkdown(msg.content)}
                  </p>

                  {msg.codeBlocks && msg.codeBlocks.length > 0 && (
                    <div className="mt-1.5 flex items-center gap-1.5 text-[10px] font-medium text-emerald-400">
                      <Code2 className="h-3 w-3" />
                      <span>
                        {msg.codeBlocks.length === 1
                          ? tc.singleBlockSent
                          : tc.multiBlocksSent(msg.codeBlocks.length)}
                      </span>
                    </div>
                  )}

                  {msg.loopSummary && (
                    <div className="mt-2 space-y-1.5 border-t border-slate-800/80 pt-1.5 text-[10px] text-slate-400">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded bg-slate-900 px-1.5 py-0.5 font-medium text-slate-300">
                          {msg.loopSummary.earlyExit ? (
                            <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Repeat className="h-3 w-3 text-violet-400" />
                          )}
                          {tc.passLabel(msg.loopSummary.passesUsed, msg.loopSummary.maxPasses)} •{' '}
                          {msg.loopSummary.earlyExit
                            ? tc.earlyExitBadge
                            : msg.loopSummary.enabled
                              ? tc.refinedBadge
                              : tc.directBadge}
                        </span>
                        <span className="font-mono text-slate-400">
                          {msg.loopSummary.durationSec}s
                        </span>
                        {msg.loopSummary.creditsCost > 0 ? (
                          <span className="font-mono text-cyan-300">
                            {msg.loopSummary.executionMode === 'swarm'
                              ? tc.swarmCreditsSpent(
                                  msg.loopSummary.creditsCost.toFixed(4),
                                  msg.loopSummary.contributions?.length ||
                                    msg.loopSummary.swarmBranchesCount ||
                                    1
                                )
                              : tc.networkCreditsSpent(msg.loopSummary.creditsCost.toFixed(4))}
                          </span>
                        ) : (
                          <span className="font-mono text-emerald-400">
                            {tc.zeroCreditsLocal}
                          </span>
                        )}
                        {msg.loopSummary.e2eEncrypted && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-300">
                            <Lock className="h-2.5 w-2.5" />
                            {tc.e2eShortBadge}
                          </span>
                        )}
                        {msg.loopSummary.taskHash && (
                          <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-violet-200">
                            #{msg.loopSummary.taskHash}
                          </span>
                        )}
                      </div>

                      {msg.loopSummary.contributions &&
                        msg.loopSummary.contributions.length > 0 && (
                          <div className="rounded bg-slate-900/75 px-2 py-1 ring-1 ring-cyan-500/20">
                            <p className="mb-0.5 flex items-center gap-1 text-[9px] font-semibold text-cyan-300">
                              <Zap className="h-2.5 w-2.5" />
                              {tc.proportionalSplitTitle}
                            </p>
                            {msg.loopSummary.contributions.map((c) => (
                              <div
                                key={c.workerNodeId}
                                className="flex items-center justify-between gap-2 font-mono text-[9px]"
                              >
                                <span className="truncate text-slate-300">
                                  {c.workerName} (T{c.workerTier})
                                </span>
                                <span className="shrink-0 text-emerald-300">
                                  {c.sharePercent.toFixed(0)}% • +{c.creditsTransferred.toFixed(4)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                    </div>
                  )}
                </div>
              );
            })}

            {isGenerating && (
              <div className="space-y-1.5 rounded-lg border border-cyan-500/30 bg-slate-900/80 p-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-200">
                    <Loader2 className="h-3 w-3 animate-spin text-violet-300" />
                    {loopProgress
                      ? `${tc.passLabel(loopProgress.pass, loopProgress.maxPasses)} • ${activePhaseText}`
                      : activePhaseText}
                  </span>
                  {loopProgress?.e2eEncrypted && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                      <Lock className="h-2.5 w-2.5" />
                      {tc.e2eBadge}
                    </span>
                  )}
                  {loopProgress?.taskHash && (
                    <span className="rounded bg-slate-950 px-1.5 py-0.5 font-mono text-[9px] text-violet-300">
                      #{loopProgress.taskHash}
                    </span>
                  )}
                </div>

                {loopProgress?.swarmBranches && loopProgress.swarmBranches.length > 0 && (
                  <div className="space-y-1 rounded bg-slate-950/80 p-2 font-mono text-[10px]">
                    {loopProgress.swarmBranches.map((b) => (
                      <div key={b.subtaskId} className="flex items-center justify-between gap-2">
                        <span className="truncate text-slate-300">
                          [#{b.microtaskHash || b.subtaskId}] {b.label} • {b.workerName}
                        </span>
                        <span className="shrink-0 text-cyan-300">
                          {b.status === 'done'
                            ? `✓ ${b.durationSec || 0}s`
                            : b.status === 'error'
                              ? '✕'
                              : `${b.tokensCount} tok`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {streamingContent ? (
                  <p className="whitespace-pre-wrap break-words text-[11px] text-slate-200">
                    {streamingContent}
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    {tc.generatingWith} <strong className="text-cyan-300">{selectedModel}</strong>
                  </p>
                )}
              </div>
            )}

            {messages.length <= 1 && !isGenerating && (
              <div className="space-y-1.5 pt-1">
                <p className="text-[10px] font-medium text-slate-400">{tc.quickPromptsTitle}</p>
                <div className="flex flex-wrap gap-1">
                  {tc.quickPrompts.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setChatInput(q)}
                      className="rounded border border-slate-700/70 bg-slate-800/60 px-2 py-0.5 text-left text-[10px] text-slate-300 transition hover:border-cyan-500/50 hover:text-cyan-200"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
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
                    {msg.role === 'user'
                      ? t.youLabel
                      : msg.model
                        ? `Agent (${msg.model})`
                        : 'Syndicate Agent'}
                  </span>
                </div>

                <div className="whitespace-pre-wrap break-words text-[11px] leading-relaxed">
                  {renderInlineMarkdown(msg.content)}
                </div>

                {msg.plan && (
                  <div className="mt-2 rounded border border-slate-800 bg-slate-900/90 p-2">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="font-semibold uppercase tracking-wide text-violet-300">
                        {t.planBadge} ({msg.plan.files.length} {t.filesLabel})
                      </span>
                      {msg.plan.routedViaNetwork && (
                        <span className="font-mono text-cyan-300">
                          P2P Tier S
                          {msg.plan.creditsCost ? ` • -${msg.plan.creditsCost.toFixed(4)} SYND` : ''}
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
          </>
        )}
        <div ref={chatEndRef} />
      </div>

      {/* Input Prompt + Stop/Send */}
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
            placeholder={hasProject ? t.chatPlaceholderReady : tc.placeholderReady}
            disabled={isBusy}
            className="min-w-0 flex-1 resize-none rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500 disabled:opacity-50"
          />
          {isBusy ? (
            <button
              type="button"
              onClick={() => void stopGeneration()}
              title={tc.stop}
              className="rounded-md bg-rose-500/25 p-2 text-rose-200 ring-1 ring-rose-500/40 transition hover:bg-rose-500/35"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!chatInput.trim()}
              className="rounded-md bg-cyan-500 p-2 text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </form>

      {/* Tray Inferiore Integrata: [ Mini-Terminale | Rete SYND & Sharing ] */}
      <div className="flex min-h-0 flex-[2] flex-col border-t border-slate-800 bg-[#050811]">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/80 px-2.5 py-1">
          <div className="inline-flex items-center gap-1 rounded bg-slate-900 p-0.5">
            <button
              type="button"
              onClick={() => setBottomTab('terminal')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold transition ${
                bottomTab === 'terminal'
                  ? 'bg-slate-800 text-emerald-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Terminal className="h-3 w-3" />
              <span>{t.terminalTab}</span>
              {totalTerminalErrors > 0 && (
                <span className="rounded bg-rose-500/25 px-1 text-[9px] font-bold text-rose-300">
                  {totalTerminalErrors}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setBottomTab('network')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold transition ${
                bottomTab === 'network'
                  ? 'bg-slate-800 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Share2 className="h-3 w-3" />
              <span>{t.networkTab}</span>
              {isSharing && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              )}
            </button>
          </div>

          <span className="truncate font-mono text-[9px] text-slate-500">
            {bottomTab === 'terminal'
              ? t.terminalWhitelistNote
              : `${credits.toFixed(4)} SYND`}
          </span>
        </div>

        {bottomTab === 'network' ? (
          <div className="min-h-0 flex-1 overflow-hidden">
            <NetworkPanel compact />
          </div>
        ) : (
          <>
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
              className="flex items-center gap-1.5 border-t border-slate-800/80 px-2.5 py-1.5"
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
                className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                Run
              </button>
            </form>
          </>
        )}
      </div>
    </aside>
  );
};

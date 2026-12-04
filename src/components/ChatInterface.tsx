import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Code2,
  Cpu,
  Globe,
  Loader2,
  Lock,
  Mic,
  Repeat,
  Send,
  Sparkles,
  Square,
  Trash2,
  User,
  Zap,
} from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import {
  enqueueAudioSegment,
  isVoiceModelReady,
  warmupVoiceModel,
} from '../services/voiceTranscriber';
import { useAppStore } from '../store/useAppStore';
import { DeepLoopLevel, RoutingMode } from '../types';
import { createVoiceRecorder, VoiceRecorderSession } from '../utils/voiceRecorder';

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

export const ChatInterface: React.FC = () => {
  const {
    language,
    messages,
    isGenerating,
    deepLoopLevel,
    routingMode,
    loopProgress,
    streamingContent,
    selectedModel,
    models,
    networkModels,
    nodeId,
    leaderboard,
    ollamaStatus,
    sendPrompt,
    stopGeneration,
    setDeepLoopLevel,
    setRoutingMode,
    setSelectedModel,
    clearChat,
  } = useAppStore();

  const t = TRANSLATIONS[language].chat;
  const [input, setInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const voiceRecorderRef = useRef<VoiceRecorderSession | null>(null);
  const voiceTimerRef = useRef<number | null>(null);
  const sessionLangRef = useRef<string | null>(null);
  const pendingPromisesRef = useRef<Set<Promise<void>>>(new Set());
  const receivedAnyTextRef = useRef(false);

  const [voiceState, setVoiceState] = useState<'idle' | 'recording' | 'finalizing'>('idle');
  const [voicePhase, setVoicePhase] = useState<'idle' | 'loading-model' | 'transcribing'>('idle');
  const [livePendingCount, setLivePendingCount] = useState(0);
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceProgress, setVoiceProgress] = useState(0);
  const [detectedVoiceLang, setDetectedVoiceLang] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  // Rilascia microfono e timer allo smontaggio del componente
  useEffect(() => {
    return () => {
      if (voiceTimerRef.current !== null) {
        window.clearInterval(voiceTimerRef.current);
      }
      voiceRecorderRef.current?.cancel();
      voiceRecorderRef.current = null;
    };
  }, []);

  const formatVoiceTime = (sec: number) =>
    `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

  const processVoiceSegment = (audio: Float32Array): Promise<void> => {
    if (!audio || audio.length === 0) return Promise.resolve();

    setLivePendingCount((c) => c + 1);
    const jobPromise = enqueueAudioSegment(audio, {
      languageHint: sessionLangRef.current,
      onProgress: (pct) => {
        setVoiceProgress(pct);
      },
      onPhase: (phase) => {
        setVoicePhase(phase);
      },
    })
      .then((result) => {
        if (result.language && !sessionLangRef.current) {
          sessionLangRef.current = result.language;
          setDetectedVoiceLang(result.language);
        }
        if (result.text.trim()) {
          receivedAnyTextRef.current = true;
          setInput((prev) => (prev.trim() ? `${prev.trim()} ${result.text}` : result.text));
        }
      })
      .catch((err) => {
        const msg =
          err instanceof Error && err.message.trim() ? err.message : t.voiceMicDenied;
        setVoiceError(msg);
      })
      .finally(() => {
        pendingPromisesRef.current.delete(jobPromise);
        setLivePendingCount((c) => Math.max(0, c - 1));
        if (pendingPromisesRef.current.size === 0) {
          setVoicePhase('idle');
        }
      });

    pendingPromisesRef.current.add(jobPromise);
    return jobPromise;
  };

  const handleVoiceToggle = async () => {
    if (voiceState === 'finalizing') return;

    if (voiceState === 'recording') {
      if (voiceTimerRef.current !== null) {
        window.clearInterval(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
      const session = voiceRecorderRef.current;
      voiceRecorderRef.current = null;
      if (!session) {
        setVoiceState('idle');
        return;
      }

      setVoiceState('finalizing');
      try {
        const tailAudio = await session.stop();
        setVoiceLevel(0);
        if (tailAudio && tailAudio.length > 0) {
          await processVoiceSegment(tailAudio);
        }
        if (pendingPromisesRef.current.size > 0) {
          await Promise.allSettled(Array.from(pendingPromisesRef.current));
        }
        if (!receivedAnyTextRef.current) {
          setVoiceError(t.voiceEmptyAudio);
        } else {
          window.requestAnimationFrame(() => textareaRef.current?.focus());
        }
      } catch (err) {
        const msg =
          err instanceof Error && err.message.trim() ? err.message : t.voiceMicDenied;
        setVoiceError(msg);
      } finally {
        setVoiceState('idle');
        setVoicePhase('idle');
        setVoiceLevel(0);
      }
      return;
    }

    sessionLangRef.current = null;
    receivedAnyTextRef.current = false;
    setVoiceError(null);
    setDetectedVoiceLang(null);
    setVoiceSeconds(0);
    setVoiceLevel(0);
    if (!isVoiceModelReady()) {
      setVoiceProgress(0);
      setVoicePhase('loading-model');
    } else {
      setVoiceProgress(100);
      setVoicePhase('idle');
    }

    // Pre-carica Whisper in background mentre l'utente inizia già a parlare
    void warmupVoiceModel((pct) => {
      setVoiceProgress(pct);
      if (pct >= 100) {
        setVoicePhase((p) => (p === 'loading-model' ? 'idle' : p));
      }
    });

    try {
      const session = await createVoiceRecorder({
        onLevel: (lvl) => setVoiceLevel(lvl),
        onSegment: (seg) => {
          void processVoiceSegment(seg);
        },
      });
      voiceRecorderRef.current = session;
      setVoiceState('recording');
      voiceTimerRef.current = window.setInterval(() => {
        setVoiceSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      const msg =
        err instanceof Error && err.message.trim() ? err.message : t.voiceMicDenied;
      setVoiceError(msg);
      setVoiceState('idle');
      setVoicePhase('idle');
    }
  };

  // Scorre automaticamente fino all'ultimo messaggio durante lo streaming
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent, loopProgress]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!input.trim() || isGenerating) return;
    const promptToSend = input;
    setInput('');
    await sendPrompt(promptToSend);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  // Elenco modelli combinato: locali + modelli esposti dai worker sulla rete SYND
  const modelOptions = Array.from(
    new Set([
      selectedModel,
      'codellama:7b',
      ...models.map((m) => m.name),
      ...networkModels.map((nm) => nm.name),
    ])
  ).filter(Boolean);

  const routingOptions: Array<{ value: RoutingMode; label: string }> = [
    { value: 'local', label: t.routingLocal },
    { value: 'auto', label: t.routingAuto },
    { value: 'network', label: t.routingNetwork },
    { value: 'swarm', label: t.routingSwarm },
  ];

  const remoteReadyWorkers = leaderboard.filter(
    (entry) => entry.nodeId !== nodeId && entry.isOnline && entry.workerReady
  );
  const readyWorkerCount = remoteReadyWorkers.length;

  const loopLevels: Array<{ value: DeepLoopLevel; label: string }> = [
    { value: 'off', label: t.deepLoopOff },
    { value: 'eco', label: t.deepLoopEco },
    { value: 'max', label: t.deepLoopMax },
  ];

  const activePhaseText = loopProgress
    ? loopProgress.phase === 'planning'
      ? t.phasePlanning
      : loopProgress.phase === 'draft'
        ? t.phaseDraft
        : loopProgress.phase === 'audit'
          ? t.phaseAudit
          : loopProgress.phase === 'swarm'
            ? t.phaseSwarm
            : loopProgress.phase === 'synthesize'
              ? t.phaseSynthesize
              : t.phaseRefine
    : t.inProgress;

  return (
    <aside className="flex h-full flex-col border-r border-slate-800/80 bg-slate-900/60">
      {/* Intestazione sidebar chat */}
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">{t.title}</h2>
            <p className="text-[11px] text-slate-400">{t.subtitle}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={clearChat}
          disabled={isGenerating}
          title={t.clearTooltip}
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>

      {/* Selettore modello rapido */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/60 bg-slate-950/40 px-4 py-2">
        <span className="flex items-center gap-1.5 text-xs text-slate-400">
          <Cpu className="h-3.5 w-3.5 text-cyan-400" />
          {t.modelLabel}
        </span>
        <select
          value={selectedModel}
          onChange={(e) => setSelectedModel(e.target.value)}
          disabled={isGenerating}
          className="max-w-[185px] rounded-md border border-slate-700/80 bg-slate-900 px-2 py-1 text-xs font-medium text-slate-200 outline-none focus:border-cyan-500"
        >
          {modelOptions.map((name) => {
            const installed = models.some((m) => m.name === name);
            const remoteCount = remoteReadyWorkers.filter((entry) =>
              (entry.models || []).some(
                (m) => m === name || (!name.includes(':') && m.startsWith(`${name}:`))
              )
            ).length;
            const badges: string[] = [];
            if (installed) badges.push(t.localBadge);
            if (remoteCount > 0) {
              badges.push(t.networkBadge(remoteCount));
            }
            return (
              <option key={name} value={name}>
                {name} {badges.length > 0 ? `• ${badges.join(' | ')}` : ''}
              </option>
            );
          })}
        </select>
      </div>

      {/* Selettore Task Routing (Locale / Auto / Rete SYND) */}
      <div
        className="flex items-center justify-between gap-2 border-b border-slate-800/60 bg-slate-950/35 px-4 py-2"
        title={t.routingTooltip}
      >
        <span className="flex items-center gap-1.5 text-xs text-slate-400">
          <Globe className="h-3.5 w-3.5 text-cyan-400" />
          {t.routingLabel}
        </span>

        <div className="flex items-center gap-1.5">
          {readyWorkerCount > 0 && (
            <span className="hidden rounded bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300 xl:inline">
              {t.routingReadyWorkers(readyWorkerCount)}
            </span>
          )}
          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
            {routingOptions.map((opt) => {
              const active = routingMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isGenerating}
                  onClick={() => setRoutingMode(opt.value)}
                  className={`rounded-md px-2 py-0.5 font-semibold transition ${
                    active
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
              );
            })}
          </div>
        </div>
      </div>

      {/* Selettore Deep Loop (Inkling-style con Early-Exit per minimo consumo) */}
      <div
        className="flex items-center justify-between gap-2 border-b border-slate-800/60 bg-slate-950/30 px-4 py-2"
        title={t.deepLoopTooltip}
      >
        <span className="flex items-center gap-1.5 text-xs text-slate-400">
          <Repeat className="h-3.5 w-3.5 text-violet-400" />
          {t.deepLoopLabel}
        </span>

        <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
          {loopLevels.map((lvl) => {
            const active = deepLoopLevel === lvl.value;
            return (
              <button
                key={lvl.value}
                type="button"
                disabled={isGenerating}
                onClick={() => setDeepLoopLevel(lvl.value)}
                className={`rounded-md px-2 py-0.5 font-semibold transition ${
                  active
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
            );
          })}
        </div>
      </div>

      {/* Storico messaggi */}
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <div
              key={msg.id}
              className={`flex gap-2.5 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}
            >
              <div
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                  isUser
                    ? 'bg-violet-500/20 text-violet-300'
                    : msg.isError
                      ? 'bg-amber-500/20 text-amber-400'
                      : 'bg-cyan-500/15 text-cyan-400'
                }`}
              >
                {isUser ? (
                  <User className="h-4 w-4" />
                ) : msg.isError ? (
                  <AlertTriangle className="h-4 w-4" />
                ) : (
                  <Bot className="h-4 w-4" />
                )}
              </div>

              <div
                className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
                  isUser
                    ? 'bg-violet-600/20 text-slate-100 ring-1 ring-violet-500/30'
                    : msg.isError
                      ? 'bg-amber-500/10 text-amber-200 ring-1 ring-amber-500/30'
                      : 'bg-slate-800/70 text-slate-200 ring-1 ring-slate-700/60'
                }`}
              >
                <p className="whitespace-pre-wrap break-words">{renderInlineMarkdown(msg.content)}</p>

                {msg.codeBlocks && msg.codeBlocks.length > 0 && (
                  <div className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
                    <Code2 className="h-3.5 w-3.5" />
                    <span>
                      {msg.codeBlocks.length === 1
                        ? t.singleBlockSent
                        : t.multiBlocksSent(msg.codeBlocks.length)}
                    </span>
                  </div>
                )}

                {msg.loopSummary && (
                  <div className="mt-2 space-y-1.5 border-t border-slate-700/60 pt-1.5 text-[10px] text-slate-400">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded bg-slate-900/90 px-1.5 py-0.5 font-medium text-slate-300">
                        {msg.loopSummary.earlyExit ? (
                          <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Repeat className="h-3 w-3 text-violet-400" />
                        )}
                        {t.passLabel(msg.loopSummary.passesUsed, msg.loopSummary.maxPasses)} •{' '}
                        {msg.loopSummary.earlyExit
                          ? t.earlyExitBadge
                          : msg.loopSummary.enabled
                            ? t.refinedBadge
                            : t.directBadge}
                      </span>
                      <span className="font-mono text-slate-400">
                        {msg.loopSummary.durationSec}s
                      </span>
                      {msg.loopSummary.creditsCost > 0 ? (
                        <span className="font-mono text-cyan-300">
                          {msg.loopSummary.executionMode === 'swarm'
                            ? t.swarmCreditsSpent(
                                msg.loopSummary.creditsCost.toFixed(4),
                                msg.loopSummary.contributions?.length ||
                                  msg.loopSummary.swarmBranchesCount ||
                                  1
                              )
                            : t.networkCreditsSpent(msg.loopSummary.creditsCost.toFixed(4))}
                        </span>
                      ) : (
                        <span className="font-mono text-emerald-400">
                          {t.zeroCreditsLocal}
                        </span>
                      )}
                      {msg.loopSummary.e2eEncrypted && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                          <Lock className="h-2.5 w-2.5" />
                          {t.e2eShortBadge}
                        </span>
                      )}
                      {msg.loopSummary.taskHash && (
                        <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-violet-200 ring-1 ring-violet-500/30">
                          #{msg.loopSummary.taskHash}
                          {typeof msg.loopSummary.microtasksCount === 'number' &&
                            msg.loopSummary.microtasksCount > 0 && (
                              <> • {t.microtasksAssembled(msg.loopSummary.microtasksCount)}</>
                            )}
                        </span>
                      )}
                      {msg.loopSummary.reassembledLocally && (
                        <span className="inline-flex items-center rounded bg-slate-900/90 px-1.5 py-0.5 text-[9px] font-medium text-emerald-300 ring-1 ring-emerald-500/25">
                          {t.localReassemblyBadge}
                        </span>
                      )}
                      {(msg.loopSummary.reassignedCount || 0) > 0 && (
                        <span className="inline-flex items-center rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-300 ring-1 ring-amber-500/30">
                          {t.reassignedBadge} ×{msg.loopSummary.reassignedCount}
                        </span>
                      )}
                    </div>

                    {msg.loopSummary.contributions &&
                      msg.loopSummary.contributions.length > 0 && (
                        <div className="rounded-lg bg-slate-900/70 px-2 py-1.5 ring-1 ring-cyan-500/20">
                          <p className="mb-1 flex items-center gap-1 text-[10px] font-semibold text-cyan-300">
                            <Zap className="h-3 w-3" />
                            {t.proportionalSplitTitle}
                          </p>
                          <div className="space-y-0.5">
                            {msg.loopSummary.contributions.map((c) => (
                              <div
                                key={c.workerNodeId}
                                className="flex items-center justify-between gap-2 font-mono text-[10px]"
                              >
                                <span className="truncate text-slate-300">
                                  {c.workerName} (T{c.workerTier} • {c.workerTflops.toFixed(1)} TF)
                                </span>
                                <span className="shrink-0 text-emerald-300">
                                  {c.sharePercent.toFixed(0)}% • +{c.creditsTransferred.toFixed(4)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                  </div>
                )}

                {msg.model && (
                  <div className="mt-1 text-[10px] text-slate-500">
                    {t.modelTag} {msg.model}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {/* Messaggio in streaming live con indicatore di fase Deep Loop */}
        {isGenerating && (
          <div className="flex gap-2.5">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
            <div className="max-w-[85%] rounded-xl bg-slate-800/70 px-3.5 py-2.5 text-xs leading-relaxed text-slate-200 ring-1 ring-cyan-500/30">
              {loopProgress && (
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                  <div className="inline-flex items-center gap-1.5 rounded-md bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-200 ring-1 ring-violet-500/30">
                    <Repeat className="h-3 w-3 animate-pulse text-violet-400" />
                    <span>
                      {t.passLabel(loopProgress.pass, loopProgress.maxPasses)} • {activePhaseText}
                    </span>
                  </div>
                  {(loopProgress.executionMode === 'network' ||
                    loopProgress.executionMode === 'swarm') &&
                    loopProgress.workerName && (
                      <div className="inline-flex items-center gap-1 rounded-md bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200 ring-1 ring-cyan-500/30">
                        <Zap className="h-3 w-3 text-cyan-400" />
                        <span>
                          {t.remoteWorkerActive(
                            loopProgress.workerName,
                            loopProgress.workerTier || 'C',
                            loopProgress.workerTflops || 0
                          )}
                        </span>
                      </div>
                    )}
                  {loopProgress.e2eEncrypted && (
                    <div className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                      <Lock className="h-3 w-3" />
                      <span>{t.e2eBadge}</span>
                    </div>
                  )}
                  {loopProgress.taskHash && (
                    <div className="inline-flex items-center rounded-md bg-slate-900/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-violet-300 ring-1 ring-violet-500/30">
                      #{loopProgress.taskHash}
                    </div>
                  )}
                </div>
              )}

              {loopProgress?.swarmBranches && loopProgress.swarmBranches.length > 0 && (
                <div className="mb-2 rounded-lg bg-slate-900/75 p-2 ring-1 ring-violet-500/30">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <p className="text-[10px] font-semibold text-violet-300">
                      {loopProgress.assemblyLocalFallback
                        ? t.assemblyLocalTitle
                        : t.assemblyLineTitle}
                    </p>
                    {loopProgress.taskHash && (
                      <span className="font-mono text-[10px] text-slate-400">
                        #{loopProgress.taskHash}
                      </span>
                    )}
                  </div>
                  {loopProgress.sharedContract && (
                    <p className="mb-1.5 truncate text-[10px] text-slate-400">
                      <span className="font-semibold text-slate-300">
                        {t.sharedContractLabel}
                      </span>{' '}
                      {loopProgress.sharedContract}
                    </p>
                  )}
                  <div className="space-y-1">
                    {loopProgress.swarmBranches.map((b) => (
                      <div
                        key={b.subtaskId}
                        className="flex items-center justify-between gap-2 font-mono text-[10px]"
                      >
                        <span className="truncate text-slate-300">
                          [#{b.microtaskHash || b.subtaskId}] {b.label} • {b.workerName} (T{b.workerTier})
                          {(b.reassignedCount || 0) > 0 && (
                            <span className="ml-1 text-amber-300">{t.reassignedBadge}</span>
                          )}
                        </span>
                        <span
                          className={`shrink-0 ${
                            b.status === 'done'
                              ? 'text-emerald-300'
                              : b.status === 'error'
                                ? 'text-rose-300'
                                : b.status === 'reassigned'
                                  ? 'text-amber-300'
                                  : b.status === 'pending'
                                    ? 'text-slate-400'
                                    : 'text-cyan-300'
                          }`}
                        >
                          {b.status === 'done'
                            ? loopProgress.assemblyLocalFallback
                              ? `✓ ${b.durationSec || 0}s`
                              : `✓ +${(b.creditsTransferred || 0).toFixed(4)}`
                            : b.status === 'error'
                              ? '✕'
                              : b.status === 'pending'
                                ? '…'
                                : b.status === 'reassigned'
                                  ? t.reassignedBadge
                                  : `${b.tokensCount} tok...`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {streamingContent ? (
                <p className="whitespace-pre-wrap break-words">{streamingContent}</p>
              ) : (
                <p className="text-slate-400">
                  {t.generatingWith}{' '}
                  <strong className="text-cyan-300">{selectedModel}</strong> ({activePhaseText})
                </p>
              )}
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Prompt rapidi quando la chat contiene solo il messaggio di benvenuto */}
      {messages.length <= 1 && !isGenerating && (
        <div className="border-t border-slate-800/60 px-4 py-2.5">
          <p className="mb-2 text-[11px] font-medium text-slate-400">
            {t.quickPromptsTitle}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {t.quickPrompts.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setInput(q)}
                className="rounded-md border border-slate-700/70 bg-slate-800/60 px-2 py-1 text-left text-[11px] text-slate-300 transition hover:border-cyan-500/50 hover:text-cyan-200"
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Input prompt utente */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-slate-800/80 bg-slate-950/60 p-3"
      >
        <div className="relative flex flex-col rounded-xl border border-slate-700/80 bg-slate-900 focus-within:border-cyan-500/70">
          {(voiceState !== 'idle' || voiceError || detectedVoiceLang) && (
            <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/60 px-3 py-1.5 text-[11px]">
              {voiceState === 'recording' ? (
                <div className="flex flex-1 items-center justify-between gap-2 text-rose-300">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-rose-500" />
                    <span className="font-medium">{t.voiceRecording}</span>
                    <span className="font-mono text-[10px] text-rose-200">
                      {formatVoiceTime(voiceSeconds)}
                    </span>
                    <div className="ml-1 h-1.5 w-16 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-rose-400 transition-all duration-75"
                        style={{ width: `${Math.max(10, Math.round(voiceLevel * 100))}%` }}
                      />
                    </div>
                  </div>
                  {!isVoiceModelReady() && voiceProgress < 100 ? (
                    <span className="text-[10px] text-cyan-300">
                      {t.voiceDownloading(voiceProgress)}
                    </span>
                  ) : livePendingCount > 0 ? (
                    <span className="inline-flex items-center gap-1 text-[10px] text-cyan-300">
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      {t.voiceLiveTranscribing}
                    </span>
                  ) : detectedVoiceLang ? (
                    <span className="text-[10px] font-semibold text-emerald-300">
                      {detectedVoiceLang.toUpperCase()}
                    </span>
                  ) : null}
                </div>
              ) : voiceState === 'finalizing' &&
                !isVoiceModelReady() &&
                voicePhase === 'loading-model' &&
                voiceProgress < 100 ? (
                <div className="flex flex-1 items-center gap-2 text-cyan-300">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>{t.voiceDownloading(voiceProgress)}</span>
                  <div className="ml-auto h-1.5 w-20 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-cyan-400 transition-all"
                      style={{ width: `${voiceProgress}%` }}
                    />
                  </div>
                </div>
              ) : voiceState === 'finalizing' ? (
                <div className="flex flex-1 items-center gap-2 text-cyan-300">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>{t.voiceTranscribing}</span>
                </div>
              ) : voiceError ? (
                <div className="flex flex-1 items-center justify-between gap-2 text-amber-300">
                  <span className="truncate">{voiceError}</span>
                  <button
                    type="button"
                    onClick={() => setVoiceError(null)}
                    className="text-slate-400 hover:text-slate-200"
                  >
                    ✕
                  </button>
                </div>
              ) : detectedVoiceLang ? (
                <div className="flex flex-1 items-center justify-between gap-2 text-emerald-300">
                  <span>{t.voiceDetectedLang(detectedVoiceLang)}</span>
                  <button
                    type="button"
                    onClick={() => setDetectedVoiceLang(null)}
                    className="text-slate-400 hover:text-slate-200"
                  >
                    ✕
                  </button>
                </div>
              ) : null}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={3}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={isGenerating}
            placeholder={
              ollamaStatus.running
                ? t.placeholderReady
                : routingMode !== 'local' && readyWorkerCount > 0
                  ? t.placeholderNetworkReady
                  : t.placeholderOffline
            }
            className="w-full resize-none bg-transparent px-3 pt-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none disabled:opacity-60"
          />
          <div className="flex items-center justify-between px-3 pb-2 pt-1">
            <span className="text-[10px] text-slate-500">{t.shiftEnterHint}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isGenerating || voiceState === 'finalizing'}
                onClick={() => void handleVoiceToggle()}
                title={voiceState === 'recording' ? t.voiceStopTooltip : t.voiceStartTooltip}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  voiceState === 'recording'
                    ? 'animate-pulse bg-rose-500/25 text-rose-200 ring-1 ring-rose-500/50 hover:bg-rose-500/35'
                    : 'border border-slate-700/80 bg-slate-800/80 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300'
                }`}
              >
                {voiceState === 'recording' ? (
                  <>
                    <Square className="h-3 w-3 fill-current" />
                    <span className="font-mono text-[11px]">{formatVoiceTime(voiceSeconds)}</span>
                  </>
                ) : voiceState === 'finalizing' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                ) : (
                  <Mic className="h-3.5 w-3.5" />
                )}
              </button>

              {isGenerating ? (
                <button
                  type="button"
                  onClick={() => void stopGeneration()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-200 ring-1 ring-rose-500/40 transition hover:bg-rose-500/30"
                >
                  <Square className="h-3 w-3 fill-current" />
                  {t.stop}
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  {t.generate}
                </button>
              )}
            </div>
          </div>
        </div>
      </form>
    </aside>
  );
};

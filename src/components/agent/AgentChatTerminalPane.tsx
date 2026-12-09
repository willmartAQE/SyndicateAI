import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import {
  AlertTriangle,
  ArrowDown,
  Bot,
  CheckCircle2,
  Code2,
  Cpu,
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  Lock,
  Package,
  Paperclip,
  Play,
  Repeat,
  Search,
  Send,
  Shield,
  Sparkles,
  Square,
  Trash2,
  User,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { TRANSLATIONS } from '../../i18n/translations';
import { ctxClear, ctxSearch, ctxStats, isTauriRuntime } from '../../services/tauriBridge';
import { useAppStore } from '../../store/useAppStore';
import {
  ChatAttachment,
  ContextSearchHit,
  ContextStats,
  DeepLoopLevel,
  RoutingMode,
} from '../../types';
import {
  isVisionCapableModel,
  readChatAttachments,
  readDroppedAttachmentPaths,
} from '../../utils/attachments';
import {
  buildModelAvailabilityOptions,
  formatModelOptionLabel,
} from '../../utils/modelAvailability';
import {
  buildMentionSuggestions,
  extractTrailingMentionQuery,
  flattenProjectFilePaths,
  MentionSuggestion,
} from '../../utils/atMentions';
import { extractStreamingOperations } from '../../utils/agentActions';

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

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

const AttachmentMessageChips: React.FC<{ attachments?: ChatAttachment[] }> = ({
  attachments,
}) => {
  if (!attachments || attachments.length === 0) return null;
  return (
    <div className="mb-1.5 flex flex-wrap gap-1.5">
      {attachments.map((att) =>
        att.kind === 'image' && att.previewUrl ? (
          <div
            key={att.id}
            className="group relative overflow-hidden rounded-md border border-cyan-500/35 bg-slate-900"
            title={`${att.name} (${formatBytesCompact(att.sizeBytes)})`}
          >
            <img
              src={att.previewUrl}
              alt={att.name}
              className="h-14 w-14 object-cover"
            />
            <span className="block max-w-[56px] truncate bg-slate-950/85 px-1 py-0.5 font-mono text-[8px] text-slate-300">
              {att.name}
            </span>
          </div>
        ) : (
          <span
            key={att.id}
            className="inline-flex max-w-[180px] items-center gap-1 rounded border border-cyan-500/30 bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200"
            title={`${att.name} (${formatBytesCompact(att.sizeBytes)})`}
          >
            <FileText className="h-3 w-3 shrink-0 text-cyan-400" />
            <span className="truncate">{att.name}</span>
          </span>
        )
      )}
    </div>
  );
};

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
    deepLoopLevel,
    loopProgress,
    messages,
    isGenerating,
    streamingContent,
    agentPermissionMode,
    agentMessages,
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
    refreshLeaderboard,
    clearAgentChat,
    clearChat,
  } = useAppStore();

  const t = TRANSLATIONS[language].agent;
  const tc = TRANSLATIONS[language].chat;

  const [chatInput, setChatInput] = useState('');
  const [mentionQuery, setMentionQuery] = useState<{
    startIdx: number;
    endIdx: number;
    query: string;
  } | null>(null);
  const [mentionHighlightIdx, setMentionHighlightIdx] = useState(0);
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [attachWarnings, setAttachWarnings] = useState<string[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [ctxModalOpen, setCtxModalOpen] = useState(false);
  const [ctxQueryInput, setCtxQueryInput] = useState('');
  const [ctxSearchResults, setCtxSearchResults] = useState<ContextSearchHit[]>([]);
  const [ctxStatsInfo, setCtxStatsInfo] = useState<ContextStats | null>(null);
  const [ctxSearching, setCtxSearching] = useState(false);

  const openCtxSearchModal = async (initialQuery = '') => {
    setCtxModalOpen(true);
    setCtxQueryInput(initialQuery);
    const stats = await ctxStats().catch(() => null);
    setCtxStatsInfo(stats);
    if (initialQuery.trim()) {
      setCtxSearching(true);
      const hits = await ctxSearch({ query: initialQuery.trim(), scope: 'project', limit: 6 }).catch(
        () => []
      );
      setCtxSearchResults(hits);
      setCtxSearching(false);
    } else {
      setCtxSearchResults([]);
    }
  };

  const runCtxModalSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = ctxQueryInput.trim();
    if (!q) return;
    setCtxSearching(true);
    const [hits, stats] = await Promise.all([
      ctxSearch({ query: q, scope: 'project', limit: 6 }).catch(() => []),
      ctxStats().catch(() => null),
    ]);
    setCtxSearchResults(hits);
    setCtxStatsInfo(stats);
    setCtxSearching(false);
  };

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const chatAsideRef = useRef<HTMLElement>(null);
  const pendingCountRef = useRef(0);
  const isBusyRef = useRef(false);
  const lastModelRefreshRef = useRef<number>(0);

  const isBusy = agentIsBusy || isGenerating;
  const hasProject = Boolean(agentProjectOverview);
  pendingCountRef.current = pendingAttachments.length;
  isBusyRef.current = isBusy;

  const projectFilePaths = useMemo(
    () => flattenProjectFilePaths(agentProjectOverview?.tree || []),
    [agentProjectOverview?.tree]
  );

  const mentionSuggestions = useMemo(() => {
    if (!hasProject || !mentionQuery) return [];
    return buildMentionSuggestions(mentionQuery.query, projectFilePaths, language);
  }, [hasProject, mentionQuery, projectFilePaths, language]);

  const streamingOps = useMemo(
    () => (agentIsBusy ? extractStreamingOperations(agentStreamingText) : []),
    [agentIsBusy, agentStreamingText]
  );

  const applyMentionSuggestion = (item: MentionSuggestion) => {
    if (!mentionQuery) return;
    const before = chatInput.slice(0, mentionQuery.startIdx);
    const after = chatInput.slice(mentionQuery.endIdx);
    const inserted = `${item.insertText} `;
    const nextValue = `${before}${inserted}${after}`;
    setChatInput(nextValue);
    setMentionQuery(null);
    setMentionHighlightIdx(0);
    const nextCursor = before.length + inserted.length;
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const scrollChatToBottom = (behavior: ScrollBehavior = 'smooth') => {
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    chatEndRef.current?.scrollIntoView({ behavior });
  };

  const handleChatScroll = () => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 90;
    isNearBottomRef.current = nearBottom;
    setShowScrollToBottom(!nearBottom);
  };

  useEffect(() => {
    if (!isNearBottomRef.current) return;
    chatEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [
    agentMessages,
    agentStatusText,
    agentStreamingText,
    messages,
    streamingContent,
    loopProgress,
  ]);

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

  const hasAttachedImages = pendingAttachments.some((a) => a.kind === 'image');
  const hasAnyVisionAvailable = useMemo(() => {
    if (isVisionCapableModel(selectedModel)) return true;
    if (models.some((m) => isVisionCapableModel(m.name))) return true;
    if (
      routingMode !== 'local' &&
      leaderboard.some(
        (w) =>
          w.nodeId !== nodeId &&
          w.isOnline &&
          w.isSharing &&
          w.workerReady &&
          (w.models || []).some((m) => isVisionCapableModel(m))
      )
    ) {
      return true;
    }
    return false;
  }, [selectedModel, models, routingMode, leaderboard, nodeId]);

  const handleModelDropdownRefresh = () => {
    const now = Date.now();
    if (now - lastModelRefreshRef.current >= 3000) {
      lastModelRefreshRef.current = now;
      void refreshLeaderboard();
    }
  };

  const handleIncomingFiles = async (fileList: FileList | File[]) => {
    if (isBusy) return;
    const { attachments, warnings } = await readChatAttachments(
      fileList,
      pendingAttachments.length
    );
    if (attachments.length > 0) {
      setPendingAttachments((prev) => [...prev, ...attachments]);
    }
    if (warnings.length > 0) {
      setAttachWarnings(warnings);
      window.setTimeout(() => setAttachWarnings([]), 4500);
    } else {
      setAttachWarnings([]);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (isBusy) return;
    const files: File[] = [];
    for (const item of Array.from(e.clipboardData?.items || [])) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void handleIncomingFiles(files);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLFormElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFiles(false);
    if (isBusy) return;
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void handleIncomingFiles(e.dataTransfer.files);
    }
  };

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let active = true;
    let unlisten: (() => void) | undefined;

    const isInsideChatPane = (pos: { x: number; y: number } | undefined) => {
      const aside = chatAsideRef.current;
      if (!aside || !pos) return true;
      const dpr = window.devicePixelRatio || 1;
      const isMac = /mac/i.test(navigator.userAgent);
      // Su macOS AppKit/WKWebView wry emette coordinate logiche; su Windows/Linux emette pixel fisici
      const useLogical =
        isMac && pos.x <= window.innerWidth + 4 && pos.y <= window.innerHeight + 4;
      const x = useLogical ? pos.x : pos.x / dpr;
      const y = useLogical ? pos.y : pos.y / dpr;
      const rect = aside.getBoundingClientRect();
      return (
        x >= rect.left - 12 &&
        x <= rect.right + 12 &&
        y >= rect.top - 12 &&
        y <= rect.bottom + 12
      );
    };

    void getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (!active) return;
        const payload = event.payload;
        if (payload.type === 'leave') {
          setIsDraggingFiles(false);
          return;
        }
        if (payload.type === 'enter' || payload.type === 'over') {
          if (isBusyRef.current) {
            setIsDraggingFiles(false);
            return;
          }
          setIsDraggingFiles(isInsideChatPane(payload.position));
          return;
        }
        if (payload.type === 'drop') {
          setIsDraggingFiles(false);
          if (isBusyRef.current || !isInsideChatPane(payload.position)) return;
          if (!payload.paths || payload.paths.length === 0) return;
          const { attachments, warnings } = await readDroppedAttachmentPaths(
            payload.paths,
            pendingCountRef.current
          );
          if (!active) return;
          if (attachments.length > 0) {
            setPendingAttachments((prev) => [...prev, ...attachments]);
          }
          if (warnings.length > 0) {
            setAttachWarnings(warnings);
            window.setTimeout(() => setAttachWarnings([]), 4500);
          } else {
            setAttachWarnings([]);
          }
        }
      })
      .then((fn) => {
        if (!active) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Ignora se non siamo nel runtime WebView Tauri
      });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleRemoveAttachment = (attId: string) => {
    setPendingAttachments((prev) => prev.filter((a) => a.id !== attId));
  };

  const routingOptions: Array<{ value: RoutingMode; label: string }> = [
    { value: 'local', label: tc.routingLocal },
    { value: 'auto', label: tc.routingAuto },
    { value: 'network', label: tc.routingNetwork },
    { value: 'swarm', label: tc.routingSwarm },
  ];

  const isAuditEnabled = deepLoopLevel !== 'off';
  const auditOptions: Array<{ value: DeepLoopLevel; active: boolean; label: string }> = [
    { value: 'off', active: !isAuditEnabled, label: tc.deepLoopOff },
    { value: 'eco', active: isAuditEnabled, label: tc.deepLoopEco },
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
    if ((!chatInput.trim() && pendingAttachments.length === 0) || isBusy) return;
    const text = chatInput;
    const attachmentsToSend = pendingAttachments;
    setChatInput('');
    setPendingAttachments([]);
    setAttachWarnings([]);
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    await sendAgentPrompt(text, attachmentsToSend);
  };

  const handleClearActiveChat = () => {
    if (hasProject) {
      clearAgentChat();
    } else {
      clearChat();
    }
  };

  return (
    <aside
      ref={chatAsideRef}
      className="flex h-full min-h-0 flex-col border-l border-slate-800/80 bg-slate-900/65"
    >
      {/* Header Chat Unificata */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2">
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
      <div className="shrink-0 space-y-1.5 border-b border-slate-800/60 bg-slate-950/50 px-3 py-2 text-[11px]">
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
            <Repeat className={`h-3 w-3 ${isAuditEnabled ? 'text-emerald-400' : 'text-slate-500'}`} />
            <span className="text-[10px] text-slate-400">{tc.deepLoopLabel}</span>
            <div className="inline-flex rounded border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
              {auditOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isBusy}
                  onClick={() => setDeepLoopLevel(opt.value)}
                  className={`rounded px-1.5 py-0.5 font-semibold ${
                    opt.active
                      ? opt.value === 'off'
                        ? 'bg-slate-700 text-white'
                        : 'bg-emerald-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  } disabled:opacity-50`}
                >
                  {opt.label}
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

      {/* Area Chat & Syndicate AI Thinking espansa su tutto lo spazio recuperato */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={chatScrollRef}
          onScroll={handleChatScroll}
          className="h-full space-y-2.5 overflow-y-auto px-3 py-2.5"
        >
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
                      {isUser
                        ? t.youLabel
                        : msg.model
                          ? `Syndicate (${msg.model})`
                          : 'Syndicate AI'}
                    </span>
                  </div>

                  {isUser && <AttachmentMessageChips attachments={msg.attachments} />}

                  {(isUser || msg.isError || !msg.codeBlocks || msg.codeBlocks.length === 0) && (
                    <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed">
                      {renderInlineMarkdown(msg.content)}
                    </p>
                  )}

                  {msg.codeBlocks && msg.codeBlocks.length > 0 && (
                    <div className="flex items-center gap-1.5 text-[10px] font-medium text-emerald-400">
                      <Code2 className="h-3 w-3 shrink-0" />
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
              <div className="space-y-2 rounded-lg border border-cyan-500/35 bg-slate-950/85 p-2.5 text-xs shadow-sm">
                <div className="flex items-center justify-between gap-1.5 text-[10px] font-semibold text-violet-300">
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-violet-300" />
                    {t.thinkingPanelTitle}
                  </span>
                  {loopProgress?.e2eEncrypted && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                      <Lock className="h-2.5 w-2.5" />
                      {tc.e2eBadge}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-200">
                    <Loader2 className="h-3 w-3 animate-spin text-violet-300" />
                    {loopProgress
                      ? `${tc.passLabel(loopProgress.pass, loopProgress.maxPasses)} • ${activePhaseText}`
                      : activePhaseText}
                  </span>
                  {loopProgress?.taskHash && (
                    <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[9px] text-violet-300">
                      #{loopProgress.taskHash}
                    </span>
                  )}
                </div>

                {loopProgress?.swarmBranches && loopProgress.swarmBranches.length > 0 && (
                  <div className="space-y-1 rounded bg-slate-900/90 p-2 font-mono text-[10px]">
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

                <p className="text-[11px] text-slate-400">
                  {tc.generatingWith} <strong className="text-cyan-300">{selectedModel}</strong>
                  {streamingContent
                    ? language === 'en'
                      ? ` • Writing directly to editor (${streamingContent.length} ch)`
                      : ` • Scrittura diretta nell'editor (${streamingContent.length} ch)`
                    : ''}
                </p>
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
                  {['/context', '/run npm test', '/ctx-search error', '/undo'].map((sc) => (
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

                {msg.role === 'user' && <AttachmentMessageChips attachments={msg.attachments} />}

                <div className="whitespace-pre-wrap break-words text-[11px] leading-relaxed">
                  {renderInlineMarkdown(msg.content)}
                </div>

                {msg.contextIndexInfo && msg.contextIndexInfo.indexedChunks > 0 && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-[10px] text-cyan-200">
                    <span className="inline-flex items-center gap-1.5 font-mono">
                      <Package className="h-3 w-3 shrink-0 text-cyan-300" />
                      {language === 'en'
                        ? `Indexed ${(msg.contextIndexInfo.totalBytes / 1024).toFixed(1)} KB (${msg.contextIndexInfo.indexedChunks} chunks), showing ${msg.contextIndexInfo.shownBytes} B`
                        : `Indicizzati ${(msg.contextIndexInfo.totalBytes / 1024).toFixed(1)} KB (${msg.contextIndexInfo.indexedChunks} chunk), mostrati ${msg.contextIndexInfo.shownBytes} B`}
                    </span>
                    <button
                      type="button"
                      onClick={() => void openCtxSearchModal()}
                      className="inline-flex items-center gap-1 rounded border border-cyan-400/50 bg-slate-900/90 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-200 transition hover:bg-cyan-500/20"
                    >
                      <Search className="h-2.5 w-2.5" />
                      {language === 'en' ? 'Search index' : 'Cerca indice'}
                    </button>
                  </div>
                )}

                {msg.plan && (
                  <div className="mt-2 rounded border border-slate-800 bg-slate-900/90 p-2">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="font-semibold uppercase tracking-wide text-violet-300">
                        {t.planBadge} ({msg.plan.files.length} {t.filesLabel})
                      </span>
                      {msg.plan.routedViaNetwork && (
                        <span className="font-mono text-cyan-300">
                          P2P E2E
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
              <div className="space-y-2 rounded-lg border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-2.5 text-[11px] text-cyan-200">
                <div className="flex items-center justify-between text-[10px] font-semibold text-violet-200">
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-violet-300" />
                    {t.thinkingPanelTitle}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-300" />
                  <span className="font-medium">{agentStatusText}</span>
                </div>
                {streamingOps.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {streamingOps.map((op) => (
                      <span
                        key={op}
                        className="rounded border border-cyan-500/30 bg-slate-900/75 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300"
                      >
                        {op}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
        <div ref={chatEndRef} />
        </div>
        {showScrollToBottom && (
          <button
            type="button"
            onClick={() => scrollChatToBottom('smooth')}
            title={language === 'en' ? 'Jump to latest' : 'Torna ai messaggi recenti'}
            className="absolute bottom-2.5 right-3 z-20 inline-flex items-center gap-1 rounded-full border border-cyan-500/40 bg-slate-900/95 px-2.5 py-1 text-[10px] font-semibold text-cyan-200 shadow-lg transition hover:border-cyan-400 hover:bg-slate-800"
          >
            <ArrowDown className="h-3 w-3" />
          </button>
        )}
      </div>

      {/* Finestra di dialogo ancorata in basso in stile Google Antigravity + Upload File & Immagini */}
      <form
        onSubmit={(e) => void handleChatSubmit(e)}
        onDragEnter={(e) => {
          e.preventDefault();
          if (!isBusy) setIsDraggingFiles(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!isBusy) setIsDraggingFiles(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setIsDraggingFiles(false);
        }}
        onDrop={handleDrop}
        className="mt-auto shrink-0 border-t border-slate-800/80 bg-[#070b14] p-2.5"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,.txt,.md,.json,.csv,.ts,.tsx,.js,.jsx,.py,.rs,.go,.java,.c,.cpp,.h,.hpp,.css,.scss,.html,.xml,.yaml,.yml,.toml,.sh,.sql,.log,.env"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void handleIncomingFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />

        {attachWarnings.length > 0 && (
          <div className="mb-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
            {attachWarnings.join(' • ')}
          </div>
        )}

        {hasAttachedImages && !hasAnyVisionAvailable && (
          <div className="mb-1.5 rounded border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
            {t.noVisionModelNote}
          </div>
        )}

        <div
          className={`relative flex flex-col rounded-xl border bg-slate-900/95 transition ${
            isDraggingFiles
              ? 'border-cyan-400 ring-2 ring-cyan-500/30'
              : 'border-slate-700/90 focus-within:border-cyan-500/80'
          }`}
        >
          {mentionSuggestions.length > 0 && (
            <div className="absolute bottom-full left-0 right-0 z-30 mb-1.5 max-h-52 overflow-y-auto rounded-xl border border-slate-700 bg-slate-900/95 p-1 shadow-2xl backdrop-blur">
              {mentionSuggestions.map((item, idx) => {
                const isSelected = idx === mentionHighlightIdx;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyMentionSuggestion(item);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] transition ${
                      isSelected
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'text-slate-200 hover:bg-slate-800/80'
                    }`}
                  >
                    <span className="truncate font-mono">{item.label}</span>
                    {item.description && (
                      <span className="shrink-0 text-[10px] text-slate-400">
                        {item.description}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {pendingAttachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-slate-800/80 px-2.5 py-2">
              {pendingAttachments.map((att) => (
                <div
                  key={att.id}
                  className="group relative flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950/90 px-2 py-1 text-[10px] text-slate-200"
                >
                  {att.kind === 'image' && att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className="h-7 w-7 rounded object-cover"
                    />
                  ) : (
                    <FileText className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                  )}
                  <div className="max-w-[120px] leading-tight">
                    <div className="truncate font-mono text-[10px]">{att.name}</div>
                    <div className="font-mono text-[8px] text-slate-500">
                      {formatBytesCompact(att.sizeBytes)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveAttachment(att.id)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {isDraggingFiles ? (
            <div className="px-3 py-4 text-center text-xs font-medium text-cyan-300">
              {t.dropToAttachHint}
            </div>
          ) : (
            <textarea
              ref={textareaRef}
              rows={3}
              value={chatInput}
              onChange={(e) => {
                const val = e.target.value;
                setChatInput(val);
                const cursor = e.target.selectionStart ?? val.length;
                const nextMention = hasProject
                  ? extractTrailingMentionQuery(val, cursor)
                  : null;
                setMentionQuery(nextMention);
                setMentionHighlightIdx(0);
              }}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (mentionSuggestions.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setMentionHighlightIdx((prev) =>
                      (prev + 1) % mentionSuggestions.length
                    );
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setMentionHighlightIdx((prev) =>
                      (prev - 1 + mentionSuggestions.length) % mentionSuggestions.length
                    );
                    return;
                  }
                  if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                    e.preventDefault();
                    const chosen =
                      mentionSuggestions[mentionHighlightIdx] || mentionSuggestions[0];
                    if (chosen) applyMentionSuggestion(chosen);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setMentionQuery(null);
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleChatSubmit();
                }
              }}
              placeholder={hasProject ? t.chatPlaceholderReady : tc.placeholderReady}
              disabled={isBusy}
              className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-xs text-slate-100 outline-none placeholder:text-slate-500 disabled:opacity-50"
            />
          )}

          <div className="flex items-center justify-between gap-2 px-2 py-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => fileInputRef.current?.click()}
                title={t.attachFilesTooltip}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-1 text-[10px] font-medium text-slate-200 transition hover:border-cyan-500/60 hover:text-cyan-200 disabled:opacity-45"
              >
                <Paperclip className="h-3 w-3 text-cyan-300" />
                <ImageIcon className="h-3 w-3 text-violet-300" />
                <span>+</span>
              </button>
              {pendingAttachments.length > 0 && (
                <span className="font-mono text-[10px] text-cyan-300">
                  {pendingAttachments.length}/6
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden text-[9px] text-slate-500 sm:inline">
                {tc.shiftEnterHint}
              </span>
              {isBusy ? (
                <button
                  type="button"
                  onClick={() => void stopGeneration()}
                  title={tc.stop}
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-500/25 px-2.5 py-1.5 text-[11px] font-semibold text-rose-200 ring-1 ring-rose-500/40 transition hover:bg-rose-500/35"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>{tc.stop}</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!chatInput.trim() && pendingAttachments.length === 0}
                  className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40"
                >
                  <Send className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        </div>
      </form>

      {ctxModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
          onClick={() => setCtxModalOpen(false)}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-cyan-500/35 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-cyan-400" />
                <h3 className="text-xs font-semibold text-slate-100">
                  {language === 'en' ? 'Local Context Index Search' : 'Ricerca Context Index Locale'}
                </h3>
                {ctxStatsInfo && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                    {(ctxStatsInfo.totalIndexedBytes / 1024).toFixed(1)} KB •{' '}
                    {ctxStatsInfo.chunkCount} chunks
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {ctxStatsInfo && ctxStatsInfo.chunkCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      void ctxClear().then(async () => {
                        setCtxSearchResults([]);
                        setCtxStatsInfo(await ctxStats().catch(() => null));
                      });
                    }}
                    title={language === 'en' ? 'Clear context index' : 'Svuota indice'}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCtxModalOpen(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <form
              onSubmit={(e) => void runCtxModalSearch(e)}
              className="flex items-center gap-2 border-b border-slate-800 px-3.5 py-2.5"
            >
              <input
                type="text"
                value={ctxQueryInput}
                onChange={(e) => setCtxQueryInput(e.target.value)}
                placeholder={
                  language === 'en'
                    ? 'Search logs, stacktraces, long files, fetched docs...'
                    : 'Cerca in log, errori test, file lunghi o docs...'
                }
                autoFocus
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
              />
              <button
                type="submit"
                disabled={ctxSearching || !ctxQueryInput.trim()}
                className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-45"
              >
                {ctxSearching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                <span>{language === 'en' ? 'Search' : 'Cerca'}</span>
              </button>
            </form>

            <div className="min-h-[160px] flex-1 space-y-2 overflow-y-auto p-3.5">
              {ctxSearchResults.length === 0 ? (
                <p className="text-center text-xs text-slate-400">
                  {ctxSearching
                    ? language === 'en'
                      ? 'Searching...'
                      : 'Ricerca in corso...'
                    : language === 'en'
                      ? 'Type keywords above (or run /ctx-search in chat) to query compressed outputs.'
                      : 'Inserisci parole chiave sopra (o usa /ctx-search in chat) per interrogare gli output compressi.'}
                </p>
              ) : (
                ctxSearchResults.map((hit) => (
                  <div
                    key={hit.chunkId}
                    className="rounded-lg border border-slate-800 bg-slate-950/90 p-2.5 text-[11px]"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2 text-[10px]">
                      <span className="truncate font-mono font-semibold text-cyan-300">
                        {hit.source} (L{hit.startLine}-{hit.endLine})
                      </span>
                      <span className="shrink-0 font-mono text-slate-400">
                        score {hit.score}
                      </span>
                    </div>
                    <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-slate-200">
                      {hit.snippet}
                    </pre>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};

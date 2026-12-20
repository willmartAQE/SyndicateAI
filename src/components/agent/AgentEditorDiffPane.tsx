import React, { useEffect, useMemo, useRef, useState } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import {
  Check,
  Copy,
  Download,
  Edit3,
  FileCode2,
  FileDiff,
  FilePlus2,
  FolderOpen,
  GitCommit,
  Loader2,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { TRANSLATIONS } from '../../i18n/translations';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { saveCodeFile } from '../../services/tauriBridge';
import { HAS_NATIVE_DIFF, openNativeDiff } from '../../services/ideIntegration';
import { useAppStore } from '../../store/useAppStore';
import {
  extractStreamingWritePreview,
  inferMonacoLanguage,
} from '../../utils/agentActions';
import { getFilenameForLanguage } from '../../utils/codeExtractor';
import { ensureMonacoConfigured } from '../../utils/monacoSetup';

ensureMonacoConfigured();

function getTabLabel(relPath: string, duplicateNames: Set<string>): string {
  const parts = relPath.split('/');
  const base = parts[parts.length - 1] || relPath;
  if (duplicateNames.has(base) && parts.length > 1) {
    return `${parts[parts.length - 2]}/${base}`;
  }
  return base;
}

const SafeDiffEditor: React.FC<{
  language: string;
  original: string;
  modified: string;
  theme: 'light' | 'vs-dark';
}> = ({ language, original, modified, theme }) => {
  const modelsRef = useRef<{
    original?: { isDisposed?: () => boolean; dispose?: () => void } | null;
    modified?: { isDisposed?: () => boolean; dispose?: () => void } | null;
  } | null>(null);

  useEffect(() => {
    return () => {
      const captured = modelsRef.current;
      modelsRef.current = null;
      if (!captured) return;
      queueMicrotask(() => {
        try {
          if (captured.original && !captured.original.isDisposed?.()) {
            captured.original.dispose?.();
          }
        } catch {
          // Modello già rilasciato
        }
        try {
          if (captured.modified && !captured.modified.isDisposed?.()) {
            captured.modified.dispose?.();
          }
        } catch {
          // Modello già rilasciato
        }
      });
    };
  }, []);

  return (
    <DiffEditor
      height="100%"
      theme={theme}
      language={language}
      original={original}
      modified={modified}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={(diffEditor) => {
        const models = diffEditor.getModel();
        modelsRef.current = models
          ? { original: models.original, modified: models.modified }
          : null;
      }}
      options={{
        readOnly: true,
        renderSideBySide: false,
        minimap: { enabled: false },
        fontSize: 12,
        scrollBeyondLastLine: false,
      }}
    />
  );
};

export const AgentEditorDiffPane: React.FC = () => {
  const {
    language,
    theme,
    agentProjectOverview,
    agentOpenTabs,
    agentSelectedFilePath,
    agentOpenedFiles,
    agentOpenedFile,
    agentPendingChanges,
    agentIsBusy,
    agentStreamingText,
    codeBlocks,
    activeCodeBlockId,
    editableCode,
    chatCodeGenerationRequested,
    isGenerating,
    streamingContent,
    openAgentProject,
    selectAgentFile,
    closeAgentTab,
    saveManualAgentFile,
    acceptAgentFileChange,
    rejectAgentFileChange,
    acceptAllAgentChanges,
    rollbackAgentCheckpoint,
    setActiveCodeBlock,
    setEditableCode,
    runInlineCodeEdit,
    stageAgentInlineChange,
    setAgentCursorPosition,
  } = useAppStore();

  const t = TRANSLATIONS[language].agent;
  const tc = TRANSLATIONS[language].codeViewer;
  const monacoTheme: 'light' | 'vs-dark' = theme === 'light' ? 'light' : 'vs-dark';
  const activePath = agentSelectedFilePath;
  const pending = activePath ? agentPendingChanges[activePath] : undefined;
  const pendingCount = Object.values(agentPendingChanges).filter(
    (c) => c.status === 'pending'
  ).length;
  const changesCount = Object.keys(agentPendingChanges).length;

  const [manualModesByPath, setManualModesByPath] = useState<Record<string, boolean>>({});
  const [draftsByPath, setDraftsByPath] = useState<Record<string, string>>({});
  const [savedNoticePath, setSavedNoticePath] = useState<string | null>(null);
  const [scratchCopied, setScratchCopied] = useState(false);
  const [scratchSavedPath, setScratchSavedPath] = useState<string | null>(null);
  const [scratchSaveError, setScratchSaveError] = useState<string | null>(null);
  const [inlineEditOpen, setInlineEditOpen] = useState(false);
  const [inlineEditInstruction, setInlineEditInstruction] = useState('');
  const [inlineEditSelection, setInlineEditSelection] = useState<{
    text: string;
    startLine: number;
    endLine: number;
  }>({ text: '', startLine: 1, endLine: 1 });
  const [inlineEditBusy, setInlineEditBusy] = useState(false);
  const [inlineEditError, setInlineEditError] = useState<string | null>(null);
  const monacoEditorRef = useRef<
    Parameters<NonNullable<React.ComponentProps<typeof Editor>['onMount']>>[0] | null
  >(null);

  const openInlineEditBar = () => {
    try {
      const ed = monacoEditorRef.current;
      const model = ed?.getModel();
      const sel = ed?.getSelection();
      if (ed && model && sel && !sel.isEmpty()) {
        setInlineEditSelection({
          text: model.getValueInRange(sel),
          startLine: sel.startLineNumber,
          endLine: sel.endLineNumber,
        });
      } else {
        setInlineEditSelection({
          text: '',
          startLine: 1,
          endLine: model?.getLineCount() || 1,
        });
      }
    } catch {
      setInlineEditSelection({ text: '', startLine: 1, endLine: 1 });
    }
    setInlineEditError(null);
    setInlineEditOpen(true);
  };

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (!agentProjectOverview && !codeBlocks.length && !streamingContent) return;
        e.preventDefault();
        openInlineEditBar();
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [agentProjectOverview, codeBlocks.length, streamingContent]);

  const handleSubmitInlineEdit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!inlineEditInstruction.trim() || inlineEditBusy) return;

    const inProject = Boolean(agentProjectOverview && activePath);
    const currentText = inProject
      ? draftsByPath[activePath!] !== undefined
        ? draftsByPath[activePath!]
        : pending && pending.action !== 'delete'
          ? pending.proposedContent
          : agentOpenedFiles[activePath!]?.content ?? agentOpenedFile?.content ?? ''
      : scratchCode || streamingContent;
    const targetLang = inProject ? inferMonacoLanguage(activePath!) : scratchMonacoLang;

    setInlineEditBusy(true);
    setInlineEditError(null);
    try {
      const nextCode = await runInlineCodeEdit({
        filePath: inProject ? activePath : null,
        fullContent: currentText,
        selectedText: inlineEditSelection.text,
        startLine: inlineEditSelection.startLine,
        endLine: inlineEditSelection.endLine,
        instruction: inlineEditInstruction.trim(),
        languageName: targetLang,
      });

      if (inProject && activePath) {
        await stageAgentInlineChange({
          filePath: activePath,
          originalBaseline: agentOpenedFiles[activePath]?.content ?? currentText,
          nextContent: nextCode,
          summary: `Cmd+K: ${inlineEditInstruction.trim()}`,
        });
        setDraftsByPath((prev) => {
          if (!(activePath in prev)) return prev;
          const next = { ...prev };
          delete next[activePath];
          return next;
        });
        setActiveManualMode(false);
      } else {
        setEditableCode(nextCode);
      }
      setInlineEditOpen(false);
      setInlineEditInstruction('');
    } catch (err) {
      setInlineEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setInlineEditBusy(false);
    }
  };

  const inlineEditBar = inlineEditOpen ? (
    <form
      onSubmit={(e) => void handleSubmitInlineEdit(e)}
      className="border-b border-cyan-500/35 bg-slate-900/95 px-3 py-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1 rounded bg-violet-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-violet-200">
          <Sparkles className="h-3 w-3 text-violet-300" />
          {inlineEditSelection.text.trim()
            ? t.inlineEditScopeLines(inlineEditSelection.startLine, inlineEditSelection.endLine)
            : t.inlineEditScopeFile}
        </span>
        <input
          type="text"
          autoFocus
          value={inlineEditInstruction}
          onChange={(e) => setInlineEditInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setInlineEditOpen(false);
            }
          }}
          placeholder={t.inlineEditPlaceholder}
          disabled={inlineEditBusy}
          className="min-w-[200px] flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 outline-none focus:border-cyan-500 disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!inlineEditInstruction.trim() || inlineEditBusy}
          className="inline-flex items-center gap-1 rounded-md bg-violet-500 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-violet-400 disabled:opacity-45"
        >
          {inlineEditBusy ? (
            <>
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>{t.inlineEditApplying}</span>
            </>
          ) : (
            <span>{t.inlineEditApply}</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setInlineEditOpen(false)}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {inlineEditError && (
        <p className="mt-1 text-[11px] text-rose-300">{inlineEditError}</p>
      )}
    </form>
  ) : null;

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of agentOpenTabs) {
      const base = p.split('/').pop() || p;
      counts.set(base, (counts.get(base) || 0) + 1);
    }
    const dups = new Set<string>();
    for (const [name, c] of counts.entries()) {
      if (c > 1) dups.add(name);
    }
    return dups;
  }, [agentOpenTabs]);

  const activeScratchBlock = useMemo(
    () =>
      codeBlocks.find((b) => b.id === activeCodeBlockId) ||
      codeBlocks[codeBlocks.length - 1] ||
      null,
    [codeBlocks, activeCodeBlockId]
  );

  const scratchCode = editableCode || activeScratchBlock?.code || '';
  const scratchLang = activeScratchBlock?.language || 'plaintext';
  const scratchMonacoLang =
    scratchLang === 'plaintext' && activeScratchBlock?.filenameHint
      ? inferMonacoLanguage(activeScratchBlock.filenameHint)
      : scratchLang === 'ts'
        ? 'typescript'
        : scratchLang === 'js'
          ? 'javascript'
          : scratchLang === 'py'
            ? 'python'
            : scratchLang === 'rs'
              ? 'rust'
              : scratchLang;
  const scratchFilename =
    activeScratchBlock?.filenameHint || getFilenameForLanguage(scratchLang, 0);

  const activeOpened = activePath
    ? agentOpenedFiles[activePath] ?? (agentOpenedFile?.relativePath === activePath ? agentOpenedFile : undefined)
    : undefined;

  const baseDisplayedContent =
    pending && pending.action !== 'delete'
      ? pending.proposedContent
      : activeOpened?.content ?? '';

  const draftContent =
    activePath && draftsByPath[activePath] !== undefined
      ? draftsByPath[activePath]
      : baseDisplayedContent;

  const manualMode = activePath ? Boolean(manualModesByPath[activePath]) : false;

  const setActiveManualMode = (enabled: boolean) => {
    if (!activePath) return;
    setManualModesByPath((prev) => ({ ...prev, [activePath]: enabled }));
  };

  const handleSaveManual = async () => {
    if (!activePath) return;
    const savedPath = activePath;
    await saveManualAgentFile(savedPath, draftContent);
    setDraftsByPath((prev) => {
      const next = { ...prev };
      delete next[savedPath];
      return next;
    });
    setActiveManualMode(false);
    setSavedNoticePath(savedPath);
    window.setTimeout(() => {
      setSavedNoticePath((cur) => (cur === savedPath ? null : cur));
    }, 2000);
  };

  const handleCloseTab = (tabPath: string) => {
    setDraftsByPath((prev) => {
      if (!(tabPath in prev)) return prev;
      const next = { ...prev };
      delete next[tabPath];
      return next;
    });
    setManualModesByPath((prev) => {
      if (!(tabPath in prev)) return prev;
      const next = { ...prev };
      delete next[tabPath];
      return next;
    });
    closeAgentTab(tabPath);
  };

  const handleCopyScratch = async () => {
    if (!scratchCode) return;
    try {
      await navigator.clipboard.writeText(scratchCode);
      setScratchCopied(true);
      window.setTimeout(() => setScratchCopied(false), 1800);
    } catch {
      // Ignora errori clipboard
    }
  };

  const handleSaveScratch = async () => {
    if (!scratchCode) return;
    setScratchSaveError(null);
    try {
      const saved = await saveCodeFile(scratchCode, scratchFilename);
      if (saved) {
        setScratchSavedPath(saved);
        window.setTimeout(() => setScratchSavedPath(null), 2500);
      }
    } catch (err) {
      setScratchSaveError(err instanceof Error ? err.message : tc.saveError);
      window.setTimeout(() => setScratchSaveError(null), 3000);
    }
  };

  const liveStreamingWrite = useMemo(
    () => (agentIsBusy ? extractStreamingWritePreview(agentStreamingText) : null),
    [agentIsBusy, agentStreamingText]
  );

  // Modalità Scratchpad unificata quando nessuna cartella progetto è aperta
  if (!agentProjectOverview) {
    if (
      codeBlocks.length === 0 &&
      (!chatCodeGenerationRequested || (!isGenerating && !streamingContent))
    ) {
      return (
        <main className="flex h-full flex-col items-center justify-center bg-[#0b0f19] px-6 text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-cyan-400">
            <FilePlus2 className="h-5 w-5" />
          </div>
          <h3 className="text-sm font-semibold text-slate-100">{t.scratchpadEmptyTitle}</h3>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
            {t.scratchpadEmptyDesc}
          </p>
          <Button
            type="button"
            variant="default"
            size="default"
            onClick={() => void openAgentProject()}
            className="mt-4"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            {t.openProjectCta}
          </Button>
        </main>
      );
    }

    return (
      <main className="flex h-full min-w-0 flex-col bg-[#0b0f19]">
        {/* Multi-Tab Snippet Bar */}
        {codeBlocks.length > 0 && (
          <div className="flex items-center overflow-x-auto border-b border-slate-800/80 bg-[#060911]">
            {codeBlocks.map((blk, idx) => {
              const isActive =
                blk.id === activeScratchBlock?.id ||
                (!activeScratchBlock && idx === codeBlocks.length - 1);
              const label = blk.filenameHint || `snippet-${idx + 1}.${blk.language || 'txt'}`;
              return (
                <button
                  key={blk.id}
                  type="button"
                  onClick={() => setActiveCodeBlock(blk.id)}
                  className={`flex max-w-[200px] shrink-0 items-center gap-1.5 border-r border-slate-800/80 px-3 py-1.5 text-[11px] transition ${
                    isActive
                      ? 'border-b-2 border-b-cyan-400 bg-[#0b0f19] font-semibold text-slate-100'
                      : 'text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
                  }`}
                >
                  <FileCode2
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isActive ? 'text-cyan-400' : 'text-slate-500'
                    }`}
                  />
                  <span className="truncate font-mono">{label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Header Scratchpad Monaco */}
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-slate-800/90 bg-[#090d16] px-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-xs font-medium text-slate-200">
              {activeScratchBlock ? scratchFilename : tc.emptyTitle}
            </span>
            <Badge variant="accent" className="font-mono uppercase">
              {scratchMonacoLang}
            </Badge>
            {isGenerating && (
              <Badge variant="success">{tc.streamingBadge}</Badge>
            )}
            {scratchSavedPath && (
              <span className="truncate text-[11px] font-medium text-emerald-300">
                {scratchSavedPath}
              </span>
            )}
            {scratchSaveError && (
              <span className="text-[11px] text-rose-300">{scratchSaveError}</span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={openInlineEditBar}
              disabled={!scratchCode || isGenerating || inlineEditBusy}
            >
              <Sparkles className="h-3 w-3 text-cyan-400" />
              {t.inlineEditBtn}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => void handleCopyScratch()}
              disabled={!scratchCode}
            >
              {scratchCopied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  {tc.copied}
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  {tc.copy}
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="default"
              size="xs"
              onClick={() => void handleSaveScratch()}
              disabled={!scratchCode}
            >
              <Download className="h-3 w-3" />
              {tc.save}
            </Button>
          </div>
        </div>

        {inlineEditBar}

        <div className="min-h-0 flex-1">
          <Editor
            key={`scratch-${activeScratchBlock?.id || 'live'}`}
            height="100%"
            theme={monacoTheme}
            language={scratchMonacoLang}
            value={scratchCode || streamingContent}
            onMount={(editor, monaco) => {
              monacoEditorRef.current = editor;
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => {
                openInlineEditBar();
              });
            }}
            onChange={(val) => setEditableCode(val ?? '')}
            options={{
              minimap: { enabled: false },
              fontSize: 12,
              wordWrap: 'on',
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        </div>
      </main>
    );
  }

  // La preview live del write sostituisce l'intero pannello: la mostriamo solo
  // quando non c'è un file selezionato/aperto, così durante l'elaborazione i tab
  // dei file restano navigabili.
  if (agentProjectOverview && liveStreamingWrite && (!activePath || agentOpenTabs.length === 0)) {
    const liveLang = inferMonacoLanguage(liveStreamingWrite.path);
    return (
      <main className="flex h-full min-w-0 flex-col bg-[#0b0f19]">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/60 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-xs font-semibold text-slate-100">
              {liveStreamingWrite.path}
            </span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-cyan-300">
              {liveLang}
            </span>
            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              {liveStreamingWrite.isWriting ? tc.streamingBadge : t.statusPending}
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-400">
            {liveStreamingWrite.content.length} ch
          </span>
        </div>

        <div className="min-h-0 flex-1">
          <Editor
            key={`live-stream-${liveStreamingWrite.path}`}
            height="100%"
            theme={monacoTheme}
            language={liveLang}
            value={liveStreamingWrite.content}
            options={{
              readOnly: true,
              minimap: { enabled: false },
              fontSize: 12,
              wordWrap: 'on',
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        </div>
      </main>
    );
  }

  if (!activePath || agentOpenTabs.length === 0) {
    return (
      <main className="flex h-full flex-col items-center justify-center bg-[#0b0f19] px-6 text-center">
        <h3 className="text-sm font-semibold text-slate-200">{t.editorSelectFileTitle}</h3>
        <p className="mt-1 text-xs text-slate-400">{t.editorSelectFileDesc}</p>
      </main>
    );
  }

  const monacoLang = inferMonacoLanguage(activePath);
  const showDiffView =
    Boolean(pending && pending.action === 'modify' && pending.status === 'pending') &&
    !manualMode;

  // Il contenuto del file è letto in modo asincrono dallo store. Montiamo l'editor
  // solo quando il contenuto è disponibile: `@monaco-editor/react` applica il prop
  // `value` unicamente quando cambia *dopo* il mount, quindi un editor montato con
  // valore vuoto (file ancora in caricamento) resterebbe vuoto fino al re-mount.
  const contentReady =
    Boolean(pending) ||
    agentOpenedFiles[activePath] !== undefined ||
    agentOpenedFile?.relativePath === activePath;

  return (
    <main className="flex h-full min-w-0 flex-col bg-[#0b0f19]">
      {/* Multi-Tab Bar */}
      <div className="flex items-center overflow-x-auto border-b border-slate-800/80 bg-[#060911]">
        {agentOpenTabs.map((tabPath) => {
          const isActive = tabPath === activePath;
          const tabPending = agentPendingChanges[tabPath];
          const hasUnsavedDraft =
            draftsByPath[tabPath] !== undefined &&
            draftsByPath[tabPath] !==
              (tabPending && tabPending.action !== 'delete'
                ? tabPending.proposedContent
                : agentOpenedFiles[tabPath]?.content ?? '');

          return (
            <div
              key={tabPath}
              role="tab"
              aria-selected={isActive}
              title={tabPath}
              onClick={() => void selectAgentFile(tabPath)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  handleCloseTab(tabPath);
                }
              }}
              className={`group flex max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 border-r border-slate-800/80 px-2.5 py-1.5 text-[11px] transition ${
                isActive
                  ? 'border-b-2 border-b-cyan-400 bg-[#0b0f19] font-semibold text-slate-100'
                  : 'text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
              }`}
            >
              <FileCode2
                className={`h-3.5 w-3.5 shrink-0 ${
                  isActive ? 'text-cyan-400' : 'text-slate-500'
                }`}
              />
              <span className="truncate font-mono">{getTabLabel(tabPath, duplicateNames)}</span>
              {(tabPending || hasUnsavedDraft) && (
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    hasUnsavedDraft
                      ? 'bg-cyan-400'
                      : tabPending?.status === 'pending'
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  }`}
                />
              )}
              <button
                type="button"
                aria-label={t.closeTabTooltip}
                title={t.closeTabTooltip}
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseTab(tabPath);
                }}
                className="ml-0.5 rounded p-0.5 text-slate-500 opacity-70 transition hover:bg-slate-800 hover:text-slate-100 group-hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Header file attivo + azioni approvazione/diff */}
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-[#090d16] px-3 py-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs font-medium text-slate-200">
            {activePath}
          </span>
          <Badge variant="accent" className="font-mono uppercase">
            {monacoLang}
          </Badge>
          {pending && (
            <Badge variant={pending.status === 'pending' ? 'warning' : 'success'} className="uppercase">
              {pending.action === 'create'
                ? t.statusNewFile
                : pending.action === 'delete'
                  ? t.statusDeleted
                  : pending.status === 'pending'
                    ? t.statusPending
                    : t.statusAccepted}
            </Badge>
          )}
          {savedNoticePath === activePath && (
            <span className="text-[11px] font-semibold text-emerald-300">{t.savedLabel}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {HAS_NATIVE_DIFF && pending && (
            <button
              type="button"
              onClick={() =>
                void openNativeDiff({
                  path: activePath,
                  originalContent: pending.originalContent,
                  proposedContent: pending.proposedContent,
                  title: `Syndicate: ${activePath}`,
                })
              }
              title={t.openNativeDiffBtn}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700"
            >
              <FileDiff className="h-3.5 w-3.5" />
              {t.openNativeDiffBtn}
            </button>
          )}
          {pending?.action !== 'delete' && (
            <button
              type="button"
              onClick={openInlineEditBar}
              disabled={agentIsBusy || inlineEditBusy}
              className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-[11px] font-semibold text-violet-200 transition hover:bg-violet-500/25 disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t.inlineEditBtn}
            </button>
          )}
          {pending && pending.status === 'pending' && !manualMode && (
            <>
              <button
                type="button"
                onClick={() => void acceptAgentFileChange(activePath)}
                disabled={agentIsBusy}
                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {pending.action === 'create' ? t.createFileBtn : t.acceptChangeBtn}
              </button>
              <button
                type="button"
                onClick={() => void rejectAgentFileChange(activePath)}
                disabled={agentIsBusy}
                className="inline-flex items-center gap-1 rounded-md border border-rose-500/50 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
                {t.rejectChangeBtn}
              </button>
              {pending.action !== 'delete' && (
                <button
                  type="button"
                  onClick={() => setActiveManualMode(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  {t.editManuallyBtn}
                </button>
              )}
            </>
          )}

          {(!pending || pending.status !== 'pending' || manualMode) &&
            pending?.action !== 'delete' && (
              <button
                type="button"
                onClick={() => void handleSaveManual()}
                disabled={agentIsBusy}
                className="inline-flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {t.saveFileBtn}
              </button>
            )}

          {manualMode && pending && (
            <button
              type="button"
              onClick={() => setActiveManualMode(false)}
              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
            >
              {t.viewDiffBtn}
            </button>
          )}

          {changesCount > 0 && (
            <>
              <button
                type="button"
                onClick={() => void acceptAllAgentChanges()}
                disabled={agentIsBusy}
                className="inline-flex items-center gap-1 rounded-md bg-cyan-600/85 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <GitCommit className="h-3.5 w-3.5" />
                {pendingCount > 0 ? `${t.acceptAll} (${pendingCount})` : t.commitChangesBtn}
              </button>
              <button
                type="button"
                onClick={() => void rollbackAgentCheckpoint()}
                disabled={agentIsBusy}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
                title={t.rollbackTooltip}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {inlineEditBar}

      {/* Monaco DiffEditor o Editor */}
      <div className="min-h-0 flex-1">
        {pending?.action === 'delete' ? (
          <div className="flex h-full flex-col">
            <div className="flex items-center gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-200">
              <Trash2 className="h-4 w-4 text-rose-400" />
              <span>{t.fileMarkedDeleted}</span>
            </div>
            <div className="min-h-0 flex-1">
              <Editor
                key={`del-${activePath}`}
                height="100%"
                theme={monacoTheme}
                path={activePath}
                language={monacoLang}
                value={pending.originalContent}
                options={{
                  readOnly: true,
                  minimap: { enabled: false },
                  fontSize: 12,
                  scrollBeyondLastLine: false,
                }}
              />
            </div>
          </div>
        ) : showDiffView && pending ? (
          <SafeDiffEditor
            key={`diff-${activePath}`}
            language={monacoLang}
            original={pending.originalContent}
            modified={pending.proposedContent}
            theme={monacoTheme}
          />
        ) : contentReady ? (
          <Editor
            key={`edit-${activePath}`}
            height="100%"
            theme={monacoTheme}
            path={activePath}
            language={monacoLang}
            value={draftContent}
            onMount={(editor, monaco) => {
              monacoEditorRef.current = editor;
              const initialPos = editor.getPosition();
              if (initialPos) {
                setAgentCursorPosition(activePath, initialPos.lineNumber);
              }
              editor.onDidChangeCursorPosition((ev) => {
                setAgentCursorPosition(activePath, ev.position.lineNumber);
              });
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => {
                openInlineEditBar();
              });
            }}
            onChange={(val) => {
              const nextVal = val ?? '';
              setDraftsByPath((prev) => ({ ...prev, [activePath]: nextVal }));
            }}
            options={{
              minimap: { enabled: false },
              fontSize: 12,
              wordWrap: 'on',
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
            <span>{tc.loadingFile}</span>
          </div>
        )}
      </div>
    </main>
  );
};

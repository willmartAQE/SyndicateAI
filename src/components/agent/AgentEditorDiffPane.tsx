import React, { useEffect, useMemo, useRef, useState } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import {
  Check,
  Copy,
  Download,
  Edit3,
  FileCode2,
  FilePlus2,
  FolderOpen,
  GitCommit,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { TRANSLATIONS } from '../../i18n/translations';
import { saveCodeFile } from '../../services/tauriBridge';
import { useAppStore } from '../../store/useAppStore';
import { inferMonacoLanguage } from '../../utils/agentActions';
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
    codeBlocks,
    activeCodeBlockId,
    editableCode,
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

  // Modalità Scratchpad unificata quando nessuna cartella progetto è aperta
  if (!agentProjectOverview) {
    if (codeBlocks.length === 0 && !isGenerating && !streamingContent) {
      return (
        <main className="flex h-full flex-col items-center justify-center bg-[#0b0f19] px-6 text-center">
          <FilePlus2 className="mb-3 h-10 w-10 text-cyan-400/60" />
          <h3 className="text-sm font-bold text-slate-100">{t.scratchpadEmptyTitle}</h3>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
            {t.scratchpadEmptyDesc}
          </p>
          <button
            type="button"
            onClick={() => void openAgentProject()}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-cyan-400"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            {t.openProjectCta}
          </button>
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/60 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-xs font-semibold text-slate-100">
              {activeScratchBlock ? scratchFilename : tc.emptyTitle}
            </span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-cyan-300">
              {scratchMonacoLang}
            </span>
            {isGenerating && (
              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                {tc.streamingBadge}
              </span>
            )}
            {scratchSavedPath && (
              <span className="truncate text-[11px] font-semibold text-emerald-300">
                {scratchSavedPath}
              </span>
            )}
            {scratchSaveError && (
              <span className="text-[11px] text-rose-300">{scratchSaveError}</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopyScratch()}
              disabled={!scratchCode}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
            >
              {scratchCopied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  {tc.copied}
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  {tc.copy}
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => void handleSaveScratch()}
              disabled={!scratchCode}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              {tc.save}
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1">
          <Editor
            key={`scratch-${activeScratchBlock?.id || 'live'}`}
            height="100%"
            theme={monacoTheme}
            language={scratchMonacoLang}
            value={scratchCode || streamingContent}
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs font-semibold text-slate-100">
            {activePath}
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-cyan-300">
            {monacoLang}
          </span>
          {pending && (
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                pending.status === 'pending'
                  ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/40'
                  : 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40'
              }`}
            >
              {pending.action === 'create'
                ? t.statusNewFile
                : pending.action === 'delete'
                  ? t.statusDeleted
                  : pending.status === 'pending'
                    ? t.statusPending
                    : t.statusAccepted}
            </span>
          )}
          {savedNoticePath === activePath && (
            <span className="text-[11px] font-semibold text-emerald-300">{t.savedLabel}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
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
        ) : (
          <Editor
            key={`edit-${activePath}`}
            height="100%"
            theme={monacoTheme}
            path={activePath}
            language={monacoLang}
            value={draftContent}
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
        )}
      </div>
    </main>
  );
};

import React, { useEffect, useState } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import {
  Check,
  Edit3,
  FilePlus2,
  GitCommit,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { TRANSLATIONS } from '../../i18n/translations';
import { useAppStore } from '../../store/useAppStore';
import { inferMonacoLanguage } from '../../utils/agentActions';
import { ensureMonacoConfigured } from '../../utils/monacoSetup';

ensureMonacoConfigured();

export const AgentEditorDiffPane: React.FC = () => {
  const {
    language,
    agentProjectOverview,
    agentSelectedFilePath,
    agentOpenedFile,
    agentPendingChanges,
    agentIsBusy,
    saveManualAgentFile,
    acceptAgentFileChange,
    rejectAgentFileChange,
    acceptAllAgentChanges,
    rollbackAgentCheckpoint,
  } = useAppStore();

  const t = TRANSLATIONS[language].agent;
  const activePath = agentSelectedFilePath;
  const pending = activePath ? agentPendingChanges[activePath] : undefined;
  const pendingCount = Object.values(agentPendingChanges).filter(
    (c) => c.status === 'pending'
  ).length;

  const [manualMode, setManualMode] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  const displayedContent =
    pending && pending.action !== 'delete'
      ? pending.proposedContent
      : agentOpenedFile?.content ?? '';

  useEffect(() => {
    setManualMode(false);
    setDraftContent(displayedContent);
  }, [activePath, displayedContent]);

  const handleSaveManual = async () => {
    if (!activePath) return;
    await saveManualAgentFile(activePath, draftContent);
    setManualMode(false);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2000);
  };

  if (!agentProjectOverview) {
    return (
      <main className="flex h-full flex-col items-center justify-center bg-[#0b0f19] px-6 text-center">
        <FilePlus2 className="mb-3 h-10 w-10 text-cyan-400/60" />
        <h3 className="text-sm font-bold text-slate-100">{t.editorEmptyProjectTitle}</h3>
        <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
          {t.editorEmptyProjectDesc}
        </p>
      </main>
    );
  }

  if (!activePath) {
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
          {savedNotice && (
            <span className="text-[11px] font-semibold text-emerald-300">{t.savedLabel}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Azioni su singola modifica pendente */}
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
                  onClick={() => setManualMode(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  {t.editManuallyBtn}
                </button>
              )}
            </>
          )}

          {/* Modifica manuale / Save */}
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
              onClick={() => setManualMode(false)}
              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
            >
              {t.viewDiffBtn}
            </button>
          )}

          {/* Azioni globali di commit/rollback */}
          {Object.keys(agentPendingChanges).length > 0 && (
            <>
              <button
                type="button"
                onClick={() => void acceptAllAgentChanges()}
                disabled={agentIsBusy}
                className="inline-flex items-center gap-1 rounded-md bg-cyan-600/80 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
              >
                <GitCommit className="h-3.5 w-3.5" />
                {pendingCount > 0 ? `${t.acceptAll} (${pendingCount})` : t.commitChangesBtn}
              </button>
              <button
                type="button"
                onClick={() => void rollbackAgentCheckpoint()}
                disabled={agentIsBusy}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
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
                height="100%"
                theme="vs-dark"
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
          <DiffEditor
            height="100%"
            theme="vs-dark"
            language={monacoLang}
            original={pending.originalContent}
            modified={pending.proposedContent}
            options={{
              readOnly: true,
              renderSideBySide: false,
              minimap: { enabled: false },
              fontSize: 12,
              scrollBeyondLastLine: false,
            }}
          />
        ) : (
          <Editor
            height="100%"
            theme="vs-dark"
            language={monacoLang}
            value={draftContent}
            onChange={(val) => setDraftContent(val ?? '')}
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


import React, { useMemo, useState } from 'react';
import hljs from 'highlight.js';
import {
  Check,
  Code2,
  Copy,
  Download,
  Edit3,
  Eye,
  FileCode,
  Sparkles,
} from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import { saveCodeFile } from '../services/tauriBridge';
import { useAppStore } from '../store/useAppStore';
import { getFilenameForLanguage } from '../utils/codeExtractor';

export const CodeViewer: React.FC = () => {
  const {
    language: uiLanguage,
    codeBlocks,
    activeCodeBlockId,
    editableCode,
    isGenerating,
    setActiveCodeBlock,
    setEditableCode,
  } = useAppStore();

  const t = TRANSLATIONS[uiLanguage].codeViewer;
  const [isEditMode, setIsEditMode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [saveErrorMsg, setSaveErrorMsg] = useState<string | null>(null);

  const activeBlock = useMemo(
    () => codeBlocks.find((b) => b.id === activeCodeBlockId) || codeBlocks[codeBlocks.length - 1] || null,
    [codeBlocks, activeCodeBlockId]
  );

  const displayedCode = editableCode || activeBlock?.code || '';
  const codeLanguage = activeBlock?.language || 'plaintext';
  const filename =
    activeBlock?.filenameHint || getFilenameForLanguage(codeLanguage, 0);

  // Applica il syntax highlighting tramite highlight.js
  const highlightedHtml = useMemo(() => {
    if (!displayedCode) return '';
    try {
      if (codeLanguage !== 'plaintext' && hljs.getLanguage(codeLanguage)) {
        return hljs.highlight(displayedCode, { language: codeLanguage }).value;
      }
      return hljs.highlightAuto(displayedCode).value;
    } catch {
      return displayedCode
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
  }, [displayedCode, codeLanguage]);

  const lines = useMemo(() => {
    if (!displayedCode) return [];
    return displayedCode.split('\n');
  }, [displayedCode]);

  const handleCopy = async () => {
    if (!displayedCode) return;
    try {
      await navigator.clipboard.writeText(displayedCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback silenzioso se gli appunti non sono disponibili
    }
  };

  const handleSave = async () => {
    if (!displayedCode || isSaving) return;
    setIsSaving(true);
    setSaveErrorMsg(null);
    try {
      const path = await saveCodeFile(displayedCode, filename);
      if (path) {
        setSavedPath(path);
        window.setTimeout(() => setSavedPath(null), 2500);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.saveError;
      setSaveErrorMsg(msg);
      window.setTimeout(() => setSaveErrorMsg(null), 3500);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <main className="flex h-full flex-col bg-[#0b0f19]">
      {/* Barra superiore del Code Viewer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/50 px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
            <FileCode className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-slate-100">
                {activeBlock ? filename : t.emptyTitle}
              </span>
              {activeBlock && (
                <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-cyan-300 ring-1 ring-cyan-500/30">
                  {codeLanguage}
                </span>
              )}
              {isGenerating && (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  {t.streamingBadge}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              {saveErrorMsg ? (
                <span className="text-rose-400">{saveErrorMsg}</span>
              ) : savedPath ? (
                <span className="text-emerald-400">{savedPath}</span>
              ) : lines.length > 0 ? (
                t.linesActive(lines.length)
              ) : (
                t.emptySubtitle
              )}
            </p>
          </div>
        </div>

        {/* Controlli di visualizzazione ed esportazione */}
        <div className="flex items-center gap-1.5">
          {codeBlocks.length > 1 && (
            <select
              value={activeBlock?.id || ''}
              onChange={(e) => setActiveCodeBlock(e.target.value)}
              className="mr-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-cyan-500"
            >
              {codeBlocks.map((block, idx) => (
                <option key={block.id} value={block.id}>
                  {t.snippetLabel(idx, block.language)}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setIsEditMode((prev) => !prev)}
            disabled={!displayedCode}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40 ${
              isEditMode
                ? 'border-violet-500/50 bg-violet-500/15 text-violet-200'
                : 'border-slate-700/80 bg-slate-800/70 text-slate-300 hover:bg-slate-800'
            }`}
          >
            {isEditMode ? (
              <>
                <Eye className="h-3.5 w-3.5" />
                {t.preview}
              </>
            ) : (
              <>
                <Edit3 className="h-3.5 w-3.5" />
                {t.edit}
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleCopy}
            disabled={!displayedCode}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-40"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-emerald-300">{t.copied}</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                {t.copy}
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={!displayedCode || isSaving}
            title={savedPath || undefined}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-40"
          >
            {savedPath ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-emerald-300">{t.saved}</span>
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5" />
                {t.save}
              </>
            )}
          </button>
        </div>
      </div>

      {/* Area codice centrale */}
      <div className="relative flex-1 overflow-auto">
        {!displayedCode ? (
          <div className="flex h-full flex-col items-center justify-center px-8 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/80 text-cyan-400 shadow-lg shadow-cyan-500/5">
              <Code2 className="h-7 w-7" />
            </div>
            <h3 className="text-base font-semibold text-slate-200">
              {t.readyTitle}
            </h3>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
              {t.readyDescription}
            </p>
            <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 px-3.5 py-1.5 text-[11px] text-slate-400">
              <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
              {t.readyPill}
            </div>
          </div>
        ) : isEditMode ? (
          <textarea
            value={displayedCode}
            onChange={(e) => setEditableCode(e.target.value)}
            spellCheck={false}
            className="h-full w-full resize-none bg-[#0b0f19] p-5 font-mono text-[13px] leading-6 text-slate-100 outline-none"
          />
        ) : (
          <div className="flex min-h-full font-mono text-[13px] leading-6">
            {/* Colonna numeri di riga */}
            <div
              aria-hidden="true"
              className="select-none border-r border-slate-800/70 bg-slate-950/40 px-3 py-4 text-right text-xs leading-6 text-slate-600"
            >
              {lines.map((_, idx) => (
                <div key={idx}>{idx + 1}</div>
              ))}
            </div>

            {/* Blocco evidenziato */}
            <pre className="m-0 flex-1 overflow-x-auto bg-transparent p-4">
              <code
                className={`hljs language-${codeLanguage} !bg-transparent !p-0`}
                dangerouslySetInnerHTML={{ __html: highlightedHtml }}
              />
            </pre>
          </div>
        )}
      </div>
    </main>
  );
};

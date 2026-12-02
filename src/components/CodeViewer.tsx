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
import { useAppStore } from '../store/useAppStore';
import { getFilenameForLanguage } from '../utils/codeExtractor';

export const CodeViewer: React.FC = () => {
  const {
    codeBlocks,
    activeCodeBlockId,
    editableCode,
    isGenerating,
    setActiveCodeBlock,
    setEditableCode,
  } = useAppStore();

  const [isEditMode, setIsEditMode] = useState(false);
  const [copied, setCopied] = useState(false);

  const activeBlock = useMemo(
    () => codeBlocks.find((b) => b.id === activeCodeBlockId) || codeBlocks[codeBlocks.length - 1] || null,
    [codeBlocks, activeCodeBlockId]
  );

  const displayedCode = editableCode || activeBlock?.code || '';
  const language = activeBlock?.language || 'plaintext';
  const filename =
    activeBlock?.filenameHint || getFilenameForLanguage(language, 0);

  // Applica il syntax highlighting tramite highlight.js
  const highlightedHtml = useMemo(() => {
    if (!displayedCode) return '';
    try {
      if (language !== 'plaintext' && hljs.getLanguage(language)) {
        return hljs.highlight(displayedCode, { language }).value;
      }
      return hljs.highlightAuto(displayedCode).value;
    } catch {
      return displayedCode
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
  }, [displayedCode, language]);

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

  const handleDownload = () => {
    if (!displayedCode) return;
    const blob = new Blob([displayedCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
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
                {activeBlock ? filename : 'Code Workspace'}
              </span>
              {activeBlock && (
                <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-cyan-300 ring-1 ring-cyan-500/30">
                  {language}
                </span>
              )}
              {isGenerating && (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  Streaming
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              {lines.length > 0
                ? `${lines.length} righe • Syntax Highlighting attivo`
                : 'Il codice generato apparira qui in tempo reale'}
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
                  Snippet #{idx + 1} ({block.language})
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
                Anteprima
              </>
            ) : (
              <>
                <Edit3 className="h-3.5 w-3.5" />
                Modifica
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
                <span className="text-emerald-300">Copiato!</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copia
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            disabled={!displayedCode}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            Salva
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
              Pronto per il Vibe Coding
            </h3>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
              Invia una richiesta nella chat a sinistra. Il codice generato dal tuo modello
              Ollama locale verrà estratto automaticamente qui con evidenziazione della sintassi.
            </p>
            <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 px-3.5 py-1.5 text-[11px] text-slate-400">
              <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
              Esecuzione 100% locale e privata • Zero costi API cloud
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
                className={`hljs language-${language} !bg-transparent !p-0`}
                dangerouslySetInnerHTML={{ __html: highlightedHtml }}
              />
            </pre>
          </div>
        )}
      </div>
    </main>
  );
};


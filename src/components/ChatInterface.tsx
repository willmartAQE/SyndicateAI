import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Code2,
  Cpu,
  Loader2,
  Send,
  Sparkles,
  Trash2,
  User,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

// Suggerimenti rapidi per iniziare subito con il Vibe Coding
const QUICK_PROMPTS = [
  'Crea una funzione JS per calcolare la fattoriale',
  'Scrivi un hook React per il debounce di una ricerca',
  'Crea un endpoint Express con validazione JSON in TypeScript',
  'Scrivi una funzione Rust che legge un file CSV e somma una colonna',
];

export const ChatInterface: React.FC = () => {
  const {
    messages,
    isGenerating,
    streamingContent,
    selectedModel,
    models,
    ollamaStatus,
    sendPrompt,
    setSelectedModel,
    clearChat,
  } = useAppStore();

  const [input, setInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Scorre automaticamente fino all'ultimo messaggio durante lo streaming
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent]);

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

  // Elenco modelli combinato: quelli rilevati localmente piu' i preset di default
  const modelOptions = Array.from(
    new Set([
      selectedModel,
      'codellama:7b',
      'starcoder',
      ...models.map((m) => m.name),
    ])
  ).filter(Boolean);

  return (
    <aside className="flex h-full flex-col border-r border-slate-800/80 bg-slate-900/60">
      {/* Intestazione sidebar chat */}
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Vibe Coding Chat</h2>
            <p className="text-[11px] text-slate-400">Generazione AI locale</p>
          </div>
        </div>

        <button
          type="button"
          onClick={clearChat}
          disabled={isGenerating}
          title="Pulisci conversazione"
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>

      {/* Selettore modello rapido */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/60 bg-slate-950/40 px-4 py-2">
        <span className="flex items-center gap-1.5 text-xs text-slate-400">
          <Cpu className="h-3.5 w-3.5 text-cyan-400" />
          Modello:
        </span>
        <select
          value={selectedModel}
          onChange={(e) => setSelectedModel(e.target.value)}
          disabled={isGenerating}
          className="max-w-[185px] rounded-md border border-slate-700/80 bg-slate-900 px-2 py-1 text-xs font-medium text-slate-200 outline-none focus:border-cyan-500"
        >
          {modelOptions.map((name) => {
            const installed = models.some((m) => m.name === name);
            return (
              <option key={name} value={name}>
                {name} {installed ? '• Locale' : ''}
              </option>
            );
          })}
        </select>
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
                <p className="whitespace-pre-wrap break-words">{msg.content}</p>

                {msg.codeBlocks && msg.codeBlocks.length > 0 && (
                  <div className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
                    <Code2 className="h-3.5 w-3.5" />
                    <span>
                      {msg.codeBlocks.length === 1
                        ? '1 blocco di codice inviato al Code Viewer'
                        : `${msg.codeBlocks.length} blocchi di codice inviati al Code Viewer`}
                    </span>
                  </div>
                )}

                {msg.model && (
                  <div className="mt-1.5 text-[10px] text-slate-500">
                    Modello: {msg.model}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {/* Messaggio in streaming live */}
        {isGenerating && (
          <div className="flex gap-2.5">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
            <div className="max-w-[85%] rounded-xl bg-slate-800/70 px-3.5 py-2.5 text-xs leading-relaxed text-slate-200 ring-1 ring-cyan-500/30">
              {streamingContent ? (
                <p className="whitespace-pre-wrap break-words">{streamingContent}</p>
              ) : (
                <span className="text-slate-400">
                  Elaborazione con <strong className="text-cyan-300">{selectedModel}</strong> in corso...
                </span>
              )}
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Prompt rapidi quando la chat contiene solo il messaggio di benvenuto */}
      {messages.length <= 1 && !isGenerating && (
        <div className="border-t border-slate-800/60 px-4 py-2.5">
          <p className="mb-2 text-[11px] font-medium text-slate-400">Prompt rapidi:</p>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_PROMPTS.map((q) => (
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
          <textarea
            rows={3}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={isGenerating}
            placeholder={
              ollamaStatus.running
                ? 'Descrivi cosa vuoi programmare... (Invio per inviare)'
                : 'Avvia Ollama per generare codice in locale...'
            }
            className="w-full resize-none bg-transparent px-3 pt-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none disabled:opacity-60"
          />
          <div className="flex items-center justify-between px-3 pb-2 pt-1">
            <span className="text-[10px] text-slate-500">
              Shift+Invio per andare a capo
            </span>
            <button
              type="submit"
              disabled={!input.trim() || isGenerating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Genero...
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  Genera
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </aside>
  );
};


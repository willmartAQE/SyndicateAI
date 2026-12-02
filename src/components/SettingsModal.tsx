import React, { useEffect, useState } from 'react';
import { Power, Save, Server, Settings, Sparkles, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export const SettingsModal: React.FC = () => {
  const {
    isSettingsOpen,
    setSettingsOpen,
    nodeName,
    serverUrl,
    ollamaUrl,
    selectedModel,
    models,
    isSharing,
    isTogglingShare,
    toggleSharingMode,
    updateSettings,
  } = useAppStore();

  const [draftName, setDraftName] = useState(nodeName);
  const [draftServerUrl, setDraftServerUrl] = useState(serverUrl);
  const [draftOllamaUrl, setDraftOllamaUrl] = useState(ollamaUrl);
  const [draftModel, setDraftModel] = useState(selectedModel);
  const [isSaving, setIsSaving] = useState(false);

  // Sincronizza i campi quando la modale viene aperta
  useEffect(() => {
    if (isSettingsOpen) {
      setDraftName(nodeName);
      setDraftServerUrl(serverUrl);
      setDraftOllamaUrl(ollamaUrl);
      setDraftModel(selectedModel);
    }
  }, [isSettingsOpen, nodeName, serverUrl, ollamaUrl, selectedModel]);

  if (!isSettingsOpen) return null;

  const modelChoices = Array.from(
    new Set(['codellama:7b', 'starcoder', draftModel, ...models.map((m) => m.name)])
  ).filter(Boolean);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    await updateSettings({
      nodeName: draftName,
      serverUrl: draftServerUrl,
      ollamaUrl: draftOllamaUrl,
      selectedModel: draftModel,
    });
    setIsSaving(false);
    setSettingsOpen(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        {/* Header modale */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400">
              <Settings className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Impostazioni Nodo & AI
              </h3>
              <p className="text-[11px] text-slate-400">
                Configura condivisione risorse, server P2P e Ollama
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4 p-5">
          {/* Toggle rapido Sharing Mode */}
          <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                <Power className="h-3.5 w-3.5 text-emerald-400" />
                Condivisione Risorse (Sharing Mode)
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Invia heartbeat ogni 5s al server e accumula 0.01 Crediti/min
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={isSharing}
              disabled={isTogglingShare}
              onClick={() => void toggleSharingMode()}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${
                isSharing ? 'bg-emerald-500' : 'bg-slate-700'
              } disabled:opacity-50`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
                  isSharing ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {/* Nome nodo */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Nome Nodo nella Leaderboard
            </label>
            <input
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="Es. MacBook-Pro-Luca"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
            />
          </div>

          {/* URL Server Coordinamento */}
          <div>
            <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-300">
              <Server className="h-3.5 w-3.5 text-cyan-400" />
              URL Server di Coordinamento
            </label>
            <input
              type="url"
              value={draftServerUrl}
              onChange={(e) => setDraftServerUrl(e.target.value)}
              placeholder="http://localhost:3001"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
            />
          </div>

          {/* URL & Modello Ollama */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-300">
                <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                Endpoint Ollama Locale
              </label>
              <input
                type="url"
                value={draftOllamaUrl}
                onChange={(e) => setDraftOllamaUrl(e.target.value)}
                placeholder="http://localhost:11434"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Modello Predefinito
              </label>
              <select
                value={draftModel}
                onChange={(e) => setDraftModel(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
              >
                {modelChoices.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Tabella riferimento Tiering */}
          <div className="rounded-xl border border-slate-800/90 bg-slate-950/60 p-3 text-[11px] text-slate-400">
            <p className="mb-1.5 font-semibold text-slate-300">Regole Tiering MVP:</p>
            <div className="grid grid-cols-2 gap-1">
              <span>• Tier S: RAM &ge; 64GB o VRAM &ge; 24GB</span>
              <span>• Tier A: RAM &ge; 32GB o VRAM &ge; 12GB</span>
              <span>• Tier B: RAM &ge; 16GB</span>
              <span>• Tier C: Tutto il resto</span>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              Annulla
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {isSaving ? 'Salvataggio...' : 'Salva Impostazioni'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};


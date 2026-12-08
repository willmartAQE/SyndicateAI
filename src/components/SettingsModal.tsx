import React, { useEffect, useState } from 'react';
import {
  Award,
  BookOpen,
  Cpu,
  Flame,
  Globe,
  HardDrive,
  Monitor,
  Moon,
  Power,
  Save,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
  X,
} from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import { useAppStore } from '../store/useAppStore';
import { Language, NodeTier } from '../types';
import { getTierCreditsPerMinute } from '../utils/codeExtractor';
import {
  buildModelAvailabilityOptions,
  formatModelOptionLabel,
} from '../utils/modelAvailability';
import { EngineRecommendationCard } from './EngineRecommendationCard';
import { LoraTrainingTab } from './LoraTrainingTab';
import { TutorialGuideContent } from './TutorialModal';

const TIER_BADGE_CLASSES: Record<NodeTier, string> = {
  S: 'bg-amber-500/20 text-amber-300 ring-amber-400/50',
  A: 'bg-violet-500/20 text-violet-300 ring-violet-400/50',
  B: 'bg-cyan-500/20 text-cyan-300 ring-cyan-400/50',
  C: 'bg-slate-700/40 text-slate-300 ring-slate-500/40',
};

type SettingsTab = 'general' | 'profile' | 'training' | 'tutorial';

export const SettingsModal: React.FC = () => {
  const {
    language,
    setLanguage,
    theme,
    setTheme,
    isSettingsOpen,
    setSettingsOpen,
    nodeId,
    nodeName,
    tier,
    hardwareSpecs,
    serverUrl,
    ollamaUrl,
    engineApiKey,
    selectedModel,
    models,
    networkModels,
    leaderboard,
    ollamaStatus,
    isSharing,
    isTogglingShare,
    toggleSharingMode,
    refreshLeaderboard,
    updateSettings,
  } = useAppStore();

  const t = TRANSLATIONS[language].settings;
  const tn = TRANSLATIONS[language].network;
  const tc = TRANSLATIONS[language].chat;

  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [draftName, setDraftName] = useState(nodeName);
  const [draftServerUrl, setDraftServerUrl] = useState(serverUrl);
  const [draftOllamaUrl, setDraftOllamaUrl] = useState(ollamaUrl);
  const [draftEngineApiKey, setDraftEngineApiKey] = useState(engineApiKey);
  const [draftModel, setDraftModel] = useState(selectedModel);
  const [draftLang, setDraftLang] = useState<Language>(language);
  const [isSaving, setIsSaving] = useState(false);

  // Sincronizza i campi quando la modale viene aperta
  useEffect(() => {
    if (isSettingsOpen) {
      setDraftName(nodeName);
      setDraftServerUrl(serverUrl);
      setDraftOllamaUrl(ollamaUrl);
      setDraftEngineApiKey(engineApiKey);
      setDraftModel(selectedModel);
      setDraftLang(language);
      void refreshLeaderboard();
    }
  }, [isSettingsOpen, nodeName, serverUrl, ollamaUrl, engineApiKey, selectedModel, language, refreshLeaderboard]);

  useEffect(() => {
    if (isSettingsOpen) {
      setDraftModel(selectedModel);
    }
  }, [isSettingsOpen, selectedModel]);

  if (!isSettingsOpen) return null;

  const modelChoices = buildModelAvailabilityOptions({
    selectedModel: draftModel,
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

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    if (draftLang !== language) {
      setLanguage(draftLang);
    }
    await updateSettings({
      nodeName: draftName,
      serverUrl: draftServerUrl,
      ollamaUrl: draftOllamaUrl,
      engineApiKey: draftEngineApiKey,
      selectedModel: draftModel,
    });
    setIsSaving(false);
    setSettingsOpen(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
      <div
        className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl transition-all ${
          activeTab === 'tutorial'
            ? 'max-w-3xl'
            : activeTab === 'training'
              ? 'max-w-2xl'
              : 'max-w-lg'
        }`}
      >
        {/* Header modale */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400">
              <Settings className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-100">{t.title}</h3>
              <p className="text-[11px] text-slate-400">{t.subtitle}</p>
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

        {/* Tab switcher Generale / Profilo */}
        <div className="flex gap-1 border-b border-slate-800 bg-slate-950/40 px-5 py-2">
          <button
            type="button"
            onClick={() => setActiveTab('general')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'general'
                ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Settings className="h-3.5 w-3.5" />
            {t.tabGeneral}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('profile')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'profile'
                ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <User className="h-3.5 w-3.5" />
            {t.tabProfile}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('training')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'training'
                ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Flame className="h-3.5 w-3.5" />
            {t.tabTraining}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('tutorial')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'tutorial'
                ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            {t.tabTutorial}
          </button>
        </div>

        {activeTab === 'tutorial' ? (
          <TutorialGuideContent compact onFinish={() => setSettingsOpen(false)} />
        ) : activeTab === 'training' ? (
          <LoraTrainingTab />
        ) : (
        <form onSubmit={handleSave} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {activeTab === 'general' ? (
              <>
                {/* Intelligent Model Suggestion Card */}
                <EngineRecommendationCard variant="inline" />

                {/* Toggle rapido Sharing Mode */}
                <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                  <div>
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                      <Power className="h-3.5 w-3.5 text-emerald-400" />
                      {t.sharingTitle}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {t.sharingDesc(getTierCreditsPerMinute(tier), tier)}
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

                {/* Garanzia Privacy-by-Design */}
                <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <div className="text-[11px]">
                    <p className="font-semibold text-emerald-300">{t.privacyNoticeTitle}</p>
                    <p className="mt-0.5 text-slate-300">{t.privacyNoticeBody}</p>
                  </div>
                </div>

                {/* Selettore Lingua & Tema Interfaccia */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-300">
                      <Globe className="h-3.5 w-3.5 text-cyan-400" />
                      {t.languageLabel}
                    </label>
                    <select
                      value={draftLang}
                      onChange={(e) => setDraftLang(e.target.value as Language)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
                    >
                      <option value="it">{t.languageIt}</option>
                      <option value="en">{t.languageEn}</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-300">
                      {theme === 'light' ? (
                        <Sun className="h-3.5 w-3.5 text-amber-400" />
                      ) : (
                        <Moon className="h-3.5 w-3.5 text-cyan-400" />
                      )}
                      {t.themeLabel}
                    </label>
                    <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-700 bg-slate-950 p-1">
                      <button
                        type="button"
                        onClick={() => setTheme('dark')}
                        className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                          theme === 'dark'
                            ? 'bg-cyan-500 text-slate-950 shadow-sm'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Moon className="h-3.5 w-3.5" />
                        {t.themeDark}
                      </button>
                      <button
                        type="button"
                        onClick={() => setTheme('light')}
                        className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                          theme === 'light'
                            ? 'bg-amber-400 text-slate-950 shadow-sm'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Sun className="h-3.5 w-3.5" />
                        {t.themeBright}
                      </button>
                    </div>
                  </div>
                </div>

                {/* URL Server Coordinamento */}
                <div>
                  <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-300">
                    <Server className="h-3.5 w-3.5 text-cyan-400" />
                    {t.serverUrlLabel}
                  </label>
                  <input
                    type="url"
                    value={draftServerUrl}
                    onChange={(e) => setDraftServerUrl(e.target.value)}
                    placeholder="https://synd-ai-wm-01.fly.dev"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                </div>

                {/* URL & Modello Ollama */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-300">
                      <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                      {t.ollamaUrlLabel}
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
                      {t.defaultModelLabel}
                    </label>
                    <select
                      value={draftModel}
                      onChange={(e) => setDraftModel(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
                    >
                      {modelChoices.map((option) => (
                        <option key={option.name} value={option.name}>
                          {formatModelOptionLabel(option, modelLabels)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      {t.engineApiKeyLabel}
                    </label>
                    <input
                      type="password"
                      value={draftEngineApiKey}
                      onChange={(e) => setDraftEngineApiKey(e.target.value)}
                      placeholder={t.engineApiKeyPlaceholder}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                  </div>
                </div>
              </>
            ) : (
              <>
                {/* Card Profilo Nodo Anonimo spostata qui sotto Profilo */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                      <Award className="h-4 w-4 text-cyan-400" />
                      {tn.nodeProfile}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-xs font-bold ring-1 ${TIER_BADGE_CLASSES[tier]}`}
                    >
                      TIER {tier}
                    </span>
                  </div>

                  <p className="mt-1.5 text-xs font-medium text-slate-200">
                    {draftName || nodeName || hardwareSpecs?.nodeLabel || tn.detecting}
                  </p>
                  <p className="text-[11px] text-slate-500">{tn.tierDescriptions[tier]}</p>

                  {hardwareSpecs && (
                    <div className="mt-3 space-y-2 border-t border-slate-800/80 pt-3 text-xs text-slate-300">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-slate-400">
                          <Cpu className="h-3.5 w-3.5 text-slate-500" />
                          CPU
                        </span>
                        <span
                          className="truncate text-right font-medium"
                          title={hardwareSpecs.cpuModel}
                        >
                          {hardwareSpecs.cpuCores} core
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-slate-400">
                          <HardDrive className="h-3.5 w-3.5 text-slate-500" />
                          RAM
                        </span>
                        <span className="font-medium">{hardwareSpecs.ramGb.toFixed(1)} GB</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-slate-400">
                          <Monitor className="h-3.5 w-3.5 text-slate-500" />
                          GPU
                        </span>
                        <span
                          className="max-w-[220px] truncate text-right font-medium"
                          title={hardwareSpecs.gpuName || tn.noDedicatedGpu}
                        >
                          {hardwareSpecs.gpuName
                            ? `${hardwareSpecs.gpuVramGb > 0 ? `${hardwareSpecs.gpuVramGb}GB • ` : ''}${hardwareSpecs.gpuName}`
                            : tn.integratedNa}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-400">{tn.cpuBenchmarkLabel}</span>
                        <span className="font-mono font-medium text-cyan-300">
                          {hardwareSpecs.measuredCpuGflops.toFixed(1)} GFLOPS
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-400">{tn.nodeComputeLabel}</span>
                        <span className="font-mono font-medium text-emerald-300">
                          ~{hardwareSpecs.estimatedTotalTflops.toFixed(2)} TFLOPS
                        </span>
                      </div>
                    </div>
                  )}

                  {nodeId && (
                    <p
                      className="mt-3 truncate border-t border-slate-800/80 pt-2 font-mono text-[10px] text-slate-500"
                      title={nodeId}
                    >
                      ID: {nodeId}
                    </p>
                  )}
                </div>

                {/* Alias Anonimo Nodo modificabile */}
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    {t.nodeNameLabel}
                  </label>
                  <input
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder={t.nodeNamePlaceholder}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                </div>

                {/* Tabella riferimento Tiering */}
                <div className="rounded-xl border border-slate-800/90 bg-slate-950/60 p-3 text-[11px] text-slate-400">
                  <p className="mb-1.5 font-semibold text-slate-300">{t.tieringRulesTitle}</p>
                  <div className="grid grid-cols-2 gap-1">
                    <span>• {t.tierS}</span>
                    <span>• {t.tierA}</span>
                    <span>• {t.tierB}</span>
                    <span>• {t.tierC}</span>
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3.5">
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {isSaving ? t.saving : t.save}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
};

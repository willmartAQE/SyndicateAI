import React, { useEffect, useState } from 'react';
import {
  Award,
  BookOpen,
  Cpu,
  Download,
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
  Wand2,
  X,
} from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import { useAppStore } from '../store/useAppStore';
import { Language, NodeTier } from '../types';
import { getTierCreditsPerMinute } from '../utils/codeExtractor';
import {
  buildModelAvailabilityOptions,
  formatModelOptionLabel,
} from '../utils/modelAvailability';
import { isTaskProfileEnabled, TASK_PROFILE_FLAG_KEY } from '../utils/taskProfile';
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
    isInstallingEngine,
    engineInstallProgress,
    engineInstallError,
    installAndActivateRecommendedEngine,
    pickAndLaunchGguf,
    lanPeers,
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
  const [customPullModel, setCustomPullModel] = useState('');
  const [draftLang, setDraftLang] = useState<Language>(language);
  const [isSaving, setIsSaving] = useState(false);
  const [taskProfileEnabled, setTaskProfileEnabled] = useState(false);

  // Sincronizza i campi quando la modale viene aperta
  useEffect(() => {
    if (isSettingsOpen) {
      setDraftName(nodeName);
      setDraftServerUrl(serverUrl);
      setDraftOllamaUrl(ollamaUrl);
      setDraftEngineApiKey(engineApiKey);
      setDraftModel(selectedModel);
      setDraftLang(language);
      setTaskProfileEnabled(isTaskProfileEnabled());
      void refreshLeaderboard();
    }
  }, [isSettingsOpen, nodeName, serverUrl, ollamaUrl, engineApiKey, selectedModel, language, refreshLeaderboard]);

  const handleToggleTaskProfile = () => {
    const next = !taskProfileEnabled;
    setTaskProfileEnabled(next);
    try {
      if (next) {
        localStorage.setItem(TASK_PROFILE_FLAG_KEY, '1');
      } else {
        localStorage.removeItem(TASK_PROFILE_FLAG_KEY);
      }
    } catch {
      // localStorage può essere indisponibile in ambienti non-browser: ignora.
    }
  };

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
    <Dialog open onOpenChange={(open) => { if (!open) setSettingsOpen(false); }}>
      <DialogContent
        className={`max-h-[90vh] w-full bg-slate-900 transition-all ${
          activeTab === 'tutorial'
            ? 'max-w-3xl'
            : activeTab === 'training'
              ? 'max-w-2xl'
              : 'max-w-lg'
        }`}
      >
        {/* Header modale */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-800 bg-slate-950 text-cyan-400">
              <Settings className="h-4 w-4" />
            </div>
            <div>
              <DialogTitle>{t.title}</DialogTitle>
              <DialogDescription>{t.subtitle}</DialogDescription>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setSettingsOpen(false)}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Tab switcher shadcn/Radix */}
        <Tabs
          value={activeTab}
          onValueChange={(val) => setActiveTab(val as 'general' | 'profile' | 'training' | 'tutorial')}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="w-full justify-start">
            <TabsTrigger value="general">
              <Settings className="h-3.5 w-3.5" />
              {t.tabGeneral}
            </TabsTrigger>
            <TabsTrigger value="profile">
              <User className="h-3.5 w-3.5" />
              {t.tabProfile}
            </TabsTrigger>
            <TabsTrigger value="training">
              <Flame className="h-3.5 w-3.5" />
              {t.tabTraining}
            </TabsTrigger>
            <TabsTrigger value="tutorial">
              <BookOpen className="h-3.5 w-3.5" />
              {t.tabTutorial}
            </TabsTrigger>
          </TabsList>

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

                {/* Toggle Motore Task Adattivo (Task Profile) */}
                <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                  <div>
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                      <Wand2 className="h-3.5 w-3.5 text-cyan-400" />
                      {language === 'en' ? 'Adaptive Task Engine' : 'Motore Task Adattivo'}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {language === 'en'
                        ? 'The agent plans any deliverable itself (book, website, spreadsheet…) and declares the right environment instead of guessing per type.'
                        : "L'agente progetta da sé qualsiasi deliverable (libro, sito, foglio di calcolo…) e dichiara l'ambiente giusto invece di indovinare per tipo."}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={taskProfileEnabled}
                    onClick={handleToggleTaskProfile}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${
                      taskProfileEnabled ? 'bg-cyan-500' : 'bg-slate-700'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
                        taskProfileEnabled ? 'translate-x-5' : 'translate-x-0'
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
                    type="text"
                    value={draftServerUrl}
                    onChange={(e) => setDraftServerUrl(e.target.value)}
                    placeholder="https://synd-ai-wm-01.fly.dev, http://192.168.1.50:3001"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  <p className="mt-1 text-[10px] text-slate-500">
                    {language === 'en'
                      ? 'Tip: separate multiple coordinator URLs with commas for automatic failover.'
                      : 'Suggerimento: puoi separare più URL di backup con virgole per il failover automatico.'}
                  </p>
                </div>

                {/* URL & Modello Ollama / LocalAI */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
                        <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                        {t.ollamaUrlLabel}
                      </label>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setDraftOllamaUrl('http://localhost:11434')}
                          className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300"
                        >
                          Ollama
                        </button>
                        <button
                          type="button"
                          onClick={() => setDraftOllamaUrl('http://127.0.0.1:8080')}
                          className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300"
                        >
                          LocalAI
                        </button>
                        <button
                          type="button"
                          onClick={() => setDraftOllamaUrl('http://127.0.0.1:8000')}
                          title="Colibri / vLLM / SGLang (:8000)"
                          className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300"
                        >
                          Colibri/vLLM
                        </button>
                        <button
                          type="button"
                          onClick={() => setDraftOllamaUrl('http://127.0.0.1:11435')}
                          className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-emerald-500/60 hover:text-emerald-300"
                        >
                          llama.cpp
                        </button>
                      </div>
                    </div>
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
                    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-300">
                      <Download className="h-3.5 w-3.5 text-cyan-400" />
                      {language === 'en'
                        ? 'Pull Ollama Tag or Hugging Face GGUF URI'
                        : 'Scarica modello Ollama o URI Hugging Face GGUF'}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={customPullModel}
                        onChange={(e) => setCustomPullModel(e.target.value)}
                        placeholder="hf.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M"
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isInstallingEngine || !customPullModel.trim()}
                        onClick={() => void installAndActivateRecommendedEngine(customPullModel)}
                        title={
                          language === 'en'
                            ? 'Download into Ollama (supports Ollama tags and hf.co/...)'
                            : 'Scarica in Ollama (supporta tag Ollama e link Hugging Face)'
                        }
                        className="shrink-0 text-xs"
                      >
                        <Download className="mr-1.5 h-3.5 w-3.5" />
                        {isInstallingEngine
                          ? `${Math.round(engineInstallProgress?.percent || 0)}%`
                          : language === 'en'
                            ? 'Ollama Pull'
                            : 'Ollama'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isInstallingEngine}
                        onClick={() => void pickAndLaunchGguf(customPullModel.trim() || undefined)}
                        title={
                          language === 'en'
                            ? 'Run any local .gguf or Hugging Face GGUF directly via free llama-server (no Ollama required)'
                            : 'Avvia un file .gguf locale o URL Hugging Face tramite llama-server gratuito (senza Ollama)'
                        }
                        className="shrink-0 border-emerald-500/40 text-xs text-emerald-300 hover:border-emerald-400 hover:bg-emerald-500/10"
                      >
                        <Cpu className="mr-1.5 h-3.5 w-3.5" />
                        {language === 'en' ? 'Run .gguf' : 'Avvia .gguf'}
                      </Button>
                    </div>
                    <p className="mt-1 text-[10px] text-slate-500">
                      {language === 'en'
                        ? 'Leave input empty and click "Run .gguf" to pick a local .gguf file via free llama.cpp runtime.'
                        : 'Lascia il campo vuoto e clicca "Avvia .gguf" per selezionare un file .gguf locale con llama.cpp gratuito.'}
                    </p>
                    {engineInstallError && (
                      <p className="mt-1 text-[11px] text-rose-400">{engineInstallError}</p>
                    )}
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
                      {typeof hardwareSpecs.measuredRamBwGbs === 'number' &&
                        hardwareSpecs.measuredRamBwGbs > 0 && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-400">
                              {language === 'en' ? 'RAM Bandwidth' : 'Banda RAM'}
                            </span>
                            <span className="font-mono font-medium text-sky-300">
                              ~{hardwareSpecs.measuredRamBwGbs.toFixed(1)} GB/s
                            </span>
                          </div>
                        )}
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

                {/* Peer LAN Zero-Config (UDP multicast/broadcast) */}
                <div className="rounded-xl border border-slate-800/90 bg-slate-950/60 p-3 text-[11px] text-slate-400">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="font-semibold text-slate-300">
                      {language === 'en' ? 'Zero-Config LAN Peers (UDP 47891)' : 'Peer LAN Zero-Config (UDP 47891)'}
                    </span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                      {lanPeers.length}
                    </span>
                  </div>
                  {lanPeers.length === 0 ? (
                    <p className="text-[10px] text-slate-500">
                      {language === 'en'
                        ? 'No peers detected on the local network yet (works offline without central servers).'
                        : 'Nessun peer rilevato sulla rete locale (funziona offline senza server centrali).'}
                    </p>
                  ) : (
                    <div className="space-y-1">
                      {lanPeers.slice(0, 6).map((peer) => (
                        <div
                          key={peer.nodeId}
                          className="flex items-center justify-between rounded bg-slate-900/80 px-2 py-1 text-[10px]"
                        >
                          <span className="truncate font-medium text-slate-200">
                            {peer.alias} ({peer.ip})
                          </span>
                          <span className="shrink-0 font-mono text-emerald-300">
                            {peer.tier} • {peer.engineBackend}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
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

          <div className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3">
            <Button
              type="button"
              variant="outline"
              size="default"
              onClick={() => setSettingsOpen(false)}
            >
              {t.cancel}
            </Button>
            <Button
              type="submit"
              variant="default"
              size="default"
              disabled={isSaving}
            >
              <Save className="h-3.5 w-3.5" />
              {isSaving ? t.saving : t.save}
            </Button>
          </div>
        </form>
        )}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
};

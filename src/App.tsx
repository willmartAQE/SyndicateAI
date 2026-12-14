import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bug,
  Cpu,
  Download,
  ExternalLink,
  Globe,
  Heart,
  Power,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { AgentWorkspace } from './components/agent/AgentWorkspace';
import { DebugConsoleModal } from './components/DebugConsoleModal';
import { DonateModal } from './components/DonateModal';
import { EngineRecommendationCard } from './components/EngineRecommendationCard';
import { NetworkPanel } from './components/NetworkPanel';
import { SettingsModal } from './components/SettingsModal';
import { SplashScreen } from './components/SplashScreen';
import { TRANSLATIONS } from './i18n/translations';
import { syndNetworkClient } from './services/syndNetworkClient';
import {
  checkAppUpdate,
  openExternalUrl,
  subscribeTauriEvents,
  triggerAppUpdate,
  UpdateCheckResult,
} from './services/tauriBridge';
import { applyThemeToDocument, useAppStore } from './store/useAppStore';
import { recordDebugLog, subscribeDebugLogs } from './utils/debugLogger';

export const App: React.FC = () => {
  const {
    language,
    theme,
    ollamaStatus,
    ollamaInstallProgress,
    ollamaUrl,
    engineApiKey,
    models,
    isCheckingOllama,
    serverUrl,
    nodeId,
    authToken,
    isSharing,
    isTogglingShare,
    credits,
    tier,
    hardwareSpecs,
    setLanguage,
    initializeApp,
    refreshOllama,
    bootstrapOllama,
    refreshLeaderboard,
    appendStreamToken,
    applyHeartbeatPayload,
    applyLiveNetworkUpdate,
    applyActiveJobsSnapshot,
    upsertRequesterActiveJob,
    incrementRequesterActiveJobChunk,
    removeRequesterActiveJob,
    setActiveWorkerJobs,
    setNetworkError,
    recoverSharingAuth,
    toggleSharingMode,
    setSettingsOpen,
    toggleDebugOpen,
    engineRecommendation,
    applyEngineInstallProgress,
    applyOllamaInstallProgress,
    allowRemoteTraining,
    trainerEnv,
    isTrainingLora,
    refreshTrainerEnvironment,
  } = useAppStore();

  const [showSplash, setShowSplash] = useState(true);
  const handleSplashComplete = useCallback(() => setShowSplash(false), []);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [isUpdatingApp, setIsUpdatingApp] = useState(false);
  const [debugErrorCount, setDebugErrorCount] = useState(0);
  const [isDonateOpen, setIsDonateOpen] = useState(false);
  const [activeMainView, setActiveMainView] = useState<'workspace' | 'network'>('workspace');

  const switchMainView = (nextView: 'workspace' | 'network') => {
    setActiveMainView(nextView);
    if (nextView === 'workspace') {
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }
  };
  const [showEngineAdvisorModal, setShowEngineAdvisorModal] = useState(() => {
    try {
      return localStorage.getItem('synd_ai_engine_onboarded_v1') !== '1';
    } catch {
      return true;
    }
  });
  const t = TRANSLATIONS[language];

  const dismissEngineAdvisor = () => {
    try {
      localStorage.setItem('synd_ai_engine_onboarded_v1', '1');
    } catch {
      // Ignora errori storage
    }
    setShowEngineAdvisorModal(false);
  };

  // Controlla periodicamente nuovi aggiornamenti su GitHub (3s dopo avvio, poi ogni 15 minuti)
  useEffect(() => {
    let cancelled = false;
    const runCheck = async () => {
      const result = await checkAppUpdate();
      if (!cancelled && result) {
        setUpdateInfo(result);
      }
    };

    const initialTimer = window.setTimeout(() => {
      void runCheck();
    }, 3000);
    const intervalTimer = window.setInterval(() => {
      void runCheck();
    }, 15 * 60 * 1000);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalTimer);
    };
  }, []);

  const handleApplyUpdate = async () => {
    if (isUpdatingApp || !updateInfo) return;
    if (!updateInfo.canAutoUpdate) {
      const targetUrl =
        updateInfo.releaseUrl || 'https://github.com/willmartAQE/SyndicateAI/releases/latest';
      await openExternalUrl(targetUrl).catch((err) => {
        setNetworkError(err instanceof Error ? err.message : String(err));
      });
      return;
    }
    setIsUpdatingApp(true);
    try {
      if (isSharing) {
        await toggleSharingMode(false).catch(() => {});
      }
      await triggerAppUpdate();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : 'Impossibile avviare aggiornamento automatico.';
      setNetworkError(msg);
      setIsUpdatingApp(false);
    }
  };

  const didInitRef = useRef(false);

  // Inizializzazione app e registrazione listener eventi Tauri al mount
  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  useEffect(() => {
    const unlistenPromise = subscribeTauriEvents({
      onOllamaChunk: (payload) => {
        if (payload.token) {
          appendStreamToken(payload.token);
        }
      },
      onOllamaError: (msg) => {
        console.warn('[Ollama Error]', msg);
      },
      onHeartbeat: (payload) => {
        applyHeartbeatPayload(payload);
      },
      onSyndError: (msg) => {
        setNetworkError(msg);
      },
      onAuthExpired: () => {
        recordDebugLog({
          level: 'warn',
          source: 'Auth/Heartbeat',
          message: 'Session token expired (401); triggering automatic re-registration.',
        });
        void recoverSharingAuth();
      },
      onWorkerChunk: (payload) => {
        syndNetworkClient.forwardWorkerChunk(payload);
      },
      onEngineInstallProgress: (payload) => {
        applyEngineInstallProgress(payload);
      },
      onOllamaInstallProgress: (payload) => {
        applyOllamaInstallProgress(payload);
      },
    });

    if (!didInitRef.current) {
      didInitRef.current = true;
      void initializeApp();
    }

    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [
    initializeApp,
    appendStreamToken,
    applyHeartbeatPayload,
    setNetworkError,
    recoverSharingAuth,
    applyEngineInstallProgress,
    applyOllamaInstallProgress,
  ]);

  // Connessione WebSocket persistente per Task Routing distribuito, worker jobs e leaderboard live
  useEffect(() => {
    const disconnect = syndNetworkClient.connect(serverUrl, {
      onNetworkUpdate: ({
        stats,
        leaderboard,
        networkModels,
        recentSettlements,
        activeJobs,
      }) => {
        applyLiveNetworkUpdate(
          stats,
          leaderboard,
          networkModels,
          recentSettlements,
          activeJobs
        );
      },
      onActiveJobsUpdate: ({ activeRemoteJobs, activeJobs }) => {
        applyActiveJobsSnapshot(activeJobs, activeRemoteJobs);
      },
      onRequesterJobStarted: (job) => {
        upsertRequesterActiveJob(job);
      },
      onRequesterJobChunk: (jobId, chunkChars) => {
        incrementRequesterActiveJobChunk(jobId, chunkChars);
      },
      onRequesterJobEnded: (jobId) => {
        removeRequesterActiveJob(jobId);
      },
      onWorkerJobsCountChange: (count) => {
        setActiveWorkerJobs(count);
      },
      onWorkerJobSettled: () => {
        void refreshLeaderboard();
      },
    });

    // Aggiornamento periodico di fallback ogni 10 secondi e sync silenziosa modelli Ollama ogni 30s
    const pollTimer = window.setInterval(() => {
      void refreshLeaderboard();
    }, 10000);
    const ollamaSyncTimer = window.setInterval(() => {
      void refreshOllama(true);
    }, 30000);

    return () => {
      window.clearInterval(pollTimer);
      window.clearInterval(ollamaSyncTimer);
      disconnect();
    };
  }, [
    serverUrl,
    applyLiveNetworkUpdate,
    applyActiveJobsSnapshot,
    upsertRequesterActiveJob,
    incrementRequesterActiveJobChunk,
    removeRequesterActiveJob,
    setActiveWorkerJobs,
    refreshLeaderboard,
    refreshOllama,
  ]);

  // Annuncia in tempo reale al coordinatore i modelli locali e la capacità training quando il nodo è in Sharing Mode
  useEffect(() => {
    void refreshTrainerEnvironment();
  }, [refreshTrainerEnvironment]);

  useEffect(() => {
    const gpuCount = hardwareSpecs?.gpuCount ?? 1;
    const backend =
      ollamaStatus.backend === 'openai' ? 'vllm' : ollamaStatus.backend || 'ollama';
    syndNetworkClient.updateWorkerCapabilities({
      nodeId,
      authToken,
      isSharing,
      ollamaRunning: ollamaStatus.running,
      ollamaUrl,
      engineApiKey,
      workerBackend: backend,
      gpuCount,
      maxConcurrentJobs:
        backend !== 'ollama' && (gpuCount > 1 || (hardwareSpecs?.gpuVramGb || 0) >= 24)
          ? Math.min(16, Math.max(4, gpuCount * 3))
          : gpuCount > 1
            ? 4
            : 3,
      trainingCapable: Boolean(trainerEnv?.readyForLora),
      trainingBackends: trainerEnv?.trainingBackends ?? [],
      trainingVramGb: trainerEnv?.gpuVramGb || hardwareSpecs?.gpuVramGb || 0,
      allowRemoteTraining,
      localTrainingActive: isTrainingLora,
      models: models.map((m) => m.name),
    });
  }, [
    nodeId,
    authToken,
    isSharing,
    ollamaStatus.running,
    ollamaStatus.backend,
    ollamaUrl,
    engineApiKey,
    hardwareSpecs,
    trainerEnv,
    allowRemoteTraining,
    isTrainingLora,
    models,
  ]);

  // Scorciatoia globale Cmd+Shift+D (macOS) / Ctrl+Shift+D per aprire/chiudere la finestra Debug
  useEffect(() => {
    const handleGlobalShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.code === 'KeyD' || e.key.toLowerCase() === 'd')) {
        e.preventDefault();
        e.stopPropagation();
        toggleDebugOpen();
      }
    };
    window.addEventListener('keydown', handleGlobalShortcut, true);
    return () => window.removeEventListener('keydown', handleGlobalShortcut, true);
  }, [toggleDebugOpen]);

  // Traccia il conteggio degli errori live per mostrare il badge sul pulsante Debug in header
  useEffect(() => {
    return subscribeDebugLogs((entries) => {
      setDebugErrorCount(entries.filter((e) => e.level === 'error').length);
    });
  }, []);

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      {/* Splash Screen iniziale con logo Syndicate AI centrato per ~5 secondi */}
      {showSplash && (
        <SplashScreen durationMs={5000} onComplete={handleSplashComplete} />
      )}

      {/* Barra superiore dell'applicazione */}
      <header className="grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-slate-800/80 bg-slate-950/90 px-4">
        <div className="flex items-center gap-2.5 justify-self-start">
          <img
            src="/logo.png"
            alt="Syndicate AI"
            className="h-8 w-8 rounded-lg object-contain drop-shadow-[0_0_8px_rgba(139,92,246,0.35)]"
          />
          <div className="flex items-baseline gap-2">
            <h1 className="text-sm font-bold tracking-tight text-white">
              Syndicate AI
            </h1>
            <span className="rounded bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-300 ring-1 ring-cyan-500/25">
              v{__APP_VERSION__}
            </span>
            <span className="hidden rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400 md:inline">
              {t.header.subtitle}
            </span>
          </div>
        </div>

        {/* Bottone centrale Donate + Sharing rapido + alert aggiornamento */}
        <div className="justify-self-center flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIsDonateOpen(true)}
            title={t.header.donateTooltip}
            className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-3 py-1 text-xs font-semibold text-rose-200 transition hover:border-rose-400/70 hover:bg-rose-500/20 hover:text-white"
          >
            <Heart className="h-3 w-3 fill-rose-400/30 text-rose-400" />
            <span>{t.header.donateBtn}</span>
          </button>

          <button
            type="button"
            disabled={isTogglingShare}
            onClick={() => void toggleSharingMode()}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition disabled:opacity-60 ${
              isSharing
                ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.22)] hover:bg-emerald-500/30'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-200'
            }`}
          >
            <Power className="h-3 w-3" />
            <span>{isSharing ? t.agent.headerShareOn : t.agent.headerShareOff}</span>
          </button>

          {updateInfo?.updateAvailable && (
            <button
              type="button"
              disabled={isUpdatingApp}
              onClick={() => void handleApplyUpdate()}
              title={
                updateInfo.canAutoUpdate
                  ? t.header.updateTooltip(
                      updateInfo.localCommit
                        ? `v${updateInfo.localVersion || __APP_VERSION__} (${updateInfo.localCommit})`
                        : `v${updateInfo.localVersion || __APP_VERSION__}`,
                      updateInfo.remoteCommit
                        ? `${updateInfo.remoteVersion ? `v${updateInfo.remoteVersion} ` : ''}(${updateInfo.remoteCommit})`
                        : updateInfo.remoteVersion
                          ? `v${updateInfo.remoteVersion} (GitHub Release)`
                          : 'latest'
                    )
                  : t.header.downloadUpdateTooltip(
                      `v${updateInfo.localVersion || __APP_VERSION__}`,
                      updateInfo.remoteVersion ? `v${updateInfo.remoteVersion}` : 'latest'
                    )
              }
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/60 bg-amber-500/20 px-3 py-1 text-xs font-semibold text-amber-200 shadow-[0_0_18px_rgba(245,158,11,0.28)] transition hover:border-amber-300 hover:bg-amber-500/30 hover:text-white disabled:cursor-wait disabled:opacity-75"
            >
              {isUpdatingApp ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-200" />
              ) : (
                <Download className="h-3.5 w-3.5 animate-bounce text-amber-300" />
              )}
              <span>
                {isUpdatingApp
                  ? t.header.updatingNow
                  : updateInfo.remoteVersion &&
                      updateInfo.remoteVersion !== updateInfo.localVersion
                    ? t.header.updateAvailableVersion(updateInfo.remoteVersion)
                    : t.header.updateAvailable}
              </span>
            </button>
          )}
        </div>

        {/* Indicatori di stato rapidi + switch lingua IT/EN */}
        <div className="flex items-center gap-2 justify-self-end">
          <div
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              ollamaStatus.running
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                ollamaStatus.running ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            {ollamaStatus.running
              ? `Ollama ${ollamaStatus.version ? `v${ollamaStatus.version}` : t.header.ollamaActive}`
              : t.header.ollamaOffline}
            {ollamaStatus.running && ollamaStatus.cpuOffloadActive && (
              <span
                title={
                  (hardwareSpecs?.gpuVramGb || 0) < 4 &&
                  !(ollamaStatus.loadedModels || []).some((m) => m.vramPercent > 0)
                    ? language === 'en'
                      ? 'Ollama /api/ps is running models on CPU (no compatible GPU VRAM acceleration).'
                      : 'Ollama /api/ps sta eseguendo il modello su CPU (nessuna GPU accelerabile rilevata).'
                    : language === 'en'
                      ? 'Ollama /api/ps reports a loaded model spilling to CPU (<90% in VRAM). Consider a smaller 3B/4B model or Q8 KV cache.'
                      : 'Ollama /api/ps rileva un modello che sfora dalla VRAM verso la CPU (<90% in GPU). Consigliato modello 3B/4B o KV cache Q8.'
                }
                className={`rounded px-1 py-0.5 font-mono text-[9px] font-semibold ${
                  (hardwareSpecs?.gpuVramGb || 0) < 4 &&
                  !(ollamaStatus.loadedModels || []).some((m) => m.vramPercent > 0)
                    ? 'bg-slate-700/70 text-slate-300'
                    : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                {(hardwareSpecs?.gpuVramGb || 0) < 4 &&
                !(ollamaStatus.loadedModels || []).some((m) => m.vramPercent > 0)
                  ? 'CPU Only'
                  : 'CPU Offload'}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() =>
              switchMainView(activeMainView === 'network' ? 'workspace' : 'network')
            }
            title={t.header.networkTabTooltip}
            aria-pressed={activeMainView === 'network'}
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] transition ${
              activeMainView === 'network'
                ? 'border-cyan-400/70 bg-cyan-500/15 shadow-[0_0_14px_rgba(34,211,238,0.2)]'
                : 'border-slate-800 bg-slate-900 hover:border-cyan-500/45 hover:bg-slate-800/90'
            }`}
          >
            <Cpu className="h-3.5 w-3.5 text-cyan-400" />
            <span className="font-semibold text-slate-200">Tier {tier}</span>
            <span className="text-slate-600">|</span>
            <span className="font-mono font-semibold text-emerald-300">
              {credits.toFixed(4)} SYND
            </span>
            {isSharing && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
            )}
          </button>

          {/* Selettore rapido lingua IT / EN */}
          <div
            className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]"
            role="group"
            aria-label="Language switcher"
          >
            <Globe className="mx-1.5 h-3.5 w-3.5 text-slate-400" />
            <button
              type="button"
              onClick={() => setLanguage('it')}
              className={`rounded-md px-2 py-0.5 font-semibold transition ${
                language === 'it'
                  ? 'bg-cyan-500 text-slate-950'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              IT
            </button>
            <button
              type="button"
              onClick={() => setLanguage('en')}
              className={`rounded-md px-2 py-0.5 font-semibold transition ${
                language === 'en'
                  ? 'bg-cyan-500 text-slate-950'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              EN
            </button>
          </div>

          <button
            type="button"
            onClick={toggleDebugOpen}
            title={t.debug.headerTooltip}
            className={`relative inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
              debugErrorCount > 0
                ? 'border-rose-500/45 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <Bug className="h-3.5 w-3.5" />
            {debugErrorCount > 0 && (
              <span className="rounded-full bg-rose-500 px-1.5 text-[9px] font-bold text-white">
                {debugErrorCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white"
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t.header.settings}</span>
          </button>
        </div>
      </header>

      {/* Banner amichevole quando Ollama non e' rilevato in locale */}
      {!ollamaStatus.running && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-100">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              <strong>
                {t.header.bannerNotDetectedPrefix} {ollamaStatus.endpoint}.
              </strong>{' '}
              {t.header.bannerNotDetectedMiddle}{' '}
              <code className="rounded bg-slate-900/80 px-1.5 py-0.5 font-mono text-[11px] text-amber-300">
                ollama pull codellama:7b
              </code>{' '}
              {t.header.bannerNotDetectedSuffix}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <a
              href="https://ollama.com/download"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-amber-400"
            >
              {t.header.downloadOllama}
              <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={() => void refreshOllama()}
              disabled={isCheckingOllama}
              className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 bg-slate-900/60 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition hover:bg-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${isCheckingOllama ? 'animate-spin' : ''}`} />
              {t.header.retry}
            </button>
          </div>
        </div>
      )}

      {ollamaInstallProgress && !ollamaStatus.running && (
        <div className="flex items-center gap-3 border-b border-cyan-500/20 bg-cyan-950/30 px-4 py-2 text-xs text-cyan-100">
          <RefreshCw
            className={`h-3.5 w-3.5 shrink-0 ${
              ollamaInstallProgress.stage === 'error' ? '' : 'animate-spin'
            }`}
          />
          <div className="min-w-0 flex-1">
            <p className="truncate">
              {language === 'en' ? 'Ollama setup' : 'Configurazione Ollama'}:{' '}
              {ollamaInstallProgress.stage === 'download'
                ? language === 'en'
                  ? `Downloading ${ollamaInstallProgress.percent}%`
                  : `Download ${ollamaInstallProgress.percent}%`
                : ollamaInstallProgress.stage === 'extract'
                  ? language === 'en'
                    ? 'Extracting application...'
                    : 'Estrazione applicazione...'
                  : ollamaInstallProgress.stage === 'installer'
                    ? language === 'en'
                      ? 'Waiting for the official installer...'
                      : "In attesa dell'installer ufficiale..."
                    : ollamaInstallProgress.stage === 'start'
                      ? language === 'en'
                        ? 'Starting Ollama...'
                        : 'Avvio di Ollama...'
                      : ollamaInstallProgress.stage === 'waiting'
                        ? language === 'en'
                          ? 'Installer finished; check Ollama status.'
                          : "Installer terminato; verifica lo stato di Ollama."
                        : ollamaInstallProgress.stage === 'error'
                          ? language === 'en'
                            ? 'Ollama setup failed.'
                            : 'Configurazione Ollama non riuscita.'
                          : language === 'en'
                            ? 'Preparing official Ollama installer...'
                            : 'Preparazione installer ufficiale Ollama...'}
            </p>
            {ollamaInstallProgress.stage === 'download' && (
              <div
                className="mt-1 h-1 overflow-hidden rounded bg-slate-800"
                role="progressbar"
                aria-valuenow={ollamaInstallProgress.percent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full bg-cyan-400 transition-[width]"
                  style={{ width: `${ollamaInstallProgress.percent}%` }}
                />
              </div>
            )}
          </div>
          {(ollamaInstallProgress.stage === 'error' ||
            ollamaInstallProgress.stage === 'waiting') && (
            <button
              type="button"
              onClick={() =>
                ollamaInstallProgress.stage === 'error'
                  ? void bootstrapOllama()
                  : void refreshOllama()
              }
              className="shrink-0 rounded border border-cyan-400/30 px-2 py-1 font-semibold hover:bg-cyan-400/10"
            >
              {ollamaInstallProgress.stage === 'error'
                ? language === 'en'
                  ? 'Retry'
                  : 'Riprova'
                : language === 'en'
                  ? 'Check'
                  : 'Verifica'}
            </button>
          )}
        </div>
      )}

      {/* Workspace Unificato Agent-First a 3 colonne + Scheda dedicata Rete SYND & Crediti */}
      <div className={activeMainView === 'network' ? 'hidden' : 'flex min-h-0 flex-1 overflow-hidden'}>
        <AgentWorkspace />
      </div>
      {activeMainView === 'network' && (
        <NetworkPanel
          layout="dashboard"
          onBackToWorkspace={() => switchMainView('workspace')}
        />
      )}

      {/* Modale Donate */}
      <DonateModal isOpen={isDonateOpen} onClose={() => setIsDonateOpen(false)} />

      {/* Modale Impostazioni */}
      <SettingsModal />

      {/* Finestra Debug & Console Errori (Cmd+Shift+D) */}
      <DebugConsoleModal />

      {/* Modale Tech-Noir consigliere motore al primo avvio (dopo lo splash) */}
      {!showSplash && showEngineAdvisorModal && engineRecommendation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-md">
          <div className="w-full max-w-xl">
            <EngineRecommendationCard
              variant="modal"
              onDismiss={dismissEngineAdvisor}
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default App;

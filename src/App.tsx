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
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import { SegmentedControl } from './components/ui/segmented-control';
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
      <header className="grid h-10 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-slate-800/90 bg-[#060911] px-3">
        <div className="flex items-center gap-2 justify-self-start">
          <img
            src="/logo.png"
            alt="Syndicate AI"
            className="h-6 w-6 rounded object-contain"
          />
          <div className="flex items-center gap-2">
            <h1 className="text-xs font-semibold tracking-tight text-slate-100">
              Syndicate AI
            </h1>
            <Badge variant="accent" className="font-mono">
              v{__APP_VERSION__}
            </Badge>
            <span className="hidden text-[11px] text-slate-500 xl:inline">
              {t.header.subtitle}
            </span>
          </div>
        </div>

        {/* Gruppo centrale sobrio: Donate · Share GPU · Aggiornamento */}
        <div className="justify-self-center flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setIsDonateOpen(true)}
            title={t.header.donateTooltip}
            className="text-slate-300 hover:text-slate-100"
          >
            <Heart className="h-3.5 w-3.5 text-rose-400" />
            <span>{t.header.donateBtn}</span>
          </Button>

          <Button
            type="button"
            variant={isSharing ? 'success' : 'secondary'}
            size="sm"
            disabled={isTogglingShare}
            onClick={() => void toggleSharingMode()}
          >
            <Power className="h-3 w-3" />
            <span>{isSharing ? t.agent.headerShareOn : t.agent.headerShareOff}</span>
          </Button>

          {updateInfo?.updateAvailable && (
            <Button
              type="button"
              variant="warning"
              size="sm"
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
            >
              {isUpdatingApp ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>
                {isUpdatingApp
                  ? t.header.updatingNow
                  : updateInfo.remoteVersion &&
                      updateInfo.remoteVersion !== updateInfo.localVersion
                    ? t.header.updateAvailableVersion(updateInfo.remoteVersion)
                    : t.header.updateAvailable}
              </span>
            </Button>
          )}
        </div>

        {/* Indicatori di stato + Network + Lingua + Debug + Settings */}
        <div className="flex items-center gap-1.5 justify-self-end">
          <div className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900 px-2 text-[11px] font-medium text-slate-300">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                ollamaStatus.running ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            <span>
              {ollamaStatus.running
                ? `Ollama ${ollamaStatus.version ? `v${ollamaStatus.version}` : t.header.ollamaActive}`
                : t.header.ollamaOffline}
            </span>
            {ollamaStatus.running && ollamaStatus.cpuOffloadActive && (
              <Badge
                variant={
                  (hardwareSpecs?.gpuVramGb || 0) < 4 &&
                  !(ollamaStatus.loadedModels || []).some((m) => m.vramPercent > 0)
                    ? 'muted'
                    : 'warning'
                }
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
                className="font-mono text-[9px]"
              >
                {(hardwareSpecs?.gpuVramGb || 0) < 4 &&
                !(ollamaStatus.loadedModels || []).some((m) => m.vramPercent > 0)
                  ? 'CPU'
                  : 'Offload'}
              </Badge>
            )}
          </div>

          <Button
            type="button"
            variant={activeMainView === 'network' ? 'outline' : 'secondary'}
            size="sm"
            onClick={() =>
              switchMainView(activeMainView === 'network' ? 'workspace' : 'network')
            }
            title={t.header.networkTabTooltip}
            aria-pressed={activeMainView === 'network'}
            className={
              activeMainView === 'network'
                ? 'border-cyan-500/70 bg-cyan-500/10 text-cyan-200'
                : ''
            }
          >
            <Cpu className="h-3.5 w-3.5 text-cyan-400" />
            <span className="font-medium text-slate-200">T{tier}</span>
            <span className="text-slate-600">·</span>
            <span className="font-mono tabular-nums text-slate-300">
              {credits.toFixed(2)} SYND
            </span>
          </Button>

          <div className="flex items-center gap-1">
            <Globe className="hidden h-3 w-3 text-slate-500 sm:block" />
            <SegmentedControl
              value={language}
              onChange={(lang) => setLanguage(lang)}
              options={[
                { value: 'it', label: 'IT' },
                { value: 'en', label: 'EN' },
              ]}
            />
          </div>

          <Button
            type="button"
            variant={debugErrorCount > 0 ? 'destructive' : 'ghost'}
            size={debugErrorCount > 0 ? 'sm' : 'icon'}
            onClick={toggleDebugOpen}
            title={t.debug.headerTooltip}
          >
            <Bug className="h-3.5 w-3.5" />
            {debugErrorCount > 0 && (
              <span className="font-mono text-[10px] font-semibold tabular-nums">
                {debugErrorCount}
              </span>
            )}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setSettingsOpen(true)}
            title={t.header.settings}
          >
            <Settings className="h-3.5 w-3.5" />
          </Button>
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

      {/* Modale consigliere motore al primo avvio (dopo lo splash) */}
      {!showSplash && showEngineAdvisorModal && engineRecommendation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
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

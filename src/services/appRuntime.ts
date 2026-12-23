// Runtime dell'orchestrazione lato host (Fase 2, affondi 2.6/2.7).
//
// Gli "effetti di vita" dell'app vivono **nell'extension host** (spec §4): la
// webview è solo view e non esegue I/O. Questo modulo è la **sorgente unica** di
// ciò che prima erano gli `useEffect` di `App.tsx`, e cabla:
//   - la sottoscrizione degli eventi push del core → azioni dello store;
//   - il canale di rete live (WebSocket: Task Routing/worker/leaderboard) e, dove
//     il runtime non espone `WebSocket`, il polling di fallback del coordinatore;
//   - la sync silenziosa della lista modelli Ollama (RPC);
//   - l'annuncio delle capabilities del nodo (modelli/GPU/training);
//   - l'avvio del probe ambiente trainer e l'inizializzazione dell'app.
//
// Lo stesso modulo gira invariato nel renderer Tauri (dove l'host è l'app) e
// nell'extension host (dove l'host è Node): entrambe le shell chiamano
// `startAppRuntime()`, la webview **no**.
//
// Il canale WebSocket è host-safe (affondo 2.7): attivo dove `WebSocket` esiste
// (renderer Tauri/browser, Node >= 22); nell'extension host Node < 22 si ricade
// sul polling HTTP/RPC di fallback.

import { useAppStore } from '../store/useAppStore';
import { subscribeTauriEvents } from './tauriBridge';
import { syndNetworkClient } from './syndNetworkClient';
import { partitionFastAndOffloadModels } from '../utils/modelAvailability';
import { buildCapabilityEnvelope } from '../utils/nodeCapability';
import { getWebSocketCtor } from '../utils/runtimeEnv';

/** Polling di fallback del coordinatore (crediti/leaderboard). */
const LEADERBOARD_POLL_MS = 10_000;
/** Sync silenziosa della lista modelli Ollama. */
const OLLAMA_SYNC_POLL_MS = 30_000;

/** Annuncia al coordinatore le capabilities del nodo (modelli, GPU, training). */
function announceWorkerCapabilities(): void {
  const state = useAppStore.getState();
  const gpuCount = state.hardwareSpecs?.gpuCount ?? 1;
  const gpuVramGb = state.hardwareSpecs?.gpuVramGb || 0;
  const ramGb = state.hardwareSpecs?.ramGb || 0;
  const backend =
    state.ollamaStatus.backend === 'openai' ? 'vllm' : state.ollamaStatus.backend || 'ollama';
  const modelNames = state.models.map((m) => m.name);
  const envelope = buildCapabilityEnvelope({ gpuVramGb, ramGb });
  const { offloadModels } = partitionFastAndOffloadModels({
    installedModels: modelNames,
    gpuVramGb,
    ramGb,
  });
  syndNetworkClient.updateWorkerCapabilities({
    nodeId: state.nodeId,
    authToken: state.authToken,
    isSharing: state.isSharing,
    ollamaRunning: state.ollamaStatus.running,
    ollamaUrl: state.ollamaUrl,
    engineApiKey: state.engineApiKey,
    workerBackend: backend,
    gpuCount,
    maxConcurrentJobs:
      backend !== 'ollama' && (gpuCount > 1 || gpuVramGb >= 24)
        ? Math.min(16, Math.max(4, gpuCount * 3))
        : gpuCount > 1
          ? 4
          : 3,
    trainingCapable: Boolean(state.trainerEnv?.readyForLora),
    trainingBackends: state.trainerEnv?.trainingBackends ?? [],
    trainingVramGb: state.trainerEnv?.gpuVramGb || gpuVramGb,
    allowRemoteTraining: state.allowRemoteTraining,
    localTrainingActive: state.isTrainingLora,
    models: modelNames,
    offloadModels,
    maxParamsFast: envelope.maxParamsFast,
    maxParamsUsable: envelope.maxParamsUsable,
  });
}

/**
 * Cabla il runtime dell'orchestrazione e ritorna una funzione di arresto che
 * rimuove sottoscrizioni e timer. Va invocato **una sola volta** per processo
 * (nell'host all'attivazione, nel renderer Tauri al mount), mai nella webview.
 */
export function startAppRuntime(): () => void {
  // Eventi push del core → azioni dello store (stessa mappa dell'odierno
  // `subscribeTauriEvents` di App.tsx, ora autoritativa nell'host).
  const unlistenPromise = subscribeTauriEvents({
    onOllamaChunk: (payload) => {
      if (payload.token) {
        useAppStore.getState().appendStreamToken(payload.token);
      }
    },
    onOllamaError: (msg) => {
      console.warn('[Ollama Error]', msg);
    },
    onHeartbeat: (payload) => {
      useAppStore.getState().applyHeartbeatPayload(payload);
    },
    onSyndError: (msg) => {
      useAppStore.getState().setNetworkError(msg);
    },
    onAuthExpired: () => {
      void useAppStore.getState().recoverSharingAuth().catch(() => {});
    },
    onWorkerChunk: (payload) => {
      syndNetworkClient.forwardWorkerChunk(payload);
    },
    onEngineInstallProgress: (payload) => {
      useAppStore.getState().applyEngineInstallProgress(payload);
    },
    onOllamaInstallProgress: (payload) => {
      useAppStore.getState().applyOllamaInstallProgress(payload);
    },
  });

  // Canale di rete live (Task Routing/worker/leaderboard) via WebSocket, host-safe:
  // attivo solo dove il runtime espone `WebSocket`. Ci si riconnette quando cambia
  // la `serverUrl` dello store (stessa semantica dei deps dell'odierno useEffect).
  const wsAvailable = Boolean(getWebSocketCtor());
  let disconnectNetwork: () => void = () => {};
  let connectedUrl: string | undefined;
  const connectNetwork = () => {
    const url = useAppStore.getState().serverUrl;
    if (connectedUrl === url) return;
    disconnectNetwork();
    connectedUrl = url;
    disconnectNetwork = syndNetworkClient.connect(url, {
      onNetworkUpdate: ({ stats, leaderboard, networkModels, recentSettlements, activeJobs }) => {
        useAppStore
          .getState()
          .applyLiveNetworkUpdate(stats, leaderboard, networkModels, recentSettlements, activeJobs);
      },
      onActiveJobsUpdate: ({ activeRemoteJobs, activeJobs }) => {
        useAppStore.getState().applyActiveJobsSnapshot(activeJobs, activeRemoteJobs);
      },
      onRequesterJobStarted: (job) => {
        useAppStore.getState().upsertRequesterActiveJob(job);
      },
      onRequesterJobChunk: (jobId, chunkChars) => {
        useAppStore.getState().incrementRequesterActiveJobChunk(jobId, chunkChars);
      },
      onRequesterJobEnded: (jobId) => {
        useAppStore.getState().removeRequesterActiveJob(jobId);
      },
      onWorkerJobsCountChange: (count) => {
        useAppStore.getState().setActiveWorkerJobs(count);
      },
      onWorkerJobSettled: () => {
        void useAppStore.getState().refreshLeaderboard().catch(() => {});
      },
    });
  };
  if (wsAvailable) {
    connectNetwork();
  }

  // Polling di fallback del coordinatore: solo dove il canale live non è disponibile.
  const leaderboardTimer = wsAvailable
    ? undefined
    : setInterval(() => {
        void useAppStore.getState().refreshLeaderboard().catch(() => {});
      }, LEADERBOARD_POLL_MS);
  const ollamaSyncTimer = setInterval(() => {
    void useAppStore.getState().refreshOllama(true).catch(() => {});
  }, OLLAMA_SYNC_POLL_MS);

  // Annuncio capabilities: ricalcolato solo quando cambia un campo rilevante
  // (evita di tempestare il coordinatore a ogni token in streaming).
  const unsubscribeCapabilities = useAppStore.subscribe((state, prev) => {
    if (wsAvailable && state.serverUrl !== prev.serverUrl) {
      connectNetwork();
    }
    if (
      state.nodeId !== prev.nodeId ||
      state.authToken !== prev.authToken ||
      state.isSharing !== prev.isSharing ||
      state.ollamaStatus !== prev.ollamaStatus ||
      state.ollamaUrl !== prev.ollamaUrl ||
      state.engineApiKey !== prev.engineApiKey ||
      state.hardwareSpecs !== prev.hardwareSpecs ||
      state.trainerEnv !== prev.trainerEnv ||
      state.allowRemoteTraining !== prev.allowRemoteTraining ||
      state.isTrainingLora !== prev.isTrainingLora ||
      state.models !== prev.models
    ) {
      announceWorkerCapabilities();
    }
  });
  announceWorkerCapabilities();

  void useAppStore.getState().refreshTrainerEnvironment().catch(() => {});
  void useAppStore.getState().initializeApp().catch(() => {});

  return () => {
    if (leaderboardTimer !== undefined) {
      clearInterval(leaderboardTimer);
    }
    clearInterval(ollamaSyncTimer);
    disconnectNetwork();
    unsubscribeCapabilities();
    void unlistenPromise.then((unlisten) => unlisten()).catch(() => {});
  };
}

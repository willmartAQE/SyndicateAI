import React from 'react';
import {
  Activity,
  Award,
  Coins,
  Cpu,
  HardDrive,
  Monitor,
  Power,
  RefreshCw,
  Server,
  Share2,
  Trophy,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { NodeTier } from '../types';

const TIER_STYLES: Record<
  NodeTier,
  { badge: string; label: string; description: string }
> = {
  S: {
    badge: 'bg-amber-500/20 text-amber-300 ring-amber-400/50',
    label: 'Tier S • Supernova',
    description: 'RAM >= 64 GB o GPU VRAM >= 24 GB',
  },
  A: {
    badge: 'bg-violet-500/20 text-violet-300 ring-violet-400/50',
    label: 'Tier A • Pro Node',
    description: 'RAM >= 32 GB o GPU VRAM >= 12 GB',
  },
  B: {
    badge: 'bg-cyan-500/20 text-cyan-300 ring-cyan-400/50',
    label: 'Tier B • Standard',
    description: 'RAM >= 16 GB',
  },
  C: {
    badge: 'bg-slate-700/40 text-slate-300 ring-slate-500/40',
    label: 'Tier C • Starter',
    description: 'Configurazione base',
  },
};

export const NetworkPanel: React.FC = () => {
  const {
    hardwareSpecs,
    nodeId,
    nodeName,
    tier,
    credits,
    isSharing,
    isTogglingShare,
    serverConnected,
    leaderboard,
    networkStats,
    lastHeartbeat,
    networkError,
    toggleSharingMode,
    refreshLeaderboard,
  } = useAppStore();

  const tierStyle = TIER_STYLES[tier];

  return (
    <aside className="flex h-full flex-col border-l border-slate-800/80 bg-slate-900/60">
      {/* Header stato rete */}
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
            <Share2 className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Rete P2P & Crediti</h2>
            <p className="text-[11px] text-slate-400">
              {serverConnected ? 'Coordinatore connesso' : 'Coordinatore offline'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void refreshLeaderboard()}
          title="Aggiorna classifica e stato rete"
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {/* Card Crediti P2P in tempo reale */}
        <div className="rounded-xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/10 via-slate-900 to-cyan-500/10 p-4">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-300">
              <Coins className="h-4 w-4" />
              Crediti P2P
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                isSharing
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {isSharing ? (
                <>
                  <Wifi className="h-3 w-3 animate-pulse" />
                  Sharing Attivo
                </>
              ) : (
                <>
                  <WifiOff className="h-3 w-3" />
                  In Pausa
                </>
              )}
            </span>
          </div>

          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold tracking-tight text-white">
              {credits.toFixed(4)}
            </span>
            <span className="text-xs font-medium text-emerald-400">P2P</span>
          </div>

          <p className="mt-1 text-[11px] text-slate-400">
            Tariffa Time-for-Compute: <strong className="text-slate-200">+0.01 / min</strong>
          </p>

          <button
            type="button"
            onClick={() => void toggleSharingMode()}
            disabled={isTogglingShare}
            className={`mt-3 flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition ${
              isSharing
                ? 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/40 hover:bg-rose-500/30'
                : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
            } disabled:opacity-50`}
          >
            <Power className="h-3.5 w-3.5" />
            {isTogglingShare
              ? 'Sincronizzazione...'
              : isSharing
                ? 'Disattiva Sharing Mode'
                : 'Attiva Sharing Mode'}
          </button>

          {lastHeartbeat && isSharing && (
            <p className="mt-2 text-center text-[10px] text-slate-400">
              Ultimo heartbeat: {new Date(lastHeartbeat).toLocaleTimeString('it-IT')}
            </p>
          )}
        </div>

        {/* Eventuale avviso di errore rete */}
        {networkError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
            {networkError}
          </div>
        )}

        {/* Card Tier & Hardware Specs */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <Award className="h-4 w-4 text-cyan-400" />
              Profilo Nodo
            </span>
            <span
              className={`rounded-md px-2 py-0.5 text-xs font-bold ring-1 ${tierStyle.badge}`}
            >
              TIER {tier}
            </span>
          </div>

          <p className="mt-1 text-[11px] font-medium text-slate-300">
            {nodeName || hardwareSpecs?.hostname || 'Rilevamento...'}
          </p>
          <p className="text-[10px] text-slate-500">{tierStyle.description}</p>

          {hardwareSpecs && (
            <div className="mt-3 space-y-1.5 border-t border-slate-800/80 pt-2.5 text-[11px] text-slate-300">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-slate-400">
                  <Cpu className="h-3.5 w-3.5 text-slate-500" />
                  CPU
                </span>
                <span className="truncate text-right font-medium" title={hardwareSpecs.cpuModel}>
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
                  className="max-w-[140px] truncate text-right font-medium"
                  title={hardwareSpecs.gpuName || 'Nessuna GPU dedicata'}
                >
                  {hardwareSpecs.gpuName
                    ? `${hardwareSpecs.gpuVramGb > 0 ? `${hardwareSpecs.gpuVramGb}GB • ` : ''}${hardwareSpecs.gpuName}`
                    : 'Integrata / N.D.'}
                </span>
              </div>
            </div>
          )}

          {nodeId && (
            <p className="mt-2 truncate font-mono text-[10px] text-slate-500" title={nodeId}>
              ID: {nodeId}
            </p>
          )}
        </div>

        {/* Statistiche globali di rete */}
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Server className="h-3.5 w-3.5 text-cyan-400" />
              Nodi Online
            </div>
            <p className="mt-1 text-lg font-bold text-slate-100">
              {networkStats.onlineNodes}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Activity className="h-3.5 w-3.5 text-emerald-400" />
              In Sharing
            </div>
            <p className="mt-1 text-lg font-bold text-emerald-400">
              {networkStats.sharingNodes}
            </p>
          </div>
        </div>

        {/* Leaderboard Contributor */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <Trophy className="h-4 w-4 text-amber-400" />
              Leaderboard Amici
            </span>
            <span className="text-[10px] text-slate-500">Top {leaderboard.length}</span>
          </div>

          {leaderboard.length === 0 ? (
            <p className="py-4 text-center text-[11px] text-slate-500">
              {serverConnected
                ? 'Nessun nodo registrato al momento.'
                : 'Avvia il server per vedere la classifica live.'}
            </p>
          ) : (
            <div className="space-y-2">
              {leaderboard.slice(0, 10).map((entry, idx) => {
                const isSelf = entry.nodeId === nodeId;
                return (
                  <div
                    key={entry.nodeId}
                    className={`flex items-center justify-between rounded-lg px-2.5 py-2 text-xs ${
                      isSelf
                        ? 'bg-cyan-500/15 ring-1 ring-cyan-500/40'
                        : 'bg-slate-900/70'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-4 text-center font-mono text-[11px] font-bold text-slate-500">
                        {idx + 1}
                      </span>
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          entry.isSharing && entry.isOnline
                            ? 'bg-emerald-400'
                            : entry.isOnline
                              ? 'bg-cyan-400'
                              : 'bg-slate-600'
                        }`}
                        title={
                          entry.isSharing && entry.isOnline
                            ? 'Sharing attivo'
                            : entry.isOnline
                              ? 'Online'
                              : 'Offline'
                        }
                      />
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-200">
                          {entry.name} {isSelf && '(Tu)'}
                        </p>
                        <p className="text-[10px] text-slate-500">Tier {entry.tier}</p>
                      </div>
                    </div>

                    <span className="ml-2 shrink-0 font-mono text-[11px] font-semibold text-emerald-300">
                      {entry.credits.toFixed(4)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};


import React from 'react';
import {
  Activity,
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Coins,
  Cpu,
  Lock,
  Power,
  RefreshCw,
  Server,
  Share2,
  ShieldCheck,
  Trophy,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import { useAppStore } from '../store/useAppStore';
import { getTierCreditsPerMinute } from '../utils/codeExtractor';

const TIER_TASK_FACTOR_FALLBACK: Record<string, number> = {
  S: 0.5,
  A: 0.3,
  B: 0.1,
  C: 0.05,
};

function formatTierFactor(tf: number): string {
  return tf < 0.01 ? tf.toFixed(3) : tf.toFixed(2);
}

function formatSettlementCredits(amount: number): string {
  return amount >= 0.01 ? amount.toFixed(2) : amount.toFixed(4);
}

interface NetworkPanelProps {
  compact?: boolean;
  layout?: 'sidebar' | 'dashboard';
  onBackToWorkspace?: () => void;
}

export const NetworkPanel: React.FC<NetworkPanelProps> = ({
  compact = false,
  layout = 'sidebar',
  onBackToWorkspace,
}) => {
  const {
    language,
    nodeId,
    tier,
    credits,
    creditsTimeForCompute,
    creditsEarnedFromCompute,
    creditsSpentOnCompute,
    isSharing,
    isTogglingShare,
    serverConnected,
    ollamaStatus,
    models,
    activeNetworkJobs,
    activeWorkerJobs,
    leaderboard,
    networkStats,
    recentSettlements,
    lastHeartbeat,
    networkError,
    toggleSharingMode,
    refreshLeaderboard,
  } = useAppStore();

  const t = TRANSLATIONS[language].network;
  const th = TRANSLATIONS[language].header;
  const locale = language === 'en' ? 'en-US' : 'it-IT';
  const isDashboard = layout === 'dashboard';

  const [nowMs, setNowMs] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (activeNetworkJobs.length === 0) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeNetworkJobs.length]);

  const sortedActiveJobs = React.useMemo(() => {
    return [...activeNetworkJobs].sort((a, b) => {
      const aMine = nodeId && a.requesterNodeId === nodeId ? 1 : 0;
      const bMine = nodeId && b.requesterNodeId === nodeId ? 1 : 0;
      if (aMine !== bMine) return bMine - aMine;
      return a.startedAt - b.startedAt;
    });
  }, [activeNetworkJobs, nodeId]);

  // Mostra esclusivamente i nodi attualmente attivi live
  const liveLeaderboard = leaderboard.filter((entry) => entry.isOnline);
  const settlementLimit = isDashboard ? 10 : 6;
  const leaderboardLimit = isDashboard ? 20 : 10;

  const creditsCard = (
    <div className="rounded-xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/10 via-slate-900 to-cyan-500/10 p-4">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-300">
              <Coins className="h-4 w-4" />
              {t.creditsTitle}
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
                  {t.sharingActive}
                </>
              ) : (
                <>
                  <WifiOff className="h-3 w-3" />
                  {t.paused}
                </>
              )}
            </span>
          </div>

          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold tracking-tight text-white">
              {credits.toFixed(4)}
            </span>
            <span className="text-xs font-medium text-emerald-400">SYND</span>
          </div>

          <p className="mt-1 text-[11px] text-slate-400">
            {t.ratePrefix}{' '}
            <strong className="text-slate-200">
              {t.rateUnit(getTierCreditsPerMinute(tier), tier)}
            </strong>
          </p>

          <div className="mt-3 grid grid-cols-3 gap-1.5 text-center">
            <div className="rounded-lg border border-slate-800/80 bg-slate-950/70 px-2 py-1.5">
              <p className="truncate text-[9px] font-medium text-slate-400">
                {t.creditsTimeForComputeLabel}
              </p>
              <p className="mt-0.5 font-mono text-[11px] font-semibold text-cyan-300">
                +{creditsTimeForCompute.toFixed(4)}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-slate-950/70 px-2 py-1.5">
              <p className="truncate text-[9px] font-medium text-slate-400">
                {t.creditsFromPeersLabel}
              </p>
              <p className="mt-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                +{creditsEarnedFromCompute.toFixed(4)}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-slate-950/70 px-2 py-1.5">
              <p className="truncate text-[9px] font-medium text-slate-400">
                {t.creditsSpentLabel}
              </p>
              <p className="mt-0.5 font-mono text-[11px] font-semibold text-amber-300">
                -{creditsSpentOnCompute.toFixed(4)}
              </p>
            </div>
          </div>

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
              ? t.syncing
              : isSharing
                ? t.deactivateSharing
                : t.activateSharing}
          </button>

          {lastHeartbeat && isSharing && (
            <p className="mt-2 text-center text-[10px] text-slate-400">
              {t.lastHeartbeat} {new Date(lastHeartbeat).toLocaleTimeString(locale)}
            </p>
          )}

          {isSharing && (
            <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
              {ollamaStatus.running && models.length > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-medium text-cyan-300 ring-1 ring-cyan-500/30">
                  <Cpu className="h-3 w-3" />
                  {t.workerReadyBadge(models.length)}
                </span>
              )}
              {activeWorkerJobs > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-500/40">
                  <Zap className="h-3 w-3 animate-pulse" />
                  {t.workerBusyBadge(activeWorkerJobs)}
                </span>
              )}
            </div>
          )}
    </div>
  );

  const networkErrorBanner = networkError ? (
    <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
      {networkError}
    </div>
  ) : null;

  const countersGrid = (
    <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Server className="h-3.5 w-3.5 text-cyan-400" />
              {t.onlineNodes}
            </div>
            <p className="mt-1 text-lg font-bold text-slate-100">
              {networkStats.onlineNodes}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Activity className="h-3.5 w-3.5 text-emerald-400" />
              {t.sharingNodes}
            </div>
            <p className="mt-1 text-lg font-bold text-emerald-400">
              {networkStats.sharingNodes}
            </p>
          </div>
    </div>
  );

  const livePowerCard = (
    <div className="rounded-xl border border-cyan-500/30 bg-gradient-to-br from-cyan-500/10 via-slate-950/90 to-violet-500/10 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-cyan-200">
              <Zap className="h-4 w-4 text-cyan-400" />
              {t.livePowerTitle}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300 ring-1 ring-cyan-500/30">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              LIVE
            </span>
          </div>
          <p className="mt-0.5 text-[10px] text-slate-400">{t.livePowerSubtitle}</p>

          <div className="mt-2.5 flex items-baseline justify-between rounded-lg bg-slate-950/70 px-3 py-2 ring-1 ring-slate-800/80">
            <span className="text-[11px] text-slate-400">{t.livePowerEstLabel}</span>
            <span className="font-mono text-base font-bold text-white">
              ~{networkStats.liveEstimatedTflops.toFixed(2)}{' '}
              <span className="text-xs font-semibold text-cyan-400">TFLOPS</span>
            </span>
          </div>

          <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
            <div className="rounded-lg bg-slate-950/60 px-2 py-1.5 ring-1 ring-slate-800/70">
              <p className="text-[10px] text-slate-400">{t.cpuCoresLabel}</p>
              <p className="mt-0.5 font-mono text-xs font-bold text-slate-100">
                {networkStats.liveCpuCores}
              </p>
            </div>
            <div className="rounded-lg bg-slate-950/60 px-2 py-1.5 ring-1 ring-slate-800/70">
              <p className="text-[10px] text-slate-400">{t.ramTotalLabel}</p>
              <p className="mt-0.5 font-mono text-xs font-bold text-slate-100">
                {networkStats.liveRamGb.toFixed(1)} GB
              </p>
            </div>
            <div className="rounded-lg bg-slate-950/60 px-2 py-1.5 ring-1 ring-slate-800/70">
              <p className="text-[10px] text-slate-400">{t.vramTotalLabel}</p>
              <p className="mt-0.5 font-mono text-xs font-bold text-violet-300">
                {networkStats.liveVramGb.toFixed(1)} GB
              </p>
            </div>
          </div>

          <p className="mt-2 text-[10px] text-slate-400">
            {t.cpuBenchmarkLabel}:{' '}
            <span className="font-mono text-cyan-300">
              {networkStats.liveMeasuredCpuGflops.toFixed(1)} GFLOPS
            </span>
          </p>
          <p className="mt-1 text-[10px] text-slate-400">
            {t.activelySharingLabel}{' '}
            <span className="font-mono text-emerald-300">
              {networkStats.sharingCpuCores} core • {networkStats.sharingRamGb.toFixed(1)} GB RAM •{' '}
              {networkStats.sharingVramGb.toFixed(1)} GB VRAM
            </span>
          </p>
          <div className="mt-2 flex items-center justify-between border-t border-slate-800/80 pt-2 text-[10px] text-slate-400">
            <span>
              {t.readyWorkersLabel}:{' '}
              <strong className="font-mono text-cyan-300">
                {networkStats.readyWorkerNodes ?? 0}
              </strong>
            </span>
            <span>
              {t.activeJobsLabel}:{' '}
              <strong className="font-mono text-amber-300">
                {networkStats.activeRemoteJobs ?? 0}
              </strong>
            </span>
          </div>
    </div>
  );

  const liveTasksCard = (
    <div className="rounded-xl border border-amber-500/30 bg-gradient-to-br from-amber-500/10 via-slate-950/90 to-cyan-500/10 p-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
          <Activity className={`h-3.5 w-3.5 text-amber-400 ${sortedActiveJobs.length > 0 ? 'animate-pulse' : ''}`} />
          {t.liveTasksTitle}
        </span>
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300 ring-1 ring-amber-500/30">
          {sortedActiveJobs.length > 0 && (
            <span className="h-1.5 w-1.5 animate-ping rounded-full bg-amber-400" />
          )}
          {sortedActiveJobs.length}
        </span>
      </div>

      {sortedActiveJobs.length === 0 ? (
        <p className="py-1.5 text-[11px] leading-relaxed text-slate-400">{t.liveTasksEmpty}</p>
      ) : (
        <div className="space-y-2">
          {sortedActiveJobs.map((job) => {
            const isMine = Boolean(nodeId && job.requesterNodeId === nodeId);
            const elapsedSec = Math.max(0.1, (nowMs - job.startedAt) / 1000);
            const estTokens = Math.max(
              job.chunksReceived || 0,
              Math.round((job.charsReceived || 0) / 4)
            );
            const tokPerSec = elapsedSec >= 0.4 ? estTokens / elapsedSec : 0;
            const tierFactor = TIER_TASK_FACTOR_FALLBACK[job.workerTier] ?? 0.05;
            const estCredits = tierFactor * Math.min(elapsedSec, 180);
            const isStreamingNow =
              Boolean(job.lastChunkAt) && nowMs - (job.lastChunkAt || 0) < 3500;

            return (
              <div
                key={job.jobId}
                className={`rounded-lg border px-2.5 py-2 text-[10px] ${
                  isMine
                    ? 'border-cyan-500/40 bg-slate-900/90'
                    : 'border-slate-800 bg-slate-950/70'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          isStreamingNow ? 'animate-pulse bg-emerald-400' : 'animate-pulse bg-amber-400'
                        }`}
                      />
                      <span className="truncate font-semibold text-slate-100">
                        {job.workerName}
                      </span>
                      <span className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-slate-300">
                        T{job.workerTier}
                      </span>
                      <span className="truncate font-mono text-[9px] text-cyan-300">
                        {job.model}
                      </span>
                      {job.e2e && (
                        <Lock className="h-2.5 w-2.5 shrink-0 text-cyan-400" />
                      )}
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                          isMine
                            ? 'bg-cyan-500/20 text-cyan-200'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {isMine ? t.liveTasksYourTask : t.liveTasksPeerTask}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-[10px] text-slate-400">
                      {job.subtaskLabel || (job.swarmId ? `Swarm • ${job.phase}` : `Phase: ${job.phase}`)}
                    </p>
                  </div>

                  <div className="shrink-0 text-right font-mono">
                    <p className="font-semibold text-amber-300">
                      {elapsedSec.toFixed(1)}s
                    </p>
                    <p className="text-[9px] text-emerald-300">
                      ~{formatSettlementCredits(estCredits)} SYND
                    </p>
                  </div>
                </div>

                <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-1.5 font-mono text-[9px]">
                  <span className={estTokens > 0 ? 'text-emerald-300' : 'text-amber-300/90'}>
                    {estTokens > 0
                      ? `~${estTokens} tok • ${tokPerSec.toFixed(1)} tok/s`
                      : t.liveTasksWaitingTokens}
                  </span>
                  <span className="text-slate-500">
                    {job.chunksReceived > 0 ? `${job.chunksReceived} chunk` : job.state || 'running'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const settlementsCard = (
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <Zap className="h-3.5 w-3.5 text-cyan-400" />
              {t.settlementsTitle}
            </span>
            <span className="font-mono text-[10px] text-slate-400">
              {networkStats.totalSettledTasks ?? recentSettlements.length}
            </span>
          </div>

          {recentSettlements.length === 0 ? (
            <p className="py-2 text-center text-[11px] text-slate-500">
              {t.settlementsEmpty}
            </p>
          ) : (
            <div className="space-y-1.5">
              {recentSettlements.slice(0, settlementLimit).map((item) => {
                const earnedByMe = Boolean(nodeId && item.workerNodeId === nodeId);
                const spentByMe = Boolean(nodeId && item.requesterNodeId === nodeId);
                const tierFactor =
                  item.workerTierFactor ?? TIER_TASK_FACTOR_FALLBACK[item.workerTier] ?? 0.05;
                return (
                  <div
                    key={item.jobId}
                    className="flex items-center justify-between gap-2 rounded-lg bg-slate-900/70 px-2.5 py-1.5 text-[10px]"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-slate-200">
                        {item.workerName} • T{item.workerTier} •{' '}
                        <span className="text-slate-400">{item.model}</span>
                      </p>
                      <p className="font-mono text-[9px] text-slate-500">
                        TF {formatTierFactor(tierFactor)} × {item.durationSec.toFixed(1)}s
                      </p>
                    </div>
                    <div className="shrink-0 text-right font-mono">
                      {earnedByMe ? (
                        <span className="inline-flex items-center gap-0.5 font-semibold text-emerald-300">
                          <ArrowDownLeft className="h-3 w-3" />+
                          {formatSettlementCredits(item.creditsTransferred)}
                        </span>
                      ) : spentByMe ? (
                        <span className="inline-flex items-center gap-0.5 font-semibold text-amber-300">
                          <ArrowUpRight className="h-3 w-3" />-
                          {formatSettlementCredits(item.creditsTransferred)}
                        </span>
                      ) : (
                        <span className="text-cyan-300">
                          {formatSettlementCredits(item.creditsTransferred)}
                        </span>
                      )}
                      <p className="text-[9px] text-slate-500">
                        {earnedByMe
                          ? t.settlementEarned
                          : spentByMe
                            ? t.settlementSpent
                            : t.settlementNetwork}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
    </div>
  );

  const leaderboardCard = (
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <Trophy className="h-4 w-4 text-amber-400" />
              {t.leaderboardTitle}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              {t.topCount(liveLeaderboard.length)}
            </span>
          </div>

          {liveLeaderboard.length === 0 ? (
            <p className="py-4 text-center text-[11px] text-slate-500">
              {serverConnected ? t.noNodes : t.startServerHint}
            </p>
          ) : (
            <div className="space-y-2">
              {liveLeaderboard.slice(0, leaderboardLimit).map((entry, idx) => {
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
                          entry.isSharing ? 'bg-emerald-400' : 'bg-cyan-400'
                        }`}
                        title={entry.isSharing ? t.statusSharing : t.statusOnline}
                      />
                      <div className="min-w-0">
                        <p className="flex items-center gap-1 truncate font-medium text-slate-200">
                          <span className="truncate">
                            {entry.name} {isSelf && t.youSuffix}
                          </span>
                          {entry.verifiedIdentity && (
                            <span title={t.verifiedIdentityBadge}>
                              <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-400" />
                            </span>
                          )}
                          {entry.e2eReady && (
                            <span title={t.workerE2eBadge}>
                              <Lock className="h-2.5 w-2.5 shrink-0 text-cyan-400" />
                            </span>
                          )}
                        </p>
                        <p className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                          <span>Tier {entry.tier}</span>
                          {(entry.gpuCount || 1) > 1 && (
                            <span className="rounded bg-cyan-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-cyan-300">
                              {entry.gpuCount}× GPU
                            </span>
                          )}
                          {entry.workerBackend && entry.workerBackend !== 'ollama' && (
                            <span className="rounded bg-purple-500/20 px-1 py-0.5 font-mono text-[9px] font-semibold uppercase text-purple-300">
                              {entry.workerBackend}
                            </span>
                          )}
                          {entry.trainingReady && (
                            <span
                              title={t.gpuTrainBadge}
                              className="rounded bg-emerald-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-emerald-300"
                            >
                              {entry.busyTraining ? 'Training…' : 'GPU Train'}
                            </span>
                          )}
                          {(entry.busyJobs || 0) > 0 && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[9px] font-semibold text-amber-300">
                              <Zap className="h-2.5 w-2.5 animate-pulse" />
                              {entry.busyJobs} job
                            </span>
                          )}
                        </p>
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
  );

  if (isDashboard) {
    return (
      <section className="flex min-h-0 flex-1 flex-col bg-slate-950">
        <div className="border-b border-slate-800/80 bg-slate-900/60 px-6 py-3.5">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
                <Share2 className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-100">{t.title}</h2>
                <p className="text-xs text-slate-400">
                  {serverConnected ? t.coordinatorOnline : t.coordinatorOffline}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void refreshLeaderboard()}
                title={t.refreshTooltip}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
              {onBackToWorkspace && (
                <button
                  type="button"
                  onClick={onBackToWorkspace}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25 hover:text-white"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>{th.backToIdeBtn}</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <div className="mx-auto grid max-w-6xl grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              {creditsCard}
              {networkErrorBanner}
              {countersGrid}
              {livePowerCard}
            </div>
            <div className="space-y-4 lg:col-span-7">
              {liveTasksCard}
              {settlementsCard}
              {leaderboardCard}
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <aside
      className={`flex h-full flex-col ${
        compact ? 'bg-[#050811]' : 'border-l border-slate-800/80 bg-slate-900/60'
      }`}
    >
      {/* Header stato rete (nascosto in vista tab compatta dentro Agent Mode) */}
      {!compact && (
        <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <Share2 className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">{t.title}</h2>
              <p className="text-[11px] text-slate-400">
                {serverConnected ? t.coordinatorOnline : t.coordinatorOffline}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void refreshLeaderboard()}
            title={t.refreshTooltip}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className={`flex-1 space-y-3 overflow-y-auto ${compact ? 'p-2.5' : 'p-4'}`}>
        {creditsCard}
        {networkErrorBanner}
        {countersGrid}
        {livePowerCard}
        {liveTasksCard}
        {settlementsCard}
        {leaderboardCard}
      </div>
    </aside>
  );
};

import React from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import { useAppStore } from '../store/useAppStore';

interface EngineRecommendationCardProps {
  variant?: 'modal' | 'inline';
  onDismiss?: () => void;
}

function formatBytesToGb(bytes: number): string {
  if (!bytes || bytes <= 0) return '0.00 GB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / 1024 ** 2;
  return `${mb.toFixed(0)} MB`;
}

export const EngineRecommendationCard: React.FC<EngineRecommendationCardProps> = ({
  variant = 'inline',
  onDismiss,
}) => {
  const {
    language,
    ollamaStatus,
    isCheckingOllama,
    models,
    selectedModel,
    engineRecommendation,
    isInstallingEngine,
    engineInstallProgress,
    engineInstallError,
    refreshOllama,
    installAndActivateRecommendedEngine,
    activateRecommendedEngine,
    cancelEngineInstall,
  } = useAppStore();

  const t = TRANSLATIONS[language].engineAdvisor;

  if (!engineRecommendation) return null;

  const isInstalled = models.some(
    (m) =>
      m.name === engineRecommendation.modelId ||
      m.name.startsWith(`${engineRecommendation.modelId}:`) ||
      (!engineRecommendation.modelId.includes(':') &&
        m.name === `${engineRecommendation.modelId}:latest`)
  );

  const isActive =
    isInstalled &&
    (selectedModel === engineRecommendation.modelId ||
      selectedModel.startsWith(`${engineRecommendation.modelId}:`));

  const statusState: 'offline' | 'downloading' | 'ready' | 'recommended' =
    !ollamaStatus.running
      ? 'offline'
      : isInstallingEngine
        ? 'downloading'
        : isActive
          ? 'ready'
          : 'recommended';

  const cardBorderClass =
    statusState === 'offline'
      ? 'border-rose-500/45'
      : statusState === 'downloading'
        ? 'border-sky-500/55'
        : statusState === 'ready'
          ? 'border-emerald-500/45'
          : 'border-amber-500/45';

  const statusPillClass =
    statusState === 'downloading'
      ? 'border-sky-400/50 bg-sky-500/15 text-sky-300'
      : statusState === 'ready'
        ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
        : 'border-amber-400/50 bg-amber-500/15 text-amber-300';

  const statusDotClass =
    statusState === 'downloading'
      ? 'bg-sky-400'
      : statusState === 'ready'
        ? 'bg-emerald-400'
        : 'bg-amber-400';

  const statusText =
    statusState === 'downloading'
      ? t.downloadingBadge
      : statusState === 'ready'
        ? t.readyBadge
        : t.recommendedBadge;

  const rationale =
    language === 'en'
      ? engineRecommendation.rationaleEn
      : engineRecommendation.rationaleIt;

  const percent = Math.min(100, Math.max(0, engineInstallProgress?.percent ?? 0));
  const speedMbps = engineInstallProgress?.speedMbps ?? 0;

  return (
    <div
      className={`relative overflow-hidden rounded-xl border bg-[#060912] p-5 text-slate-100 ${cardBorderClass}`}
    >
      {/* Intestazione */}
      <div className="relative flex items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${statusPillClass}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${statusDotClass}`} />
              {statusText}
            </span>

            <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
              <Sparkles className="h-3 w-3" />
              {t.bestMatchBadge}
            </span>

            {engineRecommendation.isProNode && (
              <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                <Zap className="h-3 w-3" />
                {t.proNodeBadge}
              </span>
            )}
          </div>

          <h3 className="mt-2.5 text-base font-bold tracking-tight text-white">
            {t.title}
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">{t.subtitle}</p>
        </div>

        {variant === 'modal' && onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-lg border border-slate-800 bg-slate-900/70 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-white"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Hardware rilevato + scheda motore consigliato */}
      <div className="relative mt-4 rounded-xl border border-slate-800/90 bg-slate-950/90 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-semibold tracking-tight text-white">
                {engineRecommendation.displayName}
              </span>
              {engineRecommendation.isProNode && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300 ring-1 ring-amber-400/30">
                  {t.proPremiumTag}
                </span>
              )}
            </div>
            <p className="mt-0.5 font-mono text-[11px] text-slate-400">
              {engineRecommendation.modelId}
            </p>
          </div>

          <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-3 py-1.5">
            <HardDrive className="h-3.5 w-3.5 text-orange-400" />
            <div className="text-right">
              <p className="text-[10px] uppercase tracking-wider text-slate-500">
                {t.sizeLabel}
              </p>
              <p className="font-mono text-xs font-bold text-slate-100">
                {engineRecommendation.estimatedSizeLabel}
              </p>
            </div>
          </div>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-slate-300">{rationale}</p>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-mono text-slate-400">
            <Cpu className="h-3.5 w-3.5 text-slate-500" />
            {engineRecommendation.hardwareSummary}
            {typeof engineRecommendation.estimatedTokPerSec === 'number' &&
              engineRecommendation.estimatedTokPerSec > 0 && (
              <span className="ml-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-emerald-300">
                  ~{engineRecommendation.estimatedTokPerSec.toFixed(1)} tok/s
                </span>
              )}
          </span>
          <span className="font-semibold italic text-orange-300">
            “{t.allianceNote}”
          </span>
        </div>
      </div>

      {/* Edge Case: Ollama non installato o offline */}
      {!ollamaStatus.running ? (
        <div className="relative mt-4 rounded-xl border border-rose-500/55 bg-rose-950/35 p-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
            <div className="flex-1">
              <p className="text-xs font-bold text-rose-200">
                {t.ollamaRequiredTitle}
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-rose-200/80">
                {t.ollamaRequiredDesc}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <a
                  href="https://ollama.com/download"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-400"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t.downloadOllama}
                  <ExternalLink className="h-3 w-3" />
                </a>
                <button
                  type="button"
                  onClick={() => void refreshOllama()}
                  disabled={isCheckingOllama}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-slate-950/80 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-slate-900 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${isCheckingOllama ? 'animate-spin' : ''}`}
                  />
                  {t.retryCheck}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="relative mt-4 space-y-3">
          {/* Barra di progresso download live in blu neon */}
          {isInstallingEngine && engineInstallProgress && (
            <div className="rounded-xl border border-sky-500/45 bg-sky-950/25 p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2 font-mono text-[11px]">
                <span className="truncate font-semibold text-sky-300">
                  {engineInstallProgress.status}
                </span>
                <span className="shrink-0 text-sky-200">
                  {percent.toFixed(1)}%
                  {speedMbps > 0 ? ` • ${speedMbps.toFixed(1)} MB/s` : ''}
                </span>
              </div>

              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-900 ring-1 ring-sky-500/30">
                <div
                  className="h-full rounded-full bg-sky-400 transition-all duration-200"
                  style={{ width: `${Math.max(percent, 4)}%` }}
                />
              </div>

              <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-slate-400">
                <span>
                  {engineInstallProgress.totalBytes > 0
                    ? `${formatBytesToGb(engineInstallProgress.completedBytes)} / ${formatBytesToGb(engineInstallProgress.totalBytes)}`
                    : engineRecommendation.estimatedSizeLabel}
                </span>
                <button
                  type="button"
                  onClick={() => void cancelEngineInstall()}
                  className="font-sans font-semibold text-rose-300 hover:text-rose-200"
                >
                  {t.cancelDownload}
                </button>
              </div>
            </div>
          )}

          {engineInstallError && !isInstallingEngine && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200">
              <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{engineInstallError}</span>
            </div>
          )}

          {/* Pulsante principale */}
          <div className="flex flex-wrap items-center gap-2.5">
            {isActive ? (
              <div className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                {t.readyBadge} ({selectedModel})
              </div>
            ) : isInstalled ? (
              <button
                type="button"
                onClick={activateRecommendedEngine}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
              >
                <Zap className="h-4 w-4" />
                {t.activateNow}
              </button>
            ) : (
              <button
                type="button"
                disabled={isInstallingEngine}
                onClick={() => void installAndActivateRecommendedEngine()}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Download className="h-4 w-4" />
                {isInstallingEngine ? `${t.downloadingBadge}...` : t.installAndActivate}
              </button>
            )}

            {variant === 'modal' && onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:text-white"
              >
                {t.continueToApp}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Link alternativo verso Ollama Library */}
      <div className="relative mt-4 text-center">
        <a
          href="https://ollama.com/library"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-400 underline decoration-slate-700 underline-offset-4 transition hover:text-cyan-300 hover:decoration-cyan-400"
        >
          {t.libraryLink}
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </div>
  );
};


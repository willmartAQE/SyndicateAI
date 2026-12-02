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

  // Tech-Noir accent tokens: green = Ready, blue = Downloading, orange = Recommended, red = Ollama missing
  const cardBorderClass =
    statusState === 'offline'
      ? 'border-rose-500/50 shadow-[0_0_28px_rgba(244,63,94,0.16)]'
      : statusState === 'downloading'
        ? 'border-sky-500/60 shadow-[0_0_32px_rgba(56,189,248,0.2)]'
        : statusState === 'ready'
          ? 'border-emerald-500/50 shadow-[0_0_28px_rgba(16,185,129,0.16)]'
          : 'border-orange-500/45 shadow-[0_0_30px_rgba(249,115,22,0.16)]';

  const statusPillClass =
    statusState === 'downloading'
      ? 'border-sky-400/50 bg-sky-500/15 text-sky-300'
      : statusState === 'ready'
        ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
        : 'border-orange-400/50 bg-orange-500/15 text-orange-300';

  const statusDotClass =
    statusState === 'downloading'
      ? 'bg-sky-400 animate-ping'
      : statusState === 'ready'
        ? 'bg-emerald-400'
        : 'bg-orange-400 animate-pulse';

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
      className={`relative overflow-hidden rounded-2xl border bg-[#060912] p-5 text-slate-100 ${cardBorderClass}`}
    >
      {/* Bagliore Tech-Noir sullo sfondo */}
      <div
        className={`pointer-events-none absolute -right-14 -top-14 h-44 w-44 rounded-full blur-3xl ${
          statusState === 'offline'
            ? 'bg-rose-600/15'
            : statusState === 'downloading'
              ? 'bg-sky-500/20'
              : statusState === 'ready'
                ? 'bg-emerald-500/15'
                : 'bg-orange-500/15'
        }`}
      />

      {/* Intestazione */}
      <div className="relative flex items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${statusPillClass}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${statusDotClass}`} />
              {statusText}
            </span>

            <span className="inline-flex items-center gap-1 rounded-full border border-orange-500/35 bg-orange-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-orange-300">
              <Sparkles className="h-3 w-3" />
              {t.bestMatchBadge}
            </span>

            {engineRecommendation.isProNode && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-300">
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
              <span className="text-lg font-extrabold tracking-tight text-white">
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
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3.5 py-2 text-xs font-bold text-white shadow-[0_0_16px_rgba(244,63,94,0.35)] transition hover:bg-rose-400"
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

              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-900 ring-1 ring-sky-500/30">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-500 via-cyan-400 to-blue-400 shadow-[0_0_12px_rgba(56,189,248,0.75)] transition-all duration-200"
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
              <div className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-emerald-500/45 bg-emerald-500/15 px-4 py-2.5 text-xs font-bold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                {t.readyBadge} ({selectedModel})
              </div>
            ) : isInstalled ? (
              <button
                type="button"
                onClick={activateRecommendedEngine}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-extrabold text-slate-950 shadow-[0_0_20px_rgba(16,185,129,0.35)] transition hover:bg-emerald-400"
              >
                <Zap className="h-4 w-4" />
                {t.activateNow}
              </button>
            ) : (
              <button
                type="button"
                disabled={isInstallingEngine}
                onClick={() => void installAndActivateRecommendedEngine()}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 px-4 py-2.5 text-xs font-extrabold text-slate-950 shadow-[0_0_22px_rgba(249,115,22,0.35)] transition hover:from-orange-400 hover:to-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Download className="h-4 w-4" />
                {isInstallingEngine ? `${t.downloadingBadge}...` : t.installAndActivate}
              </button>
            )}

            {variant === 'modal' && onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-semibold text-slate-300 transition hover:border-slate-600 hover:text-white"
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


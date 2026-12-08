import React, { useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import { useAppStore } from '../store/useAppStore';

interface SplashScreenProps {
  onComplete: () => void;
  durationMs?: number;
}

function formatReleaseDate(isoDate: string, language: 'it' | 'en'): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (language === 'it') {
    return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
  }
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, month - 1, day)));
  } catch {
    return isoDate;
  }
}

/**
 * Splash screen iniziale centrato (~5 secondi) con il logo Syndicate AI,
 * il motto ufficiale e la garanzia Zero Personal Data in inglese.
 */
export const SplashScreen: React.FC<SplashScreenProps> = ({
  onComplete,
  durationMs = 5000,
}) => {
  const language = useAppStore((s) => s.language);
  const t = TRANSLATIONS[language].splash;
  const [isFadingOut, setIsFadingOut] = useState(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    const fadeDelay = Math.max(0, durationMs - 450);
    const fadeTimer = window.setTimeout(() => setIsFadingOut(true), fadeDelay);
    const doneTimer = window.setTimeout(() => onCompleteRef.current(), durationMs);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [durationMs]);

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#060913] px-6 transition-opacity duration-500 ${
        isFadingOut ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
    >
      {/* Bagliore ambientale viola/ciano dietro al logo */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute h-96 w-96 rounded-full bg-gradient-to-tr from-violet-600/25 via-cyan-500/20 to-emerald-400/15 blur-3xl"
      />

      <div className="splash-enter relative flex max-w-xl flex-col items-center text-center">
        <img
          src="/logo.png"
          alt="Syndicate AI Logo"
          className="h-56 w-56 object-contain drop-shadow-[0_0_45px_rgba(139,92,246,0.4)] sm:h-72 sm:w-72"
        />

        {/* Badge versione e data ultimo aggiornamento ben visibile sotto al logo */}
        <div className="mt-3 inline-flex flex-wrap items-center justify-center gap-2.5 rounded-full border border-cyan-400/40 bg-slate-900/85 px-5 py-2 shadow-[0_0_24px_rgba(6,182,212,0.22)] backdrop-blur-sm">
          <span className="font-mono text-lg font-extrabold tracking-wide text-cyan-300 sm:text-xl">
            v{__APP_VERSION__}
          </span>
          <span className="text-slate-600" aria-hidden="true">
            •
          </span>
          <span className="text-sm font-semibold text-slate-200 sm:text-base">
            {t.updatedLabel} {formatReleaseDate(__APP_RELEASE_DATE__, language)}
          </span>
        </div>

        <p className="mt-4 bg-gradient-to-r from-white via-cyan-200 to-violet-200 bg-clip-text text-lg font-bold tracking-wide text-transparent sm:text-xl">
          {t.taglineLine1}
        </p>
        <p className="mt-1.5 text-sm font-medium tracking-wide text-slate-300 sm:text-base">
          {t.taglineLine2}
        </p>

        {/* Barra di avanzamento animata per ~5 secondi */}
        <div className="mt-6 h-1.5 w-64 overflow-hidden rounded-full bg-slate-800/90 ring-1 ring-slate-700/60">
          <div
            className="splash-progress h-full rounded-full bg-gradient-to-r from-violet-500 via-cyan-400 to-emerald-400"
            style={{ animationDuration: `${durationMs}ms` }}
          />
        </div>

        <span className="mt-2.5 text-xs text-slate-500">{t.initializing}</span>

        {/* Garanzia Zero Personal Data mostrata in inglese nella splash page */}
        <div className="mt-6 flex max-w-md items-start gap-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-4 py-3 text-left backdrop-blur-sm">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <div>
            <p className="text-xs font-semibold text-emerald-300">
              Zero Personal Data
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-300">
              Syndicate AI never reads or stores personal data, IPs, hostnames, prompts, or
              code. Only anonymous compute capacity is shared.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

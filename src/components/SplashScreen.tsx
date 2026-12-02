import React, { useEffect, useState } from 'react';
import { TRANSLATIONS } from '../i18n/translations';
import { useAppStore } from '../store/useAppStore';

interface SplashScreenProps {
  onComplete: () => void;
  durationMs?: number;
}

/**
 * Splash screen iniziale centrato (~3 secondi) con il logo Synd AI e il motto ufficiale.
 */
export const SplashScreen: React.FC<SplashScreenProps> = ({
  onComplete,
  durationMs = 3000,
}) => {
  const language = useAppStore((s) => s.language);
  const t = TRANSLATIONS[language].splash;
  const [isFadingOut, setIsFadingOut] = useState(false);

  useEffect(() => {
    const fadeDelay = Math.max(0, durationMs - 450);
    const fadeTimer = window.setTimeout(() => setIsFadingOut(true), fadeDelay);
    const doneTimer = window.setTimeout(onComplete, durationMs);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [durationMs, onComplete]);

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
          alt="Synd AI Logo"
          className="h-64 w-64 object-contain drop-shadow-[0_0_45px_rgba(139,92,246,0.4)] sm:h-80 sm:w-80"
        />

        <p className="mt-4 bg-gradient-to-r from-white via-cyan-200 to-violet-200 bg-clip-text text-lg font-bold tracking-wide text-transparent sm:text-xl">
          {t.taglineLine1}
        </p>
        <p className="mt-1.5 text-sm font-medium tracking-wide text-slate-300 sm:text-base">
          {t.taglineLine2}
        </p>

        {/* Barra di avanzamento animata per ~3 secondi */}
        <div className="mt-6 h-1.5 w-64 overflow-hidden rounded-full bg-slate-800/90 ring-1 ring-slate-700/60">
          <div
            className="splash-progress h-full rounded-full bg-gradient-to-r from-violet-500 via-cyan-400 to-emerald-400"
            style={{ animationDuration: `${durationMs}ms` }}
          />
        </div>

        <span className="mt-3 text-xs text-slate-500">{t.initializing}</span>
      </div>
    </div>
  );
};

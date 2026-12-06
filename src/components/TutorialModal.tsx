import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Coins,
  Compass,
  Cpu,
  Flame,
  Layers,
  Lock,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import { useAppStore } from '../store/useAppStore';

interface TutorialGuideContentProps {
  onFinish?: () => void;
  compact?: boolean;
}

type TutorialStepId = 'manifesto' | 'how' | 'earn' | 'spend';

const STEPS: TutorialStepId[] = ['manifesto', 'how', 'earn', 'spend'];

export const TutorialGuideContent: React.FC<TutorialGuideContentProps> = ({
  onFinish,
  compact = false,
}) => {
  const language = useAppStore((state) => state.language);
  const [activeStep, setActiveStep] = useState<TutorialStepId>('manifesto');
  const t = TRANSLATIONS[language].tutorial;
  const activeIdx = STEPS.indexOf(activeStep);

  const tabMeta: Array<{
    id: TutorialStepId;
    label: string;
    icon: React.ReactNode;
  }> = [
    { id: 'manifesto', label: t.tabManifesto, icon: <Flame className="h-3.5 w-3.5" /> },
    { id: 'how', label: t.tabHowItWorks, icon: <Compass className="h-3.5 w-3.5" /> },
    { id: 'earn', label: t.tabEarn, icon: <Coins className="h-3.5 w-3.5" /> },
    { id: 'spend', label: t.tabSpend, icon: <Cpu className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Barra di navigazione a 4 capitoli */}
      <div
        className={`grid grid-cols-2 gap-1.5 border-b border-slate-800/80 bg-slate-950/70 sm:grid-cols-4 ${
          compact ? 'px-4 py-2' : 'px-6 py-2.5'
        }`}
      >
        {tabMeta.map((tab) => {
          const isActive = tab.id === activeStep;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveStep(tab.id)}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                isActive
                  ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/50'
                  : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
              }`}
            >
              {tab.icon}
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Contenuto dinamico del capitolo */}
      <div
        className={`flex-1 space-y-4 overflow-y-auto text-xs leading-relaxed text-slate-200 ${
          compact ? 'p-4' : 'px-6 py-5'
        }`}
      >
        {activeStep === 'manifesto' && (
          <>
            <div className="relative overflow-hidden rounded-xl border border-violet-500/40 bg-gradient-to-br from-violet-950/40 via-slate-950 to-cyan-950/30 p-5">
              <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-violet-300">
                {t.manifestoSlogan}
              </p>
              <p className="mt-2.5 text-sm font-medium leading-relaxed text-white">
                {t.manifestoPitch}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {t.manifestoCards.map((card, idx) => (
                <div
                  key={card.title}
                  className="rounded-xl border border-slate-800 bg-slate-950/80 p-4"
                >
                  <div className="mb-2 flex h-7 w-7 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-300">
                    {idx === 0 ? (
                      <ShieldCheck className="h-4 w-4" />
                    ) : idx === 1 ? (
                      <Lock className="h-4 w-4" />
                    ) : (
                      <Zap className="h-4 w-4" />
                    )}
                  </div>
                  <h3 className="text-xs font-bold text-white">{card.title}</h3>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                    {card.desc}
                  </p>
                </div>
              ))}
            </div>
          </>
        )}

        {activeStep === 'how' && (
          <>
            <p className="text-xs text-slate-300">{t.howIntro}</p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {t.howPanels.map((panel) => (
                <div
                  key={panel.step}
                  className="rounded-xl border border-slate-800 bg-slate-950/80 p-4"
                >
                  <span className="inline-block rounded bg-cyan-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                    {panel.step}
                  </span>
                  <h3 className="mt-2 text-xs font-bold text-white">{panel.title}</h3>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                    {panel.desc}
                  </p>
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
              <p className="flex items-center gap-1.5 text-xs font-bold text-emerald-300">
                <Sparkles className="h-4 w-4" />
                {t.howEngineTitle}
              </p>
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-300">
                {t.howEngineBody}
              </p>
            </div>
          </>
        )}

        {activeStep === 'earn' && (
          <>
            <p className="text-xs text-slate-300">{t.earnIntro}</p>

            <div className="rounded-xl border border-emerald-500/35 bg-slate-950/85 p-4">
              <h3 className="flex items-center gap-1.5 text-xs font-bold text-emerald-300">
                <Coins className="h-4 w-4" />
                {t.earnMethod1Title}
              </h3>
              <p className="mt-1.5 text-[11px] text-slate-300">{t.earnMethod1Body}</p>

              <div className="mt-3 overflow-hidden rounded-lg border border-slate-800">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-900/90 text-slate-400">
                    <tr>
                      <th className="px-3 py-2 font-semibold">{t.earnTierHeaders.tier}</th>
                      <th className="px-3 py-2 font-semibold">{t.earnTierHeaders.hardware}</th>
                      <th className="px-3 py-2 font-semibold">{t.earnTierHeaders.rate}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {t.earnTiers.map((row) => (
                      <tr key={row.tier} className="bg-slate-950/60">
                        <td className="px-3 py-2 font-mono font-bold text-cyan-300">
                          {row.tier}
                        </td>
                        <td className="px-3 py-2 text-slate-300">{row.hardware}</td>
                        <td className="px-3 py-2 font-mono font-semibold text-emerald-300">
                          {row.rate}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-cyan-500/30 bg-slate-950/85 p-4">
              <h3 className="flex items-center gap-1.5 text-xs font-bold text-cyan-300">
                <Zap className="h-4 w-4" />
                {t.earnMethod2Title}
              </h3>
              <p className="mt-1.5 text-[11px] text-slate-300">{t.earnMethod2Body}</p>
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div>
                <p className="text-xs font-bold text-emerald-300">{t.earnPrivacyTitle}</p>
                <p className="mt-0.5 text-[11px] text-slate-300">{t.earnPrivacyBody}</p>
              </div>
            </div>
          </>
        )}

        {activeStep === 'spend' && (
          <>
            <p className="text-xs text-slate-300">{t.spendIntro}</p>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {t.spendModes.map((mode) => (
                <div
                  key={mode.title}
                  className="rounded-xl border border-slate-800 bg-slate-950/85 p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-white">{mode.title}</span>
                    <span className="rounded-full border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                      {mode.badge} • {mode.cost}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                    {mode.desc}
                  </p>
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-violet-500/35 bg-violet-950/20 p-4">
              <h3 className="flex items-center gap-1.5 text-xs font-bold text-violet-300">
                <Layers className="h-4 w-4" />
                {t.spendAssemblyTitle}
              </h3>
              <ul className="mt-2 space-y-1.5 text-[11px] text-slate-300">
                {t.spendAssemblySteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl border border-amber-500/35 bg-amber-500/5 p-4">
              <p className="text-xs font-bold text-amber-300">{t.spendCostTitle}</p>
              <p className="mt-1 font-mono text-[11px] text-white">{t.spendCostFormula}</p>
              <p className="mt-1.5 text-[11px] text-slate-300">{t.spendCostExample}</p>
            </div>
          </>
        )}
      </div>

      {/* Footer con navigazione tra passi */}
      <div
        className={`flex items-center justify-between border-t border-slate-800/90 bg-slate-950/90 ${
          compact ? 'px-5 py-3' : 'px-6 py-3.5'
        }`}
      >
        <span className="font-mono text-[11px] text-slate-400">
          {t.stepCounter(activeIdx + 1, STEPS.length)}
        </span>

        <div className="flex items-center gap-2">
          {activeIdx > 0 && (
            <button
              type="button"
              onClick={() => setActiveStep(STEPS[activeIdx - 1])}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t.prev}
            </button>
          )}

          {activeIdx < STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() => setActiveStep(STEPS[activeIdx + 1])}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-cyan-400"
            >
              {t.next}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          ) : (
            onFinish && (
              <button
                type="button"
                onClick={onFinish}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t.startCoding}
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
};

interface TutorialModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const TutorialModal: React.FC<TutorialModalProps> = ({ isOpen, onClose }) => {
  const language = useAppStore((state) => state.language);
  const t = TRANSLATIONS[language].tutorial;

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="synd-tutorial-title"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-[#060912] shadow-[0_0_50px_rgba(6,182,212,0.16)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Intestazione Modale */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-800/90 px-6 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/15 text-cyan-300">
              <BookOpen className="h-4 w-4" />
            </div>
            <div>
              <span className="inline-flex items-center rounded-full border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider text-cyan-300">
                {t.badge}
              </span>
              <h2
                id="synd-tutorial-title"
                className="mt-1 text-base font-bold tracking-tight text-white"
              >
                {t.title}
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">{t.subtitle}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-800 bg-slate-900/70 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-white"
            aria-label={t.close}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <TutorialGuideContent onFinish={onClose} />
      </div>
    </div>
  );
};


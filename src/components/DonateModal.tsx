import React, { useEffect } from 'react';
import { ExternalLink, Heart, Server, Code2, X } from 'lucide-react';
import { TRANSLATIONS } from '../i18n/translations';
import { openExternalUrl } from '../services/tauriBridge';
import { useAppStore } from '../store/useAppStore';

interface DonateModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const KofiIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
    <path
      d="M4 7.5A1.5 1.5 0 0 1 5.5 6h10.75a1.5 1.5 0 0 1 1.5 1.5v1.25h.75a3.25 3.25 0 1 1 0 6.5h-.88A5.75 5.75 0 0 1 12 19.5H9.5A5.5 5.5 0 0 1 4 14V7.5Z"
      fill="#13C3FF"
    />
    <path
      d="M17.75 10.5v3h.75a1.5 1.5 0 0 0 0-3h-.75Z"
      fill="#0F172A"
    />
    <path
      d="M10.75 15.6s-3.1-1.92-3.1-3.85a1.75 1.75 0 0 1 3.1-1.12 1.75 1.75 0 0 1 3.1 1.12c0 1.93-3.1 3.85-3.1 3.85Z"
      fill="#FF5E5B"
    />
  </svg>
);

const BuyMeACoffeeIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
    <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#FFDD00" />
    <path
      d="M7.6 9.5h8.8l-.85 8.1a1.2 1.2 0 0 1-1.2 1.07H9.65a1.2 1.2 0 0 1-1.2-1.07L7.6 9.5Z"
      fill="#0D0C22"
    />
    <path
      d="M6.8 8.3a.8.8 0 0 1 .8-.8h8.8a.8.8 0 0 1 .8.8v.6H6.8v-.6Z"
      fill="#0D0C22"
    />
    <path
      d="M12 12.1c.9 0 1.6.7 1.6 1.55 0 1.2-1.6 2.35-1.6 2.35s-1.6-1.15-1.6-2.35c0-.85.7-1.55 1.6-1.55Z"
      fill="#FFDD00"
    />
  </svg>
);

const ThanksDevIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
    <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#10B981" fillOpacity="0.18" stroke="#34D399" strokeWidth="1.4" />
    <path
      d="M7.5 12.4c0-2.1 1.6-3.7 3.6-3.7 1.1 0 2.05.55 2.7 1.35.65-.8 1.6-1.35 2.7-1.35 2 0 3.6 1.6 3.6 3.7 0 2.75-3.45 5.15-6.3 6.75-2.85-1.6-6.3-4-6.3-6.75Z"
      transform="scale(0.75) translate(2.2 2.4)"
      fill="#34D399"
    />
    <path
      d="M8.4 17.4h7.2"
      stroke="#6EE7B7"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

export const DonateModal: React.FC<DonateModalProps> = ({ isOpen, onClose }) => {
  const language = useAppStore((s) => s.language);
  const t = TRANSLATIONS[language].donate;

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const platforms = [
    {
      id: 'kofi',
      name: 'Ko-fi',
      handle: 'ko-fi.com/williammartin18336',
      url: 'https://ko-fi.com/williammartin18336',
      desc: t.kofiDesc,
      icon: <KofiIcon />,
      accentClass:
        'border-sky-500/35 bg-sky-500/10 hover:border-sky-400/70 hover:bg-sky-500/15',
      iconWrapClass: 'bg-slate-900 border-sky-400/30',
    },
    {
      id: 'bmc',
      name: 'Buy Me a Coffee',
      handle: 'buymeacoffee.com/syndicateai',
      url: 'https://buymeacoffee.com/syndicateai',
      desc: t.bmcDesc,
      icon: <BuyMeACoffeeIcon />,
      accentClass:
        'border-amber-500/35 bg-amber-500/10 hover:border-amber-400/70 hover:bg-amber-500/15',
      iconWrapClass: 'bg-slate-900 border-amber-400/30',
    },
    {
      id: 'thanksdev',
      name: 'thanks.dev',
      handle: 'thanks.dev/u/gh/willmartaqe',
      url: 'https://thanks.dev/u/gh/willmartaqe',
      desc: t.thanksDesc,
      icon: <ThanksDevIcon />,
      accentClass:
        'border-emerald-500/35 bg-emerald-500/10 hover:border-emerald-400/70 hover:bg-emerald-500/15',
      iconWrapClass: 'bg-slate-900 border-emerald-400/30',
    },
  ];

  const handleOpenLink = (url: string) => {
    void openExternalUrl(url).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/15 text-rose-400">
              <Heart className="h-4 w-4 fill-rose-400/30" />
            </div>
            <div>
              <span className="inline-block rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
                {t.badge}
              </span>
              <h3 className="mt-1 text-sm font-bold text-slate-100">{t.title}</h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs leading-relaxed text-slate-300">
          <div className="space-y-2.5">
            <p className="font-medium text-slate-100">{t.paragraph1}</p>
            <p>{t.paragraph2}</p>
            <p className="text-slate-200">{t.paragraph3}</p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-cyan-300">
              {t.listTitle}
            </p>
            <ul className="space-y-2 text-xs text-slate-200">
              <li className="flex items-start gap-2">
                <Code2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <span>{t.listItem1}</span>
              </li>
              <li className="flex items-start gap-2">
                <Server className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>{t.listItem2}</span>
              </li>
            </ul>
          </div>

          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              {t.platformsTitle}
            </p>
            <div className="space-y-2">
              {platforms.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleOpenLink(p.url)}
                  className={`group flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition ${p.accentClass}`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${p.iconWrapClass}`}
                    >
                      {p.icon}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-100">{p.name}</span>
                        <span className="truncate font-mono text-[10px] text-slate-400">
                          {p.handle}
                        </span>
                      </div>
                      <p className="truncate text-[11px] text-slate-300">{p.desc}</p>
                    </div>
                  </div>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-slate-100" />
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex justify-end border-t border-slate-800 bg-slate-950/60 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            {t.close}
          </button>
        </div>
      </div>
    </div>
  );
};


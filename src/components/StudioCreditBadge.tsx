import React from 'react';
import { MessageCircle, Sparkles } from 'lucide-react';

export const UZAIR_STUDIO_NAME = 'UZAIR AI STUDIO';
export const UZAIR_STUDIO_PHONE_DISPLAY = '+92 343 3885835';
export const UZAIR_STUDIO_PHONE_RAW = '923433885835';

export function buildUzairStudioWhatsAppUrl(context: 'system' | 'form' = 'system'): string {
  const message =
    context === 'form'
      ? 'Assalam-o-Alaikum! I am reaching out via the registration form powered by UZAIR AI STUDIO. Could you please assist me?'
      : 'Assalam-o-Alaikum! I am contacting UZAIR AI STUDIO regarding the Department Operations System.';
  return `https://wa.me/${UZAIR_STUDIO_PHONE_RAW}?text=${encodeURIComponent(message)}`;
}

interface StudioCreditBadgeProps {
  variant?: 'card' | 'compact' | 'inline';
  context?: 'system' | 'form';
  className?: string;
}

export const StudioCreditBadge: React.FC<StudioCreditBadgeProps> = ({
  variant = 'card',
  context = 'system',
  className = '',
}) => {
  const waUrl = buildUzairStudioWhatsAppUrl(context);

  if (variant === 'compact') {
    return (
      <a
        href={waUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="uzair-studio-whatsapp-link"
        title={`Chat with ${UZAIR_STUDIO_NAME} on WhatsApp (${UZAIR_STUDIO_PHONE_DISPLAY})`}
        className={`group flex items-center justify-between gap-2 rounded-2xl border border-slate-200/90 bg-slate-50/90 hover:border-emerald-300 hover:bg-emerald-50/60 px-3 py-2 transition-colors ${className}`}
      >
        <div className="min-w-0">
          <p className="text-[10px] font-bold tracking-[0.08em] uppercase text-slate-500 flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-[var(--brand-primary)] shrink-0" />
            <span className="truncate">{UZAIR_STUDIO_NAME}</span>
          </p>
          <p className="text-[11px] font-mono-tabular font-semibold text-emerald-700 group-hover:text-emerald-800 truncate mt-0.5">
            {UZAIR_STUDIO_PHONE_DISPLAY}
          </p>
        </div>
        <span className="w-8 h-8 rounded-xl bg-emerald-600 group-hover:bg-emerald-700 text-white flex items-center justify-center shrink-0 shadow-2xs transition-colors">
          <MessageCircle className="w-4 h-4" />
        </span>
      </a>
    );
  }

  if (variant === 'inline') {
    return (
      <div
        className={`flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 ${className}`}
      >
        <span className="font-bold tracking-[0.06em] uppercase text-slate-700 inline-flex items-center gap-1">
          <Sparkles className="w-3 h-3 text-[var(--brand-primary)] shrink-0" />
          {UZAIR_STUDIO_NAME}
        </span>
        <a
          href={waUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="uzair-studio-whatsapp-link"
          className="inline-flex items-center gap-1.5 font-mono-tabular font-semibold text-emerald-700 hover:text-emerald-800 hover:underline"
        >
          <MessageCircle className="w-3.5 h-3.5 shrink-0" />
          {UZAIR_STUDIO_PHONE_DISPLAY}
        </a>
      </div>
    );
  }

  return (
    <div
      data-testid="uzair-studio-credit-card"
      className={`rounded-2xl border border-slate-200/90 bg-white/95 px-4 py-3.5 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${className}`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
          <Sparkles className="w-4 h-4" />
        </div>
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-slate-500 leading-none">
            {context === 'form' ? 'Form System by' : 'Crafted & Powered by'}
          </p>
          <p className="text-xs sm:text-sm font-extrabold tracking-[0.04em] text-slate-900 mt-1 truncate">
            {UZAIR_STUDIO_NAME}
          </p>
        </div>
      </div>

      <a
        href={waUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="uzair-studio-whatsapp-link"
        className="w-full sm:w-auto min-h-[42px] sm:min-h-[38px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shadow-2xs transition-all whitespace-nowrap shrink-0"
      >
        <MessageCircle className="w-4 h-4 shrink-0" />
        <span className="font-mono-tabular">{UZAIR_STUDIO_PHONE_DISPLAY}</span>
        <span className="text-emerald-100 font-medium">· WhatsApp</span>
      </a>
    </div>
  );
};

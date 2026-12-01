import React from 'react';
import { MessageCircle } from 'lucide-react';

export const UZAIR_STUDIO_NAME = 'UZAIR AI STUDIO';
export const UZAIR_STUDIO_PROFILE_URL = 'https://share.google/LPHpCAd8RWXVvhFr9';
export const UZAIR_STUDIO_PHONE_DISPLAY = '+92 343 3885835';
export const UZAIR_STUDIO_PHONE_RAW = '923433885835';

export function buildUzairStudioWhatsAppUrl(
  context: 'system' | 'form' | 'badge' = 'system'
): string {
  const message =
    context === 'form'
      ? 'Assalam-o-Alaikum! I am reaching out via the registration form powered by UZAIR AI STUDIO. Could you please assist me?'
      : context === 'badge'
        ? 'Assalam-o-Alaikum! I am contacting UZAIR AI STUDIO regarding a verification badge.'
        : 'Assalam-o-Alaikum! I am contacting UZAIR AI STUDIO regarding the Department Operations System.';
  return `https://wa.me/${UZAIR_STUDIO_PHONE_RAW}?text=${encodeURIComponent(message)}`;
}

interface StudioCreditBadgeProps {
  context?: 'system' | 'form' | 'badge';
  align?: 'center' | 'between';
  className?: string;
}

export const StudioCreditBadge: React.FC<StudioCreditBadgeProps> = ({
  context = 'system',
  align = 'center',
  className = '',
}) => {
  const waUrl = buildUzairStudioWhatsAppUrl(context);
  const alignmentClass =
    align === 'between' ? 'justify-between' : 'justify-center text-center';

  return (
    <div
      data-testid="uzair-studio-footer"
      className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] sm:text-[11px] leading-relaxed text-slate-400 ${alignmentClass} ${className}`}
    >
      <a
        href={UZAIR_STUDIO_PROFILE_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="uzair-studio-profile-link"
        title={`Visit ${UZAIR_STUDIO_NAME} on Google`}
        className="whitespace-nowrap hover:text-slate-600 hover:underline underline-offset-2 transition-colors"
      >
        Powered by{' '}
        <span className="font-semibold tracking-[0.03em] text-slate-500">
          {UZAIR_STUDIO_NAME}
        </span>
      </a>
      <span aria-hidden="true" className="text-slate-300">
        ·
      </span>
      <a
        href={waUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="uzair-studio-whatsapp-link"
        title={`WhatsApp ${UZAIR_STUDIO_NAME} (${UZAIR_STUDIO_PHONE_DISPLAY})`}
        className="inline-flex items-center gap-1 tabular-nums text-slate-500 hover:text-slate-700 hover:underline underline-offset-2 transition-colors whitespace-nowrap"
      >
        <MessageCircle className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
        <span>{UZAIR_STUDIO_PHONE_DISPLAY}</span>
      </a>
    </div>
  );
};

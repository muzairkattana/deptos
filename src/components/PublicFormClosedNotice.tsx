import React from 'react';
import {
  CalendarClock,
  HelpCircle,
  Lock,
  PauseCircle,
  Users,
} from 'lucide-react';
import type { DeptForm, DeptSettings } from '../types';
import { DEFAULT_UNIVERSITY_LOGO_PATH } from '../data/seedData';
import {
  buildPublicClosedNotice,
  type FormAvailabilityResult,
} from '../utils/formLifecycle';
import { StudioCreditBadge } from './StudioCreditBadge';

interface PublicFormClosedNoticeProps {
  form: DeptForm;
  settings: DeptSettings;
  availability: FormAvailabilityResult;
  queryUrl: string;
}

export const PublicFormClosedNotice: React.FC<PublicFormClosedNoticeProps> = ({
  form,
  settings,
  availability,
  queryUrl,
}) => {
  const notice = buildPublicClosedNotice(availability, settings.departmentName);

  const toneStyles =
    notice.tone === 'paused'
      ? {
          topBar: 'bg-amber-500',
          iconWrap: 'bg-amber-50 border-amber-200/90 text-amber-700',
          labelText: 'text-amber-700',
          Icon: PauseCircle,
        }
      : notice.tone === 'scheduled'
        ? {
            topBar: 'bg-sky-600',
            iconWrap: 'bg-sky-50 border-sky-200/90 text-sky-700',
            labelText: 'text-sky-700',
            Icon: CalendarClock,
          }
        : notice.tone === 'full'
          ? {
              topBar: 'bg-rose-600',
              iconWrap: 'bg-rose-50 border-rose-200/90 text-rose-700',
              labelText: 'text-rose-700',
              Icon: Users,
            }
          : {
              topBar: 'bg-rose-600',
              iconWrap: 'bg-rose-50 border-rose-200/90 text-rose-700',
              labelText: 'text-rose-700',
              Icon: Lock,
            };

  const StatusIcon = toneStyles.Icon;
  const logoSrc =
    settings.universityLogoDataUrl ||
    settings.logoDataUrl ||
    DEFAULT_UNIVERSITY_LOGO_PATH;

  return (
    <div
      data-testid="public-form-closed-backdrop"
      className="min-h-screen w-full bg-[#F3F5F9] flex items-center justify-center p-4 sm:p-8"
      style={{
        backgroundImage:
          'radial-gradient(680px 340px at 50% -6%, rgba(var(--brand-primary-rgb), 0.08), transparent 72%), linear-gradient(180deg, #F6F8FC 0%, #EEF2F8 100%)',
      }}
    >
      <main
        data-testid="public-form-closed-screen"
        aria-labelledby="public-closed-screen-title"
        className="w-full max-w-[460px] rounded-[28px] bg-white border border-slate-200/90 shadow-[0_24px_60px_-30px_rgba(15,23,42,0.18)] overflow-hidden"
      >
        <div className={`h-1.5 w-full ${toneStyles.topBar}`} />

        <div className="p-6 sm:p-8 space-y-6">
          {/* Institutional Identity Strip */}
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] p-1.5 flex items-center justify-center shrink-0">
              <img
                src={logoSrc}
                alt={`${settings.universityName} logo`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0 text-left">
              <p className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-[var(--brand-text-on-soft)] truncate">
                {settings.universityName}
              </p>
              <p className="text-xs font-semibold text-slate-600 truncate mt-0.5">
                {settings.departmentName}
              </p>
            </div>
          </div>

          <div className="border-t border-slate-100" />

          {/* Center Status & Closure Headline */}
          <div className="text-center space-y-3">
            <div
              className={`w-14 h-14 mx-auto rounded-2xl border flex items-center justify-center ${toneStyles.iconWrap}`}
            >
              <StatusIcon className="w-7 h-7" aria-hidden="true" />
            </div>

            <div className="space-y-1">
              <p
                className={`text-[11px] font-bold uppercase tracking-[0.12em] ${toneStyles.labelText}`}
              >
                {notice.statusLabel}
              </p>
              <h1
                id="public-closed-screen-title"
                className="font-display text-2xl font-extrabold tracking-tight text-slate-900 text-balance"
              >
                {notice.headline}
              </h1>
              <p className="text-xs font-semibold text-slate-500 pt-0.5 line-clamp-2">
                {form.title}
              </p>
            </div>
          </div>

          {/* Exact Closure Reason */}
          <div className="rounded-2xl bg-slate-50 border border-slate-200/80 px-4 sm:px-5 py-4 text-center">
            <p
              data-testid="public-form-closed-message"
              className="text-sm text-slate-700 leading-relaxed font-medium"
            >
              {notice.message}
            </p>
          </div>

          <p className="text-xs text-slate-500 text-center leading-relaxed max-w-sm mx-auto">
            {notice.guidance}
          </p>

          {/* Single Clear Primary Action */}
          <div className="pt-1">
            <a
              href={queryUrl}
              data-testid="closed-screen-query-link"
              className="w-full min-h-[46px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
            >
              <HelpCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Contact Department / Submit Query</span>
            </a>
          </div>

          {/* Institutional Footer Credit */}
          <div className="pt-4 border-t border-slate-100">
            <StudioCreditBadge context="form" align="center" />
          </div>
        </div>
      </main>
    </div>
  );
};

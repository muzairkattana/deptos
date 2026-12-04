import React, { useEffect, useState } from 'react';
import {
  CalendarClock,
  HelpCircle,
  Lock,
  MapPin,
  PauseCircle,
  Users,
  X,
} from 'lucide-react';
import type { DeptForm, DeptSettings } from '../types';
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
  /** Incrementing trigger (e.g., when a mid-submission race detects the form was just closed) forces the popup open */
  popupTrigger?: number;
}

export const PublicFormClosedNotice: React.FC<PublicFormClosedNoticeProps> = ({
  form,
  settings,
  availability,
  queryUrl,
  popupTrigger = 0,
}) => {
  const [popupOpen, setPopupOpen] = useState(true);
  const notice = buildPublicClosedNotice(availability, settings.departmentName);

  // Re-open the modal notice whenever the form transitions to closed or a submit attempt is blocked
  useEffect(() => {
    setPopupOpen(true);
  }, [form.id, availability.reason, popupTrigger]);

  // Allow Escape key to dismiss the popup back to the underlying closed screen
  useEffect(() => {
    if (!popupOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopupOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [popupOpen]);

  const toneStyles =
    notice.tone === 'paused'
      ? {
          topBar: 'bg-amber-500',
          iconWrap: 'bg-amber-50 border-amber-200 text-amber-700',
          labelText: 'text-amber-700',
          Icon: PauseCircle,
        }
      : notice.tone === 'scheduled'
        ? {
            topBar: 'bg-sky-600',
            iconWrap: 'bg-sky-50 border-sky-200 text-sky-700',
            labelText: 'text-sky-700',
            Icon: CalendarClock,
          }
        : notice.tone === 'full'
          ? {
              topBar: 'bg-rose-600',
              iconWrap: 'bg-rose-50 border-rose-200 text-rose-700',
              labelText: 'text-rose-700',
              Icon: Users,
            }
          : {
              topBar: 'bg-rose-600',
              iconWrap: 'bg-rose-50 border-rose-200 text-rose-700',
              labelText: 'text-rose-700',
              Icon: Lock,
            };

  const StatusIcon = toneStyles.Icon;

  return (
    <>
      {/* Underlying Full Closed State Card (Zero Form Fields, Zero Submit Button) */}
      <section
        data-testid="public-form-closed-screen"
        aria-labelledby="public-closed-screen-title"
        className="rounded-2xl border border-slate-200 bg-slate-50/75 p-6 sm:p-7 text-center space-y-5"
      >
        <div className="space-y-3">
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
            <h2
              id="public-closed-screen-title"
              className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900"
            >
              {notice.headline}
            </h2>
          </div>
        </div>

        <div className="rounded-2xl bg-white border border-slate-200/90 px-4 sm:px-5 py-4 max-w-lg mx-auto shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p
            data-testid="public-form-closed-message"
            className="text-sm text-slate-700 leading-relaxed font-medium"
          >
            {notice.message}
          </p>
        </div>

        <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
          {notice.guidance}
        </p>

        {(form.venue || form.deadline) && (
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs text-slate-500 pt-1">
            {form.venue && (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{form.venue}</span>
              </span>
            )}
            {form.deadline && (
              <span className="inline-flex items-center gap-1.5 font-mono-tabular">
                <CalendarClock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>Deadline: {form.deadline}</span>
              </span>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          <button
            type="button"
            data-testid="reopen-closed-popup-btn"
            onClick={() => setPopupOpen(true)}
            className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            View Closed Notice
          </button>
          <a
            href={queryUrl}
            className="min-h-[42px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <HelpCircle className="w-3.5 h-3.5 shrink-0" />
            Contact Department / Submit Query
          </a>
        </div>
      </section>

      {/* Immediate Responder "Form Closed" Popup Dialog */}
      {popupOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="closed-popup-heading"
          aria-describedby="closed-popup-message"
          data-testid="public-form-closed-popup"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-[24px] bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className={`h-1.5 ${toneStyles.topBar}`} />

            <div className="p-6 sm:p-7 space-y-5 relative">
              <button
                type="button"
                aria-label="Close notice dialog"
                data-testid="dismiss-closed-popup-x"
                onClick={() => setPopupOpen(false)}
                className="absolute top-4 right-4 w-9 h-9 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 inline-flex items-center justify-center transition-colors"
              >
                <X className="w-4 h-4" />
              </button>

              {/* Institutional Identity Strip */}
              <div className="flex items-center gap-2.5 pr-8">
                <div className="w-9 h-9 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] p-1 flex items-center justify-center shrink-0">
                  <img
                    src={settings.universityLogoDataUrl || settings.logoDataUrl}
                    alt={`${settings.universityName} logo`}
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="min-w-0 text-left">
                  <p className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--brand-text-on-soft)] truncate">
                    {settings.universityName}
                  </p>
                  <p className="text-xs font-semibold text-slate-600 truncate">
                    {settings.departmentName}
                  </p>
                </div>
              </div>

              {/* Center Notice Content */}
              <div className="text-center space-y-3 pt-1">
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
                  <h2
                    id="closed-popup-heading"
                    className="font-display text-xl font-extrabold tracking-tight text-slate-900"
                  >
                    {notice.headline}
                  </h2>
                  <p className="text-xs font-semibold text-slate-500 pt-0.5 line-clamp-2">
                    {form.title}
                  </p>
                </div>
              </div>

              <div className="rounded-2xl bg-slate-50 border border-slate-200/90 px-4 py-3.5 text-center">
                <p
                  id="closed-popup-message"
                  data-testid="public-form-closed-popup-message"
                  className="text-sm text-slate-700 leading-relaxed font-medium"
                >
                  {notice.message}
                </p>
              </div>

              <p className="text-xs text-slate-500 text-center leading-relaxed">
                {notice.guidance}
              </p>

              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <button
                  type="button"
                  data-testid="closed-popup-understood-btn"
                  onClick={() => setPopupOpen(false)}
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center whitespace-nowrap transition-colors"
                >
                  Understood
                </button>
                <a
                  href={queryUrl}
                  className="flex-1 min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                  Submit a Query
                </a>
              </div>

              {/* Studio Credit Badge directly inside the Form Closed popup */}
              <div className="pt-3 border-t border-slate-100">
                <StudioCreditBadge context="form" align="center" />
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

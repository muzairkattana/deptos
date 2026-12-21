import React from 'react';
import type { DeptSettings } from '../types';
import { DEFAULT_UNIVERSITY_LOGO_PATH } from '../data/seedData';
import { computeUniversityShortName } from '../utils/brandingEngine';
import {
  getSystemLoadingDescriptor,
  type SystemLoadingMode,
} from '../utils/loadingScreen';
import { StudioCreditBadge } from './StudioCreditBadge';

interface SystemLoadingScreenProps {
  mode: SystemLoadingMode;
  settings?: Partial<DeptSettings>;
  stageOverride?: string;
}

export const SystemLoadingScreen: React.FC<SystemLoadingScreenProps> = ({
  mode,
  settings,
  stageOverride,
}) => {
  const descriptor = getSystemLoadingDescriptor(mode);
  const universityName =
    settings?.universityName?.trim() ||
    'University of Engineering and Technology Mardan';
  const isNeutralBootOrAuth = mode === 'workspace' || mode === 'auth';
  const departmentName = isNeutralBootOrAuth
    ? 'University & Department Operations Suite'
    : settings?.departmentName?.trim() || 'University Operations Portal';
  const shortName = computeUniversityShortName(
    universityName,
    settings?.universityShortName
  );
  const logoSrc =
    settings?.universityLogoDataUrl ||
    settings?.logoDataUrl ||
    DEFAULT_UNIVERSITY_LOGO_PATH;

  const portalLabel =
    mode === 'public-form'
      ? 'Participant Registration Portal'
      : mode === 'verify'
        ? 'Official Verification Portal'
        : mode === 'query'
          ? 'Student Query & Support Desk'
          : `${shortName} University Portal`;

  const creditContext =
    mode === 'public-form' || mode === 'query'
      ? 'form'
      : mode === 'verify'
        ? 'badge'
        : 'system';

  return (
    <div
      data-testid="system-loading-screen"
      data-loading-mode={mode}
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="min-h-screen w-full bg-[#F3F5F9] flex items-center justify-center p-5 sm:p-8 relative overflow-hidden"
      style={{
        backgroundImage:
          'radial-gradient(720px 360px at 50% -6%, rgba(var(--brand-primary-rgb), 0.09), transparent 72%), linear-gradient(180deg, #F6F8FC 0%, #EEF2F8 100%)',
      }}
    >
      <main className="w-full max-w-[520px] rounded-[28px] bg-white border border-slate-200/90 shadow-[0_24px_60px_-30px_rgba(15,23,42,0.18)] overflow-hidden">
        {/* Crisp top brand accent hairline */}
        <div className="h-[3px] w-full bg-[var(--brand-primary)]" />

        <div className="p-6 sm:p-8">
          {/* Institutional Brand Identity + Restrained Orbital Crest */}
          <div className="flex items-center gap-4">
            <div className="relative w-14 h-14 shrink-0 flex items-center justify-center">
              <svg
                viewBox="0 0 56 56"
                aria-hidden="true"
                className="absolute inset-0 w-full h-full system-loader-orbit"
              >
                <circle
                  cx="28"
                  cy="28"
                  r="26"
                  fill="none"
                  stroke="rgba(var(--brand-primary-rgb), 0.14)"
                  strokeWidth="2"
                />
                <path
                  d="M 28 2 A 26 26 0 0 1 54 28"
                  fill="none"
                  stroke="var(--brand-primary)"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
              </svg>
              <div className="w-11 h-11 rounded-full bg-[var(--brand-soft-bg)] border border-[var(--brand-border)]/70 p-1.5 flex items-center justify-center overflow-hidden">
                <img
                  src={logoSrc}
                  alt={`${universityName} crest`}
                  decoding="async"
                  fetchPriority="high"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain select-none"
                />
              </div>
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--brand-text-on-soft)] truncate">
                {universityName}
              </p>
              <p className="text-sm font-bold text-slate-900 truncate mt-0.5">
                {departmentName}
              </p>
              <p className="text-xs text-slate-500 truncate mt-0.5">
                {portalLabel}
              </p>
            </div>
          </div>

          {/* Primary Loading Stage Copy */}
          <div className="mt-7 space-y-1.5">
            <h1 className="font-display text-xl sm:text-[22px] font-extrabold tracking-tight text-slate-900 text-balance leading-snug">
              {descriptor.heading}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {descriptor.subtitle}
            </p>
          </div>

          {/* Smooth Indeterminate Progress Rail */}
          <div className="mt-5 space-y-2.5">
            <div
              className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden relative"
              aria-hidden="true"
            >
              <div className="h-full rounded-full bg-[var(--brand-primary)] system-loader-beam" />
            </div>
            <p
              data-testid="system-loading-stage"
              className="text-xs font-medium text-slate-500"
            >
              {stageOverride || descriptor.stageLabel}
            </p>
          </div>

          {/* Concise System Capabilities Summary (Hairline-Separated, Zero Nested Cards) */}
          <div className="mt-6 pt-5 border-t border-slate-100">
            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-3.5">
              {descriptor.details.map((item) => (
                <div key={item.index} className="min-w-0">
                  <dt className="flex items-baseline gap-1.5">
                    <span className="font-mono-tabular text-[11px] font-semibold text-[var(--brand-primary)] shrink-0">
                      {item.index}
                    </span>
                    <span className="text-xs font-bold text-slate-900 truncate">
                      {item.title}
                    </span>
                  </dt>
                  <dd className="text-[11.5px] text-slate-500 leading-snug mt-0.5">
                    {item.detail}
                  </dd>
                </div>
              ))}
            </dl>
          </div>

          {/* Quiet Institutional Credit */}
          <div className="mt-6 pt-4 border-t border-slate-100">
            <StudioCreditBadge context={creditContext} align="center" />
          </div>
        </div>
      </main>
    </div>
  );
};

interface SectionLoadingCardProps {
  label?: string;
  detail?: string;
}

export const SectionLoadingCard: React.FC<SectionLoadingCardProps> = ({
  label = 'Loading workspace module',
  detail = 'Preparing departmental records and interface controls…',
}) => (
  <div
    role="status"
    aria-live="polite"
    aria-busy="true"
    className="rounded-2xl bg-white border border-slate-200/90 px-6 py-8 max-w-xl mx-auto my-6 space-y-3"
  >
    <div className="space-y-1">
      <p className="font-display text-base font-bold text-slate-900">{label}</p>
      <p className="text-xs text-slate-500">{detail}</p>
    </div>
    <div
      className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden"
      aria-hidden="true"
    >
      <div className="h-full rounded-full bg-[var(--brand-primary)] system-loader-beam" />
    </div>
  </div>
);

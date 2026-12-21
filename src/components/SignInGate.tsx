import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Award,
  Building2,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  UserCheck,
  UserCog,
  X,
} from 'lucide-react';
import type { DeptSettings, PortalType } from '../types';
import { StudioCreditBadge } from './StudioCreditBadge';

export type LoginPortalSection = 'university' | 'department' | 'society' | 'staff';

interface SignInGateProps {
  settings: DeptSettings;
  appShortName: string;
  universityLogoUrl: string;
  isSigningIn: boolean;
  authError: string | null;
  onLogin: (email: string, password: string) => Promise<void>;
  onDepartmentLogin?: (
    email: string,
    password: string,
    expectedPortalType?: PortalType
  ) => Promise<{ ok: boolean; error?: string }>;
  onStaffLogin?: (username: string, passcode: string) => Promise<{ ok: boolean; error?: string }>;
  initialSection?: LoginPortalSection;
  onSectionChange?: (next: LoginPortalSection, previous: LoginPortalSection) => void;
  departmentNotice?: string | null;
  onClearDepartmentNotice?: () => void;
  staffNotice?: string | null;
  onClearStaffNotice?: () => void;
  onClearError?: () => void;
  onOpenStudentPortal?: () => void;
}

const LOGIN_LOGO_IMAGE = '/assets/aistudio/small_logo_3a03b7a5.png';
const LOGIN_CAMPUS_IMAGE = '/assets/aistudio/uetm_events_16c362c4.jpeg';

const SUITE_CAPABILITIES = [
  {
    index: '01',
    title: 'Live Cloud Forms',
    detail: 'Cross-device live sync',
  },
  {
    index: '02',
    title: 'Smart Extraction',
    detail: 'Tables & live page scan',
  },
  {
    index: '03',
    title: 'Verified Passes',
    detail: 'QR PNG & PDF badges',
  },
];

interface InstitutionalBrandLockupProps {
  logoSrc: string;
  appShortName: string;
  universityName: string;
  size?: 'compact' | 'desktop';
}

const InstitutionalBrandLockup: React.FC<InstitutionalBrandLockupProps> = ({
  logoSrc,
  appShortName,
  universityName,
  size = 'desktop',
}) => {
  const isDesktop = size === 'desktop';
  const cleanUniversityName =
    universityName?.trim() || 'University of Engineering and Technology Mardan';

  return (
    <div className="login-brand-lockup flex items-center gap-2.5 sm:gap-3.5 min-w-0">
      {/* Pure Transparent Institutional Emblem */}
      <img
        src={logoSrc}
        alt={`${cleanUniversityName} emblem`}
        referrerPolicy="no-referrer"
        className={`login-brand-emblem bg-transparent object-contain shrink-0 select-none drop-shadow-[0_2px_8px_rgba(15,23,42,0.14)] ${
          isDesktop ? 'w-[52px] h-[52px] xl:w-[58px] xl:h-[58px]' : 'w-[38px] h-[38px] sm:w-[46px] sm:h-[46px]'
        }`}
      />

      {/* Architectural Vertical Hairline Divider */}
      <div
        aria-hidden="true"
        className={`w-px shrink-0 bg-gradient-to-b from-transparent via-slate-300/90 to-transparent ${
          isDesktop ? 'h-11' : 'h-8 sm:h-10'
        }`}
      />

      {/* Editorial Institutional Wordmark Stack (Strictly University-Level — Zero Specific Department Mention) */}
      <div className="min-w-0 flex-1">
        <p
          className={`font-bold uppercase tracking-[0.1em] text-[var(--brand-primary)] leading-[1.2] truncate mb-0.5 ${
            isDesktop ? 'text-[10.5px]' : 'text-[8.5px] sm:text-[9.5px]'
          }`}
        >
          {cleanUniversityName}
        </p>
        <p
          className={`font-display font-extrabold tracking-[-0.03em] text-slate-950 truncate leading-none ${
            isDesktop ? 'text-[23px] xl:text-[26px]' : 'text-[17px] sm:text-[20px]'
          }`}
        >
          {appShortName}
        </p>
        <div className="login-brand-subline mt-0.5 flex items-center gap-1.5 min-w-0">
          <span
            aria-hidden="true"
            className="w-3.5 h-[1.5px] bg-[var(--brand-primary)]/70 shrink-0 rounded-full"
          />
          <p
            className={`font-medium tracking-[0.01em] text-slate-600 truncate leading-tight ${
              isDesktop ? 'text-[11.5px]' : 'text-[10px] sm:text-[11px]'
            }`}
          >
            University, Department &amp; Society Suite
          </p>
        </div>
      </div>
    </div>
  );
};

export const SignInGate: React.FC<SignInGateProps> = ({
  settings,
  appShortName,
  universityLogoUrl,
  isSigningIn,
  authError,
  onLogin,
  onDepartmentLogin,
  onStaffLogin,
  initialSection = 'university',
  onSectionChange,
  departmentNotice = null,
  onClearDepartmentNotice,
  staffNotice = null,
  onClearStaffNotice,
  onClearError,
  onOpenStudentPortal,
}) => {
  const [loginSection, setLoginSection] = useState<LoginPortalSection>(initialSection);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [deptEmail, setDeptEmail] = useState('');
  const [deptPassword, setDeptPassword] = useState('');
  const [deptSubmitting, setDeptSubmitting] = useState(false);
  const [showDeptPassword, setShowDeptPassword] = useState(false);
  const [staffUsername, setStaffUsername] = useState('');
  const [staffPasscode, setStaffPasscode] = useState('');
  const [staffSubmitting, setStaffSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showStaffPasscode, setShowStaffPasscode] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [heroImageFailed, setHeroImageFailed] = useState(false);
  const [logoSrc, setLogoSrc] = useState(LOGIN_LOGO_IMAGE);

  useEffect(() => {
    setLoginSection(initialSection);
    setLocalError(null);
  }, [initialSection]);

  // Lock page scrolling strictly while the Login screen is active so desktop, tablet, and mobile stay fixed to one screen
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    html.classList.add('login-viewport-lock');
    body.classList.add('login-viewport-lock');
    window.scrollTo(0, 0);
    return () => {
      html.classList.remove('login-viewport-lock');
      body.classList.remove('login-viewport-lock');
    };
  }, []);

  const handleSwitchSection = (next: LoginPortalSection) => {
    if (next !== loginSection) {
      onSectionChange?.(next, loginSection);
    }
    setLoginSection(next);
    setLocalError(null);
    onClearError?.();
    onClearDepartmentNotice?.();
    onClearStaffNotice?.();
  };

  const handleUniversitySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    onClearError?.();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setLocalError(
        'No internet connection detected. Sign-in requires an active internet connection to verify your credentials with Firebase.'
      );
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setLocalError(
        trimmedEmail && !trimmedEmail.includes('@')
          ? 'Enter a valid University Admin email — or switch to Staff Portal for a Staff Username.'
          : 'Enter a valid email address.'
      );
      return;
    }
    if (!password) {
      setLocalError('Enter your password.');
      return;
    }

    try {
      await onLogin(trimmedEmail, password);
    } catch (err) {
      if (err instanceof Error && err.message) {
        setLocalError(err.message);
      }
    }
  };

  const handleDepartmentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    onClearError?.();
    onClearDepartmentNotice?.();

    const isSocietyTab = loginSection === 'society';
    const portalLabel = isSocietyTab ? 'Society' : 'Department';

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setLocalError(
        `No internet connection detected. ${portalLabel} login requires an active internet connection to verify credentials with Firebase.`
      );
      return;
    }

    const trimmedEmail = deptEmail.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setLocalError(
        `Enter the ${portalLabel} Portal email assigned by University Administration.`
      );
      return;
    }
    if (!deptPassword) {
      setLocalError(`Enter your ${portalLabel} Portal password.`);
      return;
    }
    if (!onDepartmentLogin) {
      setLocalError(`${portalLabel} portal sign-in is not available right now.`);
      return;
    }

    setDeptSubmitting(true);
    try {
      const result = await onDepartmentLogin(
        trimmedEmail,
        deptPassword,
        isSocietyTab ? 'society' : 'department'
      );
      if (!result.ok) {
        setLocalError(
          result.error || `Invalid ${portalLabel.toLowerCase()} email or password.`
        );
      }
    } catch {
      setLocalError('Unable to sign in right now. Please try again.');
    } finally {
      setDeptSubmitting(false);
    }
  };

  const handleStaffSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    onClearError?.();
    onClearStaffNotice?.();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setLocalError(
        'No internet connection detected. Staff login requires an active internet connection to verify credentials with Firebase.'
      );
      return;
    }

    const trimmedUser = staffUsername.trim();
    if (!trimmedUser) {
      setLocalError('Enter your assigned Staff Username or ID.');
      return;
    }
    if (!staffPasscode.trim()) {
      setLocalError('Enter your assigned Staff Passcode.');
      return;
    }
    if (!onStaffLogin) {
      setLocalError('Staff portal sign-in is not available right now.');
      return;
    }

    setStaffSubmitting(true);
    try {
      const result = await onStaffLogin(trimmedUser, staffPasscode);
      if (!result.ok) {
        setLocalError(result.error || 'Invalid staff username or passcode.');
      }
    } catch {
      setLocalError('Unable to sign in right now. Please try again.');
    } finally {
      setStaffSubmitting(false);
    }
  };

  const handlePasswordKeyEvent = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (typeof e.getModifierState === 'function') {
      setCapsLockOn(e.getModifierState('CapsLock'));
    }
  };

  const displayError = localError || (loginSection === 'university' ? authError : null);
  const busy =
    loginSection === 'university'
      ? isSigningIn
      : loginSection === 'department' || loginSection === 'society'
        ? deptSubmitting
        : staffSubmitting;

  return (
    <div
      data-testid="signin-gate-page"
      className="fixed inset-0 h-[100dvh] w-full overflow-hidden overscroll-none bg-[#E9EFF6] flex items-center justify-center p-0 sm:p-4 lg:p-5"
    >
      {/* Full-Viewport Soft Watercolor Ambient Backdrop */}
      <div aria-hidden="true" className="absolute inset-0 overflow-hidden pointer-events-none">
        {!heroImageFailed && (
          <img
            src={LOGIN_CAMPUS_IMAGE}
            alt=""
            aria-hidden="true"
            decoding="async"
            fetchPriority="low"
            referrerPolicy="no-referrer"
            onError={() => setHeroImageFailed(true)}
            className="absolute inset-0 w-full h-full object-cover object-center opacity-25 blur-2xl scale-110 select-none pointer-events-none"
          />
        )}
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'radial-gradient(960px 540px at 14% 10%, rgba(var(--brand-primary-rgb), 0.12), transparent 64%), radial-gradient(780px 460px at 88% 90%, rgba(14, 165, 233, 0.1), transparent 64%), linear-gradient(160deg, rgba(244, 247, 251, 0.86) 0%, rgba(235, 241, 248, 0.9) 55%, rgba(226, 234, 244, 0.94) 100%)',
          }}
        />
      </div>

      {/* Single-Screen Fixed Architectural Split-Stage Pavilion (Zero Scroll across Desktop, Tablet & Mobile) */}
      <div className="login-pavilion animate-login-enter relative z-10 w-full h-full sm:max-w-[520px] sm:h-[min(780px,calc(100dvh-2rem))] lg:max-w-[1140px] lg:h-[min(660px,calc(100dvh-2.5rem))] xl:h-[min(690px,calc(100dvh-3rem))] max-h-full sm:rounded-[26px] lg:rounded-[28px] overflow-hidden sm:ring-1 sm:ring-slate-900/10 shadow-[0_30px_80px_-24px_rgba(15,23,42,0.22)] flex flex-col lg:grid lg:grid-cols-12 bg-white">
        {/* Left Sunlit Watercolor Campus Showcase (Desktop) */}
        <aside className="login-desktop-aside hidden lg:flex lg:col-span-7 relative overflow-hidden bg-[#FAF9F5] text-slate-900 flex-col justify-between p-6 xl:p-8 min-h-0 h-full">
          {/* Subtle Top Accent Hairline */}
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-[var(--brand-primary)] via-sky-500/75 to-emerald-500/60"
          />

          {/* Top Institutional Crest & Title Lockup */}
          <header className="relative z-10 shrink-0">
            <InstitutionalBrandLockup
              logoSrc={logoSrc}
              appShortName={appShortName}
              universityName={settings.universityName}
              size="desktop"
            />
            {logoSrc !== universityLogoUrl && (
              <img
                src={logoSrc}
                alt=""
                aria-hidden="true"
                onError={() => setLogoSrc(universityLogoUrl)}
                className="hidden"
              />
            )}
          </header>

          {/* Center Full Panoramic Watercolor Campus Illustration (Full-Bleed & Seamlessly Blended) */}
          <div className="relative z-10 flex-1 min-h-0 flex items-center justify-center -mx-7 xl:-mx-9 my-1 overflow-hidden">
            {!heroImageFailed ? (
              <div className="relative w-full h-full flex items-center justify-center">
                <img
                  src={LOGIN_CAMPUS_IMAGE}
                  alt={`${settings.universityName || 'University'} campus watercolor illustration`}
                  data-testid="login-campus-illustration"
                  loading="eager"
                  decoding="async"
                  fetchPriority="high"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImageFailed(true)}
                  className="w-full h-full object-contain object-center mix-blend-multiply select-none pointer-events-none"
                />
                {/* Feather top & bottom paper edges organically into #FAF9F5 */}
                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 top-0 h-7 pointer-events-none"
                  style={{
                    background:
                      'linear-gradient(180deg, #FAF9F5 0%, rgba(250, 249, 245, 0) 100%)',
                  }}
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-7 pointer-events-none"
                  style={{
                    background:
                      'linear-gradient(0deg, #FAF9F5 0%, rgba(250, 249, 245, 0) 100%)',
                  }}
                />
              </div>
            ) : (
              <div
                aria-hidden="true"
                className="w-full h-full bg-gradient-to-br from-slate-100 via-sky-50 to-emerald-50"
              />
            )}
          </div>

          {/* Bottom Compact Architectural Overview Bar */}
          <div className="relative z-10 space-y-2.5 shrink-0">
            <p className="login-desktop-lead max-w-[540px] text-[13px] xl:text-[13.5px] font-medium leading-relaxed text-slate-600 [text-wrap:balance]">
              Centralized registrations, role-scoped staff check-in portals, and instant verification passes.
            </p>

            <div className="login-desktop-panel rounded-2xl bg-white/92 backdrop-blur-md border border-slate-200/90 px-4 py-3 shadow-[0_12px_30px_-16px_rgba(15,23,42,0.14)] grid grid-cols-3 divide-x divide-slate-200/80">
              {SUITE_CAPABILITIES.map((item) => (
                <div
                  key={item.index}
                  className="px-3 first:pl-0.5 last:pr-0.5 min-w-0"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono-tabular text-[11px] font-bold text-[var(--brand-primary)] shrink-0">
                      {item.index}.
                    </span>
                    <p className="text-[12.5px] font-bold text-slate-900 tracking-tight truncate">
                      {item.title}
                    </p>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                    {item.detail}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </aside>

        {/* Mobile & Tablet Sunlit Watercolor Campus Crown (< lg) — flex-1 adapts seamlessly to exact remaining viewport height */}
        <header
          data-testid="login-mobile-campus-header"
          className="login-mobile-crown lg:hidden relative overflow-hidden bg-[#FAF9F5] text-slate-900 px-4 pt-3 pb-4 sm:px-6 sm:pt-4 sm:pb-5 flex-1 min-h-0 flex flex-col justify-between"
        >
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-[var(--brand-primary)] via-sky-500/75 to-emerald-500/60"
          />
          <div className="relative z-10 shrink-0">
            <InstitutionalBrandLockup
              logoSrc={logoSrc}
              appShortName={appShortName}
              universityName={settings.universityName}
              size="compact"
            />
          </div>
          {!heroImageFailed && (
            <div className="login-mobile-campus-art relative flex-1 min-h-0 -mx-4 sm:-mx-6 mt-1 flex items-center justify-center overflow-hidden">
              <img
                src={LOGIN_CAMPUS_IMAGE}
                alt={`${settings.universityName || 'University'} campus watercolor illustration`}
                loading="eager"
                decoding="async"
                fetchPriority="high"
                referrerPolicy="no-referrer"
                onError={() => setHeroImageFailed(true)}
                className="w-full h-full object-contain object-center mix-blend-multiply select-none pointer-events-none"
              />
              <div
                aria-hidden="true"
                className="absolute inset-x-0 top-0 h-4 pointer-events-none"
                style={{
                  background:
                    'linear-gradient(180deg, #FAF9F5 0%, rgba(250, 249, 245, 0) 100%)',
                }}
              />
              <div
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-4 pointer-events-none"
                style={{
                  background:
                    'linear-gradient(0deg, #FAF9F5 0%, rgba(250, 249, 245, 0) 100%)',
                }}
              />
            </div>
          )}
        </header>

        {/* Right / Main Sculpted Sign-In Sanctuary */}
        <main className="login-form-panel relative z-10 -mt-3 rounded-t-[24px] lg:mt-0 lg:rounded-none shadow-[0_-10px_28px_rgba(15,23,42,0.08)] lg:shadow-none shrink-0 lg:shrink lg:h-full lg:col-span-5 flex flex-col justify-between min-h-0 overflow-hidden login-light-mesh border-t border-slate-200/80 lg:border-t-0 lg:border-l lg:border-slate-200/80 px-5 pt-3.5 pb-2.5 sm:px-7 sm:pt-5 sm:pb-4 lg:px-9 lg:py-6 xl:px-11 xl:py-7">
          {/* Core Sign-In Composition */}
          <div className="login-form-inner w-full max-w-[380px] mx-auto lg:my-auto">
            {/* Same Login Page — 4-Tier Portal Section Switcher (University / Department / Society / Staff) */}
            <div
              role="tablist"
              aria-label="Choose sign-in portal section"
              data-testid="login-section-switcher"
              className="login-tab-switcher grid grid-cols-4 gap-1 p-1 rounded-xl sm:rounded-2xl bg-slate-100 border border-slate-200/80 mb-3 sm:mb-4"
            >
              <button
                type="button"
                role="tab"
                data-testid="login-tab-university"
                aria-selected={loginSection === 'university'}
                onClick={() => handleSwitchSection('university')}
                className={`min-h-[38px] px-1 sm:px-1.5 rounded-xl text-[10.5px] sm:text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-all whitespace-nowrap ${
                  loginSection === 'university'
                    ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-200/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ShieldCheck className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[var(--brand-primary)] shrink-0" />
                <span>University</span>
              </button>
              <button
                type="button"
                role="tab"
                data-testid="login-tab-department"
                aria-selected={loginSection === 'department'}
                onClick={() => handleSwitchSection('department')}
                className={`min-h-[38px] px-1 sm:px-1.5 rounded-xl text-[10.5px] sm:text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-all whitespace-nowrap ${
                  loginSection === 'department'
                    ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-200/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Building2 className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[var(--brand-primary)] shrink-0" />
                <span>Dept</span>
              </button>
              <button
                type="button"
                role="tab"
                data-testid="login-tab-society"
                aria-selected={loginSection === 'society'}
                onClick={() => handleSwitchSection('society')}
                className={`min-h-[38px] px-1 sm:px-1.5 rounded-xl text-[10.5px] sm:text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-all whitespace-nowrap ${
                  loginSection === 'society'
                    ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-200/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Award className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[var(--brand-primary)] shrink-0" />
                <span>Society</span>
              </button>
              <button
                type="button"
                role="tab"
                data-testid="login-tab-staff"
                aria-selected={loginSection === 'staff'}
                onClick={() => handleSwitchSection('staff')}
                className={`min-h-[38px] px-1 sm:px-1.5 rounded-xl text-[10.5px] sm:text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-all whitespace-nowrap ${
                  loginSection === 'staff'
                    ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-200/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <UserCheck className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[var(--brand-primary)] shrink-0" />
                <span>Staff</span>
              </button>
            </div>

            {/* Editorial Heading */}
            <div>
              <h1 className="login-heading-title font-display text-[21px] sm:text-[23px] lg:text-[24px] font-extrabold tracking-[-0.028em] text-slate-950 leading-tight [text-wrap:balance]">
                {loginSection === 'university'
                  ? 'University Admin Sign-In'
                  : loginSection === 'department'
                    ? 'Department Portal Sign-In'
                    : loginSection === 'society'
                      ? 'Society Portal Sign-In'
                      : 'Staff Portal Sign-In'}
              </h1>
            </div>

            {(loginSection === 'department' || loginSection === 'society') && departmentNotice && (
              <div
                role="alert"
                data-testid="department-forced-logout-banner"
                className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2.5 shadow-2xs"
              >
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span className="flex-1 leading-snug font-medium">{departmentNotice}</span>
                {onClearDepartmentNotice && (
                  <button
                    type="button"
                    onClick={onClearDepartmentNotice}
                    aria-label="Dismiss notice"
                    className="text-amber-700/70 hover:text-amber-900 shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {loginSection === 'staff' && staffNotice && (
              <div
                role="alert"
                data-testid="staff-forced-logout-banner"
                className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2.5 shadow-2xs"
              >
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span className="flex-1 leading-snug font-medium">{staffNotice}</span>
                {onClearStaffNotice && (
                  <button
                    type="button"
                    onClick={onClearStaffNotice}
                    aria-label="Dismiss notice"
                    className="text-amber-700/70 hover:text-amber-900 shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {loginSection === 'university' ? (
              <form
                onSubmit={handleUniversitySubmit}
                className="login-form-stack mt-3.5 sm:mt-4 flex flex-col gap-3"
                noValidate
              >
                {/* Email Field */}
                <div className="login-field-group flex flex-col gap-1">
                  <label
                    htmlFor="admin-login-email"
                    className="block text-[12px] font-semibold text-slate-700"
                  >
                    University Admin Email
                  </label>
                  <div className="group relative flex items-center rounded-xl border border-slate-200/95 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),inset_0_1px_1px_rgba(15,23,42,0.02)] hover:border-slate-300 focus-within:border-[var(--brand-primary)] focus-within:ring-[3.5px] focus-within:ring-[rgba(var(--brand-primary-rgb),0.12)] transition-[border-color,box-shadow] duration-150">
                    <Mail className="w-4 h-4 text-slate-400 group-focus-within:text-[var(--brand-primary)] absolute left-3.5 pointer-events-none transition-colors duration-150" />
                    <input
                      id="admin-login-email"
                      data-testid="login-email-input"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (localError) setLocalError(null);
                        if (authError) onClearError?.();
                      }}
                      placeholder="admin@uetm.edu.pk"
                      className="login-input-control w-full min-h-[42px] sm:min-h-[44px] bg-transparent pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none rounded-xl"
                    />
                    {email.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setEmail('');
                          if (localError) setLocalError(null);
                        }}
                        aria-label="Clear email address"
                        className="absolute right-1.5 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Password Field */}
                <div className="login-field-group flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="admin-login-password"
                      className="block text-[12px] font-semibold text-slate-700"
                    >
                      Password
                    </label>
                    {capsLockOn && (
                      <span className="text-[11px] font-semibold text-amber-700">
                        Caps Lock is on
                      </span>
                    )}
                  </div>
                  <div className="group relative flex items-center rounded-xl border border-slate-200/95 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),inset_0_1px_1px_rgba(15,23,42,0.02)] hover:border-slate-300 focus-within:border-[var(--brand-primary)] focus-within:ring-[3.5px] focus-within:ring-[rgba(var(--brand-primary-rgb),0.12)] transition-[border-color,box-shadow] duration-150">
                    <Lock className="w-4 h-4 text-slate-400 group-focus-within:text-[var(--brand-primary)] absolute left-3.5 pointer-events-none transition-colors duration-150" />
                    <input
                      id="admin-login-password"
                      data-testid="login-password-input"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onKeyDown={handlePasswordKeyEvent}
                      onKeyUp={handlePasswordKeyEvent}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (localError) setLocalError(null);
                        if (authError) onClearError?.();
                      }}
                      placeholder="Enter university admin password"
                      className="login-input-control w-full min-h-[42px] sm:min-h-[44px] bg-transparent pl-10 pr-12 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none rounded-xl"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1.5 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Accessible Error Alert */}
                {displayError && (
                  <div
                    role="alert"
                    data-testid="login-error-alert"
                    className="rounded-xl border border-red-200/90 bg-red-50 px-3 py-2 flex items-start gap-2 text-[11.5px] font-medium text-red-700 leading-snug"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600" />
                    <span>{displayError}</span>
                  </div>
                )}

                {/* Primary Sign-In Button */}
                <div className="pt-0.5">
                  <button
                    type="submit"
                    data-testid="login-submit-btn"
                    disabled={busy}
                    className="login-submit-btn group w-full min-h-[44px] sm:min-h-[46px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] active:scale-[0.99] disabled:opacity-55 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_14px_28px_-10px_rgba(var(--brand-primary-rgb),0.72)] transition-all duration-150 whitespace-nowrap"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Signing in…
                      </>
                    ) : (
                      <>
                        Sign In as University Admin
                        <ArrowRight className="w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5" />
                      </>
                    )}
                  </button>
                </div>

                {/* Quiet Security Assurance Line */}
                <div className="login-assurance-line flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                  <span>Full University Control · Firebase Cloud Auth</span>
                </div>
              </form>
            ) : loginSection === 'department' || loginSection === 'society' ? (
              <form
                onSubmit={handleDepartmentSubmit}
                data-testid={
                  loginSection === 'society' ? 'society-login-form' : 'department-login-form'
                }
                className="login-form-stack mt-3.5 sm:mt-4 flex flex-col gap-3"
                noValidate
              >
                {/* Department or Society Email Field */}
                <div className="login-field-group flex flex-col gap-1">
                  <label
                    htmlFor="dept-login-email"
                    className="block text-[12px] font-semibold text-slate-700"
                  >
                    {loginSection === 'society'
                      ? 'Society Portal Email'
                      : 'Department Portal Email'}
                  </label>
                  <div className="group relative flex items-center rounded-xl border border-slate-200/95 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),inset_0_1px_1px_rgba(15,23,42,0.02)] hover:border-slate-300 focus-within:border-[var(--brand-primary)] focus-within:ring-[3.5px] focus-within:ring-[rgba(var(--brand-primary-rgb),0.12)] transition-[border-color,box-shadow] duration-150">
                    {loginSection === 'society' ? (
                      <Award className="w-4 h-4 text-slate-400 group-focus-within:text-[var(--brand-primary)] absolute left-3.5 pointer-events-none transition-colors duration-150" />
                    ) : (
                      <Building2 className="w-4 h-4 text-slate-400 group-focus-within:text-[var(--brand-primary)] absolute left-3.5 pointer-events-none transition-colors duration-150" />
                    )}
                    <input
                      id="dept-login-email"
                      data-testid={
                        loginSection === 'society' ? 'society-email-input' : 'dept-email-input'
                      }
                      type="email"
                      autoComplete="email"
                      required
                      value={deptEmail}
                      onChange={(e) => {
                        setDeptEmail(e.target.value);
                        if (localError) setLocalError(null);
                      }}
                      placeholder={
                        loginSection === 'society'
                          ? 'society@uetm.edu.pk'
                          : 'department@uetm.edu.pk'
                      }
                      className="login-input-control w-full min-h-[42px] sm:min-h-[44px] bg-transparent pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none rounded-xl"
                    />
                    {deptEmail.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeptEmail('');
                          if (localError) setLocalError(null);
                        }}
                        aria-label={
                          loginSection === 'society'
                            ? 'Clear society email'
                            : 'Clear department email'
                        }
                        className="absolute right-1.5 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Department or Society Password Field */}
                <div className="login-field-group flex flex-col gap-1">
                  <label
                    htmlFor="dept-login-password"
                    className="block text-[12px] font-semibold text-slate-700"
                  >
                    {loginSection === 'society'
                      ? 'Society Portal Password'
                      : 'Department Portal Password'}
                  </label>
                  <div className="group relative flex items-center rounded-xl border border-slate-200/95 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),inset_0_1px_1px_rgba(15,23,42,0.02)] hover:border-slate-300 focus-within:border-[var(--brand-primary)] focus-within:ring-[3.5px] focus-within:ring-[rgba(var(--brand-primary-rgb),0.12)] transition-[border-color,box-shadow] duration-150">
                    <KeyRound className="w-4 h-4 text-slate-400 group-focus-within:text-[var(--brand-primary)] absolute left-3.5 pointer-events-none transition-colors duration-150" />
                    <input
                      id="dept-login-password"
                      data-testid={
                        loginSection === 'society'
                          ? 'society-password-input'
                          : 'dept-password-input'
                      }
                      type={showDeptPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={deptPassword}
                      onChange={(e) => {
                        setDeptPassword(e.target.value);
                        if (localError) setLocalError(null);
                      }}
                      placeholder="Enter university-assigned password"
                      className="login-input-control w-full min-h-[42px] sm:min-h-[44px] bg-transparent pl-10 pr-12 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none rounded-xl"
                    />
                    <button
                      type="button"
                      onClick={() => setShowDeptPassword((v) => !v)}
                      aria-label={showDeptPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1.5 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                    >
                      {showDeptPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Accessible Error Alert */}
                {displayError && (
                  <div
                    role="alert"
                    data-testid="login-error-alert"
                    className="rounded-xl border border-red-200/90 bg-red-50 px-3 py-2 flex items-start gap-2 text-[11.5px] font-medium text-red-700 leading-snug"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600" />
                    <span>{displayError}</span>
                  </div>
                )}

                {/* Primary Sign-In Button */}
                <div className="pt-0.5">
                  <button
                    type="submit"
                    data-testid={
                      loginSection === 'society'
                        ? 'society-login-submit-btn'
                        : 'dept-login-submit-btn'
                    }
                    disabled={busy}
                    className="login-submit-btn group w-full min-h-[44px] sm:min-h-[46px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] active:scale-[0.99] disabled:opacity-55 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_14px_28px_-10px_rgba(var(--brand-primary-rgb),0.72)] transition-all duration-150 whitespace-nowrap"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        {loginSection === 'society'
                          ? 'Opening Society Portal…'
                          : 'Opening Department Portal…'}
                      </>
                    ) : (
                      <>
                        {loginSection === 'society'
                          ? 'Sign In to Society Portal'
                          : 'Sign In to Department Portal'}
                        <ArrowRight className="w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5" />
                      </>
                    )}
                  </button>
                </div>

                {/* Quiet Governance Note */}
                <div className="login-assurance-line flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
                  {loginSection === 'society' ? (
                    <Award className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                  ) : (
                    <Building2 className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                  )}
                  <span>
                    {loginSection === 'society'
                      ? 'Isolated Society workspace · Managed by University Admin'
                      : 'Credentials & logo managed by University Admin'}
                  </span>
                </div>
              </form>
            ) : (
              <form
                onSubmit={handleStaffSubmit}
                data-testid="staff-login-form"
                className="login-form-stack mt-3.5 sm:mt-4 flex flex-col gap-3"
                noValidate
              >
                {/* Staff Username / ID Field */}
                <div className="login-field-group flex flex-col gap-1">
                  <label
                    htmlFor="staff-login-username"
                    className="block text-[12px] font-semibold text-slate-700"
                  >
                    Staff Username / ID
                  </label>
                  <div className="group relative flex items-center rounded-xl border border-slate-200/95 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),inset_0_1px_1px_rgba(15,23,42,0.02)] hover:border-slate-300 focus-within:border-[var(--brand-primary)] focus-within:ring-[3.5px] focus-within:ring-[rgba(var(--brand-primary-rgb),0.12)] transition-[border-color,box-shadow] duration-150">
                    <UserCog className="w-4 h-4 text-slate-400 group-focus-within:text-[var(--brand-primary)] absolute left-3.5 pointer-events-none transition-colors duration-150" />
                    <input
                      id="staff-login-username"
                      data-testid="staff-username-input"
                      type="text"
                      autoComplete="username"
                      required
                      value={staffUsername}
                      onChange={(e) => {
                        setStaffUsername(e.target.value);
                        if (localError) setLocalError(null);
                      }}
                      placeholder="e.g. gate.ali or form.sara"
                      className="login-input-control w-full min-h-[42px] sm:min-h-[44px] bg-transparent pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none rounded-xl"
                    />
                    {staffUsername.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setStaffUsername('');
                          if (localError) setLocalError(null);
                        }}
                        aria-label="Clear staff username"
                        className="absolute right-1.5 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Staff Passcode Field */}
                <div className="login-field-group flex flex-col gap-1">
                  <label
                    htmlFor="staff-login-passcode"
                    className="block text-[12px] font-semibold text-slate-700"
                  >
                    Assigned Passcode
                  </label>
                  <div className="group relative flex items-center rounded-xl border border-slate-200/95 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),inset_0_1px_1px_rgba(15,23,42,0.02)] hover:border-slate-300 focus-within:border-[var(--brand-primary)] focus-within:ring-[3.5px] focus-within:ring-[rgba(var(--brand-primary-rgb),0.12)] transition-[border-color,box-shadow] duration-150">
                    <KeyRound className="w-4 h-4 text-slate-400 group-focus-within:text-[var(--brand-primary)] absolute left-3.5 pointer-events-none transition-colors duration-150" />
                    <input
                      id="staff-login-passcode"
                      data-testid="staff-passcode-input"
                      type={showStaffPasscode ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={staffPasscode}
                      onChange={(e) => {
                        setStaffPasscode(e.target.value);
                        if (localError) setLocalError(null);
                      }}
                      placeholder="Enter staff passcode"
                      className="login-input-control w-full min-h-[42px] sm:min-h-[44px] bg-transparent pl-10 pr-12 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none rounded-xl"
                    />
                    <button
                      type="button"
                      onClick={() => setShowStaffPasscode((v) => !v)}
                      aria-label={showStaffPasscode ? 'Hide staff passcode' : 'Show staff passcode'}
                      className="absolute right-1.5 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                    >
                      {showStaffPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Accessible Error Alert */}
                {displayError && (
                  <div
                    role="alert"
                    data-testid="login-error-alert"
                    className="rounded-xl border border-red-200/90 bg-red-50 px-3 py-2 flex items-start gap-2 text-[11.5px] font-medium text-red-700 leading-snug"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600" />
                    <span>{displayError}</span>
                  </div>
                )}

                {/* Primary Staff Sign-In Button */}
                <div className="pt-0.5">
                  <button
                    type="submit"
                    data-testid="staff-login-submit-btn"
                    disabled={busy}
                    className="login-submit-btn group w-full min-h-[44px] sm:min-h-[46px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] active:scale-[0.99] disabled:opacity-55 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_14px_28px_-10px_rgba(var(--brand-primary-rgb),0.72)] transition-all duration-150 whitespace-nowrap"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Opening Portal…
                      </>
                    ) : (
                      <>
                        Open Assigned Role Portal
                        <ArrowRight className="w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5" />
                      </>
                    )}
                  </button>
                </div>

                {/* Quiet Role Audit Assurance Line */}
                <div className="login-assurance-line flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                  <span>Privacy-scoped portal · Activity logged for Admin</span>
                </div>
              </form>
            )}

            {/* Dedicated One-Tap Student Self-Service Portal Access */}
            {onOpenStudentPortal && (
              <div className="login-student-portal-box mt-3.5 sm:mt-4 pt-3 sm:pt-3.5 border-t border-slate-200/80">
                <button
                  type="button"
                  data-testid="open-student-portal-from-login-btn"
                  onClick={onOpenStudentPortal}
                  className="login-student-portal-btn w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200/95 bg-white hover:border-[var(--brand-primary)] hover:bg-slate-50/70 text-left flex items-center justify-between gap-2.5 transition-colors group"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
                      <GraduationCap className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 truncate">
                        Student Self-Service Portal
                      </p>
                      <p className="text-[10.5px] text-slate-500 truncate">
                        QR passes, attendance, fee receipts &amp; certificates
                      </p>
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[var(--brand-primary)] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>
              </div>
            )}
          </div>

          {/* Quiet Studio Footer */}
          <footer
            data-testid="login-footer"
            className="login-footer-bar mt-2.5 pt-2 border-t border-slate-200/70 text-[10.5px] text-slate-400 shrink-0"
          >
            <StudioCreditBadge context="system" align="center" />
          </footer>
        </main>
      </div>
    </div>
  );
};


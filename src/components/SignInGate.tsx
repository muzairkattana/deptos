import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { DeptSettings } from '../types';
import loginCampusImage from '../assets/images/login_architectural_campus_1795975292899.jpg';

interface SignInGateProps {
  settings: DeptSettings;
  appShortName: string;
  universityLogoUrl: string;
  isSigningIn: boolean;
  authError: string | null;
  onLogin: (email: string, password: string) => Promise<void>;
  onClearError?: () => void;
}

const SUITE_CAPABILITIES = [
  {
    index: '01',
    title: 'Live Cloud Form Engine',
    detail: 'Instant cross-device submissions synced directly to your workspace.',
  },
  {
    index: '02',
    title: 'Multi-Table & Document Extraction',
    detail: 'Separate event tables, universal file imports, and live page scanning.',
  },
  {
    index: '03',
    title: 'Official Verification Passes',
    detail: 'Automatic PNG & PDF badges with scannable QR authenticity codes.',
  },
];

export const SignInGate: React.FC<SignInGateProps> = ({
  settings,
  appShortName,
  universityLogoUrl,
  isSigningIn,
  authError,
  onLogin,
  onClearError,
}) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [heroImageFailed, setHeroImageFailed] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    onClearError?.();

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setLocalError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setLocalError('Enter your password.');
      return;
    }

    try {
      await onLogin(trimmedEmail, password);
    } catch {
      // Error surfaced via authError from FirebaseContext
    }
  };

  const handlePasswordKeyEvent = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (typeof e.getModifierState === 'function') {
      setCapsLockOn(e.getModifierState('CapsLock'));
    }
  };

  const displayError = localError || authError;

  return (
    <div
      data-testid="signin-gate-page"
      className="min-h-screen w-full relative overflow-hidden bg-[#050B18] flex items-center justify-center p-0 sm:p-6 lg:p-10"
    >
      {/* Full-Viewport Ambient Architectural Canvas (visible across all screen sizes) */}
      {!heroImageFailed && (
        <img
          src={loginCampusImage}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          onError={() => setHeroImageFailed(true)}
          className="absolute inset-0 w-full h-full object-cover object-center opacity-25 blur-2xl scale-110 select-none pointer-events-none"
        />
      )}
      <div
        aria-hidden="true"
        className="absolute inset-0 login-grid-pattern opacity-70 pointer-events-none"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(960px 540px at 14% 12%, rgba(var(--brand-primary-rgb), 0.36), transparent 65%), radial-gradient(780px 480px at 88% 88%, rgba(14, 165, 233, 0.22), transparent 64%), linear-gradient(180deg, rgba(5, 11, 24, 0.72) 0%, rgba(5, 11, 24, 0.92) 100%)',
        }}
      />

      {/* Sculpted Architectural Split-Stage Pavilion */}
      <div className="relative z-10 w-full max-w-[1180px] min-h-screen sm:min-h-[680px] lg:min-h-[710px] sm:rounded-[32px] overflow-hidden border-0 sm:border sm:border-white/15 shadow-[0_36px_100px_-24px_rgba(2,6,23,0.85)] grid grid-cols-1 lg:grid-cols-12 bg-white">
        {/* Left Architectural Visual Showcase (Desktop) */}
        <aside className="hidden lg:flex lg:col-span-7 relative overflow-hidden bg-[#071024] text-white flex-col justify-between p-11 xl:p-14">
          {/* Crisp Architectural Campus Atrium Photography */}
          {!heroImageFailed ? (
            <img
              src={loginCampusImage}
              alt={`${settings.universityName} architectural atrium`}
              referrerPolicy="no-referrer"
              onError={() => setHeroImageFailed(true)}
              className="absolute inset-0 w-full h-full object-cover object-center scale-[1.01] select-none pointer-events-none"
            />
          ) : (
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-br from-[#0A1733] via-[#132956] to-[#060D1E]"
            />
          )}

          {/* Luminous top architectural glaze + high-contrast lower scrim */}
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-[#050C1D]/96 via-[#08152E]/58 to-[#060F24]/50"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(560px 360px at 8% 6%, rgba(var(--brand-primary-rgb), 0.34), transparent 72%)',
            }}
          />

          {/* Top Institutional Crest Lockup */}
          <div className="relative z-10 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-12 h-12 rounded-2xl bg-white/95 border border-white/30 p-2 flex items-center justify-center shadow-md shrink-0">
                <img
                  src={universityLogoUrl}
                  alt={`${settings.universityName} logo`}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="min-w-0">
                <p className="font-display text-lg font-bold tracking-tight text-white truncate leading-tight">
                  {appShortName}
                </p>
                <p className="text-xs font-medium text-slate-200/85 truncate mt-0.5">
                  {settings.universityName}
                </p>
              </div>
            </div>
            <span className="text-xs font-medium text-sky-100/80 whitespace-nowrap shrink-0">
              {settings.departmentName}
            </span>
          </div>

          {/* Center-Bottom Editorial Headline + Translucent Glass Architecture Showcase */}
          <div className="relative z-10 space-y-6">
            <div className="space-y-3 max-w-lg">
              <h1 className="font-display text-4xl xl:text-[42px] font-extrabold tracking-[-0.03em] leading-[1.09] text-white [text-wrap:balance]">
                Precision operations for modern departments.
              </h1>
              <p className="text-[14.5px] leading-relaxed text-slate-200/90">
                A centralized administrative suite built for live event registrations, isolated
                record tables, and instant verification passes.
              </p>
            </div>

            {/* Translucent Frosted Glass Architectural Overview Panel */}
            <div className="rounded-2xl bg-[#071226]/72 backdrop-blur-xl border border-white/15 p-5 shadow-[0_20px_50px_-20px_rgba(2,6,23,0.7)]">
              <div className="divide-y divide-white/10">
                {SUITE_CAPABILITIES.map((item) => (
                  <div
                    key={item.index}
                    className="py-3 first:pt-0 last:pb-0 flex items-start gap-4"
                  >
                    <span className="font-mono-tabular text-xs font-semibold text-sky-300/90 pt-0.5 shrink-0">
                      {item.index}.
                    </span>
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-semibold text-white tracking-tight leading-snug">
                        {item.title}
                      </p>
                      <p className="text-xs text-slate-300/85 mt-0.5 leading-relaxed">
                        {item.detail}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </aside>

        {/* Mobile & Split-Pane Architectural Crown Banner (< lg) */}
        <div className="lg:hidden relative overflow-hidden bg-[#071024] text-white px-6 pt-7 pb-8">
          {!heroImageFailed ? (
            <img
              src={loginCampusImage}
              alt={`${settings.universityName} architectural atrium`}
              referrerPolicy="no-referrer"
              onError={() => setHeroImageFailed(true)}
              className="absolute inset-0 w-full h-full object-cover object-center select-none pointer-events-none"
            />
          ) : (
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-br from-[#0A1733] via-[#132956] to-[#060D1E]"
            />
          )}
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-[#050C1D]/95 via-[#07142D]/78 to-[#060F24]/65"
          />
          <div className="relative z-10 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-white/95 border border-white/30 p-1.5 flex items-center justify-center shadow-sm shrink-0">
                <img
                  src={universityLogoUrl}
                  alt={`${settings.universityName} logo`}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="min-w-0">
                <p className="font-display text-base font-bold tracking-tight text-white truncate leading-tight">
                  {appShortName}
                </p>
                <p className="text-xs font-medium text-sky-100/85 truncate mt-0.5">
                  {settings.departmentName}
                </p>
              </div>
            </div>
            <h1 className="font-display text-2xl sm:text-[26px] font-extrabold tracking-[-0.025em] leading-tight text-white [text-wrap:balance]">
              Precision operations for modern departments.
            </h1>
          </div>
        </div>

        {/* Right Sculpted Sign-In Sanctuary */}
        <main className="lg:col-span-5 flex flex-col justify-between login-light-mesh px-6 py-8 sm:px-10 sm:py-10 lg:px-12 xl:px-14">
          {/* Desktop Top Subtle Context Bar */}
          <div className="hidden lg:flex items-center justify-between text-xs text-slate-500">
            <span className="font-semibold text-slate-700">Admin Portal</span>
            <span className="text-slate-400">Authorized Sign-In</span>
          </div>

          {/* Core Sign-In Composition */}
          <div className="w-full max-w-[388px] mx-auto my-auto py-4 sm:py-6 lg:py-4 space-y-7">
            {/* Signature Circulating Orbit Crest + Editorial Heading */}
            <div className="space-y-4">
              <div className="login-crest-orbit w-14 h-14 inline-flex">
                <div className="login-crest-orbit-inner w-full h-full p-2 flex items-center justify-center">
                  <img
                    src={universityLogoUrl}
                    alt={`${settings.universityName} emblem`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <h2 className="font-display text-[26px] sm:text-[28px] font-extrabold tracking-[-0.025em] text-slate-950 leading-tight [text-wrap:balance]">
                  Welcome back
                </h2>
                <p className="text-sm text-slate-500 leading-relaxed">
                  Sign in with your authorized department email and password to access the
                  workspace.
                </p>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-5" noValidate>
              {/* Email Field */}
              <div className="space-y-1.5">
                <label
                  htmlFor="admin-login-email"
                  className="block text-[13px] font-semibold text-slate-700"
                >
                  Email Address
                </label>
                <div className="group relative flex items-center rounded-xl border border-slate-200/95 bg-white shadow-[inset_0_1px_2px_rgba(15,23,42,0.04)] hover:border-slate-300 focus-within:border-[var(--brand-primary)] focus-within:ring-4 focus-within:ring-[rgba(var(--brand-primary-rgb),0.12)] transition-[border-color,box-shadow] duration-150">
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
                    className="w-full min-h-[48px] bg-transparent pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none rounded-xl"
                  />
                  {email.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setEmail('');
                        if (localError) setLocalError(null);
                      }}
                      aria-label="Clear email address"
                      className="absolute right-2 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Password Field */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="admin-login-password"
                    className="block text-[13px] font-semibold text-slate-700"
                  >
                    Password
                  </label>
                  {capsLockOn && (
                    <span className="text-[11px] font-semibold text-amber-700">
                      Caps Lock is on
                    </span>
                  )}
                </div>
                <div className="group relative flex items-center rounded-xl border border-slate-200/95 bg-white shadow-[inset_0_1px_2px_rgba(15,23,42,0.04)] hover:border-slate-300 focus-within:border-[var(--brand-primary)] focus-within:ring-4 focus-within:ring-[rgba(var(--brand-primary-rgb),0.12)] transition-[border-color,box-shadow] duration-150">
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
                    placeholder="Enter your password"
                    className="w-full min-h-[48px] bg-transparent pl-10 pr-12 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none rounded-xl"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1.5 w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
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
                  className="rounded-xl border border-red-200/90 bg-red-50 px-4 py-3 flex items-start gap-2.5 text-xs font-medium text-red-700 leading-relaxed"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                  <span>{displayError}</span>
                </div>
              )}

              {/* Primary Tactile Sign-In Button */}
              <button
                type="submit"
                data-testid="login-submit-btn"
                disabled={isSigningIn}
                className="group w-full min-h-[50px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] active:scale-[0.99] disabled:opacity-55 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_14px_30px_-10px_rgba(var(--brand-primary-rgb),0.72)] transition-all duration-150 whitespace-nowrap"
              >
                {isSigningIn ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Signing in…
                  </>
                ) : (
                  <>
                    Sign In to Workspace
                    <ArrowRight className="w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5" />
                  </>
                )}
              </button>

              {/* Quiet Security Assurance Line */}
              <div className="pt-1 flex items-center justify-center gap-2 text-xs text-slate-500">
                <ShieldCheck className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                <span>Protected by Firebase Authentication</span>
              </div>
            </form>
          </div>

          {/* Quiet Institutional Footer */}
          <footer className="pt-6 border-t border-slate-200/70 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-slate-400">
            <span>Authorized personnel only</span>
            <span className="truncate">{settings.universityName}</span>
          </footer>
        </main>
      </div>
    </div>
  );
};

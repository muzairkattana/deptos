import React, { useState } from 'react';
import { AlertCircle, Eye, EyeOff, Loader2, Lock, Mail } from 'lucide-react';
import type { DeptSettings } from '../types';

interface SignInGateProps {
  settings: DeptSettings;
  appShortName: string;
  universityLogoUrl: string;
  isSigningIn: boolean;
  authError: string | null;
  onLogin: (email: string, password: string) => Promise<void>;
  onClearError?: () => void;
}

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
  const [localError, setLocalError] = useState<string | null>(null);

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

  const displayError = localError || authError;

  return (
    <div
      data-testid="signin-gate-page"
      className="min-h-screen bg-[#F3F5F9] text-slate-900 flex flex-col items-center justify-center px-4 py-10"
    >
      <div className="w-full max-w-[420px] space-y-6">
        {/* Institutional Identity */}
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="w-14 h-14 rounded-2xl border border-[var(--brand-border)] bg-white p-2 flex items-center justify-center shadow-xs">
            <img
              src={universityLogoUrl}
              alt={`${settings.universityName} logo`}
              referrerPolicy="no-referrer"
              className="w-full h-full object-contain"
            />
          </div>
          <div className="space-y-0.5">
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-slate-950">
              {appShortName}
            </h1>
            <p className="text-xs font-medium text-slate-500">
              {settings.departmentName}
            </p>
          </div>
        </div>

        {/* Clean Login-Only Card */}
        <div className="rounded-[24px] bg-white border border-slate-200/90 shadow-[0_20px_50px_-24px_rgba(15,23,42,0.14)] p-6 sm:p-8 space-y-5">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-bold text-slate-950 tracking-tight">
              Admin Login
            </h2>
            <p className="text-xs text-slate-500">
              Sign in with your authorized department credentials.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <label
                htmlFor="admin-login-email"
                className="block text-xs font-semibold text-slate-700"
              >
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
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
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)] transition-colors"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="admin-login-password"
                className="block text-xs font-semibold text-slate-700"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="admin-login-password"
                  data-testid="login-password-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (localError) setLocalError(null);
                    if (authError) onClearError?.();
                  }}
                  placeholder="Enter your password"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white pl-10 pr-11 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)] transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {displayError && (
              <div
                role="alert"
                data-testid="login-error-alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-red-700"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{displayError}</span>
              </div>
            )}

            <button
              type="submit"
              data-testid="login-submit-btn"
              disabled={isSigningIn}
              className="w-full min-h-[46px] rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-55 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-xs transition-colors"
            >
              {isSigningIn ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Signing in…
                </>
              ) : (
                'Sign In'
              )}
            </button>
          </form>
        </div>

        <p className="text-center text-[11px] text-slate-400">
          Authorized access only · {settings.universityName}
        </p>
      </div>
    </div>
  );
};

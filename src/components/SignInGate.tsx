import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  FileSpreadsheet,
  FolderOpen,
  Lock,
  Mail,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import type { DeptSettings } from '../types';
import type { GoogleSignInOptions } from '../firebase';
import {
  getAccountInitials,
  type RememberedGoogleAccount,
} from '../utils/authSession';

interface SignInGateProps {
  settings: DeptSettings;
  appShortName: string;
  universityLogoUrl: string;
  rememberedAccount: RememberedGoogleAccount | null;
  isSigningIn: boolean;
  authError: string | null;
  onSignIn: (opts?: GoogleSignInOptions) => Promise<void>;
  onForgetAccount: () => void;
  onContinueOffline: () => void;
}

const GoogleGLogo: React.FC = () => (
  <svg
    version="1.1"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 48 48"
    className="w-[18px] h-[18px] shrink-0 block"
    aria-hidden="true"
  >
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
    <path fill="none" d="M0 0h48v48H0z" />
  </svg>
);

export const SignInGate: React.FC<SignInGateProps> = ({
  settings,
  appShortName,
  universityLogoUrl,
  rememberedAccount,
  isSigningIn,
  authError,
  onSignIn,
  onForgetAccount,
  onContinueOffline,
}) => {
  const [gmailInput, setGmailInput] = useState(rememberedAccount?.email || '');
  const [localError, setLocalError] = useState<string | null>(null);

  const handleDirectGmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const trimmed = gmailInput.trim();
    if (!trimmed) {
      await onSignIn({ forceAccountPicker: true });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setLocalError('Enter a valid Gmail or Google Workspace email address.');
      return;
    }
    await onSignIn({ loginHint: trimmed });
  };

  const displayError = localError || authError;

  return (
    <div
      data-testid="signin-gate-page"
      className="min-h-screen bg-[#F3F5F9] text-slate-900 flex flex-col justify-between"
    >
      {/* Subtle Top Institutional Header */}
      <header className="w-full max-w-6xl mx-auto px-6 sm:px-10 py-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl border border-[var(--brand-border)] bg-white p-1.5 flex items-center justify-center shrink-0 shadow-2xs">
            <img
              src={universityLogoUrl}
              alt={`${settings.universityName} crest`}
              referrerPolicy="no-referrer"
              className="w-full h-full object-contain"
            />
          </div>
          <span className="font-display text-base font-extrabold tracking-tight text-slate-900 whitespace-nowrap truncate">
            {appShortName}
          </span>
        </div>
        <span className="text-xs font-medium text-slate-500 hidden sm:inline">
          {settings.universityName} · {settings.departmentName}
        </span>
      </header>

      {/* Main 2-Column Security Sign-In Layout */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-6 sm:px-10 py-6 sm:py-10 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-center">
          {/* Left Column: Context & Connected Capabilities */}
          <div className="lg:col-span-6 space-y-6">
            <div className="space-y-3">
              <p className="text-xs font-semibold text-[var(--brand-text-on-soft)]">
                Departmental Security Portal · {settings.departmentName}
              </p>
              <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-950 leading-[1.12] text-balance">
                Sign in with your Gmail account to unlock your workspace
              </h1>
              <p className="text-sm sm:text-[15px] text-slate-600 leading-relaxed max-w-xl">
                Verify your identity once to protect departmental records and connect your Google
                Forms, live responses, Google Sheets, Google Drive, Gmail, and Contacts directly
                inside {appShortName}.
              </p>
            </div>

            <div className="divide-y divide-slate-200/80 border-y border-slate-200/80">
              <div className="py-3.5 flex items-start gap-3.5">
                <FileSpreadsheet className="w-5 h-5 text-[var(--brand-primary)] shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    Google Forms &amp; Live Responses
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Create live forms, browse your own Google Forms, pull every response, and sync
                    changes straight back to Google Sheets.
                  </p>
                </div>
              </div>
              <div className="py-3.5 flex items-start gap-3.5">
                <FolderOpen className="w-5 h-5 text-[var(--brand-primary)] shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    Google Drive Archive &amp; Files
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Browse departmental spreadsheets, forms, and PDFs in Google Drive and archive
                    certificates or backups automatically.
                  </p>
                </div>
              </div>
              <div className="py-3.5 flex items-start gap-3.5">
                <Mail className="w-5 h-5 text-[var(--brand-primary)] shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    Gmail Dispatch &amp; Directory Sync
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Send official QR verification slips and certificates from your Gmail address and
                    import faculty or class rep contacts.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-start gap-2.5 text-xs text-slate-500">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <p>
                Your Google access permissions are held strictly in browser memory during this
                session and cleared immediately when you sign out.
              </p>
            </div>
          </div>

          {/* Right Column: Focal Anchor Sign-In Card */}
          <div className="lg:col-span-6">
            <div className="rounded-[28px] bg-white border border-slate-200/90 shadow-[0_24px_60px_-24px_rgba(15,23,42,0.16)] p-6 sm:p-8 space-y-6">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                  <span>Protected Administrator Sign-In</span>
                </div>
                <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-950 tracking-tight">
                  Access {appShortName}
                </h2>
                <p className="text-xs text-slate-500">
                  Sign in or sign up immediately using the Gmail account signed into your device.
                </p>
              </div>

              {/* Direct One-Click Remembered Account Card */}
              {rememberedAccount && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
                      <UserCheck className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                      Saved Gmail on this browser
                    </span>
                    <button
                      type="button"
                      onClick={onForgetAccount}
                      aria-label="Remove saved Gmail suggestion"
                      className="text-[11px] font-medium text-slate-400 hover:text-slate-700 inline-flex items-center gap-0.5 transition-colors"
                    >
                      <X className="w-3 h-3" />
                      Remove
                    </button>
                  </div>

                  <button
                    type="button"
                    data-testid="signin-remembered-account-btn"
                    disabled={isSigningIn}
                    onClick={() => onSignIn({ loginHint: rememberedAccount.email })}
                    className="w-full min-h-[64px] p-3.5 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/65 hover:bg-[var(--brand-soft-bg)] flex items-center justify-between gap-3 text-left transition-colors disabled:opacity-50"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {rememberedAccount.photoURL ? (
                        <img
                          src={rememberedAccount.photoURL}
                          alt={rememberedAccount.displayName}
                          referrerPolicy="no-referrer"
                          className="w-10 h-10 rounded-full border border-white shrink-0 object-cover"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-[var(--brand-primary)] text-white text-xs font-bold flex items-center justify-center shrink-0">
                          {getAccountInitials(
                            rememberedAccount.displayName,
                            rememberedAccount.email
                          )}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-900 truncate">
                          Continue as {rememberedAccount.displayName}
                        </p>
                        <p className="text-xs text-slate-600 truncate">{rememberedAccount.email}</p>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                  </button>
                </div>
              )}

              {/* Official Google Sign-In Button */}
              <div className="space-y-3">
                <button
                  type="button"
                  data-testid="signin-google-primary-btn"
                  disabled={isSigningIn}
                  onClick={() => onSignIn({ forceAccountPicker: true })}
                  className="gsi-material-button w-full !h-12 !rounded-xl !text-sm !font-semibold !border-slate-300 hover:!border-slate-400 shadow-2xs disabled:opacity-55"
                >
                  <div className="gsi-material-button-content-wrapper">
                    <div className="gsi-material-button-icon">
                      <GoogleGLogo />
                    </div>
                    <span className="gsi-material-button-contents">
                      {isSigningIn
                        ? 'Connecting your Google Account…'
                        : rememberedAccount
                          ? 'Sign in with another Google account'
                          : 'Sign in with Google'}
                    </span>
                  </div>
                </button>
              </div>

              {/* Direct Gmail Address Hint Form */}
              <form onSubmit={handleDirectGmailSubmit} className="space-y-2.5 pt-2 border-t border-slate-100">
                <label
                  htmlFor="direct-gmail-input"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Or sign in directly with a specific Gmail address
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="direct-gmail-input"
                    data-testid="signin-gmail-hint-input"
                    type="email"
                    autoComplete="email"
                    value={gmailInput}
                    onChange={(e) => {
                      setGmailInput(e.target.value);
                      if (localError) setLocalError(null);
                    }}
                    placeholder="yourname@gmail.com"
                    className="flex-1 min-h-[42px] rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                  <button
                    type="submit"
                    data-testid="signin-direct-gmail-btn"
                    disabled={isSigningIn}
                    className="min-h-[42px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    Continue
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="text-[11px] text-slate-500">
                  Pre-selects your Gmail account in Google&apos;s secure sign-in window so you can
                  sign in or register in one click.
                </p>
              </form>

              {displayError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-red-700"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{displayError}</span>
                </div>
              )}

              {/* Offline Local Preview Escape Hatch */}
              <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  Working offline or previewing local records?
                </span>
                <button
                  type="button"
                  data-testid="signin-continue-offline-btn"
                  onClick={onContinueOffline}
                  className="text-xs font-semibold text-slate-700 hover:text-[var(--brand-primary)] underline underline-offset-4 self-start sm:self-auto whitespace-nowrap transition-colors"
                >
                  Continue in local preview
                </button>
              </div>
            </div>
          </div>
        </div>
      </main>

      <footer className="w-full max-w-6xl mx-auto px-6 sm:px-10 py-5 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2">
        <span>{settings.universityName}</span>
        <span>Google Forms · Google Sheets · Google Drive · Gmail</span>
      </footer>
    </div>
  );
};

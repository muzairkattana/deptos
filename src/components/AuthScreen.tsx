import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Check,
  Copy,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Sparkles,
  User,
  UserPlus,
} from 'lucide-react';
import type {
  WorkspaceAccount,
  WorkspacePersistedData,
  WorkspaceRole,
  WorkspaceSession,
} from '../types';
import { DEFAULT_UNIVERSITY_LOGO_PATH } from '../data/seedData';
import { computeUniversityShortName } from '../utils/brandingEngine';
import { OrgDB } from '../services/orgDb';

type AuthMode = 'signin' | 'signup' | 'forgot';

interface AuthScreenProps {
  onAuthenticated: (
    session: WorkspaceSession,
    data: WorkspacePersistedData,
    options?: { recoveryCode?: string }
  ) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<AuthMode>('signin');
  const [existingWorkspaces, setExistingWorkspaces] = useState<WorkspaceAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  // Sign In fields
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Create Organization fields
  const [orgName, setOrgName] = useState('');
  const [deptName, setDeptName] = useState('');
  const [tagline, setTagline] = useState('');
  const [fullName, setFullName] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [signupRole, setSignupRole] = useState<WorkspaceRole>('Admin');

  // Forgot Password fields
  const [forgotEmail, setForgotEmail] = useState('');
  const [recoveryInput, setRecoveryInput] = useState('');
  const [newPassword, setNewPassword] = useState('');

  // Recovery code confirmation step after creating an organization
  const [pendingOnboarding, setPendingOnboarding] = useState<{
    session: WorkspaceSession;
    data: WorkspacePersistedData;
    recoveryCode: string;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    OrgDB.listWorkspaces()
      .then((list) => setExistingWorkspaces(list.filter((w) => !w.isDemo)))
      .catch(() => setExistingWorkspaces([]));
  }, []);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMessage('');
    setLoading(true);
    try {
      const result = await OrgDB.login(loginEmail, loginPassword);
      onAuthenticated(result.session, result.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMessage('');
    setLoading(true);
    try {
      const result = await OrgDB.registerOrganization({
        fullName,
        email: signupEmail,
        password: signupPassword,
        organizationName: orgName,
        departmentName: deptName,
        tagline,
        role: signupRole,
      });
      setPendingOnboarding({
        session: result.session,
        data: result.data,
        recoveryCode: result.recoveryCode,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create organization workspace.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMessage('');
    setLoading(true);
    try {
      await OrgDB.resetPasswordWithRecoveryCode(forgotEmail, recoveryInput, newPassword);
      setInfoMessage('Password updated successfully. You can now sign in with your new password.');
      setLoginEmail(forgotEmail.trim());
      setLoginPassword('');
      setMode('signin');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setLoading(false);
    }
  };

  const handleDemoLaunch = async () => {
    setError('');
    setLoading(true);
    try {
      const result = await OrgDB.enterDemoWorkspace();
      onAuthenticated(result.session, result.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to launch demo workspace.');
    } finally {
      setLoading(false);
    }
  };

  const copyRecoveryCode = async () => {
    if (!pendingOnboarding) return;
    try {
      await navigator.clipboard.writeText(pendingOnboarding.recoveryCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Ignore clipboard denial
    }
  };

  // Recovery Code step right after organization signup
  if (pendingOnboarding) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-[28px] bg-white border border-slate-200 shadow-xl p-6 sm:p-7 space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] border border-[var(--brand-border)] flex items-center justify-center">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Workspace Created</h1>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Your isolated workspace for{' '}
              <strong>{pendingOnboarding.data.settings.departmentName}</strong> at{' '}
              <strong>{pendingOnboarding.data.settings.universityName}</strong> is ready in IndexedDB.
              Save this recovery code to reset your password anytime.
            </p>
          </div>

          <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Workspace Recovery Code
              </p>
              <p
                data-testid="recovery-code-value"
                className="text-lg font-mono-tabular font-bold text-slate-900 mt-0.5"
              >
                {pendingOnboarding.recoveryCode}
              </p>
            </div>
            <button
              type="button"
              onClick={copyRecoveryCode}
              className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
            >
              {copiedCode ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
              {copiedCode ? 'Copied' : 'Copy'}
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              onAuthenticated(pendingOnboarding.session, pendingOnboarding.data, {
                recoveryCode: pendingOnboarding.recoveryCode,
              })
            }
            className="w-full min-h-[48px] rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
          >
            Enter Organization Workspace
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left Brand Overview Panel */}
        <section className="lg:col-span-5 rounded-[28px] bg-white border border-slate-200/90 p-6 sm:p-8 flex flex-col justify-between shadow-[0_10px_34px_-16px_rgba(15,23,42,0.08)]">
          <div className="space-y-6">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-2xl border border-[var(--brand-border)] bg-white p-1 flex items-center justify-center shrink-0 shadow-2xs">
                <img
                  src={DEFAULT_UNIVERSITY_LOGO_PATH}
                  alt="University workspace emblem"
                  className="w-full h-full object-contain"
                />
              </div>
              <div>
                <span className="font-display text-lg font-bold text-slate-900 block leading-tight">
                  {orgName.trim() ? computeUniversityShortName(orgName) : 'CampusOS'}
                </span>
                <span className="text-xs font-medium text-[var(--brand-text-on-soft)]">
                  Installable Multi-Tenant University &amp; Dept App
                </span>
              </div>
            </div>

            <div className="space-y-3">
              <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight leading-tight">
                Run any department, society, or institution independently.
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                Create an isolated workspace with unlimited forms &amp; records in IndexedDB,
                auto-adaptive logo theming, automated certificate generation &amp; email delivery,
                and your own universal cloud connector.
              </p>
            </div>

            <div className="space-y-2.5 pt-1">
              {[
                'Zero hardcoded institution data — 100% custom branding & dynamic app icon',
                'Unlimited responses with live Open/Pause/Close & duplicate protection',
                'Interactive Certificate Studio with auto-fit participant names & QR codes',
                'Connect your own Google Workspace, Apps Script, or Webhook backend',
              ].map((item) => (
                <div key={item} className="flex items-start gap-2.5 text-xs text-slate-700">
                  <span className="w-5 h-5 rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] flex items-center justify-center shrink-0 mt-0.5">
                    <Check className="w-3.5 h-3.5" />
                  </span>
                  <span className="leading-relaxed">{item}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-8 pt-5 border-t border-slate-100 space-y-3">
            <button
              type="button"
              onClick={handleDemoLaunch}
              disabled={loading}
              className="w-full min-h-[48px] px-4 rounded-2xl bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-primary)] text-[var(--brand-text-on-soft)] hover:text-white border border-[var(--brand-border)] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Sparkles className="w-4 h-4" />
              Try Demo Workspace
            </button>
            <p className="text-[11px] text-slate-500 text-center">
              Explores an isolated sample institution (Horizon Institute of Technology) with pre-built
              forms, records, and certificate templates.
            </p>
          </div>
        </section>

        {/* Right Auth Card */}
        <section className="lg:col-span-7 rounded-[28px] bg-white border border-slate-200/90 p-6 sm:p-8 shadow-[0_10px_34px_-16px_rgba(15,23,42,0.08)] flex flex-col justify-between">
          <div className="space-y-6">
            {/* Mode Switcher */}
            <div
              role="tablist"
              aria-label="Workspace authentication modes"
              className="inline-flex p-1 rounded-2xl bg-slate-100 border border-slate-200/70"
            >
              {(
                [
                  { id: 'signin', label: 'Sign In' },
                  { id: 'signup', label: 'Create Organization' },
                  { id: 'forgot', label: 'Forgot Password' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === tab.id}
                  onClick={() => {
                    setMode(tab.id);
                    setError('');
                    setInfoMessage('');
                  }}
                  className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
                    mode === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-medium text-red-700"
              >
                {error}
              </div>
            )}

            {infoMessage && (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-medium text-emerald-800">
                {infoMessage}
              </div>
            )}

            {/* Sign In Form */}
            {mode === 'signin' && (
              <form onSubmit={handleSignIn} className="space-y-4">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">Sign in to your organization</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Access your isolated forms, participant records, certificates, and branding.
                  </p>
                </div>

                <div>
                  <label htmlFor="auth-login-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Work / Institutional Email
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-login-email"
                      type="email"
                      required
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      placeholder="admin@organization.edu"
                      className="w-full min-h-[46px] pl-10 pr-3.5 rounded-xl border border-slate-200 bg-slate-50/60 focus:bg-white text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="auth-login-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-login-password"
                      type="password"
                      required
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="Enter your workspace password"
                      className="w-full min-h-[46px] pl-10 pr-3.5 rounded-xl border border-slate-200 bg-slate-50/60 focus:bg-white text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => setMode('forgot')}
                    className="font-semibold text-[var(--brand-primary)] hover:underline"
                  >
                    Forgot password?
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('signup')}
                    className="font-semibold text-slate-600 hover:text-slate-900"
                  >
                    Need a new workspace?
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[48px] rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  {loading ? 'Signing in…' : 'Sign In to Workspace'}
                  <ArrowRight className="w-4 h-4" />
                </button>

                {existingWorkspaces.length > 0 && (
                  <div className="pt-4 border-t border-slate-100 space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Organizations on this Device
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {existingWorkspaces.map((ws) => (
                        <button
                          key={ws.id}
                          type="button"
                          onClick={() => setLoginEmail(ws.ownerEmail)}
                          className="rounded-xl border border-slate-200 hover:border-[var(--brand-primary)] bg-slate-50/70 p-3 text-left transition-colors"
                        >
                          <p className="text-xs font-bold text-slate-900 truncate">{ws.name}</p>
                          <p className="text-[11px] text-slate-500 truncate">{ws.departmentName}</p>
                          <p className="text-[10px] font-mono-tabular text-slate-400 truncate mt-0.5">
                            {ws.ownerEmail}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </form>
            )}

            {/* Create Organization / Sign Up Form */}
            {mode === 'signup' && (
              <form onSubmit={handleCreateOrg} className="space-y-4">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">Create Organization Workspace</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Set up a completely independent tenant with your own branding, forms, and team roles.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="auth-org-name" className="block text-xs font-semibold text-slate-700 mb-1">
                      Organization / University Name *
                    </label>
                    <div className="relative">
                      <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="auth-org-name"
                        type="text"
                        required
                        value={orgName}
                        onChange={(e) => setOrgName(e.target.value)}
                        placeholder="e.g., Summit University"
                        className="w-full min-h-[44px] pl-9 pr-3 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="auth-dept-name" className="block text-xs font-semibold text-slate-700 mb-1">
                      Department / Society / Unit *
                    </label>
                    <input
                      id="auth-dept-name"
                      type="text"
                      required
                      value={deptName}
                      onChange={(e) => setDeptName(e.target.value)}
                      placeholder="e.g., Department of Robotics"
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="auth-tagline" className="block text-xs font-semibold text-slate-700 mb-1">
                    Tagline / Subtitle (Optional)
                  </label>
                  <input
                    id="auth-tagline"
                    type="text"
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                    placeholder="e.g., Advancing Applied Engineering & Student Innovation"
                    className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="auth-full-name" className="block text-xs font-semibold text-slate-700 mb-1">
                      Your Full Name *
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="auth-full-name"
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Dr. Sarah Ahmed"
                        className="w-full min-h-[44px] pl-9 pr-3 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="auth-role" className="block text-xs font-semibold text-slate-700 mb-1">
                      Workspace Role
                    </label>
                    <select
                      id="auth-role"
                      value={signupRole}
                      onChange={(e) => setSignupRole(e.target.value as WorkspaceRole)}
                      className="w-full min-h-[44px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                    >
                      <option value="Admin">Admin (Full Control)</option>
                      <option value="Coordinator">Coordinator (Forms &amp; Records)</option>
                      <option value="Viewer">Viewer (Read-Only)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="auth-signup-email" className="block text-xs font-semibold text-slate-700 mb-1">
                      Email Address *
                    </label>
                    <input
                      id="auth-signup-email"
                      type="email"
                      required
                      value={signupEmail}
                      onChange={(e) => setSignupEmail(e.target.value)}
                      placeholder="coordinator@university.edu"
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                    />
                  </div>
                  <div>
                    <label htmlFor="auth-signup-password" className="block text-xs font-semibold text-slate-700 mb-1">
                      Password (min 6 chars) *
                    </label>
                    <input
                      id="auth-signup-password"
                      type="password"
                      required
                      minLength={6}
                      value={signupPassword}
                      onChange={(e) => setSignupPassword(e.target.value)}
                      placeholder="Create a secure password"
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[48px] rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <UserPlus className="w-4 h-4" />
                  {loading ? 'Provisioning Workspace…' : 'Create Organization Workspace'}
                </button>
              </form>
            )}

            {/* Forgot Password Form */}
            {mode === 'forgot' && (
              <form onSubmit={handleResetPassword} className="space-y-4">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">Reset Workspace Password</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Enter your email and the Recovery Code generated when your workspace was created.
                  </p>
                </div>

                <div>
                  <label htmlFor="auth-forgot-email" className="block text-xs font-semibold text-slate-700 mb-1">
                    Account Email
                  </label>
                  <input
                    id="auth-forgot-email"
                    type="email"
                    required
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    placeholder="admin@organization.edu"
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                </div>

                <div>
                  <label htmlFor="auth-recovery-code" className="block text-xs font-semibold text-slate-700 mb-1">
                    Recovery Code
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-recovery-code"
                      type="text"
                      required
                      value={recoveryInput}
                      onChange={(e) => setRecoveryInput(e.target.value)}
                      placeholder="ORG-XXXX-XXXX"
                      className="w-full min-h-[44px] pl-9 pr-3 rounded-xl border border-slate-200 text-sm font-mono-tabular uppercase text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="auth-new-password" className="block text-xs font-semibold text-slate-700 mb-1">
                    New Password (min 6 chars)
                  </label>
                  <input
                    id="auth-new-password"
                    type="password"
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter your new password"
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[48px] rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <KeyRound className="w-4 h-4" />
                  {loading ? 'Updating Password…' : 'Reset Password'}
                </button>
              </form>
            )}
          </div>

          <p className="text-[11px] text-slate-400 mt-6 pt-4 border-t border-slate-100">
            Credentials use PBKDF2-SHA256 salted hashing locally in IndexedDB. Connect your own
            Google Workspace or external API endpoint anytime inside Settings.
          </p>
        </section>
      </div>
    </div>
  );
};

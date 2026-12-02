import React, { useMemo, useState } from 'react';
import {
  Activity,
  Battery,
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Eye,
  EyeOff,
  FilePlus2,
  Globe,
  KeyRound,
  Layers,
  LogOut,
  Monitor,
  PauseCircle,
  PlayCircle,
  Plus,
  Power,
  RefreshCw,
  Shield,
  Smartphone,
  Sparkles,
  Tablet,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Wifi,
} from 'lucide-react';
import type { DeptForm, StaffAccount, StaffActiveDevice, StaffRoleId } from '../types';
import {
  STAFF_ROLE_DEFINITIONS,
  STAFF_ROLE_LIST,
  SUGGESTED_FUTURE_ROLES,
  hashStaffPasscode,
  normalizeStaffUsername,
} from '../utils/staffRoles';
import { formatRelativeSeen, getDevicesForStaffAccount } from '../utils/deviceTelemetry';

interface StaffAccessManagerProps {
  accounts: StaffAccount[];
  forms: DeptForm[];
  activeDevices?: StaffActiveDevice[];
  isRefreshingDevices?: boolean;
  onRefreshDevices?: () => void;
  onRevokeDevice?: (device: StaffActiveDevice) => Promise<void> | void;
  onRevokeAllDevices?: (account: StaffAccount) => Promise<void> | void;
  onSaveAccounts: (nextAccounts: StaffAccount[]) => void;
  onOpenStaffLoginPreview?: () => void;
  onOpenLogs?: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const ROLE_ICON: Record<StaffRoleId, React.ComponentType<{ className?: string }>> = {
  attendance_officer: UserCheck,
  form_creator: FilePlus2,
  event_coordinator: Layers,
};

function renderBatteryPill(level: number | null, charging: boolean | null) {
  if (level === null || level === undefined) {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/80 text-[11px] font-medium"
        title="Some browsers (such as iOS Safari) do not share battery percentage"
      >
        <Battery className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        Battery N/A
      </span>
    );
  }
  const isLow = level <= 20 && !charging;
  const isMid = level > 20 && level <= 50 && !charging;
  const tone = charging
    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : isLow
      ? 'bg-red-50 text-red-700 border-red-200'
      : isMid
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-emerald-50/80 text-emerald-700 border-emerald-200/80';
  const Icon = charging
    ? BatteryCharging
    : isLow
      ? BatteryLow
      : isMid
        ? BatteryMedium
        : BatteryFull;

  return (
    <span
      data-testid="device-battery-badge"
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold font-mono-tabular ${tone}`}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" />
      {level}%{charging ? ' · Charging' : ''}
    </span>
  );
}

function getDeviceTypeIcon(deviceType: StaffActiveDevice['deviceType']) {
  if (deviceType === 'mobile') return Smartphone;
  if (deviceType === 'tablet') return Tablet;
  return Monitor;
}

export const StaffAccessManager: React.FC<StaffAccessManagerProps> = ({
  accounts,
  forms,
  activeDevices = [],
  isRefreshingDevices = false,
  onRefreshDevices,
  onRevokeDevice,
  onRevokeAllDevices,
  onSaveAccounts,
  onOpenStaffLoginPreview,
  onOpenLogs,
  onToast,
}) => {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [passcode, setPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [role, setRole] = useState<StaffRoleId>('attendance_officer');
  const [scopeAllForms, setScopeAllForms] = useState(true);
  const [selectedFormIds, setSelectedFormIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  // Inline passcode reset state
  const [resetTargetId, setResetTargetId] = useState<string | null>(null);
  const [resetPasscode, setResetPasscode] = useState('');
  const [savingReset, setSavingReset] = useState(false);

  // Active device collapse overrides & busy revocation tracking
  const [collapsedAccounts, setCollapsedAccounts] = useState<Record<string, boolean>>({});
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const [revokingAllStaffId, setRevokingAllStaffId] = useState<string | null>(null);

  const selectedRoleDef = STAFF_ROLE_DEFINITIONS[role];

  const totalOnlineDevices = useMemo(() => {
    const matchedIds = new Set<string>();
    for (const acct of accounts) {
      for (const dev of getDevicesForStaffAccount(activeDevices, acct)) {
        matchedIds.add(dev.sessionId);
      }
    }
    return matchedIds.size;
  }, [accounts, activeDevices]);

  const handleRevokeSingle = async (device: StaffActiveDevice) => {
    if (!onRevokeDevice) return;
    setRevokingSessionId(device.sessionId);
    try {
      await onRevokeDevice(device);
    } finally {
      setRevokingSessionId((prev) => (prev === device.sessionId ? null : prev));
    }
  };

  const handleRevokeAll = async (acct: StaffAccount) => {
    if (!onRevokeAllDevices) return;
    setRevokingAllStaffId(acct.id);
    try {
      await onRevokeAllDevices(acct);
    } finally {
      setRevokingAllStaffId((prev) => (prev === acct.id ? null : prev));
    }
  };

  const handleToggleFormScope = (formId: string) => {
    setSelectedFormIds((prev) =>
      prev.includes(formId) ? prev.filter((id) => id !== formId) : [...prev, formId]
    );
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanUsername = normalizeStaffUsername(username);
    const cleanPasscode = passcode.trim();

    if (!cleanName) {
      onToast('Enter the staff member’s full name.', 'warning');
      return;
    }
    if (!cleanUsername || cleanUsername.length < 3) {
      onToast('Enter a Staff Username / ID (at least 3 letters/numbers).', 'warning');
      return;
    }
    if (accounts.some((a) => normalizeStaffUsername(a.username) === cleanUsername)) {
      onToast(`Username "${cleanUsername}" is already assigned. Choose another ID.`, 'warning');
      return;
    }
    if (cleanPasscode.length < 4) {
      onToast('Passcode must be at least 4 characters.', 'warning');
      return;
    }

    setCreating(true);
    try {
      const { passcodeHash, passcodeSalt } = await hashStaffPasscode(cleanPasscode);
      const newAccount: StaffAccount = {
        id: `staff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        username: cleanUsername,
        role,
        passcodeHash,
        passcodeSalt,
        assignedFormIds: scopeAllForms ? [] : selectedFormIds,
        active: true,
        createdAt: new Date().toISOString(),
      };
      onSaveAccounts([newAccount, ...accounts]);
      setName('');
      setUsername('');
      setPasscode('');
      setScopeAllForms(true);
      setSelectedFormIds([]);
      onToast(
        `Granted ${STAFF_ROLE_DEFINITIONS[role].label} access to ${cleanName} (@${cleanUsername}).`,
        'success'
      );
    } catch {
      onToast('Could not create staff access right now. Please try again.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = (acct: StaffAccount) => {
    const next = accounts.map((a) =>
      a.id === acct.id ? { ...a, active: !a.active } : a
    );
    onSaveAccounts(next);
    onToast(
      acct.active
        ? `Paused portal access for ${acct.name}.`
        : `Restored portal access for ${acct.name}.`,
      'info'
    );
  };

  const handleChangeRole = (acct: StaffAccount, nextRole: StaffRoleId) => {
    if (acct.role === nextRole) return;
    const next = accounts.map((a) =>
      a.id === acct.id ? { ...a, role: nextRole } : a
    );
    onSaveAccounts(next);
    onToast(
      `Updated ${acct.name} to ${STAFF_ROLE_DEFINITIONS[nextRole].label}.`,
      'success'
    );
  };

  const handleSaveResetPasscode = async (acct: StaffAccount) => {
    const clean = resetPasscode.trim();
    if (clean.length < 4) {
      onToast('New passcode must be at least 4 characters.', 'warning');
      return;
    }
    setSavingReset(true);
    try {
      const { passcodeHash, passcodeSalt } = await hashStaffPasscode(clean);
      const next = accounts.map((a) =>
        a.id === acct.id ? { ...a, passcodeHash, passcodeSalt } : a
      );
      onSaveAccounts(next);
      setResetTargetId(null);
      setResetPasscode('');
      onToast(`Updated passcode for ${acct.name} (@${acct.username}).`, 'success');
    } catch {
      onToast('Could not update passcode. Please try again.', 'error');
    } finally {
      setSavingReset(false);
    }
  };

  const handleDeleteAccount = (acct: StaffAccount) => {
    onSaveAccounts(accounts.filter((a) => a.id !== acct.id));
    onToast(`Removed staff access for ${acct.name}.`, 'info');
  };

  return (
    <section
      data-testid="staff-access-manager-section"
      className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5"
    >
      <div className="border-b border-slate-100 pb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-[var(--brand-primary)]" />
            4. Staff Roles &amp; Delegated Portal Access
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">
            Give team members separate sign-in credentials on the <strong>Staff Portal</strong> tab of the login page. Each role strictly hides private student records and logs every action below.
          </p>
        </div>
        {onOpenStaffLoginPreview && (
          <button
            type="button"
            data-testid="open-staff-login-portal-btn"
            onClick={onOpenStaffLoginPreview}
            className="min-h-[38px] px-3.5 rounded-xl bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-primary)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors shrink-0"
          >
            <KeyRound className="w-3.5 h-3.5" />
            Open Staff Login Page
          </button>
        )}
      </div>

      {/* Add Staff Member Form */}
      <form
        onSubmit={handleCreateAccount}
        data-testid="create-staff-account-form"
        className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5 space-y-4"
      >
        <div className="flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-[var(--brand-primary)]" />
          <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
            Grant New Role Access
          </h3>
        </div>

        {/* Role Selector Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {STAFF_ROLE_LIST.map((roleDef) => {
            const Icon = ROLE_ICON[roleDef.id];
            const selected = role === roleDef.id;
            return (
              <button
                key={roleDef.id}
                type="button"
                data-testid={`select-staff-role-${roleDef.id}`}
                onClick={() => setRole(roleDef.id)}
                className={`text-left rounded-xl border p-3.5 transition-all ${
                  selected
                    ? 'bg-white border-[var(--brand-primary)] ring-2 ring-[rgba(var(--brand-primary-rgb),0.14)] shadow-2xs'
                    : 'bg-white/70 border-slate-200 hover:bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      selected
                        ? 'bg-[var(--brand-primary)] text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </span>
                  {selected && (
                    <CheckCircle2 className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                  )}
                </div>
                <p className="mt-2.5 text-xs font-bold text-slate-900">{roleDef.label}</p>
                <p className="mt-1 text-[11px] text-slate-600 leading-snug">
                  {roleDef.description}
                </p>
              </button>
            );
          })}
        </div>

        <div className="rounded-xl bg-[var(--brand-soft-bg)]/60 border border-[var(--brand-border)] px-3.5 py-2.5 text-[11.5px] text-slate-700 flex items-start gap-2">
          <Shield className="w-4 h-4 text-[var(--brand-primary)] shrink-0 mt-0.5" />
          <span>{selectedRoleDef.privacyNote}</span>
        </div>

        {/* Name, Username, Passcode */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="staff-new-name" className="block text-xs font-semibold text-slate-700 mb-1">
              Person Full Name
            </label>
            <input
              id="staff-new-name"
              data-testid="staff-create-name-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Ali Hassan"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="staff-new-username" className="block text-xs font-semibold text-slate-700 mb-1">
              Login Username / ID
            </label>
            <input
              id="staff-new-username"
              data-testid="staff-create-username-input"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g., gate.ali"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-mono-tabular text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="staff-new-passcode" className="block text-xs font-semibold text-slate-700 mb-1">
              Passcode (min 4 chars)
            </label>
            <div className="relative flex items-center">
              <input
                id="staff-new-passcode"
                data-testid="staff-create-passcode-input"
                type={showPasscode ? 'text' : 'password'}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="e.g., 4829"
                className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white pl-3 pr-10 text-sm font-mono-tabular text-slate-900"
              />
              <button
                type="button"
                onClick={() => setShowPasscode((v) => !v)}
                aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                className="absolute right-1.5 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700"
              >
                {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        {/* Optional Event Form Scope */}
        {forms.length > 0 && role !== 'form_creator' && (
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800">
                Allowed Forms for Attendance
              </span>
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setScopeAllForms(true)}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    scopeAllForms ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  All Forms
                </button>
                <button
                  type="button"
                  onClick={() => setScopeAllForms(false)}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    !scopeAllForms ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  Specific Forms
                </button>
              </div>
            </div>
            {!scopeAllForms && (
              <div className="flex flex-wrap gap-2 pt-1">
                {forms.map((f) => {
                  const picked = selectedFormIds.includes(f.id);
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => handleToggleFormScope(f.id)}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                        picked
                          ? 'bg-[var(--brand-soft-bg)] border-[var(--brand-primary)] text-[var(--brand-text-on-soft)] font-semibold'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {f.title}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-[11px] text-slate-500">
            Passcodes are cryptographically hashed before storage — share credentials directly with the assigned person.
          </p>
          <button
            type="submit"
            data-testid="staff-create-submit-btn"
            disabled={creating}
            className="min-h-[42px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors"
          >
            <Plus className="w-4 h-4" />
            {creating ? 'Granting Access…' : 'Create Staff Account'}
          </button>
        </div>
      </form>

      {/* Active Staff Accounts List */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wide">
              Authorized Staff Accounts ({accounts.length})
            </h3>
            <span
              data-testid="total-active-staff-devices-badge"
              className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-md border ${
                totalOnlineDevices > 0
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  totalOnlineDevices > 0 ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                }`}
              />
              {totalOnlineDevices === 1
                ? '1 Active Device Online'
                : `${totalOnlineDevices} Active Devices Online`}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {onOpenLogs && (
              <button
                type="button"
                data-testid="staff-manager-open-logs-btn"
                onClick={onOpenLogs}
                className="min-h-[32px] px-2.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/60 hover:bg-[var(--brand-primary)] text-[var(--brand-text-on-soft)] hover:text-white text-[11.5px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Activity className="w-3.5 h-3.5" />
                Full Logs &amp; Devices
              </button>
            )}
            {onRefreshDevices && (
              <button
                type="button"
                data-testid="refresh-staff-devices-btn"
                onClick={onRefreshDevices}
                disabled={isRefreshingDevices}
                className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11.5px] font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingDevices ? 'animate-spin' : ''}`} />
                Refresh Devices
              </button>
            )}
          </div>
        </div>

        {accounts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-6 text-center text-xs text-slate-500">
            No delegated staff accounts yet. Create an <strong>Attendance Officer</strong>,{' '}
            <strong>Form Creator</strong>, or <strong>Attendance + Form Creator</strong> above.
          </div>
        ) : (
          <ul className="space-y-3" data-testid="staff-accounts-list">
            {accounts.map((acct) => {
              const roleDef = STAFF_ROLE_DEFINITIONS[acct.role];
              const Icon = ROLE_ICON[acct.role];
              const isResetting = resetTargetId === acct.id;
              const acctDevices = getDevicesForStaffAccount(activeDevices, acct);
              const devicesExpanded = acctDevices.length > 0 && !collapsedAccounts[acct.id];
              return (
                <li
                  key={acct.id}
                  data-testid={`staff-account-card-${acct.username}`}
                  className={`rounded-xl border p-3.5 sm:p-4 transition-colors ${
                    acct.active
                      ? 'bg-white border-slate-200'
                      : 'bg-slate-50/80 border-slate-200/80 opacity-80'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          acct.active
                            ? 'bg-[var(--brand-soft-bg)] text-[var(--brand-primary)] border border-[var(--brand-border)]'
                            : 'bg-slate-200 text-slate-500'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-bold text-slate-900 truncate">{acct.name}</p>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(acct.username).catch(() => {});
                              onToast(`Copied Staff Username "${acct.username}".`, 'info');
                            }}
                            title="Copy exact Staff Username"
                            className="inline-flex items-center gap-1 text-xs font-mono-tabular text-slate-600 hover:text-[var(--brand-primary)] transition-colors"
                          >
                            <span>{acct.username}</span>
                            <Copy className="w-3 h-3 opacity-70" />
                          </button>
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${
                              acct.active
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {acct.active ? 'Active' : 'Paused'}
                          </span>
                          <button
                            type="button"
                            data-testid={`staff-device-count-${acct.username}`}
                            onClick={() => {
                              if (acctDevices.length === 0) return;
                              setCollapsedAccounts((prev) => ({
                                ...prev,
                                [acct.id]: !prev[acct.id],
                              }));
                            }}
                            className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md border transition-colors ${
                              acctDevices.length > 0
                                ? 'bg-sky-50 text-sky-800 border-sky-200 hover:bg-sky-100 cursor-pointer'
                                : 'bg-slate-50 text-slate-500 border-slate-200 cursor-default'
                            }`}
                          >
                            <Smartphone className="w-3 h-3 shrink-0" />
                            <span>
                              {acctDevices.length === 1
                                ? '1 Active Device'
                                : `${acctDevices.length} Active Devices`}
                            </span>
                            {acctDevices.length > 0 &&
                              (devicesExpanded ? (
                                <ChevronUp className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              ))}
                          </button>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">
                          <span className="font-semibold text-[var(--brand-text-on-soft)]">
                            {roleDef.label}
                          </span>{' '}
                          · {acct.assignedFormIds.length > 0 ? `${acct.assignedFormIds.length} assigned form(s)` : 'All workspace forms'}
                          {acct.lastLoginAt
                            ? ` · Last opened ${new Date(acct.lastLoginAt).toLocaleString([], {
                                month: 'short',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <select
                        aria-label={`Change role for ${acct.name}`}
                        value={acct.role}
                        onChange={(e) => handleChangeRole(acct, e.target.value as StaffRoleId)}
                        className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700"
                      >
                        {STAFF_ROLE_LIST.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        onClick={() => {
                          setResetTargetId(isResetting ? null : acct.id);
                          setResetPasscode('');
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        Reset PIN
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleActive(acct)}
                        className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 ${
                          acct.active
                            ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                            : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                        }`}
                      >
                        {acct.active ? (
                          <>
                            <PauseCircle className="w-3.5 h-3.5" />
                            Pause
                          </>
                        ) : (
                          <>
                            <PlayCircle className="w-3.5 h-3.5" />
                            Enable
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteAccount(acct)}
                        aria-label={`Remove access for ${acct.name}`}
                        className="min-h-[36px] px-2.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-semibold inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {isResetting && (
                    <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
                      <input
                        type="password"
                        value={resetPasscode}
                        onChange={(e) => setResetPasscode(e.target.value)}
                        placeholder="Enter new passcode (min 4 chars)"
                        aria-label={`New passcode for ${acct.name}`}
                        className="flex-1 min-w-[180px] min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs font-mono-tabular"
                      />
                      <button
                        type="button"
                        disabled={savingReset || resetPasscode.trim().length < 4}
                        onClick={() => void handleSaveResetPasscode(acct)}
                        className="min-h-[38px] px-3.5 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold disabled:opacity-45"
                      >
                        {savingReset ? 'Saving…' : 'Save New Passcode'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResetTargetId(null);
                          setResetPasscode('');
                        }}
                        className="min-h-[38px] px-3 rounded-lg border border-slate-200 text-xs font-medium text-slate-600"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {/* Active Logged-In Devices Telemetry & Remote Logout Panel */}
                  {devicesExpanded && (
                    <div
                      data-testid={`staff-devices-panel-${acct.username}`}
                      className="mt-3.5 pt-3.5 border-t border-slate-100 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                          Logged-In Devices ({acctDevices.length})
                        </p>
                        {onRevokeAllDevices && acctDevices.length > 0 && (
                          <button
                            type="button"
                            data-testid={`revoke-all-devices-btn-${acct.username}`}
                            disabled={revokingAllStaffId === acct.id}
                            onClick={() => void handleRevokeAll(acct)}
                            className="min-h-[30px] px-2.5 rounded-lg border border-red-200 bg-red-50/70 hover:bg-red-100 text-red-700 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-50"
                          >
                            <Power className="w-3 h-3" />
                            {revokingAllStaffId === acct.id
                              ? 'Signing out all…'
                              : 'Log Out All Devices'}
                          </button>
                        )}
                      </div>

                      <div className="space-y-2">
                        {acctDevices.map((dev) => {
                          const DevIcon = getDeviceTypeIcon(dev.deviceType);
                          const isRevoking = revokingSessionId === dev.sessionId;
                          return (
                            <div
                              key={dev.sessionId}
                              data-testid={`active-device-card-${dev.sessionId}`}
                              className="rounded-xl border border-slate-200/90 bg-slate-50/80 p-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
                            >
                              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                <span className="w-9 h-9 rounded-lg bg-white border border-slate-200 text-slate-700 flex items-center justify-center shrink-0 mt-0.5">
                                  <DevIcon className="w-4 h-4 text-[var(--brand-primary)]" />
                                </span>
                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    <span className="text-xs font-bold text-slate-900">
                                      {dev.deviceLabel}
                                    </span>
                                    <span className="text-[11px] text-slate-600">
                                      {dev.osName} · {dev.browserName}
                                    </span>
                                    <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                                      {dev.portalName}
                                    </span>
                                  </div>

                                  {/* Real Device Telemetry Strip */}
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      data-testid="device-ip-badge"
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-mono-tabular font-semibold text-slate-700"
                                    >
                                      <Globe className="w-3 h-3 text-sky-600 shrink-0" />
                                      IP: {dev.ipAddress || 'Unknown'}
                                    </span>

                                    {renderBatteryPill(dev.batteryLevel, dev.batteryCharging)}

                                    {dev.networkType && (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-medium text-slate-700">
                                        <Wifi className="w-3 h-3 text-indigo-500 shrink-0" />
                                        {dev.networkType}
                                      </span>
                                    )}

                                    {dev.screenResolution && (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-mono-tabular text-slate-600">
                                        {dev.screenResolution}
                                      </span>
                                    )}

                                    {dev.timezone && (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] text-slate-600">
                                        {dev.timezone}
                                      </span>
                                    )}
                                  </div>

                                  <p className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                    <span className="inline-flex items-center gap-1">
                                      <Clock className="w-3 h-3 text-slate-400" />
                                      Signed in{' '}
                                      {new Date(dev.signedInAt).toLocaleTimeString([], {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })}
                                    </span>
                                    <span>·</span>
                                    <span className="text-emerald-700 font-medium">
                                      Last active {formatRelativeSeen(dev.lastSeenAt)}
                                    </span>
                                  </p>
                                </div>
                              </div>

                              {onRevokeDevice && (
                                <button
                                  type="button"
                                  data-testid={`revoke-device-btn-${dev.sessionId}`}
                                  disabled={isRevoking}
                                  onClick={() => void handleRevokeSingle(dev)}
                                  className="min-h-[36px] px-3 rounded-lg border border-red-200 bg-white hover:bg-red-600 hover:border-red-600 text-red-700 hover:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors shrink-0 disabled:opacity-50"
                                >
                                  <LogOut className="w-3.5 h-3.5" />
                                  {isRevoking ? 'Signing out…' : 'Log Out Device'}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Optional Role Expansion Ideas */}
      <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-2">
        <p className="text-[11px] font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
          Recommended Additional Roles for Future Expansion
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          {SUGGESTED_FUTURE_ROLES.map((item) => (
            <div key={item.title} className="rounded-lg bg-white border border-slate-200/80 p-2.5">
              <p className="font-semibold text-slate-800">{item.title}</p>
              <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">{item.detail}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};

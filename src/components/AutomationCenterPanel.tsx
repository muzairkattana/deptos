import React, { useMemo } from 'react';
import {
  Award,
  Bell,
  CalendarCheck2,
  CheckCircle2,
  Clock,
  Lock,
  MailCheck,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AutomationLogEntry,
  DeptForm,
  EventAutomationConfig,
  FormRecord,
} from '../types';
import {
  computeAutomationLiveCounts,
  loadSentReminderLedger,
  normalizeAutomationConfig,
} from '../utils/eventAutomationEngine';

interface AutomationCenterPanelProps {
  workspaceId: string;
  forms: DeptForm[];
  records: FormRecord[];
  automationConfig?: EventAutomationConfig;
  automationLogs: AutomationLogEntry[];
  isRunningSweep: boolean;
  onUpdateAutomationConfig: (patch: Partial<EventAutomationConfig>) => void;
  onRunSweepNow: () => void;
  onClearLogs: () => void;
}

interface SwitchControlProps {
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  testId?: string;
  onChange: (next: boolean) => void;
}

const SwitchControl: React.FC<SwitchControlProps> = ({
  id,
  label,
  checked,
  disabled = false,
  testId,
  onChange,
}) => (
  <button
    id={id}
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    data-testid={testId}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-primary)] ${
      disabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
    } ${checked ? 'bg-[var(--brand-primary)]' : 'bg-slate-300'}`}
  >
    <span
      className={`pointer-events-none inline-block h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform ${
        checked ? 'translate-x-[22px]' : 'translate-x-[3px]'
      }`}
    />
  </button>
);

function formatRelativeTimestamp(iso?: string): string {
  if (!iso) return 'Not run yet';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Not run yet';
  const diffSec = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000));
  if (diffSec < 45) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatTriggerLabel(trigger: AutomationLogEntry['trigger']): string {
  switch (trigger) {
    case 'public_submit':
      return 'Student Submit';
    case 'attendance':
      return 'Attendance Scan';
    case 'manual':
      return 'Manual Sweep';
    default:
      return 'Auto Schedule';
  }
}

export const AutomationCenterPanel: React.FC<AutomationCenterPanelProps> = ({
  workspaceId,
  forms,
  records,
  automationConfig,
  automationLogs,
  isRunningSweep,
  onUpdateAutomationConfig,
  onRunSweepNow,
  onClearLogs,
}) => {
  const config = useMemo(
    () => normalizeAutomationConfig(automationConfig),
    [automationConfig]
  );

  const liveCounts = useMemo(() => {
    const ledger = loadSentReminderLedger(workspaceId);
    return computeAutomationLiveCounts({
      forms,
      records,
      config,
      sentReminderLedger: ledger,
    });
  }, [workspaceId, forms, records, config]);

  const totalDueNow =
    (config.autoOpenScheduledForms ? liveCounts.formsReadyToOpen : 0) +
    (config.autoCloseExpiredOrFullForms ? liveCounts.formsReadyToClose : 0) +
    (config.autoSendEventReminders ? liveCounts.dueRemindersCount : 0) +
    (config.autoDispatchEligibleCertificates ? liveCounts.eligibleCertificatesCount : 0);

  return (
    <div data-testid="automation-center-panel" className="space-y-6">
      {/* Control Header Surface */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2.5">
              <Zap className="w-5 h-5 text-[var(--brand-primary)] shrink-0" />
              <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                Hands-Free Event Autopilot
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 max-w-2xl leading-relaxed">
              Automatically close full or expired forms, email registration passes, verify checked-in participants, send deadline reminders, and dispatch eligible certificates without manual clicks.
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-slate-600">
              <span>
                Status:{' '}
                <strong
                  data-testid="automation-master-status"
                  className={config.enabled ? 'text-emerald-700' : 'text-slate-500'}
                >
                  {config.enabled ? 'Autopilot Active' : 'Autopilot Paused'}
                </strong>
              </span>
              <span className="text-slate-300">·</span>
              <span className="tabular-nums">
                <strong className="text-slate-900">{liveCounts.activeRuleCount}</strong> of{' '}
                {liveCounts.totalRuleCount} rules enabled
              </span>
              <span className="text-slate-300">·</span>
              <span className="tabular-nums">
                Due now: <strong className="text-slate-900">{totalDueNow}</strong>
              </span>
              <span className="text-slate-300">·</span>
              <span className="tabular-nums">
                Last sweep: <strong className="text-slate-800">{formatRelativeTimestamp(config.lastSweepAt)}</strong>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <label
              htmlFor="automation-master-switch"
              className="min-h-[44px] sm:min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-slate-50/70 inline-flex items-center gap-3 text-xs font-semibold text-slate-800 cursor-pointer select-none"
            >
              <span>Master Autopilot</span>
              <SwitchControl
                id="automation-master-switch"
                label="Toggle Master Autopilot"
                testId="automation-master-switch"
                checked={config.enabled}
                onChange={(next) => onUpdateAutomationConfig({ enabled: next })}
              />
            </label>

            <button
              type="button"
              data-testid="automation-run-sweep-btn"
              disabled={!config.enabled || isRunningSweep}
              onClick={onRunSweepNow}
              className="min-h-[44px] sm:min-h-[40px] px-4 py-2 rounded-xl bg-[var(--brand-primary)] hover:opacity-95 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shadow-xs disabled:opacity-45 transition-all"
            >
              {isRunningSweep ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>{isRunningSweep ? 'Running Sweep…' : 'Run Sweep Now'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Rule Groups */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
        {/* Group 1: Registration & Form Lifecycle */}
        <section className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-900">
              Registration &amp; Form Lifecycle
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Runs automatically when students submit public forms or when deadlines and seat limits are reached.
            </p>
          </div>

          <div className="divide-y divide-slate-100">
            {/* Rule 1: Auto-Close Expired or Full Forms */}
            <div className="p-4 sm:px-5 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <Lock className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    Auto-Close Expired or Full Forms
                  </p>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Closes active forms automatically as soon as their closing time, deadline date, or seat capacity is reached and updates the public link.
                  </p>
                  <p className="text-[11px] text-slate-500 tabular-nums">
                    {liveCounts.formsReadyToClose === 0
                      ? 'All active forms are within deadline & seat limits'
                      : `${liveCounts.formsReadyToClose} active form${liveCounts.formsReadyToClose === 1 ? '' : 's'} ready to close now`}
                  </p>
                </div>
              </div>
              <div className="pt-0.5 shrink-0">
                <SwitchControl
                  id="rule-auto-close"
                  label="Auto-Close Expired or Full Forms"
                  testId="rule-switch-auto-close"
                  checked={config.autoCloseExpiredOrFullForms}
                  disabled={!config.enabled}
                  onChange={(next) =>
                    onUpdateAutomationConfig({ autoCloseExpiredOrFullForms: next })
                  }
                />
              </div>
            </div>

            {/* Rule 2: Auto-Open Scheduled Forms */}
            <div className="p-4 sm:px-5 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <CalendarCheck2 className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    Auto-Open Scheduled Forms
                  </p>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Publishes Draft or Paused forms automatically once their scheduled opening time arrives.
                  </p>
                  <p className="text-[11px] text-slate-500 tabular-nums">
                    {liveCounts.formsReadyToOpen === 0
                      ? 'No scheduled forms awaiting automatic activation'
                      : `${liveCounts.formsReadyToOpen} scheduled form${liveCounts.formsReadyToOpen === 1 ? '' : 's'} ready to open now`}
                  </p>
                </div>
              </div>
              <div className="pt-0.5 shrink-0">
                <SwitchControl
                  id="rule-auto-open"
                  label="Auto-Open Scheduled Forms"
                  testId="rule-switch-auto-open"
                  checked={config.autoOpenScheduledForms}
                  disabled={!config.enabled}
                  onChange={(next) =>
                    onUpdateAutomationConfig({ autoOpenScheduledForms: next })
                  }
                />
              </div>
            </div>

            {/* Rule 3: Auto-Email Registration Confirmation & Entry Pass */}
            <div className="p-4 sm:px-5 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <MailCheck className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    Auto-Email Confirmation &amp; Digital Pass
                  </p>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Immediately sends each student a branded confirmation email with their Verification Code and direct QR pass link on public registration (even while you are offline).
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Skips duplicate sends automatically and yields to instant certificate claim emails.
                  </p>
                </div>
              </div>
              <div className="pt-0.5 shrink-0">
                <SwitchControl
                  id="rule-auto-pass-email"
                  label="Auto-Email Confirmation and Digital Pass"
                  testId="rule-switch-auto-pass"
                  checked={config.autoEmailRegistrationPass}
                  disabled={!config.enabled}
                  onChange={(next) =>
                    onUpdateAutomationConfig({ autoEmailRegistrationPass: next })
                  }
                />
              </div>
            </div>

            {/* Rule 4: Auto-Verify Clean Registrations */}
            <div className="p-4 sm:px-5 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <ShieldCheck className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div className="min-w-0 space-y-2">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-slate-900">
                      Auto-Verify Clean Registrations
                    </p>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Automatically marks valid, non-duplicate public submissions as Verified on arrival so you do not have to approve each student manually.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-0.5">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        data-testid="rule-skip-paid-checkbox"
                        checked={config.autoVerifySkipPaidEvents}
                        disabled={!config.enabled || !config.autoVerifyCleanRegistrations}
                        onChange={(e) =>
                          onUpdateAutomationConfig({
                            autoVerifySkipPaidEvents: e.target.checked,
                          })
                        }
                        className="h-4 w-4 rounded border-slate-300 accent-[var(--brand-primary)]"
                      />
                      <span>Keep paid events Pending until fee is recorded</span>
                    </label>
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {liveCounts.pendingVerifications} currently Pending
                    </span>
                  </div>
                </div>
              </div>
              <div className="pt-0.5 shrink-0">
                <SwitchControl
                  id="rule-auto-verify-submit"
                  label="Auto-Verify Clean Registrations"
                  testId="rule-switch-auto-verify-submit"
                  checked={config.autoVerifyCleanRegistrations}
                  disabled={!config.enabled}
                  onChange={(next) =>
                    onUpdateAutomationConfig({ autoVerifyCleanRegistrations: next })
                  }
                />
              </div>
            </div>
          </div>
        </section>

        {/* Group 2: Event Day & Follow-Up */}
        <section className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-900">
              Event Day &amp; Follow-Up
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Handles gate check-in promotion, upcoming deadline reminders, and unattended certificate dispatch.
            </p>
          </div>

          <div className="divide-y divide-slate-100">
            {/* Rule 5: Auto-Verify on QR Attendance Check-In */}
            <div className="p-4 sm:px-5 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    Auto-Verify on Attendance Check-In
                  </p>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Automatically upgrades any Pending participant to Verified the moment they are marked Present via QR scanner or the Attendance desk.
                  </p>
                </div>
              </div>
              <div className="pt-0.5 shrink-0">
                <SwitchControl
                  id="rule-auto-verify-attendance"
                  label="Auto-Verify on Attendance Check-In"
                  testId="rule-switch-auto-verify-attendance"
                  checked={config.autoVerifyOnAttendance}
                  disabled={!config.enabled}
                  onChange={(next) =>
                    onUpdateAutomationConfig({ autoVerifyOnAttendance: next })
                  }
                />
              </div>
            </div>

            {/* Rule 6: Automated Event Reminders */}
            <div className="p-4 sm:px-5 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <Bell className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div className="min-w-0 space-y-2">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-slate-900">
                      Automated Upcoming Event Reminders
                    </p>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Emails registered participants once before an active event&apos;s deadline with their venue and digital entry pass. Strictly deduplicated so no student is reminded twice.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <span className="text-[11px] font-medium text-slate-500">
                      Send window:
                    </span>
                    <div
                      role="group"
                      aria-label="Reminder lead hours"
                      className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5"
                    >
                      {[12, 24, 48].map((hrs) => {
                        const active = config.reminderLeadHours === hrs;
                        return (
                          <button
                            key={hrs}
                            type="button"
                            data-testid={`reminder-lead-${hrs}h`}
                            disabled={!config.enabled}
                            onClick={() =>
                              onUpdateAutomationConfig({ reminderLeadHours: hrs })
                            }
                            className={`min-h-[30px] px-2.5 rounded-md text-xs font-semibold font-mono-tabular transition-colors ${
                              active
                                ? 'bg-white text-slate-900 shadow-2xs'
                                : 'text-slate-600 hover:text-slate-900'
                            } disabled:opacity-45`}
                          >
                            {hrs}h
                          </button>
                        );
                      })}
                    </div>
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {liveCounts.dueRemindersCount === 0
                        ? '0 reminders due right now'
                        : `${liveCounts.dueRemindersCount} participant${liveCounts.dueRemindersCount === 1 ? '' : 's'} due`}
                    </span>
                  </div>
                </div>
              </div>
              <div className="pt-0.5 shrink-0">
                <SwitchControl
                  id="rule-auto-reminders"
                  label="Automated Upcoming Event Reminders"
                  testId="rule-switch-auto-reminders"
                  checked={config.autoSendEventReminders}
                  disabled={!config.enabled}
                  onChange={(next) =>
                    onUpdateAutomationConfig({ autoSendEventReminders: next })
                  }
                />
              </div>
            </div>

            {/* Rule 7: Auto-Dispatch Eligible Certificates */}
            <div className="p-4 sm:px-5 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <Award className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    Auto-Dispatch Eligible Certificates
                  </p>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Periodically generates and emails certificates in paced batches (up to 5 per sweep) for forms with an uploaded template whenever participants meet the form&apos;s eligibility rules.
                  </p>
                  <p className="text-[11px] text-slate-500 tabular-nums">
                    {liveCounts.eligibleCertificatesCount === 0
                      ? 'No unsent eligible certificates waiting'
                      : `${liveCounts.eligibleCertificatesCount} eligible participant${liveCounts.eligibleCertificatesCount === 1 ? '' : 's'} ready for dispatch`}
                  </p>
                </div>
              </div>
              <div className="pt-0.5 shrink-0">
                <SwitchControl
                  id="rule-auto-certificates"
                  label="Auto-Dispatch Eligible Certificates"
                  testId="rule-switch-auto-certificates"
                  checked={config.autoDispatchEligibleCertificates}
                  disabled={!config.enabled}
                  onChange={(next) =>
                    onUpdateAutomationConfig({ autoDispatchEligibleCertificates: next })
                  }
                />
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Real Executed Automation Activity Log */}
      <section className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Automation Activity Log
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Recorded history of automatic actions and manual sweeps executed in this workspace.
            </p>
          </div>
          {automationLogs.length > 0 && (
            <button
              type="button"
              data-testid="automation-clear-log-btn"
              onClick={onClearLogs}
              className="min-h-[36px] px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 self-start sm:self-auto transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5 text-slate-500" />
              Clear Log
            </button>
          )}
        </div>

        {automationLogs.length === 0 ? (
          <div
            data-testid="automation-log-empty"
            className="px-5 py-10 text-center space-y-2"
          >
            <Clock className="w-6 h-6 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-700">
              No automated runs recorded yet
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Actions will appear here automatically when students register, attendance is scanned, forms close on schedule, or you click Run Sweep Now.
            </p>
          </div>
        ) : (
          <div
            data-testid="automation-log-list"
            className="divide-y divide-slate-100 max-h-[360px] overflow-y-auto"
          >
            {automationLogs.map((entry) => (
              <div
                key={entry.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-semibold text-slate-900">
                      {entry.ruleLabel}
                    </span>
                    {entry.formTitle && (
                      <>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-700 truncate max-w-[260px]">
                          {entry.formTitle}
                        </span>
                      </>
                    )}
                    <span className="text-slate-300">·</span>
                    <span className="text-slate-500">
                      {formatTriggerLabel(entry.trigger)}
                    </span>
                  </div>
                  <p className="text-slate-600">{entry.summary}</p>
                </div>

                <div className="flex items-center gap-3 shrink-0 tabular-nums text-[11px]">
                  <span
                    className={
                      entry.status === 'error'
                        ? 'font-semibold text-rose-700'
                        : entry.status === 'partial'
                          ? 'font-semibold text-amber-700'
                          : entry.status === 'skipped'
                            ? 'text-slate-500'
                            : 'font-semibold text-emerald-700'
                    }
                  >
                    {entry.affectedCount > 0
                      ? `${entry.affectedCount} processed`
                      : entry.status === 'error'
                        ? 'Failed'
                        : 'Checked'}
                  </span>
                  <span className="text-slate-400">
                    {formatRelativeTimestamp(entry.timestamp)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

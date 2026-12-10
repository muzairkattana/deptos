import type {
  AutomationLogEntry,
  DeptForm,
  DeptSettings,
  EventAutomationConfig,
  FormRecord,
} from '../types';
import { getRecordAttendance } from './attendanceEngine';
import {
  buildBrandedEmailHtml,
  isValidEmailAddress,
  type EmailRecipientCandidate,
} from './brevoEmailEngine';
import { evaluateCertificateEligibility } from './certificateAutomationEngine';
import { getCertificateId, hasUploadedCertificateTemplate } from './certificateEngine';
import {
  buildShareableFormUrl,
  buildVerificationUrl,
  extractParticipantName,
  extractRecordEmail,
  getRecordVerificationCode,
} from './deptLogic';

function extractRecordRegNoSafe(record: FormRecord, form?: DeptForm): string {
  const regField = form?.fields.find(
    (f) => /reg|roll|student\s*id|cms/i.test(f.label) || /reg|roll/i.test(f.id)
  );
  if (regField && record.data[regField.id]?.trim()) {
    return record.data[regField.id].trim();
  }
  for (const [key, val] of Object.entries(record.data || {})) {
    if (/reg|roll|student/i.test(key) && String(val || '').trim()) {
      return String(val).trim();
    }
  }
  return '';
}
import { evaluateFormAvailability } from './formLifecycle';

export const DEFAULT_AUTOMATION_CONFIG: EventAutomationConfig = {
  enabled: true,
  autoCloseExpiredOrFullForms: true,
  autoOpenScheduledForms: true,
  autoVerifyCleanRegistrations: false,
  autoVerifySkipPaidEvents: true,
  autoVerifyOnAttendance: true,
  autoEmailRegistrationPass: true,
  autoSendEventReminders: false,
  reminderLeadHours: 24,
  autoDispatchEligibleCertificates: false,
};

export const MAX_AUTOMATION_LOGS = 100;
export const MAX_REMINDERS_PER_SWEEP = 10;
export const MAX_CERTIFICATES_PER_SWEEP = 5;

const LOG_STORAGE_PREFIX = 'deptos_automation_logs_v1_';
const REMINDER_LEDGER_PREFIX = 'deptos_automation_reminders_sent_v1_';
const PASS_LEDGER_PREFIX = 'deptos_automation_pass_sent_v1_';

export function normalizeAutomationConfig(
  raw?: Partial<EventAutomationConfig> | null
): EventAutomationConfig {
  const leadRaw = Number(raw?.reminderLeadHours);
  const reminderLeadHours = Number.isFinite(leadRaw)
    ? Math.max(1, Math.min(168, Math.round(leadRaw)))
    : DEFAULT_AUTOMATION_CONFIG.reminderLeadHours;

  return {
    enabled:
      typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_AUTOMATION_CONFIG.enabled,
    autoCloseExpiredOrFullForms:
      typeof raw?.autoCloseExpiredOrFullForms === 'boolean'
        ? raw.autoCloseExpiredOrFullForms
        : DEFAULT_AUTOMATION_CONFIG.autoCloseExpiredOrFullForms,
    autoOpenScheduledForms:
      typeof raw?.autoOpenScheduledForms === 'boolean'
        ? raw.autoOpenScheduledForms
        : DEFAULT_AUTOMATION_CONFIG.autoOpenScheduledForms,
    autoVerifyCleanRegistrations:
      typeof raw?.autoVerifyCleanRegistrations === 'boolean'
        ? raw.autoVerifyCleanRegistrations
        : DEFAULT_AUTOMATION_CONFIG.autoVerifyCleanRegistrations,
    autoVerifySkipPaidEvents:
      typeof raw?.autoVerifySkipPaidEvents === 'boolean'
        ? raw.autoVerifySkipPaidEvents
        : DEFAULT_AUTOMATION_CONFIG.autoVerifySkipPaidEvents,
    autoVerifyOnAttendance:
      typeof raw?.autoVerifyOnAttendance === 'boolean'
        ? raw.autoVerifyOnAttendance
        : DEFAULT_AUTOMATION_CONFIG.autoVerifyOnAttendance,
    autoEmailRegistrationPass:
      typeof raw?.autoEmailRegistrationPass === 'boolean'
        ? raw.autoEmailRegistrationPass
        : DEFAULT_AUTOMATION_CONFIG.autoEmailRegistrationPass,
    autoSendEventReminders:
      typeof raw?.autoSendEventReminders === 'boolean'
        ? raw.autoSendEventReminders
        : DEFAULT_AUTOMATION_CONFIG.autoSendEventReminders,
    reminderLeadHours,
    autoDispatchEligibleCertificates:
      typeof raw?.autoDispatchEligibleCertificates === 'boolean'
        ? raw.autoDispatchEligibleCertificates
        : DEFAULT_AUTOMATION_CONFIG.autoDispatchEligibleCertificates,
    lastSweepAt: typeof raw?.lastSweepAt === 'string' ? raw.lastSweepAt : undefined,
  };
}

/**
 * Resolves a form's effective closing timestamp in milliseconds.
 * Prefers explicit ISO `closeAt`; falls back to `deadline` (YYYY-MM-DD interpreted as local 23:59:59.999).
 */
export function resolveFormClosingMs(form: Pick<DeptForm, 'closeAt' | 'deadline'>): number | null {
  if (form.closeAt) {
    const closeMs = new Date(form.closeAt).getTime();
    if (!Number.isNaN(closeMs)) return closeMs;
  }
  const rawDeadline = (form.deadline || '').trim();
  if (!rawDeadline) return null;

  // Date-only format (YYYY-MM-DD) expires at end of that day
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawDeadline)) {
    const [y, m, d] = rawDeadline.split('-').map(Number);
    const dt = new Date(y, m - 1, d, 23, 59, 59, 999);
    const ms = dt.getTime();
    return Number.isNaN(ms) ? null : ms;
  }

  const parsed = new Date(rawDeadline).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

export interface FormScheduleTransition {
  form: DeptForm;
  nextStatus: 'Active' | 'Closed';
  reason: 'scheduled_open' | 'deadline_passed' | 'capacity_reached';
  reasonLabel: string;
  closedMessage?: string;
}

/**
 * Pure evaluator returning all forms that should automatically transition status right now
 * based on `openAt`, `closeAt`, `deadline`, `maxResponses`, and seat quotas.
 */
export function evaluateFormScheduleTransitions(
  forms: DeptForm[],
  records: FormRecord[],
  configInput?: Partial<EventAutomationConfig> | null,
  nowMs: number = Date.now()
): FormScheduleTransition[] {
  const config = normalizeAutomationConfig(configInput);
  if (!config.enabled) return [];

  const transitions: FormScheduleTransition[] = [];

  for (const form of forms) {
    // 1. Auto-Open Scheduled Forms (Draft or Paused with an explicit openAt that has arrived)
    if (
      config.autoOpenScheduledForms &&
      (form.status === 'Draft' || form.status === 'Paused') &&
      form.openAt
    ) {
      const openMs = new Date(form.openAt).getTime();
      const closeMs = resolveFormClosingMs(form);
      const alreadyExpired = closeMs !== null && nowMs > closeMs;
      if (!Number.isNaN(openMs) && nowMs >= openMs && !alreadyExpired) {
        // Also ensure it is not already full before opening
        const hypotheticalOpen = evaluateFormAvailability(
          { ...form, status: 'Active' },
          records,
          nowMs
        );
        if (hypotheticalOpen.canAccept) {
          transitions.push({
            form,
            nextStatus: 'Active',
            reason: 'scheduled_open',
            reasonLabel: `Scheduled opening time arrived (${new Date(openMs).toLocaleString()})`,
          });
          continue;
        }
      }
    }

    // 2. Auto-Close Active Forms when deadline/closeAt passes OR seats/quotas are completely full
    if (config.autoCloseExpiredOrFullForms && form.status === 'Active') {
      const availability = evaluateFormAvailability(form, records, nowMs);
      if (!availability.canAccept && availability.reason === 'limit_reached') {
        transitions.push({
          form,
          nextStatus: 'Closed',
          reason: 'capacity_reached',
          reasonLabel: availability.title || 'Seat capacity reached',
          closedMessage: form.closedMessage?.trim() || availability.message,
        });
        continue;
      }

      if (!availability.canAccept && availability.reason === 'deadline_passed') {
        transitions.push({
          form,
          nextStatus: 'Closed',
          reason: 'deadline_passed',
          reasonLabel: 'Scheduled closing time passed',
          closedMessage: form.closedMessage?.trim() || availability.message,
        });
        continue;
      }

      const closeMs = resolveFormClosingMs(form);
      if (closeMs !== null && nowMs > closeMs) {
        transitions.push({
          form,
          nextStatus: 'Closed',
          reason: 'deadline_passed',
          reasonLabel: `Deadline passed (${form.deadline || form.closeAt})`,
          closedMessage:
            form.closedMessage?.trim() ||
            `Registration closed automatically after the deadline (${form.deadline || new Date(closeMs).toLocaleDateString()}).`,
        });
      }
    }
  }

  return transitions;
}

export interface AutoVerifySubmissionDecision {
  shouldVerify: boolean;
  reason: string;
}

/**
 * Determines whether a newly submitted public registration should be auto-promoted from Pending -> Verified.
 */
export function shouldAutoVerifyPublicSubmission(
  form: DeptForm,
  submittedData: Record<string, string>,
  configInput?: Partial<EventAutomationConfig> | null
): AutoVerifySubmissionDecision {
  const config = normalizeAutomationConfig(configInput);
  if (!config.enabled || !config.autoVerifyCleanRegistrations) {
    return { shouldVerify: false, reason: 'Auto-verify rule is disabled.' };
  }

  if (config.autoVerifySkipPaidEvents && form.paymentConfig?.enabled) {
    return {
      shouldVerify: false,
      reason: 'Paid event — kept Pending until registration fee is confirmed.',
    };
  }

  const fakeRecord: FormRecord = {
    id: 'candidate',
    formId: form.id,
    submittedAt: new Date().toISOString(),
    status: 'Pending',
    syncState: 'Local Only',
    data: submittedData,
  };
  const name = (extractParticipantName(fakeRecord, form) || '').trim();
  const emailFields = form.fields.filter(
    (f) => f.type === 'email' || /email/i.test(f.label) || /email/i.test(f.id)
  );

  if (!name || name.toLowerCase() === 'unnamed participant') {
    return { shouldVerify: false, reason: 'Participant name missing.' };
  }
  for (const ef of emailFields) {
    const rawEmailVal = (submittedData[ef.id] || '').trim();
    if (rawEmailVal && !isValidEmailAddress(rawEmailVal)) {
      return { shouldVerify: false, reason: 'Email address format failed validation.' };
    }
  }

  return {
    shouldVerify: true,
    reason: 'Clean registration automatically verified by Autopilot.',
  };
}

/**
 * Returns true when marking a participant Present should auto-promote Pending -> Verified.
 */
export function shouldAutoVerifyOnAttendanceTransition(
  prevRecord: FormRecord | undefined,
  nextRecord: FormRecord,
  configInput?: Partial<EventAutomationConfig> | null
): boolean {
  const config = normalizeAutomationConfig(configInput);
  if (!config.enabled || !config.autoVerifyOnAttendance) return false;
  if (nextRecord.status !== 'Pending') return false;

  const prevAtt = prevRecord ? getRecordAttendance(prevRecord).status : 'Not Marked';
  const nextAtt = getRecordAttendance(nextRecord).status;
  return prevAtt !== 'Present' && nextAtt === 'Present';
}

export interface EventReminderTarget {
  dedupeKey: string;
  form: DeptForm;
  record: FormRecord;
  participantName: string;
  recipientEmail: string;
  hoursRemaining: number;
  deadlineLabel: string;
}

export function buildAutomationDedupeKey(formId: string, recordId: string): string {
  return `${formId}::${recordId}`;
}

/**
 * Finds registered participants on Active forms whose deadline/closeAt falls within
 * `(0, reminderLeadHours]` hours from `nowMs`, excluding anyone already in `sentLedger`.
 */
export function findDueEventReminderTargets(
  forms: DeptForm[],
  records: FormRecord[],
  configInput: Partial<EventAutomationConfig> | null | undefined,
  sentLedger: ReadonlySet<string>,
  nowMs: number = Date.now(),
  maxCount: number = MAX_REMINDERS_PER_SWEEP
): EventReminderTarget[] {
  const config = normalizeAutomationConfig(configInput);
  if (!config.enabled || !config.autoSendEventReminders) return [];

  const windowMs = config.reminderLeadHours * 3_600_000;
  const dueForms = forms.filter((f) => {
    if (f.status !== 'Active') return false;
    const closeMs = resolveFormClosingMs(f);
    if (closeMs === null) return false;
    const delta = closeMs - nowMs;
    return delta > 0 && delta <= windowMs;
  });

  if (dueForms.length === 0) return [];
  const dueFormMap = new Map(dueForms.map((f) => [f.id, f]));
  const targets: EventReminderTarget[] = [];
  const seenEmailsPerForm = new Set<string>();

  for (const rec of records) {
    if (targets.length >= maxCount) break;
    if (rec.status === 'Flagged') continue;
    const form = dueFormMap.get(rec.formId);
    if (!form) continue;

    const dedupeKey = buildAutomationDedupeKey(form.id, rec.id);
    if (sentLedger.has(dedupeKey)) continue;

    const email = (extractRecordEmail(rec) || '').trim().toLowerCase();
    if (!isValidEmailAddress(email)) continue;

    const emailKey = `${form.id}::${email}`;
    if (seenEmailsPerForm.has(emailKey)) continue;
    seenEmailsPerForm.add(emailKey);

    const closeMs = resolveFormClosingMs(form)!;
    const hoursRemaining = Math.max(1, Math.ceil((closeMs - nowMs) / 3_600_000));
    const deadlineLabel = form.closeAt
      ? new Date(closeMs).toLocaleString()
      : form.deadline || new Date(closeMs).toLocaleDateString();

    targets.push({
      dedupeKey,
      form,
      record: rec,
      participantName: extractParticipantName(rec, form) || 'Participant',
      recipientEmail: email,
      hoursRemaining,
      deadlineLabel,
    });
  }

  return targets;
}

export interface AutoCertificateDispatchTarget {
  form: DeptForm;
  record: FormRecord;
  participantName: string;
  recipientEmail: string;
  triggerSource: 'present' | 'verified';
}

/**
 * Finds participants eligible for automatic certificate dispatch across forms with
 * an enabled certificate config + uploaded template, excluding already-sent or queued records.
 */
export function findAutoDispatchCertificateTargets(
  forms: DeptForm[],
  records: FormRecord[],
  configInput: Partial<EventAutomationConfig> | null | undefined,
  attemptedKeys: ReadonlySet<string> = new Set(),
  maxCount: number = MAX_CERTIFICATES_PER_SWEEP
): AutoCertificateDispatchTarget[] {
  const config = normalizeAutomationConfig(configInput);
  if (!config.enabled || !config.autoDispatchEligibleCertificates) return [];

  const eligibleFormMap = new Map<string, DeptForm>();
  for (const form of forms) {
    if (
      form.certificateConfig?.enabled &&
      hasUploadedCertificateTemplate(form.certificateConfig, form.id)
    ) {
      eligibleFormMap.set(form.id, form);
    }
  }
  if (eligibleFormMap.size === 0) return [];

  const targets: AutoCertificateDispatchTarget[] = [];
  for (const rec of records) {
    if (targets.length >= maxCount) break;
    if (rec.status === 'Flagged') continue;
    if (rec.certificateStatus === 'Sent' || rec.certificateStatus === 'Queued') continue;

    const form = eligibleFormMap.get(rec.formId);
    if (!form) continue;

    const key = buildAutomationDedupeKey(form.id, rec.id);
    if (attemptedKeys.has(key)) continue;

    const email = (extractRecordEmail(rec) || '').trim().toLowerCase();
    if (!isValidEmailAddress(email)) continue;

    const eligibility = evaluateCertificateEligibility(rec, form);
    if (!eligibility.eligible) continue;

    const attStatus = getRecordAttendance(rec).status;
    targets.push({
      form,
      record: rec,
      participantName: extractParticipantName(rec, form) || 'Participant',
      recipientEmail: email,
      triggerSource: attStatus === 'Present' ? 'present' : 'verified',
    });
  }

  return targets;
}

/**
 * Computes real-time queue/readiness counts for the Automation Center UI so organizers
 * see exact pending counts for every automated rule (zero synthetic numbers).
 */
export interface AutomationLiveCounts {
  formsReadyToOpen: number;
  formsReadyToClose: number;
  pendingVerifications: number;
  dueRemindersCount: number;
  eligibleCertificatesCount: number;
  activeRuleCount: number;
  totalRuleCount: number;
}

export function computeAutomationLiveCounts(params: {
  forms: DeptForm[];
  records: FormRecord[];
  config: EventAutomationConfig;
  sentReminderLedger: ReadonlySet<string>;
  nowMs?: number;
}): AutomationLiveCounts {
  const { forms, records, config, sentReminderLedger, nowMs = Date.now() } = params;
  const fullEvalConfig: EventAutomationConfig = {
    ...config,
    enabled: true,
    autoOpenScheduledForms: true,
    autoCloseExpiredOrFullForms: true,
    autoSendEventReminders: true,
    autoDispatchEligibleCertificates: true,
  };

  const transitions = evaluateFormScheduleTransitions(forms, records, fullEvalConfig, nowMs);
  const formsReadyToOpen = transitions.filter((t) => t.nextStatus === 'Active').length;
  const formsReadyToClose = transitions.filter((t) => t.nextStatus === 'Closed').length;
  const pendingVerifications = records.filter((r) => r.status === 'Pending').length;
  const dueRemindersCount = findDueEventReminderTargets(
    forms,
    records,
    fullEvalConfig,
    sentReminderLedger,
    nowMs,
    500
  ).length;
  const eligibleCertificatesCount = findAutoDispatchCertificateTargets(
    forms,
    records,
    fullEvalConfig,
    new Set(),
    500
  ).length;

  const activeFlags = [
    config.autoCloseExpiredOrFullForms,
    config.autoOpenScheduledForms,
    config.autoVerifyCleanRegistrations,
    config.autoVerifyOnAttendance,
    config.autoEmailRegistrationPass,
    config.autoSendEventReminders,
    config.autoDispatchEligibleCertificates,
  ];

  return {
    formsReadyToOpen,
    formsReadyToClose,
    pendingVerifications,
    dueRemindersCount,
    eligibleCertificatesCount,
    activeRuleCount: config.enabled ? activeFlags.filter(Boolean).length : 0,
    totalRuleCount: activeFlags.length,
  };
}

/**
 * Builds the branded HTML + plain-text email payload for automated registration confirmation & entry pass.
 */
export function buildRegistrationPassEmailPayload(params: {
  form: DeptForm;
  record: FormRecord;
  settings: DeptSettings;
  workspaceId: string;
  origin: string;
  replyToEmail?: string;
}): {
  recipientEmail: string;
  participantName: string;
  subject: string;
  htmlContent: string;
  textContent: string;
  verificationUrl: string;
  verificationCode: string;
} | null {
  const { form, record, settings, workspaceId, origin, replyToEmail } = params;
  const recipientEmail = (extractRecordEmail(record) || '').trim().toLowerCase();
  if (!isValidEmailAddress(recipientEmail)) return null;

  const participantName = extractParticipantName(record, form) || 'Participant';
  const regNo = extractRecordRegNoSafe(record, form);
  const verificationCode =
    record.verificationCode ||
    getRecordVerificationCode({ id: record.id, formId: form.id }, settings.refPrefix);
  const verificationUrl = buildVerificationUrl(record.id, verificationCode, origin, workspaceId);
  const formUrl = buildShareableFormUrl(form.id, origin, workspaceId);

  const recipient: EmailRecipientCandidate = {
    id: record.id,
    sourceType: 'record',
    email: recipientEmail,
    name: participantName,
    regNo,
    formId: form.id,
    formTitle: form.title,
    formCategory: form.category,
    status: record.status,
    certificateStatus: record.certificateStatus,
    certificateId: getCertificateId(record, settings.refPrefix),
    verificationCode,
    verificationUrl,
    formUrl,
    record,
    form,
  };

  const statusLine =
    record.status === 'Verified'
      ? 'Your registration has been confirmed and verified automatically.'
      : 'Your registration has been received and recorded by the organizing desk.';

  const venueLine = form.venue ? `\nVenue: ${form.venue}` : '';
  const deadlineLine = form.deadline ? `\nEvent / Deadline: ${form.deadline}` : '';

  const bodyText = `Dear ${participantName},

${statusLine}

Event: ${form.title}${venueLine}${deadlineLine}
Verification Code: ${verificationCode}

Present your verification code or open your digital entry pass link below at the event desk for instant check-in.

Best regards,
${settings.departmentName || settings.universityName || 'Event Organizing Committee'}`;

  const subject = `Registration Confirmed — ${form.title}`;
  const htmlContent = buildBrandedEmailHtml({
    subject,
    bodyText,
    settings,
    recipient,
    subtitle: 'Automated Registration Confirmation & Entry Pass',
    categoryLabel: form.category || 'Event Registration',
    ctaLabel: 'Open Digital Entry Pass',
    ctaUrl: verificationUrl,
    includeVerificationBox: true,
    includeSummaryCard: true,
    eventVenue: form.venue,
    eventDeadline: form.deadline,
    replyToEmail,
    formReferenceId: form.id,
    preheaderText: `Confirmed for ${form.title} · Code ${verificationCode}`,
    origin,
    forDelivery: true,
  });

  const textContent = `${bodyText}\n\nDigital Entry Pass: ${verificationUrl}`;

  return {
    recipientEmail,
    participantName,
    subject,
    htmlContent,
    textContent,
    verificationUrl,
    verificationCode,
  };
}

/**
 * Builds the branded HTML + plain-text email payload for automated upcoming deadline/event reminders.
 */
export function buildEventReminderEmailPayload(params: {
  target: EventReminderTarget;
  settings: DeptSettings;
  workspaceId: string;
  origin: string;
  replyToEmail?: string;
}): {
  recipientEmail: string;
  participantName: string;
  subject: string;
  htmlContent: string;
  textContent: string;
} {
  const { target, settings, workspaceId, origin, replyToEmail } = params;
  const { form, record, participantName, recipientEmail, hoursRemaining, deadlineLabel } = target;
  const regNo = extractRecordRegNoSafe(record, form);
  const verificationCode =
    record.verificationCode ||
    getRecordVerificationCode({ id: record.id, formId: form.id }, settings.refPrefix);
  const verificationUrl = buildVerificationUrl(record.id, verificationCode, origin, workspaceId);
  const formUrl = buildShareableFormUrl(form.id, origin, workspaceId);

  const recipient: EmailRecipientCandidate = {
    id: record.id,
    sourceType: 'record',
    email: recipientEmail,
    name: participantName,
    regNo,
    formId: form.id,
    formTitle: form.title,
    formCategory: form.category,
    status: record.status,
    certificateStatus: record.certificateStatus,
    certificateId: getCertificateId(record, settings.refPrefix),
    verificationCode,
    verificationUrl,
    formUrl,
    record,
    form,
  };

  const hoursText =
    hoursRemaining <= 1
      ? 'less than 1 hour'
      : hoursRemaining < 24
        ? `about ${hoursRemaining} hours`
        : `${Math.round(hoursRemaining / 24)} day(s)`;

  const venueLine = form.venue ? `\nVenue: ${form.venue}` : '';
  const bodyText = `Dear ${participantName},

This is an automated reminder for "${form.title}" (${hoursText} remaining until ${deadlineLabel}).${venueLine}
Your Verification Code: ${verificationCode}

Please keep your digital entry pass ready for smooth QR check-in.

Best regards,
${settings.departmentName || settings.universityName || 'Event Organizing Committee'}`;

  const subject = `Reminder: ${form.title} (${deadlineLabel})`;
  const htmlContent = buildBrandedEmailHtml({
    subject,
    bodyText,
    settings,
    recipient,
    subtitle: 'Automated Event Reminder',
    categoryLabel: 'Upcoming Reminder',
    ctaLabel: 'View Your Entry Pass',
    ctaUrl: verificationUrl,
    includeVerificationBox: true,
    includeSummaryCard: true,
    eventVenue: form.venue,
    eventDeadline: deadlineLabel,
    replyToEmail,
    formReferenceId: form.id,
    preheaderText: `Reminder for ${form.title} — ${deadlineLabel}`,
    origin,
    forDelivery: true,
  });

  const textContent = `${bodyText}\n\nDigital Entry Pass: ${verificationUrl}`;

  return {
    recipientEmail,
    participantName,
    subject,
    htmlContent,
    textContent,
  };
}

// === LocalStorage Persistence Helpers (Quota-Safe & Offline-Resilient) ===

function safeWorkspaceKey(workspaceId?: string): string {
  return (workspaceId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function loadAutomationLogs(workspaceId?: string): AutomationLogEntry[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(`${LOG_STORAGE_PREFIX}${safeWorkspaceKey(workspaceId)}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AutomationLogEntry[]).slice(0, MAX_AUTOMATION_LOGS) : [];
  } catch {
    return [];
  }
}

export function saveAutomationLogs(
  workspaceId: string | undefined,
  logs: AutomationLogEntry[]
): AutomationLogEntry[] {
  const trimmed = logs.slice(0, MAX_AUTOMATION_LOGS);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(
        `${LOG_STORAGE_PREFIX}${safeWorkspaceKey(workspaceId)}`,
        JSON.stringify(trimmed)
      );
    } catch {
      // Ignore quota errors
    }
  }
  return trimmed;
}

export function appendAutomationLog(
  workspaceId: string | undefined,
  existing: AutomationLogEntry[],
  entry: Omit<AutomationLogEntry, 'id' | 'timestamp'> & { id?: string; timestamp?: string }
): AutomationLogEntry[] {
  const full: AutomationLogEntry = {
    id: entry.id || `auto-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
    ruleId: entry.ruleId,
    ruleLabel: entry.ruleLabel,
    trigger: entry.trigger,
    formId: entry.formId,
    formTitle: entry.formTitle,
    affectedCount: entry.affectedCount,
    status: entry.status,
    summary: entry.summary,
  };
  return saveAutomationLogs(workspaceId, [full, ...existing]);
}

function loadLedgerSet(prefix: string, workspaceId?: string): Set<string> {
  if (typeof window === 'undefined' || !window.localStorage) return new Set();
  try {
    const raw = window.localStorage.getItem(`${prefix}${safeWorkspaceKey(workspaceId)}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function saveLedgerSet(prefix: string, workspaceId: string | undefined, keys: Set<string>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const list = Array.from(keys).slice(-2000);
    window.localStorage.setItem(`${prefix}${safeWorkspaceKey(workspaceId)}`, JSON.stringify(list));
  } catch {
    // Ignore storage limits
  }
}

export function loadSentReminderLedger(workspaceId?: string): Set<string> {
  return loadLedgerSet(REMINDER_LEDGER_PREFIX, workspaceId);
}

export function markReminderSentInLedger(
  workspaceId: string | undefined,
  dedupeKey: string
): Set<string> {
  const set = loadSentReminderLedger(workspaceId);
  set.add(dedupeKey);
  saveLedgerSet(REMINDER_LEDGER_PREFIX, workspaceId, set);
  return set;
}

export function loadSentPassLedger(workspaceId?: string): Set<string> {
  return loadLedgerSet(PASS_LEDGER_PREFIX, workspaceId);
}

export function markPassSentInLedger(
  workspaceId: string | undefined,
  dedupeKey: string
): Set<string> {
  const set = loadSentPassLedger(workspaceId);
  set.add(dedupeKey);
  saveLedgerSet(PASS_LEDGER_PREFIX, workspaceId, set);
  return set;
}

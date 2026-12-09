import type {
  CertificateEligibilityMode,
  CertificateFormMode,
  CertificateRetryJob,
  DeptForm,
  FormRecord,
} from '../types';
import { getRecordAttendance } from './attendanceEngine';
import { isCertificateOwnedByForm } from './certificatePersistence';
import {
  extractParticipantName,
  extractRecordEmail,
  getRecordVerificationCode,
} from './deptLogic';
import {
  resolveCertificateEligibilityMode,
  resolveCertificateFormMode,
} from './seminarCertificateClaim';

export interface CertificateEligibilityResult {
  eligible: boolean;
  mode: CertificateEligibilityMode;
  modeLabel: string;
  reason?: string;
  missingSteps: string[];
  unmetRequirements: string[];
}

export interface CertificateReadinessCheck {
  readyForLive: boolean;
  mode: CertificateFormMode;
  modeLabel: string;
  templateReady: boolean;
  nameFieldMapped: boolean;
  emailFieldMapped: boolean;
  mailReady: boolean;
  warnings: string[];
  issues: string[];
}

export interface AutoDispatchTransitionResult {
  shouldDispatch: boolean;
  triggerSource?: 'present' | 'verified';
  recipientEmail?: string;
}

export type RegisteredCertificateLookupResult =
  | {
      ok: true;
      matched: true;
      blocked?: false;
      blockedCnic?: false;
      notFound?: false;
      record: FormRecord;
      sourceForm: DeptForm;
      eligibility: CertificateEligibilityResult;
      error?: undefined;
      reason?: undefined;
    }
  | {
      ok: false;
      matched: false;
      blocked?: boolean;
      blockedCnic?: boolean;
      notFound?: boolean;
      record?: undefined;
      sourceForm?: undefined;
      eligibility?: undefined;
      error: string;
      reason: string;
    };

const RETRY_QUEUE_STORAGE_PREFIX = 'deptos_cert_retry_queue_v1_';
export const DEFAULT_MAX_RETRY_ATTEMPTS = 5;
const BACKOFF_DELAYS_MS = [30_000, 120_000, 600_000, 1_800_000, 3_600_000];

export function formatCertificateModeLabel(mode: CertificateFormMode): string {
  switch (mode) {
    case 'registered_qr':
      return 'Type 1 · Registered Student QR';
    case 'walkin_form':
      return 'Type 2 · Walk-In Certificate Form';
    default:
      return 'Standard Registration Form';
  }
}

export function formatEligibilityLabel(mode: CertificateEligibilityMode): string {
  switch (mode) {
    case 'verified':
      return 'Verified Participants Only';
    case 'present':
      return 'Checked-In (Present) Only';
    case 'paid':
      return 'Paid Participants Only';
    case 'present_and_paid':
      return 'Present + Paid Only';
    default:
      return 'All Registered Students';
  }
}

/**
 * Evaluates whether an already-registered participant meets the form's configured
 * certificate eligibility gate (`all` | `verified` | `present` | `paid` | `present_and_paid`).
 */
export function evaluateCertificateEligibility(
  record: Pick<FormRecord, 'status' | 'data' | 'payment'>,
  form?: DeptForm | null,
  overrideMode?: CertificateEligibilityMode
): CertificateEligibilityResult {
  const mode = overrideMode || resolveCertificateEligibilityMode(form);
  const modeLabel = formatEligibilityLabel(mode);
  const missingSteps: string[] = [];

  if (mode === 'all') {
    return {
      eligible: true,
      mode,
      modeLabel,
      missingSteps,
      unmetRequirements: missingSteps,
    };
  }

  const attendanceStatus = getRecordAttendance(record).status;
  const paymentStatus = record.payment?.status || 'Unpaid';
  const isVerified = record.status === 'Verified';
  const isPresent = attendanceStatus === 'Present';
  const isPaid = paymentStatus === 'Paid' || paymentStatus === 'Refunded';

  if (mode === 'verified' && !isVerified) {
    missingSteps.push('Coordinator verification (Verified) required');
  }
  if ((mode === 'present' || mode === 'present_and_paid') && !isPresent) {
    missingSteps.push('Event attendance check-in (Present) required');
  }
  if ((mode === 'paid' || mode === 'present_and_paid') && !isPaid) {
    missingSteps.push('Registration fee confirmation (Paid) required');
  }

  if (missingSteps.length === 0) {
    return {
      eligible: true,
      mode,
      modeLabel,
      missingSteps,
      unmetRequirements: missingSteps,
    };
  }

  return {
    eligible: false,
    mode,
    modeLabel,
    missingSteps,
    unmetRequirements: missingSteps,
    reason: `Your certificate is locked until the following requirement is completed: ${missingSteps.join(' and ')}.`,
  };
}

/**
 * Pre-flight readiness audit shown in Forms & Certificate Studio before projecting QR codes
 * or sharing certificate links.
 */
export function evaluateCertificateReadiness(
  form: DeptForm | null | undefined,
  mailConnected = true
): CertificateReadinessCheck {
  if (!form) {
    const warnings = ['Select a form first.'];
    return {
      readyForLive: false,
      mode: 'standard',
      modeLabel: formatCertificateModeLabel('standard'),
      templateReady: false,
      nameFieldMapped: false,
      emailFieldMapped: false,
      mailReady: mailConnected,
      warnings,
      issues: warnings,
    };
  }
  const mode = resolveCertificateFormMode(form);
  const modeLabel = formatCertificateModeLabel(mode);
  const cfg = form.certificateConfig;
  const templateReady = isCertificateOwnedByForm(cfg, form.id);
  const fieldIds = new Set(form.fields.map((f) => f.id));
  const nameFieldMapped = Boolean(
    (cfg?.nameFieldId && fieldIds.has(cfg.nameFieldId)) ||
      form.fields.some((f) => /name/i.test(f.label) || f.id === 'fullName')
  );
  const emailFieldMapped = Boolean(
    (cfg?.emailFieldId && fieldIds.has(cfg.emailFieldId)) ||
      form.fields.some((f) => f.type === 'email' || /email/i.test(f.label))
  );
  const warnings: string[] = [];

  if (mode !== 'standard' && !templateReady) {
    warnings.push(
      'Upload your certificate artwork in Certificate Studio before sharing the QR code.'
    );
  }
  if (mode === 'walkin_form' && !nameFieldMapped) {
    warnings.push('Add a Full Name field so participant names print on certificates.');
  }
  if (mode !== 'standard' && cfg?.autoSendOnSubmit !== false && !mailConnected) {
    warnings.push(
      'Email delivery service is offline — PDF & PNG downloads still work, and emails will queue for auto-retry.'
    );
  }

  return {
    readyForLive:
      mode === 'standard'
        ? templateReady
        : templateReady && (mode === 'registered_qr' || nameFieldMapped),
    mode,
    modeLabel,
    templateReady,
    nameFieldMapped,
    emailFieldMapped,
    mailReady: mailConnected,
    warnings,
    issues: warnings,
  };
}

/**
 * Pure idempotent transition guard for event-driven automatic certificate emailing.
 * Fires ONLY when a participant transitions into Present (when `autoEmailOnPresent` is on)
 * or Verified (when `autoEmailOnVerified` is on), and NEVER re-sends if already Sent.
 */
export function shouldAutoDispatchOnRecordTransition(
  prevRecord: FormRecord | null | undefined,
  nextRecord: FormRecord,
  form: DeptForm | null | undefined
): AutoDispatchTransitionResult {
  if (!form || !nextRecord || nextRecord.formId !== form.id) {
    return { shouldDispatch: false };
  }
  const cfg = form.certificateConfig;
  if (!cfg || !isCertificateOwnedByForm(cfg, form.id)) {
    return { shouldDispatch: false };
  }
  // Idempotency guard: never re-dispatch if already Sent
  if (nextRecord.certificateStatus === 'Sent' || Boolean(nextRecord.certificateSentAt)) {
    return { shouldDispatch: false };
  }

  const email = extractRecordEmail(nextRecord).trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { shouldDispatch: false };
  }

  const prevAttendance = prevRecord ? getRecordAttendance(prevRecord).status : 'Absent';
  const nextAttendance = getRecordAttendance(nextRecord).status;
  if (cfg.autoEmailOnPresent && nextAttendance === 'Present' && prevAttendance !== 'Present') {
    return { shouldDispatch: true, triggerSource: 'present', recipientEmail: email };
  }

  if (
    cfg.autoEmailOnVerified &&
    nextRecord.status === 'Verified' &&
    prevRecord?.status !== 'Verified'
  ) {
    return { shouldDispatch: true, triggerSource: 'verified', recipientEmail: email };
  }

  return { shouldDispatch: false };
}

/**
 * Computes exponential backoff timestamp for the next automatic retry attempt.
 */
export function computeNextRetryAt(attempts: number, nowMs: number = Date.now()): string {
  const idx = Math.max(0, Math.min(BACKOFF_DELAYS_MS.length - 1, Math.floor(attempts) - 1));
  return new Date(nowMs + BACKOFF_DELAYS_MS[idx]).toISOString();
}

export function loadCertificateRetryQueue(workspaceId: string): CertificateRetryJob[] {
  if (typeof window === 'undefined' || !workspaceId) return [];
  try {
    const raw = window.localStorage.getItem(`${RETRY_QUEUE_STORAGE_PREFIX}${workspaceId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CertificateRetryJob[]) : [];
  } catch {
    return [];
  }
}

export function saveCertificateRetryQueue(
  workspaceId: string,
  jobs: CertificateRetryJob[]
): void {
  if (typeof window === 'undefined' || !workspaceId) return;
  try {
    if (jobs.length === 0) {
      window.localStorage.removeItem(`${RETRY_QUEUE_STORAGE_PREFIX}${workspaceId}`);
    } else {
      window.localStorage.setItem(
        `${RETRY_QUEUE_STORAGE_PREFIX}${workspaceId}`,
        JSON.stringify(jobs.slice(0, 200))
      );
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function upsertCertificateRetryJob(
  jobs: CertificateRetryJob[],
  input: {
    workspaceId: string;
    formId: string;
    formTitle: string;
    recordId: string;
    participantName: string;
    recipientEmail: string;
    triggerSource: CertificateRetryJob['triggerSource'];
    lastError?: string;
    error?: string;
    maxAttempts?: number;
  },
  nowMs: number = Date.now()
): CertificateRetryJob[] {
  const key = `${input.formId}::${input.recordId}`;
  const existing = jobs.find((j) => `${j.formId}::${j.recordId}` === key);
  const nowIso = new Date(nowMs).toISOString();
  const nextAttempts = existing ? existing.attempts + 1 : 1;
  const maxAttempts = input.maxAttempts ?? existing?.maxAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS;

  const updatedJob: CertificateRetryJob = {
    id: existing?.id || `cert-job-${input.recordId}-${nowMs}`,
    workspaceId: input.workspaceId,
    formId: input.formId,
    formTitle: input.formTitle,
    recordId: input.recordId,
    participantName: input.participantName || 'Participant',
    recipientEmail: input.recipientEmail,
    triggerSource: existing?.triggerSource || input.triggerSource,
    attempts: nextAttempts,
    maxAttempts,
    nextRetryAt: computeNextRetryAt(nextAttempts, nowMs),
    lastError: input.lastError || input.error || 'Temporary delivery error',
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const remaining = jobs.filter((j) => `${j.formId}::${j.recordId}` !== key);
  return [updatedJob, ...remaining];
}

export function removeCertificateRetryJob(
  jobs: CertificateRetryJob[],
  formIdOrRecordOrJobId: string,
  maybeRecordId?: string
): CertificateRetryJob[] {
  if (maybeRecordId) {
    return jobs.filter(
      (j) => !(j.formId === formIdOrRecordOrJobId && j.recordId === maybeRecordId)
    );
  }
  return jobs.filter(
    (j) => j.id !== formIdOrRecordOrJobId && j.recordId !== formIdOrRecordOrJobId
  );
}

export function getDueRetryJobs(
  jobs: CertificateRetryJob[],
  nowMs: number = Date.now()
): CertificateRetryJob[] {
  return jobs.filter((j) => {
    if (j.attempts >= j.maxAttempts) return false;
    const dueMs = Date.parse(j.nextRetryAt);
    return !Number.isFinite(dueMs) || dueMs <= nowMs;
  });
}

function normalizeLookupToken(raw: string): string {
  const trimmed = String(raw || '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return trimmed.replace(/\s+/g, '');
  return trimmed.replace(/[^a-z0-9]/g, '');
}

function looksLikeCnic(raw: string): boolean {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 13 && /^\d{5}-?\d{7}-?\d$/.test(String(raw || '').trim())) {
    return true;
  }
  return (
    digits.length === 13 &&
    !String(raw || '').includes('@') &&
    !/[a-zA-Z]/.test(String(raw || ''))
  );
}

/**
 * Strips private/sensitive fields (CNIC, internal admin notes, payment slips) from a record
 * before presenting it on a public Type 1 certificate claim screen.
 */
export function sanitizeRecordForPublicCertificateClaim(record: FormRecord): FormRecord {
  const safeData: Record<string, string> = {};
  for (const [k, v] of Object.entries(record.data || {})) {
    if (/cnic|nic|national.?id|passport|secret|password/i.test(k)) continue;
    safeData[k] = String(v ?? '');
  }
  return {
    ...record,
    data: safeData,
    notes: undefined,
    attachments: undefined,
  };
}

/**
 * Privacy-safe Type 1 Registered Student lookup strictly scoped to `targetForm` / `form`
 * (and its optional linked `registeredSourceFormId`). Requires exact normalized Email,
 * Registration/Roll No, or Verification Code and blocks 13-digit CNICs.
 */
export function findRegisteredParticipantForCertificateClaim(params: {
  query: string;
  targetForm?: DeptForm;
  form?: DeptForm;
  records: FormRecord[];
  forms?: DeptForm[];
  refPrefix?: string;
}): RegisteredCertificateLookupResult {
  const targetForm = params.targetForm || params.form;
  if (!targetForm) {
    const msg = 'Certificate form configuration is unavailable.';
    return { ok: false, matched: false, error: msg, reason: msg };
  }

  const rawQuery = String(params.query || '').trim();
  if (!rawQuery || rawQuery.length < 3) {
    const msg = 'Enter your exact Registration Number, University Email, or Pass ID.';
    return { ok: false, matched: false, error: msg, reason: msg };
  }
  if (looksLikeCnic(rawQuery)) {
    const msg =
      'For your privacy, CNIC lookups are disabled. Use your Registration No, Email, or Pass ID instead.';
    return {
      ok: false,
      matched: false,
      blocked: true,
      blockedCnic: true,
      error: msg,
      reason: msg,
    };
  }

  const normalizedQuery = normalizeLookupToken(rawQuery);
  const linkedSourceId = targetForm.certificateConfig?.registeredSourceFormId?.trim();
  const allowedFormIds = new Set<string>([targetForm.id]);
  if (linkedSourceId) allowedFormIds.add(linkedSourceId);

  const scopedRecords = params.records.filter((r) => allowedFormIds.has(r.formId));
  const formById = new Map<string, DeptForm>([[targetForm.id, targetForm]]);
  for (const f of params.forms || []) {
    formById.set(f.id, f);
  }

  for (const rec of scopedRecords) {
    const recForm = formById.get(rec.formId) || targetForm;
    const candidateTokens = new Set<string>();
    const email = extractRecordEmail(rec);
    if (email) candidateTokens.add(normalizeLookupToken(email));
    const vCode = getRecordVerificationCode(rec, params.refPrefix || 'UETM');
    if (vCode) candidateTokens.add(normalizeLookupToken(vCode));
    if (rec.certificateId) candidateTokens.add(normalizeLookupToken(rec.certificateId));

    for (const [fieldKey, val] of Object.entries(rec.data || {})) {
      if (/cnic|nic|national.?id|passport/i.test(fieldKey)) continue;
      const strVal = String(val || '').trim();
      if (!strVal) continue;
      const fieldMeta = recForm.fields.find((f) => f.id === fieldKey);
      const label = fieldMeta?.label || fieldKey;
      const isIdentifier =
        fieldMeta?.type === 'email' ||
        /email|reg|roll|student.?id|pass|code/i.test(`${fieldKey} ${label}`) ||
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(strVal);
      if (isIdentifier) {
        candidateTokens.add(normalizeLookupToken(strVal));
      }
    }

    if (candidateTokens.has(normalizedQuery)) {
      const eligibility = evaluateCertificateEligibility(rec, targetForm);
      const safeRec = sanitizeRecordForPublicCertificateClaim(rec);
      return {
        ok: true,
        matched: true,
        record: safeRec,
        sourceForm: recForm,
        eligibility,
      };
    }
  }

  const msg = `No registration matched "${rawQuery}" for "${targetForm.title}". Double-check your exact Registration No or Email, or contact the event coordinator.`;
  return {
    ok: false,
    matched: false,
    notFound: true,
    error: msg,
    reason: msg,
  };
}

/**
 * Builds a clean helper summary of participant name + email for retry jobs.
 */
export function extractRetryJobMeta(
  record: FormRecord,
  form: DeptForm
): {
  participantName: string;
  recipientEmail: string;
} {
  return {
    participantName: extractParticipantName(record, form),
    recipientEmail: extractRecordEmail(record).trim(),
  };
}

import type { CertificateConfig, DeptForm, DeptSettings } from '../types';
import {
  createDefaultCertificateFields,
  DEFAULT_CERT_PRIMARY_TEXT_COLOR,
  hasUploadedCertificateTemplate,
} from './certificateEngine';

export interface ClaimCountdownState {
  hasDeadline: boolean;
  expired: boolean;
  totalSeconds: number;
  formatted: string;
  urgent: boolean;
  closesAtLabel: string;
}

export interface SeminarPinValidationResult {
  required: boolean;
  valid: boolean;
  error?: string;
}

export interface DeviceClaimReceipt {
  formId: string;
  recordId: string;
  certificateId: string;
  participantName: string;
  recipientEmail: string;
  claimedAt: string;
}

export const SEMINAR_QUICK_WINDOW_PRESETS: Array<{ label: string; minutes: number }> = [
  { label: '15 min', minutes: 15 },
  { label: '30 min', minutes: 30 },
  { label: '1 hour', minutes: 60 },
  { label: '2 hours', minutes: 120 },
];

const DEVICE_CLAIM_STORAGE_PREFIX = 'deptos_seminar_claim_v1_';

/**
 * Normalizes a seminar hall PIN code for storage and case-insensitive comparison.
 */
export function normalizeSeminarPin(raw: string | undefined | null): string {
  return String(raw ?? '')
    .replace(/\s+/g, '')
    .toUpperCase()
    .slice(0, 12);
}

/**
 * Generates an easy-to-read numeric seminar hall PIN (avoids ambiguous leading zeros).
 */
export function generateSeminarPin(length = 4): string {
  const safeLen = Math.max(4, Math.min(8, Math.floor(length)));
  let pin = '';
  for (let i = 0; i < safeLen; i += 1) {
    const min = i === 0 ? 1 : 0;
    const digit = min + Math.floor(Math.random() * (10 - min));
    pin += String(digit);
  }
  return pin;
}

/**
 * Returns true if the form is configured in Instant QR Seminar Certificate Claim Mode.
 */
export function isInstantCertificateClaimForm(form?: DeptForm | null): boolean {
  return Boolean(form?.certificateConfig?.instantClaimMode);
}

/**
 * Returns true when Instant Claim Mode is active AND a form-owned certificate template is uploaded.
 */
export function isInstantCertificateReady(form?: DeptForm | null): boolean {
  if (!form || !form.certificateConfig?.instantClaimMode) return false;
  return hasUploadedCertificateTemplate(form.certificateConfig, form.id);
}

/**
 * Resolves effective instant-claim download/email behavior for a form.
 */
export function resolveInstantClaimBehavior(form?: DeptForm | null): {
  instantClaim: boolean;
  certificateReady: boolean;
  autoDownloadPdf: boolean;
  autoDownloadPng: boolean;
  autoEmailCertificate: boolean;
  suppressVerificationBadge: boolean;
  requireAccessPin: boolean;
  showCountdown: boolean;
} {
  const cfg = form?.certificateConfig;
  const instantClaim = Boolean(cfg?.instantClaimMode);
  const certificateReady = Boolean(form && instantClaim && hasUploadedCertificateTemplate(cfg, form.id));
  const requireAccessPin = Boolean(
    instantClaim && cfg?.requireAccessPin && normalizeSeminarPin(cfg.accessPin).length >= 3
  );

  return {
    instantClaim,
    certificateReady,
    autoDownloadPdf: certificateReady && cfg?.autoDownloadPdf !== false,
    autoDownloadPng: certificateReady && cfg?.autoDownloadPng !== false,
    autoEmailCertificate: certificateReady && cfg?.autoSendOnSubmit !== false,
    // Confirmed user preference: Seminar Certificate (PDF + PNG) only — suppress generic Verification Badge auto-download
    suppressVerificationBadge: certificateReady,
    requireAccessPin,
    showCountdown: instantClaim && cfg?.showCountdownOnPublicForm !== false,
  };
}

/**
 * Validates a participant-entered seminar hall PIN against the form's configured PIN.
 */
export function validateSeminarAccessPin(
  form: DeptForm | null | undefined,
  enteredPin: string | undefined | null
): SeminarPinValidationResult {
  const cfg = form?.certificateConfig;
  if (!cfg?.instantClaimMode || !cfg.requireAccessPin) {
    return { required: false, valid: true };
  }
  const expected = normalizeSeminarPin(cfg.accessPin);
  if (!expected) {
    return { required: false, valid: true };
  }
  const actual = normalizeSeminarPin(enteredPin);
  if (!actual) {
    return {
      required: true,
      valid: false,
      error: 'Enter the Seminar Hall PIN announced by the organizer to claim your certificate.',
    };
  }
  if (actual !== expected) {
    return {
      required: true,
      valid: false,
      error: 'Invalid Seminar Hall PIN. Check the code displayed on the seminar screen and try again.',
    };
  }
  return { required: true, valid: true };
}

/**
 * Formats a Date into local `YYYY-MM-DDTHH:mm` string compatible with datetime-local inputs.
 */
export function formatDateTimeLocalInput(dateMs: number): string {
  const d = new Date(dateMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Computes a `closeAt` value `minutesFromNow` minutes in the future.
 */
export function computeQuickWindowCloseAt(
  minutesFromNow: number,
  nowMs: number = Date.now()
): string {
  const clamped = Math.max(1, Math.min(24 * 60 * 14, Math.round(minutesFromNow)));
  return formatDateTimeLocalInput(nowMs + clamped * 60_000);
}

/**
 * Extends an existing `closeAt` timestamp by `addMinutes` (or starts from `nowMs` if unset or already expired).
 */
export function extendCloseAtWindow(
  currentCloseAt: string | undefined,
  addMinutes: number,
  nowMs: number = Date.now()
): string {
  const existingMs = currentCloseAt ? new Date(currentCloseAt).getTime() : NaN;
  const baseMs = Number.isFinite(existingMs) && existingMs > nowMs ? existingMs : nowMs;
  const clamped = Math.max(1, Math.min(24 * 60 * 14, Math.round(addMinutes)));
  return formatDateTimeLocalInput(baseMs + clamped * 60_000);
}

/**
 * Formats live remaining time until `closeAt` for both Projector QR Mode and the Participant Claim Page.
 */
export function formatClaimCountdown(
  closeAt: string | undefined,
  nowMs: number = Date.now()
): ClaimCountdownState {
  if (!closeAt) {
    return {
      hasDeadline: false,
      expired: false,
      totalSeconds: 0,
      formatted: 'Open — No Timer',
      urgent: false,
      closesAtLabel: '',
    };
  }

  const closeMs = new Date(closeAt).getTime();
  if (Number.isNaN(closeMs)) {
    return {
      hasDeadline: false,
      expired: false,
      totalSeconds: 0,
      formatted: 'Open — No Timer',
      urgent: false,
      closesAtLabel: '',
    };
  }

  const diffMs = closeMs - nowMs;
  const closesAtLabel = new Date(closeMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  if (diffMs <= 0) {
    return {
      hasDeadline: true,
      expired: true,
      totalSeconds: 0,
      formatted: '00:00',
      urgent: true,
      closesAtLabel,
    };
  }

  const totalSeconds = Math.ceil(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');

  let formatted: string;
  if (days > 0) {
    formatted = `${days}d ${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  } else if (hours > 0) {
    formatted = `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  } else {
    formatted = `${pad(mins)}:${pad(secs)}`;
  }

  return {
    hasDeadline: true,
    expired: false,
    totalSeconds,
    formatted,
    urgent: totalSeconds <= 300,
    closesAtLabel,
  };
}

/**
 * Builds a ready-to-launch Seminar Certificate Claim Form pre-populated with fast-claim fields,
 * duplicate protection, a 60-minute live claim window, and Instant Certificate Claim defaults.
 */
export function createSeminarCertificateFormTemplate(
  settings: Pick<DeptSettings, 'departmentName' | 'universityName'>,
  nowMs: number = Date.now()
): DeptForm {
  const formId = `form-cert-${nowMs}`;
  const deptName = settings.departmentName?.trim() || 'Department';
  const uniName = settings.universityName?.trim() || 'University';
  const todayStr = new Date(nowMs).toISOString().slice(0, 10);
  const defaultPin = generateSeminarPin(4);

  const certConfig: CertificateConfig = {
    enabled: true,
    autoSendOnSubmit: true,
    instantClaimMode: true,
    autoDownloadPdf: true,
    autoDownloadPng: true,
    requireAccessPin: false,
    accessPin: defaultPin,
    showCountdownOnPublicForm: true,
    ownerFormId: formId,
    templateDataUrl: '',
    autoMatchTextColor: true,
    detectedPrimaryTextColor: DEFAULT_CERT_PRIMARY_TEXT_COLOR,
    nameFieldId: 'fullName',
    regFieldId: 'regNo',
    emailFieldId: 'email',
    emailSubject: 'Your Official Seminar Certificate — {{Event Title}}',
    emailBody: `Dear {{Participant Name}},\n\nThank you for attending {{Event Title}} hosted by ${deptName}, ${uniName}.\n\nYour official seminar certificate (ID: {{Certificate ID}}) is attached in PDF and PNG formats.\n\nWarm regards,\n${deptName}`,
    fields: createDefaultCertificateFields(DEFAULT_CERT_PRIMARY_TEXT_COLOR),
  };

  return {
    id: formId,
    title: 'Seminar Certificate Claim',
    description: `Scan and submit your details below to receive your official seminar certificate from ${deptName} automatically in PDF, PNG, and via email.`,
    category: 'Seminar',
    status: 'Active',
    deadline: todayStr,
    closeAt: computeQuickWindowCloseAt(60, nowMs),
    venue: `${deptName} Seminar Hall`,
    maxResponses: null,
    preventDuplicates: true,
    closedMessage:
      'The seminar certificate claim window has closed. Certificates can no longer be generated or emailed for this session.',
    createdAt: new Date(nowMs).toISOString(),
    fields: [
      {
        id: 'fullName',
        label: 'Full Name (as printed on certificate)',
        type: 'text',
        required: true,
        placeholder: 'Enter your exact full name',
      },
      {
        id: 'regNo',
        label: 'Registration / Roll No',
        type: 'text',
        required: true,
        placeholder: 'e.g., 22MDCS-001',
      },
      {
        id: 'department',
        label: 'Department / Organization',
        type: 'text',
        required: true,
        placeholder: deptName,
      },
      {
        id: 'email',
        label: 'Email Address (for automatic certificate delivery)',
        type: 'email',
        required: true,
        placeholder: 'your.name@university.edu',
      },
    ],
    announcements: { formal: '', friendly: '', urgent: '' },
    certificateConfig: certConfig,
  };
}

export function readDeviceClaimReceipt(formId: string): DeviceClaimReceipt | null {
  if (typeof window === 'undefined' || !formId) return null;
  try {
    const raw = window.localStorage.getItem(`${DEVICE_CLAIM_STORAGE_PREFIX}${formId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DeviceClaimReceipt>;
    if (!parsed || parsed.formId !== formId || !parsed.recordId) return null;
    return {
      formId: parsed.formId,
      recordId: String(parsed.recordId),
      certificateId: String(parsed.certificateId || ''),
      participantName: String(parsed.participantName || ''),
      recipientEmail: String(parsed.recipientEmail || ''),
      claimedAt: String(parsed.claimedAt || ''),
    };
  } catch {
    return null;
  }
}

export function saveDeviceClaimReceipt(receipt: DeviceClaimReceipt): void {
  if (typeof window === 'undefined' || !receipt.formId) return;
  try {
    window.localStorage.setItem(
      `${DEVICE_CLAIM_STORAGE_PREFIX}${receipt.formId}`,
      JSON.stringify(receipt)
    );
  } catch {
    // Ignore storage quota / private mode errors
  }
}

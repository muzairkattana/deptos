import type {
  CertificateConfig,
  CertificateEligibilityMode,
  CertificateFormMode,
  DeptForm,
  DeptSettings,
  FormRecord,
  SeminarClaimVerificationMode,
} from '../types';
import {
  createDefaultCertificateFields,
  DEFAULT_CERT_PRIMARY_TEXT_COLOR,
  hasUploadedCertificateTemplate,
} from './certificateEngine';
import { getRecordAttendance } from './attendanceEngine';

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

export interface SeminarRosterValidationResult {
  required: boolean;
  valid: boolean;
  matchedBy?: string;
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

export const MAX_ROSTER_HASHES = 2000;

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
 * Normalizes an email address or student registration/roll number for reliable matching.
 * - Emails: lowercase + trimmed.
 * - Roll / Reg numbers: lowercase alphanumeric (strips spaces, hyphens, underscores, slashes).
 */
export function normalizeRosterIdentifier(raw: string | undefined | null): string {
  const trimmed = String(raw ?? '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.includes('@')) {
    return trimmed.replace(/\s+/g, '');
  }
  return trimmed.replace(/[^a-z0-9]/g, '');
}

/**
 * Computes a deterministic, privacy-safe 16-char hex digest scoped to `formId`
 * so public form documents can verify roster membership without exposing raw student emails.
 */
export function hashRosterIdentifier(formId: string, rawIdentifier: string): string {
  const normalized = normalizeRosterIdentifier(rawIdentifier);
  if (!normalized) return '';
  const input = `${String(formId || 'form').trim()}::${normalized}`;
  // Dual 32-bit FNV-1a with distinct seeds for a compact 64-bit hex fingerprint
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + ((i + 1) * 31);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Parses newline/comma/semicolon-separated emails or roll numbers into deduplicated roster hashes.
 */
export function buildRosterHashesFromText(
  formId: string,
  rawText: string,
  existingHashes: string[] = []
): { hashes: string[]; addedCount: number; totalCount: number } {
  const set = new Set<string>(existingHashes.filter(Boolean));
  const before = set.size;
  const tokens = String(rawText || '')
    .split(/[\r\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  for (const token of tokens) {
    if (set.size >= MAX_ROSTER_HASHES) break;
    const h = hashRosterIdentifier(formId, token);
    if (h) set.add(h);
  }

  const hashes = Array.from(set).slice(0, MAX_ROSTER_HASHES);
  return {
    hashes,
    addedCount: Math.max(0, hashes.length - before),
    totalCount: hashes.length,
  };
}

/**
 * Extracts authorized participant email and registration/roll number hashes from
 * an existing workspace form's records (optionally filtering strictly to checked-in attendees).
 */
export function buildRosterHashesFromRecords(params: {
  targetFormId: string;
  sourceForm: DeptForm;
  records: FormRecord[];
  checkedInOnly?: boolean;
  existingHashes?: string[];
}): { hashes: string[]; matchedRecords: number; totalCount: number } {
  const { targetFormId, sourceForm, records, checkedInOnly = false, existingHashes = [] } = params;
  const set = new Set<string>(existingHashes.filter(Boolean));

  const identifierFieldIds = new Set<string>();
  for (const field of sourceForm.fields) {
    const idLower = field.id.toLowerCase();
    const labelLower = field.label.toLowerCase();
    if (
      field.type === 'email' ||
      idLower.includes('email') ||
      idLower.includes('reg') ||
      idLower.includes('roll') ||
      labelLower.includes('email') ||
      labelLower.includes('reg') ||
      labelLower.includes('roll')
    ) {
      identifierFieldIds.add(field.id);
    }
  }

  let matchedRecords = 0;
  for (const rec of records) {
    if (rec.formId !== sourceForm.id) continue;
    if (checkedInOnly && getRecordAttendance(rec).status !== 'Present') continue;
    let addedForRecord = false;
    for (const [key, val] of Object.entries(rec.data || {})) {
      const strVal = String(val || '').trim();
      if (!strVal) continue;
      const isEmailVal = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(strVal);
      if (!isEmailVal && !identifierFieldIds.has(key)) continue;
      if (set.size >= MAX_ROSTER_HASHES) break;
      const h = hashRosterIdentifier(targetFormId, strVal);
      if (h) {
        set.add(h);
        addedForRecord = true;
      }
    }
    if (addedForRecord) matchedRecords += 1;
  }

  const hashes = Array.from(set).slice(0, MAX_ROSTER_HASHES);
  return {
    hashes,
    matchedRecords,
    totalCount: hashes.length,
  };
}

/**
 * Resolves the active per-form claim verification mode (`open` | `pin` | `roster`)
 * with full backward compatibility for existing `requireAccessPin` configs.
 */
export function resolveClaimVerificationMode(
  form?: DeptForm | null
): SeminarClaimVerificationMode {
  const cfg = form?.certificateConfig;
  if (!cfg) return 'open';
  if (
    cfg.claimVerificationMode === 'open' ||
    cfg.claimVerificationMode === 'pin' ||
    cfg.claimVerificationMode === 'roster'
  ) {
    return cfg.claimVerificationMode;
  }
  return cfg.requireAccessPin ? 'pin' : 'open';
}

/**
 * Resolves the explicit Certificate Form Mode (`standard` | `registered_qr` | `walkin_form`)
 * with full backward compatibility for existing `instantClaimMode` forms.
 */
export function resolveCertificateFormMode(form?: DeptForm | null): CertificateFormMode {
  const cfg = form?.certificateConfig;
  if (!cfg) return 'standard';
  if (
    cfg.certificateFormMode === 'registered_qr' ||
    cfg.certificateFormMode === 'walkin_form' ||
    cfg.certificateFormMode === 'standard'
  ) {
    return cfg.certificateFormMode;
  }
  if (cfg.instantClaimMode) return 'walkin_form';
  return 'standard';
}

/**
 * Resolves the eligibility gate for Type 1 (Registered Student QR) certificate downloads.
 */
export function resolveCertificateEligibilityMode(
  form?: DeptForm | null
): CertificateEligibilityMode {
  const raw = form?.certificateConfig?.eligibilityMode;
  if (
    raw === 'all' ||
    raw === 'verified' ||
    raw === 'present' ||
    raw === 'paid' ||
    raw === 'present_and_paid'
  ) {
    return raw;
  }
  return 'all';
}

/**
 * Returns true if the form is configured as either Type 1 (Registered QR) or Type 2 (Walk-In Certificate Form).
 */
export function isInstantCertificateClaimForm(form?: DeptForm | null): boolean {
  const mode = resolveCertificateFormMode(form);
  return mode === 'walkin_form' || mode === 'registered_qr' || Boolean(form?.certificateConfig?.instantClaimMode);
}

/**
 * Returns true when a certificate mode is active AND a form-owned certificate template is uploaded.
 */
export function isInstantCertificateReady(form?: DeptForm | null): boolean {
  if (!form || !isInstantCertificateClaimForm(form)) return false;
  return hasUploadedCertificateTemplate(form.certificateConfig, form.id);
}

/**
 * Resolves effective certificate claim, download, email, and pass-suppression behavior for a form.
 * CRITICAL: On both Type 1 (`registered_qr`) and Type 2 (`walkin_form`) certificate forms,
 * `suppressVerificationBadge` is ALWAYS true so an Entry Pass is never auto-downloaded by mistake.
 */
export function resolveInstantClaimBehavior(form?: DeptForm | null): {
  certificateFormMode: CertificateFormMode;
  eligibilityMode: CertificateEligibilityMode;
  instantClaim: boolean;
  isRegisteredQrMode: boolean;
  isWalkInCertificateMode: boolean;
  certificateReady: boolean;
  verificationMode: SeminarClaimVerificationMode;
  autoDownloadPdf: boolean;
  autoDownloadPng: boolean;
  enableZipDownload: boolean;
  autoDownloadOnPersonalQr: boolean;
  autoEmailCertificate: boolean;
  autoEmailOnPresent: boolean;
  autoEmailOnVerified: boolean;
  autoRetryFailedEmails: boolean;
  emailAttachmentFormat: 'pdf' | 'both';
  suppressVerificationBadge: boolean;
  requireAccessPin: boolean;
  requireRosterMatch: boolean;
  rosterCount: number;
  showCountdown: boolean;
} {
  const cfg = form?.certificateConfig;
  const certificateFormMode = resolveCertificateFormMode(form);
  const eligibilityMode = resolveCertificateEligibilityMode(form);
  const isRegisteredQrMode = certificateFormMode === 'registered_qr';
  const isWalkInCertificateMode = certificateFormMode === 'walkin_form';
  const instantClaim = isRegisteredQrMode || isWalkInCertificateMode || Boolean(cfg?.instantClaimMode);
  const hasTemplate = Boolean(form && hasUploadedCertificateTemplate(cfg, form.id));
  const certificateReady = Boolean(instantClaim && hasTemplate);
  const verificationMode = resolveClaimVerificationMode(form);
  const requireAccessPin = Boolean(
    isWalkInCertificateMode &&
      verificationMode === 'pin' &&
      normalizeSeminarPin(cfg?.accessPin).length >= 3
  );
  const rosterHashes = Array.isArray(cfg?.rosterAllowedHashes) ? cfg!.rosterAllowedHashes : [];
  const requireRosterMatch = Boolean(isWalkInCertificateMode && verificationMode === 'roster');

  return {
    certificateFormMode,
    eligibilityMode,
    instantClaim,
    isRegisteredQrMode,
    isWalkInCertificateMode,
    certificateReady,
    verificationMode,
    autoDownloadPdf: certificateReady && cfg?.autoDownloadPdf !== false,
    autoDownloadPng: certificateReady && cfg?.autoDownloadPng !== false,
    enableZipDownload: cfg?.enableZipDownload !== false,
    autoDownloadOnPersonalQr: cfg?.autoDownloadOnPersonalQr !== false,
    autoEmailCertificate: certificateReady && cfg?.autoSendOnSubmit !== false,
    autoEmailOnPresent: Boolean(cfg?.autoEmailOnPresent),
    autoEmailOnVerified: Boolean(cfg?.autoEmailOnVerified),
    autoRetryFailedEmails: cfg?.autoRetryFailedEmails !== false,
    emailAttachmentFormat: cfg?.emailAttachmentFormat === 'both' ? 'both' : 'pdf',
    // Strictly never auto-download Verification Entry Pass on Type 1 or Type 2 Certificate Forms
    suppressVerificationBadge: instantClaim,
    requireAccessPin,
    requireRosterMatch,
    rosterCount: cfg?.rosterAllowedCount ?? rosterHashes.length,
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
  if (!cfg?.instantClaimMode) {
    return { required: false, valid: true };
  }
  const mode = resolveClaimVerificationMode(form);
  if (mode !== 'pin') {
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
 * Validates whether a participant's submitted Email or Registration/Roll No appears on the
 * form's authorized attendee roster when Roster Match mode is enabled.
 */
export function validateSeminarRosterMatch(
  form: DeptForm | null | undefined,
  candidateData: Record<string, string>
): SeminarRosterValidationResult {
  const cfg = form?.certificateConfig;
  if (!form || !cfg?.instantClaimMode) {
    return { required: false, valid: true };
  }
  if (resolveClaimVerificationMode(form) !== 'roster') {
    return { required: false, valid: true };
  }
  const allowedHashes = Array.isArray(cfg.rosterAllowedHashes)
    ? cfg.rosterAllowedHashes.filter(Boolean)
    : [];
  if (allowedHashes.length === 0) {
    return {
      required: true,
      valid: false,
      error:
        'Roster Verification is active, but the organizer has not loaded the authorized attendee list yet. Please contact the coordinator.',
    };
  }
  const allowedSet = new Set(allowedHashes);

  const candidates: Array<{ label: string; value: string }> = [];
  for (const field of form.fields) {
    const val = String(candidateData[field.id] || '').trim();
    if (!val) continue;
    const idLower = field.id.toLowerCase();
    const labelLower = field.label.toLowerCase();
    const isIdentifierField =
      field.type === 'email' ||
      idLower.includes('email') ||
      idLower.includes('reg') ||
      idLower.includes('roll') ||
      labelLower.includes('email') ||
      labelLower.includes('reg') ||
      labelLower.includes('roll') ||
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
    if (isIdentifierField) {
      candidates.push({ label: field.label, value: val });
    }
  }

  // Fallback: inspect any submitted field values in case field IDs are customized
  if (candidates.length === 0) {
    for (const [key, rawVal] of Object.entries(candidateData || {})) {
      const val = String(rawVal || '').trim();
      if (val) candidates.push({ label: key, value: val });
    }
  }

  for (const cand of candidates) {
    const h = hashRosterIdentifier(form.id, cand.value);
    if (h && allowedSet.has(h)) {
      return {
        required: true,
        valid: true,
        matchedBy: cand.label,
      };
    }
  }

  return {
    required: true,
    valid: false,
    error:
      'Your email or registration number was not found on the authorized seminar roster. Please check for typos or contact the organizer.',
  };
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
    certificateFormMode: 'walkin_form',
    eligibilityMode: 'all',
    autoDownloadOnPersonalQr: true,
    enableZipDownload: true,
    autoEmailOnPresent: false,
    autoEmailOnVerified: false,
    autoRetryFailedEmails: true,
    instantClaimMode: true,
    claimVerificationMode: 'open',
    autoDownloadPdf: true,
    autoDownloadPng: true,
    emailAttachmentFormat: 'pdf',
    requireAccessPin: false,
    accessPin: defaultPin,
    rosterAllowedHashes: [],
    rosterAllowedCount: 0,
    showCountdownOnPublicForm: true,
    ownerFormId: formId,
    templateDataUrl: '',
    autoMatchTextColor: true,
    detectedPrimaryTextColor: DEFAULT_CERT_PRIMARY_TEXT_COLOR,
    nameFieldId: 'fullName',
    regFieldId: 'regNo',
    emailFieldId: 'email',
    emailSubject: 'Your Official Seminar Certificate — {{Event Title}}',
    emailBody: `Dear {{Participant Name}},\n\nThank you for attending {{Event Title}} hosted by ${deptName}, ${uniName}.\n\nYour official seminar certificate (ID: {{Certificate ID}}) is attached as a PDF, and you can verify its authenticity anytime using the verification link below.\n\nWarm regards,\n${deptName}`,
    fields: createDefaultCertificateFields(DEFAULT_CERT_PRIMARY_TEXT_COLOR),
  };

  return {
    id: formId,
    title: 'Walk-In Certificate Claim Form',
    description: `Enter your details below to automatically download your official certificate from ${deptName} in PDF & PNG and receive a copy by email.`,
    category: 'Seminar',
    status: 'Active',
    deadline: todayStr,
    closeAt: computeQuickWindowCloseAt(60, nowMs),
    venue: `${deptName} Seminar Hall`,
    maxResponses: null,
    preventDuplicates: true,
    closedMessage:
      'The certificate claim window has closed. Certificates can no longer be generated or emailed for this session.',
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

/**
 * Builds a ready-to-launch Type 1 (Registered Student QR Certificate) portal form.
 * Students who already applied in a registration form simply scan their personal QR pass
 * or the Hall QR code (entering only Reg No / Email / Pass ID) to download their certificate directly.
 */
export function createRegisteredQrCertificateFormTemplate(
  settings: Pick<DeptSettings, 'departmentName' | 'universityName'>,
  sourceForm?: DeptForm | null,
  nowMs: number = Date.now()
): DeptForm {
  const formId = `form-regcert-${nowMs}`;
  const deptName = settings.departmentName?.trim() || 'Department';
  const uniName = settings.universityName?.trim() || 'University';
  const todayStr = new Date(nowMs).toISOString().slice(0, 10);
  const titleBase = sourceForm?.title
    ? `${sourceForm.title} — Certificate Download`
    : 'Registered Student QR Certificate Portal';

  const certConfig: CertificateConfig = {
    enabled: true,
    autoSendOnSubmit: true,
    certificateFormMode: 'registered_qr',
    eligibilityMode: 'all',
    registeredSourceFormId: sourceForm?.id || undefined,
    autoDownloadOnPersonalQr: true,
    enableZipDownload: true,
    autoEmailOnPresent: true,
    autoEmailOnVerified: false,
    autoRetryFailedEmails: true,
    instantClaimMode: true,
    claimVerificationMode: 'open',
    autoDownloadPdf: true,
    autoDownloadPng: true,
    emailAttachmentFormat: 'pdf',
    requireAccessPin: false,
    accessPin: '',
    rosterAllowedHashes: [],
    rosterAllowedCount: 0,
    showCountdownOnPublicForm: true,
    ownerFormId: formId,
    templateDataUrl: '',
    autoMatchTextColor: true,
    detectedPrimaryTextColor: DEFAULT_CERT_PRIMARY_TEXT_COLOR,
    nameFieldId: 'fullName',
    regFieldId: 'regNo',
    emailFieldId: 'email',
    emailSubject: 'Your Official Certificate — {{Event Title}}',
    emailBody: `Dear {{Participant Name}},\n\nYour official certificate (ID: {{Certificate ID}}) for {{Event Title}} hosted by ${deptName}, ${uniName} is attached.\n\nWarm regards,\n${deptName}`,
    fields: createDefaultCertificateFields(DEFAULT_CERT_PRIMARY_TEXT_COLOR),
  };

  return {
    id: formId,
    title: titleBase,
    description: sourceForm
      ? `Already registered for "${sourceForm.title}"? Scan the QR code or enter your Registration No / Email to download your certificate immediately.`
      : `For already-registered students of ${deptName}. Scan the QR code and enter your Registration No or Email to download your official certificate in PDF & PNG.`,
    category: sourceForm?.category || 'Seminar',
    status: 'Active',
    deadline: todayStr,
    venue: sourceForm?.venue || `${deptName} Hall`,
    maxResponses: null,
    preventDuplicates: true,
    closedMessage: 'Certificate downloads for this event are currently closed.',
    createdAt: new Date(nowMs).toISOString(),
    fields: [
      {
        id: 'fullName',
        label: 'Full Name',
        type: 'text',
        required: true,
      },
      {
        id: 'regNo',
        label: 'Registration / Roll No',
        type: 'text',
        required: true,
      },
      {
        id: 'email',
        label: 'Email Address',
        type: 'email',
        required: true,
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

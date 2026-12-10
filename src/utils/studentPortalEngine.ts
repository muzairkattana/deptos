import type {
  DeptForm,
  DeptSettings,
  FormRecord,
  PaymentMethod,
  PaymentStatus,
  RecordStatus,
} from '../types';
import { extractParticipantRegNo, getRecordAttendance } from './attendanceEngine';
import {
  evaluateParticipantEligibility,
  type ParticipantEligibilityResult,
} from './attendanceSessions';
import { extractRecordDepartment } from './departmentAnalytics';
import {
  buildVerificationUrl,
  extractParticipantName,
  extractRecordEmail,
  getRecordVerificationCode,
} from './deptLogic';
import { hasUploadedCertificateTemplate } from './certificateEngine';
import { isPhoneColumnHeader, preserveExactPhoneString } from './phoneFormat';

export interface StudentPortalWorkspaceSource {
  workspaceId: string;
  portalLabel: string;
  settings: DeptSettings;
  forms: DeptForm[];
  records: FormRecord[];
}

export interface StudentPortalPaymentSummary {
  feeRequired: boolean;
  requiredAmount: number;
  currency: string;
  refundable: boolean;
  status: PaymentStatus;
  amountPaid: number;
  paidAt?: string;
  paymentMethod?: PaymentMethod;
  paymentReference?: string;
  refundAmount?: number;
  refundedAt?: string;
}

export interface StudentPortalCertificateSummary {
  enabled: boolean;
  hasTemplate: boolean;
  canDownload: boolean;
  blockedReason?: string;
  certificateId?: string;
  sentAt?: string;
}

export interface StudentPortalRegistrationItem {
  recordId: string;
  formId: string;
  workspaceId: string;
  portalLabel: string;
  formTitle: string;
  category: string;
  venue: string;
  deadline: string;
  submittedAt: string;
  studentName: string;
  regNo: string;
  email: string;
  phone: string;
  department: string;
  semester: string;
  verificationStatus: RecordStatus;
  verificationCode: string;
  verificationUrl: string;
  attendance: ParticipantEligibilityResult;
  payment: StudentPortalPaymentSummary;
  certificate: StudentPortalCertificateSummary;
  /** Matched student's own source objects for local QR/Certificate generation only */
  form: DeptForm;
  record: FormRecord;
  settings: DeptSettings;
}

export interface StudentPortalProfileSummary {
  studentName: string;
  regNo: string;
  email: string;
  phone: string;
  department: string;
  semester: string;
  totalEvents: number;
  verifiedCount: number;
  pendingCount: number;
  overallAttendancePct: number;
  certificatesReadyCount: number;
  feesPaidCount: number;
  feesPendingCount: number;
}

const EMAIL_LOOKUP_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMBEDDED_EMAIL_REGEX = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/;

export function normalizeLookupToken(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-/.]+/g, '');
}

/**
 * Normalizes local or international mobile numbers (e.g. 0343-3885835, +92 343 3885835, 923433885835)
 * to a canonical subscriber key (`phone:<last10digits>`) so students can also look up their record
 * by their registered phone/WhatsApp number, while strictly rejecting 13-digit CNIC numbers.
 */
export function normalizePhoneLookupToken(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed.includes('@')) return '';
  // Never treat 13-digit CNIC patterns (e.g. 16101-1234567-1 or 1610112345671) as phone numbers
  if (CNIC_VALUE_RE.test(trimmed)) return '';
  // Reject strings containing letters (those are RegNos / Pass Codes, not phone numbers)
  if (/[a-zA-Z]/.test(trimmed)) return '';
  const digits = trimmed.replace(/\D+/g, '');
  // Handle +92 03XXXXXXXXX / 9203XXXXXXXXX (13 digits with redundant 0 after 92)
  if (digits.length === 13 && digits.startsWith('9203')) {
    return `phone:${digits.slice(3)}`;
  }
  // Handle 0092 03XXXXXXXXX (15 digits with redundant 0 after 0092)
  if (digits.length === 15 && digits.startsWith('009203')) {
    return `phone:${digits.slice(5)}`;
  }
  if (digits.length === 13 && !trimmed.startsWith('+') && !digits.startsWith('0092')) {
    return '';
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `phone:${digits.slice(1)}`;
  }
  if (digits.length === 12 && digits.startsWith('92')) {
    return `phone:${digits.slice(2)}`;
  }
  if (digits.length === 14 && digits.startsWith('0092')) {
    return `phone:${digits.slice(4)}`;
  }
  if (digits.length === 10 && digits.startsWith('3')) {
    return `phone:${digits}`;
  }
  if (digits.length >= 7 && digits.length <= 15 && (trimmed.startsWith('+') || digits.startsWith('00'))) {
    return `phone:${digits.length > 10 ? digits.slice(-10) : digits}`;
  }
  return '';
}

/**
 * Extracts the student's exact saved Phone / WhatsApp number verbatim (preserving leading '+'
 * and country code exactly as recorded, e.g. "+92 343 3885835" or "03433885835").
 */
export function extractPhoneForStudent(
  record: Pick<FormRecord, 'data'>,
  form?: Pick<DeptForm, 'fields'> | null
): string {
  const data = record.data || {};
  if (form?.fields) {
    const phoneFields = form.fields.filter(
      (f) => f.type === 'phone' || isPhoneColumnHeader(`${f.id} ${f.label || ''}`)
    );
    for (const field of phoneFields) {
      const raw = String(data[field.id] ?? '').trim();
      if (raw && !CNIC_VALUE_RE.test(raw)) {
        return preserveExactPhoneString(raw);
      }
    }
  }
  for (const [key, rawVal] of Object.entries(data)) {
    if (key.startsWith('__') || SENSITIVE_LOOKUP_KEY_RE.test(key)) continue;
    if (!isPhoneColumnHeader(key)) continue;
    const raw = String(rawVal ?? '').trim();
    if (raw && !CNIC_VALUE_RE.test(raw)) {
      return preserveExactPhoneString(raw);
    }
  }
  // Fallback: detect any non-sensitive value that normalizes cleanly as a phone number
  for (const [key, rawVal] of Object.entries(data)) {
    if (
      key.startsWith('__') ||
      SENSITIVE_LOOKUP_KEY_RE.test(key) ||
      CUSTOM_ID_KEY_RE.test(key) ||
      NAME_OR_NON_ID_KEY_RE.test(key)
    ) {
      continue;
    }
    const raw = String(rawVal ?? '').trim();
    if (raw && normalizePhoneLookupToken(raw)) {
      return preserveExactPhoneString(raw);
    }
  }
  return '';
}

/**
 * Extracts a university registration ID embedded as the local-part of an email address
 * (e.g. `23mdbcs468` from `23mdbcs468@uetmardan.edu.pk`), ONLY when it looks like a real
 * alphanumeric student ID (contains both letters and digits, length 5..32) so plain names
 * like `ali@gmail.com` are never misindexed as IDs.
 */
export function extractEmailLocalIdToken(email: string): string {
  const clean = String(email ?? '').trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '';
  const localPart = clean.slice(0, atIdx);
  const compact = normalizeLookupToken(localPart);
  if (compact.length < 5 || compact.length > 32) return '';
  if (!/[a-z]/.test(compact) || !/\d/.test(compact)) return '';
  return compact;
}

/**
 * Strictly validates Student Portal queries to allow ONLY:
 *  - Email address
 *  - Registration / Roll / CMS Number (alphanumeric with digits)
 *  - Phone / WhatsApp number (with or without leading '+' / country code)
 *  - Verification Pass ID (alphanumeric code with digits)
 *
 * Strictly disallows name-based searches (pure alphabetic text without digits or '@').
 */
export function validateStudentLookupQuery(raw: string): {
  valid: boolean;
  error?: string;
  kind?: 'email' | 'phone' | 'reg_or_code';
} {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'Enter your Registration Number, Email, Phone Number, or Pass ID.',
    };
  }
  if (trimmed.includes('@')) {
    if (!EMAIL_LOOKUP_REGEX.test(trimmed)) {
      return {
        valid: false,
        error: 'Enter a complete valid email address (e.g. student@uetmardan.edu.pk).',
      };
    }
    return { valid: true, kind: 'email' };
  }

  // Strictly block name-based searches (any query containing letters/spaces without a digit)
  if (!/\d/.test(trimmed)) {
    return {
      valid: false,
      error:
        'Name-based search is not allowed. Search using Registration Number, Email, Phone Number, or Pass ID.',
    };
  }

  const phoneTok = normalizePhoneLookupToken(trimmed);
  if (phoneTok) {
    return { valid: true, kind: 'phone' };
  }

  const compact = normalizeLookupToken(trimmed);
  if (compact.length < 4) {
    return {
      valid: false,
      error: 'Enter your full Registration Number, Phone Number, or Pass ID (at least 4 characters).',
    };
  }
  return { valid: true, kind: 'reg_or_code' };
}

function extractSemesterForStudent(record: FormRecord, form?: DeptForm | null): string {
  if (form?.fields) {
    const semField = form.fields.find((f) =>
      /\b(semester|sem|batch|session|year)\b/i.test(`${f.id} ${f.label}`)
    );
    if (semField && String(record.data[semField.id] ?? '').trim()) {
      return String(record.data[semField.id]).trim();
    }
  }
  return String(record.data.semester || record.data.Semester || '').trim();
}

const SENSITIVE_LOOKUP_KEY_RE =
  /(?:^|[\s_-])(cnic|nic|national[\s_-]?id|b[\s_-]?form|passport|password|passcode|pin)(?:$|[\s_-])/i;
const PRIVATE_CONTACT_KEY_RE =
  /(?:^|[\s_-])(email|e[\s_-]?mail|mail|phone|mobile|cell|whatsapp|wa|contact|tel|telephone|phone[\s_-]?number|mobile[\s_-]?number|whatsapp[\s_-]?number|contact[\s_-]?number|home[\s_-]?address|street[\s_-]?address|residential[\s_-]?address|address)(?:$|[\s_-])/i;
const NAME_OR_NON_ID_KEY_RE =
  /(?:^|[\s_-])(name|full[\s_-]?name|student[\s_-]?name|participant[\s_-]?name|father[\s_-]?name|guardian|department|dept|faculty|university|campus|address|city|gender|section|semester|remarks|notes)(?:$|[\s_-])/i;
const CNIC_VALUE_RE = /^\d{5}[-\s]?\d{7}[-\s]?\d$/;
const CUSTOM_ID_KEY_RE =
  /(?:^|[\s_-])(reg|registration|roll|cms|student[\s_-]?id|student[\s_-]?no|student[\s_-]?number|uni[\s_-]?id|university[\s_-]?id|seat[\s_-]?no|id[\s_-]?no|id[\s_-]?number|emp|employee[\s_-]?id)(?:$|[\s_-])/i;

/**
 * Determines whether a registration field contains personal/private contact or identity
 * data (email, phone/WhatsApp, CNIC/passport, or residential address) that must NEVER be
 * shown publicly on Student Self-Service Portal results or public verification passes.
 */
export function isPrivateStudentDisplayField(
  field: { id?: string; label?: string; type?: string },
  value?: unknown
): boolean {
  const fieldType = String(field.type ?? '').trim().toLowerCase();
  if (fieldType === 'email' || fieldType === 'phone') return true;

  const signature = `${field.id ?? ''} ${field.label ?? ''}`.trim();
  if (
    SENSITIVE_LOOKUP_KEY_RE.test(signature) ||
    PRIVATE_CONTACT_KEY_RE.test(signature) ||
    isPhoneColumnHeader(signature)
  ) {
    return true;
  }

  const rawValue = String(value ?? '').trim();
  if (!rawValue) return false;
  if (EMAIL_LOOKUP_REGEX.test(rawValue) || EMBEDDED_EMAIL_REGEX.test(rawValue)) return true;
  if (CNIC_VALUE_RE.test(rawValue)) return true;
  if (normalizePhoneLookupToken(rawValue)) return true;

  return false;
}

/**
 * Extracts all privacy-safe exact lookup identifiers (email, reg/roll/CMS ID, verification code,
 * university email local-part IDs, phone/WhatsApp subscriber tokens, and exact custom non-CNIC
 * identifiers) for a student record so custom Form Builder & Google Form fields never miss
 * an exact Email, Registration Number, Phone, or Pass ID lookup.
 */
export function extractAllStudentLookupTokens(
  record: Pick<FormRecord, 'id' | 'formId' | 'data' | 'verificationCode' | 'lastEmailRecipient'>,
  form?: Pick<DeptForm, 'fields'> | null,
  refPrefix = 'ORG/2026'
): {
  email: string;
  regNo: string;
  verificationCode: string;
  emails: string[];
  idTokens: string[];
} {
  const email = extractRecordEmail(record);
  let regNo = extractParticipantRegNo(record, form);
  const verificationCode = getRecordVerificationCode(record, refPrefix);

  const emailSet = new Set<string>();
  const idTokenSet = new Set<string>();

  const addEmailWithLocalId = (rawEmail: string) => {
    const clean = rawEmail.trim().toLowerCase();
    if (!clean || !EMAIL_LOOKUP_REGEX.test(clean)) return;
    emailSet.add(clean);
    const localId = extractEmailLocalIdToken(clean);
    if (localId) {
      idTokenSet.add(localId);
    }
  };

  if (email) addEmailWithLocalId(email);
  if (regNo) idTokenSet.add(regNo.trim());
  if (verificationCode) idTokenSet.add(verificationCode.trim());
  if (record.id && String(record.id).trim().length >= 4) {
    idTokenSet.add(String(record.id).trim());
  }

  const fieldLabelById = new Map<string, string>();
  if (form?.fields) {
    for (const f of form.fields) {
      fieldLabelById.set(f.id, `${f.id} ${f.label || ''}`);
    }
  }

  for (const [key, rawVal] of Object.entries(record.data || {})) {
    if (key.startsWith('__')) continue;
    const sig = fieldLabelById.get(key) || key;
    if (
      SENSITIVE_LOOKUP_KEY_RE.test(sig) ||
      (!CUSTOM_ID_KEY_RE.test(sig) && NAME_OR_NON_ID_KEY_RE.test(sig))
    ) {
      continue;
    }
    const val = String(rawVal ?? '').trim();
    if (!val || val.startsWith('data:') || CNIC_VALUE_RE.test(val)) continue;

    if (EMAIL_LOOKUP_REGEX.test(val)) {
      addEmailWithLocalId(val);
      continue;
    }

    const embeddedEmail = val.match(EMBEDDED_EMAIL_REGEX);
    if (embeddedEmail?.[1]) {
      addEmailWithLocalId(embeddedEmail[1]);
    }

    const phoneTok = normalizePhoneLookupToken(val);
    if (phoneTok) {
      idTokenSet.add(phoneTok);
    }

    const compact = normalizeLookupToken(val);
    if (compact.length >= 4 && compact.length <= 48 && /\d/.test(compact)) {
      // Custom Registration / Roll / CMS / Student ID field fallback
      if (!regNo && CUSTOM_ID_KEY_RE.test(sig)) {
        regNo = val;
      }
      // Strictly index ONLY values containing digits (RegNo, Phone, Pass ID), NEVER names
      idTokenSet.add(val);
    }
  }

  return {
    email: email || Array.from(emailSet)[0] || '',
    regNo,
    verificationCode,
    emails: Array.from(emailSet),
    idTokens: Array.from(idTokenSet),
  };
}

/**
 * Privacy-filtered student lookup: returns ONLY records whose exact Registration No,
 * exact Email, exact Verification Code, exact Phone/WhatsApp, or exact custom student ID matches the query.
 * Strips CNIC fields and internal admin notes from projected summary fields.
 */
export function findStudentRegistrations(params: {
  query: string;
  sources: StudentPortalWorkspaceSource[];
  origin?: string;
}): StudentPortalRegistrationItem[] {
  const check = validateStudentLookupQuery(params.query);
  if (!check.valid) return [];

  const trimmed = params.query.trim();
  const normalizedEmailQuery = trimmed.toLowerCase();
  const normalizedTokenQuery = normalizeLookupToken(trimmed);
  const normalizedPhoneQuery = normalizePhoneLookupToken(trimmed);
  const origin =
    params.origin || (typeof window !== 'undefined' ? window.location.origin : 'https://deptos.app');

  // Build a global cross-workspace form map so records stored in one workspace snapshot
  // are never skipped if their parent form lives in another department/workspace snapshot.
  const globalFormMap = new Map<string, DeptForm>();
  for (const src of params.sources) {
    for (const f of src.forms) {
      if (f?.id && !globalFormMap.has(f.id)) {
        globalFormMap.set(f.id, f);
      }
    }
  }

  const results: StudentPortalRegistrationItem[] = [];
  const seenKeys = new Set<string>();

  for (const src of params.sources) {
    const localFormMap = new Map(src.forms.map((f) => [f.id, f]));
    const refPrefix = src.settings.refPrefix || 'ORG/2026';

    for (const rec of src.records) {
      const form: DeptForm = localFormMap.get(rec.formId) ||
        globalFormMap.get(rec.formId) || {
          id: rec.formId,
          workspaceId: src.workspaceId,
          title: 'Registered Event',
          category: 'Event',
          description: '',
          venue: src.settings.departmentName || 'Campus Venue',
          deadline: '',
          status: 'Active',
          createdAt: rec.submittedAt,
          announcements: { formal: '', friendly: '', urgent: '' },
          fields: [],
        };

      const extracted = extractAllStudentLookupTokens(rec, form, refPrefix);
      const { regNo, email, verificationCode } = extracted;

      const matchesEmail =
        check.kind === 'email' && extracted.emails.includes(normalizedEmailQuery);
      const matchesToken =
        (check.kind === 'reg_or_code' || check.kind === 'phone') &&
        extracted.idTokens.some((tok) => {
          if (normalizedPhoneQuery && tok === normalizedPhoneQuery) return true;
          if (normalizeLookupToken(tok) === normalizedTokenQuery) return true;
          if (normalizedPhoneQuery && normalizePhoneLookupToken(tok) === normalizedPhoneQuery) {
            return true;
          }
          return false;
        });

      if (!matchesEmail && !matchesToken) continue;

      const dedupeKey = `${form.id}:${rec.id}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const studentName = extractParticipantName(rec, form);
      const phone = extractPhoneForStudent(rec, form);
      const deptParsed = extractRecordDepartment(rec, form);
      const department =
        deptParsed.source !== 'unspecified'
          ? deptParsed.name
          : src.settings.departmentName || src.portalLabel;
      const semester = extractSemesterForStudent(rec, form);
      const attendance = evaluateParticipantEligibility(rec, form);

      const payCfg = form.paymentConfig;
      const feeRequired = Boolean(payCfg?.enabled && Number(payCfg.amount) > 0);
      const payment: StudentPortalPaymentSummary = {
        feeRequired,
        requiredAmount: feeRequired ? Number(payCfg?.amount || 0) : 0,
        currency: payCfg?.currency || 'PKR',
        refundable: Boolean(payCfg?.refundable),
        status: rec.payment?.status || 'Unpaid',
        amountPaid: Number(rec.payment?.amountPaid || 0),
        paidAt: rec.payment?.paidAt,
        paymentMethod: rec.payment?.paymentMethod,
        paymentReference: rec.payment?.paymentReference,
        refundAmount: rec.payment?.refundAmount,
        refundedAt: rec.payment?.refundedAt,
      };

      const certCfg = form.certificateConfig;
      const certEnabled = Boolean(certCfg?.enabled);
      const hasTemplate = Boolean(certCfg && hasUploadedCertificateTemplate(certCfg));
      let canDownload = false;
      let blockedReason: string | undefined;

      if (!certEnabled) {
        blockedReason = 'Certificates are not enabled for this event.';
      } else if (!hasTemplate) {
        blockedReason = 'Certificate template has not been published by the coordinator yet.';
      } else if (rec.status !== 'Verified') {
        blockedReason =
          rec.status === 'Flagged'
            ? 'Registration is flagged for coordinator review.'
            : 'Registration is pending verification by the coordinator.';
      } else if (attendance.isMultiSession && attendance.enforceThresholdForCertificate && !attendance.eligible) {
        blockedReason = `Requires ${attendance.thresholdPct}% attendance (currently ${attendance.attendancePct}% · ${attendance.attendedCount}/${attendance.totalSessions} sessions).`;
      } else {
        canDownload = true;
      }

      const certificate: StudentPortalCertificateSummary = {
        enabled: certEnabled,
        hasTemplate,
        canDownload,
        blockedReason,
        certificateId: rec.certificateId,
        sentAt: rec.certificateSentAt,
      };

      const verificationUrl = buildVerificationUrl(rec.id, verificationCode, origin, src.workspaceId);

      // Privacy-safe record clone stripping internal admin notes before returning
      const safeRecord: FormRecord = {
        ...rec,
        notes: undefined,
      };

      results.push({
        recordId: rec.id,
        formId: form.id,
        workspaceId: src.workspaceId,
        portalLabel: src.portalLabel,
        formTitle: form.title,
        category: form.category || 'Event',
        venue: form.venue || 'Campus Venue',
        deadline: form.deadline || '',
        submittedAt: rec.submittedAt,
        studentName,
        regNo,
        email,
        phone,
        department,
        semester,
        verificationStatus: rec.status,
        verificationCode,
        verificationUrl,
        attendance,
        payment,
        certificate,
        form,
        record: safeRecord,
        settings: src.settings,
      });
    }
  }

  return results.sort(
    (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
  );
}

export function computeStudentPortalSummary(
  items: StudentPortalRegistrationItem[]
): StudentPortalProfileSummary | null {
  if (items.length === 0) return null;
  const primary = items[0];
  let verifiedCount = 0;
  let pendingCount = 0;
  let certificatesReadyCount = 0;
  let feesPaidCount = 0;
  let feesPendingCount = 0;
  let attendancePctSum = 0;

  for (const item of items) {
    if (item.verificationStatus === 'Verified') verifiedCount += 1;
    else pendingCount += 1;

    if (item.certificate.canDownload) certificatesReadyCount += 1;

    if (item.payment.feeRequired) {
      if (item.payment.status === 'Paid' || item.payment.status === 'Refunded') {
        feesPaidCount += 1;
      } else {
        feesPendingCount += 1;
      }
    }

    if (item.attendance.isMultiSession) {
      attendancePctSum += item.attendance.attendancePct;
    } else {
      attendancePctSum += getRecordAttendance(item.record).status === 'Present' ? 100 : 0;
    }
  }

  return {
    studentName: primary.studentName,
    regNo: items.find((i) => i.regNo)?.regNo || '',
    email: items.find((i) => i.email)?.email || '',
    phone: items.find((i) => i.phone)?.phone || '',
    department: items.find((i) => i.department)?.department || '',
    semester: items.find((i) => i.semester)?.semester || '',
    totalEvents: items.length,
    verifiedCount,
    pendingCount,
    overallAttendancePct: Math.round(attendancePctSum / items.length),
    certificatesReadyCount,
    feesPaidCount,
    feesPendingCount,
  };
}

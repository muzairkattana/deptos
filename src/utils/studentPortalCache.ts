import type { DeptForm, DeptSettings, FormRecord, RecordStatus } from '../types';
import {
  extractEmailLocalIdToken,
  extractPhoneForStudent,
  normalizeLookupToken,
  normalizePhoneLookupToken,
  validateStudentLookupQuery,
  type StudentPortalRegistrationItem,
} from './studentPortalEngine';
import { preserveExactPhoneString } from './phoneFormat';
import { evaluateParticipantEligibility } from './attendanceSessions';
import { hasUploadedCertificateTemplate } from './certificateEngine';
import { buildVerificationUrl, getRecordVerificationCode } from './deptLogic';
import { DEFAULT_SETTINGS } from '../data/seedData';

export const STUDENT_PORTAL_CACHE_KEY = 'deptos_student_portal_cache_v1';

/**
 * Privacy-safe, compact registration summary stored in the student's cloud lookup doc
 * (/publicForms/stuidx_<sha256>) AND local offline cache.
 * Strictly excludes CNIC fields and internal admin notes.
 */
export interface StudentPortalCloudEntry {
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
  phone?: string;
  department: string;
  semester: string;
  verificationStatus: RecordStatus;
  verificationCode: string;
  certificateId?: string;
  certificateSentAt?: string;
  certificateStatus?: FormRecord['certificateStatus'];
  payment?: FormRecord['payment'];
  safeData: Record<string, string>;
}

export interface StudentPortalCachedSession {
  lastQuery: string;
  savedAt: string;
  entries: StudentPortalCloudEntry[];
}

const SENSITIVE_FIELD_RE =
  /(?:^|[\s_-])(cnic|nic|national[\s_-]?id|b[\s_-]?form|passport|password|passcode|pin)(?:$|[\s_-])/i;
const CNIC_VALUE_RE = /^\d{5}-?\d{7}-?\d$/;

export function stripSensitiveRecordData(
  data: Record<string, string> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!data || typeof data !== 'object') return out;
  for (const [k, v] of Object.entries(data)) {
    if (SENSITIVE_FIELD_RE.test(k)) continue;
    const cleanVal = String(v ?? '').trim();
    if (!cleanVal) continue;
    if (CNIC_VALUE_RE.test(cleanVal)) continue;
    // Skip raw base64/data URIs in compact lookup records
    if (cleanVal.startsWith('data:')) continue;
    const maxLen = k === '__attendanceSessions' ? 4000 : 240;
    out[k] = cleanVal.slice(0, maxLen);
  }
  return out;
}

export function buildCloudEntryFromPortalItem(
  item: StudentPortalRegistrationItem
): StudentPortalCloudEntry {
  return {
    recordId: item.recordId,
    formId: item.formId,
    workspaceId: item.workspaceId,
    portalLabel: item.portalLabel,
    formTitle: item.formTitle,
    category: item.category,
    venue: item.venue,
    deadline: item.deadline,
    submittedAt: item.submittedAt,
    studentName: item.studentName,
    regNo: item.regNo,
    email: item.email,
    phone: item.phone || extractPhoneForStudent(item.record, item.form) || '',
    department: item.department,
    semester: item.semester,
    verificationStatus: item.verificationStatus,
    verificationCode: item.verificationCode,
    certificateId: item.certificate.certificateId,
    certificateSentAt: item.certificate.sentAt,
    certificateStatus: item.record.certificateStatus,
    payment: item.record.payment,
    safeData: stripSensitiveRecordData(item.record.data),
  };
}

export function hydratePortalItemFromCloudEntry(params: {
  entry: StudentPortalCloudEntry;
  liveForm?: DeptForm | null;
  liveBranding?: Partial<DeptSettings> | null;
  origin?: string;
}): StudentPortalRegistrationItem {
  const { entry, liveForm, liveBranding } = params;
  const origin =
    params.origin || (typeof window !== 'undefined' ? window.location.origin : 'https://deptos.app');

  const mergedSettings: DeptSettings = {
    ...DEFAULT_SETTINGS,
    ...(liveBranding || {}),
    departmentName: liveBranding?.departmentName || entry.portalLabel || DEFAULT_SETTINGS.departmentName,
  };

  const form: DeptForm = liveForm || {
    id: entry.formId,
    workspaceId: entry.workspaceId,
    title: entry.formTitle,
    category: entry.category || 'Event',
    description: '',
    venue: entry.venue || 'Campus Venue',
    deadline: entry.deadline || '',
    status: 'Active',
    createdAt: entry.submittedAt,
    announcements: { formal: '', friendly: '', urgent: '' },
    fields: [],
  };

  const safeRecord: FormRecord = {
    id: entry.recordId,
    formId: entry.formId,
    submittedAt: entry.submittedAt,
    status: entry.verificationStatus,
    syncState: 'Synced',
    verificationCode: entry.verificationCode,
    certificateId: entry.certificateId,
    certificateSentAt: entry.certificateSentAt,
    certificateStatus: entry.certificateStatus,
    payment: entry.payment,
    data: {
      fullName: entry.studentName,
      regNo: entry.regNo,
      email: entry.email,
      department: entry.department,
      semester: entry.semester,
      ...entry.safeData,
    },
  };

  const verificationCode =
    entry.verificationCode || getRecordVerificationCode(safeRecord, mergedSettings.refPrefix);
  const verificationUrl = buildVerificationUrl(
    entry.recordId,
    verificationCode,
    origin,
    entry.workspaceId
  );

  const attendance = evaluateParticipantEligibility(safeRecord, form);
  const payCfg = form.paymentConfig;
  const feeRequired =
    Boolean(payCfg?.enabled && Number(payCfg.amount) > 0) ||
    Boolean(entry.payment && (entry.payment.amountPaid > 0 || entry.payment.status !== 'Unpaid'));
  const payment = {
    feeRequired,
    requiredAmount: feeRequired ? Number(payCfg?.amount || entry.payment?.amountPaid || 0) : 0,
    currency: payCfg?.currency || 'PKR',
    refundable: Boolean(payCfg?.refundable),
    status: entry.payment?.status || 'Unpaid',
    amountPaid: Number(entry.payment?.amountPaid || 0),
    paidAt: entry.payment?.paidAt,
    paymentMethod: entry.payment?.paymentMethod,
    paymentReference: entry.payment?.paymentReference,
    refundAmount: entry.payment?.refundAmount,
    refundedAt: entry.payment?.refundedAt,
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
  } else if (safeRecord.status !== 'Verified') {
    blockedReason =
      safeRecord.status === 'Flagged'
        ? 'Registration is flagged for coordinator review.'
        : 'Registration is pending verification by the coordinator.';
  } else if (
    attendance.isMultiSession &&
    attendance.enforceThresholdForCertificate &&
    !attendance.eligible
  ) {
    blockedReason = `Requires ${attendance.thresholdPct}% attendance (currently ${attendance.attendancePct}% · ${attendance.attendedCount}/${attendance.totalSessions} sessions).`;
  } else {
    canDownload = true;
  }

  const resolvedPhone = entry.phone
    ? preserveExactPhoneString(entry.phone)
    : extractPhoneForStudent(safeRecord, form);

  return {
    recordId: entry.recordId,
    formId: entry.formId,
    workspaceId: entry.workspaceId,
    portalLabel: entry.portalLabel || mergedSettings.departmentName,
    formTitle: form.title || entry.formTitle,
    category: form.category || entry.category || 'Event',
    venue: form.venue || entry.venue || 'Campus Venue',
    deadline: form.deadline || entry.deadline || '',
    submittedAt: entry.submittedAt,
    studentName: entry.studentName,
    regNo: entry.regNo,
    email: entry.email,
    phone: resolvedPhone,
    department: entry.department,
    semester: entry.semester,
    verificationStatus: entry.verificationStatus,
    verificationCode,
    verificationUrl,
    attendance,
    payment,
    certificate: {
      enabled: certEnabled,
      hasTemplate,
      canDownload,
      blockedReason,
      certificateId: entry.certificateId,
      sentAt: entry.certificateSentAt,
    },
    form,
    record: safeRecord,
    settings: mergedSettings,
  };
}

const NON_SEARCHABLE_CLOUD_KEY_RE =
  /(?:^|[\s_-])(name|full[\s_-]?name|student[\s_-]?name|participant[\s_-]?name|father[\s_-]?name|guardian|department|dept|faculty|university|campus|address|city|gender|section|semester|remarks|notes)(?:$|[\s_-])/i;

export function matchesCloudEntryQuery(entry: StudentPortalCloudEntry, rawQuery: string): boolean {
  const trimmed = String(rawQuery ?? '').trim();
  const check = validateStudentLookupQuery(trimmed);
  if (!check.valid) return false;

  if (check.kind === 'email') {
    const targetEmail = trimmed.toLowerCase();
    if (entry.email && entry.email.trim().toLowerCase() === targetEmail) return true;
    for (const val of Object.values(entry.safeData || {})) {
      if (String(val || '').trim().toLowerCase() === targetEmail) return true;
    }
    return false;
  }

  const token = normalizeLookupToken(trimmed);
  const phoneTok = normalizePhoneLookupToken(trimmed);
  if (token.length < 4 && !phoneTok) return false;

  if (
    (Boolean(entry.regNo) && normalizeLookupToken(entry.regNo) === token) ||
    (Boolean(entry.verificationCode) && normalizeLookupToken(entry.verificationCode) === token) ||
    (Boolean(entry.recordId) && normalizeLookupToken(entry.recordId) === token) ||
    (Boolean(entry.email) && extractEmailLocalIdToken(entry.email) === token) ||
    (Boolean(phoneTok) && Boolean(entry.phone) && normalizePhoneLookupToken(entry.phone || '') === phoneTok)
  ) {
    return true;
  }

  for (const [key, val] of Object.entries(entry.safeData || {})) {
    if (key.startsWith('__') || SENSITIVE_FIELD_RE.test(key) || NON_SEARCHABLE_CLOUD_KEY_RE.test(key)) {
      continue;
    }
    const cleanVal = String(val || '').trim();
    if (!cleanVal) continue;
    if (cleanVal.includes('@')) {
      if (extractEmailLocalIdToken(cleanVal) === token) return true;
      continue;
    }
    if (phoneTok && normalizePhoneLookupToken(cleanVal) === phoneTok) return true;
    // Only match identifier values containing digits (never pure text / names)
    if (/\d/.test(cleanVal) && normalizeLookupToken(cleanVal) === token) return true;
  }
  return false;
}

/**
 * Deduplicates and merges student registrations across Local IndexedDB, Cloud Index, and Offline Cache.
 * Prefers entries with richer form/certificate config and Verified status.
 */
export function mergeStudentPortalItems(
  ...groups: ReadonlyArray<ReadonlyArray<StudentPortalRegistrationItem>>
): StudentPortalRegistrationItem[] {
  const byKey = new Map<string, StudentPortalRegistrationItem>();

  const scoreItem = (it: StudentPortalRegistrationItem): number => {
    let score = 0;
    if (it.form.fields.length > 0) score += 2;
    if (it.certificate.hasTemplate) score += 4;
    if (it.verificationStatus === 'Verified') score += 3;
    if (it.attendance.attendedCount > 0) score += 2;
    if (it.payment.status === 'Paid') score += 2;
    return score;
  };

  for (const group of groups) {
    for (const item of group) {
      const key = `${item.formId}:${item.recordId}`;
      const existing = byKey.get(key);
      if (!existing || scoreItem(item) >= scoreItem(existing)) {
        byKey.set(key, item);
      }
    }
  }

  return Array.from(byKey.values()).sort(
    (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
  );
}

export function readStudentPortalCache(): StudentPortalCachedSession | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(STUDENT_PORTAL_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StudentPortalCachedSession>;
    if (!Array.isArray(parsed.entries)) return null;
    return {
      lastQuery: String(parsed.lastQuery || ''),
      savedAt: String(parsed.savedAt || ''),
      entries: parsed.entries.filter(
        (e): e is StudentPortalCloudEntry =>
          Boolean(e && typeof e === 'object' && typeof e.recordId === 'string' && typeof e.formId === 'string')
      ),
    };
  } catch {
    return null;
  }
}

export function saveStudentPortalCache(
  query: string,
  items: ReadonlyArray<StudentPortalRegistrationItem>
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const existing = readStudentPortalCache();
    const map = new Map<string, StudentPortalCloudEntry>();
    for (const prev of existing?.entries || []) {
      map.set(`${prev.formId}:${prev.recordId}`, prev);
    }
    for (const item of items) {
      const entry = buildCloudEntryFromPortalItem(item);
      map.set(`${entry.formId}:${entry.recordId}`, entry);
    }
    const payload: StudentPortalCachedSession = {
      lastQuery: query.trim() || existing?.lastQuery || '',
      savedAt: new Date().toISOString(),
      entries: Array.from(map.values()).slice(0, 60),
    };
    window.localStorage.setItem(STUDENT_PORTAL_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function appendSubmittedEntryToStudentCache(
  entry: StudentPortalCloudEntry,
  preferredQuery?: string
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const existing = readStudentPortalCache();
    const map = new Map<string, StudentPortalCloudEntry>();
    for (const prev of existing?.entries || []) {
      map.set(`${prev.formId}:${prev.recordId}`, prev);
    }
    map.set(`${entry.formId}:${entry.recordId}`, entry);
    const payload: StudentPortalCachedSession = {
      lastQuery: preferredQuery || entry.regNo || entry.email || existing?.lastQuery || '',
      savedAt: new Date().toISOString(),
      entries: Array.from(map.values()).slice(0, 60),
    };
    window.localStorage.setItem(STUDENT_PORTAL_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStudentPortalCache(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(STUDENT_PORTAL_CACHE_KEY);
  } catch {
    // Ignore
  }
}

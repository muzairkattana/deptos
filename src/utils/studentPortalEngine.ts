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

export function normalizeLookupToken(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

/**
 * Prevents broad wildcard or single-character scraping of other students' registrations.
 * Requires either a full email address or a Registration / Roll / Verification ID (>= 4 alphanumeric chars).
 */
export function validateStudentLookupQuery(raw: string): {
  valid: boolean;
  error?: string;
  kind?: 'email' | 'reg_or_code';
} {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Enter your Registration No, Email address, or Verification Code.' };
  }
  if (trimmed.includes('@')) {
    if (!EMAIL_LOOKUP_REGEX.test(trimmed)) {
      return { valid: false, error: 'Enter a complete valid email address (e.g. name@student.edu.pk).' };
    }
    return { valid: true, kind: 'email' };
  }
  const compact = normalizeLookupToken(trimmed);
  if (compact.length < 4) {
    return {
      valid: false,
      error: 'Enter your full Registration No or Verification Code (at least 4 characters).',
    };
  }
  return { valid: true, kind: 'reg_or_code' };
}

function extractSemesterForStudent(record: FormRecord, form?: DeptForm | null): string {
  if (form?.fields) {
    const semField = form.fields.find((f) =>
      /\b(semester|sem|batch|session|year)\b/i.test(`${f.id} ${f.label}`)
    );
    if (semField && record.data[semField.id]?.trim()) {
      return record.data[semField.id].trim();
    }
  }
  return (record.data.semester || record.data.Semester || '').trim();
}

/**
 * Privacy-filtered student lookup: returns ONLY records whose exact Registration No,
 * exact Email, or exact Verification Code matches the student's query.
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
  const origin =
    params.origin || (typeof window !== 'undefined' ? window.location.origin : 'https://deptos.app');

  const results: StudentPortalRegistrationItem[] = [];
  const seenKeys = new Set<string>();

  for (const src of params.sources) {
    const formMap = new Map(src.forms.map((f) => [f.id, f]));
    const refPrefix = src.settings.refPrefix || 'ORG/2026';

    for (const rec of src.records) {
      const form = formMap.get(rec.formId);
      if (!form) continue;

      const regNo = extractParticipantRegNo(rec, form);
      const email = extractRecordEmail(rec);
      const verificationCode = getRecordVerificationCode(rec, refPrefix);

      const matchesEmail =
        check.kind === 'email' && Boolean(email) && email.trim().toLowerCase() === normalizedEmailQuery;
      const matchesReg =
        check.kind === 'reg_or_code' &&
        Boolean(regNo) &&
        normalizeLookupToken(regNo) === normalizedTokenQuery;
      const matchesCode =
        check.kind === 'reg_or_code' &&
        Boolean(verificationCode) &&
        normalizeLookupToken(verificationCode) === normalizedTokenQuery;

      if (!matchesEmail && !matchesReg && !matchesCode) continue;

      const dedupeKey = `${src.workspaceId}:${form.id}:${rec.id}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const studentName = extractParticipantName(rec, form);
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

import type { DepartmentPortalAccount, DeptForm, FormRecord } from '../types';
import { computeAttendanceStats } from './attendanceEngine';
import { detectDuplicateRecords } from './deptLogic';

export type SmartActionSeverity = 'urgent' | 'attention' | 'info';

export type SmartActionTarget =
  | 'records_duplicates'
  | 'records_review'
  | 'form_builder'
  | 'certificates'
  | 'attendance'
  | 'university_portals';

export interface SmartOperationAction {
  id: string;
  severity: SmartActionSeverity;
  category: string;
  title: string;
  detail: string;
  metricLabel: string;
  ctaLabel: string;
  target: SmartActionTarget;
  formId?: string;
}

const SEVERITY_ORDER: Record<SmartActionSeverity, number> = {
  urgent: 0,
  attention: 1,
  info: 2,
};

function parseFormClosingMs(form: DeptForm): number | null {
  if (form.closeAt) {
    const ms = new Date(form.closeAt).getTime();
    if (Number.isFinite(ms)) return ms;
  }
  if (form.deadline) {
    const raw = form.deadline.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const ms = new Date(`${raw}T23:59:59`).getTime();
      if (Number.isFinite(ms)) return ms;
    } else {
      const ms = new Date(raw).getTime();
      if (Number.isFinite(ms)) return ms;
    }
  }
  return null;
}

/**
 * Computes real, high-signal operational priority actions from live workspace data.
 * Never fabricates abstract scores or vanity metrics — every item maps directly to
 * an actionable record set, form cap, deadline, certificate queue, or portal config.
 */
export function computeSmartOperationsActions(params: {
  forms: DeptForm[];
  records: FormRecord[];
  nowMs?: number;
  departments?: DepartmentPortalAccount[];
  isUniversityAdmin?: boolean;
  maxItems?: number;
}): SmartOperationAction[] {
  const { forms, records, departments = [], isUniversityAdmin = false } = params;
  const nowMs = params.nowMs ?? Date.now();
  const maxItems = params.maxItems ?? 4;
  const actions: SmartOperationAction[] = [];

  const recordsByForm = new Map<string, FormRecord[]>();
  for (const rec of records) {
    const bucket = recordsByForm.get(rec.formId);
    if (bucket) bucket.push(rec);
    else recordsByForm.set(rec.formId, [rec]);
  }

  // 1. Duplicate registrations detected across forms
  let totalDupGroups = 0;
  let primaryDupForm: DeptForm | null = null;
  for (const form of forms) {
    const list = recordsByForm.get(form.id) || [];
    const dupes = detectDuplicateRecords(list);
    if (dupes.length > 0) {
      totalDupGroups += dupes.length;
      if (!primaryDupForm) primaryDupForm = form;
    }
  }
  if (totalDupGroups > 0 && primaryDupForm) {
    actions.push({
      id: `smart-dupes-${primaryDupForm.id}`,
      severity: 'urgent',
      category: 'Data Integrity',
      title: `${totalDupGroups} duplicate registration ${totalDupGroups === 1 ? 'group' : 'groups'} found`,
      detail: `Repeated Roll/Registration No or Email detected in "${primaryDupForm.title}".`,
      metricLabel: `${totalDupGroups} ${totalDupGroups === 1 ? 'duplicate' : 'duplicates'}`,
      ctaLabel: 'Review Duplicates',
      target: 'records_duplicates',
      formId: primaryDupForm.id,
    });
  }

  // 2. Active forms nearing or at seat capacity (>= 80%)
  for (const form of forms) {
    if (form.status !== 'Active' || !form.maxResponses || form.maxResponses <= 0) continue;
    const count = (recordsByForm.get(form.id) || []).length;
    const pct = Math.round((count / form.maxResponses) * 100);
    if (pct >= 80) {
      const remaining = Math.max(0, form.maxResponses - count);
      actions.push({
        id: `smart-cap-${form.id}`,
        severity: remaining === 0 ? 'urgent' : 'attention',
        category: 'Seat Capacity',
        title:
          remaining === 0
            ? `"${form.title}" reached its response cap`
            : `"${form.title}" is ${pct}% full`,
        detail:
          remaining === 0
            ? `${count}/${form.maxResponses} seats filled. New submissions are blocked unless you raise the limit.`
            : `${count}/${form.maxResponses} seats taken (${remaining} ${remaining === 1 ? 'seat' : 'seats'} left).`,
        metricLabel: `${count}/${form.maxResponses}`,
        ctaLabel: 'Manage Limit',
        target: 'form_builder',
        formId: form.id,
      });
    }
  }

  // 3. Pending or Flagged records awaiting verification
  const reviewRecords = records.filter((r) => r.status === 'Pending' || r.status === 'Flagged');
  if (reviewRecords.length > 0) {
    const flaggedCount = reviewRecords.filter((r) => r.status === 'Flagged').length;
    const targetFormId = reviewRecords[0].formId;
    actions.push({
      id: 'smart-review-queue',
      severity: flaggedCount > 0 ? 'attention' : 'info',
      category: 'Verification Queue',
      title: `${reviewRecords.length} ${reviewRecords.length === 1 ? 'submission' : 'submissions'} awaiting review`,
      detail:
        flaggedCount > 0
          ? `${flaggedCount} flagged and ${reviewRecords.length - flaggedCount} pending coordinator verification.`
          : `Verify pending entries so participants receive official verified status.`,
      metricLabel: `${reviewRecords.length} waiting`,
      ctaLabel: 'Review Queue',
      target: 'records_review',
      formId: targetFormId,
    });
  }

  // 4. Active forms closing within 48 hours
  const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;
  for (const form of forms) {
    if (form.status !== 'Active') continue;
    const closingMs = parseFormClosingMs(form);
    if (closingMs === null) continue;
    const remainingMs = closingMs - nowMs;
    if (remainingMs > 0 && remainingMs <= FORTY_EIGHT_HOURS_MS) {
      const hoursLeft = Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000)));
      actions.push({
        id: `smart-deadline-${form.id}`,
        severity: hoursLeft <= 6 ? 'urgent' : 'attention',
        category: 'Closing Soon',
        title: `"${form.title}" closes in ${hoursLeft}h`,
        detail: 'Extend the closing window or prepare final attendance & export sheets before cutoff.',
        metricLabel: `${hoursLeft}h left`,
        ctaLabel: 'Adjust Window',
        target: 'form_builder',
        formId: form.id,
      });
    }
  }

  // 5. Verified participants with pending or failed certificates on certificate-enabled forms
  let pendingCertCount = 0;
  let pendingCertFormId: string | undefined;
  for (const form of forms) {
    if (!form.certificateConfig?.enabled) continue;
    const formRecs = recordsByForm.get(form.id) || [];
    const needCert = formRecs.filter(
      (r) =>
        r.status === 'Verified' &&
        (r.certificateStatus === 'Pending' || r.certificateStatus === 'Failed' || !r.certificateStatus)
    );
    if (needCert.length > 0) {
      pendingCertCount += needCert.length;
      if (!pendingCertFormId) pendingCertFormId = form.id;
    }
  }
  if (pendingCertCount > 0 && pendingCertFormId) {
    actions.push({
      id: `smart-certs-${pendingCertFormId}`,
      severity: 'attention',
      category: 'Certificates',
      title: `${pendingCertCount} verified ${pendingCertCount === 1 ? 'certificate' : 'certificates'} ready to issue`,
      detail: 'Dispatch personalized PDF certificates or download the batch archive in Certificate Studio.',
      metricLabel: `${pendingCertCount} pending`,
      ctaLabel: 'Open Certificates',
      target: 'certificates',
      formId: pendingCertFormId,
    });
  }

  // 6. University Admin: department portals missing login credentials
  if (isUniversityAdmin && departments.length > 0) {
    const missingCreds = departments.filter(
      (d) => !d.email?.trim() || (!d.passwordHash?.trim() && !d.hasCredentials)
    );
    if (missingCreds.length > 0) {
      actions.push({
        id: 'smart-uni-missing-creds',
        severity: 'attention',
        category: 'Portal Governance',
        title: `${missingCreds.length} department ${missingCreds.length === 1 ? 'portal needs' : 'portals need'} login credentials`,
        detail: `${missingCreds[0].departmentName}${missingCreds.length > 1 ? ` and ${missingCreds.length - 1} more` : ''} cannot sign in until email & password are assigned.`,
        metricLabel: `${missingCreds.length} unassigned`,
        ctaLabel: 'Configure Portals',
        target: 'university_portals',
      });
    }
  }

  // 7. Live event check-in readiness when forms have registered students
  const activeFormsWithStudents = forms
    .filter((f) => f.status === 'Active' && (recordsByForm.get(f.id)?.length || 0) > 0)
    .sort((a, b) => (recordsByForm.get(b.id)?.length || 0) - (recordsByForm.get(a.id)?.length || 0));

  if (activeFormsWithStudents.length > 0 && actions.length < maxItems) {
    const topForm = activeFormsWithStudents[0];
    const formRecs = recordsByForm.get(topForm.id) || [];
    const att = computeAttendanceStats(formRecs);
    if (att.absent > 0) {
      actions.push({
        id: `smart-attendance-${topForm.id}`,
        severity: 'info',
        category: 'Event Check-In',
        title: `${att.present}/${att.total} checked in for "${topForm.title}"`,
        detail:
          att.present === 0
            ? `QR attendance desk is ready for ${att.total} registered ${att.total === 1 ? 'participant' : 'participants'}.`
            : `${att.absent} registered ${att.absent === 1 ? 'participant' : 'participants'} still remaining (${att.rate}% attendance).`,
        metricLabel: `${att.rate}% present`,
        ctaLabel: 'Open Check-In',
        target: 'attendance',
        formId: topForm.id,
      });
    }
  }

  return actions
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .slice(0, maxItems);
}

import type {
  DeptForm,
  ExternalAttendanceFilter,
  ExternalRecordFilter,
  FormRecord,
  PaymentStatus,
  RecordStatus,
} from '../types';
import { detectDuplicateRecords } from './deptLogic';

export interface DashboardRecordsQuickViewInput {
  formId?: string | null;
  departmentKey?: string | null;
  departmentName?: string | null;
  statusFilter?: 'All' | RecordStatus;
  attendanceFilter?: 'All' | 'Present' | 'Absent';
  paymentFilter?: 'All' | PaymentStatus;
  groupByDepartment?: boolean;
  duplicatesOnly?: boolean;
  explanation?: string;
}

export interface DashboardAttendanceQuickViewInput {
  formId?: string | null;
  departmentKey?: string | null;
  departmentName?: string | null;
  attendanceFilter?: 'all' | 'present' | 'absent';
  groupByDepartment?: boolean;
  explanation?: string;
}

/**
 * Picks the best target form ID when opening Records or Attendance from a workspace-wide
 * Dashboard quick-view tile (preferring the currently scoped form, then the form with the
 * highest record count, then the first active form).
 */
export function resolveBestTargetFormId(
  forms: DeptForm[],
  records: FormRecord[],
  preferredFormId?: string | null
): string | undefined {
  if (preferredFormId && forms.some((f) => f.id === preferredFormId)) {
    return preferredFormId;
  }
  if (forms.length === 0) return undefined;

  const counts = new Map<string, number>();
  for (const r of records) {
    counts.set(r.formId, (counts.get(r.formId) || 0) + 1);
  }

  let bestFormId = forms[0].id;
  let bestCount = -1;
  for (const form of forms) {
    const count = counts.get(form.id) || 0;
    if (count > bestCount) {
      bestCount = count;
      bestFormId = form.id;
    }
  }
  return bestFormId;
}

/**
 * Resolves the exact ExternalRecordFilter when clicking a Dashboard quick-view tile
 * (Total Strength, Department bar, Highest Strength, Verified submissions, etc.).
 */
export function buildDashboardRecordsFilter(
  input: DashboardRecordsQuickViewInput,
  forms: DeptForm[],
  records: FormRecord[]
): ExternalRecordFilter {
  const formId = resolveBestTargetFormId(forms, records, input.formId);

  let explanation = input.explanation;
  if (!explanation) {
    const parts: string[] = [];
    if (input.departmentName) {
      parts.push(input.departmentName);
    }
    if (input.attendanceFilter && input.attendanceFilter !== 'All') {
      parts.push(`${input.attendanceFilter} students`);
    }
    if (input.statusFilter && input.statusFilter !== 'All') {
      parts.push(`${input.statusFilter} submissions`);
    }
    if (input.paymentFilter && input.paymentFilter !== 'All') {
      parts.push(
        input.paymentFilter === 'Refunded'
          ? 'Repaid / Refunded'
          : `${input.paymentFilter} payments`
      );
    }
    if (input.duplicatesOnly) {
      parts.push('Duplicate entries');
    }
    if (input.groupByDepartment && parts.length === 0) {
      parts.push('Grouped by department');
    }
    explanation =
      parts.length > 0
        ? `Quick view: ${parts.join(' · ')}`
        : 'Filtered from Dashboard quick view';
  }

  return {
    formId,
    departmentKey: input.departmentKey ?? null,
    statusFilter: input.statusFilter ?? 'All',
    attendanceFilter: input.attendanceFilter ?? 'All',
    paymentFilter: input.paymentFilter ?? 'All',
    groupByDepartment: Boolean(input.groupByDepartment),
    duplicatesOnly: Boolean(input.duplicatesOnly),
    explanation,
  };
}

/**
 * Resolves the exact ExternalAttendanceFilter when clicking an Attendance quick-view
 * tile on the Dashboard (Present, Absent / Not Present, Attendance Rate, Dept row, etc.).
 */
export function buildDashboardAttendanceFilter(
  input: DashboardAttendanceQuickViewInput,
  forms: DeptForm[],
  records: FormRecord[]
): ExternalAttendanceFilter {
  const formId = resolveBestTargetFormId(forms, records, input.formId);

  let explanation = input.explanation;
  if (!explanation) {
    const parts: string[] = [];
    if (input.departmentName) {
      parts.push(input.departmentName);
    }
    if (input.attendanceFilter === 'present') {
      parts.push('Present check-ins');
    } else if (input.attendanceFilter === 'absent') {
      parts.push('Absent / Not present');
    }
    if (input.groupByDepartment) {
      parts.push('Grouped by department');
    }
    explanation =
      parts.length > 0
        ? `Quick view: ${parts.join(' · ')}`
        : 'Opened from Dashboard quick view';
  }

  return {
    formId: formId ?? null,
    departmentKey: input.departmentKey ?? null,
    attendanceFilter: input.attendanceFilter ?? 'all',
    groupByDepartment: Boolean(input.groupByDepartment),
    explanation,
  };
}

/**
 * Resolves the highest-priority "Needs Review" filter from the Dashboard KPI card:
 * 1. Flagged records (highest severity)
 * 2. Pending records
 * 3. Detected duplicate records (if autoDuplicateCheck finds any)
 * 4. Clean fallback (no filter) if everything is verified and clean.
 */
export function resolveNeedsReviewRecordFilter(
  forms: DeptForm[],
  records: FormRecord[]
): ExternalRecordFilter | null {
  const flagged = records.find((r) => r.status === 'Flagged');
  if (flagged) {
    return {
      formId: flagged.formId,
      statusFilter: 'Flagged',
      attendanceFilter: 'All',
      paymentFilter: 'All',
      departmentKey: null,
      duplicatesOnly: false,
      explanation: 'Quick view: Flagged submissions needing review',
    };
  }

  const pending = records.find((r) => r.status === 'Pending');
  if (pending) {
    return {
      formId: pending.formId,
      statusFilter: 'Pending',
      attendanceFilter: 'All',
      paymentFilter: 'All',
      departmentKey: null,
      duplicatesOnly: false,
      explanation: 'Quick view: Pending submissions awaiting verification',
    };
  }

  // If no flagged/pending, check if any form has duplicate registrations
  for (const form of forms) {
    const formRecs = records.filter((r) => r.formId === form.id);
    const dupGroups = detectDuplicateRecords(formRecs);
    if (dupGroups.length > 0) {
      return {
        formId: form.id,
        statusFilter: 'All',
        attendanceFilter: 'All',
        paymentFilter: 'All',
        departmentKey: null,
        duplicatesOnly: true,
        explanation: `Quick view: ${dupGroups.length} duplicate registration group${dupGroups.length === 1 ? '' : 's'} detected`,
      };
    }
  }

  return null;
}

/**
 * Resolves the first Active form (or fallback form) when clicking the "Active Forms" KPI tile.
 */
export function resolveFirstActiveFormId(forms: DeptForm[]): string | undefined {
  const active = forms.find((f) => f.status === 'Active');
  return active?.id ?? forms[0]?.id;
}

/**
 * Pure reference calculator for the fluid root font-size breakpoints used in index.css.
 * Ensures smooth, legible proportional scaling from 320px compact phones up to 1920px+ displays
 * without breaking layout structure or shrinking below accessible minimums.
 */
export function computeFluidRootFontSizePx(viewportWidthPx: number): number {
  const w = Math.max(280, Math.round(viewportWidthPx));
  if (w <= 360) {
    return Number(Math.max(13.25, Math.min(14, w * 0.0385)).toFixed(2));
  }
  if (w <= 479) {
    return Number(Math.max(14, Math.min(15, w * 0.0365)).toFixed(2));
  }
  if (w <= 1023) {
    return Number(Math.max(14.75, Math.min(15.5, 13.4 + w * 0.0022)).toFixed(2));
  }
  if (w >= 1680) {
    return Number(Math.max(16, Math.min(17.5, w * 0.0095)).toFixed(2));
  }
  return 16;
}

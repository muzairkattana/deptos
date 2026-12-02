import type { DeptForm, FormRecord, LiveQuotaUsageSnapshot } from '../types';
import { areAllConfiguredQuotasFull } from './formQuotas';

export type AvailabilityReason =
  | 'open'
  | 'paused'
  | 'closed'
  | 'draft'
  | 'not_open_yet'
  | 'deadline_passed'
  | 'limit_reached';

export interface FormAvailabilityResult {
  canAccept: boolean;
  reason: AvailabilityReason;
  title: string;
  message: string;
  currentCount: number;
  maxResponses: number | null;
  remainingSeats: number | null;
}

/**
 * Pure lifecycle evaluator for every form: checks live status switch (Active / Paused / Closed / Draft),
 * optional open/close schedules, custom overall response caps, and full Department/University quotas.
 */
export function evaluateFormAvailability(
  form: DeptForm,
  existingRecords: FormRecord[],
  nowMs: number = Date.now(),
  liveQuotaSnapshot?: LiveQuotaUsageSnapshot | null
): FormAvailabilityResult {
  const formRecords = existingRecords.filter((r) => r.formId === form.id);
  const currentCount = Math.max(
    formRecords.length,
    Number(liveQuotaSnapshot?.total ?? form.liveQuotaCounts?.total ?? 0) || 0
  );
  const maxResponses =
    typeof form.maxResponses === 'number' && form.maxResponses > 0 ? Math.floor(form.maxResponses) : null;
  const remainingSeats = maxResponses !== null ? Math.max(0, maxResponses - currentCount) : null;

  const customClosed = form.closedMessage?.trim();

  if (form.status === 'Draft') {
    return {
      canAccept: false,
      reason: 'draft',
      title: 'Form Not Published Yet',
      message:
        customClosed ||
        'This form is currently in draft mode and is not accepting public submissions yet.',
      currentCount,
      maxResponses,
      remainingSeats,
    };
  }

  if (form.status === 'Paused') {
    return {
      canAccept: false,
      reason: 'paused',
      title: 'Submissions Temporarily Paused',
      message:
        customClosed ||
        'Registrations are temporarily paused by the organizer. Please check back shortly.',
      currentCount,
      maxResponses,
      remainingSeats,
    };
  }

  if (form.status === 'Closed') {
    return {
      canAccept: false,
      reason: 'closed',
      title: 'Registrations Closed',
      message:
        customClosed ||
        'This form has been closed and is no longer accepting new responses.',
      currentCount,
      maxResponses,
      remainingSeats,
    };
  }

  if (form.openAt) {
    const openMs = new Date(form.openAt).getTime();
    if (!Number.isNaN(openMs) && nowMs < openMs) {
      return {
        canAccept: false,
        reason: 'not_open_yet',
        title: 'Registration Opens Soon',
        message:
          customClosed ||
          `Submissions will open on ${new Date(openMs).toLocaleString()}.`,
        currentCount,
        maxResponses,
        remainingSeats,
      };
    }
  }

  if (form.closeAt) {
    const closeMs = new Date(form.closeAt).getTime();
    if (!Number.isNaN(closeMs) && nowMs > closeMs) {
      return {
        canAccept: false,
        reason: 'deadline_passed',
        title: 'Registration Deadline Passed',
        message:
          customClosed ||
          `This form automatically closed on ${new Date(closeMs).toLocaleString()}.`,
        currentCount,
        maxResponses,
        remainingSeats,
      };
    }
  }

  if (maxResponses !== null && currentCount >= maxResponses) {
    return {
      canAccept: false,
      reason: 'limit_reached',
      title: 'Registrations Closed — Seats Full',
      message:
        customClosed ||
        `All ${maxResponses} available seats for "${form.title}" have been filled.`,
      currentCount,
      maxResponses,
      remainingSeats: 0,
    };
  }

  const allQuotas = areAllConfiguredQuotasFull(form, existingRecords, liveQuotaSnapshot);
  if (allQuotas.allFull) {
    const dimLabel = allQuotas.dimension === 'university' ? 'university' : 'department';
    return {
      canAccept: false,
      reason: 'limit_reached',
      title: 'Registrations Closed — All Quotas Filled',
      message:
        form.quotaConfig?.fullMessage?.trim() ||
        customClosed ||
        `All first-come, first-served ${dimLabel} seat quotas for "${form.title}" have been completely filled.`,
      currentCount,
      maxResponses,
      remainingSeats: 0,
    };
  }

  return {
    canAccept: true,
    reason: 'open',
    title: 'Accepting Responses',
    message:
      remainingSeats !== null
        ? `${remainingSeats} of ${maxResponses} seats remaining`
        : 'Unlimited responses enabled',
    currentCount,
    maxResponses,
    remainingSeats,
  };
}

/**
 * Checks whether a candidate submission duplicates an existing Email or Registration/Roll No
 * when duplicate prevention is enabled on the form.
 */
export function checkDuplicateSubmission(
  form: DeptForm,
  candidateData: Record<string, string>,
  existingRecords: FormRecord[]
): { isDuplicate: boolean; fieldLabel?: string; matchedValue?: string } {
  if (!form.preventDuplicates) return { isDuplicate: false };

  const formRecords = existingRecords.filter((r) => r.formId === form.id);
  if (formRecords.length === 0) return { isDuplicate: false };

  const uniqueFields = form.fields.filter((f) => {
    const lowerId = f.id.toLowerCase();
    const lowerLabel = f.label.toLowerCase();
    return (
      f.type === 'email' ||
      lowerId.includes('email') ||
      lowerId.includes('reg') ||
      lowerId.includes('roll') ||
      lowerLabel.includes('email') ||
      lowerLabel.includes('reg') ||
      lowerLabel.includes('roll')
    );
  });

  for (const field of uniqueFields) {
    const rawVal = (candidateData[field.id] || '').trim();
    if (!rawVal) continue;
    const normalized = rawVal.toLowerCase().replace(/\s+/g, '');
    const hit = formRecords.find((rec) => {
      const existingVal = (rec.data[field.id] || '').trim().toLowerCase().replace(/\s+/g, '');
      return existingVal !== '' && existingVal === normalized;
    });
    if (hit) {
      return {
        isDuplicate: true,
        fieldLabel: field.label,
        matchedValue: rawVal,
      };
    }
  }

  return { isDuplicate: false };
}

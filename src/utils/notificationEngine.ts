import type { DeptForm, FormRecord } from '../types';
import type { FormEmailThread } from './formEmailInbox';
import { detectDuplicateRecords } from './deptLogic';

export type WorkspaceNotificationCategory = 'query' | 'submission' | 'email' | 'attendance' | 'form';
export type WorkspaceNotificationSeverity = 'urgent' | 'warning' | 'info';

export interface WorkspaceNotificationItem {
  id: string;
  category: WorkspaceNotificationCategory;
  severity: WorkspaceNotificationSeverity;
  title: string;
  message: string;
  createdAt: string;
  formId?: string;
  threadId?: string;
  actionLabel: string;
  target:
    | 'query_inbox'
    | 'records_review'
    | 'records_duplicates'
    | 'attendance'
    | 'forms'
    | 'bulk_email'
    | 'settings';
  read: boolean;
}

export interface NotificationReadState {
  readIds: string[];
  dismissedIds: string[];
}

const NOTIF_STATE_PREFIX = 'deptos_notif_state_v1_';

function getNotifKey(workspaceId?: string): string {
  const clean = String(workspaceId || 'primary')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${NOTIF_STATE_PREFIX}${clean || 'primary'}`;
}

export function loadNotificationState(workspaceId?: string): NotificationReadState {
  if (typeof window === 'undefined') return { readIds: [], dismissedIds: [] };
  try {
    const raw = window.localStorage.getItem(getNotifKey(workspaceId));
    if (!raw) return { readIds: [], dismissedIds: [] };
    const parsed = JSON.parse(raw) as Partial<NotificationReadState>;
    return {
      readIds: Array.isArray(parsed.readIds) ? parsed.readIds.map(String).slice(-300) : [],
      dismissedIds: Array.isArray(parsed.dismissedIds)
        ? parsed.dismissedIds.map(String).slice(-300)
        : [],
    };
  } catch {
    return { readIds: [], dismissedIds: [] };
  }
}

export function saveNotificationState(
  workspaceId: string | undefined,
  state: NotificationReadState
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      getNotifKey(workspaceId),
      JSON.stringify({
        readIds: state.readIds.slice(-300),
        dismissedIds: state.dismissedIds.slice(-300),
      })
    );
  } catch {
    // Non-blocking storage fallback
  }
}

/**
 * Pure notification synthesizer deriving real, actionable notifications from live portal state:
 *   1. Open / unanswered student queries (?query=...)
 *   2. Flagged or Pending submissions awaiting verification
 *   3. Duplicate registrations detected
 *   4. Seat quotas nearing or reaching capacity (>= 85%)
 *   5. Upcoming form deadlines within 48 hours
 *   6. Unverified email sender alert or failed outbound emails
 *   7. Offline check-ins queued for sync
 */
export function buildWorkspaceNotifications(params: {
  forms: ReadonlyArray<DeptForm>;
  records: ReadonlyArray<FormRecord>;
  emailThreads: ReadonlyArray<FormEmailThread>;
  readState?: NotificationReadState;
  offlineQueueCount?: number;
  senderWarning?: string;
  senderAccountMismatch?: boolean;
  nowMs?: number;
}): WorkspaceNotificationItem[] {
  const {
    forms,
    records,
    emailThreads,
    readState = { readIds: [], dismissedIds: [] },
    offlineQueueCount = 0,
    senderWarning = '',
    senderAccountMismatch = false,
    nowMs = Date.now(),
  } = params;

  const readSet = new Set(readState.readIds);
  const dismissedSet = new Set(readState.dismissedIds);
  const items: WorkspaceNotificationItem[] = [];

  const pushItem = (raw: Omit<WorkspaceNotificationItem, 'read'>) => {
    if (dismissedSet.has(raw.id)) return;
    items.push({
      ...raw,
      read: readSet.has(raw.id),
    });
  };

  // 1. Open student queries (highest visibility — one alert per latest open query, up to 8)
  const openQueries = [...emailThreads]
    .filter((t) => t.direction === 'inbound' && t.status === 'open')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  for (const q of openQueries.slice(0, 8)) {
    const snippet = q.bodyText.trim().slice(0, 92);
    pushItem({
      id: `query-${q.id}`,
      category: 'query',
      severity: 'urgent',
      title: `New query from ${q.senderName || 'Student'}`,
      message: `${q.formTitle}: "${snippet}${q.bodyText.trim().length > 92 ? '…' : ''}"`,
      createdAt: q.updatedAt || q.createdAt,
      formId: q.formId,
      threadId: q.id,
      actionLabel: 'Open Query',
      target: 'query_inbox',
    });
  }

  // 2. Flagged & Pending submissions awaiting admin review
  const flaggedRecs = records.filter((r) => r.status === 'Flagged');
  if (flaggedRecs.length > 0) {
    pushItem({
      id: `flagged-count-${flaggedRecs.length}`,
      category: 'submission',
      severity: 'urgent',
      title: `${flaggedRecs.length} flagged submission${flaggedRecs.length === 1 ? ' needs' : 's need'} review`,
      message: 'Review flagged entries to confirm or correct participant details.',
      createdAt: flaggedRecs[0].submittedAt || new Date(nowMs).toISOString(),
      formId: flaggedRecs[0].formId,
      actionLabel: 'Review Now',
      target: 'records_review',
    });
  }

  const pendingRecs = records.filter((r) => r.status === 'Pending');
  if (pendingRecs.length > 0) {
    pushItem({
      id: `pending-count-${pendingRecs.length}`,
      category: 'submission',
      severity: 'warning',
      title: `${pendingRecs.length} pending submission${pendingRecs.length === 1 ? '' : 's'} awaiting verification`,
      message: 'Verify incoming registrations so participants receive verified status.',
      createdAt: pendingRecs[0].submittedAt || new Date(nowMs).toISOString(),
      formId: pendingRecs[0].formId,
      actionLabel: 'Verify Queue',
      target: 'records_review',
    });
  }

  // 3. Duplicate registration groups per form
  for (const form of forms) {
    const formRecs = records.filter((r) => r.formId === form.id);
    const dupGroups = detectDuplicateRecords(formRecs);
    if (dupGroups.length > 0) {
      pushItem({
        id: `dup-${form.id}-${dupGroups.length}`,
        category: 'submission',
        severity: 'warning',
        title: `${dupGroups.length} duplicate group${dupGroups.length === 1 ? '' : 's'} in ${form.title}`,
        message: 'Repeated registration numbers or emails detected. Inspect and clean duplicates.',
        createdAt: formRecs[0]?.submittedAt || new Date(nowMs).toISOString(),
        formId: form.id,
        actionLabel: 'Inspect Duplicates',
        target: 'records_duplicates',
      });
    }
  }

  // 4. Seat quotas >= 85% & deadlines within 48h on Active forms
  for (const form of forms) {
    if (form.status !== 'Active') continue;
    const formRecs = records.filter((r) => r.formId === form.id);
    const maxSeats =
      typeof form.maxResponses === 'number' && form.maxResponses > 0 ? form.maxResponses : 0;
    const confirmedCount = formRecs.length;
    const fillPercent = maxSeats > 0 ? Math.round((confirmedCount / maxSeats) * 100) : 0;
    if (maxSeats > 0 && fillPercent >= 85) {
      pushItem({
        id: `quota-${form.id}-${fillPercent >= 100 ? 'full' : 'near'}`,
        category: 'form',
        severity: fillPercent >= 100 ? 'urgent' : 'warning',
        title:
          fillPercent >= 100
            ? `Seat limit reached for ${form.title}`
            : `${form.title} is ${fillPercent}% full`,
        message: `${confirmedCount} of ${maxSeats} seats filled.`,
        createdAt: form.createdAt || new Date(nowMs).toISOString(),
        formId: form.id,
        actionLabel: 'Manage Form',
        target: 'forms',
      });
    }

    if (form.deadline) {
      const deadlineMs = new Date(`${form.deadline}T23:59:59`).getTime();
      if (Number.isFinite(deadlineMs)) {
        const hoursLeft = (deadlineMs - nowMs) / (1000 * 60 * 60);
        if (hoursLeft > 0 && hoursLeft <= 48) {
          pushItem({
            id: `deadline-${form.id}-${form.deadline}`,
            category: 'form',
            severity: 'info',
            title: `Deadline approaching: ${form.title}`,
            message: `Closes in ${Math.max(1, Math.round(hoursLeft))} hour${Math.round(hoursLeft) === 1 ? '' : 's'} (${form.deadline}).`,
            createdAt: new Date(nowMs).toISOString(),
            formId: form.id,
            actionLabel: 'Open Form',
            target: 'forms',
          });
        }
      }
    }
  }

  // 5. Failed outbound emails or unverified sender warning
  const failedEmails = emailThreads.filter((t) => t.direction === 'outbound' && t.status === 'failed');
  if (failedEmails.length > 0) {
    pushItem({
      id: `failed-mail-${failedEmails.length}`,
      category: 'email',
      severity: 'urgent',
      title: `${failedEmails.length} email broadcast${failedEmails.length === 1 ? '' : 's'} failed`,
      message: 'Check sender verification and connection status in Email Studio.',
      createdAt: failedEmails[0].updatedAt || new Date(nowMs).toISOString(),
      formId: failedEmails[0].formId,
      actionLabel: 'Fix Email',
      target: 'bulk_email',
    });
  }

  if (senderWarning.trim()) {
    pushItem({
      id: senderAccountMismatch ? 'mail-account-mismatch' : 'mail-sender-unverified',
      category: 'email',
      severity: 'warning',
      title: senderAccountMismatch
        ? 'Brevo API key still linked to old account'
        : 'University sender email awaits verification',
      message: senderWarning.trim(),
      createdAt: new Date(nowMs).toISOString(),
      actionLabel: senderAccountMismatch ? 'Switch Brevo Account' : 'Verify Sender',
      target: 'bulk_email',
    });
  }

  // 6. Offline gate check-ins & student queries waiting to sync
  if (offlineQueueCount > 0) {
    pushItem({
      id: `offline-queue-${offlineQueueCount}`,
      category: 'attendance',
      severity: 'warning',
      title: `${offlineQueueCount} offline item${offlineQueueCount === 1 ? '' : 's'} queued for sync`,
      message: 'Open Settings or Attendance to sync queued offline records and queries to the live database.',
      createdAt: new Date(nowMs).toISOString(),
      actionLabel: 'Sync Queue',
      target: 'settings',
    });
  }

  const severityRank: Record<WorkspaceNotificationSeverity, number> = {
    urgent: 0,
    warning: 1,
    info: 2,
  };

  return items.sort((a, b) => {
    if (a.read !== b.read) return a.read ? 1 : -1;
    if (severityRank[a.severity] !== severityRank[b.severity]) {
      return severityRank[a.severity] - severityRank[b.severity];
    }
    return b.createdAt.localeCompare(a.createdAt);
  });
}

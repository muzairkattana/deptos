import type { DeptForm, FormRecord } from '../types';
import type { AttendanceMethod, AttendanceStatus } from './attendanceEngine';
import { applyRecordSessionAttendance, normalizeAttendanceConfig } from './attendanceSessions';

export const OFFLINE_CHECKIN_QUEUE_KEY = 'deptos_offline_checkin_queue_v1';

export interface QueuedCheckInItem {
  id: string;
  recordId: string;
  formId: string;
  sessionId?: string | null;
  status: AttendanceStatus;
  method: AttendanceMethod;
  checkedInAt: string;
  participantName: string;
  regNo: string;
  queuedAt: string;
  attempts: number;
  lastError?: string;
}

/**
 * Adds or updates a pending check-in entry keyed by (recordId, sessionId).
 * Prevents duplicate queue items when a gate officer scans/toggles the same student while offline.
 */
export function enqueueOfflineCheckIn(
  queue: QueuedCheckInItem[],
  item: Omit<QueuedCheckInItem, 'id' | 'queuedAt' | 'attempts'> & {
    id?: string;
    queuedAt?: string;
    attempts?: number;
  }
): QueuedCheckInItem[] {
  const normalizedSession = item.sessionId || null;
  const existingIdx = queue.findIndex(
    (q) => q.recordId === item.recordId && (q.sessionId || null) === normalizedSession
  );
  const nextEntry: QueuedCheckInItem = {
    id: item.id || `qci_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    recordId: item.recordId,
    formId: item.formId,
    sessionId: normalizedSession,
    status: item.status,
    method: item.method,
    checkedInAt: item.checkedInAt,
    participantName: item.participantName,
    regNo: item.regNo,
    queuedAt: item.queuedAt || new Date().toISOString(),
    attempts: item.attempts ?? 0,
    lastError: item.lastError,
  };

  if (existingIdx >= 0) {
    const copy = [...queue];
    copy[existingIdx] = nextEntry;
    return copy;
  }
  return [...queue, nextEntry];
}

/**
 * Applies all queued offline check-ins cleanly onto an array of FormRecords so
 * gate UI always reflects local scans immediately even after reload while still offline.
 */
export function applyQueuedCheckInsToRecords(
  records: FormRecord[],
  queue: QueuedCheckInItem[],
  forms: DeptForm[]
): FormRecord[] {
  if (queue.length === 0) return records;
  const formMap = new Map(forms.map((f) => [f.id, f]));
  const byRecord = new Map<string, QueuedCheckInItem[]>();

  for (const item of queue) {
    const bucket = byRecord.get(item.recordId);
    if (bucket) bucket.push(item);
    else byRecord.set(item.recordId, [item]);
  }

  return records.map((rec) => {
    const items = byRecord.get(rec.id);
    if (!items || items.length === 0) return rec;
    const form = formMap.get(rec.formId);
    const sessionIds = normalizeAttendanceConfig(form).sessions.map((s) => s.id);
    let nextRec = rec;
    for (const item of items) {
      nextRec = applyRecordSessionAttendance(
        nextRec,
        item.sessionId,
        item.status,
        item.method,
        item.checkedInAt,
        sessionIds
      );
    }
    return {
      ...nextRec,
      syncState: 'Sync Pending',
    };
  });
}

/**
 * Attempts to flush queued check-ins sequentially via the provided cloud sync callback.
 * Successfully synced items are removed; failed items remain safely queued with retry metadata.
 */
export async function flushOfflineCheckInQueue(
  queue: QueuedCheckInItem[],
  syncItem: (item: QueuedCheckInItem) => Promise<void>
): Promise<{
  synced: QueuedCheckInItem[];
  remaining: QueuedCheckInItem[];
}> {
  const synced: QueuedCheckInItem[] = [];
  const remaining: QueuedCheckInItem[] = [];

  for (const item of queue) {
    try {
      await syncItem(item);
      synced.push(item);
    } catch (err) {
      remaining.push({
        ...item,
        attempts: item.attempts + 1,
        lastError: err instanceof Error ? err.message : 'Network unavailable',
      });
    }
  }

  return { synced, remaining };
}

export function readOfflineCheckInQueue(
  storageKey: string = OFFLINE_CHECKIN_QUEUE_KEY
): QueuedCheckInItem[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is QueuedCheckInItem =>
        Boolean(x && typeof x === 'object' && typeof (x as QueuedCheckInItem).recordId === 'string')
    );
  } catch {
    return [];
  }
}

export function saveOfflineCheckInQueue(
  queue: QueuedCheckInItem[],
  storageKey: string = OFFLINE_CHECKIN_QUEUE_KEY
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (queue.length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(queue));
    }
  } catch {
    // Ignore storage quota errors
  }
}

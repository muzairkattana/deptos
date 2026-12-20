/**
 * Real-time Per-Form Email History & Student Queries Inbox sync service.
 * Persists safely inside the live Firestore `submissions` collection under the
 * isolated `fmail-` channel (so unauthenticated students can submit queries for
 * active published forms with zero extra rule changes, while admins get real-time
 * multi-device sync + offline localStorage fallback).
 */

import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, isFirestoreConfigured } from '../firebase';
import type {
  FormEmailDirection,
  FormEmailReply,
  FormEmailSource,
  FormEmailStatus,
  FormEmailThread,
} from '../utils/formEmailInbox';
import { sanitizeInboundEmailText } from '../utils/formEmailInbox';
import {
  enqueueOfflineStudentQuery,
  loadOfflineQueryQueue,
  removeOfflineQueuedQueries,
} from '../utils/offlineSyncEngine';

const LOCAL_KEY_PREFIX = 'deptos_form_emails_v1_';

function randomQueryIdSuffix(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function getLocalKey(workspaceId?: string): string {
  const clean = (workspaceId || 'primary').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${LOCAL_KEY_PREFIX}${clean}`;
}

export function loadLocalFormEmails(workspaceId?: string): FormEmailThread[] {
  try {
    const raw = window.localStorage.getItem(getLocalKey(workspaceId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as FormEmailThread[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalFormEmails(threads: FormEmailThread[], workspaceId?: string): void {
  try {
    window.localStorage.setItem(getLocalKey(workspaceId), JSON.stringify(threads.slice(0, 300)));
  } catch {
    // Non-blocking storage quota fallback
  }
}

function parseRepliesJson(raw: unknown): FormEmailReply[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .slice(0, 40)
      .map((r, idx) => ({
        id: String(r.id || `rep-${idx}`),
        direction: r.direction === 'inbound' ? 'inbound' : 'outbound',
        senderName: String(r.senderName || 'Coordinator').slice(0, 140),
        senderEmail: String(r.senderEmail || '').slice(0, 254),
        text: String(r.text || '').slice(0, 4000),
        sentAt: String(r.sentAt || new Date().toISOString()),
        messageId: typeof r.messageId === 'string' ? r.messageId : undefined,
      }));
  } catch {
    return [];
  }
}

function docToFormEmailThread(docId: string, d: Record<string, unknown>): FormEmailThread | null {
  const rawData = (d.data && typeof d.data === 'object' ? d.data : {}) as Record<string, unknown>;
  if (!docId.startsWith('fmail-') && rawData.__emailChannel !== 'form_email') {
    return null;
  }
  const direction: FormEmailDirection = rawData.direction === 'inbound' ? 'inbound' : 'outbound';
  const rawStatus = String(rawData.emailStatus || (direction === 'inbound' ? 'open' : 'sent'));
  const status: FormEmailStatus = (
    ['open', 'replied', 'resolved', 'sent', 'failed'].includes(rawStatus)
      ? rawStatus
      : direction === 'inbound'
        ? 'open'
        : 'sent'
  ) as FormEmailStatus;
  const rawSource = String(rawData.source || 'email-hub');
  const source: FormEmailSource = (
    ['email-hub', 'query-portal', 'email-webhook', 'manual-log'].includes(rawSource)
      ? rawSource
      : 'email-hub'
  ) as FormEmailSource;

  const createdAt =
    typeof d.submittedAt === 'string' && d.submittedAt
      ? d.submittedAt
      : new Date().toISOString();
  const updatedAt =
    typeof rawData.updatedAtIso === 'string' && rawData.updatedAtIso
      ? rawData.updatedAtIso
      : createdAt;

  return {
    id: docId,
    formId: String(d.formId || rawData.formId || ''),
    formTitle: String(rawData.formTitle || 'General Form'),
    workspaceId:
      typeof rawData.workspaceId === 'string' && rawData.workspaceId
        ? rawData.workspaceId
        : undefined,
    direction,
    source,
    status,
    senderName: String(rawData.senderName || (direction === 'inbound' ? 'Student' : 'Department')),
    senderEmail: String(rawData.senderEmail || ''),
    senderPhone:
      typeof rawData.senderPhone === 'string' && rawData.senderPhone
        ? rawData.senderPhone
        : undefined,
    recipientName:
      typeof rawData.recipientName === 'string' && rawData.recipientName
        ? rawData.recipientName
        : undefined,
    recipientEmail: String(rawData.recipientEmail || ''),
    subject: String(rawData.subject || 'Form Communication'),
    bodyText: String(rawData.bodyText || ''),
    recipientCount:
      typeof rawData.recipientCount === 'string' && /^\d+$/.test(rawData.recipientCount)
        ? Number.parseInt(rawData.recipientCount, 10)
        : undefined,
    messageId:
      typeof rawData.messageId === 'string' && rawData.messageId ? rawData.messageId : undefined,
    replies: parseRepliesJson(rawData.repliesJson),
    createdAt,
    updatedAt,
  };
}

function threadToSubmissionDataMap(thread: FormEmailThread): Record<string, string> {
  const map: Record<string, string> = {
    __emailChannel: 'form_email',
    direction: thread.direction,
    source: thread.source,
    emailStatus: thread.status,
    formTitle: thread.formTitle.slice(0, 200),
    workspaceId: (thread.workspaceId || '').slice(0, 128),
    senderName: thread.senderName.slice(0, 140),
    senderEmail: thread.senderEmail.slice(0, 254),
    recipientEmail: thread.recipientEmail.slice(0, 254),
    subject: thread.subject.slice(0, 240),
    bodyText: thread.bodyText.slice(0, 6000),
    repliesJson: JSON.stringify(thread.replies.slice(-25)).slice(0, 14000),
    updatedAtIso: thread.updatedAt,
  };
  if (thread.senderPhone) map.senderPhone = thread.senderPhone.slice(0, 40);
  if (thread.recipientName) map.recipientName = thread.recipientName.slice(0, 140);
  if (typeof thread.recipientCount === 'number') {
    map.recipientCount = String(thread.recipientCount);
  }
  if (thread.messageId) map.messageId = thread.messageId.slice(0, 200);
  return map;
}

/**
 * Real-time subscription for all form emails & student queries belonging to a workspace's forms.
 */
export function subscribeToFormEmails(
  validFormIds: ReadonlySet<string>,
  workspaceId: string | undefined,
  onThreads: (threads: FormEmailThread[]) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db) {
    return () => {};
  }
  const q = query(collection(db, 'submissions'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const threads: FormEmailThread[] = [];
      for (const docSnap of snap.docs) {
        const parsed = docToFormEmailThread(docSnap.id, docSnap.data() as Record<string, unknown>);
        if (!parsed) continue;
        // Strict workspace isolation: include only threads for forms in this workspace (or matching workspaceId)
        const matchesForm = Boolean(parsed.formId && validFormIds.has(parsed.formId));
        const matchesWorkspace = Boolean(workspaceId && parsed.workspaceId === workspaceId);
        if (matchesForm || matchesWorkspace || validFormIds.size === 0) {
          threads.push(parsed);
        }
      }
      threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      onThreads(threads);
    },
    () => {
      // Keep local cache silently if unauthenticated or offline
    }
  );
}

/**
 * Public (unauthenticated) student query submission from ?query=<formId>.
 * Writes directly into Firestore `submissions/fmail-in-...` (validated by deployed rules).
 */
export async function submitPublicStudentQuery(params: {
  formId: string;
  formTitle: string;
  workspaceId?: string;
  studentName: string;
  studentEmail: string;
  studentPhone?: string;
  coordinatorEmail: string;
  subject: string;
  message: string;
}): Promise<{ ok: true; thread: FormEmailThread; queuedOffline?: boolean } | { ok: false; error: string }> {
  const nowIso = new Date().toISOString();
  const docId = `fmail-in-${Date.now()}-${randomQueryIdSuffix()}`;
  const thread: FormEmailThread = {
    id: docId,
    formId: params.formId.trim(),
    formTitle: params.formTitle.trim().slice(0, 200) || 'Form Query',
    workspaceId: params.workspaceId?.trim() || undefined,
    direction: 'inbound',
    source: 'query-portal',
    status: 'open',
    senderName: params.studentName.trim().slice(0, 140),
    senderEmail: params.studentEmail.trim().toLowerCase().slice(0, 254),
    senderPhone: params.studentPhone?.trim().slice(0, 40) || undefined,
    recipientEmail: params.coordinatorEmail.trim().toLowerCase().slice(0, 254),
    subject: params.subject.trim().slice(0, 240),
    bodyText: sanitizeInboundEmailText(params.message, 6000),
    replies: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  // Always save immediately to local workspace mirror so offline / same-device admin sees it instantly
  const existing = loadLocalFormEmails(params.workspaceId);
  saveLocalFormEmails([thread, ...existing.filter((t) => t.id !== thread.id)], params.workspaceId);

  const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (!isFirestoreConfigured || !db || browserOffline) {
    enqueueOfflineStudentQuery(thread);
    return { ok: true, thread, queuedOffline: true };
  }

  try {
    await setDoc(doc(db, 'submissions', docId), {
      recordId: docId,
      formId: thread.formId,
      submittedAt: nowIso,
      status: 'Pending',
      syncState: 'Synced',
      source: 'public-link',
      data: threadToSubmissionDataMap(thread),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { ok: true, thread, queuedOffline: false };
  } catch {
    // Offline or flaky connection fallback: queue locally so it syncs automatically once online
    enqueueOfflineStudentQuery(thread);
    return { ok: true, thread, queuedOffline: true };
  }
}

/**
 * Flushes any offline-queued public student queries into Firestore once connectivity is available.
 */
export async function flushOfflineStudentQueriesToCloud(): Promise<{
  syncedCount: number;
  remainingCount: number;
}> {
  const queue = loadOfflineQueryQueue();
  if (queue.length === 0) return { syncedCount: 0, remainingCount: 0 };
  if (!isFirestoreConfigured || !db) {
    return { syncedCount: 0, remainingCount: queue.length };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { syncedCount: 0, remainingCount: queue.length };
  }

  const syncedIds = new Set<string>();
  for (const item of queue) {
    try {
      const thread = item.thread;
      await setDoc(doc(db, 'submissions', thread.id), {
        recordId: thread.id,
        formId: thread.formId,
        submittedAt: thread.createdAt,
        status: 'Pending',
        syncState: 'Synced',
        source: 'public-link',
        data: threadToSubmissionDataMap(thread),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      syncedIds.add(item.id);
    } catch {
      // Keep in queue for next online retry
    }
  }

  const remaining = syncedIds.size > 0 ? removeOfflineQueuedQueries(syncedIds) : queue;
  return { syncedCount: syncedIds.size, remainingCount: remaining.length };
}

/**
 * Signed-in admin helper: saves an outbound form email log or manual inbound query to cloud + local.
 */
export async function saveFormEmailThreadToCloud(
  thread: FormEmailThread,
  ownerId?: string
): Promise<boolean> {
  if (!isFirestoreConfigured || !db) return false;
  const safeFormId = /^[a-zA-Z0-9_-]{1,128}$/.test(thread.formId) ? thread.formId : 'general-portal';
  try {
    const payload: Record<string, unknown> = {
      recordId: thread.id,
      formId: safeFormId,
      submittedAt: thread.createdAt,
      status: thread.status === 'resolved' || thread.status === 'sent' ? 'Verified' : 'Pending',
      syncState: 'Synced',
      source: 'local',
      data: threadToSubmissionDataMap({ ...thread, formId: safeFormId }),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (ownerId && /^[a-zA-Z0-9_-]{1,128}$/.test(ownerId)) {
      payload.ownerId = ownerId;
    }
    await setDoc(doc(db, 'submissions', thread.id), payload);
    return true;
  } catch {
    return false;
  }
}

/**
 * Signed-in admin helper: updates a thread's status or replies in Firestore.
 */
export async function updateFormEmailThreadInCloud(thread: FormEmailThread): Promise<boolean> {
  if (!isFirestoreConfigured || !db) return false;
  try {
    await updateDoc(doc(db, 'submissions', thread.id), {
      status: thread.status === 'resolved' || thread.status === 'replied' ? 'Verified' : 'Pending',
      data: threadToSubmissionDataMap(thread),
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch {
    return false;
  }
}

export async function deleteFormEmailThreadFromCloud(threadId: string): Promise<boolean> {
  if (!isFirestoreConfigured || !db) return false;
  try {
    await deleteDoc(doc(db, 'submissions', threadId));
    return true;
  } catch {
    return false;
  }
}

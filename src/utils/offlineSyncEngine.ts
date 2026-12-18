import type { DeptForm, DeptSettings } from '../types';
import type { FormEmailThread } from './formEmailInbox';

const OFFLINE_QUERY_QUEUE_KEY = 'deptos_offline_query_queue_v1';
const PUBLIC_FORM_CACHE_PREFIX = 'deptos_public_form_cache_v1_';
const PUBLIC_FORM_CACHE_INDEX_KEY = 'deptos_public_form_cache_index_v1';
const MAX_CACHED_PUBLIC_FORMS = 15;
const LAST_OFFLINE_BACKUP_KEY = 'deptos_last_offline_backup_v1';

export interface OfflineQueuedQuery {
  id: string;
  thread: FormEmailThread;
  queuedAt: string;
  attempts: number;
}

export interface CachedPublicFormSnapshot {
  form: DeptForm;
  branding?: Partial<DeptSettings>;
  cachedAt: string;
}

export interface OfflineReadinessSummary {
  isOnline: boolean;
  pendingCheckIns: number;
  pendingQueries: number;
  totalPending: number;
  lastOfflineBackupAt: string | null;
  statusLabel: string;
}

function safeStorageGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeStorageRemove(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Non-blocking
  }
}

export function loadOfflineQueryQueue(): OfflineQueuedQuery[] {
  const raw = safeStorageGet(OFFLINE_QUERY_QUEUE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineQueuedQuery =>
        Boolean(item && typeof item === 'object' && 'id' in item && 'thread' in item)
    );
  } catch {
    return [];
  }
}

export function saveOfflineQueryQueue(items: OfflineQueuedQuery[]): void {
  if (items.length === 0) {
    safeStorageRemove(OFFLINE_QUERY_QUEUE_KEY);
    return;
  }
  safeStorageSet(OFFLINE_QUERY_QUEUE_KEY, JSON.stringify(items.slice(-100)));
}

export function mergeOfflineQueryIntoQueue(
  existing: ReadonlyArray<OfflineQueuedQuery>,
  thread: FormEmailThread,
  nowIso = new Date().toISOString()
): OfflineQueuedQuery[] {
  const filtered = existing.filter((item) => item.id !== thread.id);
  return [
    ...filtered,
    {
      id: thread.id,
      thread,
      queuedAt: nowIso,
      attempts: 0,
    },
  ].slice(-100);
}

export function enqueueOfflineStudentQuery(thread: FormEmailThread): OfflineQueuedQuery[] {
  const current = loadOfflineQueryQueue();
  const next = mergeOfflineQueryIntoQueue(current, thread);
  saveOfflineQueryQueue(next);
  return next;
}

export function removeOfflineQueuedQueries(ids: ReadonlySet<string>): OfflineQueuedQuery[] {
  const current = loadOfflineQueryQueue();
  const next = current.filter((item) => !ids.has(item.id));
  saveOfflineQueryQueue(next);
  return next;
}

export function clearOfflineQueryQueue(): void {
  safeStorageRemove(OFFLINE_QUERY_QUEUE_KEY);
}

function getPublicFormCacheKey(formId: string): string {
  const clean = String(formId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${PUBLIC_FORM_CACHE_PREFIX}${clean}`;
}

export function cachePublicFormSnapshot(
  form: DeptForm,
  branding?: Partial<DeptSettings>
): void {
  if (!form?.id) return;
  const key = getPublicFormCacheKey(form.id);
  const snapshot: CachedPublicFormSnapshot = {
    form,
    branding,
    cachedAt: new Date().toISOString(),
  };
  safeStorageSet(key, JSON.stringify(snapshot));
  // Track LRU order and evict oldest entries so phone storage stays healthy
  try {
    const rawIdx = safeStorageGet(PUBLIC_FORM_CACHE_INDEX_KEY);
    const prev = rawIdx ? (JSON.parse(rawIdx) as unknown) : [];
    const list = Array.isArray(prev)
      ? prev.filter((k): k is string => typeof k === 'string' && k !== key)
      : [];
    list.push(key);
    while (list.length > MAX_CACHED_PUBLIC_FORMS) {
      const evicted = list.shift();
      if (evicted) safeStorageRemove(evicted);
    }
    safeStorageSet(PUBLIC_FORM_CACHE_INDEX_KEY, JSON.stringify(list));
  } catch {
    // Non-blocking LRU housekeeping
  }
}

export function readCachedPublicFormSnapshot(formId: string): CachedPublicFormSnapshot | null {
  if (!formId?.trim()) return null;
  const raw = safeStorageGet(getPublicFormCacheKey(formId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CachedPublicFormSnapshot>;
    if (parsed && parsed.form && typeof parsed.form.id === 'string') {
      return {
        form: parsed.form,
        branding: parsed.branding,
        cachedAt: typeof parsed.cachedAt === 'string' ? parsed.cachedAt : new Date().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function recordLastOfflineBackup(nowIso = new Date().toISOString()): string {
  safeStorageSet(LAST_OFFLINE_BACKUP_KEY, nowIso);
  return nowIso;
}

export function readLastOfflineBackup(): string | null {
  return safeStorageGet(LAST_OFFLINE_BACKUP_KEY);
}

export function computeOfflineReadiness(params: {
  isOnline: boolean;
  pendingCheckIns: number;
  pendingQueries: number;
  lastOfflineBackupAt: string | null;
}): OfflineReadinessSummary {
  const pendingCheckIns = Math.max(0, Math.floor(params.pendingCheckIns || 0));
  const pendingQueries = Math.max(0, Math.floor(params.pendingQueries || 0));
  const totalPending = pendingCheckIns + pendingQueries;

  let statusLabel: string;
  if (!params.isOnline) {
    statusLabel =
      totalPending > 0
        ? `Offline Mode · ${totalPending} item${totalPending === 1 ? '' : 's'} queued for sync`
        : 'Offline Mode · Local data ready';
  } else if (totalPending > 0) {
    statusLabel = `Online · ${totalPending} offline item${totalPending === 1 ? '' : 's'} pending sync`;
  } else {
    statusLabel = 'Online · Offline copy synced';
  }

  return {
    isOnline: params.isOnline,
    pendingCheckIns,
    pendingQueries,
    totalPending,
    lastOfflineBackupAt: params.lastOfflineBackupAt,
    statusLabel,
  };
}

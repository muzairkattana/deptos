/**
 * Firestore Quota Circuit Breaker, Write Deduplication & Delta Indexing Engine
 *
 * Prevents Firebase Firestore `resource-exhausted` (Quota exceeded) storms by:
 * 1. Detecting quota errors centrally and pausing background cloud writes/listeners
 *    for a cooldown window while local browser storage continues working uninterrupted.
 * 2. Deduplicating identical cloud writes via fast deterministic payload hashing
 *    so unchanged forms, branding configs, and profiles never re-bill 1 KiB/unit writes.
 * 3. Computing strictly the delta of newly added or modified records for Student Portal
 *    cloud indexing instead of re-writing every student record on login or edit.
 * 4. Scoping real-time listeners strictly to active operational admin views.
 */

import type { FormRecord, TabId } from '../types';

export const DEFAULT_QUOTA_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes
export const QUOTA_STORAGE_KEY = 'deptos_firestore_quota_guard_v1';

export interface QuotaGuardState {
  paused: boolean;
  pausedUntil: number;
  remainingMs: number;
  trippedAt: number;
  reason: string;
}

type QuotaGuardListener = (state: QuotaGuardState) => void;

const QUOTA_ERROR_PATTERN =
  /resource[-_\s]?exhausted|quota\s+exceeded|free\s+daily\s+(read|write|real-time)|maximum\s+backoff\s+delay|too\s+many\s+requests/i;

let inMemoryPausedUntil = 0;
let inMemoryTrippedAt = 0;
let inMemoryReason = '';

const listeners = new Set<QuotaGuardListener>();
const syncedPayloadHashes = new Map<string, string>();

function readPersistedQuotaRecord(): { pausedUntil: number; trippedAt: number; reason: string } | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(QUOTA_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      pausedUntil?: number;
      trippedAt?: number;
      reason?: string;
    };
    if (typeof parsed?.pausedUntil !== 'number') return null;
    return {
      pausedUntil: parsed.pausedUntil,
      trippedAt: typeof parsed.trippedAt === 'number' ? parsed.trippedAt : 0,
      reason: typeof parsed.reason === 'string' ? parsed.reason : '',
    };
  } catch {
    return null;
  }
}

function writePersistedQuotaRecord(
  record: { pausedUntil: number; trippedAt: number; reason: string } | null
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (!record) {
      window.localStorage.removeItem(QUOTA_STORAGE_KEY);
    } else {
      window.localStorage.setItem(QUOTA_STORAGE_KEY, JSON.stringify(record));
    }
  } catch {
    // Ignore restricted storage environments
  }
}

function notifyQuotaListeners(now = Date.now()): void {
  const snapshot = getQuotaGuardState(now);
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  }
}

/**
 * Returns true if an error object or message indicates Firebase Firestore
 * daily quota exhaustion (`resource-exhausted` / `Quota exceeded`).
 */
export function isFirestoreQuotaError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'string') {
    return QUOTA_ERROR_PATTERN.test(error);
  }
  if (typeof error === 'object') {
    const rec = error as { code?: unknown; message?: unknown; error?: unknown };
    if (typeof rec.code === 'string' && QUOTA_ERROR_PATTERN.test(rec.code)) {
      return true;
    }
    if (typeof rec.message === 'string' && QUOTA_ERROR_PATTERN.test(rec.message)) {
      return true;
    }
    if (typeof rec.error === 'string' && QUOTA_ERROR_PATTERN.test(rec.error)) {
      return true;
    }
  }
  return QUOTA_ERROR_PATTERN.test(String(error));
}

export function getQuotaGuardState(now = Date.now()): QuotaGuardState {
  let pausedUntil = inMemoryPausedUntil;
  let trippedAt = inMemoryTrippedAt;
  let reason = inMemoryReason;

  const persisted = readPersistedQuotaRecord();
  if (persisted && persisted.pausedUntil > pausedUntil) {
    pausedUntil = persisted.pausedUntil;
    trippedAt = persisted.trippedAt;
    reason = persisted.reason;
    inMemoryPausedUntil = pausedUntil;
    inMemoryTrippedAt = trippedAt;
    inMemoryReason = reason;
  }

  if (pausedUntil <= now) {
    if (inMemoryPausedUntil > 0) {
      inMemoryPausedUntil = 0;
      inMemoryTrippedAt = 0;
      inMemoryReason = '';
      writePersistedQuotaRecord(null);
    }
    return {
      paused: false,
      pausedUntil: 0,
      remainingMs: 0,
      trippedAt: 0,
      reason: '',
    };
  }

  return {
    paused: true,
    pausedUntil,
    remainingMs: Math.max(0, pausedUntil - now),
    trippedAt,
    reason:
      reason ||
      'Cloud sync paused because Firebase daily free-tier quota was reached. All changes continue saving locally.',
  };
}

export function isFirestoreQuotaPaused(now = Date.now()): boolean {
  return getQuotaGuardState(now).paused;
}

export function tripFirestoreQuotaGuard(
  error?: unknown,
  opts?: { cooldownMs?: number; now?: number }
): QuotaGuardState {
  const now = opts?.now ?? Date.now();
  const cooldownMs = Math.max(1000, opts?.cooldownMs ?? DEFAULT_QUOTA_COOLDOWN_MS);
  const nextUntil = Math.max(inMemoryPausedUntil, now + cooldownMs);
  const rawMsg =
    error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const cleanReason =
    rawMsg && /quota|resource-exhausted/i.test(rawMsg)
      ? 'Firebase daily free-tier quota reached (resets at midnight Pacific). Background cloud sync is paused while changes keep saving locally.'
      : 'Cloud sync temporarily paused to protect Firebase quota. Changes continue saving locally.';

  inMemoryPausedUntil = nextUntil;
  inMemoryTrippedAt = now;
  inMemoryReason = cleanReason;
  writePersistedQuotaRecord({
    pausedUntil: nextUntil,
    trippedAt: now,
    reason: cleanReason,
  });
  notifyQuotaListeners(now);
  return getQuotaGuardState(now);
}

export function clearFirestoreQuotaGuard(): QuotaGuardState {
  inMemoryPausedUntil = 0;
  inMemoryTrippedAt = 0;
  inMemoryReason = '';
  writePersistedQuotaRecord(null);
  notifyQuotaListeners();
  return getQuotaGuardState();
}

export function subscribeQuotaGuard(listener: QuotaGuardListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Deterministic fast hash for payload deduplication (skips serverTimestamp sentinels).
 */
function stableSerialize(value: unknown, depth = 0): string {
  if (depth > 8) return '"[depth]"';
  if (value === null || value === undefined) return 'null';
  const t = typeof value;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'number' || t === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item, depth + 1)).join(',')}]`;
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>;
    // Ignore Firestore FieldValue sentinels (e.g. serverTimestamp)
    if (typeof obj._methodName === 'string') {
      return `"__sentinel:${obj._methodName}"`;
    }
    const keys = Object.keys(obj)
      .filter((k) => k !== 'updatedAt' && k !== 'createdAt')
      .sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${stableSerialize(obj[k], depth + 1)}`)
      .join(',')}}`;
  }
  return '""';
}

export function computeFastPayloadHash(value: unknown): string {
  const serialized = stableSerialize(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < serialized.length; i++) {
    const c = serialized.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${serialized.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

export function shouldSkipDuplicateCloudWrite(key: string, payload: unknown): boolean {
  const prev = syncedPayloadHashes.get(key);
  if (!prev) return false;
  return prev === computeFastPayloadHash(payload);
}

export function markCloudWriteSynced(key: string, payload: unknown): void {
  // Keep hash map bounded so long sessions never accumulate unbounded memory
  if (syncedPayloadHashes.size > 2000 && !syncedPayloadHashes.has(key)) {
    const firstKey = syncedPayloadHashes.keys().next().value;
    if (typeof firstKey === 'string') syncedPayloadHashes.delete(firstKey);
  }
  syncedPayloadHashes.set(key, computeFastPayloadHash(payload));
}

export function clearCloudWriteCache(keyPrefix?: string): void {
  if (!keyPrefix) {
    syncedPayloadHashes.clear();
    return;
  }
  for (const key of Array.from(syncedPayloadHashes.keys())) {
    if (key.startsWith(keyPrefix)) {
      syncedPayloadHashes.delete(key);
    }
  }
}

/**
 * Computes a compact, deterministic fingerprint of all Student-Portal-visible
 * fields on a FormRecord so only newly created or genuinely edited records
 * trigger Student Portal cloud index writes.
 */
export function computeRecordIndexFingerprint(record: FormRecord): string {
  const data = record.data || {};
  const relevantData: Record<string, string> = {};
  const keys = Object.keys(data).sort();
  for (const k of keys) {
    relevantData[k] = String(data[k] ?? '');
  }
  return computeFastPayloadHash({
    id: record.id,
    formId: record.formId,
    status: record.status,
    submittedAt: record.submittedAt,
    verificationCode: record.verificationCode || '',
    certificateId: record.certificateId || '',
    certificateStatus: record.certificateStatus || '',
    certificateSentAt: record.certificateSentAt || '',
    payment: record.payment || null,
    data: relevantData,
  });
}

/**
 * Returns ONLY the records whose Student Portal fingerprint is new or changed
 * compared to `prevFingerprints`.
 *
 * When `seedOnly` is true (e.g. initial hydration from Firestore/IndexedDB),
 * populates `nextFingerprints` without scheduling any cloud writes.
 */
export function computeChangedRecordsDelta(
  records: ReadonlyArray<FormRecord>,
  prevFingerprints: ReadonlyMap<string, string>,
  opts?: { seedOnly?: boolean; maxDelta?: number }
): {
  changedRecords: FormRecord[];
  nextFingerprints: Map<string, string>;
} {
  const nextFingerprints = new Map<string, string>();
  const changedRecords: FormRecord[] = [];
  const maxDelta = opts?.maxDelta ?? 40;

  for (const rec of records) {
    const fp = computeRecordIndexFingerprint(rec);
    nextFingerprints.set(rec.id, fp);
    if (!opts?.seedOnly) {
      const prev = prevFingerprints.get(rec.id);
      if (prev !== fp && changedRecords.length < maxDelta) {
        changedRecords.push(rec);
      }
    }
  }
  return { changedRecords, nextFingerprints };
}

/**
 * Real-time Firestore onSnapshot listeners are kept active ONLY on operational
 * admin views that benefit from live cross-device streaming.
 */
const LIVE_SYNC_ADMIN_TABS = new Set<TabId>([
  'university',
  'home',
  'forms',
  'records',
  'attendance',
]);

export function isLiveAdminSyncTab(tab: TabId): boolean {
  return LIVE_SYNC_ADMIN_TABS.has(tab);
}

import test from 'node:test';
import assert from 'node:assert/strict';
import type { FormRecord } from '../types';
import {
  clearCloudWriteCache,
  clearFirestoreQuotaGuard,
  computeChangedRecordsDelta,
  computeFastPayloadHash,
  getQuotaGuardState,
  isFirestoreQuotaError,
  isFirestoreQuotaPaused,
  isLiveAdminSyncTab,
  markCloudWriteSynced,
  shouldSkipDuplicateCloudWrite,
  subscribeQuotaGuard,
  tripFirestoreQuotaGuard,
} from './firestoreQuotaGuard';

test('isFirestoreQuotaError detects resource-exhausted and quota exceeded errors accurately', () => {
  assert.equal(
    isFirestoreQuotaError(new Error('FirebaseError: [code=resource-exhausted]: Quota exceeded.')),
    true
  );
  assert.equal(isFirestoreQuotaError({ code: 'resource-exhausted', message: 'limit' }), true);
  assert.equal(
    isFirestoreQuotaError("Quota exceeded for quota metric 'Free daily write units per project'"),
    true
  );
  assert.equal(isFirestoreQuotaError('Using maximum backoff delay to prevent overloading'), false);
  assert.equal(isFirestoreQuotaError('429 Too Many Requests'), true);
  assert.equal(isFirestoreQuotaError(new Error('Missing or insufficient permissions')), false);
  assert.equal(isFirestoreQuotaError(null), false);
});

test('Quota circuit breaker trips with cooldown, notifies listeners, expires, and clears manually', () => {
  clearFirestoreQuotaGuard();
  let notifications = 0;
  const unsub = subscribeQuotaGuard(() => {
    notifications += 1;
  });

  const t0 = 1_700_000_000_000;
  assert.equal(isFirestoreQuotaPaused(t0), false);

  const tripped = tripFirestoreQuotaGuard(new Error('resource-exhausted: Quota exceeded'), {
    cooldownMs: 60_000,
    now: t0,
  });
  assert.equal(tripped.paused, true);
  assert.equal(tripped.pausedUntil, t0 + 60_000);
  assert.equal(isFirestoreQuotaPaused(t0 + 30_000), true);
  assert.equal(notifications, 1);

  // Automatically expires after cooldown
  assert.equal(isFirestoreQuotaPaused(t0 + 60_001), false);
  assert.equal(getQuotaGuardState(t0 + 60_001).paused, false);

  // Manual clear resumes immediately
  tripFirestoreQuotaGuard('Quota exceeded', { cooldownMs: 60_000, now: t0 + 70_000 });
  assert.equal(isFirestoreQuotaPaused(t0 + 70_005), true);
  const cleared = clearFirestoreQuotaGuard();
  assert.equal(cleared.paused, false);
  unsub();
});

test('Write deduplication skips identical payloads and allows genuinely changed payloads', () => {
  clearCloudWriteCache();
  const payloadA = { title: 'AI Summit', status: 'Active', fields: [{ id: 'f1', label: 'Name' }] };
  const payloadASameDifferentKeyOrder = {
    fields: [{ label: 'Name', id: 'f1' }],
    status: 'Active',
    title: 'AI Summit',
    updatedAt: 'ignored-timestamp-change',
  };
  const payloadB = { title: 'AI Summit', status: 'Closed', fields: [{ id: 'f1', label: 'Name' }] };

  assert.equal(shouldSkipDuplicateCloudWrite('form:f1', payloadA), false);
  markCloudWriteSynced('form:f1', payloadA);
  assert.equal(shouldSkipDuplicateCloudWrite('form:f1', payloadASameDifferentKeyOrder), true);
  assert.equal(shouldSkipDuplicateCloudWrite('form:f1', payloadB), false);
  assert.equal(
    computeFastPayloadHash(payloadA),
    computeFastPayloadHash(payloadASameDifferentKeyOrder)
  );
  assert.notEqual(computeFastPayloadHash(payloadA), computeFastPayloadHash(payloadB));
});

test('computeChangedRecordsDelta seeds silently on initial load and emits only edited/added records afterward', () => {
  const rec1: FormRecord = {
    id: 'rec-1',
    formId: 'form-1',
    submittedAt: '2026-12-09T10:00:00Z',
    status: 'Pending',
    syncState: 'Synced',
    data: { fullName: 'Ali', regNo: '23MDBCS101' },
  };
  const rec2: FormRecord = {
    id: 'rec-2',
    formId: 'form-1',
    submittedAt: '2026-12-09T10:05:00Z',
    status: 'Verified',
    syncState: 'Synced',
    data: { fullName: 'Sara', regNo: '23MDBCS102' },
  };

  // Initial hydration seeds fingerprints with ZERO writes
  const initial = computeChangedRecordsDelta([rec1, rec2], new Map(), { seedOnly: true });
  assert.equal(initial.changedRecords.length, 0);
  assert.equal(initial.nextFingerprints.size, 2);

  // No-op re-render emits ZERO changed records
  const noop = computeChangedRecordsDelta([rec1, rec2], initial.nextFingerprints);
  assert.equal(noop.changedRecords.length, 0);

  // Marking attendance on rec1 + adding rec3 emits ONLY rec1 and rec3 (skips untouched rec2!)
  const rec1Updated: FormRecord = {
    ...rec1,
    status: 'Verified',
    data: { ...rec1.data, __attendanceStatus: 'Present' },
  };
  const rec3: FormRecord = {
    id: 'rec-3',
    formId: 'form-1',
    submittedAt: '2026-12-09T10:10:00Z',
    status: 'Pending',
    syncState: 'Synced',
    data: { fullName: 'Bilal', regNo: '23MDBCS103' },
  };
  const delta = computeChangedRecordsDelta([rec1Updated, rec2, rec3], noop.nextFingerprints);
  assert.deepEqual(
    delta.changedRecords.map((r) => r.id),
    ['rec-1', 'rec-3']
  );
});

test('isLiveAdminSyncTab scopes real-time listeners to active operational admin views only', () => {
  assert.equal(isLiveAdminSyncTab('home'), true);
  assert.equal(isLiveAdminSyncTab('forms'), true);
  assert.equal(isLiveAdminSyncTab('records'), true);
  assert.equal(isLiveAdminSyncTab('attendance'), true);
  assert.equal(isLiveAdminSyncTab('university'), true);
  assert.equal(isLiveAdminSyncTab('tools'), false);
  assert.equal(isLiveAdminSyncTab('logs'), false);
  assert.equal(isLiveAdminSyncTab('settings'), false);
  assert.equal(isLiveAdminSyncTab('queries'), false);
});

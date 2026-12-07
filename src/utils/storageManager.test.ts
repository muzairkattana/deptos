import test from 'node:test';
import assert from 'node:assert/strict';
import { formatStorageBytes, inspectLocalStorageBuckets } from './storageManager';

test('formatStorageBytes formats bytes, KB, and MB cleanly', () => {
  assert.equal(formatStorageBytes(0), '0 B');
  assert.equal(formatStorageBytes(512), '512 B');
  assert.equal(formatStorageBytes(2048), '2.0 KB');
  assert.equal(formatStorageBytes(150 * 1024), '150 KB');
  assert.equal(formatStorageBytes(2.5 * 1024 * 1024), '2.50 MB');
});

test('inspectLocalStorageBuckets returns all 5 storage categories safely in headless Node', () => {
  const snap = inspectLocalStorageBuckets({
    emailThreadsCount: 12,
    activityLogsCount: 45,
    offlineQueueCount: 2,
  });

  assert.equal(snap.buckets.length, 5);
  assert.equal(snap.buckets.find((b) => b.id === 'email_inbox')?.itemCount, 12);
  assert.equal(snap.buckets.find((b) => b.id === 'activity_logs')?.itemCount, 45);
  assert.equal(snap.buckets.find((b) => b.id === 'offline_queue')?.itemCount, 2);
});

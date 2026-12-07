import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOfflineReadiness,
  mergeOfflineQueryIntoQueue,
  type OfflineQueuedQuery,
} from './offlineSyncEngine.ts';
import type { FormEmailThread } from './formEmailInbox.ts';

function sampleThread(id: string): FormEmailThread {
  return {
    id,
    formId: 'form-1',
    formTitle: 'Tech Summit',
    direction: 'inbound',
    source: 'query-portal',
    status: 'open',
    senderName: 'Ayesha',
    senderEmail: 'ayesha@uetmardan.edu.pk',
    recipientEmail: '23mdbcs468@uetmardan.edu.pk',
    subject: 'Query regarding Tech Summit',
    bodyText: 'When will certificates be issued?',
    replies: [],
    createdAt: '2026-04-01T08:00:00.000Z',
    updatedAt: '2026-04-01T08:00:00.000Z',
  };
}

test('mergeOfflineQueryIntoQueue deduplicates by thread ID and appends latest', () => {
  const initial: OfflineQueuedQuery[] = [
    {
      id: 'q-1',
      thread: sampleThread('q-1'),
      queuedAt: '2026-04-01T08:00:00.000Z',
      attempts: 1,
    },
  ];
  const updated = mergeOfflineQueryIntoQueue(initial, sampleThread('q-2'), '2026-04-01T08:05:00.000Z');
  assert.equal(updated.length, 2);
  assert.equal(updated[1].id, 'q-2');

  const deduped = mergeOfflineQueryIntoQueue(updated, sampleThread('q-1'), '2026-04-01T08:06:00.000Z');
  assert.equal(deduped.length, 2);
  assert.equal(deduped[1].id, 'q-1');
  assert.equal(deduped[1].queuedAt, '2026-04-01T08:06:00.000Z');
});

test('computeOfflineReadiness summarizes online and offline pending states accurately', () => {
  const offlineClean = computeOfflineReadiness({
    isOnline: false,
    pendingCheckIns: 0,
    pendingQueries: 0,
    lastOfflineBackupAt: '2026-04-01T09:00:00.000Z',
  });
  assert.equal(offlineClean.totalPending, 0);
  assert.match(offlineClean.statusLabel, /Offline Mode/i);

  const offlinePending = computeOfflineReadiness({
    isOnline: false,
    pendingCheckIns: 2,
    pendingQueries: 1,
    lastOfflineBackupAt: null,
  });
  assert.equal(offlinePending.totalPending, 3);
  assert.match(offlinePending.statusLabel, /3 items queued/i);

  const onlinePending = computeOfflineReadiness({
    isOnline: true,
    pendingCheckIns: 1,
    pendingQueries: 0,
    lastOfflineBackupAt: '2026-04-01T09:00:00.000Z',
  });
  assert.equal(onlinePending.totalPending, 1);
  assert.match(onlinePending.statusLabel, /1 offline item pending sync/i);
});

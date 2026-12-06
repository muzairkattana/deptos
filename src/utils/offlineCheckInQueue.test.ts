import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types';
import {
  applyQueuedCheckInsToRecords,
  enqueueOfflineCheckIn,
  flushOfflineCheckInQueue,
  type QueuedCheckInItem,
} from './offlineCheckInQueue';
import { getRecordSessionAttendance } from './attendanceSessions';

const FORM: DeptForm = {
  id: 'f-1',
  title: 'Tech Summit',
  description: '',
  category: 'Event',
  status: 'Active',
  deadline: '2026-12-20',
  venue: 'Main Hall',
  createdAt: '2026-12-01T00:00:00.000Z',
  fields: [{ id: 'fullName', label: 'Full Name', type: 'text', required: true }],
  announcements: { formal: '', friendly: '', urgent: '' },
  attendanceConfig: {
    enabled: true,
    eligibilityThresholdPct: 75,
    enforceThresholdForCertificate: true,
    sessions: [
      { id: 's1', label: 'Day 1', date: '2026-12-20', startTime: '09:00', endTime: '12:00', required: true },
      { id: 's2', label: 'Day 2', date: '2026-12-21', startTime: '09:00', endTime: '12:00', required: true },
    ],
  },
};

const RECORDS: FormRecord[] = [
  {
    id: 'r-1',
    formId: 'f-1',
    submittedAt: '2026-12-01T08:00:00.000Z',
    status: 'Verified',
    syncState: 'Synced',
    data: { fullName: 'Zara Mansoor', regNo: 'CS-101' },
  },
];

test('enqueueOfflineCheckIn deduplicates same (recordId, sessionId) while preserving separate sessions', () => {
  let queue: QueuedCheckInItem[] = [];
  queue = enqueueOfflineCheckIn(queue, {
    recordId: 'r-1',
    formId: 'f-1',
    sessionId: 's1',
    status: 'Present',
    method: 'qr',
    checkedInAt: '2026-12-20T09:01:00.000Z',
    participantName: 'Zara Mansoor',
    regNo: 'CS-101',
  });
  queue = enqueueOfflineCheckIn(queue, {
    recordId: 'r-1',
    formId: 'f-1',
    sessionId: 's1',
    status: 'Present',
    method: 'qr',
    checkedInAt: '2026-12-20T09:02:00.000Z',
    participantName: 'Zara Mansoor',
    regNo: 'CS-101',
  });
  queue = enqueueOfflineCheckIn(queue, {
    recordId: 'r-1',
    formId: 'f-1',
    sessionId: 's2',
    status: 'Present',
    method: 'manual',
    checkedInAt: '2026-12-21T09:05:00.000Z',
    participantName: 'Zara Mansoor',
    regNo: 'CS-101',
  });

  assert.equal(queue.length, 2);

  const merged = applyQueuedCheckInsToRecords(RECORDS, queue, [FORM]);
  assert.equal(merged[0].syncState, 'Sync Pending');
  assert.equal(getRecordSessionAttendance(merged[0], 's1').status, 'Present');
  assert.equal(getRecordSessionAttendance(merged[0], 's2').status, 'Present');
});

test('flushOfflineCheckInQueue removes synced items and retains failed items with incremented retry counter', async () => {
  let queue: QueuedCheckInItem[] = [];
  queue = enqueueOfflineCheckIn(queue, {
    recordId: 'r-1',
    formId: 'f-1',
    sessionId: 's1',
    status: 'Present',
    method: 'qr',
    checkedInAt: '2026-12-20T09:01:00.000Z',
    participantName: 'Zara Mansoor',
    regNo: 'CS-101',
  });
  queue = enqueueOfflineCheckIn(queue, {
    recordId: 'r-2',
    formId: 'f-1',
    sessionId: 's1',
    status: 'Present',
    method: 'qr',
    checkedInAt: '2026-12-20T09:03:00.000Z',
    participantName: 'Hamza Tariq',
    regNo: 'SE-102',
  });

  const result = await flushOfflineCheckInQueue(queue, async (item) => {
    if (item.recordId === 'r-2') {
      throw new Error('Temporary Firestore timeout');
    }
  });

  assert.equal(result.synced.length, 1);
  assert.equal(result.synced[0].recordId, 'r-1');
  assert.equal(result.remaining.length, 1);
  assert.equal(result.remaining[0].recordId, 'r-2');
  assert.equal(result.remaining[0].attempts, 1);
  assert.equal(result.remaining[0].lastError, 'Temporary Firestore timeout');
});

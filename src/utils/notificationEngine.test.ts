import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types';
import type { FormEmailThread } from './formEmailInbox';
import { buildWorkspaceNotifications } from './notificationEngine';

function makeForm(overrides: Partial<DeptForm> = {}): DeptForm {
  return {
    id: 'f1',
    title: 'AI Symposium 2026',
    category: 'Seminar',
    description: 'Annual symposium',
    venue: 'Hall A',
    deadline: '2026-12-30',
    status: 'Active',
    createdAt: '2026-12-01T00:00:00.000Z',
    announcements: { formal: '', friendly: '', urgent: '' },
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text', required: true },
      { id: 'regNo', label: 'Reg No', type: 'text', required: true },
      { id: 'email', label: 'Email', type: 'email', required: true },
    ],
    ...overrides,
  };
}

function makeRecord(overrides: Partial<FormRecord> = {}): FormRecord {
  return {
    id: 'r1',
    formId: 'f1',
    submittedAt: '2026-12-05T10:00:00.000Z',
    status: 'Verified',
    syncState: 'Synced',
    data: { fullName: 'Ayesha', regNo: 'CS-01', email: 'a@uetm.edu.pk' },
    ...overrides,
  };
}

function makeThread(overrides: Partial<FormEmailThread> = {}): FormEmailThread {
  return {
    id: 'fmail-in-1',
    formId: 'f1',
    formTitle: 'AI Symposium 2026',
    direction: 'inbound',
    source: 'query-portal',
    status: 'open',
    senderName: 'Uzair Khan',
    senderEmail: 'kmuzairkhan123@gmail.com',
    recipientEmail: '23mdbcs468@uetmardan.edu.pk',
    subject: 'Certificate issue',
    bodyText: 'When will certificates be issued for attendees?',
    replies: [],
    createdAt: '2026-12-06T09:00:00.000Z',
    updatedAt: '2026-12-06T09:00:00.000Z',
    ...overrides,
  };
}

test('buildWorkspaceNotifications prioritizes open student queries and pending records', () => {
  const items = buildWorkspaceNotifications({
    forms: [makeForm()],
    records: [makeRecord({ id: 'r1', status: 'Pending' })],
    emailThreads: [makeThread()],
    nowMs: Date.parse('2026-12-06T12:00:00.000Z'),
  });

  assert.equal(items.length, 2);
  assert.equal(items[0].category, 'query');
  assert.equal(items[0].target, 'query_inbox');
  assert.equal(items[0].read, false);
  assert.equal(items[1].category, 'submission');
  assert.equal(items[1].target, 'records_review');
});

test('buildWorkspaceNotifications respects read and dismissed state and detects sender warnings', () => {
  const items = buildWorkspaceNotifications({
    forms: [makeForm()],
    records: [],
    emailThreads: [makeThread({ id: 'q-1' }), makeThread({ id: 'q-2' })],
    readState: { readIds: ['query-q-1'], dismissedIds: ['query-q-2'] },
    senderWarning: 'Sender 23mdbcs468@uetmardan.edu.pk is not verified yet.',
    nowMs: Date.parse('2026-12-06T12:00:00.000Z'),
  });

  assert.equal(items.some((i) => i.id === 'query-q-2'), false);
  const unreadFirst = items[0];
  assert.equal(unreadFirst.id, 'mail-sender-unverified');
  assert.equal(unreadFirst.read, false);
  const readQuery = items.find((i) => i.id === 'query-q-1');
  assert.equal(readQuery?.read, true);

  // Account mismatch emits dedicated switch-account alert
  const mismatchItems = buildWorkspaceNotifications({
    forms: [makeForm()],
    records: [],
    emailThreads: [],
    senderWarning: 'Server BREVO_API_KEY is still connected to old Brevo account.',
    senderAccountMismatch: true,
    nowMs: Date.parse('2026-12-06T12:00:00.000Z'),
  });
  assert.equal(mismatchItems.length, 1);
  assert.equal(mismatchItems[0].id, 'mail-account-mismatch');
  assert.equal(mismatchItems[0].title, 'Brevo API key still linked to old account');
  assert.equal(mismatchItems[0].actionLabel, 'Switch Brevo Account');
});

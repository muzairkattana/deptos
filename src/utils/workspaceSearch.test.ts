import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHighlightSegments,
  extractRecordSummary,
  pushRecentSearch,
  runWorkspaceSearch,
  scoreSearchMatch,
  tokenizeSearchQuery,
} from './workspaceSearch';
import type {
  DepartmentPortalAccount,
  DeptContact,
  DeptForm,
  DeptNote,
  FormRecord,
} from '../types';

const sampleForms: DeptForm[] = [
  {
    id: 'form-1',
    title: 'Annual Software Engineering Symposium 2026',
    description: 'Registration for keynote sessions and project showcase.',
    category: 'Seminar',
    status: 'Active',
    deadline: '2026-05-20',
    venue: 'Main Auditorium',
    createdAt: '2026-04-01T08:00:00Z',
    fields: [],
    announcements: { formal: '', friendly: '', urgent: '' },
  },
  {
    id: 'form-2',
    title: 'Lab Safety & Equipment Clearance',
    description: 'Mandatory clearance for final year project labs.',
    category: 'Lab',
    status: 'Paused',
    deadline: '2026-06-10',
    venue: 'AI Lab Block B',
    createdAt: '2026-04-02T08:00:00Z',
    fields: [],
    announcements: { formal: '', friendly: '', urgent: '' },
  },
];

const sampleRecords: FormRecord[] = [
  {
    id: 'rec-1',
    formId: 'form-1',
    submittedAt: '2026-04-12T09:15:00Z',
    status: 'Verified',
    syncState: 'Synced',
    verificationCode: 'CSE-9021',
    data: {
      fullName: 'Ayesha Khan',
      regNo: '22-SE-041',
      email: 'ayesha.khan@uetm.edu.pk',
      phone: '+923001112233',
    },
  },
  {
    id: 'rec-2',
    formId: 'form-2',
    submittedAt: '2026-04-14T11:30:00Z',
    status: 'Pending',
    syncState: 'Local Only',
    data: {
      fullName: 'Bilal Ahmed',
      regNo: '22-SE-089',
      email: 'bilal@uetm.edu.pk',
    },
  },
];

const sampleContacts: DeptContact[] = [
  {
    id: 'cnt-1',
    name: 'Dr. Salman Qureshi',
    role: 'Department Coordinator',
    category: 'Faculty',
    whatsapp: '+923331234567',
    email: 'salman.qureshi@uetm.edu.pk',
  },
];

const sampleNotes: DeptNote[] = [
  {
    id: 'note-1',
    title: 'Auditorium Mic & Projector Checklist',
    content: 'Confirm wireless microphones and backup HDMI cable before keynote.',
    color: 'sky',
    pinned: true,
    checklist: [{ id: 'c1', text: 'Test podium laptop', done: false }],
    updatedAt: '2026-04-15T10:00:00Z',
  },
];

const sampleDepartments: DepartmentPortalAccount[] = [
  {
    id: 'dept-ee',
    workspaceId: 'ws-ee',
    departmentName: 'Electrical Engineering',
    shortCode: 'EE',
    refPrefix: 'EE',
    hodName: 'Dr. Kamran Shah',
    coordinatorName: 'Engr. Bilal',
    email: 'ee.portal@uetm.edu.pk',
    passwordHash: 'hash',
    passwordSalt: 'salt',
    credentialVersion: 1,
    active: true,
    allowCustomDepartmentLogo: true,
    createdAt: '2026-03-01T00:00:00Z',
    updatedAt: '2026-03-01T00:00:00Z',
  },
];

test('tokenizeSearchQuery splits and normalizes whitespace', () => {
  assert.deepEqual(tokenizeSearchQuery('  Ayesha   22-SE-041  '), ['ayesha', '22-se-041']);
  assert.deepEqual(tokenizeSearchQuery('   '), []);
});

test('scoreSearchMatch rewards exact and prefix primary matches over secondary', () => {
  const exact = scoreSearchMatch(['ayesha'], ['Ayesha'], ['Other']);
  const prefix = scoreSearchMatch(['aye'], ['Ayesha Khan'], ['Other']);
  const secondary = scoreSearchMatch(['keynote'], ['Symposium'], ['Registration for keynote']);
  const missing = scoreSearchMatch(['ayesha', 'nonexistent'], ['Ayesha Khan'], ['22-SE-041']);

  assert.ok(exact > prefix);
  assert.ok(prefix > secondary);
  assert.equal(missing, 0);
});

test('runWorkspaceSearch finds multi-token matches across forms, records, contacts, notes, and departments', () => {
  const recRes = runWorkspaceSearch({
    query: 'ayesha 041',
    scope: 'all',
    forms: sampleForms,
    records: sampleRecords,
    contacts: sampleContacts,
    notes: sampleNotes,
  });
  assert.equal(recRes.counts.records, 1);
  assert.equal(recRes.records[0].title, 'Ayesha Khan');
  assert.equal(recRes.records[0].formTitle, 'Annual Software Engineering Symposium 2026');

  const noteRes = runWorkspaceSearch({
    query: 'podium',
    scope: 'all',
    forms: sampleForms,
    records: sampleRecords,
    contacts: sampleContacts,
    notes: sampleNotes,
  });
  assert.equal(noteRes.counts.notes, 1);
  assert.equal(noteRes.notes[0].id, 'note-1');

  const deptRes = runWorkspaceSearch({
    query: 'electrical',
    scope: 'all',
    forms: sampleForms,
    records: sampleRecords,
    contacts: sampleContacts,
    notes: sampleNotes,
    departments: sampleDepartments,
    includeDepartments: true,
  });
  assert.equal(deptRes.counts.departments, 1);
  assert.equal(deptRes.departments[0].department.shortCode, 'EE');
});

test('runWorkspaceSearch respects scope filter while preserving total counts per category', () => {
  const res = runWorkspaceSearch({
    query: 'uetm.edu.pk',
    scope: 'contacts',
    forms: sampleForms,
    records: sampleRecords,
    contacts: sampleContacts,
    notes: sampleNotes,
  });

  assert.equal(res.counts.records, 2);
  assert.equal(res.counts.contacts, 1);
  assert.equal(res.records.length, 0);
  assert.equal(res.contacts.length, 1);
  assert.equal(res.flat.length, 1);
});

test('extractRecordSummary resolves name, regNo, email, and phone cleanly', () => {
  const summary = extractRecordSummary(sampleRecords[0]);
  assert.equal(summary.displayName, 'Ayesha Khan');
  assert.equal(summary.regNo, '22-SE-041');
  assert.equal(summary.email, 'ayesha.khan@uetm.edu.pk');
  assert.equal(summary.phone, '+923001112233');
});

test('buildHighlightSegments splits matched substrings case-insensitively', () => {
  const segments = buildHighlightSegments('Annual Software Symposium', ['soft', 'symp']);
  assert.deepEqual(segments, [
    { text: 'Annual ', matched: false },
    { text: 'Soft', matched: true },
    { text: 'ware ', matched: false },
    { text: 'Symp', matched: true },
    { text: 'osium', matched: false },
  ]);
});

test('pushRecentSearch deduplicates case-insensitively and enforces limit', () => {
  let list: string[] = [];
  list = pushRecentSearch(list, 'a'); // ignored (< 2 chars)
  assert.deepEqual(list, []);

  list = pushRecentSearch(list, 'Ayesha');
  list = pushRecentSearch(list, 'Symposium');
  list = pushRecentSearch(list, 'ayesha');
  assert.deepEqual(list, ['ayesha', 'Symposium']);

  const capped = pushRecentSearch(['q1', 'q2', 'q3', 'q4'], 'q5', 4);
  assert.deepEqual(capped, ['q5', 'q1', 'q2', 'q3']);
});

test('runWorkspaceSearch finds features, actions, and settings by title or keyword', () => {
  const sampleFeatures = [
    {
      id: 'feat-payment-manager',
      title: 'Payment Manager & Quick Pay',
      subtitle: 'Collect fees, mark students paid in 1 tap, and export payment sheet',
      category: 'Feature' as const,
      locationLabel: 'Records',
      keywords: ['payment', 'fee', 'paid', 'unpaid', 'refund', 'easypaisa', 'jazzcash'],
    },
    {
      id: 'feat-storage-logs',
      title: 'Storage, Clear Logs & Offline Cache',
      subtitle: 'Clear activity logs, email history, and save offline snapshot',
      category: 'Setting' as const,
      locationLabel: 'Settings',
      keywords: ['storage', 'clear logs', 'cache', 'offline', 'quota'],
    },
  ];

  const payRes = runWorkspaceSearch({
    query: 'easypaisa',
    scope: 'all',
    features: sampleFeatures,
    forms: sampleForms,
    records: sampleRecords,
    contacts: sampleContacts,
    notes: sampleNotes,
  });
  assert.equal(payRes.counts.features, 1);
  assert.equal(payRes.features[0].id, 'feat-payment-manager');

  const logRes = runWorkspaceSearch({
    query: 'clear logs',
    scope: 'features',
    features: sampleFeatures,
    forms: sampleForms,
    records: sampleRecords,
    contacts: sampleContacts,
    notes: sampleNotes,
  });
  assert.equal(logRes.counts.features, 1);
  assert.equal(logRes.features[0].id, 'feat-storage-logs');
  assert.equal(logRes.flat.length, 1);
});

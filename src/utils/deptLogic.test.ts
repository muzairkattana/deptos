import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildContactFromRecord,
  buildParticipantMailtoUrl,
  buildShareableFormUrl,
  buildVerificationMimeEmail,
  buildVerificationUrl,
  buildWhatsAppChatUrl,
  computeDepartmentStats,
  detectDuplicateRecords,
  extractRecordEmail,
  extractRecordPhone,
  filterAndSortRecords,
  findIncompleteRecords,
  formatAnnouncementPost,
  getRecordVerificationCode,
  normalizePhoneForWhatsApp,
  parseBackupJson,
  resolveSwipeTab,
  shouldShowMobileDock,
  validateRecordInput,
} from './deptLogic';
import { createDemoWorkspaceData } from '../data/seedData';

const demo = createDemoWorkspaceData();
const DEMO_FORMS = demo.forms;
const DEMO_RECORDS = demo.records;
const DEMO_CONTACTS = demo.contacts;
const DEMO_NOTES = demo.notes;
const DEMO_SETTINGS = demo.settings;

test('detectDuplicateRecords identifies duplicate Reg No submissions accurately', () => {
  const summitRecords = DEMO_RECORDS.filter((r) => r.formId === 'form-demo-ai-summit');
  const dupes = detectDuplicateRecords(summitRecords);
  assert.equal(dupes.length, 1);
  assert.equal(dupes[0].value, 'CS-2026-042');
  assert.deepEqual(dupes[0].recordIds, ['rec-demo-101', 'rec-demo-104']);
});

test('findIncompleteRecords flags rows with missing fields', () => {
  const form = DEMO_FORMS[0];
  const sampleWithMissing = [
    ...DEMO_RECORDS.filter((r) => r.formId === 'form-demo-ai-summit'),
    {
      id: 'rec-incomplete',
      formId: 'form-demo-ai-summit',
      submittedAt: '2026-11-24T12:00:00Z',
      status: 'Pending' as const,
      syncState: 'Local Only' as const,
      data: { fullName: 'Incomplete Participant', regNo: 'CS-2026-999' },
    },
  ];
  const issues = findIncompleteRecords(form, sampleWithMissing);
  assert.ok(issues.some((i) => i.recordId === 'rec-incomplete' && i.missingLabels.includes('Email Address')));
});

test('validateRecordInput enforces required fields and numeric checks without silent fallback', () => {
  const awardForm = DEMO_FORMS[1];
  const emptyErrors = validateRecordInput(awardForm, {});
  assert.ok(emptyErrors.fullName);
  assert.ok(emptyErrors.regNo);
  assert.ok(emptyErrors.cgpa);

  const badNumErrors = validateRecordInput(awardForm, {
    fullName: 'Ali Hassan',
    regNo: 'CS-2026-100',
    semester: '6th',
    cgpa: 'not-a-number',
    awardTrack: 'Academic Merit',
    email: 'ali.hassan@horizon-demo.edu',
  });
  assert.equal(Object.keys(badNumErrors).length, 1);
  assert.ok(badNumErrors.cgpa);

  const validErrors = validateRecordInput(awardForm, {
    fullName: 'Ali Hassan',
    regNo: 'CS-2026-100',
    semester: '6th',
    cgpa: '3.91',
    awardTrack: 'Academic Merit',
    email: 'ali.hassan@horizon-demo.edu',
  });
  assert.equal(Object.keys(validErrors).length, 0);
});

test('filterAndSortRecords filters by semester, status, search, and AI matched IDs', () => {
  const summitRecords = DEMO_RECORDS.filter((r) => r.formId === 'form-demo-ai-summit');
  const sixthPending = filterAndSortRecords(summitRecords, {
    search: '',
    semester: '6th',
    status: 'Pending',
    sortBy: 'name',
    sortDir: 'asc',
  });
  assert.equal(sixthPending.length, 1);
  assert.equal(sixthPending[0].data.fullName, 'Muhammad Abdul Rehman Bin Siddiqui');

  const aiFiltered = filterAndSortRecords(summitRecords, {
    search: '',
    semester: 'All',
    status: 'All',
    sortBy: 'submittedAt',
    sortDir: 'desc',
    aiMatchedIds: ['rec-demo-103'],
  });
  assert.equal(aiFiltered.length, 1);
  assert.equal(aiFiltered[0].id, 'rec-demo-103');
});

test('formatAnnouncementPost replaces FORM_URL placeholder and attaches map URL', () => {
  const form = { ...DEMO_FORMS[0], venueMapUrl: 'https://maps.google.com/?q=Innovation+Auditorium' };
  const post = formatAnnouncementPost(form, 'formal', DEMO_SETTINGS, 'https://org.test');
  assert.ok(post.includes(buildShareableFormUrl(form.id, 'https://org.test')));
  assert.ok(post.includes('https://maps.google.com/?q=Innovation+Auditorium'));
});

test('computeDepartmentStats computes accurate summary totals', () => {
  const stats = computeDepartmentStats(DEMO_FORMS, DEMO_RECORDS, DEMO_CONTACTS, DEMO_NOTES);
  assert.equal(stats.totalForms, DEMO_FORMS.length);
  assert.equal(stats.activeForms, 2);
  assert.equal(stats.totalRecords, DEMO_RECORDS.length);
  assert.equal(stats.duplicateGroups, 1);
  assert.ok(stats.pinnedNotes >= 1);
});

test('parseBackupJson rejects malformed backups and accepts valid backups', () => {
  assert.throws(() => parseBackupJson('{"bad": true}'));
  const valid = JSON.stringify({
    version: 2,
    exportedAt: '2026-11-25T00:00:00Z',
    forms: DEMO_FORMS,
    records: DEMO_RECORDS,
    contacts: DEMO_CONTACTS,
    notes: DEMO_NOTES,
    settings: DEMO_SETTINGS,
  });
  const parsed = parseBackupJson(valid);
  assert.equal(parsed.forms.length, DEMO_FORMS.length);
});

test('resolveSwipeTab switches pages on clear horizontal swipes and ignores vertical scroll', () => {
  assert.deepEqual(resolveSwipeTab('home', -90, 12), { nextTab: 'forms', direction: 1 });
  assert.deepEqual(resolveSwipeTab('forms', 95, -10), { nextTab: 'home', direction: -1 });
  assert.deepEqual(resolveSwipeTab('home', 120, 0), { nextTab: 'home', direction: 0 });
  assert.deepEqual(resolveSwipeTab('settings', -120, 0), { nextTab: 'settings', direction: 0 });
  assert.deepEqual(resolveSwipeTab('forms', -80, 90), { nextTab: 'forms', direction: 0 });
  assert.deepEqual(resolveSwipeTab('forms', -30, 0), { nextTab: 'forms', direction: 0 });
});

test('shouldShowMobileDock keeps bottom navigation bar permanently visible at all scroll positions', () => {
  assert.equal(shouldShowMobileDock(0, true), true);
  assert.equal(shouldShowMobileDock(18, true), true);
  assert.equal(shouldShowMobileDock(25, true), true);
  assert.equal(shouldShowMobileDock(260, true), true);
  assert.equal(shouldShowMobileDock(0, false), true);
});

test('getRecordVerificationCode, buildVerificationUrl, and extractRecordEmail behave deterministically', () => {
  const rec = DEMO_RECORDS[0];
  const code1 = getRecordVerificationCode(rec, DEMO_SETTINGS.refPrefix);
  const code2 = getRecordVerificationCode(rec, DEMO_SETTINGS.refPrefix);
  assert.equal(code1, code2);
  assert.ok(code1.startsWith('HIT-CI-2026-'));

  const url = buildVerificationUrl(rec.id, code1, 'https://org.test', 'ws-demo-horizon');
  assert.ok(url.includes(`verify=${encodeURIComponent(rec.id)}`));
  assert.ok(url.includes(`code=${encodeURIComponent(code1)}`));
  assert.ok(url.includes('org=ws-demo-horizon'));

  assert.equal(extractRecordEmail(rec), 'zara.mansoor@horizon-demo.edu');
});

test('buildVerificationMimeEmail constructs RFC 2822 multipart/mixed email with inline QR and PDF attachment', () => {
  const { mime, rawBase64Url } = buildVerificationMimeEmail({
    to: 'zara.mansoor@horizon-demo.edu',
    subject: 'Verification Pass — Applied AI Summit',
    participantName: 'Zara Mansoor',
    eventTitle: 'Annual Applied AI & Cloud Summit',
    venue: 'Main Innovation Auditorium',
    deadline: '2026-12-18',
    status: 'Verified',
    verificationCode: 'HIT-CI-2026-MO101-ABCD',
    verificationUrl: 'https://org.test/?verify=rec-demo-101&code=HIT-CI-2026-MO101-ABCD',
    departmentName: DEMO_SETTINGS.departmentName,
    universityName: DEMO_SETTINGS.universityName,
    coordinatorName: DEMO_SETTINGS.adminName,
    customNote: 'Bring your ID card to the registration desk.',
    fieldRows: [
      { label: 'Full Name', value: 'Zara Mansoor' },
      { label: 'Registration No', value: 'CS-2026-042' },
    ],
    qrPngBase64:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    pdfBase64: 'JVBERi0xLjQKJcOkw7zDtsOfCjIgMCBvYmo=',
    pdfFileName: 'zara_mansoor_verification_pass.pdf',
  });

  assert.ok(mime.includes('To: zara.mansoor@horizon-demo.edu'));
  assert.ok(mime.includes('Content-Type: multipart/mixed'));
  assert.ok(mime.includes('Content-ID: <verification-qr>'));
  assert.ok(mime.includes('Content-Type: application/pdf; name="zara_mansoor_verification_pass.pdf"'));
  assert.ok(mime.includes('HIT-CI-2026-MO101-ABCD'));
  assert.ok(!/[+/=]/.test(rawBase64Url), 'raw Gmail payload must be strict base64url');
});

test('normalizePhoneForWhatsApp and buildWhatsAppChatUrl format local and international numbers cleanly', () => {
  assert.equal(normalizePhoneForWhatsApp('0300-1234567'), '923001234567');
  assert.equal(normalizePhoneForWhatsApp('3001234567'), '923001234567');
  assert.equal(normalizePhoneForWhatsApp('+92 312 9876543'), '923129876543');
  assert.equal(normalizePhoneForWhatsApp('00923451112233'), '923451112233');
  assert.equal(normalizePhoneForWhatsApp('+1 (415) 555-0199'), '14155550199');
  assert.equal(normalizePhoneForWhatsApp('12345'), '');

  assert.equal(buildWhatsAppChatUrl('0300-1234567'), 'https://wa.me/923001234567');
  assert.equal(
    buildWhatsAppChatUrl('+92 300 1234567', 'Hello there'),
    'https://wa.me/923001234567?text=Hello%20there'
  );
  assert.equal(buildWhatsAppChatUrl('not-a-phone'), '');
});

test('buildParticipantMailtoUrl builds valid mailto links and rejects invalid addresses', () => {
  assert.equal(
    buildParticipantMailtoUrl('student@uetm.edu.pk'),
    'mailto:student%40uetm.edu.pk'
  );
  assert.equal(
    buildParticipantMailtoUrl('student@uetm.edu.pk', 'Workshop Update'),
    'mailto:student%40uetm.edu.pk?subject=Workshop%20Update'
  );
  assert.equal(buildParticipantMailtoUrl('invalid-email'), '');
});

test('extractRecordPhone and buildContactFromRecord extract participant details for Contacts & Share', () => {
  const form = {
    id: 'form-workshop',
    title: 'Robotics Workshop 2026',
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text' as const, required: true },
      { id: 'regNo', label: 'Registration No', type: 'text' as const, required: true },
      { id: 'whatsapp', label: 'WhatsApp Number', type: 'phone' as const, required: true },
      { id: 'email', label: 'Email Address', type: 'email' as const, required: true },
      { id: 'semester', label: 'Semester', type: 'text' as const, required: false },
    ],
  };

  const record = {
    id: 'rec-901',
    formId: 'form-workshop',
    submittedAt: '2026-11-29T10:00:00Z',
    status: 'Verified' as const,
    syncState: 'Synced' as const,
    data: {
      fullName: 'Bilal Ahmad',
      regNo: '2026123456',
      whatsapp: '0301-7654321',
      email: 'bilal.ahmad@uetm.edu.pk',
      semester: '5th',
    },
  };

  assert.equal(extractRecordPhone(record, form), '0301-7654321');

  const contact = buildContactFromRecord(record, form);
  assert.ok(contact);
  assert.equal(contact.id, 'cnt-part-923017654321');
  assert.equal(contact.name, 'Bilal Ahmad');
  assert.equal(contact.whatsapp, '0301-7654321');
  assert.equal(contact.email, 'bilal.ahmad@uetm.edu.pk');
  assert.equal(contact.category, 'Student Committee');
  assert.equal(contact.role, 'Participant · Robotics Workshop 2026');
  assert.equal(contact.semester, '5th');
});


import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  computeStudentPortalSummary,
  findStudentRegistrations,
  isPrivateStudentDisplayField,
  validateStudentLookupQuery,
} from './studentPortalEngine';
import { applyRecordSessionAttendance } from './attendanceSessions';
import { DEFAULT_SETTINGS } from '../data/seedData';

const SETTINGS: DeptSettings = {
  ...DEFAULT_SETTINGS,
  universityName: 'University of Engineering and Technology Mardan',
  departmentName: 'Computer Science',
  tagline: 'Excellence',
  adminName: 'Dr. Admin',
  refPrefix: 'UETM/2026',
  address: 'Mardan',
  accentColor: '#1B3B8C',
  logoDataUrl: '',
  autoDuplicateCheck: true,
  autoMatchThemeToLogo: true,
};

const FORM_MULTI: DeptForm = {
  id: 'form-ai-camp',
  title: '2-Day Applied AI Bootcamp',
  description: 'Hands-on training',
  category: 'Workshop',
  status: 'Active',
  deadline: '2026-12-20',
  venue: 'Main Auditorium',
  createdAt: '2026-12-01T08:00:00.000Z',
  fields: [
    { id: 'fullName', label: 'Full Name', type: 'text', required: true },
    { id: 'regNo', label: 'Registration No', type: 'text', required: true },
    { id: 'email', label: 'Email', type: 'email', required: true },
    { id: 'cnic', label: 'CNIC', type: 'text', required: false },
    { id: 'department', label: 'Department', type: 'text', required: true },
  ],
  announcements: { formal: '', friendly: '', urgent: '' },
  paymentConfig: { enabled: true, amount: 1000, currency: 'PKR', refundable: true },
  certificateConfig: {
    enabled: true,
    autoSendOnSubmit: false,
    templateDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    nameFieldId: 'fullName',
    regFieldId: 'regNo',
    emailFieldId: 'email',
    emailSubject: 'Certificate',
    emailBody: '',
    fields: [],
  },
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

const REC_AMINA: FormRecord = {
  id: 'rec-amina',
  formId: 'form-ai-camp',
  submittedAt: '2026-12-02T09:00:00.000Z',
  status: 'Verified',
  syncState: 'Synced',
  notes: 'CONFIDENTIAL ADMIN NOTE',
  payment: { status: 'Paid', amountPaid: 1000, paymentMethod: 'EasyPaisa', paymentReference: 'EP-551' },
  data: {
    fullName: 'Amina Tariq',
    regNo: '23MDBCS-101',
    email: 'amina@uetm.edu.pk',
    cnic: '16101-1111111-1',
    department: 'Computer Science',
  },
};

const REC_OTHER: FormRecord = {
  id: 'rec-other',
  formId: 'form-ai-camp',
  submittedAt: '2026-12-02T10:00:00.000Z',
  status: 'Verified',
  syncState: 'Synced',
  data: {
    fullName: 'Usman Ali',
    regNo: '23MDBCS-999',
    email: 'usman@uetm.edu.pk',
    department: 'Software Engineering',
  },
};

test('validateStudentLookupQuery blocks overly broad queries to protect student privacy', () => {
  assert.equal(validateStudentLookupQuery('').valid, false);
  assert.equal(validateStudentLookupQuery('ab').valid, false);
  assert.equal(validateStudentLookupQuery('bad@email').valid, false);
  assert.equal(validateStudentLookupQuery('23MDBCS101').valid, true);
  assert.equal(validateStudentLookupQuery('amina@uetm.edu.pk').valid, true);
});

test('findStudentRegistrations matches strictly exact student, strips admin notes, and enforces attendance threshold on certificates', () => {
  // Only 1 of 2 sessions attended (50% < 75% threshold) -> certificate download blocked
  const rec50Pct = applyRecordSessionAttendance(
    REC_AMINA,
    's1',
    'Present',
    'qr',
    '2026-12-20T09:10:00.000Z',
    ['s1', 's2']
  );

  const items50 = findStudentRegistrations({
    query: '23mdbcs101', // normalized spacing/dash/case
    sources: [
      {
        workspaceId: 'ws-cs',
        portalLabel: 'Computer Science',
        settings: SETTINGS,
        forms: [FORM_MULTI],
        records: [rec50Pct, REC_OTHER],
      },
    ],
  });

  assert.equal(items50.length, 1);
  assert.equal(items50[0].studentName, 'Amina Tariq');
  assert.equal(items50[0].record.notes, undefined); // Admin note stripped!
  assert.equal(items50[0].attendance.attendancePct, 50);
  assert.equal(items50[0].certificate.canDownload, false);
  assert.match(items50[0].certificate.blockedReason || '', /Requires 75% attendance/i);

  // Now attend Day 2 as well -> 100% >= 75% -> certificate unlocked!
  const rec100Pct = applyRecordSessionAttendance(
    rec50Pct,
    's2',
    'Present',
    'qr',
    '2026-12-21T09:05:00.000Z',
    ['s1', 's2']
  );

  const items100 = findStudentRegistrations({
    query: 'amina@uetm.edu.pk',
    sources: [
      {
        workspaceId: 'ws-cs',
        portalLabel: 'Computer Science',
        settings: SETTINGS,
        forms: [FORM_MULTI],
        records: [rec100Pct, REC_OTHER],
      },
    ],
  });

  assert.equal(items100.length, 1);
  assert.equal(items100[0].certificate.canDownload, true);
  assert.equal(items100[0].payment.status, 'Paid');

  const summary = computeStudentPortalSummary(items100);
  assert.ok(summary);
  assert.equal(summary!.certificatesReadyCount, 1);
  assert.equal(summary!.overallAttendancePct, 100);
  assert.equal(summary!.feesPaidCount, 1);
});

test('findStudentRegistrations matches custom Form Builder field IDs and cross-workspace forms while blocking CNIC lookups', () => {
  const customForm: DeptForm = {
    id: 'form-custom-welcome',
    title: 'Welcome Seminar Registration',
    description: 'Annual welcome event',
    category: 'Seminar',
    status: 'Active',
    deadline: '2026-12-30',
    venue: 'CS Hall',
    createdAt: '2026-12-01T08:00:00.000Z',
    fields: [
      { id: 'f_101', label: 'Participant Name', type: 'text', required: true },
      { id: 'f_102', label: 'CMS / University ID', type: 'text', required: true },
      { id: 'f_103', label: 'Personal Email Address', type: 'email', required: true },
      { id: 'f_104', label: 'CNIC Number', type: 'text', required: false },
    ],
    announcements: { formal: '', friendly: '', urgent: '' },
  };

  const customRec: FormRecord = {
    id: 'rec-uzair-1',
    formId: 'form-custom-welcome',
    submittedAt: '2026-12-05T10:00:00.000Z',
    status: 'Verified',
    syncState: 'Synced',
    data: {
      f_101: 'Uzair Khan',
      f_102: '23MDBCS-468',
      f_103: 'kmuzairkhan123@gmail.com',
      f_104: '16101-9876543-1',
    },
  };

  // Deliberately put the form in workspace A and the record in workspace B to test cross-workspace form resolution!
  const sources = [
    {
      workspaceId: 'ws-central',
      portalLabel: 'University Central',
      settings: SETTINGS,
      forms: [customForm],
      records: [],
    },
    {
      workspaceId: 'ws-cs',
      portalLabel: 'Department of Computer Science',
      settings: SETTINGS,
      forms: [],
      records: [customRec],
    },
  ];

  const byEmail = findStudentRegistrations({
    query: 'kmuzairkhan123@gmail.com',
    sources,
  });
  assert.equal(byEmail.length, 1);
  assert.equal(byEmail[0].formTitle, 'Welcome Seminar Registration');
  assert.equal(byEmail[0].studentName, 'Uzair Khan');
  assert.equal(byEmail[0].regNo, '23MDBCS-468');

  const byRegNo = findStudentRegistrations({
    query: '23mdbcs468',
    sources,
  });
  assert.equal(byRegNo.length, 1);
  assert.equal(byRegNo[0].email, 'kmuzairkhan123@gmail.com');

  // Searching by CNIC must NEVER match (privacy protection)
  const byCnic = findStudentRegistrations({
    query: '16101-9876543-1',
    sources,
  });
  assert.equal(byCnic.length, 0);
});

test('findStudentRegistrations matches slash/dot regNos, university email local-part IDs, and normalized phone numbers while blocking 13-digit CNICs', () => {
  const rec: FormRecord = {
    id: 'rec-uetm-468',
    formId: 'form--4lvjx-welcome',
    submittedAt: '2026-12-07T10:00:00.000Z',
    status: 'Verified',
    syncState: 'Synced',
    verificationCode: 'UOEAT/2026-AB12CD',
    data: {
      fullName: 'Muhammad Uzair',
      regNo: '', // Deliberately blank to test email local-part ID fallback
      email: '23mdbcs468@uetmardan.edu.pk',
      whatsapp: '+92 343 3885835',
      field_mxc0rcf3_mf5: '1610112345671', // Raw 13-digit CNIC without dashes
    },
  };

  const recSlash: FormRecord = {
    id: 'rec-uetm-slash',
    formId: 'form--4lvjx-welcome',
    submittedAt: '2026-12-07T11:00:00.000Z',
    status: 'Pending',
    syncState: 'Synced',
    data: {
      fullName: 'Uzair Kattana',
      regNo: '23/MDBCS/999',
      email: 'uzairkattana@gmail.com',
    },
  };

  const form: DeptForm = {
    id: 'form--4lvjx-welcome',
    title: 'General Event & Program Registration',
    description: '',
    category: 'General',
    status: 'Active',
    deadline: '2026-12-30',
    venue: 'CS Hall',
    createdAt: '2026-12-01T08:00:00.000Z',
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text', required: true },
      { id: 'regNo', label: 'ID / Roll No', type: 'text', required: false },
      { id: 'email', label: 'Email Address', type: 'email', required: true },
      { id: 'whatsapp', label: 'Phone / WhatsApp', type: 'phone', required: false },
      { id: 'field_mxc0rcf3_mf5', label: 'CNIC NUMBER', type: 'number', required: false },
    ],
    announcements: { formal: '', friendly: '', urgent: '' },
  };

  const sources = [
    {
      workspaceId: 'ws-primary',
      portalLabel: 'Department of Computer Science',
      settings: SETTINGS,
      forms: [form],
      records: [rec, recSlash],
    },
  ];

  // Searching "23mdbcs468" matches university email local-part 23mdbcs468@uetmardan.edu.pk
  assert.equal(findStudentRegistrations({ query: '23mdbcs468', sources }).length, 1);
  // Searching local phone "0343-3885835" matches "+92 343 3885835"
  assert.equal(findStudentRegistrations({ query: '0343-3885835', sources }).length, 1);
  // Searching compact pass code without slash matches "UOEAT/2026-AB12CD"
  assert.equal(findStudentRegistrations({ query: 'uoeat2026ab12cd', sources }).length, 1);
  // Searching "23mdbcs999" matches slash-formatted "23/MDBCS/999"
  assert.equal(findStudentRegistrations({ query: '23mdbcs999', sources }).length, 1);
  // Raw 13-digit CNIC must NEVER match
  assert.equal(findStudentRegistrations({ query: '1610112345671', sources }).length, 0);
  // Searching by international phone with leading '+' matches
  assert.equal(findStudentRegistrations({ query: '+92 343 3885835', sources }).length, 1);
  // Searching by student name MUST be rejected and return zero records
  assert.equal(validateStudentLookupQuery('Ayesha Khan').valid, false);
  assert.equal(validateStudentLookupQuery('Muhammad Uzair').valid, false);
  assert.equal(findStudentRegistrations({ query: 'Muhammad Uzair', sources }).length, 0);
  assert.equal(findStudentRegistrations({ query: 'Uzair Kattana', sources }).length, 0);
});

test('Student Portal preserves exact saved +92 or 03 phone number and matches 03, +923, 923, +92 03, and 00923 bidirectionally', async () => {
  const {
    buildCloudEntryFromPortalItem,
    hydratePortalItemFromCloudEntry,
    matchesCloudEntryQuery,
  } = await import('./studentPortalCache');

  const form: DeptForm = {
    id: 'form-phone-test',
    title: 'Department Seminar',
    description: '',
    category: 'Seminar',
    status: 'Active',
    deadline: '2026-12-30',
    venue: 'Hall A',
    createdAt: '2026-12-01T08:00:00.000Z',
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text', required: true },
      { id: 'regNo', label: 'Registration No', type: 'text', required: false },
      { id: 'f_wa', label: 'WhatsApp / Mobile Number', type: 'phone', required: true },
    ],
    announcements: { formal: '', friendly: '', urgent: '' },
  };

  const recPlus92: FormRecord = {
    id: 'rec-plus92',
    formId: 'form-phone-test',
    submittedAt: '2026-12-08T10:00:00.000Z',
    status: 'Verified',
    syncState: 'Synced',
    data: {
      fullName: 'Muhammad Uzair',
      regNo: '23MDBCS468',
      f_wa: '+92 343 3885835',
    },
  };

  const recZero3: FormRecord = {
    id: 'rec-zero3',
    formId: 'form-phone-test',
    submittedAt: '2026-12-08T11:00:00.000Z',
    status: 'Verified',
    syncState: 'Synced',
    data: {
      fullName: 'Hina Shah',
      regNo: '23MDBCS512',
      f_wa: '03004112290',
    },
  };

  const sources = [
    {
      workspaceId: 'ws-primary',
      portalLabel: 'Computer Science',
      settings: SETTINGS,
      forms: [form],
      records: [recPlus92, recZero3],
    },
  ];

  // Saved with +92 (skipping 0): must match ALL 03 / +923 / 923 / +92 03 / 00923 / 3 variants
  for (const q of [
    '03433885835',
    '0343-3885835',
    '+923433885835',
    '+92 343 3885835',
    '923433885835',
    '+92 0343 3885835',
    '00923433885835',
    '3433885835',
  ]) {
    const res = findStudentRegistrations({ query: q, sources });
    assert.equal(res.length, 1, `Expected 1 match for query "${q}"`);
    assert.equal(res[0].phone, '+92 343 3885835', `Expected exact saved +92 phone for "${q}"`);
    assert.equal(computeStudentPortalSummary(res)?.phone, '+92 343 3885835');
  }

  // Saved with 03: must match +923 / +92 3 / 923 / 03 variants and display exact 03004112290
  for (const q of ['+923004112290', '+92 300 4112290', '923004112290', '0300-4112290']) {
    const res = findStudentRegistrations({ query: q, sources });
    assert.equal(res.length, 1, `Expected 1 match for query "${q}"`);
    assert.equal(res[0].phone, '03004112290');
    assert.equal(computeStudentPortalSummary(res)?.phone, '03004112290');
  }

  // Cloud index round-trip preserves exact saved phone and matches both 03 and +923
  const baseItem = findStudentRegistrations({ query: '03433885835', sources })[0];
  const cloudEntry = buildCloudEntryFromPortalItem(baseItem);
  assert.equal(cloudEntry.phone, '+92 343 3885835');
  assert.equal(matchesCloudEntryQuery(cloudEntry, '03433885835'), true);
  assert.equal(matchesCloudEntryQuery(cloudEntry, '+923433885835'), true);
  assert.equal(matchesCloudEntryQuery(cloudEntry, '923433885835'), true);
  const hydrated = hydratePortalItemFromCloudEntry({ entry: cloudEntry, liveBranding: SETTINGS });
  assert.equal(hydrated.phone, '+92 343 3885835');
});

test('isPrivateStudentDisplayField hides personal phone, email, CNIC, and address while keeping public academic details visible', () => {
  // Private fields MUST be hidden from student-facing lookup results & public verification passes
  assert.equal(
    isPrivateStudentDisplayField({ id: 'email', label: 'Email Address', type: 'email' }, 'muzairk468@gmail.com'),
    true
  );
  assert.equal(
    isPrivateStudentDisplayField({ id: 'phone', label: 'Phone / WhatsApp', type: 'phone' }, '+923433885835'),
    true
  );
  assert.equal(
    isPrivateStudentDisplayField({ id: 'f_custom_1', label: 'Contact Number', type: 'text' }, '03433885835'),
    true
  );
  assert.equal(
    isPrivateStudentDisplayField({ id: 'f_custom_2', label: 'Personal Details', type: 'text' }, 'student@uetmardan.edu.pk'),
    true
  );
  assert.equal(
    isPrivateStudentDisplayField({ id: 'f_custom_3', label: 'CNIC Number', type: 'text' }, '16101-1234567-1'),
    true
  );
  assert.equal(
    isPrivateStudentDisplayField({ id: 'f_custom_4', label: 'Home Address', type: 'text' }, 'Charsadda Road, Mardan'),
    true
  );

  // Public academic/event fields MUST remain visible
  assert.equal(
    isPrivateStudentDisplayField({ id: 'fullName', label: 'Full Name', type: 'text' }, 'Muhammad Uzair'),
    false
  );
  assert.equal(
    isPrivateStudentDisplayField({ id: 'regNo', label: 'Registration No', type: 'text' }, '23mdbcs468'),
    false
  );
  assert.equal(
    isPrivateStudentDisplayField({ id: 'department', label: 'Department', type: 'text' }, 'Computer Science'),
    false
  );
  assert.equal(
    isPrivateStudentDisplayField({ id: 'semester', label: 'Semester', type: 'text' }, '7th'),
    false
  );
});



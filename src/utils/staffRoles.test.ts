import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord, StaffAccount } from '../types';
import {
  ATTENDANCE_AT_KEY,
  ATTENDANCE_METHOD_KEY,
  ATTENDANCE_STATUS_KEY,
  getRecordAttendance,
} from './attendanceEngine';
import {
  authenticateStaffLocally,
  canRoleAccessTab,
  canStaffAccessForm,
  computeStaffAccessDocId,
  createStaffAuditLogEntry,
  filterStaffAuditLogs,
  formatSessionDuration,
  generateStaffPortalKey,
  getAllowedTabsForStaffRole,
  hashStaffPasscode,
  mergeAuditLogs,
  normalizeStaffUsername,
  projectMinimalAttendanceStudent,
  sanitizeRecordForAttendanceRole,
  verifyStaffPasscode,
} from './staffRoles';

const SAMPLE_FORM: DeptForm = {
  id: 'form-symposium',
  title: 'Annual Tech Symposium 2026',
  description: 'CS Department registration',
  category: 'Event',
  status: 'Active',
  deadline: '2026-12-30',
  venue: 'Main Auditorium',
  createdAt: '2026-12-01T08:00:00.000Z',
  fields: [
    { id: 'f_name', label: 'Full Name', type: 'text', required: true },
    { id: 'f_reg', label: 'Registration No', type: 'text', required: true },
    { id: 'f_sem', label: 'Semester', type: 'dropdown', required: true, options: ['5th', '7th'] },
    { id: 'f_dept', label: 'Department', type: 'text', required: true },
    { id: 'f_email', label: 'Email Address', type: 'email', required: true },
    { id: 'f_phone', label: 'WhatsApp Number', type: 'phone', required: true },
    { id: 'f_fee', label: 'Fee Amount Paid', type: 'number', required: false },
  ],
  announcements: { formal: '', friendly: '', urgent: '' },
};

const SAMPLE_RECORD: FormRecord = {
  id: 'rec-101',
  formId: 'form-symposium',
  submittedAt: '2026-12-01T09:00:00.000Z',
  status: 'Verified',
  syncState: 'Synced',
  verificationCode: 'CS-2026-0101',
  notes: 'Private admin note about fee waiver',
  payment: {
    status: 'Paid',
    amountPaid: 1500,
    paymentMethod: 'EasyPaisa',
    paymentReference: 'EP-99881',
  },
  attachments: [
    {
      id: 'att-1',
      name: 'receipt.png',
      dataUrl: 'data:image/png;base64,AAA',
      kind: 'screenshot',
      uploadedAt: '2026-12-01T09:00:00.000Z',
    },
  ],
  data: {
    f_name: 'Muhammad Uzair',
    f_reg: '23MDBCS462',
    f_sem: '7th Semester',
    f_dept: 'Computer Science',
    f_email: 'uzair@student.uetm.edu.pk',
    f_phone: '+92 343 3885835',
    f_fee: '1500',
    [ATTENDANCE_STATUS_KEY]: 'Present',
    [ATTENDANCE_METHOD_KEY]: 'qr',
    [ATTENDANCE_AT_KEY]: '2026-12-01T10:15:00.000Z',
  },
};

test('projectMinimalAttendanceStudent returns ONLY Name, RegNo, Semester, Department and strips private fields', () => {
  const minimal = projectMinimalAttendanceStudent(SAMPLE_RECORD, SAMPLE_FORM, 'Fallback Dept', 'CS');
  assert.equal(minimal.name, 'Muhammad Uzair');
  assert.equal(minimal.regNo, '23MDBCS462');
  assert.equal(minimal.semester, '7th Semester');
  assert.equal(minimal.department, 'Computer Science');
  assert.equal(minimal.attendanceStatus, 'Present');
  assert.equal(minimal.attendanceMethod, 'qr');

  const serialized = JSON.stringify(minimal);
  assert.equal(serialized.includes('uzair@student.uetm.edu.pk'), false);
  assert.equal(serialized.includes('3885835'), false);
  assert.equal(serialized.includes('EP-99881'), false);
  assert.equal(serialized.includes('waiver'), false);
});

test('projectMinimalAttendanceStudent rejects CNIC or numeric IDs inside department fields and falls back cleanly', () => {
  // Case 1: CNIC in department field, but roll no carries CS code -> rejects CNIC and infers Computer Science
  const cnicWithCsReg: FormRecord = {
    ...SAMPLE_RECORD,
    id: 'rec-cnic-dept-cs',
    data: {
      ...SAMPLE_RECORD.data,
      f_dept: '16101-9876543-1',
    },
  };
  const inferred = projectMinimalAttendanceStudent(
    cnicWithCsReg,
    SAMPLE_FORM,
    'Fallback Department',
    'CS'
  );
  assert.equal(inferred.department, 'Computer Science');
  assert.equal(JSON.stringify(inferred).includes('16101-9876543-1'), false);

  // Case 2: CNIC in department field and generic numeric regNo -> rejects CNIC and uses fallback department
  const cnicGenericReg: FormRecord = {
    ...SAMPLE_RECORD,
    id: 'rec-cnic-dept-generic',
    data: {
      ...SAMPLE_RECORD.data,
      f_reg: 'REG-2026-9901',
      f_dept: '16101-9876543-1',
    },
  };
  const minimal = projectMinimalAttendanceStudent(
    cnicGenericReg,
    SAMPLE_FORM,
    'Fallback Department',
    'CS'
  );
  assert.equal(minimal.department, 'Fallback Department');
  assert.equal(JSON.stringify(minimal).includes('16101-9876543-1'), false);
});

test('sanitizeRecordForAttendanceRole strips email, phone, payment, notes, and attachments', () => {
  const stripped = sanitizeRecordForAttendanceRole(SAMPLE_RECORD, SAMPLE_FORM, 'CS Dept', 'CS');
  assert.equal(stripped.payment, undefined);
  assert.equal(stripped.notes, undefined);
  assert.equal(stripped.attachments, undefined);
  assert.equal(stripped.data.fullName, 'Muhammad Uzair');
  assert.equal(stripped.data.regNo, '23MDBCS462');
  assert.equal(getRecordAttendance(stripped).status, 'Present');
  assert.equal(getRecordAttendance(stripped).method, 'qr');
  assert.equal(stripped.data.semester, '7th Semester');
  assert.equal(stripped.data.department, 'Computer Science');
  assert.equal(stripped.data.f_email, undefined);
  assert.equal(stripped.data.f_phone, undefined);
});

test('role permission matrix strictly restricts tabs per staff role', () => {
  assert.deepEqual(getAllowedTabsForStaffRole('attendance_officer'), ['attendance']);
  assert.equal(canRoleAccessTab('attendance_officer', 'attendance'), true);
  assert.equal(canRoleAccessTab('attendance_officer', 'records'), false);
  assert.equal(canRoleAccessTab('attendance_officer', 'forms'), false);
  assert.equal(canRoleAccessTab('attendance_officer', 'settings'), false);

  assert.deepEqual(getAllowedTabsForStaffRole('form_creator'), ['forms']);
  assert.equal(canRoleAccessTab('form_creator', 'forms'), true);
  assert.equal(canRoleAccessTab('form_creator', 'records'), false);
  assert.equal(canRoleAccessTab('form_creator', 'attendance'), false);

  assert.deepEqual(getAllowedTabsForStaffRole('event_coordinator'), ['attendance', 'forms']);
  assert.equal(canRoleAccessTab('event_coordinator', 'attendance'), true);
  assert.equal(canRoleAccessTab('event_coordinator', 'forms'), true);
  assert.equal(canRoleAccessTab('event_coordinator', 'records'), false);
  assert.equal(canRoleAccessTab('event_coordinator', 'settings'), false);

  assert.equal(canStaffAccessForm([], 'any-form'), true);
  assert.equal(canStaffAccessForm(['form-1'], 'form-1'), true);
  assert.equal(canStaffAccessForm(['form-1'], 'form-2'), false);
});

test('passcode hashing and local staff authentication verify valid passcodes and reject invalid or paused accounts', async () => {
  const { passcodeHash, passcodeSalt } = await hashStaffPasscode('8492');
  assert.notEqual(passcodeHash, '8492');
  assert.equal(await verifyStaffPasscode('8492', passcodeSalt, passcodeHash), true);
  assert.equal(await verifyStaffPasscode('0000', passcodeSalt, passcodeHash), false);

  const accounts: StaffAccount[] = [
    {
      id: 'staff-1',
      name: 'Ali Khan',
      username: normalizeStaffUsername(' Gate.Ali '),
      role: 'attendance_officer',
      passcodeHash,
      passcodeSalt,
      assignedFormIds: [],
      active: true,
      createdAt: '2026-12-01T08:00:00.000Z',
    },
    {
      id: 'staff-2',
      name: 'Paused User',
      username: 'paused_user',
      role: 'form_creator',
      passcodeHash,
      passcodeSalt,
      assignedFormIds: [],
      active: false,
      createdAt: '2026-12-01T08:00:00.000Z',
    },
  ];

  const ok = await authenticateStaffLocally(accounts, 'gate.ali', '8492');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.account.id, 'staff-1');
  }

  const wrongPin = await authenticateStaffLocally(accounts, 'gate.ali', '9999');
  assert.equal(wrongPin.ok, false);

  const paused = await authenticateStaffLocally(accounts, 'paused_user', '8492');
  assert.equal(paused.ok, false);
});

test('audit log formatting, merging, and filtering work accurately', () => {
  assert.equal(
    formatSessionDuration('2026-12-01T10:00:00.000Z', '2026-12-01T10:12:30.000Z'),
    '12m 30s'
  );
  assert.equal(
    formatSessionDuration('2026-12-01T10:00:00.000Z', '2026-12-01T11:05:00.000Z'),
    '1h 5m'
  );

  const e1 = createStaffAuditLogEntry({
    actorId: 'staff-1',
    actorName: 'Ali Khan',
    actorUsername: 'gate.ali',
    actorRole: 'attendance_officer',
    portal: 'Attendance Check-In Portal',
    action: 'attendance_mark',
    summary: 'Marked Muhammad Uzair (23MDBCS462) Present via QR',
    targetId: 'rec-101',
    targetName: 'Muhammad Uzair',
    timestamp: '2026-12-01T10:05:00.000Z',
  });
  const e2 = createStaffAuditLogEntry({
    actorId: 'staff-2',
    actorName: 'Sara Ahmad',
    actorUsername: 'form.sara',
    actorRole: 'form_creator',
    portal: 'Form Creator Portal',
    action: 'form_create',
    summary: 'Created form "AI Workshop 2026"',
    targetId: 'form-ai',
    targetName: 'AI Workshop 2026',
    timestamp: '2026-12-01T10:10:00.000Z',
  });

  const e2ServerCopy = {
    ...e2,
    id: 'audit-server-copy-999',
    timestamp: '2026-12-01T10:10:00.800Z',
  };

  const merged = mergeAuditLogs([e1, e2], [e1, e2ServerCopy]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].action, 'form_create'); // newest first

  const onlyAttendance = filterStaffAuditLogs(merged, { action: 'attendance_mark' });
  assert.equal(onlyAttendance.length, 1);
  assert.equal(onlyAttendance[0].actorUsername, 'gate.ali');

  const searchWorkshop = filterStaffAuditLogs(merged, { search: 'workshop' });
  assert.equal(searchWorkshop.length, 1);
  assert.equal(searchWorkshop[0].actorRole, 'form_creator');
});

test('computeStaffAccessDocId normalizes leading @, case, and whitespace into deterministic Firestore-safe IDs', async () => {
  const id1 = await computeStaffAccessDocId('gate.ali');
  const id2 = await computeStaffAccessDocId('  @Gate.ALI  ');
  const id3 = await computeStaffAccessDocId('form.sara');

  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
  assert.match(id1, /^staffacc_[a-f0-9]{40}$/);
  assert.match(id1, /^[a-zA-Z0-9_-]+$/);

  const portalKey1 = generateStaffPortalKey();
  const portalKey2 = generateStaffPortalKey();
  assert.notEqual(portalKey1, portalKey2);
  assert.match(portalKey1, /^staffptl_[a-f0-9]{32}$/);
});


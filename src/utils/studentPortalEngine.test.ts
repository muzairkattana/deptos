import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import {
  computeStudentPortalSummary,
  findStudentRegistrations,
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


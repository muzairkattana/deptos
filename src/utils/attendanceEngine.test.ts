import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyRecordAttendance,
  ATTENDANCE_AT_KEY,
  ATTENDANCE_METHOD_KEY,
  ATTENDANCE_STATUS_KEY,
  buildAttendanceCsv,
  computeAttendanceStats,
  evaluateAttendanceQrScan,
  extractParticipantRegNo,
  filterAttendanceRecords,
  getRecordAttendance,
  sortFormsForAttendance,
} from './attendanceEngine';
import { createDemoWorkspaceData } from '../data/seedData';
import { buildVerificationUrl, getRecordVerificationCode } from './deptLogic';

const demo = createDemoWorkspaceData();
const DEMO_FORMS = demo.forms;
const DEMO_RECORDS = demo.records;
const REF_PREFIX = demo.settings.refPrefix;

test('getRecordAttendance defaults to Absent and applyRecordAttendance toggles Present/Absent cleanly', () => {
  const rec = DEMO_RECORDS[0];
  assert.deepEqual(getRecordAttendance(rec), {
    status: 'Absent',
    checkedInAt: undefined,
    method: undefined,
  });

  const ts = '2026-11-29T18:00:00.000Z';
  const marked = applyRecordAttendance(rec, 'Present', 'qr', ts);
  assert.equal(marked.data[ATTENDANCE_STATUS_KEY], 'Present');
  assert.equal(marked.data[ATTENDANCE_AT_KEY], ts);
  assert.equal(marked.data[ATTENDANCE_METHOD_KEY], 'qr');
  assert.deepEqual(getRecordAttendance(marked), {
    status: 'Present',
    checkedInAt: ts,
    method: 'qr',
  });

  const cleared = applyRecordAttendance(marked, 'Absent', 'manual');
  assert.equal(cleared.data[ATTENDANCE_STATUS_KEY], 'Absent');
  assert.equal(cleared.data[ATTENDANCE_AT_KEY], undefined);
  assert.equal(cleared.data[ATTENDANCE_METHOD_KEY], undefined);
  assert.equal(getRecordAttendance(cleared).status, 'Absent');
});

test('computeAttendanceStats calculates total, present, absent, and percentage accurately', () => {
  const summitRecords = DEMO_RECORDS.filter((r) => r.formId === 'form-demo-ai-summit');
  assert.deepEqual(computeAttendanceStats(summitRecords), {
    total: summitRecords.length,
    present: 0,
    absent: summitRecords.length,
    rate: 0,
  });

  const updated = summitRecords.map((r, i) =>
    i < 2 ? applyRecordAttendance(r, 'Present', 'manual', '2026-11-29T18:05:00.000Z') : r
  );
  const stats = computeAttendanceStats(updated);
  assert.equal(stats.total, summitRecords.length);
  assert.equal(stats.present, 2);
  assert.equal(stats.absent, summitRecords.length - 2);
  assert.equal(stats.rate, Math.round((2 / summitRecords.length) * 100));
});

test('evaluateAttendanceQrScan marks Present, enforces 2.5s cooldown, detects duplicates, wrong-form, and invalid badges', () => {
  const activeFormId = 'form-demo-ai-summit';
  const targetRec = DEMO_RECORDS.find((r) => r.formId === activeFormId)!;
  const code = getRecordVerificationCode(targetRec, REF_PREFIX);
  const qrUrl = buildVerificationUrl(targetRec.id, code, 'https://org.test');
  const lastScans = new Map<string, number>();

  // 1. Fresh valid QR scan -> checked-in
  const first = evaluateAttendanceQrScan({
    rawText: qrUrl,
    activeFormId,
    forms: DEMO_FORMS,
    allRecords: DEMO_RECORDS,
    refPrefix: REF_PREFIX,
    lastScans,
    nowMs: 10_000,
    cooldownMs: 2500,
  });
  assert.equal(first.kind, 'checked-in');
  assert.equal(first.participantName, 'Zara Mansoor');
  assert.ok(first.updatedRecord);
  assert.equal(getRecordAttendance(first.updatedRecord!).status, 'Present');
  assert.equal(getRecordAttendance(first.updatedRecord!).method, 'qr');

  const recordsAfterCheckIn = DEMO_RECORDS.map((r) =>
    r.id === first.updatedRecord!.id ? first.updatedRecord! : r
  );

  // 2. Immediate rescan within 2500ms -> cooldown (no duplicate noise)
  const duringCooldown = evaluateAttendanceQrScan({
    rawText: qrUrl,
    activeFormId,
    forms: DEMO_FORMS,
    allRecords: recordsAfterCheckIn,
    refPrefix: REF_PREFIX,
    lastScans,
    nowMs: 11_200,
    cooldownMs: 2500,
  });
  assert.equal(duringCooldown.kind, 'cooldown');

  // 3. Rescan after cooldown expires -> already-present
  const afterCooldown = evaluateAttendanceQrScan({
    rawText: qrUrl,
    activeFormId,
    forms: DEMO_FORMS,
    allRecords: recordsAfterCheckIn,
    refPrefix: REF_PREFIX,
    lastScans,
    nowMs: 13_000,
    cooldownMs: 2500,
  });
  assert.equal(afterCooldown.kind, 'already-present');
  assert.equal(afterCooldown.participantName, 'Zara Mansoor');

  // 4. Badge from another form -> wrong-form
  const otherFormRec = DEMO_RECORDS.find((r) => r.formId !== activeFormId)!;
  const otherCode = getRecordVerificationCode(otherFormRec, REF_PREFIX);
  const wrongForm = evaluateAttendanceQrScan({
    rawText: otherCode,
    activeFormId,
    forms: DEMO_FORMS,
    allRecords: recordsAfterCheckIn,
    refPrefix: REF_PREFIX,
    lastScans,
    nowMs: 15_000,
    cooldownMs: 2500,
  });
  assert.equal(wrongForm.kind, 'wrong-form');
  assert.ok(wrongForm.otherFormTitle);

  // 5. Completely invalid badge -> invalid, then cooldown if held in front of camera
  const invalidFirst = evaluateAttendanceQrScan({
    rawText: 'FAKE-BADGE-999999',
    activeFormId,
    forms: DEMO_FORMS,
    allRecords: recordsAfterCheckIn,
    refPrefix: REF_PREFIX,
    lastScans,
    nowMs: 16_000,
    cooldownMs: 2500,
  });
  assert.equal(invalidFirst.kind, 'invalid');

  const invalidCooldown = evaluateAttendanceQrScan({
    rawText: 'FAKE-BADGE-999999',
    activeFormId,
    forms: DEMO_FORMS,
    allRecords: recordsAfterCheckIn,
    refPrefix: REF_PREFIX,
    lastScans,
    nowMs: 17_000,
    cooldownMs: 2500,
  });
  assert.equal(invalidCooldown.kind, 'cooldown');
});

test('filterAttendanceRecords and sortFormsForAttendance filter/order cleanly', () => {
  const activeForm = DEMO_FORMS[0];
  const summitRecords = DEMO_RECORDS.filter((r) => r.formId === activeForm.id);
  const updated = summitRecords.map((r, i) =>
    i === 0 ? applyRecordAttendance(r, 'Present', 'qr', '2026-11-29T18:00:00.000Z') : r
  );

  const presentOnly = filterAttendanceRecords(updated, activeForm, {
    search: '',
    filter: 'present',
    refPrefix: REF_PREFIX,
  });
  assert.equal(presentOnly.length, 1);
  assert.equal(presentOnly[0].id, updated[0].id);

  const absentTargetName = updated[1].data.fullName.split(' ')[0];
  const absentSearch = filterAttendanceRecords(updated, activeForm, {
    search: absentTargetName,
    filter: 'absent',
    refPrefix: REF_PREFIX,
  });
  assert.ok(absentSearch.length >= 1);
  assert.ok(absentSearch.some((r) => r.id === updated[1].id));

  const googleForm = { ...DEMO_FORMS[1], googleFormUrl: 'https://docs.google.com/forms/d/abc/viewform' };
  const sorted = sortFormsForAttendance([DEMO_FORMS[0], googleForm]);
  assert.equal(sorted[0].id, googleForm.id);
});

test('buildAttendanceCsv outputs proper headers and attendance statuses', () => {
  const activeForm = DEMO_FORMS[0];
  const rec = applyRecordAttendance(
    DEMO_RECORDS.find((r) => r.formId === activeForm.id)!,
    'Present',
    'qr',
    '2026-11-29T18:30:00.000Z'
  );
  const csv = buildAttendanceCsv(activeForm, [rec], REF_PREFIX);
  assert.ok(csv.includes('Participant Name,Registration No,Email'));
  assert.ok(csv.includes('Zara Mansoor'));
  assert.ok(csv.includes('Present,QR Scan'));
});

test('extractParticipantRegNo ignores CNIC fields and 13-digit CNIC values to protect student privacy', () => {
  const formWithCnic = {
    ...DEMO_FORMS[0],
    fields: [
      { id: 'f_name', label: 'Full Name', type: 'text' as const, required: true },
      { id: 'f_cnic', label: 'CNIC / National ID', type: 'text' as const, required: true },
      { id: 'f_reg', label: 'Registration No', type: 'text' as const, required: false },
    ],
  };

  const recordWithOnlyCnic = {
    ...DEMO_RECORDS[0],
    data: {
      f_name: 'Bilal Ahmad',
      f_cnic: '16101-1234567-1',
    },
  };
  assert.equal(extractParticipantRegNo(recordWithOnlyCnic, formWithCnic), '');

  const recordWithCnicInRegField = {
    ...DEMO_RECORDS[0],
    data: {
      f_name: 'Bilal Ahmad',
      f_cnic: '16101-1234567-1',
      f_reg: '16101-1234567-1',
    },
  };
  assert.equal(extractParticipantRegNo(recordWithCnicInRegField, formWithCnic), '');

  const recordWithValidReg = {
    ...DEMO_RECORDS[0],
    data: {
      f_name: 'Bilal Ahmad',
      f_cnic: '16101-1234567-1',
      f_reg: '23MDBCS462',
    },
  };
  assert.equal(extractParticipantRegNo(recordWithValidReg, formWithCnic), '23MDBCS462');
});

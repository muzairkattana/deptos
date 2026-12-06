import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types';
import {
  applyRecordSessionAttendance,
  ATTENDANCE_SESSIONS_KEY,
  buildMultiSessionAttendanceCsv,
  computeMultiSessionStats,
  createMultiDayTemplateSessions,
  evaluateParticipantEligibility,
  getRecordSessionAttendance,
} from './attendanceSessions';
import { getRecordAttendance } from './attendanceEngine';

const BASE_FORM: DeptForm = {
  id: 'form-bootcamp',
  title: '3-Day AI & Cloud Bootcamp',
  description: 'Multi-day training',
  category: 'Workshop',
  status: 'Active',
  deadline: '2026-12-10',
  venue: 'Main Auditorium',
  createdAt: '2026-12-01T08:00:00.000Z',
  fields: [
    { id: 'fullName', label: 'Full Name', type: 'text', required: true },
    { id: 'regNo', label: 'Registration No', type: 'text', required: true },
    { id: 'email', label: 'Email', type: 'email', required: true },
  ],
  announcements: { formal: '', friendly: '', urgent: '' },
  attendanceConfig: {
    enabled: true,
    eligibilityThresholdPct: 75,
    enforceThresholdForCertificate: true,
    sessions: [
      { id: 'd1-am', label: 'Day 1 · Morning', date: '2026-12-10', startTime: '09:00', endTime: '12:00', required: true },
      { id: 'd1-pm', label: 'Day 1 · Afternoon', date: '2026-12-10', startTime: '14:00', endTime: '17:00', required: true },
      { id: 'd2-am', label: 'Day 2 · Morning', date: '2026-12-11', startTime: '09:00', endTime: '12:00', required: true },
      { id: 'd2-pm', label: 'Day 2 · Afternoon', date: '2026-12-11', startTime: '14:00', endTime: '17:00', required: true },
    ],
  },
};

const BASE_RECORD: FormRecord = {
  id: 'rec-1',
  formId: 'form-bootcamp',
  submittedAt: '2026-12-01T10:00:00.000Z',
  status: 'Verified',
  syncState: 'Synced',
  data: {
    fullName: 'Amina Tariq',
    regNo: '23MDBCS101',
    email: 'amina@uetm.edu.pk',
  },
};

test('applyRecordSessionAttendance stores per-session check-ins inside a single key and computes eligibility thresholds accurately', () => {
  let rec = BASE_RECORD;
  const allIds = BASE_FORM.attendanceConfig!.sessions.map((s) => s.id);

  // Initially 0/4 -> 0%, needs 3 sessions for 75%
  const initial = evaluateParticipantEligibility(rec, BASE_FORM);
  assert.equal(initial.attendedCount, 0);
  assert.equal(initial.totalSessions, 4);
  assert.equal(initial.attendancePct, 0);
  assert.equal(initial.eligible, false);
  assert.equal(initial.remainingNeeded, 3);

  // Check in Day 1 AM & Day 1 PM -> 2/4 = 50% (still below 75%)
  rec = applyRecordSessionAttendance(rec, 'd1-am', 'Present', 'qr', '2026-12-10T09:05:00.000Z', allIds);
  rec = applyRecordSessionAttendance(rec, 'd1-pm', 'Present', 'manual', '2026-12-10T14:10:00.000Z', allIds);
  assert.ok(rec.data[ATTENDANCE_SESSIONS_KEY]);
  assert.equal(getRecordSessionAttendance(rec, 'd1-am').status, 'Present');
  assert.equal(getRecordSessionAttendance(rec, 'd1-am').method, 'qr');
  assert.equal(getRecordSessionAttendance(rec, 'd2-am').status, 'Absent');
  assert.equal(getRecordAttendance(rec).status, 'Present'); // legacy key synced

  const mid = evaluateParticipantEligibility(rec, BASE_FORM);
  assert.equal(mid.attendedCount, 2);
  assert.equal(mid.attendancePct, 50);
  assert.equal(mid.eligible, false);
  assert.equal(mid.remainingNeeded, 1);

  // Check in Day 2 AM -> 3/4 = 75% (now Eligible!)
  rec = applyRecordSessionAttendance(rec, 'd2-am', 'Present', 'qr', '2026-12-11T09:02:00.000Z', allIds);
  const eligible = evaluateParticipantEligibility(rec, BASE_FORM);
  assert.equal(eligible.attendedCount, 3);
  assert.equal(eligible.attendancePct, 75);
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.remainingNeeded, 0);

  // Unmarking all sessions resets legacy status to Absent
  rec = applyRecordSessionAttendance(rec, 'd1-am', 'Absent', 'manual', undefined, allIds);
  rec = applyRecordSessionAttendance(rec, 'd1-pm', 'Absent', 'manual', undefined, allIds);
  rec = applyRecordSessionAttendance(rec, 'd2-am', 'Absent', 'manual', undefined, allIds);
  assert.equal(getRecordAttendance(rec).status, 'Absent');
});

test('createMultiDayTemplateSessions generates multi-day morning/afternoon slots with sequential dates', () => {
  const sessions = createMultiDayTemplateSessions({
    days: 3,
    slotsPerDay: 2,
    startDate: '2026-12-15',
    venue: 'Seminar Hall B',
  });
  assert.equal(sessions.length, 6);
  assert.equal(sessions[0].date, '2026-12-15');
  assert.equal(sessions[0].startTime, '09:00');
  assert.equal(sessions[1].date, '2026-12-15');
  assert.equal(sessions[1].startTime, '14:00');
  assert.equal(sessions[4].date, '2026-12-17');
  assert.equal(sessions[5].venue, 'Seminar Hall B');
});

test('computeMultiSessionStats and buildMultiSessionAttendanceCsv aggregate multi-day rosters accurately', () => {
  const allIds = BASE_FORM.attendanceConfig!.sessions.map((s) => s.id);
  let r1 = BASE_RECORD;
  r1 = applyRecordSessionAttendance(r1, 'd1-am', 'Present', 'qr', '2026-12-10T09:05:00.000Z', allIds);
  r1 = applyRecordSessionAttendance(r1, 'd1-pm', 'Present', 'qr', '2026-12-10T14:05:00.000Z', allIds);
  r1 = applyRecordSessionAttendance(r1, 'd2-am', 'Present', 'qr', '2026-12-11T09:05:00.000Z', allIds);

  const r2: FormRecord = {
    ...BASE_RECORD,
    id: 'rec-2',
    data: { fullName: 'Bilal Khan', regNo: '23MDBCS102', email: 'bilal@uetm.edu.pk' },
  };

  const stats = computeMultiSessionStats([r1, r2], BASE_FORM);
  assert.equal(stats.totalParticipants, 2);
  assert.equal(stats.eligibleCount, 1);
  assert.equal(stats.belowThresholdCount, 1);
  assert.equal(stats.sessionStats[0].present, 1);
  assert.equal(stats.sessionStats[0].rate, 50);

  const csv = buildMultiSessionAttendanceCsv(BASE_FORM, [r1, r2], 'UETM/2026');
  assert.ok(csv.includes('Day 1 · Morning (2026-12-10 09:00-12:00)'));
  assert.ok(csv.includes('3/4'));
  assert.ok(csv.includes('Eligible'));
  assert.ok(csv.includes('Needs 3 more'));
});

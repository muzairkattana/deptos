import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types';
import {
  buildExecutiveDigestCsv,
  computeUniversityExecutiveDigest,
} from './universityExecutiveDigest';
import { applyRecordAttendance } from './attendanceEngine';

function makeForm(overrides: Partial<DeptForm> & { id: string; title: string }): DeptForm {
  return {
    description: '',
    category: 'Seminar',
    status: 'Active',
    deadline: '2026-12-20',
    venue: 'Main Auditorium',
    createdAt: '2026-12-01T08:00:00.000Z',
    fields: [{ id: 'fullName', label: 'Full Name', type: 'text', required: true }],
    announcements: { formal: '', friendly: '', urgent: '' },
    ...overrides,
  };
}

function makeRecord(overrides: Partial<FormRecord> & { id: string; formId: string }): FormRecord {
  return {
    submittedAt: '2026-12-05T09:00:00.000Z',
    status: 'Verified',
    syncState: 'Synced',
    data: { fullName: 'Student' },
    ...overrides,
  };
}

test('computeUniversityExecutiveDigest detects venue double-bookings across departments and aggregates KPIs', () => {
  const csForm = makeForm({
    id: 'f-cs',
    title: 'AI Symposium',
    deadline: '2026-12-20',
    venue: 'Main Auditorium',
    paymentConfig: { enabled: true, amount: 500, currency: 'PKR', refundable: false },
    attendanceConfig: {
      enabled: true,
      eligibilityThresholdPct: 75,
      enforceThresholdForCertificate: true,
      sessions: [
        { id: 's1', label: 'Morning Keynote', date: '2026-12-20', startTime: '09:00', endTime: '12:00', required: true },
      ],
    },
  });

  const eeForm = makeForm({
    id: 'f-ee',
    title: 'Power Systems Expo',
    deadline: '2026-12-20',
    venue: 'Main Auditorium',
    attendanceConfig: {
      enabled: true,
      eligibilityThresholdPct: 75,
      enforceThresholdForCertificate: true,
      sessions: [
        { id: 's2', label: 'Opening Session', date: '2026-12-20', startTime: '10:30', endTime: '13:00', required: true },
      ],
    },
  });

  const csRec = applyRecordAttendance(
    makeRecord({
      id: 'r-cs-1',
      formId: 'f-cs',
      payment: { status: 'Paid', amountPaid: 500 },
      certificateStatus: 'Sent',
    }),
    'Present',
    'qr',
    '2026-12-20T09:05:00.000Z'
  );
  const eeRec = makeRecord({ id: 'r-ee-1', formId: 'f-ee', status: 'Pending' });

  const digest = computeUniversityExecutiveDigest([
    {
      portalId: 'dept-cs',
      workspaceId: 'ws-cs',
      departmentName: 'Computer Science',
      shortCode: 'CS',
      isCentralPortal: false,
      forms: [csForm],
      records: [csRec],
    },
    {
      portalId: 'dept-ee',
      workspaceId: 'ws-ee',
      departmentName: 'Electrical Engineering',
      shortCode: 'EE',
      isCentralPortal: false,
      forms: [eeForm],
      records: [eeRec],
    },
  ]);

  assert.equal(digest.totals.totalPortals, 2);
  assert.equal(digest.totals.totalForms, 2);
  assert.equal(digest.totals.totalRegistrations, 2);
  assert.equal(digest.totals.verifiedRegistrations, 1);
  assert.equal(digest.totals.totalPresentCheckIns, 1);
  assert.equal(digest.totals.totalFeeCollected, 500);
  assert.equal(digest.totals.totalCertificatesIssued, 1);
  assert.equal(digest.totals.highConflictCount, 1);
  assert.equal(digest.conflicts[0].kind, 'venue_overlap');
  assert.equal(digest.conflicts[0].severity, 'high');
  assert.ok(digest.timeline.every((ev) => ev.hasConflict));

  const csv = buildExecutiveDigestCsv(digest);
  assert.ok(csv.includes('Computer Science'));
  assert.ok(csv.includes('500'));
});

test('computeUniversityExecutiveDigest does NOT flag venue conflict when same venue is booked at non-overlapping times', () => {
  const f1 = makeForm({
    id: 'f-am',
    title: 'Morning Workshop',
    venue: 'Seminar Hall A',
    attendanceConfig: {
      enabled: true,
      eligibilityThresholdPct: 75,
      enforceThresholdForCertificate: true,
      sessions: [
        { id: 'am', label: 'Morning', date: '2026-12-22', startTime: '09:00', endTime: '11:30', required: true },
      ],
    },
  });
  const f2 = makeForm({
    id: 'f-pm',
    title: 'Afternoon Colloquium',
    venue: 'Seminar Hall A',
    attendanceConfig: {
      enabled: true,
      eligibilityThresholdPct: 75,
      enforceThresholdForCertificate: true,
      sessions: [
        { id: 'pm', label: 'Afternoon', date: '2026-12-22', startTime: '14:00', endTime: '16:30', required: true },
      ],
    },
  });

  const digest = computeUniversityExecutiveDigest([
    {
      portalId: 'dept-cs',
      workspaceId: 'ws-cs',
      departmentName: 'Computer Science',
      shortCode: 'CS',
      isCentralPortal: false,
      forms: [f1],
      records: [],
    },
    {
      portalId: 'dept-se',
      workspaceId: 'ws-se',
      departmentName: 'Software Engineering',
      shortCode: 'SE',
      isCentralPortal: false,
      forms: [f2],
      records: [],
    },
  ]);

  assert.equal(digest.totals.highConflictCount, 0);
  // Same-day cross-department coordination notice (medium) still surfaces cleanly
  assert.equal(digest.conflicts.length, 1);
  assert.equal(digest.conflicts[0].kind, 'same_day_crowding');
  assert.equal(digest.conflicts[0].severity, 'medium');
});

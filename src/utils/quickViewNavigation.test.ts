import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types';
import {
  buildDashboardAttendanceFilter,
  buildDashboardRecordsFilter,
  computeFluidRootFontSizePx,
  resolveBestTargetFormId,
  resolveFirstActiveFormId,
  resolveNeedsReviewRecordFilter,
} from './quickViewNavigation';

function makeForm(id: string, title: string, status: DeptForm['status'] = 'Active'): DeptForm {
  return {
    id,
    title,
    category: 'Event Registration',
    description: 'Test form',
    venue: 'Main Auditorium',
    deadline: '2026-06-01',
    status,
    createdAt: '2026-05-01T00:00:00.000Z',
    announcements: { formal: '', friendly: '', urgent: '' },
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text', required: true },
      { id: 'regNo', label: 'Reg No', type: 'text', required: true },
      { id: 'email', label: 'Email', type: 'email', required: true },
    ],
  };
}

function makeRecord(
  id: string,
  formId: string,
  status: FormRecord['status'],
  data: Record<string, string>
): FormRecord {
  return {
    id,
    formId,
    submittedAt: '2026-05-02T10:00:00.000Z',
    status,
    syncState: 'Synced',
    data,
  };
}

test('resolveBestTargetFormId honors preferredFormId and falls back to form with most records', () => {
  const forms = [makeForm('f1', 'Orientation'), makeForm('f2', 'Symposium')];
  const records = [
    makeRecord('r1', 'f2', 'Verified', { fullName: 'Ali' }),
    makeRecord('r2', 'f2', 'Verified', { fullName: 'Sara' }),
    makeRecord('r3', 'f1', 'Verified', { fullName: 'Omar' }),
  ];

  assert.equal(resolveBestTargetFormId(forms, records, 'f1'), 'f1');
  assert.equal(resolveBestTargetFormId(forms, records, null), 'f2');
  assert.equal(resolveBestTargetFormId(forms, records, 'missing'), 'f2');
  assert.equal(resolveBestTargetFormId([], records, null), undefined);
});

test('buildDashboardRecordsFilter constructs clear department, attendance, and group filters', () => {
  const forms = [makeForm('f1', 'AI Symposium')];
  const records = [makeRecord('r1', 'f1', 'Verified', { fullName: 'Hamza' })];

  const deptPresent = buildDashboardRecordsFilter(
    {
      formId: 'f1',
      departmentKey: 'computer-science',
      departmentName: 'Computer Science',
      attendanceFilter: 'Present',
    },
    forms,
    records
  );
  assert.equal(deptPresent.formId, 'f1');
  assert.equal(deptPresent.departmentKey, 'computer-science');
  assert.equal(deptPresent.attendanceFilter, 'Present');
  assert.equal(deptPresent.statusFilter, 'All');
  assert.match(deptPresent.explanation || '', /Computer Science/);
  assert.match(deptPresent.explanation || '', /Present students/);

  const groupedAll = buildDashboardRecordsFilter(
    { groupByDepartment: true },
    forms,
    records
  );
  assert.equal(groupedAll.groupByDepartment, true);
  assert.equal(groupedAll.departmentKey, null);
  assert.match(groupedAll.explanation || '', /Grouped by department/);
});

test('buildDashboardAttendanceFilter constructs Present, Absent, and Grouped quick-view filters', () => {
  const forms = [makeForm('f1', 'AI Symposium')];
  const records = [makeRecord('r1', 'f1', 'Verified', { fullName: 'Maryam' })];

  const absentEE = buildDashboardAttendanceFilter(
    {
      formId: 'f1',
      departmentKey: 'electrical-engineering',
      departmentName: 'Electrical Engineering',
      attendanceFilter: 'absent',
    },
    forms,
    records
  );
  assert.equal(absentEE.formId, 'f1');
  assert.equal(absentEE.departmentKey, 'electrical-engineering');
  assert.equal(absentEE.attendanceFilter, 'absent');
  assert.equal(absentEE.groupByDepartment, false);
  assert.match(absentEE.explanation || '', /Electrical Engineering/);
  assert.match(absentEE.explanation || '', /Absent/);

  const rateView = buildDashboardAttendanceFilter(
    { formId: null, attendanceFilter: 'all', groupByDepartment: true },
    forms,
    records
  );
  assert.equal(rateView.formId, 'f1');
  assert.equal(rateView.groupByDepartment, true);
});

test('resolveNeedsReviewRecordFilter prioritizes Flagged > Pending > Duplicates > null', () => {
  const forms = [makeForm('f1', 'Symposium')];

  const withFlagged = [
    makeRecord('r1', 'f1', 'Pending', { fullName: 'A', regNo: '22MDCS001' }),
    makeRecord('r2', 'f1', 'Flagged', { fullName: 'B', regNo: '22MDCS002' }),
  ];
  assert.equal(resolveNeedsReviewRecordFilter(forms, withFlagged)?.statusFilter, 'Flagged');

  const withPendingOnly = [
    makeRecord('r1', 'f1', 'Verified', { fullName: 'A', regNo: '22MDCS001' }),
    makeRecord('r2', 'f1', 'Pending', { fullName: 'B', regNo: '22MDCS002' }),
  ];
  assert.equal(resolveNeedsReviewRecordFilter(forms, withPendingOnly)?.statusFilter, 'Pending');

  const withDuplicatesOnly = [
    makeRecord('r1', 'f1', 'Verified', { fullName: 'A', regNo: '22MDCS001', email: 'a@uet.edu.pk' }),
    makeRecord('r2', 'f1', 'Verified', { fullName: 'A Duplicate', regNo: '22MDCS001', email: 'a2@uet.edu.pk' }),
  ];
  const dupFilter = resolveNeedsReviewRecordFilter(forms, withDuplicatesOnly);
  assert.equal(dupFilter?.duplicatesOnly, true);
  assert.equal(dupFilter?.formId, 'f1');

  const clean = [
    makeRecord('r1', 'f1', 'Verified', { fullName: 'A', regNo: '22MDCS001', email: 'a@uet.edu.pk' }),
  ];
  assert.equal(resolveNeedsReviewRecordFilter(forms, clean), null);
});

test('resolveFirstActiveFormId selects Active form before Closed/Paused forms', () => {
  const forms = [
    makeForm('f-closed', 'Old Form', 'Closed'),
    makeForm('f-active', 'Live Form', 'Active'),
  ];
  assert.equal(resolveFirstActiveFormId(forms), 'f-active');
  assert.equal(resolveFirstActiveFormId([makeForm('f-paused', 'Paused', 'Paused')]), 'f-paused');
});

test('computeFluidRootFontSizePx scales smoothly and monotonically across all device viewports', () => {
  const compactPhone = computeFluidRootFontSizePx(320);
  const smallAndroid = computeFluidRootFontSizePx(360);
  const standardPhone = computeFluidRootFontSizePx(390);
  const tablet = computeFluidRootFontSizePx(768);
  const desktop = computeFluidRootFontSizePx(1440);
  const ultrawide = computeFluidRootFontSizePx(1920);

  assert.ok(compactPhone >= 13.25 && compactPhone <= 14);
  assert.ok(smallAndroid >= compactPhone && smallAndroid <= standardPhone);
  assert.ok(standardPhone >= 14 && standardPhone <= 15);
  assert.ok(tablet >= standardPhone && tablet <= desktop);
  assert.equal(desktop, 16);
  assert.ok(ultrawide >= desktop && ultrawide <= 17.5);
});

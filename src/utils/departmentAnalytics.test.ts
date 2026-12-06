import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types';
import { applyRecordAttendance } from './attendanceEngine';
import {
  buildDepartmentSummaryCsv,
  computeDepartmentAnalytics,
  extractRecordDepartment,
  groupRecordsByDepartment,
  inferDepartmentFromRegNo,
  normalizeDepartmentLabel,
  UNSPECIFIED_DEPARTMENT_KEY,
} from './departmentAnalytics';

function makeForm(overrides?: Partial<DeptForm>): DeptForm {
  return {
    id: 'form-tech-symposium',
    title: 'Annual Engineering & Computing Symposium',
    description: 'Cross-department university seminar',
    category: 'Workshop & Seminar',
    status: 'Active',
    deadline: '2026-12-30',
    maxResponses: 200,
    closedMessage: 'Closed',
    preventDuplicates: true,
    venue: 'Main Auditorium',
    createdAt: '2026-11-20T09:00:00Z',
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text', required: true },
      { id: 'regNo', label: 'Registration No', type: 'text', required: true },
      {
        id: 'department',
        label: 'Department',
        type: 'dropdown',
        required: true,
        options: ['Computer Science', 'Software Engineering', 'Electrical Engineering', 'Artificial Intelligence'],
      },
      { id: 'semester', label: 'Semester', type: 'dropdown', required: true },
    ],
    announcements: { formal: '', friendly: '', urgent: '' },
    ...overrides,
  };
}

function makeRecord(
  id: string,
  data: Record<string, string>,
  opts?: { formId?: string; status?: FormRecord['status']; present?: boolean; method?: 'qr' | 'manual' }
): FormRecord {
  const base: FormRecord = {
    id,
    formId: opts?.formId || 'form-tech-symposium',
    submittedAt: '2026-11-25T10:00:00Z',
    status: opts?.status || 'Verified',
    syncState: 'Synced',
    data,
  };
  if (opts?.present) {
    return applyRecordAttendance(base, 'Present', opts.method || 'manual', '2026-11-25T11:00:00Z');
  }
  return base;
}

test('normalizeDepartmentLabel merges common academic aliases and strips boilerplate cleanly', () => {
  assert.deepEqual(normalizeDepartmentLabel('CS'), {
    key: 'computer science',
    name: 'Computer Science',
    shortCode: 'CS',
  });
  assert.deepEqual(normalizeDepartmentLabel('Dept. of BSCS'), {
    key: 'computer science',
    name: 'Computer Science',
    shortCode: 'CS',
  });
  assert.deepEqual(normalizeDepartmentLabel('Department of Software Engineering'), {
    key: 'software engineering',
    name: 'Software Engineering',
    shortCode: 'SE',
  });
  assert.deepEqual(normalizeDepartmentLabel('swe'), {
    key: 'software engineering',
    name: 'Software Engineering',
    shortCode: 'SE',
  });
  assert.deepEqual(normalizeDepartmentLabel('Department of Biomedical Engineering'), {
    key: 'biomedical engineering',
    name: 'Biomedical Engineering',
    shortCode: 'BME',
  });
  assert.deepEqual(normalizeDepartmentLabel('BS Computer Science (6th Semester)'), {
    key: 'computer science',
    name: 'Computer Science',
    shortCode: 'CS',
  });
  assert.equal(normalizeDepartmentLabel('N/A'), null);
  assert.equal(normalizeDepartmentLabel('   '), null);
});

test('normalizeDepartmentLabel strictly rejects CNIC numbers, phone numbers, emails, numeric IDs, and personal names', () => {
  assert.equal(normalizeDepartmentLabel('16101-2345678-9'), null);
  assert.equal(normalizeDepartmentLabel('1610123456789'), null);
  assert.equal(normalizeDepartmentLabel('0343-3885835'), null);
  assert.equal(normalizeDepartmentLabel('+92 343 3885835'), null);
  assert.equal(normalizeDepartmentLabel('uzair.khan@uetm.edu.pk'), null);
  assert.equal(normalizeDepartmentLabel('2026-042'), null);
  assert.equal(normalizeDepartmentLabel('6th Semester'), null);
  assert.equal(normalizeDepartmentLabel('Muhammad Uzair Khan'), null);
  assert.equal(normalizeDepartmentLabel('Syed Bilal Shah'), null);
  assert.equal(normalizeDepartmentLabel('Ayesha Bibi'), null);
  assert.equal(normalizeDepartmentLabel('Dr. Ahmed Ali'), null);
});

test('inferDepartmentFromRegNo recognizes prefix, middle-token, and compact university roll numbers while rejecting CNICs', () => {
  assert.equal(inferDepartmentFromRegNo('CS-2026-042')?.name, 'Computer Science');
  assert.equal(inferDepartmentFromRegNo('SE-2026-011')?.name, 'Software Engineering');
  assert.equal(inferDepartmentFromRegNo('FA22-BEE-088')?.name, 'Electrical Engineering');
  assert.equal(inferDepartmentFromRegNo('SP24-BAI-007')?.name, 'Artificial Intelligence');
  assert.equal(inferDepartmentFromRegNo('22MDSWE104')?.name, 'Software Engineering');
  assert.equal(inferDepartmentFromRegNo('22MDTEL019')?.name, 'Telecommunication Engineering');
  assert.equal(inferDepartmentFromRegNo('23MDCS041')?.name, 'Computer Science');
  assert.equal(inferDepartmentFromRegNo('99912345'), null);
  assert.equal(inferDepartmentFromRegNo('16101-2345678-9'), null);
});

test('extractRecordDepartment prioritizes explicit form field, rejects CNIC/name collisions, then falls back cleanly', () => {
  const formWithDept = makeForm();
  const r1 = makeRecord('r1', { fullName: 'Ayesha', regNo: 'EE-2026-01', department: 'BSCS' });
  const d1 = extractRecordDepartment(r1, formWithDept);
  assert.equal(d1.name, 'Computer Science');
  assert.equal(d1.source, 'field');

  // If a student mistakenly enters their CNIC or full name in the department field, fall back to Reg No or Unspecified
  const rCnicInDept = makeRecord('r-cnic', {
    fullName: 'Muhammad Uzair',
    regNo: '22MDCS041',
    department: '16101-2345678-9',
  });
  const dCnic = extractRecordDepartment(rCnicInDept, formWithDept);
  assert.equal(dCnic.name, 'Computer Science');
  assert.equal(dCnic.source, 'reg-no');

  const rNameInDept = makeRecord('r-name', {
    fullName: 'Zainab Tariq',
    regNo: '99881',
    department: 'Zainab Tariq',
  });
  const dName = extractRecordDepartment(rNameInDept, formWithDept);
  assert.equal(dName.key, UNSPECIFIED_DEPARTMENT_KEY);
  assert.equal(dName.source, 'unspecified');

  const formNoDept = makeForm({
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text', required: true },
      { id: 'cnic', label: 'CNIC Number', type: 'text', required: true },
      { id: 'regNo', label: 'Registration No', type: 'text', required: true },
    ],
  });
  const r2 = makeRecord('r2', { fullName: 'Hamza', cnic: '16101-1234567-1', regNo: '22MDSWE055' });
  const d2 = extractRecordDepartment(r2, formNoDept);
  assert.equal(d2.name, 'Software Engineering');
  assert.equal(d2.source, 'reg-no');

  const r3 = makeRecord('r3', { fullName: 'Guest Student', cnic: '16101-1234567-1', regNo: '90012' });
  const d3 = extractRecordDepartment(r3, formNoDept);
  assert.equal(d3.key, UNSPECIFIED_DEPARTMENT_KEY);
  assert.equal(d3.source, 'unspecified');
});

test('computeDepartmentAnalytics calculates accurate per-department strength, present, absent, and attendance rates', () => {
  const form = makeForm();
  const records: FormRecord[] = [
    // Computer Science: 3 students -> 2 present (1 QR, 1 manual), 1 absent -> 67%
    makeRecord('r1', { fullName: 'Ali', regNo: 'CS-1', department: 'Computer Science' }, { present: true, method: 'qr', status: 'Verified' }),
    makeRecord('r2', { fullName: 'Sara', regNo: 'CS-2', department: 'BSCS' }, { present: true, method: 'manual', status: 'Verified' }),
    makeRecord('r3', { fullName: 'Zain', regNo: 'CS-3', department: 'Dept of CS' }, { present: false, status: 'Pending' }),
    // Software Engineering: 2 students -> 2 present, 0 absent -> 100%
    makeRecord('r4', { fullName: 'Bilal', regNo: 'SE-1', department: 'Software Engineering' }, { present: true, method: 'qr', status: 'Verified' }),
    makeRecord('r5', { fullName: 'Hina', regNo: 'SE-2', department: 'SWE' }, { present: true, method: 'manual', status: 'Verified' }),
    // Electrical Engineering: 2 students -> 0 present, 2 absent -> 0%
    makeRecord('r6', { fullName: 'Usman', regNo: 'EE-1', department: 'Electrical Engineering' }, { present: false, status: 'Flagged' }),
    makeRecord('r7', { fullName: 'Mina', regNo: 'EE-2', department: 'EE' }, { present: false, status: 'Pending' }),
  ];

  const summary = computeDepartmentAnalytics(records, form);

  assert.equal(summary.totals.totalStrength, 7);
  assert.equal(summary.totals.totalPresent, 4);
  assert.equal(summary.totals.totalAbsent, 3);
  assert.equal(summary.totals.overallAttendanceRate, Math.round((4 / 7) * 100));
  assert.equal(summary.totals.departmentCount, 3);
  assert.equal(summary.totals.topStrengthDepartment?.name, 'Computer Science');
  assert.equal(summary.totals.topAttendanceDepartment?.name, 'Software Engineering');
  assert.equal(summary.totals.lowestAttendanceDepartment?.name, 'Electrical Engineering');

  const cs = summary.departments.find((d) => d.shortCode === 'CS')!;
  assert.equal(cs.strength, 3);
  assert.equal(cs.present, 2);
  assert.equal(cs.absent, 1);
  assert.equal(cs.attendanceRate, 67);
  assert.equal(cs.qrCheckIns, 1);
  assert.equal(cs.manualCheckIns, 1);

  const se = summary.departments.find((d) => d.shortCode === 'SE')!;
  assert.equal(se.strength, 2);
  assert.equal(se.present, 2);
  assert.equal(se.absent, 0);
  assert.equal(se.attendanceRate, 100);

  const ee = summary.departments.find((d) => d.shortCode === 'EE')!;
  assert.equal(ee.strength, 2);
  assert.equal(ee.present, 0);
  assert.equal(ee.absent, 2);
  assert.equal(ee.attendanceRate, 0);
  assert.equal(ee.flagged, 1);
});

test('groupRecordsByDepartment separates records cleanly by department and preserves inner order', () => {
  const form = makeForm();
  const records: FormRecord[] = [
    makeRecord('r1', { fullName: 'First CS', regNo: 'CS-1', department: 'Computer Science' }, { present: true }),
    makeRecord('r2', { fullName: 'First SE', regNo: 'SE-1', department: 'Software Engineering' }, { present: false }),
    makeRecord('r3', { fullName: 'Second CS', regNo: 'CS-2', department: 'CS' }, { present: false }),
  ];

  const groups = groupRecordsByDepartment(records, form, 'strength-desc');
  assert.equal(groups.length, 2);
  assert.equal(groups[0].department.name, 'Computer Science');
  assert.deepEqual(
    groups[0].records.map((r) => r.id),
    ['r1', 'r3']
  );
  assert.equal(groups[1].department.name, 'Software Engineering');
  assert.deepEqual(
    groups[1].records.map((r) => r.id),
    ['r2']
  );
});

test('buildDepartmentSummaryCsv generates valid formal CSV with totals row and handles empty datasets safely', () => {
  const emptySummary = computeDepartmentAnalytics([], []);
  assert.equal(emptySummary.totals.totalStrength, 0);
  assert.equal(emptySummary.totals.overallAttendanceRate, 0);
  assert.equal(emptySummary.departments.length, 0);

  const form = makeForm();
  const records = [
    makeRecord('r1', { fullName: 'Ali', regNo: 'CS-1', department: 'Computer Science' }, { present: true }),
    makeRecord('r2', { fullName: 'Omar', regNo: 'EE-1', department: 'Electrical Engineering' }, { present: false }),
  ];
  const summary = computeDepartmentAnalytics(records, form);
  const csv = buildDepartmentSummaryCsv(summary, form.title);
  assert.ok(csv.includes('Department,Code,Total Strength,Present,Absent,Attendance Rate (%)'));
  assert.ok(csv.includes('Computer Science,CS,1,1,0,100%'));
  assert.ok(csv.includes('Electrical Engineering,EE,1,0,1,0%'));
  assert.ok(csv.includes('TOTAL,2 Depts,2,1,1,50%'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types';
import { computeSmartOperationsActions } from './smartOperations';
import { createDemoWorkspaceData } from '../data/seedData';
import { applyRecordAttendance } from './attendanceEngine';

test('computeSmartOperationsActions surfaces duplicates, review queue, and check-in readiness from demo workspace', () => {
  const demo = createDemoWorkspaceData();
  const actions = computeSmartOperationsActions({
    forms: demo.forms,
    records: demo.records,
    nowMs: new Date('2026-12-06T12:00:00Z').getTime(),
  });

  assert.ok(actions.length >= 2);
  assert.equal(actions[0].target, 'records_duplicates');
  assert.equal(actions[0].severity, 'urgent');
  assert.ok(actions.some((a) => a.target === 'records_review'));
  assert.ok(actions.some((a) => a.target === 'attendance'));
});

test('computeSmartOperationsActions flags near-capacity forms, closing-soon deadlines, and pending certificates', () => {
  const nowMs = new Date('2026-12-06T12:00:00Z').getTime();
  const form: DeptForm = {
    id: 'form-seminar',
    title: 'Robotics Seminar',
    description: 'Seminar',
    category: 'Seminar',
    status: 'Active',
    deadline: '2026-12-07',
    closeAt: '2026-12-06T16:00:00Z', // 4 hours from nowMs -> urgent
    maxResponses: 2,
    venue: 'Hall A',
    createdAt: '2026-12-01T00:00:00Z',
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text', required: true },
      { id: 'regNo', label: 'Reg No', type: 'text', required: true },
    ],
    announcements: { formal: '', friendly: '', urgent: '' },
    certificateConfig: {
      enabled: true,
      autoSendOnSubmit: false,
      templateDataUrl: '',
      nameFieldId: 'fullName',
      regFieldId: 'regNo',
      emailFieldId: 'email',
      emailSubject: 'Certificate',
      emailBody: 'Body',
      fields: [],
    },
  };

  const recs: FormRecord[] = [
    applyRecordAttendance(
      {
        id: 'r1',
        formId: 'form-seminar',
        submittedAt: '2026-12-05T10:00:00Z',
        status: 'Verified',
        syncState: 'Synced',
        certificateStatus: 'Pending',
        data: { fullName: 'Ali', regNo: 'CS-1' },
      },
      'Present',
      'qr'
    ),
    applyRecordAttendance(
      {
        id: 'r2',
        formId: 'form-seminar',
        submittedAt: '2026-12-05T11:00:00Z',
        status: 'Verified',
        syncState: 'Synced',
        certificateStatus: 'Pending',
        data: { fullName: 'Sara', regNo: 'SE-2' },
      },
      'Present',
      'qr'
    ),
  ];

  const actions = computeSmartOperationsActions({
    forms: [form],
    records: recs,
    nowMs,
  });

  assert.ok(actions.some((a) => a.id === 'smart-cap-form-seminar' && a.severity === 'urgent'));
  assert.ok(actions.some((a) => a.id === 'smart-deadline-form-seminar' && a.severity === 'urgent'));
  assert.ok(actions.some((a) => a.target === 'certificates' && a.metricLabel === '2 pending'));
});

test('computeSmartOperationsActions returns empty array when workspace is clean with no active issues', () => {
  const actions = computeSmartOperationsActions({
    forms: [],
    records: [],
    nowMs: Date.now(),
  });
  assert.deepEqual(actions, []);
});

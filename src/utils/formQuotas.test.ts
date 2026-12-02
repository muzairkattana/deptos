import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types';
import {
  areAllConfiguredQuotasFull,
  buildQuotaSummaryRows,
  computeQuotaCounts,
  encodeQuotaConfigMeta,
  encodeQuotaCountsMeta,
  evaluateQuotaForSubmission,
  extractQuotaConfigFromFormDoc,
  extractQuotaCountsFromFormDoc,
  getFieldQuotaOptionStatuses,
  normalizeFormQuotaConfig,
  normalizeQuotaKey,
  QUOTA_CONFIG_BRANDING_META_KEY,
  QUOTA_COUNTS_BRANDING_META_KEY,
} from './formQuotas';
import { evaluateFormAvailability } from './formLifecycle';

function makeForm(overrides?: Partial<DeptForm>): DeptForm {
  return {
    id: 'form-quota-test',
    title: 'Inter-University Hackathon',
    description: 'First-come, first-served quotas by Department and University.',
    category: 'Competition',
    status: 'Active',
    deadline: '2026-12-20',
    venue: 'Main Auditorium',
    createdAt: '2026-12-01T00:00:00Z',
    announcements: { formal: '', friendly: '', urgent: '' },
    fields: [
      { id: 'f_name', label: 'Full Name', type: 'text', required: true },
      {
        id: 'f_dept',
        label: 'Department',
        type: 'dropdown',
        required: true,
        options: ['Computer Science', 'Software Engineering', 'Electrical Engineering'],
      },
      {
        id: 'f_uni',
        label: 'University',
        type: 'dropdown',
        required: true,
        options: ['UET Mardan', 'UET Peshawar', 'FAST Peshawar'],
      },
    ],
    ...overrides,
  };
}

function makeRecord(id: string, dept: string, uni: string, formId = 'form-quota-test'): FormRecord {
  return {
    id,
    formId,
    submittedAt: '2026-12-01T09:00:00Z',
    status: 'Pending',
    syncState: 'Synced',
    data: {
      f_name: `Student ${id}`,
      f_dept: dept,
      f_uni: uni,
    },
  };
}

test('normalizeQuotaKey trims, lowercases, and collapses whitespace', () => {
  assert.equal(normalizeQuotaKey('  Computer   Science  '), 'computer science');
  assert.equal(normalizeQuotaKey('UET Mardan.'), 'uet mardan');
});

test('enforces default per-department limit on a first-come-first-served basis', () => {
  const form = makeForm({
    quotaConfig: {
      ...normalizeFormQuotaConfig(),
      enabled: true,
      enforceDepartment: true,
      enforceUniversity: false,
      defaultDepartmentLimit: 2,
    },
  });

  const records = [
    makeRecord('r1', 'Computer Science', 'UET Mardan'),
    makeRecord('r2', '  computer   science ', 'UET Peshawar'),
  ];

  // 3rd Computer Science student must be blocked
  const csRes = evaluateQuotaForSubmission(
    form,
    { f_name: 'Ali', f_dept: 'Computer Science', f_uni: 'FAST Peshawar' },
    records
  );
  assert.equal(csRes.allowed, false);
  assert.equal(csRes.blockedBy, 'department');
  assert.equal(csRes.departmentStatus?.used, 2);
  assert.equal(csRes.departmentStatus?.limit, 2);
  assert.equal(csRes.departmentStatus?.remaining, 0);

  // Software Engineering student still allowed (0/2)
  const seRes = evaluateQuotaForSubmission(
    form,
    { f_name: 'Sara', f_dept: 'Software Engineering', f_uni: 'UET Mardan' },
    records
  );
  assert.equal(seRes.allowed, true);
  assert.equal(seRes.departmentStatus?.used, 0);
  assert.equal(seRes.departmentStatus?.remaining, 2);
});

test('enforces BOTH department and university limits simultaneously with custom overrides', () => {
  const form = makeForm({
    quotaConfig: {
      ...normalizeFormQuotaConfig(),
      enabled: true,
      enforceDepartment: true,
      enforceUniversity: true,
      defaultDepartmentLimit: 20,
      defaultUniversityLimit: 2,
      departmentRules: [{ name: 'Computer Science', limit: 2 }],
      universityRules: [{ name: 'UET Mardan', limit: 1 }],
    },
  });

  const records = [
    makeRecord('r1', 'Computer Science', 'UET Mardan'),
    makeRecord('r2', 'Computer Science', 'UET Peshawar'),
  ];

  // Both CS (2/2) and UET Mardan (1/1) are full
  const bothFull = evaluateQuotaForSubmission(
    form,
    { f_dept: 'Computer Science', f_uni: 'UET Mardan' },
    records
  );
  assert.equal(bothFull.allowed, false);
  assert.equal(bothFull.blockedBy, 'both');

  // SE (0/20) from UET Mardan (1/1) blocked by university
  const uniFull = evaluateQuotaForSubmission(
    form,
    { f_dept: 'Software Engineering', f_uni: 'UET Mardan' },
    records
  );
  assert.equal(uniFull.allowed, false);
  assert.equal(uniFull.blockedBy, 'university');

  // SE (0/20) from UET Peshawar (1/2) is allowed!
  const allowed = evaluateQuotaForSubmission(
    form,
    { f_dept: 'Software Engineering', f_uni: 'UET Peshawar' },
    records
  );
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.universityStatus?.remaining, 1);
  assert.equal(allowed.departmentStatus?.remaining, 20);
});

test('getFieldQuotaOptionStatuses marks full dropdown options and areAllConfiguredQuotasFull auto-closes form', () => {
  const form = makeForm({
    quotaConfig: {
      ...normalizeFormQuotaConfig(),
      enabled: true,
      enforceDepartment: true,
      enforceUniversity: false,
      defaultDepartmentLimit: 1,
    },
  });

  const partialRecords = [
    makeRecord('r1', 'Computer Science', 'UET Mardan'),
    makeRecord('r2', 'Software Engineering', 'UET Mardan'),
  ];

  const statuses = getFieldQuotaOptionStatuses(form, form.fields[1], partialRecords);
  assert.equal(statuses?.['Computer Science']?.full, true);
  assert.equal(statuses?.['Software Engineering']?.full, true);
  assert.equal(statuses?.['Electrical Engineering']?.full, false);
  assert.equal(statuses?.['Electrical Engineering']?.remaining, 1);
  assert.equal(areAllConfiguredQuotasFull(form, partialRecords).allFull, false);

  const allFullRecords = [
    ...partialRecords,
    makeRecord('r3', 'Electrical Engineering', 'UET Mardan'),
  ];
  assert.equal(areAllConfiguredQuotasFull(form, allFullRecords).allFull, true);
  const avail = evaluateFormAvailability(form, allFullRecords);
  assert.equal(avail.canAccept, false);
  assert.equal(avail.reason, 'limit_reached');
});

test('quota config and live counts round-trip cleanly through Firestore branding metadata', () => {
  const form = makeForm({
    quotaConfig: {
      ...normalizeFormQuotaConfig(),
      enabled: true,
      enforceDepartment: true,
      enforceUniversity: true,
      defaultDepartmentLimit: 20,
      defaultUniversityLimit: 30,
      departmentRules: [{ name: 'Computer Science', limit: 25 }],
      universityRules: [{ name: 'UET Mardan', limit: 40 }],
      fullMessage: 'Department/University quota is complete.',
    },
  });

  const records = [
    makeRecord('r1', 'Computer Science', 'UET Mardan'),
    makeRecord('r2', 'Computer Science', 'UET Mardan'),
    makeRecord('r3', 'Software Engineering', 'UET Peshawar'),
  ];

  const counts = computeQuotaCounts(form, records);
  const encodedCfg = encodeQuotaConfigMeta(form.quotaConfig);
  const encodedCounts = encodeQuotaCountsMeta(counts);
  assert.ok(encodedCfg);
  assert.ok(encodedCounts);

  const fakeBranding = {
    [QUOTA_CONFIG_BRANDING_META_KEY]: encodedCfg,
    [QUOTA_COUNTS_BRANDING_META_KEY]: encodedCounts,
  };

  const decodedCfg = extractQuotaConfigFromFormDoc(fakeBranding);
  const decodedCounts = extractQuotaCountsFromFormDoc(fakeBranding);

  assert.equal(decodedCfg?.enabled, true);
  assert.equal(decodedCfg?.defaultDepartmentLimit, 20);
  assert.equal(decodedCfg?.defaultUniversityLimit, 30);
  assert.equal(decodedCfg?.departmentRules[0]?.name, 'Computer Science');
  assert.equal(decodedCfg?.departmentRules[0]?.limit, 25);
  assert.equal(decodedCfg?.universityRules[0]?.name, 'UET Mardan');
  assert.equal(decodedCfg?.universityRules[0]?.limit, 40);

  assert.equal(decodedCounts?.total, 3);
  assert.equal(decodedCounts?.byDepartment['computer science'], 2);
  assert.equal(decodedCounts?.byUniversity['uet mardan'], 2);

  // Remote visitor with 0 local records still blocks based on decoded liveCounts!
  const remoteForm = { ...form, quotaConfig: decodedCfg, liveQuotaCounts: decodedCounts };
  const summaryRows = buildQuotaSummaryRows(remoteForm, [], 'department');
  assert.ok(summaryRows.some((r) => r.name === 'Computer Science' && r.used === 2 && r.limit === 25));
});

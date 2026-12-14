import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  applyUniversityBrandingToDepartmentSettings,
  belongsToWorkspaceScopedId,
  buildSocietyRefPrefix,
  buildSocietyShortCode,
  buildSocietyWorkspaceId,
  computeUniversityAnalytics,
  createDefaultUniversityRegistry,
  filterItemsByWorkspaceId,
  filterRecordsByWorkspaceForms,
  generateDepartmentPasswordSalt,
  getPortalRoleLabels,
  getPortalType,
  hashDepartmentPassword,
  isSocietyPortalAccount,
  makeWorkspaceScopedDocId,
  splitPortalsByType,
  type DepartmentWorkspaceStats,
} from './universityAdmin';
import { UniversityServerStore } from './universityServerStore';
import { DEFAULT_SETTINGS } from '../data/seedData';
import type { DepartmentPortalAccount, DeptForm, FormRecord } from '../types';

function makeAccount(
  overrides: Partial<DepartmentPortalAccount> & { id: string; workspaceId: string; departmentName: string }
): DepartmentPortalAccount {
  return {
    shortCode: 'CS',
    refPrefix: 'UETM/CS/2026',
    hodName: 'Dr. Ahmed Khan',
    coordinatorName: 'Coordinator',
    email: `${overrides.id}@uetmardan.edu.pk`,
    passwordHash: 'hash',
    passwordSalt: 'salt',
    credentialVersion: 1,
    active: true,
    allowCustomDepartmentLogo: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('splitPortalsByType separates societies from departments and defaults legacy accounts to department', () => {
  const legacyDept = makeAccount({
    id: 'dept-cs',
    workspaceId: 'ws-dept-cs',
    departmentName: 'Department of Computer Science',
    // portalType intentionally omitted to verify backward compatibility
  });
  const explicitDept = makeAccount({
    id: 'dept-se',
    workspaceId: 'ws-dept-se',
    portalType: 'department',
    departmentName: 'Department of Software Engineering',
  });
  const ieeeSoc = makeAccount({
    id: 'soc-ieee',
    workspaceId: 'ws-soc-ieee',
    portalType: 'society',
    societyCategory: 'Technical',
    departmentName: 'IEEE Student Branch UETM',
    shortCode: 'IEEE',
  });
  const litSoc = makeAccount({
    id: 'soc-lit',
    workspaceId: 'ws-soc-lit',
    portalType: 'society',
    societyCategory: 'Literary',
    departmentName: 'Literary & Debating Society',
    shortCode: 'LDS',
  });

  assert.equal(getPortalType(legacyDept), 'department');
  assert.equal(isSocietyPortalAccount(legacyDept), false);
  assert.equal(getPortalType(ieeeSoc), 'society');
  assert.equal(isSocietyPortalAccount(ieeeSoc), true);

  const { departments, societies } = splitPortalsByType([legacyDept, explicitDept, ieeeSoc, litSoc]);
  assert.equal(departments.length, 2);
  assert.equal(societies.length, 2);
  assert.deepEqual(
    societies.map((s) => s.id),
    ['soc-ieee', 'soc-lit']
  );
});

test('society code, ref prefix, workspace ID, and role labels generate cleanly', () => {
  assert.equal(buildSocietyShortCode('IEEE Student Branch'), 'IEEE');
  assert.equal(buildSocietyShortCode('Literary & Debating Society'), 'LD');
  assert.equal(buildSocietyWorkspaceId('IEEE').startsWith('ws-soc-ieee-'), true);
  assert.match(buildSocietyRefPrefix('UETM', 'IEEE'), /^UETM-SOC-IEEE\/\d{4}$/);

  const socLabels = getPortalRoleLabels('society');
  assert.equal(socLabels.portalLabel, 'Society Portal');
  assert.equal(socLabels.headLabel, 'Faculty Advisor / Patron');
  assert.equal(socLabels.coordinatorLabel, 'President / General Secretary');

  const deptLabels = getPortalRoleLabels('department');
  assert.equal(deptLabels.portalLabel, 'Department Portal');
  assert.equal(deptLabels.headLabel, 'Head of Department (HOD)');
});

test('computeUniversityAnalytics separates Department and Society counts and totals', () => {
  const csDept = makeAccount({
    id: 'dept-cs',
    workspaceId: 'ws-dept-cs',
    portalType: 'department',
    departmentName: 'Computer Science',
    active: true,
  });
  const eeDept = makeAccount({
    id: 'dept-ee',
    workspaceId: 'ws-dept-ee',
    portalType: 'department',
    departmentName: 'Electrical Engineering',
    active: false,
  });
  const ieeeSoc = makeAccount({
    id: 'soc-ieee',
    workspaceId: 'ws-soc-ieee',
    portalType: 'society',
    societyCategory: 'Technical',
    departmentName: 'IEEE Student Branch',
    active: true,
  });
  const sportsSoc = makeAccount({
    id: 'soc-sports',
    workspaceId: 'ws-soc-sports',
    portalType: 'society',
    societyCategory: 'Sports',
    departmentName: 'UETM Sports Club',
    active: false,
  });

  const stats: Record<string, DepartmentWorkspaceStats> = {
    'ws-dept-cs': {
      workspaceId: 'ws-dept-cs',
      formsCount: 3,
      activeFormsCount: 2,
      recordsCount: 120,
      verifiedRecordsCount: 110,
      staffCount: 2,
    },
    'ws-soc-ieee': {
      workspaceId: 'ws-soc-ieee',
      formsCount: 2,
      activeFormsCount: 2,
      recordsCount: 85,
      verifiedRecordsCount: 70,
      staffCount: 1,
    },
  };

  const summary = computeUniversityAnalytics([csDept, eeDept, ieeeSoc, sportsSoc], stats);
  assert.equal(summary.totalDepartments, 4);
  assert.equal(summary.academicDepartments, 2);
  assert.equal(summary.activeAcademicDepartments, 1);
  assert.equal(summary.pausedAcademicDepartments, 1);
  assert.equal(summary.totalSocieties, 2);
  assert.equal(summary.activeSocieties, 1);
  assert.equal(summary.pausedSocieties, 1);
  assert.equal(summary.departmentForms, 3);
  assert.equal(summary.societyForms, 2);
  assert.equal(summary.departmentRecords, 120);
  assert.equal(summary.societyRecords, 85);
  assert.equal(summary.totalForms, 5);
  assert.equal(summary.totalRecords, 205);
});

test('strict workspace isolation prevents societies from seeing department or other-society data', () => {
  const primaryWs = 'default';
  const deptWs = 'ws-dept-cs-1';
  const ieeeWs = 'ws-soc-ieee-1';
  const culturalWs = 'ws-soc-cult-2';

  const makeForm = (id: string, workspaceId: string, title: string): DeptForm => ({
    id,
    workspaceId,
    title,
    category: 'Event',
    description: '',
    deadline: '2026-12-31',
    venue: 'Main Auditorium',
    announcements: { formal: '', urgent: '', friendly: '' },
    status: 'Active',
    createdAt: '2026-01-01T00:00:00.000Z',
    fields: [],
  });

  const allForms: DeptForm[] = [
    makeForm('form-uni', primaryWs, 'University Convocation'),
    makeForm('form-cs', deptWs, 'CS Final Year Project'),
    makeForm('form-ieee', ieeeWs, 'IEEE Hackathon 2026'),
    makeForm('form-cult', culturalWs, 'Annual Cultural Night'),
  ];

  const allRecords: FormRecord[] = [
    {
      id: 'rec-uni',
      formId: 'form-uni',
      submittedAt: '2026-01-01T00:00:00.000Z',
      status: 'Verified',
      syncState: 'Synced',
      data: { name: 'Uni Student' },
      attachments: [],
      notes: '',
    },
    {
      id: 'rec-cs',
      formId: 'form-cs',
      submittedAt: '2026-01-01T00:00:00.000Z',
      status: 'Verified',
      syncState: 'Synced',
      data: { name: 'CS Student' },
      attachments: [],
      notes: '',
    },
    {
      id: 'rec-ieee',
      formId: 'form-ieee',
      submittedAt: '2026-01-01T00:00:00.000Z',
      status: 'Pending',
      syncState: 'Synced',
      data: { name: 'IEEE Hacker' },
      attachments: [],
      notes: '',
    },
    {
      id: 'rec-cult',
      formId: 'form-cult',
      submittedAt: '2026-01-01T00:00:00.000Z',
      status: 'Pending',
      syncState: 'Synced',
      data: { name: 'Cultural Performer' },
      attachments: [],
      notes: '',
    },
  ];

  // IEEE Society must ONLY see its own form and record
  const ieeeForms = filterItemsByWorkspaceId(allForms, ieeeWs, primaryWs);
  assert.deepEqual(
    ieeeForms.map((f) => f.id),
    ['form-ieee']
  );
  const ieeeRecords = filterRecordsByWorkspaceForms(
    allRecords,
    ieeeForms.map((f) => f.id)
  );
  assert.deepEqual(
    ieeeRecords.map((r) => r.id),
    ['rec-ieee']
  );

  // Scoped doc IDs for contacts/notes must isolate societies from each other and from departments
  const ieeeContactDocId = makeWorkspaceScopedDocId(ieeeWs, 'contact-1', primaryWs);
  const cultContactDocId = makeWorkspaceScopedDocId(culturalWs, 'contact-1', primaryWs);
  const deptContactDocId = makeWorkspaceScopedDocId(deptWs, 'contact-1', primaryWs);

  assert.equal(belongsToWorkspaceScopedId(ieeeContactDocId, ieeeWs, primaryWs), true);
  assert.equal(belongsToWorkspaceScopedId(cultContactDocId, ieeeWs, primaryWs), false);
  assert.equal(belongsToWorkspaceScopedId(deptContactDocId, ieeeWs, primaryWs), false);
  assert.equal(belongsToWorkspaceScopedId('contact-1', ieeeWs, primaryWs), false);
});

test('applyUniversityBrandingToDepartmentSettings propagates society metadata and locked university identity', () => {
  const registry = createDefaultUniversityRegistry(DEFAULT_SETTINGS);
  const ieeeSoc = makeAccount({
    id: 'soc-ieee',
    workspaceId: 'ws-soc-ieee',
    portalType: 'society',
    societyCategory: 'Technical',
    departmentName: 'IEEE Student Branch UETM',
    shortCode: 'IEEE',
    refPrefix: 'UETM/SOC/IEEE/2026',
    hodName: 'Dr. Tariq Shah',
    coordinatorName: 'Hamza Ali',
    logoDataUrl: 'data:image/png;base64,abc',
  });

  const merged = applyUniversityBrandingToDepartmentSettings(
    DEFAULT_SETTINGS,
    registry.universityBranding,
    ieeeSoc
  );

  assert.equal(merged.portalType, 'society');
  assert.equal(merged.societyCategory, 'Technical');
  assert.equal(merged.departmentName, 'IEEE Student Branch UETM');
  assert.equal(merged.hodName, 'Dr. Tariq Shah');
  assert.equal(merged.adminName, 'Hamza Ali');
  assert.equal(merged.universityName, registry.universityBranding.universityName);
  assert.equal(merged.logoDataUrl, 'data:image/png;base64,abc');
});

test('UniversityServerStore preserves society portalType & societyCategory on login and session verify', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'society-store-test-'));
  const storePath = path.join(tmpDir, 'university.json');
  try {
    const store = new UniversityServerStore(storePath);
    const salt = generateDepartmentPasswordSalt();
    const hash = await hashDepartmentPassword('Society#2026', salt);

    const ieeeSoc = makeAccount({
      id: 'soc-ieee-1',
      workspaceId: 'ws-soc-ieee-1',
      portalType: 'society',
      societyCategory: 'Entrepreneurship',
      departmentName: 'UETM Startup Society',
      shortCode: 'USS',
      email: 'startup@uetmardan.edu.pk',
      passwordHash: hash,
      passwordSalt: salt,
      active: true,
    });

    const registry = createDefaultUniversityRegistry(DEFAULT_SETTINGS);
    registry.departments = [ieeeSoc];
    store.syncRegistry(registry);

    const loginRes = await store.loginDepartment('startup@uetmardan.edu.pk', 'Society#2026', {
      sessionId: 'sess-soc-1',
    });
    assert.equal(loginRes.ok, true);
    assert.equal(loginRes.session?.portalType, 'society');
    assert.equal(loginRes.session?.societyCategory, 'Entrepreneurship');

    const verifyRes = store.verifyDepartmentSession(loginRes.session!.token);
    assert.equal(verifyRes.ok, true);
    assert.equal(verifyRes.session?.portalType, 'society');
    assert.equal(verifyRes.session?.societyCategory, 'Entrepreneurship');

    // Pause the society and verify society-specific denial copy
    registry.departments[0] = { ...ieeeSoc, active: false };
    store.syncRegistry(registry);
    const pausedLogin = await store.loginDepartment('startup@uetmardan.edu.pk', 'Society#2026');
    assert.equal(pausedLogin.ok, false);
    assert.match(pausedLogin.error || '', /Society Portal/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

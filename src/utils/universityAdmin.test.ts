import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyUniversityBrandingToDepartmentSettings,
  belongsToWorkspaceScopedId,
  buildDepartmentRefPrefix,
  buildDepartmentShortCode,
  computeDepartmentAccessDocId,
  computeUniversityAnalytics,
  createDefaultUniversityRegistry,
  createUniversityLevelPortalDescriptor,
  filterItemsByWorkspaceId,
  filterRecordsByWorkspaceForms,
  generateDepartmentPasswordSalt,
  getWorkspaceConfigDocId,
  hashDepartmentPassword,
  isUniversityLevelPortalId,
  isValidDepartmentEmail,
  makeWorkspaceScopedDocId,
  normalizeDepartmentEmail,
  PRIMARY_DEPT_WORKSPACE_ID,
  UNIVERSITY_LEVEL_PORTAL_ID,
  UNIVERSITY_LEVEL_WORKSPACE_ID,
  verifyDepartmentPassword,
} from './universityAdmin.ts';
import { DEFAULT_SETTINGS } from '../data/seedData.ts';

test('universityAdmin hashes and verifies department portal passwords with PBKDF2-SHA256', async () => {
  const salt = generateDepartmentPasswordSalt();
  assert.equal(salt.length, 32);

  const hash = await hashDepartmentPassword('DeptSecure#2026', salt);
  assert.equal(hash.length, 64);

  const ok = await verifyDepartmentPassword('DeptSecure#2026', salt, hash);
  assert.equal(ok, true);

  const wrong = await verifyDepartmentPassword('WrongPassword', salt, hash);
  assert.equal(wrong, false);
});

test('universityAdmin normalizes department emails and computes deterministic access doc IDs', async () => {
  assert.equal(normalizeDepartmentEmail('  CS.Portal@UETM.edu.pk '), 'cs.portal@uetm.edu.pk');
  assert.equal(isValidDepartmentEmail('cs.portal@uetm.edu.pk'), true);
  assert.equal(isValidDepartmentEmail('not-an-email'), false);

  const id1 = await computeDepartmentAccessDocId('CS.Portal@uetm.edu.pk');
  const id2 = await computeDepartmentAccessDocId('  cs.portal@uetm.edu.pk  ');
  const id3 = await computeDepartmentAccessDocId('se.portal@uetm.edu.pk');
  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
  assert.ok(id1.startsWith('deptacc_'));
});

test('universityAdmin propagates official university logo and locked branding to every department portal', () => {
  const registry = createDefaultUniversityRegistry(DEFAULT_SETTINGS);
  const uniBranding = {
    ...registry.universityBranding,
    universityName: 'University of Engineering & Technology Mardan',
    universityShortName: 'UETM',
    universityLogoDataUrl: 'data:image/png;base64,OFFICIAL_UNI_LOGO',
    accentColor: '#0F4C81',
    lockBrandingForDepartments: true,
  };

  const deptSettings = applyUniversityBrandingToDepartmentSettings(
    {
      ...DEFAULT_SETTINGS,
      departmentName: 'Department of Software Engineering',
      universityLogoDataUrl: '',
      accentColor: '#991B1B',
    },
    uniBranding,
    {
      id: 'dept-se',
      departmentName: 'Department of Software Engineering',
      refPrefix: 'UETM-SE/2026',
      hodName: 'Dr. Usman Khan',
      coordinatorName: 'Engr. Bilal',
    }
  );

  assert.equal(deptSettings.universityName, 'University of Engineering & Technology Mardan');
  assert.equal(deptSettings.universityLogoDataUrl, 'data:image/png;base64,OFFICIAL_UNI_LOGO');
  assert.equal(deptSettings.accentColor, '#0F4C81');
  assert.equal(deptSettings.universityBrandingLocked, true);
  assert.equal(deptSettings.departmentName, 'Department of Software Engineering');
  assert.equal(deptSettings.hodName, 'Dr. Usman Khan');
  assert.equal(deptSettings.refPrefix, 'UETM-SE/2026');

  // Assigned department logo propagates from University Admin; clearing it resets back to default
  const withAssignedLogo = applyUniversityBrandingToDepartmentSettings(
    deptSettings,
    uniBranding,
    {
      id: 'dept-se',
      departmentName: 'Department of Software Engineering',
      logoDataUrl: 'data:image/png;base64,CUSTOM_SE_DEPT_LOGO',
    }
  );
  assert.equal(withAssignedLogo.logoDataUrl, 'data:image/png;base64,CUSTOM_SE_DEPT_LOGO');

  const withClearedLogo = applyUniversityBrandingToDepartmentSettings(
    withAssignedLogo,
    uniBranding,
    {
      id: 'dept-se',
      departmentName: 'Department of Software Engineering',
      logoDataUrl: '',
    }
  );
  assert.equal(withClearedLogo.logoDataUrl, '');
});

test('universityAdmin builds short codes, ref prefixes, and cross-department analytics accurately', () => {
  assert.equal(buildDepartmentShortCode('Department of Computer Science'), 'CS');
  assert.equal(buildDepartmentShortCode('Department of Electrical Engineering'), 'EE');
  assert.ok(buildDepartmentRefPrefix('UETM', 'SE').startsWith('UETM-SE/'));

  const registry = createDefaultUniversityRegistry(DEFAULT_SETTINGS);
  const departments = [
    { ...registry.departments[0], email: 'cs@uetm.edu.pk', passwordHash: 'abc', active: true },
    {
      ...registry.departments[0],
      id: 'dept-se',
      workspaceId: 'ws-dept-se',
      departmentName: 'Department of Software Engineering',
      email: 'se@uetm.edu.pk',
      passwordHash: 'def',
      active: false,
    },
  ];
  const analytics = computeUniversityAnalytics(departments, {
    [registry.departments[0].workspaceId]: {
      workspaceId: registry.departments[0].workspaceId,
      formsCount: 4,
      activeFormsCount: 3,
      recordsCount: 120,
      verifiedRecordsCount: 95,
      staffCount: 2,
    },
    'ws-dept-se': {
      workspaceId: 'ws-dept-se',
      formsCount: 2,
      activeFormsCount: 1,
      recordsCount: 45,
      verifiedRecordsCount: 30,
      staffCount: 1,
    },
  });

  assert.equal(analytics.totalDepartments, 2);
  assert.equal(analytics.activeDepartments, 1);
  assert.equal(analytics.pausedDepartments, 1);
  assert.equal(analytics.configuredPortals, 2);
  assert.equal(analytics.totalForms, 6);
  assert.equal(analytics.totalRecords, 165);
  assert.equal(analytics.totalVerifiedRecords, 125);
});

test('universityAdmin isolates forms, records, contacts, notes, and config IDs strictly per portal workspace', () => {
  const registry = createDefaultUniversityRegistry(DEFAULT_SETTINGS);
  const central = createUniversityLevelPortalDescriptor(registry.universityBranding);

  assert.equal(isUniversityLevelPortalId(UNIVERSITY_LEVEL_PORTAL_ID), true);
  assert.equal(isUniversityLevelPortalId('dept-primary-cs'), false);
  assert.equal(central.workspaceId, UNIVERSITY_LEVEL_WORKSPACE_ID);
  assert.equal(getWorkspaceConfigDocId(PRIMARY_DEPT_WORKSPACE_ID), 'primary');
  assert.equal(getWorkspaceConfigDocId(UNIVERSITY_LEVEL_WORKSPACE_ID), UNIVERSITY_LEVEL_WORKSPACE_ID);
  assert.equal(getWorkspaceConfigDocId('ws-dept-se-123'), 'ws-dept-se-123');

  const forms = [
    { id: 'f-legacy-cs' }, // legacy without workspaceId -> primary only
    { id: 'f-cs-2', workspaceId: PRIMARY_DEPT_WORKSPACE_ID },
    { id: 'f-se-1', workspaceId: 'ws-dept-se' },
    { id: 'f-uni-convocation', workspaceId: UNIVERSITY_LEVEL_WORKSPACE_ID },
  ];

  assert.deepEqual(
    filterItemsByWorkspaceId(forms, PRIMARY_DEPT_WORKSPACE_ID).map((f) => f.id),
    ['f-legacy-cs', 'f-cs-2']
  );
  assert.deepEqual(
    filterItemsByWorkspaceId(forms, 'ws-dept-se').map((f) => f.id),
    ['f-se-1']
  );
  assert.deepEqual(
    filterItemsByWorkspaceId(forms, UNIVERSITY_LEVEL_WORKSPACE_ID).map((f) => f.id),
    ['f-uni-convocation']
  );

  const records = [
    { id: 'r1', formId: 'f-cs-2' },
    { id: 'r2', formId: 'f-se-1' },
    { id: 'r3', formId: 'f-uni-convocation' },
  ];
  assert.deepEqual(
    filterRecordsByWorkspaceForms(records, new Set(['f-uni-convocation'])).map((r) => r.id),
    ['r3']
  );

  const seContactId = makeWorkspaceScopedDocId('ws-dept-se', 'cnt-101');
  const uniContactId = makeWorkspaceScopedDocId(UNIVERSITY_LEVEL_WORKSPACE_ID, 'cnt-102');
  const primaryContactId = makeWorkspaceScopedDocId(PRIMARY_DEPT_WORKSPACE_ID, 'cnt-legacy');

  assert.equal(primaryContactId, 'cnt-legacy');
  assert.equal(belongsToWorkspaceScopedId(primaryContactId, PRIMARY_DEPT_WORKSPACE_ID), true);
  assert.equal(belongsToWorkspaceScopedId(primaryContactId, 'ws-dept-se'), false);
  assert.equal(belongsToWorkspaceScopedId(seContactId, 'ws-dept-se'), true);
  assert.equal(belongsToWorkspaceScopedId(seContactId, UNIVERSITY_LEVEL_WORKSPACE_ID), false);
  assert.equal(belongsToWorkspaceScopedId(uniContactId, UNIVERSITY_LEVEL_WORKSPACE_ID), true);
});


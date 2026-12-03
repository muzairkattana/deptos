import test from 'node:test';
import assert from 'node:assert/strict';
import { UniversityServerStore } from './universityServerStore.ts';
import {
  generateDepartmentPasswordSalt,
  hashDepartmentPassword,
} from './universityAdmin.ts';

test('UniversityServerStore authenticates department portals, revokes sessions on password/email change or pause', async () => {
  const store = new UniversityServerStore();
  const salt = generateDepartmentPasswordSalt();
  const hash = await hashDepartmentPassword('SE-Portal-2026!', salt);

  const now = new Date().toISOString();
  store.syncRegistry({
    universityBranding: {
      universityName: 'UET Mardan',
      universityShortName: 'UETM',
      tagline: 'Excellence',
      address: 'Charsadda Road, Mardan',
      universityLogoDataUrl: 'data:image/png;base64,UNI_LOGO',
      accentColor: '#1B3B8C',
      lockBrandingForDepartments: true,
      updatedAt: now,
    },
    departments: [
      {
        id: 'dept-se',
        workspaceId: 'ws-dept-se',
        departmentName: 'Department of Software Engineering',
        shortCode: 'SE',
        refPrefix: 'UETM-SE/2026',
        hodName: 'Dr. Usman',
        coordinatorName: 'Engr. Bilal',
        email: 'se.dept@uetm.edu.pk',
        passwordHash: hash,
        passwordSalt: salt,
        credentialVersion: 1,
        active: true,
        allowCustomDepartmentLogo: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
  });

  // Wrong password rejected
  const bad = store.loginDepartment('se.dept@uetm.edu.pk', 'WrongPass');
  assert.equal(bad.ok, false);

  // Valid login succeeds with Bearer token and official University branding
  const ok = store.loginDepartment('SE.Dept@uetm.edu.pk', 'SE-Portal-2026!');
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.session.workspaceId, 'ws-dept-se');
  assert.equal(ok.universityBranding?.universityLogoDataUrl, 'data:image/png;base64,UNI_LOGO');

  // Verify active session
  const verified = store.verifyDepartmentSession(ok.session.token);
  assert.equal(verified.ok, true);

  // University Admin rotates department password & increments credentialVersion -> session revoked immediately
  const nextSalt = generateDepartmentPasswordSalt();
  const nextHash = await hashDepartmentPassword('NewPass#999', nextSalt);
  const syncRes = store.syncRegistry({
    departments: [
      {
        id: 'dept-se',
        workspaceId: 'ws-dept-se',
        departmentName: 'Department of Software Engineering',
        shortCode: 'SE',
        refPrefix: 'UETM-SE/2026',
        hodName: 'Dr. Usman',
        coordinatorName: 'Engr. Bilal',
        email: 'se.new@uetm.edu.pk',
        passwordHash: nextHash,
        passwordSalt: nextSalt,
        credentialVersion: 2,
        active: true,
        allowCustomDepartmentLogo: true,
        createdAt: now,
        updatedAt: new Date().toISOString(),
      },
    ],
  });

  assert.equal(syncRes.revokedSessionCount, 1);
  assert.equal(store.verifyDepartmentSession(ok.session.token).ok, false);

  // Old email fails, new email + password works
  assert.equal(store.loginDepartment('se.dept@uetm.edu.pk', 'SE-Portal-2026!').ok, false);
  assert.equal(store.loginDepartment('se.new@uetm.edu.pk', 'NewPass#999').ok, true);
});

test('UniversityServerStore tracks live University Admin + Department devices, heartbeats, audit logs, and remote single-device revocation', async () => {
  const store = new UniversityServerStore();
  const salt = generateDepartmentPasswordSalt();
  const hash = await hashDepartmentPassword('EE-Portal-2026!', salt);
  const now = new Date().toISOString();

  store.syncRegistry({
    departments: [
      {
        id: 'dept-ee',
        workspaceId: 'ws-dept-ee',
        departmentName: 'Department of Electrical Engineering',
        shortCode: 'EE',
        refPrefix: 'UETM-EE/2026',
        hodName: 'Dr. Kamran',
        coordinatorName: 'Engr. Tariq',
        email: 'ee@uetm.edu.pk',
        passwordHash: hash,
        passwordSalt: salt,
        credentialVersion: 1,
        active: true,
        allowCustomDepartmentLogo: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
  });

  // Register University Admin device heartbeat
  store.heartbeatUniversityDevice({
    sessionId: 'uni_dev_laptop',
    actorId: 'uid-vc',
    actorName: 'Dr. Vice Chancellor',
    actorEmail: 'vc@uetm.edu.pk',
    deviceInfo: {
      deviceLabel: 'Mac',
      deviceType: 'desktop',
      osName: 'macOS 15',
      browserName: 'Chrome',
      batteryLevel: 85,
      batteryCharging: true,
    },
    ipAddress: '10.20.30.1',
  });

  // Login Department Portal with device telemetry
  const loginRes = store.loginDepartment('ee@uetm.edu.pk', 'EE-Portal-2026!', {
    sessionId: 'dept_dev_phone',
    deviceInfo: {
      deviceLabel: 'iPhone',
      deviceType: 'mobile',
      osName: 'iOS 18',
      browserName: 'Safari',
      batteryLevel: 44,
      batteryCharging: false,
      networkType: '5G',
    },
    ipAddress: '182.185.10.22',
  });
  assert.equal(loginRes.ok, true);
  if (!loginRes.ok) return;

  // Heartbeat updates battery
  store.heartbeatDepartmentDevice(
    loginRes.session.token,
    { batteryLevel: 60, batteryCharging: true },
    '182.185.10.22'
  );

  const allDevices = store.listActiveDevices();
  assert.equal(allDevices.length, 2);
  const eeDev = allDevices.find((d) => d.sessionId === 'dept_dev_phone');
  assert.ok(eeDev);
  assert.equal(eeDev.portalTier, 'department');
  assert.equal(eeDev.batteryLevel, 60);
  assert.equal(eeDev.ipAddress, '182.185.10.22');

  // Revoke only that department device by sessionId
  const rev = store.revokeDeviceBySessionId('dept_dev_phone', 'Dr. Vice Chancellor');
  assert.equal(rev.ok, true);
  assert.equal(store.verifyDepartmentSession(loginRes.session.token).ok, false);
  assert.equal(store.listActiveDevices().length, 1);
  assert.ok(store.getAuditLogs(20).some((l) => l.action === 'force_logout'));
});

test('UniversityServerStore isolates workspace snapshots per department and tolerates trimmed login passwords', async () => {
  const store = new UniversityServerStore();
  const salt = generateDepartmentPasswordSalt();
  const hash = await hashDepartmentPassword('CivilPass#2026', salt);

  store.syncRegistry({
    departments: [
      {
        id: 'dept-civil',
        workspaceId: 'ws-dept-civil',
        departmentName: 'Department of Civil Engineering',
        shortCode: 'CE',
        refPrefix: 'UETM-CE/2026',
        hodName: 'Dr. Kamran',
        coordinatorName: 'Engr. Bilal',
        email: 'civil@uetm.edu.pk',
        passwordHash: hash,
        passwordSalt: salt,
        credentialVersion: 1,
        active: true,
        allowCustomDepartmentLogo: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  });

  // Login with stray surrounding spaces around password still succeeds
  const loginWithSpaces = store.loginDepartment('CIVIL@uetm.edu.pk', '  CivilPass#2026  ');
  assert.equal(loginWithSpaces.ok, true);

  // Save isolated snapshot for Civil Engineering and verify foreign-form records are stripped
  store.saveWorkspaceSnapshot('ws-dept-civil', {
    workspaceId: 'ws-dept-civil',
    forms: [
      {
        id: 'form-ce-1',
        title: 'Civil Survey Camp',
        description: '',
        category: 'Registration',
        status: 'Active',
        deadline: '2026-12-31',
        venue: 'Block C',
        maxResponses: null,
        preventDuplicates: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        fields: [],
        announcements: { formal: '', friendly: '', urgent: '' },
      },
    ],
    records: [
      {
        id: 'rec-ce-1',
        formId: 'form-ce-1',
        submittedAt: '2026-01-02T00:00:00.000Z',
        status: 'Verified',
        syncState: 'Synced',
        source: 'local',
        data: { fullName: 'Ali' },
      },
      {
        id: 'rec-foreign-cs',
        formId: 'form-cs-999',
        submittedAt: '2026-01-02T00:00:00.000Z',
        status: 'Verified',
        syncState: 'Synced',
        source: 'local',
        data: { fullName: 'Leak Attempt' },
      },
    ],
    contacts: [],
    notes: [],
    settings: {} as never,
    updatedAt: '2026-01-02T00:00:00.000Z',
  });

  const loaded = store.getWorkspaceSnapshot('ws-dept-civil');
  assert.ok(loaded);
  assert.equal(loaded.forms.length, 1);
  assert.equal(loaded.forms[0].workspaceId, 'ws-dept-civil');
  assert.equal(loaded.records.length, 1);
  assert.equal(loaded.records[0].id, 'rec-ce-1');
  assert.equal(store.getWorkspaceSnapshot('ws-dept-other'), null);
});



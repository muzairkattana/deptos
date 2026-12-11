import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOUD_LOGO_HARD_LIMIT_CHARS,
  isCloudSyncableLogoUrl,
  mergeRemoteBrandingIntoSettings,
  mergeUniversityRegistriesByTimestamp,
  reconcileLogoUpdateIntoRegistry,
} from './logoSync';
import { DEFAULT_SETTINGS } from '../data/seedData';
import { UNIVERSITY_LEVEL_WORKSPACE_ID } from './universityAdmin';
import type { UniversityRegistryState } from '../types';

function makeRegistry(): UniversityRegistryState {
  return {
    universityBranding: {
      universityName: 'UET Mardan',
      universityShortName: 'UETMEvents',
      tagline: 'Official Campus Portal',
      address: 'Mardan',
      universityLogoDataUrl: 'data:image/png;base64,UNI_OLD',
      accentColor: '#1B3B8C',
      lockBrandingForDepartments: true,
      updatedAt: '2026-12-01T10:00:00.000Z',
    },
    departments: [
      {
        id: 'dept-cs',
        workspaceId: 'ws-dept-cs',
        departmentName: 'Computer Science',
        shortCode: 'CS',
        refPrefix: 'UETM/CS/2026',
        hodName: 'Dr. Ali',
        coordinatorName: 'Uzair',
        email: 'cs@uetmardan.edu.pk',
        passwordHash: 'hash1',
        passwordSalt: 'salt1',
        credentialVersion: 1,
        active: true,
        logoDataUrl: 'data:image/png;base64,CS_OLD',
        allowCustomDepartmentLogo: true,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
    ],
    updatedAt: '2026-12-01T10:00:00.000Z',
  };
}

test('isCloudSyncableLogoUrl accepts compressed data URLs and static paths, rejects oversized payloads', () => {
  assert.equal(isCloudSyncableLogoUrl('data:image/webp;base64,AAAA'), true);
  assert.equal(isCloudSyncableLogoUrl('/uet-mardan-logo.png'), true);
  assert.equal(isCloudSyncableLogoUrl(''), false);
  assert.equal(
    isCloudSyncableLogoUrl(`data:image/png;base64,${'A'.repeat(CLOUD_LOGO_HARD_LIMIT_CHARS + 50)}`),
    false
  );
});

test('reconcileLogoUpdateIntoRegistry propagates department logo edits into universityRegistry', () => {
  const reg = makeRegistry();
  const res = reconcileLogoUpdateIntoRegistry(
    reg,
    'ws-dept-cs',
    { logoDataUrl: 'data:image/webp;base64,CS_NEW_LOGO' },
    '2026-12-10T01:00:00.000Z'
  );
  assert.equal(res.changed, true);
  assert.equal(res.changedDeptId, 'dept-cs');
  assert.equal(res.universityBrandingChanged, false);
  assert.equal(res.nextRegistry.departments[0].logoDataUrl, 'data:image/webp;base64,CS_NEW_LOGO');
  assert.equal(res.nextRegistry.departments[0].updatedAt, '2026-12-10T01:00:00.000Z');
});

test('reconcileLogoUpdateIntoRegistry updates universityBranding when university logo changes on central portal', () => {
  const reg = makeRegistry();
  const res = reconcileLogoUpdateIntoRegistry(
    reg,
    UNIVERSITY_LEVEL_WORKSPACE_ID,
    { universityLogoDataUrl: 'data:image/webp;base64,UNI_NEW_LOGO' },
    '2026-12-10T02:00:00.000Z'
  );
  assert.equal(res.changed, true);
  assert.equal(res.universityBrandingChanged, true);
  assert.equal(
    res.nextRegistry.universityBranding.universityLogoDataUrl,
    'data:image/webp;base64,UNI_NEW_LOGO'
  );
});

test('mergeUniversityRegistriesByTimestamp preserves newer online department logo over stale local cache', () => {
  const localReg = makeRegistry();
  const remoteReg: UniversityRegistryState = {
    ...makeRegistry(),
    departments: [
      {
        ...localReg.departments[0],
        passwordHash: '',
        passwordSalt: '',
        logoDataUrl: 'data:image/webp;base64,CS_CLOUD_NEW',
        updatedAt: '2026-12-10T03:00:00.000Z',
      },
    ],
    updatedAt: '2026-12-10T03:00:00.000Z',
  };

  const merged = mergeUniversityRegistriesByTimestamp(localReg, remoteReg);
  assert.equal(merged.departments[0].logoDataUrl, 'data:image/webp;base64,CS_CLOUD_NEW');
  // Local password credentials must remain intact even when remote omits hashes
  assert.equal(merged.departments[0].passwordHash, 'hash1');
  assert.equal(merged.departments[0].passwordSalt, 'salt1');
});

test('mergeRemoteBrandingIntoSettings applies remote department logo update onto active department settings', () => {
  const reg = makeRegistry();
  const prevSettings = {
    ...DEFAULT_SETTINGS,
    departmentId: 'dept-cs',
    departmentName: 'Computer Science',
    logoDataUrl: 'data:image/png;base64,CS_OLD',
    universityLogoDataUrl: 'data:image/png;base64,UNI_OLD',
  };

  const { nextSettings, changed } = mergeRemoteBrandingIntoSettings(
    prevSettings,
    reg.universityBranding,
    {
      ...reg.departments[0],
      logoDataUrl: 'data:image/webp;base64,CS_REMOTE_UPDATED',
    }
  );
  assert.equal(changed, true);
  assert.equal(nextSettings.logoDataUrl, 'data:image/webp;base64,CS_REMOTE_UPDATED');
});

test('UniversityServerStore mirrors workspace department logo updates to master registry and returns live logo in verifyDepartmentSession', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');
  const { UniversityServerStore } = await import('./universityServerStore');
  const { generateDepartmentPasswordSalt, hashDepartmentPassword } = await import('./universityAdmin');

  const tmpFile = path.join(os.tmpdir(), `uni-logo-sync-test-${Date.now()}.json`);
  try {
    const store = new UniversityServerStore(tmpFile);
    const salt = generateDepartmentPasswordSalt();
    const hash = await hashDepartmentPassword('DeptPass123', salt);

    store.syncRegistry({
      universityBranding: makeRegistry().universityBranding,
      departments: [
        {
          ...makeRegistry().departments[0],
          passwordHash: hash,
          passwordSalt: salt,
          logoDataUrl: 'data:image/webp;base64,INITIAL_LOGO',
          updatedAt: '2026-12-10T01:00:00.000Z',
        },
      ],
    });

    const loginRes = store.loginDepartment('cs@uetmardan.edu.pk', 'DeptPass123');
    assert.equal(loginRes.ok, true);
    if (!loginRes.ok) return;

    // 1. Department updates its own logo via workspace snapshot save
    store.saveWorkspaceSnapshot('ws-dept-cs', {
      workspaceId: 'ws-dept-cs',
      forms: [],
      records: [],
      contacts: [],
      notes: [],
      settings: {
        ...DEFAULT_SETTINGS,
        logoDataUrl: 'data:image/webp;base64,DEPT_UPDATED_ONLINE_LOGO',
      },
      updatedAt: '2026-12-10T02:00:00.000Z',
    });

    // 2. Master registry snapshot reflects the updated logo immediately
    const snap = store.getRegistrySnapshot();
    assert.equal(snap.departments[0].logoDataUrl, 'data:image/webp;base64,DEPT_UPDATED_ONLINE_LOGO');

    // 3. Stale local syncRegistry with older timestamp does NOT clobber the newer online logo
    store.syncRegistry({
      departments: [
        {
          ...makeRegistry().departments[0],
          passwordHash: hash,
          passwordSalt: salt,
          logoDataUrl: 'data:image/webp;base64,STALE_OLD_LOGO',
          updatedAt: '2026-12-10T01:00:00.000Z',
        },
      ],
    });
    assert.equal(
      store.getRegistrySnapshot().departments[0].logoDataUrl,
      'data:image/webp;base64,DEPT_UPDATED_ONLINE_LOGO'
    );

    // 4. verifyDepartmentSession returns live department object with the updated logo
    const verified = store.verifyDepartmentSession(loginRes.session.token);
    assert.equal(verified.ok, true);
    if (verified.ok) {
      assert.equal(verified.department.logoDataUrl, 'data:image/webp;base64,DEPT_UPDATED_ONLINE_LOGO');
    }

    // 5. Portal name updates on both Department Portal and University Portal mirror into master registry
    store.saveWorkspaceSnapshot('ws-dept-cs', {
      workspaceId: 'ws-dept-cs',
      forms: [],
      records: [],
      contacts: [],
      notes: [],
      settings: {
        ...DEFAULT_SETTINGS,
        departmentName: 'Department of AI & Computer Science',
        logoDataUrl: 'data:image/webp;base64,DEPT_UPDATED_ONLINE_LOGO',
      },
      updatedAt: '2026-12-10T04:00:00.000Z',
    });
    assert.equal(
      store.getRegistrySnapshot().departments[0].departmentName,
      'Department of AI & Computer Science'
    );

    store.saveWorkspaceSnapshot(UNIVERSITY_LEVEL_WORKSPACE_ID, {
      workspaceId: UNIVERSITY_LEVEL_WORKSPACE_ID,
      forms: [],
      records: [],
      contacts: [],
      notes: [],
      settings: {
        ...DEFAULT_SETTINGS,
        departmentName: 'UET Mardan — Official Events Portal',
      },
      updatedAt: '2026-12-10T05:00:00.000Z',
    });
    assert.equal(
      store.getRegistrySnapshot().universityBranding?.portalName,
      'UET Mardan — Official Events Portal'
    );
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test('reconcileLogoUpdateIntoRegistry syncs editable University Portal name and normalizes legacy Central Portal labels', () => {
  const reg = makeRegistry();
  const res = reconcileLogoUpdateIntoRegistry(
    reg,
    UNIVERSITY_LEVEL_WORKSPACE_ID,
    { departmentName: 'UET Mardan — Student & Campus Portal' },
    '2026-12-11T01:00:00.000Z'
  );
  assert.equal(res.changed, true);
  assert.equal(res.universityBrandingChanged, true);
  assert.equal(
    res.nextRegistry.universityBranding.portalName,
    'UET Mardan — Student & Campus Portal'
  );

  // Legacy Central Portal string automatically normalizes to University Portal
  const legacyRes = reconcileLogoUpdateIntoRegistry(
    reg,
    UNIVERSITY_LEVEL_WORKSPACE_ID,
    { departmentName: 'UET Mardan — Central Portal' },
    '2026-12-11T01:05:00.000Z'
  );
  assert.equal(
    legacyRes.nextRegistry.universityBranding.portalName,
    'UET Mardan — University Portal'
  );
});



import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { DepartmentPortalAccount, DeptSettings, UniversityRegistryState } from '../types';
import { DEFAULT_SETTINGS } from '../data/seedData';
import { UniversityServerStore } from './universityServerStore';
import { mergeUniversityRegistriesByTimestamp } from './logoSync';
import { computeSmartOperationsActions } from './smartOperations';

function makeSettings(departmentName: string): DeptSettings {
  return {
    ...DEFAULT_SETTINGS,
    universityName: 'UET Mardan',
    universityShortName: 'UETM',
    departmentName,
    tagline: 'Excellence',
    address: 'Charsadda Road, Mardan',
    refPrefix: 'CS/2026',
    hodName: 'Dr. HOD',
    adminName: 'Admin',
  };
}

function makeDept(overrides: Partial<DepartmentPortalAccount> = {}): DepartmentPortalAccount {
  return {
    id: 'dept-primary-cs',
    workspaceId: 'ws-primary',
    departmentName: 'Department of Computer Science',
    shortCode: 'CS',
    refPrefix: 'UETM-CS/2026',
    hodName: 'Dr. Khan',
    coordinatorName: 'Coordinator',
    email: 'cs@uetmardan.edu.pk',
    passwordHash: 'abcdef1234567890abcdef1234567890',
    passwordSalt: 'salt1234567890',
    credentialVersion: 1,
    active: true,
    logoDataUrl: '',
    allowCustomDepartmentLogo: true,
    isPrimary: true,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    ...overrides,
  };
}

test('UniversityServerStore.syncRegistry never wipes stored passwordHash/passwordSalt when a hash-stripped registry is posted back', () => {
  const tmpFile = path.join(os.tmpdir(), `deptos-sync-creds-${Date.now()}.json`);
  try {
    const store = new UniversityServerStore(tmpFile);
    const initialDept = makeDept();
    store.syncRegistry({
      departments: [initialDept],
      updatedAt: initialDept.updatedAt,
    });

    // Simulate a fresh browser pulling /api/university/registry (hashes stripped)
    const snapshot = store.getRegistrySnapshot();
    assert.equal(snapshot.departments.length, 1);
    assert.equal('passwordHash' in snapshot.departments[0], false);
    assert.equal(snapshot.departments[0].hasCredentials, true);

    // Even if a client posts that stripped snapshot back to /api/university/sync-registry,
    // the server must preserve its existing passwordHash & passwordSalt
    store.syncRegistry({
      departments: snapshot.departments as unknown as DepartmentPortalAccount[],
      updatedAt: new Date().toISOString(),
    });

    const reloaded = new UniversityServerStore(tmpFile);
    const snapAfter = reloaded.getRegistrySnapshot();
    assert.equal(snapAfter.departments[0].hasCredentials, true);
    const rawDisk = JSON.parse(fs.readFileSync(tmpFile, 'utf8'));
    assert.equal(rawDisk.departments[0].passwordHash, initialDept.passwordHash);
    assert.equal(rawDisk.departments[0].passwordSalt, initialDept.passwordSalt);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test('UniversityServerStore.saveWorkspaceSnapshot prevents a fresh empty browser from overwriting populated workspace data unless allowEmptyOverwrite is true', () => {
  const tmpFile = path.join(os.tmpdir(), `deptos-sync-ws-${Date.now()}.json`);
  try {
    const store = new UniversityServerStore(tmpFile);
    store.saveWorkspaceSnapshot('ws-primary', {
      workspaceId: 'ws-primary',
      forms: [
        {
          id: 'form-1',
          workspaceId: 'ws-primary',
          title: 'AWS Workshop',
          description: '',
          category: 'General',
          status: 'Active',
          deadline: '2026-12-20',
          venue: 'CS Dept',
          maxResponses: null,
          preventDuplicates: true,
          createdAt: '2026-12-10T10:00:00.000Z',
          fields: [],
          announcements: { formal: '', friendly: '', urgent: '' },
        },
      ],
      records: [
        {
          id: 'rec-1',
          formId: 'form-1',
          submittedAt: '2026-12-10T10:05:00.000Z',
          status: 'Verified',
          syncState: 'Synced',
          data: { fullName: 'Ali' },
        },
      ],
      contacts: [],
      notes: [],
      settings: makeSettings('Department of Computer Science'),
      updatedAt: '2026-12-10T10:05:00.000Z',
    });

    // Fresh unhydrated browser pushes empty workspace snapshot -> must NOT clobber forms/records
    const guarded = store.saveWorkspaceSnapshot('ws-primary', {
      workspaceId: 'ws-primary',
      forms: [],
      records: [],
      contacts: [],
      notes: [],
      settings: makeSettings('Department of Computer Science'),
      updatedAt: '2026-12-10T11:00:00.000Z',
    });
    assert.equal(guarded.forms.length, 1);
    assert.equal(guarded.records.length, 1);

    // Explicit deletion of last form passes allowEmptyOverwrite: true -> allowed to become empty
    const cleared = store.saveWorkspaceSnapshot(
      'ws-primary',
      {
        workspaceId: 'ws-primary',
        forms: [],
        records: [],
        contacts: [],
        notes: [],
        settings: makeSettings('Department of Computer Science'),
        updatedAt: '2026-12-10T11:05:00.000Z',
      },
      { allowEmptyOverwrite: true }
    );
    assert.equal(cleared.forms.length, 0);
    assert.equal(cleared.records.length, 0);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test('mergeUniversityRegistriesByTimestamp fills missing password hashes from cloud snapshot even when timestamps match and suppresses false missing-credentials alerts', () => {
  const baseBranding = {
    universityName: 'UET Mardan',
    universityShortName: 'UETM',
    tagline: 'Excellence',
    address: 'Mardan',
    universityLogoDataUrl: '',
    accentColor: '#1B3B8C',
    lockBrandingForDepartments: true,
    updatedAt: '2026-12-10T10:00:00.000Z',
  };

  // Fresh browser first received hash-stripped server snapshot
  const localAfterServerPull: UniversityRegistryState = {
    universityBranding: baseBranding,
    departments: [
      makeDept({
        passwordHash: '',
        passwordSalt: '',
        hasCredentials: true,
        updatedAt: '2026-12-10T10:00:00.000Z',
      }),
    ],
    updatedAt: '2026-12-10T10:00:00.000Z',
  };

  // Smart Operations must NOT falsely claim credentials are missing when hasCredentials is true
  const actionsBeforeCloud = computeSmartOperationsActions({
    forms: [],
    records: [],
    departments: localAfterServerPull.departments,
    isUniversityAdmin: true,
  });
  assert.equal(
    actionsBeforeCloud.some((a) => a.id === 'smart-uni-missing-creds'),
    false
  );

  // Cloud Firestore snapshot arrives with identical updatedAt and real passwordHash/passwordSalt
  const cloudReg: UniversityRegistryState = {
    universityBranding: baseBranding,
    departments: [
      makeDept({
        passwordHash: 'realhash999',
        passwordSalt: 'realsalt999',
        updatedAt: '2026-12-10T10:00:00.000Z',
      }),
    ],
    updatedAt: '2026-12-10T10:00:00.000Z',
  };

  const merged = mergeUniversityRegistriesByTimestamp(localAfterServerPull, cloudReg);
  assert.equal(merged.departments[0].passwordHash, 'realhash999');
  assert.equal(merged.departments[0].passwordSalt, 'realsalt999');
  assert.equal(merged.departments[0].hasCredentials, true);
});

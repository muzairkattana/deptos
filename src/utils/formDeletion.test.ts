import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types.ts';
import {
  applyFormDeletionState,
  buildFormDeletionSummary,
  isFormRecentlyDeleted,
  pruneExpiredFormTombstones,
  reconcileRemoteFormsWithDeletions,
  reconcileRemoteRecordsWithDeletions,
} from './formDeletion.ts';

function makeForm(id: string, title: string): DeptForm {
  return {
    id,
    title,
    description: 'Test form',
    category: 'Event',
    status: 'Active',
    deadline: '2026-12-31',
    venue: 'Main Hall',
    createdAt: '2026-12-01T00:00:00.000Z',
    fields: [],
    announcements: { formal: '', friendly: '', urgent: '' },
  };
}

function makeRecord(id: string, formId: string): FormRecord {
  return {
    id,
    formId,
    submittedAt: '2026-12-02T10:00:00.000Z',
    status: 'Verified',
    syncState: 'Synced',
    data: { fullName: 'Student' },
  };
}

test('applyFormDeletionState deletes the target form, its linked records, and selects the adjacent form', () => {
  const forms = [
    makeForm('form-1', 'Orientation'),
    makeForm('form-2', 'AI Workshop'),
    makeForm('form-3', 'Hackathon'),
  ];
  const records = [
    makeRecord('rec-1', 'form-1'),
    makeRecord('rec-2', 'form-2'),
    makeRecord('rec-3', 'form-2'),
    makeRecord('rec-4', 'form-3'),
  ];

  const result = applyFormDeletionState(forms, records, 'form-2', 'form-2');
  assert.equal(result.deletedForm?.id, 'form-2');
  assert.deepEqual(
    result.nextForms.map((f) => f.id),
    ['form-1', 'form-3']
  );
  assert.deepEqual(result.deletedRecordIds, ['rec-2', 'rec-3']);
  assert.deepEqual(
    result.nextRecords.map((r) => r.id),
    ['rec-1', 'rec-4']
  );
  assert.equal(result.nextSelectedFormId, 'form-3');

  // Deleting the last remaining form clears selectedFormId cleanly
  const singleResult = applyFormDeletionState([forms[0]], [records[0]], 'form-1', 'form-1');
  assert.equal(singleResult.nextForms.length, 0);
  assert.equal(singleResult.nextRecords.length, 0);
  assert.equal(singleResult.nextSelectedFormId, '');
});

test('applyFormDeletionState preserves selectedFormId when deleting a non-selected form', () => {
  const forms = [makeForm('form-1', 'Orientation'), makeForm('form-2', 'AI Workshop')];
  const result = applyFormDeletionState(forms, [], 'form-1', 'form-2');
  assert.equal(result.nextSelectedFormId, 'form-1');
  assert.deepEqual(
    result.nextForms.map((f) => f.id),
    ['form-1']
  );
});

test('tombstone helpers block recent cloud echoes and prune expired tombstones', () => {
  const tombstones = new Map<string, number>([
    ['form-recent', 100_000],
    ['form-old', 10_000],
  ]);

  assert.equal(isFormRecentlyDeleted('form-recent', tombstones, 120_000, 60_000), true);
  assert.equal(isFormRecentlyDeleted('form-old', tombstones, 120_000, 60_000), false);
  assert.equal(isFormRecentlyDeleted('form-unknown', tombstones, 120_000, 60_000), false);

  pruneExpiredFormTombstones(tombstones, 120_000, 60_000);
  assert.equal(tombstones.has('form-recent'), true);
  assert.equal(tombstones.has('form-old'), false);
});

test('buildFormDeletionSummary reports exact submission count and certificate removal details', () => {
  const form = {
    ...makeForm('form-9', 'Annual Tech Expo'),
    certificateConfig: {
      enabled: true,
      autoSendOnSubmit: false,
      templateDataUrl: 'data:image/png;base64,abc',
      nameFieldId: 'fullName',
      regFieldId: 'regNo',
      emailFieldId: 'email',
      subjectTemplate: 'Certificate',
      bodyTemplate: 'Congrats',
      layout: { nameX: 50, nameY: 50, fontSize: 28, fontColor: '#000', fontFamily: 'serif' },
    } as unknown as NonNullable<DeptForm['certificateConfig']>,
  };

  const summary = buildFormDeletionSummary(form, 4);
  assert.match(summary.title, /Delete Form/);
  assert.match(summary.description, /Annual Tech Expo/);
  assert.equal(summary.details.length, 4);
  assert.match(summary.details[1], /4 participant records/);
  assert.match(summary.details[3], /Certificate setup/);
});

test('reconcileRemoteFormsWithDeletions permanently removes remotely deleted forms even when remote snapshot is empty', () => {
  const f1 = makeForm('form-a', 'Event A');
  const f2 = makeForm('form-b', 'Event B');
  const prevKnown = new Set(['form-a', 'form-b']);

  // Remote snapshot returns only form-a (form-b was deleted on another device)
  const step1 = reconcileRemoteFormsWithDeletions({
    localForms: [f1, f2],
    remoteForms: [f1],
    previouslyKnownRemoteFormIds: prevKnown,
    permanentDeletedFormIds: new Set(),
    recentlyDeletedMap: new Map(),
    lastLocalFormEditMap: new Map(),
    workspaceId: 'ws-university-central',
    mergeExisting: (_existing, remote) => remote,
    now: 200_000,
  });

  assert.equal(step1.changed, true);
  assert.deepEqual(step1.removedFormIds, ['form-b']);
  assert.deepEqual(step1.nextForms.map((f) => f.id), ['form-a']);

  // Remote snapshot returns empty [] (final form form-a deleted on another device)
  const step2 = reconcileRemoteFormsWithDeletions({
    localForms: step1.nextForms,
    remoteForms: [],
    previouslyKnownRemoteFormIds: step1.nextKnownRemoteFormIds,
    permanentDeletedFormIds: new Set(['form-b']),
    recentlyDeletedMap: new Map(),
    lastLocalFormEditMap: new Map(),
    workspaceId: 'ws-university-central',
    mergeExisting: (_existing, remote) => remote,
    now: 210_000,
  });

  assert.equal(step2.changed, true);
  assert.deepEqual(step2.removedFormIds, ['form-a']);
  assert.equal(step2.nextForms.length, 0);
});

test('reconcileRemoteRecordsWithDeletions removes records whose parent form was deleted or removed remotely', () => {
  const r1 = makeRecord('rec-1', 'form-a');
  const r2 = makeRecord('rec-2', 'form-deleted');
  const recResult = reconcileRemoteRecordsWithDeletions({
    localRecords: [r1, r2],
    remoteRecords: [r1],
    previouslyKnownRemoteRecordIds: new Set(['rec-1', 'rec-2']),
    permanentDeletedFormIds: new Set(['form-deleted']),
    lastLocalRecordEditMap: new Map(),
    now: 250_000,
  });

  assert.equal(recResult.changed, true);
  assert.deepEqual(recResult.nextRecords.map((r) => r.id), ['rec-1']);
});

test('SharedFormStore permanently purges deleted form from student lookup and prevents resurrection when registering in another form', async () => {
  const { SharedFormStore } = await import('./sharedFormStore.ts');
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');

  const tmpDir = path.join(os.tmpdir(), `shared-form-del-test-${Date.now()}`);
  try {
    const store = new SharedFormStore(tmpDir);
    const branding = {
      universityName: 'UET Mardan',
      departmentName: 'Computer Science',
      tagline: 'Events',
      address: 'Mardan',
      logoDataUrl: '',
      universityLogoDataUrl: '',
      refPrefix: 'CS/2026',
      accentColor: '#1B3B8C',
    };
    const formA: DeptForm = {
      ...makeForm('form-old-deleted', 'Old Seminar'),
      fields: [
        { id: 'fullName', label: 'Full Name', type: 'text', required: true },
        { id: 'regNo', label: 'Registration No', type: 'text', required: true },
      ],
    };
    const formB: DeptForm = {
      ...makeForm('form-new-active', 'New Coding Contest'),
      fields: [
        { id: 'fullName', label: 'Full Name', type: 'text', required: true },
        { id: 'regNo', label: 'Registration No', type: 'text', required: true },
      ],
    };

    store.upsertPublicForm({ workspaceId: 'ws-cs', form: formA, branding });
    store.upsertPublicForm({ workspaceId: 'ws-cs', form: formB, branding });

    const subA = store.submitPublicEntry({
      formId: formA.id,
      orgId: 'ws-cs',
      data: { fullName: 'Muhammad Uzair', regNo: '23mdbcs468' },
    });
    assert.equal(subA.ok, true);

    store.upsertStudentIndexEntries([
      {
        recordId: subA.ok ? subA.record.id : 'rec-a',
        formId: formA.id,
        workspaceId: 'ws-cs',
        portalLabel: 'Computer Science',
        formTitle: formA.title,
        category: 'Event',
        venue: 'Main Hall',
        deadline: '2026-12-31',
        submittedAt: '2026-12-02T10:00:00.000Z',
        studentName: 'Muhammad Uzair',
        regNo: '23mdbcs468',
        email: 'student@uetmardan.edu.pk',
        department: 'Computer Science',
        semester: '7th',
        verificationStatus: 'Verified',
        verificationCode: 'CS-1001',
        safeData: { fullName: 'Muhammad Uzair', regNo: '23mdbcs468' },
      },
    ]);

    assert.equal(store.lookupStudentRegistrations('23mdbcs468').length, 1);

    // Permanently delete Form A
    store.deleteForm('ws-cs', formA.id);
    assert.equal(store.getPublicForm(formA.id), null);
    assert.equal(store.getDeletedFormIds().includes(formA.id), true);
    assert.equal(store.lookupStudentRegistrations('23mdbcs468').length, 0);

    // Stale client attempts to re-publish Form A & re-sync its studentIndex entry — must be blocked
    store.upsertPublicForm({ workspaceId: 'ws-cs', form: formA, branding });
    const upsertedDeleted = store.upsertStudentIndexEntries([
      {
        recordId: 'rec-stale-a',
        formId: formA.id,
        workspaceId: 'ws-cs',
        portalLabel: 'Computer Science',
        formTitle: formA.title,
        category: 'Event',
        venue: 'Main Hall',
        deadline: '2026-12-31',
        submittedAt: '2026-12-02T10:00:00.000Z',
        studentName: 'Muhammad Uzair',
        regNo: '23mdbcs468',
        email: 'student@uetmardan.edu.pk',
        department: 'Computer Science',
        semester: '7th',
        verificationStatus: 'Verified',
        verificationCode: 'CS-1001',
        safeData: { fullName: 'Muhammad Uzair', regNo: '23mdbcs468' },
      },
    ]);
    assert.equal(upsertedDeleted, 0);
    assert.equal(store.getPublicForm(formA.id), null);

    // Register the same student in another form (Form B) — lookup must return ONLY Form B
    const subB = store.submitPublicEntry({
      formId: formB.id,
      orgId: 'ws-cs',
      data: { fullName: 'Muhammad Uzair', regNo: '23mdbcs468' },
    });
    assert.equal(subB.ok, true);

    const results = store.lookupStudentRegistrations('23mdbcs468');
    assert.equal(results.length, 1);
    assert.equal(results[0].entry.formId, formB.id);
  } finally {
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UniversityServerStore scrubs deleted forms across ALL workspaces and rejects stale snapshots', async () => {
  const { UniversityServerStore } = await import('./universityServerStore.ts');
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');

  const tmpFile = path.join(os.tmpdir(), `univ-store-del-test-${Date.now()}.json`);
  try {
    const store = new UniversityServerStore(tmpFile);
    const fDel = makeForm('form-del-x', 'Deleted Form');
    const fKeep = makeForm('form-keep-y', 'Active Form');
    const rDel = makeRecord('rec-del-1', fDel.id);
    const rKeep = makeRecord('rec-keep-1', fKeep.id);
    const dummySettings = {
      universityName: 'UET Mardan',
      departmentName: 'CS',
    } as unknown as import('../types.ts').DeptSettings;

    store.saveWorkspaceSnapshot('ws-1', {
      workspaceId: 'ws-1',
      forms: [fDel, fKeep],
      records: [rDel, rKeep],
      contacts: [],
      notes: [],
      settings: dummySettings,
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    store.saveWorkspaceSnapshot('ws-2', {
      workspaceId: 'ws-2',
      forms: [fDel],
      records: [rDel],
      contacts: [],
      notes: [],
      settings: dummySettings,
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    store.deleteFormFromWorkspace('ws-1', fDel.id);
    assert.equal(store.getDeletedFormIds().includes(fDel.id), true);
    assert.deepEqual(
      store.getWorkspaceSnapshot('ws-1')?.forms.map((f) => f.id),
      [fKeep.id]
    );
    assert.deepEqual(store.getWorkspaceSnapshot('ws-2')?.forms, []);
    assert.deepEqual(store.getWorkspaceSnapshot('ws-2')?.records, []);

    // Stale device attempting to re-save fDel must have it stripped out
    const saved = store.saveWorkspaceSnapshot('ws-1', {
      workspaceId: 'ws-1',
      forms: [fDel, fKeep],
      records: [rDel, rKeep],
      contacts: [],
      notes: [],
      settings: dummySettings,
      updatedAt: '2026-12-03T00:00:00.000Z',
    });
    assert.deepEqual(
      saved.forms.map((f) => f.id),
      [fKeep.id]
    );
    assert.deepEqual(
      saved.records.map((r) => r.formId),
      [fKeep.id]
    );
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});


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

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isPermissionDeniedError,
  upsertImmutableCreatedAtDoc,
} from './firestoreWriteQueue';

test('upsertImmutableCreatedAtDoc serializes overlapping creates so second write updates instead of colliding', async () => {
  let exists = false;
  const events: string[] = [];

  const runPublish = () =>
    upsertImmutableCreatedAtDoc({
      docPath: 'publicForms/form-cert-race',
      checkExists: async () => exists,
      create: async () => {
        events.push('create:start');
        await new Promise((r) => setTimeout(r, 25));
        if (exists) {
          throw new Error('FirebaseError: Missing or insufficient permissions.');
        }
        exists = true;
        events.push('create:done');
      },
      update: async () => {
        events.push('update:done');
      },
    });

  const [first, second] = await Promise.all([runPublish(), runPublish()]);
  assert.equal(first, 'created');
  assert.equal(second, 'updated');
  assert.deepEqual(events, ['create:start', 'create:done', 'update:done']);
});

test('upsertImmutableCreatedAtDoc recovers with update when another tab creates the doc mid-flight', async () => {
  let exists = false;
  let updated = false;

  const result = await upsertImmutableCreatedAtDoc({
    docPath: 'publicForms/form-cert-crosstab',
    checkExists: async () => exists,
    create: async () => {
      // Simulate another tab creating the doc before our setDoc lands
      exists = true;
      throw new Error('FirebaseError: Missing or insufficient permissions.');
    },
    update: async () => {
      updated = true;
    },
  });

  assert.equal(result, 'updated');
  assert.equal(updated, true);
});

test('upsertImmutableCreatedAtDoc rethrows real permission-denied errors when doc still does not exist', async () => {
  assert.equal(isPermissionDeniedError(new Error('Missing or insufficient permissions.')), true);
  assert.equal(isPermissionDeniedError(new Error('network offline')), false);

  await assert.rejects(
    () =>
      upsertImmutableCreatedAtDoc({
        docPath: 'publicForms/form-cert-denied',
        checkExists: async () => false,
        create: async () => {
          throw new Error('Missing or insufficient permissions.');
        },
        update: async () => {
          throw new Error('should not be called');
        },
      }),
    /Missing or insufficient permissions/
  );
});

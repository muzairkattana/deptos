import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveGlobalSelectedFormId } from './selectedFormState';

test('resolveGlobalSelectedFormId keeps current selection when still valid', () => {
  const forms = [
    { id: 'f1', status: 'Active' as const },
    { id: 'f2', status: 'Active' as const },
    { id: 'f3', status: 'Closed' as const },
  ];
  assert.equal(
    resolveGlobalSelectedFormId({
      forms,
      currentSelectedFormId: 'f2',
      persistedFormId: 'f1',
    }),
    'f2'
  );
});

test('resolveGlobalSelectedFormId restores persisted form across reload or tab switches', () => {
  const forms = [
    { id: 'f1', status: 'Active' as const },
    { id: 'f2', status: 'Active' as const },
  ];
  assert.equal(
    resolveGlobalSelectedFormId({
      forms,
      currentSelectedFormId: '',
      persistedFormId: 'f2',
    }),
    'f2'
  );
});

test('resolveGlobalSelectedFormId falls back to first Active form if persisted ID was deleted', () => {
  const forms = [
    { id: 'f-closed', status: 'Closed' as const },
    { id: 'f-active', status: 'Active' as const },
  ];
  assert.equal(
    resolveGlobalSelectedFormId({
      forms,
      currentSelectedFormId: 'deleted-id',
      persistedFormId: 'also-deleted',
    }),
    'f-active'
  );
  assert.equal(resolveGlobalSelectedFormId({ forms: [], currentSelectedFormId: 'f1' }), '');
});

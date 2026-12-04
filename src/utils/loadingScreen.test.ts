import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSystemLoadingDescriptor,
  resolveBootLoadingMode,
  type SystemLoadingMode,
} from './loadingScreen';

test('resolveBootLoadingMode prioritizes public routes over default workspace boot', () => {
  assert.equal(
    resolveBootLoadingMode({
      hasPublicForm: true,
      hasVerifyPass: false,
      hasQueryDesk: false,
    }),
    'public-form'
  );
  assert.equal(
    resolveBootLoadingMode({
      hasPublicForm: false,
      hasVerifyPass: true,
      hasQueryDesk: false,
    }),
    'verify'
  );
  assert.equal(
    resolveBootLoadingMode({
      hasPublicForm: false,
      hasVerifyPass: false,
      hasQueryDesk: true,
    }),
    'query'
  );
  assert.equal(
    resolveBootLoadingMode({
      hasPublicForm: false,
      hasVerifyPass: false,
      hasQueryDesk: false,
    }),
    'workspace'
  );
});

test('every SystemLoadingMode returns non-empty institutional copy and 3 concise system details', () => {
  const modes: SystemLoadingMode[] = [
    'workspace',
    'auth',
    'public-form',
    'verify',
    'query',
  ];

  for (const mode of modes) {
    const desc = getSystemLoadingDescriptor(mode);
    assert.equal(desc.mode, mode);
    assert.ok(desc.heading.trim().length > 4);
    assert.ok(desc.subtitle.trim().length > 10);
    assert.ok(desc.stageLabel.trim().length > 10);
    assert.equal(desc.details.length, 3);
    for (const item of desc.details) {
      assert.match(item.index, /^0[1-3]$/);
      assert.ok(item.title.trim().length > 2);
      assert.ok(item.detail.trim().length > 2);
    }
  }
});

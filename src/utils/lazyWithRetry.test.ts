import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attemptSafeChunkReload,
  CHUNK_RELOAD_COOLDOWN_MS,
  isDynamicImportChunkError,
} from './lazyWithRetry';

test('isDynamicImportChunkError detects stale Vite/Vercel dynamic module errors only', () => {
  assert.equal(
    isDynamicImportChunkError(
      new TypeError(
        'Failed to fetch dynamically imported module: https://deptos-uetm.vercel.app/assets/RecordsView-D_jzJu43.js'
      )
    ),
    true
  );
  assert.equal(
    isDynamicImportChunkError(new Error('Importing a module script failed.')),
    true
  );
  assert.equal(
    isDynamicImportChunkError(new Error('Loading chunk 42 failed.')),
    true
  );
  assert.equal(
    isDynamicImportChunkError(new Error('Cannot read properties of undefined')),
    false
  );
  assert.equal(isDynamicImportChunkError(null), false);
});

test('attemptSafeChunkReload reloads once and prevents infinite reload loops within cooldown', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  let reloadCount = 0;
  const first = attemptSafeChunkReload({
    now: 100_000,
    storage: mockStorage,
    reload: () => {
      reloadCount += 1;
    },
  });
  assert.equal(first, true);
  assert.equal(reloadCount, 1);

  // Second attempt within cooldown should NOT trigger another reload
  const second = attemptSafeChunkReload({
    now: 105_000,
    storage: mockStorage,
    reload: () => {
      reloadCount += 1;
    },
  });
  assert.equal(second, false);
  assert.equal(reloadCount, 1);

  // Attempt after cooldown expires should be allowed again
  const third = attemptSafeChunkReload({
    now: 100_000 + CHUNK_RELOAD_COOLDOWN_MS + 100,
    storage: mockStorage,
    reload: () => {
      reloadCount += 1;
    },
  });
  assert.equal(third, true);
  assert.equal(reloadCount, 2);
});

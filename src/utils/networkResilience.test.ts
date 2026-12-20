import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeJitteredBackoffMs,
  createSingleFlight,
  isRetryableHttpStatus,
  isTransientNetworkError,
  NetworkUnavailableError,
  resilientFetch,
} from './networkResilience';

test('computeJitteredBackoffMs respects Retry-After and bounds delay safely', () => {
  assert.equal(computeJitteredBackoffMs({ attempt: 0, retryAfterHeader: '2' }), 2000);
  assert.equal(computeJitteredBackoffMs({ attempt: 0, retryAfterHeader: '600' }), 8000);
  const d0 = computeJitteredBackoffMs({ attempt: 0, baseDelayMs: 200, maxDelayMs: 2000, random: () => 0 });
  const d2 = computeJitteredBackoffMs({ attempt: 2, baseDelayMs: 200, maxDelayMs: 2000, random: () => 1 });
  assert.equal(d0, 100);
  assert.equal(d2, 800);
});

test('isRetryableHttpStatus retries only transient statuses and never auth/client errors', () => {
  assert.equal(isRetryableHttpStatus(408), true);
  assert.equal(isRetryableHttpStatus(429), true);
  assert.equal(isRetryableHttpStatus(502), true);
  assert.equal(isRetryableHttpStatus(503), true);
  assert.equal(isRetryableHttpStatus(504), true);

  assert.equal(isRetryableHttpStatus(400), false);
  assert.equal(isRetryableHttpStatus(401), false);
  assert.equal(isRetryableHttpStatus(403), false);
  assert.equal(isRetryableHttpStatus(404), false);
  assert.equal(isRetryableHttpStatus(413), false);
  assert.equal(isRetryableHttpStatus(422), false);
});

test('resilientFetch fast-fails immediately when offline', async () => {
  let called = false;
  await assert.rejects(
    resilientFetch(
      '/api/health',
      {},
      {
        isOffline: () => true,
        fetchImpl: async () => {
          called = true;
          return new Response('ok');
        },
      }
    ),
    (err: unknown) => err instanceof NetworkUnavailableError && err.code === 'offline'
  );
  assert.equal(called, false);
});

test('resilientFetch retries transient GET failures and succeeds without retrying POST', async () => {
  let getAttempts = 0;
  const getRes = await resilientFetch(
    '/api/public-forms/deleted-ids',
    { method: 'GET' },
    {
      retries: 2,
      baseDelayMs: 5,
      maxDelayMs: 10,
      isOffline: () => false,
      fetchImpl: async () => {
        getAttempts += 1;
        if (getAttempts === 1) {
          return new Response('busy', { status: 503 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    }
  );
  assert.equal(getRes.status, 200);
  assert.equal(getAttempts, 2);

  // Non-idempotent POST must NOT retry automatically on 503
  let postAttempts = 0;
  const postRes = await resilientFetch(
    '/api/brevo/send-single',
    { method: 'POST', body: '{}' },
    {
      retries: 3,
      baseDelayMs: 5,
      isOffline: () => false,
      fetchImpl: async () => {
        postAttempts += 1;
        return new Response('busy', { status: 503 });
      },
    }
  );
  assert.equal(postRes.status, 503);
  assert.equal(postAttempts, 1);
});

test('resilientFetch aborts stalled requests on timeout and never retries 401/403', async () => {
  let authAttempts = 0;
  const authRes = await resilientFetch(
    '/api/university/registry',
    { method: 'GET' },
    {
      retries: 2,
      baseDelayMs: 5,
      isOffline: () => false,
      fetchImpl: async () => {
        authAttempts += 1;
        return new Response('unauthorized', { status: 401 });
      },
    }
  );
  assert.equal(authRes.status, 401);
  assert.equal(authAttempts, 1);

  await assert.rejects(
    resilientFetch(
      '/api/slow',
      { method: 'GET' },
      {
        retries: 0,
        timeoutMs: 30,
        strictTimeout: true,
        isOffline: () => false,
        fetchImpl: async (_url, init) =>
          await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
          }),
      }
    ),
    (err: unknown) => err instanceof NetworkUnavailableError && err.code === 'timeout'
  );
});

test('createSingleFlight deduplicates concurrent identical calls', async () => {
  const flight = createSingleFlight<number>();
  let executions = 0;
  const work = () =>
    flight('same-key', async () => {
      executions += 1;
      await new Promise((r) => setTimeout(r, 15));
      return 42;
    });
  const [a, b, c] = await Promise.all([work(), work(), work()]);
  assert.equal(a, 42);
  assert.equal(b, 42);
  assert.equal(c, 42);
  assert.equal(executions, 1);
});

test('isTransientNetworkError classifies flaky network messages cleanly', () => {
  assert.equal(isTransientNetworkError(new NetworkUnavailableError('offline', 'Offline')), true);
  assert.equal(isTransientNetworkError(new TypeError('Failed to fetch')), true);
  assert.equal(isTransientNetworkError(new Error('Request timed out')), true);
  assert.equal(isTransientNetworkError(new Error('Invalid email address')), false);
});

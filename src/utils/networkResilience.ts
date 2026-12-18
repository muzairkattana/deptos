/**
 * Resilient networking utilities engineered for slow, flaky, or congested
 * university Wi-Fi / mobile networks without compromising security:
 * - Bounded per-request AbortController timeouts (no forever-hanging spinners)
 * - Exponential backoff + full jitter retries strictly for idempotent requests
 *   (GET/HEAD/OPTIONS) unless a caller explicitly marks a mutation as safe/idempotent
 * - Never retries client/auth errors (400/401/403/404/413/422)
 * - Respects Retry-After headers (capped safely)
 * - Fast-fails immediately when browser reports offline
 * - Single-flight deduplication for concurrent identical GET reads
 * - Network quality detection (offline / slow / online) via Network Information API
 */

export type NetworkQuality = 'online' | 'slow' | 'offline';

export interface NetworkProfile {
  isOnline: boolean;
  isSlow: boolean;
  quality: NetworkQuality;
  effectiveType: string | null;
  saveData: boolean;
  rttMs: number | null;
  downlinkMbps: number | null;
}

interface NetworkConnectionLike {
  effectiveType?: string;
  saveData?: boolean;
  rtt?: number;
  downlink?: number;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

const DEFAULT_TIMEOUT_MS = 12_000;
const SLOW_NETWORK_TIMEOUT_MS = 22_000;
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const RETRYABLE_STATUS_CODES = new Set([408, 429, 502, 503, 504]);
const MAX_RETRY_AFTER_MS = 8_000;

function getNavigatorConnection(): NetworkConnectionLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & {
    connection?: NetworkConnectionLike;
    mozConnection?: NetworkConnectionLike;
    webkitConnection?: NetworkConnectionLike;
  };
  return nav.connection || nav.mozConnection || nav.webkitConnection || null;
}

export function getNetworkProfile(): NetworkProfile {
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  if (!isOnline) {
    return {
      isOnline: false,
      isSlow: false,
      quality: 'offline',
      effectiveType: 'none',
      saveData: false,
      rttMs: null,
      downlinkMbps: 0,
    };
  }
  const conn = getNavigatorConnection();
  const effectiveType =
    typeof conn?.effectiveType === 'string' && conn.effectiveType.trim()
      ? conn.effectiveType.toLowerCase()
      : null;
  const saveData = Boolean(conn?.saveData);
  const rttMs = typeof conn?.rtt === 'number' && Number.isFinite(conn.rtt) ? conn.rtt : null;
  const downlinkMbps =
    typeof conn?.downlink === 'number' && Number.isFinite(conn.downlink) ? conn.downlink : null;

  const isSlow =
    saveData ||
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    effectiveType === '3g' ||
    (rttMs !== null && rttMs >= 450) ||
    (downlinkMbps !== null && downlinkMbps > 0 && downlinkMbps < 1.0);

  return {
    isOnline: true,
    isSlow,
    quality: isSlow ? 'slow' : 'online',
    effectiveType,
    saveData,
    rttMs,
    downlinkMbps,
  };
}

export function subscribeNetworkProfile(listener: (profile: NetworkProfile) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const emit = () => listener(getNetworkProfile());
  window.addEventListener('online', emit);
  window.addEventListener('offline', emit);
  const conn = getNavigatorConnection();
  conn?.addEventListener?.('change', emit);
  return () => {
    window.removeEventListener('online', emit);
    window.removeEventListener('offline', emit);
    conn?.removeEventListener?.('change', emit);
  };
}

export function computeAdaptiveTimeoutMs(baseMs = DEFAULT_TIMEOUT_MS): number {
  const profile = getNetworkProfile();
  if (profile.isSlow) {
    return Math.max(baseMs, Math.min(SLOW_NETWORK_TIMEOUT_MS, Math.round(baseMs * 1.75)));
  }
  return baseMs;
}

export function computeJitteredBackoffMs(params: {
  attempt: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  retryAfterHeader?: string | null;
  random?: () => number;
}): number {
  const { retryAfterHeader } = params;
  if (retryAfterHeader) {
    const asSeconds = Number(retryAfterHeader.trim());
    if (Number.isFinite(asSeconds) && asSeconds >= 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.round(asSeconds * 1000));
    }
    const asDate = Date.parse(retryAfterHeader);
    if (Number.isFinite(asDate)) {
      const delta = asDate - Date.now();
      if (delta > 0) return Math.min(MAX_RETRY_AFTER_MS, delta);
    }
  }
  const base = params.baseDelayMs ?? 300;
  const max = params.maxDelayMs ?? 4_000;
  const exp = Math.min(max, base * Math.pow(2, Math.max(0, params.attempt)));
  const rand = params.random ?? secureRandomUnit;
  // Equal jitter prevents thundering-herd retry bursts while avoiding 0ms hot loops
  return Math.round(exp * (0.5 + 0.5 * Math.min(1, Math.max(0, rand()))));
}

function secureRandomUnit(): number {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    return arr[0] / 0xffffffff;
  }
  return 0.5;
}

export function isRetryableHttpStatus(status: number): boolean {
  return RETRYABLE_STATUS_CODES.has(status);
}

export function isOfflineBrowserError(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export class NetworkUnavailableError extends Error {
  readonly code: 'offline' | 'timeout';
  constructor(code: 'offline' | 'timeout', message: string) {
    super(message);
    this.name = 'NetworkUnavailableError';
    this.code = code;
  }
}

export interface ResilientFetchOptions {
  /** Per-attempt timeout in ms (scaled gently upward on detected slow 2G/3G links). */
  timeoutMs?: number;
  /** Disable adaptive slow-network timeout scaling. */
  strictTimeout?: boolean;
  /** Number of retries after initial failure (default: 2 for GET/HEAD/OPTIONS, 0 for mutations). */
  retries?: number;
  /** Explicitly opt a non-GET request into retrying (only for idempotent endpoints/upserts). */
  retryUnsafe?: boolean;
  /** Base exponential backoff delay in ms. */
  baseDelayMs?: number;
  /** Maximum backoff delay in ms. */
  maxDelayMs?: number;
  /** Optional custom fetch implementation (useful for unit tests). */
  fetchImpl?: typeof fetch;
  /** Optional offline check override (useful for unit tests). */
  isOffline?: () => boolean;
}

function sleep(ms: number, externalSignal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (externalSignal?.aborted) {
      reject(externalSignal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      externalSignal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(externalSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    externalSignal?.addEventListener('abort', onAbort, { once: true });
  });
}

function combineAbortSignals(
  externalSignal: AbortSignal | null | undefined,
  timeoutMs: number
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new NetworkUnavailableError('timeout', 'Request timed out on slow connection.'));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort(externalSignal.reason ?? new DOMException('Aborted', 'AbortError'));
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

/**
 * Drop-in resilient wrapper around `fetch` with timeouts, offline fast-fail,
 * and safe jittered retries for transient drops on campus networks.
 */
export async function resilientFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: ResilientFetchOptions = {}
): Promise<Response> {
  const fetchFn = options.fetchImpl ?? fetch;
  const offlineCheck = options.isOffline ?? isOfflineBrowserError;
  const method = String(init.method || 'GET').toUpperCase();
  const isIdempotent = IDEMPOTENT_METHODS.has(method) || Boolean(options.retryUnsafe);
  const maxRetries = isIdempotent ? Math.max(0, options.retries ?? 2) : 0;
  const baseTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutMs = options.strictTimeout ? baseTimeoutMs : computeAdaptiveTimeoutMs(baseTimeoutMs);

  if (offlineCheck()) {
    throw new NetworkUnavailableError(
      'offline',
      'No internet connection. Your local data remains safe and ready.'
    );
  }

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (init.signal?.aborted) {
      throw init.signal.reason ?? new DOMException('Aborted', 'AbortError');
    }

    const { signal, didTimeout, cleanup } = combineAbortSignals(init.signal, timeoutMs);
    try {
      const response = await fetchFn(input, { ...init, signal });
      cleanup();

      if (
        attempt < maxRetries &&
        isRetryableHttpStatus(response.status) &&
        !init.signal?.aborted
      ) {
        const delayMs = computeJitteredBackoffMs({
          attempt,
          baseDelayMs: options.baseDelayMs,
          maxDelayMs: options.maxDelayMs,
          retryAfterHeader: response.headers.get('Retry-After'),
        });
        // Cancel unused response body so the underlying connection can be reused cleanly
        try {
          await response.body?.cancel();
        } catch {
          // Non-blocking cleanup
        }
        await sleep(delayMs, init.signal);
        continue;
      }

      return response;
    } catch (err) {
      cleanup();
      if (init.signal?.aborted) {
        throw err;
      }
      const wrappedErr = didTimeout()
        ? new NetworkUnavailableError(
            'timeout',
            'Connection timed out. Check your signal and try again.'
          )
        : err;
      lastError = wrappedErr;

      if (attempt >= maxRetries || offlineCheck()) {
        throw wrappedErr;
      }

      const delayMs = computeJitteredBackoffMs({
        attempt,
        baseDelayMs: options.baseDelayMs,
        maxDelayMs: options.maxDelayMs,
      });
      await sleep(delayMs, init.signal);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new NetworkUnavailableError('timeout', 'Network request failed after retries.');
}

/**
 * Single-flight coordinator: deduplicates concurrent identical async reads
 * (e.g., multiple UI panels loading `/api/public-forms/deleted-ids` on boot).
 */
export function createSingleFlight<T>() {
  const inflight = new Map<string, Promise<T>>();
  return (key: string, fn: () => Promise<T>): Promise<T> => {
    const existing = inflight.get(key);
    if (existing) return existing;
    const promise = fn().finally(() => {
      if (inflight.get(key) === promise) {
        inflight.delete(key);
      }
    });
    inflight.set(key, promise);
    return promise;
  };
}

/**
 * Returns true if an error represents a transient network outage/timeout
 * (suitable for offline queueing or friendly retry prompts).
 */
export function isTransientNetworkError(error: unknown): boolean {
  if (error instanceof NetworkUnavailableError) return true;
  if (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /failed to fetch|network\s?(?:error|request failed)|timed?\s*out|load failed|offline|unavailable|econnreset|etimedout/i.test(
    msg
  );
}

/**
 * Lightweight shared single-flight cache for `/api/public-forms/deleted-ids`
 * so boot/portal components share one fast request per window instead of piling up duplicates.
 */
const deletedIdsFlight = createSingleFlight<string[] | null>();
let lastDeletedIdsFetchAt = 0;
let lastDeletedIdsResult: string[] | null = null;

export async function fetchDeletedFormIdsShared(options?: {
  forceRefresh?: boolean;
  ttlMs?: number;
}): Promise<string[] | null> {
  const ttlMs = options?.ttlMs ?? 20_000;
  if (
    !options?.forceRefresh &&
    lastDeletedIdsResult !== null &&
    Date.now() - lastDeletedIdsFetchAt < ttlMs
  ) {
    return lastDeletedIdsResult;
  }
  if (isOfflineBrowserError()) {
    return lastDeletedIdsResult;
  }
  return deletedIdsFlight('deleted-ids', async () => {
    try {
      const res = await resilientFetch(
        '/api/public-forms/deleted-ids',
        { cache: 'no-store' },
        { timeoutMs: 6_000, retries: 1 }
      );
      if (!res.ok) return null;
      const payload = (await res.json()) as { ok?: boolean; deletedFormIds?: unknown };
      if (!payload?.ok || !Array.isArray(payload.deletedFormIds)) return null;
      const ids = payload.deletedFormIds.filter((id): id is string => typeof id === 'string');
      lastDeletedIdsResult = ids;
      lastDeletedIdsFetchAt = Date.now();
      return ids;
    } catch {
      return null;
    }
  });
}

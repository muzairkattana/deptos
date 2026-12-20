import React, { lazy, type ComponentType, type LazyExoticComponent } from 'react';

export const CHUNK_RELOAD_STORAGE_KEY = 'deptos_chunk_reload_at_v1';
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_ERROR_PATTERNS = [
  /failed\s+to\s+fetch\s+dynamically\s+imported\s+module/i,
  /importing\s+a\s+module\s+script\s+failed/i,
  /error\s+loading\s+dynamically\s+imported\s+module/i,
  /loading\s+(css\s+)?chunk\s+\S+\s+failed/i,
  /unable\s+to\s+preload\s+css/i,
];

/**
 * Returns true when an error was caused by a stale hashed JS/CSS asset
 * after a new Vercel/Vite deployment replaced the previous bundle.
 */
export function isDynamicImportChunkError(error: unknown): boolean {
  if (!error) return false;
  const msg =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? `${error.name} ${error.message}`
        : typeof error === 'object' && 'message' in error
          ? String((error as { message?: unknown }).message || '')
          : String(error);
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(msg));
}

/**
 * Triggers at most one automatic hard reload within `cooldownMs` when a stale
 * deployment chunk fails to load, preventing infinite reload loops while
 * transparently recovering users on cached tabs.
 */
export function attemptSafeChunkReload(opts?: {
  now?: number;
  cooldownMs?: number;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  reload?: () => void;
}): boolean {
  const now = opts?.now ?? Date.now();
  const cooldownMs = opts?.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS;
  const storage =
    opts?.storage !== undefined
      ? opts.storage
      : typeof window !== 'undefined'
        ? window.sessionStorage
        : null;

  try {
    if (storage) {
      const prevRaw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
      const prevAt = prevRaw ? Number(prevRaw) : 0;
      if (Number.isFinite(prevAt) && prevAt > 0 && now - prevAt < cooldownMs) {
        return false;
      }
      storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
    }
  } catch {
    // Restricted storage mode: allow one reload attempt anyway
  }

  if (opts?.reload) {
    opts.reload();
    return true;
  }
  if (typeof window !== 'undefined' && window.location) {
    window.location.reload();
    return true;
  }
  return false;
}

/**
 * Drop-in replacement for `React.lazy` that retries transient chunk fetches once
 * and automatically refreshes the browser when a stale Vercel deployment chunk
 * is requested by a cached `index.html`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return lazy(async () => {
    const retryDelays = [350, 1000];
    let lastError: unknown;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        return await importer();
      } catch (err) {
        lastError = err;
        if (!isDynamicImportChunkError(err)) {
          throw err;
        }
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (isOffline || attempt === retryDelays.length) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
      }
    }
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!isOffline && isDynamicImportChunkError(lastError)) {
      const reloaded = attemptSafeChunkReload();
      if (reloaded) {
        // Keep Suspense fallback mounted while browser reloads fresh index.html
        return await new Promise<{ default: T }>(() => {});
      }
    }
    throw lastError;
  });
}

export function registerGlobalChunkErrorRecovery(): () => void {
  if (typeof window === 'undefined') return () => {};
  const onPreloadError = (event: Event) => {
    event.preventDefault();
    attemptSafeChunkReload();
  };
  window.addEventListener('vite:preloadError', onPreloadError);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
  };
}

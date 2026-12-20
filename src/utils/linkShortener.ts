export type ShortLinkProvider = 'tinyurl' | 'isgd' | 'builtin';
import { buildPortalAuthHeaders } from './clientAuthHeaders';

export interface ShortenLinkResult {
  shortUrl: string;
  longUrl: string;
  provider: ShortLinkProvider;
  shortened: boolean;
}

const STORAGE_CACHE_KEY = 'deptos_short_links_v1';
const SAFE_FORM_ID_RE = /^[a-zA-Z0-9_-]{1,120}$/;

/**
 * Returns true only for publicly routable http(s) URLs that external shortener
 * services (TinyURL / is.gd) can accept. Returns false for localhost, loopback,
 * and private LAN addresses.
 */
export function isPublicHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.localhost') ||
      host.endsWith('.test') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return host.includes('.');
  } catch {
    return false;
  }
}

/**
 * Builds a clean, stateless built-in short path (`/f/<formId>`) on the app's own origin.
 * Works immediately offline and on localhost without external dependencies.
 */
export function buildInternalShortFormUrl(
  formId: string,
  origin: string,
  workspaceId?: string
): string {
  const cleanOrigin = (origin || 'https://deptos.app').replace(/\/$/, '');
  const cleanId = encodeURIComponent(formId.trim());
  const orgQuery =
    workspaceId && workspaceId !== 'ws-primary'
      ? `?o=${encodeURIComponent(workspaceId.trim())}`
      : '';
  return `${cleanOrigin}/f/${cleanId}${orgQuery}`;
}

/**
 * Parses `/f/<formId>` (with optional `?o=<orgId>`) into public form parameters.
 */
export function parseInternalShortFormPath(
  pathname: string,
  search = ''
): { formId: string; orgId?: string } | null {
  const match = pathname.match(/^\/f\/([^/?#]+)\/?$/);
  if (!match) return null;
  let decoded = '';
  try {
    decoded = decodeURIComponent(match[1]).trim();
  } catch {
    return null;
  }
  if (!SAFE_FORM_ID_RE.test(decoded)) return null;

  const params = new URLSearchParams(search);
  const orgRaw = (params.get('o') || params.get('org') || '').trim();
  return {
    formId: decoded,
    orgId: orgRaw ? orgRaw.slice(0, 80) : undefined,
  };
}

/**
 * Strictly validates a shortened URL returned by an external shortener provider.
 */
export function validateShortenedUrl(candidate: unknown): string | null {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.length > 120 || /[\s<>"'`]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || !parsed.hostname.includes('.')) return null;
    if (!parsed.pathname || parsed.pathname === '/') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

interface CachedShortEntry {
  shortUrl: string;
  provider: ShortLinkProvider;
  savedAt: number;
}

function readAllCachedLinks(): Record<string, CachedShortEntry> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CachedShortEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function readCachedShortLink(longUrl: string): CachedShortEntry | null {
  const map = readAllCachedLinks();
  const entry = map[longUrl];
  if (!entry || typeof entry.shortUrl !== 'string' || !entry.shortUrl.trim()) {
    return null;
  }
  return entry;
}

export function writeCachedShortLink(
  longUrl: string,
  shortUrl: string,
  provider: ShortLinkProvider
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const map = readAllCachedLinks();
    map[longUrl] = { shortUrl, provider, savedAt: Date.now() };
    // Keep cache bounded to 150 most recent links
    const entries = Object.entries(map);
    if (entries.length > 150) {
      entries.sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0));
      const trimmed = Object.fromEntries(entries.slice(0, 150));
      window.localStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(trimmed));
      return;
    }
    window.localStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

const inFlightRequests = new Map<string, Promise<ShortenLinkResult>>();

/**
 * Automatically shortens a shareable form link via `/api/shorten-link`
 * (using TinyURL / is.gd for public HTTPS URLs and instant `/f/<formId>` fallback
 * for localhost or offline mode). Results are cached locally so repeat copies are instant.
 */
export async function shortenFormShareUrl(params: {
  formId: string;
  longUrl: string;
  origin: string;
  workspaceId?: string;
  forceRefresh?: boolean;
}): Promise<ShortenLinkResult> {
  const { formId, longUrl, origin, workspaceId, forceRefresh = false } = params;
  const fallbackShortUrl = buildInternalShortFormUrl(formId, origin, workspaceId);

  if (!forceRefresh) {
    const cached = readCachedShortLink(longUrl);
    if (cached) {
      // If previously cached as builtin while online on a public URL, allow upgrading to external short link
      if (cached.provider !== 'builtin' || !isPublicHttpUrl(longUrl)) {
        return {
          shortUrl: cached.shortUrl,
          longUrl,
          provider: cached.provider,
          shortened: cached.shortUrl !== longUrl,
        };
      }
    }
  }

  const inflightKey = `${longUrl}::${forceRefresh ? '1' : '0'}`;
  const existing = inFlightRequests.get(inflightKey);
  if (existing) return existing;

  const task = (async (): Promise<ShortenLinkResult> => {
    const controller = new AbortController();
    const timer =
      typeof window !== 'undefined' ? window.setTimeout(() => controller.abort(), 4500) : null;

    try {
      const response = await fetch('/api/shorten-link', {
        method: 'POST',
        headers: buildPortalAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          url: longUrl,
          formId,
          workspaceId,
        }),
        signal: controller.signal,
      });

      if (response.ok) {
        const data = (await response.json()) as {
          ok?: boolean;
          shortUrl?: string;
          provider?: ShortLinkProvider;
        };
        if (data.ok && typeof data.shortUrl === 'string' && data.shortUrl.trim()) {
          const provider: ShortLinkProvider =
            data.provider === 'tinyurl' || data.provider === 'isgd' ? data.provider : 'builtin';
          writeCachedShortLink(longUrl, data.shortUrl, provider);
          return {
            shortUrl: data.shortUrl,
            longUrl,
            provider,
            shortened: data.shortUrl.length < longUrl.length,
          };
        }
      }
    } catch {
      // Offline or aborted — fall back cleanly to built-in short path
    } finally {
      if (timer !== null && typeof window !== 'undefined') {
        window.clearTimeout(timer);
      }
      inFlightRequests.delete(inflightKey);
    }

    writeCachedShortLink(longUrl, fallbackShortUrl, 'builtin');
    return {
      shortUrl: fallbackShortUrl,
      longUrl,
      provider: 'builtin',
      shortened: fallbackShortUrl.length < longUrl.length,
    };
  })();

  inFlightRequests.set(inflightKey, task);
  return task;
}

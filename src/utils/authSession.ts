export interface RememberedGoogleAccount {
  email: string;
  displayName: string;
  photoURL: string;
  lastSignedInAt: string;
}

const STORAGE_KEY = 'deptos_remembered_gmail_hint_v1';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Sanitizes a remembered Google display hint so ONLY non-sensitive public profile fields
 * (display name, email, verified https avatar URL) are ever retained.
 * Never persists OAuth access tokens, refresh tokens, or credentials.
 */
export function sanitizeRememberedAccount(raw: unknown): RememberedGoogleAccount | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const email = typeof obj.email === 'string' ? obj.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return null;

  const rawName = typeof obj.displayName === 'string' ? obj.displayName.trim() : '';
  const displayName = (rawName || email.split('@')[0]).slice(0, 120);

  let photoURL = '';
  if (typeof obj.photoURL === 'string' && obj.photoURL.trim()) {
    try {
      const parsed = new URL(obj.photoURL.trim());
      if (parsed.protocol === 'https:') {
        photoURL = parsed.toString().slice(0, 500);
      }
    } catch {
      photoURL = '';
    }
  }

  const lastSignedInAt =
    typeof obj.lastSignedInAt === 'string' && !Number.isNaN(Date.parse(obj.lastSignedInAt))
      ? obj.lastSignedInAt
      : new Date().toISOString();

  return {
    email,
    displayName,
    photoURL,
    lastSignedInAt,
  };
}

const LEGACY_AUTH_STORAGE_KEYS = [
  STORAGE_KEY,
  'deptos_dept_session_v1',
  'deptos_staff_session_v1',
  'deptos_cached_login_v1',
];

export function clearLegacyCachedAuthCredentials(): void {
  if (typeof window === 'undefined') return;
  try {
    for (const key of LEGACY_AUTH_STORAGE_KEYS) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors
  }
}

export function loadRememberedGoogleAccount(): RememberedGoogleAccount | null {
  // Never restore cached login identities from localStorage
  clearLegacyCachedAuthCredentials();
  return null;
}

export function saveRememberedGoogleAccount(input: {
  email?: string | null;
  displayName?: string | null;
  photoURL?: string | null;
}): RememberedGoogleAccount | null {
  // Return sanitized in-memory display object only — never persist to localStorage
  return sanitizeRememberedAccount({
    email: input.email,
    displayName: input.displayName,
    photoURL: input.photoURL,
    lastSignedInAt: new Date().toISOString(),
  });
}

export function clearRememberedGoogleAccount(): void {
  clearLegacyCachedAuthCredentials();
}

export function getAccountInitials(displayName?: string | null, email?: string | null): string {
  const source = (displayName || '').trim() || (email || '').split('@')[0] || 'U';
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

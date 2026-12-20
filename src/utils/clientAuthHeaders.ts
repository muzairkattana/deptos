/**
 * Client-side in-memory portal auth token bridge.
 * Holds only runtime Bearer tokens in JS memory (never written to localStorage/sessionStorage)
 * so every authenticated request to Express / Vercel API endpoints attaches cryptographic
 * Authorization: Bearer credentials instead of static spoofable headers.
 */

let adminBearerToken = '';
let departmentBearerToken = '';
let staffBearerToken = '';

export function setClientAdminBearerToken(token: string | null | undefined): void {
  adminBearerToken = typeof token === 'string' ? token.trim() : '';
}

export function setClientDepartmentBearerToken(token: string | null | undefined): void {
  const clean = typeof token === 'string' ? token.trim() : '';
  if (!clean || clean.startsWith('local-') || clean.startsWith('cloud-')) {
    departmentBearerToken = '';
    return;
  }
  departmentBearerToken = clean;
}

export function setClientStaffBearerToken(token: string | null | undefined): void {
  const clean = typeof token === 'string' ? token.trim() : '';
  if (!clean || clean.startsWith('local-') || clean.startsWith('cloud-')) {
    staffBearerToken = '';
    return;
  }
  staffBearerToken = clean;
}

/**
 * Resolves the highest-privilege active Bearer token currently held in memory
 * according to the active portal context.
 */
export function getActivePortalBearerToken(): string {
  if (staffBearerToken) return staffBearerToken;
  if (departmentBearerToken) return departmentBearerToken;
  return adminBearerToken;
}

export function getActiveAdminOrDepartmentBearerToken(): string {
  if (departmentBearerToken) return departmentBearerToken;
  return adminBearerToken;
}

export function buildPortalAuthHeaders(
  extraHeaders?: Record<string, string>,
  options?: { explicitToken?: string; excludeStaff?: boolean }
): Record<string, string> {
  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  const explicit =
    options?.explicitToken &&
    !options.explicitToken.startsWith('local-') &&
    !options.explicitToken.startsWith('cloud-')
      ? options.explicitToken.trim()
      : '';
  const token =
    explicit ||
    (options?.excludeStaff ? getActiveAdminOrDepartmentBearerToken() : getActivePortalBearerToken());
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

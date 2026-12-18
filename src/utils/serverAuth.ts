import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import fs from 'fs';
import path from 'path';
import type { IncomingMessage } from 'http';
import { isSafeExternalConnectorUrl } from './aiServerHelpers.ts';

const TOKEN_PREFIX = 'dptok_';
const DEFAULT_ADMIN_EMAILS = ['23mdbcs468@uetmardan.edu.pk', 'saadullahaps@gmail.com'];
const GOOGLE_X509_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const GLOBAL_KEY = '__deptosServerSessionSecretV1__';

function getSessionSigningKey(): Buffer {
  const envSecret = process.env.ADMIN_SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret, 'utf8').digest();
  }
  const g = globalThis as Record<string, unknown>;
  if (!Buffer.isBuffer(g[GLOBAL_KEY])) {
    g[GLOBAL_KEY] = crypto.randomBytes(32);
  }
  return g[GLOBAL_KEY] as Buffer;
}

function getAllowedFirebaseProjectIds(): Set<string> {
  const ids = new Set<string>();
  for (const raw of [
    process.env.FIREBASE_PROJECT_ID,
    process.env.VITE_FIREBASE_PROJECT_ID,
  ]) {
    if (typeof raw === 'string' && raw.trim()) {
      ids.add(raw.trim());
    }
  }
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (cfg?.projectId && typeof cfg.projectId === 'string') {
        ids.add(cfg.projectId.trim());
      }
    }
  } catch {
    // Non-fatal if config file is missing
  }
  if (ids.size === 0) {
    ids.add('gen-lang-client-0683712399');
  }
  return ids;
}

export function isConfiguredAdminEmail(email: string | undefined | null): boolean {
  if (!email || typeof email !== 'string') return false;
  const clean = email.trim().toLowerCase();
  if (!clean) return false;
  const configured = String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const allowed = new Set<string>([...DEFAULT_ADMIN_EMAILS, ...configured]);
  return allowed.has(clean);
}

export interface SignedPortalTokenClaims {
  typ: 'admin' | 'department' | 'staff';
  sub: string;
  email?: string;
  mode?: 'firebase' | 'preview';
  workspaceId?: string;
  departmentId?: string;
  sessionId?: string;
  role?: string;
  assignedFormIds?: string[];
  iat: number;
  exp: number;
}

export function issueSignedPortalToken(
  claims: Omit<SignedPortalTokenClaims, 'iat' | 'exp'>,
  ttlMs = 12 * 60 * 60 * 1000
): { token: string; expiresAt: number } {
  const now = Date.now();
  const exp = now + Math.max(60_000, ttlMs);
  const fullClaims: SignedPortalTokenClaims = {
    ...claims,
    iat: now,
    exp,
  };
  const payloadB64 = Buffer.from(JSON.stringify(fullClaims), 'utf8').toString('base64url');
  const sigHex = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(payloadB64, 'utf8')
    .digest('hex');
  return {
    token: `${TOKEN_PREFIX}${payloadB64}.${sigHex}`,
    expiresAt: exp,
  };
}

export function verifySignedPortalToken(token: string): SignedPortalTokenClaims | null {
  if (!token || typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) {
    return null;
  }
  const rest = token.slice(TOKEN_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= rest.length - 1) return null;
  const payloadB64 = rest.slice(0, dotIdx);
  const providedSigHex = rest.slice(dotIdx + 1);
  if (!/^[a-f0-9]{64}$/i.test(providedSigHex)) return null;

  const expectedSigHex = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(payloadB64, 'utf8')
    .digest('hex');

  const bufProvided = Buffer.from(providedSigHex.toLowerCase(), 'utf8');
  const bufExpected = Buffer.from(expectedSigHex.toLowerCase(), 'utf8');
  if (bufProvided.length !== bufExpected.length) return null;
  if (!crypto.timingSafeEqual(bufProvided, bufExpected)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as SignedPortalTokenClaims;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed.typ !== 'admin' && parsed.typ !== 'department' && parsed.typ !== 'staff') ||
      typeof parsed.sub !== 'string' ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function fetchGoogleSecureTokenCerts(): Promise<Record<string, string>> {
  if (cachedCerts && Date.now() < cachedCerts.expiresAt) {
    return cachedCerts.certs;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(GOOGLE_X509_CERTS_URL, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Failed to load Firebase public keys (HTTP ${res.status}).`);
    }
    const certs = (await res.json()) as Record<string, string>;
    const cc = res.headers.get('cache-control') || '';
    const maxAgeMatch = cc.match(/max-age=(\d+)/i);
    const maxAgeSec = maxAgeMatch ? Math.min(86400, Math.max(60, Number(maxAgeMatch[1]))) : 3600;
    cachedCerts = { certs, expiresAt: Date.now() + maxAgeSec * 1000 };
    return certs;
  } finally {
    clearTimeout(timer);
  }
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  projectId: string;
  isAdmin: boolean;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseToken | null> {
  if (!idToken || typeof idToken !== 'string') return null;
  const parts = idToken.trim().split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      email?: string;
      email_verified?: boolean;
      exp?: number;
      iat?: number;
      admin?: boolean;
    };

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      return null;
    }

    const allowedProjects = getAllowedFirebaseProjectIds();
    const projectId = typeof payload.aud === 'string' ? payload.aud.trim() : '';
    if (!projectId || !allowedProjects.has(projectId)) {
      return null;
    }
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
      return null;
    }
    if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 128) {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      return null;
    }
    if (typeof payload.iat === 'number' && payload.iat > nowSec + 300) {
      return null;
    }

    const certs = await fetchGoogleSecureTokenCerts();
    const certPem = certs[header.kid];
    if (!certPem) {
      return null;
    }

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const sigBuf = Buffer.from(sigB64, 'base64url');
    if (!verifier.verify(certPem, sigBuf)) {
      return null;
    }

    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    const emailVerified = Boolean(payload.email_verified);
    const isAdmin =
      emailVerified && (Boolean(payload.admin) || isConfiguredAdminEmail(email));

    return {
      uid: payload.sub.trim(),
      email,
      emailVerified,
      projectId,
      isAdmin,
    };
  } catch {
    return null;
  }
}

export function normalizeSocketIp(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return 'Unknown';
  const noPrefix = text.startsWith('::ffff:') ? text.slice(7) : text;
  if (noPrefix === '::1') return '127.0.0.1';
  return noPrefix.slice(0, 80);
}

/**
 * Resolves the client IP safely without blindly trusting spoofable X-Forwarded-For headers
 * unless behind a trusted reverse proxy (TRUST_PROXY=true or Vercel runtime).
 */
export function getTrustedClientIp(req: IncomingMessage & {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
}): string {
  const trustProxy =
    process.env.TRUST_PROXY === 'true' ||
    process.env.TRUST_PROXY === '1' ||
    process.env.VERCEL === '1';

  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const forwarded =
      typeof xff === 'string' && xff.trim()
        ? xff.split(',')[0].trim()
        : Array.isArray(xff) && xff[0]
          ? xff[0].split(',')[0].trim()
          : '';
    if (forwarded) {
      return normalizeSocketIp(forwarded);
    }
  }
  return normalizeSocketIp(req.socket?.remoteAddress || req.ip || 'Unknown');
}

export function isLoopbackSocketIp(req: IncomingMessage): boolean {
  const raw = req.socket?.remoteAddress || '';
  const norm = normalizeSocketIp(raw);
  return norm === '127.0.0.1' || norm === 'localhost' || norm === '::1';
}

const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/;

export function validateExternalOriginFromReq(req: IncomingMessage & {
  headers: Record<string, string | string[] | undefined>;
  protocol?: string;
}): string {
  const configuredAppUrl = process.env.APP_URL?.trim();
  if (configuredAppUrl) {
    try {
      const parsed = new URL(configuredAppUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed APP_URL
    }
  }
  const vercelUrl = process.env.VERCEL_URL?.trim();
  if (vercelUrl && SAFE_HOST_RE.test(vercelUrl)) {
    return `https://${vercelUrl}`;
  }

  const trustProxy =
    process.env.TRUST_PROXY === 'true' ||
    process.env.TRUST_PROXY === '1' ||
    process.env.VERCEL === '1';

  const rawProto = trustProxy
    ? String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    : String(req.protocol || 'http');
  const proto = rawProto.split(',')[0].trim().toLowerCase() === 'https' ? 'https' : 'http';

  const rawHostHeader = trustProxy
    ? String(req.headers['x-forwarded-host'] || req.headers.host || '')
    : String(req.headers.host || '');
  const candidateHost = rawHostHeader.split(',')[0].trim();

  if (candidateHost && SAFE_HOST_RE.test(candidateHost) && !candidateHost.includes('..')) {
    return `${proto}://${candidateHost}`;
  }
  return 'http://localhost:3000';
}

/**
 * Bounded sliding-window rate limiter with automatic stale bucket cleanup and max-capacity eviction
 * to prevent memory exhaustion under distributed flood attacks.
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;

  constructor(options: { maxAttempts: number; windowMs: number; maxBuckets?: number }) {
    this.maxAttempts = Math.max(1, options.maxAttempts);
    this.windowMs = Math.max(1000, options.windowMs);
    this.maxBuckets = Math.max(100, options.maxBuckets ?? 5000);
  }

  consume(key: string, now = Date.now()): { allowed: boolean; remaining: number; resetAt: number } {
    const cleanKey = String(key || 'anonymous').slice(0, 180);
    const existing = this.buckets.get(cleanKey);

    if (existing && existing.resetAt > now) {
      if (existing.count >= this.maxAttempts) {
        return { allowed: false, remaining: 0, resetAt: existing.resetAt };
      }
      existing.count += 1;
      return {
        allowed: true,
        remaining: Math.max(0, this.maxAttempts - existing.count),
        resetAt: existing.resetAt,
      };
    }

    if (this.buckets.size >= this.maxBuckets) {
      // Prune expired buckets first, then evict oldest if still at capacity
      for (const [k, v] of this.buckets.entries()) {
        if (v.resetAt <= now) {
          this.buckets.delete(k);
        }
      }
      while (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }

    const resetAt = now + this.windowMs;
    this.buckets.set(cleanKey, { count: 1, resetAt });
    return {
      allowed: true,
      remaining: Math.max(0, this.maxAttempts - 1),
      resetAt,
    };
  }

  isBlocked(key: string, now = Date.now()): boolean {
    const existing = this.buckets.get(String(key || 'anonymous').slice(0, 180));
    return Boolean(existing && existing.resetAt > now && existing.count >= this.maxAttempts);
  }

  recordFailure(key: string, now = Date.now()): { blocked: boolean; count: number } {
    const res = this.consume(key, now);
    const existing = this.buckets.get(String(key || 'anonymous').slice(0, 180));
    return {
      blocked: !res.allowed,
      count: existing?.count ?? this.maxAttempts,
    };
  }

  reset(key: string): void {
    this.buckets.delete(String(key || 'anonymous').slice(0, 180));
  }
}

export function isPrivateOrReservedIpAddress(ip: string): boolean {
  const clean = normalizeSocketIp(ip).toLowerCase();
  if (!clean || clean === 'unknown') return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  const ipv4Candidate = clean.startsWith('::ffff:') ? clean.slice(7) : clean;
  if (net.isIPv4(ipv4Candidate)) {
    const parts = ipv4Candidate.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
      (a === 169 && b === 254) || // Link-local & cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) || // Benchmarking 198.18.0.0/15
      a >= 224 // Multicast / reserved
    ) {
      return true;
    }
    return false;
  }

  if (net.isIPv6(clean)) {
    const norm = clean.split('%')[0];
    if (
      norm === '::' ||
      norm === '::1' ||
      norm.startsWith('fc') ||
      norm.startsWith('fd') || // Unique local fc00::/7
      norm.startsWith('fe8') ||
      norm.startsWith('fe9') ||
      norm.startsWith('fea') ||
      norm.startsWith('feb') || // Link-local fe80::/10
      norm.startsWith('ff') // Multicast
    ) {
      return true;
    }
    // Check hex IPv4-mapped IPv6 forms (e.g. ::ffff:7f00:1)
    if (norm.startsWith('::ffff:')) {
      return true;
    }
    return false;
  }

  return true;
}

/**
 * Resolves DNS for an external HTTPS URL and ensures NO resolved A/AAAA record points to
 * private, loopback, link-local, metadata, or reserved networks (prevents DNS rebinding).
 */
export async function assertPublicRoutableHostDns(rawUrl: string): Promise<URL> {
  if (!isSafeExternalConnectorUrl(rawUrl)) {
    throw new Error('Invalid external URL: must be a public HTTPS host.');
  }
  const parsed = new URL(rawUrl.trim());
  const hostname = parsed.hostname.toLowerCase();
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIpAddress(hostname)) {
      throw new Error('Blocked private or internal IP destination.');
    }
    return parsed;
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Could not resolve external hostname.');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIpAddress(rec.address)) {
      throw new Error('Blocked hostname resolving to a private or internal network address.');
    }
  }
  return parsed;
}

export interface AuthenticatedPortalActor {
  role: 'admin' | 'department' | 'staff';
  sub: string;
  email?: string;
  workspaceId?: string;
  departmentId?: string;
  departmentName?: string;
  staffId?: string;
  staffRole?: string;
  assignedFormIds?: string[];
  mode?: 'firebase' | 'preview' | 'store' | 'token';
}

export interface PortalStoreResolvers {
  verifyStaffSession?: (token: string) => {
    staffId: string;
    username: string;
    role: string;
    assignedFormIds: string[];
  } | null;
  verifyDepartmentSession?: (token: string) =>
    | { ok: true; session: { departmentId: string; workspaceId: string; email: string; departmentName?: string } }
    | { ok: false };
}

export function extractBearerFromHeader(authHeader: unknown): string {
  if (typeof authHeader !== 'string') return '';
  const match = authHeader.trim().match(/^Bearer\s+([A-Za-z0-9._-]+)$/);
  return match ? match[1] : '';
}

export async function authenticatePortalRequest(
  req: { headers: Record<string, string | string[] | undefined> },
  stores?: PortalStoreResolvers
): Promise<AuthenticatedPortalActor | null> {
  const bearer = extractBearerFromHeader(req.headers.authorization);
  if (!bearer) return null;

  // 1. Check active stateful Department session (supports instant admin revocation)
  if (stores?.verifyDepartmentSession) {
    const deptVerified = stores.verifyDepartmentSession(bearer);
    if (deptVerified.ok) {
      return {
        role: 'department',
        sub: deptVerified.session.departmentId,
        email: deptVerified.session.email,
        workspaceId: deptVerified.session.workspaceId,
        departmentId: deptVerified.session.departmentId,
        departmentName: deptVerified.session.departmentName,
        mode: 'store',
      };
    }
  }

  // 2. Check active stateful Staff session (supports instant admin revocation)
  if (stores?.verifyStaffSession) {
    const staffSess = stores.verifyStaffSession(bearer);
    if (staffSess) {
      return {
        role: 'staff',
        sub: staffSess.staffId,
        email: staffSess.username,
        staffId: staffSess.staffId,
        staffRole: staffSess.role,
        assignedFormIds: staffSess.assignedFormIds,
        mode: 'store',
      };
    }
  }

  // 3. Check signed stateless HMAC portal token (works across Express & Vercel serverless)
  const signed = verifySignedPortalToken(bearer);
  if (signed) {
    if (signed.typ === 'admin') {
      return {
        role: 'admin',
        sub: signed.sub,
        email: signed.email,
        mode: signed.mode || 'token',
      };
    }
    if (signed.typ === 'department') {
      return {
        role: 'department',
        sub: signed.sub,
        email: signed.email,
        workspaceId: signed.workspaceId,
        departmentId: signed.departmentId,
        mode: 'token',
      };
    }
    if (signed.typ === 'staff') {
      return {
        role: 'staff',
        sub: signed.sub,
        staffId: signed.sub,
        staffRole: signed.role,
        assignedFormIds: signed.assignedFormIds || [],
        mode: 'token',
      };
    }
  }

  // 4. Cryptographically verify raw Firebase ID token (stateless, verified via Google X.509 certs)
  if (bearer.split('.').length === 3) {
    const fb = await verifyFirebaseIdToken(bearer);
    if (fb && fb.isAdmin) {
      return {
        role: 'admin',
        sub: fb.uid,
        email: fb.email,
        mode: 'firebase',
      };
    }
  }

  return null;
}

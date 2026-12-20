import type { IncomingMessage, ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import {
  authenticatePortalRequest,
  getTrustedClientIp,
  SlidingWindowRateLimiter,
  validateExternalOriginFromReq,
  type PortalStoreResolvers,
} from '../../src/utils/serverAuth.ts';

interface VercelRequest extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
  _deptosStores?: PortalStoreResolvers;
  _deptosVerifyPublishedForm?: (formId: string) => boolean;
}

interface VercelResponse extends ServerResponse {
  status: (statusCode: number) => VercelResponse;
  json: (body: unknown) => VercelResponse;
}

const BREVO_API_BASE = 'https://api.brevo.com/v3';
const DEFAULT_BREVO_SMTP_HOST = 'smtp-relay.brevo.com';
const DEFAULT_BREVO_SMTP_PORT = 587;
const DEFAULT_UNIVERSITY_SENDER_EMAIL = '';
const DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH = '/assets/aistudio/small_logo_3a03b7a5.png';
const LEGACY_UETM_SITE_LOGO_URL =
  'https://www.uetmardan.edu.pk/uetm/assets/site_img/site/small_logo.png';
const DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL =
  'https://deptos-uetm.vercel.app/assets/aistudio/small_logo_3a03b7a5.png';
const INTERNAL_PUBLIC_FORM_PREFIX_RE = /^(staffacc_|deptacc_|staffptl_|stuidx_|delform_)/;

function loadAttachedFirebaseConfig(): { projectId: string; databaseId: string } {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      return {
        projectId: typeof cfg.projectId === 'string' ? cfg.projectId.trim() : '',
        databaseId: typeof cfg.firestoreDatabaseId === 'string' ? cfg.firestoreDatabaseId.trim() : '',
      };
    }
  } catch {
    // Fallback to environment variables below
  }
  return { projectId: '', databaseId: '' };
}

const ATTACHED_FIREBASE = loadAttachedFirebaseConfig();
const FIRESTORE_PROJECT_ID =
  process.env.FIREBASE_PROJECT_ID?.trim() ||
  process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
  ATTACHED_FIREBASE.projectId ||
  'gen-lang-client-0683712399';
const FIRESTORE_DATABASE_ID =
  process.env.FIRESTORE_DATABASE_ID?.trim() ||
  ATTACHED_FIREBASE.databaseId ||
  '(default)';
const STRICT_EMAIL_RE = /^[^\s@<>,"'\\]+@[^\s@<>,"'\\]+\.[^\s@<>,"'\\]{2,}$/;
const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const ALLOWED_ATTACHMENT_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'csv', 'txt']);
const MAX_BREVO_ATTACHMENT_BYTES = 6 * 1024 * 1024;

interface BrevoAttachmentInput {
  name: string;
  content: string;
}

interface BrevoVerifiedSenderInput {
  id?: number;
  name?: string;
  email: string;
  active?: boolean;
}

interface ResolvedVerifiedSenderResult {
  sender: { name: string; email: string } | null;
  fallbackApplied: boolean;
  accountMismatch?: boolean;
  connectedAccountEmail?: string;
  unverifiedRequestedEmail?: string;
  suggestedReplyTo?: { email: string; name?: string };
  warning?: string;
}

interface BrevoSenderCatalog {
  fetchedAt: number;
  senders: Array<{ id: number; name: string; email: string; active: boolean }>;
  authenticatedDomains: string[];
  accountEmail: string;
  accountName: string;
}

interface ResolvedMailConfig {
  hasRestApiKey: boolean;
  restApiKey: string;
  hasSmtpConfig: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpUserIsExplicit: boolean;
  smtpKey: string;
  senderEmail: string;
  senderName: string;
  mode: 'api_and_smtp' | 'api' | 'smtp' | 'none';
  primaryTransport: 'smtp' | 'api' | 'none';
  transportPreference: 'auto' | 'api' | 'smtp';
  isVercelRuntime: boolean;
  misplacedSmtpKeyWarning?: string;
  smtpUserFallbackWarning?: string;
}

type MailConnectionErrorCode =
  | 'ok'
  | 'ip_blocked_525'
  | 'rest_ip_blocked'
  | 'smtp_unactivated_502'
  | 'invalid_login_535'
  | 'missing_smtp_user'
  | 'not_configured'
  | 'network_timeout'
  | 'unknown';

interface MailErrorGuidance {
  code: MailConnectionErrorCode;
  headline: string;
  explanation: string;
  fixSteps: string[];
  extractedIp?: string;
}

let cachedCatalog: BrevoSenderCatalog | null = null;
let cachedDefaultLogoBase64: string | null = null;
let defaultLogoLoadAttemptedAt = 0;
let smtpBlockedCooldownUntil = 0;
let restBlockedCooldownUntil = 0;

const brevoSendLimiter = new SlidingWindowRateLimiter({
  maxAttempts: 45,
  windowMs: 60_000,
});
const studentQueryLimiter = new SlidingWindowRateLimiter({
  maxAttempts: 10,
  windowMs: 5 * 60_000,
});

function isSmtpAccountUnactivatedError(errMessage?: string): boolean {
  const msg = String(errMessage || '').toLowerCase();
  return (
    msg.includes('not yet activated') ||
    msg.includes('502 5.7.0') ||
    msg.includes('smtp account is not') ||
    msg.includes('request activation')
  );
}

function isIpBlockedMailError(errMessage?: string): boolean {
  const msg = String(errMessage || '').toLowerCase();
  return (
    /\b525\s+5\.7\.1\b/.test(msg) ||
    msg.includes('unauthorized ip') ||
    msg.includes('unrecognised ip') ||
    msg.includes('unrecognized ip') ||
    msg.includes('authorized ips') ||
    msg.includes('ip address is not allowed')
  );
}

function isInvalidLoginMailError(errMessage?: string): boolean {
  const msg = String(errMessage || '').toLowerCase();
  if (isIpBlockedMailError(msg) || isSmtpAccountUnactivatedError(msg)) return false;
  return (
    msg.includes('535') ||
    msg.includes('authentication failed') ||
    msg.includes('invalid login') ||
    msg.includes('key not found') ||
    msg.includes('invalid api key') ||
    msg.includes('api key is not enabled')
  );
}

function isNonRetryableMailAuthError(errMessage?: string): boolean {
  return (
    isIpBlockedMailError(errMessage) ||
    isSmtpAccountUnactivatedError(errMessage) ||
    isInvalidLoginMailError(errMessage)
  );
}

function maskLoginHint(login?: string): string {
  const clean = String(login || '').trim().toLowerCase();
  if (!clean) return '';
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return `${clean.slice(0, 3)}***`;
  const local = clean.slice(0, atIdx);
  return `${local.slice(0, Math.min(3, local.length))}***${clean.slice(atIdx)}`;
}

function extractBlockedIp(errMessage?: string): string | undefined {
  const match = String(errMessage || '').match(
    /\b((?:\d{1,3}\.){3}\d{1,3}|(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4})\b/i
  );
  return match ? match[1] : undefined;
}

function classifyMailChannelError(
  errMessage?: string,
  channel: 'smtp' | 'api' = 'smtp'
): MailErrorGuidance {
  const raw = String(errMessage || '').trim();
  const lower = raw.toLowerCase();
  const extractedIp = extractBlockedIp(raw);

  if (!raw) {
    return {
      code: 'ok',
      headline: 'Connected and ready',
      explanation: 'Channel verified successfully.',
      fixSteps: [],
    };
  }

  if (isIpBlockedMailError(raw)) {
    const isRest =
      channel === 'api' || lower.includes('unrecognised ip') || lower.includes('unrecognized ip');
    return {
      code: isRest ? 'rest_ip_blocked' : 'ip_blocked_525',
      headline: isRest
        ? 'Brevo Authorized IP Blocking rejected this cloud IP (REST API)'
        : 'Brevo Authorized IP Blocking rejected Vercel’s IP (525 5.7.1)',
      explanation:
        'Every new Brevo account enables "Blocking of unknown IP addresses" by default. Because Vercel runs on rotating cloud servers, Brevo rejects logins until Authorized IP blocking is deactivated.',
      fixSteps: [
        'Log in to your new Brevo account → click your profile name (top right) → Security → Authorized IPs.',
        'Under "Blocking of unknown IP addresses" (API keys and SMTP keys), click Deactivate.',
        'In Vercel → Project Settings → Environment Variables, confirm BREVO_API_KEY, BREVO_SMTP_USER, and BREVO_SMTP_KEY all belong to the new Brevo account, then Redeploy.',
        'Return here and click Re-Test Connection to confirm both channels are ready without sending a student email.',
      ],
      extractedIp,
    };
  }

  if (isSmtpAccountUnactivatedError(raw)) {
    return {
      code: 'smtp_unactivated_502',
      headline: 'SMTP Relay is awaiting activation on this Brevo account (502 5.7.0)',
      explanation:
        'Brevo has not activated Transactional/SMTP sending on this new account yet, so SMTP Relay rejects outgoing mail.',
      fixSteps: [
        'Open your Brevo dashboard → Transactional → Email and complete account/SMTP activation.',
        'Add an already-activated BREVO_API_KEY (xkeysib-...) in Vercel Environment Variables so this portal automatically fails over to REST API v3.',
        'Click Re-Test Connection once activated or after redeploying Vercel.',
      ],
    };
  }

  if (isInvalidLoginMailError(raw)) {
    return {
      code: 'invalid_login_535',
      headline: 'Brevo login or key mismatch (535 / Invalid Credentials)',
      explanation:
        'The configured SMTP Login or API/SMTP key was rejected. This usually happens when switching Brevo accounts if BREVO_SMTP_USER still holds the previous account’s login.',
      fixSteps: [
        'In Brevo → SMTP & API → SMTP tab, copy the exact Login (example: xxxxx@smtp-brevo.com) and generate a fresh SMTP key (xsmtpsib-...).',
        'In Brevo → SMTP & API → API Keys tab, generate a fresh REST API v3 key (xkeysib-...).',
        'Update BREVO_SMTP_USER, BREVO_SMTP_KEY, and BREVO_API_KEY together in Vercel Environment Variables, save, and Redeploy.',
      ],
    };
  }

  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound')
  ) {
    return {
      code: 'network_timeout',
      headline: 'Temporary network timeout reaching Brevo',
      explanation:
        'The serverless host could not complete the handshake before timing out. Automatic failover will route through the backup channel when available.',
      fixSteps: [
        'Click Re-Test Connection in a few seconds.',
        'Verify BREVO_SMTP_HOST is smtp-relay.brevo.com and BREVO_SMTP_PORT is 587 (or 2525).',
        'Ensure BREVO_API_KEY is also configured in Vercel so HTTPS REST API v3 can handle delivery automatically.',
      ],
    };
  }

  return {
    code: 'unknown',
    headline: 'Mail channel verification failed',
    explanation: raw,
    fixSteps: [
      'Confirm your Brevo keys and verified sender email in Vercel Environment Variables.',
      'Check Brevo → Security → Authorized IPs is deactivated for Vercel serverless deployments.',
      'Click Re-Test Connection after saving changes.',
    ],
  };
}

function formatFriendlySmtpError(errMessage?: string): string {
  const raw = String(errMessage || '').trim();
  if (isIpBlockedMailError(raw)) {
    return 'Brevo blocked this server IP (525 5.7.1 Unauthorized IP address). In Brevo, open Security → Authorized IPs and click Deactivate on "Blocking of unknown IP addresses", verify BREVO_SMTP_USER matches your new account in Vercel, then re-test.';
  }
  if (isSmtpAccountUnactivatedError(raw)) {
    return 'Your SMTP Relay account is not activated by the mail provider yet (502 5.7.0). Activate Transactional/SMTP on that account, or add an already-activated BREVO_API_KEY in Vercel Environment Variables for instant automatic delivery.';
  }
  if (isInvalidLoginMailError(raw)) {
    return 'Brevo rejected the SMTP login/key (535 Invalid login). Confirm BREVO_SMTP_USER and BREVO_SMTP_KEY in Vercel both match your new Brevo account, then redeploy.';
  }
  return raw || 'SMTP delivery failed.';
}

function formatFriendlyRestError(errMessage?: string, status?: number): string {
  const raw = String(errMessage || '').trim();
  if (isSmtpAccountUnactivatedError(raw)) {
    return 'Brevo has not activated Transactional/SMTP sending on this new account yet. Your API keys and sender are connected properly—please email contact@brevo.com (or open a Brevo support ticket) to request Transactional/SMTP activation, then retry once Brevo approves it.';
  }
  if (isIpBlockedMailError(raw)) {
    return 'Brevo Authorized IP Blocking rejected this server IP on REST API v3. In Brevo, open Security → Authorized IPs and click Deactivate on "Blocking of unknown IP addresses", then click Re-Test Connection.';
  }
  if (isInvalidLoginMailError(raw) || status === 401) {
    return raw || 'Brevo REST API v3 key was rejected (HTTP 401). Confirm BREVO_API_KEY in server secrets belongs to your active Brevo account.';
  }
  return raw || `Email delivery was rejected (HTTP ${status || 502}).`;
}

function getOrderedTransports(cfg: ResolvedMailConfig): Array<'api' | 'smtp'> {
  const now = Date.now();
  const list: Array<'api' | 'smtp'> = [];
  if (cfg.mode === 'api_and_smtp') {
    const primary: 'api' | 'smtp' = cfg.primaryTransport === 'api' ? 'api' : 'smtp';
    const secondary: 'api' | 'smtp' = primary === 'api' ? 'smtp' : 'api';
    const primaryCooling =
      primary === 'smtp' ? now < smtpBlockedCooldownUntil : now < restBlockedCooldownUntil;
    const secondaryCooling =
      secondary === 'smtp' ? now < smtpBlockedCooldownUntil : now < restBlockedCooldownUntil;
    if (primaryCooling && !secondaryCooling) {
      list.push(secondary, primary);
    } else {
      list.push(primary, secondary);
    }
  } else if (cfg.hasRestApiKey) {
    list.push('api');
  } else if (cfg.hasSmtpConfig) {
    list.push('smtp');
  }
  return list;
}

function resolveMailConfig(): ResolvedMailConfig {
  const rawApiKey = String(process.env.BREVO_API_KEY || '').trim();
  const rawSmtpKey = String(process.env.BREVO_SMTP_KEY || '').trim();
  const rawSmtpUser = String(process.env.BREVO_SMTP_USER || '').trim();
  const smtpHost = String(process.env.BREVO_SMTP_HOST || '').trim() || DEFAULT_BREVO_SMTP_HOST;
  const parsedPort = Number.parseInt(String(process.env.BREVO_SMTP_PORT || '').trim(), 10);
  const smtpPort =
    Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : DEFAULT_BREVO_SMTP_PORT;
  const rawSenderEmail = String(process.env.BREVO_SENDER_EMAIL || '').trim().toLowerCase();
  const senderName = String(process.env.BREVO_SENDER_NAME || '').trim();
  const rawTransport = String(process.env.BREVO_TRANSPORT || '').trim().toLowerCase();
  const transportPreference: ResolvedMailConfig['transportPreference'] =
    rawTransport === 'api' || rawTransport === 'smtp' ? rawTransport : 'auto';
  const isVercelRuntime =
    process.env.VERCEL === '1' || String(process.env.VERCEL || '').toLowerCase() === 'true';

  const apiKeyIsSmtp = /^xsmtpsib-/i.test(rawApiKey);
  const restApiKey = apiKeyIsSmtp ? '' : rawApiKey;
  const smtpKey = rawSmtpKey || (apiKeyIsSmtp ? rawApiKey : '');
  const smtpUserIsExplicit = Boolean(rawSmtpUser);
  const smtpUser = rawSmtpUser;
  const senderEmail = rawSenderEmail || DEFAULT_UNIVERSITY_SENDER_EMAIL;

  const hasRestApiKey = Boolean(restApiKey);
  const hasSmtpConfig = Boolean(smtpUser && smtpKey && smtpHost);
  const mode: ResolvedMailConfig['mode'] =
    hasRestApiKey && hasSmtpConfig
      ? 'api_and_smtp'
      : hasSmtpConfig
        ? 'smtp'
        : hasRestApiKey
          ? 'api'
          : 'none';

  let primaryTransport: ResolvedMailConfig['primaryTransport'] = 'none';
  if (mode === 'api_and_smtp') {
    if (transportPreference === 'smtp') {
      primaryTransport = 'smtp';
    } else {
      primaryTransport = 'api';
    }
  } else if (hasSmtpConfig) {
    primaryTransport = 'smtp';
  } else if (hasRestApiKey) {
    primaryTransport = 'api';
  }

  const smtpUserFallbackWarning =
    Boolean(smtpKey) && !smtpUserIsExplicit
      ? 'BREVO_SMTP_USER is missing. Set BREVO_SMTP_USER to the SMTP Login (example: xxxxx@smtp-brevo.com) from your configured Brevo account.'
      : undefined;

  return {
    hasRestApiKey,
    restApiKey,
    hasSmtpConfig,
    smtpHost,
    smtpPort,
    smtpUser,
    smtpUserIsExplicit,
    smtpKey,
    senderEmail,
    senderName,
    mode,
    primaryTransport,
    transportPreference,
    isVercelRuntime,
    misplacedSmtpKeyWarning: undefined,
    smtpUserFallbackWarning,
  };
}

function createSmtpTransporter(cfg: ResolvedMailConfig) {
  return nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpPort === 465,
    auth: {
      user: cfg.smtpUser,
      pass: cfg.smtpKey,
    },
    connectionTimeout: 12_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

function isValidEmailAddress(email: string): boolean {
  const clean = String(email ?? '').trim();
  if (!clean || clean.length > 254 || /[\r\n]/.test(clean)) return false;
  return STRICT_EMAIL_RE.test(clean);
}

function sanitizeEmailHeaderText(value: string, maxLen = 240): string {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function escapeEmailHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizePlainText(raw: string, maxLen = 6000): string {
  return String(raw || '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLen);
}

function derivePlainTextFromHtmlServer(html: string, maxLen = 90_000): string {
  return String(html || '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, url: string, label: string) => {
      const cleanLabel = label.replace(/<[^>]+>/g, '').trim();
      if (!cleanLabel || cleanLabel === url) return url;
      return `${cleanLabel} (${url})`;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&middot;/gi, '·')
    .replace(/&mdash;/gi, '—')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#8226;/gi, '-')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLen);
}

function isRetryableSmtpError(errMsg: string): boolean {
  const lower = String(errMsg || '').toLowerCase();
  if (!lower || isNonRetryableMailAuthError(lower)) return false;
  if (
    lower.includes('525') ||
    lower.includes('535') ||
    lower.includes('550') ||
    lower.includes('552') ||
    lower.includes('554')
  ) {
    return false;
  }
  return (
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('econnection') ||
    lower.includes('esocket') ||
    lower.includes('timeout') ||
    lower.includes('rate limit') ||
    lower.includes('try again later') ||
    /\b4(21|50|51|52)\b/.test(lower)
  );
}

function sanitizePublicEmailUrl(rawUrl?: string): string {
  const clean = String(rawUrl ?? '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function isPrivateOrAuthGatedOrigin(rawUrl?: string): boolean {
  const clean = String(rawUrl ?? '').trim();
  if (!clean) return true;
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^ais-(dev|pre)-[a-z0-9.-]+\.run\.app$/i.test(host)
    );
  } catch {
    return true;
  }
}

function estimateBase64DecodedBytes(base64Content: string): number {
  const clean = String(base64Content ?? '')
    .replace(/^data:[^;]+;base64,/, '')
    .replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

function sanitizeBrevoTags(rawTags: unknown, maxTags = 5): string[] {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawTags) {
    const slug = sanitizeEmailHeaderText(String(raw ?? ''), 48)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length >= maxTags) break;
  }
  return out;
}

function sanitizeProxySafeHttpStatus(status: number): number {
  if (!Number.isInteger(status) || status < 400 || status > 599) return 500;
  // Upstream Brevo 401/403 responses can be intercepted and stripped by cloud reverse proxies;
  // map them to 422 so the structured JSON error explanation always reaches the browser intact.
  if (status === 401 || status === 403) return 422;
  if (status === 503) return 429;
  if (status === 502 || status === 504) return 500;
  return status;
}

function validateAttachment(
  attachment: BrevoAttachmentInput
): { ok: true; sanitized: BrevoAttachmentInput } | { ok: false; error: string } {
  const rawName = sanitizeEmailHeaderText(attachment?.name || '', 120).replace(
    /[\\/:"*?<>|]+/g,
    '_'
  );
  if (!rawName || !rawName.includes('.')) {
    return { ok: false, error: 'Attachment must have a valid filename with extension.' };
  }
  const ext = rawName.split('.').pop()?.toLowerCase() || '';
  if (!ALLOWED_ATTACHMENT_EXTS.has(ext)) {
    return {
      ok: false,
      error: `Unsupported attachment type ".${ext}". Allowed: PDF, PNG, JPG, WebP, CSV, TXT.`,
    };
  }
  const cleanB64 = String(attachment?.content || '')
    .replace(/^data:[^;]+;base64,/, '')
    .replace(/\s+/g, '');
  if (!cleanB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    return { ok: false, error: `Attachment "${rawName}" contains invalid base64 content.` };
  }
  if (estimateBase64DecodedBytes(cleanB64) > MAX_BREVO_ATTACHMENT_BYTES) {
    return { ok: false, error: `Attachment "${rawName}" exceeds the 6 MB limit.` };
  }
  return { ok: true, sanitized: { name: rawName, content: cleanB64 } };
}

function resolveVerifiedSender(params: {
  requestedEmail?: string;
  requestedName?: string;
  envSenderEmail?: string;
  envSenderName?: string;
  verifiedSenders: ReadonlyArray<BrevoVerifiedSenderInput>;
  authenticatedDomains?: ReadonlyArray<string>;
  accountEmail?: string;
  accountName?: string;
}): ResolvedVerifiedSenderResult {
  const activeSenders = params.verifiedSenders
    .filter((s) => Boolean(s?.active) && isValidEmailAddress(s?.email || ''))
    .map((s) => ({
      email: s.email.trim().toLowerCase(),
      name: sanitizeEmailHeaderText(s.name || '', 100),
    }));

  const authDomains = new Set(
    (params.authenticatedDomains || [])
      .map((d) => String(d || '').trim().toLowerCase().replace(/^@/, ''))
      .filter(Boolean)
  );

  const isVerifiedEmail = (candidate: string): boolean => {
    const norm = candidate.trim().toLowerCase();
    if (!isValidEmailAddress(norm)) return false;
    if (activeSenders.length === 0 && authDomains.size === 0) return true;
    if (activeSenders.some((s) => s.email === norm)) return true;
    const domain = norm.split('@')[1] || '';
    return Boolean(domain && authDomains.has(domain));
  };

  const preferredName =
    sanitizeEmailHeaderText(
      params.requestedName ||
        params.envSenderName ||
        activeSenders[0]?.name ||
        params.accountName ||
        'UETMEvents Portal',
      100
    ) || 'UETMEvents Portal';

  const reqEmail = String(params.requestedEmail || '').trim().toLowerCase();
  const envEmail = String(params.envSenderEmail || '').trim().toLowerCase();
  const normAccountEmail = isValidEmailAddress(params.accountEmail || '')
    ? String(params.accountEmail).trim().toLowerCase()
    : '';
  const primaryVerified =
    activeSenders[0] ||
    (normAccountEmail
      ? {
          email: normAccountEmail,
          name: sanitizeEmailHeaderText(params.accountName || '', 100),
        }
      : null);

  if (isValidEmailAddress(reqEmail)) {
    if (isVerifiedEmail(reqEmail)) {
      return {
        sender: { name: preferredName, email: reqEmail },
        fallbackApplied: false,
        accountMismatch: false,
        connectedAccountEmail: normAccountEmail || undefined,
      };
    }
    if (primaryVerified) {
      const accountMismatch = Boolean(normAccountEmail && normAccountEmail !== reqEmail);
      return {
        sender: { name: preferredName, email: primaryVerified.email },
        fallbackApplied: true,
        accountMismatch,
        connectedAccountEmail: normAccountEmail || undefined,
        unverifiedRequestedEmail: reqEmail,
        suggestedReplyTo: { email: reqEmail, name: preferredName },
        warning: accountMismatch
          ? `Server BREVO_API_KEY is still connected to Brevo account "${normAccountEmail}" instead of "${reqEmail}". Replace BREVO_API_KEY, BREVO_SMTP_USER, and BREVO_SMTP_KEY in Server Secrets / Vercel with keys from your "${reqEmail}" Brevo account.`
          : `Sender "${reqEmail}" is not verified yet. Sending via verified sender "${primaryVerified.email}" with replies routed to "${reqEmail}".`,
      };
    }
  }

  if (isValidEmailAddress(envEmail)) {
    if (isVerifiedEmail(envEmail)) {
      return {
        sender: { name: preferredName, email: envEmail },
        fallbackApplied: false,
        accountMismatch: false,
        connectedAccountEmail: normAccountEmail || undefined,
      };
    }
    if (primaryVerified) {
      const accountMismatch = Boolean(normAccountEmail && normAccountEmail !== envEmail);
      return {
        sender: { name: preferredName, email: primaryVerified.email },
        fallbackApplied: true,
        accountMismatch,
        connectedAccountEmail: normAccountEmail || undefined,
        unverifiedRequestedEmail: envEmail,
        suggestedReplyTo: { email: envEmail, name: preferredName },
        warning: accountMismatch
          ? `Server BREVO_API_KEY is still connected to Brevo account "${normAccountEmail}" instead of "${envEmail}". Replace BREVO_API_KEY, BREVO_SMTP_USER, and BREVO_SMTP_KEY in Server Secrets / Vercel with keys from your "${envEmail}" Brevo account.`
          : `Configured sender "${envEmail}" is not verified yet. Using verified sender "${primaryVerified.email}" with replies routed to "${envEmail}".`,
      };
    }
  }

  if (primaryVerified) {
    return {
      sender: { name: preferredName, email: primaryVerified.email },
      fallbackApplied: false,
      accountMismatch: false,
      connectedAccountEmail: normAccountEmail || undefined,
    };
  }
  return { sender: null, fallbackApplied: false, accountMismatch: false };
}

function resolveEffectiveReplyTo(
  requestedReplyTo: { email?: string; name?: string } | undefined,
  senderResult: ResolvedVerifiedSenderResult
): { email: string; name?: string } | undefined {
  if (requestedReplyTo && isValidEmailAddress(requestedReplyTo.email || '')) {
    return {
      email: String(requestedReplyTo.email).trim().toLowerCase(),
      name: sanitizeEmailHeaderText(requestedReplyTo.name || '', 120) || undefined,
    };
  }
  if (senderResult.suggestedReplyTo && isValidEmailAddress(senderResult.suggestedReplyTo.email)) {
    return {
      email: senderResult.suggestedReplyTo.email.trim().toLowerCase(),
      name: sanitizeEmailHeaderText(senderResult.suggestedReplyTo.name || '', 120) || undefined,
    };
  }
  return undefined;
}

function prepareEmailHtmlForDelivery(params: {
  htmlContent: string;
  hostedDefaultLogoUrl?: string;
  allowInlineCidAttachment?: boolean;
  defaultLogoBase64?: string;
}): {
  htmlContent: string;
  inlineAttachments: BrevoAttachmentInput[];
} {
  const targetDefaultLogo =
    sanitizePublicEmailUrl(params.hostedDefaultLogoUrl) ||
    DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL;
  const allowCid = Boolean(params.allowInlineCidAttachment);
  const inlineAttachments: BrevoAttachmentInput[] = [];
  let html = String(params.htmlContent ?? '');
  const escapedTarget = escapeEmailHtml(targetDefaultLogo);

  html = html.replace(
    /(<img\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi,
    (fullMatch, prefix: string, rawSrc: string, suffix: string) => {
      const src = rawSrc.trim();
      const isEmailLogoTag = /\bclass=["'][^"']*\bemail-logo\b[^"']*["']/i.test(fullMatch);

      // Default University Logo: ALWAYS serve via fast public Vercel HTTPS CDN URL
      // so Gmail, Outlook, Yahoo, and Apple Mail render it reliably with zero MIME/CID stripping.
      if (
        src === DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL ||
        src === LEGACY_UETM_SITE_LOGO_URL ||
        src === DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH ||
        src.endsWith('/assets/aistudio/small_logo_3a03b7a5.png')
      ) {
        if (
          /^https?:\/\//i.test(src) &&
          !isPrivateOrAuthGatedOrigin(src) &&
          src !== LEGACY_UETM_SITE_LOGO_URL &&
          !params.hostedDefaultLogoUrl
        ) {
          return `${prefix}${escapeEmailHtml(src)}${suffix}`;
        }
        return `${prefix}${escapedTarget}${suffix}`;
      }

      if (isEmailLogoTag && /^https?:\/\//i.test(src) && isPrivateOrAuthGatedOrigin(src)) {
        return `${prefix}${escapedTarget}${suffix}`;
      }

      if (isEmailLogoTag && SAFE_RASTER_DATA_URI_RE.test(src)) {
        if (allowCid) {
          const match = src.match(SAFE_RASTER_DATA_URI_RE);
          if (match) {
            const rawExt = match[1].toLowerCase();
            const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
            const b64 = match[2].replace(/\s+/g, '');
            const cidName = `dept-logo-${ext}@uetmardan.edu.pk`;
            if (b64 && estimateBase64DecodedBytes(b64) <= 500_000) {
              if (!inlineAttachments.some((a) => a.name === cidName)) {
                inlineAttachments.push({ name: cidName, content: b64 });
              }
              return `${prefix}cid:${cidName}${suffix}`;
            }
          }
        }
        return `${prefix}${escapedTarget}${suffix}`;
      }

      return fullMatch;
    }
  );

  return { htmlContent: html, inlineAttachments };
}

async function callBrevoApi<T = unknown>(
  apiKey: string,
  endpointPath: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown } = {}
): Promise<{ ok: boolean; status: number; data: T }> {
  const upstream = await fetch(`${BREVO_API_BASE}${endpointPath}`, {
    method: options.method || 'GET',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await upstream.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  return { ok: upstream.ok, status: upstream.status, data: data as T };
}

async function callBrevoApiWithRetry<T = unknown>(
  apiKey: string,
  endpointPath: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown } = {},
  maxRetries = 2
): Promise<{ ok: boolean; status: number; data: T }> {
  let attempt = 0;
  while (true) {
    try {
      const res = await callBrevoApi<T>(apiKey, endpointPath, options);
      const retryableStatus = res.status === 408 || res.status === 429 || res.status >= 500;
      if (res.ok || !retryableStatus || attempt >= maxRetries) {
        return res;
      }
      attempt += 1;
      await new Promise((r) => setTimeout(r, 500 * attempt + Math.min(400, attempt * 200)));
    } catch (err) {
      if (attempt >= maxRetries) {
        return {
          ok: false,
          status: 503,
          data: {
            message: err instanceof Error ? err.message : 'Temporary network error reaching mail server.',
          } as T,
        };
      }
      attempt += 1;
      await new Promise((r) => setTimeout(r, 500 * attempt + Math.min(400, attempt * 200)));
    }
  }
}

async function getVerifiedCatalog(apiKey: string, forceRefresh = false): Promise<BrevoSenderCatalog> {
  if (!forceRefresh && cachedCatalog && Date.now() - cachedCatalog.fetchedAt < 60_000) {
    return cachedCatalog;
  }
  const [sendersRes, domainsRes, accountRes] = await Promise.all([
    callBrevoApi<{
      senders?: Array<{ id?: number; name?: string; email?: string; active?: boolean }>;
    }>(apiKey, '/senders').catch(() => ({ ok: false, status: 500, data: {} as { senders?: [] } })),
    callBrevoApi<{
      domains?: Array<{ domain_name?: string; authenticated?: boolean; verified?: boolean }>;
    }>(apiKey, '/senders/domains').catch(() => ({
      ok: false,
      status: 500,
      data: {} as { domains?: [] },
    })),
    callBrevoApi<{ email?: string; companyName?: string }>(apiKey, '/account').catch(() => ({
      ok: false,
      status: 500,
      data: {} as { email?: string; companyName?: string },
    })),
  ]);

  const senders = Array.isArray(sendersRes.data?.senders)
    ? sendersRes.data.senders
        .filter((s) => isValidEmailAddress(s.email || ''))
        .map((s) => ({
          id: s.id ?? 0,
          name: sanitizeEmailHeaderText(s.name || '', 100),
          email: String(s.email || '').trim().toLowerCase(),
          active: Boolean(s.active),
        }))
    : [];

  const authenticatedDomains = Array.isArray(domainsRes.data?.domains)
    ? domainsRes.data.domains
        .filter((d) => Boolean(d?.authenticated || d?.verified) && Boolean(d?.domain_name))
        .map((d) => String(d.domain_name || '').trim().toLowerCase())
    : [];

  const catalog: BrevoSenderCatalog = {
    fetchedAt: Date.now(),
    senders,
    authenticatedDomains,
    accountEmail: String(accountRes.data?.email || '').trim().toLowerCase(),
    accountName: sanitizeEmailHeaderText(accountRes.data?.companyName || '', 100),
  };

  if (sendersRes.ok || accountRes.ok) {
    cachedCatalog = catalog;
  }
  return catalog;
}

function resolvePublicVercelLogoUrlFromReq(req?: VercelRequest): string {
  if (req) {
    const safeOrigin = validateExternalOriginFromReq(req);
    const candidate = `${safeOrigin}${DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH}`;
    if (!isPrivateOrAuthGatedOrigin(candidate)) {
      return candidate;
    }
  }
  return DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL;
}

async function loadBundledUniversityLogoBase64(publicLogoUrl: string): Promise<string> {
  if (cachedDefaultLogoBase64) return cachedDefaultLogoBase64;
  const candidatePaths = [
    path.join(process.cwd(), 'public', 'assets', 'aistudio', 'small_logo_3a03b7a5.png'),
    path.join(process.cwd(), 'dist', 'assets', 'aistudio', 'small_logo_3a03b7a5.png'),
  ];
  for (const p of candidatePaths) {
    try {
      if (fs.existsSync(p)) {
        const buf = fs.readFileSync(p);
        if (buf.length > 100 && buf.length <= 500_000) {
          cachedDefaultLogoBase64 = buf.toString('base64');
          return cachedDefaultLogoBase64;
        }
      }
    } catch {
      // Try next candidate
    }
  }
  const now = Date.now();
  if (now - defaultLogoLoadAttemptedAt < 5 * 60 * 1000) return '';
  defaultLogoLoadAttemptedAt = now;
  try {
    const resp = await fetch(publicLogoUrl);
    if (resp.ok) {
      const ab = await resp.arrayBuffer();
      if (ab.byteLength > 100 && ab.byteLength <= 500_000) {
        cachedDefaultLogoBase64 = Buffer.from(ab).toString('base64');
        return cachedDefaultLogoBase64;
      }
    }
  } catch {
    // Non-blocking: HTML will still retain the public Vercel HTTPS logo URL
  }
  return '';
}

async function resolveHostedEmailLogoUrl(
  _cfg: ResolvedMailConfig,
  req?: VercelRequest
): Promise<string> {
  // Always use the portal's fast Vercel Edge CDN HTTPS PNG (HTTP 200, image/png, 32 KB, global CDN)
  return resolvePublicVercelLogoUrlFromReq(req);
}

function guessInlineMimeType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.includes('jpg') || lower.includes('jpeg')) return 'image/jpeg';
  if (lower.includes('webp')) return 'image/webp';
  if (lower.includes('gif')) return 'image/gif';
  return 'image/png';
}

async function sendViaSmtp(
  cfg: ResolvedMailConfig,
  params: {
    sender: { name: string; email: string };
    to: { email: string; name?: string };
    replyTo?: { email: string; name?: string };
    subject: string;
    htmlContent: string;
    textContent?: string;
    attachments?: BrevoAttachmentInput[];
    inlineAttachments?: BrevoAttachmentInput[];
    tags?: string[];
    formReferenceId?: string;
  }
): Promise<{ ok: true; messageId: string; retried?: boolean } | { ok: false; error: string }> {
  const mailAttachments: Array<{
    filename: string;
    content: Buffer;
    cid?: string;
    contentDisposition?: 'inline' | 'attachment';
    contentType?: string;
  }> = [];
  for (const att of params.attachments || []) {
    mailAttachments.push({
      filename: att.name,
      content: Buffer.from(att.content, 'base64'),
      contentDisposition: 'attachment',
    });
  }
  for (const inlineAtt of params.inlineAttachments || []) {
    if (!mailAttachments.some((a) => a.cid === inlineAtt.name)) {
      const mime = guessInlineMimeType(inlineAtt.name);
      const safeExt = mime.split('/')[1] === 'jpeg' ? 'jpg' : mime.split('/')[1] || 'png';
      mailAttachments.push({
        filename: `department-logo.${safeExt}`,
        content: Buffer.from(inlineAtt.content, 'base64'),
        cid: inlineAtt.name,
        contentDisposition: 'inline',
        contentType: mime,
      });
    }
  }

  const headers: Record<string, string> = {};
  if (params.tags && params.tags.length > 0) {
    headers['X-Mailin-Tag'] = params.tags.join(',');
  }
  const cleanFormRef = sanitizeEmailHeaderText(params.formReferenceId || '', 128);
  if (cleanFormRef && /^[a-zA-Z0-9_-]{1,128}$/.test(cleanFormRef)) {
    headers['X-Form-Reference'] = cleanFormRef;
  }

  const resolvedText =
    (typeof params.textContent === 'string' && params.textContent.trim()) ||
    derivePlainTextFromHtmlServer(params.htmlContent);

  const mailOptions = {
    from: params.sender.name
      ? `"${params.sender.name.replace(/"/g, '')}" <${params.sender.email}>`
      : params.sender.email,
    to: params.to.name
      ? `"${params.to.name.replace(/"/g, '')}" <${params.to.email}>`
      : params.to.email,
    replyTo: params.replyTo
      ? params.replyTo.name
        ? `"${params.replyTo.name.replace(/"/g, '')}" <${params.replyTo.email}>`
        : params.replyTo.email
      : undefined,
    subject: params.subject,
    html: params.htmlContent,
    text: resolvedText,
    attachments: mailAttachments.length > 0 ? mailAttachments : undefined,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
  };

  let attempt = 0;
  const maxRetries = 2;
  while (true) {
    try {
      const transporter = createSmtpTransporter(cfg);
      const info = await transporter.sendMail(mailOptions);
      return { ok: true, messageId: String(info.messageId || ''), retried: attempt > 0 };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'SMTP delivery failed.';
      if (attempt < maxRetries && isRetryableSmtpError(errMsg)) {
        attempt += 1;
        await new Promise((r) => setTimeout(r, 500 * attempt));
        continue;
      }
      return { ok: false, error: errMsg };
    }
  }
}

async function runWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

const MAX_BREVO_RAW_BODY_BYTES = 12 * 1024 * 1024;

async function parseJsonBody(req: VercelRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object') {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      return JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    totalBytes += buf.length;
    if (totalBytes > MAX_BREVO_RAW_BODY_BYTES) {
      throw new Error('Request payload exceeds maximum allowed size (12 MB).');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function sendJson(res: VercelResponse, statusCode: number, body: unknown) {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(statusCode).json(body);
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function resolveActionFromReq(req: VercelRequest): string {
  const fromQuery = Array.isArray(req.query?.action)
    ? req.query?.action[0]
    : req.query?.action || '';
  if (fromQuery) return String(fromQuery).trim().toLowerCase();
  const pathname = String(req.url || '').split('?')[0];
  const match = pathname.match(/\/api\/brevo\/([^/]+)/i);
  return match?.[1] ? match[1].trim().toLowerCase() : '';
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseFromHeader(raw: string): { name: string; email: string } {
  const clean = String(raw || '').trim();
  const angle = clean.match(/^(.*?)<([^<>]+)>$/);
  if (angle) {
    const email = angle[2].trim().toLowerCase();
    const name = angle[1].replace(/^["']|["']$/g, '').trim() || email.split('@')[0];
    return { name: sanitizeEmailHeaderText(name, 120), email };
  }
  const email = clean.toLowerCase();
  return { name: email.split('@')[0] || 'Student', email };
}

async function writeInboundQueryToFirestore(params: {
  formId: string;
  senderName: string;
  senderEmail: string;
  recipientEmail: string;
  subject: string;
  bodyText: string;
}): Promise<{ ok: boolean; docId?: string; error?: string }> {
  const docId = `fmail-in-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const cleanFormId = params.formId.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanFormId) || INTERNAL_PUBLIC_FORM_PREFIX_RE.test(cleanFormId)) {
    return { ok: false, error: 'Could not identify a valid target Form ID.' };
  }

  let formTitle = 'Form Query';
  let workspaceId = '';
  try {
    const formUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/${encodeURIComponent(FIRESTORE_DATABASE_ID)}/documents/publicForms/${encodeURIComponent(cleanFormId)}`;
    const formRes = await fetch(formUrl);
    if (!formRes.ok) {
      return { ok: false, error: `Target form "${cleanFormId}" was not found.` };
    }
    const formDoc = (await formRes.json()) as {
      fields?: {
        title?: { stringValue?: string };
        workspaceId?: { stringValue?: string };
      };
    };
    formTitle = (formDoc.fields?.title?.stringValue || 'Form Query').slice(0, 200);
    workspaceId = (formDoc.fields?.workspaceId?.stringValue || '').slice(0, 128);
  } catch {
    return { ok: false, error: 'Unable to verify target form in cloud database.' };
  }

  const nowIso = new Date().toISOString();
  const dataFields: Record<string, { stringValue: string }> = {
    __emailChannel: { stringValue: 'form_email' },
    direction: { stringValue: 'inbound' },
    source: { stringValue: 'email-webhook' },
    emailStatus: { stringValue: 'open' },
    formTitle: { stringValue: formTitle },
    workspaceId: { stringValue: workspaceId },
    senderName: { stringValue: params.senderName.slice(0, 140) || 'Student' },
    senderEmail: { stringValue: params.senderEmail.slice(0, 254) },
    recipientEmail: { stringValue: params.recipientEmail.slice(0, 254) },
    subject: { stringValue: params.subject.slice(0, 240) || 'Student Email Query' },
    bodyText: { stringValue: params.bodyText.slice(0, 6000) || '(Empty message)' },
    repliesJson: { stringValue: '[]' },
  };

  const fields: Record<string, unknown> = {
    recordId: { stringValue: docId },
    formId: { stringValue: cleanFormId },
    submittedAt: { stringValue: nowIso },
    status: { stringValue: 'Pending' },
    syncState: { stringValue: 'Synced' },
    source: { stringValue: 'public-link' },
    data: { mapValue: { fields: dataFields } },
  };

  const docPath = `projects/${FIRESTORE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/submissions/${docId}`;
  const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/${encodeURIComponent(FIRESTORE_DATABASE_ID)}/documents:commit`;
  const commitRes = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: { name: docPath, fields },
          currentDocument: { exists: false },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
      ],
    }),
  });
  if (!commitRes.ok) {
    const errText = await commitRes.text().catch(() => '');
    return {
      ok: false,
      error: `Cloud inbox save rejected (${commitRes.status}): ${errText.slice(0, 180)}`,
    };
  }
  return { ok: true, docId };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const action = resolveActionFromReq(req);
  const cfg = resolveMailConfig();
  const isPublicAction = action === 'inbound' || action === 'student-query';

  if (!isPublicAction) {
    const actor = await authenticatePortalRequest(req, req._deptosStores);
    if (!actor) {
      return sendJson(res, 401, {
        ok: false,
        error: 'Authentication required to access email services.',
      });
    }
    if (actor.role !== 'admin' && actor.role !== 'department') {
      return sendJson(res, 403, {
        ok: false,
        error: 'Administrator or Department access required for email operations.',
      });
    }
  }

  try {
    // 1. GET /api/brevo/status
    if (action === 'status') {
      if (req.method !== 'GET') {
        return sendJson(res, 405, { error: 'Method not allowed.' });
      }
      if (cfg.mode === 'none') {
        return sendJson(res, 200, {
          configured: false,
          connected: false,
          transportMode: 'none',
          senders: [],
          defaultSenderEmail: '',
          defaultSenderName: cfg.senderName,
          message:
            cfg.misplacedSmtpKeyWarning ||
            'Email delivery service is not configured on the server yet.',
        });
      }

      // Try ordered transports (bidirectional auto-fallback between REST API v3 and SMTP Relay)
      const ordered = getOrderedTransports(cfg);
      let firstError = '';

      for (const route of ordered) {
        if (route === 'api' && cfg.hasRestApiKey) {
          const forceRefresh = req.query?.refresh === '1';
          const [accountRes, catalog] = await Promise.all([
            callBrevoApi<{
              email?: string;
              companyName?: string;
              plan?: Array<{ type?: string; credits?: number }>;
              message?: string;
            }>(cfg.restApiKey, '/account'),
            getVerifiedCatalog(cfg.restApiKey, forceRefresh),
          ]);

          if (accountRes.ok) {
            restBlockedCooldownUntil = 0;
            const activePlan = Array.isArray(accountRes.data?.plan) ? accountRes.data.plan[0] : undefined;
            const resolvedDefault = resolveVerifiedSender({
              envSenderEmail: cfg.senderEmail,
              envSenderName: cfg.senderName,
              verifiedSenders: catalog.senders,
              authenticatedDomains: catalog.authenticatedDomains,
              accountEmail: accountRes.data?.email || catalog.accountEmail,
              accountName: accountRes.data?.companyName || catalog.accountName,
            });
            return sendJson(res, 200, {
              configured: true,
              connected: true,
              transportMode: cfg.mode,
              primaryTransport: 'api',
              smtpConfigured: cfg.hasSmtpConfig,
              apiConfigured: true,
              accountEmail: accountRes.data?.email || '',
              companyName: accountRes.data?.companyName || '',
              planType: activePlan?.type || 'free',
              creditsRemaining: typeof activePlan?.credits === 'number' ? activePlan.credits : null,
              senders: catalog.senders,
              authenticatedDomains: catalog.authenticatedDomains,
              defaultSenderEmail: resolvedDefault.sender?.email || '',
              defaultSenderName:
                cfg.senderName ||
                resolvedDefault.sender?.name ||
                accountRes.data?.companyName ||
                '',
              configuredSenderEmail: cfg.senderEmail,
              suggestedReplyTo: resolvedDefault.suggestedReplyTo?.email || cfg.senderEmail,
              senderFallbackApplied: resolvedDefault.fallbackApplied,
              accountMismatch: Boolean(resolvedDefault.accountMismatch),
              unverifiedRequestedEmail: resolvedDefault.unverifiedRequestedEmail || '',
              senderWarning: resolvedDefault.warning || '',
            });
          }
          const restErr = formatFriendlyRestError(accountRes.data?.message, accountRes.status);
          if (!firstError) firstError = restErr;
          if (isNonRetryableMailAuthError(accountRes.data?.message)) {
            restBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
          }
        }

        if (route === 'smtp' && cfg.hasSmtpConfig) {
          try {
            const transporter = createSmtpTransporter(cfg);
            await transporter.verify();
            smtpBlockedCooldownUntil = 0;
            const defaultEmail = isValidEmailAddress(cfg.senderEmail)
              ? cfg.senderEmail
              : '';
            const defaultName = cfg.senderName || 'Department of Computer Science — UET Mardan';
            return sendJson(res, 200, {
              configured: true,
              connected: true,
              transportMode: cfg.mode,
              primaryTransport: 'smtp',
              smtpConfigured: true,
              apiConfigured: cfg.hasRestApiKey,
              accountEmail: defaultEmail,
              companyName: defaultName,
              planType: 'smtp-relay',
              creditsRemaining: null,
              senders: [{ id: 1, name: defaultName, email: defaultEmail, active: true }],
              authenticatedDomains: [],
              defaultSenderEmail: defaultEmail,
              defaultSenderName: defaultName,
              suggestedReplyTo: defaultEmail,
              senderFallbackApplied: false,
              senderWarning: '',
            });
          } catch (smtpErr) {
            const rawSmtpMsg = smtpErr instanceof Error ? smtpErr.message : 'SMTP credentials could not be verified.';
            if (isNonRetryableMailAuthError(rawSmtpMsg)) {
              smtpBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
            }
            if (!firstError) firstError = formatFriendlySmtpError(rawSmtpMsg);
          }
        }
      }

      return sendJson(res, 200, {
        configured: true,
        connected: false,
        transportMode: cfg.mode,
        primaryTransport: cfg.primaryTransport,
        smtpConfigured: cfg.hasSmtpConfig,
        apiConfigured: cfg.hasRestApiKey,
        senders: [],
        defaultSenderEmail: cfg.senderEmail,
        defaultSenderName: cfg.senderName,
        suggestedReplyTo: cfg.senderEmail,
        message: firstError || 'Email service credentials could not be verified.',
      });
    }

    // 1a. GET/POST /api/brevo/test-connection (Non-sending live diagnostic probe for BOTH REST API v3 & SMTP Relay)
    if (action === 'test-connection') {
      if (req.method !== 'GET' && req.method !== 'POST') {
        return sendJson(res, 405, { error: 'Method not allowed.' });
      }

      const [restProbe, smtpProbe] = await Promise.all([
        (async () => {
          if (!cfg.hasRestApiKey) {
            return {
              configured: false,
              ok: false,
              code: 'not_configured' as MailConnectionErrorCode,
              headline: 'REST API v3 key not set',
              explanation:
                'Add BREVO_API_KEY (xkeysib-...) in Vercel Environment Variables for instant HTTPS delivery and automatic failover.',
              fixSteps: [
                'In Brevo → SMTP & API → API Keys tab, generate a v3 API key (xkeysib-...).',
                'Add BREVO_API_KEY to Vercel → Project Settings → Environment Variables and Redeploy.',
              ],
              latencyMs: 0,
            };
          }
          const started = Date.now();
          try {
            const [accRes, sendersRes] = await Promise.all([
              callBrevoApi<{ email?: string; companyName?: string; message?: string }>(
                cfg.restApiKey,
                '/account'
              ),
              callBrevoApi<{ senders?: Array<{ active?: boolean }> }>(cfg.restApiKey, '/senders'),
            ]);
            const latencyMs = Date.now() - started;
            if (accRes.ok) {
              restBlockedCooldownUntil = 0;
              const activeSendersCount = Array.isArray(sendersRes.data?.senders)
                ? sendersRes.data.senders.filter((s) => s.active !== false).length
                : 0;
              return {
                configured: true,
                ok: true,
                code: 'ok' as MailConnectionErrorCode,
                headline: 'REST API v3 connected',
                explanation: accRes.data?.email
                  ? `Authenticated to Brevo account ${accRes.data.email} (${activeSendersCount} active sender${activeSendersCount === 1 ? '' : 's'}).`
                  : 'REST API v3 verified and ready to send.',
                fixSteps: [] as string[],
                accountEmail: accRes.data?.email || '',
                activeSendersCount,
                latencyMs,
              };
            }
            const rawErr = accRes.data?.message || `HTTP ${accRes.status}`;
            if (isNonRetryableMailAuthError(rawErr)) {
              restBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
            }
            const guidance = classifyMailChannelError(rawErr, 'api');
            return {
              configured: true,
              ok: false,
              ...guidance,
              rawError: rawErr.slice(0, 260),
              latencyMs,
            };
          } catch (err) {
            const rawErr = err instanceof Error ? err.message : 'Network error reaching Brevo REST API.';
            const guidance = classifyMailChannelError(rawErr, 'api');
            return {
              configured: true,
              ok: false,
              ...guidance,
              rawError: rawErr.slice(0, 260),
              latencyMs: Date.now() - started,
            };
          }
        })(),
        (async () => {
          if (!cfg.hasSmtpConfig) {
            return {
              configured: false,
              ok: false,
              code: 'not_configured' as MailConnectionErrorCode,
              headline: 'SMTP Relay not configured',
              explanation:
                'Add BREVO_SMTP_USER and BREVO_SMTP_KEY in Vercel Environment Variables if you want SMTP Relay alongside REST API v3.',
              fixSteps: [
                'In Brevo → SMTP & API → SMTP tab, copy Login and generate an SMTP key (xsmtpsib-...).',
                'Add BREVO_SMTP_USER and BREVO_SMTP_KEY to Vercel Environment Variables and Redeploy.',
              ],
              host: cfg.smtpHost,
              port: cfg.smtpPort,
              loginHint: '',
              smtpUserExplicit: cfg.smtpUserIsExplicit,
              smtpUserFallbackWarning: cfg.smtpUserFallbackWarning,
              latencyMs: 0,
            };
          }
          const started = Date.now();
          try {
            const transporter = createSmtpTransporter(cfg);
            await transporter.verify();
            smtpBlockedCooldownUntil = 0;
            return {
              configured: true,
              ok: true,
              code: 'ok' as MailConnectionErrorCode,
              headline: 'SMTP Relay connected',
              explanation: `STARTTLS handshake verified on ${cfg.smtpHost}:${cfg.smtpPort} (${maskLoginHint(cfg.smtpUser)}).`,
              fixSteps: [] as string[],
              host: cfg.smtpHost,
              port: cfg.smtpPort,
              loginHint: maskLoginHint(cfg.smtpUser),
              smtpUserExplicit: cfg.smtpUserIsExplicit,
              smtpUserFallbackWarning: cfg.smtpUserFallbackWarning,
              latencyMs: Date.now() - started,
            };
          } catch (err) {
            const rawErr = err instanceof Error ? err.message : 'SMTP verification failed.';
            if (isNonRetryableMailAuthError(rawErr)) {
              smtpBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
            }
            const guidance = classifyMailChannelError(rawErr, 'smtp');
            return {
              configured: true,
              ok: false,
              ...guidance,
              rawError: rawErr.slice(0, 260),
              host: cfg.smtpHost,
              port: cfg.smtpPort,
              loginHint: maskLoginHint(cfg.smtpUser),
              smtpUserExplicit: cfg.smtpUserIsExplicit,
              smtpUserFallbackWarning: cfg.smtpUserFallbackWarning,
              latencyMs: Date.now() - started,
            };
          }
        })(),
      ]);

      const anyConfigured = cfg.hasRestApiKey || cfg.hasSmtpConfig;
      const bothReady = restProbe.ok && smtpProbe.ok;
      const anyReady = restProbe.ok || smtpProbe.ok;

      let overallStatus: 'ready' | 'degraded_failover' | 'blocked' | 'unconfigured' = 'unconfigured';
      if (!anyConfigured) {
        overallStatus = 'unconfigured';
      } else if (bothReady || (anyReady && (!cfg.hasRestApiKey || !cfg.hasSmtpConfig))) {
        overallStatus = 'ready';
      } else if (anyReady) {
        overallStatus = 'degraded_failover';
      } else {
        overallStatus = 'blocked';
      }

      const activeRoute: 'api' | 'smtp' | 'none' =
        cfg.primaryTransport === 'api'
          ? restProbe.ok
            ? 'api'
            : smtpProbe.ok
              ? 'smtp'
              : 'none'
          : smtpProbe.ok
            ? 'smtp'
            : restProbe.ok
              ? 'api'
              : 'none';

      const primaryGuidance =
        !smtpProbe.ok && smtpProbe.configured
          ? {
              channel: 'smtp' as const,
              code: smtpProbe.code,
              headline: smtpProbe.headline,
              explanation: smtpProbe.explanation,
              fixSteps: smtpProbe.fixSteps,
              extractedIp: 'extractedIp' in smtpProbe ? smtpProbe.extractedIp : undefined,
            }
          : !restProbe.ok && restProbe.configured
            ? {
                channel: 'api' as const,
                code: restProbe.code,
                headline: restProbe.headline,
                explanation: restProbe.explanation,
                fixSteps: restProbe.fixSteps,
                extractedIp: 'extractedIp' in restProbe ? restProbe.extractedIp : undefined,
              }
            : null;

      return sendJson(res, 200, {
        ok: anyReady,
        checkedAt: new Date().toISOString(),
        overallStatus,
        activeRoute,
        failoverAvailable: bothReady,
        runtime: cfg.isVercelRuntime ? 'vercel' : 'server',
        transportPreference: cfg.transportPreference,
        envChecklist: {
          hasApiKey: cfg.hasRestApiKey,
          hasSmtpKey: Boolean(cfg.smtpKey),
          hasSmtpUserExplicit: cfg.smtpUserIsExplicit,
          hasSenderEmail: Boolean(process.env.BREVO_SENDER_EMAIL),
          senderEmail: cfg.senderEmail,
        },
        rest: restProbe,
        smtp: smtpProbe,
        primaryGuidance,
      });
    }

    // 1b. GET /api/brevo/delivery-events (Live transactional delivery log: delivered, bounced, blocked, spam, deferred)
    if (action === 'delivery-events') {
      if (req.method !== 'GET') {
        return sendJson(res, 405, { error: 'Method not allowed.' });
      }
      if (!cfg.hasRestApiKey) {
        return sendJson(res, 200, {
          ok: true,
          supported: false,
          events: [],
          message:
            'Live delivery tracking requires a server transactional reporting key (BREVO_API_KEY) alongside SMTP credentials.',
        });
      }

      const rawDays = Number(Array.isArray(req.query?.days) ? req.query?.days[0] : req.query?.days);
      const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(30, Math.floor(rawDays))) : 14;
      const rawLimit = Number(Array.isArray(req.query?.limit) ? req.query?.limit[0] : req.query?.limit);
      const limit = Number.isFinite(rawLimit) ? Math.max(10, Math.min(300, Math.floor(rawLimit))) : 150;
      const rawEmail = String(
        Array.isArray(req.query?.email) ? req.query?.email[0] : req.query?.email || ''
      )
        .trim()
        .toLowerCase();
      const rawEvent = String(
        Array.isArray(req.query?.event) ? req.query?.event[0] : req.query?.event || ''
      ).trim();

      const ALLOWED_EVENTS = new Set([
        'delivered',
        'opened',
        'clicks',
        'deferred',
        'softBounces',
        'hardBounces',
        'invalid',
        'blocked',
        'spam',
        'unsubscribed',
        'requests',
      ]);

      const qs = new URLSearchParams();
      qs.set('days', String(days));
      qs.set('limit', String(limit));
      qs.set('sort', 'desc');
      if (rawEmail && isValidEmailAddress(rawEmail)) {
        qs.set('email', rawEmail);
      }
      if (rawEvent && ALLOWED_EVENTS.has(rawEvent)) {
        qs.set('event', rawEvent);
      }

      const eventsRes = await callBrevoApiWithRetry<{
        events?: Array<Record<string, unknown>>;
        message?: string;
      }>(cfg.restApiKey, `/smtp/statistics/events?${qs.toString()}`, { method: 'GET' }, 1);

      if (!eventsRes.ok) {
        return sendJson(res, sanitizeProxySafeHttpStatus(eventsRes.status), {
          ok: false,
          supported: true,
          events: [],
          error:
            eventsRes.data?.message ||
            `Could not retrieve live delivery events (HTTP ${eventsRes.status}).`,
        });
      }

      const rawEvents = Array.isArray(eventsRes.data?.events) ? eventsRes.data.events : [];
      return sendJson(res, 200, {
        ok: true,
        supported: true,
        days,
        events: rawEvents.map((ev) => ({
          date: String(ev?.date || ''),
          email: String(ev?.email || '').trim().toLowerCase(),
          event: String(ev?.event || ''),
          from: String(ev?.from || '').trim().toLowerCase(),
          subject: String(ev?.subject || ''),
          reason: String(ev?.reason || ''),
          messageId: String(ev?.messageId || ''),
          tag: String(ev?.tag || ''),
        })),
      });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'Method not allowed.' });
    }

    const body = await parseJsonBody(req);

    // 5. POST /api/brevo/inbound (Verified webhook for Brevo Inbound Parsing or Gmail Forwarder)
    if (action === 'inbound') {
      const configuredSecret = String(process.env.INBOUND_WEBHOOK_SECRET || '').trim();
      if (!configuredSecret) {
        return sendJson(res, 503, {
          error: 'Inbound email webhook is not enabled yet (INBOUND_WEBHOOK_SECRET is unset).',
        });
      }
      const headerSecret = String(
        req.headers['x-webhook-secret'] ||
          String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') ||
          ''
      ).trim();
      if (!headerSecret || !safeTimingEqual(headerSecret, configuredSecret)) {
        return sendJson(res, 401, { error: 'Unauthorized webhook request.' });
      }

      // Support Brevo Inbound Parsing ({ items: [...] }) OR single JSON object ({ from, subject, text, formId })
      const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [body];
      const savedIds: string[] = [];
      const errors: string[] = [];

      for (const item of rawItems.slice(0, 10)) {
        const fromField = item.From as { Address?: string; Name?: string } | string | undefined;
        const parsedFrom =
          typeof fromField === 'object' && fromField
            ? {
                email: String(fromField.Address || '').trim().toLowerCase(),
                name: sanitizeEmailHeaderText(String(fromField.Name || ''), 120) || 'Student',
              }
            : parseFromHeader(String(item.from || item.senderEmail || fromField || ''));

        if (!isValidEmailAddress(parsedFrom.email)) {
          errors.push('Skipped inbound item with invalid sender email.');
          continue;
        }
        const rawSubject = sanitizeEmailHeaderText(
          String(item.Subject || item.subject || 'Student Email Query'),
          240
        );
        const rawText = sanitizePlainText(
          String(
            item.RawTextBody ||
              item.ExtractedMarkdownMessage ||
              item.text ||
              item.bodyText ||
              item.RawHtmlBody ||
              item.html ||
              ''
          ),
          6000
        );
        const explicitFormId = String(item.formId || '').trim();
        const refMatch = `${rawSubject}\n${rawText}`.match(/\[REF:([a-zA-Z0-9_-]{1,128})\]/i);
        const targetFormId = explicitFormId || refMatch?.[1] || '';

        if (!targetFormId) {
          errors.push(`No form reference tag [REF:formId] found for "${rawSubject}".`);
          continue;
        }
        const recipientEmail = isValidEmailAddress(String(item.to || ''))
          ? String(item.to).trim().toLowerCase()
          : cfg.senderEmail || '';

        const saved = await writeInboundQueryToFirestore({
          formId: targetFormId,
          senderName: String(item.fromName || parsedFrom.name || 'Student'),
          senderEmail: parsedFrom.email,
          recipientEmail,
          subject: rawSubject,
          bodyText: rawText || '(No text body)',
        });
        if (saved.ok && saved.docId) {
          savedIds.push(saved.docId);
        } else {
          errors.push(saved.error || 'Failed to persist inbound query.');
        }
      }

      return sendJson(res, 200, {
        ok: savedIds.length > 0,
        savedCount: savedIds.length,
        savedIds,
        errors: errors.length > 0 ? errors : undefined,
      });
    }

    // 5b. POST /api/brevo/student-query (Public rate-limited coordinator notification for active form queries)
    if (action === 'student-query') {
      const clientIp = getTrustedClientIp(req);
      const rateCheck = studentQueryLimiter.consume(clientIp);
      if (!rateCheck.allowed) {
        return sendJson(res, 429, {
          ok: false,
          error: 'Too many query notifications from this device. Please wait a few minutes before retrying.',
        });
      }

      const formId = String(body.formId || '').trim();
      const studentName = sanitizeEmailHeaderText(String(body.studentName || ''), 140);
      const studentEmail = String(body.studentEmail || '').trim().toLowerCase();
      const studentPhone = sanitizeEmailHeaderText(String(body.studentPhone || ''), 40);
      const rawSubject = sanitizeEmailHeaderText(String(body.subject || ''), 200);
      const message = sanitizePlainText(String(body.message || ''), 4000);
      const departmentName = sanitizeEmailHeaderText(
        String(body.departmentName || 'Department Operations'),
        140
      );

      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(formId) || INTERNAL_PUBLIC_FORM_PREFIX_RE.test(formId)) {
        return sendJson(res, 400, { ok: false, error: 'A valid Form ID is required.' });
      }
      if (!studentName || !isValidEmailAddress(studentEmail) || message.length < 5) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Valid student name, email, and message (5+ chars) are required.',
        });
      }

      let verifiedFormTitle = sanitizeEmailHeaderText(String(body.formTitle || ''), 180) || 'Form Query';
      if (typeof req._deptosVerifyPublishedForm === 'function') {
        if (!req._deptosVerifyPublishedForm(formId)) {
          return sendJson(res, 404, { ok: false, error: 'Target form is not published or active.' });
        }
      } else {
        try {
          const formUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/${encodeURIComponent(FIRESTORE_DATABASE_ID)}/documents/publicForms/${encodeURIComponent(formId)}`;
          const formRes = await fetch(formUrl);
          if (!formRes.ok) {
            return sendJson(res, 404, { ok: false, error: 'Target form could not be verified.' });
          }
          const formDoc = (await formRes.json()) as {
            fields?: { title?: { stringValue?: string } };
          };
          if (formDoc.fields?.title?.stringValue) {
            verifiedFormTitle = sanitizeEmailHeaderText(formDoc.fields.title.stringValue, 180);
          }
        } catch {
          return sendJson(res, 502, { ok: false, error: 'Unable to verify target form right now.' });
        }
      }

      if (cfg.mode === 'none') {
        return sendJson(res, 200, { ok: true, emailSent: false, reason: 'mail_not_configured' });
      }

      const catalog = cfg.hasRestApiKey
        ? await getVerifiedCatalog(cfg.restApiKey, false).catch(() => ({
            senders: [],
            authenticatedDomains: [],
            accountEmail: '',
            accountName: '',
            fetchedAt: 0,
          }))
        : { senders: [], authenticatedDomains: [], accountEmail: '', accountName: '', fetchedAt: 0 };

      const coordinatorEmail = isValidEmailAddress(cfg.senderEmail)
        ? cfg.senderEmail
        : catalog.accountEmail && isValidEmailAddress(catalog.accountEmail)
          ? catalog.accountEmail
          : catalog.senders.find((s) => s.active)?.email || '';

      if (!coordinatorEmail) {
        return sendJson(res, 200, { ok: true, emailSent: false, reason: 'no_coordinator_email' });
      }

      const senderResolution = resolveVerifiedSender({
        envSenderEmail: cfg.senderEmail,
        envSenderName: cfg.senderName || departmentName,
        verifiedSenders: catalog.senders,
        authenticatedDomains: catalog.authenticatedDomains,
        accountEmail: catalog.accountEmail,
        accountName: catalog.accountName,
      });

      const senderObj = senderResolution.sender || {
        name: departmentName || 'Department Portal',
        email: coordinatorEmail,
      };
      const mailSubject = sanitizeEmailHeaderText(
        `[REF:${formId}] New Student Query: ${rawSubject || verifiedFormTitle}`,
        220
      );
      const safeHtml = `
        <div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#0f172a;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;">
          <h2 style="margin:0 0 12px 0;font-size:18px;color:#1e3a8a;">New Student Query — ${escapeEmailHtml(verifiedFormTitle)}</h2>
          <p style="margin:0 0 12px 0;font-size:14px;"><strong>Department:</strong> ${escapeEmailHtml(departmentName)}</p>
          <p style="margin:0 0 6px 0;font-size:14px;"><strong>Student:</strong> ${escapeEmailHtml(studentName)}</p>
          <p style="margin:0 0 6px 0;font-size:14px;"><strong>Email:</strong> ${escapeEmailHtml(studentEmail)}</p>
          ${studentPhone ? `<p style="margin:0 0 12px 0;font-size:14px;"><strong>Phone:</strong> ${escapeEmailHtml(studentPhone)}</p>` : ''}
          <div style="margin-top:16px;padding:14px;background:#f8fafc;border-left:4px solid #1e3a8a;border-radius:6px;white-space:pre-wrap;font-size:14px;line-height:1.5;">${escapeEmailHtml(message)}</div>
        </div>
      `;
      const safeText = [
        `New Student Query for ${verifiedFormTitle} (${departmentName})`,
        `Student: ${studentName} <${studentEmail}>`,
        ...(studentPhone ? [`Phone: ${studentPhone}`] : []),
        '',
        message,
      ].join('\n');

      for (const route of getOrderedTransports(cfg)) {
        if (route === 'smtp' && cfg.hasSmtpConfig) {
          const smtpRes = await sendViaSmtp(cfg, {
            sender: senderObj,
            to: { email: coordinatorEmail, name: departmentName },
            replyTo: { email: studentEmail, name: studentName },
            subject: mailSubject,
            htmlContent: safeHtml,
            textContent: safeText,
            tags: ['student-query', formId.slice(0, 32)],
            formReferenceId: formId,
          });
          if (smtpRes.ok) {
            return sendJson(res, 200, { ok: true, emailSent: true, messageId: smtpRes.messageId });
          }
        }
        if (route === 'api' && cfg.hasRestApiKey) {
          const upstream = await callBrevoApiWithRetry<{ messageId?: string }>(
            cfg.restApiKey,
            '/smtp/email',
            {
              method: 'POST',
              body: {
                sender: senderObj,
                to: [{ email: coordinatorEmail, name: departmentName }],
                replyTo: { email: studentEmail, name: studentName },
                subject: mailSubject,
                htmlContent: safeHtml,
                textContent: safeText,
                tags: sanitizeBrevoTags(['student-query', formId]),
              },
            },
            1
          );
          if (upstream.ok) {
            return sendJson(res, 200, {
              ok: true,
              emailSent: true,
              messageId: upstream.data?.messageId || '',
            });
          }
        }
      }

      return sendJson(res, 200, { ok: true, emailSent: false, reason: 'delivery_deferred' });
    }

    if (cfg.mode === 'none') {
      return sendJson(res, 400, {
        error:
          cfg.misplacedSmtpKeyWarning || 'Email service is not configured on the server.',
      });
    }

    // Enforce per-IP/origin rate limiting on outbound administrative email actions
    const adminRateCheck = brevoSendLimiter.consume(getTrustedClientIp(req));
    if (!adminRateCheck.allowed) {
      return sendJson(res, 429, {
        ok: false,
        error: 'Email service rate limit exceeded. Please wait a minute and retry.',
      });
    }

    // 1c. POST /api/brevo/register-sender (Registers & triggers Brevo verification email for university sender)
    if (action === 'register-sender') {
      if (!cfg.hasRestApiKey) {
        return sendJson(res, 400, {
          ok: false,
          error:
            'Sender registration requires BREVO_API_KEY on the server. Verify your sender directly in Brevo → Senders & IP → Senders.',
        });
      }
      const rawEmail = String(body.email || cfg.senderEmail || '')
        .trim()
        .toLowerCase();
      const rawName =
        sanitizeEmailHeaderText(
          String(body.name || cfg.senderName || 'Department Portal — UET Mardan'),
          100
        ) || 'Department Portal';
      if (!isValidEmailAddress(rawEmail)) {
        return sendJson(res, 400, { ok: false, error: 'Please provide a valid sender email address.' });
      }
      const createRes = await callBrevoApi<{ id?: number; message?: string; code?: string }>(
        cfg.restApiKey,
        '/senders',
        {
          method: 'POST',
          body: { name: rawName, email: rawEmail },
        }
      );
      cachedCatalog = null;
      if (createRes.ok) {
        return sendJson(res, 200, {
          ok: true,
          email: rawEmail,
          name: rawName,
          alreadyExists: false,
          message: `Verification email sent to ${rawEmail}. Open ${rawEmail} inbox, click Brevo's confirmation link, then click Refresh here.`,
        });
      }
      const msg = String(createRes.data?.message || '');
      const alreadyExists =
        createRes.status === 400 && /already|exist|duplicate/i.test(msg);
      if (alreadyExists) {
        return sendJson(res, 200, {
          ok: true,
          email: rawEmail,
          name: rawName,
          alreadyExists: true,
          message: `${rawEmail} is already listed in Brevo Senders awaiting confirmation. Open Brevo → Senders & IP → Senders → Resend validation email, confirm inside ${rawEmail}, then click Refresh.`,
        });
      }
      return sendJson(res, sanitizeProxySafeHttpStatus(createRes.status), {
        ok: false,
        error:
          formatFriendlyRestError(msg, createRes.status) ||
          `Could not register ${rawEmail} in Brevo (HTTP ${createRes.status}).`,
      });
    }

    const resolveSmtpSender = (requested?: { email?: string; name?: string }) => {
      const smtpEmail = isValidEmailAddress(requested?.email || '')
        ? String(requested?.email).trim().toLowerCase()
        : isValidEmailAddress(cfg.senderEmail)
          ? cfg.senderEmail
          : '';
      const smtpName =
        sanitizeEmailHeaderText(
          requested?.name || cfg.senderName || 'Department of Computer Science — UET Mardan',
          100
        ) || 'Department Portal';
      return {
        sender: smtpEmail ? { name: smtpName, email: smtpEmail } : null,
        fallbackApplied: false,
      } as ResolvedVerifiedSenderResult;
    };

    const resolveEffectiveSender = async (requested?: { email?: string; name?: string }) => {
      if (cfg.primaryTransport === 'smtp' && cfg.hasSmtpConfig) {
        return resolveSmtpSender(requested);
      }
      if (cfg.hasRestApiKey) {
        const catalog = await getVerifiedCatalog(cfg.restApiKey, false);
        return resolveVerifiedSender({
          requestedEmail: requested?.email,
          requestedName: requested?.name,
          envSenderEmail: cfg.senderEmail,
          envSenderName: cfg.senderName,
          verifiedSenders: catalog.senders,
          authenticatedDomains: catalog.authenticatedDomains,
          accountEmail: catalog.accountEmail,
          accountName: catalog.accountName,
        });
      }
      return resolveSmtpSender(requested);
    };

    // 2. POST /api/brevo/send-single
    if (action === 'send-single') {
      const to = body.to as { email?: string; name?: string } | undefined;
      const sender = body.sender as { email?: string; name?: string } | undefined;
      const replyTo = body.replyTo as { email?: string; name?: string } | undefined;
      const subject = String(body.subject || '');
      const htmlContent = body.htmlContent;
      const textContent = body.textContent;
      const attachments = body.attachments;
      const tags = body.tags;
      const formReferenceId = sanitizeEmailHeaderText(String(body.formReferenceId || ''), 128);

      const toEmail = String(to?.email || '').trim().toLowerCase();
      if (!isValidEmailAddress(toEmail)) {
        return sendJson(res, 400, { error: 'Recipient email address is invalid.' });
      }
      const cleanSubject = sanitizeEmailHeaderText(subject, 220);
      if (!cleanSubject) {
        return sendJson(res, 400, { error: 'Email subject is required.' });
      }
      if (typeof htmlContent !== 'string' || !htmlContent.trim() || htmlContent.length > 500_000) {
        return sendJson(res, 400, { error: 'Valid email HTML content is required.' });
      }

      const senderResolution = await resolveEffectiveSender(sender);
      if (!senderResolution.sender) {
        return sendJson(res, 400, {
          error: 'No verified sender email found. Configure BREVO_SENDER_EMAIL in server settings.',
        });
      }

      const validatedAttachments: BrevoAttachmentInput[] = [];
      if (Array.isArray(attachments)) {
        if (attachments.length > 3) {
          return sendJson(res, 400, { error: 'Maximum 3 attachments per email.' });
        }
        for (const att of attachments as BrevoAttachmentInput[]) {
          const check = validateAttachment(att);
          if (!check.ok) return sendJson(res, 400, { error: check.error });
          validatedAttachments.push(check.sanitized);
        }
      }

      const effectiveReplyTo = resolveEffectiveReplyTo(replyTo, senderResolution);
      const cleanTags = sanitizeBrevoTags(tags);
      const publicVercelLogoUrl = resolvePublicVercelLogoUrlFromReq(req);
      const safeTextContent =
        typeof textContent === 'string' && textContent.trim()
          ? textContent.slice(0, 100_000)
          : derivePlainTextFromHtmlServer(htmlContent);

      // Bidirectional auto-fallback between REST API v3 and SMTP Relay
      const orderedSingle = getOrderedTransports(cfg);
      let firstSingleError = '';
      let firstSingleErrorCode: MailConnectionErrorCode | undefined;
      let firstSingleStatus = 502;
      let attemptedPrimarySingle = false;

      for (const route of orderedSingle) {
        if (route === 'smtp' && cfg.hasSmtpConfig) {
          const smtpSenderRes =
            cfg.hasRestApiKey && senderResolution.sender
              ? senderResolution
              : resolveSmtpSender(sender);
          const effectiveSmtpReplyTo = resolveEffectiveReplyTo(replyTo, smtpSenderRes);
          const preparedSmtp = prepareEmailHtmlForDelivery({
            htmlContent,
            hostedDefaultLogoUrl: publicVercelLogoUrl,
            allowInlineCidAttachment: true,
          });
          const smtpRes = await sendViaSmtp(cfg, {
            sender: smtpSenderRes.sender!,
            to: { email: toEmail, name: sanitizeEmailHeaderText(to?.name || '', 120) || undefined },
            replyTo: effectiveSmtpReplyTo,
            subject: cleanSubject,
            htmlContent: preparedSmtp.htmlContent,
            textContent: safeTextContent,
            attachments: validatedAttachments,
            inlineAttachments: preparedSmtp.inlineAttachments,
            tags: cleanTags,
            formReferenceId,
          });
          if (smtpRes.ok) {
            smtpBlockedCooldownUntil = 0;
            return sendJson(res, 200, {
              ok: true,
              transport: 'smtp',
              failoverApplied: attemptedPrimarySingle,
              primaryChannelError: attemptedPrimarySingle ? firstSingleError : undefined,
              messageId: smtpRes.messageId,
              retried: Boolean(smtpRes.retried),
              sender: smtpSenderRes.sender,
              replyTo: effectiveSmtpReplyTo,
              senderWarning: smtpSenderRes.warning || undefined,
            });
          }
          if (isNonRetryableMailAuthError(smtpRes.error)) {
            smtpBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
          }
          const friendly = formatFriendlySmtpError(smtpRes.error);
          if (!firstSingleError) {
            firstSingleError = friendly;
            firstSingleErrorCode = classifyMailChannelError(smtpRes.error, 'smtp').code;
            firstSingleStatus = 502;
          }
          attemptedPrimarySingle = true;
          continue;
        }

        if (route === 'api' && cfg.hasRestApiKey) {
          const restSenderRes =
            cfg.primaryTransport === 'smtp'
              ? await (async () => {
                  const cat = await getVerifiedCatalog(cfg.restApiKey, false);
                  return resolveVerifiedSender({
                    requestedEmail: sender?.email,
                    requestedName: sender?.name,
                    envSenderEmail: cfg.senderEmail,
                    envSenderName: cfg.senderName,
                    verifiedSenders: cat.senders,
                    authenticatedDomains: cat.authenticatedDomains,
                    accountEmail: cat.accountEmail,
                    accountName: cat.accountName,
                  });
                })()
              : senderResolution;
          const effectiveRestSender = restSenderRes.sender || senderResolution.sender;
          const effectiveRestReplyTo = resolveEffectiveReplyTo(replyTo, restSenderRes);
          const hostedLogoUrl = await resolveHostedEmailLogoUrl(cfg, req);
          const preparedRest = prepareEmailHtmlForDelivery({
            htmlContent,
            hostedDefaultLogoUrl: hostedLogoUrl,
            allowInlineCidAttachment: false,
          });

          const payload: Record<string, unknown> = {
            sender: effectiveRestSender,
            to: [
              {
                email: toEmail,
                name: sanitizeEmailHeaderText(to?.name || '', 120) || undefined,
              },
            ],
            subject: cleanSubject,
            htmlContent: preparedRest.htmlContent,
            textContent: safeTextContent || derivePlainTextFromHtmlServer(preparedRest.htmlContent),
          };
          if (effectiveRestReplyTo) payload.replyTo = effectiveRestReplyTo;
          if (validatedAttachments.length > 0) payload.attachment = validatedAttachments;
          if (cleanTags.length > 0) payload.tags = cleanTags;
          if (formReferenceId && /^[a-zA-Z0-9_-]{1,128}$/.test(formReferenceId)) {
            payload.headers = { 'X-Form-Reference': formReferenceId };
          }

          const upstream = await callBrevoApiWithRetry<{ messageId?: string; message?: string }>(
            cfg.restApiKey,
            '/smtp/email',
            { method: 'POST', body: payload },
            2
          );
          if (upstream.ok) {
            restBlockedCooldownUntil = 0;
            return sendJson(res, 200, {
              ok: true,
              transport: 'api',
              failoverApplied: attemptedPrimarySingle,
              primaryChannelError: attemptedPrimarySingle ? firstSingleError : undefined,
              messageId: upstream.data?.messageId || '',
              sender: effectiveRestSender,
              replyTo: effectiveRestReplyTo,
              senderWarning: restSenderRes.warning || undefined,
            });
          }
          const rawRestErr = upstream.data?.message || `HTTP ${upstream.status}`;
          if (isNonRetryableMailAuthError(rawRestErr) || upstream.status === 401) {
            restBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
          }
          const friendly = formatFriendlyRestError(upstream.data?.message, upstream.status);
          if (!firstSingleError) {
            firstSingleError = friendly;
            firstSingleErrorCode = classifyMailChannelError(rawRestErr, 'api').code;
            firstSingleStatus = sanitizeProxySafeHttpStatus(upstream.status);
          }
          attemptedPrimarySingle = true;
        }
      }

      return sendJson(res, firstSingleStatus, {
        ok: false,
        error: firstSingleError || 'No active mail transport available.',
        errorCode: firstSingleErrorCode,
      });
    }

    // 3. POST /api/brevo/send-batch
    if (action === 'send-batch') {
      const sender = body.sender as { email?: string; name?: string } | undefined;
      const replyTo = body.replyTo as { email?: string; name?: string } | undefined;
      const defaultSubject = String(body.defaultSubject || '');
      const defaultHtmlContent = String(body.defaultHtmlContent || '');
      const defaultTextContent = String(body.defaultTextContent || '');
      const formReferenceId = sanitizeEmailHeaderText(String(body.formReferenceId || ''), 128);
      const versions = body.versions;
      const attachments = body.attachments;
      const tags = body.tags;

      if (!Array.isArray(versions) || versions.length === 0) {
        return sendJson(res, 400, { error: 'At least one recipient message version is required.' });
      }
      if (versions.length > 200) {
        return sendJson(res, 400, { error: 'Maximum 200 recipients per batch chunk.' });
      }

      const senderResolution = await resolveEffectiveSender(sender);
      if (!senderResolution.sender) {
        return sendJson(res, 400, {
          error: 'No verified sender email found. Configure BREVO_SENDER_EMAIL in server settings.',
        });
      }

      interface BatchRecipientResult {
        email: string;
        ok: boolean;
        messageId?: string;
        retried?: boolean;
        error?: string;
      }

      const skippedResults: BatchRecipientResult[] = [];
      const cleanVersions: Array<{
        email: string;
        name?: string;
        subject: string;
        htmlContent: string;
        textContent: string;
      }> = [];

      for (const rawV of versions as Array<Record<string, unknown>>) {
        const email = String(rawV?.email || '').trim().toLowerCase();
        if (!isValidEmailAddress(email)) {
          skippedResults.push({
            email: email || '(empty)',
            ok: false,
            error: 'Invalid recipient email address.',
          });
          continue;
        }
        const subject = sanitizeEmailHeaderText(String(rawV?.subject || defaultSubject), 220);
        const htmlContent = String(rawV?.htmlContent || defaultHtmlContent).trim();
        if (!subject || !htmlContent || htmlContent.length > 400_000) {
          skippedResults.push({
            email,
            ok: false,
            error: 'Missing or oversized email subject/body.',
          });
          continue;
        }
        const rawText = String(rawV?.textContent || defaultTextContent || '').trim();
        cleanVersions.push({
          email,
          name: sanitizeEmailHeaderText(String(rawV?.name || ''), 120) || undefined,
          subject,
          htmlContent,
          textContent: (rawText || derivePlainTextFromHtmlServer(htmlContent)).slice(0, 100_000),
        });
      }

      if (cleanVersions.length === 0) {
        return sendJson(res, 400, {
          error: 'No valid recipient email entries in batch.',
          results: skippedResults,
        });
      }

      const validatedAttachments: BrevoAttachmentInput[] = [];
      if (Array.isArray(attachments)) {
        if (attachments.length > 2) {
          return sendJson(res, 400, { error: 'Maximum 2 shared attachments in batch mode.' });
        }
        for (const att of attachments as BrevoAttachmentInput[]) {
          const check = validateAttachment(att);
          if (!check.ok) return sendJson(res, 400, { error: check.error });
          validatedAttachments.push(check.sanitized);
        }
      }

      const cleanTags = sanitizeBrevoTags(tags);
      const publicVercelLogoUrl = resolvePublicVercelLogoUrlFromReq(req);
      const batchHeaders =
        formReferenceId && /^[a-zA-Z0-9_-]{1,128}$/.test(formReferenceId)
          ? { 'X-Form-Reference': formReferenceId }
          : undefined;

      // Bidirectional auto-fallback between REST API v3 and SMTP Relay
      const orderedBatch = getOrderedTransports(cfg);
      let lastBatchResults: BatchRecipientResult[] = [];
      let lastBatchError = '';
      let lastBatchErrorCode: MailConnectionErrorCode | undefined;
      let attemptedPrimaryBatch = false;

      for (const route of orderedBatch) {
        if (route === 'smtp' && cfg.hasSmtpConfig) {
          const smtpSenderRes =
            cfg.hasRestApiKey && senderResolution.sender
              ? senderResolution
              : resolveSmtpSender(sender);
          const effectiveSmtpReplyTo = resolveEffectiveReplyTo(replyTo, smtpSenderRes);
          let abortSmtpRawError: string | null = null;

          const smtpResults = await runWithConcurrency(cleanVersions, 2, async (entry, idx) => {
            if (abortSmtpRawError) {
              return {
                email: entry.email,
                ok: false,
                error: formatFriendlySmtpError(abortSmtpRawError),
              };
            }
            if (idx > 0) {
              await new Promise((r) => setTimeout(r, 120));
            }
            if (abortSmtpRawError) {
              return {
                email: entry.email,
                ok: false,
                error: formatFriendlySmtpError(abortSmtpRawError),
              };
            }
            const prepared = prepareEmailHtmlForDelivery({
              htmlContent: entry.htmlContent,
              hostedDefaultLogoUrl: publicVercelLogoUrl,
              allowInlineCidAttachment: true,
            });
            const smtpRes = await sendViaSmtp(cfg, {
              sender: smtpSenderRes.sender!,
              to: { email: entry.email, name: entry.name },
              replyTo: effectiveSmtpReplyTo,
              subject: entry.subject,
              htmlContent: prepared.htmlContent,
              textContent: entry.textContent,
              attachments: validatedAttachments,
              inlineAttachments: prepared.inlineAttachments,
              tags: cleanTags,
              formReferenceId,
            });
            if (smtpRes.ok) {
              return {
                email: entry.email,
                ok: true,
                messageId: smtpRes.messageId,
                retried: Boolean(smtpRes.retried),
              };
            }
            if (isNonRetryableMailAuthError(smtpRes.error)) {
              smtpBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
              abortSmtpRawError = smtpRes.error || 'SMTP authentication failed.';
            }
            return { email: entry.email, ok: false, error: formatFriendlySmtpError(smtpRes.error) };
          });

          const allSmtp = [...smtpResults, ...skippedResults];
          const sentSmtp = allSmtp.filter((r) => r.ok);
          const failedSmtp = allSmtp.filter((r) => !r.ok);

          if (sentSmtp.length > 0) {
            smtpBlockedCooldownUntil = 0;
            return sendJson(res, 200, {
              ok: true,
              transport: 'smtp',
              failoverApplied: attemptedPrimaryBatch,
              primaryChannelError: attemptedPrimaryBatch ? lastBatchError : undefined,
              partial: failedSmtp.length > 0,
              sentCount: sentSmtp.length,
              failedCount: failedSmtp.length,
              messageIds: sentSmtp.map((r) => r.messageId || '').filter(Boolean),
              results: allSmtp,
              sender: smtpSenderRes.sender,
              senderWarning: smtpSenderRes.warning || undefined,
            });
          }

          lastBatchResults = allSmtp;
          if (!lastBatchError) {
            lastBatchError = failedSmtp[0]?.error || 'Batch SMTP delivery failed.';
            lastBatchErrorCode = classifyMailChannelError(
              abortSmtpRawError || failedSmtp[0]?.error,
              'smtp'
            ).code;
          }
          attemptedPrimaryBatch = true;
          continue;
        }

        if (route === 'api' && cfg.hasRestApiKey) {
          const restBatchSenderRes =
            cfg.primaryTransport === 'smtp'
              ? await (async () => {
                  const cat = await getVerifiedCatalog(cfg.restApiKey, false);
                  return resolveVerifiedSender({
                    requestedEmail: sender?.email,
                    requestedName: sender?.name,
                    envSenderEmail: cfg.senderEmail,
                    envSenderName: cfg.senderName,
                    verifiedSenders: cat.senders,
                    authenticatedDomains: cat.authenticatedDomains,
                    accountEmail: cat.accountEmail,
                    accountName: cat.accountName,
                  });
                })()
              : senderResolution;
          const effectiveBatchSender = restBatchSenderRes.sender || senderResolution.sender;
          const effectiveBatchReplyTo = resolveEffectiveReplyTo(replyTo, restBatchSenderRes);

          const hostedLogoUrl = await resolveHostedEmailLogoUrl(cfg, req);
          const preparedRestVersions = cleanVersions.map((entry) => {
            const prepared = prepareEmailHtmlForDelivery({
              htmlContent: entry.htmlContent,
              hostedDefaultLogoUrl: hostedLogoUrl,
              allowInlineCidAttachment: false,
            });
            return {
              ...entry,
              htmlContent: prepared.htmlContent,
              textContent: entry.textContent || derivePlainTextFromHtmlServer(prepared.htmlContent),
            };
          });

          const useBatchMessageVersions =
            validatedAttachments.length === 0 && preparedRestVersions.length > 1;
          let abortRestRawError: string | null = null;

          if (useBatchMessageVersions) {
            const preparedDefaultHtml = prepareEmailHtmlForDelivery({
              htmlContent: String(defaultHtmlContent || preparedRestVersions[0].htmlContent),
              hostedDefaultLogoUrl: hostedLogoUrl,
              allowInlineCidAttachment: false,
            }).htmlContent;
            const preparedDefaultText = (
              defaultTextContent.trim() ||
              preparedRestVersions[0].textContent ||
              derivePlainTextFromHtmlServer(preparedDefaultHtml)
            ).slice(0, 100_000);
            const payload: Record<string, unknown> = {
              sender: effectiveBatchSender,
              subject: sanitizeEmailHeaderText(defaultSubject || preparedRestVersions[0].subject, 220),
              htmlContent: preparedDefaultHtml,
              textContent: preparedDefaultText,
              messageVersions: preparedRestVersions.map((entry) => ({
                to: [{ email: entry.email, name: entry.name }],
                subject: entry.subject,
                htmlContent: entry.htmlContent,
                textContent: entry.textContent,
              })),
            };
            if (effectiveBatchReplyTo) payload.replyTo = effectiveBatchReplyTo;
            if (cleanTags.length > 0) payload.tags = cleanTags;
            if (batchHeaders) payload.headers = batchHeaders;

            const upstream = await callBrevoApiWithRetry<{ messageIds?: string[]; message?: string }>(
              cfg.restApiKey,
              '/smtp/email',
              { method: 'POST', body: payload },
              2
            );
            if (upstream.ok) {
              restBlockedCooldownUntil = 0;
              const messageIds = upstream.data?.messageIds || [];
              return sendJson(res, 200, {
                ok: true,
                transport: 'api',
                failoverApplied: attemptedPrimaryBatch,
                primaryChannelError: attemptedPrimaryBatch ? lastBatchError : undefined,
                partial: skippedResults.length > 0,
                sentCount: preparedRestVersions.length,
                failedCount: skippedResults.length,
                messageIds,
                results: [
                  ...preparedRestVersions.map((entry, idx) => ({
                    email: entry.email,
                    ok: true,
                    messageId: messageIds[idx] || '',
                  })),
                  ...skippedResults,
                ],
                sender: effectiveBatchSender,
                senderWarning: restBatchSenderRes.warning || undefined,
              });
            }
            const rawBatchErr = upstream.data?.message || `HTTP ${upstream.status}`;
            if (isNonRetryableMailAuthError(rawBatchErr) || upstream.status === 401) {
              restBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
              abortRestRawError = rawBatchErr;
            }
          }

          // Paced per-recipient fallback (short-circuits immediately if REST API key/IP is blocked)
          const individualResults = await runWithConcurrency(preparedRestVersions, 2, async (entry, idx) => {
            if (abortRestRawError) {
              return {
                email: entry.email,
                ok: false,
                error: formatFriendlyRestError(abortRestRawError, 401),
              };
            }
            if (idx > 0) {
              await new Promise((r) => setTimeout(r, 120));
            }
            if (abortRestRawError) {
              return {
                email: entry.email,
                ok: false,
                error: formatFriendlyRestError(abortRestRawError, 401),
              };
            }
            const singlePayload: Record<string, unknown> = {
              sender: effectiveBatchSender,
              to: [{ email: entry.email, name: entry.name }],
              subject: entry.subject,
              htmlContent: entry.htmlContent,
              textContent: entry.textContent,
            };
            if (effectiveBatchReplyTo) singlePayload.replyTo = effectiveBatchReplyTo;
            if (validatedAttachments.length > 0) singlePayload.attachment = validatedAttachments;
            if (cleanTags.length > 0) singlePayload.tags = cleanTags;
            if (batchHeaders) singlePayload.headers = batchHeaders;

            const singleRes = await callBrevoApiWithRetry<{ messageId?: string; message?: string }>(
              cfg.restApiKey,
              '/smtp/email',
              { method: 'POST', body: singlePayload },
              2
            );
            if (singleRes.ok) {
              return {
                email: entry.email,
                ok: true,
                messageId: singleRes.data?.messageId || '',
              };
            }
            const rawSingleErr = singleRes.data?.message || `HTTP ${singleRes.status}`;
            if (isNonRetryableMailAuthError(rawSingleErr) || singleRes.status === 401) {
              restBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
              abortRestRawError = rawSingleErr;
            }
            return {
              email: entry.email,
              ok: false,
              error: formatFriendlyRestError(singleRes.data?.message, singleRes.status),
            };
          });

          const allResults = [...individualResults, ...skippedResults];
          const sentResults = allResults.filter((r) => r.ok);
          const failedResults = allResults.filter((r) => !r.ok);
          if (sentResults.length > 0) {
            restBlockedCooldownUntil = 0;
            return sendJson(res, 200, {
              ok: true,
              transport: 'api',
              failoverApplied: attemptedPrimaryBatch,
              primaryChannelError: attemptedPrimaryBatch ? lastBatchError : undefined,
              partial: failedResults.length > 0,
              sentCount: sentResults.length,
              failedCount: failedResults.length,
              messageIds: sentResults.map((r) => r.messageId || '').filter(Boolean),
              results: allResults,
              sender: effectiveBatchSender,
              senderWarning: restBatchSenderRes.warning || undefined,
            });
          }

          lastBatchResults = allResults;
          if (!lastBatchError) {
            lastBatchError = failedResults[0]?.error || 'Batch email delivery failed.';
            lastBatchErrorCode = classifyMailChannelError(
              abortRestRawError || failedResults[0]?.error,
              'api'
            ).code;
          }
          attemptedPrimaryBatch = true;
        }
      }

      return sendJson(res, 400, {
        ok: false,
        sentCount: 0,
        failedCount: lastBatchResults.length || cleanVersions.length,
        results: lastBatchResults,
        error: lastBatchError || 'Batch email delivery failed.',
        errorCode: lastBatchErrorCode,
      });
    }

    // 4. POST /api/brevo/campaign
    if (action === 'campaign') {
      const name = String(body.name || '');
      const subject = String(body.subject || '');
      const sender = body.sender as { email?: string; name?: string } | undefined;
      const htmlContent = body.htmlContent;
      const recipients = body.recipients;
      const scheduledAt = body.scheduledAt;
      const sendNow = Boolean(body.sendNow);
      const listIds = body.listIds;

      const cleanName = sanitizeEmailHeaderText(name || subject || 'Portal Campaign', 120);
      const cleanSubject = sanitizeEmailHeaderText(subject, 220);
      if (!cleanSubject || typeof htmlContent !== 'string' || !htmlContent.trim()) {
        return sendJson(res, 400, { error: 'Campaign subject and HTML content are required.' });
      }

      const senderResolution = await resolveEffectiveSender(sender);
      if (!senderResolution.sender) {
        return sendJson(res, 400, {
          error: 'No verified sender email found. Configure BREVO_SENDER_EMAIL in server settings.',
        });
      }

      const hasSchedule = typeof scheduledAt === 'string' && scheduledAt.trim().length > 0;
      const publicVercelLogoUrl = resolvePublicVercelLogoUrlFromReq(req);

      // Immediate campaigns prefer primary route; fail over cleanly on auth/IP/activation blocks
      const shouldTrySmtpCampaign =
        !cfg.hasRestApiKey ||
        (cfg.primaryTransport === 'smtp' &&
          sendNow &&
          !hasSchedule &&
          Date.now() >= smtpBlockedCooldownUntil);
      if (shouldTrySmtpCampaign) {
        if (hasSchedule && !cfg.hasRestApiKey) {
          return sendJson(res, 400, {
            error:
              'Future scheduled campaigns require a Brevo v3 key (BREVO_API_KEY). To send immediately via SMTP Relay, leave the schedule blank and click Send Now.',
          });
        }
        const cleanRecipients = Array.isArray(recipients)
          ? (recipients as Array<{ email?: string; name?: string }>)
              .filter((r) => isValidEmailAddress(r?.email || ''))
              .slice(0, 100)
          : [];
        if (cleanRecipients.length === 0) {
          return sendJson(res, 400, {
            error: 'Provide at least one valid recipient to send this campaign.',
          });
        }
        const prepared = prepareEmailHtmlForDelivery({
          htmlContent,
          hostedDefaultLogoUrl: publicVercelLogoUrl,
          allowInlineCidAttachment: true,
        });
        let abortCampSmtpErr: string | null = null;
        const results = await runWithConcurrency(cleanRecipients, 2, async (r, idx) => {
          if (abortCampSmtpErr) return { ok: false as const, error: abortCampSmtpErr };
          if (idx > 0) await new Promise((resolve) => setTimeout(resolve, 120));
          const resSmtp = await sendViaSmtp(cfg, {
            sender: senderResolution.sender!,
            to: {
              email: String(r.email).trim().toLowerCase(),
              name: sanitizeEmailHeaderText(r.name || '', 120) || undefined,
            },
            replyTo: { email: senderResolution.sender!.email, name: senderResolution.sender!.name },
            subject: cleanSubject,
            htmlContent: prepared.htmlContent,
            textContent: derivePlainTextFromHtmlServer(prepared.htmlContent),
            inlineAttachments: prepared.inlineAttachments,
          });
          if (!resSmtp.ok && isNonRetryableMailAuthError(resSmtp.error)) {
            smtpBlockedCooldownUntil = Date.now() + 5 * 60 * 1000;
            abortCampSmtpErr = resSmtp.error || 'SMTP authentication failed.';
          }
          return resSmtp;
        });
        const sent = results.filter((r) => r.ok).length;
        if (sent > 0) {
          smtpBlockedCooldownUntil = 0;
          return sendJson(res, 200, {
            ok: true,
            transport: 'smtp',
            campaignId: Date.now(),
            dispatchedNow: true,
            scheduledAt: null,
            sender: senderResolution.sender,
          });
        }
        const firstErr = results.find((r) => !r.ok);
        const rawErrMsg = firstErr && !firstErr.ok ? firstErr.error : 'SMTP campaign dispatch failed.';
        if (!cfg.hasRestApiKey) {
          return sendJson(res, 502, {
            error: formatFriendlySmtpError(rawErrMsg),
            errorCode: classifyMailChannelError(rawErrMsg, 'smtp').code,
          });
        }
      }

      let targetListIds: number[] = Array.isArray(listIds)
        ? listIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
        : [];

      if (targetListIds.length === 0) {
        const cleanRecipients = Array.isArray(recipients)
          ? (recipients as Array<{ email?: string; name?: string }>)
              .filter((r) => isValidEmailAddress(r?.email || ''))
              .slice(0, 5000)
              .map((r) => ({
                email: String(r.email).trim().toLowerCase(),
                attributes: { FIRSTNAME: sanitizeEmailHeaderText(r?.name || '', 80) },
              }))
          : [];
        if (cleanRecipients.length === 0) {
          return sendJson(res, 400, {
            error: 'Provide at least one valid recipient or contact list ID to create a campaign.',
          });
        }
        const foldersRes = await callBrevoApi<{ folders?: Array<{ id?: number }> }>(
          cfg.restApiKey,
          '/contacts/folders?limit=10&offset=0'
        );
        const folderId = foldersRes.data?.folders?.[0]?.id || 1;
        const listRes = await callBrevoApi<{ id?: number; message?: string }>(
          cfg.restApiKey,
          '/contacts/lists',
          {
            method: 'POST',
            body: {
              name: `${cleanName.slice(0, 40)} ${new Date().toISOString().slice(0, 16)}`,
              folderId,
            },
          }
        );
        if (!listRes.ok || !listRes.data?.id) {
          return sendJson(res, sanitizeProxySafeHttpStatus(listRes.status), {
            error: formatFriendlyRestError(listRes.data?.message, listRes.status),
          });
        }
        const newListId = listRes.data.id;

        if (cleanRecipients.length <= 50) {
          const upsertResults = await runWithConcurrency(cleanRecipients, 5, async (contact) =>
            callBrevoApiWithRetry<{ id?: number; message?: string }>(
              cfg.restApiKey,
              '/contacts',
              {
                method: 'POST',
                body: {
                  email: contact.email,
                  attributes: contact.attributes,
                  listIds: [newListId],
                  updateEnabled: true,
                },
              },
              1
            )
          );
          if (upsertResults.filter((r) => r.ok || r.status === 204).length === 0) {
            return sendJson(res, 400, {
              error: upsertResults[0]?.data?.message || 'Could not add recipients to contact list.',
            });
          }
        } else {
          const importRes = await callBrevoApi<{ processId?: number; message?: string }>(
            cfg.restApiKey,
            '/contacts/import',
            {
              method: 'POST',
              body: {
                jsonBody: cleanRecipients,
                listIds: [newListId],
                updateExistingContacts: true,
              },
            }
          );
          if (!importRes.ok) {
            return sendJson(res, sanitizeProxySafeHttpStatus(importRes.status), {
              error: importRes.data?.message || 'Could not import recipients into contact list.',
            });
          }
          if (importRes.data?.processId) {
            for (let poll = 0; poll < 15; poll += 1) {
              await new Promise((r) => setTimeout(r, 1000));
              const procRes = await callBrevoApi<{ status?: string }>(
                cfg.restApiKey,
                `/processes/${importRes.data.processId}`
              );
              const st = String(procRes.data?.status || '').toLowerCase();
              if (st === 'completed' || st === 'failed') break;
            }
          }
        }
        targetListIds = [newListId];
      }

      const restCampaignSenderRes =
        cfg.primaryTransport === 'smtp' && cfg.hasRestApiKey
          ? await (async () => {
              const cat = await getVerifiedCatalog(cfg.restApiKey, false);
              return resolveVerifiedSender({
                requestedEmail: sender?.email,
                requestedName: sender?.name,
                envSenderEmail: cfg.senderEmail,
                envSenderName: cfg.senderName,
                verifiedSenders: cat.senders,
                authenticatedDomains: cat.authenticatedDomains,
                accountEmail: cat.accountEmail,
                accountName: cat.accountName,
              });
            })()
          : senderResolution;
      const effectiveCampaignSender = restCampaignSenderRes.sender || senderResolution.sender;
      const effectiveReplyTo = resolveEffectiveReplyTo(undefined, restCampaignSenderRes);
      const hostedLogoUrl = await resolveHostedEmailLogoUrl(cfg, req);
      const preparedCampaign = prepareEmailHtmlForDelivery({
        htmlContent,
        hostedDefaultLogoUrl: hostedLogoUrl,
        allowInlineCidAttachment: false,
      });

      const campaignPayload: Record<string, unknown> = {
        name: cleanName,
        subject: cleanSubject,
        sender: effectiveCampaignSender,
        type: 'classic',
        htmlContent: preparedCampaign.htmlContent,
        recipients: { listIds: targetListIds },
      };
      if (effectiveReplyTo?.email) campaignPayload.replyTo = effectiveReplyTo.email;
      if (typeof scheduledAt === 'string' && scheduledAt.trim()) {
        campaignPayload.scheduledAt = sanitizeEmailHeaderText(scheduledAt, 40);
      }

      const campRes = await callBrevoApi<{ id?: number; message?: string }>(
        cfg.restApiKey,
        '/emailCampaigns',
        {
          method: 'POST',
          body: campaignPayload,
        }
      );
      if (!campRes.ok || !campRes.data?.id) {
        return sendJson(res, sanitizeProxySafeHttpStatus(campRes.status), {
          error: formatFriendlyRestError(campRes.data?.message, campRes.status),
        });
      }

      let dispatchedNow = false;
      if (sendNow && !campaignPayload.scheduledAt) {
        const sendRes = await callBrevoApiWithRetry<{ message?: string }>(
          cfg.restApiKey,
          `/emailCampaigns/${campRes.data.id}/sendNow`,
          { method: 'POST' },
          1
        );
        if (!sendRes.ok) {
          return sendJson(res, sanitizeProxySafeHttpStatus(sendRes.status), {
            ok: false,
            campaignId: campRes.data.id,
            listIds: targetListIds,
            error:
              sendRes.data?.message ||
              `Campaign #${campRes.data.id} was created, but immediate send failed (HTTP ${sendRes.status}).`,
          });
        }
        dispatchedNow = true;
      }

      return sendJson(res, 200, {
        ok: true,
        transport: 'api',
        campaignId: campRes.data.id,
        listIds: targetListIds,
        scheduledAt: campaignPayload.scheduledAt || null,
        dispatchedNow,
        sender: effectiveCampaignSender,
        senderWarning: restCampaignSenderRes.warning || undefined,
      });
    }

    return sendJson(res, 404, { error: 'Unknown email action.' });
  } catch (err) {
    console.error('[brevo-handler] Request error:', err instanceof Error ? err.message : err);
    return sendJson(res, 500, {
      error: 'Email service request failed.',
    });
  }
}

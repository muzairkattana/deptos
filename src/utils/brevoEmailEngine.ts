import type { DeptContact, DeptForm, DeptSettings, FormRecord } from '../types';
import {
  buildShareableFormUrl,
  buildVerificationUrl,
  extractRecordEmail,
  getRecordVerificationCode,
} from './deptLogic';
import { getCertificateId, resolveParticipantNameForRecord } from './certificateEngine';
import { getRecordAttendance } from './attendanceEngine';
import { normalizeLegacyCentralPortalName } from './universityAdmin';

export type EmailAudienceMode = 'all_participants' | 'specific_form' | 'category' | 'contacts';

export type EmailStatusFilter =
  | 'all'
  | 'verified'
  | 'pending'
  | 'checked_in'
  | 'cert_pending';

export type EmailBroadcastPreset =
  | 'announcement'
  | 'verification_badge'
  | 'certificate'
  | 'form_link'
  | 'reminder'
  | 'custom';

export interface EmailRecipientCandidate {
  id: string;
  sourceType: 'record' | 'contact';
  email: string;
  name: string;
  regNo: string;
  formId?: string;
  formTitle: string;
  formCategory: string;
  status?: string;
  certificateStatus?: string;
  certificateId: string;
  verificationCode: string;
  verificationUrl: string;
  formUrl: string;
  record?: FormRecord;
  form?: DeptForm;
}

export interface AudienceResolutionResult {
  recipients: EmailRecipientCandidate[];
  skippedNoEmail: number;
  skippedDuplicateEmail: number;
  totalMatchedSource: number;
}

export interface BrevoAttachmentInput {
  name: string;
  content: string; // pure base64 (no data: prefix)
}

const STRICT_EMAIL_RE = /^[^\s@<>,"'\\]+@[^\s@<>,"'\\]+\.[^\s@<>,"'\\]{2,}$/;

export const MAX_BREVO_ATTACHMENT_BYTES = 6 * 1024 * 1024; // 6 MB decoded limit per file
export const ALLOWED_ATTACHMENT_EXTS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'csv',
  'txt',
]);

export function isValidEmailAddress(email: string): boolean {
  const clean = String(email ?? '').trim();
  if (!clean || clean.length > 254 || /[\r\n]/.test(clean)) return false;
  return STRICT_EMAIL_RE.test(clean);
}

export function sanitizeEmailHeaderText(value: string, maxLen = 240): string {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function escapeEmailHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates any CTA or hosted image URL placed into an email's href/src attribute.
 * Strictly allows http: and https: schemes only (blocks javascript:, vbscript:, data:, etc.).
 */
export function sanitizePublicEmailUrl(rawUrl?: string): string {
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

export function estimateBase64DecodedBytes(base64Content: string): number {
  const clean = String(base64Content ?? '')
    .replace(/^data:[^;]+;base64,/, '')
    .replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/**
 * Normalizes Brevo tags so special characters, spaces, or overly long category labels
 * never cause Brevo /v3/smtp/email HTTP 400 rejections.
 */
export function sanitizeBrevoTags(rawTags: unknown, maxTags = 5): string[] {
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

export interface BrevoVerifiedSenderInput {
  email: string;
  name?: string;
  active?: boolean;
}

export interface ResolvedVerifiedSenderResult {
  sender: { name: string; email: string } | null;
  fallbackApplied: boolean;
  accountMismatch?: boolean;
  connectedAccountEmail?: string;
  unverifiedRequestedEmail?: string;
  suggestedReplyTo?: { email: string; name?: string };
  warning?: string;
}

/**
 * Ensures Brevo always sends from an active verified sender (or authenticated domain).
 * If a requested or env sender email is not verified in Brevo, detects whether the server's
 * BREVO_API_KEY is still linked to a different Brevo account (accountMismatch) and routes
 * participant replies to the target university email via Reply-To until switched/verified.
 */
export function resolveVerifiedBrevoSender(params: {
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
    if (activeSenders.length === 0 && authDomains.size === 0) {
      // No sender catalog available (e.g. restricted key) — allow valid email through
      return true;
    }
    if (activeSenders.some((s) => s.email === norm)) return true;
    const domain = norm.split('@')[1] || '';
    if (domain && authDomains.has(domain)) return true;
    return false;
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
          ? `Server BREVO_API_KEY is still connected to Brevo account "${normAccountEmail}" instead of "${reqEmail}". Update BREVO_API_KEY, BREVO_SMTP_USER, and BREVO_SMTP_KEY in Server Secrets / Vercel with keys from your "${reqEmail}" Brevo account.`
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

export function validateBrevoAttachment(
  attachment: BrevoAttachmentInput
): { ok: true; sanitized: BrevoAttachmentInput } | { ok: false; error: string } {
  const rawName = sanitizeEmailHeaderText(attachment?.name || '', 120).replace(/[\\/:"*?<>|]+/g, '_');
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
  const approxBytes = estimateBase64DecodedBytes(cleanB64);
  if (approxBytes > MAX_BREVO_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: `Attachment "${rawName}" exceeds the 6 MB limit.`,
    };
  }
  return { ok: true, sanitized: { name: rawName, content: cleanB64 } };
}

/**
 * Resolves, filters, and deduplicates the exact recipient audience for bulk emails:
 * - All Participants across all forms
 * - Specific Form / Event / Workshop
 * - Specific Event Category (Workshop, Event, Seminar, Academic, etc.)
 * - Directory Contacts (Faculty / CRs / Committees)
 * Plus status filters (Verified, Pending, Checked-In, Certificate Pending) and search.
 */
export function resolveEmailAudience(params: {
  mode: EmailAudienceMode;
  forms: ReadonlyArray<DeptForm>;
  records: ReadonlyArray<FormRecord>;
  contacts: ReadonlyArray<DeptContact>;
  settings: DeptSettings;
  formId?: string;
  category?: string;
  statusFilter?: EmailStatusFilter;
  searchQuery?: string;
  selectedRecordIds?: ReadonlySet<string>;
  origin?: string;
}): AudienceResolutionResult {
  const {
    mode,
    forms,
    records,
    contacts,
    settings,
    formId,
    category,
    statusFilter = 'all',
    searchQuery = '',
    selectedRecordIds,
    origin,
  } = params;

  const formById = new Map<string, DeptForm>();
  forms.forEach((f) => formById.set(f.id, f));

  const q = searchQuery.trim().toLowerCase();
  const seenEmails = new Set<string>();
  const recipients: EmailRecipientCandidate[] = [];
  let skippedNoEmail = 0;
  let skippedDuplicateEmail = 0;
  let totalMatchedSource = 0;

  if (mode === 'contacts') {
    for (const contact of contacts) {
      if (q) {
        const haystack = `${contact.name} ${contact.role} ${contact.category} ${contact.email}`.toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      totalMatchedSource += 1;
      const email = String(contact.email || '').trim().toLowerCase();
      if (!isValidEmailAddress(email)) {
        skippedNoEmail += 1;
        continue;
      }
      if (seenEmails.has(email)) {
        skippedDuplicateEmail += 1;
        continue;
      }
      seenEmails.add(email);
      recipients.push({
        id: `contact:${contact.id}`,
        sourceType: 'contact',
        email,
        name: contact.name || 'Member',
        regNo: contact.role || contact.category || '',
        formTitle: settings.departmentName,
        formCategory: contact.category || 'Contact',
        status: 'Contact',
        certificateId: '',
        verificationCode: '',
        verificationUrl: '',
        formUrl: '',
      });
    }
    return { recipients, skippedNoEmail, skippedDuplicateEmail, totalMatchedSource };
  }

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const form = formById.get(record.formId);
    if (!form) continue;

    if (selectedRecordIds && selectedRecordIds.size > 0 && !selectedRecordIds.has(record.id)) {
      continue;
    }
    if (mode === 'specific_form' && formId && record.formId !== formId) {
      continue;
    }
    if (mode === 'category' && category && category !== 'All') {
      if ((form.category || 'General').toLowerCase() !== category.toLowerCase()) {
        continue;
      }
    }

    if (statusFilter === 'verified' && record.status !== 'Verified') continue;
    if (statusFilter === 'pending' && record.status !== 'Pending') continue;
    if (statusFilter === 'checked_in' && getRecordAttendance(record).status !== 'Present') continue;
    if (statusFilter === 'cert_pending' && record.certificateStatus === 'Sent') continue;

    const certCfg = form.certificateConfig;
    const configuredFieldVal = certCfg?.emailFieldId
      ? String(record.data[certCfg.emailFieldId] || '').trim()
      : '';
    const rawEmail = (
      (isValidEmailAddress(configuredFieldVal) ? configuredFieldVal : '') ||
      extractRecordEmail(record)
    ).trim();

    const name = certCfg
      ? resolveParticipantNameForRecord(record, certCfg, i)
      : (record.data.fullName || record.data.name || Object.values(record.data)[0] || `Participant ${i + 1}`).trim();
    const regNo = (
      (certCfg?.regFieldId ? record.data[certCfg.regFieldId] : '') ||
      record.data.regNo ||
      record.data.rollNo ||
      ''
    ).trim();

    if (q) {
      const hay = `${name} ${rawEmail} ${regNo} ${form.title} ${form.category || ''}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    totalMatchedSource += 1;
    const normEmail = rawEmail.toLowerCase();
    if (!isValidEmailAddress(normEmail)) {
      skippedNoEmail += 1;
      continue;
    }
    if (seenEmails.has(normEmail)) {
      skippedDuplicateEmail += 1;
      continue;
    }
    seenEmails.add(normEmail);

    const verificationCode = getRecordVerificationCode(record, settings.refPrefix);
    const verificationUrl = buildVerificationUrl(record.id, verificationCode, origin);
    const certificateId = getCertificateId(record, settings.refPrefix);
    const formUrl = buildShareableFormUrl(form.id, origin);

    recipients.push({
      id: record.id,
      sourceType: 'record',
      email: normEmail,
      name,
      regNo,
      formId: form.id,
      formTitle: form.title,
      formCategory: form.category || 'General',
      status: record.status,
      certificateStatus: record.certificateStatus,
      certificateId,
      verificationCode,
      verificationUrl,
      formUrl,
      record,
      form,
    });
  }

  return {
    recipients,
    skippedNoEmail,
    skippedDuplicateEmail,
    totalMatchedSource,
  };
}

export function interpolateEmailTokens(
  template: string,
  recipient: EmailRecipientCandidate,
  settings: DeptSettings,
  fallbackFormUrl?: string
): string {
  return String(template ?? '')
    .replace(/\{\{\s*Participant Name\s*\}\}/gi, recipient.name || 'Participant')
    .replace(/\{\{\s*Name\s*\}\}/gi, recipient.name || 'Participant')
    .replace(/\{\{\s*Reg No\s*\}\}/gi, recipient.regNo || '—')
    .replace(/\{\{\s*Event Title\s*\}\}/gi, recipient.formTitle || settings.departmentName)
    .replace(/\{\{\s*Form Category\s*\}\}/gi, recipient.formCategory || 'General')
    .replace(/\{\{\s*Certificate ID\s*\}\}/gi, recipient.certificateId || '—')
    .replace(/\{\{\s*Verification Code\s*\}\}/gi, recipient.verificationCode || '—')
    .replace(/\{\{\s*Verification Link\s*\}\}/gi, recipient.verificationUrl || '')
    .replace(/\{\{\s*Form Link\s*\}\}/gi, recipient.formUrl || fallbackFormUrl || '')
    .replace(/\{\{\s*Department\s*\}\}/gi, settings.departmentName || 'Department')
    .replace(/\{\{\s*Organization\s*\}\}/gi, settings.universityName || 'University')
    .replace(/\{\{\s*University\s*\}\}/gi, settings.universityName || 'University');
}

export const DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH = '/assets/aistudio/small_logo_3a03b7a5.png';
export const GENERIC_PLACEHOLDER_DEPT_LOGO_PATH =
  '/assets/aistudio/Logo_Design_with_Separate_Icons__4__8045dc34.png';

/**
 * Fast global HTTPS CDN URL for the official UET Mardan circular seal served from the portal's
 * Vercel deployment (identical 32 KB PNG to /public/assets/aistudio/small_logo_3a03b7a5.png).
 * Gmail/Outlook image proxies fetch Vercel Edge CDN reliably in <50ms, whereas university origin
 * servers often throttle or time out proxy fetches.
 */
export const LEGACY_UETM_SITE_LOGO_URL =
  'https://www.uetmardan.edu.pk/uetm/assets/site_img/site/small_logo.png';
export const DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL =
  'https://deptos-uetm.vercel.app/assets/aistudio/small_logo_3a03b7a5.png';

const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;

/**
 * Returns true if the URL points to a localhost, private LAN, or cookie-gated preview host
 * that external email image proxies (Gmail, Outlook, Yahoo) and sandboxed iframes cannot load.
 */
export function isPrivateOrAuthGatedOrigin(rawUrl?: string): boolean {
  const clean = String(rawUrl ?? '').trim();
  if (!clean) return true;
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    if (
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
    ) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function isDefaultUniversityLogoAsset(candidate: string): boolean {
  const clean = candidate.trim();
  if (!clean) return true;
  if (clean === DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH) return true;
  if (clean === DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL) return true;
  if (clean === LEGACY_UETM_SITE_LOGO_URL) return true;
  if (clean.endsWith('/assets/aistudio/small_logo_3a03b7a5.png')) return true;
  return false;
}

/**
 * Resolves the official University Logo for email mastheads.
 * Strictly prioritizes settings.universityLogoDataUrl (falling back to the official
 * University seal) and prevents broken logo placeholders across both environments:
 * - Preview mode (sandboxed srcDoc iframe): uses preloaded raster data URI when available
 *   so images render in 0ms without cookies, falling back to the public HTTPS seal URL.
 * - Delivery mode (Gmail, Outlook, Apple Mail): never emits localhost, legacy throttled hosts,
 *   or cookie-gated preview URLs (*.run.app), always resolving the default seal to the fast
 *   public Vercel Edge CDN HTTPS URL.
 */
export function resolveEmailUniversityLogoUrl(
  rawLogo?: string,
  origin?: string,
  options?: {
    forDelivery?: boolean;
    previewDataUri?: string;
  }
): string {
  const forDelivery = options?.forDelivery ?? true;
  const previewDataUri = String(options?.previewDataUri ?? '').trim();
  const rawClean = String(rawLogo ?? '').trim();
  const candidate = rawClean || DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH;

  // In live sandboxed preview, prefer an explicit validated raster data URI so the logo
  // renders instantly even behind cookie-gated preview hosts or offline.
  if (!forDelivery && previewDataUri && SAFE_RASTER_DATA_URI_RE.test(previewDataUri) && previewDataUri.length <= 260_000) {
    return previewDataUri;
  }

  // 1. Safe raster data URI uploaded by the institution (never svg+xml or scriptable formats)
  if (SAFE_RASTER_DATA_URI_RE.test(candidate)) {
    return candidate.length <= 260_000 ? candidate : '';
  }

  // 2. Absolute http/https URL
  if (/^https?:\/\//i.test(candidate)) {
    const safeUrl = sanitizePublicEmailUrl(candidate);
    if (!safeUrl) return '';
    // Always upgrade slow/throttled legacy university host or auth-gated preview URLs to Vercel CDN
    if (safeUrl === LEGACY_UETM_SITE_LOGO_URL || isPrivateOrAuthGatedOrigin(safeUrl)) {
      return DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL;
    }
    return safeUrl;
  }

  // 3. Relative workspace public asset path (e.g. /assets/aistudio/small_logo_3a03b7a5.png)
  if (candidate.startsWith('/') && !candidate.startsWith('//') && !candidate.includes('..')) {
    const cleanOrigin = sanitizePublicEmailUrl(origin);
    if (isDefaultUniversityLogoAsset(candidate)) {
      // Only attach the app origin if it is genuinely public (not localhost or cookie-gated preview).
      if (cleanOrigin && !isPrivateOrAuthGatedOrigin(cleanOrigin)) {
        return `${cleanOrigin.replace(/\/$/, '')}${candidate}`;
      }
      return DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL;
    }
    if (cleanOrigin && (!forDelivery || !isPrivateOrAuthGatedOrigin(cleanOrigin))) {
      return `${cleanOrigin.replace(/\/$/, '')}${candidate}`;
    }
    return forDelivery ? DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL : candidate;
  }

  return '';
}

/**
 * Returns true if the supplied department logo is a real institution/department-assigned logo
 * (not empty, not the bundled generic placeholder icon, and not a private/legacy broken URL).
 */
export function hasCustomDepartmentLogo(rawDeptLogo?: string): boolean {
  const clean = String(rawDeptLogo ?? '').trim();
  if (!clean) return false;
  if (
    clean === GENERIC_PLACEHOLDER_DEPT_LOGO_PATH ||
    clean.endsWith('/assets/aistudio/Logo_Design_with_Separate_Icons__4__8045dc34.png') ||
    clean === LEGACY_UETM_SITE_LOGO_URL ||
    clean === DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH ||
    clean === DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL ||
    clean.endsWith('/assets/aistudio/small_logo_3a03b7a5.png')
  ) {
    return false;
  }
  if (/^https?:\/\//i.test(clean)) {
    return !isPrivateOrAuthGatedOrigin(clean);
  }
  return Boolean(
    SAFE_RASTER_DATA_URI_RE.test(clean) ||
      (clean.startsWith('/') && !clean.startsWith('//') && !clean.includes('..'))
  );
}

/**
 * Resolves the email header logo according to organizational hierarchy:
 * - If sending from a Department Portal and that department has its own custom logo
 *   (uploaded by the department or assigned by University Administration), use the department logo.
 * - Otherwise (no custom department logo, or sending from the University Central Portal),
 *   use the official University Logo by default.
 */
export function resolveEmailHeaderLogoUrl(
  settings: Pick<DeptSettings, 'logoDataUrl' | 'universityLogoDataUrl' | 'departmentId'>,
  origin?: string,
  options?: {
    forDelivery?: boolean;
    previewDataUri?: string;
  }
): { src: string; source: 'department' | 'university' } {
  const isUniversityCentral = settings.departmentId === 'uni-central';
  const rawDeptLogo = String(settings.logoDataUrl ?? '').trim();
  const rawUniLogo = String(settings.universityLogoDataUrl ?? '').trim();

  if (!isUniversityCentral && hasCustomDepartmentLogo(rawDeptLogo) && rawDeptLogo !== rawUniLogo) {
    const resolvedDept = resolveEmailUniversityLogoUrl(rawDeptLogo, origin, options);
    if (resolvedDept) {
      return { src: resolvedDept, source: 'department' };
    }
  }

  return {
    src: resolveEmailUniversityLogoUrl(rawUniLogo, origin, options),
    source: 'university',
  };
}

/**
 * Sanitizes a display phone number for email footers (allows +, digits, spaces, hyphens, parentheses).
 */
export function sanitizeEmailContactPhone(raw?: string): string {
  const clean = String(raw ?? '')
    .replace(/[^\d+\-\s()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
  const digits = clean.replace(/\D/g, '');
  return digits.length >= 7 ? clean : '';
}

/**
 * Converts a phone/WhatsApp number into a safe https://wa.me/<digits> URL.
 * Supports local 03xx Pakistani numbers (auto-normalizing leading 0 to 92) and international formats.
 */
export function buildEmailWhatsAppUrl(raw?: string): string {
  const clean = sanitizeEmailContactPhone(raw);
  if (!clean) return '';
  let digits = clean.replace(/\D/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('03')) {
    digits = `92${digits.slice(1)}`;
  }
  if (digits.length < 7 || digits.length > 15) return '';
  return `https://wa.me/${digits}`;
}

/**
 * Server-side email HTML sanitizer/preparer that ensures the University / Department Logo
 * NEVER breaks in Gmail, Outlook, Yahoo, or Apple Mail:
 * 1. Always serves the default University Logo via a fast, globally cached public HTTPS CDN URL
 *    (Vercel Edge CDN: https://deptos-uetm.vercel.app/assets/aistudio/small_logo_3a03b7a5.png).
 *    Public HTTPS avoids Brevo SMTP Relay MIME re-encoding bugs that break `cid:` when combined
 *    with PDF/PNG attachments.
 * 2. Rewrites any localhost, relative, legacy university host, or cookie-gated preview URL on
 *    `class="email-logo"` to the fast public HTTPS CDN URL.
 * 3. For custom uploaded base64 department logos (`data:image/...`), converts to an RFC-compliant
 *    inline CID (`university-logo@uetmardan.edu.pk`) when explicitly enabled on SMTP, or falls back
 *    cleanly to the public HTTPS CDN URL on REST API / Campaigns (since Gmail strips `data:` URIs).
 */
export function prepareEmailHtmlForDelivery(params: {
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

      const isDefaultSealSource =
        src === DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL ||
        src === LEGACY_UETM_SITE_LOGO_URL ||
        src === DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH ||
        src.endsWith('/assets/aistudio/small_logo_3a03b7a5.png');

      // Default University Logo: ALWAYS use fast, direct public HTTPS Vercel CDN URL
      // so Gmail/Outlook/Apple Mail load it reliably with zero MIME/CID stripping.
      if (isDefaultSealSource) {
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

      // Any private/auth-gated preview URL on the email-logo tag falls back to public Vercel HTTPS URL
      if (isEmailLogoTag && /^https?:\/\//i.test(src) && isPrivateOrAuthGatedOrigin(src)) {
        return `${prefix}${escapedTarget}${suffix}`;
      }

      // Custom uploaded raster data URI on the email-logo tag:
      // - On SMTP Relay (allowCid=true): RFC-compliant inline CID attachment
      // - On REST API / Campaign (allowCid=false): NEVER emit cid:; use public HTTPS fallback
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

export type EmailLayoutStyle = 'executive' | 'editorial' | 'minimal';

export interface ResolvedEmailBrandIdentity {
  mastheadKicker: string;
  mastheadTitle: string;
  footerOrgLine: string;
  signaturePrimary: string;
  signatureSecondary: string;
}

/**
 * Resolves non-redundant, cleanly proportioned institutional titles for email mastheads,
 * signatures, and footers so long central-portal names (e.g.
 * "University of Engineering and Technology Mardan — Central Portal") never duplicate
 * the university name across 4-5 wrapped lines.
 */
export function resolveEmailBrandIdentity(
  settings: Pick<DeptSettings, 'universityName' | 'departmentName' | 'departmentId'>
): ResolvedEmailBrandIdentity {
  const rawUni = String(settings.universityName || '').trim();
  const rawDept = normalizeLegacyCentralPortalName(settings.departmentName);

  const uniNorm = rawUni.toLowerCase();
  const deptNorm = rawDept.toLowerCase();

  // Case 1: Department/Portal name starts with or equals the university name (e.g. University Portal)
  if (rawUni && rawDept && (deptNorm === uniNorm || deptNorm.startsWith(uniNorm))) {
    const remainder = normalizeLegacyCentralPortalName(
      rawDept
        .slice(rawUni.length)
        .replace(/^[\s—–\-|:,/]+/, '')
        .trim()
    );

    if (remainder) {
      return {
        mastheadKicker: remainder,
        mastheadTitle: rawUni,
        footerOrgLine: `${rawUni} · ${remainder}`,
        signaturePrimary: remainder,
        signatureSecondary: rawUni,
      };
    }

    return {
      mastheadKicker: 'University Portal',
      mastheadTitle: rawUni,
      footerOrgLine: rawUni,
      signaturePrimary: rawUni,
      signatureSecondary: '',
    };
  }

  // Case 2: Distinct Department under University
  if (rawDept && rawUni) {
    return {
      mastheadKicker: rawUni,
      mastheadTitle: rawDept,
      footerOrgLine: `${rawDept} · ${rawUni}`,
      signaturePrimary: rawDept,
      signatureSecondary: rawUni,
    };
  }

  const fallback = rawDept || rawUni || 'University Operations Portal';
  return {
    mastheadKicker: 'Official Communication',
    mastheadTitle: fallback,
    footerOrgLine: fallback,
    signaturePrimary: fallback,
    signatureSecondary: '',
  };
}

export interface PresetEmailTemplateResult {
  subject: string;
  body: string;
  ctaLabel: string;
  ctaUrl: string;
  includeVerificationBox: boolean;
  includeSummaryCard: boolean;
  categoryLabel: string;
}

export function buildPresetEmailTemplate(params: {
  preset: EmailBroadcastPreset;
  form?: DeptForm;
  settings: DeptSettings;
  formUrl?: string;
}): PresetEmailTemplateResult {
  const { preset, form, settings, formUrl } = params;
  const brand = resolveEmailBrandIdentity(settings);
  const eventName = form?.title || `${brand.signaturePrimary} Event`;
  const unitLabel = brand.signatureSecondary
    ? `${brand.signaturePrimary}, ${brand.signatureSecondary}`
    : brand.signaturePrimary;

  const sig = settings.defaultPostSignature?.trim()
    ? `\n\n${settings.defaultPostSignature.trim()}`
    : brand.signatureSecondary
    ? `\n\nWarm regards,\n${brand.signaturePrimary}\n${brand.signatureSecondary}`
    : `\n\nWarm regards,\n${brand.signaturePrimary}`;

  if (preset === 'verification_badge') {
    return {
      subject: `Your QR Entry Pass — {{Event Title}}`,
      body: `Dear {{Participant Name}},\n\nYour registration for **{{Event Title}}** is confirmed, and we look forward to welcoming you. Your personal QR Verification Badge is attached for quick, smooth entry at the desk.\n\n- Keep the attached QR badge ready on your phone (or bring a printed copy) at check-in.\n- Please arrive 15 minutes early so we can get you seated comfortably before we begin.${sig}`,
      ctaLabel: 'Open Live Verification Pass',
      ctaUrl: '{{Verification Link}}',
      includeVerificationBox: true,
      includeSummaryCard: true,
      categoryLabel: 'Verification Pass',
    };
  }

  if (preset === 'certificate') {
    return {
      subject: `Your Official Certificate — {{Event Title}}`,
      body: `Dear {{Participant Name}},\n\nThank you for participating in **{{Event Title}}** and helping make it a meaningful session. Your official digital certificate (**{{Certificate ID}}**) is attached as a print-ready PDF.\n\n- Download and save the attached PDF for your academic portfolio and professional records.\n- Use the verification button below anytime to confirm its authenticity online.${sig}`,
      ctaLabel: 'Verify Certificate Online',
      ctaUrl: '{{Verification Link}}',
      includeVerificationBox: true,
      includeSummaryCard: true,
      categoryLabel: 'Official Digital Certificate',
    };
  }

  if (preset === 'form_link') {
    return {
      subject: `Registration Open: ${eventName}`,
      body: `Dear {{Participant Name}},\n\nRegistration is now open for **${eventName}**, hosted by ${unitLabel}. We would be glad to have you join us.\n\n- Complete the short registration form below using your accurate academic details.\n- Submit before the closing date to reserve your seat and receive your confirmation pass.${sig}`,
      ctaLabel: 'Complete Registration',
      ctaUrl: formUrl || '{{Form Link}}',
      includeVerificationBox: false,
      includeSummaryCard: Boolean(form?.venue || form?.deadline),
      categoryLabel: 'Registration Invitation',
    };
  }

  if (preset === 'reminder') {
    return {
      subject: `Friendly Reminder: {{Event Title}} Check-In Details`,
      body: `Dear {{Participant Name}},\n\nJust a quick reminder that **{{Event Title}}** is coming up soon. We have included your check-in and event details below so everything is easy to find on the day.\n\n- Please arrive about 15 minutes early for smooth verification at the desk.\n- Keep your verification code (**{{Verification Code}}**) or live QR pass handy on your phone.${sig}`,
      ctaLabel: 'Open Live Verification Pass',
      ctaUrl: '{{Verification Link}}',
      includeVerificationBox: true,
      includeSummaryCard: true,
      categoryLabel: 'Event Reminder',
    };
  }

  if (preset === 'custom') {
    return {
      subject: `Update from ${brand.signaturePrimary}`,
      body: `Dear {{Participant Name}},\n\nWe are writing from ${unitLabel} to share an important update with you.\n\n- Add your main announcement, schedule change, or next step clearly here.\n- Include any key deadline, room number, or contact person participants should know.${sig}`,
      ctaLabel: '',
      ctaUrl: '',
      includeVerificationBox: false,
      includeSummaryCard: false,
      categoryLabel: 'Official Notice',
    };
  }

  // Default: 'announcement'
  return {
    subject: `Update Regarding ${eventName}`,
    body: `Dear {{Participant Name}},\n\nWe are reaching out with a quick update regarding **${eventName}**. Please review your registration and event details below to make sure everything looks right ahead of time.\n\n- Verify your name, registration number, and key program details listed below.\n- If anything needs an update or you have a question, simply reply to this email and our team will be glad to help.${sig}`,
    ctaLabel: formUrl ? 'View Program Form' : '',
    ctaUrl: formUrl || '',
    includeVerificationBox: false,
    includeSummaryCard: true,
    categoryLabel: 'Official Announcement',
  };
}

function deriveUniversityMonogram(universityName?: string): string {
  const stopWords = new Set(['of', 'the', 'and', 'for', 'in']);
  const tokens = String(universityName || '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const meaningful = tokens.filter((t) => !stopWords.has(t.toLowerCase()));
  const pool = meaningful.length >= 2 ? meaningful : tokens;
  if (pool.length >= 2) {
    return `${pool[0][0]}${pool[1][0]}`.toUpperCase();
  }
  return (pool[0] || 'UN').slice(0, 2).toUpperCase();
}

function applySafeInlineFormatting(escapedText: string): string {
  // Runs ONLY on already HTML-escaped text so no raw tags can ever be injected.
  return escapedText.replace(
    /\*\*([^*\n]+)\*\*/g,
    '<strong style="color:#0F172A;font-weight:700;">$1</strong>'
  );
}

const CALLOUT_KEY_RE =
  /^(Important|Note|Notice|Attention|Venue|Date|Time|Deadline|Schedule|Location|Dress Code|Reporting Time|Contact|Session)\s*:\s*(.+)$/i;

const SINGLE_NOTICE_KEY_RE = /^(Important|Note|Notice|Attention)\s*:\s*(.+)$/i;
const SIGN_OFF_RE =
  /^(Best regards|Warm regards|Kind regards|Regards|Sincerely|Thank you|With regards|Yours sincerely)[,.!]?$/i;
const SALUTATION_RE = /^(Dear|Hello|Assalam|Greetings)\b/i;

/**
 * Safely transforms plain-text email copy into crisp, cross-client HTML email blocks:
 * - Escapes ALL raw HTML first (strict XSS protection)
 * - Renders bullet lists (- / • / *), horizontal dividers (---), inline **bold**,
 *   structured key-value info panels (Venue:, Date:, Deadline:), callout notices (Important:, Note:),
 *   distinguished salutations, and clean closing sign-off blocks.
 */
export function formatStructuredEmailBodyHtml(bodyText: string, accentColor: string): string {
  const { mainHtml, signOffHtml } = formatStructuredEmailSections(bodyText, accentColor);
  return signOffHtml ? `${mainHtml}\n${signOffHtml}` : mainHtml;
}

function formatStructuredEmailSections(
  bodyText: string,
  accentColor: string
): { mainHtml: string; signOffHtml: string } {
  const safeAccent = /^#[0-9A-Fa-f]{6}$/.test(accentColor) ? accentColor : '#1E3A8A';
  const normalized = String(bodyText ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return { mainHtml: '', signOffHtml: '' };

  const blocks = normalized.split(/\n{2,}/);
  const out: string[] = [];
  let signOffHtml = '';

  for (let idx = 0; idx < blocks.length; idx += 1) {
    const rawBlock = blocks[idx].trim();
    if (!rawBlock) continue;

    // Horizontal divider
    if (/^(-{3,}|_{3,}|\*{3,})$/.test(rawBlock)) {
      out.push(
        `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:10px 0;"><tr><td style="border-top:1px solid #E2E8F0;font-size:0;line-height:0;">&nbsp;</td></tr></table>`
      );
      continue;
    }

    const lines = rawBlock.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    // Single-line Important/Note callout card
    const singleNoticeMatch = lines.length === 1 ? lines[0].match(SINGLE_NOTICE_KEY_RE) : null;
    if (singleNoticeMatch) {
      const label = escapeEmailHtml(singleNoticeMatch[1].toUpperCase());
      const content = applySafeInlineFormatting(escapeEmailHtml(singleNoticeMatch[2].trim()));
      out.push(
        `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:10px 0;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;">
          <tr>
            <td style="padding:9px 13px;font-size:12.5px;line-height:1.5;color:#334155;">
              <span style="display:inline-block;font-size:10px;font-weight:700;letter-spacing:0.06em;color:${escapeEmailHtml(safeAccent)};text-transform:uppercase;margin-right:7px;">${label}</span>${content}
            </td>
          </tr>
        </table>`
      );
      continue;
    }

    // Structured key-value detail block (e.g. Venue: ... / Deadline: ...)
    if (lines.every((l) => CALLOUT_KEY_RE.test(l))) {
      const rowsHtml = lines
        .map((line, rIdx) => {
          const match = line.match(CALLOUT_KEY_RE)!;
          const k = escapeEmailHtml(match[1].trim());
          const v = applySafeInlineFormatting(escapeEmailHtml(match[2].trim()));
          const borderTop = rIdx > 0 ? 'border-top:1px solid #E2E8F0;' : '';
          return `<tr>
            <td style="padding:6px 12px;${borderTop}width:98px;vertical-align:top;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#64748B;">${k}</td>
            <td style="padding:6px 12px;${borderTop}vertical-align:top;font-size:12.5px;font-weight:600;color:#0F172A;line-height:1.45;word-break:break-word;">${v}</td>
          </tr>`;
        })
        .join('');
      out.push(
        `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:10px 0;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;border-collapse:separate;">
          ${rowsHtml}
        </table>`
      );
      continue;
    }

    // Bullet list (either pure list OR 1 intro heading line + bullets)
    const isBulletLine = (l: string) => /^[-•*]\s+/.test(l);
    const bulletCount = lines.filter(isBulletLine).length;
    if (
      bulletCount > 0 &&
      (bulletCount === lines.length || (bulletCount === lines.length - 1 && !isBulletLine(lines[0])))
    ) {
      let introHtml = '';
      const bulletLines = isBulletLine(lines[0]) ? lines : lines.slice(1);
      if (!isBulletLine(lines[0])) {
        introHtml = `<p style="margin:0 0 5px 0;font-size:13px;font-weight:700;color:#0F172A;line-height:1.4;">${applySafeInlineFormatting(
          escapeEmailHtml(lines[0])
        )}</p>`;
      }
      const listRows = bulletLines
        .map((line) => {
          const itemText = applySafeInlineFormatting(
            escapeEmailHtml(line.replace(/^[-•*]\s+/, '').trim())
          );
          return `<tr>
            <td width="15" valign="top" style="padding:1px 0 4px 0;color:${escapeEmailHtml(safeAccent)};font-size:14px;line-height:1.4;font-weight:700;">&#8226;</td>
            <td valign="top" style="padding:1px 0 4px 0;font-size:13.5px;line-height:1.52;color:#334155;">${itemText}</td>
          </tr>`;
        })
        .join('');
      out.push(
        `<div style="margin:8px 0 10px 0;">
          ${introHtml}
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${listRows}</table>
        </div>`
      );
      continue;
    }

    // Trailing sign-off block (extracted so it renders cleanly after the card & CTA)
    if (idx === blocks.length - 1 && SIGN_OFF_RE.test(lines[0])) {
      const signLinesHtml = lines
        .map((line, lIdx) => {
          const formatted = applySafeInlineFormatting(escapeEmailHtml(line));
          if (lIdx === 0)
            return `<div style="color:#64748B;font-size:12px;margin-bottom:2px;">${formatted}</div>`;
          if (lIdx === 1)
            return `<div style="color:#0F172A;font-size:13px;font-weight:700;">${formatted}</div>`;
          return `<div style="color:#64748B;font-size:12px;">${formatted}</div>`;
        })
        .join('');
      signOffHtml = `<div style="margin:14px 0 0 0;padding-top:11px;border-top:1px solid #E2E8F0;line-height:1.45;">
          ${signLinesHtml}
        </div>`;
      continue;
    }

    // Salutation line (first paragraph)
    if (idx === 0 && lines.length === 1 && SALUTATION_RE.test(lines[0])) {
      out.push(
        `<p style="margin:0 0 8px 0;font-size:14.5px;font-weight:700;color:#0F172A;line-height:1.38;">${applySafeInlineFormatting(
          escapeEmailHtml(lines[0])
        )}</p>`
      );
      continue;
    }

    // Standard formal paragraph
    const formattedLines = lines
      .map((line) => applySafeInlineFormatting(escapeEmailHtml(line)))
      .join('<br/>');
    out.push(
      `<p style="margin:0 0 9px 0;font-size:13.5px;line-height:1.56;color:#334155;">${formattedLines}</p>`
    );
  }

  return { mainHtml: out.join('\n'), signOffHtml };
}

/**
 * Generates concise, balanced, mobile-first cross-client HTML email markup
 * (Gmail, Outlook, Apple Mail, Android & iOS Mail) featuring the official University/Department Logo.
 * Engineered to render crisply within a single viewport without redundant headers or cramped wrapping.
 * All dynamic tokens and user copy are strictly HTML-escaped; CTA and banner URLs
 * are validated to allow only http/https schemes.
 */
export function buildBrandedEmailHtml(params: {
  subject: string;
  bodyText: string;
  settings: DeptSettings;
  recipient: EmailRecipientCandidate;
  bannerImageUrl?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  includeVerificationBox?: boolean;
  includeSummaryCard?: boolean;
  subtitle?: string;
  categoryLabel?: string;
  layoutStyle?: EmailLayoutStyle;
  eventVenue?: string;
  eventDeadline?: string;
  hasCertificateAttachment?: boolean;
  hasVerificationBadgeAttachment?: boolean;
  attachmentNames?: string[];
  replyToEmail?: string;
  queryPhone?: string;
  queryWhatsApp?: string;
  queryPortalUrl?: string;
  formReferenceId?: string;
  preheaderText?: string;
  issuedDateLabel?: string;
  origin?: string;
  forDelivery?: boolean;
  previewLogoDataUri?: string;
}): string {
  const {
    subject,
    bodyText,
    settings,
    recipient,
    bannerImageUrl,
    ctaLabel,
    ctaUrl,
    includeVerificationBox,
    includeSummaryCard = false,
    subtitle,
    categoryLabel,
    layoutStyle = 'executive',
    eventVenue,
    eventDeadline,
    hasCertificateAttachment = false,
    hasVerificationBadgeAttachment = false,
    attachmentNames = [],
    replyToEmail,
    queryPhone,
    queryWhatsApp,
    queryPortalUrl,
    formReferenceId,
    preheaderText,
    issuedDateLabel,
    origin,
    forDelivery = true,
    previewLogoDataUri,
  } = params;

  const accent = /^#[0-9A-Fa-f]{6}$/.test(settings.accentColor || '')
    ? settings.accentColor
    : '#1E3A8A';

  const brand = resolveEmailBrandIdentity(settings);
  const safeBannerUrl = sanitizePublicEmailUrl(bannerImageUrl);
  const safeCtaUrl = sanitizePublicEmailUrl(ctaUrl);
  const safeCtaLabel = (ctaLabel || '').trim();
  const safeVerifyUrl = sanitizePublicEmailUrl(recipient.verificationUrl);
  const resolvedHeaderLogo = resolveEmailHeaderLogoUrl(settings, origin, {
    forDelivery,
    previewDataUri: forDelivery ? undefined : previewLogoDataUri,
  });
  const safeUniLogoSrc = resolvedHeaderLogo.src;
  const logoAltText =
    resolvedHeaderLogo.source === 'department' ? settings.departmentName : settings.universityName;
  const safeReplyTo = isValidEmailAddress(replyToEmail || '') ? String(replyToEmail).trim() : '';
  const safeQueryPhone = sanitizeEmailContactPhone(queryPhone);
  const safeQueryPhoneHref = safeQueryPhone
    ? `tel:${safeQueryPhone.replace(/[^+\d]/g, '')}`
    : '';
  const safeQueryWhatsApp = sanitizeEmailContactPhone(queryWhatsApp);
  const safeQueryWhatsAppUrl = buildEmailWhatsAppUrl(queryWhatsApp);
  const safeQueryPortalUrl = sanitizePublicEmailUrl(queryPortalUrl);

  const uniMonogram = deriveUniversityMonogram(settings.universityName);
  const badgeCategory = (categoryLabel || subtitle || 'Official Communication').trim();
  const dateStamp =
    issuedDateLabel ||
    new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  const resolvedPreheader =
    (preheaderText || '').trim() ||
    String(bodyText || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);

  const fontStack =
    "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
  const serifStack = "Georgia,'Times New Roman',Times,serif";
  const monoStack = "'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace";

  const { mainHtml: bodyHtml, signOffHtml } = formatStructuredEmailSections(bodyText, accent);

  const isEditorial = layoutStyle === 'editorial';
  const isMinimal = layoutStyle === 'minimal';
  const isExecutive = !isEditorial && !isMinimal;

  // Gmail/Outlook/Apple-Mail-safe mathematically exact 1:1 circular white crest medallion
  const logoBorderColor = isExecutive ? '#334155' : isEditorial ? '#D6D3D1' : '#CBD5E1';
  const buildSealMedallion = (outerPx: number, imgPx: number) => {
    const radius = Math.floor(outerPx / 2);
    const imgRadius = Math.floor(imgPx / 2);
    const padPx = Math.max(2, Math.floor((outerPx - imgPx - 4) / 2));
    if (!safeUniLogoSrc) {
      return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="${outerPx}" height="${outerPx}" class="email-logo-shell" style="width:${outerPx}px;height:${outerPx}px;min-width:${outerPx}px;max-width:${outerPx}px;border-collapse:separate;">
        <tr>
          <td align="center" valign="middle" width="${outerPx}" height="${outerPx}" bgcolor="${isExecutive ? escapeEmailHtml(accent) : '#0F172A'}" style="width:${outerPx}px;height:${outerPx}px;border-radius:${radius}px;background-color:${isExecutive ? escapeEmailHtml(accent) : '#0F172A'};font-family:${fontStack};font-size:13px;font-weight:800;letter-spacing:0.04em;color:#FFFFFF;text-align:center;">
            ${escapeEmailHtml(uniMonogram)}
          </td>
        </tr>
      </table>`;
    }
    return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="${outerPx}" height="${outerPx}" class="email-logo-shell" style="width:${outerPx}px;height:${outerPx}px;min-width:${outerPx}px;max-width:${outerPx}px;border-collapse:separate;table-layout:fixed;">
      <tr>
        <td align="center" valign="middle" width="${outerPx}" height="${outerPx}" bgcolor="#FFFFFF" style="width:${outerPx}px;height:${outerPx}px;background-color:#FFFFFF;border-radius:${radius}px;border:2px solid ${logoBorderColor};padding:${padPx}px;line-height:0;font-size:0;text-align:center;box-sizing:border-box;">
          <img class="email-logo" src="${escapeEmailHtml(safeUniLogoSrc)}" alt="${escapeEmailHtml(logoAltText)}" width="${imgPx}" height="${imgPx}" border="0" style="display:block;width:${imgPx}px;height:${imgPx}px;min-width:${imgPx}px;max-width:${imgPx}px;margin:0 auto;border:0;outline:none;text-decoration:none;border-radius:${imgRadius}px;" />
        </td>
      </tr>
    </table>`;
  };

  const emblemHtml = buildSealMedallion(46, 36);
  const compactEmblemHtml = buildSealMedallion(40, 30);

  // Compact, non-redundant, corner-safe institutional mastheads
  let mastheadHtml = '';
  if (isEditorial) {
    mastheadHtml = `
      <tr>
        <td bgcolor="${escapeEmailHtml(accent)}" style="height:4px;background-color:${escapeEmailHtml(accent)};border-radius:11px 11px 0 0;font-size:0;line-height:0;">&nbsp;</td>
      </tr>
      <tr>
        <td class="email-pad-x" bgcolor="#FFFFFF" style="padding:18px 28px 14px 28px;background-color:#FFFFFF;border-bottom:1px solid #E7E5E4;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td width="58" valign="middle" class="email-logo-col" style="width:58px;min-width:58px;padding-right:12px;">${emblemHtml}</td>
              <td valign="middle">
                <div class="email-uni-name" style="font-family:${fontStack};font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#78716C;line-height:1.3;">
                  ${escapeEmailHtml(brand.mastheadKicker)}
                </div>
                <div class="email-dept-title" style="font-family:${serifStack};font-size:17.5px;font-weight:700;color:#0F172A;margin-top:2px;line-height:1.22;">
                  ${escapeEmailHtml(brand.mastheadTitle)}
                </div>
              </td>
            </tr>
          </table>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:11px;border-top:1px solid #F5F5F4;">
            <tr>
              <td style="padding-top:8px;font-family:${fontStack};font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:${escapeEmailHtml(accent)};">
                ${escapeEmailHtml(badgeCategory)}
              </td>
              <td align="right" style="padding-top:8px;font-family:${fontStack};font-size:11px;font-weight:600;color:#78716C;white-space:nowrap;padding-left:8px;">
                ${escapeEmailHtml(dateStamp)}
              </td>
            </tr>
          </table>
        </td>
      </tr>`;
  } else if (isMinimal) {
    mastheadHtml = `
      <tr>
        <td class="email-pad-x" bgcolor="#FFFFFF" style="padding:16px 28px 13px 28px;background-color:#FFFFFF;border-bottom:1px solid #E2E8F0;border-radius:12px 12px 0 0;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td width="52" valign="middle" class="email-logo-col" style="width:52px;min-width:52px;padding-right:12px;">${compactEmblemHtml}</td>
              <td valign="middle">
                <div class="email-dept-title" style="font-family:${fontStack};font-size:15.5px;font-weight:700;color:#0F172A;line-height:1.25;">
                  ${escapeEmailHtml(brand.mastheadTitle)}
                </div>
                <div class="email-uni-name" style="font-family:${fontStack};font-size:11px;font-weight:500;color:#64748B;line-height:1.3;margin-top:2px;">
                  ${escapeEmailHtml(brand.mastheadKicker)}
                </div>
              </td>
            </tr>
          </table>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:10px;border-top:1px solid #F1F5F9;">
            <tr>
              <td style="padding-top:7px;font-family:${fontStack};font-size:11px;font-weight:700;color:${escapeEmailHtml(accent)};">
                ${escapeEmailHtml(badgeCategory)}
              </td>
              <td align="right" style="padding-top:7px;font-family:${fontStack};font-size:11px;font-weight:500;color:#64748B;white-space:nowrap;padding-left:8px;">
                ${escapeEmailHtml(dateStamp)}
              </td>
            </tr>
          </table>
        </td>
      </tr>`;
  } else {
    // 'executive' — flagship dark-slate institutional crest header + crisp accent hairline
    mastheadHtml = `
      <tr>
        <td class="email-pad-x" bgcolor="#0F172A" style="padding:18px 28px 13px 28px;background-color:#0F172A;color:#FFFFFF;border-radius:12px 12px 0 0;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td width="58" valign="middle" class="email-logo-col" style="width:58px;min-width:58px;padding-right:12px;">${emblemHtml}</td>
              <td valign="middle">
                <div class="email-uni-name" style="font-family:${fontStack};font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.09em;color:#94A3B8;line-height:1.3;">
                  ${escapeEmailHtml(brand.mastheadKicker)}
                </div>
                <div class="email-dept-title" style="font-family:${fontStack};font-size:16.5px;font-weight:700;color:#FFFFFF;margin-top:2px;line-height:1.24;letter-spacing:-0.01em;">
                  ${escapeEmailHtml(brand.mastheadTitle)}
                </div>
              </td>
            </tr>
          </table>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:11px;border-top:1px solid #1E293B;">
            <tr>
              <td style="padding-top:8px;font-family:${fontStack};font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.09em;color:#E2E8F0;">
                ${escapeEmailHtml(badgeCategory)}
              </td>
              <td align="right" style="padding-top:8px;font-family:${fontStack};font-size:11px;font-weight:600;color:#94A3B8;white-space:nowrap;padding-left:8px;">
                ${escapeEmailHtml(dateStamp)}
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td bgcolor="${escapeEmailHtml(accent)}" style="height:3px;background-color:${escapeEmailHtml(accent)};font-size:0;line-height:0;">&nbsp;</td>
      </tr>`;
  }

  // Optional Hero Event Banner
  const bannerRow = safeBannerUrl
    ? `<tr>
        <td bgcolor="#F8FAFC" style="padding:0;background-color:#F8FAFC;border-bottom:1px solid #E2E8F0;">
          <img src="${escapeEmailHtml(safeBannerUrl)}" alt="${escapeEmailHtml(recipient.formTitle || 'Event banner')}" width="620" style="display:block;width:100%;max-width:620px;height:auto;max-height:220px;border:0;" />
        </td>
      </tr>`
    : '';

  // COMPACT 2-COLUMN EXECUTIVE RECORD & CREDENTIALS CARD (stacks gracefully on narrow mobile)
  const resolvedVenue = (eventVenue || recipient.form?.venue || '').trim();
  const resolvedDeadline = (eventDeadline || recipient.form?.deadline || '').trim();
  const showVerificationDetails = Boolean(
    includeVerificationBox && (recipient.verificationCode || recipient.certificateId)
  );
  const showUnifiedCard =
    Boolean(includeSummaryCard) || showVerificationDetails || Boolean(hasCertificateAttachment);

  interface CardField {
    label: string;
    value: string;
    mono?: boolean;
    fullWidth?: boolean;
  }

  const showInlineStatusBesideCode = Boolean(
    showVerificationDetails &&
      recipient.verificationCode &&
      recipient.status &&
      recipient.sourceType === 'record' &&
      !hasCertificateAttachment
  );

  const cardFields: CardField[] = [];
  if (showUnifiedCard) {
    if (recipient.formTitle) {
      cardFields.push({ label: 'Program / Event', value: recipient.formTitle, fullWidth: true });
    }
    if (recipient.name) {
      cardFields.push({ label: 'Participant', value: recipient.name });
    }
    if (recipient.regNo) {
      cardFields.push({ label: 'Reg. No', value: recipient.regNo, mono: true });
    }
    if (resolvedVenue) {
      cardFields.push({
        label: 'Venue',
        value: resolvedVenue,
        fullWidth: resolvedVenue.length > 36 && !resolvedDeadline,
      });
    }
    if (resolvedDeadline) {
      cardFields.push({ label: 'Date / Deadline', value: resolvedDeadline, mono: true });
    }
    if ((hasCertificateAttachment || showVerificationDetails) && recipient.certificateId) {
      cardFields.push({
        label: 'Certificate ID',
        value: recipient.certificateId,
        mono: true,
        fullWidth: recipient.certificateId.length > 22,
      });
    }
    if (
      !showInlineStatusBesideCode &&
      recipient.status &&
      recipient.sourceType === 'record' &&
      !hasCertificateAttachment
    ) {
      cardFields.push({ label: 'Status', value: recipient.status });
    }
  }

  // Group fields into sleek full-width or paired 2-column rows so the card stays compact in one screen
  const cardRows: Array<CardField[]> = [];
  let pendingHalf: CardField | null = null;
  for (const field of cardFields) {
    if (field.fullWidth) {
      if (pendingHalf) {
        cardRows.push([pendingHalf]);
        pendingHalf = null;
      }
      cardRows.push([field]);
    } else if (!pendingHalf) {
      pendingHalf = field;
    } else {
      cardRows.push([pendingHalf, field]);
      pendingHalf = null;
    }
  }
  if (pendingHalf) {
    cardRows.push([pendingHalf]);
  }

  const cardHeading = hasCertificateAttachment
    ? 'Official Digital Certificate'
    : showVerificationDetails
    ? 'Verification Pass & Record'
    : 'Event Summary';

  const cardRightTag = hasCertificateAttachment
    ? 'PDF Attached'
    : hasVerificationBadgeAttachment
    ? 'QR Badge Attached'
    : recipient.status && recipient.sourceType === 'record'
    ? recipient.status
    : '';

  const cardHeaderBg = isEditorial ? '#FAFAF9' : '#F8FAFC';
  const cardBorderColor = isEditorial ? '#E7E5E4' : '#E2E8F0';
  const cardDividerColor = isEditorial ? '#F5F5F4' : '#F1F5F9';

  const renderFieldCell = (field: CardField, extraStyle: string) => `
    <div style="font-family:${fontStack};font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#64748B;line-height:1.3;">
      ${escapeEmailHtml(field.label)}
    </div>
    <div style="font-family:${field.mono ? monoStack : fontStack};font-size:${field.mono ? '11.5px' : '12.5px'};font-weight:600;color:#0F172A;margin-top:2px;line-height:1.35;word-break:break-word;overflow-wrap:anywhere;${extraStyle}">
      ${escapeEmailHtml(field.value)}
    </div>`;

  const statusTextColor =
    recipient.status === 'Verified'
      ? '#059669'
      : recipient.status === 'Flagged'
      ? '#DC2626'
      : '#D97706';

  const unifiedCardHtml =
    showUnifiedCard && (cardRows.length > 0 || showVerificationDetails)
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:11px 0 13px 0;background-color:#FFFFFF;border:1px solid ${cardBorderColor};border-radius:9px;border-collapse:separate;border-spacing:0;">
          <tr>
            <td colspan="2" bgcolor="${cardHeaderBg}" style="padding:8px 14px;background-color:${cardHeaderBg};border-bottom:1px solid ${cardBorderColor};border-radius:8px 8px 0 0;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="font-family:${fontStack};font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#475569;">
                    ${escapeEmailHtml(cardHeading)}
                  </td>
                  ${
                    cardRightTag
                      ? `<td align="right" style="font-family:${fontStack};font-size:10.5px;font-weight:700;color:${escapeEmailHtml(accent)};white-space:nowrap;padding-left:8px;">
                          ${escapeEmailHtml(cardRightTag)}
                        </td>`
                      : ''
                  }
                </tr>
              </table>
            </td>
          </tr>
          ${
            showVerificationDetails && recipient.verificationCode
              ? `<tr>
                  <td colspan="2" bgcolor="${cardHeaderBg}" style="padding:8px 14px;background-color:${cardHeaderBg};border-bottom:1px solid ${cardBorderColor};">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle">
                          <div style="font-family:${fontStack};font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:#64748B;">
                            Verification Code
                          </div>
                          <div class="email-ver-code" style="font-family:${monoStack};font-size:13.5px;font-weight:700;letter-spacing:0.02em;color:#0F172A;margin-top:2px;line-height:1.3;overflow-wrap:break-word;word-break:normal;">
                            ${escapeEmailHtml(recipient.verificationCode)}
                          </div>
                        </td>
                        ${
                          showInlineStatusBesideCode
                            ? `<td align="right" valign="middle" style="padding-left:10px;white-space:nowrap;">
                                <div style="font-family:${fontStack};font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#64748B;">
                                  Status
                                </div>
                                <div style="font-family:${fontStack};font-size:12px;font-weight:700;color:${statusTextColor};margin-top:2px;">
                                  ${escapeEmailHtml(recipient.status || '')}
                                </div>
                              </td>`
                            : ''
                        }
                      </tr>
                    </table>
                  </td>
                </tr>`
              : ''
          }
          ${cardRows
            .map((rowPair, rIdx) => {
              const topRule = rIdx > 0 ? `border-top:1px solid ${cardDividerColor};` : '';
              if (rowPair.length === 1) {
                return `<tr>
                  <td colspan="2" style="padding:7px 14px;${topRule}vertical-align:top;">
                    ${renderFieldCell(rowPair[0], '')}
                  </td>
                </tr>`;
              }
              return `<tr class="email-grid-row">
                <td class="email-grid-cell" width="58%" valign="top" style="width:58%;padding:7px 12px 7px 14px;${topRule}border-right:1px solid ${cardDividerColor};vertical-align:top;">
                  ${renderFieldCell(rowPair[0], '')}
                </td>
                <td class="email-grid-cell email-grid-cell-second" width="42%" valign="top" style="width:42%;padding:7px 14px 7px 12px;${topRule}vertical-align:top;">
                  ${renderFieldCell(rowPair[1], '')}
                </td>
              </tr>`;
            })
            .join('')}
        </table>`
      : '';

  // Primary Action CTA Button (crisp 42px+ tap target on mobile) + subtle direct fallback link
  const effectiveCtaUrl = safeCtaUrl || (showVerificationDetails ? safeVerifyUrl : '');
  const effectiveCtaLabel =
    safeCtaLabel || (showVerificationDetails && safeVerifyUrl ? 'Verify Online' : '');

  const ctaBlockHtml =
    effectiveCtaUrl && effectiveCtaLabel
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:12px 0 2px 0;">
          <tr>
            <td align="left">
              <table role="presentation" class="email-cta-wrap" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="center" bgcolor="${escapeEmailHtml(accent)}" style="border-radius:8px;background-color:${escapeEmailHtml(accent)};">
                    <a class="email-cta-btn" href="${escapeEmailHtml(effectiveCtaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:10px 22px;font-family:${fontStack};font-size:13.5px;font-weight:700;color:#FFFFFF;text-decoration:none;letter-spacing:0.01em;">
                      ${escapeEmailHtml(effectiveCtaLabel)}
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding-top:6px;font-family:${fontStack};font-size:11px;color:#64748B;line-height:1.4;">
              Direct link: <a href="${escapeEmailHtml(effectiveCtaUrl)}" target="_blank" rel="noopener noreferrer" style="color:${escapeEmailHtml(accent)};text-decoration:underline;font-weight:600;">${escapeEmailHtml(effectiveCtaLabel)}</a>
            </td>
          </tr>
        </table>`
      : '';

  // Clean, unboxed Attachment Manifest (only when files are attached — avoids nested card clutter)
  const cleanAttachments = attachmentNames.map((n) => n.trim()).filter(Boolean);
  const attachmentStripHtml =
    cleanAttachments.length > 0
      ? `<div style="margin-top:9px;padding-top:8px;border-top:1px dashed ${cardBorderColor};font-family:${fontStack};font-size:11px;color:#64748B;line-height:1.45;word-break:break-word;overflow-wrap:anywhere;">
          <strong style="color:#475569;">Attached:</strong>
          ${cleanAttachments.map((name) => `<span style="font-family:${monoStack};font-size:10.5px;color:#0F172A;">${escapeEmailHtml(name)}</span>`).join(' &middot; ')}
        </div>`
      : '';

  const outerBg = isEditorial ? '#F5F5F4' : '#F1F5F9';
  const footerBg = isEditorial ? '#FAFAF9' : '#F8FAFC';

  return `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1.0" />
    <meta http-equiv="X-UA-Compatible" content="IE=edge" />
    <meta name="x-apple-disable-message-reformatting" />
    <title>${escapeEmailHtml(subject || brand.mastheadTitle)}</title>
    <style>
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
        -webkit-text-size-adjust: 100%;
        -ms-text-size-adjust: 100%;
      }
      table, td {
        mso-table-lspace: 0pt !important;
        mso-table-rspace: 0pt !important;
      }
      img {
        -ms-interpolation-mode: bicubic;
        border: 0;
        outline: none;
        text-decoration: none;
      }
      @media only screen and (max-width: 600px) {
        .email-outer-pad { padding: 8px 6px !important; }
        .email-card { width: 100% !important; max-width: 100% !important; border-radius: 10px !important; }
        .email-pad-x { padding-left: 15px !important; padding-right: 15px !important; }
        .email-body-pad { padding: 15px 15px 13px 15px !important; }
        .email-dept-title { font-size: 14.5px !important; line-height: 1.24 !important; }
        .email-uni-name { font-size: 9.5px !important; }
        .email-logo-col { width: 48px !important; min-width: 48px !important; padding-right: 10px !important; }
        .email-ver-code { font-size: 11px !important; letter-spacing: 0.005em !important; }
        .email-cta-wrap { width: 100% !important; }
        .email-cta-btn { display: block !important; width: 100% !important; text-align: center !important; padding: 11px 16px !important; box-sizing: border-box !important; }
      }
      @media only screen and (max-width: 330px) {
        .email-grid-cell {
          display: block !important;
          width: 100% !important;
          box-sizing: border-box !important;
          border-right: 0 !important;
        }
        .email-grid-cell-second {
          border-top: 1px solid ${cardDividerColor} !important;
        }
      }
    </style>
  </head>
  <body bgcolor="${outerBg}" style="margin:0;padding:0;width:100%;background-color:${outerBg};font-family:${fontStack};color:#0F172A;-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
      ${escapeEmailHtml(resolvedPreheader)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${outerBg}" style="width:100%;margin:0;padding:0;background-color:${outerBg};border-collapse:collapse;">
      <tr>
        <td align="center" valign="top" class="email-outer-pad" style="padding:14px 12px;">
          <!--[if mso]>
          <table role="presentation" align="center" width="620" cellspacing="0" cellpadding="0" border="0"><tr><td>
          <![endif]-->
          <table role="presentation" align="center" width="100%" cellspacing="0" cellpadding="0" border="0" class="email-card" style="width:100%;max-width:620px;margin:0 auto;background-color:#FFFFFF;border:1px solid #CBD5E1;border-radius:12px;border-collapse:separate;border-spacing:0;table-layout:fixed;">
            ${mastheadHtml}
            ${bannerRow}
            <tr>
              <td class="email-body-pad" bgcolor="#FFFFFF" style="padding:20px 28px 18px 28px;background-color:#FFFFFF;word-wrap:break-word;overflow-wrap:break-word;">
                ${bodyHtml}
                ${unifiedCardHtml}
                ${ctaBlockHtml}
                ${signOffHtml}
                ${attachmentStripHtml}
              </td>
            </tr>
            <tr>
              <td class="email-pad-x" bgcolor="${footerBg}" style="padding:13px 28px 14px 28px;background-color:${footerBg};border-top:1px solid ${cardBorderColor};border-radius:0 0 12px 12px;font-family:${fontStack};font-size:11px;line-height:1.5;color:#64748B;">
                <div style="font-weight:700;color:#1E293B;font-size:11.5px;">
                  ${escapeEmailHtml(brand.footerOrgLine)}
                </div>
                ${
                  settings.address?.trim()
                    ? `<div style="margin-top:2px;color:#64748B;">${escapeEmailHtml(settings.address.trim())}</div>`
                    : ''
                }
                ${(() => {
                  const queryItems: string[] = [];
                  if (safeReplyTo) {
                    queryItems.push(
                      `Email: <a href="mailto:${escapeEmailHtml(safeReplyTo)}" style="color:${escapeEmailHtml(accent)};text-decoration:none;font-weight:600;word-break:break-all;">${escapeEmailHtml(safeReplyTo)}</a>`
                    );
                  }
                  if (safeQueryPhone && safeQueryPhoneHref) {
                    queryItems.push(
                      `Phone: <a href="${escapeEmailHtml(safeQueryPhoneHref)}" style="color:${escapeEmailHtml(accent)};text-decoration:none;font-weight:600;white-space:nowrap;">${escapeEmailHtml(safeQueryPhone)}</a>`
                    );
                  }
                  if (safeQueryWhatsApp && safeQueryWhatsAppUrl) {
                    queryItems.push(
                      `WhatsApp: <a href="${escapeEmailHtml(safeQueryWhatsAppUrl)}" target="_blank" rel="noopener noreferrer" style="color:#15803D;text-decoration:none;font-weight:600;white-space:nowrap;">${escapeEmailHtml(safeQueryWhatsApp)}</a>`
                    );
                  }
                  if (safeQueryPortalUrl) {
                    queryItems.push(
                      `<a href="${escapeEmailHtml(safeQueryPortalUrl)}" target="_blank" rel="noopener noreferrer" style="color:${escapeEmailHtml(accent)};text-decoration:underline;font-weight:700;white-space:nowrap;">Submit Query Online</a>`
                    );
                  }
                  if (queryItems.length === 0) return '';
                  return `<div style="margin-top:5px;line-height:1.6;">
                    <strong style="color:#334155;">Need help?</strong> ${queryItems.join(' &middot; ')}
                  </div>`;
                })()}
                <div style="margin-top:7px;padding-top:7px;border-top:1px solid ${cardBorderColor};font-size:10.5px;color:#64748B;line-height:1.45;">
                  Official university notice. Add this sender to your contacts so future updates reach your inbox directly.${
                    formReferenceId && /^[a-zA-Z0-9_-]{1,128}$/.test(formReferenceId.trim())
                      ? ` <span style="color:#94A3B8;">&middot; Ref: ${escapeEmailHtml(formReferenceId.trim())}</span>`
                      : ''
                  }
                </div>
              </td>
            </tr>
          </table>
          <!--[if mso]>
          </td></tr></table>
          <![endif]-->
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

/**
 * Splits large recipient arrays (hundreds/thousands) into safe paced chunks for Brevo API delivery.
 */
export function chunkRecipients<T>(items: ReadonlyArray<T>, chunkSize = 50): T[][] {
  const safeSize = Math.max(1, Math.min(200, Math.floor(chunkSize)));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

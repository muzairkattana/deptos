import type { DeptContact, DeptForm, DeptSettings, FormRecord } from '../types';
import {
  buildShareableFormUrl,
  buildVerificationUrl,
  extractRecordEmail,
  getRecordVerificationCode,
} from './deptLogic';
import { getCertificateId, resolveParticipantNameForRecord } from './certificateEngine';
import { getRecordAttendance } from './attendanceEngine';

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
  unverifiedRequestedEmail?: string;
  suggestedReplyTo?: { email: string; name?: string };
  warning?: string;
}

/**
 * Ensures Brevo always sends from an active verified sender (or authenticated domain).
 * If a requested or env sender email is not verified in Brevo, falls back to the active
 * verified Brevo sender and routes participant replies to the unverified email via Reply-To.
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
        'Department Portal',
      100
    ) || 'Department Portal';

  const reqEmail = String(params.requestedEmail || '').trim().toLowerCase();
  const envEmail = String(params.envSenderEmail || '').trim().toLowerCase();
  const primaryVerified =
    activeSenders[0] ||
    (isValidEmailAddress(params.accountEmail || '')
      ? {
          email: String(params.accountEmail).trim().toLowerCase(),
          name: sanitizeEmailHeaderText(params.accountName || '', 100),
        }
      : null);

  if (isValidEmailAddress(reqEmail)) {
    if (isVerifiedEmail(reqEmail)) {
      return {
        sender: { name: preferredName, email: reqEmail },
        fallbackApplied: false,
      };
    }
    if (primaryVerified) {
      return {
        sender: { name: preferredName, email: primaryVerified.email },
        fallbackApplied: true,
        unverifiedRequestedEmail: reqEmail,
        suggestedReplyTo: { email: reqEmail, name: preferredName },
        warning: `Sender "${reqEmail}" is not verified yet. Sending via verified sender "${primaryVerified.email}" with replies routed to "${reqEmail}".`,
      };
    }
  }

  if (isValidEmailAddress(envEmail)) {
    if (isVerifiedEmail(envEmail)) {
      return {
        sender: { name: preferredName, email: envEmail },
        fallbackApplied: false,
      };
    }
    if (primaryVerified) {
      return {
        sender: { name: preferredName, email: primaryVerified.email },
        fallbackApplied: true,
        unverifiedRequestedEmail: envEmail,
        suggestedReplyTo: { email: envEmail, name: preferredName },
        warning: `Configured sender "${envEmail}" is not verified yet. Using verified sender "${primaryVerified.email}" with replies routed to "${envEmail}".`,
      };
    }
  }

  if (primaryVerified) {
    return {
      sender: { name: preferredName, email: primaryVerified.email },
      fallbackApplied: false,
    };
  }

  return { sender: null, fallbackApplied: false };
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

export function buildPresetEmailTemplate(params: {
  preset: EmailBroadcastPreset;
  form?: DeptForm;
  settings: DeptSettings;
  formUrl?: string;
}): {
  subject: string;
  body: string;
  ctaLabel: string;
  ctaUrl: string;
  includeVerificationBox: boolean;
} {
  const { preset, form, settings, formUrl } = params;
  const eventName = form?.title || `${settings.departmentName} Event`;
  const venueLine = form?.venue ? `\nVenue: ${form.venue}` : '';
  const deadlineLine = form?.deadline ? `\nDeadline: ${form.deadline}` : '';
  const sig = settings.defaultPostSignature?.trim()
    ? `\n\n${settings.defaultPostSignature.trim()}`
    : `\n\nRegards,\n${settings.departmentName}\n${settings.universityName}`;

  if (preset === 'verification_badge') {
    return {
      subject: `Your Official Verification Pass & QR Badge — {{Event Title}}`,
      body: `Dear {{Participant Name}},\n\nYour registration for {{Event Title}} has been confirmed. Please find your official QR Verification Badge attached (or open your live pass using the link below) and present it at the check-in desk.${venueLine}${sig}`,
      ctaLabel: 'Open Live Verification Badge',
      ctaUrl: '{{Verification Link}}',
      includeVerificationBox: true,
    };
  }

  if (preset === 'certificate') {
    return {
      subject: `Congratulations! Your Official Certificate — {{Event Title}}`,
      body: `Dear {{Participant Name}},\n\nCongratulations on your participation in {{Event Title}}! Your personalized official certificate ({{Certificate ID}}) is attached to this email, and its authenticity can be verified anytime using the link below.${sig}`,
      ctaLabel: 'Verify Certificate Online',
      ctaUrl: '{{Verification Link}}',
      includeVerificationBox: true,
    };
  }

  if (preset === 'form_link') {
    return {
      subject: `Registration Open: ${eventName} — ${settings.departmentName}`,
      body: `Dear {{Participant Name}},\n\nYou are invited to register for ${eventName} organized by ${settings.departmentName}, ${settings.universityName}.${venueLine}${deadlineLine}\n\nClick the button below to complete your online registration form.${sig}`,
      ctaLabel: 'Open Registration Form',
      ctaUrl: formUrl || '{{Form Link}}',
      includeVerificationBox: false,
    };
  }

  if (preset === 'reminder') {
    return {
      subject: `Important Reminder: {{Event Title}} — ${settings.departmentName}`,
      body: `Dear {{Participant Name}},\n\nThis is a reminder regarding {{Event Title}}. Please arrive 15 minutes early with your registration ID ({{Reg No}}) or verification code ({{Verification Code}}) ready for quick check-in.${venueLine}${sig}`,
      ctaLabel: 'View Your Verification Pass',
      ctaUrl: '{{Verification Link}}',
      includeVerificationBox: true,
    };
  }

  if (preset === 'custom') {
    return {
      subject: `Message from ${settings.departmentName} — ${settings.universityName}`,
      body: `Dear {{Participant Name}},\n\nWrite your custom message here...${sig}`,
      ctaLabel: '',
      ctaUrl: '',
      includeVerificationBox: false,
    };
  }

  // Default: 'announcement'
  return {
    subject: `Important Announcement: ${eventName} — ${settings.departmentName}`,
    body: `Dear {{Participant Name}},\n\nWe are pleased to share an important update regarding ${eventName} at ${settings.departmentName}, ${settings.universityName}.${venueLine}${deadlineLine}\n\nPlease review the details carefully and reach out if you have any questions.${sig}`,
    ctaLabel: formUrl ? 'View Event Form' : '',
    ctaUrl: formUrl || '',
    includeVerificationBox: false,
  };
}

/**
 * Generates clean, responsive, inbox-safe HTML email markup for Brevo delivery.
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
  subtitle?: string;
}): string {
  const {
    bodyText,
    settings,
    recipient,
    bannerImageUrl,
    ctaLabel,
    ctaUrl,
    includeVerificationBox,
    subtitle,
  } = params;

  const accent = /^#[0-9A-Fa-f]{6}$/.test(settings.accentColor || '')
    ? settings.accentColor
    : '#1E3A8A';

  const safeBannerUrl = sanitizePublicEmailUrl(bannerImageUrl);
  const safeCtaUrl = sanitizePublicEmailUrl(ctaUrl);
  const safeCtaLabel = (ctaLabel || '').trim();
  const safeVerifyUrl = sanitizePublicEmailUrl(recipient.verificationUrl);

  const paragraphsHtml = escapeEmailHtml(bodyText)
    .split(/\n{2,}/)
    .map((para) => `<p style="margin:0 0 14px 0;line-height:1.65;color:#1E293B;font-size:14px;">${para.replace(/\n/g, '<br/>')}</p>`)
    .join('');

  const bannerBlock = safeBannerUrl
    ? `<div style="margin:0;padding:0;background:#F8FAFC;border-bottom:1px solid #E2E8F0;">
        <img src="${escapeEmailHtml(safeBannerUrl)}" alt="Event banner" style="display:block;width:100%;max-height:320px;object-fit:cover;border:0;" />
      </div>`
    : '';

  const ctaBlock =
    safeCtaUrl && safeCtaLabel
      ? `<div style="margin:22px 0 8px 0;">
          <a href="${escapeEmailHtml(safeCtaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;background:${escapeEmailHtml(accent)};color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;border-radius:10px;">
            ${escapeEmailHtml(safeCtaLabel)}
          </a>
        </div>`
      : '';

  const verificationBlock =
    includeVerificationBox && (recipient.verificationCode || recipient.certificateId)
      ? `<div style="margin-top:20px;padding:14px 16px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;font-size:12px;color:#475569;line-height:1.6;">
          <div style="font-weight:700;color:#0F172A;margin-bottom:6px;text-transform:uppercase;letter-spacing:0.04em;font-size:11px;">Official Verification Details</div>
          ${recipient.regNo ? `<div>Registration / ID: <strong style="color:#0F172A;font-family:monospace;">${escapeEmailHtml(recipient.regNo)}</strong></div>` : ''}
          ${recipient.verificationCode ? `<div>Verification Code: <strong style="color:#0F172A;font-family:monospace;">${escapeEmailHtml(recipient.verificationCode)}</strong></div>` : ''}
          ${recipient.certificateId ? `<div>Certificate ID: <strong style="color:#0F172A;font-family:monospace;">${escapeEmailHtml(recipient.certificateId)}</strong></div>` : ''}
          ${safeVerifyUrl ? `<div style="margin-top:4px;">Verify online: <a href="${escapeEmailHtml(safeVerifyUrl)}" style="color:${escapeEmailHtml(accent)};word-break:break-all;">${escapeEmailHtml(safeVerifyUrl)}</a></div>` : ''}
        </div>`
      : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  </head>
  <body style="margin:0;padding:24px 12px;background:#F1F5F9;font-family:Arial,Helvetica,sans-serif;color:#0F172A;">
    <div style="max-width:620px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
      <div style="background:${escapeEmailHtml(accent)};padding:22px 26px;color:#FFFFFF;">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.08em;opacity:0.9;">${escapeEmailHtml(settings.universityName)}</div>
        <div style="font-size:20px;font-weight:700;margin-top:4px;line-height:1.3;">${escapeEmailHtml(settings.departmentName)}</div>
        ${subtitle ? `<div style="font-size:12px;margin-top:4px;opacity:0.92;">${escapeEmailHtml(subtitle)}</div>` : ''}
      </div>
      ${bannerBlock}
      <div style="padding:26px;">
        ${paragraphsHtml}
        ${ctaBlock}
        ${verificationBlock}
      </div>
      <div style="padding:14px 26px;background:#F8FAFC;border-top:1px solid #E2E8F0;font-size:11px;color:#64748B;">
        Sent via ${escapeEmailHtml(settings.departmentName)} Official Portal · ${escapeEmailHtml(settings.universityName)}
      </div>
    </div>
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

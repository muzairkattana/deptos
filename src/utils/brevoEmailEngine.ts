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

export type EmailLayoutStyle = 'executive' | 'editorial' | 'minimal';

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
  const eventName = form?.title || `${settings.departmentName} Event`;
  const venueBlock = form?.venue ? `\nVenue: ${form.venue}` : '';
  const deadlineBlock = form?.deadline ? `\nDeadline: ${form.deadline}` : '';
  const detailsBlock =
    venueBlock || deadlineBlock ? `\n${[venueBlock.trim(), deadlineBlock.trim()].filter(Boolean).join('\n')}` : '';
  const sig = settings.defaultPostSignature?.trim()
    ? `\n\n${settings.defaultPostSignature.trim()}`
    : `\n\nBest regards,\n${settings.departmentName}\n${settings.universityName}`;

  if (preset === 'verification_badge') {
    return {
      subject: `Official Verification Pass & QR Badge — {{Event Title}}`,
      body: `Dear {{Participant Name}},\n\nYour registration for **{{Event Title}}** has been confirmed. Your official entry verification pass is ready and attached to this email for quick check-in.${detailsBlock}\n\n**Check-In Instructions:**\n- Present the attached QR Verification Badge on your phone or printed copy at the registration desk.\n- Keep your verification code (**{{Verification Code}}**) ready in case offline check-in is needed.\n- Please arrive at least 15 minutes prior to the opening session.\n\nImportant: This pass is issued specifically to **{{Participant Name}}** and is non-transferable.${sig}`,
      ctaLabel: 'Open Live Verification Pass',
      ctaUrl: '{{Verification Link}}',
      includeVerificationBox: true,
      includeSummaryCard: true,
      categoryLabel: 'Official Verification Pass',
    };
  }

  if (preset === 'certificate') {
    return {
      subject: `Official Digital Certificate Awarded — {{Event Title}}`,
      body: `Dear {{Participant Name}},\n\nCongratulations on your successful participation in **{{Event Title}}** organized by ${settings.departmentName}, ${settings.universityName}. We are pleased to present your personalized official certificate (**{{Certificate ID}}**), attached directly to this email.\n\n**How to Use Your Certificate:**\n- Download and archive the attached high-resolution PDF copy for your academic or professional portfolio.\n- Share your official verification link below with employers, institutions, or LinkedIn for instant online validation.\n\nNote: If you notice any correction needed in your name or registration record, simply reply to this email.${sig}`,
      ctaLabel: 'Verify Certificate Online',
      ctaUrl: '{{Verification Link}}',
      includeVerificationBox: true,
      includeSummaryCard: true,
      categoryLabel: 'Official Digital Certificate',
    };
  }

  if (preset === 'form_link') {
    return {
      subject: `Registration Now Open: ${eventName} — ${settings.departmentName}`,
      body: `Dear {{Participant Name}},\n\nYou are formally invited to register for **${eventName}**, hosted by ${settings.departmentName}, ${settings.universityName}.${detailsBlock}\n\n**How to Complete Registration:**\n- Click the registration button below to access the official online form.\n- Enter your accurate academic or institutional details so your verification pass and certificate are issued smoothly.\n- Submit before the closing deadline to confirm your seat.${sig}`,
      ctaLabel: 'Complete Online Registration',
      ctaUrl: formUrl || '{{Form Link}}',
      includeVerificationBox: false,
      includeSummaryCard: Boolean(form?.venue || form?.deadline),
      categoryLabel: 'Registration Invitation',
    };
  }

  if (preset === 'reminder') {
    return {
      subject: `Important Reminder: {{Event Title}} — ${settings.departmentName}`,
      body: `Dear {{Participant Name}},\n\nThis is a courtesy reminder regarding your upcoming participation in **{{Event Title}}**. We look forward to welcoming you.${detailsBlock}\n\n**Before You Arrive:**\n- Arrive 15 minutes early to complete registration desk check-in without delay.\n- Keep your Registration ID (**{{Reg No}}**) and Verification Code (**{{Verification Code}}**) accessible.\n- Open your live digital verification pass below for instant QR scanning at entry.${sig}`,
      ctaLabel: 'Open Live Verification Pass',
      ctaUrl: '{{Verification Link}}',
      includeVerificationBox: true,
      includeSummaryCard: true,
      categoryLabel: 'Event Reminder',
    };
  }

  if (preset === 'custom') {
    return {
      subject: `Official Communication — ${settings.departmentName}`,
      body: `Dear {{Participant Name}},\n\nWrite your structured announcement or update here.\n\n**Key Highlights:**\n- First important point for participants\n- Second important point or next step\n\nNote: Add any important deadline, room change, or contact detail here.${sig}`,
      ctaLabel: '',
      ctaUrl: '',
      includeVerificationBox: false,
      includeSummaryCard: false,
      categoryLabel: 'Departmental Notice',
    };
  }

  // Default: 'announcement'
  return {
    subject: `Official Announcement: ${eventName} — ${settings.departmentName}`,
    body: `Dear {{Participant Name}},\n\nWe are pleased to share an official update regarding **${eventName}** from ${settings.departmentName}, ${settings.universityName}.${detailsBlock}\n\n**Key Details & Next Steps:**\n- Review the program details and schedule summarized below.\n- Keep an eye on your inbox for your verification badge and session updates.\n- Reply directly to this email if you need any assistance from the coordinating team.${sig}`,
    ctaLabel: formUrl ? 'View Program Details' : '',
    ctaUrl: formUrl || '',
    includeVerificationBox: false,
    includeSummaryCard: true,
    categoryLabel: 'Official Announcement',
  };
}

function deriveDepartmentMonogram(departmentName: string, universityName?: string): string {
  const stopWords = new Set(['of', 'the', 'and', 'for', 'in', 'department', 'dept', 'faculty', 'school', 'center', 'centre']);
  const tokens = String(departmentName || '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const meaningful = tokens.filter((t) => !stopWords.has(t.toLowerCase()));
  const pool = meaningful.length >= 2 ? meaningful : tokens;
  if (pool.length >= 2) {
    return `${pool[0][0]}${pool[1][0]}`.toUpperCase();
  }
  if (pool.length === 1 && pool[0].length >= 2) {
    return pool[0].slice(0, 2).toUpperCase();
  }
  const uniLetters = String(universityName || 'DP')
    .replace(/[^A-Za-z]/g, '')
    .slice(0, 2)
    .toUpperCase();
  return uniLetters || 'DP';
}

function applySafeInlineFormatting(escapedText: string): string {
  // Runs ONLY on already HTML-escaped text so no raw tags can ever be injected.
  return escapedText.replace(/\*\*([^*\n]+)\*\*/g, '<strong style="color:#0F172A;font-weight:700;">$1</strong>');
}

const CALLOUT_KEY_RE =
  /^(Important|Note|Notice|Attention|Venue|Date|Time|Deadline|Schedule|Location|Dress Code|Reporting Time|Contact|Session)\s*:\s*(.+)$/i;

const SINGLE_NOTICE_KEY_RE = /^(Important|Note|Notice|Attention)\s*:\s*(.+)$/i;
const SIGN_OFF_RE = /^(Best regards|Warm regards|Kind regards|Regards|Sincerely|Thank you|With regards|Yours sincerely)[,.!]?$/i;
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
        `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:20px 0;"><tr><td style="border-top:1px solid #E2E8F0;font-size:0;line-height:0;">&nbsp;</td></tr></table>`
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
        `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:16px 0;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;">
          <tr>
            <td style="padding:13px 16px;font-size:13.5px;line-height:1.65;color:#334155;">
              <span style="display:inline-block;font-size:10.5px;font-weight:700;letter-spacing:0.06em;color:${escapeEmailHtml(safeAccent)};text-transform:uppercase;margin-right:8px;">${label}</span>${content}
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
            <td style="padding:9px 14px;${borderTop}width:118px;vertical-align:top;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#64748B;">${k}</td>
            <td style="padding:9px 14px;${borderTop}vertical-align:top;font-size:13.5px;font-weight:600;color:#0F172A;line-height:1.5;">${v}</td>
          </tr>`;
        })
        .join('');
      out.push(
        `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:16px 0;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;border-collapse:separate;">
          ${rowsHtml}
        </table>`
      );
      continue;
    }

    // Bullet list (either pure list OR 1 intro heading line + bullets)
    const isBulletLine = (l: string) => /^[-•*]\s+/.test(l);
    const bulletCount = lines.filter(isBulletLine).length;
    if (bulletCount > 0 && (bulletCount === lines.length || (bulletCount === lines.length - 1 && !isBulletLine(lines[0])))) {
      let introHtml = '';
      const bulletLines = isBulletLine(lines[0]) ? lines : lines.slice(1);
      if (!isBulletLine(lines[0])) {
        introHtml = `<p style="margin:0 0 10px 0;font-size:14px;font-weight:700;color:#0F172A;line-height:1.5;">${applySafeInlineFormatting(
          escapeEmailHtml(lines[0])
        )}</p>`;
      }
      const listRows = bulletLines
        .map((line) => {
          const itemText = applySafeInlineFormatting(escapeEmailHtml(line.replace(/^[-•*]\s+/, '').trim()));
          return `<tr>
            <td width="18" valign="top" style="padding:3px 0 8px 0;color:${escapeEmailHtml(safeAccent)};font-size:16px;line-height:1.4;font-weight:700;">&#8226;</td>
            <td valign="top" style="padding:3px 0 8px 0;font-size:14px;line-height:1.65;color:#334155;">${itemText}</td>
          </tr>`;
        })
        .join('');
      out.push(
        `<div style="margin:14px 0 16px 0;">
          ${introHtml}
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${listRows}</table>
        </div>`
      );
      continue;
    }

    // Trailing sign-off block (extracted so it renders cleanly after CTA & credentials)
    if (idx === blocks.length - 1 && SIGN_OFF_RE.test(lines[0])) {
      const signLinesHtml = lines
        .map((line, lIdx) => {
          const formatted = applySafeInlineFormatting(escapeEmailHtml(line));
          if (lIdx === 0) return `<div style="color:#64748B;font-size:13.5px;margin-bottom:4px;">${formatted}</div>`;
          if (lIdx === 1) return `<div style="color:#0F172A;font-size:14px;font-weight:700;">${formatted}</div>`;
          return `<div style="color:#475569;font-size:13px;">${formatted}</div>`;
        })
        .join('');
      signOffHtml = `<div style="margin:24px 0 4px 0;padding-top:16px;border-top:1px solid #E2E8F0;line-height:1.55;">
          ${signLinesHtml}
        </div>`;
      continue;
    }

    // Salutation line (first paragraph)
    if (idx === 0 && lines.length === 1 && SALUTATION_RE.test(lines[0])) {
      out.push(
        `<p style="margin:0 0 14px 0;font-size:15px;font-weight:700;color:#0F172A;line-height:1.5;">${applySafeInlineFormatting(
          escapeEmailHtml(lines[0])
        )}</p>`
      );
      continue;
    }

    // Standard editorial paragraph
    const formattedLines = lines
      .map((line) => applySafeInlineFormatting(escapeEmailHtml(line)))
      .join('<br/>');
    out.push(
      `<p style="margin:0 0 15px 0;font-size:14.5px;line-height:1.7;color:#334155;">${formattedLines}</p>`
    );
  }

  return { mainHtml: out.join('\n'), signOffHtml };
}

/**
 * Generates executive, cross-client responsive HTML email markup (Gmail, Outlook, Apple Mail, Mobile).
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
  preheaderText?: string;
  issuedDateLabel?: string;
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
    preheaderText,
    issuedDateLabel,
  } = params;

  const accent = /^#[0-9A-Fa-f]{6}$/.test(settings.accentColor || '')
    ? settings.accentColor
    : '#1E3A8A';

  const safeBannerUrl = sanitizePublicEmailUrl(bannerImageUrl);
  const safeCtaUrl = sanitizePublicEmailUrl(ctaUrl);
  const safeCtaLabel = (ctaLabel || '').trim();
  const safeVerifyUrl = sanitizePublicEmailUrl(recipient.verificationUrl);
  const safeLogoUrl = sanitizePublicEmailUrl(
    settings.logoDataUrl || settings.universityLogoDataUrl
  );
  const safeReplyTo = isValidEmailAddress(replyToEmail || '') ? String(replyToEmail).trim() : '';

  const monogram = deriveDepartmentMonogram(settings.departmentName, settings.universityName);
  const badgeCategory = (categoryLabel || subtitle || 'Official Communication').trim();
  const dateStamp =
    issuedDateLabel ||
    new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  const resolvedPreheader =
    (preheaderText || '').trim() ||
    String(bodyText || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 130);

  const fontStack =
    "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
  const serifStack = "Georgia,'Times New Roman',Times,serif";
  const monoStack = "'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace";

  const { mainHtml: bodyHtml, signOffHtml } = formatStructuredEmailSections(bodyText, accent);

  // Institutional emblem cell (uses hosted HTTPS logo if valid, else crisp monogram tile)
  const emblemHtml = safeLogoUrl
    ? `<img src="${escapeEmailHtml(safeLogoUrl)}" alt="${escapeEmailHtml(settings.departmentName)}" width="42" height="42" style="display:block;width:42px;height:42px;border-radius:10px;object-fit:cover;border:1px solid rgba(255,255,255,0.2);background:#FFFFFF;" />`
    : `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="width:42px;height:42px;border-radius:10px;background:${
        layoutStyle === 'executive' ? escapeEmailHtml(accent) : '#0F172A'
      };">
        <tr>
          <td align="center" valign="middle" style="font-family:${fontStack};font-size:15px;font-weight:800;letter-spacing:0.04em;color:#FFFFFF;">
            ${escapeEmailHtml(monogram)}
          </td>
        </tr>
      </table>`;

  // Masthead variations for the 3 visual layouts (responsive mobile stacking)
  let mastheadHtml = '';
  if (layoutStyle === 'editorial') {
    mastheadHtml = `
      <tr>
        <td style="height:4px;background:${escapeEmailHtml(accent)};font-size:0;line-height:0;">&nbsp;</td>
      </tr>
      <tr>
        <td class="email-pad-x" style="padding:24px 32px 20px 32px;background:#FFFFFF;border-bottom:1px solid #E2E8F0;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td width="52" valign="middle" style="padding-right:10px;">${emblemHtml}</td>
              <td valign="middle">
                <div style="font-family:${fontStack};font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.09em;color:#64748B;line-height:1.4;">
                  ${escapeEmailHtml(settings.universityName)}
                </div>
                <div style="font-family:${serifStack};font-size:20px;font-weight:700;color:#0F172A;margin-top:3px;line-height:1.25;">
                  ${escapeEmailHtml(settings.departmentName)}
                </div>
              </td>
            </tr>
          </table>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:14px;border-top:1px solid #F1F5F9;">
            <tr>
              <td style="padding-top:10px;font-family:${fontStack};font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:${escapeEmailHtml(accent)};">
                ${escapeEmailHtml(badgeCategory)}
              </td>
              <td align="right" style="padding-top:10px;font-family:${fontStack};font-size:11px;font-weight:600;color:#94A3B8;white-space:nowrap;">
                ${escapeEmailHtml(dateStamp)}
              </td>
            </tr>
          </table>
        </td>
      </tr>`;
  } else if (layoutStyle === 'minimal') {
    mastheadHtml = `
      <tr>
        <td class="email-pad-x" style="padding:22px 32px 18px 32px;background:#FFFFFF;border-bottom:1px solid #E2E8F0;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td valign="middle">
                <span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${escapeEmailHtml(accent)};margin-right:8px;vertical-align:middle;"></span>
                <span style="font-family:${fontStack};font-size:13.5px;font-weight:700;color:#0F172A;vertical-align:middle;">
                  ${escapeEmailHtml(settings.departmentName)}
                </span>
              </td>
              <td align="right" valign="middle" style="font-family:${fontStack};font-size:11px;font-weight:600;color:#64748B;white-space:nowrap;">
                ${escapeEmailHtml(dateStamp)}
              </td>
            </tr>
          </table>
          <div style="margin-top:10px;font-family:${fontStack};font-size:17px;font-weight:700;color:#0F172A;line-height:1.35;">
            ${escapeEmailHtml(subject || badgeCategory)}
          </div>
          <div style="margin-top:4px;font-family:${fontStack};font-size:11.5px;color:#64748B;">
            ${escapeEmailHtml(settings.universityName)} &middot; ${escapeEmailHtml(badgeCategory)}
          </div>
        </td>
      </tr>`;
  } else {
    // 'executive' (default flagship institutional style)
    mastheadHtml = `
      <tr>
        <td style="height:4px;background:${escapeEmailHtml(accent)};font-size:0;line-height:0;">&nbsp;</td>
      </tr>
      <tr>
        <td class="email-pad-x" style="padding:24px 32px 20px 32px;background:#0F172A;color:#FFFFFF;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td width="52" valign="middle" style="padding-right:10px;">${emblemHtml}</td>
              <td valign="middle">
                <div style="font-family:${fontStack};font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.09em;color:#94A3B8;line-height:1.4;">
                  ${escapeEmailHtml(settings.universityName)}
                </div>
                <div style="font-family:${fontStack};font-size:19px;font-weight:700;color:#FFFFFF;margin-top:3px;line-height:1.25;">
                  ${escapeEmailHtml(settings.departmentName)}
                </div>
              </td>
            </tr>
          </table>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:14px;border-top:1px solid rgba(148,163,184,0.22);">
            <tr>
              <td style="padding-top:10px;font-family:${fontStack};font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#CBD5E1;">
                ${escapeEmailHtml(badgeCategory)}
              </td>
              <td align="right" style="padding-top:10px;font-family:${fontStack};font-size:11px;font-weight:600;color:#94A3B8;white-space:nowrap;">
                ${escapeEmailHtml(dateStamp)}
              </td>
            </tr>
          </table>
        </td>
      </tr>`;
  }

  // Optional Hero Event Banner
  const bannerRow = safeBannerUrl
    ? `<tr>
        <td style="padding:0;background:#F8FAFC;border-bottom:1px solid #E2E8F0;">
          <img src="${escapeEmailHtml(safeBannerUrl)}" alt="${escapeEmailHtml(recipient.formTitle || 'Event banner')}" width="600" style="display:block;width:100%;max-height:300px;object-fit:cover;border:0;" />
        </td>
      </tr>`
    : '';

  // Optional Certificate Award Highlight Block
  const certHighlightHtml = hasCertificateAttachment
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:20px 0;background:#F8FAFC;border:1px solid #CBD5E1;border-radius:12px;">
        <tr>
          <td style="padding:16px 18px;">
            <div style="font-family:${fontStack};font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:${escapeEmailHtml(accent)};">
              Official Digital Certificate Attached
            </div>
            <div style="font-family:${fontStack};font-size:15px;font-weight:700;color:#0F172A;margin-top:4px;">
              Awarded to ${escapeEmailHtml(recipient.name)}
            </div>
            <div style="font-family:${fontStack};font-size:12.5px;color:#475569;margin-top:4px;line-height:1.55;">
              Your print-ready PDF certificate for <strong style="color:#0F172A;">${escapeEmailHtml(recipient.formTitle)}</strong> is attached directly to this email.
            </div>
            ${
              recipient.certificateId
                ? `<div style="margin-top:10px;padding-top:10px;border-top:1px solid #E2E8F0;font-family:${fontStack};font-size:11.5px;color:#64748B;">
                    Certificate ID: <strong style="font-family:${monoStack};color:#0F172A;">${escapeEmailHtml(recipient.certificateId)}</strong>
                  </div>`
                : ''
            }
          </td>
        </tr>
      </table>`
    : '';

  // Optional Event & Registration Summary Card (only populated fields)
  const resolvedVenue = (eventVenue || recipient.form?.venue || '').trim();
  const resolvedDeadline = (eventDeadline || recipient.form?.deadline || '').trim();
  const summaryRows: Array<{ label: string; value: string; mono?: boolean }> = [];
  if (includeSummaryCard) {
    if (recipient.formTitle) {
      summaryRows.push({ label: 'Program / Event', value: recipient.formTitle });
    }
    if (recipient.name) {
      summaryRows.push({ label: 'Participant', value: recipient.name });
    }
    if (recipient.regNo) {
      summaryRows.push({ label: 'Registration ID', value: recipient.regNo, mono: true });
    }
    if (resolvedVenue) {
      summaryRows.push({ label: 'Venue', value: resolvedVenue });
    }
    if (resolvedDeadline) {
      summaryRows.push({ label: 'Date / Deadline', value: resolvedDeadline, mono: true });
    }
    if (recipient.status && recipient.sourceType === 'record') {
      summaryRows.push({ label: 'Registration Status', value: recipient.status });
    }
  }

  const summaryCardHtml =
    includeSummaryCard && summaryRows.length >= 2
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:20px 0;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;border-collapse:separate;">
          <tr>
            <td colspan="2" style="padding:11px 16px;background:#F8FAFC;border-bottom:1px solid #E2E8F0;font-family:${fontStack};font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#475569;border-radius:12px 12px 0 0;">
              Event &amp; Registration Summary
            </td>
          </tr>
          ${summaryRows
            .map((row, rIdx) => {
              const topRule = rIdx > 0 ? 'border-top:1px solid #F1F5F9;' : '';
              return `<tr>
                <td style="padding:10px 16px;${topRule}width:40%;font-family:${fontStack};font-size:12px;font-weight:600;color:#64748B;vertical-align:top;">
                  ${escapeEmailHtml(row.label)}
                </td>
                <td style="padding:10px 16px;${topRule}font-family:${row.mono ? monoStack : fontStack};font-size:13px;font-weight:600;color:#0F172A;vertical-align:top;">
                  ${escapeEmailHtml(row.value)}
                </td>
              </tr>`;
            })
            .join('')}
        </table>`
      : '';

  // Bulletproof Primary CTA Button + Subtle Fallback Link
  const ctaBlockHtml =
    safeCtaUrl && safeCtaLabel
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 8px 0;">
          <tr>
            <td align="left">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="center" style="border-radius:9px;background:${escapeEmailHtml(accent)};">
                    <a href="${escapeEmailHtml(safeCtaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;font-family:${fontStack};font-size:13.5px;font-weight:700;color:#FFFFFF;text-decoration:none;letter-spacing:0.01em;">
                      ${escapeEmailHtml(safeCtaLabel)}
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding-top:10px;font-family:${fontStack};font-size:11.5px;color:#64748B;line-height:1.5;word-break:break-all;">
              Direct link: <a href="${escapeEmailHtml(safeCtaUrl)}" target="_blank" rel="noopener noreferrer" style="color:${escapeEmailHtml(accent)};text-decoration:underline;">${escapeEmailHtml(safeCtaUrl)}</a>
            </td>
          </tr>
        </table>`
      : '';

  // Official Verification Credentials Card
  const verificationCardHtml =
    includeVerificationBox && (recipient.verificationCode || recipient.certificateId)
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 4px 0;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;">
          <tr>
            <td style="padding:16px 18px;">
              <div style="font-family:${fontStack};font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#475569;margin-bottom:10px;">
                Official Verification Credentials
              </div>
              ${
                recipient.verificationCode
                  ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom:10px;background:#FFFFFF;border:1px solid #CBD5E1;border-radius:8px;">
                      <tr>
                        <td style="padding:10px 14px;">
                          <div style="font-family:${fontStack};font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:#64748B;">
                            Verification Code
                          </div>
                          <div style="font-family:${monoStack};font-size:15px;font-weight:700;letter-spacing:0.05em;color:#0F172A;margin-top:2px;word-break:break-all;">
                            ${escapeEmailHtml(recipient.verificationCode)}
                          </div>
                        </td>
                        ${
                          hasVerificationBadgeAttachment
                            ? `<td align="right" valign="middle" style="padding:10px 14px;font-family:${fontStack};font-size:11px;font-weight:600;color:${escapeEmailHtml(accent)};white-space:nowrap;">
                                QR Badge Attached
                              </td>`
                            : ''
                        }
                      </tr>
                    </table>`
                  : ''
              }
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-family:${fontStack};font-size:12px;color:#475569;line-height:1.6;">
                ${
                  recipient.regNo
                    ? `<tr><td style="padding:2px 0;">Registration / Roll No: <strong style="font-family:${monoStack};color:#0F172A;">${escapeEmailHtml(recipient.regNo)}</strong></td></tr>`
                    : ''
                }
                ${
                  recipient.certificateId
                    ? `<tr><td style="padding:2px 0;">Certificate Reference: <strong style="font-family:${monoStack};color:#0F172A;">${escapeEmailHtml(recipient.certificateId)}</strong></td></tr>`
                    : ''
                }
                ${
                  safeVerifyUrl
                    ? `<tr><td style="padding:4px 0 0 0;word-break:break-all;">Online Verification: <a href="${escapeEmailHtml(safeVerifyUrl)}" target="_blank" rel="noopener noreferrer" style="color:${escapeEmailHtml(accent)};text-decoration:underline;">${escapeEmailHtml(safeVerifyUrl)}</a></td></tr>`
                    : ''
                }
              </table>
            </td>
          </tr>
        </table>`
      : '';

  // Clean Attachment Manifest Strip (when files are attached)
  const cleanAttachments = attachmentNames.map((n) => n.trim()).filter(Boolean);
  const attachmentStripHtml =
    cleanAttachments.length > 0
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:18px 0 0 0;border-top:1px solid #E2E8F0;">
          <tr>
            <td style="padding-top:14px;font-family:${fontStack};font-size:12px;color:#475569;line-height:1.6;">
              <strong style="color:#0F172A;">Included Attachments:</strong>
              ${cleanAttachments.map((name) => `<span style="font-family:${monoStack};font-size:11.5px;color:#334155;">${escapeEmailHtml(name)}</span>`).join(' &middot; ')}
            </td>
          </tr>
        </table>`
      : '';

  const outerBg = layoutStyle === 'executive' ? '#F1F5F9' : '#F8FAFC';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1.0" />
    <meta http-equiv="X-UA-Compatible" content="IE=edge" />
    <title>${escapeEmailHtml(subject || settings.departmentName)}</title>
    <style>
      @media only screen and (max-width: 520px) {
        .email-outer-pad { padding: 12px 8px !important; }
        .email-pad-x { padding-left: 20px !important; padding-right: 20px !important; }
        .email-body-pad { padding: 22px 20px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background:${outerBg};font-family:${fontStack};color:#0F172A;-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
      ${escapeEmailHtml(resolvedPreheader)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="email-outer-pad" style="background:${outerBg};padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:14px;overflow:hidden;">
            ${mastheadHtml}
            ${bannerRow}
            <tr>
              <td class="email-body-pad" style="padding:28px 32px 26px 32px;">
                ${bodyHtml}
                ${certHighlightHtml}
                ${summaryCardHtml}
                ${ctaBlockHtml}
                ${verificationCardHtml}
                ${signOffHtml}
                ${attachmentStripHtml}
              </td>
            </tr>
            <tr>
              <td class="email-pad-x" style="padding:18px 32px;background:#F8FAFC;border-top:1px solid #E2E8F0;font-family:${fontStack};font-size:11.5px;line-height:1.6;color:#64748B;">
                <div style="font-weight:700;color:#334155;">
                  ${escapeEmailHtml(settings.departmentName)} &middot; ${escapeEmailHtml(settings.universityName)}
                </div>
                ${
                  settings.address?.trim()
                    ? `<div style="margin-top:2px;color:#64748B;">${escapeEmailHtml(settings.address.trim())}</div>`
                    : ''
                }
                ${
                  safeReplyTo
                    ? `<div style="margin-top:4px;">Need help? Reply directly to <a href="mailto:${escapeEmailHtml(safeReplyTo)}" style="color:${escapeEmailHtml(accent)};text-decoration:none;font-weight:600;">${escapeEmailHtml(safeReplyTo)}</a></div>`
                    : ''
                }
                <div style="margin-top:4px;font-size:11px;color:#94A3B8;">
                  Official institutional communication issued via the ${escapeEmailHtml(settings.departmentName)} Portal.
                </div>
              </td>
            </tr>
          </table>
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

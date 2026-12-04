/**
 * Email Deliverability, Plain-Text Parity, Typo Detection, Retry Classification,
 * and Provider Delivery Event Normalization helpers.
 * Pure, side-effect-free TypeScript so every rule can be verified via node:test.
 */

import type { DeptSettings } from '../types';
import type { EmailRecipientCandidate } from './brevoEmailEngine';
import { isValidEmailAddress, sanitizePublicEmailUrl } from './brevoEmailEngine';

export type DeliverabilitySeverity = 'pass' | 'advisory' | 'warning';

export type DeliverabilityFixAction = 'align_reply_to' | 'clean_subject';

export interface DeliverabilityCheckItem {
  id: 'domain_alignment' | 'plain_text' | 'subject_hygiene' | 'recipient_health' | 'pacing_attachments';
  label: string;
  severity: DeliverabilitySeverity;
  detail: string;
  fixAction?: DeliverabilityFixAction;
  fixLabel?: string;
}

export interface SuspectedEmailTypo {
  recipientId: string;
  name: string;
  email: string;
  suggestedEmail: string;
  reason: string;
}

export interface DeliverabilityAuditResult {
  checks: DeliverabilityCheckItem[];
  suspectedTypos: SuspectedEmailTypo[];
  warningCount: number;
  advisoryCount: number;
  passCount: number;
  senderDomain: string;
  replyToDomain: string;
  isSenderDomainAuthenticated: boolean;
}

export type NormalizedDeliveryEventType =
  | 'delivered'
  | 'opened'
  | 'clicked'
  | 'deferred'
  | 'softBounce'
  | 'hardBounce'
  | 'blocked'
  | 'spam'
  | 'invalid'
  | 'unsubscribed'
  | 'request'
  | 'other';

export interface DeliveryEventRecord {
  id: string;
  date: string;
  email: string;
  event: NormalizedDeliveryEventType;
  label: string;
  category: 'delivered' | 'engagement' | 'deferred' | 'bounced' | 'blocked_spam' | 'other';
  from: string;
  subject: string;
  reason: string;
  messageId: string;
  tag: string;
}

export interface DeliveryEventSummary {
  total: number;
  delivered: number;
  opened: number;
  deferred: number;
  bounced: number;
  blockedOrSpam: number;
  uniqueRecipients: number;
}

const COMMON_DOMAIN_TYPOS: Record<string, string> = {
  'gamil.com': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gnail.com': 'gmail.com',
  'gmaill.com': 'gmail.com',
  'gmail.con': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.cm': 'gmail.com',
  'gmail.om': 'gmail.com',
  'gmail.comm': 'gmail.com',
  'gmail.cmo': 'gmail.com',
  'gamil.con': 'gmail.com',
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'yahoo.con': 'yahoo.com',
  'yhoo.com': 'yahoo.com',
  'hotmial.com': 'hotmail.com',
  'hotmal.com': 'hotmail.com',
  'hotmai.com': 'hotmail.com',
  'hotmail.con': 'hotmail.com',
  'outlok.com': 'outlook.com',
  'outllok.com': 'outlook.com',
  'outlook.con': 'outlook.com',
  'icloud.con': 'icloud.com',
  'icoud.com': 'icloud.com',
  'uetmardan.edu.p': 'uetmardan.edu.pk',
  'uetmardan.ed.pk': 'uetmardan.edu.pk',
  'uetmardn.edu.pk': 'uetmardan.edu.pk',
  'uetmardan.edu.kp': 'uetmardan.edu.pk',
};

const FREE_MAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'icloud.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
]);

const SPAM_TRIGGER_PHRASES_RE =
  /\b(act now|click here now|free money|100%\s*free|winner|claim your prize|urgent\s*action\s*required|guaranteed\s*winner|no\s*obligation)\b/i;

/**
 * Extracts the lowercase domain part of an email address.
 */
export function extractEmailDomain(email?: string): string {
  const clean = String(email || '').trim().toLowerCase();
  const atIdx = clean.lastIndexOf('@');
  if (atIdx < 1 || atIdx === clean.length - 1) return '';
  return clean.slice(atIdx + 1);
}

/**
 * Checks a participant email address for common domain typos (e.g. gamil.com, gmail.con, uetmardn.edu.pk)
 * that cause silent bounces or non-delivery.
 */
export function detectEmailTypoSuggestion(email: string): {
  isSuspectedTypo: boolean;
  suggestedEmail?: string;
  reason?: string;
} {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || !clean.includes('@')) return { isSuspectedTypo: false };
  const [local, domain] = clean.split('@');
  if (!local || !domain) return { isSuspectedTypo: false };

  const fixedDomain = COMMON_DOMAIN_TYPOS[domain];
  if (fixedDomain) {
    return {
      isSuspectedTypo: true,
      suggestedEmail: `${local}@${fixedDomain}`,
      reason: `Domain "${domain}" looks like a typo for "${fixedDomain}".`,
    };
  }
  if (domain.endsWith('.con') && !domain.endsWith('.gov.con')) {
    const corrected = `${domain.slice(0, -4)}.com`;
    return {
      isSuspectedTypo: true,
      suggestedEmail: `${local}@${corrected}`,
      reason: `Domain ends with ".con" instead of ".com".`,
    };
  }
  if (domain.includes('..') || domain.endsWith('.')) {
    const corrected = domain.replace(/\.{2,}/g, '.').replace(/\.+$/, '');
    return {
      isSuspectedTypo: true,
      suggestedEmail: `${local}@${corrected}`,
      reason: 'Domain contains extra or trailing dots.',
    };
  }
  return { isSuspectedTypo: false };
}

/**
 * Cleans subject-line spam triggers: removes machine [REF:...] codes,
 * trims excessive exclamation/question marks, and softens ALL-CAPS shouting.
 */
export function cleanSpammySubject(subject: string): string {
  let clean = String(subject || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s*\[REF:[a-zA-Z0-9_-]{1,128}\]\s*/gi, ' ')
    .replace(/!{2,}/g, '!')
    .replace(/\?{2,}/g, '?')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([!?.,;:])/g, '$1')
    .trim();

  const letters = clean.replace(/[^A-Za-z]/g, '');
  const upperLetters = clean.replace(/[^A-Z]/g, '');
  if (letters.length >= 10 && upperLetters.length / letters.length > 0.65) {
    clean = clean
      .toLowerCase()
      .replace(/(^|[\s—–:-]+)([a-z])/g, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`)
      .replace(/\b(Uet|Cs|It|Qr|Pdf|Id|Ai|Ml|Bs|Ms|Phd)\b/g, (m) => m.toUpperCase());
  }

  return clean.slice(0, 140);
}

/**
 * Builds a complete, structured text/plain alternative matching our branded HTML email.
 * Sending matching multipart/alternative HTML + plain-text avoids MIME_HTML_ONLY spam penalties.
 */
export function buildPlainTextEmailBody(params: {
  subject: string;
  bodyText: string;
  settings: Pick<DeptSettings, 'universityName' | 'departmentName' | 'address'>;
  recipient: Pick<
    EmailRecipientCandidate,
    'name' | 'regNo' | 'formTitle' | 'status' | 'certificateId' | 'verificationCode' | 'verificationUrl' | 'sourceType'
  >;
  ctaLabel?: string;
  ctaUrl?: string;
  includeVerificationBox?: boolean;
  includeSummaryCard?: boolean;
  eventVenue?: string;
  eventDeadline?: string;
  attachmentNames?: string[];
  replyToEmail?: string;
  queryPhone?: string;
  queryWhatsApp?: string;
  queryPortalUrl?: string;
  formReferenceId?: string;
}): string {
  const lines: string[] = [];
  const uni = String(params.settings.universityName || '').trim();
  const dept = String(params.settings.departmentName || '').trim();
  if (uni && dept) {
    lines.push(`${uni} — ${dept}`);
  } else if (dept || uni) {
    lines.push(dept || uni);
  }
  lines.push('------------------------------------------------------------');
  lines.push('');

  const cleanedBody = String(params.bodyText || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .trim();

  const hasGreeting = /^(dear|hello|hi|assalam|greetings|respected)\b/i.test(cleanedBody);
  if (!hasGreeting && params.recipient.name) {
    lines.push(`Dear ${params.recipient.name},`);
    lines.push('');
  }
  if (cleanedBody) {
    lines.push(cleanedBody);
    lines.push('');
  }

  const showDetails = Boolean(
    params.includeSummaryCard ||
      (params.includeVerificationBox && (params.recipient.verificationCode || params.recipient.certificateId))
  );
  if (showDetails) {
    lines.push('Event & Registration Details:');
    if (params.recipient.formTitle) lines.push(`- Event: ${params.recipient.formTitle}`);
    if (params.recipient.name) lines.push(`- Participant: ${params.recipient.name}`);
    if (params.recipient.regNo) lines.push(`- Reg. No: ${params.recipient.regNo}`);
    if (params.includeVerificationBox && params.recipient.verificationCode) {
      lines.push(`- Verification Code: ${params.recipient.verificationCode}`);
    }
    if (params.recipient.certificateId && params.includeVerificationBox) {
      lines.push(`- Certificate ID: ${params.recipient.certificateId}`);
    }
    if (params.eventVenue?.trim()) lines.push(`- Venue: ${params.eventVenue.trim()}`);
    if (params.eventDeadline?.trim()) lines.push(`- Date / Deadline: ${params.eventDeadline.trim()}`);
    lines.push('');
  }

  const safeCta = sanitizePublicEmailUrl(params.ctaUrl);
  const safeVerify = sanitizePublicEmailUrl(params.recipient.verificationUrl);
  const primaryUrl = safeCta || (params.includeVerificationBox ? safeVerify : '');
  const primaryLabel = (params.ctaLabel || '').trim() || (primaryUrl === safeVerify ? 'Verify Online' : 'Open Link');
  if (primaryUrl) {
    lines.push(`${primaryLabel}: ${primaryUrl}`);
    lines.push('');
  }

  const cleanAttachments = (params.attachmentNames || []).map((a) => a.trim()).filter(Boolean);
  if (cleanAttachments.length > 0) {
    lines.push(`Attached files: ${cleanAttachments.join(', ')}`);
    lines.push('');
  }

  lines.push('------------------------------------------------------------');
  if (uni || dept) lines.push([uni, dept].filter(Boolean).join(' · '));
  if (params.settings.address?.trim()) lines.push(params.settings.address.trim());

  const contactBits: string[] = [];
  if (params.replyToEmail && isValidEmailAddress(params.replyToEmail)) {
    contactBits.push(`Email: ${params.replyToEmail.trim()}`);
  }
  if (params.queryPhone?.trim()) {
    contactBits.push(`Phone: ${params.queryPhone.trim()}`);
  }
  if (params.queryWhatsApp?.trim()) {
    contactBits.push(`WhatsApp: ${params.queryWhatsApp.trim()}`);
  }
  if (contactBits.length > 0) {
    lines.push(`Queries: ${contactBits.join(' | ')}`);
  }
  const safeQueryPortal = sanitizePublicEmailUrl(params.queryPortalUrl);
  if (safeQueryPortal) {
    lines.push(`Submit Query Online: ${safeQueryPortal}`);
  }
  if (params.formReferenceId?.trim()) {
    lines.push(`Reference: ${params.formReferenceId.trim()}`);
  }
  lines.push('Tip: Add this sender to your Contacts so future department notices land in your Primary inbox.');

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 90_000);
}

/**
 * Fallback HTML-to-plain-text converter for server safety when textContent is omitted.
 */
export function derivePlainTextFromHtml(html: string, maxLen = 90_000): string {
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

/**
 * Classifies whether a failed email dispatch error is transient (worth retrying with backoff)
 * vs. permanent (do not waste retries).
 */
export function isRetryableDeliveryError(statusOrError: number | string | undefined): boolean {
  if (typeof statusOrError === 'number') {
    return statusOrError === 408 || statusOrError === 429 || statusOrError === 500 || statusOrError === 502 || statusOrError === 503 || statusOrError === 504;
  }
  const msg = String(statusOrError || '').toLowerCase();
  if (!msg) return false;
  // Permanent rejections must NEVER be retried
  if (
    msg.includes('not yet activated') ||
    msg.includes('502 5.7.0') ||
    msg.includes('525 5.7.1') ||
    msg.includes('unauthorized ip') ||
    msg.includes('unrecognised ip') ||
    msg.includes('unrecognized ip') ||
    msg.includes('535') ||
    msg.includes('invalid login') ||
    msg.includes('413') ||
    msg.includes('exceeds the 4.5 mb') ||
    msg.includes('invalid recipient') ||
    msg.includes('invalid email') ||
    msg.includes('hard bounce') ||
    msg.includes('unauthorized') ||
    msg.includes('http 400') ||
    msg.includes('http 401') ||
    msg.includes('http 403')
  ) {
    return false;
  }
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('502') ||
    msg.includes('408') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('econnection') ||
    msg.includes('esocket') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('try again later') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('network error') ||
    msg.includes('failed to fetch') ||
    /\b4(21|50|51|52)\b/.test(msg)
  );
}

/**
 * Runs a transparent, actionable Pre-Send Deliverability & Domain Alignment Audit
 * specifically tuned for senders operating without custom DNS (SPF/DKIM) access.
 */
export function auditEmailDeliverability(params: {
  senderEmail?: string;
  replyToEmail?: string;
  authenticatedDomains?: ReadonlyArray<string>;
  subject: string;
  bodyText: string;
  ctaUrl?: string;
  recipients: ReadonlyArray<Pick<EmailRecipientCandidate, 'id' | 'name' | 'email'>>;
  skippedNoEmail?: number;
  skippedDuplicateEmail?: number;
  hasSharedAttachment?: boolean;
  sharedAttachmentBytes?: number;
  hasCertificatePdf?: boolean;
  hasVerificationBadge?: boolean;
}): DeliverabilityAuditResult {
  const checks: DeliverabilityCheckItem[] = [];
  const senderDomain = extractEmailDomain(params.senderEmail);
  const replyToDomain = extractEmailDomain(params.replyToEmail);
  const authSet = new Set(
    (params.authenticatedDomains || []).map((d) => String(d || '').trim().toLowerCase()).filter(Boolean)
  );
  const isSenderDomainAuthenticated = Boolean(senderDomain && authSet.has(senderDomain));

  // 1. Sender & Reply-To Domain Alignment
  if (!senderDomain) {
    checks.push({
      id: 'domain_alignment',
      label: 'Sender Identity',
      severity: 'warning',
      detail: 'No verified sender email is selected yet.',
    });
  } else if (isSenderDomainAuthenticated) {
    checks.push({
      id: 'domain_alignment',
      label: 'Domain Alignment',
      severity: 'pass',
      detail: `Sending from DKIM-authenticated domain @${senderDomain}.`,
    });
  } else if (replyToDomain && replyToDomain !== senderDomain) {
    checks.push({
      id: 'domain_alignment',
      label: 'Sender & Reply-To Mismatch',
      severity: 'warning',
      detail: `Sending from @${senderDomain} while Reply-To points to @${replyToDomain} without DKIM. Gmail frequently flags mismatched domains as Spam.`,
      fixAction: 'align_reply_to',
      fixLabel: 'Match Reply-To to Sender',
    });
  } else if (FREE_MAIL_DOMAINS.has(senderDomain)) {
    checks.push({
      id: 'domain_alignment',
      label: 'Header Alignment (No-DNS Mode)',
      severity: 'advisory',
      detail: `From and Reply-To are aligned on @${senderDomain}. Without custom domain DKIM, keep subjects plain and ask students to save your address in Contacts.`,
    });
  } else {
    checks.push({
      id: 'domain_alignment',
      label: 'Header Alignment',
      severity: 'pass',
      detail: `From and Reply-To are aligned on @${senderDomain}.`,
    });
  }

  // 2. Multipart Plain-Text Parity
  checks.push({
    id: 'plain_text',
    label: 'HTML + Plain-Text Multipart',
    severity: 'pass',
    detail: 'Every single and batch email includes a matching plain-text body to avoid HTML-only spam filters.',
  });

  // 3. Subject & Link Hygiene
  const sub = String(params.subject || '').trim();
  const hasRefTagInSubject = /\[REF:[^\]]+\]/i.test(sub);
  const hasExcessivePunct = /[!?]{2,}/.test(sub);
  const letters = sub.replace(/[^A-Za-z]/g, '');
  const upperLetters = sub.replace(/[^A-Z]/g, '');
  const isShoutingCaps = letters.length >= 10 && upperLetters.length / letters.length > 0.65;
  const hasSpamPhrases = SPAM_TRIGGER_PHRASES_RE.test(`${sub}\n${params.bodyText || ''}`);
  const bodyUrls = (params.bodyText || '').match(/https?:\/\/[^\s<>"')]+/gi) || [];
  const totalLinkCount = new Set(
    [...bodyUrls, ...(params.ctaUrl?.trim() ? [params.ctaUrl.trim()] : [])].map((u) => u.toLowerCase())
  ).size;

  const subjectIssues: string[] = [];
  if (!sub) subjectIssues.push('Subject line is empty');
  if (hasRefTagInSubject) subjectIssues.push('machine [REF:...] tag in subject');
  if (isShoutingCaps) subjectIssues.push('mostly ALL-CAPS letters');
  if (hasExcessivePunct) subjectIssues.push('repeated punctuation (!!/??)');
  if (hasSpamPhrases) subjectIssues.push('promotional spam-trigger phrase');

  if (subjectIssues.length > 0) {
    checks.push({
      id: 'subject_hygiene',
      label: 'Subject & Content Hygiene',
      severity: 'warning',
      detail: `Spam risk detected: ${subjectIssues.join(', ')}. Clean subjects reach Gmail Primary much more reliably.`,
      fixAction: sub ? 'clean_subject' : undefined,
      fixLabel: sub ? 'Clean Subject' : undefined,
    });
  } else if (totalLinkCount > 4) {
    checks.push({
      id: 'subject_hygiene',
      label: 'Link Density',
      severity: 'advisory',
      detail: `${totalLinkCount} links detected in this email. Keep broadcasts to 1–3 clear links for better inbox placement.`,
    });
  } else {
    checks.push({
      id: 'subject_hygiene',
      label: 'Subject & Content Hygiene',
      severity: 'pass',
      detail: 'Clean human-readable subject line with form reference kept discreetly in the footer.',
    });
  }

  // 4. Recipient List Health (Typos, Missing, Duplicates)
  const suspectedTypos: SuspectedEmailTypo[] = [];
  for (const r of params.recipients) {
    const check = detectEmailTypoSuggestion(r.email);
    if (check.isSuspectedTypo && check.suggestedEmail) {
      suspectedTypos.push({
        recipientId: r.id,
        name: r.name,
        email: r.email,
        suggestedEmail: check.suggestedEmail,
        reason: check.reason || 'Suspected email domain typo.',
      });
    }
  }

  const skippedMissing = params.skippedNoEmail || 0;
  const skippedDupes = params.skippedDuplicateEmail || 0;
  if (suspectedTypos.length > 0) {
    const sample = suspectedTypos[0];
    checks.push({
      id: 'recipient_health',
      label: 'Recipient Email Check',
      severity: 'warning',
      detail: `${suspectedTypos.length} address${suspectedTypos.length === 1 ? '' : 'es'} may bounce (${sample.email} → ${sample.suggestedEmail}). Fix typos in Records to prevent silent drops.`,
    });
  } else if (skippedMissing > 0 || skippedDupes > 0) {
    const parts: string[] = [];
    if (skippedMissing > 0) parts.push(`${skippedMissing} missing/invalid email`);
    if (skippedDupes > 0) parts.push(`${skippedDupes} duplicate email skipped`);
    checks.push({
      id: 'recipient_health',
      label: 'Recipient List Audit',
      severity: 'advisory',
      detail: `${params.recipients.length} valid recipient${params.recipients.length === 1 ? '' : 's'} queued (${parts.join(' · ')}).`,
    });
  } else {
    checks.push({
      id: 'recipient_health',
      label: 'Recipient List Audit',
      severity: 'pass',
      detail: `${params.recipients.length} valid unique recipient${params.recipients.length === 1 ? '' : 's'} with no suspected typos.`,
    });
  }

  // 5. Pacing & Attachment Size Guard
  const hasHeavyCombo = Boolean(
    params.hasSharedAttachment &&
      (params.sharedAttachmentBytes || 0) > 1_800_000 &&
      (params.hasCertificatePdf || params.hasVerificationBadge)
  );
  if (hasHeavyCombo) {
    checks.push({
      id: 'pacing_attachments',
      label: 'Pacing & Attachment Limit',
      severity: 'advisory',
      detail: 'Large shared attachment combined with personalized PDFs/badges may slow dispatch or approach the 4.5 MB limit.',
    });
  } else {
    const modeNote =
      params.hasCertificatePdf || params.hasVerificationBadge
        ? 'Paced 1-by-1 delivery with automatic retry (up to 2 retries on rate limits or timeouts).'
        : 'Small-batch paced dispatch (8 recipients/chunk) with automatic retry on transient drops.';
    checks.push({
      id: 'pacing_attachments',
      label: 'Paced Delivery & Auto-Retry',
      severity: 'pass',
      detail: modeNote,
    });
  }

  let warningCount = 0;
  let advisoryCount = 0;
  let passCount = 0;
  for (const c of checks) {
    if (c.severity === 'warning') warningCount += 1;
    else if (c.severity === 'advisory') advisoryCount += 1;
    else passCount += 1;
  }

  return {
    checks,
    suspectedTypos,
    warningCount,
    advisoryCount,
    passCount,
    senderDomain,
    replyToDomain,
    isSenderDomainAuthenticated,
  };
}

/**
 * Normalizes a raw provider transactional event into a clean, vendor-neutral DeliveryEventRecord.
 */
export function normalizeDeliveryEvent(
  raw: Record<string, unknown>,
  index = 0
): DeliveryEventRecord {
  const rawEvent = String(raw.event || '').trim();
  const lower = rawEvent.toLowerCase();

  let event: NormalizedDeliveryEventType = 'other';
  let label = rawEvent || 'Event';
  let category: DeliveryEventRecord['category'] = 'other';

  if (lower === 'delivered') {
    event = 'delivered';
    label = 'Delivered';
    category = 'delivered';
  } else if (lower === 'opened' || lower === 'open' || lower === 'loadedbyproxy') {
    event = 'opened';
    label = 'Opened';
    category = 'engagement';
  } else if (lower === 'click' || lower === 'clicks') {
    event = 'clicked';
    label = 'Link Clicked';
    category = 'engagement';
  } else if (lower === 'deferred') {
    event = 'deferred';
    label = 'Deferred';
    category = 'deferred';
  } else if (lower === 'softbounces' || lower === 'softbounce' || lower === 'soft_bounce') {
    event = 'softBounce';
    label = 'Soft Bounce';
    category = 'bounced';
  } else if (lower === 'hardbounces' || lower === 'hardbounce' || lower === 'hard_bounce') {
    event = 'hardBounce';
    label = 'Hard Bounce';
    category = 'bounced';
  } else if (lower === 'invalid' || lower === 'error') {
    event = 'invalid';
    label = 'Invalid Email';
    category = 'bounced';
  } else if (lower === 'blocked' || lower === 'block') {
    event = 'blocked';
    label = 'Blocked';
    category = 'blocked_spam';
  } else if (lower === 'spam') {
    event = 'spam';
    label = 'Marked Spam';
    category = 'blocked_spam';
  } else if (lower === 'unsubscribed') {
    event = 'unsubscribed';
    label = 'Unsubscribed';
    category = 'blocked_spam';
  } else if (lower === 'requests' || lower === 'request') {
    event = 'request';
    label = 'Queued';
    category = 'other';
  }

  const email = String(raw.email || '').trim().toLowerCase();
  const date = String(raw.date || '').trim();
  const messageId = String(raw.messageId || '').trim();
  const rawReason = String(raw.reason || '').trim();

  let reason = rawReason;
  if (!reason) {
    if (event === 'hardBounce') reason = 'Mailbox does not exist or permanently rejected the message.';
    else if (event === 'softBounce') reason = 'Recipient mailbox was full or temporarily unavailable.';
    else if (event === 'blocked') reason = 'Blocked by provider policy or previous bounce suppression.';
    else if (event === 'spam') reason = 'Recipient or mail provider marked the message as spam.';
    else if (event === 'deferred') reason = 'Recipient mail server temporarily delayed acceptance (retried automatically).';
  }

  return {
    id: `${messageId || 'evt'}-${event}-${email}-${date}-${index}`,
    date,
    email,
    event,
    label,
    category,
    from: String(raw.from || '').trim().toLowerCase(),
    subject: String(raw.subject || '').trim(),
    reason,
    messageId,
    tag: String(raw.tag || '').trim(),
  };
}

/**
 * Summarizes normalized transactional delivery events for tabular KPI display.
 */
export function summarizeDeliveryEvents(
  events: ReadonlyArray<DeliveryEventRecord>
): DeliveryEventSummary {
  let delivered = 0;
  let opened = 0;
  let deferred = 0;
  let bounced = 0;
  let blockedOrSpam = 0;
  const recipients = new Set<string>();

  for (const ev of events) {
    if (ev.email) recipients.add(ev.email);
    if (ev.category === 'delivered') delivered += 1;
    else if (ev.event === 'opened') opened += 1;
    else if (ev.category === 'deferred') deferred += 1;
    else if (ev.category === 'bounced') bounced += 1;
    else if (ev.category === 'blocked_spam') blockedOrSpam += 1;
  }

  return {
    total: events.length,
    delivered,
    opened,
    deferred,
    bounced,
    blockedOrSpam,
    uniqueRecipients: recipients.size,
  };
}

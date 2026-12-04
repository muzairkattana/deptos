/**
 * Per-Form Email History & Student Queries Inbox pure helpers.
 * Handles form reference tags, inbound email matching, safe plain-text sanitization,
 * public query portal URLs, and optional Gmail auto-forwarder script generation.
 */

import type { DeptForm, FormRecord } from '../types';
import { extractRecordEmail } from './deptLogic';
import { isValidEmailAddress } from './brevoEmailEngine';

export type FormEmailDirection = 'inbound' | 'outbound';
export type FormEmailStatus = 'open' | 'replied' | 'resolved' | 'sent' | 'failed';
export type FormEmailSource = 'email-hub' | 'query-portal' | 'email-webhook' | 'manual-log';

export interface FormEmailReply {
  id: string;
  direction: FormEmailDirection;
  senderName: string;
  senderEmail: string;
  text: string;
  sentAt: string;
  messageId?: string;
}

export interface FormEmailThread {
  id: string;
  formId: string;
  formTitle: string;
  workspaceId?: string;
  direction: FormEmailDirection;
  source: FormEmailSource;
  status: FormEmailStatus;
  senderName: string;
  senderEmail: string;
  senderPhone?: string;
  recipientName?: string;
  recipientEmail: string;
  subject: string;
  bodyText: string;
  recipientCount?: number;
  messageId?: string;
  replies: FormEmailReply[];
  createdAt: string;
  updatedAt: string;
}

const SAFE_FORM_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

/**
 * Formats a compact, unobtrusive form reference tag for email subjects/headers
 * so student replies can be automatically matched back to the exact form.
 */
export function buildFormReferenceTag(formId?: string): string {
  const clean = String(formId || '').trim();
  if (!SAFE_FORM_ID_RE.test(clean)) return '';
  return `[REF:${clean}]`;
}

/**
 * Appends [REF:formId] to a subject line if not already present (preserving clean length).
 */
export function appendFormReferenceToSubject(subject: string, formId?: string): string {
  const cleanSub = String(subject || '').replace(/[\r\n]+/g, ' ').trim();
  const tag = buildFormReferenceTag(formId);
  if (!tag) return cleanSub;
  if (cleanSub.toLowerCase().includes(tag.toLowerCase())) return cleanSub;
  return `${cleanSub} ${tag}`.slice(0, 220);
}

/**
 * Extracts a safe plain-text version of an inbound email or student query,
 * stripping HTML tags, scripts, styles, and excessive whitespace.
 */
export function sanitizeInboundEmailText(raw: string, maxLen = 6000): string {
  const stripped = String(raw || '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return stripped.slice(0, maxLen);
}

/**
 * Automatically matches an incoming email query to the right Form using:
 *  1) Explicit [REF:<formId>] tag in subject or body
 *  2) Exact/partial form title mention in subject
 *  3) Sender email matching a participant registered in a form
 */
export function matchInboundEmailToForm(params: {
  explicitFormId?: string;
  subject: string;
  bodyText: string;
  senderEmail: string;
  forms: ReadonlyArray<DeptForm>;
  records?: ReadonlyArray<FormRecord>;
}): DeptForm | null {
  const { explicitFormId, subject, bodyText, senderEmail, forms, records = [] } = params;
  if (forms.length === 0) return null;

  // 1. Explicit formId
  if (explicitFormId) {
    const exact = forms.find((f) => f.id === explicitFormId.trim());
    if (exact) return exact;
  }

  // 2. [REF:<formId>] tag OR clean footer "Reference: <formId>" anywhere in subject or body
  const combined = `${subject || ''}\n${bodyText || ''}`;
  const refMatch =
    combined.match(/\[REF:([a-zA-Z0-9_-]{1,128})\]/i) ||
    combined.match(/(?:^|\n|\s)(?:Form\s+Ref|Reference):\s*([a-zA-Z0-9_-]{1,128})(?:\b|$)/i);
  if (refMatch?.[1]) {
    const byTag = forms.find((f) => f.id.toLowerCase() === refMatch[1].toLowerCase());
    if (byTag) return byTag;
  }

  // 3. Form title match in subject (longest title first to avoid false prefix matches)
  const lowerSubject = String(subject || '').toLowerCase();
  if (lowerSubject) {
    const sortedForms = [...forms].sort((a, b) => b.title.length - a.title.length);
    for (const f of sortedForms) {
      const title = f.title.trim().toLowerCase();
      if (title.length >= 4 && lowerSubject.includes(title)) {
        return f;
      }
    }
  }

  // 4. Match sender email against registered form records (most recent submission wins)
  const normSender = String(senderEmail || '').trim().toLowerCase();
  if (isValidEmailAddress(normSender) && records.length > 0) {
    const matchingRecords = records
      .filter((r) => extractRecordEmail(r).toLowerCase() === normSender)
      .sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
    for (const rec of matchingRecords) {
      const matchedForm = forms.find((f) => f.id === rec.formId);
      if (matchedForm) return matchedForm;
    }
  }

  return null;
}

/**
 * Builds the public clickable "Submit Query Online" URL for a specific form,
 * optionally pre-filling the student's name and email from the outbound email.
 */
export function buildFormQueryPortalUrl(params: {
  formId: string;
  origin?: string;
  orgId?: string;
  studentName?: string;
  studentEmail?: string;
}): string {
  const cleanFormId = String(params.formId || '').trim();
  if (!SAFE_FORM_ID_RE.test(cleanFormId)) return '';
  const baseOrigin = String(params.origin || '').trim().replace(/\/+$/, '');
  if (!baseOrigin || !/^https?:\/\//i.test(baseOrigin)) return '';
  const query = new URLSearchParams();
  query.set('query', cleanFormId);
  if (params.orgId && SAFE_FORM_ID_RE.test(params.orgId.trim())) {
    query.set('org', params.orgId.trim());
  }
  if (params.studentName?.trim()) {
    query.set('name', params.studentName.trim().slice(0, 80));
  }
  if (params.studentEmail && isValidEmailAddress(params.studentEmail)) {
    query.set('email', params.studentEmail.trim().toLowerCase());
  }
  return `${baseOrigin}/?${query.toString()}`;
}

/**
 * Computes per-form inbox counts for badges and summaries.
 */
export function computeFormEmailStats(
  threads: ReadonlyArray<FormEmailThread>,
  formId?: string
): {
  total: number;
  openQueries: number;
  repliedQueries: number;
  resolvedQueries: number;
  sentEmails: number;
} {
  const scoped = formId ? threads.filter((t) => t.formId === formId) : threads;
  let openQueries = 0;
  let repliedQueries = 0;
  let resolvedQueries = 0;
  let sentEmails = 0;
  for (const t of scoped) {
    if (t.direction === 'inbound') {
      if (t.status === 'open') openQueries += 1;
      else if (t.status === 'replied') repliedQueries += 1;
      else if (t.status === 'resolved') resolvedQueries += 1;
    } else {
      sentEmails += 1;
    }
  }
  return {
    total: scoped.length,
    openQueries,
    repliedQueries,
    resolvedQueries,
    sentEmails,
  };
}

/**
 * Generates a clean Google Apps Script snippet the coordinator can paste into script.google.com
 * on their university Gmail account to auto-sync student email replies into their Form Queries Inbox.
 * Never embeds any live secret key.
 */
export function buildGmailForwarderAppsScript(webhookUrl: string): string {
  const safeUrl = webhookUrl.trim() || 'https://your-portal-domain.vercel.app/api/brevo/inbound';
  return `// Auto-sync student email replies into your Portal Form Queries Inbox
// 1. Open https://script.google.com while signed into your university email
// 2. Paste this script, set WEBHOOK_SECRET to match INBOUND_WEBHOOK_SECRET in Vercel
// 3. Click Triggers (clock icon) -> Add Trigger -> syncFormEmailReplies -> Time-driven -> Every 5 minutes

const WEBHOOK_URL = '${safeUrl}';
const WEBHOOK_SECRET = 'PASTE_YOUR_INBOUND_WEBHOOK_SECRET_HERE';
const SYNCED_LABEL = 'PortalSynced';

function syncFormEmailReplies() {
  var label = GmailApp.getUserLabelByName(SYNCED_LABEL) || GmailApp.createLabel(SYNCED_LABEL);
  var threads = GmailApp.search('in:inbox -label:' + SYNCED_LABEL + ' newer_than:7d', 0, 20);
  threads.forEach(function(thread) {
    var messages = thread.getMessages();
    var msg = messages[messages.length - 1];
    if (!msg || msg.isDraft()) return;
    var payload = {
      from: msg.getFrom(),
      subject: msg.getSubject(),
      text: msg.getPlainBody().slice(0, 5000),
      receivedAt: msg.getDate().toISOString()
    };
    var res = UrlFetchApp.fetch(WEBHOOK_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Webhook-Secret': WEBHOOK_SECRET },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    if (res.getResponseCode() >= 200 && res.getResponseCode() < 300) {
      thread.addLabel(label);
    }
  });
}`;
}

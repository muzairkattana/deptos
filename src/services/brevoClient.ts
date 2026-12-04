import type { DeptForm, DeptSettings, FormRecord } from '../types';
import type { BrevoAttachmentInput } from '../utils/brevoEmailEngine';
import {
  createDefaultCertificateConfig,
  generateCertificateBundle,
  hasUploadedCertificateTemplate,
  normalizeCertificateConfig,
} from '../utils/certificateEngine';
import { buildEntryVerificationPng } from './exports';

export interface BrevoSenderInfo {
  id: number;
  name: string;
  email: string;
  active: boolean;
}

export interface BrevoStatusResponse {
  configured: boolean;
  connected: boolean;
  transportMode?: 'api_and_smtp' | 'api' | 'smtp' | 'none';
  smtpConfigured?: boolean;
  apiConfigured?: boolean;
  accountEmail?: string;
  companyName?: string;
  planType?: string;
  creditsRemaining?: number | null;
  senders: BrevoSenderInfo[];
  authenticatedDomains?: string[];
  defaultSenderEmail: string;
  defaultSenderName: string;
  suggestedReplyTo?: string;
  senderFallbackApplied?: boolean;
  senderWarning?: string;
  message?: string;
  error?: string;
}

export interface BrevoBatchRecipientResult {
  email: string;
  ok: boolean;
  messageId?: string;
  error?: string;
}

let cachedStatus: { fetchedAt: number; data: BrevoStatusResponse } | null = null;

export async function fetchBrevoStatus(forceRefresh = false): Promise<BrevoStatusResponse> {
  if (!forceRefresh && cachedStatus && Date.now() - cachedStatus.fetchedAt < 30_000) {
    return cachedStatus.data;
  }
  try {
    const res = await fetch(forceRefresh ? '/api/brevo/status?refresh=1' : '/api/brevo/status');
    const data = (await res.json()) as BrevoStatusResponse;
    const normalized: BrevoStatusResponse = {
      configured: Boolean(data?.configured),
      connected: Boolean(data?.connected),
      transportMode: data?.transportMode,
      smtpConfigured: Boolean(data?.smtpConfigured),
      apiConfigured: Boolean(data?.apiConfigured),
      accountEmail: data?.accountEmail,
      companyName: data?.companyName,
      planType: data?.planType,
      creditsRemaining: data?.creditsRemaining ?? null,
      senders: Array.isArray(data?.senders) ? data.senders : [],
      authenticatedDomains: Array.isArray(data?.authenticatedDomains)
        ? data.authenticatedDomains
        : [],
      defaultSenderEmail: data?.defaultSenderEmail || '',
      defaultSenderName: data?.defaultSenderName || '',
      suggestedReplyTo: data?.suggestedReplyTo || '',
      senderFallbackApplied: Boolean(data?.senderFallbackApplied),
      senderWarning: data?.senderWarning || '',
      message: data?.message,
      error: data?.error,
    };
    // Only cache healthy connected responses so transient glitches never block subsequent sends
    if (normalized.connected) {
      cachedStatus = { fetchedAt: Date.now(), data: normalized };
    } else {
      cachedStatus = null;
    }
    return normalized;
  } catch (err) {
    cachedStatus = null;
    return {
      configured: false,
      connected: false,
      senders: [],
      defaultSenderEmail: '',
      defaultSenderName: '',
      error: err instanceof Error ? err.message : 'Unable to reach email delivery service.',
    };
  }
}

export async function sendBrevoSingleEmail(params: {
  to: { email: string; name?: string };
  sender?: { name?: string; email?: string };
  replyTo?: { name?: string; email?: string };
  subject: string;
  htmlContent: string;
  textContent?: string;
  attachments?: BrevoAttachmentInput[];
  tags?: string[];
}): Promise<{ ok: boolean; messageId?: string; senderWarning?: string; error?: string }> {
  try {
    const res = await fetch('/api/brevo/send-single', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      messageId?: string;
      senderWarning?: string;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, messageId: data.messageId, senderWarning: data.senderWarning };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error sending email.',
    };
  }
}

export async function sendBrevoBatchEmails(params: {
  sender?: { name?: string; email?: string };
  replyTo?: { name?: string; email?: string };
  defaultSubject: string;
  defaultHtmlContent: string;
  versions: Array<{
    email: string;
    name?: string;
    subject: string;
    htmlContent: string;
  }>;
  attachments?: BrevoAttachmentInput[];
  tags?: string[];
}): Promise<{
  ok: boolean;
  partial?: boolean;
  sentCount: number;
  failedCount: number;
  messageIds?: string[];
  results?: BrevoBatchRecipientResult[];
  senderWarning?: string;
  error?: string;
}> {
  try {
    const res = await fetch('/api/brevo/send-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      partial?: boolean;
      sentCount?: number;
      failedCount?: number;
      messageIds?: string[];
      results?: BrevoBatchRecipientResult[];
      senderWarning?: string;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        sentCount: data.sentCount ?? 0,
        failedCount: data.failedCount ?? params.versions.length,
        results: Array.isArray(data.results) ? data.results : undefined,
        error: data.error || `HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      partial: Boolean(data.partial),
      sentCount: data.sentCount ?? params.versions.length,
      failedCount: data.failedCount ?? 0,
      messageIds: data.messageIds,
      results: Array.isArray(data.results) ? data.results : undefined,
      senderWarning: data.senderWarning,
    };
  } catch (err) {
    return {
      ok: false,
      sentCount: 0,
      failedCount: params.versions.length,
      error: err instanceof Error ? err.message : 'Network error sending email batch.',
    };
  }
}

export async function createBrevoCampaign(params: {
  name: string;
  subject: string;
  sender?: { name?: string; email?: string };
  htmlContent: string;
  recipients: Array<{ email: string; name?: string }>;
  scheduledAt?: string;
  sendNow?: boolean;
  listIds?: number[];
}): Promise<{
  ok: boolean;
  campaignId?: number;
  listIds?: number[];
  dispatchedNow?: boolean;
  scheduledAt?: string | null;
  senderWarning?: string;
  error?: string;
}> {
  try {
    const res = await fetch('/api/brevo/campaign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      campaignId?: number;
      listIds?: number[];
      dispatchedNow?: boolean;
      scheduledAt?: string | null;
      senderWarning?: string;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        campaignId: data.campaignId,
        error: data.error || `HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      campaignId: data.campaignId,
      listIds: data.listIds,
      dispatchedNow: data.dispatchedNow,
      scheduledAt: data.scheduledAt,
      senderWarning: data.senderWarning,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error creating email campaign.',
    };
  }
}

export async function buildVerificationBadgeAttachment(
  form: DeptForm,
  record: FormRecord,
  settings: DeptSettings,
  origin?: string
): Promise<BrevoAttachmentInput> {
  const rendered = await buildEntryVerificationPng(form, record, settings, origin);
  const content = rendered.dataUrl.replace(/^data:image\/\w+;base64,/, '');
  return {
    name: rendered.fileName.endsWith('.png') ? rendered.fileName : `${rendered.fileName}.png`,
    content,
  };
}

export async function buildCertificateAttachmentForRecipient(
  form: DeptForm,
  record: FormRecord,
  settings: DeptSettings,
  origin?: string
): Promise<{
  ok: true;
  attachment: BrevoAttachmentInput;
  certificateId: string;
} | { ok: false; error: string }> {
  const config = normalizeCertificateConfig(
    form.certificateConfig || createDefaultCertificateConfig(form, settings)
  );
  if (!hasUploadedCertificateTemplate(config)) {
    return {
      ok: false,
      error: `Form "${form.title}" has no uploaded certificate template yet.`,
    };
  }
  const bundle = await generateCertificateBundle({
    form,
    record,
    settings,
    config,
    origin,
  });
  return {
    ok: true,
    certificateId: bundle.certificateId,
    attachment: {
      name: `${bundle.fileNameBase}.pdf`,
      content: bundle.pdfBase64,
    },
  };
}

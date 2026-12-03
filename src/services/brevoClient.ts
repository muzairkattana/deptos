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
  accountEmail?: string;
  companyName?: string;
  planType?: string;
  creditsRemaining?: number | null;
  senders: BrevoSenderInfo[];
  defaultSenderEmail: string;
  defaultSenderName: string;
  message?: string;
  error?: string;
}

let cachedStatus: { fetchedAt: number; data: BrevoStatusResponse } | null = null;

export async function fetchBrevoStatus(forceRefresh = false): Promise<BrevoStatusResponse> {
  if (!forceRefresh && cachedStatus && Date.now() - cachedStatus.fetchedAt < 30_000) {
    return cachedStatus.data;
  }
  try {
    const res = await fetch('/api/brevo/status');
    const data = (await res.json()) as BrevoStatusResponse;
    const normalized: BrevoStatusResponse = {
      configured: Boolean(data?.configured),
      connected: Boolean(data?.connected),
      accountEmail: data?.accountEmail,
      companyName: data?.companyName,
      planType: data?.planType,
      creditsRemaining: data?.creditsRemaining ?? null,
      senders: Array.isArray(data?.senders) ? data.senders : [],
      defaultSenderEmail: data?.defaultSenderEmail || '',
      defaultSenderName: data?.defaultSenderName || '',
      message: data?.message,
      error: data?.error,
    };
    cachedStatus = { fetchedAt: Date.now(), data: normalized };
    return normalized;
  } catch (err) {
    return {
      configured: false,
      connected: false,
      senders: [],
      defaultSenderEmail: '',
      defaultSenderName: '',
      error: err instanceof Error ? err.message : 'Unable to reach Brevo email service.',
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
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  try {
    const res = await fetch('/api/brevo/send-single', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      messageId?: string;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, messageId: data.messageId };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error sending email via Brevo.',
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
}): Promise<{ ok: boolean; sentCount: number; messageIds?: string[]; error?: string }> {
  try {
    const res = await fetch('/api/brevo/send-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      sentCount?: number;
      messageIds?: string[];
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, sentCount: 0, error: data.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      sentCount: data.sentCount || params.versions.length,
      messageIds: data.messageIds,
    };
  } catch (err) {
    return {
      ok: false,
      sentCount: 0,
      error: err instanceof Error ? err.message : 'Network error sending Brevo batch.',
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
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      campaignId: data.campaignId,
      listIds: data.listIds,
      dispatchedNow: data.dispatchedNow,
      scheduledAt: data.scheduledAt,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error creating Brevo campaign.',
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

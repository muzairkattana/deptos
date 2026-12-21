import type { DeptForm, DeptSettings, FormRecord } from '../types';
import type { BrevoAttachmentInput } from '../utils/brevoEmailEngine';
import {
  isRetryableDeliveryError,
  normalizeDeliveryEvent,
  summarizeDeliveryEvents,
  type DeliveryEventRecord,
  type DeliveryEventSummary,
} from '../utils/emailDeliverability';
import {
  createDefaultCertificateConfig,
  generateCertificateBundle,
  hasUploadedCertificateTemplate,
  normalizeCertificateConfig,
} from '../utils/certificateEngine';
import { buildPortalAuthHeaders } from '../utils/clientAuthHeaders';
import { createSingleFlight, resilientFetch } from '../utils/networkResilience';

const brevoStatusFlight = createSingleFlight<BrevoStatusResponse>();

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
  primaryTransport?: 'smtp' | 'api' | 'none';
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
  configuredSenderEmail?: string;
  suggestedReplyTo?: string;
  senderFallbackApplied?: boolean;
  accountMismatch?: boolean;
  unverifiedRequestedEmail?: string;
  senderWarning?: string;
  message?: string;
  error?: string;
}

export interface BrevoBatchRecipientResult {
  email: string;
  ok: boolean;
  messageId?: string;
  retried?: boolean;
  error?: string;
}

export interface DeliveryEventsResponse {
  ok: boolean;
  supported: boolean;
  days: number;
  events: DeliveryEventRecord[];
  summary: DeliveryEventSummary;
  message?: string;
  error?: string;
}

export interface MailChannelProbeResult {
  configured: boolean;
  ok: boolean;
  code: string;
  headline: string;
  explanation: string;
  fixSteps: string[];
  extractedIp?: string;
  rawError?: string;
  latencyMs: number;
  // REST-specific optional fields
  accountEmail?: string;
  activeSendersCount?: number;
  // SMTP-specific optional fields
  host?: string;
  port?: number;
  loginHint?: string;
  smtpUserExplicit?: boolean;
  smtpUserFallbackWarning?: string;
}

export interface MailConnectionTestResponse {
  ok: boolean;
  checkedAt: string;
  overallStatus: 'ready' | 'degraded_failover' | 'blocked' | 'unconfigured';
  activeRoute: 'api' | 'smtp' | 'none';
  failoverAvailable: boolean;
  runtime: 'vercel' | 'server';
  transportPreference: 'auto' | 'api' | 'smtp';
  envChecklist: {
    hasApiKey: boolean;
    hasSmtpKey: boolean;
    hasSmtpUserExplicit: boolean;
    hasSenderEmail: boolean;
    senderEmail: string;
  };
  rest: MailChannelProbeResult;
  smtp: MailChannelProbeResult;
  primaryGuidance: {
    channel: 'api' | 'smtp';
    code: string;
    headline: string;
    explanation: string;
    fixSteps: string[];
    extractedIp?: string;
  } | null;
  error?: string;
}

let cachedStatus: { fetchedAt: number; data: BrevoStatusResponse } | null = null;

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNonRetryableAuthMessage(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('not yet activated') ||
    lower.includes('502 5.7.0') ||
    lower.includes('525 5.7.1') ||
    lower.includes('unauthorized ip') ||
    lower.includes('unrecognised ip') ||
    lower.includes('unrecognized ip') ||
    lower.includes('authorized ips') ||
    lower.includes('535') ||
    lower.includes('invalid login') ||
    lower.includes('authentication failed')
  );
}

export async function testBrevoConnection(): Promise<MailConnectionTestResponse> {
  try {
    const res = await resilientFetch(
      '/api/brevo/test-connection',
      {
        method: 'GET',
        headers: buildPortalAuthHeaders(undefined, { excludeStaff: true }),
        cache: 'no-store',
      },
      { timeoutMs: 12_000, retries: 1 }
    );
    const data = (await res.json().catch(() => ({}))) as Partial<MailConnectionTestResponse> & {
      error?: string;
    };
    if (!res.ok || !data.rest || !data.smtp) {
      return {
        ok: false,
        checkedAt: new Date().toISOString(),
        overallStatus: 'blocked',
        activeRoute: 'none',
        failoverAvailable: false,
        runtime: 'server',
        transportPreference: 'auto',
        envChecklist: {
          hasApiKey: false,
          hasSmtpKey: false,
          hasSmtpUserExplicit: false,
          hasSenderEmail: false,
          senderEmail: '',
        },
        rest: {
          configured: false,
          ok: false,
          code: 'unknown',
          headline: 'Unable to probe REST API v3',
          explanation: data.error || `Server returned HTTP ${res.status}.`,
          fixSteps: ['Verify your deployment is online and try Re-Test Connection.'],
          latencyMs: 0,
        },
        smtp: {
          configured: false,
          ok: false,
          code: 'unknown',
          headline: 'Unable to probe SMTP Relay',
          explanation: data.error || `Server returned HTTP ${res.status}.`,
          fixSteps: ['Verify your deployment is online and try Re-Test Connection.'],
          latencyMs: 0,
        },
        primaryGuidance: null,
        error: data.error || `Connection test failed (HTTP ${res.status}).`,
      };
    }
    return data as MailConnectionTestResponse;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach mail connection diagnostic endpoint.';
    return {
      ok: false,
      checkedAt: new Date().toISOString(),
      overallStatus: 'blocked',
      activeRoute: 'none',
      failoverAvailable: false,
      runtime: 'server',
      transportPreference: 'auto',
      envChecklist: {
        hasApiKey: false,
        hasSmtpKey: false,
        hasSmtpUserExplicit: false,
        hasSenderEmail: false,
        senderEmail: '',
      },
      rest: {
        configured: false,
        ok: false,
        code: 'network_timeout',
        headline: 'Diagnostic request failed',
        explanation: message,
        fixSteps: ['Check your network connection and click Re-Test Connection.'],
        latencyMs: 0,
      },
      smtp: {
        configured: false,
        ok: false,
        code: 'network_timeout',
        headline: 'Diagnostic request failed',
        explanation: message,
        fixSteps: ['Check your network connection and click Re-Test Connection.'],
        latencyMs: 0,
      },
      primaryGuidance: null,
      error: message,
    };
  }
}

export async function fetchBrevoStatus(forceRefresh = false): Promise<BrevoStatusResponse> {
  if (!forceRefresh && cachedStatus && Date.now() - cachedStatus.fetchedAt < 30_000) {
    return cachedStatus.data;
  }
  return brevoStatusFlight(forceRefresh ? 'refresh' : 'cached', async () => {
    try {
      const res = await resilientFetch(
        forceRefresh ? '/api/brevo/status?refresh=1' : '/api/brevo/status',
        {
          headers: buildPortalAuthHeaders(undefined, { excludeStaff: true }),
        },
        { timeoutMs: 10_000, retries: 1 }
      );
    const data = (await res.json()) as BrevoStatusResponse;
    const normalized: BrevoStatusResponse = {
      configured: Boolean(data?.configured),
      connected: Boolean(data?.connected),
      transportMode: data?.transportMode,
      primaryTransport: data?.primaryTransport,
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
      configuredSenderEmail: data?.configuredSenderEmail || '',
      suggestedReplyTo: data?.suggestedReplyTo || '',
      senderFallbackApplied: Boolean(data?.senderFallbackApplied),
      accountMismatch: Boolean(data?.accountMismatch),
      unverifiedRequestedEmail: data?.unverifiedRequestedEmail || '',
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
  });
}

export interface RegisterSenderResponse {
  ok: boolean;
  alreadyExists?: boolean;
  verified?: boolean;
  email?: string;
  name?: string;
  message?: string;
  error?: string;
}

export async function registerBrevoSender(params: {
  email: string;
  name?: string;
}): Promise<RegisterSenderResponse> {
  try {
    const res = await resilientFetch(
      '/api/brevo/register-sender',
      {
        method: 'POST',
        headers: buildPortalAuthHeaders({ 'Content-Type': 'application/json' }, { excludeStaff: true }),
        body: JSON.stringify({
          email: params.email.trim().toLowerCase(),
          name: params.name?.trim() || '',
        }),
      },
      { timeoutMs: 12_000, retries: 0 }
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      cachedStatus = null;
      return {
        ok: true,
        alreadyExists: Boolean(data.alreadyExists),
        verified: Boolean(data.verified),
        email: data.email || params.email.trim().toLowerCase(),
        name: data.name || params.name,
        message: data.message,
      };
    }
    return {
      ok: false,
      error: data?.error || `Sender registration failed (HTTP ${res.status}).`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach email delivery service.',
    };
  }
}

export async function fetchBrevoDeliveryEvents(params?: {
  days?: number;
  limit?: number;
  email?: string;
  event?: string;
}): Promise<DeliveryEventsResponse> {
  const days = params?.days ?? 14;
  const limit = params?.limit ?? 150;
  const qs = new URLSearchParams();
  qs.set('days', String(days));
  qs.set('limit', String(limit));
  if (params?.email?.trim()) qs.set('email', params.email.trim().toLowerCase());
  if (params?.event?.trim()) qs.set('event', params.event.trim());

  try {
    const res = await resilientFetch(
      `/api/brevo/delivery-events?${qs.toString()}`,
      {
        headers: buildPortalAuthHeaders(undefined, { excludeStaff: true }),
      },
      { timeoutMs: 12_000, retries: 1 }
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      supported?: boolean;
      days?: number;
      events?: Array<Record<string, unknown>>;
      message?: string;
      error?: string;
    };
    const rawEvents = Array.isArray(data.events) ? data.events : [];
    const normalized = rawEvents.map((ev, idx) => normalizeDeliveryEvent(ev, idx));
    const summary = summarizeDeliveryEvents(normalized);
    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        supported: data.supported ?? true,
        days: data.days ?? days,
        events: normalized,
        summary,
        error: data.error || `Could not load delivery events (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      supported: data.supported ?? true,
      days: data.days ?? days,
      events: normalized,
      summary,
      message: data.message,
    };
  } catch (err) {
    const emptyEvents: DeliveryEventRecord[] = [];
    return {
      ok: false,
      supported: true,
      days,
      events: emptyEvents,
      summary: summarizeDeliveryEvents(emptyEvents),
      error: err instanceof Error ? err.message : 'Network error loading delivery tracker.',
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
  formReferenceId?: string;
  maxRetries?: number;
  onRetry?: (attempt: number, reason: string) => void;
}): Promise<{
  ok: boolean;
  transport?: 'api' | 'smtp';
  failoverApplied?: boolean;
  messageId?: string;
  retried?: boolean;
  senderWarning?: string;
  errorCode?: string;
  error?: string;
}> {
  const { maxRetries = 2, onRetry, ...bodyParams } = params;
  let attempt = 0;

  while (true) {
    try {
      const res = await fetch('/api/brevo/send-single', {
        method: 'POST',
        headers: buildPortalAuthHeaders({ 'Content-Type': 'application/json' }, { excludeStaff: true }),
        body: JSON.stringify(bodyParams),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        transport?: 'api' | 'smtp';
        failoverApplied?: boolean;
        messageId?: string;
        retried?: boolean;
        senderWarning?: string;
        errorCode?: string;
        error?: string;
      };
      if (res.status === 413) {
        return {
          ok: false,
          error:
            'Combined email attachment size exceeds the 4.5 MB server limit. Use a smaller flyer/PDF (under 2 MB) or send certificates separately.',
        };
      }
      if (res.ok && data.ok) {
        return {
          ok: true,
          transport: data.transport,
          failoverApplied: Boolean(data.failoverApplied),
          messageId: data.messageId,
          retried: Boolean(data.retried || attempt > 0),
          senderWarning: data.senderWarning,
        };
      }
      const errMsg = data.error || `HTTP ${res.status}`;
      const canRetry =
        attempt < maxRetries &&
        !isNonRetryableAuthMessage(errMsg) &&
        (isRetryableDeliveryError(errMsg) || isRetryableDeliveryError(res.status));
      if (canRetry) {
        attempt += 1;
        onRetry?.(attempt, errMsg);
        await waitMs(700 * attempt);
        continue;
      }
      return { ok: false, errorCode: data.errorCode, error: errMsg };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Network error sending email.';
      if (attempt < maxRetries && isRetryableDeliveryError(errMsg)) {
        attempt += 1;
        onRetry?.(attempt, errMsg);
        await waitMs(700 * attempt);
        continue;
      }
      return { ok: false, error: errMsg };
    }
  }
}

export async function sendBrevoBatchEmails(params: {
  sender?: { name?: string; email?: string };
  replyTo?: { name?: string; email?: string };
  defaultSubject: string;
  defaultHtmlContent: string;
  defaultTextContent?: string;
  formReferenceId?: string;
  versions: Array<{
    email: string;
    name?: string;
    subject: string;
    htmlContent: string;
    textContent?: string;
  }>;
  attachments?: BrevoAttachmentInput[];
  tags?: string[];
  maxRetries?: number;
  onRetry?: (attempt: number, reason: string) => void;
}): Promise<{
  ok: boolean;
  transport?: 'api' | 'smtp';
  failoverApplied?: boolean;
  partial?: boolean;
  retried?: boolean;
  sentCount: number;
  failedCount: number;
  messageIds?: string[];
  results?: BrevoBatchRecipientResult[];
  senderWarning?: string;
  errorCode?: string;
  error?: string;
}> {
  const { maxRetries = 2, onRetry, ...bodyParams } = params;
  let attempt = 0;

  while (true) {
    try {
      const res = await fetch('/api/brevo/send-batch', {
        method: 'POST',
        headers: buildPortalAuthHeaders({ 'Content-Type': 'application/json' }, { excludeStaff: true }),
        body: JSON.stringify(bodyParams),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        transport?: 'api' | 'smtp';
        failoverApplied?: boolean;
        partial?: boolean;
        sentCount?: number;
        failedCount?: number;
        messageIds?: string[];
        results?: BrevoBatchRecipientResult[];
        senderWarning?: string;
        errorCode?: string;
        error?: string;
      };
      if (res.status === 413) {
        return {
          ok: false,
          sentCount: 0,
          failedCount: params.versions.length,
          error:
            'Batch email payload exceeds the 4.5 MB server limit. Use a smaller attachment (under 2 MB) or smaller batch.',
        };
      }
      if (res.ok && data.ok) {
        return {
          ok: true,
          transport: data.transport,
          failoverApplied: Boolean(data.failoverApplied),
          partial: Boolean(data.partial),
          retried: attempt > 0,
          sentCount: data.sentCount ?? params.versions.length,
          failedCount: data.failedCount ?? 0,
          messageIds: data.messageIds,
          results: Array.isArray(data.results) ? data.results : undefined,
          senderWarning: data.senderWarning,
        };
      }
      const errMsg = data.error || `HTTP ${res.status}`;
      const hasPartialSuccess = (data.sentCount ?? 0) > 0;
      const canRetry =
        !hasPartialSuccess &&
        attempt < maxRetries &&
        !isNonRetryableAuthMessage(errMsg) &&
        (isRetryableDeliveryError(errMsg) || isRetryableDeliveryError(res.status));
      if (canRetry) {
        attempt += 1;
        onRetry?.(attempt, errMsg);
        await waitMs(800 * attempt);
        continue;
      }
      return {
        ok: false,
        sentCount: data.sentCount ?? 0,
        failedCount: data.failedCount ?? params.versions.length,
        results: Array.isArray(data.results) ? data.results : undefined,
        errorCode: data.errorCode,
        error: errMsg,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Network error sending email batch.';
      if (attempt < maxRetries && isRetryableDeliveryError(errMsg)) {
        attempt += 1;
        onRetry?.(attempt, errMsg);
        await waitMs(800 * attempt);
        continue;
      }
      return {
        ok: false,
        sentCount: 0,
        failedCount: params.versions.length,
        error: errMsg,
      };
    }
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
      headers: buildPortalAuthHeaders({ 'Content-Type': 'application/json' }, { excludeStaff: true }),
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
  const { buildEntryVerificationPng } = await import('./exports');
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

import type { IncomingMessage, ServerResponse } from 'node:http';

interface VercelRequest extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface VercelResponse extends ServerResponse {
  status: (statusCode: number) => VercelResponse;
  json: (body: unknown) => VercelResponse;
}

const BREVO_API_BASE = 'https://api.brevo.com/v3';
const DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH = '/assets/aistudio/small_logo_3a03b7a5.png';
const DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL =
  'https://www.uetmardan.edu.pk/uetm/assets/site_img/site/small_logo.png';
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

let cachedCatalog: BrevoSenderCatalog | null = null;
let cachedHostedLogoUrl: string | null = null;
let hostedLogoAttemptedAt = 0;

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
  if (status >= 400 && status <= 599) return status;
  return 502;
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
      return { sender: { name: preferredName, email: reqEmail }, fallbackApplied: false };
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
      return { sender: { name: preferredName, email: envEmail }, fallbackApplied: false };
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
    return { sender: { name: preferredName, email: primaryVerified.email }, fallbackApplied: false };
  }
  return { sender: null, fallbackApplied: false };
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

      if (
        src === DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL ||
        src === DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH ||
        src.endsWith('/assets/aistudio/small_logo_3a03b7a5.png')
      ) {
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
            const cidName = `university-logo.${ext}`;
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

function getBrevoApiKey(): string {
  return process.env.BREVO_API_KEY?.trim() || '';
}

async function callBrevoApi<T = unknown>(
  endpointPath: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown } = {}
): Promise<{ ok: boolean; status: number; data: T }> {
  const apiKey = getBrevoApiKey();
  if (!apiKey) {
    throw new Error('BREVO_API_KEY is not configured in Vercel Environment Variables.');
  }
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
  endpointPath: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown } = {},
  maxRetries = 1
): Promise<{ ok: boolean; status: number; data: T }> {
  let attempt = 0;
  let last = await callBrevoApi<T>(endpointPath, options);
  while (!last.ok && attempt < maxRetries && (last.status === 429 || last.status >= 500)) {
    attempt += 1;
    await new Promise((r) => setTimeout(r, 450 * attempt));
    last = await callBrevoApi<T>(endpointPath, options);
  }
  return last;
}

async function getVerifiedCatalog(forceRefresh = false): Promise<BrevoSenderCatalog> {
  if (!forceRefresh && cachedCatalog && Date.now() - cachedCatalog.fetchedAt < 60_000) {
    return cachedCatalog;
  }
  const [sendersRes, domainsRes, accountRes] = await Promise.all([
    callBrevoApi<{
      senders?: Array<{ id?: number; name?: string; email?: string; active?: boolean }>;
    }>('/senders').catch(() => ({ ok: false, status: 500, data: {} as { senders?: [] } })),
    callBrevoApi<{
      domains?: Array<{ domain_name?: string; authenticated?: boolean; verified?: boolean }>;
    }>('/senders/domains').catch(() => ({ ok: false, status: 500, data: {} as { domains?: [] } })),
    callBrevoApi<{ email?: string; companyName?: string }>('/account').catch(() => ({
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

async function resolveHostedEmailLogoUrl(): Promise<string> {
  if (cachedHostedLogoUrl) return cachedHostedLogoUrl;
  const now = Date.now();
  if (now - hostedLogoAttemptedAt < 10 * 60 * 1000) {
    return DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL;
  }
  hostedLogoAttemptedAt = now;
  try {
    const uploadRes = await callBrevoApi<{ url?: string }>('/emailCampaigns/images', {
      method: 'POST',
      body: {
        imageUrl: DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL,
        name: 'uet-mardan-university-logo.png',
      },
    });
    const hosted = typeof uploadRes.data?.url === 'string' ? uploadRes.data.url.trim() : '';
    if (uploadRes.ok && /^https:\/\//i.test(hosted)) {
      cachedHostedLogoUrl = hosted;
      return hosted;
    }
  } catch {
    // Fall back to direct public HTTPS University logo URL
  }
  return DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL;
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
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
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

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const rawAction = Array.isArray(req.query?.action)
    ? req.query?.action[0]
    : req.query?.action || '';
  const action = String(rawAction).trim().toLowerCase();

  try {
    // 1. GET /api/brevo/status
    if (action === 'status') {
      if (req.method !== 'GET') {
        return sendJson(res, 405, { error: 'Method not allowed.' });
      }
      const configured = Boolean(getBrevoApiKey());
      const envSenderEmail = String(process.env.BREVO_SENDER_EMAIL || '').trim();
      const envSenderName = String(process.env.BREVO_SENDER_NAME || '').trim();
      if (!configured) {
        return sendJson(res, 200, {
          configured: false,
          connected: false,
          senders: [],
          defaultSenderEmail: '',
          defaultSenderName: envSenderName,
          message: 'Email delivery service is not configured on the server yet.',
        });
      }

      const forceRefresh = req.query?.refresh === '1';
      const [accountRes, catalog] = await Promise.all([
        callBrevoApi<{
          email?: string;
          companyName?: string;
          plan?: Array<{ type?: string; credits?: number }>;
          message?: string;
        }>('/account'),
        getVerifiedCatalog(forceRefresh),
      ]);

      if (!accountRes.ok) {
        return sendJson(res, 200, {
          configured: true,
          connected: false,
          senders: [],
          defaultSenderEmail: '',
          defaultSenderName: envSenderName,
          message: accountRes.data?.message || 'Email service credentials could not be verified.',
        });
      }

      const activePlan = Array.isArray(accountRes.data?.plan) ? accountRes.data.plan[0] : undefined;
      const resolvedDefault = resolveVerifiedSender({
        envSenderEmail,
        envSenderName,
        verifiedSenders: catalog.senders,
        authenticatedDomains: catalog.authenticatedDomains,
        accountEmail: accountRes.data?.email || catalog.accountEmail,
        accountName: accountRes.data?.companyName || catalog.accountName,
      });

      return sendJson(res, 200, {
        configured: true,
        connected: true,
        accountEmail: accountRes.data?.email || '',
        companyName: accountRes.data?.companyName || '',
        planType: activePlan?.type || 'free',
        creditsRemaining: typeof activePlan?.credits === 'number' ? activePlan.credits : null,
        senders: catalog.senders,
        authenticatedDomains: catalog.authenticatedDomains,
        defaultSenderEmail: resolvedDefault.sender?.email || '',
        defaultSenderName:
          envSenderName ||
          resolvedDefault.sender?.name ||
          accountRes.data?.companyName ||
          '',
        suggestedReplyTo: resolvedDefault.suggestedReplyTo?.email || '',
        senderFallbackApplied: resolvedDefault.fallbackApplied,
        senderWarning: resolvedDefault.warning || '',
      });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'Method not allowed.' });
    }
    if (!getBrevoApiKey()) {
      return sendJson(res, 400, { error: 'Email service is not configured on the server.' });
    }

    const body = await parseJsonBody(req);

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

      const catalog = await getVerifiedCatalog(false);
      const senderResolution = resolveVerifiedSender({
        requestedEmail: sender?.email,
        requestedName: sender?.name,
        envSenderEmail: process.env.BREVO_SENDER_EMAIL,
        envSenderName: process.env.BREVO_SENDER_NAME,
        verifiedSenders: catalog.senders,
        authenticatedDomains: catalog.authenticatedDomains,
        accountEmail: catalog.accountEmail,
        accountName: catalog.accountName,
      });
      if (!senderResolution.sender) {
        return sendJson(res, 400, {
          error: 'No verified sender email found. Verify a sender email in your mail service settings first.',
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
      const hostedLogoUrl = await resolveHostedEmailLogoUrl();
      const prepared = prepareEmailHtmlForDelivery({
        htmlContent,
        hostedDefaultLogoUrl: hostedLogoUrl,
        allowInlineCidAttachment: true,
      });
      const finalAttachments = [
        ...validatedAttachments,
        ...prepared.inlineAttachments.filter(
          (inlineAtt) => !validatedAttachments.some((a) => a.name === inlineAtt.name)
        ),
      ];

      const payload: Record<string, unknown> = {
        sender: senderResolution.sender,
        to: [
          {
            email: toEmail,
            name: sanitizeEmailHeaderText(to?.name || '', 120) || undefined,
          },
        ],
        subject: cleanSubject,
        htmlContent: prepared.htmlContent,
      };
      if (typeof textContent === 'string' && textContent.trim()) {
        payload.textContent = textContent.slice(0, 100_000);
      }
      if (effectiveReplyTo) payload.replyTo = effectiveReplyTo;
      if (finalAttachments.length > 0) payload.attachment = finalAttachments;
      if (cleanTags.length > 0) payload.tags = cleanTags;

      const upstream = await callBrevoApiWithRetry<{ messageId?: string; message?: string }>(
        '/smtp/email',
        { method: 'POST', body: payload },
        1
      );
      if (!upstream.ok) {
        return sendJson(res, sanitizeProxySafeHttpStatus(upstream.status), {
          error: upstream.data?.message || `Email delivery was rejected (HTTP ${upstream.status}).`,
        });
      }
      return sendJson(res, 200, {
        ok: true,
        messageId: upstream.data?.messageId || '',
        sender: senderResolution.sender,
        replyTo: effectiveReplyTo,
        senderWarning: senderResolution.warning || undefined,
      });
    }

    // 3. POST /api/brevo/send-batch
    if (action === 'send-batch') {
      const sender = body.sender as { email?: string; name?: string } | undefined;
      const replyTo = body.replyTo as { email?: string; name?: string } | undefined;
      const defaultSubject = String(body.defaultSubject || '');
      const defaultHtmlContent = String(body.defaultHtmlContent || '');
      const versions = body.versions;
      const attachments = body.attachments;
      const tags = body.tags;

      if (!Array.isArray(versions) || versions.length === 0) {
        return sendJson(res, 400, { error: 'At least one recipient message version is required.' });
      }
      if (versions.length > 200) {
        return sendJson(res, 400, { error: 'Maximum 200 recipients per batch chunk.' });
      }

      const catalog = await getVerifiedCatalog(false);
      const senderResolution = resolveVerifiedSender({
        requestedEmail: sender?.email,
        requestedName: sender?.name,
        envSenderEmail: process.env.BREVO_SENDER_EMAIL,
        envSenderName: process.env.BREVO_SENDER_NAME,
        verifiedSenders: catalog.senders,
        authenticatedDomains: catalog.authenticatedDomains,
        accountEmail: catalog.accountEmail,
        accountName: catalog.accountName,
      });
      if (!senderResolution.sender) {
        return sendJson(res, 400, {
          error: 'No verified sender email found. Verify a sender email in your mail service settings first.',
        });
      }

      interface BatchRecipientResult {
        email: string;
        ok: boolean;
        messageId?: string;
        error?: string;
      }

      const skippedResults: BatchRecipientResult[] = [];
      const cleanVersions: Array<{
        email: string;
        name?: string;
        subject: string;
        htmlContent: string;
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
        cleanVersions.push({
          email,
          name: sanitizeEmailHeaderText(String(rawV?.name || ''), 120) || undefined,
          subject,
          htmlContent,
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

      const effectiveReplyTo = resolveEffectiveReplyTo(replyTo, senderResolution);
      const cleanTags = sanitizeBrevoTags(tags);
      const hostedLogoUrl = await resolveHostedEmailLogoUrl();

      const preparedVersions = cleanVersions.map((entry) => {
        const prepared = prepareEmailHtmlForDelivery({
          htmlContent: entry.htmlContent,
          hostedDefaultLogoUrl: hostedLogoUrl,
          allowInlineCidAttachment: true,
        });
        return {
          ...entry,
          htmlContent: prepared.htmlContent,
          inlineAttachments: prepared.inlineAttachments,
        };
      });
      const hasInlineLogoAttachment = preparedVersions.some(
        (v) => v.inlineAttachments.length > 0
      );

      const useBatchMessageVersions =
        validatedAttachments.length === 0 &&
        !hasInlineLogoAttachment &&
        preparedVersions.length > 1;

      if (useBatchMessageVersions) {
        const preparedDefaultHtml = prepareEmailHtmlForDelivery({
          htmlContent: String(defaultHtmlContent || preparedVersions[0].htmlContent),
          hostedDefaultLogoUrl: hostedLogoUrl,
          allowInlineCidAttachment: false,
        }).htmlContent;
        const payload: Record<string, unknown> = {
          sender: senderResolution.sender,
          subject: sanitizeEmailHeaderText(defaultSubject || preparedVersions[0].subject, 220),
          htmlContent: preparedDefaultHtml,
          messageVersions: preparedVersions.map((entry) => ({
            to: [{ email: entry.email, name: entry.name }],
            subject: entry.subject,
            htmlContent: entry.htmlContent,
          })),
        };
        if (effectiveReplyTo) payload.replyTo = effectiveReplyTo;
        if (cleanTags.length > 0) payload.tags = cleanTags;

        const upstream = await callBrevoApiWithRetry<{ messageIds?: string[]; message?: string }>(
          '/smtp/email',
          { method: 'POST', body: payload },
          1
        );
        if (upstream.ok) {
          const messageIds = upstream.data?.messageIds || [];
          return sendJson(res, 200, {
            ok: true,
            partial: skippedResults.length > 0,
            sentCount: preparedVersions.length,
            failedCount: skippedResults.length,
            messageIds,
            results: [
              ...preparedVersions.map((entry, idx) => ({
                email: entry.email,
                ok: true,
                messageId: messageIds[idx] || '',
              })),
              ...skippedResults,
            ],
            sender: senderResolution.sender,
            senderWarning: senderResolution.warning || undefined,
          });
        }
      }

      const individualResults = await runWithConcurrency(preparedVersions, 4, async (entry) => {
        const mergedAttachments = [
          ...validatedAttachments,
          ...entry.inlineAttachments.filter(
            (inlineAtt) => !validatedAttachments.some((a) => a.name === inlineAtt.name)
          ),
        ];
        const singlePayload: Record<string, unknown> = {
          sender: senderResolution.sender,
          to: [{ email: entry.email, name: entry.name }],
          subject: entry.subject,
          htmlContent: entry.htmlContent,
        };
        if (effectiveReplyTo) singlePayload.replyTo = effectiveReplyTo;
        if (mergedAttachments.length > 0) singlePayload.attachment = mergedAttachments;
        if (cleanTags.length > 0) singlePayload.tags = cleanTags;

        const singleRes = await callBrevoApiWithRetry<{ messageId?: string; message?: string }>(
          '/smtp/email',
          { method: 'POST', body: singlePayload },
          1
        );
        if (singleRes.ok) {
          return {
            email: entry.email,
            ok: true,
            messageId: singleRes.data?.messageId || '',
          };
        }
        return {
          email: entry.email,
          ok: false,
          error:
            singleRes.data?.message || `Email delivery was rejected (HTTP ${singleRes.status}).`,
        };
      });

      const allResults = [...individualResults, ...skippedResults];
      const sentResults = allResults.filter((r) => r.ok);
      const failedResults = allResults.filter((r) => !r.ok);
      if (sentResults.length === 0) {
        return sendJson(res, 400, {
          ok: false,
          sentCount: 0,
          failedCount: failedResults.length,
          results: allResults,
          error: failedResults[0]?.error || 'Batch email delivery failed.',
        });
      }
      return sendJson(res, 200, {
        ok: true,
        partial: failedResults.length > 0,
        sentCount: sentResults.length,
        failedCount: failedResults.length,
        messageIds: sentResults.map((r) => r.messageId || '').filter(Boolean),
        results: allResults,
        sender: senderResolution.sender,
        senderWarning: senderResolution.warning || undefined,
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

      const catalog = await getVerifiedCatalog(false);
      const senderResolution = resolveVerifiedSender({
        requestedEmail: sender?.email,
        requestedName: sender?.name,
        envSenderEmail: process.env.BREVO_SENDER_EMAIL,
        envSenderName: process.env.BREVO_SENDER_NAME,
        verifiedSenders: catalog.senders,
        authenticatedDomains: catalog.authenticatedDomains,
        accountEmail: catalog.accountEmail,
        accountName: catalog.accountName,
      });
      if (!senderResolution.sender) {
        return sendJson(res, 400, {
          error: 'No verified sender email found. Verify a sender email in your mail service settings first.',
        });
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
          '/contacts/folders?limit=10&offset=0'
        );
        const folderId = foldersRes.data?.folders?.[0]?.id || 1;
        const listRes = await callBrevoApi<{ id?: number; message?: string }>('/contacts/lists', {
          method: 'POST',
          body: {
            name: `${cleanName.slice(0, 40)} ${new Date().toISOString().slice(0, 16)}`,
            folderId,
          },
        });
        if (!listRes.ok || !listRes.data?.id) {
          return sendJson(res, sanitizeProxySafeHttpStatus(listRes.status), {
            error: listRes.data?.message || 'Could not create recipient list.',
          });
        }
        const newListId = listRes.data.id;

        if (cleanRecipients.length <= 50) {
          const upsertResults = await runWithConcurrency(cleanRecipients, 5, async (contact) =>
            callBrevoApiWithRetry<{ id?: number; message?: string }>(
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
                `/processes/${importRes.data.processId}`
              );
              const st = String(procRes.data?.status || '').toLowerCase();
              if (st === 'completed' || st === 'failed') break;
            }
          }
        }
        targetListIds = [newListId];
      }

      const effectiveReplyTo = resolveEffectiveReplyTo(undefined, senderResolution);
      const hostedLogoUrl = await resolveHostedEmailLogoUrl();
      const preparedCampaign = prepareEmailHtmlForDelivery({
        htmlContent,
        hostedDefaultLogoUrl: hostedLogoUrl,
        allowInlineCidAttachment: false,
      });

      const campaignPayload: Record<string, unknown> = {
        name: cleanName,
        subject: cleanSubject,
        sender: senderResolution.sender,
        type: 'classic',
        htmlContent: preparedCampaign.htmlContent,
        recipients: { listIds: targetListIds },
      };
      if (effectiveReplyTo?.email) campaignPayload.replyTo = effectiveReplyTo.email;
      if (typeof scheduledAt === 'string' && scheduledAt.trim()) {
        campaignPayload.scheduledAt = sanitizeEmailHeaderText(scheduledAt, 40);
      }

      const campRes = await callBrevoApi<{ id?: number; message?: string }>('/emailCampaigns', {
        method: 'POST',
        body: campaignPayload,
      });
      if (!campRes.ok || !campRes.data?.id) {
        return sendJson(res, sanitizeProxySafeHttpStatus(campRes.status), {
          error: campRes.data?.message || 'Could not create email campaign.',
        });
      }

      let dispatchedNow = false;
      if (sendNow && !campaignPayload.scheduledAt) {
        const sendRes = await callBrevoApiWithRetry<{ message?: string }>(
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
        campaignId: campRes.data.id,
        listIds: targetListIds,
        scheduledAt: campaignPayload.scheduledAt || null,
        dispatchedNow,
        sender: senderResolution.sender,
        senderWarning: senderResolution.warning || undefined,
      });
    }

    return sendJson(res, 404, { error: 'Unknown email action.' });
  } catch (err) {
    return sendJson(res, 500, {
      error: err instanceof Error ? err.message : 'Email service request failed.',
    });
  }
}

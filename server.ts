import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  Type,
  type GenerateContentResponse,
  type LiveServerMessage,
} from '@google/genai';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  GROQ_MODELS,
  isAllowedAppsScriptUrl,
  isSafeExternalConnectorUrl,
  parseJsonFromModelText,
  resolveActiveProvider,
  sanitizeImageMimeType,
  sanitizeProxySafeHttpStatus,
} from './src/utils/aiServerHelpers.ts';
import {
  extractGroundingSources,
  sanitizeAspectRatio,
  sanitizeChatModel,
  sanitizeImageSize,
  sanitizeLiveVoice,
} from './src/utils/geminiStudioHelpers.ts';
import { parseFormPromptLocally } from './src/utils/smartFormParser.ts';
import { SharedFormStore } from './src/utils/sharedFormStore.ts';
import { CertificateDiskStore } from './src/utils/certificateStore.ts';
import {
  parseCsvToTitledResponses,
  parseGoogleFormPublicHtml,
  validateGoogleFormUrl,
  validateGoogleSheetUrl,
} from './src/utils/googleFormScraper.ts';
import {
  buildInternalShortFormUrl,
  isPublicHttpUrl,
  validateShortenedUrl,
  type ShortLinkProvider,
} from './src/utils/linkShortener.ts';
import {
  StaffServerStore,
  extractBearerToken,
} from './src/utils/staffServerStore.ts';
import { UniversityServerStore } from './src/utils/universityServerStore.ts';
import {
  DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL,
  isValidEmailAddress,
  prepareEmailHtmlForDelivery,
  resolveVerifiedBrevoSender,
  sanitizeBrevoTags,
  sanitizeEmailHeaderText,
  validateBrevoAttachment,
  type BrevoAttachmentInput,
  type BrevoVerifiedSenderInput,
  type ResolvedVerifiedSenderResult,
} from './src/utils/brevoEmailEngine.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

type GroqMessageContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;

interface GroqMessage {
  role: 'system' | 'user' | 'assistant';
  content: GroqMessageContent;
}

async function callGroqChat(options: {
  models: string[];
  messages: GroqMessage[];
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
}): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured. Please add GROQ_API_KEY in Settings > Secrets.');
  }

  let lastError: Error | null = null;
  for (const model of options.models) {
    const body: Record<string, unknown> = {
      model,
      messages: options.messages,
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 2048,
    };
    if (options.jsonMode) {
      body.response_format = { type: 'json_object' };
    }
    if (options.reasoningEffort && model.startsWith('openai/gpt-oss')) {
      body.reasoning_effort = options.reasoningEffort;
    }

    const upstream = await fetch(GROQ_CHAT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    const payload = (await upstream.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string; code?: string };
    };

    if (upstream.ok) {
      const text = payload.choices?.[0]?.message?.content;
      if (typeof text === 'string' && text.trim()) {
        return text.trim();
      }
      lastError = new Error('Groq returned an empty response.');
      continue;
    }

    const errMsg = payload.error?.message || `Assistant service error (${upstream.status})`;
    lastError = new Error(errMsg);
    // Stop retrying on authentication errors; retry alternate model on 429/500/502/503
    if (upstream.status === 401 || upstream.status === 403) {
      throw lastError;
    }
    if (upstream.status === 502 || upstream.status === 503 || upstream.status === 504) {
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  throw lastError || new Error('Assistant service request failed.');
}

function getGeminiApiKey(): string {
  return process.env.GEMINI_API_KEY?.trim() || process.env.API_KEY?.trim() || '';
}

function getAiClient(): GoogleGenAI {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error('Assistant service is not configured yet. Please check your server credentials.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function formatAiError(err: unknown, context: 'gemini' | 'groq' = 'groq'): { status: number; message: string } {
  let raw = err instanceof Error ? err.message : String(err);
  if (raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string; code?: number }; message?: string };
      raw = parsed.error?.message || parsed.message || raw;
    } catch {
      // Keep original message
    }
  }
  if (raw.includes('not configured')) {
    return { status: 400, message: raw };
  }
  if (
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('API_KEY_INVALID') ||
    raw.includes('invalid_api_key') ||
    raw.includes('Invalid API Key') ||
    raw.includes('401') ||
    raw.includes('403')
  ) {
    return {
      status: 403,
      message:
        context === 'gemini'
          ? 'Assistant service permission error. Please verify your server credentials.'
          : 'Assistant service authentication error. Please verify your server credentials.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('rate_limit') || raw.includes('429')) {
    return {
      status: 429,
      message:
        context === 'gemini'
          ? 'Assistant service quota reached. Please try again later or switch models.'
          : 'AI service is temporarily busy (rate limit). Please wait a few seconds and try again.',
    };
  }
  if (raw.includes('NOT_FOUND') || raw.includes('404')) {
    return {
      status: 404,
      message: `Requested model is currently unavailable (${raw}). Please try another option.`,
    };
  }
  if (raw.includes('UNAVAILABLE') || raw.includes('high demand') || raw.includes('503')) {
    return {
      status: 429,
      message: 'AI model is temporarily experiencing high demand. Please retry in a moment.',
    };
  }
  return { status: 500, message: raw || 'Unexpected AI backend error.' };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));
  const sharedFormStore = new SharedFormStore();
  const certificateStore = new CertificateDiskStore();
  const staffStore = new StaffServerStore('/tmp/deptos-staff-store.json');
  const universityStore = new UniversityServerStore('/tmp/deptos-university-store.json');
  const shortLinkCache = new Map<string, { shortUrl: string; provider: ShortLinkProvider }>();

  // Delegated Staff Access & Activity Audit Log API
  const staffLoginFailures = new Map<string, { count: number; resetAt: number }>();
  const deptLoginFailures = new Map<string, { count: number; resetAt: number }>();

  const requireAdminStaffControl: express.RequestHandler = (req, res, next) => {
    const bearer = extractBearerToken(req.headers.authorization);
    if (bearer && staffStore.verifySession(bearer)) {
      return res.status(403).json({ ok: false, error: 'Staff sessions cannot access admin controls.' });
    }
    if (req.headers['x-requested-with'] !== 'DeptOS-Admin') {
      return res.status(403).json({ ok: false, error: 'Missing required admin request header.' });
    }
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const allowedHosts = new Set<string>();
    const addHosts = (raw: unknown) => {
      if (typeof raw !== 'string') return;
      for (const part of raw.split(',')) {
        const clean = part.trim().toLowerCase();
        if (clean) allowedHosts.add(clean);
      }
    };
    addHosts(req.headers.host);
    addHosts(req.headers['x-forwarded-host']);
    addHosts(req.headers['x-original-host']);

    let originAllowed = !originHeader;
    if (originHeader) {
      try {
        const parsedOrigin = new URL(originHeader);
        const originHost = parsedOrigin.host.toLowerCase();
        const originHostname = parsedOrigin.hostname.toLowerCase();
        const isCloudRunPreview =
          originHostname.endsWith('.run.app') ||
          originHostname === 'localhost' ||
          originHostname === '127.0.0.1';
        originAllowed =
          allowedHosts.size === 0 || allowedHosts.has(originHost) || isCloudRunPreview;
        if (!originAllowed) {
          return res.status(403).json({ ok: false, error: 'Cross-origin admin request rejected.' });
        }
      } catch {
        return res.status(403).json({ ok: false, error: 'Invalid origin header.' });
      }
    }

    // Note: Inside embedded iframes (e.g. AI Studio preview), Chromium sends
    // Sec-Fetch-Site: cross-site even on same-origin fetches. Only reject when
    // Origin is absent/unverified AND Sec-Fetch-Site is explicitly cross-site
    // on a non-preview host.
    const secFetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : '';
    if (secFetchSite === 'cross-site' && !originAllowed) {
      return res.status(403).json({ ok: false, error: 'Cross-site admin request rejected.' });
    }
    return next();
  };

  app.post('/api/staff/sync-accounts', requireAdminStaffControl, (req, res) => {
    const rawAccounts = Array.isArray(req.body?.accounts) ? req.body.accounts : null;
    if (!rawAccounts) {
      return res.status(400).json({ ok: false, error: 'accounts array is required.' });
    }
    const syncedCount = staffStore.syncAccounts(rawAccounts.slice(0, 100));
    return res.json({ ok: true, count: syncedCount });
  });

  app.post('/api/staff/sync-workspace', requireAdminStaffControl, (req, res) => {
    const result = staffStore.syncWorkspaceSnapshot({
      forms: Array.isArray(req.body?.forms) ? req.body.forms : undefined,
      minimalRecords: Array.isArray(req.body?.minimalRecords)
        ? req.body.minimalRecords
        : undefined,
      branding:
        req.body?.branding && typeof req.body.branding === 'object'
          ? req.body.branding
          : undefined,
    });
    return res.json({ ok: true, ...result });
  });

  app.get('/api/staff/workspace', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'Valid staff session token required.' });
    }
    const workspace = staffStore.getWorkspaceForSession(token);
    if (!workspace) {
      return res.status(403).json({ ok: false, error: 'Staff session is invalid or expired.' });
    }
    return res.json({ ok: true, ...workspace });
  });

  app.post('/api/staff/attendance', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'Valid staff session token required.' });
    }
    const update = staffStore.recordAttendanceForSession(token, {
      recordId: req.body?.recordId,
      formId: req.body?.formId,
      status: req.body?.status,
      method: req.body?.method,
      checkedInAt: req.body?.checkedInAt,
    });
    if (!update) {
      return res.status(403).json({ ok: false, error: 'Not authorized to update this attendance record.' });
    }
    return res.json({ ok: true, update });
  });

  app.post('/api/staff/forms', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'Valid staff session token required.' });
    }
    const saved = staffStore.upsertFormForSession(token, req.body?.form);
    if (!saved) {
      return res.status(403).json({ ok: false, error: 'Not authorized to save this form.' });
    }
    return res.json({ ok: true, form: saved });
  });

  app.get('/api/staff/pending-updates', requireAdminStaffControl, (_req, res) => {
    const updates = staffStore.consumePendingUpdates();
    return res.json({ ok: true, ...updates });
  });

  const resolveClientIp = (req: express.Request): string => {
    const xff = req.headers['x-forwarded-for'];
    const raw =
      typeof xff === 'string' && xff.trim()
        ? xff.split(',')[0].trim()
        : Array.isArray(xff) && xff[0]
          ? xff[0].trim()
          : req.ip || req.socket.remoteAddress || 'Unknown';
    if (raw.startsWith('::ffff:')) return raw.slice(7);
    if (raw === '::1') return '127.0.0.1';
    return raw.slice(0, 80);
  };

  app.get('/api/client-device-info', (req, res) => {
    return res.json({
      ok: true,
      ipAddress: resolveClientIp(req),
    });
  });

  app.post('/api/staff/login', (req, res) => {
    const clientIp = resolveClientIp(req);
    const now = Date.now();
    const record = staffLoginFailures.get(clientIp);
    if (record && record.resetAt > now && record.count >= 15) {
      return res.status(429).json({
        ok: false,
        error: 'Too many failed staff login attempts. Please wait a few minutes and try again.',
      });
    }

    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const requestedSessionId =
      typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined;
    const result = staffStore.login(username, passcode, {
      deviceInfo: req.body?.deviceInfo,
      clientIp,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '',
      sessionId: requestedSessionId,
    });
    if (!result.ok) {
      const nextCount = record && record.resetAt > now ? record.count + 1 : 1;
      staffLoginFailures.set(clientIp, { count: nextCount, resetAt: now + 5 * 60 * 1000 });
      return res.status(result.status).json({ ok: false, error: result.error });
    }
    staffLoginFailures.delete(clientIp);
    return res.json({
      ok: true,
      session: result.session,
      device: result.device,
      auditEntry: result.auditEntry,
    });
  });

  app.post('/api/staff/heartbeat', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return res.status(401).json({
        ok: false,
        revoked: true,
        error: 'This device was signed out by the Department Admin.',
      });
    }
    const hb = staffStore.heartbeat(
      token,
      req.body?.deviceInfo,
      resolveClientIp(req),
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : ''
    );
    if (!hb.ok) {
      return res.status(401).json({
        ok: false,
        revoked: true,
        error: 'This device was signed out by the Department Admin.',
      });
    }
    return res.json({ ok: true, active: true, device: hb.device });
  });

  app.get('/api/staff/devices', requireAdminStaffControl, (req, res) => {
    const staffId =
      typeof req.query.staffId === 'string' && req.query.staffId.trim()
        ? req.query.staffId.trim().slice(0, 120)
        : undefined;
    return res.json({
      ok: true,
      devices: staffStore.listActiveDevices(staffId),
    });
  });

  app.post('/api/staff/devices/:sessionId/revoke', requireAdminStaffControl, (req, res) => {
    const sessionId = typeof req.params.sessionId === 'string' ? req.params.sessionId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{6,80}$/.test(sessionId)) {
      return res.status(400).json({ ok: false, error: 'Invalid device session ID.' });
    }
    const adminName =
      typeof req.body?.adminName === 'string' ? req.body.adminName.trim().slice(0, 80) : undefined;
    const result = staffStore.revokeDeviceSession(sessionId, adminName);
    return res.json({ ok: true, ...result });
  });

  app.post('/api/staff/accounts/:staffId/revoke-all', requireAdminStaffControl, (req, res) => {
    const staffId = typeof req.params.staffId === 'string' ? req.params.staffId.trim() : '';
    if (!/^[a-zA-Z0-9._@-]{2,120}$/.test(staffId)) {
      return res.status(400).json({ ok: false, error: 'Invalid staff account ID.' });
    }
    const adminName =
      typeof req.body?.adminName === 'string' ? req.body.adminName.trim().slice(0, 80) : undefined;
    const result = staffStore.revokeAllDevicesForStaff(staffId, adminName);
    return res.json({ ok: true, ...result });
  });

  app.post('/api/staff/logout', (req, res) => {
    const headerToken = extractBearerToken(req.headers.authorization);
    const bodyToken = typeof req.body?.token === 'string' ? req.body.token : '';
    const token = headerToken || bodyToken;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    const auditEntry = staffStore.logout(token, reason);
    return res.json({ ok: true, auditEntry });
  });

  // === University-Level Administration & Department Portal Access API ===
  const requireUniversityAdminControl: express.RequestHandler = (req, res, next) => {
    const bearer = extractBearerToken(req.headers.authorization);
    if (bearer && (staffStore.verifySession(bearer) || universityStore.isActiveDepartmentToken(bearer))) {
      return res.status(403).json({
        ok: false,
        error: 'Only the University Administrator can manage university-level portal settings.',
      });
    }
    return requireAdminStaffControl(req, res, next);
  };

  app.post('/api/university/sync-registry', requireUniversityAdminControl, (req, res) => {
    const source =
      req.body?.registry && typeof req.body.registry === 'object' ? req.body.registry : req.body;
    const result = universityStore.syncRegistry({
      universityBranding:
        source?.universityBranding && typeof source.universityBranding === 'object'
          ? source.universityBranding
          : undefined,
      departments: Array.isArray(source?.departments) ? source.departments : undefined,
    });
    return res.json({ ok: true, ...result });
  });

  app.post('/api/university/department-login', (req, res) => {
    const clientIp = resolveClientIp(req);
    const now = Date.now();
    const record = deptLoginFailures.get(clientIp);
    if (record && record.resetAt > now && record.count >= 15) {
      return res.status(429).json({
        ok: false,
        error: 'Too many failed department login attempts. Please wait a few minutes and try again.',
      });
    }

    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined;
    const deviceInfo =
      req.body?.deviceInfo && typeof req.body.deviceInfo === 'object'
        ? req.body.deviceInfo
        : undefined;
    const result = universityStore.loginDepartment(email, password, {
      sessionId,
      deviceInfo,
      ipAddress: clientIp,
    });
    if (!result.ok) {
      const nextCount = record && record.resetAt > now ? record.count + 1 : 1;
      deptLoginFailures.set(clientIp, { count: nextCount, resetAt: now + 5 * 60 * 1000 });
      return res.status(result.status).json({ ok: false, error: result.error });
    }
    deptLoginFailures.delete(clientIp);
    return res.json({
      ok: true,
      session: result.session,
      department: result.department,
      universityBranding: result.universityBranding,
      device: result.device,
      auditEntry: result.auditEntry,
    });
  });

  app.get('/api/university/department-session', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return res.status(401).json({ ok: false, active: false, reason: 'invalid' });
    }
    const verified = universityStore.verifyDepartmentSession(token);
    if (!verified.ok) {
      return res.status(401).json({
        ok: false,
        active: false,
        reason: verified.reason,
        error:
          verified.reason === 'paused'
            ? 'This Department Portal was paused by University Administration.'
            : 'Department Portal credentials were updated by University Administration. Please sign in again.',
      });
    }
    return res.json({
      ok: true,
      active: true,
      session: verified.session,
      universityBranding: verified.universityBranding,
    });
  });

  app.post('/api/university/device-heartbeat', (req, res) => {
    const clientIp = resolveClientIp(req);
    const bearer = extractBearerToken(req.headers.authorization);
    const deviceInfo =
      req.body?.deviceInfo && typeof req.body.deviceInfo === 'object'
        ? req.body.deviceInfo
        : undefined;

    if (bearer && universityStore.isActiveDepartmentToken(bearer)) {
      const updated = universityStore.heartbeatDepartmentDevice(bearer, deviceInfo, clientIp);
      if (!updated) {
        return res.status(401).json({ ok: false, error: 'Department session is no longer active.' });
      }
      return res.json({ ok: true, device: updated });
    }

    // University Super Admin device heartbeat (requires admin control header)
    const portalRole = String(req.headers['x-deptos-admin'] || '').trim();
    if (portalRole !== '1') {
      return res.status(401).json({ ok: false, error: 'Authorized portal session required.' });
    }
    const sessionId =
      typeof req.body?.sessionId === 'string' && req.body.sessionId.trim()
        ? req.body.sessionId.trim()
        : '';
    if (!sessionId) {
      return res.status(400).json({ ok: false, error: 'Session ID is required.' });
    }
    const device = universityStore.heartbeatUniversityDevice({
      sessionId,
      actorId: typeof req.body?.actorId === 'string' ? req.body.actorId : 'university-admin',
      actorName: typeof req.body?.actorName === 'string' ? req.body.actorName : 'University Administrator',
      actorEmail: typeof req.body?.actorEmail === 'string' ? req.body.actorEmail : 'admin@university.edu',
      portalName: typeof req.body?.portalName === 'string' ? req.body.portalName : undefined,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : undefined,
      departmentName: typeof req.body?.departmentName === 'string' ? req.body.departmentName : undefined,
      signedInAt: typeof req.body?.signedInAt === 'string' ? req.body.signedInAt : undefined,
      deviceInfo,
      ipAddress: clientIp,
    });
    return res.json({ ok: true, device });
  });

  app.post('/api/university/device-logout', (req, res) => {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
    if (sessionId) {
      universityStore.removeUniversityDevice(sessionId);
    }
    return res.json({ ok: true });
  });

  app.get('/api/university/active-devices', (req, res) => {
    const bearer = extractBearerToken(req.headers.authorization);
    // Department Portal callers may inspect ONLY their own department's active devices & logs
    if (bearer && universityStore.isActiveDepartmentToken(bearer)) {
      const verified = universityStore.verifyDepartmentSession(bearer);
      if (!verified.ok) {
        return res.status(401).json({ ok: false, error: 'Department session expired.' });
      }
      const devices = universityStore.listActiveDevices({
        departmentId: verified.session.departmentId,
        includeUniversity: false,
      });
      const logs = universityStore.getAuditLogs(200, {
        workspaceId: verified.session.workspaceId,
        departmentName: verified.session.departmentName,
      });
      return res.json({ ok: true, devices, logs });
    }

    // Otherwise require University Super Admin
    const portalRole = String(req.headers['x-deptos-admin'] || '').trim();
    if (portalRole !== '1' || (bearer && staffStore.verifySession(bearer))) {
      return res.status(403).json({ ok: false, error: 'University administrator access required.' });
    }
    const workspaceId =
      typeof req.query.workspaceId === 'string' && req.query.workspaceId.trim()
        ? req.query.workspaceId.trim()
        : undefined;
    const includeUniversity = req.query.includeUniversity !== '0';
    const devices = universityStore.listActiveDevices({
      workspaceId,
      includeUniversity,
    });
    const logs = universityStore.getAuditLogs(
      250,
      workspaceId ? { workspaceId } : undefined
    );
    return res.json({ ok: true, devices, logs });
  });

  app.post('/api/university/devices/:sessionId/revoke', requireUniversityAdminControl, (req, res) => {
    const sessionId = typeof req.params.sessionId === 'string' ? req.params.sessionId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{6,80}$/.test(sessionId)) {
      return res.status(400).json({ ok: false, error: 'Invalid device session ID.' });
    }
    const adminName =
      typeof req.body?.adminName === 'string' ? req.body.adminName.trim().slice(0, 80) : undefined;
    const result = universityStore.revokeDeviceBySessionId(sessionId, adminName);
    return res.json(result);
  });

  app.post('/api/university/department-logout', (req, res) => {
    const token = extractBearerToken(req.headers.authorization) || (typeof req.body?.token === 'string' ? req.body.token : '');
    if (token) {
      universityStore.logoutDepartment(token);
    }
    return res.json({ ok: true });
  });

  app.post('/api/university/departments/:deptId/revoke-sessions', requireUniversityAdminControl, (req, res) => {
    const deptId = typeof req.params.deptId === 'string' ? req.params.deptId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{2,80}$/.test(deptId)) {
      return res.status(400).json({ ok: false, error: 'Invalid department ID.' });
    }
    const adminName =
      typeof req.body?.adminName === 'string' ? req.body.adminName.trim().slice(0, 80) : undefined;
    const revokedCount = universityStore.revokeDepartmentSessions(deptId, adminName);
    return res.json({ ok: true, revokedCount });
  });

  app.get('/api/university/workspaces/:workspaceId', (req, res) => {
    const workspaceId = typeof req.params.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{2,120}$/.test(workspaceId)) {
      return res.status(400).json({ ok: false, error: 'Invalid workspace ID.' });
    }
    const bearer = extractBearerToken(req.headers.authorization);
    if (bearer && universityStore.isActiveDepartmentToken(bearer)) {
      const verified = universityStore.verifyDepartmentSession(bearer);
      if (!verified.ok) {
        return res.status(401).json({ ok: false, error: 'Department session expired.' });
      }
      if (verified.session.workspaceId !== workspaceId) {
        return res.status(403).json({
          ok: false,
          error: 'Department portals can only access their own isolated workspace.',
        });
      }
      const data = universityStore.getWorkspaceSnapshot(workspaceId);
      return res.json({ ok: true, data });
    }
    return requireUniversityAdminControl(req, res, () => {
      const data = universityStore.getWorkspaceSnapshot(workspaceId);
      return res.json({ ok: true, data });
    });
  });

  app.put('/api/university/workspaces/:workspaceId', (req, res) => {
    const workspaceId = typeof req.params.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{2,120}$/.test(workspaceId)) {
      return res.status(400).json({ ok: false, error: 'Invalid workspace ID.' });
    }
    const rawData = req.body?.data && typeof req.body.data === 'object' ? req.body.data : req.body;
    if (!rawData || typeof rawData !== 'object') {
      return res.status(400).json({ ok: false, error: 'Workspace payload is required.' });
    }
    const bearer = extractBearerToken(req.headers.authorization);
    if (bearer && universityStore.isActiveDepartmentToken(bearer)) {
      const verified = universityStore.verifyDepartmentSession(bearer);
      if (!verified.ok) {
        return res.status(401).json({ ok: false, error: 'Department session expired.' });
      }
      if (verified.session.workspaceId !== workspaceId) {
        return res.status(403).json({
          ok: false,
          error: 'Department portals can only update their own isolated workspace.',
        });
      }
      const saved = universityStore.saveWorkspaceSnapshot(workspaceId, rawData);
      return res.json({ ok: true, updatedAt: saved.updatedAt });
    }
    return requireUniversityAdminControl(req, res, () => {
      const saved = universityStore.saveWorkspaceSnapshot(workspaceId, rawData);
      return res.json({ ok: true, updatedAt: saved.updatedAt });
    });
  });

  app.get('/api/staff/audit-logs', requireAdminStaffControl, (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 250, 1), 500);
    return res.json({
      ok: true,
      logs: staffStore.getAuditLogs(limit),
    });
  });

  app.post('/api/staff/audit-logs', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'Valid staff session token required.' });
    }
    const entry = staffStore.recordActivityForSession(token, {
      id: req.body?.id,
      action: req.body?.action,
      summary: req.body?.summary,
      targetId: req.body?.targetId,
      targetName: req.body?.targetName,
      meta: req.body?.meta,
    });
    if (!entry) {
      return res.status(403).json({ ok: false, error: 'Invalid session or audit payload.' });
    }
    return res.json({ ok: true, entry });
  });

  app.delete('/api/staff/audit-logs', requireAdminStaffControl, (_req, res) => {
    staffStore.clearAuditLogs();
    return res.json({ ok: true });
  });

  // Auto Link Shortener for participant form links (TinyURL -> is.gd -> built-in /f/:formId)
  app.post('/api/shorten-link', async (req, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      const rawFormId = typeof req.body?.formId === 'string' ? req.body.formId.trim() : '';
      const rawWorkspaceId =
        typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : undefined;

      if (!rawUrl || rawUrl.length > 2048) {
        return res.status(400).json({ ok: false, error: 'A valid URL is required.' });
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          return res.status(400).json({ ok: false, error: 'Only http(s) URLs are supported.' });
        }
      } catch {
        return res.status(400).json({ ok: false, error: 'Malformed URL.' });
      }

      const normalizedUrl = parsedUrl.toString();
      const cached = shortLinkCache.get(normalizedUrl);
      if (cached) {
        return res.json({
          ok: true,
          shortUrl: cached.shortUrl,
          longUrl: normalizedUrl,
          provider: cached.provider,
          shortened: cached.shortUrl.length < normalizedUrl.length,
        });
      }

      const safeFormId =
        /^[a-zA-Z0-9_-]{1,120}$/.test(rawFormId)
          ? rawFormId
          : (() => {
              const fromQuery = (parsedUrl.searchParams.get('form') || '').trim();
              return /^[a-zA-Z0-9_-]{1,120}$/.test(fromQuery) ? fromQuery : '';
            })();

      const builtinUrl = safeFormId
        ? buildInternalShortFormUrl(safeFormId, parsedUrl.origin, rawWorkspaceId)
        : normalizedUrl;

      // Try real external shorteners only for publicly routable URLs (never localhost/LAN)
      if (isPublicHttpUrl(normalizedUrl)) {
        const tryProvider = async (
          provider: 'tinyurl' | 'isgd',
          endpoint: string
        ): Promise<string | null> => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3500);
          try {
            const upstream = await fetch(endpoint, {
              method: 'GET',
              headers: {
                Accept: 'text/plain',
                'User-Agent': 'DeptOS-LinkShortener/1.0',
              },
              signal: controller.signal,
            });
            if (!upstream.ok) return null;
            const bodyText = (await upstream.text()).trim();
            const validated = validateShortenedUrl(bodyText);
            if (validated && validated.length < normalizedUrl.length) {
              shortLinkCache.set(normalizedUrl, { shortUrl: validated, provider });
              return validated;
            }
            return null;
          } catch {
            return null;
          } finally {
            clearTimeout(timer);
          }
        };

        const encodedTarget = encodeURIComponent(normalizedUrl);
        const tinyResult = await tryProvider(
          'tinyurl',
          `https://tinyurl.com/api-create.php?url=${encodedTarget}`
        );
        if (tinyResult) {
          return res.json({
            ok: true,
            shortUrl: tinyResult,
            longUrl: normalizedUrl,
            provider: 'tinyurl',
            shortened: true,
          });
        }

        const isgdResult = await tryProvider(
          'isgd',
          `https://is.gd/create.php?format=simple&url=${encodedTarget}`
        );
        if (isgdResult) {
          return res.json({
            ok: true,
            shortUrl: isgdResult,
            longUrl: normalizedUrl,
            provider: 'isgd',
            shortened: true,
          });
        }
      }

      // Built-in clean /f/:formId short path (works offline and on localhost)
      shortLinkCache.set(normalizedUrl, { shortUrl: builtinUrl, provider: 'builtin' });
      return res.json({
        ok: true,
        shortUrl: builtinUrl,
        longUrl: normalizedUrl,
        provider: 'builtin',
        shortened: builtinUrl.length < normalizedUrl.length,
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to shorten link.',
      });
    }
  });

  // Health check (exposes only provider status booleans, never secret values)
  app.get('/api/health', (_req, res) => {
    const geminiKey = process.env.GEMINI_API_KEY?.trim() || process.env.API_KEY?.trim();
    const provider = resolveActiveProvider({
      GROQ_API_KEY: process.env.GROQ_API_KEY,
      GEMINI_API_KEY: geminiKey,
    });
    res.json({
      ok: true,
      provider,
      hasGroqKey: Boolean(process.env.GROQ_API_KEY?.trim()),
      hasGeminiKey: Boolean(geminiKey),
    });
  });

  // 1. AI Conversational Form Generator (English & Roman Urdu)
  app.post('/api/gemini/generate-form', async (req, res) => {
    try {
      const { prompt, deptName, universityName, language } = req.body ?? {};
      if (!prompt || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000) {
        return res.status(400).json({ error: 'A valid prompt (1-8000 characters) is required.' });
      }

      const instruction = `You are DeptOS Form Architect for ${deptName || 'Operations'}, ${universityName || 'Organization'}.
The administrator may speak or type in English, Urdu, or Roman Urdu (e.g., "AI seminar ke liye registration form banao...").
Generate a complete, well-structured organizational form based on this request:
"${prompt.trim()}"
Preferred language hint: ${language || 'Auto-Detect'}.
Include appropriate fields (types must be one of: text, number, email, phone, dropdown, radio, date, file, location). Always include an Email field so certificates/passes can be emailed.
If the user mentions a participant limit or seat cap (e.g., "limit 50" or "max 100 seats"), set "maxResponses" to that number; otherwise null.
Also generate three polished group announcement messages (formal, friendly, urgent) ready for WhatsApp/Google Chat with a {{FORM_URL}} placeholder.
Return ONLY valid JSON matching this schema:
{
  "title": "string",
  "description": "string",
  "category": "string",
  "deadline": "YYYY-MM-DD",
  "maxResponses": null,
  "venue": "string",
  "fields": [{ "label": "string", "type": "text|number|email|phone|dropdown|radio|date|file|location", "required": true, "placeholder": "string", "options": ["string"] }],
  "announcements": { "formal": "string", "friendly": "string", "urgent": "string" }
}`;

      const hasGroq = Boolean(process.env.GROQ_API_KEY?.trim());
      const hasGemini = Boolean(getGeminiApiKey());

      if (hasGroq) {
        try {
          const text = await callGroqChat({
            models: [GROQ_MODELS.versatile, GROQ_MODELS.reasoning, GROQ_MODELS.fast],
            messages: [
              { role: 'system', content: 'You are a university departmental form schema architect. Output strict JSON only.' },
              { role: 'user', content: instruction },
            ],
            jsonMode: true,
            temperature: 0.25,
            maxTokens: 2500,
          });
          return res.json({ ...parseJsonFromModelText(text), generatedBy: 'groq' });
        } catch (groqErr) {
          console.warn('Groq generate-form failed, trying failover:', groqErr instanceof Error ? groqErr.message : groqErr);
        }
      }

      if (hasGemini) {
        try {
          const ai = getAiClient();
          const response = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: instruction,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  description: { type: Type.STRING },
                  category: { type: Type.STRING },
                  deadline: { type: Type.STRING, description: 'ISO date YYYY-MM-DD or clear deadline text' },
                  venue: { type: Type.STRING },
                  fields: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        label: { type: Type.STRING },
                        type: {
                          type: Type.STRING,
                          description: 'One of: text, number, email, phone, dropdown, radio, date, file, location',
                        },
                        required: { type: Type.BOOLEAN },
                        placeholder: { type: Type.STRING },
                        options: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                      required: ['label', 'type', 'required'],
                    },
                  },
                  announcements: {
                    type: Type.OBJECT,
                    properties: {
                      formal: { type: Type.STRING },
                      friendly: { type: Type.STRING },
                      urgent: { type: Type.STRING },
                    },
                    required: ['formal', 'friendly', 'urgent'],
                  },
                },
                required: ['title', 'description', 'fields', 'announcements'],
              },
            },
          });

          const parsed = parseJsonFromModelText(response.text ?? '{}');
          return res.json({ ...parsed, generatedBy: 'gemini' });
        } catch (geminiErr) {
          console.warn('Gemini generate-form failed, using deterministic local parser:', geminiErr instanceof Error ? geminiErr.message : geminiErr);
        }
      }

      // Guaranteed zero-downtime local natural-language parser fallback
      const localForm = parseFormPromptLocally({
        prompt: prompt.trim(),
        deptName: typeof deptName === 'string' ? deptName : undefined,
        universityName: typeof universityName === 'string' ? universityName : undefined,
      });
      return res.json(localForm);
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 2. High-Thinking Record & Sheet Data Insights
  app.post('/api/gemini/analyze-records', async (req, res) => {
    try {
      const { formTitle, fields, records } = req.body ?? {};
      if (!formTitle || typeof formTitle !== 'string' || !Array.isArray(records)) {
        return res.status(400).json({ error: 'formTitle and records array are required.' });
      }

      const analysisPrompt = `Analyze this university departmental form dataset thoroughly.
Form: ${formTitle}
Fields: ${JSON.stringify(fields ?? [])}
Records (${records.length} total): ${JSON.stringify(records.slice(0, 120))}

Identify:
1. Executive summary (2-3 crisp sentences)
2. Duplicate registrations (by Reg No, Email, Phone, or Name)
3. Missing required or incomplete fields
4. Semester/section/status distribution insights
5. Concrete recommended administrative actions

Return ONLY valid JSON:
{
  "summary": "string",
  "duplicates": ["string"],
  "missingFlags": ["string"],
  "executiveBullets": ["string"],
  "recommendations": ["string"]
}`;

      const provider = resolveActiveProvider({
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        GEMINI_API_KEY: getGeminiApiKey(),
      });

      if (provider === 'groq') {
        const text = await callGroqChat({
          models: [GROQ_MODELS.reasoning, GROQ_MODELS.versatile],
          messages: [
            { role: 'system', content: 'You are an expert university departmental data auditor. Output strict JSON only.' },
            { role: 'user', content: analysisPrompt },
          ],
          jsonMode: true,
          reasoningEffort: 'high',
          temperature: 0.2,
          maxTokens: 2400,
        });
        return res.json(parseJsonFromModelText(text));
      }

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: analysisPrompt,
        config: {
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.HIGH,
          },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              duplicates: { type: Type.ARRAY, items: { type: Type.STRING } },
              missingFlags: { type: Type.ARRAY, items: { type: Type.STRING } },
              executiveBullets: { type: Type.ARRAY, items: { type: Type.STRING } },
              recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['summary', 'duplicates', 'missingFlags', 'executiveBullets', 'recommendations'],
          },
        },
      });

      const parsed = parseJsonFromModelText(response.text ?? '{}');
      res.json(parsed);
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 3. Natural Language AI Filter for Records
  app.post('/api/gemini/filter-records', async (req, res) => {
    try {
      const { query, fields, records } = req.body ?? {};
      if (!query || typeof query !== 'string' || !Array.isArray(records)) {
        return res.status(400).json({ error: 'query and records array are required.' });
      }

      const compactRecords = records
        .slice(0, 200)
        .map((r: { id: string; status: string; data: Record<string, string> }) => ({
          id: r.id,
          status: r.status,
          data: r.data,
        }));

      const filterPrompt = `Filter the following student/department records strictly according to the user's natural language filter query (supports English and Roman Urdu).
Query: "${query.slice(0, 500)}"
Fields: ${JSON.stringify(fields ?? [])}
Records: ${JSON.stringify(compactRecords)}

Return ONLY valid JSON with matching record IDs and a 1-sentence plain-English explanation:
{ "matchedIds": ["id1"], "explanation": "string" }`;

      const provider = resolveActiveProvider({
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        GEMINI_API_KEY: getGeminiApiKey(),
      });

      if (provider === 'groq') {
        const text = await callGroqChat({
          models: [GROQ_MODELS.fast, GROQ_MODELS.versatile],
          messages: [
            { role: 'system', content: 'You filter structured student records accurately. Output strict JSON only.' },
            { role: 'user', content: filterPrompt },
          ],
          jsonMode: true,
          temperature: 0.1,
          maxTokens: 1200,
        });
        return res.json(parseJsonFromModelText(text));
      }

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: filterPrompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              matchedIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              explanation: { type: Type.STRING },
            },
            required: ['matchedIds', 'explanation'],
          },
        },
      });

      const parsed = parseJsonFromModelText(response.text ?? '{}');
      res.json(parsed);
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 4. Image-to-Sheet Scanner (Multimodal Vision)
  app.post('/api/gemini/scan-image', async (req, res) => {
    try {
      const { imageBase64, mimeType, targetFields } = req.body ?? {};
      if (!imageBase64 || typeof imageBase64 !== 'string') {
        return res.status(400).json({ error: 'imageBase64 is required.' });
      }
      const safeMime = sanitizeImageMimeType(mimeType);
      const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
      const fieldHint = Array.isArray(targetFields) && targetFields.length > 0
        ? `Try to map columns to these target fields where possible: ${targetFields.join(', ')}.`
        : 'Infer clean column headers (e.g., Full Name, Reg No, Semester, Section, Phone, Status).';

      const visionPrompt = `Extract all tabular rows from this handwritten attendance sheet, printed student roster, or ID card photo.
${fieldHint}
Return ONLY valid JSON:
{
  "documentType": "string",
  "confidenceNote": "string",
  "headers": ["string"],
  "rows": [["string"]]
}`;

      const provider = resolveActiveProvider({
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        GEMINI_API_KEY: getGeminiApiKey(),
      });

      if (provider === 'groq') {
        const text = await callGroqChat({
          models: [GROQ_MODELS.vision, GROQ_MODELS.visionFallback],
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: visionPrompt },
                { type: 'image_url', image_url: { url: `data:${safeMime};base64,${cleanBase64}` } },
              ],
            },
          ],
          jsonMode: true,
          temperature: 0.1,
          maxTokens: 2400,
        });
        return res.json(parseJsonFromModelText(text));
      }

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: safeMime,
                data: cleanBase64,
              },
            },
            {
              text: visionPrompt,
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              documentType: { type: Type.STRING },
              confidenceNote: { type: Type.STRING },
              headers: { type: Type.ARRAY, items: { type: Type.STRING } },
              rows: {
                type: Type.ARRAY,
                items: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
            },
            required: ['documentType', 'headers', 'rows'],
          },
        },
      });

      const parsed = parseJsonFromModelText(response.text ?? '{}');
      res.json(parsed);
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 4b. Universal Enterprise Document & Live Page Data Extractor (PDF, Image, Camera Page, Unstructured Word/Text)
  app.post('/api/extract/document-table', async (req, res) => {
    try {
      const { mode, fileName, mimeType, base64Data, rawText } = req.body ?? {};
      const safeMode = mode === 'camera-page' ? 'camera-page' : mode === 'text' ? 'text' : 'file';
      const safeFileName =
        typeof fileName === 'string'
          ? fileName.replace(/[^a-zA-Z0-9._\s-]/g, '').slice(0, 120)
          : 'Scanned Document';

      const ALLOWED_DOC_MIMES = new Set([
        'application/pdf',
        'image/png',
        'image/jpeg',
        'image/jpg',
        'image/webp',
      ]);

      const hasBinary = typeof base64Data === 'string' && base64Data.trim().length > 0;
      const hasText = typeof rawText === 'string' && rawText.trim().length > 0;

      if (!hasBinary && !hasText) {
        return res.status(400).json({ error: 'Provide either document/image data or extracted text to parse.' });
      }

      if (hasBinary && base64Data.length > 14_500_000) {
        return res.status(413).json({ error: 'File exceeds the 10 MB extraction limit. Please compress or split the document.' });
      }

      let normalizedMime = 'image/jpeg';
      if (hasBinary) {
        const candidateMime = typeof mimeType === 'string' ? mimeType.toLowerCase().trim() : '';
        if (!ALLOWED_DOC_MIMES.has(candidateMime)) {
          return res.status(400).json({
            error: 'Unsupported binary format. Supported formats for visual/PDF extraction: PDF, PNG, JPG, WEBP.',
          });
        }
        normalizedMime = candidateMime === 'image/jpg' ? 'image/jpeg' : candidateMime;
      }

      const extractionPrompt = `You are a precision institutional & enterprise table data extractor.
Source mode: ${safeMode === 'camera-page' ? 'Live camera photo of a printed or handwritten document/sheet page' : `Uploaded file (${safeFileName})`}.

CRITICAL ACCURACY & COLUMN ALIGNMENT RULES:
1. Extract EVERY real column header title EXACTLY verbatim as printed in the table's header row (including white text on dark/purple/blue header bars). NEVER invent generic names like "Column 1" or use spreadsheet letter headers ("A", "B", "C") when real column titles exist.
2. Ignore spreadsheet UI chrome: skip sheet tab titles (e.g. "Form_Responses"), column letters (A, B, C, D...), far-left row numbers (1, 2, 3...), and filter dropdown arrows.
3. STRICT SAME-COLUMN ALIGNMENT: Every single value in every row MUST stay strictly under the EXACT same column header shown in the image. Never shift values left or right when a cell is blank — output "" in that column position so all subsequent columns stay aligned.
4. Preserve exact spelling of names, registration/roll numbers, CNICs, phone/WhatsApp numbers, emails, departments, semesters, timestamps, marks, and statuses without summarizing or dropping rows.
5. Every row array MUST have the exact same length as the columns array.
6. For every column, choose the best matching field type from: "text", "number", "email", "phone", "date", "location".
7. Propose a concise, descriptive "tableTitle" based on the document heading or file name, and a "category" (e.g., "Event", "Seminar", "Attendance", "Registration", "Academic Record", "Imported Dataset").
8. Return STRICT JSON ONLY matching the schema.`;

      const ai = getAiClient();
      const parts: Array<
        | { inlineData: { mimeType: string; data: string } }
        | { text: string }
      > = [];

      if (hasBinary) {
        const cleanBase64 = base64Data.includes(',')
          ? base64Data.split(',')[1]
          : base64Data.trim();
        parts.push({
          inlineData: {
            mimeType: normalizedMime,
            data: cleanBase64,
          },
        });
      }

      if (hasText) {
        parts.push({
          text: `Document text content:\n---\n${rawText.trim().slice(0, 100_000)}\n---`,
        });
      }

      parts.push({ text: extractionPrompt });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              tableTitle: { type: Type.STRING },
              category: { type: Type.STRING },
              confidenceNote: { type: Type.STRING },
              columns: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING },
                    type: { type: Type.STRING },
                  },
                  required: ['label', 'type'],
                },
              },
              rows: {
                type: Type.ARRAY,
                items: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
            },
            required: ['tableTitle', 'columns', 'rows'],
          },
        },
      });

      const parsed = parseJsonFromModelText(response.text ?? '{}') as {
        tableTitle?: string;
        category?: string;
        confidenceNote?: string;
        columns?: Array<{ label?: string; type?: string }>;
        rows?: unknown[];
      };

      const VALID_TYPES = new Set(['text', 'number', 'email', 'phone', 'date', 'location']);
      const rawCols = Array.isArray(parsed.columns) ? parsed.columns.slice(0, 40) : [];
      const columns = rawCols
        .map((c, idx) => ({
          label: String(c?.label ?? '').trim().slice(0, 120) || `Column ${idx + 1}`,
          type: VALID_TYPES.has(String(c?.type ?? '')) ? String(c?.type) : 'text',
        }))
        .filter((c) => c.label.length > 0);

      const rawRows = Array.isArray(parsed.rows) ? parsed.rows.slice(0, 500) : [];
      const colCount = columns.length;
      const rows: string[][] = rawRows
        .filter((r): r is unknown[] => Array.isArray(r))
        .map((row) =>
          Array.from({ length: colCount }, (_, i) =>
            String(row[i] ?? '')
              .trim()
              .slice(0, 1000)
          )
        )
        .filter((row) => row.some((cell) => cell.length > 0));

      return res.json({
        tableTitle:
          String(parsed.tableTitle ?? '').trim().slice(0, 160) ||
          safeFileName.replace(/\.[^.]+$/, '') ||
          'Imported Table',
        category: String(parsed.category ?? '').trim().slice(0, 60) || 'Imported Dataset',
        confidenceNote: String(parsed.confidenceNote ?? '').trim().slice(0, 260),
        columns,
        rows,
      });
    } catch (err) {
      const formatted = formatAiError(err, 'gemini');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 5. Multi-turn Actionable Admin Copilot (with High Thinking Toggle, Google Search Grounding & Workspace Actions)
  app.post('/api/gemini/copilot', async (req, res) => {
    try {
      const {
        messages,
        contextSummary,
        highThinking,
        useGoogleSearch,
        conciseness,
        deptName,
        universityName,
      } = req.body ?? {};
      if (!Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({ error: 'messages array is required.' });
      }

      const styleInstruction =
        conciseness === 'concise'
          ? 'Keep responses brief, scannable, and executive (under 150 words unless drafting a formal letter).'
          : conciseness === 'detailed'
            ? 'Provide thorough, structured administrative detail with concrete breakdowns.'
            : 'Be clear, practical, and balanced in length.';

      const safeMessages = messages
        .slice(-20)
        .filter((m): m is { role: string; text: string } => Boolean(m && typeof m.text === 'string'));

      // Live Google Search Grounding path (must NOT set responseMimeType: application/json)
      if (useGoogleSearch) {
        const ai = getAiClient();
        const searchSystem = `You are the DeptOS Admin Copilot for ${deptName || 'Operations'}, ${universityName || 'Organization'} with live Google Search grounding enabled.
Answer using up-to-date, verified web facts combined with organizational context when relevant. Support English, Urdu, and Roman Urdu seamlessly.
${styleInstruction}

Current Organization Live Snapshot:
${typeof contextSummary === 'string' ? contextSummary.slice(0, 6000) : 'No records loaded.'}`;

        const contents = safeMessages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.text }],
        }));

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents,
          config: {
            systemInstruction: searchSystem,
            tools: [{ googleSearch: {} }],
          },
        });

        const { sources, searchQueries } = extractGroundingSources(
          response.candidates?.[0]?.groundingMetadata
        );

        return res.json({
          reply: (response.text ?? '').trim() || 'No grounded answer was returned. Please try rephrasing.',
          actions: [],
          sources,
          searchQueries,
          usedGoogleSearch: true,
          usedHighThinking: false,
          provider: 'gemini-search',
        });
      }

      const systemInstruction = `You are the DeptOS Admin Copilot for ${deptName || 'Operations'}, ${universityName || 'Organization'}.
You understand English, Urdu, and Roman Urdu seamlessly.
You help the administrator run forms, enforce limits, audit records & certificates, draft branded notices/letters/certificate email templates, and execute live workspace actions.
${styleInstruction}

When the user asks to perform an executable workspace action, return a valid JSON object with "reply" and optional "actions" array. Otherwise, return a valid JSON object with "reply" and "actions": [].
Supported action types:
1. {"type":"create_form","label":"Create form","payload":{"title":"string","description":"string","category":"string","deadline":"YYYY-MM-DD","maxResponses":50,"venue":"string"}}
2. {"type":"update_form_status","label":"Update form status","payload":{"formId":"exact_form_id","status":"Active|Paused|Closed"}}
3. {"type":"update_form_limit","label":"Update response limit","payload":{"formId":"exact_form_id","maxResponses":100}} (use null for Unlimited)
4. {"type":"filter_records","label":"Filter records","payload":{"formId":"exact_form_id","certificateFilter":"All|Sent|Pending|Failed|Not Enabled","statusFilter":"All|Verified|Pending|Flagged","duplicatesOnly":false,"search":"","explanation":"short reason"}}
5. {"type":"add_record","label":"Add candidate record","payload":{"formId":"exact_form_id","fullName":"string","email":"string","regNo":"string","semester":"string","status":"Verified|Pending"}}
6. {"type":"verify_records","label":"Verify records","payload":{"formId":"exact_form_id","recordName":"optional candidate name or empty for all pending","status":"Verified|Flagged"}}
7. {"type":"add_note","label":"Add quick note","payload":{"title":"string","content":"string","pinned":true}}
8. {"type":"add_contact","label":"Add contact","payload":{"name":"string","role":"string","whatsapp":"string","email":"string","category":"Faculty|Class Rep (CR)|Student Committee|Admin Staff"}}
9. {"type":"download_all_certificates","label":"Download all certificates","payload":{"formId":"exact_form_id","format":"pdf|zip","verifiedOnly":false}}
10. {"type":"navigate","label":"Open tab","payload":{"tab":"home|forms|records|tools|settings","subTab":"optional: certificates|qr-scanner|scanner|contacts|notes"}}

Always return strict JSON: {"reply": "your helpful concise spoken-friendly answer", "actions": []}

Current Organization Live Snapshot:
${typeof contextSummary === 'string' ? contextSummary.slice(0, 14000) : 'No records loaded.'}`;

      const provider = resolveActiveProvider({
        GROQ_API_KEY: process.env.GROQ_API_KEY,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY || process.env.API_KEY,
      });

      const parseCopilotPayload = (raw: string) => {
        try {
          const parsed = parseJsonFromModelText<{ reply?: string; actions?: unknown[] }>(raw);
          if (typeof parsed.reply === 'string') {
            return {
              reply: parsed.reply,
              actions: Array.isArray(parsed.actions) ? parsed.actions : [],
            };
          }
        } catch {
          // Plain text fallback if model responded outside JSON
        }
        return { reply: raw.trim(), actions: [] };
      };

      if (provider === 'groq') {
        const groqMsgs: GroqMessage[] = [
          { role: 'system', content: systemInstruction },
          ...safeMessages.map((m) => ({
            role: (m.role === 'assistant' ? 'assistant' : 'user') as 'assistant' | 'user',
            content: m.text.slice(0, 4000),
          })),
        ];

        const rawReply = await callGroqChat({
          models: highThinking
            ? [GROQ_MODELS.reasoning, GROQ_MODELS.versatile]
            : [GROQ_MODELS.versatile, GROQ_MODELS.reasoning],
          messages: groqMsgs,
          jsonMode: true,
          reasoningEffort: highThinking ? 'high' : 'low',
          temperature: 0.35,
          maxTokens: 2048,
        });

        const parsed = parseCopilotPayload(rawReply);
        return res.json({
          reply: parsed.reply,
          actions: parsed.actions,
          usedHighThinking: Boolean(highThinking),
          provider: 'groq',
        });
      }

      const ai = getAiClient();
      const contents = safeMessages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.text }],
      }));

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          thinkingConfig: {
            thinkingLevel: highThinking ? ThinkingLevel.HIGH : ThinkingLevel.LOW,
          },
        },
      });

      const parsed = parseCopilotPayload(response.text ?? '');
      res.json({
        reply: parsed.reply || 'I could not generate a response. Please try again.',
        actions: parsed.actions,
        usedHighThinking: Boolean(highThinking),
        provider: 'gemini',
      });
    } catch (err) {
      const formatted = formatAiError(err, 'gemini');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 5b. Multi-Turn Gemini Chatbot (SSE Streaming with model, role & live Google Search grounding)
  app.post('/api/gemini/chat', async (req, res) => {
    const {
      model: requestedModel,
      systemInstruction,
      history,
      message,
      useGoogleSearch = false,
      stream = true,
    } = req.body ?? {};

    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'A non-empty message is required.' });
    }

    const searchEnabled = Boolean(useGoogleSearch);
    // Google Search grounding runs on gemini-4-hydrogen
    const model = searchEnabled ? 'gemini-4-hydrogen' : sanitizeChatModel(requestedModel);
    const safeSystem =
      typeof systemInstruction === 'string' && systemInstruction.trim()
        ? systemInstruction.trim().slice(0, 4000)
        : 'You are a helpful, accurate university department AI assistant.';

    const safeHistory = Array.isArray(history)
      ? history
          .slice(-30)
          .filter(
            (m): m is { role: string; text: string } =>
              Boolean(m && typeof m.text === 'string' && m.text.trim())
          )
          .map((m) => ({
            role: m.role === 'assistant' || m.role === 'model' ? ('model' as const) : ('user' as const),
            parts: [{ text: m.text.slice(0, 12000) }],
          }))
      : [];

    try {
      const ai = getAiClient();
      const chatConfig = searchEnabled
        ? {
            systemInstruction: safeSystem,
            tools: [{ googleSearch: {} }],
          }
        : {
            systemInstruction: safeSystem,
          };

      const chat = ai.chats.create({
        model,
        history: safeHistory,
        config: chatConfig,
      });

      if (!stream) {
        const response: GenerateContentResponse = await chat.sendMessage({
          message: message.trim().slice(0, 12000),
        });
        const { sources, searchQueries } = extractGroundingSources(
          response.candidates?.[0]?.groundingMetadata
        );
        return res.json({
          text: response.text ?? '',
          model,
          sources,
          searchQueries,
          usedGoogleSearch: searchEnabled,
        });
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const streamResponse = await chat.sendMessageStream({
        message: message.trim().slice(0, 12000),
      });

      let fullText = '';
      let latestGroundingMeta: unknown = null;
      for await (const chunk of streamResponse) {
        const c = chunk as GenerateContentResponse;
        const meta = c.candidates?.[0]?.groundingMetadata;
        if (meta) {
          latestGroundingMeta = meta;
        }
        const delta = c.text ?? '';
        if (delta) {
          fullText += delta;
          res.write(`data: ${JSON.stringify({ delta })}\n\n`);
        }
      }

      const { sources, searchQueries } = extractGroundingSources(latestGroundingMeta);
      res.write(
        `data: ${JSON.stringify({
          done: true,
          model,
          text: fullText,
          sources,
          searchQueries,
          usedGoogleSearch: searchEnabled,
        })}\n\n`
      );
      res.end();
    } catch (err) {
      const formatted = formatAiError(err, 'gemini');
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ error: formatted.message, status: formatted.status })}\n\n`);
        res.end();
      } else {
        res.status(formatted.status).json({ error: formatted.message });
      }
    }
  });

  // 5b-2. Dedicated Live Google Search Grounding Endpoint (gemini-4-hydrogen + googleSearch)
  app.post('/api/gemini/search', async (req, res) => {
    try {
      const { query, systemInstruction } = req.body ?? {};
      if (!query || typeof query !== 'string' || !query.trim() || query.length > 4000) {
        return res.status(400).json({ error: 'A valid search query (1–4000 characters) is required.' });
      }

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: query.trim(),
        config: {
          ...(typeof systemInstruction === 'string' && systemInstruction.trim()
            ? { systemInstruction: systemInstruction.trim().slice(0, 2000) }
            : {}),
          tools: [{ googleSearch: {} }],
        },
      });

      const { sources, searchQueries } = extractGroundingSources(
        response.candidates?.[0]?.groundingMetadata
      );

      return res.json({
        text: (response.text ?? '').trim(),
        sources,
        searchQueries,
        model: 'gemini-4-hydrogen',
        usedGoogleSearch: true,
      });
    } catch (err) {
      const formatted = formatAiError(err, 'gemini');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 5c. Create & Edit Images Studio (gemini-nano-banana-2.1)
  app.post('/api/gemini/image', async (req, res) => {
    try {
      const { prompt, aspectRatio, imageSize, sourceImageBase64, sourceImageMimeType } = req.body ?? {};
      if (!prompt || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) {
        return res.status(400).json({ error: 'A prompt (1–2000 characters) is required.' });
      }

      const safeAspect = sanitizeAspectRatio(aspectRatio);
      const safeSize = sanitizeImageSize(imageSize);
      const parts: Array<
        | { text: string }
        | { inlineData: { data: string; mimeType: string } }
      > = [];

      let mode: 'create' | 'edit' = 'create';
      if (typeof sourceImageBase64 === 'string' && sourceImageBase64.trim()) {
        mode = 'edit';
        const safeMime = sanitizeImageMimeType(sourceImageMimeType);
        const cleanBase64 = sourceImageBase64.includes(',')
          ? sourceImageBase64.split(',')[1]
          : sourceImageBase64;
        parts.push({
          inlineData: {
            data: cleanBase64,
            mimeType: safeMime,
          },
        });
      }
      parts.push({ text: prompt.trim() });

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-nano-banana-2.1',
        contents: { parts },
        config: {
          imageConfig: {
            aspectRatio: safeAspect,
            imageSize: safeSize,
          },
        },
      });

      let imageDataUrl = '';
      const captionParts: string[] = [];
      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data && !imageDataUrl) {
          const mime = part.inlineData.mimeType ?? 'image/png';
          imageDataUrl = `data:${mime};base64,${part.inlineData.data}`;
        } else if (part.text) {
          captionParts.push(part.text.trim());
        }
      }

      if (!imageDataUrl) {
        return res.status(422).json({
          error:
            captionParts.join(' ') ||
            'The model did not return an image. Please refine your prompt and try again.',
        });
      }

      return res.json({
        imageDataUrl,
        caption: captionParts.join(' ').trim(),
        model: 'gemini-nano-banana-2.1',
        mode,
        aspectRatio: safeAspect,
        imageSize: safeSize,
      });
    } catch (err) {
      const formatted = formatAiError(err, 'gemini');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 6. Groq Whisper Voice Transcription (uses server-side GROQ_API_KEY only)
  app.post('/api/groq/transcribe', async (req, res) => {
    try {
      const apiKey = process.env.GROQ_API_KEY?.trim();
      if (!apiKey) {
        return res.status(400).json({
          error: 'GROQ_API_KEY is not configured. Add GROQ_API_KEY in Settings > Secrets.',
        });
      }

      const { audioBase64, mimeType, language } = req.body ?? {};
      if (!audioBase64 || typeof audioBase64 !== 'string') {
        return res.status(400).json({ error: 'audioBase64 is required.' });
      }
      const cleanBase64 = audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64;
      const audioBuffer = Buffer.from(cleanBase64, 'base64');
      if (audioBuffer.length === 0 || audioBuffer.length > 10 * 1024 * 1024) {
        return res.status(400).json({ error: 'Audio payload must be between 1 byte and 10 MB.' });
      }

      const allowedAudioMimes = new Set([
        'audio/webm',
        'audio/ogg',
        'audio/mp4',
        'audio/mpeg',
        'audio/wav',
      ]);
      const safeMime =
        typeof mimeType === 'string' && allowedAudioMimes.has(mimeType.split(';')[0].toLowerCase())
          ? mimeType.split(';')[0].toLowerCase()
          : 'audio/webm';
      const ext = safeMime.split('/')[1] || 'webm';

      const formData = new FormData();
      formData.append('file', new Blob([audioBuffer], { type: safeMime }), `voice.${ext}`);
      formData.append('model', GROQ_MODELS.whisper);
      if (language === 'Urdu') {
        formData.append('language', 'ur');
      } else if (language === 'English') {
        formData.append('language', 'en');
      }

      const upstream = await fetch(GROQ_TRANSCRIBE_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: formData,
      });

      const payload = (await upstream.json().catch(() => ({}))) as {
        text?: string;
        error?: { message?: string };
      };
      if (!upstream.ok) {
        throw new Error(payload.error?.message || `Groq Whisper HTTP ${upstream.status}`);
      }

      return res.json({ text: (payload.text || '').trim(), provider: 'groq' });
    } catch (err) {
      const formatted = formatAiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 7. Google Apps Script Webhook Proxy (strictly validates HTTPS script.google.com/macros/ URL)
  app.post('/api/apps-script-proxy', async (req, res) => {
    try {
      const { webhookUrl, scriptUrl, action, payload } = req.body ?? {};
      const targetUrl = webhookUrl || scriptUrl;
      if (!isAllowedAppsScriptUrl(targetUrl)) {
        return res.status(400).json({
          error: 'Invalid Apps Script URL. It must be an HTTPS URL on script.google.com/macros/.',
        });
      }
      const outboundBody =
        action && payload && typeof payload === 'object' && !('action' in (payload as Record<string, unknown>))
          ? { action, ...(payload as Record<string, unknown>) }
          : (payload ?? {});
      const upstream = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(outboundBody),
        redirect: 'follow',
      });
      const text = await upstream.text();
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        // Return plain text if script returned HTML/text
      }
      res.status(upstream.ok ? 200 : sanitizeProxySafeHttpStatus(upstream.status)).json({ ok: upstream.ok, data });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to reach Google Apps Script webhook.',
      });
    }
  });

  // 8. Universal External Backend Connector Proxy (Webhook / Firebase REST / Supabase REST)
  // Enforces strict HTTPS-only public host validation to block loopback, private, and metadata IPs.
  app.post('/api/connector-proxy', async (req, res) => {
    try {
      const { endpointUrl, payload, authHeader, method } = req.body ?? {};
      if (!isSafeExternalConnectorUrl(endpointUrl)) {
        return res.status(400).json({
          error: 'Invalid connector URL. Must be a public HTTPS URL (no localhost or private IPs).',
        });
      }
      const safeMethod = method === 'PUT' ? 'PUT' : 'POST';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (typeof authHeader === 'string' && authHeader.trim() && authHeader.length < 512) {
        headers.Authorization = authHeader.trim();
      }
      const upstream = await fetch(endpointUrl.trim(), {
        method: safeMethod,
        headers,
        body: JSON.stringify(payload ?? {}),
        redirect: 'manual',
      });
      const text = await upstream.text();
      let data: unknown = text.slice(0, 8000);
      try {
        data = JSON.parse(text);
      } catch {
        // Keep text snippet
      }
      res.status(upstream.ok ? 200 : sanitizeProxySafeHttpStatus(upstream.status)).json({ ok: upstream.ok, data });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to reach external connector endpoint.',
      });
    }
  });

  // 8B. Brevo Bulk Email & Campaign REST v3 API (server-side only; reads BREVO_API_KEY from process.env)
  const BREVO_API_BASE = 'https://api.brevo.com/v3';
  const getBrevoApiKey = (): string => process.env.BREVO_API_KEY?.trim() || '';

  async function callBrevoApi<T = Record<string, unknown>>(
    endpointPath: string,
    options: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown } = {}
  ): Promise<{ ok: boolean; status: number; data: T }> {
    const apiKey = getBrevoApiKey();
    if (!apiKey) {
      return {
        ok: false,
        status: 400,
        data: { message: 'Email service is not configured on the server.' } as T,
      };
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
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { message: text.slice(0, 400) };
    }
    return {
      ok: upstream.ok,
      status: upstream.status,
      data: parsed as T,
    };
  }

  async function callBrevoApiWithRetry<T = Record<string, unknown>>(
    endpointPath: string,
    options: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown } = {},
    maxRetries = 1
  ): Promise<{ ok: boolean; status: number; data: T }> {
    let last = await callBrevoApi<T>(endpointPath, options);
    for (let attempt = 0; attempt < maxRetries; attempt += 1) {
      if (last.ok) return last;
      const isTransient = last.status === 429 || (last.status >= 500 && last.status <= 504);
      if (!isTransient) return last;
      await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
      last = await callBrevoApi<T>(endpointPath, options);
    }
    return last;
  }

  interface BrevoSenderCatalog {
    fetchedAt: number;
    senders: Array<{ id: number; name: string; email: string; active: boolean }>;
    authenticatedDomains: string[];
    accountEmail: string;
    accountName: string;
  }

  let cachedBrevoCatalog: BrevoSenderCatalog | null = null;

  async function getBrevoVerifiedCatalog(forceRefresh = false): Promise<BrevoSenderCatalog> {
    if (
      !forceRefresh &&
      cachedBrevoCatalog &&
      Date.now() - cachedBrevoCatalog.fetchedAt < 60_000
    ) {
      return cachedBrevoCatalog;
    }

    const [sendersRes, domainsRes, accountRes] = await Promise.all([
      callBrevoApi<{
        senders?: Array<{ id?: number; name?: string; email?: string; active?: boolean }>;
      }>('/senders'),
      callBrevoApi<{
        domains?: Array<{ domain_name?: string; authenticated?: boolean; verified?: boolean }>;
      }>('/senders/domains'),
      callBrevoApi<{ email?: string; companyName?: string }>('/account'),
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
      cachedBrevoCatalog = catalog;
    }
    return catalog;
  }

  async function resolveBrevoSender(requested?: {
    name?: string;
    email?: string;
  }): Promise<ResolvedVerifiedSenderResult> {
    const catalog = await getBrevoVerifiedCatalog(false);
    const verifiedList: BrevoVerifiedSenderInput[] = catalog.senders;
    return resolveVerifiedBrevoSender({
      requestedEmail: requested?.email,
      requestedName: requested?.name,
      envSenderEmail: process.env.BREVO_SENDER_EMAIL,
      envSenderName: process.env.BREVO_SENDER_NAME,
      verifiedSenders: verifiedList,
      authenticatedDomains: catalog.authenticatedDomains,
      accountEmail: catalog.accountEmail,
      accountName: catalog.accountName,
    });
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

  let cachedHostedEmailLogoUrl: string | null = null;
  let hostedEmailLogoAttemptedAt = 0;

  /**
   * Mirrors the official University seal once into the mail service's global image CDN
   * so Gmail, Outlook, and Apple Mail proxies load it reliably at low latency.
   * Always falls back cleanly to DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL (HTTP 200 PNG).
   */
  async function resolveHostedEmailLogoUrl(): Promise<string> {
    if (cachedHostedEmailLogoUrl) return cachedHostedEmailLogoUrl;
    const now = Date.now();
    if (now - hostedEmailLogoAttemptedAt < 10 * 60 * 1000) {
      return DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL;
    }
    hostedEmailLogoAttemptedAt = now;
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
        cachedHostedEmailLogoUrl = hosted;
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

  app.get('/api/brevo/status', async (req, res) => {
    try {
      const configured = Boolean(getBrevoApiKey());
      const envSenderEmail = String(process.env.BREVO_SENDER_EMAIL || '').trim();
      const envSenderName = String(process.env.BREVO_SENDER_NAME || '').trim();
      if (!configured) {
        return res.json({
          configured: false,
          connected: false,
          senders: [],
          defaultSenderEmail: '',
          defaultSenderName: envSenderName,
          message:
            'Email delivery service is not configured on the server yet.',
        });
      }

      const forceRefresh = req.query.refresh === '1';
      const [accountRes, catalog] = await Promise.all([
        callBrevoApi<{
          email?: string;
          firstName?: string;
          lastName?: string;
          companyName?: string;
          plan?: Array<{ type?: string; credits?: number; creditsType?: string }>;
          message?: string;
        }>('/account'),
        getBrevoVerifiedCatalog(forceRefresh),
      ]);

      if (!accountRes.ok) {
        return res.status(200).json({
          configured: true,
          connected: false,
          senders: [],
          defaultSenderEmail: '',
          defaultSenderName: envSenderName,
          message:
            accountRes.data?.message ||
            'Email service credentials could not be verified.',
        });
      }

      const activePlan = Array.isArray(accountRes.data?.plan) ? accountRes.data.plan[0] : undefined;
      const resolvedDefault = resolveVerifiedBrevoSender({
        envSenderEmail,
        envSenderName,
        verifiedSenders: catalog.senders,
        authenticatedDomains: catalog.authenticatedDomains,
        accountEmail: accountRes.data?.email || catalog.accountEmail,
        accountName: accountRes.data?.companyName || catalog.accountName,
      });

      res.json({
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
    } catch (err) {
      res.status(500).json({
        configured: Boolean(getBrevoApiKey()),
        connected: false,
        senders: [],
        error: err instanceof Error ? err.message : 'Unable to check email service status.',
      });
    }
  });

  app.post('/api/brevo/send-single', async (req, res) => {
    try {
      if (!getBrevoApiKey()) {
        return res.status(400).json({
          error: 'Email service is not configured on the server.',
        });
      }
      const { to, sender, replyTo, subject, htmlContent, textContent, attachments, tags } =
        req.body ?? {};
      const toEmail = String(to?.email || '').trim().toLowerCase();
      if (!isValidEmailAddress(toEmail)) {
        return res.status(400).json({ error: 'Recipient email address is invalid.' });
      }
      const cleanSubject = sanitizeEmailHeaderText(subject || '', 220);
      if (!cleanSubject) {
        return res.status(400).json({ error: 'Email subject is required.' });
      }
      if (typeof htmlContent !== 'string' || !htmlContent.trim() || htmlContent.length > 500_000) {
        return res.status(400).json({ error: 'Valid email HTML content is required.' });
      }

      const senderResolution = await resolveBrevoSender(sender);
      if (!senderResolution.sender) {
        return res.status(400).json({
          error:
            'No verified sender email found. Verify a sender email in your mail service settings first.',
        });
      }

      const validatedAttachments: BrevoAttachmentInput[] = [];
      if (Array.isArray(attachments)) {
        if (attachments.length > 3) {
          return res.status(400).json({ error: 'Maximum 3 attachments per email.' });
        }
        for (const att of attachments) {
          const check = validateBrevoAttachment(att);
          if (!check.ok) {
            return res.status(400).json({ error: check.error });
          }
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
      const finalAttachments: BrevoAttachmentInput[] = [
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
      if (effectiveReplyTo) {
        payload.replyTo = effectiveReplyTo;
      }
      if (finalAttachments.length > 0) {
        payload.attachment = finalAttachments;
      }
      if (cleanTags.length > 0) {
        payload.tags = cleanTags;
      }

      const upstream = await callBrevoApiWithRetry<{ messageId?: string; message?: string }>(
        '/smtp/email',
        {
          method: 'POST',
          body: payload,
        },
        1
      );

      if (!upstream.ok) {
        return res.status(sanitizeProxySafeHttpStatus(upstream.status)).json({
          error: upstream.data?.message || `Email delivery was rejected (HTTP ${upstream.status}).`,
        });
      }

      res.json({
        ok: true,
        messageId: upstream.data?.messageId || '',
        sender: senderResolution.sender,
        replyTo: effectiveReplyTo,
        senderWarning: senderResolution.warning || undefined,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Email dispatch failed.',
      });
    }
  });

  app.post('/api/brevo/send-batch', async (req, res) => {
    try {
      if (!getBrevoApiKey()) {
        return res.status(400).json({
          error: 'Email service is not configured on the server.',
        });
      }
      const { sender, replyTo, defaultSubject, defaultHtmlContent, versions, attachments, tags } =
        req.body ?? {};
      if (!Array.isArray(versions) || versions.length === 0) {
        return res.status(400).json({ error: 'At least one recipient message version is required.' });
      }
      if (versions.length > 200) {
        return res.status(400).json({ error: 'Maximum 200 recipients per batch chunk.' });
      }

      const senderResolution = await resolveBrevoSender(sender);
      if (!senderResolution.sender) {
        return res.status(400).json({
          error:
            'No verified sender email found. Verify a sender email in your mail service settings first.',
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

      for (const v of versions) {
        const email = String(v?.email || '').trim().toLowerCase();
        if (!isValidEmailAddress(email)) {
          skippedResults.push({
            email: email || '(empty)',
            ok: false,
            error: 'Invalid recipient email address.',
          });
          continue;
        }
        const subject = sanitizeEmailHeaderText(v?.subject || defaultSubject || '', 220);
        const htmlContent = String(v?.htmlContent || defaultHtmlContent || '').trim();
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
          name: sanitizeEmailHeaderText(v?.name || '', 120) || undefined,
          subject,
          htmlContent,
        });
      }

      if (cleanVersions.length === 0) {
        return res.status(400).json({
          error: 'No valid recipient email entries in batch.',
          results: skippedResults,
        });
      }

      const validatedAttachments: BrevoAttachmentInput[] = [];
      if (Array.isArray(attachments)) {
        if (attachments.length > 2) {
          return res.status(400).json({ error: 'Maximum 2 shared attachments in batch mode.' });
        }
        for (const att of attachments) {
          const check = validateBrevoAttachment(att);
          if (!check.ok) {
            return res.status(400).json({ error: check.error });
          }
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

      // Helper for resilient per-recipient delivery (used whenever attachments are present,
      // for 1 recipient, or as automatic fallback if Brevo rejects a messageVersions chunk).
      const sendIndividually = async (): Promise<BatchRecipientResult[]> => {
        return runWithConcurrency(preparedVersions, 4, async (entry) => {
          const mergedAttachments: BrevoAttachmentInput[] = [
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
            error: singleRes.data?.message || `Email delivery was rejected (HTTP ${singleRes.status}).`,
          };
        });
      };

      // Brevo's messageVersions does NOT reliably support attachments; use per-recipient delivery directly.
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
          const perRecipientResults: BatchRecipientResult[] = [
            ...cleanVersions.map((entry, idx) => ({
              email: entry.email,
              ok: true,
              messageId: messageIds[idx] || '',
            })),
            ...skippedResults,
          ];
          return res.json({
            ok: true,
            partial: skippedResults.length > 0,
            sentCount: cleanVersions.length,
            failedCount: skippedResults.length,
            messageIds,
            results: perRecipientResults,
            sender: senderResolution.sender,
            senderWarning: senderResolution.warning || undefined,
          });
        }
        // If Brevo rejected the whole batch chunk (e.g. one invalid/blocked address), fall back to
        // individual sends so every valid recipient still gets their email!
      }

      const individualResults = await sendIndividually();
      const allResults = [...individualResults, ...skippedResults];
      const sentResults = allResults.filter((r) => r.ok);
      const failedResults = allResults.filter((r) => !r.ok);

      if (sentResults.length === 0) {
        return res.status(400).json({
          ok: false,
          sentCount: 0,
          failedCount: failedResults.length,
          results: allResults,
          error: failedResults[0]?.error || 'Batch email delivery failed.',
        });
      }

      res.json({
        ok: true,
        partial: failedResults.length > 0,
        sentCount: sentResults.length,
        failedCount: failedResults.length,
        messageIds: sentResults.map((r) => r.messageId || '').filter(Boolean),
        results: allResults,
        sender: senderResolution.sender,
        senderWarning: senderResolution.warning || undefined,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Batch email request failed.',
      });
    }
  });

  app.post('/api/brevo/campaign', async (req, res) => {
    try {
      if (!getBrevoApiKey()) {
        return res.status(400).json({
          error: 'Email service is not configured on the server.',
        });
      }
      const { name, subject, sender, htmlContent, recipients, scheduledAt, sendNow, listIds } =
        req.body ?? {};
      const cleanName = sanitizeEmailHeaderText(name || subject || 'Portal Campaign', 120);
      const cleanSubject = sanitizeEmailHeaderText(subject || '', 220);
      if (!cleanSubject || typeof htmlContent !== 'string' || !htmlContent.trim()) {
        return res.status(400).json({ error: 'Campaign subject and HTML content are required.' });
      }
      const senderResolution = await resolveBrevoSender(sender);
      if (!senderResolution.sender) {
        return res.status(400).json({
          error:
            'No verified sender email found. Verify a sender email in your mail service settings first.',
        });
      }

      let targetListIds: number[] = Array.isArray(listIds)
        ? listIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
        : [];

      // If no existing Brevo listIds supplied, auto-create a Brevo list and populate contacts
      if (targetListIds.length === 0) {
        const cleanRecipients = Array.isArray(recipients)
          ? recipients
              .filter((r) => isValidEmailAddress(r?.email || ''))
              .slice(0, 5000)
              .map((r) => ({
                email: String(r.email).trim().toLowerCase(),
                attributes: {
                  FIRSTNAME: sanitizeEmailHeaderText(r?.name || '', 80),
                },
              }))
          : [];

        if (cleanRecipients.length === 0) {
          return res.status(400).json({
            error: 'Provide at least one valid recipient or contact list ID to create a campaign.',
          });
        }

        // Fetch or create folderId 1 (default folder)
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
          return res.status(sanitizeProxySafeHttpStatus(listRes.status)).json({
            error: listRes.data?.message || 'Could not create recipient list.',
          });
        }
        const newListId = listRes.data.id;

        if (cleanRecipients.length <= 50) {
          // Synchronous contact upsert guarantees contacts are immediately present in the list before sendNow!
          const upsertResults = await runWithConcurrency(cleanRecipients, 5, async (contact) => {
            return callBrevoApiWithRetry<{ id?: number; message?: string }>(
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
            );
          });
          const syncedCount = upsertResults.filter((r) => r.ok || r.status === 204).length;
          if (syncedCount === 0) {
            return res.status(400).json({
              error:
                upsertResults[0]?.data?.message ||
                'Could not add recipients to the contact list.',
            });
          }
        } else {
          // Async bulk import for 50+ recipients — wait for import process to complete!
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
            return res.status(sanitizeProxySafeHttpStatus(importRes.status)).json({
              error: importRes.data?.message || 'Could not import recipients into contact list.',
            });
          }
          if (importRes.data?.processId) {
            for (let poll = 0; poll < 15; poll += 1) {
              await new Promise((r) => setTimeout(r, 1000));
              const procRes = await callBrevoApi<{ status?: string }>(
                `/processes/${importRes.data.processId}`
              );
              const status = String(procRes.data?.status || '').toLowerCase();
              if (status === 'completed' || status === 'failed') break;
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
      if (effectiveReplyTo?.email) {
        campaignPayload.replyTo = effectiveReplyTo.email;
      }
      if (typeof scheduledAt === 'string' && scheduledAt.trim()) {
        campaignPayload.scheduledAt = sanitizeEmailHeaderText(scheduledAt, 40);
      }

      const campRes = await callBrevoApi<{ id?: number; message?: string }>('/emailCampaigns', {
        method: 'POST',
        body: campaignPayload,
      });
      if (!campRes.ok || !campRes.data?.id) {
        return res.status(sanitizeProxySafeHttpStatus(campRes.status)).json({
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
          return res.status(sanitizeProxySafeHttpStatus(sendRes.status)).json({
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

      res.json({
        ok: true,
        campaignId: campRes.data.id,
        listIds: targetListIds,
        scheduledAt: campaignPayload.scheduledAt || null,
        dispatchedNow,
        sender: senderResolution.sender,
        senderWarning: senderResolution.warning || undefined,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Email campaign creation failed.',
      });
    }
  });

  // 9. Cross-Account Public Forms & Submissions Persistence API
  app.put('/api/public-forms/:formId', (req, res) => {
    try {
      const formId = req.params.formId;
      const { workspaceId, form, branding } = req.body ?? {};
      if (!form || typeof form !== 'object' || form.id !== formId) {
        return res.status(400).json({ error: 'Form payload id must match route formId.' });
      }
      const saved = sharedFormStore.upsertPublicForm({
        workspaceId: String(workspaceId || ''),
        form,
        branding,
      });
      res.json(saved);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to publish form.';
      const status = msg.includes('different workspace') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.delete('/api/public-forms/:formId', (req, res) => {
    const workspaceId = typeof req.query.orgId === 'string' ? req.query.orgId : '';
    const deleted = sharedFormStore.deleteForm(workspaceId, req.params.formId);
    if (workspaceId) {
      certificateStore.deleteCertificate(workspaceId, req.params.formId);
    }
    res.json({ ok: deleted });
  });

  // 9b. Strictly Form-Scoped Online Certificate Persistence (never shared across forms)
  app.get('/api/certificates/:workspaceId/:formId', (req, res) => {
    const workspaceId = typeof req.params.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
    const formId = typeof req.params.formId === 'string' ? req.params.formId.trim() : '';
    const record = certificateStore.getCertificate(workspaceId, formId);
    if (!record) {
      return res.json({ ok: true, found: false });
    }
    return res.json({
      ok: true,
      found: true,
      workspaceId: record.workspaceId,
      formId: record.formId,
      savedAt: record.savedAt,
      certificateConfig: record.certificateConfig,
    });
  });

  app.put('/api/certificates/:workspaceId/:formId', (req, res) => {
    try {
      const workspaceId = typeof req.params.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
      const formId = typeof req.params.formId === 'string' ? req.params.formId.trim() : '';
      const bearer = extractBearerToken(req.headers.authorization);
      if (bearer && universityStore.isActiveDepartmentToken(bearer)) {
        const verified = universityStore.verifyDepartmentSession(bearer);
        if (!verified.ok || verified.session.workspaceId !== workspaceId) {
          return res.status(403).json({ ok: false, error: 'Unauthorized workspace certificate write.' });
        }
      } else if (bearer && staffStore.verifySession(bearer)) {
        // Authorized staff session
      } else if (req.headers['x-requested-with'] !== 'DeptOS-Admin') {
        return res.status(403).json({ ok: false, error: 'Unauthorized certificate save request.' });
      }
      const cfg = req.body?.certificateConfig;
      const saved = certificateStore.saveCertificate({
        workspaceId,
        formId,
        certificateConfig: cfg,
      });
      return res.json(saved);
    } catch (err) {
      return res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to save certificate online.',
      });
    }
  });

  app.delete('/api/certificates/:workspaceId/:formId', (req, res) => {
    const workspaceId = typeof req.params.workspaceId === 'string' ? req.params.workspaceId.trim() : '';
    const formId = typeof req.params.formId === 'string' ? req.params.formId.trim() : '';
    const bearer = extractBearerToken(req.headers.authorization);
    if (bearer && universityStore.isActiveDepartmentToken(bearer)) {
      const verified = universityStore.verifyDepartmentSession(bearer);
      if (!verified.ok || verified.session.workspaceId !== workspaceId) {
        return res.status(403).json({ ok: false, error: 'Unauthorized workspace certificate delete.' });
      }
    } else if (bearer && staffStore.verifySession(bearer)) {
      // Authorized staff session
    } else if (req.headers['x-requested-with'] !== 'DeptOS-Admin') {
      return res.status(403).json({ ok: false, error: 'Unauthorized certificate delete request.' });
    }
    const deleted = certificateStore.deleteCertificate(workspaceId, formId);
    return res.json({ ok: true, deleted });
  });

  app.get('/api/public-forms/:formId', (req, res) => {
    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : undefined;
    const found = sharedFormStore.getPublicForm(req.params.formId, orgId);
    if (!found) {
      if (req.query.optional === '1') {
        return res.json({ found: false });
      }
      return res.status(404).json({ error: 'Form not found or not published.' });
    }
    res.json({ found: true, ...found });
  });

  app.post('/api/public-forms/:formId/submissions', (req, res) => {
    const orgId =
      typeof req.body?.orgId === 'string'
        ? req.body.orgId
        : typeof req.query.orgId === 'string'
          ? req.query.orgId
          : undefined;
    const result = sharedFormStore.submitPublicEntry({
      formId: req.params.formId,
      orgId,
      data: req.body?.data,
      attachments: req.body?.attachments,
    });
    if (!result.ok) {
      return res.status(result.status).json({
        error: result.error,
        fieldErrors: result.fieldErrors,
      });
    }
    res.status(201).json(result);
  });

  app.get('/api/public-submissions', (req, res) => {
    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : '';
    const formId = typeof req.query.formId === 'string' ? req.query.formId : undefined;
    if (!orgId) {
      return res.status(400).json({ error: 'orgId query parameter is required.' });
    }
    const records = sharedFormStore.listWorkspaceSubmissions(orgId, formId);
    res.json({ ok: true, records });
  });

  app.get('/api/verify/:recordId', (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const verified = sharedFormStore.verifyRecord(req.params.recordId, code);
    if (!verified) {
      return res.status(404).json({ error: 'Verification entry not found.' });
    }
    res.json({ ok: true, ...verified });
  });

  // 10. Secure Google Form Public Schema Scraper & Google Sheet Responses Scraper
  const isAllowedGoogleScrapeRedirect = (targetUrl: string, allowGoogleUserContent = false): boolean => {
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol !== 'https:') return false;
      if (parsed.username || parsed.password) return false;
      if (parsed.port && parsed.port !== '443') return false;
      const host = parsed.hostname.toLowerCase();
      if (host === 'docs.google.com' || host === 'forms.gle') return true;
      if (allowGoogleUserContent && host.endsWith('.googleusercontent.com')) return true;
      return false;
    } catch {
      return false;
    }
  };

  const fetchAllowlistedGoogleUrl = async (
    initialUrl: string,
    allowGoogleUserContent = false
  ): Promise<{ finalUrl: string; status: number; contentType: string; text: string }> => {
    let currentUrl = initialUrl;
    for (let hop = 0; hop < 4; hop += 1) {
      if (!isAllowedGoogleScrapeRedirect(currentUrl, allowGoogleUserContent)) {
        throw new Error('Blocked redirect to non-Google host.');
      }
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      try {
        const upstream = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; DeptOS-FormSync/1.0)',
            Accept: 'text/html,text/csv,application/xhtml+xml;q=0.9,*/*;q=0.8',
          },
        });
        if (upstream.status >= 300 && upstream.status < 400) {
          const location = upstream.headers.get('location');
          if (!location) {
            throw new Error('Google returned an incomplete redirect.');
          }
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        const rawText = await upstream.text();
        if (rawText.length > 2_500_000) {
          throw new Error('Google response exceeded maximum allowed size (2.5 MB).');
        }
        return {
          finalUrl: currentUrl,
          status: upstream.status,
          contentType: upstream.headers.get('content-type') || '',
          text: rawText,
        };
      } finally {
        clearTimeout(timeoutId);
      }
    }
    throw new Error('Too many redirects while contacting Google.');
  };

  app.post('/api/google-forms/scrape', async (req, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      const validated = validateGoogleFormUrl(rawUrl);
      if (!validated.ok || !validated.normalizedUrl) {
        return res.status(400).json({ error: validated.error || 'Invalid Google Form URL.' });
      }

      const fetched = await fetchAllowlistedGoogleUrl(validated.normalizedUrl, false);
      if (fetched.status >= 400) {
        return res.status(sanitizeProxySafeHttpStatus(fetched.status)).json({
          error: `Google Form could not be loaded (HTTP ${fetched.status}). Ensure the form is published and accessible.`,
        });
      }

      if (
        fetched.text.includes('accounts.google.com/v3/signin') ||
        fetched.text.includes('ServiceLogin')
      ) {
        return res.status(403).json({
          error:
            'This Google Form requires Google account sign-in to view. Sign in with Google above or disable "Limit to 1 response / Restrict to organization" to scrape it publicly.',
        });
      }

      const schema = parseGoogleFormPublicHtml(fetched.text, fetched.finalUrl || validated.normalizedUrl);
      if (validated.apiFormId && !schema.apiFormId) {
        schema.apiFormId = validated.apiFormId;
      }

      return res.json({
        ok: true,
        schema,
      });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to scrape Google Form structure.',
      });
    }
  });

  app.post('/api/google-forms/scrape-responses', async (req, res) => {
    try {
      const rawSheetUrl = typeof req.body?.sheetUrl === 'string' ? req.body.sheetUrl.trim() : '';
      const rawCsvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';

      if (rawCsvText.trim()) {
        if (rawCsvText.length > 2_500_000) {
          return res.status(400).json({ error: 'CSV payload is too large (max 2.5 MB).' });
        }
        const responses = parseCsvToTitledResponses(rawCsvText);
        return res.json({ ok: true, source: 'csv', responses });
      }

      const validated = validateGoogleSheetUrl(rawSheetUrl);
      if (!validated.ok || !validated.csvExportUrl) {
        return res.status(400).json({
          error: validated.error || 'Provide a valid Google Sheets URL or CSV response data.',
        });
      }

      const fetched = await fetchAllowlistedGoogleUrl(validated.csvExportUrl, true);
      if (fetched.status >= 400) {
        return res.status(sanitizeProxySafeHttpStatus(fetched.status)).json({
          error: `Could not read Google Sheet (HTTP ${fetched.status}). Make sure the Sheet is shared as "Anyone with link can view" or sign in with Google.`,
        });
      }

      if (
        fetched.contentType.includes('text/html') ||
        fetched.text.trimStart().startsWith('<!DOCTYPE html') ||
        fetched.text.trimStart().startsWith('<html')
      ) {
        return res.status(403).json({
          error:
            'This Google Sheet is private. Either click "Sign in with Google" to pull private Sheet data directly, or set Sheet sharing to "Anyone with the link → Viewer" for scraper access.',
        });
      }

      const responses = parseCsvToTitledResponses(fetched.text);
      return res.json({
        ok: true,
        source: 'google-sheet-csv',
        spreadsheetId: validated.spreadsheetId,
        normalizedUrl: validated.normalizedUrl,
        responses,
      });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to scrape Google Sheet responses.',
      });
    }
  });

  // Prevent any unmatched /api/* route from falling through to HTML SPA index.html
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Requested route not found.' });
  });

  // Built-in short form URL redirector (/f/:formId -> /?form=:formId)
  app.get('/f/:formId', (req, res) => {
    const rawId = String(req.params.formId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(rawId)) {
      return res.redirect(302, '/');
    }
    const rawOrg = typeof req.query.o === 'string' ? req.query.o.trim() : typeof req.query.org === 'string' ? req.query.org.trim() : '';
    const safeOrg = /^[a-zA-Z0-9_-]{1,80}$/.test(rawOrg) ? `&org=${encodeURIComponent(rawOrg)}` : '';
    return res.redirect(302, `/?form=${encodeURIComponent(rawId)}${safeOrg}`);
  });

  // Mount Vite dev middleware or static dist
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);

  // Real-time Gemini 3.8 Live Voice WebSocket Bridge (/ws/gemini-live)
  const liveWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (url.pathname === '/ws/gemini-live') {
        liveWss.handleUpgrade(request, socket, head, (ws) => {
          liveWss.emit('connection', ws, request);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  liveWss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    let closed = false;

    const safeSend = (payload: Record<string, unknown>) => {
      if (!closed && clientWs.readyState === 1) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const closeLiveSession = () => {
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore cleanup errors
        }
        liveSession = null;
      }
    };

    clientWs.on('message', async (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString()) as {
          type?: string;
          audio?: string;
          text?: string;
          voiceName?: string;
          systemInstruction?: string;
        };

        if (msg.type === 'start') {
          closeLiveSession();
          const ai = getAiClient();
          const voiceName = sanitizeLiveVoice(msg.voiceName);
          const systemInstruction =
            typeof msg.systemInstruction === 'string' && msg.systemInstruction.trim()
              ? msg.systemInstruction.trim().slice(0, 3000)
              : 'You are the DeptOS Live Voice Assistant. Respond concisely, warmly, and clearly in spoken conversational style.';

          liveSession = await ai.live.connect({
            model: 'gemini-3.8-live',
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              systemInstruction,
              inputAudioTranscription: {},
              outputAudioTranscription: {},
            },
            callbacks: {
              onopen: () => {
                safeSend({ type: 'ready', model: 'gemini-3.8-live', voiceName });
              },
              onmessage: (message: LiveServerMessage) => {
                const content = message.serverContent;
                if (content?.inputTranscription?.text) {
                  safeSend({ type: 'inputTranscript', text: content.inputTranscription.text });
                }
                if (content?.outputTranscription?.text) {
                  safeSend({ type: 'outputTranscript', text: content.outputTranscription.text });
                }
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    safeSend({ type: 'audio', data: part.inlineData.data });
                  }
                }
                if (content?.interrupted) {
                  safeSend({ type: 'interrupted' });
                }
                if (content?.turnComplete) {
                  safeSend({ type: 'turnComplete' });
                }
              },
              onerror: (e: ErrorEvent) => {
                safeSend({
                  type: 'error',
                  error: e?.message || 'Gemini Live connection encountered an error.',
                });
              },
              onclose: () => {
                safeSend({ type: 'closed' });
              },
            },
          });
          return;
        }

        if (msg.type === 'audio' && typeof msg.audio === 'string' && liveSession) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
          return;
        }

        if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim() && liveSession) {
          liveSession.sendRealtimeInput({
            text: msg.text.trim().slice(0, 2000),
          });
          return;
        }

        if (msg.type === 'stop') {
          closeLiveSession();
          safeSend({ type: 'closed' });
        }
      } catch (err) {
        const formatted = formatAiError(err, 'gemini');
        safeSend({ type: 'error', error: formatted.message });
      }
    });

    clientWs.on('close', () => {
      closed = true;
      closeLiveSession();
    });

    clientWs.on('error', () => {
      closed = true;
      closeLiveSession();
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`DeptOS server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start DeptOS server:', err);
  process.exit(1);
});

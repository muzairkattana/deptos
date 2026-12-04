/**
 * Pure mail transport configuration, bidirectional routing resolver,
 * and structured Brevo connection error classifier.
 * Supports:
 *  1) Brevo REST API v3 (xkeysib-... key) — fast HTTPS route (serverless-preferred on Vercel)
 *  2) Brevo SMTP Relay (smtp-relay.brevo.com:587 + xsmtpsib-... key) — STARTTLS relay
 *
 * Keeps all secrets strictly in server-side environment variables and never exposes keys.
 */

export interface MailEnvInput {
  BREVO_API_KEY?: string;
  BREVO_SMTP_HOST?: string;
  BREVO_SMTP_PORT?: string;
  BREVO_SMTP_USER?: string;
  BREVO_SMTP_KEY?: string;
  BREVO_SENDER_EMAIL?: string;
  BREVO_SENDER_NAME?: string;
  BREVO_TRANSPORT?: string;
  VERCEL?: string;
}

export interface ResolvedMailTransportConfig {
  hasRestApiKey: boolean;
  restApiKey: string;
  hasSmtpConfig: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpUserIsExplicit: boolean;
  smtpKey: string;
  senderEmail: string;
  senderName: string;
  mode: 'api_and_smtp' | 'api' | 'smtp' | 'none';
  primaryTransport: 'smtp' | 'api' | 'none';
  transportPreference: 'auto' | 'api' | 'smtp';
  isVercelRuntime: boolean;
  misplacedSmtpKeyWarning?: string;
  smtpUserFallbackWarning?: string;
}

export type MailConnectionErrorCode =
  | 'ok'
  | 'ip_blocked_525'
  | 'rest_ip_blocked'
  | 'smtp_unactivated_502'
  | 'invalid_login_535'
  | 'missing_smtp_user'
  | 'not_configured'
  | 'network_timeout'
  | 'unknown';

export interface MailErrorGuidance {
  code: MailConnectionErrorCode;
  headline: string;
  explanation: string;
  fixSteps: string[];
  extractedIp?: string;
}

export const DEFAULT_BREVO_SMTP_HOST = 'smtp-relay.brevo.com';
export const DEFAULT_BREVO_SMTP_PORT = 587;
export const DEFAULT_BREVO_SMTP_USER = 'c6b2ac001@smtp-brevo.com';
export const DEFAULT_UNIVERSITY_SENDER_EMAIL = '23mdbcs468@uetmardan.edu.pk';

export const VERCEL_MAIL_ENV_TEMPLATE = [
  '# Paste in Vercel -> Project -> Settings -> Environment Variables -> Import .env',
  '# Fill in your new Brevo account keys below (never commit real keys to GitHub)',
  'BREVO_API_KEY=',
  'BREVO_SMTP_HOST=smtp-relay.brevo.com',
  'BREVO_SMTP_PORT=587',
  'BREVO_SMTP_USER=',
  'BREVO_SMTP_KEY=',
  'BREVO_TRANSPORT=auto',
  'BREVO_SENDER_EMAIL=23mdbcs468@uetmardan.edu.pk',
  'BREVO_SENDER_NAME=Department of Computer Science — UET Mardan',
].join('\n');

export function isBrevoSmtpKeyFormat(value?: string): boolean {
  return /^xsmtpsib-/i.test(String(value || '').trim());
}

export function isBrevoRestApiKeyFormat(value?: string): boolean {
  return /^xkeysib-/i.test(String(value || '').trim());
}

export function maskEmailLoginHint(login?: string): string {
  const clean = String(login || '').trim().toLowerCase();
  if (!clean) return '';
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return clean.slice(0, 3) + '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx);
  const prefix = local.slice(0, Math.min(3, local.length));
  return `${prefix}***${domain}`;
}

export function resolveMailTransportConfig(env: MailEnvInput): ResolvedMailTransportConfig {
  const rawApiKey = String(env.BREVO_API_KEY || '').trim();
  const rawSmtpKey = String(env.BREVO_SMTP_KEY || '').trim();
  const rawSmtpUser = String(env.BREVO_SMTP_USER || '').trim();
  const rawHost = String(env.BREVO_SMTP_HOST || '').trim();
  const rawPort = Number.parseInt(String(env.BREVO_SMTP_PORT || '').trim(), 10);
  const rawSenderEmail = String(env.BREVO_SENDER_EMAIL || '').trim().toLowerCase();
  const senderName = String(env.BREVO_SENDER_NAME || '').trim();
  const rawTransport = String(env.BREVO_TRANSPORT || '').trim().toLowerCase();
  const transportPreference: ResolvedMailTransportConfig['transportPreference'] =
    rawTransport === 'api' || rawTransport === 'smtp' ? rawTransport : 'auto';
  const isVercelRuntime = env.VERCEL === '1' || String(env.VERCEL || '').toLowerCase() === 'true';

  // If someone pasted an xsmtpsib-... SMTP relay key into BREVO_API_KEY, treat it safely as SMTP key
  const apiKeyIsActuallySmtp = isBrevoSmtpKeyFormat(rawApiKey);
  const restApiKey = apiKeyIsActuallySmtp ? '' : rawApiKey;
  const smtpKey = rawSmtpKey || (apiKeyIsActuallySmtp ? rawApiKey : '');

  const smtpHost = rawHost || DEFAULT_BREVO_SMTP_HOST;
  const smtpPort =
    Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535
      ? rawPort
      : DEFAULT_BREVO_SMTP_PORT;

  const smtpUserIsExplicit = Boolean(rawSmtpUser);
  const smtpUser = rawSmtpUser || (smtpKey ? DEFAULT_BREVO_SMTP_USER : '');
  const senderEmail = rawSenderEmail || DEFAULT_UNIVERSITY_SENDER_EMAIL;

  const hasRestApiKey = Boolean(restApiKey);
  const hasSmtpConfig = Boolean(smtpUser && smtpKey && smtpHost);

  let mode: ResolvedMailTransportConfig['mode'] = 'none';
  if (hasRestApiKey && hasSmtpConfig) {
    mode = 'api_and_smtp';
  } else if (hasSmtpConfig) {
    mode = 'smtp';
  } else if (hasRestApiKey) {
    mode = 'api';
  }

  let primaryTransport: ResolvedMailTransportConfig['primaryTransport'] = 'none';
  if (mode === 'api_and_smtp') {
    if (transportPreference === 'api') {
      primaryTransport = 'api';
    } else if (transportPreference === 'smtp') {
      primaryTransport = 'smtp';
    } else {
      // On Vercel serverless runtimes, HTTPS REST API v3 avoids rotating-IP SMTP blocks
      // while automatically failing over to SMTP Relay if needed.
      primaryTransport = isVercelRuntime ? 'api' : 'smtp';
    }
  } else if (hasSmtpConfig) {
    primaryTransport = 'smtp';
  } else if (hasRestApiKey) {
    primaryTransport = 'api';
  }

  const smtpUserFallbackWarning =
    Boolean(smtpKey) && !smtpUserIsExplicit
      ? 'BREVO_SMTP_USER is not explicitly set in server environment variables; falling back to the previous default login. If you switched Brevo accounts, set BREVO_SMTP_USER to your new account’s SMTP Login.'
      : undefined;

  return {
    hasRestApiKey,
    restApiKey,
    hasSmtpConfig,
    smtpHost,
    smtpPort,
    smtpUser,
    smtpUserIsExplicit,
    smtpKey,
    senderEmail,
    senderName,
    mode,
    primaryTransport,
    transportPreference,
    isVercelRuntime,
    misplacedSmtpKeyWarning: undefined,
    smtpUserFallbackWarning,
  };
}

/**
 * Detects Brevo / Sendinblue SMTP relay 502 5.7.0 "Your SMTP account is not yet activated"
 * rejections so the server can immediately fail over to an activated REST API v3 key.
 */
export function isSmtpAccountUnactivatedError(errMessage?: string): boolean {
  const msg = String(errMessage || '').toLowerCase();
  return (
    msg.includes('not yet activated') ||
    msg.includes('502 5.7.0') ||
    msg.includes('smtp account is not') ||
    msg.includes('request activation')
  );
}

/**
 * Detects Brevo Authorized IPs blocking on SMTP (525 5.7.1 Unauthorized IP address)
 * or REST API v3 ("unrecognised IP address ...").
 */
export function isIpBlockedMailError(errMessage?: string): boolean {
  const msg = String(errMessage || '').toLowerCase();
  return (
    msg.includes('525 5.7.1') ||
    msg.includes('unauthorized ip') ||
    msg.includes('unrecognised ip') ||
    msg.includes('unrecognized ip') ||
    msg.includes('authorized ips') ||
    msg.includes('ip address is not allowed')
  );
}

/**
 * Detects invalid SMTP login/password (535) or invalid REST API key (401 key not found).
 */
export function isInvalidLoginMailError(errMessage?: string): boolean {
  const msg = String(errMessage || '').toLowerCase();
  if (isIpBlockedMailError(msg) || isSmtpAccountUnactivatedError(msg)) return false;
  return (
    msg.includes('535') ||
    msg.includes('authentication failed') ||
    msg.includes('invalid login') ||
    msg.includes('key not found') ||
    msg.includes('invalid api key') ||
    msg.includes('api key is not enabled')
  );
}

/**
 * Permanent auth/IP/activation rejections that should immediately fail over to the backup
 * channel rather than retrying the same blocked channel.
 */
export function isNonRetryableMailAuthError(errMessage?: string): boolean {
  return (
    isIpBlockedMailError(errMessage) ||
    isSmtpAccountUnactivatedError(errMessage) ||
    isInvalidLoginMailError(errMessage)
  );
}

export function extractBlockedIpFromMessage(errMessage?: string): string | undefined {
  const match = String(errMessage || '').match(
    /\b((?:\d{1,3}\.){3}\d{1,3}|(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4})\b/i
  );
  return match ? match[1] : undefined;
}

export function classifyMailConnectionError(
  errMessage?: string,
  channel: 'smtp' | 'api' = 'smtp'
): MailErrorGuidance {
  const raw = String(errMessage || '').trim();
  const lower = raw.toLowerCase();
  const extractedIp = extractBlockedIpFromMessage(raw);

  if (!raw) {
    return {
      code: 'ok',
      headline: 'Connected and ready',
      explanation: 'Channel verified successfully.',
      fixSteps: [],
    };
  }

  if (isIpBlockedMailError(raw)) {
    const isRest = channel === 'api' || lower.includes('unrecognised ip') || lower.includes('unrecognized ip');
    return {
      code: isRest ? 'rest_ip_blocked' : 'ip_blocked_525',
      headline: isRest
        ? 'Brevo Authorized IP Blocking rejected this cloud IP (REST API)'
        : 'Brevo Authorized IP Blocking rejected Vercel’s IP (525 5.7.1)',
      explanation:
        'Every new Brevo account enables "Blocking of unknown IP addresses" by default. Because Vercel runs on rotating cloud servers, Brevo rejects logins until Authorized IP blocking is deactivated.',
      fixSteps: [
        'Log in to your new Brevo account → click your profile name (top right) → Security → Authorized IPs.',
        'Under "Blocking of unknown IP addresses" (API keys and SMTP keys), click Deactivate.',
        'In Vercel → Project Settings → Environment Variables, confirm BREVO_API_KEY, BREVO_SMTP_USER, and BREVO_SMTP_KEY all belong to the new Brevo account, then Redeploy.',
        'Return here and click Re-Test Connection to confirm both channels are ready without sending a student email.',
      ],
      extractedIp,
    };
  }

  if (isSmtpAccountUnactivatedError(raw)) {
    return {
      code: 'smtp_unactivated_502',
      headline: 'SMTP Relay is awaiting activation on this Brevo account (502 5.7.0)',
      explanation:
        'Brevo has not activated Transactional/SMTP sending on this new account yet, so SMTP Relay rejects outgoing mail.',
      fixSteps: [
        'Open your Brevo dashboard → Transactional → Email and complete account/SMTP activation (or reply to Brevo’s activation check).',
        'Add an already-activated BREVO_API_KEY (xkeysib-...) in Vercel Environment Variables so this portal automatically fails over to REST API v3.',
        'Click Re-Test Connection once activated or after redeploying Vercel.',
      ],
    };
  }

  if (isInvalidLoginMailError(raw)) {
    return {
      code: 'invalid_login_535',
      headline: 'Brevo login or key mismatch (535 / Invalid Credentials)',
      explanation:
        'The configured SMTP Login or API/SMTP key was rejected. This usually happens when switching Brevo accounts if BREVO_SMTP_USER still holds the previous account’s login.',
      fixSteps: [
        'In Brevo → SMTP & API → SMTP tab, copy the exact Login (example: xxxxx@smtp-brevo.com) and generate a fresh SMTP key (xsmtpsib-...).',
        'In Brevo → SMTP & API → API Keys tab, generate a fresh REST API v3 key (xkeysib-...).',
        'Update BREVO_SMTP_USER, BREVO_SMTP_KEY, and BREVO_API_KEY together in Vercel Environment Variables, save, and Redeploy.',
      ],
    };
  }

  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound')
  ) {
    return {
      code: 'network_timeout',
      headline: 'Temporary network timeout reaching Brevo',
      explanation:
        'The serverless host could not complete the handshake before timing out. Automatic failover will route through the backup channel when available.',
      fixSteps: [
        'Click Re-Test Connection in a few seconds.',
        'Verify BREVO_SMTP_HOST is smtp-relay.brevo.com and BREVO_SMTP_PORT is 587 (or 2525).',
        'Ensure BREVO_API_KEY is also configured in Vercel so HTTPS REST API v3 can handle delivery automatically.',
      ],
    };
  }

  return {
    code: 'unknown',
    headline: 'Mail channel verification failed',
    explanation: raw,
    fixSteps: [
      'Confirm your Brevo keys and verified sender email in Vercel Environment Variables.',
      'Check Brevo → Security → Authorized IPs is deactivated for Vercel serverless deployments.',
      'Click Re-Test Connection after saving changes.',
    ],
  };
}

export function formatFriendlySmtpError(errMessage?: string): string {
  const raw = String(errMessage || '').trim();
  if (isIpBlockedMailError(raw)) {
    return 'Brevo blocked this server IP (525 5.7.1 Unauthorized IP address). In Brevo, open Security → Authorized IPs and click Deactivate on "Blocking of unknown IP addresses", verify BREVO_SMTP_USER matches your new account in Vercel, then re-test.';
  }
  if (isSmtpAccountUnactivatedError(raw)) {
    return 'Your SMTP Relay account is not activated by the mail provider yet (502 5.7.0). Activate Transactional/SMTP on that account, or add an already-activated BREVO_API_KEY in Vercel Environment Variables for instant automatic delivery.';
  }
  if (isInvalidLoginMailError(raw)) {
    return 'Brevo rejected the SMTP login/key (535 Invalid login). Confirm BREVO_SMTP_USER and BREVO_SMTP_KEY in Vercel both match your new Brevo account, then redeploy.';
  }
  return raw || 'SMTP delivery failed.';
}

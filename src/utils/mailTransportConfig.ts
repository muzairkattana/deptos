/**
 * Pure mail transport configuration & credential resolver supporting both:
 *  1) Brevo SMTP Relay (smtp-relay.brevo.com:587 + xsmtpsib-... key) — PRIMARY when configured
 *  2) Brevo REST API v3 (xkeysib-... key) — fallback & future-scheduled campaigns
 *
 * Keeps all secrets strictly in server-side environment variables and automatically
 * detects if an SMTP key (xsmtpsib-...) was placed into BREVO_API_KEY.
 */

export interface MailEnvInput {
  BREVO_API_KEY?: string;
  BREVO_SMTP_HOST?: string;
  BREVO_SMTP_PORT?: string;
  BREVO_SMTP_USER?: string;
  BREVO_SMTP_KEY?: string;
  BREVO_SENDER_EMAIL?: string;
  BREVO_SENDER_NAME?: string;
}

export interface ResolvedMailTransportConfig {
  hasRestApiKey: boolean;
  restApiKey: string;
  hasSmtpConfig: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpKey: string;
  senderEmail: string;
  senderName: string;
  mode: 'api_and_smtp' | 'api' | 'smtp' | 'none';
  primaryTransport: 'smtp' | 'api' | 'none';
  misplacedSmtpKeyWarning?: string;
}

export const DEFAULT_BREVO_SMTP_HOST = 'smtp-relay.brevo.com';
export const DEFAULT_BREVO_SMTP_PORT = 587;
export const DEFAULT_BREVO_SMTP_USER = 'c6b2ac001@smtp-brevo.com';
export const DEFAULT_UNIVERSITY_SENDER_EMAIL = '23mdbcs468@uetmardan.edu.pk';

export function isBrevoSmtpKeyFormat(value?: string): boolean {
  return /^xsmtpsib-/i.test(String(value || '').trim());
}

export function isBrevoRestApiKeyFormat(value?: string): boolean {
  return /^xkeysib-/i.test(String(value || '').trim());
}

export function resolveMailTransportConfig(env: MailEnvInput): ResolvedMailTransportConfig {
  const rawApiKey = String(env.BREVO_API_KEY || '').trim();
  const rawSmtpKey = String(env.BREVO_SMTP_KEY || '').trim();
  const rawSmtpUser = String(env.BREVO_SMTP_USER || '').trim();
  const rawHost = String(env.BREVO_SMTP_HOST || '').trim();
  const rawPort = Number.parseInt(String(env.BREVO_SMTP_PORT || '').trim(), 10);
  const rawSenderEmail = String(env.BREVO_SENDER_EMAIL || '').trim().toLowerCase();
  const senderName = String(env.BREVO_SENDER_NAME || '').trim();

  // If someone pasted an xsmtpsib-... SMTP relay key into BREVO_API_KEY, treat it safely as SMTP key
  const apiKeyIsActuallySmtp = isBrevoSmtpKeyFormat(rawApiKey);
  const restApiKey = apiKeyIsActuallySmtp ? '' : rawApiKey;
  const smtpKey = rawSmtpKey || (apiKeyIsActuallySmtp ? rawApiKey : '');

  const smtpHost = rawHost || DEFAULT_BREVO_SMTP_HOST;
  const smtpPort =
    Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535
      ? rawPort
      : DEFAULT_BREVO_SMTP_PORT;

  // Use explicit BREVO_SMTP_USER when provided, defaulting to the configured institutional Brevo SMTP login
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

  // SMTP Relay takes top priority whenever configured so the university SMTP account isn't overridden by older API keys
  const primaryTransport: ResolvedMailTransportConfig['primaryTransport'] = hasSmtpConfig
    ? 'smtp'
    : hasRestApiKey
      ? 'api'
      : 'none';

  return {
    hasRestApiKey,
    restApiKey,
    hasSmtpConfig,
    smtpHost,
    smtpPort,
    smtpUser,
    smtpKey,
    senderEmail,
    senderName,
    mode,
    primaryTransport,
    misplacedSmtpKeyWarning: undefined,
  };
}

/**
 * Detects Brevo / Sendinblue SMTP relay 502 5.7.0 "Your SMTP account is not yet activated"
 * rejections so the server can immediately fail over to an activated REST API v3 key
 * or show a clear, actionable message when no fallback key is configured.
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

export function formatFriendlySmtpError(errMessage?: string): string {
  const raw = String(errMessage || '').trim();
  if (isSmtpAccountUnactivatedError(raw)) {
    return 'Your SMTP Relay account is not activated by the mail provider yet (502 5.7.0). Activate Transactional/SMTP on that account, or add an already-activated BREVO_API_KEY in Vercel Environment Variables for instant automatic delivery.';
  }
  return raw || 'SMTP delivery failed.';
}

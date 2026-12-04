/**
 * Pure mail transport configuration & credential resolver supporting both:
 *  1) Brevo REST API v3 (xkeysib-... key)
 *  2) Brevo SMTP Relay (smtp-relay.brevo.com:587 + xsmtpsib-... key)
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
  misplacedSmtpKeyWarning?: string;
}

export const DEFAULT_BREVO_SMTP_HOST = 'smtp-relay.brevo.com';
export const DEFAULT_BREVO_SMTP_PORT = 587;

export function isBrevoSmtpKeyFormat(value?: string): boolean {
  return /^xsmtpsib-/i.test(String(value || '').trim());
}

export function isBrevoRestApiKeyFormat(value?: string): boolean {
  return /^xkeysib-/i.test(String(value || '').trim());
}

export function resolveMailTransportConfig(env: MailEnvInput): ResolvedMailTransportConfig {
  const rawApiKey = String(env.BREVO_API_KEY || '').trim();
  const rawSmtpKey = String(env.BREVO_SMTP_KEY || '').trim();
  const smtpUser = String(env.BREVO_SMTP_USER || '').trim();
  const rawHost = String(env.BREVO_SMTP_HOST || '').trim();
  const rawPort = Number.parseInt(String(env.BREVO_SMTP_PORT || '').trim(), 10);
  const senderEmail = String(env.BREVO_SENDER_EMAIL || '').trim().toLowerCase();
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

  const hasRestApiKey = Boolean(restApiKey);
  const hasSmtpConfig = Boolean(smtpUser && smtpKey && smtpHost);

  let mode: ResolvedMailTransportConfig['mode'] = 'none';
  if (hasRestApiKey && hasSmtpConfig) {
    mode = 'api_and_smtp';
  } else if (hasRestApiKey) {
    mode = 'api';
  } else if (hasSmtpConfig) {
    mode = 'smtp';
  }

  let misplacedSmtpKeyWarning: string | undefined;
  if (apiKeyIsActuallySmtp && !hasSmtpConfig) {
    misplacedSmtpKeyWarning =
      'An SMTP relay key was detected without an SMTP login username. Set BREVO_SMTP_USER and BREVO_SMTP_KEY (or use a REST key for BREVO_API_KEY).';
  }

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
    misplacedSmtpKeyWarning,
  };
}

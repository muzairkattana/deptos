import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMailConnectionError,
  DEFAULT_BREVO_SMTP_HOST,
  DEFAULT_BREVO_SMTP_PORT,
  DEFAULT_BREVO_SMTP_USER,
  DEFAULT_UNIVERSITY_SENDER_EMAIL,
  extractBlockedIpFromMessage,
  formatFriendlySmtpError,
  isBrevoRestApiKeyFormat,
  isBrevoSmtpKeyFormat,
  isInvalidLoginMailError,
  isIpBlockedMailError,
  isNonRetryableMailAuthError,
  isSmtpAccountUnactivatedError,
  maskEmailLoginHint,
  resolveMailTransportConfig,
  VERCEL_MAIL_ENV_TEMPLATE,
} from './mailTransportConfig';

test('identifies Brevo SMTP keys vs REST API keys cleanly', () => {
  assert.equal(isBrevoSmtpKeyFormat('xsmtpsib-example-key-123'), true);
  assert.equal(isBrevoSmtpKeyFormat('xkeysib-example-key-123'), false);
  assert.equal(isBrevoRestApiKeyFormat('xkeysib-example-key-123'), true);
  assert.equal(isBrevoRestApiKeyFormat('xsmtpsib-example-key-123'), false);
});

test('resolves SMTP-only mode using Brevo SMTP Relay credentials and institutional defaults', () => {
  const cfg = resolveMailTransportConfig({
    BREVO_SMTP_HOST: 'smtp-relay.brevo.com',
    BREVO_SMTP_PORT: '587',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
    BREVO_SMTP_KEY: 'xsmtpsib-demo-secret',
    BREVO_SENDER_EMAIL: 'Coordinator@UETMardan.edu.pk ',
    BREVO_SENDER_NAME: 'CS Department',
  });

  assert.equal(cfg.mode, 'smtp');
  assert.equal(cfg.primaryTransport, 'smtp');
  assert.equal(cfg.hasSmtpConfig, true);
  assert.equal(cfg.hasRestApiKey, false);
  assert.equal(cfg.smtpUserIsExplicit, true);
  assert.equal(cfg.smtpUserFallbackWarning, undefined);
  assert.equal(cfg.smtpHost, 'smtp-relay.brevo.com');
  assert.equal(cfg.smtpPort, 587);
  assert.equal(cfg.smtpUser, 'demo-login@smtp-brevo.com');
  assert.equal(cfg.smtpKey, 'xsmtpsib-demo-secret');
  assert.equal(cfg.senderEmail, 'coordinator@uetmardan.edu.pk');
  assert.equal(cfg.misplacedSmtpKeyWarning, undefined);

  // When only BREVO_SMTP_KEY is supplied without BREVO_SMTP_USER, do NOT silently fall back to an old account login
  const minimalSmtp = resolveMailTransportConfig({
    BREVO_SMTP_KEY: 'xsmtpsib-minimal-key',
  });
  assert.equal(minimalSmtp.mode, 'none');
  assert.equal(minimalSmtp.primaryTransport, 'none');
  assert.equal(minimalSmtp.hasSmtpConfig, false);
  assert.equal(minimalSmtp.smtpUser, DEFAULT_BREVO_SMTP_USER);
  assert.equal(minimalSmtp.smtpUser, '');
  assert.equal(minimalSmtp.smtpUserIsExplicit, false);
  assert.equal(Boolean(minimalSmtp.smtpUserFallbackWarning), true);
  assert.equal(minimalSmtp.senderEmail, DEFAULT_UNIVERSITY_SENDER_EMAIL);
});

test('auto-detects xsmtpsib key placed in BREVO_API_KEY and activates SMTP when BREVO_SMTP_USER is set', () => {
  const withUser = resolveMailTransportConfig({
    BREVO_API_KEY: 'xsmtpsib-misplaced-key',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
  });
  assert.equal(withUser.mode, 'smtp');
  assert.equal(withUser.primaryTransport, 'smtp');
  assert.equal(withUser.hasRestApiKey, false);
  assert.equal(withUser.hasSmtpConfig, true);
  assert.equal(withUser.smtpKey, 'xsmtpsib-misplaced-key');
  assert.equal(withUser.smtpHost, DEFAULT_BREVO_SMTP_HOST);
  assert.equal(withUser.smtpPort, DEFAULT_BREVO_SMTP_PORT);

  const withoutUser = resolveMailTransportConfig({
    BREVO_API_KEY: 'xsmtpsib-misplaced-key',
  });
  assert.equal(withoutUser.mode, 'none');
  assert.equal(withoutUser.primaryTransport, 'none');
  assert.equal(withoutUser.hasSmtpConfig, false);
  assert.equal(withoutUser.smtpUser, '');
  assert.equal(Boolean(withoutUser.smtpUserFallbackWarning), true);
  assert.equal(withoutUser.senderEmail, DEFAULT_UNIVERSITY_SENDER_EMAIL);
});

test('routes auto mode to REST API v3 across all runtimes and respects explicit BREVO_TRANSPORT overrides', () => {
  const localAuto = resolveMailTransportConfig({
    BREVO_API_KEY: 'xkeysib-rest-demo-key',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
    BREVO_SMTP_KEY: 'xsmtpsib-smtp-demo-key',
    BREVO_SMTP_PORT: '2525',
  });
  assert.equal(localAuto.mode, 'api_and_smtp');
  assert.equal(localAuto.primaryTransport, 'api');
  assert.equal(localAuto.isVercelRuntime, false);
  assert.equal(localAuto.smtpPort, 2525);

  const vercelAuto = resolveMailTransportConfig({
    BREVO_API_KEY: 'xkeysib-rest-demo-key',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
    BREVO_SMTP_KEY: 'xsmtpsib-smtp-demo-key',
    VERCEL: '1',
  });
  assert.equal(vercelAuto.mode, 'api_and_smtp');
  assert.equal(vercelAuto.isVercelRuntime, true);
  assert.equal(vercelAuto.primaryTransport, 'api');

  const vercelForcedSmtp = resolveMailTransportConfig({
    BREVO_API_KEY: 'xkeysib-rest-demo-key',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
    BREVO_SMTP_KEY: 'xsmtpsib-smtp-demo-key',
    VERCEL: '1',
    BREVO_TRANSPORT: 'smtp',
  });
  assert.equal(vercelForcedSmtp.primaryTransport, 'smtp');
  assert.equal(vercelForcedSmtp.transportPreference, 'smtp');

  const localForcedApi = resolveMailTransportConfig({
    BREVO_API_KEY: 'xkeysib-rest-demo-key',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
    BREVO_SMTP_KEY: 'xsmtpsib-smtp-demo-key',
    BREVO_TRANSPORT: 'api',
  });
  assert.equal(localForcedApi.primaryTransport, 'api');
  assert.equal(localForcedApi.transportPreference, 'api');

  const apiOnly = resolveMailTransportConfig({
    BREVO_API_KEY: 'xkeysib-rest-demo-key',
  });
  assert.equal(apiOnly.mode, 'api');
  assert.equal(apiOnly.primaryTransport, 'api');
  assert.equal(apiOnly.hasSmtpConfig, false);
  assert.equal(apiOnly.hasRestApiKey, true);
});

test('detects SMTP 525 5.7.1 Authorized IP blocking, REST unrecognised IP, 502 unactivated, and 535 invalid login', () => {
  const raw525 = 'Invalid login: 525 5.7.1 Unauthorized IP address';
  assert.equal(isIpBlockedMailError(raw525), true);
  assert.equal(isInvalidLoginMailError(raw525), false);
  assert.equal(isNonRetryableMailAuthError(raw525), true);
  assert.equal(
    isIpBlockedMailError('Invalid login: 525 5.7.13 We cannot accept this request as your account is blocked.'),
    false
  );
  const guided525 = classifyMailConnectionError(raw525, 'smtp');
  assert.equal(guided525.code, 'ip_blocked_525');
  assert.equal(guided525.fixSteps.length >= 3, true);
  assert.equal(guided525.fixSteps.some((s) => s.includes('Authorized IPs')), true);
  assert.equal(formatFriendlySmtpError(raw525).includes('525 5.7.1'), true);

  const rawRestIp =
    'We have detected you are using an unrecognised IP address 76.76.21.142. If you performed this action make sure to add the new IP address.';
  assert.equal(isIpBlockedMailError(rawRestIp), true);
  assert.equal(extractBlockedIpFromMessage(rawRestIp), '76.76.21.142');
  const guidedRestIp = classifyMailConnectionError(rawRestIp, 'api');
  assert.equal(guidedRestIp.code, 'rest_ip_blocked');
  assert.equal(guidedRestIp.extractedIp, '76.76.21.142');

  const raw502 =
    'Message failed: 502 5.7.0 Your SMTP account is not yet activated. Please contact us at contact@sendinblue.com to request activation.';
  assert.equal(isSmtpAccountUnactivatedError(raw502), true);
  assert.equal(isSmtpAccountUnactivatedError('ETIMEDOUT'), false);
  assert.equal(classifyMailConnectionError(raw502, 'smtp').code, 'smtp_unactivated_502');
  const friendly502 = formatFriendlySmtpError(raw502);
  assert.equal(friendly502.includes('502 5.7.0'), true);
  assert.equal(friendly502.includes('BREVO_API_KEY'), true);
  assert.equal(friendly502.includes('sendinblue.com'), false);

  const raw535 = 'Invalid login: 535 5.7.8 Authentication failed';
  assert.equal(isInvalidLoginMailError(raw535), true);
  assert.equal(isNonRetryableMailAuthError(raw535), true);
  assert.equal(classifyMailConnectionError(raw535, 'smtp').code, 'invalid_login_535');
});

test('masks SMTP login safely and keeps Vercel env template free of secret keys', () => {
  assert.equal(maskEmailLoginHint('c6b2ac001@smtp-brevo.com'), 'c6b***@smtp-brevo.com');
  assert.equal(maskEmailLoginHint(''), '');

  assert.equal(VERCEL_MAIL_ENV_TEMPLATE.includes('BREVO_API_KEY='), true);
  assert.equal(VERCEL_MAIL_ENV_TEMPLATE.includes('BREVO_SMTP_USER='), true);
  assert.equal(VERCEL_MAIL_ENV_TEMPLATE.includes('BREVO_SMTP_KEY='), true);
  assert.equal(VERCEL_MAIL_ENV_TEMPLATE.includes('BREVO_TRANSPORT=auto'), true);
  assert.equal(VERCEL_MAIL_ENV_TEMPLATE.includes('xkeysib-'), false);
  assert.equal(VERCEL_MAIL_ENV_TEMPLATE.includes('xsmtpsib-'), false);
});

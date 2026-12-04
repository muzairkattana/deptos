import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BREVO_SMTP_HOST,
  DEFAULT_BREVO_SMTP_PORT,
  DEFAULT_BREVO_SMTP_USER,
  DEFAULT_UNIVERSITY_SENDER_EMAIL,
  formatFriendlySmtpError,
  isBrevoRestApiKeyFormat,
  isBrevoSmtpKeyFormat,
  isSmtpAccountUnactivatedError,
  resolveMailTransportConfig,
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
  assert.equal(cfg.smtpHost, 'smtp-relay.brevo.com');
  assert.equal(cfg.smtpPort, 587);
  assert.equal(cfg.smtpUser, 'demo-login@smtp-brevo.com');
  assert.equal(cfg.smtpKey, 'xsmtpsib-demo-secret');
  assert.equal(cfg.senderEmail, 'coordinator@uetmardan.edu.pk');
  assert.equal(cfg.misplacedSmtpKeyWarning, undefined);

  // When only BREVO_SMTP_KEY is supplied, institutional login & sender default cleanly
  const minimalSmtp = resolveMailTransportConfig({
    BREVO_SMTP_KEY: 'xsmtpsib-minimal-key',
  });
  assert.equal(minimalSmtp.mode, 'smtp');
  assert.equal(minimalSmtp.primaryTransport, 'smtp');
  assert.equal(minimalSmtp.smtpUser, DEFAULT_BREVO_SMTP_USER);
  assert.equal(minimalSmtp.senderEmail, DEFAULT_UNIVERSITY_SENDER_EMAIL);
});

test('auto-detects xsmtpsib key placed in BREVO_API_KEY and activates SMTP with default login', () => {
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
  assert.equal(withoutUser.mode, 'smtp');
  assert.equal(withoutUser.primaryTransport, 'smtp');
  assert.equal(withoutUser.hasSmtpConfig, true);
  assert.equal(withoutUser.smtpUser, DEFAULT_BREVO_SMTP_USER);
  assert.equal(withoutUser.senderEmail, DEFAULT_UNIVERSITY_SENDER_EMAIL);
});

test('prioritizes SMTP Relay over REST API when both credentials are configured', () => {
  const cfg = resolveMailTransportConfig({
    BREVO_API_KEY: 'xkeysib-rest-demo-key',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
    BREVO_SMTP_KEY: 'xsmtpsib-smtp-demo-key',
    BREVO_SMTP_PORT: '2525',
  });

  assert.equal(cfg.mode, 'api_and_smtp');
  assert.equal(cfg.primaryTransport, 'smtp');
  assert.equal(cfg.hasRestApiKey, true);
  assert.equal(cfg.hasSmtpConfig, true);
  assert.equal(cfg.smtpPort, 2525);

  const apiOnly = resolveMailTransportConfig({
    BREVO_API_KEY: 'xkeysib-rest-demo-key',
  });
  assert.equal(apiOnly.mode, 'api');
  assert.equal(apiOnly.primaryTransport, 'api');
  assert.equal(apiOnly.hasSmtpConfig, false);
  assert.equal(apiOnly.hasRestApiKey, true);
});

test('detects SMTP 502 account-not-activated rejections and formats actionable guidance', () => {
  const raw502 =
    'Message failed: 502 5.7.0 Your SMTP account is not yet activated. Please contact us at contact@sendinblue.com to request activation.';
  assert.equal(isSmtpAccountUnactivatedError(raw502), true);
  assert.equal(isSmtpAccountUnactivatedError('ETIMEDOUT'), false);

  const friendly = formatFriendlySmtpError(raw502);
  assert.equal(friendly.includes('502 5.7.0'), true);
  assert.equal(friendly.includes('BREVO_API_KEY'), true);
  assert.equal(friendly.includes('sendinblue.com'), false);
});

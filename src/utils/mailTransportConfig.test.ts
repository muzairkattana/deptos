import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BREVO_SMTP_HOST,
  DEFAULT_BREVO_SMTP_PORT,
  isBrevoRestApiKeyFormat,
  isBrevoSmtpKeyFormat,
  resolveMailTransportConfig,
} from './mailTransportConfig';

test('identifies Brevo SMTP keys vs REST API keys cleanly', () => {
  assert.equal(isBrevoSmtpKeyFormat('xsmtpsib-example-key-123'), true);
  assert.equal(isBrevoSmtpKeyFormat('xkeysib-example-key-123'), false);
  assert.equal(isBrevoRestApiKeyFormat('xkeysib-example-key-123'), true);
  assert.equal(isBrevoRestApiKeyFormat('xsmtpsib-example-key-123'), false);
});

test('resolves SMTP-only mode using Brevo SMTP Relay credentials', () => {
  const cfg = resolveMailTransportConfig({
    BREVO_SMTP_HOST: 'smtp-relay.brevo.com',
    BREVO_SMTP_PORT: '587',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
    BREVO_SMTP_KEY: 'xsmtpsib-demo-secret',
    BREVO_SENDER_EMAIL: 'Coordinator@UETMardan.edu.pk ',
    BREVO_SENDER_NAME: 'CS Department',
  });

  assert.equal(cfg.mode, 'smtp');
  assert.equal(cfg.hasSmtpConfig, true);
  assert.equal(cfg.hasRestApiKey, false);
  assert.equal(cfg.smtpHost, 'smtp-relay.brevo.com');
  assert.equal(cfg.smtpPort, 587);
  assert.equal(cfg.smtpUser, 'demo-login@smtp-brevo.com');
  assert.equal(cfg.smtpKey, 'xsmtpsib-demo-secret');
  assert.equal(cfg.senderEmail, 'coordinator@uetmardan.edu.pk');
  assert.equal(cfg.misplacedSmtpKeyWarning, undefined);
});

test('auto-detects xsmtpsib key placed in BREVO_API_KEY and falls back to SMTP when user is set', () => {
  const withUser = resolveMailTransportConfig({
    BREVO_API_KEY: 'xsmtpsib-misplaced-key',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
  });
  assert.equal(withUser.mode, 'smtp');
  assert.equal(withUser.hasRestApiKey, false);
  assert.equal(withUser.hasSmtpConfig, true);
  assert.equal(withUser.smtpKey, 'xsmtpsib-misplaced-key');
  assert.equal(withUser.smtpHost, DEFAULT_BREVO_SMTP_HOST);
  assert.equal(withUser.smtpPort, DEFAULT_BREVO_SMTP_PORT);

  const withoutUser = resolveMailTransportConfig({
    BREVO_API_KEY: 'xsmtpsib-misplaced-key',
  });
  assert.equal(withoutUser.mode, 'none');
  assert.equal(withoutUser.hasSmtpConfig, false);
  assert.equal(Boolean(withoutUser.misplacedSmtpKeyWarning), true);
});

test('resolves dual api_and_smtp mode when both REST key and SMTP credentials are provided', () => {
  const cfg = resolveMailTransportConfig({
    BREVO_API_KEY: 'xkeysib-rest-demo-key',
    BREVO_SMTP_USER: 'demo-login@smtp-brevo.com',
    BREVO_SMTP_KEY: 'xsmtpsib-smtp-demo-key',
    BREVO_SMTP_PORT: '2525',
  });

  assert.equal(cfg.mode, 'api_and_smtp');
  assert.equal(cfg.hasRestApiKey, true);
  assert.equal(cfg.hasSmtpConfig, true);
  assert.equal(cfg.smtpPort, 2525);
});

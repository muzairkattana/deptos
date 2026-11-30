import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInternalShortFormUrl,
  isPublicHttpUrl,
  parseInternalShortFormPath,
  validateShortenedUrl,
} from './linkShortener';
import { formatAnnouncementPost } from './deptLogic';
import { createDemoWorkspaceData } from '../data/seedData';

test('isPublicHttpUrl accepts public domains and rejects localhost or private IPs', () => {
  assert.equal(
    isPublicHttpUrl('https://ais-pre-a2jmrlujp5jh7hhrf3oisw-232860909712.asia-northeast1.run.app/?form=form-1'),
    true
  );
  assert.equal(isPublicHttpUrl('https://uetm.edu.pk/?form=ai-summit'), true);
  assert.equal(isPublicHttpUrl('http://localhost:3000/?form=form-1'), false);
  assert.equal(isPublicHttpUrl('http://127.0.0.1:3000/?form=form-1'), false);
  assert.equal(isPublicHttpUrl('http://192.168.1.10:3000/?form=form-1'), false);
  assert.equal(isPublicHttpUrl('javascript:alert(1)'), false);
});

test('buildInternalShortFormUrl creates concise /f/:formId URLs and omits default workspace query', () => {
  assert.equal(
    buildInternalShortFormUrl('form-123', 'https://example.app/', 'ws-primary'),
    'https://example.app/f/form-123'
  );
  assert.equal(
    buildInternalShortFormUrl('form-123', 'https://example.app', 'ws-cs-2026'),
    'https://example.app/f/form-123?o=ws-cs-2026'
  );
});

test('parseInternalShortFormPath parses valid /f/:formId paths and rejects unsafe inputs', () => {
  assert.deepEqual(parseInternalShortFormPath('/f/form-ai-2026', ''), {
    formId: 'form-ai-2026',
    orgId: undefined,
  });
  assert.deepEqual(parseInternalShortFormPath('/f/form-ai-2026/', '?o=ws-custom'), {
    formId: 'form-ai-2026',
    orgId: 'ws-custom',
  });
  assert.equal(parseInternalShortFormPath('/', '?form=form-ai-2026'), null);
  assert.equal(parseInternalShortFormPath('/f/bad%20space', ''), null);
  assert.equal(parseInternalShortFormPath('/f/../etc/passwd', ''), null);
});

test('validateShortenedUrl accepts clean HTTPS short URLs and rejects unsafe or error strings', () => {
  assert.equal(validateShortenedUrl('https://tinyurl.com/2x9k4m'), 'https://tinyurl.com/2x9k4m');
  assert.equal(validateShortenedUrl('https://is.gd/uetm4a\n'), 'https://is.gd/uetm4a');
  assert.equal(validateShortenedUrl('http://tinyurl.com/insecure'), null);
  assert.equal(validateShortenedUrl('Error: invalid url'), null);
  assert.equal(validateShortenedUrl('javascript:alert(1)'), null);
  assert.equal(validateShortenedUrl('https://tinyurl.com/'), null);
});

test('formatAnnouncementPost embeds custom shortened share URL when provided', () => {
  const demo = createDemoWorkspaceData();
  const post = formatAnnouncementPost(
    demo.forms[0],
    'friendly',
    demo.settings,
    'https://very-long-domain.run.app',
    'https://tinyurl.com/uetm-ai'
  );
  assert.ok(post.includes('https://tinyurl.com/uetm-ai'));
  assert.ok(!post.includes('very-long-domain.run.app'));
});

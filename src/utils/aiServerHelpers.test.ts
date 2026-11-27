import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedAppsScriptUrl,
  parseJsonFromModelText,
  resolveActiveProvider,
  sanitizeImageMimeType,
  sanitizeProxySafeHttpStatus,
} from './aiServerHelpers.ts';

test('resolveActiveProvider prefers GROQ_API_KEY over GEMINI_API_KEY', () => {
  assert.equal(resolveActiveProvider({ GROQ_API_KEY: 'test-groq', GEMINI_API_KEY: 'test-gem' }), 'groq');
  assert.equal(resolveActiveProvider({ GROQ_API_KEY: '', GEMINI_API_KEY: 'test-gem' }), 'gemini');
  assert.equal(resolveActiveProvider({}), 'none');
});

test('parseJsonFromModelText strips think tags, code fences, and prose wrappers', () => {
  const raw = `<think>Analyzing fields...</think>
Here is the structured output:
\`\`\`json
{"title":"AI Seminar","fields":[{"label":"Full Name","type":"text","required":true}]}
\`\`\`
Done.`;
  const parsed = parseJsonFromModelText<{ title: string; fields: Array<{ label: string }> }>(raw);
  assert.equal(parsed.title, 'AI Seminar');
  assert.equal(parsed.fields.length, 1);
  assert.equal(parsed.fields[0].label, 'Full Name');
});

test('isAllowedAppsScriptUrl permits only HTTPS script.google.com/macros/ URLs', () => {
  assert.equal(isAllowedAppsScriptUrl('https://script.google.com/macros/s/AKfycb123/exec'), true);
  assert.equal(isAllowedAppsScriptUrl('http://script.google.com/macros/s/AKfycb123/exec'), false);
  assert.equal(isAllowedAppsScriptUrl('https://script.google.com.evil.com/macros/s/123/exec'), false);
  assert.equal(isAllowedAppsScriptUrl('https://127.0.0.1/macros/s/123'), false);
  assert.equal(isAllowedAppsScriptUrl('https://user:pass@script.google.com/macros/s/123/exec'), false);
  assert.equal(isAllowedAppsScriptUrl('javascript:alert(1)'), false);
});

test('sanitizeImageMimeType allows only safe raster image MIME types', () => {
  assert.equal(sanitizeImageMimeType('image/png'), 'image/png');
  assert.equal(sanitizeImageMimeType('IMAGE/WEBP'), 'image/webp');
  assert.equal(sanitizeImageMimeType('image/svg+xml'), 'image/jpeg');
  assert.equal(sanitizeImageMimeType('text/html'), 'image/jpeg');
});

test('sanitizeProxySafeHttpStatus remaps 502/503/504 so reverse proxy never returns HTML', () => {
  assert.equal(sanitizeProxySafeHttpStatus(503), 429);
  assert.equal(sanitizeProxySafeHttpStatus(502), 500);
  assert.equal(sanitizeProxySafeHttpStatus(504), 500);
  assert.equal(sanitizeProxySafeHttpStatus(400), 400);
  assert.equal(sanitizeProxySafeHttpStatus(403), 403);
  assert.equal(sanitizeProxySafeHttpStatus(429), 429);
  assert.equal(sanitizeProxySafeHttpStatus(500), 500);
});


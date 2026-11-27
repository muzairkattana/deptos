import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base64ToBytes,
  bytesToBase64,
  extractGroundingSources,
  float32ToInt16PcmBytes,
  GEMINI_CHAT_MODELS,
  int16PcmBytesToFloat32,
  parseSafeJsonResponse,
  sanitizeAspectRatio,
  sanitizeChatModel,
  sanitizeFirestoreId,
  sanitizeImageSize,
  sanitizeLiveVoice,
  truncateString,
} from './geminiStudioHelpers.ts';

test('sanitizeChatModel allows all 4 required Gemini models and rejects deprecated ones', () => {
  const ids = GEMINI_CHAT_MODELS.map((m) => m.id);
  assert.deepEqual(ids, [
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
    'gemini-4-neon',
    'gemini-4-carbon',
  ]);
  assert.equal(sanitizeChatModel('gemini-4-carbon'), 'gemini-4-carbon');
  assert.equal(sanitizeChatModel('gemini-4-neon'), 'gemini-4-neon');
  assert.equal(sanitizeChatModel('gemini-3.1-flash-lite'), 'gemini-3.1-flash-lite');
  assert.equal(sanitizeChatModel('gemini-1.5-pro'), 'gemini-4-hydrogen');
  assert.equal(sanitizeChatModel(''), 'gemini-4-hydrogen');
});

test('sanitizeAspectRatio, sanitizeImageSize, and sanitizeLiveVoice enforce allowlists', () => {
  assert.equal(sanitizeAspectRatio('16:9'), '16:9');
  assert.equal(sanitizeAspectRatio('4:1'), '4:1');
  assert.equal(sanitizeAspectRatio('99:1'), '1:1');

  assert.equal(sanitizeImageSize('4K'), '4K');
  assert.equal(sanitizeImageSize('2K'), '2K');
  assert.equal(sanitizeImageSize('8K'), '1K');

  assert.equal(sanitizeLiveVoice('Puck'), 'Puck');
  assert.equal(sanitizeLiveVoice('UnknownVoice'), 'Zephyr');
});

test('sanitizeFirestoreId and truncateString strictly obey blueprint regex & maxLength', () => {
  const validPattern = /^[a-zA-Z0-9_-]+$/;
  const poisoned = sanitizeFirestoreId('../evil$id with spaces/123');
  assert.match(poisoned, validPattern);
  assert.ok(poisoned.length <= 128);

  const longId = sanitizeFirestoreId('x'.repeat(500));
  assert.ok(longId.length <= 128);

  const emptyId = sanitizeFirestoreId('   ', 'thread');
  assert.match(emptyId, /^thread_/);

  assert.equal(truncateString('  Hello World  ', 5), 'Hello');
  assert.equal(truncateString('', 10, 'Fallback'), 'Fallback');
});

test('PCM Float32 <-> Int16 little-endian + Base64 codec preserves audio waveform cleanly', () => {
  const input = new Float32Array([-1, -0.5, 0, 0.5, 1]);
  const pcmBytes = float32ToInt16PcmBytes(input);
  assert.equal(pcmBytes.byteLength, input.length * 2);

  const encoded = bytesToBase64(pcmBytes);
  const decodedBytes = base64ToBytes(encoded);
  const output = int16PcmBytesToFloat32(decodedBytes);

  assert.equal(output.length, input.length);
  for (let i = 0; i < input.length; i++) {
    assert.ok(
      Math.abs(output[i] - input[i]) < 0.001,
      `Sample ${i} drifted: expected ${input[i]}, got ${output[i]}`
    );
  }
});

test('extractGroundingSources deduplicates citations, filters unsafe URIs, and extracts queries', () => {
  const result = extractGroundingSources({
    webSearchQueries: ['pakistan geography', '  ', 'hec pakistan universities'],
    groundingChunks: [
      { web: { uri: 'https://www.britannica.com/place/Pakistan', title: 'Pakistan | Britannica' } },
      { web: { uri: 'https://www.britannica.com/place/Pakistan', title: 'Duplicate' } },
      { web: { uri: 'javascript:alert(1)', title: 'Unsafe XSS' } },
      { web: { uri: 'https://hec.gov.pk/english/pages/home.aspx', title: '' } },
    ],
  });

  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].domain, 'britannica.com');
  assert.equal(result.sources[0].title, 'Pakistan | Britannica');
  assert.equal(result.sources[1].domain, 'hec.gov.pk');
  assert.equal(result.sources[1].title, 'hec.gov.pk');
  assert.deepEqual(result.searchQueries, ['pakistan geography', 'hec pakistan universities']);
});

test('parseSafeJsonResponse detects HTML 200 fallbacks cleanly instead of crashing on JSON.parse', async () => {
  const htmlRes = new Response('<!doctype html><html><body>SPA</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  const parsedHtml = await parseSafeJsonResponse(htmlRes);
  assert.equal(parsedHtml.ok, false);
  assert.match(parsedHtml.error || '', /returned HTML instead of JSON/i);

  const okJsonRes = new Response(JSON.stringify({ text: 'Verified answer' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const parsedOk = await parseSafeJsonResponse<{ text: string }>(okJsonRes);
  assert.equal(parsedOk.ok, true);
  assert.equal(parsedOk.data?.text, 'Verified answer');

  const errJsonRes = new Response(JSON.stringify({ error: 'API quota exceeded' }), {
    status: 429,
    headers: { 'content-type': 'application/json' },
  });
  const parsedErr = await parseSafeJsonResponse(errJsonRes);
  assert.equal(parsedErr.ok, false);
  assert.equal(parsedErr.error, 'API quota exceeded');
});

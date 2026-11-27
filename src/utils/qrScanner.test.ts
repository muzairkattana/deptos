import test from 'node:test';
import assert from 'node:assert/strict';
import type { FormRecord } from '../types';
import { buildVerificationUrl, getRecordVerificationCode } from './deptLogic';
import {
  findCandidateRecordByQrPayload,
  parseVerificationQrPayload,
} from './qrScanner';

const SAMPLE_RECORDS: FormRecord[] = [
  {
    id: 'rec-demo-101',
    formId: 'form-demo-ai-summit',
    submittedAt: '2026-11-23T09:14:00Z',
    status: 'Verified',
    syncState: 'Synced',
    certificateId: 'CERT-HIT-CI-2026-MO101-A9K2',
    data: {
      fullName: 'Zara Mansoor',
      regNo: 'CS-2026-042',
      email: 'zara.mansoor@horizon-demo.edu',
    },
  },
  {
    id: 'rec-demo-102',
    formId: 'form-demo-ai-summit',
    submittedAt: '2026-11-23T10:02:00Z',
    status: 'Pending',
    syncState: 'Synced',
    data: {
      fullName: 'Hina Khalid',
      regNo: 'CS-2026-019',
      email: 'hina.khalid@horizon-demo.edu',
    },
  },
];

const REF_PREFIX = 'HIT-CI/2026';

test('parseVerificationQrPayload extracts recordId and code from full verification URLs', () => {
  const code = getRecordVerificationCode(SAMPLE_RECORDS[0], REF_PREFIX);
  const url = buildVerificationUrl(SAMPLE_RECORDS[0].id, code, 'https://deptos.example', 'ws-demo-horizon');

  const parsed = parseVerificationQrPayload(url);
  assert.equal(parsed.recordId, 'rec-demo-101');
  assert.equal(parsed.code, code);
});

test('findCandidateRecordByQrPayload matches full verification URLs and rejects tampered codes', () => {
  const code = getRecordVerificationCode(SAMPLE_RECORDS[1], REF_PREFIX);
  const url = buildVerificationUrl(SAMPLE_RECORDS[1].id, code, 'https://deptos.example');

  const match = findCandidateRecordByQrPayload(url, SAMPLE_RECORDS, REF_PREFIX);
  assert.equal(match.matched, true);
  assert.equal(match.record?.id, 'rec-demo-102');
  assert.equal(match.matchedBy, 'recordId');

  const tamperedUrl = buildVerificationUrl(SAMPLE_RECORDS[1].id, 'FAKE-0000-XXXX', 'https://deptos.example');
  const tampered = findCandidateRecordByQrPayload(tamperedUrl, SAMPLE_RECORDS, REF_PREFIX);
  assert.equal(tampered.matched, false);
  assert.equal(tampered.record, null);
});

test('findCandidateRecordByQrPayload matches plain verification codes, certificate IDs, JSON payloads, and Reg No', () => {
  const computedCode = getRecordVerificationCode(SAMPLE_RECORDS[1], REF_PREFIX);

  const byCode = findCandidateRecordByQrPayload(computedCode.toLowerCase(), SAMPLE_RECORDS, REF_PREFIX);
  assert.equal(byCode.matched, true);
  assert.equal(byCode.record?.id, 'rec-demo-102');
  assert.equal(byCode.matchedBy, 'verificationCode');

  const byCert = findCandidateRecordByQrPayload('CERT-HIT-CI-2026-MO101-A9K2', SAMPLE_RECORDS, REF_PREFIX);
  assert.equal(byCert.matched, true);
  assert.equal(byCert.record?.id, 'rec-demo-101');
  assert.equal(byCert.matchedBy, 'certificateId');

  const byJson = findCandidateRecordByQrPayload(
    JSON.stringify({ recordId: 'rec-demo-101', code: 'CERT-HIT-CI-2026-MO101-A9K2' }),
    SAMPLE_RECORDS,
    REF_PREFIX
  );
  assert.equal(byJson.matched, true);
  assert.equal(byJson.record?.id, 'rec-demo-101');

  const byReg = findCandidateRecordByQrPayload('cs-2026-019', SAMPLE_RECORDS, REF_PREFIX);
  assert.equal(byReg.matched, true);
  assert.equal(byReg.record?.id, 'rec-demo-102');
  assert.equal(byReg.matchedBy, 'regNo');
});

test('findCandidateRecordByQrPayload handles unknown or empty inputs cleanly', () => {
  const empty = findCandidateRecordByQrPayload('   ', SAMPLE_RECORDS, REF_PREFIX);
  assert.equal(empty.matched, false);

  const unknown = findCandidateRecordByQrPayload('UNKNOWN-CODE-9999', SAMPLE_RECORDS, REF_PREFIX);
  assert.equal(unknown.matched, false);
  assert.equal(unknown.record, null);
  assert.ok(unknown.reason?.includes('UNKNOWN-CODE-9999'));
});

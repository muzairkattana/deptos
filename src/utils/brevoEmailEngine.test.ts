import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrandedEmailHtml,
  buildPresetEmailTemplate,
  chunkRecipients,
  interpolateEmailTokens,
  isValidEmailAddress,
  resolveEmailAudience,
  sanitizeEmailHeaderText,
  sanitizePublicEmailUrl,
  validateBrevoAttachment,
} from './brevoEmailEngine';
import { createDemoWorkspaceData } from '../data/seedData';
import { applyRecordAttendance } from './attendanceEngine';
import type { DeptForm, FormRecord } from '../types';

test('email validation, header sanitization, URL allowlist, and attachment guard enforce security boundaries', () => {
  assert.equal(isValidEmailAddress('student@university.edu.pk'), true);
  assert.equal(isValidEmailAddress('bad\r\nheader@evil.com'), false);
  assert.equal(isValidEmailAddress('not-an-email'), false);

  assert.equal(sanitizeEmailHeaderText('Hello\r\nBcc: evil@x.com'), 'Hello Bcc: evil@x.com');

  assert.equal(sanitizePublicEmailUrl('https://portal.edu/verify?id=1'), 'https://portal.edu/verify?id=1');
  assert.equal(sanitizePublicEmailUrl('javascript:alert(1)'), '');
  assert.equal(sanitizePublicEmailUrl('data:text/html,<script>alert(1)</script>'), '');

  const okAtt = validateBrevoAttachment({
    name: 'Certificate_Ali.pdf',
    content: Buffer.from('%PDF-1.4 sample').toString('base64'),
  });
  assert.equal(okAtt.ok, true);

  const badExt = validateBrevoAttachment({
    name: 'malware.exe',
    content: Buffer.from('MZ').toString('base64'),
  });
  assert.equal(badExt.ok, false);
});

test('resolveEmailAudience targets all participants, specific form, category, contacts, status filters, and deduplicates emails', () => {
  const demo = createDemoWorkspaceData();
  const workshopForm: DeptForm = {
    ...demo.forms[0],
    id: 'form-workshop',
    title: 'AI Hands-On Workshop',
    category: 'Workshop',
  };
  const eventForm: DeptForm = {
    ...demo.forms[0],
    id: 'form-event',
    title: 'Annual Tech Symposium',
    category: 'Event',
  };

  const sampleRecords: FormRecord[] = [
    applyRecordAttendance(
      {
        id: 'r1',
        formId: 'form-workshop',
        status: 'Verified',
        submittedAt: '2026-06-01T09:00:00Z',
        syncState: 'Synced',
        data: { fullName: 'Ayesha Khan', email: 'ayesha@uetm.edu.pk', regNo: 'CS-01' },
      },
      'Present',
      'qr',
      '2026-06-02T10:00:00Z'
    ),
    {
      id: 'r2',
      formId: 'form-workshop',
      status: 'Pending',
      submittedAt: '2026-06-01T09:05:00Z',
      syncState: 'Synced',
      data: { fullName: 'Bilal Ahmed', email: 'invalid-email', regNo: 'CS-02' },
    },
    {
      id: 'r3',
      formId: 'form-event',
      status: 'Verified',
      submittedAt: '2026-06-01T09:10:00Z',
      syncState: 'Synced',
      certificateStatus: 'Sent',
      data: { fullName: 'Ayesha Khan Duplicate', email: 'AYESHA@uetm.edu.pk', regNo: 'CS-01' },
    },
    {
      id: 'r4',
      formId: 'form-event',
      status: 'Pending',
      submittedAt: '2026-06-01T09:15:00Z',
      syncState: 'Synced',
      data: { fullName: 'Usman Tariq', email: 'usman@uetm.edu.pk', regNo: 'CS-04' },
    },
  ];

  // All participants across all forms: deduplicates ayesha@uetm.edu.pk and skips invalid-email
  const all = resolveEmailAudience({
    mode: 'all_participants',
    forms: [workshopForm, eventForm],
    records: sampleRecords,
    contacts: demo.contacts,
    settings: demo.settings,
    origin: 'https://portal.uetm.edu.pk',
  });
  assert.equal(all.recipients.length, 2);
  assert.equal(all.skippedNoEmail, 1);
  assert.equal(all.skippedDuplicateEmail, 1);

  // Specific form (Workshop only)
  const workshopOnly = resolveEmailAudience({
    mode: 'specific_form',
    formId: 'form-workshop',
    forms: [workshopForm, eventForm],
    records: sampleRecords,
    contacts: demo.contacts,
    settings: demo.settings,
  });
  assert.equal(workshopOnly.recipients.length, 1);
  assert.equal(workshopOnly.recipients[0].email, 'ayesha@uetm.edu.pk');

  // By Category (Event) + cert_pending skips r3 (Sent) and keeps r4
  const eventPendingCert = resolveEmailAudience({
    mode: 'category',
    category: 'Event',
    statusFilter: 'cert_pending',
    forms: [workshopForm, eventForm],
    records: sampleRecords,
    contacts: demo.contacts,
    settings: demo.settings,
  });
  assert.equal(eventPendingCert.recipients.length, 1);
  assert.equal(eventPendingCert.recipients[0].email, 'usman@uetm.edu.pk');

  // Checked-in filter
  const checkedIn = resolveEmailAudience({
    mode: 'all_participants',
    statusFilter: 'checked_in',
    forms: [workshopForm, eventForm],
    records: sampleRecords,
    contacts: demo.contacts,
    settings: demo.settings,
  });
  assert.equal(checkedIn.recipients.length, 1);
  assert.equal(checkedIn.recipients[0].id, 'r1');
});

test('interpolateEmailTokens, buildPresetEmailTemplate, buildBrandedEmailHtml, and chunkRecipients work safely', () => {
  const demo = createDemoWorkspaceData();
  const recipient = {
    id: 'r1',
    sourceType: 'record' as const,
    email: 'ali@uetm.edu.pk',
    name: 'Ali <script>alert(1)</script> Raza',
    regNo: 'FA22-BCS-019',
    formId: demo.forms[0].id,
    formTitle: 'AI Workshop 2026',
    formCategory: 'Workshop',
    status: 'Verified',
    certificateId: 'CS-CERT-900',
    verificationCode: 'CS-VER-900',
    verificationUrl: 'https://portal.uetm.edu.pk/?verify=r1',
    formUrl: 'https://portal.uetm.edu.pk/?form=ai',
  };

  const preset = buildPresetEmailTemplate({
    preset: 'verification_badge',
    form: demo.forms[0],
    settings: demo.settings,
    formUrl: recipient.formUrl,
  });
  assert.equal(preset.includeVerificationBox, true);

  const sub = interpolateEmailTokens(preset.subject, recipient, demo.settings);
  assert.match(sub, /AI Workshop 2026/);

  const body = interpolateEmailTokens(preset.body, recipient, demo.settings);
  const html = buildBrandedEmailHtml({
    subject: sub,
    bodyText: body,
    settings: demo.settings,
    recipient,
    ctaLabel: 'Open Pass',
    ctaUrl: recipient.verificationUrl,
    bannerImageUrl: 'javascript:alert(1)',
    includeVerificationBox: true,
  });

  // Verify XSS payload is escaped and malicious banner scheme is stripped
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('&lt;script&gt;'), true);
  assert.equal(html.includes('javascript:alert'), false);
  assert.equal(html.includes('CS-VER-900'), true);
  assert.equal(html.includes('https://portal.uetm.edu.pk/?verify=r1'), true);

  // Verify large-scale chunking (1,250 recipients -> 25 chunks of 50)
  const items = Array.from({ length: 1250 }, (_, i) => i);
  const chunks = chunkRecipients(items, 50);
  assert.equal(chunks.length, 25);
  assert.equal(chunks.reduce((acc, c) => acc + c.length, 0), 1250);
});

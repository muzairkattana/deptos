import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFormReferenceToSubject,
  buildFormQueryPortalUrl,
  buildFormReferenceTag,
  buildGmailForwarderAppsScript,
  computeFormEmailStats,
  matchInboundEmailToForm,
  sanitizeInboundEmailText,
  type FormEmailThread,
} from './formEmailInbox';
import { createDemoWorkspaceData } from '../data/seedData';

test('builds and appends safe [REF:formId] tags without duplication', () => {
  assert.equal(buildFormReferenceTag('form-ai-2026'), '[REF:form-ai-2026]');
  assert.equal(buildFormReferenceTag('bad id with spaces!'), '');

  const tagged = appendFormReferenceToSubject('Workshop Schedule Update', 'form-ai-2026');
  assert.equal(tagged, 'Workshop Schedule Update [REF:form-ai-2026]');
  assert.equal(appendFormReferenceToSubject(tagged, 'form-ai-2026'), tagged);
});

test('sanitizes inbound HTML/script email payloads safely to plain text', () => {
  const raw =
    '<style>body{color:red}</style><p>Hello Coordinator,<script>alert("xss")</script></p><p>When is the <b>workshop</b>?</p>';
  const clean = sanitizeInboundEmailText(raw);
  assert.equal(clean.includes('<script>'), false);
  assert.equal(clean.includes('alert("xss")'), false);
  assert.equal(clean.includes('Hello Coordinator,'), true);
  assert.equal(clean.includes('When is the workshop ?') || clean.includes('When is the  workshop ?'), true);
});

test('matches incoming student emails to forms by REF tag, title, or participant email', () => {
  const demo = createDemoWorkspaceData();
  const targetForm = demo.forms[0];
  const sampleRecord = demo.records.find((r) => r.formId === targetForm.id);

  // 1. By [REF:formId]
  const byRef = matchInboundEmailToForm({
    subject: `Re: Confirmation [REF:${targetForm.id}]`,
    bodyText: 'Can I change my slot?',
    senderEmail: 'unknown@uetmardan.edu.pk',
    forms: demo.forms,
    records: demo.records,
  });
  assert.equal(byRef?.id, targetForm.id);

  // 2. By form title mention in subject
  const byTitle = matchInboundEmailToForm({
    subject: `Question about ${targetForm.title}`,
    bodyText: 'Need venue details.',
    senderEmail: 'unknown@uetmardan.edu.pk',
    forms: demo.forms,
    records: demo.records,
  });
  assert.equal(byTitle?.id, targetForm.id);

  // 3. By registered student email fallback
  if (sampleRecord) {
    const emailFieldVal = Object.values(sampleRecord.data).find((v) =>
      String(v).includes('@')
    );
    if (emailFieldVal) {
      const byEmail = matchInboundEmailToForm({
        subject: 'Quick Question',
        bodyText: 'Will certificates be printed?',
        senderEmail: String(emailFieldVal),
        forms: demo.forms,
        records: demo.records,
      });
      assert.equal(Boolean(byEmail), true);
    }
  }
});

test('builds sanitized Public Query Portal URLs and Gmail Apps Script without secrets', () => {
  const url = buildFormQueryPortalUrl({
    formId: 'form-cs-2026',
    origin: 'https://deptos-uetm.vercel.app/',
    orgId: 'dept-cs',
    studentName: 'Ayesha Khan',
    studentEmail: 'AYESHA@uetmardan.edu.pk',
  });
  assert.equal(url.startsWith('https://deptos-uetm.vercel.app/?'), true);
  assert.equal(url.includes('query=form-cs-2026'), true);
  assert.equal(url.includes('org=dept-cs'), true);
  assert.equal(url.includes('email=ayesha%40uetmardan.edu.pk'), true);

  // Blocks unsafe javascript: origin
  assert.equal(
    buildFormQueryPortalUrl({ formId: 'form-cs-2026', origin: 'javascript:alert(1)' }),
    ''
  );

  // Apps Script template uses placeholder secret only
  const script = buildGmailForwarderAppsScript('https://deptos-uetm.vercel.app/api/brevo/inbound');
  assert.equal(script.includes('PASTE_YOUR_INBOUND_WEBHOOK_SECRET_HERE'), true);
  assert.equal(script.includes('xsmtpsib-'), false);
  assert.equal(script.includes('xkeysib-'), false);
});

test('computes per-form inbox statistics accurately', () => {
  const threads: FormEmailThread[] = [
    {
      id: 't1',
      formId: 'f1',
      formTitle: 'Form 1',
      direction: 'inbound',
      source: 'query-portal',
      status: 'open',
      senderName: 'Student A',
      senderEmail: 'a@uetmardan.edu.pk',
      recipientEmail: 'coord@uetmardan.edu.pk',
      subject: 'Timing?',
      bodyText: 'What time?',
      replies: [],
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-01-01T10:00:00Z',
    },
    {
      id: 't2',
      formId: 'f1',
      formTitle: 'Form 1',
      direction: 'outbound',
      source: 'email-hub',
      status: 'sent',
      senderName: 'CS Dept',
      senderEmail: 'coord@uetmardan.edu.pk',
      recipientEmail: '25 recipients',
      subject: 'Announcement',
      bodyText: 'Welcome!',
      replies: [],
      createdAt: '2026-01-01T09:00:00Z',
      updatedAt: '2026-01-01T09:00:00Z',
    },
    {
      id: 't3',
      formId: 'f2',
      formTitle: 'Form 2',
      direction: 'inbound',
      source: 'manual-log',
      status: 'resolved',
      senderName: 'Student B',
      senderEmail: 'b@uetmardan.edu.pk',
      recipientEmail: 'coord@uetmardan.edu.pk',
      subject: 'Resolved Q',
      bodyText: 'Thanks!',
      replies: [],
      createdAt: '2026-01-01T08:00:00Z',
      updatedAt: '2026-01-01T08:00:00Z',
    },
  ];

  const f1Stats = computeFormEmailStats(threads, 'f1');
  assert.equal(f1Stats.total, 2);
  assert.equal(f1Stats.openQueries, 1);
  assert.equal(f1Stats.sentEmails, 1);
  assert.equal(f1Stats.resolvedQueries, 0);

  const allStats = computeFormEmailStats(threads);
  assert.equal(allStats.total, 3);
  assert.equal(allStats.resolvedQueries, 1);
});

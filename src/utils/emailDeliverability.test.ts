import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditEmailDeliverability,
  buildPlainTextEmailBody,
  cleanSpammySubject,
  derivePlainTextFromHtml,
  detectEmailTypoSuggestion,
  isRetryableDeliveryError,
  normalizeDeliveryEvent,
  summarizeDeliveryEvents,
} from './emailDeliverability.ts';
import { matchInboundEmailToForm } from './formEmailInbox.ts';
import type { DeptForm } from '../types.ts';

test('detectEmailTypoSuggestion catches common Gmail, Yahoo, and UET Mardan domain typos', () => {
  const gamil = detectEmailTypoSuggestion('student@gamil.com');
  assert.equal(gamil.isSuspectedTypo, true);
  assert.equal(gamil.suggestedEmail, 'student@gmail.com');

  const conTypo = detectEmailTypoSuggestion('ali@gmail.con');
  assert.equal(conTypo.isSuspectedTypo, true);
  assert.equal(conTypo.suggestedEmail, 'ali@gmail.com');

  const uetTypo = detectEmailTypoSuggestion('23mdbcs468@uetmardn.edu.pk');
  assert.equal(uetTypo.isSuspectedTypo, true);
  assert.equal(uetTypo.suggestedEmail, '23mdbcs468@uetmardan.edu.pk');

  assert.equal(detectEmailTypoSuggestion('23mdbcs468@uetmardan.edu.pk').isSuspectedTypo, false);
  assert.equal(detectEmailTypoSuggestion('valid.user@gmail.com').isSuspectedTypo, false);
});

test('cleanSpammySubject strips machine [REF:...] tags, repeated punctuation, and ALL-CAPS shouting', () => {
  assert.equal(
    cleanSpammySubject('Workshop Schedule Update [REF:form--4lvjx-we]'),
    'Workshop Schedule Update'
  );
  assert.equal(
    cleanSpammySubject('URGENT WORKSHOP REGISTRATION FOR CS STUDENTS!!!'),
    'Urgent Workshop Registration For CS Students!'
  );
  assert.equal(
    cleanSpammySubject('URGENT NOTICE FOR STUDENTS [REF:form-99]!!!'),
    'Urgent Notice For Students!'
  );
  assert.equal(
    cleanSpammySubject('Official Certificate — AI Seminar'),
    'Official Certificate — AI Seminar'
  );
});

test('buildPlainTextEmailBody and derivePlainTextFromHtml produce structured multipart text alternatives', () => {
  const plain = buildPlainTextEmailBody({
    subject: 'AI Workshop Confirmation',
    bodyText: 'We are pleased to confirm your seat for **AI Workshop**.\n\n- Bring your laptop',
    settings: {
      universityName: 'University of Engineering and Technology Mardan',
      departmentName: 'Department of Computer Science',
      address: 'Charsadda Road, Mardan',
    },
    recipient: {
      name: 'Muhammad Uzair',
      regNo: '23MDBCS468',
      formTitle: 'AI Workshop 2026',
      status: 'Verified',
      certificateId: 'CS-CERT-101',
      verificationCode: 'CS-VER-9921',
      verificationUrl: 'https://deptos-uetm.vercel.app/?verify=123',
      sourceType: 'record',
    },
    ctaLabel: 'View Event Form',
    ctaUrl: 'https://deptos-uetm.vercel.app/?form=ai-2026',
    includeSummaryCard: true,
    includeVerificationBox: true,
    eventVenue: 'Main Auditorium',
    replyToEmail: '23mdbcs468@uetmardan.edu.pk',
    formReferenceId: 'ai-2026',
    attachmentNames: ['QR_Badge.png'],
  });

  assert.match(plain, /Dear Muhammad Uzair,/);
  assert.match(plain, /AI Workshop/);
  assert.doesNotMatch(plain, /\*\*AI Workshop\*\*/);
  assert.match(plain, /Verification Code: CS-VER-9921/);
  assert.match(plain, /View Event Form: https:\/\/deptos-uetm\.vercel\.app\/\?form=ai-2026/);
  assert.match(plain, /Attached files: QR_Badge\.png/);
  assert.match(plain, /Reference: ai-2026/);
  assert.match(plain, /Primary inbox/);

  const derived = derivePlainTextFromHtml(
    '<html><head><style>body{color:red}</style></head><body><p>Hello <b>Student</b></p><a href="https://example.edu/form">Open Form</a></body></html>'
  );
  assert.match(derived, /Hello Student/);
  assert.match(derived, /Open Form \(https:\/\/example\.edu\/form\)/);
  assert.doesNotMatch(derived, /color:red/);
});

test('isRetryableDeliveryError retries transient failures and never retries permanent rejections', () => {
  assert.equal(isRetryableDeliveryError(429), true);
  assert.equal(isRetryableDeliveryError(503), true);
  assert.equal(isRetryableDeliveryError(504), true);
  assert.equal(isRetryableDeliveryError('ETIMEDOUT connecting to relay'), true);
  assert.equal(isRetryableDeliveryError('450 4.2.1 Temporarily deferred, try again later'), true);
  assert.equal(isRetryableDeliveryError('Network error sending email'), true);

  assert.equal(isRetryableDeliveryError(400), false);
  assert.equal(isRetryableDeliveryError(413), false);
  assert.equal(
    isRetryableDeliveryError('502 5.7.0 Your SMTP account is not yet activated'),
    false
  );
  assert.equal(isRetryableDeliveryError('Invalid recipient email address'), false);
});

test('auditEmailDeliverability flags cross-domain From/Reply-To mismatch, spammy subjects, and typos with fixes', () => {
  const risky = auditEmailDeliverability({
    senderEmail: 'muzairk468@gmail.com',
    replyToEmail: '23mdbcs468@uetmardan.edu.pk',
    authenticatedDomains: [],
    subject: 'URGENT NOTICE [REF:form-123]!!!',
    bodyText: 'Please review the update.',
    recipients: [
      { id: '1', name: 'Ali', email: 'ali@gamil.com' },
      { id: '2', name: 'Sara', email: 'sara@gmail.com' },
    ],
    skippedNoEmail: 1,
    skippedDuplicateEmail: 0,
  });

  const domainCheck = risky.checks.find((c) => c.id === 'domain_alignment');
  assert.equal(domainCheck?.severity, 'warning');
  assert.equal(domainCheck?.fixAction, 'align_reply_to');

  const subjectCheck = risky.checks.find((c) => c.id === 'subject_hygiene');
  assert.equal(subjectCheck?.severity, 'warning');
  assert.equal(subjectCheck?.fixAction, 'clean_subject');

  assert.equal(risky.suspectedTypos.length, 1);
  assert.equal(risky.suspectedTypos[0].suggestedEmail, 'ali@gmail.com');
  assert.equal(risky.warningCount, 3);

  const clean = auditEmailDeliverability({
    senderEmail: '23mdbcs468@uetmardan.edu.pk',
    replyToEmail: '23mdbcs468@uetmardan.edu.pk',
    authenticatedDomains: [],
    subject: 'Department Seminar Schedule — Computer Science',
    bodyText: 'Dear participant, please join us at 10:00 AM.',
    recipients: [{ id: '1', name: 'Sara', email: 'sara@gmail.com' }],
  });
  assert.equal(clean.warningCount, 0);
  assert.equal(clean.checks.find((c) => c.id === 'domain_alignment')?.severity, 'pass');
  assert.equal(clean.checks.find((c) => c.id === 'plain_text')?.severity, 'pass');
});

test('normalizeDeliveryEvent and summarizeDeliveryEvents classify Brevo transactional outcomes accurately', () => {
  const rawEvents = [
    { date: '2026-12-04T10:00:00Z', email: 'a@gmail.com', event: 'delivered', subject: 'Notice' },
    { date: '2026-12-04T10:05:00Z', email: 'a@gmail.com', event: 'opened', subject: 'Notice' },
    { date: '2026-12-04T10:01:00Z', email: 'b@gamil.com', event: 'hardBounces', reason: 'Host not found' },
    { date: '2026-12-04T10:02:00Z', email: 'c@gmail.com', event: 'softBounces' },
    { date: '2026-12-04T10:03:00Z', email: 'd@gmail.com', event: 'blocked' },
    { date: '2026-12-04T10:04:00Z', email: 'e@gmail.com', event: 'spam' },
    { date: '2026-12-04T10:06:00Z', email: 'f@gmail.com', event: 'deferred' },
  ];

  const normalized = rawEvents.map((ev, i) => normalizeDeliveryEvent(ev, i));
  const summary = summarizeDeliveryEvents(normalized);

  assert.equal(summary.total, 7);
  assert.equal(summary.delivered, 1);
  assert.equal(summary.opened, 1);
  assert.equal(summary.bounced, 2);
  assert.equal(summary.blockedOrSpam, 2);
  assert.equal(summary.deferred, 1);
  assert.equal(summary.uniqueRecipients, 6);
  assert.equal(normalized[2].label, 'Hard Bounce');
  assert.equal(normalized[2].reason, 'Host not found');
  assert.match(normalized[4].reason, /Blocked/);
});

test('matchInboundEmailToForm supports clean footer Reference: <formId> without subject [REF:...] tag', () => {
  const forms: DeptForm[] = [
    {
      id: 'form--4lvjx-we',
      title: 'General Event & Program Registration',
      description: '',
      category: 'Event',
      fields: [],
      createdAt: '2026-12-01',
      status: 'Active',
      deadline: '',
      venue: '',
      announcements: { formal: '', friendly: '', urgent: '' },
    },
  ];
  const matched = matchInboundEmailToForm({
    subject: 'Re: Schedule question',
    bodyText: 'Hello, what time should I arrive?\n\n---\nReference: form--4lvjx-we',
    senderEmail: 'student@gmail.com',
    forms,
  });
  assert.equal(matched?.id, 'form--4lvjx-we');
});

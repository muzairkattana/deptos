import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrandedEmailHtml,
  buildPresetEmailTemplate,
  chunkRecipients,
  DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL,
  estimateBase64DecodedBytes,
  formatStructuredEmailBodyHtml,
  interpolateEmailTokens,
  isPrivateOrAuthGatedOrigin,
  isValidEmailAddress,
  prepareEmailHtmlForDelivery,
  resolveEmailAudience,
  resolveEmailUniversityLogoUrl,
  resolveVerifiedBrevoSender,
  sanitizeBrevoTags,
  sanitizeEmailHeaderText,
  sanitizePublicEmailUrl,
  validateBrevoAttachment,
} from './brevoEmailEngine';
import { extractRecordEmail } from './deptLogic';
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

test('resolveVerifiedBrevoSender enforces verified Brevo senders and routes unverified env/requested sender to Reply-To', () => {
  const verifiedSenders = [
    { email: 'uzairkattana@gmail.com', name: 'UET Mardan', active: true },
    { email: 'inactive@uetmardan.edu.pk', name: 'Inactive', active: false },
  ];

  // Unverified env sender falls back to verified sender + sets suggestedReplyTo
  const envFallback = resolveVerifiedBrevoSender({
    envSenderEmail: '23mdbcs468@uetmardan.edu.pk',
    envSenderName: 'Event Management Team',
    verifiedSenders,
    accountEmail: 'uzairkattana@gmail.com',
  });
  assert.equal(envFallback.sender?.email, 'uzairkattana@gmail.com');
  assert.equal(envFallback.sender?.name, 'Event Management Team');
  assert.equal(envFallback.fallbackApplied, true);
  assert.equal(envFallback.suggestedReplyTo?.email, '23mdbcs468@uetmardan.edu.pk');
  assert.ok(envFallback.warning && envFallback.warning.includes('23mdbcs468@uetmardan.edu.pk'));

  // Verified sender passes cleanly with no fallback warning
  const directVerified = resolveVerifiedBrevoSender({
    requestedEmail: 'uzairkattana@gmail.com',
    requestedName: 'CS Department',
    verifiedSenders,
  });
  assert.equal(directVerified.sender?.email, 'uzairkattana@gmail.com');
  assert.equal(directVerified.fallbackApplied, false);
  assert.equal(directVerified.warning, undefined);

  // Authenticated domain allows any address on that domain
  const domainVerified = resolveVerifiedBrevoSender({
    requestedEmail: 'events@uetmardan.edu.pk',
    requestedName: 'UET Events',
    verifiedSenders,
    authenticatedDomains: ['uetmardan.edu.pk'],
  });
  assert.equal(domainVerified.sender?.email, 'events@uetmardan.edu.pk');
  assert.equal(domainVerified.fallbackApplied, false);
});

test('sanitizeBrevoTags, estimateBase64DecodedBytes, and email field fallback handle tricky real-world inputs', () => {
  assert.deepEqual(
    sanitizeBrevoTags(['DeptOS', 'Workshop & Seminar!', 'workshop-seminar', '  AI/ML 2026  ', 'a', 'b', 'c']),
    ['deptos', 'workshop-seminar', 'ai-ml-2026', 'a', 'b']
  );

  const sampleB64 = Buffer.from('Hello Brevo PDF payload!').toString('base64');
  assert.equal(estimateBase64DecodedBytes(sampleB64), 24);

  // Formatted email extraction with angle brackets & whitespace
  assert.equal(
    extractRecordEmail({
      data: { fullName: 'Hina', customContact: '  Hina <hina.khan@uetmardan.edu.pk>  ' },
    }),
    'hina.khan@uetmardan.edu.pk'
  );

  // Audience resolver falls back to extractRecordEmail if configured emailFieldId holds non-email text
  const demo = createDemoWorkspaceData();
  const formWithMismatchedField: DeptForm = {
    ...demo.forms[0],
    id: 'form-mismatch',
    certificateConfig: {
      ...demo.forms[0].certificateConfig!,
      emailFieldId: 'wrong_field',
    },
  };
  const audience = resolveEmailAudience({
    mode: 'specific_form',
    formId: 'form-mismatch',
    forms: [formWithMismatchedField],
    records: [
      {
        id: 'rec-fb-1',
        formId: 'form-mismatch',
        status: 'Verified',
        submittedAt: '2026-06-01T10:00:00Z',
        syncState: 'Synced',
        data: {
          fullName: 'Sana Ullah',
          wrong_field: 'N/A',
          f_contact_email: 'sana.ullah@uetmardan.edu.pk ',
        },
      },
    ],
    contacts: [],
    settings: demo.settings,
  });
  assert.equal(audience.recipients.length, 1);
  assert.equal(audience.recipients[0].email, 'sana.ullah@uetmardan.edu.pk');
});

test('resolveEmailUniversityLogoUrl and buildBrandedEmailHtml render University Logo in concise mobile-first layouts safely', () => {
  assert.equal(
    resolveEmailUniversityLogoUrl('/assets/aistudio/small_logo_3a03b7a5.png', 'https://portal.uetmardan.edu.pk/'),
    'https://portal.uetmardan.edu.pk/assets/aistudio/small_logo_3a03b7a5.png'
  );
  assert.equal(
    resolveEmailUniversityLogoUrl('data:image/png;base64,iVBORw0KGgo='),
    'data:image/png;base64,iVBORw0KGgo='
  );
  // Blocks SVG XSS, javascript:, protocol-relative, and path traversal
  assert.equal(resolveEmailUniversityLogoUrl('data:image/svg+xml;base64,PHN2Zz4='), '');
  assert.equal(resolveEmailUniversityLogoUrl('javascript:alert(1)'), '');
  assert.equal(resolveEmailUniversityLogoUrl('//evil.com/logo.png'), '');
  assert.equal(resolveEmailUniversityLogoUrl('/assets/../etc/passwd'), '');

  const demo = createDemoWorkspaceData();
  const sampleBody = [
    'Dear Ali <img src=x onerror=alert(1)>,',
    '',
    'Welcome to **Annual AI Summit 2026**.',
    '',
    'Venue: Main Auditorium Hall A',
    'Deadline: 2026-12-20',
    '',
    '- Bring your **QR Pass** for express entry',
    '- Arrive 15 minutes early',
    '',
    'Important: Seating is confirmed for registered attendees only.',
    '',
    '---',
    '',
    'Sincerely,',
    'Department of Computer Science',
  ].join('\n');

  const bodyHtml = formatStructuredEmailBodyHtml(sampleBody, '#1E3A8A');
  assert.equal(bodyHtml.includes('<img'), false);
  assert.equal(bodyHtml.includes('&lt;img'), true);
  assert.equal(bodyHtml.includes('<strong style="color:#0F172A;font-weight:700;">Annual AI Summit 2026</strong>'), true);
  assert.equal(bodyHtml.includes('&#8226;'), true);
  assert.equal(bodyHtml.includes('Main Auditorium Hall A'), true);
  assert.equal(bodyHtml.includes('IMPORTANT'), true);

  const recipient = {
    id: 'rec-styled-1',
    sourceType: 'record' as const,
    email: 'ali@uetmardan.edu.pk',
    name: 'Ali Raza',
    regNo: 'FA22-BCS-019',
    formId: demo.forms[0].id,
    formTitle: 'Annual AI Summit 2026',
    formCategory: 'Workshop',
    status: 'Verified',
    certificateId: 'CS-CERT-420',
    verificationCode: 'CS-VER-420',
    verificationUrl: 'https://portal.uetmardan.edu.pk/?verify=rec-styled-1',
    formUrl: 'https://portal.uetmardan.edu.pk/?form=ai',
  };

  for (const layoutStyle of ['executive', 'editorial', 'minimal'] as const) {
    const html = buildBrandedEmailHtml({
      subject: 'Official Certificate Awarded — Annual AI Summit 2026',
      bodyText: sampleBody,
      settings: demo.settings,
      recipient,
      ctaLabel: 'Verify Certificate Online',
      ctaUrl: recipient.verificationUrl,
      includeVerificationBox: true,
      includeSummaryCard: true,
      layoutStyle,
      categoryLabel: 'Official Digital Certificate',
      eventVenue: 'Main Auditorium Hall A',
      eventDeadline: '2026-12-20',
      hasCertificateAttachment: true,
      hasVerificationBadgeAttachment: true,
      attachmentNames: ['Official_Certificate_FA22-BCS-019.pdf'],
      replyToEmail: 'coordinator@uetmardan.edu.pk',
      origin: 'https://portal.uetmardan.edu.pk',
    });

    // University logo renders as an <img> pointing to the official University logo asset
    assert.equal(
      html.includes('https://portal.uetmardan.edu.pk/assets/aistudio/small_logo_3a03b7a5.png'),
      true
    );
    assert.equal(html.includes('class="email-logo"'), true);
    assert.equal(html.includes('class="email-cta-btn"'), true);
    assert.equal(html.includes('role="presentation"'), true);
    assert.equal(html.includes('Official Digital Certificate'), true);
    assert.equal(html.includes('PDF Attached'), true);
    assert.equal(html.includes('CS-VER-420'), true);
    assert.equal(html.includes('CS-CERT-420'), true);
    assert.equal(html.includes('Official_Certificate_FA22-BCS-019.pdf'), true);
    assert.equal(html.includes('coordinator@uetmardan.edu.pk'), true);
    // Strict brand hygiene: never mention Brevo or API in rendered email HTML
    assert.equal(/\bbrevo\b/i.test(html), false);
    assert.equal(/\bapi\b/i.test(html), false);
  }
});

test('email logo never emits localhost or cookie-gated preview URLs and prepares deliverable CDN/CID logos', () => {
  assert.equal(isPrivateOrAuthGatedOrigin('http://localhost:3000'), true);
  assert.equal(
    isPrivateOrAuthGatedOrigin('https://ais-dev-gdoyht65leitasbvnwik3h-962009296837.asia-northeast1.run.app'),
    true
  );
  assert.equal(
    isPrivateOrAuthGatedOrigin('https://ais-pre-gdoyht65leitasbvnwik3h-962009296837.asia-northeast1.run.app'),
    true
  );
  assert.equal(isPrivateOrAuthGatedOrigin('https://portal.uetmardan.edu.pk'), false);

  // Delivery mode behind ais-dev or localhost resolves default logo to public HTTPS URL
  assert.equal(
    resolveEmailUniversityLogoUrl(
      '/assets/aistudio/small_logo_3a03b7a5.png',
      'https://ais-dev-gdoyht65leitasbvnwik3h-962009296837.asia-northeast1.run.app',
      { forDelivery: true }
    ),
    DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL
  );
  assert.equal(
    resolveEmailUniversityLogoUrl('/assets/aistudio/small_logo_3a03b7a5.png', 'http://localhost:3000', {
      forDelivery: true,
    }),
    DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL
  );

  // Preview mode prefers validated inlined raster data URI for 0ms sandboxed iframe rendering
  const fakeDataUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.equal(
    resolveEmailUniversityLogoUrl('/assets/aistudio/small_logo_3a03b7a5.png', 'https://ais-dev-xyz.run.app', {
      forDelivery: false,
      previewDataUri: fakeDataUri,
    }),
    fakeDataUri
  );

  // Server-side prepareEmailHtmlForDelivery rewrites auth-gated/default logo URLs to mirrored CDN URL
  const cdnUrl = 'https://img.mailinblue.com/999999/images/rnb/original/uet-logo.png';
  const privateHtml =
    '<img class="email-logo" src="https://ais-dev-abc.run.app/assets/aistudio/small_logo_3a03b7a5.png" width="48" height="48" />';
  const rewritten = prepareEmailHtmlForDelivery({
    htmlContent: privateHtml,
    hostedDefaultLogoUrl: cdnUrl,
    allowInlineCidAttachment: true,
  });
  assert.equal(rewritten.htmlContent.includes(cdnUrl), true);
  assert.equal(rewritten.htmlContent.includes('ais-dev-abc.run.app'), false);
  assert.equal(rewritten.inlineAttachments.length, 0);

  // Server-side prepareEmailHtmlForDelivery converts custom uploaded data URI to inline CID for transactional sends
  const customHtml = `<img class="email-logo" src="${fakeDataUri}" width="48" height="48" />`;
  const cidPrepared = prepareEmailHtmlForDelivery({
    htmlContent: customHtml,
    hostedDefaultLogoUrl: cdnUrl,
    allowInlineCidAttachment: true,
  });
  assert.equal(cidPrepared.htmlContent.includes('src="cid:university-logo.png"'), true);
  assert.equal(cidPrepared.inlineAttachments.length, 1);
  assert.equal(cidPrepared.inlineAttachments[0].name, 'university-logo.png');

  // Campaign mode (no attachments) falls back custom data URI cleanly to hosted CDN URL
  const campaignPrepared = prepareEmailHtmlForDelivery({
    htmlContent: customHtml,
    hostedDefaultLogoUrl: cdnUrl,
    allowInlineCidAttachment: false,
  });
  assert.equal(campaignPrepared.htmlContent.includes(cdnUrl), true);
  assert.equal(campaignPrepared.inlineAttachments.length, 0);
});


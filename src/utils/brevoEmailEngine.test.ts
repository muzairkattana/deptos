import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrandedEmailHtml,
  buildEmailWhatsAppUrl,
  buildPresetEmailTemplate,
  chunkRecipients,
  DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL,
  estimateBase64DecodedBytes,
  formatStructuredEmailBodyHtml,
  GENERIC_PLACEHOLDER_DEPT_LOGO_PATH,
  hasCustomDepartmentLogo,
  interpolateEmailTokens,
  isPrivateOrAuthGatedOrigin,
  isValidEmailAddress,
  prepareEmailHtmlForDelivery,
  resolveEmailAudience,
  resolveEmailBrandIdentity,
  resolveEmailHeaderLogoUrl,
  resolveEmailUniversityLogoUrl,
  resolveVerifiedBrevoSender,
  sanitizeBrevoTags,
  sanitizeEmailContactPhone,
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

  // Unverified env sender on a DIFFERENT Brevo account flags accountMismatch=true and guides secret replacement
  const envFallback = resolveVerifiedBrevoSender({
    envSenderEmail: '23mdbcs468@uetmardan.edu.pk',
    envSenderName: 'Event Management Team',
    verifiedSenders,
    accountEmail: 'uzairkattana@gmail.com',
  });
  assert.equal(envFallback.sender?.email, 'uzairkattana@gmail.com');
  assert.equal(envFallback.sender?.name, 'Event Management Team');
  assert.equal(envFallback.fallbackApplied, true);
  assert.equal(envFallback.accountMismatch, true);
  assert.equal(envFallback.connectedAccountEmail, 'uzairkattana@gmail.com');
  assert.equal(envFallback.suggestedReplyTo?.email, '23mdbcs468@uetmardan.edu.pk');
  assert.ok(envFallback.warning && envFallback.warning.includes('BREVO_API_KEY'));
  assert.ok(envFallback.warning && envFallback.warning.includes('23mdbcs468@uetmardan.edu.pk'));

  // Verified sender passes cleanly with no fallback warning and no mismatch
  const directVerified = resolveVerifiedBrevoSender({
    requestedEmail: '23mdbcs468@uetmardan.edu.pk',
    requestedName: 'UETMEvents',
    verifiedSenders: [{ email: '23mdbcs468@uetmardan.edu.pk', name: 'UETMEvents', active: true }],
    accountEmail: '23mdbcs468@uetmardan.edu.pk',
  });
  assert.equal(directVerified.sender?.email, '23mdbcs468@uetmardan.edu.pk');
  assert.equal(directVerified.fallbackApplied, false);
  assert.equal(directVerified.accountMismatch, false);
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
  assert.equal(domainVerified.accountMismatch, false);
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

  assert.equal(
    DEFAULT_PUBLIC_EMAIL_UNIVERSITY_LOGO_URL,
    'https://deptos-uetm.vercel.app/assets/aistudio/small_logo_3a03b7a5.png'
  );

  // Default University Logo ALWAYS resolves to fast public Vercel HTTPS CDN URL (never cid:, avoiding Brevo SMTP MIME stripping)
  const cdnUrl = 'https://deptos-uetm.vercel.app/assets/aistudio/small_logo_3a03b7a5.png';
  const privateHtml =
    '<img class="email-logo" src="https://ais-dev-abc.run.app/assets/aistudio/small_logo_3a03b7a5.png" width="46" height="46" />';
  const smtpDefaultLogo = prepareEmailHtmlForDelivery({
    htmlContent: privateHtml,
    hostedDefaultLogoUrl: cdnUrl,
    allowInlineCidAttachment: true,
  });
  assert.equal(smtpDefaultLogo.htmlContent.includes(cdnUrl), true);
  assert.equal(smtpDefaultLogo.htmlContent.includes('cid:'), false);
  assert.equal(smtpDefaultLogo.htmlContent.includes('ais-dev-abc.run.app'), false);
  assert.equal(smtpDefaultLogo.inlineAttachments.length, 0);

  // Legacy throttled uetmardan.edu.pk logo URL upgrades cleanly to fast Vercel Edge CDN URL
  const legacyHtml =
    '<img class="email-logo" src="https://www.uetmardan.edu.pk/uetm/assets/site_img/site/small_logo.png" width="46" height="46" />';
  const legacyUpgraded = prepareEmailHtmlForDelivery({
    htmlContent: legacyHtml,
    hostedDefaultLogoUrl: cdnUrl,
    allowInlineCidAttachment: true,
  });
  assert.equal(legacyUpgraded.htmlContent.includes(cdnUrl), true);
  assert.equal(legacyUpgraded.htmlContent.includes('www.uetmardan.edu.pk'), false);

  // Custom uploaded department base64 data URI converts to RFC-compliant inline CID on SMTP
  const customHtml = `<img class="email-logo" src="${fakeDataUri}" width="46" height="46" />`;
  const cidPrepared = prepareEmailHtmlForDelivery({
    htmlContent: customHtml,
    hostedDefaultLogoUrl: cdnUrl,
    allowInlineCidAttachment: true,
  });
  assert.equal(cidPrepared.htmlContent.includes('src="cid:dept-logo-png@uetmardan.edu.pk"'), true);
  assert.equal(cidPrepared.inlineAttachments.length, 1);
  assert.equal(cidPrepared.inlineAttachments[0].name, 'dept-logo-png@uetmardan.edu.pk');

  // REST API / Campaign mode (allowInlineCidAttachment: false) NEVER emits cid: and rewrites to Vercel HTTPS CDN URL
  const restPrepared = prepareEmailHtmlForDelivery({
    htmlContent: customHtml,
    hostedDefaultLogoUrl: cdnUrl,
    allowInlineCidAttachment: false,
  });
  assert.equal(restPrepared.htmlContent.includes(cdnUrl), true);
  assert.equal(restPrepared.htmlContent.includes('cid:'), false);
  assert.equal(restPrepared.inlineAttachments.length, 0);
});

test('department logo takes priority for Department Portals, defaults to University Logo when unset/generic or in University Central Portal', () => {
  const demo = createDemoWorkspaceData();
  const customDeptLogo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const sampleRecipient = {
    id: 'r-logo-1',
    sourceType: 'record' as const,
    email: 'student@uetmardan.edu.pk',
    name: 'Zainab Ali',
    regNo: '23MDBCS101',
    formId: demo.forms[0].id,
    formTitle: 'CS Orientation',
    formCategory: 'Notice',
    status: 'Verified',
    certificateId: 'CS-CERT-101',
    verificationCode: 'CS-VER-101',
    verificationUrl: 'https://portal.uetmardan.edu.pk/?verify=r-logo-1',
    formUrl: 'https://portal.uetmardan.edu.pk/?form=cs',
  };

  // Generic placeholder path is NOT treated as a custom department logo
  assert.equal(hasCustomDepartmentLogo(''), false);
  assert.equal(hasCustomDepartmentLogo(GENERIC_PLACEHOLDER_DEPT_LOGO_PATH), false);
  assert.equal(hasCustomDepartmentLogo('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(hasCustomDepartmentLogo(customDeptLogo), true);
  assert.equal(hasCustomDepartmentLogo('https://dept.uetmardan.edu.pk/cs-logo.png'), true);

  // 1) Department with NO custom logo (only generic placeholder) falls back to University Logo
  const fallbackRes = resolveEmailHeaderLogoUrl(
    { ...demo.settings, departmentId: 'dept-cs', logoDataUrl: GENERIC_PLACEHOLDER_DEPT_LOGO_PATH },
    'https://portal.uetmardan.edu.pk',
    { forDelivery: true }
  );
  assert.equal(fallbackRes.source, 'university');
  assert.equal(fallbackRes.src, 'https://portal.uetmardan.edu.pk/assets/aistudio/small_logo_3a03b7a5.png');

  // 2) Department WITH its own custom logo uses its department logo
  const deptRes = resolveEmailHeaderLogoUrl(
    { ...demo.settings, departmentId: 'dept-cs', logoDataUrl: customDeptLogo },
    'https://portal.uetmardan.edu.pk',
    { forDelivery: true }
  );
  assert.equal(deptRes.source, 'department');
  assert.equal(deptRes.src, customDeptLogo);

  // 3) University Central Portal (uni-central) always uses University Logo even if logoDataUrl is set
  const centralRes = resolveEmailHeaderLogoUrl(
    { ...demo.settings, departmentId: 'uni-central', logoDataUrl: customDeptLogo },
    'https://portal.uetmardan.edu.pk',
    { forDelivery: true }
  );
  assert.equal(centralRes.source, 'university');
  assert.equal(centralRes.src, 'https://portal.uetmardan.edu.pk/assets/aistudio/small_logo_3a03b7a5.png');

  // Rendered HTML reflects department logo & alt text when department has its own logo
  const htmlWithDeptLogo = buildBrandedEmailHtml({
    subject: 'CS Department Notice',
    bodyText: 'Dear Student,\n\nClasses resume Monday.',
    settings: {
      ...demo.settings,
      departmentId: 'dept-cs',
      departmentName: 'Department of Computer Science',
      logoDataUrl: customDeptLogo,
    },
    recipient: sampleRecipient,
    origin: 'https://portal.uetmardan.edu.pk',
    forDelivery: true,
  });
  assert.equal(htmlWithDeptLogo.includes(customDeptLogo), true);
  assert.equal(htmlWithDeptLogo.includes('alt="Department of Computer Science"'), true);
});

test('Phone and WhatsApp query contact helpers normalize numbers safely and render clickable footer links', () => {
  assert.equal(sanitizeEmailContactPhone('+92 (937) 923-0295'), '+92 (937) 923-0295');
  assert.equal(sanitizeEmailContactPhone('abc'), '');
  assert.equal(sanitizeEmailContactPhone('0300<script>1234567'), '03001234567');

  // Local Pakistani 11-digit 03xx number converts to 923xx for wa.me
  assert.equal(buildEmailWhatsAppUrl('0300-1234567'), 'https://wa.me/923001234567');
  assert.equal(buildEmailWhatsAppUrl('+92 312 9876543'), 'https://wa.me/923129876543');
  assert.equal(buildEmailWhatsAppUrl('00923451112222'), 'https://wa.me/923451112222');
  assert.equal(buildEmailWhatsAppUrl('123'), '');

  const demo = createDemoWorkspaceData();
  const sampleRecipient = {
    id: 'r-query-1',
    sourceType: 'record' as const,
    email: 'ali@uetmardan.edu.pk',
    name: 'Ali Raza',
    regNo: '23MDBCS102',
    formId: demo.forms[0].id,
    formTitle: 'AI Workshop',
    formCategory: 'Workshop',
    status: 'Verified',
    certificateId: 'CS-CERT-102',
    verificationCode: 'CS-VER-102',
    verificationUrl: 'https://portal.uetmardan.edu.pk/?verify=r-query-1',
    formUrl: 'https://portal.uetmardan.edu.pk/?form=ai',
  };
  const html = buildBrandedEmailHtml({
    subject: 'Workshop Registration Confirmation',
    bodyText: 'Dear Ali,\n\nYour seat is confirmed.',
    settings: demo.settings,
    recipient: sampleRecipient,
    replyToEmail: 'coordinator@uetmardan.edu.pk',
    queryPhone: '+92 937 9230295',
    queryWhatsApp: '0300 1234567',
    origin: 'https://portal.uetmardan.edu.pk',
  });

  assert.equal(html.includes('mailto:coordinator@uetmardan.edu.pk'), true);
  assert.equal(html.includes('tel:+929379230295'), true);
  assert.equal(html.includes('+92 937 9230295'), true);
  assert.equal(html.includes('WhatsApp: <a href="https://wa.me/923001234567"'), true);
  assert.equal(html.includes('>0300 1234567</a>'), true);
  // Ensure no Brevo / API wording leaks into footer
  assert.equal(/\bbrevo\b/i.test(html), false);
  assert.equal(/\bapi\b/i.test(html), false);
});

test('renders sanitized Submit Query Online link in email footer when queryPortalUrl is provided', () => {
  const demo = createDemoWorkspaceData();
  const sampleRecipient = {
    id: 'r-query-portal-1',
    sourceType: 'record' as const,
    email: 'student@uetmardan.edu.pk',
    name: 'Hina Khan',
    regNo: '23MDBCS111',
    formId: demo.forms[0].id,
    formTitle: 'AI Workshop',
    formCategory: 'Workshop',
    status: 'Verified',
    certificateId: 'CS-CERT-111',
    verificationCode: 'CS-VER-111',
    verificationUrl: 'https://deptos-uetm.vercel.app/?verify=r-query-portal-1',
    formUrl: 'https://deptos-uetm.vercel.app/?form=ai',
  };

  const withQueryLink = buildBrandedEmailHtml({
    subject: 'Workshop Schedule',
    bodyText: 'Dear Hina,\n\nSee you tomorrow.',
    settings: demo.settings,
    recipient: sampleRecipient,
    queryPortalUrl: 'https://deptos-uetm.vercel.app/?query=form-1&org=dept-cs',
    origin: 'https://deptos-uetm.vercel.app',
  });
  assert.equal(
    withQueryLink.includes('href="https://deptos-uetm.vercel.app/?query=form-1&amp;org=dept-cs"'),
    true
  );
  assert.equal(withQueryLink.includes('Submit Query Online'), true);

  const withUnsafeLink = buildBrandedEmailHtml({
    subject: 'Workshop Schedule',
    bodyText: 'Dear Hina,\n\nSee you tomorrow.',
    settings: demo.settings,
    recipient: sampleRecipient,
    queryPortalUrl: 'javascript:alert(1)',
    origin: 'https://deptos-uetm.vercel.app',
  });
  assert.equal(withUnsafeLink.includes('Submit Query Online'), false);
  assert.equal(withUnsafeLink.includes('javascript:'), false);
});

test('resolveEmailBrandIdentity normalizes legacy Central Portal titles to University Portal and preserves custom portal names', () => {
  const legacyCentralBrand = resolveEmailBrandIdentity({
    departmentId: 'uni-central',
    universityName: 'University of Engineering and Technology Mardan',
    departmentName: 'University of Engineering and Technology Mardan — Central Portal',
  });
  assert.equal(legacyCentralBrand.mastheadKicker, 'University Portal');
  assert.equal(legacyCentralBrand.mastheadTitle, 'University of Engineering and Technology Mardan');
  assert.equal(
    legacyCentralBrand.footerOrgLine,
    'University of Engineering and Technology Mardan · University Portal'
  );
  assert.equal(legacyCentralBrand.signaturePrimary, 'University Portal');

  const customPortalBrand = resolveEmailBrandIdentity({
    departmentId: 'uni-central',
    universityName: 'University of Engineering and Technology Mardan',
    departmentName: 'University of Engineering and Technology Mardan — Official Events Portal',
  });
  assert.equal(customPortalBrand.mastheadKicker, 'Official Events Portal');
  assert.equal(customPortalBrand.mastheadTitle, 'University of Engineering and Technology Mardan');
  assert.equal(
    customPortalBrand.footerOrgLine,
    'University of Engineering and Technology Mardan · Official Events Portal'
  );
  assert.equal(customPortalBrand.signaturePrimary, 'Official Events Portal');

  const deptBrand = resolveEmailBrandIdentity({
    departmentId: 'dept-cs',
    universityName: 'University of Engineering and Technology Mardan',
    departmentName: 'Department of Computer Science',
  });
  assert.equal(deptBrand.mastheadKicker, 'University of Engineering and Technology Mardan');
  assert.equal(deptBrand.mastheadTitle, 'Department of Computer Science');
  assert.equal(
    deptBrand.footerOrgLine,
    'Department of Computer Science · University of Engineering and Technology Mardan'
  );

  const demo = createDemoWorkspaceData();
  const centralSettings = {
    ...demo.settings,
    departmentId: 'uni-central',
    universityName: 'University of Engineering and Technology Mardan',
    departmentName: 'University of Engineering and Technology Mardan — Central Portal',
    defaultPostSignature: '',
  };
  const preset = buildPresetEmailTemplate({
    preset: 'announcement',
    form: { ...demo.forms[0], title: 'DevFest Peshawar 2026' },
    settings: centralSettings,
  });
  assert.match(preset.body, /Warm regards,/);
  assert.equal(preset.body.includes('We are pleased to share an official update'), false);

  const html = buildBrandedEmailHtml({
    subject: preset.subject,
    bodyText: preset.body,
    settings: centralSettings,
    recipient: {
      id: 'r-exec-1',
      sourceType: 'record',
      email: 'mohsin@uetmardan.edu.pk',
      name: 'Muhammad Mohsin Hayat',
      regNo: '25MDSE015',
      formId: 'f1',
      formTitle: 'DevFest Peshawar 2026',
      formCategory: 'Event',
      status: 'Verified',
      certificateId: 'CERT-DEPTOS-CENTRAL-2026-569T82-INL6',
      verificationCode: 'DEPTOS-CENTRAL-2026-569T82-INL6',
      verificationUrl: 'https://deptos-uetm.vercel.app/?verify=r-exec-1',
      formUrl: 'https://deptos-uetm.vercel.app/?form=f1',
    },
    includeVerificationBox: true,
    includeSummaryCard: true,
    hasVerificationBadgeAttachment: true,
    layoutStyle: 'executive',
    categoryLabel: 'Official Announcement',
    issuedDateLabel: 'Dec 11, 2026',
    origin: 'https://deptos-uetm.vercel.app',
  });

  // Never prints the full university name twice inside the masthead or footer line
  assert.equal(
    html.includes(
      'University of Engineering and Technology Mardan &middot; University of Engineering and Technology Mardan'
    ),
    false
  );
  assert.equal(html.includes('email-grid-row'), true);
  assert.equal(html.includes('email-ver-code'), true);
  assert.equal(html.includes('DEPTOS-CENTRAL-2026-569T82-INL6'), true);
});





import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { IncomingMessage } from 'http';
import {
  SlidingWindowRateLimiter,
  authenticatePortalRequest,
  getTrustedClientIp,
  isConfiguredAdminEmail,
  isPrivateOrReservedIpAddress,
  issueSignedPortalToken,
  validateExternalOriginFromReq,
  verifySignedPortalToken,
} from './serverAuth.ts';
import { isSafeExternalConnectorUrl } from './aiServerHelpers.ts';
import { buildAuditLogsCsv } from './logsAnalytics.ts';
import { buildAttendanceCsv } from './attendanceEngine.ts';
import { buildExecutiveDigestCsv, type UniversityExecutiveDigest } from './universityExecutiveDigest.ts';
import { buildDepartmentSummaryCsv, type DepartmentAnalyticsSummary } from './departmentAnalytics.ts';
import { hashStaffPasscode, verifyStaffPasscode } from './staffRoles.ts';
import { StaffServerStore } from './staffServerStore.ts';
import { createDemoWorkspaceData } from '../data/seedData.ts';

test('issueSignedPortalToken and verifySignedPortalToken validate integrity and reject tampering or expiration', () => {
  const { token, expiresAt } = issueSignedPortalToken({
    typ: 'admin',
    sub: 'admin-uid-1',
    email: 'admin@uetmardan.edu.pk',
    mode: 'firebase',
  });

  assert.ok(token.startsWith('dptok_'));
  assert.ok(expiresAt > Date.now());

  const verified = verifySignedPortalToken(token);
  assert.ok(verified);
  assert.equal(verified?.typ, 'admin');
  assert.equal(verified?.sub, 'admin-uid-1');
  assert.equal(verified?.email, 'admin@uetmardan.edu.pk');

  // Tampering signature must fail
  const [prefixAndPayload, sigHex] = token.split('.');
  const flippedSig = (sigHex[0] === 'a' ? 'b' : 'a') + sigHex.slice(1);
  assert.equal(verifySignedPortalToken(`${prefixAndPayload}.${flippedSig}`), null);

  // Tampering payload claims (e.g. escalating department -> admin) must fail
  const payloadB64 = prefixAndPayload.slice('dptok_'.length);
  const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<string, unknown>;
  decoded.sub = 'hijacked-uid';
  const forgedPayloadB64 = Buffer.from(JSON.stringify(decoded), 'utf8').toString('base64url');
  assert.equal(verifySignedPortalToken(`dptok_${forgedPayloadB64}.${sigHex}`), null);

  // Reject non-prefix tokens
  assert.equal(verifySignedPortalToken('DeptOS-Admin'), null);
  assert.equal(verifySignedPortalToken(''), null);
});

test('SlidingWindowRateLimiter enforces per-key limits and bounded bucket capacity', () => {
  const limiter = new SlidingWindowRateLimiter({
    maxAttempts: 3,
    windowMs: 60_000,
    maxBuckets: 100,
  });

  const t0 = 1_700_000_000_000;
  assert.equal(limiter.consume('ip:1.2.3.4', t0).allowed, true);
  assert.equal(limiter.consume('ip:1.2.3.4', t0 + 10).allowed, true);
  assert.equal(limiter.consume('ip:1.2.3.4', t0 + 20).allowed, true);
  const fourth = limiter.consume('ip:1.2.3.4', t0 + 30);
  assert.equal(fourth.allowed, false);
  assert.equal(limiter.isBlocked('ip:1.2.3.4', t0 + 30), true);

  // Resets after window expiry
  assert.equal(limiter.consume('ip:1.2.3.4', t0 + 61_000).allowed, true);

  // Explicit reset unblocks
  limiter.consume('ip:1.2.3.4', t0 + 61_005);
  limiter.consume('ip:1.2.3.4', t0 + 61_010);
  assert.equal(limiter.consume('ip:1.2.3.4', t0 + 61_020).allowed, false);
  limiter.reset('ip:1.2.3.4');
  assert.equal(limiter.consume('ip:1.2.3.4', t0 + 61_030).allowed, true);

  // Bounded eviction works under large key flood without throwing
  for (let i = 0; i < 250; i += 1) {
    assert.equal(limiter.consume(`flood:${i}`, t0 + 100_000).allowed, true);
  }
});

test('getTrustedClientIp ignores spoofed X-Forwarded-For unless TRUST_PROXY is enabled', () => {
  const prevTrust = process.env.TRUST_PROXY;
  const prevVercel = process.env.VERCEL;
  try {
    delete process.env.TRUST_PROXY;
    delete process.env.VERCEL;

    const fakeReq = {
      headers: { 'x-forwarded-for': '8.8.8.8, 1.1.1.1' },
      socket: { remoteAddress: '::ffff:198.51.100.42' },
    } as unknown as IncomingMessage & { headers: Record<string, string | string[] | undefined>; ip?: string };

    assert.equal(getTrustedClientIp(fakeReq), '198.51.100.42');

    process.env.TRUST_PROXY = 'true';
    assert.equal(getTrustedClientIp(fakeReq), '8.8.8.8');
  } finally {
    if (prevTrust === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrust;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test('validateExternalOriginFromReq blocks injected headers and validates hosts', () => {
  const prevAppUrl = process.env.APP_URL;
  const prevVercelUrl = process.env.VERCEL_URL;
  const prevTrust = process.env.TRUST_PROXY;
  try {
    delete process.env.APP_URL;
    delete process.env.VERCEL_URL;
    delete process.env.TRUST_PROXY;

    const injectedReq = {
      headers: {
        host: 'evil.com/path?x=1',
        'x-forwarded-host': 'attacker.example',
      },
      protocol: 'http',
    } as unknown as IncomingMessage & { headers: Record<string, string | string[] | undefined>; protocol?: string };

    assert.equal(validateExternalOriginFromReq(injectedReq), 'http://localhost:3000');

    const validReq = {
      headers: { host: 'portal.uetmardan.edu.pk' },
      protocol: 'http',
    } as unknown as IncomingMessage & { headers: Record<string, string | string[] | undefined>; protocol?: string };

    assert.equal(validateExternalOriginFromReq(validReq), 'http://portal.uetmardan.edu.pk');

    process.env.APP_URL = 'https://events.uetmardan.edu.pk/some/path';
    assert.equal(validateExternalOriginFromReq(injectedReq), 'https://events.uetmardan.edu.pk');
  } finally {
    if (prevAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = prevAppUrl;
    if (prevVercelUrl === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = prevVercelUrl;
    if (prevTrust === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrust;
  }
});

test('isPrivateOrReservedIpAddress and isSafeExternalConnectorUrl block internal/metadata targets', () => {
  const blockedIps = [
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
  ];
  for (const ip of blockedIps) {
    assert.equal(isPrivateOrReservedIpAddress(ip), true, `Expected ${ip} to be blocked`);
  }

  assert.equal(isPrivateOrReservedIpAddress('8.8.8.8'), false);
  assert.equal(isPrivateOrReservedIpAddress('1.1.1.1'), false);

  assert.equal(isSafeExternalConnectorUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeExternalConnectorUrl('https://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeExternalConnectorUrl('https://localhost:3000/api/health'), false);
  assert.equal(isSafeExternalConnectorUrl('https://127.0.0.1/secret'), false);
  assert.equal(isSafeExternalConnectorUrl('https://example.com:8443/hook'), false);
  assert.equal(isSafeExternalConnectorUrl('https://script.google.com/macros/s/abc/exec'), true);
});

test('authenticatePortalRequest verifies valid signed tokens and ignores legacy spoof headers', async () => {
  const spoofReq = {
    headers: {
      'x-requested-with': 'DeptOS-Admin',
      'x-deptos-admin': '1',
    },
  };
  assert.equal(await authenticatePortalRequest(spoofReq), null);

  const deptToken = issueSignedPortalToken({
    typ: 'department',
    sub: 'dept-cs',
    email: 'cs@uetmardan.edu.pk',
    workspaceId: 'ws-dept-cs',
    departmentId: 'dept-cs',
  });
  const actor = await authenticatePortalRequest({
    headers: { authorization: `Bearer ${deptToken.token}` },
  });
  assert.ok(actor);
  assert.equal(actor?.role, 'department');
  assert.equal(actor?.workspaceId, 'ws-dept-cs');
  assert.equal(isConfiguredAdminEmail('23mdbcs468@uetmardan.edu.pk'), true);
  assert.equal(isConfiguredAdminEmail('saadullahaps@gmail.com'), true);
  assert.equal(isConfiguredAdminEmail('attacker@example.com'), false);
});

test('CSV export builders neutralize spreadsheet formula prefixes while preserving phone numbers', () => {
  const logsCsv = buildAuditLogsCsv([
    {
      id: 'a1',
      timestamp: '2026-12-01T10:00:00.000Z',
      actorId: 'u1',
      actorName: '=CMD|calc',
      actorUsername: '+SUM(1,2)',
      actorRole: 'admin',
      portal: '@EVIL',
      action: 'portal_open',
      summary: '-HYPERLINK("https://evil.com")',
    },
  ]);
  assert.ok(logsCsv.includes("'=CMD|calc"));
  assert.ok(logsCsv.includes("'+SUM(1,2)"));
  assert.ok(logsCsv.includes("'@EVIL"));
  assert.ok(logsCsv.includes("'-HYPERLINK"));

  const demo = createDemoWorkspaceData();
  const form = demo.forms[0];
  const maliciousRecord = {
    ...demo.records[0],
    data: {
      ...demo.records[0].data,
      fullName: '=IMPORTXML("https://evil.test","//x")',
      whatsapp: '+92 343 3885835',
    },
  };
  const attCsv = buildAttendanceCsv(form, [maliciousRecord], demo.settings.refPrefix);
  assert.ok(attCsv.includes("'=IMPORTXML"));
  assert.ok(attCsv.includes('"+92 343 3885835"'));

  const digestCsv = buildExecutiveDigestCsv({
    generatedAt: '2026-12-01T00:00:00.000Z',
    totals: {
      totalPortals: 1,
      totalForms: 1,
      activeForms: 1,
      totalRegistrations: 1,
      verifiedRegistrations: 1,
      verificationRatePct: 100,
      totalPresentCheckIns: 1,
      avgAttendanceRatePct: 100,
      totalFeeCollected: 0,
      primaryCurrency: 'PKR',
      totalCertificatesIssued: 0,
      highConflictCount: 0,
      totalConflictCount: 0,
    },
    departmentScorecards: [
      {
        portalId: 'p1',
        workspaceId: 'w1',
        departmentName: '=1+1',
        shortCode: '@CS',
        isCentralPortal: false,
        totalForms: 1,
        activeForms: 1,
        totalRegistrations: 1,
        verifiedRegistrations: 1,
        verificationRatePct: 100,
        presentCheckIns: 1,
        attendanceRatePct: 100,
        feeCollected: 0,
        certificatesIssued: 0,
        conflictCount: 0,
      },
    ],
    timeline: [],
    conflicts: [],
  } as UniversityExecutiveDigest);
  assert.ok(digestCsv.includes("'=1+1"));
  assert.ok(digestCsv.includes("'@CS"));

  const deptCsv = buildDepartmentSummaryCsv(
    {
      departments: [
        {
          key: 'cs',
          name: '+CMD',
          shortCode: '-CS',
          accentColor: '#000',
          colorTokens: {
            accentHex: '#000',
            barClass: '',
            softBgClass: '',
            borderClass: '',
            textClass: '',
            codeBgClass: '',
          },
          strength: 1,
          present: 1,
          absent: 0,
          attendanceRate: 100,
          verified: 1,
          pending: 0,
          flagged: 0,
          sharePercent: 100,
          qrCheckIns: 1,
          manualCheckIns: 0,
          recordIds: ['r1'],
        },
      ],
      totals: {
        totalStrength: 1,
        totalPresent: 1,
        totalAbsent: 0,
        overallAttendanceRate: 100,
        totalVerified: 1,
        totalPending: 0,
        totalFlagged: 0,
        departmentCount: 1,
        namedDepartmentCount: 1,
        topStrengthDepartment: null,
        topAttendanceDepartment: null,
        lowestAttendanceDepartment: null,
      },
      recordDepartmentMap: {},
    } as DepartmentAnalyticsSummary,
    '=SCOPE'
  );
  assert.ok(deptCsv.includes("'=SCOPE"));
  assert.ok(deptCsv.includes("'+CMD"));
  assert.ok(deptCsv.includes("'-CS"));
});

test('staff passcode hashing uses PBKDF2-SHA256 v2 and maintains legacy v1 hash compatibility', async () => {
  const { passcodeHash, passcodeSalt } = await hashStaffPasscode('7391');
  assert.ok(passcodeHash.startsWith('pbkdf2_v2:'));
  assert.equal(await verifyStaffPasscode('7391', passcodeSalt, passcodeHash), true);
  assert.equal(await verifyStaffPasscode('0000', passcodeSalt, passcodeHash), false);

  // Legacy v1 salted SHA-256 hash compatibility check
  const legacySalt = '00112233445566778899aabbccddeeff';
  const r1 = crypto.createHash('sha256').update(`deptos-staff-v1:${legacySalt}:4321`, 'utf8').digest('hex');
  const legacyHash = crypto.createHash('sha256').update(`${legacySalt}:${r1}`, 'utf8').digest('hex');
  assert.equal(await verifyStaffPasscode('4321', legacySalt, legacyHash), true);
  assert.equal(await verifyStaffPasscode('9999', legacySalt, legacyHash), false);

  // Server store verifies both PBKDF2 v2 and legacy v1
  const store = new StaffServerStore();
  store.syncAccounts([
    {
      id: 'st-v2',
      name: 'V2 User',
      username: 'user.v2',
      role: 'attendance_officer',
      passcodeHash,
      passcodeSalt,
      assignedFormIds: [],
      active: true,
      createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'st-v1',
      name: 'V1 User',
      username: 'user.v1',
      role: 'form_creator',
      passcodeHash: legacyHash,
      passcodeSalt: legacySalt,
      assignedFormIds: [],
      active: true,
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  ]);

  assert.equal(store.login('user.v2', '7391').ok, true);
  assert.equal(store.login('user.v2', '0000').ok, false);
  assert.equal(store.login('user.v1', '4321').ok, true);
  assert.equal(store.login('user.v1', '0000').ok, false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm } from '../types';
import {
  buildRosterHashesFromRecords,
  buildRosterHashesFromText,
  computeQuickWindowCloseAt,
  createSeminarCertificateFormTemplate,
  extendCloseAtWindow,
  formatClaimCountdown,
  generateSeminarPin,
  hashRosterIdentifier,
  isInstantCertificateClaimForm,
  isInstantCertificateReady,
  normalizeRosterIdentifier,
  normalizeSeminarPin,
  resolveClaimVerificationMode,
  resolveInstantClaimBehavior,
  validateSeminarAccessPin,
  validateSeminarRosterMatch,
} from './seminarCertificateClaim';
import { evaluateFormAvailability } from './formLifecycle';
import { applyRecordAttendance } from './attendanceEngine';

function makeSeminarForm(overrides: Partial<DeptForm> = {}): DeptForm {
  const base = createSeminarCertificateFormTemplate(
    {
      departmentName: 'Department of Computer Science',
      universityName: 'UET Mardan',
    },
    new Date('2026-12-04T10:00:00Z').getTime()
  );
  return {
    ...base,
    ...overrides,
    certificateConfig: overrides.certificateConfig
      ? overrides.certificateConfig
      : {
          ...base.certificateConfig!,
          templateDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
          ownerFormId: overrides.id || base.id,
        },
  };
}

test('normalizeSeminarPin strips spaces and uppercases cleanly', () => {
  assert.equal(normalizeSeminarPin('  ab 42  '), 'AB42');
  assert.equal(normalizeSeminarPin('4829'), '4829');
  assert.equal(normalizeSeminarPin(''), '');
});

test('generateSeminarPin creates readable numeric PINs of requested length', () => {
  for (let i = 0; i < 20; i += 1) {
    const pin = generateSeminarPin(4);
    assert.match(pin, /^[1-9][0-9]{3}$/);
  }
  const pin6 = generateSeminarPin(6);
  assert.match(pin6, /^[1-9][0-9]{5}$/);
});

test('validateSeminarAccessPin enforces optional Seminar Hall PIN when enabled', () => {
  const formWithPin = makeSeminarForm();
  formWithPin.certificateConfig = {
    ...formWithPin.certificateConfig!,
    claimVerificationMode: 'pin',
    requireAccessPin: true,
    accessPin: 'AI26',
  };

  assert.equal(resolveClaimVerificationMode(formWithPin), 'pin');
  assert.equal(validateSeminarAccessPin(formWithPin, '').valid, false);
  assert.equal(validateSeminarAccessPin(formWithPin, '9999').valid, false);
  assert.equal(validateSeminarAccessPin(formWithPin, ' ai26 ').valid, true);
  assert.equal(validateSeminarAccessPin(formWithPin, 'AI26').valid, true);

  const formNoPin = makeSeminarForm();
  formNoPin.certificateConfig = {
    ...formNoPin.certificateConfig!,
    claimVerificationMode: 'open',
    requireAccessPin: false,
    accessPin: 'AI26',
  };
  assert.equal(validateSeminarAccessPin(formNoPin, '').valid, true);
  assert.equal(validateSeminarAccessPin(formNoPin, '').required, false);
});

test('Roster Match mode normalizes emails & roll numbers, hashes safely, and blocks non-roster visitors', () => {
  const form = makeSeminarForm({ id: 'form-roster-1' });
  assert.equal(normalizeRosterIdentifier('  22MDCS-001 '), '22mdcs001');
  assert.equal(normalizeRosterIdentifier(' Alice@UETMardan.EDU.PK '), 'alice@uetmardan.edu.pk');

  const parsed = buildRosterHashesFromText(
    form.id,
    '22MDCS-001, student.one@uetmardan.edu.pk\n22MDCS-002'
  );
  assert.equal(parsed.totalCount, 3);
  assert.equal(parsed.addedCount, 3);
  // Ensure raw email is never stored in hashes
  assert.equal(
    parsed.hashes.some((h) => h.includes('student.one')),
    false
  );
  assert.equal(
    parsed.hashes.includes(hashRosterIdentifier(form.id, '22mdcs 001')),
    true
  );

  const rosterForm: DeptForm = {
    ...form,
    certificateConfig: {
      ...form.certificateConfig!,
      claimVerificationMode: 'roster',
      requireAccessPin: false,
      rosterAllowedHashes: parsed.hashes,
      rosterAllowedCount: parsed.totalCount,
    },
  };

  assert.equal(resolveClaimVerificationMode(rosterForm), 'roster');
  assert.equal(resolveInstantClaimBehavior(rosterForm).requireRosterMatch, true);
  assert.equal(resolveInstantClaimBehavior(rosterForm).requireAccessPin, false);

  // Authorized roll number (different casing/spacing) passes
  const matchByRoll = validateSeminarRosterMatch(rosterForm, {
    fullName: 'Ali Khan',
    regNo: '22mdcs 001',
    email: 'other@example.com',
  });
  assert.equal(matchByRoll.valid, true);

  // Authorized email passes
  const matchByEmail = validateSeminarRosterMatch(rosterForm, {
    fullName: 'Sara Ahmad',
    regNo: 'UNLISTED-99',
    email: 'STUDENT.ONE@uetmardan.edu.pk',
  });
  assert.equal(matchByEmail.valid, true);

  // Unauthorized outsider is strictly blocked
  const outsider = validateSeminarRosterMatch(rosterForm, {
    fullName: 'Random Outsider',
    regNo: '99FAKE-999',
    email: 'outsider@gmail.com',
  });
  assert.equal(outsider.valid, false);
  assert.match(outsider.error || '', /authorized seminar roster/i);
});

test('buildRosterHashesFromRecords syncs from source form and respects checkedInOnly toggle', () => {
  const sourceForm = makeSeminarForm({ id: 'reg-form-1' });
  const records = [
    applyRecordAttendance(
      {
        id: 'r1',
        formId: 'reg-form-1',
        submittedAt: '2026-12-04T09:00:00Z',
        status: 'Verified',
        syncState: 'Synced',
        data: { fullName: 'Ayesha', regNo: '23MDCS-10', email: 'ayesha@uetmardan.edu.pk' },
      },
      'Present',
      'qr'
    ),
    applyRecordAttendance(
      {
        id: 'r2',
        formId: 'reg-form-1',
        submittedAt: '2026-12-04T09:05:00Z',
        status: 'Pending',
        syncState: 'Synced',
        data: { fullName: 'Bilal', regNo: '23MDCS-11', email: 'bilal@uetmardan.edu.pk' },
      },
      'Absent',
      'manual'
    ),
  ];

  const allSynced = buildRosterHashesFromRecords({
    targetFormId: 'cert-form-1',
    sourceForm,
    records,
    checkedInOnly: false,
  });
  assert.equal(allSynced.matchedRecords, 2);
  assert.equal(allSynced.totalCount, 4); // 2 regNos + 2 emails

  const presentOnly = buildRosterHashesFromRecords({
    targetFormId: 'cert-form-1',
    sourceForm,
    records,
    checkedInOnly: true,
  });
  assert.equal(presentOnly.matchedRecords, 1);
  assert.equal(presentOnly.totalCount, 2);
  assert.equal(
    presentOnly.hashes.includes(hashRosterIdentifier('cert-form-1', 'ayesha@uetmardan.edu.pk')),
    true
  );
  assert.equal(
    presentOnly.hashes.includes(hashRosterIdentifier('cert-form-1', 'bilal@uetmardan.edu.pk')),
    false
  );
});

test('resolveInstantClaimBehavior suppresses Verification Badge and defaults email attachment to PDF + verification link', () => {
  const readyForm = makeSeminarForm();
  assert.equal(isInstantCertificateClaimForm(readyForm), true);
  assert.equal(isInstantCertificateReady(readyForm), true);

  const behavior = resolveInstantClaimBehavior(readyForm);
  assert.equal(behavior.instantClaim, true);
  assert.equal(behavior.certificateReady, true);
  assert.equal(behavior.autoDownloadPdf, true);
  assert.equal(behavior.autoDownloadPng, true);
  assert.equal(behavior.autoEmailCertificate, true);
  assert.equal(behavior.emailAttachmentFormat, 'pdf');
  assert.equal(behavior.suppressVerificationBadge, true);

  // Without uploaded template, instant claim is NOT ready so it will never crash on submit
  const unreadyForm = createSeminarCertificateFormTemplate({
    departmentName: 'CS Dept',
    universityName: 'UETM',
  });
  assert.equal(isInstantCertificateClaimForm(unreadyForm), true);
  assert.equal(isInstantCertificateReady(unreadyForm), false);
  const unreadyBehavior = resolveInstantClaimBehavior(unreadyForm);
  assert.equal(unreadyBehavior.certificateReady, false);
  assert.equal(unreadyBehavior.autoDownloadPdf, false);
});

test('timed claim window presets, extensions, and live countdown work accurately', () => {
  const baseMs = new Date(2026, 11, 4, 14, 0, 0).getTime();
  const closeAt30 = computeQuickWindowCloseAt(30, baseMs);
  assert.equal(closeAt30, '2026-12-04T14:30');

  const countdownMid = formatClaimCountdown(closeAt30, baseMs + 26 * 60_000);
  assert.equal(countdownMid.hasDeadline, true);
  assert.equal(countdownMid.expired, false);
  assert.equal(countdownMid.formatted, '04:00');
  assert.equal(countdownMid.urgent, true);

  const countdownExpired = formatClaimCountdown(closeAt30, baseMs + 31 * 60_000);
  assert.equal(countdownExpired.expired, true);
  assert.equal(countdownExpired.formatted, '00:00');

  // Extending an active window adds to the remaining time
  const extended = extendCloseAtWindow(closeAt30, 15, baseMs + 10 * 60_000);
  assert.equal(extended, '2026-12-04T14:45');

  // Extending an already expired window restarts from now
  const restarted = extendCloseAtWindow(closeAt30, 10, baseMs + 40 * 60_000);
  assert.equal(restarted, '2026-12-04T14:50');
});

test('closed or expired seminar certificate form completely blocks submissions', () => {
  const baseMs = new Date(2026, 11, 4, 14, 0, 0).getTime();
  const form = makeSeminarForm({
    status: 'Active',
    closeAt: computeQuickWindowCloseAt(15, baseMs),
  });

  // Active inside window
  assert.equal(evaluateFormAvailability(form, [], baseMs + 5 * 60_000).canAccept, true);

  // Expired after 15 minutes -> blocked
  const expiredAvail = evaluateFormAvailability(form, [], baseMs + 16 * 60_000);
  assert.equal(expiredAvail.canAccept, false);
  assert.equal(expiredAvail.reason, 'deadline_passed');

  // Admin clicks Close Responses Now -> blocked even inside timer
  const manualClosed = evaluateFormAvailability(
    { ...form, status: 'Closed' },
    [],
    baseMs + 2 * 60_000
  );
  assert.equal(manualClosed.canAccept, false);
  assert.equal(manualClosed.reason, 'closed');
});

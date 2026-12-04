import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm } from '../types';
import {
  computeQuickWindowCloseAt,
  createSeminarCertificateFormTemplate,
  extendCloseAtWindow,
  formatClaimCountdown,
  generateSeminarPin,
  isInstantCertificateClaimForm,
  isInstantCertificateReady,
  normalizeSeminarPin,
  resolveInstantClaimBehavior,
  validateSeminarAccessPin,
} from './seminarCertificateClaim';
import { evaluateFormAvailability } from './formLifecycle';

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
    requireAccessPin: true,
    accessPin: 'AI26',
  };

  assert.equal(validateSeminarAccessPin(formWithPin, '').valid, false);
  assert.equal(validateSeminarAccessPin(formWithPin, '9999').valid, false);
  assert.equal(validateSeminarAccessPin(formWithPin, ' ai26 ').valid, true);
  assert.equal(validateSeminarAccessPin(formWithPin, 'AI26').valid, true);

  const formNoPin = makeSeminarForm();
  formNoPin.certificateConfig = {
    ...formNoPin.certificateConfig!,
    requireAccessPin: false,
    accessPin: 'AI26',
  };
  assert.equal(validateSeminarAccessPin(formNoPin, '').valid, true);
  assert.equal(validateSeminarAccessPin(formNoPin, '').required, false);
});

test('resolveInstantClaimBehavior suppresses Verification Badge and enables PDF + PNG + Email when template exists', () => {
  const readyForm = makeSeminarForm();
  assert.equal(isInstantCertificateClaimForm(readyForm), true);
  assert.equal(isInstantCertificateReady(readyForm), true);

  const behavior = resolveInstantClaimBehavior(readyForm);
  assert.equal(behavior.instantClaim, true);
  assert.equal(behavior.certificateReady, true);
  assert.equal(behavior.autoDownloadPdf, true);
  assert.equal(behavior.autoDownloadPng, true);
  assert.equal(behavior.autoEmailCertificate, true);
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

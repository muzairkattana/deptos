import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, FormRecord } from '../types';
import { ATTENDANCE_STATUS_KEY } from './attendanceEngine';
import {
  computeNextRetryAt,
  evaluateCertificateEligibility,
  evaluateCertificateReadiness,
  findRegisteredParticipantForCertificateClaim,
  getDueRetryJobs,
  removeCertificateRetryJob,
  shouldAutoDispatchOnRecordTransition,
  upsertCertificateRetryJob,
} from './certificateAutomationEngine';
import {
  createRegisteredQrCertificateFormTemplate,
  createSeminarCertificateFormTemplate,
  resolveCertificateFormMode,
  resolveInstantClaimBehavior,
} from './seminarCertificateClaim';

function makeForm(overrides: Partial<DeptForm> = {}): DeptForm {
  return {
    id: 'form-cert-1',
    title: 'AI Symposium 2026',
    description: 'Annual symposium',
    category: 'Seminar',
    status: 'Active',
    deadline: '',
    venue: 'Main Auditorium',
    createdAt: '2026-11-01T00:00:00.000Z',
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text', required: true },
      { id: 'regNo', label: 'Registration No', type: 'text', required: true },
      { id: 'email', label: 'Email', type: 'email', required: true },
      { id: 'cnic', label: 'CNIC', type: 'text', required: false },
    ],
    announcements: { formal: '', friendly: '', urgent: '' },
    certificateConfig: {
      enabled: true,
      autoSendOnSubmit: true,
      certificateFormMode: 'registered_qr',
      eligibilityMode: 'all',
      ownerFormId: 'form-cert-1',
      templateDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
      nameFieldId: 'fullName',
      regFieldId: 'regNo',
      emailFieldId: 'email',
      emailSubject: 'Certificate',
      emailBody: 'Body',
      fields: [],
    },
    ...overrides,
  };
}

function makeRecord(overrides: Partial<FormRecord> = {}): FormRecord {
  return {
    id: 'rec-1',
    formId: 'form-cert-1',
    submittedAt: '2026-11-26T10:00:00.000Z',
    status: 'Pending',
    syncState: 'Synced',
    verificationCode: 'UETM-CS-001',
    data: {
      fullName: 'Uzair Khan',
      regNo: '23MDBCS468',
      email: '23mdbcs468@uetmardan.edu.pk',
      cnic: '16101-1234567-1',
    },
    ...overrides,
  };
}

test('resolveCertificateFormMode and resolveInstantClaimBehavior strictly suppress Entry Pass on Type 1 & Type 2 even without template', () => {
  const type1NoTemplate = createRegisteredQrCertificateFormTemplate({
    departmentName: 'CS',
    universityName: 'UET Mardan',
  });
  assert.equal(resolveCertificateFormMode(type1NoTemplate), 'registered_qr');
  const b1 = resolveInstantClaimBehavior(type1NoTemplate);
  assert.equal(b1.isRegisteredQrMode, true);
  assert.equal(b1.suppressVerificationBadge, true);
  assert.equal(b1.certificateReady, false);

  const type2NoTemplate = createSeminarCertificateFormTemplate({
    departmentName: 'CS',
    universityName: 'UET Mardan',
  });
  assert.equal(resolveCertificateFormMode(type2NoTemplate), 'walkin_form');
  const b2 = resolveInstantClaimBehavior(type2NoTemplate);
  assert.equal(b2.isWalkInCertificateMode, true);
  assert.equal(b2.suppressVerificationBadge, true);

  const standardForm = makeForm({
    certificateConfig: undefined,
  });
  assert.equal(resolveCertificateFormMode(standardForm), 'standard');
  assert.equal(resolveInstantClaimBehavior(standardForm).suppressVerificationBadge, false);
});

test('evaluateCertificateEligibility enforces all, verified, present, paid, and present_and_paid rules accurately', () => {
  const form = makeForm();
  const baseRec = makeRecord();

  assert.equal(evaluateCertificateEligibility(baseRec, form, 'all').eligible, true);
  assert.equal(evaluateCertificateEligibility(baseRec, form, 'verified').eligible, false);
  assert.equal(evaluateCertificateEligibility(baseRec, form, 'present').eligible, false);
  assert.equal(evaluateCertificateEligibility(baseRec, form, 'paid').eligible, false);
  assert.equal(evaluateCertificateEligibility(baseRec, form, 'present_and_paid').eligible, false);

  const verifiedRec = makeRecord({ status: 'Verified' });
  assert.equal(evaluateCertificateEligibility(verifiedRec, form, 'verified').eligible, true);

  const presentRec = makeRecord({
    data: { ...baseRec.data, [ATTENDANCE_STATUS_KEY]: 'Present' },
  });
  assert.equal(evaluateCertificateEligibility(presentRec, form, 'present').eligible, true);
  assert.equal(evaluateCertificateEligibility(presentRec, form, 'present_and_paid').eligible, false);

  const presentAndPaidRec = makeRecord({
    data: { ...baseRec.data, [ATTENDANCE_STATUS_KEY]: 'Present' },
    payment: { status: 'Paid', amountPaid: 1000, paymentMethod: 'EasyPaisa' },
  });
  assert.equal(evaluateCertificateEligibility(presentAndPaidRec, form, 'paid').eligible, true);
  assert.equal(
    evaluateCertificateEligibility(presentAndPaidRec, form, 'present_and_paid').eligible,
    true
  );
});

test('shouldAutoDispatchOnRecordTransition fires idempotently on Present and Verified transitions and never re-sends Sent records', () => {
  const form = makeForm({
    certificateConfig: {
      ...makeForm().certificateConfig!,
      autoEmailOnPresent: true,
      autoEmailOnVerified: true,
    },
  });

  const before = makeRecord();
  const markedPresent = makeRecord({
    data: { ...before.data, [ATTENDANCE_STATUS_KEY]: 'Present' },
  });
  const resPresent = shouldAutoDispatchOnRecordTransition(before, markedPresent, form);
  assert.equal(resPresent.shouldDispatch, true);
  assert.equal(resPresent.triggerSource, 'present');

  // Re-saving an already-Present record should NOT re-trigger
  const resAlreadyPresent = shouldAutoDispatchOnRecordTransition(markedPresent, markedPresent, form);
  assert.equal(resAlreadyPresent.shouldDispatch, false);

  // Already Sent record should NEVER re-trigger even on Verified transition
  const sentBefore = makeRecord({
    certificateStatus: 'Sent',
    certificateSentAt: '2026-11-26T12:05:00.000Z',
  });
  const sentVerified = { ...sentBefore, status: 'Verified' as const };
  assert.equal(
    shouldAutoDispatchOnRecordTransition(sentBefore, sentVerified, form).shouldDispatch,
    false
  );

  // Fresh Verified transition triggers
  const verifiedNext = makeRecord({ status: 'Verified' });
  const resVerified = shouldAutoDispatchOnRecordTransition(before, verifiedNext, form);
  assert.equal(resVerified.shouldDispatch, true);
  assert.equal(resVerified.triggerSource, 'verified');
});

test('findRegisteredParticipantForCertificateClaim matches exact RegNo/Email, blocks CNIC, strips private data, and checks linked sourceForm', () => {
  const sourceForm = makeForm({ id: 'form-reg-src', title: 'Workshop Reg' });
  const claimForm = makeForm({
    id: 'form-cert-portal',
    title: 'Workshop Cert Portal',
    certificateConfig: {
      ...makeForm().certificateConfig!,
      ownerFormId: 'form-cert-portal',
      registeredSourceFormId: 'form-reg-src',
      eligibilityMode: 'present',
    },
  });
  const baseData = makeRecord().data;
  const rec = makeRecord({
    formId: 'form-reg-src',
    notes: 'Internal admin note',
    data: { ...baseData, [ATTENDANCE_STATUS_KEY]: 'Present' },
  });

  // CNIC blocked
  const cnicRes = findRegisteredParticipantForCertificateClaim({
    query: '16101-1234567-1',
    targetForm: claimForm,
    records: [rec],
    forms: [sourceForm, claimForm],
  });
  assert.equal(cnicRes.ok, false);
  assert.equal(cnicRes.blockedCnic, true);

  // RegNo match works & strips CNIC + notes
  const okRes = findRegisteredParticipantForCertificateClaim({
    query: '23mdbcs-468',
    targetForm: claimForm,
    records: [rec],
    forms: [sourceForm, claimForm],
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.matched, true);
  if (okRes.matched) {
    assert.equal(okRes.eligibility.eligible, true);
    assert.equal(okRes.record.notes, undefined);
    assert.equal(okRes.record.data.cnic, undefined);
    assert.equal(okRes.record.data.fullName, 'Uzair Khan');
  }
});

test('retry queue deduplicates by formId+recordId, increases exponential backoff, removes cleanly, and selects due jobs', () => {
  const t0 = Date.parse('2026-12-08T10:00:00.000Z');
  let jobs = upsertCertificateRetryJob(
    [],
    {
      workspaceId: 'ws-1',
      formId: 'form-1',
      formTitle: 'Symposium',
      recordId: 'rec-1',
      participantName: 'Uzair',
      recipientEmail: 'uzair@uetmardan.edu.pk',
      triggerSource: 'present',
      lastError: 'Network error',
    },
    t0
  );
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].attempts, 1);
  assert.equal(jobs[0].nextRetryAt, computeNextRetryAt(1, t0));
  assert.equal(getDueRetryJobs(jobs, t0 + 10_000).length, 0);
  assert.equal(getDueRetryJobs(jobs, t0 + 35_000).length, 1);

  // Upserting same record increments attempts and increases backoff to 2 minutes
  jobs = upsertCertificateRetryJob(
    jobs,
    {
      workspaceId: 'ws-1',
      formId: 'form-1',
      formTitle: 'Symposium',
      recordId: 'rec-1',
      participantName: 'Uzair',
      recipientEmail: 'uzair@uetmardan.edu.pk',
      triggerSource: 'present',
      lastError: 'Rate limited',
    },
    t0 + 35_000
  );
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].attempts, 2);
  assert.equal(getDueRetryJobs(jobs, t0 + 90_000).length, 0);
  assert.equal(getDueRetryJobs(jobs, t0 + 160_000).length, 1);

  jobs = removeCertificateRetryJob(jobs, 'form-1', 'rec-1');
  assert.equal(jobs.length, 0);

  // Readiness check flags missing template
  const ready = evaluateCertificateReadiness(makeForm(), true);
  assert.equal(ready.readyForLive, true);
  const notReady = evaluateCertificateReadiness(
    makeForm({
      certificateConfig: { ...makeForm().certificateConfig!, templateDataUrl: '' },
    }),
    true
  );
  assert.equal(notReady.readyForLive, false);
});

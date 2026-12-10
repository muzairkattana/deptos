import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm, DeptSettings, FormRecord } from '../types';
import { DEFAULT_SETTINGS } from '../data/seedData';
import { applyRecordAttendance } from './attendanceEngine';
import {
  buildAutomationDedupeKey,
  buildEventReminderEmailPayload,
  buildRegistrationPassEmailPayload,
  computeAutomationLiveCounts,
  DEFAULT_AUTOMATION_CONFIG,
  evaluateFormScheduleTransitions,
  findAutoDispatchCertificateTargets,
  findDueEventReminderTargets,
  normalizeAutomationConfig,
  resolveFormClosingMs,
  shouldAutoVerifyOnAttendanceTransition,
  shouldAutoVerifyPublicSubmission,
} from './eventAutomationEngine';

function makeForm(overrides: Partial<DeptForm> = {}): DeptForm {
  return {
    id: 'form-ai-workshop',
    title: 'AI Systems Workshop',
    description: 'Hands-on session',
    category: 'Workshop',
    status: 'Active',
    deadline: '2026-12-20',
    venue: 'CS Auditorium',
    createdAt: '2026-12-01T08:00:00.000Z',
    fields: [
      { id: 'f_name', label: 'Full Name', type: 'text', required: true },
      { id: 'f_email', label: 'Email Address', type: 'email', required: true },
      { id: 'f_reg', label: 'Registration No', type: 'text', required: true },
    ],
    announcements: { formal: '', friendly: '', urgent: '' },
    ...overrides,
  };
}

function makeRecord(overrides: Partial<FormRecord> = {}): FormRecord {
  return {
    id: 'rec-1',
    formId: 'form-ai-workshop',
    submittedAt: '2026-12-09T10:00:00.000Z',
    status: 'Pending',
    syncState: 'Synced',
    data: {
      f_name: 'Ayesha Khan',
      f_email: 'ayesha@uetmardan.edu.pk',
      f_reg: '23MDBCS401',
    },
    ...overrides,
  };
}

const TEST_SETTINGS: DeptSettings = {
  ...DEFAULT_SETTINGS,
  departmentName: 'Department of Computer Science',
  universityName: 'UET Mardan',
  refPrefix: 'UETM-CS',
};

test('normalizeAutomationConfig clamps reminderLeadHours and applies safe defaults', () => {
  const defaults = normalizeAutomationConfig(undefined);
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.reminderLeadHours, 24);
  assert.equal(defaults.autoCloseExpiredOrFullForms, true);
  assert.equal(defaults.autoVerifyCleanRegistrations, false);

  const clampedLow = normalizeAutomationConfig({ reminderLeadHours: 0 });
  assert.equal(clampedLow.reminderLeadHours, 1);

  const clampedHigh = normalizeAutomationConfig({ reminderLeadHours: 999 });
  assert.equal(clampedHigh.reminderLeadHours, 168);
});

test('evaluateFormScheduleTransitions auto-opens Draft/Paused forms when openAt arrives', () => {
  const now = new Date('2026-12-10T10:00:00.000Z').getTime();
  const readyDraft = makeForm({
    id: 'f-ready',
    status: 'Draft',
    openAt: '2026-12-10T09:00:00.000Z',
    closeAt: '2026-12-15T18:00:00.000Z',
  });
  const futureDraft = makeForm({
    id: 'f-future',
    status: 'Draft',
    openAt: '2026-12-12T09:00:00.000Z',
  });
  const expiredDraft = makeForm({
    id: 'f-expired-draft',
    status: 'Draft',
    openAt: '2026-12-08T09:00:00.000Z',
    closeAt: '2026-12-09T18:00:00.000Z',
  });

  const transitions = evaluateFormScheduleTransitions(
    [readyDraft, futureDraft, expiredDraft],
    [],
    { ...DEFAULT_AUTOMATION_CONFIG, enabled: true, autoOpenScheduledForms: true },
    now
  );

  assert.equal(transitions.length, 1);
  assert.equal(transitions[0].form.id, 'f-ready');
  assert.equal(transitions[0].nextStatus, 'Active');
  assert.equal(transitions[0].reason, 'scheduled_open');
});

test('evaluateFormScheduleTransitions auto-closes Active forms past closeAt, past deadline, or at maxResponses', () => {
  const now = new Date('2026-12-10T10:00:00.000Z').getTime();
  const pastCloseAt = makeForm({
    id: 'f-closeat',
    status: 'Active',
    closeAt: '2026-12-10T08:00:00.000Z',
  });
  const pastDeadline = makeForm({
    id: 'f-deadline',
    status: 'Active',
    deadline: '2026-12-08',
  });
  const fullForm = makeForm({
    id: 'f-full',
    status: 'Active',
    deadline: '2026-12-25',
    maxResponses: 2,
  });
  const healthyForm = makeForm({
    id: 'f-healthy',
    status: 'Active',
    deadline: '2026-12-25',
    maxResponses: 50,
  });

  const records = [
    makeRecord({ id: 'r1', formId: 'f-full' }),
    makeRecord({ id: 'r2', formId: 'f-full' }),
  ];

  const transitions = evaluateFormScheduleTransitions(
    [pastCloseAt, pastDeadline, fullForm, healthyForm],
    records,
    { ...DEFAULT_AUTOMATION_CONFIG, enabled: true, autoCloseExpiredOrFullForms: true },
    now
  );

  assert.equal(transitions.length, 3);
  const byId = new Map(transitions.map((t) => [t.form.id, t]));
  assert.equal(byId.get('f-closeat')?.nextStatus, 'Closed');
  assert.equal(byId.get('f-deadline')?.nextStatus, 'Closed');
  assert.equal(byId.get('f-full')?.nextStatus, 'Closed');
  assert.equal(byId.get('f-full')?.reason, 'capacity_reached');
  assert.equal(byId.has('f-healthy'), false);
});

test('evaluateFormScheduleTransitions returns empty when master Autopilot is OFF', () => {
  const now = new Date('2026-12-10T10:00:00.000Z').getTime();
  const expired = makeForm({ id: 'f-exp', status: 'Active', closeAt: '2026-12-01T00:00:00.000Z' });
  const transitions = evaluateFormScheduleTransitions(
    [expired],
    [],
    { ...DEFAULT_AUTOMATION_CONFIG, enabled: false },
    now
  );
  assert.equal(transitions.length, 0);
});

test('shouldAutoVerifyPublicSubmission respects toggle, paid-event skip, and email validation', () => {
  const freeForm = makeForm();
  const paidForm = makeForm({
    paymentConfig: { enabled: true, amount: 500, currency: 'PKR', refundable: false },
  });
  const cleanData = {
    f_name: 'Bilal Ahmad',
    f_email: 'bilal@uetmardan.edu.pk',
    f_reg: '23MDBCS410',
  };

  // Disabled by default
  assert.equal(
    shouldAutoVerifyPublicSubmission(freeForm, cleanData, { autoVerifyCleanRegistrations: false })
      .shouldVerify,
    false
  );

  // Enabled on free form -> verified
  assert.equal(
    shouldAutoVerifyPublicSubmission(freeForm, cleanData, {
      enabled: true,
      autoVerifyCleanRegistrations: true,
      autoVerifySkipPaidEvents: true,
    }).shouldVerify,
    true
  );

  // Enabled on paid form with skipPaid=true -> stays pending
  assert.equal(
    shouldAutoVerifyPublicSubmission(paidForm, cleanData, {
      enabled: true,
      autoVerifyCleanRegistrations: true,
      autoVerifySkipPaidEvents: true,
    }).shouldVerify,
    false
  );

  // Enabled on paid form with skipPaid=false -> verified
  assert.equal(
    shouldAutoVerifyPublicSubmission(paidForm, cleanData, {
      enabled: true,
      autoVerifyCleanRegistrations: true,
      autoVerifySkipPaidEvents: false,
    }).shouldVerify,
    true
  );

  // Bad email -> stays pending
  assert.equal(
    shouldAutoVerifyPublicSubmission(
      freeForm,
      { ...cleanData, f_email: 'not-an-email' },
      { enabled: true, autoVerifyCleanRegistrations: true }
    ).shouldVerify,
    false
  );
});

test('shouldAutoVerifyOnAttendanceTransition promotes Pending record when marked Present', () => {
  const prevPending = applyRecordAttendance(
    makeRecord({ status: 'Pending', data: { f_name: 'Ali' } }),
    'Absent',
    'manual'
  );
  const nextPresent = applyRecordAttendance(
    makeRecord({ status: 'Pending', data: { f_name: 'Ali' } }),
    'Present',
    'qr'
  );
  const alreadyVerified = applyRecordAttendance(
    makeRecord({ status: 'Verified', data: { f_name: 'Ali' } }),
    'Present',
    'qr'
  );

  assert.equal(
    shouldAutoVerifyOnAttendanceTransition(prevPending, nextPresent, {
      enabled: true,
      autoVerifyOnAttendance: true,
    }),
    true
  );
  // Already Present before -> no repeat trigger
  assert.equal(
    shouldAutoVerifyOnAttendanceTransition(nextPresent, nextPresent, {
      enabled: true,
      autoVerifyOnAttendance: true,
    }),
    false
  );
  // Already Verified -> false
  assert.equal(
    shouldAutoVerifyOnAttendanceTransition(prevPending, alreadyVerified, {
      enabled: true,
      autoVerifyOnAttendance: true,
    }),
    false
  );
  // Rule disabled -> false
  assert.equal(
    shouldAutoVerifyOnAttendanceTransition(prevPending, nextPresent, {
      enabled: true,
      autoVerifyOnAttendance: false,
    }),
    false
  );
});

test('findDueEventReminderTargets selects due forms within lead hours and deduplicates sent ledger', () => {
  const now = new Date('2026-12-10T10:00:00.000Z').getTime();
  const dueForm = makeForm({
    id: 'f-due',
    status: 'Active',
    closeAt: '2026-12-11T04:00:00.000Z', // 18h ahead (within 24h)
  });
  const farForm = makeForm({
    id: 'f-far',
    status: 'Active',
    closeAt: '2026-12-20T10:00:00.000Z', // 10 days ahead
  });

  const rec1 = makeRecord({ id: 'r1', formId: 'f-due', data: { f_name: 'Sana', f_email: 'sana@uetm.edu.pk' } });
  const rec2 = makeRecord({ id: 'r2', formId: 'f-due', data: { f_name: 'Hamza', f_email: 'hamza@uetm.edu.pk' } });
  const recFlagged = makeRecord({ id: 'r3', formId: 'f-due', status: 'Flagged', data: { f_name: 'Flag', f_email: 'flag@uetm.edu.pk' } });
  const recFar = makeRecord({ id: 'r4', formId: 'f-far', data: { f_name: 'Far', f_email: 'far@uetm.edu.pk' } });

  const sentLedger = new Set<string>([buildAutomationDedupeKey('f-due', 'r1')]);
  const targets = findDueEventReminderTargets(
    [dueForm, farForm],
    [rec1, rec2, recFlagged, recFar],
    { enabled: true, autoSendEventReminders: true, reminderLeadHours: 24 },
    sentLedger,
    now
  );

  assert.equal(targets.length, 1);
  assert.equal(targets[0].record.id, 'r2');
  assert.equal(targets[0].recipientEmail, 'hamza@uetm.edu.pk');
  assert.equal(targets[0].hoursRemaining, 18);
});

test('findAutoDispatchCertificateTargets respects eligibilityMode, template presence, and sent status', () => {
  const formWithCert = makeForm({
    id: 'f-cert',
    certificateConfig: {
      enabled: true,
      ownerFormId: 'f-cert',
      templateDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      templateWidth: 1000,
      templateHeight: 700,
      autoSendOnSubmit: false,
      eligibilityMode: 'present',
      nameFieldId: 'f_name',
      regFieldId: 'f_reg',
      emailFieldId: 'f_email',
      emailSubject: 'Certificate',
      emailBody: 'Body',
      fields: [],
    },
  });

  const eligibleRec = applyRecordAttendance(
    makeRecord({
      id: 'r-present',
      formId: 'f-cert',
      status: 'Verified',
      data: { f_name: 'Zain', f_email: 'zain@uetm.edu.pk' },
    }),
    'Present',
    'qr'
  );
  const absentRec = applyRecordAttendance(
    makeRecord({
      id: 'r-absent',
      formId: 'f-cert',
      status: 'Verified',
      data: { f_name: 'Omer', f_email: 'omer@uetm.edu.pk' },
    }),
    'Absent',
    'manual'
  );
  const alreadySent = applyRecordAttendance(
    makeRecord({
      id: 'r-sent',
      formId: 'f-cert',
      status: 'Verified',
      certificateStatus: 'Sent',
      data: { f_name: 'Nadia', f_email: 'nadia@uetm.edu.pk' },
    }),
    'Present',
    'qr'
  );

  const targets = findAutoDispatchCertificateTargets(
    [formWithCert],
    [eligibleRec, absentRec, alreadySent],
    { enabled: true, autoDispatchEligibleCertificates: true }
  );

  assert.equal(targets.length, 1);
  assert.equal(targets[0].record.id, 'r-present');
  assert.equal(targets[0].triggerSource, 'present');
});

test('buildRegistrationPassEmailPayload and buildEventReminderEmailPayload generate valid branded emails', () => {
  const form = makeForm();
  const rec = makeRecord({ status: 'Verified', verificationCode: 'UETM-CS-9912' });

  const passMail = buildRegistrationPassEmailPayload({
    form,
    record: rec,
    settings: TEST_SETTINGS,
    workspaceId: 'deptos-cs-primary',
    origin: 'https://uetm.events',
    replyToEmail: 'uzairkattana@gmail.com',
  });
  assert.ok(passMail);
  assert.equal(passMail.recipientEmail, 'ayesha@uetmardan.edu.pk');
  assert.match(passMail.subject, /AI Systems Workshop/);
  assert.match(passMail.htmlContent, /UETM-CS-9912/);
  assert.match(passMail.textContent, /https:\/\/uetm\.events/);

  const reminderMail = buildEventReminderEmailPayload({
    target: {
      dedupeKey: 'form-ai-workshop::rec-1',
      form,
      record: rec,
      participantName: 'Ayesha Khan',
      recipientEmail: 'ayesha@uetmardan.edu.pk',
      hoursRemaining: 12,
      deadlineLabel: '2026-12-20',
    },
    settings: TEST_SETTINGS,
    workspaceId: 'deptos-cs-primary',
    origin: 'https://uetm.events',
  });
  assert.match(reminderMail.subject, /Reminder: AI Systems Workshop/);
  assert.match(reminderMail.htmlContent, /Ayesha Khan/);
});

test('computeAutomationLiveCounts and resolveFormClosingMs report accurate real metrics', () => {
  const now = new Date('2026-12-10T10:00:00.000Z').getTime();
  assert.ok(resolveFormClosingMs({ deadline: '2026-12-10' })! > now - 86_400_000);
  assert.equal(resolveFormClosingMs({ deadline: '' }), null);

  const counts = computeAutomationLiveCounts({
    forms: [
      makeForm({ id: 'f1', status: 'Active', closeAt: '2026-12-09T00:00:00.000Z' }),
      makeForm({ id: 'f2', status: 'Draft', openAt: '2026-12-09T00:00:00.000Z', closeAt: '2026-12-20T00:00:00.000Z' }),
    ],
    records: [makeRecord({ id: 'r1', formId: 'f1', status: 'Pending' })],
    config: DEFAULT_AUTOMATION_CONFIG,
    sentReminderLedger: new Set(),
    nowMs: now,
  });

  assert.equal(counts.formsReadyToClose, 1);
  assert.equal(counts.formsReadyToOpen, 1);
  assert.equal(counts.pendingVerifications, 1);
  assert.equal(counts.activeRuleCount, 4);
  assert.equal(counts.totalRuleCount, 7);
});

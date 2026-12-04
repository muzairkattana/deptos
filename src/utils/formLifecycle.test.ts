import test from 'node:test';
import assert from 'node:assert/strict';
import type { DeptForm } from '../types';
import {
  CLOSED_FORM_MESSAGE_PRESETS,
  buildPublicClosedNotice,
  evaluateFormAvailability,
  shouldRenderPublicFormShell,
} from './formLifecycle.ts';

function makeForm(overrides: Partial<DeptForm> = {}): DeptForm {
  return {
    id: 'form-close-test',
    title: 'Annual Tech Symposium 2026',
    description: 'Department registration form',
    category: 'Event',
    status: 'Active',
    deadline: '2026-12-30',
    venue: 'Main Auditorium',
    createdAt: '2026-01-01T00:00:00.000Z',
    fields: [{ id: 'f1', label: 'Full Name', type: 'text', required: true }],
    announcements: { formal: '', urgent: '', friendly: '' },
    ...overrides,
  };
}

test('Closed form blocks submissions and uses custom closedMessage when provided', () => {
  const customMsg = 'Registrations closed early after reaching auditorium capacity.';
  const form = makeForm({ status: 'Closed', closedMessage: customMsg });
  const avail = evaluateFormAvailability(form, []);

  assert.equal(avail.canAccept, false);
  assert.equal(avail.reason, 'closed');
  assert.equal(avail.message, customMsg);

  const notice = buildPublicClosedNotice(avail, 'Department of Computer Science');
  assert.equal(notice.tone, 'closed');
  assert.equal(notice.statusLabel, 'Form Closed');
  assert.equal(notice.headline, 'This Form Is Closed');
  assert.equal(notice.message, customMsg);
  assert.match(notice.guidance, /Department of Computer Science/);
});

test('Closed form without custom closedMessage falls back to clean default notice', () => {
  const form = makeForm({ status: 'Closed', closedMessage: '   ' });
  const avail = evaluateFormAvailability(form, []);

  assert.equal(avail.canAccept, false);
  assert.equal(avail.reason, 'closed');
  assert.match(avail.message, /no longer accepting new responses/i);

  const notice = buildPublicClosedNotice(avail);
  assert.equal(notice.tone, 'closed');
  assert.equal(notice.headline, 'This Form Is Closed');
  assert.match(notice.guidance, /the organizer/i);
});

test('Paused, Draft, not_open_yet, deadline_passed, and limit_reached produce distinct responder notices', () => {
  const paused = buildPublicClosedNotice(
    evaluateFormAvailability(makeForm({ status: 'Paused' }), []),
    'CS Dept'
  );
  assert.equal(paused.tone, 'paused');
  assert.equal(paused.statusLabel, 'Temporarily Paused');

  const draft = buildPublicClosedNotice(
    evaluateFormAvailability(makeForm({ status: 'Draft' }), []),
    'CS Dept'
  );
  assert.equal(draft.tone, 'scheduled');
  assert.equal(draft.statusLabel, 'Not Published');

  const future = buildPublicClosedNotice(
    evaluateFormAvailability(
      makeForm({ openAt: '2026-12-25T09:00:00Z' }),
      [],
      new Date('2026-12-01T09:00:00Z').getTime()
    ),
    'CS Dept'
  );
  assert.equal(future.tone, 'scheduled');
  assert.equal(future.statusLabel, 'Opening Soon');

  const expired = buildPublicClosedNotice(
    evaluateFormAvailability(
      makeForm({ closeAt: '2026-11-01T09:00:00Z' }),
      [],
      new Date('2026-12-01T09:00:00Z').getTime()
    ),
    'CS Dept'
  );
  assert.equal(expired.tone, 'closed');
  assert.equal(expired.statusLabel, 'Deadline Passed');

  const full = buildPublicClosedNotice(
    evaluateFormAvailability(makeForm({ maxResponses: 1 }), [
      {
        id: 'rec-1',
        formId: 'form-close-test',
        submittedAt: '2026-12-01T00:00:00Z',
        status: 'Pending',
        syncState: 'Synced',
        data: { f1: 'Ali' },
      },
    ]),
    'CS Dept'
  );
  assert.equal(full.tone, 'full');
  assert.equal(full.statusLabel, 'Capacity Reached');
});

test('CLOSED_FORM_MESSAGE_PRESETS provides non-empty institutional presets', () => {
  assert.ok(CLOSED_FORM_MESSAGE_PRESETS.length >= 3);
  for (const preset of CLOSED_FORM_MESSAGE_PRESETS) {
    assert.ok(preset.id.length > 0);
    assert.ok(preset.label.length > 0);
    assert.ok(preset.message.length >= 20);
  }
});

test('shouldRenderPublicFormShell hides the participant form completely when closed or unavailable', () => {
  const closedAvail = evaluateFormAvailability(makeForm({ status: 'Closed' }), []);
  assert.equal(
    shouldRenderPublicFormShell({
      hasForm: true,
      hasSubmittedReceipt: false,
      availability: closedAvail,
    }),
    false
  );

  const expiredAvail = evaluateFormAvailability(
    makeForm({ closeAt: '2026-11-01T09:00:00Z' }),
    [],
    new Date('2026-12-01T09:00:00Z').getTime()
  );
  assert.equal(
    shouldRenderPublicFormShell({
      hasForm: true,
      hasSubmittedReceipt: false,
      availability: expiredAvail,
    }),
    false
  );

  const pausedAvail = evaluateFormAvailability(makeForm({ status: 'Paused' }), []);
  assert.equal(
    shouldRenderPublicFormShell({
      hasForm: true,
      hasSubmittedReceipt: false,
      availability: pausedAvail,
    }),
    false
  );

  const activeAvail = evaluateFormAvailability(makeForm({ status: 'Active' }), []);
  assert.equal(
    shouldRenderPublicFormShell({
      hasForm: true,
      hasSubmittedReceipt: false,
      availability: activeAvail,
    }),
    true
  );

  // If participant just submitted and form immediately reached capacity, keep receipt shell visible
  assert.equal(
    shouldRenderPublicFormShell({
      hasForm: true,
      hasSubmittedReceipt: true,
      availability: closedAvail,
    }),
    true
  );
});


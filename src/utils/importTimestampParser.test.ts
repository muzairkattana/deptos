import assert from 'node:assert/strict';
import test from 'node:test';
import type { DeptForm } from '../types.ts';
import { validateRecordInput } from './deptLogic.ts';
import {
  detectColumnDayFirst,
  excelSerialToDateParts,
  extractRowTimestampIso,
  formatCellValueForDisplay,
  getResponderVisibleFields,
  injectAutoSubmissionTimestamps,
  isAutoSubmissionTimestampHeader,
  parseImportedDateTimeValue,
} from './importTimestampParser.ts';

test('converts Excel serial timestamps like 46352.94001575232 without timezone drift', () => {
  const parts = excelSerialToDateParts(46352.94001575232);
  assert.ok(parts);
  assert.equal(parts.year, 2026);
  assert.equal(parts.month, 11);
  assert.equal(parts.day, 26);
  assert.equal(parts.hours, 22);
  assert.equal(parts.minutes, 33);
  assert.equal(parts.seconds, 37);
  assert.equal(parts.hasTime, true);

  const parsedNum = parseImportedDateTimeValue(46352.94001575232, { headerHint: 'Timestamp' });
  assert.equal(parsedNum.detected, true);
  assert.equal(parsedNum.display, '26 Nov 2026, 10:33:37 PM');
  assert.equal(parsedNum.kind, 'datetime');
  assert.ok(parsedNum.iso);

  const parsedStr = parseImportedDateTimeValue('46352.94007837963', { headerHint: 'Timestamp' });
  assert.equal(parsedStr.detected, true);
  assert.equal(parsedStr.display, '26 Nov 2026, 10:33:43 PM');
});

test('formats already-stored raw Excel serial strings via formatCellValueForDisplay', () => {
  assert.equal(
    formatCellValueForDisplay('46352.94001575232', { label: 'Timestamp', type: 'text' }),
    '26 Nov 2026, 10:33:37 PM'
  );
  assert.equal(
    formatCellValueForDisplay('46352', { label: 'Registration Date', type: 'date' }),
    '26 Nov 2026'
  );
  // Non-date numeric values must NEVER be corrupted
  assert.equal(formatCellValueForDisplay('45000', { label: 'Fee Amount', type: 'number' }), '45000');
  assert.equal(formatCellValueForDisplay('16101-1234567-1', { label: 'CNIC', type: 'text' }), '16101-1234567-1');
  assert.equal(formatCellValueForDisplay('03433885835', { label: 'Phone', type: 'phone' }), '03433885835');
});

test('parses Google Forms MM/DD/YYYY and regional DD/MM/YYYY timestamps accurately', () => {
  const googleForm = parseImportedDateTimeValue('11/26/2026 22:33:37', { headerHint: 'Timestamp' });
  assert.equal(googleForm.detected, true);
  assert.equal(googleForm.display, '26 Nov 2026, 10:33:37 PM');
  assert.equal(googleForm.hasTime, true);

  const dmy = parseImportedDateTimeValue('26/11/2026 10:33:37 PM', { headerHint: 'Submitted At' });
  assert.equal(dmy.detected, true);
  assert.equal(dmy.display, '26 Nov 2026, 10:33:37 PM');

  assert.equal(detectColumnDayFirst(['26/11/2026 10:00:00', '05/12/2026 11:00:00']), true);
  assert.equal(detectColumnDayFirst(['11/26/2026 10:00:00', '12/05/2026 11:00:00']), false);
});

test('does not misparse CNICs, phone numbers, fees, or CGPAs as dates', () => {
  assert.equal(parseImportedDateTimeValue('3.85', { headerHint: 'CGPA' }).detected, false);
  assert.equal(parseImportedDateTimeValue(46352, { headerHint: 'Fee Amount' }).detected, false);
  assert.equal(parseImportedDateTimeValue('03001234567', { headerHint: 'Phone Number' }).detected, false);
  assert.equal(parseImportedDateTimeValue('2026', { headerHint: 'Batch Year' }).detected, false);
});

test('extractRowTimestampIso auto-detects timestamp column or Date + Time columns', () => {
  const isoFromSerial = extractRowTimestampIso(
    ['Timestamp', 'Full Name', 'Email'],
    ['46352.94001575232', 'Uzair Khan', 'uzair@uetmardan.edu.pk']
  );
  assert.ok(isoFromSerial);
  const d = new Date(isoFromSerial);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 10);
  assert.equal(d.getDate(), 26);
  assert.equal(d.getHours(), 22);
  assert.equal(d.getMinutes(), 33);
  assert.equal(d.getSeconds(), 37);

  const isoFromSplit = extractRowTimestampIso(
    ['Full Name', 'Registration Date', 'Time'],
    ['Ayesha', '2026-11-26', '09:15 AM']
  );
  assert.ok(isoFromSplit);
  const d2 = new Date(isoFromSplit);
  assert.equal(d2.getFullYear(), 2026);
  assert.equal(d2.getMonth(), 10);
  assert.equal(d2.getDate(), 26);
  assert.equal(d2.getHours(), 9);
  assert.equal(d2.getMinutes(), 15);
});

test('auto-submission timestamp fields are hidden from form fillers, skipped in validation, and auto-stamped on submit', () => {
  assert.equal(isAutoSubmissionTimestampHeader('Timestamp'), true);
  assert.equal(isAutoSubmissionTimestampHeader('Timestamp *'), true);
  assert.equal(isAutoSubmissionTimestampHeader('Time Stamp'), true);
  assert.equal(isAutoSubmissionTimestampHeader('Submitted At'), true);
  assert.equal(isAutoSubmissionTimestampHeader('Submission Time'), true);

  // User-entered date/time fields must remain visible
  assert.equal(isAutoSubmissionTimestampHeader('Date of Birth'), false);
  assert.equal(isAutoSubmissionTimestampHeader('Event Date'), false);
  assert.equal(isAutoSubmissionTimestampHeader('Preferred Interview Date & Time'), false);
  assert.equal(isAutoSubmissionTimestampHeader('Start Time'), false);

  const importedForm: DeptForm = {
    id: 'form-imported-ts',
    title: 'Imported Registration',
    description: '',
    category: 'Event',
    status: 'Active',
    deadline: '',
    venue: 'Auditorium',
    createdAt: '2026-12-01T00:00:00.000Z',
    announcements: { formal: '', friendly: '', urgent: '' },
    fields: [
      { id: 'f_ts', label: 'Timestamp', type: 'number', required: true },
      { id: 'f_name', label: 'Full Name', type: 'text', required: true },
      { id: 'f_dob', label: 'Date of Birth', type: 'date', required: false },
    ],
  };

  // Hidden from responder view
  const visible = getResponderVisibleFields(importedForm.fields);
  assert.deepEqual(
    visible.map((f) => f.id),
    ['f_name', 'f_dob']
  );

  // Validation must NOT demand Timestamp from responder
  const errs = validateRecordInput(importedForm, { f_name: 'Uzair Khan' });
  assert.deepEqual(errs, {});

  // Auto-stamps exact submission timestamp on submit
  const fixedNow = new Date(2026, 11, 9, 20, 25, 14);
  const stamped = injectAutoSubmissionTimestamps(importedForm, { f_name: 'Uzair Khan' }, { now: fixedNow });
  assert.equal(stamped.submittedAt, fixedNow.toISOString());
  assert.equal(stamped.data.f_ts, '09 Dec 2026, 8:25:14 PM');
  assert.equal(stamped.data.f_name, 'Uzair Khan');
});


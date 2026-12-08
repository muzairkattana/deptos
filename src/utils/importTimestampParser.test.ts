import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectColumnDayFirst,
  excelSerialToDateParts,
  extractRowTimestampIso,
  formatCellValueForDisplay,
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

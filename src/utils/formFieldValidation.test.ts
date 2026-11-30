import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidEmailAddress,
  isValidPhoneNumber,
  isValidUrlInput,
  joinDateTimeValue,
  parseCheckboxSelections,
  sanitizeNumberInput,
  sanitizePhoneInput,
  splitDateTimeValue,
  toggleCheckboxSelection,
  validateFieldValue,
} from './formFieldValidation';
import type { FormField } from '../types';

test('sanitizePhoneInput strips letters and keeps digits and phone signs only', () => {
  assert.equal(sanitizePhoneInput('+92abc 343-388(5835)!@#'), '+92 343-388(5835)');
  assert.equal(sanitizePhoneInput('0300++1234567'), '03001234567');
  assert.equal(sanitizePhoneInput('hello world'), '');
  assert.equal(sanitizePhoneInput('+92   343   3885835'), '+92 343 3885835');
});

test('sanitizeNumberInput allows digits, optional leading minus, and single decimal point', () => {
  assert.equal(sanitizeNumberInput('123.45abc'), '123.45');
  assert.equal(sanitizeNumberInput('-42.5.9'), '-42.59');
  assert.equal(sanitizeNumberInput('abc-12'), '-12');
});

test('isValidEmailAddress strictly enforces @ and valid domain', () => {
  assert.equal(isValidEmailAddress('uzair@gmail.com'), true);
  assert.equal(isValidEmailAddress('student.cs@uetm.edu.pk'), true);
  assert.equal(isValidEmailAddress('notanemail'), false);
  assert.equal(isValidEmailAddress('missingdomain@'), false);
  assert.equal(isValidEmailAddress('missingtld@gmail'), false);
  assert.equal(isValidEmailAddress('has space@gmail.com'), false);
});

test('isValidPhoneNumber enforces digits/signs only and 7-15 digits', () => {
  assert.equal(isValidPhoneNumber('+923433885835'), true);
  assert.equal(isValidPhoneNumber('0343-3885835'), true);
  assert.equal(isValidPhoneNumber('(0937) 9230295'), true);
  assert.equal(isValidPhoneNumber('abc12345678'), false);
  assert.equal(isValidPhoneNumber('12345'), false);
});

test('checkbox selection parser and toggle work cleanly', () => {
  const afterAdd1 = toggleCheckboxSelection('', 'AI Track');
  assert.equal(afterAdd1, 'AI Track');
  const afterAdd2 = toggleCheckboxSelection(afterAdd1, 'Cloud Track');
  assert.deepEqual(parseCheckboxSelections(afterAdd2), ['AI Track', 'Cloud Track']);
  const afterRemove = toggleCheckboxSelection(afterAdd2, 'AI Track');
  assert.equal(afterRemove, 'Cloud Track');
});

test('date & time helpers split and join cleanly', () => {
  const joined = joinDateTimeValue('2026-12-18', '14:30');
  assert.equal(joined, '2026-12-18 14:30');
  assert.deepEqual(splitDateTimeValue(joined), { datePart: '2026-12-18', timePart: '14:30' });
  assert.deepEqual(splitDateTimeValue('2026-12-18T09:15'), { datePart: '2026-12-18', timePart: '09:15' });
});

test('validateFieldValue catches invalid email, phone, datetime, url, and rating', () => {
  const phoneField: FormField = { id: 'p', label: 'WhatsApp', type: 'phone', required: true };
  assert.notEqual(validateFieldValue(phoneField, 'abc1234567'), null);
  assert.equal(validateFieldValue(phoneField, '+92 343 3885835'), null);

  const emailField: FormField = { id: 'e', label: 'Email', type: 'email', required: true };
  assert.notEqual(validateFieldValue(emailField, 'uzairgmail.com'), null);
  assert.equal(validateFieldValue(emailField, 'uzair@gmail.com'), null);

  const dtField: FormField = { id: 'dt', label: 'Slot', type: 'datetime', required: true };
  assert.notEqual(validateFieldValue(dtField, '2026-12-18'), null);
  assert.equal(validateFieldValue(dtField, '2026-12-18 10:00'), null);

  const urlField: FormField = { id: 'u', label: 'Portfolio', type: 'url', required: false };
  assert.equal(isValidUrlInput('https://github.com/uzair'), true);
  assert.notEqual(validateFieldValue(urlField, 'not_a_url'), null);
  assert.equal(validateFieldValue(urlField, ''), null);

  const ratingField: FormField = { id: 'r', label: 'Experience', type: 'rating', required: true };
  assert.notEqual(validateFieldValue(ratingField, '6'), null);
  assert.equal(validateFieldValue(ratingField, '5'), null);
});

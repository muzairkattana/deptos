import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeUniversityShortName,
  deriveBrandPalette,
  extractDominantColorFromPixels,
} from './brandingEngine';
import {
  checkDuplicateSubmission,
  evaluateFormAvailability,
} from './formLifecycle';
import { fitTextFontSize } from './certificateEngine';
import { evaluateLocalCopilotCommand } from './copilotActions';
import { isSafeExternalConnectorUrl } from './aiServerHelpers';
import {
  hasBiometricConfigured,
  hasPinConfigured,
  hashPin,
  isAppLockConfigured,
  validatePinFormat,
  verifyPin,
} from './appLock';
import { createDemoWorkspaceData } from '../data/seedData';
import { parseFormPromptLocally } from './smartFormParser';

const demo = createDemoWorkspaceData();

test('extractDominantColorFromPixels ignores white/black/transparent pixels and extracts vibrant logo accent', () => {
  // Build RGBA buffer: 10 transparent, 10 white, 10 near-black, 20 vivid purple (#7C3AED -> 124, 58, 237)
  const pixels: number[] = [];
  for (let i = 0; i < 10; i++) pixels.push(255, 0, 0, 0); // transparent
  for (let i = 0; i < 10; i++) pixels.push(252, 252, 252, 255); // near-white
  for (let i = 0; i < 10; i++) pixels.push(12, 12, 12, 255); // near-black
  for (let i = 0; i < 20; i++) pixels.push(124, 58, 237, 255); // vivid purple

  const extracted = extractDominantColorFromPixels(new Uint8ClampedArray(pixels));
  assert.match(extracted, /^#[0-9A-F]{6}$/i);

  // Verify dominant channel is blue/purple (B > R > G)
  const r = parseInt(extracted.slice(1, 3), 16);
  const g = parseInt(extracted.slice(3, 5), 16);
  const b = parseInt(extracted.slice(5, 7), 16);
  assert.ok(b > r && r > g, `Expected purple accent, got ${extracted}`);
});

test('deriveBrandPalette enforces accessible contrast on light UI theme', () => {
  const brightYellowPalette = deriveBrandPalette('#FEF08A');
  assert.notEqual(brightYellowPalette.primary.toUpperCase(), '#FEF08A', 'Very light yellow must darken for white text legibility');
  assert.match(brightYellowPalette.softBg, /^#[0-9A-F]{6}$/i);
  assert.match(brightYellowPalette.textOnSoft, /^#[0-9A-F]{6}$/i);
});

test('evaluateFormAvailability enforces Active/Paused/Closed, maxResponses, and openAt/closeAt windows', () => {
  const baseForm = { ...demo.forms[0], status: 'Active' as const, maxResponses: 2, openAt: undefined, closeAt: undefined };
  const oneRec = demo.records.filter((r) => r.formId === baseForm.id).slice(0, 1);
  const twoRecs = demo.records.filter((r) => r.formId === baseForm.id).slice(0, 2);

  assert.equal(evaluateFormAvailability(baseForm, oneRec).canAccept, true);

  const full = evaluateFormAvailability(baseForm, twoRecs);
  assert.equal(full.canAccept, false);
  assert.equal(full.reason, 'limit_reached');

  const paused = evaluateFormAvailability({ ...baseForm, status: 'Paused' }, []);
  assert.equal(paused.canAccept, false);
  assert.equal(paused.reason, 'paused');

  const closed = evaluateFormAvailability({ ...baseForm, status: 'Closed' }, []);
  assert.equal(closed.canAccept, false);
  assert.equal(closed.reason, 'closed');

  const notYet = evaluateFormAvailability(
    { ...baseForm, openAt: '2099-01-01T00:00:00Z' },
    [],
    new Date('2026-11-25T00:00:00Z').getTime()
  );
  assert.equal(notYet.canAccept, false);
  assert.equal(notYet.reason, 'not_open_yet');

  const expired = evaluateFormAvailability(
    { ...baseForm, closeAt: '2020-01-01T00:00:00Z' },
    [],
    new Date('2026-11-25T00:00:00Z').getTime()
  );
  assert.equal(expired.canAccept, false);
  assert.equal(expired.reason, 'deadline_passed');
});

test('checkDuplicateSubmission blocks duplicate Email or Registration No when preventDuplicates is ON', () => {
  const form = { ...demo.forms[0], preventDuplicates: true };
  const existing = demo.records.filter((r) => r.formId === form.id);

  const dupEmail = checkDuplicateSubmission(
    form,
    {
      fullName: 'Another Name',
      regNo: 'CS-2026-555',
      email: 'ZARA.MANSOOR@HORIZON-DEMO.EDU',
    },
    existing
  );
  assert.equal(dupEmail.isDuplicate, true);

  const dupReg = checkDuplicateSubmission(
    form,
    {
      fullName: 'Another Name',
      regNo: 'cs-2026-042',
      email: 'unique@horizon-demo.edu',
    },
    existing
  );
  assert.equal(dupReg.isDuplicate, true);

  const unique = checkDuplicateSubmission(
    form,
    {
      fullName: 'Brand New Participant',
      regNo: 'CS-2026-999',
      email: 'brand.new@horizon-demo.edu',
    },
    existing
  );
  assert.equal(unique.isDuplicate, false);

  const disabledDup = checkDuplicateSubmission(
    { ...form, preventDuplicates: false },
    { email: 'zara.mansoor@horizon-demo.edu' },
    existing
  );
  assert.equal(disabledDup.isDuplicate, false);
});

test('fitTextFontSize dynamically shrinks very long participant names to fit strictly within maxWidthPx', () => {
  const measureWidth = (text: string, fontSize: number) => text.length * fontSize * 0.62;

  const shortName = 'Ali Khan';
  const shortSize = fitTextFontSize(shortName, 600, 84, 24, (sz) => measureWidth(shortName, sz));
  assert.equal(shortSize, 84);

  const longName = 'Dr. Muhammad Abdul Rehman Bin Siddiqui Al-Qureshi';
  const longSize = fitTextFontSize(longName, 600, 84, 18, (sz) => measureWidth(longName, sz));
  assert.ok(longSize < 84 && longSize >= 18);
  assert.ok(
    measureWidth(longName, longSize) <= 600,
    `Long name width (${measureWidth(longName, longSize)}) must be <= 600px`
  );
});

test('evaluateLocalCopilotCommand handles operational commands for status, limits, pending certs, and form creation', () => {
  const state = {
    forms: demo.forms,
    records: demo.records,
    contacts: demo.contacts,
    notes: demo.notes,
    settings: demo.settings,
  };

  const pauseRes = evaluateLocalCopilotCommand('Pause Annual Applied AI form', state);
  assert.ok(pauseRes);
  assert.equal(pauseRes.actions[0]?.type, 'update_form_status');
  assert.equal(pauseRes.actions[0]?.payload.status, 'Paused');

  const limitRes = evaluateLocalCopilotCommand('Set max limit to 120 seats on Applied AI form', state);
  assert.ok(limitRes);
  assert.equal(limitRes.actions[0]?.type, 'update_form_limit');
  assert.equal(limitRes.actions[0]?.payload.maxResponses, 120);

  const certRes = evaluateLocalCopilotCommand(
    "Show participants who haven't received their certificate yet",
    state
  );
  assert.ok(certRes);
  assert.equal(certRes.actions[0]?.type, 'filter_records');
  assert.equal(certRes.actions[0]?.payload.certificateFilter, 'Pending');

  const createRes = evaluateLocalCopilotCommand(
    'Create a Robotics Workshop registration form with 50 seats',
    state
  );
  assert.ok(createRes);
  assert.equal(createRes.actions[0]?.type, 'create_form');
  assert.equal(createRes.actions[0]?.payload.maxResponses, 50);
});

test('isSafeExternalConnectorUrl blocks internal/private/non-HTTPS URLs and permits valid HTTPS endpoints', () => {
  assert.equal(isSafeExternalConnectorUrl('https://my-org.supabase.co/rest/v1/records'), true);
  assert.equal(isSafeExternalConnectorUrl('https://hooks.example.org/workspace-sync'), true);
  assert.equal(isSafeExternalConnectorUrl('http://hooks.example.org/insecure'), false);
  assert.equal(isSafeExternalConnectorUrl('https://localhost:3000/api'), false);
  assert.equal(isSafeExternalConnectorUrl('https://127.0.0.1/admin'), false);
  assert.equal(isSafeExternalConnectorUrl('https://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeExternalConnectorUrl('https://10.0.0.5/internal'), false);
  assert.equal(isSafeExternalConnectorUrl('https://192.168.1.10/db'), false);
  assert.equal(isSafeExternalConnectorUrl('https://user:pass@hooks.example.org/test'), false);
});

test('computeUniversityShortName automatically creates concise home-screen app names from full university names', () => {
  assert.equal(
    computeUniversityShortName('University of Engineering and Technology Mardan'),
    'UETM'
  );
  assert.equal(computeUniversityShortName('UETM'), 'UETM');
  assert.equal(computeUniversityShortName('Horizon Institute of Technology'), 'HIT');
  assert.equal(
    computeUniversityShortName('National University of Sciences and Technology'),
    'NUST'
  );
  assert.equal(computeUniversityShortName('University of Engineering and Technology Mardan', 'MyUni'), 'MyUni');
});

test('App Lock validates 4-6 digit PINs, hashes with PBKDF2, verifies accurately, and detects PIN/Biometric lock states', async () => {
  assert.equal(validatePinFormat('123').valid, false);
  assert.equal(validatePinFormat('12ab').valid, false);
  assert.equal(validatePinFormat('1234567').valid, false);
  assert.equal(validatePinFormat('2468').valid, true);
  assert.equal(validatePinFormat('904512').valid, true);

  const { pinHash, pinSalt } = await hashPin('4829');
  assert.ok(pinHash.length === 64 && pinSalt.length === 32);
  assert.equal(await verifyPin('4829', { adminPin: '', pinHash, pinSalt }), true);
  assert.equal(await verifyPin('9999', { adminPin: '', pinHash, pinSalt }), false);
  assert.equal(await verifyPin('1234', { adminPin: '1234' }), true);

  assert.equal(
    isAppLockConfigured({
      pinLockEnabled: false,
      adminPin: '',
      biometricLockEnabled: false,
    }),
    false
  );
  assert.equal(
    hasPinConfigured({ pinLockEnabled: true, adminPin: '', pinHash, pinSalt }),
    true
  );
  assert.equal(
    hasBiometricConfigured({ biometricLockEnabled: true, biometricCredentialId: 'cred-abc' }),
    true
  );
  assert.equal(
    isAppLockConfigured({
      pinLockEnabled: false,
      adminPin: '',
      biometricLockEnabled: true,
      biometricCredentialId: 'cred-abc',
    }),
    true
  );
});

test('parseFormPromptLocally accurately parses quoted field list, cleans typos, and enforces mandatory phone rule', () => {
  const userPrompt =
    'CREATE A GOOGLE FORM HAVE THE ABOVE FIELD IN IT "NAME, REGISTRATION NO, DEPARTMETN, UNIVERSITY, SECTION, ADDRESS, ZIP CODE, PHONE NUMBER" THE PHONE NUMBER SHOULD BE MANDATORY.';
  const result = parseFormPromptLocally({
    prompt: userPrompt,
    deptName: 'Department of Computing Sciences',
    universityName: 'University of Engineering and Technology Mardan',
  });

  assert.equal(result.fields.length, 8);
  const labels = result.fields.map((f) => f.label);
  assert.deepEqual(labels, [
    'Name',
    'Registration No',
    'Department',
    'University',
    'Section',
    'Address',
    'ZIP Code',
    'Phone Number',
  ]);

  const phoneField = result.fields.find((f) => f.label === 'Phone Number');
  assert.ok(phoneField);
  assert.equal(phoneField.type, 'phone');
  assert.equal(phoneField.required, true);

  const zipField = result.fields.find((f) => f.label === 'ZIP Code');
  assert.equal(zipField?.type, 'number');

  const limitPrompt = parseFormPromptLocally({
    prompt: 'Create a Workshop Registration form for AI Seminar with max 75 seats with Full Name, Email, Phone',
    deptName: 'CS',
    universityName: 'UETM',
  });
  assert.equal(limitPrompt.maxResponses, 75);
  assert.ok(limitPrompt.fields.some((f) => f.type === 'email'));
});




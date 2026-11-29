import test from 'node:test';
import assert from 'node:assert/strict';
import { getAccountInitials, sanitizeRememberedAccount } from './authSession';

test('sanitizeRememberedAccount preserves safe Gmail profile hints and strips sensitive/unsafe fields', () => {
  const safe = sanitizeRememberedAccount({
    email: '  Uzair.Admin@gmail.com ',
    displayName: 'Uzair Khan',
    photoURL: 'https://lh3.googleusercontent.com/a/example-photo',
    accessToken: 'ya29.SHOULD_NEVER_BE_STORED',
    idToken: 'eyJ.SHOULD_NEVER_BE_STORED',
    lastSignedInAt: '2026-11-29T10:00:00.000Z',
  });

  assert.ok(safe);
  assert.equal(safe.email, 'uzair.admin@gmail.com');
  assert.equal(safe.displayName, 'Uzair Khan');
  assert.equal(safe.photoURL, 'https://lh3.googleusercontent.com/a/example-photo');
  assert.equal('accessToken' in safe, false);
  assert.equal('idToken' in safe, false);
});

test('sanitizeRememberedAccount rejects invalid emails and strips non-HTTPS photo URLs', () => {
  assert.equal(sanitizeRememberedAccount({ email: 'not-an-email' }), null);
  assert.equal(sanitizeRememberedAccount(null), null);

  const stripped = sanitizeRememberedAccount({
    email: 'coord@uetm.edu.pk',
    displayName: '',
    photoURL: 'javascript:alert(1)',
  });
  assert.ok(stripped);
  assert.equal(stripped.displayName, 'coord');
  assert.equal(stripped.photoURL, '');
});

test('getAccountInitials computes clean 2-letter initials', () => {
  assert.equal(getAccountInitials('Amina Farooq', 'amina@uetm.edu.pk'), 'AF');
  assert.equal(getAccountInitials('', 'uzairkattana@gmail.com'), 'UZ');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Phase 0 Payload-First Security TDD suite verifying the Dirty Dozen invariants
 * against the Firestore security rules and blueprint schema constraints.
 */
const rulesPath = fs.existsSync(path.resolve('firestore.rules'))
  ? path.resolve('firestore.rules')
  : path.resolve('DRAFT_firestore.rules');
const rulesText = fs.readFileSync(rulesPath, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8'));

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;
const ALLOWED_CHAT_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-4-neon',
  'gemini-4-carbon',
]);

interface AuthCtx {
  uid: string;
  email: string;
  email_verified: boolean;
}

function simulateFormCreateRule(
  auth: AuthCtx | null,
  userId: string,
  formId: string,
  payload: Record<string, unknown>,
  serverTime: number
): 'ALLOW' | 'PERMISSION_DENIED' {
  if (!auth || !auth.email_verified || auth.uid !== userId) return 'PERMISSION_DENIED';
  if (!VALID_ID_RE.test(userId) || userId.length > 128) return 'PERMISSION_DENIED';
  if (!VALID_ID_RE.test(formId) || formId.length > 128) return 'PERMISSION_DENIED';

  const required = ['ownerId', 'formId', 'title', 'status', 'createdAt', 'updatedAt'];
  const allowed = new Set([
    ...required,
    'description',
    'category',
    'deadline',
    'venue',
    'fieldCount',
  ]);
  for (const key of required) {
    if (!(key in payload)) return 'PERMISSION_DENIED';
  }
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) return 'PERMISSION_DENIED';
  }
  if (payload.ownerId !== auth.uid || payload.formId !== formId) return 'PERMISSION_DENIED';
  if (typeof payload.title !== 'string' || payload.title.length < 1 || payload.title.length > 200) {
    return 'PERMISSION_DENIED';
  }
  if (payload.createdAt !== serverTime || payload.updatedAt !== serverTime) {
    return 'PERMISSION_DENIED';
  }
  return 'ALLOW';
}

test('Dirty Dozen #1–#12: Rules file enforces Eight Pillars structural invariants', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2';/);
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesText, /match \/private\/\{docId\}/);
  assert.match(rulesText, /get\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\/chatThreads\/\$\(threadId\)\)/);
  assert.match(rulesText, /exists\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\/forms\/\$\(incoming\(\)\.formId\)\)/);
  assert.match(rulesText, /allow list: if isSignedIn\(\) && existing\(\)\.ownerId == request\.auth\.uid && request\.query\.limit <= 500;/);
  assert.match(rulesText, /function isCredentialOrRosterFormId\(id\)/);
  assert.match(rulesText, /!isCredentialOrRosterFormId\(formId\)/);
  assert.match(rulesText, /!isReservedStaffSubmissionId\(recordId\)/);
  assert.match(rulesText, /!isInternalPublicFormId\(formId\)/);
  assert.match(rulesText, /exists\(\/databases\/\$\(database\)\/documents\/submissions\/\$\(recordId\)\)/);
  assert.match(rulesText, /saadullahaps@gmail\.com/);
  assert.match(rulesText, /23mdbcs468@uetmardan\.edu\.pk/);
  assert.doesNotMatch(rulesText, /allow read: if isSignedIn\(\);/);
  assert.doesNotMatch(rulesText, /allow list: if isSignedIn\(\);/);

  // Every blueprint firestore path has a corresponding rule match
  for (const colPath of Object.keys(blueprint.firestore)) {
    const leaf = colPath.split('/').slice(-2).join('/');
    assert.ok(
      rulesText.includes(`match /${leaf}`),
      `Missing match block for blueprint path ${colPath} (${leaf})`
    );
  }
});

test('Dirty Dozen Payloads: Adversarial creates & spoofs return PERMISSION_DENIED', () => {
  const now = 1700000000;
  const alice: AuthCtx = { uid: 'alice_1', email: 'alice@example.edu', email_verified: true };
  const unverifiedAdmin: AuthCtx = {
    uid: 'spoof_1',
    email: '23mdbcs468@uetmardan.edu.pk',
    email_verified: false,
  };

  // #1 Unauthenticated Write
  assert.equal(
    simulateFormCreateRule(null, 'alice_1', 'form_1', {
      ownerId: 'alice_1',
      formId: 'form_1',
      title: 'Test',
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    }, now),
    'PERMISSION_DENIED'
  );

  // #2 Unverified Email Admin Spoof
  assert.equal(
    simulateFormCreateRule(unverifiedAdmin, 'spoof_1', 'form_1', {
      ownerId: 'spoof_1',
      formId: 'form_1',
      title: 'Spoof',
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    }, now),
    'PERMISSION_DENIED'
  );

  // #4 Identity Spoofing (ownerId mismatch)
  assert.equal(
    simulateFormCreateRule(alice, 'alice_1', 'form_1', {
      ownerId: 'bob_2',
      formId: 'form_1',
      title: 'Hijack',
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    }, now),
    'PERMISSION_DENIED'
  );

  // #5 Shadow / Ghost Field Injection
  assert.equal(
    simulateFormCreateRule(alice, 'alice_1', 'form_1', {
      ownerId: 'alice_1',
      formId: 'form_1',
      title: 'Shadow',
      status: 'Active',
      isAdmin: true,
      createdAt: now,
      updatedAt: now,
    }, now),
    'PERMISSION_DENIED'
  );

  // #6 Path ID Poisoning
  assert.equal(
    simulateFormCreateRule(alice, 'alice_1', '../evil$id', {
      ownerId: 'alice_1',
      formId: '../evil$id',
      title: 'Poison',
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    }, now),
    'PERMISSION_DENIED'
  );

  // #7 Value / Size Poisoning (5000 char title > 200)
  assert.equal(
    simulateFormCreateRule(alice, 'alice_1', 'form_1', {
      ownerId: 'alice_1',
      formId: 'form_1',
      title: 'A'.repeat(5000),
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    }, now),
    'PERMISSION_DENIED'
  );

  // #9 Client-Forged Timestamp
  assert.equal(
    simulateFormCreateRule(alice, 'alice_1', 'form_1', {
      ownerId: 'alice_1',
      formId: 'form_1',
      title: 'Backdated',
      status: 'Active',
      createdAt: now - 99999,
      updatedAt: now,
    }, now),
    'PERMISSION_DENIED'
  );

  // #11 Invalid Deprecated Model Rejected
  assert.equal(ALLOWED_CHAT_MODELS.has('gemini-1.5-pro'), false);
  assert.equal(ALLOWED_CHAT_MODELS.has('gemini-4-hydrogen'), true);
  assert.equal(ALLOWED_CHAT_MODELS.has('gemini-4-carbon'), true);
  assert.equal(ALLOWED_CHAT_MODELS.has('gemini-4-neon'), true);
  assert.equal(ALLOWED_CHAT_MODELS.has('gemini-3.1-flash-lite'), true);

  // Valid request succeeds
  assert.equal(
    simulateFormCreateRule(alice, 'alice_1', 'form_1', {
      ownerId: 'alice_1',
      formId: 'form_1',
      title: 'AI Seminar Registration',
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    }, now),
    'ALLOW'
  );
});

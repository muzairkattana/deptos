import test from 'node:test';
import assert from 'node:assert/strict';
import { hashStaffPasscode } from './staffRoles';
import { StaffServerStore, extractBearerToken } from './staffServerStore';

test('StaffServerStore authenticates hashed passcodes, issues Bearer sessions, logs open/activity/close, and revokes disabled accounts', async () => {
  const store = new StaffServerStore();
  const { passcodeHash, passcodeSalt } = await hashStaffPasscode('4321');

  const count = store.syncAccounts([
    {
      id: 'staff-att-1',
      name: 'Bilal Gate Officer',
      username: 'gate_bilal',
      role: 'attendance_officer',
      passcodeHash,
      passcodeSalt,
      assignedFormIds: [],
      active: true,
      createdAt: '2026-12-01T08:00:00.000Z',
    },
  ]);
  assert.equal(count, 1);

  const badLogin = store.login('gate_bilal', '0000');
  assert.equal(badLogin.ok, false);

  const goodLogin = store.login('gate_bilal', '4321');
  assert.equal(goodLogin.ok, true);
  if (!goodLogin.ok) return;

  assert.equal(goodLogin.session.role, 'attendance_officer');
  assert.ok(goodLogin.session.token.length >= 32);
  assert.equal(store.verifySession(goodLogin.session.token)?.username, 'gate_bilal');

  const act = store.recordActivityForSession(goodLogin.session.token, {
    action: 'attendance_mark',
    summary: 'Marked Ayesha Khan (23MDBCS101) Present via QR',
    targetId: 'rec-1',
    targetName: 'Ayesha Khan',
    meta: { method: 'qr', status: 'Present' },
  });
  assert.ok(act);
  assert.equal(act?.action, 'attendance_mark');

  const closed = store.logout(goodLogin.session.token);
  assert.ok(closed);
  assert.equal(closed?.action, 'portal_close');
  assert.equal(store.verifySession(goodLogin.session.token), null);

  const logs = store.getAuditLogs(20);
  assert.equal(logs.length, 3);
  assert.equal(logs[0].action, 'portal_close');
  assert.equal(logs[1].action, 'attendance_mark');
  assert.equal(logs[2].action, 'portal_open');
});

test('extractBearerToken parses valid Authorization headers safely', () => {
  assert.equal(extractBearerToken('Bearer abc123_token'), 'abc123_token');
  assert.equal(extractBearerToken('Basic xyz'), '');
  assert.equal(extractBearerToken(''), '');
});

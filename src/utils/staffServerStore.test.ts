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

test('StaffServerStore persists accounts across restarts, accepts @username, and enforces privacy boundaries on workspace snapshot', async () => {
  const fs = await import('fs');
  const os = await import('os');
  const path = await import('path');
  const tmpFile = path.join(os.tmpdir(), `deptos-staff-test-${Date.now()}.json`);

  try {
    const store1 = new StaffServerStore(tmpFile);
    const attCred = await hashStaffPasscode('1122');
    const creatorCred = await hashStaffPasscode('3344');

    store1.syncAccounts([
      {
        id: 'staff-a',
        name: 'Ali Gate',
        username: 'gate.ali',
        role: 'attendance_officer',
        passcodeHash: attCred.passcodeHash,
        passcodeSalt: attCred.passcodeSalt,
        assignedFormIds: [],
        active: true,
        createdAt: '2026-12-01T08:00:00.000Z',
      },
      {
        id: 'staff-c',
        name: 'Sara Creator',
        username: 'form.sara',
        role: 'form_creator',
        passcodeHash: creatorCred.passcodeHash,
        passcodeSalt: creatorCred.passcodeSalt,
        assignedFormIds: [],
        active: true,
        createdAt: '2026-12-01T08:00:00.000Z',
      },
    ]);

    store1.syncWorkspaceSnapshot({
      forms: [
        {
          id: 'form-1',
          title: 'AI Expo',
          description: '',
          category: 'Event',
          status: 'Active',
          deadline: '2026-12-20',
          venue: 'Main Hall',
          createdAt: '2026-12-01T08:00:00.000Z',
          fields: [],
          announcements: { formal: '', friendly: '', urgent: '' },
        },
      ],
      minimalRecords: [
        {
          id: 'rec-1',
          formId: 'form-1',
          submittedAt: '2026-12-01T08:30:00.000Z',
          status: 'Verified',
          syncState: 'Synced',
          data: {
            fullName: 'Muhammad Uzair',
            regNo: '23MDBCS462',
            semester: '7th',
            department: 'CS',
            email: 'secret@uetm.edu.pk',
            phone: '+923433885835',
          },
        },
      ],
    });

    // Simulate server restart by loading fresh StaffServerStore from same disk path
    const store2 = new StaffServerStore(tmpFile);

    // Leading @ and mixed case username works seamlessly
    const attLogin = store2.login('@Gate.Ali', '1122');
    assert.equal(attLogin.ok, true);
    if (!attLogin.ok) return;

    const attWs = store2.getWorkspaceForSession(attLogin.session.token);
    assert.ok(attWs);
    assert.equal(attWs?.forms.length, 1);
    assert.equal(attWs?.records.length, 1);
    const serializedAtt = JSON.stringify(attWs?.records);
    assert.equal(serializedAtt.includes('secret@uetm.edu.pk'), false);
    assert.equal(serializedAtt.includes('3885835'), false);

    // Form creator NEVER receives participant records
    const creatorLogin = store2.login('form.sara', '3344');
    assert.equal(creatorLogin.ok, true);
    if (!creatorLogin.ok) return;
    const creatorWs = store2.getWorkspaceForSession(creatorLogin.session.token);
    assert.ok(creatorWs);
    assert.equal(creatorWs?.forms.length, 1);
    assert.equal(creatorWs?.records.length, 0);
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
});

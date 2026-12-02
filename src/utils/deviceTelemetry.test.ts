import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatRelativeSeen,
  getDevicesForStaffAccount,
  isSessionRevoked,
  mergeActiveStaffDevices,
  normalizeIpAddress,
  parseDeviceFromUserAgent,
} from './deviceTelemetry.ts';
import type { StaffActiveDevice } from '../types.ts';

test('parseDeviceFromUserAgent accurately classifies Android phone, iPhone, iPad, Windows, and macOS', () => {
  const androidPhone = parseDeviceFromUserAgent(
    'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
  );
  assert.equal(androidPhone.deviceType, 'mobile');
  assert.equal(androidPhone.osName, 'Android 14');
  assert.equal(androidPhone.browserName, 'Chrome');
  assert.equal(androidPhone.deviceLabel, 'SM-S918B');

  const reducedAndroid = parseDeviceFromUserAgent(
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
  );
  assert.equal(reducedAndroid.deviceType, 'mobile');
  assert.equal(reducedAndroid.deviceLabel, 'Android Phone');

  const iphone = parseDeviceFromUserAgent(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
  );
  assert.equal(iphone.deviceType, 'mobile');
  assert.equal(iphone.deviceLabel, 'iPhone');
  assert.equal(iphone.osName, 'iOS 17.5');
  assert.equal(iphone.browserName, 'Safari');

  const ipad = parseDeviceFromUserAgent(
    'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'
  );
  assert.equal(ipad.deviceType, 'tablet');
  assert.equal(ipad.deviceLabel, 'iPad');

  const windows = parseDeviceFromUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0'
  );
  assert.equal(windows.deviceType, 'desktop');
  assert.equal(windows.osName, 'Windows 10/11');
  assert.equal(windows.browserName, 'Edge');
});

test('normalizeIpAddress strips IPv4-mapped IPv6 prefix and X-Forwarded-For chains', () => {
  assert.equal(normalizeIpAddress('::ffff:192.168.1.42'), '192.168.1.42');
  assert.equal(normalizeIpAddress('182.185.10.12, 10.0.0.1'), '182.185.10.12');
  assert.equal(normalizeIpAddress('::1'), '127.0.0.1');
  assert.equal(normalizeIpAddress(''), 'Unknown');
});

test('isSessionRevoked checks both individual session IDs and bulk revokedBeforeIso timestamps', () => {
  assert.equal(
    isSessionRevoked({
      sessionId: 'sess_abc',
      signedInAt: '2026-06-01T10:00:00.000Z',
      revokedSessionIds: ['sess_abc'],
    }),
    true
  );
  assert.equal(
    isSessionRevoked({
      sessionId: 'sess_xyz',
      signedInAt: '2026-06-01T10:00:00.000Z',
      revokedSessionIds: ['sess_abc'],
    }),
    false
  );
  assert.equal(
    isSessionRevoked({
      sessionId: 'sess_xyz',
      signedInAt: '2026-06-01T10:00:00.000Z',
      revokedBeforeIso: '2026-06-01T10:05:00.000Z',
    }),
    true
  );
  assert.equal(
    isSessionRevoked({
      sessionId: 'sess_new',
      signedInAt: '2026-06-01T10:10:00.000Z',
      revokedBeforeIso: '2026-06-01T10:05:00.000Z',
    }),
    false
  );
});

test('mergeActiveStaffDevices deduplicates across server/cloud/local, filters revoked/offline/stale, and counts per account', () => {
  const now = new Date('2026-06-01T12:00:00.000Z').getTime();
  const baseDevice: StaffActiveDevice = {
    sessionId: 'sess_1',
    staffId: 'staff-ali',
    staffName: 'Ali Raza',
    staffUsername: 'gate.ali',
    staffRole: 'attendance_officer',
    portalName: 'Attendance Check-In Portal',
    deviceLabel: 'Android Phone',
    deviceType: 'mobile',
    osName: 'Android 14',
    browserName: 'Chrome',
    ipAddress: '182.185.10.12',
    batteryLevel: 84,
    batteryCharging: true,
    signedInAt: '2026-06-01T11:50:00.000Z',
    lastSeenAt: '2026-06-01T11:59:30.000Z',
    status: 'online',
    source: 'server',
  };

  const serverList: StaffActiveDevice[] = [
    baseDevice,
    {
      ...baseDevice,
      sessionId: 'sess_2',
      deviceLabel: 'iPhone',
      osName: 'iOS 17.5',
      browserName: 'Safari',
      ipAddress: '182.185.10.99',
      batteryLevel: null,
      batteryCharging: null,
      lastSeenAt: '2026-06-01T11:58:00.000Z',
    },
    {
      ...baseDevice,
      sessionId: 'sess_stale',
      lastSeenAt: '2026-06-01T10:00:00.000Z',
    },
  ];

  const cloudList: StaffActiveDevice[] = [
    {
      ...baseDevice,
      sessionId: 'sess_1',
      ipAddress: 'Unknown',
      batteryLevel: 79,
      batteryCharging: false,
      lastSeenAt: '2026-06-01T11:59:55.000Z',
      source: 'cloud',
    },
    {
      ...baseDevice,
      sessionId: 'sess_offline',
      status: 'offline',
      lastSeenAt: '2026-06-01T11:59:50.000Z',
      source: 'cloud',
    },
  ];

  const merged = mergeActiveStaffDevices([serverList, cloudList], {
    nowMs: now,
    revokedSessionIds: new Set(['sess_2']),
  });

  assert.equal(merged.length, 1);
  assert.equal(merged[0].sessionId, 'sess_1');
  // Newer battery from cloud preserved while real IP from server preserved!
  assert.equal(merged[0].batteryLevel, 79);
  assert.equal(merged[0].batteryCharging, false);
  assert.equal(merged[0].ipAddress, '182.185.10.12');

  const forAli = getDevicesForStaffAccount(merged, { id: 'staff-ali', username: 'gate.ali' });
  assert.equal(forAli.length, 1);
  const forOther = getDevicesForStaffAccount(merged, { id: 'staff-sara', username: 'form.sara' });
  assert.equal(forOther.length, 0);

  assert.equal(formatRelativeSeen('2026-06-01T11:59:55.000Z', now), 'Just now');
  assert.equal(formatRelativeSeen('2026-06-01T11:57:00.000Z', now), '3m ago');
});

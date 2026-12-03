import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAuditLogsCsv,
  computePortalLogsSummary,
  computeSystemLogsSummary,
  extractLogDeviceMeta,
  filterActiveDevices,
  filterPortalActiveDevices,
  staffDeviceToPortalDevice,
} from './logsAnalytics.ts';
import type { PortalActiveDevice, StaffActiveDevice, StaffAuditLogEntry, StaffDeviceTelemetry } from '../types.ts';

const sampleAdminDevice: StaffDeviceTelemetry = {
  deviceLabel: 'Windows PC',
  deviceType: 'desktop',
  osName: 'Windows 10/11',
  browserName: 'Chrome',
  browserVersion: '134.0',
  ipAddress: '192.168.1.10',
  batteryLevel: 92,
  batteryCharging: true,
  networkType: 'WIFI',
  screenResolution: '1440×900',
  physicalScreen: '1920×1080 @1.25x',
  cpuCores: 8,
  deviceMemoryGb: 16,
  touchPoints: 0,
  appMode: 'Web Browser',
  timezone: 'Asia/Karachi',
};

const sampleDevices: StaffActiveDevice[] = [
  {
    sessionId: 'sess_mob_1',
    staffId: 'staff-ali',
    staffName: 'Ali Hassan',
    staffUsername: 'gate.ali',
    staffRole: 'attendance_officer',
    portalName: 'Attendance Check-In Portal',
    deviceLabel: 'SM-S918B',
    deviceType: 'mobile',
    osName: 'Android 14',
    browserName: 'Chrome',
    browserVersion: '126.0',
    ipAddress: '182.185.44.12',
    batteryLevel: 68,
    batteryCharging: false,
    networkType: '4G',
    screenResolution: '390×844',
    timezone: 'Asia/Karachi',
    signedInAt: '2026-12-02T09:00:00.000Z',
    lastSeenAt: '2026-12-02T09:15:00.000Z',
    status: 'online',
    source: 'server',
  },
  {
    sessionId: 'sess_tab_2',
    staffId: 'staff-sara',
    staffName: 'Sara Khan',
    staffUsername: 'form.sara',
    staffRole: 'form_creator',
    portalName: 'Form Creator Portal',
    deviceLabel: 'iPad',
    deviceType: 'tablet',
    osName: 'iPadOS 17.5',
    browserName: 'Safari',
    browserVersion: '17.5',
    ipAddress: '182.185.44.90',
    batteryLevel: null,
    batteryCharging: null,
    networkType: 'WIFI',
    screenResolution: '820×1180',
    timezone: 'Asia/Karachi',
    signedInAt: '2026-12-02T09:05:00.000Z',
    lastSeenAt: '2026-12-02T09:14:00.000Z',
    status: 'online',
    source: 'cloud',
  },
];

const sampleLogs: StaffAuditLogEntry[] = [
  {
    id: 'audit-3',
    timestamp: '2026-12-02T09:15:00.000Z',
    actorId: 'admin',
    actorName: 'Dr. Usman',
    actorUsername: 'admin',
    actorRole: 'admin',
    portal: 'Main Admin Portal',
    action: 'force_logout',
    summary: 'Remotely logged out Ali Hassan (@gate.ali) from SM-S918B (IP 182.185.44.12)',
    meta: {
      device: 'SM-S918B',
      ip: '182.185.44.12',
      battery: '68%',
    },
  },
  {
    id: 'audit-2',
    timestamp: '2026-12-02T09:10:00.000Z',
    actorId: 'staff-ali',
    actorName: 'Ali Hassan',
    actorUsername: 'gate.ali',
    actorRole: 'attendance_officer',
    portal: 'Attendance Check-In Portal',
    action: 'attendance_mark',
    summary: 'Marked Hamza Tariq (CS-2026-011) Present via QR Scan',
    meta: {
      form: 'AI Summit',
      method: 'qr',
    },
  },
  {
    id: 'audit-1',
    timestamp: '2026-12-02T09:00:00.000Z',
    actorId: 'staff-ali',
    actorName: 'Ali Hassan',
    actorUsername: 'gate.ali',
    actorRole: 'attendance_officer',
    portal: 'Attendance Check-In Portal',
    action: 'portal_open',
    summary: 'Opened Attendance Check-In Portal on SM-S918B (Android 14 · Chrome)',
    meta: {
      device: 'SM-S918B',
      ip: '182.185.44.12',
      battery: '71%',
      network: '4G',
    },
  },
];

test('computeSystemLogsSummary aggregates admin + staff devices and audit event categories accurately', () => {
  const summary = computeSystemLogsSummary(sampleDevices, sampleLogs, sampleAdminDevice);
  assert.equal(summary.totalActiveDevices, 3);
  assert.equal(summary.adminOnlineCount, 1);
  assert.equal(summary.staffDevicesOnline, 2);
  assert.equal(summary.uniqueActiveStaffAccounts, 2);
  assert.equal(summary.desktopDevicesCount, 1);
  assert.equal(summary.mobileDevicesCount, 1);
  assert.equal(summary.tabletDevicesCount, 1);
  assert.equal(summary.totalLogs, 3);
  assert.equal(summary.portalLoginEvents, 1);
  assert.equal(summary.attendanceEvents, 1);
  assert.equal(summary.remoteLogoutEvents, 1);
  assert.equal(summary.latestEventAt, '2026-12-02T09:15:00.000Z');
});

test('filterActiveDevices matches by role, device type, IP, OS, or staff name', () => {
  assert.equal(filterActiveDevices(sampleDevices, { role: 'attendance_officer' }).length, 1);
  assert.equal(filterActiveDevices(sampleDevices, { deviceType: 'tablet' }).length, 1);
  assert.equal(filterActiveDevices(sampleDevices, { search: '182.185.44.90' }).length, 1);
  assert.equal(filterActiveDevices(sampleDevices, { search: 'SM-S918B' }).length, 1);
  assert.equal(filterActiveDevices(sampleDevices, { search: 'nonexistent' }).length, 0);
});

test('extractLogDeviceMeta extracts structured telemetry and buildAuditLogsCsv generates valid CSV', () => {
  const meta = extractLogDeviceMeta(sampleLogs[2]);
  assert.deepEqual(meta, {
    device: 'SM-S918B',
    ip: '182.185.44.12',
    battery: '71%',
    network: '4G',
  });
  assert.equal(extractLogDeviceMeta(sampleLogs[1]), null);

  const csv = buildAuditLogsCsv(sampleLogs);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 4);
  assert.ok(lines[0].includes('IP Address'));
  assert.ok(lines[1].includes('Remote Logout'));
  assert.ok(lines[1].includes('182.185.44.12'));
});

test('computePortalLogsSummary and filterPortalActiveDevices handle university, department, and staff tiers', () => {
  const portalDevices: PortalActiveDevice[] = [
    {
      ...sampleAdminDevice,
      sessionId: 'uni_1',
      portalTier: 'university',
      actorId: 'uni-admin',
      actorName: 'Dr. Vice Chancellor',
      actorIdentifier: 'vc@uetm.edu.pk',
      roleLabel: 'University Super Admin',
      portalName: 'UETM University Portal',
      departmentName: 'University Level',
      signedInAt: '2026-12-02T08:50:00.000Z',
      lastSeenAt: '2026-12-02T09:15:00.000Z',
      status: 'online',
      source: 'server',
    },
    {
      ...sampleAdminDevice,
      sessionId: 'dept_se_1',
      portalTier: 'department',
      actorId: 'dept-se',
      actorName: 'Engr. Bilal',
      actorIdentifier: 'se@uetm.edu.pk',
      roleLabel: 'Department Portal Admin',
      portalName: 'Software Engineering Portal',
      departmentId: 'dept-se',
      departmentName: 'Department of Software Engineering',
      workspaceId: 'ws-dept-se',
      signedInAt: '2026-12-02T08:55:00.000Z',
      lastSeenAt: '2026-12-02T09:14:00.000Z',
      status: 'online',
      source: 'server',
      canRevoke: true,
    },
    staffDeviceToPortalDevice(sampleDevices[0], 'Department of Computer Science', 'ws-primary'),
  ];

  const summary = computePortalLogsSummary(portalDevices, sampleLogs);
  assert.equal(summary.totalActiveDevices, 3);
  assert.equal(summary.universityDevicesOnline, 1);
  assert.equal(summary.departmentDevicesOnline, 1);
  assert.equal(summary.staffDevicesOnline, 1);
  assert.equal(summary.uniqueActivePortals, 3);

  assert.equal(filterPortalActiveDevices(portalDevices, { tier: 'department' }).length, 1);
  assert.equal(filterPortalActiveDevices(portalDevices, { search: 'Software Engineering' }).length, 1);
  assert.equal(filterPortalActiveDevices(portalDevices, { tier: 'university' }).length, 1);
});


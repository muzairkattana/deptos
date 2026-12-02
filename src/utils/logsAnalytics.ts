import type {
  StaffActiveDevice,
  StaffAuditLogEntry,
  StaffDeviceTelemetry,
  StaffDeviceType,
  StaffRoleId,
} from '../types';
import { getAuditActionLabel, STAFF_ROLE_DEFINITIONS } from './staffRoles';

export interface SystemLogsSummary {
  totalActiveDevices: number;
  adminOnlineCount: number;
  staffDevicesOnline: number;
  uniqueActiveStaffAccounts: number;
  mobileDevicesCount: number;
  tabletDevicesCount: number;
  desktopDevicesCount: number;
  totalLogs: number;
  portalLoginEvents: number;
  attendanceEvents: number;
  formEvents: number;
  remoteLogoutEvents: number;
  latestEventAt: string | null;
}

export function computeSystemLogsSummary(
  activeStaffDevices: StaffActiveDevice[],
  logs: StaffAuditLogEntry[],
  currentAdminDevice: StaffDeviceTelemetry | null = null
): SystemLogsSummary {
  const adminOnlineCount = currentAdminDevice ? 1 : 0;
  const uniqueStaff = new Set<string>();
  let mobileDevicesCount = 0;
  let tabletDevicesCount = 0;
  let desktopDevicesCount = 0;

  const countType = (type: StaffDeviceType) => {
    if (type === 'mobile') mobileDevicesCount += 1;
    else if (type === 'tablet') tabletDevicesCount += 1;
    else desktopDevicesCount += 1;
  };

  if (currentAdminDevice) {
    countType(currentAdminDevice.deviceType);
  }

  for (const dev of activeStaffDevices) {
    uniqueStaff.add(dev.staffId || dev.staffUsername);
    countType(dev.deviceType);
  }

  let portalLoginEvents = 0;
  let attendanceEvents = 0;
  let formEvents = 0;
  let remoteLogoutEvents = 0;

  for (const entry of logs) {
    if (entry.action === 'portal_open') portalLoginEvents += 1;
    else if (entry.action === 'attendance_mark') attendanceEvents += 1;
    else if (
      entry.action === 'form_create' ||
      entry.action === 'form_edit' ||
      entry.action === 'form_status_change'
    ) {
      formEvents += 1;
    } else if (entry.action === 'force_logout') {
      remoteLogoutEvents += 1;
    }
  }

  return {
    totalActiveDevices: adminOnlineCount + activeStaffDevices.length,
    adminOnlineCount,
    staffDevicesOnline: activeStaffDevices.length,
    uniqueActiveStaffAccounts: uniqueStaff.size,
    mobileDevicesCount,
    tabletDevicesCount,
    desktopDevicesCount,
    totalLogs: logs.length,
    portalLoginEvents,
    attendanceEvents,
    formEvents,
    remoteLogoutEvents,
    latestEventAt: logs[0]?.timestamp || null,
  };
}

export interface DeviceFilterOptions {
  role?: 'all' | StaffRoleId;
  deviceType?: 'all' | StaffDeviceType;
  search?: string;
}

export function filterActiveDevices(
  devices: StaffActiveDevice[],
  opts: DeviceFilterOptions
): StaffActiveDevice[] {
  const q = (opts.search || '').trim().toLowerCase();
  return devices.filter((dev) => {
    if (opts.role && opts.role !== 'all' && dev.staffRole !== opts.role) {
      return false;
    }
    if (opts.deviceType && opts.deviceType !== 'all' && dev.deviceType !== opts.deviceType) {
      return false;
    }
    if (q) {
      const hay = [
        dev.staffName,
        dev.staffUsername,
        dev.portalName,
        dev.deviceLabel,
        dev.osName,
        dev.browserName,
        dev.browserVersion || '',
        dev.ipAddress,
        dev.networkType || '',
        dev.screenResolution || '',
        dev.timezone || '',
        dev.platform || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export interface LogDeviceMeta {
  device?: string;
  os?: string;
  browser?: string;
  ip?: string;
  battery?: string;
  network?: string;
  screen?: string;
  timezone?: string;
  duration?: string;
}

export function extractLogDeviceMeta(entry: StaffAuditLogEntry): LogDeviceMeta | null {
  const m = entry.meta;
  if (!m) return null;
  const result: LogDeviceMeta = {};
  if (m.device) result.device = m.device;
  if (m.os) result.os = m.os;
  if (m.browser) result.browser = m.browser;
  if (m.ip) result.ip = m.ip;
  if (m.battery) result.battery = m.battery;
  if (m.network) result.network = m.network;
  if (m.screen) result.screen = m.screen;
  if (m.timezone) result.timezone = m.timezone;
  if (m.duration) result.duration = m.duration;
  return Object.keys(result).length > 0 ? result : null;
}

function escapeCsvCell(value: string): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildAuditLogsCsv(logs: StaffAuditLogEntry[]): string {
  const headers = [
    'Timestamp',
    'Actor Name',
    'Username',
    'Role',
    'Portal',
    'Action',
    'Summary',
    'Device',
    'IP Address',
    'Battery',
    'Network',
  ];

  const rows = logs.map((entry) => {
    const roleLabel =
      entry.actorRole === 'admin'
        ? 'Main Admin'
        : STAFF_ROLE_DEFINITIONS[entry.actorRole]?.label || entry.actorRole;
    const devMeta = extractLogDeviceMeta(entry);
    return [
      entry.timestamp,
      entry.actorName,
      entry.actorUsername,
      roleLabel,
      entry.portal,
      getAuditActionLabel(entry.action),
      entry.summary,
      devMeta?.device || '',
      devMeta?.ip || '',
      devMeta?.battery || '',
      devMeta?.network || '',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

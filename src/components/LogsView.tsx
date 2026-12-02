import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Battery,
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  Download,
  FileEdit,
  FilePlus2,
  Globe,
  Laptop,
  Lock,
  LogIn,
  LogOut,
  Monitor,
  Power,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Smartphone,
  Tablet,
  Trash2,
  UserCheck,
  Wifi,
  X,
} from 'lucide-react';
import type {
  StaffAccount,
  StaffActiveDevice,
  StaffAuditActionType,
  StaffAuditLogEntry,
  StaffDeviceTelemetry,
  StaffDeviceType,
  StaffRoleId,
} from '../types';
import {
  STAFF_ROLE_DEFINITIONS,
  filterStaffAuditLogs,
  getAuditActionLabel,
} from '../utils/staffRoles';
import {
  collectCurrentDeviceTelemetry,
  formatRelativeSeen,
} from '../utils/deviceTelemetry';
import {
  buildAuditLogsCsv,
  computeSystemLogsSummary,
  extractLogDeviceMeta,
  filterActiveDevices,
} from '../utils/logsAnalytics';

export interface LogsViewProps {
  logs: StaffAuditLogEntry[];
  activeStaffDevices: StaffActiveDevice[];
  staffAccounts: StaffAccount[];
  adminName: string;
  adminEmail?: string | null;
  sessionStartedAt: string;
  isRefreshingLogs?: boolean;
  isRefreshingDevices?: boolean;
  onRefreshAll: () => void;
  onRevokeDevice: (device: StaffActiveDevice) => Promise<void> | void;
  onRevokeAllDevicesForAccount?: (account: StaffAccount) => Promise<void> | void;
  onClearLogs: () => void;
  onOpenSettings: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

type LogsSectionTab = 'overview' | 'devices' | 'timeline';

function getActionMeta(action: StaffAuditActionType): {
  text: string;
  bg: string;
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (action) {
    case 'portal_open':
      return { text: 'text-emerald-700', bg: 'bg-emerald-50', Icon: LogIn };
    case 'portal_close':
      return { text: 'text-slate-700', bg: 'bg-slate-100', Icon: LogOut };
    case 'force_logout':
      return { text: 'text-red-700', bg: 'bg-red-50', Icon: Power };
    case 'attendance_mark':
      return { text: 'text-sky-700', bg: 'bg-sky-50', Icon: UserCheck };
    case 'form_create':
      return { text: 'text-indigo-700', bg: 'bg-indigo-50', Icon: FilePlus2 };
    case 'form_edit':
      return { text: 'text-amber-800', bg: 'bg-amber-50', Icon: FileEdit };
    case 'form_status_change':
      return { text: 'text-rose-700', bg: 'bg-rose-50', Icon: Lock };
  }
}

function getDeviceIcon(type: StaffDeviceType) {
  if (type === 'mobile') return Smartphone;
  if (type === 'tablet') return Tablet;
  return Monitor;
}

function formatDeviceTypeLabel(type: StaffDeviceType): string {
  if (type === 'mobile') return 'Mobile Phone';
  if (type === 'tablet') return 'Tablet';
  return 'Desktop / Laptop';
}

function formatBatteryText(level: number | null, charging: boolean | null): {
  label: string;
  tone: string;
  Icon: React.ComponentType<{ className?: string }>;
} {
  if (level === null || level === undefined) {
    return {
      label: 'Not exposed by browser',
      tone: 'text-slate-500',
      Icon: Battery,
    };
  }
  const isLow = level <= 20 && !charging;
  const isMid = level > 20 && level <= 50 && !charging;
  const Icon = charging
    ? BatteryCharging
    : isLow
      ? BatteryLow
      : isMid
        ? BatteryMedium
        : BatteryFull;
  const tone = charging
    ? 'text-emerald-700'
    : isLow
      ? 'text-red-700'
      : isMid
        ? 'text-amber-700'
        : 'text-emerald-700';
  return {
    label: `${level}%${charging === true ? ' · Charging' : charging === false ? ' · On Battery' : ''}`,
    tone,
    Icon,
  };
}

function formatNetworkSummary(dev: StaffDeviceTelemetry): string {
  const parts: string[] = [];
  if (dev.networkType) parts.push(dev.networkType);
  if (typeof dev.networkDownlinkMbps === 'number' && dev.networkDownlinkMbps > 0) {
    parts.push(`${dev.networkDownlinkMbps} Mbps`);
  }
  if (typeof dev.networkRttMs === 'number' && dev.networkRttMs >= 0) {
    parts.push(`${dev.networkRttMs}ms RTT`);
  }
  if (parts.length === 0) {
    return dev.onlineStatus === false ? 'Offline' : 'Online';
  }
  return parts.join(' · ');
}

function formatHardwareSummary(dev: StaffDeviceTelemetry): string {
  const parts: string[] = [];
  if (typeof dev.cpuCores === 'number' && dev.cpuCores > 0) {
    parts.push(`${dev.cpuCores} CPU cores`);
  }
  if (typeof dev.deviceMemoryGb === 'number' && dev.deviceMemoryGb > 0) {
    parts.push(`${dev.deviceMemoryGb} GB RAM`);
  }
  if (typeof dev.touchPoints === 'number' && dev.touchPoints > 0) {
    parts.push(`Touch (${dev.touchPoints} pts)`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Browser restricted';
}

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatShortTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

const DeviceSpecGrid: React.FC<{
  device: StaffDeviceTelemetry;
  onCopyIp?: (ip: string) => void;
}> = ({ device, onCopyIp }) => {
  const battery = formatBatteryText(device.batteryLevel, device.batteryCharging);
  const BatteryIcon = battery.Icon;
  const browserFull = device.browserVersion
    ? `${device.browserName} ${device.browserVersion}`
    : device.browserName;
  const displayParts = [
    device.screenResolution || '',
    device.physicalScreen && device.physicalScreen !== device.screenResolution
      ? `Screen ${device.physicalScreen}`
      : '',
    device.orientation || '',
  ].filter(Boolean);

  return (
    <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-5 gap-y-3 pt-3 border-t border-slate-100 text-xs">
      <div className="min-w-0">
        <dt className="text-[11px] font-medium text-slate-500">IP Address</dt>
        <dd className="mt-0.5 font-mono-tabular font-semibold text-slate-900 flex items-center gap-1.5">
          <Globe className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="truncate">{device.ipAddress || 'Unknown'}</span>
          {onCopyIp && device.ipAddress && device.ipAddress !== 'Unknown' && (
            <button
              type="button"
              onClick={() => onCopyIp(device.ipAddress)}
              aria-label={`Copy IP ${device.ipAddress}`}
              title="Copy IP address"
              className="text-slate-400 hover:text-[var(--brand-primary)] transition-colors shrink-0"
            >
              <Copy className="w-3 h-3" />
            </button>
          )}
        </dd>
      </div>

      <div className="min-w-0">
        <dt className="text-[11px] font-medium text-slate-500">Battery &amp; Power</dt>
        <dd className={`mt-0.5 font-mono-tabular font-semibold flex items-center gap-1.5 ${battery.tone}`}>
          <BatteryIcon className="w-3.5 h-3.5 shrink-0" />
          <span>{battery.label}</span>
        </dd>
      </div>

      <div className="min-w-0">
        <dt className="text-[11px] font-medium text-slate-500">Operating System</dt>
        <dd className="mt-0.5 font-semibold text-slate-900 leading-snug">
          {device.osName}
          {device.platform ? <span className="font-normal text-slate-500"> · {device.platform}</span> : null}
        </dd>
      </div>

      <div className="min-w-0">
        <dt className="text-[11px] font-medium text-slate-500">Browser &amp; Mode</dt>
        <dd className="mt-0.5 font-semibold text-slate-900 leading-snug">
          {browserFull}
          {device.appMode ? <span className="font-normal text-slate-500"> · {device.appMode}</span> : null}
        </dd>
      </div>

      <div className="min-w-0">
        <dt className="text-[11px] font-medium text-slate-500">Network Connection</dt>
        <dd className="mt-0.5 font-mono-tabular font-medium text-slate-800 flex items-center gap-1.5">
          <Wifi className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="leading-snug">{formatNetworkSummary(device)}</span>
        </dd>
      </div>

      <div className="min-w-0">
        <dt className="text-[11px] font-medium text-slate-500">Display &amp; Resolution</dt>
        <dd className="mt-0.5 font-mono-tabular font-medium text-slate-800 leading-snug">
          {displayParts.length > 0 ? displayParts.join(' · ') : 'Unknown'}
        </dd>
      </div>

      <div className="min-w-0">
        <dt className="text-[11px] font-medium text-slate-500">Hardware Specs</dt>
        <dd className="mt-0.5 font-mono-tabular font-medium text-slate-800 flex items-start gap-1.5">
          <Cpu className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
          <span className="leading-snug">{formatHardwareSummary(device)}</span>
        </dd>
      </div>

      <div className="min-w-0">
        <dt className="text-[11px] font-medium text-slate-500">Timezone &amp; Locale</dt>
        <dd className="mt-0.5 font-medium text-slate-800 leading-snug">
          {device.timezone || 'System Default'}
          {device.language ? <span className="text-slate-500"> · {device.language}</span> : null}
        </dd>
      </div>
    </dl>
  );
};

export const LogsView: React.FC<LogsViewProps> = ({
  logs,
  activeStaffDevices,
  staffAccounts,
  adminName,
  adminEmail,
  sessionStartedAt,
  isRefreshingLogs = false,
  isRefreshingDevices = false,
  onRefreshAll,
  onRevokeDevice,
  onRevokeAllDevicesForAccount,
  onClearLogs,
  onOpenSettings,
  onToast,
}) => {
  const [sectionTab, setSectionTab] = useState<LogsSectionTab>('overview');
  const [adminDevice, setAdminDevice] = useState<StaffDeviceTelemetry | null>(null);
  const [scanningAdminDevice, setScanningAdminDevice] = useState(false);
  const [showAdminFingerprint, setShowAdminFingerprint] = useState(false);

  // Device filters
  const [deviceSearch, setDeviceSearch] = useState('');
  const [deviceRoleFilter, setDeviceRoleFilter] = useState<'all' | StaffRoleId>('all');
  const [deviceTypeFilter, setDeviceTypeFilter] = useState<'all' | StaffDeviceType>('all');
  const [expandedDeviceIds, setExpandedDeviceIds] = useState<Record<string, boolean>>({});
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const [revokingStaffId, setRevokingStaffId] = useState<string | null>(null);

  // Audit log filters
  const [logSearch, setLogSearch] = useState('');
  const [logActionFilter, setLogActionFilter] = useState<'all' | StaffAuditActionType>('all');
  const [logRoleFilter, setLogRoleFilter] = useState<'all' | StaffRoleId | 'admin'>('all');
  const [expandedLogIds, setExpandedLogIds] = useState<Record<string, boolean>>({});
  const [confirmClear, setConfirmClear] = useState(false);

  const scanCurrentAdminDevice = useCallback(async () => {
    setScanningAdminDevice(true);
    try {
      const telemetry = await collectCurrentDeviceTelemetry();
      setAdminDevice(telemetry);
    } finally {
      setScanningAdminDevice(false);
    }
  }, []);

  useEffect(() => {
    void scanCurrentAdminDevice();
    const handleResizeOrOnline = () => {
      void scanCurrentAdminDevice();
    };
    window.addEventListener('online', handleResizeOrOnline);
    window.addEventListener('offline', handleResizeOrOnline);
    return () => {
      window.removeEventListener('online', handleResizeOrOnline);
      window.removeEventListener('offline', handleResizeOrOnline);
    };
  }, [scanCurrentAdminDevice]);

  const summary = useMemo(
    () => computeSystemLogsSummary(activeStaffDevices, logs, adminDevice),
    [activeStaffDevices, logs, adminDevice]
  );

  const filteredDevices = useMemo(
    () =>
      filterActiveDevices(activeStaffDevices, {
        role: deviceRoleFilter,
        deviceType: deviceTypeFilter,
        search: deviceSearch,
      }),
    [activeStaffDevices, deviceRoleFilter, deviceTypeFilter, deviceSearch]
  );

  const filteredLogs = useMemo(
    () =>
      filterStaffAuditLogs(logs, {
        role: logRoleFilter,
        action: logActionFilter,
        search: logSearch,
      }),
    [logs, logRoleFilter, logActionFilter, logSearch]
  );

  const deviceCountByStaffId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dev of activeStaffDevices) {
      counts.set(dev.staffId, (counts.get(dev.staffId) || 0) + 1);
    }
    return counts;
  }, [activeStaffDevices]);

  const handleRefreshEverything = () => {
    void scanCurrentAdminDevice();
    onRefreshAll();
  };

  const handleCopyIp = (ip: string) => {
    void navigator.clipboard?.writeText(ip).catch(() => {});
    onToast(`Copied IP address ${ip}.`, 'info');
  };

  const handleRevokeSingle = async (device: StaffActiveDevice) => {
    setRevokingSessionId(device.sessionId);
    try {
      await onRevokeDevice(device);
    } finally {
      setRevokingSessionId((prev) => (prev === device.sessionId ? null : prev));
    }
  };

  const handleRevokeAllForStaff = async (staffId: string) => {
    if (!onRevokeAllDevicesForAccount) return;
    const account = staffAccounts.find((a) => a.id === staffId);
    if (!account) return;
    setRevokingStaffId(staffId);
    try {
      await onRevokeAllDevicesForAccount(account);
    } finally {
      setRevokingStaffId((prev) => (prev === staffId ? null : prev));
    }
  };

  const handleExportCsv = () => {
    const csv = buildAuditLogsCsv(filteredLogs.length > 0 ? filteredLogs : logs);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `department-system-logs-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onToast('Downloaded system activity log CSV report.', 'success');
  };

  const isBusyRefreshing = isRefreshingLogs || isRefreshingDevices || scanningAdminDevice;
  const AdminDevIcon = adminDevice ? getDeviceIcon(adminDevice.deviceType) : Laptop;

  return (
    <div data-testid="logs-page-view" className="space-y-5">
      {/* Top Toolbar: View Switcher & Global Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Logs workspace view"
          className="inline-flex items-center p-1 rounded-xl bg-slate-200/70 border border-slate-200/80 w-full sm:w-auto"
        >
          {(
            [
              { id: 'overview', label: 'Overview' },
              { id: 'devices', label: `Live Devices (${summary.totalActiveDevices})` },
              { id: 'timeline', label: `Activity Log (${summary.totalLogs})` },
            ] as const
          ).map((tab) => {
            const active = sectionTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`logs-subtab-${tab.id}`}
                onClick={() => setSectionTab(tab.id)}
                className={`flex-1 sm:flex-initial min-h-[34px] px-2 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="logs-refresh-btn"
            onClick={handleRefreshEverything}
            disabled={isBusyRefreshing}
            className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isBusyRefreshing ? 'animate-spin' : ''}`} />
            Refresh Live
          </button>

          <button
            type="button"
            data-testid="logs-export-csv-btn"
            onClick={handleExportCsv}
            disabled={logs.length === 0}
            className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
            Export CSV
          </button>

          <button
            type="button"
            data-testid="logs-open-settings-btn"
            onClick={onOpenSettings}
            className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Settings className="w-3.5 h-3.5 text-slate-500" />
            Staff Roles
          </button>
        </div>
      </div>

      {/* 4-Column Flat KPI Summary Strip */}
      <section
        aria-label="System telemetry summary"
        className="grid grid-cols-2 lg:grid-cols-4 gap-3"
      >
        <div className="rounded-xl bg-white border border-slate-200 px-4 py-3.5">
          <p className="text-xs font-medium text-slate-500">Active Devices Online</p>
          <p
            data-testid="logs-kpi-active-devices"
            className="mt-1 text-2xl font-extrabold font-mono-tabular text-slate-900 leading-none"
          >
            {summary.totalActiveDevices}
          </p>
          <p className="mt-1.5 text-[11.5px] text-slate-500 font-mono-tabular">
            {summary.adminOnlineCount} Admin · {summary.staffDevicesOnline} Staff
          </p>
        </div>

        <div className="rounded-xl bg-white border border-slate-200 px-4 py-3.5">
          <p className="text-xs font-medium text-slate-500">Connected Form Factors</p>
          <p className="mt-1 text-2xl font-extrabold font-mono-tabular text-slate-900 leading-none">
            {summary.mobileDevicesCount + summary.tabletDevicesCount}
            <span className="text-sm font-semibold text-slate-400 ml-1">Mobile/Tab</span>
          </p>
          <p className="mt-1.5 text-[11.5px] text-slate-500 font-mono-tabular">
            {summary.desktopDevicesCount} Desktop · {summary.mobileDevicesCount} Phone · {summary.tabletDevicesCount} Tablet
          </p>
        </div>

        <div className="rounded-xl bg-white border border-slate-200 px-4 py-3.5">
          <p className="text-xs font-medium text-slate-500">Recorded Audit Events</p>
          <p
            data-testid="logs-kpi-total-events"
            className="mt-1 text-2xl font-extrabold font-mono-tabular text-slate-900 leading-none"
          >
            {summary.totalLogs}
          </p>
          <p className="mt-1.5 text-[11.5px] text-slate-500 font-mono-tabular">
            {summary.portalLoginEvents} logins · {summary.attendanceEvents} check-ins · {summary.formEvents} forms
          </p>
        </div>

        <div className="rounded-xl bg-white border border-slate-200 px-4 py-3.5">
          <p className="text-xs font-medium text-slate-500">Remote Security Logouts</p>
          <p className="mt-1 text-2xl font-extrabold font-mono-tabular text-slate-900 leading-none">
            {summary.remoteLogoutEvents}
          </p>
          <p className="mt-1.5 text-[11.5px] text-slate-500 truncate">
            {summary.latestEventAt
              ? `Latest ${formatRelativeSeen(summary.latestEventAt)}`
              : 'No events recorded yet'}
          </p>
        </div>
      </section>

      {/* SECTION 1: LIVE DEVICES USING THIS SYSTEM */}
      {(sectionTab === 'overview' || sectionTab === 'devices') && (
        <div className="space-y-4">
          {/* 1A. Current Administrator Device — Full Hardware & Session Inspection */}
          <section
            data-testid="current-admin-device-section"
            className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
                  <AdminDevIcon className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <h2 className="text-sm sm:text-base font-bold text-slate-900">
                      This Device — {adminDevice?.deviceLabel || 'Detecting device…'}
                    </h2>
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-emerald-700">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      Active Now
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {adminName}
                    {adminEmail ? ` · ${adminEmail}` : ''} · Main Administrator ·{' '}
                    {adminDevice ? formatDeviceTypeLabel(adminDevice.deviceType) : 'Inspecting'} · Signed in{' '}
                    <span className="font-mono-tabular">{formatShortTime(sessionStartedAt)}</span>
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="toggle-admin-fingerprint-btn"
                  onClick={() => setShowAdminFingerprint((v) => !v)}
                  className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  {showAdminFingerprint ? (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" />
                      Hide Technical Fingerprint
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      Technical Fingerprint
                    </>
                  )}
                </button>
              </div>
            </div>

            {adminDevice ? (
              <DeviceSpecGrid device={adminDevice} onCopyIp={handleCopyIp} />
            ) : (
              <div className="pt-3 border-t border-slate-100 text-xs text-slate-500">
                Collecting live IP address, battery state, network connection, and display specifications…
              </div>
            )}

            {showAdminFingerprint && adminDevice && (
              <div
                data-testid="admin-device-fingerprint-box"
                className="pt-3 border-t border-slate-100 space-y-1.5 text-xs"
              >
                <p className="text-[11px] font-semibold text-slate-500">Browser User-Agent String</p>
                <p className="font-mono-tabular text-[11.5px] text-slate-700 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2 break-all leading-relaxed">
                  {adminDevice.userAgent || 'Unavailable'}
                </p>
              </div>
            )}
          </section>

          {/* 1B. Live Connected Staff Role Devices */}
          <section
            data-testid="live-staff-devices-section"
            className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3.5">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-900 flex items-center gap-2">
                  <Shield className="w-4 h-4 text-[var(--brand-primary)]" />
                  Connected Staff Role Devices ({activeStaffDevices.length})
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Real-time devices signed into delegated Attendance Officer or Form Creator portals, with full hardware telemetry and instant remote logout.
                </p>
              </div>

              {activeStaffDevices.length > 0 && (
                <p className="text-xs font-medium text-slate-500 font-mono-tabular">
                  {summary.uniqueActiveStaffAccounts} staff account(s) active
                </p>
              )}
            </div>

            {activeStaffDevices.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                <div className="sm:col-span-6 relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    aria-label="Search connected devices"
                    value={deviceSearch}
                    onChange={(e) => setDeviceSearch(e.target.value)}
                    placeholder="Search staff name, username, IP, OS, or device model…"
                    className="w-full min-h-[38px] pl-9 pr-8 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-xs text-slate-900"
                  />
                  {deviceSearch && (
                    <button
                      type="button"
                      onClick={() => setDeviceSearch('')}
                      aria-label="Clear device search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <select
                  aria-label="Filter devices by staff role"
                  value={deviceRoleFilter}
                  onChange={(e) => setDeviceRoleFilter(e.target.value as 'all' | StaffRoleId)}
                  className="sm:col-span-3 min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
                >
                  <option value="all">All Staff Roles</option>
                  <option value="attendance_officer">Attendance Officer</option>
                  <option value="form_creator">Form Creator</option>
                  <option value="event_coordinator">Attendance + Form Creator</option>
                </select>

                <select
                  aria-label="Filter devices by form factor"
                  value={deviceTypeFilter}
                  onChange={(e) => setDeviceTypeFilter(e.target.value as 'all' | StaffDeviceType)}
                  className="sm:col-span-3 min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
                >
                  <option value="all">All Device Types</option>
                  <option value="mobile">Mobile Phones</option>
                  <option value="tablet">Tablets</option>
                  <option value="desktop">Desktop / Laptops</option>
                </select>
              </div>
            )}

            {activeStaffDevices.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1 max-w-xl">
                  <p className="text-xs font-semibold text-slate-800">
                    No delegated staff devices are currently signed in
                  </p>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Whenever an Attendance Officer or Form Creator signs in from a phone, tablet, or computer, their IP address, battery percentage, operating system, network speed, and one-click Remote Logout button appear here automatically.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="min-h-[36px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap"
                >
                  <Settings className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                  Manage Staff Roles
                </button>
              </div>
            ) : filteredDevices.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-5 text-center text-xs text-slate-500">
                No connected staff devices match your current search or filter.
              </div>
            ) : (
              <ul
                data-testid="logs-connected-staff-devices-list"
                className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden"
              >
                {filteredDevices.map((dev) => {
                  const DevIcon = getDeviceIcon(dev.deviceType);
                  const roleDef = STAFF_ROLE_DEFINITIONS[dev.staffRole];
                  const battery = formatBatteryText(dev.batteryLevel, dev.batteryCharging);
                  const BatteryIcon = battery.Icon;
                  const isExpanded = Boolean(expandedDeviceIds[dev.sessionId]);
                  const isRevoking = revokingSessionId === dev.sessionId;
                  const siblingCount = deviceCountByStaffId.get(dev.staffId) || 1;
                  const hasAccount = staffAccounts.some((a) => a.id === dev.staffId);

                  return (
                    <li
                      key={dev.sessionId}
                      data-testid={`logs-staff-device-row-${dev.sessionId}`}
                      className="p-4 bg-white hover:bg-slate-50/50 transition-colors space-y-3"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <span className="w-9 h-9 rounded-xl bg-slate-100 text-[var(--brand-primary)] flex items-center justify-center shrink-0 mt-0.5">
                            <DevIcon className="w-4 h-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="text-sm font-bold text-slate-900">
                                {dev.staffName}
                              </span>
                              <span className="text-xs font-mono-tabular text-slate-500">
                                @{dev.staffUsername}
                              </span>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span className="text-xs font-semibold text-[var(--brand-text-on-soft)]">
                                {roleDef?.label || dev.staffRole}
                              </span>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-700">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                Active {formatRelativeSeen(dev.lastSeenAt)}
                              </span>
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                              <span className="font-semibold text-slate-800">{dev.deviceLabel}</span>
                              <span>{dev.osName} · {dev.browserName}{dev.browserVersion ? ` ${dev.browserVersion}` : ''}</span>
                              <span className="font-mono-tabular inline-flex items-center gap-1">
                                <Globe className="w-3 h-3 text-slate-400" />
                                {dev.ipAddress || 'Unknown'}
                              </span>
                              <span className={`font-mono-tabular inline-flex items-center gap-1 font-semibold ${battery.tone}`}>
                                <BatteryIcon className="w-3.5 h-3.5" />
                                {dev.batteryLevel !== null && dev.batteryLevel !== undefined
                                  ? `${dev.batteryLevel}%${dev.batteryCharging ? ' Charging' : ''}`
                                  : 'Battery N/A'}
                              </span>
                              {dev.networkType && (
                                <span className="font-mono-tabular inline-flex items-center gap-1">
                                  <Wifi className="w-3 h-3 text-slate-400" />
                                  {dev.networkType}
                                </span>
                              )}
                              <span className="text-slate-500 font-mono-tabular">
                                Signed in {formatShortTime(dev.signedInAt)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            data-testid={`logs-expand-device-btn-${dev.sessionId}`}
                            onClick={() =>
                              setExpandedDeviceIds((prev) => ({
                                ...prev,
                                [dev.sessionId]: !prev[dev.sessionId],
                              }))
                            }
                            className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                          >
                            {isExpanded ? (
                              <>
                                <ChevronUp className="w-3.5 h-3.5" />
                                Less Details
                              </>
                            ) : (
                              <>
                                <ChevronDown className="w-3.5 h-3.5" />
                                Full Device Specs
                              </>
                            )}
                          </button>

                          {siblingCount > 1 && hasAccount && onRevokeAllDevicesForAccount && (
                            <button
                              type="button"
                              disabled={revokingStaffId === dev.staffId}
                              onClick={() => void handleRevokeAllForStaff(dev.staffId)}
                              className="min-h-[34px] px-2.5 rounded-lg border border-red-200 bg-red-50/70 hover:bg-red-100 text-red-700 text-xs font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap disabled:opacity-50"
                            >
                              <Power className="w-3.5 h-3.5" />
                              {revokingStaffId === dev.staffId ? 'Signing out…' : `Log Out All (${siblingCount})`}
                            </button>
                          )}

                          <button
                            type="button"
                            data-testid={`logs-revoke-device-btn-${dev.sessionId}`}
                            disabled={isRevoking}
                            onClick={() => void handleRevokeSingle(dev)}
                            className="min-h-[34px] px-3 rounded-lg border border-red-200 bg-white hover:bg-red-600 hover:border-red-600 text-red-700 hover:text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50"
                          >
                            <LogOut className="w-3.5 h-3.5" />
                            {isRevoking ? 'Signing out…' : 'Log Out Device'}
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div
                          data-testid={`logs-device-specs-${dev.sessionId}`}
                          className="space-y-3"
                        >
                          <DeviceSpecGrid device={dev} onCopyIp={handleCopyIp} />
                          {dev.userAgent && (
                            <div className="pt-2 border-t border-slate-100">
                              <p className="text-[11px] font-medium text-slate-500 mb-1">
                                Portal: {dev.portalName} · Session ID: <span className="font-mono-tabular">{dev.sessionId}</span>
                              </p>
                              <p className="font-mono-tabular text-[11px] text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1.5 break-all">
                                {dev.userAgent}
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* SECTION 2: COMPLETE ACTIVITY & SECURITY AUDIT TIMELINE */}
      {(sectionTab === 'overview' || sectionTab === 'timeline') && (
        <section
          data-testid="logs-audit-timeline-section"
          className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4"
        >
          <div className="border-b border-slate-100 pb-3.5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 flex items-center gap-2">
                <Activity className="w-4 h-4 text-[var(--brand-primary)]" />
                System Activity &amp; Security Audit Log ({filteredLogs.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Timestamped history of portal sign-ins, device connections, remote logouts, attendance check-ins, and form edits.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {logs.length > 0 && !confirmClear && (
                <button
                  type="button"
                  data-testid="logs-clear-btn"
                  onClick={() => setConfirmClear(true)}
                  className="min-h-[34px] px-3 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-600 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear Logs
                </button>
              )}
              {confirmClear && (
                <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1">
                  <span className="text-[11px] font-semibold text-red-700">Clear all logs?</span>
                  <button
                    type="button"
                    onClick={() => {
                      onClearLogs();
                      setConfirmClear(false);
                    }}
                    className="px-2 py-1 rounded-md bg-red-600 text-white text-[11px] font-semibold"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="px-2 py-1 rounded-md bg-white border border-slate-200 text-[11px] font-medium text-slate-700"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Search & Filters */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
            <div className="sm:col-span-5 relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Search system activity logs"
                data-testid="logs-search-input"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Search person, IP address, device, student, or form…"
                className="w-full min-h-[38px] pl-9 pr-8 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-xs text-slate-900"
              />
              {logSearch && (
                <button
                  type="button"
                  onClick={() => setLogSearch('')}
                  aria-label="Clear activity log search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              aria-label="Filter activity logs by action"
              data-testid="logs-action-filter"
              value={logActionFilter}
              onChange={(e) => setLogActionFilter(e.target.value as 'all' | StaffAuditActionType)}
              className="sm:col-span-4 min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
            >
              <option value="all">All Actions ({logs.length})</option>
              <option value="portal_open">Portal Opened</option>
              <option value="portal_close">Portal Closed</option>
              <option value="force_logout">Remote Device Logout</option>
              <option value="attendance_mark">Attendance Marked</option>
              <option value="form_create">Form Created</option>
              <option value="form_edit">Form Edited</option>
              <option value="form_status_change">Form Opened / Paused / Closed</option>
            </select>

            <select
              aria-label="Filter activity logs by role"
              data-testid="logs-role-filter"
              value={logRoleFilter}
              onChange={(e) => setLogRoleFilter(e.target.value as 'all' | StaffRoleId | 'admin')}
              className="sm:col-span-3 min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
            >
              <option value="all">All Roles</option>
              <option value="admin">Main Admin</option>
              <option value="attendance_officer">Attendance Officer</option>
              <option value="form_creator">Form Creator</option>
              <option value="event_coordinator">Attendance + Form Creator</option>
            </select>
          </div>

          {/* Audit Feed */}
          {filteredLogs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-8 text-center space-y-1.5">
              <p className="text-xs font-semibold text-slate-700">
                {logs.length === 0 ? 'No system activity logs recorded yet' : 'No matching log entries'}
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {logs.length === 0
                  ? 'When staff members open portals, mark QR/manual attendance, create or edit forms, or when devices are remotely logged out, every timestamped event will appear here automatically.'
                  : 'Try clearing your search query or switching the action/role filters above.'}
              </p>
            </div>
          ) : (
            <ul
              data-testid="logs-audit-feed-list"
              className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden"
            >
              {filteredLogs.map((entry) => {
                const tone = getActionMeta(entry.action);
                const Icon = tone.Icon;
                const roleLabel =
                  entry.actorRole === 'admin'
                    ? 'Main Admin'
                    : STAFF_ROLE_DEFINITIONS[entry.actorRole]?.label || entry.actorRole;
                const devMeta = extractLogDeviceMeta(entry);
                const metaEntries = entry.meta ? Object.entries(entry.meta).filter(([, v]) => Boolean(v)) : [];
                const isExpanded = Boolean(expandedLogIds[entry.id]);

                return (
                  <li
                    key={entry.id}
                    data-testid={`logs-audit-row-${entry.action}`}
                    className="px-4 py-3.5 bg-white hover:bg-slate-50/60 transition-colors"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <span
                          className={`mt-0.5 w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${tone.bg} ${tone.text}`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                            <span className="font-bold text-slate-900">{entry.actorName}</span>
                            <span className="font-mono-tabular text-slate-500">
                              @{entry.actorUsername}
                            </span>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <span className={`font-semibold ${tone.text}`}>
                              {getAuditActionLabel(entry.action)}
                            </span>
                          </div>

                          <p className="text-xs text-slate-700 mt-0.5 leading-relaxed">
                            {entry.summary}
                          </p>

                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                            <span>{roleLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span>{entry.portal}</span>
                            {devMeta?.device && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-medium text-slate-700">{devMeta.device}</span>
                              </>
                            )}
                            {devMeta?.ip && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono-tabular text-slate-700">IP {devMeta.ip}</span>
                              </>
                            )}
                            {devMeta?.battery && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono-tabular text-slate-700">Battery {devMeta.battery}</span>
                              </>
                            )}
                          </div>

                          {isExpanded && metaEntries.length > 0 && (
                            <dl className="mt-2.5 pt-2 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-1.5 text-[11px]">
                              {metaEntries.map(([k, v]) => (
                                <div key={k} className="min-w-0">
                                  <dt className="text-slate-400 capitalize">{k}</dt>
                                  <dd className="font-mono-tabular font-medium text-slate-700 truncate">
                                    {v}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          )}
                        </div>
                      </div>

                      <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-start gap-1.5 shrink-0">
                        <span className="inline-flex items-center gap-1 text-[11px] font-mono-tabular text-slate-500">
                          <Clock className="w-3 h-3 text-slate-400" />
                          {formatTimestamp(entry.timestamp)}
                        </span>
                        {metaEntries.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedLogIds((prev) => ({
                                ...prev,
                                [entry.id]: !prev[entry.id],
                              }))
                            }
                            className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline inline-flex items-center gap-0.5"
                          >
                            {isExpanded ? 'Hide Details' : 'Inspect Details'}
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
};

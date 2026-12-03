import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Battery,
  BatteryCharging,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  Download,
  FilePlus2,
  FileText,
  Globe,
  HardDrive,
  Laptop,
  LogIn,
  LogOut,
  Monitor,
  MonitorSmartphone,
  Power,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Tablet,
  Trash2,
  UserCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  PortalAccessTier,
  PortalActiveDevice,
  StaffAccount,
  StaffActiveDevice,
  StaffAuditActionType,
  StaffAuditLogEntry,
  StaffDeviceTelemetry,
  StaffDeviceType,
} from '../types';
import {
  collectCurrentDeviceTelemetry,
  formatRelativeSeen,
} from '../utils/deviceTelemetry';
import {
  buildAuditLogsCsv,
  computePortalLogsSummary,
  extractLogDeviceMeta,
  filterPortalActiveDevices,
  getAuditActorRoleLabel,
  staffDeviceToPortalDevice,
} from '../utils/logsAnalytics';
import { getAuditActionLabel } from '../utils/staffRoles';

interface LogsViewProps {
  activeStaffDevices: StaffActiveDevice[];
  portalDevices?: PortalActiveDevice[];
  portalScopeLabel?: string;
  isUniversityAdmin?: boolean;
  isRefreshingDevices: boolean;
  staffAuditLogs: StaffAuditLogEntry[];
  staffAccounts: StaffAccount[];
  currentUser: {
    displayName: string | null;
    email: string | null;
    roleLabel?: string;
    signedInAt?: string;
    portalTier?: PortalAccessTier;
    sessionId?: string;
    workspaceId?: string;
    departmentName?: string;
  };
  departmentName: string;
  onRefreshDevices: () => void;
  onRevokeDevice: (device: StaffActiveDevice) => Promise<void> | void;
  onRevokePortalDevice?: (device: PortalActiveDevice) => Promise<void> | void;
  onClearLogs?: () => void;
  onOpenStaffSettings?: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

type LogsSubTab = 'overview' | 'devices' | 'activity';

function formatExactTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatTimeShort(iso?: string): string {
  if (!iso) return 'Current session';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatSessionDuration(signedInAt?: string, nowMs = Date.now()): string {
  if (!signedInAt) return 'Active now';
  const start = new Date(signedInAt).getTime();
  if (!Number.isFinite(start)) return 'Active now';
  const diffSec = Math.max(0, Math.floor((nowMs - start) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function getTierDisplayLabel(tier: PortalAccessTier): string {
  if (tier === 'university') return 'University Admin';
  if (tier === 'department') return 'Department Portal';
  return 'Delegated Staff';
}

function getTierAccentClasses(tier: PortalAccessTier): string {
  if (tier === 'university') return 'text-[var(--brand-primary)]';
  if (tier === 'department') return 'text-sky-700';
  return 'text-emerald-700';
}

function DeviceFormFactorIcon({
  type,
  className = 'w-4 h-4',
}: {
  type: StaffDeviceType;
  className?: string;
}) {
  if (type === 'mobile') return <Smartphone className={className} />;
  if (type === 'tablet') return <Tablet className={className} />;
  return <Laptop className={className} />;
}

function AuditActionIcon({ action }: { action: StaffAuditActionType }) {
  switch (action) {
    case 'portal_open':
      return <LogIn className="w-4 h-4 text-emerald-600" />;
    case 'portal_close':
      return <LogOut className="w-4 h-4 text-slate-500" />;
    case 'force_logout':
      return <ShieldAlert className="w-4 h-4 text-rose-600" />;
    case 'attendance_mark':
      return <UserCheck className="w-4 h-4 text-sky-600" />;
    case 'form_create':
      return <FilePlus2 className="w-4 h-4 text-violet-600" />;
    case 'form_edit':
    case 'form_status_change':
      return <FileText className="w-4 h-4 text-amber-600" />;
    default:
      return <Activity className="w-4 h-4 text-slate-500" />;
  }
}

function DeviceSpecGrid({
  telemetry,
  onCopyIp,
  copiedIp,
}: {
  telemetry: StaffDeviceTelemetry;
  onCopyIp: (ip: string) => void;
  copiedIp: string | null;
}) {
  const batteryText =
    telemetry.batteryLevel !== null && telemetry.batteryLevel !== undefined
      ? `${telemetry.batteryLevel}%${telemetry.batteryCharging ? ' · Charging' : ' · On Battery'}`
      : 'Unavailable in browser';

  const networkDetail = [
    telemetry.networkType || (telemetry.onlineStatus === false ? 'Offline' : 'Online'),
    telemetry.networkDownlinkMbps ? `${telemetry.networkDownlinkMbps} Mbps` : '',
    telemetry.networkRttMs !== null && telemetry.networkRttMs !== undefined
      ? `${telemetry.networkRttMs}ms RTT`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const hardwareDetail = [
    telemetry.cpuCores ? `${telemetry.cpuCores} CPU cores` : '',
    telemetry.deviceMemoryGb ? `${telemetry.deviceMemoryGb} GB RAM` : '',
    telemetry.touchPoints !== undefined
      ? telemetry.touchPoints > 0
        ? `Touch (${telemetry.touchPoints} pts)`
        : 'Mouse / Keyboard'
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const displayDetail = [
    telemetry.screenResolution || '',
    telemetry.physicalScreen && telemetry.physicalScreen !== telemetry.screenResolution
      ? `Screen ${telemetry.physicalScreen}`
      : '',
    telemetry.orientation || '',
  ]
    .filter(Boolean)
    .join(' · ');

  const browserText = telemetry.browserVersion
    ? `${telemetry.browserName} ${telemetry.browserVersion}`
    : telemetry.browserName;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
      {/* IP Address */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-slate-500">IP Address</p>
          <p className="text-xs font-semibold text-slate-900 font-mono truncate flex items-center gap-1.5 mt-0.5 tabular-nums">
            <Globe className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            {telemetry.ipAddress || 'Unknown'}
          </p>
        </div>
        {telemetry.ipAddress && telemetry.ipAddress !== 'Unknown' && (
          <button
            type="button"
            onClick={() => onCopyIp(telemetry.ipAddress)}
            title="Copy IP Address"
            aria-label={`Copy IP address ${telemetry.ipAddress}`}
            className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors shrink-0"
          >
            {copiedIp === telemetry.ipAddress ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
          </button>
        )}
      </div>

      {/* Battery */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
        <p className="text-[11px] font-medium text-slate-500">Battery &amp; Power</p>
        <p
          className={`text-xs font-semibold mt-0.5 flex items-center gap-1.5 truncate tabular-nums ${
            telemetry.batteryLevel !== null && telemetry.batteryLevel <= 20
              ? 'text-rose-700'
              : telemetry.batteryCharging
                ? 'text-emerald-700'
                : 'text-slate-900'
          }`}
        >
          {telemetry.batteryCharging ? (
            <BatteryCharging className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <Battery className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          )}
          <span className="truncate">{batteryText}</span>
        </p>
      </div>

      {/* Operating System */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
        <p className="text-[11px] font-medium text-slate-500">Operating System</p>
        <p className="text-xs font-semibold text-slate-900 mt-0.5 truncate">
          {telemetry.osName || 'Unknown OS'}
          {telemetry.platform ? ` · ${telemetry.platform}` : ''}
        </p>
      </div>

      {/* Browser & Mode */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
        <p className="text-[11px] font-medium text-slate-500">Browser &amp; App Mode</p>
        <p className="text-xs font-semibold text-slate-900 mt-0.5 truncate">
          {browserText}
          {telemetry.appMode ? ` · ${telemetry.appMode}` : ''}
        </p>
      </div>

      {/* Network */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
        <p className="text-[11px] font-medium text-slate-500">Network Connection</p>
        <p className="text-xs font-semibold text-slate-900 mt-0.5 flex items-center gap-1.5 truncate tabular-nums">
          {telemetry.onlineStatus === false ? (
            <WifiOff className="w-3.5 h-3.5 text-rose-500 shrink-0" />
          ) : (
            <Wifi className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          )}
          <span className="truncate">{networkDetail || 'Online'}</span>
        </p>
      </div>

      {/* Screen & Orientation */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
        <p className="text-[11px] font-medium text-slate-500">Display &amp; Viewport</p>
        <p className="text-xs font-semibold text-slate-900 mt-0.5 flex items-center gap-1.5 truncate tabular-nums">
          <Monitor className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="truncate">{displayDetail || 'Standard display'}</span>
        </p>
      </div>

      {/* Hardware */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
        <p className="text-[11px] font-medium text-slate-500">Hardware &amp; Input</p>
        <p className="text-xs font-semibold text-slate-900 mt-0.5 flex items-center gap-1.5 truncate tabular-nums">
          <Cpu className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="truncate">{hardwareDetail || 'Standard device'}</span>
        </p>
      </div>

      {/* Timezone & Locale */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
        <p className="text-[11px] font-medium text-slate-500">Timezone &amp; Language</p>
        <p className="text-xs font-semibold text-slate-900 mt-0.5 flex items-center gap-1.5 truncate">
          <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="truncate">
            {[telemetry.timezone, telemetry.language].filter(Boolean).join(' · ') || 'Local time'}
          </span>
        </p>
      </div>
    </div>
  );
}

export const LogsView: React.FC<LogsViewProps> = ({
  activeStaffDevices,
  portalDevices,
  portalScopeLabel,
  isUniversityAdmin = false,
  isRefreshingDevices,
  staffAuditLogs,
  staffAccounts,
  currentUser,
  departmentName,
  onRefreshDevices,
  onRevokeDevice,
  onRevokePortalDevice,
  onClearLogs,
  onOpenStaffSettings,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<LogsSubTab>('overview');
  const [currentDeviceTelemetry, setCurrentDeviceTelemetry] = useState<StaffDeviceTelemetry | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [copiedIp, setCopiedIp] = useState<string | null>(null);
  const [expandedDeviceIds, setExpandedDeviceIds] = useState<Record<string, boolean>>({});
  const [expandedLogIds, setExpandedLogIds] = useState<Record<string, boolean>>({});
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);

  // Device filters
  const [deviceSearch, setDeviceSearch] = useState('');
  const [deviceTierFilter, setDeviceTierFilter] = useState<'all' | PortalAccessTier>('all');
  const [deviceTypeFilter, setDeviceTypeFilter] = useState<'all' | StaffDeviceType>('all');

  // Audit log filters
  const [logSearch, setLogSearch] = useState('');
  const [logActionFilter, setLogActionFilter] = useState<'all' | StaffAuditActionType>('all');
  const [logRoleFilter, setLogRoleFilter] = useState<string>('all');
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);

  // Collect live telemetry for this active device on mount and refresh every 20s
  useEffect(() => {
    let cancelled = false;
    const sample = async () => {
      try {
        const info = await collectCurrentDeviceTelemetry();
        if (!cancelled) {
          setCurrentDeviceTelemetry(info);
          setNowTick(Date.now());
        }
      } catch {
        // Non-blocking
      }
    };
    void sample();
    const interval = window.setInterval(() => {
      void sample();
    }, 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  const currentPortalDevice: PortalActiveDevice | null = useMemo(() => {
    if (!currentDeviceTelemetry) return null;
    const tier: PortalAccessTier =
      currentUser.portalTier || (isUniversityAdmin ? 'university' : 'department');
    return {
      ...currentDeviceTelemetry,
      sessionId: currentUser.sessionId || 'this-device-local',
      portalTier: tier,
      actorId: currentUser.email || 'current-user',
      actorName: currentUser.displayName || (tier === 'university' ? 'University Administrator' : 'Department Admin'),
      actorIdentifier: currentUser.email || 'Local Session',
      roleLabel: currentUser.roleLabel || (tier === 'university' ? 'University Super Admin' : 'Department Portal Admin'),
      portalName:
        tier === 'university'
          ? 'University Administration Portal'
          : `${currentUser.departmentName || departmentName} Portal`,
      departmentName: currentUser.departmentName || departmentName,
      workspaceId: currentUser.workspaceId,
      signedInAt: currentUser.signedInAt || new Date().toISOString(),
      lastSeenAt: new Date(nowTick).toISOString(),
      status: 'online',
      source: 'local',
      isCurrentDevice: true,
      canRevoke: false,
    };
  }, [currentDeviceTelemetry, currentUser, departmentName, isUniversityAdmin, nowTick]);

  // Unified deduplicated list of ALL active devices across University Admin, Department Portals, and Staff
  const unifiedDevices = useMemo<PortalActiveDevice[]>(() => {
    const bySession = new Map<string, PortalActiveDevice>();

    if (currentPortalDevice) {
      bySession.set(currentPortalDevice.sessionId, currentPortalDevice);
    }

    if (Array.isArray(portalDevices)) {
      for (const dev of portalDevices) {
        if (!dev?.sessionId) continue;
        const isSelf =
          currentPortalDevice && dev.sessionId === currentPortalDevice.sessionId;
        if (isSelf) {
          // Merge server IP into current device record if needed
          bySession.set(dev.sessionId, {
            ...dev,
            ...currentPortalDevice,
            ipAddress:
              currentPortalDevice.ipAddress && currentPortalDevice.ipAddress !== 'Unknown'
                ? currentPortalDevice.ipAddress
                : dev.ipAddress,
            isCurrentDevice: true,
            canRevoke: false,
          });
        } else {
          bySession.set(dev.sessionId, dev);
        }
      }
    }

    for (const stf of activeStaffDevices) {
      if (!stf?.sessionId || bySession.has(stf.sessionId)) continue;
      bySession.set(
        stf.sessionId,
        staffDeviceToPortalDevice(stf, departmentName, currentUser.workspaceId)
      );
    }

    return Array.from(bySession.values()).sort((a, b) => {
      if (a.isCurrentDevice && !b.isCurrentDevice) return -1;
      if (!a.isCurrentDevice && b.isCurrentDevice) return 1;
      return (
        new Date(b.lastSeenAt || b.signedInAt).getTime() -
        new Date(a.lastSeenAt || a.signedInAt).getTime()
      );
    });
  }, [activeStaffDevices, currentPortalDevice, currentUser.workspaceId, departmentName, portalDevices]);

  const remoteDevices = useMemo(
    () => unifiedDevices.filter((d) => !d.isCurrentDevice),
    [unifiedDevices]
  );

  const summary = useMemo(
    () => computePortalLogsSummary(unifiedDevices, staffAuditLogs),
    [unifiedDevices, staffAuditLogs]
  );

  const filteredDevices = useMemo(
    () =>
      filterPortalActiveDevices(unifiedDevices, {
        tier: deviceTierFilter,
        deviceType: deviceTypeFilter,
        search: deviceSearch,
      }),
    [unifiedDevices, deviceTierFilter, deviceTypeFilter, deviceSearch]
  );

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return staffAuditLogs.filter((entry) => {
      if (logActionFilter !== 'all' && entry.action !== logActionFilter) return false;
      if (logRoleFilter !== 'all' && entry.actorRole !== logRoleFilter) return false;
      if (q) {
        const metaStr = entry.meta ? Object.values(entry.meta).join(' ') : '';
        const hay = [
          entry.actorName,
          entry.actorUsername,
          entry.portal,
          entry.departmentName || '',
          entry.summary,
          entry.targetName || '',
          getAuditActionLabel(entry.action),
          getAuditActorRoleLabel(entry.actorRole),
          metaStr,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [staffAuditLogs, logActionFilter, logRoleFilter, logSearch]);

  const handleCopyIp = async (ip: string) => {
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIp(ip);
      onToast(`Copied IP address ${ip}`, 'success');
      window.setTimeout(() => setCopiedIp((cur) => (cur === ip ? null : cur)), 2000);
    } catch {
      onToast('Could not copy IP address.', 'warning');
    }
  };

  const handleRefreshAll = async () => {
    onRefreshDevices();
    try {
      const info = await collectCurrentDeviceTelemetry();
      setCurrentDeviceTelemetry(info);
      setNowTick(Date.now());
    } catch {
      // Ignore
    }
  };

  const handleRevokeUnifiedDevice = async (device: PortalActiveDevice) => {
    setRevokingSessionId(device.sessionId);
    try {
      if (onRevokePortalDevice) {
        await onRevokePortalDevice(device);
      } else if (device.portalTier === 'staff') {
        const match = activeStaffDevices.find((d) => d.sessionId === device.sessionId);
        if (match) {
          await onRevokeDevice(match);
        }
      }
    } finally {
      setRevokingSessionId(null);
    }
  };

  const handleExportCsv = () => {
    if (filteredLogs.length === 0) {
      onToast('No log entries match the current filter to export.', 'info');
      return;
    }
    const csv = buildAuditLogsCsv(filteredLogs);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `system-audit-logs-${dateStamp}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onToast(`Exported ${filteredLogs.length} audit log entries to CSV.`, 'success');
  };

  const toggleDeviceExpand = (id: string) => {
    setExpandedDeviceIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleLogExpand = (id: string) => {
    setExpandedLogIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const renderDeviceRow = (device: PortalActiveDevice) => {
    const isExpanded = Boolean(expandedDeviceIds[device.sessionId]);
    const isRevoking = revokingSessionId === device.sessionId;
    const isLowBattery =
      device.batteryLevel !== null && device.batteryLevel !== undefined && device.batteryLevel <= 20;

    return (
      <div
        key={device.sessionId}
        data-testid={`logs-device-row-${device.portalTier}`}
        className="border-b border-slate-100 last:border-b-0 py-4 px-4 sm:px-5 hover:bg-slate-50/50 transition-colors"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Left: Device identity + actor + portal scope */}
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 flex items-center justify-center shrink-0 mt-0.5">
              <DeviceFormFactorIcon type={device.deviceType} className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <p className="text-sm font-bold text-slate-900 truncate">
                  {device.isCurrentDevice ? `This Device — ${device.deviceLabel}` : device.actorName}
                </p>
                <span className="text-xs font-medium text-emerald-700 inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  {device.isCurrentDevice ? 'Active now' : `Active ${formatRelativeSeen(device.lastSeenAt, nowTick)}`}
                </span>
                <span className={`text-xs font-semibold ${getTierAccentClasses(device.portalTier)}`}>
                  · {getTierDisplayLabel(device.portalTier)}
                </span>
              </div>

              <p className="text-xs text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="font-medium text-slate-800">{device.actorIdentifier}</span>
                <span>·</span>
                <span>{device.departmentName || device.portalName}</span>
                <span>·</span>
                <span>{device.roleLabel}</span>
              </p>

              {/* Inline Live Telemetry Strip */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[11px] text-slate-600 tabular-nums">
                <span className="font-medium text-slate-800">
                  {device.deviceLabel} ({device.osName} · {device.browserName}
                  {device.browserVersion ? ` ${device.browserVersion}` : ''})
                </span>
                <span className="font-mono text-slate-700 inline-flex items-center gap-1">
                  IP {device.ipAddress || 'Unknown'}
                  {device.ipAddress && device.ipAddress !== 'Unknown' && (
                    <button
                      type="button"
                      onClick={() => handleCopyIp(device.ipAddress)}
                      aria-label={`Copy IP ${device.ipAddress}`}
                      className="text-slate-400 hover:text-slate-700"
                    >
                      {copiedIp === device.ipAddress ? (
                        <Check className="w-3 h-3 text-emerald-600" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </span>
                {device.batteryLevel !== null && device.batteryLevel !== undefined && (
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      isLowBattery
                        ? 'text-rose-700'
                        : device.batteryCharging
                          ? 'text-emerald-700'
                          : 'text-slate-700'
                    }`}
                  >
                    {device.batteryCharging ? (
                      <BatteryCharging className="w-3.5 h-3.5" />
                    ) : (
                      <Battery className="w-3.5 h-3.5" />
                    )}
                    {device.batteryLevel}%
                  </span>
                )}
                {device.networkType && (
                  <span className="inline-flex items-center gap-1">
                    <Wifi className="w-3 h-3 text-slate-400" />
                    {device.networkType}
                  </span>
                )}
                <span>
                  Signed in {formatTimeShort(device.signedInAt)} ({formatSessionDuration(device.signedInAt, nowTick)})
                </span>
              </div>
            </div>
          </div>

          {/* Right: Actions */}
          <div className="flex items-center gap-2 shrink-0 pl-13 lg:pl-0">
            <button
              type="button"
              onClick={() => toggleDeviceExpand(device.sessionId)}
              aria-expanded={isExpanded}
              className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
            >
              {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              {isExpanded ? 'Hide Specs' : 'Device Specs'}
            </button>
            {device.canRevoke && !device.isCurrentDevice && (
              <button
                type="button"
                disabled={isRevoking}
                onClick={() => handleRevokeUnifiedDevice(device)}
                aria-label={`Log out ${device.actorName} on ${device.deviceLabel}`}
                className="min-h-[34px] px-3 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap"
              >
                <Power className="w-3.5 h-3.5" />
                {isRevoking ? 'Signing out...' : 'Log Out Device'}
              </button>
            )}
          </div>
        </div>

        {/* Expanded Complete Telemetry Drawer */}
        {isExpanded && (
          <div className="mt-3.5 pt-3.5 border-t border-slate-100 space-y-2.5">
            <DeviceSpecGrid
              telemetry={device}
              onCopyIp={handleCopyIp}
              copiedIp={copiedIp}
            />
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 font-mono space-y-1">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  <strong className="text-slate-800">Session ID:</strong> {device.sessionId}
                </span>
                <span>
                  <strong className="text-slate-800">Signed In:</strong> {formatExactTime(device.signedInAt)}
                </span>
                <span>
                  <strong className="text-slate-800">Last Heartbeat:</strong> {formatExactTime(device.lastSeenAt)}
                </span>
                {device.workspaceId && (
                  <span>
                    <strong className="text-slate-800">Workspace:</strong> {device.workspaceId}
                  </span>
                )}
                <span>
                  <strong className="text-slate-800">Source:</strong>{' '}
                  {device.source === 'server'
                    ? 'Live Server'
                    : device.source === 'cloud'
                      ? 'Cloud Sync'
                      : 'Local Browser'}
                </span>
              </div>
              {device.userAgent && (
                <p className="break-all text-slate-500 pt-1 border-t border-slate-200/70">
                  <strong className="text-slate-700">User-Agent:</strong> {device.userAgent}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderLogRow = (entry: StaffAuditLogEntry) => {
    const devMeta = extractLogDeviceMeta(entry);
    const isExpanded = Boolean(expandedLogIds[entry.id]);
    const hasMeta = Boolean(entry.meta && Object.keys(entry.meta).length > 0);
    const roleLabel = getAuditActorRoleLabel(entry.actorRole);

    return (
      <div
        key={entry.id}
        className="border-b border-slate-100 last:border-b-0 py-3.5 px-4 sm:px-5 hover:bg-slate-50/60 transition-colors"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <div className="w-8 h-8 rounded-lg border border-slate-200 bg-white flex items-center justify-center shrink-0 mt-0.5">
              <AuditActionIcon action={entry.action} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <span className="font-bold text-slate-900">{entry.actorName}</span>
                {entry.actorUsername && (
                  <span className="text-slate-500">{entry.actorUsername}</span>
                )}
                <span className="text-slate-300">·</span>
                <span className="font-semibold text-slate-700">{roleLabel}</span>
                <span className="text-slate-300">·</span>
                <span className="font-semibold text-[var(--brand-primary)]">
                  {getAuditActionLabel(entry.action)}
                </span>
                {entry.departmentName && (
                  <>
                    <span className="text-slate-300">·</span>
                    <span className="text-slate-600">{entry.departmentName}</span>
                  </>
                )}
              </div>

              <p className="text-xs text-slate-800 mt-1 leading-relaxed">{entry.summary}</p>

              {/* Inline device & network details */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[11px] text-slate-500 tabular-nums">
                <span>{entry.portal}</span>
                {devMeta?.device && <span>· {devMeta.device}</span>}
                {devMeta?.os && <span>· {devMeta.os}</span>}
                {devMeta?.browser && <span>· {devMeta.browser}</span>}
                {devMeta?.ip && <span className="font-mono text-slate-600">· IP {devMeta.ip}</span>}
                {devMeta?.battery && <span>· Battery {devMeta.battery}</span>}
                {devMeta?.network && <span>· {devMeta.network}</span>}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[11px] text-slate-500 font-mono tabular-nums whitespace-nowrap">
              {formatExactTime(entry.timestamp)}
            </span>
            {hasMeta && (
              <button
                type="button"
                onClick={() => toggleLogExpand(entry.id)}
                aria-label={isExpanded ? 'Hide log details' : 'Show log details'}
                aria-expanded={isExpanded}
                className="p-1.5 rounded-md border border-slate-200 bg-white text-slate-500 hover:text-slate-900 hover:bg-slate-50"
              >
                {isExpanded ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            )}
          </div>
        </div>

        {isExpanded && entry.meta && (
          <div className="mt-2.5 ml-11 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px]">
            {Object.entries(entry.meta).map(([key, val]) => (
              <div key={key} className="min-w-0">
                <span className="text-slate-500 uppercase tracking-wider text-[10px] font-semibold">
                  {key}:{' '}
                </span>
                <span className="text-slate-800 font-mono break-all">{val}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5 pb-20 lg:pb-8">
      {/* Top Toolbar & View Switcher */}
      <div className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
            <span className="inline-flex items-center gap-1.5 text-emerald-700 font-semibold">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              Live Telemetry Active
            </span>
            <span>·</span>
            <span className="inline-flex items-center gap-1 text-slate-700 font-semibold">
              <Building2 className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              Scope: {portalScopeLabel || departmentName}
            </span>
          </div>
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight mt-1">
            System Logs &amp; All-Portal Device Monitor
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Live hardware, IP, battery, network, and session audit across every active University, Department, and Staff login.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={isRefreshingDevices}
            className="min-h-[38px] px-3.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingDevices ? 'animate-spin' : ''}`} />
            Refresh Live
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="min-h-[38px] px-3.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          {onOpenStaffSettings && (
            <button
              type="button"
              onClick={onOpenStaffSettings}
              className="min-h-[38px] px-3.5 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 whitespace-nowrap"
            >
              <Shield className="w-3.5 h-3.5" />
              Manage Access
            </button>
          )}
        </div>
      </div>

      {/* 4-Column Flat KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl bg-white border border-slate-200 p-4">
          <div className="flex items-start justify-between gap-2 text-xs text-slate-500 font-medium leading-tight">
            <span>Active Devices Online</span>
            <MonitorSmartphone className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1.5 tabular-nums">
            {summary.totalActiveDevices}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
            {summary.universityDevicesOnline} Univ · {summary.departmentDevicesOnline} Dept ·{' '}
            {summary.staffDevicesOnline} Staff
          </p>
        </div>

        <div className="rounded-xl bg-white border border-slate-200 p-4">
          <div className="flex items-start justify-between gap-2 text-xs text-slate-500 font-medium leading-tight">
            <span>Connected Hardware</span>
            <HardDrive className="w-4 h-4 text-sky-600 shrink-0" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1.5 tabular-nums">
            {summary.uniqueActivePortals}
            <span className="text-xs font-medium text-slate-500 ml-1.5">portals</span>
          </p>
          <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
            {summary.desktopDevicesCount} Desktop · {summary.mobileDevicesCount} Phone ·{' '}
            {summary.tabletDevicesCount} Tablet
          </p>
        </div>

        <div className="rounded-xl bg-white border border-slate-200 p-4">
          <div className="flex items-start justify-between gap-2 text-xs text-slate-500 font-medium leading-tight">
            <span>Recorded Activity Logs</span>
            <Activity className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1.5 tabular-nums">
            {summary.totalLogs}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
            {summary.portalLoginEvents} Logins · {summary.attendanceEvents} Check-ins ·{' '}
            {summary.formEvents} Forms
          </p>
        </div>

        <div className="rounded-xl bg-white border border-slate-200 p-4">
          <div className="flex items-start justify-between gap-2 text-xs text-slate-500 font-medium leading-tight">
            <span>Security &amp; Force Logouts</span>
            <ShieldCheck className="w-4 h-4 text-rose-600 shrink-0" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1.5 tabular-nums">
            {summary.remoteLogoutEvents}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 truncate tabular-nums">
            {summary.latestEventAt
              ? `Latest: ${formatRelativeSeen(summary.latestEventAt, nowTick)}`
              : `${staffAccounts.length} staff accounts configured`}
          </p>
        </div>
      </div>

      {/* Segmented View Tabs */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200">
        <div className="flex items-center gap-1 -mb-px overflow-x-auto">
          {(
            [
              { id: 'overview', label: 'Overview' },
              { id: 'devices', label: `All Live Devices (${unifiedDevices.length})` },
              { id: 'activity', label: `Activity Timeline (${staffAuditLogs.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                subTab === t.id
                  ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* OVERVIEW + CURRENT DEVICE INSPECTOR */}
      {subTab === 'overview' && currentPortalDevice && (
        <section className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-lg bg-[var(--brand-primary)]/10 text-[var(--brand-primary)] flex items-center justify-center shrink-0">
                <DeviceFormFactorIcon type={currentPortalDevice.deviceType} className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2">
                  <h2 className="text-sm font-bold text-slate-900">
                    This Device — {currentPortalDevice.deviceLabel}
                  </h2>
                  <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    Active Now
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-0.5 truncate">
                  {currentPortalDevice.actorName} · {currentPortalDevice.actorIdentifier} ·{' '}
                  {currentPortalDevice.roleLabel} · Signed in {formatTimeShort(currentPortalDevice.signedInAt)} (
                  {formatSessionDuration(currentPortalDevice.signedInAt, nowTick)})
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => toggleDeviceExpand('this-device-fingerprint')}
              aria-expanded={Boolean(expandedDeviceIds['this-device-fingerprint'])}
              className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 self-start sm:self-auto whitespace-nowrap"
            >
              {expandedDeviceIds['this-device-fingerprint'] ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
              Technical Fingerprint
            </button>
          </div>

          <DeviceSpecGrid
            telemetry={currentPortalDevice}
            onCopyIp={handleCopyIp}
            copiedIp={copiedIp}
          />

          {expandedDeviceIds['this-device-fingerprint'] && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11px] font-mono text-slate-600 space-y-1">
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <span>
                  <strong className="text-slate-800">Session ID:</strong> {currentPortalDevice.sessionId}
                </span>
                <span>
                  <strong className="text-slate-800">Portal Scope:</strong>{' '}
                  {portalScopeLabel || currentPortalDevice.departmentName}
                </span>
                {currentPortalDevice.workspaceId && (
                  <span>
                    <strong className="text-slate-800">Workspace ID:</strong>{' '}
                    {currentPortalDevice.workspaceId}
                  </span>
                )}
              </div>
              {currentPortalDevice.userAgent && (
                <p className="break-all text-slate-500 pt-1 border-t border-slate-200/70">
                  <strong className="text-slate-700">User-Agent:</strong> {currentPortalDevice.userAgent}
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* ALL ACTIVE PORTAL DEVICES LIST */}
      {(subTab === 'overview' || subTab === 'devices') && (
        <section className="rounded-xl bg-white border border-slate-200 overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                All Logged-In Portal Devices ({filteredDevices.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Every active University Admin, Department Portal, and Delegated Staff device with live IP, battery, OS, browser, and instant remote sign-out.
              </p>
            </div>

            <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">
              <div className="relative flex-1 sm:flex-none sm:w-48">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={deviceSearch}
                  onChange={(e) => setDeviceSearch(e.target.value)}
                  placeholder="Search dept, user, IP, OS..."
                  aria-label="Search active devices"
                  className="w-full min-h-[36px] pl-8 pr-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
                />
              </div>

              <select
                value={deviceTierFilter}
                onChange={(e) => setDeviceTierFilter(e.target.value as 'all' | PortalAccessTier)}
                aria-label="Filter devices by portal tier"
                className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
              >
                <option value="all">All Portal Tiers</option>
                <option value="university">University Admin</option>
                <option value="department">Department Portals</option>
                <option value="staff">Delegated Staff</option>
              </select>

              <select
                value={deviceTypeFilter}
                onChange={(e) => setDeviceTypeFilter(e.target.value as 'all' | StaffDeviceType)}
                aria-label="Filter devices by form factor"
                className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
              >
                <option value="all">All Hardware</option>
                <option value="desktop">Desktop / Laptop</option>
                <option value="mobile">Mobile Phone</option>
                <option value="tablet">Tablet</option>
              </select>
            </div>
          </div>

          {filteredDevices.length === 0 ? (
            <div className="p-8 text-center">
              <MonitorSmartphone className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800 mt-2">
                No matching active devices found
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {remoteDevices.length === 0
                  ? 'Whenever any University Admin, Department Portal, or Staff member signs in from another device, it appears here immediately.'
                  : 'Try clearing your search or tier filter to view all connected devices.'}
              </p>
            </div>
          ) : (
            <div>{filteredDevices.map(renderDeviceRow)}</div>
          )}
        </section>
      )}

      {/* COMPLETE SYSTEM ACTIVITY & AUDIT TIMELINE */}
      {(subTab === 'overview' || subTab === 'activity') && (
        <section className="rounded-xl bg-white border border-slate-200 overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                System Activity &amp; Security Audit Log ({filteredLogs.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Timestamped history of portal sign-ins, department access events, attendance scans, form changes, and remote logouts.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-none sm:w-52">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Search user, IP, event..."
                  aria-label="Search audit logs"
                  className="w-full min-h-[36px] pl-8 pr-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
                />
              </div>

              <select
                value={logActionFilter}
                onChange={(e) => setLogActionFilter(e.target.value as 'all' | StaffAuditActionType)}
                aria-label="Filter logs by action type"
                className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
              >
                <option value="all">All Actions</option>
                <option value="portal_open">Portal Login</option>
                <option value="portal_close">Portal Sign-Out</option>
                <option value="force_logout">Remote Logout</option>
                <option value="attendance_mark">Attendance Check-In</option>
                <option value="form_create">Form Created</option>
                <option value="form_edit">Form Edited</option>
                <option value="form_status_change">Form Status Change</option>
              </select>

              <select
                value={logRoleFilter}
                onChange={(e) => setLogRoleFilter(e.target.value)}
                aria-label="Filter logs by actor role"
                className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
              >
                <option value="all">All Roles</option>
                <option value="university_admin">University Admin</option>
                <option value="department_admin">Department Portal</option>
                <option value="admin">Main Admin</option>
                <option value="attendance_officer">Attendance Officer</option>
                <option value="form_creator">Form Creator</option>
                <option value="event_coordinator">Event Coordinator</option>
              </select>

              {onClearLogs && staffAuditLogs.length > 0 && (
                confirmClearLogs ? (
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        onClearLogs();
                        setConfirmClearLogs(false);
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 whitespace-nowrap"
                    >
                      Confirm Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearLogs(false)}
                      className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-slate-600 text-xs font-semibold"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearLogs(true)}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-rose-700 hover:border-rose-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear
                  </button>
                )
              )}
            </div>
          </div>

          {filteredLogs.length === 0 ? (
            <div className="p-8 text-center">
              <CheckCircle2 className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800 mt-2">
                No activity logs recorded yet
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Portal logins, department sign-ins, attendance scans, form updates, and remote logouts will appear here in real time.
              </p>
            </div>
          ) : (
            <div>
              {(subTab === 'overview' ? filteredLogs.slice(0, 12) : filteredLogs).map(renderLogRow)}
              {subTab === 'overview' && filteredLogs.length > 12 && (
                <div className="px-5 py-3 bg-slate-50 border-t border-slate-100 text-center">
                  <button
                    type="button"
                    onClick={() => setSubTab('activity')}
                    className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                  >
                    View all {filteredLogs.length} activity log entries
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
};

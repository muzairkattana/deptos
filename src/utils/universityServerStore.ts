import crypto from 'crypto';
import fs from 'fs';
import type {
  DepartmentPortalAccount,
  DepartmentPortalSession,
  PortalActiveDevice,
  StaffAuditActionType,
  StaffAuditLogEntry,
  StaffDeviceTelemetry,
  StaffDeviceType,
  UniversityBrandingConfig,
  UniversityRegistryState,
  WorkspacePersistedData,
} from '../types';
import { normalizeDepartmentEmail } from './universityAdmin.ts';

const PBKDF2_ITERATIONS = 60_000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const UNIVERSITY_DEVICE_STALE_MS = 20 * 60 * 1000;
const MAX_UNIVERSITY_AUDIT_LOGS = 400;

interface StoredDepartmentSession {
  token: string;
  sessionId: string;
  departmentId: string;
  workspaceId: string;
  email: string;
  credentialVersion: number;
  signedInAt: string;
  lastSeenAt: string;
  expiresAt: number;
  deviceInfo: StaffDeviceTelemetry;
}

interface StoredUniversityDevice {
  sessionId: string;
  actorId: string;
  actorName: string;
  actorEmail: string;
  portalName: string;
  workspaceId?: string;
  departmentName?: string;
  signedInAt: string;
  lastSeenAt: string;
  lastSeenMs: number;
  deviceInfo: StaffDeviceTelemetry;
}

interface PersistedUniversitySnapshot {
  universityBranding: UniversityBrandingConfig | null;
  departments: DepartmentPortalAccount[];
  auditLogs?: StaffAuditLogEntry[];
  workspaces?: Record<string, WorkspacePersistedData>;
  deletedFormIds?: string[];
  updatedAt: string;
}

function sanitizeText(value: unknown, maxLen = 120, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const clean = value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, maxLen) : fallback;
}

function sanitizeDeviceTelemetry(
  raw: (Partial<StaffDeviceTelemetry> & Record<string, unknown>) | undefined,
  fallbackIp = 'Unknown'
): StaffDeviceTelemetry {
  const rawType = typeof raw?.deviceType === 'string' ? raw.deviceType.trim().toLowerCase() : '';
  const deviceType: StaffDeviceType =
    rawType === 'mobile' || rawType === 'phone'
      ? 'mobile'
      : rawType === 'tablet'
        ? 'tablet'
        : 'desktop';
  const ip = sanitizeText(raw?.ipAddress, 80, '');
  const finalIp = ip && ip !== 'Unknown' ? ip : sanitizeText(fallbackIp, 80, 'Unknown');
  const batteryLevel =
    typeof raw?.batteryLevel === 'number' && Number.isFinite(raw.batteryLevel)
      ? Math.max(0, Math.min(100, Math.round(raw.batteryLevel)))
      : null;
  const batteryCharging = typeof raw?.batteryCharging === 'boolean' ? raw.batteryCharging : null;
  const rawDownlink =
    typeof raw?.networkDownlinkMbps === 'number'
      ? raw.networkDownlinkMbps
      : typeof raw?.downlinkMbps === 'number'
        ? raw.downlinkMbps
        : null;
  const rawRtt =
    typeof raw?.networkRttMs === 'number'
      ? raw.networkRttMs
      : typeof raw?.rttMs === 'number'
        ? raw.rttMs
        : null;
  const rawMem =
    typeof raw?.deviceMemoryGb === 'number'
      ? raw.deviceMemoryGb
      : typeof raw?.memoryGb === 'number'
        ? raw.memoryGb
        : null;
  const appMode =
    raw?.appMode === 'PWA Installed' || raw?.appMode === 'Web Browser'
      ? raw.appMode
      : typeof raw?.isPwa === 'boolean'
        ? raw.isPwa
          ? 'PWA Installed'
          : 'Web Browser'
        : undefined;
  return {
    deviceLabel: sanitizeText(
      raw?.deviceLabel ?? raw?.deviceName,
      80,
      deviceType === 'mobile'
        ? 'Mobile Device'
        : deviceType === 'tablet'
          ? 'Tablet Device'
          : 'Desktop Device'
    ),
    deviceType,
    osName: sanitizeText(raw?.osName ?? raw?.os, 60, 'Unknown OS'),
    browserName: sanitizeText(raw?.browserName ?? raw?.browser, 60, 'Browser'),
    browserVersion: sanitizeText(raw?.browserVersion, 24) || undefined,
    ipAddress: finalIp || 'Unknown',
    batteryLevel,
    batteryCharging,
    networkType: sanitizeText(raw?.networkType, 24) || undefined,
    networkDownlinkMbps:
      rawDownlink !== null && Number.isFinite(rawDownlink)
        ? Math.round(rawDownlink * 10) / 10
        : null,
    networkRttMs:
      rawRtt !== null && Number.isFinite(rawRtt) ? Math.round(rawRtt) : null,
    onlineStatus: raw?.onlineStatus !== false && raw?.online !== false,
    screenResolution: sanitizeText(raw?.screenResolution, 32) || undefined,
    physicalScreen: sanitizeText(raw?.physicalScreen ?? raw?.viewport, 36) || undefined,
    orientation: sanitizeText(raw?.orientation, 16) || undefined,
    cpuCores:
      typeof raw?.cpuCores === 'number' && Number.isFinite(raw.cpuCores) && raw.cpuCores > 0
        ? Math.round(raw.cpuCores)
        : null,
    deviceMemoryGb:
      rawMem !== null && Number.isFinite(rawMem) && rawMem > 0 ? rawMem : null,
    touchPoints:
      typeof raw?.touchPoints === 'number' && Number.isFinite(raw.touchPoints)
        ? Math.max(0, Math.round(raw.touchPoints))
        : undefined,
    appMode,
    timezone: sanitizeText(raw?.timezone, 64) || undefined,
    language: sanitizeText(raw?.language, 24) || undefined,
    platform: sanitizeText(raw?.platform, 48) || undefined,
    userAgent: sanitizeText(raw?.userAgent, 240) || undefined,
  };
}

function buildDeviceAuditMeta(dev: StaffDeviceTelemetry): Record<string, string> {
  const meta: Record<string, string> = {
    device: dev.deviceLabel,
    os: dev.osName,
    browser: dev.browserVersion ? `${dev.browserName} ${dev.browserVersion}` : dev.browserName,
    ip: dev.ipAddress,
  };
  if (dev.batteryLevel !== null) {
    meta.battery = `${dev.batteryLevel}%${dev.batteryCharging ? ' (Charging)' : ''}`;
  }
  if (dev.networkType) meta.network = dev.networkType;
  if (dev.screenResolution) meta.screen = dev.screenResolution;
  if (dev.timezone) meta.timezone = dev.timezone;
  return meta;
}

function verifyPbkdf2ConstantTime(password: string, salt: string, expectedHashHex: string): boolean {
  if (!password || !salt || !expectedHashHex) return false;
  try {
    const derived = crypto
      .pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256')
      .toString('hex');
    const a = Buffer.from(derived, 'hex');
    const b = Buffer.from(expectedHashHex, 'hex');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export class UniversityServerStore {
  private universityBranding: UniversityBrandingConfig | null = null;
  private departments = new Map<string, DepartmentPortalAccount>();
  private sessions = new Map<string, StoredDepartmentSession>();
  private universityDevices = new Map<string, StoredUniversityDevice>();
  private auditLogs: StaffAuditLogEntry[] = [];
  private workspaces = new Map<string, WorkspacePersistedData>();
  private persistPath: string | null;

  constructor(persistPath?: string) {
    this.persistPath = persistPath || null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.persistPath) return;
    try {
      if (!fs.existsSync(this.persistPath)) return;
      const raw = fs.readFileSync(this.persistPath, 'utf8');
      const parsed = JSON.parse(raw) as PersistedUniversitySnapshot;
      if (parsed?.universityBranding && typeof parsed.universityBranding === 'object') {
        this.universityBranding = parsed.universityBranding;
      }
      if (Array.isArray(parsed?.departments)) {
        for (const dept of parsed.departments) {
          if (dept && typeof dept.id === 'string' && dept.id.trim()) {
            this.departments.set(dept.id, {
              ...dept,
              email: normalizeDepartmentEmail(dept.email || ''),
            });
          }
        }
      }
      if (Array.isArray(parsed?.auditLogs)) {
        this.auditLogs = parsed.auditLogs.slice(0, MAX_UNIVERSITY_AUDIT_LOGS);
      }
      if (Array.isArray(parsed?.deletedFormIds)) {
        for (const id of parsed.deletedFormIds) {
          if (typeof id === 'string' && id.trim()) {
            this.deletedFormIds.add(id.trim());
          }
        }
      }
      if (parsed?.workspaces && typeof parsed.workspaces === 'object') {
        for (const [wsId, data] of Object.entries(parsed.workspaces)) {
          if (wsId && data && typeof data === 'object') {
            this.workspaces.set(wsId, {
              ...data,
              workspaceId: wsId,
              forms: Array.isArray(data.forms)
                ? data.forms.filter((f) => f?.id && !this.deletedFormIds.has(f.id))
                : [],
              records: Array.isArray(data.records)
                ? data.records.filter((r) => r?.formId && !this.deletedFormIds.has(r.formId))
                : [],
              contacts: Array.isArray(data.contacts) ? data.contacts : [],
              notes: Array.isArray(data.notes) ? data.notes : [],
            });
          }
        }
      }
    } catch {
      // Ignore corrupt disk snapshot
    }
  }

  private saveToDisk(): void {
    if (!this.persistPath) return;
    try {
      const workspacesObj: Record<string, WorkspacePersistedData> = {};
      for (const [wsId, ws] of this.workspaces.entries()) {
        workspacesObj[wsId] = ws;
      }
      const payload: PersistedUniversitySnapshot = {
        universityBranding: this.universityBranding,
        departments: Array.from(this.departments.values()),
        auditLogs: this.auditLogs.slice(0, MAX_UNIVERSITY_AUDIT_LOGS),
        workspaces: workspacesObj,
        deletedFormIds: Array.from(this.deletedFormIds),
        updatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(this.persistPath, JSON.stringify(payload), 'utf8');
    } catch {
      // Ignore write failures
    }
  }

  private appendAuditLog(entry: Omit<StaffAuditLogEntry, 'id' | 'timestamp'> & { id?: string; timestamp?: string }): StaffAuditLogEntry {
    const full: StaffAuditLogEntry = {
      ...entry,
      id: entry.id || `unilog_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: entry.timestamp || new Date().toISOString(),
    };
    this.auditLogs = [full, ...this.auditLogs].slice(0, MAX_UNIVERSITY_AUDIT_LOGS);
    this.saveToDisk();
    return full;
  }

  recordAuditEvent(params: {
    actorId: string;
    actorName: string;
    actorUsername: string;
    actorRole: StaffAuditLogEntry['actorRole'];
    portal: string;
    portalTier?: StaffAuditLogEntry['portalTier'];
    workspaceId?: string;
    departmentName?: string;
    action: StaffAuditActionType;
    summary: string;
    targetId?: string;
    targetName?: string;
    meta?: Record<string, string>;
  }): StaffAuditLogEntry {
    return this.appendAuditLog(params);
  }

  getAuditLogs(limit = 200, filter?: { workspaceId?: string; departmentName?: string }): StaffAuditLogEntry[] {
    const cap = Math.min(Math.max(limit, 1), MAX_UNIVERSITY_AUDIT_LOGS);
    let list = this.auditLogs;
    if (filter?.workspaceId) {
      list = list.filter(
        (entry) =>
          entry.workspaceId === filter.workspaceId ||
          (filter.departmentName && entry.departmentName === filter.departmentName)
      );
    }
    return list.slice(0, cap);
  }

  syncRegistry(registry: Partial<UniversityRegistryState>): {
    departmentCount: number;
    revokedSessionCount: number;
  } {
    if (registry.universityBranding && typeof registry.universityBranding === 'object') {
      this.universityBranding = {
        universityName: String(registry.universityBranding.universityName || '').slice(0, 160),
        universityShortName: registry.universityBranding.universityShortName
          ? String(registry.universityBranding.universityShortName).slice(0, 40)
          : undefined,
        tagline: String(registry.universityBranding.tagline || '').slice(0, 200),
        address: String(registry.universityBranding.address || '').slice(0, 240),
        universityLogoDataUrl:
          typeof registry.universityBranding.universityLogoDataUrl === 'string' &&
          registry.universityBranding.universityLogoDataUrl.length <= 300_000
            ? registry.universityBranding.universityLogoDataUrl
            : '',
        accentColor: String(registry.universityBranding.accentColor || '#1B3B8C').slice(0, 32),
        lockBrandingForDepartments: Boolean(registry.universityBranding.lockBrandingForDepartments),
        updatedAt: String(registry.universityBranding.updatedAt || new Date().toISOString()),
      };
    }

    let revokedSessionCount = 0;
    if (Array.isArray(registry.departments)) {
      const nextMap = new Map<string, DepartmentPortalAccount>();
      for (const raw of registry.departments.slice(0, 100)) {
        if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) continue;
        const existingDept = this.departments.get(raw.id.trim().slice(0, 80));
        const incomingUpdatedMs = Date.parse(String(raw.updatedAt || '')) || 0;
        const existingUpdatedMs = existingDept ? Date.parse(existingDept.updatedAt || '') || 0 : 0;
        const incomingLogo =
          typeof raw.logoDataUrl === 'string' && raw.logoDataUrl.length <= 220_000
            ? raw.logoDataUrl
            : '';
        // If server already holds a strictly newer department logo (e.g. updated online by another device or the department portal), keep the newer logo
        const resolvedLogo =
          existingDept &&
          existingUpdatedMs > incomingUpdatedMs &&
          existingDept.logoDataUrl
            ? existingDept.logoDataUrl
            : incomingLogo;
        const resolvedUpdatedAt =
          existingDept && existingUpdatedMs > incomingUpdatedMs
            ? existingDept.updatedAt
            : String(raw.updatedAt || new Date().toISOString());

        const incomingHash =
          typeof raw.passwordHash === 'string' ? raw.passwordHash.trim().slice(0, 128) : '';
        const incomingSalt =
          typeof raw.passwordSalt === 'string' ? raw.passwordSalt.trim().slice(0, 128) : '';
        const resolvedHash = incomingHash || existingDept?.passwordHash || '';
        const resolvedSalt = incomingSalt || existingDept?.passwordSalt || '';

        const resolvedPortalType = raw.portalType === 'society' ? 'society' : 'department';
        const resolvedSocietyCategory =
          resolvedPortalType === 'society' &&
          typeof raw.societyCategory === 'string' &&
          raw.societyCategory.trim()
            ? (raw.societyCategory.trim().slice(0, 48) as DepartmentPortalAccount['societyCategory'])
            : resolvedPortalType === 'society'
              ? 'General'
              : undefined;

        const clean: DepartmentPortalAccount = {
          id: raw.id.trim().slice(0, 80),
          workspaceId: String(raw.workspaceId || 'ws-primary').trim().slice(0, 80),
          departmentName: String(
            raw.departmentName || (resolvedPortalType === 'society' ? 'Society' : 'Department')
          )
            .trim()
            .slice(0, 160),
          shortCode: String(raw.shortCode || (resolvedPortalType === 'society' ? 'SOC' : 'DEPT'))
            .trim()
            .slice(0, 16),
          refPrefix: String(
            raw.refPrefix || (resolvedPortalType === 'society' ? 'SOC/2026' : 'DEPT/2026')
          )
            .trim()
            .slice(0, 32),
          portalType: resolvedPortalType,
          ...(resolvedSocietyCategory ? { societyCategory: resolvedSocietyCategory } : {}),
          hodName: String(raw.hodName || '').trim().slice(0, 120),
          coordinatorName: String(raw.coordinatorName || '').trim().slice(0, 120),
          email: normalizeDepartmentEmail(raw.email || ''),
          passwordHash: resolvedHash,
          passwordSalt: resolvedSalt,
          hasCredentials: Boolean(
            normalizeDepartmentEmail(raw.email || '') && resolvedHash
          ),
          credentialVersion:
            typeof raw.credentialVersion === 'number' && Number.isFinite(raw.credentialVersion)
              ? Math.max(1, Math.floor(raw.credentialVersion))
              : 1,
          active: raw.active !== false,
          logoDataUrl: resolvedLogo,
          allowCustomDepartmentLogo: raw.allowCustomDepartmentLogo !== false,
          isPrimary: Boolean(raw.isPrimary),
          createdAt: String(raw.createdAt || new Date().toISOString()),
          updatedAt: resolvedUpdatedAt,
          lastLoginAt: typeof raw.lastLoginAt === 'string' ? raw.lastLoginAt : undefined,
        };
        nextMap.set(clean.id, clean);
      }
      this.departments = nextMap;

      // Immediately revoke sessions whose department was deleted, paused, or had email/password changed
      for (const [token, sess] of this.sessions.entries()) {
        const dept = this.departments.get(sess.departmentId);
        if (
          !dept ||
          !dept.active ||
          dept.email !== sess.email ||
          dept.credentialVersion !== sess.credentialVersion
        ) {
          this.sessions.delete(token);
          revokedSessionCount += 1;
        }
      }
    }

    this.saveToDisk();
    return {
      departmentCount: this.departments.size,
      revokedSessionCount,
    };
  }

  loginDepartment(
    emailInput: string,
    passwordInput: string,
    options?: {
      sessionId?: string;
      deviceInfo?: Partial<StaffDeviceTelemetry>;
      ipAddress?: string;
    }
  ):
    | {
        ok: true;
        session: DepartmentPortalSession;
        department: Omit<DepartmentPortalAccount, 'passwordHash' | 'passwordSalt'>;
        universityBranding: UniversityBrandingConfig | null;
        device: PortalActiveDevice;
        auditEntry: StaffAuditLogEntry;
      }
    | { ok: false; status: number; error: string } {
    const normalized = normalizeDepartmentEmail(emailInput);
    if (!normalized || !passwordInput) {
      return {
        ok: false,
        status: 400,
        error: 'Enter both your Department Portal email and password.',
      };
    }

    let matched: DepartmentPortalAccount | null = null;
    for (const dept of this.departments.values()) {
      if (dept.email && dept.email === normalized) {
        matched = dept;
        break;
      }
    }

    if (!matched || !matched.passwordHash || !matched.passwordSalt) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid department portal email or password.',
      };
    }

    if (!matched.active) {
      return {
        ok: false,
        status: 403,
        error:
          matched.portalType === 'society'
            ? 'This Society Portal has been paused by University Administration.'
            : 'This Department Portal has been paused by University Administration.',
      };
    }

    const trimmedPassword = passwordInput.trim();
    const valid =
      verifyPbkdf2ConstantTime(passwordInput, matched.passwordSalt, matched.passwordHash) ||
      (trimmedPassword !== passwordInput &&
        verifyPbkdf2ConstantTime(trimmedPassword, matched.passwordSalt, matched.passwordHash));
    if (!valid) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid department portal email or password.',
      };
    }

    const nowIso = new Date().toISOString();
    matched.lastLoginAt = nowIso;

    const token = crypto.randomBytes(24).toString('hex');
    const sessionId =
      sanitizeText(options?.sessionId, 80, '') ||
      `dept_${crypto.randomBytes(10).toString('hex')}`;
    const deviceInfo = sanitizeDeviceTelemetry(options?.deviceInfo, options?.ipAddress);

    const stored: StoredDepartmentSession = {
      token,
      sessionId,
      departmentId: matched.id,
      workspaceId: matched.workspaceId,
      email: matched.email,
      credentialVersion: matched.credentialVersion,
      signedInAt: nowIso,
      lastSeenAt: nowIso,
      expiresAt: Date.now() + SESSION_TTL_MS,
      deviceInfo,
    };
    this.sessions.set(token, stored);

    const auditEntry = this.appendAuditLog({
      actorId: matched.id,
      actorName: matched.coordinatorName || matched.departmentName,
      actorUsername: matched.email,
      actorRole: 'department_admin',
      portal: `${matched.departmentName} Portal`,
      portalTier: 'department',
      workspaceId: matched.workspaceId,
      departmentName: matched.departmentName,
      action: 'portal_open',
      summary: `Signed into ${matched.departmentName} portal from ${deviceInfo.deviceLabel} (${deviceInfo.osName} · ${deviceInfo.browserName})`,
      targetId: matched.id,
      targetName: matched.departmentName,
      meta: buildDeviceAuditMeta(deviceInfo),
    });

    const { passwordHash: _h, passwordSalt: _s, ...safeDept } = matched;

    const isSociety = matched.portalType === 'society';
    const device: PortalActiveDevice = {
      ...deviceInfo,
      sessionId,
      portalTier: 'department',
      actorId: matched.id,
      actorName: matched.coordinatorName || matched.departmentName,
      actorIdentifier: matched.email,
      roleLabel: isSociety ? 'Society Portal Admin' : 'Department Portal Admin',
      portalName: `${matched.departmentName} ${isSociety ? 'Society Portal' : 'Portal'}`,
      departmentId: matched.id,
      departmentName: matched.departmentName,
      workspaceId: matched.workspaceId,
      signedInAt: nowIso,
      lastSeenAt: nowIso,
      status: 'online',
      source: 'server',
      canRevoke: true,
    };

    return {
      ok: true,
      session: {
        token,
        sessionId,
        departmentId: matched.id,
        workspaceId: matched.workspaceId,
        departmentName: matched.departmentName,
        shortCode: matched.shortCode,
        portalType: isSociety ? 'society' : 'department',
        ...(isSociety && matched.societyCategory ? { societyCategory: matched.societyCategory } : {}),
        email: matched.email,
        hodName: matched.hodName,
        coordinatorName: matched.coordinatorName,
        credentialVersion: matched.credentialVersion,
        signedInAt: nowIso,
        source: 'server',
      },
      department: safeDept,
      universityBranding: this.universityBranding,
      device,
      auditEntry,
    };
  }

  heartbeatDepartmentDevice(
    token: string,
    deviceInfo?: Partial<StaffDeviceTelemetry>,
    ipAddress?: string
  ): PortalActiveDevice | null {
    const stored = this.sessions.get(token);
    if (!stored) return null;
    const dept = this.departments.get(stored.departmentId);
    if (!dept || !dept.active) {
      this.sessions.delete(token);
      return null;
    }
    const nowIso = new Date().toISOString();
    stored.lastSeenAt = nowIso;
    if (deviceInfo || ipAddress) {
      const merged = sanitizeDeviceTelemetry(
        {
          ...stored.deviceInfo,
          ...deviceInfo,
        },
        ipAddress || stored.deviceInfo.ipAddress
      );
      stored.deviceInfo = merged;
    }
    const isSociety = dept.portalType === 'society';
    return {
      ...stored.deviceInfo,
      sessionId: stored.sessionId,
      portalTier: 'department',
      actorId: dept.id,
      actorName: dept.coordinatorName || dept.departmentName,
      actorIdentifier: dept.email,
      roleLabel: isSociety ? 'Society Portal Admin' : 'Department Portal Admin',
      portalName: `${dept.departmentName} ${isSociety ? 'Society Portal' : 'Portal'}`,
      departmentId: dept.id,
      departmentName: dept.departmentName,
      workspaceId: dept.workspaceId,
      signedInAt: stored.signedInAt,
      lastSeenAt: stored.lastSeenAt,
      status: 'online',
      source: 'server',
      canRevoke: true,
    };
  }

  heartbeatUniversityDevice(params: {
    sessionId: string;
    actorId: string;
    actorName: string;
    actorEmail: string;
    portalName?: string;
    workspaceId?: string;
    departmentName?: string;
    signedInAt?: string;
    deviceInfo?: Partial<StaffDeviceTelemetry>;
    ipAddress?: string;
  }): PortalActiveDevice {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const sid = sanitizeText(params.sessionId, 80, `uni_${crypto.randomBytes(8).toString('hex')}`);
    const existing = this.universityDevices.get(sid);
    const mergedDevice = sanitizeDeviceTelemetry(
      {
        ...(existing?.deviceInfo || {}),
        ...(params.deviceInfo || {}),
      },
      params.ipAddress || existing?.deviceInfo.ipAddress
    );

    const record: StoredUniversityDevice = {
      sessionId: sid,
      actorId: sanitizeText(params.actorId, 80, 'uni-admin'),
      actorName: sanitizeText(params.actorName, 120, 'University Administrator'),
      actorEmail: sanitizeText(params.actorEmail, 254, 'admin@university.edu'),
      portalName: sanitizeText(
        params.portalName,
        140,
        this.universityBranding?.universityName
          ? `${this.universityBranding.universityName} — University Admin`
          : 'University Administration Portal'
      ),
      workspaceId: sanitizeText(params.workspaceId, 80) || undefined,
      departmentName: sanitizeText(params.departmentName, 160) || undefined,
      signedInAt: existing?.signedInAt || sanitizeText(params.signedInAt, 64, nowIso),
      lastSeenAt: nowIso,
      lastSeenMs: nowMs,
      deviceInfo: mergedDevice,
    };

    const isNewSession = !existing;
    this.universityDevices.set(sid, record);

    if (isNewSession) {
      this.appendAuditLog({
        actorId: record.actorId,
        actorName: record.actorName,
        actorUsername: record.actorEmail,
        actorRole: 'university_admin',
        portal: record.portalName,
        portalTier: 'university',
        workspaceId: record.workspaceId,
        departmentName: record.departmentName || 'University Level',
        action: 'portal_open',
        summary: `University Administrator active on ${mergedDevice.deviceLabel} (${mergedDevice.osName} · ${mergedDevice.browserName})`,
        meta: buildDeviceAuditMeta(mergedDevice),
      });
    }

    return {
      ...record.deviceInfo,
      sessionId: record.sessionId,
      portalTier: 'university',
      actorId: record.actorId,
      actorName: record.actorName,
      actorIdentifier: record.actorEmail,
      roleLabel: 'University Super Admin',
      portalName: record.portalName,
      departmentName: record.departmentName || 'University Level',
      workspaceId: record.workspaceId,
      signedInAt: record.signedInAt,
      lastSeenAt: record.lastSeenAt,
      status: 'online',
      source: 'server',
      canRevoke: false,
    };
  }

  removeUniversityDevice(sessionId: string): boolean {
    const existing = this.universityDevices.get(sessionId);
    if (!existing) return false;
    this.universityDevices.delete(sessionId);
    this.appendAuditLog({
      actorId: existing.actorId,
      actorName: existing.actorName,
      actorUsername: existing.actorEmail,
      actorRole: 'university_admin',
      portal: existing.portalName,
      portalTier: 'university',
      workspaceId: existing.workspaceId,
      departmentName: existing.departmentName || 'University Level',
      action: 'portal_close',
      summary: `University Administrator signed out from ${existing.deviceInfo.deviceLabel}`,
      meta: buildDeviceAuditMeta(existing.deviceInfo),
    });
    return true;
  }

  listActiveDevices(filter?: {
    workspaceId?: string;
    departmentId?: string;
    includeUniversity?: boolean;
  }): PortalActiveDevice[] {
    const nowMs = Date.now();
    const result: PortalActiveDevice[] = [];

    if (filter?.includeUniversity !== false) {
      for (const [sid, dev] of this.universityDevices.entries()) {
        if (nowMs - dev.lastSeenMs > UNIVERSITY_DEVICE_STALE_MS) {
          this.universityDevices.delete(sid);
          continue;
        }
        result.push({
          ...dev.deviceInfo,
          sessionId: dev.sessionId,
          portalTier: 'university',
          actorId: dev.actorId,
          actorName: dev.actorName,
          actorIdentifier: dev.actorEmail,
          roleLabel: 'University Super Admin',
          portalName: dev.portalName,
          departmentName: dev.departmentName || 'University Level',
          workspaceId: dev.workspaceId,
          signedInAt: dev.signedInAt,
          lastSeenAt: dev.lastSeenAt,
          status: 'online',
          source: 'server',
          canRevoke: true,
        });
      }
    }

    for (const [token, sess] of this.sessions.entries()) {
      if (nowMs > sess.expiresAt) {
        this.sessions.delete(token);
        continue;
      }
      const dept = this.departments.get(sess.departmentId);
      if (!dept || !dept.active || dept.credentialVersion !== sess.credentialVersion) {
        this.sessions.delete(token);
        continue;
      }
      if (filter?.departmentId && dept.id !== filter.departmentId) continue;
      if (filter?.workspaceId && dept.workspaceId !== filter.workspaceId) continue;

      result.push({
        ...sess.deviceInfo,
        sessionId: sess.sessionId,
        portalTier: 'department',
        actorId: dept.id,
        actorName: dept.coordinatorName || dept.departmentName,
        actorIdentifier: dept.email,
        roleLabel: 'Department Portal Admin',
        portalName: `${dept.departmentName} Portal`,
        departmentId: dept.id,
        departmentName: dept.departmentName,
        workspaceId: dept.workspaceId,
        signedInAt: sess.signedInAt,
        lastSeenAt: sess.lastSeenAt,
        status: 'online',
        source: 'server',
        canRevoke: true,
      });
    }

    return result.sort(
      (a, b) =>
        new Date(b.lastSeenAt || b.signedInAt).getTime() -
        new Date(a.lastSeenAt || a.signedInAt).getTime()
    );
  }

  revokeDeviceBySessionId(
    sessionId: string,
    adminName = 'University Administrator'
  ): { ok: boolean; auditEntry?: StaffAuditLogEntry } {
    for (const [token, sess] of this.sessions.entries()) {
      if (sess.sessionId === sessionId) {
        const dept = this.departments.get(sess.departmentId);
        this.sessions.delete(token);
        const auditEntry = this.appendAuditLog({
          actorId: 'university-admin',
          actorName: sanitizeText(adminName, 80, 'University Administrator'),
          actorUsername: 'university-admin',
          actorRole: 'university_admin',
          portal: 'University Administration',
          portalTier: 'university',
          workspaceId: sess.workspaceId,
          departmentName: dept?.departmentName || sess.departmentId,
          action: 'force_logout',
          summary: `Remotely signed out ${dept?.departmentName || sess.email} device (${sess.deviceInfo.deviceLabel} · ${sess.deviceInfo.ipAddress})`,
          targetId: sess.departmentId,
          targetName: dept?.departmentName || sess.email,
          meta: buildDeviceAuditMeta(sess.deviceInfo),
        });
        return { ok: true, auditEntry };
      }
    }
    const uniDev = this.universityDevices.get(sessionId);
    if (uniDev) {
      this.universityDevices.delete(sessionId);
      const auditEntry = this.appendAuditLog({
        actorId: 'university-admin',
        actorName: sanitizeText(adminName, 80, 'University Administrator'),
        actorUsername: 'university-admin',
        actorRole: 'university_admin',
        portal: 'University Administration',
        portalTier: 'university',
        workspaceId: uniDev.workspaceId,
        departmentName: uniDev.departmentName || 'University Level',
        action: 'force_logout',
        summary: `Ended University Admin device session (${uniDev.deviceInfo.deviceLabel} · ${uniDev.deviceInfo.ipAddress})`,
        targetId: uniDev.actorId,
        targetName: uniDev.actorName,
        meta: buildDeviceAuditMeta(uniDev.deviceInfo),
      });
      return { ok: true, auditEntry };
    }
    return { ok: false };
  }

  verifyDepartmentSession(token: string):
    | {
        ok: true;
        session: DepartmentPortalSession;
        department: Omit<DepartmentPortalAccount, 'passwordHash' | 'passwordSalt'>;
        universityBranding: UniversityBrandingConfig | null;
      }
    | { ok: false; reason: 'invalid' | 'revoked' | 'paused' } {
    if (!token) return { ok: false, reason: 'invalid' };
    const stored = this.sessions.get(token);
    if (!stored) return { ok: false, reason: 'invalid' };
    if (Date.now() > stored.expiresAt) {
      this.sessions.delete(token);
      return { ok: false, reason: 'revoked' };
    }
    const dept = this.departments.get(stored.departmentId);
    if (!dept) {
      this.sessions.delete(token);
      return { ok: false, reason: 'revoked' };
    }
    if (!dept.active) {
      this.sessions.delete(token);
      return { ok: false, reason: 'paused' };
    }
    if (dept.email !== stored.email || dept.credentialVersion !== stored.credentialVersion) {
      this.sessions.delete(token);
      return { ok: false, reason: 'revoked' };
    }

    const { passwordHash: _h, passwordSalt: _s, ...safeDept } = dept;
    const isSociety = dept.portalType === 'society';

    return {
      ok: true,
      session: {
        token: stored.token,
        sessionId: stored.sessionId,
        departmentId: dept.id,
        workspaceId: dept.workspaceId,
        departmentName: dept.departmentName,
        shortCode: dept.shortCode,
        portalType: isSociety ? 'society' : 'department',
        ...(isSociety && dept.societyCategory ? { societyCategory: dept.societyCategory } : {}),
        email: dept.email,
        hodName: dept.hodName,
        coordinatorName: dept.coordinatorName,
        credentialVersion: dept.credentialVersion,
        signedInAt: stored.signedInAt,
        source: 'server',
      },
      department: safeDept,
      universityBranding: this.universityBranding,
    };
  }

  isActiveDepartmentToken(token: string | null): boolean {
    if (!token) return false;
    return this.sessions.has(token);
  }

  logoutDepartment(token: string): boolean {
    const stored = this.sessions.get(token);
    if (!stored) return false;
    const dept = this.departments.get(stored.departmentId);
    this.sessions.delete(token);
    this.appendAuditLog({
      actorId: stored.departmentId,
      actorName: dept?.coordinatorName || dept?.departmentName || stored.email,
      actorUsername: stored.email,
      actorRole: 'department_admin',
      portal: `${dept?.departmentName || 'Department'} Portal`,
      portalTier: 'department',
      workspaceId: stored.workspaceId,
      departmentName: dept?.departmentName,
      action: 'portal_close',
      summary: `Signed out of ${dept?.departmentName || 'Department'} portal from ${stored.deviceInfo.deviceLabel}`,
      targetId: stored.departmentId,
      targetName: dept?.departmentName,
      meta: buildDeviceAuditMeta(stored.deviceInfo),
    });
    return true;
  }

  revokeDepartmentSessions(departmentId: string, adminName = 'University Administrator'): number {
    let count = 0;
    const dept = this.departments.get(departmentId);
    for (const [token, sess] of this.sessions.entries()) {
      if (sess.departmentId === departmentId) {
        this.sessions.delete(token);
        count += 1;
      }
    }
    if (count > 0) {
      this.appendAuditLog({
        actorId: 'university-admin',
        actorName: sanitizeText(adminName, 80, 'University Administrator'),
        actorUsername: 'university-admin',
        actorRole: 'university_admin',
        portal: 'University Administration',
        portalTier: 'university',
        workspaceId: dept?.workspaceId,
        departmentName: dept?.departmentName || departmentId,
        action: 'force_logout',
        summary: `Forced sign-out on ${count} active device(s) for ${dept?.departmentName || departmentId}`,
        targetId: departmentId,
        targetName: dept?.departmentName,
      });
    }
    return count;
  }

  getUniversityBranding(): UniversityBrandingConfig | null {
    return this.universityBranding;
  }

  /**
   * Returns a credential-safe snapshot of the university branding + department registry
   * so any University Admin device can pull newer online department logo & profile changes.
   */
  getRegistrySnapshot(): {
    universityBranding: UniversityBrandingConfig | null;
    departments: Array<Omit<DepartmentPortalAccount, 'passwordHash' | 'passwordSalt'>>;
    updatedAt: string;
  } {
    const safeDepts: Array<Omit<DepartmentPortalAccount, 'passwordHash' | 'passwordSalt'>> = [];
    let latestMs = this.universityBranding?.updatedAt
      ? Date.parse(this.universityBranding.updatedAt) || 0
      : 0;
    for (const dept of this.departments.values()) {
      const { passwordHash, passwordSalt: _s, ...safeDept } = dept;
      safeDepts.push({
        ...safeDept,
        hasCredentials: Boolean(dept.email?.trim() && passwordHash?.trim()),
      });
      const deptMs = Date.parse(dept.updatedAt || '') || 0;
      if (deptMs > latestMs) latestMs = deptMs;
    }
    return {
      universityBranding: this.universityBranding,
      departments: safeDepts,
      updatedAt: latestMs > 0 ? new Date(latestMs).toISOString() : new Date().toISOString(),
    };
  }

  private deletedFormIds = new Set<string>();

  getDeletedFormIds(): string[] {
    return Array.from(this.deletedFormIds);
  }

  recordDeletedFormIds(ids: string[]): boolean {
    if (!Array.isArray(ids) || ids.length === 0) return false;
    let changed = false;
    const cleanIds: string[] = [];
    for (const rawId of ids) {
      const cleanFormId = sanitizeText(rawId, 120, '');
      if (!cleanFormId) continue;
      if (!this.deletedFormIds.has(cleanFormId)) {
        this.deletedFormIds.add(cleanFormId);
        changed = true;
      }
      cleanIds.push(cleanFormId);
    }
    if (cleanIds.length === 0) return false;
    const idSet = new Set(cleanIds);
    for (const [wsId, existing] of this.workspaces.entries()) {
      const nextForms = existing.forms.filter((f) => !idSet.has(f.id));
      const nextRecords = existing.records.filter((r) => !idSet.has(r.formId));
      if (nextForms.length !== existing.forms.length || nextRecords.length !== existing.records.length) {
        this.workspaces.set(wsId, {
          ...existing,
          forms: nextForms,
          records: nextRecords,
          updatedAt: new Date().toISOString(),
        });
        changed = true;
      }
    }
    if (changed) {
      this.saveToDisk();
    }
    return changed;
  }

  deleteFormFromWorkspace(_workspaceId: string, formId: string): boolean {
    const cleanFormId = sanitizeText(formId, 120, '');
    if (!cleanFormId) return false;
    this.deletedFormIds.add(cleanFormId);

    // Always scrub the deleted formId across ALL stored workspaces so no mirrored/secondary
    // workspace snapshot can keep a copy alive for another account or fresh login.
    let changed = false;
    for (const [wsId, existing] of this.workspaces.entries()) {
      const nextForms = existing.forms.filter((f) => f.id !== cleanFormId);
      const nextRecords = existing.records.filter((r) => r.formId !== cleanFormId);
      if (nextForms.length !== existing.forms.length || nextRecords.length !== existing.records.length) {
        this.workspaces.set(wsId, {
          ...existing,
          forms: nextForms,
          records: nextRecords,
          updatedAt: new Date().toISOString(),
        });
        changed = true;
      }
    }

    this.saveToDisk();
    return changed;
  }

  saveWorkspaceSnapshot(
    workspaceId: string,
    data: WorkspacePersistedData,
    options?: { allowEmptyOverwrite?: boolean }
  ): WorkspacePersistedData {
    const cleanWsId = sanitizeText(workspaceId, 120, '');
    if (!cleanWsId) {
      throw new Error('Workspace ID is required.');
    }
    const existing = this.workspaces.get(cleanWsId);
    const incomingForms = Array.isArray(data.forms)
      ? data.forms
          .filter((f) => f?.id && !this.deletedFormIds.has(f.id))
          .slice(0, 200)
          .map((f) => ({ ...f, workspaceId: cleanWsId }))
      : [];
    const incomingFormIds = new Set(incomingForms.map((f) => f.id));
    const incomingRecords = Array.isArray(data.records)
      ? data.records
          .filter(
            (r) =>
              r?.formId && !this.deletedFormIds.has(r.formId) && incomingFormIds.has(r.formId)
          )
          .slice(0, 2000)
      : [];

    // Guard against a fresh/unhydrated browser overwriting a populated server workspace with an empty snapshot
    const existingNonDeletedForms = existing
      ? existing.forms.filter((f) => f?.id && !this.deletedFormIds.has(f.id))
      : [];
    const existingNonDeletedRecords = existing
      ? existing.records.filter((r) => r?.formId && !this.deletedFormIds.has(r.formId))
      : [];
    const preventEmptyClobber =
      !options?.allowEmptyOverwrite &&
      incomingForms.length === 0 &&
      incomingRecords.length === 0 &&
      (existingNonDeletedForms.length > 0 || existingNonDeletedRecords.length > 0);

    const forms = preventEmptyClobber ? existingNonDeletedForms : incomingForms;
    const records = preventEmptyClobber ? existingNonDeletedRecords : incomingRecords;
    const nowIso = data.updatedAt || new Date().toISOString();
    const snapshot: WorkspacePersistedData = {
      workspaceId: cleanWsId,
      forms,
      records,
      contacts:
        Array.isArray(data.contacts) && data.contacts.length > 0
          ? data.contacts.slice(0, 500)
          : preventEmptyClobber && existing
            ? existing.contacts
            : Array.isArray(data.contacts)
              ? data.contacts.slice(0, 500)
              : [],
      notes:
        Array.isArray(data.notes) && data.notes.length > 0
          ? data.notes.slice(0, 300)
          : preventEmptyClobber && existing
            ? existing.notes
            : Array.isArray(data.notes)
              ? data.notes.slice(0, 300)
              : [],
      settings: data.settings,
      updatedAt: nowIso,
    };
    this.workspaces.set(cleanWsId, snapshot);

    // Automatically mirror department logo & portal name updates from workspace settings back into the master registry
    if (data.settings) {
      const nextDeptName =
        typeof data.settings.departmentName === 'string' && data.settings.departmentName.trim()
          ? data.settings.departmentName.trim().slice(0, 160)
          : '';
      const nextLogo =
        typeof data.settings.logoDataUrl === 'string' && data.settings.logoDataUrl.length <= 220_000
          ? data.settings.logoDataUrl
          : undefined;

      if (cleanWsId === 'ws-university-central' && nextDeptName) {
        if (this.universityBranding && this.universityBranding.portalName !== nextDeptName) {
          this.universityBranding = {
            ...this.universityBranding,
            portalName: nextDeptName,
            updatedAt: nowIso,
          };
        }
      }

      for (const [deptId, dept] of this.departments.entries()) {
        if (dept.workspaceId !== cleanWsId) continue;
        const logoChanged = nextLogo !== undefined && dept.logoDataUrl !== nextLogo;
        const nameChanged = Boolean(nextDeptName) && dept.departmentName !== nextDeptName;
        if (logoChanged || nameChanged) {
          this.departments.set(deptId, {
            ...dept,
            ...(logoChanged ? { logoDataUrl: nextLogo } : {}),
            ...(nameChanged ? { departmentName: nextDeptName } : {}),
            updatedAt: nowIso,
          });
        }
      }
    }

    this.saveToDisk();
    return snapshot;
  }

  getWorkspaceSnapshot(workspaceId: string): WorkspacePersistedData | null {
    const cleanWsId = sanitizeText(workspaceId, 120, '');
    if (!cleanWsId) return null;
    const snap = this.workspaces.get(cleanWsId);
    if (!snap) return null;
    if (this.deletedFormIds.size === 0) return snap;
    return {
      ...snap,
      forms: snap.forms.filter((f) => !this.deletedFormIds.has(f.id)),
      records: snap.records.filter((r) => !this.deletedFormIds.has(r.formId)),
    };
  }
}



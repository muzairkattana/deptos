import crypto from 'crypto';
import fs from 'fs';
import type {
  DeptForm,
  FormRecord,
  StaffAccount,
  StaffActiveDevice,
  StaffAuditActionType,
  StaffAuditLogEntry,
  StaffDeviceTelemetry,
  StaffDeviceType,
  StaffSession,
} from '../types';
import {
  STAFF_ROLE_DEFINITIONS,
  canStaffAccessForm,
  createStaffAuditLogEntry,
  formatSessionDuration,
  isValidStaffRole,
  normalizeStaffUsername,
} from './staffRoles';
import {
  ATTENDANCE_AT_KEY,
  ATTENDANCE_METHOD_KEY,
  ATTENDANCE_STATUS_KEY,
  applyRecordAttendance,
  getRecordAttendance,
} from './attendanceEngine';
import {
  normalizeIpAddress,
  parseDeviceFromUserAgent,
  sanitizeBatteryCharging,
  sanitizeBatteryLevel,
  sanitizeTelemetryText,
} from './deviceTelemetry';

const VALID_AUDIT_ACTIONS = new Set<StaffAuditActionType>([
  'portal_open',
  'portal_close',
  'force_logout',
  'form_create',
  'form_edit',
  'form_status_change',
  'attendance_mark',
]);

export interface StaffWorkspaceBranding {
  universityName?: string;
  universityShortName?: string;
  departmentName?: string;
  refPrefix?: string;
  accentColor?: string;
  logoDataUrl?: string;
  universityLogoDataUrl?: string;
}

export interface StaffPendingAttendanceUpdate {
  recordId: string;
  formId: string;
  status: 'Present' | 'Absent';
  method: 'qr' | 'manual';
  checkedInAt?: string;
  updatedAt: string;
}

interface PersistedStaffStoreSnapshot {
  accounts: StaffAccount[];
  auditLogs: StaffAuditLogEntry[];
  forms: DeptForm[];
  minimalRecords: FormRecord[];
  branding: StaffWorkspaceBranding;
  pendingAttendanceUpdates: StaffPendingAttendanceUpdate[];
  pendingStaffForms: DeptForm[];
  activeSessions?: StaffSession[];
  activeDevices?: StaffActiveDevice[];
  revokedSessionIds?: string[];
}

function sanitizeDeviceType(value: unknown, fallback: StaffDeviceType): StaffDeviceType {
  if (value === 'mobile' || value === 'tablet' || value === 'desktop') return value;
  return fallback;
}

function buildDeviceTelemetryInput(
  raw: unknown,
  fallbackIp: string,
  userAgent?: string
): StaffDeviceTelemetry {
  const parsedUa = parseDeviceFromUserAgent(userAgent || '');
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const serverIp = normalizeIpAddress(fallbackIp);
  const clientIp = normalizeIpAddress(obj.ipAddress);
  const resolvedIp = serverIp !== 'Unknown' ? serverIp : clientIp;

  const sanitizeOptNum = (v: unknown, min: number, max: number): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return Math.round(n * 10) / 10;
  };
  const appMode =
    obj.appMode === 'PWA Installed' || obj.appMode === 'Web Browser' ? obj.appMode : undefined;

  return {
    deviceLabel: sanitizeTelemetryText(obj.deviceLabel, 80, parsedUa.deviceLabel),
    deviceType: sanitizeDeviceType(obj.deviceType, parsedUa.deviceType),
    osName: sanitizeTelemetryText(obj.osName, 60, parsedUa.osName),
    browserName: sanitizeTelemetryText(obj.browserName, 60, parsedUa.browserName),
    browserVersion: sanitizeTelemetryText(obj.browserVersion, 24, parsedUa.browserVersion || '') || undefined,
    ipAddress: resolvedIp,
    batteryLevel: sanitizeBatteryLevel(obj.batteryLevel),
    batteryCharging: sanitizeBatteryCharging(obj.batteryCharging),
    networkType: sanitizeTelemetryText(obj.networkType, 24) || undefined,
    networkDownlinkMbps: sanitizeOptNum(obj.networkDownlinkMbps, 0, 10000),
    networkRttMs: sanitizeOptNum(obj.networkRttMs, 0, 60000),
    onlineStatus: typeof obj.onlineStatus === 'boolean' ? obj.onlineStatus : undefined,
    screenResolution: sanitizeTelemetryText(obj.screenResolution, 32) || undefined,
    physicalScreen: sanitizeTelemetryText(obj.physicalScreen, 36) || undefined,
    orientation: sanitizeTelemetryText(obj.orientation, 16) || undefined,
    cpuCores: sanitizeOptNum(obj.cpuCores, 1, 256),
    deviceMemoryGb: sanitizeOptNum(obj.deviceMemoryGb, 0.25, 1024),
    touchPoints:
      typeof obj.touchPoints === 'number' && Number.isFinite(obj.touchPoints)
        ? Math.max(0, Math.min(32, Math.round(obj.touchPoints)))
        : undefined,
    appMode,
    timezone: sanitizeTelemetryText(obj.timezone, 64) || undefined,
    language: sanitizeTelemetryText(obj.language, 24) || undefined,
    platform: sanitizeTelemetryText(obj.platform, 48) || undefined,
    userAgent: sanitizeTelemetryText(obj.userAgent || userAgent, 240) || undefined,
  };
}

function verifySaltedPasscodeHashNode(
  passcode: string,
  salt: string,
  expectedHash: string
): boolean {
  const clean = passcode.trim();
  if (!clean || !salt || !expectedHash) return false;
  let candidate = '';
  if (expectedHash.startsWith('pbkdf2_v2:')) {
    const derived = crypto
      .pbkdf2Sync(clean, `deptos-staff-v2:${salt}`, 120_000, 32, 'sha256')
      .toString('hex');
    candidate = `pbkdf2_v2:${derived}`;
  } else {
    const round1 = crypto
      .createHash('sha256')
      .update(`deptos-staff-v1:${salt}:${clean}`, 'utf8')
      .digest('hex');
    candidate = crypto
      .createHash('sha256')
      .update(`${salt}:${round1}`, 'utf8')
      .digest('hex');
  }
  return timingSafeHexMatch(candidate, expectedHash);
}

function timingSafeHexMatch(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function sanitizeMinimalRecordInput(raw: unknown): FormRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 120) : '';
  const formId = typeof obj.formId === 'string' ? obj.formId.trim().slice(0, 120) : '';
  if (!id || !formId) return null;
  const rawData =
    obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : {};
  // Strictly whitelist ONLY the 4 approved identity fields + attendance keys (zero email/phone/payment)
  const safeData: Record<string, string> = {
    fullName: typeof rawData.fullName === 'string' ? rawData.fullName.slice(0, 140) : '',
    regNo: typeof rawData.regNo === 'string' ? rawData.regNo.slice(0, 80) : '',
    semester: typeof rawData.semester === 'string' ? rawData.semester.slice(0, 60) : '',
    department: typeof rawData.department === 'string' ? rawData.department.slice(0, 140) : '',
    [ATTENDANCE_STATUS_KEY]:
      rawData[ATTENDANCE_STATUS_KEY] === 'Present' ? 'Present' : 'Absent',
  };
  if (typeof rawData[ATTENDANCE_AT_KEY] === 'string' && rawData[ATTENDANCE_AT_KEY]) {
    safeData[ATTENDANCE_AT_KEY] = String(rawData[ATTENDANCE_AT_KEY]).slice(0, 64);
  }
  if (rawData[ATTENDANCE_METHOD_KEY] === 'qr' || rawData[ATTENDANCE_METHOD_KEY] === 'manual') {
    safeData[ATTENDANCE_METHOD_KEY] = rawData[ATTENDANCE_METHOD_KEY];
  }
  return {
    id,
    formId,
    submittedAt:
      typeof obj.submittedAt === 'string' ? obj.submittedAt.slice(0, 64) : new Date().toISOString(),
    status:
      obj.status === 'Verified' || obj.status === 'Flagged' ? obj.status : 'Pending',
    syncState: 'Synced',
    verificationCode:
      typeof obj.verificationCode === 'string' ? obj.verificationCode.slice(0, 80) : undefined,
    data: safeData,
  };
}

export class StaffServerStore {
  private accountsById = new Map<string, StaffAccount>();
  private sessionsByToken = new Map<string, StaffSession>();
  private tokenBySessionId = new Map<string, string>();
  private activeDevicesBySessionId = new Map<string, StaffActiveDevice>();
  private revokedSessionIds = new Set<string>();
  private auditLogs: StaffAuditLogEntry[] = [];
  private formsById = new Map<string, DeptForm>();
  private minimalRecordsById = new Map<string, FormRecord>();
  private branding: StaffWorkspaceBranding = {};
  private pendingAttendanceByRecordId = new Map<string, StaffPendingAttendanceUpdate>();
  private pendingFormsById = new Map<string, DeptForm>();
  private readonly maxLogs = 500;
  private readonly storagePath?: string;

  constructor(storagePath?: string) {
    this.storagePath = storagePath;
    if (storagePath) {
      this.loadFromDisk();
    }
  }

  private loadFromDisk(): void {
    if (!this.storagePath) return;
    try {
      if (!fs.existsSync(this.storagePath)) return;
      const raw = fs.readFileSync(this.storagePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedStaffStoreSnapshot>;
      if (Array.isArray(parsed.accounts)) {
        this.syncAccounts(parsed.accounts, true);
      }
      if (Array.isArray(parsed.auditLogs)) {
        this.auditLogs = parsed.auditLogs.slice(0, this.maxLogs);
      }
      if (Array.isArray(parsed.forms)) {
        for (const form of parsed.forms) {
          if (form && typeof form.id === 'string') {
            this.formsById.set(form.id, form);
          }
        }
      }
      if (Array.isArray(parsed.minimalRecords)) {
        for (const rec of parsed.minimalRecords) {
          const clean = sanitizeMinimalRecordInput(rec);
          if (clean) this.minimalRecordsById.set(clean.id, clean);
        }
      }
      if (parsed.branding && typeof parsed.branding === 'object') {
        this.branding = parsed.branding;
      }
      if (Array.isArray(parsed.pendingAttendanceUpdates)) {
        for (const u of parsed.pendingAttendanceUpdates) {
          if (u?.recordId) this.pendingAttendanceByRecordId.set(u.recordId, u);
        }
      }
      if (Array.isArray(parsed.pendingStaffForms)) {
        for (const f of parsed.pendingStaffForms) {
          if (f?.id) this.pendingFormsById.set(f.id, f);
        }
      }
      if (Array.isArray(parsed.revokedSessionIds)) {
        for (const sid of parsed.revokedSessionIds.slice(0, 200)) {
          if (typeof sid === 'string' && sid) this.revokedSessionIds.add(sid);
        }
      }
      if (Array.isArray(parsed.activeSessions)) {
        for (const sess of parsed.activeSessions.slice(0, 200)) {
          if (sess?.token && sess?.staffId && this.accountsById.get(sess.staffId)?.active) {
            this.sessionsByToken.set(sess.token, sess);
            if (sess.sessionId) {
              this.tokenBySessionId.set(sess.sessionId, sess.token);
            }
          }
        }
      }
      if (Array.isArray(parsed.activeDevices)) {
        for (const dev of parsed.activeDevices.slice(0, 200)) {
          if (dev?.sessionId && !this.revokedSessionIds.has(dev.sessionId)) {
            this.activeDevicesBySessionId.set(dev.sessionId, dev);
          }
        }
      }
    } catch {
      // Ignore corrupt/unreadable cache file; fresh store starts cleanly
    }
  }

  private saveToDisk(): void {
    if (!this.storagePath) return;
    try {
      const payload: PersistedStaffStoreSnapshot = {
        accounts: Array.from(this.accountsById.values()),
        auditLogs: this.auditLogs.slice(0, this.maxLogs),
        forms: Array.from(this.formsById.values()),
        minimalRecords: Array.from(this.minimalRecordsById.values()),
        branding: this.branding,
        pendingAttendanceUpdates: Array.from(this.pendingAttendanceByRecordId.values()),
        pendingStaffForms: Array.from(this.pendingFormsById.values()),
        activeSessions: Array.from(this.sessionsByToken.values()).slice(0, 200),
        activeDevices: Array.from(this.activeDevicesBySessionId.values()).slice(0, 200),
        revokedSessionIds: Array.from(this.revokedSessionIds).slice(-200),
      };
      const tmpPath = `${this.storagePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpPath, this.storagePath);
    } catch {
      // Non-fatal in read-only environments
    }
  }

  syncAccounts(rawAccounts: unknown[], skipDiskWrite = false): number {
    const nextMap = new Map<string, StaffAccount>();
    for (const item of rawAccounts) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 80) : '';
      const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 100) : '';
      const username =
        typeof obj.username === 'string' ? normalizeStaffUsername(obj.username) : '';
      const passcodeHash =
        typeof obj.passcodeHash === 'string' ? obj.passcodeHash.trim().slice(0, 128) : '';
      const passcodeSalt =
        typeof obj.passcodeSalt === 'string' ? obj.passcodeSalt.trim().slice(0, 128) : '';
      if (!id || !name || !username || !isValidStaffRole(obj.role) || !passcodeHash || !passcodeSalt) {
        continue;
      }
      const assignedFormIds = Array.isArray(obj.assignedFormIds)
        ? obj.assignedFormIds
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim().slice(0, 120))
            .slice(0, 50)
        : [];
      nextMap.set(id, {
        id,
        name,
        username,
        role: obj.role,
        passcodeHash,
        passcodeSalt,
        assignedFormIds,
        active: obj.active !== false,
        createdAt:
          typeof obj.createdAt === 'string' && obj.createdAt
            ? obj.createdAt.slice(0, 40)
            : new Date().toISOString(),
        lastLoginAt:
          typeof obj.lastLoginAt === 'string' && obj.lastLoginAt
            ? obj.lastLoginAt.slice(0, 40)
            : undefined,
      });
    }

    this.accountsById = nextMap;

    // Immediately revoke active sessions & devices whose accounts were disabled or deleted
    for (const [token, session] of this.sessionsByToken.entries()) {
      const acct = this.accountsById.get(session.staffId);
      if (!acct || !acct.active || acct.role !== session.role) {
        this.sessionsByToken.delete(token);
        if (session.sessionId) {
          this.tokenBySessionId.delete(session.sessionId);
          this.activeDevicesBySessionId.delete(session.sessionId);
          this.revokedSessionIds.add(session.sessionId);
        }
      }
    }
    for (const [sid, dev] of this.activeDevicesBySessionId.entries()) {
      const acct = this.accountsById.get(dev.staffId);
      if (!acct || !acct.active || acct.role !== dev.staffRole) {
        this.activeDevicesBySessionId.delete(sid);
        this.revokedSessionIds.add(sid);
      }
    }

    if (!skipDiskWrite) {
      this.saveToDisk();
    }
    return this.accountsById.size;
  }

  syncWorkspaceSnapshot(payload: {
    forms?: unknown[];
    minimalRecords?: unknown[];
    branding?: StaffWorkspaceBranding;
  }): { forms: number; records: number } {
    if (Array.isArray(payload.forms)) {
      const nextForms = new Map<string, DeptForm>();
      for (const f of payload.forms.slice(0, 120)) {
        if (!f || typeof f !== 'object') continue;
        const form = f as DeptForm;
        if (typeof form.id === 'string' && form.id.trim()) {
          nextForms.set(form.id.trim(), form);
        }
      }
      // Keep any pending staff-created forms that haven't been consumed by Admin yet
      for (const [fid, pendingForm] of this.pendingFormsById.entries()) {
        if (!nextForms.has(fid)) {
          nextForms.set(fid, pendingForm);
        }
      }
      this.formsById = nextForms;
    }

    if (Array.isArray(payload.minimalRecords)) {
      const nextRecords = new Map<string, FormRecord>();
      for (const rawRec of payload.minimalRecords.slice(0, 2000)) {
        const clean = sanitizeMinimalRecordInput(rawRec);
        if (!clean) continue;
        // Overlay any pending staff attendance update if it hasn't been synced to Admin yet
        const pendingAtt = this.pendingAttendanceByRecordId.get(clean.id);
        if (pendingAtt) {
          nextRecords.set(
            clean.id,
            applyRecordAttendance(
              clean,
              pendingAtt.status,
              pendingAtt.method,
              pendingAtt.checkedInAt || pendingAtt.updatedAt
            )
          );
        } else {
          nextRecords.set(clean.id, clean);
        }
      }
      this.minimalRecordsById = nextRecords;
    }

    if (payload.branding && typeof payload.branding === 'object') {
      this.branding = {
        universityName:
          typeof payload.branding.universityName === 'string'
            ? payload.branding.universityName.slice(0, 160)
            : undefined,
        universityShortName:
          typeof payload.branding.universityShortName === 'string'
            ? payload.branding.universityShortName.slice(0, 40)
            : undefined,
        departmentName:
          typeof payload.branding.departmentName === 'string'
            ? payload.branding.departmentName.slice(0, 160)
            : undefined,
        refPrefix:
          typeof payload.branding.refPrefix === 'string'
            ? payload.branding.refPrefix.slice(0, 24)
            : undefined,
        accentColor:
          typeof payload.branding.accentColor === 'string'
            ? payload.branding.accentColor.slice(0, 32)
            : undefined,
        logoDataUrl:
          typeof payload.branding.logoDataUrl === 'string' &&
          payload.branding.logoDataUrl.length <= 220_000
            ? payload.branding.logoDataUrl
            : undefined,
        universityLogoDataUrl:
          typeof payload.branding.universityLogoDataUrl === 'string' &&
          payload.branding.universityLogoDataUrl.length <= 220_000
            ? payload.branding.universityLogoDataUrl
            : undefined,
      };
    }

    this.saveToDisk();
    return { forms: this.formsById.size, records: this.minimalRecordsById.size };
  }

  getWorkspaceForSession(token: string): {
    forms: DeptForm[];
    records: FormRecord[];
    branding: StaffWorkspaceBranding;
  } | null {
    const session = this.verifySession(token);
    if (!session) return null;
    const roleDef = STAFF_ROLE_DEFINITIONS[session.role];
    const scopedForms = Array.from(this.formsById.values()).filter((f) =>
      canStaffAccessForm(session.assignedFormIds, f.id)
    );
    // Strict server-side privacy boundary: Form Creator NEVER receives participant records
    const scopedRecords = roleDef.canTakeAttendance
      ? Array.from(this.minimalRecordsById.values()).filter((r) =>
          canStaffAccessForm(session.assignedFormIds, r.formId)
        )
      : [];
    return {
      forms: scopedForms,
      records: scopedRecords,
      branding: this.branding,
    };
  }

  recordAttendanceForSession(
    token: string,
    payload: {
      recordId?: unknown;
      formId?: unknown;
      status?: unknown;
      method?: unknown;
      checkedInAt?: unknown;
    }
  ): StaffPendingAttendanceUpdate | null {
    const session = this.verifySession(token);
    if (!session) return null;
    const roleDef = STAFF_ROLE_DEFINITIONS[session.role];
    if (!roleDef.canTakeAttendance) return null;

    const recordId = typeof payload.recordId === 'string' ? payload.recordId.trim().slice(0, 120) : '';
    const formId = typeof payload.formId === 'string' ? payload.formId.trim().slice(0, 120) : '';
    if (!recordId || !formId || !canStaffAccessForm(session.assignedFormIds, formId)) {
      return null;
    }
    const status: 'Present' | 'Absent' = payload.status === 'Present' ? 'Present' : 'Absent';
    const method: 'qr' | 'manual' = payload.method === 'qr' ? 'qr' : 'manual';
    const checkedInAt =
      status === 'Present'
        ? typeof payload.checkedInAt === 'string' && payload.checkedInAt
          ? payload.checkedInAt.slice(0, 64)
          : new Date().toISOString()
        : undefined;

    const update: StaffPendingAttendanceUpdate = {
      recordId,
      formId,
      status,
      method,
      checkedInAt,
      updatedAt: new Date().toISOString(),
    };
    this.pendingAttendanceByRecordId.set(recordId, update);

    const existing = this.minimalRecordsById.get(recordId);
    if (existing) {
      this.minimalRecordsById.set(
        recordId,
        applyRecordAttendance(existing, status, method, checkedInAt || update.updatedAt)
      );
    }
    this.saveToDisk();
    return update;
  }

  upsertFormForSession(token: string, rawForm: unknown): DeptForm | null {
    const session = this.verifySession(token);
    if (!session) return null;
    const roleDef = STAFF_ROLE_DEFINITIONS[session.role];
    if (!roleDef.canManageForms) return null;
    if (!rawForm || typeof rawForm !== 'object') return null;

    const form = rawForm as DeptForm;
    if (typeof form.id !== 'string' || !form.id.trim()) return null;
    const cleanId = form.id.trim().slice(0, 120);
    // Allow creating a brand-new form OR editing an assigned form
    const isExisting = this.formsById.has(cleanId);
    if (isExisting && !canStaffAccessForm(session.assignedFormIds, cleanId)) {
      return null;
    }
    const safeForm: DeptForm = {
      ...form,
      id: cleanId,
      title: typeof form.title === 'string' ? form.title.slice(0, 200) : 'Untitled Form',
    };
    this.formsById.set(cleanId, safeForm);
    this.pendingFormsById.set(cleanId, safeForm);
    this.saveToDisk();
    return safeForm;
  }

  consumePendingUpdates(): {
    attendanceUpdates: StaffPendingAttendanceUpdate[];
    staffForms: DeptForm[];
  } {
    const attendanceUpdates = Array.from(this.pendingAttendanceByRecordId.values());
    const staffForms = Array.from(this.pendingFormsById.values());
    if (attendanceUpdates.length > 0 || staffForms.length > 0) {
      this.pendingAttendanceByRecordId.clear();
      this.pendingFormsById.clear();
      this.saveToDisk();
    }
    return { attendanceUpdates, staffForms };
  }

  login(
    rawUsername: string,
    rawPasscode: string,
    deviceContext?: {
      deviceInfo?: unknown;
      clientIp?: string;
      userAgent?: string;
      sessionId?: string;
    }
  ):
    | { ok: true; session: StaffSession; device: StaffActiveDevice; auditEntry: StaffAuditLogEntry }
    | { ok: false; status: number; error: string } {
    const username = normalizeStaffUsername(rawUsername);
    const passcode = rawPasscode.trim();
    if (!username || !passcode) {
      return { ok: false, status: 400, error: 'Username and passcode are required.' };
    }

    const matched = Array.from(this.accountsById.values()).find(
      (a) => a.username === username
    );
    if (!matched) {
      return { ok: false, status: 401, error: 'Invalid staff username or passcode.' };
    }
    if (!matched.active) {
      return {
        ok: false,
        status: 403,
        error: 'This staff account has been paused by the Department Admin.',
      };
    }

    if (!verifySaltedPasscodeHashNode(passcode, matched.passcodeSalt, matched.passcodeHash)) {
      return { ok: false, status: 401, error: 'Invalid staff username or passcode.' };
    }

    const nowIso = new Date().toISOString();
    matched.lastLoginAt = nowIso;
    const roleDef = STAFF_ROLE_DEFINITIONS[matched.role];
    const token = crypto.randomBytes(32).toString('hex');
    const requestedSid =
      typeof deviceContext?.sessionId === 'string' &&
      /^[a-zA-Z0-9_-]{8,64}$/.test(deviceContext.sessionId.trim())
        ? deviceContext.sessionId.trim()
        : '';
    const sessionId = requestedSid || `sess_${crypto.randomBytes(10).toString('hex')}`;

    const session: StaffSession = {
      token,
      sessionId,
      staffId: matched.id,
      name: matched.name,
      username: matched.username,
      role: matched.role,
      assignedFormIds: [...matched.assignedFormIds],
      openedAt: nowIso,
      portalName: roleDef.portalName,
    };
    this.sessionsByToken.set(token, session);
    this.tokenBySessionId.set(sessionId, token);
    this.revokedSessionIds.delete(sessionId);

    const telemetry = buildDeviceTelemetryInput(
      deviceContext?.deviceInfo,
      deviceContext?.clientIp || 'Unknown',
      deviceContext?.userAgent
    );
    const device: StaffActiveDevice = {
      ...telemetry,
      sessionId,
      staffId: matched.id,
      staffName: matched.name,
      staffUsername: matched.username,
      staffRole: matched.role,
      portalName: roleDef.portalName,
      signedInAt: nowIso,
      lastSeenAt: nowIso,
      status: 'online',
      source: 'server',
    };
    this.activeDevicesBySessionId.set(sessionId, device);

    const auditEntry = createStaffAuditLogEntry({
      actorId: matched.id,
      actorName: matched.name,
      actorUsername: matched.username,
      actorRole: matched.role,
      portal: roleDef.portalName,
      action: 'portal_open',
      summary: `Opened ${roleDef.portalName} on ${device.deviceLabel} (${device.osName} · ${device.browserName})`,
      meta: {
        device: device.deviceLabel,
        ip: device.ipAddress,
        sessionId,
      },
      timestamp: nowIso,
    });
    this.pushAuditLog(auditEntry);
    this.saveToDisk();

    return { ok: true, session, device, auditEntry };
  }

  verifySession(token: string): StaffSession | null {
    if (!token || typeof token !== 'string') return null;
    const trimmed = token.trim();
    const session = this.sessionsByToken.get(trimmed);
    if (!session) return null;
    if (session.sessionId && this.revokedSessionIds.has(session.sessionId)) {
      this.sessionsByToken.delete(trimmed);
      this.tokenBySessionId.delete(session.sessionId);
      this.activeDevicesBySessionId.delete(session.sessionId);
      return null;
    }
    const account = this.accountsById.get(session.staffId);
    if (!account || !account.active) {
      this.sessionsByToken.delete(trimmed);
      if (session.sessionId) {
        this.tokenBySessionId.delete(session.sessionId);
        this.activeDevicesBySessionId.delete(session.sessionId);
      }
      return null;
    }
    return session;
  }

  heartbeat(
    token: string,
    devicePatch?: unknown,
    clientIp?: string,
    userAgent?: string
  ): { ok: true; device: StaffActiveDevice } | { ok: false; revoked: boolean } {
    const session = this.verifySession(token);
    if (!session) {
      return { ok: false, revoked: true };
    }
    const sessionId = session.sessionId || `sess_${token.slice(0, 16)}`;
    const existing = this.activeDevicesBySessionId.get(sessionId);
    const nowIso = new Date().toISOString();
    const patch = buildDeviceTelemetryInput(devicePatch, clientIp || existing?.ipAddress || 'Unknown', userAgent);

    const updated: StaffActiveDevice = {
      ...(existing || {
        ...patch,
        sessionId,
        staffId: session.staffId,
        staffName: session.name,
        staffUsername: session.username,
        staffRole: session.role,
        portalName: session.portalName,
        signedInAt: session.openedAt,
      }),
      deviceLabel: patch.deviceLabel || existing?.deviceLabel || 'Device',
      deviceType: patch.deviceType || existing?.deviceType || 'desktop',
      osName: patch.osName || existing?.osName || 'Unknown OS',
      browserName: patch.browserName || existing?.browserName || 'Browser',
      browserVersion: patch.browserVersion || existing?.browserVersion,
      ipAddress:
        patch.ipAddress && patch.ipAddress !== 'Unknown'
          ? patch.ipAddress
          : existing?.ipAddress || 'Unknown',
      batteryLevel:
        patch.batteryLevel !== null ? patch.batteryLevel : existing?.batteryLevel ?? null,
      batteryCharging:
        patch.batteryCharging !== null ? patch.batteryCharging : existing?.batteryCharging ?? null,
      networkType: patch.networkType || existing?.networkType,
      networkDownlinkMbps:
        patch.networkDownlinkMbps !== null && patch.networkDownlinkMbps !== undefined
          ? patch.networkDownlinkMbps
          : existing?.networkDownlinkMbps ?? null,
      networkRttMs:
        patch.networkRttMs !== null && patch.networkRttMs !== undefined
          ? patch.networkRttMs
          : existing?.networkRttMs ?? null,
      onlineStatus:
        typeof patch.onlineStatus === 'boolean' ? patch.onlineStatus : existing?.onlineStatus,
      screenResolution: patch.screenResolution || existing?.screenResolution,
      physicalScreen: patch.physicalScreen || existing?.physicalScreen,
      orientation: patch.orientation || existing?.orientation,
      cpuCores:
        patch.cpuCores !== null && patch.cpuCores !== undefined
          ? patch.cpuCores
          : existing?.cpuCores ?? null,
      deviceMemoryGb:
        patch.deviceMemoryGb !== null && patch.deviceMemoryGb !== undefined
          ? patch.deviceMemoryGb
          : existing?.deviceMemoryGb ?? null,
      touchPoints:
        typeof patch.touchPoints === 'number' ? patch.touchPoints : existing?.touchPoints,
      appMode: patch.appMode || existing?.appMode,
      timezone: patch.timezone || existing?.timezone,
      language: patch.language || existing?.language,
      platform: patch.platform || existing?.platform,
      userAgent: patch.userAgent || existing?.userAgent,
      lastSeenAt: nowIso,
      status: 'online',
      source: 'server',
    };

    this.activeDevicesBySessionId.set(sessionId, updated);
    this.saveToDisk();
    return { ok: true, device: updated };
  }

  listActiveDevices(staffId?: string): StaffActiveDevice[] {
    const nowMs = Date.now();
    const staleMs = 20 * 60 * 1000;
    const list: StaffActiveDevice[] = [];
    for (const [sid, dev] of this.activeDevicesBySessionId.entries()) {
      if (this.revokedSessionIds.has(sid)) {
        this.activeDevicesBySessionId.delete(sid);
        continue;
      }
      const lastSeenMs = new Date(dev.lastSeenAt || dev.signedInAt || 0).getTime();
      if (Number.isFinite(lastSeenMs) && nowMs - lastSeenMs > staleMs) {
        continue;
      }
      if (staffId && dev.staffId !== staffId) continue;
      list.push(dev);
    }
    return list.sort(
      (a, b) =>
        new Date(b.lastSeenAt || b.signedInAt).getTime() -
        new Date(a.lastSeenAt || a.signedInAt).getTime()
    );
  }

  revokeDeviceSession(
    sessionId: string,
    adminName = 'Department Admin'
  ): { revoked: boolean; device?: StaffActiveDevice; auditEntry?: StaffAuditLogEntry } {
    const cleanId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!cleanId) return { revoked: false };

    const device = this.activeDevicesBySessionId.get(cleanId);
    const token = this.tokenBySessionId.get(cleanId);
    if (token) {
      this.sessionsByToken.delete(token);
      this.tokenBySessionId.delete(cleanId);
    }
    for (const [tok, sess] of this.sessionsByToken.entries()) {
      if (sess.sessionId === cleanId) {
        this.sessionsByToken.delete(tok);
      }
    }
    this.activeDevicesBySessionId.delete(cleanId);
    this.revokedSessionIds.add(cleanId);

    let auditEntry: StaffAuditLogEntry | undefined;
    if (device) {
      auditEntry = createStaffAuditLogEntry({
        actorId: 'admin',
        actorName: sanitizeTelemetryText(adminName, 80, 'Department Admin'),
        actorUsername: 'admin',
        actorRole: 'admin',
        portal: device.portalName,
        action: 'force_logout',
        summary: `Remotely signed out ${device.staffName} (@${device.staffUsername}) from ${device.deviceLabel} (${device.ipAddress})`,
        targetId: device.sessionId,
        targetName: device.staffName,
        meta: {
          staffUsername: device.staffUsername,
          device: device.deviceLabel,
          ip: device.ipAddress,
        },
      });
      this.pushAuditLog(auditEntry);
    }
    this.saveToDisk();
    return { revoked: Boolean(device || token), device, auditEntry };
  }

  revokeAllDevicesForStaff(
    staffId: string,
    adminName = 'Department Admin'
  ): { revokedCount: number; auditEntry?: StaffAuditLogEntry } {
    const cleanStaffId = typeof staffId === 'string' ? staffId.trim() : '';
    if (!cleanStaffId) return { revokedCount: 0 };

    const account = this.accountsById.get(cleanStaffId);
    const matchedDevices: StaffActiveDevice[] = [];

    for (const [sid, dev] of this.activeDevicesBySessionId.entries()) {
      if (dev.staffId === cleanStaffId || (account && dev.staffUsername === account.username)) {
        matchedDevices.push(dev);
        this.activeDevicesBySessionId.delete(sid);
        this.revokedSessionIds.add(sid);
        const tok = this.tokenBySessionId.get(sid);
        if (tok) {
          this.sessionsByToken.delete(tok);
          this.tokenBySessionId.delete(sid);
        }
      }
    }

    for (const [tok, sess] of this.sessionsByToken.entries()) {
      if (sess.staffId === cleanStaffId || (account && sess.username === account.username)) {
        this.sessionsByToken.delete(tok);
        if (sess.sessionId) {
          this.tokenBySessionId.delete(sess.sessionId);
          this.revokedSessionIds.add(sess.sessionId);
        }
      }
    }

    let auditEntry: StaffAuditLogEntry | undefined;
    if (matchedDevices.length > 0 || account) {
      const targetName = account?.name || matchedDevices[0]?.staffName || cleanStaffId;
      const targetUsername = account?.username || matchedDevices[0]?.staffUsername || '';
      auditEntry = createStaffAuditLogEntry({
        actorId: 'admin',
        actorName: sanitizeTelemetryText(adminName, 80, 'Department Admin'),
        actorUsername: 'admin',
        actorRole: 'admin',
        portal: 'Staff Access Manager',
        action: 'force_logout',
        summary: `Remotely signed out all devices (${matchedDevices.length}) for ${targetName}${
          targetUsername ? ` (@${targetUsername})` : ''
        }`,
        targetId: cleanStaffId,
        targetName,
        meta: {
          revokedCount: String(matchedDevices.length),
          ...(targetUsername ? { staffUsername: targetUsername } : {}),
        },
      });
      this.pushAuditLog(auditEntry);
    }

    this.saveToDisk();
    return { revokedCount: matchedDevices.length, auditEntry };
  }

  logout(token: string, reason?: string): StaffAuditLogEntry | null {
    if (!token || typeof token !== 'string') return null;
    const trimmed = token.trim();
    const session = this.sessionsByToken.get(trimmed);
    if (!session) return null;
    this.sessionsByToken.delete(trimmed);
    if (session.sessionId) {
      this.tokenBySessionId.delete(session.sessionId);
      this.activeDevicesBySessionId.delete(session.sessionId);
    }

    const closedAt = new Date().toISOString();
    const duration = formatSessionDuration(session.openedAt, closedAt);
    const suffix = reason === 'tab_close' ? ' (browser closed)' : '';
    const auditEntry = createStaffAuditLogEntry({
      actorId: session.staffId,
      actorName: session.name,
      actorUsername: session.username,
      actorRole: session.role,
      portal: session.portalName,
      action: 'portal_close',
      summary: `Closed ${session.portalName}${suffix} · Active for ${duration}`,
      meta: { duration },
      timestamp: closedAt,
    });
    this.pushAuditLog(auditEntry);
    this.saveToDisk();
    return auditEntry;
  }

  recordActivityForSession(
    token: string,
    payload: {
      id?: unknown;
      action: unknown;
      summary: unknown;
      targetId?: unknown;
      targetName?: unknown;
      meta?: unknown;
    }
  ): StaffAuditLogEntry | null {
    const session = this.verifySession(token);
    if (!session) return null;
    if (
      typeof payload.action !== 'string' ||
      !VALID_AUDIT_ACTIONS.has(payload.action as StaffAuditActionType)
    ) {
      return null;
    }
    const summary =
      typeof payload.summary === 'string' ? payload.summary.trim().slice(0, 260) : '';
    if (!summary) return null;

    const cleanMeta: Record<string, string> = {};
    if (payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)) {
      for (const [k, v] of Object.entries(payload.meta as Record<string, unknown>).slice(0, 10)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          cleanMeta[k.slice(0, 40)] = String(v).slice(0, 120);
        }
      }
    }

    const entry = createStaffAuditLogEntry({
      actorId: session.staffId,
      actorName: session.name,
      actorUsername: session.username,
      actorRole: session.role,
      portal: session.portalName,
      action: payload.action as StaffAuditActionType,
      summary,
      targetId:
        typeof payload.targetId === 'string' ? payload.targetId.trim().slice(0, 120) : undefined,
      targetName:
        typeof payload.targetName === 'string'
          ? payload.targetName.trim().slice(0, 140)
          : undefined,
      meta: Object.keys(cleanMeta).length > 0 ? cleanMeta : undefined,
    });
    if (typeof payload.id === 'string' && /^[a-zA-Z0-9_-]{6,80}$/.test(payload.id.trim())) {
      entry.id = payload.id.trim();
    }
    this.pushAuditLog(entry);
    this.saveToDisk();
    return entry;
  }

  getAuditLogs(limit = 250): StaffAuditLogEntry[] {
    const safeLimit = Math.min(Math.max(Number(limit) || 250, 1), this.maxLogs);
    return this.auditLogs.slice(0, safeLimit);
  }

  clearAuditLogs(): void {
    this.auditLogs = [];
    this.saveToDisk();
  }

  private pushAuditLog(entry: StaffAuditLogEntry): void {
    this.auditLogs = [entry, ...this.auditLogs.filter((e) => e.id !== entry.id)].slice(
      0,
      this.maxLogs
    );
  }
}

export function extractBearerToken(authHeader: string | undefined): string {
  if (!authHeader || typeof authHeader !== 'string') return '';
  const match = authHeader.trim().match(/^Bearer\s+([a-zA-Z0-9._-]+)$/);
  return match ? match[1] : '';
}

export function getMinimalAttendanceSnapshotCount(records: FormRecord[]): number {
  return records.filter((r) => getRecordAttendance(r).status === 'Present').length;
}

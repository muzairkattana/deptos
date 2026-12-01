import crypto from 'crypto';
import type {
  StaffAccount,
  StaffAuditActionType,
  StaffAuditLogEntry,
  StaffRoleId,
  StaffSession,
} from '../types';
import {
  STAFF_ROLE_DEFINITIONS,
  createStaffAuditLogEntry,
  formatSessionDuration,
  isValidStaffRole,
  normalizeStaffUsername,
} from './staffRoles';

const VALID_AUDIT_ACTIONS = new Set<StaffAuditActionType>([
  'portal_open',
  'portal_close',
  'form_create',
  'form_edit',
  'form_status_change',
  'attendance_mark',
]);

function computeSaltedPasscodeHashNode(passcode: string, salt: string): string {
  const clean = passcode.trim();
  const round1 = crypto
    .createHash('sha256')
    .update(`deptos-staff-v1:${salt}:${clean}`, 'utf8')
    .digest('hex');
  return crypto
    .createHash('sha256')
    .update(`${salt}:${round1}`, 'utf8')
    .digest('hex');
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

export class StaffServerStore {
  private accountsById = new Map<string, StaffAccount>();
  private sessionsByToken = new Map<string, StaffSession>();
  private auditLogs: StaffAuditLogEntry[] = [];
  private readonly maxLogs = 500;

  syncAccounts(rawAccounts: unknown[]): number {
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

    // Immediately revoke active sessions whose accounts were disabled or deleted
    for (const [token, session] of this.sessionsByToken.entries()) {
      const acct = this.accountsById.get(session.staffId);
      if (!acct || !acct.active || acct.role !== session.role) {
        this.sessionsByToken.delete(token);
      }
    }

    return this.accountsById.size;
  }

  login(
    rawUsername: string,
    rawPasscode: string
  ):
    | { ok: true; session: StaffSession; auditEntry: StaffAuditLogEntry }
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

    const candidateHash = computeSaltedPasscodeHashNode(passcode, matched.passcodeSalt);
    if (!timingSafeHexMatch(candidateHash, matched.passcodeHash)) {
      return { ok: false, status: 401, error: 'Invalid staff username or passcode.' };
    }

    const nowIso = new Date().toISOString();
    matched.lastLoginAt = nowIso;
    const roleDef = STAFF_ROLE_DEFINITIONS[matched.role];
    const token = crypto.randomBytes(32).toString('hex');
    const session: StaffSession = {
      token,
      staffId: matched.id,
      name: matched.name,
      username: matched.username,
      role: matched.role,
      assignedFormIds: [...matched.assignedFormIds],
      openedAt: nowIso,
      portalName: roleDef.portalName,
    };
    this.sessionsByToken.set(token, session);

    const auditEntry = createStaffAuditLogEntry({
      actorId: matched.id,
      actorName: matched.name,
      actorUsername: matched.username,
      actorRole: matched.role,
      portal: roleDef.portalName,
      action: 'portal_open',
      summary: `Opened ${roleDef.portalName}`,
      timestamp: nowIso,
    });
    this.pushAuditLog(auditEntry);

    return { ok: true, session, auditEntry };
  }

  verifySession(token: string): StaffSession | null {
    if (!token || typeof token !== 'string') return null;
    const session = this.sessionsByToken.get(token.trim());
    if (!session) return null;
    const account = this.accountsById.get(session.staffId);
    if (!account || !account.active) {
      this.sessionsByToken.delete(token.trim());
      return null;
    }
    return session;
  }

  logout(token: string, reason?: string): StaffAuditLogEntry | null {
    if (!token || typeof token !== 'string') return null;
    const trimmed = token.trim();
    const session = this.sessionsByToken.get(trimmed);
    if (!session) return null;
    this.sessionsByToken.delete(trimmed);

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
    return entry;
  }

  pushAuditLog(entry: StaffAuditLogEntry): void {
    if (!entry?.id) return;
    if (this.auditLogs.some((existing) => existing.id === entry.id)) return;
    this.auditLogs.unshift(entry);
    if (this.auditLogs.length > this.maxLogs) {
      this.auditLogs.length = this.maxLogs;
    }
  }

  getAuditLogs(limit = 250): StaffAuditLogEntry[] {
    const safeLimit = Math.max(1, Math.min(this.maxLogs, Number(limit) || 250));
    return this.auditLogs.slice(0, safeLimit);
  }

  clearAuditLogs(): void {
    this.auditLogs = [];
  }

  getAccountCount(): number {
    return this.accountsById.size;
  }
}

export function extractBearerToken(authHeader: unknown): string {
  if (typeof authHeader !== 'string') return '';
  const match = authHeader.match(/^Bearer\s+([a-zA-Z0-9._-]+)$/i);
  return match ? match[1] : '';
}

export type StaffRoleExport = StaffRoleId;

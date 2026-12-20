import type {
  DeptForm,
  FormRecord,
  StaffAccount,
  StaffAuditActionType,
  StaffAuditLogEntry,
  StaffRoleId,
  TabId,
} from '../types';
import {
  ATTENDANCE_AT_KEY,
  ATTENDANCE_METHOD_KEY,
  ATTENDANCE_STATUS_KEY,
  extractParticipantRegNo,
  getRecordAttendance,
} from './attendanceEngine';
import { extractParticipantName, getRecordVerificationCode } from './deptLogic';
import {
  extractRecordDepartment,
  UNSPECIFIED_DEPARTMENT_KEY,
} from './departmentAnalytics';

export interface StaffRoleDefinition {
  id: StaffRoleId;
  label: string;
  shortLabel: string;
  portalName: string;
  description: string;
  privacyNote: string;
  allowedTabs: TabId[];
  defaultTab: TabId;
  canTakeAttendance: boolean;
  canManageForms: boolean;
  canViewFullRecords: boolean;
}

export const STAFF_ROLE_DEFINITIONS: Record<StaffRoleId, StaffRoleDefinition> = {
  attendance_officer: {
    id: 'attendance_officer',
    label: 'Attendance Officer',
    shortLabel: 'Attendance',
    portalName: 'Attendance Check-In Portal',
    description: 'Take event attendance via QR badge scanner or manual check-in.',
    privacyNote:
      'Privacy Protected: Only sees Student Name, Registration No, Semester, and Department. Phone, email, payment, and full form responses stay hidden.',
    allowedTabs: ['attendance'],
    defaultTab: 'attendance',
    canTakeAttendance: true,
    canManageForms: false,
    canViewFullRecords: false,
  },
  form_creator: {
    id: 'form_creator',
    label: 'Form Creator',
    shortLabel: 'Form Creator',
    portalName: 'Form Creator Portal',
    description: 'Create new forms, edit questions/limits, open/close forms, and copy share links.',
    privacyNote:
      'Privacy Protected: Can create and edit forms only. Submitted participant responses, records tables, and payment records stay completely hidden.',
    allowedTabs: ['forms'],
    defaultTab: 'forms',
    canTakeAttendance: false,
    canManageForms: true,
    canViewFullRecords: false,
  },
  event_coordinator: {
    id: 'event_coordinator',
    label: 'Attendance + Form Creator',
    shortLabel: 'Dual Access',
    portalName: 'Attendance & Forms Portal',
    description:
      'Combined role with both QR/Manual Attendance Check-In and Form Creation/Editing access.',
    privacyNote:
      'Privacy Protected: Full participant responses, contacts, payments, and admin settings stay hidden. Attendance shows Name, Reg No, Semester & Department only.',
    allowedTabs: ['attendance', 'forms'],
    defaultTab: 'attendance',
    canTakeAttendance: true,
    canManageForms: true,
    canViewFullRecords: false,
  },
};

export const STAFF_ROLE_LIST: StaffRoleDefinition[] = [
  STAFF_ROLE_DEFINITIONS.attendance_officer,
  STAFF_ROLE_DEFINITIONS.form_creator,
  STAFF_ROLE_DEFINITIONS.event_coordinator,
];

export const SUGGESTED_FUTURE_ROLES = [
  {
    title: 'Fee & Refund Collector',
    detail: 'Handles only event fee collection and university fund refunds without editing forms or viewing unrelated notes.',
  },
  {
    title: 'Certificate Desk Issuer',
    detail: 'Generates and sends verified event certificates for checked-in students only.',
  },
];

export function isValidStaffRole(value: unknown): value is StaffRoleId {
  return (
    value === 'attendance_officer' ||
    value === 'form_creator' ||
    value === 'event_coordinator'
  );
}

export function normalizeStaffUsername(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/\s+/g, '.')
    .replace(/[^a-z0-9._@-]/g, '')
    .slice(0, 64);
}

export function getAllowedTabsForStaffRole(role: StaffRoleId): TabId[] {
  return [...STAFF_ROLE_DEFINITIONS[role].allowedTabs];
}

export function canRoleAccessTab(role: StaffRoleId, tab: TabId): boolean {
  return STAFF_ROLE_DEFINITIONS[role].allowedTabs.includes(tab);
}

export function canStaffAccessForm(
  assignedFormIds: string[] | undefined,
  formId: string
): boolean {
  if (!assignedFormIds || assignedFormIds.length === 0) return true;
  return assignedFormIds.includes(formId);
}

export interface MinimalAttendanceStudent {
  id: string;
  formId: string;
  name: string;
  regNo: string;
  semester: string;
  department: string;
  verificationCode: string;
  attendanceStatus: 'Present' | 'Absent';
  attendanceMethod?: 'qr' | 'manual';
  checkedInAt?: string;
}

function findFieldValueByKeywords(
  record: FormRecord,
  form: DeptForm | null | undefined,
  keywords: RegExp
): string {
  const data = record.data || {};
  if (form) {
    for (const field of form.fields) {
      if (keywords.test(`${field.id} ${field.label}`)) {
        const val = (data[field.id] || '').trim();
        if (val) return val;
      }
    }
  }
  for (const [key, rawVal] of Object.entries(data)) {
    if (keywords.test(key)) {
      const val = String(rawVal || '').trim();
      if (val) return val;
    }
  }
  return '';
}

/**
 * Strictly extracts ONLY the 4 approved identity fields (Name, Registration No, Semester, Department)
 * plus attendance status for restricted Attendance Officer / Coordinator views.
 * Never returns email, phone/WhatsApp, payment details, attachments, or arbitrary form answers.
 */
export function projectMinimalAttendanceStudent(
  record: FormRecord,
  form: DeptForm | null | undefined,
  defaultDepartment = '',
  refPrefix = 'DEPT'
): MinimalAttendanceStudent {
  const name = extractParticipantName(record, form);
  const regNo = extractParticipantRegNo(record, form);
  const semester = findFieldValueByKeywords(
    record,
    form,
    /semester|sem\b|batch|session|term|class|year/i
  );
  const resolvedDept = extractRecordDepartment(record, form);
  const department =
    resolvedDept.key !== UNSPECIFIED_DEPARTMENT_KEY
      ? resolvedDept.name
      : defaultDepartment;
  const att = getRecordAttendance(record);

  return {
    id: record.id,
    formId: record.formId,
    name,
    regNo: regNo || '—',
    semester: semester || '—',
    department: department || '—',
    verificationCode: getRecordVerificationCode(record, refPrefix),
    attendanceStatus: att.status,
    attendanceMethod: att.method,
    checkedInAt: att.checkedInAt,
  };
}

/**
 * Produces a privacy-stripped copy of FormRecord containing ONLY the minimal fields
 * needed for attendance display & QR matching (no phone, no email, no payment, no attachments).
 */
export function sanitizeRecordForAttendanceRole(
  record: FormRecord,
  form: DeptForm | null | undefined,
  defaultDepartment = '',
  refPrefix = 'DEPT'
): FormRecord {
  const minimal = projectMinimalAttendanceStudent(record, form, defaultDepartment, refPrefix);
  const att = getRecordAttendance(record);
  const safeData: Record<string, string> = {
    fullName: minimal.name,
    regNo: minimal.regNo === '—' ? '' : minimal.regNo,
    semester: minimal.semester === '—' ? '' : minimal.semester,
    department: minimal.department === '—' ? '' : minimal.department,
    [ATTENDANCE_STATUS_KEY]: att.status,
  };
  if (att.checkedInAt) safeData[ATTENDANCE_AT_KEY] = att.checkedInAt;
  if (att.method) safeData[ATTENDANCE_METHOD_KEY] = att.method;

  return {
    id: record.id,
    formId: record.formId,
    submittedAt: record.submittedAt,
    status: record.status,
    syncState: record.syncState,
    verificationCode: minimal.verificationCode,
    data: safeData,
  };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateSaltHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('Secure cryptographic random generator is unavailable in this environment.');
  }
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export const STAFF_ACCESS_DOC_PREFIX = 'staffacc_';
export const STAFF_PORTAL_DOC_PREFIX = 'staffptl_';

/**
 * Generates an unguessable high-entropy portal snapshot ID for scoped staff workspace sync.
 */
export function generateStaffPortalKey(): string {
  return `${STAFF_PORTAL_DOC_PREFIX}${generateSaltHex(16)}`;
}

/**
 * Deterministic Firestore document ID derived from normalized staff username.
 * Allows exact single-document credential lookup across any device without listing accounts.
 */
export async function computeStaffAccessDocId(usernameInput: string): Promise<string> {
  const normalized = normalizeStaffUsername(usernameInput);
  if (!normalized) {
    throw new Error('Staff username is required.');
  }
  const encoder = new TextEncoder();
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Secure cryptographic hashing is unavailable in this environment.');
  }
  const digest = await subtle.digest(
    'SHA-256',
    encoder.encode(`deptos-staff-user-v1:${normalized}`)
  );
  return `${STAFF_ACCESS_DOC_PREFIX}${bytesToHex(new Uint8Array(digest)).slice(0, 40)}`;
}

const STAFF_PBKDF2_PREFIX = 'pbkdf2_v2:';
const STAFF_PBKDF2_ITERATIONS = 120_000;

async function computeLegacyStaffHash(cleanPasscode: string, salt: string): Promise<string> {
  const encoder = new TextEncoder();
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Secure cryptographic hashing is unavailable in this environment.');
  }
  const payload = encoder.encode(`deptos-staff-v1:${salt}:${cleanPasscode}`);
  const digest = await subtle.digest('SHA-256', payload);
  const round2 = await subtle.digest(
    'SHA-256',
    encoder.encode(`${salt}:${bytesToHex(new Uint8Array(digest))}`)
  );
  return bytesToHex(new Uint8Array(round2));
}

async function computePbkdf2StaffHash(cleanPasscode: string, salt: string): Promise<string> {
  const encoder = new TextEncoder();
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Secure cryptographic hashing is unavailable in this environment.');
  }
  const keyMaterial = await subtle.importKey(
    'raw',
    encoder.encode(cleanPasscode),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: encoder.encode(`deptos-staff-v2:${salt}`),
      iterations: STAFF_PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return `${STAFF_PBKDF2_PREFIX}${bytesToHex(new Uint8Array(bits))}`;
}

/**
 * PBKDF2-SHA256 passcode hashing (120,000 iterations) using WebCrypto (works in browsers & Node 20+).
 * Used for offline/client verification and syncing hashed credentials (never plaintext!).
 */
export async function hashStaffPasscode(
  passcode: string,
  salt?: string
): Promise<{ passcodeHash: string; passcodeSalt: string }> {
  const cleanPasscode = passcode.trim();
  const useSalt = salt || generateSaltHex(16);
  const passcodeHash = await computePbkdf2StaffHash(cleanPasscode, useSalt);
  return {
    passcodeHash,
    passcodeSalt: useSalt,
  };
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyStaffPasscode(
  passcode: string,
  salt: string,
  expectedHash: string
): Promise<boolean> {
  if (!passcode || !salt || !expectedHash) return false;
  const cleanPasscode = passcode.trim();
  if (expectedHash.startsWith(STAFF_PBKDF2_PREFIX)) {
    const derived = await computePbkdf2StaffHash(cleanPasscode, salt);
    return constantTimeHexEqual(derived, expectedHash);
  }
  const legacy = await computeLegacyStaffHash(cleanPasscode, salt);
  return constantTimeHexEqual(legacy, expectedHash);
}

export async function authenticateStaffLocally(
  accounts: StaffAccount[],
  usernameInput: string,
  passcodeInput: string
): Promise<{ ok: true; account: StaffAccount } | { ok: false; error: string }> {
  const normalized = normalizeStaffUsername(usernameInput);
  if (!normalized) {
    return { ok: false, error: 'Enter your assigned Staff Username or ID.' };
  }
  if (!passcodeInput.trim()) {
    return { ok: false, error: 'Enter your passcode.' };
  }

  const matched = accounts.find(
    (acc) => normalizeStaffUsername(acc.username) === normalized
  );
  if (!matched) {
    return { ok: false, error: 'Invalid staff username or passcode.' };
  }
  if (!matched.active) {
    return {
      ok: false,
      error: 'This staff account has been paused by the Department Admin.',
    };
  }

  const valid = await verifyStaffPasscode(
    passcodeInput,
    matched.passcodeSalt,
    matched.passcodeHash
  );
  if (!valid) {
    return { ok: false, error: 'Invalid staff username or passcode.' };
  }
  return { ok: true, account: matched };
}

export function createStaffAuditLogEntry(params: {
  actorId: string;
  actorName: string;
  actorUsername: string;
  actorRole: StaffRoleId | 'admin';
  portal: string;
  action: StaffAuditActionType;
  summary: string;
  targetId?: string;
  targetName?: string;
  meta?: Record<string, string>;
  timestamp?: string;
}): StaffAuditLogEntry {
  return {
    id: `audit-${Date.now()}-${generateSaltHex(4)}`,
    timestamp: params.timestamp || new Date().toISOString(),
    actorId: params.actorId,
    actorName: params.actorName,
    actorUsername: params.actorUsername,
    actorRole: params.actorRole,
    portal: params.portal,
    action: params.action,
    summary: params.summary,
    targetId: params.targetId,
    targetName: params.targetName,
    meta: params.meta,
  };
}

export function formatSessionDuration(openedAtIso: string, closedAtIso: string): string {
  const start = new Date(openedAtIso).getTime();
  const end = new Date(closedAtIso).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return '< 1 min';
  }
  const totalSec = Math.max(1, Math.round((end - start) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export interface AuditLogFilterOptions {
  role?: 'all' | StaffRoleId | 'admin';
  action?: 'all' | StaffAuditActionType;
  search?: string;
}

export function filterStaffAuditLogs(
  logs: StaffAuditLogEntry[],
  opts: AuditLogFilterOptions
): StaffAuditLogEntry[] {
  const q = (opts.search || '').trim().toLowerCase();
  return logs.filter((entry) => {
    if (opts.role && opts.role !== 'all' && entry.actorRole !== opts.role) {
      return false;
    }
    if (opts.action && opts.action !== 'all' && entry.action !== opts.action) {
      return false;
    }
    if (q) {
      const hay = [
        entry.actorName,
        entry.actorUsername,
        entry.portal,
        entry.summary,
        entry.targetName || '',
        entry.action,
        entry.meta ? Object.values(entry.meta).join(' ') : '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function getAuditActionLabel(action: StaffAuditActionType): string {
  switch (action) {
    case 'portal_open':
      return 'Portal Opened';
    case 'portal_close':
      return 'Portal Closed';
    case 'force_logout':
      return 'Remote Logout';
    case 'form_create':
      return 'Form Created';
    case 'form_edit':
      return 'Form Edited';
    case 'form_status_change':
      return 'Form Status Changed';
    case 'attendance_mark':
      return 'Attendance Marked';
  }
}

export function mergeAuditLogs(
  localLogs: StaffAuditLogEntry[],
  remoteLogs: StaffAuditLogEntry[],
  maxEntries = 400
): StaffAuditLogEntry[] {
  const byId = new Map<string, StaffAuditLogEntry>();
  for (const entry of [...localLogs, ...remoteLogs]) {
    if (entry?.id) {
      byId.set(entry.id, entry);
    }
  }
  const sorted = Array.from(byId.values()).sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  const deduped: StaffAuditLogEntry[] = [];
  for (const entry of sorted) {
    const entryMs = new Date(entry.timestamp).getTime();
    const isNearDuplicate = deduped.some((existing) => {
      if (
        existing.actorId !== entry.actorId ||
        existing.action !== entry.action ||
        (existing.targetId || '') !== (entry.targetId || '') ||
        existing.summary !== entry.summary
      ) {
        return false;
      }
      const existingMs = new Date(existing.timestamp).getTime();
      if (!Number.isFinite(entryMs) || !Number.isFinite(existingMs)) {
        return existing.timestamp === entry.timestamp;
      }
      return Math.abs(existingMs - entryMs) <= 4000;
    });
    if (!isNearDuplicate) {
      deduped.push(entry);
    }
  }
  return deduped.slice(0, maxEntries);
}

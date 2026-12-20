import type {
  AttendanceSessionDef,
  DeptForm,
  FormRecord,
  MultiSessionAttendanceConfig,
} from '../types';
import {
  ATTENDANCE_AT_KEY,
  ATTENDANCE_METHOD_KEY,
  ATTENDANCE_STATUS_KEY,
  extractParticipantRegNo,
  getRecordAttendance,
  type AttendanceMethod,
  type AttendanceStatus,
  type RecordAttendanceState,
} from './attendanceEngine';
import {
  extractParticipantName,
  extractRecordEmail,
  getRecordVerificationCode,
} from './deptLogic';

/**
 * Compact JSON map stored in FormRecord.data[ATTENDANCE_SESSIONS_KEY] so unlimited
 * multi-day / multi-time-slot check-ins consume only 1 map key in Firestore & IndexedDB.
 */
export const ATTENDANCE_SESSIONS_KEY = '__attendanceSessions';

export interface StoredSessionEntry {
  /** 'P' = Present, 'A' = Absent */
  s: 'P' | 'A';
  /** ISO check-in timestamp */
  at?: string;
  /** 'qr' | 'manual' */
  m?: AttendanceMethod;
}

export type StoredSessionAttendanceMap = Record<string, StoredSessionEntry>;

export interface SessionBreakdownItem {
  session: AttendanceSessionDef;
  status: AttendanceStatus;
  checkedInAt?: string;
  method?: AttendanceMethod;
}

export interface ParticipantEligibilityResult {
  isMultiSession: boolean;
  attendedCount: number;
  totalSessions: number;
  attendancePct: number;
  thresholdPct: number;
  enforceThresholdForCertificate: boolean;
  eligible: boolean;
  remainingNeeded: number;
  sessionBreakdown: SessionBreakdownItem[];
}

export interface MultiSessionStats {
  totalParticipants: number;
  eligibleCount: number;
  belowThresholdCount: number;
  averageAttendancePct: number;
  sessionStats: Array<{
    session: AttendanceSessionDef;
    present: number;
    absent: number;
    rate: number;
  }>;
}

export function clampThresholdPct(value: number | undefined | null): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 75;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function createDefaultSession(
  index: number,
  baseDate?: string,
  baseVenue?: string
): AttendanceSessionDef {
  const dayNum = Math.max(1, index + 1);
  const safeDate =
    baseDate && /^\d{4}-\d{2}-\d{2}$/.test(baseDate)
      ? baseDate
      : new Date().toISOString().slice(0, 10);
  return {
    id: `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}_${dayNum}`,
    label: `Day ${dayNum} · Main Session`,
    date: safeDate,
    startTime: '09:00',
    endTime: '12:00',
    venue: baseVenue || '',
    required: true,
  };
}

/**
 * Generates a structured multi-day / multi-slot schedule (e.g. 3 days x Morning & Afternoon).
 */
export function createMultiDayTemplateSessions(params: {
  days: number;
  slotsPerDay: 1 | 2;
  startDate: string;
  venue?: string;
}): AttendanceSessionDef[] {
  const days = Math.max(1, Math.min(14, Math.round(params.days || 1)));
  const baseMs = /^\d{4}-\d{2}-\d{2}$/.test(params.startDate)
    ? new Date(`${params.startDate}T00:00:00Z`).getTime()
    : Date.now();
  const sessions: AttendanceSessionDef[] = [];

  for (let d = 0; d < days; d++) {
    const dateIso = new Date(baseMs + d * 86_400_000).toISOString().slice(0, 10);
    if (params.slotsPerDay === 1) {
      sessions.push({
        id: `sess_d${d + 1}_main_${Math.random().toString(36).slice(2, 6)}`,
        label: `Day ${d + 1} · Full Session`,
        date: dateIso,
        startTime: '09:00',
        endTime: '13:00',
        venue: params.venue || '',
        required: true,
      });
    } else {
      sessions.push({
        id: `sess_d${d + 1}_am_${Math.random().toString(36).slice(2, 6)}`,
        label: `Day ${d + 1} · Morning`,
        date: dateIso,
        startTime: '09:00',
        endTime: '12:00',
        venue: params.venue || '',
        required: true,
      });
      sessions.push({
        id: `sess_d${d + 1}_pm_${Math.random().toString(36).slice(2, 6)}`,
        label: `Day ${d + 1} · Afternoon`,
        date: dateIso,
        startTime: '14:00',
        endTime: '17:00',
        venue: params.venue || '',
        required: true,
      });
    }
  }
  return sessions;
}

export function normalizeAttendanceConfig(
  form?: Pick<DeptForm, 'attendanceConfig' | 'deadline' | 'venue'> | null
): MultiSessionAttendanceConfig {
  const cfg = form?.attendanceConfig;
  if (!cfg) {
    return {
      enabled: false,
      eligibilityThresholdPct: 75,
      enforceThresholdForCertificate: true,
      sessions: [],
    };
  }
  const sessions = Array.isArray(cfg.sessions)
    ? cfg.sessions
        .filter((s) => s && typeof s.id === 'string' && s.id.trim().length > 0)
        .map((s, idx) => ({
          id: s.id.trim(),
          label: (s.label || `Session ${idx + 1}`).trim(),
          date: (s.date || form?.deadline || new Date().toISOString().slice(0, 10)).trim(),
          startTime: (s.startTime || '09:00').trim(),
          endTime: (s.endTime || '12:00').trim(),
          venue: s.venue ?? form?.venue ?? '',
          required: s.required !== false,
        }))
    : [];

  return {
    enabled: Boolean(cfg.enabled && sessions.length > 0),
    eligibilityThresholdPct: clampThresholdPct(cfg.eligibilityThresholdPct),
    enforceThresholdForCertificate: cfg.enforceThresholdForCertificate !== false,
    sessions,
  };
}

export function parseSessionAttendanceMap(
  record: Pick<FormRecord, 'data'>
): StoredSessionAttendanceMap {
  const raw = record.data?.[ATTENDANCE_SESSIONS_KEY];
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: StoredSessionAttendanceMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const entry = v as { s?: unknown; at?: unknown; m?: unknown };
      if (entry.s === 'P' || entry.s === 'A') {
        out[k] = {
          s: entry.s,
          at: typeof entry.at === 'string' ? entry.at : undefined,
          m: entry.m === 'qr' || entry.m === 'manual' ? entry.m : undefined,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function getRecordSessionAttendance(
  record: Pick<FormRecord, 'data'>,
  sessionId?: string | null
): RecordAttendanceState {
  if (!sessionId) {
    return getRecordAttendance(record);
  }
  const map = parseSessionAttendanceMap(record);
  const entry = map[sessionId];
  if (!entry) {
    return { status: 'Absent' };
  }
  const isPresent = entry.s === 'P';
  return {
    status: isPresent ? 'Present' : 'Absent',
    checkedInAt: isPresent ? entry.at : undefined,
    method: isPresent ? entry.m : undefined,
  };
}

/**
 * Updates attendance for a specific session (or legacy single-session if sessionId is empty).
 * Also syncs legacy `__attendanceStatus` so existing summaries reflect whether the participant
 * has checked in to at least one session.
 */
export function applyRecordSessionAttendance(
  record: FormRecord,
  sessionId: string | null | undefined,
  status: AttendanceStatus,
  method: AttendanceMethod,
  timestampIso: string = new Date().toISOString(),
  allSessionIds?: string[]
): FormRecord {
  const nextData: Record<string, string> = { ...record.data };

  if (!sessionId) {
    if (status === 'Present') {
      nextData[ATTENDANCE_STATUS_KEY] = 'Present';
      nextData[ATTENDANCE_AT_KEY] = timestampIso;
      nextData[ATTENDANCE_METHOD_KEY] = method;
    } else {
      nextData[ATTENDANCE_STATUS_KEY] = 'Absent';
      delete nextData[ATTENDANCE_AT_KEY];
      delete nextData[ATTENDANCE_METHOD_KEY];
    }
    return { ...record, data: nextData };
  }

  const map = parseSessionAttendanceMap(record);
  if (status === 'Present') {
    map[sessionId] = { s: 'P', at: timestampIso, m: method };
  } else {
    map[sessionId] = { s: 'A' };
  }

  nextData[ATTENDANCE_SESSIONS_KEY] = JSON.stringify(map);

  // Sync top-level legacy attendance indicator based on any present session
  const trackedKeys = allSessionIds && allSessionIds.length > 0 ? allSessionIds : Object.keys(map);
  const presentEntries = trackedKeys
    .map((id) => map[id])
    .filter((entry): entry is StoredSessionEntry => Boolean(entry && entry.s === 'P'));

  if (presentEntries.length > 0) {
    const latest = [...presentEntries].sort((a, b) =>
      String(b.at || '').localeCompare(String(a.at || ''))
    )[0];
    nextData[ATTENDANCE_STATUS_KEY] = 'Present';
    nextData[ATTENDANCE_AT_KEY] = latest.at || timestampIso;
    nextData[ATTENDANCE_METHOD_KEY] = latest.m || method;
  } else {
    nextData[ATTENDANCE_STATUS_KEY] = 'Absent';
    delete nextData[ATTENDANCE_AT_KEY];
    delete nextData[ATTENDANCE_METHOD_KEY];
  }

  return { ...record, data: nextData };
}

export function evaluateParticipantEligibility(
  record: Pick<FormRecord, 'data'>,
  form?: Pick<DeptForm, 'attendanceConfig' | 'deadline' | 'venue'> | null
): ParticipantEligibilityResult {
  const cfg = normalizeAttendanceConfig(form);

  if (!cfg.enabled || cfg.sessions.length === 0) {
    const legacy = getRecordAttendance(record);
    const present = legacy.status === 'Present';
    return {
      isMultiSession: false,
      attendedCount: present ? 1 : 0,
      totalSessions: 1,
      attendancePct: present ? 100 : 0,
      thresholdPct: 0,
      enforceThresholdForCertificate: false,
      eligible: true,
      remainingNeeded: 0,
      sessionBreakdown: [],
    };
  }

  const map = parseSessionAttendanceMap(record);
  const sessionBreakdown: SessionBreakdownItem[] = cfg.sessions.map((session) => {
    const entry = map[session.id];
    const isPresent = entry?.s === 'P';
    return {
      session,
      status: isPresent ? 'Present' : 'Absent',
      checkedInAt: isPresent ? entry.at : undefined,
      method: isPresent ? entry.m : undefined,
    };
  });

  const requiredItems = sessionBreakdown.filter((item) => item.session.required !== false);
  const pool = requiredItems.length > 0 ? requiredItems : sessionBreakdown;
  const totalSessions = pool.length;
  const attendedCount = pool.filter((item) => item.status === 'Present').length;
  const attendancePct = totalSessions > 0 ? Math.round((attendedCount / totalSessions) * 100) : 0;
  const thresholdPct = cfg.eligibilityThresholdPct;
  const requiredCount = Math.ceil((thresholdPct / 100) * totalSessions);
  const eligible = attendancePct >= thresholdPct;
  const remainingNeeded = Math.max(0, requiredCount - attendedCount);

  return {
    isMultiSession: true,
    attendedCount,
    totalSessions,
    attendancePct,
    thresholdPct,
    enforceThresholdForCertificate: cfg.enforceThresholdForCertificate,
    eligible,
    remainingNeeded,
    sessionBreakdown,
  };
}

export function computeMultiSessionStats(
  records: Array<Pick<FormRecord, 'data'>>,
  form?: Pick<DeptForm, 'attendanceConfig' | 'deadline' | 'venue'> | null
): MultiSessionStats {
  const cfg = normalizeAttendanceConfig(form);
  const totalParticipants = records.length;

  let eligibleCount = 0;
  let pctSum = 0;

  for (const rec of records) {
    const res = evaluateParticipantEligibility(rec, form);
    if (res.eligible) eligibleCount += 1;
    pctSum += res.attendancePct;
  }

  const sessionStats = cfg.sessions.map((session) => {
    let present = 0;
    for (const rec of records) {
      if (getRecordSessionAttendance(rec, session.id).status === 'Present') {
        present += 1;
      }
    }
    const absent = Math.max(0, totalParticipants - present);
    const rate = totalParticipants > 0 ? Math.round((present / totalParticipants) * 100) : 0;
    return { session, present, absent, rate };
  });

  return {
    totalParticipants,
    eligibleCount,
    belowThresholdCount: Math.max(0, totalParticipants - eligibleCount),
    averageAttendancePct: totalParticipants > 0 ? Math.round(pctSum / totalParticipants) : 0,
    sessionStats,
  };
}

function escapeCsvCell(value: string): string {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildMultiSessionAttendanceCsv(
  form: DeptForm,
  records: FormRecord[],
  refPrefix = 'ORG/2026'
): string {
  const cfg = normalizeAttendanceConfig(form);
  const sessionHeaders = cfg.sessions.map(
    (s) => `${s.label} (${s.date} ${s.startTime}-${s.endTime})`
  );
  const headers = [
    'Participant Name',
    'Registration No',
    'Email',
    'Verification Code',
    ...sessionHeaders,
    'Sessions Attended',
    'Attendance %',
    `Certificate Eligibility (>=${cfg.eligibilityThresholdPct}%)`,
  ];

  const rows = records.map((rec) => {
    const elig = evaluateParticipantEligibility(rec, form);
    const sessionCols = cfg.sessions.map((s) => {
      const st = getRecordSessionAttendance(rec, s.id);
      if (st.status !== 'Present') return 'Absent';
      const timePart = st.checkedInAt ? ` @ ${new Date(st.checkedInAt).toLocaleTimeString()}` : '';
      return `Present${timePart}`;
    });

    return [
      extractParticipantName(rec, form),
      extractParticipantRegNo(rec, form),
      extractRecordEmail(rec),
      getRecordVerificationCode(rec, refPrefix),
      ...sessionCols,
      `${elig.attendedCount}/${elig.totalSessions}`,
      `${elig.attendancePct}%`,
      elig.eligible ? 'Eligible' : `Needs ${elig.remainingNeeded} more`,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

export function formatSessionWindow(session: AttendanceSessionDef): string {
  const timePart =
    session.startTime && session.endTime
      ? `${session.startTime}–${session.endTime}`
      : session.startTime || '';
  return [session.date, timePart].filter(Boolean).join(' · ');
}

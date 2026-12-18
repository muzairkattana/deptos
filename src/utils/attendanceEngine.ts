import type { DeptForm, FormRecord } from '../types';
import {
  extractParticipantName,
  extractRecordEmail,
  extractRecordPhone,
  getRecordVerificationCode,
} from './deptLogic';
import { formatCsvCellPreservingPhone, preserveExactPhoneString } from './phoneFormat';
import { findCandidateRecordByQrPayload } from './qrScanner';

/**
 * Reserved keys inside FormRecord.data so attendance persists seamlessly through
 * existing Firestore security rules (`data.data` map up to 60 keys) and IndexedDB.
 */
export const ATTENDANCE_STATUS_KEY = '__attendanceStatus';
export const ATTENDANCE_AT_KEY = '__attendanceAt';
export const ATTENDANCE_METHOD_KEY = '__attendanceMethod';

export type AttendanceStatus = 'Present' | 'Absent';
export type AttendanceMethod = 'qr' | 'manual';
export type AttendanceFilter = 'all' | 'present' | 'absent';
export type AttendanceSoundKind = 'success' | 'duplicate' | 'error';

export interface RecordAttendanceState {
  status: AttendanceStatus;
  checkedInAt?: string;
  method?: AttendanceMethod;
}

export interface AttendanceStats {
  total: number;
  present: number;
  absent: number;
  rate: number;
}

export type AttendanceScanOutcomeKind =
  | 'checked-in'
  | 'already-present'
  | 'cooldown'
  | 'wrong-form'
  | 'invalid';

export interface AttendanceScanOutcome {
  kind: AttendanceScanOutcomeKind;
  record?: FormRecord;
  updatedRecord?: FormRecord;
  participantName?: string;
  regNo?: string;
  verificationCode?: string;
  otherFormTitle?: string;
  checkedInAt?: string;
  message: string;
  cooldownKey?: string;
}

export const DEFAULT_SCAN_COOLDOWN_MS = 2500;

export function getRecordAttendance(record: Pick<FormRecord, 'data'>): RecordAttendanceState {
  const rawStatus = record.data?.[ATTENDANCE_STATUS_KEY];
  const isPresent = rawStatus === 'Present';
  const checkedInAt = isPresent ? record.data?.[ATTENDANCE_AT_KEY] || undefined : undefined;
  const rawMethod = record.data?.[ATTENDANCE_METHOD_KEY];
  const method: AttendanceMethod | undefined =
    isPresent && (rawMethod === 'qr' || rawMethod === 'manual') ? rawMethod : undefined;

  return {
    status: isPresent ? 'Present' : 'Absent',
    checkedInAt,
    method,
  };
}

export function applyRecordAttendance(
  record: FormRecord,
  status: AttendanceStatus,
  method: AttendanceMethod,
  timestampIso: string = new Date().toISOString()
): FormRecord {
  const nextData: Record<string, string> = { ...record.data };
  if (status === 'Present') {
    nextData[ATTENDANCE_STATUS_KEY] = 'Present';
    nextData[ATTENDANCE_AT_KEY] = timestampIso;
    nextData[ATTENDANCE_METHOD_KEY] = method;
  } else {
    nextData[ATTENDANCE_STATUS_KEY] = 'Absent';
    delete nextData[ATTENDANCE_AT_KEY];
    delete nextData[ATTENDANCE_METHOD_KEY];
  }
  return {
    ...record,
    data: nextData,
  };
}

export function computeAttendanceStats(records: Array<Pick<FormRecord, 'data'>>): AttendanceStats {
  const total = records.length;
  let present = 0;
  for (const rec of records) {
    if (getRecordAttendance(rec).status === 'Present') {
      present += 1;
    }
  }
  const absent = Math.max(0, total - present);
  const rate = total > 0 ? Math.round((present / total) * 100) : 0;
  return { total, present, absent, rate };
}

const CNIC_VALUE_PATTERN = /^\d{5}[-\s]?\d{7}[-\s]?\d$/;

export function extractParticipantRegNo(
  record: Pick<FormRecord, 'data'>,
  form?: Pick<DeptForm, 'fields'> | null
): string {
  if (form?.fields) {
    const regField = form.fields.find((f) => {
      const sig = `${f.id} ${f.label}`;
      if (/\b(cnic|nic|b[\s-]?form|national\s*id|identity\s*card)\b/i.test(sig)) {
        return false;
      }
      return /\b(reg|registration|roll|student\s*id|emp|employee\s*id)\b/i.test(sig);
    });
    if (regField) {
      const val = (record.data[regField.id] ?? '').trim();
      if (val && !CNIC_VALUE_PATTERN.test(val)) return val;
    }
  }
  const direct =
    record.data.regNo ||
    record.data.registrationNo ||
    record.data.rollNo ||
    record.data.RegNo ||
    '';
  const trimmed = direct.trim();
  return CNIC_VALUE_PATTERN.test(trimmed) ? '' : trimmed;
}

export function isLinkedGoogleForm(form: Pick<DeptForm, 'googleFormId' | 'googleFormUrl' | 'googleSheetId' | 'googleSheetUrl'>): boolean {
  return Boolean(form.googleFormId || form.googleFormUrl || form.googleSheetId || form.googleSheetUrl);
}

/**
 * Surfaces linked Google Forms first (preserving newest-first order within each group)
 * while still allowing attendance on every workspace form.
 */
export function sortFormsForAttendance(forms: DeptForm[]): DeptForm[] {
  return [...forms].sort((a, b) => {
    const aGoogle = isLinkedGoogleForm(a) ? 1 : 0;
    const bGoogle = isLinkedGoogleForm(b) ? 1 : 0;
    if (aGoogle !== bGoogle) return bGoogle - aGoogle;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

export function filterAttendanceRecords(
  records: FormRecord[],
  form: DeptForm | null,
  options: { search: string; filter: AttendanceFilter; refPrefix?: string }
): FormRecord[] {
  const q = options.search.trim().toLowerCase();
  const refPrefix = options.refPrefix || 'ORG/2026';

  return records.filter((rec) => {
    const att = getRecordAttendance(rec);
    if (options.filter === 'present' && att.status !== 'Present') return false;
    if (options.filter === 'absent' && att.status !== 'Absent') return false;

    if (!q) return true;

    const name = extractParticipantName(rec, form);
    const regNo = extractParticipantRegNo(rec, form);
    const email = extractRecordEmail(rec);
    const phone = extractRecordPhone(rec, form);
    const code = getRecordVerificationCode(rec, refPrefix);

    const haystack = [
      name,
      regNo,
      email,
      phone,
      code,
      rec.certificateId || '',
      att.status,
      ...Object.entries(rec.data)
        .filter(([k]) => !k.startsWith('__attendance'))
        .map(([, v]) => v),
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(q);
  });
}

/**
 * Evaluates a scanned QR payload (or quick badge code) against the currently active form's
 * participants with per-badge cooldown & duplicate protection.
 * Mutates `lastScans` map only when a non-cooldown scan is processed.
 */
export function evaluateAttendanceQrScan(params: {
  rawText: string;
  activeFormId: string;
  forms: DeptForm[];
  allRecords: FormRecord[];
  refPrefix: string;
  lastScans: Map<string, number>;
  nowMs: number;
  cooldownMs?: number;
}): AttendanceScanOutcome {
  const {
    rawText,
    activeFormId,
    forms,
    allRecords,
    refPrefix,
    lastScans,
    nowMs,
    cooldownMs = DEFAULT_SCAN_COOLDOWN_MS,
  } = params;

  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) {
    return {
      kind: 'invalid',
      message: 'Empty scan payload. Point the camera at a verification QR badge.',
    };
  }

  const activeForm = forms.find((f) => f.id === activeFormId) || null;
  const activeRecords = allRecords.filter((r) => r.formId === activeFormId);

  // 1. Try matching against the active form's registered participants first
  const activeMatch = findCandidateRecordByQrPayload(trimmed, activeRecords, refPrefix);
  if (activeMatch.matched && activeMatch.record) {
    const record = activeMatch.record;
    const cooldownKey = `rec:${record.id}`;
    const prevScanMs = lastScans.get(cooldownKey);
    if (prevScanMs !== undefined && nowMs - prevScanMs < cooldownMs) {
      return {
        kind: 'cooldown',
        record,
        participantName: extractParticipantName(record, activeForm),
        regNo: extractParticipantRegNo(record, activeForm),
        verificationCode: activeMatch.verificationCode,
        cooldownKey,
        message: 'Cooldown active — hold steady for next participant.',
      };
    }

    lastScans.set(cooldownKey, nowMs);
    const participantName = extractParticipantName(record, activeForm);
    const regNo = extractParticipantRegNo(record, activeForm);
    const currentAtt = getRecordAttendance(record);

    if (currentAtt.status === 'Present') {
      return {
        kind: 'already-present',
        record,
        participantName,
        regNo,
        verificationCode: activeMatch.verificationCode,
        checkedInAt: currentAtt.checkedInAt,
        cooldownKey,
        message: `${participantName} is already marked Present.`,
      };
    }

    const checkedInAt = new Date(nowMs).toISOString();
    const updatedRecord = applyRecordAttendance(record, 'Present', 'qr', checkedInAt);

    return {
      kind: 'checked-in',
      record,
      updatedRecord,
      participantName,
      regNo,
      verificationCode: activeMatch.verificationCode,
      checkedInAt,
      cooldownKey,
      message: `${participantName} marked Present.`,
    };
  }

  // 2. Check if the badge belongs to a different form so staff get an actionable explanation
  const otherRecords = allRecords.filter((r) => r.formId !== activeFormId);
  const otherMatch = findCandidateRecordByQrPayload(trimmed, otherRecords, refPrefix);
  if (otherMatch.matched && otherMatch.record) {
    const cooldownKey = `wrong:${otherMatch.record.id}`;
    const prevScanMs = lastScans.get(cooldownKey);
    if (prevScanMs !== undefined && nowMs - prevScanMs < cooldownMs) {
      return {
        kind: 'cooldown',
        cooldownKey,
        message: 'Cooldown active.',
      };
    }
    lastScans.set(cooldownKey, nowMs);
    const otherForm = forms.find((f) => f.id === otherMatch.record!.formId);
    const participantName = extractParticipantName(otherMatch.record, otherForm);
    const otherFormTitle = otherForm?.title || 'another form';
    return {
      kind: 'wrong-form',
      record: otherMatch.record,
      participantName,
      regNo: extractParticipantRegNo(otherMatch.record, otherForm),
      verificationCode: otherMatch.verificationCode,
      otherFormTitle,
      cooldownKey,
      message: `${participantName}'s badge belongs to "${otherFormTitle}", not the selected form.`,
    };
  }

  // 3. Invalid / unrecognized badge — apply cooldown keyed on raw text to avoid sound spam
  const invalidKey = `invalid:${trimmed.slice(0, 80).toUpperCase()}`;
  const prevInvalidMs = lastScans.get(invalidKey);
  if (prevInvalidMs !== undefined && nowMs - prevInvalidMs < cooldownMs) {
    return {
      kind: 'cooldown',
      cooldownKey: invalidKey,
      message: 'Cooldown active.',
    };
  }
  lastScans.set(invalidKey, nowMs);

  return {
    kind: 'invalid',
    cooldownKey: invalidKey,
    message: 'Unrecognized badge — no matching participant found in this form.',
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

export function buildAttendanceCsv(
  form: DeptForm,
  records: FormRecord[],
  refPrefix = 'ORG/2026'
): string {
  const headers = [
    'S.No',
    'Participant Name',
    'Registration No',
    'Email',
    'Phone / WhatsApp',
    'Verification Code',
    'Attendance Status',
    'Check-In Method',
    'Check-In Time',
  ];

  const rows = records.map((rec, idx) => {
    const att = getRecordAttendance(rec);
    const phone = preserveExactPhoneString(extractRecordPhone(rec, form));
    return [
      escapeCsvCell(String(idx + 1)),
      escapeCsvCell(extractParticipantName(rec, form)),
      escapeCsvCell(extractParticipantRegNo(rec, form)),
      escapeCsvCell(extractRecordEmail(rec)),
      phone ? formatCsvCellPreservingPhone(phone) : '',
      escapeCsvCell(getRecordVerificationCode(rec, refPrefix)),
      escapeCsvCell(att.status),
      escapeCsvCell(att.method === 'qr' ? 'QR Scan' : att.method === 'manual' ? 'Manual' : ''),
      escapeCsvCell(att.checkedInAt ? new Date(att.checkedInAt).toLocaleString() : ''),
    ].join(',');
  });

  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

// ============================================================================
// WEB AUDIO API SOUND SYNTHESIZER (Zero external audio files required)
// ============================================================================

let sharedAudioContext: AudioContext | null = null;

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new AudioCtx();
  }
  return sharedAudioContext;
}

/**
 * Unlocks / resumes the browser AudioContext inside a user gesture (e.g. Start Scanner click)
 * so hands-free QR confirmation chimes always play reliably on mobile & desktop browsers.
 */
export function unlockAttendanceAudio(): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume();
    }
  } catch {
    // Audio unavailable in headless/restricted environment
  }
}

/**
 * Plays a crisp, distinctive Web Audio API sound cue for attendance scan outcomes:
 * - 'success': bright, pleasant two-note ascending chime (C6 -> G6) with soft harmonic overtone
 * - 'duplicate': subtle soft double mid-tone pulse (D5 -> D5) indicating already checked in
 * - 'error': gentle low descending two-tone alert (A3 -> F3) for invalid/wrong-form badge
 */
export function playAttendanceSound(kind: AttendanceSoundKind, muted = false): void {
  if (muted) return;
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime + 0.01;

    const scheduleTone = (opts: {
      freq: number;
      start: number;
      duration: number;
      type: OscillatorType;
      peakGain: number;
    }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = opts.type;
      osc.frequency.setValueAtTime(opts.freq, opts.start);

      gain.gain.setValueAtTime(0.0001, opts.start);
      gain.gain.exponentialRampToValueAtTime(opts.peakGain, opts.start + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, opts.start + opts.duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(opts.start);
      osc.stop(opts.start + opts.duration + 0.02);
    };

    if (kind === 'success') {
      // Crisp, pleasant harmonic chime (E6 -> B6)
      scheduleTone({ freq: 1046.5, start: now, duration: 0.14, type: 'sine', peakGain: 0.18 });
      scheduleTone({ freq: 1567.98, start: now + 0.095, duration: 0.24, type: 'sine', peakGain: 0.2 });
      scheduleTone({ freq: 2093.0, start: now + 0.095, duration: 0.18, type: 'triangle', peakGain: 0.05 });
    } else if (kind === 'duplicate') {
      // Subtle neutral double-tap pulse
      scheduleTone({ freq: 587.33, start: now, duration: 0.085, type: 'triangle', peakGain: 0.11 });
      scheduleTone({ freq: 587.33, start: now + 0.11, duration: 0.095, type: 'triangle', peakGain: 0.09 });
    } else {
      // Distinct soft low alert for invalid or wrong-form badge
      scheduleTone({ freq: 311.13, start: now, duration: 0.12, type: 'sine', peakGain: 0.14 });
      scheduleTone({ freq: 233.08, start: now + 0.11, duration: 0.18, type: 'triangle', peakGain: 0.13 });
    }
  } catch {
    // Silently ignore Web Audio errors on unsupported browsers
  }
}

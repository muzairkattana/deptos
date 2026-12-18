import type { DeptForm, DeptSettings, FormRecord } from '../types';
import { computeAttendanceStats } from './attendanceEngine';
import { normalizeAttendanceConfig } from './attendanceSessions';

export interface ExecutiveDigestWorkspaceInput {
  portalId: string;
  workspaceId: string;
  departmentName: string;
  shortCode: string;
  isCentralPortal: boolean;
  forms: DeptForm[];
  records: FormRecord[];
  settings?: DeptSettings;
}

export interface CampusTimelineEvent {
  id: string;
  formId: string;
  portalId: string;
  departmentName: string;
  shortCode: string;
  isCentralPortal: boolean;
  title: string;
  category: string;
  status: DeptForm['status'];
  date: string; // YYYY-MM-DD
  startTime?: string;
  endTime?: string;
  sessionLabel?: string;
  venue: string;
  registrations: number;
  verified: number;
  present: number;
  attendanceRatePct: number;
  feeCollected: number;
  currency: string;
  certificatesIssued: number;
  hasConflict: boolean;
}

export type CampusConflictSeverity = 'high' | 'medium';
export type CampusConflictKind = 'venue_overlap' | 'same_day_crowding';

export interface CampusScheduleConflict {
  id: string;
  kind: CampusConflictKind;
  severity: CampusConflictSeverity;
  date: string;
  venue: string;
  title: string;
  detail: string;
  recommendation: string;
  eventIds: string[];
  departmentsInvolved: string[];
}

export interface DepartmentDigestScorecard {
  portalId: string;
  workspaceId: string;
  departmentName: string;
  shortCode: string;
  isCentralPortal: boolean;
  totalForms: number;
  activeForms: number;
  totalRegistrations: number;
  verifiedRegistrations: number;
  verificationRatePct: number;
  presentCheckIns: number;
  attendanceRatePct: number;
  feeCollected: number;
  certificatesIssued: number;
  conflictCount: number;
}

export interface UniversityExecutiveDigest {
  generatedAt: string;
  totals: {
    totalPortals: number;
    totalForms: number;
    activeForms: number;
    totalRegistrations: number;
    verifiedRegistrations: number;
    verificationRatePct: number;
    totalPresentCheckIns: number;
    avgAttendanceRatePct: number;
    totalFeeCollected: number;
    primaryCurrency: string;
    totalCertificatesIssued: number;
    highConflictCount: number;
    totalConflictCount: number;
  };
  departmentScorecards: DepartmentDigestScorecard[];
  timeline: CampusTimelineEvent[];
  conflicts: CampusScheduleConflict[];
}

function normalizeVenueKey(raw: string): string {
  const clean = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || clean === 'tbd' || clean === 'online' || clean === 'virtual' || clean === 'campus venue') {
    return '';
  }
  return clean;
}

function extractIsoDate(raw?: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const isoMatch = text.match(/(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(text);
  if (Number.isFinite(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return '';
}

function parseTimeToMinutes(hhmm?: string): number | null {
  if (!hhmm) return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function timeRangesOverlap(
  aStart?: string,
  aEnd?: string,
  bStart?: string,
  bEnd?: string
): boolean {
  const s1 = parseTimeToMinutes(aStart);
  const e1 = parseTimeToMinutes(aEnd);
  const s2 = parseTimeToMinutes(bStart);
  const e2 = parseTimeToMinutes(bEnd);
  // If either event has no specific time slots (all-day event), treat same-day venue booking as overlapping
  if (s1 === null || e1 === null || s2 === null || e2 === null) return true;
  return s1 < e2 && s2 < e1;
}

export function detectCampusScheduleConflicts(
  events: CampusTimelineEvent[]
): CampusScheduleConflict[] {
  const activeEvents = events.filter((e) => e.status !== 'Closed' && e.status !== 'Draft' && Boolean(e.date));
  const conflicts: CampusScheduleConflict[] = [];
  const seenPairs = new Set<string>();

  // 1. High-Severity Venue + Date/Time Overlaps across distinct forms
  for (let i = 0; i < activeEvents.length; i++) {
    for (let j = i + 1; j < activeEvents.length; j++) {
      const a = activeEvents[i];
      const b = activeEvents[j];
      if (a.formId === b.formId) continue;
      if (a.date !== b.date) continue;

      const vA = normalizeVenueKey(a.venue);
      const vB = normalizeVenueKey(b.venue);
      if (!vA || !vB) continue;

      const sameVenue = vA === vB || vA.includes(vB) || vB.includes(vA);
      if (!sameVenue) continue;
      if (!timeRangesOverlap(a.startTime, a.endTime, b.startTime, b.endTime)) continue;

      const pairKey = [a.formId, b.formId, a.date, vA].sort().join('|');
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const timeNote =
        a.startTime && b.startTime
          ? ` (${a.startTime}–${a.endTime || '?'} vs ${b.startTime}–${b.endTime || '?'})`
          : '';

      conflicts.push({
        id: `conflict-venue-${pairKey}`,
        kind: 'venue_overlap',
        severity: 'high',
        date: a.date,
        venue: a.venue || b.venue,
        title: `Venue Double-Booking: ${a.venue || b.venue} on ${a.date}`,
        detail: `"${a.title}" (${a.departmentName}) overlaps with "${b.title}" (${b.departmentName})${timeNote}.`,
        recommendation: 'Reassign one event to an alternate seminar hall or shift its time slot.',
        eventIds: [a.id, b.id],
        departmentsInvolved: Array.from(new Set([a.departmentName, b.departmentName])),
      });
    }
  }

  // 2. Medium-Severity Same-Day Cross-Department Crowding (>= 2 different portals on same date)
  const byDate = new Map<string, CampusTimelineEvent[]>();
  for (const ev of activeEvents) {
    const list = byDate.get(ev.date);
    if (list) list.push(ev);
    else byDate.set(ev.date, [ev]);
  }

  for (const [date, dayEvents] of byDate.entries()) {
    const distinctForms = new Map<string, CampusTimelineEvent>();
    for (const ev of dayEvents) {
      if (!distinctForms.has(ev.formId)) distinctForms.set(ev.formId, ev);
    }
    const uniqueEvents = Array.from(distinctForms.values());
    const distinctPortals = Array.from(new Set(uniqueEvents.map((e) => e.departmentName)));

    if (uniqueEvents.length >= 2 && distinctPortals.length >= 2) {
      // Avoid duplicating if the only 2 events are already flagged as a direct venue overlap
      const alreadyAllVenueConflicted =
        uniqueEvents.length === 2 &&
        conflicts.some(
          (c) =>
            c.kind === 'venue_overlap' &&
            c.date === date &&
            c.departmentsInvolved.length === 2 &&
            distinctPortals.every((d) => c.departmentsInvolved.includes(d))
        );
      if (alreadyAllVenueConflicted) continue;

      conflicts.push({
        id: `conflict-day-${date}`,
        kind: 'same_day_crowding',
        severity: 'medium',
        date,
        venue: 'Multiple Campus Venues',
        title: `${uniqueEvents.length} Concurrent Campus Events on ${date}`,
        detail: `${distinctPortals.join(' & ')} have overlapping events scheduled on the same date (${uniqueEvents
          .map((e) => `"${e.title}"`)
          .join(', ')}).`,
        recommendation: 'Coordinate student attendance expectations and shared IT/auditorium staff.',
        eventIds: uniqueEvents.map((e) => e.id),
        departmentsInvolved: distinctPortals,
      });
    }
  }

  return conflicts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1;
    return a.date.localeCompare(b.date);
  });
}

export function computeUniversityExecutiveDigest(
  workspaces: ExecutiveDigestWorkspaceInput[],
  nowIso: string = new Date().toISOString()
): UniversityExecutiveDigest {
  const rawTimeline: CampusTimelineEvent[] = [];
  const scorecards: DepartmentDigestScorecard[] = [];
  let primaryCurrency = 'PKR';

  for (const ws of workspaces) {
    const recordsByForm = new Map<string, FormRecord[]>();
    for (const r of ws.records) {
      const list = recordsByForm.get(r.formId);
      if (list) list.push(r);
      else recordsByForm.set(r.formId, [r]);
    }

    let wsVerified = 0;
    let wsPresent = 0;
    let wsFeeCollected = 0;
    let wsCertsIssued = 0;
    let wsActiveForms = 0;

    for (const form of ws.forms) {
      if (form.status === 'Active') wsActiveForms += 1;
      if (form.paymentConfig?.currency) primaryCurrency = form.paymentConfig.currency;

      const formRecs = recordsByForm.get(form.id) || [];
      const verified = formRecs.filter((r) => r.status === 'Verified').length;
      const att = computeAttendanceStats(formRecs);
      const feeCollected = formRecs.reduce((sum, r) => {
        if (r.payment?.status === 'Paid') return sum + Number(r.payment.amountPaid || 0);
        return sum;
      }, 0);
      const certsIssued = formRecs.filter(
        (r) => r.certificateStatus === 'Sent' || Boolean(r.certificateId)
      ).length;

      wsVerified += verified;
      wsPresent += att.present;
      wsFeeCollected += feeCollected;
      wsCertsIssued += certsIssued;

      const multiCfg = normalizeAttendanceConfig(form);
      if (multiCfg.enabled && multiCfg.sessions.length > 0) {
        for (const sess of multiCfg.sessions) {
          rawTimeline.push({
            id: `${form.id}:${sess.id}`,
            formId: form.id,
            portalId: ws.portalId,
            departmentName: ws.departmentName,
            shortCode: ws.shortCode,
            isCentralPortal: ws.isCentralPortal,
            title: form.title,
            category: form.category || 'Event',
            status: form.status,
            date: extractIsoDate(sess.date) || extractIsoDate(form.deadline),
            startTime: sess.startTime,
            endTime: sess.endTime,
            sessionLabel: sess.label,
            venue: (sess.venue || form.venue || '').trim() || 'Campus Venue',
            registrations: formRecs.length,
            verified,
            present: att.present,
            attendanceRatePct: att.rate,
            feeCollected,
            currency: form.paymentConfig?.currency || primaryCurrency,
            certificatesIssued: certsIssued,
            hasConflict: false,
          });
        }
      } else {
        rawTimeline.push({
          id: `${form.id}:main`,
          formId: form.id,
          portalId: ws.portalId,
          departmentName: ws.departmentName,
          shortCode: ws.shortCode,
          isCentralPortal: ws.isCentralPortal,
          title: form.title,
          category: form.category || 'Event',
          status: form.status,
          date: extractIsoDate(form.deadline) || extractIsoDate(form.openAt) || extractIsoDate(form.createdAt),
          venue: (form.venue || '').trim() || 'Campus Venue',
          registrations: formRecs.length,
          verified,
          present: att.present,
          attendanceRatePct: att.rate,
          feeCollected,
          currency: form.paymentConfig?.currency || primaryCurrency,
          certificatesIssued: certsIssued,
          hasConflict: false,
        });
      }
    }

    const totalRegistrations = ws.records.length;
    scorecards.push({
      portalId: ws.portalId,
      workspaceId: ws.workspaceId,
      departmentName: ws.departmentName,
      shortCode: ws.shortCode,
      isCentralPortal: ws.isCentralPortal,
      totalForms: ws.forms.length,
      activeForms: wsActiveForms,
      totalRegistrations,
      verifiedRegistrations: wsVerified,
      verificationRatePct:
        totalRegistrations > 0 ? Math.round((wsVerified / totalRegistrations) * 100) : 0,
      presentCheckIns: wsPresent,
      attendanceRatePct:
        totalRegistrations > 0 ? Math.round((wsPresent / totalRegistrations) * 100) : 0,
      feeCollected: wsFeeCollected,
      certificatesIssued: wsCertsIssued,
      conflictCount: 0,
    });
  }

  const conflicts = detectCampusScheduleConflicts(rawTimeline);
  const conflictedEventIds = new Set<string>();
  const conflictsByDept = new Map<string, number>();

  for (const c of conflicts) {
    c.eventIds.forEach((id) => conflictedEventIds.add(id));
    c.departmentsInvolved.forEach((d) => {
      conflictsByDept.set(d, (conflictsByDept.get(d) || 0) + 1);
    });
  }

  const timeline = rawTimeline
    .map((ev) => ({
      ...ev,
      hasConflict: conflictedEventIds.has(ev.id),
    }))
    .sort((a, b) => {
      const dateCmp = (a.date || '9999-99-99').localeCompare(b.date || '9999-99-99');
      if (dateCmp !== 0) return dateCmp;
      return (a.startTime || '').localeCompare(b.startTime || '');
    });

  const finalScorecards = scorecards
    .map((sc) => ({
      ...sc,
      conflictCount: conflictsByDept.get(sc.departmentName) || 0,
    }))
    .sort((a, b) => {
      if (a.isCentralPortal !== b.isCentralPortal) return a.isCentralPortal ? -1 : 1;
      if (b.totalRegistrations !== a.totalRegistrations) {
        return b.totalRegistrations - a.totalRegistrations;
      }
      return a.departmentName.localeCompare(b.departmentName);
    });

  const totalForms = finalScorecards.reduce((s, x) => s + x.totalForms, 0);
  const activeForms = finalScorecards.reduce((s, x) => s + x.activeForms, 0);
  const totalRegistrations = finalScorecards.reduce((s, x) => s + x.totalRegistrations, 0);
  const verifiedRegistrations = finalScorecards.reduce((s, x) => s + x.verifiedRegistrations, 0);
  const totalPresentCheckIns = finalScorecards.reduce((s, x) => s + x.presentCheckIns, 0);
  const totalFeeCollected = finalScorecards.reduce((s, x) => s + x.feeCollected, 0);
  const totalCertificatesIssued = finalScorecards.reduce((s, x) => s + x.certificatesIssued, 0);

  return {
    generatedAt: nowIso,
    totals: {
      totalPortals: finalScorecards.length,
      totalForms,
      activeForms,
      totalRegistrations,
      verifiedRegistrations,
      verificationRatePct:
        totalRegistrations > 0 ? Math.round((verifiedRegistrations / totalRegistrations) * 100) : 0,
      totalPresentCheckIns,
      avgAttendanceRatePct:
        totalRegistrations > 0 ? Math.round((totalPresentCheckIns / totalRegistrations) * 100) : 0,
      totalFeeCollected,
      primaryCurrency,
      totalCertificatesIssued,
      highConflictCount: conflicts.filter((c) => c.severity === 'high').length,
      totalConflictCount: conflicts.length,
    },
    departmentScorecards: finalScorecards,
    timeline,
    conflicts,
  };
}

function escapeCsvCell(value: string | number): string {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildExecutiveDigestCsv(digest: UniversityExecutiveDigest): string {
  const headers = [
    'Portal / Department',
    'Code',
    'Total Events',
    'Active Events',
    'Registrations',
    'Verified',
    'Verified %',
    'Checked In',
    'Attendance %',
    `Fee Collected (${digest.totals.primaryCurrency})`,
    'Certificates Issued',
    'Schedule Conflicts',
  ];

  const rows = digest.departmentScorecards.map((sc) =>
    [
      sc.departmentName,
      sc.shortCode,
      sc.totalForms,
      sc.activeForms,
      sc.totalRegistrations,
      sc.verifiedRegistrations,
      `${sc.verificationRatePct}%`,
      sc.presentCheckIns,
      `${sc.attendanceRatePct}%`,
      sc.feeCollected,
      sc.certificatesIssued,
      sc.conflictCount,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

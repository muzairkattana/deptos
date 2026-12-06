import type { DeptForm, FormRecord } from '../types';
import { extractParticipantRegNo, getRecordAttendance } from './attendanceEngine';
import { resolveQuotaFieldIds } from './formQuotas';

export type DepartmentSortMode =
  | 'strength-desc'
  | 'attendance-desc'
  | 'attendance-asc'
  | 'absent-desc'
  | 'name-asc';

export type DepartmentExtractionSource = 'field' | 'data-key' | 'reg-no' | 'unspecified';

export interface ResolvedDepartmentInfo {
  key: string;
  name: string;
  shortCode: string;
  accentColor: string;
  source: DepartmentExtractionSource;
}

export interface DepartmentColorTokens {
  accentHex: string;
  barClass: string;
  softBgClass: string;
  borderClass: string;
  textClass: string;
  codeBgClass: string;
}

export interface DepartmentMetric {
  key: string;
  name: string;
  shortCode: string;
  accentColor: string;
  colorTokens: DepartmentColorTokens;
  strength: number;
  present: number;
  absent: number;
  attendanceRate: number;
  verified: number;
  pending: number;
  flagged: number;
  sharePercent: number;
  qrCheckIns: number;
  manualCheckIns: number;
  recordIds: string[];
}

export interface DepartmentAnalyticsTotals {
  totalStrength: number;
  totalPresent: number;
  totalAbsent: number;
  overallAttendanceRate: number;
  totalVerified: number;
  totalPending: number;
  totalFlagged: number;
  departmentCount: number;
  namedDepartmentCount: number;
  topStrengthDepartment: DepartmentMetric | null;
  topAttendanceDepartment: DepartmentMetric | null;
  lowestAttendanceDepartment: DepartmentMetric | null;
}

export interface DepartmentAnalyticsSummary {
  departments: DepartmentMetric[];
  totals: DepartmentAnalyticsTotals;
  recordDepartmentMap: Record<string, ResolvedDepartmentInfo>;
}

export interface DepartmentRecordGroup {
  department: DepartmentMetric;
  records: FormRecord[];
}

export const UNSPECIFIED_DEPARTMENT_KEY = 'unspecified';
export const UNSPECIFIED_DEPARTMENT_NAME = 'Unspecified Department';

interface CanonicalDepartmentDef {
  key: string;
  name: string;
  shortCode: string;
  aliases: string[];
  regCodes: string[];
}

const CANONICAL_DEPARTMENTS: CanonicalDepartmentDef[] = [
  {
    key: 'computer science',
    name: 'Computer Science',
    shortCode: 'CS',
    aliases: [
      'cs',
      'csc',
      'bcs',
      'bscs',
      'bs cs',
      'bs computer science',
      'computer science',
      'computer sciences',
      'comp sci',
      'computing',
    ],
    regCodes: ['CS', 'BCS', 'BSCS', 'CSC'],
  },
  {
    key: 'software engineering',
    name: 'Software Engineering',
    shortCode: 'SE',
    aliases: [
      'se',
      'swe',
      'bse',
      'bsse',
      'bs se',
      'bs swe',
      'bs software engineering',
      'software engineering',
      'software eng',
      'software',
    ],
    regCodes: ['SE', 'SWE', 'BSE', 'BSSE'],
  },
  {
    key: 'electrical engineering',
    name: 'Electrical Engineering',
    shortCode: 'EE',
    aliases: [
      'ee',
      'bee',
      'bsee',
      'bs ee',
      'electrical engineering',
      'electrical eng',
      'electrical',
      'electronics engineering',
    ],
    regCodes: ['EE', 'BEE', 'BSEE', 'ELE'],
  },
  {
    key: 'telecommunication engineering',
    name: 'Telecommunication Engineering',
    shortCode: 'TE',
    aliases: [
      'te',
      'tel',
      'telecom',
      'telecommunication',
      'telecommunication engineering',
      'telecommunications engineering',
      'telecom engineering',
    ],
    regCodes: ['TE', 'TEL', 'BTE'],
  },
  {
    key: 'artificial intelligence',
    name: 'Artificial Intelligence',
    shortCode: 'AI',
    aliases: [
      'ai',
      'bai',
      'bsai',
      'bs ai',
      'artificial intelligence',
      'bs artificial intelligence',
    ],
    regCodes: ['AI', 'BAI', 'BSAI'],
  },
  {
    key: 'cyber security',
    name: 'Cyber Security',
    shortCode: 'CY',
    aliases: [
      'cy',
      'cys',
      'bcy',
      'bscy',
      'bs cyber security',
      'cyber security',
      'cybersecurity',
      'information security',
    ],
    regCodes: ['CY', 'CYS', 'BCY', 'BSCY'],
  },
  {
    key: 'data science',
    name: 'Data Science',
    shortCode: 'DS',
    aliases: [
      'ds',
      'bds',
      'bsds',
      'bs ds',
      'data science',
      'bs data science',
    ],
    regCodes: ['DS', 'BDS', 'BSDS'],
  },
  {
    key: 'mechanical engineering',
    name: 'Mechanical Engineering',
    shortCode: 'ME',
    aliases: [
      'me',
      'bme',
      'bsme',
      'mechanical engineering',
      'mechanical eng',
      'mechanical',
    ],
    regCodes: ['ME', 'BME', 'BSME'],
  },
  {
    key: 'civil engineering',
    name: 'Civil Engineering',
    shortCode: 'CE',
    aliases: [
      'ce',
      'bce',
      'bsce',
      'civil engineering',
      'civil eng',
      'civil',
    ],
    regCodes: ['CE', 'BCE', 'BSCE'],
  },
  {
    key: 'information technology',
    name: 'Information Technology',
    shortCode: 'IT',
    aliases: [
      'it',
      'bit',
      'bsit',
      'bs it',
      'information technology',
      'info tech',
    ],
    regCodes: ['IT', 'BIT', 'BSIT'],
  },
  {
    key: 'business administration',
    name: 'Business Administration',
    shortCode: 'BBA',
    aliases: [
      'bba',
      'mba',
      'business administration',
      'management sciences',
      'management science',
      'business',
    ],
    regCodes: ['BBA', 'MBA', 'MGT'],
  },
  {
    key: 'mathematics',
    name: 'Mathematics',
    shortCode: 'MATH',
    aliases: ['math', 'maths', 'bs math', 'mathematics', 'applied mathematics'],
    regCodes: ['MATH', 'MTH'],
  },
  {
    key: 'physics',
    name: 'Physics',
    shortCode: 'PHY',
    aliases: ['phy', 'phys', 'bs physics', 'physics'],
    regCodes: ['PHY', 'PHYS'],
  },
  {
    key: 'english',
    name: 'English',
    shortCode: 'ENG',
    aliases: ['eng', 'bs english', 'english', 'english literature'],
    regCodes: ['ENG'],
  },
  {
    key: 'chemistry',
    name: 'Chemistry',
    shortCode: 'CHEM',
    aliases: ['chem', 'bs chemistry', 'chemistry'],
    regCodes: ['CHEM', 'CHM'],
  },
  {
    key: 'architecture',
    name: 'Architecture',
    shortCode: 'ARCH',
    aliases: ['arch', 'b arch', 'architecture'],
    regCodes: ['ARCH', 'ARC'],
  },
];

const ALIAS_LOOKUP = new Map<string, CanonicalDepartmentDef>();
const REGCODE_LOOKUP = new Map<string, CanonicalDepartmentDef>();

for (const def of CANONICAL_DEPARTMENTS) {
  ALIAS_LOOKUP.set(def.key, def);
  for (const alias of def.aliases) {
    ALIAS_LOOKUP.set(alias.toLowerCase(), def);
  }
  for (const code of def.regCodes) {
    REGCODE_LOOKUP.set(code.toUpperCase(), def);
  }
}

/**
 * Refined formal academic palette — high contrast, crisp differentiation across departments
 * without harsh neon or clutter.
 */
const DEPARTMENT_PALETTE: DepartmentColorTokens[] = [
  {
    accentHex: '#1D4ED8',
    barClass: 'bg-blue-700',
    softBgClass: 'bg-blue-50/70',
    borderClass: 'border-blue-200',
    textClass: 'text-blue-800',
    codeBgClass: 'bg-blue-50 text-blue-800 border-blue-200/80',
  },
  {
    accentHex: '#0F766E',
    barClass: 'bg-teal-700',
    softBgClass: 'bg-teal-50/70',
    borderClass: 'border-teal-200',
    textClass: 'text-teal-800',
    codeBgClass: 'bg-teal-50 text-teal-800 border-teal-200/80',
  },
  {
    accentHex: '#4338CA',
    barClass: 'bg-indigo-700',
    softBgClass: 'bg-indigo-50/70',
    borderClass: 'border-indigo-200',
    textClass: 'text-indigo-800',
    codeBgClass: 'bg-indigo-50 text-indigo-800 border-indigo-200/80',
  },
  {
    accentHex: '#B45309',
    barClass: 'bg-amber-700',
    softBgClass: 'bg-amber-50/70',
    borderClass: 'border-amber-200',
    textClass: 'text-amber-800',
    codeBgClass: 'bg-amber-50 text-amber-800 border-amber-200/80',
  },
  {
    accentHex: '#0369A1',
    barClass: 'bg-sky-700',
    softBgClass: 'bg-sky-50/70',
    borderClass: 'border-sky-200',
    textClass: 'text-sky-800',
    codeBgClass: 'bg-sky-50 text-sky-800 border-sky-200/80',
  },
  {
    accentHex: '#6D28D9',
    barClass: 'bg-violet-700',
    softBgClass: 'bg-violet-50/70',
    borderClass: 'border-violet-200',
    textClass: 'text-violet-800',
    codeBgClass: 'bg-violet-50 text-violet-800 border-violet-200/80',
  },
  {
    accentHex: '#BE123C',
    barClass: 'bg-rose-700',
    softBgClass: 'bg-rose-50/70',
    borderClass: 'border-rose-200',
    textClass: 'text-rose-800',
    codeBgClass: 'bg-rose-50 text-rose-800 border-rose-200/80',
  },
  {
    accentHex: '#15803D',
    barClass: 'bg-emerald-700',
    softBgClass: 'bg-emerald-50/70',
    borderClass: 'border-emerald-200',
    textClass: 'text-emerald-800',
    codeBgClass: 'bg-emerald-50 text-emerald-800 border-emerald-200/80',
  },
];

const UNSPECIFIED_COLOR_TOKENS: DepartmentColorTokens = {
  accentHex: '#475569',
  barClass: 'bg-slate-600',
  softBgClass: 'bg-slate-50',
  borderClass: 'border-slate-200',
  textClass: 'text-slate-700',
  codeBgClass: 'bg-slate-100 text-slate-700 border-slate-200',
};

export function getDepartmentColorTokens(departmentKey: string): DepartmentColorTokens {
  if (!departmentKey || departmentKey === UNSPECIFIED_DEPARTMENT_KEY) {
    return UNSPECIFIED_COLOR_TOKENS;
  }
  let hash = 0;
  for (let i = 0; i < departmentKey.length; i += 1) {
    hash = (hash * 31 + departmentKey.charCodeAt(i)) >>> 0;
  }
  return DEPARTMENT_PALETTE[hash % DEPARTMENT_PALETTE.length];
}

function toCleanTitleCase(input: string): string {
  const minorWords = new Set(['of', 'and', 'in', 'for', 'the', 'to', '&']);
  return input
    .split(/\s+/)
    .filter(Boolean)
    .map((word, idx) => {
      if (/^[A-Z0-9]{2,5}$/.test(word)) return word;
      const lower = word.toLowerCase();
      if (idx > 0 && minorWords.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function buildShortCode(name: string): string {
  const stopWords = new Set(['of', 'and', 'in', 'for', 'the', 'department', 'dept', 'bs', 'ms', 'bsc']);
  const words = name
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !stopWords.has(w.toLowerCase()));

  if (words.length === 0) return 'DEPT';
  if (words.length === 1) {
    return words[0].slice(0, 4).toUpperCase();
  }
  return words
    .map((w) => w[0])
    .join('')
    .slice(0, 4)
    .toUpperCase();
}

/**
 * Strips boilerplate prefixes like "Department of ..." or "Dept. of ..."
 * and resolves canonical aliases (e.g., "BSCS", "CS", "Dept of CS" -> "Computer Science").
 */
export function normalizeDepartmentLabel(rawValue: string): {
  key: string;
  name: string;
  shortCode: string;
} | null {
  const cleaned = String(rawValue || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^[,.;:\-_/]+|[,.;:\-_/]+$/g, '');

  if (!cleaned || /^(-+|n\/a|na|none|nil|null|unknown)$/i.test(cleaned)) {
    return null;
  }

  const stripped = cleaned
    .replace(/^(department|dept\.?|faculty|school|discipline)\s+(of\s+)?/i, '')
    .replace(/\s+department$/i, '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const lookupBase = (stripped || cleaned).toLowerCase().replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();
  const compactLookup = lookupBase.replace(/[\s-]+/g, '');

  const canonical =
    ALIAS_LOOKUP.get(lookupBase) ||
    ALIAS_LOOKUP.get(compactLookup) ||
    ALIAS_LOOKUP.get(cleaned.toLowerCase());

  if (canonical) {
    return {
      key: canonical.key,
      name: canonical.name,
      shortCode: canonical.shortCode,
    };
  }

  const displayName = toCleanTitleCase(stripped || cleaned);
  const key = displayName.toLowerCase();
  return {
    key,
    name: displayName,
    shortCode: buildShortCode(displayName),
  };
}

/**
 * Attempts to infer a student's department from common university registration / roll number formats:
 * - Prefix: CS-2026-042, SE-2025-104, EE-2026-011, AI-2026-005
 * - Middle token: 2026-CS-042, FA22-BCS-042, SP23-BSE-019, 22-EE-055
 * - Compact campus code: 22MDSWE104, 22MDCS041, 23MDAI008, 22MDTEL019
 */
export function inferDepartmentFromRegNo(regNo: string): {
  key: string;
  name: string;
  shortCode: string;
} | null {
  const raw = String(regNo || '').trim().toUpperCase();
  if (!raw) return null;

  // 1. Delimited tokens: split on -, /, _, or whitespace
  const tokens = raw.split(/[-/_\s]+/).filter(Boolean);
  for (const token of tokens) {
    const exact = REGCODE_LOOKUP.get(token);
    if (exact) {
      return { key: exact.key, name: exact.name, shortCode: exact.shortCode };
    }
    // Check leading alpha prefix of token (e.g., "CS2026")
    const alphaPrefix = token.match(/^([A-Z]{2,4})\d+$/);
    if (alphaPrefix && REGCODE_LOOKUP.has(alphaPrefix[1])) {
      const def = REGCODE_LOOKUP.get(alphaPrefix[1])!;
      return { key: def.key, name: def.name, shortCode: def.shortCode };
    }
  }

  // 2. Compact campus roll formats like "22MDSWE104", "22MDCS041", "23MDAI009", "24PWCS012"
  const compactMatch = raw.match(/^\d{2,4}[A-Z]{1,3}?([A-Z]{2,4})\d{2,4}$/);
  if (compactMatch) {
    const segment = compactMatch[1];
    // Try longest matching known suffix inside the alpha run
    const alphaRunMatch = raw.match(/^\d{2,4}([A-Z]{2,8})\d{2,4}$/);
    if (alphaRunMatch) {
      const letters = alphaRunMatch[1];
      const sortedCodes = Array.from(REGCODE_LOOKUP.keys()).sort((a, b) => b.length - a.length);
      for (const code of sortedCodes) {
        if (letters === code || letters.endsWith(code)) {
          const def = REGCODE_LOOKUP.get(code)!;
          return { key: def.key, name: def.name, shortCode: def.shortCode };
        }
      }
    }
    if (REGCODE_LOOKUP.has(segment)) {
      const def = REGCODE_LOOKUP.get(segment)!;
      return { key: def.key, name: def.name, shortCode: def.shortCode };
    }
  }

  return null;
}

/**
 * Resolves the department field ID for a given form (aligned with formQuotas.ts).
 */
export function resolveDepartmentFieldId(form?: DeptForm | null): string | null {
  if (!form) return null;
  const quotaIds = resolveQuotaFieldIds(form);
  if (quotaIds.departmentFieldId) return quotaIds.departmentFieldId;

  const fields = Array.isArray(form.fields) ? form.fields : [];
  const fallback = fields.find((f) => {
    const combined = `${f.id} ${f.label}`.toLowerCase();
    if (/\b(university|institution|campus|college)\b/i.test(combined) && !/\b(department|dept)\b/i.test(combined)) {
      return false;
    }
    return /\b(department|dept\.?|discipline|program|programme|degree|branch|major|faculty)\b/i.test(
      combined
    );
  });

  return fallback?.id ?? null;
}

/**
 * Extracts and normalizes the student's academic department from a FormRecord.
 */
export function extractRecordDepartment(
  record: Pick<FormRecord, 'data'>,
  form?: DeptForm | null,
  cachedDepartmentFieldId?: string | null
): ResolvedDepartmentInfo {
  const data = record.data || {};
  const fieldId =
    cachedDepartmentFieldId !== undefined
      ? cachedDepartmentFieldId
      : resolveDepartmentFieldId(form);

  // 1. Explicit department field on the form
  if (fieldId && typeof data[fieldId] === 'string' && data[fieldId].trim()) {
    const normalized = normalizeDepartmentLabel(data[fieldId]);
    if (normalized) {
      return {
        ...normalized,
        accentColor: getDepartmentColorTokens(normalized.key).accentHex,
        source: 'field',
      };
    }
  }

  // 2. Direct scan of record.data keys (helpful for imported spreadsheets / Google Forms)
  for (const [k, v] of Object.entries(data)) {
    if (k.startsWith('__') || typeof v !== 'string' || !v.trim()) continue;
    if (/\b(university|institution|campus|college)\b/i.test(k) && !/(department|dept)/i.test(k)) {
      continue;
    }
    if (/(department|dept|discipline|program|programme|degree|branch|major|faculty)/i.test(k)) {
      const normalized = normalizeDepartmentLabel(v);
      if (normalized) {
        return {
          ...normalized,
          accentColor: getDepartmentColorTokens(normalized.key).accentHex,
          source: 'data-key',
        };
      }
    }
  }

  // 3. Fallback: infer from Registration / Roll Number prefix (e.g., CS-2026-042, 22MDSWE104)
  const regNo = extractParticipantRegNo(record, form);
  if (regNo) {
    const inferred = inferDepartmentFromRegNo(regNo);
    if (inferred) {
      return {
        ...inferred,
        accentColor: getDepartmentColorTokens(inferred.key).accentHex,
        source: 'reg-no',
      };
    }
  }

  // 4. Graceful unspecified bucket
  return {
    key: UNSPECIFIED_DEPARTMENT_KEY,
    name: UNSPECIFIED_DEPARTMENT_NAME,
    shortCode: 'GEN',
    accentColor: UNSPECIFIED_COLOR_TOKENS.accentHex,
    source: 'unspecified',
  };
}

export function sortDepartmentMetrics(
  departments: DepartmentMetric[],
  sortMode: DepartmentSortMode = 'strength-desc'
): DepartmentMetric[] {
  const list = [...departments];
  list.sort((a, b) => {
    // Keep Unspecified Department at the bottom unless sorting strictly by name
    if (sortMode !== 'name-asc') {
      const aUnspec = a.key === UNSPECIFIED_DEPARTMENT_KEY ? 1 : 0;
      const bUnspec = b.key === UNSPECIFIED_DEPARTMENT_KEY ? 1 : 0;
      if (aUnspec !== bUnspec) return aUnspec - bUnspec;
    }

    if (sortMode === 'attendance-desc') {
      if (b.attendanceRate !== a.attendanceRate) return b.attendanceRate - a.attendanceRate;
      if (b.present !== a.present) return b.present - a.present;
      return b.strength - a.strength;
    }
    if (sortMode === 'attendance-asc') {
      if (a.attendanceRate !== b.attendanceRate) return a.attendanceRate - b.attendanceRate;
      if (b.absent !== a.absent) return b.absent - a.absent;
      return b.strength - a.strength;
    }
    if (sortMode === 'absent-desc') {
      if (b.absent !== a.absent) return b.absent - a.absent;
      return b.strength - a.strength;
    }
    if (sortMode === 'name-asc') {
      return a.name.localeCompare(b.name);
    }

    // Default: 'strength-desc'
    if (b.strength !== a.strength) return b.strength - a.strength;
    if (b.present !== a.present) return b.present - a.present;
    return a.name.localeCompare(b.name);
  });
  return list;
}

/**
 * Computes complete department-wise student strength, attendance (present vs absent),
 * verification breakdown, and share analytics for a single form or across multiple forms.
 */
export function computeDepartmentAnalytics(
  records: FormRecord[],
  formsOrForm: DeptForm | DeptForm[] | null,
  options?: { sortMode?: DepartmentSortMode }
): DepartmentAnalyticsSummary {
  const formsById = new Map<string, DeptForm>();
  const deptFieldIdByFormId = new Map<string, string | null>();
  let singleForm: DeptForm | null = null;

  if (Array.isArray(formsOrForm)) {
    for (const f of formsOrForm) {
      formsById.set(f.id, f);
      deptFieldIdByFormId.set(f.id, resolveDepartmentFieldId(f));
    }
  } else if (formsOrForm) {
    singleForm = formsOrForm;
    formsById.set(formsOrForm.id, formsOrForm);
    deptFieldIdByFormId.set(formsOrForm.id, resolveDepartmentFieldId(formsOrForm));
  }

  const buckets = new Map<
    string,
    {
      info: ResolvedDepartmentInfo;
      strength: number;
      present: number;
      absent: number;
      verified: number;
      pending: number;
      flagged: number;
      qrCheckIns: number;
      manualCheckIns: number;
      recordIds: string[];
    }
  >();

  const recordDepartmentMap: Record<string, ResolvedDepartmentInfo> = {};

  let totalPresent = 0;
  let totalVerified = 0;
  let totalPending = 0;
  let totalFlagged = 0;

  for (const rec of records) {
    const form = formsById.get(rec.formId) ?? singleForm;
    const cachedFieldId = form ? deptFieldIdByFormId.get(form.id) ?? null : null;
    const info = extractRecordDepartment(rec, form, cachedFieldId);
    recordDepartmentMap[rec.id] = info;

    let bucket = buckets.get(info.key);
    if (!bucket) {
      bucket = {
        info,
        strength: 0,
        present: 0,
        absent: 0,
        verified: 0,
        pending: 0,
        flagged: 0,
        qrCheckIns: 0,
        manualCheckIns: 0,
        recordIds: [],
      };
      buckets.set(info.key, bucket);
    }

    bucket.strength += 1;
    bucket.recordIds.push(rec.id);

    const att = getRecordAttendance(rec);
    if (att.status === 'Present') {
      bucket.present += 1;
      totalPresent += 1;
      if (att.method === 'qr') bucket.qrCheckIns += 1;
      else bucket.manualCheckIns += 1;
    } else {
      bucket.absent += 1;
    }

    if (rec.status === 'Verified') {
      bucket.verified += 1;
      totalVerified += 1;
    } else if (rec.status === 'Flagged') {
      bucket.flagged += 1;
      totalFlagged += 1;
    } else {
      bucket.pending += 1;
      totalPending += 1;
    }
  }

  const totalStrength = records.length;
  const totalAbsent = Math.max(0, totalStrength - totalPresent);
  const overallAttendanceRate =
    totalStrength > 0 ? Math.round((totalPresent / totalStrength) * 100) : 0;

  const rawDepartments: DepartmentMetric[] = Array.from(buckets.values()).map((b) => ({
    key: b.info.key,
    name: b.info.name,
    shortCode: b.info.shortCode,
    accentColor: b.info.accentColor,
    colorTokens: getDepartmentColorTokens(b.info.key),
    strength: b.strength,
    present: b.present,
    absent: b.absent,
    attendanceRate: b.strength > 0 ? Math.round((b.present / b.strength) * 100) : 0,
    verified: b.verified,
    pending: b.pending,
    flagged: b.flagged,
    sharePercent: totalStrength > 0 ? Math.round((b.strength / totalStrength) * 100) : 0,
    qrCheckIns: b.qrCheckIns,
    manualCheckIns: b.manualCheckIns,
    recordIds: b.recordIds,
  }));

  const departments = sortDepartmentMetrics(rawDepartments, options?.sortMode ?? 'strength-desc');
  const namedDepartments = departments.filter((d) => d.key !== UNSPECIFIED_DEPARTMENT_KEY);
  const rankPool = namedDepartments.length > 0 ? namedDepartments : departments;

  const topStrengthDepartment =
    rankPool.length > 0
      ? [...rankPool].sort((a, b) => b.strength - a.strength || a.name.localeCompare(b.name))[0]
      : null;

  const topAttendanceDepartment =
    rankPool.length > 0
      ? [...rankPool].sort(
          (a, b) =>
            b.attendanceRate - a.attendanceRate ||
            b.present - a.present ||
            b.strength - a.strength
        )[0]
      : null;

  const lowestAttendanceDepartment =
    rankPool.length > 1
      ? [...rankPool].sort(
          (a, b) =>
            a.attendanceRate - b.attendanceRate ||
            b.absent - a.absent ||
            b.strength - a.strength
        )[0]
      : null;

  return {
    departments,
    totals: {
      totalStrength,
      totalPresent,
      totalAbsent,
      overallAttendanceRate,
      totalVerified,
      totalPending,
      totalFlagged,
      departmentCount: departments.length,
      namedDepartmentCount: namedDepartments.length,
      topStrengthDepartment,
      topAttendanceDepartment,
      lowestAttendanceDepartment,
    },
    recordDepartmentMap,
  };
}

/**
 * Groups an already-filtered list of records into clean per-department sections
 * while preserving the order of records within each department.
 */
export function groupRecordsByDepartment(
  records: FormRecord[],
  formsOrForm: DeptForm | DeptForm[] | null,
  sortMode: DepartmentSortMode = 'strength-desc'
): DepartmentRecordGroup[] {
  if (records.length === 0) return [];
  const summary = computeDepartmentAnalytics(records, formsOrForm, { sortMode });
  const recordsByDeptKey = new Map<string, FormRecord[]>();

  for (const rec of records) {
    const deptKey = summary.recordDepartmentMap[rec.id]?.key || UNSPECIFIED_DEPARTMENT_KEY;
    const list = recordsByDeptKey.get(deptKey);
    if (list) list.push(rec);
    else recordsByDeptKey.set(deptKey, [rec]);
  }

  return summary.departments
    .map((department) => ({
      department,
      records: recordsByDeptKey.get(department.key) || [],
    }))
    .filter((group) => group.records.length > 0);
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Builds a formal CSV summary of department-wise student strength & attendance.
 */
export function buildDepartmentSummaryCsv(
  summary: DepartmentAnalyticsSummary,
  scopeLabel = 'All Forms'
): string {
  const headers = [
    'Scope',
    'Department',
    'Code',
    'Total Strength',
    'Present',
    'Absent',
    'Attendance Rate (%)',
    'Share of Total (%)',
    'Verified Records',
    'Pending Records',
    'Flagged Records',
  ];

  const rows = summary.departments.map((d) =>
    [
      scopeLabel,
      d.name,
      d.shortCode,
      d.strength,
      d.present,
      d.absent,
      `${d.attendanceRate}%`,
      `${d.sharePercent}%`,
      d.verified,
      d.pending,
      d.flagged,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  rows.push(
    [
      scopeLabel,
      'TOTAL',
      `${summary.totals.departmentCount} Depts`,
      summary.totals.totalStrength,
      summary.totals.totalPresent,
      summary.totals.totalAbsent,
      `${summary.totals.overallAttendanceRate}%`,
      '100%',
      summary.totals.totalVerified,
      summary.totals.totalPending,
      summary.totals.totalFlagged,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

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
    key: 'chemical engineering',
    name: 'Chemical Engineering',
    shortCode: 'CHE',
    aliases: [
      'che',
      'ch e',
      'bche',
      'bsche',
      'chemical engineering',
      'chemical eng',
      'chemical engg',
    ],
    regCodes: ['CHE', 'BCHE', 'CHM'],
  },
  {
    key: 'industrial engineering',
    name: 'Industrial Engineering',
    shortCode: 'IE',
    aliases: [
      'ie',
      'bie',
      'bsie',
      'industrial engineering',
      'industrial eng',
      'industrial engg',
      'industrial and manufacturing engineering',
    ],
    regCodes: ['IE', 'BIE', 'IME'],
  },
  {
    key: 'mechatronics engineering',
    name: 'Mechatronics Engineering',
    shortCode: 'MTR',
    aliases: [
      'mtr',
      'mte',
      'mechatronics',
      'mechatronics engineering',
      'robotics and mechatronics',
    ],
    regCodes: ['MTR', 'MTE', 'BMTE'],
  },
  {
    key: 'biomedical engineering',
    name: 'Biomedical Engineering',
    shortCode: 'BME',
    aliases: [
      'bme',
      'bm',
      'biomedical',
      'biomedical engineering',
      'bio medical engineering',
    ],
    regCodes: ['BMD', 'BMED'],
  },
  {
    key: 'mining engineering',
    name: 'Mining Engineering',
    shortCode: 'MIN',
    aliases: ['min', 'mining', 'mining engineering'],
    regCodes: ['MIN', 'MNE'],
  },
  {
    key: 'petroleum engineering',
    name: 'Petroleum Engineering',
    shortCode: 'PET',
    aliases: ['pet', 'petroleum', 'petroleum engineering', 'petroleum and gas engineering'],
    regCodes: ['PET', 'PGE'],
  },
  {
    key: 'economics',
    name: 'Economics',
    shortCode: 'ECON',
    aliases: ['econ', 'eco', 'bs economics', 'economics'],
    regCodes: ['ECON', 'ECO'],
  },
  {
    key: 'law',
    name: 'Law',
    shortCode: 'LAW',
    aliases: ['law', 'llb', 'llm', 'shariah and law'],
    regCodes: ['LAW', 'LLB'],
  },
  {
    key: 'pharmacy',
    name: 'Pharmacy',
    shortCode: 'PHRM',
    aliases: ['pharmacy', 'pharm d', 'pharm-d', 'pharmd', 'doctor of pharmacy'],
    regCodes: ['PHRM', 'PHD'],
  },
  {
    key: 'psychology',
    name: 'Psychology',
    shortCode: 'PSY',
    aliases: ['psy', 'psych', 'psychology', 'applied psychology', 'clinical psychology'],
    regCodes: ['PSY'],
  },
  {
    key: 'biotechnology',
    name: 'Biotechnology',
    shortCode: 'BT',
    aliases: ['bt', 'biotech', 'biotechnology', 'bio technology'],
    regCodes: ['BT', 'BIO'],
  },
  {
    key: 'microbiology',
    name: 'Microbiology',
    shortCode: 'MB',
    aliases: ['mb', 'microbiology', 'micro biology'],
    regCodes: ['MB', 'MCB'],
  },
  {
    key: 'education',
    name: 'Education',
    shortCode: 'EDU',
    aliases: ['edu', 'bed', 'b ed', 'education'],
    regCodes: ['EDU', 'BED'],
  },
  {
    key: 'statistics',
    name: 'Statistics',
    shortCode: 'STAT',
    aliases: ['stat', 'stats', 'statistics'],
    regCodes: ['STAT'],
  },
  {
    key: 'islamic studies',
    name: 'Islamic Studies',
    shortCode: 'ISL',
    aliases: ['isl', 'islamiat', 'islamic studies', 'islamic theology'],
    regCodes: ['ISL'],
  },
  {
    key: 'botany',
    name: 'Botany',
    shortCode: 'BOT',
    aliases: ['bot', 'botany'],
    regCodes: ['BOT'],
  },
  {
    key: 'zoology',
    name: 'Zoology',
    shortCode: 'ZOO',
    aliases: ['zoo', 'zoology'],
    regCodes: ['ZOO'],
  },
  {
    key: 'commerce',
    name: 'Commerce',
    shortCode: 'COM',
    aliases: ['com', 'bcom', 'b com', 'commerce', 'accounting and finance', 'accounting & finance'],
    regCodes: ['COM', 'ACF'],
  },
  {
    key: 'architecture',
    name: 'Architecture',
    shortCode: 'ARCH',
    aliases: ['arch', 'b arch', 'architecture', 'architectural engineering'],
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
    if (!REGCODE_LOOKUP.has(code.toUpperCase())) {
      REGCODE_LOOKUP.set(code.toUpperCase(), def);
    }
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
      if (/^[A-Z]{2,5}$/.test(word)) return word;
      const lower = word.toLowerCase();
      if (idx > 0 && minorWords.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function buildShortCode(name: string): string {
  const stopWords = new Set(['of', 'and', 'in', 'for', 'the', 'department', 'dept', 'bs', 'ms', 'bsc']);
  const words = name
    .replace(/[^a-zA-Z\s]/g, ' ')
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

const CNIC_PATTERN = /\b\d{5}[-\s]?\d{7}[-\s]?\d\b/;
const LONG_DIGIT_RUN_PATTERN = /\b\d{6,}\b/;
const PHONE_PATTERN = /(?:\+?\d{1,3}[-\s]?)?\(?\d{3,4}\)?[-\s]?\d{6,8}\b/;
const EMAIL_OR_URL_PATTERN = /@|https?:\/\/|\bwww\./i;

const NON_DEPARTMENT_VALUES = new Set([
  'na',
  'n/a',
  'none',
  'nil',
  'null',
  'unknown',
  'other',
  'others',
  'yes',
  'no',
  'true',
  'false',
  'male',
  'female',
  'student',
  'students',
  'participant',
  'faculty',
  'staff',
  'teacher',
  'morning',
  'evening',
  'regular',
  'self',
  'self finance',
  'open merit',
  'paid',
  'unpaid',
  'pending',
  'verified',
  'flagged',
  'present',
  'absent',
  'pass',
  'fail',
  'test',
  'abc',
  'xyz',
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'semester',
  'section',
  'batch',
  'freshman',
  'sophomore',
  'junior',
  'senior',
]);

/**
 * Academic / departmental keywords that confirm a free-text phrase is genuinely a department
 * even if it is not yet in CANONICAL_DEPARTMENTS.
 */
const ACADEMIC_DEPARTMENT_HINT_REGEX =
  /\b(engineering|engg\.?|science|sciences|technology|tech|computing|computer|software|electrical|electronics|telecom|telecommunication|telecommunications|artificial|intelligence|cyber|security|data|civil|mechanical|chemical|industrial|mechatronics|robotics|biomedical|mining|petroleum|aerospace|architecture|architectural|mathematics|math|physics|chemistry|biology|biotechnology|microbiology|botany|zoology|statistics|english|urdu|arabic|islamic|economics|commerce|business|management|administration|accounting|finance|marketing|law|pharmacy|medicine|medical|nursing|dental|agriculture|forestry|geology|geography|environmental|psychology|sociology|education|politics|political|international|relations|media|journalism|communication|arts|design|textile|metallurgy|materials|energy|power|systems|information|networks)\b/i;

/**
 * Common personal name prefixes, honorifics, patronymics, and surnames that indicate
 * someone entered a person's name instead of a department (when no academic keyword is present).
 */
const PERSON_NAME_INDICATOR_REGEX =
  /^(mr\.?|mrs\.?|ms\.?|miss|dr\.?|prof\.?|engr\.?|muhammad|mohammad|mohammed|muhammed|md\.?|syed|syeda|mian|malik|hafiz|qari|raja|sardar|chaudhry|ch\.?|sheikh|shaikh|s\/o|d\/o|w\/o)\b|\b(s\/o|d\/o|w\/o|son of|daughter of|wife of|bibi|begum)\b/i;

const NON_DEPARTMENT_FIELD_REGEX =
  /\b(cnic|nic|national\s*id|b[\s-]?form|passport|phone|mobile|whatsapp|cell|contact|email|e-mail|father|guardian|mother|roll|reg\.?\s*no|registration|student\s*id|emp\s*id|fee|amount|trx|transaction|receipt|tid|address|city|district|province|dob|birth|age|gender|sex|semester|section|batch|cgpa|gpa|cnic\s*no)\b/i;

const PERSON_NAME_FIELD_REGEX =
  /\b(full\s*name|student\s*name|participant\s*name|candidate\s*name|applicant\s*name|father\s*name|guardian\s*name|first\s*name|last\s*name)\b|^name$/i;

function isNonDepartmentFieldSignature(id: string, label: string): boolean {
  const combined = `${id} ${label}`.toLowerCase().trim();
  const hasExplicitDeptWord =
    /\b(department|dept\.?|discipline|program|programme|faculty|branch|major)\b/i.test(combined);
  if (NON_DEPARTMENT_FIELD_REGEX.test(combined)) {
    return true;
  }
  if (!hasExplicitDeptWord && PERSON_NAME_FIELD_REGEX.test(combined)) {
    return true;
  }
  if (
    /\b(university|institution|institute|campus|college)\b/i.test(combined) &&
    !/\b(department|dept\.?)\b/i.test(combined)
  ) {
    return true;
  }
  return false;
}

/**
 * Looks up whether any clean alphabetic substring/token inside a messy text value
 * matches a canonical department (e.g., "BS Computer Science - 6th Semester" -> Computer Science).
 */
function matchCanonicalDepartmentText(text: string): CanonicalDepartmentDef | null {
  const normalized = text
    .toLowerCase()
    .replace(/[._/\\|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;

  const compact = normalized.replace(/[\s-]+/g, '');
  const exact = ALIAS_LOOKUP.get(normalized) || ALIAS_LOOKUP.get(compact);
  if (exact) return exact;

  // Check degree-prefix stripped form (e.g. "B.Sc. Software Engineering", "BS-AI", "MS CS")
  const withoutDegree = normalized
    .replace(/^(b\.?\s*s\.?\s*c?\.?|b\.?\s*e\.?|m\.?\s*s\.?\s*c?\.?|m\.?\s*e\.?|ph\.?\s*d\.?|bsc|bs|be|ms|msc|ba|ma|associate|diploma)\s*(in\s+|of\s+|-\s*)?/i, '')
    .trim();
  if (withoutDegree && withoutDegree !== normalized) {
    const degCompact = withoutDegree.replace(/[\s-]+/g, '');
    const match = ALIAS_LOOKUP.get(withoutDegree) || ALIAS_LOOKUP.get(degCompact);
    if (match) return match;
  }

  // Match multi-word canonical department names contained cleanly inside a descriptive phrase
  // (e.g., "Computer Science Morning", "Electrical Engineering Power")
  const sortedDefs = [...CANONICAL_DEPARTMENTS].sort((a, b) => b.key.length - a.key.length);
  for (const def of sortedDefs) {
    if (def.key.length >= 6) {
      const escaped = def.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(normalized)) {
        return def;
      }
    }
  }

  return null;
}

/**
 * Normalizes a department label strictly from alphabetic department words.
 * Rejects CNIC numbers, phone numbers, emails, URLs, pure/mixed numeric IDs,
 * status words, and (for free-text inputs) personal-name patterns.
 */
export function normalizeDepartmentLabel(
  rawValue: string,
  options?: { allowUnrecognizedFreeText?: boolean }
): {
  key: string;
  name: string;
  shortCode: string;
} | null {
  const original = String(rawValue || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^[,.;:\-_/]+|[,.;:\-_/]+$/g, '');

  if (!original) return null;

  // 1. Immediately reject CNICs, phone numbers, emails, URLs, and long numeric strings
  if (
    CNIC_PATTERN.test(original) ||
    LONG_DIGIT_RUN_PATTERN.test(original) ||
    PHONE_PATTERN.test(original) ||
    EMAIL_OR_URL_PATTERN.test(original)
  ) {
    return null;
  }

  // Strip parenthetical qualifiers like "(Morning)", "(Evening)", "(6th)", "(2024)"
  // and trailing semester / batch / section qualifiers while keeping alphabetic department words.
  let cleaned = original
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(\d{1,2}(st|nd|rd|th)?\s*(semester|sem\.?|year)|semester\s*\d+|sem\.?\s*\d+|section\s*[a-z0-9]+|batch\s*\d{2,4}|session\s*\d{2,4}([-/]\d{2,4})?|\b20\d{2}\b)\b/gi, ' ')
    .replace(/^(department|dept\.?|faculty|school|discipline|program|programme)\s+(of\s+)?/i, '')
    .replace(/\s+(department|dept\.?)$/i, '')
    .replace(/\s*[-–—|:]+\s*$/g, '')
    .replace(/^\s*[-–—|:]+\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  const lowerCleaned = cleaned.toLowerCase();
  if (NON_DEPARTMENT_VALUES.has(lowerCleaned) || NON_DEPARTMENT_VALUES.has(original.toLowerCase())) {
    return null;
  }

  // 2. Check canonical academic department dictionary first (handles CS, BSCS, SWE, AI, EE, TE, etc.)
  const canonical =
    matchCanonicalDepartmentText(cleaned) || matchCanonicalDepartmentText(original);
  if (canonical) {
    return {
      key: canonical.key,
      name: canonical.name,
      shortCode: canonical.shortCode,
    };
  }

  // 3. Enforce strictly alphabetic words for any custom / non-canonical department label:
  //    - No digits allowed in department names (prevents roll numbers, CNICs, dates, fees, IDs)
  //    - Only alphabetic words and clean connectors (&, /, -, .)
  if (/\d/.test(cleaned)) {
    return null;
  }
  if (!/^[A-Za-z][A-Za-z\s&/.\-']*$/.test(cleaned)) {
    return null;
  }

  const alphaOnly = cleaned.replace(/[^A-Za-z]/g, '');
  if (alphaOnly.length < 2 || cleaned.length > 72) {
    return null;
  }

  // Single-letter or uninformative 2-letter non-canonical tokens are noise
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 1 && alphaOnly.length <= 2) {
    return null;
  }
  if (words.length > 6) {
    return null;
  }

  // 4. Reject obvious personal names unless an explicit academic/department keyword is present
  //    or the value comes from a structured dropdown/radio option (allowUnrecognizedFreeText === true).
  const hasAcademicHint = ACADEMIC_DEPARTMENT_HINT_REGEX.test(cleaned);
  if (!hasAcademicHint && PERSON_NAME_INDICATOR_REGEX.test(cleaned)) {
    return null;
  }
  if (options?.allowUnrecognizedFreeText === false && !hasAcademicHint) {
    return null;
  }

  const displayName = toCleanTitleCase(cleaned);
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
 * Strictly rejects CNICs, phone numbers, emails, and purely numeric strings.
 */
export function inferDepartmentFromRegNo(regNo: string): {
  key: string;
  name: string;
  shortCode: string;
} | null {
  const raw = String(regNo || '').trim().toUpperCase();
  if (!raw) return null;

  // Never parse CNICs, phone numbers, emails, or purely numeric IDs as registration department codes
  if (
    CNIC_PATTERN.test(raw) ||
    EMAIL_OR_URL_PATTERN.test(raw) ||
    !/[A-Z]/.test(raw) ||
    /^\d+[-\s\d]*$/.test(raw)
  ) {
    return null;
  }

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

  return null;
}

/**
 * Resolves the department field ID for a given form, strictly ignoring CNIC, Name, Phone,
 * Email, Roll/Reg No, and University fields.
 */
export function resolveDepartmentFieldId(form?: DeptForm | null): string | null {
  if (!form) return null;
  const fields = Array.isArray(form.fields) ? form.fields : [];

  const quotaIds = resolveQuotaFieldIds(form);
  if (quotaIds.departmentFieldId) {
    const quotaField = fields.find((f) => f.id === quotaIds.departmentFieldId);
    if (quotaField && !isNonDepartmentFieldSignature(quotaField.id, quotaField.label)) {
      return quotaField.id;
    }
  }

  const fallback = fields.find((f) => {
    if (isNonDepartmentFieldSignature(f.id, f.label)) return false;
    const combined = `${f.id} ${f.label}`.toLowerCase();
    return /\b(department|dept\.?|discipline|program|programme|degree|branch|major|faculty)\b/i.test(
      combined
    );
  });

  return fallback?.id ?? null;
}

function collectIdentityCollisionSet(
  record: Pick<FormRecord, 'data'>,
  form?: DeptForm | null
): Set<string> {
  const collisions = new Set<string>();
  const data = record.data || {};
  const add = (val?: string) => {
    const clean = String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (clean.length >= 3) collisions.add(clean);
  };

  if (form?.fields) {
    for (const f of form.fields) {
      if (
        PERSON_NAME_FIELD_REGEX.test(`${f.id} ${f.label}`) ||
        /\b(cnic|nic|phone|mobile|whatsapp|email|father|guardian)\b/i.test(`${f.id} ${f.label}`)
      ) {
        add(data[f.id]);
      }
    }
  }

  for (const [k, v] of Object.entries(data)) {
    if (k.startsWith('__') || typeof v !== 'string') continue;
    if (
      PERSON_NAME_FIELD_REGEX.test(k) ||
      /\b(cnic|nic|phone|mobile|whatsapp|email|father|guardian)\b/i.test(k)
    ) {
      add(v);
    }
  }
  return collisions;
}

function extractStrictStudentRegNo(
  record: Pick<FormRecord, 'data'>,
  form?: DeptForm | null
): string {
  const data = record.data || {};
  if (form?.fields) {
    const regField = form.fields.find((f) => {
      const sig = `${f.id} ${f.label}`.toLowerCase();
      if (/\b(cnic|nic|national\s*id|passport|b[\s-]?form)\b/i.test(sig)) return false;
      return /\b(reg|registration|roll|student\s*id|cms|arid|ag\s*no)\b/i.test(sig);
    });
    if (regField && typeof data[regField.id] === 'string' && data[regField.id].trim()) {
      return data[regField.id].trim();
    }
  }
  const direct =
    data.regNo ||
    data.registrationNo ||
    data.rollNo ||
    data.RegNo ||
    data.rollNumber ||
    data.studentId ||
    '';
  if (direct && !CNIC_PATTERN.test(direct)) return direct.trim();

  // Final safe fallback via attendance helper ONLY if it is not a CNIC
  const fallback = extractParticipantRegNo(record, form);
  if (fallback && !CNIC_PATTERN.test(fallback)) return fallback;
  return '';
}

/**
 * Extracts and normalizes the student's academic department from a FormRecord.
 * Guarantees that CNICs, phone numbers, emails, and student personal names are never
 * mistaken for academic departments.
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
  const collisions = collectIdentityCollisionSet(record, form);

  const isCollisionWithIdentity = (rawVal: string): boolean => {
    const norm = rawVal.trim().toLowerCase().replace(/\s+/g, ' ');
    return Boolean(norm && collisions.has(norm));
  };

  // 1. Explicit department field on the form
  if (fieldId && typeof data[fieldId] === 'string' && data[fieldId].trim()) {
    const rawVal = data[fieldId].trim();
    if (!isCollisionWithIdentity(rawVal)) {
      const formField = form?.fields?.find((f) => f.id === fieldId);
      const isStructuredChoice =
        formField?.type === 'dropdown' || formField?.type === 'radio';
      const normalized = normalizeDepartmentLabel(rawVal, {
        allowUnrecognizedFreeText: isStructuredChoice ? true : undefined,
      });
      if (normalized) {
        return {
          ...normalized,
          accentColor: getDepartmentColorTokens(normalized.key).accentHex,
          source: 'field',
        };
      }
      // If a student accidentally typed their roll number (e.g. "22MDCS041") inside the Department field
      const fromDeptRoll = inferDepartmentFromRegNo(rawVal);
      if (fromDeptRoll) {
        return {
          ...fromDeptRoll,
          accentColor: getDepartmentColorTokens(fromDeptRoll.key).accentHex,
          source: 'reg-no',
        };
      }
    }
  }

  // 2. Direct scan of record.data keys (strictly excluding CNIC, Name, Phone, Email, University keys)
  for (const [k, v] of Object.entries(data)) {
    if (k.startsWith('__') || typeof v !== 'string' || !v.trim()) continue;
    if (isNonDepartmentFieldSignature(k, k)) continue;
    if (/(department|dept|discipline|program|programme|degree|branch|major|faculty)/i.test(k)) {
      if (isCollisionWithIdentity(v)) continue;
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
  const regNo = extractStrictStudentRegNo(record, form);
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
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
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

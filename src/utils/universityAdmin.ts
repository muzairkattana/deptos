import type {
  DepartmentPortalAccount,
  DeptSettings,
  PortalType,
  SocietyCategory,
  UniversityBrandingConfig,
  UniversityRegistryState,
} from '../types';
import { normalizeLegacyBrandShortName, SYSTEM_BRAND_NAME } from './brandingEngine';

export const SOCIETY_CATEGORIES: SocietyCategory[] = [
  'Technical',
  'Cultural',
  'Sports',
  'Literary',
  'Entrepreneurship',
  'Welfare',
  'General',
];

export function getPortalType(
  account?: { portalType?: PortalType } | null
): PortalType {
  return account?.portalType === 'society' ? 'society' : 'department';
}

export function isSocietyPortalAccount(
  account?: { portalType?: PortalType } | null
): boolean {
  return getPortalType(account) === 'society';
}

export function splitPortalsByType(accounts: DepartmentPortalAccount[]): {
  departments: DepartmentPortalAccount[];
  societies: DepartmentPortalAccount[];
} {
  const departments: DepartmentPortalAccount[] = [];
  const societies: DepartmentPortalAccount[] = [];
  for (const acc of accounts) {
    if (isSocietyPortalAccount(acc)) {
      societies.push(acc);
    } else {
      departments.push(acc);
    }
  }
  return { departments, societies };
}

export interface PortalRoleLabels {
  portalType: PortalType;
  unitLabel: string;
  unitPlural: string;
  portalLabel: string;
  headLabel: string;
  coordinatorLabel: string;
  namePlaceholder: string;
  shortCodePlaceholder: string;
  headPlaceholder: string;
  coordinatorPlaceholder: string;
  emailPlaceholder: string;
  logoLabel: string;
}

export function getPortalRoleLabels(portalType: PortalType): PortalRoleLabels {
  if (portalType === 'society') {
    return {
      portalType: 'society',
      unitLabel: 'Society',
      unitPlural: 'Societies',
      portalLabel: 'Society Portal',
      headLabel: 'Faculty Advisor / Patron',
      coordinatorLabel: 'President / General Secretary',
      namePlaceholder: 'e.g., IEEE Student Branch UETM',
      shortCodePlaceholder: 'IEEE',
      headPlaceholder: 'e.g., Dr. Tariq Shah',
      coordinatorPlaceholder: 'e.g., Hamza Ali (President)',
      emailPlaceholder: 'ieee.society@uetmardan.edu.pk',
      logoLabel: 'Society Logo (Optional)',
    };
  }
  return {
    portalType: 'department',
    unitLabel: 'Department',
    unitPlural: 'Departments',
    portalLabel: 'Department Portal',
    headLabel: 'Head of Department (HOD)',
    coordinatorLabel: 'Portal Coordinator',
    namePlaceholder: 'e.g., Department of Electrical Engineering',
    shortCodePlaceholder: 'EE',
    headPlaceholder: 'e.g., Prof. Dr. Salman Khan',
    coordinatorPlaceholder: 'e.g., Engr. Ayesha Siddiqui',
    emailPlaceholder: 'ee.portal@uetmardan.edu.pk',
    logoLabel: 'Department Logo (Optional)',
  };
}

export const DEPT_ACCESS_DOC_PREFIX = 'deptacc_';
export const UNIVERSITY_MASTER_CONFIG_ID = 'university_master';
export const UNIVERSITY_REGISTRY_STORAGE_KEY = 'deptos_university_registry_v1';
export const PRIMARY_DEPARTMENT_ID = 'dept-primary-cs';
export const PRIMARY_DEPT_WORKSPACE_ID = 'ws-primary';
export const UNIVERSITY_LEVEL_PORTAL_ID = 'uni-central';
export const UNIVERSITY_LEVEL_WORKSPACE_ID = 'ws-university-central';

const PBKDF2_ITERATIONS = 60_000;

export function isUniversityLevelPortalId(id: string | null | undefined): boolean {
  return id === UNIVERSITY_LEVEL_PORTAL_ID;
}

/**
 * Normalizes legacy persisted "Central Portal" / "Central University Portal" labels
 * into "University Portal" while leaving any user-customized portal name completely intact.
 */
export function normalizeLegacyCentralPortalName(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return trimmed
    .replace(/\bUniversity\s+Central\s+Portal\b/gi, 'University Portal')
    .replace(/\bCentral\s+University\s+Portal\b/gi, 'University Portal')
    .replace(/\bCentral\s+Portal\b/gi, 'University Portal')
    .replace(/\(\s*Central\s*\)/gi, '(University Portal)')
    .replace(/\bUniversity\s+Central\s+Administration\b/gi, 'University Portal Administration')
    .trim();
}

/**
 * Resolves the active display name for the University Portal, preferring any cloud-synced
 * custom `branding.portalName` and defaulting cleanly to "<University Name> — University Portal".
 */
export function resolveUniversityPortalName(
  branding?: Partial<UniversityBrandingConfig> | null
): string {
  const custom = normalizeLegacyCentralPortalName(branding?.portalName);
  if (custom) return custom;
  const uni = String(branding?.universityName || '').trim();
  return uni ? `${uni} — University Portal` : 'University Portal';
}

/**
 * Resolves a concise label for dropdown badges, active device logs, and header pills.
 */
export function resolveUniversityPortalShortLabel(
  branding?: Partial<UniversityBrandingConfig> | null
): string {
  const custom = normalizeLegacyCentralPortalName(branding?.portalName);
  const uni = String(branding?.universityName || '').trim();
  if (!custom) return 'University Portal';
  if (uni && custom.toLowerCase().startsWith(uni.toLowerCase())) {
    const remainder = custom
      .slice(uni.length)
      .replace(/^[\s—–\-|:,/]+/, '')
      .trim();
    return remainder || 'University Portal';
  }
  return custom;
}

export function createUniversityLevelPortalDescriptor(
  branding: UniversityBrandingConfig
): DepartmentPortalAccount {
  const short = String(branding.universityShortName || 'UNIV')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6) || 'UNIV';
  const year = new Date().getFullYear();
  return {
    id: UNIVERSITY_LEVEL_PORTAL_ID,
    workspaceId: UNIVERSITY_LEVEL_WORKSPACE_ID,
    departmentName: resolveUniversityPortalName(branding),
    shortCode: short,
    refPrefix: `${short}-UNI/${year}`,
    hodName: 'Vice Chancellor / Registrar Office',
    coordinatorName: 'University Administration',
    email: '',
    passwordHash: '',
    passwordSalt: '',
    credentialVersion: 1,
    active: true,
    logoDataUrl: branding.universityLogoDataUrl || '',
    allowCustomDepartmentLogo: false,
    isPrimary: false,
    createdAt: branding.updatedAt || new Date().toISOString(),
    updatedAt: branding.updatedAt || new Date().toISOString(),
  };
}

/**
 * Computes the Firestore /workspaceConfig/{configId} document ID for an isolated portal workspace.
 * Legacy primary workspace keeps `'primary'` for full backward compatibility.
 */
export function getWorkspaceConfigDocId(
  workspaceId: string,
  primaryWorkspaceId = PRIMARY_DEPT_WORKSPACE_ID
): string {
  const clean = String(workspaceId || '').trim();
  if (!clean || clean === primaryWorkspaceId) return 'primary';
  return clean.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'primary';
}

/**
 * Strict workspace isolation filter for forms loaded from shared collections (e.g. /publicForms).
 * Forms without an explicit `workspaceId` belong strictly to the primary workspace (legacy compat).
 */
export function filterItemsByWorkspaceId<T extends { workspaceId?: string }>(
  items: T[],
  activeWorkspaceId: string,
  primaryWorkspaceId = PRIMARY_DEPT_WORKSPACE_ID
): T[] {
  const target = String(activeWorkspaceId || primaryWorkspaceId).trim();
  return items.filter((item) => {
    const itemWs = String(item.workspaceId || '').trim();
    if (!itemWs) {
      return target === primaryWorkspaceId;
    }
    return itemWs === target;
  });
}

/**
 * Strict workspace isolation filter for records: only records belonging to forms
 * owned by the currently active portal workspace are visible.
 */
export function filterRecordsByWorkspaceForms<T extends { formId: string }>(
  records: T[],
  workspaceFormIds: Set<string> | string[]
): T[] {
  const allowed = workspaceFormIds instanceof Set ? workspaceFormIds : new Set(workspaceFormIds);
  if (allowed.size === 0) return [];
  return records.filter((r) => allowed.has(r.formId));
}

const WS_SCOPED_ID_PREFIX = 'wsp_';

/**
 * Encodes a workspace-scoped document ID (valid under ^[a-zA-Z0-9_-]+$) for collections
 * such as /contacts and /notes that do not carry a top-level workspaceId field in Firestore rules.
 */
export function makeWorkspaceScopedDocId(
  workspaceId: string,
  rawId: string,
  primaryWorkspaceId = PRIMARY_DEPT_WORKSPACE_ID
): string {
  const cleanRaw = String(rawId || '').trim();
  const cleanWs = String(workspaceId || primaryWorkspaceId).trim();
  if (cleanWs === primaryWorkspaceId) {
    return cleanRaw;
  }
  const safeWs = cleanWs.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 48) || 'ws';
  const prefix = `${WS_SCOPED_ID_PREFIX}${safeWs}__`;
  if (cleanRaw.startsWith(prefix)) return cleanRaw;
  return `${prefix}${cleanRaw}`.slice(0, 120);
}

/**
 * Checks whether a contact or note ID belongs strictly to the active portal workspace.
 * Unprefixed legacy IDs belong strictly to the primary workspace.
 */
export function belongsToWorkspaceScopedId(
  docId: string,
  activeWorkspaceId: string,
  primaryWorkspaceId = PRIMARY_DEPT_WORKSPACE_ID
): boolean {
  const id = String(docId || '').trim();
  const target = String(activeWorkspaceId || primaryWorkspaceId).trim();
  if (!id.startsWith(WS_SCOPED_ID_PREFIX)) {
    return target === primaryWorkspaceId;
  }
  const safeWs = target.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 48) || 'ws';
  return id.startsWith(`${WS_SCOPED_ID_PREFIX}${safeWs}__`);
}

export function normalizeDepartmentEmail(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .slice(0, 254);
}

export function isValidDepartmentEmail(email: string): boolean {
  const normalized = normalizeDepartmentEmail(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized);
}

export function buildDepartmentShortCode(departmentName: string): string {
  const cleaned = String(departmentName || '')
    .replace(/\b(department|of|and|the|faculty|school|institute)\b/gi, ' ')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim();
  if (!cleaned) return 'DEPT';
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 1) {
    return words[0].slice(0, 4).toUpperCase();
  }
  return words
    .slice(0, 4)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
}

export function buildDepartmentRefPrefix(universityShortName: string, shortCode: string): string {
  const uni = String(universityShortName || 'UNIV')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6);
  const dept = String(shortCode || 'DEPT')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6);
  const year = new Date().getFullYear();
  return `${uni || 'UNIV'}-${dept || 'DEPT'}/${year}`;
}

function generateRandomSuffixHex(byteLength = 3): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('Secure cryptographic random generator is unavailable in this environment.');
  }
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function buildDepartmentWorkspaceId(shortCode: string): string {
  const slug = String(shortCode || 'dept')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 12);
  const suffix = generateRandomSuffixHex(3);
  return `ws-dept-${slug || 'unit'}-${suffix}`;
}

export function buildSocietyShortCode(societyName: string): string {
  const cleaned = String(societyName || '')
    .replace(/\b(society|club|student|branch|chapter|of|and|the|uet|uetm|university)\b/gi, ' ')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim();
  if (!cleaned) return 'SOC';
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 1) {
    return words[0].slice(0, 6).toUpperCase();
  }
  return words
    .slice(0, 4)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
}

export function buildSocietyRefPrefix(universityShortName: string, shortCode: string): string {
  const uni = String(universityShortName || 'UNIV')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6);
  const soc = String(shortCode || 'SOC')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6);
  const year = new Date().getFullYear();
  return `${uni || 'UNIV'}-SOC-${soc || 'CLUB'}/${year}`;
}

export function buildSocietyWorkspaceId(shortCode: string): string {
  const slug = String(shortCode || 'soc')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 12);
  const suffix = generateRandomSuffixHex(3);
  return `ws-soc-${slug || 'club'}-${suffix}`;
}

export function generateDepartmentPasswordSalt(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('Secure cryptographic random generator is unavailable in this environment.');
  }
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(input: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Secure cryptographic hashing is unavailable in this environment.');
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Deterministic Firestore document ID for a department portal login email:
 * `deptacc_<sha256(normalizedEmail).slice(0, 32)>`
 */
export async function computeDepartmentAccessDocId(email: string): Promise<string> {
  const normalized = normalizeDepartmentEmail(email);
  const hash = await sha256Hex(`deptos-dept-email:${normalized}`);
  return `${DEPT_ACCESS_DOC_PREFIX}${hash.slice(0, 32)}`;
}

/**
 * Cryptographic PBKDF2-SHA256 password hashing compatible across browser Web Crypto and Node 20+.
 */
export async function hashDepartmentPassword(password: string, saltHex: string): Promise<string> {
  const secret = String(password || '');
  const salt = String(saltHex || '');
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Browser cryptography support is unavailable for password hashing.');
  }
  const enc = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return Array.from(new Uint8Array(bits))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyDepartmentPassword(
  candidatePassword: string,
  saltHex: string,
  expectedHashHex: string
): Promise<boolean> {
  if (!candidatePassword || !saltHex || !expectedHashHex) return false;
  try {
    const derived = await hashDepartmentPassword(candidatePassword, saltHex);
    if (derived.length !== expectedHashHex.length) return false;
    let diff = 0;
    for (let i = 0; i < derived.length; i += 1) {
      diff |= derived.charCodeAt(i) ^ expectedHashHex.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

export function createDefaultUniversityRegistry(baseSettings: DeptSettings): UniversityRegistryState {
  const now = new Date().toISOString();
  const universityBranding: UniversityBrandingConfig = {
    universityName:
      baseSettings.universityName?.trim() || 'University of Engineering and Technology Mardan',
    universityShortName:
      normalizeLegacyBrandShortName(baseSettings.universityShortName) || SYSTEM_BRAND_NAME,
    tagline: baseSettings.tagline?.trim() || 'Academic Excellence · Research · Innovation',
    address: baseSettings.address?.trim() || 'Charsadda Road, Mardan, Khyber Pakhtunkhwa',
    universityLogoDataUrl: baseSettings.universityLogoDataUrl || '',
    accentColor: baseSettings.accentColor || '#1B3B8C',
    lockBrandingForDepartments: true,
    updatedAt: now,
  };

  return {
    universityBranding,
    departments: [],
    updatedAt: now,
  };
}

/**
 * Removes any department portal from the University Registry (including any legacy
 * primary/default department) so University Super Admins retain full lifecycle control.
 */
export function removeDepartmentFromRegistry(
  registry: UniversityRegistryState,
  deptId: string,
  nowIso: string = new Date().toISOString()
): { nextRegistry: UniversityRegistryState; removed: DepartmentPortalAccount | null } {
  const target = registry.departments.find((d) => d.id === deptId) || null;
  if (!target) {
    return { nextRegistry: registry, removed: null };
  }
  return {
    removed: target,
    nextRegistry: {
      ...registry,
      departments: registry.departments.filter((d) => d.id !== deptId),
      updatedAt: nowIso,
    },
  };
}

/**
 * Applies the official University Logo, Name, Tagline, and Address configured by
 * University Administration onto a Department Portal's settings so every printed
 * PDF report, attendance sheet, verification pass, and certificate carries the
 * official university identity.
 */
export function applyUniversityBrandingToDepartmentSettings(
  deptSettings: DeptSettings,
  uniBranding: UniversityBrandingConfig,
  department?: Partial<DepartmentPortalAccount>
): DeptSettings {
  const next: DeptSettings = {
    ...deptSettings,
    universityName: uniBranding.universityName || deptSettings.universityName,
    universityShortName:
      normalizeLegacyBrandShortName(uniBranding.universityShortName) ||
      normalizeLegacyBrandShortName(deptSettings.universityShortName) ||
      SYSTEM_BRAND_NAME,
    tagline: uniBranding.tagline || deptSettings.tagline,
    address: uniBranding.address || deptSettings.address,
    universityLogoDataUrl: uniBranding.universityLogoDataUrl || deptSettings.universityLogoDataUrl,
    universityBrandingLocked: Boolean(uniBranding.lockBrandingForDepartments),
  };

  if (uniBranding.lockBrandingForDepartments && uniBranding.accentColor) {
    next.accentColor = uniBranding.accentColor;
  }

  if (department) {
    if (department.id) next.departmentId = department.id;
    next.portalType = getPortalType(department);
    if (department.portalType === 'society') {
      next.societyCategory = department.societyCategory || next.societyCategory || 'General';
    } else {
      next.societyCategory = undefined;
    }
    if (department.departmentName) {
      next.departmentName = normalizeLegacyCentralPortalName(department.departmentName);
    }
    if (department.refPrefix) next.refPrefix = department.refPrefix;
    if (department.hodName) next.hodName = department.hodName;
    if (department.coordinatorName) next.adminName = department.coordinatorName;
    if (department.logoDataUrl !== undefined) {
      next.logoDataUrl = department.logoDataUrl || '';
    } else if (!next.logoDataUrl && uniBranding.universityLogoDataUrl) {
      next.logoDataUrl = uniBranding.universityLogoDataUrl;
    }
  } else if (next.departmentId === UNIVERSITY_LEVEL_PORTAL_ID) {
    next.portalType = 'department';
    next.societyCategory = undefined;
    if (uniBranding.portalName?.trim()) {
      next.departmentName = normalizeLegacyCentralPortalName(uniBranding.portalName);
    } else if (next.departmentName) {
      next.departmentName = normalizeLegacyCentralPortalName(next.departmentName);
    }
  }

  return next;
}

export interface DepartmentWorkspaceStats {
  workspaceId: string;
  formsCount: number;
  activeFormsCount: number;
  recordsCount: number;
  verifiedRecordsCount: number;
  staffCount: number;
}

export interface UniversityAnalyticsSummary {
  totalDepartments: number;
  activeDepartments: number;
  pausedDepartments: number;
  configuredPortals: number;
  academicDepartments: number;
  activeAcademicDepartments: number;
  pausedAcademicDepartments: number;
  totalSocieties: number;
  activeSocieties: number;
  pausedSocieties: number;
  configuredSocieties: number;
  totalForms: number;
  departmentForms: number;
  societyForms: number;
  totalRecords: number;
  departmentRecords: number;
  societyRecords: number;
  totalVerifiedRecords: number;
}

export function computeUniversityAnalytics(
  departments: DepartmentPortalAccount[],
  statsByWorkspace: Record<string, DepartmentWorkspaceStats>,
  includeUniversityCentralWorkspace = false
): UniversityAnalyticsSummary {
  let activeDepartments = 0;
  let pausedDepartments = 0;
  let configuredPortals = 0;
  let academicDepartments = 0;
  let activeAcademicDepartments = 0;
  let pausedAcademicDepartments = 0;
  let totalSocieties = 0;
  let activeSocieties = 0;
  let pausedSocieties = 0;
  let configuredSocieties = 0;
  let totalForms = 0;
  let departmentForms = 0;
  let societyForms = 0;
  let totalRecords = 0;
  let departmentRecords = 0;
  let societyRecords = 0;
  let totalVerifiedRecords = 0;

  for (const dept of departments) {
    const isSoc = isSocietyPortalAccount(dept);
    if (dept.active) activeDepartments += 1;
    else pausedDepartments += 1;
    if (dept.email && (dept.passwordHash || dept.hasCredentials)) configuredPortals += 1;

    if (isSoc) {
      totalSocieties += 1;
      if (dept.active) activeSocieties += 1;
      else pausedSocieties += 1;
      if (dept.email && (dept.passwordHash || dept.hasCredentials)) configuredSocieties += 1;
    } else {
      academicDepartments += 1;
      if (dept.active) activeAcademicDepartments += 1;
      else pausedAcademicDepartments += 1;
    }

    const stats = statsByWorkspace[dept.workspaceId];
    if (stats) {
      totalForms += stats.formsCount;
      totalRecords += stats.recordsCount;
      totalVerifiedRecords += stats.verifiedRecordsCount;
      if (isSoc) {
        societyForms += stats.formsCount;
        societyRecords += stats.recordsCount;
      } else {
        departmentForms += stats.formsCount;
        departmentRecords += stats.recordsCount;
      }
    }
  }

  if (includeUniversityCentralWorkspace) {
    const centralStats = statsByWorkspace[UNIVERSITY_LEVEL_WORKSPACE_ID];
    if (centralStats) {
      totalForms += centralStats.formsCount;
      totalRecords += centralStats.recordsCount;
      totalVerifiedRecords += centralStats.verifiedRecordsCount;
    }
  }

  return {
    totalDepartments: departments.length,
    activeDepartments,
    pausedDepartments,
    configuredPortals,
    academicDepartments,
    activeAcademicDepartments,
    pausedAcademicDepartments,
    totalSocieties,
    activeSocieties,
    pausedSocieties,
    configuredSocieties,
    totalForms,
    departmentForms,
    societyForms,
    totalRecords,
    departmentRecords,
    societyRecords,
    totalVerifiedRecords,
  };
}

/**
 * Removes all password hashes and salts from department accounts before writing
 * non-sensitive display metadata to browser localStorage. Login credentials must
 * ALWAYS be verified live against Firebase over an active internet connection.
 */
export function stripCredentialsFromUniversityRegistry(
  registry: UniversityRegistryState
): UniversityRegistryState {
  return {
    ...registry,
    departments: registry.departments.map((d) => ({
      ...d,
      passwordHash: '',
      passwordSalt: '',
    })),
  };
}

export function readLocalUniversityRegistry(): UniversityRegistryState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(UNIVERSITY_REGISTRY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UniversityRegistryState;
    if (!parsed || !parsed.universityBranding || !Array.isArray(parsed.departments)) {
      return null;
    }
    const normalizedShort =
      normalizeLegacyBrandShortName(parsed.universityBranding.universityShortName) ||
      SYSTEM_BRAND_NAME;
    const normalizedPortalName = parsed.universityBranding.portalName
      ? normalizeLegacyCentralPortalName(parsed.universityBranding.portalName)
      : undefined;
    const sanitized: UniversityRegistryState = {
      ...stripCredentialsFromUniversityRegistry(parsed),
      universityBranding: {
        ...parsed.universityBranding,
        universityShortName: normalizedShort,
        ...(normalizedPortalName ? { portalName: normalizedPortalName } : {}),
      },
    };
    // Immediately rewrite if legacy cached password hashes or legacy names existed in localStorage
    if (
      parsed.departments.some((d) => Boolean(d.passwordHash || d.passwordSalt)) ||
      parsed.universityBranding.universityShortName !== normalizedShort ||
      (parsed.universityBranding.portalName || '') !== (normalizedPortalName || '')
    ) {
      try {
        window.localStorage.setItem(UNIVERSITY_REGISTRY_STORAGE_KEY, JSON.stringify(sanitized));
      } catch {
        // Ignore quota errors
      }
    }
    return sanitized;
  } catch {
    return null;
  }
}

export function saveLocalUniversityRegistry(registry: UniversityRegistryState): void {
  if (typeof window === 'undefined') return;
  const sanitized = stripCredentialsFromUniversityRegistry(registry);
  try {
    window.localStorage.setItem(UNIVERSITY_REGISTRY_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors (large logo stays in IndexedDB/Firestore)
    try {
      const compact: UniversityRegistryState = {
        ...sanitized,
        universityBranding: {
          ...sanitized.universityBranding,
          universityLogoDataUrl:
            sanitized.universityBranding.universityLogoDataUrl.length <= 160_000
              ? sanitized.universityBranding.universityLogoDataUrl
              : '',
        },
        departments: sanitized.departments.map((d) => ({
          ...d,
          logoDataUrl: d.logoDataUrl && d.logoDataUrl.length <= 80_000 ? d.logoDataUrl : '',
        })),
      };
      window.localStorage.setItem(UNIVERSITY_REGISTRY_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // Ignore
    }
  }
}

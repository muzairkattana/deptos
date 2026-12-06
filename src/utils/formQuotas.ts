import type {
  DeptForm,
  FormField,
  FormQuotaConfig,
  FormQuotaRule,
  FormRecord,
  LiveQuotaUsageSnapshot,
} from '../types';
import { getCleanFieldOptions } from './formFieldValidation';

export const QUOTA_CONFIG_BRANDING_META_KEY = '__deptosQuotaConfig';
export const QUOTA_COUNTS_BRANDING_META_KEY = '__deptosQuotaCounts';

export interface QuotaDimensionStatus {
  dimension: 'department' | 'university';
  label: string;
  normalizedKey: string;
  used: number;
  limit: number;
  remaining: number;
  full: boolean;
}

export interface QuotaEvaluationResult {
  allowed: boolean;
  blockedBy: 'none' | 'department' | 'university' | 'both';
  message: string;
  departmentStatus: QuotaDimensionStatus | null;
  universityStatus: QuotaDimensionStatus | null;
}

export interface QuotaSummaryRow {
  dimension: 'department' | 'university';
  name: string;
  normalizedKey: string;
  used: number;
  limit: number | null;
  remaining: number | null;
  full: boolean;
  isCustomRule: boolean;
}

export function normalizeQuotaKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[,.;:\-_/]+|[,.;:\-_/]+$/g, '');
}

function sanitizePositiveInt(val: unknown): number | null {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(100_000, Math.floor(n));
}

function sanitizeRules(rules: unknown): FormQuotaRule[] {
  if (!Array.isArray(rules)) return [];
  const seen = new Set<string>();
  const clean: FormQuotaRule[] = [];
  for (const item of rules) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<FormQuotaRule>;
    const name = String(raw.name || '').trim().slice(0, 120);
    const key = normalizeQuotaKey(name);
    const limit = sanitizePositiveInt(raw.limit);
    if (!name || !key || limit === null || seen.has(key)) continue;
    seen.add(key);
    clean.push({ name, limit });
    if (clean.length >= 60) break;
  }
  return clean;
}

export function createDefaultFormQuotaConfig(): FormQuotaConfig {
  return {
    enabled: false,
    enforceDepartment: true,
    enforceUniversity: false,
    defaultDepartmentLimit: 20,
    defaultUniversityLimit: null,
    departmentRules: [],
    universityRules: [],
    departmentFieldId: undefined,
    universityFieldId: undefined,
    fullMessage: '',
  };
}

export function normalizeFormQuotaConfig(raw?: Partial<FormQuotaConfig> | null): FormQuotaConfig {
  const base = createDefaultFormQuotaConfig();
  if (!raw || typeof raw !== 'object') return base;
  return {
    enabled: Boolean(raw.enabled),
    enforceDepartment:
      typeof raw.enforceDepartment === 'boolean' ? raw.enforceDepartment : base.enforceDepartment,
    enforceUniversity:
      typeof raw.enforceUniversity === 'boolean' ? raw.enforceUniversity : base.enforceUniversity,
    defaultDepartmentLimit:
      raw.defaultDepartmentLimit === null || raw.defaultDepartmentLimit === undefined
        ? null
        : sanitizePositiveInt(raw.defaultDepartmentLimit),
    defaultUniversityLimit:
      raw.defaultUniversityLimit === null || raw.defaultUniversityLimit === undefined
        ? null
        : sanitizePositiveInt(raw.defaultUniversityLimit),
    departmentRules: sanitizeRules(raw.departmentRules),
    universityRules: sanitizeRules(raw.universityRules),
    departmentFieldId:
      typeof raw.departmentFieldId === 'string' && raw.departmentFieldId.trim()
        ? raw.departmentFieldId.trim()
        : undefined,
    universityFieldId:
      typeof raw.universityFieldId === 'string' && raw.universityFieldId.trim()
        ? raw.universityFieldId.trim()
        : undefined,
    fullMessage:
      typeof raw.fullMessage === 'string' ? raw.fullMessage.trim().slice(0, 320) : '',
  };
}

export function isQuotaActiveForDimension(
  cfg: FormQuotaConfig,
  dimension: 'department' | 'university'
): boolean {
  if (!cfg.enabled) return false;
  if (dimension === 'department') {
    return (
      cfg.enforceDepartment &&
      (cfg.defaultDepartmentLimit !== null || cfg.departmentRules.length > 0)
    );
  }
  return (
    cfg.enforceUniversity &&
    (cfg.defaultUniversityLimit !== null || cfg.universityRules.length > 0)
  );
}

export function hasAnyActiveQuota(form: DeptForm): boolean {
  const cfg = normalizeFormQuotaConfig(form.quotaConfig);
  return (
    isQuotaActiveForDimension(cfg, 'department') ||
    isQuotaActiveForDimension(cfg, 'university')
  );
}

/**
 * Automatically detects the Department and University field IDs on a form,
 * honoring explicit overrides in quotaConfig if they still exist on the form.
 */
export function resolveQuotaFieldIds(
  form: DeptForm,
  rawConfig?: FormQuotaConfig | null
): { departmentFieldId: string | null; universityFieldId: string | null } {
  const cfg = normalizeFormQuotaConfig(rawConfig ?? form.quotaConfig);
  const fields = Array.isArray(form.fields) ? form.fields : [];

  const hasField = (id?: string) => Boolean(id && fields.some((f) => f.id === id));

  let departmentFieldId: string | null = hasField(cfg.departmentFieldId)
    ? cfg.departmentFieldId!
    : null;
  if (!departmentFieldId) {
    const deptMatch = fields.find((f) => {
      const id = f.id.toLowerCase();
      const label = f.label.toLowerCase();
      const combined = `${id} ${label}`;
      if (/\b(cnic|nic|national\s*id|phone|mobile|whatsapp|email|roll|reg\.?\s*no|registration|student\s*id|father|guardian)\b/i.test(combined)) {
        return false;
      }
      if (/\b(university|institution|campus|college)\b/i.test(combined) && !/\b(department|dept\.?)\b/i.test(combined)) {
        return false;
      }
      return (
        id === 'f_dept' ||
        id === 'f_department' ||
        id.includes('dept') ||
        id.includes('department') ||
        /\b(department|dept\.?|discipline|program|faculty)\b/i.test(label)
      );
    });
    departmentFieldId = deptMatch?.id ?? null;
  }

  let universityFieldId: string | null = hasField(cfg.universityFieldId)
    ? cfg.universityFieldId!
    : null;
  if (!universityFieldId) {
    const uniMatch = fields.find((f) => {
      if (f.id === departmentFieldId) return false;
      const id = f.id.toLowerCase();
      const label = f.label.toLowerCase();
      return (
        id === 'f_uni' ||
        id === 'f_university' ||
        id.includes('university') ||
        id.includes('institution') ||
        id.includes('campus') ||
        /\b(university|institution|institute|college|campus|uni)\b/i.test(label)
      );
    });
    universityFieldId = uniMatch?.id ?? null;
  }

  return { departmentFieldId, universityFieldId };
}

export function extractValueForQuotaField(
  data: Record<string, string> | undefined,
  fieldId: string | null,
  fallbackDimension: 'department' | 'university'
): string {
  if (!data || typeof data !== 'object') return '';
  if (fieldId && typeof data[fieldId] === 'string' && data[fieldId].trim()) {
    return data[fieldId].trim();
  }
  const matcher =
    fallbackDimension === 'department'
      ? /(department|dept)/i
      : /(university|institution|institute|college|campus)/i;
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === 'string' && v.trim() && matcher.test(k)) {
      return v.trim();
    }
  }
  return '';
}

/**
 * Computes normalized submission counts per Department and per University for a form,
 * safely merging live cloud/server snapshots with local records via Math.max so remote
 * visitors never undercount seats.
 */
export function computeQuotaCounts(
  form: DeptForm,
  existingRecords: FormRecord[],
  externalSnapshot?: LiveQuotaUsageSnapshot | null
): LiveQuotaUsageSnapshot {
  const { departmentFieldId, universityFieldId } = resolveQuotaFieldIds(form);
  const formRecords = existingRecords.filter((r) => r.formId === form.id);

  const byDepartment: Record<string, number> = {};
  const byUniversity: Record<string, number> = {};

  for (const rec of formRecords) {
    const deptVal = extractValueForQuotaField(rec.data, departmentFieldId, 'department');
    const deptKey = normalizeQuotaKey(deptVal);
    if (deptKey) {
      byDepartment[deptKey] = (byDepartment[deptKey] || 0) + 1;
    }

    const uniVal = extractValueForQuotaField(rec.data, universityFieldId, 'university');
    const uniKey = normalizeQuotaKey(uniVal);
    if (uniKey) {
      byUniversity[uniKey] = (byUniversity[uniKey] || 0) + 1;
    }
  }

  const snapshot = externalSnapshot ?? form.liveQuotaCounts;
  let total = formRecords.length;
  if (snapshot && typeof snapshot === 'object') {
    total = Math.max(total, Number(snapshot.total) || 0);
    if (snapshot.byDepartment && typeof snapshot.byDepartment === 'object') {
      for (const [rawKey, rawCnt] of Object.entries(snapshot.byDepartment)) {
        const key = normalizeQuotaKey(rawKey);
        const cnt = Math.max(0, Math.floor(Number(rawCnt) || 0));
        if (key && cnt > 0) {
          byDepartment[key] = Math.max(byDepartment[key] || 0, cnt);
        }
      }
    }
    if (snapshot.byUniversity && typeof snapshot.byUniversity === 'object') {
      for (const [rawKey, rawCnt] of Object.entries(snapshot.byUniversity)) {
        const key = normalizeQuotaKey(rawKey);
        const cnt = Math.max(0, Math.floor(Number(rawCnt) || 0));
        if (key && cnt > 0) {
          byUniversity[key] = Math.max(byUniversity[key] || 0, cnt);
        }
      }
    }
  }

  return {
    total,
    byDepartment,
    byUniversity,
    updatedAt: snapshot?.updatedAt,
  };
}

export function getEffectiveLimitForValue(
  cfg: FormQuotaConfig,
  dimension: 'department' | 'university',
  rawValue: string
): number | null {
  if (!isQuotaActiveForDimension(cfg, dimension)) return null;
  const key = normalizeQuotaKey(rawValue);
  if (!key) return null;

  const rules = dimension === 'department' ? cfg.departmentRules : cfg.universityRules;
  const customRule = rules.find((r) => normalizeQuotaKey(r.name) === key);
  if (customRule) return customRule.limit;

  return dimension === 'department' ? cfg.defaultDepartmentLimit : cfg.defaultUniversityLimit;
}

export function evaluateQuotaForSubmission(
  form: DeptForm,
  candidateValues: Record<string, string>,
  existingRecords: FormRecord[],
  externalSnapshot?: LiveQuotaUsageSnapshot | null
): QuotaEvaluationResult {
  const cfg = normalizeFormQuotaConfig(form.quotaConfig);
  if (!cfg.enabled) {
    return {
      allowed: true,
      blockedBy: 'none',
      message: '',
      departmentStatus: null,
      universityStatus: null,
    };
  }

  const counts = computeQuotaCounts(form, existingRecords, externalSnapshot);
  const { departmentFieldId, universityFieldId } = resolveQuotaFieldIds(form, cfg);

  let departmentStatus: QuotaDimensionStatus | null = null;
  if (isQuotaActiveForDimension(cfg, 'department')) {
    const deptVal = extractValueForQuotaField(candidateValues, departmentFieldId, 'department');
    const deptKey = normalizeQuotaKey(deptVal);
    const limit = getEffectiveLimitForValue(cfg, 'department', deptVal);
    if (deptKey && limit !== null) {
      const used = counts.byDepartment[deptKey] || 0;
      const remaining = Math.max(0, limit - used);
      departmentStatus = {
        dimension: 'department',
        label: deptVal,
        normalizedKey: deptKey,
        used,
        limit,
        remaining,
        full: used >= limit,
      };
    }
  }

  let universityStatus: QuotaDimensionStatus | null = null;
  if (isQuotaActiveForDimension(cfg, 'university')) {
    const uniVal = extractValueForQuotaField(candidateValues, universityFieldId, 'university');
    const uniKey = normalizeQuotaKey(uniVal);
    const limit = getEffectiveLimitForValue(cfg, 'university', uniVal);
    if (uniKey && limit !== null) {
      const used = counts.byUniversity[uniKey] || 0;
      const remaining = Math.max(0, limit - used);
      universityStatus = {
        dimension: 'university',
        label: uniVal,
        normalizedKey: uniKey,
        used,
        limit,
        remaining,
        full: used >= limit,
      };
    }
  }

  const deptFull = Boolean(departmentStatus?.full);
  const uniFull = Boolean(universityStatus?.full);

  if (!deptFull && !uniFull) {
    return {
      allowed: true,
      blockedBy: 'none',
      message: '',
      departmentStatus,
      universityStatus,
    };
  }

  const blockedBy: QuotaEvaluationResult['blockedBy'] =
    deptFull && uniFull ? 'both' : deptFull ? 'department' : 'university';

  const customMsg = cfg.fullMessage?.trim();
  let defaultMessage = '';
  if (blockedBy === 'both' && departmentStatus && universityStatus) {
    defaultMessage = `First-come, first-served seat limits reached: both "${departmentStatus.label}" (${departmentStatus.used}/${departmentStatus.limit}) and "${universityStatus.label}" (${universityStatus.used}/${universityStatus.limit}) are now full.`;
  } else if (blockedBy === 'department' && departmentStatus) {
    defaultMessage = `Registrations closed for ${departmentStatus.label}: all ${departmentStatus.limit} first-come, first-served seats for this department have been filled.`;
  } else if (blockedBy === 'university' && universityStatus) {
    defaultMessage = `Registrations closed for ${universityStatus.label}: all ${universityStatus.limit} first-come, first-served seats for this university have been filled.`;
  }

  return {
    allowed: false,
    blockedBy,
    message: customMsg ? `${customMsg} (${defaultMessage})` : defaultMessage,
    departmentStatus,
    universityStatus,
  };
}

/**
 * Returns live per-option seat statuses for dropdown or radio fields mapped to Department or University,
 * allowing the public form to label remaining seats and disable full options cleanly.
 */
export function getFieldQuotaOptionStatuses(
  form: DeptForm,
  field: FormField,
  existingRecords: FormRecord[],
  externalSnapshot?: LiveQuotaUsageSnapshot | null
): Record<string, { used: number; limit: number; remaining: number; full: boolean }> | undefined {
  const cfg = normalizeFormQuotaConfig(form.quotaConfig);
  if (!cfg.enabled) return undefined;
  if (field.type !== 'dropdown' && field.type !== 'radio') return undefined;

  const { departmentFieldId, universityFieldId } = resolveQuotaFieldIds(form, cfg);
  let dimension: 'department' | 'university' | null = null;
  if (field.id === departmentFieldId && isQuotaActiveForDimension(cfg, 'department')) {
    dimension = 'department';
  } else if (field.id === universityFieldId && isQuotaActiveForDimension(cfg, 'university')) {
    dimension = 'university';
  }
  if (!dimension) return undefined;

  const options = getCleanFieldOptions(field.options);
  if (options.length === 0) return undefined;

  const counts = computeQuotaCounts(form, existingRecords, externalSnapshot);
  const bucket = dimension === 'department' ? counts.byDepartment : counts.byUniversity;

  const map: Record<string, { used: number; limit: number; remaining: number; full: boolean }> = {};
  let hasAny = false;
  for (const opt of options) {
    const limit = getEffectiveLimitForValue(cfg, dimension, opt);
    if (limit === null) continue;
    const key = normalizeQuotaKey(opt);
    const used = bucket[key] || 0;
    const remaining = Math.max(0, limit - used);
    map[opt] = { used, limit, remaining, full: used >= limit };
    hasAny = true;
  }

  return hasAny ? map : undefined;
}

/**
 * Determines if every selectable option on a constrained dropdown/radio Department or University field
 * has filled its quota — in which case no new participant can validly apply and the entire form auto-closes.
 */
export function areAllConfiguredQuotasFull(
  form: DeptForm,
  existingRecords: FormRecord[],
  externalSnapshot?: LiveQuotaUsageSnapshot | null
): { allFull: boolean; dimension?: 'department' | 'university' } {
  const cfg = normalizeFormQuotaConfig(form.quotaConfig);
  if (!cfg.enabled) return { allFull: false };

  const { departmentFieldId, universityFieldId } = resolveQuotaFieldIds(form, cfg);
  const checkDimension = (
    fieldId: string | null,
    dimension: 'department' | 'university'
  ): boolean => {
    if (!fieldId || !isQuotaActiveForDimension(cfg, dimension)) return false;
    const field = form.fields.find((f) => f.id === fieldId);
    if (!field || (field.type !== 'dropdown' && field.type !== 'radio')) return false;
    const options = getCleanFieldOptions(field.options);
    if (options.length === 0) return false;
    const statuses = getFieldQuotaOptionStatuses(form, field, existingRecords, externalSnapshot);
    if (!statuses) return false;
    return options.every((opt) => statuses[opt]?.full === true);
  };

  if (checkDimension(departmentFieldId, 'department')) {
    return { allFull: true, dimension: 'department' };
  }
  if (checkDimension(universityFieldId, 'university')) {
    return { allFull: true, dimension: 'university' };
  }
  return { allFull: false };
}

/**
 * Builds summary progress rows for Admin/Public Form quota displays combining
 * configured rules, dropdown options, and any already-registered departments/universities.
 */
export function buildQuotaSummaryRows(
  form: DeptForm,
  existingRecords: FormRecord[],
  dimension: 'department' | 'university',
  externalSnapshot?: LiveQuotaUsageSnapshot | null
): QuotaSummaryRow[] {
  const cfg = normalizeFormQuotaConfig(form.quotaConfig);
  if (!isQuotaActiveForDimension(cfg, dimension)) return [];

  const counts = computeQuotaCounts(form, existingRecords, externalSnapshot);
  const bucket = dimension === 'department' ? counts.byDepartment : counts.byUniversity;
  const rules = dimension === 'department' ? cfg.departmentRules : cfg.universityRules;
  const defaultLimit =
    dimension === 'department' ? cfg.defaultDepartmentLimit : cfg.defaultUniversityLimit;
  const { departmentFieldId, universityFieldId } = resolveQuotaFieldIds(form, cfg);
  const fieldId = dimension === 'department' ? departmentFieldId : universityFieldId;
  const field = fieldId ? form.fields.find((f) => f.id === fieldId) : undefined;

  const displayNames = new Map<string, { name: string; isCustomRule: boolean }>();

  for (const r of rules) {
    const k = normalizeQuotaKey(r.name);
    if (k) displayNames.set(k, { name: r.name, isCustomRule: true });
  }

  if (field && (field.type === 'dropdown' || field.type === 'radio')) {
    for (const opt of getCleanFieldOptions(field.options)) {
      const k = normalizeQuotaKey(opt);
      if (k && !displayNames.has(k)) {
        displayNames.set(k, { name: opt, isCustomRule: false });
      }
    }
  }

  // Include any values already submitted in records
  for (const rec of existingRecords.filter((r) => r.formId === form.id)) {
    const val = extractValueForQuotaField(rec.data, fieldId, dimension);
    const k = normalizeQuotaKey(val);
    if (k && !displayNames.has(k)) {
      displayNames.set(k, { name: val, isCustomRule: false });
    }
  }

  // Include keys present in cloud snapshot even if no local records exist
  for (const [k, cnt] of Object.entries(bucket)) {
    if (cnt > 0 && !displayNames.has(k)) {
      const titled = k
        .split(' ')
        .map((w) => (w.length <= 4 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
        .join(' ');
      displayNames.set(k, { name: titled, isCustomRule: false });
    }
  }

  const rows: QuotaSummaryRow[] = [];
  for (const [key, meta] of displayNames.entries()) {
    const rule = rules.find((r) => normalizeQuotaKey(r.name) === key);
    const limit = rule ? rule.limit : defaultLimit;
    const used = bucket[key] || 0;
    const remaining = limit !== null ? Math.max(0, limit - used) : null;
    rows.push({
      dimension,
      name: meta.name,
      normalizedKey: key,
      used,
      limit,
      remaining,
      full: limit !== null && used >= limit,
      isCustomRule: Boolean(rule),
    });
  }

  rows.sort((a, b) => {
    if (a.full !== b.full) return a.full ? -1 : 1;
    if (b.used !== a.used) return b.used - a.used;
    return a.name.localeCompare(b.name);
  });

  return rows;
}

/**
 * Encodes FormQuotaConfig into a compact string for Firestore publicForms.branding
 * so it works natively with already-deployed Firestore security rules.
 */
export function encodeQuotaConfigMeta(config?: FormQuotaConfig | null): string | null {
  if (!config) return null;
  const clean = normalizeFormQuotaConfig(config);
  if (
    !clean.enabled &&
    clean.departmentRules.length === 0 &&
    clean.universityRules.length === 0 &&
    !clean.fullMessage
  ) {
    return null;
  }
  const encoded = JSON.stringify(clean);
  return encoded.length <= 8000 ? encoded : null;
}

export function extractQuotaConfigFromFormDoc(
  branding: unknown,
  directQuotaConfig?: unknown
): FormQuotaConfig | undefined {
  if (directQuotaConfig && typeof directQuotaConfig === 'object') {
    return normalizeFormQuotaConfig(directQuotaConfig as Partial<FormQuotaConfig>);
  }
  if (branding && typeof branding === 'object') {
    const raw = (branding as Record<string, unknown>)[QUOTA_CONFIG_BRANDING_META_KEY];
    if (typeof raw === 'string' && raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as Partial<FormQuotaConfig>;
        return normalizeFormQuotaConfig(parsed);
      } catch {
        // Ignore malformed metadata
      }
    }
  }
  return undefined;
}

export function encodeQuotaCountsMeta(snapshot?: LiveQuotaUsageSnapshot | null): string | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const trimMap = (input: Record<string, number>) => {
    const out: Record<string, number> = {};
    const entries = Object.entries(input || {})
      .filter(([k, v]) => Boolean(normalizeQuotaKey(k)) && Number(v) > 0)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, 80);
    for (const [k, v] of entries) {
      out[normalizeQuotaKey(k)] = Math.floor(Number(v));
    }
    return out;
  };
  const compact: LiveQuotaUsageSnapshot = {
    total: Math.max(0, Math.floor(Number(snapshot.total) || 0)),
    byDepartment: trimMap(snapshot.byDepartment),
    byUniversity: trimMap(snapshot.byUniversity),
    updatedAt: snapshot.updatedAt || new Date().toISOString(),
  };
  const encoded = JSON.stringify(compact);
  return encoded.length <= 8000 ? encoded : null;
}

export function extractQuotaCountsFromFormDoc(
  branding: unknown,
  directCounts?: unknown
): LiveQuotaUsageSnapshot | undefined {
  const normalizeSnapshot = (raw: unknown): LiveQuotaUsageSnapshot | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const obj = raw as Record<string, unknown>;
    const cleanBucket = (b: unknown): Record<string, number> => {
      if (!b || typeof b !== 'object') return {};
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(b as Record<string, unknown>)) {
        const nk = normalizeQuotaKey(k);
        const n = Math.floor(Number(v) || 0);
        if (nk && n > 0) out[nk] = n;
      }
      return out;
    };
    return {
      total: Math.max(0, Math.floor(Number(obj.total) || 0)),
      byDepartment: cleanBucket(obj.byDepartment),
      byUniversity: cleanBucket(obj.byUniversity),
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
    };
  };

  if (directCounts && typeof directCounts === 'object') {
    return normalizeSnapshot(directCounts);
  }
  if (branding && typeof branding === 'object') {
    const raw = (branding as Record<string, unknown>)[QUOTA_COUNTS_BRANDING_META_KEY];
    if (typeof raw === 'string' && raw.trim()) {
      try {
        return normalizeSnapshot(JSON.parse(raw));
      } catch {
        // Ignore malformed counts
      }
    }
  }
  return undefined;
}

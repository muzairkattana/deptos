/**
 * Universal Per-Column Filter & Sort Engine
 *
 * Powers column-level filtering and sorting for EVERY column on both the
 * Records and Attendance pages:
 *  - Alphabetical order (A–Z / Z–A)
 *  - Sequence numbers (#1, #2, ...)
 *  - Dates (chronological + date range)
 *  - Times (HH:MM / AM-PM chronological + time-of-day range)
 *  - Numerical values (numeric sort + min/max range)
 *  - Departments & categorical options (exact multi-select + alphabetical)
 */

import { parseImportedDateTimeValue } from './importTimestampParser';

export type ColumnFilterKind =
  | 'sequence'
  | 'text'
  | 'number'
  | 'date'
  | 'time'
  | 'datetime'
  | 'department'
  | 'phone'
  | 'status';

export type ColumnSortDirection = 'asc' | 'desc';

export interface ColumnSortSpec {
  columnId: string;
  direction: ColumnSortDirection;
  kind?: ColumnFilterKind;
}

export interface ColumnFilterRule {
  /** Free-text contains filter (case-insensitive) */
  query?: string;
  /** Exact allowed values (multi-select checkboxes) */
  selectedValues?: string[];
  /** Numeric range bounds (inclusive) for number/sequence columns */
  minNumber?: string;
  maxNumber?: string;
  /** Date range bounds (YYYY-MM-DD, inclusive) for date/datetime columns */
  dateFrom?: string;
  dateTo?: string;
  /** Time-of-day range bounds (HH:MM 24h, inclusive) for time/datetime columns */
  timeFrom?: string;
  timeTo?: string;
}

export type ColumnFilterMap = Record<string, ColumnFilterRule>;

export interface FilterableColumnDef<T> {
  id: string;
  label: string;
  kind: ColumnFilterKind;
  /** Raw display string for the cell */
  getValue: (row: T, index: number) => string;
  /** Optional numeric value for sorting/range filtering */
  getNumericValue?: (row: T, index: number) => number | null;
  /** Optional timestamp (ms since epoch) for date/time sorting & filtering */
  getTimestamp?: (row: T, index: number) => number | null;
}

/**
 * Checks whether a single ColumnFilterRule has any active constraints.
 */
export function isColumnFilterActive(rule: ColumnFilterRule | undefined | null): boolean {
  if (!rule) return false;
  if (rule.query && rule.query.trim().length > 0) return true;
  if (Array.isArray(rule.selectedValues) && rule.selectedValues.length > 0) return true;
  if (rule.minNumber !== undefined && rule.minNumber.trim() !== '') return true;
  if (rule.maxNumber !== undefined && rule.maxNumber.trim() !== '') return true;
  if (rule.dateFrom && rule.dateFrom.trim() !== '') return true;
  if (rule.dateTo && rule.dateTo.trim() !== '') return true;
  if (rule.timeFrom && rule.timeFrom.trim() !== '') return true;
  if (rule.timeTo && rule.timeTo.trim() !== '') return true;
  return false;
}

/**
 * Counts how many columns currently have an active filter rule.
 */
export function countActiveColumnFilters(filters: ColumnFilterMap): number {
  let count = 0;
  for (const key of Object.keys(filters)) {
    if (isColumnFilterActive(filters[key])) count += 1;
  }
  return count;
}

/**
 * Infers the best ColumnFilterKind for a dynamic form field based on its
 * field type, label, and sample values.
 */
export function inferColumnFilterKind(
  fieldType: string | undefined,
  label: string,
  sampleValues: string[] = []
): ColumnFilterKind {
  const lowerLabel = (label || '').toLowerCase();
  const lowerType = (fieldType || '').toLowerCase();

  if (lowerType === 'number') return 'number';
  if (lowerType === 'date') return 'date';
  if (lowerType === 'time') return 'time';
  if (lowerType === 'phone' || /\b(phone|mobile|whatsapp|contact|cell|tel)\b/i.test(lowerLabel)) {
    return 'phone';
  }
  if (/\b(department|dept|faculty|program|discipline|branch|school)\b/i.test(lowerLabel)) {
    return 'department';
  }
  if (/\b(timestamp|submitted at|created at|date & time|datetime)\b/i.test(lowerLabel)) {
    return 'datetime';
  }
  if (/\b(time|slot|shift|hour)\b/i.test(lowerLabel) && !/\bdate\b/i.test(lowerLabel)) {
    return 'time';
  }
  if (/\b(checked in|check-in)\b/i.test(lowerLabel)) {
    return 'datetime';
  }
  if (/\b(date|dob|birth|deadline)\b/i.test(lowerLabel)) {
    return 'date';
  }
  if (/\b(cgpa|gpa|marks|score|age|amount|fee|fees|semester|year|rank|serial|seq|count|total|percentage|qty|quantity)\b/i.test(lowerLabel)) {
    // Verify sample values are numeric if available
    const nonEmpty = sampleValues.filter((v) => v.trim() !== '');
    if (nonEmpty.length === 0 || nonEmpty.every((v) => parseNumericValue(v) !== null)) {
      return 'number';
    }
  }

  // Sample-based inference when label is generic
  const nonEmptySamples = sampleValues.map((s) => s.trim()).filter(Boolean).slice(0, 25);
  if (nonEmptySamples.length >= 2) {
    if (nonEmptySamples.every((s) => parseTimeOfDayMinutes(s) !== null && !parseDateKey(s))) {
      return 'time';
    }
    if (nonEmptySamples.every((s) => parseNumericValue(s) !== null && !/^[+0]\d{6,}/.test(s))) {
      return 'number';
    }
  }

  return 'text';
}

/**
 * Extracts a numeric value from a string (supports integers, decimals, currency prefixes,
 * ordinals like "3rd", "5th", or percentages like "87.5%"). Returns null for non-numeric text
 * or international phone numbers starting with '+'.
 */
export function parseNumericValue(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Never treat international phone numbers as plain numbers
  if (trimmed.startsWith('+')) return null;
  // Handle simple ordinals like "1st", "2nd", "3rd", "4th"
  const ordinalMatch = trimmed.match(/^(\d+)(?:st|nd|rd|th)$/i);
  if (ordinalMatch) {
    return Number(ordinalMatch[1]);
  }
  // Strip currency codes/symbols, commas, percent sign
  const cleaned = trimmed
    .replace(/^(?:pkr|rs\.?|usd|\$|€|£)\s*/i, '')
    .replace(/,/g, '')
    .replace(/%$/, '')
    .trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Parses a date or datetime string into a timestamp (ms) using native Date plus
 * DeptOS spreadsheet serial date normalization.
 */
export function parseTimestampValue(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    if (raw > 1e11) return raw; // already epoch ms
    return null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Normalize Excel serial date strings if present
  const imported = parseImportedDateTimeValue(trimmed, { headerHint: 'timestamp' });
  if (imported.detected && imported.iso) {
    const parsedIso = Date.parse(imported.iso);
    if (!Number.isNaN(parsedIso)) return parsedIso;
  }
  const normalized = (imported.detected && imported.display) || trimmed;

  // ISO YYYY-MM-DD (treat as local date to avoid UTC off-by-one)
  const isoDateOnly = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateOnly) {
    const d = new Date(Number(isoDateOnly[1]), Number(isoDateOnly[2]) - 1, Number(isoDateOnly[3]));
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  }

  // DD/MM/YYYY or MM/DD/YYYY with optional time
  const slashMatch = normalized.match(
    /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i
  );
  if (slashMatch) {
    const a = Number(slashMatch[1]);
    const b = Number(slashMatch[2]);
    let year = Number(slashMatch[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    // Disambiguate DD/MM vs MM/DD: if a > 12 it must be day
    const month = a > 12 ? b : a;
    const day = a > 12 ? a : b;
    let hours = slashMatch[4] ? Number(slashMatch[4]) : 0;
    const mins = slashMatch[5] ? Number(slashMatch[5]) : 0;
    const secs = slashMatch[6] ? Number(slashMatch[6]) : 0;
    const meridiem = slashMatch[7]?.toUpperCase();
    if (meridiem === 'PM' && hours < 12) hours += 12;
    if (meridiem === 'AM' && hours === 12) hours = 0;
    const d = new Date(year, month - 1, day, hours, mins, secs);
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  }

  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Extracts local YYYY-MM-DD key from a raw date/datetime string or epoch timestamp.
 */
export function parseDateKey(raw: string | null | undefined, timestamp?: number | null): string | null {
  const ts = timestamp !== undefined && timestamp !== null ? timestamp : parseTimestampValue(raw);
  if (ts === null) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Parses a time-of-day (e.g. "09:30", "2:15 PM", "2026-05-10 14:45:00", or epoch ms)
 * into minutes since midnight [0..1439].
 */
export function parseTimeOfDayMinutes(
  raw: string | null | undefined,
  timestamp?: number | null
): number | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      // Pure time string: "9:30 AM", "14:45", "09:30:15 PM"
      const pureTime = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
      if (pureTime) {
        let h = Number(pureTime[1]);
        const m = Number(pureTime[2]);
        const mer = pureTime[3]?.toUpperCase();
        if (mer === 'PM' && h < 12) h += 12;
        if (mer === 'AM' && h === 12) h = 0;
        if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
          return h * 60 + m;
        }
      }
      // Embedded time inside datetime string
      const embeddedTime = trimmed.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?\b/i);
      if (embeddedTime) {
        let h = Number(embeddedTime[1]);
        const m = Number(embeddedTime[2]);
        const mer = embeddedTime[3]?.toUpperCase();
        if (mer === 'PM' && h < 12) h += 12;
        if (mer === 'AM' && h === 12) h = 0;
        if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
          return h * 60 + m;
        }
      }
    }
  }

  const ts = timestamp !== undefined && timestamp !== null ? timestamp : parseTimestampValue(raw);
  if (ts !== null) {
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) {
      return d.getHours() * 60 + d.getMinutes();
    }
  }

  return null;
}

/**
 * Collects sorted unique display values for a column (used for dropdown multi-select).
 */
export function getUniqueColumnValues<T>(
  rows: readonly T[],
  col: FilterableColumnDef<T>,
  limit = 120
): string[] {
  const seen = new Set<string>();
  for (let i = 0; i < rows.length; i += 1) {
    const val = (col.getValue(rows[i], i) || '').trim();
    if (val) {
      seen.add(val);
      if (seen.size >= limit) break;
    }
  }
  const values = Array.from(seen);
  if (col.kind === 'number' || col.kind === 'sequence') {
    values.sort((a, b) => {
      const na = parseNumericValue(a);
      const nb = parseNumericValue(b);
      if (na !== null && nb !== null) return na - nb;
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    });
  } else {
    values.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  }
  return values;
}

/**
 * Evaluates whether a row matches all active per-column filter rules.
 */
export function matchesColumnFilters<T>(
  row: T,
  index: number,
  columns: readonly FilterableColumnDef<T>[],
  filters: ColumnFilterMap
): boolean {
  for (const col of columns) {
    const rule = filters[col.id];
    if (!isColumnFilterActive(rule)) continue;

    const rawVal = (col.getValue(row, index) || '').trim();
    const lowerVal = rawVal.toLowerCase();

    // 1. Free-text query
    if (rule.query && rule.query.trim()) {
      const needle = rule.query.trim().toLowerCase();
      if (!lowerVal.includes(needle)) return false;
    }

    // 2. Exact multi-select values
    if (rule.selectedValues && rule.selectedValues.length > 0) {
      const allowedSet = new Set(rule.selectedValues.map((v) => v.trim().toLowerCase()));
      if (!allowedSet.has(lowerVal)) return false;
    }

    // 3. Numeric range (for number / sequence columns)
    const hasMin = rule.minNumber !== undefined && rule.minNumber.trim() !== '';
    const hasMax = rule.maxNumber !== undefined && rule.maxNumber.trim() !== '';
    if (hasMin || hasMax) {
      const rowNum =
        col.getNumericValue !== undefined
          ? col.getNumericValue(row, index)
          : parseNumericValue(rawVal);
      if (rowNum === null) return false;
      if (hasMin) {
        const minN = Number(rule.minNumber);
        if (Number.isFinite(minN) && rowNum < minN) return false;
      }
      if (hasMax) {
        const maxN = Number(rule.maxNumber);
        if (Number.isFinite(maxN) && rowNum > maxN) return false;
      }
    }

    // 4. Date range (YYYY-MM-DD)
    const hasDateFrom = Boolean(rule.dateFrom && rule.dateFrom.trim());
    const hasDateTo = Boolean(rule.dateTo && rule.dateTo.trim());
    if (hasDateFrom || hasDateTo) {
      const ts = col.getTimestamp ? col.getTimestamp(row, index) : null;
      const dateKey = parseDateKey(rawVal, ts);
      if (!dateKey) return false;
      if (hasDateFrom && dateKey < rule.dateFrom!.trim()) return false;
      if (hasDateTo && dateKey > rule.dateTo!.trim()) return false;
    }

    // 5. Time-of-day range (HH:MM)
    const hasTimeFrom = Boolean(rule.timeFrom && rule.timeFrom.trim());
    const hasTimeTo = Boolean(rule.timeTo && rule.timeTo.trim());
    if (hasTimeFrom || hasTimeTo) {
      const ts = col.getTimestamp ? col.getTimestamp(row, index) : null;
      const rowMins = parseTimeOfDayMinutes(rawVal, ts);
      if (rowMins === null) return false;
      if (hasTimeFrom) {
        const fromMins = parseTimeOfDayMinutes(rule.timeFrom!.trim());
        if (fromMins !== null && rowMins < fromMins) return false;
      }
      if (hasTimeTo) {
        const toMins = parseTimeOfDayMinutes(rule.timeTo!.trim());
        if (toMins !== null && rowMins > toMins) return false;
      }
    }
  }

  return true;
}

/**
 * Applies per-column filters AND optional per-column sorting to any dataset.
 * Preserves original row indices for sequence numbers before filtering/sorting.
 */
export function applyColumnFiltersAndSort<T>(
  rows: readonly T[],
  columns: readonly FilterableColumnDef<T>[],
  filters: ColumnFilterMap,
  sort: ColumnSortSpec | null
): T[] {
  const indexed = rows.map((row, idx) => ({ row, idx }));

  const filtered = indexed.filter(({ row, idx }) =>
    matchesColumnFilters(row, idx, columns, filters)
  );

  if (!sort) {
    return filtered.map((item) => item.row);
  }

  const sortCol = columns.find((c) => c.id === sort.columnId);
  if (!sortCol) {
    return filtered.map((item) => item.row);
  }

  const kind = sort.kind || sortCol.kind;
  const dir = sort.direction === 'desc' ? -1 : 1;

  filtered.sort((a, b) => {
    const valA = (sortCol.getValue(a.row, a.idx) || '').trim();
    const valB = (sortCol.getValue(b.row, b.idx) || '').trim();

    // Always push empty cells to the bottom regardless of asc/desc
    const emptyA = valA === '';
    const emptyB = valB === '';
    if (emptyA && emptyB) return a.idx - b.idx;
    if (emptyA) return 1;
    if (emptyB) return -1;

    if (kind === 'sequence' || kind === 'number') {
      const numA = sortCol.getNumericValue ? sortCol.getNumericValue(a.row, a.idx) : parseNumericValue(valA);
      const numB = sortCol.getNumericValue ? sortCol.getNumericValue(b.row, b.idx) : parseNumericValue(valB);
      if (numA !== null && numB !== null && numA !== numB) {
        return (numA - numB) * dir;
      }
    }

    if (kind === 'date' || kind === 'datetime') {
      const tsA = sortCol.getTimestamp ? sortCol.getTimestamp(a.row, a.idx) : parseTimestampValue(valA);
      const tsB = sortCol.getTimestamp ? sortCol.getTimestamp(b.row, b.idx) : parseTimestampValue(valB);
      if (tsA !== null && tsB !== null && tsA !== tsB) {
        return (tsA - tsB) * dir;
      }
    }

    if (kind === 'time') {
      const tsA = sortCol.getTimestamp ? sortCol.getTimestamp(a.row, a.idx) : null;
      const tsB = sortCol.getTimestamp ? sortCol.getTimestamp(b.row, b.idx) : null;
      const minA = parseTimeOfDayMinutes(valA, tsA);
      const minB = parseTimeOfDayMinutes(valB, tsB);
      if (minA !== null && minB !== null && minA !== minB) {
        return (minA - minB) * dir;
      }
    }

    const cmp = valA.localeCompare(valB, undefined, { numeric: true, sensitivity: 'base' });
    if (cmp !== 0) return cmp * dir;
    return a.idx - b.idx;
  });

  return filtered.map((item) => item.row);
}

/**
 * Returns human-friendly sort labels tailored to the column data type.
 */
export function getColumnSortLabels(kind: ColumnFilterKind): { asc: string; desc: string } {
  switch (kind) {
    case 'sequence':
    case 'number':
      return { asc: 'Lowest → Highest', desc: 'Highest → Lowest' };
    case 'date':
    case 'datetime':
      return { asc: 'Oldest → Newest', desc: 'Newest → Oldest' };
    case 'time':
      return { asc: 'Earliest → Latest', desc: 'Latest → Earliest' };
    case 'department':
    case 'text':
    case 'status':
    case 'phone':
    default:
      return { asc: 'A → Z', desc: 'Z → A' };
  }
}

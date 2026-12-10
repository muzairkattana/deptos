export type DetectedDateTimeKind = 'datetime' | 'date' | 'time';

export interface ParsedImportedDateTime {
  detected: boolean;
  display: string;
  iso?: string;
  hasTime: boolean;
  kind?: DetectedDateTimeKind;
}

export interface ParseDateTimeOptions {
  headerHint?: string;
  isExcelDateFormat?: boolean;
  preferredDayFirst?: boolean;
}

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const MONTH_LOOKUP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

// Valid Excel 1900-system serial day range: 1950-01-01 (18264) to 2100-01-01 (73050)
const EXCEL_MIN_SERIAL = 18264;
const EXCEL_MAX_SERIAL = 73050;
const EXCEL_EPOCH_OFFSET_DAYS = 25569; // 1970-01-01 in Excel serial days

const NON_DATE_HEADER_RE =
  /\b(cnic|nic|phone|mobile|whatsapp|contact|cell|fee|amount|price|cost|salary|cgpa|gpa|marks|score|percentage|roll|reg\s*no|registration\s*(no|num|number)|semester|age|serial|sr\.?\s*no|s\.?\s*no|count|qty|quantity|batch|postal|zip|pin|code|room|seat)\b/i;

const TIMESTAMP_HEADER_RE =
  /\b(timestamp|time\s*stamp|submitted\s*at|submitted_at|submission\s*time|submission\s*date\s*&?\s*time|created\s*at|created_at|updated\s*at|updated_at|recorded\s*at|registered\s*at|entry\s*time|date\s*(?:&|and)\s*time|datetime|date_time|check[\s-]*in\s*time|marked\s*at|paid\s*at|responded\s*at|response\s*time)\b/i;

const DATE_ONLY_HEADER_RE =
  /\b(date|dob|date\s*of\s*birth|birth\s*date|birthday|issue\s*date|event\s*date|reg(?:istration)?\s*date|payment\s*date|submission\s*date|joining\s*date|start\s*date|end\s*date|valid\s*until|expiry)\b/i;

const TIME_ONLY_HEADER_RE =
  /\b(start\s*time|end\s*time|arrival\s*time|departure\s*time|slot\s*time|session\s*time|time\s*slot|^time$)\b/i;

export function isNonDateColumnHeader(header?: string): boolean {
  const h = String(header || '').trim();
  if (!h) return false;
  if (TIMESTAMP_HEADER_RE.test(h)) return false;
  return NON_DATE_HEADER_RE.test(h);
}

export function isTimestampColumnHeader(header?: string): boolean {
  const h = String(header || '').trim();
  if (!h) return false;
  return TIMESTAMP_HEADER_RE.test(h);
}

export function isDateOnlyColumnHeader(header?: string): boolean {
  const h = String(header || '').trim();
  if (!h) return false;
  if (TIMESTAMP_HEADER_RE.test(h)) return false;
  return DATE_ONLY_HEADER_RE.test(h);
}

export function isTimeOnlyColumnHeader(header?: string): boolean {
  const h = String(header || '').trim();
  if (!h) return false;
  if (TIMESTAMP_HEADER_RE.test(h)) return false;
  return TIME_ONLY_HEADER_RE.test(h);
}

export function isAnyDateOrTimeHeader(header?: string): boolean {
  return (
    isTimestampColumnHeader(header) ||
    isDateOnlyColumnHeader(header) ||
    isTimeOnlyColumnHeader(header)
  );
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2150 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function formatTimeParts(hours: number, minutes: number, seconds = 0): string {
  const h24 = ((Math.floor(hours) % 24) + 24) % 24;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const m = pad2(minutes);
  const s = Math.floor(seconds);
  return s > 0 ? `${h12}:${m}:${pad2(s)} ${period}` : `${h12}:${m} ${period}`;
}

export function formatDateParts(year: number, month: number, day: number): string {
  const mon = MONTH_SHORT[month - 1] || String(month);
  return `${pad2(day)} ${mon} ${year}`;
}

export function formatDateTimeParts(parts: {
  year: number;
  month: number;
  day: number;
  hours?: number;
  minutes?: number;
  seconds?: number;
  hasTime: boolean;
}): { display: string; iso: string } {
  const dateLabel = formatDateParts(parts.year, parts.month, parts.day);
  if (!parts.hasTime) {
    const localDate = new Date(parts.year, parts.month - 1, parts.day, 0, 0, 0, 0);
    return {
      display: dateLabel,
      iso: Number.isNaN(localDate.getTime()) ? '' : localDate.toISOString(),
    };
  }
  const hours = parts.hours ?? 0;
  const minutes = parts.minutes ?? 0;
  const seconds = parts.seconds ?? 0;
  const timeLabel = formatTimeParts(hours, minutes, seconds);
  const localDate = new Date(parts.year, parts.month - 1, parts.day, hours, minutes, seconds, 0);
  return {
    display: `${dateLabel}, ${timeLabel}`,
    iso: Number.isNaN(localDate.getTime()) ? '' : localDate.toISOString(),
  };
}

export interface ExcelDateParts {
  year: number;
  month: number;
  day: number;
  hours: number;
  minutes: number;
  seconds: number;
  hasTime: boolean;
}

/**
 * Converts an Excel 1900-system serial number (e.g. 46352.94001575232)
 * into exact wall-clock date & time parts without timezone drift.
 */
export function excelSerialToDateParts(serial: number): ExcelDateParts | null {
  if (!Number.isFinite(serial)) return null;
  if (serial < EXCEL_MIN_SERIAL || serial > EXCEL_MAX_SERIAL) return null;

  const totalSeconds = Math.round((serial - EXCEL_EPOCH_OFFSET_DAYS) * 86400);
  const utc = new Date(totalSeconds * 1000);
  if (Number.isNaN(utc.getTime())) return null;

  const frac = Math.abs(serial - Math.trunc(serial));
  // Treat a fractional day >= 0.5 second as having an explicit time component
  const hasTime = frac >= 0.5 / 86400;

  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
    hours: utc.getUTCHours(),
    minutes: utc.getUTCMinutes(),
    seconds: utc.getUTCSeconds(),
    hasTime,
  };
}

function excelTimeFractionToParts(fraction: number): { hours: number; minutes: number; seconds: number } | null {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction >= 1) return null;
  const totalSeconds = Math.round(fraction * 86400) % 86400;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return { hours, minutes, seconds };
}

function looksLikeFractionalExcelSerialString(raw: string): boolean {
  // Matches 5-digit Excel serial with high-precision fractional day like 46352.94001575232
  if (!/^\d{5}\.\d{3,}$/.test(raw)) return false;
  const n = Number(raw);
  return Number.isFinite(n) && n >= EXCEL_MIN_SERIAL && n <= EXCEL_MAX_SERIAL;
}

function parseTimeComponent(timeStr: string): { hours: number; minutes: number; seconds: number } | null {
  const m = timeStr
    .trim()
    .match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(am|pm)?$/i);
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = Number(m[2]);
  const seconds = m[3] ? Number(m[3]) : 0;
  const meridiem = m[4]?.toLowerCase();

  if (minutes > 59 || seconds > 59) return null;
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    if (meridiem === 'pm' && hours !== 12) hours += 12;
    if (meridiem === 'am' && hours === 12) hours = 0;
  } else if (hours > 23) {
    return null;
  }
  return { hours, minutes, seconds };
}

function normalizeTwoDigitYear(y: number): number {
  if (y >= 100) return y;
  return y >= 50 ? 1900 + y : 2000 + y;
}

/**
 * Inspects a sample of string values from a column to determine whether
 * ambiguous numeric dates like 04/07/2026 are DD/MM/YYYY or MM/DD/YYYY.
 */
export function detectColumnDayFirst(values: unknown[]): boolean {
  let dmyVotes = 0;
  let mdyVotes = 0;
  for (const raw of values) {
    const s = String(raw ?? '').trim();
    const m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})\b/);
    if (!m) continue;
    const first = Number(m[1]);
    const second = Number(m[2]);
    if (first > 12 && second <= 12) dmyVotes += 1;
    else if (second > 12 && first <= 12) mdyVotes += 1;
  }
  if (dmyVotes > mdyVotes) return true;
  if (mdyVotes > dmyVotes) return false;
  return false; // Default to Google Forms / Sheets MDY when completely ambiguous
}

/**
 * Auto-detects and normalizes dates, timestamps, and Excel serial values
 * across Excel (.xlsx/.xls), CSV, TSV, and Google Sheets exports.
 */
export function parseImportedDateTimeValue(
  raw: unknown,
  options: ParseDateTimeOptions = {}
): ParsedImportedDateTime {
  const { headerHint, isExcelDateFormat = false, preferredDayFirst = false } = options;

  if (raw === null || raw === undefined) {
    return { detected: false, display: '', hasTime: false };
  }

  const headerIsTimestamp = isTimestampColumnHeader(headerHint);
  const headerIsDateOnly = isDateOnlyColumnHeader(headerHint);
  const headerIsTimeOnly = isTimeOnlyColumnHeader(headerHint);
  const headerIsDateLike = headerIsTimestamp || headerIsDateOnly || headerIsTimeOnly;
  const headerBlocked = !isExcelDateFormat && isNonDateColumnHeader(headerHint);

  // 1. Native JS Date instance (e.g. XLSX cellDates: true)
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const hours = raw.getHours();
    const minutes = raw.getMinutes();
    const seconds = raw.getSeconds();
    const hasTime = headerIsTimestamp || (!headerIsDateOnly && (hours !== 0 || minutes !== 0 || seconds !== 0));
    if (headerIsTimeOnly) {
      return {
        detected: true,
        display: formatTimeParts(hours, minutes, seconds),
        iso: raw.toISOString(),
        hasTime: true,
        kind: 'time',
      };
    }
    const formatted = formatDateTimeParts({
      year: raw.getFullYear(),
      month: raw.getMonth() + 1,
      day: raw.getDate(),
      hours,
      minutes,
      seconds,
      hasTime,
    });
    return {
      detected: true,
      display: formatted.display,
      iso: formatted.iso,
      hasTime,
      kind: hasTime ? 'datetime' : 'date',
    };
  }

  // 2. Numeric Excel serial (number)
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (headerBlocked) {
      return { detected: false, display: String(raw), hasTime: false };
    }
    // Pure time fraction (0 <= x < 1)
    if (raw >= 0 && raw < 1 && (isExcelDateFormat || headerIsTimeOnly)) {
      const t = excelTimeFractionToParts(raw);
      if (t) {
        return {
          detected: true,
          display: formatTimeParts(t.hours, t.minutes, t.seconds),
          hasTime: true,
          kind: 'time',
        };
      }
    }
    const hasFraction = Math.abs(raw - Math.trunc(raw)) >= 0.5 / 86400;
    const fractionalSerialLooksTimestamp =
      hasFraction && raw >= EXCEL_MIN_SERIAL && raw <= EXCEL_MAX_SERIAL && String(raw).split('.')[1]?.length >= 3;

    if (isExcelDateFormat || headerIsDateLike || fractionalSerialLooksTimestamp) {
      const parts = excelSerialToDateParts(raw);
      if (parts) {
        const showTime = headerIsTimestamp ? true : headerIsDateOnly ? false : parts.hasTime;
        const formatted = formatDateTimeParts({ ...parts, hasTime: showTime });
        return {
          detected: true,
          display: formatted.display,
          iso: formatted.iso,
          hasTime: showTime,
          kind: showTime ? 'datetime' : 'date',
        };
      }
    }
    return { detected: false, display: String(raw), hasTime: false };
  }

  const text = String(raw).trim();
  if (!text) {
    return { detected: false, display: '', hasTime: false };
  }
  if (headerBlocked) {
    return { detected: false, display: text, hasTime: false };
  }

  // 3. Stringified Excel serial number (e.g. "46352.94001575232" or "46352")
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const num = Number(text);
    if (Number.isFinite(num)) {
      if (num >= 0 && num < 1 && (isExcelDateFormat || headerIsTimeOnly)) {
        const t = excelTimeFractionToParts(num);
        if (t) {
          return {
            detected: true,
            display: formatTimeParts(t.hours, t.minutes, t.seconds),
            hasTime: true,
            kind: 'time',
          };
        }
      }
      if (
        looksLikeFractionalExcelSerialString(text) ||
        ((isExcelDateFormat || headerIsDateLike) && num >= EXCEL_MIN_SERIAL && num <= EXCEL_MAX_SERIAL)
      ) {
        const parts = excelSerialToDateParts(num);
        if (parts) {
          const showTime = headerIsTimestamp ? true : headerIsDateOnly ? false : parts.hasTime;
          const formatted = formatDateTimeParts({ ...parts, hasTime: showTime });
          return {
            detected: true,
            display: formatted.display,
            iso: formatted.iso,
            hasTime: showTime,
            kind: showTime ? 'datetime' : 'date',
          };
        }
      }
    }
    return { detected: false, display: text, hasTime: false };
  }

  // 4. Time-only string (e.g. "22:33:37", "10:33 PM")
  if (headerIsTimeOnly || /^\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)$/i.test(text)) {
    const t = parseTimeComponent(text);
    if (t) {
      return {
        detected: true,
        display: formatTimeParts(t.hours, t.minutes, t.seconds),
        hasTime: true,
        kind: 'time',
      };
    }
  }

  // 5. ISO-8601 date / datetime (YYYY-MM-DD or YYYY/MM/DD with optional T/space time & TZ)
  const isoMatch = text.match(
    /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:[T\s]+(\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:am|pm)?)\s*(Z|[+-]\d{2}:?\d{2})?)?$/i
  );
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (isValidCalendarDate(year, month, day)) {
      const timeStr = isoMatch[4];
      const tz = isoMatch[5];
      if (timeStr && tz) {
        // Explicit timezone: respect exact instant in local timezone
        const parsed = new Date(text);
        if (!Number.isNaN(parsed.getTime())) {
          const formatted = formatDateTimeParts({
            year: parsed.getFullYear(),
            month: parsed.getMonth() + 1,
            day: parsed.getDate(),
            hours: parsed.getHours(),
            minutes: parsed.getMinutes(),
            seconds: parsed.getSeconds(),
            hasTime: !headerIsDateOnly,
          });
          return {
            detected: true,
            display: formatted.display,
            iso: parsed.toISOString(),
            hasTime: !headerIsDateOnly,
            kind: headerIsDateOnly ? 'date' : 'datetime',
          };
        }
      }
      if (timeStr) {
        const t = parseTimeComponent(timeStr);
        if (t) {
          const showTime = !headerIsDateOnly;
          const formatted = formatDateTimeParts({
            year,
            month,
            day,
            hours: t.hours,
            minutes: t.minutes,
            seconds: t.seconds,
            hasTime: showTime,
          });
          return {
            detected: true,
            display: formatted.display,
            iso: formatted.iso,
            hasTime: showTime,
            kind: showTime ? 'datetime' : 'date',
          };
        }
      } else {
        const formatted = formatDateTimeParts({ year, month, day, hasTime: false });
        return {
          detected: true,
          display: formatted.display,
          iso: formatted.iso,
          hasTime: false,
          kind: 'date',
        };
      }
    }
  }

  // 6. Slash / dash / dot numeric dates: MM/DD/YYYY or DD/MM/YYYY with optional time
  const slashMatch = text.match(
    /^(\d{1,2})([\/.-])(\d{1,2})\2(\d{2,4})(?:[,\sT]+(\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:am|pm)?))?$/i
  );
  if (slashMatch) {
    const a = Number(slashMatch[1]);
    const sep = slashMatch[2];
    const b = Number(slashMatch[3]);
    const year = normalizeTwoDigitYear(Number(slashMatch[4]));
    const timeStr = slashMatch[5];

    let day: number;
    let month: number;
    if (a > 12 && b <= 12) {
      day = a;
      month = b;
    } else if (b > 12 && a <= 12) {
      month = a;
      day = b;
    } else if (preferredDayFirst || sep === '.') {
      day = a;
      month = b;
    } else {
      month = a;
      day = b;
    }

    if (isValidCalendarDate(year, month, day)) {
      if (timeStr) {
        const t = parseTimeComponent(timeStr);
        if (t) {
          const showTime = !headerIsDateOnly;
          const formatted = formatDateTimeParts({
            year,
            month,
            day,
            hours: t.hours,
            minutes: t.minutes,
            seconds: t.seconds,
            hasTime: showTime,
          });
          return {
            detected: true,
            display: formatted.display,
            iso: formatted.iso,
            hasTime: showTime,
            kind: showTime ? 'datetime' : 'date',
          };
        }
      } else {
        const formatted = formatDateTimeParts({ year, month, day, hasTime: false });
        return {
          detected: true,
          display: formatted.display,
          iso: formatted.iso,
          hasTime: false,
          kind: 'date',
        };
      }
    }
  }

  // 7. Month-name formats: "26 Nov 2026, 10:33:37 PM" or "Nov 26, 2026 10:33 PM" or "26-Nov-2026"
  const dmyWordMatch = text.match(
    /^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{2,4})(?:[,\s]+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?))?$/i
  );
  if (dmyWordMatch) {
    const day = Number(dmyWordMatch[1]);
    const month = MONTH_LOOKUP[dmyWordMatch[2].toLowerCase()];
    const year = normalizeTwoDigitYear(Number(dmyWordMatch[3]));
    const timeStr = dmyWordMatch[4];
    if (month && isValidCalendarDate(year, month, day)) {
      const t = timeStr ? parseTimeComponent(timeStr) : null;
      const showTime = Boolean(t && !headerIsDateOnly);
      const formatted = formatDateTimeParts({
        year,
        month,
        day,
        hours: t?.hours ?? 0,
        minutes: t?.minutes ?? 0,
        seconds: t?.seconds ?? 0,
        hasTime: showTime,
      });
      return {
        detected: true,
        display: formatted.display,
        iso: formatted.iso,
        hasTime: showTime,
        kind: showTime ? 'datetime' : 'date',
      };
    }
  }

  const mdyWordMatch = text.match(
    /^([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?[,\s]+(\d{2,4})(?:[,\s]+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?))?$/i
  );
  if (mdyWordMatch) {
    const month = MONTH_LOOKUP[mdyWordMatch[1].toLowerCase()];
    const day = Number(mdyWordMatch[2]);
    const year = normalizeTwoDigitYear(Number(mdyWordMatch[3]));
    const timeStr = mdyWordMatch[4];
    if (month && isValidCalendarDate(year, month, day)) {
      const t = timeStr ? parseTimeComponent(timeStr) : null;
      const showTime = Boolean(t && !headerIsDateOnly);
      const formatted = formatDateTimeParts({
        year,
        month,
        day,
        hours: t?.hours ?? 0,
        minutes: t?.minutes ?? 0,
        seconds: t?.seconds ?? 0,
        hasTime: showTime,
      });
      return {
        detected: true,
        display: formatted.display,
        iso: formatted.iso,
        hasTime: showTime,
        kind: showTime ? 'datetime' : 'date',
      };
    }
  }

  return { detected: false, display: text, hasTime: false };
}

/**
 * Formats an already-stored cell value for clean display in tables and detail drawers.
 * Automatically repairs legacy raw Excel serials (e.g. "46352.94001575232")
 * and raw ISO strings in timestamp/date columns.
 */
export function formatCellValueForDisplay(
  value: unknown,
  fieldMeta?: { label?: string; type?: string }
): string {
  if (value === null || value === undefined) return '';
  const str = String(value).trim();
  if (!str) return '';

  const fieldType = String(fieldMeta?.type || '').toLowerCase();
  const label = fieldMeta?.label || '';
  const isDateField =
    fieldType === 'date' ||
    fieldType === 'datetime' ||
    fieldType === 'time' ||
    isAnyDateOrTimeHeader(label);

  // Repair raw fractional Excel serial timestamps even if the field type was saved as "text"
  if (looksLikeFractionalExcelSerialString(str)) {
    const parsed = parseImportedDateTimeValue(str, {
      headerHint: label || 'Timestamp',
      isExcelDateFormat: true,
    });
    if (parsed.detected) return parsed.display;
  }

  if (isDateField) {
    const parsed = parseImportedDateTimeValue(str, {
      headerHint:
        label ||
        (fieldType === 'time' ? 'Time' : fieldType === 'date' ? 'Date' : 'Timestamp'),
    });
    if (parsed.detected) return parsed.display;
  }

  return str;
}

/**
 * Auto-detects the best timestamp/date column in an imported dataset row
 * and returns a valid ISO string for `record.submittedAt`, or null if none found.
 */
export function extractRowTimestampIso(
  columns: string[],
  row: string[],
  columnDayFirstFlags?: boolean[]
): string | null {
  if (!columns.length || !row.length) return null;

  // Pass 1: explicit timestamp headers (e.g., "Timestamp", "Submitted At", "Date & Time")
  for (let i = 0; i < columns.length; i++) {
    if (!isTimestampColumnHeader(columns[i])) continue;
    const raw = row[i];
    if (!raw || !String(raw).trim()) continue;
    const parsed = parseImportedDateTimeValue(raw, {
      headerHint: columns[i],
      preferredDayFirst: columnDayFirstFlags?.[i] ?? false,
    });
    if (parsed.detected && parsed.iso) return parsed.iso;
  }

  // Pass 2: date-only headers paired with optional time-only column
  let dateColIdx = -1;
  let timeColIdx = -1;
  for (let i = 0; i < columns.length; i++) {
    if (dateColIdx === -1 && isDateOnlyColumnHeader(columns[i]) && !/dob|birth/i.test(columns[i])) {
      dateColIdx = i;
    } else if (timeColIdx === -1 && isTimeOnlyColumnHeader(columns[i])) {
      timeColIdx = i;
    }
  }
  if (dateColIdx !== -1 && row[dateColIdx]?.trim()) {
    const combined =
      timeColIdx !== -1 && row[timeColIdx]?.trim()
        ? `${row[dateColIdx].trim()} ${row[timeColIdx].trim()}`
        : row[dateColIdx].trim();
    const parsed = parseImportedDateTimeValue(combined, {
      headerHint: timeColIdx !== -1 ? 'Timestamp' : columns[dateColIdx],
      preferredDayFirst: columnDayFirstFlags?.[dateColIdx] ?? false,
    });
    if (parsed.detected && parsed.iso) return parsed.iso;
  }

  // Pass 3: value-based fallback (e.g. unnamed first column containing a datetime or Excel serial)
  for (let i = 0; i < Math.min(columns.length, 3); i++) {
    if (isNonDateColumnHeader(columns[i])) continue;
    const raw = String(row[i] ?? '').trim();
    if (!raw) continue;
    const parsed = parseImportedDateTimeValue(raw, {
      headerHint: columns[i],
      preferredDayFirst: columnDayFirstFlags?.[i] ?? false,
    });
    if (parsed.detected && parsed.hasTime && parsed.iso) return parsed.iso;
  }

  return null;
}

const AUTO_SUBMISSION_TIMESTAMP_RE =
  /^(?:form\s+|auto\s+|submission\s+|response\s+|entry\s+)?(?:time\s*stamp|submitted[\s_]*at|submission\s*(?:time|date\s*(?:&|and)\s*time)|created[\s_]*at|recorded[\s_]*at|registered[\s_]*at|responded[\s_]*at|response\s*time)$/i;

/**
 * Returns true when a column header or field label represents an automatic
 * Google-Forms-style submission timestamp that the system records on submit
 * (and form fillers should NEVER enter manually).
 * Preserves user-entered date/time fields such as "Date of Birth", "Event Date",
 * "Preferred Date & Time", or "Start Time".
 */
export function isAutoSubmissionTimestampHeader(header?: string): boolean {
  const cleaned = String(header || '')
    .replace(/[*:\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return false;
  return AUTO_SUBMISSION_TIMESTAMP_RE.test(cleaned);
}

export function isAutoSubmissionTimestampField(field: {
  id?: string;
  label?: string;
}): boolean {
  return (
    isAutoSubmissionTimestampHeader(field.label) ||
    isAutoSubmissionTimestampHeader(field.id)
  );
}

/**
 * Returns only the form fields that a participant / form filler should see and fill in.
 * Automatically hides system-recorded submission timestamp fields (e.g. "Timestamp", "Submitted At").
 */
export function getResponderVisibleFields<T extends { id?: string; label?: string }>(
  fields: T[]
): T[] {
  return fields.filter((f) => !isAutoSubmissionTimestampField(f));
}

/**
 * Formats a Date into a clean human-readable submission timestamp (e.g. "09 Dec 2026, 8:25:14 PM").
 */
export function formatAutoSubmissionTimestamp(date: Date = new Date()): string {
  return formatDateTimeParts({
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hours: date.getHours(),
    minutes: date.getMinutes(),
    seconds: date.getSeconds(),
    hasTime: true,
  }).display;
}

/**
 * Automatically stamps the current submission timestamp onto `submittedAt` and onto any
 * hidden auto-timestamp field present on the form (e.g. legacy imported Google Sheet forms),
 * ignoring any user-supplied value unless `preserveExisting` is true (admin edit).
 */
export function injectAutoSubmissionTimestamps(
  form: { fields: Array<{ id: string; label?: string }> } | null | undefined,
  data: Record<string, string>,
  options?: { now?: Date; preserveExisting?: boolean }
): { data: Record<string, string>; submittedAt: string; formattedTimestamp: string } {
  const now = options?.now ?? new Date();
  const submittedAt = now.toISOString();
  const formattedTimestamp = formatAutoSubmissionTimestamp(now);
  const nextData: Record<string, string> = { ...data };

  if (form?.fields) {
    for (const field of form.fields) {
      if (!isAutoSubmissionTimestampField(field)) continue;
      if (options?.preserveExisting && (nextData[field.id] || '').trim()) {
        continue;
      }
      nextData[field.id] = formattedTimestamp;
    }
  }

  return { data: nextData, submittedAt, formattedTimestamp };
}


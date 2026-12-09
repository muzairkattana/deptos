/**
 * Exact Phone Number Preservation Utilities
 *
 * Guarantees that imported phone numbers retain country codes and leading '+'
 * signs verbatim through import (Excel/CSV/Sheets/PDF/Word/Image), UI display,
 * and exports (CSV, XLSX, PDF) without scientific notation, leading-zero loss,
 * or Excel formula coercion.
 */

export interface SpreadsheetCellLike {
  t?: string;
  v?: unknown;
  w?: string;
  z?: string;
  f?: string;
}

const PHONE_HEADER_PATTERN =
  /\b(phone|mobile|whatsapp|contact|cell|tel|telephone|number|ph\.?\s*no|mob\.?\s*no)\b/i;

/**
 * Returns true if a column label or key represents a phone/contact number field.
 */
export function isPhoneColumnHeader(labelOrKey: string | undefined | null): boolean {
  if (!labelOrKey) return false;
  const text = String(labelOrKey).trim();
  if (!text) return false;
  // Avoid falsely matching Registration Number, Roll Number, CNIC, Serial Number, Receipt Number
  if (/\b(reg|registration|roll|cnic|nic|serial|seq|receipt|trx|transaction|id|card|pass|account)\b/i.test(text)) {
    return /\b(phone|mobile|whatsapp|cell|tel)\b/i.test(text);
  }
  return PHONE_HEADER_PATTERN.test(text);
}

/**
 * Returns true if a string value looks like an international or local phone number.
 */
export function looksLikePhoneValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (!/^[+\d()\s.-]{7,24}$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

/**
 * Normalizes a raw phone string ONLY by trimming outer whitespace and removing
 * invisible spreadsheet control characters (zero-width spaces, leading single
 * quote Excel text-escape). Never strips '+', country code, spaces, or dashes.
 */
export function preserveExactPhoneString(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let text = String(raw)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
  // Excel text-prefix apostrophe (e.g. "'+92 343 3885835")
  if (text.startsWith("'+") || /^'0\d/.test(text)) {
    text = text.slice(1).trim();
  }
  // Excel formula-wrapped phone literal (e.g. "=+923433885835" or '="+923433885835"')
  if (/^="\+[\d\s()-]+"$/.test(text)) {
    text = text.slice(2, -1).trim();
  } else if (/^=\+[\d\s()-]+$/.test(text)) {
    text = text.slice(1).trim();
  }
  return text;
}

/**
 * Converts a finite integer-like number (even large 10-15 digit phone numbers)
 * into a full decimal digit string without scientific notation (`9.23e+11`).
 */
function formatIntegerWithoutScientificNotation(num: number): string {
  if (!Number.isFinite(num)) return '';
  if (Number.isInteger(num) && Math.abs(num) <= Number.MAX_SAFE_INTEGER) {
    return num.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 0 });
  }
  return String(num);
}

/**
 * Extracts a cell's exact string representation from a SheetJS worksheet cell,
 * preserving phone numbers (including leading '+', country codes, leading '0',
 * spaces, and hyphens) instead of coercing numeric cells with String(cell.v).
 */
export function extractExactSpreadsheetCellString(
  cell: SpreadsheetCellLike | undefined | null,
  options?: { isPhoneColumn?: boolean }
): string {
  if (!cell) return '';
  const isPhoneCol = Boolean(options?.isPhoneColumn);
  const formatted = typeof cell.w === 'string' ? preserveExactPhoneString(cell.w) : '';
  const formula = typeof cell.f === 'string' ? cell.f.trim() : '';
  const numFmt = typeof cell.z === 'string' ? cell.z.trim() : '';

  // 1. String cells: keep verbatim (stripping only Excel text escape apostrophe)
  if (cell.t === 's' || typeof cell.v === 'string') {
    const rawStr = preserveExactPhoneString(cell.v);
    return rawStr || formatted;
  }

  // 2. Numeric cells: check for phone formatting, leading '+', leading '0', or scientific notation
  if (cell.t === 'n' && typeof cell.v === 'number' && Number.isFinite(cell.v)) {
    const rawIntStr = formatIntegerWithoutScientificNotation(cell.v);

    // If Excel formula started with '+' (e.g., user typed `+923433885835` which Excel stored as formula `=923433885835` or `+923433885835`)
    const formulaStartsWithPlus = /^\+[\d\s()-]{6,}$/.test(formula);
    const numFmtStartsWithPlus = /^\+/.test(numFmt) || numFmt.startsWith('"+"');

    // If formatted text `cell.w` is NOT scientific notation and preserves phone structure ('+', leading '0', spaces/dashes)
    const formattedHasScientific = /[eE][+-]?\d+/.test(formatted);
    const formattedLooksLikeError = /^#/.test(formatted);

    if (
      formatted &&
      !formattedHasScientific &&
      !formattedLooksLikeError &&
      (formatted.startsWith('+') ||
        /^0\d{6,}$/.test(formatted.replace(/[\s()-]/g, '')) ||
        (isPhoneCol && looksLikePhoneValue(formatted)))
    ) {
      return formatted;
    }

    if (formulaStartsWithPlus) {
      const cleanedFormula = formula.replace(/\s+/g, '');
      if (/^\+\d{7,15}$/.test(cleanedFormula)) {
        return cleanedFormula;
      }
      return `+${rawIntStr}`;
    }

    if (numFmtStartsWithPlus) {
      return rawIntStr.startsWith('+') ? rawIntStr : `+${rawIntStr}`;
    }

    if (isPhoneCol) {
      // Avoid scientific notation in Excel display `cell.w` like "9.23E+11"
      if (formatted && !formattedHasScientific && !formattedLooksLikeError) {
        return formatted;
      }
      return rawIntStr;
    }

    // For general large integer numbers (e.g., 10-15 digit phones in untitled columns), avoid scientific notation
    if (Number.isInteger(cell.v) && Math.abs(cell.v) >= 1e9 && Math.abs(cell.v) <= Number.MAX_SAFE_INTEGER) {
      if (formatted && !formattedHasScientific && !formattedLooksLikeError && formatted.startsWith('+')) {
        return formatted;
      }
      return rawIntStr;
    }

    return String(cell.v).trim();
  }

  // 3. Fallback for booleans / errors / other cell types
  if (formatted && !/^#/.test(formatted)) {
    return formatted;
  }
  if (cell.v !== undefined && cell.v !== null) {
    return preserveExactPhoneString(cell.v);
  }
  return '';
}

/**
 * Formats a CSV cell value safely while preserving phone numbers with leading '+'
 * verbatim (no stripping '+' and no unwanted prefix corruption for valid phone numbers).
 */
export function formatCsvCellPreservingPhone(value: unknown): string {
  const raw = preserveExactPhoneString(value);
  if (!raw) return '""';
  // Neutralize dangerous spreadsheet formula injection (=, @, or arithmetic +/-)
  // while explicitly preserving international phone numbers like "+92 343 3885835".
  let safe = raw;
  const isPhone = looksLikePhoneValue(raw) && raw.startsWith('+');
  if (!isPhone && /^[=+\-@\t\r]/.test(safe)) {
    safe = `'${safe}`;
  }
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Forces phone-like / string cells in a SheetJS worksheet to explicit string type
 * (`t: 's'`, format `'@'`) so Excel preserves `+92 343 3885835` verbatim without
 * converting to a number, stripping '+', or treating it as a formula.
 */
export function enforceExactStringCellsInWorksheet(
  ws: Record<string, any>,
  phoneColumnIndicesOrHeaders?: Set<number> | string[]
): void {
  if (!ws || typeof ws !== 'object') return;
  let phoneColumnIndices: Set<number> | undefined;
  if (Array.isArray(phoneColumnIndicesOrHeaders)) {
    phoneColumnIndices = new Set<number>();
    phoneColumnIndicesOrHeaders.forEach((h, idx) => {
      if (isPhoneColumnHeader(h)) phoneColumnIndices!.add(idx);
    });
  } else {
    phoneColumnIndices = phoneColumnIndicesOrHeaders;
  }

  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue;
    const cell = ws[key];
    if (!cell || typeof cell !== 'object') continue;
    const val = cell.v;
    if (typeof val !== 'string') continue;

    // Decode column index from A1 reference
    const colMatch = key.match(/^([A-Z]+)\d+$/);
    let colIdx = -1;
    if (colMatch) {
      colIdx = 0;
      for (let i = 0; i < colMatch[1].length; i += 1) {
        colIdx = colIdx * 26 + (colMatch[1].charCodeAt(i) - 64);
      }
      colIdx -= 1;
    }

    const shouldForceText =
      (phoneColumnIndices && colIdx >= 0 && phoneColumnIndices.has(colIdx)) ||
      looksLikePhoneValue(val) ||
      val.startsWith('+');

    if (shouldForceText) {
      cell.t = 's';
      cell.z = '@';
      delete cell.f;
    }
  }
}

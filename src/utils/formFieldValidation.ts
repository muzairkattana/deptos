import type { FieldType, FormField } from '../types';

export interface FieldTypeMeta {
  value: FieldType;
  label: string;
  hint: string;
}

export const FIELD_TYPE_OPTIONS: FieldTypeMeta[] = [
  { value: 'text', label: 'Short Text', hint: 'Single-line answer' },
  { value: 'textarea', label: 'Paragraph / Long Answer', hint: 'Multi-line text box' },
  { value: 'number', label: 'Number', hint: 'Numeric digits & decimals only' },
  { value: 'email', label: 'Email Address', hint: 'Must include @ and valid domain' },
  { value: 'phone', label: 'WhatsApp / Phone', hint: 'Numbers & phone signs (+, -, spaces) only' },
  { value: 'dropdown', label: 'Dropdown Menu', hint: 'Select one option from a list' },
  { value: 'radio', label: 'Multiple Choice', hint: 'Choose one option (radio cards)' },
  { value: 'checkbox', label: 'Checkboxes (Multi-Select)', hint: 'Select one or more options' },
  { value: 'date', label: 'Date (Calendar)', hint: 'Interactive calendar date picker' },
  { value: 'time', label: 'Time (Clock)', hint: 'Interactive clock time picker' },
  { value: 'datetime', label: 'Date & Time (Calendar + Clock)', hint: 'Pick both date and time' },
  { value: 'url', label: 'Website / Link', hint: 'Web URL or portfolio link' },
  { value: 'rating', label: 'Rating Scale (1–5 Stars)', hint: 'Tap 1 to 5 stars' },
  { value: 'file', label: 'File Upload', hint: 'Upload image, PDF, or document' },
  { value: 'location', label: 'Room / Venue', hint: 'Hall, lab, or campus location' },
];

export const ALL_VALID_FIELD_TYPES: FieldType[] = FIELD_TYPE_OPTIONS.map((t) => t.value);

export function isOptionBasedFieldType(type: FieldType): boolean {
  return type === 'dropdown' || type === 'radio' || type === 'checkbox';
}

/**
 * Keeps only valid phone/WhatsApp characters: digits 0-9, leading +, -, (, ), and spaces.
 * Strips all alphabetic letters and disallowed symbols immediately as the participant types.
 */
export function sanitizePhoneInput(raw: string): string {
  if (!raw) return '';
  let result = '';
  let hasLeadingPlus = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch >= '0' && ch <= '9') {
      result += ch;
    } else if (ch === '+' && result.length === 0 && !hasLeadingPlus) {
      result += '+';
      hasLeadingPlus = true;
    } else if (ch === '-' || ch === '(' || ch === ')' || ch === ' ') {
      // Avoid duplicate consecutive spaces
      if (ch === ' ' && (result.length === 0 || result.endsWith(' '))) continue;
      result += ch;
    }
  }
  return result.slice(0, 24);
}

/**
 * Keeps only digits, an optional leading minus sign, and at most one decimal point.
 */
export function sanitizeNumberInput(raw: string): string {
  if (!raw) return '';
  let result = '';
  let hasDot = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch >= '0' && ch <= '9') {
      result += ch;
    } else if (ch === '-' && result.length === 0) {
      result += '-';
    } else if (ch === '.' && !hasDot) {
      result += '.';
      hasDot = true;
    }
  }
  return result.slice(0, 32);
}

/**
 * Strictly checks email format: requires non-empty local part, '@', domain name, and a valid TLD.
 */
export function isValidEmailAddress(raw: string): boolean {
  const val = raw.trim();
  if (!val || /\s/.test(val)) return false;
  const parts = val.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || !domain) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return false;
  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(val);
}

/**
 * Strictly checks phone/WhatsApp format: only digits and phone signs (+, -, (), spaces),
 * and between 7 and 15 actual digits.
 */
export function isValidPhoneNumber(raw: string): boolean {
  const val = raw.trim();
  if (!val) return false;
  if (!/^[+]?[\d\s\-()]+$/.test(val)) return false;
  const digits = val.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

/**
 * Validates web URL / link input.
 */
export function isValidUrlInput(raw: string): boolean {
  const val = raw.trim();
  if (!val) return false;
  try {
    const candidate = /^https?:\/\//i.test(val) ? val : `https://${val}`;
    const parsed = new URL(candidate);
    return parsed.hostname.includes('.') && parsed.hostname.length >= 4;
  } catch {
    return false;
  }
}

/**
 * Parses a checkbox field's stored comma-separated string into selected option values.
 */
export function parseCheckboxSelections(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Toggles an option inside a checkbox field's comma-separated string value.
 */
export function toggleCheckboxSelection(raw: string | undefined, option: string): string {
  const current = parseCheckboxSelections(raw);
  const exists = current.includes(option);
  const next = exists ? current.filter((item) => item !== option) : [...current, option];
  return next.join(', ');
}

/**
 * Splits a datetime value (`YYYY-MM-DD HH:mm` or `YYYY-MM-DDTHH:mm`) into date and time parts.
 */
export function splitDateTimeValue(raw: string | undefined): { datePart: string; timePart: string } {
  const clean = (raw || '').trim();
  if (!clean) return { datePart: '', timePart: '' };
  const sep = clean.includes('T') ? 'T' : ' ';
  const [datePart = '', timeRaw = ''] = clean.split(sep);
  return {
    datePart: /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : '',
    timePart: /^\d{2}:\d{2}/.test(timeRaw) ? timeRaw.slice(0, 5) : '',
  };
}

/**
 * Joins date and time parts cleanly for storage and table display.
 */
export function joinDateTimeValue(datePart: string, timePart: string): string {
  const d = datePart.trim();
  const t = timePart.trim();
  if (d && t) return `${d} ${t}`;
  if (d) return d;
  if (t) return t;
  return '';
}

/**
 * Validates a single FormField value and returns an error string or null if valid.
 */
export function validateFieldValue(field: FormField, rawValue: string | undefined): string | null {
  const val = (rawValue ?? '').trim();

  if (field.required && !val) {
    return `${field.label || 'This field'} is required.`;
  }

  if (!val) return null;

  if (field.type === 'email' && !isValidEmailAddress(val)) {
    return 'Enter a valid email address with @ (e.g., name@gmail.com).';
  }

  if (field.type === 'phone' && !isValidPhoneNumber(val)) {
    return 'Enter a valid phone/WhatsApp number using digits and + - ( ) only (7–15 digits).';
  }

  if (field.type === 'number' && !/^-?\d+(\.\d+)?$/.test(val)) {
    return 'Enter numbers only (digits and optional decimal point).';
  }

  if (field.type === 'url' && !isValidUrlInput(val)) {
    return 'Enter a valid web link (e.g., https://example.com).';
  }

  if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    return 'Select a valid date from the calendar.';
  }

  if (field.type === 'time' && !/^\d{2}:\d{2}(:\d{2})?$/.test(val)) {
    return 'Select a valid time from the clock.';
  }

  if (field.type === 'datetime') {
    const { datePart, timePart } = splitDateTimeValue(val);
    if (!datePart || !timePart) {
      return 'Please select both a date and a time.';
    }
  }

  if (field.type === 'rating') {
    const num = Number(val);
    if (!Number.isInteger(num) || num < 1 || num > 5) {
      return 'Please choose a rating between 1 and 5 stars.';
    }
  }

  return null;
}

/**
 * Returns non-empty sanitized options list for rendering dropdown, radio, or checkbox controls.
 */
export function getCleanFieldOptions(options: string[] | undefined, fallback = ['Option 1', 'Option 2']): string[] {
  if (!Array.isArray(options)) return fallback;
  const cleaned = options.map((o) => o.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : fallback;
}

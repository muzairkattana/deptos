import type { FieldType, FormField } from '../types';
import type { TitledExternalResponse } from './formSync';
import {
  detectColumnDayFirst,
  isTimestampColumnHeader,
  parseImportedDateTimeValue,
} from './importTimestampParser';

export interface ValidatedGoogleFormUrl {
  ok: boolean;
  normalizedUrl?: string;
  /** Editable/API Google Form ID when URL is `/forms/d/<ID>/...` (not `/d/e/...`) */
  apiFormId?: string;
  /** Public responder key when URL is `/forms/d/e/<PUB_ID>/viewform` */
  publicResponderId?: string;
  isShortLink?: boolean;
  error?: string;
}

export interface ValidatedGoogleSheetUrl {
  ok: boolean;
  normalizedUrl?: string;
  spreadsheetId?: string;
  gid?: string;
  csvExportUrl?: string;
  error?: string;
}

export interface ScrapedGoogleFormSchema {
  title: string;
  description: string;
  apiFormId?: string;
  responderUri: string;
  fields: FormField[];
}

const ALLOWED_FORM_HOSTS = new Set(['docs.google.com', 'forms.gle']);
const ALLOWED_SHEET_HOSTS = new Set(['docs.google.com']);

/**
 * Strictly validates that a user-supplied URL is a safe public HTTPS Google Form URL.
 * Blocks non-HTTPS, credentials, custom ports, private IPs, and non-Google hosts.
 */
export function validateGoogleFormUrl(rawUrl: string): ValidatedGoogleFormUrl {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, error: 'Please enter a valid Google Form URL.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: 'Google Form URL is empty or too long.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format. Paste a full https://docs.google.com/forms/... or https://forms.gle/... link.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS Google Form URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, error: 'Non-standard ports are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_FORM_HOSTS.has(host)) {
    return {
      ok: false,
      error: 'URL must be hosted on docs.google.com/forms or forms.gle.',
    };
  }

  if (host === 'forms.gle') {
    const code = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (!code || !/^[a-zA-Z0-9_-]{4,64}$/.test(code)) {
      return { ok: false, error: 'Invalid forms.gle short link.' };
    }
    return {
      ok: true,
      normalizedUrl: `https://forms.gle/${code}`,
      isShortLink: true,
    };
  }

  // docs.google.com/forms/...
  if (!parsed.pathname.startsWith('/forms/')) {
    return {
      ok: false,
      error: 'URL must point to a Google Form path (/forms/d/...).',
    };
  }

  // Case A: Public responder link /forms/d/e/<PUB_ID>/viewform
  const pubMatch = parsed.pathname.match(/^\/forms\/d\/e\/([a-zA-Z0-9_-]{10,120})(?:\/|$)/);
  if (pubMatch) {
    const pubId = pubMatch[1];
    return {
      ok: true,
      publicResponderId: pubId,
      normalizedUrl: `https://docs.google.com/forms/d/e/${pubId}/viewform`,
    };
  }

  // Case B: Direct / edit Form ID link /forms/d/<FORM_ID>/edit or /viewform
  const editMatch = parsed.pathname.match(/^\/forms\/d\/([a-zA-Z0-9_-]{10,120})(?:\/|$)/);
  if (editMatch) {
    const apiFormId = editMatch[1];
    return {
      ok: true,
      apiFormId,
      normalizedUrl: `https://docs.google.com/forms/d/${apiFormId}/viewform`,
    };
  }

  return {
    ok: false,
    error: 'Could not recognize a Google Form ID in this URL.',
  };
}

/**
 * Strictly validates a Google Sheets URL and computes its CSV export URL.
 */
export function validateGoogleSheetUrl(rawUrl: string): ValidatedGoogleSheetUrl {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, error: 'Please enter a valid Google Sheets URL.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: 'Google Sheets URL is empty or too long.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format. Paste a full https://docs.google.com/spreadsheets/d/... link.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS Google Sheets URLs are allowed.' };
  }
  if (parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) {
    return { ok: false, error: 'Invalid Google Sheets URL.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_SHEET_HOSTS.has(host)) {
    return { ok: false, error: 'URL must be hosted on docs.google.com/spreadsheets.' };
  }

  const match = parsed.pathname.match(/^\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,120})(?:\/|$)/);
  if (!match) {
    return { ok: false, error: 'Could not find a Google Spreadsheet ID in this URL.' };
  }

  const spreadsheetId = match[1];
  const gidFromQuery = parsed.searchParams.get('gid');
  const gidFromHash = parsed.hash.match(/gid=(\d+)/)?.[1];
  const gid = gidFromQuery && /^\d+$/.test(gidFromQuery) ? gidFromQuery : gidFromHash;

  const csvExportUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv${
    gid ? `&gid=${gid}` : ''
  }`;

  return {
    ok: true,
    spreadsheetId,
    gid,
    normalizedUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit${
      gid ? `#gid=${gid}` : ''
    }`,
    csvExportUrl,
  };
}

/**
 * Produces an embeddable Google Form iframe URL if and only if the source is a verified docs.google.com form.
 */
export function buildSafeGoogleFormEmbedUrl(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  const validated = validateGoogleFormUrl(rawUrl);
  if (!validated.ok || !validated.normalizedUrl || validated.isShortLink) {
    return null;
  }
  return `${validated.normalizedUrl}?embedded=true`;
}

function inferTextFieldType(label: string): FieldType {
  const lower = label.toLowerCase();
  if (lower.includes('email') || lower.includes('e-mail')) return 'email';
  if (
    lower.includes('phone') ||
    lower.includes('whatsapp') ||
    lower.includes('mobile') ||
    lower.includes('contact no')
  ) {
    return 'phone';
  }
  if (lower.includes('date') || lower.includes('dob')) return 'date';
  if (
    lower.includes('cgpa') ||
    lower.includes('gpa') ||
    lower.includes('age') ||
    lower.includes('amount') ||
    lower.includes('quantity')
  ) {
    return 'number';
  }
  if (lower.includes('venue') || lower.includes('room') || lower.includes('location')) {
    return 'location';
  }
  return 'text';
}

function makeFieldId(label: string, idx: number, used: Set<string>): string {
  const lower = label.toLowerCase();
  let base = '';
  if (lower.includes('full name') || lower === 'name' || lower.includes('student name') || lower.includes('participant name')) {
    base = 'fullName';
  } else if (lower.includes('reg') || lower.includes('roll')) {
    base = 'regNo';
  } else if (lower.includes('email') || lower.includes('e-mail')) {
    base = 'email';
  } else if (lower.includes('whatsapp') || lower.includes('phone') || lower.includes('mobile')) {
    base = 'whatsapp';
  } else if (lower.includes('semester')) {
    base = 'semester';
  } else if (lower.includes('section')) {
    base = 'section';
  } else {
    base =
      lower
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 32) || `field_${idx + 1}`;
  }
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Extracts balanced JSON array starting right after `var FB_PUBLIC_LOAD_DATA_ =`.
 */
export function extractFbPublicLoadDataJson(html: string): unknown[] | null {
  const marker = 'FB_PUBLIC_LOAD_DATA_';
  const markerIdx = html.indexOf(marker);
  if (markerIdx === -1) return null;

  const eqIdx = html.indexOf('=', markerIdx + marker.length);
  if (eqIdx === -1) return null;

  const startIdx = html.indexOf('[', eqIdx);
  if (startIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  let endIdx = -1;

  for (let i = startIdx; i < html.length; i += 1) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }

  if (endIdx === -1) return null;
  const rawJson = html.slice(startIdx, endIdx + 1);
  try {
    const parsed = JSON.parse(rawJson);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

/**
 * Parses a scraped Google Form public HTML page into a structured DeptOS form schema
 * (title, description, fields, field types, options, and required flags).
 */
export function parseGoogleFormPublicHtml(
  html: string,
  sourceUrl: string
): ScrapedGoogleFormSchema {
  const validated = validateGoogleFormUrl(sourceUrl);
  const responderUri = validated.normalizedUrl || sourceUrl;
  const fbData = extractFbPublicLoadDataJson(html);

  let title = '';
  let description = '';
  const fields: FormField[] = [];
  const usedIds = new Set<string>();

  if (fbData && Array.isArray(fbData[1])) {
    const formMeta = fbData[1] as unknown[];
    if (typeof formMeta[8] === 'string' && formMeta[8].trim()) {
      title = formMeta[8].trim();
    }
    if (typeof formMeta[0] === 'string' && formMeta[0].trim()) {
      description = formMeta[0].trim();
    }
    const rawItems = Array.isArray(formMeta[1]) ? (formMeta[1] as unknown[]) : [];

    rawItems.forEach((rawItem, idx) => {
      if (!Array.isArray(rawItem)) return;
      const label = typeof rawItem[1] === 'string' ? rawItem[1].trim() : '';
      const qType = typeof rawItem[3] === 'number' ? rawItem[3] : -1;
      // Skip non-question layout blocks (Section=8, Title/Desc=6, Image=11, Video=12)
      if (!label || qType === 6 || qType === 8 || qType === 11 || qType === 12) {
        return;
      }

      const detailList = Array.isArray(rawItem[4]) ? (rawItem[4] as unknown[]) : [];
      const firstDetail = Array.isArray(detailList[0]) ? (detailList[0] as unknown[]) : [];
      const required = firstDetail[2] === 1 || firstDetail[2] === true;

      let options: string[] | undefined;
      if (Array.isArray(firstDetail[1])) {
        const extracted = (firstDetail[1] as unknown[])
          .map((opt) => (Array.isArray(opt) && typeof opt[0] === 'string' ? opt[0].trim() : ''))
          .filter(Boolean);
        if (extracted.length > 0) {
          options = extracted;
        }
      }

      let fieldType: FieldType;
      if (qType === 3) {
        fieldType = 'dropdown';
      } else if (qType === 2 || qType === 4) {
        fieldType = 'radio';
      } else if (qType === 9 || qType === 10) {
        fieldType = 'date';
      } else if (qType === 13) {
        fieldType = 'file';
      } else {
        fieldType = inferTextFieldType(label);
      }

      fields.push({
        id: makeFieldId(label, idx, usedIds),
        label,
        type: fieldType,
        required,
        placeholder: `Enter ${label.toLowerCase()}`,
        options,
      });
    });
  }

  // Fallback title/description from OpenGraph or <title> tags if needed
  if (!title) {
    const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
    const htmlTitle = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
    title = decodeHtmlEntities(ogTitle || htmlTitle || 'Imported Google Form').replace(
      /\s*-\s*Google Forms$/i,
      ''
    );
  }
  if (!description) {
    const ogDesc = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1];
    description = decodeHtmlEntities(ogDesc || '');
  }

  return {
    title: title || 'Imported Google Form',
    description,
    apiFormId: validated.apiFormId,
    responderUri,
    fields,
  };
}

/**
 * RFC-4180 compliant CSV parser (handles quoted cells, embedded commas, escaped quotes, CRLF/LF).
 */
export function parseCsvRows(csvText: string): string[][] {
  const input = (csvText || '').replace(/^\uFEFF/, '');
  if (!input.trim()) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((v) => v.length > 0)) rows.push(row);
  }

  return rows;
}

function stableRowHash(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Converts a Google Forms linked Sheet CSV (or pasted CSV) into `TitledExternalResponse[]`
 * with deterministic IDs so repeated pulls/scrapes never create duplicate records.
 */
export function parseCsvToTitledResponses(csvText: string): TitledExternalResponse[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim());
  const dataRows = rows.slice(1);
  const colDayFirst = headers.map((_, cIdx) =>
    detectColumnDayFirst(dataRows.map((r) => r[cIdx] || ''))
  );
  const results: TitledExternalResponse[] = [];

  for (let r = 0; r < dataRows.length; r += 1) {
    const cells = dataRows[r];
    const answers: Record<string, string> = {};
    let submittedAt: string | undefined;
    let respondentEmail: string | undefined;

    headers.forEach((header, cIdx) => {
      const value = (cells[cIdx] ?? '').trim();
      if (!header || !value) return;
      const lower = header.toLowerCase();
      if (isTimestampColumnHeader(header) || lower === 'timestamp' || lower === 'submitted at' || lower === 'submission time') {
        const parsed = parseImportedDateTimeValue(value, {
          headerHint: header,
          preferredDayFirst: colDayFirst[cIdx],
        });
        if (parsed.detected && parsed.iso) {
          submittedAt = parsed.iso;
        } else {
          const fallbackMs = Date.parse(value);
          if (!Number.isNaN(fallbackMs)) {
            submittedAt = new Date(fallbackMs).toISOString();
          }
        }
        return;
      }
      if (lower === 'email address' || lower === 'email') {
        respondentEmail = value;
      }
      const parsedCell = parseImportedDateTimeValue(value, {
        headerHint: header,
        preferredDayFirst: colDayFirst[cIdx],
      });
      answers[header] = parsedCell.detected ? parsedCell.display : value;
    });

    if (Object.keys(answers).length === 0) continue;

    const fingerprint = `${submittedAt || ''}|${respondentEmail || ''}|${JSON.stringify(answers)}`;
    results.push({
      responseId: `gsheet-${stableRowHash(fingerprint)}`,
      submittedAt,
      respondentEmail,
      answersByTitle: answers,
    });
  }

  return results;
}

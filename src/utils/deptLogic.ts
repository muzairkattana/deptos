import type {
  AnnouncementTone,
  AppStateBackup,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  FormField,
  FormRecord,
  TabId,
} from '../types';
import { validateFieldValue } from './formFieldValidation';
import { isAutoSubmissionTimestampField } from './importTimestampParser';

export interface DuplicateGroup {
  key: string;
  value: string;
  recordIds: string[];
}

/**
 * Detect duplicate records within a form by normalized Registration No, Email, or Phone/WhatsApp.
 */
export function detectDuplicateRecords(records: FormRecord[]): DuplicateGroup[] {
  const candidateKeys = ['regNo', 'registrationNo', 'rollNo', 'email', 'whatsapp', 'phone'];
  const buckets: Record<string, { key: string; value: string; recordIds: string[] }> = {};

  for (const record of records) {
    let matchedKey = '';
    let matchedVal = '';
    for (const k of candidateKeys) {
      const v = record.data[k]?.trim();
      if (v) {
        matchedKey = k;
        matchedVal = v;
        break;
      }
    }
    if (!matchedKey) {
      // Fallback: first non-empty field that looks like an ID or name
      const entries = Object.entries(record.data);
      for (const [k, v] of entries) {
        if (v && (k.toLowerCase().includes('reg') || k.toLowerCase().includes('id') || k.toLowerCase().includes('email'))) {
          matchedKey = k;
          matchedVal = v.trim();
          break;
        }
      }
    }
    if (!matchedKey || !matchedVal) continue;

    const normalized = `${matchedKey.toLowerCase()}::${matchedVal.toLowerCase().replace(/\s+/g, '')}`;
    if (!buckets[normalized]) {
      buckets[normalized] = { key: matchedKey, value: matchedVal, recordIds: [] };
    }
    buckets[normalized].recordIds.push(record.id);
  }

  return Object.values(buckets).filter((g) => g.recordIds.length > 1);
}

/**
 * Find records missing any required or empty optional tracked fields.
 */
export function findIncompleteRecords(
  form: DeptForm,
  records: FormRecord[]
): Array<{ recordId: string; missingLabels: string[] }> {
  const issues: Array<{ recordId: string; missingLabels: string[] }> = [];
  for (const rec of records) {
    const missingLabels: string[] = [];
    for (const field of form.fields) {
      const val = (rec.data[field.id] ?? '').trim();
      if (!val) {
        missingLabels.push(field.label);
      }
    }
    if (missingLabels.length > 0) {
      issues.push({ recordId: rec.id, missingLabels });
    }
  }
  return issues;
}

/**
 * Strictly validate a record against form schema required fields.
 * Returns a map of fieldId -> error message (empty object when valid).
 */
export function validateRecordInput(
  form: DeptForm,
  data: Record<string, string>
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of form.fields) {
    if (isAutoSubmissionTimestampField(field)) continue;
    const fieldError = validateFieldValue(field, data[field.id]);
    if (fieldError) {
      errors[field.id] = fieldError;
    }
  }
  return errors;
}

export interface RecordFilterOptions {
  search: string;
  semester: string;
  status: string;
  sortBy: 'submittedAt' | 'name' | 'status';
  sortDir: 'asc' | 'desc';
  aiMatchedIds?: string[] | null;
}

export function filterAndSortRecords(
  records: FormRecord[],
  options: RecordFilterOptions
): FormRecord[] {
  const searchLower = options.search.trim().toLowerCase();

  const filtered = records.filter((rec) => {
    if (options.aiMatchedIds && !options.aiMatchedIds.includes(rec.id)) {
      return false;
    }
    if (options.status && options.status !== 'All' && rec.status !== options.status) {
      return false;
    }
    if (options.semester && options.semester !== 'All') {
      const semVal = (rec.data.semester ?? rec.data.Semester ?? '').toLowerCase();
      if (!semVal.includes(options.semester.toLowerCase())) {
        return false;
      }
    }
    if (searchLower) {
      const haystack = [
        rec.status,
        rec.syncState,
        rec.notes ?? '',
        ...Object.values(rec.data),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(searchLower)) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    let cmp = 0;
    if (options.sortBy === 'submittedAt') {
      cmp = new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime();
    } else if (options.sortBy === 'status') {
      cmp = a.status.localeCompare(b.status);
    } else {
      const nameA = a.data.fullName ?? Object.values(a.data)[0] ?? '';
      const nameB = b.data.fullName ?? Object.values(b.data)[0] ?? '';
      cmp = nameA.localeCompare(nameB);
    }
    return options.sortDir === 'asc' ? cmp : -cmp;
  });
}

export function buildShareableFormUrl(
  formId: string,
  origin?: string,
  workspaceId?: string
): string {
  const base = origin || 'https://deptos.app';
  const orgPart = workspaceId ? `&org=${encodeURIComponent(workspaceId)}` : '';
  return `${base.replace(/\/$/, '')}/?form=${encodeURIComponent(formId)}${orgPart}`;
}

export function formatAnnouncementPost(
  form: DeptForm,
  tone: AnnouncementTone,
  settings: DeptSettings,
  origin?: string,
  customShareUrl?: string
): string {
  const link = (customShareUrl && customShareUrl.trim()) || buildShareableFormUrl(form.id, origin);
  const template = form.announcements?.[tone];
  if (template) {
    let output = template.replace(/\{\{FORM_URL\}\}/g, link);
    if (form.venueMapUrl && !output.includes(form.venueMapUrl)) {
      output += `\nLocation Map: ${form.venueMapUrl}`;
    }
    return output;
  }

  const venueLine = form.venue
    ? `Venue: ${form.venue}${form.venueMapUrl ? ` (${form.venueMapUrl})` : ''}`
    : '';
  const deadlineLine = form.deadline ? `Deadline: ${form.deadline}` : '';

  if (tone === 'urgent') {
    return `URGENT REMINDER — ${form.title}\n\n${form.description}\n${venueLine}\n${deadlineLine}\n\nSubmit immediately: ${link}\n\n${settings.defaultPostSignature}`;
  }
  if (tone === 'friendly') {
    return `Hi everyone! ${form.title} is now live.\n\n${form.description}\n${venueLine}\n${deadlineLine}\n\nFill out the form here: ${link}`;
  }
  return `OFFICIAL NOTICE — ${settings.departmentName}\n\n${form.title}\n${form.description}\n${venueLine}\n${deadlineLine}\n\nForm Link: ${link}\n\n${settings.defaultPostSignature}`;
}

export function computeDepartmentStats(
  forms: DeptForm[],
  records: FormRecord[],
  contacts: DeptContact[],
  notes: DeptNote[]
) {
  const activeForms = forms.filter((f) => f.status === 'Active').length;
  const totalRecords = records.length;
  const verifiedRecords = records.filter((r) => r.status === 'Verified').length;
  const pendingRecords = records.filter((r) => r.status === 'Pending').length;
  const flaggedRecords = records.filter((r) => r.status === 'Flagged').length;
  const duplicateGroups = forms.reduce((acc, form) => {
    const formRecs = records.filter((r) => r.formId === form.id);
    return acc + detectDuplicateRecords(formRecs).length;
  }, 0);
  const pinnedNotes = notes.filter((n) => n.pinned).length;

  return {
    totalForms: forms.length,
    activeForms,
    totalRecords,
    verifiedRecords,
    pendingRecords,
    flaggedRecords,
    duplicateGroups,
    totalContacts: contacts.length,
    pinnedNotes,
  };
}

export function parseBackupJson(raw: string): AppStateBackup {
  const parsed = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray(parsed.forms) ||
    !Array.isArray(parsed.records) ||
    !Array.isArray(parsed.contacts) ||
    !Array.isArray(parsed.notes) ||
    !parsed.settings
  ) {
    throw new Error('Invalid UETMEvents backup file format.');
  }
  return parsed as AppStateBackup;
}

export function getAppsScriptTemplate(settings: DeptSettings): string {
  const safeDept = (settings.departmentName || 'Organization Workspace').replace(/'/g, '');
  const safeOrg = (settings.universityName || 'Organization').replace(/'/g, '');
  return `/**
 * UETMEvents — Universal Google Apps Script Backend (Free 2-Minute Cloud Deployment)
 * Organization: ${safeOrg} — ${safeDept}
 *
 * Setup:
 * 1. Open https://script.google.com -> New Project -> paste this code.
 * 2. Click Deploy -> New Deployment -> Web App.
 * 3. Execute as: "Me" | Who has access: "Anyone".
 * 4. Copy the Web App URL (https://script.google.com/macros/s/.../exec) into Settings -> Universal Backend Connector.
 */

function doPost(e) {
  try {
    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var action = payload.action || 'ping';

    if (action === 'ping') {
      return jsonResponse({ ok: true, service: 'UETMEvents Universal Apps Script Backend', org: '${safeOrg}' });
    }

    if (action === 'createFormAndSheet') {
      var form = FormApp.create(payload.title || 'Organization Form');
      form.setDescription(payload.description || '');
      (payload.fields || []).forEach(function (field) {
        if (field.type === 'dropdown' && field.options && field.options.length) {
          form.addListItem().setTitle(field.label).setChoiceValues(field.options).setRequired(!!field.required);
        } else if (field.type === 'radio' && field.options && field.options.length) {
          form.addMultipleChoiceItem().setTitle(field.label).setChoiceValues(field.options).setRequired(!!field.required);
        } else if (field.type === 'date') {
          form.addDateItem().setTitle(field.label).setRequired(!!field.required);
        } else {
          form.addTextItem().setTitle(field.label).setRequired(!!field.required);
        }
      });

      var ss = SpreadsheetApp.create((payload.title || 'Form') + ' — Responses');
      form.setDestination(FormApp.DestinationType.SPREADSHEET, ss.getId());

      return jsonResponse({
        ok: true,
        googleFormId: form.getId(),
        googleFormUrl: form.getPublishedUrl(),
        googleSheetId: ss.getId(),
        googleSheetUrl: ss.getUrl()
      });
    }

    if (action === 'appendRecord' && payload.googleSheetId) {
      var sheet = SpreadsheetApp.openById(payload.googleSheetId).getSheets()[0];
      sheet.appendRow(payload.row || []);
      return jsonResponse({ ok: true });
    }

    if (action === 'getFormResponses' && payload.googleFormId) {
      var targetForm = FormApp.openById(payload.googleFormId);
      var rawResponses = targetForm.getResponses();
      var mapped = rawResponses.map(function (resp) {
        var answersByTitle = {};
        resp.getItemResponses().forEach(function (ir) {
          var val = ir.getResponse();
          answersByTitle[ir.getItem().getTitle()] = Array.isArray(val) ? val.join(', ') : String(val || '');
        });
        return {
          responseId: resp.getId(),
          submittedAt: resp.getTimestamp().toISOString(),
          respondentEmail: resp.getRespondentEmail() || '',
          answersByTitle: answersByTitle
        };
      });
      return jsonResponse({ ok: true, responses: mapped });
    }

    if (action === 'sendCertificateEmail' && payload.to) {
      var attachments = [];
      if (payload.pdfBase64 && payload.pdfFileName) {
        attachments.push(Utilities.newBlob(Utilities.base64Decode(payload.pdfBase64), 'application/pdf', payload.pdfFileName));
      }
      if (payload.pngBase64 && payload.pngFileName) {
        attachments.push(Utilities.newBlob(Utilities.base64Decode(payload.pngBase64), 'image/png', payload.pngFileName));
      }
      MailApp.sendEmail({
        to: payload.to,
        subject: payload.subject || 'Official Certificate',
        body: payload.body || 'Please find your official certificate attached.',
        name: payload.departmentName || '${safeDept}',
        attachments: attachments
      });
      return jsonResponse({ ok: true, sentTo: payload.to, certificateId: payload.certificateId || '' });
    }

    if (action === 'archiveDrive' && payload.fileName && payload.contentBase64) {
      var folderName = payload.folderName || '${safeDept} — Cloud Archive';
      var folders = DriveApp.getFoldersByName(folderName);
      var folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(folderName);
      var blob = Utilities.newBlob(
        Utilities.base64Decode(payload.contentBase64),
        payload.mimeType || 'application/pdf',
        payload.fileName
      );
      var file = folder.createFile(blob);
      return jsonResponse({ ok: true, fileUrl: file.getUrl() });
    }

    if (action === 'saveWorkspaceSnapshot' && payload.workspaceId && payload.snapshot) {
      var folderNameSync = 'UETMEvents Cloud Sync';
      var syncFolders = DriveApp.getFoldersByName(folderNameSync);
      var syncFolder = syncFolders.hasNext() ? syncFolders.next() : DriveApp.createFolder(folderNameSync);
      var snapName = 'workspace_' + payload.workspaceId + '.json';
      var existing = syncFolder.getFilesByName(snapName);
      var content = JSON.stringify(payload.snapshot);
      var savedFile = existing.hasNext()
        ? existing.next().setContent(content)
        : syncFolder.createFile(snapName, content, MimeType.PLAIN_TEXT);
      return jsonResponse({ ok: true, fileUrl: savedFile.getUrl(), updatedAt: new Date().toISOString() });
    }

    return jsonResponse({ ok: true, received: action });
  } catch (err) {
    return jsonResponse({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}`;
}

export const TAB_ORDER: readonly TabId[] = ['home', 'forms', 'records', 'attendance', 'queries', 'tools', 'logs', 'settings'] as const;

/**
 * Resolves horizontal left/right swipe gestures into the adjacent application tab.
 * Returns direction 1 (swipe left -> next tab), -1 (swipe right -> previous tab), or 0 (no change).
 */
export function resolveSwipeTab(
  currentTab: TabId,
  deltaX: number,
  deltaY: number,
  minDistance = 64
): { nextTab: TabId; direction: -1 | 0 | 1 } {
  if (Math.abs(deltaX) < minDistance) {
    return { nextTab: currentTab, direction: 0 };
  }
  if (Math.abs(deltaX) <= Math.abs(deltaY) * 1.35) {
    return { nextTab: currentTab, direction: 0 };
  }
  const idx = TAB_ORDER.indexOf(currentTab);
  if (idx === -1) return { nextTab: currentTab, direction: 0 };

  if (deltaX < 0 && idx < TAB_ORDER.length - 1) {
    return { nextTab: TAB_ORDER[idx + 1], direction: 1 };
  }
  if (deltaX > 0 && idx > 0) {
    return { nextTab: TAB_ORDER[idx - 1], direction: -1 };
  }
  return { nextTab: currentTab, direction: 0 };
}

/**
 * Determines whether the mobile bottom navigation dock should be visible.
 * Mobile bottom navigation dock remains permanently fixed and visible at all scroll positions,
 * matching native mobile app tab-bar behavior.
 */
export function shouldShowMobileDock(
  _scrollY: number,
  _canScroll: boolean,
  _threshold = 24
): boolean {
  return true;
}

/**
 * Computes a deterministic, official departmental verification code for an entry.
 */
export function getRecordVerificationCode(
  record: Pick<FormRecord, 'id' | 'formId' | 'verificationCode'>,
  refPrefix = 'ORG/2026'
): string {
  if (record.verificationCode && record.verificationCode.trim()) {
    return record.verificationCode.trim();
  }
  const cleanPrefix = refPrefix.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toUpperCase() || 'ORG';
  const idPart = record.id.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(-6) || 'ENTRY';
  // Simple deterministic 4-char checksum
  const seed = `${record.formId}:${record.id}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const check = (hash >>> 0).toString(36).toUpperCase().padStart(4, '0').slice(0, 4);
  return `${cleanPrefix}-${idPart}-${check}`;
}

export function buildVerificationUrl(
  recordId: string,
  verificationCode: string,
  origin?: string,
  workspaceId?: string
): string {
  const base = origin || 'https://deptos.app';
  const orgPart = workspaceId ? `&org=${encodeURIComponent(workspaceId)}` : '';
  return `${base.replace(/\/$/, '')}/?verify=${encodeURIComponent(recordId)}&code=${encodeURIComponent(verificationCode)}${orgPart}`;
}

function extractCleanEmailFromText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[^\s@<>,"'\\]+@[^\s@<>,"'\\]+\.[^\s@<>,"'\\]{2,}$/.test(trimmed)) {
    return trimmed;
  }
  const embedded = trimmed.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
  return embedded ? embedded[1].trim() : '';
}

export function extractRecordEmail(record: Pick<FormRecord, 'data' | 'lastEmailRecipient'>): string {
  const fromLast = extractCleanEmailFromText(record.lastEmailRecipient);
  if (fromLast) {
    return fromLast;
  }
  const directCandidates = [
    record.data.email,
    record.data.Email,
    record.data.emailAddress,
    record.data.email_address,
    record.data.studentEmail,
    record.data.participantEmail,
  ];
  for (const candidate of directCandidates) {
    const clean = extractCleanEmailFromText(candidate);
    if (clean) return clean;
  }
  for (const [key, val] of Object.entries(record.data)) {
    if (/e-?mail/i.test(key)) {
      const clean = extractCleanEmailFromText(val);
      if (clean) return clean;
    }
  }
  for (const val of Object.values(record.data)) {
    const clean = extractCleanEmailFromText(val);
    if (clean) return clean;
  }
  return '';
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmailValue(value: string): boolean {
  return SIMPLE_EMAIL_RE.test(String(value ?? '').trim());
}

export function isEmailFormField(field: Pick<FormField, 'id' | 'label' | 'type'>): boolean {
  if (field.type === 'email') return true;
  return /\b(e-?mail|mail)\b/i.test(`${field.id} ${field.label}`);
}

export function buildParticipantMailtoUrl(email: string, subject?: string, body?: string): string {
  const trimmed = String(email ?? '').trim();
  if (!isEmailValue(trimmed)) return '';
  const params: string[] = [];
  if (subject && subject.trim()) params.push(`subject=${encodeURIComponent(subject.trim())}`);
  if (body && body.trim()) params.push(`body=${encodeURIComponent(body.trim())}`);
  return `mailto:${encodeURIComponent(trimmed)}${params.length > 0 ? `?${params.join('&')}` : ''}`;
}

/**
 * Normalizes local or international phone/WhatsApp numbers into E.164 digits for wa.me links.
 * Converts local 03XXXXXXXXX (11-digit) or 3XXXXXXXXX (10-digit) mobile numbers to 923XXXXXXXXX.
 */
export function normalizePhoneForWhatsApp(rawPhone: string): string {
  const trimmed = String(rawPhone ?? '').trim();
  if (!trimmed) return '';
  let digits = trimmed.replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00') && digits.length > 9) {
    digits = digits.slice(2);
  } else if (/^03\d{9}$/.test(digits)) {
    digits = `92${digits.slice(1)}`;
  } else if (/^3\d{9}$/.test(digits)) {
    digits = `92${digits}`;
  }
  if (digits.length < 7 || digits.length > 15) return '';
  return digits;
}

export function buildWhatsAppChatUrl(rawPhone: string, prefillText?: string): string {
  const digits = normalizePhoneForWhatsApp(rawPhone);
  if (!digits) return '';
  if (prefillText && prefillText.trim()) {
    return `https://wa.me/${digits}?text=${encodeURIComponent(prefillText.trim())}`;
  }
  return `https://wa.me/${digits}`;
}

export function isPhoneFormField(field: Pick<FormField, 'id' | 'label' | 'type'>): boolean {
  if (field.type === 'phone') return true;
  const text = `${field.id} ${field.label}`;
  if (/\b(reg|registration|roll|cnic|seat|room|semester|cgpa|gpa|fee|amount|age|year|id)\b/i.test(text)) {
    return false;
  }
  return /\b(phone|whatsapp|wa|mobile|cell|tel|telephone|contact\s*no|contact\s*number|phone\s*no|phone\s*number|number)\b/i.test(
    text
  );
}

export function isLikelyPhoneValue(value: string): boolean {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return false;
  // Reject ISO dates like 2026-05-10 or slashed dates
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(trimmed) || /^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(trimmed)) {
    return false;
  }
  // Reject CNIC format XXXXX-XXXXXXX-X
  if (/^\d{5}-\d{7}-\d$/.test(trimmed)) return false;
  if (!/^[+\d][\d\s\-().]{8,20}$/.test(trimmed)) return false;
  const digits = trimmed.replace(/[^\d]/g, '');
  return digits.length >= 10 && digits.length <= 15;
}

export function extractRecordPhone(
  record: Pick<FormRecord, 'data'>,
  form?: Pick<DeptForm, 'fields'> | null
): string {
  if (form?.fields) {
    for (const field of form.fields) {
      if (isPhoneFormField(field)) {
        const val = (record.data[field.id] ?? '').trim();
        if (val && normalizePhoneForWhatsApp(val)) {
          return val;
        }
      }
    }
  }
  const directKeys = [
    'whatsapp',
    'phone',
    'mobile',
    'phoneNumber',
    'whatsappNumber',
    'contact',
    'contactNo',
    'contactNumber',
    'cell',
  ];
  for (const key of directKeys) {
    for (const [k, v] of Object.entries(record.data)) {
      if (k.toLowerCase() === key.toLowerCase() && typeof v === 'string') {
        const val = v.trim();
        if (val && normalizePhoneForWhatsApp(val)) return val;
      }
    }
  }
  for (const [k, v] of Object.entries(record.data)) {
    if (typeof v !== 'string') continue;
    if (/\b(reg|roll|cnic|date|id|fee|amount)\b/i.test(k)) continue;
    if (isLikelyPhoneValue(v) && normalizePhoneForWhatsApp(v)) {
      return v.trim();
    }
  }
  return '';
}

export function extractParticipantName(
  record: Pick<FormRecord, 'id' | 'data'>,
  form?: Pick<DeptForm, 'fields'> | null
): string {
  if (form?.fields) {
    const nameField = form.fields.find(
      (f) =>
        /\b(full\s*name|participant\s*name|student\s*name|candidate\s*name|name)\b/i.test(
          `${f.id} ${f.label}`
        ) && !/\b(father|guardian|mother|university|department|organization)\b/i.test(`${f.id} ${f.label}`)
    );
    if (nameField) {
      const val = (record.data[nameField.id] ?? '').trim();
      if (val) return val;
    }
  }
  const direct = (record.data.fullName || record.data.name || '').trim();
  if (direct) return direct;
  for (const val of Object.values(record.data)) {
    const s = String(val ?? '').trim();
    if (s && !isEmailValue(s) && !isLikelyPhoneValue(s)) {
      return s;
    }
  }
  return `Participant ${record.id.slice(-4)}`;
}

/**
 * Builds a directory contact for Tools -> Contacts & Share from a submitted participant record.
 * Uses a deterministic ID derived from the normalized phone number to prevent duplicates.
 */
export function buildContactFromRecord(
  record: FormRecord,
  form?: Pick<DeptForm, 'id' | 'title' | 'fields'> | null
): DeptContact | null {
  const phone = extractRecordPhone(record, form);
  const digits = normalizePhoneForWhatsApp(phone);
  if (!digits) return null;

  const name = extractParticipantName(record, form);
  const email = extractRecordEmail(record);
  const semester = (record.data.semester || record.data.Semester || '').trim() || undefined;
  const section = (record.data.section || record.data.Section || '').trim() || undefined;
  const role = form?.title ? `Participant · ${form.title}` : 'Form Participant';

  return {
    id: `cnt-part-${digits}`,
    name: name.slice(0, 140),
    role: role.slice(0, 140),
    category: 'Student Committee',
    semester,
    section,
    whatsapp: phone.slice(0, 60),
    email: email.slice(0, 254),
  };
}


function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeaderValue(value: string): string {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function wrapBase64(b64: string, width = 76): string {
  const clean = b64.replace(/\s+/g, '');
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += width) {
    lines.push(clean.slice(i, i + width));
  }
  return lines.join('\r\n');
}

export function encodeUtf8ToBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface VerificationEmailPayload {
  to: string;
  subject: string;
  participantName: string;
  eventTitle: string;
  venue: string;
  deadline: string;
  status: string;
  verificationCode: string;
  verificationUrl: string;
  departmentName: string;
  universityName: string;
  coordinatorName: string;
  customNote?: string;
  fieldRows: Array<{ label: string; value: string }>;
  qrPngBase64: string;
  pdfBase64: string;
  pdfFileName: string;
}

/**
 * Builds an RFC 2822 multipart/mixed MIME email containing an inline verification QR PNG,
 * a richly formatted HTML verification pass summary, and an attached official verification PDF.
 */
export function buildVerificationMimeEmail(payload: VerificationEmailPayload): {
  mime: string;
  rawBase64Url: string;
} {
  const mixedBoundary = 'deptos_mixed_boundary_98213';
  const relatedBoundary = 'deptos_related_boundary_47102';

  const safeTo = sanitizeHeaderValue(payload.to);
  const safeSubject = sanitizeHeaderValue(payload.subject);
  const safePdfName = sanitizeHeaderValue(payload.pdfFileName).replace(/"/g, '');

  const rowsHtml = payload.fieldRows
    .map(
      (r) =>
        `<tr><td style="padding:8px 12px;border-bottom:1px solid #E2E8F0;color:#475569;font-size:13px;font-weight:600;width:38%;">${escapeHtml(
          r.label
        )}</td><td style="padding:8px 12px;border-bottom:1px solid #E2E8F0;color:#0F172A;font-size:13px;">${escapeHtml(
          r.value || '—'
        )}</td></tr>`
    )
    .join('');

  const htmlBody = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#F8FAFC;font-family:Arial,Helvetica,sans-serif;color:#0F172A;">
    <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
      <div style="background:#78AC4F;padding:20px 24px;color:#FFFFFF;">
        <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;opacity:0.92;">${escapeHtml(
          payload.universityName
        )}</div>
        <div style="font-size:20px;font-weight:700;margin-top:4px;">${escapeHtml(
          payload.departmentName
        )}</div>
        <div style="font-size:13px;margin-top:6px;opacity:0.95;">Official Event Entry &amp; Verification Pass</div>
      </div>

      <div style="padding:24px;">
        <p style="margin:0 0 12px;font-size:14px;line-height:1.5;">Dear <strong>${escapeHtml(
          payload.participantName
        )}</strong>,</p>
        <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#334155;">
          Your registration entry for <strong>${escapeHtml(
            payload.eventTitle
          )}</strong> has been recorded. Please keep the attached PDF Verification Pass and QR code ready for departmental check-in.
        </p>

        ${
          payload.customNote?.trim()
            ? `<div style="margin:0 0 16px;padding:12px 14px;background:#ECF5E6;border:1px solid #C5DFB0;border-radius:10px;font-size:13px;color:#1E3A0F;">${escapeHtml(
                payload.customNote.trim()
              )}</div>`
            : ''
        }

        <div style="margin:0 0 18px;padding:16px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;text-align:center;">
          <div style="font-size:11px;font-weight:700;color:#4E7A2D;text-transform:uppercase;letter-spacing:0.06em;">Verification Code</div>
          <div style="font-family:monospace;font-size:16px;font-weight:700;color:#0F172A;margin:6px 0 12px;">${escapeHtml(
            payload.verificationCode
          )}</div>
          <img src="cid:verification-qr" alt="Verification QR Code" width="160" height="160" style="display:block;margin:0 auto;border:6px solid #FFFFFF;border-radius:10px;box-shadow:0 2px 8px rgba(15,23,42,0.08);" />
          <div style="margin-top:10px;font-size:12px;color:#475569;">Status: <strong>${escapeHtml(
            payload.status
          )}</strong>${payload.venue ? ` · Venue: ${escapeHtml(payload.venue)}` : ''}</div>
        </div>

        <table style="width:100%;border-collapse:collapse;margin-bottom:18px;border:1px solid #E2E8F0;border-radius:10px;overflow:hidden;">
          ${rowsHtml}
        </table>

        <p style="margin:0;font-size:12px;color:#64748B;line-height:1.5;">
          The complete official verification booklet (PDF) is attached to this email.<br/>
          Verification Link: <a href="${escapeHtml(
            payload.verificationUrl
          )}" style="color:#4E7A2D;">${escapeHtml(payload.verificationUrl)}</a>
        </p>
      </div>

      <div style="padding:14px 24px;background:#F8FAFC;border-top:1px solid #E2E8F0;font-size:12px;color:#64748B;">
        Issued by ${escapeHtml(payload.coordinatorName)} · ${escapeHtml(payload.departmentName)}, ${escapeHtml(
    payload.universityName
  )}
      </div>
    </div>
  </body>
</html>`;

  const cleanQrBase64 = payload.qrPngBase64.replace(/^data:image\/\w+;base64,/, '');
  const cleanPdfBase64 = payload.pdfBase64.replace(/^data:application\/pdf;base64,/, '');

  const mime = [
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    '',
    `--${mixedBoundary}`,
    `Content-Type: multipart/related; boundary="${relatedBoundary}"`,
    '',
    `--${relatedBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    htmlBody,
    '',
    `--${relatedBoundary}`,
    'Content-Type: image/png; name="verification-qr.png"',
    'Content-Transfer-Encoding: base64',
    'Content-ID: <verification-qr>',
    'Content-Disposition: inline; filename="verification-qr.png"',
    '',
    wrapBase64(cleanQrBase64),
    '',
    `--${relatedBoundary}--`,
    '',
    `--${mixedBoundary}`,
    `Content-Type: application/pdf; name="${safePdfName}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${safePdfName}"`,
    '',
    wrapBase64(cleanPdfBase64),
    '',
    `--${mixedBoundary}--`,
  ].join('\r\n');

  return {
    mime,
    rawBase64Url: encodeUtf8ToBase64Url(mime),
  };
}



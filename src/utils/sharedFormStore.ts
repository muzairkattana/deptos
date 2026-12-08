import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { DeptForm, FormRecord, LiveQuotaUsageSnapshot } from '../types.ts';
import { getRecordVerificationCode, validateRecordInput } from './deptLogic.ts';
import { checkDuplicateSubmission, evaluateFormAvailability } from './formLifecycle.ts';
import { computeQuotaCounts, evaluateQuotaForSubmission } from './formQuotas.ts';
import {
  sanitizePublicSubmissionPayload,
  type PublicBrandingSnapshot,
} from './formSync.ts';
import {
  validateSeminarAccessPin,
  validateSeminarRosterMatch,
} from './seminarCertificateClaim.ts';
import { DEFAULT_SETTINGS } from '../data/seedData.ts';
import {
  findStudentRegistrations,
  validateStudentLookupQuery,
  type StudentPortalWorkspaceSource,
} from './studentPortalEngine.ts';
import {
  buildCloudEntryFromPortalItem,
  type StudentPortalCloudEntry,
} from './studentPortalCache.ts';

export interface StoredPublicFormEntry {
  workspaceId: string;
  form: DeptForm;
  branding: PublicBrandingSnapshot;
  updatedAt: string;
}

export interface StoredPublicSubmissionEntry {
  workspaceId: string;
  record: FormRecord;
}

interface PersistedSharedFormsFile {
  version: number;
  forms: Record<string, StoredPublicFormEntry>;
  submissions: StoredPublicSubmissionEntry[];
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,120}$/;

function createEmptyStore(): PersistedSharedFormsFile {
  return { version: 1, forms: {}, submissions: [] };
}

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_RE.test(value.trim());
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class SharedFormStore {
  private readonly baseDir: string;
  private readonly filePath: string;
  private state: PersistedSharedFormsFile;

  constructor(baseDir?: string) {
    const resolvedBase = path.resolve(baseDir || path.join(process.cwd(), 'data'));
    const resolvedFile = path.resolve(resolvedBase, 'shared-forms.json');
    if (!resolvedFile.startsWith(resolvedBase + path.sep)) {
      throw new Error('Invalid store path configuration.');
    }
    this.baseDir = resolvedBase;
    this.filePath = resolvedFile;
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): PersistedSharedFormsFile {
    try {
      if (!fs.existsSync(this.filePath)) {
        return createEmptyStore();
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedSharedFormsFile>;
      if (!parsed || typeof parsed !== 'object') {
        return createEmptyStore();
      }
      return {
        version: 1,
        forms: parsed.forms && typeof parsed.forms === 'object' ? parsed.forms : {},
        submissions: Array.isArray(parsed.submissions) ? parsed.submissions : [],
      };
    } catch {
      return createEmptyStore();
    }
  }

  private persistToDisk(): void {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const tmpPath = path.resolve(
      this.baseDir,
      `shared-forms.${process.pid}.${Date.now()}.tmp`
    );
    if (!tmpPath.startsWith(this.baseDir + path.sep)) {
      throw new Error('Refused write outside store directory.');
    }
    fs.writeFileSync(tmpPath, JSON.stringify(this.state), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  upsertPublicForm(input: {
    workspaceId: string;
    form: DeptForm;
    branding: PublicBrandingSnapshot;
  }): { ok: true; formId: string; workspaceId: string } {
    if (!isValidId(input.workspaceId)) {
      throw new Error('Invalid workspaceId format.');
    }
    if (!input.form || !isValidId(input.form.id) || !Array.isArray(input.form.fields)) {
      throw new Error('Invalid form schema payload.');
    }

    const workspaceId = input.workspaceId.trim();
    const formId = input.form.id.trim();

    // Prevent another workspace from overwriting an existing form belonging to a different workspace
    const existing = this.state.forms[formId];
    if (existing && existing.workspaceId !== workspaceId) {
      throw new Error('Form belongs to a different workspace.');
    }

    this.state.forms[formId] = {
      workspaceId,
      form: {
        ...input.form,
        id: formId,
        title: String(input.form.title || 'Untitled Form').slice(0, 200),
        description: String(input.form.description || '').slice(0, 2000),
      },
      branding: {
        universityName: String(input.branding?.universityName || 'Organization').slice(0, 160),
        universityShortName: input.branding?.universityShortName
          ? String(input.branding.universityShortName).slice(0, 40)
          : undefined,
        departmentName: String(input.branding?.departmentName || 'Department').slice(0, 160),
        tagline: String(input.branding?.tagline || '').slice(0, 240),
        address: String(input.branding?.address || '').slice(0, 240),
        refPrefix: String(input.branding?.refPrefix || 'ORG/2026').slice(0, 40),
        logoDataUrl:
          typeof input.branding?.logoDataUrl === 'string' &&
          input.branding.logoDataUrl.length <= 2_500_000
            ? input.branding.logoDataUrl
            : '',
        universityLogoDataUrl:
          typeof input.branding?.universityLogoDataUrl === 'string' &&
          input.branding.universityLogoDataUrl.length <= 2_500_000
            ? input.branding.universityLogoDataUrl
            : '',
        extractedLogoColor: input.branding?.extractedLogoColor,
        autoMatchThemeToLogo: input.branding?.autoMatchThemeToLogo,
        accentColor: input.branding?.accentColor || '#1B3B8C',
      },
      updatedAt: new Date().toISOString(),
    };

    this.persistToDisk();
    return { ok: true, formId, workspaceId };
  }

  getPublicForm(formId: string, orgId?: string): {
    workspaceId: string;
    form: DeptForm;
    branding: PublicBrandingSnapshot;
    submissionCount: number;
    quotaCounts: LiveQuotaUsageSnapshot;
  } | null {
    if (!isValidId(formId)) return null;
    const entry = this.state.forms[formId.trim()];
    if (!entry) return null;
    if (orgId && isValidId(orgId) && entry.workspaceId !== orgId.trim()) {
      return null;
    }
    const existingForForm = this.state.submissions
      .filter((s) => s.workspaceId === entry.workspaceId && s.record.formId === entry.form.id)
      .map((s) => s.record);
    const quotaCounts = computeQuotaCounts(entry.form, existingForForm);
    return {
      workspaceId: entry.workspaceId,
      form: { ...entry.form, liveQuotaCounts: quotaCounts },
      branding: entry.branding,
      submissionCount: existingForForm.length,
      quotaCounts,
    };
  }

  submitPublicEntry(input: {
    formId: string;
    orgId?: string;
    data: unknown;
    attachments?: unknown;
    accessPin?: string;
  }):
    | { ok: true; record: FormRecord; workspaceId: string; submissionCount: number }
    | { ok: false; status: number; error: string; fieldErrors?: Record<string, string> } {
    if (!isValidId(input.formId)) {
      return { ok: false, status: 400, error: 'Invalid form identifier.' };
    }
    const entry = this.state.forms[input.formId.trim()];
    if (!entry) {
      return { ok: false, status: 404, error: 'Form not found or not published yet.' };
    }
    if (input.orgId && isValidId(input.orgId) && entry.workspaceId !== input.orgId.trim()) {
      return { ok: false, status: 404, error: 'Form not found for this organization.' };
    }

    const existingForForm = this.state.submissions
      .filter((s) => s.workspaceId === entry.workspaceId && s.record.formId === entry.form.id)
      .map((s) => s.record);

    const availability = evaluateFormAvailability(entry.form, existingForForm);
    if (!availability.canAccept) {
      return {
        ok: false,
        status: 409,
        error: availability.message || availability.reason || 'This form is currently not accepting responses.',
      };
    }

    const pinCheck = validateSeminarAccessPin(entry.form, input.accessPin);
    if (!pinCheck.valid) {
      return {
        ok: false,
        status: 403,
        error: pinCheck.error || 'Invalid Seminar Hall PIN.',
      };
    }

    const { data, attachments } = sanitizePublicSubmissionPayload(
      entry.form,
      input.data,
      input.attachments
    );

    const rosterCheck = validateSeminarRosterMatch(entry.form, data);
    if (!rosterCheck.valid) {
      return {
        ok: false,
        status: 403,
        error: rosterCheck.error || 'Not listed on the authorized seminar roster.',
      };
    }

    const fieldErrors = validateRecordInput(entry.form, data);
    if (Object.keys(fieldErrors).length > 0) {
      return {
        ok: false,
        status: 400,
        error: 'Please complete all required fields.',
        fieldErrors,
      };
    }

    const dup = checkDuplicateSubmission(entry.form, data, existingForForm);
    if (dup.isDuplicate) {
      return {
        ok: false,
        status: 409,
        error: `A submission with this ${dup.fieldLabel || 'identifier'} (${dup.matchedValue}) already exists for this form.`,
      };
    }

    const quotaCheck = evaluateQuotaForSubmission(entry.form, data, existingForForm);
    if (!quotaCheck.allowed) {
      return {
        ok: false,
        status: 409,
        error: quotaCheck.message || 'Seat quota for your selected department or university is full.',
      };
    }

    const newId = `pub-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const verificationCode = getRecordVerificationCode(
      { id: newId, formId: entry.form.id },
      entry.branding.refPrefix
    );

    const record: FormRecord = {
      id: newId,
      formId: entry.form.id,
      submittedAt: new Date().toISOString(),
      status: 'Pending',
      syncState: 'Synced',
      data,
      attachments: attachments.length > 0 ? attachments : undefined,
      verificationCode,
      certificateStatus: entry.form.certificateConfig?.enabled ? 'Pending' : 'Not Enabled',
      source: 'public-link',
      notes: 'Submitted via public shareable form link',
    };

    this.state.submissions.unshift({
      workspaceId: entry.workspaceId,
      record,
    });
    this.persistToDisk();

    return {
      ok: true,
      record,
      workspaceId: entry.workspaceId,
      submissionCount: existingForForm.length + 1,
    };
  }

  listWorkspaceSubmissions(workspaceId: string, formId?: string): FormRecord[] {
    if (!isValidId(workspaceId)) return [];
    const targetWs = workspaceId.trim();
    const targetForm = formId && isValidId(formId) ? formId.trim() : null;
    return this.state.submissions
      .filter(
        (s) =>
          s.workspaceId === targetWs &&
          (!targetForm || s.record.formId === targetForm)
      )
      .map((s) => s.record);
  }

  deleteForm(workspaceId: string, formId: string): boolean {
    if (!isValidId(workspaceId) || !isValidId(formId)) return false;
    const entry = this.state.forms[formId.trim()];
    if (!entry || entry.workspaceId !== workspaceId.trim()) return false;
    delete this.state.forms[formId.trim()];
    this.state.submissions = this.state.submissions.filter(
      (s) => !(s.workspaceId === workspaceId.trim() && s.record.formId === formId.trim())
    );
    this.persistToDisk();
    return true;
  }

  verifyRecord(recordId: string, code: string): {
    record: FormRecord;
    form: DeptForm;
    branding: PublicBrandingSnapshot;
  } | null {
    if (!isValidId(recordId) || typeof code !== 'string' || !code.trim()) {
      return null;
    }
    const cleanCode = code.trim().toUpperCase();
    const hit = this.state.submissions.find((s) => s.record.id === recordId.trim());
    if (!hit || !hit.record.verificationCode) return null;
    if (!timingSafeEqualString(hit.record.verificationCode.toUpperCase(), cleanCode)) {
      return null;
    }
    const formEntry = this.state.forms[hit.record.formId];
    if (!formEntry) return null;
    return {
      record: hit.record,
      form: formEntry.form,
      branding: formEntry.branding,
    };
  }

  /**
   * Privacy-safe exact-match lookup for Student Self-Service Portal.
   * Requires exact Email, Registration/Roll/CMS ID, or Verification Code (no directory listing),
   * and strips CNIC fields, base64 blobs, and internal admin notes.
   */
  lookupStudentRegistrations(
    rawQuery: string,
    origin?: string
  ): Array<{
    entry: StudentPortalCloudEntry;
    form: DeptForm;
    branding: PublicBrandingSnapshot;
  }> {
    const check = validateStudentLookupQuery(rawQuery);
    if (!check.valid) return [];

    const formsByWs = new Map<string, DeptForm[]>();
    const brandingByWs = new Map<string, PublicBrandingSnapshot>();
    const formEntryById = new Map<string, StoredPublicFormEntry>();

    for (const fEntry of Object.values(this.state.forms)) {
      if (!fEntry?.form?.id) continue;
      formEntryById.set(fEntry.form.id, fEntry);
      const list = formsByWs.get(fEntry.workspaceId) || [];
      list.push(fEntry.form);
      formsByWs.set(fEntry.workspaceId, list);
      if (!brandingByWs.has(fEntry.workspaceId)) {
        brandingByWs.set(fEntry.workspaceId, fEntry.branding);
      }
    }

    const recordsByWs = new Map<string, FormRecord[]>();
    for (const sub of this.state.submissions) {
      if (!sub?.record?.id) continue;
      const list = recordsByWs.get(sub.workspaceId) || [];
      list.push(sub.record);
      recordsByWs.set(sub.workspaceId, list);
    }

    const sources: StudentPortalWorkspaceSource[] = Array.from(
      new Set([...formsByWs.keys(), ...recordsByWs.keys()])
    ).map((wsId) => {
      const b = brandingByWs.get(wsId);
      const wsSettings = {
        ...DEFAULT_SETTINGS,
        ...(b || {}),
      };
      return {
        workspaceId: wsId,
        portalLabel: wsSettings.departmentName || wsSettings.universityName || 'University Portal',
        settings: wsSettings,
        forms: formsByWs.get(wsId) || [],
        records: recordsByWs.get(wsId) || [],
      };
    });

    const matched = findStudentRegistrations({
      query: rawQuery,
      sources,
      origin,
    });

    return matched.slice(0, 40).map((item) => {
      const storedForm = formEntryById.get(item.formId);
      return {
        entry: buildCloudEntryFromPortalItem(item),
        form: storedForm?.form || item.form,
        branding: storedForm?.branding || {
          universityName: item.settings.universityName,
          departmentName: item.settings.departmentName,
          tagline: item.settings.tagline,
          address: item.settings.address,
          logoDataUrl: '',
          universityLogoDataUrl: '',
          refPrefix: item.settings.refPrefix,
          accentColor: item.settings.accentColor,
        },
      };
    });
  }
}

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, isFirestoreConfigured, OperationType } from '../firebase';
import type {
  ContactCategory,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  FieldType,
  FormField,
  FormRecord,
  NoteColor,
  RecordAttachment,
  RecordStatus,
} from '../types';
import { getRecordVerificationCode } from '../utils/deptLogic';
import type { PublicBrandingSnapshot } from '../utils/formSync';
import {
  sanitizeAspectRatio,
  sanitizeChatModel,
  sanitizeFirestoreId,
  sanitizeImageSize,
  truncateString,
  type GeminiChatModelId,
  type GeminiImageAspectRatio,
  type GeminiImageSize,
} from '../utils/geminiStudioHelpers';

export interface CloudChatThreadDoc {
  id: string;
  ownerId: string;
  threadId: string;
  title: string;
  model: GeminiChatModelId;
  roleName: string;
  systemInstruction?: string;
  messageCount: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CloudChatMessageDoc {
  id: string;
  ownerId: string;
  threadId: string;
  role: 'user' | 'assistant';
  text: string;
  model?: string;
  createdAt?: unknown;
}

export interface CloudImageCreationDoc {
  id: string;
  ownerId: string;
  creationId: string;
  prompt: string;
  mode: 'create' | 'edit';
  model: string;
  aspectRatio: GeminiImageAspectRatio;
  imageSize: GeminiImageSize;
  caption?: string;
  createdAt?: unknown;
}

export interface LiveVerificationPassDoc {
  recordId: string;
  formId: string;
  verificationCode: string;
  participantName: string;
  status: RecordStatus;
  formTitle: string;
  departmentName: string;
  universityName: string;
  submittedAt: string;
}

const VALID_FIELD_TYPES: FieldType[] = [
  'text',
  'textarea',
  'number',
  'email',
  'phone',
  'dropdown',
  'radio',
  'checkbox',
  'date',
  'time',
  'datetime',
  'url',
  'rating',
  'file',
  'location',
];

function sanitizeFormFields(fields: FormField[] | undefined): FormField[] {
  if (!Array.isArray(fields)) return [];
  return fields.slice(0, 60).map((f, idx) => {
    const clean: FormField = {
      id: sanitizeFirestoreId(f.id || `field_${idx + 1}`, `field_${idx + 1}`),
      label: typeof f.label === 'string' ? f.label.slice(0, 120) : '',
      type: VALID_FIELD_TYPES.includes(f.type) ? f.type : 'text',
      required: Boolean(f.required),
    };
    if (f.placeholder && typeof f.placeholder === 'string') {
      clean.placeholder = truncateString(f.placeholder, 160);
    }
    if (Array.isArray(f.options) && f.options.length > 0) {
      clean.options = f.options
        .slice(0, 50)
        .map((opt) => truncateString(String(opt || ''), 120))
        .filter(Boolean);
    }
    return clean;
  });
}

function sanitizeBrandingForFirestore(
  branding: PublicBrandingSnapshot
): Record<string, string> {
  const out: Record<string, string> = {
    universityName: truncateString(branding.universityName || '', 160),
    departmentName: truncateString(branding.departmentName || '', 160),
    tagline: truncateString(branding.tagline || '', 200),
    address: truncateString(branding.address || '', 240),
    refPrefix: truncateString(branding.refPrefix || 'DEPT', 24),
    accentColor: truncateString(branding.accentColor || '#14532D', 32),
  };
  if (branding.universityShortName) {
    out.universityShortName = truncateString(branding.universityShortName, 40);
  }
  // Keep data URLs safely bounded below Firestore's 1MB doc cap
  if (branding.logoDataUrl && branding.logoDataUrl.length <= 220_000) {
    out.logoDataUrl = branding.logoDataUrl;
  }
  if (branding.universityLogoDataUrl && branding.universityLogoDataUrl.length <= 220_000) {
    out.universityLogoDataUrl = branding.universityLogoDataUrl;
  }
  return out;
}

function sanitizeSubmissionDataMap(raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = Object.entries(raw || {}).slice(0, 60);
  for (const [key, val] of entries) {
    const safeKey = truncateString(String(key || ''), 120);
    if (!safeKey) continue;
    out[safeKey] = truncateString(String(val ?? ''), 4000);
  }
  return out;
}

function sanitizeAttachmentsForFirestore(
  attachments: RecordAttachment[] | undefined
): RecordAttachment[] | undefined {
  if (!Array.isArray(attachments) || attachments.length === 0) return undefined;
  const cleaned: RecordAttachment[] = [];
  for (const att of attachments.slice(0, 3)) {
    if (!att || typeof att.dataUrl !== 'string') continue;
    if (!att.dataUrl.startsWith('data:image/')) continue;
    if (att.dataUrl.length > 180_000) continue;
    cleaned.push({
      id: sanitizeFirestoreId(att.id || `att_${Date.now()}`, 'att'),
      name: truncateString(att.name || 'image.jpg', 120, 'image.jpg'),
      kind:
        att.kind === 'photo' || att.kind === 'screenshot' || att.kind === 'document'
          ? att.kind
          : 'photo',
      dataUrl: att.dataUrl,
      uploadedAt: truncateString(att.uploadedAt || new Date().toISOString(), 64),
    });
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeCertificateConfigForFirestore(
  cfg: DeptForm['certificateConfig']
): Record<string, unknown> | undefined {
  if (!cfg || typeof cfg !== 'object') return undefined;
  const clone: Record<string, unknown> = { ...cfg };
  if (typeof clone.templateDataUrl === 'string' && clone.templateDataUrl.length > 260_000) {
    delete clone.templateDataUrl;
  }
  return JSON.parse(JSON.stringify(clone)) as Record<string, unknown>;
}

function sanitizeAnnouncementsForFirestore(
  ann: DeptForm['announcements'] | undefined
): { formal: string; friendly: string; urgent: string } {
  return {
    formal: truncateString(ann?.formal || '', 2000),
    friendly: truncateString(ann?.friendly || '', 2000),
    urgent: truncateString(ann?.urgent || '', 2000),
  };
}

// ============================================================================
// LIVE CROSS-DEVICE FORMS & SUBMISSIONS (Firestore Real-Time Cloud Storage)
// ============================================================================

function sanitizePaymentConfigForFirestore(
  cfg: DeptForm['paymentConfig']
): Record<string, unknown> | undefined {
  if (!cfg || typeof cfg !== 'object') return undefined;
  const amount =
    typeof cfg.amount === 'number' && Number.isFinite(cfg.amount) && cfg.amount >= 0
      ? Math.round(cfg.amount * 100) / 100
      : 0;
  return {
    enabled: Boolean(cfg.enabled),
    amount,
    currency: truncateString(cfg.currency || 'PKR', 8, 'PKR').toUpperCase(),
    refundable: cfg.refundable !== undefined ? Boolean(cfg.refundable) : true,
    instructions: truncateString(cfg.instructions || '', 500),
  };
}

function sanitizeRecordPaymentForFirestore(
  payment: FormRecord['payment']
): Record<string, unknown> | undefined {
  if (!payment || typeof payment !== 'object') return undefined;
  const validStatus = ['Unpaid', 'Paid', 'Refunded'].includes(String(payment.status))
    ? payment.status
    : 'Unpaid';
  const amountPaid =
    typeof payment.amountPaid === 'number' && Number.isFinite(payment.amountPaid) && payment.amountPaid >= 0
      ? Math.round(payment.amountPaid * 100) / 100
      : 0;
  const out: Record<string, unknown> = {
    status: validStatus,
    amountPaid,
  };
  if (payment.paidAt) out.paidAt = truncateString(payment.paidAt, 64);
  if (payment.paymentMethod) out.paymentMethod = truncateString(payment.paymentMethod, 40);
  if (payment.paymentReference) out.paymentReference = truncateString(payment.paymentReference, 120);
  if (typeof payment.refundAmount === 'number' && Number.isFinite(payment.refundAmount) && payment.refundAmount >= 0) {
    out.refundAmount = Math.round(payment.refundAmount * 100) / 100;
  }
  if (payment.refundedAt) out.refundedAt = truncateString(payment.refundedAt, 64);
  if (payment.refundMethod) out.refundMethod = truncateString(payment.refundMethod, 40);
  if (payment.refundReference) out.refundReference = truncateString(payment.refundReference, 120);
  if (payment.note) out.note = truncateString(payment.note, 400);
  return out;
}

/**
 * Publishes or updates a departmental form in /publicForms/{formId} so any mobile device
 * or visitor opening ?form={formId} loads the live schema & branding directly from Firestore.
 */
export async function publishPublicFormToFirestore(
  form: DeptForm,
  branding: PublicBrandingSnapshot,
  workspaceId: string,
  ownerId: string
): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const formId = sanitizeFirestoreId(form.id, 'form');
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'admin');
  const safeWorkspaceId = sanitizeFirestoreId(workspaceId, 'ws-primary');
  const docPath = `publicForms/${formId}`;

  const validStatus = ['Active', 'Paused', 'Closed', 'Draft'].includes(form.status)
    ? form.status
    : 'Active';

  const mutableFields: Record<string, unknown> = {
    workspaceId: safeWorkspaceId,
    title: truncateString(form.title, 200, 'Untitled Form'),
    description: truncateString(form.description || '', 2000),
    category: truncateString(form.category || 'General', 80),
    status: validStatus,
    deadline: truncateString(form.deadline || '', 40),
    venue: truncateString(form.venue || '', 200),
    maxResponses:
      typeof form.maxResponses === 'number' && Number.isFinite(form.maxResponses) && form.maxResponses >= 1
        ? Math.min(100000, Math.floor(form.maxResponses))
        : null,
    preventDuplicates: Boolean(form.preventDuplicates),
    fields: sanitizeFormFields(form.fields),
    branding: sanitizeBrandingForFirestore(branding),
    announcements: sanitizeAnnouncementsForFirestore(form.announcements),
    updatedAt: serverTimestamp(),
  };

  if (form.openAt) mutableFields.openAt = truncateString(form.openAt, 64);
  if (form.closeAt) mutableFields.closeAt = truncateString(form.closeAt, 64);
  if (form.closedMessage) mutableFields.closedMessage = truncateString(form.closedMessage, 400);
  const safeCert = sanitizeCertificateConfigForFirestore(form.certificateConfig);
  if (safeCert) mutableFields.certificateConfig = safeCert;
  const safePaymentCfg = sanitizePaymentConfigForFirestore(form.paymentConfig);
  if (safePaymentCfg) mutableFields.paymentConfig = safePaymentCfg;

  try {
    const ref = doc(db, 'publicForms', formId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, {
        formId,
        ownerId: safeOwnerId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deletePublicFormFromFirestore(formId: string): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const safeFormId = sanitizeFirestoreId(formId, 'form');
  const docPath = `publicForms/${safeFormId}`;
  try {
    await deleteDoc(doc(db, 'publicForms', safeFormId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

/**
 * Publicly fetches a form schema & safe branding directly from Firestore (/publicForms/{formId})
 * so candidates on mobile phones or other devices can open and fill the form anywhere.
 */
export async function fetchPublicFormFromFirestore(formId: string): Promise<{
  workspaceId: string;
  form: DeptForm;
  branding: PublicBrandingSnapshot;
} | null> {
  if (!isFirestoreConfigured || !db) return null;
  const safeFormId = sanitizeFirestoreId(formId, 'form');
  try {
    const snap = await getDoc(doc(db, 'publicForms', safeFormId));
    if (!snap.exists()) return null;
    const d = snap.data();
    const brandingRaw = (d.branding || {}) as Record<string, unknown>;
    const branding: PublicBrandingSnapshot = {
      universityName: String(brandingRaw.universityName || ''),
      universityShortName:
        typeof brandingRaw.universityShortName === 'string'
          ? brandingRaw.universityShortName
          : undefined,
      departmentName: String(brandingRaw.departmentName || ''),
      tagline: String(brandingRaw.tagline || ''),
      address: String(brandingRaw.address || ''),
      logoDataUrl: String(brandingRaw.logoDataUrl || ''),
      universityLogoDataUrl: String(brandingRaw.universityLogoDataUrl || ''),
      refPrefix: String(brandingRaw.refPrefix || 'DEPT'),
      accentColor: String(brandingRaw.accentColor || '#14532D'),
    };
    const form: DeptForm = {
      id: String(d.formId || snap.id),
      title: String(d.title || 'Registration Form'),
      description: String(d.description || ''),
      category: String(d.category || 'General'),
      status: (['Active', 'Paused', 'Closed', 'Draft'].includes(String(d.status))
        ? d.status
        : 'Active') as DeptForm['status'],
      deadline: String(d.deadline || ''),
      venue: String(d.venue || ''),
      maxResponses: typeof d.maxResponses === 'number' ? d.maxResponses : null,
      preventDuplicates: Boolean(d.preventDuplicates),
      openAt: typeof d.openAt === 'string' ? d.openAt : undefined,
      closeAt: typeof d.closeAt === 'string' ? d.closeAt : undefined,
      closedMessage: typeof d.closedMessage === 'string' ? d.closedMessage : undefined,
      certificateConfig:
        d.certificateConfig && typeof d.certificateConfig === 'object'
          ? (d.certificateConfig as DeptForm['certificateConfig'])
          : undefined,
      paymentConfig:
        d.paymentConfig && typeof d.paymentConfig === 'object'
          ? (d.paymentConfig as DeptForm['paymentConfig'])
          : undefined,
      createdAt:
        typeof d.createdAt?.toDate === 'function'
          ? d.createdAt.toDate().toISOString()
          : new Date().toISOString(),
      fields: sanitizeFormFields(d.fields as FormField[]),
      announcements:
        d.announcements && typeof d.announcements === 'object'
          ? sanitizeAnnouncementsForFirestore(d.announcements as DeptForm['announcements'])
          : { formal: '', friendly: '', urgent: '' },
    };
    return {
      workspaceId: String(d.workspaceId || 'ws-primary'),
      form,
      branding,
    };
  } catch {
    return null;
  }
}

/**
 * Writes a candidate's public form submission LIVE to Firestore (/submissions/{recordId})
 * and creates a minimal non-PII verification pass (/verificationPasses/{recordId}).
 * Signed-in admins receive this record instantaneously via real-time onSnapshot.
 */
export async function submitPublicFormToFirestore(params: {
  form: DeptForm;
  data: Record<string, string>;
  attachments?: RecordAttachment[];
  refPrefix: string;
  branding: PublicBrandingSnapshot;
}): Promise<FormRecord> {
  if (!isFirestoreConfigured || !db) {
    throw new Error('Firebase Firestore is not configured.');
  }
  const safeFormId = sanitizeFirestoreId(params.form.id, 'form');
  const recordId = sanitizeFirestoreId(
    `rec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    `rec-${Date.now()}`
  );
  const submittedAt = new Date().toISOString();
  const verificationCode = getRecordVerificationCode(
    { id: recordId, formId: safeFormId },
    params.refPrefix
  );
  const cleanData = sanitizeSubmissionDataMap(params.data);
  const cleanAttachments = sanitizeAttachmentsForFirestore(params.attachments);
  const certificateStatus: FormRecord['certificateStatus'] = params.form.certificateConfig?.enabled
    ? 'Pending'
    : 'Not Enabled';

  const docPath = `submissions/${recordId}`;
  try {
    await setDoc(doc(db, 'submissions', recordId), {
      recordId,
      formId: safeFormId,
      submittedAt,
      status: 'Pending',
      syncState: 'Synced',
      source: 'public-link',
      data: cleanData,
      ...(cleanAttachments ? { attachments: cleanAttachments } : {}),
      verificationCode,
      certificateStatus,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }

  // Best-effort non-PII verification pass for cross-device QR verification
  try {
    const participantName = truncateString(
      cleanData.fullName || Object.values(cleanData)[0] || 'Participant',
      160
    );
    await setDoc(doc(db, 'verificationPasses', recordId), {
      recordId,
      formId: safeFormId,
      verificationCode,
      participantName,
      status: 'Pending',
      formTitle: truncateString(params.form.title || 'Registration Form', 200),
      departmentName: truncateString(params.branding.departmentName || '', 160),
      universityName: truncateString(params.branding.universityName || '', 160),
      submittedAt,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking: primary submission is already persisted in /submissions
  }

  return {
    id: recordId,
    formId: safeFormId,
    submittedAt,
    status: 'Pending',
    syncState: 'Synced',
    source: 'public-link',
    data: cleanData,
    attachments: cleanAttachments,
    verificationCode,
    certificateStatus,
  };
}

export async function fetchVerificationPassFromFirestore(
  recordId: string
): Promise<LiveVerificationPassDoc | null> {
  if (!isFirestoreConfigured || !db) return null;
  const safeId = sanitizeFirestoreId(recordId, 'rec');
  try {
    const snap = await getDoc(doc(db, 'verificationPasses', safeId));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      recordId: String(d.recordId || snap.id),
      formId: String(d.formId || ''),
      verificationCode: String(d.verificationCode || ''),
      participantName: String(d.participantName || 'Participant'),
      status: (['Verified', 'Pending', 'Flagged'].includes(String(d.status))
        ? d.status
        : 'Pending') as RecordStatus,
      formTitle: String(d.formTitle || 'Registration Form'),
      departmentName: String(d.departmentName || ''),
      universityName: String(d.universityName || ''),
      submittedAt: String(d.submittedAt || ''),
    };
  } catch {
    return null;
  }
}

/**
 * Real-time listener for all live forms in /publicForms (for signed-in admins).
 */
export function subscribeToLivePublicForms(
  onForms: (forms: DeptForm[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db) {
    return () => {};
  }
  const q = query(collection(db, 'publicForms'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const items: DeptForm[] = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          id: String(d.formId || docSnap.id),
          title: String(d.title || 'Untitled Form'),
          description: String(d.description || ''),
          category: String(d.category || 'General'),
          status: (['Active', 'Paused', 'Closed', 'Draft'].includes(String(d.status))
            ? d.status
            : 'Active') as DeptForm['status'],
          deadline: String(d.deadline || ''),
          venue: String(d.venue || ''),
          maxResponses: typeof d.maxResponses === 'number' ? d.maxResponses : null,
          preventDuplicates: Boolean(d.preventDuplicates),
          openAt: typeof d.openAt === 'string' ? d.openAt : undefined,
          closeAt: typeof d.closeAt === 'string' ? d.closeAt : undefined,
          closedMessage: typeof d.closedMessage === 'string' ? d.closedMessage : undefined,
          certificateConfig:
            d.certificateConfig && typeof d.certificateConfig === 'object'
              ? (d.certificateConfig as DeptForm['certificateConfig'])
              : undefined,
          paymentConfig:
            d.paymentConfig && typeof d.paymentConfig === 'object'
              ? (d.paymentConfig as DeptForm['paymentConfig'])
              : undefined,
          createdAt:
            typeof d.createdAt?.toDate === 'function'
              ? d.createdAt.toDate().toISOString()
              : new Date().toISOString(),
          fields: sanitizeFormFields(d.fields as FormField[]),
          announcements:
            d.announcements && typeof d.announcements === 'object'
              ? sanitizeAnnouncementsForFirestore(d.announcements as DeptForm['announcements'])
              : { formal: '', friendly: '', urgent: '' },
        };
      });
      onForms(items);
    },
    (error) => {
      const wrapped = new Error(error.message || 'Live forms subscription failed.');
      onError?.(wrapped);
    }
  );
}

/**
 * Real-time listener for all live candidate submissions in /submissions (for signed-in admins).
 * Any mobile or external submission arrives live in milliseconds!
 */
export function subscribeToLiveSubmissions(
  onRecords: (records: FormRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db) {
    return () => {};
  }
  const q = query(collection(db, 'submissions'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const items: FormRecord[] = snap.docs
        .map((docSnap) => {
          const d = docSnap.data();
          const dataMap =
            d.data && typeof d.data === 'object' ? (d.data as Record<string, string>) : {};
          return {
            id: String(d.recordId || docSnap.id),
            formId: String(d.formId || ''),
            submittedAt: String(d.submittedAt || new Date().toISOString()),
            status: (['Verified', 'Pending', 'Flagged'].includes(String(d.status))
              ? d.status
              : 'Pending') as RecordStatus,
            syncState: (['Synced', 'Local Only', 'Sync Pending'].includes(String(d.syncState))
              ? d.syncState
              : 'Synced') as FormRecord['syncState'],
            source: (['local', 'public-link'].includes(String(d.source))
              ? d.source
              : 'public-link') as FormRecord['source'],
            data: dataMap,
            attachments: sanitizeAttachmentsForFirestore(d.attachments as RecordAttachment[]),
            notes: typeof d.notes === 'string' ? d.notes : undefined,
            verificationCode:
              typeof d.verificationCode === 'string' ? d.verificationCode : undefined,
            certificateStatus: (['Sent', 'Pending', 'Failed', 'Not Enabled'].includes(
              String(d.certificateStatus)
            )
              ? d.certificateStatus
              : 'Not Enabled') as FormRecord['certificateStatus'],
            certificateId: typeof d.certificateId === 'string' ? d.certificateId : undefined,
            payment:
              d.payment && typeof d.payment === 'object'
                ? (d.payment as FormRecord['payment'])
                : undefined,
          };
        })
        .sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
      onRecords(items);
    },
    (error) => {
      const wrapped = new Error(error.message || 'Live submissions subscription failed.');
      onError?.(wrapped);
    }
  );
}

/**
 * Persists an admin-created or admin-edited record live into /submissions/{recordId}
 * (and updates the matching verification pass status if present).
 */
export async function saveAdminSubmissionToFirestore(
  record: FormRecord,
  ownerId: string,
  meta?: { formTitle?: string; departmentName?: string; universityName?: string }
): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const recordId = sanitizeFirestoreId(record.id, 'rec');
  const formId = sanitizeFirestoreId(record.formId, 'form');
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'admin');
  const docPath = `submissions/${recordId}`;

  const validStatus: RecordStatus = ['Verified', 'Pending', 'Flagged'].includes(record.status)
    ? record.status
    : 'Pending';
  const validCert = ['Sent', 'Pending', 'Failed', 'Not Enabled'].includes(
    record.certificateStatus || ''
  )
    ? record.certificateStatus
    : 'Not Enabled';
  const cleanData = sanitizeSubmissionDataMap(record.data);
  const cleanAttachments = sanitizeAttachmentsForFirestore(record.attachments);

  const mutableFields: Record<string, unknown> = {
    status: validStatus,
    syncState: 'Synced',
    data: cleanData,
    verificationCode: truncateString(record.verificationCode || '', 80),
    certificateStatus: validCert,
    updatedAt: serverTimestamp(),
  };
  if (cleanAttachments) {
    mutableFields.attachments = cleanAttachments;
  }
  if (record.notes !== undefined) {
    mutableFields.notes = truncateString(record.notes || '', 2000);
  }
  if (record.certificateId) {
    mutableFields.certificateId = truncateString(record.certificateId, 120);
  }
  const safePayment = sanitizeRecordPaymentForFirestore(record.payment);
  if (safePayment) {
    mutableFields.payment = safePayment;
  }

  try {
    const ref = doc(db, 'submissions', recordId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, {
        recordId,
        formId,
        ownerId: safeOwnerId,
        submittedAt: truncateString(record.submittedAt || new Date().toISOString(), 64),
        source: record.source === 'public-link' ? 'public-link' : 'local',
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }

  // Keep verification pass status in sync
  if (record.verificationCode) {
    try {
      const passRef = doc(db, 'verificationPasses', recordId);
      const passSnap = await getDoc(passRef);
      const participantName = truncateString(
        cleanData.fullName || Object.values(cleanData)[0] || 'Participant',
        160
      );
      if (passSnap.exists()) {
        await updateDoc(passRef, {
          status: validStatus,
          participantName,
        });
      } else {
        await setDoc(passRef, {
          recordId,
          formId,
          verificationCode: truncateString(record.verificationCode, 80),
          participantName,
          status: validStatus,
          formTitle: truncateString(meta?.formTitle || 'Registration Form', 200),
          departmentName: truncateString(meta?.departmentName || '', 160),
          universityName: truncateString(meta?.universityName || '', 160),
          submittedAt: truncateString(record.submittedAt || new Date().toISOString(), 64),
          createdAt: serverTimestamp(),
        });
      }
    } catch {
      // Non-blocking
    }
  }
}

export async function deleteAdminSubmissionsFromFirestore(recordIds: string[]): Promise<void> {
  if (!isFirestoreConfigured || !db || recordIds.length === 0) return;
  for (const rawId of recordIds) {
    const recordId = sanitizeFirestoreId(rawId, 'rec');
    try {
      await deleteDoc(doc(db, 'submissions', recordId));
    } catch {
      // Continue deleting remaining records
    }
    try {
      await deleteDoc(doc(db, 'verificationPasses', recordId));
    } catch {
      // Ignore if pass didn't exist
    }
  }
}

// ============================================================================
// LIVE CONTACTS, NOTES & WORKSPACE BRANDING (Full Cross-Device Firebase Sync)
// ============================================================================

const VALID_CONTACT_CATEGORIES: ContactCategory[] = [
  'Faculty',
  'Class Rep (CR)',
  'Student Committee',
  'Admin Staff',
];

const VALID_NOTE_COLORS: NoteColor[] = ['white', 'sage', 'amber', 'sky', 'rose'];

export async function saveContactToFirestore(
  contact: DeptContact,
  ownerId: string
): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const contactId = sanitizeFirestoreId(contact.id, 'cnt');
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'admin');
  const docPath = `contacts/${contactId}`;
  const mutableFields: Record<string, unknown> = {
    name: truncateString(contact.name || 'Contact', 140, 'Contact'),
    role: truncateString(contact.role || 'Staff', 140, 'Staff'),
    category: VALID_CONTACT_CATEGORIES.includes(contact.category) ? contact.category : 'Faculty',
    semester: truncateString(contact.semester || '', 40),
    section: truncateString(contact.section || '', 40),
    whatsapp: truncateString(contact.whatsapp || '', 60),
    email: truncateString(contact.email || '', 254),
    updatedAt: serverTimestamp(),
  };
  try {
    const ref = doc(db, 'contacts', contactId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, {
        contactId,
        ownerId: safeOwnerId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteContactFromFirestore(contactId: string): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const safeId = sanitizeFirestoreId(contactId, 'cnt');
  try {
    await deleteDoc(doc(db, 'contacts', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `contacts/${safeId}`);
  }
}

export function subscribeToLiveContacts(
  onContacts: (contacts: DeptContact[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db) return () => {};
  const q = query(collection(db, 'contacts'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const items: DeptContact[] = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          id: String(d.contactId || docSnap.id),
          name: String(d.name || ''),
          role: String(d.role || ''),
          category: VALID_CONTACT_CATEGORIES.includes(d.category) ? d.category : 'Faculty',
          semester: typeof d.semester === 'string' && d.semester ? d.semester : undefined,
          section: typeof d.section === 'string' && d.section ? d.section : undefined,
          whatsapp: String(d.whatsapp || ''),
          email: String(d.email || ''),
        };
      });
      onContacts(items);
    },
    (error) => {
      onError?.(new Error(error.message || 'Live contacts subscription failed.'));
    }
  );
}

export async function saveNoteToFirestore(note: DeptNote, ownerId: string): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const noteId = sanitizeFirestoreId(note.id, 'note');
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'admin');
  const docPath = `notes/${noteId}`;
  const safeChecklist = Array.isArray(note.checklist)
    ? note.checklist.slice(0, 50).map((item, idx) => ({
        id: sanitizeFirestoreId(item.id || `ck_${idx}`, `ck_${idx}`),
        text: truncateString(item.text || '', 300),
        done: Boolean(item.done),
      }))
    : [];
  const mutableFields: Record<string, unknown> = {
    title: truncateString(note.title || 'Admin Note', 200, 'Admin Note'),
    content: truncateString(note.content || '', 4000),
    color: VALID_NOTE_COLORS.includes(note.color) ? note.color : 'white',
    pinned: Boolean(note.pinned),
    checklist: safeChecklist,
    updatedAt: serverTimestamp(),
  };
  if (note.dueDate) {
    mutableFields.dueDate = truncateString(note.dueDate, 40);
  }
  try {
    const ref = doc(db, 'notes', noteId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, {
        noteId,
        ownerId: safeOwnerId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteNoteFromFirestore(noteId: string): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const safeId = sanitizeFirestoreId(noteId, 'note');
  try {
    await deleteDoc(doc(db, 'notes', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `notes/${safeId}`);
  }
}

export function subscribeToLiveNotes(
  onNotes: (notes: DeptNote[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db) return () => {};
  const q = query(collection(db, 'notes'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const items: DeptNote[] = snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          id: String(d.noteId || docSnap.id),
          title: String(d.title || 'Admin Note'),
          content: String(d.content || ''),
          color: VALID_NOTE_COLORS.includes(d.color) ? d.color : 'white',
          pinned: Boolean(d.pinned),
          dueDate: typeof d.dueDate === 'string' && d.dueDate ? d.dueDate : undefined,
          checklist: Array.isArray(d.checklist)
            ? (d.checklist as DeptNote['checklist'])
            : [],
          updatedAt:
            typeof d.updatedAt?.toDate === 'function'
              ? d.updatedAt.toDate().toISOString()
              : new Date().toISOString(),
        };
      });
      onNotes(items);
    },
    (error) => {
      onError?.(new Error(error.message || 'Live notes subscription failed.'));
    }
  );
}

export async function saveWorkspaceConfigToFirestore(
  settings: DeptSettings,
  ownerId: string,
  configId = 'primary'
): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const safeConfigId = sanitizeFirestoreId(configId, 'primary');
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'admin');
  const docPath = `workspaceConfig/${safeConfigId}`;

  // Strip device-local PIN/biometric security fields; sync branding & operational config live
  const cleanSettings: Record<string, unknown> = {
    universityName: truncateString(settings.universityName || '', 160),
    universityShortName: truncateString(settings.universityShortName || '', 40),
    departmentName: truncateString(settings.departmentName || '', 160),
    tagline: truncateString(settings.tagline || '', 200),
    address: truncateString(settings.address || '', 240),
    adminName: truncateString(settings.adminName || '', 120),
    adminTitle: truncateString(settings.adminTitle || '', 120),
    hodName: truncateString(settings.hodName || '', 120),
    refPrefix: truncateString(settings.refPrefix || 'DEPT', 24),
    accentColor: truncateString(settings.accentColor || '#1B3B8C', 32),
    autoMatchThemeToLogo: Boolean(settings.autoMatchThemeToLogo),
    extractedLogoColor: truncateString(settings.extractedLogoColor || '', 32),
    defaultPostSignature: truncateString(settings.defaultPostSignature || '', 240),
    autoDuplicateCheck: Boolean(settings.autoDuplicateCheck),
    tableDensity: settings.tableDensity === 'compact' ? 'compact' : 'comfortable',
    defaultLandingTab: settings.defaultLandingTab || 'home',
  };
  if (settings.logoDataUrl && settings.logoDataUrl.length <= 220_000) {
    cleanSettings.logoDataUrl = settings.logoDataUrl;
  }
  if (settings.universityLogoDataUrl && settings.universityLogoDataUrl.length <= 220_000) {
    cleanSettings.universityLogoDataUrl = settings.universityLogoDataUrl;
  }
  if (settings.officialStampDataUrl && settings.officialStampDataUrl.length <= 180_000) {
    cleanSettings.officialStampDataUrl = settings.officialStampDataUrl;
  }
  if (settings.authorizedSignatureDataUrl && settings.authorizedSignatureDataUrl.length <= 180_000) {
    cleanSettings.authorizedSignatureDataUrl = settings.authorizedSignatureDataUrl;
  }

  try {
    const ref = doc(db, 'workspaceConfig', safeConfigId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        settings: cleanSettings,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        configId: safeConfigId,
        ownerId: safeOwnerId,
        settings: cleanSettings,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export function subscribeToWorkspaceConfig(
  onSettings: (patch: Partial<DeptSettings>) => void,
  onError?: (err: Error) => void,
  configId = 'primary'
): Unsubscribe {
  if (!isFirestoreConfigured || !db) return () => {};
  const safeConfigId = sanitizeFirestoreId(configId, 'primary');
  return onSnapshot(
    doc(db, 'workspaceConfig', safeConfigId),
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      if (d?.settings && typeof d.settings === 'object') {
        onSettings(d.settings as Partial<DeptSettings>);
      }
    },
    (error) => {
      onError?.(new Error(error.message || 'Live workspace settings subscription failed.'));
    }
  );
}

// ============================================================================
// USER PROFILE & LEGACY WORKSPACE SYNC HELPERS
// ============================================================================

/**
 * Syncs the authenticated Firebase user's public workspace profile and isolated private PII doc.
 */
export async function syncUserProfileToFirestore(
  user: User,
  departmentName: string,
  universityName: string
): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const uid = sanitizeFirestoreId(user.uid, 'user');
  const profilePath = `users/${uid}`;
  const privatePath = `users/${uid}/private/info`;

  try {
    const profileRef = doc(db, 'users', uid);
    const existingSnap = await getDoc(profileRef);
    const displayName = truncateString(
      user.displayName || user.email?.split('@')[0] || 'Admin',
      120,
      'Admin'
    );
    const photoUrl = truncateString(user.photoURL || '', 1000);
    const dept = truncateString(departmentName, 160);
    const uni = truncateString(universityName, 160);

    if (existingSnap.exists()) {
      await updateDoc(profileRef, {
        displayName,
        photoUrl,
        departmentName: dept,
        universityName: uni,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(profileRef, {
        uid,
        displayName,
        photoUrl,
        departmentName: dept,
        universityName: uni,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }

  if (user.email) {
    try {
      const privateRef = doc(db, 'users', uid, 'private', 'info');
      const existingPrivate = await getDoc(privateRef);
      const safeEmail = truncateString(user.email, 254, 'user@example.com');
      if (existingPrivate.exists()) {
        await updateDoc(privateRef, {
          email: safeEmail,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(privateRef, {
          uid,
          email: safeEmail,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, privatePath);
    }
  }
}

/**
 * Syncs all local forms, records, contacts, notes & branding into live Firebase Firestore.
 */
export async function syncWorkspaceToFirestore(
  user: User,
  forms: DeptForm[],
  records: FormRecord[],
  branding?: PublicBrandingSnapshot,
  workspaceId = 'ws-primary',
  extras?: { contacts?: DeptContact[]; notes?: DeptNote[]; settings?: DeptSettings }
): Promise<{ formsSynced: number; recordsSynced: number; contactsSynced: number; notesSynced: number }> {
  if (!isFirestoreConfigured || !db) {
    return { formsSynced: 0, recordsSynced: 0, contactsSynced: 0, notesSynced: 0 };
  }
  const uid = sanitizeFirestoreId(user.uid, 'user');
  let formsSynced = 0;
  let recordsSynced = 0;
  let contactsSynced = 0;
  let notesSynced = 0;
  const fallbackBranding: PublicBrandingSnapshot = branding || {
    universityName: '',
    departmentName: '',
    tagline: '',
    address: '',
    logoDataUrl: '',
    universityLogoDataUrl: '',
    refPrefix: 'DEPT',
    accentColor: '#1B3B8C',
  };

  if (extras?.settings) {
    await saveWorkspaceConfigToFirestore(extras.settings, uid);
  }

  for (const form of forms.slice(0, 50)) {
    await publishPublicFormToFirestore(form, fallbackBranding, workspaceId, uid);
    formsSynced++;
  }

  const formTitleMap = new Map(forms.map((f) => [f.id, f.title]));
  for (const rec of records.slice(0, 150)) {
    await saveAdminSubmissionToFirestore(rec, uid, {
      formTitle: formTitleMap.get(rec.formId),
      departmentName: fallbackBranding.departmentName,
      universityName: fallbackBranding.universityName,
    });
    recordsSynced++;
  }

  if (extras?.contacts) {
    for (const c of extras.contacts.slice(0, 100)) {
      await saveContactToFirestore(c, uid);
      contactsSynced++;
    }
  }

  if (extras?.notes) {
    for (const n of extras.notes.slice(0, 100)) {
      await saveNoteToFirestore(n, uid);
      notesSynced++;
    }
  }

  return { formsSynced, recordsSynced, contactsSynced, notesSynced };
}

export function subscribeToCloudChatThreads(
  userId: string,
  onThreads: (threads: CloudChatThreadDoc[]) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db) {
    onThreads([]);
    return () => {};
  }
  const uid = sanitizeFirestoreId(userId, 'user');
  const colPath = `users/${uid}/chatThreads`;
  const q = query(
    collection(db, 'users', uid, 'chatThreads'),
    where('ownerId', '==', uid),
    orderBy('updatedAt', 'desc')
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: CloudChatThreadDoc[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          threadId: String(data.threadId || d.id),
          title: String(data.title || 'New Conversation'),
          model: sanitizeChatModel(data.model),
          roleName: String(data.roleName || 'Department Operations Advisor'),
          systemInstruction:
            typeof data.systemInstruction === 'string' ? data.systemInstruction : '',
          messageCount: typeof data.messageCount === 'number' ? data.messageCount : 0,
          createdAt: data.createdAt,
          updatedAt: data.updatedAt,
        };
      });
      onThreads(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  );
}

export function subscribeToCloudChatMessages(
  userId: string,
  threadId: string,
  onMessages: (messages: CloudChatMessageDoc[]) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db) {
    onMessages([]);
    return () => {};
  }
  const uid = sanitizeFirestoreId(userId, 'user');
  const safeThreadId = sanitizeFirestoreId(threadId, 'thread');
  const colPath = `users/${uid}/chatThreads/${safeThreadId}/messages`;
  const q = query(
    collection(db, 'users', uid, 'chatThreads', safeThreadId, 'messages'),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'asc')
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: CloudChatMessageDoc[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          threadId: String(data.threadId || safeThreadId),
          role: data.role === 'assistant' ? 'assistant' : 'user',
          text: String(data.text || ''),
          model: typeof data.model === 'string' ? data.model : undefined,
          createdAt: data.createdAt,
        };
      });
      onMessages(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  );
}

export async function createCloudChatThread(params: {
  userId: string;
  threadId: string;
  title: string;
  model: GeminiChatModelId;
  roleName: string;
  systemInstruction: string;
}): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const uid = sanitizeFirestoreId(params.userId, 'user');
  const threadId = sanitizeFirestoreId(params.threadId, 'thread');
  const path = `users/${uid}/chatThreads/${threadId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'chatThreads', threadId), {
      ownerId: uid,
      threadId,
      title: truncateString(params.title, 160, 'New Gemini Chat'),
      model: sanitizeChatModel(params.model),
      roleName: truncateString(params.roleName, 100, 'Department Operations Advisor'),
      systemInstruction: truncateString(params.systemInstruction, 2000),
      messageCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudChatThreadMeta(params: {
  userId: string;
  threadId: string;
  title: string;
  model: GeminiChatModelId;
  roleName: string;
  systemInstruction: string;
  messageCount: number;
}): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const uid = sanitizeFirestoreId(params.userId, 'user');
  const threadId = sanitizeFirestoreId(params.threadId, 'thread');
  const path = `users/${uid}/chatThreads/${threadId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'chatThreads', threadId), {
      title: truncateString(params.title, 160, 'Gemini Chat'),
      model: sanitizeChatModel(params.model),
      roleName: truncateString(params.roleName, 100, 'Department Operations Advisor'),
      systemInstruction: truncateString(params.systemInstruction, 2000),
      messageCount: Math.max(0, Math.min(5000, Math.floor(params.messageCount))),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function appendCloudChatMessage(params: {
  userId: string;
  threadId: string;
  messageId: string;
  role: 'user' | 'assistant';
  text: string;
  model?: string;
}): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const uid = sanitizeFirestoreId(params.userId, 'user');
  const threadId = sanitizeFirestoreId(params.threadId, 'thread');
  const messageId = sanitizeFirestoreId(params.messageId, 'msg');
  const path = `users/${uid}/chatThreads/${threadId}/messages/${messageId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'chatThreads', threadId, 'messages', messageId), {
      ownerId: uid,
      threadId,
      role: params.role === 'assistant' ? 'assistant' : 'user',
      text: truncateString(params.text, 16000, ' '),
      ...(params.model ? { model: truncateString(params.model, 64) } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteCloudChatThread(userId: string, threadId: string): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const uid = sanitizeFirestoreId(userId, 'user');
  const safeThreadId = sanitizeFirestoreId(threadId, 'thread');
  const path = `users/${uid}/chatThreads/${safeThreadId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'chatThreads', safeThreadId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function logCloudImageCreation(params: {
  userId: string;
  creationId: string;
  prompt: string;
  mode: 'create' | 'edit';
  model: string;
  aspectRatio: GeminiImageAspectRatio;
  imageSize: GeminiImageSize;
  caption?: string;
}): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const uid = sanitizeFirestoreId(params.userId, 'user');
  const creationId = sanitizeFirestoreId(params.creationId, 'img');
  const path = `users/${uid}/imageCreations/${creationId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'imageCreations', creationId), {
      ownerId: uid,
      creationId,
      prompt: truncateString(params.prompt, 1200, 'Generated image'),
      mode: params.mode === 'edit' ? 'edit' : 'create',
      model: truncateString(params.model, 64, 'gemini-nano-banana-2.1'),
      aspectRatio: sanitizeAspectRatio(params.aspectRatio),
      imageSize: sanitizeImageSize(params.imageSize),
      ...(params.caption ? { caption: truncateString(params.caption, 1000) } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeToCloudImageCreations(
  userId: string,
  onItems: (items: CloudImageCreationDoc[]) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db) {
    onItems([]);
    return () => {};
  }
  const uid = sanitizeFirestoreId(userId, 'user');
  const colPath = `users/${uid}/imageCreations`;
  const q = query(
    collection(db, 'users', uid, 'imageCreations'),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'desc')
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: CloudImageCreationDoc[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          creationId: String(data.creationId || d.id),
          prompt: String(data.prompt || ''),
          mode: data.mode === 'edit' ? 'edit' : 'create',
          model: String(data.model || 'gemini-nano-banana-2.1'),
          aspectRatio: sanitizeAspectRatio(data.aspectRatio),
          imageSize: sanitizeImageSize(data.imageSize),
          caption: typeof data.caption === 'string' ? data.caption : undefined,
          createdAt: data.createdAt,
        };
      });
      onItems(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  );
}

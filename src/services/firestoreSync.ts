import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { auth, db, handleFirestoreError, isFirestoreConfigured, OperationType } from '../firebase';
import { buildPortalAuthHeaders } from '../utils/clientAuthHeaders';
import { resilientFetch } from '../utils/networkResilience';
import type {
  ContactCategory,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  FieldType,
  FormField,
  FormRecord,
  DepartmentPortalAccount,
  NoteColor,
  RecordAttachment,
  RecordStatus,
  StaffAccount,
  StaffActiveDevice,
  StaffAuditActionType,
  StaffAuditLogEntry,
  StaffDeviceType,
  StaffRoleId,
  UniversityBrandingConfig,
  UniversityRegistryState,
} from '../types';
import {
  computeDepartmentAccessDocId,
  DEPT_ACCESS_DOC_PREFIX,
  normalizeDepartmentEmail,
  normalizeLegacyCentralPortalName,
  UNIVERSITY_MASTER_CONFIG_ID,
  verifyDepartmentPassword,
} from '../utils/universityAdmin';
import { getRecordVerificationCode } from '../utils/deptLogic';
import {
  buildCloudEntryFromPortalItem,
  hydratePortalItemFromCloudEntry,
  type StudentPortalCloudEntry,
} from '../utils/studentPortalCache';
import {
  evaluateCertificateEligibility,
  findRegisteredParticipantForCertificateClaim,
  sanitizeRecordForPublicCertificateClaim,
  type CertificateEligibilityResult,
} from '../utils/certificateAutomationEngine';
import {
  extractAllStudentLookupTokens,
  findStudentRegistrations,
  normalizeLookupToken,
  normalizePhoneLookupToken,
  validateStudentLookupQuery,
  type StudentPortalRegistrationItem,
  type StudentPortalWorkspaceSource,
} from '../utils/studentPortalEngine';
import {
  computeStaffAccessDocId,
  isValidStaffRole,
  normalizeStaffUsername,
  STAFF_ACCESS_DOC_PREFIX,
  STAFF_PORTAL_DOC_PREFIX,
  STAFF_ROLE_DEFINITIONS,
  verifyStaffPasscode,
} from '../utils/staffRoles';
import {
  isSessionRevoked,
  normalizeIpAddress,
  sanitizeBatteryCharging,
  sanitizeBatteryLevel,
} from '../utils/deviceTelemetry';
import {
  ATTENDANCE_AT_KEY,
  ATTENDANCE_METHOD_KEY,
  ATTENDANCE_STATUS_KEY,
} from '../utils/attendanceEngine';
import {
  encodePaymentConfigMeta,
  encodePaymentMeta,
  extractCleanSubmissionDataAndPayment,
  extractPaymentConfigFromFormDoc,
  PAYMENT_CONFIG_BRANDING_META_KEY,
  PAYMENT_DATA_META_KEY,
} from '../utils/paymentLedger';
import {
  encodeQuotaConfigMeta,
  encodeQuotaCountsMeta,
  extractQuotaConfigFromFormDoc,
  extractQuotaCountsFromFormDoc,
  normalizeFormQuotaConfig,
  QUOTA_CONFIG_BRANDING_META_KEY,
  QUOTA_COUNTS_BRANDING_META_KEY,
} from '../utils/formQuotas';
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
import {
  computeCertificateCloudBudget,
  isCertificateOwnedByForm,
  sanitizeCertificateConfigForCloud,
} from '../utils/certificatePersistence';
import { upsertImmutableCreatedAtDoc } from '../utils/firestoreWriteQueue';
import {
  clearCloudWriteCache,
  isFirestoreQuotaError,
  isFirestoreQuotaPaused,
  markCloudWriteSynced,
  shouldSkipDuplicateCloudWrite,
  tripFirestoreQuotaGuard,
} from '../utils/firestoreQuotaGuard';
import {
  loadPermanentDeletedFormIds,
  recordPermanentDeletedFormIds,
} from '../utils/formDeletion';
import { DEFAULT_SETTINGS } from '../data/seedData';

export const STUDENT_INDEX_DOC_PREFIX = 'stuidx_';
export const DELETED_FORM_DOC_PREFIX = 'delform_';
export const DELETED_FORM_CATEGORY = '__deleted_form__';

function randomIdSuffix(byteLen = 4): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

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
  return fields.slice(0, 1000).map((f, idx) => {
    const clean: FormField = {
      id: sanitizeFirestoreId(f.id || `field_${idx + 1}`, `field_${idx + 1}`),
      label: typeof f.label === 'string' ? f.label.slice(0, 200) : '',
      type: VALID_FIELD_TYPES.includes(f.type) ? f.type : 'text',
      required: Boolean(f.required),
    };
    if (f.placeholder && typeof f.placeholder === 'string') {
      clean.placeholder = truncateString(f.placeholder, 240);
    }
    if (Array.isArray(f.options) && f.options.length > 0) {
      clean.options = f.options
        .slice(0, 1000)
        .map((opt) => truncateString(String(opt || ''), 200))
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
    departmentName: truncateString(
      normalizeLegacyCentralPortalName(branding.departmentName || ''),
      160
    ),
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

function sanitizeSubmissionDataMap(
  raw: Record<string, string>,
  maxEntries = 60
): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = Object.entries(raw || {})
    .filter(([key]) => key !== PAYMENT_DATA_META_KEY)
    .slice(0, maxEntries);
  for (const [key, val] of entries) {
    const safeKey = truncateString(String(key || ''), 120);
    if (!safeKey || safeKey === PAYMENT_DATA_META_KEY) continue;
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
  cfg: DeptForm['certificateConfig'],
  formId: string,
  maxDataUrlChars?: number
): Record<string, unknown> | undefined {
  return sanitizeCertificateConfigForCloud(cfg, formId, maxDataUrlChars);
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
  const rawFormId = String(form.id || '').trim();
  const formId = sanitizeFirestoreId(rawFormId, 'form');
  const localDeleted = loadPermanentDeletedFormIds();
  if (localDeleted.has(rawFormId) || localDeleted.has(formId)) {
    return;
  }
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'admin');
  const safeWorkspaceId = sanitizeFirestoreId(workspaceId, 'ws-primary');
  const docPath = `publicForms/${formId}`;

  const validStatus = ['Active', 'Paused', 'Closed', 'Draft'].includes(form.status)
    ? form.status
    : 'Active';

  const cleanBranding = sanitizeBrandingForFirestore(branding);
  const encodedPaymentCfg = encodePaymentConfigMeta(form.paymentConfig);
  if (encodedPaymentCfg) {
    cleanBranding[PAYMENT_CONFIG_BRANDING_META_KEY] = encodedPaymentCfg;
  }
  const encodedQuotaCfg = encodeQuotaConfigMeta(form.quotaConfig);
  if (encodedQuotaCfg) {
    cleanBranding[QUOTA_CONFIG_BRANDING_META_KEY] = encodedQuotaCfg;
  }
  const encodedQuotaCounts = encodeQuotaCountsMeta(form.liveQuotaCounts);
  if (encodedQuotaCounts) {
    cleanBranding[QUOTA_COUNTS_BRANDING_META_KEY] = encodedQuotaCounts;
  }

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
    branding: cleanBranding,
    announcements: sanitizeAnnouncementsForFirestore(form.announcements),
    updatedAt: serverTimestamp(),
  };

  mutableFields.openAt = form.openAt ? truncateString(form.openAt, 64) : '';
  mutableFields.closeAt = form.closeAt ? truncateString(form.closeAt, 64) : '';
  mutableFields.closedMessage = form.closedMessage
    ? truncateString(form.closedMessage, 400)
    : '';
  if (form.certificateConfig) {
    const baseWithoutCertBytes = JSON.stringify({
      formId,
      ownerId: safeOwnerId,
      ...mutableFields,
    }).length;
    let certBudget = computeCertificateCloudBudget(baseWithoutCertBytes);
    const desiredLen =
      typeof form.certificateConfig.templateDataUrl === 'string'
        ? form.certificateConfig.templateDataUrl.length
        : 0;
    // If branding logo data URLs crowd out the uploaded certificate template,
    // trim logo duplicates on this form doc so the certificate stays safely under Firestore's 1MB cap.
    if (desiredLen > 0 && desiredLen > certBudget && desiredLen <= 580_000) {
      const trimmedBranding: Record<string, string> = { ...cleanBranding };
      delete trimmedBranding.universityLogoDataUrl;
      if (
        computeCertificateCloudBudget(
          JSON.stringify({ formId, ownerId: safeOwnerId, ...mutableFields, branding: trimmedBranding })
            .length
        ) < desiredLen
      ) {
        delete trimmedBranding.logoDataUrl;
      }
      mutableFields.branding = trimmedBranding;
      certBudget = computeCertificateCloudBudget(
        JSON.stringify({ formId, ownerId: safeOwnerId, ...mutableFields }).length
      );
    }
    const safeCert = sanitizeCertificateConfigForFirestore(
      form.certificateConfig,
      formId,
      certBudget
    );
    if (safeCert) mutableFields.certificateConfig = safeCert;
  }

  const writeCacheKey = `publicForm:${formId}`;
  if (shouldSkipDuplicateCloudWrite(writeCacheKey, mutableFields)) {
    return;
  }

  try {
    const ref = doc(db, 'publicForms', formId);
    const tombstoneId = `${DELETED_FORM_DOC_PREFIX}${formId}`.slice(0, 120);
    // Never resurrect a form that already has a cloud tombstone in Firestore
    try {
      const tombSnap = await getDoc(doc(db, 'publicForms', tombstoneId));
      if (tombSnap.exists()) {
        recordPermanentDeletedFormIds([rawFormId, formId]);
        return;
      }
    } catch {
      // Proceed if tombstone check cannot complete (offline/transient)
    }

    await upsertImmutableCreatedAtDoc({
      docPath,
      checkExists: async () => (await getDoc(ref)).exists(),
      update: () => updateDoc(ref, mutableFields),
      create: () =>
        setDoc(ref, {
          formId,
          ownerId: safeOwnerId,
          ...mutableFields,
          createdAt: serverTimestamp(),
        }),
    });
    markCloudWriteSynced(writeCacheKey, mutableFields);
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
 * Checks whether a specific form has a permanent deletion tombstone (`publicForms/delform_<id>`)
 * in Firestore. Works publicly (no auth required) via `allow get` on `/publicForms/{formId}`.
 */
export async function isFormTombstonedInFirestore(formId: string): Promise<boolean> {
  if (!isFirestoreConfigured || !db) return false;
  const rawFormId = String(formId || '').trim();
  if (!rawFormId) return false;
  const safeFormId = sanitizeFirestoreId(rawFormId, 'form');
  const tombstoneId = `${DELETED_FORM_DOC_PREFIX}${safeFormId}`.slice(0, 120);
  try {
    const snap = await getDoc(doc(db, 'publicForms', tombstoneId));
    return snap.exists();
  } catch {
    return false;
  }
}

/**
 * Fetches all permanently deleted form IDs recorded as tombstones in Firestore
 * (for signed-in Admin sessions) so fresh accounts and secondary devices immediately
 * learn about every deleted form before syncing.
 */
export async function fetchDeletedFormIdsFromFirestore(): Promise<string[]> {
  if (!isFirestoreConfigured || !db || !auth?.currentUser || isFirestoreQuotaPaused()) {
    return [];
  }
  const deletedIds = new Set<string>();
  try {
    let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;
    for (let page = 0; page < 4; page += 1) {
      const q: Query<DocumentData> = lastDoc
        ? query(
            collection(db, 'publicForms'),
            where('category', '==', DELETED_FORM_CATEGORY),
            startAfter(lastDoc),
            limit(500)
          )
        : query(
            collection(db, 'publicForms'),
            where('category', '==', DELETED_FORM_CATEGORY),
            limit(500)
          );
      const snap = await getDocs(q);
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        const b = (d?.branding && typeof d.branding === 'object' ? d.branding : {}) as Record<
          string,
          unknown
        >;
        if (typeof b.deletedFormId === 'string' && b.deletedFormId.trim()) {
          deletedIds.add(b.deletedFormId.trim());
        }
        if (typeof b.deletedSafeFormId === 'string' && b.deletedSafeFormId.trim()) {
          deletedIds.add(b.deletedSafeFormId.trim());
        }
        if (docSnap.id.startsWith(DELETED_FORM_DOC_PREFIX)) {
          const suffix = docSnap.id.slice(DELETED_FORM_DOC_PREFIX.length).trim();
          if (suffix) deletedIds.add(suffix);
        }
      }
      if (snap.docs.length < 500) break;
      lastDoc = snap.docs[snap.docs.length - 1];
    }
  } catch {
    // Non-fatal
  }
  if (deletedIds.size > 0) {
    recordPermanentDeletedFormIds(deletedIds);
  }
  return Array.from(deletedIds);
}

/**
 * Permanently deletes a form and ALL associated submissions, verification passes,
 * student-portal index entries, and staff portal snapshots across Firestore, and writes
 * a security-rules-compliant durable tombstone (`publicForms/delform_<formId>`) so other
 * devices, tabs, fresh accounts, and Student Portal never show or resurrect it.
 */
export async function cascadeDeleteFormFromFirestore(params: {
  formId: string;
  knownRecordIds?: string[];
  knownRecords?: FormRecord[];
  deletedForm?: DeptForm | null;
  refPrefix?: string;
  workspaceId?: string;
  ownerId?: string;
}): Promise<{
  deletedFormDoc: boolean;
  wroteTombstone: boolean;
  deletedSubmissions: number;
  deletedPasses: number;
  prunedStudentIndexDocs: number;
  prunedStaffPortalDocs: number;
}> {
  const result = {
    deletedFormDoc: false,
    wroteTombstone: false,
    deletedSubmissions: 0,
    deletedPasses: 0,
    prunedStudentIndexDocs: 0,
    prunedStaffPortalDocs: 0,
  };
  if (!isFirestoreConfigured || !db) return result;
  const firestoreDb = db;
  const rawFormId = params.formId.trim();
  const safeFormId = sanitizeFirestoreId(rawFormId, 'form');
  const safeWorkspaceId = sanitizeFirestoreId(params.workspaceId || 'ws-primary', 'ws-primary');
  const effectiveOwnerId = auth?.currentUser?.uid || params.ownerId || 'admin';
  const safeOwnerId = sanitizeFirestoreId(effectiveOwnerId, 'admin');
  const targetFormIds = new Set<string>([rawFormId, safeFormId]);

  recordPermanentDeletedFormIds([rawFormId, safeFormId]);
  clearCloudWriteCache(`publicForm:${safeFormId}`);
  clearCloudWriteCache('stuidx:');

  // 1. Delete the live publicForms/{formId} document (both safe & raw IDs if distinct)
  for (const candidateFormId of targetFormIds) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(candidateFormId)) continue;
    try {
      await deleteDoc(doc(firestoreDb, 'publicForms', candidateFormId));
      result.deletedFormDoc = true;
    } catch {
      // Continue cascade even if doc was already deleted
    }
  }

  // 2. Write a durable, firestore.rules-compliant tombstone doc (`formId === tombstoneId`)
  //    so all connected, secondary, and future accounts permanently ignore this formId.
  try {
    const tombstoneId = `${DELETED_FORM_DOC_PREFIX}${safeFormId}`.slice(0, 120);
    const tombstoneRef = doc(firestoreDb, 'publicForms', tombstoneId);
    const tombstoneMutable = {
      workspaceId: safeWorkspaceId,
      title: 'Deleted Form Tombstone',
      description: '',
      category: DELETED_FORM_CATEGORY,
      status: 'Closed' as const,
      fields: [],
      branding: {
        __kind: 'deleted_form_tombstone_v1',
        deletedFormId: rawFormId,
        deletedSafeFormId: safeFormId,
        deletedAt: new Date().toISOString(),
      },
      updatedAt: serverTimestamp(),
    };
    await upsertImmutableCreatedAtDoc({
      docPath: `publicForms/${tombstoneId}`,
      checkExists: async () => (await getDoc(tombstoneRef)).exists(),
      update: () => updateDoc(tombstoneRef, tombstoneMutable),
      create: () =>
        setDoc(tombstoneRef, {
          formId: tombstoneId,
          ownerId: safeOwnerId,
          ...tombstoneMutable,
          createdAt: serverTimestamp(),
        }),
    });
    result.wroteTombstone = true;
  } catch {
    // Non-fatal if user is not signed into Firebase Auth (e.g., Department Portal); server tombstone still protects
  }

  // 3. Paginate and delete ALL submissions in /submissions matching formId + knownRecordIds
  const submissionIdsToDelete = new Set<string>();
  const collectedStudentIndexDocIds = new Set<string>();
  const refPrefix = params.refPrefix || 'ORG/2026';

  const collectIndexKeysForRecord = async (rec: FormRecord) => {
    try {
      const extracted = extractAllStudentLookupTokens(rec, params.deletedForm || undefined, refPrefix);
      const canonicalKeys: string[] = [];
      for (const em of extracted.emails) {
        if (em.trim()) canonicalKeys.push(`email:${em.trim().toLowerCase()}`);
      }
      for (const tok of extracted.idTokens) {
        const cleanTok = String(tok || '').trim();
        if (!cleanTok) continue;
        if (cleanTok.startsWith('phone:')) {
          canonicalKeys.push(cleanTok);
        } else {
          const norm = normalizeLookupToken(cleanTok);
          if (norm.length >= 4) canonicalKeys.push(`token:${norm}`);
          const phoneKey = normalizePhoneLookupToken(cleanTok);
          if (phoneKey) canonicalKeys.push(phoneKey);
        }
      }
      for (const ck of canonicalKeys) {
        const hash = await sha256HexClient(ck);
        collectedStudentIndexDocIds.add(`${STUDENT_INDEX_DOC_PREFIX}${hash.slice(0, 36)}`);
      }
    } catch {
      // Ignore individual key hashing errors
    }
  };

  for (const recId of params.knownRecordIds || []) {
    if (recId && recId.trim()) {
      submissionIdsToDelete.add(sanitizeFirestoreId(recId, 'rec'));
    }
  }
  for (const rec of params.knownRecords || []) {
    if (rec?.id) {
      submissionIdsToDelete.add(sanitizeFirestoreId(rec.id, 'rec'));
      await collectIndexKeysForRecord(rec);
    }
  }

  for (const candidateFormId of targetFormIds) {
    try {
      let lastSub: QueryDocumentSnapshot<DocumentData> | null = null;
      for (let page = 0; page < 8; page += 1) {
        const q: Query<DocumentData> = lastSub
          ? query(
              collection(firestoreDb, 'submissions'),
              where('formId', '==', candidateFormId),
              startAfter(lastSub),
              limit(500)
            )
          : query(
              collection(firestoreDb, 'submissions'),
              where('formId', '==', candidateFormId),
              limit(500)
            );
        const subsSnap = await getDocs(q);
        for (const sDoc of subsSnap.docs) {
          submissionIdsToDelete.add(sDoc.id);
          const d = sDoc.data();
          if (d?.data && typeof d.data === 'object') {
            const { data: dataMap } = extractCleanSubmissionDataAndPayment(d.data, d.payment);
            await collectIndexKeysForRecord({
              id: String(d.recordId || sDoc.id),
              formId: String(d.formId || candidateFormId),
              submittedAt: String(d.submittedAt || ''),
              status: 'Pending',
              syncState: 'Synced',
              data: dataMap,
              verificationCode: typeof d.verificationCode === 'string' ? d.verificationCode : undefined,
            });
          }
        }
        if (subsSnap.docs.length < 500) break;
        lastSub = subsSnap.docs[subsSnap.docs.length - 1];
      }
    } catch {
      // Ignore query failures and still delete knownRecordIds
    }
  }

  const subIdList = Array.from(submissionIdsToDelete);
  const BATCH = 10;
  for (let i = 0; i < subIdList.length; i += BATCH) {
    const chunk = subIdList.slice(i, i + BATCH);
    await Promise.all(
      chunk.map(async (subId) => {
        try {
          await deleteDoc(doc(firestoreDb, 'submissions', subId));
          result.deletedSubmissions += 1;
        } catch {
          // Ignore already-deleted docs
        }
        try {
          await deleteDoc(doc(firestoreDb, 'verificationPasses', subId));
          result.deletedPasses += 1;
        } catch {
          // Ignore already-deleted passes
        }
      })
    );
  }

  // 4. Paginate and delete any remaining /verificationPasses docs matching formId
  for (const candidateFormId of targetFormIds) {
    try {
      let lastPass: QueryDocumentSnapshot<DocumentData> | null = null;
      for (let page = 0; page < 8; page += 1) {
        const q: Query<DocumentData> = lastPass
          ? query(
              collection(firestoreDb, 'verificationPasses'),
              where('formId', '==', candidateFormId),
              startAfter(lastPass),
              limit(500)
            )
          : query(
              collection(firestoreDb, 'verificationPasses'),
              where('formId', '==', candidateFormId),
              limit(500)
            );
        const passSnap = await getDocs(q);
        for (let i = 0; i < passSnap.docs.length; i += BATCH) {
          const chunk = passSnap.docs.slice(i, i + BATCH);
          await Promise.all(
            chunk.map(async (pDoc) => {
              try {
                await deleteDoc(doc(firestoreDb, 'verificationPasses', pDoc.id));
                result.deletedPasses += 1;
              } catch {
                // Ignore
              }
            })
          );
        }
        if (passSnap.docs.length < 500) break;
        lastPass = passSnap.docs[passSnap.docs.length - 1];
      }
    } catch {
      // Ignore query errors
    }
  }

  // 5. Prune deleted form entries from ALL matching /publicForms/stuidx_* documents:
  //    (a) Directly targeted stuidx_* docs computed from every deleted student record (100% deterministic!)
  //    (b) Paginated sweep of ALL __student_index__ docs to catch any remaining stale references.
  const prunedIdxIds = new Set<string>();
  const pruneSingleStudentIndexDoc = async (docId: string, existingData?: Record<string, unknown>) => {
    if (prunedIdxIds.has(docId)) return;
    prunedIdxIds.add(docId);
    try {
      let data = existingData;
      if (!data) {
        const snap = await getDoc(doc(firestoreDb, 'publicForms', docId));
        if (!snap.exists()) return;
        data = snap.data() as Record<string, unknown>;
      }
      const branding = data?.branding as { entriesJson?: string } | undefined;
      if (!branding?.entriesJson) return;
      const entries = JSON.parse(branding.entriesJson) as StudentPortalCloudEntry[];
      if (!Array.isArray(entries)) return;
      const remaining = entries.filter((e) => {
        const eid = String(e?.formId || '').trim();
        return eid && !targetFormIds.has(eid) && !targetFormIds.has(sanitizeFirestoreId(eid, 'form'));
      });
      if (remaining.length === entries.length) return;
      if (remaining.length === 0) {
        await deleteDoc(doc(firestoreDb, 'publicForms', docId));
      } else {
        await updateDoc(doc(firestoreDb, 'publicForms', docId), {
          branding: {
            __kind: 'student_portal_index_v1',
            entriesJson: JSON.stringify(remaining),
            updatedAt: new Date().toISOString(),
          },
          updatedAt: serverTimestamp(),
        });
      }
      result.prunedStudentIndexDocs += 1;
    } catch {
      // Ignore malformed/inaccessible index docs
    }
  };

  // 5a. Direct targeted prune first
  const directIdxList = Array.from(collectedStudentIndexDocIds);
  for (let i = 0; i < directIdxList.length; i += BATCH) {
    await Promise.all(directIdxList.slice(i, i + BATCH).map((id) => pruneSingleStudentIndexDoc(id)));
  }

  // 5b. Paginated collection sweep
  try {
    let lastIdx: QueryDocumentSnapshot<DocumentData> | null = null;
    for (let page = 0; page < 8; page += 1) {
      const q: Query<DocumentData> = lastIdx
        ? query(
            collection(firestoreDb, 'publicForms'),
            where('category', '==', '__student_index__'),
            startAfter(lastIdx),
            limit(500)
          )
        : query(
            collection(firestoreDb, 'publicForms'),
            where('category', '==', '__student_index__'),
            limit(500)
          );
      const idxSnap = await getDocs(q);
      for (let i = 0; i < idxSnap.docs.length; i += BATCH) {
        const chunk = idxSnap.docs.slice(i, i + BATCH);
        await Promise.all(
          chunk.map((idxDoc) =>
            pruneSingleStudentIndexDoc(idxDoc.id, idxDoc.data() as Record<string, unknown>)
          )
        );
      }
      if (idxSnap.docs.length < 500) break;
      lastIdx = idxSnap.docs[idxSnap.docs.length - 1];
    }
  } catch {
    // Non-fatal
  }

  // 6. Prune deleted form & its records from any /publicForms/staffptl_* Staff Portal snapshots
  try {
    const staffSnap = await getDocs(
      query(collection(firestoreDb, 'publicForms'), where('category', '==', '__staff_portal__'), limit(100))
    );
    for (const sDoc of staffSnap.docs) {
      try {
        const d = sDoc.data();
        const b = (d?.branding && typeof d.branding === 'object' ? d.branding : {}) as Record<
          string,
          unknown
        >;
        if (typeof b.snapshotJson !== 'string') continue;
        const parsed = JSON.parse(b.snapshotJson) as {
          forms?: DeptForm[];
          records?: FormRecord[];
          [k: string]: unknown;
        };
        if (!parsed || typeof parsed !== 'object') continue;
        const origForms = Array.isArray(parsed.forms) ? parsed.forms : [];
        const origRecs = Array.isArray(parsed.records) ? parsed.records : [];
        const nextForms = origForms.filter((f) => !targetFormIds.has(String(f?.id || '')));
        const nextRecs = origRecs.filter((r) => !targetFormIds.has(String(r?.formId || '')));
        if (nextForms.length !== origForms.length || nextRecs.length !== origRecs.length) {
          await updateDoc(doc(firestoreDb, 'publicForms', sDoc.id), {
            branding: {
              ...b,
              snapshotJson: JSON.stringify({
                ...parsed,
                forms: nextForms,
                records: nextRecs,
              }),
            },
            updatedAt: serverTimestamp(),
          });
          result.prunedStaffPortalDocs += 1;
        }
      } catch {
        // Ignore individual staff portal snapshot errors
      }
    }
  } catch {
    // Non-fatal
  }

  return result;
}

/**
 * Publicly fetches a form schema & safe branding directly from Firestore (/publicForms/{formId})
 * so candidates on mobile phones or other devices can open and fill the form anywhere.
 */
export async function fetchPublicFormFromFirestore(
  formId: string,
  options?: { retries?: number; retryDelayMs?: number }
): Promise<{
  workspaceId: string;
  form: DeptForm;
  branding: PublicBrandingSnapshot;
} | null> {
  if (!isFirestoreConfigured || !db) return null;
  const rawFormId = formId.trim();
  if (!rawFormId) return null;
  const safeFormId = sanitizeFirestoreId(rawFormId, 'form');
  const candidateIds = [safeFormId];
  if (rawFormId !== safeFormId && /^[a-zA-Z0-9_-]{1,120}$/.test(rawFormId)) {
    candidateIds.push(rawFormId);
  }
  const blockedPrefixes = [
    STAFF_ACCESS_DOC_PREFIX,
    STAFF_PORTAL_DOC_PREFIX,
    DEPT_ACCESS_DOC_PREFIX,
    STUDENT_INDEX_DOC_PREFIX,
    DELETED_FORM_DOC_PREFIX,
  ];
  if (candidateIds.some((id) => blockedPrefixes.some((p) => id.startsWith(p)))) {
    return null;
  }

  const maxRetries = Math.max(0, Math.min(3, options?.retries ?? 1));
  const retryDelayMs = Math.max(200, options?.retryDelayMs ?? 800);

  let snap = null as Awaited<ReturnType<typeof getDoc>> | null;
  let lastError: unknown = null;
  const tombstoneId = `${DELETED_FORM_DOC_PREFIX}${safeFormId}`.slice(0, 120);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    lastError = null;
    try {
      const tombSnap = await getDoc(doc(db, 'publicForms', tombstoneId)).catch(() => null);
      if (tombSnap && tombSnap.exists()) {
        recordPermanentDeletedFormIds([rawFormId, safeFormId]);
        return null;
      }
      for (const candidateId of candidateIds) {
        const res = await getDoc(doc(db, 'publicForms', candidateId));
        if (res.exists()) {
          snap = res;
          break;
        }
      }
      break;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
      }
    }
  }

  if (lastError && !snap) {
    throw lastError;
  }
  if (!snap || !snap.exists()) return null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = snap.data() as Record<string, any>;
  if (
    d.category === '__staff_access__' ||
    d.category === '__staff_portal__' ||
    d.category === '__dept_access__' ||
    d.category === '__student_index__' ||
    d.category === DELETED_FORM_CATEGORY
  ) {
    return null;
  }
  const brandingRaw = (d.branding || {}) as Record<string, unknown>;
  const branding: PublicBrandingSnapshot = {
    universityName: String(brandingRaw.universityName || ''),
    universityShortName:
      typeof brandingRaw.universityShortName === 'string'
        ? brandingRaw.universityShortName
        : undefined,
    departmentName: normalizeLegacyCentralPortalName(String(brandingRaw.departmentName || '')),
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
      d.certificateConfig &&
      typeof d.certificateConfig === 'object' &&
      (!(d.certificateConfig as DeptForm['certificateConfig'])?.ownerFormId ||
        isCertificateOwnedByForm(
          d.certificateConfig as DeptForm['certificateConfig'],
          String(d.formId || snap.id)
        ) ||
        !(d.certificateConfig as DeptForm['certificateConfig'])?.templateDataUrl)
        ? (d.certificateConfig as DeptForm['certificateConfig'])
        : undefined,
    paymentConfig: extractPaymentConfigFromFormDoc(d.branding, d.paymentConfig),
    quotaConfig: extractQuotaConfigFromFormDoc(d.branding),
    liveQuotaCounts: extractQuotaCountsFromFormDoc(d.branding),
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
    `rec-${Date.now()}-${randomIdSuffix(4)}`,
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

function parsePublicFormsSnapshot(snap: QuerySnapshot<DocumentData>): {
  items: DeptForm[];
  tombstonedIds: string[];
} {
  const tombstonedIds = new Set<string>();
  for (const docSnap of snap.docs) {
    const d = docSnap.data();
    if (docSnap.id.startsWith(DELETED_FORM_DOC_PREFIX) || d?.category === DELETED_FORM_CATEGORY) {
      const b = (d?.branding && typeof d.branding === 'object' ? d.branding : {}) as Record<
        string,
        unknown
      >;
      const rawId = typeof b.deletedFormId === 'string' ? b.deletedFormId.trim() : '';
      const safeBrandingId =
        typeof b.deletedSafeFormId === 'string' ? b.deletedSafeFormId.trim() : '';
      const legacyFieldId = typeof d?.formId === 'string' ? d.formId.trim() : '';
      if (rawId) tombstonedIds.add(rawId);
      if (safeBrandingId) tombstonedIds.add(safeBrandingId);
      if (legacyFieldId && !legacyFieldId.startsWith(DELETED_FORM_DOC_PREFIX)) {
        tombstonedIds.add(legacyFieldId);
      }
      const suffix = docSnap.id.startsWith(DELETED_FORM_DOC_PREFIX)
        ? docSnap.id.slice(DELETED_FORM_DOC_PREFIX.length)
        : '';
      if (suffix) tombstonedIds.add(suffix);
    }
  }

  const items: DeptForm[] = snap.docs
    .filter((docSnap) => {
      if (
        docSnap.id.startsWith(STAFF_ACCESS_DOC_PREFIX) ||
        docSnap.id.startsWith(STAFF_PORTAL_DOC_PREFIX) ||
        docSnap.id.startsWith(DEPT_ACCESS_DOC_PREFIX) ||
        docSnap.id.startsWith(STUDENT_INDEX_DOC_PREFIX) ||
        docSnap.id.startsWith(DELETED_FORM_DOC_PREFIX)
      ) {
        return false;
      }
      const d = docSnap.data();
      const cat = d?.category;
      if (
        cat === '__staff_access__' ||
        cat === '__staff_portal__' ||
        cat === '__dept_access__' ||
        cat === '__student_index__' ||
        cat === DELETED_FORM_CATEGORY
      ) {
        return false;
      }
      const candidateId = String(d?.formId || docSnap.id);
      if (tombstonedIds.has(candidateId) || tombstonedIds.has(docSnap.id)) {
        return false;
      }
      return true;
    })
    .map((docSnap) => {
      const d = docSnap.data();
      return {
        id: String(d.formId || docSnap.id),
        workspaceId:
          typeof d.workspaceId === 'string' && d.workspaceId.trim()
            ? d.workspaceId.trim()
            : undefined,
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
          d.certificateConfig &&
          typeof d.certificateConfig === 'object' &&
          (!(d.certificateConfig as DeptForm['certificateConfig'])?.ownerFormId ||
            isCertificateOwnedByForm(
              d.certificateConfig as DeptForm['certificateConfig'],
              String(d.formId || docSnap.id)
            ) ||
            !(d.certificateConfig as DeptForm['certificateConfig'])?.templateDataUrl)
            ? (d.certificateConfig as DeptForm['certificateConfig'])
            : undefined,
        paymentConfig: extractPaymentConfigFromFormDoc(d.branding, d.paymentConfig),
        quotaConfig: extractQuotaConfigFromFormDoc(d.branding),
        liveQuotaCounts: extractQuotaCountsFromFormDoc(d.branding),
        createdAt:
          typeof d.createdAt?.toDate === 'function'
            ? d.createdAt.toDate().toISOString()
            : typeof d.createdAt === 'string' && d.createdAt.trim()
              ? d.createdAt
              : '',
        fields: sanitizeFormFields(d.fields as FormField[]),
        announcements:
          d.announcements && typeof d.announcements === 'object'
            ? sanitizeAnnouncementsForFirestore(d.announcements as DeptForm['announcements'])
            : { formal: '', friendly: '', urgent: '' },
      };
    });

  return {
    items,
    tombstonedIds: Array.from(tombstonedIds),
  };
}

/**
 * Real-time listener for all live forms in /publicForms (for signed-in admins).
 * Automatically falls back from server-side `not-in` filtering to a plain bounded
 * collection listener if any Firestore index/query constraint error occurs.
 */
export function subscribeToLivePublicForms(
  onForms: (forms: DeptForm[]) => void,
  onError?: (err: Error) => void,
  onDeletedFormIds?: (deletedFormIds: string[]) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) {
    return () => {};
  }
  let disposed = false;
  let activeUnsub: Unsubscribe = () => {};

  const handleSnap = (snap: QuerySnapshot<DocumentData>) => {
    if (disposed) return;
    const { items, tombstonedIds } = parsePublicFormsSnapshot(snap);
    if (tombstonedIds.length > 0) {
      onDeletedFormIds?.(tombstonedIds);
    }
    onForms(items);
  };

  const attachFallbackListener = () => {
    if (disposed || !db || isFirestoreQuotaPaused()) return;
    const fallbackQuery = query(collection(db, 'publicForms'), limit(450));
    activeUnsub = onSnapshot(
      fallbackQuery,
      handleSnap,
      (fallbackErr) => {
        if (disposed) return;
        if (isFirestoreQuotaError(fallbackErr)) {
          tripFirestoreQuotaGuard(fallbackErr);
        }
        onError?.(new Error(fallbackErr.message || 'Live forms subscription failed.'));
      }
    );
  };

  const attachOwnerScopedListener = () => {
    const uid = auth?.currentUser?.uid;
    if (disposed || !db || !uid || isFirestoreQuotaPaused()) return;
    const ownerQuery = query(
      collection(db, 'publicForms'),
      where('ownerId', '==', uid),
      limit(450)
    );
    activeUnsub = onSnapshot(
      ownerQuery,
      handleSnap,
      (ownerErr) => {
        if (disposed) return;
        if (isFirestoreQuotaError(ownerErr)) {
          tripFirestoreQuotaGuard(ownerErr);
        }
        onError?.(new Error(ownerErr.message || 'Live forms subscription failed.'));
      }
    );
  };

  // Filter out internal high-volume lookup/access docs server-side so Student Portal index writes
  // never echo back into admin dashboards and burn daily real-time update/read quota.
  const primaryQuery = query(
    collection(db, 'publicForms'),
    where('category', 'not-in', [
      '__student_index__',
      '__staff_access__',
      '__staff_portal__',
      '__dept_access__',
    ]),
    limit(400)
  );
  activeUnsub = onSnapshot(
    primaryQuery,
    handleSnap,
    (error) => {
      if (disposed) return;
      if (isFirestoreQuotaError(error)) {
        tripFirestoreQuotaGuard(error);
        onError?.(new Error(error.message || 'Live forms subscription paused due to quota.'));
        return;
      }
      const msg = error?.message || '';
      const code = (error as { code?: string })?.code || '';
      if (/permission|insufficient/i.test(msg) || code === 'permission-denied') {
        // Non-super-admin accounts can only list their own forms under strict rules
        if (auth?.currentUser?.uid) {
          try {
            activeUnsub();
          } catch {
            // Ignore cleanup error
          }
          attachOwnerScopedListener();
          return;
        }
        onError?.(new Error(msg || 'Live forms subscription permission denied.'));
        return;
      }
      // Recover seamlessly if `not-in` fails due to index/precondition/transport edge cases
      console.warn('Primary live forms query failed; falling back to bounded collection stream:', msg);
      try {
        activeUnsub();
      } catch {
        // Ignore cleanup error
      }
      attachFallbackListener();
    }
  );

  return () => {
    disposed = true;
    try {
      activeUnsub();
    } catch {
      // Ignore unsubscribe errors
    }
  };
}

/**
 * One-shot live Cloud Firestore snapshot for signed-in admins (fresh browsers, new Chrome
 * profiles, or portal switching). Ensures all forms and submissions hydrate immediately
 * even if a real-time WebChannel stream takes a moment to connect.
 */
export async function fetchLiveAdminCloudSnapshot(): Promise<{
  forms: DeptForm[];
  records: FormRecord[];
  deletedFormIds: string[];
}> {
  if (!isFirestoreConfigured || !db || !auth?.currentUser || isFirestoreQuotaPaused()) {
    return { forms: [], records: [], deletedFormIds: [] };
  }

  let formsSnap: QuerySnapshot<DocumentData>;
  try {
    const primaryQ = query(
      collection(db, 'publicForms'),
      where('category', 'not-in', [
        '__student_index__',
        '__staff_access__',
        '__staff_portal__',
        '__dept_access__',
      ]),
      limit(400)
    );
    formsSnap = await getDocs(primaryQ);
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      tripFirestoreQuotaGuard(err);
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err || '');
    if (/permission|insufficient/i.test(msg)) {
      const uid = auth?.currentUser?.uid;
      if (!uid) throw err;
      formsSnap = await getDocs(
        query(collection(db, 'publicForms'), where('ownerId', '==', uid), limit(450))
      );
    } else {
      formsSnap = await getDocs(query(collection(db, 'publicForms'), limit(450)));
    }
  }

  const { items: forms, tombstonedIds: deletedFormIds } = parsePublicFormsSnapshot(formsSnap);

  let records: FormRecord[] = [];
  try {
    const subsSnap = await getDocs(query(collection(db, 'submissions'), limit(500)));
    const parsedRecords: FormRecord[] = [];
    for (const docSnap of subsSnap.docs) {
      const d = docSnap.data();
      const rawData = (d.data && typeof d.data === 'object' ? d.data : {}) as Record<
        string,
        unknown
      >;
      const channel = typeof rawData.__staffChannel === 'string' ? rawData.__staffChannel : '';
      if (
        docSnap.id.startsWith('fmail-') ||
        rawData.__emailChannel === 'form_email' ||
        docSnap.id.startsWith('stfevt-') ||
        channel === 'audit' ||
        docSnap.id.startsWith('stfact-') ||
        channel === 'action' ||
        docSnap.id.startsWith('stfdev-') ||
        channel === 'device_heartbeat'
      ) {
        continue;
      }
      const { data: dataMap, payment } = extractCleanSubmissionDataAndPayment(d.data, d.payment);
      parsedRecords.push({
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
        verificationCode: typeof d.verificationCode === 'string' ? d.verificationCode : undefined,
        certificateStatus: (['Sent', 'Pending', 'Failed', 'Not Enabled'].includes(
          String(d.certificateStatus)
        )
          ? d.certificateStatus
          : 'Not Enabled') as FormRecord['certificateStatus'],
        certificateId: typeof d.certificateId === 'string' ? d.certificateId : undefined,
        payment,
      });
    }
    parsedRecords.sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
    records = parsedRecords;
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      tripFirestoreQuotaGuard(err);
    }
  }

  return { forms, records, deletedFormIds };
}

/**
 * Real-time listener for all live candidate submissions in /submissions (for signed-in admins).
 * Any mobile or external submission arrives live in milliseconds!
 */
export function subscribeToLiveSubmissions(
  onRecords: (records: FormRecord[]) => void,
  onError?: (err: Error) => void,
  staffCallbacks?: {
    onStaffAuditEvents?: (logs: StaffAuditLogEntry[]) => void;
    onStaffActions?: (actions: FirestoreStaffActionDoc[]) => void;
    onStaffDeviceHeartbeats?: (devices: StaffActiveDevice[], staleDocIds: string[]) => void;
  }
): Unsubscribe {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) {
    return () => {};
  }
  const q = query(collection(db, 'submissions'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const items: FormRecord[] = [];
      const staffAuditLogs: StaffAuditLogEntry[] = [];
      const staffActions: FirestoreStaffActionDoc[] = [];
      const latestDeviceBySession = new Map<
        string,
        { docId: string; tsMs: number; device: StaffActiveDevice }
      >();
      const staleDeviceDocIds: string[] = [];

      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        const rawData = (d.data && typeof d.data === 'object' ? d.data : {}) as Record<
          string,
          unknown
        >;
        const channel = typeof rawData.__staffChannel === 'string' ? rawData.__staffChannel : '';

        if (docSnap.id.startsWith('fmail-') || rawData.__emailChannel === 'form_email') {
          continue;
        }

        if (docSnap.id.startsWith('stfevt-') || channel === 'audit') {
          const actorRole =
            rawData.actorRole === 'admin' || isValidStaffRole(rawData.actorRole)
              ? rawData.actorRole
              : 'attendance_officer';
          const action: StaffAuditActionType = VALID_AUDIT_ACTIONS.includes(
            rawData.action as StaffAuditActionType
          )
            ? (rawData.action as StaffAuditActionType)
            : 'portal_open';
          let parsedMeta: Record<string, string> | undefined;
          if (typeof rawData.metaJson === 'string' && rawData.metaJson.trim()) {
            try {
              const obj = JSON.parse(rawData.metaJson) as Record<string, unknown>;
              if (obj && typeof obj === 'object') {
                parsedMeta = Object.fromEntries(
                  Object.entries(obj).map(([k, v]) => [k, String(v ?? '')])
                );
              }
            } catch {
              // Ignore malformed meta
            }
          }
          staffAuditLogs.push({
            id: String(rawData.eventId || docSnap.id),
            timestamp: String(rawData.timestamp || d.submittedAt || new Date().toISOString()),
            actorId: String(rawData.actorId || ''),
            actorName: String(rawData.actorName || 'Staff'),
            actorUsername: String(rawData.actorUsername || ''),
            actorRole,
            portal: String(rawData.portal || 'Staff Portal'),
            action,
            summary: String(rawData.summary || ''),
            targetId: typeof rawData.targetId === 'string' && rawData.targetId ? rawData.targetId : undefined,
            targetName:
              typeof rawData.targetName === 'string' && rawData.targetName
                ? rawData.targetName
                : undefined,
            meta: parsedMeta,
          });
          continue;
        }

        if (docSnap.id.startsWith('stfact-') || channel === 'action') {
          // Reject untrusted anonymous action documents lacking a verified ownerId
          if (typeof d.ownerId !== 'string' || !d.ownerId.trim()) {
            continue;
          }
          const paymentRaw =
            d.payment && typeof d.payment === 'object'
              ? (d.payment as Record<string, unknown>)
              : null;
          const formRaw =
            paymentRaw?.__staffFormPayload && typeof paymentRaw.__staffFormPayload === 'object'
              ? (paymentRaw.__staffFormPayload as Record<string, unknown>)
              : null;
          const formPayload: DeptForm | undefined = formRaw
            ? {
                id: String(formRaw.id || rawData.formId || ''),
                title: String(formRaw.title || 'Untitled Form'),
                description: String(formRaw.description || ''),
                category: String(formRaw.category || 'General'),
                status: (['Active', 'Paused', 'Closed', 'Draft'].includes(String(formRaw.status))
                  ? formRaw.status
                  : 'Active') as DeptForm['status'],
                deadline: String(formRaw.deadline || ''),
                venue: String(formRaw.venue || ''),
                maxResponses:
                  typeof formRaw.maxResponses === 'number' ? formRaw.maxResponses : null,
                preventDuplicates: Boolean(formRaw.preventDuplicates),
                openAt: typeof formRaw.openAt === 'string' ? formRaw.openAt : undefined,
                closeAt: typeof formRaw.closeAt === 'string' ? formRaw.closeAt : undefined,
                closedMessage:
                  typeof formRaw.closedMessage === 'string' ? formRaw.closedMessage : undefined,
                paymentConfig:
                  formRaw.paymentConfig && typeof formRaw.paymentConfig === 'object'
                    ? (formRaw.paymentConfig as DeptForm['paymentConfig'])
                    : undefined,
                quotaConfig:
                  formRaw.quotaConfig && typeof formRaw.quotaConfig === 'object'
                    ? normalizeFormQuotaConfig(formRaw.quotaConfig as Partial<NonNullable<DeptForm['quotaConfig']>>)
                    : undefined,
                createdAt: String(formRaw.createdAt || new Date().toISOString()),
                fields: sanitizeFormFields(formRaw.fields as FormField[]),
                announcements: sanitizeAnnouncementsForFirestore(
                  formRaw.announcements as DeptForm['announcements']
                ),
              }
            : undefined;
          staffActions.push({
            actionId: docSnap.id,
            accessId: String(d.formId || ''),
            actionType: rawData.actionType === 'form_upsert' ? 'form_upsert' : 'attendance_mark',
            actorId: String(rawData.actorId || ''),
            actorUsername: String(rawData.actorUsername || ''),
            recordId: typeof rawData.recordId === 'string' ? rawData.recordId : undefined,
            formId: typeof rawData.formId === 'string' ? rawData.formId : undefined,
            attendanceStatus:
              rawData.attendanceStatus === 'Present' || rawData.attendanceStatus === 'Absent'
                ? rawData.attendanceStatus
                : undefined,
            attendanceMethod:
              rawData.attendanceMethod === 'qr' || rawData.attendanceMethod === 'manual'
                ? rawData.attendanceMethod
                : undefined,
            checkedInAt: typeof rawData.checkedInAt === 'string' ? rawData.checkedInAt : undefined,
            formPayload,
          });
          continue;
        }

        if (docSnap.id.startsWith('stfdev-') || channel === 'device_heartbeat') {
          const sessionId = String(rawData.sessionId || '').trim();
          if (sessionId) {
            const lastSeenAt = String(
              rawData.lastSeenAt || d.submittedAt || new Date().toISOString()
            );
            const tsMs = new Date(lastSeenAt).getTime() || 0;
            const deviceType: StaffDeviceType =
              rawData.deviceType === 'mobile' || rawData.deviceType === 'tablet'
                ? rawData.deviceType
                : 'desktop';
            const staffRole: StaffRoleId = isValidStaffRole(rawData.staffRole)
              ? rawData.staffRole
              : 'attendance_officer';
            const parsedDevice: StaffActiveDevice = {
              sessionId,
              staffId: String(rawData.staffId || ''),
              staffName: String(rawData.staffName || 'Staff Member'),
              staffUsername: String(rawData.staffUsername || ''),
              staffRole,
              portalName: String(rawData.portalName || 'Staff Portal'),
              deviceLabel: String(rawData.deviceLabel || 'Device'),
              deviceType,
              osName: String(rawData.osName || 'Unknown OS'),
              browserName: String(rawData.browserName || 'Browser'),
              browserVersion:
                typeof rawData.browserVersion === 'string' && rawData.browserVersion
                  ? rawData.browserVersion
                  : undefined,
              ipAddress: normalizeIpAddress(rawData.ipAddress),
              batteryLevel: sanitizeBatteryLevel(rawData.batteryLevel),
              batteryCharging: sanitizeBatteryCharging(rawData.batteryCharging),
              networkType:
                typeof rawData.networkType === 'string' && rawData.networkType
                  ? rawData.networkType
                  : undefined,
              networkDownlinkMbps:
                rawData.networkDownlinkMbps && Number.isFinite(Number(rawData.networkDownlinkMbps))
                  ? Number(rawData.networkDownlinkMbps)
                  : null,
              networkRttMs:
                rawData.networkRttMs && Number.isFinite(Number(rawData.networkRttMs))
                  ? Number(rawData.networkRttMs)
                  : null,
              screenResolution:
                typeof rawData.screenResolution === 'string' && rawData.screenResolution
                  ? rawData.screenResolution
                  : undefined,
              physicalScreen:
                typeof rawData.physicalScreen === 'string' && rawData.physicalScreen
                  ? rawData.physicalScreen
                  : undefined,
              orientation:
                typeof rawData.orientation === 'string' && rawData.orientation
                  ? rawData.orientation
                  : undefined,
              cpuCores:
                rawData.cpuCores && Number.isFinite(Number(rawData.cpuCores))
                  ? Number(rawData.cpuCores)
                  : null,
              deviceMemoryGb:
                rawData.deviceMemoryGb && Number.isFinite(Number(rawData.deviceMemoryGb))
                  ? Number(rawData.deviceMemoryGb)
                  : null,
              touchPoints:
                rawData.touchPoints !== undefined && Number.isFinite(Number(rawData.touchPoints))
                  ? Number(rawData.touchPoints)
                  : undefined,
              appMode:
                rawData.appMode === 'PWA Installed' || rawData.appMode === 'Web Browser'
                  ? rawData.appMode
                  : undefined,
              timezone:
                typeof rawData.timezone === 'string' && rawData.timezone
                  ? rawData.timezone
                  : undefined,
              language:
                typeof rawData.language === 'string' && rawData.language
                  ? rawData.language
                  : undefined,
              platform:
                typeof rawData.platform === 'string' && rawData.platform
                  ? rawData.platform
                  : undefined,
              userAgent:
                typeof rawData.userAgent === 'string' && rawData.userAgent
                  ? rawData.userAgent
                  : undefined,
              signedInAt: String(rawData.signedInAt || lastSeenAt),
              lastSeenAt,
              status: rawData.eventKind === 'offline' ? 'offline' : 'online',
              source: 'cloud',
            };

            const prev = latestDeviceBySession.get(sessionId);
            if (!prev) {
              latestDeviceBySession.set(sessionId, {
                docId: docSnap.id,
                tsMs,
                device: parsedDevice,
              });
            } else if (tsMs >= prev.tsMs) {
              staleDeviceDocIds.push(prev.docId);
              latestDeviceBySession.set(sessionId, {
                docId: docSnap.id,
                tsMs,
                device: parsedDevice,
              });
            } else {
              staleDeviceDocIds.push(docSnap.id);
            }
          }
          continue;
        }

        const { data: dataMap, payment } = extractCleanSubmissionDataAndPayment(d.data, d.payment);
        items.push({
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
          verificationCode: typeof d.verificationCode === 'string' ? d.verificationCode : undefined,
          certificateStatus: (['Sent', 'Pending', 'Failed', 'Not Enabled'].includes(
            String(d.certificateStatus)
          )
            ? d.certificateStatus
            : 'Not Enabled') as FormRecord['certificateStatus'],
          certificateId: typeof d.certificateId === 'string' ? d.certificateId : undefined,
          payment,
        });
      }

      items.sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
      onRecords(items);
      if (staffCallbacks?.onStaffAuditEvents) {
        staffCallbacks.onStaffAuditEvents(staffAuditLogs);
      }
      if (staffCallbacks?.onStaffActions && staffActions.length > 0) {
        staffCallbacks.onStaffActions(staffActions);
      }
      if (staffCallbacks?.onStaffDeviceHeartbeats) {
        const cloudDevices = Array.from(latestDeviceBySession.values()).map((v) => v.device);
        staffCallbacks.onStaffDeviceHeartbeats(cloudDevices, staleDeviceDocIds);
      }
    },
    (error) => {
      if (isFirestoreQuotaError(error)) {
        tripFirestoreQuotaGuard(error);
      }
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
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
  const encodedPayment = encodePaymentMeta(record.payment);
  const cleanData = sanitizeSubmissionDataMap(record.data, encodedPayment ? 59 : 60);
  if (encodedPayment) {
    cleanData[PAYMENT_DATA_META_KEY] = encodedPayment;
  }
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

  const writeCacheKey = `submission:${recordId}`;
  if (shouldSkipDuplicateCloudWrite(writeCacheKey, mutableFields)) {
    return;
  }

  try {
    const ref = doc(db, 'submissions', recordId);
    await upsertImmutableCreatedAtDoc({
      docPath,
      checkExists: async () => (await getDoc(ref)).exists(),
      update: () => updateDoc(ref, mutableFields),
      create: () =>
        setDoc(ref, {
          recordId,
          formId,
          ownerId: safeOwnerId,
          submittedAt: truncateString(record.submittedAt || new Date().toISOString(), 64),
          source: record.source === 'public-link' ? 'public-link' : 'local',
          ...mutableFields,
          createdAt: serverTimestamp(),
        }),
    });
    markCloudWriteSynced(writeCacheKey, mutableFields);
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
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
  const writeCacheKey = `contact:${contactId}`;
  if (shouldSkipDuplicateCloudWrite(writeCacheKey, mutableFields)) {
    return;
  }
  try {
    const ref = doc(db, 'contacts', contactId);
    await upsertImmutableCreatedAtDoc({
      docPath,
      checkExists: async () => (await getDoc(ref)).exists(),
      update: () => updateDoc(ref, mutableFields),
      create: () =>
        setDoc(ref, {
          contactId,
          ownerId: safeOwnerId,
          ...mutableFields,
          createdAt: serverTimestamp(),
        }),
    });
    markCloudWriteSynced(writeCacheKey, mutableFields);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteContactFromFirestore(contactId: string): Promise<void> {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
  const safeId = sanitizeFirestoreId(contactId, 'cnt');
  try {
    await deleteDoc(doc(db, 'contacts', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `contacts/${safeId}`);
  }
}

export async function fetchLiveContactsOnce(): Promise<DeptContact[]> {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return [];
  try {
    const snap = await getDocs(query(collection(db, 'contacts'), limit(250)));
    return snap.docs.map((docSnap) => {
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
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      tripFirestoreQuotaGuard(error);
    }
    throw error;
  }
}

export function subscribeToLiveContacts(
  onContacts: (contacts: DeptContact[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return () => {};
  const q = query(collection(db, 'contacts'), limit(250));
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
      if (isFirestoreQuotaError(error)) {
        tripFirestoreQuotaGuard(error);
      }
      onError?.(new Error(error.message || 'Live contacts subscription failed.'));
    }
  );
}

export async function saveNoteToFirestore(note: DeptNote, ownerId: string): Promise<void> {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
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
  const writeCacheKey = `note:${noteId}`;
  if (shouldSkipDuplicateCloudWrite(writeCacheKey, mutableFields)) {
    return;
  }
  try {
    const ref = doc(db, 'notes', noteId);
    await upsertImmutableCreatedAtDoc({
      docPath,
      checkExists: async () => (await getDoc(ref)).exists(),
      update: () => updateDoc(ref, mutableFields),
      create: () =>
        setDoc(ref, {
          noteId,
          ownerId: safeOwnerId,
          ...mutableFields,
          createdAt: serverTimestamp(),
        }),
    });
    markCloudWriteSynced(writeCacheKey, mutableFields);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteNoteFromFirestore(noteId: string): Promise<void> {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
  const safeId = sanitizeFirestoreId(noteId, 'note');
  try {
    await deleteDoc(doc(db, 'notes', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `notes/${safeId}`);
  }
}

export async function fetchLiveNotesOnce(): Promise<DeptNote[]> {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return [];
  try {
    const snap = await getDocs(query(collection(db, 'notes'), limit(250)));
    return snap.docs.map((docSnap) => {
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
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      tripFirestoreQuotaGuard(error);
    }
    throw error;
  }
}

export function subscribeToLiveNotes(
  onNotes: (notes: DeptNote[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return () => {};
  const q = query(collection(db, 'notes'), limit(250));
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
      if (isFirestoreQuotaError(error)) {
        tripFirestoreQuotaGuard(error);
      }
      onError?.(new Error(error.message || 'Live notes subscription failed.'));
    }
  );
}

export async function saveWorkspaceConfigToFirestore(
  settings: DeptSettings,
  ownerId: string,
  configId = 'primary'
): Promise<void> {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
  const safeConfigId = sanitizeFirestoreId(configId, 'primary');
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'admin');
  const docPath = `workspaceConfig/${safeConfigId}`;

  // Strip device-local PIN/biometric security fields; sync branding & operational config live
  const cleanSettings: Record<string, unknown> = {
    universityName: truncateString(settings.universityName || '', 160),
    universityShortName: truncateString(settings.universityShortName || '', 40),
    departmentName: truncateString(
      normalizeLegacyCentralPortalName(settings.departmentName || ''),
      160
    ),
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
  if (settings.staffPortalKey && typeof settings.staffPortalKey === 'string') {
    cleanSettings.staffPortalKey = sanitizeFirestoreId(settings.staffPortalKey, 'portal_default');
  }
  if (Array.isArray(settings.staffAccounts)) {
    cleanSettings.staffAccounts = settings.staffAccounts.slice(0, 60).map((acct) => ({
      id: truncateString(acct.id || '', 80),
      name: truncateString(acct.name || '', 100),
      username: truncateString(acct.username || '', 64),
      role: acct.role,
      passcodeHash: truncateString(acct.passcodeHash || '', 128),
      passcodeSalt: truncateString(acct.passcodeSalt || '', 128),
      assignedFormIds: Array.isArray(acct.assignedFormIds)
        ? acct.assignedFormIds.slice(0, 50).map((fid) => truncateString(String(fid || ''), 120))
        : [],
      active: acct.active !== false,
      createdAt: truncateString(acct.createdAt || '', 40),
      ...(acct.lastLoginAt ? { lastLoginAt: truncateString(acct.lastLoginAt, 40) } : {}),
    }));
  }
  if (Array.isArray(settings.staffAuditLogs)) {
    cleanSettings.staffAuditLogs = settings.staffAuditLogs.slice(0, 200).map((log) => ({
      id: truncateString(log.id || '', 80),
      actorId: truncateString(log.actorId || '', 80),
      actorName: truncateString(log.actorName || '', 100),
      actorUsername: truncateString(log.actorUsername || '', 64),
      actorRole: log.actorRole,
      portal: truncateString(log.portal || '', 80),
      action: log.action,
      summary: truncateString(log.summary || '', 260),
      timestamp: truncateString(log.timestamp || '', 40),
      ...(log.targetId ? { targetId: truncateString(log.targetId, 120) } : {}),
      ...(log.targetName ? { targetName: truncateString(log.targetName, 140) } : {}),
    }));
  }

  const writeCacheKey = `workspaceConfig:${safeConfigId}`;
  if (shouldSkipDuplicateCloudWrite(writeCacheKey, cleanSettings)) {
    return;
  }

  try {
    const ref = doc(db, 'workspaceConfig', safeConfigId);
    await upsertImmutableCreatedAtDoc({
      docPath,
      checkExists: async () => (await getDoc(ref)).exists(),
      update: () =>
        updateDoc(ref, {
          settings: cleanSettings,
          updatedAt: serverTimestamp(),
        }),
      create: () =>
        setDoc(ref, {
          configId: safeConfigId,
          ownerId: safeOwnerId,
          settings: cleanSettings,
          updatedAt: serverTimestamp(),
        }),
    });
    markCloudWriteSynced(writeCacheKey, cleanSettings);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function fetchWorkspaceConfigFromFirestore(
  configId = 'primary'
): Promise<Partial<DeptSettings> | null> {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return null;
  const safeConfigId = sanitizeFirestoreId(configId, 'primary');
  try {
    const snap = await getDoc(doc(db, 'workspaceConfig', safeConfigId));
    if (!snap.exists()) return null;
    const d = snap.data();
    if (d?.settings && typeof d.settings === 'object') {
      const raw = d.settings as Partial<DeptSettings>;
      const normalized: Partial<DeptSettings> = {
        ...raw,
        ...(typeof raw.departmentName === 'string' && raw.departmentName.trim()
          ? { departmentName: normalizeLegacyCentralPortalName(raw.departmentName) }
          : {}),
      };
      markCloudWriteSynced(`workspaceConfig:${safeConfigId}`, d.settings);
      return normalized;
    }
    return null;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      tripFirestoreQuotaGuard(error);
    }
    return null;
  }
}

export function subscribeToWorkspaceConfig(
  onSettings: (patch: Partial<DeptSettings>) => void,
  onError?: (err: Error) => void,
  configId = 'primary'
): Unsubscribe {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return () => {};
  const safeConfigId = sanitizeFirestoreId(configId, 'primary');
  return onSnapshot(
    doc(db, 'workspaceConfig', safeConfigId),
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      if (d?.settings && typeof d.settings === 'object') {
        markCloudWriteSynced(`workspaceConfig:${safeConfigId}`, d.settings);
        const raw = d.settings as Partial<DeptSettings>;
        onSettings({
          ...raw,
          ...(typeof raw.departmentName === 'string' && raw.departmentName.trim()
            ? { departmentName: normalizeLegacyCentralPortalName(raw.departmentName) }
            : {}),
        });
      }
    },
    (error) => {
      if (isFirestoreQuotaError(error)) {
        tripFirestoreQuotaGuard(error);
      }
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
  const uid = sanitizeFirestoreId(user.uid, 'user');
  const profilePath = `users/${uid}`;
  const privatePath = `users/${uid}/private/info`;

  const displayName = truncateString(
    user.displayName || user.email?.split('@')[0] || 'Admin',
    120,
    'Admin'
  );
  const photoUrl = truncateString(user.photoURL || '', 1000);
  const dept = truncateString(departmentName, 160);
  const uni = truncateString(universityName, 160);
  const safeEmail = user.email ? truncateString(user.email, 254, 'user@example.com') : '';

  const profileCacheKey = `userProfile:${uid}`;
  const profilePayload = { displayName, photoUrl, dept, uni, safeEmail };
  if (shouldSkipDuplicateCloudWrite(profileCacheKey, profilePayload)) {
    return;
  }

  try {
    const profileRef = doc(db, 'users', uid);
    const existingSnap = await getDoc(profileRef);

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

  if (safeEmail) {
    try {
      const privateRef = doc(db, 'users', uid, 'private', 'info');
      const existingPrivate = await getDoc(privateRef);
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
  markCloudWriteSynced(profileCacheKey, profilePayload);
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
    const configDocId =
      !workspaceId || workspaceId === 'ws-primary'
        ? 'primary'
        : workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'primary';
    await saveWorkspaceConfigToFirestore(extras.settings, uid, configDocId);
  }

  for (const form of forms) {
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

  // Non-blocking: publish privacy-safe student self-service lookup index so students on any device can check status
  if (records.length > 0 && forms.length > 0) {
    const syncSettings: DeptSettings = extras?.settings || {
      ...DEFAULT_SETTINGS,
      ...fallbackBranding,
    };
    void syncStudentPortalIndexToFirestore({
      records: records.slice(0, 150),
      forms,
      settings: syncSettings,
      workspaceId,
      portalLabel:
        syncSettings.departmentName || fallbackBranding.departmentName || syncSettings.universityName,
      ownerId: uid,
    }).catch(() => {});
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
  if (isFirestoreQuotaPaused()) {
    return () => {};
  }
  const uid = sanitizeFirestoreId(userId, 'user');
  const colPath = `users/${uid}/chatThreads`;
  const q = query(
    collection(db, 'users', uid, 'chatThreads'),
    where('ownerId', '==', uid),
    orderBy('updatedAt', 'desc'),
    limit(50)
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
      if (isFirestoreQuotaError(error)) {
        tripFirestoreQuotaGuard(error);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  );
}

export function subscribeToCloudChatMessages(
  userId: string,
  threadId: string,
  onMessages: (messages: CloudChatMessageDoc[]) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) {
    onMessages([]);
    return () => {};
  }
  const uid = sanitizeFirestoreId(userId, 'user');
  const safeThreadId = sanitizeFirestoreId(threadId, 'thread');
  const colPath = `users/${uid}/chatThreads/${safeThreadId}/messages`;
  const q = query(
    collection(db, 'users', uid, 'chatThreads', safeThreadId, 'messages'),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'asc'),
    limit(100)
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
      if (isFirestoreQuotaError(error)) {
        tripFirestoreQuotaGuard(error);
        return;
      }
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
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
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) {
    onItems([]);
    return () => {};
  }
  const uid = sanitizeFirestoreId(userId, 'user');
  const colPath = `users/${uid}/imageCreations`;
  const q = query(
    collection(db, 'users', uid, 'imageCreations'),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(40)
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
      if (isFirestoreQuotaError(error)) {
        tripFirestoreQuotaGuard(error);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  );
}

// ============================================================================
// DELEGATED STAFF CROSS-DEVICE AUTH, PORTAL SNAPSHOT, AUDIT & ACTION SYNC
// ============================================================================

export type FirestoreStaffAuthResult =
  | {
      ok: true;
      account: StaffAccount;
      accessId: string;
      portalKey: string;
    }
  | {
      ok: false;
      reason: 'not_configured' | 'unreachable' | 'not_found' | 'paused' | 'invalid_passcode';
      error: string;
    };

export interface FirestoreStaffActionDoc {
  actionId: string;
  accessId: string;
  actionType: 'attendance_mark' | 'form_upsert';
  actorId: string;
  actorUsername: string;
  recordId?: string;
  formId?: string;
  attendanceStatus?: 'Present' | 'Absent';
  attendanceMethod?: 'qr' | 'manual';
  checkedInAt?: string;
  formPayload?: DeptForm;
}

const VALID_AUDIT_ACTIONS: StaffAuditActionType[] = [
  'portal_open',
  'portal_close',
  'force_logout',
  'form_create',
  'form_edit',
  'form_status_change',
  'attendance_mark',
];

function sanitizeFormForStaffPortal(form: DeptForm): Record<string, unknown> {
  const clean: Record<string, unknown> = {
    id: truncateString(form.id || '', 120),
    title: truncateString(form.title || 'Untitled Form', 200),
    description: truncateString(form.description || '', 1000),
    category: truncateString(form.category || 'General', 80),
    status: ['Active', 'Paused', 'Closed', 'Draft'].includes(form.status) ? form.status : 'Active',
    deadline: truncateString(form.deadline || '', 40),
    venue: truncateString(form.venue || '', 200),
    maxResponses:
      typeof form.maxResponses === 'number' && Number.isFinite(form.maxResponses)
        ? Math.floor(form.maxResponses)
        : null,
    preventDuplicates: Boolean(form.preventDuplicates),
    createdAt: truncateString(form.createdAt || new Date().toISOString(), 64),
    fields: sanitizeFormFields(form.fields),
    announcements: sanitizeAnnouncementsForFirestore(form.announcements),
  };
  if (form.openAt) clean.openAt = truncateString(form.openAt, 64);
  if (form.closeAt) clean.closeAt = truncateString(form.closeAt, 64);
  if (form.closedMessage) clean.closedMessage = truncateString(form.closedMessage, 400);
  if (form.paymentConfig && typeof form.paymentConfig === 'object') {
    clean.paymentConfig = {
      enabled: Boolean(form.paymentConfig.enabled),
      amount: Number(form.paymentConfig.amount) || 0,
      currency: truncateString(form.paymentConfig.currency || 'PKR', 16),
      refundable: Boolean(form.paymentConfig.refundable),
      ...(form.paymentConfig.instructions
        ? { instructions: truncateString(form.paymentConfig.instructions, 300) }
        : {}),
    };
  }
  if (form.quotaConfig && typeof form.quotaConfig === 'object') {
    clean.quotaConfig = normalizeFormQuotaConfig(form.quotaConfig);
  }
  return clean;
}

function sanitizeMinimalRecordForStaffPortal(rec: FormRecord): Record<string, unknown> {
  const safeData: Record<string, string> = {
    fullName: truncateString(rec.data?.fullName || '', 140),
    regNo: truncateString(rec.data?.regNo || '', 80),
    semester: truncateString(rec.data?.semester || '', 60),
    department: truncateString(rec.data?.department || '', 140),
    [ATTENDANCE_STATUS_KEY]: rec.data?.[ATTENDANCE_STATUS_KEY] === 'Present' ? 'Present' : 'Absent',
  };
  if (rec.data?.[ATTENDANCE_AT_KEY]) {
    safeData[ATTENDANCE_AT_KEY] = truncateString(rec.data[ATTENDANCE_AT_KEY], 64);
  }
  if (rec.data?.[ATTENDANCE_METHOD_KEY] === 'qr' || rec.data?.[ATTENDANCE_METHOD_KEY] === 'manual') {
    safeData[ATTENDANCE_METHOD_KEY] = rec.data[ATTENDANCE_METHOD_KEY];
  }
  return {
    id: truncateString(rec.id || '', 120),
    formId: truncateString(rec.formId || '', 120),
    submittedAt: truncateString(rec.submittedAt || '', 64),
    status: ['Verified', 'Pending', 'Flagged'].includes(rec.status) ? rec.status : 'Pending',
    syncState: 'Synced',
    verificationCode: truncateString(rec.verificationCode || '', 80),
    data: safeData,
  };
}

/**
 * Publishes or updates a delegated staff member's salted-hash credential in /publicForms/{staffacc_hash}
 * so the staff member can sign in immediately from any browser, phone, or shared URL
 * using already-deployed Firestore security rules (zero manual rule deployment required).
 */
export async function syncStaffAccountToFirestore(
  account: StaffAccount,
  ownerId: string,
  portalKey: string
): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const normalizedUsername = normalizeStaffUsername(account.username);
  if (!normalizedUsername || !account.passcodeHash || !account.passcodeSalt) return;
  const accessId = await computeStaffAccessDocId(normalizedUsername);
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'admin');
  const safePortalKey = sanitizeFirestoreId(portalKey, `${STAFF_PORTAL_DOC_PREFIX}default`);
  const docPath = `publicForms/${accessId}`;

  const cleanAssignedFormIds = Array.isArray(account.assignedFormIds)
    ? account.assignedFormIds
        .slice(0, 50)
        .map((fid) => truncateString(String(fid || ''), 120))
        .filter(Boolean)
    : [];

  const isActive = account.active !== false;
  const mutableFields: Record<string, unknown> = {
    title: 'Staff Access',
    category: '__staff_access__',
    status: isActive ? 'Active' : 'Paused',
    fields: [],
    branding: {
      __kind: 'staff_access_v1',
      staffId: truncateString(account.id || accessId, 128),
      name: truncateString(account.name || normalizedUsername, 120, 'Staff Member'),
      username: truncateString(normalizedUsername, 64),
      role: isValidStaffRole(account.role) ? account.role : 'attendance_officer',
      passcodeHash: truncateString(account.passcodeHash, 128),
      passcodeSalt: truncateString(account.passcodeSalt, 128),
      active: isActive ? '1' : '0',
      portalKey: safePortalKey,
    },
    certificateConfig: {
      __kind: 'staff_access_scope_v1',
      assignedFormIds: cleanAssignedFormIds,
    },
    updatedAt: serverTimestamp(),
  };

  try {
    const ref = doc(db, 'publicForms', accessId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const existingScope = (
        snap.data()?.certificateConfig && typeof snap.data()?.certificateConfig === 'object'
          ? snap.data().certificateConfig
          : {}
      ) as Record<string, unknown>;
      const preservedScope: Record<string, unknown> = {
        __kind: 'staff_access_scope_v1',
        assignedFormIds: cleanAssignedFormIds,
      };
      if (Array.isArray(existingScope.revokedSessionIds)) {
        preservedScope.revokedSessionIds = existingScope.revokedSessionIds.slice(-50);
      }
      if (typeof existingScope.revokedBeforeIso === 'string' && existingScope.revokedBeforeIso) {
        preservedScope.revokedBeforeIso = existingScope.revokedBeforeIso;
      }
      await updateDoc(ref, {
        ...mutableFields,
        certificateConfig: preservedScope,
      });
    } else {
      await setDoc(ref, {
        formId: accessId,
        ownerId: safeOwnerId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteStaffAccountFromFirestore(username: string): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const normalized = normalizeStaffUsername(username);
  if (!normalized) return;
  try {
    const accessId = await computeStaffAccessDocId(normalized);
    await deleteDoc(doc(db, 'publicForms', accessId));
  } catch {
    // Non-blocking cleanup
  }
}

/**
 * Publishes a strictly privacy-stripped workspace snapshot (forms + ONLY Name/RegNo/Semester/Dept records + branding)
 * to /publicForms/{staffptl_key} (status Draft) so cross-device staff portals immediately load events & minimal rosters.
 */
export async function syncStaffPortalSnapshotToFirestore(
  portalKey: string,
  ownerId: string,
  payload: {
    forms: DeptForm[];
    minimalRecords: FormRecord[];
    branding: Partial<DeptSettings>;
  }
): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const safePortalKey = sanitizeFirestoreId(portalKey, `${STAFF_PORTAL_DOC_PREFIX}default`);
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'admin');
  const docPath = `publicForms/${safePortalKey}`;

  const safeForms = (payload.forms || []).map(sanitizeFormForStaffPortal);
  const safeMinimalRecords = (payload.minimalRecords || [])
    .slice(0, 300)
    .map(sanitizeMinimalRecordForStaffPortal);

  const safeBranding: Record<string, string> = {
    __kind: 'staff_portal_v1',
    universityName: truncateString(payload.branding.universityName || '', 160),
    universityShortName: truncateString(payload.branding.universityShortName || '', 40),
    departmentName: truncateString(payload.branding.departmentName || '', 160),
    refPrefix: truncateString(payload.branding.refPrefix || 'DEPT', 24),
    accentColor: truncateString(payload.branding.accentColor || '#1B3B8C', 32),
  };
  if (payload.branding.logoDataUrl && payload.branding.logoDataUrl.length <= 160_000) {
    safeBranding.logoDataUrl = payload.branding.logoDataUrl;
  }
  if (
    payload.branding.universityLogoDataUrl &&
    payload.branding.universityLogoDataUrl.length <= 160_000
  ) {
    safeBranding.universityLogoDataUrl = payload.branding.universityLogoDataUrl;
  }

  const mutableFields: Record<string, unknown> = {
    title: 'Staff Portal Snapshot',
    category: '__staff_portal__',
    status: 'Draft',
    fields: [],
    branding: safeBranding,
    certificateConfig: {
      __kind: 'staff_portal_v1',
      forms: safeForms,
      minimalRecords: safeMinimalRecords,
    },
    updatedAt: serverTimestamp(),
  };

  try {
    const ref = doc(db, 'publicForms', safePortalKey);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, {
        formId: safePortalKey,
        ownerId: safeOwnerId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

/**
 * Verifies a delegated staff member's username + passcode directly against /publicForms/{staffacc_hash}.
 * Works across all devices, browsers, Incognito windows, and both Dev & Shared App URLs without requiring Firebase Auth.
 */
export async function authenticateStaffViaFirestore(
  usernameInput: string,
  passcodeInput: string
): Promise<FirestoreStaffAuthResult> {
  if (!isFirestoreConfigured || !db) {
    return { ok: false, reason: 'not_configured', error: 'Cloud sign-in is not configured.' };
  }
  const normalized = normalizeStaffUsername(usernameInput);
  if (!normalized) {
    return {
      ok: false,
      reason: 'not_found',
      error: 'Enter your assigned Staff Username or ID.',
    };
  }
  if (!passcodeInput.trim()) {
    return {
      ok: false,
      reason: 'invalid_passcode',
      error: 'Enter your assigned Staff Passcode.',
    };
  }

  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        ok: false,
        reason: 'unreachable',
        error: 'An active internet connection is required to verify staff credentials with Firebase.',
      };
    }
    const accessId = await computeStaffAccessDocId(normalized);
    const snap = await getDocFromServer(doc(db, 'publicForms', accessId));
    if (!snap.exists()) {
      return {
        ok: false,
        reason: 'not_found',
        error: 'Invalid staff username or passcode.',
      };
    }

    const d = snap.data();
    const b = (d.branding && typeof d.branding === 'object' ? d.branding : {}) as Record<
      string,
      unknown
    >;
    if (b.__kind !== 'staff_access_v1') {
      return {
        ok: false,
        reason: 'not_found',
        error: 'Invalid staff username or passcode.',
      };
    }

    if (d.status !== 'Active' || b.active === '0' || b.active === false) {
      return {
        ok: false,
        reason: 'paused',
        error: 'This staff account has been paused by the Department Admin.',
      };
    }

    const salt = typeof b.passcodeSalt === 'string' ? b.passcodeSalt : '';
    const hash = typeof b.passcodeHash === 'string' ? b.passcodeHash : '';
    const valid = await verifyStaffPasscode(passcodeInput, salt, hash);
    if (!valid) {
      return {
        ok: false,
        reason: 'invalid_passcode',
        error: 'Invalid staff username or passcode.',
      };
    }

    const scopeObj = (
      d.certificateConfig && typeof d.certificateConfig === 'object' ? d.certificateConfig : {}
    ) as Record<string, unknown>;
    const role: StaffRoleId = isValidStaffRole(b.role) ? b.role : 'attendance_officer';
    const account: StaffAccount = {
      id: String(b.staffId || accessId),
      name: String(b.name || normalized),
      username: normalizeStaffUsername(String(b.username || normalized)),
      role,
      passcodeHash: hash,
      passcodeSalt: salt,
      assignedFormIds: Array.isArray(scopeObj.assignedFormIds)
        ? scopeObj.assignedFormIds.map((fid) => String(fid)).filter(Boolean)
        : [],
      active: true,
      createdAt:
        typeof d.createdAt?.toDate === 'function'
          ? d.createdAt.toDate().toISOString()
          : new Date().toISOString(),
    };

    return {
      ok: true,
      account,
      accessId,
      portalKey: typeof b.portalKey === 'string' ? b.portalKey : '',
    };
  } catch {
    return {
      ok: false,
      reason: 'unreachable',
      error: 'Cloud authentication temporarily unavailable.',
    };
  }
}

export async function fetchStaffPortalSnapshotFromFirestore(
  portalKey: string,
  role: StaffRoleId
): Promise<{
  forms: DeptForm[];
  records: FormRecord[];
  branding: Partial<DeptSettings>;
} | null> {
  if (!isFirestoreConfigured || !db || !portalKey) return null;
  const safePortalKey = sanitizeFirestoreId(portalKey, `${STAFF_PORTAL_DOC_PREFIX}default`);
  try {
    const snap = await getDoc(doc(db, 'publicForms', safePortalKey));
    if (!snap.exists()) return null;
    const d = snap.data();
    const payload = (
      d.certificateConfig && typeof d.certificateConfig === 'object' ? d.certificateConfig : {}
    ) as Record<string, unknown>;
    const roleDef = STAFF_ROLE_DEFINITIONS[role];

    const forms: DeptForm[] = Array.isArray(payload.forms)
      ? (payload.forms as Record<string, unknown>[]).map((raw) => ({
          id: String(raw.id || ''),
          title: String(raw.title || 'Untitled Form'),
          description: String(raw.description || ''),
          category: String(raw.category || 'General'),
          status: (['Active', 'Paused', 'Closed', 'Draft'].includes(String(raw.status))
            ? raw.status
            : 'Active') as DeptForm['status'],
          deadline: String(raw.deadline || ''),
          venue: String(raw.venue || ''),
          maxResponses: typeof raw.maxResponses === 'number' ? raw.maxResponses : null,
          preventDuplicates: Boolean(raw.preventDuplicates),
          openAt: typeof raw.openAt === 'string' ? raw.openAt : undefined,
          closeAt: typeof raw.closeAt === 'string' ? raw.closeAt : undefined,
          closedMessage: typeof raw.closedMessage === 'string' ? raw.closedMessage : undefined,
          paymentConfig:
            raw.paymentConfig && typeof raw.paymentConfig === 'object'
              ? (raw.paymentConfig as DeptForm['paymentConfig'])
              : undefined,
          quotaConfig:
            raw.quotaConfig && typeof raw.quotaConfig === 'object'
              ? normalizeFormQuotaConfig(raw.quotaConfig as Partial<NonNullable<DeptForm['quotaConfig']>>)
              : undefined,
          createdAt: String(raw.createdAt || new Date().toISOString()),
          fields: sanitizeFormFields(raw.fields as FormField[]),
          announcements: sanitizeAnnouncementsForFirestore(
            raw.announcements as DeptForm['announcements']
          ),
        }))
      : [];

    // Privacy invariant: Form Creator NEVER receives participant records
    const records: FormRecord[] =
      roleDef.canTakeAttendance && Array.isArray(payload.minimalRecords)
        ? (payload.minimalRecords as Record<string, unknown>[]).map((raw) => ({
            id: String(raw.id || ''),
            formId: String(raw.formId || ''),
            submittedAt: String(raw.submittedAt || new Date().toISOString()),
            status: (['Verified', 'Pending', 'Flagged'].includes(String(raw.status))
              ? raw.status
              : 'Pending') as RecordStatus,
            syncState: 'Synced',
            verificationCode:
              typeof raw.verificationCode === 'string' ? raw.verificationCode : undefined,
            data:
              raw.data && typeof raw.data === 'object'
                ? (raw.data as Record<string, string>)
                : {},
          }))
        : [];

    const brandingRaw =
      d.branding && typeof d.branding === 'object'
        ? (d.branding as Record<string, unknown>)
        : {};
    const branding: Partial<DeptSettings> = {
      universityName:
        typeof brandingRaw.universityName === 'string' ? brandingRaw.universityName : undefined,
      universityShortName:
        typeof brandingRaw.universityShortName === 'string'
          ? brandingRaw.universityShortName
          : undefined,
      departmentName:
        typeof brandingRaw.departmentName === 'string' ? brandingRaw.departmentName : undefined,
      refPrefix: typeof brandingRaw.refPrefix === 'string' ? brandingRaw.refPrefix : undefined,
      accentColor:
        typeof brandingRaw.accentColor === 'string' ? brandingRaw.accentColor : undefined,
      logoDataUrl:
        typeof brandingRaw.logoDataUrl === 'string' ? brandingRaw.logoDataUrl : undefined,
      universityLogoDataUrl:
        typeof brandingRaw.universityLogoDataUrl === 'string'
          ? brandingRaw.universityLogoDataUrl
          : undefined,
    };

    return { forms, records, branding };
  } catch {
    return null;
  }
}

export async function writeStaffAuditEventToFirestore(
  accessId: string,
  entry: StaffAuditLogEntry
): Promise<void> {
  if (!isFirestoreConfigured || !db || !accessId || isFirestoreQuotaPaused()) return;
  const safeAccessId = sanitizeFirestoreId(accessId, `${STAFF_ACCESS_DOC_PREFIX}unknown`);
  const safeSuffix = sanitizeFirestoreId(
    entry.id || `${Date.now()}-${randomIdSuffix(4)}`,
    `${Date.now()}`
  );
  const recordId = safeSuffix.startsWith('stfevt-')
    ? safeSuffix.slice(0, 120)
    : `stfevt-${safeSuffix}`.slice(0, 120);
  const safeAction: StaffAuditActionType = VALID_AUDIT_ACTIONS.includes(entry.action)
    ? entry.action
    : 'portal_open';
  const safeActorRole =
    entry.actorRole === 'admin' || isValidStaffRole(entry.actorRole)
      ? entry.actorRole
      : 'attendance_officer';
  const timestamp = truncateString(entry.timestamp || new Date().toISOString(), 64);

  const dataMap: Record<string, string> = {
    __staffChannel: 'audit',
    eventId: truncateString(entry.id || recordId, 120),
    actorId: truncateString(entry.actorId || safeAccessId, 120),
    actorName: truncateString(entry.actorName || 'Staff', 120, 'Staff'),
    actorUsername: truncateString(entry.actorUsername || 'staff', 64, 'staff'),
    actorRole: safeActorRole,
    portal: truncateString(entry.portal || 'Staff Portal', 100, 'Staff Portal'),
    action: safeAction,
    summary: truncateString(entry.summary || safeAction, 300, safeAction),
    timestamp,
  };
  if (entry.targetId) dataMap.targetId = truncateString(entry.targetId, 120);
  if (entry.targetName) dataMap.targetName = truncateString(entry.targetName, 160);
  if (entry.meta && typeof entry.meta === 'object' && Object.keys(entry.meta).length > 0) {
    dataMap.metaJson = truncateString(JSON.stringify(entry.meta), 600);
  }

  try {
    await setDoc(doc(db, 'submissions', recordId), {
      recordId,
      formId: safeAccessId,
      submittedAt: timestamp,
      status: 'Pending',
      syncState: 'Synced',
      source: 'public-link',
      data: dataMap,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      tripFirestoreQuotaGuard(err);
    }
    // Non-blocking: local/server audit log still captures the event
  }
}

export async function clearStaffAuditEventsInFirestore(eventDocIds: string[]): Promise<void> {
  if (!isFirestoreConfigured || !db || eventDocIds.length === 0) return;
  for (const rawId of eventDocIds.slice(0, 300)) {
    const safeId = sanitizeFirestoreId(rawId, '');
    if (!safeId) continue;
    const docId = safeId.startsWith('stfevt-') ? safeId : `stfevt-${safeId}`;
    try {
      await deleteDoc(doc(db, 'submissions', docId));
    } catch {
      // Ignore already-deleted or non-cloud entries
    }
  }
}

export async function writeStaffActionToFirestore(params: {
  accessId: string;
  actorId: string;
  actorUsername: string;
  actionType: 'attendance_mark' | 'form_upsert';
  recordId?: string;
  formId?: string;
  attendanceStatus?: 'Present' | 'Absent';
  attendanceMethod?: 'qr' | 'manual';
  checkedInAt?: string;
  formPayload?: DeptForm;
}): Promise<void> {
  if (!isFirestoreConfigured || !db || !params.accessId) return;
  const safeAccessId = sanitizeFirestoreId(params.accessId, `${STAFF_ACCESS_DOC_PREFIX}unknown`);
  const docId = sanitizeFirestoreId(
    `stfact-${Date.now()}-${randomIdSuffix(4)}`,
    `stfact-${Date.now()}`
  );
  const nowIso = new Date().toISOString();
  const dataMap: Record<string, string> = {
    __staffChannel: 'action',
    actionType: params.actionType,
    actorId: truncateString(params.actorId || safeAccessId, 120),
    actorUsername: truncateString(params.actorUsername || 'staff', 64),
  };
  if (params.recordId) dataMap.recordId = truncateString(params.recordId, 120);
  if (params.formId) dataMap.formId = truncateString(params.formId, 120);
  if (params.attendanceStatus) dataMap.attendanceStatus = params.attendanceStatus;
  if (params.attendanceMethod) dataMap.attendanceMethod = params.attendanceMethod;
  if (params.checkedInAt) dataMap.checkedInAt = truncateString(params.checkedInAt, 64);

  const payload: Record<string, unknown> = {
    recordId: docId,
    formId: safeAccessId,
    submittedAt: nowIso,
    status: 'Pending',
    syncState: 'Synced',
    source: 'public-link',
    data: dataMap,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (params.formPayload) {
    payload.payment = {
      __staffFormPayload: sanitizeFormForStaffPortal(params.formPayload),
    };
  }

  try {
    await setDoc(doc(db, 'submissions', docId), payload);
  } catch {
    // Non-blocking fallback
  }
}

export async function deleteStaffActionFromFirestore(actionId: string): Promise<void> {
  if (!isFirestoreConfigured || !db || !actionId) return;
  const safeId = sanitizeFirestoreId(actionId, '');
  if (!safeId) return;
  try {
    await deleteDoc(doc(db, 'submissions', safeId));
  } catch {
    // Non-blocking cleanup
  }
}

/**
 * Publishes a live device telemetry heartbeat (device model, OS, IP, battery %, network, screen)
 * to /submissions/stfdev-... using existing deployed public submission rules.
 */
export async function writeStaffDeviceHeartbeatToFirestore(
  accessId: string,
  device: StaffActiveDevice,
  eventKind: 'online' | 'offline' = 'online'
): Promise<void> {
  if (!isFirestoreConfigured || !db || !accessId || !device.sessionId || isFirestoreQuotaPaused()) return;
  const safeAccessId = sanitizeFirestoreId(accessId, `${STAFF_ACCESS_DOC_PREFIX}unknown`);
  const safeSid = sanitizeFirestoreId(device.sessionId, `sess_${Date.now()}`).slice(0, 48);
  const recordId = sanitizeFirestoreId(
    `stfdev-${safeSid}-${Date.now()}`,
    `stfdev-${Date.now()}`
  ).slice(0, 120);
  const nowIso = device.lastSeenAt || new Date().toISOString();

  const dataMap: Record<string, string> = {
    __staffChannel: 'device_heartbeat',
    eventKind,
    sessionId: safeSid,
    staffId: truncateString(device.staffId || safeAccessId, 120),
    staffName: truncateString(device.staffName || 'Staff Member', 120),
    staffUsername: truncateString(device.staffUsername || 'staff', 64),
    staffRole: isValidStaffRole(device.staffRole) ? device.staffRole : 'attendance_officer',
    portalName: truncateString(device.portalName || 'Staff Portal', 100),
    deviceLabel: truncateString(device.deviceLabel || 'Device', 80),
    deviceType: device.deviceType || 'desktop',
    osName: truncateString(device.osName || 'Unknown OS', 60),
    browserName: truncateString(device.browserName || 'Browser', 60),
    ipAddress: truncateString(normalizeIpAddress(device.ipAddress), 64),
    signedInAt: truncateString(device.signedInAt || nowIso, 64),
    lastSeenAt: truncateString(nowIso, 64),
  };
  if (device.batteryLevel !== null && device.batteryLevel !== undefined) {
    dataMap.batteryLevel = String(device.batteryLevel);
  }
  if (device.batteryCharging !== null && device.batteryCharging !== undefined) {
    dataMap.batteryCharging = device.batteryCharging ? '1' : '0';
  }
  if (device.browserVersion) dataMap.browserVersion = truncateString(device.browserVersion, 24);
  if (device.networkType) dataMap.networkType = truncateString(device.networkType, 24);
  if (device.networkDownlinkMbps !== null && device.networkDownlinkMbps !== undefined) {
    dataMap.networkDownlinkMbps = String(device.networkDownlinkMbps);
  }
  if (device.networkRttMs !== null && device.networkRttMs !== undefined) {
    dataMap.networkRttMs = String(device.networkRttMs);
  }
  if (device.screenResolution) dataMap.screenResolution = truncateString(device.screenResolution, 32);
  if (device.physicalScreen) dataMap.physicalScreen = truncateString(device.physicalScreen, 36);
  if (device.orientation) dataMap.orientation = truncateString(device.orientation, 16);
  if (device.cpuCores !== null && device.cpuCores !== undefined) {
    dataMap.cpuCores = String(device.cpuCores);
  }
  if (device.deviceMemoryGb !== null && device.deviceMemoryGb !== undefined) {
    dataMap.deviceMemoryGb = String(device.deviceMemoryGb);
  }
  if (device.touchPoints !== undefined) dataMap.touchPoints = String(device.touchPoints);
  if (device.appMode) dataMap.appMode = device.appMode;
  if (device.timezone) dataMap.timezone = truncateString(device.timezone, 64);
  if (device.language) dataMap.language = truncateString(device.language, 24);
  if (device.platform) dataMap.platform = truncateString(device.platform, 48);
  if (device.userAgent) dataMap.userAgent = truncateString(device.userAgent, 240);

  try {
    await setDoc(doc(db, 'submissions', recordId), {
      recordId,
      formId: safeAccessId,
      submittedAt: nowIso,
      status: 'Pending',
      syncState: 'Synced',
      source: 'public-link',
      data: dataMap,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      tripFirestoreQuotaGuard(err);
    }
    // Non-blocking: Express server & local registry still track the device
  }
}

export async function deleteStaffDeviceDocsInFirestore(docIds: string[]): Promise<void> {
  if (!isFirestoreConfigured || !db || docIds.length === 0) return;
  for (const rawId of docIds.slice(0, 120)) {
    const safeId = sanitizeFirestoreId(rawId, '');
    if (!safeId || !safeId.startsWith('stfdev-')) continue;
    try {
      await deleteDoc(doc(db, 'submissions', safeId));
    } catch {
      // Ignore already-deleted docs
    }
  }
}

/**
 * Remotely revokes a specific staff device session by recording its sessionId
 * on /publicForms/{staffacc_hash}.certificateConfig.revokedSessionIds.
 */
export async function revokeStaffDeviceInFirestore(
  username: string,
  sessionId: string
): Promise<boolean> {
  if (!isFirestoreConfigured || !db || !username || !sessionId) return false;
  const normalized = normalizeStaffUsername(username);
  if (!normalized) return false;
  try {
    const accessId = await computeStaffAccessDocId(normalized);
    const ref = doc(db, 'publicForms', accessId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return false;
    const existingScope = (
      snap.data()?.certificateConfig && typeof snap.data()?.certificateConfig === 'object'
        ? snap.data().certificateConfig
        : {}
    ) as Record<string, unknown>;
    const existingRevoked = Array.isArray(existingScope.revokedSessionIds)
      ? existingScope.revokedSessionIds.filter((s): s is string => typeof s === 'string')
      : [];
    const nextRevoked = Array.from(new Set([...existingRevoked, sessionId])).slice(-50);
    await updateDoc(ref, {
      certificateConfig: {
        ...existingScope,
        __kind: 'staff_access_scope_v1',
        revokedSessionIds: nextRevoked,
      },
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Remotely logs out ALL currently active devices for a staff account via Cloud timestamp cutoff.
 */
export async function revokeAllStaffDevicesInFirestore(
  username: string,
  revokedBeforeIso: string
): Promise<boolean> {
  if (!isFirestoreConfigured || !db || !username) return false;
  const normalized = normalizeStaffUsername(username);
  if (!normalized) return false;
  try {
    const accessId = await computeStaffAccessDocId(normalized);
    const ref = doc(db, 'publicForms', accessId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return false;
    const existingScope = (
      snap.data()?.certificateConfig && typeof snap.data()?.certificateConfig === 'object'
        ? snap.data().certificateConfig
        : {}
    ) as Record<string, unknown>;
    await updateDoc(ref, {
      certificateConfig: {
        ...existingScope,
        __kind: 'staff_access_scope_v1',
        revokedBeforeIso,
      },
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Polled by active Staff Portals to detect Admin remote logout or account pause/deletion across devices.
 */
export async function checkStaffSessionStatusViaFirestore(
  accessId: string,
  sessionId: string | undefined,
  signedInAt: string
): Promise<{ active: boolean; reason?: 'paused' | 'revoked' | 'deleted' | 'unreachable' }> {
  if (!isFirestoreConfigured || !db || !accessId || isFirestoreQuotaPaused()) {
    return { active: true, reason: 'unreachable' };
  }
  try {
    const snap = await getDoc(doc(db, 'publicForms', accessId));
    if (!snap.exists()) {
      return { active: false, reason: 'deleted' };
    }
    const d = snap.data();
    const b = (d.branding && typeof d.branding === 'object' ? d.branding : {}) as Record<
      string,
      unknown
    >;
    if (d.status !== 'Active' || b.active === '0' || b.active === false) {
      return { active: false, reason: 'paused' };
    }
    const scope = (
      d.certificateConfig && typeof d.certificateConfig === 'object' ? d.certificateConfig : {}
    ) as Record<string, unknown>;
    const revokedSessionIds = Array.isArray(scope.revokedSessionIds)
      ? scope.revokedSessionIds.filter((s): s is string => typeof s === 'string')
      : [];
    const revokedBeforeIso =
      typeof scope.revokedBeforeIso === 'string' ? scope.revokedBeforeIso : undefined;

    if (
      isSessionRevoked({
        sessionId,
        signedInAt,
        revokedSessionIds,
        revokedBeforeIso,
      })
    ) {
      return { active: false, reason: 'revoked' };
    }
    return { active: true };
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      tripFirestoreQuotaGuard(err);
    }
    return { active: true, reason: 'unreachable' };
  }
}

// ============================================================================
// UNIVERSITY-LEVEL ADMINISTRATION & DEPARTMENT PORTAL CLOUD REGISTRY
// ============================================================================

export async function saveUniversityRegistryToFirestore(
  registry: UniversityRegistryState,
  ownerId: string
): Promise<void> {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return;
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'university_admin');
  const configId = UNIVERSITY_MASTER_CONFIG_ID;
  const docPath = `workspaceConfig/${configId}`;

  const cleanPortalName = normalizeLegacyCentralPortalName(
    registry.universityBranding.portalName || ''
  );
  const safeBranding: UniversityBrandingConfig = {
    universityName: truncateString(registry.universityBranding.universityName || '', 160),
    universityShortName: truncateString(registry.universityBranding.universityShortName || '', 40),
    ...(cleanPortalName ? { portalName: truncateString(cleanPortalName, 160) } : {}),
    tagline: truncateString(registry.universityBranding.tagline || '', 200),
    address: truncateString(registry.universityBranding.address || '', 240),
    universityLogoDataUrl:
      registry.universityBranding.universityLogoDataUrl &&
      registry.universityBranding.universityLogoDataUrl.length <= 240_000
        ? registry.universityBranding.universityLogoDataUrl
        : '',
    accentColor: truncateString(registry.universityBranding.accentColor || '#1B3B8C', 32),
    lockBrandingForDepartments: Boolean(registry.universityBranding.lockBrandingForDepartments),
    updatedAt: registry.universityBranding.updatedAt || new Date().toISOString(),
  };

  const safeDepartments = (registry.departments || []).slice(0, 100).map((d) => ({
    id: sanitizeFirestoreId(d.id, 'dept'),
    workspaceId: sanitizeFirestoreId(d.workspaceId, 'ws-primary'),
    departmentName: truncateString(d.departmentName || 'Department', 160),
    shortCode: truncateString(d.shortCode || 'DEPT', 16),
    refPrefix: truncateString(d.refPrefix || 'DEPT/2026', 32),
    hodName: truncateString(d.hodName || '', 120),
    coordinatorName: truncateString(d.coordinatorName || '', 120),
    email: normalizeDepartmentEmail(d.email || ''),
    passwordHash: truncateString(d.passwordHash || '', 128),
    passwordSalt: truncateString(d.passwordSalt || '', 128),
    credentialVersion:
      typeof d.credentialVersion === 'number' && Number.isFinite(d.credentialVersion)
        ? Math.max(1, Math.floor(d.credentialVersion))
        : 1,
    active: d.active !== false,
    logoDataUrl: d.logoDataUrl && d.logoDataUrl.length <= 180_000 ? d.logoDataUrl : '',
    allowCustomDepartmentLogo: d.allowCustomDepartmentLogo !== false,
    isPrimary: Boolean(d.isPrimary),
    createdAt: truncateString(d.createdAt || new Date().toISOString(), 64),
    updatedAt: truncateString(d.updatedAt || new Date().toISOString(), 64),
    ...(d.lastLoginAt ? { lastLoginAt: truncateString(d.lastLoginAt, 64) } : {}),
  }));

  const registryCacheKey = `universityRegistry:${configId}`;
  const dedupPayload = { safeBranding, safeDepartments };
  if (shouldSkipDuplicateCloudWrite(registryCacheKey, dedupPayload)) {
    return;
  }

  try {
    const ref = doc(db, 'workspaceConfig', configId);
    const snap = await getDoc(ref);
    const settingsPayload = {
      __kind: 'university_registry_v1',
      universityBranding: safeBranding,
      departments: safeDepartments,
      updatedAt: new Date().toISOString(),
    };
    if (snap.exists()) {
      await updateDoc(ref, {
        settings: settingsPayload,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        configId,
        ownerId: safeOwnerId,
        settings: settingsPayload,
        updatedAt: serverTimestamp(),
      });
    }
    markCloudWriteSynced(registryCacheKey, dedupPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export function subscribeToUniversityRegistry(
  onRegistry: (registry: UniversityRegistryState) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  if (!isFirestoreConfigured || !db || isFirestoreQuotaPaused()) return () => {};
  return onSnapshot(
    doc(db, 'workspaceConfig', UNIVERSITY_MASTER_CONFIG_ID),
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      const s = (d?.settings && typeof d.settings === 'object' ? d.settings : null) as Record<
        string,
        unknown
      > | null;
      if (!s || s.__kind !== 'university_registry_v1') return;
      const uniRaw = (s.universityBranding || {}) as Record<string, unknown>;
      const departments = Array.isArray(s.departments)
        ? (s.departments as DepartmentPortalAccount[])
        : [];
      const remotePortalName =
        typeof uniRaw.portalName === 'string' && uniRaw.portalName.trim()
          ? normalizeLegacyCentralPortalName(uniRaw.portalName)
          : undefined;
      onRegistry({
        universityBranding: {
          universityName: String(uniRaw.universityName || ''),
          universityShortName:
            typeof uniRaw.universityShortName === 'string'
              ? uniRaw.universityShortName
              : undefined,
          ...(remotePortalName ? { portalName: remotePortalName } : {}),
          tagline: String(uniRaw.tagline || ''),
          address: String(uniRaw.address || ''),
          universityLogoDataUrl: String(uniRaw.universityLogoDataUrl || ''),
          accentColor: String(uniRaw.accentColor || '#1B3B8C'),
          lockBrandingForDepartments: uniRaw.lockBrandingForDepartments !== false,
          updatedAt: String(uniRaw.updatedAt || new Date().toISOString()),
        },
        departments,
        updatedAt: String(s.updatedAt || new Date().toISOString()),
      });
    },
    (error) => {
      if (isFirestoreQuotaError(error)) {
        tripFirestoreQuotaGuard(error);
      }
      onError?.(new Error(error.message || 'University registry subscription failed.'));
    }
  );
}

/**
 * Publishes a Department Portal's salted login lookup record to /publicForms/deptacc_<sha256(email)>
 * so Department Heads/Coordinators can sign in with their University-assigned Email & Password
 * from any device, browser, or shared link without needing separate Firebase Console accounts.
 */
export async function syncDepartmentAccessDocToFirestore(
  dept: DepartmentPortalAccount,
  universityBranding: UniversityBrandingConfig,
  ownerId: string
): Promise<string | null> {
  if (!isFirestoreConfigured || !db) return null;
  const normalizedEmail = normalizeDepartmentEmail(dept.email);
  if (!normalizedEmail || !dept.passwordHash || !dept.passwordSalt) return null;

  const accessDocId = await computeDepartmentAccessDocId(normalizedEmail);
  const safeOwnerId = sanitizeFirestoreId(ownerId, 'university_admin');
  const docPath = `publicForms/${accessDocId}`;

  const isSociety = dept.portalType === 'society';
  const brandingPayload: Record<string, string> = {
    __kind: 'dept_access_v1',
    departmentId: sanitizeFirestoreId(dept.id, isSociety ? 'soc' : 'dept'),
    workspaceId: sanitizeFirestoreId(dept.workspaceId, 'ws-primary'),
    departmentName: truncateString(dept.departmentName || (isSociety ? 'Society' : 'Department'), 160),
    shortCode: truncateString(dept.shortCode || (isSociety ? 'SOC' : 'DEPT'), 16),
    refPrefix: truncateString(dept.refPrefix || (isSociety ? 'SOC/2026' : 'DEPT/2026'), 32),
    portalType: isSociety ? 'society' : 'department',
    societyCategory: truncateString(isSociety ? dept.societyCategory || 'General' : '', 48),
    hodName: truncateString(dept.hodName || '', 120),
    coordinatorName: truncateString(dept.coordinatorName || '', 120),
    email: normalizedEmail,
    passwordHash: truncateString(dept.passwordHash, 128),
    passwordSalt: truncateString(dept.passwordSalt, 128),
    credentialVersion: String(Math.max(1, Math.floor(dept.credentialVersion || 1))),
    active: dept.active ? '1' : '0',
    universityName: truncateString(universityBranding.universityName || '', 160),
    universityShortName: truncateString(universityBranding.universityShortName || '', 40),
    tagline: truncateString(universityBranding.tagline || '', 200),
    address: truncateString(universityBranding.address || '', 240),
    accentColor: truncateString(universityBranding.accentColor || '#1B3B8C', 32),
    lockBrandingForDepartments: universityBranding.lockBrandingForDepartments ? '1' : '0',
  };
  if (
    universityBranding.universityLogoDataUrl &&
    universityBranding.universityLogoDataUrl.length <= 220_000
  ) {
    brandingPayload.universityLogoDataUrl = universityBranding.universityLogoDataUrl;
  }
  if (dept.logoDataUrl && dept.logoDataUrl.length <= 180_000) {
    brandingPayload.logoDataUrl = dept.logoDataUrl;
  }

  const mutableFields: Record<string, unknown> = {
    workspaceId: sanitizeFirestoreId(dept.workspaceId, 'ws-primary'),
    title: truncateString(
      `${isSociety ? 'Society' : 'Department'} Portal: ${dept.departmentName}`,
      200
    ),
    category: '__dept_access__',
    status: dept.active ? 'Active' : 'Paused',
    fields: [],
    branding: brandingPayload,
    updatedAt: serverTimestamp(),
  };

  try {
    const ref = doc(db, 'publicForms', accessDocId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, {
        formId: accessDocId,
        ownerId: safeOwnerId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    }
    return accessDocId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteDepartmentAccessDocFromFirestore(email: string): Promise<void> {
  if (!isFirestoreConfigured || !db) return;
  const normalized = normalizeDepartmentEmail(email);
  if (!normalized) return;
  try {
    const accessDocId = await computeDepartmentAccessDocId(normalized);
    await deleteDoc(doc(db, 'publicForms', accessDocId));
  } catch {
    // Ignore if already deleted
  }
}

export type FirestoreDepartmentAuthResult =
  | {
      ok: true;
      department: DepartmentPortalAccount;
      universityBranding: UniversityBrandingConfig;
      accessDocId: string;
    }
  | {
      ok: false;
      reason: 'not_configured' | 'not_found' | 'invalid_password' | 'paused' | 'unreachable';
      error: string;
    };

export async function authenticateDepartmentViaFirestore(
  emailInput: string,
  passwordInput: string
): Promise<FirestoreDepartmentAuthResult> {
  if (!isFirestoreConfigured || !db) {
    return { ok: false, reason: 'not_configured', error: 'Cloud sign-in is not configured.' };
  }
  const normalized = normalizeDepartmentEmail(emailInput);
  if (!normalized) {
    return { ok: false, reason: 'not_found', error: 'Enter your assigned Department Portal email.' };
  }
  if (!passwordInput) {
    return { ok: false, reason: 'invalid_password', error: 'Enter your Department Portal password.' };
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        ok: false,
        reason: 'unreachable',
        error: 'An active internet connection is required to verify department credentials with Firebase.',
      };
    }
    const accessDocId = await computeDepartmentAccessDocId(normalized);
    const snap = await getDocFromServer(doc(db, 'publicForms', accessDocId));
    if (!snap.exists()) {
      return {
        ok: false,
        reason: 'not_found',
        error: 'Invalid department portal email or password.',
      };
    }
    const d = snap.data();
    const b = (d.branding && typeof d.branding === 'object' ? d.branding : {}) as Record<
      string,
      unknown
    >;
    if (b.__kind !== 'dept_access_v1') {
      return {
        ok: false,
        reason: 'not_found',
        error: 'Invalid department portal email or password.',
      };
    }
    const resolvedPortalType = b.portalType === 'society' ? 'society' : 'department';
    const resolvedSocietyCategory =
      resolvedPortalType === 'society' && typeof b.societyCategory === 'string' && b.societyCategory.trim()
        ? (b.societyCategory.trim() as DepartmentPortalAccount['societyCategory'])
        : resolvedPortalType === 'society'
          ? 'General'
          : undefined;
    if (d.status !== 'Active' || b.active === '0' || b.active === false) {
      return {
        ok: false,
        reason: 'paused',
        error:
          resolvedPortalType === 'society'
            ? 'This Society Portal has been paused by University Administration.'
            : 'This Department Portal has been paused by University Administration.',
      };
    }
    const salt = typeof b.passwordSalt === 'string' ? b.passwordSalt : '';
    const hash = typeof b.passwordHash === 'string' ? b.passwordHash : '';
    const valid = await verifyDepartmentPassword(passwordInput, salt, hash);
    if (!valid) {
      return {
        ok: false,
        reason: 'invalid_password',
        error: 'Invalid portal email or password.',
      };
    }

    const nowIso = new Date().toISOString();
    const department: DepartmentPortalAccount = {
      id: String(b.departmentId || accessDocId),
      workspaceId: String(b.workspaceId || 'ws-primary'),
      departmentName: String(
        b.departmentName || (resolvedPortalType === 'society' ? 'Society' : 'Department')
      ),
      shortCode: String(b.shortCode || (resolvedPortalType === 'society' ? 'SOC' : 'DEPT')),
      refPrefix: String(
        b.refPrefix || (resolvedPortalType === 'society' ? 'SOC/2026' : 'DEPT/2026')
      ),
      portalType: resolvedPortalType,
      ...(resolvedSocietyCategory ? { societyCategory: resolvedSocietyCategory } : {}),
      hodName: String(b.hodName || ''),
      coordinatorName: String(b.coordinatorName || ''),
      email: normalized,
      passwordHash: hash,
      passwordSalt: salt,
      credentialVersion: Number(b.credentialVersion) || 1,
      active: true,
      logoDataUrl: typeof b.logoDataUrl === 'string' ? b.logoDataUrl : '',
      allowCustomDepartmentLogo: true,
      createdAt:
        typeof d.createdAt?.toDate === 'function' ? d.createdAt.toDate().toISOString() : nowIso,
      updatedAt:
        typeof d.updatedAt?.toDate === 'function' ? d.updatedAt.toDate().toISOString() : nowIso,
    };

    const universityBranding: UniversityBrandingConfig = {
      universityName: String(b.universityName || ''),
      universityShortName:
        typeof b.universityShortName === 'string' ? b.universityShortName : undefined,
      tagline: String(b.tagline || ''),
      address: String(b.address || ''),
      universityLogoDataUrl:
        typeof b.universityLogoDataUrl === 'string' ? b.universityLogoDataUrl : '',
      accentColor: String(b.accentColor || '#1B3B8C'),
      lockBrandingForDepartments: b.lockBrandingForDepartments !== '0',
      updatedAt: nowIso,
    };

    return {
      ok: true,
      department,
      universityBranding,
      accessDocId,
    };
  } catch {
    return {
      ok: false,
      reason: 'unreachable',
      error: 'Cloud authentication temporarily unavailable.',
    };
  }
}

export async function checkDepartmentSessionViaFirestore(
  accessDocId: string,
  expectedCredentialVersion: number
): Promise<{
  active: boolean;
  reason?: 'paused' | 'revoked' | 'deleted' | 'unreachable';
  department?: Partial<DepartmentPortalAccount>;
  universityBranding?: UniversityBrandingConfig;
}> {
  if (!isFirestoreConfigured || !db || !accessDocId || isFirestoreQuotaPaused()) {
    return { active: true, reason: 'unreachable' };
  }
  try {
    const snap = await getDoc(doc(db, 'publicForms', accessDocId));
    if (!snap.exists()) {
      return { active: false, reason: 'deleted' };
    }
    const d = snap.data();
    const b = (d.branding && typeof d.branding === 'object' ? d.branding : {}) as Record<
      string,
      unknown
    >;
    if (d.status !== 'Active' || b.active === '0' || b.active === false) {
      return { active: false, reason: 'paused' };
    }
    const remoteVersion = Number(b.credentialVersion) || 1;
    if (remoteVersion !== expectedCredentialVersion) {
      return { active: false, reason: 'revoked' };
    }
    const resolvedPortalType = b.portalType === 'society' ? 'society' : 'department';
    const resolvedSocietyCategory =
      resolvedPortalType === 'society' && typeof b.societyCategory === 'string' && b.societyCategory.trim()
        ? (b.societyCategory.trim() as DepartmentPortalAccount['societyCategory'])
        : resolvedPortalType === 'society'
          ? 'General'
          : undefined;
    return {
      active: true,
      department: {
        id: String(b.departmentId || accessDocId),
        workspaceId: String(b.workspaceId || 'ws-primary'),
        departmentName: String(b.departmentName || 'Department'),
        shortCode: String(b.shortCode || 'DEPT'),
        refPrefix: String(b.refPrefix || 'DEPT/2026'),
        portalType: resolvedPortalType,
        ...(resolvedSocietyCategory ? { societyCategory: resolvedSocietyCategory } : {}),
        hodName: String(b.hodName || ''),
        coordinatorName: String(b.coordinatorName || ''),
        logoDataUrl: typeof b.logoDataUrl === 'string' ? b.logoDataUrl : '',
      },
      universityBranding: {
        universityName: String(b.universityName || ''),
        universityShortName:
          typeof b.universityShortName === 'string' ? b.universityShortName : undefined,
        tagline: String(b.tagline || ''),
        address: String(b.address || ''),
        universityLogoDataUrl:
          typeof b.universityLogoDataUrl === 'string' ? b.universityLogoDataUrl : '',
        accentColor: String(b.accentColor || '#1B3B8C'),
        lockBrandingForDepartments: b.lockBrandingForDepartments !== '0',
        updatedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      tripFirestoreQuotaGuard(err);
    }
    return { active: true, reason: 'unreachable' };
  }
}

async function sha256HexClient(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Deterministic hashed lookup doc ID for a student's exact Email, Registration No,
 * Phone number, or Verification Code.
 * Prevents enumeration of other students while allowing cross-device public Student Portal lookup.
 */
export async function computeStudentLookupDocId(rawToken: string): Promise<string | null> {
  const check = validateStudentLookupQuery(rawToken);
  if (!check.valid) return null;
  const trimmed = rawToken.trim();
  const canonical =
    check.kind === 'email'
      ? `email:${trimmed.toLowerCase()}`
      : trimmed.startsWith('phone:')
        ? trimmed
        : `token:${normalizeLookupToken(trimmed)}`;
  const hash = await sha256HexClient(canonical);
  return `${STUDENT_INDEX_DOC_PREFIX}${hash.slice(0, 36)}`;
}

/**
 * Computes all deterministic hashed lookup doc IDs for a query (including normalized phone key
 * when the input looks like a mobile/WhatsApp number).
 */
export async function computeStudentLookupDocIds(rawToken: string): Promise<string[]> {
  const ids = new Set<string>();
  const primary = await computeStudentLookupDocId(rawToken);
  if (primary) ids.add(primary);
  const phoneKey = normalizePhoneLookupToken(rawToken);
  if (phoneKey) {
    const phoneHash = await sha256HexClient(phoneKey);
    ids.add(`${STUDENT_INDEX_DOC_PREFIX}${phoneHash.slice(0, 36)}`);
  }
  return Array.from(ids);
}

/**
 * Non-blocking mirror of privacy-safe student entries to the app server's SharedFormStore
 * so Student Self-Service Portal lookups work immediately even for Department Coordinator
 * sessions or fresh devices when the Express backend is running.
 */
export async function mirrorStudentEntriesToServer(
  entries: StudentPortalCloudEntry[]
): Promise<void> {
  if (typeof window === 'undefined' || !entries.length) return;
  try {
    await resilientFetch(
      '/api/student-portal/sync-index',
      {
        method: 'POST',
        headers: buildPortalAuthHeaders({ 'Content-Type': 'application/json' }, { excludeStaff: true }),
        body: JSON.stringify({ entries: entries.slice(0, 1000) }),
      },
      { timeoutMs: 12_000, retryUnsafe: true, retries: 1 }
    );
  } catch {
    // Non-blocking best-effort mirror (ignored on static hosts or offline mode)
  }
}

export interface StudentPortalIndexSyncStats {
  totalRecords: number;
  totalKeys: number;
  written: number;
  skipped: number;
  failed: number;
  lastError?: string;
}

async function syncSourcesToStudentIndexInFirestore(params: {
  sources: StudentPortalWorkspaceSource[];
  ownerId: string;
  deletedFormIds?: ReadonlySet<string>;
  authoritativeLiveFormIds?: ReadonlySet<string>;
}): Promise<StudentPortalIndexSyncStats> {
  const stats: StudentPortalIndexSyncStats = {
    totalRecords: 0,
    totalKeys: 0,
    written: 0,
    skipped: 0,
    failed: 0,
  };
  if (!isFirestoreConfigured || !db || !params.sources.length || isFirestoreQuotaPaused()) {
    return stats;
  }
  const firestoreDb = db;
  const safeOwnerId = sanitizeFirestoreId(params.ownerId, 'university_admin');

  // Combine local permanent tombstones, caller-supplied deleted IDs, and live Firestore tombstones
  const deletedSet = new Set<string>(loadPermanentDeletedFormIds());
  if (params.deletedFormIds) {
    for (const id of params.deletedFormIds) {
      if (id && id.trim()) deletedSet.add(id.trim());
    }
  }
  if (auth?.currentUser) {
    const cloudDeleted = await fetchDeletedFormIdsFromFirestore();
    for (const id of cloudDeleted) deletedSet.add(id);
  }
  const isDeletedFormId = (fid: string): boolean => {
    const clean = String(fid || '').trim();
    if (!clean) return true;
    return deletedSet.has(clean) || deletedSet.has(sanitizeFirestoreId(clean, 'form'));
  };

  // Build global cross-workspace form map (excluding deleted forms)
  const globalFormMap = new Map<string, DeptForm>();
  for (const src of params.sources) {
    for (const f of src.forms) {
      if (f?.id && !isDeletedFormId(f.id) && !globalFormMap.has(f.id)) {
        globalFormMap.set(f.id, f);
      }
    }
  }

  // Group privacy-safe cloud entries by canonical hashed lookup key
  const buckets = new Map<
    string,
    { canonicalKey: string; workspaceId: string; entries: Map<string, StudentPortalCloudEntry> }
  >();
  const allEntriesMap = new Map<string, StudentPortalCloudEntry>();

  const addEntryForCanonical = (
    canonicalKey: string,
    workspaceId: string,
    entry: StudentPortalCloudEntry
  ) => {
    if (!canonicalKey) return;
    let bucket = buckets.get(canonicalKey);
    if (!bucket) {
      bucket = { canonicalKey, workspaceId, entries: new Map() };
      buckets.set(canonicalKey, bucket);
    }
    bucket.entries.set(`${entry.formId}:${entry.recordId}`, entry);
  };

  for (const src of params.sources) {
    const safeWsId = sanitizeFirestoreId(src.workspaceId, 'ws-primary');
    const localFormMap = new Map(
      src.forms.filter((f) => f?.id && !isDeletedFormId(f.id)).map((f) => [f.id, f])
    );
    const refPrefix = src.settings.refPrefix || 'ORG/2026';

    for (const rec of src.records) {
      if (!rec?.formId || isDeletedFormId(rec.formId)) continue;
      const form = localFormMap.get(rec.formId) || globalFormMap.get(rec.formId);
      // Skip orphaned submissions whose parent form does not exist
      if (!form) continue;
      stats.totalRecords += 1;
      const extracted = extractAllStudentLookupTokens(rec, form, refPrefix);
      const candidateEmails = extracted.emails.filter((e) => validateStudentLookupQuery(e).valid);
      const candidateIds = extracted.idTokens
        .map((t) => String(t || '').trim())
        .filter((t) => t.startsWith('phone:') || validateStudentLookupQuery(t).valid);

      const firstPhoneSeed = candidateIds.find((t) => t.startsWith('phone:'));
      const lookupSeed =
        candidateEmails[0] ||
        candidateIds.find((t) => !t.startsWith('phone:')) ||
        (firstPhoneSeed ? firstPhoneSeed.replace(/^phone:/, '0') : '');
      if (!lookupSeed) continue;

      const singleSource: StudentPortalWorkspaceSource[] = [
        {
          workspaceId: safeWsId,
          portalLabel: src.portalLabel || src.settings.departmentName || src.settings.universityName,
          settings: src.settings,
          forms: [form],
          records: [rec],
        },
      ];

      const matched = findStudentRegistrations({
        query: lookupSeed,
        sources: singleSource,
      }).find((m) => m.recordId === rec.id && m.formId === rec.formId);
      if (!matched) continue;

      const entry = buildCloudEntryFromPortalItem(matched);
      allEntriesMap.set(`${entry.formId}:${entry.recordId}`, entry);

      for (const em of candidateEmails) {
        addEntryForCanonical(`email:${em.toLowerCase()}`, safeWsId, entry);
      }
      for (const tok of candidateIds) {
        if (tok.startsWith('phone:')) {
          addEntryForCanonical(tok, safeWsId, entry);
        } else {
          const norm = normalizeLookupToken(tok);
          if (norm.length >= 4) {
            addEntryForCanonical(`token:${norm}`, safeWsId, entry);
          }
          const phoneKey = normalizePhoneLookupToken(tok);
          if (phoneKey) {
            addEntryForCanonical(phoneKey, safeWsId, entry);
          }
        }
      }
    }
  }

  // Mirror all privacy-safe entries to the Express server store in parallel (best-effort)
  const uniqueEntries = Array.from(allEntriesMap.values());
  if (uniqueEntries.length > 0) {
    void mirrorStudentEntriesToServer(uniqueEntries);
  }

  // Cache live-vs-deleted checks for any legacy prevEntries encountered inside existing stuidx_* docs
  const remoteFormLiveCache = new Map<string, boolean>();
  const isPrevEntryFormStillLive = async (fId: string): Promise<boolean> => {
    const clean = String(fId || '').trim();
    if (!clean || isDeletedFormId(clean)) return false;
    if (globalFormMap.has(clean)) return true;
    if (params.authoritativeLiveFormIds) {
      return params.authoritativeLiveFormIds.has(clean);
    }
    const cached = remoteFormLiveCache.get(clean);
    if (typeof cached === 'boolean') return cached;
    try {
      const live = await fetchPublicFormFromFirestore(clean, { retries: 0 });
      const exists = Boolean(live);
      remoteFormLiveCache.set(clean, exists);
      if (!exists) {
        deletedSet.add(clean);
      }
      return exists;
    } catch {
      // Transient network error: preserve until confirmed deleted
      return true;
    }
  };

  const bucketList = Array.from(buckets.values());
  stats.totalKeys = bucketList.length;

  // Process Firestore index upserts in parallel batches of 4 to stay fast & quota-safe
  const BATCH_SIZE = 4;
  let quotaExhausted = false;
  for (let i = 0; i < bucketList.length; i += BATCH_SIZE) {
    if (quotaExhausted || isFirestoreQuotaPaused()) {
      break;
    }
    const batch = bucketList.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async ({ canonicalKey, workspaceId, entries: entryMap }) => {
        if (quotaExhausted || isFirestoreQuotaPaused()) return;
        try {
          const hash = await sha256HexClient(canonicalKey);
          const docId = `${STUDENT_INDEX_DOC_PREFIX}${hash.slice(0, 36)}`;
          const localBucketPayload = Array.from(entryMap.values());
          const indexCacheKey = `stuidx:${docId}`;
          if (shouldSkipDuplicateCloudWrite(indexCacheKey, localBucketPayload)) {
            stats.skipped += 1;
            return;
          }

          const ref = doc(firestoreDb, 'publicForms', docId);
          const snap = await getDoc(ref);

          // Merge with live entries from OTHER departments/workspaces while PURGING any deleted forms!
          const mergedMap = new Map<string, StudentPortalCloudEntry>();
          let prevEntriesJson = '';
          if (snap.exists()) {
            const prevBranding = snap.data()?.branding as { entriesJson?: string } | undefined;
            if (prevBranding?.entriesJson) {
              prevEntriesJson = prevBranding.entriesJson;
              try {
                const prevEntries = JSON.parse(prevBranding.entriesJson) as StudentPortalCloudEntry[];
                if (Array.isArray(prevEntries)) {
                  for (const pe of prevEntries) {
                    if (!pe?.formId || !pe?.recordId) continue;
                    if (await isPrevEntryFormStillLive(pe.formId)) {
                      mergedMap.set(`${pe.formId}:${pe.recordId}`, pe);
                    }
                  }
                }
              } catch {
                // Ignore malformed legacy JSON
              }
            }
          }
          for (const [k, v] of entryMap.entries()) {
            mergedMap.set(k, v);
          }

          const entriesJson = JSON.stringify(Array.from(mergedMap.values()).slice(0, 40));
          if (snap.exists() && prevEntriesJson === entriesJson) {
            markCloudWriteSynced(indexCacheKey, localBucketPayload);
            stats.skipped += 1;
            return;
          }

          const mutableFields = {
            workspaceId,
            title: 'Student Self-Service Index',
            category: '__student_index__',
            status: 'Draft' as const,
            fields: [],
            branding: {
              __kind: 'student_portal_index_v1',
              entriesJson,
              updatedAt: new Date().toISOString(),
            },
            updatedAt: serverTimestamp(),
          };

          if (snap.exists()) {
            await updateDoc(ref, mutableFields);
          } else {
            await setDoc(ref, {
              formId: docId,
              ownerId: safeOwnerId,
              ...mutableFields,
              createdAt: serverTimestamp(),
            });
          }
          markCloudWriteSynced(indexCacheKey, localBucketPayload);
          stats.written += 1;
        } catch (err) {
          stats.failed += 1;
          if (!stats.lastError) {
            stats.lastError = err instanceof Error ? err.message : String(err);
          }
          if (isFirestoreQuotaError(err)) {
            quotaExhausted = true;
            tripFirestoreQuotaGuard(err);
          }
        }
      })
    );
  }

  if (stats.failed > 0 && stats.written === 0 && stats.lastError) {
    console.warn('Student Portal Cloud Index sync warning:', stats.lastError);
  }

  return stats;
}

/**
 * Publishes privacy-safe Student Portal lookup docs (/publicForms/stuidx_<hash>) for the provided
 * workspace records so real students on ANY phone/device can look up their own registrations, QR passes,
 * multi-session attendance, fee receipts, and downloadable certificates without logging in as Admin.
 */
export async function syncStudentPortalIndexToFirestore(params: {
  records: FormRecord[];
  forms: DeptForm[];
  settings: DeptSettings;
  workspaceId: string;
  portalLabel: string;
  ownerId: string;
}): Promise<number> {
  if (!params.records.length) return 0;
  const stats = await syncSourcesToStudentIndexInFirestore({
    ownerId: params.ownerId,
    sources: [
      {
        workspaceId: params.workspaceId,
        portalLabel: params.portalLabel || params.settings.departmentName || params.settings.universityName,
        settings: params.settings,
        forms: params.forms,
        records: params.records,
      },
    ],
  });
  return stats.written;
}

function isInternalSubmissionDoc(docId: string, rawData: Record<string, unknown>, formId: string): boolean {
  if (
    docId.startsWith('fmail-') ||
    docId.startsWith('stfevt-') ||
    docId.startsWith('stfact-') ||
    docId.startsWith('stfdev-') ||
    docId.startsWith('audit_') ||
    docId.startsWith('dev_') ||
    docId.startsWith('sact_') ||
    docId.startsWith('qmsg_')
  ) {
    return true;
  }
  if (rawData.__emailChannel === 'form_email') return true;
  if (typeof rawData.__staffChannel === 'string' && rawData.__staffChannel.length > 0) return true;
  if (
    !formId ||
    formId === '__staff_audit__' ||
    formId === '__staff_device__' ||
    formId === '__staff_action__' ||
    formId === '__student_query__'
  ) {
    return true;
  }
  return false;
}

/**
 * Fetches ALL live forms and paginated real submissions across EVERY department/workspace
 * in Firestore (requires signed-in Firebase Admin session). Properly skips internal fmail-/stf*
 * docs and paginates beyond the 500-document rule cap so older or later-sorted records are never missed.
 */
async function fetchAllAuthenticatedFormsAndRecordsFromFirestore(): Promise<{
  sources: StudentPortalWorkspaceSource[];
  allForms: DeptForm[];
  totalRecords: number;
}> {
  if (!isFirestoreConfigured || !db || !auth?.currentUser) {
    return { sources: [], allForms: [], totalRecords: 0 };
  }
  const firestoreDb = db;

  // Paginate /publicForms (up to 1,500 docs)
  const formDocs: QueryDocumentSnapshot<DocumentData>[] = [];
  let lastFormDoc: QueryDocumentSnapshot<DocumentData> | null = null;
  for (let page = 0; page < 3; page += 1) {
    const formsQuery: Query<DocumentData> = lastFormDoc
      ? query(collection(firestoreDb, 'publicForms'), startAfter(lastFormDoc), limit(500))
      : query(collection(firestoreDb, 'publicForms'), limit(500));
    const snap: QuerySnapshot<DocumentData> = await getDocs(formsQuery);
    formDocs.push(...snap.docs);
    if (snap.docs.length < 500) break;
    lastFormDoc = snap.docs[snap.docs.length - 1];
  }

  // Paginate /submissions (up to 2,000 docs) so internal fmail-/stfevt- docs never hide rec-* records
  const subDocs: QueryDocumentSnapshot<DocumentData>[] = [];
  let lastSubDoc: QueryDocumentSnapshot<DocumentData> | null = null;
  for (let page = 0; page < 4; page += 1) {
    const subsQuery: Query<DocumentData> = lastSubDoc
      ? query(collection(firestoreDb, 'submissions'), startAfter(lastSubDoc), limit(500))
      : query(collection(firestoreDb, 'submissions'), limit(500));
    const snap: QuerySnapshot<DocumentData> = await getDocs(subsQuery);
    subDocs.push(...snap.docs);
    if (snap.docs.length < 500) break;
    lastSubDoc = snap.docs[snap.docs.length - 1];
  }

  const formsByWs = new Map<string, DeptForm[]>();
  const brandingByWs = new Map<string, PublicBrandingSnapshot>();
  const wsIdByFormId = new Map<string, string>();
  const allForms: DeptForm[] = [];

  // First pass: collect ALL cloud deleted-form tombstones so tombstoned forms & their records are never returned
  const tombstonedFormIds = new Set<string>(loadPermanentDeletedFormIds());
  for (const docSnap of formDocs) {
    const d = docSnap.data();
    if (docSnap.id.startsWith(DELETED_FORM_DOC_PREFIX) || d?.category === DELETED_FORM_CATEGORY) {
      const b = (d?.branding && typeof d.branding === 'object' ? d.branding : {}) as Record<
        string,
        unknown
      >;
      if (typeof b.deletedFormId === 'string' && b.deletedFormId.trim()) {
        tombstonedFormIds.add(b.deletedFormId.trim());
      }
      if (typeof b.deletedSafeFormId === 'string' && b.deletedSafeFormId.trim()) {
        tombstonedFormIds.add(b.deletedSafeFormId.trim());
      }
      if (docSnap.id.startsWith(DELETED_FORM_DOC_PREFIX)) {
        const suffix = docSnap.id.slice(DELETED_FORM_DOC_PREFIX.length).trim();
        if (suffix) tombstonedFormIds.add(suffix);
      }
    }
  }
  if (tombstonedFormIds.size > 0) {
    recordPermanentDeletedFormIds(tombstonedFormIds);
  }

  for (const docSnap of formDocs) {
    if (
      docSnap.id.startsWith(STAFF_ACCESS_DOC_PREFIX) ||
      docSnap.id.startsWith(STAFF_PORTAL_DOC_PREFIX) ||
      docSnap.id.startsWith(DEPT_ACCESS_DOC_PREFIX) ||
      docSnap.id.startsWith(STUDENT_INDEX_DOC_PREFIX) ||
      docSnap.id.startsWith(DELETED_FORM_DOC_PREFIX)
    ) {
      continue;
    }
    const d = docSnap.data();
    if (
      d?.category === '__staff_access__' ||
      d?.category === '__staff_portal__' ||
      d?.category === '__dept_access__' ||
      d?.category === '__student_index__' ||
      d?.category === DELETED_FORM_CATEGORY
    ) {
      continue;
    }
    const wsId = String(d.workspaceId || 'ws-primary');
    const formId = String(d.formId || docSnap.id);
    if (
      tombstonedFormIds.has(formId) ||
      tombstonedFormIds.has(docSnap.id) ||
      tombstonedFormIds.has(sanitizeFirestoreId(formId, 'form'))
    ) {
      continue;
    }
    const rawBranding = (d.branding && typeof d.branding === 'object' ? d.branding : {}) as Record<
      string,
      unknown
    >;
    const paymentConfig = extractPaymentConfigFromFormDoc(d.branding, d.paymentConfig);
    const quotaConfig = extractQuotaConfigFromFormDoc(d.branding);
    const liveQuotaCounts = extractQuotaCountsFromFormDoc(d.branding);

    const form: DeptForm = {
      id: formId,
      workspaceId: wsId,
      title: String(d.title || 'Untitled Form'),
      description: String(d.description || ''),
      category: String(d.category || 'Event'),
      status: (['Active', 'Paused', 'Closed', 'Draft'].includes(String(d.status))
        ? d.status
        : 'Active') as DeptForm['status'],
      deadline: String(d.deadline || ''),
      venue: String(d.venue || 'Campus Venue'),
      maxResponses: typeof d.maxResponses === 'number' ? d.maxResponses : undefined,
      preventDuplicates: Boolean(d.preventDuplicates),
      openAt: typeof d.openAt === 'string' ? d.openAt : undefined,
      closeAt: typeof d.closeAt === 'string' ? d.closeAt : undefined,
      closedMessage: typeof d.closedMessage === 'string' ? d.closedMessage : undefined,
      fields: sanitizeFormFields(d.fields as FormField[]),
      announcements:
        d.announcements && typeof d.announcements === 'object'
          ? sanitizeAnnouncementsForFirestore(d.announcements as DeptForm['announcements'])
          : { formal: '', friendly: '', urgent: '' },
      certificateConfig:
        d.certificateConfig && typeof d.certificateConfig === 'object'
          ? (d.certificateConfig as DeptForm['certificateConfig'])
          : undefined,
      paymentConfig,
      quotaConfig: quotaConfig ? normalizeFormQuotaConfig(quotaConfig) : undefined,
      liveQuotaCounts,
      createdAt:
        typeof d.createdAt?.toDate === 'function'
          ? d.createdAt.toDate().toISOString()
          : new Date().toISOString(),
    };

    allForms.push(form);
    wsIdByFormId.set(form.id, wsId);
    const wsForms = formsByWs.get(wsId) || [];
    wsForms.push(form);
    formsByWs.set(wsId, wsForms);

    if (!brandingByWs.has(wsId)) {
      brandingByWs.set(wsId, {
        universityName: String(rawBranding.universityName || DEFAULT_SETTINGS.universityName),
        universityShortName:
          typeof rawBranding.universityShortName === 'string'
            ? rawBranding.universityShortName
            : undefined,
        departmentName: String(rawBranding.departmentName || ''),
        tagline: String(rawBranding.tagline || ''),
        address: String(rawBranding.address || ''),
        logoDataUrl: typeof rawBranding.logoDataUrl === 'string' ? rawBranding.logoDataUrl : '',
        universityLogoDataUrl:
          typeof rawBranding.universityLogoDataUrl === 'string'
            ? rawBranding.universityLogoDataUrl
            : '',
        refPrefix: String(rawBranding.refPrefix || DEFAULT_SETTINGS.refPrefix),
        accentColor: String(rawBranding.accentColor || DEFAULT_SETTINGS.accentColor),
      });
    }
  }

  const recordsByWs = new Map<string, FormRecord[]>();
  let totalRecords = 0;

  for (const docSnap of subDocs) {
    const d = docSnap.data();
    const rawData = (d.data && typeof d.data === 'object' ? d.data : {}) as Record<string, unknown>;
    const formId = String(d.formId || '');
    if (isInternalSubmissionDoc(docSnap.id, rawData, formId)) {
      continue;
    }
    // Strictly skip orphaned submissions whose parent form has been deleted or tombstoned!
    if (
      tombstonedFormIds.has(formId) ||
      tombstonedFormIds.has(sanitizeFirestoreId(formId, 'form')) ||
      !wsIdByFormId.has(formId)
    ) {
      continue;
    }

    const { data: dataMap, payment } = extractCleanSubmissionDataAndPayment(d.data, d.payment);
    const rec: FormRecord = {
      id: String(d.recordId || docSnap.id),
      formId,
      submittedAt: String(d.submittedAt || new Date().toISOString()),
      status: (['Verified', 'Pending', 'Flagged'].includes(String(d.status))
        ? d.status
        : 'Pending') as RecordStatus,
      syncState: 'Synced',
      source: (['local', 'public-link'].includes(String(d.source))
        ? d.source
        : 'public-link') as FormRecord['source'],
      data: dataMap,
      verificationCode: typeof d.verificationCode === 'string' ? d.verificationCode : undefined,
      certificateStatus: (['Sent', 'Pending', 'Queued', 'Failed', 'Not Enabled'].includes(
        String(d.certificateStatus)
      )
        ? d.certificateStatus
        : 'Not Enabled') as FormRecord['certificateStatus'],
      certificateId: typeof d.certificateId === 'string' ? d.certificateId : undefined,
      payment,
    };
    const wsId = wsIdByFormId.get(formId)!;
    const list = recordsByWs.get(wsId) || [];
    list.push(rec);
    recordsByWs.set(wsId, list);
    totalRecords += 1;
  }

  const sources: StudentPortalWorkspaceSource[] = Array.from(
    new Set([...formsByWs.keys(), ...recordsByWs.keys()])
  ).map((wsId) => {
    const b = brandingByWs.get(wsId);
    const wsSettings: DeptSettings = {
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

  return { sources, allForms, totalRecords };
}

/**
 * Full cross-department Student Portal Cloud Indexer: reads ALL live Firestore forms & submissions
 * across every department AND merges any extra local workspaces, then writes privacy-safe
 * `/publicForms/stuidx_<hash>` docs for every student (skipping unchanged docs to protect quota).
 */
export async function syncAllFirestoreSubmissionsToStudentIndex(
  ownerId: string,
  extraSources: StudentPortalWorkspaceSource[] = []
): Promise<StudentPortalIndexSyncStats> {
  if (!isFirestoreConfigured || !db || !auth?.currentUser || isFirestoreQuotaPaused()) {
    return { totalRecords: 0, totalKeys: 0, written: 0, skipped: 0, failed: 0 };
  }
  try {
    const { sources: cloudSources, allForms } = await fetchAllAuthenticatedFormsAndRecordsFromFirestore();
    const mergedSources: StudentPortalWorkspaceSource[] = [...cloudSources, ...extraSources];
    const authoritativeLiveFormIds = new Set<string>(allForms.map((f) => f.id));
    for (const src of extraSources) {
      for (const f of src.forms) {
        if (f?.id) authoritativeLiveFormIds.add(f.id);
      }
    }
    return await syncSourcesToStudentIndexInFirestore({
      sources: mergedSources,
      ownerId,
      authoritativeLiveFormIds,
    });
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      tripFirestoreQuotaGuard(err);
    }
    return {
      totalRecords: 0,
      totalKeys: 0,
      written: 0,
      skipped: 0,
      failed: 1,
      lastError: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Direct authenticated cross-department Firestore lookup (when signed into Firebase).
 * Searches live /submissions and /publicForms across ALL departments so even older
 * records not yet indexed into stuidx_ are found immediately and auto-backfilled.
 */
async function fetchStudentPortalRecordsViaAuthenticatedFirestore(
  rawQuery: string,
  origin?: string
): Promise<StudentPortalRegistrationItem[]> {
  if (!isFirestoreConfigured || !db || !auth?.currentUser) return [];
  try {
    const { sources, allForms } = await fetchAllAuthenticatedFormsAndRecordsFromFirestore();
    const matches = findStudentRegistrations({
      query: rawQuery,
      sources,
      origin,
    });

    // Non-blocking auto-backfill so logged-out student phones find these exact records next time too!
    if (matches.length > 0 && auth.currentUser) {
      const uid = auth.currentUser.uid;
      const byWs = new Map<
        string,
        { records: FormRecord[]; forms: DeptForm[]; settings: DeptSettings; label: string }
      >();
      for (const m of matches) {
        const entry = byWs.get(m.workspaceId) || {
          records: [],
          forms: allForms,
          settings: m.settings,
          label: m.portalLabel,
        };
        entry.records.push(m.record);
        byWs.set(m.workspaceId, entry);
      }
      for (const [wsId, bundle] of byWs.entries()) {
        void syncStudentPortalIndexToFirestore({
          records: bundle.records,
          forms: bundle.forms,
          settings: bundle.settings,
          workspaceId: wsId,
          portalLabel: bundle.label,
          ownerId: uid,
        }).catch(() => {});
      }
    }

    return matches;
  } catch (err) {
    console.warn(
      'Authenticated Student Portal Firestore lookup warning:',
      err instanceof Error ? err.message : String(err)
    );
    return [];
  }
}

/**
 * Publicly fetches a single student's privacy-safe registrations from Firestore cloud
 * by exact Email, Registration No, Phone, or Verification Code (works on any student phone without login),
 * and when signed in also checks live cross-department submissions as an instant fallback.
 */
export async function fetchStudentPortalRecordsFromFirestore(
  rawQuery: string,
  origin?: string
): Promise<StudentPortalRegistrationItem[]> {
  if (!isFirestoreConfigured || !db) return [];
  const firestoreDb = db;
  const docIds = await computeStudentLookupDocIds(rawQuery);
  if (docIds.length === 0) return [];

  const localDeletedSet = loadPermanentDeletedFormIds();

  const fromPublicIndex = async (): Promise<StudentPortalRegistrationItem[]> => {
    try {
      const snaps = await Promise.all(
        docIds.map((docId) => getDoc(doc(firestoreDb, 'publicForms', docId)).catch(() => null))
      );
      const parsedMap = new Map<string, StudentPortalCloudEntry>();
      for (const snap of snaps) {
        if (!snap || !snap.exists()) continue;
        const d = snap.data();
        if (d?.category !== '__student_index__') continue;
        const branding = (d.branding && typeof d.branding === 'object' ? d.branding : {}) as {
          entriesJson?: string;
        };
        if (!branding.entriesJson) continue;
        try {
          const parsed = JSON.parse(branding.entriesJson) as StudentPortalCloudEntry[];
          if (Array.isArray(parsed)) {
            for (const entry of parsed) {
              if (!entry?.formId || !entry?.recordId) continue;
              const safeFid = sanitizeFirestoreId(entry.formId, 'form');
              if (localDeletedSet.has(entry.formId) || localDeletedSet.has(safeFid)) continue;
              parsedMap.set(`${entry.formId}:${entry.recordId}`, entry);
            }
          }
        } catch {
          // Ignore malformed JSON
        }
      }
      const parsedEntries = Array.from(parsedMap.values());
      if (parsedEntries.length === 0) return [];

      // Verify each referenced form is STILL LIVE in Firestore (not deleted or tombstoned!)
      // Deleted forms are strictly excluded from Student Portal even if a stale stuidx_* entry remains.
      const uniqueFormIds = Array.from(new Set(parsedEntries.map((e) => e.formId).filter(Boolean)));
      const formLookup = new Map<
        string,
        { status: 'live'; form: DeptForm; branding: PublicBrandingSnapshot } | { status: 'deleted' } | { status: 'error' }
      >();
      await Promise.all(
        uniqueFormIds.map(async (fId) => {
          try {
            const res = await fetchPublicFormFromFirestore(fId, { retries: 0 });
            if (res) {
              formLookup.set(fId, { status: 'live', form: res.form, branding: res.branding });
            } else {
              formLookup.set(fId, { status: 'deleted' });
            }
          } catch {
            formLookup.set(fId, { status: 'error' });
          }
        })
      );

      const liveEntries: StudentPortalRegistrationItem[] = [];
      for (const entry of parsedEntries) {
        const check = formLookup.get(entry.formId);
        // Strictly hide any registration belonging to a deleted/tombstoned form
        if (check?.status === 'deleted') {
          continue;
        }
        liveEntries.push(
          hydratePortalItemFromCloudEntry({
            entry,
            liveForm: check?.status === 'live' ? check.form : null,
            liveBranding: check?.status === 'live' ? check.branding : null,
            origin,
          })
        );
      }
      return liveEntries;
    } catch {
      return [];
    }
  };

  const [indexedItems, authItems] = await Promise.all([
    fromPublicIndex(),
    auth?.currentUser
      ? fetchStudentPortalRecordsViaAuthenticatedFirestore(rawQuery, origin)
      : Promise.resolve([]),
  ]);

  if (authItems.length === 0) return indexedItems;
  if (indexedItems.length === 0) return authItems;

  const byKey = new Map<string, StudentPortalRegistrationItem>();
  for (const item of indexedItems) {
    byKey.set(`${item.formId}:${item.recordId}`, item);
  }
  for (const item of authItems) {
    byKey.set(`${item.formId}:${item.recordId}`, item);
  }
  return Array.from(byKey.values());
}

/**
 * Privacy-safe Type 1 Registered Student Certificate lookup via Firestore cloud index.
 * Scopes strictly to `form.id` (plus optional `registeredSourceFormId`), enforces CNIC blocking,
 * strips sensitive fields, and evaluates the form's configured Eligibility Gate.
 */
export async function lookupRegisteredCertificateParticipantInFirestore(params: {
  form: DeptForm;
  query: string;
  refPrefix?: string;
  origin?: string;
}): Promise<
  | {
      matched: true;
      record: FormRecord;
      eligibility: CertificateEligibilityResult;
    }
  | {
      matched: false;
      blocked?: boolean;
      reason: string;
    }
> {
  const allowedFormIds = new Set<string>([params.form.id]);
  const linkedSourceId = params.form.certificateConfig?.registeredSourceFormId?.trim();
  if (linkedSourceId) {
    allowedFormIds.add(linkedSourceId);
  }

  const portalItems = await fetchStudentPortalRecordsFromFirestore(params.query, params.origin);
  const scopedRecords = portalItems
    .filter((item) => allowedFormIds.has(item.formId))
    .map((item) => item.record);

  const lookup = findRegisteredParticipantForCertificateClaim({
    query: params.query,
    records: scopedRecords,
    form: params.form,
    refPrefix: params.refPrefix,
  });

  if (!lookup.matched) {
    return {
      matched: false,
      blocked: lookup.blocked,
      reason: lookup.reason,
    };
  }

  return {
    matched: true,
    record: sanitizeRecordForPublicCertificateClaim(lookup.record),
    eligibility: evaluateCertificateEligibility(lookup.record, params.form),
  };
}







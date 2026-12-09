/**
 * Pure Form Deletion State, Durable Tombstone Guard, and Confirmation Summary Helpers.
 * Guarantees deleted forms and their associated records stay permanently deleted across
 * devices, browsers, tabs, and accounts without resurrection during cloud/server sync.
 */

import type { DeptForm, FormRecord } from '../types';

export interface FormDeletionStateResult {
  nextForms: DeptForm[];
  nextRecords: FormRecord[];
  nextSelectedFormId: string;
  deletedForm: DeptForm | null;
  deletedRecordIds: string[];
}

export interface FormDeletionSummary {
  title: string;
  description: string;
  details: string[];
}

export const DEFAULT_FORM_DELETE_TOMBSTONE_MS = 60_000;
const PERMANENT_DELETED_FORMS_KEY = 'deptos_permanently_deleted_forms_v1';
const MAX_PERSISTED_TOMBSTONES = 1000;

/**
 * Reads durable permanently deleted form IDs from browser storage so reloads
 * and cross-tab syncs can never resurrect a deleted form from stale caches.
 */
export function loadPermanentDeletedFormIds(): Set<string> {
  const result = new Set<string>();
  try {
    if (typeof window === 'undefined' || !window.localStorage) return result;
    const raw = window.localStorage.getItem(PERMANENT_DELETED_FORMS_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim()) {
          result.add(item.trim());
        }
      }
    }
  } catch {
    // Ignore storage read issues
  }
  return result;
}

/**
 * Records one or more permanently deleted form IDs into durable local tombstone storage.
 */
export function recordPermanentDeletedFormIds(formIds: Iterable<string>): Set<string> {
  const existing = loadPermanentDeletedFormIds();
  let changed = false;
  for (const rawId of formIds) {
    const clean = String(rawId || '').trim();
    if (clean && !existing.has(clean)) {
      existing.add(clean);
      changed = true;
    }
  }
  if (changed) {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const trimmed = Array.from(existing).slice(-MAX_PERSISTED_TOMBSTONES);
        window.localStorage.setItem(PERMANENT_DELETED_FORMS_KEY, JSON.stringify(trimmed));
      }
    } catch {
      // Ignore storage write issues
    }
  }
  return existing;
}

/**
 * Checks whether a form ID is permanently deleted in durable tombstones OR in-flight deletion map.
 */
export function isFormPermanentlyDeleted(
  formId: string,
  permanentTombstones: ReadonlySet<string>,
  recentlyDeletedMap?: ReadonlyMap<string, number>,
  nowMs: number = Date.now()
): boolean {
  const clean = String(formId || '').trim();
  if (!clean) return false;
  if (permanentTombstones.has(clean)) return true;
  if (recentlyDeletedMap && isFormRecentlyDeleted(clean, recentlyDeletedMap, nowMs)) return true;
  return false;
}

const LOCAL_EDIT_GRACE_MS = 12_000;

/**
 * Reconciles local workspace forms against the authoritative remote Firestore list and
 * permanent tombstones:
 *  - Drops any form that is in `permanentDeletedFormIds` or `recentlyDeletedMap`.
 *  - Drops any form that was previously synced to Firestore (`previouslyKnownRemoteFormIds`)
 *    and is no longer present in `remoteForms` (deleted from another device/browser),
 *    even when `remoteForms` is empty.
 *  - Preserves very recent local edits within the echo grace window.
 *  - Merges updated/new remote forms cleanly and returns `nextKnownRemoteFormIds` & `changed`.
 */
export function reconcileRemoteFormsWithDeletions(params: {
  localForms: ReadonlyArray<DeptForm>;
  remoteForms: ReadonlyArray<DeptForm>;
  previouslyKnownRemoteFormIds: ReadonlySet<string>;
  permanentDeletedFormIds: ReadonlySet<string>;
  recentlyDeletedMap: ReadonlyMap<string, number>;
  lastLocalFormEditMap: ReadonlyMap<string, number>;
  workspaceId: string;
  mergeExisting?: (existing: DeptForm | undefined, remote: DeptForm, workspaceId: string) => DeptForm;
  now?: number;
}): {
  nextForms: DeptForm[];
  removedFormIds: string[];
  nextKnownRemoteFormIds: Set<string>;
  changed: boolean;
} {
  const {
    localForms,
    remoteForms,
    previouslyKnownRemoteFormIds,
    permanentDeletedFormIds,
    recentlyDeletedMap,
    lastLocalFormEditMap,
    workspaceId,
    mergeExisting,
    now = Date.now(),
  } = params;

  const isDeleted = (id: string) =>
    isFormPermanentlyDeleted(id, permanentDeletedFormIds, recentlyDeletedMap, now);

  const remoteById = new Map<string, DeptForm>();
  const nextKnownRemoteFormIds = new Set<string>();
  for (const rf of remoteForms) {
    if (!rf?.id || isDeleted(rf.id)) continue;
    remoteById.set(rf.id, rf);
    nextKnownRemoteFormIds.add(rf.id);
  }

  const localById = new Map<string, DeptForm>();
  for (const lf of localForms) {
    if (lf?.id) localById.set(lf.id, lf);
  }

  const removedFormIds: string[] = [];
  const nextMap = new Map<string, DeptForm>();
  let changed = false;

  for (const lf of localForms) {
    if (!lf?.id) continue;
    if (isDeleted(lf.id)) {
      removedFormIds.push(lf.id);
      changed = true;
      continue;
    }
    if (previouslyKnownRemoteFormIds.has(lf.id) && !remoteById.has(lf.id)) {
      removedFormIds.push(lf.id);
      changed = true;
      continue;
    }
    nextMap.set(lf.id, lf);
  }

  for (const [id, rf] of remoteById.entries()) {
    const existing = localById.get(id);
    const lastEdit = lastLocalFormEditMap.get(id);
    if (existing && typeof lastEdit === 'number' && now - lastEdit < LOCAL_EDIT_GRACE_MS) {
      nextMap.set(id, existing);
      continue;
    }
    const merged = mergeExisting ? mergeExisting(existing, rf, workspaceId) : rf;
    if (!existing || JSON.stringify(existing) !== JSON.stringify(merged)) {
      changed = true;
    }
    nextMap.set(id, merged);
  }

  const nextForms = Array.from(nextMap.values());
  if (!changed && nextForms.length !== localForms.length) {
    changed = true;
  }

  return {
    nextForms,
    removedFormIds,
    nextKnownRemoteFormIds,
    changed,
  };
}

/**
 * Reconciles local records against remote Firestore submissions and deleted-form tombstones:
 *  - Drops any record whose parent form is permanently deleted.
 *  - Drops any record that was previously known on Firestore (`previouslyKnownRemoteRecordIds`)
 *    and is no longer present in `remoteRecords` (deleted on another device).
 *  - Preserves very recent local record edits within the echo grace window.
 */
export function reconcileRemoteRecordsWithDeletions(params: {
  localRecords: ReadonlyArray<FormRecord>;
  remoteRecords: ReadonlyArray<FormRecord>;
  previouslyKnownRemoteRecordIds: ReadonlySet<string>;
  permanentDeletedFormIds: ReadonlySet<string>;
  lastLocalRecordEditMap: ReadonlyMap<string, number>;
  now?: number;
}): {
  nextRecords: FormRecord[];
  nextKnownRemoteRecordIds: Set<string>;
  changed: boolean;
} {
  const {
    localRecords,
    remoteRecords,
    previouslyKnownRemoteRecordIds,
    permanentDeletedFormIds,
    lastLocalRecordEditMap,
    now = Date.now(),
  } = params;

  const remoteById = new Map<string, FormRecord>();
  const nextKnownRemoteRecordIds = new Set<string>();
  for (const rr of remoteRecords) {
    if (!rr?.id || permanentDeletedFormIds.has(rr.formId)) continue;
    remoteById.set(rr.id, rr);
    nextKnownRemoteRecordIds.add(rr.id);
  }

  const nextMap = new Map<string, FormRecord>();
  let changed = false;

  for (const lr of localRecords) {
    if (!lr?.id) continue;
    if (permanentDeletedFormIds.has(lr.formId)) {
      changed = true;
      continue;
    }
    if (previouslyKnownRemoteRecordIds.has(lr.id) && !remoteById.has(lr.id)) {
      changed = true;
      continue;
    }
    nextMap.set(lr.id, lr);
  }

  for (const [id, rr] of remoteById.entries()) {
    const existing = nextMap.get(id);
    const lastEdit = lastLocalRecordEditMap.get(id);
    if (existing && typeof lastEdit === 'number' && now - lastEdit < LOCAL_EDIT_GRACE_MS) {
      nextMap.set(id, existing);
      continue;
    }
    if (!existing || JSON.stringify(existing) !== JSON.stringify(rr)) {
      changed = true;
    }
    nextMap.set(id, rr);
  }

  const nextRecords = Array.from(nextMap.values());
  if (!changed && nextRecords.length !== localRecords.length) {
    changed = true;
  }

  return {
    nextRecords,
    nextKnownRemoteRecordIds,
    changed,
  };
}

/**
 * Removes a specific form and all submissions linked to it, then resolves the
 * next selected form cleanly (preferring the adjacent form in the list).
 */
export function applyFormDeletionState(
  forms: ReadonlyArray<DeptForm>,
  records: ReadonlyArray<FormRecord>,
  selectedFormId: string,
  formIdToDelete: string
): FormDeletionStateResult {
  const cleanId = String(formIdToDelete || '').trim();
  const targetIndex = forms.findIndex((f) => f.id === cleanId);
  if (targetIndex === -1) {
    // Even if form wasn't in `forms`, still scrub any orphaned records with this formId
    const deletedRecordIds: string[] = [];
    const nextRecords: FormRecord[] = [];
    for (const rec of records) {
      if (rec.formId === cleanId) {
        deletedRecordIds.push(rec.id);
      } else {
        nextRecords.push(rec);
      }
    }
    return {
      nextForms: [...forms],
      nextRecords,
      nextSelectedFormId: selectedFormId === cleanId ? (forms[0]?.id || '') : selectedFormId,
      deletedForm: null,
      deletedRecordIds,
    };
  }

  const deletedForm = forms[targetIndex];
  const nextForms = forms.filter((f) => f.id !== cleanId);
  const deletedRecordIds: string[] = [];
  const nextRecords: FormRecord[] = [];
  for (const rec of records) {
    if (rec.formId === cleanId) {
      deletedRecordIds.push(rec.id);
    } else {
      nextRecords.push(rec);
    }
  }

  let nextSelectedFormId = selectedFormId;
  if (selectedFormId === cleanId) {
    const fallbackForm = nextForms[targetIndex] || nextForms[targetIndex - 1] || nextForms[0];
    nextSelectedFormId = fallbackForm ? fallbackForm.id : '';
  }

  return {
    nextForms,
    nextRecords,
    nextSelectedFormId,
    deletedForm,
    deletedRecordIds,
  };
}

/**
 * Checks whether a form ID was recently deleted locally so live Firestore
 * listeners never resurrect a deleted form while remote deleteDoc is in flight.
 */
export function isFormRecentlyDeleted(
  formId: string,
  recentlyDeletedMap: ReadonlyMap<string, number>,
  nowMs: number = Date.now(),
  tombstoneWindowMs: number = DEFAULT_FORM_DELETE_TOMBSTONE_MS
): boolean {
  const deletedAt = recentlyDeletedMap.get(formId);
  if (typeof deletedAt !== 'number') return false;
  return nowMs - deletedAt < tombstoneWindowMs;
}

/**
 * Prunes expired tombstone entries so the deleted-ID guard map stays tiny.
 */
export function pruneExpiredFormTombstones(
  recentlyDeletedMap: Map<string, number>,
  nowMs: number = Date.now(),
  tombstoneWindowMs: number = DEFAULT_FORM_DELETE_TOMBSTONE_MS
): void {
  for (const [id, deletedAt] of recentlyDeletedMap.entries()) {
    if (nowMs - deletedAt >= tombstoneWindowMs) {
      recentlyDeletedMap.delete(id);
    }
  }
}

/**
 * Builds clear, specific copy for the Delete Form confirmation dialog.
 */
export function buildFormDeletionSummary(
  form: Pick<DeptForm, 'title' | 'category' | 'status' | 'certificateConfig'> | null | undefined,
  recordCount: number
): FormDeletionSummary {
  const safeTitle = form?.title?.trim() || 'Untitled Form';
  const safeCount = Math.max(0, Math.floor(recordCount || 0));
  const details: string[] = [
    `Form: ${safeTitle} (${form?.category || 'General'} · ${form?.status || 'Active'})`,
    safeCount > 0
      ? `Linked submissions: ${safeCount} participant record${safeCount === 1 ? '' : 's'} will be permanently deleted`
      : 'Linked submissions: 0 participant records',
    'Public share link, QR passes & student portal index: Permanently removed across all devices and accounts',
  ];
  if (form?.certificateConfig?.templateDataUrl || form?.certificateConfig?.enabled) {
    details.push('Certificate setup: Attached template and layout for this form will be removed');
  }

  return {
    title: 'Delete Form Permanently?',
    description: `Are you sure you want to delete "${safeTitle}"? This action cannot be undone.`,
    details,
  };
}

/**
 * Pure Form Deletion State, Tombstone Guard, and Confirmation Summary Helpers.
 * Keeps form removal deterministic, prevents cloud echo resurrection, and enables fast node:test coverage.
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
    return {
      nextForms: [...forms],
      nextRecords: [...records],
      nextSelectedFormId: selectedFormId,
      deletedForm: null,
      deletedRecordIds: [],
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
    'Public share link & QR code: Revoked immediately across server and cloud',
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

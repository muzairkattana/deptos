import type { DeptForm } from '../types';

const SELECTED_FORM_KEY_PREFIX = 'deptos_selected_form_v1_';

function getSelectedFormStorageKey(workspaceId?: string): string {
  const clean = String(workspaceId || 'primary')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${SELECTED_FORM_KEY_PREFIX}${clean || 'primary'}`;
}

export function readPersistedSelectedFormId(workspaceId?: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return (window.localStorage.getItem(getSelectedFormStorageKey(workspaceId)) || '').trim();
  } catch {
    return '';
  }
}

export function savePersistedSelectedFormId(workspaceId: string | undefined, formId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const key = getSelectedFormStorageKey(workspaceId);
    const clean = String(formId || '').trim();
    if (!clean) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, clean);
    }
  } catch {
    // Non-blocking storage quota fallback
  }
}

/**
 * Pure reconciliation of the global active form across all views (Dashboard, Forms, Records,
 * Attendance, Bulk Email, Query Inbox, Contacts Broadcast).
 * Priority:
 *   1. Explicitly requested/current form ID if it still exists in `forms`.
 *   2. Persisted workspace form ID if it exists in `forms`.
 *   3. First Active form in `forms`, otherwise `forms[0]`, otherwise `''`.
 */
export function resolveGlobalSelectedFormId(params: {
  forms: ReadonlyArray<Pick<DeptForm, 'id' | 'status'>>;
  currentSelectedFormId?: string | null;
  persistedFormId?: string | null;
}): string {
  const { forms, currentSelectedFormId, persistedFormId } = params;
  if (forms.length === 0) return '';

  const current = String(currentSelectedFormId || '').trim();
  if (current && forms.some((f) => f.id === current)) {
    return current;
  }

  const persisted = String(persistedFormId || '').trim();
  if (persisted && forms.some((f) => f.id === persisted)) {
    return persisted;
  }

  const firstActive = forms.find((f) => f.status === 'Active');
  return firstActive?.id || forms[0].id;
}

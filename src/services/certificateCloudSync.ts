import type { CertificateConfig, DeptForm } from '../types';
import { isFirestoreConfigured } from '../firebase';
import type { PublicBrandingSnapshot } from '../utils/formSync';
import {
  bindCertificateConfigToForm,
  isCertificateOwnedByForm,
  markCertificateRemovedForForm,
} from '../utils/certificatePersistence';
import { publishPublicFormToFirestore } from './firestoreSync';
import { buildPortalAuthHeaders } from '../utils/clientAuthHeaders';
import { resilientFetch } from '../utils/networkResilience';

export interface OnlineCertificateSaveResult {
  ok: boolean;
  serverSaved: boolean;
  cloudSaved: boolean;
  savedAt: string;
  error?: string;
}

function buildAuthHeaders(bearerToken?: string): Record<string, string> {
  return buildPortalAuthHeaders(
    { 'Content-Type': 'application/json' },
    { explicitToken: bearerToken, excludeStaff: true }
  );
}

/**
 * Immediately saves an uploaded certificate template online for ONE specific form:
 * 1. Dedicated disk-backed online server store (`/api/certificates/:workspaceId/:formId`)
 * 2. Live cloud database (`publicForms/{formId}`) when authenticated
 *
 * Strictly bound to `form.id` so it is never shared with or shown on other forms.
 */
export async function saveFormCertificateOnline(params: {
  workspaceId: string;
  form: DeptForm;
  certificateConfig: CertificateConfig;
  branding: PublicBrandingSnapshot;
  ownerId?: string;
  bearerToken?: string;
}): Promise<OnlineCertificateSaveResult> {
  const workspaceId = String(params.workspaceId || '').trim();
  const formId = String(params.form.id || '').trim();
  const savedAt = new Date().toISOString();
  const boundConfig: CertificateConfig = {
    ...bindCertificateConfigToForm(params.certificateConfig, formId),
    savedOnlineAt: savedAt,
    removedAt: undefined,
  };

  let serverSaved = false;
  let cloudSaved = false;
  let lastError: string | undefined;

  if (workspaceId && formId && isCertificateOwnedByForm(boundConfig, formId)) {
    try {
      const res = await resilientFetch(
        `/api/certificates/${encodeURIComponent(workspaceId)}/${encodeURIComponent(formId)}`,
        {
          method: 'PUT',
          headers: buildAuthHeaders(params.bearerToken),
          body: JSON.stringify({ certificateConfig: boundConfig }),
        },
        { timeoutMs: 18_000, retryUnsafe: true, retries: 1 }
      );
      if (res.ok) {
        serverSaved = true;
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        lastError = data.error || 'Could not save certificate to server.';
      }
    } catch {
      lastError = 'Network unavailable while saving certificate online.';
    }

    // Mirror form entry into shared public form store as well
    try {
      await resilientFetch(
        `/api/public-forms/${encodeURIComponent(formId)}`,
        {
          method: 'PUT',
          headers: buildAuthHeaders(params.bearerToken),
          body: JSON.stringify({
            workspaceId,
            form: { ...params.form, certificateConfig: boundConfig },
            branding: params.branding,
          }),
        },
        { timeoutMs: 15_000, retryUnsafe: true, retries: 1 }
      );
    } catch {
      // Non-blocking mirror
    }
  }

  if (isFirestoreConfigured && params.ownerId && params.form.title.trim()) {
    try {
      await publishPublicFormToFirestore(
        { ...params.form, certificateConfig: boundConfig },
        params.branding,
        workspaceId,
        params.ownerId
      );
      cloudSaved = true;
    } catch (err) {
      if (!serverSaved) {
        lastError = err instanceof Error ? err.message : 'Cloud save failed.';
      }
    }
  }

  return {
    ok: serverSaved || cloudSaved,
    serverSaved,
    cloudSaved,
    savedAt,
    error: serverSaved || cloudSaved ? undefined : lastError,
  };
}

/**
 * Explicitly deletes a form's online certificate when the user clicks "Remove"
 * or deletes the form, ensuring other forms remain completely untouched.
 */
export async function removeFormCertificateOnline(params: {
  workspaceId: string;
  form: DeptForm;
  certificateConfig: CertificateConfig;
  branding: PublicBrandingSnapshot;
  ownerId?: string;
  bearerToken?: string;
}): Promise<{ ok: boolean }> {
  const workspaceId = String(params.workspaceId || '').trim();
  const formId = String(params.form.id || '').trim();
  const removedConfig = markCertificateRemovedForForm(params.certificateConfig, formId);

  let ok = false;

  if (workspaceId && formId) {
    try {
      const res = await resilientFetch(
        `/api/certificates/${encodeURIComponent(workspaceId)}/${encodeURIComponent(formId)}`,
        {
          method: 'DELETE',
          headers: buildAuthHeaders(params.bearerToken),
        },
        { timeoutMs: 12_000, retryUnsafe: true, retries: 1 }
      );
      if (res.ok) ok = true;
    } catch {
      // ignore transient offline error
    }

    try {
      await resilientFetch(
        `/api/public-forms/${encodeURIComponent(formId)}`,
        {
          method: 'PUT',
          headers: buildAuthHeaders(params.bearerToken),
          body: JSON.stringify({
            workspaceId,
            form: { ...params.form, certificateConfig: removedConfig },
            branding: params.branding,
          }),
        },
        { timeoutMs: 12_000, retryUnsafe: true, retries: 1 }
      );
    } catch {
      // non-blocking
    }
  }

  if (isFirestoreConfigured && params.ownerId && params.form.title.trim()) {
    try {
      await publishPublicFormToFirestore(
        { ...params.form, certificateConfig: removedConfig },
        params.branding,
        workspaceId,
        params.ownerId
      );
      ok = true;
    } catch {
      // non-blocking
    }
  }

  return { ok };
}

/**
 * Fetches a single form's persisted online certificate from the server store.
 * Returns null if none exists or if ownership does not match `formId`.
 */
export async function fetchFormCertificateOnline(
  workspaceId: string,
  formId: string
): Promise<CertificateConfig | null> {
  const ws = String(workspaceId || '').trim();
  const fid = String(formId || '').trim();
  if (!ws || !fid) return null;
  try {
    const res = await resilientFetch(
      `/api/certificates/${encodeURIComponent(ws)}/${encodeURIComponent(fid)}`,
      {
        headers: buildPortalAuthHeaders(),
      },
      { timeoutMs: 10_000, retries: 2 }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      found?: boolean;
      certificateConfig?: CertificateConfig;
    };
    if (!data.ok || !data.found || !data.certificateConfig) return null;
    if (!isCertificateOwnedByForm(data.certificateConfig, fid)) return null;
    return bindCertificateConfigToForm(data.certificateConfig, fid);
  } catch {
    return null;
  }
}

import type { CertificateConfig, DeptForm } from '../types';

/**
 * Safe maximum character count for a certificate template data URL inside a
 * Firestore `publicForms/{formId}` document (hard limit 1,048,576 bytes).
 * Leaves ~420 KB headroom for fields, branding, and metadata.
 */
export const MAX_FIRESTORE_CERT_DATA_URL_CHARS = 580_000;

/** Target character ceiling used when adaptively compressing an uploaded certificate */
export const TARGET_CLOUD_CERT_DATA_URL_CHARS = 520_000;

/** Safe total JSON payload budget for a single Firestore form document */
export const MAX_FIRESTORE_FORM_DOC_BYTES = 930_000;

/**
 * Strictly checks whether a CertificateConfig has an uploaded template that
 * belongs exclusively to `expectedFormId` (if provided).
 * Prevents a certificate uploaded for Form A from ever rendering on Form B.
 */
export function isCertificateOwnedByForm(
  config: Pick<CertificateConfig, 'templateDataUrl' | 'ownerFormId'> | null | undefined,
  expectedFormId?: string
): boolean {
  if (!config || typeof config.templateDataUrl !== 'string') return false;
  if (config.templateDataUrl.trim().length === 0) return false;
  if (
    expectedFormId &&
    typeof config.ownerFormId === 'string' &&
    config.ownerFormId.trim().length > 0 &&
    config.ownerFormId.trim() !== expectedFormId.trim()
  ) {
    return false;
  }
  return true;
}

/**
 * Stamps `ownerFormId` onto a CertificateConfig so it is cryptographically/structurally
 * locked to its form. Clears `removedAt` when an active template is attached.
 */
export function bindCertificateConfigToForm(
  config: CertificateConfig,
  formId: string
): CertificateConfig {
  const cleanFormId = String(formId || '').trim();
  const hasTemplate =
    typeof config.templateDataUrl === 'string' && config.templateDataUrl.trim().length > 0;
  return {
    ...config,
    ownerFormId: cleanFormId || config.ownerFormId,
    ...(hasTemplate ? { removedAt: undefined } : {}),
  };
}

/**
 * Marks a form's certificate config as explicitly removed by the user so cloud
 * sync honors the intentional deletion instead of re-hydrating an older copy.
 */
export function markCertificateRemovedForForm(
  config: CertificateConfig,
  formId: string,
  removedAt = new Date().toISOString()
): CertificateConfig {
  return {
    ...config,
    ownerFormId: String(formId || '').trim() || config.ownerFormId,
    enabled: false,
    autoSendOnSubmit: false,
    templateDataUrl: '',
    templateFileName: undefined,
    templateWidth: undefined,
    templateHeight: undefined,
    uploadedAt: undefined,
    savedOnlineAt: undefined,
    detectedNameSlot: undefined,
    removedAt,
  };
}

function parseIsoMs(value?: string): number {
  if (!value || typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Computes the safe remaining character budget for `certificateConfig.templateDataUrl`
 * inside a Firestore document after accounting for all other document fields.
 */
export function computeCertificateCloudBudget(baseDocBytes: number): number {
  const remaining = MAX_FIRESTORE_FORM_DOC_BYTES - Math.max(0, baseDocBytes);
  if (remaining <= 0) return 0;
  return Math.min(MAX_FIRESTORE_CERT_DATA_URL_CHARS, remaining);
}

/**
 * Prepares a form's `certificateConfig` for Firestore persistence:
 * - Binds `ownerFormId` strictly to `formId`
 * - Rejects any foreign certificate whose `ownerFormId` belongs to another form
 * - Preserves `templateDataUrl` up to `maxDataUrlChars` (default 580,000 chars)
 * - Strips undefined properties cleanly for Firestore `setDoc`/`updateDoc`
 */
export function sanitizeCertificateConfigForCloud(
  cfg: DeptForm['certificateConfig'],
  formId: string,
  maxDataUrlChars = MAX_FIRESTORE_CERT_DATA_URL_CHARS
): Record<string, unknown> | undefined {
  if (!cfg || typeof cfg !== 'object') return undefined;
  const cleanFormId = String(formId || '').trim();

  // Never persist another form's certificate under this formId
  if (
    cleanFormId &&
    typeof cfg.ownerFormId === 'string' &&
    cfg.ownerFormId.trim() &&
    cfg.ownerFormId.trim() !== cleanFormId
  ) {
    return undefined;
  }

  const clone: Record<string, unknown> = {
    ...cfg,
    ...(cleanFormId ? { ownerFormId: cleanFormId } : {}),
  };

  if (typeof clone.templateDataUrl === 'string') {
    if (clone.templateDataUrl.length > maxDataUrlChars) {
      delete clone.templateDataUrl;
    }
  }

  return JSON.parse(JSON.stringify(clone)) as Record<string, unknown>;
}

/**
 * Safely merges a remote cloud `DeptForm` snapshot with the current local `DeptForm`
 * WITHOUT ever accidentally wiping a form's uploaded certificate template!
 *
 * Rules:
 * 1. Foreign certificates (`ownerFormId !== existing.id`) from remote are rejected.
 * 2. If remote has a valid uploaded certificate for this form:
 *    - If local was explicitly removed AFTER remote's `uploadedAt`, keep local removal.
 *    - If local has a strictly newer `uploadedAt` than remote, keep local certificate.
 *    - Otherwise adopt remote certificate (so cross-device / fresh reload works seamlessly).
 * 3. If remote does NOT have `templateDataUrl`:
 *    - If remote has an explicit `removedAt` strictly newer than local `uploadedAt`, honor removal.
 *    - Otherwise PRESERVE `existing.certificateConfig` (prevents stripped/stale snapshots from erasing uploads!).
 */
export function mergeRemoteFormPreservingCertificate(
  existing: DeptForm,
  remote: DeptForm,
  fallbackWorkspaceId: string
): DeptForm {
  const formId = existing.id;
  const localCert =
    existing.certificateConfig && isCertificateOwnedByForm(existing.certificateConfig, formId)
      ? existing.certificateConfig
      : undefined;
  const localRemovedMs = parseIsoMs(existing.certificateConfig?.removedAt);
  const localUploadedMs = parseIsoMs(localCert?.uploadedAt);

  const remoteRawCert = remote.certificateConfig;
  const remoteIsForeign =
    Boolean(remoteRawCert?.ownerFormId) &&
    remoteRawCert!.ownerFormId!.trim() !== formId;
  const remoteCert =
    !remoteIsForeign && remoteRawCert && isCertificateOwnedByForm(remoteRawCert, formId)
      ? remoteRawCert
      : undefined;
  const remoteRemovedMs = !remoteIsForeign ? parseIsoMs(remoteRawCert?.removedAt) : 0;
  const remoteUploadedMs = parseIsoMs(remoteCert?.uploadedAt);

  let mergedCertificateConfig: CertificateConfig | undefined;

  if (remoteCert) {
    if (localRemovedMs > 0 && localRemovedMs >= remoteUploadedMs) {
      mergedCertificateConfig = existing.certificateConfig;
    } else if (localCert && localUploadedMs > remoteUploadedMs && remoteUploadedMs > 0) {
      mergedCertificateConfig = localCert;
    } else {
      mergedCertificateConfig = bindCertificateConfigToForm(remoteCert, formId);
    }
  } else if (localCert) {
    if (remoteRemovedMs > 0 && remoteRemovedMs >= localUploadedMs) {
      mergedCertificateConfig = remoteRawCert;
    } else {
      // Preserve local uploaded certificate! Never let a missing/stripped remote template erase it.
      mergedCertificateConfig = bindCertificateConfigToForm(localCert, formId);
    }
  } else if (!remoteIsForeign && remoteRawCert) {
    mergedCertificateConfig = remoteRawCert;
  } else {
    mergedCertificateConfig = existing.certificateConfig;
  }

  return {
    ...existing,
    ...remote,
    id: formId,
    workspaceId: remote.workspaceId || existing.workspaceId || fallbackWorkspaceId,
    createdAt: remote.createdAt || existing.createdAt,
    announcements:
      remote.announcements?.formal || remote.announcements?.friendly || remote.announcements?.urgent
        ? remote.announcements
        : existing.announcements,
    certificateConfig: mergedCertificateConfig,
  };
}

import type {
  DepartmentPortalAccount,
  DeptSettings,
  UniversityBrandingConfig,
  UniversityRegistryState,
} from '../types';
import {
  applyUniversityBrandingToDepartmentSettings,
  normalizeLegacyCentralPortalName,
  UNIVERSITY_LEVEL_WORKSPACE_ID,
} from './universityAdmin';

/**
 * Maximum data-URL character budget for a compressed department or university logo
 * so it ALWAYS fits comfortably inside:
 * - Firestore `workspaceConfig` docs
 * - Firestore `universityRegistry` master doc (even with dozens of departments)
 * - Firestore `publicForms` (public form links, staff snapshots, department access docs)
 * - Express server JSON snapshots
 */
export const CLOUD_LOGO_TARGET_MAX_CHARS = 110_000;
export const CLOUD_LOGO_HARD_LIMIT_CHARS = 220_000;

export function isCloudSyncableLogoUrl(
  value: unknown,
  maxChars: number = CLOUD_LOGO_HARD_LIMIT_CHARS
): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.length > maxChars) return false;
  return (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://')
  );
}

/**
 * Reconciles a logo or portal-name update made inside SettingsView (on either the University
 * Portal or a Department Portal) back into the University Registry so dropdowns, University
 * Administration cards, Firestore registry, department login access docs, and server snapshots
 * stay 100% synchronized across every device and account.
 */
export function reconcileLogoUpdateIntoRegistry(
  registry: UniversityRegistryState,
  activeWorkspaceId: string,
  patch: Partial<
    Pick<
      DeptSettings,
      | 'logoDataUrl'
      | 'universityLogoDataUrl'
      | 'departmentName'
      | 'universityName'
      | 'universityShortName'
      | 'tagline'
      | 'address'
    >
  >,
  nowIso: string = new Date().toISOString()
): {
  nextRegistry: UniversityRegistryState;
  changed: boolean;
  changedDeptId: string | null;
  universityBrandingChanged: boolean;
} {
  let changed = false;
  let changedDeptId: string | null = null;
  let universityBrandingChanged = false;
  let nextUniversityBranding = registry.universityBranding;
  let nextDepartments = registry.departments;
  const isUniversityWorkspace = activeWorkspaceId === UNIVERSITY_LEVEL_WORKSPACE_ID;

  // 1. University branding or University Portal name changed (e.g. from Settings)
  const nextUniBrandingDraft: UniversityBrandingConfig = { ...nextUniversityBranding };
  let uniDraftMutated = false;

  if (
    patch.universityLogoDataUrl !== undefined &&
    patch.universityLogoDataUrl !== nextUniBrandingDraft.universityLogoDataUrl
  ) {
    nextUniBrandingDraft.universityLogoDataUrl = patch.universityLogoDataUrl;
    uniDraftMutated = true;
  }
  if (
    patch.universityName !== undefined &&
    patch.universityName.trim() &&
    patch.universityName.trim() !== nextUniBrandingDraft.universityName
  ) {
    nextUniBrandingDraft.universityName = patch.universityName.trim();
    uniDraftMutated = true;
  }
  if (
    patch.universityShortName !== undefined &&
    patch.universityShortName.trim() !== (nextUniBrandingDraft.universityShortName || '')
  ) {
    nextUniBrandingDraft.universityShortName = patch.universityShortName.trim() || undefined;
    uniDraftMutated = true;
  }
  if (
    patch.tagline !== undefined &&
    patch.tagline.trim() !== (nextUniBrandingDraft.tagline || '')
  ) {
    nextUniBrandingDraft.tagline = patch.tagline.trim();
    uniDraftMutated = true;
  }
  if (
    patch.address !== undefined &&
    patch.address.trim() !== (nextUniBrandingDraft.address || '')
  ) {
    nextUniBrandingDraft.address = patch.address.trim();
    uniDraftMutated = true;
  }
  if (isUniversityWorkspace && patch.departmentName !== undefined && patch.departmentName.trim()) {
    const cleanPortalName = normalizeLegacyCentralPortalName(patch.departmentName.trim());
    if (cleanPortalName !== (nextUniBrandingDraft.portalName || '')) {
      nextUniBrandingDraft.portalName = cleanPortalName;
      uniDraftMutated = true;
    }
  }

  if (uniDraftMutated) {
    nextUniversityBranding = {
      ...nextUniBrandingDraft,
      updatedAt: nowIso,
    };
    changed = true;
    universityBrandingChanged = true;
  }

  // 2. Department logo (or department/portal name) changed inside a Department Portal workspace
  const isDepartmentWorkspace = !isUniversityWorkspace;
  if (isDepartmentWorkspace && (patch.logoDataUrl !== undefined || patch.departmentName !== undefined)) {
    const idx = registry.departments.findIndex((d) => d.workspaceId === activeWorkspaceId);
    if (idx >= 0) {
      const target = registry.departments[idx];
      const nextLogo =
        patch.logoDataUrl !== undefined ? patch.logoDataUrl : target.logoDataUrl || '';
      const nextName =
        patch.departmentName !== undefined && patch.departmentName.trim()
          ? patch.departmentName.trim()
          : target.departmentName;
      if (nextLogo !== (target.logoDataUrl || '') || nextName !== target.departmentName) {
        nextDepartments = registry.departments.map((d, i) =>
          i === idx
            ? {
                ...d,
                logoDataUrl: nextLogo,
                departmentName: nextName,
                updatedAt: nowIso,
              }
            : d
        );
        changed = true;
        changedDeptId = target.id;
      }
    }
  }

  if (!changed) {
    return {
      nextRegistry: registry,
      changed: false,
      changedDeptId: null,
      universityBrandingChanged: false,
    };
  }

  return {
    nextRegistry: {
      ...registry,
      universityBranding: nextUniversityBranding,
      departments: nextDepartments,
      updatedAt: nowIso,
    },
    changed: true,
    changedDeptId,
    universityBrandingChanged,
  };
}

function parseIsoMs(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Merges a local UniversityRegistryState with a remote (server or Firestore) snapshot
 * using per-entity `updatedAt` timestamps so a newer online department logo update
 * from another device or Department Portal is NEVER overwritten by a stale local cache.
 */
export function mergeUniversityRegistriesByTimestamp(
  localReg: UniversityRegistryState,
  remoteReg: Partial<UniversityRegistryState> | null | undefined
): UniversityRegistryState {
  if (!remoteReg) return localReg;

  const localBrandMs = parseIsoMs(localReg.universityBranding?.updatedAt);
  const remoteBrandMs = parseIsoMs(remoteReg.universityBranding?.updatedAt);
  const useRemoteBranding =
    Boolean(remoteReg.universityBranding) &&
    (remoteBrandMs > localBrandMs ||
      (remoteBrandMs === localBrandMs &&
        Boolean(remoteReg.universityBranding?.universityLogoDataUrl) &&
        !localReg.universityBranding?.universityLogoDataUrl));

  const mergedBranding: UniversityBrandingConfig = useRemoteBranding
    ? {
        ...localReg.universityBranding,
        ...remoteReg.universityBranding!,
        universityLogoDataUrl:
          remoteReg.universityBranding!.universityLogoDataUrl ||
          localReg.universityBranding.universityLogoDataUrl,
      }
    : localReg.universityBranding;

  const localById = new Map(localReg.departments.map((d) => [d.id, d]));
  const remoteList = Array.isArray(remoteReg.departments) ? remoteReg.departments : [];
  const mergedMap = new Map<string, DepartmentPortalAccount>();

  // Start with local departments (preserving credentials when remote omits hashes)
  for (const d of localReg.departments) {
    mergedMap.set(d.id, d);
  }

  for (const remoteDept of remoteList) {
    if (!remoteDept?.id) continue;
    const localDept = localById.get(remoteDept.id);
    if (!localDept) {
      mergedMap.set(remoteDept.id, {
        ...remoteDept,
        passwordHash: remoteDept.passwordHash || '',
        passwordSalt: remoteDept.passwordSalt || '',
        hasCredentials: Boolean(
          remoteDept.hasCredentials || (remoteDept.email?.trim() && remoteDept.passwordHash?.trim())
        ),
      });
      continue;
    }
    const localMs = parseIsoMs(localDept.updatedAt);
    const remoteMs = parseIsoMs(remoteDept.updatedAt);
    const resolvedHash = remoteDept.passwordHash || localDept.passwordHash || '';
    const resolvedSalt = remoteDept.passwordSalt || localDept.passwordSalt || '';
    const resolvedHasCreds = Boolean(
      remoteDept.hasCredentials ||
        localDept.hasCredentials ||
        ((remoteDept.email || localDept.email)?.trim() && resolvedHash.trim())
    );
    if (remoteMs > localMs) {
      mergedMap.set(remoteDept.id, {
        ...localDept,
        ...remoteDept,
        // Never wipe local password credentials if remote snapshot stripped them
        passwordHash: resolvedHash,
        passwordSalt: resolvedSalt,
        hasCredentials: resolvedHasCreds,
        // Preserve explicit logo from newer remote update (including empty string if deliberately cleared, unless remote omitted the key)
        logoDataUrl:
          remoteDept.logoDataUrl !== undefined
            ? remoteDept.logoDataUrl
            : localDept.logoDataUrl,
      });
    } else if (
      (remoteMs === localMs && remoteDept.logoDataUrl && !localDept.logoDataUrl) ||
      (!localDept.passwordHash && remoteDept.passwordHash) ||
      (!localDept.hasCredentials && resolvedHasCreds)
    ) {
      mergedMap.set(remoteDept.id, {
        ...localDept,
        passwordHash: resolvedHash,
        passwordSalt: resolvedSalt,
        hasCredentials: resolvedHasCreds,
        logoDataUrl:
          remoteMs === localMs && remoteDept.logoDataUrl && !localDept.logoDataUrl
            ? remoteDept.logoDataUrl
            : localDept.logoDataUrl,
      });
    }
  }

  const maxUpdatedMs = Math.max(
    parseIsoMs(localReg.updatedAt),
    parseIsoMs(remoteReg.updatedAt)
  );

  return {
    universityBranding: mergedBranding,
    departments: Array.from(mergedMap.values()),
    updatedAt: maxUpdatedMs > 0 ? new Date(maxUpdatedMs).toISOString() : localReg.updatedAt,
  };
}

/**
 * Safely merges remote `universityBranding` and optional remote `department` fields
 * (including `department.logoDataUrl`) into active `DeptSettings`, preserving device-local
 * security fields and avoiding unnecessary state churn when nothing changed.
 */
export function mergeRemoteBrandingIntoSettings(
  prevSettings: DeptSettings,
  remoteBranding?: UniversityBrandingConfig | null,
  remoteDepartment?: Partial<DepartmentPortalAccount> | null
): { nextSettings: DeptSettings; changed: boolean } {
  if (!remoteBranding && !remoteDepartment) {
    return { nextSettings: prevSettings, changed: false };
  }

  const effectiveUniBranding: UniversityBrandingConfig = remoteBranding || {
    universityName: prevSettings.universityName,
    universityShortName: prevSettings.universityShortName,
    tagline: prevSettings.tagline,
    address: prevSettings.address,
    universityLogoDataUrl: prevSettings.universityLogoDataUrl,
    accentColor: prevSettings.accentColor,
    lockBrandingForDepartments: Boolean(prevSettings.universityBrandingLocked),
    updatedAt: new Date().toISOString(),
  };

  // Avoid wiping a valid custom logo if a legacy remote payload has an empty string and did not explicitly clear it
  const safeRemoteDept =
    remoteDepartment &&
    (remoteDepartment.logoDataUrl === undefined || remoteDepartment.logoDataUrl === '') &&
    prevSettings.logoDataUrl &&
    prevSettings.logoDataUrl.startsWith('data:image/')
      ? { ...remoteDepartment, logoDataUrl: prevSettings.logoDataUrl }
      : remoteDepartment || undefined;

  const candidate = applyUniversityBrandingToDepartmentSettings(
    prevSettings,
    effectiveUniBranding,
    safeRemoteDept
  );

  const changed =
    candidate.universityName !== prevSettings.universityName ||
    candidate.universityShortName !== prevSettings.universityShortName ||
    candidate.departmentName !== prevSettings.departmentName ||
    candidate.tagline !== prevSettings.tagline ||
    candidate.address !== prevSettings.address ||
    candidate.refPrefix !== prevSettings.refPrefix ||
    candidate.hodName !== prevSettings.hodName ||
    candidate.adminName !== prevSettings.adminName ||
    candidate.accentColor !== prevSettings.accentColor ||
    candidate.universityLogoDataUrl !== prevSettings.universityLogoDataUrl ||
    candidate.logoDataUrl !== prevSettings.logoDataUrl ||
    candidate.universityBrandingLocked !== prevSettings.universityBrandingLocked;

  return {
    nextSettings: changed ? candidate : prevSettings,
    changed,
  };
}

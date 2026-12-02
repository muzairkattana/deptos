import React, { Suspense, lazy, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Award,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  FilePlus2,
  FileText,
  Fingerprint,
  Home,
  ImagePlus,
  Loader2,
  Lock,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  QrCode,
  Search,
  Settings,
  ShieldCheck,
  Upload,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react';
import {
  readStoredSidebarCollapsed,
  saveStoredSidebarCollapsed,
} from './utils/sidebarLayout';
import type {
  AppStateBackup,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  ExternalRecordFilter,
  FormRecord,
  RecordAttachment,
  RecordStatus,
  StaffAccount,
  StaffActiveDevice,
  StaffAuditActionType,
  StaffAuditLogEntry,
  StaffSession,
  TabId,
  ToastItem,
  WorkspacePersistedData,
  WorkspaceSession,
} from './types';
import {
  createDemoWorkspaceData,
  createEmptyWorkspaceData,
  DEFAULT_SETTINGS,
  isLegacySampleId,
  PRIMARY_WORKSPACE_ID,
  stripLegacySampleData,
} from './data/seedData';
import { OrgDB } from './services/orgDb';
import { BrandingProvider } from './context/BrandingContext';
import { useFirebase } from './context/FirebaseContext';
import { FIREBASE_PROJECT_ID, isFirestoreConfigured } from './firebase';
import firestoreRulesRaw from '../firestore.rules?raw';
import {
  authenticateStaffViaFirestore,
  checkStaffSessionStatusViaFirestore,
  clearStaffAuditEventsInFirestore,
  deleteAdminSubmissionsFromFirestore,
  deleteContactFromFirestore,
  deleteNoteFromFirestore,
  deletePublicFormFromFirestore,
  deleteStaffAccountFromFirestore,
  deleteStaffActionFromFirestore,
  deleteStaffDeviceDocsInFirestore,
  fetchPublicFormFromFirestore,
  fetchStaffPortalSnapshotFromFirestore,
  fetchVerificationPassFromFirestore,
  publishPublicFormToFirestore,
  revokeAllStaffDevicesInFirestore,
  revokeStaffDeviceInFirestore,
  saveAdminSubmissionToFirestore,
  saveContactToFirestore,
  saveNoteToFirestore,
  saveWorkspaceConfigToFirestore,
  subscribeToLiveContacts,
  subscribeToLiveNotes,
  subscribeToLivePublicForms,
  subscribeToLiveSubmissions,
  subscribeToWorkspaceConfig,
  submitPublicFormToFirestore,
  syncStaffAccountToFirestore,
  syncStaffPortalSnapshotToFirestore,
  syncUserProfileToFirestore,
  syncWorkspaceToFirestore,
  writeStaffActionToFirestore,
  writeStaffAuditEventToFirestore,
  writeStaffDeviceHeartbeatToFirestore,
} from './services/firestoreSync';
import {
  collectCurrentDeviceTelemetry,
  generateStaffSessionId,
  isSessionLocallyRevoked,
  markLocalAllSessionsRevokedForStaff,
  markLocalSessionRevoked,
  mergeActiveStaffDevices,
  readLocalActiveDevices,
  readLocalRevocationState,
  removeLocalActiveDevice,
  saveLocalActiveDevice,
} from './utils/deviceTelemetry';
import {
  buildContactFromRecord,
  getRecordVerificationCode,
  normalizePhoneForWhatsApp,
  parseBackupJson,
  resolveSwipeTab,
  TAB_ORDER,
  validateRecordInput,
} from './utils/deptLogic';
import { saveOrShareBlob } from './utils/mobileFileShare';
import { parseInternalShortFormPath } from './utils/linkShortener';
import { checkDuplicateSubmission, evaluateFormAvailability } from './utils/formLifecycle';
import {
  buildQuotaSummaryRows,
  computeQuotaCounts,
  evaluateQuotaForSubmission,
  getFieldQuotaOptionStatuses,
  hasAnyActiveQuota,
  normalizeFormQuotaConfig,
  resolveQuotaFieldIds,
} from './utils/formQuotas';
import {
  createDefaultCertificateConfig,
  downloadCertificatePdf,
  downloadCertificatePng,
  normalizeCertificateConfig,
} from './utils/certificateEngine';
import { dispatchParticipantCertificate } from './services/certificateDispatch';
import { readAndCompressImage } from './utils/imageUpload';
import {
  buildEntryVerificationPng,
  downloadEntryVerificationPdf,
  downloadEntryVerificationPng,
} from './services/exports';
import { extractPublicBranding, mergeIncomingRecords } from './utils/formSync';
import { HomeView } from './components/HomeView';
import type { FormsLaunchTab } from './components/FormsView';
import type { ToolSubTab } from './components/ToolsView';
import { PinLockOverlay } from './components/PinLockOverlay';
import { SignInGate } from './components/SignInGate';
import { OfflineIndicator } from './components/PWAInstallUI';
import { DynamicFormFieldInput } from './components/DynamicFormFieldInput';
import { StudioCreditBadge } from './components/StudioCreditBadge';
import { computeUniversityShortName } from './utils/brandingEngine';
import { isAppLockConfigured } from './utils/appLock';
import type { AttendanceMarkedEvent } from './components/AttendanceView';
import {
  applyRecordAttendance,
  getRecordAttendance,
} from './utils/attendanceEngine';
import {
  STAFF_ROLE_DEFINITIONS,
  authenticateStaffLocally,
  canRoleAccessTab,
  canStaffAccessForm,
  computeStaffAccessDocId,
  createStaffAuditLogEntry,
  formatSessionDuration,
  generateStaffPortalKey,
  getAllowedTabsForStaffRole,
  mergeAuditLogs,
  normalizeStaffUsername,
  sanitizeRecordForAttendanceRole,
} from './utils/staffRoles';

const loadFormsView = () => import('./components/FormsView').then((m) => ({ default: m.FormsView }));
const loadRecordsView = () => import('./components/RecordsView').then((m) => ({ default: m.RecordsView }));
const loadAttendanceView = () => import('./components/AttendanceView').then((m) => ({ default: m.AttendanceView }));
const loadToolsView = () => import('./components/ToolsView').then((m) => ({ default: m.ToolsView }));
const loadLogsView = () => import('./components/LogsView').then((m) => ({ default: m.LogsView }));
const loadSettingsView = () => import('./components/SettingsView').then((m) => ({ default: m.SettingsView }));
const loadExportSheet = () => import('./components/ExportSheet').then((m) => ({ default: m.ExportSheet }));
const loadFileDataImporterModal = () =>
  import('./components/FileDataImporterModal').then((m) => ({ default: m.FileDataImporterModal }));

const FormsView = lazy(loadFormsView);
const RecordsView = lazy(loadRecordsView);
const AttendanceView = lazy(loadAttendanceView);
const ToolsView = lazy(loadToolsView);
const LogsView = lazy(loadLogsView);
const SettingsView = lazy(loadSettingsView);
const ExportSheet = lazy(loadExportSheet);
const FileDataImporterModal = lazy(loadFileDataImporterModal);

const ViewLoadingFallback: React.FC = () => (
  <div className="rounded-2xl bg-white border border-slate-200 p-8 flex items-center justify-center gap-3 text-slate-600">
    <Loader2 className="w-5 h-5 text-[var(--brand-primary)] animate-spin" />
    <span className="text-sm font-semibold">Loading section…</span>
  </div>
);

const NAV_ITEMS: Array<{
  id: TabId;
  label: string;
  mobileLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'forms', label: 'Forms', icon: FilePlus2 },
  { id: 'records', label: 'Records', icon: ClipboardList },
  { id: 'attendance', label: 'Attendance', mobileLabel: 'Attend', icon: UserCheck },
  { id: 'tools', label: 'Tools', icon: Wrench },
  { id: 'logs', label: 'Logs', icon: Activity },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const DISMISSED_AUTO_CONTACTS_KEY = 'deptos_dismissed_auto_contacts';

function readDismissedAutoContactKeys(): Set<string> {
  try {
    const raw = window.localStorage.getItem(DISMISSED_AUTO_CONTACTS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map((v) => String(v))) : new Set();
  } catch {
    return new Set();
  }
}

function updateDismissedAutoContactKeys(add: string[], remove: string[] = []): void {
  try {
    const current = readDismissedAutoContactKeys();
    for (const k of add) {
      if (k) current.add(k);
    }
    for (const k of remove) {
      if (k) current.delete(k);
    }
    window.localStorage.setItem(DISMISSED_AUTO_CONTACTS_KEY, JSON.stringify(Array.from(current)));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

export default function App() {
  // === Multi-Tenant Session & Hydration State ===
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<WorkspaceSession | null>(null);
  const hydratedWorkspaceIdRef = useRef<string | null>(null);

  const [forms, setForms] = useState<DeptForm[]>([]);
  const [records, setRecords] = useState<FormRecord[]>([]);
  const [contacts, setContacts] = useState<DeptContact[]>([]);
  const [notes, setNotes] = useState<DeptNote[]>([]);
  const [settings, setSettings] = useState<DeptSettings>(() => {
    try {
      const raw = window.localStorage.getItem('deptos_login_branding_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<
          Pick<DeptSettings, 'universityName' | 'departmentName' | 'universityShortName'>
        >;
        return {
          ...DEFAULT_SETTINGS,
          universityName:
            parsed.universityName?.trim() &&
            parsed.universityName.trim() !== 'University Operations Portal'
              ? parsed.universityName.trim()
              : DEFAULT_SETTINGS.universityName,
          departmentName:
            parsed.departmentName?.trim() &&
            parsed.departmentName.trim() !== 'Department Administration'
              ? parsed.departmentName.trim()
              : DEFAULT_SETTINGS.departmentName,
          universityShortName:
            parsed.universityShortName !== undefined
              ? parsed.universityShortName
              : DEFAULT_SETTINGS.universityShortName,
        };
      }
    } catch {
      // Ignore storage read errors
    }
    return DEFAULT_SETTINGS;
  });

  const [activeTab, setActiveTab] = useState<TabId>('home');
  const adminSessionStartedAtRef = useRef<string>(new Date().toISOString());
  const [swipeDir, setSwipeDir] = useState<-1 | 0 | 1>(0);
  const touchStartRef = useRef<{ x: number; y: number; ignored: boolean } | null>(null);
  const [selectedFormId, setSelectedFormId] = useState<string>('');
  const [formsLaunchTab, setFormsLaunchTab] = useState<FormsLaunchTab>('preview');
  const [formsLaunchTrigger, setFormsLaunchTrigger] = useState<number>(0);
  const [toolsSubTab, setToolsSubTab] = useState<ToolSubTab>('qr-scanner');
  const [externalRecordFilter, setExternalRecordFilter] = useState<ExternalRecordFilter | null>(null);
  const [focusedRecordId, setFocusedRecordId] = useState<string | null>(null);

  // Quick search, Export sheet & Universal File Importer
  const [searchOpen, setSearchOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const [exportFormId, setExportFormId] = useState<string | null>(null);
  const [fileImporterOpen, setFileImporterOpen] = useState(false);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState<boolean>(() =>
    readStoredSidebarCollapsed()
  );
  const toggleDesktopSidebar = useCallback(() => {
    setDesktopSidebarCollapsed((prev) => {
      const next = !prev;
      saveStoredSidebarCollapsed(next);
      return next;
    });
  }, []);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        toggleDesktopSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleDesktopSidebar]);
  const lastLocalFormEditRef = useRef<Map<string, number>>(new Map());
  const lastLocalRecordEditRef = useRef<Map<string, number>>(new Map());
  const remoteFormsApplyingRef = useRef<boolean>(false);
  const syncedAutoContactIdsRef = useRef<Set<string>>(new Set());

  // PIN lock state
  const [locked, setLocked] = useState<boolean>(false);

  // Delegated Staff Role Session (kept strictly in React memory — never persisted to localStorage)
  const [staffSession, setStaffSession] = useState<StaffSession | null>(null);
  const [loginOverlaySection, setLoginOverlaySection] = useState<'admin' | 'staff' | null>(null);
  const [staffForcedLogoutNotice, setStaffForcedLogoutNotice] = useState<string | null>(null);
  const [serverAuditLogs, setServerAuditLogs] = useState<StaffAuditLogEntry[]>([]);
  const [cloudStaffAuditLogs, setCloudStaffAuditLogs] = useState<StaffAuditLogEntry[]>([]);
  const [isRefreshingAuditLogs, setIsRefreshingAuditLogs] = useState(false);
  const [serverActiveDevices, setServerActiveDevices] = useState<StaffActiveDevice[]>([]);
  const [cloudActiveDevices, setCloudActiveDevices] = useState<StaffActiveDevice[]>([]);
  const [localActiveDevices, setLocalActiveDevices] = useState<StaffActiveDevice[]>(() =>
    readLocalActiveDevices()
  );
  const [revokedSessionIdsState, setRevokedSessionIdsState] = useState<string[]>(
    () => readLocalRevocationState().revokedSessionIds
  );
  const [revokedBeforeByStaffState, setRevokedBeforeByStaffState] = useState<Record<string, string>>(
    () => readLocalRevocationState().revokedBeforeByStaff
  );
  const [isRefreshingDevices, setIsRefreshingDevices] = useState(false);
  const staffSessionRef = useRef<StaffSession | null>(null);
  staffSessionRef.current = staffSession;
  const activeStaffDeviceRef = useRef<StaffActiveDevice | null>(null);
  const lastFormEditAuditRef = useRef<Map<string, number>>(new Map());
  const processedStaffActionIdsRef = useRef<Set<string>>(new Set());

  // Firebase Auth (Admin Login) & Live Firestore Cloud Sync
  const {
    firebaseUser,
    authReady: firebaseAuthReady,
    isSigningIn: isFirebaseSigningIn,
    authError: firebaseAuthError,
    signInWithEmail: firebaseSignInWithEmail,
    signOut: firebaseSignOut,
    clearAuthError: clearFirebaseAuthError,
  } = useFirebase();
  const isLocalAutostart = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const host = window.location.hostname;
    const isLocalHost = host === 'localhost' || host === '127.0.0.1';
    if (!isLocalHost) return false;
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  }, []);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isSyncingFirestore, setIsSyncingFirestore] = useState(false);
  const [lastFirestoreSyncLabel, setLastFirestoreSyncLabel] = useState<string | null>(null);
  const [firestorePermissionError, setFirestorePermissionError] = useState<string | null>(null);
  const [rulesCopiedFromBanner, setRulesCopiedFromBanner] = useState(false);
  const liveSubmissionsReadyRef = useRef(false);
  const knownRecordIdsRef = useRef<Set<string>>(new Set());
  const remoteSettingsApplyingRef = useRef(false);

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Public Fillable Link Mode (?form=<id>&org=<wsId> or /f/<id>) & QR Verification Mode (?verify=<recordId>&code=<code>&org=<wsId>)
  const [publicParams, setPublicParams] = useState<{ formId: string; orgId?: string } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const fId = params.get('form');
    if (fId) {
      return { formId: fId, orgId: params.get('org') || undefined };
    }
    return parseInternalShortFormPath(window.location.pathname, window.location.search);
  });
  const [verifyParams, setVerifyParams] = useState<{
    recordId: string;
    code: string;
    orgId?: string;
  } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const vId = params.get('verify');
    return vId
      ? { recordId: vId, code: params.get('code') || '', orgId: params.get('org') || undefined }
      : null;
  });

  const [publicResolved, setPublicResolved] = useState<{
    workspaceData: WorkspacePersistedData;
    form: DeptForm;
    fromServer?: boolean;
    serverSubmissionCount?: number;
  } | null>(null);
  const [verifyResolved, setVerifyResolved] = useState<{
    workspaceData: WorkspacePersistedData;
    record: FormRecord;
    form: DeptForm;
  } | null>(null);
  const recordsRef = useRef<FormRecord[]>(records);
  const formsRef = useRef<DeptForm[]>(forms);
  const contactsRef = useRef<DeptContact[]>(contacts);
  const notesRef = useRef<DeptNote[]>(notes);
  const settingsRef = useRef<DeptSettings>(settings);
  recordsRef.current = records;
  formsRef.current = forms;
  contactsRef.current = contacts;
  notesRef.current = notes;
  settingsRef.current = settings;

  const [publicValues, setPublicValues] = useState<Record<string, string>>({});
  const [publicAttachments, setPublicAttachments] = useState<RecordAttachment[]>([]);
  const [publicFieldAttachments, setPublicFieldAttachments] = useState<
    Record<string, RecordAttachment>
  >({});
  const [publicErrors, setPublicErrors] = useState<Record<string, string>>({});
  const [publicDuplicateError, setPublicDuplicateError] = useState<string>('');
  const [publicSubmitting, setPublicSubmitting] = useState(false);
  const [publicSubmitOutcome, setPublicSubmitOutcome] = useState<{
    recordId: string;
    record: FormRecord;
    verificationCode: string;
    certificateStatus?: string;
    certificateNote?: string;
  } | null>(null);
  const [publicBadgePreviewUrl, setPublicBadgePreviewUrl] = useState<string | null>(null);
  const [publicBadgeDownloading, setPublicBadgeDownloading] = useState<'png' | 'pdf' | null>(null);
  const [publicCertDownloading, setPublicCertDownloading] = useState<'pdf' | 'png' | null>(null);

  const showToast = useCallback(
    (message: string, type: ToastItem['type'] = 'info', undoAction?: () => void) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-2), { id, message, type, undoAction }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, undoAction ? 6500 : 3800);
    },
    []
  );

  const hydrateWorkspace = useCallback((wsSession: WorkspaceSession, rawData: WorkspacePersistedData) => {
    const data = stripLegacySampleData(rawData);
    const mergedSettings: DeptSettings = { ...DEFAULT_SETTINGS, ...data.settings };
    hydratedWorkspaceIdRef.current = wsSession.workspaceId;
    setSession({ ...wsSession, role: 'Admin' });
    setForms(data.forms || []);
    setRecords(data.records || []);
    setContacts(data.contacts || []);
    setNotes(data.notes || []);
    setSettings(mergedSettings);
    setSelectedFormId(data.forms?.[0]?.id || '');
    setActiveTab(mergedSettings.defaultLandingTab || 'home');
    setLocked(
      isAppLockConfigured(mergedSettings) && mergedSettings.autoLockOnLaunch !== false
    );
  }, []);

  // === Instant Direct-Access Bootstrapping from IndexedDB (OrgDB) ===
  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      try {
        // 1. Resolve Public Verification Pass if requested (Live Firebase Firestore first, then local IndexedDB fallback)
        if (verifyParams) {
          let hit: {
            workspaceData: WorkspacePersistedData;
            record: FormRecord;
            form: DeptForm;
          } | null = null;

          if (isFirestoreConfigured) {
            try {
              const livePass = await fetchVerificationPassFromFirestore(verifyParams.recordId);
              if (livePass) {
                const liveFormDoc = livePass.formId
                  ? await fetchPublicFormFromFirestore(livePass.formId)
                  : null;
                const passSettings: DeptSettings = {
                  ...DEFAULT_SETTINGS,
                  ...(liveFormDoc?.branding || {}),
                  departmentName:
                    livePass.departmentName ||
                    liveFormDoc?.branding?.departmentName ||
                    DEFAULT_SETTINGS.departmentName,
                  universityName:
                    livePass.universityName ||
                    liveFormDoc?.branding?.universityName ||
                    DEFAULT_SETTINGS.universityName,
                };
                const passForm: DeptForm = liveFormDoc?.form || {
                  id: livePass.formId || 'form',
                  title: livePass.formTitle,
                  description: '',
                  category: 'Registration',
                  status: 'Active',
                  deadline: '',
                  venue: '',
                  maxResponses: null,
                  preventDuplicates: false,
                  createdAt: livePass.submittedAt || new Date().toISOString(),
                  fields: [{ id: 'fullName', label: 'Participant Name', type: 'text', required: true }],
                  announcements: { formal: '', friendly: '', urgent: '' },
                };
                const passRecord: FormRecord = {
                  id: livePass.recordId,
                  formId: passForm.id,
                  submittedAt: livePass.submittedAt || new Date().toISOString(),
                  status: livePass.status,
                  syncState: 'Synced',
                  source: 'public-link',
                  verificationCode: livePass.verificationCode,
                  data: { fullName: livePass.participantName },
                };
                hit = {
                  workspaceData: {
                    workspaceId: liveFormDoc?.workspaceId || verifyParams.orgId || PRIMARY_WORKSPACE_ID,
                    forms: [passForm],
                    records: [passRecord],
                    contacts: [],
                    notes: [],
                    settings: passSettings,
                    updatedAt: new Date().toISOString(),
                  },
                  record: passRecord,
                  form: passForm,
                };
              }
            } catch {
              // Ignore Firestore pass lookup failure; fall back to local IndexedDB below
            }
          }

          if (!hit) {
            hit = await OrgDB.findVerificationRecordAcrossWorkspaces(
              verifyParams.recordId,
              verifyParams.orgId
            );
          }
          if (active) setVerifyResolved(hit);
        }

        // 2. Resolve Public Fillable Form if requested (Live Firebase Firestore FIRST so mobile/cross-device links always work!)
        if (publicParams) {
          let resolved: {
            workspaceData: WorkspacePersistedData;
            form: DeptForm;
            fromServer?: boolean;
            serverSubmissionCount?: number;
          } | null = null;

          if (isFirestoreConfigured) {
            try {
              const liveForm = await fetchPublicFormFromFirestore(publicParams.formId);
              if (liveForm?.form && !isLegacySampleId(liveForm.form.id)) {
                resolved = {
                  workspaceData: {
                    workspaceId: liveForm.workspaceId || publicParams.orgId || PRIMARY_WORKSPACE_ID,
                    forms: [liveForm.form],
                    records: [],
                    contacts: [],
                    notes: [],
                    settings: { ...DEFAULT_SETTINGS, ...(liveForm.branding || {}) },
                    updatedAt: new Date().toISOString(),
                  },
                  form: liveForm.form,
                  fromServer: true,
                  serverSubmissionCount: 0,
                };
              }
            } catch {
              // Fall back to local IndexedDB preview below
            }
          }

          // Also check app server for live per-department/per-university quota counts (works even while Admin tab is closed)
          if (!isLegacySampleId(publicParams.formId)) {
            try {
              const serverRes = await fetch(
                `/api/public-forms/${encodeURIComponent(publicParams.formId)}?optional=1${
                  publicParams.orgId ? `&orgId=${encodeURIComponent(publicParams.orgId)}` : ''
                }`
              );
              if (serverRes.ok) {
                const serverData = (await serverRes.json()) as {
                  workspaceId?: string;
                  form?: DeptForm;
                  branding?: Partial<DeptSettings>;
                  submissionCount?: number;
                  quotaCounts?: DeptForm['liveQuotaCounts'];
                };
                if (resolved && serverData.quotaCounts) {
                  const mergedCounts = computeQuotaCounts(
                    resolved.form,
                    resolved.workspaceData.records,
                    serverData.quotaCounts
                  );
                  resolved = {
                    ...resolved,
                    form: { ...resolved.form, liveQuotaCounts: mergedCounts },
                    serverSubmissionCount: Math.max(
                      resolved.serverSubmissionCount ?? 0,
                      serverData.submissionCount ?? 0,
                      mergedCounts.total
                    ),
                  };
                } else if (!resolved && serverData.form) {
                  resolved = {
                    workspaceData: {
                      workspaceId:
                        serverData.workspaceId || publicParams.orgId || PRIMARY_WORKSPACE_ID,
                      forms: [serverData.form],
                      records: [],
                      contacts: [],
                      notes: [],
                      settings: { ...DEFAULT_SETTINGS, ...(serverData.branding || {}) },
                      updatedAt: new Date().toISOString(),
                    },
                    form: serverData.form,
                    fromServer: true,
                    serverSubmissionCount: serverData.submissionCount ?? 0,
                  };
                }
              }
            } catch {
              // Non-blocking: Firestore or local IndexedDB fallback continues seamlessly
            }
          }

          if (!resolved && !isLegacySampleId(publicParams.formId)) {
            const localHit = await OrgDB.findPublicFormAcrossWorkspaces(
              publicParams.formId,
              publicParams.orgId
            );
            if (localHit) {
              resolved = { ...localHit, fromServer: false };
            }
          }
          if (active) setPublicResolved(resolved);
        }

        // 3. Load clean local workspace (zero dummy data)
        const savedSession = await OrgDB.getActiveSession();
        if (isLocalAutostart) {
          const previewWsId = 'ws-local-autostart';
          const savedPreview = await OrgDB.getWorkspaceData(previewWsId);
          if (savedPreview && savedPreview.forms.length > 0 && active) {
            hydrateWorkspace(
              {
                userId: 'local-preview',
                fullName: savedPreview.settings.adminName,
                email: 'preview@localhost',
                workspaceId: previewWsId,
                role: 'Admin',
                signedInAt: new Date().toISOString(),
              },
              savedPreview
            );
            return;
          }
          const demo = createDemoWorkspaceData();
          const previewData: WorkspacePersistedData = {
            ...demo,
            workspaceId: previewWsId,
            forms: demo.forms.map((f, idx) => ({
              ...f,
              id: f.id.replace('form-demo-', 'form-local-'),
              isSample: false,
              googleFormUrl:
                idx === 0
                  ? 'https://docs.google.com/forms/d/local-ai-summit/viewform'
                  : f.googleFormUrl,
            })),
            records: demo.records.map((r) => ({
              ...r,
              id: r.id.replace('rec-demo-', 'rec-local-'),
              formId: r.formId.replace('form-demo-', 'form-local-'),
              isSample: false,
            })),
            contacts: demo.contacts.map((c) => ({
              ...c,
              id: c.id.replace('cnt-demo-', 'cnt-local-'),
              isSample: false,
            })),
            notes: demo.notes.map((n) => ({
              ...n,
              id: n.id.replace('note-demo-', 'note-local-'),
              isSample: false,
            })),
          };
          if (active) {
            hydrateWorkspace(
              {
                userId: 'local-preview',
                fullName: previewData.settings.adminName,
                email: 'preview@localhost',
                workspaceId: previewWsId,
                role: 'Admin',
                signedInAt: new Date().toISOString(),
              },
              previewData
            );
          }
          return;
        }
        if (savedSession) {
          const data = await OrgDB.getWorkspaceData(savedSession.workspaceId);
          if (data && active) {
            hydrateWorkspace(savedSession, data);
            return;
          }
        }
        const primary = await OrgDB.enterPrimaryWorkspace();
        if (active) {
          hydrateWorkspace(primary.session, primary.data);
        }
      } catch {
        // Fallback cleanly to empty in-memory workspace if IndexedDB is blocked
        if (active) {
          const fallbackData = createEmptyWorkspaceData(PRIMARY_WORKSPACE_ID);
          hydrateWorkspace(
            {
              userId: 'admin-primary',
              fullName: fallbackData.settings.adminName,
              email: '',
              workspaceId: PRIMARY_WORKSPACE_ID,
              role: 'Admin',
              signedInAt: new Date().toISOString(),
            },
            fallbackData
          );
        }
      } finally {
        if (active) setBooting(false);
      }
    };
    bootstrap();
    return () => {
      active = false;
    };
  }, [hydrateWorkspace, isLocalAutostart, publicParams, verifyParams]);

  // === Persist Active Workspace State to IndexedDB & Publish Shareable Forms to Server ===
  useEffect(() => {
    try {
      window.localStorage.setItem(
        'deptos_login_branding_v1',
        JSON.stringify({
          universityName: settings.universityName,
          departmentName: settings.departmentName,
          universityShortName: settings.universityShortName,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [settings.universityName, settings.departmentName, settings.universityShortName]);

  useEffect(() => {
    if (!session || hydratedWorkspaceIdRef.current !== session.workspaceId) return;
    const timer = window.setTimeout(() => {
      OrgDB.saveWorkspaceData({
        workspaceId: session.workspaceId,
        forms,
        records,
        contacts,
        notes,
        settings,
        updatedAt: new Date().toISOString(),
      }).catch(() => {
        // Ignore transient write errors
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [session, forms, records, contacts, notes, settings]);

  // Automatically sync locally saved offline changes back to cloud when internet reconnects
  useEffect(() => {
    if (!session || !firebaseUser || !isFirestoreConfigured) return;
    const handleBackOnline = () => {
      const branding = extractPublicBranding(settings);
      for (const form of forms) {
        if (!form.title.trim()) continue;
        const liveQuotaCounts = computeQuotaCounts(form, records);
        publishPublicFormToFirestore(
          { ...form, liveQuotaCounts },
          branding,
          session.workspaceId,
          firebaseUser.uid
        ).catch(() => {});
      }
      saveWorkspaceConfigToFirestore(settings, firebaseUser.uid).catch(() => {});
      showToast('Back online — syncing saved offline changes.', 'success');
    };
    window.addEventListener('online', handleBackOnline);
    return () => window.removeEventListener('online', handleBackOnline);
  }, [session, firebaseUser, forms, records, settings]);

  // Publish forms & safe public branding (including live Department/University seat quota counts) LIVE to Cloud
  useEffect(() => {
    if (
      !isFirestoreConfigured ||
      !firebaseUser ||
      !session ||
      hydratedWorkspaceIdRef.current !== session.workspaceId ||
      forms.length === 0
    ) {
      return;
    }
    if (remoteFormsApplyingRef.current) {
      return;
    }
    const timer = window.setTimeout(() => {
      const branding = extractPublicBranding(settings);
      for (const form of forms) {
        // Avoid pushing an in-progress form whose title was temporarily cleared while editing
        if (!form.title.trim()) continue;
        const liveQuotaCounts = computeQuotaCounts(form, records);
        publishPublicFormToFirestore(
          { ...form, liveQuotaCounts },
          branding,
          session.workspaceId,
          firebaseUser.uid
        ).catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          if (/permission|insufficient/i.test(msg)) {
            setFirestorePermissionError(
              `Cloud access rules for workspace "${FIREBASE_PROJECT_ID}" are blocking live reads/writes. Publish the access rules in your Cloud Console.`
            );
          }
        });
        // Non-blocking mirror to app server so real-time quota counts stay synchronized even when Admin tab closes
        void fetch(`/api/public-forms/${encodeURIComponent(form.id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspaceId: session.workspaceId,
            form: { ...form, liveQuotaCounts },
            branding,
          }),
        }).catch(() => {});
      }
    }, 900);
    return () => window.clearTimeout(timer);
  }, [session, forms, records, settings, firebaseUser]);

  // Debounced live sync of branding & workspace settings to Firebase Firestore
  useEffect(() => {
    if (
      !isFirestoreConfigured ||
      !firebaseUser ||
      !session ||
      hydratedWorkspaceIdRef.current !== session.workspaceId
    ) {
      return;
    }
    if (remoteSettingsApplyingRef.current) {
      return;
    }
    const timer = window.setTimeout(() => {
      saveWorkspaceConfigToFirestore(settings, firebaseUser.uid).catch(() => {
        // Non-blocking: permission banner already handled by live listeners
      });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [session, settings, firebaseUser]);

  // === LIVE Cross-Device Firestore Real-Time Listeners (Admin Dashboard) ===
  useEffect(() => {
    if (!isFirestoreConfigured || !firebaseAuthReady || !firebaseUser || publicParams || verifyParams) {
      return;
    }

    liveSubmissionsReadyRef.current = false;
    knownRecordIdsRef.current = new Set(recordsRef.current.map((r) => r.id));

    const handleListenerError = (label: string) => (err: Error) => {
      console.warn(`Firestore live ${label} listener warning:`, err.message);
      if (/permission|insufficient/i.test(err.message)) {
        setFirestorePermissionError(
          `Cloud access rules for workspace "${FIREBASE_PROJECT_ID}" are currently blocking access. Paste the access rules into your Cloud Console and click Publish.`
        );
      }
    };

    const unsubForms = subscribeToLivePublicForms(
      (remoteForms) => {
        setFirestorePermissionError(null);
        const cleanRemote = remoteForms.filter((f) => !isLegacySampleId(f.id));
        if (!cleanRemote.length) return;
        const now = Date.now();
        setForms((prev) => {
          const prevMap = new Map(prev.map((f) => [f.id, f]));
          let changed = false;
          for (const rf of cleanRemote) {
            // Never let a Firestore echo overwrite a form the admin edited within the last 6 seconds
            const lastLocalEdit = lastLocalFormEditRef.current.get(rf.id) || 0;
            if (now - lastLocalEdit < 6000) {
              continue;
            }
            const existing = prevMap.get(rf.id);
            if (!existing) {
              prevMap.set(rf.id, {
                ...rf,
                createdAt: rf.createdAt || new Date().toISOString(),
              });
              changed = true;
            } else {
              const mergedForm: DeptForm = {
                ...existing,
                ...rf,
                createdAt: rf.createdAt || existing.createdAt,
                announcements:
                  rf.announcements?.formal || rf.announcements?.friendly || rf.announcements?.urgent
                    ? rf.announcements
                    : existing.announcements,
              };
              if (JSON.stringify(existing) !== JSON.stringify(mergedForm)) {
                prevMap.set(rf.id, mergedForm);
                changed = true;
              }
            }
          }
          if (!changed) return prev;
          remoteFormsApplyingRef.current = true;
          window.setTimeout(() => {
            remoteFormsApplyingRef.current = false;
          }, 1200);
          return Array.from(prevMap.values());
        });
      },
      handleListenerError('forms')
    );

    const unsubSubmissions = subscribeToLiveSubmissions(
      (rawLiveRecords) => {
        setFirestorePermissionError(null);
        const liveRecords = rawLiveRecords.filter(
          (r) => !isLegacySampleId(r.id) && !isLegacySampleId(r.formId)
        );
        let newlyArrivedCount = 0;
        const nextKnown = new Set(knownRecordIdsRef.current);
        for (const lr of liveRecords) {
          if (!nextKnown.has(lr.id)) {
            if (liveSubmissionsReadyRef.current) {
              newlyArrivedCount++;
            }
            nextKnown.add(lr.id);
          }
        }
        knownRecordIdsRef.current = nextKnown;
        liveSubmissionsReadyRef.current = true;

        const nowRec = Date.now();
        setRecords((prev) => {
          const byId = new Map(prev.map((r) => [r.id, r]));
          let changed = false;
          for (const lr of liveRecords) {
            const lastLocalRecEdit = lastLocalRecordEditRef.current.get(lr.id) || 0;
            if (nowRec - lastLocalRecEdit < 6000) {
              continue;
            }
            const existing = byId.get(lr.id);
            const nextRec: FormRecord = existing
              ? { ...existing, ...lr, syncState: 'Synced' }
              : lr;
            if (!existing || JSON.stringify(existing) !== JSON.stringify(nextRec)) {
              byId.set(lr.id, nextRec);
              changed = true;
            }
          }
          if (!changed) return prev;
          const merged = Array.from(byId.values()).sort((a, b) =>
            (b.submittedAt || '').localeCompare(a.submittedAt || '')
          );
          recordsRef.current = merged;
          return merged;
        });

        setLastFirestoreSyncLabel(
          new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        );

        if (newlyArrivedCount > 0) {
          showToast(
            `${newlyArrivedCount} new live form ${newlyArrivedCount === 1 ? 'submission' : 'submissions'} received!`,
            'success'
          );
        }
      },
      handleListenerError('submissions'),
      {
        onStaffAuditEvents: (cloudLogs) => {
          setCloudStaffAuditLogs(cloudLogs);
        },
        onStaffDeviceHeartbeats: (cloudDevices, staleDocIds) => {
          setCloudActiveDevices(cloudDevices);
          if (staleDocIds.length > 0 && firebaseUser) {
            void deleteStaffDeviceDocsInFirestore(staleDocIds);
          }
        },
        onStaffActions: (actions) => {
          const activeAdmin = firebaseUser;
          if (!activeAdmin) return;
          for (const action of actions) {
            if (!action.actionId || processedStaffActionIdsRef.current.has(action.actionId)) {
              continue;
            }
            processedStaffActionIdsRef.current.add(action.actionId);

            if (action.actionType === 'attendance_mark' && action.recordId && action.attendanceStatus) {
              const targetRec = recordsRef.current.find((r) => r.id === action.recordId);
              if (targetRec) {
                const updatedRec = applyRecordAttendance(
                  targetRec,
                  action.attendanceStatus,
                  action.attendanceMethod || 'manual',
                  action.checkedInAt || new Date().toISOString()
                );
                lastLocalRecordEditRef.current.set(updatedRec.id, Date.now());
                setRecords((prev) =>
                  prev.map((r) => (r.id === updatedRec.id ? updatedRec : r))
                );
                const targetForm = formsRef.current.find((f) => f.id === updatedRec.formId);
                void saveAdminSubmissionToFirestore(updatedRec, activeAdmin.uid, {
                  formTitle: targetForm?.title,
                  departmentName: settingsRef.current.departmentName,
                  universityName: settingsRef.current.universityName,
                }).catch(() => {});
              }
              void deleteStaffActionFromFirestore(action.actionId);
            } else if (action.actionType === 'form_upsert' && action.formPayload?.id) {
              const upsertedForm = action.formPayload;
              lastLocalFormEditRef.current.set(upsertedForm.id, Date.now());
              setForms((prev) => {
                const exists = prev.some((f) => f.id === upsertedForm.id);
                return exists
                  ? prev.map((f) => (f.id === upsertedForm.id ? upsertedForm : f))
                  : [upsertedForm, ...prev];
              });
              void publishPublicFormToFirestore(
                upsertedForm,
                extractPublicBranding(settingsRef.current),
                PRIMARY_WORKSPACE_ID,
                activeAdmin.uid
              ).catch(() => {});
              void deleteStaffActionFromFirestore(action.actionId);
            }
          }
        },
      }
    );

    const unsubContacts = subscribeToLiveContacts(
      (remoteContacts) => {
        const cleanContacts = remoteContacts.filter((c) => !isLegacySampleId(c.id));
        if (!cleanContacts.length) return;
        setContacts((prev) => {
          const byId = new Map(prev.map((c) => [c.id, c]));
          let changed = false;
          for (const rc of cleanContacts) {
            const existing = byId.get(rc.id);
            if (!existing || JSON.stringify(existing) !== JSON.stringify(rc)) {
              byId.set(rc.id, rc);
              changed = true;
            }
          }
          return changed ? Array.from(byId.values()) : prev;
        });
      },
      handleListenerError('contacts')
    );

    const unsubNotes = subscribeToLiveNotes(
      (remoteNotes) => {
        const cleanNotes = remoteNotes.filter((n) => !isLegacySampleId(n.id));
        if (!cleanNotes.length) return;
        setNotes((prev) => {
          const byId = new Map(prev.map((n) => [n.id, n]));
          let changed = false;
          for (const rn of cleanNotes) {
            const existing = byId.get(rn.id);
            if (!existing || JSON.stringify(existing) !== JSON.stringify(rn)) {
              byId.set(rn.id, rn);
              changed = true;
            }
          }
          return changed ? Array.from(byId.values()) : prev;
        });
      },
      handleListenerError('notes')
    );

    const unsubConfig = subscribeToWorkspaceConfig(
      (remotePatch) => {
        remoteSettingsApplyingRef.current = true;
        setSettings((prev) => ({
          ...prev,
          ...remotePatch,
          // Preserve staff portal key, staff accounts & merged audit logs safely
          staffPortalKey: remotePatch.staffPortalKey || prev.staffPortalKey,
          staffAccounts:
            Array.isArray(remotePatch.staffAccounts) && remotePatch.staffAccounts.length > 0
              ? remotePatch.staffAccounts
              : prev.staffAccounts,
          staffAuditLogs: mergeAuditLogs(
            Array.isArray(prev.staffAuditLogs) ? prev.staffAuditLogs : [],
            Array.isArray(remotePatch.staffAuditLogs) ? remotePatch.staffAuditLogs : [],
            400
          ),
          // Always preserve device-local PIN & biometric lock settings
          pinHash: prev.pinHash,
          pinSalt: prev.pinSalt,
          pinLockEnabled: prev.pinLockEnabled,
          biometricCredentialId: prev.biometricCredentialId,
          biometricLockEnabled: prev.biometricLockEnabled,
          biometricEnrolledAt: prev.biometricEnrolledAt,
          autoLockOnLaunch: prev.autoLockOnLaunch,
        }));
        window.setTimeout(() => {
          remoteSettingsApplyingRef.current = false;
        }, 120);
      },
      handleListenerError('settings')
    );

    return () => {
      unsubForms();
      unsubSubmissions();
      unsubContacts();
      unsubNotes();
      unsubConfig();
    };
  }, [firebaseAuthReady, firebaseUser, publicParams, verifyParams, showToast]);

  // Gently warm up lazy-loaded tab chunks during browser idle time so switching tabs is instantaneous
  useEffect(() => {
    if (booting || publicParams || verifyParams) return;
    const warmUp = () => {
      void loadFormsView();
      void loadRecordsView();
      void loadAttendanceView();
      void loadToolsView();
      void loadLogsView();
      void loadSettingsView();
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(warmUp, { timeout: 1800 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(warmUp, 700);
    return () => window.clearTimeout(timer);
  }, [booting, publicParams, verifyParams]);

  // === Navigation & Swipe Transitions ===
  const visibleNavItems = useMemo(() => {
    if (!staffSession) return NAV_ITEMS;
    const allowed = getAllowedTabsForStaffRole(staffSession.role);
    return NAV_ITEMS.filter((item) => allowed.includes(item.id));
  }, [staffSession]);

  const navigateTab = useCallback(
    (nextTab: TabId) => {
      if (staffSession && !canRoleAccessTab(staffSession.role, nextTab)) {
        return;
      }
      if (nextTab === activeTab) return;
      const prevIdx = TAB_ORDER.indexOf(activeTab);
      const nextIdx = TAB_ORDER.indexOf(nextTab);
      startTransition(() => {
        setSwipeDir(nextIdx > prevIdx ? 1 : -1);
        setActiveTab(nextTab);
      });
      if (window.scrollY > 40) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    },
    [activeTab, staffSession]
  );

  // Keyboard Alt+ArrowLeft / Alt+ArrowRight page switching
  useEffect(() => {
    if (!session) return;
    const order = staffSession ? getAllowedTabsForStaffRole(staffSession.role) : TAB_ORDER;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      const idx = order.indexOf(activeTab);
      if (e.key === 'ArrowRight' && idx >= 0 && idx < order.length - 1) {
        e.preventDefault();
        navigateTab(order[idx + 1]);
      } else if (e.key === 'ArrowLeft' && idx > 0) {
        e.preventDefault();
        navigateTab(order[idx - 1]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, navigateTab, session, staffSession]);

  const shouldIgnoreSwipeStart = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    if (target.closest('input, textarea, select, canvas, [role="dialog"], [data-no-swipe="true"]')) {
      return true;
    }
    let node: HTMLElement | null = target;
    while (node && node !== document.body) {
      const style = window.getComputedStyle(node);
      if (
        (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
        node.scrollWidth > node.clientWidth + 4
      ) {
        return true;
      }
      node = node.parentElement;
    }
    return false;
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1 || searchOpen || exportFormId) return;
    const t = e.touches[0];
    touchStartRef.current = {
      x: t.clientX,
      y: t.clientY,
      ignored: shouldIgnoreSwipeStart(e.target),
    };
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || start.ignored || e.changedTouches.length === 0) return;
    if (staffSession && getAllowedTabsForStaffRole(staffSession.role).length <= 1) return;
    const t = e.changedTouches[0];
    const deltaX = t.clientX - start.x;
    const deltaY = t.clientY - start.y;
    const result = resolveSwipeTab(activeTab, deltaX, deltaY);
    if (
      result.direction !== 0 &&
      result.nextTab !== activeTab &&
      (!staffSession || canRoleAccessTab(staffSession.role, result.nextTab))
    ) {
      setSwipeDir(result.direction);
      setActiveTab(result.nextTab);
    }
  };

  // Automatically sync signed-in Firebase user profile & isolated PII doc to Firestore
  useEffect(() => {
    if (!isFirestoreConfigured || !firebaseAuthReady || !firebaseUser) return;
    void syncUserProfileToFirestore(
      firebaseUser,
      settings.departmentName,
      settings.universityName
    ).catch((err) => {
      console.warn('Firestore profile sync warning:', err);
    });
  }, [firebaseAuthReady, firebaseUser, settings.departmentName, settings.universityName]);

  const handleSyncFirestoreNow = useCallback(async () => {
    if (!firebaseUser) {
      showToast('Sign in first to sync live database records.', 'info');
      return;
    }
    setIsSyncingFirestore(true);
    try {
      await syncUserProfileToFirestore(
        firebaseUser,
        settingsRef.current.departmentName,
        settingsRef.current.universityName
      );
      const result = await syncWorkspaceToFirestore(
        firebaseUser,
        formsRef.current,
        recordsRef.current,
        extractPublicBranding(settingsRef.current),
        session?.workspaceId || PRIMARY_WORKSPACE_ID,
        {
          contacts: contactsRef.current,
          notes: notesRef.current,
          settings: settingsRef.current,
        }
      );
      setFirestorePermissionError(null);
      const timeLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setLastFirestoreSyncLabel(timeLabel);
      showToast(
        `Synced ${result.formsSynced} form(s), ${result.recordsSynced} record(s), ${result.contactsSynced} contact(s), and ${result.notesSynced} note(s) to cloud.`,
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Cloud sync failed. Check access rules and connection.';
      if (/permission|insufficient/i.test(msg)) {
        setFirestorePermissionError(
          `Cloud access rules for workspace "${FIREBASE_PROJECT_ID}" blocked the sync. Publish your access rules in Cloud Console.`
        );
      }
      showToast(msg, 'warning');
    } finally {
      setIsSyncingFirestore(false);
    }
  }, [firebaseUser, session?.workspaceId, showToast]);

  const handleEmailPasswordLogin = useCallback(
    async (email: string, password: string) => {
      setIsSigningIn(true);
      try {
        const user = await firebaseSignInWithEmail(email, password);
        if (!user) return;
        showToast(`Signed in as ${user.email || email}.`, 'success');

        if (isFirestoreConfigured) {
          try {
            await syncUserProfileToFirestore(
              user,
              settingsRef.current.departmentName,
              settingsRef.current.universityName
            );
            await syncWorkspaceToFirestore(
              user,
              formsRef.current,
              recordsRef.current,
              extractPublicBranding(settingsRef.current),
              session?.workspaceId || PRIMARY_WORKSPACE_ID,
              {
                contacts: contactsRef.current,
                notes: notesRef.current,
                settings: settingsRef.current,
              }
            );
            setFirestorePermissionError(null);
            setLastFirestoreSyncLabel(
              new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : '';
            if (/permission|insufficient/i.test(msg)) {
              setFirestorePermissionError(
                `Cloud access rules for workspace "${FIREBASE_PROJECT_ID}" are blocking access. Paste the access rules into Cloud Console and click Publish.`
              );
            }
          }
        }
      } finally {
        setIsSigningIn(false);
      }
    },
    [firebaseSignInWithEmail, session?.workspaceId, showToast]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (staffSessionRef.current) return;
        e.preventDefault();
        setSearchOpen((prev) => {
          if (prev) setGlobalSearch('');
          return !prev;
        });
        return;
      }
      if (searchOpen && e.key === 'Escape') {
        setSearchOpen(false);
        setGlobalSearch('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen]);

  // === Delegated Staff Access Sync & Audit Log Management ===
  const staffAccounts = useMemo(
    () => (Array.isArray(settings.staffAccounts) ? settings.staffAccounts : []),
    [settings.staffAccounts]
  );

  const combinedStaffAuditLogs = useMemo(
    () =>
      mergeAuditLogs(
        mergeAuditLogs(
          Array.isArray(settings.staffAuditLogs) ? settings.staffAuditLogs : [],
          cloudStaffAuditLogs,
          400
        ),
        serverAuditLogs,
        400
      ),
    [settings.staffAuditLogs, cloudStaffAuditLogs, serverAuditLogs]
  );

  const ensureStaffPortalKey = useCallback((): string => {
    const existing = settingsRef.current.staffPortalKey;
    if (existing && existing.startsWith('staffptl_')) return existing;
    const generated = generateStaffPortalKey();
    setSettings((prev) => {
      const next = { ...prev, staffPortalKey: prev.staffPortalKey || generated };
      if (isFirestoreConfigured && firebaseUser) {
        saveWorkspaceConfigToFirestore(next, firebaseUser.uid).catch(() => {});
      }
      return next;
    });
    return generated;
  }, [firebaseUser]);

  const appendStaffAuditLog = useCallback(
    (entry: StaffAuditLogEntry, options?: { skipServer?: boolean; skipCloud?: boolean }) => {
      setSettings((prev) => {
        const existing = Array.isArray(prev.staffAuditLogs) ? prev.staffAuditLogs : [];
        return {
          ...prev,
          staffAuditLogs: mergeAuditLogs([entry], existing, 400),
        };
      });
      setServerAuditLogs((prev) => mergeAuditLogs([entry], prev, 400));

      const activeStaff = staffSessionRef.current;
      if (!options?.skipCloud && activeStaff?.accessId && isFirestoreConfigured) {
        void writeStaffAuditEventToFirestore(activeStaff.accessId, entry);
      }
      if (
        !options?.skipServer &&
        activeStaff &&
        activeStaff.token &&
        !activeStaff.token.startsWith('local-') &&
        !activeStaff.token.startsWith('cloud-') &&
        entry.action !== 'portal_open' &&
        entry.action !== 'portal_close'
      ) {
        void fetch('/api/staff/audit-logs', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${activeStaff.token}`,
          },
          body: JSON.stringify({
            id: entry.id,
            action: entry.action,
            summary: entry.summary,
            targetId: entry.targetId,
            targetName: entry.targetName,
            meta: entry.meta,
          }),
        }).catch(() => {
          // Local & cloud audit logs already saved
        });
      }
    },
    []
  );

  const logCurrentStaffActivity = useCallback(
    (params: {
      action: StaffAuditActionType;
      summary: string;
      targetId?: string;
      targetName?: string;
      meta?: Record<string, string>;
    }) => {
      const current = staffSessionRef.current;
      if (!current) return;
      const entry = createStaffAuditLogEntry({
        actorId: current.staffId,
        actorName: current.name,
        actorUsername: current.username,
        actorRole: current.role,
        portal: current.portalName,
        action: params.action,
        summary: params.summary,
        targetId: params.targetId,
        targetName: params.targetName,
        meta: params.meta,
      });
      appendStaffAuditLog(entry);
    },
    [appendStaffAuditLog]
  );

  // Keep both live cloud & server staff stores synced with hashed staff accounts (including previously created ones)
  useEffect(() => {
    if (booting || staffSession) return;
    if (staffAccounts.length === 0) return;

    if (isFirestoreConfigured && firebaseUser) {
      const portalKey = ensureStaffPortalKey();
      for (const acct of staffAccounts) {
        void syncStaffAccountToFirestore(acct, firebaseUser.uid, portalKey).catch(() => {});
      }
    }

    void fetch('/api/staff/sync-accounts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'DeptOS-Admin',
      },
      body: JSON.stringify({ accounts: staffAccounts }),
    }).catch(() => {
      // Offline / dev fallback handled locally
    });
  }, [booting, staffSession, firebaseUser, staffAccounts, ensureStaffPortalKey]);

  // Sync a privacy-stripped workspace snapshot (forms + ONLY Name/RegNo/Semester/Dept records) to cloud & server for cross-device staff portals
  useEffect(() => {
    if (booting || staffSession || (!firebaseUser && !isLocalAutostart)) return;
    const timer = window.setTimeout(() => {
      const formMap = new Map(forms.map((f) => [f.id, f]));
      const minimalRecords = records.map((r) =>
        sanitizeRecordForAttendanceRole(
          r,
          formMap.get(r.formId),
          settings.departmentName,
          settings.refPrefix
        )
      );
      const safeBranding: Partial<DeptSettings> = {
        universityName: settings.universityName,
        universityShortName: settings.universityShortName,
        departmentName: settings.departmentName,
        refPrefix: settings.refPrefix,
        accentColor: settings.accentColor,
        logoDataUrl: settings.logoDataUrl,
        universityLogoDataUrl: settings.universityLogoDataUrl,
      };

      if (isFirestoreConfigured && firebaseUser && staffAccounts.length > 0) {
        const portalKey = ensureStaffPortalKey();
        void syncStaffPortalSnapshotToFirestore(portalKey, firebaseUser.uid, {
          forms,
          minimalRecords,
          branding: safeBranding,
        }).catch(() => {});
      }

      void fetch('/api/staff/sync-workspace', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'DeptOS-Admin',
        },
        body: JSON.stringify({
          forms,
          minimalRecords,
          branding: safeBranding,
        }),
      }).catch(() => {});
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    booting,
    staffSession,
    firebaseUser,
    isLocalAutostart,
    forms,
    records,
    settings,
    staffAccounts.length,
    ensureStaffPortalKey,
  ]);

  // Pull any attendance or form updates submitted by cross-device Staff sessions back into Admin workspace
  useEffect(() => {
    if (booting || staffSession || (!firebaseUser && !isLocalAutostart)) return;
    let cancelled = false;
    const pullPending = async () => {
      try {
        const res = await fetch('/api/staff/pending-updates', {
          headers: { 'X-Requested-With': 'DeptOS-Admin' },
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          ok?: boolean;
          attendanceUpdates?: Array<{
            recordId: string;
            formId: string;
            status: 'Present' | 'Absent';
            method: 'qr' | 'manual';
            checkedInAt?: string;
            updatedAt: string;
          }>;
          staffForms?: DeptForm[];
        };
        if (Array.isArray(data.staffForms) && data.staffForms.length > 0) {
          setForms((prev) => {
            const byId = new Map(prev.map((f) => [f.id, f]));
            for (const sf of data.staffForms!) {
              byId.set(sf.id, sf);
            }
            return Array.from(byId.values());
          });
        }
        if (Array.isArray(data.attendanceUpdates) && data.attendanceUpdates.length > 0) {
          const updateMap = new Map(data.attendanceUpdates.map((u) => [u.recordId, u]));
          setRecords((prev) =>
            prev.map((rec) => {
              const upd = updateMap.get(rec.id);
              if (!upd) return rec;
              return applyRecordAttendance(
                rec,
                upd.status,
                upd.method,
                upd.checkedInAt || upd.updatedAt
              );
            })
          );
        }
      } catch {
        // Non-blocking
      }
    };
    void pullPending();
    return () => {
      cancelled = true;
    };
  }, [booting, staffSession, firebaseUser, isLocalAutostart]);

  const activeStaffDevices = useMemo(
    () =>
      mergeActiveStaffDevices(
        [serverActiveDevices, cloudActiveDevices, localActiveDevices],
        {
          revokedSessionIds: revokedSessionIdsState,
          revokedBeforeByStaff: revokedBeforeByStaffState,
        }
      ),
    [
      serverActiveDevices,
      cloudActiveDevices,
      localActiveDevices,
      revokedSessionIdsState,
      revokedBeforeByStaffState,
    ]
  );

  const handleRefreshStaffDevices = useCallback(async () => {
    setIsRefreshingDevices(true);
    setLocalActiveDevices(readLocalActiveDevices());
    const localRev = readLocalRevocationState();
    setRevokedSessionIdsState((prev) =>
      Array.from(new Set([...prev, ...localRev.revokedSessionIds])).slice(-120)
    );
    setRevokedBeforeByStaffState((prev) => ({ ...prev, ...localRev.revokedBeforeByStaff }));
    try {
      const res = await fetch('/api/staff/devices', {
        headers: {
          'X-Requested-With': 'DeptOS-Admin',
        },
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; devices?: StaffActiveDevice[] };
        if (Array.isArray(data.devices)) {
          setServerActiveDevices(data.devices);
        }
      }
    } catch {
      // Offline / cloud-only devices remain visible
    } finally {
      setIsRefreshingDevices(false);
    }
  }, []);

  const handleRefreshAuditLogs = useCallback(async () => {
    setIsRefreshingAuditLogs(true);
    try {
      const res = await fetch('/api/staff/audit-logs?limit=250', {
        headers: {
          'X-Requested-With': 'DeptOS-Admin',
        },
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; logs?: StaffAuditLogEntry[] };
        if (Array.isArray(data.logs)) {
          setServerAuditLogs(data.logs);
        }
      }
    } catch {
      // Offline mode — local & cloud audit logs remain visible
    } finally {
      setIsRefreshingAuditLogs(false);
    }
  }, []);

  useEffect(() => {
    if (booting || staffSession) return;
    void handleRefreshAuditLogs();
    void handleRefreshStaffDevices();
  }, [booting, staffSession, handleRefreshAuditLogs, handleRefreshStaffDevices]);

  // Keep Admin's active staff device list live while Settings tab is open (and on cross-tab storage changes)
  useEffect(() => {
    if (booting || staffSession) return;
    const handleStorageSync = () => {
      setLocalActiveDevices(readLocalActiveDevices());
      const localRev = readLocalRevocationState();
      setRevokedSessionIdsState((prev) =>
        Array.from(new Set([...prev, ...localRev.revokedSessionIds])).slice(-120)
      );
      setRevokedBeforeByStaffState((prev) => ({ ...prev, ...localRev.revokedBeforeByStaff }));
    };
    window.addEventListener('storage', handleStorageSync);
    let timer: number | undefined;
    if (activeTab === 'logs' || activeTab === 'settings') {
      void handleRefreshStaffDevices();
      if (activeTab === 'logs') {
        void handleRefreshAuditLogs();
      }
      timer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void handleRefreshStaffDevices();
          if (activeTab === 'logs') {
            void handleRefreshAuditLogs();
          }
        }
      }, 6000);
    }
    return () => {
      window.removeEventListener('storage', handleStorageSync);
      if (timer) window.clearInterval(timer);
    };
  }, [booting, staffSession, activeTab, handleRefreshStaffDevices, handleRefreshAuditLogs]);

  const handleRevokeStaffDevice = useCallback(
    async (device: StaffActiveDevice) => {
      const adminName =
        settingsRef.current.adminName?.trim() ||
        firebaseUser?.displayName ||
        'Department Admin';
      setRevokedSessionIdsState((prev) =>
        Array.from(new Set([device.sessionId, ...prev])).slice(0, 120)
      );
      markLocalSessionRevoked(device.sessionId);
      setLocalActiveDevices(readLocalActiveDevices());
      setServerActiveDevices((prev) => prev.filter((d) => d.sessionId !== device.sessionId));
      setCloudActiveDevices((prev) => prev.filter((d) => d.sessionId !== device.sessionId));

      let serverAuditEntry: StaffAuditLogEntry | undefined;
      try {
        const res = await fetch(
          `/api/staff/devices/${encodeURIComponent(device.sessionId)}/revoke`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'DeptOS-Admin',
            },
            body: JSON.stringify({ adminName }),
          }
        );
        if (res.ok) {
          const data = (await res.json()) as { auditEntry?: StaffAuditLogEntry };
          serverAuditEntry = data.auditEntry;
        }
      } catch {
        // Cloud & local revocation still proceed
      }

      if (isFirestoreConfigured && device.staffUsername) {
        void revokeStaffDeviceInFirestore(device.staffUsername, device.sessionId);
      }

      const logEntry =
        serverAuditEntry ||
        createStaffAuditLogEntry({
          actorId: 'admin',
          actorName: adminName,
          actorUsername: 'admin',
          actorRole: 'admin',
          portal: device.portalName,
          action: 'force_logout',
          summary: `Remotely signed out ${device.staffName} (@${device.staffUsername}) from ${device.deviceLabel} (${device.ipAddress})`,
          targetId: device.sessionId,
          targetName: device.staffName,
          meta: {
            staffUsername: device.staffUsername,
            device: device.deviceLabel,
            ip: device.ipAddress,
          },
        });
      appendStaffAuditLog(logEntry, { skipServer: true });
      showToast(
        `Signed out ${device.staffName} from ${device.deviceLabel} (${device.ipAddress}).`,
        'success'
      );
    },
    [appendStaffAuditLog, firebaseUser?.displayName, showToast]
  );

  const handleRevokeAllStaffDevices = useCallback(
    async (account: StaffAccount) => {
      const nowIso = new Date().toISOString();
      const adminName =
        settingsRef.current.adminName?.trim() ||
        firebaseUser?.displayName ||
        'Department Admin';
      const normUser = normalizeStaffUsername(account.username);
      setRevokedBeforeByStaffState((prev) => ({
        ...prev,
        [account.id]: nowIso,
        ...(normUser ? { [normUser]: nowIso } : {}),
      }));
      markLocalAllSessionsRevokedForStaff(account.id, account.username, nowIso);
      setLocalActiveDevices(readLocalActiveDevices());
      setServerActiveDevices((prev) =>
        prev.filter(
          (d) =>
            d.staffId !== account.id &&
            normalizeStaffUsername(d.staffUsername) !== normUser
        )
      );
      setCloudActiveDevices((prev) =>
        prev.filter(
          (d) =>
            d.staffId !== account.id &&
            normalizeStaffUsername(d.staffUsername) !== normUser
        )
      );

      let serverAuditEntry: StaffAuditLogEntry | undefined;
      try {
        const res = await fetch(
          `/api/staff/accounts/${encodeURIComponent(account.id)}/revoke-all`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'DeptOS-Admin',
            },
            body: JSON.stringify({ adminName }),
          }
        );
        if (res.ok) {
          const data = (await res.json()) as { auditEntry?: StaffAuditLogEntry };
          serverAuditEntry = data.auditEntry;
        }
      } catch {
        // Cloud & local revocation still proceed
      }

      if (isFirestoreConfigured) {
        void revokeAllStaffDevicesInFirestore(account.username, nowIso);
      }

      const logEntry =
        serverAuditEntry ||
        createStaffAuditLogEntry({
          actorId: 'admin',
          actorName: adminName,
          actorUsername: 'admin',
          actorRole: 'admin',
          portal: 'Staff Access Manager',
          action: 'force_logout',
          summary: `Remotely signed out all active devices for ${account.name} (@${account.username})`,
          targetId: account.id,
          targetName: account.name,
          meta: { staffUsername: account.username },
        });
      appendStaffAuditLog(logEntry, { skipServer: true });
      showToast(`Signed out all active devices for ${account.name}.`, 'success');
    },
    [appendStaffAuditLog, firebaseUser?.displayName, showToast]
  );

  const handleSaveStaffAccounts = useCallback(
    (nextAccounts: StaffAccount[]) => {
      const prevAccounts = Array.isArray(settingsRef.current.staffAccounts)
        ? settingsRef.current.staffAccounts
        : [];
      const nextUsernames = new Set(nextAccounts.map((a) => normalizeStaffUsername(a.username)));
      const removedAccounts = prevAccounts.filter(
        (a) => !nextUsernames.has(normalizeStaffUsername(a.username))
      );

      const portalKey =
        settingsRef.current.staffPortalKey &&
        settingsRef.current.staffPortalKey.startsWith('staffptl_')
          ? settingsRef.current.staffPortalKey
          : generateStaffPortalKey();

      setSettings((prev) => {
        const nextSettings: DeptSettings = {
          ...prev,
          staffPortalKey: prev.staffPortalKey || portalKey,
          staffAccounts: nextAccounts,
        };
        if (isFirestoreConfigured && firebaseUser) {
          saveWorkspaceConfigToFirestore(nextSettings, firebaseUser.uid).catch(() => {});
        }
        // Immediately persist to IndexedDB so instant navigation/reloads never lose newly registered staff accounts
        if (session?.workspaceId) {
          void OrgDB.saveWorkspaceData({
            workspaceId: session.workspaceId,
            forms: formsRef.current,
            records: recordsRef.current,
            contacts: contactsRef.current,
            notes: notesRef.current,
            settings: nextSettings,
            updatedAt: new Date().toISOString(),
          }).catch(() => {});
        }
        return nextSettings;
      });

      if (isFirestoreConfigured && firebaseUser) {
        for (const removed of removedAccounts) {
          void deleteStaffAccountFromFirestore(removed.username);
        }
        for (const acct of nextAccounts) {
          void syncStaffAccountToFirestore(acct, firebaseUser.uid, portalKey).catch(() => {});
        }
        if (nextAccounts.length > 0) {
          const formMap = new Map(formsRef.current.map((f) => [f.id, f]));
          const minimalRecords = recordsRef.current.map((r) =>
            sanitizeRecordForAttendanceRole(
              r,
              formMap.get(r.formId),
              settingsRef.current.departmentName,
              settingsRef.current.refPrefix
            )
          );
          void syncStaffPortalSnapshotToFirestore(portalKey, firebaseUser.uid, {
            forms: formsRef.current,
            minimalRecords,
            branding: {
              universityName: settingsRef.current.universityName,
              universityShortName: settingsRef.current.universityShortName,
              departmentName: settingsRef.current.departmentName,
              refPrefix: settingsRef.current.refPrefix,
              accentColor: settingsRef.current.accentColor,
              logoDataUrl: settingsRef.current.logoDataUrl,
              universityLogoDataUrl: settingsRef.current.universityLogoDataUrl,
            },
          }).catch(() => {});
        }
      }

      void fetch('/api/staff/sync-accounts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'DeptOS-Admin',
        },
        body: JSON.stringify({ accounts: nextAccounts }),
      }).catch(() => {
        // Saved locally & in cloud
      });
    },
    [firebaseUser, session?.workspaceId]
  );

  const handleClearAuditLogs = useCallback(() => {
    const cloudIds = cloudStaffAuditLogs.map((l) => l.id);
    setSettings((prev) => ({ ...prev, staffAuditLogs: [] }));
    setServerAuditLogs([]);
    setCloudStaffAuditLogs([]);
    if (isFirestoreConfigured && firebaseUser && cloudIds.length > 0) {
      void clearStaffAuditEventsInFirestore(cloudIds);
    }
    void fetch('/api/staff/audit-logs', {
      method: 'DELETE',
      headers: {
        'X-Requested-With': 'DeptOS-Admin',
      },
    }).catch(() => {});
    showToast('Cleared activity audit log.', 'info');
  }, [cloudStaffAuditLogs, firebaseUser, showToast]);

  const applyHydratedStaffWorkspace = useCallback(
    (
      role: StaffSession['role'],
      ws: {
        forms?: DeptForm[];
        records?: FormRecord[];
        branding?: Partial<DeptSettings>;
      }
    ) => {
      const roleDef = STAFF_ROLE_DEFINITIONS[role];
      if (Array.isArray(ws.forms) && ws.forms.length > 0) {
        setForms((prev) => {
          const byId = new Map(prev.map((f) => [f.id, f]));
          for (const f of ws.forms!) {
            if (f.id && !byId.has(f.id)) {
              byId.set(f.id, f);
            }
          }
          return Array.from(byId.values());
        });
        setSelectedFormId((prev) => prev || ws.forms![0]?.id || '');
      }
      // Strict privacy boundary: Form Creator NEVER loads participant records
      if (roleDef.canTakeAttendance && Array.isArray(ws.records) && ws.records.length > 0) {
        setRecords((prev) => {
          const byId = new Map(prev.map((r) => [r.id, r]));
          let changed = false;
          for (const incomingRec of ws.records!) {
            if (!incomingRec.id) continue;
            const existing = byId.get(incomingRec.id);
            if (!existing) {
              byId.set(incomingRec.id, incomingRec);
              changed = true;
            } else {
              // Preserve Admin's full local fields on same browser while syncing Present check-in status
              const incomingAtt = getRecordAttendance(incomingRec);
              const existingAtt = getRecordAttendance(existing);
              if (incomingAtt.status === 'Present' && existingAtt.status !== 'Present') {
                byId.set(
                  incomingRec.id,
                  applyRecordAttendance(
                    existing,
                    'Present',
                    incomingAtt.method || 'manual',
                    incomingAtt.checkedInAt || new Date().toISOString()
                  )
                );
                changed = true;
              }
            }
          }
          return changed ? Array.from(byId.values()) : prev;
        });
      }
      if (ws.branding && typeof ws.branding === 'object') {
        setSettings((prev) => ({
          ...prev,
          universityName: ws.branding?.universityName || prev.universityName,
          universityShortName: ws.branding?.universityShortName || prev.universityShortName,
          departmentName: ws.branding?.departmentName || prev.departmentName,
          refPrefix: ws.branding?.refPrefix || prev.refPrefix,
          accentColor: ws.branding?.accentColor || prev.accentColor,
          logoDataUrl: ws.branding?.logoDataUrl || prev.logoDataUrl,
          universityLogoDataUrl: ws.branding?.universityLogoDataUrl || prev.universityLogoDataUrl,
        }));
      }
    },
    []
  );

  const hydrateStaffSessionWorkspace = useCallback(
    async (newSession: StaffSession) => {
      // 1. Live Cloud Snapshot (works across all devices, browsers, phones, and shared URLs)
      if (isFirestoreConfigured && newSession.portalKey) {
        try {
          const cloudWs = await fetchStaffPortalSnapshotFromFirestore(
            newSession.portalKey,
            newSession.role
          );
          if (cloudWs) {
            applyHydratedStaffWorkspace(newSession.role, cloudWs);
          }
        } catch {
          // Continue to server/local data
        }
      }

      // 2. Express Server Workspace Snapshot (same-instance fallback)
      if (
        newSession.token &&
        !newSession.token.startsWith('local-') &&
        !newSession.token.startsWith('cloud-')
      ) {
        try {
          const wsRes = await fetch('/api/staff/workspace', {
            headers: {
              Authorization: `Bearer ${newSession.token}`,
            },
          });
          if (!wsRes.ok) return;
          const ws = (await wsRes.json()) as {
            ok?: boolean;
            forms?: DeptForm[];
            records?: FormRecord[];
            branding?: Partial<DeptSettings>;
          };
          if (ws.ok) {
            applyHydratedStaffWorkspace(newSession.role, ws);
          }
        } catch {
          // Local/cloud workspace data remains available
        }
      }
    },
    [applyHydratedStaffWorkspace]
  );

  const handleStaffLogin = useCallback(
    async (usernameInput: string, passcodeInput: string): Promise<{ ok: boolean; error?: string }> => {
      setStaffForcedLogoutNotice(null);
      const currentAccounts = Array.isArray(settingsRef.current.staffAccounts)
        ? settingsRef.current.staffAccounts
        : [];
      const sessionId = generateStaffSessionId();
      const deviceTelemetry = await collectCurrentDeviceTelemetry();

      const registerActiveDevice = (
        sessionObj: StaffSession,
        overrideDevice?: StaffActiveDevice
      ) => {
        const activeDevice: StaffActiveDevice = overrideDevice || {
          ...deviceTelemetry,
          sessionId: sessionObj.sessionId || sessionId,
          staffId: sessionObj.staffId,
          staffName: sessionObj.name,
          staffUsername: sessionObj.username,
          staffRole: sessionObj.role,
          portalName: sessionObj.portalName,
          signedInAt: sessionObj.openedAt,
          lastSeenAt: sessionObj.openedAt,
          status: 'online',
          source: 'local',
        };
        activeStaffDeviceRef.current = activeDevice;
        saveLocalActiveDevice(activeDevice);
        setLocalActiveDevices(readLocalActiveDevices());
        if (sessionObj.accessId && isFirestoreConfigured) {
          void writeStaffDeviceHeartbeatToFirestore(sessionObj.accessId, activeDevice, 'online');
        }
      };

      // 1. Live Cloud Staff Auth (works across ALL devices, phones, Incognito, Dev & Shared URLs)
      if (isFirestoreConfigured) {
        const cloudResult = await authenticateStaffViaFirestore(usernameInput, passcodeInput);
        if (cloudResult.ok) {
          const acct = cloudResult.account;
          const roleDef = STAFF_ROLE_DEFINITIONS[acct.role];
          const openedAt = new Date().toISOString();

          // Best-effort mirror to Express server so same-instance Admin also gets live Bearer session & IP
          let serverToken = '';
          let serverDevice: StaffActiveDevice | undefined;
          try {
            const mirrorRes = await fetch('/api/staff/login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                username: usernameInput,
                passcode: passcodeInput,
                sessionId,
                deviceInfo: deviceTelemetry,
              }),
            });
            if (mirrorRes.ok) {
              const mirrorPayload = (await mirrorRes.json().catch(() => ({}))) as {
                ok?: boolean;
                session?: StaffSession;
                device?: StaffActiveDevice;
              };
              if (mirrorPayload.ok && mirrorPayload.session?.token) {
                serverToken = mirrorPayload.session.token;
              }
              if (mirrorPayload.device) {
                serverDevice = mirrorPayload.device;
              }
            }
          } catch {
            // Cloud-only session works independently
          }

          const cloudSession: StaffSession = {
            token: serverToken || `cloud-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
            sessionId,
            staffId: acct.id,
            name: acct.name,
            username: acct.username,
            role: acct.role,
            assignedFormIds: [...acct.assignedFormIds],
            openedAt,
            portalName: roleDef.portalName,
            accessId: cloudResult.accessId,
            portalKey: cloudResult.portalKey || settingsRef.current.staffPortalKey,
          };
          staffSessionRef.current = cloudSession;
          setStaffSession(cloudSession);
          setLoginOverlaySection(null);
          setActiveTab(roleDef.defaultTab);
          if (roleDef.defaultTab === 'forms') {
            setFormsLaunchTab('editor');
          }
          setSettings((prev) => ({
            ...prev,
            staffAccounts: (prev.staffAccounts || []).map((a) =>
              a.id === acct.id ? { ...a, lastLoginAt: openedAt } : a
            ),
          }));
          registerActiveDevice(cloudSession, serverDevice);
          const resolvedIp = serverDevice?.ipAddress || deviceTelemetry.ipAddress;
          const openEntry = createStaffAuditLogEntry({
            actorId: acct.id,
            actorName: acct.name,
            actorUsername: acct.username,
            actorRole: acct.role,
            portal: roleDef.portalName,
            action: 'portal_open',
            summary: `Opened ${roleDef.portalName} on ${deviceTelemetry.deviceLabel} (${deviceTelemetry.osName} · ${deviceTelemetry.browserName})`,
            meta: {
              device: deviceTelemetry.deviceLabel,
              os: deviceTelemetry.osName,
              browser: deviceTelemetry.browserVersion
                ? `${deviceTelemetry.browserName} ${deviceTelemetry.browserVersion}`
                : deviceTelemetry.browserName,
              ip: resolvedIp,
              ...(deviceTelemetry.batteryLevel !== null && deviceTelemetry.batteryLevel !== undefined
                ? {
                    battery: `${deviceTelemetry.batteryLevel}%${deviceTelemetry.batteryCharging ? ' (Charging)' : ''}`,
                  }
                : {}),
              ...(deviceTelemetry.networkType ? { network: deviceTelemetry.networkType } : {}),
              ...(deviceTelemetry.screenResolution ? { screen: deviceTelemetry.screenResolution } : {}),
              ...(deviceTelemetry.timezone ? { timezone: deviceTelemetry.timezone } : {}),
              sessionId,
            },
            timestamp: openedAt,
          });
          appendStaffAuditLog(openEntry, { skipServer: true });
          void hydrateStaffSessionWorkspace(cloudSession);
          showToast(`Signed in to ${roleDef.portalName} as ${acct.name}.`, 'success');
          return { ok: true };
        }
        // Respect authoritative cloud account pause or updated passcode rejection
        if (cloudResult.reason === 'paused' || cloudResult.reason === 'invalid_passcode') {
          return { ok: false, error: cloudResult.error };
        }
      }

      // 2. Ensure latest local hashed accounts are synced to Express server before server login
      if (currentAccounts.length > 0) {
        try {
          await fetch('/api/staff/sync-accounts', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'DeptOS-Admin',
            },
            body: JSON.stringify({ accounts: currentAccounts }),
          });
        } catch {
          // Proceed to local fallback if offline
        }
      }

      let serverErrorMessage: string | null = null;

      // 3. Try Express server-verified staff login
      try {
        const res = await fetch('/api/staff/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: usernameInput,
            passcode: passcodeInput,
            sessionId,
            deviceInfo: deviceTelemetry,
          }),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          session?: StaffSession;
          device?: StaffActiveDevice;
          auditEntry?: StaffAuditLogEntry;
          error?: string;
        };
        if (res.ok && payload.ok && payload.session) {
          const newSession: StaffSession = {
            ...payload.session,
            sessionId: payload.session.sessionId || sessionId,
            portalKey: settingsRef.current.staffPortalKey,
          };
          staffSessionRef.current = newSession;
          setStaffSession(newSession);
          setLoginOverlaySection(null);
          const roleDef = STAFF_ROLE_DEFINITIONS[newSession.role];
          setActiveTab(roleDef.defaultTab);
          if (roleDef.defaultTab === 'forms') {
            setFormsLaunchTab('editor');
          }
          setSettings((prev) => ({
            ...prev,
            staffAccounts: (prev.staffAccounts || []).map((a) =>
              a.id === newSession.staffId ? { ...a, lastLoginAt: newSession.openedAt } : a
            ),
          }));
          registerActiveDevice(newSession, payload.device);
          if (payload.auditEntry) {
            appendStaffAuditLog(payload.auditEntry, { skipServer: true });
          }
          void hydrateStaffSessionWorkspace(newSession);
          showToast(`Signed in to ${roleDef.portalName} as ${newSession.name}.`, 'success');
          return { ok: true };
        }
        if (res.status === 403 || res.status === 429) {
          return { ok: false, error: payload.error || 'Unable to sign in right now.' };
        }
        if (payload.error) {
          serverErrorMessage = payload.error;
        }
      } catch {
        // Offline / local fallback below
      }

      // 4. Cryptographic fallback against workspace's locally stored hashed staff accounts
      const localResult = await authenticateStaffLocally(
        currentAccounts,
        usernameInput,
        passcodeInput
      );
      if (!localResult.ok) {
        return { ok: false, error: serverErrorMessage || localResult.error };
      }

      const acct = localResult.account;
      const roleDef = STAFF_ROLE_DEFINITIONS[acct.role];
      const openedAt = new Date().toISOString();
      const offlineSession: StaffSession = {
        token: `local-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        sessionId,
        staffId: acct.id,
        name: acct.name,
        username: acct.username,
        role: acct.role,
        assignedFormIds: [...acct.assignedFormIds],
        openedAt,
        portalName: roleDef.portalName,
        portalKey: settingsRef.current.staffPortalKey,
      };
      staffSessionRef.current = offlineSession;
      setStaffSession(offlineSession);
      setLoginOverlaySection(null);
      setActiveTab(roleDef.defaultTab);
      if (roleDef.defaultTab === 'forms') {
        setFormsLaunchTab('editor');
      }
      setSettings((prev) => ({
        ...prev,
        staffAccounts: (prev.staffAccounts || []).map((a) =>
          a.id === acct.id ? { ...a, lastLoginAt: openedAt } : a
        ),
      }));
      registerActiveDevice(offlineSession);
      appendStaffAuditLog(
        createStaffAuditLogEntry({
          actorId: acct.id,
          actorName: acct.name,
          actorUsername: acct.username,
          actorRole: acct.role,
          portal: roleDef.portalName,
          action: 'portal_open',
          summary: `Opened ${roleDef.portalName} on ${deviceTelemetry.deviceLabel} (${deviceTelemetry.osName} · ${deviceTelemetry.browserName})`,
          meta: {
            device: deviceTelemetry.deviceLabel,
            ip: deviceTelemetry.ipAddress,
            sessionId,
          },
          timestamp: openedAt,
        }),
        { skipServer: true }
      );
      showToast(`Signed in to ${roleDef.portalName} as ${acct.name}.`, 'success');
      return { ok: true };
    },
    [appendStaffAuditLog, hydrateStaffSessionWorkspace, showToast]
  );

  const handleForcedStaffLogout = useCallback(
    (reason?: 'revoked' | 'paused' | 'deleted') => {
      const current = staffSessionRef.current;
      if (!current) return;
      if (current.sessionId) {
        removeLocalActiveDevice(current.sessionId);
        setLocalActiveDevices(readLocalActiveDevices());
      }
      activeStaffDeviceRef.current = null;
      staffSessionRef.current = null;
      setStaffSession(null);

      const message =
        reason === 'paused'
          ? 'Your staff account was paused by the Department Admin. Contact the admin to restore access.'
          : reason === 'deleted'
            ? 'Your staff access was removed by the Department Admin.'
            : 'This device was signed out by the Department Admin.';

      setStaffForcedLogoutNotice(message);
      setLoginOverlaySection('staff');
      showToast(message, 'warning');
    },
    [showToast]
  );

  const handleStaffSignOut = useCallback(
    async (options?: { returnToAdmin?: boolean }) => {
      const current = staffSessionRef.current;
      if (!current) return;
      const closedAt = new Date().toISOString();
      const duration = formatSessionDuration(current.openedAt, closedAt);

      if (current.sessionId) {
        removeLocalActiveDevice(current.sessionId);
        setLocalActiveDevices(readLocalActiveDevices());
      }
      if (current.accessId && isFirestoreConfigured && activeStaffDeviceRef.current) {
        void writeStaffDeviceHeartbeatToFirestore(
          current.accessId,
          { ...activeStaffDeviceRef.current, lastSeenAt: closedAt, status: 'offline' },
          'offline'
        );
      }
      activeStaffDeviceRef.current = null;

      let serverEntry: StaffAuditLogEntry | null = null;
      if (
        current.token &&
        !current.token.startsWith('local-') &&
        !current.token.startsWith('cloud-')
      ) {
        try {
          const res = await fetch('/api/staff/logout', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${current.token}`,
            },
            body: JSON.stringify({ token: current.token }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            auditEntry?: StaffAuditLogEntry | null;
          };
          if (data?.auditEntry) {
            serverEntry = data.auditEntry;
          }
        } catch {
          // Local & cloud close log below
        }
      }

      const closeEntry =
        serverEntry ||
        createStaffAuditLogEntry({
          actorId: current.staffId,
          actorName: current.name,
          actorUsername: current.username,
          actorRole: current.role,
          portal: current.portalName,
          action: 'portal_close',
          summary: `Closed ${current.portalName} · Active for ${duration}`,
          meta: { duration },
          timestamp: closedAt,
        });

      appendStaffAuditLog(closeEntry, { skipServer: true });
      setStaffSession(null);
      if (options?.returnToAdmin && (firebaseUser || isLocalAutostart)) {
        setLoginOverlaySection(null);
        setActiveTab('settings');
      } else {
        setLoginOverlaySection('staff');
      }
      showToast(`Closed ${current.portalName}. Session logged.`, 'info');
    },
    [appendStaffAuditLog, firebaseUser, isLocalAutostart, showToast]
  );

  // Live Staff Device Heartbeat + Automatic Remote Logout Enforcement (Server + Cloud + Local)
  useEffect(() => {
    if (!staffSession) return;
    let cancelled = false;
    let lastCloudHeartbeatAt = Date.now();
    let lastBatteryKey = `${activeStaffDeviceRef.current?.batteryLevel ?? 'na'}:${
      activeStaffDeviceRef.current?.batteryCharging ?? 'na'
    }`;

    const runCheckAndHeartbeat = async (forceCloudBeat = false) => {
      const current = staffSessionRef.current;
      if (!current || cancelled) return;

      // 1. Instant local same-browser revocation check
      if (
        isSessionLocallyRevoked(
          current.sessionId,
          current.staffId,
          current.username,
          current.openedAt
        )
      ) {
        handleForcedStaffLogout('revoked');
        return;
      }

      const freshTelemetry = await collectCurrentDeviceTelemetry(
        activeStaffDeviceRef.current?.ipAddress
      );
      if (cancelled || !staffSessionRef.current) return;

      const nowIso = new Date().toISOString();
      const updatedDevice: StaffActiveDevice = {
        ...(activeStaffDeviceRef.current || {
          ...freshTelemetry,
          sessionId: current.sessionId || `sess_${Date.now()}`,
          staffId: current.staffId,
          staffName: current.name,
          staffUsername: current.username,
          staffRole: current.role,
          portalName: current.portalName,
          signedInAt: current.openedAt,
        }),
        ...freshTelemetry,
        ipAddress:
          freshTelemetry.ipAddress !== 'Unknown'
            ? freshTelemetry.ipAddress
            : activeStaffDeviceRef.current?.ipAddress || 'Unknown',
        lastSeenAt: nowIso,
        status: 'online',
      };
      activeStaffDeviceRef.current = updatedDevice;
      saveLocalActiveDevice(updatedDevice);

      // 2. Express Server Heartbeat & Instant Remote Revocation Check
      if (
        current.token &&
        !current.token.startsWith('local-') &&
        !current.token.startsWith('cloud-')
      ) {
        try {
          const res = await fetch('/api/staff/heartbeat', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${current.token}`,
            },
            body: JSON.stringify({ deviceInfo: freshTelemetry }),
          });
          if (res.status === 401 || res.status === 403) {
            handleForcedStaffLogout('revoked');
            return;
          }
          if (res.ok) {
            const payload = (await res.json().catch(() => ({}))) as {
              revoked?: boolean;
              device?: StaffActiveDevice;
            };
            if (payload.revoked) {
              handleForcedStaffLogout('revoked');
              return;
            }
            if (payload.device) {
              activeStaffDeviceRef.current = payload.device;
              saveLocalActiveDevice(payload.device);
            }
          }
        } catch {
          // Network glitch — fall through to Cloud check
        }
      }

      // 3. Cross-Device Cloud Revocation & Account Status Check
      if (current.accessId && isFirestoreConfigured) {
        const status = await checkStaffSessionStatusViaFirestore(
          current.accessId,
          current.sessionId,
          current.openedAt
        );
        if (cancelled || !staffSessionRef.current) return;
        if (!status.active) {
          handleForcedStaffLogout(
            status.reason === 'paused' || status.reason === 'deleted' ? status.reason : 'revoked'
          );
          return;
        }

        const nextBatteryKey = `${freshTelemetry.batteryLevel ?? 'na'}:${
          freshTelemetry.batteryCharging ?? 'na'
        }`;
        const batteryChanged = nextBatteryKey !== lastBatteryKey;
        const elapsed = Date.now() - lastCloudHeartbeatAt;
        if (forceCloudBeat || batteryChanged || elapsed >= 25_000) {
          lastBatteryKey = nextBatteryKey;
          lastCloudHeartbeatAt = Date.now();
          void writeStaffDeviceHeartbeatToFirestore(
            current.accessId,
            activeStaffDeviceRef.current || updatedDevice,
            'online'
          );
        }
      }
    };

    const handleStorageRevocation = () => {
      const current = staffSessionRef.current;
      if (!current) return;
      if (
        isSessionLocallyRevoked(
          current.sessionId,
          current.staffId,
          current.username,
          current.openedAt
        )
      ) {
        handleForcedStaffLogout('revoked');
      }
    };

    const handleFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void runCheckAndHeartbeat(false);
      }
    };

    const intervalId = window.setInterval(() => {
      void runCheckAndHeartbeat(false);
    }, 5000);
    window.addEventListener('storage', handleStorageRevocation);
    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('storage', handleStorageRevocation);
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, [staffSession, handleForcedStaffLogout]);

  // Automatically record portal_close if staff closes browser tab or navigates away
  useEffect(() => {
    if (!staffSession) return;
    const handlePageHide = () => {
      const current = staffSessionRef.current;
      if (!current) return;
      if (current.sessionId) {
        removeLocalActiveDevice(current.sessionId);
      }
      if (
        current.token &&
        !current.token.startsWith('local-') &&
        !current.token.startsWith('cloud-') &&
        typeof navigator !== 'undefined' &&
        typeof navigator.sendBeacon === 'function'
      ) {
        const blob = new Blob(
          [JSON.stringify({ token: current.token, reason: 'tab_close' })],
          { type: 'application/json' }
        );
        navigator.sendBeacon('/api/staff/logout', blob);
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => window.removeEventListener('pagehide', handlePageHide);
  }, [staffSession]);

  const handleWorkspaceSignOut = async () => {
    if (staffSession) {
      await handleStaffSignOut();
      return;
    }
    await firebaseSignOut();
    setLoginOverlaySection('admin');
    setLastFirestoreSyncLabel(null);
    setFirestorePermissionError(null);
    showToast('Signed out.', 'info');
  };

  const handleUpdateSettings = useCallback((patch: Partial<DeptSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const reportFirestoreWriteError = useCallback(
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err || '');
      if (/permission|insufficient/i.test(msg)) {
        setFirestorePermissionError(
          `Cloud access rules for workspace "${FIREBASE_PROJECT_ID}" are blocking writes. Click "Copy Access Rules" below, paste into Cloud Console → Rules, and click Publish.`
        );
      }
    },
    []
  );

  // === CRUD Handlers (Local OrgDB + Live Firebase Firestore) ===
  const handleAddForm = (form: DeptForm) => {
    lastLocalFormEditRef.current.set(form.id, Date.now());
    setForms((prev) => [form, ...prev]);
    setSelectedFormId(form.id);
    if (staffSessionRef.current) {
      const activeStaff = staffSessionRef.current;
      const staffToken = activeStaff.token;
      if (activeStaff.accessId && isFirestoreConfigured) {
        void writeStaffActionToFirestore({
          accessId: activeStaff.accessId,
          actorId: activeStaff.staffId,
          actorUsername: activeStaff.username,
          actionType: 'form_upsert',
          formId: form.id,
          formPayload: form,
        });
      }
      if (staffToken && !staffToken.startsWith('local-') && !staffToken.startsWith('cloud-')) {
        void fetch('/api/staff/forms', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${staffToken}`,
          },
          body: JSON.stringify({ form }),
        }).catch(() => {});
      }
      logCurrentStaffActivity({
        action: 'form_create',
        summary: `Created new form "${form.title || 'Untitled Form'}" (${form.fields.length} fields)`,
        targetId: form.id,
        targetName: form.title,
      });
    }
    if (isFirestoreConfigured && firebaseUser && form.title.trim()) {
      publishPublicFormToFirestore(
        form,
        extractPublicBranding(settings),
        session?.workspaceId || PRIMARY_WORKSPACE_ID,
        firebaseUser.uid
      ).catch(reportFirestoreWriteError);
    }
  };

  const handleUpdateForm = (updated: DeptForm) => {
    const previous = formsRef.current.find((f) => f.id === updated.id);
    lastLocalFormEditRef.current.set(updated.id, Date.now());
    setForms((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
    if (staffSessionRef.current && previous) {
      const activeStaff = staffSessionRef.current;
      const staffToken = activeStaff.token;
      if (activeStaff.accessId && isFirestoreConfigured) {
        void writeStaffActionToFirestore({
          accessId: activeStaff.accessId,
          actorId: activeStaff.staffId,
          actorUsername: activeStaff.username,
          actionType: 'form_upsert',
          formId: updated.id,
          formPayload: updated,
        });
      }
      if (staffToken && !staffToken.startsWith('local-') && !staffToken.startsWith('cloud-')) {
        void fetch('/api/staff/forms', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${staffToken}`,
          },
          body: JSON.stringify({ form: updated }),
        }).catch(() => {});
      }
      if (previous.status !== updated.status) {
        logCurrentStaffActivity({
          action: 'form_status_change',
          summary: `Changed form "${updated.title}" status from ${previous.status} to ${updated.status}`,
          targetId: updated.id,
          targetName: updated.title,
          meta: { from: previous.status, to: updated.status },
        });
      } else {
        const now = Date.now();
        const lastLogged = lastFormEditAuditRef.current.get(updated.id) || 0;
        if (now - lastLogged > 4000) {
          lastFormEditAuditRef.current.set(updated.id, now);
          const fieldDelta = updated.fields.length - previous.fields.length;
          const detail =
            fieldDelta > 0
              ? `added field (now ${updated.fields.length} fields)`
              : fieldDelta < 0
                ? `removed field (now ${updated.fields.length} fields)`
                : previous.title !== updated.title
                  ? `renamed to "${updated.title}"`
                  : 'updated form fields or settings';
          logCurrentStaffActivity({
            action: 'form_edit',
            summary: `Edited form "${updated.title || previous.title}" — ${detail}`,
            targetId: updated.id,
            targetName: updated.title,
          });
        }
      }
    }
  };

  const handleCommitNewTable = (newForm: DeptForm, newRecords: FormRecord[]) => {
    lastLocalFormEditRef.current.set(newForm.id, Date.now());
    setForms((prev) => [newForm, ...prev]);
    for (const rec of newRecords) {
      knownRecordIdsRef.current.add(rec.id);
    }
    setRecords((prev) => [...newRecords, ...prev]);
    setSelectedFormId(newForm.id);
    navigateTab('records');

    if (isFirestoreConfigured && firebaseUser) {
      publishPublicFormToFirestore(
        newForm,
        extractPublicBranding(settings),
        session?.workspaceId || PRIMARY_WORKSPACE_ID,
        firebaseUser.uid
      ).catch(reportFirestoreWriteError);
      for (const rec of newRecords) {
        saveAdminSubmissionToFirestore(rec, firebaseUser.uid, {
          formTitle: newForm.title,
          departmentName: settings.departmentName,
          universityName: settings.universityName,
        }).catch(reportFirestoreWriteError);
      }
    }

    showToast(
      `Created separate table "${newForm.title}" with ${newRecords.length} record${newRecords.length === 1 ? '' : 's'}.`,
      'success'
    );
  };

  const handleAppendToExistingForm = (targetFormId: string, newRecords: FormRecord[]) => {
    const targetForm = formsRef.current.find((f) => f.id === targetFormId);
    for (const rec of newRecords) {
      knownRecordIdsRef.current.add(rec.id);
    }
    setRecords((prev) => [...newRecords, ...prev]);
    setSelectedFormId(targetFormId);
    navigateTab('records');

    if (isFirestoreConfigured && firebaseUser) {
      for (const rec of newRecords) {
        saveAdminSubmissionToFirestore(rec, firebaseUser.uid, {
          formTitle: targetForm?.title,
          departmentName: settings.departmentName,
          universityName: settings.universityName,
        }).catch(reportFirestoreWriteError);
      }
    }

    showToast(
      `Added ${newRecords.length} extracted record${newRecords.length === 1 ? '' : 's'} to "${targetForm?.title || 'table'}".`,
      'success'
    );
  };

  const handleDeleteForm = (formId: string) => {
    const formRecordIds = recordsRef.current.filter((r) => r.formId === formId).map((r) => r.id);
    setForms((prev) => {
      const remaining = prev.filter((f) => f.id !== formId);
      if (selectedFormId === formId) {
        setSelectedFormId(remaining[0]?.id || '');
      }
      return remaining;
    });
    setRecords((prev) => prev.filter((r) => r.formId !== formId));
    if (isFirestoreConfigured && firebaseUser) {
      deletePublicFormFromFirestore(formId).catch(reportFirestoreWriteError);
      if (formRecordIds.length > 0) {
        deleteAdminSubmissionsFromFirestore(formRecordIds).catch(reportFirestoreWriteError);
      }
    }
    showToast('Deleted form and its records.', 'info');
  };

  const handleAddRecord = (
    formId: string,
    data: Record<string, string>,
    status: RecordStatus = 'Pending',
    notesText?: string,
    attachments?: RecordAttachment[]
  ) => {
    const targetForm = forms.find((f) => f.id === formId);
    const newId = `rec-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const newRec: FormRecord = {
      id: newId,
      formId,
      submittedAt: new Date().toISOString(),
      status,
      syncState: 'Synced',
      data,
      notes: notesText,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
      verificationCode: getRecordVerificationCode({ id: newId, formId }, settings.refPrefix),
      certificateStatus: targetForm?.certificateConfig?.enabled ? 'Pending' : 'Not Enabled',
    };
    knownRecordIdsRef.current.add(newId);
    setRecords((prev) => [newRec, ...prev]);
    if (isFirestoreConfigured && firebaseUser) {
      saveAdminSubmissionToFirestore(newRec, firebaseUser.uid, {
        formTitle: targetForm?.title,
        departmentName: settings.departmentName,
        universityName: settings.universityName,
      }).catch(reportFirestoreWriteError);
    }
    return newRec;
  };

  const handleUpdateRecord = (updated: FormRecord) => {
    lastLocalRecordEditRef.current.set(updated.id, Date.now());
    const syncedRec: FormRecord = { ...updated, syncState: 'Synced' };
    setRecords((prev) => prev.map((r) => (r.id === syncedRec.id ? syncedRec : r)));
    if (isFirestoreConfigured && firebaseUser) {
      const targetForm = formsRef.current.find((f) => f.id === syncedRec.formId);
      saveAdminSubmissionToFirestore(syncedRec, firebaseUser.uid, {
        formTitle: targetForm?.title,
        departmentName: settings.departmentName,
        universityName: settings.universityName,
      }).catch(reportFirestoreWriteError);
    }
  };

  const handleBulkUpdateRecords = (updatedList: FormRecord[]) => {
    if (updatedList.length === 0) return;
    const nowTs = Date.now();
    const updatedMap = new Map<string, FormRecord>();
    for (const item of updatedList) {
      lastLocalRecordEditRef.current.set(item.id, nowTs);
      updatedMap.set(item.id, { ...item, syncState: 'Synced' });
    }
    setRecords((prev) => prev.map((r) => updatedMap.get(r.id) ?? r));
    if (isFirestoreConfigured && firebaseUser) {
      for (const syncedRec of updatedMap.values()) {
        const targetForm = formsRef.current.find((f) => f.id === syncedRec.formId);
        saveAdminSubmissionToFirestore(syncedRec, firebaseUser.uid, {
          formTitle: targetForm?.title,
          departmentName: settings.departmentName,
          universityName: settings.universityName,
        }).catch(reportFirestoreWriteError);
      }
    }
  };

  const handleDeleteRecords = (recordIds: string[]) => {
    const removed = records.filter((r) => recordIds.includes(r.id));
    setRecords((prev) => prev.filter((r) => !recordIds.includes(r.id)));
    if (isFirestoreConfigured && firebaseUser) {
      deleteAdminSubmissionsFromFirestore(recordIds).catch(reportFirestoreWriteError);
    }
    showToast(`Deleted ${removed.length} record(s).`, 'info', () => {
      setRecords((prev) => [...removed, ...prev]);
      if (isFirestoreConfigured && firebaseUser) {
        for (const rec of removed) {
          const targetForm = formsRef.current.find((f) => f.id === rec.formId);
          saveAdminSubmissionToFirestore(rec, firebaseUser.uid, {
            formTitle: targetForm?.title,
            departmentName: settings.departmentName,
            universityName: settings.universityName,
          }).catch(reportFirestoreWriteError);
        }
      }
      showToast(`Restored ${removed.length} record(s).`, 'success');
    });
  };

  const handleAddContact = (contact: DeptContact) => {
    const normalizedPhone = normalizePhoneForWhatsApp(contact.whatsapp);
    updateDismissedAutoContactKeys([], [contact.id, normalizedPhone]);
    setContacts((prev) => [contact, ...prev]);
    if (isFirestoreConfigured && firebaseUser) {
      saveContactToFirestore(contact, firebaseUser.uid).catch(reportFirestoreWriteError);
    }
  };

  const handleUpdateContact = (updated: DeptContact) => {
    setContacts((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    if (isFirestoreConfigured && firebaseUser) {
      saveContactToFirestore(updated, firebaseUser.uid).catch(reportFirestoreWriteError);
    }
  };

  const handleDeleteContact = (id: string) => {
    const existing = contacts.find((c) => c.id === id);
    const normalizedPhone = existing ? normalizePhoneForWhatsApp(existing.whatsapp) : '';
    updateDismissedAutoContactKeys([id, normalizedPhone]);
    setContacts((prev) => prev.filter((c) => c.id !== id));
    if (isFirestoreConfigured && firebaseUser) {
      deleteContactFromFirestore(id).catch(reportFirestoreWriteError);
    }
    showToast('Removed contact from directory.', 'info');
  };

  // Automatically save participant phone numbers & emails from form records into Tools -> Contacts & Share
  useEffect(() => {
    if (!session || hydratedWorkspaceIdRef.current !== session.workspaceId || records.length === 0) {
      return;
    }
    const formMap = new Map(forms.map((f) => [f.id, f]));
    const dismissed = readDismissedAutoContactKeys();
    const existingIds = new Set(contacts.map((c) => c.id));
    const existingPhones = new Set(
      contacts.map((c) => normalizePhoneForWhatsApp(c.whatsapp)).filter(Boolean)
    );

    const newContacts: DeptContact[] = [];
    for (const rec of records) {
      const candidate = buildContactFromRecord(rec, formMap.get(rec.formId) || null);
      if (!candidate) continue;
      const digits = normalizePhoneForWhatsApp(candidate.whatsapp);
      if (
        existingIds.has(candidate.id) ||
        (digits && existingPhones.has(digits)) ||
        dismissed.has(candidate.id) ||
        (digits && dismissed.has(digits))
      ) {
        continue;
      }
      existingIds.add(candidate.id);
      if (digits) existingPhones.add(digits);
      newContacts.push(candidate);
    }

    if (newContacts.length === 0) return;

    setContacts((prev) => {
      const prevIds = new Set(prev.map((c) => c.id));
      const prevPhones = new Set(
        prev.map((c) => normalizePhoneForWhatsApp(c.whatsapp)).filter(Boolean)
      );
      const uniqueAdditions = newContacts.filter((c) => {
        const digits = normalizePhoneForWhatsApp(c.whatsapp);
        return !prevIds.has(c.id) && (!digits || !prevPhones.has(digits));
      });
      return uniqueAdditions.length > 0 ? [...uniqueAdditions, ...prev] : prev;
    });

    if (isFirestoreConfigured && firebaseUser) {
      for (const c of newContacts) {
        if (syncedAutoContactIdsRef.current.has(c.id)) continue;
        syncedAutoContactIdsRef.current.add(c.id);
        saveContactToFirestore(c, firebaseUser.uid).catch(reportFirestoreWriteError);
      }
    }
  }, [records, forms, contacts, session, firebaseUser, reportFirestoreWriteError]);

  const handleAddNote = (note: DeptNote) => {
    setNotes((prev) => [note, ...prev]);
    if (isFirestoreConfigured && firebaseUser) {
      saveNoteToFirestore(note, firebaseUser.uid).catch(reportFirestoreWriteError);
    }
  };

  const handleUpdateNote = (updated: DeptNote) => {
    const stamped = { ...updated, updatedAt: new Date().toISOString() };
    setNotes((prev) => prev.map((n) => (n.id === stamped.id ? stamped : n)));
    if (isFirestoreConfigured && firebaseUser) {
      saveNoteToFirestore(stamped, firebaseUser.uid).catch(reportFirestoreWriteError);
    }
  };

  const handleDeleteNote = (id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
    if (isFirestoreConfigured && firebaseUser) {
      deleteNoteFromFirestore(id).catch(reportFirestoreWriteError);
    }
    showToast('Deleted note.', 'info');
  };

  // Backup Export / Import
  const handleExportBackup = () => {
    const backup: AppStateBackup = {
      version: 2,
      exportedAt: new Date().toISOString(),
      workspaceName: `${settings.universityName} - ${settings.departmentName}`,
      forms,
      records,
      contacts,
      notes,
      settings,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const fileName = `orgos_backup_${new Date().toISOString().slice(0, 10)}.json`;
    void saveOrShareBlob(blob, fileName, 'Workspace JSON Backup');
    showToast('Exported complete workspace JSON backup.', 'success');
  };

  const handleImportBackup = (jsonText: string) => {
    try {
      const parsed = parseBackupJson(jsonText);
      setForms(parsed.forms);
      setRecords(parsed.records);
      setContacts(parsed.contacts);
      setNotes(parsed.notes);
      setSettings({ ...DEFAULT_SETTINGS, ...parsed.settings });
      setSelectedFormId(parsed.forms[0]?.id || '');
      showToast('Restored workspace data from JSON backup.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid backup file.', 'error');
    }
  };

  // Quick Global Search Matches
  const quickSearchResults = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return { forms: [], records: [], contacts: [] };
    return {
      forms: forms.filter((f) => f.title.toLowerCase().includes(q)).slice(0, 3),
      records: records
        .filter((r) => Object.values(r.data).join(' ').toLowerCase().includes(q))
        .slice(0, 4),
      contacts: contacts
        .filter((c) => `${c.name} ${c.role}`.toLowerCase().includes(q))
        .slice(0, 3),
    };
  }, [globalSearch, forms, records, contacts]);

  // === Boot Loader ===
  if (booting) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="rounded-2xl bg-white border border-slate-200 px-6 py-5 shadow-xs flex items-center gap-3">
          <Loader2 className="w-5 h-5 text-[var(--brand-primary)] animate-spin" />
          <span className="text-sm font-semibold text-slate-700">Loading workspace storage…</span>
        </div>
      </div>
    );
  }

  // === Public QR Verification Pass Screen (?verify=<recordId>&code=<code>&org=<wsId>) ===
  if (verifyParams) {
    const wsData = verifyResolved?.workspaceData;
    const matchedRecord = verifyResolved?.record || null;
    const matchedForm = verifyResolved?.form || null;
    const verifySettings = wsData ? { ...DEFAULT_SETTINGS, ...wsData.settings } : settings;
    const expectedCode = matchedRecord
      ? getRecordVerificationCode(matchedRecord, verifySettings.refPrefix)
      : '';
    const codeValid =
      Boolean(matchedRecord) &&
      (!verifyParams.code || verifyParams.code.toUpperCase() === expectedCode.toUpperCase());

    return (
      <BrandingProvider settings={verifySettings} onUpdateSettings={() => {}}>
        <div className="min-h-screen bg-[#F8FAFC] py-8 px-4">
          <div className="max-w-xl mx-auto rounded-[28px] bg-white border border-slate-200 shadow-lg overflow-hidden">
            <div className="h-2 bg-[var(--brand-primary)]" />
            <div className="p-6 space-y-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative w-12 h-12 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] p-1 flex items-center justify-center shrink-0">
                    <img
                      src={verifySettings.universityLogoDataUrl || verifySettings.logoDataUrl}
                      alt={`${verifySettings.universityName} logo`}
                      className="w-full h-full object-contain"
                    />
                    {verifySettings.logoDataUrl &&
                      verifySettings.universityLogoDataUrl &&
                      verifySettings.logoDataUrl !== verifySettings.universityLogoDataUrl && (
                        <img
                          src={verifySettings.logoDataUrl}
                          alt={`${verifySettings.departmentName} crest`}
                          className="w-5 h-5 rounded-full bg-white border border-slate-200 p-0.5 object-contain absolute -bottom-1 -right-1 shadow-xs"
                        />
                      )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold text-[var(--brand-text-on-soft)] truncate">
                      {verifySettings.universityName}
                    </p>
                    <h1 className="text-base sm:text-lg font-bold text-slate-900 truncate">
                      {verifySettings.departmentName}
                    </h1>
                  </div>
                </div>
              </div>

              {matchedRecord && matchedForm && codeValid ? (
                <div className="space-y-4">
                  <div className="rounded-2xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] p-4 flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[var(--brand-primary)] text-white flex items-center justify-center shrink-0">
                      <ShieldCheck className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900">
                        Official Entry Verified ({matchedRecord.status})
                      </p>
                      <p className="text-xs font-mono-tabular text-[var(--brand-text-on-soft)] truncate">
                        {expectedCode}
                      </p>
                    </div>
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-slate-500">Event / Form</p>
                    <p className="text-base font-bold text-slate-900">{matchedForm.title}</p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {matchedForm.venue}
                      {matchedForm.deadline ? ` · ${matchedForm.deadline}` : ''}
                    </p>
                  </div>

                  {matchedRecord.certificateId && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                        <Award className="w-4 h-4 text-[var(--brand-primary)]" />
                        Certificate ID
                      </span>
                      <span className="font-mono-tabular font-bold text-slate-900">
                        {matchedRecord.certificateId}
                      </span>
                    </div>
                  )}

                  {matchedRecord.attachments && matchedRecord.attachments.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {matchedRecord.attachments.map((att) => (
                        <img
                          key={att.id}
                          src={att.dataUrl}
                          alt={att.name}
                          className="w-20 h-20 rounded-2xl object-cover border border-slate-200"
                        />
                      ))}
                    </div>
                  )}

                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {matchedForm.fields.map((f) => (
                      <div key={f.id} className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2">
                        <dt className="text-[11px] text-slate-500">{f.label}</dt>
                        <dd className="text-xs font-semibold text-slate-900 mt-0.5">
                          {matchedRecord.data[f.id] || '—'}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        void downloadEntryVerificationPng(
                          matchedForm,
                          matchedRecord,
                          verifySettings,
                          window.location.origin
                        )
                      }
                      className="w-full min-h-[46px] rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <Download className="w-4 h-4" />
                      Download Badge (PNG)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void downloadEntryVerificationPdf(
                          matchedForm,
                          matchedRecord,
                          verifySettings,
                          window.location.origin
                        )
                      }
                      className="w-full min-h-[46px] rounded-2xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <Download className="w-4 h-4" />
                      Download Pass (PDF)
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl bg-red-50 border border-red-200 p-5 text-center space-y-2">
                  <p className="text-sm font-bold text-red-800">Verification Entry Not Found</p>
                  <p className="text-xs text-red-700">
                    This QR verification code could not be matched to an active entry on this device.
                  </p>
                </div>
              )}
              <footer className="pt-3 border-t border-slate-100">
                <StudioCreditBadge context="badge" align="center" />
              </footer>
            </div>
          </div>
        </div>
      </BrandingProvider>
    );
  }

  // === Public Standalone Fillable Form Screen (?form=<id>&org=<wsId>) ===
  if (publicParams) {
    const publicWs = publicResolved?.workspaceData;
    const publicForm = publicResolved?.form || null;
    const publicSettings = publicWs ? { ...DEFAULT_SETTINGS, ...publicWs.settings } : settings;
    const publicFormRecords =
      publicWs && publicForm ? publicWs.records.filter((r) => r.formId === publicForm.id) : [];
    const publicQuotaCounts = publicForm
      ? computeQuotaCounts(publicForm, publicFormRecords, publicForm.liveQuotaCounts)
      : null;
    const effectivePublicCount = publicResolved?.fromServer
      ? Math.max(
          publicResolved.serverSubmissionCount ?? 0,
          publicQuotaCounts?.total ?? 0,
          publicFormRecords.length
        )
      : Math.max(publicQuotaCounts?.total ?? 0, publicFormRecords.length);
    const availability = publicForm
      ? evaluateFormAvailability(
          publicForm,
          publicResolved?.fromServer && effectivePublicCount > publicFormRecords.length
            ? Array.from({ length: effectivePublicCount }, (_, i) => ({
                id: `cnt-${i}`,
                formId: publicForm.id,
                submittedAt: '',
                status: 'Pending' as const,
                syncState: 'Synced' as const,
                data: {},
              }))
            : publicFormRecords,
          Date.now(),
          publicQuotaCounts
        )
      : null;
    const publicQuotaEval = publicForm
      ? evaluateQuotaForSubmission(publicForm, publicValues, publicFormRecords, publicQuotaCounts)
      : null;
    const publicQuotaActive = Boolean(publicForm && hasAnyActiveQuota(publicForm));
    const publicQuotaFieldIds = publicForm
      ? resolveQuotaFieldIds(publicForm)
      : { departmentFieldId: null, universityFieldId: null };
    const publicQuotaCfg = publicForm ? normalizeFormQuotaConfig(publicForm.quotaConfig) : null;
    const publicDeptQuotaRows =
      publicForm && publicQuotaActive
        ? buildQuotaSummaryRows(publicForm, publicFormRecords, 'department', publicQuotaCounts)
        : [];
    const publicUniQuotaRows =
      publicForm && publicQuotaActive
        ? buildQuotaSummaryRows(publicForm, publicFormRecords, 'university', publicQuotaCounts)
        : [];

    const handlePublicSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!publicWs || !publicForm || !availability?.canAccept) return;

      const errs = validateRecordInput(publicForm, publicValues);
      if (Object.keys(errs).length > 0) {
        setPublicErrors(errs);
        return;
      }
      setPublicErrors({});

      const latestQuotaCheck = evaluateQuotaForSubmission(
        publicForm,
        publicValues,
        publicFormRecords,
        publicQuotaCounts
      );
      if (!latestQuotaCheck.allowed) {
        setPublicDuplicateError(
          latestQuotaCheck.message ||
            'Seat limit reached for your selected department or university (first-come, first-served).'
        );
        return;
      }

      if (!publicResolved?.fromServer) {
        const dupCheck = checkDuplicateSubmission(publicForm, publicValues, publicFormRecords);
        if (dupCheck.isDuplicate) {
          setPublicDuplicateError(
            `A submission with the same ${dupCheck.fieldLabel || 'identifier'} (${dupCheck.matchedValue}) already exists for this form.`
          );
          return;
        }
      }
      setPublicDuplicateError('');
      setPublicSubmitting(true);

      try {
        // Fresh pre-submit live quota check to prevent race conditions when the last seat fills while a student is typing
        if (publicQuotaActive) {
          let freshSnapshot = publicQuotaCounts;
          if (isFirestoreConfigured) {
            try {
              const latestDoc = await fetchPublicFormFromFirestore(publicForm.id);
              if (latestDoc?.form?.liveQuotaCounts) {
                freshSnapshot = computeQuotaCounts(
                  latestDoc.form,
                  publicFormRecords,
                  latestDoc.form.liveQuotaCounts
                );
              }
            } catch {
              // Continue to server check
            }
          }
          try {
            const freshSrvRes = await fetch(
              `/api/public-forms/${encodeURIComponent(publicForm.id)}?optional=1${
                publicWs.workspaceId ? `&orgId=${encodeURIComponent(publicWs.workspaceId)}` : ''
              }`
            );
            if (freshSrvRes.ok) {
              const srvJson = (await freshSrvRes.json()) as {
                quotaCounts?: DeptForm['liveQuotaCounts'];
              };
              if (srvJson.quotaCounts) {
                freshSnapshot = computeQuotaCounts(
                  { ...publicForm, liveQuotaCounts: freshSnapshot || undefined },
                  publicFormRecords,
                  srvJson.quotaCounts
                );
              }
            }
          } catch {
            // Non-blocking
          }

          const freshQuotaEval = evaluateQuotaForSubmission(
            publicForm,
            publicValues,
            publicFormRecords,
            freshSnapshot
          );
          if (!freshQuotaEval.allowed) {
            if (freshSnapshot) {
              setPublicResolved({
                workspaceData: publicWs,
                form: { ...publicForm, liveQuotaCounts: freshSnapshot },
                fromServer: publicResolved?.fromServer,
                serverSubmissionCount: Math.max(effectivePublicCount, freshSnapshot.total),
              });
            }
            setPublicDuplicateError(
              freshQuotaEval.message ||
                'Seat limit reached for your selected department or university (first-come, first-served).'
            );
            return;
          }
        }

        let createdRecord: FormRecord | null = null;
        const nextServerCount = effectivePublicCount + 1;
        let firestoreSubmitError: string | null = null;

        const combinedAttachments: RecordAttachment[] = [
          ...Object.values(publicFieldAttachments),
          ...publicAttachments,
        ];

        // Submit 100% directly LIVE to Firebase Firestore so mobile/external submissions stream instantaneously to the admin dashboard
        if (isFirestoreConfigured) {
          try {
            createdRecord = await submitPublicFormToFirestore({
              form: publicForm,
              data: publicValues,
              attachments: combinedAttachments.length > 0 ? combinedAttachments : undefined,
              refPrefix: publicSettings.refPrefix,
              branding: extractPublicBranding(publicSettings),
            });
          } catch (err) {
            const rawMsg = err instanceof Error ? err.message : '';
            firestoreSubmitError = /permission|insufficient/i.test(rawMsg)
              ? 'This form cannot accept live submissions until the admin publishes the cloud access rules.'
              : rawMsg || 'Unable to save submission to live cloud storage.';
          }
        } else {
          firestoreSubmitError = 'Live cloud storage is not configured for submissions.';
        }

        // Never silently fake a local-only save when live cloud submission failed
        if (!createdRecord) {
          setPublicDuplicateError(
            firestoreSubmitError ||
              'Could not submit your response live to the department cloud workspace. Please check your internet connection and try again.'
          );
          return;
        }

        // Non-blocking mirror to app server so live quota counters increment immediately even while Admin tab is closed
        void fetch(`/api/public-forms/${encodeURIComponent(publicForm.id)}/submissions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orgId: publicWs.workspaceId,
            data: publicValues,
          }),
        }).catch(() => {});

        const verificationCode =
          createdRecord.verificationCode ||
          getRecordVerificationCode(
            { id: createdRecord.id, formId: publicForm.id },
            publicSettings.refPrefix
          );

        let certNote = '';
        if (publicForm.certificateConfig?.enabled && publicForm.certificateConfig?.autoSendOnSubmit) {
          const dispatchRes = await dispatchParticipantCertificate({
            form: publicForm,
            record: createdRecord,
            settings: publicSettings,
            origin: window.location.origin,
          });
          createdRecord = {
            ...createdRecord,
            certificateStatus: dispatchRes.status,
            certificateId: dispatchRes.certificateId,
            certificateSentAt: dispatchRes.status === 'Sent' ? new Date().toISOString() : undefined,
            certificateError: dispatchRes.error,
          };
          certNote =
            dispatchRes.status === 'Sent'
              ? `Your personalized certificate (${dispatchRes.certificateId}) has been emailed to ${dispatchRes.recipientEmail}.`
              : `Your registration is recorded! Certificate (${dispatchRes.certificateId}) is queued for coordinator dispatch.`;
        }

        // Also update local IndexedDB workspace only if it already exists on this device (avoids clobbering on visitor browser)
        const existingLocalWs = await OrgDB.getWorkspaceData(publicWs.workspaceId).catch(() => null);
        if (existingLocalWs) {
          const { merged } = mergeIncomingRecords(existingLocalWs.records || [], [createdRecord]);
          const existingContacts = existingLocalWs.contacts || [];
          const autoContact = buildContactFromRecord(createdRecord, publicForm);
          const autoPhone = autoContact ? normalizePhoneForWhatsApp(autoContact.whatsapp) : '';
          const alreadyHasContact =
            !autoContact ||
            existingContacts.some(
              (c) =>
                c.id === autoContact.id ||
                (autoPhone && normalizePhoneForWhatsApp(c.whatsapp) === autoPhone)
            );
          const mergedContacts =
            autoContact && !alreadyHasContact ? [autoContact, ...existingContacts] : existingContacts;
          const updatedLocalWs: WorkspacePersistedData = {
            ...existingLocalWs,
            records: merged,
            contacts: mergedContacts,
            updatedAt: new Date().toISOString(),
          };
          await OrgDB.saveWorkspaceData(updatedLocalWs).catch(() => {});
          if (session && session.workspaceId === publicWs.workspaceId) {
            setRecords(merged);
            setContacts(mergedContacts);
          }
        }

        const updatedPublicWs: WorkspacePersistedData = {
          ...publicWs,
          records: [createdRecord, ...publicWs.records],
          updatedAt: new Date().toISOString(),
        };
        const updatedPublicQuotaCounts = computeQuotaCounts(
          publicForm,
          [createdRecord, ...publicFormRecords],
          publicQuotaCounts
        );
        setPublicResolved({
          workspaceData: updatedPublicWs,
          form: { ...publicForm, liveQuotaCounts: updatedPublicQuotaCounts },
          fromServer: publicResolved?.fromServer,
          serverSubmissionCount: nextServerCount,
        });

        setPublicSubmitOutcome({
          recordId: createdRecord.id,
          record: createdRecord,
          verificationCode,
          certificateStatus: createdRecord.certificateStatus,
          certificateNote: certNote,
        });

        // Automatically generate and download the participant's official Verification Badge in BOTH PNG and PDF
        const finalRecordForBadge = createdRecord;
        void (async () => {
          try {
            const pngBadge = await buildEntryVerificationPng(
              publicForm,
              finalRecordForBadge,
              publicSettings,
              window.location.origin
            );
            setPublicBadgePreviewUrl(pngBadge.dataUrl);
            await saveOrShareBlob(
              pngBadge.blob,
              pngBadge.fileName,
              `${publicForm.title} Verification Badge`
            );
          } catch {
            // Non-blocking: manual download buttons remain available
          }
          window.setTimeout(() => {
            void downloadEntryVerificationPdf(
              publicForm,
              finalRecordForBadge,
              publicSettings,
              window.location.origin
            ).catch(() => {
              // Non-blocking: manual download buttons remain available
            });
          }, 450);
        })();
      } finally {
        setPublicSubmitting(false);
      }
    };

    const metaSegments = [
      publicForm?.venue ? `Venue: ${publicForm.venue}` : null,
      publicForm?.deadline ? `Deadline: ${publicForm.deadline}` : null,
      publicForm?.maxResponses
        ? `Seats: ${effectivePublicCount} / ${publicForm.maxResponses}`
        : null,
    ].filter(Boolean) as string[];

    return (
      <BrandingProvider settings={publicSettings} onUpdateSettings={() => {}}>
        <div className="min-h-screen bg-[#F4F7FB] py-8 sm:py-12 px-4">
          <div className="max-w-2xl mx-auto rounded-[28px] bg-white border border-slate-200/90 shadow-sm overflow-hidden">
            <div className="h-2 bg-[var(--brand-primary)]" />

            {/* Clean Institutional Header (Admin Suite button removed) */}
            <div className="px-6 sm:px-8 pt-6 pb-5 border-b border-slate-100 flex items-center gap-3.5">
              <div className="relative w-12 h-12 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] p-1.5 flex items-center justify-center shrink-0">
                <img
                  src={publicSettings.universityLogoDataUrl || publicSettings.logoDataUrl}
                  alt={`${publicSettings.universityName} logo`}
                  className="w-full h-full object-contain"
                />
                {publicSettings.logoDataUrl &&
                  publicSettings.universityLogoDataUrl &&
                  publicSettings.logoDataUrl !== publicSettings.universityLogoDataUrl && (
                    <img
                      src={publicSettings.logoDataUrl}
                      alt={`${publicSettings.departmentName} crest`}
                      className="w-5 h-5 rounded-full bg-white border border-slate-200 p-0.5 object-contain absolute -bottom-1 -right-1 shadow-xs"
                    />
                  )}
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-bold tracking-wide uppercase text-[var(--brand-text-on-soft)] truncate">
                  {publicSettings.universityName}
                </p>
                <p className="text-sm font-semibold text-slate-700 truncate mt-0.5">
                  {publicSettings.departmentName}
                </p>
              </div>
            </div>

            <div className="p-6 sm:p-8 space-y-6">
              {!publicForm ? (
                <div className="rounded-2xl bg-red-50 border border-red-200 p-6 text-center space-y-2">
                  <p className="text-sm font-bold text-red-800">Form Not Found</p>
                  <p className="text-xs text-red-700">
                    This registration form link is unavailable or belongs to another workspace.
                  </p>
                </div>
              ) : (
                <>
                  <header className="space-y-2">
                    <h1 className="font-display text-2xl sm:text-[26px] font-extrabold tracking-tight text-slate-900 leading-snug">
                      {publicForm.title}
                    </h1>
                    {publicForm.description && (
                      <p className="text-sm text-slate-600 leading-relaxed">
                        {publicForm.description}
                      </p>
                    )}
                    {metaSegments.length > 0 && (
                      <p className="pt-1 text-xs font-medium text-slate-500 font-mono-tabular flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        {metaSegments.map((seg, i) => (
                          <React.Fragment key={seg}>
                            {i > 0 && (
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                            )}
                            <span>{seg}</span>
                          </React.Fragment>
                        ))}
                      </p>
                    )}
                    {publicForm.paymentConfig?.enabled && (
                      <div
                        data-testid="public-form-fee-banner"
                        className="mt-2 rounded-2xl border border-emerald-200/90 bg-emerald-50/75 px-4 py-3 text-xs space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-emerald-950">
                            Event Participation Fee:{' '}
                            <span className="font-mono-tabular">
                              {publicForm.paymentConfig.amount > 0
                                ? `${publicForm.paymentConfig.currency || 'PKR'} ${publicForm.paymentConfig.amount.toLocaleString('en-US')}`
                                : 'Confirmed by Coordinator'}
                            </span>
                          </span>
                          {publicForm.paymentConfig.refundable && (
                            <span className="px-2 py-0.5 rounded-lg bg-sky-100 text-sky-900 font-semibold text-[11px]">
                              Refundable via University Fund
                            </span>
                          )}
                        </div>
                        {publicForm.paymentConfig.instructions && (
                          <p className="text-[11.5px] text-emerald-900/90 leading-relaxed">
                            {publicForm.paymentConfig.instructions}
                          </p>
                        )}
                      </div>
                    )}
                    {publicQuotaActive && publicQuotaCfg && (
                      <div
                        data-testid="public-form-quota-banner"
                        className="mt-2 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/60 px-4 py-3 text-xs space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-slate-900">
                            First-Come, First-Served Seat Quotas
                          </span>
                          <span className="text-[11px] font-medium text-slate-600">
                            {[
                              publicQuotaCfg.enforceDepartment &&
                              publicQuotaCfg.defaultDepartmentLimit
                                ? `Max ${publicQuotaCfg.defaultDepartmentLimit} / Dept`
                                : publicQuotaCfg.enforceDepartment
                                  ? 'Per-Department Caps'
                                  : null,
                              publicQuotaCfg.enforceUniversity &&
                              publicQuotaCfg.defaultUniversityLimit
                                ? `Max ${publicQuotaCfg.defaultUniversityLimit} / Univ`
                                : publicQuotaCfg.enforceUniversity
                                  ? 'Per-University Caps'
                                  : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </div>
                        {(publicDeptQuotaRows.length > 0 || publicUniQuotaRows.length > 0) && (
                          <div className="flex flex-wrap gap-1.5">
                            {[...publicDeptQuotaRows, ...publicUniQuotaRows]
                              .slice(0, 10)
                              .map((row) => (
                                <span
                                  key={`${row.dimension}-${row.normalizedKey}`}
                                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11px] font-medium ${
                                    row.full
                                      ? 'border-red-200 bg-red-50 text-red-700'
                                      : 'border-slate-200 bg-white text-slate-700'
                                  }`}
                                >
                                  <span className="truncate max-w-[160px]">{row.name}</span>
                                  <span className="font-mono-tabular font-bold">
                                    {row.full
                                      ? 'FULL'
                                      : `${row.used}/${row.limit ?? '∞'}`}
                                  </span>
                                </span>
                              ))}
                          </div>
                        )}
                      </div>
                    )}
                  </header>

                  {publicSubmitOutcome ? (
                    <div
                      data-testid="public-submit-receipt"
                      className="rounded-2xl bg-[var(--brand-soft-bg)]/70 border border-[var(--brand-border)] p-5 sm:p-6 space-y-5"
                    >
                      <div className="text-center space-y-1.5">
                        <CheckCircle2 className="w-11 h-11 text-[var(--brand-primary)] mx-auto" />
                        <p className="text-lg font-bold text-slate-900">Registration Confirmed</p>
                        <p className="text-xs text-slate-700">
                          Your entry has been saved live by{' '}
                          <strong>{publicSettings.departmentName}</strong>.
                        </p>
                        <p className="text-xs font-mono-tabular font-bold text-[var(--brand-text-on-soft)] pt-0.5">
                          Verification Reference: {publicSubmitOutcome.verificationCode}
                        </p>
                        <p className="text-[11px] font-medium text-emerald-700 pt-1">
                          Your official Verification Badge (PNG &amp; PDF) has been downloaded automatically.
                        </p>
                      </div>

                      {/* Official Verification Badge Live Preview */}
                      {publicBadgePreviewUrl && (
                        <div className="rounded-2xl bg-white border border-slate-200 p-3 shadow-xs">
                          <img
                            src={publicBadgePreviewUrl}
                            alt={`Verification badge ${publicSubmitOutcome.verificationCode}`}
                            className="w-full max-w-sm mx-auto rounded-xl border border-slate-100"
                          />
                        </div>
                      )}

                      {/* Primary Verification Badge Re-Download Controls (PNG + PDF) */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          disabled={publicBadgeDownloading !== null}
                          onClick={async () => {
                            setPublicBadgeDownloading('png');
                            try {
                              const res = await downloadEntryVerificationPng(
                                publicForm,
                                publicSubmitOutcome.record,
                                publicSettings,
                                window.location.origin
                              );
                              setPublicBadgePreviewUrl(res.dataUrl);
                            } finally {
                              setPublicBadgeDownloading(null);
                            }
                          }}
                          className="min-h-[44px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                        >
                          <Download className="w-4 h-4" />
                          {publicBadgeDownloading === 'png'
                            ? 'Preparing PNG…'
                            : 'Download Verification Badge (PNG)'}
                        </button>
                        <button
                          type="button"
                          disabled={publicBadgeDownloading !== null}
                          onClick={async () => {
                            setPublicBadgeDownloading('pdf');
                            try {
                              await downloadEntryVerificationPdf(
                                publicForm,
                                publicSubmitOutcome.record,
                                publicSettings,
                                window.location.origin
                              );
                            } finally {
                              setPublicBadgeDownloading(null);
                            }
                          }}
                          className="min-h-[44px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                        >
                          <Download className="w-4 h-4" />
                          {publicBadgeDownloading === 'pdf'
                            ? 'Preparing PDF…'
                            : 'Download Verification Pass (PDF)'}
                        </button>
                      </div>

                      {/* Candidate Submitted Record Summary */}
                      <div className="rounded-xl bg-white border border-slate-200 p-4 text-left space-y-2.5">
                        <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                          <span className="text-xs font-bold text-slate-900">Your Submitted Record</span>
                          <span className="text-[11px] font-mono-tabular text-slate-500">
                            {new Date(publicSubmitOutcome.record.submittedAt).toLocaleString()}
                          </span>
                        </div>
                        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                          {publicForm.fields.map((field) => (
                            <div key={field.id} className="rounded-lg bg-slate-50 px-3 py-2">
                              <dt className="text-[11px] text-slate-500 font-medium">{field.label}</dt>
                              <dd className="text-slate-900 font-semibold mt-0.5 break-words">
                                {publicSubmitOutcome.record.data[field.id] || '—'}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </div>

                      {publicSubmitOutcome.certificateNote && (
                        <p className="text-xs text-slate-700 bg-white/90 rounded-xl px-3.5 py-2.5 border border-[var(--brand-border)] text-center">
                          {publicSubmitOutcome.certificateNote}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {publicForm.certificateConfig?.enabled && (
                          <>
                            <button
                              type="button"
                              disabled={publicCertDownloading !== null}
                              onClick={async () => {
                                setPublicCertDownloading('pdf');
                                try {
                                  const certCfg = normalizeCertificateConfig(
                                    publicForm.certificateConfig ||
                                      createDefaultCertificateConfig(publicForm, publicSettings)
                                  );
                                  await downloadCertificatePdf({
                                    form: publicForm,
                                    record: publicSubmitOutcome.record,
                                    settings: publicSettings,
                                    config: certCfg,
                                    origin: window.location.origin,
                                  });
                                } finally {
                                  setPublicCertDownloading(null);
                                }
                              }}
                              className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <Award className="w-4 h-4 text-[var(--brand-primary)]" />
                              {publicCertDownloading === 'pdf'
                                ? 'Preparing PDF…'
                                : 'Certificate (PDF)'}
                            </button>
                            <button
                              type="button"
                              disabled={publicCertDownloading !== null}
                              onClick={async () => {
                                setPublicCertDownloading('png');
                                try {
                                  const certCfg = normalizeCertificateConfig(
                                    publicForm.certificateConfig ||
                                      createDefaultCertificateConfig(publicForm, publicSettings)
                                  );
                                  await downloadCertificatePng({
                                    form: publicForm,
                                    record: publicSubmitOutcome.record,
                                    settings: publicSettings,
                                    config: certCfg,
                                    origin: window.location.origin,
                                  });
                                } finally {
                                  setPublicCertDownloading(null);
                                }
                              }}
                              className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <Download className="w-4 h-4" />
                              {publicCertDownloading === 'png' ? 'Preparing PNG…' : 'Certificate (PNG)'}
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setPublicSubmitOutcome(null);
                            setPublicBadgePreviewUrl(null);
                            setPublicValues({});
                            setPublicAttachments([]);
                            setPublicFieldAttachments({});
                          }}
                          className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold whitespace-nowrap"
                        >
                          Submit Another Response
                        </button>
                      </div>
                    </div>
                  ) : availability && !availability.canAccept ? (
                    <div className="rounded-2xl bg-amber-50 border border-amber-200 p-6 text-center space-y-2.5">
                      <AlertCircle className="w-9 h-9 text-amber-600 mx-auto" />
                      <h2 className="text-base font-bold text-amber-950">{availability.title}</h2>
                      <p className="text-xs text-amber-800 max-w-md mx-auto leading-relaxed">
                        {availability.message}
                      </p>
                    </div>
                  ) : (
                    <form onSubmit={handlePublicSubmit} className="space-y-5">
                      {publicDuplicateError && (
                        <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
                          {publicDuplicateError}
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {publicForm.fields.map((field) => {
                          const publicInputId = `public-field-${field.id}`;
                          const isFullWidth =
                            field.type === 'file' ||
                            field.type === 'radio' ||
                            field.type === 'checkbox' ||
                            field.type === 'textarea' ||
                            field.type === 'datetime' ||
                            field.type === 'rating' ||
                            field.type === 'location' ||
                            publicForm.fields.length <= 3;
                          const isGroupInput =
                            field.type === 'radio' ||
                            field.type === 'checkbox' ||
                            field.type === 'rating';
                          const attachedFieldFile = publicFieldAttachments[field.id];

                          return (
                            <div key={field.id} className={isFullWidth ? 'sm:col-span-2' : ''}>
                              <label
                                htmlFor={isGroupInput ? undefined : publicInputId}
                                className="block text-xs font-semibold text-slate-700 mb-1.5"
                              >
                                {field.label || 'Field'}
                                {field.required && <span className="text-red-600 ml-0.5">*</span>}
                              </label>

                              <DynamicFormFieldInput
                                field={field}
                                inputId={publicInputId}
                                value={publicValues[field.id] ?? ''}
                                error={publicErrors[field.id]}
                                defaultVenue={publicForm.venue}
                                attachment={attachedFieldFile}
                                optionStatuses={getFieldQuotaOptionStatuses(
                                  publicForm,
                                  field,
                                  publicFormRecords,
                                  publicQuotaCounts
                                )}
                                onChange={(nextValue) => {
                                  setPublicValues((p) => ({ ...p, [field.id]: nextValue }));
                                  setPublicDuplicateError('');
                                  setPublicErrors((prev) => {
                                    if (!prev[field.id]) return prev;
                                    const next = { ...prev };
                                    delete next[field.id];
                                    return next;
                                  });
                                }}
                                onAttachmentChange={(att) => {
                                  setPublicFieldAttachments((prev) => {
                                    const next = { ...prev };
                                    if (att) {
                                      next[field.id] = att;
                                    } else {
                                      delete next[field.id];
                                    }
                                    return next;
                                  });
                                }}
                                onError={(msg) =>
                                  setPublicErrors((prev) => ({ ...prev, [field.id]: msg }))
                                }
                              />

                              {publicQuotaActive &&
                                field.id === publicQuotaFieldIds.departmentFieldId &&
                                publicQuotaEval?.departmentStatus && (
                                  <p
                                    data-testid="public-dept-quota-status"
                                    className={`text-[11.5px] font-semibold mt-1 ${
                                      publicQuotaEval.departmentStatus.full
                                        ? 'text-red-600'
                                        : 'text-emerald-700'
                                    }`}
                                  >
                                    {publicQuotaEval.departmentStatus.full
                                      ? `Seats Full: All ${publicQuotaEval.departmentStatus.limit} first-come, first-served seats for ${publicQuotaEval.departmentStatus.label} have been filled.`
                                      : `${publicQuotaEval.departmentStatus.label}: ${publicQuotaEval.departmentStatus.remaining} of ${publicQuotaEval.departmentStatus.limit} seats remaining`}
                                  </p>
                                )}

                              {publicQuotaActive &&
                                field.id === publicQuotaFieldIds.universityFieldId &&
                                publicQuotaEval?.universityStatus && (
                                  <p
                                    data-testid="public-uni-quota-status"
                                    className={`text-[11.5px] font-semibold mt-1 ${
                                      publicQuotaEval.universityStatus.full
                                        ? 'text-red-600'
                                        : 'text-emerald-700'
                                    }`}
                                  >
                                    {publicQuotaEval.universityStatus.full
                                      ? `Seats Full: All ${publicQuotaEval.universityStatus.limit} first-come, first-served seats for ${publicQuotaEval.universityStatus.label} have been filled.`
                                      : `${publicQuotaEval.universityStatus.label}: ${publicQuotaEval.universityStatus.remaining} of ${publicQuotaEval.universityStatus.limit} seats remaining`}
                                  </p>
                                )}

                              {publicErrors[field.id] && (
                                <p className="text-xs text-red-600 font-medium mt-1">
                                  {publicErrors[field.id]}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Optional Portrait / Verification Photo Upload */}
                      <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-4 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-xs font-semibold text-slate-800">
                              Participant Photo / ID Screenshot (Optional)
                            </p>
                            <p className="text-[11px] text-slate-500">
                              Included on your auto-downloaded Verification Badge
                            </p>
                          </div>
                          <label className="min-h-[36px] px-3 rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)] text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                            <ImagePlus className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                            Add Image
                            <input
                              type="file"
                              accept="image/*"
                              multiple
                              className="hidden"
                              onChange={async (e) => {
                                const files = e.target.files;
                                if (!files) return;
                                const added: RecordAttachment[] = [];
                                for (const file of Array.from(files).slice(0, 3)) {
                                  try {
                                    added.push(await readAndCompressImage(file, 'photo'));
                                  } catch {
                                    // skip non-image files
                                  }
                                }
                                if (added.length > 0) {
                                  setPublicAttachments((prev) => [...prev, ...added]);
                                }
                              }}
                            />
                          </label>
                        </div>
                        {publicAttachments.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {publicAttachments.map((att) => (
                              <div
                                key={att.id}
                                className="relative w-16 h-16 rounded-xl overflow-hidden border border-slate-200"
                              >
                                <img src={att.dataUrl} alt={att.name} className="w-full h-full object-cover" />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPublicAttachments((prev) => prev.filter((item) => item.id !== att.id))
                                  }
                                  aria-label={`Remove ${att.name}`}
                                  className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-slate-900/75 text-white flex items-center justify-center"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="pt-1 space-y-2">
                        {publicQuotaEval && !publicQuotaEval.allowed && (
                          <div
                            role="alert"
                            data-testid="public-quota-blocked-alert"
                            className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-red-700"
                          >
                            {publicQuotaEval.message}
                          </div>
                        )}
                        <button
                          type="submit"
                          data-testid="public-form-submit-btn"
                          disabled={publicSubmitting || Boolean(publicQuotaEval && !publicQuotaEval.allowed)}
                          className="w-full min-h-[48px] rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-60 text-white text-sm font-semibold shadow-xs transition-colors inline-flex items-center justify-center gap-2"
                        >
                          {publicSubmitting ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              Submitting &amp; Preparing Verification Badge…
                            </>
                          ) : publicQuotaEval && !publicQuotaEval.allowed ? (
                            'Seats Full for Selected Department / University'
                          ) : (
                            'Submit & Download Verification Badge'
                          )}
                        </button>
                        <p className="text-[11px] text-slate-500 text-center">
                          Your official Verification Badge will download automatically in PNG and PDF upon submission.
                        </p>
                      </div>
                    </form>
                  )}
                </>
              )}
              <footer className="pt-3 border-t border-slate-100">
                <StudioCreditBadge
                  context={publicSubmitOutcome ? 'badge' : 'form'}
                  align="center"
                />
              </footer>
            </div>
          </div>
        </div>
      </BrandingProvider>
    );
  }

  const activeWorkspaceId = session?.workspaceId || PRIMARY_WORKSPACE_ID;
  const exportForm = exportFormId ? forms.find((f) => f.id === exportFormId) || null : null;
  const exportFormRecords = exportForm ? records.filter((r) => r.formId === exportForm.id) : [];
  const activeNavLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'Home';
  const searchShortcutLabel =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '')
      ? '⌘K'
      : 'Ctrl K';
  const appShortName = computeUniversityShortName(
    settings.universityName,
    settings.universityShortName
  );
  const universityLogoUrl = settings.universityLogoDataUrl || settings.logoDataUrl;
  const departmentLogoUrl = settings.logoDataUrl || settings.universityLogoDataUrl;
  const appLockEnabled = isAppLockConfigured(settings);

  // === Self-Configured PIN & Fingerprint Biometric Lock Screen ===
  if (locked && appLockEnabled) {
    return (
      <BrandingProvider settings={settings} onUpdateSettings={handleUpdateSettings}>
        <PinLockOverlay
          settings={settings}
          appShortName={appShortName}
          universityLogoUrl={universityLogoUrl}
          departmentLogoUrl={departmentLogoUrl}
          onUnlock={() => setLocked(false)}
        />
      </BrandingProvider>
    );
  }

  // === Wait for Firebase Auth check before revealing admin workspace ===
  if (!firebaseAuthReady) {
    return (
      <div className="min-h-screen bg-[#F3F5F9] flex items-center justify-center p-6">
        <div className="rounded-2xl bg-white border border-slate-200 px-6 py-5 shadow-xs flex items-center gap-3">
          <Loader2 className="w-5 h-5 text-[var(--brand-primary)] animate-spin" />
          <span className="text-sm font-semibold text-slate-700">Checking authentication…</span>
        </div>
      </div>
    );
  }

  // === Protected Admin & Delegated Staff Login Gate (Same Login Page, Two Sections) ===
  const showLoginGate =
    !staffSession && ((!firebaseUser && !isLocalAutostart) || loginOverlaySection !== null);

  if (showLoginGate) {
    return (
      <BrandingProvider settings={settings} onUpdateSettings={handleUpdateSettings}>
        <SignInGate
          settings={settings}
          appShortName={appShortName}
          universityLogoUrl={universityLogoUrl}
          isSigningIn={isFirebaseSigningIn || isSigningIn}
          authError={firebaseAuthError}
          initialSection={loginOverlaySection || 'admin'}
          staffNotice={staffForcedLogoutNotice}
          onClearStaffNotice={() => setStaffForcedLogoutNotice(null)}
          onLogin={async (emailVal, passVal) => {
            if (isLocalAutostart && loginOverlaySection !== null) {
              setLoginOverlaySection(null);
              return;
            }
            await handleEmailPasswordLogin(emailVal, passVal);
            setLoginOverlaySection(null);
          }}
          onStaffLogin={handleStaffLogin}
          onClearError={clearFirebaseAuthError}
        />
      </BrandingProvider>
    );
  }

  const isStaffPortal = Boolean(staffSession);
  const activeStaffRoleDef = staffSession ? STAFF_ROLE_DEFINITIONS[staffSession.role] : null;
  const staffScopedForms = staffSession
    ? forms.filter((f) => canStaffAccessForm(staffSession.assignedFormIds, f.id))
    : forms;
  const staffScopedAttendanceRecords = staffSession
    ? records
        .filter((r) => canStaffAccessForm(staffSession.assignedFormIds, r.formId))
        .map((r) =>
          sanitizeRecordForAttendanceRole(
            r,
            forms.find((f) => f.id === r.formId),
            settings.departmentName,
            settings.refPrefix
          )
        )
    : records;

  const handleStaffAttendanceRecordUpdate = (updatedMinimal: FormRecord) => {
    const realRecord = recordsRef.current.find((r) => r.id === updatedMinimal.id);
    if (!realRecord) return;
    const nextAttendance = getRecordAttendance(updatedMinimal);
    const updatedRealRecord = applyRecordAttendance(
      realRecord,
      nextAttendance.status,
      nextAttendance.method || 'manual',
      nextAttendance.checkedInAt || new Date().toISOString()
    );
    handleUpdateRecord(updatedRealRecord);
    const activeStaff = staffSessionRef.current;
    if (activeStaff?.accessId && isFirestoreConfigured) {
      void writeStaffActionToFirestore({
        accessId: activeStaff.accessId,
        actorId: activeStaff.staffId,
        actorUsername: activeStaff.username,
        actionType: 'attendance_mark',
        recordId: realRecord.id,
        formId: realRecord.formId,
        attendanceStatus: nextAttendance.status,
        attendanceMethod: nextAttendance.method || 'manual',
        checkedInAt: nextAttendance.checkedInAt || new Date().toISOString(),
      });
    }
    const staffToken = activeStaff?.token;
    if (staffToken && !staffToken.startsWith('local-') && !staffToken.startsWith('cloud-')) {
      void fetch('/api/staff/attendance', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({
          recordId: realRecord.id,
          formId: realRecord.formId,
          status: nextAttendance.status,
          method: nextAttendance.method || 'manual',
          checkedInAt: nextAttendance.checkedInAt,
        }),
      }).catch(() => {});
    }
  };

  const handleAttendanceMarkedAudit = (evt: AttendanceMarkedEvent) => {
    if (!staffSessionRef.current) return;
    const methodLabel = evt.method === 'qr' ? 'QR Scan' : 'Manual';
    logCurrentStaffActivity({
      action: 'attendance_mark',
      summary: `Marked ${evt.studentName}${evt.regNo ? ` (${evt.regNo})` : ''} ${evt.status} via ${methodLabel} in "${evt.formTitle}"`,
      targetId: evt.recordId,
      targetName: evt.studentName,
      meta: {
        status: evt.status,
        method: evt.method,
        form: evt.formTitle,
      },
    });
  };

  return (
    <BrandingProvider settings={settings} onUpdateSettings={handleUpdateSettings}>
      <a href="#main-workspace" className="skip-link">
        Skip to main content
      </a>
      <div
        className={`min-h-screen text-[#0F172A] app-shell-layout${
          desktopSidebarCollapsed ? ' desktop-sidebar-collapsed' : ''
        }`}
      >
        {/* Sleek Full-Height Responsive Desktop Left Sidebar (Adapts to Every Screen Size + Collapsible Icon Rail) */}
        <aside
          data-testid="desktop-sidebar"
          data-collapsed={desktopSidebarCollapsed ? 'true' : 'false'}
          className="desktop-left-nav"
        >
          <div className="desktop-left-nav-inner">
            {/* Sidebar Brand Header — Aligned with Top Bar */}
            <div
              className={`desktop-sidebar-header min-h-[60px] border-b border-slate-100 flex items-center shrink-0 ${
                desktopSidebarCollapsed
                  ? 'px-2 py-2.5 justify-center'
                  : 'px-3.5 py-2.5 justify-between gap-2'
              }`}
            >
              <div
                className={`flex items-center min-w-0 ${
                  desktopSidebarCollapsed ? 'justify-center' : 'gap-2.5 flex-1'
                }`}
              >
                <button
                  type="button"
                  onClick={() => (desktopSidebarCollapsed ? toggleDesktopSidebar() : navigateTab(visibleNavItems[0]?.id || 'home'))}
                  title={desktopSidebarCollapsed ? `Expand sidebar (${appShortName})` : appShortName}
                  className="w-8 h-8 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft-bg)]/70 p-1 flex items-center justify-center shrink-0 hover:border-[var(--brand-primary)]/40 transition-colors"
                >
                  <img
                    data-testid="sidebar-university-logo"
                    src={universityLogoUrl}
                    alt={`${settings.universityName} logo`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                </button>
                {!desktopSidebarCollapsed && (
                  <div className="min-w-0 flex-1">
                    <span
                      data-testid="sidebar-app-name"
                      className="font-display text-[14px] font-extrabold tracking-tight text-slate-900 block leading-tight truncate"
                    >
                      {appShortName}
                    </span>
                    <span className="text-[11px] font-medium text-slate-500 block truncate mt-0.5 leading-tight">
                      {activeStaffRoleDef ? activeStaffRoleDef.label : settings.departmentName}
                    </span>
                  </div>
                )}
              </div>

              {!desktopSidebarCollapsed && (
                <button
                  type="button"
                  data-testid="desktop-sidebar-toggle"
                  onClick={toggleDesktopSidebar}
                  aria-label="Collapse side menu"
                  title="Collapse side menu (Ctrl+B)"
                  className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center shrink-0 transition-colors"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Scrollable Primary Navigation */}
            <nav
              aria-label="Primary desktop navigation"
              className={`desktop-left-nav-scroll desktop-sidebar-nav flex flex-col gap-1 ${
                desktopSidebarCollapsed ? 'px-2 py-2.5 items-center' : 'px-2.5 py-3'
              }`}
            >
              {desktopSidebarCollapsed ? (
                <button
                  type="button"
                  data-testid="desktop-sidebar-toggle"
                  onClick={toggleDesktopSidebar}
                  aria-label="Expand side menu"
                  title="Expand side menu (Ctrl+B)"
                  className="w-9 h-8 mb-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center transition-colors shrink-0"
                >
                  <PanelLeftOpen className="w-4 h-4" />
                </button>
              ) : (
                <p className="px-2.5 pt-0.5 pb-1 text-[11px] font-medium text-slate-400">
                  {isStaffPortal ? 'Assigned Portal' : 'Workspace'}
                </p>
              )}

              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigateTab(item.id)}
                    aria-current={active ? 'page' : undefined}
                    aria-label={item.label}
                    title={desktopSidebarCollapsed ? item.label : undefined}
                    className={`desktop-sidebar-nav-btn group rounded-xl text-[13px] flex items-center transition-colors duration-150 whitespace-nowrap shrink-0 ${
                      desktopSidebarCollapsed
                        ? 'w-10 h-9 justify-center px-0'
                        : 'w-full min-h-[38px] px-2.5 py-2 gap-2.5 justify-start'
                    } ${
                      active
                        ? 'bg-[var(--brand-primary)] text-white font-semibold shadow-xs'
                        : 'text-slate-600 hover:bg-slate-100/90 hover:text-slate-900 font-medium'
                    }`}
                  >
                    <Icon
                      className={`w-[17px] h-[17px] shrink-0 transition-colors ${
                        active
                          ? 'text-white'
                          : 'text-slate-500 group-hover:text-[var(--brand-primary)]'
                      }`}
                    />
                    {!desktopSidebarCollapsed && (
                      <span className="truncate flex-1 text-left">{item.label}</span>
                    )}
                    {!desktopSidebarCollapsed &&
                      item.id === 'logs' &&
                      activeStaffDevices.length > 0 && (
                        <span
                          className={`text-[11px] font-mono-tabular font-semibold ${
                            active ? 'text-white/90' : 'text-[var(--brand-primary)]'
                          }`}
                        >
                          {activeStaffDevices.length}
                        </span>
                      )}
                  </button>
                );
              })}
            </nav>

            {/* Bottom Anchored Compact Utility Footer */}
            <div
              className={`desktop-sidebar-footer border-t border-slate-100 shrink-0 ${
                desktopSidebarCollapsed ? 'p-2 flex flex-col items-center gap-1.5' : 'p-2.5 space-y-1.5'
              }`}
            >
              {isStaffPortal && staffSession ? (
                desktopSidebarCollapsed ? (
                  <button
                    type="button"
                    data-testid="staff-close-portal-btn"
                    onClick={() => void handleStaffSignOut()}
                    aria-label="Close Portal & Sign Out"
                    title={`Sign out (${staffSession.name})`}
                    className="w-10 h-9 rounded-xl bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center justify-center transition-colors"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                ) : (
                  <div className="space-y-2">
                    <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-2.5 py-1.5">
                      <p className="text-xs font-semibold text-slate-900 truncate">{staffSession.name}</p>
                      <p className="text-[11px] font-mono-tabular text-slate-500 truncate">
                        @{staffSession.username}
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid="staff-close-portal-btn"
                      onClick={() => void handleStaffSignOut()}
                      className="desktop-sidebar-footer-btn w-full min-h-[34px] px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                    >
                      <LogOut className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Close Portal</span>
                    </button>
                  </div>
                )
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="sidebar-logout-btn"
                    onClick={() => void handleWorkspaceSignOut()}
                    aria-label="Log Out"
                    title={desktopSidebarCollapsed ? 'Log Out' : undefined}
                    className={`desktop-sidebar-footer-btn rounded-xl border border-slate-200/90 bg-white hover:bg-red-50 hover:border-red-200 text-xs font-semibold text-slate-700 hover:text-red-700 inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                      desktopSidebarCollapsed ? 'w-10 h-8 px-0' : 'w-full min-h-[34px] px-3'
                    }`}
                  >
                    <LogOut className="w-3.5 h-3.5 shrink-0" />
                    {!desktopSidebarCollapsed && <span className="truncate">Log Out</span>}
                  </button>

                  {appLockEnabled ? (
                    <button
                      type="button"
                      onClick={() => setLocked(true)}
                      data-testid="sidebar-lock-app-btn"
                      aria-label="Lock App"
                      title={desktopSidebarCollapsed ? 'Lock App' : undefined}
                      className={`desktop-sidebar-footer-btn rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                        desktopSidebarCollapsed ? 'w-10 h-8 px-0' : 'w-full min-h-[34px] px-3'
                      }`}
                    >
                      <Lock className="w-3.5 h-3.5 shrink-0" />
                      {!desktopSidebarCollapsed && <span>Lock App</span>}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => navigateTab('settings')}
                      data-testid="sidebar-set-pin-btn"
                      aria-label="Set PIN or Fingerprint"
                      title={desktopSidebarCollapsed ? 'Set PIN / Fingerprint' : undefined}
                      className={`desktop-sidebar-footer-btn rounded-xl border border-slate-200/90 bg-slate-50/90 hover:bg-[var(--brand-soft-bg)] hover:border-[var(--brand-border)] text-xs font-semibold text-slate-700 hover:text-[var(--brand-text-on-soft)] inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                        desktopSidebarCollapsed ? 'w-10 h-8 px-0' : 'w-full min-h-[34px] px-3'
                      }`}
                    >
                      <Fingerprint className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                      {!desktopSidebarCollapsed && <span className="truncate">Set PIN / Lock</span>}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </aside>

        {/* Main Column */}
        <div className="flex-1 flex flex-col min-w-0 desktop-main-column">
          {/* Sticky Brand-Tinted Banner Header (3-zone single-row contract) */}
          <header className="sticky top-0 z-30 pt-safe bg-brand-header-banner">
            <div className="desktop-top-header-inner w-full max-w-[1360px] mx-auto min-h-[58px] sm:min-h-[60px] py-2 px-4 sm:px-7 lg:px-8 flex items-center justify-between gap-4 lg:gap-6">
              {/* Zone 1: Clean Page Title + Department / Staff Role Subtitle */}
              <div className="flex items-center gap-3 min-w-0">
                <div className="header-brand-compact w-9 h-9 rounded-xl border border-[var(--brand-border)] bg-white/90 p-1 items-center justify-center shrink-0 shadow-2xs">
                  <img
                    data-testid="header-university-logo"
                    src={universityLogoUrl}
                    alt={`${settings.universityName} logo`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="min-w-0">
                  <div className="font-display text-base sm:text-[19px] font-extrabold tracking-tight text-slate-900 leading-tight truncate">
                    {activeStaffRoleDef ? activeStaffRoleDef.portalName : activeNavLabel}
                  </div>
                  <p
                    data-testid="header-app-name"
                    className="text-[11px] sm:text-xs font-medium text-[var(--brand-text-on-soft)] truncate leading-snug mt-0.5"
                  >
                    {isStaffPortal && staffSession ? (
                      <span>
                        {staffSession.name} · {activeStaffRoleDef?.label}
                      </span>
                    ) : (
                      <>
                        <span className="header-brand-compact-text">
                          {appShortName} · {settings.departmentName}
                        </span>
                        <span className="header-brand-desktop-text">
                          {settings.departmentName}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              {/* Zone 2: Frosted Global Quick Search (Admin Only) */}
              {!isStaffPortal && (
                <div className="flex-1 max-w-md hidden md:block">
                  <button
                    type="button"
                    onClick={() => setSearchOpen(true)}
                    className="group w-full h-10 px-3.5 rounded-xl border border-[var(--brand-border)] bg-white/85 hover:bg-white hover:border-[var(--brand-primary)]/45 shadow-[0_1px_2px_rgba(15,23,42,0.04)] text-[13px] text-slate-500 hover:text-slate-700 flex items-center justify-between gap-3 text-left transition-all duration-150"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Search className="w-4 h-4 text-[var(--brand-primary)]/75 group-hover:text-[var(--brand-primary)] shrink-0 transition-colors" />
                      <span className="truncate">Search forms, participants, or contacts…</span>
                    </span>
                    <kbd className="font-mono-tabular text-[11px] font-medium text-slate-400 shrink-0 whitespace-nowrap">
                      {searchShortcutLabel}
                    </kbd>
                  </button>
                </div>
              )}

              {/* Zone 3: Primary Action (Admin: Search + Scan QR; Staff: Close Portal) */}
              <div className="flex items-center gap-2 shrink-0">
                {isStaffPortal ? (
                  <button
                    type="button"
                    data-testid="header-staff-signout-btn"
                    onClick={() => void handleStaffSignOut()}
                    className="min-h-[40px] px-3.5 sm:px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-[13px] font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-all duration-150 active:scale-[0.98] whitespace-nowrap shrink-0"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span>Close Portal</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setSearchOpen(true)}
                      aria-label="Open quick search"
                      className="md:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-[var(--brand-border)] bg-white/85 hover:bg-white text-slate-700 shadow-2xs transition-colors"
                    >
                      <Search className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      data-testid="header-qr-scanner-btn"
                      onClick={() => {
                        setToolsSubTab('qr-scanner');
                        navigateTab('tools');
                      }}
                      aria-label="Open QR Verification Scanner"
                      className="min-h-[40px] px-3.5 sm:px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs sm:text-[13px] font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-all duration-150 active:scale-[0.98] whitespace-nowrap shrink-0"
                    >
                      <QrCode className="w-4 h-4 shrink-0" />
                      <span className="hidden sm:inline">Scan QR</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </header>

          {/* Main Workspace Content (Supports Left/Right Touch Swipe Page Switching) */}
          <main
            id="main-workspace"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            className="flex-1 w-full max-w-[1360px] mx-auto px-3.5 sm:px-8 lg:px-10 py-4 sm:py-7 lg:py-8 main-workspace-pad touch-pan-y"
          >
            {!isStaffPortal && firestorePermissionError && (
              <div
                role="alert"
                className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3.5 space-y-2.5 text-xs text-amber-950"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <p className="leading-relaxed">
                      <strong className="font-semibold">Cloud Access Rules Needed:</strong>{' '}
                      {firestorePermissionError}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFirestorePermissionError(null)}
                    aria-label="Dismiss cloud access rules warning"
                    className="w-7 h-7 rounded-lg text-amber-700 hover:bg-amber-100 flex items-center justify-center shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2 pl-6">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(firestoreRulesRaw);
                        setRulesCopiedFromBanner(true);
                        showToast(
                          'Copied access rules! Paste into Cloud Console → Rules and click Publish.',
                          'success'
                        );
                        setTimeout(() => setRulesCopiedFromBanner(false), 2500);
                      } catch {
                        showToast('Clipboard unavailable — open the rules file in the project.', 'warning');
                      }
                    }}
                    className="min-h-[34px] px-3 rounded-lg bg-white border border-amber-300 hover:bg-amber-100/70 text-amber-950 text-[11px] font-semibold inline-flex items-center gap-1.5"
                  >
                    {rulesCopiedFromBanner ? (
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {rulesCopiedFromBanner ? 'Rules Copied' : 'Copy Access Rules'}
                  </button>
                  <a
                    href={`https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/firestore/rules`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[34px] px-3 rounded-lg bg-amber-900 hover:bg-amber-950 text-white text-[11px] font-semibold inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Cloud Console Rules
                  </a>
                </div>
              </div>
            )}

            <div
              key={activeTab}
              className={
                swipeDir > 0
                  ? 'animate-page-slide-next'
                  : swipeDir < 0
                    ? 'animate-page-slide-prev'
                    : ''
              }
            >
              <Suspense fallback={<ViewLoadingFallback />}>
              {!isStaffPortal && activeTab === 'home' && (
                <HomeView
                  forms={forms}
                  records={records}
                  contacts={contacts}
                  notes={notes}
                  settings={settings}
                  role="Admin"
                  workspaceUser={
                    firebaseUser
                      ? {
                          displayName: firebaseUser.displayName,
                          email: firebaseUser.email,
                          photoURL: firebaseUser.photoURL,
                        }
                      : null
                  }
                  isSyncingCloud={isSyncingFirestore}
                  lastCloudSyncLabel={lastFirestoreSyncLabel}
                  onSignOut={handleWorkspaceSignOut}
                  onSyncCloud={handleSyncFirestoreNow}
                  onNavigate={navigateTab}
                  onSelectFormForRecords={(formId) => {
                    setSelectedFormId(formId);
                    navigateTab('records');
                  }}
                  onSelectFormForBuilder={(formId) => {
                    setSelectedFormId(formId);
                    setFormsLaunchTab('preview');
                    setFormsLaunchTrigger((n) => n + 1);
                    navigateTab('forms');
                  }}
                  onOpenExport={(formId) => setExportFormId(formId)}
                  onOpenQrScannerTool={() => {
                    setToolsSubTab('qr-scanner');
                    navigateTab('tools');
                  }}
                  onOpenCertificatesTool={() => {
                    if (!selectedFormId && forms[0]) {
                      setSelectedFormId(forms[0].id);
                    }
                    setFormsLaunchTab('certificates');
                    setFormsLaunchTrigger((n) => n + 1);
                    navigateTab('forms');
                  }}
                  onOpenContactsTool={() => {
                    setToolsSubTab('contacts');
                    navigateTab('tools');
                  }}
                  onOpenNotesTool={() => {
                    setToolsSubTab('notes');
                    navigateTab('tools');
                  }}
                />
              )}

              {activeTab === 'forms' && (!isStaffPortal || Boolean(activeStaffRoleDef?.canManageForms)) && (
                <FormsView
                  forms={forms}
                  records={isStaffPortal ? [] : records}
                  selectedFormId={selectedFormId}
                  settings={settings}
                  workspaceId={activeWorkspaceId}
                  role="Admin"
                  restrictedCreatorMode={isStaffPortal}
                  initialLaunchTab={isStaffPortal ? 'editor' : formsLaunchTab}
                  launchTabTrigger={formsLaunchTrigger}
                  isSyncingCloud={isSyncingFirestore}
                  onSyncCloud={isStaffPortal ? undefined : handleSyncFirestoreNow}
                  onSelectForm={setSelectedFormId}
                  onAddForm={handleAddForm}
                  onUpdateForm={handleUpdateForm}
                  onDeleteForm={handleDeleteForm}
                  onSubmitRecord={(formId, data, attachments) =>
                    isStaffPortal
                      ? undefined
                      : handleAddRecord(formId, data, 'Pending', undefined, attachments)
                  }
                  onUpdateRecord={isStaffPortal ? () => {} : handleUpdateRecord}
                  onOpenRecordsForForm={(formId) => {
                    if (isStaffPortal) return;
                    setSelectedFormId(formId);
                    navigateTab('records');
                  }}
                  onOpenFileImporter={isStaffPortal ? undefined : () => setFileImporterOpen(true)}
                  onOpenPageScanner={
                    isStaffPortal
                      ? undefined
                      : () => {
                          setToolsSubTab('page-scanner');
                          navigateTab('tools');
                        }
                  }
                  onToast={showToast}
                />
              )}

              {!isStaffPortal && activeTab === 'records' && (
                <RecordsView
                  forms={forms}
                  records={records}
                  selectedFormId={selectedFormId}
                  settings={settings}
                  role="Admin"
                  isSyncingCloud={isSyncingFirestore}
                  onSyncCloud={handleSyncFirestoreNow}
                  externalFilter={externalRecordFilter}
                  onClearExternalFilter={() => setExternalRecordFilter(null)}
                  focusRecordId={focusedRecordId}
                  onConsumeFocusRecord={() => setFocusedRecordId(null)}
                  onSelectForm={setSelectedFormId}
                  onUpdateForm={handleUpdateForm}
                  onAddRecord={handleAddRecord}
                  onUpdateRecord={handleUpdateRecord}
                  onDeleteRecords={handleDeleteRecords}
                  onOpenExport={(formId) => setExportFormId(formId)}
                  onOpenFileImporter={() => setFileImporterOpen(true)}
                  onOpenPageScanner={() => {
                    setToolsSubTab('page-scanner');
                    navigateTab('tools');
                  }}
                  onToast={showToast}
                />
              )}

              {activeTab === 'attendance' && (!isStaffPortal || Boolean(activeStaffRoleDef?.canTakeAttendance)) && (
                <AttendanceView
                  forms={isStaffPortal ? staffScopedForms : forms}
                  records={isStaffPortal ? staffScopedAttendanceRecords : records}
                  selectedFormId={selectedFormId}
                  settings={settings}
                  restrictedMode={isStaffPortal}
                  isSyncingCloud={isSyncingFirestore}
                  onSyncCloud={isStaffPortal ? undefined : handleSyncFirestoreNow}
                  onSelectForm={setSelectedFormId}
                  onUpdateRecord={
                    isStaffPortal ? handleStaffAttendanceRecordUpdate : handleUpdateRecord
                  }
                  onBulkUpdateRecords={
                    isStaffPortal ? () => {} : handleBulkUpdateRecords
                  }
                  onAttendanceMarked={handleAttendanceMarkedAudit}
                  onToast={showToast}
                />
              )}

              {!isStaffPortal && activeTab === 'tools' && (
                <ToolsView
                  activeSubTab={toolsSubTab}
                  onChangeSubTab={setToolsSubTab}
                  forms={forms}
                  records={records}
                  contacts={contacts}
                  notes={notes}
                  settings={settings}
                  onOpenScannedRecord={(record) => {
                    setSelectedFormId(record.formId);
                    setExternalRecordFilter(null);
                    setFocusedRecordId(record.id);
                    navigateTab('records');
                  }}
                  onCommitNewTable={handleCommitNewTable}
                  onAppendToExistingForm={handleAppendToExistingForm}
                  onAddContact={handleAddContact}
                  onUpdateContact={handleUpdateContact}
                  onDeleteContact={handleDeleteContact}
                  onAddNote={handleAddNote}
                  onUpdateNote={handleUpdateNote}
                  onDeleteNote={handleDeleteNote}
                  onToast={showToast}
                />
              )}

              {!isStaffPortal && activeTab === 'logs' && (
                <LogsView
                  logs={combinedStaffAuditLogs}
                  activeStaffDevices={activeStaffDevices}
                  staffAccounts={staffAccounts}
                  adminName={
                    settings.adminName?.trim() ||
                    firebaseUser?.displayName ||
                    'Department Administrator'
                  }
                  adminEmail={firebaseUser?.email || null}
                  sessionStartedAt={adminSessionStartedAtRef.current}
                  isRefreshingLogs={isRefreshingAuditLogs}
                  isRefreshingDevices={isRefreshingDevices}
                  onRefreshAll={() => {
                    void handleRefreshStaffDevices();
                    void handleRefreshAuditLogs();
                  }}
                  onRevokeDevice={handleRevokeStaffDevice}
                  onRevokeAllDevicesForAccount={handleRevokeAllStaffDevices}
                  onClearLogs={handleClearAuditLogs}
                  onOpenSettings={() => navigateTab('settings')}
                  onToast={showToast}
                />
              )}

              {!isStaffPortal && activeTab === 'settings' && (
                <SettingsView
                  settings={settings}
                  forms={forms}
                  staffAccounts={staffAccounts}
                  activeStaffDevices={activeStaffDevices}
                  isRefreshingDevices={isRefreshingDevices}
                  staffAuditLogs={combinedStaffAuditLogs}
                  workspaceUser={
                    firebaseUser
                      ? {
                          displayName: firebaseUser.displayName,
                          email: firebaseUser.email,
                        }
                      : null
                  }
                  lastCloudSyncLabel={lastFirestoreSyncLabel}
                  onUpdateSettings={handleUpdateSettings}
                  onSaveStaffAccounts={handleSaveStaffAccounts}
                  onRefreshStaffDevices={handleRefreshStaffDevices}
                  onRevokeStaffDevice={handleRevokeStaffDevice}
                  onRevokeAllStaffDevices={handleRevokeAllStaffDevices}
                  onOpenLogs={() => navigateTab('logs')}
                  onOpenStaffLoginPreview={() => setLoginOverlaySection('staff')}
                  onSignOut={handleWorkspaceSignOut}
                  onSyncCloudSnapshot={handleSyncFirestoreNow}
                  onExportBackup={handleExportBackup}
                  onImportBackup={handleImportBackup}
                  onLockNow={() => setLocked(true)}
                  onToast={showToast}
                />
              )}
              </Suspense>
              <footer
                data-testid={isStaffPortal ? 'staff-portal-footer' : 'workspace-footer'}
                className="mt-8 pt-4 border-t border-slate-200/80"
              >
                <StudioCreditBadge context="system" align="center" />
              </footer>
            </div>
          </main>
        </div>

        {/* Floating Icon-Only Bottom Navigation Dock with Movable Orbit Border (Tablet & Mobile Only) */}
        <nav
          aria-label="Primary mobile and tablet navigation"
          data-dock-visible="true"
          data-testid="mobile-bottom-nav"
          className="mobile-tablet-bottom-nav mobile-dock-shell fixed inset-x-0 bottom-0 z-40 bg-gradient-to-t from-[#F3F5F9]/95 via-[#F3F5F9]/75 to-transparent pointer-events-none"
        >
          <div className="dock-orbit-frame mobile-dock-frame pointer-events-auto">
            <div className="dock-orbit-surface mobile-dock-row">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigateTab(item.id)}
                    aria-label={item.label}
                    title={item.label}
                    aria-current={active ? 'page' : undefined}
                    className={`mobile-dock-btn ${
                      active ? 'mobile-dock-btn-active' : 'mobile-dock-btn-idle'
                    }`}
                  >
                    <Icon className="mobile-dock-icon" />
                    <span className="sr-only">{item.label}</span>
                  </button>
                );
              })}
              {isStaffPortal && (
                <button
                  type="button"
                  onClick={() => void handleStaffSignOut()}
                  aria-label="Close Portal"
                  title="Close Portal"
                  className="mobile-dock-btn mobile-dock-btn-exit"
                >
                  <LogOut className="mobile-dock-icon" strokeWidth={2.1} aria-hidden="true" />
                  <span className="sr-only">Close Portal</span>
                </button>
              )}
            </div>
          </div>
        </nav>

        {/* Quick Global Search Modal (Mobile Bottom Sheet / Desktop Dialog) */}
        {searchOpen && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-start justify-center bg-slate-900/45 backdrop-blur-[2px] p-0 sm:p-4 sm:pt-16"
            role="dialog"
            aria-modal="true"
            aria-label="Quick workspace search"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setSearchOpen(false);
                setGlobalSearch('');
              }
            }}
          >
            <div className="w-full max-w-lg rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden animate-sheet-up pb-safe">
              <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-100">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
                  autoFocus
                  value={globalSearch}
                  onChange={(e) => setGlobalSearch(e.target.value)}
                  placeholder="Search forms, participant records, or contacts…"
                  className="flex-1 text-sm text-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    setSearchOpen(false);
                    setGlobalSearch('');
                  }}
                  aria-label="Close quick search"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="max-h-80 overflow-y-auto p-3 space-y-3 text-xs">
                {!globalSearch.trim() ? (
                  <p className="text-slate-400 text-center py-6">
                    Type a form title, participant ID, or contact name to jump straight there.
                  </p>
                ) : (
                  <>
                    {quickSearchResults.forms.length > 0 && (
                      <div>
                        <p className="px-2 py-1 text-[11px] font-semibold text-slate-400">Forms</p>
                        {quickSearchResults.forms.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => {
                              setSelectedFormId(f.id);
                              navigateTab('forms');
                              setSearchOpen(false);
                            }}
                            className="w-full px-3 py-2 rounded-lg hover:bg-slate-50 text-left font-medium text-slate-900"
                          >
                            {f.title}
                          </button>
                        ))}
                      </div>
                    )}
                    {quickSearchResults.records.length > 0 && (
                      <div>
                        <p className="px-2 py-1 text-[11px] font-semibold text-slate-400">Records</p>
                        {quickSearchResults.records.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => {
                              setSelectedFormId(r.formId);
                              navigateTab('records');
                              setSearchOpen(false);
                            }}
                            className="w-full px-3 py-2 rounded-lg hover:bg-slate-50 text-left flex justify-between"
                          >
                            <span className="font-medium text-slate-900">
                              {r.data.fullName || Object.values(r.data)[0]}
                            </span>
                            <span className="font-mono-tabular text-slate-500">
                              {r.data.regNo || r.status}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    {quickSearchResults.contacts.length > 0 && (
                      <div>
                        <p className="px-2 py-1 text-[11px] font-semibold text-slate-400">Contacts</p>
                        {quickSearchResults.contacts.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setToolsSubTab('contacts');
                              navigateTab('tools');
                              setSearchOpen(false);
                            }}
                            className="w-full px-3 py-2 rounded-lg hover:bg-slate-50 text-left"
                          >
                            <span className="font-medium text-slate-900">{c.name}</span>
                            <span className="text-slate-500 ml-2">{c.role}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {quickSearchResults.forms.length === 0 &&
                      quickSearchResults.records.length === 0 &&
                      quickSearchResults.contacts.length === 0 && (
                        <p className="text-slate-400 text-center py-6">No matching results found.</p>
                      )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Export Bottom Sheet (lazy-mounted only when opened) */}
        {exportForm !== null && (
          <Suspense fallback={null}>
            <ExportSheet
              open
              form={exportForm}
              records={exportFormRecords}
              settings={settings}
              onClose={() => setExportFormId(null)}
              onToast={showToast}
            />
          </Suspense>
        )}

        {/* Enterprise Universal File Importer (lazy-mounted only when opened) */}
        {fileImporterOpen && (
          <Suspense fallback={null}>
            <FileDataImporterModal
              open
              forms={forms}
              settings={settings}
              onClose={() => setFileImporterOpen(false)}
              onCommitNewTable={handleCommitNewTable}
              onAppendToExistingForm={handleAppendToExistingForm}
              onToast={showToast}
            />
          </Suspense>
        )}

        {/* Toast Notifications (with Undo support) */}
        <div
          aria-live="polite"
          className="fixed top-16 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100%-2rem)] pointer-events-none"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`pointer-events-auto rounded-xl border px-4 py-3 shadow-md bg-white flex items-center justify-between gap-3 text-xs font-medium ${
                t.type === 'error'
                  ? 'border-red-200 text-red-800'
                  : t.type === 'warning'
                    ? 'border-amber-200 text-amber-900'
                    : t.type === 'success'
                      ? 'border-[var(--brand-border)] text-slate-900'
                      : 'border-slate-200 text-slate-800'
              }`}
            >
              <span>{t.message}</span>
              {t.undoAction && (
                <button
                  type="button"
                  onClick={() => {
                    t.undoAction?.();
                    setToasts((prev) => prev.filter((item) => item.id !== t.id));
                  }}
                  className="font-bold text-[var(--brand-primary)] hover:underline whitespace-nowrap shrink-0"
                >
                  Undo
                </button>
              )}
            </div>
          ))}
        </div>
        {/* Offline Mode Status Banner */}
        <OfflineIndicator />
      </div>
    </BrandingProvider>
  );
}

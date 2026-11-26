import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  FilePlus2,
  Fingerprint,
  Home,
  ImagePlus,
  Loader2,
  Lock,
  Mic,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AppStateBackup,
  CopilotAction,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  ExternalRecordFilter,
  FormLifecycleStatus,
  FormRecord,
  RecordAttachment,
  RecordStatus,
  TabId,
  ToastItem,
  WorkspacePersistedData,
  WorkspaceSession,
} from './types';
import { createDemoWorkspaceData, DEFAULT_SETTINGS, DEMO_WORKSPACE_ID } from './data/seedData';
import { OrgDB } from './services/orgDb';
import { BrandingProvider } from './context/BrandingContext';
import {
  getRecordVerificationCode,
  parseBackupJson,
  resolveSwipeTab,
  TAB_ORDER,
  validateRecordInput,
} from './utils/deptLogic';
import { saveOrShareBlob } from './utils/mobileFileShare';
import { checkDuplicateSubmission, evaluateFormAvailability } from './utils/formLifecycle';
import { createDefaultCertificateConfig } from './utils/certificateEngine';
import { dispatchParticipantCertificate } from './services/certificateDispatch';
import { readAndCompressImage } from './utils/imageUpload';
import { downloadEntryVerificationPdf } from './services/exports';
import {
  fetchLiveGoogleFormResponses,
  getWorkspaceAccessToken,
  initWorkspaceAuth,
  signInWithGoogleWorkspace,
  signOutWorkspace,
} from './services/workspaceAuth';
import {
  extractPublicBranding,
  mapTitledResponsesToRecords,
  mergeIncomingRecords,
  type PublicBrandingSnapshot,
  type TitledExternalResponse,
} from './utils/formSync';
import { HomeView } from './components/HomeView';
import { FormsView } from './components/FormsView';
import { RecordsView } from './components/RecordsView';
import { ToolsView, type ToolSubTab } from './components/ToolsView';
import { SettingsView } from './components/SettingsView';
import { ExportSheet } from './components/ExportSheet';
import { CopilotDrawer } from './components/CopilotDrawer';
import { PinLockOverlay } from './components/PinLockOverlay';
import { OfflineIndicator } from './components/PWAInstallUI';
import { computeUniversityShortName } from './utils/brandingEngine';
import { isAppLockConfigured } from './utils/appLock';

const NAV_ITEMS: Array<{ id: TabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'forms', label: 'Forms', icon: FilePlus2 },
  { id: 'records', label: 'Records', icon: ClipboardList },
  { id: 'tools', label: 'Tools', icon: Wrench },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  // === Multi-Tenant Session & Hydration State ===
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<WorkspaceSession | null>(null);
  const hydratedWorkspaceIdRef = useRef<string | null>(null);

  const [forms, setForms] = useState<DeptForm[]>([]);
  const [records, setRecords] = useState<FormRecord[]>([]);
  const [contacts, setContacts] = useState<DeptContact[]>([]);
  const [notes, setNotes] = useState<DeptNote[]>([]);
  const [settings, setSettings] = useState<DeptSettings>(DEFAULT_SETTINGS);

  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [swipeDir, setSwipeDir] = useState<-1 | 0 | 1>(0);
  const touchStartRef = useRef<{ x: number; y: number; ignored: boolean } | null>(null);
  const [selectedFormId, setSelectedFormId] = useState<string>('');
  const [toolsSubTab, setToolsSubTab] = useState<ToolSubTab>('scanner');
  const [attachVenueFormId, setAttachVenueFormId] = useState<string | null>(null);
  const [externalRecordFilter, setExternalRecordFilter] = useState<ExternalRecordFilter | null>(null);

  // Quick search, Export sheet & Copilot
  const [searchOpen, setSearchOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const [exportFormId, setExportFormId] = useState<string | null>(null);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [copilotInitialMode, setCopilotInitialMode] = useState<'chat' | 'voice'>('chat');

  // PIN lock state
  const [locked, setLocked] = useState<boolean>(false);

  // Google Workspace OAuth state
  const [workspaceUser, setWorkspaceUser] = useState<{
    displayName: string | null;
    email: string | null;
  } | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Public Fillable Link Mode (?form=<id>&org=<wsId>) & QR Verification Mode (?verify=<recordId>&code=<code>&org=<wsId>)
  const [publicParams, setPublicParams] = useState<{ formId: string; orgId?: string } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const fId = params.get('form');
    return fId ? { formId: fId, orgId: params.get('org') || undefined } : null;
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
  const [isPullingResponses, setIsPullingResponses] = useState(false);
  const lastAutoPullRef = useRef<number>(0);
  const recordsRef = useRef<FormRecord[]>(records);
  const formsRef = useRef<DeptForm[]>(forms);
  recordsRef.current = records;
  formsRef.current = forms;

  const [publicValues, setPublicValues] = useState<Record<string, string>>({});
  const [publicAttachments, setPublicAttachments] = useState<RecordAttachment[]>([]);
  const [publicErrors, setPublicErrors] = useState<Record<string, string>>({});
  const [publicDuplicateError, setPublicDuplicateError] = useState<string>('');
  const [publicSubmitting, setPublicSubmitting] = useState(false);
  const [publicSubmitOutcome, setPublicSubmitOutcome] = useState<{
    recordId: string;
    verificationCode: string;
    certificateStatus?: string;
    certificateNote?: string;
  } | null>(null);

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

  const hydrateWorkspace = useCallback((wsSession: WorkspaceSession, data: WorkspacePersistedData) => {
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
        // 1. Resolve Public Verification Pass if requested (local first, then server cross-device)
        if (verifyParams) {
          let hit = await OrgDB.findVerificationRecordAcrossWorkspaces(
            verifyParams.recordId,
            verifyParams.orgId
          );
          if (!hit && verifyParams.code) {
            try {
              const vRes = await fetch(
                `/api/verify/${encodeURIComponent(verifyParams.recordId)}?code=${encodeURIComponent(verifyParams.code)}`
              );
              if (vRes.ok) {
                const vJson = (await vRes.json()) as {
                  ok?: boolean;
                  record?: FormRecord;
                  form?: DeptForm;
                  branding?: PublicBrandingSnapshot;
                };
                if (vJson.ok && vJson.record && vJson.form) {
                  const remoteSettings: DeptSettings = {
                    ...DEFAULT_SETTINGS,
                    ...(vJson.branding || {}),
                  };
                  hit = {
                    workspaceData: {
                      workspaceId: verifyParams.orgId || DEMO_WORKSPACE_ID,
                      forms: [vJson.form],
                      records: [vJson.record],
                      contacts: [],
                      notes: [],
                      settings: remoteSettings,
                      updatedAt: new Date().toISOString(),
                    },
                    record: vJson.record,
                    form: vJson.form,
                  };
                }
              }
            } catch {
              // Ignore network error; fall back below
            }
          }
          if (!hit) {
            await OrgDB.enterDemoWorkspace();
            hit = await OrgDB.findVerificationRecordAcrossWorkspaces(
              verifyParams.recordId,
              verifyParams.orgId
            );
          }
          if (active) setVerifyResolved(hit);
        }

        // 2. Resolve Public Fillable Form if requested (server first so cross-account/device links always work!)
        if (publicParams) {
          let resolved: {
            workspaceData: WorkspacePersistedData;
            form: DeptForm;
            fromServer?: boolean;
            serverSubmissionCount?: number;
          } | null = null;

          try {
            const orgQuery = publicParams.orgId
              ? `?orgId=${encodeURIComponent(publicParams.orgId)}`
              : '';
            const pRes = await fetch(
              `/api/public-forms/${encodeURIComponent(publicParams.formId)}${orgQuery}`
            );
            if (pRes.ok) {
              const pJson = (await pRes.json()) as {
                workspaceId: string;
                form: DeptForm;
                branding: PublicBrandingSnapshot;
                submissionCount?: number;
              };
              if (pJson?.form) {
                resolved = {
                  workspaceData: {
                    workspaceId: pJson.workspaceId || publicParams.orgId || DEMO_WORKSPACE_ID,
                    forms: [pJson.form],
                    records: [],
                    contacts: [],
                    notes: [],
                    settings: { ...DEFAULT_SETTINGS, ...(pJson.branding || {}) },
                    updatedAt: new Date().toISOString(),
                  },
                  form: pJson.form,
                  fromServer: true,
                  serverSubmissionCount:
                    typeof pJson.submissionCount === 'number' ? pJson.submissionCount : 0,
                };
              }
            }
          } catch {
            // Offline or unreachable — fall back to local IndexedDB
          }

          if (!resolved) {
            let localHit = await OrgDB.findPublicFormAcrossWorkspaces(
              publicParams.formId,
              publicParams.orgId
            );
            if (!localHit) {
              await OrgDB.enterDemoWorkspace();
              localHit = await OrgDB.findPublicFormAcrossWorkspaces(
                publicParams.formId,
                publicParams.orgId
              );
            }
            if (localHit) {
              resolved = { ...localHit, fromServer: false };
            }
          }
          if (active) setPublicResolved(resolved);
        }

        // 3. Direct Quick Access: automatically open saved local workspace (no login gate)
        const savedSession = await OrgDB.getActiveSession();
        if (savedSession) {
          const data = await OrgDB.getWorkspaceData(savedSession.workspaceId);
          if (data && active) {
            hydrateWorkspace(savedSession, data);
            return;
          }
        }
        const primary = await OrgDB.enterDemoWorkspace();
        if (active) {
          hydrateWorkspace(primary.session, primary.data);
        }
      } catch {
        // Fallback cleanly to in-memory workspace if IndexedDB is blocked
        if (active) {
          const fallbackData = createDemoWorkspaceData();
          hydrateWorkspace(
            {
              userId: 'local-owner',
              fullName: fallbackData.settings.adminName,
              email: '',
              workspaceId: DEMO_WORKSPACE_ID,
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
  }, [hydrateWorkspace, publicParams, verifyParams]);

  // === Persist Active Workspace State to IndexedDB & Publish Shareable Forms to Server ===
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

  // Publish forms & safe public branding to server so any other account/device can open & submit ?form= links
  useEffect(() => {
    if (!session || hydratedWorkspaceIdRef.current !== session.workspaceId || forms.length === 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      const branding = extractPublicBranding(settings);
      for (const form of forms) {
        fetch(`/api/public-forms/${encodeURIComponent(form.id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspaceId: session.workspaceId,
            form,
            branding,
          }),
        }).catch(() => {
          // Offline-safe: form stays saved locally in OrgDB
        });
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [session, forms, settings]);

  // === Navigation & Swipe Transitions ===
  const navigateTab = useCallback(
    (nextTab: TabId) => {
      if (nextTab === activeTab) return;
      const prevIdx = TAB_ORDER.indexOf(activeTab);
      const nextIdx = TAB_ORDER.indexOf(nextTab);
      setSwipeDir(nextIdx > prevIdx ? 1 : -1);
      setActiveTab(nextTab);
    },
    [activeTab]
  );

  // Keyboard Alt+ArrowLeft / Alt+ArrowRight page switching
  useEffect(() => {
    if (!session) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      const idx = TAB_ORDER.indexOf(activeTab);
      if (e.key === 'ArrowRight' && idx < TAB_ORDER.length - 1) {
        e.preventDefault();
        navigateTab(TAB_ORDER[idx + 1]);
      } else if (e.key === 'ArrowLeft' && idx > 0) {
        e.preventDefault();
        navigateTab(TAB_ORDER[idx - 1]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, navigateTab, session]);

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
    if (e.touches.length !== 1 || copilotOpen || searchOpen || exportFormId) return;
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
    const t = e.changedTouches[0];
    const deltaX = t.clientX - start.x;
    const deltaY = t.clientY - start.y;
    const result = resolveSwipeTab(activeTab, deltaX, deltaY);
    if (result.direction !== 0 && result.nextTab !== activeTab) {
      setSwipeDir(result.direction);
      setActiveTab(result.nextTab);
    }
  };

  // Initialize Google Workspace OAuth listener
  useEffect(() => {
    const unsub = initWorkspaceAuth(
      (user) => {
        setWorkspaceUser({ displayName: user.displayName, email: user.email });
      },
      () => {
        setWorkspaceUser(null);
      }
    );
    return () => unsub();
  }, []);

  const handleWorkspaceSignIn = async () => {
    setIsSigningIn(true);
    try {
      const { user } = await signInWithGoogleWorkspace();
      setWorkspaceUser({ displayName: user.displayName, email: user.email });
      showToast(`Connected Google Workspace (${user.email})`, 'success');
      // Immediately pull any Google Form responses after connecting Google Workspace
      window.setTimeout(() => {
        handlePullResponses(undefined, { includeGoogle: true, interactive: false }).catch(() => {});
      }, 200);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Google Workspace sign-in canceled or failed.',
        'warning'
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  // === Unified Cross-Account & Google Forms Response Puller ===
  const handlePullResponses = useCallback(
    async (
      targetFormId?: string,
      opts?: { includeGoogle?: boolean; interactive?: boolean }
    ): Promise<{ addedCount: number; mergedRecords: FormRecord[] }> => {
      const wsId = session?.workspaceId || DEMO_WORKSPACE_ID;
      const includeGoogle = opts?.includeGoogle !== false;
      const interactive = Boolean(opts?.interactive);
      const currentForms = formsRef.current;
      const currentRecords = recordsRef.current;

      setIsPullingResponses(true);
      const incoming: FormRecord[] = [];
      let googleErrors: string[] = [];
      let needsGoogleAuth = false;

      try {
        // 1. Pull cross-account / cross-device submissions from our server shared forms store
        try {
          const query = new URLSearchParams({ orgId: wsId });
          if (targetFormId) query.set('formId', targetFormId);
          const serverRes = await fetch(`/api/public-submissions?${query.toString()}`);
          if (serverRes.ok) {
            const serverJson = (await serverRes.json()) as {
              ok?: boolean;
              records?: FormRecord[];
            };
            if (Array.isArray(serverJson.records) && serverJson.records.length > 0) {
              incoming.push(...serverJson.records);
            }
          }
        } catch {
          // Offline-safe: continue to Google Forms check if available
        }

        // 2. Pull live responses from linked Google Forms (via OAuth token or Apps Script URL)
        if (includeGoogle) {
          const targetGoogleForms = currentForms.filter(
            (f) => Boolean(f.googleFormId) && (!targetFormId || f.id === targetFormId)
          );
          if (targetGoogleForms.length > 0) {
            const token = getWorkspaceAccessToken();
            const appsScriptUrl = settings.appsScriptUrl?.trim();

            if (token) {
              for (const gForm of targetGoogleForms) {
                try {
                  const pulled = await fetchLiveGoogleFormResponses(
                    gForm,
                    token,
                    [...currentRecords, ...incoming],
                    settings.refPrefix
                  );
                  if (pulled.imported.length > 0) {
                    incoming.push(...pulled.imported);
                  }
                } catch (err) {
                  googleErrors.push(
                    err instanceof Error ? err.message : `Could not fetch responses for ${gForm.title}.`
                  );
                }
              }
            } else if (appsScriptUrl) {
              for (const gForm of targetGoogleForms) {
                try {
                  const scriptRes = await fetch('/api/apps-script-proxy', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      webhookUrl: appsScriptUrl,
                      payload: {
                        action: 'getFormResponses',
                        googleFormId: gForm.googleFormId,
                      },
                    }),
                  });
                  const scriptJson = await scriptRes.json().catch(() => ({}));
                  const rawList = scriptJson?.data?.responses as TitledExternalResponse[] | undefined;
                  if (scriptRes.ok && scriptJson?.data?.ok && Array.isArray(rawList)) {
                    const mapped = mapTitledResponsesToRecords(
                      gForm,
                      rawList,
                      [...currentRecords, ...incoming],
                      settings.refPrefix
                    );
                    incoming.push(...mapped);
                  }
                } catch {
                  // Ignore silent background script failure
                }
              }
            } else if (interactive) {
              needsGoogleAuth = true;
            }
          }
        }

        const { merged, addedCount } = mergeIncomingRecords(currentRecords, incoming);
        if (addedCount > 0) {
          recordsRef.current = merged;
          setRecords(merged);
          showToast(
            `Pulled ${addedCount} new ${addedCount === 1 ? 'entry' : 'entries'} into Records!`,
            'success'
          );
        } else if (interactive) {
          if (googleErrors.length > 0) {
            showToast(googleErrors[0], 'warning');
          } else if (needsGoogleAuth) {
            handleWorkspaceSignIn();
            showToast(
              'Sign in with the Google account that owns this Google Form to pull responses submitted by other accounts.',
              'info'
            );
          } else {
            showToast('Checked for new entries — all responses are up to date.', 'info');
          }
        }

        return { addedCount, mergedRecords: merged };
      } finally {
        setIsPullingResponses(false);
      }
    },
    [session?.workspaceId, settings.appsScriptUrl, settings.refPrefix, showToast]
  );

  // Auto-pull cross-account & Google Form responses on launch, Records/Home switch, and window focus
  useEffect(() => {
    if (booting || !session || publicParams || verifyParams) return;
    if (activeTab !== 'records' && activeTab !== 'home' && activeTab !== 'forms') return;

    const triggerAutoPull = () => {
      const now = Date.now();
      if (now - lastAutoPullRef.current < 4000) return;
      lastAutoPullRef.current = now;
      handlePullResponses(undefined, { includeGoogle: true, interactive: false }).catch(() => {});
    };

    triggerAutoPull();
    const onFocus = () => triggerAutoPull();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') triggerAutoPull();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [booting, session, activeTab, publicParams, verifyParams, handlePullResponses]);

  const handleWorkspaceSignOut = async () => {
    await signOutWorkspace();
    setWorkspaceUser(null);
    showToast('Disconnected Google Workspace session.', 'info');
  };

  const handleUpdateSettings = useCallback((patch: Partial<DeptSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  // === Cloud Snapshot Sync (Universal Apps Script or External HTTPS Connector) ===
  const handleSyncCloudSnapshot = async () => {
    if (!session) return;
    const payload = {
      workspaceId: session.workspaceId,
      organization: settings.universityName,
      department: settings.departmentName,
      exportedAt: new Date().toISOString(),
      forms,
      records,
      contacts,
      notes,
      settings: {
        universityName: settings.universityName,
        departmentName: settings.departmentName,
        tagline: settings.tagline,
        address: settings.address,
        refPrefix: settings.refPrefix,
        accentColor: settings.accentColor,
      },
    };

    if (settings.appsScriptUrl.trim()) {
      const res = await fetch('/api/apps-script-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl: settings.appsScriptUrl.trim(),
          payload: {
            action: 'saveWorkspaceSnapshot',
            ...payload,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Apps Script cloud snapshot sync failed.');
      }
      return;
    }

    if (settings.externalConnectorType !== 'none' && settings.externalEndpointUrl.trim()) {
      const res = await fetch('/api/connector-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpointUrl: settings.externalEndpointUrl.trim(),
          method: 'POST',
          authHeader: settings.externalAuthHeader || '',
          payload: {
            action: 'syncWorkspaceSnapshot',
            connectorType: settings.externalConnectorType,
            data: payload,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        throw new Error(data.error || 'External connector sync failed.');
      }
      return;
    }

    throw new Error('Configure a Google Apps Script URL or External Connector endpoint first.');
  };

  // === CRUD Handlers ===
  const handleAddForm = (form: DeptForm) => {
    setForms((prev) => [form, ...prev]);
    setSelectedFormId(form.id);
  };

  const handleUpdateForm = (updated: DeptForm) => {
    setForms((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
  };

  const handleDeleteForm = (formId: string) => {
    setForms((prev) => {
      const remaining = prev.filter((f) => f.id !== formId);
      if (selectedFormId === formId) {
        setSelectedFormId(remaining[0]?.id || '');
      }
      return remaining;
    });
    setRecords((prev) => prev.filter((r) => r.formId !== formId));
    if (session?.workspaceId) {
      fetch(
        `/api/public-forms/${encodeURIComponent(formId)}?orgId=${encodeURIComponent(session.workspaceId)}`,
        { method: 'DELETE' }
      ).catch(() => {});
    }
    showToast('Deleted form and its local records.', 'info');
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
      syncState: 'Local Only',
      data,
      notes: notesText,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
      verificationCode: getRecordVerificationCode({ id: newId, formId }, settings.refPrefix),
      certificateStatus: targetForm?.certificateConfig?.enabled ? 'Pending' : 'Not Enabled',
    };
    setRecords((prev) => [newRec, ...prev]);
  };

  const handleUpdateRecord = (updated: FormRecord) => {
    setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  };

  const handleDeleteRecords = (recordIds: string[]) => {
    const removed = records.filter((r) => recordIds.includes(r.id));
    setRecords((prev) => prev.filter((r) => !recordIds.includes(r.id)));
    showToast(`Deleted ${removed.length} record(s).`, 'info', () => {
      setRecords((prev) => [...removed, ...prev]);
      showToast(`Restored ${removed.length} record(s).`, 'success');
    });
  };

  const handleAppendScannedRows = (formId: string, rows: Array<Record<string, string>>) => {
    const targetForm = forms.find((f) => f.id === formId);
    const created: FormRecord[] = rows.map((data, idx) => {
      const id = `scan-${Date.now()}-${idx}`;
      return {
        id,
        formId,
        submittedAt: new Date().toISOString(),
        status: 'Pending',
        syncState: 'Local Only',
        data,
        notes: 'Imported via Image-to-Sheet Scanner',
        verificationCode: getRecordVerificationCode({ id, formId }, settings.refPrefix),
        certificateStatus: targetForm?.certificateConfig?.enabled ? 'Pending' : 'Not Enabled',
      };
    });
    setRecords((prev) => [...created, ...prev]);
    setSelectedFormId(formId);
  };

  const handleAttachVenueToForm = (
    formId: string,
    venue: string,
    venueMapUrl: string,
    latLng?: { lat: number; lng: number }
  ) => {
    setForms((prev) =>
      prev.map((f) =>
        f.id === formId ? { ...f, venue, venueMapUrl, venueLatLng: latLng } : f
      )
    );
  };

  // === AI Copilot Actionable Command Execution ===
  const handleExecuteCopilotAction = useCallback(
    (action: CopilotAction): string | void => {
      if (session?.role === 'Viewer' && action.type !== 'filter_records' && action.type !== 'navigate') {
        showToast('Viewer role cannot modify forms via Copilot.', 'warning');
        return 'Blocked (Viewer read-only)';
      }

      switch (action.type) {
        case 'create_form': {
          const title = String(action.payload.title || 'New Registration Form').trim();
          const description = String(
            action.payload.description || `Managed by ${settings.departmentName}`
          ).trim();
          const category = String(action.payload.category || 'Event Registration');
          const deadline = String(
            action.payload.deadline || new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10)
          );
          const venue = String(action.payload.venue || settings.address || 'Main Auditorium');
          const rawMax = action.payload.maxResponses;
          const maxResponses =
            typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0
              ? Math.floor(rawMax)
              : null;

          const baseForm: DeptForm = {
            id: `form-${Date.now().toString(36)}`,
            title,
            description,
            category,
            status: 'Active',
            createdAt: new Date().toISOString().slice(0, 10),
            deadline,
            venue,
            maxResponses,
            preventDuplicates: true,
            closedMessage: 'Registrations for this form are currently closed.',
            fields: [
              { id: 'fullName', label: 'Full Name', type: 'text', required: true, placeholder: 'Participant full name' },
              { id: 'email', label: 'Email Address', type: 'email', required: true, placeholder: 'name@example.edu' },
              { id: 'regNo', label: 'Registration / ID No', type: 'text', required: true, placeholder: 'ID-2026-001' },
              { id: 'semester', label: 'Department / Cohort', type: 'text', required: false, placeholder: 'e.g., 6th Semester' },
            ],
            announcements: {
              formal: `OFFICIAL NOTICE — ${title}\nVenue: ${venue}\nDeadline: ${deadline}\nRegister: {{FORM_URL}}\n\n${settings.defaultPostSignature}`,
              friendly: `Registrations are open for ${title}! Reserve your spot here: {{FORM_URL}}`,
              urgent: `REMINDER: Register for ${title} before ${deadline}: {{FORM_URL}}`,
            },
          };
          baseForm.certificateConfig = createDefaultCertificateConfig(baseForm, settings);
          setForms((prev) => [baseForm, ...prev]);
          setSelectedFormId(baseForm.id);
          navigateTab('forms');
          showToast(`Copilot created "${title}"`, 'success');
          return action.label || `Created "${title}"`;
        }

        case 'update_form_status': {
          const formId = String(action.payload.formId || '');
          const status = String(action.payload.status || 'Active') as FormLifecycleStatus;
          const target =
            forms.find((f) => f.id === formId) ||
            forms.find((f) =>
              f.title.toLowerCase().includes(String(action.payload.formTitle || '').toLowerCase())
            ) ||
            forms[0];
          if (!target) return 'No matching form found';
          setForms((prev) => prev.map((f) => (f.id === target.id ? { ...f, status } : f)));
          showToast(`Set "${target.title}" status to ${status}.`, 'success');
          return action.label || `${target.title} -> ${status}`;
        }

        case 'update_form_limit': {
          const formId = String(action.payload.formId || '');
          const rawMax = action.payload.maxResponses;
          const maxResponses =
            rawMax === null || rawMax === '' || rawMax === undefined
              ? null
              : Math.max(1, Number(rawMax));
          const target = forms.find((f) => f.id === formId) || forms[0];
          if (!target) return 'No matching form found';
          setForms((prev) =>
            prev.map((f) => (f.id === target.id ? { ...f, maxResponses } : f))
          );
          showToast(
            maxResponses
              ? `Updated "${target.title}" limit to ${maxResponses} responses.`
              : `Removed response limit on "${target.title}".`,
            'success'
          );
          return action.label || `Updated limit on ${target.title}`;
        }

        case 'filter_records': {
          const filter: ExternalRecordFilter = {
            formId: typeof action.payload.formId === 'string' ? action.payload.formId : undefined,
            certificateFilter:
              (action.payload.certificateFilter as ExternalRecordFilter['certificateFilter']) ||
              undefined,
            statusFilter:
              (action.payload.statusFilter as ExternalRecordFilter['statusFilter']) || undefined,
            search: typeof action.payload.search === 'string' ? action.payload.search : undefined,
            duplicatesOnly: Boolean(action.payload.duplicatesOnly),
            explanation:
              typeof action.payload.explanation === 'string'
                ? action.payload.explanation
                : action.label,
          };
          if (filter.formId) setSelectedFormId(filter.formId);
          setExternalRecordFilter(filter);
          navigateTab('records');
          showToast(`Filtered Records: ${filter.explanation || 'Applied Copilot filter'}`, 'info');
          return action.label || 'Filtered Records';
        }

        case 'navigate': {
          const tab = action.payload.tab as TabId | undefined;
          if (tab && TAB_ORDER.includes(tab)) {
            navigateTab(tab);
            return `Opened ${tab}`;
          }
          return undefined;
        }
      }
    },
    [forms, navigateTab, session?.role, settings, showToast]
  );

  // Backup Export / Import / Clear Sample Data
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

  const handleClearSampleData = () => {
    const nextForms = forms.filter((f) => !f.isSample);
    setForms(nextForms);
    setRecords((prev) => prev.filter((r) => !r.isSample));
    setContacts((prev) => prev.filter((c) => !c.isSample));
    setNotes((prev) => prev.filter((n) => !n.isSample));
    setSelectedFormId(nextForms[0]?.id || '');
    showToast('Cleared all pre-loaded sample records and forms.', 'success');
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
                <button
                  type="button"
                  onClick={() => {
                    setVerifyParams(null);
                    setVerifyResolved(null);
                    window.history.replaceState({}, '', window.location.pathname);
                  }}
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 shrink-0"
                >
                  Admin Suite
                </button>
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

                  <button
                    type="button"
                    onClick={() =>
                      downloadEntryVerificationPdf(
                        matchedForm,
                        matchedRecord,
                        verifySettings,
                        window.location.origin
                      )
                    }
                    className="w-full min-h-[46px] rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
                  >
                    <Download className="w-4 h-4" />
                    Download Official Verification PDF Pass
                  </button>
                </div>
              ) : (
                <div className="rounded-2xl bg-red-50 border border-red-200 p-5 text-center space-y-2">
                  <p className="text-sm font-bold text-red-800">Verification Entry Not Found</p>
                  <p className="text-xs text-red-700">
                    This QR verification code could not be matched to an active entry on this device.
                  </p>
                </div>
              )}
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
    const effectivePublicCount = publicResolved?.fromServer
      ? Math.max(publicResolved.serverSubmissionCount ?? 0, publicFormRecords.length)
      : publicFormRecords.length;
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
            : publicFormRecords
        )
      : null;

    const handlePublicSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!publicWs || !publicForm || !availability?.canAccept) return;

      const errs = validateRecordInput(publicForm, publicValues);
      if (Object.keys(errs).length > 0) {
        setPublicErrors(errs);
        return;
      }
      setPublicErrors({});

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
        let createdRecord: FormRecord | null = null;
        let nextServerCount = effectivePublicCount + 1;

        // 1. Submit to central backend first so the form creator ALWAYS sees entries from other accounts/devices
        try {
          const submitRes = await fetch(
            `/api/public-forms/${encodeURIComponent(publicForm.id)}/submissions`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                orgId: publicWs.workspaceId,
                data: publicValues,
                attachments: publicAttachments.length > 0 ? publicAttachments : undefined,
              }),
            }
          );
          const submitJson = (await submitRes.json().catch(() => ({}))) as {
            ok?: boolean;
            record?: FormRecord;
            submissionCount?: number;
            error?: string;
            fieldErrors?: Record<string, string>;
          };

          if (submitRes.status === 409) {
            setPublicDuplicateError(
              submitJson.error || 'A matching submission already exists or this form is closed.'
            );
            return;
          }
          if (submitRes.status === 400 && submitJson.fieldErrors) {
            setPublicErrors(submitJson.fieldErrors);
            return;
          }
          if (submitRes.ok && submitJson.ok && submitJson.record) {
            createdRecord = submitJson.record;
            if (typeof submitJson.submissionCount === 'number') {
              nextServerCount = submitJson.submissionCount;
            }
          }
        } catch {
          // Offline fallback handled below
        }

        // 2. Fallback local record creation if server was unreachable (offline mode)
        if (!createdRecord) {
          const newId = `rec-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
          const fallbackCode = getRecordVerificationCode(
            { id: newId, formId: publicForm.id },
            publicSettings.refPrefix
          );
          createdRecord = {
            id: newId,
            formId: publicForm.id,
            submittedAt: new Date().toISOString(),
            status: 'Pending',
            syncState: 'Local Only',
            data: publicValues,
            attachments: publicAttachments.length > 0 ? publicAttachments : undefined,
            verificationCode: fallbackCode,
            certificateStatus: publicForm.certificateConfig?.enabled ? 'Pending' : 'Not Enabled',
            source: 'public-link',
          };
        }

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
          const updatedLocalWs: WorkspacePersistedData = {
            ...existingLocalWs,
            records: merged,
            updatedAt: new Date().toISOString(),
          };
          await OrgDB.saveWorkspaceData(updatedLocalWs).catch(() => {});
          if (session && session.workspaceId === publicWs.workspaceId) {
            setRecords(merged);
          }
        }

        const updatedPublicWs: WorkspacePersistedData = {
          ...publicWs,
          records: [createdRecord, ...publicWs.records],
          updatedAt: new Date().toISOString(),
        };
        setPublicResolved({
          workspaceData: updatedPublicWs,
          form: publicForm,
          fromServer: publicResolved?.fromServer,
          serverSubmissionCount: nextServerCount,
        });

        setPublicSubmitOutcome({
          recordId: createdRecord.id,
          verificationCode,
          certificateStatus: createdRecord.certificateStatus,
          certificateNote: certNote,
        });
      } finally {
        setPublicSubmitting(false);
      }
    };

    return (
      <BrandingProvider settings={publicSettings} onUpdateSettings={() => {}}>
        <div className="min-h-screen bg-[#F8FAFC] py-8 px-4">
          <div className="max-w-xl mx-auto rounded-[28px] bg-white border border-slate-200 shadow-xs overflow-hidden">
            <div className="h-2 bg-[var(--brand-primary)]" />
            <div className="p-6 space-y-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative w-11 h-11 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] p-1 flex items-center justify-center shrink-0">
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
                          className="w-4 h-4 rounded-full bg-white border border-slate-200 p-0.5 object-contain absolute -bottom-1 -right-1 shadow-xs"
                        />
                      )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold text-[var(--brand-text-on-soft)] truncate">
                      {publicSettings.universityName}
                    </p>
                    <p className="text-xs font-semibold text-slate-600 truncate">
                      {publicSettings.departmentName}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPublicParams(null);
                    setPublicResolved(null);
                    window.history.replaceState({}, '', window.location.pathname);
                  }}
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 shrink-0"
                >
                  Admin Suite
                </button>
              </div>

              {!publicForm ? (
                <div className="rounded-2xl bg-red-50 border border-red-200 p-5 text-center space-y-2">
                  <p className="text-sm font-bold text-red-800">Form Not Found</p>
                  <p className="text-xs text-red-700">
                    This registration form link is unavailable or belongs to another workspace.
                  </p>
                </div>
              ) : (
                <>
                  <div>
                    <h1 className="text-xl font-bold text-slate-900">{publicForm.title}</h1>
                    <p className="text-sm text-slate-600 mt-1">{publicForm.description}</p>
                    <div className="flex flex-wrap items-center gap-2 mt-2.5 text-[11px] text-slate-500">
                      {publicForm.venue && (
                        <span className="px-2.5 py-1 rounded-lg bg-slate-100 font-medium text-slate-700">
                          Venue: {publicForm.venue}
                        </span>
                      )}
                      {publicForm.deadline && (
                        <span className="px-2.5 py-1 rounded-lg bg-slate-100 font-medium text-slate-700">
                          Deadline: {publicForm.deadline}
                        </span>
                      )}
                      {publicForm.maxResponses && (
                        <span className="px-2.5 py-1 rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] border border-[var(--brand-border)] font-semibold">
                          Seats: {publicFormRecords.length} / {publicForm.maxResponses}
                        </span>
                      )}
                    </div>
                  </div>

                  {publicSubmitOutcome ? (
                    <div className="rounded-2xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] p-5 text-center space-y-3">
                      <CheckCircle2 className="w-10 h-10 text-[var(--brand-primary)] mx-auto" />
                      <p className="text-base font-bold text-slate-900">Registration Submitted</p>
                      <p className="text-xs text-slate-700">
                        Your response has been recorded by <strong>{publicSettings.departmentName}</strong>.
                      </p>
                      <p className="text-xs font-mono-tabular font-bold text-[var(--brand-text-on-soft)]">
                        Ref: {publicSubmitOutcome.verificationCode}
                      </p>
                      {publicSubmitOutcome.certificateNote && (
                        <p className="text-xs text-slate-700 bg-white/80 rounded-xl px-3 py-2 border border-[var(--brand-border)]">
                          {publicSubmitOutcome.certificateNote}
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setPublicSubmitOutcome(null);
                          setPublicValues({});
                          setPublicAttachments([]);
                        }}
                        className="min-h-[42px] px-4 rounded-xl bg-[var(--brand-primary)] text-white text-xs font-semibold"
                      >
                        Submit Another Response
                      </button>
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
                    <form onSubmit={handlePublicSubmit} className="space-y-4">
                      {publicDuplicateError && (
                        <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
                          {publicDuplicateError}
                        </div>
                      )}

                      {publicForm.fields.map((field) => (
                        <div key={field.id}>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            {field.label}
                            {field.required && <span className="text-red-600 ml-0.5">*</span>}
                          </label>
                          {field.type === 'dropdown' || field.type === 'radio' ? (
                            <select
                              value={publicValues[field.id] ?? ''}
                              onChange={(e) =>
                                setPublicValues((p) => ({ ...p, [field.id]: e.target.value }))
                              }
                              className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm"
                            >
                              <option value="">Select {field.label}…</option>
                              {(field.options || []).map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type={
                                field.type === 'number'
                                  ? 'number'
                                  : field.type === 'date'
                                    ? 'date'
                                    : field.type === 'email'
                                      ? 'email'
                                      : 'text'
                              }
                              value={publicValues[field.id] ?? ''}
                              onChange={(e) =>
                                setPublicValues((p) => ({ ...p, [field.id]: e.target.value }))
                              }
                              placeholder={field.placeholder || ''}
                              className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 text-sm"
                            />
                          )}
                          {publicErrors[field.id] && (
                            <p className="text-xs text-red-600 mt-1">{publicErrors[field.id]}</p>
                          )}
                        </div>
                      ))}

                      {/* Optional Photo / Screenshot Upload */}
                      <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-4 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-xs font-semibold text-slate-800">
                              Upload Photo or Verification Screenshot (Optional)
                            </p>
                            <p className="text-[11px] text-slate-500">
                              Attach your portrait photo, ID card, or confirmation screenshot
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
                                    added.push(await readAndCompressImage(file, 'screenshot'));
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

                      <button
                        type="submit"
                        disabled={publicSubmitting}
                        className="w-full min-h-[46px] rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-60 text-white text-sm font-semibold"
                      >
                        {publicSubmitting ? 'Submitting…' : 'Submit Registration'}
                      </button>
                    </form>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </BrandingProvider>
    );
  }

  const activeWorkspaceId = session?.workspaceId || DEMO_WORKSPACE_ID;
  const exportForm = exportFormId ? forms.find((f) => f.id === exportFormId) || null : null;
  const exportFormRecords = exportForm ? records.filter((r) => r.formId === exportForm.id) : [];
  const activeTabIndex = TAB_ORDER.indexOf(activeTab);
  const appShortName = computeUniversityShortName(
    settings.universityName,
    settings.universityShortName
  );
  const universityLogoUrl = settings.universityLogoDataUrl || settings.logoDataUrl;
  const departmentLogoUrl = settings.logoDataUrl || settings.universityLogoDataUrl;
  const hasDistinctDeptLogo =
    Boolean(departmentLogoUrl) &&
    Boolean(universityLogoUrl) &&
    departmentLogoUrl !== universityLogoUrl;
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

  return (
    <BrandingProvider settings={settings} onUpdateSettings={handleUpdateSettings}>
      <div className="min-h-screen text-[#0F172A] flex flex-col lg:flex-row">
        {/* Desktop Floating Rounded Side Menu Bar */}
        <aside className="hidden lg:flex lg:flex-col lg:w-[252px] lg:fixed lg:top-3 lg:bottom-3 lg:left-3 rounded-[28px] bg-white/95 backdrop-blur-xl border border-slate-200/90 shadow-[0_14px_38px_-14px_rgba(15,23,42,0.12)] z-30 overflow-hidden">
          <div className="px-4 py-4 flex items-center gap-3 border-b border-slate-100">
            <div className="relative w-11 h-11 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] p-1 flex items-center justify-center shrink-0 shadow-2xs">
              <img
                src={universityLogoUrl}
                alt={`${settings.universityName} main app logo`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
              {hasDistinctDeptLogo && (
                <img
                  src={departmentLogoUrl}
                  alt={`${settings.departmentName} department crest`}
                  referrerPolicy="no-referrer"
                  className="w-5 h-5 rounded-full bg-white border border-slate-200 p-0.5 object-contain absolute -bottom-1 -right-1 shadow-xs"
                />
              )}
            </div>
            <div className="min-w-0">
              <span
                data-testid="sidebar-app-name"
                className="font-display text-base font-extrabold tracking-tight text-slate-900 block leading-tight truncate"
              >
                {appShortName}
              </span>
              <span className="text-[11px] font-semibold text-[var(--brand-text-on-soft)] block truncate">
                {settings.departmentName}
              </span>
            </div>
          </div>

          <nav aria-label="Primary desktop navigation" className="flex-1 p-3 space-y-2 overflow-y-auto">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`group w-full p-2 rounded-2xl text-sm flex items-center gap-3 transition-all duration-200 whitespace-nowrap ${
                    active
                      ? 'bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] font-semibold shadow-2xs'
                      : 'border border-transparent text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                  }`}
                >
                  <span
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-all duration-200 ${
                      active
                        ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                        : 'bg-slate-100 text-slate-600 group-hover:bg-[var(--brand-soft-bg)] group-hover:text-[var(--brand-text-on-soft)]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </span>
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="p-3 border-t border-slate-100 space-y-2">
            <div className="rounded-2xl bg-slate-50/90 border border-slate-200/70 p-3">
              <p className="text-xs font-bold text-slate-800 truncate">{settings.adminName}</p>
              <p className="text-[11px] text-slate-500 truncate mt-0.5">
                {appLockEnabled ? 'PIN / Biometric Protected' : 'Quick Access Mode'}
              </p>
            </div>
            {appLockEnabled ? (
              <button
                type="button"
                onClick={() => setLocked(true)}
                data-testid="sidebar-lock-app-btn"
                className="w-full min-h-[38px] px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5"
              >
                <Lock className="w-3.5 h-3.5" />
                Lock App
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigateTab('settings')}
                className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5"
              >
                <Fingerprint className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                Set PIN / Fingerprint
              </button>
            )}
          </div>
        </aside>

        {/* Main Column */}
        <div className="flex-1 flex flex-col lg:pl-[268px] min-w-0">
          {/* Sticky Top Header (Clean 3-zone contract + Header Copilot Toggle) */}
          <header className="sticky top-0 z-30 pt-safe bg-white/90 backdrop-blur-xl border-b border-slate-200/80">
            <div className="h-14 px-4 sm:px-6 flex items-center justify-between gap-3">
              {/* Zone 1: Brand / Active Workspace + Page Swipe Arrows */}
              <div className="flex items-center gap-2 min-w-0">
                <div className="lg:hidden relative w-9 h-9 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] p-0.5 flex items-center justify-center shrink-0">
                  <img
                    src={universityLogoUrl}
                    alt={`${settings.universityName} logo`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                  {hasDistinctDeptLogo && (
                    <img
                      src={departmentLogoUrl}
                      alt={`${settings.departmentName} crest`}
                      referrerPolicy="no-referrer"
                      className="w-4 h-4 rounded-full bg-white border border-slate-200 p-[1px] object-contain absolute -bottom-1 -right-1 shadow-2xs"
                    />
                  )}
                </div>
                <div className="flex items-center gap-1 min-w-0">
                  <span
                    data-testid="header-app-name"
                    className="font-display text-sm sm:text-base font-bold text-slate-900 truncate whitespace-nowrap"
                  >
                    <span className="lg:hidden">{appShortName}</span>
                    <span className="hidden lg:inline">
                      {appShortName} · {NAV_ITEMS.find((n) => n.id === activeTab)?.label} · {settings.departmentName}
                    </span>
                  </span>
                  <div className="hidden sm:inline-flex items-center gap-0.5 ml-2 p-0.5 rounded-xl bg-slate-100 border border-slate-200/70">
                    <button
                      type="button"
                      onClick={() => activeTabIndex > 0 && navigateTab(TAB_ORDER[activeTabIndex - 1])}
                      disabled={activeTabIndex <= 0}
                      aria-label="Previous page"
                      title="Previous page (Alt + Left)"
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-600 hover:bg-white hover:text-slate-900 disabled:opacity-35 transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        activeTabIndex < TAB_ORDER.length - 1 &&
                        navigateTab(TAB_ORDER[activeTabIndex + 1])
                      }
                      disabled={activeTabIndex >= TAB_ORDER.length - 1}
                      aria-label="Next page"
                      title="Next page (Alt + Right)"
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-600 hover:bg-white hover:text-slate-900 disabled:opacity-35 transition-colors"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Zone 2: Quick Search Trigger */}
              <div className="flex-1 max-w-md hidden md:block">
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  className="w-full h-9 px-3.5 rounded-2xl border border-slate-200 bg-slate-50/80 hover:bg-slate-100/80 text-xs text-slate-500 flex items-center gap-2 text-left transition-colors"
                >
                  <Search className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Quick search forms, participants, or contacts…</span>
                </button>
              </div>

              {/* Zone 3: Quick Search (mobile) + AI Copilot Show/Hide + Voice Command */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  aria-label="Open quick search"
                  className="md:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                >
                  <Search className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (copilotOpen) {
                      setCopilotOpen(false);
                    } else {
                      setCopilotInitialMode('chat');
                      setCopilotOpen(true);
                    }
                  }}
                  aria-expanded={copilotOpen}
                  aria-label={copilotOpen ? 'Hide AI Copilot' : 'Show AI Copilot'}
                  className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-all whitespace-nowrap ${
                    copilotOpen
                      ? 'bg-slate-900 border-slate-900 text-white shadow-sm'
                      : 'bg-white border-slate-200 text-slate-800 hover:border-[var(--brand-primary)] hover:bg-[var(--brand-soft-bg)]'
                  }`}
                >
                  <Sparkles
                    className={`w-4 h-4 ${
                      copilotOpen ? 'text-white' : 'text-[var(--brand-primary)]'
                    }`}
                  />
                  <span className="hidden sm:inline">{copilotOpen ? 'Hide Copilot' : 'AI Copilot'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setCopilotInitialMode('voice');
                    setCopilotOpen(true);
                  }}
                  aria-label="Open AI Voice Command"
                  className="min-h-[40px] px-3.5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition-colors whitespace-nowrap"
                >
                  <Mic className="w-4 h-4" />
                  <span className="hidden sm:inline">Voice</span>
                </button>
              </div>
            </div>
          </header>

          {/* Main Workspace Content (Supports Left/Right Touch Swipe Page Switching) */}
          <main
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-5 pb-28 lg:pb-10 touch-pan-y"
          >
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
              {activeTab === 'home' && (
                <HomeView
                  forms={forms}
                  records={records}
                  contacts={contacts}
                  notes={notes}
                  settings={settings}
                  role="Admin"
                  workspaceUser={workspaceUser}
                  isSigningIn={isSigningIn}
                  onSignIn={handleWorkspaceSignIn}
                  onSignOut={handleWorkspaceSignOut}
                  onNavigate={navigateTab}
                  onSelectFormForRecords={(formId) => {
                    setSelectedFormId(formId);
                    navigateTab('records');
                  }}
                  onSelectFormForBuilder={(formId) => {
                    setSelectedFormId(formId);
                    navigateTab('forms');
                  }}
                  onOpenExport={(formId) => setExportFormId(formId)}
                  onOpenScannerTool={() => {
                    setToolsSubTab('scanner');
                    navigateTab('tools');
                  }}
                  onOpenMapsTool={() => {
                    setToolsSubTab('maps');
                    navigateTab('tools');
                  }}
                />
              )}

              {activeTab === 'forms' && (
                <FormsView
                  forms={forms}
                  records={records}
                  selectedFormId={selectedFormId}
                  settings={settings}
                  workspaceId={activeWorkspaceId}
                  role="Admin"
                  isPullingResponses={isPullingResponses}
                  onPullResponses={handlePullResponses}
                  onSelectForm={setSelectedFormId}
                  onAddForm={handleAddForm}
                  onUpdateForm={handleUpdateForm}
                  onDeleteForm={handleDeleteForm}
                  onSubmitRecord={(formId, data) => handleAddRecord(formId, data, 'Pending')}
                  onToast={showToast}
                  onRequestGoogleSignIn={handleWorkspaceSignIn}
                  onOpenMapsForForm={(formId) => {
                    setAttachVenueFormId(formId);
                    setToolsSubTab('maps');
                    navigateTab('tools');
                  }}
                />
              )}

              {activeTab === 'records' && (
                <RecordsView
                  forms={forms}
                  records={records}
                  selectedFormId={selectedFormId}
                  settings={settings}
                  role="Admin"
                  workspaceUser={workspaceUser}
                  isPullingResponses={isPullingResponses}
                  onPullResponses={handlePullResponses}
                  externalFilter={externalRecordFilter}
                  onClearExternalFilter={() => setExternalRecordFilter(null)}
                  onSelectForm={setSelectedFormId}
                  onAddRecord={handleAddRecord}
                  onUpdateRecord={handleUpdateRecord}
                  onDeleteRecords={handleDeleteRecords}
                  onUpdateForm={handleUpdateForm}
                  onOpenExport={(formId) => setExportFormId(formId)}
                  onToast={showToast}
                  onRequestGoogleSignIn={handleWorkspaceSignIn}
                />
              )}

              {activeTab === 'tools' && (
                <ToolsView
                  activeSubTab={toolsSubTab}
                  onChangeSubTab={setToolsSubTab}
                  forms={forms}
                  contacts={contacts}
                  notes={notes}
                  settings={settings}
                  attachVenueFormId={attachVenueFormId}
                  onClearAttachVenueFormId={() => setAttachVenueFormId(null)}
                  onAppendScannedRows={handleAppendScannedRows}
                  onAttachVenueToForm={handleAttachVenueToForm}
                  onAddContact={(c) => setContacts((prev) => [c, ...prev])}
                  onUpdateContact={(u) =>
                    setContacts((prev) => prev.map((c) => (c.id === u.id ? u : c)))
                  }
                  onDeleteContact={(id) => {
                    setContacts((prev) => prev.filter((c) => c.id !== id));
                    showToast('Removed contact from directory.', 'info');
                  }}
                  onMergeContacts={(incoming) => setContacts((prev) => [...incoming, ...prev])}
                  onAddNote={(n) => setNotes((prev) => [n, ...prev])}
                  onUpdateNote={(u) =>
                    setNotes((prev) =>
                      prev.map((n) =>
                        n.id === u.id ? { ...u, updatedAt: new Date().toISOString() } : n
                      )
                    )
                  }
                  onDeleteNote={(id) => {
                    setNotes((prev) => prev.filter((n) => n.id !== id));
                    showToast('Deleted note.', 'info');
                  }}
                  onToast={showToast}
                  onRequestGoogleSignIn={handleWorkspaceSignIn}
                />
              )}

              {activeTab === 'settings' && (
                <SettingsView
                  settings={settings}
                  workspaceUser={workspaceUser}
                  isSigningIn={isSigningIn}
                  onUpdateSettings={handleUpdateSettings}
                  onSignIn={handleWorkspaceSignIn}
                  onSignOut={handleWorkspaceSignOut}
                  onSyncCloudSnapshot={handleSyncCloudSnapshot}
                  onExportBackup={handleExportBackup}
                  onImportBackup={handleImportBackup}
                  onClearSampleData={handleClearSampleData}
                  onLockNow={() => setLocked(true)}
                  onToast={showToast}
                />
              )}
            </div>
          </main>
        </div>

        {/* Permanently Fixed Floating Rounded Mobile Bottom Menu Bar */}
        <nav
          aria-label="Primary mobile navigation"
          data-dock-visible="true"
          className="lg:hidden fixed inset-x-0 bottom-0 z-50 px-3 pt-2 pb-3 pb-safe bg-gradient-to-t from-[#F8FAFC] via-[#F8FAFC]/90 to-transparent pointer-events-none"
        >
          <div className="max-w-md mx-auto rounded-[28px] bg-white/95 backdrop-blur-xl border border-slate-200/90 shadow-[0_14px_34px_-8px_rgba(15,23,42,0.18),0_2px_8px_rgba(15,23,42,0.06)] p-1.5 grid grid-cols-5 gap-1.5 pointer-events-auto">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`min-h-[54px] py-1.5 px-1 rounded-[20px] flex flex-col items-center justify-center gap-1 transition-all duration-200 active:scale-95 ${
                    active
                      ? 'bg-[var(--brand-primary)] text-white font-semibold shadow-md'
                      : 'bg-slate-100/75 text-slate-600 hover:bg-[var(--brand-soft-bg)] hover:text-[var(--brand-text-on-soft)] font-medium'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" />
                  <span className="text-[10px] leading-none tracking-tight">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Floating Action Button for AI Copilot (hidden while drawer is open) */}
        {!copilotOpen && (
          <button
            type="button"
            onClick={() => {
              setCopilotInitialMode('chat');
              setCopilotOpen(true);
            }}
            aria-label="Open AI Copilot"
            className="fixed bottom-[92px] lg:bottom-6 right-4 lg:right-6 z-40 min-h-[50px] px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white shadow-lg shadow-slate-900/20 inline-flex items-center gap-2 transition-all duration-300 active:scale-95"
          >
            <Sparkles className="w-4 h-4 text-white" />
            <span className="text-xs font-semibold hidden sm:inline">AI Copilot</span>
          </button>
        )}

        {/* Quick Global Search Modal (Mobile Bottom Sheet / Desktop Dialog) */}
        {searchOpen && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-start justify-center bg-slate-900/45 backdrop-blur-[2px] p-0 sm:p-4 sm:pt-16"
            role="dialog"
            aria-modal="true"
            aria-label="Quick workspace search"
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

        {/* Export Bottom Sheet */}
        <ExportSheet
          open={exportForm !== null}
          form={exportForm}
          records={exportFormRecords}
          settings={settings}
          onClose={() => setExportFormId(null)}
          onToast={showToast}
          onRequestGoogleSignIn={handleWorkspaceSignIn}
        />

        {/* Upgraded AI Copilot Drawer */}
        <CopilotDrawer
          open={copilotOpen}
          initialMode={copilotInitialMode}
          forms={forms}
          records={records}
          contacts={contacts}
          notes={notes}
          settings={settings}
          onExecuteAction={handleExecuteCopilotAction}
          onClose={() => setCopilotOpen(false)}
          onToast={showToast}
        />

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
